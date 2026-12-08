import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { PopupPortal } from "@fleet-console/ui/popup-layer";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useStageViewOpen } from "../../workspace/client/conversation/stage-view-store.js";
import { requestQuotaPanelOpen } from "../../quota/client/toolbar-summary.js";
import { loadSystemPromptSettings, useSystemPromptSettingsStore, type AiGatewayCatalogModel, type AiGatewayCatalogProvider, type AiGatewayProviderId } from "../../settings/client/execution-settings.js";
import { getT as getCommodoreT, type CommodoreMessageKey } from "../../commodore/client/i18n/index.js";
import { useCommodoreRoster } from "../../commodore/client/commodore-state.js";
import { effortWord, qualifying, RankMark, type IntelligenceScores } from "../../commodore/client/commodore-intelligence.js";
import {
  BASE_EFFORTS,
  detailIntelligenceNote,
  PoolIntelligence,
  ProviderMark,
  RoutingPoolExplainer,
  RoutingPoolHelpButton,
  RoutingPoolPanel,
  shortModelSubtitle,
  useRoutingPoolData,
  type PoolEntryView,
  type RoutingPoolData,
} from "../../commodore/client/commodore-routing-pool.js";
import { launchProviderCaption } from "./components/launch-provider-glyphs.js";
import { AiGatewayProviderList, gatewayLoginKind } from "./gateway-models-card.js";
import { getModelsT, type ModelsMessageKey } from "./i18n.js";
import { ModelsGlyph } from "./models-glyph.js";
import { getRequestedModelsSection, MODELS_STAGE_ID, openModelsPage, subscribeModelsSection, type ModelsPageSection } from "./models-page-nav.js";
import type { Translate } from "@fleet-console/i18n";
import "./models-page.css";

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
  const settings = useSystemPromptSettingsStore();
  useEffect(() => {
    const controller = new AbortController();
    void loadSystemPromptSettings(controller.signal);
    return () => controller.abort();
  }, []);
  const state = settings.state;
  return state === null ? null : state.aiGateway?.models?.length ?? 0;
}

/* ── 사이드바 진입 ─────────────────────────────────────────────────────── */

/** 사이드바 「플러그인」 바로 위의 「모델」 진입. 같은 문법(글리프·이름·호버 때 드러나는 수, 접힌 사이드바의 툴팁)이다. */
export function ModelsSidebarEntry() {
  const t = getModelsT(useConsoleLocale());
  const count = usePoolCount() ?? 0;
  const open = useStageViewOpen(MODELS_STAGE_ID);
  const trigger = useRef<HTMLButtonElement>(null);
  const [tip, setTip] = useState<DOMRect | null>(null);
  const label = t("models.entryAria", { n: count });
  const showTip = () => setTip(trigger.current?.closest(".is-compact") ? trigger.current.getBoundingClientRect() : null);
  return <>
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
      <span className="models-nav-count" aria-hidden="true">{count}</span>
    </button>
    <PopupPortal open={Boolean(tip)} mode="passive">
      {tip ? <span className="models-nav-tip" role="tooltip" style={{ left: tip.right + 10, top: tip.top + tip.height / 2 }}>{label}</span> : null}
    </PopupPortal>
  </>;
}

/** 폰 설정 목록의 「모델」 행 — 「플러그인」 행과 같은 모양. 누르면 설정 › 모델(모델 화면)로 간다. */
export function MobileModelsRow() {
  const t = getModelsT(useConsoleLocale());
  const count = usePoolCount();
  return (
    <button type="button" className="mobile-group-row" onClick={() => openModelsPage()}>
      <span className="mobile-group-row-icon" aria-hidden="true"><ModelsGlyph /></span>
      <span className="mobile-group-row-copy">{t("models.mobileRow")}</span>
      {count !== null ? <span className="mobile-group-row-value">{count > 0 ? t("models.mobilePoolCount", { n: count }) : t("models.mobilePoolEmpty")}</span> : null}
    </button>
  );
}

/* ── 탭 머리 ───────────────────────────────────────────────────────────── */

function ModelsTabs({ t, tab, onTab, idBase }: { readonly t: MT; readonly tab: ModelsPageSection; readonly onTab: (next: ModelsPageSection) => void; readonly idBase: string }) {
  const tabs: readonly { readonly id: ModelsPageSection; readonly label: string }[] = [
    { id: "pool", label: t("models.tab.pool") },
    { id: "providers", label: t("models.tab.providers") },
  ];
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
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
          {item.label}
        </button>
      ))}
    </div>
  );
}

