import { isLoose, missionReady, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";

export type MissionState = "done" | "unplaced" | "ready" | "blocked" | "running" | "awaiting";
export type MissionDockVisualState = MissionState | "error";

/** 호스트 요약의 원시 활동 → 임무 목록·상시 그래프가 그리는 활동. 백그라운드 작업만 남은 Objective 도 진행 중으로 본다. */
export const shownObjectiveActivity = (activity: string): string => (activity === "background" ? "running" : activity);

/** 임무 목록과 상시 임무 그래프가 공유하는 상태 판정. 준비된 첫 임무만 담당의 활동을 받는다. */
export function graphMissionStates(objective: Objective, objectiveRecordState: (id: string) => string): ReadonlyMap<string, MissionState> {
  const states = new Map<string, MissionState>();
  const activeMembers = new Set<string>();
  for (const mission of objective.missions) {
    const owner = mission.member ?? objective.id;
    const activity = objectiveRecordState(owner);
    let state: MissionState = mission.done ? "done" : isLoose(mission) ? "unplaced" : missionReady(objective.missions, mission) ? "ready" : "blocked";
    if (state === "ready" && !activeMembers.has(owner) && ["running", "awaiting"].includes(activity)) {
      state = activity === "awaiting" ? "awaiting" : "running";
      activeMembers.add(owner);
    }
    states.set(mission.id, state);
  }
  return states;
}

/** 상시 임무 그래프의 표시 상태 — `graphMissionStates` 판정을 공유하고, 준비된 임무의 담당 실패만 오류 채널로 승격한다. */
export function resolveMissionDockStates(objective: Objective, objectiveRecordState: (id: string) => string): ReadonlyMap<string, MissionDockVisualState> {
  const base = graphMissionStates(objective, objectiveRecordState);
  const membersById = new Map(objective.members.map((member) => [member.id, member]));
  const states = new Map<string, MissionDockVisualState>();
  for (const mission of objective.missions) {
    const state = base.get(mission.id) ?? "blocked";
    if (state === "ready") {
      const ownerFailed = mission.member
        ? membersById.get(mission.member)?.outcome === "failed"
        : objective.commander.outcome === "failed";
      if (ownerFailed) {
        states.set(mission.id, "error");
        continue;
      }
    }
    states.set(mission.id, state);
  }
  return states;
}
