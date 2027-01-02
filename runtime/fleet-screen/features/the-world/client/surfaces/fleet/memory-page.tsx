import type { ConsoleLocale } from "@fleet-console/i18n";
import {
  isDefaultMemoryBranch,
  memoryBranches,
  MEMORY_STALE_MS,
  type DefaultMemoryBranch,
} from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { memo, useCallback, useEffect, useMemo, useState } from "react";

import { aggregateWorldTheaters, type WorldUniqueTheaterEntry } from "../../../shared/world-theater-aggregation.js";
import type {
  WorldActorSpec,
  WorldCommodoreMemoryState,
  WorldMemoryBranch,
  WorldMemoryConsolidationStatus,
  WorldMemoryEntry,
  WorldSnapshot,
} from "../../../shared/world-types.js";
import type { TheWorldClientDeps } from "../../deps.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../../i18n/index.js";
import { KitButton, KitPage, KitSeg, KitStatus } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import { WorldPanelSelect } from "../world-panel-controls.js";
import { indexCommodoreActors } from "../world-panel-data.js";
import { PageEmpty, PageFace, PageSearch } from "./page-parts.js";

type MemoryMode = "search" | "compare";
type BranchFilter = "all" | WorldMemoryBranch;

export interface WorldMemoryPageProps {
  readonly snapshot: WorldSnapshot;
  readonly deps: TheWorldClientDeps;
  readonly locale: ConsoleLocale | undefined;
  readonly initialMode?: MemoryMode | undefined;
  readonly initialSharedTheaterId?: string | undefined;
  readonly deepLinkNonce?: number | undefined;
  readonly onQuoteToCommodore?: ((commodoreId: string) => void) | undefined;
  readonly onConsolidationTriggered?: ((commodoreId: string) => void) | undefined;
}

interface MemoryItem {
  readonly key: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly entry: WorldMemoryEntry;
}

interface ConsolidateFeedback {
  readonly commodoreId: string;
  readonly status: WorldMemoryConsolidationStatus | "pending" | "error";
}

const BRANCH_KEYS: Readonly<Record<"all" | DefaultMemoryBranch, TheWorldMessageKey>> = {
  all: "theWorld.memory.branchAll",
  person: "theWorld.memory.branchPerson",
  theater: "theWorld.memory.branchTheater",
  lessons: "theWorld.memory.branchLessons",
  crew: "theWorld.memory.branchCrew",
};

const FEEDBACK_KEYS: Readonly<Record<ConsolidateFeedback["status"], TheWorldMessageKey>> = {
  pending: "theWorld.memory.consolidatePending",
  started: "theWorld.memory.consolidateStarted",
  queued: "theWorld.memory.consolidateQueued",
  already_running: "theWorld.memory.consolidateAlreadyRunning",
  no_candidates: "theWorld.memory.consolidateNoCandidates",
  unavailable: "theWorld.memory.consolidateUnavailable",
  error: "theWorld.memory.consolidateError",
};

/** 제목 줄에 나란히 놓는 갈래의 수. 갈래가 더 많거나 창이 좁으면 고르기 목록으로 바뀐다. */
const SEG_BRANCH_MAX = 5;

const AURA_TRIGGER_STATUSES: ReadonlySet<WorldMemoryConsolidationStatus> = new Set(["started", "queued", "already_running"]);
const EMPTY_MEMORY_MAP: Readonly<Record<string, WorldCommodoreMemoryState>> = {};
const useEmptyCommodoreMemories = (): Readonly<Record<string, WorldCommodoreMemoryState>> => EMPTY_MEMORY_MAP;

const memoryKey = (commodoreId: string, entry: WorldMemoryEntry): string => `${commodoreId}:${entry.ref}`;
const touchedAt = (entry: WorldMemoryEntry): number => entry.updated || entry.created;
const normalizeToken = (value: string): string => value.toLowerCase().replace(/[\s_-]+/g, "");

