/**
 * 채팅을 여닫을 때 떠 있던 제독과 채팅창 상단(또는 첫 화면 가운데) 아바타 사이를 잇는 공용 이동 층.
 * 콘솔(`ConsoleAdmiralLayer`)과 바탕화면 컴패니언(`mountCompanionChat`)이 같은 궤적과 규칙으로 쓴다.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createAvatarHop, type AvatarHopHandle, type AvatarHopResult, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";
import type { CompanionPlacementAnchor } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { AdmiralAvatar, type AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import { DRAWN_DELAY_FRAMES, isAvatarPainted, waitAnimationFrames, waitPaintedThen, waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import "./companion-chat-hop.css";

export type ChatAvatarHopPhase = "idle" | "open" | "close";
export type ChatAvatarHopTargetKind = "header" | "welcome" | "back" | "corner";

export interface ChatAvatarHopRequest {
  readonly phase: ChatAvatarHopPhase;
  /** 여닫기 시도마다 바뀌는 번호. 빠르게 되돌리면 같은 왕복 안에서 방향만 바꾼다. */
  readonly seq: number;
  /** 떠 있던 제독의 자리(`area` 좌표, CSS px). */
  readonly anchor: CompanionPlacementAnchor | null;
  /** 갑판 등 다른 자리에서 바로 이어 뛸 때의 출발 자리. */
  readonly from?: AvatarHopSpot | null | undefined;
  readonly reducedMotion?: boolean | undefined;
}

/** 채팅 열기 비행이 기다리거나 날아가는 동안 첫 화면→상단 상승(`useRiseFromWelcome`)과 겹치지 않게 막는 표시. */
let activeOpenHopCount = 0;

function trackOpenHop(active: boolean): () => void {
  if (!active) return () => undefined;
  activeOpenHopCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeOpenHopCount = Math.max(0, activeOpenHopCount - 1);
  };
}

/**
 * 첫 화면이 걷히며 상단 아바타가 설 때 호출한다.
 * 채팅 열기 이동이 아직 진행 중이면 `true`를 돌려주고, 이동 컨트롤러가 상단 아바타로 바로 방향을 튼다.
 */
export function claimChatOpenHopForWelcome(): boolean {
  return activeOpenHopCount > 0;
}

/** 떠 있던 제독 3D 아바타의 발 중앙 좌표와 캔버스 크기.
 * `AdmiralAvatar` 캔버스는 아래 여백이 있어, `anchor.y`(몸 중심)에서 `size * 0.26`만큼 더 내려야 실제 몸이 겹친다. */
export function floatingAdmiralHopSpot(anchor: CompanionPlacementAnchor): AvatarHopSpot {
  const actorSize = anchor.actorSize ?? 45;
  const size = Math.round(actorSize * 1.63);
  return { x: anchor.x, y: anchor.y + actorSize * 0.42 + size * 0.26, size };
}

/**
 * 선 자세로 돌아온 제독과 겹쳐 설 자리. 두 그림의 원근이 달라 `floatingAdmiralHopSpot`은 몸이 5%쯤 작고 조금 아래에 선다.
 * 배율과 높이는 두 그림을 겹쳐 가장 잘 맞는 값을 잰 것이다.
 */
export function standingAdmiralHopSpot(anchor: CompanionPlacementAnchor): AvatarHopSpot {
  const actorSize = anchor.actorSize ?? 45;
  return { x: anchor.x, y: anchor.y + actorSize * 0.8, size: Math.round(actorSize * 1.707) };
}

function readReducedMotion(override: boolean | undefined): boolean {
  if (override === true) return true;
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "on") return true;
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 요소의 화면 사각형을 비행 층 기준 발 중앙·크기로 바꾼다. */
export function avatarSpotIn(element: Element, layer: HTMLElement): AvatarHopSpot | null {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const layerRect = layer.getBoundingClientRect();
  const scale = layerRect.width > 0 && layer.offsetWidth > 0 ? layerRect.width / layer.offsetWidth : 1;
  return {
    x: (rect.left + rect.width / 2 - layerRect.left) / scale,
    y: (rect.bottom - layerRect.top) / scale,
    size: rect.width / scale,
  };
}

/** 떠나온 자리가 먼저 사라질 때 그 자리에 세워 두는 제독의 모습. */
export interface ChatHopStand {
  readonly picture: HTMLElement;
  /** 창 안의 자리(CSS px). */
  readonly spot: AvatarHopSpot;
}

interface ResolvedSpot {
  readonly kind: ChatAvatarHopTargetKind;
  readonly element: Element;
  readonly spot: AvatarHopSpot;
}

/** 제독이 창 안에 서는 두 자리. `chat`은 상단이나 첫 화면, `corner`는 플로우의 왼쪽 아래다. */
export type ChatSeat = "chat" | "corner";

