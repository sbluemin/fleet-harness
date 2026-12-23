import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Translate } from "@fleet-console/i18n";
import { PlusGlyph } from "@fleet-console/ui/react";

import { isDefaultMemoryBranch, memoryBranches, MEMORY_STALE_MS, type MemoryBranch, type MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { CommodoreRunStatus, CommodoreState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  MAP_RECENT_MS,
  countMapExplicitLinks,
  matchMapQuery,
  type MapDisplayLabels,
  type MapGraph,
  type MapNode,
  type MapStatusFilter,
} from "./map-graph.js";
import {
  MEMORY_BRANCH_HINT,
  MemoryHighlight,
  memoryDay,
  memoryExcerpt,
  memoryLinks,
  textExcerpt,
} from "../commodore-memory.js";
import { CommodoreAvatar } from "../commodore-avatar.js";
import type { CommodoreMessageKey } from "../i18n/index.js";

type T = Translate<CommodoreMessageKey>;

const SHARED_INITIAL_LIMIT = 8;

/** 지도·우측 상세가 같은 화면 언어 표기를 쓰도록 공통 라벨 묶음을 만든다. */
export function mapDisplayLabels(t: T, branchName: (branch: MemoryBranch) => string): MapDisplayLabels {
  return {
    description: t("commodore.description.label"),
    branch: branchName,
  };
}

/** 기억 상세의 「채팅에서 재검증·수정 요청」 단추가 입력창 초안에 채울 문장 — ref와 제목을 함께 싣는다. */
export function formatMemoryReviewDraft(t: T, entry: MemoryEntry): string {
  return t("commodore.map.reviewDraft", { title: entry.title, ref: entry.ref });
}

/** 사령관 요약에 싣는 값 — 없는 항목은 뺀다(`없음` 문구 금지). */
export interface MapPanelFacts {
  readonly model: string | null;
  readonly session: number | null;
  readonly actions: number | null;
}

/** 화면 상태(view.run·defaults)에서 요약 사실을 뽑는다. */
export function mapPanelFacts(run: CommodoreRunStatus | null | undefined, defaultsModel: string | null | undefined): MapPanelFacts {
  const totals = run?.totals;
  return {
    model: run?.session?.model ?? defaultsModel ?? null,
    session: totals && totals.session > 0 ? totals.session : null,
    actions: totals && totals.actions > 0 ? totals.actions : null,
  };
}

export interface MapPanelProps {
  readonly t: T;
  readonly commodoreId: string;
  /** 고른 노드 — 없으면 검색 결과(검색 중) 또는 사령관 요약. */
  readonly node: MapNode | null;
  readonly state: CommodoreState;
  readonly entries: readonly MemoryEntry[];
  readonly graph: MapGraph;
  /** 갈래 필터로 `links: false`가 된 그래프 대신 요약 통계·검색이 읽을 전체 그래프. */
  readonly fullGraph?: MapGraph;
  readonly facts: MapPanelFacts;
  readonly branchName: (branch: MemoryBranch) => string;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
  /** 요약의 「+ 설명 추가」에서 한 번에 편집까지 연다. 없으면 `onSelect`로 대신한다. */
  readonly onQuickEdit?: (target: "desc") => void;
  /** 요약·검색 상태에서 패널 자체를 접는다(데스크톱 부유 인스펙터 전용). */
  readonly onDismiss?: () => void;
  /** 레일 안에서는 공용 머리(아바타·이름)가 있으니 요약 머리를 뺀다. */
  readonly compactSummary?: boolean;
  /**
   * 사람이 고치는 설명 — 데스크톱 오른쪽 사이드바가 설명 편집 조각을 넘긴다. 있으면 설명 노드는 설명 편집을
   * 읽기 전용 글 대신 세우고, 요약은 비어 있을 때 편집 입구를 둔다. 없으면(폰) 읽기 전용이다.
   */
  readonly editors?: MapPanelEditors;
  /** 현재 검색 질의 — 비어 있지 않고 선택 노드가 없으면 발췌가 있는 검색 결과 목록을 낸다. */
  readonly query?: string;
  /** 무대가 visible ∩ hits 순서로 추린 검색 일치 노드 id 목록. */
  readonly searchMatches?: readonly string[];
  /** 검색 입력에서 방향키로 가리킨 활성 행 id. */
  readonly activeSearchId?: string | null;
  /** 상태 필터(`stale`: 30일 미검증, `fresh`: 최근 7일 갱신). */
  readonly statusFilter?: MapStatusFilter | null;
  readonly onStatusFilter?: (next: MapStatusFilter | null) => void;
  /** 기억 상세에서 채팅 모드로 전환하며 ref·제목 초안을 채운다(미전송·읽기 전용 정책 유지). */
  readonly onRequestReview?: (entry: MemoryEntry) => void;
  /** 출처 목표 상세에서 해당 목표의 지휘관 대화를 바로 연다(단건 출처 포함). */
  readonly onOpenObjective?: (objectiveId: string) => void;
}

export interface MapPanelEditors {
  readonly description: ReactNode;
}

interface CrumbItem {
  readonly label: string;
  /** `null`이면 선택 해제(검색 결과 또는 사령관 요약으로 복귀), 문자열이면 그 노드 선택. */
  readonly id?: string | null;
}

function isMemoryStale(entry: MemoryEntry, now: number): boolean {
  return now - entry.verified > MEMORY_STALE_MS;
}

function isMemoryFresh(entry: MemoryEntry, now: number): boolean {
  return now - entry.updated <= MAP_RECENT_MS;
}

function matchesStatusFilter(entry: MemoryEntry, statusFilter: MapStatusFilter | null | undefined, now: number): boolean {
  if (!statusFilter) return true;
  return statusFilter === "stale" ? isMemoryStale(entry, now) : isMemoryFresh(entry, now);
}

function rowStatusOf(entry: MemoryEntry, statusFilter: MapStatusFilter | null | undefined, now: number): MapStatusFilter | null {
  if (statusFilter === "fresh" && isMemoryFresh(entry, now)) return "fresh";
  if (statusFilter === "stale" && isMemoryStale(entry, now)) return "stale";
  if (isMemoryStale(entry, now)) return "stale";
  if (isMemoryFresh(entry, now)) return "fresh";
  return null;
}

function statusBadgeLabel(t: T, status: MapStatusFilter): string {
  return status === "stale" ? t("commodore.map.stat.stale") : t("commodore.map.stat.fresh");
}

function PanelNav({ trail, closeLabel, onSelect, onClose }: {
  readonly trail: readonly CrumbItem[];
  readonly closeLabel: string;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
}) {
  return (
    <div className="commodore-map-panel-nav">
      <div className="commodore-map-crumb">
        {trail.map((item, index) => (
          <span key={index}>
            {index > 0 ? <span aria-hidden="true"> / </span> : null}
            {item.id === null
              ? <button type="button" className="commodore-map-crumb-link" onClick={onClose}>{item.label}</button>
              : item.id !== undefined
                ? <button type="button" className="commodore-map-crumb-link" onClick={() => onSelect(item.id!)}>{item.label}</button>
                : <span>{item.label}</span>}
          </span>
        ))}
      </div>
      <button type="button" className="commodore-map-icon-btn commodore-map-panel-close" aria-label={closeLabel} title={closeLabel} onClick={onClose}>✕</button>
    </div>
  );
}

function Dot({ branch, shape }: { readonly branch?: MemoryBranch | null; readonly shape?: "diamond" | "ring" | "line" }) {
  return <span className={`commodore-map-dot${shape ? ` is-${shape}` : ""}`} data-branch={branch ?? ""} aria-hidden="true" />;
}

function RowBadge({ t, status }: { readonly t: T; readonly status: MapStatusFilter | null }) {
  if (!status) return null;
  const label = statusBadgeLabel(t, status);
  return <span className={`commodore-map-row-badge is-${status}`} title={label}>{label}</span>;
}

function EntryRow({ t, objectiveId, title, sub, branch, shape, status, onOpen }: {
  readonly objectiveId?: string;
  readonly t: T;
  readonly title: string;
  readonly sub?: string;
  readonly branch?: MemoryBranch | null;
  readonly shape?: "diamond" | "ring" | "line";
  readonly status?: MapStatusFilter | null;
  readonly onOpen: () => void;
}) {
  return (
    <li>
      <button type="button" className="commodore-map-panel-link" onClick={onOpen}>
        <Dot branch={branch} shape={shape} />
        <span className="commodore-map-panel-link-text"><SwarmGlyph referenceId={objectiveId} />{title}</span>
        <RowBadge t={t} status={status ?? null} />
        {sub !== undefined && sub !== "" ? <small>{sub}</small> : null}
      </button>
    </li>
  );
}

function StatusFilterBanner({ t, statusFilter, onStatusFilter }: {
  readonly t: T;
  readonly statusFilter: MapStatusFilter;
  readonly onStatusFilter?: (next: MapStatusFilter | null) => void;
}) {
  if (!onStatusFilter) return null;
  return (
    <div className="commodore-map-panel-actions">
      <button type="button" className="commodore-map-more-btn" onClick={() => onStatusFilter(null)}>
        {statusBadgeLabel(t, statusFilter)} · {t("commodore.map.filter.clear")}
      </button>
    </div>
  );
}

function CommanderSummary({
  t,
  commodoreId,
  state,
  entries,
  graph,
  fullGraph,
  facts,
  branchName,
  onSelect,
  onQuickEdit,
  onDismiss,
  compact,
  editors,
  statusFilter = null,
  onStatusFilter,
}: Omit<MapPanelProps, "node" | "onClose"> & { readonly compact?: boolean }) {
  const now = Date.now();
  const statsGraph = fullGraph ?? graph;
  const stale = entries.filter((entry) => isMemoryStale(entry, now)).length;
  const fresh = entries.filter((entry) => isMemoryFresh(entry, now)).length;
  // 갈래 필터 칩을 골라도 명시 링크 수는 항상 전체 그래프 기준을 유지한다.
  const links = fullGraph
    ? fullGraph.edges.filter((edge) => edge.kind === "link").length
    : countMapExplicitLinks(entries);
  const objectives = statsGraph.nodes.filter((node) => node.kind === "objective").length;
  const filteredEntries = statusFilter ? entries.filter((entry) => matchesStatusFilter(entry, statusFilter, now)) : entries;
  const branches = memoryBranches(entries);
  const max = Math.max(1, ...branches.map((branch) => filteredEntries.filter((entry) => entry.branch === branch).length));
  const name = (state.alias ?? "").trim() || "commodore";
  const metaLine = [
    facts.model,
    facts.session !== null ? t("commodore.drawer.session", { n: facts.session }) : null,
    facts.actions !== null ? t("commodore.meta.handled", { n: facts.actions }) : null,
  ].filter((part) => part !== null).join(" · ");
  const stats: readonly { readonly key: string; readonly label: string; readonly value: number; readonly filter?: MapStatusFilter }[] = [
    { key: "memory", label: t("commodore.map.stat.memory"), value: entries.length },
    { key: "objectives", label: t("commodore.map.stat.objectives"), value: objectives },
    { key: "links", label: t("commodore.map.stat.links"), value: links },
    { key: "stale", label: t("commodore.map.stat.stale"), value: stale, filter: "stale" },
    { key: "fresh", label: t("commodore.map.stat.fresh"), value: fresh, filter: "fresh" },
    { key: "rev", label: t("commodore.map.stat.rev"), value: state.description.rev },
  ];
  const firstDescLine = state.description.text.split("\n")[0] ?? "";
  return (
    <>
      {compact ? (
        metaLine || onDismiss ? (
          <div className="commodore-map-panel-nav">
            {metaLine ? <div className="commodore-map-panel-meta">{metaLine}</div> : <span />}
            {onDismiss ? <button type="button" className="commodore-map-icon-btn commodore-map-panel-close" aria-label={t("commodore.map.closePanel")} title={t("commodore.map.closePanel")} onClick={onDismiss}>✕</button> : null}
          </div>
        ) : null
      ) : (
        <div className="commodore-map-soma">
          <CommodoreAvatar commodoreId={commodoreId} state="idle" size={52} label="" decorative />
          <div className="commodore-map-soma-copy">
            <h2>{name}</h2>
            {metaLine ? <div className="commodore-map-panel-meta">{metaLine}</div> : null}
          </div>
          {onDismiss ? <button type="button" className="commodore-map-icon-btn commodore-map-panel-close" aria-label={t("commodore.map.closePanel")} title={t("commodore.map.closePanel")} onClick={onDismiss}>✕</button> : null}
        </div>
      )}
      {firstDescLine ? (
        editors
          ? <button type="button" className="commodore-map-summary-desc" onClick={() => onSelect("desc")}>{firstDescLine}</button>
          : <p>{firstDescLine}</p>
      ) : null}
      {/* 비어 있는 설명은 바로 편집 노드로 들어갈 수 있는 뚜렷한 동작 단추로 둔다. */}
      {editors && !state.description.text ? (
        <div className="commodore-map-quick-actions">
          <button type="button" className="commodore-map-quick-btn" onClick={() => (onQuickEdit ?? onSelect)("desc")}>
            <span className="commodore-map-quick-plus" aria-hidden="true"><PlusGlyph /></span>
            <span>{t("commodore.description.add")}</span>
          </button>
        </div>
      ) : null}
      <div className="commodore-map-stats">
        {stats.map((stat) => (
          stat.filter && onStatusFilter ? (
            <button
              key={stat.key}
              type="button"
              className="commodore-map-stat is-interactive"
              data-filter={stat.filter}
              aria-pressed={statusFilter === stat.filter}
              onClick={() => onStatusFilter(statusFilter === stat.filter ? null : stat.filter!)}
            >
              <b>{stat.value}</b>
              <span>{stat.label}</span>
            </button>
          ) : (
            <div key={stat.key} className="commodore-map-stat"><b>{stat.value}</b><span>{stat.label}</span></div>
          )
        ))}
      </div>
      {statusFilter ? (
        <section className="commodore-map-sec" aria-label={statusBadgeLabel(t, statusFilter)}>
          <h3>{statusBadgeLabel(t, statusFilter)} · {filteredEntries.length}</h3>
          {filteredEntries.length === 0 ? (
            <p className="commodore-map-panel-note">{t("commodore.map.filter.empty")}</p>
          ) : (
            <ul className="commodore-map-lst">
              {filteredEntries.map((item) => (
                <EntryRow
                  key={item.ref}
                  t={t}
                  title={item.title}
                  sub={memoryDay(item.updated)}
                  branch={item.branch}
                  status={rowStatusOf(item, statusFilter, now)}
                  onOpen={() => onSelect(`mem:${item.ref}`)}
                />
              ))}
            </ul>
          )}
          {onStatusFilter ? (
            <button type="button" className="commodore-map-more-btn" onClick={() => onStatusFilter(null)}>
              {t("commodore.map.filter.clear")}
            </button>
          ) : null}
        </section>
      ) : null}
      <section className="commodore-map-sec" aria-label={t("commodore.map.summary.byBranch")}>
        <h3>{t("commodore.map.summary.byBranch")}</h3>
        <div className="commodore-map-bars">
          {branches.map((branch) => {
            const count = filteredEntries.filter((entry) => entry.branch === branch).length;
            return (
              <div key={branch} className="commodore-map-bar" data-branch={branch}>
                <button type="button" className="commodore-map-crumb-link" onClick={() => onSelect(`mem:${branch}`)}>{branchName(branch)}</button>
                <i style={{ width: `${(count / max) * 100}%` }} aria-hidden="true" />
                <span>{count}</span>
              </div>
            );
          })}
        </div>
      </section>
      <section className="commodore-map-sec" aria-label={t("commodore.map.summary.tour")}>
        <h3>{t("commodore.map.summary.tour")}</h3>
        <ol className="commodore-map-howto">
          <li>{t("commodore.map.tour.hover")}</li>
          <li>{t("commodore.map.tour.select")}</li>
          <li>{t("commodore.map.tour.chips")}</li>
        </ol>
      </section>
    </>
  );
}

function SearchResultsPanel({
  t,
  query,
  searchMatches,
  activeSearchId,
  graph,
  state,
  entries,
  branchName,
  statusFilter,
  onStatusFilter,
  onSelect,
  onDismiss,
}: {
  readonly t: T;
  readonly query: string;
  readonly searchMatches?: readonly string[];
  readonly activeSearchId?: string | null;
  readonly graph: MapGraph;
  readonly state: CommodoreState;
  readonly entries: readonly MemoryEntry[];
  readonly branchName: (branch: MemoryBranch) => string;
  readonly statusFilter?: MapStatusFilter | null;
  readonly onStatusFilter?: (next: MapStatusFilter | null) => void;
  readonly onSelect: (id: string) => void;
  readonly onDismiss?: () => void;
}) {
  const now = Date.now();
  const byRef = useMemo(() => new Map(entries.map((entry) => [entry.ref, entry] as const)), [entries]);
  const matchIds = useMemo((): readonly string[] => {
    if (searchMatches) return searchMatches;
    const hits = matchMapQuery(graph, query);
    if (!hits) return [];
    const list = [...hits];
    list.sort((a, b) => {
      const na = graph.byId.get(a);
      const nb = graph.byId.get(b);
      const ma = na?.kind === "memory" ? 0 : 1;
      const mb = nb?.kind === "memory" ? 0 : 1;
      if (ma !== mb) return ma - mb;
      return (na?.label ?? a).localeCompare(nb?.label ?? b);
    });
    return list;
  }, [searchMatches, graph, query]);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (!activeSearchId) return;
    itemRefs.current.get(activeSearchId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeSearchId]);

  return (
    <>
      <div className="commodore-map-panel-nav">
        <div className="commodore-map-crumb">
          <span>{t("commodore.map.search.results")} · {matchIds.length}</span>
        </div>
        {onDismiss ? (
          <button type="button" className="commodore-map-icon-btn commodore-map-panel-close" aria-label={t("commodore.map.closePanel")} title={t("commodore.map.closePanel")} onClick={onDismiss}>✕</button>
        ) : null}
      </div>
      {statusFilter ? <StatusFilterBanner t={t} statusFilter={statusFilter} {...(onStatusFilter ? { onStatusFilter } : {})} /> : null}
      {matchIds.length === 0 ? (
        <p className="commodore-map-panel-note">{t("commodore.map.noMatch")}</p>
      ) : (
        <ul className="commodore-map-lst commodore-map-search-list" role="listbox" aria-label={t("commodore.map.search.results")}>
          {matchIds.map((id) => {
            const node = graph.byId.get(id);
            if (!node) return null;
            const entry = node.ref ? byRef.get(node.ref) ?? null : null;
            const isActive = activeSearchId === id;
            const status = entry ? rowStatusOf(entry, statusFilter, now) : null;
            const dotBranch = node.branch && node.branch !== "description" ? node.branch : null;
            const dotShape = node.kind === "description" ? "diamond" : node.kind === "objective" ? "ring" : undefined;
            const sub = entry
              ? branchName(entry.branch)
              : node.kind === "topic" && dotBranch
                ? branchName(dotBranch)
                : node.kind === "objective"
                  ? t("commodore.tasks.goals")
                  : undefined;
            const memExcerpt = entry ? memoryExcerpt(entry, query, { includeWhenTitleMatches: true }) : null;
            const descSnippet = !entry && (node.kind === "description" || node.kind === "core") && state.description.text
              ? textExcerpt(state.description.text, query)
              : null;
            return (
              <li key={id} role="option" aria-selected={isActive}>
                <button
                  ref={(element) => {
                    if (element) itemRefs.current.set(id, element);
                    else itemRefs.current.delete(id);
                  }}
                  type="button"
                  className="commodore-map-panel-link commodore-map-search-item"
                  data-active={isActive ? "true" : undefined}
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => onSelect(id)}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", minWidth: 0 }}>
                    <Dot branch={dotBranch} shape={dotShape} />
                    <span className="commodore-map-panel-link-text">
                      <SwarmGlyph referenceId={node.objectiveId} /><MemoryHighlight text={node.label} query={query} markClassName="commodore-map-search-mark" />
                    </span>
                    <RowBadge t={t} status={status} />
                    {sub ? <small>{sub}</small> : null}
                  </span>
                  {memExcerpt ? (
                    <span className="commodore-map-search-excerpt">
                      {t(memExcerpt.field)} · <MemoryHighlight text={memExcerpt.text} query={query} markClassName="commodore-map-search-mark" />
                    </span>
                  ) : descSnippet ? (
                    <span className="commodore-map-search-excerpt">
                      <MemoryHighlight text={descSnippet} query={query} markClassName="commodore-map-search-mark" />
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function MemoryDetail({
  t,
  entry,
  entries,
  crumbTop,
  branchName,
  query,
  statusFilter,
  onSelect,
  onClose,
  onRequestReview,
}: {
  readonly t: T;
  readonly crumbTop: CrumbItem;
  readonly entry: MemoryEntry;
  readonly entries: readonly MemoryEntry[];
  readonly branchName: (branch: MemoryBranch) => string;
  readonly query: string;
  readonly statusFilter?: MapStatusFilter | null;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
  readonly onRequestReview?: (entry: MemoryEntry) => void;
}) {
  const [showAllShared, setShowAllShared] = useState(false);
  useEffect(() => { setShowAllShared(false); }, [entry.ref]);
  const now = Date.now();
  const links = memoryLinks(entry, entries);
  const shared = entries.filter((candidate) =>
    candidate.ref !== entry.ref &&
    candidate.sources.some((source) => entry.sources.some((own) => own.objectiveId === source.objectiveId)),
  );
  const visibleShared = showAllShared ? shared : shared.slice(0, SHARED_INITIAL_LIMIT);
  const remainingShared = Math.max(0, shared.length - SHARED_INITIAL_LIMIT);
  const stale = isMemoryStale(entry, now);
  const fresh = isMemoryFresh(entry, now);
  return (
    <>
      <PanelNav
        trail={[
          crumbTop,
          { label: branchName(entry.branch), id: `mem:${entry.branch}` },
          { label: entry.topic, id: `topic:${entry.branch}:${entry.topic}` },
        ]}
        closeLabel={t("commodore.map.closePanel")}
        onSelect={onSelect}
        onClose={onClose}
      />
      <h2><MemoryHighlight text={entry.title} query={query} markClassName="commodore-map-search-mark" /></h2>
      {entry.description ? <p><MemoryHighlight text={entry.description} query={query} markClassName="commodore-map-search-mark" /></p> : null}
      <div className="commodore-map-panel-meta">
        <span>{t("commodore.memory.updated", { date: memoryDay(entry.updated) })}</span>
        <span>{t("commodore.memory.verified", { date: memoryDay(entry.verified) })}</span>
        {stale ? <span className="is-stale">● {t("commodore.memory.stale")}</span> : null}
        {fresh ? <span className="is-fresh">● {t("commodore.map.detail.fresh")}</span> : null}
      </div>
      {onRequestReview ? (
        <div className="commodore-map-panel-actions">
          <button type="button" className="commodore-map-action-btn" onClick={() => onRequestReview(entry)}>
            {t("commodore.map.detail.requestReview")}
          </button>
        </div>
      ) : null}
      {entry.why ? (
        <section className="commodore-map-sec" aria-label={t("commodore.memory.why")}>
          <h3>{t("commodore.memory.why")}</h3>
          <p><MemoryHighlight text={entry.why} query={query} markClassName="commodore-map-search-mark" /></p>
        </section>
      ) : null}
      {entry.how ? (
        <section className="commodore-map-sec" aria-label={t("commodore.memory.how")}>
          <h3>{t("commodore.memory.how")}</h3>
          <p><MemoryHighlight text={entry.how} query={query} markClassName="commodore-map-search-mark" /></p>
        </section>
      ) : null}
      {entry.sources.length > 0 ? (
        <section className="commodore-map-sec" aria-label={t("commodore.memory.sources")}>
          <h3>{t("commodore.memory.sources")}</h3>
          <ul className="commodore-map-lst">
            {entry.sources.map((source) => (
              <EntryRow key={source.objectiveId} objectiveId={source.objectiveId} t={t} title={source.title} sub={t("commodore.tasks.goals")} branch={null} shape="ring" onOpen={() => onSelect(`obj:${source.objectiveId}`)} />
            ))}
          </ul>
        </section>
      ) : null}
      {links.length > 0 ? (
        <section className="commodore-map-sec" aria-label={t("commodore.memory.links")}>
          <h3>{t("commodore.memory.links")}</h3>
          <ul className="commodore-map-lst">
            {links.map((linked) => (
              <EntryRow
                key={linked.ref}
                t={t}
                title={linked.title}
                sub={branchName(linked.branch)}
                branch={linked.branch}
                status={rowStatusOf(linked, statusFilter, now)}
                onOpen={() => onSelect(`mem:${linked.ref}`)}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {shared.length > 0 ? (
        <section className="commodore-map-sec" aria-label={t("commodore.map.objectiveMemories")}>
          <h3>{t("commodore.map.objectiveMemories")} {shared.length}</h3>
          <ul className="commodore-map-lst">
            {visibleShared.map((other) => (
              <EntryRow
                key={other.ref}
                t={t}
                title={other.title}
                sub={branchName(other.branch)}
                branch={other.branch}
                status={rowStatusOf(other, statusFilter, now)}
                onOpen={() => onSelect(`mem:${other.ref}`)}
              />
            ))}
          </ul>
          {remainingShared > 0 ? (
            <button
              type="button"
              className="commodore-map-more-btn"
              aria-expanded={showAllShared}
              onClick={() => setShowAllShared((open) => !open)}
            >
              {showAllShared ? t("commodore.map.shared.less") : t("commodore.map.shared.more", { n: remainingShared })}
            </button>
          ) : null}
        </section>
      ) : null}
      <p className="commodore-map-ref">
        <MemoryHighlight text={`commodore/memory/${entry.ref}.md`} query={query} markClassName="commodore-map-search-mark" />
      </p>
    </>
  );
}

/**
 * 시안 모양의 상세 패널 — 고르면 그 항목, 검색 중이면 발췌 목록, 고르지 않으면 사령관 요약.
 * 없는 값은 항목째 뺀다(`없음` 문구 금지).
 */
export function MapPanel({
  t,
  commodoreId,
  node,
  state,
  entries,
  graph,
  fullGraph,
  facts,
  branchName,
  onSelect,
  onClose,
  onQuickEdit,
  onDismiss,
  compactSummary,
  editors,
  query = "",
  searchMatches,
  activeSearchId = null,
  statusFilter = null,
  onStatusFilter,
  onRequestReview,
  onOpenObjective,
}: MapPanelProps) {
  const now = Date.now();
  const name = (state.alias ?? "").trim() || "commodore";
  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;
  const statsGraph = fullGraph ?? graph;
  const searchCount = searchMatches?.length ?? (searching ? (matchMapQuery(statsGraph, trimmedQuery)?.size ?? 0) : 0);
  const crumbTop: CrumbItem = {
    label: searching ? t("commodore.map.search.back", { n: searchCount }) : name,
    id: null,
  };
  const closeLabel = t("commodore.map.closePanel");

  let title = searching && node === null ? t("commodore.map.search.results") : name;
  let body: React.ReactNode = searching && node === null ? (
    <SearchResultsPanel
      t={t}
      query={trimmedQuery}
      {...(searchMatches ? { searchMatches } : {})}
      activeSearchId={activeSearchId}
      graph={statsGraph}
      state={state}
      entries={entries}
      branchName={branchName}
      statusFilter={statusFilter}
      {...(onStatusFilter ? { onStatusFilter } : {})}
      onSelect={onSelect}
      {...(onDismiss ? { onDismiss } : {})}
    />
  ) : (
    <CommanderSummary
      t={t}
      commodoreId={commodoreId}
      state={state}
      entries={entries}
      graph={graph}
      {...(fullGraph ? { fullGraph } : {})}
      facts={facts}
      branchName={branchName}
      onSelect={onSelect}
      {...(onQuickEdit ? { onQuickEdit } : {})}
      {...(onDismiss ? { onDismiss } : {})}
      compact={compactSummary}
      {...(editors ? { editors } : {})}
      statusFilter={statusFilter}
      {...(onStatusFilter ? { onStatusFilter } : {})}
    />
  );
  const entry = node?.ref ? entries.find((candidate) => candidate.ref === node.ref) ?? null : null;
  if (node && entry && node.kind === "memory") {
    title = entry.title;
    body = (
      <MemoryDetail
        t={t}
        entry={entry}
        entries={entries}
        crumbTop={crumbTop}
        branchName={branchName}
        query={trimmedQuery}
        statusFilter={statusFilter}
        onSelect={onSelect}
        onClose={onClose}
        {...(onRequestReview ? { onRequestReview } : {})}
      />
    );
  } else if (node?.kind === "branch" && node.branch && node.branch !== "description") {
    const branchEntries = entries.filter((candidate) => candidate.branch === node.branch);
    const shownEntries = statusFilter ? branchEntries.filter((candidate) => matchesStatusFilter(candidate, statusFilter, now)) : branchEntries;
    const topics = [...new Set(shownEntries.map((candidate) => candidate.topic))].sort();
    const stale = branchEntries.filter((candidate) => isMemoryStale(candidate, now)).length;
    title = branchName(node.branch);
    body = (
      <>
        <PanelNav trail={[crumbTop, { label: branchName(node.branch) }]} closeLabel={closeLabel} onSelect={onSelect} onClose={onClose} />
        <h2>{branchName(node.branch)}</h2>
        {isDefaultMemoryBranch(node.branch) && <p className="commodore-map-panel-lead">{t(MEMORY_BRANCH_HINT[node.branch])}</p>}
        <div className="commodore-map-stats">
          {[
            { label: t("commodore.map.stat.memory"), value: branchEntries.length },
            { label: t("commodore.map.stat.topics"), value: [...new Set(branchEntries.map((candidate) => candidate.topic))].length },
            { label: t("commodore.map.stat.stale"), value: stale },
          ].map((stat) => (
            <div key={stat.label} className="commodore-map-stat"><b>{stat.value}</b><span>{stat.label}</span></div>
          ))}
        </div>
        {statusFilter ? <StatusFilterBanner t={t} statusFilter={statusFilter} {...(onStatusFilter ? { onStatusFilter } : {})} /> : null}
        {topics.length === 0 ? (
          <p className="commodore-map-panel-note">{t(statusFilter ? "commodore.map.filter.empty" : "commodore.memory.empty")}</p>
        ) : topics.map((topic) => {
          const inTopic = shownEntries.filter((candidate) => candidate.topic === topic);
          return (
            <section key={topic} className="commodore-map-sec" aria-label={topic}>
              <h3>{topic} · {inTopic.length}</h3>
              <ul className="commodore-map-lst">
                {inTopic.map((item) => (
                  <EntryRow
                    key={item.ref}
                    t={t}
                    title={item.title}
                    sub={memoryDay(item.updated)}
                    branch={item.branch}
                    status={rowStatusOf(item, statusFilter, now)}
                    onOpen={() => onSelect(`mem:${item.ref}`)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </>
    );
  } else if (node?.kind === "topic" && node.branch && node.branch !== "description" && node.topic) {
    const allInTopic = entries.filter((candidate) => candidate.branch === node.branch && candidate.topic === node.topic);
    const inTopic = statusFilter ? allInTopic.filter((candidate) => matchesStatusFilter(candidate, statusFilter, now)) : allInTopic;
    title = node.topic;
    body = (
      <>
        <PanelNav trail={[crumbTop, { label: branchName(node.branch), id: `mem:${node.branch}` }, { label: node.topic }]} closeLabel={closeLabel} onSelect={onSelect} onClose={onClose} />
        <h2>{node.topic}</h2>
        {statusFilter ? <StatusFilterBanner t={t} statusFilter={statusFilter} {...(onStatusFilter ? { onStatusFilter } : {})} /> : null}
        <section className="commodore-map-sec" aria-label={t("commodore.map.topicEntries")}>
          <h3>{t("commodore.map.topicEntries")}</h3>
          {inTopic.length === 0 ? (
            <p className="commodore-map-panel-note">{t(statusFilter ? "commodore.map.filter.empty" : "commodore.memory.empty")}</p>
          ) : (
            <ul className="commodore-map-lst">
              {inTopic.map((item) => (
                <EntryRow
                  key={item.ref}
                  t={t}
                  title={item.title}
                  sub={memoryDay(item.updated)}
                  branch={item.branch}
                  status={rowStatusOf(item, statusFilter, now)}
                  onOpen={() => onSelect(`mem:${item.ref}`)}
                />
              ))}
            </ul>
          )}
        </section>
      </>
    );
  } else if (node?.kind === "description") {
    title = t("commodore.description.label");
    // 편집 조각이 있으면 설명 섹션(개정·눌러 고치기·저장)이 읽기 전용 글을 대신한다 — 제목은 그 섹션 머리가 진다.
    body = editors ? (
      <>
        <PanelNav trail={[crumbTop, { label: t("commodore.description.label") }]} closeLabel={closeLabel} onSelect={onSelect} onClose={onClose} />
        {editors.description}
        <p className="commodore-map-panel-note">{t("commodore.map.detail.descNote")}</p>
      </>
    ) : (
      <>
        <PanelNav trail={[crumbTop, { label: t("commodore.description.label") }]} closeLabel={closeLabel} onSelect={onSelect} onClose={onClose} />
        <h2>{t("commodore.description.label")}</h2>
        {state.description.text ? (
          <div className="commodore-map-panel-meta">
            <span>{t("commodore.description.rev", { rev: state.description.rev, time: memoryDay(state.description.updatedAt) })}</span>
          </div>
        ) : null}
        <section className="commodore-map-sec" aria-label={t("commodore.description.label")}>
          {state.description.text ? <p>{state.description.text}</p> : <p className="commodore-map-panel-lead">{t("commodore.description.placeholder")}</p>}
        </section>
        <p className="commodore-map-panel-note">{t("commodore.map.detail.descNote")}</p>
      </>
    );
  } else if (node?.kind === "objective" && node.objectiveId) {
    const objectiveId = node.objectiveId;
    const linked = entries.filter((candidate) => candidate.sources.some((source) => source.objectiveId === objectiveId));
    title = node.label;
    body = (
      <>
        <PanelNav trail={[crumbTop, { label: t("commodore.tasks.goals") }, { label: node.label }]} closeLabel={closeLabel} onSelect={onSelect} onClose={onClose} />
        <h2><SwarmGlyph referenceId={objectiveId} />{node.label}</h2>
        <p className="commodore-map-panel-lead">
          {linked.length === 1 ? t("commodore.map.detail.objectiveLeadSingle") : t("commodore.map.detail.objectiveLead", { n: linked.length })}
        </p>
        {onOpenObjective ? (
          <div className="commodore-map-panel-actions">
            <button type="button" className="commodore-map-action-btn" onClick={() => onOpenObjective(objectiveId)}>
              {t("commodore.map.detail.openObjective")}
            </button>
          </div>
        ) : null}
        <section className="commodore-map-sec" aria-label={t("commodore.map.objectiveMemories")}>
          <ul className="commodore-map-lst">
            {linked.map((item) => (
              <EntryRow
                key={item.ref}
                t={t}
                title={item.title}
                sub={branchName(item.branch)}
                branch={item.branch}
                status={rowStatusOf(item, statusFilter, now)}
                onOpen={() => onSelect(`mem:${item.ref}`)}
              />
            ))}
          </ul>
        </section>
      </>
    );
  }

  return (
    <aside className="commodore-map-panel" data-in-rail={compactSummary ? "true" : undefined} aria-label={title}>
      {body}
    </aside>
  );
}
