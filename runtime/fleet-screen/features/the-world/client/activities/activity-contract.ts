import { WORLD_CAMPFIRE_BENCH_POS } from "../engine/plaza-layout.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type {
  WorldActivityMutation,
  WorldActivityMutationResult,
  WorldWeatherMode,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import type { MongleRole, MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { ComponentType, ReactNode } from "react";
import type { Group } from "three";

import {
  WORLD_ADMIRAL_ACTOR_ID,
  type WorldActorSpec,
  type WorldGraphicsQuality,
  type WorldTimeMode,
} from "../../shared/world-types.js";
import type { WorldChallengeTier } from "../../shared/world-challenge.js";
import type { ActorEmoteKind } from "../../../character/motion/actor-presentation-policy.js";
import type { RegionPlacement, WorldRegionId } from "../engine/regions/region-contract.js";
import { REGION_PLACEMENTS } from "../engine/regions/region-layout.js";
import type { WorldAssetRegistry } from "../engine/world-asset-registry.js";
import type { WorldIconName, WorldIconTone } from "../surfaces/world-icons.js";

/**
 * 「더 월드 (The World)」 명소·광장 놀이 공용 틀 계약.
 *
 * 각 콘텐츠는 `client/activities/<id>/` 폴더에 자리·문구·3D 스테이지·UI를 자급자족으로 두고
 * `client/activities/index.ts`의 `WORLD_ACTIVITIES` 배열에 1줄만 등록한다.
 */

export interface ActivityLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export function pickActivityText(
  text: ActivityLocalizedText,
  locale: ConsoleLocale | undefined,
): string {
  return locale === "en" ? text.en : text.ko;
}

const ACTIVITY_E_PROMPT_PREFIX_RE = /^\s*E\s*·\s*/i;

/**
 * 활동 근접 안내 칩 문구에 `E · ` 단축키 접두사를 일관되게 붙인다.
 * 이미 `E ·`로 시작하는 문구에는 중복으로 붙이지 않는다.
 */
export function formatActivityInteractPrompt(
  text: ActivityLocalizedText,
  locale: ConsoleLocale | undefined,
): string {
  const raw = pickActivityText(text, locale).trim();
  if (!raw) return "E ·";
  if (ACTIVITY_E_PROMPT_PREFIX_RE.test(raw)) return raw;
  return `E · ${raw}`;
}

export type WorldSeason = "spring" | "summer" | "autumn" | "winter";

/** 로컬 달력 기준 계절(3~5월 spring, 6~8월 summer, 9~11월 autumn, 12~2월 winter). */
export function resolveWorldSeason(date: Date = new Date()): WorldSeason {
  const month = date.getMonth() + 1;
  if (month >= 3 && month <= 5) return "spring";
  if (month >= 6 && month <= 8) return "summer";
  if (month >= 9 && month <= 11) return "autumn";
  return "winter";
}

export type WorldSeatKind = "campfire" | "onsen" | "scenic" | "other";

export type WorldActivitySfxKind = "select" | "chime" | "sparkle" | "pop" | "splash" | "echo" | "cheer" | "drum";

export interface WorldSeatCameraSpec {
  readonly dist?: number | undefined;
  readonly pitch?: number | undefined;
  readonly fov?: number | undefined;
  /** 느린 자동 공전 속도(rad/s). 0이면 수동 회전만. 기본 0.14. */
  readonly orbitSpeed?: number | undefined;
  /** 카메라 시선 높이 오프셋(m). 기본 0.9. */
  readonly lookHeight?: number | undefined;
  /** 초기 카메라 방향(rad). 생략 시 현재 방향 유지. */
  readonly initialYaw?: number | undefined;
}

export interface WorldSeatSpec {
  readonly id: string;
  readonly kind?: WorldSeatKind | undefined;
  readonly x: number;
  readonly z: number;
  /** 착석 시 지면 대비 추가 높이 오프셋(m, 예: 벤치·온천 수심 보정). 기본 0. */
  readonly yOffset?: number | undefined;
  /** 착석 시 바라볼 월드 좌표. */
  readonly faceX: number;
  readonly faceZ: number;
  /** 일어날 때 돌아갈 안전 지면 좌표(온천처럼 물 안 자리용). 생략하거나 걸을 수 없으면 앉기 직전 자리로 복귀한다. */
  readonly exitX?: number | undefined;
  readonly exitZ?: number | undefined;
  readonly pose?: "sit" | "soak" | undefined;
  /** 8초 후 졸기(`doze`) 전환 허용 여부. 기본 true. */
  readonly allowDoze?: boolean | undefined;
  readonly camera?: WorldSeatCameraSpec | undefined;
  /** 놀이가 `describeSeat`로 글을 주지 않는 자리의 이름. */
  readonly bannerLabel?: ActivityLocalizedText | undefined;
  /** 착석 중 집중 타이머를 함께 표시할지 여부(예: 14 명당 자리). */
  readonly showFocusTimer?: boolean | undefined;
}

export const CAMPFIRE_SEAT_ID = "campfire" as const;

export const CAMPFIRE_SEAT_SPEC: WorldSeatSpec = {
  id: CAMPFIRE_SEAT_ID,
  kind: "campfire",
  x: WORLD_CAMPFIRE_BENCH_POS.x,
  z: WORLD_CAMPFIRE_BENCH_POS.z,
  yOffset: WORLD_CAMPFIRE_BENCH_POS.seatHeight,
  faceX: WORLD_CAMPFIRE_BENCH_POS.faceX,
  faceZ: WORLD_CAMPFIRE_BENCH_POS.faceZ,
  pose: "sit",
  allowDoze: true,
  showFocusTimer: true,
};

export interface WorldRideInput {
  /** 상승 E · 하강 Q. */
  readonly vertical?: number;
  /** -1(후진: S/Down) .. +1(전진: W/Up). */
  readonly forward: number;
  /** -1(좌회전: A/Left) .. +1(우회전: D/Right). */
  readonly turn: number;
  /** Shift 가속/부스트. */
  readonly boost: boolean;
  /** Space 유지 여부. */
  readonly action: boolean;
  /** Space 눌림 상승 에지. */
  readonly actionEdge: boolean;
  readonly dt: number;
  readonly elapsed: number;
}

export interface WorldRideEnvironment {
  readonly getGroundHeight: (x: number, z: number) => number;
  readonly resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number };
  readonly isWalkable: (x: number, z: number, radius?: number) => boolean;
  readonly getWaterLevel: (x: number, z: number) => number | null;
}