/** 대화에서 제독이 선 자리. 사령관·단체방이면 왼쪽 작은 제독, 아니면 상단, 빈 첫 화면이면 가운데다. */
export function findChatAdmiral(shell: HTMLElement): { readonly kind: ChatAvatarHopTargetKind; readonly element: HTMLElement } | null {
  const seats: readonly [ChatAvatarHopTargetKind, string][] = [
    ["back", ".companion-partner-side.is-back .admiral-avatar"],
    ["header", '[data-testid="admiral-header-avatar"]'],
    ["welcome", ".admiral-welcome-avatar-float .admiral-avatar"],
  ];
  for (const [kind, selector] of seats) {
    const element = shell.querySelector<HTMLElement>(selector);
    if (element && element.getBoundingClientRect().width > 0) return { kind, element };
  }
  return null;
}

function findSeat(shell: HTMLElement | null, layer: HTMLElement, seat: ChatSeat): ResolvedSpot | null {
  if (!shell) return null;
  const corner = shell.querySelector<HTMLElement>(".companion-flow-admiral > .admiral-avatar");
  const hit = seat === "corner" ? corner && { kind: "corner" as const, element: corner } : findChatAdmiral(shell);
  const spot = hit && avatarSpotIn(hit.element, layer);
  return hit && spot ? { ...hit, spot } : null;
}

/** 지금 제독이 보이는(또는 보일) 자리. 창을 여닫는 이동의 도착과 출발이다. */
function findShownSeat(shell: HTMLElement | null, layer: HTMLElement): ResolvedSpot | null {
  const corner = shell?.dataset.flowSeat ? shell.dataset.flowSeat === "corner" : shell?.dataset.chatScene === "flow";
  return (corner ? findSeat(shell, layer, "corner") : null) ?? findSeat(shell, layer, "chat");
}

/** 플로우를 여닫을 때 창 안에서 자리를 옮기는 이동. 언제 어디로 갈지는 거두고 펼치는 시간축이 정한다. */
export interface ChatSeatFlight {
  readonly to: ChatSeat;
  readonly durationMs: number;
  /** 비행 아바타가 그 자리에 겹쳐 그려졌다. 이제 앉아 있던 제독을 숨긴다. */
  readonly onLeft: () => void;
  /** 도착했다. 앉은 제독을 보인 뒤 `release`를 부르면 비행 아바타를 내린다. */
  readonly onLanded: (release: () => void) => void;
}

const seatPilots = new WeakMap<HTMLElement, (flight: ChatSeatFlight) => boolean>();

/** 창 안에서 제독을 옮긴다. 날 수 없으면 `false`이고, 부른 쪽이 자리만 바꾼다. */
export function flyChatSeat(shell: HTMLElement, flight: ChatSeatFlight): boolean {
  return seatPilots.get(shell)?.(flight) ?? false;
}

const TARGET_WAIT_MS = 900;
const PAINT_WAIT_MS = 180;
/** 내려앉을 자리의 첫 장이 늦어도 그려질 때까지 비행 아바타가 제독이다. 끝내 못 그리는 때만 이 한도에 걷는다. */
const SEAT_PAINT_WAIT_MS = 5_000;
/** 숨어 있던 캔버스는 드러낸 뒤에도 몇 장 늦게 화면에 오른다. 그동안 비행 아바타가 같은 자리에 겹쳐 서 있는다. */
const LANDED_HOLD_MS = 150;
/** 대형 창 합성이 한 장 멈칫해도 비행 궤적이 건너뛰지 않도록 프레임당 최대 진행 시각을 제한한다. */
const CHAT_HOP_MAX_STEP_MS = 34;
const MAX_ACTOR_CANVAS_PX = 112;

function setShellHopState(
  shell: HTMLElement | null,
  state: {
    readonly target: ChatAvatarHopTargetKind | null;
    readonly opening: boolean;
    readonly closing: boolean;
  },
): void {
  if (!shell) return;
  delete shell.dataset.hopLeaving;
  if (state.target) shell.dataset.avatarHopTarget = state.target;
  else delete shell.dataset.avatarHopTarget;
  if (state.opening) shell.dataset.hopOpening = "true";
  else {
    delete shell.dataset.hopOpening;
    delete shell.dataset.hopFlying;
  }
  if (state.closing) shell.dataset.hopClosing = "true";
  else delete shell.dataset.hopClosing;
}

