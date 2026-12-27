import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";

import { splitConclusion } from "../../admiral/client/admiral-answers.js";
import { admiralLineLabel, AdmiralOperationLine } from "../../admiral/client/admiral-lines.js";
import { formatAdmiralFixNote, getAdmiralT, type AdmiralLanguage } from "../../admiral/client/i18n.js";
import { ChatGoalLine } from "../../execution/client/agent/chat/group/chat-goal-line.js";
import { ChatInlineHeaderItem } from "../../execution/client/agent/chat/group/chat-inline-header.js";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import {
  resolveQuickBubbleLayout,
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

interface BubbleSnapshot {
  readonly item: QuickAdmiralBubbleMessage;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly maxLines: number;
  readonly showSpeaker: boolean;
}

interface ExitingBubble extends BubbleSnapshot {
  readonly exitKey: string;
}

function readCurrentTranslateY(el: HTMLElement): number {
  if (typeof window === "undefined") return 0;
  const raw = window.getComputedStyle(el).transform;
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
  readonly cardTop: number;
  readonly cardBottom: number;
  readonly areaHeight: number;
}

function estimateBubbleHeight(message: QuickAdmiralBubbleMessage, maxLines: number): number {
  const text = message.text.trim();
  const explicitLines = text ? text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 28)), 0) : 0;
  const lines = Math.max(1, Math.min(maxLines, explicitLines + (message.lines?.length ?? 0)));
  const extra = message.hasCard || explicitLines > maxLines ? 24 : 0;
  return lines * 20 + 18 + extra;
}

/** 말풍선 안의 글. 줄은 채팅과 같은 부품이고, 누르는 일은 말풍선이 맡는다. */
function QuickBubbleBody({ item, speakerName, language }: {
  readonly item: QuickAdmiralBubbleMessage;
  readonly speakerName: string | null;
  readonly language: AdmiralLanguage;
}) {
  const fixed = formatAdmiralFixNote(item.fixes, language);
  const [conclusion, rest] = fixed ? splitConclusion(item.text) : [item.text, ""];
  return (
    <>
      {speakerName && !item.lines ? <b>{speakerName}</b> : null}
      {item.lines?.map((line, index) => {
        const stateLabel = line.state && admiralLineLabel(line.state, language);
        const pastLabel = line.past && admiralLineLabel(line.past, language);
        return (
          <span key={line.id} className="companion-quick-bubble-line">
            {speakerName && index === 0 ? <b>{speakerName}</b> : null}
            {line.objectiveId ? <ChatGoalLine id={line.objectiveId} title={line.title} mark={line.state} stateLabel={stateLabel} pastLabel={pastLabel} />
              : line.emoji ? <AdmiralOperationLine title={line.title} emoji={line.emoji} state={line.state} language={language} />
                : <ChatInlineHeaderItem glyph={null} label={line.title} mark={line.state} stateLabel={stateLabel} pastLabel={pastLabel} tone="amber" />}
          </span>
        );
      })}
      {conclusion}{fixed ? <em>{fixed}</em> : null}{rest}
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
  seeInChatLabel,
  language,
  onChat,
  onHeight,
}: {
  readonly item: QuickAdmiralBubbleMessage;
  readonly index: number;
  readonly total: number;
  readonly showSpeaker: boolean;
  readonly speakerName: string;
  readonly maxLines: number;
  readonly delayMs: number;
  readonly seeInChatLabel: string;
  readonly language: AdmiralLanguage;
  readonly onChat: () => void;
  readonly onHeight: (id: string, height: number, maxLines: number) => void;
}) {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLParagraphElement | null>(null);
  const initialDelayRef = useRef(delayMs);
  const [truncated, setTruncated] = useState(false);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body) {
      const next = body.scrollHeight > body.clientHeight + 1;
      setTruncated((prev) => (prev === next ? prev : next));
    }
    const bubble = bubbleRef.current;
    if (bubble && bubble.offsetHeight > 0) {
      onHeight(item.id, bubble.offsetHeight, maxLines);
    }
  }, [item.id, item.text, item.lines, maxLines, onHeight]);

  const isFirst = index === 0;
  const isLast = index === total - 1;
  const showMore = item.hasCard || item.moreLines || truncated;

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const target = event.target;
    if (target instanceof Element && target.closest("button, a")) return;
    const selection = typeof window !== "undefined" ? window.getSelection() : null;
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
      data-streaming={item.streaming || undefined}
      onClick={handleClick}
      style={{
        "--bubble-delay": `${initialDelayRef.current}ms`,
        "--quick-bubble-lines": maxLines,
      } as CSSProperties}
    >
      <p ref={bodyRef} className="companion-quick-bubble-body">
        <QuickBubbleBody item={item} speakerName={showSpeaker ? speakerName : null} language={language} />
      </p>
      {showMore ? (
        <button
          type="button"
          className="companion-quick-bubble-more"
          data-testid="companion-quick-bubble-more"
          onClick={onChat}
        >
          {seeInChatLabel}
        </button>
      ) : null}
    </div>
  );
}

