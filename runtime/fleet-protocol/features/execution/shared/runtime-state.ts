/**
 * Objective 런타임은 두 축이다 — 축을 섞으면 한쪽이 다른 쪽을 삼킨다.
 *
 * `lifecycle`은 실행 표면이 접근 가능한지를 말한다. 채팅은 SDK 자식 없이도 항상 live이고,
 * `dormant`는 터미널 프로세스 없이 재개 근거만 남은 상태다. `activity`는 무엇을 하는지를 말한다. 예전에는
 * `dormant`가 활동 어휘에도 있어서 활동 해석의 첫 분기를 차지했고, 그래서 PTY를 접고 SDK로
 * 이어 도는 세션(Chat Mode)의 진행 신호가 전부 그 분기에 삼켜졌다. 판별 유니온으로 갈라두면
 * "dormant인데 running" 같은 상태를 타입이 만들 수 없다.
 */
export type ObjectiveLifecycle = "live" | "dormant";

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
