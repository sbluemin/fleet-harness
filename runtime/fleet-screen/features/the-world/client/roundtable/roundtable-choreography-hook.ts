import { WORLD_ROUNDTABLE_POS } from "../../shared/world-types.js";

/**
 * F1 합동 작전 원탁(태스크포스) 인월드 회의 3D 연출 경계 계약 및 좌석 배치 단일 진실.
 *
 * - 기존 원탁 파빌리온(`meadow-scene.ts`, `WORLD_ROUNDTABLE_POS`, `frameYaw = 0.35`,
 *   6인용 쿠션 의자 반경 `1.34`, 4기둥 반경 `1.76`, 충돌 반경 `1.98`)을 변경하지 않고
 *   참여 사령관의 자리·시선·발언·조율·반응 연출을 분리된 경계로 연결한다.
 * - 참여 사령관 1~6명은 파빌리온 내부 쿠션 의자 6석(`seatKind: "stool"`, `ringIndex: 0`)에
 *   남동쪽 카메라 시야 기준 북/서/동 원거리 호 우선 순서로 배치한다.
 * - 참여 사령관이 6명보다 많을 때(7명~32명)는 0~5번이 내부 쿠션 의자 6석을 채우고,
 *   6번부터는 기둥(로컬 각도 π/4 + k·π/2)과 충돌체(반경 1.98) 바깥쪽 동심원 호
 *   (`seatKind: "outer-ring"`, 1외곽링 6~17번 반경 2.68m 최대 12석, 2외곽링 18~31번 반경 3.72m)에
 *   기둥 시야각을 피해 고르게 둘러서 원탁 중앙을 바라보도록 결정적으로 배치한다.
 */

export type RoundtableSeatKind = "stool" | "outer-ring";

export interface RoundtableSeatSlot {
  /** 0-based 참여자 순서 인덱스. */
  readonly seatIndex: number;
  /** 내부 쿠션 의자 인덱스(0..5). 외곽 링은 null. */
  readonly stoolIndex: number | null;
  readonly seatKind: RoundtableSeatKind;
  /** 0 = 내부 6석 쿠션 의자, 1 = 1외곽링(6~17), 2 = 2외곽링(18+). */
  readonly ringIndex: 0 | 1 | 2;
  /** Three.js 월드 X 좌표. */
  readonly x: number;
  /** Three.js 월드 Z 좌표. */
  readonly z: number;
  /** 원탁 중앙(`WORLD_ROUNDTABLE_POS`)을 정면으로 바라보는 Three.js Y 회전각(+Z 전방). */
  readonly facingYaw: number;
  /** 쿠션 착석 시 지면 대비 수직 오프셋(m). 외곽 입석은 0. */
  readonly seatYOffset: number;
}

export type RoundtableParticipantActivity =
  | "speaking"
  | "judging"
  | "reacting"
  | "listening";

export interface RoundtableActorPresentationState {
  readonly actorId: string;
  readonly commodoreId: string;
  readonly seat: RoundtableSeatSlot;
  readonly activity: RoundtableParticipantActivity;
  readonly isLatestSpeaker: boolean;
}

export interface RoundtableChoreographyHook {
  /** 원탁 인월드 회의 진입 시 참여 사령관들을 원탁 좌석으로 집결·착석시키고 카메라를 맞춘다. */
  onMeetingStart(
    taskforceId: string,
    participants: readonly RoundtableActorPresentationState[],
  ): void;
  /** 참여자 목록·판단(`judging`)·최근 발언자 상태 변화를 3D 연출에 동기화한다. */
  onSyncParticipants(participants: readonly RoundtableActorPresentationState[]): void;
  /** 실시간 원장에 사령관 발언이 도착했을 때 말풍선과 발언·조율 반응 애니메이션을 재생한다. */
  onParticipantSpeak(
    actorId: string,
    text: string,
    mentionedActorIds: readonly string[],
  ): void;
  /** 제독(사용자)이 드로어에서 지시를 보냈을 때 참여 사령관들의 경청/호응 반응을 재생한다. */
  onPersonDirective(
    participantActorIds: readonly string[],
    mentionedActorIds: readonly string[],
  ): void;
  /** 원탁 회의를 마무리하고 사령관들을 각자 마을 자유 활동으로 복귀시킨다. */
  onMeetingEnd(): void;
}

/**
 * 기본 훅이 호출하는 최소 3D 런타임 브리지(`WorldRuntimeHandle` 공개 메서드 경계).
 * 미션 3(`roundtable-3d`)에서 `choreography-director.ts`와 `world-runtime.ts` 본체를 연결한다.
 */
