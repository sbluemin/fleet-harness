import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type {
  WorldActorPanelMode,
  WorldActorSpec,
  WorldDistrictSpec,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playCompanionCall, playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  addCompanionActorId,
  closeActorInteraction,
  exitTheWorld,
  openActorPanel,
  removeCompanionActorId,
  setInspectedObjectiveId,
  useWorldStore,
} from "../world-store.js";
import {
  formatCommodoreStatusLabel,
  resolveCommodoreStatusFromActor,
} from "../../shared/commodore-status-projection.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { blurStrandedHudControl } from "./use-world-shortcuts.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";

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

interface DrawerTabSpec {
  readonly id: WorldActorPanelMode;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly labelKey: TheWorldMessageKey;
}

const COMMODORE_TABS: readonly DrawerTabSpec[] = [
  { id: "chat", icon: "chat", tone: "amber", labelKey: "theWorld.drawer.tabChat" },
  { id: "goals", icon: "questMap", tone: "moss", labelKey: "theWorld.drawer.tabGoals" },
  { id: "info", icon: "inspect", tone: "cerulean", labelKey: "theWorld.drawer.tabProfile" },
  { id: "settings", icon: "settings", tone: "indigo", labelKey: "theWorld.drawer.tabSettings" },
];

const OBJECTIVE_ACTOR_TABS: readonly DrawerTabSpec[] = [
  { id: "chat", icon: "chat", tone: "amber", labelKey: "theWorld.drawer.tabChat" },
  { id: "goals", icon: "questMap", tone: "moss", labelKey: "theWorld.drawer.tabGoals" },
  { id: "info", icon: "crew", tone: "cerulean", labelKey: "theWorld.drawer.tabCrew" },
];

export interface WorldPanelModalProps {
  readonly actor: WorldActorSpec;
  readonly actors?: readonly WorldActorSpec[] | undefined;
  readonly mode: WorldActorPanelMode;
  readonly inspectedObjectiveId: string | null;
  readonly deps: TheWorldClientDeps;
  readonly districts?: readonly WorldDistrictSpec[] | undefined;
  readonly onSwitchActor?: ((actor: WorldActorSpec, mode: WorldActorPanelMode) => void) | undefined;
  readonly onJumpToDistrict?: ((theaterId: string) => void) | undefined;
  readonly onOpenRoutineBoard?: ((commodoreId: string) => void) | undefined;
  readonly onStatusBanner?: ((msg: string) => void) | undefined;
}

/**
 * 더 월드 우측 플로팅 글래스 「사령관 작전 수첩」 드로어.
 *
 * 좌측 55%+ 초원 시야를 열어 둔 채 우측 슬라이드 시트로 통합해,
 * 실제 콘솔 채팅(`대화`)과 목표·프로필·설정(또는 구성원) 탭을 한 수첩에서 오간다.
 */
