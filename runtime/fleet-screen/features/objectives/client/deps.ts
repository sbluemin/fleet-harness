import type { ClientNavigateCapability } from "@fleet-console/protocol/features/workspace/shared/navigation";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientComposerCapability } from "@fleet-console/protocol/features/execution/shared/composer-ports";
import type { ClientConsoleEventsCapability, ClientExpandedSurfacesCapability, ClientNavigationCapability, ClientRailCapability } from "@fleet-console/protocol/features/workspace/shared/navigation-ports";
import type { ClientConsoleStateCapability } from "@fleet-console/protocol/features/workspace/shared/console-state";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientModelsCapability } from "../../ai-gateway/shared/model-ports.js";
import type { ClientNotificationsCapability } from "@fleet-console/protocol/features/execution/shared/notification-ports";
import type { ClientObjectiveRuntimeCapability, ClientObjectiveRecordsCapability } from "@fleet-console/protocol/features/execution/shared/client-contract";
import type { ClientPreferencesCapability } from "@fleet-console/protocol/features/settings/shared/client-ports";
export interface ObjectivesClientDeps {
  readonly api: ClientApiCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly consoleState: ClientConsoleStateCapability;
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
  readonly preferences: ClientPreferencesCapability;
  readonly runtime: ClientObjectiveRuntimeCapability;
  readonly rail: ClientRailCapability;
  readonly conversation?: ClientConversationCapability;
  readonly models: ClientModelsCapability;
  readonly navigate: ClientNavigateCapability;
  readonly navigation: ClientNavigationCapability;
  readonly composer: ClientComposerCapability;
  readonly surfaces: ClientExpandedSurfacesCapability;
  readonly notifications: ClientNotificationsCapability;
}