/* ── 데스크톱 모델 화면 ────────────────────────────────────────────────── */

/** 대화 스테이지 전체를 차지하는 모델 화면 — 사이드바 「모델」이 연다. */
export function ModelsStage(): ReactNode {
  const locale = useConsoleLocale();
  const t = getModelsT(locale);
  const ct = getCommodoreT(locale);
  const [tab, setTab] = useModelsTab();
  const [showHelp, setShowHelp] = useState(false);
  const idBase = useId();
  const headingId = `${idBase}-title`;
  return (
    <section className="models-stage" aria-labelledby={headingId}>
      <div className="models-stage-scroll">
        <div className="models-stage-inner">
          <header className="models-stage-head">
            <div className="models-stage-head-main">
              <h1 id={headingId} className="models-stage-title">{t("models.title")}</h1>
              <p className="models-stage-lede">{t("models.lede")}</p>
            </div>
            {tab === "pool" ? (
              <RoutingPoolHelpButton
                pressed={showHelp}
                label={ct("commodore.pool.helpOpenAria")}
                title={t("models.helpOpen")}
                onClick={() => setShowHelp((current) => !current)}
              />
            ) : null}
          </header>
          <ModelsTabs t={t} tab={tab} onTab={setTab} idBase={idBase} />
          <div role="tabpanel" id={`${idBase}-panel-${tab}`} aria-labelledby={`${idBase}-tab-${tab}`} className="models-panel">
            {tab === "pool"
              ? <ModelsPoolView t={t} ct={ct} showHelp={showHelp} onCloseHelp={() => setShowHelp(false)} onProviders={() => setTab("providers")} />
              : <AiGatewayProviderList title={t("models.providersHead")} note={`${t("models.providersNote")} ${t("models.providersUsage")}`} />}
          </div>
        </div>
      </div>
    </section>
  );
}

function ModelsPoolView({ t, ct, showHelp, onCloseHelp, onProviders }: {
  readonly t: MT;
  readonly ct: CT;
  readonly showHelp: boolean;
  readonly onCloseHelp: () => void;
  readonly onProviders: () => void;
}) {
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, ct);
  const settings = useSystemPromptSettingsStore();
  const [undo, setUndo] = useState<{ readonly text: string; readonly restore: () => void } | null>(null);
  const undoTimer = useRef<number | null>(null);
  useEffect(() => () => { if (undoTimer.current !== null) window.clearTimeout(undoTimer.current); }, []);
  const triggerUndo = useCallback((next: { readonly text: string; readonly restore: () => void }) => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    setUndo(next);
    undoTimer.current = window.setTimeout(() => { setUndo(null); undoTimer.current = null; }, 5000);
  }, []);
  const remove = useCallback((modelId: string) => pool.removeModel(modelId, triggerUndo, ct), [pool, triggerUndo, ct]);

  const login = settings.state?.aiGatewayLogin;
  const connected = useMemo(
    () => pool.providers.filter((provider) => gatewayLoginKind(provider.id, login?.[provider.id] ?? null) === "in").length,
    [pool.providers, login],
  );

  if (pool.loading) return <p className="models-note" role="status">{ct("commodore.pool.loading")}</p>;
  if (pool.unavailable) return <p className="models-note" role="alert">{ct("commodore.pool.unavailable")}</p>;

  return (
    <div className="models-pool">
      {pool.error ? <p className="global-settings-error" role="alert">{pool.error}</p> : null}
      <dl className="models-stats">
        <div><dt>{t("models.stat.pool")}</dt><dd>{pool.entries.length}</dd></div>
        <div><dt>{t("models.stat.usable")}</dt><dd>{pool.usableCount}</dd></div>
        <div><dt>{t("models.stat.providers")}</dt><dd>{connected}</dd></div>
      </dl>
      {showHelp ? (
        <section className="models-card models-help" aria-label={t("models.helpOpen")}>
          <button type="button" className="commodore-pool-ex-back" onClick={onCloseHelp}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5" /></svg>
            {ct("commodore.pool.helpBack")}
          </button>
          <div className="commodore-pool-view"><RoutingPoolExplainer t={ct} entries={pool.entries} /></div>
          {pool.intelligenceIndex ? <p className="commodore-pool-ex-source">{ct("commodore.intel.source", { name: pool.intelligenceIndex.name, date: pool.intelligenceIndex.observedAt })}</p> : null}
        </section>
      ) : null}
      <div className="models-grid">
        <div className="models-col">
          <section className="models-card" aria-labelledby="models-pool-head">
            <header className="models-card-head">
              <h2 id="models-pool-head">{t("models.poolHead")}</h2>
              <span>{t("models.poolNote")}</span>
            </header>
            {pool.entries.length === 0 ? (
              <div className="models-empty">
                <b>{ct("commodore.pool.emptyTitle")}</b>
                <span>{ct("commodore.pool.emptyBody")}</span>
              </div>
            ) : (
              <ul className="models-pool-list">
                {pool.entries.map((item) => <PoolRow key={item.entry.id} t={t} ct={ct} pool={pool} item={item} onRemove={remove} />)}
              </ul>
            )}
            <p className="models-card-foot">{ct("commodore.pool.detailEffortHint")}</p>
          </section>
          {pool.thresholds && pool.entries.length > 0 ? (
            <div className="models-card models-intel">
              <PoolIntelligence t={ct} entries={pool.entries} leadThreshold={pool.thresholds.lead} showSpread />
            </div>
          ) : null}
        </div>
        <AddModelsCard t={t} ct={ct} pool={pool} onRemove={remove} onProviders={onProviders} />
      </div>
      {undo ? (
        <div className="commodore-pool-toast models-toast" role="status">
          <span>{undo.text}</span>
          <button type="button" onClick={() => { undo.restore(); setUndo(null); }}>{ct("commodore.pool.undo")}</button>
        </div>
      ) : null}
    </div>
  );
}

