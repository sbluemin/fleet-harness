import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { getConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import {
  ADMIRAL_QUICK_WIDTH,
  COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM,
  COMPANION_CHAT_ANCHOR_CLEARANCE_TOP,
  COMPANION_CHAT_DEFAULT_HEIGHT,
  COMPANION_CHAT_DEFAULT_WIDTH,
  COMPANION_CHAT_MIN_HEIGHT,
  carryCompanionHome,
  computeAdmiralQuickBounds,
  computeCompanionChatBounds,
  enlargeCompanionBounds,
  fitCompanionBounds,
  resizeCompanionBounds,
  type CompanionBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import type { AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { getAdmiralT } from "../../../../features/admiral/client/i18n.js";
import type { CompanionWorkArea } from "../../../../features/companion/shared/companion-types.js";
import { openConsoleArchive } from "../../../../features/settings/client/settings-door.js";
import type { TheWorldClient } from "../../../../features/the-world/client/index.js";
import { useCommandBoardOpen } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { openCommanderConversation } from "../../../../features/workspace/client/commander-tab/commander-navigation.js";
import { ContextRailZone } from "../../../../features/workspace/client/conversation/context-rail/store.js";
import { useT } from "../i18n/index.js";
import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import type { ServerStore } from "../runtime/server-store.js";
import { CompanionAdmiralChat } from "./companion-admiral.js";
import { useCardMoves, useWidened } from "./companion-chat-card.js";
import { startsChatMove } from "./companion-chat-drag.js";
import { CompanionChatControls, type CompanionChatResize } from "./companion-chat-edges.js";
import { handleAdmiralChatEscape } from "./companion-chat-escape.js";
import type { CompanionChatEvents } from "./companion-notice-cards.js";
import type { ConsoleAdmiralMemory } from "./console-admiral-memory.js";
import { useReturnsToWorld } from "./flow-world-return.js";

const NARROW_MARGIN_PX = 14;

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
export function ConsoleAdmiralPopover({ server, talk, onTalk, onQuickBounds, onQuickOccupied, language, theWorld, area, anchor, initialSize, initialPosition, onPlaced, onClose, outerRef, closing = false, quickClosing = false, fading = false, hideClosingAvatars = false }: {
  readonly server: ServerStore;
  readonly talk: AdmiralTalk;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  /** 퀵 입력이 선 자리. 채팅이 되거나 닫히면 `null`이다. */
  readonly onQuickBounds: (bounds: CompanionBounds | null) => void;
  /** 퀵 입력 카드와 위 말풍선까지 합친 자리. 완료 두 줄이 말풍선을 덮지 않게 한다. */
  readonly onQuickOccupied?: ((bounds: CompanionBounds | null) => void) | undefined;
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
  /** 외부 아바타 이동 층이 카드 안의 대상 자리를 읽는 참조. */
  readonly outerRef?: RefObject<HTMLElement | null> | undefined;
  /** 닫히는 비행 동안 흐려지며 입력을 받지 않고 제자리에 남는다. */
  readonly closing?: boolean | undefined;
  /** 퀵 입력이 닫히며 말풍선과 함께 물러나는 중이다. */
  readonly quickClosing?: boolean | undefined;
  /** 날아갈 제독 없이 흐려지기만 한다. */
  readonly fading?: boolean | undefined;
  /** 바탕 제독이 이미 복귀한 닫기 마무리 프레임 동안 카드·플로우 안의 아바타를 숨겨 겹침을 막는다. */
  readonly hideClosingAvatars?: boolean | undefined;
}) {
  const shellRef = useRef<HTMLElement | null>(null);
  const bindShellRef = useCallback((node: HTMLElement | null) => {
    shellRef.current = node;
    if (outerRef) outerRef.current = node;
  }, [outerRef]);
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
    onQuickBounds(quickClosing ? null : quickBounds);
    return () => onQuickBounds(null);
  }, [onQuickBounds, quickBounds, quickClosing]);

  useEffect(() => {
    if (!onQuickOccupied) return undefined;
    if (!quick || quickClosing || !quickBounds) {
      onQuickOccupied(null);
      return undefined;
    }
    const shell = shellRef.current;
    const layer = shell?.offsetParent instanceof HTMLElement ? shell.offsetParent : null;
    if (!shell || !layer) {
      onQuickOccupied(quickBounds);
      return undefined;
    }
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const origin = layer.getBoundingClientRect();
      let minX = quickBounds.x;
      let minY = quickBounds.y;
      let maxX = quickBounds.x + quickBounds.width;
      let maxY = quickBounds.y + quickBounds.height;
      for (const bubble of shell.querySelectorAll<HTMLElement>("[data-companion-quick-hit]:not([data-exiting])")) {
        const box = bubble.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        minX = Math.min(minX, Math.floor(box.left - origin.left));
        minY = Math.min(minY, Math.floor(box.top - origin.top));
        maxX = Math.max(maxX, Math.ceil(box.right - origin.left));
        maxY = Math.max(maxY, Math.ceil(box.bottom - origin.top));
      }
      onQuickOccupied({ x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) });
    };
    const later = (): void => { frame ||= requestAnimationFrame(measure); };
    const observer = new MutationObserver(later);
    observer.observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-exiting", "data-placement", "style"] });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    resize?.observe(shell);
    measure();
    return () => {
      observer.disconnect();
      resize?.disconnect();
      cancelAnimationFrame(frame);
      onQuickOccupied(null);
    };
  }, [onQuickOccupied, quick, quickBounds, quickClosing]);
  const [chatBounds, setBounds] = useState(() => positionRef.current
    ? keepVisible(area, { ...positionRef.current, ...sizeRef.current })
    : placeBesideAdmiral(area, anchor, sizeRef.current));
  /** 패널 때문에 잠시 비켜섰다가 닫히면 돌아갈 원래 자리. */
  const homeRef = useRef<{ readonly x: number; readonly y: number } | undefined>(
    positionRef.current ?? { x: chatBounds.x, y: chatBounds.y },
  );
  const [gesture, setGesture] = useState<"move" | "resize" | null>(null);
  const flowOpen = useCommandBoardOpen() && talk.form === "chat";
  /** 플로우를 보는 동안만 크다. 사람이 놓은 자리와 크기는 그대로 두고 저장하지 않는다. */
  const [enlarged, setEnlarged] = useState(false);
  if (enlarged && !flowOpen && !closing) setEnlarged(false);
  /** 크게 펼친 창을 사람이 옮긴 자리. 다시 펼치면 새로 잡는다. */
  const [largeAt, setLargeAt] = useState<{ readonly x: number; readonly y: number } | null>(null);
  if (largeAt && !enlarged) setLargeAt(null);
  const largeBounds = useMemo(() => {
    const placed = enlargeCompanionBounds({ ...area, x: 0, y: 0 }, chatBounds);
    return placed && largeAt ? { ...placed, ...largeAt } : placed;
  }, [area, chatBounds, largeAt]);
  const large = enlarged && largeBounds !== null;
  const flowNavigation = useMemo(() => ({
    ...(theWorld ? { openObjective: openCommanderConversation } : {}),
    openArchive: openConsoleArchive,
    enlarge: largeBounds ? { on: large, toggle: () => setEnlarged((on) => !on) } : undefined,
  }), [large, largeBounds, theWorld]);
  const bounds = quickBounds ?? (large ? largeBounds : chatBounds);

  const placedArea = useRef(area);
  useLayoutEffect(() => {
    if (placedArea.current === area) return;
    placedArea.current = area;
    setLargeAt(null);
    setBounds((current) => keepVisible(area, { ...current, ...(positionRef.current ?? homeRef.current), ...sizeRef.current }));
  }, [area]);

  const events = useMemo<CompanionChatEvents>(() => ({
    subscribe: (channel, listener) => subscribeServerConsoleChannel(server, channel, listener),
    onReconnect: (listener) => subscribeServerConsoleReconnect(server, listener),
  }), [server]);

  /** 월드에서 연 제독은 월드의 목표와 사령관에게 간다. */
  const navigation = useMemo<AdmiralNavigationOverrides | undefined>(() => theWorld ? {
    openCommodore: (commodoreId, options) => {
      if (options?.objectiveId) theWorld.focusObjective(commodoreId, options.objectiveId);
      else theWorld.focusCommodore(commodoreId);
    },
    openObjective: (objectiveId, commodoreId) => theWorld.focusObjective(commodoreId ?? "", objectiveId),
    openTaskforce: theWorld.openTaskforce,
  } : undefined, [theWorld]);
  /** 가운데 화면이 같은 대화를 보이므로 앞을 가린 이 창은 물러난다. */
  const openObjectiveInConsole = useCallback((objectiveId: string, commodoreId: string | null): void => {
    openCommanderConversation(commodoreId ?? "", objectiveId);
    onClose();
  }, [onClose]);

  /** 사람이 옮기거나 키운 자리만 기억한다. */
  const settle = (start: CompanionBounds, latest: CompanionBounds, resized: boolean): void => {
    setGesture(null);
    const changed = latest.x !== start.x || latest.y !== start.y || latest.width !== start.width || latest.height !== start.height;
    if (!changed) return;
    positionRef.current = { x: latest.x, y: latest.y };
    homeRef.current = positionRef.current;
    if (resized) sizeRef.current = { width: latest.width, height: latest.height };
    onPlaced({ chatPosition: positionRef.current, ...(resized ? { chatSize: sizeRef.current } : {}) });
  };

  const resizeStart = useRef(bounds);
  const onResize = ({ edge, dx, dy, phase }: CompanionChatResize): void => {
    if (phase === "start") {
      resizeStart.current = bounds;
      // 크게 펼친 창의 변을 끌면 그때부터는 사람이 고른 크기다.
      setBounds(bounds);
      setEnlarged(false);
      setGesture("resize");
      return;
    }
    const latest = resizeCompanionBounds(resizeStart.current, edge, dx, dy, { ...area, x: 0, y: 0 });
    setBounds(latest);
    if (phase === "end") settle(resizeStart.current, latest, true);
  };

  const startMove = (event: PointerEvent<HTMLElement>): void => {
    const shell = shellRef.current;
    if (event.button !== 0 || !shell || quick || !startsChatMove(event)) return;
    const { pointerId, clientX, clientY } = event;
    const start = bounds;
    const home = chatBounds;
    let latest = start;
    /** 크게 펼친 창은 원래 크기로 돌아갈 자리도 함께 옮긴다. */
    const settled = (): CompanionBounds => large ? carryCompanionHome({ ...area, x: 0, y: 0 }, home, start, latest) : latest;
    const move = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      // 단추를 뗀 것을 놓쳤으면 여기서 끝낸다. 남겨 두면 다음 끌기와 겹친다.
      if (next.buttons === 0) {
        end(next);
        return;
      }
      const dx = next.clientX - clientX;
      const dy = next.clientY - clientY;
      latest = {
        ...start,
        x: Math.max(0, Math.min(area.width - start.width, start.x + dx)),
        y: Math.max(0, Math.min(area.height - start.height, start.y + dy)),
      };
      if (large) setLargeAt({ x: latest.x, y: latest.y });
      setBounds(settled());
    };
    const end = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      shell.removeEventListener("pointermove", move);
      shell.removeEventListener("pointerup", end);
      shell.removeEventListener("pointercancel", end);
      shell.removeEventListener("lostpointercapture", end);
      settle(home, settled(), false);
    };
    shell.setPointerCapture(pointerId);
    shell.addEventListener("pointermove", move);
    shell.addEventListener("pointerup", end);
    shell.addEventListener("pointercancel", end);
    shell.addEventListener("lostpointercapture", end);
    setGesture("move");
  };

  // 뒤에 열린 월드 지휘실이나 콘솔 패널도 문서에서 Esc를 듣는다. 대화창에서 누른 Esc는 그보다 먼저 받아 대화창만 닫는다.
  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      const shell = shellRef.current;
      if (!(event.target instanceof Element) || !shell?.contains(event.target)) return;
      // 대화 안에서 펼친 창은 스스로 닫는다.
      if (shell.contains(event.target.closest("[role='dialog']"))) return;
      handleAdmiralChatEscape(event, shell, getConsoleAreaPopupRoot(), onClose);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [onClose]);

  // 월드는 창 전체의 키를 듣고, 월드 밖 입력창의 초점을 거둔다. 대화창에서 친 키는 월드로 보내지 않는다.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => { if (theWorld) event.stopPropagation(); };

  const placed = !quick || quickHeight > 0;
  const moves = useCardMoves(placed);
  const widened = useWidened(talk.form);
  const admiralSide: "left" | "right" | "center" = quickBounds && anchor
    ? Math.abs(anchor.x - (quickBounds.x + quickBounds.width / 2)) <= 36
      ? "center"
      : anchor.x > quickBounds.x + quickBounds.width / 2 ? "right" : "left"
    : "right";
  const t = getAdmiralT(language);
  const tc = useT();
  const returnsToWorld = useReturnsToWorld();
  return (
    <section
      ref={bindShellRef}
      className="companion-chat-shell companion-chat-card console-admiral-popover"
      role="region"
      aria-label={flowOpen ? tc("commandBoard.title") : t(quick ? "admiral.quick.aria" : "admiral.popover.aria")}
      data-form={talk.form}
      data-placed={(placed || quickClosing) || undefined}
      data-moves={closing || quickClosing ? undefined : moves}
      data-quick-closing={quickClosing ? "true" : undefined}
      data-widened={widened}
      data-testid="console-admiral-popover"
      data-gesture={gesture ?? undefined}
      data-fading={fading || undefined}
      data-closing-handoff={hideClosingAvatars || undefined}
      inert={(closing || quickClosing) || undefined}
      style={{
        left: bounds.x,
        top: bounds.y,
        width: bounds.width,
        height: bounds.height,
        "--console-vw": `${bounds.width / 100}px`,
      } as CSSProperties}
      onPointerDown={startMove}
      onKeyDown={onKeyDown}
    >
      <ContextRailZone.Provider value="admiral">
        <CompanionAdmiralChat
          language={language}
          talk={talk}
          onTalk={onTalk}
          onQuickHeight={quickClosing ? undefined : setQuickHeight}
          navigation={navigation}
          flowNavigation={flowNavigation}
          server={server}
          events={events}
          onReady={undefined}
          onSelectServer={undefined}
          onOpenObjectiveInConsole={openObjectiveInConsole}
          admiralSide={admiralSide}
          quickClosing={quickClosing}
        />
      </ContextRailZone.Provider>
      {quick || closing || quickClosing ? null : <CompanionChatControls language={language} label={returnsToWorld ? tc("commandBoard.returnToWorld") : undefined} onClose={onClose} onResize={onResize} />}
    </section>
  );
}
