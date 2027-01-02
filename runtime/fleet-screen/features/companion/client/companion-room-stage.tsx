import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import type { CompanionAppearanceInvalidationKind } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { AdmiralChipId, AdmiralDeskChipId, CompanionBounds, CompanionChipAvoidY } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { createAvatarHop, type AvatarHopHandle, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";

import "../../character/portrait/mongle-avatar.css";
import "./companion-overlay.css";
import "./companion-room-stage.css";
import { DRAWN_DELAY_FRAMES, waitAnimationFrames, waitPresentedThen } from "../../admiral/client/admiral-avatar-paint.js";
import { MongleAvatar } from "../../character/portrait/mongle-avatar.js";
import { setAvatarFuzzSetting } from "../../character/portrait/mongle-renderer.js";
import { portraitOutfit } from "../../character/portrait/portrait-outfit.js";
import { taskforceAccent } from "../../commodore/client/taskforce/taskforce-accent.js";
import { TaskforceFaces } from "../../commodore/client/taskforce/taskforce-faces.js";
import type { CompanionAnchorPoint, CompanionOverlayHostCallbacks, CompanionSavedPosition, CompanionWorkArea } from "../shared/companion-types.js";
import { createAdmiralWaysTracker, type AdmiralWaysTracker } from "./admiral-ways.js";
import { CompanionAdmiralChips, chipsBoundingBox, companionChipLabels, placeCompanionChips } from "./companion-admiral-chips.js";
import { CompanionWorkChip, placeWorkChip, WORK_CHIP_HEIGHT } from "./companion-work-chip.js";
import type { CompanionWorkKind } from "./companion-work.js";
import { COMPANION_DRAG_THRESHOLD_PX } from "./companion-3d-runtime.js";
import type { CommodoreFeeds } from "./companion-commodore-source.js";
import {
  computeContextMenuPosition,
  computeOverlayMarkerLayout,
  isOverHitTarget,
  useLingering,
  useReducedMotion,
  type CompanionOverlayMountHandle,
  type CompanionOverlayMountState,
} from "./companion-overlay-stage.js";
import { createCompanionRoomSource, type CompanionRoomLook } from "./companion-room-source.js";
import { resolveCompanionActorSizePx } from "./companion-roam-simulation.js";
import { getCompanionCommodoreT } from "./i18n.js";

/** 꺼낸 사령관이 화면에서 차지하는 크기. 얼굴 묶음도 옆에 선 사령관만 하게 선다. */
const STACK_RATIO = 1.707;
/** 발은 자리보다 이만큼 아래다. 콘솔을 오가는 사령관의 발과 같은 높이다. */
const FOOT_RATIO = 0.8;
const EDGE_PX = 8;
/** 켜 둔 패널과 띄우는 틈. */
/** `companion-room-stage.css`의 이동 시간. */
const GLIDE_MS = 420;
const FLIGHT_MAX_STEP_MS = 34;
const MENU_WIDTH_PX = 188;
const MENU_HEIGHT_PX = 76;
const NO_CHIPS: Readonly<Partial<Record<AdmiralChipId, boolean>>> = {};
const NO_WORK: readonly CompanionWorkKind[] = [];

interface Point { readonly x: number; readonly y: number }

export interface CompanionRoomHit {
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  /** 미끄러지는 동안, 가서 설 자리. */
  readonly bound?: Point | undefined;
}

export type CompanionRoomMountState = Pick<CompanionOverlayMountState,
  "workArea" | "theme" | "locale" | "paused" | "behaviorPreferences" | "motion" | "flight" | "offline" | "unread" | "avatarFuzz" | "initialPosition" | "workOpen" | "leftPanel" | "openChips"> & {
  /** 같은 모니터에서 가리면 안 되는 콘솔·플로우 영역(작업 영역 기준 DIP). */
  readonly obstacles?: readonly CompanionBounds[] | undefined;
};

export interface CompanionRoomMountOptions {
  readonly feeds: CommodoreFeeds;
  readonly connectionId: string;
  readonly taskforceId: string;
  /** 메뉴에서 사이드바로 돌려보낸다. */
  readonly onReturn: () => void;
  /** 서버에 이 방이 더는 없다. */
  readonly onGone: () => void;
  readonly onHitChange: (hit: CompanionRoomHit | null) => void;
  readonly callbacks: Pick<CompanionOverlayHostCallbacks, "onPointerPassthroughChange" | "isPointerPressed" | "onSeatFlight" | "onSidePanel"> & {
    readonly onTalk: (event: { readonly type: "press" | "toggle-chat" | "console" }, anchor: CompanionAnchorPoint) => void;
    readonly onChip?: ((id: AdmiralDeskChipId, anchor: CompanionAnchorPoint) => void) | undefined;
    readonly onPositionChange: (position: CompanionSavedPosition) => void;
  };
}

interface StageHandle {
  syncExternalPointer(pointer: Point | null): void;
  refreshAvatars(): void;
  standing(): Point | null;
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(Math.max(min, max), value));
const OBSTACLE_GAP_PX = 8;

interface RoomZone {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

const inRoomZone = (zone: RoomZone, point: Point): boolean =>
  point.x > zone.minX && point.x < zone.maxX && point.y > zone.minY && point.y < zone.maxY;

/** 콘솔과 펴 둔 칸을 피한 자리. 같은 모니터에 비켜 설 빈자리가 없으면 `covered: true`다. */
function placeRoomAvoidingObstacles(
  home: Point,
  workArea: Pick<CompanionWorkArea, "width" | "height">,
  size: number,
  foot: number,
  obstacles: readonly CompanionBounds[] | undefined,
): { readonly at: Point; readonly covered: boolean } {
  const minX = size / 2 + EDGE_PX;
  const maxX = Math.max(minX, workArea.width - size / 2 - EDGE_PX);
  const minY = size - foot + EDGE_PX;
  const maxY = Math.max(minY, workArea.height - foot - EDGE_PX);
  const zones: RoomZone[] = [];
  for (const rect of obstacles ?? []) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    zones.push({
      minX: rect.x - OBSTACLE_GAP_PX - size / 2,
      maxX: rect.x + rect.width + OBSTACLE_GAP_PX + size / 2,
      minY: rect.y - OBSTACLE_GAP_PX - foot,
      maxY: rect.y + rect.height + OBSTACLE_GAP_PX + (size - foot),
    });
  }
  if (zones.length === 0 || !zones.some((zone) => inRoomZone(zone, home))) {
    return { at: home, covered: false };
  }
  const xs = new Set([home.x, minX, maxX]);
  const ys = new Set([home.y, minY, maxY]);
  for (const zone of zones) {
    if (zone.minX >= minX && zone.minX <= maxX) xs.add(zone.minX);
    if (zone.maxX >= minX && zone.maxX <= maxX) xs.add(zone.maxX);
    if (zone.minY >= minY && zone.minY <= maxY) ys.add(zone.minY);
    if (zone.maxY >= minY && zone.maxY <= maxY) ys.add(zone.maxY);
  }
  let best: Point | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const x of xs) {
    for (const y of ys) {
      const candidate = { x, y };
      if (zones.some((zone) => inRoomZone(zone, candidate))) continue;
      const dist = Math.hypot(x - home.x, y - home.y);
      if (dist < bestDist) {
        best = candidate;
        bestDist = dist;
      }
    }
  }
  if (best) return { at: best, covered: false };
  return { at: home, covered: true };
}

