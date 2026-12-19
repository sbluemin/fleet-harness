import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { ConversationSurfaceDescriptor } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import { AdmiralActivityRail } from "./admiral-activity-rail.js";
import { AdmiralConversationBody } from "./admiral-conversation.js";
import { AdmiralSidebarEntry } from "./admiral-sidebar-entry.js";
import {
  ADMIRAL_SURFACE_ID,
  installAdmiralState,
  isAdmiralExperimentEnabled,
  openAdmiralConversation,
  readAdmiralSnapshot,
  subscribeAdmiral,
  type AdmiralSteerQuote,
} from "./admiral-state.js";
import { getAdmiralT } from "./i18n.js";
import "./admiral.css";

export { ADMIRAL_SURFACE_ID, isAdmiralExperimentEnabled, openAdmiralConversation, useAdmiralExperimentEnabled } from "./admiral-state.js";
export { AdmiralSingleEntryNotice } from "./admiral-single-entry-notice.js";
export { AdmiralStarMotif } from "./admiral-star-motif.js";

export const ADMIRAL_PLUGIN_ID = "admiral" as const;

export interface AdmiralInstallDeps {
  readonly api: ClientApiCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly models: ClientModelsCapability;
  readonly conversation?: ClientConversationCapability;
}

export interface AdmiralClient {
  readonly descriptor: ClientFeatureDescriptor;
  readonly install: (deps: AdmiralInstallDeps) => () => void;
  readonly isEnabled: () => boolean;
  readonly open: (steerQuote?: AdmiralSteerQuote | null) => boolean;
}

const admiralConversationSurface: ConversationSurfaceDescriptor = {
  id: ADMIRAL_SURFACE_ID,
  title: (ctx) => getAdmiralT(ctx.language)("admiral.name"),
  hideContextRail: () => true,
  subscribe: subscribeAdmiral,
  render: (ctx) => <AdmiralConversationBody language={ctx.language} />,
  sidePanel: (ctx) => <AdmiralActivityRail language={ctx.language} />,
  sidePanelOpen: () => readAdmiralSnapshot().railOpen,
};

export function createAdmiralClient(): AdmiralClient {
  const descriptor: ClientFeatureDescriptor = {
    id: ADMIRAL_PLUGIN_ID,
    sidebarTopEntries: [
      {
        id: "admiral-entry",
        render: ({ compact }) => <AdmiralSidebarEntry compact={compact} />,
      },
    ],
    conversationSurfaces: [admiralConversationSurface],
  };

  return {
    descriptor,
    install: (deps) => installAdmiralState(deps),
    isEnabled: isAdmiralExperimentEnabled,
    open: openAdmiralConversation,
  };
}
