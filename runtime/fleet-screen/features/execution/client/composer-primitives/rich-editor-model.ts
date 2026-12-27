import { CONVERSATION_REFERENCE_MARK, type ConversationReferenceKind } from "@fleet-console/protocol/features/execution/shared/conversation/references";

/**
 * 공용 리치 인라인 에디터의 순수 데이터 모델과 편집 연산.
 *
 * 사령관·지휘관·태스크포스 세 표면이 같은 노드 표현(`text` · `br` · `mention`)과
 * 결정적 스냅샷 실행 취소·다시 실행, 문장 중간 `@` / 문두 `/` 트리거 판정,
 * `application/x-fleet-composer` 클립보드 직렬화를 공유한다.
 */

export type ComposerRefTone = "blue" | "red" | "emerald" | "violet" | "amber" | "teal" | "rose" | "indigo";

export type ComposerRefIconKey =
  | "plugin"
  | "file"
  | "folder"
  | "image"
  | "quote"
  | "person"
  | "users"
  | "target"
  | "spark"
  | "terminal"
  | "sliders"
  | "browser"
  | "chrome"
  | "desktop";

export interface ComposerInlineRef {
  readonly id: string;
  readonly label: string;
  readonly kind: ConversationReferenceKind;
  /** @로 붙인 시점의 비교 기준. 전송할 문서 조건과는 별개다. */
  readonly draftDocumentId?: string;
  readonly commodoreId?: string;
  /** 제독 작전의 표식. */
  readonly emoji?: string;
  readonly tone?: ComposerRefTone;
  /** 보조 설명 등 메타 정보. */
  readonly detail?: string;
  readonly iconKey?: ComposerRefIconKey;
  readonly iconUrl?: string;
}

export type ComposerEditorNode =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "br" }
  | { readonly type: "mention"; readonly ref: ComposerInlineRef };

export interface ComposerDeckTrigger {
  readonly mode: "at" | "slash";
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

export const FLEET_COMPOSER_CLIPBOARD_MIME = "application/x-fleet-composer";

const VALID_TONES = new Set<string>(["blue", "red", "emerald", "violet", "amber", "teal", "rose", "indigo"]);
const VALID_KINDS = new Set<string>(["objective", "peerObjective", "commodore", "taskforce", "operation", "plugin", "tool", "tab", "member", "broadcast", "agent"]);
const VALID_ICONS = new Set<string>(["plugin", "file", "folder", "image", "quote", "person", "users", "target", "spark", "terminal", "sliders", "browser", "chrome", "desktop"]);

export function stripReferenceMarks(text: string): string {
  return text.split(CONVERSATION_REFERENCE_MARK).join("");
}

/** 인접한 텍스트 노드를 합치고 빈 텍스트 노드를 걷어 정규화한다. */
export function normalizeEditorNodes(nodes: readonly ComposerEditorNode[]): readonly ComposerEditorNode[] {
  const out: ComposerEditorNode[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      const clean = stripReferenceMarks(node.text);
      if (!clean) continue;
      const last = out[out.length - 1];
      if (last?.type === "text") {
        out[out.length - 1] = { type: "text", text: last.text + clean };
      } else {
        out.push({ type: "text", text: clean });
      }
    } else if (node.type === "br") {
      out.push({ type: "br" });
    } else {
      out.push({ type: "mention", ref: { ...node.ref } });
    }
  }
  return out;
}

export function nodesFromPlainText(text: string): readonly ComposerEditorNode[] {
  const clean = stripReferenceMarks(text).replace(/\r\n?/g, "\n");
  if (!clean) return [];
  const out: ComposerEditorNode[] = [];
  const lines = clean.split("\n");
  lines.forEach((line, index) => {
    if (index > 0) out.push({ type: "br" });
    if (line.length > 0) out.push({ type: "text", text: line });
  });
  return out;
}