export interface CompanionChatHopProps {
  readonly shellRef: RefObject<HTMLElement | null>;
  readonly request: ChatAvatarHopRequest;
  readonly admiralFace: AdmiralAvatarProps;
  /** 열기 비행이 그려질 때까지 세워 둘 모습. 있으면 거기서 뜬다. */
  readonly standRef?: RefObject<ChatHopStand | null> | undefined;
  /** 떠 있던 제독의 자리에 비행 아바타를 세우는 법. 기본은 `floatingAdmiralHopSpot`이다. */
  readonly homeSpot?: ((anchor: CompanionPlacementAnchor) => AvatarHopSpot) | undefined;
  /** 떠 있던 제독이 다른 창에 있다. 두 창은 따로 화면에 오르므로 이 창의 그림이 오른 것을 확인하고 넘겨준다. */
  readonly acrossWindows?: boolean | undefined;
  /**
   * 열기 비행을 시작할 때 부른다. 약속을 돌려주면 떠 있던 제독이 선 자세로 돌아올 때까지 비행 아바타를 보이지 않는다.
   * 겹쳐 선 둘이 다른 몸짓을 하면 제독이 둘로 보인다. 비행 아바타를 그리는 일은 그동안에도 이어진다.
   */
  readonly onLeaving?: (() => void | Promise<unknown>) | undefined;
  /**
   * 비행 아바타의 캔버스가 처음 그려진 뒤(한 프레임 더 지나 화면에 오른 뒤) 부른다.
   * 약속을 돌려주면 떠 있던 제독이 내려갈 때까지 제자리에서 기다렸다가 떠난다.
   */
  readonly onDrawn?: (() => void | Promise<unknown>) | undefined;
  /** 열기 이동이 도착해 실제 아바타가 드러났다. */
  readonly onLanded?: (() => void) | undefined;
  /** 닫기 이동이 원래 자리까지 끝났다. */
  readonly onGone?: (() => void) | undefined;
}