export interface WorldRideCameraSpec {
  readonly dist?: number | undefined;
  readonly pitch?: number | undefined;
  readonly fov?: number | undefined;
  /** 차량 진행 방향 뒤를 따라가는 추격 강도(0=자유, 1~8=추격). */
  readonly followYawStrength?: number | undefined;
  readonly targetHeight?: number | undefined;
}

export interface WorldRidePose {
  readonly x: number;
  /** 탈것 바닥(지면·수면) 높이(m). 플레이어 착석 높이는 `seatHeight`로 따로 더한다. */
  readonly y: number;
  /** 탈것 바닥 대비 플레이어가 앉는 추가 높이(m). 기본 0. */
  readonly seatHeight?: number | undefined;
  readonly z: number;
  readonly yaw: number;
  readonly speed: number;
  readonly roll?: number | undefined;
  readonly pitch?: number | undefined;
  readonly playerPose?: "sit" | "idle" | "fly" | "walk" | undefined;
  /** 하늘을 나는 탈것. 제독 발밑의 빛과 그림자를 끄고, 실제 땅에서 떨어진 높이로 그린다. */
  readonly airborne?: boolean | undefined;
  readonly camera?: WorldRideCameraSpec | undefined;
}

export interface WorldRideHandle {
  readonly id: string;
  /** 매 프레임 호출. `null` 반환 시 자동 하차한다. */
  step(input: WorldRideInput, env: WorldRideEnvironment): WorldRidePose | null;
  /** 하차 시 호출. 안전 착지 좌표를 반환하면 그곳으로 내려준다. */
  onDismount?(): { readonly x: number; readonly z: number; readonly yaw?: number | undefined } | null;
  readonly bannerLabel?: ActivityLocalizedText | undefined;
  /** 탑승 중 동적 안내 문구(이동 입력 비차단, 값이 바뀔 때만 갱신). */
  getBannerText?(): ActivityLocalizedText | null;
}