export interface RoundtableRuntimeBridge {
  readonly pushSpeech: (actorId: string, text: string) => void;
  readonly playEmote: (actorId: string, emote: "greet" | "cheer" | "highfive") => void;
  readonly syncRoundtableParticipants?: (
    participants: readonly RoundtableActorPresentationState[],
    active: boolean,
  ) => void;
  readonly rallyForRoundtable?: (
    participants: readonly RoundtableActorPresentationState[],
  ) => void;
  readonly focusRoundtablePavilion?: () => void;
  readonly releaseRoundtableFocus?: () => void;
  readonly triggerRoundtableSpeak?: (
    actorId: string,
    mentionedActorIds: readonly string[],
  ) => void;
  readonly triggerRoundtableDirectiveReaction?: (
    participantActorIds: readonly string[],
    mentionedActorIds: readonly string[],
  ) => void;
}

/**
 * 북쪽 열린 초원 3/4 부감 관람 카메라(yaw=2.71) 기준 내부 6석 쿠션 의자 우선 배정 순서.
 * - 1명: 남(2) — 정면 중앙
 * - 2명: 동남동(1), 서남서(3) — 테이블 너머 대칭 배치
 * - 3명: 동남동(1), 남(2), 서남서(3) — 대칭 반원(화면 X 약 190/310/428px, 얼굴 각도 54°/0°/54°)으로
 *   전원 얼굴 가시·기둥/소나무/우물 가림 0·라벨 겹침 0 보장
 * - 4명: 동북동(0), 동남동(1), 남(2), 서남서(3) — 원거리 4석 반원
 * - 5명: 동북동(0), 동남동(1), 남(2), 서남서(3), 북서(4)
 * - 6명 이상: 6석 전부 채움([0, 1, 2, 3, 4, 5])
 */
const INNER_STOOL_ORDER_BY_COUNT: Readonly<Record<number, readonly number[]>> = {
  1: [2],
  2: [1, 3],
  3: [1, 2, 3],
  4: [0, 1, 2, 3],
  5: [0, 1, 2, 3, 4],
  6: [0, 1, 2, 3, 4, 5],
};

/** 1외곽링 최대 수용 인원(인덱스 6..17). 4기둥 사잇각을 피해 각 사분면에 3석씩 배치. */
const OUTER_RING1_CAPACITY = 12;
/** 파빌리온 4기둥 로컬 각도: π/4, 3π/4, 5π/4, 7π/4. */
const PILLAR_LOCAL_ANGLES = [
  Math.PI * 0.25,
  Math.PI * 0.75,
  Math.PI * 1.25,
  Math.PI * 1.75,
] as const;
const PILLAR_CLEARANCE_RAD = 0.14;
/** 쿠션 의자 상단(0.61m) 위에 몽글이 캐릭터가 자연스럽게 걸터앉아 얼굴이 탁자 위로 또렷이 보이도록 하는 수직 오프셋(m). */
export const ROUNDTABLE_STOOL_Y_OFFSET = 0.52;

function pavilionLocalToWorld(localX: number, localZ: number): { readonly x: number; readonly z: number } {
  const cos = Math.cos(WORLD_ROUNDTABLE_POS.frameYaw);
  const sin = Math.sin(WORLD_ROUNDTABLE_POS.frameYaw);
  // Three.js Euler(0, frameYaw, 0) 회전 행렬과 동일
  return {
    x: WORLD_ROUNDTABLE_POS.x + localX * cos + localZ * sin,
    z: WORLD_ROUNDTABLE_POS.z - localX * sin + localZ * cos,
  };
}

function nudgeClearOfPillars(localAngle: number): number {
  const twoPi = Math.PI * 2;
  let norm = ((localAngle % twoPi) + twoPi) % twoPi;
  for (const pillar of PILLAR_LOCAL_ANGLES) {
    let diff = norm - pillar;
    if (diff > Math.PI) diff -= twoPi;
    if (diff < -Math.PI) diff += twoPi;
    if (Math.abs(diff) < PILLAR_CLEARANCE_RAD) {
      norm = pillar + (diff >= 0 ? PILLAR_CLEARANCE_RAD : -PILLAR_CLEARANCE_RAD);
    }
  }
  return ((norm % twoPi) + twoPi) % twoPi;
}

function makeSeatSlot(
  seatIndex: number,
  stoolIndex: number | null,
  seatKind: RoundtableSeatKind,
  ringIndex: 0 | 1 | 2,
  localAngle: number,
  radius: number,
): RoundtableSeatSlot {
  const localX = Math.cos(localAngle) * radius;
  const localZ = Math.sin(localAngle) * radius;
  const { x, z } = pavilionLocalToWorld(localX, localZ);
  const facingYaw = Math.atan2(WORLD_ROUNDTABLE_POS.x - x, WORLD_ROUNDTABLE_POS.z - z);
  return {
    seatIndex,
    stoolIndex,
    seatKind,
    ringIndex,
    x,
    z,
    facingYaw,
    seatYOffset: seatKind === "stool" ? ROUNDTABLE_STOOL_Y_OFFSET : 0,
  };
}

