import { ObjectiveIcon, SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import {
  Fragment,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { ConversationReferenceKind } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { ComposerPluginIcon, ComposerRefIcon, RefEmoji } from "./inline-ref-icons.js";
import {
  createEditorHistory,
  detectDeckTrigger,
  FLEET_COMPOSER_CLIPBOARD_MIME,
  insertOrReplaceMention,
  isEditorEmpty,
  nodesFromPlainText,
  nodesToPlainText,
  nodesToReferenceValue,
  normalizeEditorNodes,
  parseClipboardComposerNodes,
  sameEditorNodes,
  sliceEditorNodes,
  spliceEditorNodes,
  stripReferenceMarks,
  totalEditorUnits,
  type ComposerDeckTrigger,
  type ComposerEditorNode,
  type ComposerInlineRef,
  type ComposerRefIconKey,
  type ComposerRefTone,
} from "./rich-editor-model.js";

/**
 * 사령관·지휘관·태스크포스 공용 리치 인라인 에디터(v2 시안 사양).
 *
 * - 무장식 인라인 멘션 토큰(`.fc-inline-ref`: 16px 아이콘 + 색상 이름, `@`·배경·테두리·`×` 없음, `white-space: nowrap`)
 * - 토큰 삽입 시 뒤 공백(" ") 추가 → Backspace 1회로 공백 삭제, 다음 Backspace 1회로 토큰 전체 원자 삭제
 * - 명시적 `<br data-nl="1">` + 끝 빈 줄용 `<br data-sentinel="1">` 로 크롬 합성 `<br>` 과 실제 Shift+Enter 줄바꿈을 구분
 * - 한글 IME 조합(`compositionstart`/`compositionend` + 조합 중 Enter/Tab 지연 선택)
 * - 복사/잘라내기/붙여넣기(`application/x-fleet-composer` + `text/plain` + 이미지 파일)
 * - 결정적 스냅샷 Undo/Redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`, `Ctrl+Y`)
 */

export interface RichInlineEditorHandle {
  focus: (options?: FocusOptions) => void;
  getElement: () => HTMLDivElement | null;
  insertTrigger: (char: "@" | "/") => void;
  insertMention: (
    ref: ComposerInlineRef,
    trigger: { readonly start: number; readonly end: number },
    options?: { readonly replacePredicate?: (existing: ComposerInlineRef) => boolean },
  ) => void;
  replaceRange: (start: number, end: number, text: string) => void;
  getNodes: () => readonly ComposerEditorNode[];
  /** 조합 중 미뤄 둔 DOM 변경을 즉시 onChange로 내보낸다. */
  flush: () => readonly ComposerEditorNode[];
  /** 전송 직후 입력창을 비울 때 활성 IME 조합을 끝내고 DOM과 초점을 정리한다. */
  finishComposition: (nextNodes?: readonly ComposerEditorNode[]) => void;
  placeCaretAtEnd: () => void;
}

export interface RichInlineEditorProps {
  /** 초안 소유자가 준 메모리. 토큰·줄바꿈은 각각 한 칸으로 센다. */
  readonly selectionMemory?: { current: { anchor: number; focus: number; scrollTop?: number } | null };
  readonly value: readonly ComposerEditorNode[];
  readonly onChange: (nodes: readonly ComposerEditorNode[]) => void;
  readonly disabled?: boolean;
  readonly className: string;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly testId?: string;
  readonly ariaDescribedBy?: string;
  readonly ariaControls?: string;
  readonly ariaExpanded?: boolean;
  readonly ariaActiveDescendant?: string;
  readonly allowSlash?: boolean;
  readonly allowAt?: boolean;
  readonly maxLength?: number;
  /** 커서 이동·입력으로 `@` 또는 `/` 트리거가 바뀌면 알린다. */
  readonly onTriggerChange?: (trigger: ComposerDeckTrigger | null) => void;
  /** 덱이 열려 있을 때 키 이벤트를 먼저 처리한다. true 를 반환하면 에디터 기본 동작을 건너뛴다. */
  readonly onDeckKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => boolean;
  /** 한글 IME 조합 중 Enter/Tab 으로 덱 항목 선택을 지연해야 할 때 현재 활성 선택 실행 함수를 반환한다. */
  readonly getPendingImeDeckCommit?: () => (() => void) | null;
  /** 덱이 소비하지 않은 키(전송 Enter·`/clear` 확인 등). */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onKeyUp?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onCompositionStart?: () => void;
  readonly onCompositionEnd?: () => void;
  /** 일반 텍스트만 표면의 인라인 참조로 해석한다. 파일·내부 복사 형식은 그대로 둔다. */
  readonly mapPlainPaste?: ((text: string, before: string, after: string) => readonly ComposerEditorNode[] | null) | undefined;
  /** 붙여넣기·끌어놓기 이미지 파일 처리. */
  readonly onFiles?: (files: readonly File[]) => void;
  readonly isFile?: (file: File) => boolean;
  /** 인라인 토큰의 16px 아이콘 커스텀 렌더러(사령관·목표·구성원 아바타 등). 없으면 기본 아이콘을 쓴다. */
  readonly renderRefIcon?: (ref: ComposerInlineRef) => ReactNode | undefined;
  /** 편집 값과 분리된 탭 표시. 교체를 명시적으로 고른 경우에만 편집 이력을 남긴다. */
  readonly renderTabStatus?: (tab: ComposerInlineRef, element: HTMLElement, replace: (next: ComposerInlineRef) => void) => ReactNode;
}

interface IconSlot {
  readonly node: HTMLElement;
  readonly ref: ComposerInlineRef;
  readonly key: string;
}

function isElementNode(node: unknown): node is Element {
  return typeof node === "object" && node !== null && (node as Node).nodeType === Node.ELEMENT_NODE;
}

function isBrElement(node: Node | null | undefined): node is HTMLBRElement {
  return isElementNode(node) && node.tagName === "BR";
}

function ownerDocumentOf(root: HTMLElement): Document {
  return root.ownerDocument;
}

function ownerWindowOf(root: HTMLElement): Window {
  return root.ownerDocument.defaultView ?? window;
}

function isInlineRefEl(node: Node | null | undefined): node is HTMLElement {
  return !!node && node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).classList.contains("fc-inline-ref");
}

function isRealNewlineBr(node: Node | null | undefined): node is HTMLBRElement {
  return !!node && node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR" && (node as HTMLElement).dataset.nl === "1";
}

function createNewlineBr(doc: Document): HTMLBRElement {
  const br = doc.createElement("br");
  br.dataset.nl = "1";
  return br;
}

function createInlineRefSpan(doc: Document, ref: ComposerInlineRef): HTMLSpanElement {
  const span = doc.createElement("span");
  const tone = ref.tone ?? "blue";
  span.className = `fc-inline-ref is-ref-${tone}`;
  span.contentEditable = "false";
  span.dataset.refId = ref.id;
  span.dataset.refKind = ref.kind;
  if (ref.draftDocumentId) span.dataset.draftDocumentId = ref.draftDocumentId;
  if (ref.commodoreId) span.dataset.refCommodoreId = ref.commodoreId;
  if (ref.emoji) span.dataset.refEmoji = ref.emoji;
  span.dataset.refLabel = ref.label;
  span.dataset.refTone = tone;
  if (ref.detail) span.dataset.refDetail = ref.detail;
  if (ref.iconKey) span.dataset.refIcon = ref.iconKey;
  if (ref.iconUrl) span.dataset.refIconUrl = ref.iconUrl;
  span.setAttribute("aria-label", ref.label);
  span.title = ref.detail ?? ref.label;

  const iconSpan = doc.createElement("span");
  iconSpan.className = "fc-inline-ref-marks";
  iconSpan.style.display = "contents";

  const labelSpan = doc.createElement("span");
  labelSpan.className = "fc-inline-ref-label";
  labelSpan.textContent = ref.label;

  span.appendChild(iconSpan);
  span.appendChild(labelSpan);
  return span;
}

/** 토큰 바깥 DOM을 다시 쓰면 커서·선택·IME 조합이 끊긴다. 직렬화용 data-ref-label은 그대로 둔다. */
export function InlineRefPresentation({ element, label, status, children }: {
  readonly element: HTMLElement;
  readonly label: string;
  readonly status: string | null;
  readonly children: ReactNode;
}) {
  useLayoutEffect(() => {
    const name = element.querySelector(".fc-inline-ref-label");
    if (name && name.textContent !== label) name.textContent = label;
    element.title = status ? `${label} · ${status}` : label;
    element.setAttribute("aria-label", element.title);
  }, [element, label, status]);
  return children ? createPortal(children, element) : null;
}

function readInlineRefFromEl(el: HTMLElement): ComposerInlineRef {
  return {
    id: el.dataset.refId ?? "",
    label: el.dataset.refLabel ?? el.textContent ?? "",
    kind: (el.dataset.refKind as ConversationReferenceKind | undefined) ?? "plugin",
    ...(el.dataset.draftDocumentId ? { draftDocumentId: el.dataset.draftDocumentId } : {}),
    ...(el.dataset.refCommodoreId ? { commodoreId: el.dataset.refCommodoreId } : {}),
    ...(el.dataset.refEmoji ? { emoji: el.dataset.refEmoji } : {}),
    ...(el.dataset.refTone ? { tone: el.dataset.refTone as ComposerRefTone } : {}),
    ...(el.dataset.refDetail ? { detail: el.dataset.refDetail } : {}),
    ...(el.dataset.refIcon ? { iconKey: el.dataset.refIcon as ComposerRefIconKey } : {}),
    ...(el.dataset.refIconUrl ? { iconUrl: el.dataset.refIconUrl } : {}),
  };
}

function serializeDomToNodes(root: HTMLElement): readonly ComposerEditorNode[] {
  const nodes: ComposerEditorNode[] = [];
  const walk = (parent: Node) => {
    for (let i = 0; i < parent.childNodes.length; i += 1) {
      const child = parent.childNodes[i]!;
      if (child.nodeType === Node.TEXT_NODE) {
        const clean = stripReferenceMarks((child as Text).data);
        if (clean.length > 0) {
          const last = nodes[nodes.length - 1];
          if (last?.type === "text") {
            nodes[nodes.length - 1] = { type: "text", text: last.text + clean };
          } else {
            nodes.push({ type: "text", text: clean });
          }
        }
      } else if (isInlineRefEl(child)) {
        nodes.push({ type: "mention", ref: readInlineRefFromEl(child) });
      } else if (child.nodeType === Node.ELEMENT_NODE && (child as HTMLElement).tagName === "BR") {
        if (isRealNewlineBr(child)) nodes.push({ type: "br" });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = (child as HTMLElement).tagName;
        if ((tag === "DIV" || tag === "P") && nodes.length > 0 && nodes[nodes.length - 1]!.type !== "br") {
          nodes.push({ type: "br" });
        }
        walk(child);
      }
    }
  };
  walk(root);
  return nodes;
}

function getLinearOffsetFromPoint(root: HTMLElement, container: Node, offset: number): number {
  let total = 0;
  let found = false;

  const measureNode = (n: Node): number => {
    if (n.nodeType === Node.TEXT_NODE) return stripReferenceMarks((n as Text).data).length;
    if (isInlineRefEl(n)) return 1;
    if (n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).tagName === "BR") return isRealNewlineBr(n) ? 1 : 0;
    let sum = 0;
    for (let i = 0; i < n.childNodes.length; i += 1) sum += measureNode(n.childNodes[i]!);
    return sum;
  };

  const walk = (node: Node) => {
    if (found) return;
    if (node === container) {
      if (node.nodeType === Node.TEXT_NODE) {
        total += stripReferenceMarks((node as Text).data.slice(0, offset)).length;
        found = true;
        return;
      }
      for (let i = 0; i < offset && i < node.childNodes.length; i += 1) {
        total += measureNode(node.childNodes[i]!);
      }
      found = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      total += stripReferenceMarks((node as Text).data).length;
    } else if (isInlineRefEl(node)) {
      total += 1;
    } else if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR") {
      if (isRealNewlineBr(node)) total += 1;
    } else {
      for (let i = 0; i < node.childNodes.length; i += 1) {
        walk(node.childNodes[i]!);
        if (found) return;
      }
    }
  };
  walk(root);
  return total;
}

