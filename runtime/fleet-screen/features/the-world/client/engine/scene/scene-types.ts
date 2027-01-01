/** 초원 씬 공개 타입과 여러 모듈이 함께 쓰는 고정 좌표. */

import { PLAZA } from "../plaza-layout.js";
import type { Group, Object3D, Quaternion, Raycaster, Vector3, Vector4 } from "three";

import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";

import type {
  WorldDistrictSpec,
  WorldGraphicsQuality,
  WorldVillageBiome,
  WorldVillageSpec,
  WorldWeatherMode,
  WorldZoneSpec,
} from "../../../shared/world-types.js";
import type { RegionFrame, WorldRegionId } from "../regions/region-contract.js";
import type { WorldAssetRegistry } from "../world-asset-registry.js";
import type { WindowGroundGlowAnchor } from "../sky-and-lighting.js";
import type { WorldNavGrid } from "../world-nav-grid.js";
import { WORLD_OUTER_GAZEBO_POS, WORLD_OUTER_LIGHTHOUSE_POS } from "../world-scale.js";

export interface VillageBiomeParticleTarget {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly biome: WorldVillageBiome | "snow";
  readonly label?: string | undefined;
}

export interface CircleCollider {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

export type MeadowSurfaceType = "grass" | "stone" | "wood" | "water";

export type MeadowFootstepSurface = "wood" | "stone" | "grass";

export interface CameraOccluder {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly height: number;
  /** 차폐 하단 시작 높이(m, 예: 수목 수관·성문 상인방). 미지정 시 0. */
  readonly minY?: number | undefined;
  /** 생성 시 1회 선계산된 지면 기준 높이(m). 매 프레임 getGroundHeight 재호출을 생략한다. */
  readonly baseY?: number | undefined;
  readonly kind?: "gate" | "wall" | "tree" | "building" | "prop" | "foliage" | undefined;
}

export interface FishingSpotAnchor {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

export type LiveWorkshopFxKind = "smoke" | "spark" | "pulse" | "alert" | "ask";

export interface LiveWorkshopEmitter {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly kind: LiveWorkshopFxKind;
}

export interface StreetlampPoleAnchor {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

export interface MeadowSceneHandle {
  readonly village: import("./village-field.js").VillageField;
  readonly group: Group;
  readonly nightEffects: readonly Object3D[];
  readonly streetlampAnchors: readonly Vector3[];
  readonly streetlampPoles: readonly StreetlampPoleAnchor[];
  readonly lampGroundAnchors: readonly Vector3[];
  readonly campfireGroundAnchors: readonly Vector3[];
  readonly windowGroundAnchors: readonly WindowGroundGlowAnchor[];
  syncZones(zones: readonly WorldZoneSpec[], villages?: readonly WorldVillageSpec[]): boolean;
  setDistrictHighlight(hovered: WorldDistrictSpec | null, selected: WorldDistrictSpec | null): void;
  /** `theaterId`(또는 `districtId`) 기준으로 구역 호버 하이라이트 링·은은한 발광을 부드럽게 켜고 끈다. */
  setHoveredDistrict(theaterIdOrDistrictId: string | null): void;
  /** Tier 0~5 전 구역 건물 3D 레이캐스트용 히트 그룹(각 메시 `userData`에 `districtId`/`theaterId`/`district` 포함). */
  getDistrictHitGroup(): Group;
  /** Tier 0~5 전 구역 히트 타깃 목록(`Raycaster.intersectObjects` 직접 전달용). */
  getDistrictHitTargets(): readonly Object3D[];
  /** 사전 할당 버퍼로 0-GC 3D 구역 건물 레이캐스트를 수행한다. */
  raycastDistrict(raycaster: Raycaster): WorldDistrictSpec | null;
  /** 중앙 광장 3D 퀘스트 게시판의 긴급 알림 비콘(질문·승인·검토 > 0) 표시를 씬 리빌드 없이 전환한다. */
  setQuestBoardAlert(urgentCount: number): void;
  /** 우클릭/인스펙터로 꽂힌 RTS 홀로그램 작전 깃발을 씬 리빌드 없이 동기화한다. */
  setDispatchFlags(flags: readonly { readonly x: number; readonly z: number; readonly tone: IdentityTone }[]): void;
  /** 날씨 모드를 시냇물 빗방울 파문과 나비 생태계 가시성에 반영한다. */
  setWeather(mode: WorldWeatherMode, immediate?: boolean): void;
  /** 그래픽 품질(`auto` / `high` / `eco`)에 맞춰 연기·바이옴 입자·생태계 부하를 조절한다. */
  setGraphicsQuality(quality: WorldGraphicsQuality): void;
  /** 현재 프레임에 활성화된 굴뚝 연기 인스턴스 수를 반환한다(성능 진단용). */
  getActiveSmokeCount(): number;
  /** 제독 메모가 저장된 Theater 구역 상단에 황금 메모 핀을 씬 리빌드 없이 동기화한다. */
  setDistrictNotePins(pins: readonly { readonly x: number; readonly z: number }[]): void;
  /** 좌표가 동/서 아치 목교 데크 위인지 판별한다 (발소리 SFX 구분용). */
  isOnBridge(x: number, z: number): boolean;
  /** 좌표의 지면 재질을 판별한다 (돌길·광장=`stone`, 목교=`wood`, 시냇물=`water`, 초원=`grass`). */
  getSurfaceType(x: number, z: number): MeadowSurfaceType;
  /** 발소리 SFX용 지면 재질을 판별한다 (4개 목교=`"wood"`, 중앙 광장 석판·돌길·마을 석조 광장=`"stone"`, 초원=`"grass"`). */
  getSurfaceMaterial(x: number, z: number): MeadowFootstepSurface;
  /** 카메라 스프링-암 가림 방지용 경량 수직 실린더 목록(가로등·나무 수관·건물·성문·담장)을 반환한다. */
  getCameraOccluders(): readonly CameraOccluder[];
  /** 2D 공간 격자로 XZ AABB와 겹치는 카메라 차폐 실린더만 0-GC로 조회한다. */
  queryCameraOccludersInBox(minX: number, minZ: number, maxX: number, maxZ: number, out: CameraOccluder[]): number;
  /** `Raycaster` 기반 3인칭 카메라 차폐 회피(`setCameraOccluders`)에 등록할 경량 차폐 오브젝트 목록(0 렌더 비용). */
  getCameraOccluderObjects(): readonly Object3D[];
  /** 시냇가 상시 3D 낚시 포인트 표식 좌표 목록을 반환한다. */
  getFishingSpotAnchors(): readonly FishingSpotAnchor[];
  /** 실시간 작업/경보/질문 상태인 마을·구역의 3D 공방 FX 에미터 좌표를 반환한다. */
  getLiveWorkshopEmitters(): readonly LiveWorkshopEmitter[];
  /** 좌표에서 가장 가까운 시냇물 강변까지의 거리(m, 공간 음향용)를 반환한다. */
  getNearestBrookDist(x: number, z: number): number;
  /** 좌표에서 가장 가까운 숲 군락까지의 거리(m, 공간 음향용)를 반환한다. */
  getNearestForestDist(x: number, z: number): number;
  /** 초기 1차 가시 셰이더 부트 완료를 에셋 레지스트리에 알려 대기 중인 GLB 컴파일·마운트를 개시한다. */
  notifyBootReady(): void;
  /** 첫 장면 열기 전 중앙·근접 건물 및 광장 핵심 오브젝트 마운트가 완료될 때까지 대기한다. */
  waitForInitialBuildings(
    onProgress?: ((done: number, total: number) => void) | undefined,
    timeoutMs?: number | undefined,
  ): Promise<void>;
  /** 중앙 광장 함대 소집 종(Parade Bell)을 약 2.2초간 경쾌하게 흔든다. */
  ringParadeBell(): void;
  /** 중앙 광장 3D 함대 우체통의 미확인 편지 깃발·황금 스파클 알림을 전환한다. */
  setMailboxUnread(hasUnread: boolean): void;
  /** 광장 3D 별빛 연못에 방생된 어종 ID 목록(최대 8종)을 동기화한다. */
  syncPondFish(speciesIds: readonly string[]): void;
  /** 마을별 바이옴(벚꽃/단풍/설원·성채/초원) 국지 낙화·낙엽·눈송이·민들레 파티클을 동기화한다. */
  syncVillageBiomeParticles(villages: readonly VillageBiomeParticleTarget[]): void;
  raycastGround(raycaster: Raycaster): Vector3 | null;
  getGroundHeight(x: number, z: number): number;
  /** 좌표가 수면 위(지역 연못·습지·온천·바다·시냇물)이면 수면 높이 y를, 아니면 `null`을 반환한다. */
  getWaterLevel(x: number, z: number): number | null;
  /** 좌표가 속한 명소 지역 ID(초원이면 `null`). */
  getRegionAt(x: number, z: number): WorldRegionId | null;
  /** 공용 3D 에셋 레지스트리(활동 스테이지 공유용). */
  getAssetRegistry(): WorldAssetRegistry;
  /** 마을 3D 전과 기념비(`trophy-statue.glb`)의 실제 배치 월드 좌표를 반환한다. */
  getVillageTrophyStatuePos(villageId: string): { readonly x: number; readonly y: number; readonly z: number } | null;
  isWalkable(x: number, z: number, actorRadius?: number): boolean;
  /** 씬 콜라이더·시냇물·목교에서 자동 베이크된 0-GC 2D 네비게이션 그리드(A* 길찾기용). */
  getNavGrid(): WorldNavGrid;
  resolveMovement(curX: number, curZ: number, nextX: number, nextZ: number, actorRadius?: number): { x: number; z: number };
  update(
    dt: number,
    elapsed: number,
    nightFactor: number,
    sunDir: Vector3,
    cameraQuat?: Quaternion,
    getActorPosition?: (actorId: string) => { readonly x: number; readonly z: number } | null,
    cameraPos?: Vector3,
    flightAlt?: number,
    player?: RegionFrame["player"],
  ): void;
  /** 외형 커스터마이저 클로즈업 시 카메라–대상 전경 풀잎·들꽃 가림을 부드럽게 걷어낸다(0-GC). */
  setCustomizerFoliageClearance(active: boolean, subjectX: number, subjectZ: number, camX: number, camZ: number): void;
  /** 저각도 시점에서 제독·대화 상대를 가리는 근거리 수풀만 인스턴스 단위로 부드럽게 옅게 한다(0-GC). */
  setFoliageSightFade(cam: Vector4, targetA: Vector4, targetB: Vector4): void;
  /** 배치된 커스텀 `.glb` 슬롯별 대표 월드 좌표(최대 8개/슬롯, 실측 탐험·장면 캡처 확인용). */
  getPlacedModelSamples(): Readonly<Record<string, readonly { readonly x: number; readonly z: number }[]>>;
  /** 활성 Git 펄스(미커밋 변경·파생 워크트리) 호박빛 3D 페넌트 요약(실측 검증용). */
  getGitPulseFlagSummary(): { readonly activeDistricts: number; readonly pennantCount: number };
  dispose(): void;
}

/** 중앙 길드 광장 좌측 앞마당 「함대 소집 종 (Parade Bell)」 좌표 및 피킹 반경 (넓힌 광장·우물·이정표 비충돌). */
export const PARADE_BELL_POS = {
  ...PLAZA.paradeBell,
  radius: 1.85,
} as const;

/** 중앙 길드 광장 좌측 현관 앞 「함대 우체통 (Fleet Mailbox)」 좌표 및 피킹 반경 (스폰 정면 시야 개방, 회관·우물 여유 통로). */
export const MAILBOX_POS = {
  ...PLAZA.mailbox,
  radius: 1.65,
} as const;

/** 중앙 광장 동남쪽 정원 「별빛 연못 (Starlight Pond)」 좌표 및 상호작용 반경 (모닥불 벤치·화단·도로·시냇물 비충돌). */
export const STARLIGHT_POND_POS = {
  x: 12.2,
  z: 3.2,
  radius: 2.5,
} as const;
export const OUTER_LIGHTHOUSE_POS = WORLD_OUTER_LIGHTHOUSE_POS;
export const OUTER_GAZEBO_POS = WORLD_OUTER_GAZEBO_POS;
