import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import { meetsRoleThreshold, MODEL_OPT_IN_EFFORTS, type ModelGuideRole, type ModelPoolRoleThresholds } from "@fleet-console/protocol/features/models/runtime/src/model-family";

import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { useFleetLead, useFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import { useChosenMachine } from "../../../core/client/src/runtime/machine-choice.js";
import { useShownMachineLabel } from "../../../core/client/src/runtime/machine-label.js";
import { MachineScope, useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useStageViewOpen } from "../../workbench/client/conversation/stage-view-store.js";
import { loadSystemPromptSettings, useSystemPromptSettingsStore, type ModelCatalogModel, type ModelCatalogProvider, type ModelProviderId } from "../../settings/client/execution-settings.js";
import { Select } from "../../settings/client/select.js";
import { getT as getCommodoreT, type CommodoreMessageKey } from "../../commodore/client/i18n/index.js";
import { useCommodoreRoster } from "../../commodore/client/commodore-state.js";
import { effortWord, qualifying, RankMark, type IntelligenceScores } from "../../commodore/client/commodore-intelligence.js";
import {
  detailIntelligenceNote,
  poolDropPosition,
  PoolIntelligence,
  ProviderMark,
  RoutingPoolExplainer,
  shortModelSubtitle,
  useRoutingPoolData,
  type PoolEntryView,
  type RoutingPoolData,
} from "../../commodore/client/commodore-routing-pool.js";
import { launchProviderCaption, launchProviderFromModelId } from "./components/launch-provider-glyphs.js";
import { MachineBody, MachineHeading, MachineList, MachineNeeds, MachineStage, useMachineNeedsLogin } from "./components/machine-list.js";
import { CliRuntimesPanel, CliRuntimesRecheck, useCliRuntimesTabSummary } from "./cli-runtimes-tab.js";
import { loadModelAuth, useModelAuthStore } from "./model-auth.js";
import { useCliAuth } from "../../quota/client/cli-auth.js";
import { useQuotaSummary } from "../../quota/client/summary-store.js";
import { ModelProviderList } from "./models-card.js";
import { getModelsT, readableError, type ModelsMessageKey } from "./i18n.js";
import { ModelsGlyph } from "./models-glyph.js";
import { getRequestedModelsSection, MODELS_STAGE_ID, openModelsPage, subscribeModelsSection, type ModelsPageSection } from "./models-page-nav.js";
import { useModelsPoolDrag } from "./models-pool-drag.js";
import type { Translate } from "@fleet-console/i18n";
import { StagePopup } from "../../commodore/client/stage-popup.js";
import "./models-page.css";
import "./models-pool-rows.css";

type CT = Translate<CommodoreMessageKey>;
type MT = Translate<ModelsMessageKey>;

/** 요청된 구역을 따라가는 탭 상태 — 열려 있는 동안 다른 곳에서 `openModelsPage("providers")`를 부르면 그 탭으로 옮긴다. */
function useModelsTab(): readonly [ModelsPageSection, (next: ModelsPageSection) => void] {
  const requested = useSyncExternalStore(subscribeModelsSection, getRequestedModelsSection, getRequestedModelsSection);
  const [tab, setTab] = useState<ModelsPageSection>(requested.section);
  const seen = useRef(requested.revision);
  useEffect(() => {
    if (seen.current === requested.revision) return;
    seen.current = requested.revision;
    setTab(requested.section);
  }, [requested]);
  return [tab, setTab];
}

/** 풀에 담긴 모델 수 — 사이드바 진입과 폰 행의 숫자. 설정 상태를 처음 붙을 때 한 번 읽는다. */
function usePoolCount(): number | null {
  const machine = useMachine();
  const settings = useSystemPromptSettingsStore();
  useEffect(() => {
    const controller = new AbortController();
    void loadSystemPromptSettings(controller.signal, machine);
    return () => controller.abort();
  }, [machine]);
  const state = settings.state;
  if (state === null) return null;
  const catalogIds = new Set(state.modelCatalog.providers.flatMap((provider) => provider.models.map((model) => model.id)));
  return (state.modelPool?.models ?? []).filter((entry) => catalogIds.has(entry.id) || launchProviderFromModelId(entry.id) !== null).length;
}

/* ── 사이드바 진입 ─────────────────────────────────────────────────────── */

/**
 * 사이드바 「플러그인」 바로 위의 「모델」 진입. 같은 문법(글리프·이름, 접힌 사이드바의 툴팁)이되 오른쪽 개수는 두지 않는다.
 * 머신이 여럿이면 로그인이 필요한 머신이 있다는 점만 둔다.
 */
export function ModelsSidebarEntry() {
  const t = getModelsT(useConsoleLocale());
  const ct = useT();
  const count = usePoolCount() ?? 0;
  const many = useFleetMachines().length > 1;
  const [need, setNeed] = useState(false);
  const open = useStageViewOpen(MODELS_STAGE_ID);
  const trigger = useRef<HTMLButtonElement>(null);
  const [tip, setTip] = useState<DOMRect | null>(null);
  const label = many ? [t("models.title"), need && ct("chrome.machines.loginDot")].filter(Boolean).join(" · ") : t("models.entryAria", { n: count });
  const showTip = () => setTip(trigger.current?.closest(".is-compact") ? trigger.current.getBoundingClientRect() : null);
  return <>
    {many ? <MachineNeeds useNeed={useMachineNeedsLogin} onChange={setNeed} /> : null}
    <button
      ref={trigger}
      type="button"
      className={`models-nav${open ? " is-active" : ""}`}
      aria-label={label}
      aria-current={open ? "page" : undefined}
      onClick={() => { setTip(null); openModelsPage(); }}
      onPointerEnter={showTip}
      onPointerLeave={() => setTip(null)}
      onFocus={showTip}
      onBlur={() => setTip(null)}
    >
      <ModelsGlyph className="models-nav-glyph" />
      <span className="models-nav-label">{t("models.title")}</span>
      {many && need ? <span className="machine-need-dot" aria-hidden="true" /> : null}
    </button>
    <PopupPortal open={Boolean(tip)} mode="passive">
      {tip ? <span className="models-nav-tip" role="tooltip" style={{ left: tip.right + 10, top: tip.top + tip.height / 2 }}>{label}</span> : null}
    </PopupPortal>
  </>;
}

/* ── 탭 머리 ───────────────────────────────────────────────────────────── */

function ModelsTabs({ t, tab, onTab, idBase, counts, needsLogin = false }: { readonly needsLogin?: boolean; readonly t: MT; readonly tab: ModelsPageSection; readonly onTab: (next: ModelsPageSection) => void; readonly idBase: string; readonly counts?: Record<ModelsPageSection, string> }) {
  const tabs: readonly { readonly id: ModelsPageSection; readonly label: string }[] = [
    { id: "pool", label: t("models.tab.pool") },
    { id: "providers", label: t("models.tab.providers") },
    { id: "runtimes", label: t("models.tab.runtimes") },
  ];
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  useEffect(() => {
    const activeTab = refs.current[tab];
    if (typeof activeTab?.scrollIntoView === "function") {
      activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [tab]);
  return (
    <div className="models-tabs" role="tablist" aria-label={t("models.tabsAria")}>
      {tabs.map((item, index) => (
        <button
          key={item.id}
          ref={(node) => { refs.current[item.id] = node; }}
          type="button"
          role="tab"
          id={`${idBase}-tab-${item.id}`}
          aria-controls={`${idBase}-panel-${item.id}`}
          aria-selected={tab === item.id}
          tabIndex={tab === item.id ? 0 : -1}
          className="models-tab"
          onClick={() => onTab(item.id)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            event.preventDefault();
            const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
            onTab(next.id);
            refs.current[next.id]?.focus();
          }}
        >
          {item.label}{counts && <span className="models-count">{counts[item.id]}</span>}
          {item.id === "providers" && needsLogin ? <span className="machine-need-dot" aria-hidden="true" /> : null}
        </button>
      ))}
    </div>
  );
}

/* ── 데스크톱 모델 화면 ────────────────────────────────────────────────── */

type PoolStatus = PoolEntryView["status"]["kind"] | "all";
type ProviderFilter = ModelProviderId | "all";

function matchesModel(query: string, provider: ModelProviderId, name: string, id: string) {
  const text = `${provider} ${launchProviderCaption(provider)} ${name} ${id}`.toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

/** 대화 스테이지 전체를 차지하는 모델 화면 — 사이드바 「모델」이 연다. 머신을 바꿔도 보던 탭은 그대로다. */
export function ModelsStage(): ReactNode {
  const t = getModelsT(useConsoleLocale());
  const [tab, setTab] = useModelsTab();
  return <MachineStage stage="models" title={t("models.title")}><MachineModels tab={tab} setTab={setTab} /></MachineStage>;
}

/** 추천을 보일 역할. 제독은 함대의 대표에만 있다. */
function useVisibleRoles(thresholds: ModelPoolRoleThresholds | null): readonly ModelGuideRole[] {
  const lead = useFleetLead() === useMachine();
  return lead && typeof thresholds?.admiral === "number" ? ADMIRAL_ROLES : DEFAULT_ROLES;
}

/** 고른 머신 하나의 라우팅 풀, 공급자 연결, CLI 런타임. */
function MachineModels({ tab, setTab }: { readonly tab: ModelsPageSection; readonly setTab: (next: ModelsPageSection) => void }): ReactNode {
  const locale = useConsoleLocale();
  const t = getModelsT(locale);
  const ct = getCommodoreT(locale);
  const machine = useShownMachineLabel(useMachine());
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, ct);
  const connected = useConnectedProviderCount(pool);
  const [poolQuery, setPoolQuery] = useState("");
  const [providerQuery, setProviderQuery] = useState("");
  const [runtimeQuery, setRuntimeQuery] = useState("");
  useEffect(() => {
    if (tab !== "providers") setProviderQuery("");
    if (tab !== "runtimes") setRuntimeQuery("");
  }, [tab]);
  const runtimes = useCliRuntimesTabSummary(t);
  const [provider, setProvider] = useState<ProviderFilter>("all");
  const [status, setStatus] = useState<PoolStatus>("all");
  const [roleFilter, setRoleFilter] = useState<ModelGuideRole | null>(null);
  const statuses: Record<PoolStatus, string> = {
    all: t("models.filterAll"), ok: t("models.usable"), rest: ct("commodore.pool.stateResting"), wait: ct("commodore.pool.stateWaiting"),
  };
  const thresholds = pool.thresholds;
  const visibleRoles = useVisibleRoles(thresholds);
  const activeRoleFilter = roleFilter && visibleRoles.includes(roleFilter) ? roleFilter : null;
  useEffect(() => {
    if (roleFilter !== null && !visibleRoles.includes(roleFilter)) {
      setRoleFilter(null);
    }
  }, [roleFilter, visibleRoles]);
  const activeRoleThreshold = activeRoleFilter && thresholds ? thresholds[activeRoleFilter] : undefined;
  const summary = [
    provider !== "all" && launchProviderCaption(provider),
    status !== "all" && statuses[status],
    activeRoleFilter && thresholds && roleLabel(t, activeRoleFilter, thresholds),
  ].filter(Boolean).join(" · ");
  const reset = () => { setProvider("all"); setStatus("all"); setRoleFilter(null); };
  const searchLabel = t(tab === "pool" ? "models.search" : tab === "providers" ? "models.searchProviders" : "runtimes.search");
  const query = tab === "pool" ? poolQuery : tab === "providers" ? providerQuery : runtimeQuery;
  const setQuery = tab === "pool" ? setPoolQuery : tab === "providers" ? setProviderQuery : setRuntimeQuery;
  const visible = pool.entries.filter((item) => (provider === "all" || item.provider === provider)
    && (status === "all" || item.status.kind === status)
    && (!activeRoleFilter || typeof activeRoleThreshold !== "number" || recommendedEfforts(item, activeRoleThreshold).length > 0)
    && matchesModel(poolQuery, item.provider, item.name, item.entry.id));
  const idBase = useId();
  const headingId = `${idBase}-title`;
  return (
    <section className="models-stage-inner" aria-labelledby={headingId}>
      <header className="models-stage-head">
        <div className="models-stage-head-main">
          <MachineHeading id={headingId} title={t("models.title")} />
        </div>
        <div className="models-tools">
          <label className="models-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
            <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
              onChange={(event) => setQuery(event.currentTarget.value)} />
          </label>
          <StagePopup triggerKey="routing" label={t("models.helpOpen")} icon="?" surfaceClass="models-help">
            {(close) => <>
              <button type="button" onClick={close}>{ct("commodore.pool.helpBack")}</button>
              <div className="commodore-pool-view"><RoutingPoolExplainer t={ct} entries={pool.entries} /></div>
              <p className="commodore-pool-ex-source">{t("models.picksHint")}</p>
              {pool.intelligenceIndex && <p className="commodore-pool-ex-source">{ct("commodore.intel.source", { name: pool.intelligenceIndex.name, date: pool.intelligenceIndex.observedAt })}</p>}
            </>}
          </StagePopup>
        </div>
      </header>
      <div className="models-toolbar">
        <ModelsTabs t={t} tab={tab} onTab={setTab} idBase={idBase} needsLogin={machine !== null && launchRoster?.length === 0} counts={{ pool: String(pool.entries.length), providers: `${connected}/${pool.providers.length}`, runtimes: runtimes.count }} />
        <div className="models-tools">
          {tab === "runtimes" ? <>
            {runtimes.summary && <span className="models-count">{runtimes.summary}</span>}
            <CliRuntimesRecheck t={t} />
          </> : null}
          {tab === "pool" && <>
            {summary && <button type="button" className="commodore-stage-summary" aria-label={`${t("models.reset")}: ${summary}`} onClick={reset}><span>{summary}</span> ×</button>}
            <StagePopup triggerKey="filter" label={t("models.filterAria")} icon={
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4"/></svg>
            }>
              {(close) => <>
                <strong>{t("models.provider")}</strong>
                <button type="button" aria-pressed={provider === "all"} onClick={() => setProvider("all")}>{t("models.filterAll")}</button>
                {pool.providers.filter((group) => pool.providerVisible(group.id) || pool.entries.some((item) => item.provider === group.id)).map(({ id }) => (
                  <button key={id} type="button" aria-pressed={provider === id} onClick={() => setProvider(id)}>{launchProviderCaption(id)}</button>
                ))}
                <strong>{t("models.status")}</strong>
                {(Object.keys(statuses) as PoolStatus[]).map((kind) => (
                  <button key={kind} type="button" aria-pressed={status === kind} onClick={() => setStatus(kind)}>{statuses[kind]}</button>
                ))}
                {thresholds && visibleRoles.map((role) => (
                  <button key={role} type="button" aria-pressed={activeRoleFilter === role} onClick={() => setRoleFilter(activeRoleFilter === role ? null : role)}>
                    {roleLabel(t, role, thresholds)}
                  </button>
                ))}
                <button type="button" onClick={() => { reset(); close(); }}>{t("models.reset")}</button>
              </>}
            </StagePopup>
          </>}
        </div>
      </div>
      <div key={tab} role="tabpanel" id={`${idBase}-panel-${tab}`} aria-labelledby={`${idBase}-tab-${tab}`} className="models-panel">
        {tab === "pool"
          ? <ModelsPoolView t={t} ct={ct} pool={pool} visible={visible} query={poolQuery} provider={provider} roles={visibleRoles} />
          : tab === "providers"
            ? <ModelProviderList stageSearch={providerQuery} title={t("models.providersHead")} note={`${t("models.providersNote")} ${t("models.providersUsage")}`} />
            : <CliRuntimesPanel query={runtimeQuery} />}
      </div>
    </section>
  );
}

/** 실제 연결(로그인·API 키 설정)이 확인된 공급자 수를 센다. 노출 여부(미상 허용)와 구분한다. */
function useConnectedProviderCount(pool: RoutingPoolData): string {
  const machine = useMachine();
  const { data: quota } = useQuotaSummary();
  const settings = useSystemPromptSettingsStore();
  const auth = useModelAuthStore();
  const agy = useCliAuth("antigravity");

  useEffect(() => {
    const controller = new AbortController();
    void loadModelAuth(controller.signal, machine);
    return () => controller.abort();
  }, [machine]);

  if (!quota && !settings.state && !auth.state) return "–";
  const count = pool.providers.filter((provider) => {
    const id = provider.id;
    const keyAuth = auth.state?.providers.find((entry) => entry.provider === id);
    if (keyAuth) return keyAuth.signedIn;
    const quotaStatus = quota?.providers[id]?.status;
    if (id === "antigravity") {
      if (agy.auth) return agy.auth.status === "signed_in";
      return quotaStatus === "ok" || quotaStatus === "stale";
    }
    const status = quotaStatus ?? (id === "codex" ? settings.state?.modelLogin.codex : null) ?? null;
    return status === "ok" || status === "stale";
  }).length;
  return String(count);
}

const DEFAULT_ROLES = ["overseer", "lead"] as const satisfies readonly ModelGuideRole[];
const ADMIRAL_ROLES = ["admiral", "overseer", "lead"] as const satisfies readonly ModelGuideRole[];

function roleLabel(t: MT, role: ModelGuideRole, thresholds: ModelPoolRoleThresholds) {
  const key = role === "admiral" ? "models.admiralPicks" : role === "overseer" ? "models.overseerPicks" : "models.leadPicks";
  return t(key, { n: thresholds[role] ?? 0 });
}

function recommendedEfforts(item: PoolEntryView, threshold: number) {
  return item.exposed.filter((level) => meetsRoleThreshold(item.scores[level], threshold));
}

function PoolRecommendations({ t, entries, thresholds, roles }: {
  readonly t: MT;
  readonly entries: readonly PoolEntryView[];
  readonly thresholds: ModelPoolRoleThresholds;
  readonly roles: readonly ModelGuideRole[];
}) {
  const activeRoles = roles.filter((role) => typeof thresholds[role] === "number");
  return (
    <div className={`models-recommendations${activeRoles.length === 3 ? " is-three-col" : ""}`}>
      {activeRoles.map((role) => {
        const threshold = thresholds[role]!;
        const picks = entries.flatMap((item) => {
          const levels = recommendedEfforts(item, threshold);
          return levels.length ? [{ item, levels }] : [];
        });
        return (
          <section key={role}>
            <h3><RankMark role={role} />{roleLabel(t, role, thresholds)}</h3>
            {picks.length ? (
              <ul>
                {picks.map(({ item, levels }) => (
                  <li key={item.entry.id}>
                    <b><ProviderMark provider={item.provider} />{item.name}</b>
                    <span>{levels.map((level) => effortWord(level)).join(" · ")}</span>
                  </li>
                ))}
              </ul>
            ) : <p>{t("models.noPicks")}</p>}
          </section>
        );
      })}
    </div>
  );
}

function ModelsPoolView({ t, ct, pool, visible, query, provider, roles, touch = false }: {
  readonly t: MT;
  readonly ct: CT;
  readonly pool: RoutingPoolData;
  readonly visible: readonly PoolEntryView[];
  readonly query: string;
  readonly provider: ProviderFilter;
  readonly roles: readonly ModelGuideRole[];
  /** 폰에서는 끌어 놓기가 없어 누르는 안내만 보인다. */
  readonly touch?: boolean;
}) {
  const [intelOpen, setIntelOpen] = useState(false);
  const intelId = useId();
  const [undo, setUndo] = useState<{ readonly text: string; readonly restore: () => void } | null>(null);
  const undoTimer = useRef<number | null>(null);
  useEffect(() => () => { if (undoTimer.current !== null) window.clearTimeout(undoTimer.current); }, []);
  const triggerUndo = useCallback((next: { readonly text: string; readonly restore: () => void }) => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    setUndo(next);
    undoTimer.current = window.setTimeout(() => { setUndo(null); undoTimer.current = null; }, 5000);
  }, []);
  const remove = useCallback((modelId: string) => pool.removeModel(modelId, triggerUndo, ct), [pool, triggerUndo, ct]);
  const poolCardRef = useRef<HTMLElement | null>(null);
  // Drag geometry counts only visible rows. Translate to the full pool before saving.
  const fullIndex = (index: number) => visible[index] ? pool.entries.indexOf(visible[index]) : pool.entries.length;
  const { drag, ghostRef, startPointerDrag, consumeSuppressedClick } = useModelsPoolDrag(
    poolCardRef,
    (group, model, index) => pool.addModel(group, model, fullIndex(index)),
  );
  const dropIndex = drag?.dropIndex == null ? null : poolDropPosition(visible, drag.group.id, drag.dropIndex).index;
  const waiting = pool.entries.filter((item) => item.status.kind === "wait");
  const hasPersistent = visible.some((item) => item.ladder.includes("persistent"));

  if (pool.loading) return <p className="models-note" role="status">{ct("commodore.pool.loading")}</p>;
  if (pool.unavailable) return <p className="models-note" role="alert">{ct("commodore.pool.unavailable")}</p>;

  return (
    <div className={`models-pool${drag ? " is-dragging" : ""}`}>
      {pool.error ? <p className="global-settings-error" role="alert">{readableError(t, pool.error)}</p> : null}
      {waiting.length > 0 && <div className="models-wait">
        <span>{t("models.waiting", { n: waiting.length, providers: [...new Set(waiting.map((item) => launchProviderCaption(item.provider)))].join(", ") })}</span>
        <button type="button" className="commodore-pool-link-btn" onClick={() => openModelsPage("providers")}>{ct("commodore.pool.detailWaitAction")}</button>
      </div>}
      <div className="models-grid">
        <div className="models-col">
          <section
            ref={poolCardRef}
            className={`models-pool-card${hasPersistent ? " has-persistent" : ""}`}
            aria-labelledby="models-pool-head"
          >
            <header className="models-section-head">
              <h2 id="models-pool-head">{t("models.poolHead")} <span className="models-count">{visible.length}</span></h2>
              {!touch && pool.priority.length > 0 && <span>{ct("commodore.pool.pin")} {pool.priority.map((id, i) => `${i + 1} ${launchProviderCaption(id)}`).join(" · ")}</span>}
            </header>
            {visible.length === 0 ? (
              <div className={`models-empty${dropIndex === 0 ? " is-drop-target" : ""}`}>
                <b>{pool.entries.length ? t("models.empty") : ct("commodore.pool.emptyTitle")}</b>
                <span>{t(touch ? "models.tapEmptyHint" : "models.dropHint")}</span>
              </div>
            ) : (
              <>
                <div className="models-pool-cols models-pool-legend" aria-hidden="true">
                  <span>{t("models.poolColModel")}</span>
                  <span className="models-pool-legend-center">{t("models.poolColEfforts")}</span>
                  <span className="models-pool-legend-center">{t("models.poolColSpeed")}</span>
                  <span />
                </div>
                <ul className="models-pool-list">
                  {visible.map((item, index) => (
                    <PoolRow
                      key={item.entry.id}
                      t={t}
                      ct={ct}
                      pool={pool}
                      item={item}
                      onRemove={remove}
                      dropBefore={dropIndex === index}
                      dropAfter={dropIndex === visible.length && index === visible.length - 1}
                    />
                  ))}
                </ul>
              </>
            )}
          </section>
          {pool.thresholds ? (
            <div className="models-intel-wrap">
              <button
                type="button"
                className="models-intel-toggle"
                aria-expanded={intelOpen}
                aria-controls={intelId}
                onClick={() => setIntelOpen((open) => !open)}
              >
                <span>{t(intelOpen ? "models.intelToggleClose" : "models.intelToggleOpen")}</span>
                <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" /></svg>
              </button>
              {intelOpen ? (
                <div id={intelId} className="models-intel">
                  <PoolIntelligence t={ct} entries={visible} leadThreshold={pool.thresholds.lead} showSpread interactive />
                  <PoolRecommendations t={t} entries={visible} thresholds={pool.thresholds} roles={roles} />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <ModelCatalog
          query={query}
          provider={provider}
          t={t}
          ct={ct}
          pool={pool}
          onRemove={remove}
          draggingModelId={drag?.model.id ?? null}
          onStartDrag={startPointerDrag}
          consumeSuppressedClick={consumeSuppressedClick}
        />
      </div>
      <PopupPortal open={Boolean(drag)} mode="passive">
        {drag ? (
          <div ref={ghostRef} className="models-drag-ghost" aria-hidden="true">
            <ProviderMark provider={drag.group.id} />
            <span className="models-drag-ghost-name">{drag.model.name}</span>
          </div>
        ) : null}
      </PopupPortal>
      {undo ? (
        <div className="commodore-pool-toast models-toast" role="status">
          <span>{undo.text}</span>
          <button type="button" onClick={() => { undo.restore(); setUndo(null); }}>{ct("commodore.pool.undo")}</button>
        </div>
      ) : null}
    </div>
  );
}

type PoolSpeed = "standard" | "fast" | "ultrafast";

function PoolSpeedControl({ t, ct, item, speed, disabled, onPick }: {
  readonly t: MT;
  readonly ct: CT;
  readonly item: PoolEntryView;
  readonly speed: PoolSpeed;
  readonly disabled: boolean;
  readonly onPick: (next: PoolSpeed) => void;
}) {
  const options: readonly { readonly value: PoolSpeed; readonly label: string }[] = [
    { value: "standard", label: ct("commodore.settings.speedStandard") },
    ...(item.fastSupported ? [{ value: "fast" as const, label: ct("commodore.settings.fast") }] : []),
    ...(item.ultrafastSupported ? [{ value: "ultrafast" as const, label: ct("commodore.settings.ultrafast") }] : []),
  ];
  const groupRef = useRef<HTMLDivElement | null>(null);
  const activeIndex = Math.max(0, options.findIndex((option) => option.value === speed));
  const activeSpeed = options[activeIndex]?.value ?? "standard";

  if (options.length <= 1) {
    return (
      <span className="models-pool-speed-default" title={t("models.speedStandardOnly")}>
        {ct("commodore.settings.speedStandard")}
      </span>
    );
  }

  if (options.length === 2) {
    const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const next = options[(activeIndex + (event.key === "ArrowRight" ? 1 : options.length - 1)) % options.length]!;
      onPick(next.value);
      groupRef.current?.querySelector<HTMLButtonElement>(`[data-speed="${next.value}"]`)?.focus();
    };
    return (
      <div
        ref={groupRef}
        className="models-slide"
        role="radiogroup"
        aria-label={t("models.speedGroupAria", { name: item.name })}
        onKeyDown={onKeyDown}
      >
        <span
          className="models-slide-marker"
          style={{
            width: `calc((100% - ${(options.length - 1) * 2}px) / ${options.length})`,
            transform: `translateX(calc(${activeIndex * 100}% + ${activeIndex * 2}px))`,
          }}
          aria-hidden="true"
        />
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            data-speed={option.value}
            aria-checked={activeSpeed === option.value}
            tabIndex={activeSpeed === option.value ? 0 : -1}
            disabled={disabled}
            onClick={() => onPick(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <Select
      className="models-speed3"
      compact
      disabled={disabled}
      label={t("models.speedMenuAria", { name: item.name })}
      value={activeSpeed}
      options={options}
      onChange={(next) => onPick(next as PoolSpeed)}
    />
  );
}

function PoolRow({ t, ct, pool, item, onRemove, dropBefore = false, dropAfter = false }: {
  readonly t: MT;
  readonly ct: CT;
  readonly pool: RoutingPoolData;
  readonly item: PoolEntryView;
  readonly onRemove: (modelId: string) => void;
  readonly dropBefore?: boolean;
  readonly dropAfter?: boolean;
}) {
  const lead = pool.thresholds?.lead ?? null;
  const exposed = item.entry.efforts ?? item.ladder;
  const subtitle = shortModelSubtitle(item.entry.id, ct, null);
  const providerCaption = launchProviderCaption(item.provider);
  const state = item.status.kind === "wait" ? ct("commodore.pool.stateWaiting") : item.status.kind === "rest" ? ct("commodore.pool.stateResting") : null;
  const note = lead !== null ? detailIntelligenceNote(ct, item, lead) : null;
  const speed: PoolSpeed = item.entry.speed ?? (item.entry.fast === true ? "fast" : "standard");
  return (
    <li tabIndex={-1} className={`models-pool-row is-${item.status.kind}${dropBefore ? " is-drop-before" : ""}${dropAfter ? " is-drop-after" : ""}`} data-pool-id={item.entry.id}>
      <div className="models-pool-cols">
        <div className="models-pool-name" title={note ?? undefined}>
          <ProviderMark provider={item.provider} />
          <div className="models-pool-name-body">
            <div className="models-pool-name-top">
              <b>{item.name}</b>
              {item.lead ? <RankMark role="lead" className="models-pool-rank" /> : null}
            </div>
            <small className="models-pool-subline">
              {state ? <span className={`commodore-pool-sdot is-${item.status.kind}`} aria-hidden="true" /> : null}
              <span>{state ? `${providerCaption} · ${state}` : subtitle ? `${providerCaption} · ${subtitle}` : providerCaption}</span>
            </small>
          </div>
        </div>
        <div className="models-pool-optins" role="group" aria-label={t("models.effortGroupAria", { name: item.name })}>
          {MODEL_OPT_IN_EFFORTS.map((level) => {
            if (level === "persistent" && !item.ladder.includes(level)) return null;
            const word = level.toUpperCase();
            if (!item.ladder.includes(level)) {
              return (
                <button
                  key={level}
                  type="button"
                  className="models-pool-opt is-na"
                  disabled
                  aria-label={t("models.effortUnsupportedAria", { name: item.name, effort: word })}
                >
                  —
                </button>
              );
            }
            const score = item.scores[level];
            const title = typeof score === "number"
              ? ct("commodore.intel.effortTitle", { effort: effortWord(level), n: score })
              : ct("commodore.intel.effortTitleNone", { effort: effortWord(level) });
            const on = exposed.includes(level);
            return (
              <button
                key={level}
                type="button"
                className={`models-pool-opt${on ? " is-on" : ""}`}
                aria-pressed={on}
                aria-label={t(on ? "models.effortOnAria" : "models.effortOffAria", { effort: word })}
                title={title}
                disabled={pool.saving}
                onClick={() => pool.toggleEffort(item, level)}
              >
                {word}
              </button>
            );
          })}
        </div>
        <PoolSpeedControl
          t={t}
          ct={ct}
          item={item}
          speed={speed}
          disabled={pool.saving}
          onPick={(next) => pool.toggleSpeed(item, next)}
        />
        <button type="button" className="models-pool-x" disabled={pool.saving} aria-label={ct("commodore.pool.removeAria", { name: item.name })} onClick={() => onRemove(item.entry.id)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
        </button>
      </div>
      {item.status.kind !== "ok" ? (
        <div className="models-pool-sub">
          {item.status.kind === "wait" ? (
            <span className="models-pool-substate">
              {ct("commodore.pool.detailWait", { provider: providerCaption })}
              <button type="button" className="commodore-pool-link-btn" onClick={() => openModelsPage("providers")}>{ct("commodore.pool.detailWaitAction")}</button>
            </span>
          ) : item.status.kind === "rest" ? (
            <span className="models-pool-substate">{item.status.resetAtText ? ct("commodore.pool.detailRest", { time: item.status.resetAtText }) : ct("commodore.pool.detailRestNoTime")}</span>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function ModelCatalog({ query, provider, t, ct, pool, onRemove, draggingModelId = null, onStartDrag, consumeSuppressedClick }: {
  readonly query: string;
  readonly provider: ProviderFilter;
  readonly t: MT;
  readonly ct: CT;
  readonly pool: RoutingPoolData;
  readonly onRemove: (modelId: string) => void;
  readonly draggingModelId?: string | null;
  readonly onStartDrag?: (event: ReactPointerEvent<HTMLElement>, group: ModelCatalogProvider, model: ModelCatalogModel) => void;
  readonly consumeSuppressedClick?: (event: ReactMouseEvent<HTMLElement>) => boolean;
}) {
  const enabled = new Set(pool.entries.map((item) => item.entry.id));
  const groups = pool.providers.filter((group) => pool.providerVisible(group.id) && (provider === "all" || provider === group.id))
    .map((group) => ({ group, rows: group.models.filter((model) => matchesModel(query, group.id, model.name, model.id)) }))
    .filter(({ rows }) => rows.length > 0);

  return (
    <section className="models-add" aria-labelledby="models-add-head">
      <header className="models-section-head">
        <h2 id="models-add-head">{ct("commodore.pool.addHead")}</h2>
      </header>
      {!groups.length && <p className="models-note">{t("models.empty")}</p>}
      <div className="models-add-groups">
        {groups.map(({ group, rows }) => (
          <AddGroup
            key={group.id}
            ct={ct}
            pool={pool}
            group={group}
            rows={rows}
            enabled={enabled}
            onRemove={onRemove}
            draggingModelId={draggingModelId}
            onStartDrag={onStartDrag}
            consumeSuppressedClick={consumeSuppressedClick}
          />
        ))}
      </div>
    </section>
  );
}

function AddGroup({ ct, pool, group, rows, enabled, onRemove, draggingModelId, onStartDrag, consumeSuppressedClick }: {
  readonly ct: CT;
  readonly pool: RoutingPoolData;
  readonly group: ModelCatalogProvider;
  readonly rows: readonly ModelCatalogModel[];
  readonly enabled: ReadonlySet<string>;
  readonly onRemove: (modelId: string) => void;
  readonly draggingModelId: string | null;
  readonly onStartDrag?: (event: ReactPointerEvent<HTMLElement>, group: ModelCatalogProvider, model: ModelCatalogModel) => void;
  readonly consumeSuppressedClick?: (event: ReactMouseEvent<HTMLElement>) => boolean;
}) {
  const caption = launchProviderCaption(group.id);
  const inPool = pool.entries.some((item) => item.provider === group.id);
  const priorityIndex = pool.priority.indexOf(group.id);
  return (
    <div className="models-add-group">
      <div className="models-add-group-head">
        <ProviderMark provider={group.id} /><span className="commodore-composer-group-caption">{caption}</span>
        {inPool ? (
          <button type="button" className="commodore-pool-pin" aria-pressed={priorityIndex >= 0} disabled={pool.saving} title={ct("commodore.pool.pinHint")} onClick={() => pool.togglePriority(group.id)}>
            {priorityIndex >= 0 ? <span className="commodore-pool-pin-n">{priorityIndex + 1}</span> : null}
            {ct("commodore.pool.pin")}
          </button>
        ) : null}
      </div>
      {rows.map((model) => {
        const isIn = enabled.has(model.id);
        const isDragging = draggingModelId === model.id;
        const subtitle = shortModelSubtitle(model.id, ct, model.description);
        const scores: IntelligenceScores = model.intelligence ?? {};
        const pick = pool.thresholds ? qualifying(scores, model.effort?.levels ?? [], pool.thresholds.lead) : null;
        const best = Object.values(scores).filter((score): score is number => typeof score === "number");
        return (
          <button
            key={model.id}
            type="button"
            disabled={pool.saving}
            aria-label={isIn ? ct("commodore.pool.removeRowAria", { name: model.name }) : ct("commodore.pool.addAria", { name: model.name })}
            data-model-id={model.id}
            className={`models-add-row${isIn ? " is-in" : " is-draggable"}${isDragging ? " is-dragging" : ""}`}
            onPointerDown={(event) => onStartDrag?.(event, group, model)}
            onClick={(event) => {
              if (consumeSuppressedClick?.(event)) return;
              if (isIn) onRemove(model.id);
              else pool.addModel(group, model);
            }}
          >
            {!isIn ? (
              <svg className="models-add-grip" viewBox="0 0 10 14" aria-hidden="true">
                <circle cx="3" cy="3" r="1.1" /><circle cx="7" cy="3" r="1.1" />
                <circle cx="3" cy="7" r="1.1" /><circle cx="7" cy="7" r="1.1" />
                <circle cx="3" cy="11" r="1.1" /><circle cx="7" cy="11" r="1.1" />
              </svg>
            ) : null}
            <ProviderMark provider={group.id} />
            <span className="models-add-name">
              {model.name}
              {subtitle ? <small>{subtitle}</small> : null}
            </span>
            {pool.thresholds ? (
              pick ? (
                <span className="commodore-intel-from models-add-intel"><RankMark role="lead" />{ct("commodore.intel.addLead", { effort: effortWord(pick.effort) })}</span>
              ) : best.length > 0 ? (
                <span className="commodore-intel-none models-add-intel">{ct("commodore.intel.addBest", { n: Math.max(...best) })}</span>
              ) : null
            ) : null}
            <span className="models-add-in">{ct(isIn ? "commodore.pool.addedBtn" : "commodore.pool.addBtn")}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ── 폰 모델 화면(더보기 › 모델) ─────────────────────────────────────────── */

/** 폰의 모델 화면 — 라우팅 풀 · 공급자 연결 · CLI 런타임을 탭으로 둔다. 머신이 여럿이면 위에서 머신을 고른다. */
export function MobileModelsScreen() {
  const machine = useChosenMachine();
  const many = useFleetMachines().length > 1;
  const [tab, setTab] = useModelsTab();
  return (
    <div className="models-mobile" data-host-surface="mobile-screen">
      {many ? <div className="machine-list-mobile"><MachineList /></div> : null}
      <MachineScope key={machine?.id ?? ""} machine={machine}><MachineBody><MobileMachineModels tab={tab} setTab={setTab} /></MachineBody></MachineScope>
    </div>
  );
}

/** 폰의 구독 우선순위 — 아래 「모델 담기」의 「먼저 쓰기」와 같은 값을 풀 맨 위에서 보고 바꾼다. */
function MobilePriority({ t, ct, pool }: { readonly t: MT; readonly ct: CT; readonly pool: RoutingPoolData }) {
  const headingId = useId();
  // 구독이 하나뿐이면 정할 순서가 없다.
  if (pool.poolProviders.length < 2) return null;
  return (
    <section className="models-priority" aria-labelledby={headingId}>
      <h2 id={headingId}>{t("models.priority")}</h2>
      <div className="models-priority-list">
        {pool.poolProviders.map(({ id }) => {
          const order = pool.priority.indexOf(id) + 1;
          return (
            <button key={id} type="button" aria-pressed={order > 0} disabled={pool.saving} onClick={() => pool.togglePriority(id)}>
              <ProviderMark provider={id} />
              <span className="models-priority-name">{launchProviderCaption(id)}</span>
              <span className="models-priority-pin">
                {order > 0 ? <span className="commodore-pool-pin-n">{order}</span> : null}
                {ct("commodore.pool.pin")}
              </span>
            </button>
          );
        })}
      </div>
      <p>{ct("commodore.pool.pinHint")}</p>
    </section>
  );
}

function MobileMachineModels({ tab, setTab }: { readonly tab: ModelsPageSection; readonly setTab: (next: ModelsPageSection) => void }) {
  const locale = useConsoleLocale();
  const t = getModelsT(locale);
  const ct = getCommodoreT(locale);
  const machine = useShownMachineLabel(useMachine());
  const scope = machine === null ? t("models.scope") : t("models.scopeOn", { machine });
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, ct);
  const connected = useConnectedProviderCount(pool);
  const visibleRoles = useVisibleRoles(pool.thresholds);
  const idBase = useId();
  return (
    <>
      <dl className="models-mobile-stats" aria-label={scope}>
        <div><dt>{t("models.stat.pool")}</dt><dd>{pool.entries.length}</dd></div>
        <div><dt>{t("models.stat.usable")}</dt><dd>{pool.usableCount}</dd></div>
        <div><dt>{t("models.stat.providers")}</dt><dd>{connected}</dd></div>
      </dl>
      <p className="models-mobile-scope">{scope}</p>
      <div className="models-mobile-bar">
        <ModelsTabs t={t} tab={tab} onTab={setTab} idBase={idBase} />
      </div>
      <div role="tabpanel" id={`${idBase}-panel-${tab}`} aria-labelledby={`${idBase}-tab-${tab}`}>
        {tab === "pool"
          ? <>
            <MobilePriority t={t} ct={ct} pool={pool} />
            <ModelsPoolView t={t} ct={ct} pool={pool} visible={pool.entries} query="" provider="all" roles={visibleRoles} touch />
          </>
          : tab === "providers"
            ? <ModelProviderList title={t("models.providersHead")} note={`${t("models.providersNote")} ${t("models.providersUsage")}`} />
            : <CliRuntimesPanel query="" />}
      </div>
    </>
  );
}

