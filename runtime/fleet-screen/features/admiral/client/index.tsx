import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientConsoleEventsCapability } from "../../workbench/shared/navigation-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import { registerAdmiralContextRail } from "./admiral-context-rail.js";
import { installAdmiralState } from "./admiral-state.js";
import "./admiral.css";

export { openAdmiralConversation } from "./admiral-state.js";
export { AdmiralAvatar } from "./admiral-avatar.js";

export interface AdmiralInstallDeps {
  readonly api: ClientApiCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly models: ClientModelsCapability;
}

export interface AdmiralClient {
  readonly install: (deps: AdmiralInstallDeps) => () => void;
}

export function createAdmiralClient(): AdmiralClient {
  return {
    install: (deps) => {
      const offState = installAdmiralState(deps);
      const offRail = registerAdmiralContextRail();
      return () => {
        offRail();
        offState();
      };
    },
  };
}
