import type { ClientConversationCapability } from "../../../../features/workbench/shared/conversation-surfaces.js";
import type { ClientModelsCapability } from "../../../../features/models/shared/model-ports.js";
import type { ClientConsoleEventsCapability } from "../../../../features/workbench/shared/navigation-ports.js";
import type { ClientRailCapability } from "../../../../features/workbench/shared/navigation-ports.js";
import type { ClientConsoleStateCapability } from "../../../../features/workbench/shared/console-state.js";
import type { ClientObjectiveRecordsCapability } from "../../../../features/execution/shared/client-contract.js";
import type { ClientLifecycleCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientNavigateCapability } from "../../../../features/workbench/shared/navigation.js";
import type { ClientTheaterInboxCapability } from "../../../../features/commodore/shared/theater-inbox.js";
import type { ClientAgentChatCapability } from "../../../../features/execution/shared/chat-renderer.js";
export interface ConsoleClientCapabilities {
  readonly navigate: ClientNavigateCapability;
  readonly api: ClientApiCapability;
  readonly lifecycle: ClientLifecycleCapability;
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
  readonly consoleState: ClientConsoleStateCapability;
  readonly rail: ClientRailCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly models: ClientModelsCapability;
  readonly chat: ClientAgentChatCapability;
  readonly theaterInbox?: ClientTheaterInboxCapability;
  readonly conversation: ClientConversationCapability;
}