export interface WorldCameraOverrideSpec {
  readonly id: string;
  readonly posX: number;
  readonly posY: number;
  readonly posZ: number;
  readonly lookAtX: number;
  readonly lookAtY: number;
  readonly lookAtZ: number;
  /** 이동을 직접 보간하는 활동은 카메라 위치도 시선과 같은 프레임에 맞춘다. */
  readonly snapPosition?: boolean | undefined;
  readonly fov?: number | undefined;
  /** 망원경 1인칭 시점 등에서 내 제독 모델을 일시 숨길지 여부. */
  readonly hidePlayer?: boolean | undefined;
}

export interface WorldActivityAmbientSound {
  readonly id: string;
  /** 해금 판별에 쓸 `activityRecords` 키(생략 시 `id` 사용). */
  readonly unlockRecordId?: string | undefined;
  readonly label: ActivityLocalizedText;
  /** Web Audio API로 배경음을 시작하고 정지 함수를 반환한다. */
  start(ctx: AudioContext, destination: GainNode): () => void;
}

export interface WorldActivityStorageReader {
  readonly items: Readonly<Record<string, number>>;
  readonly records: Readonly<Record<string, number>>;
  readonly notes: Readonly<Record<string, string>>;
  getItemCount(id: string): number;
  getRecord(id: string): number;
  getNote(id: string): string | null;
}

export interface WorldActivityStorage extends WorldActivityStorageReader {
  mutate(mutation: WorldActivityMutation): Promise<WorldActivityMutationResult>;
}

export function createActivityStorageReader(
  items: Readonly<Record<string, number>>,
  records: Readonly<Record<string, number>>,
  notes: Readonly<Record<string, string>>,
): WorldActivityStorageReader {
  return {
    items,
    records,
    notes,
    getItemCount(id: string): number {
      return Object.hasOwn(items, id) ? items[id]! : 0;
    },
    getRecord(id: string): number {
      return Object.hasOwn(records, id) ? records[id]! : 0;
    },
    getNote(id: string): string | null {
      return Object.hasOwn(notes, id) ? notes[id]! : null;
    },
  };
}

export interface WorldActivitySpot {
  readonly id: string;
  readonly regionId?: WorldRegionId | undefined;
  readonly lx?: number | undefined;
  readonly lz?: number | undefined;
  readonly x?: number | undefined;
  readonly z?: number | undefined;
  readonly radius: number;
  readonly prompt: ActivityLocalizedText;
  readonly icon?: WorldIconName | undefined;
  readonly tone?: WorldIconTone | undefined;
  /** `"facility"`(기본): 지나가는 몽글보다 우선, 기존 광장/마을 시설물에는 양보. `"ambient"`: 시설물·액터 모두에 양보. */
  readonly priority?: "facility" | "ambient" | undefined;
  readonly isAvailable?: ((ctx: WorldActivityQueryContext) => boolean) | undefined;
}

export interface ResolvedWorldActivitySpot {
  readonly key: string;
  readonly activityId: string;
  readonly spot: WorldActivitySpot;
  readonly worldX: number;
  readonly worldZ: number;
  readonly priority: "facility" | "ambient";
}

