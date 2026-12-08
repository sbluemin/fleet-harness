import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";

import type { Translate } from "@fleet-console/i18n";
import { modelCoordinateDisplay, prettyModelId, type ModelCoordinateValue } from "../../ai-gateway/client/components/model-coordinate-picker.js";
import { launchProviderFromGroupId, launchProviderFromModelId } from "../../ai-gateway/client/components/launch-provider-glyphs.js";
import { findRosterRow, type ModelRoster } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import { resolveRowEffort } from "../../execution/client/composer-primitives/effort-track.js";
import type { ObjectiveLaunchVariantRow } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { COMMANDER_PRESET } from "@fleet-console/protocol/features/objectives/shared/types";

import { actionFailureWord } from "./commodore-chat.js";
import {
  consumeCommodoreSettingsRequest,
  readCommodoreSettingsRequest,
  requestModelsPage,
  subscribeCommodoreSettingsRequest,
  type CommodoreSettingsSection,
} from "./commodore-conversation-nav.js";
import { commanderByJudgment, commanderCoordinates, commanderValue, commodoreCoordinates, commodoreValue } from "./commodore-controls.js";
import { CommodoreJudgmentMark } from "./commodore-glyphs.js";
import { CommodoreAdvancedOptions, countCommodoreAdvancedOn, useCommodoreAdvancedToggles } from "./commodore-session-settings.js";
import { ProviderMark, RoutingPoolGlyphStack, useRoutingPoolData, type RoutingPoolData } from "./commodore-routing-pool.js";
import { effortWord, qualifying, RankMark, roleGuide, RowIntelligence, rowLadder, rowScores, ScoreReadout, type RoleGuide } from "./commodore-intelligence.js";
import { setCommodoreCommander, setCommodoreCoordinates, useCommodoreRoster, type useCommodore } from "./commodore-state.js";
import { CommodoreTheaters } from "./commodore-theater-tab.js";
import { useCommodoreList } from "./commodore-list.js";
import { prefersReducedMotion } from "./motion.js";
import { Select } from "../../settings/client/mobile-host.js";
import type { CommodoreMessageKey } from "./i18n/index.js";

/**
 * 사령관 대화 우측 카드 스택의 「설정」 카드 본문 — 사령관 모델 · 지휘관 모델 · 작전 구역 · 고급 네 칸이 접이식으로 선다.
 * 처음에는 네 칸의 지금 값만 보이고(모델 목록이 길어 다른 칸을 밀어내지 않게), 한 번에 한 칸만 펼친다. 라우팅 풀은 모든 사령관 공통이라 여기서 고치지 않고 모델 페이지로 보낸다.
 * 메인 사령관 대화·컴패니언·더 월드가 같은 레일 제공자로 이 카드를 싣는다. 목표(지휘관) 대화와 읽기 전용 기록에는 없다.
 * 같은 대화의 입력창 안 설정 칩(`CommodoreComposerSettings`)이 같은 값을 읽고 쓰며, 칸 본문 부품(모델 목록·지휘관 풀 요약)을 이 파일에서 함께 쓴다.
 */

type T = Translate<CommodoreMessageKey>;
type CommodoreView = NonNullable<ReturnType<typeof useCommodore>["view"]>;
type Speed = "standard" | "fast" | "ultrafast";
type Coordinates = { readonly model?: string; readonly effort?: string; readonly speed?: Speed };

const SECTIONS: readonly CommodoreSettingsSection[] = ["model", "commander", "theaters", "advanced"];
/** 카드가 서기까지 기다리는 상한 — 그보다 늦게 선 카드는 옛 요청으로 칸을 열지 않는다. */
const REQUEST_TTL_MS = 10_000;
/** 칸 펼침의 이징(--ease-spring) — 높이는 CSS grid 행으로 흐른다. */
const OPEN_EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const SECTION_CONTENT_MS = 360;

