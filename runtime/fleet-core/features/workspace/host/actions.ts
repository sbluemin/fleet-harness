import type { ObjectiveRecordsHost } from "../../objectives/host/records/ports.js";
import type { createObjectiveRecordsStore } from "../../objectives/host/records/objective-records-domain.js";
import type { createDeferredDeletionCoordinator } from "./deferred-deletion.js";
import type { ConsoleCaller } from "@fleet-console/protocol/features/execution/shared/control";
const OBJECTIVE_CLOSING_EVENT_CHANNEL = "objective:closing";
const OBJECTIVE_RENAMED_EVENT_CHANNEL = "objective:renamed";
const CONSOLE_REVEAL_EVENT_CHANNEL = "objective:reveal";

export interface ObjectiveRecordActions {
  close?(objectiveId: string, by?: ConsoleCaller): Promise<import("@fleet-console/protocol/features/objectives/shared/records/archive").ObjectiveArchiveReceipt | null> | { readonly deletionId: string; readonly undoUntil: string } | null;
  rename?(objectiveId: string, title: string): boolean;
  using?(): { readonly computer: string | null; readonly browser: readonly string[] };
  reveal?(objectiveId: string, reason: string, caller?: ConsoleCaller): void;
}

interface ObjectiveRecordActionDeps {
  readonly objectiveRecords: ReturnType<typeof createObjectiveRecordsStore>;
  readonly deletionCoordinator: ReturnType<typeof createDeferredDeletionCoordinator>;
  readonly archive?: (id: string) => Promise<import("@fleet-console/protocol/features/objectives/shared/records/archive").ObjectiveArchiveReceipt>;
  readonly listObjectiveUse: NonNullable<ObjectiveRecordActions["using"]>;
  readonly patchObjective: ObjectiveRecordsHost["patch"];
  readonly publishPluginEvent: (channel: string, payload: unknown) => void;
}
export function createObjectiveRecordActions(deps: ObjectiveRecordActionDeps): ObjectiveRecordActions {
  const { objectiveRecords, deletionCoordinator, listObjectiveUse, patchObjective, publishPluginEvent } = deps;
  return {
    using: listObjectiveUse,
    close: async (objectiveId, by) => {
      if (deletionCoordinator.hasPendingObjective(objectiveId)) return null;
      if (!deps.archive) throw new Error("capability_unavailable");
      const targetTitle = objectiveRecords.get(objectiveId)?.title ?? objectiveId;
      const caller = by?.kind === "objectiveRecord" ? { ...by, title: objectiveRecords.get(by.objectiveId)?.title ?? by.objectiveId } : by;
      const receipt = await deps.archive(objectiveId);
      publishPluginEvent(OBJECTIVE_CLOSING_EVENT_CHANNEL, { receipt, targetTitle, by: caller });
      return receipt;
    },
    rename: (objectiveId, title) => {
      const before = objectiveRecords.get(objectiveId);
      if (!before) return false;
      const node = patchObjective(objectiveId, { title });
      if (!node) return false;
      // 사람의 PATCH와 같은 rename 사건을 낸다 — 터미널 구독자가 표시명 출처를 갱신하도록.
      publishPluginEvent(OBJECTIVE_RENAMED_EVENT_CHANNEL, { objectiveId: node.id, pluginId: null, type: "agent", title: node.title, previousTitle: before.title });
      return true;
    },
    reveal: (objectiveId, reason, caller) => {
      publishPluginEvent(CONSOLE_REVEAL_EVENT_CHANNEL, { objectiveId, reason, caller, at: Date.now() });
    },
  };
}