export function nodesFromReferenceValue(
  text: string,
  refs: readonly ComposerInlineRef[],
): readonly ComposerEditorNode[] {
  if (!text && refs.length === 0) return [];
  const out: ComposerEditorNode[] = [];
  let refIndex = 0;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) out.push({ type: "br" });
    line.split(CONVERSATION_REFERENCE_MARK).forEach((piece, pieceIndex) => {
      if (pieceIndex > 0) {
        const ref = refs[refIndex];
        refIndex += 1;
        if (ref) out.push({ type: "mention", ref });
      }
      if (piece.length > 0) out.push({ type: "text", text: piece });
    });
  });
  return normalizeEditorNodes(out);
}

/** U+FFFC 본문 + 순서대로 짝지은 참조 목록으로 직렬화한다(사령관·TF 공용). */
export function nodesToReferenceValue(nodes: readonly ComposerEditorNode[]): {
  readonly text: string;
  readonly references: readonly ComposerInlineRef[];
} {
  let text = "";
  const references: ComposerInlineRef[] = [];
  for (const node of nodes) {
    if (node.type === "text") text += stripReferenceMarks(node.text);
    else if (node.type === "br") text += "\n";
    else {
      text += CONVERSATION_REFERENCE_MARK;
      references.push(node.ref);
    }
  }
  return { text, references };
}

/** 클립보드 `text/plain` 및 일반 읽기용 평문. */
export function nodesToPlainText(nodes: readonly ComposerEditorNode[]): string {
  return nodes.map((node) => (node.type === "text" ? node.text : node.type === "br" ? "\n" : node.ref.label)).join("");
}

export function totalEditorUnits(nodes: readonly ComposerEditorNode[]): number {
  let total = 0;
  for (const node of nodes) total += node.type === "text" ? node.text.length : 1;
  return total;
}

export function isEditorEmpty(nodes: readonly ComposerEditorNode[]): boolean {
  return nodes.length === 0 || (nodes.length === 1 && nodes[0]!.type === "text" && nodes[0]!.text.length === 0);
}

export function hasSendableNodes(nodes: readonly ComposerEditorNode[]): boolean {
  return nodes.some((node) => node.type === "mention" || (node.type === "text" && node.text.trim().length > 0));
}

export function editorNodesKey(nodes: readonly ComposerEditorNode[]): string {
  return JSON.stringify(nodes);
}

export function sameEditorNodes(a: readonly ComposerEditorNode[], b: readonly ComposerEditorNode[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.type !== right.type) return false;
    if (left.type === "text" && right.type === "text") {
      if (left.text !== right.text) return false;
    } else if (left.type === "mention" && right.type === "mention") {
      if (
        left.ref.id !== right.ref.id
        || left.ref.kind !== right.ref.kind
        || left.ref.draftDocumentId !== right.ref.draftDocumentId
        || left.ref.commodoreId !== right.ref.commodoreId
        || left.ref.emoji !== right.ref.emoji
        || left.ref.label !== right.ref.label
        || left.ref.detail !== right.ref.detail
        || left.ref.tone !== right.ref.tone
        || left.ref.iconKey !== right.ref.iconKey
        || left.ref.iconUrl !== right.ref.iconUrl
      ) {
        return false;
      }
    }
  }
  return true;
}