/** 바탕화면에 꺼낸 단체방. 몸은 없고 사이드바의 겹친 얼굴이 그대로 선다. 커서와 메뉴, 오가는 움직임은 사령관의 것과 같다. */
function CompanionRoomStage({ handleRef, feeds, connectionId, taskforceId, onReturn, onGone, onHitChange, callbacks, ...state }: CompanionRoomMountState & CompanionRoomMountOptions & {
  readonly handleRef: RefObject<StageHandle | null>;
}) {
  const { workArea, theme, locale, avatarFuzz } = state;
  const flight = state.flight ?? null;
  const flying = flight !== null;
  const [look, setLook] = useState<CompanionRoomLook | null>(null);
  const [work, setWork] = useState<readonly CompanionWorkKind[]>(NO_WORK);
  const workChipRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<CompanionSavedPosition>(() => state.initialPosition ?? { xRatio: 0.915, yRatio: 0.74 });
  const initialX = state.initialPosition?.xRatio;
  const initialY = state.initialPosition?.yRatio;
  const [drag, setDrag] = useState<Point | null>(null);
  const appliedInitialPosRef = useRef<CompanionSavedPosition | undefined>(state.initialPosition);
  useEffect(() => {
    if (drag !== null || initialX === undefined || initialY === undefined) return;
    const prev = appliedInitialPosRef.current;
    if (prev && Math.abs(prev.xRatio - initialX) < 1e-4 && Math.abs(prev.yRatio - initialY) < 1e-4) return;
    appliedInitialPosRef.current = { xRatio: initialX, yRatio: initialY };
    setPosition({ xRatio: initialX, yRatio: initialY });
  }, [drag, initialX, initialY]);
  const [waysOpen, setWaysOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [menu, setMenu] = useState<{ readonly leftPx: number; readonly topPx: number } | null>(null);
  const still = useReducedMotion(false);
  const t = useMemo(() => getCompanionCommodoreT(locale, look?.name ?? ""), [locale, look?.name]);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLButtonElement | null>(null);
  const flightRef = useRef<HTMLSpanElement | null>(null);
  const waysBoxRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const tracker = useRef<AdmiralWaysTracker | null>(null);
  const overChip = useRef(false);
  const returningFocus = useRef(false);

  // ── 서는 자리 ──
  const actorSize = resolveCompanionActorSizePx(workArea.width, workArea.height, state.behaviorPreferences?.actorSize);
  const size = Math.round(actorSize * STACK_RATIO);
  const foot = actorSize * FOOT_RATIO;
  const inArea = ({ x, y }: Point): Point => ({
    x: clamp(x, size / 2 + EDGE_PX, workArea.width - size / 2 - EDGE_PX),
    y: clamp(y, size - foot + EDGE_PX, workArea.height - foot - EDGE_PX),
  });
  const home = inArea(drag ?? { x: position.xRatio * workArea.width, y: position.yRatio * workArea.height });
  // 콘솔이나 펴 둔 칸이 덮는 자리면 비켜서고, 걷히면 돌아온다. 빈자리가 없으면 임시로 숨긴다.
  const placed = drag
    ? { at: home, covered: false }
    : placeRoomAvoidingObstacles(home, workArea, size, foot, state.obstacles);
  const at = placed.at;
  const hidden = placed.covered && !flying && drag === null;
  const anchor = useMemo<CompanionAnchorPoint>(() => ({ x: Math.round(at.x), y: Math.round(at.y), actorSize }), [actorSize, at.x, at.y]);
  const toCss = (typeof window === "undefined" ? workArea.width : window.innerWidth) / workArea.width;

  const latest = useRef({ anchor, at, workArea, size, foot, toCss, flight, flying, hidden, menuOpen: false, dragging: false, callbacks, onHitChange, onGone });
  latest.current = { anchor, at, workArea, size, foot, toCss, flight, flying, hidden, menuOpen: menu !== null, dragging: drag !== null, callbacks, onHitChange, onGone };

  // 창 모양과 옆에 선 이들이 이 자리를 본다. 숨어 있거나 아직 그려지지 않았으면 비워 클릭을 통과시킨다.
  const drawn = look !== null && !hidden;
  const stood = useRef<Point | null>(null);
  useLayoutEffect(() => {
    if (!drawn) {
      stood.current = null;
      latest.current.onHitChange(null);
      return undefined;
    }
    const hit = (point: Point, bound?: Point): void => latest.current.onHitChange({ hitX: point.x, hitY: point.y, hitRadius: size / 2, ...(bound ? { bound } : {}) });
    const from = stood.current;
    const next = { x: at.x, y: at.y };
    stood.current = next;
    if (!from || drag || still || (from.x === next.x && from.y === next.y)) {
      hit(next);
      return undefined;
    }
    hit(from, next);
    const timer = window.setTimeout(() => hit(next), GLIDE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [at.x, at.y, drag, drawn, size, still]);
  useEffect(() => () => latest.current.onHitChange(null), []);

  useEffect(() => {
    if (!hidden) return;
    setMenu(null);
    setHovered(false);
    tracker.current?.close(true);
  }, [hidden]);

  const refresh = useRef<() => void>(() => undefined);
  useEffect(() => {
    const source = createCompanionRoomSource({
      feeds,
      connectionId,
      taskforceId,
      onChange: setLook,
      onWorkChanged: setWork,
      onGone: () => latest.current.onGone(),
    });
    refresh.current = source.refreshAvatars;
    return () => source.dispose();
  }, [connectionId, feeds, taskforceId]);
  useEffect(() => { if (avatarFuzz !== undefined) setAvatarFuzzSetting(avatarFuzz); }, [avatarFuzz]);

  // ── 커서 ──
  const over = useRef(false);
  const external = useRef(false);
  const passes = useRef(true);
  const settlePointer = useRef<() => void>(() => undefined);
  settlePointer.current = () => {
    const next = latest.current.hidden || !(over.current || latest.current.dragging || latest.current.menuOpen);
    if (next === passes.current) return;
    passes.current = next;
    latest.current.callbacks.onPointerPassthroughChange?.(next);
  };
  const lastPoint = useRef<Point | null>(null);
  // 커서 밑에서 사라진 팝오버는 떠났다고 알리지 않는다. 그대로 두면 커서가 쉬는 동안에도 뒤 창의 클릭을 막는다.
  useLayoutEffect(() => {
    over.current = !latest.current.hidden && isOverHitTarget(surfaceRef.current, lastPoint.current, latest.current.workArea);
    settlePointer.current();
  });

  const see = useRef<(point: Point | null, pressed: boolean) => void>(() => undefined);
  see.current = (point, pressed) => {
    const area = latest.current.workArea;
    lastPoint.current = point;
    if (latest.current.hidden) {
      over.current = false;
      setHovered(false);
      tracker.current?.leave();
      settlePointer.current();
      return;
    }
    const onBody = point !== null && !latest.current.flying && isOverHitTarget(surfaceRef.current, point, area, ".companion-room-body");
    over.current = onBody || isOverHitTarget(surfaceRef.current, point, area);
    setHovered(onBody);
    if (point) tracker.current?.move(point, onBody, pressed);
    else tracker.current?.leave();
    settlePointer.current();
  };

  useEffect(() => {
    const ways = createAdmiralWaysTracker({
      onChange: setWaysOpen,
      isPressedElsewhere: () => latest.current.callbacks.isPointerPressed?.() ?? null,
      mayOpen: () => !latest.current.menuOpen && !latest.current.dragging && !latest.current.flying,
      box: () => {
        const box = chipsBoundingBox(waysBoxRef.current);
        const scale = latest.current.toCss;
        return box ? { left: box.left / scale, top: box.top / scale, right: box.right / scale, bottom: box.bottom / scale } : null;
      },
    });
    tracker.current = ways;
    const toArea = (event: PointerEvent): Point => ({ x: event.clientX / latest.current.toCss, y: event.clientY / latest.current.toCss });
    const onMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch" && event.buttons === 0) return;
      see.current(toArea(event), event.buttons !== 0);
    };
    // 운영체제에서 커서를 읽어 오는 동안에는 그쪽이 떠남을 알린다.
    const onLeave = (): void => { if (!external.current) see.current(null, false); };
    const onDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && (waysBoxRef.current?.contains(event.target) || bodyRef.current?.contains(event.target))) return;
      ways.close();
    };
    const onUp = (): void => ways.release();
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { capture: true });
    window.addEventListener("pointerup", onUp);
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown, { capture: true });
      window.removeEventListener("pointerup", onUp);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      ways.dispose();
      tracker.current = null;
      latest.current.callbacks.onPointerPassthroughChange?.(true);
    };
  }, []);

  useLayoutEffect(() => {
    handleRef.current = {
      syncExternalPointer(pointer) {
        external.current = pointer !== null;
        // 누르거나 끄는 동안에는 붙든 커서가 자리를 정한다.
        if (!held.current) see.current(pointer, false);
      },
      refreshAvatars: () => refresh.current(),
      standing: () => stood.current,
    };
    return () => { handleRef.current = null; };
  }, [handleRef]);

  const tell = (type: "press" | "toggle-chat" | "console"): void => {
    tracker.current?.close(true);
    callbacks.onTalk({ type }, latest.current.anchor);
  };

  // ── 끌기와 누르기 ──
  const held = useRef<{ readonly pointerId: number; readonly down: Point; readonly grip: Point; moved: boolean } | null>(null);
  const letGo = (): void => {
    held.current = null;
    setDrag(null);
  };
  useEffect(() => {
    window.addEventListener("blur", letGo);
    return () => window.removeEventListener("blur", letGo);
  }, []);
  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0 || flying) return;
    const { pointerId } = event;
    const point = { x: event.clientX / toCss, y: event.clientY / toCss };
    held.current = { pointerId, down: point, grip: { x: at.x - point.x, y: at.y - point.y }, moved: false };
    event.currentTarget.setPointerCapture(pointerId);
    // 길게 눌러 편 손을 떼는 것은 누른 것이 아니다.
    tracker.current?.press(point, event.pointerType === "touch", letGo);
  };
  const onPointerMove = (event: React.PointerEvent): void => {
    const grab = held.current;
    if (!grab || event.pointerId !== grab.pointerId) return;
    const point = { x: event.clientX / toCss, y: event.clientY / toCss };
    if (!grab.moved && Math.hypot(point.x - grab.down.x, point.y - grab.down.y) < COMPANION_DRAG_THRESHOLD_PX) return;
    grab.moved = true;
    setDrag(inArea({ x: point.x + grab.grip.x, y: point.y + grab.grip.y }));
  };
  const onPointerUp = (event: React.PointerEvent): void => {
    const grab = held.current;
    if (!grab || event.pointerId !== grab.pointerId) return;
    held.current = null;
    if (!grab.moved) {
      tell("press");
      return;
    }
    const dropped = inArea({ x: event.clientX / toCss + grab.grip.x, y: event.clientY / toCss + grab.grip.y });
    const next = { xRatio: dropped.x / workArea.width, yRatio: dropped.y / workArea.height };
    setPosition(next);
    setDrag(null);
    callbacks.onPositionChange(next);
  };

  // ── 메뉴 ──
  const onContextMenu = (event: React.MouseEvent): void => {
    event.preventDefault();
    if (flying || drag) return;
    tracker.current?.close(true);
    setMenu(computeContextMenuPosition({
      actorX: at.x * toCss, actorY: at.y * toCss, clickX: event.clientX, clickY: event.clientY,
      menuWidth: MENU_WIDTH_PX, menuHeight: MENU_HEIGHT_PX, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
    }));
  };
  const menuOpen = menu !== null;
  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (): void => setMenu(null);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onDown = (event: PointerEvent): void => { if (!(event.target instanceof Node && menuRef.current?.contains(event.target))) close(); };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("pointerdown", onDown, { capture: true });
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("pointerdown", onDown, { capture: true });
      window.removeEventListener("blur", close);
    };
  }, [menuOpen]);
  // 창이 얼굴 둘레만 받는 동안 바깥 누름은 뒤 앱으로 간다. 펴 둔 것이 있을 때만 단추를 살핀다.
  useEffect(() => {
    const pressed = latest.current.callbacks.isPointerPressed;
    if (!pressed || (!menuOpen && !waysOpen)) return undefined;
    let stopped = false;
    const overControl = (): boolean => surfaceRef.current?.parentElement?.querySelector("[role=menu]:hover, [data-companion-hit]:hover, :active") != null;
    const timer = window.setInterval(() => {
      if (overControl()) return;
      void pressed().then((down) => {
        if (!down || stopped || overControl()) return;
        setMenu(null);
        tracker.current?.close();
      }).catch(() => {});
    }, 40);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [menuOpen, waysOpen]);

  // ── 사이드바와 바탕화면 사이 ──
  const hop = useRef<AvatarHopHandle | null>(null);
  useEffect(() => () => hop.current?.dispose(), []);
  useLayoutEffect(() => {
    const element = flightRef.current;
    if (!element || !drawn) return undefined;
    if (!flight) {
      hop.current?.dispose();
      hop.current = null;
      element.style.opacity = "";
      return undefined;
    }
    const { seq, way } = flight;
    const tellFlight = (phase: "drawn" | "landed"): void => latest.current.callbacks.onSeatFlight?.({ seq, phase });
    const css = ({ x, y, size: wide }: AvatarHopSpot): AvatarHopSpot => ({ x: x * latest.current.toCss, y: y * latest.current.toCss, size: wide * latest.current.toCss });
    const readHome = (): AvatarHopSpot => css({ x: latest.current.at.x, y: latest.current.at.y + latest.current.foot, size: latest.current.size });
    const readSeat = (): AvatarHopSpot => css(latest.current.flight?.seat ?? flight.seat);
    const go = (): void => hop.current?.start({
      to: way === "in" ? readSeat : readHome,
      kind: way === "in" ? "hop" : "fold",
      rest: "hold",
      maxStepMs: FLIGHT_MAX_STEP_MS,
      onDone: ({ outcome }) => { if (outcome === "arrived") tellFlight("landed"); },
    });
    if (hop.current || way === "in") {
      // 가던 길에 방향을 바꾸거나, 서 있던 자리에서 떠난다.
      hop.current ??= createAvatarHop(element, { base: readHome });
      go();
      return undefined;
    }
    // 사이드바의 얼굴과 같은 자리에 겹쳐 선 뒤에 그쪽을 흐리고 떠난다.
    hop.current = createAvatarHop(element, { base: readHome });
    hop.current.start({ from: readSeat, to: () => null, rest: "hold", reducedMotion: false });
    let cancel = waitPresentedThen(element, () => {
      tellFlight("drawn");
      cancel = waitAnimationFrames(DRAWN_DELAY_FRAMES, go);
    });
    return () => cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 가는 동안 바뀐 자리(`seat`)는 매 장 다시 읽는다.
  }, [drawn, flight?.seq, flight?.way]);

  const chipsEnabled = !flying && !drag && !menu;
  const hoveredChips = useLingering(chipsEnabled && hovered, () => {
    const point = lastPoint.current;
    return point === null
      ? overChip.current
      : isOverHitTarget(surfaceRef.current, point, latest.current.workArea, ".companion-admiral-chip[data-companion-hit]");
  });
  const chipsNear = hoveredChips || waysOpen;
  const chipAnchor = { x: anchor.x, y: Math.round(at.y + foot - size / 2), actorSize: size / 1.3 };
  const mark = computeOverlayMarkerLayout({
    xRatio: at.x / workArea.width, yRatio: (at.y + foot - size) / workArea.height, footYRatio: (at.y + foot) / workArea.height,
  }, workArea);
  const workChipSpot = placeWorkChip(chipAnchor, workArea, work.length, mark.edgeY === "below");
  const chipAvoidY: CompanionChipAvoidY | null = work.length > 0 && callbacks.onSidePanel && workChipSpot.beside
    ? { side: workChipSpot.x < 0 ? "left" : "right", top: chipAnchor.y + workChipSpot.y, bottom: chipAnchor.y + workChipSpot.y + WORK_CHIP_HEIGHT }
    : null;
  const chipsAt = placeCompanionChips({ width: workArea.width, height: workArea.height }, chipAnchor, state.leftPanel ?? 0, toCss, chipAvoidY);
  const chipHover = (hovering: boolean): void => {
    overChip.current = hovering;
    if (!external.current) {
      over.current = hovering;
      settlePointer.current();
    }
  };
  const hasSidePanel = Boolean(callbacks.onSidePanel);
  useLayoutEffect(() => {
    const seat = workChipRef.current;
    if (!seat) return;
    seat.style.transform = `translate(${chipAnchor.x * toCss}px, ${chipAnchor.y * toCss}px)`;
  }, [chipAnchor.x, chipAnchor.y, drawn, hasSidePanel, toCss]);

  const faces = useMemo(() => new Map(look?.faces.map((face) => [face.id, { ...face, outfit: face.outfit && portraitOutfit(face.outfit) }])), [look]);
  if (!look || hidden) return null;
  // 「가만히」와 배터리 멈춤은 걷기만 멈춘다. 부드럽게 단계에서는 움직임 줄이기 예외도 두지 않는다.
  const resting = (state.motion !== "smooth" && still) || state.paused === true;
  const showsName = hovered && !flying && !drag && !menu;
  const item = (action: string, label: string, run: () => void) => (
    <button type="button" role="menuitem" className="companion-overlay-menu-item" data-companion-menu-action={action} onClick={() => { setMenu(null); run(); }}><span>{label}</span></button>
  );
  return (
    <div
      className="companion-overlay-stage companion-room-stage"
      data-pointer-target="actor"
      data-companion-dragging={drag ? "true" : "false"}
      data-companion-flying={flying || undefined}
      data-companion-theme={theme}
      data-testid="companion-room"
    >
      <div ref={surfaceRef} className="companion-overlay-surface">
        <button
          ref={bodyRef}
          type="button"
          className="companion-room-body"
          {...(flying ? {} : { "data-companion-hit": "" })}
          data-glides={drag || still ? undefined : ""}
          aria-label={state.unread ? t("companion.room.unread") : look.name}
          aria-haspopup="dialog"
          style={{ width: size * toCss, height: size * toCss, transform: `translate(${(at.x - size / 2) * toCss}px, ${(at.y + foot - size) * toCss}px)` }}
          // 쓰던 입력창이 초점을 잃지 않는다.
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={letGo}
          onContextMenu={onContextMenu}
          // 포인터는 위에서 처리한다. 여기에는 키보드로 누른 것만 온다.
          onClick={(event) => { if (event.detail === 0) tell("press"); }}
          onFocus={(event) => { if (!returningFocus.current && event.currentTarget.matches(":focus-visible")) tracker.current?.pin(); }}
          onKeyDown={(event) => {
            if (!waysOpen || event.nativeEvent.isComposing) return;
            if (event.key === "Escape") tracker.current?.close(true);
            else if (event.key.startsWith("Arrow")) waysBoxRef.current?.querySelector("button")?.focus({ preventScroll: true });
            else return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <span ref={flightRef} className="companion-room-flight">
            <TaskforceFaces members={look.faces.map(({ id }) => id)} size={Math.round(size * toCss)} face={(id, px) => {
              const face = faces.get(id);
              return face ? <MongleAvatar key={id} base={face.base} tone={face.tone} role="commodore" state="idle" hat={face.hat} outfit={face.outfit} size={px} label="" decorative hideBadge placement={resting ? "transcript" : "live"} /> : null;
            }} />
            <span className="companion-room-dot" data-shown={state.unread || undefined} data-testid="companion-room-dot" aria-hidden="true" />
          </span>
        </button>
      </div>
      {showsName ? (
        <div className="companion-overlay-markers">
          <div className="companion-overlay-marker" data-companion-hovered="true" data-edge-x={mark.edgeX} data-edge-y={mark.edgeY} style={mark.style}>
            <span className="companion-overlay-nametag" aria-hidden="true">
              <span className="companion-overlay-nametag-text">{state.offline ? t("companion.commodore.offline") : look.name}</span>
            </span>
          </div>
        </div>
      ) : null}
      {callbacks.onSidePanel && (
        <CompanionWorkChip
          ref={workChipRef}
          kinds={!flying && !drag ? work : NO_WORK}
          open={state.workOpen === true}
          offset={{ x: workChipSpot.x * toCss, y: workChipSpot.y * toCss }}
          accent={taskforceAccent}
          label={t("companion.work.open", { name: look.name, kinds: work.map((kind) => t(`companion.work.${kind}`)).join(", ") })}
          onPress={() => {
            tracker.current?.close(true);
            callbacks.onSidePanel?.();
          }}
          onHover={chipHover}
        />
      )}
      <CompanionAdmiralChips
        shown={chipsEnabled}
        open={state.openChips ?? NO_CHIPS}
        near={chipsNear}
        at={chipsAt}
        accent={taskforceAccent}
        groupLabel={t("companion.ways.aria")}
        labels={companionChipLabels(t)}
        groupRef={waysBoxRef}
        onPress={(id) => {
          if (id === "chat") {
            tell("toggle-chat");
            return;
          }
          tracker.current?.close(true);
          callbacks.onChip?.(id, latest.current.anchor);
        }}
        onHover={chipHover}
        onLeave={() => {
          tracker.current?.close(true);
          returningFocus.current = true;
          bodyRef.current?.focus({ preventScroll: true });
          returningFocus.current = false;
        }}
      />
      {menu ? (
        <div ref={menuRef} className="companion-overlay-context-menu companion-room-menu" role="menu" aria-label={t("companion.menu.aria")} style={{ left: menu.leftPx, top: menu.topPx, width: MENU_WIDTH_PX }}>
          <div className="companion-overlay-menu-header">{look.name}</div>
          {item("return", t("companion.commodore.return"), onReturn)}
        </div>
      ) : null}
    </div>
  );
}

export function mountCompanionRoom(
  container: HTMLElement,
  initialState: CompanionRoomMountState,
  options: CompanionRoomMountOptions,
): Pick<CompanionOverlayMountHandle, "update" | "invalidateAppearance" | "syncExternalPointer" | "getStandingPoint" | "getChipHeight" | "unmount"> {
  const root = createRoot(container);
  const handleRef: { current: StageHandle | null } = { current: null };
  let state = initialState;
  const render = (): void => root.render(<CompanionRoomStage {...state} {...options} handleRef={handleRef} />);
  render();
  return {
    update(patch) {
      state = { ...state, ...patch };
      render();
    },
    invalidateAppearance(kind: CompanionAppearanceInvalidationKind) { if (kind === "avatars") handleRef.current?.refreshAvatars(); },
    syncExternalPointer(pointer) { handleRef.current?.syncExternalPointer(pointer); },
    getStandingPoint: () => handleRef.current?.standing() ?? null,
    getChipHeight: () => container.querySelector(".companion-work-chip-seat .companion-work-chip[data-on]") ? WORK_CHIP_HEIGHT + 18 : 0,
    unmount() { root.unmount(); },
  };
}
