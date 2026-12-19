import { useCallback, useId, useMemo, useRef, useState } from "react";
import type {
  AdmiralActivityItem,
  AdmiralDelegation,
  AdmiralDelegationStatus,
  AdmiralStarStatus,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { objectiveRecordOrderFromNodes } from "../../../core/client/src/integration/store.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import {
  CommandBoardCardSheet,
  CommandBoardSheetFrame,
  FoldSection,
} from "../../workspace/client/command-board/command-board-card-sheet.js";
import { openCommandBoard } from "../../workspace/client/command-board/command-board-store.js";
import { commanderObjectiveId, useClusterIndex } from "../../workspace/client/objective-clusters.js";
import {
  buildTheaterEntries,
  SideBarClusterRow,
  sideBarRowItems,
  type SideBarRowItem,
} from "../../workspace/client/sidebar/side-bar-cluster-row.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import {
  CloseGlyph,
  FilterGlyph,
  ObjectivePanelShell,
  SearchGlyph,
} from "../../commodore/client/commodore-objective-panel.js";
import { useObjectivePanelDrawerMode } from "../../commodore/client/commodore-objective-panel-store.js";
import { ObjectiveStatusSection } from "../../commodore/client/objective-status-section.js";
import {
  openAdmiralDelegationDetail,
  openAdmiralRailOverview,
  setAdmiralRailOpen,
  setAdmiralSteerQuote,
  useAdmiralSnapshot,
} from "./admiral-state.js";
import { formatAdmiralRelativeTime, getAdmiralT, type AdmiralLanguage } from "./i18n.js";

export interface AdmiralActivityPanelProps {
  readonly language: AdmiralLanguage;
}

type ActivityFilter = "all" | "attention" | "active" | "recent";
type ActivitySectionKey = "attention" | "active" | "recent";

export function resolveStarStatusPhrase(
  star: AdmiralStarStatus | undefined,
  runPhase: string | undefined,
  language: AdmiralLanguage,
): string {
  const t = getAdmiralT(language);
  const state = star?.state ?? "idle";
  if (state === "attention") {
    if (star?.reason === "admiral_turn_error") return t("admiral.star.attentionError");
    const count = Math.max(1, star?.attentionCount ?? 1);
    return t("admiral.star.attention", { n: count });
  }
  if (state === "working") {
    const active = star?.activeDelegations ?? 0;
    if (active > 1) return t("admiral.star.workingDelegations", { n: active });
    if (active === 1) return t("admiral.star.workingSingle");
    if (runPhase === "turn") return t("admiral.star.working");
    return t("admiral.star.workingSynthesizing");
  }
  if (state === "complete") {
    return t("admiral.star.complete");
  }
  return t("admiral.star.idle");
}

function delegationStatusLabel(status: AdmiralDelegationStatus, language: AdmiralLanguage): string {
  const t = getAdmiralT(language);
  switch (status) {
    case "queued": return t("admiral.status.queued");
    case "working": return t("admiral.status.working");
    case "waiting_input": return t("admiral.status.waiting_input");
    case "completed": return t("admiral.status.completed");
    case "failed": return t("admiral.status.failed");
    case "cancelled": return t("admiral.status.cancelled");
  }
}

function delegationTitle(delegation: AdmiralDelegation): string {
  return delegation.objectiveTitle?.trim() || delegation.request.trim().slice(0, 72) || delegation.commodoreAlias;
}

function drilldownToDelegation(delegation: Pick<AdmiralDelegation, "commodoreId" | "objectiveId">): void {
  if (delegation.objectiveId) {
    openObjectiveDetail({
      objectiveId: delegation.objectiveId,
      commodoreId: delegation.commodoreId,
    });
    return;
  }
  if (delegation.commodoreId) {
    openCommodoreConversation(delegation.commodoreId);
    return;
  }
  openCommandBoard();
}