export function resolveActivitySpotWorldPos(
  spot: Pick<WorldActivitySpot, "regionId" | "lx" | "lz" | "x" | "z">,
): { readonly x: number; readonly z: number } {
  if (spot.regionId) {
    const p = REGION_PLACEMENTS[spot.regionId];
    return {
      x: p.x + (spot.lx ?? 0),
      z: p.z + (spot.lz ?? 0),
    };
  }
  return {
    x: spot.x ?? 0,
    z: spot.z ?? 0,
  };
}

export interface WorldActivityQueryContext {
  readonly nearbyAnimal?: import("../engine/scene/scene-fauna-models.js").Animal | null | undefined;
  readonly playerX: number;
  readonly playerZ: number;
  readonly currentRegionId: WorldRegionId | null;
  readonly timeMode: WorldTimeMode;
  readonly nightFactor: number;
  readonly weatherMode: WorldWeatherMode;
  readonly previousWeatherMode: WorldWeatherMode | null;
  readonly weatherChangedAt: number;
  readonly season: WorldSeason;
  readonly rainbowActive: boolean;
  readonly companionActorIds: readonly string[];
  readonly restingMonggleCount: number;
  readonly storage: WorldActivityStorageReader;
}

/** 앉아 있는 동안 카드에 보일 글. 지금 시간대와 날씨에 맞는 것 하나만 담는다. */
export interface WorldActivitySeatView {
  readonly name: ActivityLocalizedText;
  readonly line: ActivityLocalizedText;
  readonly body?: ReactNode;
}

export interface WorldActivitySeatAction {
  readonly id: string;
  /** 쉬는 카드에서 노란 버튼이 된다. 자리마다 하나만 둔다. */
  readonly primary?: boolean | undefined;
  readonly seatKinds?: readonly WorldSeatKind[] | undefined;
  readonly seatIds?: readonly string[] | undefined;
  readonly label: ActivityLocalizedText;
  readonly icon?: WorldIconName | undefined;
  readonly tone?: WorldIconTone | undefined;
  readonly isAvailable?: ((ctx: WorldActivityQueryContext & { readonly seat: WorldSeatSpec }) => boolean) | undefined;
  onTrigger(seat: WorldSeatSpec, ctx: WorldActivityActionContext): void;
}

export interface WorldRestingMonggleSnapshot {
  readonly id: string;
  readonly name: string;
  readonly role: MongleRole;
  readonly tone: IdentityTone;
  readonly x: number;
  readonly z: number;
  readonly distance: number;
  readonly isCompanion: boolean;
  readonly leasedByActivityId: string | null;
}

export interface WorldRestingMonggleQuery {
  readonly nearX?: number | undefined;
  readonly nearZ?: number | undefined;
  readonly maxDistance?: number | undefined;
  readonly roles?: readonly MongleRole[] | undefined;
  readonly includeCompanions?: boolean | undefined;
  readonly includeLeased?: boolean | undefined;
}

export interface WorldMonggleBorrowOptions {
  /** 동행 산책 중인 몽글도 대여 허용할지 여부. 기본 false(동행 산책을 뺏지 않음). */
  readonly includeCompanions?: boolean | undefined;
  /** 몽글이 일·주의 필요 상태로 전환돼 틀이 자동 회수할 때 호출. */
  readonly onRevoked?: ((actorId: string, reason: "duty" | "removed" | "disposed") => void) | undefined;
}

/** 빌린 몽글이 앉은 자리의 자세. yaw·roll·pitch는 `WorldRidePose`와 같은 값을 그대로 쓸 수 있다. */
export interface WorldMonggleSeatPose {
  readonly x: number;
  /** 몽글이 앉는 면의 월드 높이(m). 지면 기준이 아니다. */
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly roll?: number | undefined;
  readonly pitch?: number | undefined;
  /** 이모트를 재생하지 않을 때의 자세. 기본 `sit`. */
  readonly pose?: "sit" | "idle" | "cheer" | "walk" | undefined;
}

