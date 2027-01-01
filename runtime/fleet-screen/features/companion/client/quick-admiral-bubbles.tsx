import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { useReadOnHover } from "./read-on-hover.js";

import { getAdmiralT, type AdmiralLanguage } from "../../admiral/client/i18n.js";
import { ConversationMessageContents } from "../../execution/client/agent/chat/group/message-content.js";
import type { AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import {
  QUICK_BUBBLE_WIDTH_PX,
  resolveQuickBubbleExpansion,
  resolveQuickBubbleLayout,
  resolveQuickBubbleWideWidth,
  type QuickAdmiralBubbleMessage,
  type QuickBubbleLayout,
} from "./quick-admiral-bubbles-model.js";
import "./quick-admiral-bubbles.css";

/** 빠른 출발 후 부드럽게 안착하는 곡선 — 새 말이 아래서 뜰 때 위 말풍선이 먼저 자리를 비워 겹치지 않게 한다. */
const LIFT_EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const STAGGER_STEP_MS = 45;
/** 이미 열려 있을 때 새 말이 들어오면 위 말풍선이 자리를 비운 직후 떠오르기 시작한다. */
const ARRIVE_DELAY_MS = 65;
const EXIT_MS = 220;
/** 펼치고 접는 시간과 곡선. 상자가 자라는 것이 눈에 들어오도록 새 말이 뜰 때보다 천천히 출발한다. */
const EXPAND_MS = 340;
const EXPAND_EASE = "cubic-bezier(0.32, 0.72, 0.12, 1)";
/** 말풍선 좌우 안쪽 여백의 합. 펼친 글의 폭을 미리 정해, 상자가 넓어지는 동안 줄이 다시 나뉘지 않게 한다. */
const BUBBLE_INLINE_PADDING_PX = 26;
/** 접힌 글에서 목표 줄과 글 사이의 여백이 쓰는 몫. */
const FOLD_SLACK_PX = 12;
/** 글자 상자 아래 줄에 남는 자리. 밑줄과 받침이 잘리지 않게 한다. */
const LINE_FOOT_PX = 3;

interface BubbleSnapshot {
  readonly item: QuickAdmiralBubbleMessage;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly maxLines: number;
  readonly showSpeaker: boolean;
  /** 묶음 아래쪽에서 잰 자리. 펼치며 묶음의 높이가 바뀔 때 비켜 주는 말풍선은 여기에 남는다. */
  readonly bottom: number;
}

interface ExitingBubble extends BubbleSnapshot {
  readonly exitKey: string;
  readonly fromBottom: boolean;
}

/** 펼친 말을 화면에 올리기 전에 잰 크기. */
interface ExpandedSize {
  readonly id: string;
  readonly wide: boolean;
  readonly need: number;
}

const bubblesIn = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>("[data-quick-bubble-id]")];

/** 떠오르는 중(CSS)인 말풍선은 크기가 줄어 보이므로 뺀다. 그 움직임이 끝까지 맡는다. */
function readBubbleRects(root: HTMLElement): Map<string, DOMRect> {
  const standing = bubblesIn(root).filter((el) => typeof el.getAnimations !== "function" || !el.getAnimations().some((animation) => "animationName" in animation));
  return new Map(standing.map((el) => [el.dataset.quickBubbleId!, el.getBoundingClientRect()]));
}

/** 이 자리의 말풍선. 접어서 잘린 것만 펼 수 있고, 이미 펼친 것은 그대로 읽는다. */
const bubbleIdAt = (target: Element): string | null => {
  const bubble = target.closest<HTMLElement>("[data-quick-bubble-id]");
  return bubble && (bubble.dataset.expanded !== undefined || bubble.querySelector("[data-cut]")) ? bubble.dataset.quickBubbleId! : null;
};

const edges = (rects: readonly DOMRect[]): string => [
  Math.min(...rects.map((rect) => rect.left)),
  Math.min(...rects.map((rect) => rect.top)),
  Math.max(...rects.map((rect) => rect.right)),
  Math.max(...rects.map((rect) => rect.bottom)),
].map((value) => value.toFixed(1)).join(",");

