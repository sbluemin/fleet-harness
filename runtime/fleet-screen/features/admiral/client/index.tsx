import { ADMIRAL_BROWSER_SCOPE_ID } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { ConversationSurfaceDescriptor } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import { isCurrentObjectivePanelDrawerLayout } from "../../commodore/client/commodore-objective-panel-store.js";
import { AdmiralActivityPanel } from "./admiral-activity-panel.js";
import { buildAdmiralAvatarHeaderConfig, registerAdmiralContextRail } from "./admiral-context-rail.js";
import { AdmiralConversationBody } from "./admiral-conversation.js";
import { AdmiralSidebarEntry } from "./admiral-sidebar-entry.js";
import {
  ADMIRAL_SURFACE_ID,
  hasVisibleAdmiralTranscript,
  installAdmiralState,
  isAdmiralExperimentEnabled,
  openAdmiralConversation,
  readAdmiralSnapshot,
  subscribeAdmiral,
} from "./admiral-state.js";
import { getAdmiralT } from "./i18n.js";
import "./admiral.css";

export { ADMIRAL_SURFACE_ID, isAdmiralExperimentEnabled, openAdmiralConversation, useAdmiralExperimentEnabled } from "./admiral-state.js";
export { AdmiralAvatar } from "./admiral-avatar.js";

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
  readonly open: () => boolean;
}

const admiralConversationSurface: ConversationSurfaceDescriptor = {
  id: ADMIRAL_SURFACE_ID,
  title: (ctx) => getAdmiralT(ctx.language)("admiral.name"),
  // 첫 화면은 가운데 아바타가 제독을 소개한다 — 머리 칩은 대화가 시작되어 아바타가 위로 오를 때 선다.
  headerHidden: () => !hasVisibleAdmiralTranscript(readAdmiralSnapshot()),
  avatarHeader: (ctx) => buildAdmiralAvatarHeaderConfig(readAdmiralSnapshot(), ctx.language),
  sessionBrowser: () => ({ scopeId: ADMIRAL_BROWSER_SCOPE_ID }),
  subscribe: subscribeAdmiral,
  render: (ctx) => <AdmiralConversationBody language={ctx.language} />,
  sidePanel: (ctx) => <AdmiralActivityPanel language={ctx.language} />,
  sidePanelOpen: () => !isCurrentObjectivePanelDrawerLayout() && readAdmiralSnapshot().railOpen,
};

export function createAdmiralClient(): AdmiralClient {
  const descriptor: ClientFeatureDescriptor = {
    id: ADMIRAL_PLUGIN_ID,
    sidebarTopEntries: [
      {
        id: "admiral-entry",
        placement: "before-commodores",
        render: ({ compact }) => <AdmiralSidebarEntry compact={compact} />,
      },
    ],
    conversationSurfaces: [admiralConversationSurface],
  };

  return {
    descriptor,
    install: (deps) => {
      const offState = installAdmiralState(deps);
      const offRail = registerAdmiralContextRail();
      return () => {
        offRail();
        offState();
      };
    },
    isEnabled: isAdmiralExperimentEnabled,
    open: openAdmiralConversation,
  };
}
