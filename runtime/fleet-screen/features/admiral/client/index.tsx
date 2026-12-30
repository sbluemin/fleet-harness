import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import { registerAdmiralContextRail } from "./admiral-context-rail.js";
import { installAdmiralState } from "./admiral-state.js";
import "./admiral.css";

export { openAdmiralConversation } from "./admiral-state.js";
export { AdmiralAvatar } from "./admiral-avatar.js";

export interface AdmiralInstallDeps {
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