function getCaretOffset(root: HTMLElement): number {
  const sel = ownerWindowOf(root).getSelection();
  if (!sel || sel.rangeCount === 0) return totalEditorUnits(serializeDomToNodes(root));
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return totalEditorUnits(serializeDomToNodes(root));
  return getLinearOffsetFromPoint(root, range.startContainer, range.startOffset);
}

function getSelectionOffsets(root: HTMLElement): { readonly start: number; readonly end: number; readonly collapsed: boolean } | null {
  const sel = ownerWindowOf(root).getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const a = getLinearOffsetFromPoint(root, range.startContainer, range.startOffset);
  const b = getLinearOffsetFromPoint(root, range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b), collapsed: range.collapsed };
}

function editorPoint(root: HTMLElement, offset: number): [Node, number] {
  let remaining = Math.max(0, offset);
  for (let i = 0; i < root.childNodes.length; i++) {
    const child = root.childNodes[i]!;
    if (child.nodeType === Node.TEXT_NODE) {
      const length = (child as Text).length;
      if (remaining <= length) return [child, remaining];
      remaining -= length;
    } else if (isInlineRefEl(child) || isRealNewlineBr(child)) {
      if (remaining === 0) return [root, i];
      if (--remaining === 0) return [root, i + 1];
    }
  }
  const sentinel = isBrElement(root.lastChild) && !isRealNewlineBr(root.lastChild);
  return [root, root.childNodes.length - (sentinel ? 1 : 0)];
}

