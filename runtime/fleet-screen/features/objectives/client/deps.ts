import type { ClientNavigateCapability } from "../../workbench/shared/navigation.js";
import type { ClientComposerCapability } from "../../execution/shared/composer-ports.js";
import type { ClientConsoleEventsCapability, ClientExpandedSurfacesCapability, ClientNavigationCapability, ClientRailCapability } from "../../workbench/shared/navigation-ports.js";
import type { ClientConsoleStateCapability } from "../../workbench/shared/console-state.js";
import type { ClientConversationCapability } from "../../workbench/shared/conversation-surfaces.js";
import type { ClientNotificationsCapability } from "../../execution/shared/notification-ports.js";
import type { ClientObjectiveRuntimeCapability, ClientObjectiveRecordsCapability } from "../../execution/shared/client-contract.js";
import type { ClientPreferencesCapability } from "../../settings/shared/client-ports.js";
export interface ObjectivesClientDeps {
  readonly consoleState: ClientConsoleStateCapability;
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
  readonly preferences: ClientPreferencesCapability;
  readonly runtime: ClientObjectiveRuntimeCapability;
  readonly rail: ClientRailCapability;
  readonly conversation?: ClientConversationCapability;
  readonly navigate: ClientNavigateCapability;
  readonly navigation: ClientNavigationCapability;
  readonly composer: ClientComposerCapability;
  readonly surfaces: ClientExpandedSurfacesCapability;
  readonly notifications: ClientNotificationsCapability;
  readonly worldObjective?: {
    readonly isEnabled: () => boolean;
    readonly subscribeEnabled: (listener: () => void) => () => void;
    readonly openObjective: (commodoreId: string, objectiveId: string) => void;
  };
}