export function CompanionChatHop({
  shellRef,
  request,
  admiralFace,
  standRef,
  homeSpot: spotOf = floatingAdmiralHopSpot,
  acrossWindows = false,
  onLeaving,
  onDrawn,
  onLanded,
  onGone,
}: CompanionChatHopProps) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const actorRef = useRef<HTMLDivElement | null>(null);
  const hopRef = useRef<AvatarHopHandle | null>(null);
  const baseSpotRef = useRef<AvatarHopSpot>({ x: 0, y: 0, size: MAX_ACTOR_CANVAS_PX });
  const calmNow = readReducedMotion(request.reducedMotion);
  const mounted = !calmNow && request.phase !== "idle" && request.anchor !== null;
  const [visible, setVisible] = useState(mounted);
  if (mounted && !visible) setVisible(true);
  else if (calmNow && visible) setVisible(false);
  const layerVisible = !calmNow && visible;

  const callbacksRef = useRef({ onLeaving, onDrawn, onLanded, onGone });
  callbacksRef.current = { onLeaving, onDrawn, onLanded, onGone };
  const anchorRef = useRef(request.anchor);
  anchorRef.current = request.anchor;

  const lastTargetRef = useRef<ChatAvatarHopTargetKind | null>(null);
  const lastSeqRef = useRef(-1);
  const lastPhaseRef = useRef<ChatAvatarHopPhase>("idle");
  const releaseOpenFlagRef = useRef<(() => void) | null>(null);
  const drawnSentForSeqRef = useRef(-1);
  const waitTimerRef = useRef(0);
  const cancelPaintRef = useRef<(() => void) | null>(null);
  const cancelFramesRef = useRef<(() => void) | null>(null);
  const visibilityOffRef = useRef<(() => void) | null>(null);
  /** 창 안에서 자리를 옮기는 중. `flying`이 되기 전에는 비행 아바타가 출발 자리에 겹쳐 그려지기를 기다린다. */
  const insideRef = useRef<{ readonly flight: ChatSeatFlight; flying: boolean } | null>(null);

  const clearTimers = (): void => {
    if (waitTimerRef.current) window.clearTimeout(waitTimerRef.current);
    waitTimerRef.current = 0;
    cancelPaintRef.current?.();
    cancelPaintRef.current = null;
    cancelFramesRef.current?.();
    cancelFramesRef.current = null;
    visibilityOffRef.current?.();
    visibilityOffRef.current = null;
  };

  const setWaitingPaint = (waiting: boolean): void => {
    const actor = actorRef.current;
    if (!actor) return;
    if (waiting) actor.dataset.waitingPaint = "true";
    else delete actor.dataset.waitingPaint;
  };

  const releaseOpenFlag = (): void => {
    releaseOpenFlagRef.current?.();
    releaseOpenFlagRef.current = null;
  };

  const dropStand = (): void => {
    if (!standRef?.current) return;
    standRef.current.picture.remove();
    standRef.current = null;
  };

  const hideHop = (clearShell = true): void => {
    clearTimers();
    dropStand();
    releaseOpenFlag();
    setWaitingPaint(false);
    lastTargetRef.current = null;
    if (clearShell) setShellHopState(shellRef.current, { target: null, opening: false, closing: false });
    setVisible(false);
  };

  const placeActorBase = (spot: AvatarHopSpot): void => {
    const actor = actorRef.current;
    if (!actor) return;
    baseSpotRef.current = spot;
    actor.style.width = `${spot.size}px`;
    actor.style.height = `${spot.size}px`;
    actor.style.left = `${spot.x - spot.size / 2}px`;
    actor.style.top = `${spot.y - spot.size}px`;
  };

  /** `timeoutMs`가 없으면 그려질 때까지 기다린다. */
  const whenPainted = (container: () => Element | null, done: () => void, timeoutMs?: number): void => {
    cancelPaintRef.current?.();
    cancelPaintRef.current = waitPaintedThen(container, done, { timeoutMs });
  };

  const afterFrames = (frames: number, done: () => void): void => {
    cancelFramesRef.current?.();
    cancelFramesRef.current = waitAnimationFrames(frames, done);
  };

  /** 비행 아바타의 지금 모습이 화면에 오른 뒤에 잇는다. */
  const afterShown = (done: () => void): void => {
    const actor = actorRef.current;
    if (!acrossWindows || !actor) {
      afterFrames(DRAWN_DELAY_FRAMES, done);
      return;
    }
    cancelFramesRef.current?.();
    cancelFramesRef.current = waitPresentedThen(actor, done);
  };

  const showLayer = (shown: boolean): void => {
    const layer = layerRef.current;
    if (!layer) return;
    // 앉은 제독을 숨기는 것과 같은 장에 보여야 하므로 다음 그리기를 기다리지 않고 바로 적는다.
    layer.style.visibility = shown ? "visible" : "hidden";
    if (shown) delete layer.dataset.avatarOccluded;
    else layer.dataset.avatarOccluded = "true";
    setVisible(shown);
  };

  const openRetargetRef = useRef<(() => void) | null>(null);
  const flyInside = (flight: ChatSeatFlight): boolean => {
    const layer = layerRef.current;
    const actor = actorRef.current;
    const shell = shellRef.current;
    if (!layer || !actor || !shell || document.hidden || readReducedMotion(undefined)) return false;
    if (lastPhaseRef.current !== "idle" && !insideRef.current) {
      // 창이 열리는 중에 플로우를 여닫았다. 열기 이동이 지금 자리에서 새 자리로 방향을 튼다.
      if (lastPhaseRef.current === "open" && hopRef.current?.isActive()) openRetargetRef.current?.();
      return false;
    }
    const before = insideRef.current;
    clearTimers();
    if (before && !before.flying && before.flight.to !== flight.to) {
      // 아직 뜨지 않았다. 앉아 있던 자리에 그대로 둔다.
      insideRef.current = null;
      setWaitingPaint(false);
      hopRef.current?.cancel();
      showLayer(false);
      flight.onLanded(() => undefined);
      return true;
    }
    const own = { flight, flying: before?.flying ?? false };
    const release = (): void => {
      if (insideRef.current !== own) return;
      afterFrames(DRAWN_DELAY_FRAMES, () => {
        if (insideRef.current !== own) return;
        insideRef.current = null;
        hopRef.current?.cancel();
        showLayer(false);
      });
    };
    const go = (): void => {
      hopRef.current?.start({
        to: () => findSeat(shellRef.current, layer, flight.to)?.spot ?? null,
        durationMs: flight.durationMs,
        rest: "hold",
        reducedMotion: false,
        onDone: (result) => {
          if (result.outcome !== "arrived" || insideRef.current !== own) return;
          whenPainted(
            () => findSeat(shellRef.current, layer, flight.to)?.element ?? null,
            () => { if (insideRef.current === own) flight.onLanded(release); },
            SEAT_PAINT_WAIT_MS,
          );
        },
      });
    };
    if (own.flying) {
      insideRef.current = own;
      flight.onLeft();
      go();
      return true;
    }
    const source = findSeat(shell, layer, flight.to === "corner" ? "chat" : "corner");
    if (!source) return false;
    insideRef.current = own;
    placeActorBase({ x: source.spot.x, y: source.spot.y, size: MAX_ACTOR_CANVAS_PX });
    hopRef.current ??= createAvatarHop(actor, { base: () => baseSpotRef.current, origin: "50% 100%" });
    hopRef.current.start({ from: source.spot, to: () => null, rest: "hold", reducedMotion: false });
    setWaitingPaint(true);
    showLayer(true);
    whenPainted(() => actorRef.current, () => {
      if (insideRef.current !== own) return;
      setWaitingPaint(false);
      afterFrames(DRAWN_DELAY_FRAMES, () => {
        if (insideRef.current !== own) return;
        own.flying = true;
        flight.onLeft();
        go();
      });
    }, SEAT_PAINT_WAIT_MS);
    return true;
  };
  const flyInsideRef = useRef(flyInside);
  flyInsideRef.current = flyInside;
  const [pilot] = useState(() => (flight: ChatSeatFlight): boolean => flyInsideRef.current(flight));
  const pilotedRef = useRef<HTMLElement | null>(null);
  // 처음 붙을 때는 창의 껍데기가 아직 없을 수 있어 그릴 때마다 본다. 한 번 맡은 창을 다른 층이 이어받았으면 되찾지 않는다.
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell || pilotedRef.current === shell) return;
    pilotedRef.current = shell;
    seatPilots.set(shell, pilot);
  });

  useLayoutEffect(() => {
    return () => {
      // 컴패니언은 채팅을 닫으면 이 층만 내린다. 남겨 두면 다시 연 창이 내려간 층에 묻는다.
      const shell = pilotedRef.current;
      pilotedRef.current = null;
      if (shell && seatPilots.get(shell) === pilot) seatPilots.delete(shell);
      insideRef.current = null;
      clearTimers();
      releaseOpenFlag();
      hopRef.current?.dispose();
      hopRef.current = null;
      setShellHopState(shellRef.current, { target: null, opening: false, closing: false });
    };
  }, [pilot, shellRef]);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const actor = actorRef.current;
    const { phase, seq, anchor, reducedMotion } = request;
    const from = standRef?.current?.spot ?? request.from;
    if (phase === "idle") {
      if (lastPhaseRef.current !== "idle") {
        const landing = lastPhaseRef.current === "open" && layer !== null && layer.style.visibility === "visible";
        lastPhaseRef.current = "idle";
        lastSeqRef.current = seq;
        // 내려앉은 비행 아바타가 아직 겹쳐 서 있다. 스스로 걷힌다.
        if (insideRef.current) return;
        hopRef.current?.cancel();
        const seat = landing ? findShownSeat(shellRef.current, layer) : null;
        if (seat && !isAvatarPainted(seat.element)) {
          // 창을 가진 쪽이 기다리다 먼저 끝냈지만 앉을 제독이 아직 비어 있다. 그려질 때까지 비행 아바타가 자리를 지킨다.
          clearTimers();
          releaseOpenFlag();
          setShellHopState(shellRef.current, { target: null, opening: false, closing: false });
          whenPainted(() => findShownSeat(shellRef.current, layer!)?.element ?? null, () => hideHop(), SEAT_PAINT_WAIT_MS);
          return;
        }
        hideHop();
      }
      return;
    }
    if (!layer || !actor) {
      if (phase === "open") callbacksRef.current.onLanded?.();
      else callbacksRef.current.onGone?.();
      return;
    }
    if (lastSeqRef.current === seq && lastPhaseRef.current === phase) return;
    const prevPhase = lastPhaseRef.current;
    /** 창 안에서 날던 중이다. 앉은 자리로 튀지 않고 지금 보이는 곳에서 이어 난다. */
    const inFlight = insideRef.current?.flying === true;
    insideRef.current = null;
    openRetargetRef.current = null;
    lastSeqRef.current = seq;
    lastPhaseRef.current = phase;
    clearTimers();

    const calm = readReducedMotion(reducedMotion);
    if (!anchor) {
      hopRef.current?.cancel();
      hideHop();
      if (phase === "open") {
        if (!document.hidden) callbacksRef.current.onDrawn?.();
        callbacksRef.current.onLanded?.();
      } else {
        callbacksRef.current.onGone?.();
      }
      return;
    }

    const homeSpot = spotOf(anchor);
    const readHomeSpot = (): AvatarHopSpot | null => (anchorRef.current ? spotOf(anchorRef.current) : null);
    if (!calm && !hopRef.current) {
      placeActorBase({ x: homeSpot.x, y: homeSpot.y, size: MAX_ACTOR_CANVAS_PX });
      hopRef.current = createAvatarHop(actor, { base: () => baseSpotRef.current, origin: "50% 100%" });
    }
    // 앞 비행이 내려앉으며 숨긴 층이 그대로일 수 있다. 숨은 층의 아바타는 그려지지 않아 떠나지 못한다.
    if (!calm) showLayer(true);
    const hop = hopRef.current;
    const reversing = (prevPhase === "open" && phase === "close") || (prevPhase === "close" && phase === "open");

    if (phase === "open") {
      releaseOpenFlag();
      releaseOpenFlagRef.current = trackOpenHop(true);
      const notifyDrawnOnce = (): void | Promise<unknown> => {
        if (drawnSentForSeqRef.current === seq || document.hidden) return undefined;
        drawnSentForSeqRef.current = seq;
        return callbacksRef.current.onDrawn?.();
      };
      /** 떠 있던 제독을 내려 달라고 알리고, 내려간 뒤에 잇는다. */
      let handingOver = false;
      const handOver = (next: () => void): void => {
        const lowered = notifyDrawnOnce();
        if (!lowered) {
          next();
          return;
        }
        handingOver = true;
        void lowered.then(() => {
          handingOver = false;
          if (layerRef.current === layer && lastSeqRef.current === seq && lastPhaseRef.current === "open") next();
        });
      };

      const readTarget = (): AvatarHopSpot | null => {
        const hit = findShownSeat(shellRef.current, layer);
        if (!hit) return null;
        if (lastTargetRef.current !== hit.kind) {
          lastTargetRef.current = hit.kind;
          setShellHopState(shellRef.current, { target: hit.kind, opening: true, closing: false });
        }
        return hit.spot;
      };

      const stand = standRef?.current;
      if (stand) {
        const { x, y, size } = stand.spot;
        // 움직임을 줄이면 이 층은 숨어 있다. 그래도 세워 둔 모습은 보인다.
        stand.picture.style.cssText = `position: absolute; left: ${x - size / 2}px; top: ${y - size}px; width: ${size}px; height: ${size}px; visibility: visible;`;
        layer.append(stand.picture);
      }

      if (calm) {
        hop?.cancel();
        setVisible(false);
        const initialHit = findShownSeat(shellRef.current, layer);
        lastTargetRef.current = initialHit?.kind ?? null;
        // 도착 아바타가 첫 장을 그릴 때까지 대상 아바타만 숨겨 두 제독이 겹쳐 보이는 구간을 없앤다.
        setShellHopState(shellRef.current, { target: lastTargetRef.current, opening: true, closing: false });
        const finishCalmOpen = (): void => {
          if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
          if (document.hidden) return;
          visibilityOffRef.current?.();
          visibilityOffRef.current = null;
          if (waitTimerRef.current) {
            window.clearTimeout(waitTimerRef.current);
            waitTimerRef.current = 0;
          }
          whenPainted(
            () => {
              const hit = findShownSeat(shellRef.current, layer);
              if (hit && lastTargetRef.current !== hit.kind) {
                lastTargetRef.current = hit.kind;
                setShellHopState(shellRef.current, { target: hit.kind, opening: true, closing: false });
              }
              return hit?.element ?? null;
            },
            () => {
              if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
              if (document.hidden) {
                armCalmHiddenWait();
                return;
              }
              // 바탕화면 제독을 내리는 신호를 먼저 보내고 한 프레임 뒤 대상 아바타를 드러내 콘솔의 두 프레임 겹침을 막는다.
              releaseOpenFlag();
              handOver(() => afterFrames(1, () => {
                if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
                hideHop();
                callbacksRef.current.onLanded?.();
              }));
            },
          );
        };
        const armCalmHiddenWait = (): void => {
          visibilityOffRef.current?.();
          const onVisible = (): void => {
            if (document.hidden) return;
            finishCalmOpen();
          };
          document.addEventListener("visibilitychange", onVisible);
          visibilityOffRef.current = () => document.removeEventListener("visibilitychange", onVisible);
          if (waitTimerRef.current) window.clearTimeout(waitTimerRef.current);
          waitTimerRef.current = window.setTimeout(() => {
            waitTimerRef.current = 0;
            if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
            if (!document.hidden) {
              finishCalmOpen();
              return;
            }
            // 끝내 숨어 있으면 drawn을 보내지 않고 끝맺어 바탕화면 제독을 유지한다.
            hop?.cancel();
            hideHop();
            callbacksRef.current.onLanded?.();
          }, TARGET_WAIT_MS);
        };
        if (document.hidden) {
          armCalmHiddenWait();
          return;
        }
        finishCalmOpen();
        return;
      }

      if (!hop) return;

      readTarget();
      setShellHopState(shellRef.current, { target: lastTargetRef.current, opening: true, closing: false });
      if (!reversing) {
        const startSpot = from ?? homeSpot;
        placeActorBase({ x: startSpot.x, y: startSpot.y, size: MAX_ACTOR_CANVAS_PX });
        // 앞 비행이 남긴 이동값을 새 출발 자리로 되돌린다. 그사이 창이 줄었으면 화면 밖에 놓여 첫 장이 끝내 그려지지 않는다.
        hop.start({ from: startSpot, to: () => null, rest: "hold", reducedMotion: false });
        hop.cancel();
      }

      const handleOpenDone = (result: AvatarHopResult): void => {
        if (result.outcome !== "arrived") return;
        clearTimers();
        releaseOpenFlag();
        setWaitingPaint(false);
        // 도착 자리의 캔버스가 아직 첫 장을 안 그렸으면 잠깐 비행 아바타를 남겨 빈 순간을 막는다.
        whenPainted(
          () => findShownSeat(shellRef.current, layer)?.element ?? null,
          () => {
            if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
            notifyDrawnOnce();
            dropStand();
            const own = { flight: { to: lastTargetRef.current === "corner" ? "corner" as const : "chat" as const, durationMs: 0, onLeft: () => undefined, onLanded: () => undefined }, flying: true };
            insideRef.current = own;
            lastTargetRef.current = null;
            setShellHopState(shellRef.current, { target: null, opening: false, closing: false });
            waitTimerRef.current = window.setTimeout(() => {
              waitTimerRef.current = 0;
              if (insideRef.current !== own) return;
              insideRef.current = null;
              hopRef.current?.cancel();
              showLayer(false);
            }, LANDED_HOLD_MS);
            callbacksRef.current.onLanded?.();
          },
          SEAT_PAINT_WAIT_MS,
        );
      };

      openRetargetRef.current = () => {
        // 아직 떠나지 않았다. 떠날 때 새 자리를 읽는다.
        if (handingOver) return;
        if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
        hop.start({ to: readTarget, kind: "hop", rest: "hold", reducedMotion: false, maxStepMs: CHAT_HOP_MAX_STEP_MS, onDone: handleOpenDone });
      };

      /** 플로우의 카드는 제독이 떠난 이때부터 센다. */
      const markFlying = (): void => { if (shellRef.current) shellRef.current.dataset.hopFlying = "true"; };
      const launchOpenNow = (): void => {
        setWaitingPaint(false);
        const targetNow = readTarget();
        if (!targetNow && !waitTimerRef.current) {
          waitTimerRef.current = window.setTimeout(() => {
            waitTimerRef.current = 0;
            if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
            if (findShownSeat(shellRef.current, layer)) return;
            hop.cancel();
            notifyDrawnOnce();
            hideHop();
            callbacksRef.current.onLanded?.();
          }, TARGET_WAIT_MS);
        }
        if (reversing && hop.isActive()) {
          notifyDrawnOnce();
          markFlying();
          hop.reverse({ to: readTarget, kind: "hop", rest: "hold", reducedMotion: false, maxStepMs: CHAT_HOP_MAX_STEP_MS, onDone: handleOpenDone });
          return;
        }
        const fly = (): void => {
          markFlying();
          hop.start({
            to: readTarget,
            kind: "hop",
            rest: "hold",
            reducedMotion: false,
            maxStepMs: CHAT_HOP_MAX_STEP_MS,
            onDone: handleOpenDone,
          });
        };
        if (!reversing) hop.start({ from: from ?? homeSpot, to: () => null, rest: "hold", reducedMotion: false });
        if (drawnSentForSeqRef.current === seq) {
          fly();
          return;
        }
        // 비행 아바타가 화면에 오른 다음에 떠 있던 제독을 내려 빈 프레임을 막는다.
        // 그동안은 같은 자리에 겹쳐 서 있는다. 먼저 떠나면 프레임이 느릴 때 둘로 벌어진다.
        afterShown(() => {
          if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open" || document.hidden) return;
          dropStand();
          handOver(fly);
        });
      };

      /** 떠 있던 제독이 아직 몸을 세우는 중이다. 다 서면 `leaveWhenStood`를 잇는다. */
      let standingUp = false;
      let leaveWhenStood: (() => void) | null = null;
      const stood = reversing ? undefined : callbacksRef.current.onLeaving?.();
      if (stood) {
        standingUp = true;
        void stood.then(() => {
          standingUp = false;
          leaveWhenStood?.();
        });
      }

      const startOpenFlight = (): void => {
        if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
        if (document.hidden) return;
        visibilityOffRef.current?.();
        visibilityOffRef.current = null;
        if (waitTimerRef.current) {
          window.clearTimeout(waitTimerRef.current);
          waitTimerRef.current = 0;
        }
        if (reversing && hop.isActive()) {
          launchOpenNow();
          return;
        }
        setWaitingPaint(true);
        leaveWhenStood = null;
        whenPainted(
          // 앉을 자리도 있어야 뜬다. 창의 속이나 3D 첫 장이 아무리 늦어도 떠나기 전의 제독이 서 있으므로 한도를 두지 않는다.
          () => (readTarget() ? actorRef.current : null),
          function leave() {
            if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
            if (document.hidden) {
              const onVis = (): void => {
                if (document.hidden) return;
                startOpenFlight();
              };
              document.addEventListener("visibilitychange", onVis);
              visibilityOffRef.current = () => document.removeEventListener("visibilitychange", onVis);
              return;
            }
            if (standingUp) {
              leaveWhenStood = leave;
              return;
            }
            launchOpenNow();
          },
        );
      };

      // 숨겨진 재사용 창이 아직 보이기 전(`document.hidden`)이면 비행을 건너뛰지 않도록 보이는 순간 시작한다.
      if (document.hidden) {
        setWaitingPaint(true);
        const onVisible = (): void => {
          if (document.hidden) return;
          startOpenFlight();
        };
        document.addEventListener("visibilitychange", onVisible);
        visibilityOffRef.current = () => document.removeEventListener("visibilitychange", onVisible);
        waitTimerRef.current = window.setTimeout(() => {
          waitTimerRef.current = 0;
          if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
          if (!document.hidden) {
            startOpenFlight();
            return;
          }
          hop.cancel();
          hideHop();
          callbacksRef.current.onLanded?.();
        }, TARGET_WAIT_MS);
        return;
      }

      startOpenFlight();
      return;
    }

    // phase === "close"
    releaseOpenFlag();
    dropStand();
    const handleCloseDone = (result: AvatarHopResult): void => {
      if (result.outcome !== "arrived") return;
      clearTimers();
      setWaitingPaint(false);
      // 창이 숨겨질 때까지 `data-hop-closing`과 도착한 비행 아바타를 남겨 카드 번쩍임과 빈 프레임을 막는다.
      if (!acrossWindows) {
        callbacksRef.current.onGone?.();
        return;
      }
      // 다른 창의 제독이 먼저 화면에 오르면 아직 날아오는 비행 아바타와 둘로 보인다.
      afterShown(() => {
        if (lastSeqRef.current === seq && lastPhaseRef.current === "close") callbacksRef.current.onGone?.();
      });
    };

    if (calm) {
      hop?.cancel();
      hideHop(false);
      callbacksRef.current.onGone?.();
      return;
    }

    if (!hop) return;

    if (inFlight) {
      setWaitingPaint(false);
      setShellHopState(shellRef.current, { target: null, opening: false, closing: true });
      hop.start({ to: readHomeSpot, kind: "fold", rest: "hold", reducedMotion: false, maxStepMs: CHAT_HOP_MAX_STEP_MS, onDone: handleCloseDone });
      return;
    }

    if (reversing && hop.isActive()) {
      setWaitingPaint(false);
      setShellHopState(shellRef.current, { target: lastTargetRef.current, opening: false, closing: true });
      hop.reverse({ to: readHomeSpot, kind: "fold", rest: "hold", reducedMotion: false, maxStepMs: CHAT_HOP_MAX_STEP_MS, onDone: handleCloseDone });
      return;
    }

    const start = findShownSeat(shellRef.current, layer);
    if (!start) {
      hop.cancel();
      hideHop();
      callbacksRef.current.onGone?.();
      return;
    }
    const startCloseNow = (latestStart: ResolvedSpot): void => {
      lastTargetRef.current = latestStart.kind;
      placeActorBase({ x: latestStart.spot.x, y: latestStart.spot.y, size: MAX_ACTOR_CANVAS_PX });
      setWaitingPaint(false);
      hop.start({ from: latestStart.spot, to: () => null, rest: "hold", reducedMotion: false });
      // 비행 아바타를 두 프레임 먼저 합성한 뒤에 실제 상단·첫 화면 아바타를 숨겨 빈 프레임을 막는다. 떠나는 것도 숨긴 다음이다.
      afterFrames(DRAWN_DELAY_FRAMES, () => {
        if (lastSeqRef.current !== seq || lastPhaseRef.current !== "close") return;
        setShellHopState(shellRef.current, { target: latestStart.kind, opening: false, closing: true });
        hop.start({ to: readHomeSpot, kind: "fold", rest: "hold", reducedMotion: false, maxStepMs: CHAT_HOP_MAX_STEP_MS, onDone: handleCloseDone });
      });
    };
    if (reversing && isAvatarPainted(actorRef.current)) {
      startCloseNow(start);
      return;
    }
    lastTargetRef.current = start.kind;
    placeActorBase({ x: start.spot.x, y: start.spot.y, size: MAX_ACTOR_CANVAS_PX });
    // 비행 아바타의 첫 장을 기다리는 동안에는 이전 열기 표시를 걷어 실제 상단·첫 화면 아바타가 숨지 않게 한다.
    setShellHopState(shellRef.current, { target: null, opening: false, closing: false });
    // 이제부터는 이 이동이 제독을 맡는다. 거두고 펼치던 시간축은 앉은 자리를 더 바꾸지 않는다.
    if (shellRef.current) shellRef.current.dataset.hopLeaving = "true";
    setWaitingPaint(true);
    whenPainted(
      () => actorRef.current,
      () => {
        if (lastSeqRef.current !== seq || lastPhaseRef.current !== "close") return;
        startCloseNow(findShownSeat(shellRef.current, layer) ?? start);
      },
      PAINT_WAIT_MS,
    );
  });

  return (
    <div
      ref={layerRef}
      className="companion-chat-hop-layer"
      aria-hidden="true"
      data-testid="companion-chat-hop"
      data-hop-phase={request.phase}
      data-avatar-occluded={layerVisible ? undefined : "true"}
      style={{ visibility: layerVisible ? "visible" : "hidden" }}
    >
      <div ref={actorRef} className="companion-chat-hop-actor" data-testid="companion-chat-hop-actor">
        <AdmiralAvatar
          state={admiralFace.state}
          activity={admiralFace.activity}
          attentionTone={admiralFace.attentionTone}
          size={MAX_ACTOR_CANVAS_PX}
          decorative
          testId="companion-chat-hop-avatar"
        />
      </div>
    </div>
  );
}