export interface WorldMonggleLease {
  readonly actorId: string;
  readonly active: boolean;
  /** `attach`한 자리에 타고 있는 동안 true. */
  readonly attached: boolean;
  /**
   * 탈것·공중 자리에 태운다. `getPose`는 매 프레임 `WorldRideHandle.step`이 끝난 뒤, 몽글을 그리기 전에 부른다.
   * 충돌·간격 벌리기·길 안내에서 빠지고, `emote`·`speak`는 탄 채로 재생된다.
   * `getPose`가 null을 돌려주거나 대여가 끝나면(일 시작 포함) 틀이 땅으로 내려 준다.
   * 내릴 곳은 `exit`, 지금 자리 둘레, 타기 전 자리 순서로 걸을 수 있는 곳을 고른다.
   */
  attach(
    getPose: () => WorldMonggleSeatPose | null,
    options?: { readonly exit?: (() => { readonly x: number; readonly z: number } | null) | undefined },
  ): boolean;
  /** 대여는 유지한 채 땅으로 내린다. 타고 있는 동안 `moveTo`·`placeAt`은 false다. */
  detach(): void;
  getPosition(): { readonly x: number; readonly z: number } | null;
  moveTo(
    x: number,
    z: number,
    options?: {
      readonly faceX?: number | undefined;
      readonly faceZ?: number | undefined;
      readonly teleport?: boolean | undefined;
    },
  ): boolean;
  placeAt(
    x: number,
    z: number,
    options?: {
      readonly faceX?: number | undefined;
      readonly faceZ?: number | undefined;
      readonly allowNearPlayer?: boolean | undefined;
    },
  ): boolean;
  emote(kind: ActorEmoteKind, durationSec?: number): void;
  speak(text: string, durationSec?: number): void;
  setLabelHidden(hidden: boolean): void;
  release(): void;
}

/**
 * 도전하는 동안만 바뀌는 하늘. 끝나거나 중간에 나가면 틀이 되돌리며, 저장된 시간·날씨 설정은 건드리지 않는다.
 * 눈보라는 `{ weather: "snow", fog: 0.6 }`, 폭풍은 `{ time: "night", weather: "rain", fog: 0.4 }`처럼 섞는다.
 */
export interface WorldChallengeAtmosphere {
  readonly time?: "day" | "sunset" | "night" | undefined;
  readonly weather?: WorldWeatherMode | undefined;
  /** 안개 0~1. 1이면 30m 앞이 흐려진다. */
  readonly fog?: number | undefined;
}

export interface WorldChallengeTierSpec {
  /** 성공 조건 한 문장. 단계 고르기와 진행 표시가 함께 쓴다. */
  readonly goal: ActivityLocalizedText;
  /** 완벽 성공 조건. 1·2단계에만 적는다. */
  readonly perfect?: ActivityLocalizedText | undefined;
  readonly atmosphere?: WorldChallengeAtmosphere | undefined;
}

/**
 * 놀이의 도전 정의. 단계 고르기·진행·결과 화면은 틀이 그린다.
 * `onInteract`에서 `ctx.challenge.open()`을 부르면 단계 고르기가 열린다.
 */
export interface WorldChallengeDefinition {
  /** 같은 자리에서 기록을 달성한 뒤 고를 수 있는 다른 도전. */
  readonly alternate?: { readonly id: string; readonly record: string } | undefined;
  readonly name: ActivityLocalizedText;
  readonly icon?: WorldIconName | undefined;
  /** 조작법 한 줄. */
  readonly controls?: ActivityLocalizedText | undefined;
  readonly tiers: readonly [WorldChallengeTierSpec, WorldChallengeTierSpec, WorldChallengeTierSpec];
  /** 단계를 처음부터 시작한다. `바로 다시`와 `다음 단계`도 이 함수를 부른다. 시작하지 못하면 false. */
  start(tier: WorldChallengeTier, ctx: WorldActivityActionContext): boolean | void;
  /** 도전을 접고 놀이를 치운다. 그만두기, 결과에서 나가기, 탈것에서 내리기, 더 월드를 떠날 때 부른다. */
  stop?(): void;
}