export function spliceEditorNodes(
  nodes: readonly ComposerEditorNode[],
  startOffset: number,
  endOffset: number,
  insertNodes: readonly ComposerEditorNode[],
): readonly ComposerEditorNode[] {
  const start = Math.max(0, Math.min(startOffset, endOffset));
  const end = Math.max(start, endOffset);
  const out: ComposerEditorNode[] = [];
  let pos = 0;
  let inserted = false;

  const pushNode = (node: ComposerEditorNode) => {
    if (node.type === "text") {
      const clean = stripReferenceMarks(node.text);
      if (!clean) return;
      const last = out[out.length - 1];
      if (last?.type === "text") {
        out[out.length - 1] = { type: "text", text: last.text + clean };
      } else {
        out.push({ type: "text", text: clean });
      }
    } else {
      out.push(node);
    }
  };

  for (const node of nodes) {
    const len = node.type === "text" ? node.text.length : 1;
    const nodeStart = pos;
    const nodeEnd = pos + len;
    if (nodeEnd <= start) {
      pushNode(node);
    } else if (nodeStart >= end) {
      if (!inserted) {
        for (const item of insertNodes) pushNode(item);
        inserted = true;
      }
      pushNode(node);
    } else if (node.type === "text") {
      const leftLen = Math.max(0, start - nodeStart);
      const rightFrom = Math.min(len, end - nodeStart);
      if (leftLen > 0) pushNode({ type: "text", text: node.text.slice(0, leftLen) });
      if (!inserted) {
        for (const item of insertNodes) pushNode(item);
        inserted = true;
      }
      if (rightFrom < len) pushNode({ type: "text", text: node.text.slice(rightFrom) });
    } else if (!inserted) {
      for (const item of insertNodes) pushNode(item);
      inserted = true;
    }
    pos = nodeEnd;
  }

  if (!inserted) {
    for (const item of insertNodes) pushNode(item);
  }
  return out;
}

export function sliceEditorNodes(
  nodes: readonly ComposerEditorNode[],
  startOffset: number,
  endOffset: number,
): readonly ComposerEditorNode[] {
  const start = Math.max(0, Math.min(startOffset, endOffset));
  const end = Math.max(start, endOffset);
  const out: ComposerEditorNode[] = [];
  let pos = 0;
  for (const node of nodes) {
    const len = node.type === "text" ? node.text.length : 1;
    const nodeStart = pos;
    const nodeEnd = pos + len;
    if (nodeEnd > start && nodeStart < end) {
      if (node.type === "text") {
        const chunk = node.text.slice(Math.max(0, start - nodeStart), Math.min(len, end - nodeStart));
        if (chunk.length > 0) out.push({ type: "text", text: chunk });
      } else if (node.type === "mention") {
        out.push({ type: "mention", ref: { ...node.ref } });
      } else {
        out.push({ type: "br" });
      }
    }
    pos = nodeEnd;
  }
  return out;
}

/**
 * 커서 위치에서 `@` 또는 `/` 덱 트리거를 판정한다(v2 시안 규칙).
 * - `/` 는 입력 맨 앞(`runStart === 0`)의 첫 단어에서만 깨어나고, 공백이나 두 번째 `/` 가 나오면 눕는다.
 * - `@` 는 문두·줄바꿈·토큰 바로 뒤 또는 공백 뒤에서 깨어나며, 커서까지 공백이나 `@` 가 섞이면 눕는다.
 */
export function detectDeckTrigger(
  nodes: readonly ComposerEditorNode[],
  caretOffset: number,
  options?: { readonly allowSlash?: boolean; readonly allowAt?: boolean },
): ComposerDeckTrigger | null {
  const allowSlash = options?.allowSlash ?? true;
  const allowAt = options?.allowAt ?? true;
  if (!allowSlash && !allowAt) return null;

  let pos = 0;
  let runStart = 0;
  let runText = "";
  for (const node of nodes) {
    const len = node.type === "text" ? node.text.length : 1;
    if (pos >= caretOffset) break;
    if (node.type === "text") {
      const sliceLen = Math.min(len, caretOffset - pos);
      if (pos === runStart + runText.length) {
        runText += node.text.slice(0, sliceLen);
      } else {
        runStart = pos;
        runText = node.text.slice(0, sliceLen);
      }
    } else {
      runStart = pos + len;
      runText = "";
    }
    pos += len;
  }

  if (allowSlash && runStart === 0 && runText.startsWith("/")) {
    const rest = runText.slice(1);
    if (!/\s/.test(rest) && !rest.includes("/")) {
      return { mode: "slash", query: rest, start: 0, end: caretOffset };
    }
  }

  if (allowAt) {
    const atMatch = /(?:^|\s)@([^\s@]*)$/u.exec(runText);
    if (atMatch) {
      const query = atMatch[1] ?? "";
      return { mode: "at", query, start: caretOffset - (1 + query.length), end: caretOffset };
    }
  }
  return null;
}