/**
 * 참여 사령관 수(`participantCount`)에 따른 원탁 좌석 슬롯을 결정적으로 계산한다.
 *
 * - 1~6명: 기존 파빌리온 6석 쿠션 의자(`seatKind: "stool"`, `ringIndex: 0`)
 * - 7~18명: 0~5번 내부 6석 + 6~(N-1)번 1외곽링(`seatKind: "outer-ring"`, `ringIndex: 1`, r=2.68m)
 * - 19명+: 0~5번 내부 6석 + 6~17번 1외곽링(12석) + 18~(N-1)번 2외곽링(`ringIndex: 2`, r=3.72m)
 */
export function computeRoundtableSeatLayout(participantCount: number): readonly RoundtableSeatSlot[] {
  const count = Math.max(0, Math.floor(participantCount));
  if (count === 0) return [];

  const slots: RoundtableSeatSlot[] = [];
  const innerCount = Math.min(count, WORLD_ROUNDTABLE_POS.stoolCount);
  const innerOrder = INNER_STOOL_ORDER_BY_COUNT[innerCount] ?? INNER_STOOL_ORDER_BY_COUNT[6]!;

  for (let i = 0; i < innerCount; i += 1) {
    const stoolIndex = innerOrder[i]!;
    const localAngle = (stoolIndex / WORLD_ROUNDTABLE_POS.stoolCount) * Math.PI * 2;
    slots.push(
      makeSeatSlot(i, stoolIndex, "stool", 0, localAngle, WORLD_ROUNDTABLE_POS.stoolRadius),
    );
  }

  const remainingAfterInner = count - innerCount;
  if (remainingAfterInner <= 0) return slots;

  // 북서(-120° = 4π/3) 원거리 호부터 시작해 양옆으로 퍼지도록 배치해 남동쪽 카메라 시야를 살린다.
  const ring1Count = Math.min(remainingAfterInner, OUTER_RING1_CAPACITY);
  const ring1BaseAngle = (4 * Math.PI) / 3;
  for (let i = 0; i < ring1Count; i += 1) {
    const step = (Math.PI * 2) / Math.max(ring1Count, 6);
    // 0, +1, -1, +2, -2 ... 순서로 원거리 중앙에서 좌우 대칭 확산
    const spreadIndex = i === 0 ? 0 : (i % 2 === 1 ? Math.ceil(i / 2) : -Math.ceil(i / 2));
    const localAngle = nudgeClearOfPillars(ring1BaseAngle + spreadIndex * step);
    slots.push(
      makeSeatSlot(
        innerCount + i,
        null,
        "outer-ring",
        1,
        localAngle,
        WORLD_ROUNDTABLE_POS.outerRing1Radius,
      ),
    );
  }

  const ring2Count = remainingAfterInner - ring1Count;
  if (ring2Count <= 0) return slots;

  const ring2Step = (Math.PI * 2) / Math.max(ring2Count, 12);
  const ring2BaseAngle = ring1BaseAngle + ring2Step * 0.5;
  for (let i = 0; i < ring2Count; i += 1) {
    const spreadIndex = i === 0 ? 0 : (i % 2 === 1 ? Math.ceil(i / 2) : -Math.ceil(i / 2));
    const localAngle = nudgeClearOfPillars(ring2BaseAngle + spreadIndex * ring2Step);
    slots.push(
      makeSeatSlot(
        innerCount + ring1Count + i,
        null,
        "outer-ring",
        2,
        localAngle,
        WORLD_ROUNDTABLE_POS.outerRing2Radius,
      ),
    );
  }

  return slots;
}

/**
 * 원탁 회의 연출 훅 기본 구현(`world-runtime.ts` → `choreography-director.ts` 연결).
 */
export function createDefaultRoundtableChoreographyHook(
  getBridge: () => RoundtableRuntimeBridge | null,
): RoundtableChoreographyHook {
  return {
    onMeetingStart(_taskforceId, participants) {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.syncRoundtableParticipants?.(participants, true);
      bridge.rallyForRoundtable?.(participants);
      bridge.focusRoundtablePavilion?.();
    },
    onSyncParticipants(participants) {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.syncRoundtableParticipants?.(participants, true);
    },
    onParticipantSpeak(actorId, text, mentionedActorIds) {
      const bridge = getBridge();
      if (!bridge) return;
      if (text.trim()) {
        bridge.pushSpeech(actorId, text);
      }
      if (bridge.triggerRoundtableSpeak) {
        bridge.triggerRoundtableSpeak(actorId, mentionedActorIds);
      } else {
        bridge.playEmote(actorId, "greet");
      }
    },
    onPersonDirective(participantActorIds, mentionedActorIds) {
      const bridge = getBridge();
      if (!bridge) return;
      if (bridge.triggerRoundtableDirectiveReaction) {
        bridge.triggerRoundtableDirectiveReaction(participantActorIds, mentionedActorIds);
      } else {
        const targets = mentionedActorIds.length > 0 ? mentionedActorIds : participantActorIds.slice(0, 3);
        for (const actorId of targets) {
          bridge.playEmote(actorId, "greet");
        }
      }
    },
    onMeetingEnd() {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.syncRoundtableParticipants?.([], false);
      bridge.releaseRoundtableFocus?.();
    },
  };
}
