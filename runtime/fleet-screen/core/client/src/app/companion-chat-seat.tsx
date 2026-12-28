/** 창 안에서 제독이 앉는 자리와, 플로우를 여닫을 때 그 사이를 나는 움직임. 창 안팎을 오가는 것은 바탕화면의 창이 그린다. */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createAvatarHop, type AvatarHopHandle, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";

import { AdmiralAvatar, type AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import { DRAWN_DELAY_FRAMES, waitAnimationFrames, waitPaintedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import "./companion-chat-seat.css";

export function readReducedMotion(override: boolean | undefined): boolean {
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

type ChatSeatKind = "header" | "welcome" | "back" | "corner";

interface ResolvedSpot {
  readonly kind: ChatSeatKind;
  readonly element: Element;
  readonly spot: AvatarHopSpot;
}

/** 제독이 창 안에 서는 두 자리. `chat`은 상단이나 첫 화면, `corner`는 플로우의 왼쪽 아래다. */
export type ChatSeat = "chat" | "corner";

/** 대화에서 제독이 선 자리. 사령관·단체방이면 왼쪽 작은 제독, 아니면 상단, 빈 첫 화면이면 가운데다. */
export function findChatAdmiral(shell: HTMLElement): { readonly kind: ChatSeatKind; readonly element: HTMLElement } | null {
  const seats: readonly [ChatSeatKind, string][] = [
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

/** 지금 제독이 보이는(또는 보일) 자리. */
function findShownSeat(shell: HTMLElement | null, layer: HTMLElement): ResolvedSpot | null {
  const corner = shell?.dataset.flowSeat ? shell.dataset.flowSeat === "corner" : shell?.dataset.chatScene === "flow";
  return (corner ? findSeat(shell, layer, "corner") : null) ?? findSeat(shell, layer, "chat");
}

/** 창 문서 왼쪽 위에서 잰 제독의 자리. 설정 화면처럼 앉은 제독이 보이지 않으면 `null`이다. */
export function readChatSeat(shell: HTMLElement): AvatarHopSpot | null {
  const seat = findShownSeat(shell, document.documentElement);
  return seat && seat.element.checkVisibility?.({ visibilityProperty: true }) !== false ? seat.spot : null;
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

/** 내려앉을 자리의 첫 장이 늦어도 그려질 때까지 비행 아바타가 제독이다. 끝내 못 그리는 때만 이 한도에 걷는다. */
const SEAT_PAINT_WAIT_MS = 5_000;
const MAX_ACTOR_CANVAS_PX = 112;

/** 창 안에서 나는 제독. 앉은 제독과 같은 얼굴로, 나는 동안에만 보인다. */
export function CompanionChatSeats({ shellRef, admiralFace }: {
  readonly shellRef: RefObject<HTMLElement | null>;
  readonly admiralFace: AdmiralAvatarProps;
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const actorRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const shell = shellRef.current;
    const layer = layerRef.current;
    const actor = actorRef.current;
    if (!shell || !layer || !actor) return undefined;
    let base: AvatarHopSpot = { x: 0, y: 0, size: MAX_ACTOR_CANVAS_PX };
    let hop: AvatarHopHandle | null = null;
    let cancelWait: (() => void) | null = null;
    /** `flying`이 되기 전에는 비행 아바타가 출발 자리에 겹쳐 그려지기를 기다린다. */
    let current: { readonly flight: ChatSeatFlight; flying: boolean } | null = null;
    const wait = (next: (() => void) | null): void => {
      cancelWait?.();
      cancelWait = next;
    };
    const showLayer = (shown: boolean): void => {
      // 앉은 제독을 숨기는 것과 같은 장에 보여야 하므로 다음 그리기를 기다리지 않고 바로 적는다.
      layer.style.visibility = shown ? "visible" : "hidden";
      if (shown) delete layer.dataset.avatarOccluded;
      else layer.dataset.avatarOccluded = "true";
      setVisible(shown);
    };
    const end = (): void => {
      current = null;
      delete actor.dataset.waitingPaint;
      hop?.cancel();
      showLayer(false);
    };
    const fly = (flight: ChatSeatFlight): boolean => {
      if (document.hidden || readReducedMotion(undefined)) return false;
      const before = current;
      wait(null);
      if (before && !before.flying && before.flight.to !== flight.to) {
        // 아직 뜨지 않았다. 앉아 있던 자리에 그대로 둔다.
        end();
        flight.onLanded(() => undefined);
        return true;
      }
      const own = { flight, flying: before?.flying ?? false };
      const release = (): void => {
        if (current === own) wait(waitAnimationFrames(DRAWN_DELAY_FRAMES, () => { if (current === own) end(); }));
      };
      const go = (): void => {
        own.flying = true;
        flight.onLeft();
        hop?.start({
          to: () => findSeat(shell, layer, flight.to)?.spot ?? null,
          durationMs: flight.durationMs,
          rest: "hold",
          reducedMotion: false,
          onDone: (result) => {
            if (result.outcome !== "arrived" || current !== own) return;
            wait(waitPaintedThen(
              () => findSeat(shell, layer, flight.to)?.element ?? null,
              () => { if (current === own) flight.onLanded(release); },
              { timeoutMs: SEAT_PAINT_WAIT_MS },
            ));
          },
        });
      };
      if (own.flying) {
        current = own;
        go();
        return true;
      }
      const source = findSeat(shell, layer, flight.to === "corner" ? "chat" : "corner");
      if (!source) return false;
      current = own;
      base = { x: source.spot.x, y: source.spot.y, size: MAX_ACTOR_CANVAS_PX };
      actor.style.cssText = `width: ${base.size}px; height: ${base.size}px; left: ${base.x - base.size / 2}px; top: ${base.y - base.size}px;`;
      hop ??= createAvatarHop(actor, { base: () => base, origin: "50% 100%" });
      hop.start({ from: source.spot, to: () => null, rest: "hold", reducedMotion: false });
      actor.dataset.waitingPaint = "true";
      showLayer(true);
      wait(waitPaintedThen(() => actor, () => {
        if (current !== own) return;
        delete actor.dataset.waitingPaint;
        wait(waitAnimationFrames(DRAWN_DELAY_FRAMES, () => { if (current === own) go(); }));
      }, { timeoutMs: SEAT_PAINT_WAIT_MS }));
      return true;
    };
    seatPilots.set(shell, fly);
    return () => {
      if (seatPilots.get(shell) === fly) seatPilots.delete(shell);
      current = null;
      wait(null);
      hop?.dispose();
    };
  }, [shellRef]);

  return (
    <div
      ref={layerRef}
      className="companion-chat-seat-layer"
      aria-hidden="true"
      data-testid="companion-chat-seats"
      data-avatar-occluded={visible ? undefined : "true"}
      style={{ visibility: visible ? "visible" : "hidden" }}
    >
      <div ref={actorRef} className="companion-chat-seat-actor">
        <AdmiralAvatar {...admiralFace} size={MAX_ACTOR_CANVAS_PX} decorative testId="companion-chat-seat-avatar" />
      </div>
    </div>
  );
}
