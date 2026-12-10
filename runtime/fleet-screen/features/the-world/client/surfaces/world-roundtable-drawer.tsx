import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useRef } from "react";

import type { WorldTaskforceLiveSnapshot } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { useWorldStore } from "../world-store.js";
import { useWorldDrawerComposerFocus } from "./world-drawer-composer-focus.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";
import { WorldIcon } from "./world-icons.js";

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
  readonly deps: TheWorldClientDeps;
  readonly onSelectCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onOpenInConsole?: (() => void) | undefined;
  readonly onDeleteTaskforce?: (() => void) | undefined;
  readonly onClose: () => void;
}

/**
 * 더 월드 좌측(사이드바 오른쪽) 풀하이트 인월드 단체방(TaskForce) 드로어.
 *
 * 사령관·지휘관 드로어(`WorldPanelModal`)와 동일한 `.the-world-drawer` 글래스 셸 ·
 * 1행 헤더 · `useWorldDrawerResize` · `usePopupDismiss`(Esc LIFO) ·
 * `the-world-real-chat-host`(+ `ContextRailHost`)를 그대로 재사용해 콘솔 단체방 화면을 임베드한다.
 */
export const WorldRoundtableDrawer = memo(function WorldRoundtableDrawer({
  taskforceId,
  live,
  deps,
  onSelectCommodore,
  onOpenObjective,
  onOpenInConsole,
  onDeleteTaskforce,
  onClose,
}: WorldRoundtableDrawerProps) {
  const t = getWorldT(deps.commodore.language());
  const store = useWorldStore();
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

  const title = live?.name.trim() || t("theWorld.roundtable.label");
  const topic = live?.topic.trim() || "";
  const isRemoved = live?.removed === true;
  const isLoadError = !isRemoved && live?.error === true && !live.loaded;
  const isUnavailable = isRemoved || isLoadError;

  useWorldDrawerComposerFocus({
    drawerRef,
    enabled: !isUnavailable,
    focusKey: `${taskforceId}:${store.drawerFocusSeq}`,
  });
  const isJudging = (live?.judgingCommodoreIds.length ?? 0) > 0;
  const isPaused = live?.chainPaused === true;
  const statusKind = isLoadError
    ? "error"
    : isJudging
      ? "working"
      : isPaused
        ? "attention"
        : "idle";
  const statusLabel = isLoadError
    ? t("theWorld.state.error")
    : isJudging
      ? t("theWorld.state.running")
      : isPaused
        ? t("theWorld.state.decision")
        : t("theWorld.state.idle");

  return (
    <aside
      ref={drawerRef}
      style={drawerResize.drawerStyle}
      className={`the-world-drawer the-world-roundtable-drawer${!isUnavailable ? " is-chat-mode" : ""}${drawerResize.hasCustomWidth ? " has-custom-width" : ""}${drawerResize.isResizing ? " is-resizing" : ""}`}
      data-tone="indigo"
      role="dialog"
      aria-label={t("theWorld.roundtable.drawer.aria", { name: title })}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* 우측(월드 쪽) 경계 드래그 리사이즈 핸들 — 오른쪽으로 끌거나 → 키로 넓힘 (더블클릭으로 기본 너비 복원) */}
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

      {/* 사령관 서랍과 동일한 슬림 1행 헤더 */}
      <header className="the-world-drawer-head">
        <div className="the-world-drawer-identity">
          <div className="the-world-drawer-portrait" data-tone="indigo" aria-hidden="true">
            <WorldIcon name="crew" size={18} tone="indigo" />
          </div>
          <div className="the-world-drawer-identity-meta">
            <div className="the-world-drawer-title-row">
              <span className="the-world-drawer-name" title={title}>{title}</span>
              {!isRemoved ? (
                <span
                  className={`the-world-rpg-status is-${statusKind}`}
                  data-testid="world-roundtable-drawer-status"
                >
                  <span className="the-world-rpg-status-dot" aria-hidden="true" />
                  <span>{statusLabel}</span>
                </span>
              ) : null}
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

      {/* 본문: 콘솔 단체방 화면(대화 + 우측 카드 레일) · 오류/삭제 상태 */}
      <div className={`the-world-drawer-body${!isUnavailable ? " is-chat" : ""}`}>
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
        ) : (
          deps.renderTaskforceConversation?.({
            taskforceId,
            onOpenCommodore: onSelectCommodore,
            onOpenObjective,
          }) ?? null
        )}
      </div>
    </aside>
  );
});
