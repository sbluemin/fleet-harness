import type { AgentCliId } from "./types.js";

export interface AgentCliMetadata {
  readonly id: AgentCliId;
  readonly label: string;
}

const LABELS: Record<AgentCliId, string> = {
  claude: "Claude",
};

export function getAgentCliIds(): AgentCliId[] {
  return Object.keys(LABELS) as AgentCliId[];
}

export function getAgentCliMetadata(ids: readonly AgentCliId[] = getAgentCliIds()): AgentCliMetadata[] {
  return ids.map((id) => ({
    id,
    label: LABELS[id],
  }));
}
