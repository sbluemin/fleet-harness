/**
 * 원격 세션이 명시적으로 회수된 사유. 콘솔 주인이 설정에서 연결을 끊은 경우(`reclaimed`)에 그 기기의
 * 다음 요청이 받는 401에 실린다. 만료·재시작·같은 기기의 조용한 재합류는 사유 없이 끝난다.
 */
export type ControlReclaimedReason = "reclaimed";
