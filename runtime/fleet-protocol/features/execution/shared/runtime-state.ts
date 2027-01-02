
export type ObjectiveActivity = "idle" | "running" | "awaiting" | "background";

export type ObjectiveRuntimeState =
  | {
    readonly lifecycle: "live";
    readonly activity: ObjectiveActivity;
  }
  | { readonly lifecycle: "dormant" };

/**
 * 호스트가 런타임 축을 아직 신뢰할 수 없는 구간.
 *
 * `pending`은 권위 스냅샷이 도착하기 전이고, `degraded`는 스냅샷/스트림 계약이 깨져 상태를 알 수
 * 없는 구간이다. 어느 쪽도 유휴나 휴면으로 추정하지 않는다 — 이 결함의 실패 양상이 바로 "모르는
 * 것을 조용히 유휴로 말하기"였다.
 */
export type ObjectiveRuntimeHydration = "pending" | "ready" | "degraded";