function isEntryRelatedToTheater(entry: WorldMemoryEntry, theater: WorldUniqueTheaterEntry): boolean {
  const label = theater.label.trim().toLowerCase();
  const compact = normalizeToken(theater.label);
  const id = theater.theaterId.trim().toLowerCase();
  const raw = `${entry.topic} ${entry.slug} ${entry.title} ${entry.description} ${entry.why} ${entry.how}`;
  const text = raw.toLowerCase();
  if (label.length >= 2 && text.includes(label)) return true;
  if (compact.length >= 3 && normalizeToken(raw).includes(compact)) return true;
  if (id.length >= 3 && !/^[0-9a-f-]{24,}$/i.test(id) && text.includes(id)) return true;
  // 구역 이름의 뜻 있는 낱말(예: "nebula")이 구역 갈래의 주제나 제목에 있는지 한 번 더 본다.
  if (entry.branch !== "theater") return false;
  const head = `${entry.topic} ${entry.title} ${entry.slug}`.toLowerCase();
  return label.split(/[\s/_-]+/).some((token) => token.length >= 4 && head.includes(token));
}

function formatShortDate(epochMs: number, locale: ConsoleLocale | undefined): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return "";
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ko-KR", { month: "short", day: "numeric" }).format(epochMs);
}

function buildQuoteDraft(entry: WorldMemoryEntry, branchLabel: string, prefix: string): string {
  const scope = entry.topic ? `${branchLabel}/${entry.topic}` : branchLabel;
  const summary = (entry.description || entry.why || entry.how || "").trim();
  return `${[`[${prefix} · ${scope}] ${entry.title}`, ...(summary ? [`> ${summary}`] : [])].join("\n")}\n`;
}

/**
 * 함대 창의 「기억 서고」 화면: 왼쪽에서 고르고 오른쪽에서 읽는다.
 * - 함께 아는 구역을 고르면 사령관마다 아는 것을 나란히 견준다.
 * - 인용은 대화 입력칸에 적어 두기만 하고 보내지 않는다(`fillCommodoreChatDraft`).
 * 원시 `path`는 보이지 않는다.
 */
