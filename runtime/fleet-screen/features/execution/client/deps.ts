import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientConsoleEventsCapability } from "@fleet-console/protocol/features/workspace/shared/navigation-ports";
import type { ClientConsoleStateCapability } from "@fleet-console/protocol/features/workspace/shared/console-state";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientExperimentsCapability } from "@fleet-console/protocol/features/settings/shared/client-ports";
import type { ClientModelsCapability } from "../../ai-gateway/shared/model-ports.js";
import type { ClientNotificationsCapability } from "@fleet-console/protocol/features/execution/shared/notification-ports";
import type { ClientObjectiveRuntimeCapability, ClientObjectiveStatusDetailCapability, ClientObjectiveRecordsCapability } from "@fleet-console/protocol/features/execution/shared/client-contract";
export interface ExecutionClientDeps {
  readonly api: ClientApiCapability;
  readonly notifications: ClientNotificationsCapability;
  readonly consoleState: ClientConsoleStateCapability;
  readonly runtime: ClientObjectiveRuntimeCapability;
  readonly statusDetail: ClientObjectiveStatusDetailCapability;
  readonly experiments: ClientExperimentsCapability;
  readonly models?: ClientModelsCapability;
  readonly conversation?: ClientConversationCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
}
