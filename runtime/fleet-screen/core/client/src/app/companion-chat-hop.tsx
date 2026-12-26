/**
 * 채팅을 여닫을 때 떠 있던 제독과 채팅창 상단(또는 첫 화면 가운데) 아바타 사이를 잇는 공용 이동 층.
 * 콘솔(`ConsoleAdmiralLayer`)과 바탕화면 컴패니언(`mountCompanionChat`)이 같은 궤적과 규칙으로 쓴다.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createAvatarHop, type AvatarHopHandle, type AvatarHopResult, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";
import type { CompanionPlacementAnchor } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { AdmiralAvatar, type AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import "./companion-chat-hop.css";

export type ChatAvatarHopPhase = "idle" | "open" | "close";
export type ChatAvatarHopTargetKind = "header" | "welcome" | "back";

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

function readReducedMotion(override: boolean | undefined): boolean {
  if (override === true) return true;
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "on") return true;
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 요소의 화면 사각형을 비행 층 기준 발 중앙·크기로 바꾼다. */
function spotOfElement(element: Element, layer: HTMLElement): AvatarHopSpot | null {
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

interface ResolvedSpot {
  readonly kind: ChatAvatarHopTargetKind;
  readonly element: Element;
  readonly spot: AvatarHopSpot;
}

/** 채팅 열기 이동의 도착 후보. 상단 제독, 도중 전환 시 왼쪽 작은 제독, 빈 첫 화면 가운데 제독 순서다. */
function findOpenTarget(shell: HTMLElement | null, layer: HTMLElement): ResolvedSpot | null {
  if (!shell) return null;
  const backStar = shell.querySelector(".companion-partner-side.is-back .admiral-avatar");
  if (backStar) {
    const spot = spotOfElement(backStar, layer);
    if (spot) return { kind: "back", element: backStar, spot };
  }
  const headerAdmiral = shell.querySelector('[data-testid="admiral-header-avatar"]');
  if (headerAdmiral) {
    const spot = spotOfElement(headerAdmiral, layer);
    if (spot) return { kind: "header", element: headerAdmiral, spot };
  }
  const welcomeAdmiral = shell.querySelector(".admiral-welcome-avatar-float .admiral-avatar");
  if (welcomeAdmiral) {
    const spot = spotOfElement(welcomeAdmiral, layer);
    if (spot) return { kind: "welcome", element: welcomeAdmiral, spot };
  }
  return null;
}

/** 채팅 닫기 이동의 출발 후보. 사령관·단체방 상태는 왼쪽 작은 제독에서 출발한다. */
function findCloseSource(shell: HTMLElement | null, layer: HTMLElement): ResolvedSpot | null {
  if (!shell) return null;
  const backStar = shell.querySelector(".companion-partner-side.is-back .admiral-avatar");
  if (backStar) {
    const spot = spotOfElement(backStar, layer);
    if (spot) return { kind: "back", element: backStar, spot };
  }
  const headerAdmiral = shell.querySelector('[data-testid="admiral-header-avatar"]');
  if (headerAdmiral) {
    const spot = spotOfElement(headerAdmiral, layer);
    if (spot) return { kind: "header", element: headerAdmiral, spot };
  }
  const welcomeAdmiral = shell.querySelector(".admiral-welcome-avatar-float .admiral-avatar");
  if (welcomeAdmiral) {
    const spot = spotOfElement(welcomeAdmiral, layer);
    if (spot) return { kind: "welcome", element: welcomeAdmiral, spot };
  }
  return null;
}

/** 3D 캔버스 또는 폴백 2D 캔버스가 최소 한 장 그려졌는지 확인한다. */
function isAvatarPainted(container: Element | null): boolean {
  if (!container) return false;
  const canvas = container.querySelector<HTMLCanvasElement>("canvas");
  if (canvas && (canvas.width <= 0 || canvas.height <= 0)) return false;
  return container.matches('[data-star-frames], [data-star-renderer="fallback"]')
    || container.querySelector('[data-star-frames], [data-star-renderer="fallback"]') !== null;
}

const TARGET_WAIT_MS = 900;
const PAINT_WAIT_MS = 180;
/** 창을 열 때. 3D의 첫 장이 아무리 늦어도 떠나기 전의 제독이 서 있으므로, 그려지기 전에는 넘겨받지 않는다. */
const OPEN_PAINT_WAIT_MS = Number.POSITIVE_INFINITY;
/** 내려앉을 자리의 첫 장이 늦어도 그려질 때까지 비행 아바타가 제독이다. 끝내 못 그리는 때만 이 한도에 걷는다. */
const SEAT_PAINT_WAIT_MS = 5_000;
/** 대형 창 합성이 한 장 멈칫해도 비행 궤적이 건너뛰지 않도록 프레임당 최대 진행 시각을 제한한다. */
const CHAT_HOP_MAX_STEP_MS = 34;
const DRAWN_DELAY_FRAMES = 2;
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
  if (state.target) shell.dataset.avatarHopTarget = state.target;
  else delete shell.dataset.avatarHopTarget;
  if (state.opening) shell.dataset.hopOpening = "true";
  else delete shell.dataset.hopOpening;
  if (state.closing) shell.dataset.hopClosing = "true";
  else delete shell.dataset.hopClosing;
}