/** 레일 칩 말풍선 아래 줄 — 사령관 모델 · 지휘관 모델 · 작전 구역 수를 한 줄로 요약한다. */
export function commodoreSettingsSummary(t: T, view: CommodoreView, theaterCount: number, rosters: { readonly agent: ModelRoster | null; readonly launch: ModelRoster | null }): string {
  const labels = launchLabels(t);
  const commodore = modelCoordinateDisplay(rosters.agent, commodoreValue(view.state), view.defaults, labels).title;
  const commander = commanderByJudgment(view.state) ? t("commodore.settings.commanderJudgment") : modelCoordinateDisplay(rosters.launch, commanderValue(view.state), COMMANDER_PRESET, labels).title;
  return t("commodore.settingsCard.bubble", { commodore, commander, n: theaterCount });
}

export function CommodoreSettingsCard({ t, commodoreId, view }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly view: CommodoreView;
}) {
  const { state, defaults } = view;
  const [open, setOpen] = useState<CommodoreSettingsSection | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  const theaterCount = useCommodoreList().find((row) => row.commodoreId === commodoreId)?.theaters.length ?? 0;
  const agentRoster = useCommodoreRoster("agent");
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, t);
  const advanced = useCommodoreAdvancedToggles(commodoreId);
  const labels = launchLabels(t);

  // 사령관이 바뀌면 칸을 모두 접고 앞 사령관의 실패 줄을 지운다.
  useEffect(() => { setOpen(null); setFailure(null); }, [commodoreId]);

  // 바깥에서 온 열기 요청(빈 상태 「작전 구역 추가」·옛 설정 주소) — 그 칸을 펼친다.
  const request = useSyncExternalStore(subscribeCommodoreSettingsRequest, readCommodoreSettingsRequest, readCommodoreSettingsRequest);
  useEffect(() => {
    if (!request || request.commodoreId !== commodoreId) return;
    consumeCommodoreSettingsRequest(request.nonce);
    if (Date.now() - request.at > REQUEST_TTL_MS) return;
    if (request.section) setOpen(request.section);
  }, [request, commodoreId]);

  // 칸이 바뀌면 새 본문이 살짝 미끄러져 들어온다.
  const previous = useRef<CommodoreSettingsSection | null>(open);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = open;
    if (open === null || from === open || prefersReducedMotion()) return;
    const body = bodyRef.current?.querySelector(`[data-section="${open}"] .commodore-settings-card-body`);
    body?.animate?.([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: SECTION_CONTENT_MS, easing: OPEN_EASE });
  }, [open]);

  const act = (work: () => Promise<void>) => { setFailure(null); void work().catch((error: unknown) => setFailure(actionFailureWord(t, error))); };
  const commodoreDisplay = modelCoordinateDisplay(agentRoster, commodoreValue(state), defaults, labels);
  const judgment = commanderByJudgment(state);
  const commanderDisplay = modelCoordinateDisplay(launchRoster, commanderValue(state), COMMANDER_PRESET, labels);
  const commodoreGuide = roleGuide("overseer", pool.thresholds);
  const commanderGuide = roleGuide("lead", pool.thresholds);
  const openPool = () => requestModelsPage("pool");
  const advancedReady = advanced.basePrompt.state !== "loading" && advanced.subagents.state !== "loading";

  const sectionLabel = (section: CommodoreSettingsSection) => section === "model" ? t("commodore.settings.model")
    : section === "commander" ? t("commodore.settings.commander")
      : section === "theaters" ? t("commodore.settingsCard.theaters")
        : t("commodore.settingsCard.advanced");
  const sectionValue = (section: CommodoreSettingsSection): ReactNode => {
    if (section === "model") return <CoordinateSummary display={commodoreDisplay} />;
    if (section === "commander") {
      return judgment
        ? <><CommodoreJudgmentMark /><span className="commodore-settings-card-value-text">{t("commodore.settings.commanderJudgment")}</span></>
        : <CoordinateSummary display={commanderDisplay} />;
    }
    if (section === "theaters") return <span className="commodore-settings-card-value-text">{t("commodore.settingsCard.theaterCount", { n: theaterCount })}</span>;
    return <span className="commodore-settings-card-value-text">{advancedReady ? t("commodore.settingsCard.advancedOn", { n: countCommodoreAdvancedOn(state, advanced) }) : "…"}</span>;
  };
  const onHeadKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, section: CommodoreSettingsSection) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const at = SECTIONS.indexOf(section);
    const next = event.key === "Home" ? 0 : event.key === "End" ? SECTIONS.length - 1 : (at + (event.key === "ArrowDown" ? 1 : SECTIONS.length - 1)) % SECTIONS.length;
    bodyRef.current?.querySelector<HTMLButtonElement>(`[data-section="${SECTIONS[next]}"] .commodore-settings-card-head`)?.focus();
  };

  return (
    <div ref={bodyRef} className="commodore-settings-card">
      <p className="commodore-settings-card-scope">{t("commodore.settingsCard.scope")}</p>
      {failure ? <p className="commodore-settings-card-failure" role="alert">{failure}</p> : null}
      {SECTIONS.map((section) => {
        const expanded = open === section;
        const headId = `${baseId}-${section}-head`;
        const panelId = `${baseId}-${section}-panel`;
        return (
          <section key={section} className={`commodore-settings-card-section${expanded ? " is-open" : ""}`} data-section={section}>
            <button
              id={headId}
              type="button"
              className="commodore-settings-card-head"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => setOpen(expanded ? null : section)}
              onKeyDown={(event) => onHeadKeyDown(event, section)}
            >
              <span className="commodore-settings-card-label">{sectionLabel(section)}</span>
              <span className="commodore-settings-card-value">{sectionValue(section)}</span>
              <ChevronGlyph direction="right" className="commodore-settings-card-chevron" />
            </button>
            {expanded ? (
              <div id={panelId} className="commodore-settings-card-body" role="region" aria-labelledby={headId}>
                {section === "model" ? (
                  <CoordinateList
                    t={t}
                    roster={agentRoster}
                    value={commodoreValue(state)}
                    fallback={defaults}
                    labels={labels}
                    ariaLabel={t("commodore.drawer.modelAria")}
                    guide={commodoreGuide}
                    onPick={(next) => act(() => setCommodoreCoordinates(commodoreId, commodoreCoordinates(state, defaults, next)))}
                  />
                ) : null}
                {section === "commander" ? (
                  <>
                    <PoolLine t={t} pool={pool} onOpenPool={openPool} />
                    <CoordinateList
                      t={t}
                      roster={launchRoster}
                      value={commanderValue(state)}
                      fallback={COMMANDER_PRESET}
                      labels={labels}
                      ariaLabel={t("commodore.settings.commanderAria")}
                      judgment={{ active: judgment, onPick: () => act(() => setCommodoreCommander(commodoreId, null)) }}
                      judgmentSummary={commanderGuide ? <JudgmentPoolSummary t={t} pool={pool} guide={commanderGuide} onOpenPool={openPool} /> : null}
                      guide={commanderGuide}
                      autoEffort
                      onPick={(next) => act(() => setCommodoreCommander(commodoreId, commanderCoordinates(state, next)))}
                    />
                  </>
                ) : null}
                {section === "theaters" ? <div className="commodore-settings-card-theaters"><CommodoreTheaters commodoreId={commodoreId} /></div> : null}
                {section === "advanced" ? <div className="commodore-settings-card-advanced"><CommodoreAdvancedOptions t={t} commodoreId={commodoreId} state={state} toggles={advanced} /></div> : null}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** 칸 머리의 좌표 낱말 — 공급자 글리프 · 모델 · 강도. 꺼진 모델은 줄을 긋는다. */
function CoordinateSummary({ display }: { readonly display: ReturnType<typeof modelCoordinateDisplay> }) {
  return (
    <>
      {display.struck && display.removedProvider ? <span className="fc-coord-provider-name">{display.removedProvider}</span> : <ProviderMark provider={display.provider} />}
      <span className={`commodore-settings-card-value-text fc-coord-trigger-model${display.struck ? " is-off" : ""}`}>{display.words.model}</span>
      {display.words.effort ? <><span className="fc-coord-trigger-dot" aria-hidden="true">·</span><span className="fc-coord-trigger-effort">{display.words.effort}</span></> : null}
      {display.badge ? <span className="fc-coord-trigger-badge">{display.badge}</span> : null}
    </>
  );
}

/** 지휘관 칸 맨 위 — 지금 라우팅 풀(모든 사령관 공통)과 모델 페이지로 가는 「모델에서 담기」. */
function PoolLine({ t, pool, onOpenPool }: { readonly t: T; readonly pool: RoutingPoolData; readonly onOpenPool: () => void }) {
  const warn = pool.unavailable || (pool.entries.length > 0 && pool.usableCount === 0);
  return (
    <div className="commodore-settings-card-pool">
      <span className="commodore-settings-card-pool-label">{t("commodore.pool.title")}</span>
      <RoutingPoolGlyphStack providers={pool.poolProviders} />
      <span className="commodore-settings-card-pool-count">{pool.entries.length === 0 ? t("commodore.pool.mobileEmpty") : t("commodore.pool.mobileCount", { n: pool.entries.length })}</span>
      {warn ? <span className="commodore-settings-card-pool-warn" aria-hidden="true" /> : null}
      <button type="button" className="commodore-intel-link commodore-settings-card-pool-link" onClick={onOpenPool}>{t("commodore.settingsCard.poolLink")}</button>
    </div>
  );
}

export function launchLabels(t: T) {
  return {
    auto: t("commodore.board.commander.effortAuto"),
    off: t("commodore.board.launch.off"),
    fallback: t("commodore.board.launch.fallback"),
    providerRemoved: t("commodore.board.launch.providerRemoved"),
  };
}


/**
 * 고른 단추를 따라 미끄러지는 면 — 그 단추의 offsetLeft·offsetWidth 로 left·width 를 옮긴다(CSS 트랜지션).
 * 처음 자리에는 미끄러지지 않고 바로 선다(`placed` 전에는 트랜지션이 없다).
 * 목록 박스 폭은 그대로인데 단추만 넓어질 수 있어, 단추 너비도 함께 본다. 그 변화는 슬라이드 없이 바로 따라가 알약이 단추와 어긋나지 않는다.
 */
export function useSlidingIndicator(listRef: { readonly current: HTMLElement | null }, selector: string | null, key: unknown): { readonly left: number; readonly width: number; readonly placed: boolean } | null {
  const [indicator, setIndicator] = useState<{ readonly left: number; readonly width: number; readonly placed: boolean } | null>(null);
  const measure = useCallback((allowSlide: boolean) => {
    if (!selector) { setIndicator(null); return; }
    const button = listRef.current?.querySelector<HTMLElement>(selector);
    if (!button) { setIndicator(null); return; }
    setIndicator((previous) => ({ left: button.offsetLeft, width: button.offsetWidth, placed: allowSlide && previous !== null }));
  }, [listRef, selector]);

  useLayoutEffect(() => {
    measure(true);
  }, [measure, key]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || !selector || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(list);
    for (const button of list.querySelectorAll<HTMLElement>("button")) observer.observe(button);
    return () => observer.disconnect();
  }, [listRef, selector, measure]);

  return indicator;
}

/**
 * 모델 좌표 목록 — 공급자 머리 아래 모델 행이 서고, 지금 모델 행은 같은 줄 오른쪽에 강도 트랙과 Fast 를 단다(두 줄로 나누지 않는다).
 * 원천은 공유 선택기와 같은 로스터·표시 규칙이다: 로스터 밖 저장값은 「꺼짐」(공급자가 사라졌으면 「공급자 제거됨」) 띠에 남고,
 * 로스터가 비면 실행이 서는 폴백 좌표를 「폴백」으로 말한다. 행·강도·Fast 를 누르면 곧 저장한다.
 */
export function CoordinateList({ t, roster, value, fallback, labels, ariaLabel, judgment, judgmentSummary = null, guide = null, autoEffort = false, onPick }: {
  readonly t: T;
  readonly roster: ModelRoster | null;
  readonly value: ModelCoordinateValue;
  readonly fallback: ModelCoordinateValue;
  readonly labels: ReturnType<typeof launchLabels>;
  readonly ariaLabel: string;
  readonly judgment?: { readonly active: boolean; readonly onPick: () => void };
  /** 「라우팅」이 켜져 있을 때 그 행 아래에 서는 풀 요약. */
  readonly judgmentSummary?: ReactNode;
  /** 지능 점수 안내의 역할과 기준. null이면(기준값을 아직 모르면) 안내 없이 그린다. */
  readonly guide?: RoleGuide | null;
  readonly autoEffort?: boolean;
  readonly onPick: (next: Coordinates) => void;
}) {
  const display = modelCoordinateDisplay(roster, value, fallback, labels);
  const judgmentActive = judgment?.active === true;
  const activeModel = judgmentActive ? null : display.shown.model ?? null;
  const effortNow = display.shown.effort ?? null;
  // 그 모델이 받는 속도 등급만 보인다 — 속도를 받지 않는 모델에는 리스트박스가 서지 않는다.
  const speedSupported = (row: ObjectiveLaunchVariantRow) => row.fastSupported === true || row.ultrafastSupported === true;
  const speedForRow = (row: ObjectiveLaunchVariantRow): Speed => {
    if (value.speed === "ultrafast" && row.ultrafastSupported === true) return "ultrafast";
    if ((value.speed === "fast" || value.speed === "ultrafast") && row.fastSupported === true) return "fast";
    return "standard";
  };
  // 「자동」(강도 비움)은 저장값이 강도를 비울 수 있는 지휘관 좌표에만 선다 — 사령관 좌표는 늘 구체 강도로 저장된다.
  const pickEffort = (row: ObjectiveLaunchVariantRow, effort: string | null) => {
    const model = row.launch.model ?? row.id;
    onPick(effort ? { effort } : { model, ...(speedSupported(row) ? { speed: speedForRow(row) } : {}) });
  };
  const groups = roster ?? [];
  const pickRow = (row: ObjectiveLaunchVariantRow) => {
    const model = row.launch.model ?? row.id;
    if (!judgmentActive && activeModel && model === activeModel && !display.off) return;
    const effort = resolveRowEffort(row, effortNow) ?? undefined;
    onPick({ model, ...(effort ? { effort } : {}), ...(speedSupported(row) ? { speed: "standard" as const } : {}) });
  };
  const offRow = display.off && value.model ? { model: value.model, label: prettyModelId(value.model) } : null;

  return (
    <div className="commodore-composer-coord" role="radiogroup" aria-label={ariaLabel}>
      {guide && roster !== null ? <RecommendStrip t={t} guide={guide} roster={roster} activeModel={activeModel} activeEffort={effortNow} onPick={(row, effort) => {
        const model = row.launch.model ?? row.id;
        onPick({ model, effort, ...(speedSupported(row) ? { speed: "standard" as const } : {}) });
      }} /> : null}
      {judgment ? (
        <button type="button" role="radio" aria-checked={judgmentActive} className={`commodore-composer-row is-extra${judgmentActive ? " is-active" : ""}`} onClick={() => { if (!judgmentActive) judgment.onPick(); }}>
          <CommodoreJudgmentMark />
          <span className="commodore-composer-row-label is-inline">
            <span className="commodore-composer-row-title">{t("commodore.settings.commanderJudgment")}</span>
            <small>{t("commodore.settings.commanderJudgmentHint")}</small>
          </span>
          <Check on={judgmentActive} />
        </button>
      ) : null}
      {judgmentActive && judgmentSummary ? judgmentSummary : null}
      {roster === null ? <p className="commodore-composer-panel-note">{t("commodore.board.launch.loading")}</p> : null}
      {roster !== null && roster.length === 0 ? (
        <p className="roster-fallback-note"><span className="roster-fallback-badge">{labels.fallback}</span><span className="roster-fallback-copy">{t("commodore.board.launch.empty")}</span></p>
      ) : null}
      {groups.map((group) => {
        const provider = launchProviderFromGroupId(group.id);
        return (
          <div key={group.id} className="commodore-composer-group">
            <p className="commodore-composer-group-caption">{group.label}</p>
            {group.rows.map((row) => {
              const model = row.launch.model ?? row.id;
              const active = activeModel !== null && !display.off && findRosterRow(roster, activeModel) === row;
              const hasTrack = active && (row.chips?.length ?? 0) > 0;
              const readout = active && guide ? (
                <ScoreReadout
                  key={`${row.id}:readout`}
                  t={t}
                  guide={guide}
                  row={row}
                  effort={hasTrack ? resolveRowEffort(row, effortNow) : null}
                />
              ) : null;
              return [
                <div key={row.id} className={`commodore-composer-row-line${active ? " is-active" : ""}`}>
                  <button type="button" role="radio" aria-checked={active} className={`commodore-composer-row${active ? " is-active" : ""}`} onClick={() => pickRow(row)}>
                    <ProviderMark provider={provider ?? launchProviderFromModelId(model)} />
                    <span className="commodore-composer-row-label">{row.label}</span>
                    {!active && guide ? <RowIntelligence t={t} guide={guide} row={row} /> : null}
                    {active && !hasTrack && !speedSupported(row) ? <Check on /> : null}
                  </button>
                  {hasTrack ? (
                    <EffortSegment
                      row={row}
                      value={resolveRowEffort(row, effortNow)}
                      auto={autoEffort ? labels.auto : null}
                      ariaLabel={t("commodore.board.commander.effortAria")}
                      qualifies={guide ? (effort) => (rowScores(row)[effort] ?? -1) >= guide.threshold : null}
                      scoreTitle={guide ? (effort) => {
                        const score = rowScores(row)[effort];
                        return typeof score === "number" ? t("commodore.intel.effortTitle", { effort: effortWord(effort), n: score }) : t("commodore.intel.effortTitleNone", { effort: effortWord(effort) });
                      } : null}
                      onPick={(effort) => pickEffort(row, effort)}
                    />
                  ) : null}
                  {active && speedSupported(row) ? (
                    <Select
                      className="commodore-composer-speed"
                      popupClassName="commodore-composer-speed-popup"
                      compact
                      label={t("commodore.settings.speedAria")}
                      value={speedForRow(row)}
                      options={[
                        { value: "standard", label: t("commodore.settings.speedStandard") },
                        ...(row.fastSupported === true ? [{ value: "fast", label: t("commodore.settings.fast") }] : []),
                        ...(row.ultrafastSupported === true ? [{ value: "ultrafast", label: t("commodore.settings.ultrafast") }] : []),
                      ]}
                      onChange={(next) => onPick({ model, ...(effortNow ? { effort: effortNow } : {}), speed: next as Speed })}
                    />
                  ) : null}
                </div>,
                readout,
              ];
            })}
          </div>
        );
      })}
      {offRow ? (
        <div className="commodore-composer-group">
          <p className="commodore-composer-group-caption is-off">{display.removedProvider ? labels.providerRemoved : labels.off}</p>
          <div className="commodore-composer-row-line is-active">
            <span className="commodore-composer-row is-active is-off" aria-current="true">
              {display.removedProvider ? <span className="fc-coord-provider-name">{display.removedProvider}</span> : null}
              <span className="commodore-composer-row-label">{offRow.label}</span>
            </span>
          </div>
          <p className="commodore-composer-panel-note">{t("commodore.board.launch.chooseAnotherModel")}</p>
        </div>
      ) : null}
    </div>
  );
}

function Check({ on }: { readonly on: boolean }) {
  return <svg className={`commodore-composer-check${on ? " is-on" : ""}`} viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-6.5" /></svg>;
}

/**
 * 같은 줄 오른쪽의 강도 알약 — 행이 내놓는 강도 낱말(로스터 칩)이 한 줄에 서고, 고른 단 밑을 면 하나가 미끄러진다. 누르면 곧 저장하고,
 * 저장이 돌아오기 전에도 고른 자리로 먼저 옮긴다. 방향키로 옮기며 고른다.
 */
function EffortSegment({ row, value, auto, ariaLabel, qualifies = null, scoreTitle = null, onPick }: {
  readonly row: ObjectiveLaunchVariantRow;
  readonly value: string | null;
  readonly auto: string | null;
  readonly ariaLabel: string;
  /** 지능 점수가 역할 기준에 닿는 강도 — 그 단 아래에 점을 찍는다. */
  readonly qualifies?: ((effort: string) => boolean) | null;
  readonly scoreTitle?: ((effort: string) => string) | null;
  readonly onPick: (effort: string | null) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [optimistic, setOptimistic] = useState<{ readonly effort: string | null } | null>(null);
  useEffect(() => { setOptimistic(null); }, [value]);
  const options: readonly { readonly id: string | null; readonly label: string }[] = [
    ...(auto !== null ? [{ id: null, label: auto }] : []),
    ...(row.chips ?? []).map((chip) => ({ id: chip.id, label: chip.label })),
  ];
  const current = optimistic ? optimistic.effort : value;
  const indicator = useSlidingIndicator(listRef, `[data-effort="${current ?? "auto"}"]`, `${row.id}:${current ?? "auto"}:${options.length}`);
  const choose = (effort: string | null) => {
    if (effort === current) return;
    setOptimistic({ effort });
    onPick(effort);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const at = Math.max(0, options.findIndex((option) => option.id === current));
    const next = options[Math.min(options.length - 1, Math.max(0, at + (event.key === "ArrowRight" ? 1 : -1)))];
    if (!next) return;
    choose(next.id);
    listRef.current?.querySelector<HTMLButtonElement>(`[data-effort="${next.id ?? "auto"}"]`)?.focus();
  };
  return (
    <div ref={listRef} className="commodore-composer-effort" role="radiogroup" aria-label={ariaLabel} onKeyDown={onKeyDown}>
      {indicator ? <span className={`commodore-composer-indicator${indicator.placed ? " is-placed" : ""}`} style={{ left: indicator.left, width: indicator.width }} aria-hidden="true" /> : null}
      {options.map((option) => (
        <button
          key={option.id ?? "auto"}
          type="button"
          role="radio"
          data-effort={option.id ?? "auto"}
          className={option.id !== null && qualifies?.(option.id) ? "is-qualified" : undefined}
          title={option.id !== null && scoreTitle ? scoreTitle(option.id) : undefined}
          aria-checked={option.id === current}
          tabIndex={option.id === current ? 0 : -1}
          onClick={() => choose(option.id)}
        >{option.label}</button>
      ))}
    </div>
  );
}

/**
 * 추천 바로가기 줄 — 역할 기준에 닿는 모델을 그 가장 낮은 강도와 함께 모은다. 그 강도의 점수가 높은 순이고,
 * 같으면 로스터 순서다. 누르면 그 모델·강도로 바로 바뀐다.
 */
function RecommendStrip({ t, guide, roster, activeModel, activeEffort, onPick }: {
  readonly t: T;
  readonly guide: RoleGuide;
  readonly roster: ModelRoster;
  readonly activeModel: string | null;
  readonly activeEffort: string | null;
  readonly onPick: (row: ObjectiveLaunchVariantRow, effort: string) => void;
}) {
  const picks = roster.flatMap((group) => group.rows.flatMap((row) => {
    const pick = qualifying(rowScores(row), rowLadder(row), guide.threshold);
    return pick ? [{ row, provider: launchProviderFromGroupId(group.id) ?? launchProviderFromModelId(row.launch.model ?? row.id), ...pick }] : [];
  })).map((item, index) => ({ ...item, index })).sort((left, right) => right.score - left.score || left.index - right.index);
  if (picks.length === 0) return null;
  return (
    <div className="commodore-intel-rec" role="group" aria-label={t("commodore.intel.recHead")}>
      <div className="commodore-intel-rec-head">
        <RankMark role={guide.role} />
        <span>{t("commodore.intel.recHead")}</span>
        <small>{t("commodore.intel.recNote", { n: guide.threshold })}</small>
      </div>
      <div className="commodore-intel-rec-list">
        {picks.map((item) => {
          const model = item.row.launch.model ?? item.row.id;
          const on = activeModel !== null && findRosterRow(roster, activeModel) === item.row && activeEffort === item.effort;
          return (
            <button
              key={item.row.id}
              type="button"
              className={`commodore-intel-rec-chip${on ? " is-on" : ""}`}
              aria-pressed={on}
              title={t("commodore.intel.recPickTitle", { model: item.row.label, effort: effortWord(item.effort), n: item.score })}
              data-model={model}
              onClick={() => onPick(item.row, item.effort)}
            >
              <ProviderMark provider={item.provider} />
              <span>{item.row.label}</span>
              <span className="commodore-intel-rec-eff">{effortWord(item.effort)}</span>
              <span className="commodore-intel-rec-score">{item.score}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 지휘관 「라우팅」 행 아래 — 지금 풀의 추천 모델(켜 둔 강도 기준, MAX 포함)과 지금 못 쓰는 모델 수. 없어도 경고하지 않는다. */
export function JudgmentPoolSummary({ t, pool, guide, onOpenPool }: {
  readonly t: T;
  readonly pool: RoutingPoolData;
  readonly guide: RoleGuide;
  readonly onOpenPool: () => void;
}) {
  if (pool.loading || pool.unavailable) return null;
  if (pool.entries.length === 0) {
    return (
      <p className="commodore-intel-judge">
        <span className="commodore-intel-dot" aria-hidden="true" />
        {t("commodore.intel.judgeEmpty")}
        <button type="button" className="commodore-intel-link" onClick={onOpenPool}>{t("commodore.settingsCard.poolLink")}</button>
      </p>
    );
  }
  const ready = pool.entries.filter((item) => item.status.kind === "ok" && item.lead);
  const resting = pool.entries.filter((item) => item.status.kind !== "ok" && item.lead);
  if (ready.length === 0) {
    return (
      <p className="commodore-intel-judge">
        <span className="commodore-intel-dot" aria-hidden="true" />
        {t("commodore.intel.judgeNone", { t: guide.threshold })}
        <button type="button" className="commodore-intel-link" onClick={onOpenPool}>{t("commodore.settingsCard.poolLink")}</button>
      </p>
    );
  }
  return (
    <p className="commodore-intel-judge">
      <RankMark role="lead" />
      {t("commodore.intel.judgeSome", { n: ready.length, total: pool.entries.length })}
      {ready.map((item) => (
        <span key={item.entry.id} className="commodore-intel-judge-who">
          <ProviderMark provider={item.provider} />
          {item.name}
          {item.lead ? <small>{t("commodore.intel.from", { effort: effortWord(item.lead.effort) })}</small> : null}
        </span>
      ))}
      {resting.length > 0 ? <small>· {t("commodore.intel.judgeResting", { n: resting.length })}</small> : null}
      {ready.some((item) => item.lead?.effort === "max") ? <small>· {t("commodore.intel.insMaxOnly")}</small> : null}
    </p>
  );
}