/** 진행 표시에 넘기는 값. 매 프레임 불러도 보이는 값이 바뀔 때만 다시 그린다. */
export interface WorldChallengeProgress {
  /** 지금 할 일. 생략하면 단계의 `goal`. */
  readonly goal?: ActivityLocalizedText | undefined;
  /** 남은 시간(초). 10초부터 강조한다. */
  readonly timeLeft?: number | undefined;
  /** 지난 시간(초). `timeLeft`가 없을 때 보인다. */
  readonly elapsed?: number | undefined;
  readonly lives?: { readonly left: number; readonly max: number } | undefined;
  readonly count?: {
    readonly value: number;
    readonly max: number;
    readonly label?: ActivityLocalizedText | undefined;
  } | undefined;
  readonly rank?: { readonly value: number; readonly of: number } | undefined;
  /** 남은 거리(m). */
  readonly distance?: number | undefined;
  /**
   * 박자. `count`가 오를 때마다 `period`초짜리 고리가 한 번 조여든다.
   * `hit`은 바로 앞 박자를 맞췄는지다.
   */
  readonly beat?: { readonly count: number; readonly period: number; readonly hit?: boolean | undefined } | undefined;
  /** 완벽 조건: true 노리는 중, false 놓침, "done" 달성. 생략하면 표시하지 않는다. */
  readonly perfect?: boolean | "done" | undefined;
}

export interface WorldChallengeResult {
  /** 이번 성공으로 다른 도전이 처음 열렸다. */
  readonly revealed?: boolean | undefined;
  readonly success: boolean;
  readonly perfect?: boolean | undefined;
  /** 결과에 보일 수치(최대 3개). */
  readonly stats?: readonly { readonly label: ActivityLocalizedText; readonly value: string }[] | undefined;
}

export interface WorldChallengeControls {
  /** 단계 고르기를 연다. */
  open(sailingDay?: number): void;
  readonly headwind?: boolean;
  progress(state: WorldChallengeProgress): void;
  /** 결과 화면을 연다. 성공이면 기록을 남기고 소품을 준다. 탈것은 그대로 두고 부른다. */
  finish(result: WorldChallengeResult): void;
  /** 결과 없이 끝낸다. */
  cancel(): void;
  /** 진행 중인 단계. 없으면 null. */
  readonly tier: WorldChallengeTier | null;
}

export interface WorldActivityActionContext extends WorldActivityQueryContext {
  readonly village?: import("../engine/scene/village-field.js").VillageActions | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly storage: WorldActivityStorage;
  readonly activeSeat: WorldSeatSpec | null;
  readonly activeRideId: string | null;
  readonly activeCameraOverrideId: string | null;
  readonly restingMonggles: readonly WorldRestingMonggleSnapshot[];
  readonly activeAmbientSoundId: string | null;
  readonly unlockedAmbientSounds: readonly WorldActivityAmbientSound[];
  readonly challenge: WorldChallengeControls;
  openOverlay(payload?: unknown): void;
  closeOverlay(): void;
  setSeat(seat: WorldSeatSpec | null): void;
  startRide(ride: WorldRideHandle): boolean;
  stopRide(): void;
  setCameraOverride(spec: WorldCameraOverrideSpec | null): void;
  setAmbientSound(soundId: string | null): void;
  sendEngineCommand(command: string, payload?: unknown): void;
  playSfx(kind: WorldActivitySfxKind): void;
  pushToast(message: string | ActivityLocalizedText): void;
}

export interface WorldActivityOverlaySession {
  readonly activityId: string;
  readonly spotId: string;
  readonly payload?: unknown;
}

export interface WorldActivityOverlayProps {
  readonly session: WorldActivityOverlaySession;
  readonly ctx: WorldActivityActionContext;
  readonly onClose: () => void;
}

