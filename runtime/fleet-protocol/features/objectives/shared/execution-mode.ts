/** 수행 방식 — solo에서 첫 구성원을 더하면 members로 바뀐다. swarm은 구성원을 더해도 유지된다. 구성원 유무는 명단으로 판단한다. */
export const EXECUTION_MODES = ["solo", "members", "swarm"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];
export function isExecutionMode(value: unknown): value is ExecutionMode {
  return value === "solo" || value === "members" || value === "swarm";
}
