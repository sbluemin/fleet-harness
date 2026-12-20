import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ADMIRAL_API_PATHS,
  areAdmiralStylesEqual,
  DEFAULT_ADMIRAL_STYLE,
  sanitizeAdmiralStyle,
  type AdmiralEvent,
  type AdmiralDelegation,
  type AdmiralStarState,
  type AdmiralStateView,
  type AdmiralStyle,
  type AdmiralStyleResponse,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { ConversationPosition } from "@fleet-console/protocol/desktop/companion-resume";
import { AdmiralConversationBody } from "../../../../features/admiral/client/admiral-conversation.js";
import { collectAdmiralAskItems } from "../../../../features/admiral/client/admiral-decision-dock.js";
import {
  acknowledgeAdmiral,
  closeAdmiralRailDrawer,
  focusAdmiralAsk,
  openAdmiralConversation,
  setAdmiralRailOpen,
  useAdmiralSnapshot,
} from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { delegationObjectives, delegationRecoveryStatus } from "../../../../features/admiral/client/openui-ports.js";
import { COMPACT_STATUS_CHIP_KEY, objectiveSummaryChipTone } from "../../../../features/objectives/client/objective-status-chip.js";
import { getT as getConsoleT } from "../i18n/index.js";
import { getGlobalSettingsStoreState, subscribe as subscribeSettings, useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { ConversationDockHost } from "../../../../features/workspace/client/conversation/conversation-dock-height.js";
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

function DelegationBranch({ branch, branches, language, onSelect }: {
  readonly branch: AdmiralDelegation;
  readonly branches: readonly AdmiralDelegation[];
  readonly language: AdmiralLanguage;
  readonly onSelect: (id: string, label: string) => void;
}) {
  const t = getAdmiralT(language);
  const consoleT = getConsoleT(language);
  const objectives = delegationObjectives(branch);
  const asks = branch.excludedAt === undefined ? branch.openAsks : undefined;
  const status = branch.excludedAt !== undefined ? "excluded"
    : delegationRecoveryStatus(branch, (id) => branches.find((row) => row.id === id)) ?? branch.status;
  return (
    <li className="companion-admiral-branch">
      <div className="companion-admiral-line">
        <strong>{branch.commodoreAlias}</strong>
        <span data-attention={branch.needsAttention}>{t(`admiral.status.${status}`)}</span>
      </div>
      <p>{branch.summary || branch.request}</p>
      {objectives.map(objective => (
        <div className="companion-admiral-line" key={objective.objectiveId}>
          <span>{objective.title || objective.objectiveId}</span>
          <span>{[
            objective.status && consoleT(COMPACT_STATUS_CHIP_KEY[objectiveSummaryChipTone(objective)]),
            objective.missionsTotal ? t("admiral.rail.missionProgress", { done: objective.missionsDone ?? 0, total: objective.missionsTotal }) : null,
          ].filter(Boolean).join(" · ")}</span>
        </div>
      ))}
      {!objectives.length && branch.objectiveTitle && <p>{branch.objectiveTitle}</p>}
      {asks?.map(ask => (
        <button key={ask.id} type="button" data-attention="true" onClick={() => {
          closeAdmiralRailDrawer();
          focusAdmiralAsk(branch.id, ask.id);
        }}>? {ask.questions[0]?.text || ask.reason}</button>
      ))}
      <div className="companion-admiral-actions">
        <button type="button" onClick={() => {
          closeAdmiralRailDrawer();
          onSelect(branch.commodoreId, branch.commodoreAlias);
        }}>{t("admiral.rail.action.openCommodore")}</button>
      </div>
    </li>
  );
}

export function CompanionAdmiralChat({ language, switcher, onSelect, onConsole, askNonce, readingPosition }: {
  readonly language: AdmiralLanguage;
  readonly switcher: ReactNode;
  readonly onSelect: (id: string, label: string) => void;
  readonly onConsole?: () => void;
  readonly askNonce: number;
  readonly readingPosition?: ConversationPosition;
}) {
  const snap = useAdmiralSnapshot();
  const settings = useGlobalSettingsStore();
  const enabled = settings.state?.experiments.admiral === true;
  const t = getAdmiralT(language);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const focused = useRef(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const drawer = enabled && snap.railDrawerOpen;
  const branches = snap.state?.delegations;
  const dismiss = () => {
    closeAdmiralRailDrawer();
    toggle.current?.focus();
  };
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
  useEffect(() => {
    if (!drawer) return;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  return (
    <div className="companion-chat-body conversation-column companion-admiral">
      <header className="companion-chat-head" inert={drawer}>
        {switcher}
        {enabled && <button type="button" ref={toggle} aria-expanded={drawer}
          onClick={() => setAdmiralRailOpen(true, true)}>{t("admiral.rail.title")}</button>}
        {onConsole && <button type="button" onClick={onConsole}>
          {language === "ko" ? "콘솔에서 이어 보기" : "Continue in Console"}
        </button>}
      </header>
      <div ref={setHost} className="companion-conversation-dock-host" inert={drawer}>
        <ConversationDockHost.Provider value={host}>
          <div className="conversation-body is-surface">
            {enabled && snap.installed
              ? <AdmiralConversationBody quickAnswersWhenExpanded language={language} readingPosition={readingPosition} />
              : <p className="companion-chat-empty" role="status">{settings.loadStatus === "pending"
                ? t("admiral.rail.loadingMore")
                : language === "ko" ? "이 서버에서 제독을 사용할 수 없습니다." : "Admiral is unavailable on this server."}</p>}
          </div>
        </ConversationDockHost.Provider>
      </div>
      {drawer && (
        <div className="companion-admiral-backdrop" data-modal-open="true"
          onClick={event => { if (event.currentTarget === event.target) dismiss(); }}>
          <aside className="companion-admiral-drawer" role="dialog" aria-modal="true" aria-label={t("admiral.rail.title")}>
            <div className="companion-admiral-line">
              <strong>{t("admiral.rail.title")}</strong>
              <button type="button" ref={close} aria-label={t("admiral.rail.closeAria")} onClick={dismiss}>×</button>
            </div>
            {branches?.length ? <ul>{branches.map(branch => (
              <DelegationBranch key={branch.id} branch={branch} branches={branches} language={language} onSelect={onSelect} />
            ))}</ul> : <p>{t("admiral.edge.activityEmpty")}</p>}
          </aside>
        </div>
      )}
    </div>
  );
}
