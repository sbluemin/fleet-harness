import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useAvatarAccent } from "../../workspace/client/avatar-accent.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { ChatReferenceContext } from "../../execution/client/agent/chat/chat-reference.js";
import { DispatchFlowBlock } from "../../execution/client/agent/chat/group/dispatch-flow.js";
import { buildDispatchTimeline, type DispatchFlowGroup } from "../../execution/client/agent/chat/group/dispatch-flow-model.js";
import type { BoardActionRecordRequest } from "../../execution/client/agent/chat/group/group-conversation.js";
import { StreamedMarkdown } from "../../execution/client/agent/streamed-markdown.js";
import { useCommanderRows } from "../../workspace/client/commander-tab/commander-rows.js";
import { groupObjectiveCardRows } from "../../workspace/client/commander-tab/commander-sort.js";
import { commanderObjectiveId } from "../../workspace/client/objective-clusters.js";
import { openCommanderRowMenu } from "../../workspace/client/sidebar/commander-row-menu-store.js";
import { SideBarClusterRow, type SideBarRowItem } from "../../workspace/client/sidebar/side-bar-cluster-row.js";
import { useObjectiveTheater } from "./board.js";
import { actionFailureWord, commodoreConsultationCutoff } from "./commodore-chat.js";
import { revealCommodoreTurn } from "./commodore-conversation-nav.js";
import {
  clearObjectiveHighlight,
  closeObjectivePanelDrawer,
  hasActiveCommanderSession,
  isObjectivePanelVisible,
  markObjectiveRead,
  OBJECTIVE_PANEL_DRAWER_PX,
  openObjectiveInPanel,
  setExpandedObjective,
  useObjectivePanelState,
} from "./commodore-objective-panel-store.js";
import {
  computeObjectiveUnread,
  projectCommodoreObjectiveSplit,
  type ObjectivePanelTimeline,
  type ObjectivePanelTimelineItem,
} from "./commodore-objective-timeline.js";
import { openReferencedObjective, useCommodoreObjectiveIndex, useCommodoreReferenceHost } from "./commodore-reference-input.js";
import { messageCommodore, useCommodore, useCommodoreName } from "./commodore-state.js";
import { getT } from "./i18n/index.js";
import "./commodore-objective-panel.css";

type PanelFilter = "all" | "decision" | "active";

const TIME_FORMATS = {
  en: new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "numeric", minute: "2-digit" }),
};

function formatPanelTime(at: number, language: "en" | "ko"): string {
  return TIME_FORMATS[language].format(new Date(at));
}

const SearchGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="7.2" cy="7.2" r="4.6" />
    <path d="m13.5 13.5-2.6-2.6" />
  </svg>
);

const FilterGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
  </svg>
);

const SendGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 12.5V3.5M4.2 7.2 8 3.4l3.8 3.8" />
  </svg>
);

type RenderedTimelineEntry =
  | { readonly kind: "item"; readonly item: ObjectivePanelTimelineItem }
  | { readonly kind: "flow"; readonly group: DispatchFlowGroup; readonly at: number };

function mergeTimelineWithFlows(
  items: readonly ObjectivePanelTimelineItem[],
  flows: readonly DispatchFlowGroup[],
): readonly RenderedTimelineEntry[] {
  if (flows.length === 0) return items.map((item) => ({ kind: "item", item }));
  const sortedFlows = [...flows]
    .map((group) => ({ kind: "flow" as const, group, at: group.endedAt ?? group.startedAt ?? 0 }))
    .sort((a, b) => a.at - b.at);
  const out: RenderedTimelineEntry[] = [];
  let nextFlow = 0;
  for (const item of items) {
    while (nextFlow < sortedFlows.length && sortedFlows[nextFlow]!.at < item.at) {
      out.push(sortedFlows[nextFlow++]!);
    }
    out.push({ kind: "item", item });
  }
  while (nextFlow < sortedFlows.length) {
    out.push(sortedFlows[nextFlow++]!);
  }
  return out;
}

