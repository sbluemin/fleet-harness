import type { ConsoleLocale } from "@fleet-console/i18n";
import {
  MEMORY_BRANCHES,
  MEMORY_STALE_MS,
} from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  aggregateWorldTheaters,
  type WorldUniqueTheaterEntry,
} from "../../shared/world-theater-aggregation.js";
import type {
  WorldCommodoreMemoryState,
  WorldMemoryBranch,
  WorldMemoryConsolidationStatus,
  WorldMemoryEntry,
  WorldSnapshot,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { WorldIcon } from "./world-icons.js";

/** 대량 기억 목록에서 WebGL2 캔버스 과생성을 막기 위해 상단 카드에만 아바타를 적용한다. */
const MEMORY_CARD_AVATAR_CAP = 12;

export interface WorldMemoryArchiveContentProps {
  readonly snapshot: WorldSnapshot;
  readonly deps: TheWorldClientDeps;
  readonly locale: ConsoleLocale | undefined;
  readonly initialMode?: MemoryArchiveMode | undefined;
  readonly initialSharedTheaterId?: string | undefined;
  readonly deepLinkNonce?: number | undefined;
  readonly onQuoteToCommodore?: ((commodoreId: string) => void) | undefined;
  readonly onConsolidationTriggered?: ((commodoreId: string) => void) | undefined;
}

type MemoryArchiveMode = "search" | "compare";
type MemoryBranchFilter = "all" | WorldMemoryBranch;

interface ArchiveCommodoreInfo {
  readonly commodoreId: string;
  readonly name: string;
  readonly tone: IdentityTone;
  readonly theaterLabels: readonly string[];
}

interface FlattenedMemoryItem {
  readonly key: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterLabels: readonly string[];
  readonly entry: WorldMemoryEntry;
}

interface ConsolidateFeedbackState {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly status: WorldMemoryConsolidationStatus | "pending" | "error";
  readonly reason?: string | undefined;
}

interface MemorySelectOption {
  readonly value: string;
  readonly label: string;
}

function MemorySelect({
  ariaLabel,
  className,
  testId,
  value,
  options,
  onChange,
}: {
  readonly ariaLabel: string;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
  readonly value: string;
  readonly options: readonly MemorySelectOption[];
  readonly onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const active = options.find((opt) => opt.value === value) ?? options[0];

  return (
    <div
      ref={wrapRef}
      className={`the-world-memory-select-wrap${className ? ` ${className}` : ""}`}
    >
      <button
        type="button"
        className={`the-world-memory-select${open ? " is-open" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={testId}
        onClick={() => {
          playDistrictHover();
          setOpen((prev) => !prev);
        }}
      >
        <span className="the-world-memory-select-label">{active?.label ?? ""}</span>
        <span className="the-world-memory-select-caret" aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div className="the-world-memory-select-menu" role="listbox" aria-label={ariaLabel}>
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                className={`the-world-memory-select-option${selected ? " is-selected" : ""}`}
                onClick={() => {
                  playDistrictHover();
                  onChange(opt.value);
                  setOpen(false);
                }}
              >
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

const EMPTY_MEMORY_MAP: Readonly<Record<string, WorldCommodoreMemoryState>> = {};

function useEmptyCommodoreMemories(): Readonly<Record<string, WorldCommodoreMemoryState>> {
  return EMPTY_MEMORY_MAP;
}

const BRANCH_LABEL_KEYS: Readonly<Record<MemoryBranchFilter, TheWorldMessageKey>> = {
  all: "theWorld.memory.branchAll",
  person: "theWorld.memory.branchPerson",
  theater: "theWorld.memory.branchTheater",
  lessons: "theWorld.memory.branchLessons",
  crew: "theWorld.memory.branchCrew",
};

const AURA_TRIGGER_STATUSES: ReadonlySet<WorldMemoryConsolidationStatus> = new Set([
  "started",
  "queued",
  "already_running",
]);

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[\s_-]+/g, "");
}

function isEntryRelatedToTheater(
  entry: WorldMemoryEntry,
  theater: WorldUniqueTheaterEntry,
): boolean {
  const labelLower = theater.label.trim().toLowerCase();
  const labelCompact = normalizeToken(theater.label);
  const idLower = theater.theaterId.trim().toLowerCase();
  const haystackRaw = `${entry.topic} ${entry.slug} ${entry.title} ${entry.description} ${entry.why} ${entry.how}`;
  const haystackLower = haystackRaw.toLowerCase();
  const haystackCompact = normalizeToken(haystackRaw);

  if (labelLower.length >= 2 && haystackLower.includes(labelLower)) return true;
  if (labelCompact.length >= 3 && haystackCompact.includes(labelCompact)) return true;
  if (idLower.length >= 3 && !/^[0-9a-f-]{24,}$/i.test(idLower) && haystackLower.includes(idLower)) {
    return true;
  }

  // 극장 이름의 의미 있는 단어(예: "nebula", "orbit")가 theater 브랜치 topic/title에 포함되는지 보조 매칭
  if (entry.branch === "theater") {
    const tokens = labelLower.split(/[\s/_-]+/).filter((tok) => tok.length >= 4);
    const topicTitle = `${entry.topic} ${entry.title} ${entry.slug}`.toLowerCase();
    if (tokens.some((tok) => topicTitle.includes(tok))) {
      return true;
    }
  }
  return false;
}

function formatShortDate(epochMs: number, locale: ConsoleLocale | undefined): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return "";
  const intlLocale = locale === "en" ? "en-US" : "ko-KR";
  try {
    return new Intl.DateTimeFormat(intlLocale, {
      month: "short",
      day: "numeric",
    }).format(epochMs);
  } catch {
    return "";
  }
}

function buildMemoryQuoteDraft(
  entry: WorldMemoryEntry,
  branchLabel: string,
  prefix: string,
): string {
  const scope = entry.topic ? `${branchLabel}/${entry.topic}` : branchLabel;
  const summary = (entry.description || entry.why || entry.how || "").trim();
  const lines = [`[${prefix} · ${scope}] ${entry.title}`];
  if (summary) {
    lines.push(`> ${summary}`);
  }
  return `${lines.join("\n")}\n`;
}

function resolveFeedbackPresentation(
  feedback: ConsolidateFeedbackState,
  t: ReturnType<typeof getWorldT>,
): { readonly tone: "pending" | "started" | "queued" | "running" | "neutral" | "warn"; readonly title: string; readonly body: string } {
  const params = { name: feedback.commodoreName };
  switch (feedback.status) {
    case "pending":
      return {
        tone: "pending",
        title: t("theWorld.memory.consolidateBusy"),
        body: t("theWorld.memory.consolidatePending", params),
      };
    case "started":
      return {
        tone: "started",
        title: t("theWorld.memory.consolidateStartedTitle"),
        body: t("theWorld.memory.consolidateStarted", params),
      };
    case "queued":
      return {
        tone: "queued",
        title: t("theWorld.memory.consolidateQueuedTitle"),
        body: t("theWorld.memory.consolidateQueued", params),
      };
    case "already_running":
      return {
        tone: "running",
        title: t("theWorld.memory.consolidateAlreadyRunningTitle"),
        body: t("theWorld.memory.consolidateAlreadyRunning", params),
      };
    case "no_candidates":
      return {
        tone: "neutral",
        title: t("theWorld.memory.consolidateNoCandidatesTitle"),
        body: t("theWorld.memory.consolidateNoCandidates", params),
      };
    case "unavailable":
      return {
        tone: "warn",
        title: t("theWorld.memory.consolidateUnavailableTitle"),
        body: t("theWorld.memory.consolidateUnavailable", params),
      };
    case "error":
    default:
      return {
        tone: "warn",
        title: t("theWorld.memory.consolidateErrorTitle"),
        body: t("theWorld.memory.consolidateError", params),
      };
  }
}

/**
 * 18사령관 함대 기억 서고(Fleet Memory Archive) 본문.
 *
 * 상황실 상단 `'기억 서고'` 탭과 중앙 길드 회관 `[E]` 상호작용에서 공유된다.
 * - 전 사령관 통합 검색(키워드·사령관·브랜치 필터·새로고침)
 * - 공유 구역(Theater) 기준 사령관별 기억 나란히 비교
 * - 사령관 대화 입력창 바로 인용(`fillCommodoreChatDraft`, 자동 전송 없음)
 * - 1클릭 기억 정리(`consolidate`) 5종 상태 피드백 + 성공/대기/실행 시 3D 오라 트리거
 *
 * 보안 불변식: 원시 파일시스템 절대경로(`path`)는 절대 노출하지 않는다.
 */
export const WorldMemoryArchiveContent = memo(function WorldMemoryArchiveContent({
  snapshot,
  deps,
  locale,
  initialMode,
  initialSharedTheaterId,
  deepLinkNonce,
  onQuoteToCommodore,
  onConsolidationTriggered,
}: WorldMemoryArchiveContentProps) {
  const t = getWorldT(locale);
  const [mode, setMode] = useState<MemoryArchiveMode>(initialMode ?? "search");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCommodoreId, setSelectedCommodoreId] = useState<string>("all");
  const [selectedBranch, setSelectedBranch] = useState<MemoryBranchFilter>("all");
  const [selectedSharedTheaterId, setSelectedSharedTheaterId] = useState<string>(initialSharedTheaterId ?? "");
  const [showAllCompareEntries, setShowAllCompareEntries] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [consolidatingId, setConsolidatingId] = useState<string | null>(null);
  const [consolidateFeedback, setConsolidateFeedback] = useState<ConsolidateFeedbackState | null>(null);
  const [activeCompareCommodoreId, setActiveCompareCommodoreId] = useState<string | null>(null);
  const [expandedCardKeys, setExpandedCardKeys] = useState<ReadonlySet<string>>(() => new Set());
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const toggleCardExpanded = useCallback((cardKey: string) => {
    setExpandedCardKeys((prev) => {
      const next = new Set(prev);
      if (next.has(cardKey)) next.delete(cardKey);
      else next.add(cardKey);
      return next;
    });
  }, []);
  const compareGridRef = useRef<HTMLDivElement | null>(null);
  const compareColRefs = useRef<Map<string, HTMLElement>>(new Map());
  const compareHighlightTimerRef = useRef<number | null>(null);

  const commodores = useMemo<readonly ArchiveCommodoreInfo[]>(() => {
    const byId = new Map<string, ArchiveCommodoreInfo>();
    for (const v of snapshot.villages) {
      if (!v.commodoreId || byId.has(v.commodoreId)) continue;
      byId.set(v.commodoreId, {
        commodoreId: v.commodoreId,
        name: v.label,
        tone: v.tone,
        theaterLabels: v.districts.map((d) => d.label),
      });
    }
    for (const actor of snapshot.actors) {
      if (actor.role !== "commodore" || !actor.commodoreId || byId.has(actor.commodoreId)) continue;
      byId.set(actor.commodoreId, {
        commodoreId: actor.commodoreId,
        name: actor.name,
        tone: actor.tone,
        theaterLabels: actor.theaterLabels ?? [],
      });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [snapshot.actors, snapshot.villages]);

  const commodoreById = useMemo(() => {
    const map = new Map<string, ArchiveCommodoreInfo>();
    for (const c of commodores) map.set(c.commodoreId, c);
    return map;
  }, [commodores]);

  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldSnapshot["actors"][number]>();
    for (const actor of snapshot.actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [snapshot.actors]);

  const renderCommodoreIdentity = (
    commodoreId: string,
    commodoreName: string,
    commodoreTone: IdentityTone,
    size: number,
    allowAvatar = true,
  ) => {
    const actor = allowAvatar ? actorByCommodoreId.get(commodoreId) : undefined;
    if (actor) {
      return (
        <MongleAvatar
          base={actor.baseId}
          tone={actor.tone}
          role={actor.role}
          state={actor.state}
          activity={actor.activity}
          size={size}
          label={commodoreName}
          hideBadge
          placement="transcript"
          decorative
        />
      );
    }
    return <span className="the-world-tone-dot" data-tone={commodoreTone} />;
  };

  const commodoreIds = useMemo(
    () => commodores.map((c) => c.commodoreId),
    [commodores],
  );

  const useMemories = deps.useAllCommodoreMemories ?? useEmptyCommodoreMemories;
  const memoryByCommodore = useMemories(commodoreIds, { enabled: true });

  const theaterSummary = useMemo(
    () => aggregateWorldTheaters(snapshot.villages),
    [snapshot.villages],
  );
  const sharedTheaters = theaterSummary.sharedTheaters;

  useEffect(() => {
    if (deepLinkNonce === undefined) return;
    if (initialMode) {
      setMode(initialMode);
    }
    if (initialSharedTheaterId) {
      setSelectedSharedTheaterId(initialSharedTheaterId);
    }
  }, [deepLinkNonce, initialMode, initialSharedTheaterId]);

  useEffect(() => {
    if (sharedTheaters.length === 0) {
      if (selectedSharedTheaterId !== "") setSelectedSharedTheaterId("");
      return;
    }
    if (!sharedTheaters.some((st) => st.theaterId === selectedSharedTheaterId)) {
      setSelectedSharedTheaterId(sharedTheaters[0]!.theaterId);
    }
  }, [selectedSharedTheaterId, sharedTheaters]);

  const selectedSharedTheater = useMemo(
    () => sharedTheaters.find((st) => st.theaterId === selectedSharedTheaterId) ?? sharedTheaters[0] ?? null,
    [selectedSharedTheaterId, sharedTheaters],
  );

  // '전체 검색' 사령관 드롭다운은 기억 보유자 우선(건수 내림차순, 동률 시 이름순)으로 정렬한다.
  const sortedCommodoresForSelect = useMemo(() => {
    return [...commodores].sort((a, b) => {
      const countDiff =
        (memoryByCommodore[b.commodoreId]?.entries.length ?? 0)
        - (memoryByCommodore[a.commodoreId]?.entries.length ?? 0);
      if (countDiff !== 0) return countDiff;
      return a.name.localeCompare(b.name);
    });
  }, [commodores, memoryByCommodore]);

  const compareColumns = useMemo(() => {
    if (!selectedSharedTheater) return [];
    return selectedSharedTheater.owners.map((owner) => {
      const state = memoryByCommodore[owner.commodoreId];
      const entries = state?.entries ?? [];
      const matched: WorldMemoryEntry[] = [];
      const others: WorldMemoryEntry[] = [];
      for (const entry of entries) {
        if (isEntryRelatedToTheater(entry, selectedSharedTheater)) {
          matched.push(entry);
        } else {
          others.push(entry);
        }
      }
      matched.sort((a, b) => (b.updated || b.created) - (a.updated || a.created));
      others.sort((a, b) => (b.updated || b.created) - (a.updated || a.created));
      return { owner, entries, matched, others };
    });
  }, [memoryByCommodore, selectedSharedTheater]);

  useEffect(() => {
    setActiveCompareCommodoreId(null);
    if (compareHighlightTimerRef.current !== null) {
      window.clearTimeout(compareHighlightTimerRef.current);
      compareHighlightTimerRef.current = null;
    }
  }, [selectedSharedTheater?.theaterId]);

  useEffect(() => {
    return () => {
      if (compareHighlightTimerRef.current !== null) {
        window.clearTimeout(compareHighlightTimerRef.current);
      }
    };
  }, []);

  const handleJumpToCompareColumn = useCallback((commodoreId: string) => {
    playDistrictHover();
    setActiveCompareCommodoreId(commodoreId);
    if (compareHighlightTimerRef.current !== null) {
      window.clearTimeout(compareHighlightTimerRef.current);
    }
    compareHighlightTimerRef.current = window.setTimeout(() => {
      setActiveCompareCommodoreId(null);
      compareHighlightTimerRef.current = null;
    }, 1800);

    const grid = compareGridRef.current;
    const col = compareColRefs.current.get(commodoreId);
    if (!grid || !col) return;
    const gridRect = grid.getBoundingClientRect();
    const colRect = col.getBoundingClientRect();
    const targetTop = Math.max(0, grid.scrollTop + (colRect.top - gridRect.top) - 2);
    const prefersReducedMotion =
      typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    grid.scrollTo({
      top: targetTop,
      behavior: prefersReducedMotion ? "auto" : "smooth",
    });
  }, []);

  const { allItems, loadedCount, failedCount, branchCounts } = useMemo(() => {
    const items: FlattenedMemoryItem[] = [];
    let loaded = 0;
    let failed = 0;
    const counts: Record<MemoryBranchFilter, number> = {
      all: 0,
      person: 0,
      theater: 0,
      lessons: 0,
      crew: 0,
    };

    for (const c of commodores) {
      const state = memoryByCommodore[c.commodoreId];
      if (state?.loaded) loaded += 1;
      if (state?.failed) failed += 1;
      const entries = state?.entries ?? [];
      for (const entry of entries) {
        items.push({
          key: `${c.commodoreId}:${entry.ref}`,
          commodoreId: c.commodoreId,
          commodoreName: c.name,
          commodoreTone: c.tone,
          theaterLabels: c.theaterLabels,
          entry,
        });
        if (selectedCommodoreId === "all" || selectedCommodoreId === c.commodoreId) {
          counts.all += 1;
          counts[entry.branch] += 1;
        }
      }
    }

    items.sort((a, b) => (b.entry.updated || b.entry.created) - (a.entry.updated || a.entry.created));
    return {
      allItems: items,
      loadedCount: loaded,
      failedCount: failed,
      branchCounts: counts,
    };
  }, [commodores, memoryByCommodore, selectedCommodoreId]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredItems = useMemo(() => {
    return allItems.filter((item) => {
      if (selectedCommodoreId !== "all" && item.commodoreId !== selectedCommodoreId) {
        return false;
      }
      if (selectedBranch !== "all" && item.entry.branch !== selectedBranch) {
        return false;
      }
      if (!normalizedQuery) return true;
      const e = item.entry;
      return (
        e.title.toLowerCase().includes(normalizedQuery)
        || e.description.toLowerCase().includes(normalizedQuery)
        || e.topic.toLowerCase().includes(normalizedQuery)
        || e.why.toLowerCase().includes(normalizedQuery)
        || e.how.toLowerCase().includes(normalizedQuery)
        || item.commodoreName.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [allItems, normalizedQuery, selectedBranch, selectedCommodoreId]);

  const handleRefresh = useCallback(async () => {
    if (refreshing || !deps.refreshCommodoreMemories || commodoreIds.length === 0) return;
    playDistrictHover();
    setRefreshing(true);
    try {
      await deps.refreshCommodoreMemories(commodoreIds);
    } finally {
      setRefreshing(false);
    }
  }, [commodoreIds, deps, refreshing]);

  const handleQuote = useCallback(
    (commodoreId: string, entry: WorldMemoryEntry) => {
      playDistrictSelect();
      const branchLabel = t(BRANCH_LABEL_KEYS[entry.branch]);
      const draft = buildMemoryQuoteDraft(entry, branchLabel, t("theWorld.memory.quotePrefix"));
      deps.fillCommodoreChatDraft?.(commodoreId, draft, { preserveExisting: true });
      onQuoteToCommodore?.(commodoreId);
    },
    [deps, onQuoteToCommodore, t],
  );

  const handleConsolidate = useCallback(
    async (commodoreId: string) => {
      if (!commodoreId || consolidatingId !== null || !deps.consolidateCommodoreMemory) return;
      const info = commodoreById.get(commodoreId);
      const commodoreName = info?.name ?? commodoreId;
      playDistrictSelect();
      setConsolidatingId(commodoreId);
      setConsolidateFeedback({
        commodoreId,
        commodoreName,
        status: "pending",
      });
      try {
        const result = await deps.consolidateCommodoreMemory(commodoreId);
        setConsolidateFeedback({
          commodoreId,
          commodoreName,
          status: result.status,
          reason: result.reason,
        });
        if (AURA_TRIGGER_STATUSES.has(result.status)) {
          onConsolidationTriggered?.(commodoreId);
        }
      } catch {
        setConsolidateFeedback({
          commodoreId,
          commodoreName,
          status: "error",
        });
      } finally {
        setConsolidatingId(null);
      }
    },
    [commodoreById, consolidatingId, deps, onConsolidationTriggered],
  );

  const nowMs = Date.now();
  const isInitialLoading = commodores.length > 0 && loadedCount === 0 && allItems.length === 0;
  const toolbarConsolidateTarget =
    selectedCommodoreId !== "all"
      ? commodoreById.get(selectedCommodoreId) ?? null
      : null;

  const feedbackView = consolidateFeedback
    ? resolveFeedbackPresentation(consolidateFeedback, t)
    : null;

  const renderEntryCard = (
    commodoreId: string,
    commodoreName: string,
    commodoreTone: IdentityTone,
    entry: WorldMemoryEntry,
    options?: {
      readonly showCommodoreChip?: boolean;
      readonly showConsolidateAction?: boolean;
      readonly theaterMatched?: boolean;
      readonly allowAvatar?: boolean;
    },
  ) => {
    const showCommodoreChip = options?.showCommodoreChip ?? true;
    const showConsolidateAction = options?.showConsolidateAction ?? true;
    const theaterMatched = options?.theaterMatched ?? false;
    const allowAvatar = options?.allowAvatar ?? false;
    const branchLabel = t(BRANCH_LABEL_KEYS[entry.branch]);
    const dateLabel = formatShortDate(entry.updated || entry.created, locale);
    const isStale =
      Number.isFinite(entry.verified)
      && entry.verified > 0
      && nowMs - entry.verified > MEMORY_STALE_MS;
    const isBusy = consolidatingId === commodoreId;
    const cardKey = `${commodoreId}:${entry.ref}`;
    const hasDetails = Boolean(entry.why || entry.how);
    const isExpanded = expandedCardKeys.has(cardKey);

    return (
      <article
        key={cardKey}
        className={`the-world-memory-card${theaterMatched ? " is-theater-match" : ""}${hasDetails ? " is-collapsible" : ""}${isExpanded ? " is-expanded" : ""}`}
        data-branch={entry.branch}
        data-commodore-id={commodoreId}
        onClick={
          hasDetails
            ? () => {
                toggleCardExpanded(cardKey);
              }
            : undefined
        }
      >
        <div className="the-world-memory-card-head">
          <div className="the-world-memory-card-meta">
            {showCommodoreChip ? (
              <span className="the-world-memory-commodore-pill" data-tone={commodoreTone}>
                {renderCommodoreIdentity(commodoreId, commodoreName, commodoreTone, 15, allowAvatar)}
                <span>{commodoreName}</span>
              </span>
            ) : null}
            <span className="the-world-memory-branch-pill" data-branch={entry.branch}>
              {branchLabel}
            </span>
            {entry.topic ? (
              <span className="the-world-memory-topic-pill">{entry.topic}</span>
            ) : null}
            {theaterMatched ? (
              <span className="the-world-memory-match-pill">
                {t("theWorld.memory.compareMatchedBadge")}
              </span>
            ) : null}
            {isStale ? (
              <span className="the-world-memory-stale-pill">
                {t("theWorld.memory.staleBadge")}
              </span>
            ) : null}
          </div>
          {dateLabel ? (
            <span className="the-world-memory-date">{dateLabel}</span>
          ) : null}
        </div>

        <h4 className="the-world-memory-card-title">{entry.title}</h4>
        {entry.description ? (
          <p className={`the-world-memory-card-desc${isExpanded ? " is-expanded" : ""}`}>{entry.description}</p>
        ) : null}

        {hasDetails && isExpanded ? (
          <div className="the-world-memory-card-details">
            {entry.why ? (
              <div className="the-world-memory-detail-row">
                <span className="the-world-memory-detail-label">{t("theWorld.memory.whyLabel")}</span>
                <span className="the-world-memory-detail-text">{entry.why}</span>
              </div>
            ) : null}
            {entry.how ? (
              <div className="the-world-memory-detail-row">
                <span className="the-world-memory-detail-label">{t("theWorld.memory.howLabel")}</span>
                <span className="the-world-memory-detail-text">{entry.how}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          className="the-world-memory-card-actions"
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          {hasDetails ? (
            <button
              type="button"
              className="the-world-memory-action-btn is-expand"
              data-testid="world-memory-expand-btn"
              aria-expanded={isExpanded}
              onClick={() => toggleCardExpanded(cardKey)}
            >
              <span>
                {isExpanded ? t("theWorld.memory.collapseDetails") : t("theWorld.memory.expandDetails")}
              </span>
              <span aria-hidden="true">{isExpanded ? "▴" : "▾"}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="the-world-memory-action-btn is-quote"
            data-testid="world-memory-quote-btn"
            data-commodore-id={commodoreId}
            aria-label={t("theWorld.memory.quoteAria", { name: commodoreName })}
            onClick={() => handleQuote(commodoreId, entry)}
          >
            <WorldIcon name="chat" size={11} tone="teal" />
            <span>{t("theWorld.memory.quoteBtn")}</span>
          </button>
          {showConsolidateAction && deps.consolidateCommodoreMemory ? (
            <button
              type="button"
              className="the-world-memory-action-btn"
              data-testid="world-memory-consolidate-btn"
              data-commodore-id={commodoreId}
              aria-label={t("theWorld.memory.consolidateAria", { name: commodoreName })}
              disabled={consolidatingId !== null}
              onClick={() => void handleConsolidate(commodoreId)}
            >
              <WorldIcon name="sparkle" size={11} tone="cerulean" />
              <span>{isBusy ? t("theWorld.memory.consolidateBusy") : t("theWorld.memory.consolidateBtn")}</span>
            </button>
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <div
      className="the-world-memory-archive"
      data-testid="world-memory-archive"
      aria-label={t("theWorld.memory.aria")}
    >
      {/* 상단 모드 전환 + 요약 통계 + 새로고침 */}
      <div className="the-world-memory-topbar">
        <div
          className="the-world-memory-mode-tabs"
          role="tablist"
          aria-label={t("theWorld.memory.modeAria")}
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "search"}
            data-testid="world-memory-mode-search"
            className={`the-world-memory-mode-btn${mode === "search" ? " is-active" : ""}`}
            onClick={() => {
              playDistrictHover();
              setMode("search");
            }}
          >
            <WorldIcon name="inspect" size={12} tone={mode === "search" ? "teal" : "inherit"} />
            <span>{t("theWorld.memory.modeSearch")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "compare"}
            data-testid="world-memory-mode-compare"
            className={`the-world-memory-mode-btn${mode === "compare" ? " is-active" : ""}`}
            onClick={() => {
              playDistrictHover();
              setMode("compare");
            }}
          >
            <WorldIcon name="compass" size={12} tone={mode === "compare" ? "teal" : "inherit"} />
            <span>{t("theWorld.memory.modeCompare")}</span>
            {sharedTheaters.length > 0 ? (
              <span className="the-world-memory-count-badge">{sharedTheaters.length}</span>
            ) : null}
          </button>
        </div>

        <div className="the-world-memory-topbar-right">
          <span className="the-world-memory-summary-text">
            {t("theWorld.memory.summaryEntries", { count: allItems.length })}
            {" · "}
            {t("theWorld.memory.summaryCommodores", { loaded: loadedCount, total: commodores.length })}
          </span>
          {deps.refreshCommodoreMemories ? (
            <button
              type="button"
              className="the-world-memory-refresh-btn"
              aria-label={t("theWorld.memory.refreshAria")}
              disabled={refreshing || commodoreIds.length === 0}
              onClick={() => void handleRefresh()}
            >
              <WorldIcon name="retry" size={12} tone="cerulean" />
              <span>{refreshing ? t("theWorld.memory.refreshingBtn") : t("theWorld.memory.refreshBtn")}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* 기억 정리 피드백 배너: 요청 중/결과가 있을 때만 표시 (사람 원칙) */}
      {consolidateFeedback && feedbackView ? (
        <div
          className={`the-world-memory-feedback is-${feedbackView.tone}`}
          data-testid="world-memory-consolidate-feedback"
          data-status={consolidateFeedback.status}
          data-commodore-id={consolidateFeedback.commodoreId}
          role="status"
          aria-live="polite"
        >
          <div className="the-world-memory-feedback-copy">
            <span className="the-world-memory-feedback-title">{feedbackView.title}</span>
            <span className="the-world-memory-feedback-body">{feedbackView.body}</span>
          </div>
          <button
            type="button"
            className="the-world-memory-feedback-dismiss"
            aria-label={t("theWorld.memory.feedbackDismissAria")}
            onClick={() => setConsolidateFeedback(null)}
          >
            <WorldIcon name="close" size={12} />
          </button>
        </div>
      ) : null}

      {failedCount > 0 ? (
        <div className="the-world-memory-failed-note">
          <WorldIcon name="warning" size={12} tone="warn" />
          <span>{t("theWorld.memory.failedNote", { count: failedCount })}</span>
        </div>
      ) : null}

      {mode === "search" ? (
        <>
          {/* 검색 + 사령관 필터 + 1클릭 정리 */}
          <div className="the-world-memory-controls">
            <div className="the-world-memory-search-wrap">
              <WorldIcon name="inspect" size={13} tone="cerulean" />
              <input
                ref={searchInputRef}
                type="text"
                role="searchbox"
                className="the-world-memory-search-input"
                data-testid="world-memory-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape" && searchQuery.length > 0) {
                    e.preventDefault();
                    setSearchQuery("");
                  }
                }}
                placeholder={t("theWorld.memory.searchPlaceholder")}
                aria-label={t("theWorld.memory.searchAria")}
              />
              {searchQuery.length > 0 ? (
                <button
                  type="button"
                  className="the-world-memory-search-clear"
                  aria-label={t("theWorld.memory.searchClearAria")}
                  onClick={() => {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  }}
                >
                  <WorldIcon name="close" size={11} />
                </button>
              ) : null}
            </div>

            <MemorySelect
              ariaLabel={t("theWorld.memory.filterCommodoreAria")}
              value={selectedCommodoreId}
              options={[
                {
                  value: "all",
                  label: t("theWorld.memory.filterCommodoreAll", { count: commodores.length }),
                },
                ...sortedCommodoresForSelect.map((c) => {
                  const count = memoryByCommodore[c.commodoreId]?.entries.length ?? 0;
                  return { value: c.commodoreId, label: `${c.name} (${count})` };
                }),
              ]}
              onChange={(next) => setSelectedCommodoreId(next)}
            />

            {deps.consolidateCommodoreMemory && toolbarConsolidateTarget ? (
              <button
                type="button"
                className="the-world-memory-consolidate-toolbar-btn"
                data-testid="world-memory-consolidate-btn"
                data-commodore-id={toolbarConsolidateTarget.commodoreId}
                aria-label={t("theWorld.memory.consolidateAria", { name: toolbarConsolidateTarget.name })}
                disabled={consolidatingId !== null}
                onClick={() => void handleConsolidate(toolbarConsolidateTarget.commodoreId)}
              >
                <WorldIcon name="sparkle" size={12} tone="teal" />
                <span>
                  {consolidatingId === toolbarConsolidateTarget.commodoreId
                    ? t("theWorld.memory.consolidateBusy")
                    : `${toolbarConsolidateTarget.name} · ${t("theWorld.memory.consolidateBtn")}`}
                </span>
              </button>
            ) : null}
          </div>

          {/* 브랜치 필터 */}
          <div
            className="the-world-memory-branches"
            role="group"
            aria-label={t("theWorld.memory.filterBranchAria")}
          >
            {(["all", ...MEMORY_BRANCHES] as const).map((branch) => {
              const active = selectedBranch === branch;
              return (
                <button
                  key={branch}
                  type="button"
                  className={`the-world-memory-branch-btn${active ? " is-active" : ""}`}
                  aria-pressed={active}
                  onClick={() => {
                    playDistrictHover();
                    setSelectedBranch(branch);
                  }}
                >
                  <span>{t(BRANCH_LABEL_KEYS[branch])}</span>
                  <span className="the-world-memory-count-badge">{branchCounts[branch]}</span>
                </button>
              );
            })}
          </div>

          {/* 기억 목록 */}
          <div className="the-world-memory-list">
            {isInitialLoading ? (
              <div className="the-world-memory-empty">
                <WorldIcon name="memory" size={18} tone="teal" />
                <span>{t("theWorld.memory.loading")}</span>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="the-world-memory-empty">
                <WorldIcon name="memory" size={18} tone="cerulean" />
                <span>
                  {allItems.length === 0
                    ? t("theWorld.memory.emptyAll")
                    : t("theWorld.memory.emptyFiltered")}
                </span>
              </div>
            ) : (
              filteredItems.map((item, idx) =>
                renderEntryCard(
                  item.commodoreId,
                  item.commodoreName,
                  item.commodoreTone,
                  item.entry,
                  {
                    showCommodoreChip: true,
                    showConsolidateAction: true,
                    allowAvatar: idx < MEMORY_CARD_AVATAR_CAP,
                  },
                ),
              )
            )}
          </div>
        </>
      ) : (
        /* 공유 구역 비교 뷰 */
        <div className="the-world-memory-compare">
          {sharedTheaters.length === 0 ? (
            <div className="the-world-memory-empty">
              <WorldIcon name="compass" size={18} tone="cerulean" />
              <span>{t("theWorld.memory.compareEmpty")}</span>
            </div>
          ) : (
            <>
              <div className="the-world-memory-compare-bar">
                <MemorySelect
                  className="the-world-memory-compare-select"
                  testId="world-memory-compare-theater"
                  ariaLabel={t("theWorld.memory.compareTheaterAria")}
                  value={selectedSharedTheater?.theaterId ?? ""}
                  options={sharedTheaters.map((st) => ({
                    value: st.theaterId,
                    label: t("theWorld.memory.compareTheaterOption", {
                      label: st.label,
                      count: st.owners.length,
                    }),
                  }))}
                  onChange={(next) => setSelectedSharedTheaterId(next)}
                />

                <button
                  type="button"
                  className={`the-world-memory-branch-btn${showAllCompareEntries ? " is-active" : ""}`}
                  aria-pressed={showAllCompareEntries}
                  onClick={() => {
                    playDistrictHover();
                    setShowAllCompareEntries((prev) => !prev);
                  }}
                >
                  <span>
                    {showAllCompareEntries
                      ? t("theWorld.memory.compareMatchedOnlyToggle")
                      : t("theWorld.memory.compareShowAllToggle")}
                  </span>
                </button>
              </div>

              {selectedSharedTheater ? (
                <>
                  {compareColumns.length >= 2 ? (
                    <div
                      className="the-world-memory-compare-summary"
                      data-testid="world-memory-compare-summary"
                      role="group"
                      aria-label={t("theWorld.memory.compareSummaryAria")}
                    >
                      {compareColumns.map(({ owner, entries, matched }) => {
                        const displayCount = showAllCompareEntries ? entries.length : matched.length;
                        const isActive = activeCompareCommodoreId === owner.commodoreId;
                        return (
                          <button
                            key={owner.commodoreId}
                            type="button"
                            className={`the-world-memory-compare-chip${isActive ? " is-active" : ""}`}
                            data-testid="world-memory-compare-chip"
                            data-commodore-id={owner.commodoreId}
                            aria-label={t("theWorld.memory.compareJumpAria", {
                              name: owner.commodoreName,
                              matched: matched.length,
                              total: entries.length,
                            })}
                            title={t("theWorld.memory.compareColumnCounts", {
                              matched: matched.length,
                              total: entries.length,
                            })}
                            onClick={() => handleJumpToCompareColumn(owner.commodoreId)}
                          >
                            {renderCommodoreIdentity(owner.commodoreId, owner.commodoreName, owner.villageTone, 15, true)}
                            <span>{owner.commodoreName}</span>
                            <span className="the-world-memory-count-badge">{displayCount}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div ref={compareGridRef} className="the-world-memory-compare-grid">
                    {compareColumns.map(({ owner, entries, matched, others }) => {
                      const isBusy = consolidatingId === owner.commodoreId;
                      const isFocused = activeCompareCommodoreId === owner.commodoreId;

                      return (
                        <section
                          key={owner.commodoreId}
                          ref={(node) => {
                            if (node) {
                              compareColRefs.current.set(owner.commodoreId, node);
                            } else {
                              compareColRefs.current.delete(owner.commodoreId);
                            }
                          }}
                          className={`the-world-memory-compare-col${isFocused ? " is-focused" : ""}`}
                          data-commodore-id={owner.commodoreId}
                          data-tone={owner.villageTone}
                        >
                        <header className="the-world-memory-compare-col-head">
                          <div className="the-world-memory-compare-owner">
                            {renderCommodoreIdentity(owner.commodoreId, owner.commodoreName, owner.villageTone, 17, true)}
                            <span className="the-world-memory-compare-owner-name">
                              {owner.commodoreName}
                            </span>
                            <span className="the-world-memory-compare-tier">
                              T{owner.district.tier}
                            </span>
                          </div>
                          <div className="the-world-memory-compare-col-sub">
                            <span>
                              {t("theWorld.memory.compareColumnCounts", {
                                matched: matched.length,
                                total: entries.length,
                              })}
                            </span>
                            {deps.consolidateCommodoreMemory ? (
                              <button
                                type="button"
                                className="the-world-memory-action-btn"
                                data-testid="world-memory-consolidate-btn"
                                data-commodore-id={owner.commodoreId}
                                aria-label={t("theWorld.memory.consolidateAria", {
                                  name: owner.commodoreName,
                                })}
                                disabled={consolidatingId !== null}
                                onClick={() => void handleConsolidate(owner.commodoreId)}
                              >
                                <WorldIcon name="sparkle" size={11} tone="teal" />
                                <span>
                                  {isBusy
                                    ? t("theWorld.memory.consolidateBusy")
                                    : t("theWorld.memory.consolidateBtn")}
                                </span>
                              </button>
                            ) : null}
                          </div>
                        </header>

                        <div className="the-world-memory-compare-col-body">
                          {entries.length === 0 ? (
                            <p className="the-world-memory-col-empty">
                              {t("theWorld.memory.compareNoEntries")}
                            </p>
                          ) : (
                            <>
                              {matched.length > 0 ? (
                                matched.map((entry) =>
                                  renderEntryCard(
                                    owner.commodoreId,
                                    owner.commodoreName,
                                    owner.villageTone,
                                    entry,
                                    {
                                      showCommodoreChip: false,
                                      showConsolidateAction: false,
                                      theaterMatched: true,
                                    },
                                  ),
                                )
                              ) : (
                                <p className="the-world-memory-col-empty">
                                  {t("theWorld.memory.compareNoMatched")}
                                </p>
                              )}

                              {others.length > 0 && showAllCompareEntries ? (
                                <>
                                  <div className="the-world-memory-compare-divider">
                                    <span>
                                      {t("theWorld.memory.compareOtherHeading", {
                                        count: others.length,
                                      })}
                                    </span>
                                  </div>
                                  {others.map((entry) =>
                                    renderEntryCard(
                                      owner.commodoreId,
                                      owner.commodoreName,
                                      owner.villageTone,
                                      entry,
                                      {
                                        showCommodoreChip: false,
                                        showConsolidateAction: false,
                                        theaterMatched: false,
                                      },
                                    ),
                                  )}
                                </>
                              ) : null}
                            </>
                          )}
                        </div>
                      </section>
                    );
                  })}
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
});