function restoreCaretOffset(root: HTMLElement, targetOffset: number): void {
  ownerWindowOf(root).getSelection()?.collapse(...editorPoint(root, targetOffset));
}

// 직접 복원한 커서와 IME 확정 위치는 브라우저가 자동으로 보여 주지 않을 수 있다.
// 입력창 높이가 바뀐 뒤 대화 목록은 그대로 두고 편집기 안에서만 스크롤한다.
function revealCaretAfterLayout(root: HTMLElement): void {
  const doc = ownerDocumentOf(root);
  const win = ownerWindowOf(root);
  win.requestAnimationFrame(() => {
    if (doc.activeElement !== root || root.scrollHeight <= root.clientHeight) return;
    const selection = win.getSelection();
    if (!selection?.isCollapsed || !selection.rangeCount || !root.contains(selection.anchorNode)) return;
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    if (!caret.height) return;
    const top = root.getBoundingClientRect().top + root.clientTop;
    const bottom = top + root.clientHeight;
    if (caret.bottom > bottom) root.scrollTop += Math.ceil(caret.bottom - bottom);
    else if (caret.top < top) root.scrollTop -= Math.ceil(top - caret.top);
  });
}

function ensureTrailingSentinelBr(root: HTMLElement): void {
  const last = root.lastChild;
  const needsSentinel = Boolean(last && isRealNewlineBr(last));
  const isSentinel = (node: Node | null): boolean =>
    Boolean(node && node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR" && (node as HTMLElement).dataset.sentinel === "1");
  const alreadyValid = !needsSentinel && isSentinel(last) && isRealNewlineBr(last?.previousSibling ?? null);
  const brs = root.getElementsByTagName("br");
  if (alreadyValid && brs.length > 0) {
    // 마지막 센티널 하나만 있으면 DOM을 건드리지 않는다.
    let extraSentinels = false;
    for (let i = 0; i < brs.length; i += 1) {
      const br = brs[i]!;
      if (br !== last && br.dataset.sentinel === "1") {
        extraSentinels = true;
        break;
      }
    }
    if (!extraSentinels) return;
  } else if (!needsSentinel && brs.length === 0) {
    return;
  }
  for (let i = brs.length - 1; i >= 0; i -= 1) {
    const br = brs[i]!;
    if (br.dataset.sentinel === "1") br.remove();
  }
  const tail = root.lastChild;
  if (tail && isRealNewlineBr(tail)) {
    const sentinel = ownerDocumentOf(root).createElement("br");
    sentinel.dataset.sentinel = "1";
    root.appendChild(sentinel);
  }
}

function mayHaveDeckTrigger(
  nodes: readonly ComposerEditorNode[],
  allowAt: boolean,
  allowSlash: boolean,
): boolean {
  if (!allowAt && !allowSlash) return false;
  if (allowSlash && nodes.length > 0 && nodes[0]!.type === "text" && nodes[0]!.text.startsWith("/")) {
    return true;
  }
  if (allowAt) {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]!;
      if (node.type === "text" && node.text.includes("@")) return true;
    }
  }
  return false;
}

function sameDeckTrigger(a: ComposerDeckTrigger | null, b: ComposerDeckTrigger | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.mode === b.mode && a.start === b.start && a.end === b.end && a.query === b.query;
}

function renderNodesToDom(root: HTMLElement, nodes: readonly ComposerEditorNode[], caretOffset?: number): void {
  const doc = ownerDocumentOf(root);
  root.replaceChildren();
  for (const node of nodes) {
    if (node.type === "text") {
      if (node.text.length > 0) root.appendChild(doc.createTextNode(node.text));
    } else if (node.type === "mention") {
      root.appendChild(createInlineRefSpan(doc, node.ref));
    } else if (node.type === "br") {
      root.appendChild(createNewlineBr(doc));
    }
  }
  ensureTrailingSentinelBr(root);
  root.classList.toggle("is-empty", isEditorEmpty(nodes));
  if (typeof caretOffset === "number") {
    restoreCaretOffset(root, caretOffset);
    revealCaretAfterLayout(root);
  }
}

function dropRangeFromPoint(doc: Document, x: number, y: number): Range | null {
  if (typeof doc.caretRangeFromPoint === "function") return doc.caretRangeFromPoint(x, y);
  const pos = (doc as Document & {
    caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null;
  }).caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const range = doc.createRange();
  range.setStart(pos.offsetNode, pos.offset);
  return range;
}

function defaultRefIcon(ref: ComposerInlineRef): ReactNode {
  if (ref.kind === "plugin") return <ComposerPluginIcon iconUrl={ref.iconUrl} />;
  if (ref.emoji) return <RefEmoji emoji={ref.emoji} />;
  if (ref.iconKey) return <ComposerRefIcon name={ref.iconKey} />;
  switch (ref.kind) {
    case "file": return <ComposerRefIcon name="folder" />;
    case "objective": return <ComposerRefIcon name="target" />;
    case "commodore":
    case "member": return <ComposerRefIcon name="person" />;
    case "broadcast": return <ComposerRefIcon name="users" />;
    case "agent": return <ComposerRefIcon name="spark" />;
    case "tool": return <ComposerRefIcon name={ref.id === "computer" ? "desktop" : ref.id === "chrome" ? "chrome" : "browser"} />;
    case "tab": return <ComposerRefIcon name="browser" />;
  }
}

function clampNodesMaxLength(nodes: readonly ComposerEditorNode[], maxLength: number | undefined): readonly ComposerEditorNode[] {
  if (maxLength === undefined || maxLength <= 0) return nodes;
  let remaining = maxLength;
  const out: ComposerEditorNode[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      if (remaining <= 0) continue;
      if (node.text.length <= remaining) {
        out.push(node);
        remaining -= node.text.length;
      } else {
        out.push({ type: "text", text: node.text.slice(0, remaining) });
        remaining = 0;
      }
    } else if (node.type === "br") {
      if (remaining <= 0) continue;
      out.push(node);
      remaining -= 1;
    } else {
      out.push(node);
    }
  }
  return out;
}