interface MergedActivityRow {
  readonly id: string;
  readonly kind: AdmiralActivityItem["kind"];
  readonly title: string;
  readonly detail?: string;
  readonly at: number;
  readonly count: number;
  readonly objectiveId?: string;
  readonly commodoreId?: string;
}

function mergeRepeatedActivity(items: readonly AdmiralActivityItem[]): readonly MergedActivityRow[] {
  const merged: MergedActivityRow[] = [];
  for (const item of items) {
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === item.kind && prev.title === item.title) {
      merged[merged.length - 1] = {
        ...prev,
        at: Math.max(prev.at, item.at),
        count: prev.count + 1,
        detail: item.detail ?? prev.detail,
      };
    } else {
      merged.push({
        id: item.id,
        kind: item.kind,
        title: item.title,
        ...(item.detail ? { detail: item.detail } : {}),
        at: item.at,
        count: 1,
        ...(item.objectiveId ? { objectiveId: item.objectiveId } : {}),
        ...(item.commodoreId ? { commodoreId: item.commodoreId } : {}),
      });
    }
  }
  return merged;
}

const ActivityTabGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 8.5h2.7l1.6-4.2 2.4 7.4 1.7-3.2H14" />
  </svg>
);

const RowChevronGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 4.2 4 3.8-4 3.8" />
  </svg>
);

const DescriptionGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 4h11M2.5 7.5h11M2.5 11h7" />
  </svg>
);

const AttachmentGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10.8 4.8 6 9.6a1.7 1.7 0 0 0 2.4 2.4l5.1-5.1a3 3 0 0 0-4.2-4.2L4 8a4.3 4.3 0 0 0 6.1 6.1l4-4" />
  </svg>
);

const TimelineGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3l2.2 1.3" />
  </svg>
);

function ReplyGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="9 14 4 9 9 4" />
      <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
    </svg>
  );
}

function ExternalGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6" />
    </svg>
  );
}

function EvidenceDocGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="17" x2="13" y2="17" />
    </svg>
  );
}

function CheckDoneGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

/**
 * 제독 위임 목록에 나타나는 목표 연결 항목의 `SideBarRowItem` 인덱스.
 * 사령관 `useCommanderRows`와 동일한 `buildTheaterEntries` + `sideBarRowItems` 파이프라인을 사용한다.
 */
function useAdmiralObjectiveRowIndex(delegations: readonly AdmiralDelegation[]): ReadonlyMap<string, SideBarRowItem> {
  const consoleState = useConsoleState();
  const clusterIndex = useClusterIndex();

  return useMemo(() => {
    const commodoreIds = new Set<string>();
    for (const delegation of delegations) {
      if (delegation.objectiveId && delegation.commodoreId) {
        commodoreIds.add(delegation.commodoreId);
      }
    }
    const map = new Map<string, SideBarRowItem>();
    for (const commodoreId of commodoreIds) {
      const records = consoleState.objectiveRecords.filter((record) => record.commodoreId === commodoreId);
      const entries = buildTheaterEntries({
        theaterId: commodoreId,
        objectiveRecords: records,
        objectiveRecordOrder: objectiveRecordOrderFromNodes(records),
        activeObjectiveId: null,
        objectiveRecordNotifications: consoleState.objectiveRecordNotifications,
        objectiveRecordRuntime: consoleState.objectiveRecordRuntime,
      });
      const items = sideBarRowItems(
        entries,
        clusterIndex,
        new Set(records.map((record) => record.id)),
        commodoreId,
      );
      for (const item of items) {
        const objectiveId = commanderObjectiveId(item.layout.cluster);
        if (objectiveId && !map.has(objectiveId)) {
          map.set(objectiveId, item);
        }
      }
    }
    return map;
  }, [
    delegations,
    clusterIndex,
    consoleState.objectiveRecords,
    consoleState.objectiveRecordNotifications,
    consoleState.objectiveRecordRuntime,
  ]);
}

/**
 * 목표가 연결되지 않은 제독 위임의 상세 시트.
 * 목표 상세(`CommandBoardCardSheet`)와 동일한 `CommandBoardSheetFrame` + `FoldSection` 및
 * `.command-board-sheet-*` 레이아웃·시각 문법을 그대로 공유한다.
 */