export interface CompanionChatHopProps {
  readonly shellRef: RefObject<HTMLElement | null>;
  readonly request: ChatAvatarHopRequest;
  readonly admiralFace: AdmiralAvatarProps;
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

  const callbacksRef = useRef({ onDrawn, onLanded, onGone });
  callbacksRef.current = { onDrawn, onLanded, onGone };
  const anchorRef = useRef(request.anchor);
  anchorRef.current = request.anchor;

  const lastTargetRef = useRef<ChatAvatarHopTargetKind | null>(null);
  const lastSeqRef = useRef(-1);
  const lastPhaseRef = useRef<ChatAvatarHopPhase>("idle");
  const releaseOpenFlagRef = useRef<(() => void) | null>(null);
  const drawnSentForSeqRef = useRef(-1);
  const waitTimerRef = useRef(0);
  const paintTimerRef = useRef(0);
  const paintFrameRef = useRef(0);
  const drawnFrameRef = useRef(0);
  const visibilityOffRef = useRef<(() => void) | null>(null);

  const clearTimers = (): void => {
    if (waitTimerRef.current) window.clearTimeout(waitTimerRef.current);
    waitTimerRef.current = 0;
    if (paintTimerRef.current) window.clearTimeout(paintTimerRef.current);
    paintTimerRef.current = 0;
    if (paintFrameRef.current) window.cancelAnimationFrame(paintFrameRef.current);
    paintFrameRef.current = 0;
    if (drawnFrameRef.current) window.cancelAnimationFrame(drawnFrameRef.current);
    drawnFrameRef.current = 0;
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

  const hideHop = (clearShell = true): void => {
    clearTimers();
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

  const waitPaintedThen = (container: () => Element | null, done: () => void, deadlineMs: number): void => {
    if (paintTimerRef.current) window.clearTimeout(paintTimerRef.current);
    if (paintFrameRef.current) window.cancelAnimationFrame(paintFrameRef.current);
    const deadline = performance.now() + deadlineMs;
    const poll = (): void => {
      paintFrameRef.current = 0;
      if (isAvatarPainted(container()) || performance.now() >= deadline) {
        // 한 프레임을 더 기다려 실제 화면에 오른 뒤에 이전 아바타를 내린다.
        paintFrameRef.current = window.requestAnimationFrame(() => {
          paintFrameRef.current = 0;
          done();
        });
        return;
      }
      paintTimerRef.current = window.setTimeout(() => {
        paintTimerRef.current = 0;
        paintFrameRef.current = window.requestAnimationFrame(poll);
      }, 16);
    };
    paintFrameRef.current = window.requestAnimationFrame(poll);
  };

  const waitFramesThen = (frames: number, done: () => void): void => {
    if (drawnFrameRef.current) window.cancelAnimationFrame(drawnFrameRef.current);
    let left = frames;
    const step = (): void => {
      drawnFrameRef.current = 0;
      left -= 1;
      if (left <= 0) {
        done();
        return;
      }
      drawnFrameRef.current = window.requestAnimationFrame(step);
    };
    drawnFrameRef.current = window.requestAnimationFrame(step);
  };

  useLayoutEffect(() => {
    return () => {
      clearTimers();
      releaseOpenFlag();
      hopRef.current?.dispose();
      hopRef.current = null;
      setShellHopState(shellRef.current, { target: null, opening: false, closing: false });
    };
  }, [shellRef]);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const actor = actorRef.current;
    const { phase, seq, anchor, from, reducedMotion } = request;
    if (phase === "idle") {
      if (lastPhaseRef.current !== "idle") {
        lastPhaseRef.current = "idle";
        lastSeqRef.current = seq;
        hopRef.current?.cancel();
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

    const homeSpot = floatingAdmiralHopSpot(anchor);
    const readHomeSpot = (): AvatarHopSpot | null => (anchorRef.current ? floatingAdmiralHopSpot(anchorRef.current) : null);
    if (!calm && !hopRef.current) {
      placeActorBase({ x: homeSpot.x, y: homeSpot.y, size: MAX_ACTOR_CANVAS_PX });
      hopRef.current = createAvatarHop(actor, { base: () => baseSpotRef.current, origin: "50% 100%" });
    }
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
      const handOver = (next: () => void): void => {
        const lowered = notifyDrawnOnce();
        if (!lowered) {
          next();
          return;
        }
        void lowered.then(() => {
          if (layerRef.current === layer && lastSeqRef.current === seq && lastPhaseRef.current === "open") next();
        });
      };

      const readTarget = (): AvatarHopSpot | null => {
        const hit = findOpenTarget(shellRef.current, layer);
        if (!hit) return null;
        if (lastTargetRef.current !== hit.kind) {
          lastTargetRef.current = hit.kind;
          setShellHopState(shellRef.current, { target: hit.kind, opening: true, closing: false });
        }
        return hit.spot;
      };

      if (calm) {
        hop?.cancel();
        setVisible(false);
        const initialHit = findOpenTarget(shellRef.current, layer);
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
          waitPaintedThen(
            () => {
              const hit = findOpenTarget(shellRef.current, layer);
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
              handOver(() => waitFramesThen(1, () => {
                if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
                hideHop();
                callbacksRef.current.onLanded?.();
              }));
            },
            OPEN_PAINT_WAIT_MS,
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
        waitPaintedThen(
          () => findOpenTarget(shellRef.current, layer)?.element ?? null,
          () => {
            if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
            notifyDrawnOnce();
            hideHop();
            callbacksRef.current.onLanded?.();
          },
          SEAT_PAINT_WAIT_MS,
        );
      };

      const launchOpenNow = (): void => {
        setWaitingPaint(false);
        const targetNow = readTarget();
        if (!targetNow && !waitTimerRef.current) {
          waitTimerRef.current = window.setTimeout(() => {
            waitTimerRef.current = 0;
            if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open") return;
            if (findOpenTarget(shellRef.current, layer)) return;
            hop.cancel();
            notifyDrawnOnce();
            hideHop();
            callbacksRef.current.onLanded?.();
          }, TARGET_WAIT_MS);
        }
        if (reversing && hop.isActive()) {
          notifyDrawnOnce();
          hop.reverse({ to: readTarget, kind: "hop", rest: "hold", reducedMotion: false, maxStepMs: CHAT_HOP_MAX_STEP_MS, onDone: handleOpenDone });
          return;
        }
        const fly = (): void => {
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
        // 비행 아바타를 보이게 한 뒤 두 프레임 지나 합성된 다음에 바탕화면 제독을 내려 빈 프레임을 막는다.
        // 그동안은 같은 자리에 겹쳐 서 있는다. 먼저 떠나면 프레임이 느릴 때 둘로 벌어진다.
        waitFramesThen(DRAWN_DELAY_FRAMES, () => {
          if (lastSeqRef.current !== seq || lastPhaseRef.current !== "open" || document.hidden) return;
          handOver(fly);
        });
      };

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
        waitPaintedThen(
          // 앉을 자리도 있어야 뜬다. 창의 속이나 3D 첫 장이 늦어도 떠나기 전의 제독이 서 있는다.
          () => (readTarget() ? actorRef.current : null),
          () => {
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
            launchOpenNow();
          },
          OPEN_PAINT_WAIT_MS,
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
    const handleCloseDone = (result: AvatarHopResult): void => {
      if (result.outcome !== "arrived") return;
      clearTimers();
      setWaitingPaint(false);
      // 창이 숨겨질 때까지 `data-hop-closing`과 도착한 비행 아바타를 남겨 카드 번쩍임과 빈 프레임을 막는다.
      callbacksRef.current.onGone?.();
    };

    if (calm) {
      hop?.cancel();
      hideHop(false);
      callbacksRef.current.onGone?.();
      return;
    }

    if (!hop) return;

    if (reversing && hop.isActive()) {
      setWaitingPaint(false);
      setShellHopState(shellRef.current, { target: lastTargetRef.current, opening: false, closing: true });
      hop.reverse({ to: readHomeSpot, kind: "fold", rest: "hold", reducedMotion: false, maxStepMs: CHAT_HOP_MAX_STEP_MS, onDone: handleCloseDone });
      return;
    }

    const start = findCloseSource(shellRef.current, layer);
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
      hop.start({
        from: latestStart.spot,
        to: readHomeSpot,
        kind: "fold",
        rest: "hold",
        reducedMotion: false,
        maxStepMs: CHAT_HOP_MAX_STEP_MS,
        onDone: handleCloseDone,
      });
      // 비행 아바타를 두 프레임 먼저 합성한 뒤에 실제 상단·첫 화면 아바타를 숨겨 빈 프레임을 막는다.
      waitFramesThen(DRAWN_DELAY_FRAMES, () => {
        if (lastSeqRef.current !== seq || lastPhaseRef.current !== "close") return;
        setShellHopState(shellRef.current, { target: latestStart.kind, opening: false, closing: true });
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
    setWaitingPaint(true);
    waitPaintedThen(
      () => actorRef.current,
      () => {
        if (lastSeqRef.current !== seq || lastPhaseRef.current !== "close") return;
        startCloseNow(findCloseSource(shellRef.current, layer) ?? start);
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
