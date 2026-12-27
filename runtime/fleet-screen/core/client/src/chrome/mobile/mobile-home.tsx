import { mobileObjectiveMode } from "./mobile-objective-label.js";
import { memo, useContext, useMemo, useRef, type ReactNode } from "react";
import { useChromeHeightProperty } from "@fleet-console/ui/react";

import {
  commodoreListLoaded,
  commodoreSectionLabel,
  readCommodoreList,
  refreshCommodoreList,
  selectMobileCommodore,
  useCommodoreList,
  useMobileCommodoreSelection,
  useSidebarOrder,
} from "../../../../../features/commodore/client/commodore-list.js";
import { addCommodoreTheaterFromPath } from "../../../../../features/commodore/client/theaters-api.js";
import { openTaskforce, TaskforceStack } from "../../../../../features/commodore/client/taskforce/taskforce.js";
import { useTaskforces } from "../../../../../features/commodore/client/taskforce/state.js";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { commodoreSidebarBuckets, useCommodoreSidebarCommands } from "../../../../../features/commodore/client/sidebar-sections.js";
import { useAvatarClaims, KeyedAvatar } from "../../../../../features/workspace/client/avatars.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useClusterIndex } from "../../../../../features/workspace/client/objective-clusters.js";
import { isNotStartedRow } from "../../../../../features/workspace/client/commander-tab/commander-rows.js";
import type { ObjectiveCluster } from "../../../../../features/objectives/shared/objective-clusters.js";
import { resolveObjectiveActivity } from "../../../../../features/execution/client/objective-activity.js";
import { openApprovalList } from "../../../../../features/execution/client/approval/store.js";
import { modeLabel, SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { describeTheaterRegistrationError } from "../../integration/failure-notices.js";
import { openConsoleSwitcher, useMobileAppearance } from "../../integration/mobile-appearance-store.js";
import { focusObjective } from "../../integration/store.js";
import { getViewedCommodoreId, getViewedTheaterId } from "../../integration/viewed-theater.js";
import type { ConsoleState } from "../../integration/types.js";
import { getActiveServer } from "../../runtime/server-bucket.js";
import {
  useOptionalActiveServerStore,
  useOptionalServerStores,
  useOptionalSlotValue,
} from "../../runtime/screen-context.js";
import { useOtherServersAttentionSummary } from "../../runtime/server-navigation.js";
import { resolveServerMark } from "../../runtime/server-store.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { AttentionReason, useMobileAttentionRows } from "./mobile-attention.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { conversationStateWord, useConversationTime } from "./mobile-conversation-row.js";
import { attentionMovesFirst, entryIconOf, type MobileAttentionRow } from "./mobile-destinations.js";
import { MobileFolderSheet } from "./mobile-folder-sheet.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileMonogram } from "./mobile-monogram.js";
import { MobileAdmiralRosterRow } from "./mobile-admiral-screen.js";
import { MobileConsoleHomeList, openMobileHomeCommodore, useMobileHomeScrollRestore, useMobileRosterPoll } from "./mobile-consoles.js";
import { openAsks } from "../../../../../features/commodore/client/commodore-state.js";
import { openMobileDrawer } from "./mobile-shortcut-sheet.js";
import { useMobileUpdateReady } from "./mobile-update-sheet.js";
import { MobileFoldWidth } from "./mobile-fold-list.js";
import { openMobilePluginDestination, pushMobileSheet, setMobileDestination, setMobileListTheater, setMobileMoreSelection, setMobileReturnDestination } from "./mobile-store.js";
import { CommodoreRowActions } from "./mobile-sheet-host.js";
import { showMobileToast } from "./mobile-toast.js";
import { useLongPress } from "../../../../../features/workspace/client/long-press.js";
import "./mobile-home.css";

const HOME_ATTENTION_LIMIT = 3;
const HOME_OBJECTIVE_CHIP_LIMIT = 3;
const SPLIT_HOME_ATTENTION_LIMIT = 5;
const SPLIT_HOME_RECENT_LIMIT = 8;

type ChipTone = "awaiting" | "running" | "idle" | "fresh";

interface HomeObjectiveChip {
  readonly cluster: ObjectiveCluster;
  readonly tone: ChipTone;
  readonly progress: string | null;
}

function clusterTone(
  cluster: ObjectiveCluster,
  recordById: ReadonlyMap<string, ConsoleState["objectiveRecords"][number]>,
  runtime: ConsoleState["objectiveRecordRuntime"],
): ChipTone {
  const row = cluster.row;
  if (row?.personTurnAt !== undefined || row?.glyph === "review") return "awaiting";
  let hasRunning = false;
  for (const member of cluster.members) {
    if (member.awaitingInput || member.progress === "awaiting") return "awaiting";
    if (member.progress === "running") hasRunning = true;
    if (!member.pending) {
      const memberRecord = recordById.get(member.objectiveId);
      if (memberRecord) {
        const memberActivity = resolveObjectiveActivity(memberRecord, runtime);
        if (memberActivity === "awaiting") return "awaiting";
        if (memberActivity === "running") hasRunning = true;
      }
    }
  }
  if (cluster.root) {
    const record = recordById.get(cluster.root);
    if (record) {
      const act = resolveObjectiveActivity(record, runtime);
      if (act === "awaiting") return "awaiting";
      if (act === "running") hasRunning = true;
    }
    return hasRunning ? "running" : "idle";
  }
  return hasRunning ? "running" : "fresh";
}

function chipRank(tone: ChipTone): number {
  if (tone === "awaiting") return 0;
  if (tone === "running") return 1;
  if (tone === "idle") return 2;
  return 3;
}

function liveCommodoreState(chips: readonly HomeObjectiveChip[]): MongleState {
  if (chips.some((chip) => chip.tone === "awaiting")) return "awaiting";
  if (chips.some((chip) => chip.tone === "running")) return "running";
  return "idle";
}

function HomeObjectiveMark({ mode, tone, summary = false }: {
  readonly mode: ObjectiveCluster["executionMode"];
  readonly tone: ChipTone;
  readonly summary?: boolean;
}) {
  const label = modeLabel(mode, useConsoleLocale());
  const state = conversationStateWord(tone, useT());
  const base = summary ? "mobile-home-summary-badge" : "mobile-home-objective-mark";
  return (
    <span className={`${base} is-${tone}`} role="img" aria-label={label ? `${label} · ${state}` : state}>
      {label ? <SwarmGlyph mode={mode} /> : <span className="mobile-home-objective-dot" />}
    </span>
  );
}

function attentionRowTitle(row: MobileAttentionRow): string {
  if (row.kind === "objectiveRecord") return row.objectiveRecord.title;
  if (row.kind === "approval") return row.title;
  return row.item.title;
}

/**
 * 사령관 홈 — 최상단 좌측 드로어 · 콘솔 전환 알약 · + 생성, 첨부 1 여백의 중심 히어로와 요약 카드,
 * 사령관별 시어터 추가·탐색 및 목표 진입 목록. 하단 공용 세 탭은 `mobile-shell`이 그린다.
 */
export const MobileHome = memo(function MobileHome({ state }: { readonly state: ConsoleState }) {
  const t = useT(true);
  const isSplit = useContext(MobileFoldWidth) !== null;
  const appearance = useMobileAppearance();
  const updateReady = useMobileUpdateReady();
  const commodores = useCommodoreList();
  const selectedCommodoreId = useMobileCommodoreSelection();
  const sections = useCommodoreSidebarCommands();
  const allTaskforces = useTaskforces();
  const order = useSidebarOrder();
  const clusterIndex = useClusterIndex();
  const { clusters } = clusterIndex;
  const attentionMode = (row: MobileAttentionRow) => {
    if (row.kind === "objectiveRecord") return mobileObjectiveMode(clusterIndex, row.objectiveRecord.id);
    return row.kind === "plugin" && row.clusterId ? clusterIndex.layouts.get(row.clusterId)?.cluster.executionMode : undefined;
  };
  const attentionRows = useMobileAttentionRows();
  const bindings = useRailEntries();

  // 아바타 상태와 홈 요약 카드·사령관별 목표 칩에 쓸 진행·검토 중 목표를 모은다.
  const { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime } = state;
  const chipsByCommodore = useMemo(() => {
    const recordById = new Map<string, ConsoleState["objectiveRecords"][number]>();
    for (const item of objectiveRecords) recordById.set(item.id, item);
    for (const item of nestedObjectiveRecords) {
      if (!recordById.has(item.id)) recordById.set(item.id, item);
    }
    const map = new Map<string, HomeObjectiveChip[]>();
    for (const cluster of clusters) {
      if (!cluster.commodoreId || !cluster.row || cluster.row.commodore || cluster.row.glyph === "done" || isNotStartedRow(cluster.row)) continue;
      const tone = clusterTone(cluster, recordById, objectiveRecordRuntime);
      const progress = cluster.row.progress ? `${cluster.row.progress.done}/${cluster.row.progress.total}` : null;
      const list = map.get(cluster.commodoreId) ?? [];
      list.push({ cluster, tone, progress });
      map.set(cluster.commodoreId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => chipRank(a.tone) - chipRank(b.tone) || (b.cluster.row?.activityAt ?? 0) - (a.cluster.row?.activityAt ?? 0));
    }
    return map;
  }, [clusters, objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime]);

  // 사령관과 TF는 데스크톱 사이드바처럼 한 목록이다 — 서버가 내린 전체 순서로 섞고, 순위에 없는 행은 뒤에 붙는다.
  const faces = useMemo((): readonly HomeFace[] => {
    const rank = (id: string) => { const index = order.indexOf(id); return index === -1 ? order.length : index; };
    return [
      ...commodores.map((commodore): HomeFace => ({ kind: "commodore", id: commodore.commodoreId, commodore })),
      ...allTaskforces.map((taskforce): HomeFace => ({ kind: "taskforce", id: taskforce.id, taskforce })),
    ].sort((left, right) => rank(left.id) - rank(right.id));
  }, [commodores, allTaskforces, order]);
  const buckets = commodoreSidebarBuckets(sections.layout, faces, (face) => face.id);
  const time = useConversationTime();
  // 사령관 얼굴은 몽글 아바타다 — 아직 모습이 없는 키를 한 번 묶음째 뽑아 저장한다.
  useAvatarClaims();
  // 이 화면이 자기 머리를 그린다 — 호스트 상단 막대는 숨긴다.
  useClaimMobileBar({ variant: "centered", title: "", leading: "back", hidden: true });

  const serverStores = useOptionalServerStores();
  const activeServerStore = useOptionalActiveServerStore();
  const activeServerLabel = useOptionalSlotValue(activeServerStore?.connection.label ?? null, null);
  const activeServerStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  useOptionalSlotValue(activeServerStore?.connection.mark ?? null, null);
  const activeMark = activeServerStore ? resolveServerMark(activeServerStore.connection) : null;
  const otherAttention = useOtherServersAttentionSummary(serverStores, activeServerStore?.id ?? null);
  const hasMultiServer = serverStores.length > 1;

  const consoleName = activeServerLabel?.trim() || appearance.console?.label || (state.consoleName || "Fleet Console");
  const consoleTone = activeMark?.tone ?? appearance.console?.tone ?? null;
  const consoleMonogram = activeMark?.letters ?? appearance.console?.monogram ?? consoleName.charAt(0).toUpperCase();
  const consoleDotState = activeServerStatus === "closed" || activeServerStatus === "unauthorized" || activeServerStatus === "incompatible"
    ? "failed"
    : activeServerStatus === "reconnecting" || activeServerStatus === "connecting"
      ? "reconnecting"
      : state.connection === "live"
        ? "live"
        : state.connection === "offline"
          ? "failed"
          : "reconnecting";
  const fallbackName = t("sidebar.commodore.fallback");
  const open = openMobileHomeCommodore;
  const selectedCommodore = selectedCommodoreId
    ? commodores.find((item) => item.commodoreId === selectedCommodoreId) ?? null
    : null;
  const selectedCommodoreName = selectedCommodore ? commodoreSectionLabel(selectedCommodore, fallbackName) : null;
  const selectedChips = selectedCommodore ? (chipsByCommodore.get(selectedCommodore.commodoreId) ?? []) : [];

  const allActiveChips = useMemo(() => {
    if (!isSplit && selectedCommodore) {
      const own = chipsByCommodore.get(selectedCommodore.commodoreId) ?? [];
      if (own.length > 0) return own;
    }
    const merged: HomeObjectiveChip[] = [];
    for (const list of chipsByCommodore.values()) merged.push(...list);
    merged.sort((a, b) => chipRank(a.tone) - chipRank(b.tone) || (b.cluster.row?.activityAt ?? 0) - (a.cluster.row?.activityAt ?? 0));
    return merged;
  }, [chipsByCommodore, isSplit, selectedCommodore]);

  const recentActivity = useMemo(() => {
    const items: (
      | { readonly kind: "commodore"; readonly id: string; readonly at: number; readonly commodore: ConsoleCommodoreSummary }
      | { readonly kind: "taskforce"; readonly id: string; readonly at: number; readonly taskforce: TaskforceSummary }
    )[] = [];
    for (const commodore of commodores) {
      if (commodore.last) items.push({ kind: "commodore", id: `cm:${commodore.commodoreId}`, at: commodore.last.at, commodore });
    }
    for (const taskforce of allTaskforces) {
      const at = taskforce.preview?.at ?? taskforce.createdAt;
      if (at > 0) items.push({ kind: "taskforce", id: `tf:${taskforce.id}`, at, taskforce });
    }
    items.sort((left, right) => right.at - left.at);
    return items.slice(0, SPLIT_HOME_RECENT_LIMIT);
  }, [allTaskforces, commodores]);

  // 머리는 목록 위에 떠 있다 — 목록이 그 높이(`--m-screen-head`)만큼 위를 비운다.
  const listRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLElement>(null);
  useChromeHeightProperty(headRef, listRef, "--m-screen-head");
  // 심리스 콘솔(계약 6절) — 다른 콘솔 명부를 30s마다 새로 읽고, 도착이 남긴 목록 위치를 페인트 전에 맞춘다.
  const scrollRef = useRef<HTMLDivElement>(null);
  useMobileRosterPoll();
  useMobileHomeScrollRestore(scrollRef);

  const otherBadgeCount = hasMultiServer
    ? (otherAttention.urgentCount > 0 ? otherAttention.urgentCount : otherAttention.unreadCount)
    : 0;
  const otherBadgeUrgent = hasMultiServer && otherAttention.urgentCount > 0;
  const otherBadgeAria = otherBadgeCount > 0
    ? t(otherBadgeUrgent ? "screen.servers.otherServerBadge" : "screen.servers.otherServerUnread", { count: String(otherBadgeCount) })
    : null;
  const consoleSwitchAria = otherBadgeAria
    ? `${t("mobile.home.consoleSwitchAria", { name: consoleName })} · ${otherBadgeAria}`
    : t("mobile.home.consoleSwitchAria", { name: consoleName });

  const openAttentionRow = (row: MobileAttentionRow) => {
    if (row.kind === "objectiveRecord") {
      setMobileReturnDestination(null);
      setMobileDestination({ kind: "home" });
      focusObjective(row.objectiveRecord.id);
      return;
    }
    if (row.kind === "approval") {
      openApprovalList();
      return;
    }
    setMobileReturnDestination(null);
    if (attentionMovesFirst(bindings, row.entryId)) openMobilePluginDestination(row.entryId, getViewedTheaterId(), getViewedCommodoreId());
    row.item.open();
  };

  const openObjectiveChip = (chip: HomeObjectiveChip, returnToCommodore: boolean) => {
    const ownerId = chip.cluster.commodoreId ?? null;
    if (ownerId) selectMobileCommodore(ownerId);
    setMobileReturnDestination(returnToCommodore && ownerId ? { kind: "plugin", entryId: "commodore", params: { commodoreId: ownerId } } : null);
    if (chip.cluster.root) {
      setMobileDestination({ kind: "home" });
      focusObjective(chip.cluster.root);
      return;
    }
    chip.cluster.open?.();
  };

  const openAddTheaterForCommodore = (commodoreId: string) => {
    pushMobileSheet({
      kind: "custom",
      render: (dismiss) => (
        <MobileFolderSheet
          onClose={dismiss}
          onConfirm={(path) => {
            dismiss();
            const originServer = getActiveServer();
            void (async () => {
              try {
                const theaterId = await addCommodoreTheaterFromPath(commodoreId, path, originServer);
                if (!theaterId) return;
                await refreshCommodoreList(originServer);
                if (originServer !== null && getActiveServer() !== originServer) return;
                selectMobileCommodore(commodoreId);
                setMobileListTheater({ commodoreId, theaterId });
                const label = readCommodoreList(originServer).find((row) => row.commodoreId === commodoreId)?.theaters.find((row) => row.theaterId === theaterId)?.label;
                if (label) showMobileToast(t("mobile.toast.theaterAdded", { name: label }));
              } catch (error) {
                if (originServer === null || getActiveServer() === originServer) {
                  showMobileToast(describeTheaterRegistrationError(error, t));
                }
              }
            })();
          }}
        />
      ),
    });
  };

  const commodoreNameById = (commodoreId: string | undefined): string => {
    if (!commodoreId) return fallbackName;
    const found = commodores.find((item) => item.commodoreId === commodoreId);
    return found ? commodoreSectionLabel(found, fallbackName) : fallbackName;
  };

  // 첨부 1 요약 카드: 실제 확인 필요 → 진행·검토 목표 → 선택된 사령관 요약 순으로 1장을 올린다.
  // 선택하지 않은 사령관에게 임의 발신하거나 자동 선택하지 않는다.
  const topAttention = attentionRows[0] ?? null;
  const remainingAttention = attentionRows.slice(1, HOME_ATTENTION_LIMIT + 1);
  const topActiveChip = allActiveChips[0] ?? null;
  let summaryCard: ReactNode = null;

  if (topAttention) {
    summaryCard = (
      <div className={`mobile-home-summary-wrap${attentionRows.length > 1 ? " has-stack" : ""}`}>
        <button type="button" data-press="r1" className="mobile-home-summary-card" onClick={() => openAttentionRow(topAttention)}>
          {topAttention.kind === "objectiveRecord" || (topAttention.kind === "plugin" && topAttention.clusterId) ? (
            <HomeObjectiveMark mode={attentionMode(topAttention)} tone="awaiting" summary />
          ) : (
            <span className="mobile-home-summary-badge is-awaiting" aria-hidden="true">
              {topAttention.kind === "plugin" ? entryIconOf(bindings, topAttention.entryId) : <MobileIcon name="target" size={20} />}
            </span>
          )}
          <span className="mobile-home-summary-copy">
            <span className="mobile-home-summary-title">{attentionRowTitle(topAttention)}</span>
            <span className="mobile-home-summary-sub"><AttentionReason row={topAttention} /></span>
          </span>
          {attentionRows.length > 1 ? <span className="mobile-home-summary-meta">{attentionRows.length}</span> : null}
          <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
        </button>
      </div>
    );
  } else if (topActiveChip) {
    const ownerLabel = commodoreNameById(topActiveChip.cluster.commodoreId);
    const subParts = [ownerLabel, topActiveChip.progress].filter(Boolean).join(" · ");
    summaryCard = (
      <div className={`mobile-home-summary-wrap${allActiveChips.length > 1 ? " has-stack" : ""}`}>
        <button type="button" data-press="r1" className="mobile-home-summary-card" onClick={() => openObjectiveChip(topActiveChip, true)}>
          <HomeObjectiveMark mode={topActiveChip.cluster.executionMode} tone={topActiveChip.tone} summary />
          <span className="mobile-home-summary-copy">
            <span className="mobile-home-summary-title">{topActiveChip.cluster.title}</span>
            <span className="mobile-home-summary-sub">{subParts}</span>
          </span>
          <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
        </button>
      </div>
    );
  } else if (selectedCommodore && selectedCommodoreName) {
    if (selectedCommodore.theaters.length === 0) {
      summaryCard = (
        <div className="mobile-home-summary-wrap">
          <button type="button" data-press="r1" className="mobile-home-summary-card" onClick={() => openAddTheaterForCommodore(selectedCommodore.commodoreId)}>
            <span className="mobile-home-summary-badge" aria-hidden="true"><MobileIcon name="folder" size={20} /></span>
            <span className="mobile-home-summary-copy">
              <span className="mobile-home-summary-title">{t("mobile.home.noTheater")}</span>
              <span className="mobile-home-summary-sub">{selectedCommodoreName}</span>
            </span>
            <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
          </button>
        </div>
      );
    } else {
      summaryCard = (
        <div className="mobile-home-summary-wrap">
          <button type="button" data-press="r1" className="mobile-home-summary-card" onClick={() => open(selectedCommodore)}>
            <span className="mobile-home-summary-badge is-idle" aria-hidden="true"><MobileIcon name="chat" size={20} /></span>
            <span className="mobile-home-summary-copy">
              <span className="mobile-home-summary-title">{selectedCommodoreName}</span>
              <span className="mobile-home-summary-sub">{selectedCommodore.last?.text ?? t("mobile.home.noMessage")}</span>
            </span>
            <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
          </button>
        </div>
      );
    }
  }

  const heroSubtitle = selectedCommodore
    ? (selectedCommodore.last?.text ?? t("mobile.home.noMessage"))
    : attentionRows.length > 0
      ? `${t("mobile.home.attention")} · ${attentionRows.length}`
      : commodores.length > 0
        ? `${t("mobile.search.kind.commodore")} · ${commodores.length}`
        : t("mobile.home.noCommodore");

  if (isSplit) {
    const visibleAttention = attentionRows.slice(0, SPLIT_HOME_ATTENTION_LIMIT);
    return (
      <section ref={listRef} className="mobile-conv-list mobile-home is-split-overview" aria-label={t("conversation.rail.origin.home")}>
        <header ref={headRef} className="mobile-conv-head mobile-screen-head mobile-home-head is-split">
          <button
            type="button"
            data-press="r1"
            className="mobile-conv-round mobile-home-menu"
            aria-label={updateReady ? `${t("mobile.list.shortcutsAria")} · ${t("chrome.system.helpUpdateReady")}` : t("mobile.list.shortcutsAria")}
            onClick={openMobileDrawer}
          >
            <MobileIcon name="menu" />
            {updateReady ? <span className="mobile-update-dot" aria-hidden="true" /> : null}
          </button>
        </header>
        <div ref={scrollRef} className="mobile-conv-scroll mobile-home-split-scroll">
          <div className="mobile-home-split-inner">
            <section className="mobile-home-split-section" aria-label={t("mobile.home.attention")}>
              <div className="mobile-home-split-head">
                <h2 className="mobile-home-split-title">
                  <span className={`mobile-home-attention-dot${attentionRows.length === 0 ? " is-quiet" : ""}`} aria-hidden="true" />
                  <span>{t("mobile.home.attention")}</span>
                  {attentionRows.length > 0 ? <span className="mobile-home-split-count is-awaiting">{attentionRows.length}</span> : null}
                </h2>
                {attentionRows.length > SPLIT_HOME_ATTENTION_LIMIT ? (
                  <button
                    type="button"
                    data-press="r1"
                    className="mobile-home-all-objectives"
                    onClick={() => {
                      setMobileMoreSelection("core:attention");
                      setMobileDestination({ kind: "plugins" });
                    }}
                  >
                    {t("mobile.home.attentionAll")}
                    <MobileIcon name="right" size={14} />
                  </button>
                ) : null}
              </div>
              {visibleAttention.length > 0 ? (
                <div className="mobile-home-split-list">
                  {visibleAttention.map((row) => (
                    <button key={row.key} type="button" data-press="r1" className="mobile-home-split-row" onClick={() => openAttentionRow(row)}>
                      {row.kind !== "objectiveRecord" ? (
                        <span className="mobile-home-split-icon is-awaiting" aria-hidden="true">
                          {row.kind === "plugin"
                            ? (entryIconOf(bindings, row.entryId) ?? <MobileIcon name="help" size={18} />)
                            : <MobileIcon name="spark" size={18} />}
                        </span>
                      ) : null}
                      <span className="mobile-home-split-copy">
                        <span className="mobile-home-split-row-title"><SwarmGlyph mode={attentionMode(row)} />{attentionRowTitle(row)}</span>
                        <span className="mobile-home-split-row-sub is-awaiting"><AttentionReason row={row} /></span>
                      </span>
                      <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mobile-home-split-empty">{t("mobile.attention.empty")}</p>
              )}
            </section>

            <section className="mobile-home-split-section" aria-label={t("mobile.split.activeObjectives")}>
              <div className="mobile-home-split-head">
                <h2 className="mobile-home-split-title">
                  <span>{t("mobile.split.activeObjectives")}</span>
                  {allActiveChips.length > 0 ? <span className="mobile-home-split-count">{allActiveChips.length}</span> : null}
                </h2>
                <button
                  type="button"
                  data-press="r1"
                  className="mobile-home-all-objectives"
                  onClick={() => {
                    setMobileMoreSelection("core:command-board");
                    setMobileDestination({ kind: "plugins" });
                  }}
                >
                  {t("commandBoard.mobileAllObjectives")}
                  <MobileIcon name="right" size={14} />
                </button>
              </div>
              {allActiveChips.length > 0 ? (
                <div className="mobile-home-split-list">
                  {allActiveChips.map((chip) => (
                    <button
                      key={chip.cluster.id}
                      type="button"
                      data-press="r1"
                      className="mobile-home-split-row"
                      onClick={() => openObjectiveChip(chip, true)}
                    >
                      <HomeObjectiveMark mode={chip.cluster.executionMode} tone={chip.tone} />
                      <span className="mobile-home-split-copy">
                        <span className="mobile-home-split-row-title">{chip.cluster.title}</span>
                        <span className="mobile-home-split-row-sub">{commodoreNameById(chip.cluster.commodoreId)}</span>
                      </span>
                      {chip.progress ? <span className="mobile-home-objective-progress">{chip.progress}</span> : null}
                      <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mobile-home-split-empty">{t("mobile.split.noActiveObjectives")}</p>
              )}
            </section>

            <section className="mobile-home-split-section" aria-label={t("mobile.split.recentActivity")}>
              <div className="mobile-home-split-head">
                <h2 className="mobile-home-split-title">
                  <span>{t("mobile.split.recentActivity")}</span>
                </h2>
              </div>
              {recentActivity.length > 0 ? (
                <div className="mobile-home-split-list">
                  {recentActivity.map((item) => item.kind === "commodore" ? (
                    <button
                      key={item.id}
                      type="button"
                      data-press="r1"
                      className="mobile-conv-row mobile-home-split-recent-row"
                      onClick={() => open(item.commodore)}
                    >
                      <span className="mobile-conv-row-av">
                        <KeyedAvatar
                          avatarKey={commodoreAvatarKey(item.commodore.commodoreId)}
                          role="commodore"
                          state={liveCommodoreState(chipsByCommodore.get(item.commodore.commodoreId) ?? [])}
                          size={44}
                          label=""
                          decorative
                        />
                      </span>
                      <span className="mobile-conv-row-copy">
                        <span className="mobile-conv-row-top">
                          <span className="mobile-conv-row-title">{commodoreSectionLabel(item.commodore, fallbackName)}</span>
                          <time className="mobile-conv-row-aside">{time(item.at)}</time>
                        </span>
                        <span className="mobile-conv-row-sub">{item.commodore.last?.text ?? t("mobile.home.noMessage")}</span>
                      </span>
                    </button>
                  ) : (
                    <button
                      key={item.id}
                      type="button"
                      data-press="r1"
                      className="mobile-conv-row mobile-home-split-recent-row is-taskforce"
                      onClick={() => openTaskforce(item.taskforce.id)}
                    >
                      <span className="mobile-conv-row-av"><TaskforceStack members={item.taskforce.members} /></span>
                      <span className="mobile-conv-row-copy">
                        <span className="mobile-conv-row-top">
                          <span className="mobile-conv-row-title">{item.taskforce.name}</span>
                          <time className="mobile-conv-row-aside">{time(item.at)}</time>
                        </span>
                        <span className="mobile-conv-row-sub">
                          {previewPlainText(item.taskforce.preview?.text ?? "") || item.taskforce.topic || t("mobile.home.noMessage")}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mobile-home-split-empty">{t("mobile.split.noRecentActivity")}</p>
              )}
            </section>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section ref={listRef} className="mobile-conv-list mobile-home">
      <header ref={headRef} className="mobile-conv-head mobile-screen-head mobile-home-head">
        <button
          type="button"
          data-press="r1"
          className="mobile-conv-round mobile-home-menu"
          aria-label={updateReady ? `${t("mobile.list.shortcutsAria")} · ${t("chrome.system.helpUpdateReady")}` : t("mobile.list.shortcutsAria")}
          onClick={openMobileDrawer}
        >
          <MobileIcon name="menu" />
          {updateReady ? <span className="mobile-update-dot" aria-hidden="true" /> : null}
        </button>
        {/* Console 전환 알약 — 지금 연결된 Console 이름과 상태를 홈 상단에서 바로 보고 전환한다. */}
        <button
          type="button"
          data-press="r1"
          className="mobile-home-console"
          data-mobile-console-switcher=""
          aria-label={consoleSwitchAria}
          onClick={() => { if (!openConsoleSwitcher()) pushMobileSheet({ kind: "console" }); }}
        >
          <MobileMonogram label={consoleName} toneKey={consoleName} tone={consoleTone} letters={consoleMonogram} round size={26} />
          <span className="mobile-home-console-name">{consoleName}</span>
          <span className="mobile-home-console-dot" data-state={consoleDotState} aria-hidden="true" />
          {otherBadgeCount > 0 && otherBadgeAria ? (
            <span className="mobile-home-console-switch-meta">
              <span
                className={`mobile-home-console-badge${otherBadgeUrgent ? " is-urgent" : ""}`}
                aria-label={otherBadgeAria}
              >
                {otherBadgeCount}
              </span>
              <MobileIcon name="down" size={14} className="mobile-home-console-caret" />
            </span>
          ) : (
            <MobileIcon name="down" size={14} className="mobile-home-console-caret" />
          )}
        </button>
        <button
          type="button"
          data-press="r1"
          className="mobile-conv-round"
          aria-label={t("mobile.list.create")}
          onClick={() => pushMobileSheet({ kind: "create" })}
        >
          <MobileIcon name="plus" />
        </button>
      </header>
      <div ref={scrollRef} className="mobile-conv-scroll">
        <section className="mobile-home-stage" aria-label={selectedCommodoreName ?? consoleName}>
          <div className="mobile-home-hero">
            {selectedCommodore && selectedCommodoreName ? (
              <button type="button" data-press="r1" className="mobile-home-hero-trigger" onClick={() => open(selectedCommodore)}>
                <KeyedAvatar
                  avatarKey={commodoreAvatarKey(selectedCommodore.commodoreId)}
                  role="commodore"
                  state={liveCommodoreState(selectedChips)}
                  size={52}
                  label=""
                  decorative
                />
                <h1 className="mobile-home-hero-title">{selectedCommodoreName}</h1>
                <p className="mobile-home-hero-sub">{heroSubtitle}</p>
              </button>
            ) : (
              <>
                <h1 className="mobile-home-hero-title">{consoleName}</h1>
                <p className="mobile-home-hero-sub">{heroSubtitle}</p>
              </>
            )}
          </div>
          {summaryCard}
        </section>
        {remainingAttention.length > 0 ? (
          <section className="mobile-home-attention" aria-label={t("mobile.home.attention")}>
            <div className="mobile-home-attention-head">
              <span className="mobile-home-attention-title">
                <span className="mobile-home-attention-dot" aria-hidden="true" />
                {t("mobile.home.attention")} {attentionRows.length}
              </span>
              {attentionRows.length > HOME_ATTENTION_LIMIT + 1 ? (
                <button type="button" data-press="r1" className="mobile-home-attention-all" onClick={() => setMobileDestination({ kind: "attention" })}>{t("mobile.home.attentionAll")}</button>
              ) : null}
            </div>
            <div className="mobile-conv-attention">
              {remainingAttention.map((row) => (
                <button key={row.key} type="button" data-press="r1" className="mobile-conv-row" onClick={() => openAttentionRow(row)}>
                  {row.kind === "plugin" ? (
                    <span className="mobile-conv-row-av"><span className="mobile-conv-round is-static">{entryIconOf(bindings, row.entryId)}</span></span>
                  ) : null}
                  <span className="mobile-conv-row-copy">
                    <span className="mobile-conv-row-top"><span className="mobile-conv-row-title"><SwarmGlyph mode={attentionMode(row)} />{attentionRowTitle(row)}</span></span>
                    <span className="mobile-conv-row-sub"><span className="mobile-conv-state is-awaiting"><AttentionReason row={row} /></span></span>
                  </span>
                  <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
                </button>
              ))}
            </div>
          </section>
        ) : null}
        {sections.error ? <p className="mobile-home-section-error" role="alert">{t("sidebar.commodoreSection.error")}</p> : null}
        <div className="mobile-home-roster">
          <div className="mobile-home-roster-head">
            <span>{t("mobile.search.kind.commodore")}</span>
            <button
              type="button"
              data-press="r1"
              className="mobile-home-all-objectives"
              onClick={() => setMobileDestination({ kind: "command-board" })}
            >
              {t("commandBoard.mobileAllObjectives")}
              <MobileIcon name="right" size={14} />
            </button>
          </div>
          <MobileConsoleHomeList scrollRef={scrollRef} local={<>
            <MobileAdmiralRosterRow />
            {faces.length === 0 && commodoreListLoaded() && sections.layout.sections.length === 0 ? <p className="mobile-conv-empty-note">{t("mobile.home.noCommodore")}</p> : null}
            {buckets.map((bucket) => {
              const rows = bucket.rows.map((face) => face.kind === "commodore"
                ? <HomeCommodoreRow
                    key={face.id}
                    commodore={face.commodore}
                    name={commodoreSectionLabel(face.commodore, fallbackName)}
                    selected={selectedCommodoreId === face.id}
                    chips={(chipsByCommodore.get(face.id) ?? []).slice(0, HOME_OBJECTIVE_CHIP_LIMIT)}
                    time={time}
                    onOpen={() => open(face.commodore)}
                    onOpenObjective={(chip) => openObjectiveChip(chip, true)}
                  />
                : <HomeTaskforceRow key={face.id} taskforce={face.taskforce} time={time} onOpen={() => openTaskforce(face.id)} />);
              if (bucket.id === undefined) return rows;
              const sectionId = bucket.id;
              const section = sections.layout.sections.find((item) => item.id === sectionId);
              const name = section?.name ?? t("sidebar.commodoreSection.none");
              const collapsed = section?.collapsed ?? sections.layout.unsectionedCollapsed;
              return <section key={bucket.id ?? "none"} className="mobile-home-section" aria-label={name}>
                <h2 className="mobile-home-section-heading">
                  <button type="button" data-press="r1" className="mobile-home-section-toggle" aria-expanded={!collapsed} disabled={sections.busy}
                    onClick={() => { void sections.run({ op: "collapse", sectionId, collapsed: !collapsed }); }}>
                    <span className="mobile-home-section-name">{name}</span><MobileIcon name={collapsed ? "right" : "down"} size={14} />
                  </button>
                </h2>
                {!collapsed ? rows.length ? rows : <p className="mobile-home-section-empty">{t("mobile.home.sectionEmpty")}</p> : null}
              </section>;
            })}
          </>} />
        </div>
      </div>
    </section>
  );
});

type HomeFace =
  | { readonly kind: "commodore"; readonly id: string; readonly commodore: ConsoleCommodoreSummary }
  | { readonly kind: "taskforce"; readonly id: string; readonly taskforce: TaskforceSummary };

/** TaskForce 한 줄 — 누르면 그 TF의 대화 화면이 홈 위에 선다. 사령관 줄과 같은 모양이다. */
function HomeTaskforceRow({ taskforce, time, onOpen }: {
  readonly taskforce: TaskforceSummary;
  readonly time: (timestamp: number) => string;
  readonly onOpen: () => void;
}) {
  const t = useT();
  return (
    <button type="button" data-press="r1" className="mobile-conv-row is-taskforce" data-taskforce-id={taskforce.id} onClick={onOpen}>
      <span className="mobile-conv-row-av"><TaskforceStack members={taskforce.members} /></span>
      <span className="mobile-conv-row-copy">
        <span className="mobile-conv-row-top">
          <span className="mobile-conv-row-title">{taskforce.name}</span>
          <span className="mobile-conv-row-aside">{time(taskforce.preview?.at ?? taskforce.createdAt)}</span>
        </span>
        <span className="mobile-conv-row-sub">{previewPlainText(taskforce.preview?.text ?? "") || taskforce.topic || t("mobile.home.noMessage")}</span>
      </span>
    </button>
  );
}

/**
 * 사령관 카드 — 실시간 상태 아바타, 누르면 그 사령관의 대화.
 * 아래에 진행·대기 목표 칩을 두어 사령관 → 목표/복귀 동선을 잇는다.
 * 길게 누르면(터치·펜) 그 사령관의 동작 시트(설정 · 이름과 모양 · 섹션 이동 · 삭제)를 연다.
 */
function HomeCommodoreRow({
  commodore,
  name,
  selected,
  chips,
  time,
  onOpen,
  onOpenObjective,
}: {
  readonly commodore: ConsoleCommodoreSummary;
  readonly name: string;
  readonly selected: boolean;
  readonly chips: readonly HomeObjectiveChip[];
  readonly time: (timestamp: number) => string;
  readonly onOpen: () => void;
  readonly onOpenObjective: (chip: HomeObjectiveChip) => void;
}) {
  const t = useT();
  const askCount = openAsks(commodore.commodoreId).length;
  const avatarState = askCount > 0 ? "awaiting" : liveCommodoreState(chips);
  const openActions = () => pushMobileSheet({ kind: "custom", render: (dismiss) => <CommodoreRowActions commodoreId={commodore.commodoreId} label={name} alias={commodore.alias ?? ""} onClose={dismiss} /> });
  const longPress = useLongPress<HTMLButtonElement>(openActions);
  return (
    <article className={`mobile-home-commodore${selected ? " is-selected" : ""}`}>
      <button
        type="button"
        data-press="r1"
        className="mobile-conv-row is-commodore"
        data-commodore-id={commodore.commodoreId}
        onPointerDown={longPress.onPointerDown}
        onPointerMove={longPress.onPointerMove}
        onPointerUp={longPress.onPointerUp}
        onPointerCancel={longPress.onPointerCancel}
        onContextMenu={(event) => {
          event.preventDefault();
          if (longPress.claimContextMenu(event)) return;
          openActions();
        }}
        onClick={onOpen}
      >
        <span className="mobile-conv-row-av"><KeyedAvatar avatarKey={commodoreAvatarKey(commodore.commodoreId)} role="commodore" state={avatarState} size={48} label="" decorative /></span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top">
            <span className="mobile-conv-row-title">{name}</span>
            {askCount > 0 ? <span className="mobile-conv-chip-count">{askCount}</span> : null}
            {commodore.last ? <span className="mobile-conv-row-aside">{time(commodore.last.at)}</span> : null}
          </span>
          <span className="mobile-conv-row-sub">{commodore.last?.text ?? t("mobile.home.noMessage")}</span>
        </span>
      </button>
      {chips.length > 0 ? (
        <div className="mobile-home-objectives">
          {chips.map((chip) => (
            <button key={chip.cluster.id} type="button" data-press="r1" className="mobile-home-objective-chip" onClick={() => onOpenObjective(chip)}>
              <HomeObjectiveMark mode={chip.cluster.executionMode} tone={chip.tone} />
              <span className="mobile-home-objective-title">{chip.cluster.title}</span>
              {chip.progress ? <span className="mobile-home-objective-progress">{chip.progress}</span> : null}
              <MobileIcon name="right" size={14} className="mobile-home-chip-caret" />
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
}