function readCurrentTranslateY(el: HTMLElement): number {
  const win = el.ownerDocument.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (!win) return 0;
  const raw = win.getComputedStyle(el).transform;
  if (!raw || raw === "none") return 0;
  if (typeof DOMMatrixReadOnly === "function") {
    try {
      const value = new DOMMatrixReadOnly(raw).m42;
      return Number.isFinite(value) ? value : 0;
    } catch {
      return 0;
    }
  }
  const match = /matrix\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,\s*([^)]+)\)/u.exec(raw);
  const parsed = match ? Number.parseFloat(match[1] ?? "0") : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function useReducedMotion(): boolean {
  const light = useDeviceDisplaySettingsStore().state?.lightMotion === true;
  const [system, setSystem] = useState(() =>
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (): void => setSystem(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return light || system;
}

interface StackGeometry {
  readonly cardLeft: number;
  readonly cardRight: number;
  readonly areaWidth: number;
  readonly cardTop: number;
  readonly cardBottom: number;
  readonly areaHeight: number;
}

/** 넓은 자리가 있어야 읽히는 카드와 도표, 표. 펼칠 때 처음부터 넓게 연다. */
const WIDE_CONTENT_RE = /^\s*(?:```(?:openui|mermaid)|\|.*\|\s*$)/mu;

/** 재기 전의 어림. 그린 뒤에는 실제 높이를 쓴다. */
function estimateBubbleHeight({ entry }: QuickAdmiralBubbleMessage, maxLines: number): number {
  const written = entry.text.trim().split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 28)), entry.report?.objectives.length ?? 0);
  return Math.min(maxLines, written) * 20 + 18 + (written > maxLines ? 24 : 0);
}

/** 화면의 높이를 내용 위쪽에서 잰 거리로 바꾼다. 말풍선이 떠오르는 동안에는 작게 그려져 있다. */
function drawnOffset(content: HTMLElement, y: number): number {
  const box = content.getBoundingClientRect();
  return (y - box.top) / (box.height / content.offsetHeight || 1);
}

/**
 * 접힌 글이 줄 가운데서 잘리지 않는 높이. `budget` 안에 온전히 드는 마지막 줄까지다.
 * 목표 줄과 글, 표처럼 줄 높이가 다른 것이 섞여 있어 그려진 줄을 읽는다.
 */
function wholeLinesWithin(content: HTMLElement, budget: number): number {
  const walker = content.ownerDocument.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = content.ownerDocument.createRange();
  let end = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue?.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.height === 0) continue;
      if (drawnOffset(content, rect.top) >= budget) return end || budget;
      const foot = drawnOffset(content, rect.bottom) + LINE_FOOT_PX;
      if (foot <= budget) end = Math.max(end, foot);
    }
  }
  return end || budget;
}

/** 카드의 답 단추가 말을 보내고 초안을 채우는 길. 채팅의 답 단추와 같다. */
export interface QuickBubbleReply {
  readonly send: (text: string) => void;
  readonly draft: (text: string) => void;
}

/** 말풍선마다 같은 것. 콘솔 대화(`AgentConversation`)가 받는 것과 같은 이름을 쓴다. */
interface QuickBubbleSource {
  readonly language: AdmiralLanguage;
  readonly messageContent?: AgentConversationProps["messageContent"];
  readonly onOpenReportObjective?: AgentConversationProps["onOpenReportObjective"];
  readonly reply?: QuickBubbleReply | undefined;
}

/** 말한 이와 말. 내용은 콘솔 대화의 말풍선과 같은 부품이 그리고, 여기서는 아무것도 더하거나 빼지 않는다. */
function QuickBubbleContents({ item, speakerName, source: { language, messageContent, onOpenReportObjective, reply } }: {
  readonly item: QuickAdmiralBubbleMessage;
  readonly speakerName: string | null;
  readonly source: QuickBubbleSource;
}) {
  const parts = messageContent?.(item.entry);
  return (
    <>
      {speakerName ? <b className="companion-quick-bubble-speaker">{speakerName}</b> : null}
      <ConversationMessageContents
        entry={item.entry}
        parts={parts}
        language={language}
        onOpenReportObjective={onOpenReportObjective}
        onOpenUISend={reply?.send}
        onOpenUIDraft={reply?.draft}
      />
      {parts?.after}
    </>
  );
}

function QuickBubbleItem({
  item,
  index,
  total,
  showSpeaker,
  speakerName,
  maxLines,
  delayMs,
  expansion,
  source,
  onRead,
  onHeight,
  onMeasure,
}: {
  readonly item: QuickAdmiralBubbleMessage;
  readonly index: number;
  readonly total: number;
  readonly showSpeaker: boolean;
  readonly speakerName: string;
  readonly maxLines: number;
  readonly delayMs: number;
  /** 펼친 말풍선이면 그 자리. */
  readonly expansion: {
    readonly size: ExpandedSize | null;
    readonly narrowWidth: number;
    readonly wideWidth: number;
    readonly shift: number;
    readonly narrowMax: number;
    readonly maxHeight: number;
  } | null;
  readonly source: QuickBubbleSource;
  readonly onRead: (id: string | null) => void;
  readonly onHeight: (id: string, height: number, maxLines: number) => void;
  readonly onMeasure: (size: ExpandedSize) => void;
}) {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const initialDelayRef = useRef(delayMs);
  const [truncated, setTruncated] = useState(false);
  const fullRef = useRef<HTMLDivElement | null>(null);
  /** 글을 뺀 나머지(여백과 단추)의 높이. */
  const chromeRef = useRef(0);
  const expanded = expansion !== null;
  const size = expansion?.size ?? null;
  const width = !expansion || !size ? undefined : size.wide ? expansion.wideWidth : expansion.narrowWidth;

  // 그리기 전에 재서, 길거나 이어지는 중이거나 카드·표가 든 말은 옆으로도 넓힌다. 한번 정한 폭은 접을 때까지 둔다.
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    const full = fullRef.current;
    if (!expansion || expansion.size || !bubble || !full) return;
    const foldedHeight = Number.parseFloat(bodyRef.current?.style.maxHeight ?? "") || 0;
    // 접으며 자른 높이가 남아 있으면 잘린 크기를 잰다.
    if (bodyRef.current) bodyRef.current.style.maxHeight = "";
    const heightAt = (px: number): number => {
      bubble.style.width = `${px}px`;
      full.style.width = `${px - BUBBLE_INLINE_PADDING_PX}px`;
      return bubble.offsetHeight;
    };
    let wide = false;
    let need = heightAt(expansion.narrowWidth);
    if (expansion.wideWidth > expansion.narrowWidth && (item.entry.streaming || need > expansion.narrowMax || WIDE_CONTENT_RE.test(item.entry.text))) {
      const wideNeed = heightAt(expansion.wideWidth);
      // 넓혀서 접혔을 때보다 낮아지면 올려 둔 커서가 밖으로 밀려나 펴고 접기를 되풀이한다.
      wide = full.offsetHeight >= foldedHeight;
      need = wide ? wideNeed : heightAt(expansion.narrowWidth);
    }
    chromeRef.current = need - full.offsetHeight;
    onMeasure({ id: item.id, wide, need });
  });

  // 카드가 늦게 그려지거나 답이 이어져 글이 길어지면 높이만 다시 잰다.
  const measured = size !== null;
  const wide = size?.wide === true;
  useEffect(() => {
    const full = fullRef.current;
    if (!measured || !full || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => onMeasure({ id: item.id, wide, need: full.offsetHeight + chromeRef.current }));
    observer.observe(full);
    return () => observer.disconnect();
  }, [item.id, measured, onMeasure, wide]);

  const fold = useCallback(() => {
    const body = bodyRef.current;
    const full = fullRef.current;
    const bubble = bubbleRef.current;
    if (!body || !full || !bubble) return;
    const lineHeight = Number.parseFloat(getComputedStyle(full).lineHeight) || 20;
    const room = maxLines * lineHeight + FOLD_SLACK_PX;
    // 목표 줄이 자리를 다 쓰는 보고도 그 아래 글의 첫 줄은 보인다.
    const words = full.querySelector(".markdown-body, .admiral-line-body");
    const head = words ? drawnOffset(full, words.getBoundingClientRect().top) : 0;
    const budget = Math.max(room, Math.min(head, room) + maxLines / 2 * lineHeight + LINE_FOOT_PX);
    const cut = full.offsetHeight > budget;
    body.style.maxHeight = cut ? `${wholeLinesWithin(full, budget)}px` : "none";
    setTruncated(cut);
    // 접히는 동안의 높이를 접힌 높이로 기억하면, 다 접힌 뒤에도 자리가 모자란 줄 알고 다른 말풍선을 치운다.
    if (bubble.offsetHeight > 0 && bubble.dataset.resizing === undefined) onHeight(item.id, bubble.offsetHeight, maxLines);
  }, [item.id, maxLines, onHeight]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    // 펼친 높이는 기억하지 않는다. 접힌 높이로 정한 방향과 개수가 펼치는 동안 바뀌지 않는다.
    if (expanded) return;
    if (body) body.scrollTop = 0;
    const bubble = bubbleRef.current;
    if (bubble?.dataset.resizing !== undefined) {
      // 펴지던 중에 접히면 상자와 글이 아직 펼치던 폭이다. 멈추고 접힌 폭으로 잰다. 움직임은 useExpandMotion이 직전 자리에서 다시 잇는다.
      for (const animation of bubble.getAnimations()) if (!("animationName" in animation)) animation.cancel();
      delete bubble.dataset.resizing;
    }
    fold();
  }, [expanded, fold, item.entry, source.messageContent, truncated]);

  // 카드와 표는 늦게 그려진다.
  useEffect(() => {
    const full = fullRef.current;
    if (expanded || !full || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(fold);
    observer.observe(full);
    return () => observer.disconnect();
  }, [expanded, fold]);

  const isFirst = index === 0;
  const isLast = index === total - 1;
  const readable = expanded || truncated;

  /** 말풍선이나 그 안의 단추에 키보드로 닿으면 펴지고, 떠나면 돌아온다. */
  const handleFocus = (event: ReactFocusEvent<HTMLDivElement>): void => {
    if (!expanded && truncated && event.target.matches(":focus-visible")) onRead(item.id);
  };
  const handleBlur = (event: ReactFocusEvent<HTMLDivElement>): void => {
    if (expanded && !event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(":hover")) onRead(null);
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Escape" || !expanded || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onRead(null);
  };
  /** 넘친 글은 안에서 구른다. 아래에 더 있으면 끝을 흐려 알린다. */
  const markMore = useCallback(() => {
    const body = bodyRef.current;
    body?.toggleAttribute("data-more", body.scrollHeight - body.clientHeight - body.scrollTop > 6);
  }, []);
  useEffect(() => {
    if (!expanded) return undefined;
    const timer = window.setTimeout(markMore, EXPAND_MS + 40);
    return () => window.clearTimeout(timer);
  }, [expanded, markMore, size]);

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const target = event.target as Element | null;
    if (target && typeof target.closest === "function" && target.closest("button, a, input, textarea, select, label, summary")) return;
    const ownerWin = bubbleRef.current?.ownerDocument.defaultView ?? (typeof window !== "undefined" ? window : null);
    const selection = ownerWin?.getSelection() ?? null;
    if (selection && !selection.isCollapsed && selection.toString().length > 0) return;
    const card = bubbleRef.current?.closest<HTMLElement>(".companion-chat-card");
    const question = card?.querySelector<HTMLElement>('.commodore-decision-detail.is-open [data-admiral-ask-id]');
    if (question) {
      const answer = question.querySelector<HTMLInputElement>(".group-card-own:enabled");
      if (answer) {
        answer.focus({ preventScroll: true });
        answer.setSelectionRange(answer.value.length, answer.value.length);
      } else {
        question.focus({ preventScroll: true });
      }
      return;
    }
    card?.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]')?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={bubbleRef}
      className="admiral-speech-bubble companion-quick-bubble"
      data-testid="companion-quick-bubble"
      data-companion-quick-hit=""
      data-quick-bubble-id={item.id}
      data-first={isFirst || undefined}
      data-last={isLast || undefined}
      data-streaming={item.entry.streaming || undefined}
      data-expanded={expanded || undefined}
      {...(readable ? { tabIndex: 0, role: "group", "aria-label": speakerName } : {})}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onClick={handleClick}
      style={{
        "--bubble-delay": `${initialDelayRef.current}ms`,
        "--quick-bubble-lines": maxLines,
        ...(expansion && width ? { width, maxHeight: expansion.maxHeight, ...(expansion.shift && wide ? { left: expansion.shift } : {}) } : {}),
      } as CSSProperties}
    >
      {/* 접으나 펼치나 같은 내용이 같은 자리에 선다. 접힌 것은 높이만 자른다. */}
      <div
        ref={bodyRef}
        className={expanded ? "companion-quick-bubble-scroll" : "companion-quick-bubble-body"}
        data-cut={!expanded && truncated || undefined}
        data-testid={expanded ? "companion-quick-bubble-full" : undefined}
        onScroll={expanded ? markMore : undefined}
      >
        <div ref={fullRef} className="companion-quick-bubble-full group-chat-bubble-body" style={width ? { width: width - BUBBLE_INLINE_PADDING_PX } : undefined}>
          <QuickBubbleContents item={item} speakerName={showSpeaker ? speakerName : null} source={source} />
        </div>
      </div>
    </div>
  );
}

export interface QuickAdmiralBubbleStackProps extends QuickBubbleSource {
  readonly messages: readonly QuickAdmiralBubbleMessage[];
  /** 말한 이. 없으면 제독이다. */
  readonly speaker?: string | undefined;
  /** 현재 대화 대상. 말한 이와 같으면 말풍선 머리의 화자 이름을 생략한다. */
  readonly target?: string | undefined;
  readonly tone: "dark" | "light";
  readonly side?: "left" | "right" | "center";
  readonly closing?: boolean;
  readonly reducedMotion?: boolean;
  /** 펼쳐 읽는 말. 하나를 펼치면 먼저 펼친 말은 접힌다. */
  readonly expandedId: string | null;
  readonly onExpandedChange: (id: string | null) => void;
}

/**
 * 펼치고 접을 때 직전에 보이던 자리에서 새 자리로 잇는다. 말풍선 상자의 크기를 움직이므로 위 말풍선은 배치를 따라 함께 밀리고,
 * 그래도 남는 어긋남만 옮겨 준다. 움직이는 동안 창에 도착할 자리와 지나갈 범위를 알려, 매 프레임 창 모양을 바꾸지 않고도 잘리지 않는다.
 */
function useExpandMotion(rootRef: RefObject<HTMLDivElement | null>, active: boolean, ready: boolean, calm: boolean, placement: "above" | "below"): { readonly current: boolean } {
  const from = useRef<Map<string, DOMRect> | null>(null);
  /** 펼친 크기를 재는 중간 그리기를 거치는 동안 처음 읽은 자리를 지킨다. */
  const held = useRef(false);
  const wasActive = useRef(false);
  const running = useRef<Animation[]>([]);
  const rest = useRef("");
  const endsAt = useRef(0);
  const stood = useRef(placement);
  /** 이번 그리기는 여기서 잇는다. 새 말이 들어올 때의 움직임은 쉰다. */
  const owns = useRef(false);

  // 바뀌기 전 자리는 화면이 아직 그대로인 지금만 읽을 수 있다. 화면에 오르지 않고 버려지는 그리기도 있어 매번 새로 읽는다.
  owns.current = active || wasActive.current || running.current.length > 0;
  if (owns.current && !calm && !held.current && rootRef.current) from.current = readBubbleRects(rootRef.current);

  useLayoutEffect(() => {
    const root = rootRef.current;
    held.current = !ready;
    if (!root || !ready) return;
    // 카드 반대편으로 옮길 때는 입력창 위를 지나가지 않는다. 새 자리에서 말풍선이 뜨는 움직임(CSS)으로 선다.
    const before = stood.current === placement ? from.current : new Map<string, DOMRect>();
    stood.current = placement;
    from.current = null;
    wasActive.current = active;
    if (!before) return;
    const now = performance.now();
    const moving = running.current.length > 0;
    for (const animation of running.current) animation.cancel();
    running.current = [];
    const bubbles = bubblesIn(root);
    // 접히는 동안에는 속이 상자를 채운다. 도착할 자리는 그 모습을 걷고 잰다.
    for (const el of bubbles) delete el.dataset.resizing;
    const after = readBubbleRects(root);
    const settled = JSON.stringify([...after].map(([id, rect]) => [id, Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)]));
    // 움직이는 중에 다시 그렸을 뿐 도착할 자리가 같으면 남은 시간만 잇는다.
    const duration = moving && settled === rest.current ? Math.max(60, endsAt.current - now) : EXPAND_MS;
    rest.current = settled;
    const play = (el: HTMLElement, keyframes: Keyframe[]): void => {
      if (typeof el.animate === "function") running.current.push(el.animate(keyframes, { duration, easing: EXPAND_EASE }));
    };
    for (const el of bubbles) {
      const was = before.get(el.dataset.quickBubbleId!);
      const is = after.get(el.dataset.quickBubbleId!);
      if (!was || !is || Math.abs(was.width - is.width) < 0.5 && Math.abs(was.height - is.height) < 0.5) continue;
      const free = { maxWidth: "none", maxHeight: "none" };
      el.dataset.resizing = "";
      el.style.setProperty("--quick-rest-width", `${is.width - BUBBLE_INLINE_PADDING_PX}px`);
      play(el, [{ width: `${was.width}px`, height: `${was.height}px`, ...free }, { width: `${is.width}px`, height: `${is.height}px`, ...free }]);
    }
    const drift = bubbles.flatMap((el) => {
      const was = before.get(el.dataset.quickBubbleId!);
      if (!was || !after.has(el.dataset.quickBubbleId!)) return [];
      const at = el.getBoundingClientRect();
      const x = was.left - at.left;
      const y = was.top - at.top;
      return Math.abs(x) < 0.5 && Math.abs(y) < 0.5 ? [] : [{ el, x, y }];
    });
    for (const { el, x, y } of drift) play(el, [{ transform: `translate(${x}px, ${y}px)` }, { transform: "translate(0px, 0px)" }]);
    const animations = running.current;
    const clear = (): void => {
      delete root.dataset.quickSweep;
      for (const el of bubblesIn(root)) {
        delete el.dataset.quickRest;
        delete el.dataset.resizing;
        el.style.removeProperty("--quick-rest-width");
      }
    };
    if (animations.length === 0) {
      clear();
      return;
    }
    endsAt.current = now + duration;
    root.dataset.quickSweep = edges([...before.values(), ...after.values()]);
    for (const el of bubbles) {
      const is = after.get(el.dataset.quickBubbleId!);
      if (is) el.dataset.quickRest = edges([is]);
    }
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (running.current !== animations) return;
      running.current = [];
      clear();
      root.dispatchEvent(new CustomEvent("fleet-quick-bubbles-settled", { bubbles: true }));
    });
  });

  useEffect(() => () => { for (const animation of running.current) animation.cancel(); }, []);
  return owns;
}

/**
 * 퀵 입력 카드 바깥 위에 띄우는 제독의 최근 말풍선 묶음.
 * 작전 입안의 말풍선과 같은 모양·움직임을 쓰며, 화면 높이에 맞춰 오래된 말부터 줄이고
 * 카드 높이 계산에는 들어가지 않는다.
 */
export function QuickAdmiralBubbleStack({
  messages,
  speaker,
  target,
  language,
  tone,
  side = "left",
  closing = false,
  reducedMotion,
  expandedId,
  onExpandedChange,
  messageContent,
  onOpenReportObjective,
  reply,
}: QuickAdmiralBubbleStackProps) {
  const t = getAdmiralT(language);
  const admiralName = t("admiral.name");
  const speakerName = speaker ?? admiralName;
  const currentTarget = target ?? admiralName;
  const showSpeakerHeading = speakerName !== currentTarget;
  const systemReduced = useReducedMotion();
  const calm = reducedMotion ?? systemReduced;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(false);
  /** 말풍선별 기본(축소 전) 높이. 최신 말의 4줄 높이와 이전 말의 2줄 높이를 따로 보존해 축소 모드 왕복을 막는다. */
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const expandedHeightsRef = useRef<Map<string, number>>(new Map());
  /** 직전 렌더에서 각 말풍선의 변환 전(layout) 좌표. */
  const prevSnapshotsRef = useRef<Map<string, BubbleSnapshot>>(new Map());
  const prevStackHeightRef = useRef<number | null>(null);
  const activeAnimsRef = useRef<Map<string, Animation>>(new Map());
  const stackAnimRef = useRef<Animation | null>(null);
  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const exitSeqRef = useRef(0);
  const [exiting, setExiting] = useState<readonly ExitingBubble[]>([]);
  const [measureVersion, setMeasureVersion] = useState(0);
  const [geometry, setGeometry] = useState<StackGeometry | null>(null);
  const [expandedSize, setExpandedSize] = useState<ExpandedSize | null>(null);

  useEffect(() => () => {
    for (const timer of exitTimersRef.current.values()) window.clearTimeout(timer);
    exitTimersRef.current.clear();
    for (const anim of activeAnimsRef.current.values()) anim.cancel();
    activeAnimsRef.current.clear();
    stackAnimRef.current?.cancel();
    stackAnimRef.current = null;
  }, []);

  const onBubbleHeight = useMemo(
    () => (id: string, height: number, maxLines: number) => {
      const bucket = maxLines >= 4 ? expandedHeightsRef.current : measuredHeightsRef.current;
      if (bucket.get(id) === height) return;
      bucket.set(id, height);
      setMeasureVersion((v) => v + 1);
    },
    [],
  );

  // 카드와 작업 영역의 좌표만 관측하고, 개수·방향은 렌더 중 동기 계산해
  // 새 말이 늘어날 때(1→2→3) 기존 말풍선이 한 프레임 사라졌다 다시 마운트되지 않게 한다.
  const hasMessages = messages.length > 0;
  useLayoutEffect(() => {
    if (!hasMessages) return undefined;
    const root = rootRef.current;
    if (!root) return undefined;
    const ownerWin = root.ownerDocument.defaultView ?? (typeof window !== "undefined" ? window : null);
    const card = root.closest<HTMLElement>(".companion-chat-card") ?? root.parentElement;
    const area = card?.offsetParent as HTMLElement | null;

    const measureGeometry = (): void => {
      const areaHeight = area?.clientHeight || (ownerWin ? ownerWin.innerHeight : 0);
      if (!card || areaHeight <= 0) {
        setGeometry((prev) => (prev === null ? prev : null));
        return;
      }
      const next: StackGeometry = {
        cardLeft: card.offsetLeft,
        cardRight: card.offsetLeft + card.offsetWidth,
        areaWidth: area?.clientWidth || (ownerWin ? ownerWin.innerWidth : 0),
        cardTop: card.offsetTop,
        cardBottom: card.offsetTop + card.offsetHeight,
        areaHeight,
      };
      setGeometry((prev) =>
        prev !== null
        && (Object.keys(next) as (keyof StackGeometry)[]).every((key) => prev[key] === next[key])
          ? prev
          : next,
      );
    };

    measureGeometry();
    const ResizeObserverCtor = ownerWin?.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    if (!card || typeof ResizeObserverCtor !== "function") return undefined;
    const resizeObserver = new ResizeObserverCtor(measureGeometry);
    resizeObserver.observe(card);
    if (area) resizeObserver.observe(area);
    const attrObserver = new MutationObserver(measureGeometry);
    attrObserver.observe(card, { attributes: true, attributeFilter: ["style", "data-placed"] });
    ownerWin?.addEventListener("resize", measureGeometry);
    return () => {
      resizeObserver.disconnect();
      attrObserver.disconnect();
      ownerWin?.removeEventListener("resize", measureGeometry);
    };
  }, [hasMessages]);

  const heights = useMemo(() => messages.map((msg, idx) => {
    const isNewest = idx === messages.length - 1;
    if (isNewest) {
      return expandedHeightsRef.current.get(msg.id) ?? estimateBubbleHeight(msg, 4);
    }
    return measuredHeightsRef.current.get(msg.id) ?? estimateBubbleHeight(msg, 2);
  }), [measureVersion, messages]);

  const layout = useMemo<QuickBubbleLayout>(() => {
    if (messages.length === 0) {
      return { placement: "above", visibleCount: 0, maxStackHeight: 0, oppositeHeight: 0, compact: false };
    }
    if (!geometry || geometry.areaHeight <= 0) {
      return { placement: "above", visibleCount: messages.length, maxStackHeight: 360, oppositeHeight: 0, compact: false };
    }
    return resolveQuickBubbleLayout({
      cardTop: geometry.cardTop,
      cardBottom: geometry.cardBottom,
      areaHeight: geometry.areaHeight,
      heights,
    });
  }, [geometry, heights, messages.length]);

  const expandedIndex = expandedId === null || layout.visibleCount <= 0 ? -1 : messages.findIndex((message) => message.id === expandedId);
  const size = expandedSize?.id === expandedId ? expandedSize : null;
  const { placement } = layout;
  const expansion = useMemo(() => expandedIndex < 0 ? null : resolveQuickBubbleExpansion({
    placement,
    budget: layout.maxStackHeight,
    heights,
    visibleCount: layout.visibleCount,
    index: expandedIndex,
    need: size?.need ?? null,
  }), [expandedIndex, heights, layout, placement, size?.need]);
  const wideRoom = geometry ? resolveQuickBubbleWideWidth({ ...geometry, side }) : { width: QUICK_BUBBLE_WIDTH_PX, shift: 0 };
  const narrowWidth = geometry ? Math.min(QUICK_BUBBLE_WIDTH_PX, geometry.cardRight - geometry.cardLeft) : QUICK_BUBBLE_WIDTH_PX;

  const visible = useMemo(() => {
    if (messages.length === 0 || layout.visibleCount <= 0) return [];
    if (expansion) return expansion.shown.map((at) => messages[at]!);
    const start = Math.max(0, messages.length - layout.visibleCount);
    return messages.slice(start);
  }, [expansion, layout.visibleCount, messages]);

  /** 펼친 크기를 재는 중간 그리기. 화면에 오르지 않으므로 움직임도 기록도 남기지 않는다. */
  const measuring = expansion !== null && size === null;
  const expandMotion = useExpandMotion(rootRef, expansion !== null, !measuring, calm, placement);

  const onMeasure = useCallback((next: ExpandedSize) => {
    setExpandedSize((prev) => prev && prev.id === next.id && prev.wide === next.wide && Math.abs(prev.need - next.need) < 1 ? prev : next);
  }, []);
  const onRead = useCallback((id: string | null) => {
    if (id === expandedId) return;
    setExpandedSize(null);
    onExpandedChange(id);
  }, [expandedId, onExpandedChange]);
  useReadOnHover(rootRef, { itemOf: bubbleIdAt, reading: expandedId, onRead, active: hasMessages && !closing });

  // 새 말이 들어오거나 스트리밍 중 줄이 늘 때:
  // 1) 밀려난 오래된 말풍선은 직전 자리에 absolute로 남겨 위로 부드럽게 흩어지게 한다.
  // 2) 새 말이 추가됐으면 기존 말풍선만 빠르게 위로 비켜 주고(LIFT_EASE), 새 말은 65ms 뒤에 떠올라 겹치지 않게 한다.
  // 3) 같은 말풍선이 스트리밍으로 줄이 늘었을 때는 말풍선 사이 간격을 유지한 채 묶음 전체가 함께 미끄러진다.
  useLayoutEffect(() => {
    // 첫 자리 측정 전 렌더에서는 스냅샷과 퇴장 유령을 만들지 않아,
    // 좁은 자리에서 처음 열 때 화면에 나온 적 없는 오래된 말풍선이 사라지는 움직임으로 끼어들지 않게 한다.
    if (!geometry || measuring) return;
    const expandMoves = expandMotion.current;
    const root = rootRef.current;
    const prevSnapshots = prevSnapshotsRef.current;
    const nextSnapshots = new Map<string, BubbleSnapshot>();
    const visibleMap = new Map(visible.map((item, index) => [item.id, { item, index }]));
    const membershipChanged = prevSnapshots.size !== visibleMap.size
      || [...visibleMap.keys()].some((id) => !prevSnapshots.has(id));

    const hasSharedBubble = [...visibleMap.keys()].some((id) => prevSnapshots.has(id));
    if (!calm && prevSnapshots.size > 0 && visible.length > 0 && membershipChanged && hasSharedBubble) {
      const evicted: ExitingBubble[] = [];
      for (const [id, snap] of prevSnapshots) {
        if (!visibleMap.has(id) && snap.width > 0) {
          evicted.push({ ...snap, exitKey: `${id}:${++exitSeqRef.current}`, fromBottom: expandMoves && placement === "above" });
        }
      }
      if (evicted.length > 0) {
        setExiting((current) => [...current, ...evicted]);
        for (const ghost of evicted) {
          const timer = window.setTimeout(() => {
            exitTimersRef.current.delete(ghost.exitKey);
            setExiting((current) => current.filter((item) => item.exitKey !== ghost.exitKey));
          }, EXIT_MS + 20);
          exitTimersRef.current.set(ghost.exitKey, timer);
        }
      }
    }

    if (root) {
      const nextStackHeight = root.offsetHeight;
      const prevStackHeight = prevStackHeightRef.current;

      for (const el of root.querySelectorAll<HTMLElement>("[data-quick-bubble-id]")) {
        const id = el.dataset.quickBubbleId;
        if (!id) continue;
        const meta = visibleMap.get(id);
        if (!meta) continue;
        const isNewest = meta.item === messages.at(-1);
        const maxLines = isNewest ? (layout.compact ? 2 : 4) : 2;
        const nextTop = el.offsetTop;
        const prev = prevSnapshots.get(id);
        nextSnapshots.set(id, {
          item: meta.item,
          top: nextTop,
          left: el.offsetLeft,
          width: el.offsetWidth,
          maxLines,
          showSpeaker: showSpeakerHeading && meta.index === 0,
          bottom: nextStackHeight - nextTop - el.offsetHeight,
        });

        // 새 말풍선이 추가된 프레임에만 기존 말풍선을 개별 FLIP으로 위로 미끄러지게 한다.
        if (calm || expandMoves || !membershipChanged || !prev || typeof el.animate !== "function") continue;
        const layoutDelta = prev.top - nextTop;
        if (Math.abs(layoutDelta) < 0.5) continue;

        const runningY = readCurrentTranslateY(el);
        const existingAnim = activeAnimsRef.current.get(id);
        if (existingAnim) {
          existingAnim.cancel();
          activeAnimsRef.current.delete(id);
        }
        const dy = layoutDelta + runningY;
        if (Math.abs(dy) < 0.5) continue;

        const anim = el.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }],
          { duration: 240, easing: LIFT_EASE },
        );
        activeAnimsRef.current.set(id, anim);
        const cleanup = (): void => {
          if (activeAnimsRef.current.get(id) === anim) activeAnimsRef.current.delete(id);
          root.dispatchEvent(new CustomEvent("fleet-quick-bubbles-settled", { bubbles: true }));
        };
        anim.onfinish = cleanup;
        anim.oncancel = cleanup;
      }

      // 같은 말풍선 목록에서 스트리밍으로 높이만 변했으면 묶음 전체를 함께 미끄러뜨려 겹침을 원천 차단한다.
      if (
        !calm
        && !expandMoves
        && !membershipChanged
        && !closing
        && placement === "above"
        && prevStackHeight !== null
        && typeof root.animate === "function"
      ) {
        const heightDelta = nextStackHeight - prevStackHeight;
        if (Math.abs(heightDelta) >= 2) {
          const runningStackY = readCurrentTranslateY(root);
          stackAnimRef.current?.cancel();
          const startY = heightDelta + runningStackY;
          const anim = root.animate(
            [{ transform: `translateY(${startY}px)` }, { transform: "translateY(0px)" }],
            { duration: 180, easing: LIFT_EASE },
          );
          stackAnimRef.current = anim;
          const cleanup = (): void => {
            if (stackAnimRef.current === anim) stackAnimRef.current = null;
            root.dispatchEvent(new CustomEvent("fleet-quick-bubbles-settled", { bubbles: true }));
          };
          anim.onfinish = cleanup;
          anim.oncancel = cleanup;
        }
      }
      // 펼치고 접는 동안의 높이는 중간값이라 다음 비교에 쓰지 않는다.
      prevStackHeightRef.current = expandMoves ? null : nextStackHeight;
    }

    for (const [id, anim] of activeAnimsRef.current) {
      if (!visibleMap.has(id)) {
        anim.cancel();
        activeAnimsRef.current.delete(id);
      }
    }
    prevSnapshotsRef.current = nextSnapshots;
    mountedRef.current = true;
  }, [calm, closing, expandMotion, geometry, layout.compact, measuring, placement, messages, showSpeakerHeading, visible]);

  if (messages.length === 0) return null;

  const source: QuickBubbleSource = { language, messageContent, onOpenReportObjective, reply };
  // 흐림은 묶음의 폭 안에서만 그려져, 옆으로 넓힌 말풍선을 자른다.
  const fade = !expansion && visible.length > 0 && visible.length < messages.length;
  const alreadyMounted = mountedRef.current;

  return (
    <div
      ref={rootRef}
      className="companion-quick-bubbles"
      data-testid="companion-quick-bubbles"
      data-admiral-tone={tone}
      data-placement={placement}
      data-side={side}
      data-fade={fade || undefined}
      data-closing={closing || undefined}
      data-calm={calm || undefined}
      aria-live="polite"
      aria-label={speakerName}
    >
      {exiting.map((ghost) => (
        <div
          key={ghost.exitKey}
          className="admiral-speech-bubble companion-quick-bubble"
          data-exiting="true"
          aria-hidden="true"
          style={{
            top: ghost.fromBottom ? "auto" : ghost.top,
            bottom: ghost.fromBottom ? ghost.bottom : "auto",
            left: ghost.left,
            width: ghost.width,
            "--quick-bubble-lines": ghost.maxLines,
          } as CSSProperties}
        >
          <div className="companion-quick-bubble-body">
            <div className="companion-quick-bubble-full group-chat-bubble-body">
              <QuickBubbleContents item={ghost.item} speakerName={ghost.showSpeaker ? speakerName : null} source={source} />
            </div>
          </div>
        </div>
      ))}
      {visible.map((item, index) => {
        const isLast = index === visible.length - 1;
        const maxLines = item === messages.at(-1) ? (layout.compact ? 2 : 4) : 2;
        const delayMs = calm
          ? 0
          : alreadyMounted
            ? (isLast ? ARRIVE_DELAY_MS : 0)
            : (visible.length - 1 - index) * STAGGER_STEP_MS;
        return (
          <QuickBubbleItem
            key={item.id}
            item={item}
            index={index}
            total={visible.length}
            showSpeaker={showSpeakerHeading && index === 0}
            speakerName={speakerName}
            maxLines={maxLines}
            delayMs={delayMs}
            expansion={expansion && item.id === expandedId ? { ...expansion, size, narrowWidth, wideWidth: wideRoom.width, shift: wideRoom.shift } : null}
            source={source}
            onRead={onRead}
            onHeight={onBubbleHeight}
            onMeasure={onMeasure}
          />
        );
      })}
    </div>
  );
}