function AdmiralUnlinkedDelegationSheet({
  delegation,
  timeline,
  language,
  onClose,
  onSteer,
}: {
  readonly delegation: AdmiralDelegation;
  readonly timeline: readonly MergedActivityRow[];
  readonly language: AdmiralLanguage;
  readonly onClose: () => void;
  readonly onSteer: () => void;
}) {
  const t = getAdmiralT(language);
  const [sectionsOpen, setSectionsOpen] = useState<Readonly<Record<string, boolean>>>({
    brief: true,
    evidence: true,
    timeline: true,
  });
  const toggleSection = (key: string) => {
    setSectionsOpen((prev) => ({ ...prev, [key]: !(prev[key] ?? true) }));
  };

  const title = delegationTitle(delegation);
  const statusLabel = delegationStatusLabel(delegation.status, language);
  const summaryCopy = delegation.attentionReason || delegation.summary || delegation.request;
  const evidence = delegation.evidence ?? [];
  const noneLabel = language === "ko" ? "없음" : "None";

  return (
    <CommandBoardSheetFrame
      sheetId={`delegation:${delegation.id}`}
      detailHost="admiral"
      title={title}
      backLabel={t("admiral.rail.backAria")}
      backTitle={t("admiral.rail.backAria")}
      onClose={onClose}
      testId="admiral-activity-detail"
      topbarActions={(
        <button
          type="button"
          className="command-board-link-btn"
          data-testid="admiral-detail-steer-btn"
          onClick={onSteer}
        >
          <ReplyGlyph />
          <span>{t("admiral.rail.action.steer")}</span>
        </button>
      )}
    >
      <div className="command-board-sheet-body">
        <div className="command-board-sheet-columns" data-detail-scroll="">
          <aside className="command-board-sheet-context">
            <div className="command-board-sheet-summary">
              <div className="command-board-sheet-context-head">
                <span className="command-board-sheet-context-meta">
                  {delegation.commodoreAlias} · {statusLabel}
                </span>
                {delegation.commodoreId ? (
                  <button
                    type="button"
                    className="command-board-sheet-open-link"
                    data-testid="admiral-drilldown-link"
                    onClick={() => openCommodoreConversation(delegation.commodoreId)}
                  >
                    {t("admiral.rail.action.openCommodore")}
                    <ExternalGlyph />
                  </button>
                ) : null}
              </div>
            </div>
          </aside>

          <div className="command-board-sheet-main">
            <FoldSection
              section="brief"
              glyph={<DescriptionGlyph />}
              title={t("admiral.rail.title")}
              empty={!summaryCopy}
              noneLabel={noneLabel}
              open={sectionsOpen.brief ?? true}
              onToggle={() => toggleSection("brief")}
            >
              {summaryCopy ? <p className="command-board-sheet-sub">{summaryCopy}</p> : null}
            </FoldSection>

            <FoldSection
              section="evidence"
              glyph={<AttachmentGlyph />}
              title={t("admiral.rail.evidenceHeading")}
              meta={evidence.length > 0 ? <span className="command-board-sheet-sec-meta">{evidence.length}</span> : undefined}
              empty={evidence.length === 0}
              noneLabel={noneLabel}
              open={sectionsOpen.evidence ?? true}
              onToggle={() => toggleSection("evidence")}
            >
              <ul className="admiral-sheet-evidence-list">
                {evidence.map((ev, idx) => (
                  <li key={`${ev.kind}-${idx}`} className="admiral-rail-evidence-item">
                    <button
                      type="button"
                      className="admiral-evidence-link"
                      data-testid="admiral-drilldown-link"
                      onClick={() => {
                        if (ev.objectiveId) {
                          openObjectiveDetail({
                            objectiveId: ev.objectiveId,
                            commodoreId: ev.commodoreId ?? delegation.commodoreId,
                          });
                        } else if (ev.commodoreId) {
                          openCommodoreConversation(ev.commodoreId);
                        } else {
                          drilldownToDelegation(delegation);
                        }
                      }}
                    >
                      <EvidenceDocGlyph />
                      <span className="admiral-evidence-label">{ev.label}</span>
                    </button>
                    {ev.detail ? <p className="admiral-evidence-detail">{ev.detail}</p> : null}
                  </li>
                ))}
              </ul>
            </FoldSection>

            <FoldSection
              section="timeline"
              glyph={<TimelineGlyph />}
              title={t("admiral.rail.timelineHeading")}
              meta={timeline.length > 0 ? <span className="command-board-sheet-sec-meta">{timeline.length}</span> : undefined}
              empty={timeline.length === 0}
              noneLabel={noneLabel}
              open={sectionsOpen.timeline ?? true}
              onToggle={() => toggleSection("timeline")}
            >
              <ol className="admiral-timeline-list">
                {timeline.map((row) => (
                  <li key={row.id} className="admiral-timeline-row">
                    <span className="admiral-timeline-dot" aria-hidden="true" />
                    <div className="admiral-timeline-body">
                      <div className="admiral-timeline-head">
                        <span className="admiral-timeline-title">{row.title}</span>
                        <span className="admiral-timeline-time">
                          {formatAdmiralRelativeTime(row.at, language)}
                          {row.count > 1 ? ` ${t("admiral.rail.repeatCount", { n: row.count })}` : ""}
                        </span>
                      </div>
                      {row.detail ? <p className="admiral-timeline-detail">{row.detail}</p> : null}
                    </div>
                  </li>
                ))}
              </ol>
            </FoldSection>
          </div>
        </div>
      </div>
    </CommandBoardSheetFrame>
  );
}

