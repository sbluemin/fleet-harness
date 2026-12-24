/**
 * 제독 작전 입안 무대 컴포넌트.
 *
 * 공용 타입 `AdmiralPlan`과 사령관 메타데이터만 받아 WebGL2 군항·함대·부두·제독(최대 680px)·
 * 사령관(`MongleAvatar` 공용 WebGL2 아틀라스)·배 카드·입안 일지·길게 눌러 개시 연출을 그린다.
 * 네트워크나 스토어를 직접 알지 않으며, 지연 로드 청크(`stage/index.ts`) 안에서만 불러온다.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  delegationFieldTitle,
  type AdmiralPlan,
  type AdmiralPlanConsult,
  type AdmiralPlanEdit,
  type AdmiralPlanOption,
  type AdmiralPlanShip,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { EffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { MongleActivity, MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { MongleAvatar } from "../../../../foundation/ui/mongle-avatar.js";
import { useAdmiralStyle } from "../admiral-state.js";
import type { AdmiralLanguage } from "../i18n.js";
import { createFleetSilhouetteCanvas, FLEET_GUN_ORIGINS, FLEET_SHIP_W, FLEET_SHIP_WL, shipLayerForKey } from "./fleet-art.js";
import { createHarborScene, createTideOverlay, type HarborShipDraw } from "./harbor-scene.js";
import { AdmiralComposerRing, type AdmiralComposerRingHandle } from "./admiral-composer-ring.js";
import { createStageAudio } from "./stage-audio.js";
import { stageText } from "./stage-copy.js";
import {
  createStageHeroAdmiral,
  STAGE_ADMIRAL_FACING_YAW,
  type StageAdmiralFacing,
  type StageAdmiralPoseName,
} from "./stage-hero-admiral.js";
import { changedShips, computeFleetLayout, computeSailFormation, computeStageGeometry, PLATE_DROP, type FleetView, type StageGeometry } from "./stage-layout.js";
import {
  isLightThemeDocument,
  isReducedMotionPreferred,
  subscribeLightTheme,
  toneToCssVar,
  toneToLinearRgb,
  toneToRgb255,
} from "./stage-theme.js";
import "./admiral-stage.css";

export interface StageCrewInfo {
  readonly id: string;
  readonly kind: "commodore" | "taskforce";
  readonly name: string;
  readonly base: number;
  readonly tone: IdentityTone;
  readonly hat?: EffectiveCommodoreHat | null;
  readonly layer?: number;
}

export interface StageSpeechBubble {
  readonly text: string;
  readonly small?: string;
  readonly streaming?: boolean;
  readonly crewId?: string;
  readonly lines?: readonly { readonly label: string; readonly value: string }[];
}

export interface StageWaitingStatus {
  readonly kind: "thinking" | "consulting" | "slow";
  readonly label?: string;
  readonly detail?: string;
  readonly consultingIds?: readonly string[];
}

export type AdmiralStagePhase = "entering" | "talk" | "launching";

export interface AdmiralStageProps {
  readonly plan: AdmiralPlan;
  readonly language: AdmiralLanguage;
  readonly crewById: ReadonlyMap<string, StageCrewInfo>;
  readonly crewList: readonly StageCrewInfo[];
  readonly admiralSpeech?: StageSpeechBubble | null;
  readonly mateSpeeches?: readonly StageSpeechBubble[];
  readonly waiting?: StageWaitingStatus | null;
  readonly lastUserText?: string | null;
  readonly talkCount?: number;
  readonly errorMessage?: string | null;
  readonly previewShips?: readonly AdmiralPlanShip[] | null;
  readonly heardShipIds?: ReadonlySet<string> | null;
  readonly typing?: boolean;
  readonly ringPulseKey?: number;
  readonly ringPulseSend?: number;
  readonly composerSlot?: ReactNode;
  readonly onSelectOption?: (proposalId: string, option: AdmiralPlanOption) => void;
  readonly onHoverOption?: (option: AdmiralPlanOption | null) => void;
  readonly onEdit?: (edit: AdmiralPlanEdit) => void;
  readonly onUndo?: (moveId?: string) => void;
  readonly onLaunch?: () => Promise<boolean>;
  readonly onLeave?: () => void;
  readonly onClosePlan?: () => void;
  readonly onLaunchComplete?: () => void;
  readonly onCreateCommodore?: () => void;
  readonly onHoldProgress?: (heat: number) => void;
  readonly skipEntry?: boolean;
  readonly dawnOverride?: number;
}

interface ShipRuntime {
  id: string;
  data: AdmiralPlanShip;
  x: number;
  y: number;
  w: number;
  tx: number;
  ty: number;
  tw: number;
  far: number;
  row: number;
  v: number;
  lit: number;
  litTo: number;
  focus: number;
  shade: number;
  shadeTo: number;
  seed: number;
  smoke: number;
  over: number;
  leaving: boolean;
  jump: { x: number; y: number; w: number; row: number; far: number } | null;
  layer: number;
  hue: readonly [number, number, number];
  bob: number;
}

interface FxParticle {
  kind: "ray" | "ring" | "ember";
  x: number;
  y: number;
  x0?: number;
  y0?: number;
  x1?: number;
  y1?: number;
  vx?: number;
  vy?: number;
  t: number;
  d: number;
  r?: number;
}

interface MuzzleFlash {
  x: number;
  y: number;
  s: number;
  i: number;
  wait: number;
  f?: number;
}

interface CutInStrip {
  readonly crew: StageCrewInfo;
  readonly goal: string;
  readonly layer: number;
  readonly side: "left" | "right";
  readonly topPct: number;
  readonly heightPct: number;
  readonly clipPath: string;
}

/** 컷인이 뜨는 간격·모두 뜬 뒤 머무는 시간·사라지는 시간(ms). 사라지는 시간은 `.is-leaving` 의 CSS 와 같다. */
const CUTIN_GAP_MS = { few: 700, many: 500 } as const;
const CUTIN_HOLD_MS = 2200;
const CUTIN_FADE_MS = 500;
/** 컷인 뒤에서 출항 대형이 자리를 잡는 시간. */
const CUTIN_FORM_MS = 850;

/** 밀물과 군항이 준비되기를 기다리는 한도. 둘을 합친 시간이다. */
const SCENE_READY_LIMIT_MS = 15_000;
const LAMP_POSITIONS = [0.06, 0.28, 0.5, 0.72, 0.94] as const;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (k: number, dt: number) => 1 - Math.exp(-dt * k);

function shipCrewId(ship: AdmiralPlanShip): string {
  return ship.commodoreId ?? ship.taskforceId ?? ship.id;
}

/** 시안(`scenario.js` `momentum`)과 동일한 새벽 밝기·눈금 기세 곡선(0..1). 배가 없고 첫 말 전이면 0(푸른 밤). */
function computeStageMomentum(plan: AdmiralPlan, talkCount: number): number {
  const fallbacks = plan.ships.filter((s) => Boolean(s.fallback)).length;
  return 1 - Math.exp(-(plan.ships.length * 0.15 + Math.max(0, talkCount) * 0.13 + fallbacks * 0.07));
}

function fallbackCrew(id: string): StageCrewInfo {
  return { id, kind: "commodore", name: id, base: 1, tone: "amber", hat: null };
}

function formatConsultLines(
  c: AdmiralPlanConsult,
  language: AdmiralLanguage,
): { readonly text: string; readonly lines?: readonly { readonly label: string; readonly value: string }[] } {
  if (c.status === "pending") return { text: stageText(language, "consultPending") };
  if (c.status === "failed") return { text: stageText(language, "consultFailed") };
  const lines: { readonly label: string; readonly value: string }[] = [];
  if (c.approach) lines.push({ label: stageText(language, "consultApproach"), value: c.approach });
  if (c.fallback) lines.push({ label: stageText(language, "consultFallback"), value: c.fallback });
  if (c.check) lines.push({ label: stageText(language, "consultCheck"), value: c.check });
  if (lines.length > 0) {
    return { text: lines.map((l) => `${l.label}: ${l.value}`).join("\n"), lines };
  }
  return { text: c.question };
}

function IconBack() {
  return (
    <span className="admiral-stage-icon" aria-hidden="true">
      <svg viewBox="0 0 20 20"><path d="M12.5 5 7.5 10l5 5" /></svg>
    </span>
  );
}

function IconSound({ on }: { readonly on: boolean }) {
  return (
    <span className="admiral-stage-icon" aria-hidden="true">
      {on ? (
        <svg viewBox="0 0 20 20"><path d="M3.5 8v4h3.2L11 15.5v-11L6.7 8H3.5z" /><path d="M14 7a4.2 4.2 0 0 1 0 6M16.2 4.8a7.4 7.4 0 0 1 0 10.4" /></svg>
      ) : (
        <svg viewBox="0 0 20 20"><path d="M3.5 8v4h3.2L11 15.5v-11L6.7 8H3.5z" /><path d="M14 8l4 4m0-4-4 4" /></svg>
      )}
    </span>
  );
}

function IconBook() {
  return (
    <span className="admiral-stage-icon" aria-hidden="true">
      <svg viewBox="0 0 20 20"><path d="M4.5 3.5h9a2 2 0 0 1 2 2v11H6.5a2 2 0 0 0-2 2v-15z" /><path d="M4.5 16.5a2 2 0 0 1 2-2h9" /></svg>
    </span>
  );
}

function IconClose() {
  return (
    <span className="admiral-stage-icon" aria-hidden="true">
      <svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5 5 15" /></svg>
    </span>
  );
}

function IconDiscard() {
  return (
    <span className="admiral-stage-icon" aria-hidden="true">
      <svg viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M5.5 6l.8 10.5h7.4L14.5 6M8.5 9v4.5M11.5 9v4.5" /></svg>
    </span>
  );
}

function BuoyMark() {
  return (
    <svg className="admiral-stage-ship-buoy" viewBox="0 0 24 24" aria-hidden="true">
      <circle className="admiral-stage-ship-buoy-ring" cx="12" cy="12" r="7.5" />
      <circle className="admiral-stage-ship-buoy-mark" cx="12" cy="12" r="7.5" />
    </svg>
  );
}

function CutInHull({ layer, tone, width }: { readonly layer: number; readonly tone: IdentityTone; readonly width: number }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const canvas = createFleetSilhouetteCanvas(layer, toneToRgb255(tone));
    canvas.style.width = `${width}px`;
    el.replaceChildren(canvas);
    return () => { el.replaceChildren(); };
  }, [layer, tone, width]);
  return <div ref={hostRef} className="admiral-stage-strip-hull" aria-hidden="true" />;
}