/**
 * 사령관 대화 오른쪽 목표 패널.
 * - 상단에는 검색·필터 바만 두고(탭·접기 글리프 없음), 목록 행은 좌측 사이드바의 `SideBarClusterRow(compactObjective)`를 그대로 재사용한다.
 * - 행 클릭 시 인라인 아코디언으로 펼쳐 시각 구분선·사령관 보고·`DispatchFlowBlock`·메인 언급 참조·상호 링크·인라인 입력창을 표시한다.
 * - `<900px`에서는 어두운 스크림과 함께 우측 슬라이드 드로어로 전환되며 바깥 클릭·Escape로 닫힌다.
 */
export function CommodoreObjectivePanel({
  commodoreId,
  theaterId,
  language,
}: {
  readonly commodoreId: string;
  readonly theaterId: string | null;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const desktop = useViewMode().effective !== "mobile";
  const areaWidth = useConsoleAreaRect().width;
  const isDrawerViewport = areaWidth > 0 && areaWidth < OBJECTIVE_PANEL_DRAWER_PX;
  const { view, entries, live, hasMore, transcriptLoaded, clearedAt } = useCommodore(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const name = useCommodoreName(commodoreId, t);
  const accent = useAvatarAccent(commodoreAvatarKey(commodoreId));
  const panelState = useObjectivePanelState(commodoreId);
  const { sorted } = useCommanderRows(commodoreId, null);
  const index = useCommodoreObjectiveIndex(commodoreId);
  const references = useCommodoreReferenceHost(t, commodoreId);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PanelFilter>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<Readonly<Record<string, string>>>({});
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  useEffect(() => {
    setQuery("");
    setFilter("all");
    setFilterOpen(false);
    setSendError({});
  }, [commodoreId]);

  const allGoals = useMemo(
    () => board.objectives.filter((objective) => objective.removed === null),
    [board.objectives],
  );
  const hasActiveSession = hasActiveCommanderSession(allGoals);
  const visible = desktop && isObjectivePanelVisible(commodoreId, hasActiveSession, isDrawerViewport);
  const turning = view?.run?.phase === "turn";

  const consultationCutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  const split = useMemo(
    () => projectCommodoreObjectiveSplit({
      t,
      commodoreId,
      entries,
      live,
      objectives: allGoals,
      asks: view?.state.asks,
      finished: index.finished,
      name,
      clearedAt: consultationCutoff,
      runTurn: view?.run?.turn,
      readWatermarks: panelState.readWatermarks,
    }),
    [t, commodoreId, entries, live, allGoals, view?.state.asks, index.finished, view?.run?.turn, name, consultationCutoff, panelState.readWatermarks],
  );

  // 드로어 모드 Escape 닫기
  useEffect(() => {
    if (!visible || !isDrawerViewport) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("[role='menu'], [role='dialog'], [data-popup-mode='modal']")) return;
      event.stopPropagation();
      closeObjectivePanelDrawer(commodoreId);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); };
  }, [visible, isDrawerViewport, commodoreId]);

  // 펼쳐진 목표에 새 소식이 오면 즉시 읽음 처리
  const expandedId = panelState.expandedObjectiveId;
  const expandedTimeline = expandedId ? split.byObjective.get(expandedId) : undefined;
  useEffect(() => {
    if (!visible || !expandedId || !expandedTimeline) return;
    const watermark = panelState.readWatermarks.get(expandedId) ?? 0;
    if (expandedTimeline.maxSeq > watermark) {
      markObjectiveRead(commodoreId, expandedId, expandedTimeline.maxSeq);
    }
  }, [visible, commodoreId, expandedId, expandedTimeline, panelState.readWatermarks]);

  // 알림·상호 링크 점프 하이라이트 자동 해제 + 행 스크롤
  const highlight = panelState.highlight;
  useEffect(() => {
    if (!visible || !highlight) return;
    const node = rowRefs.current.get(highlight.objectiveId);
    node?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    const timer = setTimeout(() => {
      clearObjectiveHighlight(commodoreId, highlight.nonce);
    }, 1900);
    return () => clearTimeout(timer);
  }, [visible, commodoreId, highlight]);

  const { open, completed } = useMemo(() => groupObjectiveCardRows(sorted), [sorted]);

  const matchesFilter = useCallback((item: SideBarRowItem): boolean => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed && !item.layout.cluster.title.toLowerCase().includes(trimmed)) {
      return false;
    }
    if (filter === "all") return true;
    const objId = commanderObjectiveId(item.layout.cluster);
    const timeline = objId ? split.byObjective.get(objId) : undefined;
    const isDone = item.row.glyph === "done";
    if (filter === "decision") {
      const unread = computeObjectiveUnread(timeline, objId ? (panelState.readWatermarks.get(objId) ?? 0) : 0, isDone);
      return unread.decisionCount > 0 || item.row.personTurnAt !== undefined || item.row.glyph === "review";
    }
    // filter === "active"
    return !isDone && (item.row.glyph !== "fresh" || item.row.personTurnAt !== undefined);
  }, [query, filter, split.byObjective, panelState.readWatermarks]);

  const visibleOpen = useMemo(() => open.filter(matchesFilter), [open, matchesFilter]);
  const visibleCompleted = useMemo(() => completed.filter(matchesFilter), [completed, matchesFilter]);

  const handleOpenBoardRecord = useCallback((request: BoardActionRecordRequest) => {
    if (request.objectiveId.startsWith("commodore:")) {
      references.open?.(request.objectiveId);
    } else if (request.objectiveId) {
      openReferencedObjective(theaterId ?? commodoreId, request.objectiveId);
    }
  }, [references, theaterId, commodoreId]);

  const handleToggleRow = useCallback((objectiveId: string) => {
    if (panelState.expandedObjectiveId === objectiveId) {
      setExpandedObjective(commodoreId, null);
      return;
    }
    setExpandedObjective(commodoreId, objectiveId);
    const maxSeq = split.byObjective.get(objectiveId)?.maxSeq ?? 0;
    if (maxSeq > 0) markObjectiveRead(commodoreId, objectiveId, maxSeq);
  }, [commodoreId, panelState.expandedObjectiveId, split.byObjective]);

  const handleJumpObjective = useCallback((targetObjectiveId: string) => {
    const readSeq = split.byObjective.get(targetObjectiveId)?.maxSeq ?? 0;
    openObjectiveInPanel(commodoreId, targetObjectiveId, {
      isDrawerViewport,
      highlight: true,
      readSeq,
    });
  }, [commodoreId, isDrawerViewport, split.byObjective]);

  const canSend = view?.boardReady === true && view.enabled;

  const handleSend = useCallback(async (objectiveId: string) => {
    const text = (drafts[objectiveId] ?? "").trim();
    if (!text || !canSend || sendingId === objectiveId) return;
    setSendingId(objectiveId);
    setSendError((prev) => {
      if (!(objectiveId in prev)) return prev;
      const next = { ...prev };
      delete next[objectiveId];
      return next;
    });
    setDrafts((prev) => ({ ...prev, [objectiveId]: "" }));
    try {
      await messageCommodore(commodoreId, text, undefined, undefined, { threadObjectiveId: objectiveId });
    } catch (error) {
      setDrafts((prev) => ({ ...prev, [objectiveId]: prev[objectiveId] ? prev[objectiveId] : text }));
      setSendError((prev) => ({ ...prev, [objectiveId]: actionFailureWord(t, error) }));
    } finally {
      setSendingId((current) => (current === objectiveId ? null : current));
    }
  }, [drafts, canSend, sendingId, commodoreId, t]);

  if (!visible) return null;

  const renderObjectiveItem = (item: SideBarRowItem) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    const key = objectiveId ?? item.layout.cluster.id;
    const timeline = objectiveId ? split.byObjective.get(objectiveId) : undefined;
    const isDone = item.row.glyph === "done";
    const watermark = objectiveId ? (panelState.readWatermarks.get(objectiveId) ?? 0) : 0;
    const unread = computeObjectiveUnread(timeline, watermark, isDone);
    const isExpanded = objectiveId !== null && panelState.expandedObjectiveId === objectiveId;
    const isHighlighted = objectiveId !== null && highlight?.objectiveId === objectiveId;
    const isLiveHere = objectiveId !== null
      && turning
      && split.live.target === "objectives"
      && split.live.objectiveIds.includes(objectiveId);

    const trailingMark = unread.decisionCount > 0 ? (
      <span
        className="commodore-objective-panel-unread-badge"
        title={t("commodore.panel.unreadDecisionAria", { n: unread.decisionCount })}
        aria-label={t("commodore.panel.unreadDecisionAria", { n: unread.decisionCount })}
      >
        {unread.decisionCount}
      </span>
    ) : unread.hasProgressUpdate ? (
      <span
        className="commodore-objective-panel-unread-dot"
        title={t("commodore.panel.unreadUpdateAria")}
        aria-label={t("commodore.panel.unreadUpdateAria")}
      />
    ) : undefined;

    return (
      <div
        key={key}
        ref={(node) => {
          if (objectiveId) {
            if (node) rowRefs.current.set(objectiveId, node);
            else rowRefs.current.delete(objectiveId);
          }
        }}
        className={[
          "commodore-objective-panel-item",
          isExpanded ? "is-open" : "",
          unread.decisionCount > 0 || unread.hasProgressUpdate ? "is-unread" : "",
          isHighlighted ? "is-highlight" : "",
        ].filter(Boolean).join(" ")}
        data-objective-panel-item={objectiveId ?? undefined}
      >
        <ol className="commodore-objective-panel-row-list side-bar-group-chips">
          <SideBarClusterRow
            item={item}
            selected={false}
            compactObjective={objectiveId !== null}
            expanded={objectiveId !== null ? isExpanded : undefined}
            trailing={trailingMark}
            onFocus={(id) => { handleToggleRow(id); }}
            onContextMenu={(row, anchor, returnFocus, focusFirst) => openCommanderRowMenu({ item: row, anchor, returnFocus, focusFirst })}
          />
        </ol>
        {isExpanded && objectiveId !== null ? (
          <ObjectiveExpandedBody
            commodoreId={commodoreId}
            objectiveId={objectiveId}
            language={language}
            t={t}
            timeline={timeline}
            isLive={isLiveHere}
            streamingText={isLiveHere ? split.live.streamingText : ""}
            references={references}
            onOpenBoardRecord={handleOpenBoardRecord}
            onJumpObjective={handleJumpObjective}
            draft={drafts[objectiveId] ?? ""}
            onDraftChange={(value) => setDrafts((prev) => ({ ...prev, [objectiveId]: value }))}
            onSend={() => { void handleSend(objectiveId); }}
            canSend={canSend}
            sending={sendingId === objectiveId}
            error={sendError[objectiveId] ?? null}
          />
        ) : null}
      </div>
    );
  };

  const hasAnyRows = open.length > 0 || completed.length > 0;
  const hasVisibleRows = visibleOpen.length > 0 || visibleCompleted.length > 0;

  return (
    <>
      {isDrawerViewport ? (
        <div
          className="commodore-objective-panel-scrim"
          aria-hidden="true"
          onClick={() => closeObjectivePanelDrawer(commodoreId)}
        />
      ) : null}
      <aside
        className={`commodore-objective-panel workspace-avatar-panel${isDrawerViewport ? " is-drawer" : ""}`}
        style={accent ?? undefined}
        aria-label={t("commodore.panel.aria")}
        data-objective-panel=""
        data-drawer={isDrawerViewport ? "true" : undefined}
      >
        <div className="commodore-objective-panel-search-wrap">
          <div className="commodore-objective-panel-search">
            <span className="commodore-objective-panel-search-icon" aria-hidden="true"><SearchGlyph /></span>
            <input
              type="search"
              className="commodore-objective-panel-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("commodore.panel.searchPlaceholder")}
              aria-label={t("commodore.panel.searchPlaceholder")}
            />
            <button
              type="button"
              className={`commodore-objective-panel-filter-btn${filter !== "all" || filterOpen ? " is-active" : ""}`}
              aria-label={t("commodore.panel.filterAria")}
              aria-pressed={filterOpen || filter !== "all"}
              title={t("commodore.panel.filterAria")}
              onClick={() => setFilterOpen((current) => !current)}
            >
              <FilterGlyph />
            </button>
          </div>
          {filterOpen ? (
            <div className="commodore-objective-panel-filters" role="group" aria-label={t("commodore.panel.filterAria")}>
              {(["all", "decision", "active"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`commodore-objective-panel-filter-chip${filter === option ? " is-active" : ""}`}
                  aria-pressed={filter === option}
                  onClick={() => setFilter(option)}
                >
                  {option === "all"
                    ? t("commodore.panel.filterAll")
                    : option === "decision"
                      ? t("commodore.panel.filterDecision")
                      : t("commodore.panel.filterActive")}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="commodore-objective-panel-list">
          {!hasAnyRows ? (
            <p className="commodore-objective-panel-empty">{t("commodore.panel.emptyList")}</p>
          ) : !hasVisibleRows ? (
            <p className="commodore-objective-panel-empty">{t("commodore.panel.emptyFiltered")}</p>
          ) : (
            <>
              {visibleOpen.map(renderObjectiveItem)}
              {visibleCompleted.length > 0 ? (
                <>
                  <div className="commodore-objective-panel-divider" role="separator">
                    <span>{t("commodore.panel.completedDivider", { n: visibleCompleted.length })}</span>
                  </div>
                  {visibleCompleted.map(renderObjectiveItem)}
                </>
              ) : null}
            </>
          )}
        </div>
      </aside>
    </>
  );
}

function ObjectiveExpandedBody({
  commodoreId,
  objectiveId,
  language,
  t,
  timeline,
  isLive,
  streamingText,
  references,
  onOpenBoardRecord,
  onJumpObjective,
  draft,
  onDraftChange,
  onSend,
  canSend,
  sending,
  error,
}: {
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly language: "en" | "ko";
  readonly t: ReturnType<typeof getT>;
  readonly timeline: ObjectivePanelTimeline | undefined;
  readonly isLive: boolean;
  readonly streamingText: string;
  readonly references: ReturnType<typeof useCommodoreReferenceHost>;
  readonly onOpenBoardRecord: (request: BoardActionRecordRequest) => void;
  readonly onJumpObjective: (targetObjectiveId: string) => void;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly onSend: () => void;
  readonly canSend: boolean;
  readonly sending: boolean;
  readonly error: string | null;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const flowGroups = useMemo<readonly DispatchFlowGroup[]>(() => {
    if (!timeline || timeline.boardActions.length === 0) return [];
    return buildDispatchTimeline(timeline.boardActions, language, isLive)
      .flatMap((entry) => (entry.kind === "dispatch-group" ? [entry.group] : []));
  }, [timeline, language, isLive]);

  const renderedEntries = useMemo(
    () => mergeTimelineWithFlows(timeline?.items ?? [], flowGroups),
    [timeline?.items, flowGroups],
  );

  // 새 메시지·스트리밍이 붙으면 펼친 타임라인 아래로 자연스럽게 따라간다.
  const tailKey = `${renderedEntries.length}:${streamingText.length}:${isLive ? "1" : "0"}`;
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [objectiveId, tailKey]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onSend();
  };

  return (
    <div className="commodore-objective-panel-body" data-objective-panel-body={objectiveId}>
      <div className="commodore-objective-panel-timeline" ref={scrollRef}>
        <ChatReferenceContext.Provider value={references}>
          {renderedEntries.length === 0 && !isLive ? (
            <p className="commodore-objective-panel-timeline-empty">{t("commodore.panel.emptyTimeline")}</p>
          ) : null}
          {renderedEntries.map((entry) => {
            if (entry.kind === "flow") {
              return (
                <div key={entry.group.id} className="commodore-objective-panel-flow">
                  <DispatchFlowBlock
                    group={entry.group}
                    language={language}
                    onOpenRecord={onOpenBoardRecord}
                    openLabel={t("commodore.trail.open")}
                  />
                </div>
              );
            }
            const { item } = entry;
            switch (item.kind) {
              case "time":
                return (
                  <div key={item.id} className="commodore-objective-panel-time">
                    <span className="commodore-objective-panel-time-line" aria-hidden="true" />
                    <span>{formatPanelTime(item.at, language)}</span>
                    <span className="commodore-objective-panel-time-line" aria-hidden="true" />
                  </div>
                );
              case "reply":
                return (
                  <div key={item.id} className="commodore-objective-panel-reply">
                    {item.needsDecision ? (
                      <span className="commodore-objective-panel-need">{t("commodore.panel.needsReview")}</span>
                    ) : null}
                    <div className="commodore-objective-panel-agent-bubble">
                      <StreamedMarkdown text={item.text} streaming={false} language={language} />
                    </div>
                  </div>
                );
              case "human":
                return (
                  <div key={item.id} className="commodore-objective-panel-human">
                    <div className="commodore-objective-panel-human-bubble">{item.text}</div>
                  </div>
                );
              case "main-ref":
                return (
                  <div key={item.id} className="commodore-objective-panel-mainref">
                    <span>{t("commodore.panel.mainMention", { excerpt: item.excerpt })}</span>
                    <button
                      type="button"
                      className="commodore-objective-panel-mainref-btn"
                      onClick={() => revealCommodoreTurn(commodoreId, item.at)}
                    >
                      {t("commodore.panel.viewInMain")}
                    </button>
                  </div>
                );
              case "cross-link":
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="commodore-objective-panel-crosslink"
                    onClick={() => onJumpObjective(item.targetObjectiveId)}
                  >
                    <span>{t("commodore.panel.crossLinkPrefix")}</span>{" "}
                    <strong>{item.targetTitle}</strong>
                    {t("commodore.panel.crossLinkSuffix") ? <> <span>{t("commodore.panel.crossLinkSuffix")}</span></> : null}
                  </button>
                );
              case "consult":
                return (
                  <div key={item.id} className={`commodore-objective-panel-consult is-${item.role}`}>
                    <span className="commodore-objective-panel-consult-label">
                      {item.role === "ask" ? t("commodore.panel.consultAsk") : t("commodore.panel.consultReply")}
                    </span>
                    <div className="commodore-objective-panel-consult-body">
                      {item.noAdvice ? (
                        <p className="commodore-objective-panel-consult-muted">{t("commodore.panel.consultNoAdvice")}</p>
                      ) : (
                        <StreamedMarkdown text={item.text} streaming={false} language={language} />
                      )}
                    </div>
                  </div>
                );
              case "board-actions":
                return null;
            }
          })}
          {isLive ? (
            <div className="commodore-objective-panel-reply">
              {streamingText ? (
                <div className="commodore-objective-panel-agent-bubble">
                  <StreamedMarkdown text={streamingText} streaming language={language} />
                </div>
              ) : (
                <div className="commodore-objective-panel-typing" role="status" aria-label={t("commodore.panel.typingAria")}>
                  <i /><i /><i />
                </div>
              )}
            </div>
          ) : null}
        </ChatReferenceContext.Provider>
      </div>
      {error ? <p className="commodore-objective-panel-error" role="alert">{error}</p> : null}
      <div className="commodore-objective-panel-composer">
        <input
          type="text"
          className="commodore-objective-panel-input"
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("commodore.panel.composerPlaceholder")}
          aria-label={t("commodore.panel.composerPlaceholder")}
          disabled={!canSend || sending}
          autoComplete="off"
        />
        <button
          type="button"
          className="commodore-objective-panel-send"
          aria-label={t("commodore.panel.composerSend")}
          disabled={!canSend || sending || !draft.trim()}
          onClick={onSend}
        >
          <SendGlyph />
        </button>
      </div>
    </div>
  );
}
