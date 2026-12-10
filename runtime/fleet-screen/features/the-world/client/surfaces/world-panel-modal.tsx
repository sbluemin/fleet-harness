import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type {
  WorldActorPanelMode,
  WorldActorSpec,
  WorldQuestApprovalSummary,
} from "../../shared/world-types.js";
import type {
  TheWorldClientDeps,
  WorldConversationInitialIntent,
  WorldDrawerRailToggleState,
} from "../deps.js";
import { playCompanionCall, playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { countPendingApprovalsByCommodore, resolveApprovalCommodoreId } from "../standup/standup-status-adapter.js";
import {
  addCompanionActorId,
  closeActorInteraction,
  closeAllHudPopovers,
  suspendTheWorld,
  openActorPanel,
  removeCompanionActorId,
  setInspectedObjectiveId,
  useWorldStore,
} from "../world-store.js";
import {
  formatCommodoreStatusLabel,
  isCommodoreActivelyWorking,
  resolveCommodoreStatusFromActor,
  type ResolvedCommodoreStatus,
} from "../../shared/commodore-status-projection.js";
import { useApprovalClock, WorldApprovalItem } from "./world-approval-card.js";
import { WorldIcon } from "./world-icons.js";
import { blurStrandedHudControl } from "./use-world-shortcuts.js";
import { useWorldDrawerComposerFocus } from "./world-drawer-composer-focus.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";
import "./world-drawer-console.css";

const STATE_LABEL_KEY: Record<WorldActorSpec["state"], TheWorldMessageKey> = {
  idle: "theWorld.state.idle",
  fresh: "theWorld.state.fresh",
  unseen: "theWorld.state.unseen",
  running: "theWorld.state.running",
  awaiting: "theWorld.state.awaiting",
  decision: "theWorld.state.decision",
  review: "theWorld.state.review",
  done: "theWorld.state.done",
  ended: "theWorld.state.ended",
  error: "theWorld.state.error",
};

type DrawerStatusKind = "approval" | "attention" | "working" | "error" | "idle";
type JumpFilterKind = "all" | "approval" | "attention" | "working";

function resolveDrawerStatusKind(status: ResolvedCommodoreStatus): DrawerStatusKind {
  if (status.kind === "decision") return "attention";
  if (status.kind === "running" || status.kind === "queued") return "working";
  if (status.kind === "error") return "error";
  return "idle";
}

function formatJumpDistrictSummary(labels: readonly string[] | undefined): string {
  if (!labels || labels.length === 0) return "";
  if (labels.length <= 2) return labels.join(" · ");
  return `${labels[0]} · ${labels[1]} +${labels.length - 2}`;
}

const DRAWER_DRAFT_FIELD_SELECTOR =
  'textarea:not([disabled]):not([readonly]), input:not([disabled]):not([readonly]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="file"]):not([type="search"]), [contenteditable="true"], [contenteditable=""]';

function isPersistedCommodoreComposerField(el: HTMLElement): boolean {
  return (
    el.classList.contains("objectives-commodore-composer-input")
    || Boolean(el.closest(".objectives-commodore-composer"))
  );
}

function findVisibleDrawerDraftField(drawer: HTMLElement | null): HTMLElement | null {
  if (!drawer) return null;
  const fields = drawer.querySelectorAll<HTMLElement>(DRAWER_DRAFT_FIELD_SELECTOR);
  for (const el of fields) {
    if (el.dataset.worldDraftClean === "true") continue;
    // 사령관 채팅 컴포저 초안은 사령관별 외부 메모리에 유지되므로
    // 상단 HUD 이동·× 닫기·기억 서고 연속 인용을 막지 않는다.
    if (isPersistedCommodoreComposerField(el)) continue;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      if (el.value.trim().length > 0) return el;
    } else if (el.isContentEditable) {
      const text = (el.textContent ?? "").replace(/\u200b/g, "").trim();
      if (text.length > 0) return el;
    }
  }
  return null;
}

/**
 * 사령관·지휘관 드로어의 미전송 임시 폼 초안을 보호한다.
 *
 * - 언마운트 시 유실되는 미저장 폼 입력(예: 신경망 설명 편집 등)이 있으면
 *   초점을 옮기고 전환/닫기를 막는다.
 * - 사령관 채팅 컴포저 초안은 사령관별 외부 메모리에 보존되므로
 *   상단 HUD 전환·× 닫기·기억 서고 연속 인용을 차단하지 않는다.
 */
export function guardDrawerDraft(
  anchor: HTMLElement | null,
  onStatusBanner: ((msg: string) => void) | undefined,
  t: ReturnType<typeof getWorldT>,
): boolean {
  const root = anchor?.closest(".the-world-root") ?? anchor?.ownerDocument ?? null;
  const drawer = root?.querySelector<HTMLElement>(".the-world-drawer") ?? null;
  if (!drawer) return true;

  const visibleField = findVisibleDrawerDraftField(drawer);
  if (visibleField) {
    visibleField.focus({ preventScroll: false });
    onStatusBanner?.(t("theWorld.hud.draftProtectedToast"));
    return false;
  }

  return true;
}

