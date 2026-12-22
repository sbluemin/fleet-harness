import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ADMIRAL_API_PATHS,
  areAdmiralStylesEqual,
  DEFAULT_ADMIRAL_STYLE,
  sanitizeAdmiralStyle,
  type AdmiralEvent,
  type AdmiralStarState,
  type AdmiralStateView,
  type AdmiralStyle,
  type AdmiralStyleResponse,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { AdmiralActivityPanel } from "../../../../features/admiral/client/admiral-activity-panel.js";
import { buildAdmiralAvatarHeaderConfig } from "../../../../features/admiral/client/admiral-context-rail.js";
import { AdmiralConversationBody } from "../../../../features/admiral/client/admiral-conversation.js";
import { collectAdmiralAskItems } from "../../../../features/admiral/client/admiral-decision-dock.js";
import {
  AdmiralNavigationContext,
  type AdmiralNavigationOverrides,
} from "../../../../features/admiral/client/admiral-nav-context.js";
import {
  ADMIRAL_SURFACE_ID,
  acknowledgeAdmiral,
  closeAdmiralRailDrawer,
  focusAdmiralAsk,
  openAdmiralConversation,
  useAdmiralSnapshot,
} from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { useObjectivePanelDrawerMode } from "../../../../features/commodore/client/commodore-objective-panel-store.js";
import { getGlobalSettingsStoreState, subscribe as subscribeSettings, useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { ContextRailHost } from "../../../../features/workspace/client/conversation/context-rail/rail.js";
import { ConversationAvatarHeader } from "../../../../features/workspace/client/conversation/conversation-avatar-header.js";
import { ConversationDockHost } from "../../../../features/workspace/client/conversation/conversation-dock-height.js";
import type { ContextRailScope } from "../../../../features/workspace/shared/context-rail.js";
import type { ServerStore } from "../runtime/server-store.js";
import "../../../../features/admiral/client/admiral.css";

interface AdmiralSummary {
  readonly star: AdmiralStarState;
  readonly style: AdmiralStyle;
  readonly asks: ReadonlySet<string>;
}

// Retain only switcher signals for other servers. The active conversation owns its transcript.
export function createAdmiralRoster(emit: () => void, select: (connectionId: string, openAsk: boolean) => void) {
  const summaries = new Map<ServerStore, AdmiralSummary>();
  const update = (store: ServerStore, state: AdmiralStateView) => {
    const current = summaries.get(store);
    if (!current || !state?.star || !Array.isArray(state.delegations)) return;
    const asks = new Set(collectAdmiralAskItems(state.delegations).map(item => item.delegation.id));
    const style = state.style !== undefined ? sanitizeAdmiralStyle(state.style, current.style) : current.style;
    summaries.set(store, { star: state.star.state, style, asks });
    emit();
  };
  const updateStyle = (store: ServerStore, style: AdmiralStyle) => {
    const current = summaries.get(store);
    if (!current || areAdmiralStylesEqual(current.style, style)) return;
    summaries.set(store, { ...current, style });
    emit();
  };
  const refresh = async (store: ServerStore) => {
    const previous = summaries.get(store);
    if (!previous || !store.isOpen()) return;
    try {
      const response = await store.request(ADMIRAL_API_PATHS.state, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      if (!response.ok) return;
      const state = await response.json() as AdmiralStateView;
      if (summaries.get(store) === previous) {
        update(store, state);
        if (state.style === undefined) {
          const styleBeforeFetch = summaries.get(store)?.style;
          try {
            const styleRes = await store.request(ADMIRAL_API_PATHS.style, {
              method: "GET", headers: { Accept: "application/json" },
            });
            if (styleRes.ok && styleBeforeFetch !== undefined && summaries.get(store)?.style === styleBeforeFetch) {
              const stylePayload = await styleRes.json() as Partial<AdmiralStyleResponse>;
              if (stylePayload?.style) {
                updateStyle(store, sanitizeAdmiralStyle(stylePayload.style));
              }
            }
          } catch {
            // Fall back to default style when style endpoint is unavailable.
          }
        }
      }
    } catch {
      // Retry on reconnect. An unavailable server must not block the other switcher entries.
    }
  };
  return {
    select,
    get: (store: ServerStore) => summaries.get(store),
    watch(store: ServerStore, hasConversation: () => boolean) {
      const sync = () => {
        const enabled = getGlobalSettingsStoreState(store).state?.experiments.admiral === true;
        if (enabled === summaries.has(store)) return;
        if (enabled) {
          summaries.set(store, { star: "idle", style: DEFAULT_ADMIRAL_STYLE, asks: new Set() });
          if (!hasConversation()) void refresh(store);
        } else {
          summaries.delete(store);
        }
        emit();
      };
      const off = subscribeSettings(sync, store);
      sync();
      return () => {
        off();
        summaries.delete(store);
      };
    },
    refresh,
    update,
    updateStyle,
    event(store: ServerStore, payload: unknown) {
      const summary = summaries.get(store);
      if (!summary || !payload || typeof payload !== "object") return;
      const event = payload as AdmiralEvent;
      if (event.op === "state") return update(store, event.state);
      if (event.op === "style") {
        const style = sanitizeAdmiralStyle(event.style, summary.style);
        return updateStyle(store, style);
      }
      if (!("star" in event) || !event.star) return;
      const asks = new Set(summary.asks);
      if (event.op === "delegation") {
        const delegation = event.delegation;
        if (delegation.excludedAt === undefined && delegation.openAsks?.length) asks.add(delegation.id);
        else asks.delete(delegation.id);
      }
      if (event.op === "tasks") {
        // Archived tasks leave the list, so their questions stop signalling here too.
        const listed = new Set(event.tasks.flatMap((task) => task.delegationIds));
        for (const id of asks) if (!listed.has(id)) asks.delete(id);
      }
      summaries.set(store, { star: event.star.state, style: summary.style, asks });
      emit();
    },
  };
}

const ADMIRAL_RAIL_SCOPE: ContextRailScope = {
  kind: "surface",
  surfaceId: ADMIRAL_SURFACE_ID,
  params: {},
};

export interface CompanionAdmiralChatProps {
  readonly language: AdmiralLanguage;
  readonly switcher?: ReactNode;
  readonly onSelect: (id: string, label: string | null) => void;
  readonly onOpenObjective: (objectiveId: string, commodoreId?: string | null) => void;
  readonly onOpenTaskforce?: (taskforceId: string) => void;
  /** 입안 무대는 콘솔 본 창에만 있다. 본 창을 열고 쓰던 초안을 넘긴다. */
  readonly onOpenPlanning?: (() => void) | undefined;
  readonly askNonce: number;
}

function CompanionAdmiralStageContent({
  language,
  enabled,
  switcher,
  onSelect,
  onOpenObjective,
  onOpenTaskforce,
  onOpenPlanning,
  askNonce,
}: CompanionAdmiralChatProps & { readonly enabled: boolean }) {
  const snap = useAdmiralSnapshot();
  const settings = useGlobalSettingsStore();
  const t = getAdmiralT(language);
  const { isDrawer: isDrawerViewport } = useObjectivePanelDrawerMode();
  const focused = useRef(0);
  const branches = snap.state?.delegations;
  const drawerOpen = enabled && isDrawerViewport && snap.railDrawerOpen;

  useLayoutEffect(() => {
    if (enabled) openAdmiralConversation();
    return closeAdmiralRailDrawer;
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !askNonce || askNonce === focused.current || !branches) return;
    const first = collectAdmiralAskItems(branches)[0];
    if (!first) return;
    focused.current = askNonce;
    closeAdmiralRailDrawer();
    focusAdmiralAsk(first.delegation.id, first.ask.id);
  }, [askNonce, branches, enabled]);

  useEffect(() => {
    if (enabled && snap.state?.star.state === "complete") void acknowledgeAdmiral();
  }, [enabled, snap.state?.star.state]);

  const avatarHeaderConfig = enabled ? buildAdmiralAvatarHeaderConfig(snap, language) : null;
  const title = t("admiral.name");

  const navOverrides = useMemo<AdmiralNavigationOverrides>(() => ({
    openCommodore: (commodoreId, options) => {
      if (options?.objectiveId) {
        onOpenObjective(options.objectiveId, commodoreId);
        return;
      }
      const delegation = snap.state?.delegations.find((row) => row.commodoreId === commodoreId);
      onSelect(commodoreId, delegation?.commodoreAlias ?? null);
    },
    openObjective: (objectiveId, commodoreId) => {
      onOpenObjective(objectiveId, commodoreId);
    },
    ...(onOpenTaskforce ? { openTaskforce: onOpenTaskforce } : {}),
    ...(onOpenPlanning ? { openPlanning: onOpenPlanning } : {}),
  }), [onSelect, onOpenObjective, onOpenTaskforce, onOpenPlanning, snap.state?.delegations]);

  return (
    <AdmiralNavigationContext.Provider value={navOverrides}>
      <div
        className={`companion-chat-body conversation-column companion-admiral${avatarHeaderConfig ? " has-avatar-header" : ""}${drawerOpen ? " is-drawer-open" : ""}`}
      >
        {switcher}
        {avatarHeaderConfig ? (
          <div
            className="conversation-pill-row companion-chat-pill-row"
            inert={drawerOpen || undefined}
            aria-hidden={drawerOpen || undefined}
          >
            <ConversationAvatarHeader
              config={avatarHeaderConfig}
              title={title}
              takeover={null}
            />
          </div>
        ) : null}
        <ContextRailHost
          scope={ADMIRAL_RAIL_SCOPE}
          headerSessionId={avatarHeaderConfig?.context?.id}
          hidden={!enabled || !snap.installed}
        >
          <div className="conversation-body is-surface">
            {enabled && snap.installed ? (
              <AdmiralConversationBody quickAnswersWhenExpanded language={language} />
            ) : (
              <p className="companion-chat-empty" role="status">
                {settings.loadStatus === "pending"
                  ? t("admiral.rail.loadingMore")
                  : language === "ko"
                    ? "이 서버에서 제독을 사용할 수 없습니다."
                    : "Admiral is unavailable on this server."}
              </p>
            )}
          </div>
        </ContextRailHost>
      </div>
      {enabled && snap.installed ? <AdmiralActivityPanel language={language} /> : null}
    </AdmiralNavigationContext.Provider>
  );
}

export function CompanionAdmiralChat(props: CompanionAdmiralChatProps) {
  const settings = useGlobalSettingsStore();
  const enabled = settings.state?.experiments.admiral === true;
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);

  return (
    <div
      ref={setStageEl}
      className={`conversation-stage companion-admiral-stage${enabled ? " has-side-panel" : ""}`}
    >
      <ConversationDockHost.Provider value={stageEl}>
        <CompanionAdmiralStageContent {...props} enabled={enabled} />
      </ConversationDockHost.Provider>
    </div>
  );
}