export interface WorldActivityEngineContext {
  readonly village?: import("../engine/scene/village-field.js").VillageField | undefined;
  readonly activityId: string;
  readonly challenge: WorldChallengeControls;
  readonly assets: WorldAssetRegistry;
  getGroundHeight(x: number, z: number): number;
  getWaterLevel(x: number, z: number): number | null;
  isWalkable(x: number, z: number, radius?: number): boolean;
  resolveMovement(curX: number, curZ: number, nextX: number, nextZ: number, radius?: number): { x: number; z: number };
  isReducedMotion(): boolean;
  getRegionPlacement(id: WorldRegionId): RegionPlacement;
  getSeason(): WorldSeason;
  getCompanionActorIds(): readonly string[];
  getStorage(): WorldActivityStorage;
  getLocale(): ConsoleLocale | undefined;
  pushToast(message: string | ActivityLocalizedText): void;
  spawnBurst(x: number, y: number, z: number, colorHex: number, count?: number): void;
  spawnTrailSparkle(x: number, y: number, z: number, colorHex: number, scale?: number, star?: boolean): void;
  triggerPlayerEmote(emote: "cheer" | "wave" | "clap" | "twirl" | "stardust" | "sit"): void;
  getRestingMonggles(filter?: WorldRestingMonggleQuery): readonly WorldRestingMonggleSnapshot[];
  borrowMonggle(actorId: string, options?: WorldMonggleBorrowOptions): WorldMonggleLease | null;
  releaseAllBorrowedMonggles(): void;
  setSeat(seat: WorldSeatSpec | null): void;
  getActiveSeat(): WorldSeatSpec | null;
  startRide(ride: WorldRideHandle): boolean;
  stopRide(): void;
  getActiveRideId(): string | null;
  setCameraOverride(spec: WorldCameraOverrideSpec | null): void;
  /** 비 갠 뒤 자동 원경 무지개 표시만 억제한다(축하용 `triggerRainbow`는 유지, 활동 종료·dispose 시 자동 해제). */
  setSkyRainbowSuppressed(suppressed: boolean): void;
  playSfx(kind: WorldActivitySfxKind): void;
}

export interface WorldActivityEngineFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly timeMode: WorldTimeMode;
  readonly weather: WorldWeatherMode;
  readonly previousWeather: WorldWeatherMode | null;
  readonly weatherChangedAt: number;
  readonly season: WorldSeason;
  readonly rainbowActive: boolean;
  readonly quality: WorldGraphicsQuality;
  readonly currentRegionId: WorldRegionId | null;
  readonly playerX: number;
  readonly playerY: number;
  readonly playerZ: number;
  readonly playerYaw: number;
  readonly cameraX: number;
  readonly cameraZ: number;
}

export interface WorldActivityEngineStage {
  readonly root: Group;
  /** 거리 컬링 설정: 기준 좌표에서 벗어나면 `root.visible = false`로 두고 `update`를 건너뛴다. */
  readonly culling?: {
    readonly x: number;
    readonly z: number;
    readonly showDistance: number;
    readonly hideDistance?: number | undefined;
  } | undefined;
  update?(frame: WorldActivityEngineFrame): void;
  onCommand?(command: string, payload?: unknown): void;
  dispose?(): void;
}

/**
 * 제독이 `함께 산책하기`로 데려온 사령관이 있어야 하는 놀이의 조건.
 * 공용 틀은 이 수만큼 곁에 있을 때만 단계를 고르게 하고, 모자라면 같은 모양의 안내를 보여 준다.
 */
export interface WorldActivityCompanionNeed {
  readonly min: number;
  /** 제독에게서 이 거리(m) 안에 온 동행만 센다. 기본 12. */
  readonly radius?: number | undefined;
}

/**
 * 지금 태울 수 있는 동행 사령관을 가까운 순서로 고른다. 일하거나 다른 놀이에 있는 사령관은 빠진다.
 * 빌릴 때는 `borrowMonggle(id, { includeCompanions: true })`를 쓴다. 놓으면 산책으로 돌아간다.
 */
