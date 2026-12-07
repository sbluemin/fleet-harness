import { useEffect, useSyncExternalStore } from "react";

import type {
  WorldActorSpec,
  WorldCampaign,
  WorldCampaignsStateResponse,
  WorldCampaignSlot,
  WorldQuestApprovalSummary,
  WorldQuestBoardData,
  WorldQuestMissionSummary,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";

const EMPTY_STATE: WorldCampaignsStateResponse = {
  campaigns: [],
  playbooks: [],
  generatedAt: 0,
};

const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_READ = () => EMPTY_STATE;

export function useWorldCampaigns(
  deps?: TheWorldClientDeps | null,
  active = true,
): WorldCampaignsStateResponse {
  const subscribe = active ? (deps?.subscribeWorldCampaigns ?? NOOP_SUBSCRIBE) : NOOP_SUBSCRIBE;
  const read = deps?.readWorldCampaigns ?? EMPTY_READ;
  const state = useSyncExternalStore(subscribe, read, read);
  const ensure = deps?.ensureWorldCampaigns;

  useEffect(() => {
    if (active && ensure) {
      void ensure();
    }
  }, [active, ensure]);

  return state;
}

export type WorldCampaignSlotLiveStatus =
  | "draft"
  | "completed"
  | "approval"
  | "review"
  | "running"
  | "dormant";

export interface WorldCampaignSlotProgress {
  readonly slot: WorldCampaignSlot;
  readonly actor: WorldActorSpec | null;
  readonly commodoreName: string;
  readonly liveStatus: WorldCampaignSlotLiveStatus;
  readonly mission: WorldQuestMissionSummary | null;
  readonly pendingApproval: WorldQuestApprovalSummary | null;
  readonly isBottleneck: boolean;
}

export interface WorldCampaignSequentialGuidance {
  readonly kind: "ready-next" | "waiting-current" | "all-done";
  readonly doneStage: number;
  readonly currentStage: number;
  readonly nextStage: number | null;
  readonly nextCommodoreNames: readonly string[];
}

export interface WorldCampaignProgressSummary {
  readonly campaign: WorldCampaign;
  readonly slots: readonly WorldCampaignSlotProgress[];
  readonly totalCount: number;
  readonly doneCount: number;
  readonly approvalCount: number;
  readonly runningCount: number;
  readonly dormantCount: number;
  readonly progressPct: number;
  readonly bottleneckSlots: readonly WorldCampaignSlotProgress[];
  readonly sequentialGuidance: WorldCampaignSequentialGuidance | null;
  readonly linkedObjectiveIds: readonly string[];
  readonly completedObjectiveIds: readonly string[];
}

function approvalMatchesSlot(
  approval: WorldQuestApprovalSummary,
  slot: WorldCampaignSlot,
): boolean {
  if (slot.objectiveId && approval.objectiveId && approval.objectiveId === slot.objectiveId) {
    return true;
  }
  const approvalCommodoreId = approval.proposerId ?? approval.commodoreId ?? approval.targetId ?? null;
  return Boolean(approvalCommodoreId && approvalCommodoreId === slot.commodoreId);
}

export function computeCampaignProgress(
  campaign: WorldCampaign,
  questData: WorldQuestBoardData | undefined,
  actors: readonly WorldActorSpec[],
): WorldCampaignProgressSummary {
  const actorByCommodoreId = new Map<string, WorldActorSpec>();
  for (const actor of actors) {
    if (actor.role === "commodore" && actor.commodoreId) {
      actorByCommodoreId.set(actor.commodoreId, actor);
    }
  }

  const completedById = new Map<string, WorldQuestMissionSummary>();
  const reviewById = new Map<string, WorldQuestMissionSummary>();
  const activeById = new Map<string, WorldQuestMissionSummary>();
  const dormantById = new Map<string, WorldQuestMissionSummary>();

  for (const m of questData?.completedMissions ?? []) {
    if (m.objectiveId) completedById.set(m.objectiveId, m);
  }
  for (const m of questData?.reviewMissions ?? []) {
    if (m.objectiveId) reviewById.set(m.objectiveId, m);
  }
  for (const m of questData?.activeMissions ?? []) {
    if (m.objectiveId) activeById.set(m.objectiveId, m);
  }
  for (const m of questData?.dormantMissions ?? []) {
    if (m.objectiveId) dormantById.set(m.objectiveId, m);
  }

  const pendingApprovals = questData?.pendingApprovals ?? [];
  const openAskCommodoreIds = new Set<string>(
    (questData?.asks ?? []).map((ask) => ask.commodoreId).filter((id): id is string => Boolean(id)),
  );

  const slots: WorldCampaignSlotProgress[] = campaign.slots.map((slot) => {
    const actor = actorByCommodoreId.get(slot.commodoreId) ?? null;
    const commodoreName = actor?.name ?? slot.commodoreId;
    const matchedApproval = campaign.status === "active"
      ? (pendingApprovals.find((item) => approvalMatchesSlot(item, slot)) ?? null)
      : null;

    if (campaign.status === "draft" || !slot.objectiveId) {
      return {
        slot,
        actor,
        commodoreName,
        liveStatus: "draft",
        mission: null,
        pendingApproval: null,
        isBottleneck: false,
      };
    }

    const doneMission = completedById.get(slot.objectiveId) ?? null;
    if (doneMission || campaign.status === "completed") {
      return {
        slot,
        actor,
        commodoreName,
        liveStatus: "completed",
        mission: doneMission,
        pendingApproval: null,
        isBottleneck: false,
      };
    }

    const reviewMission = reviewById.get(slot.objectiveId) ?? null;
    const activeMission = activeById.get(slot.objectiveId) ?? null;
    const dormantMission = dormantById.get(slot.objectiveId) ?? null;

    if (matchedApproval) {
      return {
        slot,
        actor,
        commodoreName,
        liveStatus: "approval",
        mission: reviewMission ?? activeMission ?? dormantMission,
        pendingApproval: matchedApproval,
        isBottleneck: true,
      };
    }
    if (reviewMission) {
      return {
        slot,
        actor,
        commodoreName,
        liveStatus: "review",
        mission: reviewMission,
        pendingApproval: null,
        isBottleneck: true,
      };
    }
    if (activeMission) {
      const hasAsk = openAskCommodoreIds.has(slot.commodoreId);
      return {
        slot,
        actor,
        commodoreName,
        liveStatus: "running",
        mission: activeMission,
        pendingApproval: null,
        isBottleneck: hasAsk,
      };
    }
    return {
      slot,
      actor,
      commodoreName,
      liveStatus: "dormant",
      mission: dormantMission,
      pendingApproval: null,
      isBottleneck: false,
    };
  });

  const totalCount = slots.length;
  const doneCount = slots.filter((s) => s.liveStatus === "completed").length;
  const approvalCount = slots.filter((s) => s.liveStatus === "approval" || s.liveStatus === "review").length;
  const runningCount = slots.filter((s) => s.liveStatus === "running").length;
  const dormantCount = slots.filter((s) => s.liveStatus === "dormant" || s.liveStatus === "draft").length;
  const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
  const bottleneckSlots = slots.filter((s) => s.isBottleneck);

  let sequentialGuidance: WorldCampaignSequentialGuidance | null = null;
  if (campaign.executionMode === "sequential" && campaign.status === "active") {
    const stages = [...new Set(slots.map((s) => s.slot.stage))].sort((a, b) => a - b);
    if (stages.length > 1) {
      let highestDoneStage = 0;
      for (const stage of stages) {
        const inStage = slots.filter((s) => s.slot.stage === stage);
        if (inStage.length > 0 && inStage.every((s) => s.liveStatus === "completed")) {
          highestDoneStage = stage;
        } else {
          break;
        }
      }
      const nextStage = stages.find((stage) => stage > highestDoneStage) ?? null;
      if (nextStage === null) {
        sequentialGuidance = {
          kind: "all-done",
          doneStage: highestDoneStage,
          currentStage: highestDoneStage,
          nextStage: null,
          nextCommodoreNames: [],
        };
      } else if (highestDoneStage > 0) {
        const nextNames = slots
          .filter((s) => s.slot.stage === nextStage)
          .map((s) => s.commodoreName);
        sequentialGuidance = {
          kind: "ready-next",
          doneStage: highestDoneStage,
          currentStage: nextStage,
          nextStage,
          nextCommodoreNames: nextNames,
        };
      } else {
        const currentStage = stages[0]!;
        const upcomingStage = stages[1] ?? null;
        sequentialGuidance = {
          kind: "waiting-current",
          doneStage: 0,
          currentStage,
          nextStage: upcomingStage,
          nextCommodoreNames: upcomingStage
            ? slots.filter((s) => s.slot.stage === upcomingStage).map((s) => s.commodoreName)
            : [],
        };
      }
    }
  }

  const linkedObjectiveIds = slots
    .map((s) => s.slot.objectiveId)
    .filter((id): id is string => Boolean(id));
  const completedObjectiveIds = slots
    .filter((s) => s.liveStatus === "completed" && Boolean(s.slot.objectiveId))
    .map((s) => s.slot.objectiveId!);

  return {
    campaign,
    slots,
    totalCount,
    doneCount,
    approvalCount,
    runningCount,
    dormantCount,
    progressPct,
    bottleneckSlots,
    sequentialGuidance,
    linkedObjectiveIds,
    completedObjectiveIds,
  };
}
