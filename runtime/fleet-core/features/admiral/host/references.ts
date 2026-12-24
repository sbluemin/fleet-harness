import type { CommodoreMessageReference, CommodoreMessageReferenceInput } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { resolveMessageReferences } from "../../commodore/host/message-references.js";
import { messagePromptText } from "../../commodore/host/prompt.js";
import type { ComposerTools } from "../../execution/host/composer-tools.js";
import { isClearedTask } from "./memory-search.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "./ports.js";
import type { AdmiralStore } from "./store.js";

export interface AdmiralReferencePorts {
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly composerTools?: ComposerTools;
}

export function resolveAdmiralMessage(deps: AdmiralReferencePorts & { readonly store: AdmiralStore }, text: string, references: readonly CommodoreMessageReferenceInput[]) {
  const peers = references.some((ref) => typeof ref !== "string" && (ref.kind === "commodore" || ref.kind === "peerObjective"))
    ? deps.commodores.listCommodores() : [];
  const taskforces = references.some((ref) => typeof ref !== "string" && ref.kind === "taskforce")
    ? deps.commodores.listTaskforces?.() ?? [] : [];
  const objectives = references.some((ref) => typeof ref !== "string" && ref.kind === "peerObjective")
    ? deps.objectives.listObjectives() : [];
  return resolveMessageReferences(text, references, {
    commodoreId: null,
    composerTools: deps.composerTools,
    peer(id) {
      const peer = peers.find((row) => row.commodoreId === id);
      return peer && { title: peer.alias ?? peer.label, available: peer.acceptsMessage };
    },
    taskforce(id) {
      const room = taskforces.find((row) => row.taskforceId === id);
      return room ? { title: room.name } : null;
    },
    objective(id) {
      const item = objectives.find((row) => row.objectiveId === id);
      return item ? { id, title: item.title, commodoreId: item.commodoreId } : null;
    },
    operation(id) {
      const task = deps.store.getTask(id);
      // 도구가 찾지 못하는 작전은 멘션도 받지 않는다.
      return task && !isClearedTask(task, new Map(deps.store.listDelegations().map((item) => [item.id, item])), deps.store.readState())
        ? { title: task.title, emoji: task.emoji } : null;
    },
    plugin: (id) => deps.commodores.resolveGlobalPlugin?.(id)?.label ?? null,
  });
}

export function admiralMessagePrompt(text: string, references?: readonly CommodoreMessageReference[]): string {
  return messagePromptText({ text, references }, "admiral");
}
