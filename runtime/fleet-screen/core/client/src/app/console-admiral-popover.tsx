import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { getConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import {
  ADMIRAL_QUICK_WIDTH,
  COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM,
  COMPANION_CHAT_ANCHOR_CLEARANCE_TOP,
  COMPANION_CHAT_DEFAULT_HEIGHT,
  COMPANION_CHAT_DEFAULT_WIDTH,
  COMPANION_CHAT_MIN_HEIGHT,
  COMPANION_CHAT_MIN_WIDTH,
  computeAdmiralQuickBounds,
  computeCompanionChatBounds,
  computeCompanionPlanningBounds,
  fitCompanionBounds,
  type CompanionBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import type { AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { getAdmiralT } from "../../../../features/admiral/client/i18n.js";
import type { CompanionWorkArea } from "../../../../features/companion/shared/companion-types.js";
import { openObjectiveDetail } from "../../../../features/objectives/client/unified-detail-nav.js";
import type { TheWorldClient } from "../../../../features/the-world/client/index.js";
import { subscribeConversationSurface } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { ContextRailZone } from "../../../../features/workspace/client/conversation/context-rail/store.js";
import { openAdmiralPlanningInConsole } from "../integration/admiral-planning.js";
import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import type { ServerStore } from "../runtime/server-store.js";
import { CompanionAdmiralChat } from "./companion-admiral.js";
import { admiralChatShouldClose } from "./companion-chat-escape.js";
import type { CompanionChatEvents } from "./companion-notice-cards.js";
import type { ConsoleAdmiralMemory } from "./console-admiral-memory.js";

const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
type Edge = typeof EDGES[number];
/** 대화창의 머리. 비어 있는 곳을 끌면 창이 움직인다. */
const HANDLE_SELECTOR = ".companion-chat-pill-row, .admiral-stage-helm, .companion-chat-empty";
const NARROW_MARGIN_PX = 14;
/** 이보다 좁으면 대화창이 가운데 화면을 거의 덮는다. 거기서 다른 대화를 열면 대화창이 물러난다. */
const NARROW_AREA_PX = 700;
const CONTROL_SELECTOR = "button, a, input, textarea, select, canvas, [contenteditable], [role='button'], [role='tab'], [tabindex]";

function resized(start: CompanionBounds, edge: Edge, dx: number, dy: number, area: CompanionWorkArea): CompanionBounds {
  const minWidth = Math.min(COMPANION_CHAT_MIN_WIDTH, start.width);
  const minHeight = Math.min(COMPANION_CHAT_MIN_HEIGHT, start.height);
  let { x, y, width, height } = start;
  if (edge.includes("e")) width = Math.max(minWidth, Math.min(area.width - x, width + dx));
  if (edge.includes("s")) height = Math.max(minHeight, Math.min(area.height - y, height + dy));
  if (edge.includes("w")) {
    const shift = Math.max(-x, Math.min(width - minWidth, dx));
    x += shift;
    width -= shift;
  }
  if (edge.includes("n")) {
    const shift = Math.max(-y, Math.min(height - minHeight, dy));
    y += shift;
    height -= shift;
  }
  return { x, y, width, height };
}

/** 사람이 놓은 자리는 보이는 한 그대로 둔다. 화면을 벗어날 때만 안으로 들인다. */
function keepVisible(area: CompanionWorkArea, bounds: CompanionBounds): CompanionBounds {
  const visible = bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= area.width && bounds.y + bounds.height <= area.height;
  return visible ? bounds : fitCompanionBounds(area, bounds);
}

/** 제독 옆에 세운다. 폭이 좁아 제독을 덮게 되면 위아래 빈 높이에 맞춰 줄여 제독을 남긴다. */
function placeBesideAdmiral(
  area: CompanionWorkArea,
  anchor: CompanionPlacementAnchor | null,
  size: { readonly width: number; readonly height: number },
): CompanionBounds {
  const placed = computeCompanionChatBounds(area, anchor, size);
  const covers = anchor !== null
    && anchor.x > placed.x && anchor.x < placed.x + placed.width && anchor.y > placed.y && anchor.y < placed.y + placed.height;
  if (!covers) return placed;
  const room = Math.max(anchor.y - COMPANION_CHAT_ANCHOR_CLEARANCE_TOP, area.height - anchor.y - COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM) - NARROW_MARGIN_PX;
  return room >= COMPANION_CHAT_MIN_HEIGHT ? computeCompanionChatBounds(area, anchor, { ...size, height: Math.min(size.height, room) }) : placed;
}

/**
 * 콘솔 위에 뜨는 퀵 입력과 제독 대화창. 속은 바탕화면 컴패니언의 창과 같은 `CompanionAdmiralChat`이고,
 * 여기서는 운영체제 창이 하던 일(자리, 크기, 옮기기, 닫기)만 맡는다.
 */
export function ConsoleAdmiralPopover({ server, talk, onTalk, onQuickBounds, language, theWorld, area, anchor, initialSize, initialPosition, onPlaced, onClose }: {
  readonly server: ServerStore;
  readonly talk: AdmiralTalk;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  /** 퀵 입력이 선 자리. 채팅이 되거나 닫히면 `null`이다. */
  readonly onQuickBounds: (bounds: CompanionBounds | null) => void;
  readonly language: "en" | "ko";
  /** 월드 위에 떠 있을 때만 있다. */
  readonly theWorld: TheWorldClient | null;
  readonly area: CompanionWorkArea;
  readonly anchor: CompanionPlacementAnchor | null;
  readonly initialSize: { readonly width: number; readonly height: number } | undefined;
  /** 사람이 놓은 자리. 없으면 제독 옆에 선다. */
  readonly initialPosition: { readonly x: number; readonly y: number } | undefined;
  readonly onPlaced: (placed: Pick<ConsoleAdmiralMemory, "chatPosition" | "chatSize">) => void;
  readonly onClose: () => void;
}) {
  const shellRef = useRef<HTMLElement | null>(null);
  const sizeRef = useRef(initialSize ?? { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT });
  /** 사람이 놓은 자리. 창이 좁아져 잠시 비켜선 자리로 덮지 않는다. */
  const positionRef = useRef(initialPosition);
  const quick = talk.form === "quick";
  const [quickHeight, setQuickHeight] = useState(0);
  const quickBounds = useMemo(
    () => quick ? computeAdmiralQuickBounds(area, anchor, { width: ADMIRAL_QUICK_WIDTH, height: quickHeight }) : null,
    [anchor, area, quick, quickHeight],
  );
  useLayoutEffect(() => {
    onQuickBounds(quickBounds);
    return () => onQuickBounds(null);
  }, [onQuickBounds, quickBounds]);
  const [chatBounds, setBounds] = useState(() => positionRef.current
    ? keepVisible(area, { ...positionRef.current, ...sizeRef.current })
    : placeBesideAdmiral(area, anchor, sizeRef.current));
  /** 입안 무대를 펴기 전의 자리. 무대가 걷히면 돌아온다. */
  const beforePlanning = useRef<CompanionBounds | null>(null);
  const [gesture, setGesture] = useState<"move" | Edge | null>(null);
  const bounds = quickBounds ?? chatBounds;

  const placedArea = useRef(area);
  useLayoutEffect(() => {
    if (placedArea.current === area) return;
    placedArea.current = area;
    setBounds((current) => beforePlanning.current
      ? fitCompanionBounds(area, current)
      : keepVisible(area, { ...current, ...positionRef.current, ...sizeRef.current }));
  }, [area]);

  const { planning } = talk;
  useLayoutEffect(() => {
    if (planning === (beforePlanning.current !== null)) return;
    setBounds((current) => {
      if (planning) {
        beforePlanning.current = current;
        return computeCompanionPlanningBounds(placedArea.current, current, anchor);
      }
      const back = beforePlanning.current;
      beforePlanning.current = null;
      return back ? keepVisible(placedArea.current, { ...back, ...positionRef.current }) : current;
    });
  }, [anchor, planning]);

  const narrow = area.width < NARROW_AREA_PX;
  useEffect(() => narrow && !quick ? subscribeConversationSurface(onClose) : undefined, [narrow, onClose, quick]);

  const events = useMemo<CompanionChatEvents>(() => ({
    subscribe: (channel, listener) => subscribeServerConsoleChannel(server, channel, listener),
    onReconnect: (listener) => subscribeServerConsoleReconnect(server, listener),
  }), [server]);

  const navigation = useMemo<AdmiralNavigationOverrides>(() => theWorld ? {
    openPlanning: openAdmiralPlanningInConsole,
    openCommodore: (commodoreId, options) => {
      if (options?.objectiveId) theWorld.focusObjective(commodoreId, options.objectiveId);
      else theWorld.focusCommodore(commodoreId);
    },
    openObjective: (objectiveId, commodoreId) => theWorld.focusObjective(commodoreId ?? "", objectiveId),
    openTaskforce: theWorld.openTaskforce,
  } : {
    openObjective: (objectiveId, commodoreId) => openObjectiveDetail({ objectiveId, ...(commodoreId ? { commodoreId } : {}) }),
  }, [theWorld]);

  const startGesture = (kind: "move" | Edge, event: PointerEvent<HTMLElement>): void => {
    const shell = shellRef.current;
    if (event.button !== 0 || !shell || quick) return;
    event.preventDefault();
    const { pointerId, clientX, clientY } = event;
    const start = bounds;
    let latest = start;
    const move = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      // 단추를 뗀 것을 놓쳤으면 여기서 끝낸다. 남겨 두면 다음 끌기와 겹친다.
      if (next.buttons === 0) {
        end(next);
        return;
      }
      const dx = next.clientX - clientX;
      const dy = next.clientY - clientY;
      latest = kind === "move"
        ? {
            ...start,
            x: Math.max(0, Math.min(area.width - start.width, start.x + dx)),
            y: Math.max(0, Math.min(area.height - start.height, start.y + dy)),
          }
        : resized(start, kind, dx, dy, area);
      setBounds(latest);
    };
    const end = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      shell.removeEventListener("pointermove", move);
      shell.removeEventListener("pointerup", end);
      shell.removeEventListener("pointercancel", end);
      shell.removeEventListener("lostpointercapture", end);
      setGesture(null);
      const changed = latest.x !== start.x || latest.y !== start.y || latest.width !== start.width || latest.height !== start.height;
      if (!changed || beforePlanning.current) return;
      positionRef.current = { x: latest.x, y: latest.y };
      if (kind !== "move") sizeRef.current = { width: latest.width, height: latest.height };
      onPlaced({ chatPosition: positionRef.current, ...(kind === "move" ? {} : { chatSize: sizeRef.current }) });
    };
    shell.setPointerCapture(pointerId);
    shell.addEventListener("pointermove", move);
    shell.addEventListener("pointerup", end);
    shell.addEventListener("pointercancel", end);
    shell.addEventListener("lostpointercapture", end);
    setGesture(kind);
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>): void => {
    const target = event.target;
    if (!(target instanceof Element) || target.closest(CONTROL_SELECTOR)) return;
    // 머리 줄은 빈자리의 포인터를 아래로 넘기므로 자리로 판정한다.
    const onHandle = [...event.currentTarget.querySelectorAll(HANDLE_SELECTOR)].some((handle) => {
      const box = handle.getBoundingClientRect();
      return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    });
    if (onHandle) startGesture("move", event);
  };

  // 뒤에 열린 월드 지휘실이나 콘솔 패널도 문서에서 Esc를 듣는다. 대화창에서 누른 Esc는 그보다 먼저 받아 대화창만 닫는다.
  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      const shell = shellRef.current;
      if (!(event.target instanceof Element) || !shell?.contains(event.target)) return;
      // 대화 안에서 펼친 창은 스스로 닫는다.
      if (shell.contains(event.target.closest("[role='dialog']"))) return;
      if (!admiralChatShouldClose(event, shell, getConsoleAreaPopupRoot(), planning)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [onClose, planning]);

  // 월드는 창 전체의 키를 듣고, 월드 밖 입력창의 초점을 거둔다. 대화창에서 친 키는 월드로 보내지 않는다.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => { if (theWorld) event.stopPropagation(); };

  const t = getAdmiralT(language);
  return (
    <section
      ref={shellRef}
      className="companion-chat-shell console-admiral-popover"
      role="region"
      aria-label={t(quick ? "admiral.quick.aria" : "admiral.popover.aria")}
      data-form={talk.form}
      data-placed={!quick || quickHeight > 0 || undefined}
      data-testid="console-admiral-popover"
      data-gesture={gesture ?? undefined}
      style={{
        left: bounds.x,
        top: bounds.y,
        width: bounds.width,
        height: bounds.height,
        "--console-vw": `${bounds.width / 100}px`,
      } as CSSProperties}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <ContextRailZone.Provider value="admiral">
        <CompanionAdmiralChat
          language={language}
          talk={talk}
          onTalk={onTalk}
          onQuickHeight={setQuickHeight}
          navigation={navigation}
          server={server}
          events={events}
          onReady={undefined}
          onSelectServer={undefined}
          host="console"
        />
      </ContextRailZone.Provider>
      {quick ? null : <button
        type="button"
        className="console-admiral-close"
        aria-label={t("admiral.popover.close")}
        title={t("admiral.popover.close")}
        data-testid="console-admiral-close"
        onClick={onClose}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>}
      {quick ? null : EDGES.map((edge) => (
        <span key={edge} className={`console-admiral-edge is-${edge}`} aria-hidden="true" onPointerDown={(event) => { event.stopPropagation(); startGesture(edge, event); }} />
      ))}
    </section>
  );
}
