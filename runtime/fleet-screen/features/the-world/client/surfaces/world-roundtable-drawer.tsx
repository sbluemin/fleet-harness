import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useMemo, useRef } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type {
  WorldActorSpec,
  WorldRoundtableDrawerTab,
  WorldTaskforceLiveSnapshot,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

interface RoundtableTabSpec {
  readonly id: WorldRoundtableDrawerTab;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly labelKey: TheWorldMessageKey;
}

const ROUNDTABLE_TABS: readonly RoundtableTabSpec[] = [
  { id: "discussion", icon: "chat", tone: "amber", labelKey: "theWorld.roundtable.drawer.tabDiscussion" },
  { id: "details", icon: "inspect", tone: "cerulean", labelKey: "theWorld.roundtable.drawer.tabDetails" },
  { id: "actions", icon: "questMap", tone: "moss", labelKey: "theWorld.roundtable.drawer.tabActions" },
];

function TrashGlyph() {
  return (
    <svg
      className="the-world-icon"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 7h15" />
      <path d="M9.5 4.2h5a1 1 0 0 1 1 1V7h-7V5.2a1 1 0 0 1 1-1Z" />
      <path d="M7 7l.9 12.1a1.6 1.6 0 0 0 1.6 1.5h5a1.6 1.6 0 0 0 1.6-1.5L17 7" />
      <path d="M10.2 11.2v5.4M13.8 11.2v5.4" />
    </svg>
  );
}

export interface WorldRoundtableDrawerProps {
  readonly taskforceId: string;
  readonly live: WorldTaskforceLiveSnapshot | null;
  readonly tab: WorldRoundtableDrawerTab;
  readonly actors: readonly WorldActorSpec[];
  readonly deps: TheWorldClientDeps;
  readonly onChangeTab: (tab: WorldRoundtableDrawerTab) => void;
  readonly onSelectCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onOpenInConsole?: (() => void) | undefined;
  readonly onDeleteTaskforce?: (() => void) | undefined;
  readonly onBundleCampaign?: (() => void) | undefined;
  readonly onClose: () => void;
}

/**
 * 더 월드 우측 인월드 「합동 작전 원탁 회의」 드로어.
 *
 * 사령관 작전 수첩과 동일한 `.the-world-drawer` 글래스 셸 · `useWorldDrawerResize` ·
 * `usePopupDismiss`(Esc LIFO)를 재사용하며, 실제 콘솔 `TaskforceBody` · `TaskforceDetails`를
 * 그대로 임베드해 실시간 논의·세부 정보·활동을 월드 안에서 완결한다.
 */
export const WorldRoundtableDrawer = memo(function WorldRoundtableDrawer({
  taskforceId,
  live,
  tab,
  actors,
  deps,
  onChangeTab,
  onSelectCommodore,
  onOpenObjective,
  onOpenInConsole,
  onDeleteTaskforce,
  onBundleCampaign,
  onClose,
}: WorldRoundtableDrawerProps) {
  const t = getWorldT(deps.commodore.language());
  const drawerRef = useRef<HTMLElement | null>(null);
  const drawerResize = useWorldDrawerResize(drawerRef);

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
      onClose();
    },
  });

  const commodoreById = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [actors]);

  const members = useMemo(() => {
    const ids = live?.memberCommodoreIds ?? [];
    return ids
      .map((cid) => commodoreById.get(cid))
      .filter((actor): actor is WorldActorSpec => actor !== undefined);
  }, [commodoreById, live?.memberCommodoreIds]);

  const judgingSet = useMemo(
    () => new Set(live?.judgingCommodoreIds ?? []),
    [live?.judgingCommodoreIds],
  );

  const title = live?.name.trim() || t("theWorld.roundtable.label");
  const topic = live?.topic.trim() || "";
  const isRemoved = live?.removed === true;
  const isLoadError = !isRemoved && live?.error === true && !live.loaded;
  const isUnavailable = isRemoved || isLoadError;
  const isDiscussionMode = tab === "discussion" && !isUnavailable;

  return (
    <aside
      ref={drawerRef}
      style={drawerResize.drawerStyle}
      className={`the-world-drawer the-world-roundtable-drawer${isDiscussionMode ? " is-chat-mode" : ""}${drawerResize.hasCustomWidth ? " has-custom-width" : ""}${drawerResize.isResizing ? " is-resizing" : ""}`}
      data-tone="indigo"
      role="dialog"
      aria-label={t("theWorld.roundtable.drawer.aria", { name: title })}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* 좌측 경계 드래그 리사이즈 핸들 (더블클릭으로 기본 너비 복원) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("theWorld.roundtable.drawer.resizeAria")}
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

      {/* 헤더: 태스크포스 이름 · 주제 · 보조 액션 · 회의 마무리 */}
      <header className="the-world-drawer-head">
        <div className="the-world-drawer-identity">
          <div className="the-world-drawer-portrait" data-tone="indigo" aria-hidden="true">
            <WorldIcon name="crew" size={18} tone="indigo" />
          </div>
          <div className="the-world-drawer-identity-meta">
            <div className="the-world-drawer-title-row">
              <span className="the-world-drawer-name" title={title}>{title}</span>
            </div>
            {topic ? (
              <span className="the-world-roundtable-drawer-topic" title={topic}>
                {topic}
              </span>
            ) : null}
          </div>
        </div>

        <div className="the-world-drawer-controls">
          {onOpenInConsole && !isRemoved ? (
            <button
              type="button"
              className="the-world-btn is-icon-only"
              aria-label={t("theWorld.roundtable.drawer.openInConsoleAria", { name: title })}
              title={t("theWorld.drawer.openInConsole")}
              onClick={() => {
                playDistrictSelect();
                onOpenInConsole();
              }}
            >
              <WorldIcon name="portalExit" size={14} tone="cerulean" />
            </button>
          ) : null}
          {onDeleteTaskforce && !isRemoved ? (
            <button
              type="button"
              className="the-world-btn is-icon-only the-world-roundtable-delete-btn"
              aria-label={t("theWorld.roundtable.drawer.deleteAria", { name: title })}
              title={t("theWorld.roundtable.drawer.deleteTitle")}
              onClick={onDeleteTaskforce}
            >
              <TrashGlyph />
            </button>
          ) : null}
          <button
            type="button"
            className="the-world-btn is-icon-only"
            aria-label={t("theWorld.panel.closeAria")}
            title={t("theWorld.panel.closeAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={14} />
          </button>
        </div>
      </header>

      {/* 참여 사령관 아바타 칩 스트립 (클릭 시 사령관 포커스/개별 드로어 전환, 조율 중 펄스) */}
      {members.length > 0 && !isRemoved ? (
        <nav
          className="the-world-roundtable-member-strip"
          aria-label={t("theWorld.roundtable.drawer.membersAria")}
        >
          {members.map((member) => {
            const commodoreId = member.commodoreId!;
            const isJudging = judgingSet.has(commodoreId);
            return (
              <button
                key={member.id}
                type="button"
                className={`the-world-roundtable-member-chip${isJudging ? " is-judging" : ""}`}
                data-tone={member.tone}
                aria-label={t("theWorld.roundtable.drawer.selectMemberAria", { name: member.name })}
                onClick={() => {
                  playDistrictHover();
                  onSelectCommodore(commodoreId);
                }}
              >
                <MongleAvatar
                  base={member.baseId}
                  tone={member.tone}
                  role={member.role}
                  state={isJudging ? "running" : member.state}
                  activity={member.activity}
                  size={16}
                  label={member.name}
                  decorative
                />
                <span className="the-world-roundtable-member-name">{member.name}</span>
                {isJudging ? (
                  <span className="the-world-roundtable-judging-dot" aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </nav>
      ) : null}

      {/* 탭 3개: 논의 / 세부 정보 / 활동 */}
      {!isUnavailable ? (
        <div
          className="the-world-drawer-tabs"
          role="tablist"
          aria-label={t("theWorld.roundtable.drawer.tabsAria")}
        >
          {ROUNDTABLE_TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`the-world-drawer-tab${active ? " is-active" : ""}`}
                onClick={() => onChangeTab(item.id)}
              >
                <WorldIcon name={item.icon} size={13} tone={active ? "inherit" : item.tone} />
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* 본문: 논의(TaskforceBody) · 세부 정보/활동(TaskforceDetails) · 오류/삭제 상태 */}
      <div className={`the-world-drawer-body${isDiscussionMode ? " is-chat" : ""}`}>
        {isRemoved ? (
          <div className="the-world-roundtable-state" role="status">
            <p className="the-world-roundtable-state-text">
              {t("theWorld.roundtable.drawer.removedTitle")}
            </p>
            <button
              type="button"
              className="the-world-btn the-world-roundtable-wrapup-btn"
              onClick={onClose}
            >
              <span>{t("theWorld.roundtable.drawer.wrapUp")}</span>
            </button>
          </div>
        ) : isLoadError ? (
          <div className="the-world-roundtable-state" role="alert">
            <p className="the-world-roundtable-state-text">
              {t("theWorld.roundtable.drawer.errorTitle")}
            </p>
            <button
              type="button"
              className="the-world-btn the-world-roundtable-wrapup-btn"
              onClick={onClose}
            >
              <span>{t("theWorld.roundtable.drawer.wrapUp")}</span>
            </button>
          </div>
        ) : tab === "discussion" ? (
          deps.renderTaskforceConversation?.({
            taskforceId,
            onOpenObjective,
          }) ?? null
        ) : tab === "details" ? (
          deps.renderTaskforceDetails?.({
            taskforceId,
            tab: "overview",
            onOpenCommodore: onSelectCommodore,
            onOpenObjective,
          }) ?? null
        ) : (
          deps.renderTaskforceDetails?.({
            taskforceId,
            tab: "actions",
            onOpenCommodore: onSelectCommodore,
            onOpenObjective,
          }) ?? null
        )}
      </div>

      {!isUnavailable && members.length > 0 && onBundleCampaign ? (
        <footer className="the-world-roundtable-campaign-foot">
          <button
            type="button"
            className="the-world-btn is-active the-world-roundtable-campaign-btn"
            data-testid="world-roundtable-bundle-campaign"
            onMouseEnter={() => playDistrictHover()}
            onClick={() => {
              playDistrictSelect();
              onBundleCampaign();
            }}
          >
            <WorldIcon name="questMap" size={13} tone="amber" />
            <span>{t("theWorld.campaign.bundleAction")}</span>
          </button>
        </footer>
      ) : null}
    </aside>
  );
});
