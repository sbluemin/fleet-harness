import type { ConsoleLocale } from "@fleet-console/i18n";
import { getConsoleAreaRect, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import {
  Fragment,
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";

import {
  formatCommodoreStatusLabel,
  formatCommodoreStepLabel,
  isCommodoreRunStep,
} from "../../shared/commodore-status-projection.js";
import type {
  WorldAdmiralRuntimeState,
  WorldAdmiralStarState,
  WorldCameraMode,
  WorldDistrictSpec,
  WorldInteractionMode,
  WorldLifecycleState,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type {
  WorldActorLabelMeta,
  WorldFrameOverlayPositions,
} from "../engine/world-runtime.js";
import { setWorldPerfSkyPins } from "../engine/village-aura-controller.js";
import { formatActorInteractAria, getWorldT } from "../i18n/index.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import { resolveVillageSkyPinStatus } from "../village-aura-state.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import { resolvePlayerCurrentZone } from "../world-projection.js";
import { setCurrentZone } from "../world-store.js";
import {
  formatWorldActorSignpostAnchor,
  formatWorldStaticSignpostAnchor,
  formatWorldVillageSignpostAnchor,
  isWorldSignpostDisplayable,
  resolveVisibleWorldSignpostElement,
  type WorldPresencePanel,
} from "../world-presence.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { stripInlineMarkdown } from "./world-inline-markdown.js";
import "./world-live-ticker.css";

/**
 * Direct-DOM 3D 투영 라벨 오버레이 (`translate3d` 0Hz 갱신 + 거리 LOD `opacity`/`scale`).
 *
 * - 캐릭터 이름표·말풍선·상호작용 힌트, 사령관 마을 푯말, 길드 회관/모닥불/퀘스트 게시판 표식,
 *   구역 호버 툴팁을 렌더링한다.
 * - 원거리 말풍선(≥32m) 숨김, 원거리 마을 배지(≥55m) 페이드/축소, 화면 가장자리 안전 여백,
 *   상단 HUD 침범 방지 페이드, 2D 바운딩 겹침 회피(근거리 우선)를 0-GC로 수행한다.
 */

const POS_DEADZONE_PX = 0.5;
const LOD_EPSILON = 0.02;
const COLLIDE_X_THRESHOLD_PX = 128;
const COLLIDE_Y_THRESHOLD_PX = 30;
const ATTENTION_EXTRA_HEIGHT_PX = 28;
const WORK_TICKER_EXTRA_HEIGHT_PX = 26;
const WORK_TICKER_BOX_WIDTH_PX = 192;
const SPEECH_EXTRA_HEIGHT_PX = 66;
const SPEECH_LONG_EXTRA_HEIGHT_PX = 86;
const SPEECH_LONG_CHAR_THRESHOLD = 22;
const SPEECH_BOX_WIDTH_PX = 264;
const SPEECH_AVOID_MAX_SHIFT_PX = 124;
const VILLAGE_BOX_WIDTH_PX = 192;
const VILLAGE_SIGN_BOX_HEIGHT_PX = 30;
const VILLAGE_GROUND_MAX_SHIFT_PX = 64;
const SKY_PIN_BOX_WIDTH_PX = 144;
const SKY_PIN_COMPACT_BOX_WIDTH_PX = 98;
const SKY_PIN_BOX_HEIGHT_PX = 40;
const SKY_PIN_MAX_SHIFT_PX = 104;
const SKY_PIN_RING3_WORLD_R_M = 62;
const SKY_PIN_COMPACT_DISTANCE_M = 48;
const LANDMARK_BOX_WIDTH_PX = 148;
const LANDMARK_WIDE_BOX_WIDTH_PX = 176;
const COLLIDE_MAX_SHIFT_PX = 76;
const COLLIDE_FAR_DISTANCE_M = 18;
const COLLIDE_FADED_OPACITY = 0.5;
const SPEECH_HIDE_DISTANCE_M = 32;
const SKY_PIN_FADE_START_M = 24;
const SKY_PIN_FADE_END_M = 140;
const VILLAGE_GROUND_FADE_START_M = 20;
const VILLAGE_GROUND_HIDE_DISTANCE_M = 28;
const ACTOR_GROUND_FADE_START_M = 20;
const ACTOR_GROUND_HIDE_DISTANCE_M = 26;
const ACTOR_CROWD_RADIUS_M = 14;
const ACTOR_CROWD_MIN_ACTORS = 3;
const ACTOR_CROWD_DIST_START_M = 2.6;
const ACTOR_CROWD_DIST_SPAN_M = 10.4;
const ACTOR_SOLO_DIST_FADE_START_M = 8;
const ACTOR_SOLO_DIST_FADE_SPAN_M = 12;
const ACTOR_FLIGHT_FADE_START_M = 10;
const ACTOR_FLIGHT_HIDE_DISTANCE_M = 14;
const ACTOR_FLIGHT_CAM_FADE_START_M = 16;
const ACTOR_FLIGHT_CAM_HIDE_DISTANCE_M = 22;
const EDGE_SAFE_PADDING_PX = 14;
const TOP_HUD_CLEARANCE_PX = 80;
const TOP_HUD_HARD_HIDE_PX = 64;
const TOP_HUD_RIGHT_WIDTH_PX = 560;
const TOP_HUD_LEFT_WIDTH_PX = 380;
const ONBOARDING_HINT_CLEARANCE_PX = 104;
const ONBOARDING_HINT_HARD_HIDE_PX = 82;
const MINIMAP_CLEARANCE_W_PX = 196;
const MINIMAP_CLEARANCE_H_PX = 196;
const TACTICAL_MAP_FALLBACK_W_PX = 468;
const TACTICAL_MAP_FALLBACK_H_PX = 476;
const FLIGHT_BANNER_CLEARANCE_H_PX = 68;
const FLIGHT_BANNER_SAFE_PAD_PX = 12;
/** 좌하단 고정 채팅(left: 사이드바 + 12px) 기준 펼친 채팅 기본 폭·접힌 앰비언트 폴백 폭. */
const CHAT_SHELL_LEFT_GAP_PX = 12;
const EXPANDED_CHAT_WIDTH_PX = 680;
const AMBIENT_CHAT_FALLBACK_WIDTH_PX = 320;
const EXPANDED_CHAT_HEIGHT_PX = 340;
const AMBIENT_CHAT_SAFE_PAD_X_PX = 10;
const AMBIENT_CHAT_SAFE_PAD_Y_PX = 10;
const AMBIENT_CHAT_MAX_LIFT_PX = 260;
const AMBIENT_CHAT_MAX_SIDE_SHIFT_PX = 140;
const STANDUP_CARD_BOX_WIDTH_PX = 180;
const STANDUP_CARD_BOX_HEIGHT_PX = 76;
const STANDUP_PILL_BOX_HEIGHT_PX = 22;
const STANDUP_PILL_MIN_WIDTH_PX = 44;
const STANDUP_PILL_MAX_WIDTH_PX = 104;
const STANDUP_CARD_MAX_SHIFT_PX = 108;
/** 5명 이상 다열 점호에서는 뒷줄 사령관 얼굴 가림을 막기 위해 상단 풀 요약 카드를 접고 콤팩트 필로 통일한다. */
const STANDUP_FULL_CARD_MAX_PARTICIPANTS = 4;
/** 다열 점호 콤팩트 이름표 레인 수직 간격(22px 필 + 4px 여백). */
const STANDUP_PILL_LANE_STEP_Y = 26;
/** 다열 점호 콤팩트 이름표가 대열 실제 정수리 위 최대 4레인 띠 안에서 겹침 없이 펼쳐지도록 허용한다. */
const STANDUP_PILL_MAX_ABOVE_HEADS_PX = 112;
/** 개별 사령관 이름표가 본인 머리 상단에서 과이탈하지 않으면서 18명 3열 겹침을 해소할 수 있는 수직 이동 상한. */
const STANDUP_PILL_MAX_ACTOR_DRIFT_UP_PX = 128;
const STANDUP_DOCK_CLEARANCE_H_PX = 312;
/** 점호 도크 상단 테두리·크레스트와 3D 이름표 하단 사이 최소 안전 여백(px). */
const STANDUP_DOCK_TOP_BUFFER_PX = 24;
const STANDUP_DOCK_HALF_W_PX = 390;
const STANDUP_ACTOR_FACE_HALF_W_PX = 30;
const STANDUP_ACTOR_FACE_MIN_HALF_W_PX = 18;
const STANDUP_FULL_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, -34],
  [-56, 0],
  [56, 0],
  [-96, -24],
  [96, -24],
  [0, -84],
  [0, 84],
  [-116, 0],
  [116, 0],
  [-84, -84],
  [84, -84],
];
const STANDUP_PILL_X_OFFSETS: readonly number[] = [
  0, -14, 14, -28, 28, -44, 44, -62, 62,
];
const STANDUP_PILL_ABOVE_Y_OFFSETS: readonly number[] = [
  -4, -30, -56, -82,
];
const STANDUP_PILL_BELOW_Y_OFFSETS: readonly number[] = [
  0, 26,
];
const STANDUP_PILL_BODY_CLOSE_OFFSETS: readonly (readonly [number, number, "above" | "below"])[] = [
  [0, -27, "above"],
  [0, -32, "above"],
  [-14, -27, "above"],
  [14, -27, "above"],
  [-14, -32, "above"],
  [14, -32, "above"],
  [-26, -27, "above"],
  [26, -27, "above"],
  [0, 27, "below"],
  [0, 32, "below"],
  [-14, 27, "below"],
  [14, 27, "below"],
  [-26, 27, "below"],
  [26, 27, "below"],
];

function estimateStandupPillWidthPx(name: string, hasBadge: boolean): number {
  let units = 0;
  for (let i = 0; i < name.length; i += 1) {
    units += name.charCodeAt(i) > 0x7f ? 1.05 : 0.65;
  }
  const estimated = Math.ceil(26 + units * 11 + (hasBadge ? 18 : 0));
  return Math.max(STANDUP_PILL_MIN_WIDTH_PX, Math.min(STANDUP_PILL_MAX_WIDTH_PX, estimated));
}

interface DeclutterSlot {
  key: string;
  el: HTMLDivElement | null | undefined;
  x: number;
  y: number;
  baseX: number;
  baseY: number;
  bodyY: number;
  headY: number;
  feetY: number;
  isFrontEdge: boolean;
  boxWidth: number;
  boxHeight: number;
  compactBoxWidth: number;
  compactBoxHeight: number;
  maxShift: number;
  priority: number;
  distance: number;
  distant: boolean;
  hideSpeech: boolean;
  hasSpeech: boolean;
  opacity: number;
  scale: number;
  speechOffsetY: number;
  zIndex: number;
  focusTier: "none" | "focus" | "dim";
}

function clearUnusedDeclutterSlots(pool: DeclutterSlot[], fromIndex: number): void {
  for (let i = fromIndex; i < pool.length; i += 1) {
    const slot = pool[i];
    if (slot) slot.el = null;
  }
}

const SPEECH_BADGES: Readonly<Record<string, { readonly icon: WorldIconName; readonly tone: WorldIconTone }>> = {
  wake: { icon: "systemWake", tone: "amber" },
  ask: { icon: "question", tone: "amber" },
  tool: { icon: "tool", tone: "cerulean" },
  warn: { icon: "warning", tone: "warn" },
  chat: { icon: "chat", tone: "teal" },
  quest: { icon: "scroll", tone: "amber" },
  rally: { icon: "rally", tone: "amber" },
  gift: { icon: "crate", tone: "rose" },
  baton: { icon: "baton", tone: "cerulean" },
  party: { icon: "confetti", tone: "amber" },
  greet: { icon: "greet", tone: "rose" },
  cheer: { icon: "cheer", tone: "amber" },
  highfive: { icon: "highfive", tone: "rose" },
  // 현장 활동 말풍선(choreography-director.ts resolveFieldActivityCallout) 8종 매핑
  think: { icon: "sparkle", tone: "cerulean" },
  read: { icon: "inspect", tone: "cerulean" },
  edit: { icon: "tool", tone: "teal" },
  run: { icon: "fire", tone: "amber" },
  review: { icon: "scroll", tone: "amber" },
  fetch: { icon: "compass", tone: "cerulean" },
  delegate: { icon: "rally", tone: "amber" },
  work: { icon: "sparkle", tone: "teal" },
};

const LIVE_STEP_STYLE: Readonly<Record<string, { readonly icon: WorldIconName; readonly tone: WorldIconTone }>> = {
  think: { icon: "sparkle", tone: "cerulean" },
  read: { icon: "inspect", tone: "cerulean" },
  edit: { icon: "tool", tone: "teal" },
  run: { icon: "fire", tone: "amber" },
  fetch: { icon: "compass", tone: "cerulean" },
  delegate: { icon: "rally", tone: "amber" },
  text: { icon: "chat", tone: "teal" },
  compact: { icon: "memory", tone: "cerulean" },
};

interface ResolvedLiveWorkTicker {
  readonly step: string | null;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly label: string;
}

function resolveLiveWorkTicker(
  lbl: WorldActorLabelMeta,
  isEn: boolean,
): ResolvedLiveWorkTicker | null {
  if (lbl.state !== "running") return null;
  const locale = isEn ? "en" : "ko";
  const rawStep = lbl.workTicker?.step ?? lbl.workStep ?? null;
  const style = rawStep ? LIVE_STEP_STYLE[rawStep] : undefined;
  const tickerLabel = lbl.workTicker?.label?.trim();
  const fallbackLabel = isCommodoreRunStep(rawStep)
    ? formatCommodoreStepLabel(rawStep, locale)
    : formatCommodoreStepLabel(null, locale);
  return {
    step: rawStep,
    icon: style?.icon ?? "sparkle",
    tone: style?.tone ?? "teal",
    label: tickerLabel && tickerLabel.length > 0 ? tickerLabel : fallbackLabel,
  };
}

function resolveReviewBadge(
  state: WorldActorLabelMeta["state"],
  isEn: boolean,
): { readonly icon: WorldIconName; readonly tone: WorldIconTone; readonly label: string } | null {
  if (state === "review") {
    return { icon: "scroll", tone: "amber", label: isEn ? "Awaiting Review" : "검토 대기" };
  }
  return null;
}

function resolveAdmiralStatusBadge(
  starState: WorldAdmiralStarState,
  hasError: boolean,
  isEn: boolean,
): { readonly icon: WorldIconName; readonly tone: WorldIconTone; readonly label: string } | null {
  if (hasError) {
    return { icon: "warning", tone: "warn", label: isEn ? "Error" : "오류" };
  }
  switch (starState) {
    case "working":
      return { icon: "sparkle", tone: "teal", label: isEn ? "Working" : "작업 중" };
    case "complete":
      return { icon: "confetti", tone: "teal", label: isEn ? "Complete" : "완료" };
    case "attention":
      return { icon: "question", tone: "amber", label: isEn ? "Needs input" : "확인 필요" };
    default:
      return null;
  }
}

function parseSpeech(raw: string): {
  readonly badge: { readonly icon: WorldIconName; readonly tone: WorldIconTone } | null;
  readonly text: string;
} {
  const trimmed = raw.trimStart();
  const match = /^\[([a-z][a-z0-9_-]+)\]\s*(.*)$/i.exec(trimmed);
  if (match) {
    const badge = SPEECH_BADGES[match[1]!.toLowerCase()] ?? null;
    const body = stripInlineMarkdown(match[2]!.trimStart());
    if (badge) return { badge, text: body };
    // 미등록 내부 활동 [tag] 접두어는 원문 그대로 노출하지 않고 본문만 안전하게 표시한다.
    if (body.length > 0) return { badge: null, text: body };
  }
  return { badge: null, text: stripInlineMarkdown(raw) };
}

interface AppliedAnchorState {
  x: number;
  y: number;
  visible: boolean;
  distant: boolean;
  hideSpeech: boolean;
  opacity: number;
  scale: number;
  speechOffsetY: number;
  zIndex: number;
  focusTier: "none" | "focus" | "dim";
}

export type WorldActiveInteractTarget =
  | "mailbox"
  | "paradeBell"
  | "guildHall"
  | "roundtable"
  | "windmill"
  | "trophyStatue"
  | "actor"
  | "campfire"
  | "pond"
  | "fishing"
  | null;

export interface WorldLabelsOverlayHandle {
  applyFramePositions(positions: WorldFrameOverlayPositions): void;
  getLastPlayerScreenPoint(): { readonly x: number; readonly y: number; readonly visible: boolean };
}

export interface WorldLabelsOverlayProps {
  readonly lifecycle: WorldLifecycleState;
  readonly cameraMode: WorldCameraMode;
  readonly interactionMode: WorldInteractionMode;
  readonly anyModalOpen: boolean;
  readonly photoMode: boolean;
  readonly cinemaMode?: boolean | undefined;
  readonly sittingAtCampfire: boolean;
  readonly playerLabelRevealed: boolean;
  readonly villages: readonly WorldVillageSpec[];
  readonly labelMetas: readonly WorldActorLabelMeta[];
  readonly hoveredDistrict: WorldDistrictSpec | null;
  readonly hoveredTrophyVillage?: WorldVillageSpec | null | undefined;
  readonly onOpenTrophyStatue?: ((village: WorldVillageSpec) => void) | undefined;
  readonly selectedDistrictId: string | null;
  readonly dragTargetVillageId: string | null;
  readonly totalUrgentCount: number;
  readonly taskforceCount?: number | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenAdmiralCustomizer: () => void;
  readonly onVillageSignPointerDown: (
    village: WorldVillageSpec,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => void;
  readonly onVillageSignClick: (village: WorldVillageSpec) => void;
  readonly onOpenWarRoom: () => void;
  readonly onOpenRoundtable?: (() => void) | undefined;
  readonly onSitAtCampfire: () => void;
  readonly onOpenQuestBoard: () => void;
  readonly onInteractActor: (actorId: string) => void;
  readonly onOpenUrgentActor?: ((actorId: string) => void) | undefined;
  readonly onHoverActor?: ((actorId: string | null) => void) | undefined;
  /** 낚시 중 등 액터 `[E] 상호작용` 배지 노출을 일시 억제할 때 `true`. */
  readonly suppressInteractPrompts?: boolean | undefined;
  /** 현재 `E` 키 입력 시 실행될 단일 최우선 대상 (중복 `[E]` 프롬프트 방지). */
  readonly activeInteractTarget?: WorldActiveInteractTarget | undefined;
  /** 제독 외형 꾸미기 등 클로즈업 화면에서 모든 3D 오버레이 이름표·푯말을 전면 숨길 때 `true`. */
  readonly suppressAllLabels?: boolean | undefined;
  /** 별빛 비행 모드 여부 (`false` 지상 시점에서는 28m 초과 원경 타 마을 푯말을 숨김). */
  readonly overviewMode?: boolean | undefined;
  /** 좌상단 1회성 조작 힌트 필 노출 여부(겹침 방지 안전 여백 확장). */
  readonly onboardingHintVisible?: boolean | undefined;
  /** 우하단 원형 레이더 미니맵 펼침 여부(미니맵 뒤 라벨 자동 페이드). */
  readonly minimapVisible?: boolean | undefined;
  /** 우하단 `[M]` 확장 전술 지도 열림 여부(전술 지도 뒤 라벨 자동 페이드). */
  readonly tacticalMapOpen?: boolean | undefined;
  /** 좌하단 확장 채팅창 활성 여부(채팅 패널 뒤 라벨 자동 페이드). */
  readonly chatActive?: boolean | undefined;
  /** 광장 아침 점호(Morning Standup) 활성 여부. */
  readonly standupOpen?: boolean | undefined;
  /** 점호 중인 사령관별 머리 위 요약 카드 데이터(`actorId` 키). */
  readonly standupEntriesByActorId?: ReadonlyMap<string, StandupCommodoreEntry> | undefined;
  /** 점호에서 현재 포커스된 사령관 ID. */
  readonly standupFocusedCommodoreId?: string | null | undefined;
  /** 이번 점호에서 확인 완료된 사령관 ID 집합. */
  readonly standupClearedIds?: ReadonlySet<string> | undefined;
  /** 방금 항목 처리 축하 연출이 발동한 사령관 ID. */
  readonly standupCelebratedId?: string | null | undefined;
  /** 머리 위 점호 요약 카드 클릭 시 해당 사령관 포커스 콜백. */
  readonly onSelectStandupCommodore?: ((commodoreId: string) => void) | undefined;
  /** 더 월드 공용 협업 표시층 타깃(`world:main`) — 보이는 푯말·라벨 앵커만 등록한다. */
  readonly presencePanel?: WorldPresencePanel | null | undefined;
  /** 단일 제독(`playerRig`) 4상태 배지 및 위임 `openAsks` 양쪽 `?` 배지 상태(선택). */
  readonly admiralLiveState?: Pick<
    WorldAdmiralRuntimeState,
    "enabled" | "starState" | "hasError" | "openAsksCount" | "openAsksByCommodoreId"
  > | null | undefined;
  /** 내 캐릭터(`playerRig`) 머리 위 `?`·상태 배지 클릭 시 제독 지휘실을 여는 콜백(선택). */
  readonly onOpenAdmiralCommandRoom?: (() => void) | undefined;
}

export const WorldLabelsOverlay = memo(
  forwardRef<WorldLabelsOverlayHandle, WorldLabelsOverlayProps>(function WorldLabelsOverlay(
    {
      lifecycle,
      cameraMode,
      interactionMode,
      anyModalOpen,
      photoMode,
      cinemaMode = false,
      sittingAtCampfire,
      playerLabelRevealed,
      villages,
      labelMetas,
      hoveredDistrict,
      hoveredTrophyVillage,
      onOpenTrophyStatue,
      selectedDistrictId,
      dragTargetVillageId,
      totalUrgentCount,
      taskforceCount = 0,
      locale,
      onOpenAdmiralCustomizer,
      onVillageSignPointerDown,
      onVillageSignClick,
      onOpenWarRoom,
      onOpenRoundtable,
      onSitAtCampfire,
      onOpenQuestBoard,
      onInteractActor,
      onOpenUrgentActor,
      onHoverActor,
      suppressInteractPrompts = false,
      activeInteractTarget,
      suppressAllLabels = false,
      overviewMode = false,
      onboardingHintVisible = false,
      minimapVisible = false,
      tacticalMapOpen = false,
      chatActive = false,
      standupOpen = false,
      standupEntriesByActorId,
      standupFocusedCommodoreId = null,
      standupClearedIds,
      standupCelebratedId = null,
      onSelectStandupCommodore,
      presencePanel = null,
      admiralLiveState = null,
      onOpenAdmiralCommandRoom,
    },
    ref,
  ) {
    const t = getWorldT(locale);
    const villagesRef = useRef(villages);
    villagesRef.current = villages;
    const villageCommodoreByIdRef = useRef<Map<string, string>>(new Map());
    villageCommodoreByIdRef.current.clear();
    for (let i = 0; i < villages.length; i += 1) {
      const v = villages[i]!;
      villageCommodoreByIdRef.current.set(v.id, v.commodoreId);
    }
    const hoveredTrophyVillageRef = useRef(hoveredTrophyVillage ?? null);
    hoveredTrophyVillageRef.current = hoveredTrophyVillage ?? null;
    const presencePanelRef = useRef<WorldPresencePanel | null>(presencePanel);
    presencePanelRef.current = presencePanel;
    const presenceAnchorsRef = useRef<
      Map<string, { readonly anchor: string; readonly element: HTMLElement; readonly off: () => void }>
    >(new Map());
    const overviewModeRef = useRef(overviewMode);
    overviewModeRef.current = overviewMode;
    useEffect(() => {
      if (!overviewMode) {
        setWorldPerfSkyPins(0);
      }
    }, [overviewMode]);
    const onboardingHintVisibleRef = useRef(onboardingHintVisible);
    onboardingHintVisibleRef.current = onboardingHintVisible;
    const standupOpenRef = useRef(standupOpen);
    standupOpenRef.current = standupOpen;
    const standupDockClearanceRef = useRef<number>(STANDUP_DOCK_CLEARANCE_H_PX);
    const standupEntriesByActorIdRef = useRef(standupEntriesByActorId);
    standupEntriesByActorIdRef.current = standupEntriesByActorId;
    const standupFocusedCommodoreIdRef = useRef(standupFocusedCommodoreId);
    standupFocusedCommodoreIdRef.current = standupFocusedCommodoreId;
    const standupClearedIdsRef = useRef(standupClearedIds);
    standupClearedIdsRef.current = standupClearedIds;
    const standupFullCardIds = useMemo(() => {
      const ids = new Set<string>();
      if (!standupOpen || !standupEntriesByActorId) return ids;
      // 다열(5명+) 점호에서는 하단 점호 도크가 상세 지표를 이미 보여주므로 앞줄 풀 요약 카드로 뒷줄 얼굴을 가리지 않는다.
      if (standupEntriesByActorId.size > STANDUP_FULL_CARD_MAX_PARTICIPANTS) return ids;
      if (standupFocusedCommodoreId) {
        ids.add(standupFocusedCommodoreId);
      }
      return ids;
    }, [standupEntriesByActorId, standupFocusedCommodoreId, standupOpen]);
    const standupFullCardIdsRef = useRef<ReadonlySet<string>>(standupFullCardIds);
    standupFullCardIdsRef.current = standupFullCardIds;
    const minimapVisibleRef = useRef(minimapVisible);
    minimapVisibleRef.current = minimapVisible;
    const tacticalMapOpenRef = useRef(tacticalMapOpen);
    tacticalMapOpenRef.current = tacticalMapOpen;
    const chatActiveRef = useRef(chatActive);
    chatActiveRef.current = chatActive;
    const flightBannerRectRef = useRef<{
      readonly left: number;
      readonly right: number;
      readonly top: number;
      readonly bottom: number;
    } | null>(null);
    const tacticalMapRectRef = useRef<{
      readonly left: number;
      readonly right: number;
      readonly top: number;
      readonly bottom: number;
    } | null>(null);
    const plazaLabelRef = useRef("");
    plazaLabelRef.current = t("theWorld.projection.plazaLabel");
    const meadowLabelRef = useRef("");
    meadowLabelRef.current = t("theWorld.hud.zoneMeadow");
    const regionLabelsRef = useRef<Record<WorldRegionId, string>>({
      forest: "",
      harbor: "",
      canyon: "",
      alpine: "",
      maple: "",
      sunflower: "",
      wetland: "",
      springs: "",
    });
    regionLabelsRef.current = {
      forest: t("theWorld.region.forest"),
      harbor: t("theWorld.region.harbor"),
      canyon: t("theWorld.region.canyon"),
      alpine: t("theWorld.region.alpine"),
      maple: t("theWorld.region.maple"),
      sunflower: t("theWorld.region.sunflower"),
      wetland: t("theWorld.region.wetland"),
      springs: t("theWorld.region.springs"),
    };
    const lastZoneIdRef = useRef<string>("");

    const labelsRootRef = useRef<HTMLDivElement | null>(null);
    const isSuspended = lifecycle === "suspended" || lifecycle === "closed";
    const anchorsSuppressedRef = useRef(suppressAllLabels || isSuspended || anyModalOpen);
    anchorsSuppressedRef.current = suppressAllLabels || isSuspended || anyModalOpen;
    const sidebarInsetRef = useRef(0);
    useEffect(() => {
      if (isSuspended) return;
      const hostEl = labelsRootRef.current?.closest<HTMLElement>(".the-world-stage-host") ?? null;
      if (!hostEl) {
        sidebarInsetRef.current = 0;
        return;
      }
      const syncInset = () => {
        const parsed = Number.parseFloat(hostEl.style.getPropertyValue("--world-sidebar-inset"));
        sidebarInsetRef.current = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
      };
      syncInset();
      if (typeof MutationObserver === "undefined") return;
      const observer = new MutationObserver(syncInset);
      observer.observe(hostEl, { attributes: true, attributeFilter: ["style"] });
      return () => observer.disconnect();
    }, [isSuspended]);
    const ambientChatRectRef = useRef<{
      readonly left: number;
      readonly right: number;
      readonly top: number;
      readonly bottom: number;
      readonly hasLines: boolean;
    } | null>(null);
    useEffect(() => {
      if (lifecycle !== "open" || standupOpen || chatActive || suppressAllLabels) {
        ambientChatRectRef.current = null;
        return;
      }
      const measureAmbientChat = () => {
        const rootEl = labelsRootRef.current;
        const stageRoot = rootEl?.closest<HTMLElement>(".the-world-root") ?? null;
        const shellEl = stageRoot?.querySelector<HTMLElement>(".the-world-chat-shell") ?? null;
        if (!stageRoot || !shellEl || shellEl.classList.contains("is-hidden") || shellEl.classList.contains("is-active")) {
          ambientChatRectRef.current = null;
          return;
        }
        const stageRect = stageRoot.getBoundingClientRect();
        if (stageRect.width <= 0 || stageRect.height <= 0) {
          ambientChatRectRef.current = null;
          return;
        }
        let minLeft = Number.POSITIVE_INFINITY;
        let maxRight = Number.NEGATIVE_INFINITY;
        let minTop = Number.POSITIVE_INFINITY;
        let maxBottom = Number.NEGATIVE_INFINITY;
        let hasLines = false;
        const includeRect = (rect: DOMRect) => {
          if (rect.width <= 0 || rect.height <= 0) return;
          const l = rect.left - stageRect.left;
          const r = rect.right - stageRect.left;
          const t = rect.top - stageRect.top;
          const b = rect.bottom - stageRect.top;
          if (l < minLeft) minLeft = l;
          if (r > maxRight) maxRight = r;
          if (t < minTop) minTop = t;
          if (b > maxBottom) maxBottom = b;
        };
        const barEl = shellEl.querySelector<HTMLElement>(".the-world-chat-ambient-bar");
        if (barEl) {
          includeRect(barEl.getBoundingClientRect());
        }
        const ambientEl = shellEl.querySelector<HTMLElement>(".the-world-chat-ambient");
        const linesEl = shellEl.querySelector<HTMLElement>(".the-world-chat-ambient-lines");
        if (
          ambientEl
          && !ambientEl.classList.contains("is-collapsed")
          && linesEl
          && !linesEl.classList.contains("is-faded")
        ) {
          const lineParts = linesEl.querySelectorAll<HTMLElement>(
            ".the-world-chat-bubble, .the-world-chat-avatar-slot, .the-world-chat-notice",
          );
          if (lineParts.length > 0) {
            for (const part of lineParts) {
              const rect = part.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                includeRect(rect);
                hasLines = true;
              }
            }
          } else {
            const rect = linesEl.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              includeRect(rect);
              hasLines = true;
            }
          }
        }
        if (Number.isFinite(minLeft) && Number.isFinite(minTop) && maxRight > minLeft && maxBottom > minTop) {
          ambientChatRectRef.current = {
            left: minLeft,
            right: maxRight,
            top: minTop,
            bottom: maxBottom,
            hasLines,
          };
        } else {
          ambientChatRectRef.current = null;
        }
      };

      let pendingRafId = 0;
      const scheduleMeasureAmbientChat = () => {
        if (pendingRafId !== 0) return;
        pendingRafId = window.requestAnimationFrame(() => {
          pendingRafId = 0;
          measureAmbientChat();
        });
      };

      measureAmbientChat();
      const stageRoot = labelsRootRef.current?.closest<HTMLElement>(".the-world-root") ?? null;
      const shellEl = stageRoot?.querySelector<HTMLElement>(".the-world-chat-shell") ?? null;
      const ambientEl = shellEl?.querySelector<HTMLElement>(".the-world-chat-ambient") ?? null;
      const linesEl = shellEl?.querySelector<HTMLElement>(".the-world-chat-ambient-lines") ?? null;
      let ro: ResizeObserver | null = null;
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(scheduleMeasureAmbientChat);
        if (shellEl) ro.observe(shellEl);
        if (ambientEl) ro.observe(ambientEl);
        if (linesEl) ro.observe(linesEl);
      }
      let mo: MutationObserver | null = null;
      if (typeof MutationObserver !== "undefined") {
        mo = new MutationObserver(scheduleMeasureAmbientChat);
        if (shellEl) {
          mo.observe(shellEl, {
            attributes: true,
            attributeFilter: ["class", "style"],
          });
        }
        if (ambientEl) {
          mo.observe(ambientEl, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ["class", "style", "aria-hidden"],
          });
        }
        if (stageRoot) {
          mo.observe(stageRoot, {
            childList: !shellEl,
            attributes: true,
            attributeFilter: ["data-approval-card-open", "data-tactical-map-open"],
          });
        }
      }
      const onTransitionEnd = () => scheduleMeasureAmbientChat();
      shellEl?.addEventListener("transitionend", onTransitionEnd);
      window.addEventListener("resize", scheduleMeasureAmbientChat);
      return () => {
        if (pendingRafId !== 0) {
          window.cancelAnimationFrame(pendingRafId);
        }
        ro?.disconnect();
        mo?.disconnect();
        shellEl?.removeEventListener("transitionend", onTransitionEnd);
        window.removeEventListener("resize", scheduleMeasureAmbientChat);
      };
    }, [chatActive, lifecycle, standupOpen, suppressAllLabels]);
    useEffect(() => {
      if (!standupOpen || lifecycle !== "open") {
        standupDockClearanceRef.current = STANDUP_DOCK_CLEARANCE_H_PX;
        return;
      }
      let ro: ResizeObserver | null = null;
      let observedDock: HTMLElement | null = null;
      const measureDock = () => {
        const rootEl = labelsRootRef.current;
        const stageRoot = rootEl?.closest(".the-world-root") ?? document;
        const dockEl = stageRoot.querySelector<HTMLElement>(".the-world-standup-dock");
        if (!dockEl) {
          standupDockClearanceRef.current = STANDUP_DOCK_CLEARANCE_H_PX;
          return;
        }
        if (dockEl !== observedDock && typeof ResizeObserver !== "undefined") {
          ro?.disconnect();
          ro = new ResizeObserver(measureDock);
          ro.observe(dockEl);
          observedDock = dockEl;
        }
        const dockRect = dockEl.getBoundingClientRect();
        const areaBottom = rootEl ? rootEl.getBoundingClientRect().bottom : window.innerHeight;
        if (dockRect.height > 0 && areaBottom > 0) {
          const clearance = Math.ceil(areaBottom - dockRect.top) + STANDUP_DOCK_TOP_BUFFER_PX;
          standupDockClearanceRef.current = Math.max(STANDUP_DOCK_CLEARANCE_H_PX, clearance);
        }
      };
      measureDock();
      const rafId = window.requestAnimationFrame(measureDock);
      window.addEventListener("resize", measureDock);
      return () => {
        window.cancelAnimationFrame(rafId);
        ro?.disconnect();
        window.removeEventListener("resize", measureDock);
      };
    }, [lifecycle, standupOpen, standupFocusedCommodoreId]);
    useEffect(() => {
      if (!overviewMode || lifecycle !== "open") {
        flightBannerRectRef.current = null;
        return;
      }
      const measureFlightBanner = () => {
        const stageRoot = labelsRootRef.current?.closest<HTMLElement>(".the-world-root") ?? null;
        const bannerEl = stageRoot?.querySelector<HTMLElement>(".the-world-overview-banner") ?? null;
        if (!stageRoot || !bannerEl) {
          flightBannerRectRef.current = null;
          return;
        }
        const stageRect = stageRoot.getBoundingClientRect();
        const bannerRect = bannerEl.getBoundingClientRect();
        if (stageRect.width > 0 && bannerRect.width > 0 && bannerRect.height > 0) {
          flightBannerRectRef.current = {
            left: bannerRect.left - stageRect.left,
            right: bannerRect.right - stageRect.left,
            top: bannerRect.top - stageRect.top,
            bottom: bannerRect.bottom - stageRect.top,
          };
        } else {
          flightBannerRectRef.current = null;
        }
      };
      measureFlightBanner();
      const rafId = window.requestAnimationFrame(measureFlightBanner);
      const stageRoot = labelsRootRef.current?.closest<HTMLElement>(".the-world-root") ?? null;
      const bannerEl = stageRoot?.querySelector<HTMLElement>(".the-world-overview-banner") ?? null;
      let ro: ResizeObserver | null = null;
      if (bannerEl && typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(measureFlightBanner);
        ro.observe(bannerEl);
      }
      window.addEventListener("resize", measureFlightBanner);
      return () => {
        window.cancelAnimationFrame(rafId);
        ro?.disconnect();
        window.removeEventListener("resize", measureFlightBanner);
      };
    }, [lifecycle, overviewMode]);
    useEffect(() => {
      if (!tacticalMapOpen || lifecycle !== "open") {
        tacticalMapRectRef.current = null;
        return;
      }
      const measureTacticalMap = () => {
        const stageRoot = labelsRootRef.current?.closest<HTMLElement>(".the-world-root") ?? null;
        const mapEl = stageRoot?.querySelector<HTMLElement>(".the-world-minimap.is-expanded") ?? null;
        if (!stageRoot || !mapEl) {
          tacticalMapRectRef.current = null;
          return;
        }
        const stageRect = stageRoot.getBoundingClientRect();
        const mapRect = mapEl.getBoundingClientRect();
        if (stageRect.width > 0 && mapRect.width > 0 && mapRect.height > 0) {
          tacticalMapRectRef.current = {
            left: mapRect.left - stageRect.left,
            right: mapRect.right - stageRect.left,
            top: mapRect.top - stageRect.top,
            bottom: mapRect.bottom - stageRect.top,
          };
        } else {
          tacticalMapRectRef.current = null;
        }
      };
      measureTacticalMap();
      const rafId = window.requestAnimationFrame(measureTacticalMap);
      const stageRoot = labelsRootRef.current?.closest<HTMLElement>(".the-world-root") ?? null;
      const mapEl = stageRoot?.querySelector<HTMLElement>(".the-world-minimap.is-expanded") ?? null;
      let ro: ResizeObserver | null = null;
      if (mapEl && typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(measureTacticalMap);
        ro.observe(mapEl);
      }
      window.addEventListener("resize", measureTacticalMap);
      return () => {
        window.cancelAnimationFrame(rafId);
        ro?.disconnect();
        window.removeEventListener("resize", measureTacticalMap);
      };
    }, [lifecycle, tacticalMapOpen]);
    const initialArea = getConsoleAreaRect();
    const viewportSizeRef = useRef<{ width: number; height: number }>({
      width: initialArea.width || 1280,
      height: initialArea.height || 800,
    });
    const totalUrgentCountRef = useRef(totalUrgentCount);
    totalUrgentCountRef.current = totalUrgentCount;
    const actorAnchorRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const standupBodyHitRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
    const standupBodyHitRefCallbacks = useRef<Map<string, (el: HTMLButtonElement | null) => void>>(new Map());
    const standupBodyHitCacheRef = useRef<
      Map<string, { x: number; y: number; w: number; h: number; z: number; visible: boolean }>
    >(new Map());
    const villageAnchorRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const playerAnchorRef = useRef<HTMLDivElement | null>(null);
    const districtTooltipRef = useRef<HTMLDivElement | null>(null);
    const trophyPlaqueRef = useRef<HTMLDivElement | null>(null);
    const noticeBoardAnchorRef = useRef<HTMLDivElement | null>(null);
    const guildHallAnchorRef = useRef<HTMLDivElement | null>(null);
    const roundtableAnchorRef = useRef<HTMLDivElement | null>(null);
    const campfireBenchAnchorRef = useRef<HTMLDivElement | null>(null);
    const appliedPosCacheRef = useRef<Map<string, AppliedAnchorState>>(new Map());
    const actorRefCallbacks = useRef<Map<string, (el: HTMLDivElement | null) => void>>(new Map());
    const villageRefCallbacks = useRef<Map<string, (el: HTMLDivElement | null) => void>>(new Map());
    const lastPlayerScreenRef = useRef<{ x: number; y: number; visible: boolean }>({
      x: Number.NaN,
      y: Number.NaN,
      visible: false,
    });
    const declutterPoolRef = useRef<DeclutterSlot[]>([]);
    const lastActorDistanceRef = useRef<Map<string, number>>(new Map());
    const selectedActorIdsRef = useRef<Set<string>>(new Set());
    const priorityActorIdsRef = useRef<Set<string>>(new Set());
    const nearBadgeActorIdsRef = useRef<Set<string>>(new Set());
    const attentionBadgeActorIdsRef = useRef<Set<string>>(new Set());
    const tickerActorIdsRef = useRef<Set<string>>(new Set());
    const speechActorIdsRef = useRef<Set<string>>(new Set());
    const longSpeechActorIdsRef = useRef<Set<string>>(new Set());
    const actorRoleMapRef = useRef<Map<string, WorldActorLabelMeta["role"]>>(new Map());
    const hoveredActorIdRef = useRef<string | null>(null);
    const interactFocusAllowedRef = useRef(true);
    interactFocusAllowedRef.current =
      !suppressInteractPrompts
      && (activeInteractTarget === undefined || activeInteractTarget === "actor")
      && interactionMode === "closed"
      && !cinemaMode;
    const cinemaModeRef = useRef(cinemaMode);
    cinemaModeRef.current = cinemaMode;

    // 60Hz 프레임 루프에서 DOM 쿼리·레이아웃 재계산을 피하기 위해 ResizeObserver로 스테이지 크기를 캐시한다.
    useEffect(() => {
      if (suppressAllLabels || isSuspended) {
        clearUnusedDeclutterSlots(declutterPoolRef.current, 0);
        return;
      }
      const el = labelsRootRef.current;
      if (!el) return;
      const sync = () => {
        if (el.clientWidth > 0 && el.clientHeight > 0) {
          viewportSizeRef.current.width = el.clientWidth;
          viewportSizeRef.current.height = el.clientHeight;
        }
      };
      sync();
      if (typeof ResizeObserver === "undefined") {
        const off = subscribeConsoleAreaResize(sync);
        return () => {
          off();
          clearUnusedDeclutterSlots(declutterPoolRef.current, 0);
        };
      }
      const ro = new ResizeObserver(sync);
      ro.observe(el);
      return () => {
        ro.disconnect();
        clearUnusedDeclutterSlots(declutterPoolRef.current, 0);
      };
    }, [isSuspended, suppressAllLabels]);

    // Keep priority, role & active-speech actor lookups fresh for 0-GC frame decluttering without adding hook deps.
    selectedActorIdsRef.current.clear();
    priorityActorIdsRef.current.clear();
    nearBadgeActorIdsRef.current.clear();
    attentionBadgeActorIdsRef.current.clear();
    tickerActorIdsRef.current.clear();
    speechActorIdsRef.current.clear();
    longSpeechActorIdsRef.current.clear();
    actorRoleMapRef.current.clear();
    for (let i = 0; i < labelMetas.length; i += 1) {
      const m = labelMetas[i]!;
      actorRoleMapRef.current.set(m.actorId, m.role);
      if (m.isSelected) {
        selectedActorIdsRef.current.add(m.actorId);
      }
      if (m.isSelected || m.isNearPlayer || m.needsAttention) {
        priorityActorIdsRef.current.add(m.actorId);
      }
      if (m.isNearPlayer) {
        nearBadgeActorIdsRef.current.add(m.actorId);
      }
      if (m.needsAttention) {
        attentionBadgeActorIdsRef.current.add(m.actorId);
      }
      if (
        m.state === "running"
        && !m.speech
        && !m.needsAttention
        && !cinemaMode
        && !photoMode
        && !standupOpen
      ) {
        tickerActorIdsRef.current.add(m.actorId);
      }
      if (m.speech && m.speech.length > 0) {
        speechActorIdsRef.current.add(m.actorId);
        if (m.speech.length > SPEECH_LONG_CHAR_THRESHOLD) {
          longSpeechActorIdsRef.current.add(m.actorId);
        }
      }
    }

    const unregisterPresenceAnchor = useCallback((key: string) => {
      const existing = presenceAnchorsRef.current.get(key);
      if (!existing) return;
      presenceAnchorsRef.current.delete(key);
      existing.off();
    }, []);

    const clearAllPresenceAnchors = useCallback(() => {
      for (const entry of presenceAnchorsRef.current.values()) {
        entry.off();
      }
      presenceAnchorsRef.current.clear();
    }, []);

    const resolveSignpostAnchorId = useCallback((key: string): string | null => {
      switch (key) {
        case "guild-hall":
          return formatWorldStaticSignpostAnchor("guild-hall");
        case "roundtable":
          return formatWorldStaticSignpostAnchor("roundtable");
        case "campfire-bench":
          return formatWorldStaticSignpostAnchor("campfire");
        case "notice-board":
          return formatWorldStaticSignpostAnchor("notice-board");
        case "trophy-plaque": {
          const trophyVillage = hoveredTrophyVillageRef.current;
          return trophyVillage ? formatWorldVillageSignpostAnchor(trophyVillage.commodoreId) : null;
        }
        default:
          break;
      }
      if (key.startsWith("village:")) {
        const villageId = key.slice("village:".length);
        const commodoreId = villageCommodoreByIdRef.current.get(villageId);
        if (!commodoreId) return null;
        // 동일 사령관 마을의 트로피 명판이 동시에 보이면 트로피 명판에 단일 등록을 양보한다.
        if (
          presenceAnchorsRef.current.has("trophy-plaque")
          && hoveredTrophyVillageRef.current?.commodoreId === commodoreId
        ) {
          return null;
        }
        return formatWorldVillageSignpostAnchor(commodoreId);
      }
      if (key.startsWith("actor:")) {
        return formatWorldActorSignpostAnchor(key.slice("actor:".length));
      }
      return null;
    }, []);

    const syncPresenceAnchor = useCallback(
      (key: string, wrapper: HTMLDivElement | null | undefined, visible: boolean) => {
        const panel = presencePanelRef.current;
        if (!visible || !wrapper || !panel || anchorsSuppressedRef.current) {
          unregisterPresenceAnchor(key);
          return;
        }
        const anchor = resolveSignpostAnchorId(key);
        if (!anchor) {
          unregisterPresenceAnchor(key);
          return;
        }
        const buttonEl = resolveVisibleWorldSignpostElement(wrapper);
        if (!buttonEl) {
          unregisterPresenceAnchor(key);
          return;
        }
        if (key === "trophy-plaque") {
          for (const [otherKey, otherEntry] of presenceAnchorsRef.current) {
            if (otherKey !== "trophy-plaque" && otherEntry.anchor === anchor) {
              unregisterPresenceAnchor(otherKey);
            }
          }
        }
        const existing = presenceAnchorsRef.current.get(key);
        if (existing && existing.anchor === anchor && existing.element === buttonEl) {
          return;
        }
        if (existing) {
          presenceAnchorsRef.current.delete(key);
          existing.off();
        }
        const off = panel.registerAnchor({
          anchor,
          element: buttonEl,
          canShowAt: isWorldSignpostDisplayable,
        });
        presenceAnchorsRef.current.set(key, { anchor, element: buttonEl, off });
      },
      [resolveSignpostAnchorId, unregisterPresenceAnchor],
    );

    useEffect(() => {
      if (!presencePanel || suppressAllLabels || isSuspended || anyModalOpen) {
        clearAllPresenceAnchors();
      }
      return () => {
        clearAllPresenceAnchors();
      };
    }, [anyModalOpen, clearAllPresenceAnchors, isSuspended, presencePanel, suppressAllLabels]);

    useEffect(() => {
      if (!presencePanel || suppressAllLabels || isSuspended || anyModalOpen) return;
      const cache = appliedPosCacheRef.current;
      const syncKey = (key: string, el: HTMLDivElement | null | undefined) => {
        const prev = cache.get(key);
        syncPresenceAnchor(key, el, Boolean(prev?.visible));
      };
      syncKey("guild-hall", guildHallAnchorRef.current);
      syncKey("roundtable", roundtableAnchorRef.current);
      syncKey("campfire-bench", campfireBenchAnchorRef.current);
      syncKey("notice-board", noticeBoardAnchorRef.current);
      syncKey("trophy-plaque", trophyPlaqueRef.current);
      for (const [villageId, el] of villageAnchorRefs.current) {
        syncKey(`village:${villageId}`, el);
      }
      for (const [actorId, el] of actorAnchorRefs.current) {
        syncKey(`actor:${actorId}`, el);
      }
    }, [
      anyModalOpen,
      hoveredTrophyVillage,
      isSuspended,
      labelMetas,
      overviewMode,
      presencePanel,
      standupOpen,
      suppressAllLabels,
      syncPresenceAnchor,
      villages,
    ]);

    const getActorAnchorRef = useCallback((actorId: string) => {
      let cb = actorRefCallbacks.current.get(actorId);
      if (!cb) {
        cb = (el: HTMLDivElement | null) => {
          if (el) {
            if (actorAnchorRefs.current.get(actorId) !== el) {
              el.style.visibility = "hidden";
              el.dataset.anchorHidden = "true";
              actorAnchorRefs.current.set(actorId, el);
              appliedPosCacheRef.current.delete(`actor:${actorId}`);
              unregisterPresenceAnchor(`actor:${actorId}`);
            }
          } else {
            actorAnchorRefs.current.delete(actorId);
            appliedPosCacheRef.current.delete(`actor:${actorId}`);
            unregisterPresenceAnchor(`actor:${actorId}`);
            actorRefCallbacks.current.delete(actorId);
          }
        };
        actorRefCallbacks.current.set(actorId, cb);
      }
      return cb;
    }, [unregisterPresenceAnchor]);

    const getStandupBodyHitRef = useCallback((actorId: string) => {
      let cb = standupBodyHitRefCallbacks.current.get(actorId);
      if (!cb) {
        cb = (el: HTMLButtonElement | null) => {
          if (el) {
            if (standupBodyHitRefs.current.get(actorId) !== el) {
              el.style.visibility = "hidden";
              el.dataset.anchorHidden = "true";
              standupBodyHitRefs.current.set(actorId, el);
              standupBodyHitCacheRef.current.delete(actorId);
            }
          } else {
            standupBodyHitRefs.current.delete(actorId);
            standupBodyHitCacheRef.current.delete(actorId);
            standupBodyHitRefCallbacks.current.delete(actorId);
          }
        };
        standupBodyHitRefCallbacks.current.set(actorId, cb);
      }
      return cb;
    }, []);

    const syncStandupBodyHover = useCallback(
      (actorId: string, hovered: boolean) => {
        const anchorEl = actorAnchorRefs.current.get(actorId);
        if (anchorEl) {
          if (hovered) {
            anchorEl.dataset.bodyHovered = "true";
          } else {
            delete anchorEl.dataset.bodyHovered;
          }
        }
        if (hovered) {
          hoveredActorIdRef.current = actorId;
          onHoverActor?.(actorId);
        } else if (hoveredActorIdRef.current === actorId) {
          hoveredActorIdRef.current = null;
          onHoverActor?.(null);
        }
      },
      [onHoverActor],
    );

    const applyStandupBodyHit = useCallback(
      (
        actorId: string,
        el: HTMLButtonElement | null | undefined,
        cx: number,
        cy: number,
        w: number,
        h: number,
        zIndex: number,
        visible: boolean,
      ) => {
        if (!el) return;
        const cache = standupBodyHitCacheRef.current;
        let prev = cache.get(actorId);
        if (!visible) {
          if (!prev) {
            el.style.visibility = "hidden";
            el.dataset.anchorHidden = "true";
            el.style.transform = "";
            cache.set(actorId, { x: Number.NaN, y: Number.NaN, w: 0, h: 0, z: 0, visible: false });
          } else if (prev.visible) {
            el.style.visibility = "hidden";
            el.dataset.anchorHidden = "true";
            el.style.transform = "";
            prev.x = Number.NaN;
            prev.y = Number.NaN;
            prev.visible = false;
          }
          return;
        }
        if (!prev) {
          prev = { x: Number.NaN, y: Number.NaN, w: 0, h: 0, z: 0, visible: false };
          cache.set(actorId, prev);
        }
        if (!prev.visible) {
          el.style.visibility = "visible";
          delete el.dataset.anchorHidden;
          prev.visible = true;
        }
        if (
          Number.isNaN(prev.x)
          || Math.abs(cx - prev.x) >= POS_DEADZONE_PX
          || Math.abs(cy - prev.y) >= POS_DEADZONE_PX
        ) {
          el.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%, -50%)`;
          prev.x = cx;
          prev.y = cy;
        }
        if (prev.w !== w) {
          el.style.width = `${w}px`;
          prev.w = w;
        }
        if (prev.h !== h) {
          el.style.height = `${h}px`;
          prev.h = h;
        }
        if (prev.z !== zIndex) {
          el.style.zIndex = String(zIndex);
          prev.z = zIndex;
        }
      },
      [],
    );

    const getVillageAnchorRef = useCallback((villageId: string) => {
      let cb = villageRefCallbacks.current.get(villageId);
      if (!cb) {
        cb = (el: HTMLDivElement | null) => {
          if (el) {
            if (villageAnchorRefs.current.get(villageId) !== el) {
              el.style.visibility = "hidden";
              el.dataset.anchorHidden = "true";
              villageAnchorRefs.current.set(villageId, el);
              appliedPosCacheRef.current.delete(`village:${villageId}`);
              unregisterPresenceAnchor(`village:${villageId}`);
            }
          } else {
            villageAnchorRefs.current.delete(villageId);
            appliedPosCacheRef.current.delete(`village:${villageId}`);
            unregisterPresenceAnchor(`village:${villageId}`);
            villageRefCallbacks.current.delete(villageId);
          }
        };
        villageRefCallbacks.current.set(villageId, cb);
      }
      return cb;
    }, [unregisterPresenceAnchor]);

    const setPlayerAnchorRef = useCallback((el: HTMLDivElement | null) => {
      if (el) {
        if (playerAnchorRef.current !== el) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          playerAnchorRef.current = el;
          appliedPosCacheRef.current.delete("player");
        }
      } else {
        playerAnchorRef.current = null;
        appliedPosCacheRef.current.delete("player");
      }
    }, []);

    const setDistrictTooltipRef = useCallback((el: HTMLDivElement | null) => {
      if (el) {
        if (districtTooltipRef.current !== el) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          districtTooltipRef.current = el;
          appliedPosCacheRef.current.delete("district-tooltip");
        }
      } else {
        districtTooltipRef.current = null;
        appliedPosCacheRef.current.delete("district-tooltip");
      }
    }, []);

    const setTrophyPlaqueRef = useCallback((el: HTMLDivElement | null) => {
      if (el) {
        if (trophyPlaqueRef.current !== el) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          trophyPlaqueRef.current = el;
          appliedPosCacheRef.current.delete("trophy-plaque");
          unregisterPresenceAnchor("trophy-plaque");
        }
      } else {
        trophyPlaqueRef.current = null;
        appliedPosCacheRef.current.delete("trophy-plaque");
        unregisterPresenceAnchor("trophy-plaque");
      }
    }, [unregisterPresenceAnchor]);

    const setNoticeBoardAnchorRef = useCallback((el: HTMLDivElement | null) => {
      if (el) {
        if (noticeBoardAnchorRef.current !== el) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          noticeBoardAnchorRef.current = el;
          appliedPosCacheRef.current.delete("notice-board");
          unregisterPresenceAnchor("notice-board");
        }
      } else {
        noticeBoardAnchorRef.current = null;
        appliedPosCacheRef.current.delete("notice-board");
        unregisterPresenceAnchor("notice-board");
      }
    }, [unregisterPresenceAnchor]);

    const setGuildHallAnchorRef = useCallback((el: HTMLDivElement | null) => {
      if (el) {
        if (guildHallAnchorRef.current !== el) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          guildHallAnchorRef.current = el;
          appliedPosCacheRef.current.delete("guild-hall");
          unregisterPresenceAnchor("guild-hall");
        }
      } else {
        guildHallAnchorRef.current = null;
        appliedPosCacheRef.current.delete("guild-hall");
        unregisterPresenceAnchor("guild-hall");
      }
    }, [unregisterPresenceAnchor]);

    const setRoundtableAnchorRef = useCallback((el: HTMLDivElement | null) => {
      if (el) {
        if (roundtableAnchorRef.current !== el) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          roundtableAnchorRef.current = el;
          appliedPosCacheRef.current.delete("roundtable");
          unregisterPresenceAnchor("roundtable");
        }
      } else {
        roundtableAnchorRef.current = null;
        appliedPosCacheRef.current.delete("roundtable");
        unregisterPresenceAnchor("roundtable");
      }
    }, [unregisterPresenceAnchor]);

    const setCampfireBenchAnchorRef = useCallback((el: HTMLDivElement | null) => {
      if (el) {
        if (campfireBenchAnchorRef.current !== el) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          campfireBenchAnchorRef.current = el;
          appliedPosCacheRef.current.delete("campfire-bench");
          unregisterPresenceAnchor("campfire-bench");
        }
      } else {
        campfireBenchAnchorRef.current = null;
        appliedPosCacheRef.current.delete("campfire-bench");
        unregisterPresenceAnchor("campfire-bench");
      }
    }, [unregisterPresenceAnchor]);

    const applyAnchorPosition = useCallback((
      key: string,
      el: HTMLDivElement | null | undefined,
      x: number,
      y: number,
      visible: boolean,
      distant = false,
      opacity = 1,
      scale = 1,
      speechOffsetY = 0,
      hideSpeech = false,
      zIndex = 0,
      focusTier: "none" | "focus" | "dim" = "none",
    ) => {
      if (!el) return;
      const cache = appliedPosCacheRef.current;
      let prev = cache.get(key);
      if (!visible || opacity <= 0.03) {
        unregisterPresenceAnchor(key);
        if (!prev) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          el.style.transform = "";
          cache.set(key, {
            x: Number.NaN,
            y: Number.NaN,
            visible: false,
            distant: false,
            hideSpeech: false,
            opacity: 1,
            scale: 1,
            speechOffsetY: 0,
            zIndex: 0,
            focusTier: "none",
          });
        } else if (prev.visible) {
          el.style.visibility = "hidden";
          el.dataset.anchorHidden = "true";
          el.style.transform = "";
          prev.x = Number.NaN;
          prev.y = Number.NaN;
          prev.scale = 1;
          prev.visible = false;
        }
        return;
      }

      if (!prev) {
        prev = {
          x: Number.NaN,
          y: Number.NaN,
          visible: false,
          distant: false,
          hideSpeech: false,
          opacity: 1,
          scale: 1,
          speechOffsetY: 0,
          zIndex: 0,
          focusTier: "none",
        };
        cache.set(key, prev);
      }

      if (!prev.visible) {
        el.style.visibility = "visible";
        delete el.dataset.anchorHidden;
        prev.visible = true;
      }
      syncPresenceAnchor(key, el, true);

      const posChanged =
        Number.isNaN(prev.x)
        || Math.abs(x - prev.x) >= POS_DEADZONE_PX
        || Math.abs(y - prev.y) >= POS_DEADZONE_PX;
      const scaleChanged = Math.abs(scale - prev.scale) >= LOD_EPSILON;

      if (posChanged || scaleChanged) {
        el.style.transform = Math.abs(scale - 1) >= LOD_EPSILON
          ? `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%) scale(${scale.toFixed(3)})`
          : `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
        prev.x = x;
        prev.y = y;
        prev.scale = scale;
      }

      if (Math.abs(opacity - prev.opacity) >= LOD_EPSILON) {
        el.style.opacity = opacity >= 0.99 ? "" : opacity.toFixed(2);
        prev.opacity = opacity;
      }

      if (prev.zIndex !== zIndex) {
        el.style.zIndex = zIndex > 0 ? String(zIndex) : "";
        prev.zIndex = zIndex;
      }

      if (prev.speechOffsetY !== speechOffsetY) {
        const speechEl = el.querySelector<HTMLElement>(".the-world-speech");
        if (speechEl) {
          speechEl.style.transform = speechOffsetY !== 0 ? `translateY(${speechOffsetY}px)` : "";
        }
        prev.speechOffsetY = speechOffsetY;
      }

      if (prev.distant !== distant || el.classList.contains("is-distant") !== distant) {
        el.classList.toggle("is-distant", distant);
        prev.distant = distant;
      }

      if (prev.hideSpeech !== hideSpeech || el.classList.contains("is-speech-hidden") !== hideSpeech) {
        el.classList.toggle("is-speech-hidden", hideSpeech);
        prev.hideSpeech = hideSpeech;
      }

      if (prev.focusTier !== focusTier) {
        el.classList.toggle("is-focus-target", focusTier === "focus");
        el.classList.toggle("is-crowded-dim", focusTier === "dim");
        prev.focusTier = focusTier;
      }
    }, [syncPresenceAnchor, unregisterPresenceAnchor]);

    useImperativeHandle(ref, () => ({
      applyFramePositions(positions: WorldFrameOverlayPositions) {
        const pool = declutterPoolRef.current;
        const distMap = lastActorDistanceRef.current;
        const selectedActors = selectedActorIdsRef.current;
        const priorityActors = priorityActorIdsRef.current;
        const nearBadgeActors = nearBadgeActorIdsRef.current;
        const attentionBadgeActors = attentionBadgeActorIdsRef.current;
        const tickerActors = tickerActorIdsRef.current;
        const speechActors = speechActorIdsRef.current;
        const longSpeechActors = longSpeechActorIdsRef.current;
        const vw = viewportSizeRef.current.width;
        const vh = viewportSizeRef.current.height;
        let slotCount = 0;

        // Edge-triggered current zone resolution (0-GC when zone ID unchanged).
        const resolvedZone = resolvePlayerCurrentZone(
          positions.playerWorldX,
          positions.playerWorldZ,
          villagesRef.current,
          plazaLabelRef.current,
          meadowLabelRef.current,
          regionLabelsRef.current,
        );
        const currentVillageId = resolvedZone.villageId ?? null;
        const zoneSignature = `${resolvedZone.id}|${resolvedZone.label}`;
        if (lastZoneIdRef.current !== zoneSignature) {
          lastZoneIdRef.current = zoneSignature;
          setCurrentZone(resolvedZone);
        }

        const pushSlot = (
          key: string,
          el: HTMLDivElement | null | undefined,
          x: number,
          y: number,
          boxWidth: number,
          boxHeight: number,
          maxShift: number,
          priority: number,
          distance: number,
          distant: boolean,
          hideSpeech: boolean,
          opacity: number,
          scale: number,
          speechOffsetY: number,
          hasSpeech = false,
          compactBoxWidth = boxWidth,
          compactBoxHeight = boxHeight,
          bodyY = y,
          headY = y,
          feetY = y,
          zIndex = 0,
          focusTier: "none" | "focus" | "dim" = "none",
        ) => {
          let slot = pool[slotCount];
          if (!slot) {
            slot = {
              key,
              el,
              x,
              y,
              baseX: x,
              baseY: y,
              bodyY,
              headY,
              feetY,
              isFrontEdge: false,
              boxWidth,
              boxHeight,
              compactBoxWidth,
              compactBoxHeight,
              maxShift,
              priority,
              distance,
              distant,
              hideSpeech,
              hasSpeech,
              opacity,
              scale,
              speechOffsetY,
              zIndex,
              focusTier,
            };
            pool[slotCount] = slot;
          } else {
            slot.key = key;
            slot.el = el;
            slot.x = x;
            slot.y = y;
            slot.baseX = x;
            slot.baseY = y;
            slot.bodyY = bodyY;
            slot.headY = headY;
            slot.feetY = feetY;
            slot.isFrontEdge = false;
            slot.boxWidth = boxWidth;
            slot.boxHeight = boxHeight;
            slot.compactBoxWidth = compactBoxWidth;
            slot.compactBoxHeight = compactBoxHeight;
            slot.maxShift = maxShift;
            slot.priority = priority;
            slot.distance = distance;
            slot.distant = distant;
            slot.hideSpeech = hideSpeech;
            slot.hasSpeech = hasSpeech;
            slot.opacity = opacity;
            slot.scale = scale;
            slot.speechOffsetY = speechOffsetY;
            slot.zIndex = zIndex;
            slot.focusTier = focusTier;
          }
          slotCount += 1;
        };

        const actorMap = actorAnchorRefs.current;
        const bodyHitMap = standupBodyHitRefs.current;
        const isFlying = overviewModeRef.current;
        const isStandup = standupOpenRef.current;
        const standupMap = standupEntriesByActorIdRef.current;
        const focusedStandupCid = standupFocusedCommodoreIdRef.current;
        const standupClearedIdsCurrent = standupClearedIdsRef.current;
        const fullCardIds = standupFullCardIdsRef.current;
        const standupFaceBoxes: Array<{
          readonly actorKey: string;
          readonly left: number;
          readonly right: number;
          readonly top: number;
          readonly bottom: number;
          readonly feetY: number;
        }> = [];
        const seenActorIds = new Set<string>();
        const hoveredActorId = hoveredActorIdRef.current;
        const interactFocusAllowed = interactFocusAllowedRef.current;
        let crowdedVisibleActors = 0;
        let framePrimaryNearId: string | null = null;
        let bestFrameNearDist = Number.POSITIVE_INFINITY;
        if (!isFlying && !isStandup) {
          for (let i = 0; i < positions.actorCount; i += 1) {
            const p = positions.actors[i]!;
            if (!p.visible || !actorMap.has(p.actorId)) continue;
            const dPlayer = p.playerDist ?? p.distance;
            if (dPlayer <= ACTOR_CROWD_RADIUS_M) {
              crowdedVisibleActors += 1;
            }
            if (interactFocusAllowed && nearBadgeActors.has(p.actorId) && p.distance < bestFrameNearDist) {
              bestFrameNearDist = p.distance;
              framePrimaryNearId = p.actorId;
            }
          }
        }
        const isPlazaCrowded = crowdedVisibleActors >= ACTOR_CROWD_MIN_ACTORS;
        const hasFocusTarget =
          selectedActors.size > 0
          || hoveredActorId !== null
          || framePrimaryNearId !== null;
        for (let i = 0; i < positions.actorCount; i += 1) {
          const p = positions.actors[i]!;
          seenActorIds.add(p.actorId);
          distMap.set(p.actorId, p.distance);
          const el = actorMap.get(p.actorId);
          const bodyHitEl = bodyHitMap.get(p.actorId);
          if (!p.visible || !el) {
            applyAnchorPosition(`actor:${p.actorId}`, el, p.x, p.y, false);
            applyStandupBodyHit(p.actorId, bodyHitEl, 0, 0, 0, 0, 0, false);
            continue;
          }
          if (isStandup) {
            const standupEntry = standupMap?.get(p.actorId);
            if (!standupEntry) {
              applyStandupBodyHit(p.actorId, bodyHitEl, 0, 0, 0, 0, 0, false);
              // 점호 중에도 작업 중인 멤버/사령관의 실시간 작업 표시는 숨기지 않는다.
              if (!tickerActors.has(p.actorId)) {
                applyAnchorPosition(`actor:${p.actorId}`, el, p.x, p.y, false);
                continue;
              }
            } else {
              const isFocusedStandup = standupEntry.commodoreId === focusedStandupCid;
              const isFullStandupCard = fullCardIds.has(standupEntry.commodoreId);
              const isClearedStandup = standupClearedIdsCurrent?.has(standupEntry.commodoreId) === true;
              const isWorkingStandup =
                standupEntry.status === "running"
                || standupEntry.status === "queued"
                || standupEntry.inProgressCount > 0;
              const hasPillBadge = isClearedStandup || standupEntry.attentionCount > 0 || isWorkingStandup;
              const hasValidBody = Number.isFinite(p.hitY) && p.hitY > p.y + 8;
              const meterPx = hasValidBody
                ? Math.max(44, Math.min(160, p.hitY - p.y))
                : 84;
              const bodyCenterY = hasValidBody ? p.hitY : p.y + meterPx;
              // world-runtime의 projTop(p.y)은 +1.62m로 실제 모자/정수리(+1.18m)보다 ~55px 높다.
              // 다열 점호 콤팩트 필은 실제 머리 상단(trueHeadY)과 발밑(trueFeetY)을 기준으로 배치해 대열 근처 띠에 밀착시킨다.
              const trueHeadY = bodyCenterY - meterPx * 0.56;
              const trueFeetY = bodyCenterY + meterPx * 0.44;
              const faceCenterX = Number.isFinite(p.hitX) ? p.hitX : p.x;
              const faceHalfW = Number.isFinite(p.hitRadius) && p.hitRadius > 0
                ? Math.min(STANDUP_ACTOR_FACE_HALF_W_PX, Math.max(STANDUP_ACTOR_FACE_MIN_HALF_W_PX, p.hitRadius * 0.62))
                : STANDUP_ACTOR_FACE_HALF_W_PX;
              const faceTop = trueHeadY + 4;
              const faceBottom = bodyCenterY + meterPx * 0.32;
              const actorKey = `actor:${p.actorId}`;
              standupFaceBoxes.push({
                actorKey,
                left: faceCenterX - faceHalfW,
                right: faceCenterX + faceHalfW,
                top: faceTop,
                bottom: faceBottom,
                feetY: trueFeetY,
              });
              // 뒷줄까지 몸 직접 클릭이 가능하도록 투영 실루엣에 맞춘 깊이순 몸통 히트 영역을 갱신한다.
              // 다열 밀집(5명+)에서는 앞줄 가장자리가 뒷줄 중심을 가로채지 않도록 코어 실루엣 크기로 조인다.
              const isDenseStandup = (standupMap?.size ?? 0) > STANDUP_FULL_CARD_MAX_PARTICIPANTS;
              const bodyHitW = isDenseStandup
                ? Math.round(Math.max(22, Math.min(36, meterPx * 0.44)))
                : Math.round(Math.max(24, Math.min(48, meterPx * 0.62)));
              const bodyHitH = isDenseStandup
                ? Math.round(Math.max(28, Math.min(46, meterPx * 0.60)))
                : Math.round(Math.max(34, Math.min(72, meterPx * 0.94)));
              const bodyHitCenterY = isDenseStandup ? bodyCenterY : bodyCenterY - meterPx * 0.04;
              const bodyHitZ = Math.max(1, 36 - Math.min(34, Math.round(p.distance * 1.4))) + (isFocusedStandup ? 4 : 0);
              applyStandupBodyHit(
                p.actorId,
                bodyHitEl,
                faceCenterX,
                bodyHitCenterY,
                bodyHitW,
                bodyHitH,
                bodyHitZ,
                true,
              );
              const pillW = isFullStandupCard
                ? STANDUP_CARD_BOX_WIDTH_PX
                : estimateStandupPillWidthPx(standupEntry.name, hasPillBadge);
              const pillH = isFullStandupCard ? STANDUP_CARD_BOX_HEIGHT_PX : STANDUP_PILL_BOX_HEIGHT_PX;
              const standupPrio = isFocusedStandup
                ? 0
                : standupEntry.attentionCount > 0 && !isClearedStandup
                  ? 1
                  : isWorkingStandup
                    ? 2
                    : 3;
              pushSlot(
                actorKey,
                el,
                faceCenterX,
                isFullStandupCard ? p.y : trueHeadY,
                pillW,
                pillH,
                STANDUP_CARD_MAX_SHIFT_PX,
                standupPrio,
                p.distance,
                false,
                true,
                isFocusedStandup || isFullStandupCard ? 1 : 0.96,
                1,
                0,
                false,
                pillW,
                pillH,
                bodyCenterY,
                trueHeadY,
                trueFeetY,
                0,
              );
              continue;
            }
          } else if (bodyHitEl) {
            applyStandupBodyHit(p.actorId, bodyHitEl, 0, 0, 0, 0, 0, false);
          }
          const isPriority = priorityActors.has(p.actorId);
          const hasSpeech = speechActors.has(p.actorId);
          // 원거리(~32m 이상) 말풍선 숨김으로 원경 난립 방지
          const hideSpeech = hasSpeech && !isPriority && p.distance >= SPEECH_HIDE_DISTANCE_M;
          const activeSpeech = hasSpeech && !hideSpeech;
          const hasTicker = !activeSpeech && tickerActors.has(p.actorId);
          // 지상 시점에서는 반경 26m 초과, 별빛 비행 시에는 근접 저공 통과 외 원거리 비긴급 이름표를 숨겨
          // 지붕 투시 겹침과 항공 마을 하늘 핀(.the-world-sky-pin)과의 혼동을 차단한다.
          // 우선순위(선택·근접·확인 필요), 활성 말풍선, 실시간 작업 티커는 유지한다.
          const actorPlayerDist = p.playerDist ?? p.distance;
          if (!isPriority && !activeSpeech && !hasTicker) {
            if (
              (!isFlying && actorPlayerDist > ACTOR_GROUND_HIDE_DISTANCE_M)
              || (isFlying && (actorPlayerDist > ACTOR_FLIGHT_HIDE_DISTANCE_M || p.distance > ACTOR_FLIGHT_CAM_HIDE_DISTANCE_M))
            ) {
              applyAnchorPosition(`actor:${p.actorId}`, el, p.x, p.y, false);
              continue;
            }
          }
          let actorOpacity = p.opacity ?? 1;
          let actorScale = p.scale ?? 1;
          if (!isFlying && !isPriority && !activeSpeech && !hasTicker && actorPlayerDist > ACTOR_GROUND_FADE_START_M) {
            const tFade = Math.min(
              1,
              (actorPlayerDist - ACTOR_GROUND_FADE_START_M)
                / (ACTOR_GROUND_HIDE_DISTANCE_M - ACTOR_GROUND_FADE_START_M),
            );
            actorOpacity *= Math.max(0.56, 1 - tFade * 0.44);
            actorScale *= 1 - tFade * 0.12;
          } else if (isFlying && !isPriority && !activeSpeech && !hasTicker) {
            const tPlayerFade = actorPlayerDist > ACTOR_FLIGHT_FADE_START_M
              ? Math.min(1, (actorPlayerDist - ACTOR_FLIGHT_FADE_START_M) / (ACTOR_FLIGHT_HIDE_DISTANCE_M - ACTOR_FLIGHT_FADE_START_M))
              : 0;
            const tCamFade = p.distance > ACTOR_FLIGHT_CAM_FADE_START_M
              ? Math.min(1, (p.distance - ACTOR_FLIGHT_CAM_FADE_START_M) / (ACTOR_FLIGHT_CAM_HIDE_DISTANCE_M - ACTOR_FLIGHT_CAM_FADE_START_M))
              : 0;
            const tFlightFade = Math.max(tPlayerFade, tCamFade);
            if (tFlightFade > 0) {
              actorOpacity *= 1 - tFlightFade * 0.9;
              actorScale *= 1 - tFlightFade * 0.12;
            }
          } else if (hasTicker) {
            actorOpacity = Math.max(actorOpacity, 0.84);
            actorScale = Math.max(actorScale, 0.88);
          }
          const role = actorRoleMapRef.current.get(p.actorId);
          const isSelected = selectedActors.has(p.actorId);
          const isHovered = hoveredActorId === p.actorId;
          const isPrimaryNear = p.actorId === framePrimaryNearId;
          const isFocused = isSelected || isHovered || isPrimaryNear;
          const hasNearBadge = nearBadgeActors.has(p.actorId);
          const hasAttentionBadge = attentionBadgeActors.has(p.actorId);
          let actorFocusTier: "none" | "focus" | "dim" = "none";
          let actorZIndex = Math.max(4, 22 - Math.min(18, Math.round(p.distance)));

          // V3: 광장 밀집·상호작용 초점 시 비초점 후경 네임태그를 은은하게 디밍하고 z-우선순위를 정리한다.
          if (!isFlying) {
            if (isFocused) {
              actorOpacity = 1;
              actorScale = 1;
              actorFocusTier = "focus";
              actorZIndex = isSelected || isHovered ? 52 : 46;
            } else if (isPlazaCrowded || hasFocusTarget) {
              const distT = Math.max(
                0,
                Math.min(1, (actorPlayerDist - ACTOR_CROWD_DIST_START_M) / ACTOR_CROWD_DIST_SPAN_M),
              );
              const keepReadableFloor = actorPlayerDist <= ACTOR_GROUND_FADE_START_M;
              if (activeSpeech || hasTicker) {
                const targetOpacity = 0.90 - distT * 0.08;
                actorOpacity = keepReadableFloor
                  ? Math.max(0.80, Math.min(actorOpacity, targetOpacity))
                  : Math.min(actorOpacity, targetOpacity);
                actorScale = Math.min(actorScale, 0.98 - distT * 0.03);
                actorZIndex = 34 - Math.min(10, Math.round(p.distance * 0.5));
              } else if (hasAttentionBadge) {
                const targetOpacity = 0.86 - distT * 0.10;
                actorOpacity = keepReadableFloor
                  ? Math.max(0.76, Math.min(actorOpacity, targetOpacity))
                  : Math.min(actorOpacity, targetOpacity);
                actorScale = Math.min(actorScale, 0.97 - distT * 0.03);
                actorFocusTier = "dim";
                actorZIndex = 28 - Math.min(10, Math.round(p.distance * 0.5));
              } else {
                const targetOpacity = 0.80 - distT * 0.10;
                actorOpacity = keepReadableFloor
                  ? Math.max(0.70, Math.min(actorOpacity, targetOpacity))
                  : Math.min(actorOpacity, targetOpacity);
                actorScale = Math.min(actorScale, 0.97 - distT * 0.04);
                actorFocusTier = "dim";
              }
            } else if (!activeSpeech && !hasTicker && !hasAttentionBadge && actorPlayerDist > ACTOR_SOLO_DIST_FADE_START_M) {
              const soloDistT = Math.max(
                0,
                Math.min(1, (actorPlayerDist - ACTOR_SOLO_DIST_FADE_START_M) / ACTOR_SOLO_DIST_FADE_SPAN_M),
              );
              const targetOpacity = Math.max(0.74, 1 - soloDistT * 0.22);
              actorOpacity = actorPlayerDist <= ACTOR_GROUND_FADE_START_M
                ? Math.max(0.74, Math.min(actorOpacity, targetOpacity))
                : Math.min(actorOpacity, targetOpacity);
              if (actorPlayerDist > 12) actorFocusTier = "dim";
            }
          }

          // 우선순위: 선택·호버·주 상호작용(-1) > 근접·주의(0) > 말풍선·활성 작업 티커(1) > 사령관 네임태그(2) > 지휘관·구성원 네임태그(3) > 마을 표지·랜드마크(4..5)
          const prio = isFocused
            ? -1
            : isPriority
              ? 0
              : (activeSpeech || hasTicker)
                ? 1
                : role === "commodore"
                  ? 2
                  : 3;
          const isLongSpeech = activeSpeech && longSpeechActors.has(p.actorId);
          const speechLiftPx = activeSpeech ? Math.abs(p.speechOffsetY ?? 0) : 0;
          const compactBoxWidth = hasTicker
            ? WORK_TICKER_BOX_WIDTH_PX
            : hasNearBadge
              ? Math.max(COLLIDE_X_THRESHOLD_PX, 154)
              : COLLIDE_X_THRESHOLD_PX;
          const compactBoxHeight =
            COLLIDE_Y_THRESHOLD_PX
            + (hasAttentionBadge ? ATTENTION_EXTRA_HEIGHT_PX : 0)
            + (hasTicker ? WORK_TICKER_EXTRA_HEIGHT_PX : 0);
          const actorBoxWidth = activeSpeech ? SPEECH_BOX_WIDTH_PX : compactBoxWidth;
          const actorBoxHeight =
            compactBoxHeight
            + (activeSpeech ? (isLongSpeech ? SPEECH_LONG_EXTRA_HEIGHT_PX : SPEECH_EXTRA_HEIGHT_PX) + speechLiftPx : 0);
          pushSlot(
            `actor:${p.actorId}`,
            el,
            p.x,
            p.y,
            actorBoxWidth,
            actorBoxHeight,
            COLLIDE_MAX_SHIFT_PX,
            prio,
            p.distance,
            p.isDistant,
            hideSpeech,
            actorOpacity,
            actorScale,
            p.speechOffsetY ?? 0,
            activeSpeech,
            compactBoxWidth,
            compactBoxHeight,
            p.y,
            p.y,
            p.y,
            actorZIndex,
            actorFocusTier,
          );
        }
        // 프레임 투영 목록에서 제외된 DOM 앵커는 이전 좌표에 잔류하지 않도록 즉시 숨김 처리
        for (const [id, el] of actorMap) {
          if (!seenActorIds.has(id)) {
            applyAnchorPosition(`actor:${id}`, el, 0, 0, false);
          }
        }
        for (const [id, hitEl] of bodyHitMap) {
          if (!isStandup || !seenActorIds.has(id)) {
            applyStandupBodyHit(id, hitEl, 0, 0, 0, 0, 0, false);
          }
        }

        lastPlayerScreenRef.current.x = positions.player.x;
        lastPlayerScreenRef.current.y = positions.player.y;
        lastPlayerScreenRef.current.visible = positions.player.visible;

        applyAnchorPosition(
          "player",
          playerAnchorRef.current,
          positions.player.x,
          positions.player.y,
          positions.player.visible,
        );

        const villageMap = villageAnchorRefs.current;
        const villageSpecs = villagesRef.current;
        let visibleSkyPinCount = 0;
        for (let i = 0; i < positions.villageCount; i += 1) {
          const v = positions.villages[i]!;
          const el = villageMap.get(v.villageId);
          const isCurrentVillage = currentVillageId === v.villageId;
          // 플레이어 기준 실제 수평 거리(0-GC) 계산 — 지상 시점에서는 28m 초과 원경 타 마을 푯말을 숨김
          let playerDist = v.distance;
          let villageWorldR = 0;
          for (let s = 0; s < villageSpecs.length; s += 1) {
            const spec = villageSpecs[s]!;
            if (spec.id === v.villageId) {
              playerDist = Math.hypot(spec.x - positions.playerWorldX, spec.z - positions.playerWorldZ);
              villageWorldR = Math.hypot(spec.x, spec.z);
              break;
            }
          }
          if (
            !v.visible
            || !el
            || (!isFlying && !isCurrentVillage && playerDist > VILLAGE_GROUND_HIDE_DISTANCE_M)
          ) {
            applyAnchorPosition(`village:${v.villageId}`, el, v.x, v.y, false);
            continue;
          }
          let vOpacity = 1;
          let vScale = 1;
          let isCompactFar = false;
          if (!isFlying && !isCurrentVillage && playerDist > VILLAGE_GROUND_FADE_START_M) {
            const tGroundFade = Math.min(
              1,
              (playerDist - VILLAGE_GROUND_FADE_START_M)
                / (VILLAGE_GROUND_HIDE_DISTANCE_M - VILLAGE_GROUND_FADE_START_M),
            );
            vOpacity = 1 - tGroundFade * 0.85;
            vScale = 1 - tGroundFade * 0.12;
          } else if (isFlying) {
            // 비행 중 항공 마을 위치 핀: 원거리 3링 표지 축약 + 거리 페이드로 스카이라인 뭉개짐 억제
            const isOuterRing = villageWorldR >= SKY_PIN_RING3_WORLD_R_M;
            isCompactFar = !isCurrentVillage && ((isOuterRing && v.distance >= SKY_PIN_COMPACT_DISTANCE_M) || v.distance >= 92);
            const tFar = Math.max(
              0,
              Math.min(1, (v.distance - SKY_PIN_FADE_START_M) / (SKY_PIN_FADE_END_M - SKY_PIN_FADE_START_M)),
            );
            vOpacity = isCompactFar ? 0.72 - tFar * 0.30 : 0.96 - tFar * 0.32;
            vScale = isCompactFar ? 0.88 - tFar * 0.10 : 1.0 - tFar * 0.10;
            visibleSkyPinCount += 1;
          }
          const boxW = isFlying
            ? (isCompactFar ? SKY_PIN_COMPACT_BOX_WIDTH_PX : SKY_PIN_BOX_WIDTH_PX) * vScale
            : VILLAGE_BOX_WIDTH_PX * vScale;
          const boxH = (isFlying ? SKY_PIN_BOX_HEIGHT_PX : VILLAGE_SIGN_BOX_HEIGHT_PX) * vScale;
          const maxShift = isFlying ? SKY_PIN_MAX_SHIFT_PX : VILLAGE_GROUND_MAX_SHIFT_PX;
          const slotPriority = isFlying
            ? (isCurrentVillage ? 1 : isCompactFar ? 3 : 2)
            : (isCurrentVillage ? 4 : 5);
          // 비행 중 중앙 제독 실루엣과 겹치는 항공 마을 핀은 2D 충돌 회피 전에 미리 실루엣 위로 들어 올려
          // 같은 시선축 위의 복수 마을(예: 1링 도리 + 3링 찰떡)이 같은 Y에 재중첩되지 않고 수직 스태거되도록 한다.
          let slotX = v.x;
          let slotY = v.y;
          if (isFlying) {
            const cx = vw * 0.5;
            const halfW = boxW * 0.5;
            if (
              Math.abs(slotX - cx) < 96 + halfW
              && slotY > vh * 0.33
              && slotY - boxH < vh * 0.64
            ) {
              const liftedY = vh * 0.30;
              const hudCeiling = TOP_HUD_CLEARANCE_PX;
              if (liftedY - boxH >= hudCeiling + 4) {
                slotY = liftedY;
              } else {
                const minSafeX = sidebarInsetRef.current + halfW + EDGE_SAFE_PADDING_PX;
                const maxSafeX = Math.max(minSafeX, vw - halfW - EDGE_SAFE_PADDING_PX);
                const sideOffset = 104 + halfW;
                const pushedX = slotX < cx ? cx - sideOffset : cx + sideOffset;
                slotX = Math.max(minSafeX, Math.min(maxSafeX, pushedX));
              }
            }
          }
          pushSlot(
            `village:${v.villageId}`,
            el,
            slotX,
            slotY,
            boxW,
            boxH,
            maxShift,
            slotPriority,
            isFlying && isCurrentVillage ? 0 : playerDist,
            isFlying ? isCompactFar : (!isCurrentVillage && playerDist > VILLAGE_GROUND_FADE_START_M),
            false,
            vOpacity,
            vScale,
            0,
          );
        }
        setWorldPerfSkyPins(isFlying ? visibleSkyPinCount : 0);

        // 호버 중인 구역 툴팁도 좌측 사이드바와 화면 가장자리에서 글자가 잘리지 않도록 안전 여백 보정
        const tipX = Math.max(sidebarInsetRef.current + 88, Math.min(vw - 88, positions.hoveredDistrict.x));
        const tipY = Math.max(TOP_HUD_HARD_HIDE_PX + COLLIDE_Y_THRESHOLD_PX, Math.min(vh - 20, positions.hoveredDistrict.y));
        applyAnchorPosition(
          "district-tooltip",
          districtTooltipRef.current,
          tipX,
          tipY,
          positions.hoveredDistrict.visible,
        );

        const trophyX = Math.max(sidebarInsetRef.current + 108, Math.min(vw - 108, positions.hoveredTrophyStatue.x));
        const trophyY = Math.max(TOP_HUD_HARD_HIDE_PX + COLLIDE_Y_THRESHOLD_PX, Math.min(vh - 28, positions.hoveredTrophyStatue.y));
        applyAnchorPosition(
          "trophy-plaque",
          trophyPlaqueRef.current,
          trophyX,
          trophyY,
          positions.hoveredTrophyStatue.visible,
        );

        const landmarks: readonly [string, HTMLDivElement | null, number, number, boolean][] = [
          ["notice-board", noticeBoardAnchorRef.current, positions.noticeBoard.x, positions.noticeBoard.y, positions.noticeBoard.visible],
          ["guild-hall", guildHallAnchorRef.current, positions.guildHall.x, positions.guildHall.y, positions.guildHall.visible],
          ["roundtable", roundtableAnchorRef.current, positions.roundtable.x, positions.roundtable.y, positions.roundtable.visible],
          ["campfire-bench", campfireBenchAnchorRef.current, positions.campfireBench.x, positions.campfireBench.y, positions.campfireBench.visible],
        ];
        for (let i = 0; i < landmarks.length; i += 1) {
          const lm = landmarks[i]!;
          if (!lm[4] || !lm[1]) {
            applyAnchorPosition(lm[0], lm[1], lm[2], lm[3], false);
          } else {
            const isWideSign =
              lm[0] === "roundtable"
              || (lm[0] === "notice-board" && totalUrgentCountRef.current > 0);
            pushSlot(
              lm[0],
              lm[1],
              lm[2],
              lm[3],
              isWideSign ? LANDMARK_WIDE_BOX_WIDTH_PX : LANDMARK_BOX_WIDTH_PX,
              COLLIDE_Y_THRESHOLD_PX,
              COLLIDE_MAX_SHIFT_PX,
              4,
              12 + i,
              false,
              false,
              1,
              1,
              0,
            );
          }
        }

        if (isStandup && slotCount > 0) {
          // 점호 3D 요약 카드(소규모 4명 이하) + 다열 콤팩트 이름표(5명+, 예: 18명) 비겹침 배치:
          // 1) 모든 점호 사령관 이름표를 숨김 없이 유지해 18명 전원을 식별·클릭 가능하게 한다.
          // 2) 이탈자(화면 하단 밖 등)의 거리가 상한을 왜곡하지 않도록 유효 화면 내 대열의 중앙값 거리 기준으로
          //    정수리 최상단(`crowdHeadTopY`)을 산정한다.
          const dockMaxY = vh - standupDockClearanceRef.current;
          const inViewDists: number[] = [];
          let standupActorCount = 0;
          for (let i = 0; i < slotCount; i += 1) {
            const s = pool[i]!;
            if (!s.key.startsWith("actor:")) continue;
            standupActorCount += 1;
            if (s.headY >= TOP_HUD_CLEARANCE_PX * 0.5 && s.headY <= dockMaxY && s.distance > 0) {
              inViewDists.push(s.distance);
            }
          }
          inViewDists.sort((a, b) => a - b);
          const medianStandupDist = inViewDists.length > 0
            ? inViewDists[Math.floor(inViewDists.length * 0.5)]!
            : Number.NaN;
          let crowdHeadTopY = Number.POSITIVE_INFINITY;
          let fallbackInViewHeadY = Number.POSITIVE_INFINITY;
          for (let i = 0; i < slotCount; i += 1) {
            const s = pool[i]!;
            if (!s.key.startsWith("actor:")) continue;
            if (s.headY < TOP_HUD_CLEARANCE_PX * 0.5 || s.headY > dockMaxY) continue;
            if (s.headY < fallbackInViewHeadY) fallbackInViewHeadY = s.headY;
            if (!Number.isFinite(medianStandupDist) || Math.abs(s.distance - medianStandupDist) <= 8.5) {
              if (s.headY < crowdHeadTopY) crowdHeadTopY = s.headY;
            }
          }
          if (!Number.isFinite(crowdHeadTopY)) {
            crowdHeadTopY = Number.isFinite(fallbackInViewHeadY)
              ? fallbackInViewHeadY
              : Math.min(dockMaxY, pool[0]!.headY);
          }
          const formationMinY = crowdHeadTopY - STANDUP_PILL_MAX_ABOVE_HEADS_PX;
          const isMultiRowStandup = standupActorCount > STANDUP_FULL_CARD_MAX_PARTICIPANTS;

          // 앞줄(유효 화면 내 발밑 앞쪽에 다른 사령관이 서 있지 않은 최전면 열) 판정
          for (let i = 0; i < slotCount; i += 1) {
            const s = pool[i]!;
            if (!isMultiRowStandup || !s.key.startsWith("actor:")) {
              s.isFrontEdge = false;
              continue;
            }
            let blockedInFront = false;
            for (let fi = 0; fi < standupFaceBoxes.length; fi += 1) {
              const other = standupFaceBoxes[fi]!;
              if (other.actorKey === s.key || other.feetY > dockMaxY + 40) continue;
              if (
                other.left < s.baseX + 26
                && other.right > s.baseX - 26
                && other.feetY > s.feetY + 14
              ) {
                blockedInFront = true;
                break;
              }
            }
            s.isFrontEdge = !blockedInFront;
          }

          // 포커스 1명 우선 → 앞줄(발밑 띠 선점, 좌→우) → 뒷줄부터 중간줄 순(대열 바로 위 하단 레인부터 선점, 좌→우)
          for (let i = 1; i < slotCount; i += 1) {
            const current = pool[i]!;
            const currentFocused = current.priority === 0;
            const currentDepthBand = Math.floor(current.distance / 1.4);
            let j = i - 1;
            while (j >= 0) {
              const prev = pool[j]!;
              const prevFocused = prev.priority === 0;
              const prevDepthBand = Math.floor(prev.distance / 1.4);
              const shouldSwap =
                (prevFocused !== currentFocused && currentFocused)
                || (prevFocused === currentFocused
                  && ((prev.isFrontEdge !== current.isFrontEdge && current.isFrontEdge)
                    || (prev.isFrontEdge === current.isFrontEdge
                      && (current.isFrontEdge
                        ? prev.x > current.x
                        : prevDepthBand < currentDepthBand
                          || (prevDepthBand === currentDepthBand && prev.x > current.x)))));
              if (!shouldSwap) break;
              pool[j + 1] = prev;
              j -= 1;
            }
            pool[j + 1] = current;
          }

          const topLeftHudRight = sidebarInsetRef.current + TOP_HUD_LEFT_WIDTH_PX;
          const computeStandupHudCeiling = (cx: number, halfW: number): number => {
            const inTopRightHud = cx + halfW > vw - TOP_HUD_RIGHT_WIDTH_PX;
            const inTopLeftHud = cx - halfW < topLeftHudRight;
            const topLeftHasHint = inTopLeftHud && onboardingHintVisibleRef.current;
            return inTopRightHud
              ? TOP_HUD_CLEARANCE_PX + 6
              : topLeftHasHint
                ? ONBOARDING_HINT_CLEARANCE_PX
                : inTopLeftHud
                  ? TOP_HUD_CLEARANCE_PX
                  : TOP_HUD_CLEARANCE_PX - 4;
          };

          const placed: DeclutterSlot[] = [];
          const computePillOverlap = (
            cx: number,
            cy: number,
            boxW: number,
            boxH: number,
            isFull: boolean,
          ): number => {
            const padX = isFull ? 8 : 4;
            const padY = isFull ? 6 : 3;
            const halfW = boxW * 0.5;
            const top = cy - boxH;
            let overlapArea = 0;
            for (let pi = 0; pi < placed.length; pi += 1) {
              const other = placed[pi]!;
              const otherHalfW = other.boxWidth * 0.5;
              const ox = Math.min(cx + halfW + padX, other.x + otherHalfW) - Math.max(cx - halfW - padX, other.x - otherHalfW);
              if (ox <= 0) continue;
              const otherTop = other.y - other.boxHeight;
              const oy = Math.min(cy + padY, other.y) - Math.max(top - padY, otherTop);
              if (oy <= 0) continue;
              overlapArea += ox * oy;
            }
            return overlapArea;
          };
          const computeOtherFaceOverlap = (
            selfKey: string,
            cx: number,
            cy: number,
            boxW: number,
            boxH: number,
            isFull: boolean,
          ): number => {
            const facePad = isFull ? 4 : 1;
            const halfW = boxW * 0.5;
            const top = cy - boxH;
            let overlapArea = 0;
            for (let fi = 0; fi < standupFaceBoxes.length; fi += 1) {
              const face = standupFaceBoxes[fi]!;
              if (face.actorKey === selfKey) continue;
              const ox = Math.min(cx + halfW + facePad, face.right) - Math.max(cx - halfW - facePad, face.left);
              if (ox <= 0) continue;
              const oy = Math.min(cy + facePad, face.bottom) - Math.max(top - facePad, face.top);
              if (oy <= 0) continue;
              overlapArea += ox * oy;
            }
            return overlapArea;
          };
          const computeOwnCoreOverlap = (
            cx: number,
            cy: number,
            boxW: number,
            boxH: number,
            baseX: number,
            bodyY: number,
          ): number => {
            const halfW = boxW * 0.5;
            const top = cy - boxH;
            const ox = Math.min(cx + halfW, baseX + 18) - Math.max(cx - halfW, baseX - 18);
            if (ox <= 0) return 0;
            const oy = Math.min(cy, bodyY + 14) - Math.max(top, bodyY - 14);
            if (oy <= 0) return 0;
            return ox * oy;
          };
          const countOwnershipConflicts = (
            selfKey: string,
            cx: number,
            cy: number,
            boxH: number,
            baseX: number,
            bodyY: number,
          ): number => {
            const pillMidY = cy - boxH * 0.5;
            const selfDist = Math.hypot(cx - baseX, pillMidY - bodyY);
            const dy = bodyY - pillMidY;
            const checkSeg = Math.abs(dy) >= 16;
            const minSegY = Math.min(pillMidY, bodyY);
            const maxSegY = Math.max(pillMidY, bodyY);
            let conflicts = 0;
            for (let fi = 0; fi < standupFaceBoxes.length; fi += 1) {
              const other = standupFaceBoxes[fi]!;
              if (other.actorKey === selfKey || other.feetY > dockMaxY + 40) continue;
              const otherMidX = (other.left + other.right) * 0.5;
              const otherMidY = (other.top + other.bottom) * 0.5;
              const closerToOther = Math.hypot(cx - otherMidX, pillMidY - otherMidY) + 2 < selfDist;
              let blocksSeg = false;
              if (checkSeg && otherMidY > minSegY + 6 && otherMidY < maxSegY - 6) {
                const t = (otherMidY - pillMidY) / dy;
                const segX = cx + (baseX - cx) * t;
                if (segX >= other.left - 4 && segX <= other.right + 4) {
                  blocksSeg = true;
                }
              }
              if (closerToOther || blocksSeg) {
                conflicts += 1;
              }
            }
            return conflicts;
          };

          for (let i = 0; i < slotCount; i += 1) {
            const slot = pool[i]!;
            const isFull = slot.boxHeight >= STANDUP_CARD_BOX_HEIGHT_PX;
            const halfW = slot.boxWidth * 0.5;
            const minSafeX = sidebarInsetRef.current + EDGE_SAFE_PADDING_PX + halfW;
            const maxSafeX = Math.max(minSafeX, vw - EDGE_SAFE_PADDING_PX - halfW);
            const anchorX = Math.max(minSafeX, Math.min(maxSafeX, slot.x));
            const baseCeiling = computeStandupHudCeiling(anchorX, halfW);
            const baseHudMinY = baseCeiling + slot.boxHeight + 4;
            const baseMaxY = Math.max(baseHudMinY, dockMaxY);
            const actorUpperMinY = isFull
              ? baseHudMinY
              : Math.max(
                baseHudMinY,
                Math.min(
                  Math.max(formationMinY, slot.headY - STANDUP_PILL_MAX_ACTOR_DRIFT_UP_PX),
                  baseMaxY,
                ),
              );
            const anchorY = Math.max(actorUpperMinY, Math.min(baseMaxY, slot.y));

            let hasActorBehind = false;
            if (isMultiRowStandup && slot.key.startsWith("actor:")) {
              for (let fi = 0; fi < standupFaceBoxes.length; fi += 1) {
                const other = standupFaceBoxes[fi]!;
                if (other.actorKey === slot.key || other.feetY > dockMaxY + 40) continue;
                if (
                  other.left < slot.baseX + 30
                  && other.right > slot.baseX - 30
                  && other.top < slot.headY - 10
                ) {
                  hasActorBehind = true;
                  break;
                }
              }
            }
            const isMiddleRow = isMultiRowStandup && !slot.isFrontEdge && hasActorBehind;

            let chosenX = anchorX;
            let chosenY = anchorY;
            let chosenBand: "above" | "below" = "above";
            let bestTier = 5; // 0: pill=0 & intervening=0 & ownCore=0 & otherFace=0, 1: pill=0 & intervening=0 & ownCore=0, 2: pill=0 & intervening=0, 3: pill=0 & intervening>0, 4: pill>0
            let bestScore = Infinity;

            const tryCandidate = (
              candX: number,
              candY: number,
              band: "above" | "below",
              idealY: number,
            ): boolean => {
              const pillOv = computePillOverlap(candX, candY, slot.boxWidth, slot.boxHeight, isFull);
              const conflicts = countOwnershipConflicts(slot.key, candX, candY, slot.boxHeight, slot.baseX, slot.bodyY);
              const otherFaceOv = computeOtherFaceOverlap(slot.key, candX, candY, slot.boxWidth, slot.boxHeight, isFull);
              const ownCoreOv = computeOwnCoreOverlap(candX, candY, slot.boxWidth, slot.boxHeight, slot.baseX, slot.bodyY);
              const drift = Math.abs(candX - anchorX) * 1.6 + Math.abs(candY - idealY) * 0.9;
              const tier = pillOv > 0
                ? 4
                : conflicts > 0
                  ? 3
                  : ownCoreOv > 0
                    ? 2
                    : otherFaceOv > 0
                      ? 1
                      : 0;
              const score = tier === 0
                ? drift
                : tier === 1
                  ? otherFaceOv * 3 + drift
                  : tier === 2
                    ? ownCoreOv * 10 + otherFaceOv * 3 + drift
                    : tier === 3
                      ? conflicts * 1200 + otherFaceOv * 4 + drift
                      : pillOv * 32 + conflicts * 1200 + drift;
              if (tier < bestTier || (tier === bestTier && score < bestScore)) {
                bestTier = tier;
                bestScore = score;
                chosenX = candX;
                chosenY = candY;
                chosenBand = band;
              }
              return tier === 0 && drift <= 22;
            };

            if (isFull) {
              for (let oi = 0; oi < STANDUP_FULL_OFFSETS.length; oi += 1) {
                const [ox, oy] = STANDUP_FULL_OFFSETS[oi]!;
                const candX = Math.max(minSafeX, Math.min(maxSafeX, anchorX + ox));
                const candCeiling = computeStandupHudCeiling(candX, halfW);
                const candHudMinY = candCeiling + slot.boxHeight + 4;
                const candMaxY = Math.max(candHudMinY, dockMaxY);
                const candY = Math.max(candHudMinY, Math.min(candMaxY, anchorY + oy));
                if (tryCandidate(candX, candY, "above", anchorY)) break;
              }
            } else {
              // 1) 앞줄 사령관: 도크 위 발밑 여유 공간이 있으면 발밑 띠에 먼저 배치해 뒷줄 얼굴과 상단 레인을 비워 둔다.
              const hasBelowRoom = slot.feetY + slot.boxHeight + 2 <= baseMaxY;
              if (slot.isFrontEdge && hasBelowRoom) {
                const baseBelowY = Math.min(baseMaxY, slot.feetY + slot.boxHeight + 4);
                let frontSettled = false;
                for (let yi = 0; yi < STANDUP_PILL_BELOW_Y_OFFSETS.length && !frontSettled; yi += 1) {
                  const rawY = baseBelowY + STANDUP_PILL_BELOW_Y_OFFSETS[yi]!;
                  if (rawY > baseMaxY + 2) continue;
                  const candY = Math.max(baseHudMinY, Math.min(baseMaxY, rawY));
                  for (let xi = 0; xi < STANDUP_PILL_X_OFFSETS.length; xi += 1) {
                    const candX = Math.max(minSafeX, Math.min(maxSafeX, anchorX + STANDUP_PILL_X_OFFSETS[xi]!));
                    if (tryCandidate(candX, candY, "below", baseBelowY)) {
                      frontSettled = true;
                      break;
                    }
                  }
                }
              }
              // 2) 근접 후보: 타인에게 더 가까워지거나 몸이 끼지 않도록 본인 몸 중심 ±27~32px(머리·발 부근) 후보를 먼저 탐색한다.
              if ((isMiddleRow || !slot.isFrontEdge) && (bestTier > 0 || bestScore > 22)) {
                for (let ci = 0; ci < STANDUP_PILL_BODY_CLOSE_OFFSETS.length; ci += 1) {
                  const [ox, bodyDy, band] = STANDUP_PILL_BODY_CLOSE_OFFSETS[ci]!;
                  const candX = Math.max(minSafeX, Math.min(maxSafeX, anchorX + ox));
                  const candCeiling = computeStandupHudCeiling(candX, halfW);
                  const candHudMinY = candCeiling + slot.boxHeight + 4;
                  const candMaxY = Math.max(candHudMinY, dockMaxY);
                  const rawY = slot.bodyY + bodyDy + slot.boxHeight * 0.5;
                  if (band === "below" && rawY > candMaxY + 2) continue;
                  const candY = Math.max(candHudMinY, Math.min(candMaxY, rawY));
                  const idealCloseY = band === "above"
                    ? slot.bodyY - 27 + slot.boxHeight * 0.5
                    : slot.bodyY + 27 + slot.boxHeight * 0.5;
                  if (tryCandidate(candX, candY, band, idealCloseY)) break;
                }
              }
              // 3) 뒷줄(또는 근접 자리가 찼을 때): 본인 머리 위 가까운 레인 우선 탐색
              if (bestTier > 1 || (bestTier === 1 && !isMiddleRow && bestScore > 48)) {
                const idealAboveY = Math.max(actorUpperMinY, Math.min(baseMaxY, slot.headY - 4));
                let aboveSettled = false;
                for (let yi = 0; yi < STANDUP_PILL_ABOVE_Y_OFFSETS.length && !aboveSettled; yi += 1) {
                  const oy = STANDUP_PILL_ABOVE_Y_OFFSETS[yi]!;
                  for (let xi = 0; xi < STANDUP_PILL_X_OFFSETS.length; xi += 1) {
                    const candX = Math.max(minSafeX, Math.min(maxSafeX, anchorX + STANDUP_PILL_X_OFFSETS[xi]!));
                    const candCeiling = computeStandupHudCeiling(candX, halfW);
                    const candHudMinY = candCeiling + slot.boxHeight + 4;
                    const candMaxY = Math.max(candHudMinY, dockMaxY);
                    const candMinY = Math.max(
                      candHudMinY,
                      Math.min(
                        Math.max(formationMinY, slot.headY - STANDUP_PILL_MAX_ACTOR_DRIFT_UP_PX),
                        candMaxY,
                      ),
                    );
                    const rawY = slot.headY + oy;
                    if (rawY < candMinY - 12) continue;
                    const candY = Math.max(candMinY, Math.min(candMaxY, rawY));
                    if (tryCandidate(candX, candY, "above", idealAboveY)) {
                      aboveSettled = true;
                      break;
                    }
                  }
                }
              }
              // 4) 필 간 겹침 0 보장 폴백: 국소 오프셋에서 겹침 0 자리를 못 찾았으면 상단/하단 레인 수평 스윕
              if (bestTier >= 4) {
                const sweepLaneYs: number[] = [];
                for (let lane = 0; lane < 5; lane += 1) {
                  const ly = crowdHeadTopY - 4 - lane * STANDUP_PILL_LANE_STEP_Y;
                  if (ly >= baseHudMinY) sweepLaneYs.push(ly);
                }
                if (sweepLaneYs.length === 0) {
                  sweepLaneYs.push(baseHudMinY);
                }
                for (let li = 0; li < sweepLaneYs.length; li += 1) {
                  const ly = sweepLaneYs[li]!;
                  for (let cx = minSafeX; cx <= maxSafeX; cx += 14) {
                    const candCeiling = computeStandupHudCeiling(cx, halfW);
                    const candHudMinY = candCeiling + slot.boxHeight + 4;
                    if (ly < candHudMinY) continue;
                    tryCandidate(cx, Math.min(baseMaxY, ly), "above", crowdHeadTopY - 4);
                  }
                }
                if (bestTier >= 4 && hasBelowRoom) {
                  const belowY = Math.min(baseMaxY, slot.feetY + slot.boxHeight + 4);
                  for (let cx = minSafeX; cx <= maxSafeX; cx += 14) {
                    tryCandidate(cx, belowY, "below", belowY);
                  }
                }
              }
            }

            slot.x = chosenX;
            slot.y = chosenY;
            placed.push(slot);
            if (slot.el && slot.key.startsWith("actor:")) {
              const actorXStr = String(Math.round(slot.baseX));
              const actorYStr = String(Math.round(slot.bodyY));
              const anchorYStr = String(Math.round(slot.headY));
              const driftYStr = String(Math.round(slot.bodyY - (chosenY - slot.boxHeight * 0.5)));
              if (slot.el.dataset.actorX !== actorXStr) slot.el.dataset.actorX = actorXStr;
              if (slot.el.dataset.actorY !== actorYStr) slot.el.dataset.actorY = actorYStr;
              if (slot.el.dataset.anchorY !== anchorYStr) slot.el.dataset.anchorY = anchorYStr;
              if (slot.el.dataset.labelDriftY !== driftYStr) slot.el.dataset.labelDriftY = driftYStr;
              if (slot.el.dataset.standupBand !== chosenBand) slot.el.dataset.standupBand = chosenBand;
              const tetherTargetY = chosenBand === "above" ? slot.headY : slot.feetY;
              const tetherOriginY = chosenBand === "above" ? chosenY : chosenY - slot.boxHeight;
              const tetherDx = slot.baseX - chosenX;
              const tetherDy = chosenBand === "above"
                ? tetherTargetY - tetherOriginY
                : tetherOriginY - tetherTargetY;
              const tetherDist = Math.hypot(tetherDx, tetherDy);
              const showTether =
                slot.headY <= dockMaxY + 40
                && tetherDy >= 6
                && tetherDist >= 10;
              const tetherLen = showTether
                ? Math.min(92, Math.max(0, Math.round(tetherDist - 3)))
                : 0;
              const tetherAngleDeg = showTether
                ? chosenBand === "above"
                  ? -(Math.atan2(tetherDx, tetherDy) * 180) / Math.PI
                  : (Math.atan2(tetherDx, tetherDy) * 180) / Math.PI
                : 0;
              const tetherVal = tetherLen >= 7 ? `${tetherLen}px` : "0px";
              const tetherAngleVal = tetherLen >= 7 ? `${tetherAngleDeg.toFixed(1)}deg` : "0deg";
              if (slot.el.style.getPropertyValue("--standup-tether-h") !== tetherVal) {
                slot.el.style.setProperty("--standup-tether-h", tetherVal);
              }
              if (slot.el.style.getPropertyValue("--standup-tether-angle") !== tetherAngleVal) {
                slot.el.style.setProperty("--standup-tether-angle", tetherAngleVal);
              }
            }
            applyAnchorPosition(
              slot.key,
              slot.el,
              slot.x,
              slot.y,
              true,
              false,
              slot.opacity,
              1,
              0,
              true,
              slot.zIndex,
            );
          }
          clearUnusedDeclutterSlots(pool, slotCount);
          return;
        }

        // In-place insertion sort by (priority, distance) — 0 GC allocation.
        for (let i = 1; i < slotCount; i += 1) {
          const current = pool[i]!;
          let j = i - 1;
          while (j >= 0) {
            const prev = pool[j]!;
            if (
              prev.priority < current.priority
              || (prev.priority === current.priority && prev.distance <= current.distance)
            ) {
              break;
            }
            pool[j + 1] = prev;
            j -= 1;
          }
          pool[j + 1] = current;
        }

        const topLeftHudRight = sidebarInsetRef.current + TOP_HUD_LEFT_WIDTH_PX;
        const resolveHudHardHide = (slotX: number, boxWidth: number): number => {
          const inTopLeftHud = slotX - boxWidth * 0.5 < topLeftHudRight;
          return inTopLeftHud && onboardingHintVisibleRef.current
            ? ONBOARDING_HINT_HARD_HIDE_PX
            : TOP_HUD_HARD_HIDE_PX;
        };

        const hasOverlapAtY = (curr: DeclutterSlot, candY: number, limit: number): boolean => {
          const candTop = candY - curr.boxHeight;
          const candBottom = candY;
          for (let j = 0; j < limit; j += 1) {
            const other = pool[j]!;
            if (other.opacity <= 0.15) continue;
            const halfW = (curr.boxWidth + other.boxWidth) * 0.5;
            if (Math.abs(curr.x - other.x) >= halfW) continue;
            const otherTop = other.y - other.boxHeight;
            const otherBottom = other.y;
            const yMargin = curr.hasSpeech || other.hasSpeech ? 6 : 3;
            if (candTop < otherBottom + yMargin && otherTop < candBottom + yMargin) {
              return true;
            }
          }
          return false;
        };

        const overlapsSpeechSlot = (curr: DeclutterSlot, candY: number, limit: number): boolean => {
          const candTop = candY - curr.boxHeight;
          const candBottom = candY;
          for (let j = 0; j < limit; j += 1) {
            const other = pool[j]!;
            if (!other.hasSpeech || other.opacity <= 0.15) continue;
            const halfW = (curr.boxWidth + other.boxWidth) * 0.5;
            if (Math.abs(curr.x - other.x) >= halfW) continue;
            const otherTop = other.y - other.boxHeight;
            const otherBottom = other.y;
            if (candTop < otherBottom + 4 && otherTop < candBottom + 4) {
              return true;
            }
          }
          return false;
        };

        // 2D screen-space priority vertical stagger (0-GC, top HUD safe margin):
        // Anchor transforms use translate(-50%, -100%), so each box spans [y - boxHeight, y].
        const repelSlotAgainstPrior = (curr: DeclutterSlot, limit: number): boolean => {
          const collidesSpeech = overlapsSpeechSlot(curr, curr.y, limit);
          const effectiveMaxShift = collidesSpeech || curr.priority <= 0
            ? Math.max(curr.maxShift, SPEECH_AVOID_MAX_SHIFT_PX)
            : curr.maxShift;
          const hudHardHide = resolveHudHardHide(curr.x, curr.boxWidth);
          const minY = Math.max(curr.baseY - effectiveMaxShift, hudHardHide + curr.boxHeight);
          const maxY = Math.min(curr.baseY + effectiveMaxShift, vh - 14);

          if (!hasOverlapAtY(curr, curr.y, limit)) {
            return false;
          }

          if (minY <= maxY) {
            // 말풍선과 겹치는 인접 이름표는 말풍선 바로 위·아래 경계를 우선 탐색해 가로지름 없이 분리한다.
            if (collidesSpeech) {
              for (let j = 0; j < limit; j += 1) {
                const other = pool[j]!;
                if (!other.hasSpeech || other.opacity <= 0.15) continue;
                const halfW = (curr.boxWidth + other.boxWidth) * 0.5;
                if (Math.abs(curr.x - other.x) >= halfW) continue;
                const clearUp = other.y - other.boxHeight - 6;
                if (clearUp >= minY && clearUp <= maxY && !hasOverlapAtY(curr, clearUp, limit)) {
                  curr.y = clearUp;
                  return false;
                }
                const clearDown = other.y + curr.boxHeight + 6;
                if (clearDown >= minY && clearDown <= maxY && !hasOverlapAtY(curr, clearDown, limit)) {
                  curr.y = clearDown;
                  return false;
                }
              }
            }

            // 다중 마을·18인 밀집 시 상·하 수직 스태거 레인을 순차 탐색해 첫 비겹침 위치를 선택
            const step = curr.boxHeight + 6;
            const maxSteps = Math.max(1, Math.min(5, Math.ceil(effectiveMaxShift / Math.max(12, step))));
            for (let s = 1; s <= maxSteps; s += 1) {
              const upCand = curr.baseY - step * s;
              if (upCand >= minY && upCand <= maxY && !hasOverlapAtY(curr, upCand, limit)) {
                curr.y = upCand;
                return false;
              }
              const downCand = curr.baseY + step * s;
              if (downCand >= minY && downCand <= maxY && !hasOverlapAtY(curr, downCand, limit)) {
                curr.y = downCand;
                return false;
              }
            }

            // 정밀 레인 탐색에서 못 찾으면 기존 인접 경계 밀어내기로 1회 보정
            for (let j = 0; j < limit; j += 1) {
              const other = pool[j]!;
              if (other.opacity <= 0.15) continue;
              const halfW = (curr.boxWidth + other.boxWidth) * 0.5;
              if (Math.abs(curr.x - other.x) >= halfW) continue;

              const currTop = curr.y - curr.boxHeight;
              const currBottom = curr.y;
              const otherTop = other.y - other.boxHeight;
              const otherBottom = other.y;
              if (currTop >= otherBottom || otherTop >= currBottom) continue;

              const upY = curr.y + (otherTop - currBottom) - 6;
              const downY = curr.y + (otherBottom - currTop) + 6;
              const canPushUp = upY >= minY;
              const canPushDown = downY <= maxY;

              let targetY: number;
              if (canPushUp && !canPushDown) {
                targetY = upY;
              } else if (!canPushUp && canPushDown) {
                targetY = downY;
              } else if (canPushUp && canPushDown) {
                targetY = curr.y <= other.y || Math.abs(upY - curr.y) <= Math.abs(downY - curr.y) + 10
                  ? upY
                  : downY;
              } else {
                const clampedUp = upY < minY ? minY : upY > maxY ? maxY : upY;
                const clampedDown = downY < minY ? minY : downY > maxY ? maxY : downY;
                const upOverlap = Math.max(0, Math.min(clampedUp, otherBottom) - Math.max(clampedUp - curr.boxHeight, otherTop));
                const downOverlap = Math.max(0, Math.min(clampedDown, otherBottom) - Math.max(clampedDown - curr.boxHeight, otherTop));
                targetY = upOverlap <= downOverlap ? clampedUp : clampedDown;
              }
              curr.y = targetY < minY ? minY : targetY > maxY ? maxY : targetY;
            }
          }

          return hasOverlapAtY(curr, curr.y, limit);
        };

        for (let i = 1; i < slotCount; i += 1) {
          const curr = pool[i]!;
          const stillColliding = repelSlotAgainstPrior(curr, i);
          if (stillColliding) {
            if (curr.key.startsWith("actor:") && curr.hasSpeech && !curr.hideSpeech) {
              // 다중 집결 시 말풍선이 겹치면 하위 우선순위 말풍선만 자동 접고 실제 배지 높이를 유지한 compact 크기로 재충돌 해소
              curr.hideSpeech = true;
              curr.hasSpeech = false;
              curr.boxWidth = curr.compactBoxWidth;
              curr.boxHeight = curr.compactBoxHeight;
              curr.maxShift = COLLIDE_MAX_SHIFT_PX;
              curr.y = curr.baseY;
              const compactStillColliding = repelSlotAgainstPrior(curr, i);
              if (compactStillColliding) {
                curr.opacity = curr.priority < 0 ? curr.opacity : 0;
              } else {
                curr.opacity = Math.max(curr.opacity, 0.88);
              }
            } else if (curr.key.startsWith("actor:") && overlapsSpeechSlot(curr, curr.y, i)) {
              // 말풍선과 물리적으로 분리할 공간이 없으면 반투명으로 가로지르지 않고 깔끔히 숨김(선택 대상 제외)
              if (curr.priority >= 0) {
                curr.opacity = 0;
              }
            } else if (curr.key.startsWith("village:")) {
              // 수직 스태거 한도를 넘어서까지 앞선 마을 표지와 겹치는 원경 마을 표지는 뭉개지지 않도록 깔끔히 숨김
              curr.opacity = 0;
            } else if (curr.key.startsWith("actor:") && curr.priority >= 1) {
              // 밀집 구역에서 수직 회피 상한까지 써도 겹치는 priority 1~3(말풍선·사령관·지휘관·구성원) 이름표는 반투명 중첩 대신 깔끔히 숨김
              curr.opacity = 0;
            } else if (curr.key.startsWith("actor:") && curr.priority === 0) {
              // 우선순위 0(확인 필요·근접)끼리도 겹쳐 가독성이 깨지면 더 먼 쪽을 숨겨 상위 라벨 가독성을 보호
              curr.opacity = 0;
            } else if (curr.priority >= 5 && curr.distance > 30) {
              curr.opacity = 0;
            } else if (curr.distant || curr.distance > COLLIDE_FAR_DISTANCE_M || curr.priority >= 3) {
              curr.opacity = Math.min(curr.opacity, COLLIDE_FADED_OPACITY);
            }
          }
        }

        // 화면 가장자리(좌측 사이드바 포함) 안전 여백 & 상단 HUD 64px 침범 방지 페이드 (글자 절단 금지)
        const leftSafeEdge = sidebarInsetRef.current + EDGE_SAFE_PADDING_PX;
        for (let i = 0; i < slotCount; i += 1) {
          const slot = pool[i]!;
          const halfW = slot.boxWidth * 0.5;
          const minSafeX = leftSafeEdge + halfW;
          const maxSafeX = vw - halfW - EDGE_SAFE_PADDING_PX;

          // 사이드바 뒤 또는 화면 밖으로 완전히 벗어난 라벨은 숨기고, 가장자리 근처는 텍스트가 잘리지 않게 안전 여백 안으로 보정
          if (slot.x < sidebarInsetRef.current + 4 || slot.x > vw - EDGE_SAFE_PADDING_PX || slot.y > vh - 10) {
            slot.opacity = 0;
          } else if (minSafeX < maxSafeX) {
            if (slot.x < minSafeX) {
              const ratio = Math.max(0, (slot.x - leftSafeEdge) / Math.max(1, halfW));
              slot.x = minSafeX;
              slot.opacity *= 0.72 + ratio * 0.28;
            } else if (slot.x > maxSafeX) {
              const ratio = Math.max(0, (vw - EDGE_SAFE_PADDING_PX - slot.x) / Math.max(1, halfW));
              slot.x = maxSafeX;
              slot.opacity *= 0.72 + ratio * 0.28;
            }
          }

          const boxTop = slot.y - slot.boxHeight;
          const inTopRightHud = slot.x + halfW > vw - TOP_HUD_RIGHT_WIDTH_PX;
          const inTopLeftHud = slot.x - halfW < topLeftHudRight;
          const topLeftHasHint = inTopLeftHud && onboardingHintVisibleRef.current;
          const hudHardHide = resolveHudHardHide(slot.x, slot.boxWidth);
          const hudCeiling = inTopRightHud
            ? TOP_HUD_CLEARANCE_PX + 6
            : topLeftHasHint
              ? ONBOARDING_HINT_CLEARANCE_PX
              : inTopLeftHud
                ? TOP_HUD_CLEARANCE_PX
                : TOP_HUD_CLEARANCE_PX - 4;

          if (boxTop < hudHardHide) {
            slot.opacity = 0;
          } else if (boxTop < hudCeiling) {
            const topRatio = Math.max(0, (boxTop - hudHardHide) / Math.max(1, hudCeiling - hudHardHide));
            slot.opacity *= topRatio;
          }

          // 좌하단 채팅 입력바(또는 확장된 채팅창) 및 하단 중앙 아침 점호 브리핑 도크 영역과 겹치는 라벨 회피
          if (isStandup) {
            const standupDockClearance = standupDockClearanceRef.current;
            if (slot.y > vh - standupDockClearance && Math.abs(slot.x - vw * 0.5) < STANDUP_DOCK_HALF_W_PX + halfW * 0.45) {
              const liftedY = vh - standupDockClearance;
              if (liftedY - slot.boxHeight >= hudCeiling) {
                slot.y = liftedY;
              } else {
                slot.opacity *= 0.35;
              }
            }
          } else if (chatActiveRef.current) {
            const chatLeft = sidebarInsetRef.current + CHAT_SHELL_LEFT_GAP_PX;
            const chatRight = chatLeft + EXPANDED_CHAT_WIDTH_PX;
            if (
              slot.y > vh - EXPANDED_CHAT_HEIGHT_PX
              && slot.x + halfW * 0.45 > chatLeft
              && slot.x - halfW * 0.45 < chatRight
            ) {
              slot.opacity = 0;
            }
          } else if (slot.opacity > 0.03) {
            const ambientRect = ambientChatRectRef.current;
            const fallbackChatLeft = sidebarInsetRef.current + CHAT_SHELL_LEFT_GAP_PX;
            const safeLeft = (ambientRect ? ambientRect.left : fallbackChatLeft) - AMBIENT_CHAT_SAFE_PAD_X_PX;
            const safeRight = (ambientRect ? ambientRect.right : fallbackChatLeft + AMBIENT_CHAT_FALLBACK_WIDTH_PX) + AMBIENT_CHAT_SAFE_PAD_X_PX;
            const safeTop = (ambientRect ? ambientRect.top : vh - 72) - AMBIENT_CHAT_SAFE_PAD_Y_PX;
            const safeBottom = ambientRect ? ambientRect.bottom : vh;
            const slotLeft = slot.x - halfW;
            const slotRight = slot.x + halfW;
            const slotTop = slot.y - slot.boxHeight;
            const slotBottom = slot.y;
            const hitsAmbient =
              slotRight > safeLeft
              && slotLeft < safeRight
              && slotBottom > safeTop
              && slotTop < safeBottom;
            if (hitsAmbient) {
              const overlapsPriorAt = (candX: number, candY: number): boolean => {
                const candTop = candY - slot.boxHeight;
                for (let j = 0; j < i; j += 1) {
                  const other = pool[j]!;
                  if (other.opacity <= 0.15) continue;
                  const combinedHalfW = (slot.boxWidth + other.boxWidth) * 0.5;
                  if (Math.abs(candX - other.x) >= combinedHalfW) continue;
                  const otherTop = other.y - other.boxHeight;
                  const yMargin = slot.hasSpeech || other.hasSpeech ? 6 : 3;
                  if (candTop < other.y + yMargin && otherTop < candY + yMargin) {
                    return true;
                  }
                }
                return false;
              };
              const liftedY = safeTop - 2;
              const canLift =
                liftedY < slot.y
                && slot.y - liftedY <= AMBIENT_CHAT_MAX_LIFT_PX
                && liftedY - slot.boxHeight >= hudCeiling
                && !overlapsPriorAt(slot.x, liftedY);
              if (canLift) {
                slot.y = liftedY;
              } else {
                const safeCenterX = (safeLeft + safeRight) * 0.5;
                const sideCandX = slot.x < safeCenterX
                  ? safeLeft - halfW - 2
                  : safeRight + halfW + 2;
                const canShiftSide =
                  Math.abs(sideCandX - slot.x) <= AMBIENT_CHAT_MAX_SIDE_SHIFT_PX
                  && sideCandX >= minSafeX
                  && sideCandX <= maxSafeX
                  && !overlapsPriorAt(sideCandX, slot.y);
                if (canShiftSide) {
                  slot.x = sideCandX;
                } else if (slot.hasSpeech && !slot.hideSpeech) {
                  slot.hideSpeech = true;
                  slot.hasSpeech = false;
                  slot.boxWidth = slot.compactBoxWidth;
                  slot.boxHeight = slot.compactBoxHeight;
                  const compactHalfW = slot.boxWidth * 0.5;
                  const compactStillHits =
                    slot.x + compactHalfW > safeLeft
                    && slot.x - compactHalfW < safeRight
                    && slot.y > safeTop
                    && slot.y - slot.boxHeight < safeBottom;
                  if (compactStillHits) {
                    slot.opacity = 0;
                  }
                } else if (ambientRect?.hasLines) {
                  slot.opacity = 0;
                } else {
                  const chatRatio = Math.max(0, (vh - 72 - (slot.y - 26)) / 26);
                  slot.opacity *= chatRatio;
                }
              }
            }
          }

          // 우하단 원형 레이더 미니맵 및 확장 `[M]` 전술 지도 영역과 겹치는 3D 라벨 페이드
          if (tacticalMapOpenRef.current) {
            const mapRect = tacticalMapRectRef.current;
            const mapLeft = (mapRect ? mapRect.left : vw - TACTICAL_MAP_FALLBACK_W_PX) - 8;
            const mapTop = (mapRect ? mapRect.top : vh - TACTICAL_MAP_FALLBACK_H_PX) - 8;
            if (slot.x + halfW > mapLeft && slot.y > mapTop) {
              slot.opacity = 0;
            }
          } else if (
            minimapVisibleRef.current
            && slot.x + halfW > vw - MINIMAP_CLEARANCE_W_PX
            && slot.y > vh - MINIMAP_CLEARANCE_H_PX
          ) {
            slot.opacity = 0;
          }

          // 별빛 비행 중 하단 비행 힌트 바(`.the-world-overview-banner`)와 3D 랜드마크/마을 핀 겹침 방지
          if (isFlying && slot.opacity > 0.03) {
            const bannerRect = flightBannerRectRef.current;
            const bannerLeft = (bannerRect ? bannerRect.left : sidebarInsetRef.current + 100) - FLIGHT_BANNER_SAFE_PAD_PX;
            const bannerRight = (bannerRect ? bannerRect.right : vw - 100) + FLIGHT_BANNER_SAFE_PAD_PX;
            const bannerTop = (bannerRect ? bannerRect.top : vh - FLIGHT_BANNER_CLEARANCE_H_PX) - FLIGHT_BANNER_SAFE_PAD_PX;
            const bannerBottom = (bannerRect ? bannerRect.bottom : vh) + 8;
            const slotLeft = slot.x - halfW;
            const slotRight = slot.x + halfW;
            const slotTop = slot.y - slot.boxHeight;
            const slotBottom = slot.y;
            if (
              slotRight > bannerLeft
              && slotLeft < bannerRight
              && slotBottom > bannerTop
              && slotTop < bannerBottom
            ) {
              slot.opacity = 0;
            }
          }

          // 비행 중에는 비행 중인 제독 캐릭터 얼굴·모자 중앙 실루엣과 겹치는 3D 시설 표지·이름표·하늘 핀을 우선순위 무관하게 회피한다.
          // (overviewMode에서는 positions.player.visible이 false이므로 뷰포트 중앙 비행 실루엣 좌표를 폴백으로 사용)
          if (isFlying && slot.opacity > 0.03) {
            const admiralCx = positions.player.visible ? positions.player.x : vw * 0.5;
            const admiralLeft = admiralCx - 96;
            const admiralRight = admiralCx + 96;
            const admiralTop = positions.player.visible ? positions.player.y - 44 : vh * 0.33;
            const admiralBottom = positions.player.visible ? positions.player.y + 112 : vh * 0.64;
            const slotLeft = slot.x - halfW;
            const slotRight = slot.x + halfW;
            const slotTop = slot.y - slot.boxHeight;
            const slotBottom = slot.y;
            if (
              slotRight > admiralLeft
              && slotLeft < admiralRight
              && slotBottom > admiralTop
              && slotTop < admiralBottom
            ) {
              slot.opacity = 0;
            }
          } else if (
            !isFlying
            && !isStandup
            && !cinemaModeRef.current
            && positions.player.visible
            && slot.opacity > 0.03
            && slot.key.startsWith("actor:")
            && slot.priority >= 0
          ) {
            // 지상 밀집 시 주변 NPC 이름표·말풍선이 제독 모자·얼굴 실루엣을 덮지 않도록 위로 비키거나 말풍선 접기/숨김 처리 (0-GC)
            const admiralLeft = positions.player.x - 52;
            const admiralRight = positions.player.x + 52;
            const admiralTop = positions.player.y - 10;
            const admiralBottom = positions.player.y + 84;
            if (
              slot.x + halfW > admiralLeft
              && slot.x - halfW < admiralRight
              && slot.y > admiralTop
              && slot.y - slot.boxHeight < admiralBottom
            ) {
              const clearAboveY = admiralTop - 6;
              if (
                clearAboveY - slot.boxHeight >= hudCeiling
                && Math.abs(clearAboveY - slot.baseY) <= SPEECH_AVOID_MAX_SHIFT_PX
                && !hasOverlapAtY(slot, clearAboveY, i)
              ) {
                slot.y = clearAboveY;
              } else if (slot.hasSpeech && !slot.hideSpeech) {
                slot.hideSpeech = true;
                slot.hasSpeech = false;
                slot.boxWidth = slot.compactBoxWidth;
                slot.boxHeight = slot.compactBoxHeight;
                const compactHalfW = slot.boxWidth * 0.5;
                if (
                  slot.x + compactHalfW > admiralLeft
                  && slot.x - compactHalfW < admiralRight
                  && slot.y > admiralTop
                  && slot.y - slot.boxHeight < admiralBottom
                ) {
                  if (
                    clearAboveY - slot.boxHeight >= hudCeiling
                    && Math.abs(clearAboveY - slot.baseY) <= SPEECH_AVOID_MAX_SHIFT_PX
                    && !hasOverlapAtY(slot, clearAboveY, i)
                  ) {
                    slot.y = clearAboveY;
                  } else if (slot.priority >= 1) {
                    slot.opacity = 0;
                  }
                }
              } else if (slot.priority >= 1) {
                slot.opacity = 0;
              }
            }
          }

          applyAnchorPosition(
            slot.key,
            slot.el,
            slot.x,
            slot.y,
            slot.opacity > 0.03,
            slot.distant,
            slot.opacity,
            slot.scale,
            slot.speechOffsetY,
            slot.hideSpeech,
            slot.zIndex,
            slot.focusTier,
          );
        }
        clearUnusedDeclutterSlots(pool, slotCount);
      },
      getLastPlayerScreenPoint() {
        return lastPlayerScreenRef.current;
      },
    }), [applyAnchorPosition, applyStandupBodyHit]);

    const showWorldSigns =
      lifecycle === "open"
      && interactionMode === "closed"
      && !anyModalOpen
      && !cinemaMode
      && !standupOpen;
    const admiralEnabled = admiralLiveState?.enabled === true;
    const admiralOpenAsksCount = admiralEnabled ? Math.max(0, admiralLiveState.openAsksCount) : 0;
    const admiralStatusBadge = admiralEnabled
      ? resolveAdmiralStatusBadge(admiralLiveState.starState, admiralLiveState.hasError, locale === "en")
      : null;
    const showPlayerOverlay =
      lifecycle === "open"
      && cameraMode === "follow"
      && interactionMode === "closed"
      && !anyModalOpen
      && !photoMode
      && !cinemaMode
      && !standupOpen
      && (playerLabelRevealed || admiralOpenAsksCount > 0 || admiralStatusBadge !== null);
    const showDistrictTooltip =
      showWorldSigns
      && !photoMode
      && hoveredDistrict !== null
      && hoveredDistrict.id !== selectedDistrictId;

    // Enforce single nearest interaction badge (`E 상호작용`) at any time.
    let singleNearActorId: string | null = null;
    let bestNearDistance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < labelMetas.length; i += 1) {
      const m = labelMetas[i]!;
      if (!m.isNearPlayer) continue;
      const dist = lastActorDistanceRef.current.get(m.actorId) ?? i;
      if (dist < bestNearDistance) {
        bestNearDistance = dist;
        singleNearActorId = m.actorId;
      }
    }

    if (suppressAllLabels) {
      return null;
    }

    return (
      <div ref={labelsRootRef} className="the-world-labels">
        {showPlayerOverlay ? (
          <div
            ref={setPlayerAnchorRef}
            className="the-world-actor-anchor the-world-player-anchor"
            data-admiral-star-state={admiralEnabled ? admiralLiveState.starState : undefined}
            data-admiral-error={admiralEnabled && admiralLiveState.hasError ? "true" : undefined}
          >
            {admiralOpenAsksCount > 0 ? (
              <button
                type="button"
                className="the-world-urgent-beacon the-world-admiral-ask-badge"
                data-testid="world-admiral-player-ask-badge"
                data-ask-count={admiralOpenAsksCount}
                aria-label={
                  locale === "en"
                    ? `Admiral needs input (${admiralOpenAsksCount})`
                    : `제독 확인 필요 (${admiralOpenAsksCount})`
                }
                onClick={() => (onOpenAdmiralCommandRoom ?? onOpenAdmiralCustomizer)()}
              >
                <span aria-hidden="true">?</span>
              </button>
            ) : null}
            {admiralStatusBadge ? (
              <button
                type="button"
                className="the-world-work-chip the-world-admiral-status-badge"
                data-testid="world-admiral-status-badge"
                data-star-state={admiralLiveState?.starState}
                data-tone={admiralStatusBadge.tone}
                aria-label={`${t("theWorld.labels.playerSelf")} · ${admiralStatusBadge.label}`}
                onClick={() => (onOpenAdmiralCommandRoom ?? onOpenAdmiralCustomizer)()}
              >
                <span className="the-world-work-chip-dot" aria-hidden="true" />
                <WorldIcon name={admiralStatusBadge.icon} size={11} tone={admiralStatusBadge.tone} />
                <span>{admiralStatusBadge.label}</span>
              </button>
            ) : null}
            {playerLabelRevealed ? (
              <button
                type="button"
                className="the-world-nametag is-player"
                aria-label={t("theWorld.hud.admiralStyleAria")}
                onClick={() =>
                  admiralEnabled && onOpenAdmiralCommandRoom
                    ? onOpenAdmiralCommandRoom()
                    : onOpenAdmiralCustomizer()
                }
              >
                <span>{t("theWorld.labels.playerSelf")}</span>
              </button>
            ) : null}
          </div>
        ) : null}

        {showWorldSigns
          ? villages.map((village) => {
            const delegatedAskCount = admiralEnabled
              ? Math.max(0, admiralLiveState.openAsksByCommodoreId[village.commodoreId] ?? 0)
              : 0;
            if (overviewMode) {
              const pinStatus = resolveVillageSkyPinStatus(village);
              const auraState = pinStatus.auraState;
              const pinStateLabel =
                pinStatus.kind === "running" && pinStatus.workSource === "team"
                  ? t("theWorld.fastTravel.statusTeamWorking")
                  : formatCommodoreStatusLabel(
                      { kind: pinStatus.kind, step: null, isRetrying: pinStatus.isRetrying },
                      locale,
                      { includeStep: false },
                    );
              return (
                <div
                  key={village.id}
                  ref={getVillageAnchorRef(village.id)}
                  className="the-world-actor-anchor"
                >
                  <button
                    type="button"
                    className={`the-world-sky-pin${dragTargetVillageId === village.id ? " is-drag-target" : ""}${delegatedAskCount > 0 ? " has-delegated-ask" : ""}`}
                    data-village-id={village.id}
                    data-aura-state={auraState}
                    aria-label={t("theWorld.skyPin.aria", {
                      name: village.label,
                      tier: village.overallTier,
                      state: pinStateLabel,
                    })}
                    onPointerDown={(e) => onVillageSignPointerDown(village, e)}
                    onClick={() => onVillageSignClick(village)}
                  >
                    <span className="the-world-sky-pin-icon" aria-hidden="true">
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M2.2 7.6L8 2.8l5.8 4.8v5.4a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V7.6Z"
                          fill="currentColor"
                          fillOpacity="0.22"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinejoin="round"
                        />
                        <path
                          d="M6.4 14v-3.4h3.2V14"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                    <span
                      className="the-world-sky-pin-dot"
                      data-aura-state={auraState}
                      aria-hidden="true"
                    />
                    <span className="the-world-sky-pin-name">{village.label}</span>
                    <span className="the-world-sky-pin-tier">
                      {t("theWorld.skyPin.tierShort", { tier: village.overallTier })}
                    </span>
                    {delegatedAskCount > 0 ? (
                      <span
                        className="the-world-notice-sign-badge the-world-sky-pin-ask-badge"
                        data-testid="world-village-ask-badge"
                        data-commodore-id={village.commodoreId}
                        data-ask-count={delegatedAskCount}
                        aria-hidden="true"
                      >
                        {delegatedAskCount > 1 ? `?${delegatedAskCount}` : "?"}
                      </span>
                    ) : null}
                    <span className="the-world-sky-pin-stem" aria-hidden="true" />
                  </button>
                </div>
              );
            }
            return (
              <div
                key={village.id}
                ref={getVillageAnchorRef(village.id)}
                className="the-world-actor-anchor"
              >
                <button
                  type="button"
                  className={`the-world-village-sign${dragTargetVillageId === village.id ? " is-drag-target" : ""}${delegatedAskCount > 0 ? " has-delegated-ask" : ""}`}
                  data-village-id={village.id}
                  aria-label={t("theWorld.village.warpAria", { name: village.label })}
                  onPointerDown={(e) => onVillageSignPointerDown(village, e)}
                  onClick={() => onVillageSignClick(village)}
                >
                  <span className="the-world-tone-dot" data-tone={village.tone} />
                  <span>{village.label}</span>
                  <span className="the-world-village-sign-tier">
                    {village.districts.length === 1
                      ? t("theWorld.village.signSubtitleOne", {
                        tier: village.overallTier,
                      })
                      : village.districts.length > 1
                        ? t("theWorld.village.signSubtitle", {
                          tier: village.overallTier,
                          count: village.districts.length,
                        })
                        : t("theWorld.village.emptyDistricts")}
                  </span>
                  {delegatedAskCount > 0 ? (
                    <span
                      className="the-world-notice-sign-badge the-world-village-ask-badge"
                      data-testid="world-village-ask-badge"
                      data-commodore-id={village.commodoreId}
                      data-ask-count={delegatedAskCount}
                      aria-hidden="true"
                    >
                      {delegatedAskCount > 1 ? `?${delegatedAskCount}` : "?"}
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })
          : null}

        {showWorldSigns ? (
          <div
            ref={setGuildHallAnchorRef}
            className="the-world-actor-anchor"
          >
            <button
              type="button"
              className="the-world-guild-sign"
              aria-label={t("theWorld.guildHall.signAria")}
              onClick={onOpenWarRoom}
            >
              <WorldIcon name="warRoom" size={13} tone="amber" />
              <span>{t("theWorld.guildHall.signLabel")}</span>
            </button>
          </div>
        ) : null}

        {showWorldSigns && onOpenRoundtable ? (
          <div
            ref={setRoundtableAnchorRef}
            className="the-world-actor-anchor"
          >
            <button
              type="button"
              className={`the-world-roundtable-sign${taskforceCount > 0 ? " is-active" : ""}`}
              aria-label={t("theWorld.roundtable.aria")}
              onClick={onOpenRoundtable}
            >
              <WorldIcon name="crew" size={13} tone={taskforceCount > 0 ? "cerulean" : "amber"} />
              <span>{t("theWorld.roundtable.label")}</span>
              {taskforceCount > 0 ? (
                <span className="the-world-roundtable-count">{taskforceCount}</span>
              ) : null}
            </button>
          </div>
        ) : null}

        {showWorldSigns && !sittingAtCampfire && activeInteractTarget !== "campfire" ? (
          <div
            ref={setCampfireBenchAnchorRef}
            className="the-world-actor-anchor"
          >
            <button
              type="button"
              className="the-world-campfire-sign"
              aria-label={t("theWorld.campfire.sitAria")}
              onClick={onSitAtCampfire}
            >
              <WorldIcon name="fire" size={13} tone="amber" />
              <span>{t("theWorld.campfire.sitHint")}</span>
            </button>
          </div>
        ) : null}

        {showWorldSigns ? (
          <div
            ref={setNoticeBoardAnchorRef}
            className="the-world-actor-anchor"
          >
            <button
              type="button"
              className={`the-world-notice-sign${totalUrgentCount > 0 ? " is-urgent" : ""}`}
              aria-label={t("theWorld.noticeBoard.aria")}
              onClick={onOpenQuestBoard}
            >
              <WorldIcon
                name={totalUrgentCount > 0 ? "bell" : "questBoard"}
                size={13}
                tone={totalUrgentCount > 0 ? "amber" : "cerulean"}
              />
              <span>{t("theWorld.noticeBoard.label")}</span>
              {totalUrgentCount > 0 ? (
                <span className="the-world-notice-sign-badge">
                  {t("theWorld.noticeBoard.urgentBadge", { count: totalUrgentCount })}
                </span>
              ) : null}
            </button>
          </div>
        ) : null}

        {showDistrictTooltip && hoveredDistrict ? (
          <div
            ref={setDistrictTooltipRef}
            className="the-world-district-tooltip"
            aria-hidden="true"
          >
            <span className="the-world-tone-dot" data-tone={hoveredDistrict.tone} />
            <span>{hoveredDistrict.label}</span>
            <span className="the-world-district-tooltip-tier">
              {t("theWorld.tier.badge", { tier: hoveredDistrict.tier })}
            </span>
          </div>
        ) : null}

        {showDistrictTooltip && hoveredTrophyVillage ? (
          <div
            ref={setTrophyPlaqueRef}
            className="the-world-trophy-plaque-anchor"
          >
            <button
              type="button"
              className="the-world-trophy-plaque"
              data-trophy-plaque-village-id={hoveredTrophyVillage.id}
              data-trophy-plaque-commodore-id={hoveredTrophyVillage.commodoreId}
              aria-label={t("theWorld.trophyStatue.plaqueAria", { name: hoveredTrophyVillage.label })}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onOpenTrophyStatue?.(hoveredTrophyVillage)}
            >
              <WorldIcon name="trophy" size={12} tone="amber" />
              <span className="the-world-trophy-plaque-title">
                {t("theWorld.trophyStatue.plaqueTitle", { name: hoveredTrophyVillage.label })}
              </span>
              <span className="the-world-trophy-plaque-meta">
                {t("theWorld.trophyStatue.plaqueCounts", {
                  completed: hoveredTrophyVillage.completedObjectiveCount,
                  followups: hoveredTrophyVillage.openFollowupCount ?? 0,
                })}
              </span>
              <span className="the-world-trophy-plaque-key">E</span>
            </button>
          </div>
        ) : null}

        {labelMetas.map((lbl) => {
          const standupEntry =
            standupOpen && !anyModalOpen && !photoMode && !cinemaMode && interactionMode === "closed"
              ? standupEntriesByActorId?.get(lbl.actorId) ?? null
              : null;
          if (standupOpen && !anyModalOpen && !photoMode && !cinemaMode && interactionMode === "closed") {
            if (!standupEntry) {
              if (lbl.state !== "running") return null;
            } else {
              const isFocused = standupEntry.commodoreId === standupFocusedCommodoreId;
              const isCleared = standupClearedIds?.has(standupEntry.commodoreId) === true;
              const isCelebrated = standupEntry.commodoreId === standupCelebratedId;
              const isWorking =
                standupEntry.status === "running"
                || standupEntry.teamWorking === true;
              const isFullCard = standupFullCardIds.has(standupEntry.commodoreId);
              return (
                <Fragment key={lbl.actorId}>
                  <button
                    type="button"
                    ref={getStandupBodyHitRef(lbl.actorId)}
                    className={`the-world-standup-body-hit${isFocused ? " is-focused" : ""}`}
                    tabIndex={-1}
                    data-standup-body-hit="true"
                    data-standup-actor-id={lbl.actorId}
                    data-standup-commodore-id={standupEntry.commodoreId}
                    aria-label={standupEntry.name}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onSelectStandupCommodore?.(standupEntry.commodoreId)}
                    onPointerEnter={() => syncStandupBodyHover(lbl.actorId, true)}
                    onPointerLeave={() => syncStandupBodyHover(lbl.actorId, false)}
                  />
                  <div
                    ref={getActorAnchorRef(lbl.actorId)}
                    className={`the-world-actor-anchor the-world-standup-anchor${isFocused ? " is-focused" : ""}${isFullCard ? " is-full-card" : " is-compact-pill"}`}
                    data-standup-actor-id={lbl.actorId}
                    data-standup-commodore-id={standupEntry.commodoreId}
                    data-standup-focused={isFocused ? "true" : "false"}
                    data-tone={standupEntry.tone}
                  >
                    {isFullCard ? (
                      <button
                        type="button"
                        data-tone={standupEntry.tone}
                        className={`the-world-standup-card${isFocused ? " is-focused" : ""}${standupEntry.attentionCount > 0 ? " is-attention" : ""}${isCleared ? " is-cleared" : ""}${isCelebrated ? " is-celebrated" : ""}`}
                        aria-pressed={isFocused}
                        aria-label={t("theWorld.standup.overheadCardAria", {
                          name: standupEntry.name,
                          done: standupEntry.doneCount,
                          inProgress: standupEntry.inProgressCount,
                          attention: standupEntry.attentionCount,
                        })}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => onSelectStandupCommodore?.(standupEntry.commodoreId)}
                        onPointerEnter={() => syncStandupBodyHover(lbl.actorId, true)}
                        onPointerLeave={() => syncStandupBodyHover(lbl.actorId, false)}
                      >
                        <div className="the-world-standup-card-head">
                          <span className="the-world-tone-dot" data-tone={standupEntry.tone} />
                          <span className="the-world-standup-card-name">{standupEntry.name}</span>
                          <span
                            className={`the-world-standup-status-pill is-${standupEntry.status}${isCleared ? " is-cleared" : ""}`}
                          >
                            {isCleared ? t("theWorld.standup.clearedBadge") : standupEntry.statusLabel}
                          </span>
                        </div>
                        <div className="the-world-standup-card-metrics">
                          <span className="the-world-standup-metric is-done">
                            <span className="the-world-standup-metric-label">{t("theWorld.standup.metricDone")}</span>
                            <strong className="the-world-standup-metric-val">{standupEntry.doneCount}</strong>
                          </span>
                          <span className="the-world-standup-metric is-progress">
                            <span className="the-world-standup-metric-label">{t("theWorld.standup.metricInProgress")}</span>
                            <strong className="the-world-standup-metric-val">{standupEntry.inProgressCount}</strong>
                          </span>
                          <span className={`the-world-standup-metric is-attention${standupEntry.attentionCount > 0 ? " has-count" : ""}`}>
                            <span className="the-world-standup-metric-label">{t("theWorld.standup.metricAttention")}</span>
                            <strong className="the-world-standup-metric-val">{standupEntry.attentionCount}</strong>
                          </span>
                        </div>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-tone={standupEntry.tone}
                        className={`the-world-standup-pill${isFocused ? " is-focused" : ""}${standupEntry.attentionCount > 0 && !isCleared ? " is-attention" : ""}${isWorking ? " is-working" : ""}${isCleared ? " is-cleared" : ""}${isCelebrated ? " is-celebrated" : ""}`}
                        aria-pressed={isFocused}
                        aria-label={t("theWorld.standup.overheadCardAria", {
                          name: standupEntry.name,
                          done: standupEntry.doneCount,
                          inProgress: standupEntry.inProgressCount,
                          attention: standupEntry.attentionCount,
                        })}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => onSelectStandupCommodore?.(standupEntry.commodoreId)}
                        onPointerEnter={() => syncStandupBodyHover(lbl.actorId, true)}
                        onPointerLeave={() => syncStandupBodyHover(lbl.actorId, false)}
                      >
                        {isWorking ? (
                          <span className="the-world-working-dot" aria-hidden="true" />
                        ) : (
                          <span className="the-world-tone-dot" data-tone={standupEntry.tone} />
                        )}
                        <span className="the-world-standup-pill-name">{standupEntry.name}</span>
                        {isCleared ? (
                          <span className="the-world-standup-pill-check" aria-hidden="true">✓</span>
                        ) : standupEntry.attentionCount > 0 ? (
                          <span className="the-world-standup-pill-count">{standupEntry.attentionCount}</span>
                        ) : null}
                      </button>
                    )}
                  </div>
                </Fragment>
              );
            }
          }
          const hideForRadial = interactionMode === "radial" && lbl.isSelected;
          const isBackground = interactionMode === "radial" && !lbl.isSelected;
          if (hideForRadial) return null;
          const actorInteractAria = formatActorInteractAria(locale, lbl.name);
          const showActorEPrompt =
            !suppressInteractPrompts
            && (activeInteractTarget === undefined || activeInteractTarget === "actor")
            && lbl.isNearPlayer
            && lbl.actorId === singleNearActorId
            && interactionMode === "closed"
            && !cinemaMode;
          return (
            <div
              key={lbl.actorId}
              ref={getActorAnchorRef(lbl.actorId)}
              className={`the-world-actor-anchor${isBackground ? " is-background" : ""}`}
            >
              {lbl.speech ? (() => {
                const parsed = parseSpeech(lbl.speech);
                return (
                  <span className="the-world-speech">
                    {parsed.badge ? <WorldIcon name={parsed.badge.icon} size={13} tone={parsed.badge.tone} /> : null}
                    <span className="the-world-speech-text">{parsed.text}</span>
                  </span>
                );
              })() : null}
              {(() => {
                if (lbl.speech || lbl.needsAttention || cinemaMode || photoMode || (standupOpen && lbl.state !== "running")) {
                  return null;
                }
                const liveTicker = resolveLiveWorkTicker(lbl, locale === "en");
                if (liveTicker) {
                  return (
                    <span
                      className="the-world-work-ticker"
                      data-testid="world-work-ticker"
                      data-actor-id={lbl.actorId}
                      data-step={liveTicker.step ?? "working"}
                      data-tone={liveTicker.tone}
                      title={liveTicker.label}
                      aria-label={t("theWorld.ticker.aria", { name: lbl.name, label: liveTicker.label })}
                    >
                      <span className="the-world-work-ticker-dot" aria-hidden="true" />
                      <WorldIcon name={liveTicker.icon} size={11} tone={liveTicker.tone} />
                      <span className="the-world-work-ticker-label">{liveTicker.label}</span>
                    </span>
                  );
                }
                const reviewBadge = resolveReviewBadge(lbl.state, locale === "en");
                if (!reviewBadge) return null;
                return (
                  <span className="the-world-work-chip" data-tone={reviewBadge.tone}>
                    <span className="the-world-work-chip-dot" aria-hidden="true" />
                    <WorldIcon name={reviewBadge.icon} size={11} tone={reviewBadge.tone} />
                    <span>{reviewBadge.label}</span>
                  </span>
                );
              })()}
              {(() => {
                const actorDelegatedAskCount =
                  lbl.role === "commodore"
                    ? Math.max(
                        lbl.delegatedAskCount ?? 0,
                        admiralEnabled && lbl.commodoreId
                          ? (admiralLiveState.openAsksByCommodoreId[lbl.commodoreId] ?? 0)
                          : 0,
                      )
                    : 0;
                if (!(lbl.needsAttention || actorDelegatedAskCount > 0) || cinemaMode || photoMode || anyModalOpen) {
                  return null;
                }
                return (
                  <button
                    type="button"
                    className="the-world-urgent-beacon"
                    data-delegated-ask={actorDelegatedAskCount > 0 ? "true" : undefined}
                    data-ask-count={actorDelegatedAskCount > 0 ? actorDelegatedAskCount : undefined}
                    aria-label={t("theWorld.urgent.beaconAria", { name: lbl.name })}
                    onClick={() => (onOpenUrgentActor ?? onInteractActor)(lbl.actorId)}
                    onPointerEnter={() => {
                      hoveredActorIdRef.current = lbl.actorId;
                      onHoverActor?.(lbl.actorId);
                    }}
                    onPointerLeave={() => {
                      if (hoveredActorIdRef.current === lbl.actorId) hoveredActorIdRef.current = null;
                      onHoverActor?.(null);
                    }}
                  >
                    <span aria-hidden="true">{lbl.role === "commodore" ? "?" : "!"}</span>
                  </button>
                );
              })()}
              <button
                type="button"
                className={`the-world-nametag${lbl.isSelected ? " is-selected" : ""}${showActorEPrompt ? " has-interact-key" : ""}`}
                data-interact-prompt={showActorEPrompt ? "true" : undefined}
                aria-label={showActorEPrompt ? t("theWorld.labels.interactShortcutAria", { name: lbl.name }) : actorInteractAria}
                onClick={() => onInteractActor(lbl.actorId)}
                onPointerEnter={() => {
                  hoveredActorIdRef.current = lbl.actorId;
                  onHoverActor?.(lbl.actorId);
                }}
                onPointerLeave={() => {
                  if (hoveredActorIdRef.current === lbl.actorId) hoveredActorIdRef.current = null;
                  onHoverActor?.(null);
                }}
              >
                <span className="the-world-tone-dot" data-tone={lbl.tone} />
                <WorldIcon
                  name={lbl.quaker ? "quaker" : lbl.role === "commodore" ? "commodore" : lbl.role === "commander" ? "commander" : "member"}
                  size={12}
                  tone={lbl.quaker ? "moss" : lbl.role === "commodore" ? "amber" : lbl.role === "commander" ? "cerulean" : "inherit"}
                />
                <span>{lbl.name}</span>
                {showActorEPrompt ? (
                  <span className="the-world-nametag-interact" aria-hidden="true">
                    <kbd className="the-world-keycap">E</kbd>
                  </span>
                ) : null}
              </button>
            </div>
          );
        })}
      </div>
    );
  }),
);
