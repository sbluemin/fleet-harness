import type { ClientConversationCapability } from "../../workbench/shared/conversation-surfaces.js";
export interface ExecutionClientDeps {
  readonly conversation: ClientConversationCapability;
}
