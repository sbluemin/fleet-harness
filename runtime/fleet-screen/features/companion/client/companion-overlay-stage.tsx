import { admiralAccent } from "../../admiral/client/admiral-accent.js";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { CompanionAdmiralChips, chipsBoundingBox } from "./companion-admiral-chips.js";
import { CompanionWorkChip, placeWorkChip, WORK_CHIP_HEIGHT } from "./companion-work-chip.js";
import type { CompanionWorkKind } from "./companion-work.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  DEFAULT_AVATAR_FUZZ,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/commodore/shared/avatars";
import {
  DEFAULT_CONSOLE_MOTION_LEVEL,
  type ConsoleMotionLevel,
} from "@fleet-console/protocol/features/settings/shared/motion";

import {
  type AdmiralTalk,
  type AdmiralTalkEvent,
  type AdmiralTalkForm,
} from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { computeAdmiralChips, computeCompanionChatChip, type AdmiralChipId, type CompanionChipAvoidY } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { CompanionBounds, CompanionPlacementAnchor } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";

import "./companion-overlay.css";
import {
  COMPANION_MAX_ACTOR_SIZE,
  COMPANION_MIN_ACTOR_SIZE,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type CompanionActorSize,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatRequest,
  type CompanionConnectionDescriptor,
  type CompanionFinishedWork,
  type CompanionDisplayDescriptor,
  type CompanionHostTransport,
  type CompanionMotionMode,
  type CompanionOverlayHostCallbacks,
  type CompanionNotice,
  type CompanionOverlayMarker,
  type CompanionRenderPerfStats,
  type CompanionSavedPosition,
  type CompanionWorkArea,
} from "../shared/companion-types.js";
import { createCompanion3dRuntime, type Companion3dRuntimeHandle, type CompanionActorProjection } from "./companion-3d-runtime.js";
import {
  resolveCompanionActorSizePx,
  resolveCompanionMaxActorSizePx,
  type CompanionOpenEdges,
  type CompanionRoamConfig,
} from "./companion-roam-simulation.js";
import { createCompanionAdmiralSource, type CompanionAdmiralSource } from "./companion-admiral-source.js";
import { createCompanionCommodoreSource, type CommodoreFeeds } from "./companion-commodore-source.js";
import type { AdmiralSpeech } from "./admiral-speech.js";
import { admiralReplyText, admiralSummaryLines } from "../../admiral/client/admiral-summary-line.js";
import { createAvatarHop, type AvatarHopHandle, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";
import { DRAWN_DELAY_FRAMES, floatingAdmiralHopSpot, waitAnimationFrames, waitPresentedThen } from "../../admiral/client/admiral-avatar-paint.js";
import { AdmiralBerth, readAdmiralBerth, type AdmiralBerthPlan } from "./admiral-berth.js";
import { createAdmiralWaysTracker, type AdmiralWaysTracker } from "./admiral-ways.js";
import { AdmiralWords, computeFinishedLift } from "./admiral-words.js";
import { WorldIcon } from "../../the-world/client/surfaces/world-icons.js";
import { CompanionFinishedMark, CompanionFinishedText, CompanionNoticeBadges, CompanionNoticeList } from "./companion-notice-view.js";
import { getCompanionCommodoreT, getCompanionT, resolveCompanionLocale } from "./i18n.js";
import { useFinishedWork } from "./use-finished-work.js";

const OVERLAY_MARKER_EDGE_MARGIN_PX = 8;
const OVERLAY_MARKER_EDGE_ALIGN_ZONE_PX = 76;
const OVERLAY_MARKER_EDGE_RATIO_ZONE = 0.08;
const OVERLAY_MARKER_HEAD_ANCHOR_OFFSET_PX = 14;
const OVERLAY_MARKER_TOP_FLIP_ZONE_PX = 54;
/** 두 줄 글과 배지가 함께 들어가는 높이. */
const OVERLAY_MARKER_TALL_TOP_FLIP_ZONE_PX = 76;
const OVERLAY_MARKER_TOP_FLIP_RATIO_ZONE = 0.07;
const OVERLAY_MARKER_ABOVE_MIN_TOP_PX = 26;
const OVERLAY_MARKER_BELOW_BOTTOM_RESERVE_PX = 28;
const NOTICE_LIST_CLOSE_DELAY_MS = 180;
/** 말을 건넨 커서가 제독을 떠났다고 보는 시간. */
const LINGER_MS = 400;
const NO_WORK: readonly CompanionWorkKind[] = [];
const NO_OFFSET = { x: 0, y: 0 } as const;
const toneAccent = (tone: IdentityTone): CSSProperties => ({ "--conversation-accent": `var(--id-${tone})`, "--conversation-accent-body": `var(--mongle-${tone})` } as CSSProperties);
/** 위임이 끝나고 3.5초 뒤 제독이 보고를 쓰며 잠깐 일하는 모습으로 돌아간다. 그 전에 띄우면 깜빡인다. */
const REPORT_READY_DELAY_MS = 5_000;
/** 비켜야 할 자리(입력창, 말풍선)가 새로 생겼는지 살피는 간격. */
const KEEP_OUT_CHECK_MS = 1_200;
const CONTEXT_MENU_ESTIMATED_WIDTH_PX = 248;
const CONTEXT_MENU_ESTIMATED_HEIGHT_PX = 316;
const SUBMENU_ESTIMATED_WIDTH_PX = 248;
const SUBMENU_ESTIMATED_HEIGHT_PX = 100;
const SUBMENU_GAP_PX = 4;
const SUBMENU_HOVER_CLICK_DEBOUNCE_MS = 400;
const CONTEXT_MENU_EDGE_MARGIN_PX = 10;
/** 메뉴에서 최대 크기로 키워도 몸이 메뉴에 가려지지 않는 거리. */
const CONTEXT_MENU_ACTOR_CLEARANCE_PX = 58;

export function computeSubmenuPosition(params: {
  readonly menuLeft: number;
  readonly menuTop: number;
  readonly menuWidth: number;
  readonly triggerTop: number;
  readonly submenuWidth: number;
  readonly submenuHeight: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
}): { readonly leftPx: number; readonly topPx: number } {
  const margin = CONTEXT_MENU_EDGE_MARGIN_PX;
  const gap = SUBMENU_GAP_PX;
  const stageW = Math.max(1, params.stageWidth);
  const stageH = Math.max(1, params.stageHeight);
  const subW = Math.max(180, Math.ceil(params.submenuWidth));
  const subH = Math.max(100, Math.ceil(params.submenuHeight));
  const rightLeft = params.menuLeft + params.menuWidth + gap;
  const leftLeft = params.menuLeft - subW - gap;
  const preferRight = rightLeft + subW + margin <= stageW;
  const rawLeft = preferRight
    ? rightLeft
    : (leftLeft >= margin ? leftLeft : stageW - subW - margin);
  const clampedLeft = Math.max(margin, Math.min(Math.max(margin, stageW - subW - margin), Math.round(rawLeft)));
  const rawTop = params.triggerTop - 6;
  const clampedTop = Math.max(margin, Math.min(Math.max(margin, stageH - subH - margin), Math.round(rawTop)));
  return { leftPx: clampedLeft, topPx: clampedTop };
}

export function computeContextMenuPosition(params: {
  readonly actorX: number;
  readonly actorY: number;
  readonly clickX: number;
  readonly clickY: number;
  readonly menuWidth: number;
  readonly menuHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}): { readonly leftPx: number; readonly topPx: number } {
  const margin = CONTEXT_MENU_EDGE_MARGIN_PX;
  const maxLeft = Math.max(margin, params.viewportWidth - params.menuWidth - margin);
  const maxTop = Math.max(margin, params.viewportHeight - params.menuHeight - margin);
  const clampLeft = (v: number): number => Math.max(margin, Math.min(maxLeft, Math.round(v)));
  const clampTop = (v: number): number => Math.max(margin, Math.min(maxTop, Math.round(v)));

  const ax0 = params.actorX - CONTEXT_MENU_ACTOR_CLEARANCE_PX;
  const ax1 = params.actorX + CONTEXT_MENU_ACTOR_CLEARANCE_PX;
  const ay0 = params.actorY - CONTEXT_MENU_ACTOR_CLEARANCE_PX;
  const ay1 = params.actorY + CONTEXT_MENU_ACTOR_CLEARANCE_PX;

  // 액터 본체를 가리지 않는 우·좌·상·하 후보 중 뷰포트 안에서 겹침이 0이고 클릭 지점에 가장 가까운 위치를 선택한다.
  const candidates: readonly { readonly left: number; readonly top: number }[] = [
    { left: clampLeft(ax1 + 8), top: clampTop(params.clickY - params.menuHeight * 0.25) },
    { left: clampLeft(ax0 - params.menuWidth - 8), top: clampTop(params.clickY - params.menuHeight * 0.25) },
    { left: clampLeft(params.actorX - params.menuWidth / 2), top: clampTop(ay0 - params.menuHeight - 8) },
    { left: clampLeft(params.actorX - params.menuWidth / 2), top: clampTop(ay1 + 8) },
  ];

  let best = candidates[0]!;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    const ix = Math.max(0, Math.min(cand.left + params.menuWidth, ax1) - Math.max(cand.left, ax0));
    const iy = Math.max(0, Math.min(cand.top + params.menuHeight, ay1) - Math.max(cand.top, ay0));
    const overlapArea = ix * iy;
    const dist = Math.hypot(cand.left - params.clickX, cand.top - params.clickY);
    const score = overlapArea * 100 + dist;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return { leftPx: best.left, topPx: best.top };
}

export interface CompanionOverlayMarkerLayout {
  readonly edgeX: "left" | "center" | "right";
  readonly edgeY: "above" | "below";
  readonly style: CSSProperties;
}

/**
 * 화면 가장자리에서도 이름표와 배지가 뷰포트 밖으로 잘리지 않도록
 * 정렬 축과 안전 여백을 계산한다.
 */
export function computeOverlayMarkerLayout(
  marker: Pick<CompanionOverlayMarker, "xRatio" | "yRatio" | "footYRatio">,
  workArea: Pick<CompanionWorkArea, "width" | "height">,
  tall = false,
): CompanionOverlayMarkerLayout {
  const width = Math.max(1, workArea.width);
  const height = Math.max(1, workArea.height);
  const clampedXRatio = Math.min(1, Math.max(0, marker.xRatio));
  const clampedYRatio = Math.min(1, Math.max(0, marker.yRatio));
  const xPx = clampedXRatio * width;
  const yPx = clampedYRatio * height;

  let edgeX: "left" | "center" | "right" = "center";
  if (xPx < OVERLAY_MARKER_EDGE_ALIGN_ZONE_PX || clampedXRatio < OVERLAY_MARKER_EDGE_RATIO_ZONE) {
    edgeX = "left";
  } else if (xPx > width - OVERLAY_MARKER_EDGE_ALIGN_ZONE_PX || clampedXRatio > 1 - OVERLAY_MARKER_EDGE_RATIO_ZONE) {
    edgeX = "right";
  }

  const edgeY: "above" | "below" = (yPx < (tall ? OVERLAY_MARKER_TALL_TOP_FLIP_ZONE_PX : OVERLAY_MARKER_TOP_FLIP_ZONE_PX) || clampedYRatio < OVERLAY_MARKER_TOP_FLIP_RATIO_ZONE)
    ? "below"
    : "above";

  const horizontalStyle: CSSProperties = edgeX === "left"
    ? { left: `max(${OVERLAY_MARKER_EDGE_MARGIN_PX}px, calc(${clampedXRatio * 100}% - ${OVERLAY_MARKER_HEAD_ANCHOR_OFFSET_PX}px))` }
    : edgeX === "right"
      ? { right: `max(${OVERLAY_MARKER_EDGE_MARGIN_PX}px, calc(${(1 - clampedXRatio) * 100}% - ${OVERLAY_MARKER_HEAD_ANCHOR_OFFSET_PX}px))` }
      : { left: `${clampedXRatio * 100}%` };

  const verticalStyle: CSSProperties = edgeY === "below"
    ? {
        top: `clamp(${OVERLAY_MARKER_EDGE_MARGIN_PX}px, ${marker.footYRatio * 100}%, calc(100% - ${OVERLAY_MARKER_BELOW_BOTTOM_RESERVE_PX}px))`,
      }
    : {
        top: `clamp(${OVERLAY_MARKER_ABOVE_MIN_TOP_PX}px, ${clampedYRatio * 100}%, calc(100% - ${OVERLAY_MARKER_EDGE_MARGIN_PX}px))`,
      };

  return {
    edgeX,
    edgeY,
    style: {
      ...horizontalStyle,
      ...verticalStyle,
    },
  };
}

/** 자리와 크기를 같은 비율로 바꾼다. */
const scaled = <T extends object>(box: T, by: number): T =>
  Object.fromEntries(Object.entries(box).map(([key, value]) => [key, typeof value === "number" ? value * by : value])) as T;

/** 이보다 깊이 들어가야 다른 모니터로 넘긴다. 경계에서 떨리는 손에 창이 오가지 않는다. */
const DISPLAY_CROSS_PX = 8;
/** 배율이 다른 모니터는 좌표를 반올림하며 몇 픽셀 벌어질 수 있다. */
const DISPLAY_GAP_PX = 4;
/** 창이 옮겨 가는 동안 손가락이 한 번에 이보다 멀리 뛰면 창의 자리를 잘못 짚은 것이다. */
const TOUCH_JUMP_PX = 400;
/** 새 작업 영역이 화면에 오르기를 기다리는 한도(프레임). */
const DISPLAY_SETTLE_FRAMES = 12;

/** 지금 모니터의 변 가운데 다른 모니터와 맞닿은 것. */
function findOpenEdges(displays: readonly CompanionDisplayDescriptor[] | undefined): CompanionOpenEdges {
  const from = displays?.find((display) => display.active)?.bounds;
  const touches = (test: (to: NonNullable<CompanionDisplayDescriptor["bounds"]>, from: NonNullable<CompanionDisplayDescriptor["bounds"]>) => boolean): boolean =>
    from !== undefined && displays!.some(({ active, bounds }) => !active && bounds !== undefined && test(bounds, from));
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= DISPLAY_GAP_PX;
  const besideX = (a: { x: number; width: number }, b: { x: number; width: number }): boolean => a.x < b.x + b.width && b.x < a.x + a.width;
  const besideY = (a: { y: number; height: number }, b: { y: number; height: number }): boolean => a.y < b.y + b.height && b.y < a.y + a.height;
  return {
    left: touches((to, at) => near(to.x + to.width, at.x) && besideY(to, at)),
    right: touches((to, at) => near(at.x + at.width, to.x) && besideY(to, at)),
    top: touches((to, at) => near(to.y + to.height, at.y) && besideX(to, at)),
    bottom: touches((to, at) => near(at.y + at.height, to.y) && besideX(to, at)),
  };
}

/** 화면 좌표의 커서가 넘어간 다른 모니터. */
function findCrossedDisplay(displays: readonly CompanionDisplayDescriptor[] | undefined, x: number, y: number): number | null {
  const from = displays?.find((display) => display.active)?.bounds;
  if (!from) return null;
  const past = Math.max(from.x - x, x - (from.x + from.width), from.y - y, y - (from.y + from.height));
  if (past < DISPLAY_CROSS_PX) return null;
  return displays!.find(({ active, bounds }) => !active && bounds !== undefined
    && x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height)?.id ?? null;
}

/** 작업 영역 좌표의 커서가 배지나 목록 위에 있는가. */
export function isOverHitTarget(
  surface: Element | null,
  pointer: { readonly x: number; readonly y: number } | null,
  workArea: Pick<CompanionWorkArea, "width" | "height">,
  selector = "[data-companion-hit]",
): boolean {
  const area = surface?.getBoundingClientRect();
  if (!surface?.parentElement || pointer === null || !area?.width || !area.height) return false;
  const x = area.left + (pointer.x * area.width) / workArea.width;
  const y = area.top + (pointer.y * area.height) / workArea.height;
  return [...surface.parentElement.querySelectorAll(selector)].some((target) => {
    const r = target.getBoundingClientRect();
    return x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 3 && y <= r.bottom + 3;
  });
}

/** 커서가 제독을 떠난 뒤에도 곁의 칩을 잠깐 남긴다. 몸에서 칩으로 건너가는 사이에는 뒤 앱이 커서를 받아 아무 알림도 오지 않는다. */
const CHIPS_LINGER_MS = 450;

/** `near`가 끝나도 커서가 `isOver`에 있는 동안과, 거기서 떠난 뒤 잠깐은 참으로 남는다. */
export function useLingering(near: boolean, isOver: () => boolean): boolean {
  const [lingers, setLingers] = useState(near);
  if (near && !lingers) setLingers(true);
  const over = useRef(isOver);
  over.current = isOver;
  useEffect(() => {
    if (near || !lingers) return undefined;
    let left = performance.now();
    const timer = window.setInterval(() => {
      if (over.current()) left = performance.now();
      else if (performance.now() - left >= CHIPS_LINGER_MS) setLingers(false);
    }, 90);
    return () => window.clearInterval(timer);
  }, [lingers, near]);
  return near || lingers;
}

/** 호스트나 운영체제가 움직임을 줄였는가. */
export function useReducedMotion(reduced: boolean): boolean {
  const query = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const system = useSyncExternalStore(
    (listener) => {
      query?.addEventListener("change", listener);
      return () => query?.removeEventListener("change", listener);
    },
    () => query?.matches === true,
  );
  return reduced || system;
}

/** 제독에게서 고른 것을 공용 규칙이 아는 일로 옮긴다. */
function toTalkEvent({ notice, openMode, openAsk }: CompanionChatRequest): AdmiralTalkEvent {
  // 제독 자신의 오류는 고를 소식이 따로 없어 대화에서 본다.
  if (notice && notice.id !== "admiral") return { type: "pick", notice };
  if (notice || openMode) return { type: "chat", mode: openMode ?? "chat", openAsk };
  return { type: "press" };
}

const sameAnchor = (a: CompanionPlacementAnchor | null, b: CompanionPlacementAnchor, slackY: number): boolean =>
  a !== null && Math.abs(a.x - b.x) <= 5 && Math.abs(a.y - b.y) <= slackY && Math.abs((a.actorSize ?? 0) - (b.actorSize ?? 0)) <= 1;

interface OverlayContextMenuState {
  readonly clickX: number;
  readonly clickY: number;
  readonly actorX: number;
  readonly actorY: number;
  readonly leftPx: number;
  readonly topPx: number;
}

export interface CompanionOverlayMountState {
  readonly homeConnectionId: string | null;
  /** 제독과 소식을 보일 서버. 없으면 집 서버다. */
  readonly serverConnectionId?: string | null | undefined;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  /** 제독이 입안의 갑판에 함께 서 있다. 여기서는 몸을 내리고 소식만 계속 듣는다. */
  readonly onDeck?: boolean | undefined;
  readonly paused?: boolean | undefined;
  readonly theme: "dark" | "light";
  readonly locale: string;
  /** 제독과 말하는 자리의 상태. 대화 창이 다른 앱 뒤에 있으면 호스트가 접힌 것으로 알린다. */
  readonly talk: AdmiralTalk;
  /**
   * 제독이 향하는 곳. 대화 창이 아직 그려지지 않아 `talk`를 접힌 것으로 알리는 쪽만 따로 주고, 없으면 `talk.form`이다.
   * 제독은 여기 남는 퀵 입력에만 인사하고, 떠날 때는 선 자세로 돌아온다.
   */
  readonly destination?: AdmiralTalkForm | undefined;
  /** 말풍선과 접은 입안이 설 영역. 오른쪽 패널이 열렸을 때만 좁혀 준다. 없으면 `workArea` 전체다. */
  readonly bubbleArea?: CompanionWorkArea | undefined;
  /** 퀵 입력이 차지한 자리. 작업 영역 왼쪽 위에서 잰다. */
  readonly quickBounds?: CompanionBounds | null | undefined;
  /** 퀵 입력 카드와 위 말풍선까지 합친 자리. 완료 두 줄이 말풍선을 덮지 않게 비켜 선다. */
  readonly quickOccupied?: CompanionBounds | null | undefined;
  /** 접힌 퀵 입력의 카드가 다른 창에 아직 남아 있다. 말은 그 자리에서 기다린다. */
  readonly folding?: boolean | undefined;
  /** 입안의 갑판을 끌어 옮긴 자리. 갑판이 걷히면 제독이 여기에 선다. */
  readonly placed?: CompanionPlacementAnchor | null | undefined;
  /** 채팅과 바탕화면 사이를 오가는 중이다. 제독이 채팅 안의 자리(`seat`)에서 나오거나(`out`) 그리로 간다(`in`). */
  readonly flight?: CompanionSeatFlight | null | undefined;
  /** 사람이 마지막으로 놓은 자리. 처음 띄울 때만 쓴다. */
  readonly initialPosition?: CompanionSavedPosition | undefined;
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  readonly motion?: ConsoleMotionLevel | undefined;
  readonly batteryStillActive?: boolean | undefined;
  /**
   * 포인터를 받는 곳. `surface`는 화면 전체를 덮는 투명 창이라 빈자리의 클릭을 창이 통과시킨다.
   * `actor`는 다른 화면 위에 얹힌 자리라 제독의 몸(단추)과 배지, 메뉴만 받는다.
   */
  readonly pointerTarget?: "surface" | "actor" | undefined;
  /** 메뉴에 둘 켜고 끄는 설정. 이 자리에서 뜻이 없는 것은 뺀다. */
  readonly menuToggles?: readonly CompanionMenuToggle[] | undefined;
  /** 콘솔의 가벼운 모션처럼 호스트가 움직임을 줄였다. 운영체제의 동작 줄이기와 똑같이 선다. */
  readonly reducedMotion?: boolean | undefined;
  /** 솜결을 호스트가 정할 때만 준다. 없으면 집 서버의 설정을 읽는다. */
  readonly avatarFuzz?: number | undefined;
  /** 꺼낸 사령관의 서버가 끊겼다. 이름표에 적는다. */
  readonly offline?: boolean | undefined;
  /** 꺼낸 단체방에 읽지 않은 답이 있다. */
  readonly unread?: boolean | undefined;
  /** 오른쪽 끝에 켜 둔 패널. `own`이면 이 캐릭터의 것이고, `left`는 작업 영역에서 잰 패널의 왼쪽 끝이다. */
  readonly sidePanel?: { readonly own: boolean; readonly left: number } | null | undefined;
  /** 콘솔·플로우처럼 비켜 서야 할 영역이 바뀔 때마다 달라지는 열쇠. */
  readonly avoidKey?: string | undefined;
  /** 왼쪽에 펴 둔 칸의 오른쪽 끝. 작업 영역 왼쪽 위에서 재고, 접혀 있으면 0이다. */
  readonly leftPanel?: number | undefined;
  /** 펴 둔 목록과 플로우. 제독 곁의 그 칩이 활성 색이 된다. */
  readonly openChips?: Readonly<Partial<Record<AdmiralChipId, boolean>>> | undefined;
}

/** 이 무대에 제독 대신 서는 사령관. 처음 띄울 때 정하고 바꾸지 않는다. */
export interface CompanionStageCommodore {
  readonly connectionId: string;
  readonly commodoreId: string;
  readonly feeds: CommodoreFeeds;
  /** 메뉴에서 사이드바로 돌려보낸다. */
  readonly onReturn: () => void;
  /** 서버에 이 사령관이 더는 없다. */
  readonly onGone: () => void;
}

export interface CompanionSeatFlight {
  readonly seq: number;
  readonly way: "out" | "in";
  /** 작업 영역에서 잰 발 중앙과 크기. */
  readonly seat: AvatarHopSpot;
}

const NO_CHIPS: Readonly<Partial<Record<AdmiralChipId, boolean>>> = {};
const ADMIRAL_ALL_CHIPS: readonly AdmiralChipId[] = ["chat", "list", "flow", "console"];
const CHAT_ONLY_CHIPS: readonly AdmiralChipId[] = ["chat"];

/** 제독이 선 자세로 돌아왔다는 소식을 기다리는 한도. */
const FLIGHT_STAND_LIMIT_MS = 300;
/** 화면이 한 장 멈칫해도 궤적이 건너뛰지 않게 한다. 채팅을 여닫는 이동과 같다. */
const FLIGHT_MAX_STEP_MS = 34;

export type CompanionMenuToggle = "stillOnBattery" | "hideOnFullScreen";
const ALL_MENU_TOGGLES: readonly CompanionMenuToggle[] = ["stillOnBattery", "hideOnFullScreen"];

export interface CompanionOverlayStageProps extends CompanionOverlayMountState, CompanionOverlayMountOptions {
  readonly onSourceReady?: ((source: CompanionAdmiralSource | null) => void) | undefined;
}

export function CompanionOverlayStage(props: CompanionOverlayStageProps) {
  const {
    homeConnectionId,
    serverConnectionId = null,
    connections,
    displays,
    workArea,
    bubbleArea = props.sidePanel ? { ...workArea, width: props.sidePanel.left } : workArea,
    paused = false,
    theme,
    locale,
    talk,
    quickBounds = null,
    quickOccupied = null,
    folding = false,
    behaviorPreferences,
    motion: propMotion,
    batteryStillActive = false,
    pointerTarget = "surface",
    menuToggles = ALL_MENU_TOGGLES,
    avatarFuzz,
    reducedMotion = false,
    callbacks,
  } = props;
  const visible = props.visible && !props.onDeck;
  const flight = props.flight ?? null;
  const flying = flight !== null;
  const { commodore } = props;
  const [commodoreName, setCommodoreName] = useState("");
  const [work, setWork] = useState<readonly CompanionWorkKind[]>([]);
  const [tone, setTone] = useState<IdentityTone | null>(null);
  const workChipRef = useRef<HTMLDivElement | null>(null);
  const lastHitRef = useRef<CompanionActorProjection | null>(null);
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  const t = useMemo(() => commodore ? getCompanionCommodoreT(locale, commodoreName) : getCompanionT(locale), [commodore, commodoreName, locale]);
  const still = useReducedMotion(reducedMotion);
  const chatOpen = talk.form !== "away";
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** 포인터를 받는 면. 캔버스는 이 안에서 제독을 따라다닌다. */
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  /** 채팅과 오가는 동안 제독의 그림만 옮긴다. */
  const flightRef = useRef<HTMLDivElement | null>(null);
  const flightHop = useRef<AvatarHopHandle | null>(null);
  const flightStood = useRef<(() => void) | null>(null);
  /** 나오려다 아직 채팅의 자리에 있다. */
  const flightAtSeat = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  /** `actor`일 때 제독의 몸을 덮는 단추. */
  const hitRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const displayTriggerRef = useRef<HTMLButtonElement | null>(null);
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  /** 모니터를 넘나드는 끌기에서 지금 작업 영역으로 잰 커서. */
  const readDragPointer = useRef<() => { readonly x: number; readonly y: number } | null>(() => null);
  const sourceRef = useRef<CompanionAdmiralSource | null>(null);
  const initialPropsRef = useRef(props);
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;

  const [localPreferences, setLocalPreferences] = useState<CompanionBehaviorPreferences>(
    () => behaviorPreferences ?? DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  );
  useEffect(() => {
    if (behaviorPreferences) setLocalPreferences(behaviorPreferences);
  }, [behaviorPreferences]);
  const [localMotion, setLocalMotion] = useState<ConsoleMotionLevel>(
    () => propMotion ?? DEFAULT_CONSOLE_MOTION_LEVEL,
  );
  useEffect(() => {
    if (propMotion !== undefined) setLocalMotion(propMotion);
  }, [propMotion]);
  const motion = propMotion ?? localMotion;
  const savedPreferences = behaviorPreferences ?? localPreferences;
  /** 슬라이더를 끄는 동안의 크기. 바로 보여 주고, 손을 뗄 때 한 번만 저장한다. */
  const [sizeDraft, setSizeDraft] = useState<number | null>(null);
  useEffect(() => setSizeDraft(null), [savedPreferences.actorSize]);
  const preferences = useMemo(
    () => sizeDraft === null ? savedPreferences : { ...savedPreferences, actorSize: sizeDraft },
    [savedPreferences, sizeDraft],
  );

  const applyPreferencesPatch = (patch: CompanionBehaviorPreferencesPatch): void => {
    const next: CompanionBehaviorPreferences = { ...preferences, ...patch };
    setLocalPreferences(next);
    runtimeRef.current?.setBehaviorPreferences(next);
    callbacks?.onPreferencesChange?.(patch);
  };

  const applyMotion = (next: ConsoleMotionLevel): void => {
    setLocalMotion(next);
    runtimeRef.current?.setMotion(next);
    callbacks?.onMotionChange?.(next);
  };

  const [isHoveringActor, setIsHoveringActor] = useState(false);
  const [isDraggingActor, setIsDraggingActor] = useState(false);
  const [marker, setMarker] = useState<CompanionOverlayMarker | null>(null);
  const [notices, setNotices] = useState<readonly CompanionNotice[]>([]);
  /** 몸과 목록 사이의 빈틈을 지나는 동안 닫히지 않게 조금 늦게 닫는다. */
  const [listOpen, setListOpen] = useState(false);

  /** 말과 팝오버가 기대는 제독의 자리. 작은 깡충거림은 따라가지 않는다. */
  const [anchor, setAnchor] = useState<CompanionPlacementAnchor | null>(null);
  const anchorRef = useRef<CompanionPlacementAnchor | null>(null);
  const [speech, setSpeech] = useState<{ readonly said: string; readonly reply: string }>({ said: "", reply: "" });
  // 내용이 없는 말풍선은 띄우지 않는다(1.374 이하 서버의 개시 알림·전달 전 상태 포함).
  const hasWords = useMemo(() => {
    if (talk.words === null) return false;
    if (talk.words.phase === "passed") return true;
    if (talk.words.phase === "sent") return speech.said.trim() !== "";
    const answer = admiralReplyText(speech.reply);
    return answer.text.trim() !== "" || answer.hasCard;
  }, [speech.reply, speech.said, talk.words]);
  const showsWords = visible && !flying && !chatOpen && hasWords;
  // 갑판에서 개시할 때 이전 답이 남지 않게 답만 비운다. 기다리던 보낸 말은 그대로 둔다.
  useEffect(() => {
    if (talk.form === "deck") setSpeech((current) => current.reply === "" ? current : { ...current, reply: "" });
  }, [talk.form]);
  const [berth, setBerth] = useState<AdmiralBerthPlan | null>(null);
  const [wordsBounds, setWordsBounds] = useState<CompanionBounds | null>(null);
  const tell = (event: AdmiralTalkEvent): void => {
    // 말은 작은 움직임을 따라가지 않는 자리에 서 있다. 카드가 그 말을 덮으려면 같은 자리에서 펴야 한다.
    const at = event.type === "words" ? anchor : anchorRef.current;
    const connectionId = sourceRef.current?.getAdmiral()?.connectionId;
    if (at && connectionId) latestPropsRef.current.callbacks?.onTalk?.(event, { connectionId, anchor: at });
  };
  const tellRef = useRef(tell);
  tellRef.current = tell;
  const [wordsPassed] = useState(() => () => tellRef.current({ type: "passed" }));
  const [wordsShown] = useState(() => () => latestPropsRef.current.callbacks?.onWordsShown?.());
  const [wordsSeen] = useState(() => () => tellRef.current({ type: "seen" }));

  const [waysOpen, setWaysOpen] = useState(false);
  const waysRef = useRef<AdmiralWaysTracker | null>(null);
  const waysBoxRef = useRef<HTMLDivElement | null>(null);
  /** 방금까지 퀵 입력이 있던 자리. 말은 여기서 줄어들며 나온다. */
  const cameFrom = useRef<CompanionBounds | null>(null);
  /** 화면을 확대하면 CSS 한 픽셀이 작업 영역의 한 픽셀보다 크다. 글이 든 것은 CSS 픽셀로 자리를 잡는다. */
  const toCss = Math.max(1, surfaceWidth || surfaceRef.current?.clientWidth || workArea.width) / workArea.width;
  const toCssRef = useRef(toCss);
  toCssRef.current = toCss;
  const [noteWordsBounds] = useState(() => (bounds: CompanionBounds | null): void => setWordsBounds(bounds && scaled(bounds, 1 / toCssRef.current)));
  useLayoutEffect(() => {
    if (talk.form === "quick") cameFrom.current = quickBounds;
    else if (talk.form === "chat") cameFrom.current = null;
  }, [quickBounds, talk.form]);
  const taken = showsWords ? wordsBounds : talk.form === "quick" ? (quickOccupied ?? quickBounds) : null;
  const lift = taken && anchor ? computeFinishedLift(workArea, anchor, taken) : 0;

  const finished = useFinishedWork({
    visible,
    inChat: talk.form === "chat",
    held: lift === null,
    isPointerOnText: () => isOverHitTarget(
      surfaceRef.current, runtimeRef.current?.getPointer() ?? null, latestPropsRef.current.workArea, "[data-companion-finished]",
    ),
  });
  const finishedRef = useRef(finished);
  finishedRef.current = finished;
  const speaks = finished.current !== null;
  const markerHovered = marker?.isHovered === true;
  const [overWords, setOverWords] = useState(false);
  // 커서 밑에서 사라진 말은 떠났다고 알리지 않는다.
  if (overWords && !showsWords) setOverWords(false);
  // 제독을 눌러 말을 건넨 커서가 그대로 남아 있다. 떠났다가 다시 올 때부터 목록을 편다.
  const [lingers, setLingers] = useState(false);
  useLayoutEffect(() => { if (showsWords) setLingers(true); }, [showsWords]);
  useEffect(() => {
    if (!lingers || markerHovered) return undefined;
    // 카드가 거두어지며 잠깐 끊기는 호버는 떠난 것이 아니다.
    const timer = window.setTimeout(() => setLingers(false), LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [lingers, markerHovered]);
  useEffect(() => {
    // 끝난 일을 말하거나 답을 읽는 동안에는 목록이 그 글을 덮지 않는다.
    if (markerHovered && !speaks && !overWords && !lingers) {
      setListOpen(true);
      return undefined;
    }
    const timer = window.setTimeout(() => setListOpen(false), NOTICE_LIST_CLOSE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [lingers, markerHovered, overWords, speaks]);
  const hasMarker = marker !== null;
  // 커서 밑에서 사라진 배지나 목록은 떠났다고 알리지 않는다. 그대로 두면 커서가 움직이지 않는 동안에도 뒤 창의 클릭을 막는다.
  useLayoutEffect(() => {
    const runtime = runtimeRef.current;
    if (runtime && !isOverHitTarget(surfaceRef.current, runtime.getPointer(), latestPropsRef.current.workArea)) {
      runtime.setBadgeHovering(false);
    }
  }, [finished.current, finished.passed, hasMarker, listOpen, notices, wordsBounds]);
  const [contextMenu, setContextMenu] = useState<OverlayContextMenuState | null>(null);
  const [displaysOpen, setDisplaysOpen] = useState(false);
  const [submenuPos, setSubmenuPos] = useState<{ readonly leftPx: number; readonly topPx: number } | null>(null);
  const [opensLeft, setOpensLeft] = useState(false);
  const displaysOpenedByHoverAt = useRef<number | null>(null);
  const lastMenuPoint = useRef<{ x: number; y: number } | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const cancelMenuHover = (): void => {
    window.clearTimeout(hoverTimer.current);
    lastMenuPoint.current = null;
  };
  useLayoutEffect(() => () => window.clearTimeout(hoverTimer.current), [contextMenu, displaysOpen]);
  const isReportReady = marker?.isReportReady === true;
  const [showsReportReady, setShowsReportReady] = useState(false);
  useEffect(() => {
    if (!isReportReady) return undefined;
    const timer = window.setTimeout(() => setShowsReportReady(true), REPORT_READY_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      setShowsReportReady(false);
    };
  }, [isReportReady]);

  const showsReport = isReportReady && showsReportReady && notices.length === 0 && !speaks;
  const showsMark = finished.passed !== null && !speaks && !showsReport;
  useEffect(() => {
    runtimeRef.current?.setShowsFinished(speaks || showsMark);
  }, [showsMark, speaks]);

  const closeContextMenu = (): void => {
    displaysOpenedByHoverAt.current = null;
    setSizeDraft(null);
    setDisplaysOpen(false);
    setSubmenuPos(null);
    setContextMenu(null);
  };

  const stageSize = (): { readonly width: number; readonly height: number } => ({
    width: Math.max(1, surfaceRef.current?.clientWidth || workArea.width),
    height: Math.max(1, surfaceRef.current?.clientHeight || workArea.height),
  });

  const syncWorkChipSeat = (hit: CompanionActorProjection | null = lastHitRef.current): void => {
    const seat = workChipRef.current;
    if (!seat || !hit) return;
    const { width, height } = latestPropsRef.current.workArea;
    const { width: cssWidth, height: cssHeight } = stageSize();
    // 깡충거리거나 걸어도 발에 붙어 있는다. 매 장 다시 그리지 않고 자리만 옮긴다.
    seat.style.transform = `translate(${hit.hitX * cssWidth / width}px, ${(hit.restY ?? hit.hitY) * cssHeight / height}px)`;
  };

  const computeDisplaysPos = (menu: OverlayContextMenuState): { readonly leftPx: number; readonly topPx: number } => {
    const stage = stageSize();
    const menuEl = menuRef.current;
    const triggerEl = displayTriggerRef.current;
    return computeSubmenuPosition({
      menuLeft: menu.leftPx,
      menuTop: menu.topPx,
      menuWidth: Math.max(120, Math.ceil(menuEl?.offsetWidth || CONTEXT_MENU_ESTIMATED_WIDTH_PX)),
      triggerTop: triggerEl && menuEl ? menu.topPx + triggerEl.offsetTop - menuEl.scrollTop : menu.topPx,
      submenuWidth: submenuRef.current?.offsetWidth || SUBMENU_ESTIMATED_WIDTH_PX,
      submenuHeight: submenuRef.current?.offsetHeight || SUBMENU_ESTIMATED_HEIGHT_PX,
      stageWidth: stage.width,
      stageHeight: stage.height,
    });
  };

  const handleMenuMove = (event: React.MouseEvent<HTMLDivElement>): void => {
    const previous = lastMenuPoint.current;
    const { clientX: x, clientY: y } = event;
    lastMenuPoint.current = { x, y };
    window.clearTimeout(hoverTimer.current);
    const row = event.target instanceof Element ? event.target.closest("button") : null;
    if (!row) return;
    const wantsDisplays = row === displayTriggerRef.current;
    if (displaysOpen === wantsDisplays) return;

    const activate = (): void => {
      displaysOpenedByHoverAt.current = wantsDisplays ? performance.now() : null;
      setDisplaysOpen(wantsDisplays);
    };
    // 하위 메뉴의 가까운 변을 향하는 동안에는 지나가는 이웃 행의 호버를 미룬다.
    if (previous && submenuRef.current) {
      const rect = submenuRef.current.getBoundingClientRect();
      const edge = opensLeft ? rect.right : rect.left;
      const fraction = (x - previous.x) / (edge - previous.x);
      const projectedY = previous.y + (y - previous.y) / fraction;
      if (fraction > 0 && fraction <= 1 && projectedY >= rect.top - 6 && projectedY <= rect.bottom + 6) {
        hoverTimer.current = window.setTimeout(activate, 300);
        return;
      }
    }
    activate();
  };
  /** 한 번 만든 이벤트 처리기가 읽는 지금 모습. */
  const latest = useRef({ menuOpen: false, dragging: false, waysOpen: false });
  latest.current = { menuOpen: contextMenu !== null, dragging: isDraggingActor, waysOpen };
  const externalPointer = useRef(false);
  const returningFocus = useRef(false);

  const handleDisplaysTriggerClick = (): void => {
    cancelMenuHover();
    const hoverAt = displaysOpenedByHoverAt.current;
    displaysOpenedByHoverAt.current = null;
    // 호버로 열린 직후의 클릭이 곧바로 닫지 않게 한다.
    if (displaysOpen && hoverAt !== null && performance.now() - hoverAt < SUBMENU_HOVER_CLICK_DEBOUNCE_MS) return;
    setDisplaysOpen(!displaysOpen);
  };

  useEffect(() => {
    runtimeRef.current?.setInteractionLocked(contextMenu !== null);
    if (contextMenu !== null) waysRef.current?.close(true);
  }, [contextMenu]);

  useEffect(() => {
    tellRef.current({ type: "ways", on: waysOpen });
  }, [waysOpen]);
  const waysTold = useRef(false);
  useEffect(() => {
    // 다른 창에서 Esc를 눌러도 팝오버부터 접힌다.
    if (waysTold.current && !talk.ways) waysRef.current?.close(true);
    waysTold.current = talk.ways;
  }, [talk.ways]);

  const chipsEnabled = visible && !flying && !isDraggingActor && contextMenu === null;
  const overChip = useRef(false);
  const hoveredChips = useLingering(chipsEnabled && isHoveringActor, () => {
    const pointer = runtimeRef.current?.getPointer() ?? null;
    // 호스트가 커서를 알려 주지 않는 화면에서는 몸 밖의 커서를 칩만 안다.
    return pointer === null ? overChip.current : isOverHitTarget(surfaceRef.current, pointer, latestPropsRef.current.workArea, ".companion-admiral-chip[data-companion-hit]");
  });
  const chipsNear = hoveredChips || waysOpen;
  const chipsOut = chipsEnabled && chipsNear;

  useEffect(() => {
    runtimeRef.current?.setHeld(waysOpen);
    // 커서 밑에서 접히면 떠났다고 알릴 것이 남지 않는다.
    if (!chipsOut && !isOverHitTarget(surfaceRef.current, runtimeRef.current?.getPointer() ?? null, latestPropsRef.current.workArea)) {
      runtimeRef.current?.setBadgeHovering(false);
    }
  }, [chipsOut, waysOpen]);

  useEffect(() => {
    runtimeRef.current?.yieldToTalk();
  }, [waysOpen, talk.form, talk.words, folding, speech]);

  // 호스트가 창을 제독 둘레로 자르면 바깥 누름은 뒤 앱만 받는다. 메뉴가 열려 있을 때만
  // 단추 상태를 확인한다. 메뉴나 슬라이더 위에서 시작한 누름은 원래 처리기에 맡긴다.
  useEffect(() => {
    const pressed = latestPropsRef.current.callbacks?.isPointerPressed;
    if (!visible || !props.onActorHitChange || !pressed || (!contextMenu && !waysOpen)) return;
    let stopped = false;
    const overControl = () => stageRef.current?.querySelector("[role=menu]:hover, [data-companion-hit]:hover, :active");
    const timer = window.setInterval(() => {
      if (overControl()) return;
      void pressed().then((down) => {
        if (!down || stopped || overControl()) return;
        closeContextMenu();
        waysRef.current?.close();
        runtimeRef.current?.handlePointerLeave();
      }).catch(() => {});
    }, 40);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [visible, props.onActorHitChange, contextMenu, waysOpen]);

  const waysEnabled = visible && !flying && !isDraggingActor;
  useEffect(() => {
    if (!waysEnabled) waysRef.current?.close();
  }, [waysEnabled]);

  useEffect(() => {
    if (visible) return;
    closeContextMenu();
    runtimeRef.current?.setBadgeHovering(false);
  }, [visible]);

  // 실제 메뉴 크기를 재서 뷰포트 안, 제독을 가리지 않는 쪽에 놓는다.
  useLayoutEffect(() => {
    const menuEl = menuRef.current;
    if (contextMenu === null || !menuEl) return;
    const stage = stageSize();
    const next = computeContextMenuPosition({
      ...contextMenu,
      menuWidth: Math.max(120, Math.ceil(menuEl.offsetWidth || CONTEXT_MENU_ESTIMATED_WIDTH_PX)),
      menuHeight: Math.max(80, Math.ceil(menuEl.offsetHeight || CONTEXT_MENU_ESTIMATED_HEIGHT_PX)),
      viewportWidth: stage.width,
      viewportHeight: stage.height,
    });
    if (Math.abs(next.leftPx - contextMenu.leftPx) >= 1 || Math.abs(next.topPx - contextMenu.topPx) >= 1) {
      setContextMenu({ ...contextMenu, ...next });
      return;
    }
    const pos = computeDisplaysPos(contextMenu);
    setOpensLeft(pos.leftPx < contextMenu.leftPx);
    setSubmenuPos((prev) => prev && prev.leftPx === pos.leftPx && prev.topPx === pos.topPx ? prev : pos);
  }, [contextMenu, displaysOpen, displays?.length, locale, batteryStillActive, workArea.width, workArea.height]);

  useEffect(() => {
    if (contextMenu === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      // 콘솔 안에서는 뒤 화면도 Esc를 듣는다. 메뉴만 닫는다.
      event.stopPropagation();
      closeContextMenu();
    };
    const onPointerDownOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node
        && (menuRef.current?.contains(event.target) || submenuRef.current?.contains(event.target))) return;
      closeContextMenu();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("pointerdown", onPointerDownOutside, { capture: true });
    window.addEventListener("blur", closeContextMenu);
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("pointerdown", onPointerDownOutside, { capture: true });
      window.removeEventListener("blur", closeContextMenu);
    };
  }, [contextMenu]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const surface = surfaceRef.current;
    if (!canvas || !surface) return undefined;

    const initial = initialPropsRef.current;
    const actorOnly = initial.pointerTarget === "actor";
    const runtime = createCompanion3dRuntime({
      canvas,
      workArea: initial.workArea,
      theme: initial.theme,
      visible: initial.visible && !initial.onDeck,
      paused: initial.paused,
      fuzz: initial.avatarFuzz ?? DEFAULT_AVATAR_FUZZ,
      initialRoamDelayMs: initial.initialRoamDelayMs,
      roamConfig: {
        ...initial.roamConfig,
        initialPosition: initial.initialPosition,
        ...(initial.callbacks?.onDragToDisplay ? { openEdges: () => findOpenEdges(latestPropsRef.current.displays) } : {}),
      },
      behaviorPreferences: initial.behaviorPreferences,
      motion: initial.motion ?? DEFAULT_CONSOLE_MOTION_LEVEL,
      batteryStillActive: initial.batteryStillActive,
      onDragStateChange: setIsDraggingActor,
      // 측정용 창구는 하나다. 제독의 것을 덮지 않는다.
      exposeWindowPerf: !initial.commodore,
      onStood: () => {
        flightStood.current?.();
      },
      onExternalPointer: (point, onActor) => {
        externalPointer.current = point !== null;
        if (point) waysRef.current?.move(point, onActor, false);
        else waysRef.current?.leave();
      },
      onOverlayMarkerChange: setMarker,
      onActorHitChange: (hit) => {
        lastHitRef.current = hit;
        latestPropsRef.current.onActorHitChange?.(hit);
        if (hit) {
          const next: CompanionPlacementAnchor = {
            x: Math.round(hit.hitX),
            y: Math.round(hit.restY ?? hit.hitY),
            actorSize: runtimeRef.current?.getPerfStats().admiral?.actorSizePx,
          };
          anchorRef.current = next;
          setAnchor((current) => sameAnchor(current, next, latestPropsRef.current.talk.words ? 18 : 5) ? current : next);
        }
        syncWorkChipSeat(hit);
        const button = hitRef.current;
        if (!actorOnly || !button) return;
        button.hidden = hit === null;
        if (!hit) return;
        const area = latestPropsRef.current.workArea;
        button.style.left = `${((hit.hitX - hit.hitRadius) / area.width) * 100}%`;
        button.style.top = `${((hit.hitY - hit.hitRadius) / area.height) * 100}%`;
        button.style.width = button.style.height = `${hit.hitRadius * 2}px`;
      },
      callbacks: {
        onPointerPassthroughChange(passthrough) {
          setIsHoveringActor(!passthrough);
          latestPropsRef.current.callbacks?.onPointerPassthroughChange?.(passthrough);
        },
        onOpenChat(request) {
          waysRef.current?.close(true);
          latestPropsRef.current.callbacks?.onTalk?.(toTalkEvent(request), { connectionId: request.connectionId, anchor: request.anchor });
        },
        onPositionChange(position, anchor) {
          latestPropsRef.current.callbacks?.onPositionChange?.(position, anchor);
        },
      },
    });
    runtimeRef.current = runtime;
    latestPropsRef.current.onRuntimeReady?.(runtime);

    const ways = createAdmiralWaysTracker({
      onChange: setWaysOpen,
      isPressedElsewhere: () => latestPropsRef.current.callbacks?.isPointerPressed?.() ?? null,
      mayOpen: () => !latest.current.menuOpen && !latest.current.dragging
        && latestPropsRef.current.visible && !latestPropsRef.current.onDeck && !latestPropsRef.current.flight,
      box: () => {
        const box = chipsBoundingBox(waysBoxRef.current);
        const area = surface.getBoundingClientRect();
        if (!box || !area.width || !area.height) return null;
        const { width, height } = latestPropsRef.current.workArea;
        const toX = (x: number): number => (x - area.left) * width / area.width;
        const toY = (y: number): number => (y - area.top) * height / area.height;
        return { left: toX(box.left), top: toY(box.top), right: toX(box.right), bottom: toY(box.bottom) };
      },
    });
    waysRef.current = ways;

    const hearSpeech = (next: AdmiralSpeech): void => {
      const language = resolveCompanionLocale(latestPropsRef.current.locale);
      if (next.kind === "silent") {
        tellRef.current({ type: "silent" });
        return;
      }
      // 갑판이 걷히면 이 말이 제독 곁에 선다. 언제 걷히는지는 갑판이 알린다.
      if (next.kind === "launched") {
        setSpeech({ said: "", reply: next.text });
        return;
      }
      if (next.kind === "relayed") {
        // 새로 보낸 말의 답을 기다리는 동안에는 그 말을 밀어내지 않는다. 합친 답은 채팅에 있다.
        if (latestPropsRef.current.talk.words?.phase === "sent") return;
        setSpeech({ said: "", reply: next.text });
        tellRef.current({ type: "relayed" });
        return;
      }
      const text = next.kind === "said" ? admiralSummaryLines(next.text, language).join(" ") : next.text;
      setSpeech((current) => next.kind === "said" ? { said: text, reply: "" } : { said: current.said, reply: text });
      if (next.kind === "replied") tellRef.current({ type: "replied" });
      // 사령관은 콘솔에서 보낸 말의 답도 곁에 띄운다. 퀵 입력에서 보낸 말은 입력창이 접으며 알린다.
      else if (initial.commodore && latestPropsRef.current.talk.form !== "quick") tellRef.current({ type: "sent" });
    };
    const source = initial.commodore ? createCompanionCommodoreSource({
      feeds: initial.commodore.feeds,
      connectionId: initial.commodore.connectionId,
      commodoreId: initial.commodore.commodoreId,
      locale: initial.locale,
      onAdmiralChanged: (actor) => {
        runtime.syncAdmiral(actor);
        if (actor) {
          setCommodoreName(actor.name);
          setTone(actor.tone);
        }
      },
      onWorkChanged: setWork,
      onNoticesChanged: (next) => {
        runtime.setNotices(next);
        setNotices(next);
      },
      onSpeech: hearSpeech,
      onGone: () => latestPropsRef.current.commodore?.onGone(),
    }) : createCompanionAdmiralSource({
      homeConnectionId: initial.homeConnectionId,
      serverConnectionId: initial.serverConnectionId,
      connections: initial.connections,
      transport: initial.transport,
      locale: initial.locale,
      visible: initial.visible,
      onAdmiralChanged: (admiral) => {
        runtime.syncAdmiral(admiral);
        // 열린 채팅은 과거 글을 읽는 중에도 완료를 자동 확인한다. 이때 작전명은 끝까지 보여 준다.
        if (admiral?.admiralStarState === "idle" && sourceRef.current && latestPropsRef.current.talk.form !== "chat") finishedRef.current.clear();
      },
      onWorkFinished: (work, live) => {
        if (latestPropsRef.current.talk.form !== "chat") finishedRef.current.add(work, live);
      },
      onTaskCompleted: (work) => {
        if (latestPropsRef.current.talk.form === "chat") finishedRef.current.add(work, true);
      },
      onSpeech: hearSpeech,
      onWorkChanged: setWork,
      onPlanChanged: (plan, working, failed) => setBerth(readAdmiralBerth(plan, working, failed)),
      onNoticesChanged: (next) => {
        runtime.setNotices(next);
        setNotices(next);
      },
      onAvatarFuzzChanged: (fuzz) => {
        if (latestPropsRef.current.avatarFuzz === undefined) runtime.setFuzz(fuzz);
      },
      onMotionChanged: (nextMotion) => {
        latestPropsRef.current.onServerMotionChanged?.(nextMotion);
        if (latestPropsRef.current.motion === undefined) {
          setLocalMotion(nextMotion);
          runtime.setMotion(nextMotion);
        }
      },
    });
    sourceRef.current = source;
    latestPropsRef.current.onSourceReady?.(source);

    let capturedPointerId: number | null = null;
    let touching = false;

    const releasePointerCaptureSafe = (pointerId: number | null): void => {
      if (pointerId === null) return;
      if (capturedPointerId === pointerId) {
        capturedPointerId = null;
      }
      if (typeof surface.releasePointerCapture === "function") {
        try {
          if (typeof surface.hasPointerCapture !== "function" || surface.hasPointerCapture(pointerId)) {
            surface.releasePointerCapture(pointerId);
          }
        } catch {
          // 합성 이벤트나 이미 해제된 포인터 캡처 예외는 무시한다.
        }
      }
    };

    const localPoint = (event: MouseEvent): [number, number] => {
      const rect = surface.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      // 줌 배율이나 축소 미리보기로 캔버스 CSS 크기가 달라도 히트·제스처·앵커는 항상 작업 영역 OS DIP 좌표로 통일한다.
      if (!rect.width || !rect.height) return [x, y];
      return [x * latestPropsRef.current.workArea.width / rect.width, y * latestPropsRef.current.workArea.height / rect.height];
    };

    /**
     * 다른 모니터로 넘어갈 수 있는 끌기. 창이 옮겨 간 직후에는 창 안 좌표가 틀리므로 누른 때부터의 화면 좌표로 잰다.
     * `at`은 마지막 커서, `left`는 창이 옮겨 가는 중에 손을 뗐다는 뜻이다. `from`은 옮겨 가기 전 창의 자리다.
     */
    let carry: {
      readonly pointerId: number;
      readonly down: { readonly x: number; readonly y: number };
      at: { readonly x: number; readonly y: number };
      moving: boolean;
      left: boolean;
      /** 창 안의 CSS 좌표를 작업 영역 좌표로 바꾸는 배율. */
      readonly scale: number;
      from: { readonly x: number; readonly y: number } | null;
    } | null = null;

    /**
     * 화면에서 잰 포인터. Windows는 터치의 화면 좌표에 창 안 좌표를 준다. 그래서 창의 자리를 더해 재고,
     * 창이 옮겨 가는 동안에는 옛 자리와 새 자리 가운데 손가락이 이어지는 쪽을 고른다.
     */
    const carriedAt = (event: PointerEvent, held: NonNullable<typeof carry>): { readonly x: number; readonly y: number } => {
      if (event.pointerType !== "touch") return { x: event.screenX, y: event.screenY };
      const spots = [latestPropsRef.current.workArea, ...(held.from ? [held.from] : [])]
        .map((area) => ({ x: area.x + event.clientX * held.scale, y: area.y + event.clientY * held.scale }))
        .map((at) => ({ at, jump: Math.hypot(at.x - held.at.x, at.y - held.at.y) }))
        .sort((a, b) => a.jump - b.jump);
      return held.moving && spots[0]!.jump > TOUCH_JUMP_PX ? held.at : spots[0]!.at;
    };

    const carryPoint = (): { readonly x: number; readonly y: number } | null => {
      if (!carry) return null;
      const area = latestPropsRef.current.workArea;
      return { x: carry.down.x + carry.at.x - area.x, y: carry.down.y + carry.at.y - area.y };
    };
    readDragPointer.current = carryPoint;

    const followDisplay = (): void => {
      const held = carry;
      if (!held || held.moving || runtime.getPerfStats().admiral?.dragging !== true) return;
      const displayId = findCrossedDisplay(latestPropsRef.current.displays, held.at.x, held.at.y);
      const moveTo = latestPropsRef.current.callbacks?.onDragToDisplay;
      if (displayId === null || !moveTo) return;
      held.moving = true;
      held.from = latestPropsRef.current.workArea;
      const finish = (): void => {
        latestPropsRef.current.callbacks?.onDisplayDrawn?.();
        held.moving = false;
        held.from = null;
        if (carry !== held) return;
        const point = carryPoint()!;
        runtime.handlePointerMove(point.x, point.y, held.pointerId);
        // 옮겨 가는 사이 다시 넘어갔을 수 있다.
        followDisplay();
        if (held.left && !held.moving) dropCarried();
      };
      const settle = (frames: number): void => {
        requestAnimationFrame(() => {
          const arrived = latestPropsRef.current.displays?.some(({ id, active }) => active && id === displayId);
          if (!arrived && frames > 0) settle(frames - 1);
          // 이 프레임에 그린 것이 화면에 오른 뒤에 알린다.
          else requestAnimationFrame(finish);
        });
      };
      moveTo(displayId).then(() => settle(DISPLAY_SETTLE_FRAMES), () => {
        // 거절됐으면 창은 그대로다. 다음 움직임이 다시 묻는다.
        held.moving = false;
        held.from = null;
        if (carry === held && held.left) dropCarried();
      });
    };

    const dropCarried = (): void => {
      const point = carryPoint();
      const held = carry;
      if (!point || !held) return;
      carry = null;
      runtime.handlePointerUp(point.x, point.y, held.pointerId);
    };

    /** 손을 뗐거나 끌기가 끊겼다. 창이 옮겨 가는 중이면 도착한 뒤에 놓는다. */
    const releaseCarried = (): void => {
      if (!carry) return;
      carry.left = true;
      followDisplay();
      if (!carry.moving) dropCarried();
    };

    const onWindowPointerMove = (event: PointerEvent): void => {
      if (carry) {
        if (carry.left || event.pointerId !== carry.pointerId) return;
        carry.at = carriedAt(event, carry);
        const point = carryPoint()!;
        ways.move(point, runtime.pickAdmiralAt(point.x, point.y) !== null, event.buttons !== 0);
        runtime.handlePointerMove(point.x, point.y, event.pointerId);
        followDisplay();
        return;
      }
      const [x, y] = localPoint(event);
      // 터치는 떠 있는 커서가 없다. 누른 동안의 움직임만 뜻이 있다.
      if (event.pointerType !== "touch" || event.buttons !== 0) {
        const covered = !(event.target instanceof Node && stageRef.current?.contains(event.target));
        ways.move({ x, y }, !(actorOnly && covered) && runtime.pickAdmiralAt(x, y) !== null, event.buttons !== 0);
      }
      // 다른 화면이 제독 위를 덮었거나 그 화면이 끌기를 쥐고 있으면 커서가 제독에 닿은 것이 아니다.
      if (actorOnly && capturedPointerId === null && !(event.target instanceof Node && stageRef.current?.contains(event.target))) {
        runtime.handlePointerLeave();
        return;
      }
      runtime.handlePointerMove(...localPoint(event), event.pointerId);
    };

    const onDocumentLeave = (): void => {
      // 운영체제에서 커서를 읽어 오는 동안에는 그쪽이 떠남을 알린다.
      if (!externalPointer.current) ways.leave();
      runtime.handlePointerLeave();
    };

    const onWindowBlur = (): void => {
      releasePointerCaptureSafe(capturedPointerId);
      if (carry?.moving) {
        releaseCarried();
        return;
      }
      carry = null;
      runtime.handlePointerCancel();
      runtime.handlePointerLeave();
    };

    const onCanvasPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      const { pointerId } = event;
      const [downX, downY] = localPoint(event);
      if (runtime.pickAdmiralAt(downX, downY)) {
        ways.press({ x: downX, y: downY }, event.pointerType === "touch", () => {
          // 길게 누른 손을 떼는 것은 제독을 누른 것이 아니다.
          releasePointerCaptureSafe(pointerId);
          carry = null;
          runtime.handlePointerCancel(pointerId);
        });
      }
      // 앞서 놓은 제독이 아직 옮겨 가는 중이다.
      if (carry?.left) return;
      const hit = runtime.handlePointerDown(...localPoint(event), event.pointerId);
      if (hit && latestPropsRef.current.callbacks?.onDragToDisplay) {
        const area = latestPropsRef.current.workArea;
        const at = event.pointerType === "touch" ? { x: downX + area.x, y: downY + area.y } : { x: event.screenX, y: event.screenY };
        carry = {
          pointerId,
          down: { x: downX + area.x - at.x, y: downY + area.y - at.y },
          at,
          moving: false,
          left: false,
          scale: area.width / (surface.getBoundingClientRect().width || area.width),
          from: null,
        };
      }
      if (hit && typeof surface.setPointerCapture === "function") {
        try {
          surface.setPointerCapture(event.pointerId);
          capturedPointerId = event.pointerId;
        } catch {
          // 합성 포인터 이벤트 등 캡처 불가 환경은 window 리스너로 처리한다.
        }
      }
    };

    // 펴진 팝오버 밖을 누르면 접는다. 누른 것은 막지 않는다.
    const onWindowPointerDown = (event: PointerEvent): void => {
      touching = event.pointerType === "touch";
      if (event.target instanceof Node && (waysBoxRef.current?.contains(event.target) || hitRef.current?.contains(event.target))) return;
      ways.close();
    };

    const onWindowPointerUp = (event: PointerEvent): void => {
      ways.release();
      if (event.button !== 0 && capturedPointerId !== event.pointerId) return;
      releasePointerCaptureSafe(event.pointerId);
      if (carry) {
        if (carry.left || event.pointerId !== carry.pointerId) return;
        carry.at = carriedAt(event, carry);
        releaseCarried();
        return;
      }
      runtime.handlePointerUp(...localPoint(event), event.pointerId);
    };

    const onWindowPointerCancel = (event: PointerEvent): void => {
      ways.release();
      releasePointerCaptureSafe(event.pointerId);
      if (carry?.moving) {
        releaseCarried();
        return;
      }
      carry = null;
      runtime.handlePointerCancel(event.pointerId);
    };

    const onCanvasContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      // 길게 누르기는 팝오버를 편다. 우클릭 메뉴까지 부르지 않는다.
      if (touching) return;
      const hit = runtime.pickAdmiralAt(...localPoint(event));
      if (!hit) {
        closeContextMenu();
        return;
      }
      const area = latestPropsRef.current.workArea;
      const rect = surface.getBoundingClientRect();
      const stageW = Math.max(1, surface.clientWidth || area.width);
      const stageH = Math.max(1, surface.clientHeight || area.height);
      const at = {
        clickX: (event.clientX - rect.left) * stageW / (rect.width || stageW),
        clickY: (event.clientY - rect.top) * stageH / (rect.height || stageH),
        actorX: hit.hitX * stageW / area.width,
        actorY: hit.hitY * stageH / area.height,
      };
      setDisplaysOpen(false);
      setContextMenu({
        ...at,
        ...computeContextMenuPosition({
          ...at,
          menuWidth: CONTEXT_MENU_ESTIMATED_WIDTH_PX,
          menuHeight: CONTEXT_MENU_ESTIMATED_HEIGHT_PX,
          viewportWidth: stageW,
          viewportHeight: stageH,
        }),
      });
    };

    // 제독을 누르거나 끌어도 쓰던 입력창이 초점을 잃지 않는다.
    const keepFocus = (event: MouseEvent): void => { if (actorOnly) event.preventDefault(); };
    // 포인터 클릭은 위에서 처리한다. 여기에는 키보드로 누른 것만 온다.
    const onHitClick = (event: MouseEvent): void => { if (event.detail === 0) runtime.openChat(); };
    const hitButton = hitRef.current;
    const onHitFocus = (): void => {
      if (returningFocus.current) return;
      if (hitButton?.matches(":focus-visible")) ways.pin();
    };
    const onHitKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || !latest.current.waysOpen) return;
      if (event.key === "Escape") {
        ways.close(true);
        if (latestPropsRef.current.talk.form !== "away") latestPropsRef.current.callbacks?.onResumeWriting?.();
      } else if (/^Arrow/u.test(event.key)) waysBoxRef.current?.querySelector("button")?.focus({ preventScroll: true });
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    // 초점이 제독과 팝오버를 모두 떠나면 접는다.
    const onStageFocusOut = (event: FocusEvent): void => {
      const next = event.relatedTarget;
      if (!ways.isPinned() || (next instanceof Node && (hitButton?.contains(next) || waysBoxRef.current?.contains(next)))) return;
      if (event.target instanceof Node && (hitButton?.contains(event.target) || waysBoxRef.current?.contains(event.target))) ways.close();
    };
    const stageElement = stageRef.current;
    hitButton?.addEventListener("click", onHitClick);
    hitButton?.addEventListener("focus", onHitFocus);
    hitButton?.addEventListener("keydown", onHitKeyDown);
    stageElement?.addEventListener("focusout", onStageFocusOut);
    window.addEventListener("pointerdown", onWindowPointerDown, { capture: true });
    surface.addEventListener("mousedown", keepFocus);

    const keepOutTimer = initial.roamConfig?.keepOut && !initial.roamConfig.keepOutWalksOnly ? window.setInterval(() => runtime.leaveKeepOut(), KEEP_OUT_CHECK_MS) : undefined;

    window.addEventListener("pointermove", onWindowPointerMove, { passive: true });
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    document.documentElement.addEventListener("mouseleave", onDocumentLeave);
    surface.addEventListener("pointerdown", onCanvasPointerDown);
    surface.addEventListener("contextmenu", onCanvasContextMenu);

    return () => {
      window.clearInterval(keepOutTimer);
      carry = null;
      readDragPointer.current = () => null;
      hitButton?.removeEventListener("click", onHitClick);
      hitButton?.removeEventListener("focus", onHitFocus);
      hitButton?.removeEventListener("keydown", onHitKeyDown);
      stageElement?.removeEventListener("focusout", onStageFocusOut);
      window.removeEventListener("pointerdown", onWindowPointerDown, { capture: true });
      ways.dispose();
      waysRef.current = null;
      setWaysOpen(false);
      surface.removeEventListener("mousedown", keepFocus);
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
      window.removeEventListener("blur", onWindowBlur);
      document.documentElement.removeEventListener("mouseleave", onDocumentLeave);
      surface.removeEventListener("pointerdown", onCanvasPointerDown);
      surface.removeEventListener("contextmenu", onCanvasContextMenu);
      releasePointerCaptureSafe(capturedPointerId);
      setIsDraggingActor(false);
      setMarker(null);
      setContextMenu(null);
      latestPropsRef.current.onRuntimeReady?.(null);
      latestPropsRef.current.onSourceReady?.(null);
      source.dispose();
      sourceRef.current = null;
      runtime.dispose();
      runtimeRef.current = null;
    };
  }, []);

  useEffect(() => {
    sourceRef.current?.setHomeConnectionId(homeConnectionId);
  }, [homeConnectionId]);

  const followedServerId = serverConnectionId ?? homeConnectionId;
  const shownServerRef = useRef(followedServerId);
  useEffect(() => {
    sourceRef.current?.setServerConnectionId(serverConnectionId);
    if (shownServerRef.current === followedServerId) return;
    shownServerRef.current = followedServerId;
    setSpeech({ said: "", reply: "" });
    finishedRef.current.clear();
  }, [serverConnectionId, followedServerId]);

  useEffect(() => {
    sourceRef.current?.setConnections(connections);
  }, [connections]);

  useEffect(() => {
    sourceRef.current?.setLocale(locale);
  }, [locale]);

  // 끄는 동안 창이 옮겨 가면 새 작업 영역과 커서를 같은 순간에 바꿔야 제독이 튀지 않는다.
  useLayoutEffect(() => {
    runtimeRef.current?.setWorkArea(workArea, readDragPointer.current());
    syncWorkChipSeat();
  }, [workArea]);

  // 보조 모니터 해제 등으로 창 크기가 뒤따라 바뀌면 작전 단추와 CSS 비율을 즉시 다시 맞춘다.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return undefined;
    const sync = (): void => {
      const nextWidth = surface.clientWidth;
      if (nextWidth > 0) setSurfaceWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      syncWorkChipSeat();
    };
    sync();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    observer?.observe(surface);
    window.addEventListener("resize", sync);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, []);
  const { placed, initialPosition } = props;
  useEffect(() => { if (placed) runtimeRef.current?.dropAt(placed); }, [placed]);
  const appliedInitialPosRef = useRef(initialPosition);
  useEffect(() => {
    if (!initialPosition || isDraggingActor) return;
    const prev = appliedInitialPosRef.current;
    if (prev && Math.abs(prev.xRatio - initialPosition.xRatio) < 1e-4 && Math.abs(prev.yRatio - initialPosition.yRatio) < 1e-4) return;
    appliedInitialPosRef.current = initialPosition;
    runtimeRef.current?.setPosition(initialPosition);
  }, [initialPosition?.xRatio, initialPosition?.yRatio, isDraggingActor]);

  useEffect(() => {
    runtimeRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    runtimeRef.current?.setVisible(visible);
    // 내려가 있는 동안 지도 같은 것이 그 자리에 떴으면 말이 붙기 전에 비켜선다. 늦으면 말이 두 자리에 차례로 나타난다.
    if (visible) runtimeRef.current?.leaveKeepOut();
    else setAnchor(null);
  }, [visible]);
  useEffect(() => { sourceRef.current?.setVisible(props.visible); }, [props.visible]);
  // 켜 둔 패널이나 콘솔·플로우가 덮는 자리에 서 있으면 비켜서고, 걷히면 돌아온다. 끌어서 그 밑에 놓았을 때도 같다.
  const panelLeft = props.sidePanel?.left ?? null;
  const avoidKey = props.avoidKey ?? "";
  useEffect(() => {
    if (visible && !isDraggingActor) runtimeRef.current?.leaveKeepOut();
  }, [avoidKey, isDraggingActor, panelLeft, talk.form, visible, waysOpen]);

  useEffect(() => {
    runtimeRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => () => {
    flightStood.current = null;
    flightHop.current?.dispose();
    flightHop.current = null;
  }, []);
  useLayoutEffect(() => {
    const element = flightRef.current;
    if (!element) return undefined;
    if (!flight) {
      // 채팅으로 들어갔으면 같은 장에서 그림도 숨는다. 제자리로 돌려놓아도 비치지 않는다.
      flightHop.current?.dispose();
      flightHop.current = null;
      flightAtSeat.current = false;
      element.style.opacity = "";
      return undefined;
    }
    const { seq, way } = flight;
    const tellFlight = (phase: "drawn" | "landed"): void => latestPropsRef.current.callbacks?.onSeatFlight?.({ seq, phase });
    const toCssSpot = ({ x, y, size }: AvatarHopSpot): AvatarHopSpot => ({ x: x * toCssRef.current, y: y * toCssRef.current, size: size * toCssRef.current });
    const readSeat = (): AvatarHopSpot => toCssSpot(latestPropsRef.current.flight?.seat ?? flight.seat);
    const readHome = (): AvatarHopSpot | null => anchorRef.current && toCssSpot(floatingAdmiralHopSpot(anchorRef.current));
    let cancel: (() => void) | null = null;
    const go = (): void => {
      flightAtSeat.current = false;
      flightHop.current?.start({
        to: way === "in" ? readSeat : readHome,
        kind: way === "in" ? "hop" : "fold",
        rest: "hold",
        reducedMotion: false,
        maxStepMs: FLIGHT_MAX_STEP_MS,
        onDone: ({ outcome }) => { if (outcome === "arrived") tellFlight("landed"); },
      });
    };
    if (flightHop.current) {
      // 가던 길에 방향을 바꾼다.
      if (way === "out" && flightAtSeat.current) tellFlight("drawn");
      go();
      return undefined;
    }
    // 채팅에 있던 제독은 그 자리에 그려진 뒤에 드러난다. 바탕화면의 자리에 먼저 비치지 않게 한다.
    const fromSeat = way === "out" || flightAtSeat.current;
    flightAtSeat.current = fromSeat;
    if (fromSeat) element.style.opacity = "0";
    const begin = (): void => {
      flightStood.current = null;
      window.clearTimeout(limit);
      const home = readHome();
      if (!home) {
        element.style.opacity = "";
        tellFlight("landed");
        return;
      }
      const hop = createAvatarHop(element, { base: home, origin: `${home.x}px ${home.y}px` });
      flightHop.current = hop;
      if (!fromSeat) {
        go();
        return;
      }
      hop.start({ from: readSeat, to: () => null, rest: "hold", reducedMotion: false });
      element.style.opacity = "";
      if (way === "in") {
        go();
        return;
      }
      // 두 창은 따로 화면에 오른다. 채팅의 제독과 같은 자리에 겹쳐 선 뒤에 그쪽을 내린다.
      cancel = waitPresentedThen(element, () => {
        tellFlight("drawn");
        cancel = waitAnimationFrames(DRAWN_DELAY_FRAMES, go);
      });
    };
    const limit = window.setTimeout(begin, FLIGHT_STAND_LIMIT_MS);
    flightStood.current = begin;
    // 이미 서 있어도 한 장 그린 뒤에 다시 알린다.
    runtimeRef.current?.setSelected(true, true);
    return () => {
      flightStood.current = null;
      window.clearTimeout(limit);
      cancel?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 가는 동안 바뀐 자리(`seat`)는 매 장 다시 읽는다.
  }, [flight?.seq, flight?.way]);

  const { destination = talk.form } = props;
  const calling = destination !== "away";
  const leaving = destination === "chat" || destination === "deck";
  // 접었다가 곧바로 다시 열면 떠나는 것도 새로 시작한다.
  const leaveNonce = leaving ? talk.selectionNonce : 0;
  useEffect(() => {
    runtimeRef.current?.setSelected(calling, leaving);
  }, [calling, leaving, leaveNonce]);

  useEffect(() => {
    runtimeRef.current?.setBehaviorPreferences(preferences);
  }, [preferences]);

  useEffect(() => {
    runtimeRef.current?.setMotion(motion);
  }, [motion]);

  useEffect(() => {
    runtimeRef.current?.setBatteryStillActive(batteryStillActive);
  }, [batteryStillActive]);

  useEffect(() => {
    runtimeRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    if (avatarFuzz !== undefined) runtimeRef.current?.setFuzz(avatarFuzz);
  }, [avatarFuzz]);

  const roamOptions: readonly { readonly value: CompanionMotionMode; readonly label: string }[] = [
    { value: "still", label: t("companion.menu.motionStill") },
    { value: "calm", label: t("companion.menu.motionCalm") },
    { value: "lively", label: t("companion.menu.motionLively") },
  ];
  const motionLevelOptions: readonly { readonly value: ConsoleMotionLevel; readonly label: string }[] = [
    { value: "light", label: t("companion.menu.motionLevelLight") },
    { value: "default", label: t("companion.menu.motionLevelDefault") },
    { value: "smooth", label: t("companion.menu.motionLevelSmooth") },
  ];
  const sizeLimit = resolveCompanionMaxActorSizePx(workArea.width, workArea.height);
  const sizePx = resolveCompanionActorSizePx(workArea.width, workArea.height, preferences.actorSize);
  const sizeOptions: readonly { readonly value: CompanionActorSize; readonly label: string }[] = [
    { value: "auto", label: t("companion.menu.sizeAuto") },
    { value: COMPANION_MIN_ACTOR_SIZE, label: t("companion.menu.sizeSmall") },
    { value: 45, label: t("companion.menu.sizeMedium") },
    { value: COMPANION_MAX_ACTOR_SIZE, label: t("companion.menu.sizeLarge") },
  ];
  const isSize = (value: CompanionActorSize): boolean => value === "auto" || preferences.actorSize === "auto"
    ? value === preferences.actorSize
    : sizePx === Math.min(value, sizeLimit);
  const saveSizeDraft = (): void => {
    if (sizeDraft !== null && sizeDraft !== savedPreferences.actorSize) applyPreferencesPatch({ actorSize: sizeDraft });
  };
  const menuItem = (action: string, label: string, run: () => void) => (
    <button
      type="button"
      role="menuitem"
      className="companion-overlay-menu-item"
      data-companion-menu-action={action}
      onClick={() => {
        closeContextMenu();
        run();
      }}
    >
      <span>{label}</span>
    </button>
  );
  const menuToggle = (key: CompanionMenuToggle, label: string) => (
    <button
      key={key}
      type="button"
      role="menuitemcheckbox"
      aria-checked={preferences[key]}
      className="companion-overlay-menu-item companion-overlay-menu-toggle"
      data-companion-menu-toggle={key}
      onClick={() => applyPreferencesPatch({ [key]: !preferences[key] })}
    >
      <span>{label}</span>
      <span className="companion-overlay-menu-check" aria-hidden="true">{preferences[key] ? "✓" : ""}</span>
    </button>
  );
  const markerLayout = marker ? computeOverlayMarkerLayout(marker, workArea, speaks) : null;
  const openNotice = (notice: CompanionNotice): void => {
    closeContextMenu();
    setListOpen(false);
    runtimeRef.current?.setBadgeHovering(false);
    runtimeRef.current?.openChat(notice);
  };
  const openFinished = (work: CompanionFinishedWork): void => {
    closeContextMenu();
    finished.open(work);
    runtimeRef.current?.setBadgeHovering(false);
    runtimeRef.current?.openChat({ kind: "review", id: work.id, connectionId: work.connectionId });
  };
  const leaveWays = (): void => {
    waysRef.current?.close(true);
    if (chatOpen && callbacks?.onResumeWriting) {
      callbacks.onResumeWriting();
      return;
    }
    const button = hitRef.current;
    if (!waysBoxRef.current?.contains(document.activeElement) || !button) return;
    returningFocus.current = true;
    button.focus({ preventScroll: true });
    returningFocus.current = false;
  };
  // 머리 위의 배지와 이름표가 발밑으로 내려오는 자리에서는 칩이 옆으로 비킨다.
  const chipSpot = anchor && placeWorkChip(anchor, workArea, work.length, (markerLayout?.edgeY ?? "above") === "below" || anchor.y < OVERLAY_MARKER_TALL_TOP_FLIP_ZONE_PX);
  const chipAvoidY: CompanionChipAvoidY | null = anchor && work.length > 0 && callbacks?.onSidePanel && chipSpot?.beside
    ? { side: chipSpot.x < 0 ? "left" : "right", top: anchor.y + chipSpot.y, bottom: anchor.y + chipSpot.y + WORK_CHIP_HEIGHT }
    : null;
  const chipIds = !commodore && callbacks?.onChip ? ADMIRAL_ALL_CHIPS : CHAT_ONLY_CHIPS;
  /** 칩은 펴 둔 왼쪽과 오른쪽 칸 사이에서 바깥쪽을 고른다. */
  const chipsAt = (from: CompanionPlacementAnchor) => {
    const left = props.leftPanel ?? 0;
    const area = { width: Math.max(1, bubbleArea.width - left), height: workArea.height };
    const shifted = { ...from, x: from.x - left };
    const at = ({ x, y }: { readonly x: number; readonly y: number }) => scaled({ x: x + left, y }, toCss);
    if (chipIds === CHAT_ONLY_CHIPS) return { chat: at(computeCompanionChatChip(area, shifted, chipAvoidY)) };
    const { chat, list, flow, console } = computeAdmiralChips(area, shifted, chipAvoidY);
    return { chat: at(chat), list: at(list), flow: at(flow), console: at(console) };
  };
  const noticeHover = {
    onPointerEnter: () => runtimeRef.current?.setBadgeHovering(true),
    onPointerLeave: () => runtimeRef.current?.setBadgeHovering(false),
  };

  return (
    <div
      ref={stageRef}
      className="companion-overlay-stage"
      data-pointer-target={pointerTarget}
      data-companion-hover={isHoveringActor ? "true" : "false"}
      data-companion-dragging={isDraggingActor ? "true" : "false"}
      data-companion-visible={visible ? "true" : "false"}
      data-companion-flying={flying || undefined}
      data-companion-chat={talk.form === "chat" || undefined}
      data-companion-theme={theme}
      data-companion-reduced={still || undefined}
    >
      <div ref={surfaceRef} className="companion-overlay-surface">
        <div ref={flightRef} className="companion-overlay-flight">
          <canvas
            ref={canvasRef}
            className="companion-overlay-canvas"
            aria-label={pointerTarget === "actor" ? undefined : t("companion.overlay.canvasAria")}
            aria-hidden={pointerTarget === "actor" || undefined}
          />
        </div>
        {pointerTarget === "actor" && (
          <button
            ref={hitRef}
            type="button"
            className="companion-overlay-hit"
            hidden
            aria-label={t("companion.admiral")}
            aria-haspopup="dialog"
            aria-expanded={chatOpen}
            data-testid="companion-actor"
          />
        )}
      </div>
      {visible && !flying && marker && markerLayout && (
        <div className="companion-overlay-markers">
          <div
            className="companion-overlay-marker"
            data-companion-hovered={marker.isHovered ? "true" : "false"}
            data-edge-x={markerLayout.edgeX}
            data-edge-y={markerLayout.edgeY}
            style={speaks && lift ? { ...markerLayout.style, translate: `0 ${lift}px` } : markerLayout.style}
          >
            {finished.current ? (
              <div {...noticeHover}>
                <CompanionFinishedText
                  key={finished.current.id}
                  locale={resolveCompanionLocale(locale)}
                  work={finished.current}
                  centerPx={markerLayout.edgeX === "center" ? marker.xRatio * workArea.width : null}
                  openWidth={bubbleArea.width}
                  t={t}
                  onOpen={() => openFinished(finished.current!)}
                  onSeen={finished.markSeen}
                />
              </div>
            ) : showsReport ? (
              <span className="companion-overlay-nametag is-report-ready" data-companion-report-ready="">
                <WorldIcon name="confetti" size={11} />
                <span className="companion-overlay-nametag-text">{t("companion.reportReady")}</span>
              </span>
            ) : marker.isHovered && notices.length === 0 && (
              <span className="companion-overlay-nametag" data-companion-nametag="" aria-hidden="true">
                <span className="companion-overlay-nametag-text">{props.offline ? t("companion.commodore.offline") : marker.name}</span>
              </span>
            )}
            {(showsMark || notices.length > 0) && (
              <div className="companion-overlay-marks" {...noticeHover}>
                {showsMark && <CompanionFinishedMark t={t} onOpen={() => openFinished(finished.passed!)} />}
                {notices.length > 0 && <CompanionNoticeBadges notices={notices} actorSizePx={marker.actorSizePx} t={t} onOpen={openNotice} />}
              </div>
            )}
          </div>
          {listOpen && !speaks && notices.length > 0 && (
            <div {...noticeHover}>
              <CompanionNoticeList
                notices={notices}
                marker={marker}
                workArea={workArea}
                openWidth={bubbleArea.width}
                badgesBelow={markerLayout.edgeY === "below"}
                locale={resolveCompanionLocale(locale)}
                t={t}
                onOpen={openNotice}
              />
            </div>
          )}
        </div>
      )}
      {callbacks?.onSidePanel && (
        <CompanionWorkChip
          ref={workChipRef}
          kinds={visible && !flying && anchor ? work : NO_WORK}
          open={props.sidePanel?.own === true}
          offset={chipSpot ? scaled({ x: chipSpot.x, y: chipSpot.y }, toCss) : NO_OFFSET}
          accent={commodore ? tone ? toneAccent(tone) : undefined : admiralAccent}
          label={t("companion.work.open", { name: commodore ? commodoreName : t("companion.admiral"), kinds: work.map((kind) => t(`companion.work.${kind}`)).join(", ") })}
          onPress={() => {
            runtimeRef.current?.setBadgeHovering(false);
            waysRef.current?.close();
            callbacks.onSidePanel?.();
          }}
          onHover={(hovering) => runtimeRef.current?.setBadgeHovering(hovering)}
        />
      )}
      {anchor && (
        <CompanionAdmiralChips
          ids={chipIds}
          shown={chipsEnabled}
          open={commodore ? { chat: chatOpen } : { ...(props.openChips ?? NO_CHIPS), chat: chatOpen }}
          near={chipsNear}
          at={chipsAt(anchor)}
          accent={commodore ? tone ? toneAccent(tone) : undefined : admiralAccent}
          groupLabel={t("companion.ways.aria")}
          labels={{ chat: t("companion.ways.openChat"), list: t("companion.chips.list"), flow: t("companion.ways.openFlow"), console: t("companion.ways.openConsole") }}
          groupRef={waysBoxRef}
          onPress={(id) => {
            runtimeRef.current?.setBadgeHovering(false);
            waysRef.current?.close(true);
            if (id === "chat") {
              tell({ type: "toggle-chat" });
              return;
            }
            const connectionId = sourceRef.current?.getAdmiral()?.connectionId;
            if (connectionId) callbacks?.onChip?.(id, { connectionId, anchor });
          }}
          onHover={(hovering) => {
            overChip.current = hovering;
            runtimeRef.current?.setBadgeHovering(hovering);
          }}
          onLeave={leaveWays}
        />
      )}
      {showsWords && anchor && talk.words && (
        <div
          onPointerEnter={() => { setOverWords(true); noticeHover.onPointerEnter(); }}
          onPointerLeave={() => { setOverWords(false); noticeHover.onPointerLeave(); }}
        >
          <AdmiralWords
            words={talk.words}
            said={speech.said}
            reply={speech.reply}
            anchor={scaled(anchor, toCss)}
            workArea={scaled(bubbleArea, toCss)}
            t={t}
            locale={resolveCompanionLocale(locale)}
            onOpenLink={callbacks?.onOpenLink}
            onPress={(type) => { runtimeRef.current?.setBadgeHovering(false); tell({ type }); }}
            onSeen={wordsSeen}
            onPassed={wordsPassed}
            onBounds={noteWordsBounds}
            from={cameFrom.current && scaled(cameFrom.current, toCss)}
            held={folding}
            onShown={wordsShown}
          />
        </div>
      )}
      {berth && visible && !flying && !folding && anchor && talk.form === "away" && (!hasWords || talk.words?.phase === "passed") && (
        <div {...noticeHover}>
          <AdmiralBerth
            plan={berth}
            tone={theme}
            anchor={scaled(anchor, toCss)}
            workArea={scaled(bubbleArea, toCss)}
            raised={hasWords}
            t={t}
            onOpen={() => { runtimeRef.current?.setBadgeHovering(false); tell({ type: "planning", on: true }); }}
          />
        </div>
      )}
      {visible && contextMenu !== null && (
        <>
          <div
            ref={menuRef}
            onMouseMove={handleMenuMove}
            onMouseLeave={cancelMenuHover}
            className="companion-overlay-context-menu"
            role="menu"
            aria-label={t("companion.menu.aria")}
            data-companion-context-menu=""
            style={{ left: `${contextMenu.leftPx}px`, top: `${contextMenu.topPx}px` }}
          >
            <div className="companion-overlay-menu-header">{t("companion.admiral")}</div>
            {!commodore && (
              <>
                {menuItem("open-plan", t("companion.menu.openPlan"), () => runtimeRef.current?.openChat("plan"))}
                <div className="companion-overlay-menu-sep" role="separator" />
              </>
            )}
            <div className="companion-overlay-menu-group">
              <div className="companion-overlay-menu-label-row">
                <span className="companion-overlay-menu-label">{t("companion.menu.sizeSection")}</span>
              </div>
              <div className="companion-overlay-menu-segmented is-four" role="group" aria-label={t("companion.menu.sizeSection")}>
                {sizeOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSize(option.value)}
                    className={`companion-overlay-menu-seg${isSize(option.value) ? " is-active" : ""}`}
                    data-companion-menu-size={option.value}
                    onClick={() => applyPreferencesPatch({ actorSize: option.value })}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <input
                type="range"
                className="companion-overlay-menu-slider"
                aria-label={t("companion.menu.sizeSection")}
                min={COMPANION_MIN_ACTOR_SIZE}
                max={sizeLimit}
                value={sizePx}
                onChange={(event) => setSizeDraft(event.target.valueAsNumber)}
                onPointerUp={saveSizeDraft}
                onKeyUp={saveSizeDraft}
                onBlur={saveSizeDraft}
              />
            </div>
            <div className="companion-overlay-menu-group">
              <div className="companion-overlay-menu-label-row">
                <span className="companion-overlay-menu-label">{t("companion.menu.roamSection")}</span>
                {batteryStillActive && (
                  <span className="companion-overlay-menu-hint" data-companion-battery-hint="true">
                    {t("companion.menu.batterySaverActive")}
                  </span>
                )}
              </div>
              <div className="companion-overlay-menu-segmented" role="group" aria-label={t("companion.menu.roamSection")}>
                {roamOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={preferences.motionMode === option.value}
                    className={`companion-overlay-menu-seg${preferences.motionMode === option.value ? " is-active" : ""}`}
                    data-companion-menu-motion={option.value}
                    onClick={() => applyPreferencesPatch({ motionMode: option.value })}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="companion-overlay-menu-group">
              <div className="companion-overlay-menu-label-row">
                <span className="companion-overlay-menu-label">{t("companion.menu.motionSection")}</span>
              </div>
              <div className="companion-overlay-menu-segmented" role="group" aria-label={t("companion.menu.motionSection")}>
                {motionLevelOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={motion === option.value}
                    className={`companion-overlay-menu-seg${motion === option.value ? " is-active" : ""}`}
                    data-companion-menu-motion-level={option.value}
                    onClick={() => applyMotion(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="companion-overlay-menu-sep" role="separator" />
            {menuToggles.map((key) => menuToggle(key, t(`companion.menu.${key}`)))}
            {displays && displays.length > 1 && callbacks?.onSelectDisplay && (
              <button
                ref={displayTriggerRef}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={displaysOpen}
                className={`companion-overlay-menu-item${displaysOpen ? " is-submenu-open" : ""}`}
                data-companion-menu-action="displays"
                onClick={handleDisplaysTriggerClick}
              >
                <span>{t("companion.menu.displaySection")}</span>
                <span className="companion-overlay-menu-chevron" aria-hidden="true">{opensLeft ? "◂" : "▸"}</span>
              </button>
            )}
            {!commodore && menuItem("reset-position", t("companion.menu.resetPosition"), () => {
              if (callbacks?.onResetPosition) callbacks.onResetPosition();
              else runtimeRef.current?.resetPosition();
            })}
            {commodore && (
              <>
                <div className="companion-overlay-menu-sep" role="separator" />
                {menuItem("return", t("companion.commodore.return"), commodore.onReturn)}
              </>
            )}
            {callbacks?.onSnooze && (
              <>
                <div className="companion-overlay-menu-sep" role="separator" />
                {menuItem("snooze", t(pointerTarget === "actor" ? "companion.menu.snooze" : "companion.menu.hide"), callbacks.onSnooze)}
              </>
            )}
          </div>
          {displaysOpen && submenuPos && (
            <div
              ref={submenuRef}
              className="companion-overlay-submenu"
              role="menu"
              aria-label={t("companion.menu.displaySection")}
              style={{ left: `${submenuPos.leftPx}px`, top: `${submenuPos.topPx}px` }}
            >
              {displays?.map((display) => (
                <button
                  key={display.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={display.active}
                  className="companion-overlay-menu-item companion-overlay-menu-toggle"
                  data-companion-menu-display={display.id}
                  onClick={() => {
                    closeContextMenu();
                    callbacks?.onSelectDisplay?.(display.id);
                  }}
                >
                  <span className="companion-overlay-menu-display-label">{display.label}</span>
                  <span className="companion-overlay-menu-check" aria-hidden="true">{display.active ? "✓" : ""}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export interface CompanionOverlayMountOptions {
  readonly transport: CompanionHostTransport;
  /** 주면 제독이 아니라 이 사령관이 선다. */
  readonly commodore?: CompanionStageCommodore | undefined;
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly onActorHitChange?: ((hit: CompanionActorProjection | null) => void) | undefined;
  readonly onRuntimeReady?: ((runtime: Companion3dRuntimeHandle | null) => void) | undefined;
  readonly onServerMotionChanged?: ((motion: ConsoleMotionLevel) => void) | undefined;
}

export interface CompanionOverlayMountHandle {
  update(patch: Partial<CompanionOverlayMountState>): void;
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
  syncExternalPointer(pointer: { readonly x: number; readonly y: number } | null): void;
  resetPosition(): void;
  getSource(): CompanionAdmiralSource | null;
  /** 지금 서 있거나, 비켜 가는 중이면 가서 설 자리(작업 영역 좌표). */
  getStandingPoint(): { readonly x: number; readonly y: number } | null;
  /** 발밑의 칩이 차지하는 높이. 없으면 0이다. */
  getChipHeight(): number;
  getPerfStats(): CompanionRenderPerfStats | null;
  unmount(): void;
}

export function mountCompanionOverlay(
  container: HTMLElement,
  initialState: CompanionOverlayMountState,
  options: CompanionOverlayMountOptions,
): CompanionOverlayMountHandle {
  let state: CompanionOverlayMountState = { ...initialState };
  let unmounted = false;
  let activeSource: CompanionAdmiralSource | null = null;
  let activeRuntime: Companion3dRuntimeHandle | null = null;
  let pendingPointer: { readonly value: { readonly x: number; readonly y: number } | null } | null = null;
  const root: Root = createRoot(container);

  const handleRuntimeReady = (runtime: Companion3dRuntimeHandle | null): void => {
    activeRuntime = runtime;
    if (runtime && pendingPointer !== null) {
      runtime.syncExternalPointer(pendingPointer.value);
      pendingPointer = null;
    }
    options.onRuntimeReady?.(runtime);
  };

  /** macOS 외부 포인터 폴링에서도 배지 위에서는 클릭 통과를 푼다. */
  const isOverBadge = (pointer: { readonly x: number; readonly y: number } | null): boolean =>
    isOverHitTarget(container.querySelector(".companion-overlay-surface"), pointer, state.workArea);

  const render = (): void => {
    root.render(
      <CompanionOverlayStage
        {...state}
        {...options}
        onSourceReady={(source) => { activeSource = source; }}
        onRuntimeReady={handleRuntimeReady}
      />,
    );
  };

  render();

  return {
    update(patch) {
      if (unmounted) return;
      state = { ...state, ...patch };
      render();
    },
    invalidateAppearance(kind) {
      // 소스가 아직 없으면 곧 처음 읽을 값이 이미 최신이다.
      activeSource?.invalidateAppearance(kind);
    },
    syncExternalPointer(pointer) {
      if (unmounted) return;
      if (!activeRuntime) {
        pendingPointer = { value: pointer };
        return;
      }
      activeRuntime.setBadgeHovering(isOverBadge(pointer));
      activeRuntime.syncExternalPointer(pointer);
    },
    resetPosition() {
      activeRuntime?.resetPosition();
    },
    getSource() {
      return activeSource;
    },
    getStandingPoint: () => activeRuntime?.getStandingPoint() ?? null,
    getChipHeight: () => container.querySelector(".companion-work-chip[data-on]") ? WORK_CHIP_HEIGHT + 18 : 0,
    getPerfStats() {
      return window.__fleetCompanionPerf?.() ?? null;
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      activeSource = null;
      activeRuntime = null;
      root.unmount();
    },
  };
}
