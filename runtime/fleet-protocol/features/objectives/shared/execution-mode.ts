/**
 * 수행 방식 — swarm은 기준 없이 탐색하고, voyage(항해)는 사령관이 세운 달성 기준에 증거를 봉인한다. 새 목표는 이 둘만이다.
 * solo·members는 이미 만든 목표에만 남은 옛 방식이다. solo에서 첫 구성원을 더하면 members로 바뀐다.
 */
export const EXECUTION_MODES = ["solo", "members", "swarm", "voyage"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];
export function isExecutionMode(value: unknown): value is ExecutionMode {
  return (EXECUTION_MODES as readonly unknown[]).includes(value);
}
/** 임무·구상·인계 없이 지휘관이 스스로 진행하는 방식인가 — swarm과 voyage. */
export function runsWithoutMissions(mode: ExecutionMode | null | undefined): mode is "swarm" | "voyage" {
  return mode === "swarm" || mode === "voyage";
}
