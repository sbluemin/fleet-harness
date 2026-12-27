import { STANDUP_VIEWER } from "../engine/plaza-layout.js";
import type { StandupCommodoreStatus } from "./standup-status-adapter.js";

/**
 * P2-1 광장 아침 점호(Morning Standup) 공통 연출 경계 훅 인터페이스.
 *
 * 점호 중 사령관 상태별 자세·표정·이동 우선순위는 공통 연출(`choreography-director.ts`,
 * 추후 `actor-presentation-policy.ts`)이 단일 소유해야 컴패니언과 일관된다.
 * 미션 1에서는 `choreography-director.ts`를 수정하지 않고 이 훅 경계만 분리해 두며,
 * 미션 4 통합 시 공통 연출 본체 구현을 이 인터페이스에 연결한다.
 */

export type StandupSessionPhase = "inactive" | "gathering" | "briefing" | "all-clear";

export interface StandupActorPresentationState {
  readonly actorId: string;
  readonly commodoreId: string;
  readonly status: StandupCommodoreStatus;
  readonly isFocused: boolean;
  readonly isCleared: boolean;
  readonly attentionCount: number;
}

export interface StandupItemClearedOptions {
  readonly allCleared?: boolean | undefined;
  readonly speech?: string | undefined;
}

export interface StandupChoreographyHook {
  /** 점호 의식 시작 시 사령관 집결·초기 자세 연출을 위임한다. */
  onSessionStart(
    participants: readonly StandupActorPresentationState[],
    rallySpeech: string,
  ): void;
  /** 점호 중 사령관 상태·포커스·완료 여부 변화를 공통 연출(`choreography-director.ts`)에 동기화한다. */
  onSyncParticipants(participants: readonly StandupActorPresentationState[]): void;
  /** 순차 결재·브리핑에서 특정 사령관으로 포커스가 이동했을 때의 연출을 위임한다. */
  onFocusActor(actor: StandupActorPresentationState): void;
  /** 사령관 항목 1건(질문 응답 또는 브리핑 확인)을 처리했을 때의 건별 축하 연출을 위임한다. */
  onItemCleared(
    actor: StandupActorPresentationState,
    options?: StandupItemClearedOptions,
  ): void;
  /** 점호 의식을 마치고 평소 자유 활동으로 복귀할 때의 정리 연출을 위임한다. */
  onSessionEnd(): void;
}

/**
 * 기본 훅 구현이 소비하는 최소 3D 런타임 브리지.
 * `choreography-director.ts` 내부가 아닌 `WorldRuntimeHandle` 공개 메서드만 호출한다.
 */
export interface StandupRuntimeBridge {
  readonly ringParadeBell: (rallySpeech: string, options?: { readonly skipRally?: boolean }) => number;
  readonly rallyAllToPlaza: () => void;
  readonly rallyForStandup: (viewerX?: number, viewerZ?: number) => void;
  readonly approachActor: (actorId: string) => void;
  readonly playEmote: (actorId: string, emote: "greet" | "cheer" | "highfive") => void;
  readonly pushSpeech: (actorId: string, text: string) => void;
  readonly syncStandupParticipants: (
    participants: readonly StandupActorPresentationState[],
    active: boolean,
  ) => void;
  readonly focusStandupActor: (actor: StandupActorPresentationState) => void;
  readonly triggerStandupCelebration: (
    actorId: string,
    options?: { readonly grand?: boolean },
  ) => void;
}

/**
 * 점호 연출 훅 기본 구현 (`world-runtime.ts` → `choreography-director.ts` 공통 연출 연결).
 */
export function createDefaultStandupChoreographyHook(
  getBridge: () => StandupRuntimeBridge | null,
): StandupChoreographyHook {
  return {
    onSessionStart(participants, rallySpeech) {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.syncStandupParticipants(participants, true);
      // 종 흔들림·효과음·버스트만 실행하고 일반 종소집(종 방향 회전)은 건너뛰어 점호 아치 대형과 충돌 방지
      bridge.ringParadeBell(rallySpeech, { skipRally: true });
      // 광장 북쪽 열린 석판 아치형 점호 대형으로 전 사령관 신속 합류(우물·모닥불 회피, 남쪽 관람 지점 정면 응시)
      bridge.rallyForStandup(STANDUP_VIEWER.x, STANDUP_VIEWER.z);
    },
    onSyncParticipants(participants) {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.syncStandupParticipants(participants, true);
    },
    onFocusActor(actor) {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.focusStandupActor(actor);
    },
    onItemCleared(actor, options) {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.triggerStandupCelebration(actor.actorId, { grand: options?.allCleared === true });
      if (options?.speech) {
        bridge.pushSpeech(actor.actorId, options.speech);
      }
    },
    onSessionEnd() {
      const bridge = getBridge();
      if (!bridge) return;
      bridge.syncStandupParticipants([], false);
    },
  };
}