export const RichInlineEditor = forwardRef<RichInlineEditorHandle, RichInlineEditorProps>(
  function RichInlineEditor(props, ref) {
    const {
      value,
      disabled = false,
      className,
      placeholder,
      ariaLabel,
      ariaDescribedBy,
      ariaControls,
      ariaExpanded,
      ariaActiveDescendant,
      allowSlash = true,
      allowAt = true,
      renderRefIcon,
    } = props;

    const rootRef = useRef<HTMLDivElement | null>(null);
    const emittedRef = useRef<readonly ComposerEditorNode[] | null>(null);
    const lastEmittedValueRef = useRef<readonly ComposerEditorNode[] | null>(null);
    const historyRef = useRef(createEditorHistory(value, totalEditorUnits(value)));
    const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const composingRef = useRef(false);
    const deferredChangeRef = useRef(false);
    const isEmptyRef = useRef(isEditorEmpty(value));
    const compositionDirtyNotifiedRef = useRef(false);
    const lastTriggerRef = useRef<ComposerDeckTrigger | null>(null);
    const pendingImeCommitRef = useRef<(() => void) | null>(null);
    const pendingExternalValueRef = useRef<readonly ComposerEditorNode[] | null>(null);
    const emittedDuringCompRef = useRef<(readonly ComposerEditorNode[])[]>([]);
    const slotsRef = useRef<readonly IconSlot[]>([]);
    const [slots, setSlots] = useState<readonly IconSlot[]>([]);
    const latest = useRef(props);
    latest.current = props;

    const clearTypingTimer = useCallback(() => {
      if (typingTimerRef.current !== null) {
        clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
      }
    }, []);

    useEffect(() => () => {
      clearTypingTimer();
    }, [clearTypingTimer]);

    const scanIconSlots = useCallback((nodesHint?: readonly ComposerEditorNode[]) => {
      const root = rootRef.current;
      if (!root) return;
      if (nodesHint && slotsRef.current.length === 0 && !nodesHint.some((node) => node.type === "mention")) {
        return;
      }
      const next: IconSlot[] = [];
      let index = 0;
      for (const el of root.querySelectorAll<HTMLElement>(".fc-inline-ref")) {
        const iconHost = el.querySelector<HTMLElement>(".fc-inline-ref-marks");
        if (!iconHost) continue;
        const parsed = readInlineRefFromEl(el);
        next.push({ node: iconHost, ref: parsed, key: `${parsed.kind}:${parsed.id}:${index++}` });
      }
      const current = slotsRef.current;
      if (current.length === next.length && current.every((slot, i) => slot.node === next[i]!.node && slot.key === next[i]!.key)) {
        return;
      }
      const known = new Set(current.map((slot) => slot.node));
      for (const slot of next) {
        if (!known.has(slot.node)) slot.node.replaceChildren();
      }
      slotsRef.current = next;
      setSlots(next);
    }, []);

    const emitTrigger = useCallback((next: ComposerDeckTrigger | null) => {
      if (sameDeckTrigger(lastTriggerRef.current, next)) return;
      lastTriggerRef.current = next;
      latest.current.onTriggerChange?.(next);
    }, []);

    const evaluateTrigger = useCallback((nodesOverride?: readonly ComposerEditorNode[], caretOverride?: number) => {
      const root = rootRef.current;
      const cb = latest.current.onTriggerChange;
      if (!cb) return;
      if (!root || latest.current.disabled || ownerDocumentOf(root).activeElement !== root) {
        emitTrigger(null);
        return;
      }
      const allowSlash = latest.current.allowSlash ?? true;
      const allowAt = latest.current.allowAt ?? true;
      if (nodesOverride && !mayHaveDeckTrigger(nodesOverride, allowAt, allowSlash)) {
        emitTrigger(null);
        return;
      }
      if (caretOverride === undefined) {
        const sel = ownerWindowOf(root).getSelection();
        if (!sel || sel.rangeCount === 0 || !sel.isCollapsed || !root.contains(sel.getRangeAt(0).startContainer)) {
          emitTrigger(null);
          return;
        }
      }
      const nodes = nodesOverride ?? serializeDomToNodes(root);
      if (!nodesOverride && !mayHaveDeckTrigger(nodes, allowAt, allowSlash)) {
        emitTrigger(null);
        return;
      }
      const caret = caretOverride ?? getCaretOffset(root);
      const trigger = detectDeckTrigger(nodes, caret, { allowSlash, allowAt });
      emitTrigger(trigger);
    }, [emitTrigger]);

    const commitHistoryNow = useCallback((nodes: readonly ComposerEditorNode[], caret: number, force = false) => {
      clearTypingTimer();
      historyRef.current.commit(nodes, caret, force);
    }, [clearTypingTimer]);

    const scheduleTypingHistory = useCallback(() => {
      clearTypingTimer();
      typingTimerRef.current = setTimeout(() => {
        typingTimerRef.current = null;
        const root = rootRef.current;
        if (!root) return;
        historyRef.current.commit(serializeDomToNodes(root), getCaretOffset(root), false);
      }, 360);
    }, [clearTypingTimer]);

    const applyAndEmitNodes = useCallback((nextNodes: readonly ComposerEditorNode[], caretOffset: number, options?: { readonly recordHistory?: boolean; readonly focus?: boolean }) => {
      const root = rootRef.current;
      if (!root) return;
      const clamped = normalizeEditorNodes(clampNodesMaxLength(nextNodes, latest.current.maxLength));
      const boundedCaret = Math.min(caretOffset, totalEditorUnits(clamped));
      if (options?.recordHistory !== false) {
        commitHistoryNow(serializeDomToNodes(root), getCaretOffset(root), false);
      }
      renderNodesToDom(root, clamped, boundedCaret);
      isEmptyRef.current = isEditorEmpty(clamped);
      deferredChangeRef.current = false;
      emittedRef.current = clamped;
      lastEmittedValueRef.current = clamped;
      scanIconSlots(clamped);
      if (options?.recordHistory !== false) {
        commitHistoryNow(clamped, boundedCaret, true);
      }
      if (options?.focus) root.focus({ preventScroll: true });
      if (!sameEditorNodes(clamped, latest.current.value)) {
        latest.current.onChange(clamped);
      }
      evaluateTrigger(clamped, boundedCaret);
    }, [commitHistoryNow, scanIconSlots, evaluateTrigger]);

    const emitFromDom = useCallback((options?: { readonly deferDuringComposition?: boolean }): readonly ComposerEditorNode[] | null => {
      const root = rootRef.current;
      if (!root) return null;
      ensureTrailingSentinelBr(root);
      const raw = serializeDomToNodes(root);
      const clamped = clampNodesMaxLength(raw, latest.current.maxLength);
      const wasClamped = clamped !== raw && !sameEditorNodes(clamped, raw);
      if (wasClamped) {
        const caret = Math.min(getCaretOffset(root), totalEditorUnits(clamped));
        renderNodesToDom(root, clamped, caret);
      }
      const nextEmpty = isEditorEmpty(clamped);
      const emptyChanged = nextEmpty !== isEmptyRef.current;
      if (emptyChanged) {
        isEmptyRef.current = nextEmpty;
        root.classList.toggle("is-empty", nextEmpty);
      }
      emittedRef.current = clamped;
      scanIconSlots(clamped);
      const allowSlash = latest.current.allowSlash ?? true;
      const allowAt = latest.current.allowAt ?? true;
      const shouldDefer = Boolean(
        options?.deferDuringComposition
        && composingRef.current
        && compositionDirtyNotifiedRef.current
        && !emptyChanged
        && !wasClamped
        && lastTriggerRef.current === null
        && !mayHaveDeckTrigger(clamped, allowAt, allowSlash),
      );
      if (shouldDefer) {
        deferredChangeRef.current = true;
      } else {
        deferredChangeRef.current = false;
        if (composingRef.current) compositionDirtyNotifiedRef.current = true;
        lastEmittedValueRef.current = clamped;
        if (!sameEditorNodes(clamped, latest.current.value)) {
          if (composingRef.current) emittedDuringCompRef.current.push(clamped);
          latest.current.onChange(clamped);
        }
      }
      return clamped;
    }, [scanIconSlots]);

    const applyExternalValue = useCallback((root: HTMLDivElement, nextValue: readonly ComposerEditorNode[]) => {
      const normalized = normalizeEditorNodes(nextValue);
      const endOffset = totalEditorUnits(normalized);
      const focused = ownerDocumentOf(root).activeElement === root;
      renderNodesToDom(root, normalized, focused ? endOffset : undefined);
      // 대화 전환 시 포커스가 늦게 오거나 다른 곳에 남아도 쓰던 줄부터 보인다.
      const saved = latest.current.selectionMemory?.current;
      if (saved?.scrollTop !== undefined) root.scrollTop = saved.scrollTop;
      const nextEmpty = isEditorEmpty(normalized);
      isEmptyRef.current = nextEmpty;
      root.classList.toggle("is-empty", nextEmpty);
      deferredChangeRef.current = false;
      emittedRef.current = normalized;
      lastEmittedValueRef.current = normalized;
      historyRef.current.reset(normalized, endOffset);
      scanIconSlots(normalized);
      if (focused) evaluateTrigger(normalized, endOffset);
      return normalized;
    }, [scanIconSlots, evaluateTrigger]);

    // 바깥 값 변경(초안 복원·전송 후 비우기·대화 전환 등)만 DOM 을 재구축한다.
    useLayoutEffect(() => {
      const root = rootRef.current;
      if (!root) return;
      if (emittedRef.current && sameEditorNodes(emittedRef.current, value)) {
        pendingExternalValueRef.current = null;
        return;
      }
      if (deferredChangeRef.current && lastEmittedValueRef.current && sameEditorNodes(lastEmittedValueRef.current, value)) return;
      // 조합 중 DOM 을 다시 쓰면 입력기 조합 범위가 끊겨 조합하던 글자가 사라진다.
      // 우리가 보낸 이전 값의 늦은 반향은 버리고, 외부 갱신은 보류했다가 조합이 끝난 뒤 반영한다.
      if (composingRef.current) {
        const isStaleEcho = emittedDuringCompRef.current.some((prev) => sameEditorNodes(prev, value));
        if (!isStaleEcho) pendingExternalValueRef.current = value;
        return;
      }
      pendingExternalValueRef.current = null;
      applyExternalValue(root, value);
    }, [value, applyExternalValue]);

    const rememberSelection = useCallback(() => {
      const root = rootRef.current;
      const memory = latest.current.selectionMemory;
      if (!root || !memory) return;
      const sel = ownerWindowOf(root).getSelection();
      if (!sel?.anchorNode || !sel.focusNode || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return;
      const anchor = getLinearOffsetFromPoint(root, sel.anchorNode, sel.anchorOffset);
      memory.current = {
        anchor,
        focus: sel.isCollapsed ? anchor : getLinearOffsetFromPoint(root, sel.focusNode, sel.focusOffset),
        scrollTop: root.scrollTop,
      };
    }, []);

    // 조합 도중 전환하면 blur·compositionend 없이 편집기가 사라질 수 있다.
    useLayoutEffect(() => () => {
      if (!latest.current.selectionMemory) return;
      if (deferredChangeRef.current && emittedRef.current) latest.current.onChange(emittedRef.current);
      rememberSelection();
    }, [rememberSelection]);

    useEffect(() => {
      const doc = rootRef.current?.ownerDocument ?? document;
      const onSelectionChange = () => {
        const root = rootRef.current;
        if (!root || doc.activeElement !== root || composingRef.current) return;
        // 창보다 먼저 초점을 받으면 커서가 맨 앞에 놓인다. 사람이 옮긴 것이 아니므로 기억하던 자리를 덮지 않는다.
        if (!doc.hasFocus()) return;
        rememberSelection();
        const allowSlash = latest.current.allowSlash ?? true;
        const allowAt = latest.current.allowAt ?? true;
        if (lastTriggerRef.current === null && emittedRef.current && !mayHaveDeckTrigger(emittedRef.current, allowAt, allowSlash)) {
          return;
        }
        evaluateTrigger();
      };
      doc.addEventListener("selectionchange", onSelectionChange);
      return () => doc.removeEventListener("selectionchange", onSelectionChange);
    }, [evaluateTrigger, rememberSelection]);

    useEffect(() => {
      if (disabled) emitTrigger(null);
    }, [disabled, emitTrigger]);

    // 소프트 키보드 Enter·문단 삽입·서식 단축키를 가로채 명시적 <br data-nl="1"> 규약을 지킨다.
    useEffect(() => {
      const root = rootRef.current;
      if (!root) return;
      const onBeforeInput = (event: InputEvent) => {
        if (latest.current.disabled) {
          event.preventDefault();
          return;
        }
        const type = event.inputType;
        if (type.startsWith("format") || type === "insertFromDrop" || type === "insertFromPasteAsQuotation") {
          event.preventDefault();
          return;
        }
        if (type === "insertParagraph" || type === "insertLineBreak") {
          event.preventDefault();
          const sel = getSelectionOffsets(root);
          const start = sel?.start ?? getCaretOffset(root);
          const end = sel?.end ?? start;
          const next = spliceEditorNodes(serializeDomToNodes(root), start, end, [{ type: "br" }]);
          applyAndEmitNodes(next, start + 1);
        }
      };
      root.addEventListener("beforeinput", onBeforeInput);
      return () => root.removeEventListener("beforeinput", onBeforeInput);
    }, [applyAndEmitNodes]);

    const restoreSelection = useCallback((root: HTMLDivElement) => {
      const saved = latest.current.selectionMemory?.current;
      if (!saved || composingRef.current) return;
      ownerWindowOf(root).getSelection()?.setBaseAndExtent(...editorPoint(root, saved.anchor), ...editorPoint(root, saved.focus));
      if (saved.scrollTop !== undefined) root.scrollTop = saved.scrollTop;
    }, []);

    useImperativeHandle(ref, () => ({
      focus: (options) => {
        const root = rootRef.current;
        if (!root) return;
        const doc = ownerDocumentOf(root);
        const entering = doc.activeElement !== root;
        if (!entering && composingRef.current) return;
        root.focus(options);
        // 코드로 포커스를 돌려줄 때 focus 이벤트 뒤 브라우저가 선택을 맨 앞으로 접을 수 있다.
        const selection = getSelectionOffsets(root);
        if (entering && doc.activeElement === root && selection?.collapsed && selection.start === 0) {
          restoreSelection(root);
        } else if (!selection) {
          restoreCaretOffset(root, totalEditorUnits(serializeDomToNodes(root)));
        }
      },
      getElement: () => rootRef.current,
      placeCaretAtEnd: () => {
        const root = rootRef.current;
        if (!root) return;
        restoreCaretOffset(root, totalEditorUnits(serializeDomToNodes(root)));
      },
      insertTrigger: (char) => {
        const root = rootRef.current;
        if (!root || latest.current.disabled) return;
        root.focus({ preventScroll: true });
        const nodes = serializeDomToNodes(root);
        const sel = getSelectionOffsets(root);
        const caret = sel ? sel.start : totalEditorUnits(nodes);
        const end = sel ? sel.end : caret;
        if (char === "/") {
          applyAndEmitNodes([{ type: "text", text: "/" }], 1, { focus: true });
          return;
        }
        const prevText = nodesToPlainText(sliceEditorNodes(nodes, Math.max(0, caret - 1), caret));
        const needsSpace = prevText.length > 0 && !/\s$/.test(prevText);
        const insertText = needsSpace ? " @" : "@";
        const next = spliceEditorNodes(nodes, caret, end, [{ type: "text", text: insertText }]);
        applyAndEmitNodes(next, caret + insertText.length, { focus: true });
      },
      insertMention: (mentionRef, trigger, options) => {
        const root = rootRef.current;
        if (!root) return;
        const nodes = serializeDomToNodes(root);
        const { nodes: next, caret } = insertOrReplaceMention(nodes, trigger, mentionRef, options?.replacePredicate);
        applyAndEmitNodes(next, caret, { focus: true });
      },
      replaceRange: (start, end, text) => {
        const root = rootRef.current;
        if (!root) return;
        const nodes = serializeDomToNodes(root);
        const insert = text ? nodesFromPlainText(text) : [];
        const next = spliceEditorNodes(nodes, start, end, insert);
        applyAndEmitNodes(next, start + totalEditorUnits(insert), { focus: true });
      },
      getNodes: () => {
        const root = rootRef.current;
        return root ? serializeDomToNodes(root) : latest.current.value;
      },
      flush: () => {
        const root = rootRef.current;
        if (!root) return latest.current.value;
        return emitFromDom() ?? latest.current.value;
      },
      finishComposition: (nextNodes) => {
        const root = rootRef.current;
        if (!root) return;
        const wasComposing = composingRef.current;
        const hadDeferred = deferredChangeRef.current;
        if (!wasComposing && !hadDeferred) return;
        composingRef.current = false;
        compositionDirtyNotifiedRef.current = false;
        deferredChangeRef.current = false;
        emittedDuringCompRef.current = [];
        pendingExternalValueRef.current = null;
        pendingImeCommitRef.current = null;
        if (nextNodes !== undefined) applyExternalValue(root, nextNodes);
        if (wasComposing) {
          latest.current.onCompositionEnd?.();
          if (ownerDocumentOf(root).activeElement === root) {
            // Android WebView + 삼성 키보드는 DOM만 비우면 InputConnection 조합 버퍼를 남겨 둔다.
            // 초점을 옮기지 않고 inputMode(default ↔ text)만 한 번 전환해 단일 restartInput으로
            // 키보드 깜빡임과 이중 onStartInput 지연 없이 조합 버퍼만 비운다.
            root.inputMode = root.inputMode === "text" ? "" : "text";
          }
        }
      },
    }), [applyAndEmitNodes, applyExternalValue, emitFromDom, restoreSelection]);

    const performUndo = () => {
      const root = rootRef.current;
      if (!root) return;
      clearTypingTimer();
      const prev = historyRef.current.undo(serializeDomToNodes(root), getCaretOffset(root));
      if (!prev) return;
      renderNodesToDom(root, prev.nodes, prev.caret);
      isEmptyRef.current = isEditorEmpty(prev.nodes);
      deferredChangeRef.current = false;
      emittedRef.current = prev.nodes;
      lastEmittedValueRef.current = prev.nodes;
      scanIconSlots(prev.nodes);
      root.focus({ preventScroll: true });
      if (!sameEditorNodes(prev.nodes, latest.current.value)) latest.current.onChange(prev.nodes);
      evaluateTrigger(prev.nodes, prev.caret);
    };

    const performRedo = () => {
      const root = rootRef.current;
      if (!root) return;
      clearTypingTimer();
      const next = historyRef.current.redo();
      if (!next) return;
      renderNodesToDom(root, next.nodes, next.caret);
      isEmptyRef.current = isEditorEmpty(next.nodes);
      deferredChangeRef.current = false;
      emittedRef.current = next.nodes;
      lastEmittedValueRef.current = next.nodes;
      scanIconSlots(next.nodes);
      root.focus({ preventScroll: true });
      if (!sameEditorNodes(next.nodes, latest.current.value)) latest.current.onChange(next.nodes);
      evaluateTrigger(next.nodes, next.caret);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      if (!root || latest.current.disabled) return;

      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && (event.key.toLowerCase() === "z" || event.key.toLowerCase() === "y")) {
        event.preventDefault();
        if (event.key.toLowerCase() === "y" || event.shiftKey) performRedo();
        else performUndo();
        return;
      }

      const imeKey = composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229;
      if (imeKey) {
        if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
          const commit = latest.current.getPendingImeDeckCommit?.();
          if (commit) {
            event.preventDefault();
            if (composingRef.current) pendingImeCommitRef.current = commit;
            else window.setTimeout(commit, 0);
          }
        }
        return;
      }

      if (latest.current.onDeckKeyDown?.(event)) return;

      // 원자 Backspace / Delete: 뒤 공백은 브라우저가 1회로 지우고, 토큰 바로 앞뒤에서는 1회로 토큰 전체 삭제.
      if ((event.key === "Backspace" || event.key === "Delete") && !event.altKey && !event.metaKey && !event.ctrlKey) {
        const sel = getSelectionOffsets(root);
        if (sel && sel.collapsed) {
          const nodes = serializeDomToNodes(root);
          const checkOffset = event.key === "Backspace" ? sel.start - 1 : sel.start;
          if (checkOffset >= 0) {
            let pos = 0;
            for (const node of nodes) {
              const len = node.type === "text" ? node.text.length : 1;
              if (checkOffset >= pos && checkOffset < pos + len) {
                if (node.type === "mention") {
                  event.preventDefault();
                  const next = spliceEditorNodes(nodes, pos, pos + 1, []);
                  applyAndEmitNodes(next, pos);
                  return;
                }
                break;
              }
              pos += len;
            }
          }
        }
      }

      // Shift+Enter: 명시적 <br data-nl="1"> 줄바꿈
      if (event.key === "Enter" && event.shiftKey) {
        event.preventDefault();
        const sel = getSelectionOffsets(root);
        const start = sel?.start ?? getCaretOffset(root);
        const end = sel?.end ?? start;
        const next = spliceEditorNodes(serializeDomToNodes(root), start, end, [{ type: "br" }]);
        applyAndEmitNodes(next, start + 1);
        return;
      }

      latest.current.onKeyDown?.(event);
    };

    const replaceTab = (element: HTMLElement, next: ComposerInlineRef) => {
      const root = rootRef.current;
      if (!root || latest.current.disabled || composingRef.current || !root.contains(element)) return;
      const nodes = serializeDomToNodes(root);
      const index = nodes.findIndex((node) => node.type === "mention" && node.ref.kind === "tab" && node.ref.id === element.dataset.refId);
      if (index < 0 || nodes.some((node) => node.type === "mention" && node.ref.kind === "tab" && node.ref.id === next.id)) return;
      const updated = nodes.slice();
      updated[index] = { type: "mention", ref: next };
      const caret = getSelectionOffsets(root)?.start ?? latest.current.selectionMemory?.current?.focus ?? getCaretOffset(root);
      applyAndEmitNodes(updated, caret, { focus: true });
    };

    const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      const target = isElementNode(event.target) ? event.target.closest(".fc-inline-ref") : null;
      if (!root || !target || !root.contains(target) || latest.current.disabled || event.button !== 0) return;
      if (isElementNode(event.target) && event.target.closest("button")) return;
      event.preventDefault();
      root.focus({ preventScroll: true });
      const rect = target.getBoundingClientRect();
      const after = event.clientX >= rect.left + rect.width / 2;
      const idx = Array.from(root.childNodes).indexOf(target);
      if (idx < 0) return;
      const sel = ownerWindowOf(root).getSelection();
      const range = ownerDocumentOf(root).createRange();
      range.setStart(root, after ? idx + 1 : idx);
      range.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(range);
      evaluateTrigger();
    };

    const handleCopy = (event: ClipboardEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      if (!root) return;
      const sel = getSelectionOffsets(root);
      if (!sel || sel.collapsed) return;
      const sliced = sliceEditorNodes(serializeDomToNodes(root), sel.start, sel.end);
      event.preventDefault();
      event.clipboardData.setData("text/plain", nodesToPlainText(sliced));
      event.clipboardData.setData(FLEET_COMPOSER_CLIPBOARD_MIME, JSON.stringify(sliced));
    };

    const handleCut = (event: ClipboardEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      if (!root || latest.current.disabled) return;
      const sel = getSelectionOffsets(root);
      if (!sel || sel.collapsed) return;
      const nodes = serializeDomToNodes(root);
      const sliced = sliceEditorNodes(nodes, sel.start, sel.end);
      event.preventDefault();
      event.clipboardData.setData("text/plain", nodesToPlainText(sliced));
      event.clipboardData.setData(FLEET_COMPOSER_CLIPBOARD_MIME, JSON.stringify(sliced));
      const next = spliceEditorNodes(nodes, sel.start, sel.end, []);
      applyAndEmitNodes(next, sel.start);
    };

    const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      if (!root || latest.current.disabled) return;
      event.preventDefault();
      const { onFiles, isFile } = latest.current;
      const files = Array.from(event.clipboardData.files).filter((file) => (isFile ? isFile(file) : false));
      if (files.length > 0) {
        onFiles?.(files);
        return;
      }
      const custom = event.clipboardData.getData(FLEET_COMPOSER_CLIPBOARD_MIME);
      const sel = getSelectionOffsets(root);
      const start = sel?.start ?? getCaretOffset(root);
      const end = sel?.end ?? start;
      const nodes = serializeDomToNodes(root);
      let insertNodes = custom ? parseClipboardComposerNodes(custom) : null;
      if (!insertNodes || insertNodes.length === 0) {
        const plain = event.clipboardData.getData("text/plain");
        insertNodes = nodesFromPlainText(plain);
        if (latest.current.mapPlainPaste && insertNodes.length) {
          const source = nodesToReferenceValue(nodes).text;
          insertNodes = latest.current.mapPlainPaste(nodesToPlainText(insertNodes), source.slice(0, start), source.slice(end)) ?? insertNodes;
        }
      }
      if (insertNodes.length === 0) return;
      const next = spliceEditorNodes(nodes, start, end, insertNodes);
      applyAndEmitNodes(next, start + totalEditorUnits(insertNodes));
    };

    const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
      if (latest.current.disabled) return;
      const types = event.dataTransfer.types;
      if (types.includes("text/plain") || types.includes("Files")) event.preventDefault();
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      if (!root || latest.current.disabled) return;
      event.preventDefault();
      const { onFiles, isFile } = latest.current;
      const files = Array.from(event.dataTransfer.files).filter((file) => (isFile ? isFile(file) : false));
      if (files.length > 0) {
        onFiles?.(files);
        return;
      }
      const text = event.dataTransfer.getData("text/plain");
      if (!text) return;
      const range = dropRangeFromPoint(ownerDocumentOf(root), event.clientX, event.clientY);
      let dropOffset = totalEditorUnits(serializeDomToNodes(root));
      if (range && root.contains(range.startContainer)) {
        const inToken = isElementNode(range.startContainer)
          ? range.startContainer.closest(".fc-inline-ref")
          : range.startContainer.parentElement?.closest(".fc-inline-ref");
        if (inToken && root.contains(inToken)) {
          const idx = Array.from(root.childNodes).indexOf(inToken);
          dropOffset = getLinearOffsetFromPoint(root, root, idx + 1);
        } else {
          dropOffset = getLinearOffsetFromPoint(root, range.startContainer, range.startOffset);
        }
      }
      const insertNodes = nodesFromPlainText(text);
      if (insertNodes.length === 0) return;
      const next = spliceEditorNodes(serializeDomToNodes(root), dropOffset, dropOffset, insertNodes);
      applyAndEmitNodes(next, dropOffset + totalEditorUnits(insertNodes), { focus: true });
    };

    const handleCompositionStart = (_event: CompositionEvent<HTMLDivElement>) => {
      composingRef.current = true;
      compositionDirtyNotifiedRef.current = false;
      pendingExternalValueRef.current = null;
      // 조합 시작 시점에 value 가 아직 emittedRef 를 따라오지 못한 경우에만 직전 값을 반향 후보로 남긴다.
      // 이미 따라왔다면 이후 그 값으로 돌아오는 변경은 진짜 외부 갱신(비우기·초안 전환 등)이다.
      emittedDuringCompRef.current = emittedRef.current && !sameEditorNodes(emittedRef.current, latest.current.value)
        ? [emittedRef.current]
        : [];
      latest.current.onCompositionStart?.();
    };

    const handleCompositionEnd = (_event: CompositionEvent<HTMLDivElement>) => {
      if (!composingRef.current && !deferredChangeRef.current && !pendingExternalValueRef.current) return;
      composingRef.current = false;
      compositionDirtyNotifiedRef.current = false;
      emittedDuringCompRef.current = [];
      const pendingExternal = pendingExternalValueRef.current;
      pendingExternalValueRef.current = null;
      const nodes = pendingExternal && rootRef.current
        ? applyExternalValue(rootRef.current, pendingExternal)
        : emitFromDom();
      if (rootRef.current) revealCaretAfterLayout(rootRef.current);
      rememberSelection();
      latest.current.onCompositionEnd?.();
      const pending = pendingImeCommitRef.current;
      pendingImeCommitRef.current = null;
      if (pending) {
        window.setTimeout(pending, 0);
        return;
      }
      if (!pendingExternal && nodes) evaluateTrigger(nodes);
      scheduleTypingHistory();
    };

    return (
      <>
        <div
          ref={rootRef}
          className={`${className} fc-rich-editor${isEditorEmpty(value) ? " is-empty" : ""}`}
          data-testid={props.testId}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          aria-placeholder={placeholder}
          aria-disabled={disabled || undefined}
          aria-describedby={ariaDescribedBy}
          aria-autocomplete={allowAt || allowSlash ? "list" : undefined}
          aria-controls={ariaControls}
          aria-expanded={ariaExpanded}
          aria-activedescendant={ariaActiveDescendant}
          data-placeholder={placeholder}
          spellCheck={false}
          tabIndex={disabled ? -1 : 0}
          onInput={() => {
            const nodes = emitFromDom({ deferDuringComposition: true });
            if (!composingRef.current) {
              rememberSelection();
              if (nodes) evaluateTrigger(nodes);
              scheduleTypingHistory();
            } else if (nodes) {
              // 한글 조합 중에도 쿼리 필터링을 갱신한다(Enter 선택만 조합 완료 뒤로 지연).
              evaluateTrigger(nodes);
            }
          }}
          onKeyDown={handleKeyDown}
          onKeyUp={(event) => latest.current.onKeyUp?.(event)}
          onMouseDown={handleMouseDown}
          onCopy={handleCopy}
          onCut={handleCut}
          onPaste={handlePaste}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          onScroll={(event) => {
            // 선택 범위를 바꾸지 않고 휠로만 이동한 경우도 기억한다.
            const saved = latest.current.selectionMemory?.current;
            if (saved) saved.scrollTop = event.currentTarget.scrollTop;
          }}
          onFocus={(event) => {
            restoreSelection(event.currentTarget);
            evaluateTrigger();
            latest.current.onFocus?.();
          }}
          onBlur={() => {
            if (composingRef.current || deferredChangeRef.current) {
              composingRef.current = false;
              compositionDirtyNotifiedRef.current = false;
              emittedDuringCompRef.current = [];
              const pendingExternal = pendingExternalValueRef.current;
              pendingExternalValueRef.current = null;
              if (pendingExternal && rootRef.current) {
                applyExternalValue(rootRef.current, pendingExternal);
              } else {
                emitFromDom();
              }
            }
            rememberSelection();
            emitTrigger(null);
            latest.current.onBlur?.();
          }}
        />
        {slots.map((slot) => {
          const custom = renderRefIcon?.(slot.ref);
          const objective = slot.ref.kind === "objective" || slot.ref.kind === "peerObjective";
          const own = objective && custom === undefined && !slot.ref.emoji;
          const content = own ? <ObjectiveIcon referenceId={slot.ref.id} /> : custom !== undefined ? custom : defaultRefIcon(slot.ref);
          const tab = slot.ref.kind === "tab" ? slot.node.parentElement : null;
          const status = tab && props.renderTabStatus?.(slot.ref, tab, (next) => replaceTab(tab, next));
          return <Fragment key={slot.key}>
            {createPortal(<>
              <span className="fc-inline-ref-icon" aria-hidden={own ? undefined : true}>{content}</span>
              {objective && !own && <SwarmGlyph referenceId={slot.ref.id} />}
            </>, slot.node)}
            {status}
          </Fragment>;
        })}
      </>
    );
  },
);
