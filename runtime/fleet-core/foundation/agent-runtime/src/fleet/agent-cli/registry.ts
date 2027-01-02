import type { AgentCliId } from "./types.js";

export interface AgentCliMetadata {
  readonly id: AgentCliId;
  readonly label: string;
}

const LABELS: Record<AgentCliId, string> = {
  claude: "Claude",
};


export function parseAgentCliId(value: string | undefined): AgentCliId | undefined {
  return parseEnvCliId(value);
}


export function getAgentCliIds(): AgentCliId[] {
  return Object.keys(LABELS) as AgentCliId[];
}

export function getAgentCliMetadata(ids: readonly AgentCliId[] = getAgentCliIds()): AgentCliMetadata[] {
  return ids.map((id) => ({
    id,
    label: LABELS[id],
  }));
}

function parseEnvCliId(value: string | undefined): AgentCliId | undefined {
  if (!value) {
    return undefined;
  }

  if (value === "claude-gateway" || value === "claude-native") return "claude";

  if (Object.hasOwn(LABELS, value)) {
    return value as AgentCliId;
  }

  throw new Error(`Unsupported agent CLI "${value}". Expected one of: ${getAgentCliIds().join(", ")}`);
}