export function AdmiralStage({
  plan,
  language,
  crewById,
  crewList,
  admiralSpeech,
  mateSpeeches,
  waiting,
  lastUserText,
  talkCount = 0,
  errorMessage,
  previewShips,
  heardShipIds,
  typing = false,
  ringPulseKey = 0,
  ringPulseSend = 0,
  composerSlot,
  onSelectOption,
  onHoverOption,
  onEdit,
  onUndo,
  onLaunch,
  onLeave,
  onClosePlan,
  onLaunchComplete,
  onCreateCommodore,
  onHoldProgress,
  skipEntry = false,
  dawnOverride,
}: AdmiralStageProps) {
  const admiralStyle = useAdmiralStyle();
  const admiralStyleRef = useRef(admiralStyle);
  admiralStyleRef.current = admiralStyle;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const sceneCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const starCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tideCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const composerBoxRef = useRef<HTMLDivElement | null>(null);
  const shipCardRef = useRef<HTMLElement | null>(null);
  const ringRef = useRef<AdmiralComposerRingHandle | null>(null);
  const sailBtnRef = useRef<HTMLButtonElement | null>(null);
  const shipDomMapRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const audioRef = useRef(createStageAudio());

  const [noGl, setNoGl] = useState(false);
  // 군항을 그릴 준비가 끝났는지. 그 전에는 빈 캔버스 대신 바탕을 보인다.
  const [glPending, setGlPending] = useState(true);
  const glReadyRef = useRef<{ readonly tide: Promise<unknown>; readonly scene: Promise<unknown> } | null>(null);
  const [phase, setPhase] = useState<AdmiralStagePhase>(skipEntry ? "talk" : "entering");
  const [worldRevealed, setWorldRevealed] = useState(skipEntry);
  const [worldZoomed, setWorldZoomed] = useState(!skipEntry);
  const [soundOn, setSoundOn] = useState(false);
  const [selectedShipId, setSelectedShipId] = useState<string | null>(null);
  const [journalOpen, setJournalOpen] = useState(false);
  const [titleTruncated, setTitleTruncated] = useState(false);
  const [titlePopoverOpen, setTitlePopoverOpen] = useState(false);
  const [titleBox, setTitleBox] = useState<{ readonly left: number; readonly right: number; readonly bottom: number }>({ left: 0, right: 0, bottom: 0 });
  const helmRef = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLDivElement | null>(null);
  const titleHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const titleAimRef = useRef<HTMLParagraphElement | null>(null);
  const titleTriggerRef = useRef<HTMLButtonElement | null>(null);
  const titlePopoverRef = useRef<HTMLDivElement | null>(null);
  const titlePopoverId = useId();
  const cancelPromptId = useId();
  const [cancelOpen, setCancelOpen] = useState(false);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelKeepRef = useRef<HTMLButtonElement | null>(null);
  const [launchRejectedTick, setLaunchRejectedTick] = useState(0);
  const [narrowSpeakerKey, setNarrowSpeakerKey] = useState<string | null>(null);
  const [lampsLit, setLampsLit] = useState(skipEntry ? 5 : 0);
  const [headline, setHeadline] = useState<{ big: string; sub: string; hits?: boolean } | null>(null);
  const [cutIns, setCutIns] = useState<readonly CutInStrip[]>([]);
  const [cutInsLeaving, setCutInsLeaving] = useState(false);
  const [sailLabel, setSailLabel] = useState<string | null>(null);
  const [sailHot, setSailHot] = useState(false);
  const [geom, setGeom] = useState<StageGeometry>(() => computeStageGeometry(1024, 720));

  const [plateText, setPlateText] = useState<{ readonly scale: number; readonly height?: number }>({ scale: 1 });

  // 좁은 화면에서 한 진만 놓을 때 보고 있는 자리. 다 들어가는 동안에는 쓰지 않는다.
  const [fleetView, setFleetView] = useState<FleetView | null>(null);
  const [pendingView, setPendingView] = useState<FleetView | null>(null);
  const refocusShipRef = useRef(false);
  const waveRowRef = useRef<HTMLDivElement | null>(null);

  const currentLayout = useMemo(
    () => computeFleetLayout(plan.ships, geom, plateText.scale, plateText.height, fleetView),
    [plan.ships, geom, plateText, fleetView],
  );
  // 고르기 전 미리보기가 보이지 않는 진만 바꾸면, 보는 동안만 그 진을 놓는다.
  const previewView = useMemo(() => {
    if (!previewShips || !currentLayout.split) return null;
    const changes = changedShips(plan.ships, previewShips);
    return changes.some((c) => currentLayout.spots.has(c.shipId!)) ? null : changes[0] ?? null;
  }, [currentLayout, plan.ships, previewShips]);
  const layout = useMemo(
    () => (previewView ? computeFleetLayout(plan.ships, geom, plateText.scale, plateText.height, previewView) : currentLayout),
    [currentLayout, plan.ships, geom, plateText, previewView],
  );
  const previewLayout = useMemo(
    () => (previewShips
      ? computeFleetLayout(previewShips, geom, plateText.scale, plateText.height, previewView ?? fleetView, layout.split !== null)
      : null),
    [previewShips, geom, plateText, previewView, fleetView, layout.split],
  );
  const shownShipKey = [...layout.spots.keys()].join();

  // 보이지 않는 진의 배가 바뀌면 그 진으로 넘겨 바뀐 곳을 놓치지 않게 한다.
  const shownPlanShipsRef = useRef(plan.ships);
  useLayoutEffect(() => {
    const changes = changedShips(shownPlanShipsRef.current, plan.ships);
    shownPlanShipsRef.current = plan.ships;
    if (!currentLayout.split || changes.length === 0 || changes.some((c) => currentLayout.spots.has(c.shipId!))) return;
    setPendingView(changes[0]!);
  }, [currentLayout, plan.ships]);

  // 배 카드를 읽거나 고치는 동안에는 넘기지 않고, 닫은 뒤에 넘긴다.
  const cardOpen = selectedShipId !== null && plan.ships.some((s) => s.id === selectedShipId);
  useLayoutEffect(() => {
    if (!pendingView || cardOpen) return;
    const focused = document.activeElement;
    refocusShipRef.current = !focused || focused === document.body
      ? refocusShipRef.current
      : focused.closest(".admiral-stage-ship") !== null;
    setFleetView(pendingView);
    setPendingView(null);
  }, [cardOpen, pendingView]);

  // 초점이 있던 배가 가려지면 바뀐 배로 초점을 옮긴다.
  useLayoutEffect(() => {
    if (!refocusShipRef.current) return;
    refocusShipRef.current = false;
    shipDomMapRef.current.get(fleetView?.shipId ?? "")?.focus({ preventScroll: true });
  }, [fleetView]);

  // 진이 많아 탭 줄이 넘칠 때, 저절로 넘어간 진의 탭도 보이게 한다.
  const shownWave = layout.split?.wave;
  useLayoutEffect(() => {
    const row = waveRowRef.current;
    const tab = row?.querySelector<HTMLElement>("[aria-selected=true]");
    if (row && tab) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [shownWave]);

  const chooseFleetView = (view: FleetView) => {
    refocusShipRef.current = false;
    setPendingView(null);
    setFleetView(view);
  };

  // 명판 높이는 제목 줄 수와 사용자의 글자 크기를 따라 달라진다. 잰 높이만큼 배를 부두에서 띄운다.
  useLayoutEffect(() => {
    const plates = [...shipDomMapRef.current.values()].flatMap((el) => {
      const plate = el.querySelector<HTMLElement>(".admiral-stage-ship-plate");
      return plate ? [plate] : [];
    });
    if (plates.length === 0) return;
    const sync = () => {
      const height = Math.max(...plates.map((plate) => plate.offsetHeight));
      if (height <= 0) return;
      const scale = parseFloat(getComputedStyle(plates[0]!).getPropertyValue("--font-ui-scale")) || 1;
      setPlateText((prev) => (prev.height === height && prev.scale === scale ? prev : { scale, height }));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    for (const plate of plates) ro.observe(plate);
    return () => ro.disconnect();
  }, [plan.ships, shownShipKey]);

  // Ghost 라벨 및 고스트 셰이더 데이터 계산
  const previewDiff = useMemo(() => {
    const dimmed = new Set<string>();
    const tags: { key: string; x: number; y: number; text: string }[] = [];
    const ghostDraws: HarborShipDraw[] = [];
    if (!previewShips || !previewLayout) return { dimmed, tags, ghostDraws };

    const currentById = new Map(plan.ships.map((s) => [s.id, s]));
    const nextById = new Map(previewShips.map((s) => [s.id, s]));

    for (const s of plan.ships) {
      const next = nextById.get(s.id);
      const curSpot = layout.spots.get(s.id);
      if (!curSpot && !previewLayout.spots.has(s.id)) continue;
      if (!next) {
        if (!curSpot) continue;
        dimmed.add(s.id);
        tags.push({ key: `drop-${s.id}`, x: curSpot.x, y: curSpot.y, text: stageText(language, "ghostDropped") });
        continue;
      }
      const nextSpot = (previewLayout.spots.get(s.id) ?? curSpot)!;
      const crew = crewById.get(shipCrewId(next)) ?? fallbackCrew(shipCrewId(next));
      const layer = crew.layer ?? shipLayerForKey(crew.id);
      if (next.wave !== s.wave) {
        dimmed.add(s.id);
        ghostDraws.push({ x: nextSpot.x, y: nextSpot.y, w: nextSpot.w, layer, hue: toneToLinearRgb(crew.tone), lit: 0, ghost: true, shade: 1 });
        tags.push({ key: `move-${s.id}`, x: nextSpot.x, y: nextSpot.y, text: stageText(language, "ghostMoved", { name: crew.name, wave: next.wave }) });
      } else if (next.goal !== s.goal || next.commodoreId !== s.commodoreId || next.items.join("|") !== s.items.join("|")) {
        if (!curSpot) continue;
        ghostDraws.push({ x: curSpot.x, y: curSpot.y, w: curSpot.w, layer, hue: toneToLinearRgb(crew.tone), lit: 0, ghost: true, shade: 0.75 });
        tags.push({ key: `chg-${s.id}`, x: curSpot.x, y: curSpot.y, text: stageText(language, "ghostChanged") });
      }
    }
    for (const s of previewShips) {
      if (currentById.has(s.id)) continue;
      const nextSpot = previewLayout.spots.get(s.id);
      if (!nextSpot) continue;
      const crew = crewById.get(shipCrewId(s)) ?? fallbackCrew(shipCrewId(s));
      const layer = crew.layer ?? shipLayerForKey(crew.id);
      ghostDraws.push({ x: nextSpot.x, y: nextSpot.y, w: nextSpot.w, layer, hue: toneToLinearRgb(crew.tone), lit: 0, ghost: true, shade: 1 });
      tags.push({ key: `add-${s.id}`, x: nextSpot.x, y: nextSpot.y, text: stageText(language, "ghostJoined", { name: crew.name }) });
    }
    return { dimmed, tags, ghostDraws };
  }, [crewById, language, layout.spots, plan.ships, previewLayout, previewShips]);

  // 사령관 발화(명시적 mateSpeeches 우선, 없으면 최근 consults를 사령관별 최신 1건씩 중복 제거해 최대 2명 표시)
  const resolvedMateBubbles = useMemo<readonly StageSpeechBubble[]>(() => {
    if (mateSpeeches && mateSpeeches.length > 0) return mateSpeeches.slice(0, 2);
    const seenCrew = new Set<string>();
    const out: StageSpeechBubble[] = [];
    for (let i = plan.consults.length - 1; i >= 0 && out.length < 2; i -= 1) {
      const c = plan.consults[i]!;
      if (seenCrew.has(c.commodoreId)) continue;
      seenCrew.add(c.commodoreId);
      const formatted = formatConsultLines(c, language);
      out.push({
        crewId: c.commodoreId,
        text: formatted.text,
        ...(formatted.lines ? { lines: formatted.lines } : {}),
        streaming: c.status === "pending",
      });
    }
    return out;
  }, [language, mateSpeeches, plan.consults]);

  const selectedShipIdRef = useRef<string | null>(null);
  selectedShipIdRef.current = selectedShipId;
  const journalOpenRef = useRef(false);
  journalOpenRef.current = journalOpen;
  const titlePopoverOpenRef = useRef(false);
  titlePopoverOpenRef.current = titlePopoverOpen;
  const cancelOpenRef = useRef(false);
  cancelOpenRef.current = cancelOpen;

  const keepPlanning = useCallback(() => {
    setCancelOpen(false);
    cancelBtnRef.current?.focus({ preventScroll: true });
  }, []);

  const closeTitlePopoverAndRestoreFocus = useCallback(() => {
    setTitlePopoverOpen(false);
    requestAnimationFrame(() => {
      titleTriggerRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const closeShipCardAndRestoreFocus = useCallback((shipId: string | null) => {
    setSelectedShipId(null);
    if (!shipId) return;
    // 닫자마자 다른 진으로 넘어가면 돌아갈 배가 없다. 그때는 넘어간 배가 초점을 받는다.
    refocusShipRef.current = true;
    requestAnimationFrame(() => {
      refocusShipRef.current = false;
      shipDomMapRef.current.get(shipId)?.focus({ preventScroll: true });
    });
  }, []);

  // 배 카드가 열리면 카드 안으로 초점을 옮겨 키보드 Esc 닫기가 자연스럽게 이어지게 한다.
  useEffect(() => {
    if (selectedShipId) {
      setTitlePopoverOpen(false);
      shipCardRef.current?.focus({ preventScroll: true });
    }
  }, [selectedShipId]);

  // 다른 겹침이 열리거나 입안이 바뀌거나 출항하면 취소 확인을 거둔다.
  useEffect(() => {
    if (journalOpen || selectedShipId || titlePopoverOpen || phase !== "talk") setCancelOpen(false);
  }, [journalOpen, selectedShipId, titlePopoverOpen, phase]);
  useEffect(() => setCancelOpen(false), [plan.id]);
  useEffect(() => {
    if (cancelOpen) cancelKeepRef.current?.focus({ preventScroll: true });
  }, [cancelOpen]);

  useEffect(() => {
    setTitlePopoverOpen(false);
  }, [plan.id, plan.name]);

  useEffect(() => {
    if (!titlePopoverOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (titleRef.current?.contains(target) || titlePopoverRef.current?.contains(target)) return;
      setTitlePopoverOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [titlePopoverOpen]);

  // 캡처 단계에서 Esc를 받아 콘솔의 다른 레이어가 가로채기 전에 취소 확인·제목 팝오버·배 카드·일지를 닫고 초점을 되돌린다.
  useEffect(() => {
    const onKeyCapture = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (cancelOpenRef.current) {
        event.preventDefault();
        event.stopPropagation();
        keepPlanning();
      } else if (titlePopoverOpenRef.current) {
        event.preventDefault();
        event.stopPropagation();
        closeTitlePopoverAndRestoreFocus();
      } else if (selectedShipIdRef.current !== null) {
        event.preventDefault();
        event.stopPropagation();
        closeShipCardAndRestoreFocus(selectedShipIdRef.current);
      } else if (journalOpenRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setJournalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyCapture, true);
    return () => window.removeEventListener("keydown", onKeyCapture, true);
  }, [closeShipCardAndRestoreFocus, closeTitlePopoverAndRestoreFocus, keepPlanning]);

  const ashoreCrewIds = useMemo(
    () => new Set(resolvedMateBubbles.map((b) => b.crewId).filter((id): id is string => Boolean(id))),
    [resolvedMateBubbles],
  );

  const resolvedMateBubblesRef = useRef(resolvedMateBubbles);
  resolvedMateBubblesRef.current = resolvedMateBubbles;

  const initialDawn = dawnOverride ?? (skipEntry ? computeStageMomentum(plan, talkCount) * 0.84 : 0);

  // 시뮬레이션 가변 상태 (rAF 루프가 소유)
  const simRef = useRef({
    ships: new Map<string, ShipRuntime>(),
    leaving: new Set<ShipRuntime>(),
    ghosts: [] as HarborShipDraw[],
    formation: null as ReadonlyMap<string, { x: number; y: number; w: number; far: number }> | null,
    formationPhase: null as "form" | "go" | null,
    formationShips: null as readonly AdmiralPlanShip[] | null,
    light: { dawn: initialDawn, dawnTo: initialDawn, blaze: 0, blazeTo: 0, lift: -70, liftTo: -70, flash: 0, dim: 0, dimTo: 0, rush: 0, rushTo: 0, scroll: 0 },
    search: 0,
    searchTo: 0,
    quayLift: 0,
    quayTo: 0,
    lampOn: [0, 0, 0, 0, 0],
    lampsTarget: skipEntry ? 5 : 0,
    star: {
      x: skipEntry ? 122 : -150,
      tx: skipEntry ? 122 : -150,
      y: 540,
      scale: skipEntry ? 1 : 1.24,
      tscale: skipEntry ? 1 : 1.24,
      yaw: 0,
      tyaw: 0,
      phase: 0,
      stride: 0,
      steps: 0,
      pose: "stand" as StageAdmiralPoseName,
      hop: 1,
      pulse: 0,
      speed: 200,
      ride: null as string | null,
      arrive: null as (() => void) | null,
    },
    tide: { level: 0, to: 0, vel: 0.55, bright: 0, done: null as (() => void) | null },
    fx: [] as FxParticle[],
    beams: [] as { shipId: string; t: number }[],
    muzzles: [] as MuzzleFlash[],
    focusedId: null as string | null,
    heardIds: null as ReadonlySet<string> | null,
    dimmedIds: new Set<string>(),
    holding: false,
    held: 0,
    drumAt: 0,
    launching: false,
    hurry: false,
    epoch: 0,
    timers: new Set<ReturnType<typeof setTimeout>>(),
    wakers: new Set<() => void>(),
    geom: computeStageGeometry(1024, 720),
    captionReserve: 0,
    day: isLightThemeDocument(),
    quality: 1.5,
    slowFrames: 0,
    lastT: 0,
  });

  simRef.current.ghosts = previewDiff.ghostDraws;
  simRef.current.dimmedIds = previewDiff.dimmed;
  simRef.current.focusedId = selectedShipId;
  simRef.current.heardIds = heardShipIds ?? null;
  simRef.current.lampsTarget = lampsLit;

  // plan 변경 시 함대 런타임 동기화 — 입장 행진 중(entering)에는 배를 먼저 세우지 않고 제독이 자리에 선 뒤(talk) 입항시킨다.
  // 출항 연출 중(launching / formation)에는 위임 상태 갱신이나 창 크기 변경으로 effect가 다시 돌아도
  // 배의 자리·줄·크기·밝기·목록을 건드리지 않는다(기함 jump 페이드 방지).
  useEffect(() => {
    const sim = simRef.current;
    if (sim.launching || sim.formation || phase === "launching") {
      return;
    }
    if (phase === "entering") {
      sim.light.dawnTo = dawnOverride ?? 0;
      sim.light.blazeTo = 0;
      return;
    }
    const calm = isReducedMotionPreferred();
    const alive = new Set(plan.ships.map((s) => s.id));
    for (const [id, rec] of sim.ships) {
      if (!alive.has(id)) {
        sim.ships.delete(id);
        rec.tx = sim.geom.width + 420;
        rec.leaving = true;
        rec.litTo = 0.5;
        sim.leaving.add(rec);
      }
    }
    let newlyAdded = 0;
    for (const ship of plan.ships) {
      const placed = layout.spots.get(ship.id);
      // 다른 진의 배는 가려 둔 채 자리만 지킨다. 출항 대형에는 모든 배가 함께 선다.
      const spot = placed ?? { x: sim.geom.width / 2, y: sim.geom.y2, w: layout.nearWidth, row: 0, far: 0 };
      const crew = crewById.get(shipCrewId(ship)) ?? fallbackCrew(shipCrewId(ship));
      const layer = crew.layer ?? shipLayerForKey(crew.id);
      const hue = toneToLinearRgb(crew.tone);
      let rec = sim.ships.get(ship.id);
      if (!rec) {
        const startOffset = newlyAdded * 110;
        if (placed) newlyAdded += 1;
        rec = {
          id: ship.id,
          data: ship,
          x: skipEntry || calm || !placed ? spot.x : -spot.w * 0.7 - startOffset,
          y: spot.y,
          w: spot.w,
          tx: spot.x,
          ty: spot.y,
          tw: spot.w,
          far: spot.far,
          row: spot.row,
          v: 0,
          lit: skipEntry || calm ? 1 : 0.06,
          litTo: 1,
          focus: 0,
          shade: placed && (skipEntry || calm) ? 1 : 0,
          shadeTo: placed ? 1 : 0,
          seed: (ship.id.charCodeAt(0) % 17) * 0.7 + Math.random() * 2,
          smoke: 0.16,
          over: 0,
          leaving: false,
          jump: null,
          layer,
          hue,
          bob: 0,
        };
        sim.ships.set(ship.id, rec);
      } else {
        rec.data = ship;
        rec.layer = layer;
        rec.hue = hue;
        if (!placed) {
          rec.jump = null;
          rec.row = 0;
          rec.shadeTo = 0;
          if (calm) rec.shade = 0;
        } else if (!calm && (rec.row !== spot.row || spot.x < rec.tx - 50)) {
          rec.jump = { x: spot.x, y: spot.y, w: spot.w, row: spot.row, far: spot.far };
        } else {
          rec.tx = spot.x;
          rec.ty = spot.y;
          rec.tw = spot.w;
          rec.row = spot.row;
          rec.far = spot.far;
          if (calm && rec.shadeTo === 0) {
            rec.x = spot.x;
            rec.shade = rec.shadeTo = 1;
          }
        }
      }
    }
    const nextDawn = dawnOverride ?? computeStageMomentum(plan, talkCount) * 0.84;
    sim.light.dawnTo = Math.min(1, nextDawn);
    sim.light.blazeTo = nextDawn > 1 ? 1 : 0;
  }, [crewById, dawnOverride, launchRejectedTick, layout.nearWidth, layout.spots, phase, plan, skipEntry, talkCount]);

  // 입력·전송 펄스를 계기 링에 전달
  useEffect(() => {
    if (ringPulseKey > 0) ringRef.current?.pulseKey();
  }, [ringPulseKey]);

  useEffect(() => {
    if (ringPulseSend > 0) ringRef.current?.pulseSend();
  }, [ringPulseSend]);

  // 사령관 의견 대기 중 주기적 발광 신호(모스)
  useEffect(() => {
    if (phase !== "talk" || !waiting?.consultingIds?.length) return;
    const ids = waiting.consultingIds;
    const fire = () => {
      const sim = simRef.current;
      if (sim.launching) return;
      const target = plan.ships.find((s) => ids.includes(shipCrewId(s)));
      if (target) {
        sim.beams.push({ shipId: target.id, t: 0 });
        ringRef.current?.pulseMorse();
      }
    };
    fire();
    const id = setInterval(fire, 3200);
    return () => clearInterval(id);
  }, [phase, plan.ships, waiting?.consultingIds]);

  // 대기/말하기/입력 중 제독 자세 반응
  useEffect(() => {
    const sim = simRef.current;
    if (phase !== "talk" || sim.launching) return;
    if (waiting) {
      sim.star.pose = "think";
      sim.star.tyaw = STAGE_ADMIRAL_FACING_YAW.front;
      if (waiting.consultingIds?.length) {
        const target = plan.ships.find((s) => waiting.consultingIds!.includes(shipCrewId(s)));
        if (target) sim.beams.push({ shipId: target.id, t: 0 });
      }
      return;
    }
    if (typing) {
      sim.star.pose = "listen";
      sim.star.tyaw = STAGE_ADMIRAL_FACING_YAW.front;
      return;
    }
    if (admiralSpeech?.streaming) {
      sim.star.pose = "speak";
      sim.star.tyaw = STAGE_ADMIRAL_FACING_YAW.front;
      return;
    }
    sim.star.pose = "stand";
    sim.star.tyaw = STAGE_ADMIRAL_FACING_YAW.front;
  }, [admiralSpeech?.streaming, phase, plan.ships, typing, waiting]);

  // 박자 도우미. 읽을 거리가 떠 있는 박자는 `reading` 으로 움직임 줄이기에서도 제 길이를 지킨다.
  const beat = useCallback((ms: number, reading = false) => {
    const sim = simRef.current;
    const ep = sim.epoch;
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        clearTimeout(id);
        sim.timers.delete(id);
        sim.wakers.delete(done);
        if (ep === sim.epoch) resolve();
        else reject(new Error("aborted"));
      };
      const delay = sim.hurry ? 0 : isReducedMotionPreferred() && !reading ? Math.min(ms, 240) : ms;
      const id = setTimeout(done, delay);
      sim.timers.add(id);
      sim.wakers.add(done);
    });
  }, []);

  const flood = useCallback((to: number, seconds: number, bright?: number) => {
    const sim = simRef.current;
    if (bright !== undefined) sim.tide.bright = bright;
    sim.tide.to = to;
    sim.tide.vel = 1 / Math.max(0.05, seconds);
    if (isReducedMotionPreferred() || sim.hurry) {
      sim.tide.level = to;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      sim.tide.done?.();
      sim.tide.done = resolve;
    });
  }, []);

  const walkStar = useCallback((x: number, speed = 200) => {
    const sim = simRef.current;
    sim.star.tx = x;
    sim.star.speed = speed;
    if (isReducedMotionPreferred() || sim.hurry) {
      sim.star.x = x;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      sim.star.arrive?.();
      sim.star.arrive = resolve;
    });
  }, []);

  const setPose = useCallback((pose: StageAdmiralPoseName, facing?: StageAdmiralFacing) => {
    simRef.current.star.pose = pose;
    if (facing) simRef.current.star.tyaw = STAGE_ADMIRAL_FACING_YAW[facing];
  }, []);

  const triggerShake = useCallback((px = 5, ms = 700) => {
    if (isReducedMotionPreferred() || simRef.current.hurry) return;
    rootRef.current?.animate(
      [0, 1, -0.7, 0.5, -0.32, 0.18, -0.08, 0].map((k) => ({ transform: `translate(${k * px * 0.35}px,${k * px}px)` })),
      { duration: ms, easing: "ease-out" },
    );
  }, []);

  const fireSalvo = useCallback((power = 1) => {
    const sim = simRef.current;
    const line = [...sim.ships.values()]
      .filter((r) => r.x > 0 && r.x < sim.geom.width * 1.1)
      .sort((a, b) => b.w - a.w)
      .slice(0, 3);
    line.forEach((r, idx) => {
      const origin = FLEET_GUN_ORIGINS[r.layer] ?? FLEET_GUN_ORIGINS[0]!;
      const points = r.layer === 0 ? [origin, [0.797, 301] as const] : [origin];
      for (const [k, y] of points) {
        sim.muzzles.push({
          x: r.x + (k - 0.5) * r.w,
          y: r.y - ((FLEET_SHIP_WL - y) / FLEET_SHIP_W) * r.w,
          s: Math.max(90, r.w * 0.34),
          i: 1.1 * power,
          wait: idx * 0.1,
        });
      }
    });
    sim.light.flash = Math.max(sim.light.flash, 0.7 * power);
    audioRef.current.play("gun");
  }, []);

  // 입장 연출(최초 입안 시): 시안(`app.js` `enter`+`raise(true)`)의 시간표 그대로 진행한다.
  // 0~0.56s 명령 빛줄기 → 0.56~2.66s 밀물(2.1s) → 0.64s 잠김 → 1.9s 물 빠짐 → 0.7s 뒤 제독 행진 → 0.56s 정지 → 발 구름·표제(2.7s) → 자리 복귀.
  useEffect(() => {
    if (skipEntry) return;
    const sim = simRef.current;
    sim.epoch += 1;
    let cancelled = false;
    (async () => {
      try {
        setPhase("entering");
        setWorldRevealed(false);
        setWorldZoomed(true);
        sim.light.dawn = sim.light.dawnTo = dawnOverride ?? 0;
        sim.light.blaze = sim.light.blazeTo = 0;
        sim.star.x = sim.star.tx = -150;
        sim.star.scale = sim.star.tscale = 1.24;
        // 0. 입력창에서 제독 머리 쪽으로 명령 빛줄기(0.56s)
        if (!isReducedMotionPreferred()) {
          const w0 = sim.geom.width;
          const h0 = sim.geom.height;
          for (let i = 0; i < 13; i += 1) {
            sim.fx.push({
              kind: "ray",
              x: w0 * 0.5,
              y: h0 - 96,
              x0: w0 * 0.5 + (i / 12 - 0.5) * 260,
              y0: h0 - 96,
              x1: w0 * 0.5 + (Math.random() - 0.5) * 26,
              y1: 60 + (Math.random() - 0.5) * 30,
              t: -(i % 4) * 0.04,
              d: 0.62,
              r: 1.2 + Math.random(),
            });
          }
        }
        await beat(560);
        if (cancelled) return;
        const limit = new Promise((resolve) => setTimeout(resolve, SCENE_READY_LIMIT_MS));
        // 건너뛰기를 누르면 준비를 기다리지 않는다. 군항은 준비되는 대로 나타난다.
        const untilReady = (ready: Promise<unknown> | undefined) => new Promise<void>((resolve) => {
          const done = () => {
            sim.wakers.delete(done);
            resolve();
          };
          if (sim.hurry) return done();
          sim.wakers.add(done);
          void Promise.race([ready, limit]).then(done);
        });
        await untilReady(glReadyRef.current?.tide);
        if (cancelled) return;
        // 1. 밀물이 대화 화면 위로 천천히 차오름(2.1s)
        sim.tide.level = 0;
        sim.tide.to = 0;
        audioRef.current.play("tide");
        await flood(1, 2.1, 0);
        if (cancelled) return;
        // 군항이 아직이면 물이 찬 채로 기다린다. 끝나지 않아도 연출은 이어 간다.
        await untilReady(glReadyRef.current?.scene);
        if (cancelled) return;
        // 2. 밀물 뒤에서 푸른 밤의 군항을 열고 640ms 머문 뒤 물이 빠짐(1.9s)
        setWorldRevealed(true);
        await beat(640);
        if (cancelled) return;
        audioRef.current.play("tide");
        void flood(0, 1.9, 0);
        const w = sim.geom.width;
        const mid = w * 0.5;
        await beat(700);
        if (cancelled) return;
        const lampTimer = setInterval(() => {
          const lit = LAMP_POSITIONS.filter((f) => sim.star.x > w * f - 30).length;
          setLampsLit((prev) => {
            if (lit > prev) audioRef.current.play("lamp");
            return Math.max(prev, lit);
          });
        }, 60);
        try {
          await walkStar(mid, Math.max(140, w * 0.165));
        } finally {
          clearInterval(lampTimer);
        }
        if (cancelled) return;
        sim.star.x = mid;
        setPose("stand", "front");
        await beat(560);
        sim.star.hop = 0;
        await beat(330);
        if (!isReducedMotionPreferred()) {
          sim.fx.push({ kind: "ring", x: mid, y: sim.geom.feet - 4, t: 0, d: 1.1 });
        }
        audioRef.current.play("drum");
        triggerShake(6, 700);
        setLampsLit(5);
        setHeadline({ big: stageText(language, "headlineEnter"), sub: "" });
        setWorldZoomed(false);
        sim.star.tscale = 1;
        setPose("cheer", "front");
        await beat(2700);
        setHeadline(null);
        setPose("stand", "front");
        await beat(420);
        await walkStar(sim.geom.homeX, 290);
        if (cancelled) return;
        sim.hurry = false;
        setPhase("talk");
      } catch {
        // 중단됨
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [beat, dawnOverride, flood, language, setPose, skipEntry, triggerShake, walkStar]);

  // 출항 연출: 서버가 onLaunch()=true 를 돌려준 뒤에만 시작한다.
  const startLaunch = useCallback(async () => {
    const sim = simRef.current;
    if (sim.launching || plan.ships.length === 0) return;
    sim.launching = true;
    try {
      if (onLaunch) {
        const accepted = await onLaunch();
        if (!accepted) {
          sim.launching = false;
          sim.formation = null;
          sim.formationPhase = null;
          sim.formationShips = null;
          setPose("stand", "front");
          // 떠나지 않았으므로 차오른 색과 "닻을 올립니다"를 거둔다.
          sailBtnRef.current?.style.setProperty("--admiral-stage-hold", "0");
          setSailLabel(null);
          setLaunchRejectedTick((n) => n + 1);
          return;
        }
      }
      sim.epoch += 1;
      sim.hurry = false;
      setSelectedShipId(null);
      setJournalOpen(false);
      setPhase("launching");

      const btn = sailBtnRef.current;
      const root = rootRef.current;
      if (btn && root && !isReducedMotionPreferred()) {
        const b = btn.getBoundingClientRect();
        const o = root.getBoundingClientRect();
        const cx = b.x - o.x + b.width / 2;
        const cy = b.y - o.y;
        for (let i = 0; i < 42; i += 1) {
          const a = -Math.PI * (0.12 + Math.random() * 0.76);
          const v = 90 + Math.random() * 330;
          sim.fx.push({ kind: "ember", x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, d: 0.7 + Math.random() * 0.8, r: 0.8 + Math.random() * 1.5 });
        }
      }
      audioRef.current.play("drum");
      triggerShake(7, 700);

      // 1. 암전 → 제독 뒤돌아보기 → 탐조등·기적 → 일출
      sim.light.dimTo = 0.82;
      void walkStar(sim.geom.width / 2, 520);
      sim.star.tscale = 1.42;
      setPose("stand", "back");
      await beat(1050);
      sim.star.x = sim.star.tx = sim.geom.width / 2;
      sim.light.dimTo = 0;
      sim.searchTo = 1;
      audioRef.current.play("light");
      audioRef.current.play("horn");
      triggerShake(4, 1100);
      await beat(520);

      setPose("hail", "back");
      sim.light.liftTo = sim.geom.height * 0.062;
      sim.light.dawnTo = 1;
      sim.light.blazeTo = 1;
      setHeadline({ big: "", sub: stageText(language, "headlineAllOut") });
      await beat(2700, true);
      setHeadline(null);

      // 2. 사령관 응답 컷인 (최대 6명)
      const uniqueCrewIds = [...new Set(plan.ships.map(shipCrewId))].slice(0, 6);
      const hPct = 100 / Math.max(1, uniqueCrewIds.length);
      const tilt = uniqueCrewIds.length > 1 ? 9 : 0;
      const strips: CutInStrip[] = uniqueCrewIds.map((cid, i) => {
        const crew = crewById.get(cid) ?? fallbackCrew(cid);
        const ship = plan.ships.find((s) => shipCrewId(s) === cid)!;
        const layer = crew.layer ?? shipLayerForKey(crew.id);
        return {
          crew,
          goal: ship.goal,
          layer,
          side: i % 2 === 1 ? "right" : "left",
          topPct: i * hPct - 3,
          heightPct: hPct + 6,
          clipPath: `polygon(0 ${i ? tilt : 0}%,100% 0,100% ${i === uniqueCrewIds.length - 1 ? 100 : 100 - tilt}%,0 100%)`,
        };
      });
      setCutInsLeaving(false);
      for (let i = 0; i < strips.length; i += 1) {
        if (i > 0) await beat(strips.length > 4 ? CUTIN_GAP_MS.many : CUTIN_GAP_MS.few, true);
        setCutIns(strips.slice(0, i + 1));
        audioRef.current.play("drum");
        triggerShake(3.5, 380);
      }
      await beat(CUTIN_HOLD_MS - CUTIN_FORM_MS, true);

      // 3. 외해 출항 대형 + 제독 선두함 승선 + 3연발 예포
      sim.quayTo = 1;
      sim.formationPhase = "form";
      sim.formationShips = plan.ships;
      const form = computeSailFormation(plan.ships, sim.geom.width, sim.geom.height, sim.geom.narrow, "form");
      sim.formation = form;
      for (const [id, target] of form) {
        const rec = sim.ships.get(id);
        if (rec) {
          rec.y = target.y;
          rec.w = target.w;
          rec.x = target.x - sim.geom.width * 0.24;
          rec.v = sim.geom.width * 0.1;
          rec.shade = rec.shadeTo = 1;
          rec.lit = rec.litTo = 1;
          rec.jump = null;
        }
      }
      const lead = [...plan.ships].sort((a, b) => a.wave - b.wave)[0];
      if (lead) sim.star.ride = lead.id;
      sim.star.tscale = sim.star.scale = sim.geom.narrow ? 0.5 : 0.56;
      setPose("command", "right");
      sim.light.rushTo = 1;
      sim.light.rush = 0.7;
      sim.light.scroll += 900;
      await beat(CUTIN_FORM_MS, true);

      audioRef.current.play("horn");
      setCutInsLeaving(true);
      await beat(CUTIN_FADE_MS, true);
      setCutIns([]);
      await beat(200);

      setHeadline({ big: stageText(language, "headlineLaunch"), sub: `〈${plan.name}〉`, hits: true });
      await beat(330, true);
      fireSalvo(1);
      triggerShake(9, 900);
      await beat(760, true);
      fireSalvo(1);
      triggerShake(9, 900);
      await beat(820, true);
      fireSalvo(1.25);
      triggerShake(12, 1200);
      await beat(2800, true);

      // 4. 수평선 너머로 출항 → 밝은 밀물로 대화 복귀
      setHeadline(null);
      sim.formationPhase = "go";
      sim.formation = computeSailFormation(sim.formationShips ?? plan.ships, sim.geom.width, sim.geom.height, sim.geom.narrow, "go");
      await beat(1700);
      audioRef.current.play("tide");
      await flood(1, 1.4, 1);
      onLaunchComplete?.();
    } catch {
      // 중단됨
    } finally {
      sim.launching = false;
    }
  }, [beat, crewById, fireSalvo, flood, language, onLaunch, onLaunchComplete, plan.name, plan.ships, setPose, triggerShake, walkStar]);

  const startLaunchRef = useRef(startLaunch);
  startLaunchRef.current = startLaunch;
  const onHoldProgressRef = useRef(onHoldProgress);
  onHoldProgressRef.current = onHoldProgress;

  // 메인 렌더 루프 (WebGL2 바다·함대·부두 + 고해상도 제독 + 밀물 + 2D FX + 길게 누르기 진행)
  useEffect(() => {
    const root = rootRef.current;
    const sceneCanvas = sceneCanvasRef.current;
    const starCanvas = starCanvasRef.current;
    const tideCanvas = tideCanvasRef.current;
    const fxCanvas = fxCanvasRef.current;
    if (!root || !sceneCanvas || !starCanvas || !tideCanvas || !fxCanvas) return;

    // 밀물이 가장 먼저 쓰이고, 제독은 군항이 열린 뒤에 걸어 나온다.
    const tideGl = createTideOverlay(tideCanvas);
    const scene = createHarborScene(sceneCanvas, {
      after: tideGl.ready,
      onContextLost: () => setNoGl(true),
      onContextRestored: () => setNoGl(false),
    });
    const heroStar = createStageHeroAdmiral(starCanvas, { after: scene.ready });
    glReadyRef.current = { tide: tideGl.ready, scene: scene.ready };
    const fxCtx = fxCanvas.getContext("2d");

    const sim = simRef.current;
    sim.day = isLightThemeDocument();
    const offTheme = subscribeLightTheme((next) => { sim.day = next; });

    let fxDirty = false;
    let rafId = 0;
    let stopped = false;
    void scene.ready.then((ok) => {
      if (stopped) return;
      setGlPending(false);
      if (!ok) setNoGl(true);
    });

    const measure = () => {
      const w = root.clientWidth;
      const h = root.clientHeight;
      if (w <= 0 || h <= 0) return;
      const g = computeStageGeometry(w, h);
      const firstMeasure = sim.geom.width === 1024 && sim.geom.height === 720 && sim.lastT === 0;
      sim.geom = g;
      sim.captionReserve = parseFloat(getComputedStyle(root).getPropertyValue("--admiral-stage-caption-reserve")) || 0;
      if (firstMeasure && skipEntry) {
        sim.star.x = sim.star.tx = g.homeX;
        sim.star.y = g.feet;
      }
      if (sim.formation && sim.formationPhase && sim.formationShips) {
        const resizedForm = computeSailFormation(sim.formationShips, w, h, g.narrow, sim.formationPhase);
        sim.formation = resizedForm;
        for (const [id, target] of resizedForm) {
          const rec = sim.ships.get(id);
          if (rec) {
            rec.tx = target.x;
            rec.ty = target.y;
            rec.tw = target.w;
            rec.far = target.far;
            rec.jump = null;
          }
        }
      }
      setGeom(g);
      const d = Math.min(window.devicePixelRatio || 1, 1.5);
      fxCanvas.width = Math.round(w * d);
      fxCanvas.height = Math.round(h * d);
      fxCtx?.setTransform(d, 0, 0, d, 0, 0);
      fxDirty = true;
      scene.size(w, h, Math.min(window.devicePixelRatio || 1, sim.quality));
      tideGl.size(w, h);
    };
    measure();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(root);

    const frame = (ms: number) => {
      if (stopped) return;
      rafId = requestAnimationFrame(frame);
      if (document.hidden) return;
      const t = ms / 1000;
      const rawDt = sim.lastT ? Math.max(0, t - sim.lastT) : 0.016;
      const dt = Math.min(0.05, rawDt);
      sim.lastT = t;

      const calm = isReducedMotionPreferred();
      const k = calm ? 1 : 0;
      const to = (a: number, b: number, r: number) => (k ? b : mix(a, b, ease(r, dt)));
      const G = sim.geom;
      const L = sim.light;

      // 동적 해상도 품질 조절
      sim.slowFrames = dt > 0.024 ? sim.slowFrames + 1 : Math.max(0, sim.slowFrames - 0.25);
      if (sim.slowFrames > 70 && sim.quality > 0.7) {
        sim.quality = Math.max(0.7, sim.quality * 0.8);
        sim.slowFrames = 0;
        scene.size(G.width, G.height, Math.min(window.devicePixelRatio || 1, sim.quality));
      }

      // 개시 단추 길게 누르기 진행: 저프레임 환경에서도 1.45초 안팎에 차도록 누르고 있는 동안만
      // 실제 경과 시간을 쓰되, 잠깐 멈췄다 돌아올 때 저절로 떠나지 않게 한 번에 0.25초까지만 채운다.
      if (sim.holding || sim.held > 0) {
        const holdDt = Math.min(0.25, rawDt);
        sim.held = clamp(sim.held + (sim.holding ? holdDt / 1.45 : -dt * 1.6), 0, 1);
        const btn = sailBtnRef.current;
        if (btn) btn.style.setProperty("--admiral-stage-hold", String(sim.held));
        setSailHot(sim.held > 0.55);
        ringRef.current?.setHeat(sim.held);
        onHoldProgressRef.current?.(sim.held);
        L.rushTo = sim.held > 0.05 ? sim.held * 0.1 : 0;
        L.lift = Math.max(L.lift, -70 + sim.held * 66);
        if (sim.held > sim.drumAt) {
          sim.drumAt = sim.held + Math.max(0.09, 0.3 - sim.held * 0.22);
          audioRef.current.play("drum");
          triggerShake(1 + sim.held * 3.5, 420);
        }
        if (sim.held === 0) {
          sim.drumAt = 0;
          ringRef.current?.setHeat(0);
          onHoldProgressRef.current?.(0);
        }
        if (sim.held >= 1) {
          sim.holding = false;
          sim.held = 0;
          sim.drumAt = 0;
          setSailHot(false);
          ringRef.current?.setHeat(0);
          ringRef.current?.pulseBlast();
          onHoldProgressRef.current?.(0);
          void startLaunchRef.current();
        }
      }

      // 빛·바다 보간
      L.dawn = to(L.dawn, L.dawnTo, 0.9);
      L.blaze = to(L.blaze, L.blazeTo, 1.05);
      L.lift = to(L.lift, L.liftTo, 0.55);
      L.rush = to(L.rush, L.rushTo, 0.9);
      L.flash = Math.max(0, L.flash - dt * 2.6);
      L.dim = to(L.dim, L.dimTo, 2.5);
      L.scroll += dt * L.rush * 330 * (k ? 0 : 1);
      sim.search = to(sim.search, sim.searchTo, 1.3);
      sim.quayLift = to(sim.quayLift, sim.quayTo, 1.5);

      // 함대 물리·명판 좌표 갱신
      const shipDraws: HarborShipDraw[] = [];
      for (const r of [...sim.ships.values(), ...sim.leaving]) {
        if (sim.formation && !r.leaving) {
          const f = sim.formation.get(r.id);
          if (f) {
            r.tx = f.x;
            r.ty = f.y;
            r.tw = f.w;
            r.far = f.far;
          }
        }
        if (r.jump) {
          r.shadeTo = 0;
          if (r.shade < 0.04) {
            r.row = r.jump.row;
            r.tx = r.jump.x;
            r.ty = r.jump.y;
            r.tw = r.jump.w;
            r.far = r.jump.far;
            r.x = r.tx - 70;
            r.y = r.ty;
            r.w = r.tw;
            r.v = 60;
            r.jump = null;
            r.shadeTo = 1;
          }
        }
        const acc = sim.formation ? 0.55 : r.leaving ? 0.22 : 0.75;
        const vmax = sim.formation ? G.width * 0.9 : G.width * 0.52;
        const wantV = clamp((r.tx - r.x) * (sim.formation ? 0.95 : 1.25), -vmax, vmax);
        r.v = mix(r.v, wantV, ease(acc * 3.6, dt));
        r.x += r.v * dt;
        r.y = mix(r.y, r.ty, ease(1.6, dt));
        r.w = mix(r.w, r.tw, ease(1.6, dt));
        r.shade = mix(r.shade, r.shadeTo, ease(r.shadeTo ? 1.7 : 5, dt));
        r.lit = r.litTo > r.lit ? Math.min(r.litTo, r.lit + dt * 1.05) : mix(r.lit, r.litTo, ease(2, dt));

        const isDim = sim.dimmedIds.has(r.id);
        const f = r.leaving || isDim
          ? 0
          : r.id === sim.focusedId || sim.heardIds?.has(r.id)
            ? 0.85
            : r.over
              ? 0.5
              : 0;
        r.focus = mix(r.focus, f, ease(4, dt));
        const speed = clamp(Math.abs(r.v) / 260 + L.rush, 0, 1);
        r.smoke = mix(r.smoke, (r.lit > 0.5 ? 0.16 : 0) + speed * 0.75, ease(0.7, dt));
        const flick = r.lit > 0.1 && r.lit < 0.96 ? (Math.sin(t * 47 + r.seed) > -0.2 ? 1 : 0.35) : 1;
        const amp = k ? 0 : 1;
        r.bob = Math.sin(t * 0.62 + r.seed) * (0.9 + L.rush * 2.8) * amp * (r.w / 420);
        const roll = (Math.sin(t * 0.47 + r.seed * 2) * 0.0022 + Math.sin(t * 0.8 + r.seed) * 0.005 * L.rush - 0.006 * L.rush) * amp;

        const hidden = r.shadeTo === 0 && !r.jump && r.shade < 0.01;
        if (!hidden) shipDraws.push({
          x: r.x,
          y: r.y + r.bob,
          w: r.w,
          layer: r.layer,
          hue: r.hue,
          lit: r.lit * flick,
          focus: r.focus,
          far: r.far,
          shade: r.shade * (isDim ? 0.42 : 1),
          speed,
          smoke: r.smoke,
          seed: r.seed,
          roll,
        });

        const btn = shipDomMapRef.current.get(r.id);
        if (btn) {
          const pw = parseFloat(worldRef.current?.style.getPropertyValue("--admiral-stage-pw") || "220");
          btn.style.left = `${r.x - pw / 2}px`;
          btn.style.top = `${r.y + PLATE_DROP}px`;
          btn.style.setProperty("--admiral-stage-sw", `${r.w * 0.82}px`);
          btn.style.setProperty("--admiral-stage-sh", `${r.w * 0.17}px`);
          btn.style.opacity = String(clamp((r.shade - 0.25) * 1.5, 0, 1));
          btn.classList.toggle("is-awake", r.lit > 0.7);
        }
        if (r.leaving && r.x > G.width + 340) {
          sim.leaving.delete(r);
        }
      }
      for (const ghost of sim.ghosts) shipDraws.push(ghost);

      // 제독 위치·걷기·고해상도 렌더
      const st = sim.star;
      if (st.ride) {
        const lead = sim.ships.get(st.ride);
        if (lead) {
          st.x = st.tx = lead.x + lead.w * 0.405;
          st.y = lead.y - lead.w * 0.06 + lead.bob;
        }
      } else {
        st.y = mix(st.y, G.feet, 0.2);
      }
      const gap = st.tx - st.x;
      const walking = Math.abs(gap) > 2 && !st.ride;
      if (walking) {
        st.x += clamp(gap, -st.speed * dt, st.speed * dt);
        st.phase += (dt * st.speed) / 27;
        const stepNum = Math.floor(st.phase / Math.PI);
        if (stepNum !== st.steps) {
          st.steps = stepNum;
          audioRef.current.play("step");
        }
      } else if (st.arrive) {
        const cb = st.arrive;
        st.arrive = null;
        cb();
      }
      st.stride = mix(st.stride, walking ? 1 : 0, ease(8, dt));
      const targetYaw = walking ? Math.sign(gap) * STAGE_ADMIRAL_FACING_YAW.right : st.tyaw;
      st.yaw = mix(st.yaw, targetYaw, ease(4.5, dt));
      st.scale = mix(st.scale, st.tscale, ease(2.2, dt));
      st.pulse = Math.max(0, st.pulse - dt * 0.7);
      if (st.hop < 1) st.hop = Math.min(1, st.hop + dt / 0.34);

      const starSize = G.starK * st.scale;
      const liftY = Math.sin(st.hop * Math.PI) * 11;
      starCanvas.style.transform = `translate3d(${st.x - 110}px,${st.y - 196 - liftY}px,0) scale(${starSize})`;
      if (st.x > -200 && st.x < G.width + 200) {
        heroStar.draw({
          t: k ? 14 : t,
          dt,
          pose: st.pose,
          yaw: st.yaw,
          phase: st.phase,
          stride: st.stride,
          pulse: st.pulse,
          rush: L.rush,
          scale: starSize,
          slowFrames: sim.slowFrames,
          calm,
          day: sim.day,
          style: admiralStyleRef.current,
        });
      }

      // 부두 등화·스포트라이트·발광 신호·탐조등·예포
      const spots: [number, number, number, number][] = [];
      if (!st.ride) {
        spots.push([st.x, G.feet - 4, clamp((st.x + 60) / 160, 0, 1) * (1 + st.pulse * 0.8), 124 * starSize]);
      }
      if (!sim.launching) {
        resolvedMateBubblesRef.current.forEach((b, slotIdx) => {
          if (!b.crewId) return;
          const mx = G.narrow ? G.width - 42 - slotIdx * 62 : slotIdx ? G.width - 216 : G.width - 92;
          const my = G.narrow ? G.feet - slotIdx * 4 : slotIdx ? G.feet - 8 : G.feet;
          const ms = G.narrow ? (slotIdx ? 0.68 : 0.74) : slotIdx ? 1.12 : 1.62;
          spots.push([mx, my - 4, slotIdx ? 0.7 : 1, (118 * ms) / 1.62]);
        });
      }
      LAMP_POSITIONS.forEach((_, i) => {
        sim.lampOn[i] = to(sim.lampOn[i]!, i < sim.lampsTarget ? 1 : 0, 5);
      });
      const rays: [number, number, number, number][] = [];
      for (let i = sim.beams.length - 1; i >= 0; i -= 1) {
        const b = sim.beams[i]!;
        b.t += dt / 1.3;
        const rec = sim.ships.get(b.shipId);
        if (b.t >= 1 || !rec || (rec.shadeTo === 0 && !rec.jump)) {
          sim.beams.splice(i, 1);
          continue;
        }
        const x0 = st.x + 40 * starSize;
        const y0 = G.feet - 150 * starSize;
        const x1 = rec.x;
        const y1 = rec.y - rec.w * 0.1;
        const on = (b.t * 9) % 4 < (Math.floor((b.t * 9) / 4) % 2 ? 2.6 : 1.1) ? 1 : 0.06;
        rays.push([x0, y0, Math.atan2(y0 - y1, x1 - x0), on * 1.5]);
      }
      if (sim.search > 0.01) {
        shipDraws
          .filter((r) => !r.ghost)
          .slice(0, 7)
          .forEach((r, i) => {
            rays.push([
              r.x + r.w * (0.04 + (i % 3) * 0.02),
              r.y - r.w * 0.185,
              1.57 + Math.sin(t * 0.28 + i * 1.9) * 0.42,
              sim.search * (0.75 - (r.far ?? 0) * 0.5),
            ]);
          });
      }
      const flashes: [number, number, number, number][] = [];
      for (let i = sim.muzzles.length - 1; i >= 0; i -= 1) {
        const m = sim.muzzles[i]!;
        m.wait -= dt;
        if (m.wait > 0) continue;
        if (m.i > 0) {
          m.i -= dt * 3.9;
          flashes.push([m.x, m.y, Math.max(0.001, m.i), m.s]);
        } else {
          m.f = (m.f ?? 1) - dt / 2.3;
          if (m.f <= 0) {
            sim.muzzles.splice(i, 1);
            continue;
          }
          flashes.push([m.x, m.y, -m.f, m.s]);
        }
      }

      const effectiveHz = sim.formation ? Math.round(G.height * 0.46) : G.hz;
      // 등대 꼭대기(y=0.173)가 오른쪽 위 '소리'·'일지' 단추(오른쪽 ~195px, y<=50px) 뒤로 들어가지 않게
      // 단추 높이까지 닿는 창에서는 등대를 단추 왼쪽 빈 하늘로 옮기고, 아주 낮은 창에서만 상단 잘림을 막는다.
      // 창 버튼 자리를 비운 무대에서는 단추 왼쪽이 제목과 붙으므로, '일지'와 창 버튼 사이의 빈틈에 세운다.
      const baseHouseX = G.narrow ? G.width * 0.86 : G.width * 0.885;
      const houseScale = clamp((effectiveHz - 8) / Math.max(1, G.height * 0.173), 0.78, 1);
      const houseTopY = effectiveHz - G.height * 0.173 * houseScale;
      const houseX = houseTopY < 58 && !G.narrow
        ? sim.captionReserve > 0
          ? G.width - sim.captionReserve
          : Math.min(baseHouseX, Math.max(G.width * 0.74, G.width - 224))
        : baseHouseX;
      scene.draw({
        t: k ? 14 : t,
        hz: effectiveHz,
        qy: G.qy + sim.quayLift * (G.height - G.qy + 60),
        sunX: G.width / 2,
        lift: L.lift,
        dawn: L.dawn,
        blaze: L.blaze,
        rush: L.rush,
        scroll: L.scroll,
        flash: L.flash,
        dim: L.dim,
        day: sim.day,
        house: [houseX, houseScale],
        lamps: LAMP_POSITIONS.map((x, i) => [x * G.width, sim.lampOn[i]!, 0, 0] as const),
        spots,
        beams: rays,
        muzzles: flashes,
        ships: shipDraws,
      });

      // 밀물 오버레이
      const td = sim.tide;
      if (td.level !== td.to) {
        td.level = clamp(td.level + Math.sign(td.to - td.level) * td.vel * dt, 0, 1);
      }
      if (td.level === td.to && td.done) {
        const cb = td.done;
        td.done = null;
        cb();
      }
      const easeTide = td.level * td.level * (3 - 2 * td.level);
      tideGl.draw(k ? 14 : t, easeTide, td.bright, td.level === td.to ? 0 : 1, sim.day);
      if (!tideGl.ok && !tideGl.pending) {
        tideCanvas.style.opacity = String(easeTide);
        tideCanvas.style.background = "var(--admiral-stage-tide-fallback)";
      }

      // 2D 불꽃·파동 FX
      if (fxCtx) {
        if (sim.fx.length === 0) {
          if (fxDirty) {
            fxCtx.clearRect(0, 0, G.width, G.height);
            fxDirty = false;
          }
        } else {
          fxDirty = true;
          fxCtx.clearRect(0, 0, G.width, G.height);
          fxCtx.globalCompositeOperation = sim.day ? "source-over" : "lighter";
          fxCtx.lineCap = "round";
          for (let i = sim.fx.length - 1; i >= 0; i -= 1) {
            const b = sim.fx[i]!;
            b.t += dt / b.d;
            if (b.t >= 1) {
              sim.fx.splice(i, 1);
              continue;
            }
            if (b.t < 0) continue;
            if (b.kind === "ray") {
              const at = (qRaw: number): readonly [number, number] => {
                const q = clamp(qRaw, 0, 1);
                const s = q * q * (3 - 2 * q);
                return [mix(b.x0 ?? b.x, b.x1 ?? b.x, s * s), mix(b.y0 ?? b.y, b.y1 ?? b.y, s)];
              };
              const [rx, ry] = at(b.t);
              const [ru, rv] = at(b.t - 0.2);
              const grad = fxCtx.createLinearGradient(ru, rv, rx, ry);
              grad.addColorStop(0, sim.day ? "rgb(176 104 20 / 0%)" : "rgb(255 200 120 / 0%)");
              grad.addColorStop(1, `rgb(${sim.day ? "168 96 12" : "255 232 190"} / ${Math.sin(b.t * Math.PI) * 90}%)`);
              fxCtx.strokeStyle = grad;
              fxCtx.lineWidth = b.r ?? 1.4;
              fxCtx.beginPath();
              fxCtx.moveTo(ru, rv);
              fxCtx.lineTo(rx, ry);
              fxCtx.stroke();
            } else if (b.kind === "ring") {
              const p = 1 - (1 - b.t) ** 3;
              fxCtx.strokeStyle = `rgb(${sim.day ? "255 255 255" : "255 226 176"} / ${(1 - b.t) ** 2 * (sim.day ? 90 : 60)}%)`;
              fxCtx.lineWidth = 1 + 10 * (1 - b.t) ** 2;
              fxCtx.beginPath();
              fxCtx.ellipse(b.x, b.y, 40 + p * G.width * 0.46, 10 + p * G.width * 0.085, 0, 0, 7);
              fxCtx.stroke();
            } else if (b.kind === "ember") {
              b.vy = (b.vy ?? 0) + 260 * dt;
              b.vx = (b.vx ?? 0) * 0.985;
              const x0 = b.x;
              const y0 = b.y;
              b.x += b.vx * dt;
              b.y += b.vy * dt;
              fxCtx.strokeStyle = sim.day
                ? `rgb(${200 - 40 * b.t} ${96 + 24 * (1 - b.t)} 16 / ${(1 - b.t) * 95}%)`
                : `rgb(255 ${170 + 60 * (1 - b.t)} ${90 + 90 * (1 - b.t)} / ${(1 - b.t) * 90}%)`;
              fxCtx.lineWidth = b.r ?? 1.2;
              fxCtx.beginPath();
              fxCtx.moveTo(x0 - b.vx * 0.012, y0 - b.vy * 0.012);
              fxCtx.lineTo(b.x, b.y);
              fxCtx.stroke();
            }
          }
          fxCtx.globalCompositeOperation = "source-over";
        }
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      } else if (!stopped && !rafId) {
        sim.lastT = 0;
        rafId = requestAnimationFrame(frame);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    rafId = requestAnimationFrame(frame);

    return () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      for (const id of sim.timers) clearTimeout(id);
      sim.timers.clear();
      sim.wakers.clear();
      document.removeEventListener("visibilitychange", onVisibility);
      ro?.disconnect();
      offTheme();
      scene.dispose();
      heroStar.dispose();
      tideGl.dispose();
      audioRef.current.dispose();
    };
  }, [triggerShake]);

  // 길게 눌러 개시 조작
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerHandledRef = useRef(false);

  const setPress = useCallback((down: boolean) => {
    const sim = simRef.current;
    if (sim.launching || plan.ships.length === 0) return;
    if (!down && sim.holding && sim.held < 1) {
      setSailLabel(stageText(language, "sailNudge"));
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      hintTimerRef.current = setTimeout(() => setSailLabel(null), 1700);
    }
    sim.holding = down;
    if (down) {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      setSailLabel(stageText(language, "sailHolding"));
      setPose("command", "front");
    } else if (sim.held < 1) {
      setPose("stand", "front");
    }
  }, [language, plan.ships.length, setPose]);

  const handleSailPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    pointerHandledRef.current = true;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (!isReducedMotionPreferred()) setPress(true);
  };
  const handleSailKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (!e.repeat) {
      pointerHandledRef.current = true;
      if (isReducedMotionPreferred()) void startLaunch();
      else setPress(true);
    }
  };
  const handleSailClick = () => {
    if (isReducedMotionPreferred() || !pointerHandledRef.current) void startLaunch();
    pointerHandledRef.current = false;
  };

  const handleSkip = () => {
    const sim = simRef.current;
    sim.hurry = true;
    setWorldRevealed(true);
    sim.tide.level = sim.tide.to;
    sim.star.x = sim.star.tx;
    for (const wake of [...sim.wakers]) wake();
  };

  const handleWaveKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tabs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")];
    const at = tabs.findIndex((tab) => tab === e.target);
    const next = e.key === "ArrowRight" ? (at + 1) % tabs.length
      : e.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length
        : e.key === "Home" ? 0
          : e.key === "End" ? tabs.length - 1
            : -1;
    if (at < 0 || next < 0) return;
    e.preventDefault();
    tabs[next]!.focus();
    tabs[next]!.click();
  };

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    audioRef.current.setEnabled(next);
  };

  const selectedShip = selectedShipId ? plan.ships.find((s) => s.id === selectedShipId) ?? null : null;
  const selectedCrew = selectedShip ? (crewById.get(shipCrewId(selectedShip)) ?? fallbackCrew(shipCrewId(selectedShip))) : null;
  const maxWave = Math.max(1, ...plan.ships.map((s) => s.wave));
  const waveCount = layout.berths.size;

  // 배치에 쓴 가장 높은 명판을 기준으로, 마지막 줄 바로 아래부터 대화에 쓴다.
  // 좁은 화면에서는 인물(제독·사령관) 발아래부터 말풍선을 놓아 캐릭터 얼굴을 가리지 않는다.
  const measuredPlateH = plateText.height ?? 0;
  const baseTalkTop = Math.max(56, layout.split ? geom.qy + 36 : 0, ...Array.from(layout.spots.values(), (spot) =>
    spot.y + PLATE_DROP + measuredPlateH + 6,
  ));
  const talkTop = geom.narrow ? Math.max(baseTalkTop, geom.feet + 2) : baseTalkTop;
  const twoMates = resolvedMateBubbles.length > 1;
  const hasMates = resolvedMateBubbles.length > 0;
  const starBubbleLeft = Math.round(geom.homeX + 90 * geom.starK);
  const mateBubbleRight = twoMates ? 256 : 168;
  // 하단 독은 좌우 24px 안쪽 여백을 갖고 있어, 인물(제독·사령관) 실제 외곽선(170/270px) 밖 안전 구간을 그 기준에서 계산한다.
  const dockMineInsetL = Math.max(0, starBubbleLeft - 24);
  const dockMineInsetR = hasMates ? Math.max(0, (twoMates ? 272 : 172) - 24) : 0;

  const ringProgress = phase === "entering" ? 0 : computeStageMomentum(plan, talkCount);
  const ringWorking = Boolean(waiting || admiralSpeech?.streaming);
  const ringScanning = waiting?.kind === "consulting";
  const ringReady = plan.ships.length > 0 && phase === "talk";
  const ringUserTurn = !ringWorking && phase === "talk" && Boolean(plan.proposal?.options.length || plan.ships.length > 0);

  const waitingText = waiting
    ? (waiting.label ?? stageText(
        language,
        waiting.kind === "slow"
          ? "waitingSlow"
          : waiting.kind === "consulting"
            ? "waitingConsulting"
            : plan.ships.length > 0
              ? "waitingBriefing"
              : "waitingThinking",
      ))
    : null;

  const hasStarCard = Boolean(
    admiralSpeech?.text
    || waitingText
    || errorMessage
    || (crewList.length === 0 && plan.ships.length === 0),
  );
  const starHasLongBody = Boolean(
    admiralSpeech?.text
    || errorMessage
    || (crewList.length === 0 && plan.ships.length === 0),
  );

  // 넓은 화면에서는 가용 폭을 넉넉히 쓰고, 좌우 말풍선 사이에 여유가 있으면 사람 말풍선을 중앙에 놓아
  // 하단 독이 제독·사령관 말풍선 영역을 위로 밀어 줄이지 않게 한다.
  const innerBubbleSpan = Math.max(0, geom.width - starBubbleLeft - mateBubbleRight);
  let starBubbleWidth = 372;
  let mateBubbleWidth = 372;
  let mineInTalk: { readonly width: number; readonly centerX?: number; readonly right?: number } | null = null;
  let mineAboveStar = false;

  if (!geom.narrow) {
    const showMine = Boolean(lastUserText) && phase === "talk";
    if (showMine && hasStarCard && hasMates) {
      const starMax = starHasLongBody
        ? Math.min(440, Math.floor(innerBubbleSpan * 0.3))
        : Math.min(340, Math.floor(innerBubbleSpan * 0.28));
      const mateMax = Math.min(twoMates ? 500 : 520, Math.floor(innerBubbleSpan * 0.36));
      const centerSpan = innerBubbleSpan - starMax - mateMax - 40;
      if (centerSpan >= 340) {
        const mineW = Math.min(620, centerSpan);
        const minCenter = starBubbleLeft + starMax + 20 + mineW / 2;
        const maxCenter = geom.width - mateBubbleRight - mateMax - 20 - mineW / 2;
        starBubbleWidth = starMax;
        mateBubbleWidth = mateMax;
        mineInTalk = { width: mineW, centerX: Math.round(clamp(geom.width / 2, minCenter, maxCenter)) };
      }
    } else if (showMine && hasStarCard && !hasMates) {
      const totalSpan = Math.max(0, geom.width - starBubbleLeft - 24);
      const starMax = starHasLongBody ? Math.min(480, Math.floor(totalSpan * 0.45)) : Math.min(340, Math.floor(totalSpan * 0.4));
      const rightAvail = totalSpan - starMax - 24;
      if (rightAvail >= 360) {
        starBubbleWidth = starMax;
        mineInTalk = { width: Math.min(620, rightAvail), right: 24 };
      }
    }

    if (!mineInTalk) {
      if (hasStarCard && hasMates) {
        const gap = geom.width >= 1100 ? 40 : 24;
        const maxEach = twoMates ? 520 : 560;
        const each = Math.max(180, Math.min(maxEach, Math.floor((innerBubbleSpan - gap) / 2)));
        starBubbleWidth = each;
        mateBubbleWidth = each;
        if (showMine && !starHasLongBody && each >= 300) {
          // 표준 넓은 창(예: 1280×800, 말풍선 폭 300px 이상) 대기 중에는 제독 말풍선이 한 줄뿐이라
          // 그 위 빈 자리에 사람 말을 쌓아 오른쪽 사령관 말풍선이 하단 독에 눌리지 않게 한다.
          mineAboveStar = true;
        }
      } else if (hasStarCard) {
        starBubbleWidth = Math.max(220, Math.min(640, geom.width - starBubbleLeft - 24));
      } else if (hasMates) {
        mateBubbleWidth = Math.max(220, Math.min(640, geom.width - mateBubbleRight - 24));
      }
    }
  }

  // 각 말풍선의 가로 범위에 실제로 겹치는 함선·명패·부두 글자·제목만 피해 위로 펼칠 수 있는 추가 여유를 계산한다.
  const safeTopForBand = (x0: number, x1: number): number => {
    let top = 64;
    if (x0 < geom.width * 0.75 && x1 > geom.width * 0.25) {
      top = Math.max(top, 108);
    }
    if (titleBox.bottom > 108 && x0 < titleBox.right + 8 && x1 > titleBox.left - 8) {
      top = Math.max(top, titleBox.bottom + 8);
    }
    if (layout.split) {
      top = Math.max(top, geom.qy + 36);
    }
    const pad = 8;
    for (const spot of layout.spots.values()) {
      const plateL = spot.x - layout.plateWidth / 2 - pad;
      const plateR = spot.x + layout.plateWidth / 2 + pad;
      if (x0 < plateR && x1 > plateL) {
        top = Math.max(top, spot.y + PLATE_DROP + measuredPlateH + 8);
      }
      const hullL = spot.x - spot.w * 0.36 - pad;
      const hullR = spot.x + spot.w * 0.36 + pad;
      if (x0 < hullR && x1 > hullL) {
        top = Math.max(top, spot.y + 8);
      }
    }
    if (!layout.split) {
      for (const xs of layout.berths.values()) {
        const center = xs.reduce((a, b) => a + b, 0) / xs.length;
        if (x0 < center + 96 && x1 > center - 96) {
          top = Math.max(top, geom.qy + 22 + 8);
        }
      }
    }
    return Math.min(Math.max(64, Math.ceil(top)), talkTop);
  };

  const starHeadroom = geom.narrow ? 0 : Math.max(0, talkTop - safeTopForBand(starBubbleLeft, starBubbleLeft + starBubbleWidth));
  const mateHeadroom = geom.narrow ? 0 : Math.max(0, talkTop - safeTopForBand(geom.width - mateBubbleRight - mateBubbleWidth, geom.width - mateBubbleRight));
  const mineHeadroom = !geom.narrow && mineInTalk
    ? Math.max(
        0,
        talkTop - safeTopForBand(
          mineInTalk.centerX !== undefined ? mineInTalk.centerX - mineInTalk.width / 2 : geom.width - (mineInTalk.right ?? 24) - mineInTalk.width,
          mineInTalk.centerX !== undefined ? mineInTalk.centerX + mineInTalk.width / 2 : geom.width - (mineInTalk.right ?? 24),
        ),
      )
    : 0;

  // 좁은 폭(390px 등)에서는 제독·사령관 말풍선이 겹치지 않도록 한 장에 탭으로 묶어 모두 읽을 수 있게 한다.
  const narrowSpeakers = useMemo(() => {
    const list: { readonly key: string; readonly label: string; readonly tone?: IdentityTone }[] = [];
    if (hasStarCard) list.push({ key: "star", label: stageText(language, "admiralName") });
    resolvedMateBubbles.forEach((b, idx) => {
      if (!b.crewId) return;
      const crew = crewById.get(b.crewId) ?? fallbackCrew(b.crewId);
      list.push({ key: `mate-${idx}`, label: crew.name, tone: crew.tone });
    });
    return list;
  }, [crewById, hasStarCard, language, resolvedMateBubbles]);

  const activeNarrowKey = useMemo(() => {
    if (narrowSpeakerKey && narrowSpeakers.some((s) => s.key === narrowSpeakerKey)) {
      return narrowSpeakerKey;
    }
    if (resolvedMateBubbles.length > 0 && narrowSpeakers.some((s) => s.key === "mate-0")) {
      return "mate-0";
    }
    return narrowSpeakers[0]?.key ?? null;
  }, [narrowSpeakerKey, narrowSpeakers, resolvedMateBubbles.length]);

  // 진 표지가 말풍선 사이로 일부만 보이지 않도록, 겹친 표지만 통째로 숨긴다.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || phase !== "talk") return;
    const talk = root.querySelector(".admiral-stage-talk");
    const berths = [...root.querySelectorAll<HTMLElement>(".admiral-stage-berth")];
    const bubbles = [...root.querySelectorAll(".admiral-stage-say, .admiral-stage-narrow-tab, .admiral-stage-mine--in-talk span, .admiral-stage-mine--above-star span")];
    if (!talk || !berths.length || !bubbles.length) return;

    const sync = () => {
      const boxes = bubbles.map((el) => el.getBoundingClientRect());
      const covered = berths.map((el) => {
        const r = el.getBoundingClientRect();
        return boxes.some((b) => r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom);
      });
      berths.forEach((el, i) => { el.style.opacity = covered[i] ? "0" : ""; });
    };

    sync();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    for (const el of [talk, ...berths, ...bubbles]) observer?.observe(el);
    // 크기는 그대로인 채 위치만 바뀌는 진 표지 이동과 말풍선 등장도 반영한다.
    const onMove = (event: TransitionEvent) => {
      if (event.propertyName === "left" || event.target === worldRef.current) sync();
    };
    const tabs = talk.querySelector(".admiral-stage-narrow-tabs");
    tabs?.addEventListener("scroll", sync);
    talk.addEventListener("animationend", sync);
    root.addEventListener("transitionend", onMove);
    return () => {
      observer?.disconnect();
      tabs?.removeEventListener("scroll", sync);
      talk.removeEventListener("animationend", sync);
      root.removeEventListener("transitionend", onMove);
      berths.forEach((el) => { el.style.opacity = ""; });
    };
  }, [activeNarrowKey, hasStarCard, layout.berths, mineAboveStar, mineInTalk, phase, resolvedMateBubbles]);

  const fullTitle = plan.name ? `〈${plan.name}〉` : "";
  const planAimLine = plan.aim
    ? `${plan.aim}${plan.due && !plan.aim.includes(plan.due) ? `, ${plan.due}` : ""}`
    : "";
  const minShipPlateTop = useMemo(() => {
    let minTop = Number.POSITIVE_INFINITY;
    for (const spot of layout.spots.values()) {
      const top = spot.y + PLATE_DROP;
      if (top < minTop) minTop = top;
    }
    return Number.isFinite(minTop) ? Math.floor(minTop) : null;
  }, [layout.spots]);

  // 정한 줄 수와 배 이름판 위 공간에 들어가는 가장 큰 크기를 고른다(기본 -> 중간 -> 축소+줄임).
  useLayoutEffect(() => {
    const helm = helmRef.current;
    const title = titleRef.current;
    const heading = titleHeadingRef.current;
    const root = rootRef.current;
    if (!helm || !title || !heading || !root) return;

    let lastWidth = -1;
    let lastHeight = -1;
    const measure = (force = false) => {
      const width = Math.round(helm.getBoundingClientRect().width);
      const height = Math.round(root.getBoundingClientRect().height);
      if (!force && width === lastWidth && height === lastHeight) return;
      lastWidth = width;
      lastHeight = height;

      const headingTarget = heading.querySelector<HTMLElement>(".admiral-stage-title-btn") ?? heading;
      const maxLines = parseInt(getComputedStyle(title).getPropertyValue("--admiral-stage-title-lines"), 10) || 3;
      const isNarrowStage = width < 760;
      const rootRect = root.getBoundingClientRect();
      const shipCeiling = minShipPlateTop !== null ? minShipPlateTop - 16 : Math.round(height * 0.28);

      const fits = (allowedLines: number) => {
        const lh = parseFloat(getComputedStyle(heading).lineHeight) || 32;
        const h = heading.getBoundingClientRect().height;
        const bottom = title.getBoundingClientRect().bottom - rootRect.top;
        const noHorizOverflow = headingTarget.scrollWidth <= headingTarget.clientWidth + 2;
        return h <= lh * (allowedLines + 0.45) && bottom <= shipCeiling && noHorizOverflow;
      };

      title.removeAttribute("data-title-fit");
      const tier0MaxLines = isNarrowStage ? Math.min(2, maxLines) : maxLines;
      if (fullTitle && !fits(tier0MaxLines)) {
        title.setAttribute("data-title-fit", "mid");
        if (!fits(maxLines)) {
          title.setAttribute("data-title-fit", "compact");
        }
      }

      const aim = titleAimRef.current;
      const aimTarget = aim?.querySelector<HTMLElement>(".admiral-stage-title-btn") ?? aim;
      const headingClamped = headingTarget.scrollHeight > headingTarget.clientHeight + 2;
      const aimClamped = aimTarget ? aimTarget.scrollHeight > aimTarget.clientHeight + 2 : false;
      const nextTruncated = Boolean(fullTitle || planAimLine) && (headingClamped || aimClamped);
      setTitleTruncated((prev) => (prev === nextTruncated ? prev : nextTruncated));
      if (!nextTruncated) setTitlePopoverOpen(false);

      const titleRect = title.getBoundingClientRect();
      const nextBox = {
        left: Math.floor(titleRect.left - rootRect.left),
        right: Math.ceil(titleRect.right - rootRect.left),
        bottom: Math.ceil(titleRect.bottom - rootRect.top),
      };
      setTitleBox((prev) => (
        Math.abs(prev.left - nextBox.left) < 2
        && Math.abs(prev.right - nextBox.right) < 2
        && Math.abs(prev.bottom - nextBox.bottom) < 2
          ? prev
          : nextBox
      ));
    };

    measure(true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure(false));
    observer?.observe(helm);
    let active = true;
    document.fonts?.ready.then(() => {
      if (active) measure(true);
    });
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [fullTitle, planAimLine, phase, titleTruncated, minShipPlateTop]);

  const isLongHeadline = Boolean(headline && (headline.big.length > 8 || headline.sub.length > 14));

  return (
    <section
      ref={rootRef}
      className={`admiral-stage-root${noGl ? " is-no-gl" : ""}${glPending ? " is-gl-pending" : ""}${layout.compact ? " is-compact-fleet" : ""}${layout.split ? " is-split-fleet" : ""}${worldRevealed ? " is-revealed" : ""}`}
      data-phase={phase}
      style={{ "--admiral-stage-talk-top": `${talkTop}px` } as CSSProperties}
      data-testid="admiral-stage"
      aria-label={stageText(language, "stageAria")}
      onMouseDown={(e) => {
        // 입장 중에는 입력칸이 눌리지 않아 뒤의 무대가 눌린다. 그때 커서가 입력칸에서 빠지면 이어서 친 글이 사라진다.
        // '건너뛰기'는 누르면 사라지므로, 커서를 가져가면 돌려줄 곳이 없다.
        if (phase !== "entering") return;
        const control = (e.target as Element).closest("button, a, input, textarea, select, [contenteditable], [tabindex]");
        if (!control || control.matches(".admiral-stage-skip")) e.preventDefault();
      }}
    >
      <div
        ref={worldRef}
        className={`admiral-stage-world${worldZoomed ? " is-zoomed" : ""}${worldRevealed ? "" : " is-veiled"}`}
        style={{ "--admiral-stage-pw": `${layout.plateWidth}px` } as CSSProperties}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest(".admiral-stage-ship")) setSelectedShipId(null);
        }}
      >
        <canvas ref={sceneCanvasRef} className="admiral-stage-scene" aria-hidden="true" />

        {plan.ships.map((ship) => {
          const cid = shipCrewId(ship);
          const crew = crewById.get(cid) ?? fallbackCrew(cid);
          const spot = layout.spots.get(ship.id);
          if (!spot) return null;
          const isFocus = selectedShipId === ship.id;
          const isHeard = Boolean(heardShipIds?.has(ship.id));
          const isDim = previewDiff.dimmed.has(ship.id);
          const isAshore = ashoreCrewIds.has(cid) && plan.ships.find((x) => shipCrewId(x) === cid) === ship;
          const aria = stageText(language, ship.fallback ? "shipAriaFallback" : "shipAria", {
            goal: ship.goal,
            name: crew.name,
            wave: ship.wave,
          });
          return (
            <button
              key={ship.id}
              ref={(el) => {
                // 초점이 있던 배가 다른 진으로 옮겨져 사라지면, 사라지기 직전에 그 사실을 남긴다.
                const focused = document.activeElement;
                if (el) {
                  shipDomMapRef.current.set(ship.id, el);
                  if (focused === el) refocusShipRef.current = false;
                } else {
                  if (focused && focused === shipDomMapRef.current.get(ship.id)) refocusShipRef.current = true;
                  shipDomMapRef.current.delete(ship.id);
                }
              }}
              type="button"
              className={`admiral-stage-ship is-awake${isFocus ? " is-focus" : ""}${isHeard ? " is-heard" : ""}${isDim ? " is-dim" : ""}`}
              data-ship-id={ship.id}
              style={{
                left: `${spot.x - layout.plateWidth / 2}px`,
                top: `${spot.y + PLATE_DROP}px`,
                "--admiral-stage-hue": toneToCssVar(crew.tone),
              } as CSSProperties}
              aria-label={aria}
              onClick={(e) => {
                e.stopPropagation();
                setJournalOpen(false);
                setSelectedShipId((prev) => (prev === ship.id ? null : ship.id));
              }}
              onPointerEnter={() => {
                const rec = simRef.current.ships.get(ship.id);
                if (rec) rec.over = 1;
              }}
              onPointerLeave={() => {
                const rec = simRef.current.ships.get(ship.id);
                if (rec) rec.over = 0;
              }}
            >
              <span className="admiral-stage-ship-hit" aria-hidden="true" />
              <span className="admiral-stage-ship-plate">
                <span className="admiral-stage-ship-port" aria-hidden="true">
                  {!isAshore ? (
                    <MongleAvatar
                      base={crew.base}
                      tone={crew.tone}
                      hat={crew.hat ?? null}
                      role="commodore"
                      state="idle"
                      size={layout.compact ? 26 : 44}
                      label={crew.name}
                      decorative
                      hideBadge={crew.kind === "taskforce"}
                      placement="live"
                      className="admiral-stage-ship-port-avatar"
                    />
                  ) : null}
                </span>
                <span className="admiral-stage-ship-words">
                  <strong>{ship.goal}</strong>
                  <span>{stageText(language, "shipSub", { name: crew.name, count: ship.items.length })}</span>
                </span>
                {ship.fallback ? <BuoyMark /> : null}
              </span>
            </button>
          );
        })}

        <div className="admiral-stage-ghosts" aria-hidden="true">
          {previewDiff.tags.map((tag) => (
            <p
              key={tag.key}
              className="admiral-stage-ghost-tag"
              style={{ left: `${tag.x}px`, top: `${tag.y}px` }}
            >
              {tag.text}
            </p>
          ))}
        </div>

        {/* 부두 위 상륙 사령관 아바타 (공용 MongleAvatar) */}
        {resolvedMateBubbles.map((b, slotIdx) => {
          if (!b.crewId) return null;
          const crew = crewById.get(b.crewId) ?? fallbackCrew(b.crewId);
          const x = geom.narrow ? geom.width - 42 - slotIdx * 62 : slotIdx ? geom.width - 216 : geom.width - 92;
          const y = geom.narrow ? geom.feet - slotIdx * 4 : slotIdx ? geom.feet - 8 : geom.feet;
          const scale = geom.narrow ? (slotIdx ? 0.68 : 0.74) : slotIdx ? 1.12 : 1.62;
          const mState: MongleState = b.streaming ? "running" : "idle";
          const mAct: MongleActivity | null = b.streaming ? "think" : null;
          return (
            <div
              key={`mate-${crew.id}-${slotIdx}`}
              className="admiral-stage-mate"
              style={{
                transform: `translate3d(${x - 48}px,${y - 88}px,0) scale(${scale})`,
                zIndex: 52 - slotIdx,
              }}
              aria-hidden="true"
            >
              <MongleAvatar
                base={crew.base}
                tone={crew.tone}
                hat={crew.hat ?? null}
                role="commodore"
                state={mState}
                activity={mAct}
                size={96}
                label={crew.name}
                decorative
                hideBadge={crew.kind === "taskforce"}
                placement="live"
              />
            </div>
          );
        })}

        <div
          className="admiral-stage-quay"
          style={{ "--admiral-stage-qy": `${geom.qy}px` } as CSSProperties}
          aria-hidden="true"
        >
          {layout.split ? null : [...layout.berths.entries()].map(([wave, xs]) => {
            const center = xs.reduce((a, b) => a + b, 0) / xs.length;
            const desc = waveCount <= 1
              ? stageText(language, "waveAll")
              : wave === 1
                ? stageText(language, "waveFirst")
                : stageText(language, "waveAfter", { prev: wave - 1 });
            return (
              <p key={wave} className="admiral-stage-berth" style={{ left: `${center}px` }}>
                <strong>{stageText(language, "waveNum", { n: wave })}</strong>
                <span>{desc}</span>
              </p>
            );
          })}
          {LAMP_POSITIONS.map((frac, idx) => (
            <div
              key={frac}
              className={`admiral-stage-post${idx < lampsLit ? " is-on" : ""}`}
              style={{ left: `${frac * 100}%` }}
            >
              <span className="admiral-stage-post-bulb" />
            </div>
          ))}
        </div>

        {layout.split ? (
          <div ref={waveRowRef} className="admiral-stage-waves" style={{ top: `${geom.qy}px` }}>
            <div role="tablist" aria-label={stageText(language, "wavesAria")} onKeyDown={handleWaveKeyDown}>
              {layout.split.waves.map(({ wave, ships }, i) => {
                const active = wave === layout.split!.wave;
                return (
                  <button
                    key={wave}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    className="admiral-stage-wave-tab"
                    style={{ order: i }}
                    onClick={() => chooseFleetView({ shipId: ships[0]!.id, wave })}
                  >
                    <strong>{stageText(language, "waveNum", { n: wave })}</strong>
                    {" "}
                    <span>{stageText(language, ships.length === 1 ? "waveShip" : "waveShips", { count: ships.length })}</span>
                  </button>
                );
              })}
            </div>
            {layout.split.nextShipId ? (
              <button
                type="button"
                className="admiral-stage-wave-tab"
                style={{ order: layout.split.waves.findIndex(({ wave }) => wave === layout.split!.wave) }}
                aria-label={stageText(language, "waveRestAria", { count: layout.split.rest })}
                onClick={() => chooseFleetView({ shipId: layout.split!.nextShipId!, wave: layout.split!.wave })}
              >
                {stageText(language, "waveRest", { count: layout.split.rest })}
              </button>
            ) : null}
          </div>
        ) : null}

        <canvas ref={starCanvasRef} className="admiral-stage-star" aria-hidden="true" />
      </div>

      {/* 상단 조타 줄 */}
      <header ref={helmRef} className="admiral-stage-helm">
        <button
          type="button"
          className="admiral-stage-helm-btn admiral-stage-leave"
          aria-label={stageText(language, "leave")}
          onClick={onLeave}
          data-testid="admiral-stage-leave"
        >
          <IconBack />
          <span>{stageText(language, "leave")}</span>
        </button>

        <div ref={titleRef} className="admiral-stage-title">
          <h1 ref={titleHeadingRef}>
            {titleTruncated && fullTitle ? (
              <button
                ref={titleTriggerRef}
                type="button"
                className="admiral-stage-title-btn"
                aria-expanded={titlePopoverOpen}
                aria-controls={titlePopoverOpen ? titlePopoverId : undefined}
                aria-label={stageText(language, "titleExpandAria", { title: fullTitle })}
                onClick={() => {
                  setSelectedShipId(null);
                  setJournalOpen(false);
                  setTitlePopoverOpen((open) => !open);
                }}
              >
                {fullTitle}
              </button>
            ) : fullTitle}
          </h1>
          {planAimLine ? (
            <p ref={titleAimRef}>
              {titleTruncated && !fullTitle ? (
                <button
                  ref={titleTriggerRef}
                  type="button"
                  className="admiral-stage-title-btn admiral-stage-title-btn--aim"
                  aria-expanded={titlePopoverOpen}
                  aria-controls={titlePopoverOpen ? titlePopoverId : undefined}
                  aria-label={stageText(language, "titleExpandAria", { title: planAimLine })}
                  onClick={() => {
                    setSelectedShipId(null);
                    setJournalOpen(false);
                    setTitlePopoverOpen((open) => !open);
                  }}
                >
                  {planAimLine}
                </button>
              ) : planAimLine}
            </p>
          ) : null}
        </div>

        <div className="admiral-stage-helm-tools">
          <button
            type="button"
            className="admiral-stage-helm-btn admiral-stage-sound"
            aria-label={stageText(language, "sound")}
            aria-pressed={soundOn}
            onClick={toggleSound}
          >
            <IconSound on={soundOn} />
            <span>{stageText(language, "sound")}</span>
          </button>
          <button
            type="button"
            className="admiral-stage-helm-btn"
            aria-label={stageText(language, "journal")}
            aria-expanded={journalOpen}
            onClick={() => {
              setSelectedShipId(null);
              setTitlePopoverOpen(false);
              setJournalOpen((open) => !open);
            }}
            data-testid="admiral-stage-journal-btn"
          >
            <IconBook />
            <span>{stageText(language, "journal")}</span>
            <b>{plan.moves.length}</b>
          </button>
          {onClosePlan ? (
            <button
              ref={cancelBtnRef}
              type="button"
              className="admiral-stage-helm-btn"
              aria-label={stageText(language, "cancelPlan")}
              aria-expanded={cancelOpen}
              onClick={() => {
                setSelectedShipId(null);
                setTitlePopoverOpen(false);
                setJournalOpen(false);
                setCancelOpen((open) => !open);
              }}
              data-testid="admiral-stage-cancel-plan"
            >
              <IconDiscard />
              <span>{stageText(language, "cancelPlan")}</span>
            </button>
          ) : null}
        </div>

        {titlePopoverOpen && (fullTitle || planAimLine) ? (
          <div
            id={titlePopoverId}
            ref={titlePopoverRef}
            className="admiral-stage-title-popover"
            role="region"
            aria-label={stageText(language, "titlePopoverAria")}
          >
            {fullTitle ? <p className="admiral-stage-title-popover-heading">{fullTitle}</p> : null}
            {planAimLine ? <p className="admiral-stage-title-popover-aim">{planAimLine}</p> : null}
          </div>
        ) : null}
      </header>

      {/* 말풍선 (제독·기다림·사령관 의견) — 제독이 입장 행진을 마치고 자리에 선 뒤(talk)에만 띄운다 */}
      {phase === "talk" ? (
      <div
        className={`admiral-stage-talk${geom.narrow ? " is-narrow" : ""}`}
        aria-live="polite"
      >
        {geom.narrow ? (
          narrowSpeakers.length > 0 ? (
            <div className="admiral-stage-narrow-tray">
              {narrowSpeakers.length > 1 ? (
                <div className="admiral-stage-narrow-tabs" role="tablist" aria-label={stageText(language, "stageAria")}>
                  {narrowSpeakers.map((sp) => (
                    <button
                      key={sp.key}
                      type="button"
                      role="tab"
                      aria-selected={activeNarrowKey === sp.key}
                      className={`admiral-stage-narrow-tab${activeNarrowKey === sp.key ? " is-active" : ""}`}
                      style={sp.tone ? ({ "--admiral-stage-who": toneToCssVar(sp.tone) } as CSSProperties) : undefined}
                      onClick={() => setNarrowSpeakerKey(sp.key)}
                    >
                      {sp.label}
                    </button>
                  ))}
                </div>
              ) : null}
              {/* 화자를 바꾸면 앞 화자의 스크롤 위치를 이어받지 않고 처음부터 보인다. */}
              {activeNarrowKey === "star" ? (
                <article key={activeNarrowKey} className="admiral-stage-say admiral-stage-say--narrow">
                  <h2>{stageText(language, "admiralName")}</h2>
                  <div className="admiral-stage-say-body">
                    {errorMessage ? (
                      <p role="alert">{errorMessage}</p>
                    ) : crewList.length === 0 && plan.ships.length === 0 ? (
                      <>
                        <p>{stageText(language, "noCommodores")}</p>
                        {onCreateCommodore ? (
                          <div className="admiral-stage-acts">
                            <button type="button" className="admiral-stage-act-btn" onClick={onCreateCommodore}>
                              {stageText(language, "openCommodoreCreate")}
                            </button>
                          </div>
                        ) : null}
                      </>
                    ) : admiralSpeech?.text ? (
                      <>
                        <p>{admiralSpeech.text}</p>
                        {admiralSpeech.small ? <small>{admiralSpeech.small}</small> : null}
                        {waitingText ? (
                          <small>
                            <span className="admiral-stage-waiting-beacon" aria-hidden="true" />
                            {waitingText}
                          </small>
                        ) : null}
                      </>
                    ) : waitingText ? (
                      <>
                        <p>
                          <span className="admiral-stage-waiting-beacon" aria-hidden="true" />
                          {waitingText}
                        </p>
                        {waiting?.detail ? <small>{waiting.detail}</small> : null}
                      </>
                    ) : null}
                  </div>
                </article>
              ) : (() => {
                const idx = Number(activeNarrowKey?.replace("mate-", "") ?? 0);
                const b = resolvedMateBubbles[idx];
                const crew = b?.crewId ? (crewById.get(b.crewId) ?? fallbackCrew(b.crewId)) : null;
                if (!b || !crew) return null;
                return (
                  <article
                    key={activeNarrowKey}
                    className="admiral-stage-say admiral-stage-say--narrow"
                    style={{ "--admiral-stage-who": toneToCssVar(crew.tone) } as CSSProperties}
                  >
                    <h2>{crew.name}</h2>
                    <div className="admiral-stage-say-body">
                      {b.lines && b.lines.length > 0 ? (
                        <dl className="admiral-stage-consult-list">
                          {b.lines.map((row) => (
                            <div key={row.label} className="admiral-stage-consult-row">
                              <dt>{row.label}</dt>
                              <dd>{row.value}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p>{b.text}</p>
                      )}
                    </div>
                  </article>
                );
              })()}
            </div>
          ) : null
        ) : (
        <>
        {hasStarCard ? (() => {
          const starBubble = (
            <article
              className="admiral-stage-say admiral-stage-say--star"
              style={mineAboveStar ? undefined : ({
                "--admiral-stage-bw": `${starBubbleWidth}px`,
                "--admiral-stage-headroom": `${starHeadroom}px`,
                left: `${starBubbleLeft}px`,
              } as CSSProperties)}
            >
              <h2>{stageText(language, "admiralName")}</h2>
              <div className="admiral-stage-say-body">
              {errorMessage ? (
                <p role="alert">{errorMessage}</p>
              ) : crewList.length === 0 && plan.ships.length === 0 ? (
                <>
                  <p>{stageText(language, "noCommodores")}</p>
                  {onCreateCommodore ? (
                    <div className="admiral-stage-acts">
                      <button type="button" className="admiral-stage-act-btn" onClick={onCreateCommodore}>
                        {stageText(language, "openCommodoreCreate")}
                      </button>
                    </div>
                  ) : null}
                </>
              ) : admiralSpeech?.text ? (
                <>
                  <p>{admiralSpeech.text}</p>
                  {admiralSpeech.small ? <small>{admiralSpeech.small}</small> : null}
                  {waitingText ? (
                    <small>
                      <span className="admiral-stage-waiting-beacon" aria-hidden="true" />
                      {waitingText}
                    </small>
                  ) : null}
                </>
              ) : waitingText ? (
                <>
                  <p>
                    <span className="admiral-stage-waiting-beacon" aria-hidden="true" />
                    {waitingText}
                  </p>
                  {waiting?.detail ? <small>{waiting.detail}</small> : null}
                </>
              ) : null}
              </div>
            </article>
          );
          if (!mineAboveStar || !lastUserText) return starBubble;
          return (
            <div
              className="admiral-stage-star-stack"
              style={{
                "--admiral-stage-bw": `${starBubbleWidth}px`,
                "--admiral-stage-headroom": `${starHeadroom}px`,
                left: `${starBubbleLeft}px`,
              } as CSSProperties}
            >
              {starBubble}
              <p className="admiral-stage-mine admiral-stage-mine--above-star">
                <span>{lastUserText}</span>
              </p>
            </div>
          );
        })() : null}

        {lastUserText && mineInTalk ? (
          <p
            className={`admiral-stage-mine admiral-stage-mine--in-talk${mineInTalk.centerX !== undefined ? " is-centered" : ""}`}
            style={{
              "--admiral-stage-mine-w": `${mineInTalk.width}px`,
              "--admiral-stage-headroom": `${mineHeadroom}px`,
              left: mineInTalk.centerX !== undefined ? `${mineInTalk.centerX}px` : undefined,
              right: mineInTalk.centerX === undefined ? `${mineInTalk.right ?? 24}px` : undefined,
            } as CSSProperties}
          >
            <span>{lastUserText}</span>
          </p>
        ) : null}

        {resolvedMateBubbles.length > 0 ? (
          <div
            className={`admiral-stage-mate-stack${twoMates ? " is-two" : ""}`}
            style={{
              "--admiral-stage-bw": `${mateBubbleWidth}px`,
              "--admiral-stage-headroom": `${mateHeadroom}px`,
              right: `${mateBubbleRight}px`,
            } as CSSProperties}
          >
            {resolvedMateBubbles.map((b, idx) => {
              const crew = b.crewId ? (crewById.get(b.crewId) ?? fallbackCrew(b.crewId)) : null;
              if (!crew) return null;
              return (
                <article
                  key={`bubble-${crew.id}-${idx}`}
                  className={`admiral-stage-say admiral-stage-say--stacked ${idx === 0 ? "admiral-stage-say--mate" : "admiral-stage-say--rival"}`}
                  style={{ "--admiral-stage-who": toneToCssVar(crew.tone) } as CSSProperties}
                >
                  <h2>{crew.name}</h2>
                  <div className="admiral-stage-say-body">
                  {b.lines && b.lines.length > 0 ? (
                    <dl className="admiral-stage-consult-list">
                      {b.lines.map((row) => (
                        <div key={row.label} className="admiral-stage-consult-row">
                          <dt>{row.label}</dt>
                          <dd>{row.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p>{b.text}</p>
                  )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
        </>
        )}
      </div>
      ) : null}

      {/* 배 상세 카드 */}
      {selectedShip && selectedCrew ? (
        <aside
          ref={shipCardRef}
          tabIndex={-1}
          className="admiral-stage-sheet admiral-stage-card"
          aria-label={selectedShip.goal}
          style={{
            left: `${clamp((layout.spots.get(selectedShip.id)?.x ?? geom.width / 2) + ((layout.spots.get(selectedShip.id)?.x ?? 0) > geom.width / 2 ? -466 : 130), 12, Math.max(12, geom.width - 348))}px`,
          }}
        >
          <div className="admiral-stage-card-head">
            <MongleAvatar
              base={selectedCrew.base}
              tone={selectedCrew.tone}
              hat={selectedCrew.hat ?? null}
              role="commodore"
              state="idle"
              size={74}
              label={selectedCrew.name}
              decorative
              hideBadge={selectedCrew.kind === "taskforce"}
              placement="live"
            />
            <div>
              <h3>{selectedShip.goal}</h3>
              <p>{stageText(language, "cardSub", { name: selectedCrew.name, wave: selectedShip.wave })}</p>
            </div>
            <button
              type="button"
              className="admiral-stage-close"
              aria-label={stageText(language, "closeAria")}
              onClick={() => closeShipCardAndRestoreFocus(selectedShip.id)}
            >
              <IconClose />
            </button>
          </div>

          <h4>{stageText(language, "cardWhy", { name: selectedCrew.name })}</h4>
          <ul>
            {selectedShip.why.split(/\n+/).filter(Boolean).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>

          {selectedShip.items.length > 0 ? (
            <>
              <h4>{stageText(language, "cardItems")}</h4>
              <ul>
                {selectedShip.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}

          {selectedShip.personWords ? (
            <>
              <h4>{delegationFieldTitle("personWords", language)}</h4>
              <p>{selectedShip.personWords}</p>
            </>
          ) : null}

          {selectedShip.constraints ? (
            <>
              <h4>{delegationFieldTitle("constraints", language)}</h4>
              <p>{selectedShip.constraints}</p>
            </>
          ) : null}

          {selectedShip.fallback ? (
            <>
              <h4>{stageText(language, "cardFallback")}</h4>
              <p>{selectedShip.fallback}</p>
            </>
          ) : null}

          {crewList.filter((c) => c.id !== selectedCrew.id).length > 0 && onEdit ? (
            <>
              <h4>{stageText(language, "cardSwap")}</h4>
              <div className="admiral-stage-swap">
                {crewList.filter((c) => c.id !== selectedCrew.id).map((candidate) => (
                  <button
                    key={candidate.id}
                    type="button"
                    className="admiral-stage-swap-btn"
                    onClick={() => {
                      onEdit({
                        op: "assign",
                        shipId: selectedShip.id,
                        ...(candidate.kind === "taskforce"
                          ? { taskforceId: candidate.id }
                          : { commodoreId: candidate.id }),
                      });
                      setSelectedShipId(null);
                    }}
                  >
                    <MongleAvatar
                      base={candidate.base}
                      tone={candidate.tone}
                      hat={candidate.hat ?? null}
                      role="commodore"
                      state="idle"
                      size={40}
                      label={candidate.name}
                      decorative
                      hideBadge={candidate.kind === "taskforce"}
                      placement="live"
                    />
                    <span>{candidate.name}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {onEdit ? (
            <div className="admiral-stage-acts">
              <button
                type="button"
                className="admiral-stage-act-btn"
                disabled={selectedShip.wave <= 1}
                onClick={() => {
                  onEdit({ op: "wave", shipId: selectedShip.id, wave: selectedShip.wave - 1 });
                  setSelectedShipId(null);
                }}
              >
                {stageText(language, "cardEarlier")}
              </button>
              <button
                type="button"
                className="admiral-stage-act-btn"
                disabled={selectedShip.wave >= maxWave && plan.ships.filter((x) => x.wave === selectedShip.wave).length <= 1}
                onClick={() => {
                  onEdit({ op: "wave", shipId: selectedShip.id, wave: selectedShip.wave + 1 });
                  setSelectedShipId(null);
                }}
              >
                {stageText(language, "cardLater")}
              </button>
              <button
                type="button"
                className="admiral-stage-act-btn"
                onClick={() => {
                  onEdit({ op: "hold", shipId: selectedShip.id });
                  setSelectedShipId(null);
                }}
              >
                {stageText(language, "cardHold")}
              </button>
              <button
                type="button"
                className="admiral-stage-act-btn"
                disabled={plan.ships.length < 2}
                onClick={() => {
                  onEdit({ op: "drop", shipId: selectedShip.id });
                  setSelectedShipId(null);
                }}
              >
                {stageText(language, "cardDrop")}
              </button>
            </div>
          ) : null}
        </aside>
      ) : null}

      {/* 입안 취소 확인 */}
      {cancelOpen && onClosePlan ? (
        <aside className="admiral-stage-sheet admiral-stage-cancel" role="alertdialog" aria-label={stageText(language, "cancelPlan")} aria-describedby={cancelPromptId}>
          <div id={cancelPromptId}>
            <strong>{stageText(language, "cancelPlanPrompt")}</strong>
            <p>{stageText(language, "cancelPlanNote")}</p>
          </div>
          <div className="admiral-stage-cancel-acts">
            <button ref={cancelKeepRef} type="button" className="admiral-stage-cancel-keep" onClick={keepPlanning}>
              {stageText(language, "cancelPlanKeep")}
            </button>
            <button
              type="button"
              className="admiral-stage-cancel-confirm"
              data-testid="admiral-stage-cancel-plan-confirm"
              onClick={() => {
                setCancelOpen(false);
                onClosePlan();
              }}
            >
              {stageText(language, "cancelPlan")}
            </button>
          </div>
        </aside>
      ) : null}

      {/* 입안 일지 */}
      {journalOpen ? (
        <aside className="admiral-stage-sheet admiral-stage-journal" aria-label={stageText(language, "journalTitle")}>
          <div className="admiral-stage-journal-head">
            <h2>{stageText(language, "journalTitle")}</h2>
            <button
              type="button"
              className="admiral-stage-close"
              aria-label={stageText(language, "closeAria")}
              onClick={() => setJournalOpen(false)}
            >
              <IconClose />
            </button>
          </div>

          {plan.aside.length > 0 ? (
            <>
              <h3>{stageText(language, "journalAsideHeading")}</h3>
              <ol>
                {plan.aside.map((ship) => {
                  const crew = crewById.get(shipCrewId(ship)) ?? fallbackCrew(shipCrewId(ship));
                  return (
                    <li key={ship.id}>
                      <strong>{ship.goal}</strong>
                      <p>{crew.name}</p>
                      {onEdit ? (
                        <button
                          type="button"
                          className="admiral-stage-journal-undo"
                          onClick={() => onEdit({ op: "recall", shipId: ship.id })}
                        >
                          {stageText(language, "journalRecall")}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </>
          ) : null}

          {plan.moves.length > 0 ? (
            <ol>
              {[...plan.moves].reverse().map((move) => (
                <li key={move.id}>
                  <strong>{move.text}</strong>
                  <p>{stageText(language, move.by === "person" ? "journalByPerson" : "journalByAdmiral")}</p>
                  {onUndo ? (
                    <button
                      type="button"
                      className="admiral-stage-journal-undo"
                      onClick={() => onUndo(move.id)}
                    >
                      {stageText(language, "journalUndo")}
                    </button>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <p>{stageText(language, "journalEmpty")}</p>
          )}
        </aside>
      ) : null}

      {/* 표제 오버레이 */}
      {headline ? (
        <div className={`admiral-stage-headline${headline.hits ? " is-hits" : ""}${isLongHeadline ? " is-long-headline" : ""}`} aria-hidden="true">
          {headline.big ? (
            <div className="admiral-stage-headline-big">
              {headline.big.split(" ").map((word, idx) => <span key={idx}>{word}</span>)}
            </div>
          ) : null}
          {headline.sub ? <div className="admiral-stage-headline-sub">{headline.sub}</div> : null}
        </div>
      ) : null}

      {/* 출항 사령관 응답 컷인 */}
      {cutIns.length > 0 ? (
        <div className={`admiral-stage-cut${geom.narrow ? " is-narrow" : ""}${cutInsLeaving ? " is-leaving" : ""}`} aria-hidden="true">
          {cutIns.map((strip, idx) => {
            const stripPx = (geom.height * strip.heightPct) / 100;
            const avatarSize = Math.round(
              Math.min(
                stripPx * (geom.narrow ? 0.78 : cutIns.length >= 4 ? 1.02 : 1.25),
                300,
                geom.width * (geom.narrow ? 0.28 : 1),
              ),
            );
            const at = geom.narrow ? "3%" : "15%";
            const hullWidth = Math.round(Math.max(geom.width * 0.72, stripPx * 3));
            return (
              <div
                key={strip.crew.id}
                className={`admiral-stage-strip${strip.side === "right" ? " is-right" : ""}`}
                style={{
                  "--admiral-stage-hue": toneToCssVar(strip.crew.tone),
                  top: `${strip.topPct}%`,
                  height: `${strip.heightPct}%`,
                  clipPath: strip.clipPath,
                  zIndex: idx,
                } as CSSProperties}
              >
                <CutInHull layer={strip.layer} tone={strip.crew.tone} width={hullWidth} />
                <div
                  className="admiral-stage-strip-avatar"
                  style={{
                    ...(strip.side === "left" ? { left: at } : { right: at }),
                    "--admiral-stage-cutin-size": `${avatarSize}px`,
                  } as unknown as CSSProperties}
                >
                  <MongleAvatar
                    base={strip.crew.base}
                    tone={strip.crew.tone}
                    hat={strip.crew.hat ?? null}
                    role="commodore"
                    state="idle"
                    size={avatarSize}
                    label={strip.crew.name}
                    decorative
                    hideBadge={strip.crew.kind === "taskforce"}
                    placement="live"
                  />
                </div>
                <div
                  className="admiral-stage-strip-text"
                  style={strip.side === "left"
                    ? { left: `calc(${at} + ${avatarSize + (geom.narrow ? 6 : 18)}px)` }
                    : { right: `calc(${at} + ${avatarSize + (geom.narrow ? 6 : 18)}px)` }}
                >
                  <b>{stageText(language, "cutinReply", { name: strip.crew.name })}</b>
                  <span>{strip.goal}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {phase !== "talk" ? (
        <button type="button" className="admiral-stage-skip" onClick={handleSkip}>
          {stageText(language, "skip")}
        </button>
      ) : null}

      <canvas ref={tideCanvasRef} className="admiral-stage-tide" aria-hidden="true" />
      <canvas ref={fxCanvasRef} className="admiral-stage-fx" aria-hidden="true" />

      {/* 하단 독: 방금 한 말 + 빠른 답 + 입력창 슬롯 + 개시 단추 */}
      <div className="admiral-stage-dock">
        {lastUserText && !mineInTalk && !mineAboveStar ? (
          <p
            className={`admiral-stage-mine${hasMates ? " is-centered" : ""}${!geom.narrow ? " admiral-stage-mine--between-crew" : ""}`}
            style={!geom.narrow ? ({
              "--admiral-stage-mine-inset-l": `${dockMineInsetL}px`,
              "--admiral-stage-mine-inset-r": `${dockMineInsetR}px`,
            } as CSSProperties) : undefined}
          >
            <span>{lastUserText}</span>
          </p>
        ) : null}
        <div ref={composerBoxRef} className="admiral-stage-composer">
          <AdmiralComposerRing
            hostRef={composerBoxRef}
            mode="plan"
            working={ringWorking}
            scanning={ringScanning}
            ready={ringReady}
            userTurn={ringUserTurn}
            progress={ringProgress}
            ringRef={ringRef}
          />
          {plan.proposal && plan.proposal.options.length > 0 ? (
            <div className="admiral-stage-answers" role="group" aria-label={stageText(language, "answersAria")}>
              {plan.proposal.options.map((opt, idx) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`admiral-stage-answer-btn${idx === 0 ? " is-primary" : ""}`}
                  data-testid={`admiral-stage-option-${opt.id}`}
                  onPointerEnter={() => onHoverOption?.(opt)}
                  onFocus={() => onHoverOption?.(opt)}
                  onPointerLeave={() => onHoverOption?.(null)}
                  onBlur={() => onHoverOption?.(null)}
                  onClick={() => {
                    onHoverOption?.(null);
                    onSelectOption?.(plan.proposal!.id, opt);
                  }}
                >
                  <strong>{opt.label}</strong>
                  {opt.detail ? (
                    <small>{idx === 0 ? `${stageText(language, "recommendedPrefix")}${opt.detail}` : opt.detail}</small>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}
          <div className="admiral-stage-line">
            <div className="admiral-stage-composer-slot">
              {composerSlot ?? <div style={{ flex: 1 }} />}
            </div>
            {plan.ships.length > 0 ? (
              <button
                ref={sailBtnRef}
                type="button"
                className="admiral-stage-sail"
                data-hot={sailHot ? "true" : undefined}
                data-testid="admiral-stage-sail-btn"
                title={stageText(language, isReducedMotionPreferred() ? "sailTitleCalm" : "sailTitle")}
                onPointerDown={handleSailPointerDown}
                onPointerUp={() => setPress(false)}
                onPointerCancel={() => setPress(false)}
                onKeyDown={handleSailKeyDown}
                onKeyUp={() => setPress(false)}
                onBlur={() => setPress(false)}
                onClick={handleSailClick}
              >
                <span className="admiral-stage-sail-fill" />
                <span className="admiral-stage-sail-txt">{sailLabel ?? stageText(language, "sailLabel")}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
