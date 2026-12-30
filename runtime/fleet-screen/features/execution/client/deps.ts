import type { ClientConversationCapability } from "../../workbench/shared/conversation-surfaces.js";
import type { ClientExperimentsCapability } from "../../settings/shared/client-ports.js";
export interface ExecutionClientDeps {
  readonly experiments: ClientExperimentsCapability;
  readonly conversation?: ClientConversationCapability;
}