/**
 * 기존 단일 수신자 토큰을 새 수신자 토큰으로 교체하고(있으면 제거),
 * 현재 `@query` 구간에 새 수신자 토큰 + 뒤 공백(" ")을 삽입한다.
 */
export function insertOrReplaceMention(
  nodes: readonly ComposerEditorNode[],
  trigger: { readonly start: number; readonly end: number },
  nextRef: ComposerInlineRef,
  replacePredicate?: (existing: ComposerInlineRef) => boolean,
): { readonly nodes: readonly ComposerEditorNode[]; readonly caret: number } {
  let working = nodes;
  let start = trigger.start;
  let end = trigger.end;

  if (replacePredicate) {
    // 기존 수신자 토큰(및 바로 뒤 한 칸 공백)을 제거하고 트리거 오프셋을 보정한다.
    let pos = 0;
    const rangesToRemove: Array<{ readonly from: number; readonly to: number }> = [];
    for (let i = 0; i < working.length; i += 1) {
      const node = working[i]!;
      const len = node.type === "text" ? node.text.length : 1;
      if (node.type === "mention" && replacePredicate(node.ref)) {
        const nextNode = working[i + 1];
        const hasTrailingSpace = nextNode?.type === "text" && nextNode.text.startsWith(" ");
        rangesToRemove.push({ from: pos, to: pos + 1 + (hasTrailingSpace ? 1 : 0) });
      }
      pos += len;
    }
    for (let i = rangesToRemove.length - 1; i >= 0; i -= 1) {
      const range = rangesToRemove[i]!;
      const removedLen = range.to - range.from;
      working = spliceEditorNodes(working, range.from, range.to, []);
      if (range.to <= start) {
        start -= removedLen;
        end -= removedLen;
      } else if (range.from < start) {
        const overlap = start - range.from;
        start = range.from;
        end = Math.max(start, end - overlap);
      }
    }
  }

  // 문장 중간에서는 커서 뒤의 공백·구두점도 그대로 둔다. 끝에서만 다음 단어를 위한 공백을 보탠다.
  const insert: ComposerEditorNode[] = [{ type: "mention", ref: nextRef }];
  if (end === totalEditorUnits(working)) insert.push({ type: "text", text: " " });
  const next = spliceEditorNodes(working, start, end, insert);
  return { nodes: next, caret: start + insert.length };
}

