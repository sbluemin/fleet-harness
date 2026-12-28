import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type ReactNode, type RefObject, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent,
} from "react";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { CompanionBounds } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";
import type { CompanionChatLocale, CompanionChatTheme, CompanionDeckPlace, CompanionDeckShape, CompanionQuickSize } from "../../../../slots/index.js";
import { useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import type { AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import { AdmiralDeck } from "../../../../features/admiral/client/deck/admiral-deck.js";
import { closeCommandBoard, useCommandBoardOpen } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { useDeviceDisplaySettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { selectAdmiral } from "../../../../features/workspace/client/conversation/show-console-chat.js";
import { ObjectiveLinkOpenProvider } from "../../../../features/objectives/client/link-text.js";
import { OpenUIHttpsContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import { useConsoleLocale } from "../i18n/index.js";
import { useConsoleState } from "../hooks/use-store.js";
import { resetUnifiedViewer } from "../chrome/media-viewer/unified-media-viewer-store.js";
import { waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { ConversationPresenceSurface, useActiveServerStore, useServerRegistry, useScreenSlots, useSlotValue, useOptionalSlotValue } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { pictureOf } from "./companion-partner-header.js";
import { avatarSpotIn, CompanionChatHop, readChatSeat, readReducedMotion, type ChatHopStand } from "./companion-chat-hop.js";
import { CompanionKeyboardWays } from "./companion-keyboard-ways.js";
import { useCardMotion, useEnlargeTurns, useWidened } from "./companion-chat-card.js";
import { startsChatMove } from "./companion-chat-drag.js";
import { CompanionChatControls, type CompanionChatResize } from "./companion-chat-edges.js";
import { handleAdmiralChatEscape } from "./companion-chat-escape.js";
import { WindowChatContext } from "./window-chat-context.js";
import type { WindowState } from "./window-state.js";
import "./companion-chat.css";

function blurFocusedElement(container: HTMLElement | null): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  if (container === null || container.contains(active)) {
    active.blur();
  }
}

/** 쓰던 입력, 질문의 답, 펼친 메뉴. 돌아와도 초점을 그대로 둔다. */
const KEEPS_FOCUS = 'input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], .commodore-decision-shell';
const COMPOSER = '.conversation-stage:not(.is-the-world-open) :is(.objectives-commodore-foot, .taskforce-foot, .group-chat-dock, .group-standin-dock) :is([contenteditable="true"], textarea)';
/** 가려진 대화, 질문 카드의 답칸, 플로우 안의 입력창은 보고 있는 대화의 입력창이 아니다. */
const NOT_COMPOSER = "[inert], [hidden], .commodore-decision-shell, .companion-flow-host, .conversation-stage-view";

/** 다른 앱에서 돌아왔다. 보고 있는 대화의 입력창에 초점을 준다. 플로우나 설정처럼 대화가 가려진 화면은 그대로 둔다. */
function focusVisibleComposer(container: HTMLElement | null): void {
  if (!container || document.querySelector('[aria-modal="true"]:not([hidden])') || document.activeElement?.closest(KEEPS_FOCUS)) return;
  const composer = [...container.querySelectorAll<HTMLElement>(COMPOSER)].find((field) => !field.closest(NOT_COMPOSER));
  composer?.focus({ preventScroll: true });
}

function parseExternalHttpUrl(rawHref: string | null | undefined): string | null {
  if (typeof rawHref !== "string" || rawHref.trim().length === 0) return null;
  try {
    const parsed = new URL(rawHref, typeof window !== "undefined" ? window.location.href : "https://localhost/");
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/** 카드 밖으로 펼치는 것들. 창은 이만큼을 더 누를 수 있게 둔다. */
const BESIDE = ".companion-admiral-ways[data-open]";
const OVERFLOWING = `.fc-unified-deck, .fc-composer-menu, .console-area-popup-root > *, ${BESIDE}`;

const actualSize = (): number => 1;

function subscribeWindowSize(notify: () => void): () => void {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

function useQuickOverflow(
  shellRef: RefObject<HTMLElement | null>,
  active: boolean,
  height: number,
  zoom: number,
  placed: boolean,
  onSize: ((size: CompanionQuickSize) => void) | undefined,
): void {
  useEffect(() => {
    const shell = shellRef.current;
    if (!active || !shell || !onSize) return undefined;
    let told = "";
    let frame = 0;
    let drawn = false;
    const measure = (): void => {
      frame = 0;
      const card = shell.getBoundingClientRect();
      let top = 0;
      let right = 0;
      let bottom = 0;
      let left = 0;
      for (const element of shell.parentElement!.querySelectorAll(OVERFLOWING)) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        top = Math.max(top, card.top - box.top);
        bottom = Math.max(bottom, box.bottom - card.bottom);
        if (!element.matches(BESIDE)) continue;
        right = Math.max(right, box.right - card.right);
        left = Math.max(left, card.left - box.left);
      }
      const toDipRect = (left: number, top: number, right: number, bottom: number): CompanionBounds | null => {
        if (right <= left || bottom <= top) return null;
        const x = Math.max(0, Math.floor(left * zoom));
        const y = Math.max(0, Math.floor(top * zoom));
        return {
          x,
          y,
          width: Math.max(1, Math.ceil(right * zoom) - x),
          height: Math.max(1, Math.ceil(bottom * zoom) - y),
        };
      };
      const readTranslateY = (el: HTMLElement): number => {
        const raw = window.getComputedStyle(el).transform;
        if (!raw || raw === "none") return 0;
        if (typeof DOMMatrixReadOnly === "function") {
          try {
            const v = new DOMMatrixReadOnly(raw).m42;
            return Number.isFinite(v) ? v : 0;
          } catch {
            return 0;
          }
        }
        return 0;
      };
      const bubbles: CompanionBounds[] = [];
      const bubbleVisuals: CompanionBounds[] = [];
      let hasTransientVisual = false;
      const stack = shell.querySelector<HTMLElement>("[data-testid='companion-quick-bubbles']");
      const stackRect = stack?.getBoundingClientRect() ?? null;
      const stackShiftY = stack ? readTranslateY(stack) : 0;
      const stackRestingLeft = stackRect ? stackRect.left : 0;
      const stackRestingTop = stackRect ? stackRect.top - stackShiftY : 0;

      for (const bubble of shell.querySelectorAll<HTMLElement>("[data-companion-quick-hit]:not([data-exiting])")) {
        const currentBox = bubble.getBoundingClientRect();
        if (currentBox.width === 0 || currentBox.height === 0) continue;
        // 변환 전 도착 자리(resting)를 클릭 영역으로 삼고, 움직이는 중에는 출발·도착 자리를 모두 표시 영역에 넣어 잘림을 막는다.
        const resting = stackRect && bubble.offsetWidth > 0 && bubble.offsetHeight > 0
          ? toDipRect(
              stackRestingLeft + bubble.offsetLeft,
              stackRestingTop + bubble.offsetTop,
              stackRestingLeft + bubble.offsetLeft + bubble.offsetWidth,
              stackRestingTop + bubble.offsetTop + bubble.offsetHeight,
            )
          : toDipRect(currentBox.left, currentBox.top, currentBox.right, currentBox.bottom);
        const current = toDipRect(currentBox.left, currentBox.top, currentBox.right, currentBox.bottom);
        if (resting) {
          bubbles.push(resting);
          bubbleVisuals.push(resting);
        }
        if (current && resting && (
          Math.abs(current.x - resting.x) > 1
          || Math.abs(current.y - resting.y) > 1
          || Math.abs(current.width - resting.width) > 1
          || Math.abs(current.height - resting.height) > 1
        )) {
          hasTransientVisual = true;
          bubbleVisuals.push(current);
        }
      }
      for (const ghost of shell.querySelectorAll<HTMLElement>(".companion-quick-bubble[data-exiting='true']")) {
        const box = ghost.getBoundingClientRect();
        const rect = toDipRect(box.left, box.top - 16, box.right, box.bottom + 16);
        if (rect) {
          hasTransientVisual = true;
          bubbleVisuals.push(rect);
        }
      }
      // Windows는 창 모양 밖의 그림도 자른다. 질문을 펴고 접는 중에는 말풍선이 지나갈
      // 범위를 미리 확보하되, 클릭은 지금 보이는 말풍선에서만 받는다.
      const travel = Number(shell.querySelector<HTMLElement>("[data-quick-question-travel]")?.dataset.quickQuestionTravel);
      if (travel > 0 && stackRect && bubbles.length > 0) {
        const sweep = toDipRect(card.left, Math.min(card.top, stackRect.top) - travel,
          card.right, Math.max(card.bottom, stackRect.bottom) + travel);
        if (sweep) {
          hasTransientVisual = true;
          bubbleVisuals.push(sweep);
        }
      }
      const size: CompanionQuickSize = {
        height,
        top: Math.ceil(top * zoom),
        right: Math.ceil(right * zoom),
        bottom: Math.ceil(bottom * zoom),
        left: Math.ceil(left * zoom),
        drawn,
        ...(bubbles.length > 0 ? { bubbles } : {}),
        ...(hasTransientVisual && bubbleVisuals.length > 0 ? { bubbleVisuals } : {}),
      };
      const key = JSON.stringify(size);
      if (key === told) return;
      told = key;
      onSize(size);
    };
    const later = (): void => { frame ||= requestAnimationFrame(measure); };
    // 두 번째 그리기에 왔으면 제자리에 선 카드가 화면에 올랐다.
    let drawing = placed ? requestAnimationFrame(() => {
      drawing = requestAnimationFrame(() => {
        drawn = true;
        measure();
      });
    }) : 0;
    const changes = new MutationObserver(later);
    changes.observe(shell.parentElement!, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style", "data-open", "data-exiting", "data-placement", "data-side", "data-quick-question-travel"],
    });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    sizes?.observe(shell);
    const bubbleStack = shell.querySelector<HTMLElement>("[data-testid='companion-quick-bubbles']");
    if (bubbleStack) sizes?.observe(bubbleStack);
    shell.addEventListener("animationend", later, true);
    shell.addEventListener("transitionend", later, true);
    shell.addEventListener("fleet-quick-bubbles-settled", later, true);
    measure();
    return () => {
      changes.disconnect();
      sizes?.disconnect();
      shell.removeEventListener("animationend", later, true);
      shell.removeEventListener("transitionend", later, true);
      shell.removeEventListener("fleet-quick-bubbles-settled", later, true);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(drawing);
    };
  }, [active, height, zoom, onSize, placed, shellRef]);
}

const scaled = <T extends { readonly x: number; readonly y: number }>(box: T, zoom: number): T =>
  Object.fromEntries(Object.entries(box).map(([key, value]) => [key, typeof value === "number" ? value / zoom : value])) as T;

const cardStyle = (card: CompanionBounds, zoom: number): CSSProperties => ({
  left: card.x / zoom,
  top: card.y / zoom,
  width: card.width / zoom,
  height: card.height / zoom,
});

/** 갑판과 제독, 자리를 옮기는 사령관처럼 그림자 폭보다 멀리 가는 움직임인가. */
const travels = (animation: Animation): boolean => "animationName" in animation
  ? animation.animationName === "admiral-deck-leave"
  : !("transitionProperty" in animation) || /^(?:left|top|width|height)$/u.test(String(animation.transitionProperty));

/** 작전 입안의 갑판. 창은 갑판이 닿을 자리 전체라, 그려진 곳만 누를 수 있게 모양을 알린다. */
function CompanionDeck({ store, place, open, theme, locale, zoom, popupRoot, standRef, onTalk, onDeck, onReady, onGone }: {
  readonly store: ServerStore;
  readonly place: CompanionDeckPlace;
  readonly open: boolean;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly zoom: number;
  readonly popupRoot: RefObject<HTMLElement | null>;
  /** 갑판이 걷힐 때 선 제독의 모습을 남긴다. 채팅을 여는 비행이 이어받는다. */
  readonly standRef: RefObject<ChatHopStand | null>;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  readonly onDeck: ((shape: CompanionDeckShape) => void) | undefined;
  readonly onReady: (() => void) | undefined;
  readonly onGone: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      // 접히며 닫힌 갑판의 제독은 이미 바탕화면으로 돌아갔다.
      if (!openRef.current) return;
      const star = root?.querySelector(".admiral-deck-star .admiral-avatar");
      const spot = star && root ? avatarSpotIn(star, root) : null;
      const picture = star && root ? pictureOf(star, root.ownerDocument) : null;
      standRef.current = spot && picture ? { picture, spot } : null;
    };
  }, [standRef]);
  const rects = useCallback((): CompanionBounds[] => {
    const found = [
      ...rootRef.current?.querySelectorAll<HTMLElement>(`[data-admiral-deck-hit], ${OVERFLOWING}`) ?? [],
      ...popupRoot.current?.children ?? [],
    ];
    return found.flatMap((element) => {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return [];
      const x = Math.max(0, Math.floor(box.left * zoom));
      const y = Math.max(0, Math.floor(box.top * zoom));
      return [{ x, y, width: Math.max(1, Math.ceil(box.right * zoom) - x), height: Math.max(1, Math.ceil(box.bottom * zoom) - y) }];
    });
  }, [popupRoot, zoom]);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !open || !onDeck) return undefined;
    let told = "";
    let frame = 0;
    let quiet = 0;
    const measure = (): void => {
      frame = 0;
      // 숨쉬는 움직임은 끝나지 않는다. 끝나는 것만 다 멈출 때까지 다시 잰다.
      const settling = root.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime));
      // 말하며 까딱이는 것까지 세면 말이 오갈 때마다 화면 전체가 클릭을 막는다. 멀리 가는 움직임만 센다.
      const moving = settling.some(travels);
      const drawn = root.querySelector(".admiral-deck-star [data-star-frames], .admiral-deck-star [data-star-renderer=\"fallback\"]") !== null;
      const shape = { rects: rects(), moving, ...(drawn ? { drawn: true as const } : {}) };
      const key = JSON.stringify(shape);
      if (key !== told) {
        told = key;
        onDeck(shape);
      }
      window.clearTimeout(quiet);
      if (settling.length > 0 || !drawn) quiet = window.setTimeout(later, 60);
    };
    const later = (): void => { frame ||= requestAnimationFrame(measure); };
    const changes = new MutationObserver(later);
    changes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "data-open", "data-drag", "data-sail", "data-admiral-deck-hit"] });
    const sizes = new ResizeObserver(later);
    sizes.observe(root);
    for (const element of root.querySelectorAll("[data-admiral-deck-hit]")) sizes.observe(element);
    root.addEventListener("scroll", later, true);
    measure();
    return () => {
      changes.disconnect();
      sizes.disconnect();
      root.removeEventListener("scroll", later, true);
      window.clearTimeout(quiet);
      cancelAnimationFrame(frame);
    };
  }, [onDeck, open, place, rects]);
  useEffect(() => { if (open) onReady?.(); }, [onReady, open]);
  const status = useSlotValue(store.connection.status);
  const lost = status === "closed" || status === "unauthorized" || status === "incompatible";
  useEffect(() => { if (open && lost) onTalk({ type: "planning", on: false }); }, [lost, onTalk, open]);
  const deck = useMemo(() => ({
    area: { width: place.area.width / zoom, height: place.area.height / zoom },
    anchor: place.anchor && scaled(place.anchor, zoom),
    from: place.from && scaled(place.from, zoom),
  }), [place, zoom]);
  const { x: screenX, y: screenY } = place.area;
  const onScreen = useMemo(() => ({ x: screenX, y: screenY, scale: zoom }), [screenX, screenY, zoom]);
  return (
    <div ref={rootRef} className="companion-deck">
      <AdmiralDeck
        {...deck}
        language={locale}
        tone={theme}
        open={open}
        onTalk={onTalk}
        onGone={onGone}
        onOpenFlow={() => onTalk({ type: "flow" })}
        onScreen={onScreen}
        onMove={onDeck && ((anchor, dragging) => onDeck({ rects: rects(), moving: true, ...(dragging ? { dragging: true } : {}), anchor: { ...place.anchor, x: Math.round(anchor.x * zoom), y: Math.round(anchor.y * zoom) } }))}
      />
    </div>
  );
}