export function selectNearbyCompanions(
  resting: readonly WorldRestingMonggleSnapshot[],
  need: WorldActivityCompanionNeed,
): readonly WorldRestingMonggleSnapshot[] {
  const radius = need.radius ?? 12;
  return resting
    .filter((m) => m.isCompanion && m.role === "commodore" && m.leasedByActivityId === null && m.distance <= radius)
    .sort((a, b) => a.distance - b.distance);
}

export interface WorldActivityDefinition {
  readonly id: string;
  readonly challenge?: WorldChallengeDefinition | undefined;
  /** 항해 수첩에서 첫 정적 자리로 안내한다. 도전은 자동으로 실린다. */
  readonly notebook?: { readonly name: ActivityLocalizedText; readonly icon?: WorldIconName | undefined; readonly requires?: string } | undefined;
  /** 동행 사령관이 필요한 놀이만 적는다. */
  readonly companions?: WorldActivityCompanionNeed | undefined;
  readonly spots?: readonly WorldActivitySpot[] | undefined;
  readonly getDynamicSpots?: ((ctx: WorldActivityQueryContext) => readonly WorldActivitySpot[]) | undefined;
  readonly seatActions?: readonly WorldActivitySeatAction[] | undefined;
  /** 이 놀이가 마련한 자리에 앉았을 때의 글. 다른 놀이의 자리면 null. */
  readonly describeSeat?: ((seat: WorldSeatSpec, ctx: WorldActivityQueryContext, locale: ConsoleLocale | undefined) => WorldActivitySeatView | null) | undefined;
  readonly ambientSounds?: readonly WorldActivityAmbientSound[] | undefined;
  createStage?(ctx: WorldActivityEngineContext): WorldActivityEngineStage;
  onInteract(spot: ResolvedWorldActivitySpot, ctx: WorldActivityActionContext): void;
  readonly Overlay?: ComponentType<WorldActivityOverlayProps> | undefined;
}

const RESTING_MONGLE_STATES: ReadonlySet<MongleState> = new Set([
  "idle",
  "fresh",
  "done",
  "ended",
]);

export interface WorldIdleMonggleFilterOptions {
  readonly busyActorIds?: ReadonlySet<string> | undefined;
  readonly roles?: readonly MongleRole[] | undefined;
}

export type WorldIdleMonggleCandidate = Pick<
  WorldActorSpec,
  "id" | "role" | "state" | "activity" | "workStep" | "isRetrying" | "onDuty" | "workTicker" | "needsAttention" | "askCount"
>;

/**
 * 일하지 않고 쉬고 있는 몽글인지 판정하는 공용 단일 기준.
 * 실행 중(`running`)·대기(`awaiting`)·결정/검토(`decision`/`review`/`needsAttention`)·오류(`error`)·
 * 미확인(`unseen`)·재시도(`isRetrying`)·작업 활동/단계/티커 보유·열린 질문(`askCount > 0`)·
 * 플레이어(`admiral:player`)는 모두 제외한다.
 */
export function isRestingWorldMonggle(
  actor: WorldIdleMonggleCandidate,
  options?: WorldIdleMonggleFilterOptions,
): boolean {
  if (actor.id === WORLD_ADMIRAL_ACTOR_ID) return false;
  if (!RESTING_MONGLE_STATES.has(actor.state)) return false;
  if (actor.needsAttention) return false;
  if (actor.isRetrying || actor.onDuty) return false;
  if (actor.activity !== null) return false;
  if (actor.workStep !== null && actor.workStep !== undefined) return false;
  if (actor.workTicker !== null && actor.workTicker !== undefined) return false;
  if ((actor.askCount ?? 0) > 0) return false;
  if (options?.busyActorIds?.has(actor.id)) return false;
  if (options?.roles && !options.roles.includes(actor.role)) return false;
  return true;
}

export function selectRestingWorldMonggles<T extends WorldIdleMonggleCandidate>(
  actors: readonly T[],
  options?: WorldIdleMonggleFilterOptions,
): readonly T[] {
  return actors.filter((actor) => isRestingWorldMonggle(actor, options));
}