/** 클립보드 `application/x-fleet-composer` JSON 을 검증해 안전한 노드 배열로 읽는다. */
export function parseClipboardComposerNodes(raw: string): readonly ComposerEditorNode[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const out: ComposerEditorNode[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string") {
        const clean = stripReferenceMarks(rec.text);
        if (clean) out.push({ type: "text", text: clean });
      } else if (rec.type === "br") {
        out.push({ type: "br" });
      } else if (rec.type === "mention" && rec.ref && typeof rec.ref === "object") {
        const ref = rec.ref as Record<string, unknown>;
        if (typeof ref.id !== "string" || !ref.id || typeof ref.label !== "string" || !ref.label) continue;
        if (typeof ref.kind !== "string" || !VALID_KINDS.has(ref.kind)) continue;
        const kind = ref.kind as ConversationReferenceKind;
        if (kind === "tool" && ref.id !== "browser" && ref.id !== "chrome" && ref.id !== "computer") continue;
        if (kind === "tab" && ref.id.length > 128) continue;
        const commodoreId = kind === "peerObjective" && typeof ref.commodoreId === "string" ? ref.commodoreId : undefined;
        if (kind === "peerObjective" && !commodoreId) continue;
        const emoji = kind === "operation" && typeof ref.emoji === "string" && ref.emoji ? ref.emoji : undefined;
        if (kind === "operation" && !emoji) continue;
        const tone = typeof ref.tone === "string" && VALID_TONES.has(ref.tone)
          ? ref.tone as ComposerRefTone
          : undefined;
        const iconKey = typeof ref.iconKey === "string" && VALID_ICONS.has(ref.iconKey)
          ? ref.iconKey as ComposerRefIconKey
          : undefined;
        const detail = typeof ref.detail === "string" && ref.detail ? ref.detail : undefined;
        const iconUrl = typeof ref.iconUrl === "string" && ref.iconUrl ? ref.iconUrl : undefined;
        out.push({
          type: "mention",
          ref: {
            id: ref.id,
            label: ref.label,
            kind,
            ...(kind === "tab" && typeof ref.draftDocumentId === "string" && ref.draftDocumentId.length <= 128
              ? { draftDocumentId: ref.draftDocumentId } : {}),
            ...(commodoreId ? { commodoreId } : {}),
            ...(emoji ? { emoji } : {}),
            ...(tone ? { tone } : {}),
            ...(detail ? { detail } : {}),
            ...(iconKey ? { iconKey } : {}),
            ...(iconUrl ? { iconUrl } : {}),
          },
        });
      }
    }
    return out.length > 0 ? normalizeEditorNodes(out) : null;
  } catch {
    return null;
  }
}

/* ── 결정적 스냅샷 Undo / Redo 스택 ───────────────────────────────────── */

export interface EditorHistorySnapshot {
  readonly nodes: readonly ComposerEditorNode[];
  readonly caret: number;
  readonly key: string;
}

export interface EditorHistoryStack {
  reset: (nodes: readonly ComposerEditorNode[], caret: number) => void;
  commit: (nodes: readonly ComposerEditorNode[], caret: number, force?: boolean) => void;
  undo: (currentNodes: readonly ComposerEditorNode[], currentCaret: number) => EditorHistorySnapshot | null;
  redo: () => EditorHistorySnapshot | null;
}

const MAX_HISTORY_ENTRIES = 100;

export function createEditorHistory(
  initialNodes: readonly ComposerEditorNode[] = [],
  initialCaret = 0,
): EditorHistoryStack {
  let undoStack: EditorHistorySnapshot[] = [{ nodes: initialNodes, caret: initialCaret, key: editorNodesKey(initialNodes) }];
  let redoStack: EditorHistorySnapshot[] = [];
  let lastKey = undoStack[0]!.key;

  return {
    reset(nodes, caret) {
      const key = editorNodesKey(nodes);
      undoStack = [{ nodes, caret, key }];
      redoStack = [];
      lastKey = key;
    },
    commit(nodes, caret, force = false) {
      const key = editorNodesKey(nodes);
      if (!force && key === lastKey) {
        if (undoStack.length > 0) {
          const top = undoStack[undoStack.length - 1]!;
          undoStack[undoStack.length - 1] = { ...top, caret };
        }
        return;
      }
      undoStack.push({ nodes, caret, key });
      if (undoStack.length > MAX_HISTORY_ENTRIES) undoStack.shift();
      redoStack = [];
      lastKey = key;
    },
    undo(currentNodes, currentCaret) {
      this.commit(currentNodes, currentCaret, false);
      if (undoStack.length <= 1) return null;
      const popped = undoStack.pop()!;
      redoStack.push(popped);
      const prev = undoStack[undoStack.length - 1]!;
      lastKey = prev.key;
      return prev;
    },
    redo() {
      if (redoStack.length === 0) return null;
      const next = redoStack.pop()!;
      undoStack.push(next);
      lastKey = next.key;
      return next;
    },
  };
}
