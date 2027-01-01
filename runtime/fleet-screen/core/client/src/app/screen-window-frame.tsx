import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ComponentProps, type CSSProperties, type ReactNode, type RefObject, type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { ADMIRAL_TALK_AWAY, type AdmiralTalk, type AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { CompanionChatLocale, CompanionChatTheme, CompanionDeckPlace, CompanionDeckShape, CompanionQuickSize } from "../../../../slots/index.js";
import { useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { AdmiralDeck } from "../../../../features/admiral/client/deck/admiral-deck.js";
import { closeCommandBoard, useCommandBoardOpen } from "../../../../features/flow/client/command-board-store.js";
import { useDeviceDisplaySettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { selectAdmiral } from "../../../../features/workbench/client/conversation/show-console-chat.js";
import { ObjectiveLinkOpenProvider } from "../../../../features/objectives/client/link-text.js";
import { OpenUIHttpsContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import { popupSurfaces } from "@fleet-console/ui/popup-layer";
import { useConsoleLocale } from "../i18n/index.js";
import { useChromeState } from "../hooks/use-store.js";
import { resetUnifiedViewer } from "../chrome/media-viewer/unified-media-viewer-store.js";
import { waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { useFleetLead, useFleetMachines } from "../runtime/fleet.js";
import { ConversationPresenceSurface, useScreenSlots, useSlotValue, useOptionalSlotValue } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { avatarSpotIn, CompanionChatSeats, readChatSeat, readReducedMotion } from "./companion-chat-seat.js";
import { CompanionKeyboardWays } from "./companion-keyboard-ways.js";
import { handleAdmiralChatEscape } from "./companion-chat-escape.js";
import { WindowChatContext } from "./window-chat-context.js";
import type { WindowState } from "./window-state.js";
import "./companion-chat.css";

function blurFocusedElement(container: HTMLElement | null): void {
  const doc = container?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const active = doc?.activeElement as HTMLElement | null | undefined;
  if (!active || typeof active.blur !== "function") return;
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
const OVERFLOWING = `.fc-unified-deck, .fc-composer-menu, ${BESIDE}`;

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
  portalHost?: HTMLElement | null,
): void {
  useEffect(() => {
    const shell = shellRef.current;
    if (!active || !shell || !onSize) return undefined;
    const quickWin = shell.ownerDocument.defaultView ?? window;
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
      const popupRoot = shell.querySelector<HTMLElement>(":scope > .console-area-popup-root");
      for (const element of popupSurfaces(popupRoot)) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        top = Math.max(top, card.top - box.top);
        bottom = Math.max(bottom, box.bottom - card.bottom);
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
        const raw = quickWin.getComputedStyle(el).transform;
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

      const toEdgesRect = (edges: string): CompanionBounds | null => {
        const [left, top, right, bottom] = edges.split(",").map(Number);
        return toDipRect(left!, top!, right!, bottom!);
      };
      for (const bubble of shell.querySelectorAll<HTMLElement>("[data-companion-quick-hit]:not([data-exiting])")) {
        // 펼치고 접는 동안에는 상자의 크기가 프레임마다 바뀐다. 말풍선이 알린 도착 자리를 한 번만 전한다.
        const rest = bubble.dataset.quickRest ? toEdgesRect(bubble.dataset.quickRest) : null;
        if (rest) {
          bubbles.push(rest);
          bubbleVisuals.push(rest);
          continue;
        }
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
      const expandSweep = stack?.dataset.quickSweep ? toEdgesRect(stack.dataset.quickSweep) : null;
      if (expandSweep) {
        hasTransientVisual = true;
        bubbleVisuals.push(expandSweep);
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
    const later = (): void => { frame ||= quickWin.requestAnimationFrame(measure); };
    // 두 번째 그리기에 왔으면 제자리에 선 카드가 화면에 올랐다.
    let drawing = placed ? quickWin.requestAnimationFrame(() => {
      drawing = quickWin.requestAnimationFrame(() => {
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
      attributeFilter: ["class", "style", "data-open", "data-exiting", "data-placement", "data-side", "data-quick-question-travel", "data-quick-sweep"],
    });
    const ResizeObserverCtor = quickWin.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    const sizes = typeof ResizeObserverCtor === "function" ? new ResizeObserverCtor(later) : null;
    sizes?.observe(shell);
    const bubbleStack = shell.querySelector<HTMLElement>("[data-testid='companion-quick-bubbles']");
    if (bubbleStack) sizes?.observe(bubbleStack);
    const popupRoot = shell.querySelector<HTMLElement>(":scope > .console-area-popup-root");
    if (popupRoot) sizes?.observe(popupRoot);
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
      quickWin.cancelAnimationFrame(frame);
      quickWin.cancelAnimationFrame(drawing);
    };
  }, [active, height, zoom, onSize, placed, portalHost, shellRef]);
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
function CompanionDeck({ store, place, open, theme, locale, zoom, popupRoot, onTalk, onDeck, onGone }: {
  readonly store: ServerStore;
  readonly place: CompanionDeckPlace;
  readonly open: boolean;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly zoom: number;
  readonly popupRoot: RefObject<HTMLElement | null>;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  readonly onDeck: ((shape: CompanionDeckShape) => void) | undefined;
  readonly onGone: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const rects = useCallback((): CompanionBounds[] => {
    const found = [
      ...rootRef.current?.querySelectorAll<HTMLElement>(`[data-admiral-deck-hit], ${OVERFLOWING}`) ?? [],
      ...popupSurfaces(popupRoot.current),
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
      const avatar = drawn ? root.querySelector(".admiral-deck-star .admiral-avatar") : null;
      const spot = avatar && avatarSpotIn(avatar, root);
      const star = spot && { x: Math.round(spot.x * zoom), y: Math.round(spot.y * zoom), size: Math.round(spot.size * zoom) };
      const shape = { rects: rects(), moving, ...(drawn ? { drawn: true as const } : {}), ...(star ? { star } : {}) };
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
    // 첨부를 크게 보는 뷰어와 메뉴는 갑판 밖의 팝업 뿌리에 선다.
    if (popupRoot.current) changes.observe(popupRoot.current, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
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
  }, [onDeck, open, place, popupRoot, rects, zoom]);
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
        onScreen={onScreen}
        onMove={onDeck && ((anchor, dragging) => onDeck({ rects: rects(), moving: true, ...(dragging ? { dragging: true } : {}), anchor: { ...place.anchor, x: Math.round(anchor.x * zoom), y: Math.round(anchor.y * zoom) } }))}
      />
    </div>
  );
}

/** 그림이 올랐다는 소식이 끝내 없을 때 창이 투명하게 남지 않게 하는 한도. */
const VEIL_PRESENTED_LIMIT_MS = 5_000;

/** 새로 고른 것이 없을 때의 대화. */
const PLAIN_TALK: AdmiralTalk = { ...ADMIRAL_TALK_AWAY, form: "chat" };

/** 콘솔과 가운데 칸이 함께 쓰는 대화가 마지막으로 따른 것. */
interface MainSelection {
  /** 콘솔 창이 고른 번호와, 세 칸이 들은 번호. 이미 따른 것을 다시 따르지 않는다. */
  readonly chat: number;
  readonly ask: number;
  /** 새로 고를 때마다 는다. 두 창을 오가는 것으로는 늘지 않는다. */
  readonly nonce: number;
  /** 콘솔 창이 새로 고른 대화라 그 창의 상태를 그대로 따른다. */
  readonly follows: boolean;
  readonly talk: AdmiralTalk;
}

/** 창 모양과 입력만 맡는다. 내부에는 페이지와 같은 서버·기능·라우터가 선다. */
export default function ScreenWindowFrame({ state, children }: { readonly state: WindowState; readonly children: ReactNode }) {
  const { host, store: uiStore } = state;
  const { getZoomFactor = actualSize, onQuickSize, onDeck, onChatSeat, onDrawn, onFlowOpenChange, onQuickTalk, quickPortalRoot } = host;
  const { shell } = useScreenSlots();
  const theme = useChromeState().activeTheme;
  const locale = useConsoleLocale() === "ko" ? "ko" : "en";
  const [quickRoot, setQuickRoot] = useState<HTMLElement | null>(null);
  const portalQuickHost = useOptionalSlotValue(quickPortalRoot ?? null, null);
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
  const open = ui.form !== "away";
  const { form, words, ways, openAsk, openPlan, openFlow, openComposer, notice, selectionNonce } = ui;
  const liveTalk = useMemo<AdmiralTalk>(
    () => ({ form, words, ways, openAsk, openPlan, openFlow, openComposer, notice, selectionNonce }),
    [form, words, ways, openAsk, openPlan, openFlow, openComposer, notice, selectionNonce],
  );
  const concurrentQuick = ui.form === "chat" && ui.quickTalk !== null && ui.quickTalk.form === "quick";
  const sendQuick = useCallback((event: AdmiralTalkEvent) => {
    if (uiStore.get().form === "chat" && onQuickTalk) onQuickTalk(event);
    else uiStore.send(event);
  }, [onQuickTalk, uiStore]);
  const admiralSnap = useAdmiralSettled();
  const lastAdmiralFaceRef = useRef<ComponentProps<typeof CompanionChatSeats>["admiralFace"]>({ state: "idle", activity: null, attentionTone: "warn" });
  if (admiralSnap.state) {
    lastAdmiralFaceRef.current = {
      state: admiralSnap.state.star.state,
      activity: admiralSnap.state.run.step ?? null,
      attentionTone: admiralSnap.state.run.phase === "error" || admiralSnap.state.star.reason === "admiral_turn_error" ? "coral" : "warn",
    };
  }
  const displaySettings = useDeviceDisplaySettingsStore();
  const lightMotion = displaySettings.state?.lightMotion === true;
  /** 이 창이 보는 함대의 대표. 제독과 갑판이 거기 산다. */
  const lead = useFleetLead();
  const machines = useFleetMachines();
  /** 콘솔 화면이 서는 면. 콘솔 창에서는 창을 채우고, 바탕화면에서는 투명한 채 세 칸만 보인다. */
  const consoleRef = useRef<HTMLDivElement | null>(null);
  const [consolePopupRoot, setConsolePopupRoot] = useState<HTMLDivElement | null>(null);
  /** 퀵 입력의 카드와 작전 입안의 갑판이 서는 면. 세 칸 위에 함께 뜰 수 있어 콘솔 화면과 따로 둔다. */
  const shellRef = useRef<HTMLDivElement | null>(null);
  const popupRootRef = useRef<HTMLDivElement | null>(null);
  const { desk } = ui;
  const onDesk = desk !== null;
  /** 퀵 입력과 갑판에서는 메뉴와 좌표가 그 카드를, 그 밖에는 콘솔 화면(또는 열린 가운데 칸)을 기준으로 선다. */
  const onCard = !desk?.center && (ui.form === "quick" || ui.form === "deck" || (!onDesk && ui.form === "away"));
  const popupOnCard = onCard || (concurrentQuick && portalQuickHost !== null);
  useLayoutEffect(() => bindConsoleAreaPopupRoot(popupOnCard ? popupRootRef.current : consolePopupRoot), [consolePopupRoot, popupOnCard, quickRoot]);
  // 퀵 입력의 폭으로 사이드바와 작전 패널을 배치하지 않도록, 첫 그림 전에 새 영역을 다시 잰다.
  useLayoutEffect(() => bindConsoleAreaElement(onCard ? shellRef.current : consoleRef.current), [onCard, ui.form]);
  const quick = ui.form === "quick" || concurrentQuick;
  const activeQuickLiveTalk = concurrentQuick ? ui.quickTalk! : liveTalk;
  /** 접히는 갑판은 다 내려갈 때까지 남는다. 그때의 자리를 쓴다. */
  const decking = ui.form === "deck";
  const [deckPlace, setDeckPlace] = useState<{ readonly server: ServerStore; readonly place: CompanionDeckPlace } | null>(null);
  if (decking && ui.deck && lead && deckPlace?.place !== ui.deck) setDeckPlace({ server: lead, place: ui.deck });
  else if (!decking && open && deckPlace) setDeckPlace(null);
  /** 닫히는 콘솔은 제독이 떠날 때까지 보던 화면 그대로 남는다. */
  // 창을 가진 쪽은 함대의 어느 머신이든 가리킬 수 있다. 그 머신이 든 함대를 보고 있으면 된다.
  const isTargetActive = lead !== null && (!ui.connectionId || machines.some(({ id }) => id === ui.connectionId));
  const [heldChat, setHeldChat] = useState<{ readonly server: ServerStore; readonly talk: AdmiralTalk } | null>(null);
  const closingChat = !open && ui.chatClosing && heldChat !== null;
  if (open && ui.form === "chat" && isTargetActive && lead) {
    if (!heldChat || heldChat.server !== lead || heldChat.talk !== liveTalk) {
      setHeldChat({ server: lead, talk: liveTalk });
    }
  } else if (heldChat && !open && !ui.chatClosing) {
    setHeldChat(null);
  }
  /** 닫히거나 제독 곁의 말로 이어지는 퀵 입력은 전환이 끝날 때까지 제자리에 남는다. */
  const [heldQuick, setHeldQuick] = useState<{
    readonly server: ServerStore;
    readonly talk: AdmiralTalk;
    readonly card: CompanionBounds;
    readonly side: "left" | "right" | "center";
  } | null>(null);
  const closingQuick = !quick && ui.quickClosing && heldQuick !== null;
  const foldingQuick = !quick && ui.folding && heldQuick !== null;
  if (quick && isTargetActive && lead) {
    if (
      !heldQuick
      || heldQuick.server !== lead
      || heldQuick.talk !== activeQuickLiveTalk
      || heldQuick.card !== ui.card
      || heldQuick.side !== ui.quickSide
    ) {
      setHeldQuick({ server: lead, talk: activeQuickLiveTalk, card: ui.card, side: ui.quickSide });
    }
  } else if (heldQuick && !quick && !ui.quickClosing && !ui.folding) {
    setHeldQuick(null);
  }
  // 콘솔도 세 칸도 모두 물러나면 제독으로 돌아간다. 먼저 걷으면 흐려지는 동안 다른 화면이 비친다. 세 칸이 남아 있으면 가운데 칸이 스스로 걷는다.
  const consoleGone = ui.form !== "chat" && !closingChat && !onDesk;
  useLayoutEffect(() => {
    if (!consoleGone) return;
    selectAdmiral();
    closeCommandBoard();
  }, [consoleGone, lead]);
  const flowOpen = useCommandBoardOpen() && ui.form === "chat";
  useEffect(() => { onFlowOpenChange?.(flowOpen); }, [flowOpen, onFlowOpenChange]);
  const [quickHeight, setQuickHeight] = useState(0);
  if (!quick && quickHeight !== 0) setQuickHeight(0);
  // 카드와 단축키 메뉴의 자리는 창 기준(DIP), 화면에서 잰 높이와 넘침은 CSS px다.
  const zoom = useSyncExternalStore(subscribeWindowSize, getZoomFactor);
  // 사령관의 퀵 입력은 그 사령관의 머신과 말한다.
  const readQuickServer = () => ui.commodoreId ? serverOfCommodore(ui.commodoreId) ?? lead : lead;
  const quickServer = useSyncExternalStore(subscribeCommodoreList, readQuickServer, readQuickServer);
  const status = useOptionalSlotValue(quickServer?.connection.status ?? null, "closed");
  const unavailable = !isTargetActive || status === "closed" || status === "incompatible" || status === "unauthorized";
  // 연결 안내에는 높이를 재는 입력창이 없다. 기본 카드로도 그리기 완료를 알려 지난 대화가 드러나지 않게 한다.
  const heightDip = quick && unavailable && !quickHeight ? ui.card.height : Math.ceil(quickHeight * zoom);
  const portalingQuick = ui.form === "chat" && portalQuickHost !== null;
  const quickWin = shellRef.current?.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  const maxCardDip = quickWin && quickWin.innerHeight > 48 ? Math.floor(quickWin.innerHeight * zoom) - 24 : heightDip;
  const heightMatched = ui.card.height === heightDip || (heightDip >= maxCardDip && ui.card.height >= maxCardDip - 2);
  useQuickOverflow(shellRef, quick && heightDip > 0, heightDip, zoom, ui.measured && heightMatched, onQuickSize, portalingQuick ? portalQuickHost : null);
  const placed = (open || quick) && (!quick || (heightDip > 0 && ui.measured));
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
  const bindShellRef = useCallback((node: HTMLDivElement | null) => {
    shellRef.current = node;
    setQuickRoot(node);
  }, []);

  useEffect(() => {
    if (open) return;
    // 펼쳐 둔 칸을 눌러 퀵 입력이 접힐 때는 거기서 연 결과를 남긴다.
    if (!onDesk) {
      resetUnifiedViewer();
      blurFocusedElement(consoleRef.current);
    }
    blurFocusedElement(shellRef.current);
  }, [open, onDesk]);
  useEffect(() => {
    if (!quick) blurFocusedElement(shellRef.current);
  }, [quick]);
  // 세 칸이 모두 물러나면 거기서 연 결과도 걷는다. 보던 그대로 콘솔을 연 것이면 거기서 이어 본다.
  useEffect(() => onDesk ? () => { if (!uiStore.get().carried) resetUnifiedViewer(); } : undefined, [onDesk, uiStore]);

  useEffect(() => {
    if (!open && !quick) return undefined;
    const attach = (targetWin: Window, targetDoc: Document, isQuickPortal: boolean): (() => void) => {
      const onKeyDown = (event: KeyboardEvent): void => {
        // 보통 콘솔 창(전체 화면 포함)에서는 Esc로 창을 닫지 않는다. 퀵 입력·갑판과 창 안의 팝업·모달·플로우 Esc만 유지한다.
        if (!isQuickPortal && uiStore.get().form === "chat") return;
        if (targetDoc.querySelector('[aria-modal="true"]:not([hidden])')) return;
        // 두 갈래만 접히고 입력창은 남을 수 있다. 초점은 정말 닫힌 뒤에 거둔다.
        handleAdmiralChatEscape(event, shellRef.current, popupRootRef.current, () => sendQuick({ type: "close" }));
      };
      targetWin.addEventListener("keydown", onKeyDown);
      return () => targetWin.removeEventListener("keydown", onKeyDown);
    };
    const cleanups = [attach(window, document, false)];
    const quickDoc = portalQuickHost?.ownerDocument;
    const quickWin = quickDoc?.defaultView;
    if (quickDoc && quickWin && quickWin !== window) {
      cleanups.push(attach(quickWin, quickDoc, true));
    }
    return () => { for (const stop of cleanups) stop(); };
  }, [open, portalQuickHost, quick, sendQuick, uiStore]);

  useEffect(() => {
    // 창이 뜨기 전에 초점을 받은 입력칸은 입력기에 이어지지 않아 첫 글자의 조합이 시작되지 않는다. 창이 초점을 가진 뒤에 다시 준다.
    const bindImeFocus = (targetWin: Window, targetDoc: Document): (() => void) => {
      let composingEl: EventTarget | null = null;
      const onCompositionStart = (event: CompositionEvent): void => { composingEl = event.target; };
      const onCompositionEnd = (event: CompositionEvent): void => { if (composingEl === event.target) composingEl = null; };
      const onFocusOut = (event: FocusEvent): void => { if (composingEl === event.target) composingEl = null; };
      const onWindowFocus = (): void => {
        const input = targetDoc.activeElement as HTMLElement | null;
        if (!input || !input.isContentEditable) return;
        // 조합 중에 선택 범위를 거두고 초점을 뺐다 다시 주면 조합이 끊기고 커서가 맨 앞으로 튄다.
        if (composingEl === input) return;
        // 창보다 먼저 놓인 커서는 맨 앞에 있다. 입력칸이 떠나며 그 자리를 기억하지 않게 거둔다.
        targetWin.getSelection()?.removeAllRanges();
        input.blur();
        input.focus({ preventScroll: true });
      };
      targetDoc.addEventListener("compositionstart", onCompositionStart, true);
      targetDoc.addEventListener("compositionend", onCompositionEnd, true);
      targetDoc.addEventListener("focusout", onFocusOut, true);
      targetWin.addEventListener("focus", onWindowFocus);
      return () => {
        targetDoc.removeEventListener("compositionstart", onCompositionStart, true);
        targetDoc.removeEventListener("compositionend", onCompositionEnd, true);
        targetDoc.removeEventListener("focusout", onFocusOut, true);
        targetWin.removeEventListener("focus", onWindowFocus);
      };
    };
    const cleanups = [bindImeFocus(window, document)];
    const quickDoc = portalQuickHost?.ownerDocument;
    const quickWin = quickDoc?.defaultView;
    if (quickDoc && quickWin && quickWin !== window) {
      cleanups.push(bindImeFocus(quickWin, quickDoc));
    }
    return () => { for (const stop of cleanups) stop(); };
  }, [portalQuickHost]);

  const { returned } = ui;
  const seenReturn = useRef(returned);
  useEffect(() => {
    if (seenReturn.current === returned) return;
    seenReturn.current = returned;
    focusVisibleComposer(consoleRef.current);
  }, [returned]);

  const { seat } = ui;
  const seatSeen = useRef(`${seat?.seq ?? 0}:false`);
  useLayoutEffect(() => {
    if (!seat || !onChatSeat) return undefined;
    const { seq } = seat;
    if (!seat.ask) {
      const state = `${seq}:${seat.vacant === true}`;
      if (seatSeen.current === state) return undefined;
      seatSeen.current = state;
      return waitPresentedThen(document.body, () => onChatSeat({ seq, shown: true }));
    }
    const calm = readReducedMotion(lightMotion);
    let told = "";
    let frame = 0;
    const look = (): void => {
      const shell = consoleRef.current;
      const at = shell && !calm ? readChatSeat(shell) : null;
      const spot = at && { x: Math.round(at.x * zoom), y: Math.round(at.y * zoom), size: Math.round(at.size * zoom) };
      const key = JSON.stringify(spot);
      // 여는 창은 앉을 자리가 생길 때까지 기다린다. 나갈 제독이 없으면 바로 알린다.
      if (key !== told && (spot || calm || !seat.vacant)) onChatSeat({ seq, spot });
      told = key;
      // 돌아오는 동안 카드를 옮기거나 플로우를 여닫으면 새 자리를 다시 알린다.
      frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [lightMotion, onChatSeat, seat, zoom]);

  useEffect(() => {
    if (!open && !quick) return undefined;
    // 카드 둘레의 그림자는 이 창에 있지만 사람에게는 바깥이다.
    const onMainPointerDown = (event: PointerEvent): void => {
      const { target } = event;
      if (uiStore.get().form === "deck") {
        // 갑판 둘레의 투명한 자리는 바깥이다.
        if (target instanceof Element && !target.closest(".admiral-deck, .console-area-popup-root > *, .commodore-create-modal, [role='dialog']")) uiStore.send({ type: "outside" });
        return;
      }
      // 펼쳐 둔 칸을 눌러도 퀵 입력만 접힌다.
      if (uiStore.get().form === "quick" && target instanceof Element && (consoleRef.current?.contains(target) || target !== shellRef.current && target.contains(shellRef.current))) uiStore.send({ type: "outside" });
    };
    window.addEventListener("pointerdown", onMainPointerDown);
    const quickWin = portalQuickHost?.ownerDocument?.defaultView;
    let stopQuick: (() => void) | undefined;
    if (quickWin && quickWin !== window) {
      const onQuickPointerDown = (event: PointerEvent): void => {
        const target = event.target as Node | null;
        if (!target || !shellRef.current) return;
        if (target !== shellRef.current && target.contains(shellRef.current)) sendQuick({ type: "outside" });
      };
      quickWin.addEventListener("pointerdown", onQuickPointerDown);
      stopQuick = () => quickWin.removeEventListener("pointerdown", onQuickPointerDown);
    }
    return () => {
      window.removeEventListener("pointerdown", onMainPointerDown);
      stopQuick?.();
    };
  }, [open, portalQuickHost, quick, sendQuick, uiStore]);

  const handleShellClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== "function") return;
    const anchor = target.closest("a[href]");
    if (!anchor || anchor.tagName !== "A") return;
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


  // 창에 닫기 전의 그림이 남아 있다. 프레임 수만 세면 화면이 밀릴 때 그 그림이 먼저 드러난다.
  const { veil } = ui;
  useEffect(() => {
    if (veil === null || (!open && !onDesk) || !onDrawn) return undefined;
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
  }, [onDesk, onDrawn, open, veil]);

  const holdingQuick = closingQuick || foldingQuick;
  const shownCard = holdingQuick && heldQuick ? heldQuick.card : ui.card;
  const cardForm = deckPlace ? "deck" : "quick";
  const cardShown = deckPlace !== null || (open && ui.form !== "chat") || concurrentQuick || holdingQuick;
  const consoleForm = ui.form === "chat" || closingChat ? "chat" : onDesk ? "desk" : "away";

  // 새로 고른 것이 있을 때만 대화가 바뀐다. 가운데에 보던 것을 콘솔로 옮기거나 되돌려 놓아도 같은 대화가 이어진다.
  const [selection, setSelection] = useState<MainSelection>({ chat: 0, ask: 0, nonce: 0, follows: false, talk: PLAIN_TALK });
  const ask = desk?.ask;
  if (ui.form === "chat" && isTargetActive && selection.chat !== selectionNonce) {
    setSelection(ui.carried
      ? { ...selection, chat: selectionNonce, follows: false }
      : { ...selection, chat: selectionNonce, nonce: selection.nonce + 1, follows: true, talk: PLAIN_TALK });
  } else if (ask && ask.to !== "work" && selection.ask !== ask.seq) {
    setSelection({
      ...selection, ask: ask.seq, nonce: selection.nonce + 1, follows: false,
      talk: {
        ...PLAIN_TALK, notice: ask.notice ?? null, openAsk: ask.ask === true, openFlow: ask.to === "flow",
        openComposer: ask.to === "talk" && ask.person.commodoreId === undefined && !ask.notice && ask.ask !== true && ask.latest !== true,
      },
    });
  }
  const chatTalk = closingChat ? heldChat?.talk ?? null : ui.form === "chat" && isTargetActive ? liveTalk : null;
  const { nonce: mainNonce, talk: kept, follows } = selection;
  const main = useMemo<AdmiralTalk | null>(() => chatTalk === null && !onDesk ? null
    : { ...(follows && chatTalk ? chatTalk : kept), selectionNonce: mainNonce }, [chatTalk, follows, kept, mainNonce, onDesk]);
  const quickTalk = holdingQuick ? heldQuick?.talk ?? null : quick && isTargetActive ? activeQuickLiveTalk : null;
  const chatSide = heldQuick?.side ?? ui.quickSide;
  const { flowRequest, commodoreId, openSidePanel } = ui;
  // 크기를 조절하거나 글이 흘러나오는 동안 같은 값이어야 대화 전체를 다시 그리지 않는다.
  const windowChat = useMemo(() => ({
    host, main, quick: quickTalk, onQuickTalk: sendQuick, commodoreId, flowRequest, quickSide: chatSide,
    quickClosing: holdingQuick, quickRoot, onQuickHeight: setQuickHeight,
    desk, popupRoot: consolePopupRoot, veiled: veil !== null, deck: decking, openSidePanel,
  }), [host, main, quickTalk, sendQuick, commodoreId, flowRequest, chatSide, holdingQuick, quickRoot, desk, consolePopupRoot, veil, decking, openSidePanel]);

  const quickShellNode = (
    <>
      <div
        ref={bindShellRef}
        className="companion-chat-shell companion-chat-card console-area"
        style={deckPlace ? { inset: 0 } : cardStyle(shownCard, zoom)}
        data-placed={(((open && ui.form !== "chat") || concurrentQuick) && placed || holdingQuick) || undefined}
        data-quick-closing={closingQuick ? "true" : undefined}
        inert={holdingQuick || undefined}
        role="region"
        aria-label={cardForm === "deck" ? (locale === "ko" ? "작전 입안" : "Operation plan") : (locale === "ko" ? "퀵 입력" : "Quick input")}
        data-companion-chat-root={cardShown ? "true" : undefined}
        data-open={cardShown ? "true" : "false"}
        data-form={cardShown ? cardForm : "away"}
        data-connection-id={lead?.id ?? ui.connectionId ?? ""}
        onClick={handleShellClick}
      >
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
              onTalk={uiStore.send}
              onDeck={onDeck}
              onGone={() => {
                setDeckPlace(null);
                onDeck?.({ rects: [], moving: false, gone: true });
              }}
            />
          </ConversationPresenceSurface.Provider>
        ) : null}
        <div className="console-area-popup-root" ref={popupRootRef} />
      </div>
      {quick && !commodoreId && placed && ui.waysPlacement && lead ? (
        <CompanionKeyboardWays
          placement={{ ...ui.waysPlacement, x: ui.waysPlacement.x / zoom, y: ui.waysPlacement.y / zoom }}
          locale={locale}
          onTalk={sendQuick}
        />
      ) : null}
    </>
  );

  return (
    <OpenUIHttpsContext.Provider value={handleOpenUIHttps}>
      <ObjectiveLinkOpenProvider value={handleOpenUIHttps}>
        <div
          ref={consoleRef}
          className="companion-chat-shell companion-chat-card console-area"
          style={{ inset: 0 }}
          data-placed={consoleForm !== "away" || undefined}
          data-placing={(placing && ui.form === "chat") || undefined}
          data-admiral-arriving={(open && ui.form === "chat" && seat?.vacant && seat.ask) || undefined}
          data-chat-closing={closingChat || undefined}
          inert={closingChat || undefined}
          role="region"
          aria-label={locale === "ko" ? "플릿 콘솔" : "Fleet Console"}
          data-companion-chat-root={consoleForm !== "away" ? "true" : undefined}
          data-admiral-out={seat?.vacant ? "true" : undefined}
          data-open={consoleForm !== "away" ? "true" : "false"}
          data-form={consoleForm}
          data-connection-id={lead?.id ?? ui.connectionId ?? ""}
          onClick={handleShellClick}
        >
          <WindowChatContext.Provider value={windowChat}>
            {children}
          </WindowChatContext.Provider>
          <div className="console-area-popup-root" ref={setConsolePopupRoot} />
        </div>
        {portalingQuick ? createPortal(quickShellNode, portalQuickHost) : quickShellNode}
        {consoleForm === "chat" ? <CompanionChatSeats shellRef={consoleRef} admiralFace={lastAdmiralFaceRef.current} /> : null}
      </ObjectiveLinkOpenProvider>
    </OpenUIHttpsContext.Provider>
  );
}