export const WorldMemoryPage = memo(function WorldMemoryPage({
  snapshot,
  deps,
  locale,
  initialMode,
  initialSharedTheaterId,
  deepLinkNonce,
  onQuoteToCommodore,
  onConsolidationTriggered,
}: WorldMemoryPageProps) {
  const t = getWorldT(locale);
  const [mode, setMode] = useState<MemoryMode>(initialMode ?? "search");
  const [query, setQuery] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [commodoreFilter, setCommodoreFilter] = useState("all");
  const [branch, setBranch] = useState<BranchFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [theaterId, setTheaterId] = useState(initialSharedTheaterId ?? "");
  const [everyMemory, setEveryMemory] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [consolidatingId, setConsolidatingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ConsolidateFeedback | null>(null);

  useEffect(() => {
    if (deepLinkNonce === undefined) return;
    if (initialMode) setMode(initialMode);
    if (initialSharedTheaterId) setTheaterId(initialSharedTheaterId);
  }, [deepLinkNonce, initialMode, initialSharedTheaterId]);

  const actorByCommodoreId = useMemo(() => indexCommodoreActors(snapshot.actors), [snapshot.actors]);
  const nameById = useMemo(() => {
    const names = new Map<string, string>();
    for (const v of snapshot.villages) if (v.commodoreId && !names.has(v.commodoreId)) names.set(v.commodoreId, v.label);
    for (const [id, actor] of actorByCommodoreId) if (!names.has(id)) names.set(id, actor.name);
    return new Map([...names].sort(([, a], [, b]) => a.localeCompare(b)));
  }, [actorByCommodoreId, snapshot.villages]);
  const commodoreIds = useMemo(() => [...nameById.keys()], [nameById]);

  const memories = (deps.useAllCommodoreMemories ?? useEmptyCommodoreMemories)(commodoreIds, { enabled: true });
  const states = commodoreIds.map((id) => memories[id]);
  const failedCount = states.filter((state) => state?.failed).length;
  const loading = commodoreIds.length > 0 && !states.some((state) => state?.loaded || state?.entries.length);

  const items = useMemo(() => {
    const list: MemoryItem[] = [];
    for (const [commodoreId, commodoreName] of nameById) {
      for (const entry of memories[commodoreId]?.entries ?? []) list.push({ key: memoryKey(commodoreId, entry), commodoreId, commodoreName, entry });
    }
    return list.sort((a, b) => touchedAt(b.entry) - touchedAt(a.entry));
  }, [memories, nameById]);

  const ofCommodore = useMemo(
    () => (commodoreFilter === "all" ? items : items.filter((item) => item.commodoreId === commodoreFilter)),
    [commodoreFilter, items],
  );
  const branches = useMemo(() => {
    const held = ofCommodore.map((item) => ({ branch: item.entry.branch }));
    return memoryBranches(held).filter((value) => held.some((entry) => entry.branch === value));
  }, [ofCommodore]);
  useEffect(() => {
    if (branch !== "all" && !branches.includes(branch)) setBranch("all");
  }, [branch, branches]);

  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => ofCommodore.filter(({ commodoreName, entry }) => (
    (branch === "all" || entry.branch === branch)
    && (!needle || [entry.title, entry.description, entry.topic, entry.why, entry.how, commodoreName].some((text) => text.toLowerCase().includes(needle)))
  )), [branch, needle, ofCommodore]);
  const selected = shown.find((item) => item.key === selectedKey) ?? shown[0] ?? null;

  const sharedTheaters = useMemo(() => aggregateWorldTheaters(snapshot.villages).sharedTheaters, [snapshot.villages]);
  const theater = sharedTheaters.find((entry) => entry.theaterId === theaterId) ?? sharedTheaters[0] ?? null;
  const sides = useMemo(() => (theater?.owners ?? []).map((owner) => {
    const entries = [...(memories[owner.commodoreId]?.entries ?? [])].sort((a, b) => touchedAt(b) - touchedAt(a));
    return { owner, entries, matched: entries.filter((entry) => isEntryRelatedToTheater(entry, theater!)) };
  }), [memories, theater]);

  const branchLabel = (value: BranchFilter) => (value === "all" || isDefaultMemoryBranch(value) ? t(BRANCH_KEYS[value]) : value);
  const branchOptions = (["all", ...branches] as BranchFilter[]).map((value) => ({ value, label: branchLabel(value) }));

  const refresh = async () => {
    if (refreshing || !deps.refreshCommodoreMemories) return;
    playDistrictHover();
    setRefreshing(true);
    try {
      await deps.refreshCommodoreMemories(commodoreIds);
    } finally {
      setRefreshing(false);
    }
  };

  const quote = (item: MemoryItem) => {
    playDistrictSelect();
    deps.fillCommodoreChatDraft?.(item.commodoreId, buildQuoteDraft(item.entry, branchLabel(item.entry.branch), t("theWorld.memory.quotePrefix")), { preserveExisting: true });
    onQuoteToCommodore?.(item.commodoreId);
  };

  const consolidate = async (commodoreId: string) => {
    if (consolidatingId !== null || !deps.consolidateCommodoreMemory) return;
    playDistrictSelect();
    setConsolidatingId(commodoreId);
    setFeedback({ commodoreId, status: "pending" });
    try {
      const { status } = await deps.consolidateCommodoreMemory(commodoreId);
      setFeedback({ commodoreId, status });
      if (AURA_TRIGGER_STATUSES.has(status)) onConsolidationTriggered?.(commodoreId);
    } catch {
      setFeedback({ commodoreId, status: "error" });
    } finally {
      setConsolidatingId(null);
    }
  };

  const select = useCallback((key: string) => {
    playDistrictHover();
    setSelectedKey(key);
  }, []);

  const consolidateButton = (commodoreId: string, size?: "sm") => (deps.consolidateCommodoreMemory ? (
    <KitButton
      tone="soft"
      size={size}
      data-testid="world-memory-consolidate-btn"
      data-commodore-id={commodoreId}
      aria-label={t("theWorld.memory.consolidateAria", { name: nameById.get(commodoreId) ?? commodoreId })}
      disabled={consolidatingId !== null}
      onClick={() => void consolidate(commodoreId)}
    >
      {t(consolidatingId === commodoreId ? "theWorld.memory.consolidateBusy" : "theWorld.fleet2.mem.tidy")}
    </KitButton>
  ) : null);
  const feedbackLine = (commodoreId: string) => (feedback?.commodoreId === commodoreId ? (
    <p className="twk-sub" role="status" data-testid="world-memory-consolidate-feedback" data-status={feedback.status} data-commodore-id={commodoreId}>
      {t(FEEDBACK_KEYS[feedback.status], { name: nameById.get(commodoreId) ?? commodoreId })}
    </p>
  ) : null);
  const failedNote = failedCount > 0 ? <p className="twk-page-error">{t("theWorld.memory.failedNote", { count: failedCount })}</p> : null;

  if (mode === "compare") {
    return (
      <KitPage
        tools={(
          <>
            <KitButton icon="chevronLeft" data-testid="world-memory-mode-search" onClick={() => { playDistrictHover(); setMode("search"); }}>{t("theWorld.fleet2.mem.back")}</KitButton>
            <span className="twk-sp" />
            {theater ? (
              <KitSeg
                value={everyMemory ? "every" : "theater"}
                label={t("theWorld.fleet2.mem.scope")}
                options={[{ value: "theater", label: t("theWorld.fleet2.mem.thisTheater") }, { value: "every", label: t("theWorld.fleet2.mem.everyMemory") }]}
                onChange={(value) => { playDistrictHover(); setEveryMemory(value === "every"); }}
              />
            ) : null}
          </>
        )}
      >
        {theater ? (
          <div className="twk-two twk-mem-compare" data-testid="world-memory-compare">
            <div className="twk-scroll">
              <p className="twk-cap">{t("theWorld.fleet2.mem.shared", { count: sharedTheaters.length })}</p>
              {sharedTheaters.map((entry) => (
                <button key={entry.theaterId} type="button" className={`twk-row${entry === theater ? " is-on" : ""}`} aria-pressed={entry === theater} data-testid="world-memory-compare-theater" onClick={() => { playDistrictHover(); setTheaterId(entry.theaterId); }}>
                  <WorldIcon name="pin" size={16} />
                  <span className="twk-main twk-one">{entry.label}</span>
                  <span className="twk-dim">{t("theWorld.fleet2.mem.owners", { count: entry.owners.length })}</span>
                </button>
              ))}
            </div>
            <div className="twk-scroll twk-mem-sides">
              {failedNote}
              {sides.map(({ owner, entries, matched }) => {
                const list = everyMemory ? entries : matched;
                return (
                  <section key={owner.commodoreId} data-commodore-id={owner.commodoreId}>
                    <header>
                      <PageFace actor={actorByCommodoreId.get(owner.commodoreId)} />
                      <b className="twk-main twk-one">{owner.commodoreName}</b>
                      {consolidateButton(owner.commodoreId, "sm")}
                    </header>
                    <p className="twk-sub">{t("theWorld.fleet2.mem.counts", { matched: matched.length, total: entries.length })}</p>
                    {feedbackLine(owner.commodoreId)}
                    {list.map((entry) => (
                      <button
                        key={entry.ref}
                        type="button"
                        className="twk-row"
                        title={t("theWorld.fleet2.mem.read")}
                        onClick={() => {
                          select(memoryKey(owner.commodoreId, entry));
                          setQuery("");
                          setBranch("all");
                          setCommodoreFilter("all");
                          setMode("search");
                        }}
                      >
                        <span className="twk-main"><b>{entry.title}</b><span className="twk-sub">{entry.description}</span></span>
                      </button>
                    ))}
                  </section>
                );
              })}
            </div>
          </div>
        ) : <div className="twk-body"><PageEmpty>{t("theWorld.memory.compareEmpty")}</PageEmpty></div>}
      </KitPage>
    );
  }

  return (
    <KitPage
      tools={(
        <>
          <PageSearch value={query} onChange={setQuery} label={t("theWorld.fleet2.mem.search")} clearLabel={t("theWorld.memory.searchClearAria")} testId="world-memory-search" />
          {branchOptions.length <= SEG_BRANCH_MAX ? (
            <KitSeg className="twk-mem-seg" value={branch} label={t("theWorld.memory.filterBranchAria")} options={branchOptions} testId={(value) => `world-memory-branch-${value}`} onChange={(value) => { playDistrictHover(); setBranch(value); }} />
          ) : null}
          <span className={branchOptions.length <= SEG_BRANCH_MAX ? "twk-mem-pick" : undefined}>
            <WorldPanelSelect kind="page" value={branch} ariaLabel={t("theWorld.memory.filterBranchAria")} testId="world-memory-branch" options={branchOptions} onChange={setBranch} />
          </span>
          <KitButton icon="filter" label={t("theWorld.fleet2.filter")} on={filterOpen || commodoreFilter !== "all"} aria-expanded={filterOpen} onClick={() => { playDistrictHover(); setFilterOpen((prev) => !prev); }} />
        </>
      )}
    >
      {filterOpen ? (
        <div className="twk-page-filter">
          <WorldPanelSelect
            kind="page"
            value={commodoreFilter}
            ariaLabel={t("theWorld.memory.filterCommodoreAria")}
            testId="world-memory-filter-commodore"
            options={[
              { value: "all", label: t("theWorld.fleet2.everyone") },
              // 기억이 많은 사령관부터 보인다. 같으면 이름순이다.
              ...[...nameById].map(([value, name]) => ({ value, name, count: memories[value]?.entries.length ?? 0 }))
                .sort((a, b) => b.count - a.count)
                .map(({ value, name, count }) => ({ value, label: `${name} ${count}` })),
            ]}
            onChange={setCommodoreFilter}
          />
          {deps.refreshCommodoreMemories ? (
            <KitButton icon="retry" aria-label={t("theWorld.memory.refreshAria")} disabled={refreshing || commodoreIds.length === 0} onClick={() => void refresh()}>
              {t(refreshing ? "theWorld.memory.refreshingBtn" : "theWorld.memory.refreshBtn")}
            </KitButton>
          ) : null}
        </div>
      ) : null}
      <div className="twk-two twk-mem" data-testid="world-memory-archive">
        <div className="twk-scroll">
          {failedNote}
          {shown.length === 0 ? (
            <PageEmpty>{t(loading ? "theWorld.memory.loading" : items.length === 0 ? "theWorld.memory.emptyAll" : "theWorld.memory.emptyFiltered")}</PageEmpty>
          ) : shown.map((item) => <MemoryRow key={item.key} item={item} actor={actorByCommodoreId.get(item.commodoreId)} on={item === selected} onSelect={select} />)}
          {sharedTheaters.length > 0 ? (
            <>
              <p className="twk-cap">{t("theWorld.fleet2.mem.shared", { count: sharedTheaters.length })}</p>
              <button type="button" className="twk-row twk-mem-go" data-testid="world-memory-mode-compare" onClick={() => { playDistrictHover(); setMode("compare"); }}>
                <WorldIcon name="crew" size={18} />
                <span className="twk-main">{t("theWorld.fleet2.mem.compare")}</span>
                <WorldIcon name="chevronRight" size={14} />
              </button>
            </>
          ) : null}
        </div>
        {selected ? (
          <div key={selected.key} className="twk-det twk-mem-read" data-commodore-id={selected.commodoreId}>
            <div className="twk-scroll">
              <h3>{selected.entry.title}</h3>
              <p className="twk-sub">{t("theWorld.fleet2.mem.of", { name: selected.commodoreName, branch: branchLabel(selected.entry.branch) })}</p>
              <p className="twk-sub">{[selected.entry.topic, formatShortDate(touchedAt(selected.entry), locale)].filter(Boolean).join(", ")}</p>
              {selected.entry.verified > 0 && Date.now() - selected.entry.verified > MEMORY_STALE_MS ? <KitStatus kind="ask">{t("theWorld.memory.staleBadge")}</KitStatus> : null}
              {selected.entry.description ? <p>{selected.entry.description}</p> : null}
              {selected.entry.why ? <><b>{t("theWorld.memory.whyLabel")}</b><p>{selected.entry.why}</p></> : null}
              {selected.entry.how ? <><b>{t("theWorld.memory.howLabel")}</b><p>{selected.entry.how}</p></> : null}
            </div>
            {feedbackLine(selected.commodoreId)}
            <KitButton tone="pri" data-testid="world-memory-quote-btn" data-commodore-id={selected.commodoreId} aria-label={t("theWorld.memory.quoteAria", { name: selected.commodoreName })} onClick={() => quote(selected)}>{t("theWorld.fleet2.mem.quote")}</KitButton>
            {consolidateButton(selected.commodoreId)}
          </div>
        ) : null}
      </div>
    </KitPage>
  );
});

const MemoryRow = memo(function MemoryRow({ item, actor, on, onSelect }: {
  readonly item: MemoryItem;
  readonly actor: WorldActorSpec | undefined;
  readonly on: boolean;
  readonly onSelect: (key: string) => void;
}) {
  return (
    <button type="button" className={`twk-row${on ? " is-on" : ""}`} aria-pressed={on} title={item.commodoreName} onClick={() => onSelect(item.key)}>
      <PageFace actor={actor} />
      <span className="twk-main"><b className="twk-one">{item.entry.title}</b><span className="twk-sub twk-one">{item.entry.description || item.entry.why || item.entry.how}</span></span>
    </button>
  );
});
