import type { ClientRailCapability } from "../../workbench/shared/navigation-ports.js";
import type { ClientConsoleStateCapability } from "../../workbench/shared/console-state.js";
import type { ClientConversationCapability } from "../../workbench/shared/conversation-surfaces.js";
import type { ClientObjectiveRecordsCapability } from "../../execution/shared/client-contract.js";
export interface ObjectivesClientDeps {
  readonly consoleState: ClientConsoleStateCapability;
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
  readonly rail: ClientRailCapability;
  readonly conversation?: ClientConversationCapability;
}