function PoolRow({ t, ct, pool, item, onRemove }: {
  readonly t: MT;
  readonly ct: CT;
  readonly pool: RoutingPoolData;
  readonly item: PoolEntryView;
  readonly onRemove: (modelId: string) => void;
}) {
  const lead = pool.thresholds?.lead ?? null;
  const exposed = item.entry.efforts ?? item.ladder;
  const subtitle = shortModelSubtitle(item.entry.id, ct, null);
  const state = item.status.kind === "wait" ? ct("commodore.pool.stateWaiting") : item.status.kind === "rest" ? ct("commodore.pool.stateResting") : null;
  const note = lead !== null ? detailIntelligenceNote(ct, item, lead) : null;
  const speed = item.entry.speed ?? (item.entry.fast === true ? "fast" : "standard");
  return (
    <li className={`models-pool-row is-${item.status.kind}`} data-pool-id={item.entry.id}>
      <div className="models-pool-main">
        <ProviderMark provider={item.provider} />
        <span className="models-pool-name" title={note ?? undefined}>
          <b>{item.name}</b>
          {subtitle ? <small>{subtitle}</small> : null}
        </span>
        {item.lead ? <RankMark role="lead" className="models-pool-rank" /> : null}
        {state ? <span className={`models-pool-state is-${item.status.kind}`}><span className={`commodore-pool-sdot is-${item.status.kind}`} aria-hidden="true" />{state}</span> : null}
        <span className="models-pool-efforts" role="group" aria-label={t("models.effortGroupAria", { name: item.name })}>
          {item.ladder.length === 0 ? <span className="models-muted">{ct("commodore.pool.detailNoEffort")}</span> : item.ladder.map((level) => {
            const score = item.scores[level];
            const met = lead !== null && typeof score === "number" && score >= lead;
            const word = level.toUpperCase();
            const title = typeof score === "number" ? ct("commodore.intel.effortTitle", { effort: effortWord(level), n: score }) : ct("commodore.intel.effortTitleNone", { effort: effortWord(level) });
            if (BASE_EFFORTS.has(level)) {
              return <span key={level} className={`commodore-pool-opt is-fixed${met ? " is-met" : ""}`} title={`${title} · ${t("models.effortFixed", { effort: word })}`}>{word}</span>;
            }
            const on = exposed.includes(level);
            return (
              <button
                key={level}
                type="button"
                className={`commodore-pool-opt${met ? " is-met" : ""}`}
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
        </span>
        <button type="button" className="models-pool-x" disabled={pool.saving} aria-label={ct("commodore.pool.removeAria", { name: item.name })} onClick={() => onRemove(item.entry.id)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
        </button>
      </div>
      {item.fastSupported || item.ultrafastSupported || item.status.kind !== "ok" ? (
        <div className="models-pool-sub">
          {item.status.kind === "wait" ? (
            <span className="models-pool-substate">
              {ct("commodore.pool.detailWait", { provider: launchProviderCaption(item.provider) })}
              <button type="button" className="commodore-pool-link-btn" onClick={() => requestQuotaPanelOpen()}>{ct("commodore.pool.detailWaitAction")}</button>
            </span>
          ) : item.status.kind === "rest" ? (
            <span className="models-pool-substate">{item.status.resetAtText ? ct("commodore.pool.detailRest", { time: item.status.resetAtText }) : ct("commodore.pool.detailRestNoTime")}</span>
          ) : null}
          {item.fastSupported || item.ultrafastSupported ? (
            <span className="models-pool-speed" role="group" aria-label={t("models.speedGroupAria", { name: item.name })}>
              {(["standard", "fast", "ultrafast"] as const).map((option) => {
                if (option === "fast" && !item.fastSupported) return null;
                if (option === "ultrafast" && !item.ultrafastSupported) return null;
                const label = option === "standard" ? ct("commodore.settings.speedStandard") : option === "fast" ? ct("commodore.settings.fast") : ct("commodore.settings.ultrafast");
                return (
                  <button key={option} type="button" className="commodore-pool-opt" aria-pressed={speed === option} disabled={pool.saving} onClick={() => pool.toggleSpeed(item, option)}>
                    {label}
                  </button>
                );
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function AddModelsCard({ t, ct, pool, onRemove, onProviders }: {
  readonly t: MT;
  readonly ct: CT;
  readonly pool: RoutingPoolData;
  readonly onRemove: (modelId: string) => void;
  readonly onProviders: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AiGatewayProviderId | "all">("all");
  const tokens = query.trim().toLowerCase().split(/\s+/).filter((token) => token.length > 0);
  const matches = (providerId: AiGatewayProviderId, model: AiGatewayCatalogModel) => {
    if (tokens.length === 0) return true;
    const haystack = `${providerId} ${launchProviderCaption(providerId)} ${model.name} ${model.id}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  };
  const enabled = new Set(pool.entries.map((item) => item.entry.id));
  const groups = pool.providers.filter((group) => group.models.length > 0);
  const shown = groups.filter((group) => filter === "all" || group.id === filter);
  const anyMatch = shown.some((group) => group.models.some((model) => matches(group.id, model)));
  useEffect(() => {
    if (filter !== "all" && !groups.some((group) => group.id === filter)) setFilter("all");
  }, [filter, groups]);

  return (
    <section className="models-card models-add" aria-labelledby="models-add-head">
      <header className="models-card-head">
        <h2 id="models-add-head">{ct("commodore.pool.addHead")}</h2>
        <span>{t("models.scope")}</span>
      </header>
      <input
        type="search"
        className="commodore-pool-find models-find"
        value={query}
        placeholder={ct("commodore.pool.findPlaceholder")}
        aria-label={ct("commodore.pool.findAria")}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      <div className="models-filter" role="group" aria-label={t("models.filterAria")}>
        <button type="button" className="models-filter-chip" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>{t("models.filterAll")}</button>
        {groups.map((group) => (
          <button key={group.id} type="button" className="models-filter-chip" aria-pressed={filter === group.id} onClick={() => setFilter(group.id)}>
            <ProviderMark provider={group.id} />
            {launchProviderCaption(group.id)}
          </button>
        ))}
      </div>
      {!anyMatch && tokens.length > 0 ? <p className="models-note">{ct("commodore.pool.findEmpty", { query: query.trim() })}</p> : null}
      <div className="models-add-groups">
        {shown.map((group) => (
          <AddGroup key={group.id} t={t} ct={ct} pool={pool} group={group} rows={group.models.filter((model) => matches(group.id, model))} enabled={enabled} onRemove={onRemove} onProviders={onProviders} />
        ))}
      </div>
    </section>
  );
}

function AddGroup({ t, ct, pool, group, rows, enabled, onRemove, onProviders }: {
  readonly t: MT;
  readonly ct: CT;
  readonly pool: RoutingPoolData;
  readonly group: AiGatewayCatalogProvider;
  readonly rows: readonly AiGatewayCatalogModel[];
  readonly enabled: ReadonlySet<string>;
  readonly onRemove: (modelId: string) => void;
  readonly onProviders: () => void;
}) {
  if (rows.length === 0) return null;
  // 선택기 로스터에 나오지 않는 공급자(로그인하지 않음)의 모델은 담을 수 없다 — 「로그인 필요」가 공급자 연결로 데려간다.
  const signedIn = pool.providerVisible(group.id);
  const caption = launchProviderCaption(group.id);
  const inPool = pool.entries.some((item) => item.provider === group.id);
  const priorityIndex = pool.priority.indexOf(group.id);
  return (
    <div className={`models-add-group${signedIn ? "" : " is-signed-out"}`}>
      <div className="models-add-group-head">
        <span className="commodore-composer-group-caption">{caption}</span>
        {!signedIn ? (
          <button type="button" className="models-signin" aria-label={t("models.signInNeededAria", { provider: caption })} title={t("models.signInHint")} onClick={onProviders}>
            {t("models.signInNeeded")}
          </button>
        ) : inPool ? (
          <button type="button" className="commodore-pool-pin" aria-pressed={priorityIndex >= 0} disabled={pool.saving} title={ct("commodore.pool.pinHint")} onClick={() => pool.togglePriority(group.id)}>
            {priorityIndex >= 0 ? <span className="commodore-pool-pin-n">{priorityIndex + 1}</span> : null}
            {ct("commodore.pool.pin")}
          </button>
        ) : null}
      </div>
      {rows.map((model) => {
        const isIn = enabled.has(model.id);
        const subtitle = shortModelSubtitle(model.id, ct, model.description);
        const scores: IntelligenceScores = model.intelligence ?? {};
        const pick = pool.thresholds ? qualifying(scores, model.effort?.levels ?? [], pool.thresholds.lead) : null;
        const best = Object.values(scores).filter((score): score is number => typeof score === "number");
        return (
          <div key={model.id} className="models-add-row">
            <ProviderMark provider={group.id} />
            <span className="models-add-name">
              {model.name}
              {subtitle ? <small>{subtitle}</small> : null}
            </span>
            {pool.thresholds ? (
              pick ? (
                <span className="commodore-intel-from models-add-intel"><RankMark role="lead" />{ct("commodore.intel.addLead", { effort: effortWord(pick.effort) })}</span>
              ) : (
                <span className="commodore-intel-none models-add-intel">{best.length > 0 ? ct("commodore.intel.addBest", { n: Math.max(...best) }) : ct("commodore.intel.noScore")}</span>
              )
            ) : null}
            {signedIn || isIn ? (
              <button
                type="button"
                className={`commodore-pool-add-btn${isIn ? " is-in" : ""}`}
                disabled={pool.saving}
                aria-label={isIn ? ct("commodore.pool.removeRowAria", { name: model.name }) : ct("commodore.pool.addAria", { name: model.name })}
                onClick={() => (isIn ? onRemove(model.id) : pool.addModel(group, model))}
              >
                {isIn ? ct("commodore.pool.addedBtn") : ct("commodore.pool.addBtn")}
              </button>
            ) : (
              <button type="button" className="commodore-pool-add-btn models-add-signin" aria-label={t("models.signInNeededAria", { provider: caption })} onClick={onProviders}>
                {t("models.signInNeeded")}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ── 폰 모델 화면(설정 › 모델) ─────────────────────────────────────────── */

/** 폰의 모델 화면 — 라우팅 풀(담기·빼기·강도)과 공급자 연결을 두 탭으로 둔다. 풀 본문은 사령관 설정 시트와 같은 패널이다. */
export function MobileModelsScreen() {
  const locale = useConsoleLocale();
  const t = getModelsT(locale);
  const ct = getCommodoreT(locale);
  const [tab, setTab] = useModelsTab();
  const [showHelp, setShowHelp] = useState(false);
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, ct);
  const idBase = useId();
  return (
    <div className="models-mobile" data-host-surface="mobile-screen">
      <p className="models-mobile-scope">{t("models.scope")} · {t("models.mobilePoolCount", { n: pool.entries.length })}</p>
      <div className="models-mobile-bar">
        <ModelsTabs t={t} tab={tab} onTab={setTab} idBase={idBase} />
        {tab === "pool" ? (
          <RoutingPoolHelpButton pressed={showHelp} label={ct("commodore.pool.helpOpenAria")} title={t("models.helpOpen")} onClick={() => setShowHelp((current) => !current)} />
        ) : null}
      </div>
      <div role="tabpanel" id={`${idBase}-panel-${tab}`} aria-labelledby={`${idBase}-tab-${tab}`}>
        {tab === "pool"
          ? <RoutingPoolPanel t={ct} pool={pool} showHelp={showHelp} onCloseHelp={() => setShowHelp(false)} onOpenQuota={() => requestQuotaPanelOpen()} mobile />
          : <AiGatewayProviderList title={t("models.providersHead")} note={t("models.providersNote")} />}
      </div>
    </div>
  );
}