export const WorldPanelModal = memo(function WorldPanelModal({
  actor,
  actors,
  mode,
  inspectedObjectiveId,
  deps,
  districts,
  onSwitchActor,
  onJumpToDistrict,
  onOpenRoutineBoard,
  onStatusBanner: _onStatusBanner,
}: WorldPanelModalProps) {
  const t = getWorldT(deps.commodore.language());
  const store = useWorldStore();
  const isCompanion = store.companionActorIds.includes(actor.id);
  const [subObjectiveTab, setSubObjectiveTab] = useState<"live" | "goal" | "crew">("live");
  const drawerRef = useRef<HTMLElement | null>(null);
  const drawerResize = useWorldDrawerResize(drawerRef);

  useEffect(() => {
    setSubObjectiveTab("live");
  }, [inspectedObjectiveId]);

  const handleCloseDrawer = () => {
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

  const handleStepCommodore = useCallback((delta: -1 | 1) => {
    if (!showQuickSwitch) return;
    const idx = commodoreActors.findIndex((a) => a.id === actor.id);
    if (idx < 0) return;
    const next = commodoreActors[(idx + delta + commodoreActors.length) % commodoreActors.length]!;
    playDistrictHover();
    if (onSwitchActor) onSwitchActor(next, mode);
    else openActorPanel(next.id, mode, null);
  }, [actor.id, commodoreActors, mode, onSwitchActor, showQuickSwitch]);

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

  const isChatMode = mode === "chat" && (!isCommodore || !inspectedObjectiveId);
  const commodoreStatus = isCommodore ? resolveCommodoreStatusFromActor(actor) : null;
  const statusKind = commodoreStatus
    ? (commodoreStatus.kind === "decision"
        ? "attention"
        : commodoreStatus.kind === "running" || commodoreStatus.kind === "queued"
          ? "working"
          : commodoreStatus.kind === "error"
            ? "error"
            : "idle")
    : actor.state === "error"
      ? "error"
      : actor.needsAttention
        ? "attention"
        : actor.state === "running"
          ? "working"
          : "idle";
  const statusLabel = commodoreStatus
    ? formatCommodoreStatusLabel(commodoreStatus, deps.commodore.language())
    : t(STATE_LABEL_KEY[actor.state]);

  const tabs = isCommodore ? COMMODORE_TABS : OBJECTIVE_ACTOR_TABS;
  const effectiveObjectiveTab: "live" | "goal" | "crew" = mode === "info" ? "crew" : subObjectiveTab;

  const handleOpenObjectiveFromChat = (objectiveId: string) => {
    setSubObjectiveTab("live");
    openActorPanel(actor.id, "goals", objectiveId);
  };

  const canOpenInConsole = Boolean(actor.commodoreId && (isCommodore || activeObjectiveId));
  const handleOpenInConsole = () => {
    if (!actor.commodoreId) return;
    playDistrictSelect();
    if (activeObjectiveId) {
      deps.openObjectiveInConsole(actor.commodoreId, activeObjectiveId);
    } else if (isCommodore) {
      const consoleTab = mode === "chat" ? "log" : mode;
      deps.openCommodoreInConsole(actor.commodoreId, { tab: consoleTab });
    }
    exitTheWorld({ reducedMotion: deps.isReducedMotion() });
  };

  return (
    <aside
      ref={drawerRef}
      style={drawerResize.drawerStyle}
      className={`the-world-drawer${isChatMode ? " is-chat-mode" : ""}${drawerResize.hasCustomWidth ? " has-custom-width" : ""}${drawerResize.isResizing ? " is-resizing" : ""}`}
      data-tone={actor.tone}
      role="dialog"
      aria-label={t("theWorld.drawer.aria", { name: actor.name })}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* 좌측 경계 드래그 리사이즈 핸들 (더블클릭으로 기본 너비 복원) */}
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
              <span className="the-world-drawer-name">{actor.name}</span>
              <span className={`the-world-rpg-status is-${statusKind}`}>
                <span className="the-world-rpg-status-dot" aria-hidden="true" />
                <span>{statusLabel}</span>
              </span>
            </div>
            {actor.modelLabel ? (
              <span className="the-world-drawer-model" title={actor.modelTitle ?? actor.modelLabel}>
                {actor.modelLabel}
              </span>
            ) : null}
          </div>
        </div>

        <div className="the-world-drawer-controls">
          {showQuickSwitch ? (
            <div
              className="the-world-drawer-switcher"
              role="group"
              aria-label={t("theWorld.drawer.switchStripAria")}
              data-testid="world-drawer-commodore-switcher"
            >
              <button
                type="button"
                className="the-world-drawer-switch-btn"
                data-testid="world-drawer-prev-commodore"
                aria-label={t("theWorld.drawer.prevCommodoreAria")}
                title={t("theWorld.drawer.prevCommodoreAria")}
                onClick={() => handleStepCommodore(-1)}
              >
                <span aria-hidden="true">‹</span>
              </button>
              <button
                type="button"
                className="the-world-drawer-switch-btn"
                data-testid="world-drawer-next-commodore"
                aria-label={t("theWorld.drawer.nextCommodoreAria")}
                title={t("theWorld.drawer.nextCommodoreAria")}
                onClick={() => handleStepCommodore(1)}
              >
                <span aria-hidden="true">›</span>
              </button>
            </div>
          ) : null}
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
      </header>

      {/* 사령관 빠른 전환 스트립 (드로어 닫지 않고 탭 유지 + 카메라 자동 글라이드) */}
      {showQuickSwitch ? (
        <nav
          className="the-world-drawer-switch-strip"
          aria-label={t("theWorld.drawer.switchStripAria")}
        >
          {commodoreActors.map((item) => {
            const isCurrent = item.id === actor.id;
            const itemStatus = item.state === "error"
              ? "error"
              : item.needsAttention
                ? "attention"
                : item.state === "running"
                  ? "working"
                  : "idle";
            return (
              <button
                key={item.id}
                type="button"
                className={`the-world-drawer-switch-pill${isCurrent ? " is-active" : ""}${itemStatus === "attention" ? " is-attention" : ""}`}
                data-tone={item.tone}
                aria-current={isCurrent ? "true" : undefined}
                aria-label={t("theWorld.drawer.switchToAria", { name: item.name })}
                onClick={() => {
                  if (isCurrent) return;
                  playDistrictHover();
                  if (onSwitchActor) onSwitchActor(item, mode);
                  else openActorPanel(item.id, mode, null);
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

      {/* 통합 세그먼트 탭 바 */}
      <div className="the-world-drawer-tabs" role="tablist" aria-label={t("theWorld.panel.tabsAria")}>
        {tabs.map((tab) => {
          const active = isCommodore
            ? (inspectedObjectiveId ? tab.id === "goals" : mode === tab.id)
            : mode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`the-world-drawer-tab${active ? " is-active" : ""}`}
              onClick={() => openActorPanel(actor.id, tab.id, isCommodore ? null : activeObjectiveId)}
            >
              <WorldIcon name={tab.icon} size={13} tone={active ? "inherit" : tab.tone} />
              <span>{t(tab.labelKey)}</span>
            </button>
          );
        })}
      </div>

      {/* 사령관 드로어 내 목표 상세 드릴다운 복귀 바 */}
      {isCommodore && inspectedObjectiveId ? (
        <div className="the-world-drawer-subbar">
          <button
            type="button"
            className="the-world-drawer-back-btn"
            onClick={() => setInspectedObjectiveId(null)}
          >
            <WorldIcon name="wheelBack" size={12} />
            <span>{t("theWorld.drawer.backToGoals")}</span>
          </button>
        </div>
      ) : null}

      {/* 드로어 본문: 대화 탭은 100% 실제 콘솔 채팅 임베드 */}
      <div className={`the-world-drawer-body${isChatMode ? " is-chat" : ""}`}>
        {isChatMode ? (
          deps.renderActorConversation({
            actor,
            onOpenObjective: handleOpenObjectiveFromChat,
            onClose: handleCloseDrawer,
          })
        ) : isCommodore && actor.commodoreId ? (
          inspectedObjectiveId ? (
            deps.renderObjectivePanel({
              commodoreId: actor.commodoreId,
              objectiveId: inspectedObjectiveId,
              tab: subObjectiveTab,
              onSwitchTab: setSubObjectiveTab,
              onOpenObjective: (nextId) => setInspectedObjectiveId(nextId),
            })
          ) : (
            deps.renderCommodorePanel({
              commodoreId: actor.commodoreId,
              tab: mode,
              onOpenObjective: (objectiveId) => {
                setSubObjectiveTab("live");
                setInspectedObjectiveId(objectiveId);
              },
              onRequestRoutine: () => openActorPanel(actor.id, "chat", null),
              ...(onOpenRoutineBoard ? { onOpenRoutineBoard } : {}),
              ...(onJumpToDistrict ? { onJumpToDistrict } : {}),
              ...(districts ? { districts } : {}),
            })
          )
        ) : actor.commodoreId && activeObjectiveId ? (
          deps.renderObjectivePanel({
            commodoreId: actor.commodoreId,
            objectiveId: activeObjectiveId,
            tab: effectiveObjectiveTab,
            onSwitchTab: (nextTab) => {
              setSubObjectiveTab(nextTab);
              openActorPanel(
                actor.id,
                nextTab === "crew" ? "info" : "goals",
                activeObjectiveId,
              );
            },
            onOpenObjective: (nextId) => setInspectedObjectiveId(nextId),
          })
        ) : (
          <div className="the-world-panel-empty">
            {actor.summaryLines.map((line, i) => (
              <p key={i}>• {line}</p>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
});