export interface QuickAdmiralBubbleStackProps {
  readonly messages: readonly QuickAdmiralBubbleMessage[];
  readonly language: AdmiralLanguage;
  readonly tone: "dark" | "light";
  readonly side?: "left" | "right" | "center";
  readonly closing?: boolean;
  readonly reducedMotion?: boolean;
  readonly onChat: () => void;
}

/**
 * 퀵 입력 카드 바깥 위에 띄우는 제독의 최근 말풍선 묶음.
 * 작전 입안의 말풍선과 같은 모양·움직임을 쓰며, 화면 높이에 맞춰 오래된 말부터 줄이고
 * 카드 높이 계산에는 들어가지 않는다.
 */
export function QuickAdmiralBubbleStack({
  messages,
  language,
  tone,
  side = "left",
  closing = false,
  reducedMotion,
  onChat,
}: QuickAdmiralBubbleStackProps) {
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
    const card = root.closest<HTMLElement>(".companion-chat-card") ?? root.parentElement;
    const area = card?.offsetParent instanceof HTMLElement ? card.offsetParent : null;

    const measureGeometry = (): void => {
      const areaHeight = area?.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 0);
      if (!card || areaHeight <= 0) {
        setGeometry((prev) => (prev === null ? prev : null));
        return;
      }
      const next: StackGeometry = {
        cardTop: card.offsetTop,
        cardBottom: card.offsetTop + card.offsetHeight,
        areaHeight,
      };
      setGeometry((prev) =>
        prev !== null
        && prev.cardTop === next.cardTop
        && prev.cardBottom === next.cardBottom
        && prev.areaHeight === next.areaHeight
          ? prev
          : next,
      );
    };

    measureGeometry();
    if (!card || typeof ResizeObserver === "undefined") return undefined;
    const resizeObserver = new ResizeObserver(measureGeometry);
    resizeObserver.observe(card);
    if (area) resizeObserver.observe(area);
    const attrObserver = new MutationObserver(measureGeometry);
    attrObserver.observe(card, { attributes: true, attributeFilter: ["style", "data-placed"] });
    window.addEventListener("resize", measureGeometry);
    return () => {
      resizeObserver.disconnect();
      attrObserver.disconnect();
      window.removeEventListener("resize", measureGeometry);
    };
  }, [hasMessages]);

  const layout = useMemo<QuickBubbleLayout>(() => {
    if (messages.length === 0) {
      return { placement: "above", visibleCount: 0, maxStackHeight: 0, compact: false };
    }
    if (!geometry || geometry.areaHeight <= 0) {
      return { placement: "above", visibleCount: messages.length, maxStackHeight: 360, compact: false };
    }
    const heights = messages.map((msg, idx) => {
      const isNewest = idx === messages.length - 1;
      if (isNewest) {
        return expandedHeightsRef.current.get(msg.id) ?? estimateBubbleHeight(msg, 4);
      }
      return measuredHeightsRef.current.get(msg.id) ?? estimateBubbleHeight(msg, 2);
    });
    return resolveQuickBubbleLayout({
      cardTop: geometry.cardTop,
      cardBottom: geometry.cardBottom,
      areaHeight: geometry.areaHeight,
      heights,
    });
  }, [geometry, measureVersion, messages]);

  const visible = useMemo(() => {
    if (messages.length === 0 || layout.visibleCount <= 0) return [];
    const start = Math.max(0, messages.length - layout.visibleCount);
    return messages.slice(start);
  }, [layout.visibleCount, messages]);

  // 새 말이 들어오거나 스트리밍 중 줄이 늘 때:
  // 1) 밀려난 오래된 말풍선은 직전 자리에 absolute로 남겨 위로 부드럽게 흩어지게 한다.
  // 2) 새 말이 추가됐으면 기존 말풍선만 빠르게 위로 비켜 주고(LIFT_EASE), 새 말은 65ms 뒤에 떠올라 겹치지 않게 한다.
  // 3) 같은 말풍선이 스트리밍으로 줄이 늘었을 때는 말풍선 사이 간격을 유지한 채 묶음 전체가 함께 미끄러진다.
  useLayoutEffect(() => {
    // 첫 자리 측정 전 렌더에서는 스냅샷과 퇴장 유령을 만들지 않아,
    // 좁은 자리에서 처음 열 때 화면에 나온 적 없는 오래된 말풍선이 사라지는 움직임으로 끼어들지 않게 한다.
    if (!geometry) return;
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
          evicted.push({ ...snap, exitKey: `${id}:${++exitSeqRef.current}` });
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
        const isLast = meta.index === visible.length - 1;
        const maxLines = isLast ? (layout.compact ? 2 : 4) : 2;
        const nextTop = el.offsetTop;
        const prev = prevSnapshots.get(id);
        nextSnapshots.set(id, {
          item: meta.item,
          top: nextTop,
          left: el.offsetLeft,
          width: el.offsetWidth,
          maxLines,
          showSpeaker: meta.index === 0,
        });

        // 새 말풍선이 추가된 프레임에만 기존 말풍선을 개별 FLIP으로 위로 미끄러지게 한다.
        if (calm || !membershipChanged || !prev || typeof el.animate !== "function") continue;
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
        && !membershipChanged
        && !closing
        && layout.placement === "above"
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
      prevStackHeightRef.current = nextStackHeight;
    }

    for (const [id, anim] of activeAnimsRef.current) {
      if (!visibleMap.has(id)) {
        anim.cancel();
        activeAnimsRef.current.delete(id);
      }
    }
    prevSnapshotsRef.current = nextSnapshots;
    mountedRef.current = true;
  }, [calm, closing, geometry, layout.compact, layout.placement, visible]);

  if (messages.length === 0) return null;

  const t = getAdmiralT(language);
  const speakerName = t("admiral.name");
  const seeInChatLabel = t("admiral.quick.seeInChat");
  const fade = visible.length > 0 && visible.length < messages.length;
  const alreadyMounted = mountedRef.current;

  return (
    <div
      ref={rootRef}
      className="companion-quick-bubbles"
      data-testid="companion-quick-bubbles"
      data-admiral-tone={tone}
      data-placement={layout.placement}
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
            top: ghost.top,
            left: ghost.left,
            width: ghost.width,
            "--quick-bubble-lines": ghost.maxLines,
          } as CSSProperties}
        >
          <p className="companion-quick-bubble-body">
            <QuickBubbleBody item={ghost.item} speakerName={ghost.showSpeaker ? speakerName : null} language={language} />
          </p>
        </div>
      ))}
      {visible.map((item, index) => {
        const isLast = index === visible.length - 1;
        const maxLines = isLast ? (layout.compact ? 2 : 4) : 2;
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
            showSpeaker={index === 0}
            speakerName={speakerName}
            maxLines={maxLines}
            delayMs={delayMs}
            seeInChatLabel={seeInChatLabel}
            language={language}
            onChat={onChat}
            onHeight={onBubbleHeight}
          />
        );
      })}
    </div>
  );
}
