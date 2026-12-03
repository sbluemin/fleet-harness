/**
 * 원격 세션의 명시적 회수 안내 계약.
 *
 * 콘솔 주인이 설정에서 연결을 끊거나 페어링을 해지했을 때 끊긴 그 원격 세션 하나에만
 * `control:reclaimed` 이벤트를 보낸다(구 셸 호환용 안내이며 연결 상태의 근거는 HTTP 응답이다).
 */

/** 끊긴 그 원격 세션에게만. 자기 세션이 회수되었음을 알린다. */
export const CONTROL_RECLAIMED_EVENT = "control:reclaimed";

/**
 * 명시적 회수 사유. 콘솔 주인이 설정에서 연결을 끊거나 페어링을 해지한 경우(`reclaimed`)에
 * 실리며, 만료·재시작·같은 기기의 조용한 재합류는 사유 없이(null) 끝난다.
 */
export type ControlReclaimedReason = "reclaimed";

export interface ControlReclaimedSnapshot {
  readonly reason: ControlReclaimedReason;
}

export const controlReclaimedSnapshot = (reason: ControlReclaimedReason): ControlReclaimedSnapshot => ({ reason });
