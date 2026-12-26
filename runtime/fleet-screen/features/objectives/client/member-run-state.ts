import type { Objective, ObjectiveMember } from "@fleet-console/protocol/features/objectives/shared/types";

/** 정지는 목표 단위다. 그 전에 남은 실패 기록이나 요청 접수만으로 현재 활동을 추정하지 않는다. */
export function memberRunState(objective: Objective, member: ObjectiveMember, activity: string) {
  if (activity === "running" || activity === "awaiting" || activity === "background") return null;
  if (objective.stoppedAt != null && (member.sessionName || member.failure || member.outcome)) return "stopped";
  if (member.failure?.acknowledged) return "requested";
  if (member.outcome === "failed" || member.failure) return "failed";
  return null;
}