/**
 * 제독 우측 활동 패널.
 * 사령관 목표 패널의 공용 외곽 셸(`ObjectivePanelShell`), 섹션(`ObjectiveStatusSection`),
 * 행(`SideBarClusterRow`), 상세 시트(`CommandBoardCardSheet` · `CommandBoardSheetFrame` + `FoldSection`)를
 * 그대로 공유하되, 목표 탭 없이 **활동 전용**으로만 표시한다.
 */
export function AdmiralActivityPanel({ language }: AdmiralActivityPanelProps) {
  const t = getAdmiralT(language);
  const snap = useAdmiralSnapshot();
  const state = snap.state;
  const { isDrawer: isDrawerViewport, dockStageWidth, areaWidth } = useObjectivePanelDrawerMode();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const sectionIdBase = useId();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [sectionOpenState, setSectionOpenState] = useState<Readonly<Record<ActivitySectionKey, boolean>>>({
    attention: true,
    active: true,
    recent: true,
  });

  const delegations = state?.delegations ?? [];
  const objectiveRowIndex = useAdmiralObjectiveRowIndex(delegations);

  const matchesQuery = useCallback((item: AdmiralDelegation): boolean => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return true;
    return delegationTitle(item).toLowerCase().includes(trimmed)
      || item.commodoreAlias.toLowerCase().includes(trimmed)
      || (item.summary?.toLowerCase().includes(trimmed) ?? false)
      || (item.attentionReason?.toLowerCase().includes(trimmed) ?? false);
  }, [query]);

  const attentionItems = useMemo(
    () => delegations.filter((d) => (d.needsAttention || d.status === "waiting_input" || d.status === "failed") && matchesQuery(d)),
    [delegations, matchesQuery],
  );
  const activeItems = useMemo(
    () => delegations.filter((d) => (d.status === "queued" || d.status === "working") && !d.needsAttention && matchesQuery(d)),
    [delegations, matchesQuery],
  );
  const recentItems = useMemo(
    () => delegations
      .filter((d) => (d.status === "completed" || d.status === "cancelled" || (d.status === "failed" && !d.needsAttention)) && matchesQuery(d))
      .slice(0, 12),
    [delegations, matchesQuery],
  );

  const showAttention = filter === "all" || filter === "attention";
  const showActive = filter === "all" || filter === "active";
  const showRecent = filter === "all" || filter === "recent";
  const visibleCount = (showAttention ? attentionItems.length : 0)
    + (showActive ? activeItems.length : 0)
    + (showRecent ? recentItems.length : 0);
  const totalCount = delegations.length;

  const detailDelegationId = snap.railView.kind === "detail" ? snap.railView.delegationId : null;
  const selectedDelegation = detailDelegationId !== null
    ? delegations.find((d) => d.id === detailDelegationId) ?? null
    : null;
  const detailOpen = selectedDelegation !== null;

  const detailTimeline = useMemo(() => {
    if (!selectedDelegation || !state) return [];
    const matching = state.activity
      .filter((item) =>
        item.delegationId === selectedDelegation.id
        || (selectedDelegation.objectiveId && item.objectiveId === selectedDelegation.objectiveId),
      )
      .slice()
      .reverse();
    return mergeRepeatedActivity(matching);
  }, [selectedDelegation, state]);

  const attachSteerQuote = useCallback((delegation: AdmiralDelegation) => {
    const title = delegationTitle(delegation);
    setAdmiralSteerQuote({
      label: `${delegation.commodoreAlias} · ${title}`,
      commodoreId: delegation.commodoreId,
      commodoreAlias: delegation.commodoreAlias,
      ...(delegation.objectiveId ? { objectiveId: delegation.objectiveId } : {}),
      delegationId: delegation.id,
    });
  }, []);

  const handleClose = useCallback(() => {
    setAdmiralRailOpen(false);
  }, []);

  const handleEscape = useCallback((event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (detailOpen) {
      openAdmiralRailOverview();
      return;
    }
    setAdmiralRailOpen(false);
  }, [detailOpen]);

  const toggleSection = useCallback((section: ActivitySectionKey) => {
    setSectionOpenState((prev) => ({ ...prev, [section]: !prev[section] }));
  }, []);

  const filterLabel = (option: ActivityFilter) => (
    option === "all"
      ? t("admiral.rail.filterAll")
      : option === "attention"
        ? t("admiral.rail.filterAttention")
        : option === "active"
          ? t("admiral.rail.filterActive")
          : t("admiral.rail.filterRecent")
  );

  const renderDelegationRow = (item: AdmiralDelegation, section: ActivitySectionKey) => {
    const linkedRow = item.objectiveId ? objectiveRowIndex.get(item.objectiveId) : undefined;
    const isAttention = section === "attention";
    const isRecent = section === "recent";
    const hasEvidence = Boolean(item.evidence && item.evidence.length > 0);
    const trailingMark = (
      <span className="commodore-objective-panel-row-trail">
        <span className="commodore-objective-panel-chevron" aria-hidden="true">
          <RowChevronGlyph />
        </span>
      </span>
    );

    if (linkedRow) {
      return (
        <div
          key={item.id}
          className="commodore-objective-panel-item"
          data-objective-panel-item={item.objectiveId}
          data-admiral-delegation-item={item.id}
        >
          <ol className="commodore-objective-panel-row-list side-bar-group-chips">
            <SideBarClusterRow
              item={linkedRow}
              selected={false}
              compactObjective
              trailing={trailingMark}
              onFocus={() => openAdmiralDelegationDetail(item.id)}
            />
          </ol>
        </div>
      );
    }

    const subtitle = isAttention
      ? `${item.commodoreAlias}${item.attentionReason ? ` · ${item.attentionReason}` : ""}`
      : isRecent
        ? `${item.commodoreAlias} · ${formatAdmiralRelativeTime(item.completedAt ?? item.updatedAt, language)}`
        : `${item.commodoreAlias} · ${item.summary || delegationStatusLabel(item.status, language)} · ${formatAdmiralRelativeTime(item.updatedAt, language)}`;

    return (
      <div
        key={item.id}
        className="commodore-objective-panel-item"
        data-objective-panel-item={item.objectiveId ?? undefined}
        data-admiral-delegation-item={item.id}
      >
        <ol className="commodore-objective-panel-row-list side-bar-group-chips">
          <li className={`side-bar-cluster-row is-compact-objective${isAttention ? " is-attention" : ""}`}>
            <button
              type="button"
              className="side-bar-cluster-row-main admiral-unlinked-row-main"
              onClick={() => openAdmiralDelegationDetail(item.id)}
            >
              {isRecent ? (
                <span className={`admiral-rail-result-icon${item.status === "completed" ? " is-complete" : ""}`} aria-hidden="true">
                  {hasEvidence ? <EvidenceDocGlyph /> : <CheckDoneGlyph />}
                </span>
              ) : (
                <span className={`admiral-rail-status-dot ${isAttention ? "is-attention" : "is-working"}`} aria-hidden="true" />
              )}
              <span className="admiral-unlinked-row-text">
                <span className="admiral-unlinked-row-title">{delegationTitle(item)}</span>
                <span className="admiral-unlinked-row-sub">{subtitle}</span>
              </span>
              {trailingMark}
            </button>
          </li>
        </ol>
      </div>
    );
  };

  return (
    <ObjectivePanelShell
      contextKey="admiral"
      visible={snap.railOpen}
      isDrawerViewport={isDrawerViewport}
      dockStageWidth={dockStageWidth}
      areaWidth={areaWidth}
      language={language}
      accent={undefined}
      panelMode={detailOpen ? "detail" : "list"}
      closeButtonRef={closeButtonRef}
      onCloseDrawer={handleClose}
      onEscape={handleEscape}
      tab={{
        id: "activity",
        label: t("admiral.rail.title"),
        icon: <ActivityTabGlyph />,
        tabsAriaLabel: t("admiral.rail.tabsAria"),
      }}
      returnFocusSelector='[data-edge-chip="activity"]'
      testId="admiral-activity-panel"
      renderBody={() => (
        <>
          <div className="commodore-objective-panel-search-wrap">
            <div className="commodore-objective-panel-top-row">
              <div className="commodore-objective-panel-search">
                <span className="commodore-objective-panel-search-icon" aria-hidden="true"><SearchGlyph /></span>
                <input
                  type="search"
                  className="commodore-objective-panel-search-input"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("admiral.rail.searchPlaceholder")}
                  aria-label={t("admiral.rail.searchPlaceholder")}
                  data-testid="admiral-activity-search"
                />
                <button
                  type="button"
                  className={`commodore-objective-panel-filter-btn${filter !== "all" || filterOpen ? " is-active" : ""}`}
                  data-filter-active={filter !== "all" ? filter : undefined}
                  aria-label={t("admiral.rail.filterAria")}
                  aria-pressed={filterOpen || filter !== "all"}
                  title={t("admiral.rail.filterAria")}
                  onClick={() => setFilterOpen((prev) => !prev)}
                >
                  <FilterGlyph />
                  {filter !== "all" ? <span className="commodore-objective-panel-filter-dot" aria-hidden="true" /> : null}
                </button>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                className="commodore-objective-panel-close-btn"
                data-objective-panel-close=""
                aria-label={t("admiral.rail.closeAria")}
                title={t("admiral.rail.closeAria")}
                onClick={handleClose}
              >
                <CloseGlyph />
              </button>
            </div>
            {filterOpen ? (
              <div className="commodore-objective-panel-filters" role="group" aria-label={t("admiral.rail.filterAria")}>
                {(["all", "attention", "active", "recent"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`commodore-objective-panel-filter-chip${filter === option ? " is-active" : ""}`}
                    aria-pressed={filter === option}
                    onClick={() => setFilter(option)}
                  >
                    {filterLabel(option)}
                  </button>
                ))}
              </div>
            ) : filter !== "all" ? (
              <div className="commodore-objective-panel-active-filter">
                <button
                  type="button"
                  className="commodore-objective-panel-active-filter-chip"
                  data-active-filter-chip={filter}
                  aria-label={`${filterLabel(filter)} · ${t("admiral.rail.clearFilter")}`}
                  onClick={() => setFilter("all")}
                >
                  <span>{t("admiral.rail.activeFilterSummary", { filter: filterLabel(filter), shown: visibleCount, total: totalCount })}</span>
                  <span className="commodore-objective-panel-active-filter-x" aria-hidden="true"><CloseGlyph /></span>
                </button>
              </div>
            ) : null}
          </div>

          <div className="commodore-objective-panel-stage">
            <div className="commodore-objective-panel-list" inert={detailOpen}>
              <div className="commodore-objective-panel-list-content">
                {totalCount === 0 ? (
                  <p className="commodore-objective-panel-empty">{t("admiral.rail.empty")}</p>
                ) : visibleCount === 0 ? (
                  <p className="commodore-objective-panel-empty">{t("admiral.rail.emptyFiltered")}</p>
                ) : (
                  <>
                    {showAttention && attentionItems.length > 0 ? (
                      <ObjectiveStatusSection
                        section="attention"
                        idBase={sectionIdBase}
                        label={`${t("admiral.rail.section.attention")} (${attentionItems.length})`}
                        open={sectionOpenState.attention}
                        onToggle={() => toggleSection("attention")}
                      >
                        {attentionItems.map((item) => renderDelegationRow(item, "attention"))}
                      </ObjectiveStatusSection>
                    ) : null}

                    {showActive && activeItems.length > 0 ? (
                      <ObjectiveStatusSection
                        section="active"
                        idBase={sectionIdBase}
                        label={`${t("admiral.rail.section.active")} (${activeItems.length})`}
                        open={sectionOpenState.active}
                        onToggle={() => toggleSection("active")}
                      >
                        {activeItems.map((item) => renderDelegationRow(item, "active"))}
                      </ObjectiveStatusSection>
                    ) : null}

                    {showRecent && recentItems.length > 0 ? (
                      <ObjectiveStatusSection
                        section="recent"
                        idBase={sectionIdBase}
                        label={`${t("admiral.rail.section.recent")} (${recentItems.length})`}
                        open={sectionOpenState.recent}
                        onToggle={() => toggleSection("recent")}
                      >
                        {recentItems.map((item) => renderDelegationRow(item, "recent"))}
                      </ObjectiveStatusSection>
                    ) : null}
                  </>
                )}
              </div>
            </div>

            <div className="commodore-objective-panel-detail" inert={!detailOpen}>
              {selectedDelegation ? (
                selectedDelegation.objectiveId ? (
                  <CommandBoardCardSheet
                    key={selectedDelegation.objectiveId}
                    objectiveId={selectedDelegation.objectiveId}
                    resolveTimeline
                    closing={!snap.railOpen || !detailOpen}
                    language={language}
                    backLabel={t("admiral.rail.backAria")}
                    onClose={openAdmiralRailOverview}
                    onOpenObjective={() => openObjectiveDetail({
                      objectiveId: selectedDelegation.objectiveId!,
                      commodoreId: selectedDelegation.commodoreId,
                    })}
                    onOpenCommodore={() => openCommodoreConversation(selectedDelegation.commodoreId)}
                    headerAction={(
                      <button
                        type="button"
                        className="command-board-link-btn"
                        data-testid="admiral-detail-steer-btn"
                        onClick={() => attachSteerQuote(selectedDelegation)}
                      >
                        <ReplyGlyph />
                        <span>{t("admiral.rail.action.steer")}</span>
                      </button>
                    )}
                  />
                ) : (
                  <AdmiralUnlinkedDelegationSheet
                    delegation={selectedDelegation}
                    timeline={detailTimeline}
                    language={language}
                    onClose={openAdmiralRailOverview}
                    onSteer={() => attachSteerQuote(selectedDelegation)}
                  />
                )
              ) : null}
            </div>
          </div>
        </>
      )}
    />
  );
}