/** 그림이 올랐다는 소식이 끝내 없을 때 창이 투명하게 남지 않게 하는 한도. */
const VEIL_PRESENTED_LIMIT_MS = 5_000;

const CHAT_CROSS_PX = 8;
const CHAT_CROSS_AGAIN_MS = 250;


/** 창 모양과 입력만 맡는다. 내부에는 페이지와 같은 서버·기능·라우터가 선다. */
export default function ScreenWindowFrame({ state, children }: { readonly state: WindowState; readonly children: ReactNode }) {
  const { host, store: uiStore } = state;
  const { getZoomFactor = actualSize, onQuickSize, onDeck, onResize, onMove, onEnlarge, onChatHop, onChatSeat, onReady, onDrawn, onFlowOpenChange } = host;
  const { shell } = useScreenSlots();
  const theme = useConsoleState().activeTheme;
  const locale = useConsoleLocale() === "ko" ? "ko" : "en";
  const [quickRoot, setQuickRoot] = useState<HTMLElement | null>(null);
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
  const open = ui.form !== "away";
  const { form, words, ways, openAsk, openPlan, openFlow, openComposer, notice, selectionNonce } = ui;
  const liveTalk = useMemo<AdmiralTalk>(
    () => ({ form, words, ways, openAsk, openPlan, openFlow, openComposer, notice, selectionNonce }),
    [form, words, ways, openAsk, openPlan, openFlow, openComposer, notice, selectionNonce],
  );
  const hopPlace = ui.hop;
  const admiralSnap = useAdmiralSettled();
  const lastAdmiralFaceRef = useRef<AdmiralAvatarProps>({ state: "idle", activity: null, attentionTone: "warn" });
  if (admiralSnap.state) {
    lastAdmiralFaceRef.current = {
      state: admiralSnap.state.star.state,
      activity: admiralSnap.state.run.step ?? null,
      attentionTone: admiralSnap.state.run.phase === "error" || admiralSnap.state.star.reason === "admiral_turn_error" ? "coral" : "warn",
    };
  }
  const displaySettings = useDeviceDisplaySettingsStore();
  const lightMotion = displaySettings.state?.lightMotion === true;
  const servers = useServerRegistry();
  const activeServer = useActiveServerStore();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const popupRootRef = useRef<HTMLDivElement | null>(null);
  // 퀵 입력과 갑판에서는 대화 본문이 숨는다. 팝업과 좌표 기준은 항상 실제 창의 카드다.
  useLayoutEffect(() => bindConsoleAreaPopupRoot(popupRootRef.current), []);
  // 퀵 입력의 폭으로 사이드바와 작전 패널을 배치하지 않도록, 첫 그림 전에 새 영역을 다시 잰다.
  useLayoutEffect(() => bindConsoleAreaElement(shellRef.current), [ui.form]);
  const standRef = useRef<ChatHopStand | null>(null);
  const quick = ui.form === "quick";
  /** 접히는 갑판은 다 내려갈 때까지 남는다. 그때의 자리를 쓴다. */
  const decking = ui.form === "deck";
  const [deckPlace, setDeckPlace] = useState<{ readonly server: ServerStore; readonly place: CompanionDeckPlace } | null>(null);
  if (decking && ui.deck && activeServer && deckPlace?.place !== ui.deck) setDeckPlace({ server: activeServer, place: ui.deck });
  else if (!decking && open && deckPlace) setDeckPlace(null);
  /** 닫히는 채팅은 제독 아바타가 돌아갈 때까지 흐려지며 제자리에 남는다. */
  const isTargetActive = activeServer !== null && (!ui.connectionId || activeServer.id === ui.connectionId);
  const [heldChat, setHeldChat] = useState<{ readonly server: ServerStore; readonly talk: AdmiralTalk; readonly card: CompanionBounds } | null>(null);
  const closingChat = !open && hopPlace?.phase === "close" && heldChat !== null;
  if (open && ui.form === "chat" && isTargetActive && activeServer) {
    if (!heldChat || heldChat.server !== activeServer || heldChat.talk !== liveTalk || heldChat.card !== ui.card) {
      setHeldChat({ server: activeServer, talk: liveTalk, card: ui.card });
    }
  } else if (heldChat && !open && (!hopPlace || hopPlace.phase !== "close")) {
    setHeldChat(null);
  }
  /** 닫히거나 제독 곁의 말로 이어지는 퀵 입력은 전환이 끝날 때까지 제자리에 남는다. */
  const [heldQuick, setHeldQuick] = useState<{
    readonly server: ServerStore;
    readonly talk: AdmiralTalk;
    readonly card: CompanionBounds;
    readonly side: "left" | "right" | "center";
  } | null>(null);
  const closingQuick = !open && ui.quickClosing && heldQuick !== null;
  const foldingQuick = !open && ui.folding && heldQuick !== null;
  if (open && ui.form === "quick" && isTargetActive && activeServer) {
    if (
      !heldQuick
      || heldQuick.server !== activeServer
      || heldQuick.talk !== liveTalk
      || heldQuick.card !== ui.card
      || heldQuick.side !== ui.quickSide
    ) {
      setHeldQuick({ server: activeServer, talk: liveTalk, card: ui.card, side: ui.quickSide });
    }
  } else if (heldQuick && !open && !ui.quickClosing && !ui.folding) {
    setHeldQuick(null);
  }
  useLayoutEffect(() => {
    if (ui.form === "chat") return;
    standRef.current?.picture.remove();
    standRef.current = null;
    // 열린 채팅에서 서버를 오갈 때는 각 상대를 기억한다. 창이 채팅을 떠나면 모두 제독으로 돌아간다.
    for (const server of servers.all.get()) selectAdmiral(server);
  }, [servers, ui.form]);
  // 창이 모두 물러난 뒤에 플로우를 접는다. 먼저 접으면 흐려지는 동안 대화가 비친다.
  const chatGone = ui.form !== "chat" && !closingChat;
  useEffect(() => { if (chatGone) closeCommandBoard(activeServer); }, [activeServer, chatGone]);
  // 크게 펼친 것은 플로우를 보는 동안뿐이다. 닫히는 창은 보던 크기 그대로 흐려진다.
  const flowOpen = useCommandBoardOpen() && ui.form === "chat";
  const enlargedChat = ui.enlarge === "on" && ui.form === "chat" && !flowOpen;
  useEffect(() => { if (enlargedChat) onEnlarge?.(false); }, [enlargedChat, onEnlarge]);
  useEffect(() => { onFlowOpenChange?.(flowOpen); }, [flowOpen, onFlowOpenChange]);
  const [quickHeight, setQuickHeight] = useState(0);
  if (!quick && quickHeight !== 0) setQuickHeight(0);
  // 카드와 단축키 메뉴의 자리는 창 기준(DIP), 화면에서 잰 높이와 넘침은 CSS px다.
  // 손잡이는 처음부터 화면 좌표(screenX/Y)의 차이를 보내므로 다시 환산하지 않는다.
  const zoom = useSyncExternalStore(subscribeWindowSize, getZoomFactor);
  const status = useOptionalSlotValue(activeServer?.connection.status ?? null, "closed");
  const unavailable = !isTargetActive || status === "closed" || status === "incompatible" || status === "unauthorized";
  // 연결 안내에는 높이를 재는 입력창이 없다. 기본 카드로도 그리기 완료를 알려 지난 대화가 드러나지 않게 한다.
  const heightDip = quick && unavailable && !quickHeight ? ui.card.height : Math.ceil(quickHeight * zoom);
  useQuickOverflow(shellRef, quick && heightDip > 0, heightDip, zoom, ui.measured && ui.card.height === heightDip, onQuickSize);
  const placed = open && (!quick || (heightDip > 0 && ui.measured));
  const widened = useWidened(ui.form, ui.card);
  const [growing, endGrowth] = useCardMotion(widened);
  const [enlarging, endEnlarge] = useCardMotion(useEnlargeTurns(ui.enlarge));
  // 대화 폭은 사이드바를 배치한 다음 ResizeObserver로 온다. 두 측정 사이에 패널을 펼치지 않는다.
  const [placing, setPlacing] = useState(true);
  useLayoutEffect(() => {
    if (ui.form !== "chat") {
      setPlacing(true);
      return;
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPlacing(false));
    });
    return () => cancelAnimationFrame(frame);
  }, [ui.form]);
  const [resizing, setResizing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const handleResize = (resize: CompanionChatResize): void => {
    setResizing(resize.phase !== "end");
    onResize?.(resize);
  };
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const hopPlaceRef = useRef(hopPlace);
  hopPlaceRef.current = hopPlace;
  useLayoutEffect(() => {
    state.onSlide((card) => {
      const shell = shellRef.current;
      // 자라는 면은 카드와 따로 그린다. 그동안은 함께 다시 그린다.
      if (!shell || shell.dataset.form !== "chat" || shell.dataset.growing) return false;
      const { left, top } = cardStyle(card, zoomRef.current);
      shell.style.left = `${left}px`;
      shell.style.top = `${top}px`;
      return true;
    });
    return () => state.onSlide(null);
  }, [state]);
  const handleShellPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const shell = shellRef.current;
    const move = onMoveRef.current;
    if (!shell || !move || event.button !== 0 || uiStore.get().form !== "chat") return;
    if (!startsChatMove(event)) return;
    const { pointerId } = event;
    const readCursor = (ev: Pick<globalThis.PointerEvent, "clientX" | "clientY" | "screenX" | "screenY" | "pointerType">) => {
      const area = hopPlaceRef.current?.area;
      const scale = zoomRef.current;
      return area && ev.pointerType !== "touch"
        ? { x: (ev.screenX - area.x) / scale, y: (ev.screenY - area.y) / scale }
        : { x: ev.clientX, y: ev.clientY };
    };
    const startCursor = readCursor(event);
    const startCard = uiStore.get().card;
    const scale0 = zoomRef.current;
    const offsetX = startCursor.x - startCard.x / scale0;
    const offsetY = startCursor.y - startCard.y / scale0;
    let moved = false;
    let askedAt = 0;
    let latestX = startCard.x;
    let latestY = startCard.y;
    const onPointerMove = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      if (next.buttons === 0) {
        onPointerUp(next);
        return;
      }
      const cursor = readCursor(next);
      if (!moved && Math.hypot(cursor.x - startCursor.x, cursor.y - startCursor.y) < 4) return;
      if (!moved) {
        moved = true;
        setDragging(true);
        move({ x: startCard.x, y: startCard.y, phase: "start" });
      }
      const curScale = zoomRef.current;
      latestX = Math.round((cursor.x - offsetX) * curScale);
      latestY = Math.round((cursor.y - offsetY) * curScale);
      const area = hopPlaceRef.current?.area;
      const areaW = area ? area.width / curScale : window.innerWidth;
      const areaH = area ? area.height / curScale : window.innerHeight;
      const pastEdge = next.pointerType !== "touch"
        && Math.max(-cursor.x, cursor.x - areaW, -cursor.y, cursor.y - areaH) >= CHAT_CROSS_PX;
      const canCross = pastEdge && next.timeStamp - askedAt >= CHAT_CROSS_AGAIN_MS;
      if (canCross) askedAt = next.timeStamp;
      move({ x: latestX, y: latestY, phase: "move", ...(canCross ? { dragging: true as const } : {}) });
    };
    const onPointerUp = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      shell.removeEventListener("pointermove", onPointerMove);
      shell.removeEventListener("pointerup", onPointerUp);
      shell.removeEventListener("pointercancel", onPointerUp);
      shell.removeEventListener("lostpointercapture", onPointerUp);
      if (moved) {
        setDragging(false);
        move({ x: latestX, y: latestY, phase: "end" });
      }
    };
    // 카드 전체로 포인터를 넘기면 두 번 누른 대상도 카드로 바뀌어 머리와 단추를 구별할 수 없다.
    try { if (event.target instanceof Element) event.target.setPointerCapture(pointerId); } catch { /* 합성 이벤트 */ }
    shell.addEventListener("pointermove", onPointerMove);
    shell.addEventListener("pointerup", onPointerUp);
    shell.addEventListener("pointercancel", onPointerUp);
    shell.addEventListener("lostpointercapture", onPointerUp);
  }, [uiStore]);


  const bindShellRef = useCallback((node: HTMLDivElement | null) => {
    shellRef.current = node;
    setQuickRoot(node);
  }, []);

  useEffect(() => {
    if (open) return;
    resetUnifiedViewer();
    blurFocusedElement(shellRef.current);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (uiStore.get().form === "chat" && !shellRef.current?.querySelector(".conversation-chat:not([hidden]) .companion-admiral-stage:not([inert])")) return;
      if (document.querySelector('[aria-modal="true"]:not([hidden])')) return;
      // 두 갈래만 접히고 입력창은 남을 수 있다. 초점은 정말 닫힌 뒤에 거둔다.
      handleAdmiralChatEscape(event, shellRef.current, popupRootRef.current, () => uiStore.send({ type: "close" }));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, uiStore]);

  useEffect(() => {
    // 창이 뜨기 전에 초점을 받은 입력칸은 입력기에 이어지지 않아 첫 글자의 조합이 시작되지 않는다. 창이 초점을 가진 뒤에 다시 준다.
    let composingEl: EventTarget | null = null;
    const onCompositionStart = (event: CompositionEvent): void => { composingEl = event.target; };
    const onCompositionEnd = (event: CompositionEvent): void => { if (composingEl === event.target) composingEl = null; };
    const onFocusOut = (event: FocusEvent): void => { if (composingEl === event.target) composingEl = null; };
    const onWindowFocus = (): void => {
      const input = document.activeElement;
      if (!(input instanceof HTMLElement) || !input.isContentEditable) return;
      // 조합 중에 선택 범위를 거두고 초점을 뺐다 다시 주면 조합이 끊기고 커서가 맨 앞으로 튄다.
      if (composingEl === input) return;
      // 창보다 먼저 놓인 커서는 맨 앞에 있다. 입력칸이 떠나며 그 자리를 기억하지 않게 거둔다.
      window.getSelection()?.removeAllRanges();
      input.blur();
      input.focus({ preventScroll: true });
    };
    document.addEventListener("compositionstart", onCompositionStart, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    document.addEventListener("focusout", onFocusOut, true);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      document.removeEventListener("compositionstart", onCompositionStart, true);
      document.removeEventListener("compositionend", onCompositionEnd, true);
      document.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("focus", onWindowFocus);
    };
  }, []);

  const { returned } = ui;
  const seenReturn = useRef(returned);
  useEffect(() => {
    if (seenReturn.current === returned) return;
    seenReturn.current = returned;
    focusVisibleComposer(shellRef.current);
  }, [returned]);

  const { seat } = ui;
  const seatSeen = useRef(seat?.seq ?? 0);
  useLayoutEffect(() => {
    if (!seat || !onChatSeat) return undefined;
    const { seq } = seat;
    if (!seat.ask) {
      if (seat.vacant || seatSeen.current === seq) return undefined;
      seatSeen.current = seq;
      return waitPresentedThen(document.body, () => onChatSeat({ seq, shown: true }));
    }
    let told = "";
    let frame = 0;
    const look = (): void => {
      const shell = shellRef.current;
      const at = shell && !readReducedMotion(lightMotion) ? readChatSeat(shell) : null;
      const spot = at && { x: Math.round(at.x * zoom), y: Math.round(at.y * zoom), size: Math.round(at.size * zoom) };
      const key = JSON.stringify(spot);
      if (key !== told) onChatSeat({ seq, spot });
      told = key;
      // 돌아오는 동안 카드를 옮기거나 플로우를 여닫으면 새 자리를 다시 알린다.
      frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [lightMotion, onChatSeat, seat, zoom]);

  useEffect(() => {
    if (!open) return undefined;
    // 카드 둘레의 그림자는 이 창에 있지만 사람에게는 바깥이다.
    const onPointerDown = (event: PointerEvent): void => {
      const { target } = event;
      if (uiStore.get().form === "deck") {
        // 갑판 둘레의 투명한 자리는 바깥이다.
        if (target instanceof Element && !target.closest(".admiral-deck, .console-area-popup-root > *, .commodore-create-modal, [role='dialog']")) uiStore.send({ type: "outside" });
        return;
      }
      if (target instanceof Element && target !== shellRef.current && target.contains(shellRef.current)) uiStore.send({ type: "outside" });
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, uiStore]);

  const handleShellClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const externalUrl = parseExternalHttpUrl(anchor.getAttribute("href"));
    if (!externalUrl) return;
    event.preventDefault();
    shell.openExternal(externalUrl);
  }, [shell]);

  const handleOpenUIHttps = useCallback((url: string) => {
    const externalUrl = parseExternalHttpUrl(url);
    if (!externalUrl) return false;
    shell.openExternal(externalUrl);
    return true;
  }, [shell]);


  useEffect(() => {
    if (open && unavailable) onReady?.();
  }, [onReady, open, unavailable]);

  // 창에 닫기 전의 그림이 남아 있다. 프레임 수만 세면 화면이 밀릴 때 그 그림이 먼저 드러난다.
  const { veil } = ui;
  useEffect(() => {
    if (veil === null || !open || !onDrawn) return undefined;
    let stop: (() => void) | null = null;
    // 숨은 문서의 그림은 화면에 오르지 않는다. 보이게 된 뒤에 확인한다.
    const watch = (): void => {
      if (!document.hidden) stop ??= waitPresentedThen(document.body, () => onDrawn(veil), VEIL_PRESENTED_LIMIT_MS);
    };
    document.addEventListener("visibilitychange", watch);
    watch();
    return () => {
      document.removeEventListener("visibilitychange", watch);
      stop?.();
    };
  }, [onDrawn, open, veil]);

  const holdingQuick = closingQuick || foldingQuick;
  const cardShown = open || closingChat || holdingQuick;
  // 돌아가는 제독을 담으려고 창이 넓어지면 같은 화면 자리도 창 안의 좌표는 달라진다.
  const shownCard = holdingQuick && heldQuick ? heldQuick.card : ui.card;
  // 끄는 걸음은 React를 거치지 않고 카드를 옮긴다. React가 마지막에 그린 자리로 돌아오면 스타일을 다시 쓰지 않으므로 여기서 맞춘다.
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell || deckPlace) return;
    const { left, top } = cardStyle(shownCard, zoom);
    shell.style.left = `${left}px`;
    shell.style.top = `${top}px`;
  });
  const shownForm = deckPlace ? "deck" : closingChat ? "chat" : holdingQuick ? "quick" : ui.form;
  const chatTalk = closingChat ? heldChat?.talk ?? null : holdingQuick ? heldQuick?.talk ?? null
    : open && !decking && isTargetActive ? liveTalk : null;
  const chatSide = heldQuick?.side ?? ui.quickSide;
  const { flowRequest, enlarge } = ui;
  // 크기를 조절하거나 글이 흘러나오는 동안 같은 값이어야 대화 전체를 다시 그리지 않는다.
  // 끌기를 시작하고 놓을 때는 새로 그린다. 그 사이의 걸음은 카드만 옮긴다(`onSlide`).
  const dragStep = dragging ? ui.card : null;
  const windowChat = useMemo(() => ({
    host, talk: chatTalk, flowRequest, enlarge, quickSide: chatSide,
    quickClosing: holdingQuick, quickRoot, onQuickHeight: setQuickHeight,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dragStep은 값을 쓰지 않고 새로 그리게만 한다.
  }), [host, chatTalk, flowRequest, enlarge, chatSide, holdingQuick, quickRoot, dragStep]);
  const hopRequest = useMemo(() => ({
    phase: hopPlace?.phase ?? "idle" as const,
    seq: hopPlace?.seq ?? 0,
    anchor: hopPlace?.anchor ? scaled(hopPlace.anchor, zoom) : null,
    reducedMotion: lightMotion,
    vacant: seat?.vacant === true,
  }), [hopPlace, lightMotion, seat?.vacant, zoom]);

  return (
    <OpenUIHttpsContext.Provider value={handleOpenUIHttps}>
      <ObjectiveLinkOpenProvider value={handleOpenUIHttps}>
        {growing ? (
          // 카드의 면만 퀵 입력에서 채팅까지 자란다. 본문은 첫 장부터 최종 크기로 배치해 눌리지 않는다.
          <div className="companion-chat-shell companion-chat-growth" aria-hidden="true" style={{
            ...cardStyle(ui.card, zoom),
            "--grow-left": `${growing.x / zoom}px`,
            "--grow-top": `${growing.y / zoom}px`,
            "--grow-width": `${growing.width / zoom}px`,
            "--grow-height": `${growing.height / zoom}px`,
          } as CSSProperties} />
        ) : null}
        <div
          ref={bindShellRef}
          className="companion-chat-shell companion-chat-card console-area"
          style={deckPlace ? { inset: 0 } : cardStyle(shownCard, zoom)}
          onAnimationEnd={(event) => { if (event.target === event.currentTarget) endGrowth(); }}
          onTransitionEnd={(event) => { if (event.target === event.currentTarget && event.propertyName === "width") endEnlarge(); }}
          data-placed={(placed || closingChat || holdingQuick) || undefined}
          data-quick-closing={closingQuick ? "true" : undefined}
          data-widened={widened ? true : undefined}
          data-growing={growing ? true : undefined}
          data-enlarging={enlarging ? true : undefined}
          data-placing={(placing && ui.form === "chat") || undefined}
          data-gesture={resizing ? "resize" : dragging ? "move" : undefined}
          data-pointer-move={onMove ? "true" : undefined}
          inert={(closingChat || holdingQuick) || undefined}
          role="region"
          aria-label={locale === "ko" ? "플릿 콘솔" : "Fleet Console"}
          data-companion-chat-root="true"
          data-admiral-out={seat?.vacant ? "true" : undefined}
          data-open={cardShown ? "true" : "false"}
          data-form={shownForm}
          data-connection-id={activeServer?.id ?? ui.connectionId ?? ""}
          onPointerDown={handleShellPointerDown}
          onDoubleClick={(event) => {
            if (ui.form === "chat" && shell.window && startsChatMove(event)) shell.window.toggleMaximize();
          }}
          onClick={handleShellClick}
        >
          <WindowChatContext.Provider value={windowChat}>
            {children}
          </WindowChatContext.Provider>
          {deckPlace ? (
            <ConversationPresenceSurface.Provider value={decking ? "companion" : null}>
              <CompanionDeck
                key={deckPlace.server.id}
                store={deckPlace.server}
                place={deckPlace.place}
                open={decking}
                theme={theme}
                locale={locale}
                zoom={zoom}
                popupRoot={popupRootRef}
                standRef={standRef}
                onTalk={uiStore.send}
                onDeck={onDeck}
                onReady={onReady}
                onGone={() => {
                  setDeckPlace(null);
                  onDeck?.({ rects: [], moving: false, gone: true });
                }}
              />
            </ConversationPresenceSurface.Provider>
          ) : null}
          <div className="console-area-popup-root" ref={popupRootRef} />
          {ui.form === "chat" && !closingChat ? <CompanionChatControls language={locale} onClose={() => uiStore.send({ type: "close" })} onResize={handleResize} /> : null}
        </div>
        {deckPlace === null && hopPlace ? (
          <CompanionChatHop
            shellRef={shellRef}
            request={hopRequest}
            admiralFace={lastAdmiralFaceRef.current}
            standRef={standRef}
            acrossWindows
            onLeaving={() => onChatHop?.({ phase: "leaving", seq: hopPlace.seq })}
            onDrawn={() => onChatHop?.({ phase: "drawn", seq: hopPlace.seq })}
            onLanded={() => onChatHop?.({ phase: "landed", seq: hopPlace.seq })}
            onGone={() => {
              const goneSeq = hopPlace.seq;
              onChatHop?.({ phase: "gone", seq: goneSeq });
              // 오버레이 제독이 다시 그려질 한 프레임을 벌어 닫기 직후 빈 순간을 막는다.
              window.requestAnimationFrame(() => {
                if (uiStore.get().form !== "chat" && hopPlaceRef.current?.phase !== "open") setHeldChat(null);
              });
            }}
          />
        ) : null}
        {quick && placed && ui.waysPlacement && activeServer ? (
          <CompanionKeyboardWays
            placement={{ ...ui.waysPlacement, x: ui.waysPlacement.x / zoom, y: ui.waysPlacement.y / zoom }}
            locale={locale}
            onTalk={uiStore.send}
          />
        ) : null}
      </ObjectiveLinkOpenProvider>
    </OpenUIHttpsContext.Provider>
  );
}
