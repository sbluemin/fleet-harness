import { ADMIRAL_BROWSER_SCOPE_ID } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { ConversationSurfaceDescriptor } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import { CHROME_DISCONNECTED_CODE } from "../../browser/client/fleet-chrome-recovery.js";
import { isCurrentObjectivePanelDrawerLayout } from "../../commodore/client/commodore-objective-panel-store.js";
import { AdmiralActivityPanel } from "./admiral-activity-panel.js";
import { AdmiralAvatar } from "./admiral-avatar.js";
import { admiralContextSession, registerAdmiralContextRail } from "./admiral-context-rail.js";
import { AdmiralConversationBody } from "./admiral-conversation.js";
import { AdmiralSidebarEntry } from "./admiral-sidebar-entry.js";
import {
  ADMIRAL_SURFACE_ID,
  installAdmiralState,
  isAdmiralExperimentEnabled,
  openAdmiralConversation,
  readAdmiralSnapshot,
  subscribeAdmiral,
  type AdmiralClientSnapshot,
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

function hasVisibleAdmiralTranscript(snap: AdmiralClientSnapshot): boolean {
  if (snap.live.text) return true;
  return snap.transcript.some((entry) => {
    if (entry.kind === "message" || entry.kind === "delegation") return true;
    if (entry.kind === "text") return entry.text.trim().length > 0;
    if (entry.kind === "result") return entry.outcome === "error" || entry.outcome === "cancelled";
    if (entry.kind === "tool") return entry.ok === false && entry.error === CHROME_DISCONNECTED_CODE;
    return false;
  });
}

const admiralConversationSurface: ConversationSurfaceDescriptor = {
  id: ADMIRAL_SURFACE_ID,
  title: (ctx) => getAdmiralT(ctx.language)("admiral.name"),
  avatarHeader: (ctx) => {
    const snap = readAdmiralSnapshot();
    if (!hasVisibleAdmiralTranscript(snap)) return null;
    const state = snap.state;
    const starState = state?.star.state ?? "idle";
    const attentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";
    const name = getAdmiralT(ctx.language)("admiral.name");
    return {
      context: admiralContextSession(name, state?.run.context, ctx.language),
      stage: (
        <AdmiralAvatar
          state={starState}
          activity={state?.run.step ?? null}
          attentionTone={attentionTone}
          size={80}
          decorative
          testId="admiral-header-avatar"
        />
      ),
    };
  },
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