export interface WorldPanelModalProps {
  readonly actor: WorldActorSpec;
  readonly actors?: readonly WorldActorSpec[] | undefined;
  readonly mode: WorldActorPanelMode;
  readonly inspectedObjectiveId: string | null;
  readonly deps: TheWorldClientDeps;
  readonly pendingApprovals?: readonly WorldQuestApprovalSummary[] | undefined;
  readonly onOpenAllApprovals?: (() => void) | undefined;
  readonly onSwitchActor?: ((actor: WorldActorSpec, mode: WorldActorPanelMode) => void) | undefined;
  readonly onStatusBanner?: ((msg: string) => void) | undefined;
}

/**
 * 더 월드 좌측(사이드바 오른쪽) 풀하이트 플로팅 글래스 「사령관·지휘관 콘솔」 드로어.
 *
 * 탭 바 없이 콘솔과 동일한 실제 사령관 대화·신경망·우측 ContextRail 카드와
 * 지휘관 플로우(`CommanderFlowConversation`)·읽기 전용 원장·우측 카드를 공유한다.
 */
export const WorldPanelModal = memo(function WorldPanelModal({
  actor,
  actors,
  mode,
  inspectedObjectiveId,
  deps,
  pendingApprovals,
  onOpenAllApprovals,
  onSwitchActor,
  onStatusBanner,
}: WorldPanelModalProps) {
  const locale = deps.commodore.language();
  const t = getWorldT(locale);
  const store = useWorldStore();
  const isCompanion = store.companionActorIds.includes(actor.id);
  const [jumpPickerOpen, setJumpPickerOpen] = useState(false);
  const [approvalPanelOpen, setApprovalPanelOpen] = useState(false);
  const [jumpQuery, setJumpQuery] = useState("");
  const [jumpFilter, setJumpFilter] = useState<JumpFilterKind>("all");
  const [jumpActiveIndex, setJumpActiveIndex] = useState(0);
  const [railToggle, setRailToggle] = useState<WorldDrawerRailToggleState | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const jumpPopoverRef = useRef<HTMLDivElement | null>(null);
  const jumpSearchInputRef = useRef<HTMLInputElement | null>(null);
  const nameTriggerRef = useRef<HTMLButtonElement | null>(null);
  const approvalSurfaceRef = useRef<HTMLElement | null>(null);
  const approvalTriggerRef = useRef<HTMLButtonElement | null>(null);
  const drawerResize = useWorldDrawerResize(drawerRef);

  const handleCloseDrawer = () => {
    setJumpPickerOpen(false);
    setApprovalPanelOpen(false);
    if (!guardDrawerDraft(drawerRef.current, onStatusBanner, t)) {
      return;
    }
    const worldRoot = drawerRef.current?.closest<HTMLElement>(".the-world-root") ?? null;
    closeActorInteraction();
    blurStrandedHudControl(worldRoot);
    window.requestAnimationFrame(() => {
      blurStrandedHudControl(worldRoot);
    });
  };

  usePopupDismiss({
    open: true,
    surfaceRef: drawerRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "escape") {
        const target = event?.target instanceof HTMLElement ? event.target : null;
        if (
          target
          && drawerRef.current?.contains(target)
          && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
        ) {
          target.blur();
          return;
        }
        if (approvalPanelOpen) {
          setApprovalPanelOpen(false);
          return;
        }
      }
      handleCloseDrawer();
    },
  });

  const commodoreActors = useMemo(
    () => (actors ?? []).filter((a) => a.role === "commodore" && Boolean(a.commodoreId)),
    [actors],
  );
  const isCommodore = actor.role === "commodore" && Boolean(actor.commodoreId);
  const showQuickSwitch = isCommodore && commodoreActors.length >= 2;
  const currentCommodoreIndex = useMemo(
    () => (showQuickSwitch ? commodoreActors.findIndex((a) => a.id === actor.id) : -1),
    [actor.id, commodoreActors, showQuickSwitch],
  );
  const hasHudPopoverOpen =
    store.toolsMenuOpen
    || store.weatherPopoverOpen
    || store.debugPopoverOpen
    || store.emoteWheelOpen;

  useEffect(() => {
    if (!jumpPickerOpen) return;
    if (hasHudPopoverOpen || drawerResize.isResizing || !showQuickSwitch) {
      setJumpPickerOpen(false);
    }
  }, [drawerResize.isResizing, hasHudPopoverOpen, jumpPickerOpen, showQuickSwitch]);

  useEffect(() => {
    if (!jumpPickerOpen) return undefined;
    const rafId = window.requestAnimationFrame(() => {
      jumpSearchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [jumpPickerOpen]);

  usePopupDismiss({
    open: jumpPickerOpen,
    surfaceRef: jumpPopoverRef,
    anchorRefs: [nameTriggerRef],
    dismissOnOutsidePointer: true,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      if (reason === "escape" && jumpQuery.length > 0) {
        setJumpQuery("");
        jumpSearchInputRef.current?.focus();
        return;
      }
      setJumpPickerOpen(false);
    },
  });

  usePopupDismiss({
    open: approvalPanelOpen,
    surfaceRef: approvalSurfaceRef,
    anchorRefs: [approvalTriggerRef],
    dismissOnOutsidePointer: true,
    outsidePolicy: "topmost",
    onDismiss: () => setApprovalPanelOpen(false),
  });

  const handleToggleJumpPicker = useCallback(() => {
    if (!showQuickSwitch) return;
    if (jumpPickerOpen) {
      setJumpPickerOpen(false);
      return;
    }
    closeAllHudPopovers();
    setApprovalPanelOpen(false);
    setJumpQuery("");
    setJumpFilter("all");
    setJumpActiveIndex(currentCommodoreIndex >= 0 ? currentCommodoreIndex : 0);
    setJumpPickerOpen(true);
  }, [currentCommodoreIndex, jumpPickerOpen, showQuickSwitch]);

  const switchCommodoreActor = useCallback((target: WorldActorSpec) => {
    setJumpPickerOpen(false);
    if (target.id === actor.id) return;
    if (!guardDrawerDraft(drawerRef.current, onStatusBanner, t)) {
      return;
    }
    playDistrictHover();
    if (onSwitchActor) onSwitchActor(target, "chat");
    else openActorPanel(target.id, "chat", null);
  }, [actor.id, onStatusBanner, onSwitchActor, t]);

  const handleSelectJumpCommodore = useCallback((target: WorldActorSpec) => {
    switchCommodoreActor(target);
  }, [switchCommodoreActor]);

  const workingCommodoreIds = useMemo(() => {
    const working = new Set<string>();
    if (!showQuickSwitch) return working;

    for (const item of actors ?? []) {
      if (item.role !== "commodore" && item.commodoreId && (item.state === "running" || Boolean(item.workStep))) {
        working.add(item.commodoreId);
      }
    }

    for (const item of commodoreActors) {
      if (!item.commodoreId) continue;
      const snap = deps.commodore?.read?.(item.commodoreId);
      if (snap?.view?.run.phase === "turn") {
        working.add(item.commodoreId);
      }
    }

    const clusters = deps.clusters?.get?.().filter((cluster) => !cluster.row?.commodore);
    if (clusters && clusters.length > 0) {
      const records = deps.readObjectiveRecords?.() ?? [];
      const recordById = new Map(records.map((rec) => [rec.id, rec]));
      for (const cluster of clusters) {
        if (!cluster.commodoreId || cluster.row?.glyph === "done") continue;
        const rootRec = cluster.root ? recordById.get(cluster.root) : undefined;
        const rootLive = cluster.root ? deps.getSessionWorkStep?.(cluster.root) : undefined;
        const clusterRowActive =
          cluster.row !== undefined
          && cluster.row.glyph !== "fresh"
          && cluster.row.glyph !== "review"
          && cluster.row.personTurnAt === undefined;
        if (rootRec?.status === "running" || rootLive?.working === true || clusterRowActive) {
          working.add(cluster.commodoreId);
          continue;
        }
        for (const member of cluster.members) {
          if (member.pending || member.progress === "done") continue;
          const memLive = deps.getSessionWorkStep?.(member.objectiveId);
          if (member.progress === "running" || memLive?.working === true) {
            working.add(cluster.commodoreId);
            break;
          }
        }
      }
    }

    return working;
  }, [actors, commodoreActors, deps, showQuickSwitch]);

  const pendingApprovalCountByCommodoreId = useMemo(
    () => countPendingApprovalsByCommodore(pendingApprovals),
    [pendingApprovals],
  );

  const jumpEntries = useMemo(() => {
    if (!showQuickSwitch) return [];
    return commodoreActors.map((item, idx) => {
      const resolved = resolveCommodoreStatusFromActor(item);
      const baseKind = resolveDrawerStatusKind(resolved);
      const approvalCount = item.commodoreId ? (pendingApprovalCountByCommodoreId.get(item.commodoreId) ?? 0) : 0;
      const hasPendingApproval = approvalCount > 0;
      const kind: DrawerStatusKind = hasPendingApproval ? "approval" : baseKind;
      const isAttention = baseKind === "attention";
      const isWorking =
        isCommodoreActivelyWorking({ actor: item })
        || Boolean(item.commodoreId && workingCommodoreIds.has(item.commodoreId));
      const label = hasPendingApproval
        ? (approvalCount > 1
            ? t("theWorld.fastTravel.statusApprovalCount", { count: approvalCount })
            : t("theWorld.fastTravel.statusApproval"))
        : formatCommodoreStatusLabel(resolved, locale);
      const districtSummary = formatJumpDistrictSummary(item.theaterLabels);
      const searchText = [
        item.name,
        item.subtitle,
        ...(item.theaterLabels ?? []),
        label,
      ].join(" ").toLowerCase();
      return {
        actor: item,
        position: idx + 1,
        statusKind: kind,
        approvalCount,
        hasPendingApproval,
        isAttention,
        isWorking,
        statusLabel: label,
        districtSummary,
        searchText,
      };
    });
  }, [commodoreActors, locale, pendingApprovalCountByCommodoreId, showQuickSwitch, t, workingCommodoreIds]);

  const jumpFilterCounts = useMemo(() => {
    let approval = 0;
    let attention = 0;
    let working = 0;
    for (const entry of jumpEntries) {
      if (entry.hasPendingApproval) approval += 1;
      if (entry.isAttention) attention += 1;
      if (entry.isWorking) working += 1;
    }
    return {
      all: jumpEntries.length,
      approval,
      attention,
      working,
    };
  }, [jumpEntries]);

  useEffect(() => {
    if (jumpFilter === "approval" && jumpFilterCounts.approval === 0) {
      setJumpFilter("all");
    }
  }, [jumpFilter, jumpFilterCounts.approval]);

  const filteredJumpEntries = useMemo(() => {
    const q = jumpQuery.trim().toLowerCase();
    return jumpEntries.filter((entry) => {
      if (jumpFilter === "approval" && !entry.hasPendingApproval) return false;
      if (jumpFilter === "attention" && !entry.isAttention) return false;
      if (jumpFilter === "working" && !entry.isWorking) return false;
      if (q.length > 0 && !entry.searchText.includes(q)) return false;
      return true;
    });
  }, [jumpEntries, jumpFilter, jumpQuery]);

  useEffect(() => {
    if (!jumpPickerOpen) return;
    if (filteredJumpEntries.length === 0) {
      setJumpActiveIndex(0);
      return;
    }
    setJumpActiveIndex((prev) => Math.min(prev, filteredJumpEntries.length - 1));
  }, [filteredJumpEntries.length, jumpPickerOpen]);

  const handleStepCommodore = useCallback((delta: -1 | 1) => {
    if (!showQuickSwitch) return;
    const idx = commodoreActors.findIndex((a) => a.id === actor.id);
    if (idx < 0) return;
    const next = commodoreActors[(idx + delta + commodoreActors.length) % commodoreActors.length]!;
    switchCommodoreActor(next);
  }, [actor.id, commodoreActors, showQuickSwitch, switchCommodoreActor]);

  useEffect(() => {
    if (!showQuickSwitch) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      // macOS 단어 이동(Option+←/→)과 충돌하지 않도록 텍스트 입력 포커스 중에는 양보한다.
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) {
          return;
        }
      }
      const idx = commodoreActors.findIndex((a) => a.id === actor.id);
      if (idx < 0) return;
      event.preventDefault();
      event.stopPropagation();
      handleStepCommodore(event.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [actor.id, commodoreActors, handleStepCommodore, showQuickSwitch]);

  const activeObjectiveId = inspectedObjectiveId
    ?? (!isCommodore ? (actor.rootObjectiveId ?? actor.objectiveId ?? null) : null);

  const subscribeChatDraft = useCallback(
    (listener: () => void) => (
      isCommodore && actor.commodoreId && deps.subscribeCommodoreChatDraft
        ? deps.subscribeCommodoreChatDraft(actor.commodoreId, listener)
        : () => undefined
    ),
    [actor.commodoreId, deps, isCommodore],
  );
  const readChatDraft = useCallback(
    () => Boolean(isCommodore && actor.commodoreId && deps.hasCommodoreChatDraft?.(actor.commodoreId)),
    [actor.commodoreId, deps, isCommodore],
  );
  const hasSavedChatDraft = useSyncExternalStore(subscribeChatDraft, readChatDraft, readChatDraft);
  const commodoreStatus = isCommodore ? resolveCommodoreStatusFromActor(actor) : null;
  const activeActorApprovalCount =
    isCommodore && actor.commodoreId
      ? (pendingApprovalCountByCommodoreId.get(actor.commodoreId) ?? 0)
      : 0;
  const actorPendingApprovals = useMemo(() => {
    if (!isCommodore || !actor.commodoreId || !pendingApprovals || pendingApprovals.length === 0) {
      return [];
    }
    return pendingApprovals.filter((approval) => resolveApprovalCommodoreId(approval) === actor.commodoreId);
  }, [actor.commodoreId, isCommodore, pendingApprovals]);
  const activeActorHasPendingApproval = activeActorApprovalCount > 0;
  const approvalNow = useApprovalClock(
    approvalPanelOpen && actorPendingApprovals.some((item) => item.expiresAt !== undefined),
  );

  useEffect(() => {
    setApprovalPanelOpen(false);
  }, [actor.id]);

  useEffect(() => {
    if (approvalPanelOpen && actorPendingApprovals.length === 0) {
      setApprovalPanelOpen(false);
    }
  }, [actorPendingApprovals.length, approvalPanelOpen]);
  const statusKind: DrawerStatusKind = activeActorHasPendingApproval
    ? "approval"
    : commodoreStatus
      ? resolveDrawerStatusKind(commodoreStatus)
      : actor.state === "error"
        ? "error"
        : actor.needsAttention
          ? "attention"
          : actor.state === "running"
            ? "working"
            : "idle";
  const statusLabel = activeActorHasPendingApproval
    ? (activeActorApprovalCount > 1
        ? t("theWorld.fastTravel.statusApprovalCount", { count: activeActorApprovalCount })
        : t("theWorld.fastTravel.statusApproval"))
    : commodoreStatus
      ? formatCommodoreStatusLabel(commodoreStatus, locale)
      : t(STATE_LABEL_KEY[actor.state]);

  const initialIntent: WorldConversationInitialIntent = isCommodore
    ? (mode === "goals" ? "goals" : mode === "info" ? "map" : "chat")
    : (mode === "info" ? "ledger" : "chat");

  useWorldDrawerComposerFocus({
    drawerRef,
    enabled: mode !== "info",
    blocked: jumpPickerOpen || approvalPanelOpen,
    focusKey: `${actor.id}:${inspectedObjectiveId ?? ""}:${mode}:${store.drawerFocusSeq}`,
  });

  const handleOpenObjectiveInDrawer = useCallback((objectiveId: string) => {
    setInspectedObjectiveId(objectiveId);
  }, []);

  const handleOpenCommodoreInDrawer = useCallback((commodoreId: string) => {
    const target = commodoreActors.find((candidate) => candidate.commodoreId === commodoreId);
    if (target) {
      switchCommodoreActor(target);
      return;
    }
    openActorPanel(`commodore:${commodoreId}`, "chat", null);
  }, [commodoreActors, switchCommodoreActor]);

  const canOpenInConsole = Boolean(actor.commodoreId && (isCommodore || activeObjectiveId));
  const handleOpenInConsole = () => {
    if (!actor.commodoreId) return;
    playDistrictSelect();
    if (activeObjectiveId) {
      deps.openObjectiveInConsole(actor.commodoreId, activeObjectiveId);
    } else if (isCommodore) {
      deps.openCommodoreInConsole(actor.commodoreId, { tab: "log" });
    }
    suspendTheWorld();
  };

  return (
    <aside
      ref={drawerRef}
      style={drawerResize.drawerStyle}
      className={`the-world-drawer is-chat-mode${drawerResize.hasCustomWidth ? " has-custom-width" : ""}${drawerResize.isResizing ? " is-resizing" : ""}${jumpPickerOpen ? " is-jump-picker-open" : ""}${approvalPanelOpen ? " is-approval-open" : ""}`}
      data-tone={actor.tone}
      data-visible-chat-draft={isCommodore && !inspectedObjectiveId && hasSavedChatDraft ? "true" : undefined}
      role="dialog"
      aria-label={t("theWorld.drawer.aria", { name: actor.name })}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* 우측(월드 쪽) 경계 드래그 리사이즈 핸들 — 오른쪽으로 끌거나 → 키로 넓힘 (더블클릭으로 기본 너비 복원) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("theWorld.drawer.resizeAria")}
        aria-valuemin={drawerResize.minWidth}
        aria-valuemax={drawerResize.maxWidth}
        aria-valuenow={drawerResize.currentWidth}
        title={t("theWorld.drawer.resizeTitle")}
        tabIndex={0}
        className={`the-world-drawer-resize-handle${drawerResize.isResizing ? " is-active" : ""}`}
        onPointerDown={drawerResize.startResize}
        onDoubleClick={(e) => {
          e.stopPropagation();
          drawerResize.resetWidth();
        }}
        onKeyDown={drawerResize.handleResizeKeyDown}
      />
      {drawerResize.resizeWidth !== null ? (
        <div className="the-world-drawer-resize-readout" aria-hidden="true">
          {drawerResize.resizeWidth}px
        </div>
      ) : null}

      <div className="the-world-drawer-crest" aria-hidden="true" />

      {/* 슬림 1행 헤더 */}
      <header className="the-world-drawer-head">
        <div className="the-world-drawer-identity">
          <div className="the-world-drawer-portrait" data-tone={actor.tone}>
            <MongleAvatar
              base={actor.baseId}
              tone={actor.tone}
              role={actor.role}
              state={actor.state}
              activity={actor.activity}
              size={34}
              label={actor.name}
              decorative
            />
          </div>
          <div className="the-world-drawer-identity-meta">
            <div className="the-world-drawer-title-row">
              {showQuickSwitch && currentCommodoreIndex >= 0 ? (
                <button
                  ref={nameTriggerRef}
                  type="button"
                  className={`the-world-drawer-name-trigger${jumpPickerOpen ? " is-open" : ""}`}
                  data-testid="world-drawer-name-jump-trigger"
                  aria-expanded={jumpPickerOpen}
                  aria-haspopup="dialog"
                  aria-label={t("theWorld.drawer.jumpTriggerAria", {
                    current: currentCommodoreIndex + 1,
                    total: commodoreActors.length,
                  })}
                  title={t("theWorld.drawer.jumpTriggerAria", {
                    current: currentCommodoreIndex + 1,
                    total: commodoreActors.length,
                  })}
                  onClick={handleToggleJumpPicker}
                >
                  <span className="the-world-drawer-name">{actor.name}</span>
                  <span className="the-world-drawer-name-caret" aria-hidden="true">▾</span>
                </button>
              ) : (
                <span className="the-world-drawer-name">{actor.name}</span>
              )}
              {statusKind === "approval" && actorPendingApprovals.length > 0 ? (
                <button
                  ref={approvalTriggerRef}
                  type="button"
                  className={`the-world-rpg-status is-approval is-actionable${approvalPanelOpen ? " is-open" : ""}`}
                  data-testid="world-drawer-header-status"
                  aria-expanded={approvalPanelOpen}
                  aria-controls="world-drawer-approval-surface"
                  aria-haspopup="dialog"
                  aria-label={t("theWorld.drawer.approvalBadgeAria", { count: actorPendingApprovals.length })}
                  title={t("theWorld.drawer.approvalBadgeAria", { count: actorPendingApprovals.length })}
                  onClick={() => {
                    playDistrictSelect();
                    setJumpPickerOpen(false);
                    setApprovalPanelOpen((prev) => !prev);
                  }}
                >
                  <span className="the-world-rpg-status-dot" aria-hidden="true" />
                  <span>{statusLabel}</span>
                  <span className="the-world-rpg-status-caret" aria-hidden="true">▾</span>
                </button>
              ) : statusKind !== "idle" ? (
                <span
                  className={`the-world-rpg-status is-${statusKind}`}
                  data-testid="world-drawer-header-status"
                >
                  <span className="the-world-rpg-status-dot" aria-hidden="true" />
                  <span>{statusLabel}</span>
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="the-world-drawer-controls">
          {isCommodore ? (
            <button
              type="button"
              className={`the-world-btn${isCompanion ? " is-active" : ""}`}
              aria-pressed={isCompanion}
              onClick={() => {
                if (isCompanion) {
                  removeCompanionActorId(actor.id);
                  playDistrictSelect();
                } else {
                  addCompanionActorId(actor.id);
                  playCompanionCall();
                }
              }}
            >
              <WorldIcon name={isCompanion ? "close" : "approach"} size={13} tone={isCompanion ? "amber" : "teal"} />
              <span>{isCompanion ? t("theWorld.companion.endWalk") : t("theWorld.companion.walkTogether")}</span>
            </button>
          ) : null}
          {railToggle ? (
            <button
              type="button"
              className={`the-world-btn is-icon-only the-world-drawer-rail-toggle${railToggle.expanded ? " is-expanded" : ""}`}
              data-testid="world-drawer-rail-toggle"
              data-context-rail-keep=""
              aria-expanded={railToggle.expanded}
              aria-label={railToggle.label}
              title={railToggle.label}
              onClick={railToggle.toggle}
            >
              <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="2" y="2.5" width="12" height="11" rx="2" />
                <path d="M10.2 2.5v11" />
              </svg>
            </button>
          ) : null}
          {canOpenInConsole ? (
            <button
              type="button"
              className="the-world-btn is-icon-only"
              aria-label={t("theWorld.drawer.openInConsoleAria", { name: actor.name })}
              title={t("theWorld.drawer.openInConsole")}
              onClick={handleOpenInConsole}
            >
              <WorldIcon name="portalExit" size={14} tone="cerulean" />
            </button>
          ) : null}
          <button
            type="button"
            className="the-world-btn is-icon-only"
            aria-label={t("theWorld.panel.closeAria")}
            onClick={handleCloseDrawer}
          >
            <WorldIcon name="close" size={14} />
          </button>
        </div>

        {/* 사령관 즉시 점프 팝오버 (검색 + 확인 필요·작업 중·전체 상태 필터 + 1클릭 이동) */}
        {showQuickSwitch && jumpPickerOpen ? (
          <div
            ref={jumpPopoverRef}
            className="the-world-drawer-jump-popover"
            role="dialog"
            aria-label={t("theWorld.drawer.jumpPickerAria")}
            data-testid="world-drawer-jump-popover"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "ArrowDown") {
                if (filteredJumpEntries.length === 0) return;
                event.preventDefault();
                setJumpActiveIndex((prev) => (prev + 1) % filteredJumpEntries.length);
              } else if (event.key === "ArrowUp") {
                if (filteredJumpEntries.length === 0) return;
                event.preventDefault();
                setJumpActiveIndex((prev) => (prev - 1 + filteredJumpEntries.length) % filteredJumpEntries.length);
              } else if (event.key === "Enter") {
                const picked = filteredJumpEntries[jumpActiveIndex];
                if (!picked) return;
                event.preventDefault();
                handleSelectJumpCommodore(picked.actor);
              }
            }}
          >
            <div className="the-world-drawer-jump-search">
              <WorldIcon name="inspect" size={13} tone="inherit" />
              <input
                ref={jumpSearchInputRef}
                type="search"
                className="the-world-drawer-jump-input"
                data-testid="world-drawer-jump-search"
                data-world-draft-clean="true"
                value={jumpQuery}
                placeholder={t("theWorld.drawer.jumpSearchPlaceholder")}
                aria-label={t("theWorld.drawer.jumpSearchAria")}
                onChange={(event) => {
                  setJumpQuery(event.target.value);
                  setJumpActiveIndex(0);
                }}
              />
              {jumpQuery.length > 0 ? (
                <button
                  type="button"
                  className="the-world-drawer-jump-clear"
                  aria-label={t("theWorld.drawer.jumpSearchClearAria")}
                  onClick={() => {
                    setJumpQuery("");
                    setJumpActiveIndex(0);
                    jumpSearchInputRef.current?.focus();
                  }}
                >
                  <WorldIcon name="close" size={11} />
                </button>
              ) : null}
            </div>

            <div
              className="the-world-drawer-jump-filters"
              role="group"
              aria-label={t("theWorld.drawer.jumpFilterAria")}
            >
              {([
                { id: "all", label: t("theWorld.drawer.jumpFilterAll"), count: jumpFilterCounts.all },
                ...(jumpFilterCounts.approval > 0
                  ? [{ id: "approval" as const, label: t("theWorld.drawer.jumpFilterApproval"), count: jumpFilterCounts.approval }]
                  : []),
                { id: "attention", label: t("theWorld.drawer.jumpFilterAttention"), count: jumpFilterCounts.attention },
                { id: "working", label: t("theWorld.drawer.jumpFilterWorking"), count: jumpFilterCounts.working },
              ] as const).map((filterItem) => {
                const active = jumpFilter === filterItem.id;
                const isApproval = filterItem.id === "approval";
                return (
                  <button
                    key={filterItem.id}
                    type="button"
                    className={`the-world-drawer-jump-filter-btn is-${filterItem.id}${isApproval ? " has-approval" : ""}${active ? " is-active" : ""}`}
                    data-testid={`world-drawer-jump-filter-${filterItem.id}`}
                    aria-pressed={active}
                    onClick={() => {
                      setJumpFilter(filterItem.id);
                      setJumpActiveIndex(0);
                      jumpSearchInputRef.current?.focus();
                    }}
                  >
                    {isApproval ? (
                      <span className="the-world-approval-dot" aria-hidden="true" />
                    ) : null}
                    <span>{filterItem.label}</span>
                    <span className="the-world-drawer-jump-filter-count">{filterItem.count}</span>
                  </button>
                );
              })}
            </div>

            <div
              className="the-world-drawer-jump-list"
              role="listbox"
              aria-label={t("theWorld.drawer.jumpPickerAria")}
              data-testid="world-drawer-jump-list"
            >
              {filteredJumpEntries.length === 0 ? (
                <div className="the-world-drawer-jump-empty" data-testid="world-drawer-jump-empty">
                  {t("theWorld.drawer.jumpEmpty")}
                </div>
              ) : (
                filteredJumpEntries.map((entry, idx) => {
                  const isCurrent = entry.actor.id === actor.id;
                  const isHighlighted = idx === jumpActiveIndex;
                  return (
                    <button
                      key={entry.actor.id}
                      type="button"
                      role="option"
                      aria-selected={isCurrent}
                      className={`the-world-drawer-jump-item${isCurrent ? " is-current" : ""}${isHighlighted ? " is-highlighted" : ""}${entry.statusKind === "approval" ? " is-approval" : entry.statusKind === "attention" ? " is-attention" : ""}`}
                      data-testid={`world-drawer-jump-item-${entry.actor.commodoreId ?? entry.actor.id}`}
                      data-commodore-name={entry.actor.name}
                      data-status-kind={entry.statusKind}
                      data-pending-approval={entry.hasPendingApproval ? String(entry.approvalCount) : undefined}
                      onMouseEnter={() => setJumpActiveIndex(idx)}
                      onClick={() => handleSelectJumpCommodore(entry.actor)}
                    >
                      <span className="the-world-drawer-jump-idx" aria-hidden="true">
                        {entry.position}
                      </span>
                      <MongleAvatar
                        base={entry.actor.baseId}
                        tone={entry.actor.tone}
                        role={entry.actor.role}
                        state={entry.actor.state}
                        activity={entry.actor.activity}
                        size={22}
                        label={entry.actor.name}
                        decorative
                      />
                      <span className="the-world-drawer-jump-meta">
                        <span className="the-world-drawer-jump-name-row">
                          <span className="the-world-drawer-jump-name">{entry.actor.name}</span>
                          {isCurrent ? (
                            <span className="the-world-drawer-jump-current-tag">
                              {t("theWorld.drawer.jumpCurrentBadge")}
                            </span>
                          ) : null}
                        </span>
                        {entry.districtSummary ? (
                          <span className="the-world-drawer-jump-districts">
                            {entry.districtSummary}
                          </span>
                        ) : null}
                      </span>
                      {entry.statusKind !== "idle" ? (
                        <span className={`the-world-rpg-status is-${entry.statusKind} the-world-drawer-jump-status`}>
                          <span className="the-world-rpg-status-dot" aria-hidden="true" />
                          <span>{entry.statusLabel}</span>
                        </span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) : null}
        {/* 사령관 드로어 헤더 '승인 대기 ▾' 클릭 시 해당 사령관으로 필터된 공용 approval-surface 카드 재사용 */}
        {approvalPanelOpen && actorPendingApprovals.length > 0 ? (
          <section
            ref={approvalSurfaceRef}
            id="world-drawer-approval-surface"
            className="approval-surface the-world-drawer-approval-surface"
            data-testid="world-drawer-approval-surface"
            role="dialog"
            aria-modal="false"
            aria-label={t("theWorld.approval.drawerTitle")}
          >
            <header className="approval-surface-head">
              <h2>{t("theWorld.approval.drawerTitle")}</h2>
              <p className="approval-surface-sub">{actorPendingApprovals.length}</p>
              {onOpenAllApprovals && (pendingApprovals?.length ?? 0) > actorPendingApprovals.length ? (
                <button
                  type="button"
                  className="the-world-approval-link-btn"
                  data-testid="world-drawer-approval-view-all"
                  aria-label={t("theWorld.approval.viewAllAria", { count: pendingApprovals?.length ?? 0 })}
                  onClick={() => {
                    playDistrictSelect();
                    setApprovalPanelOpen(false);
                    onOpenAllApprovals();
                  }}
                >
                  {t("theWorld.approval.viewAll")}
                </button>
              ) : null}
              <button
                type="button"
                className="approval-close"
                data-testid="world-drawer-approval-close"
                aria-label={t("theWorld.drawer.approvalCloseAria")}
                onClick={() => setApprovalPanelOpen(false)}
              >
                ✕
              </button>
            </header>
            <div className="approval-surface-scroll">
              <div className="approval-stack">
                {actorPendingApprovals.map((approval) => {
                  const jumpObjectiveId = approval.objectiveId && approval.objectiveId !== inspectedObjectiveId
                    ? approval.objectiveId
                    : null;
                  const jumpCommodoreId = !jumpObjectiveId
                    ? (approval.targetId && approval.targetId !== actor.commodoreId
                        ? approval.targetId
                        : approval.proposerId && approval.proposerId !== actor.commodoreId
                          ? approval.proposerId
                          : null)
                    : null;
                  const moveAction = jumpObjectiveId || jumpCommodoreId ? (
                    <button
                      type="button"
                      className="approval-btn"
                      data-testid={`world-drawer-approval-focus-${approval.id}`}
                      aria-label={t("theWorld.approval.focusActorAria")}
                      onClick={() => {
                        playDistrictSelect();
                        setApprovalPanelOpen(false);
                        if (jumpObjectiveId) handleOpenObjectiveInDrawer(jumpObjectiveId);
                        else if (jumpCommodoreId) handleOpenCommodoreInDrawer(jumpCommodoreId);
                      }}
                    >
                      {t("theWorld.approval.focusActor")}
                    </button>
                  ) : undefined;
                  const sharedCard = deps.renderApprovalCard?.({
                    approvalId: approval.id,
                    actions: moveAction,
                  });
                  if (sharedCard !== undefined) {
                    return (
                      <div key={approval.id} data-testid={`world-drawer-approval-item-${approval.id}`}>
                        {sharedCard}
                      </div>
                    );
                  }
                  return (
                    <article
                      key={approval.id}
                      className="approval-card"
                      data-testid={`world-drawer-approval-item-${approval.id}`}
                    >
                      <WorldApprovalItem
                        approval={approval}
                        deps={deps}
                        now={approvalNow}
                        allowTestId={`world-drawer-approval-allow-${approval.id}`}
                        denyTestId={`world-drawer-approval-deny-${approval.id}`}
                      />
                    </article>
                  );
                })}
              </div>
            </div>
          </section>
        ) : null}
      </header>

      {/* 사령관 빠른 전환 스트립 (드로어 닫지 않고 탭 유지 + 카메라 자동 글라이드) */}
      {showQuickSwitch ? (
        <nav
          className="the-world-drawer-switch-strip"
          aria-label={t("theWorld.drawer.switchStripAria")}
        >
          {commodoreActors.map((item) => {
            const isCurrent = item.id === actor.id;
            const itemStatus = resolveDrawerStatusKind(resolveCommodoreStatusFromActor(item));
            return (
              <button
                key={item.id}
                type="button"
                className={`the-world-drawer-switch-pill${isCurrent ? " is-active" : ""}${itemStatus === "attention" ? " is-attention" : ""}`}
                data-tone={item.tone}
                aria-current={isCurrent ? "true" : undefined}
                aria-label={t("theWorld.drawer.switchToAria", { name: item.name })}
                onClick={() => {
                  switchCommodoreActor(item);
                }}
              >
                <MongleAvatar
                  base={item.baseId}
                  tone={item.tone}
                  role={item.role}
                  state={item.state}
                  activity={item.activity}
                  size={16}
                  label={item.name}
                  decorative
                />
                <span className="the-world-drawer-switch-name">{item.name}</span>
                {itemStatus !== "idle" ? (
                  <span className={`the-world-drawer-switch-dot is-${itemStatus}`} aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </nav>
      ) : null}

      {/* 사령관 드로어 내 목표 인월드 드릴다운 복귀 바 */}
      {isCommodore && inspectedObjectiveId ? (
        <div className="the-world-drawer-subbar" data-testid="world-drawer-objective-subbar">
          <button
            type="button"
            className="the-world-drawer-back-btn"
            data-testid="world-drawer-back-to-commodore"
            onClick={() => setInspectedObjectiveId(null)}
          >
            <WorldIcon name="wheelBack" size={12} />
            <span>{t("theWorld.drawer.backToCommodore")}</span>
          </button>
        </div>
      ) : null}

      {/* 드로어 본문: 사령관(대화·신경망·우측 카드) / 지휘관·구성원(플로우·원장·우측 카드) 공용 콘솔 표면 */}
      <div className="the-world-drawer-body is-chat">
        {deps.renderActorConversation({
          actor,
          inspectedObjectiveId,
          initialIntent,
          onRailToggleChange: setRailToggle,
          onOpenObjective: handleOpenObjectiveInDrawer,
          onOpenCommodore: handleOpenCommodoreInDrawer,
          onClose: handleCloseDrawer,
        })}
      </div>
    </aside>
  );
});
