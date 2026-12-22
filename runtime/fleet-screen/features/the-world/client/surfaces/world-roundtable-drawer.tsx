import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useRef, useState } from "react";

import type { WorldTaskforceLiveSnapshot } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { returnFromDrawerOrigin, useWorldStore } from "../world-store.js";
import { useWorldDrawerComposerFocus } from "./world-drawer-composer-focus.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";
import { WorldIcon } from "./world-icons.js";

function MoreGlyph() {
  return (
    <svg
      className="the-world-icon"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5.5" cy="12" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="18.5" cy="12" r="1.75" />
    </svg>
  );
}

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
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const drawerResize = useWorldDrawerResize(drawerRef);

  useEffect(() => {
    setMoreMenuOpen(false);
  }, [taskforceId]);

  usePopupDismiss({
    open: moreMenuOpen,
    surfaceRef: moreMenuRef,
    anchorRefs: [moreBtnRef],
    dismissOnOutsidePointer: true,
    outsidePolicy: "topmost",
    onDismiss: () => setMoreMenuOpen(false),
  });

  usePopupDismiss({
    open: true,
    surfaceRef: drawerRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "escape") {
        if (moreMenuOpen) {
          setMoreMenuOpen(false);
          return;
        }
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
    blocked: moreMenuOpen,
    focusKey: `${taskforceId}:${store.drawerFocusSeq}`,
  });
  const isPaused = live?.chainPaused === true;
  const isJudging = !isPaused && (live?.judgingCommodoreIds.length ?? 0) > 0;
  const statusKind = isLoadError
    ? "error"
    : isPaused
      ? "attention"
      : isJudging
        ? "working"
        : "idle";
  const statusKey = isLoadError
    ? "error"
    : isPaused
      ? "paused"
      : isJudging
        ? "judging"
        : "idle";
  const statusLabel = isLoadError
    ? t("theWorld.state.error")
    : isPaused
      ? t("theWorld.roundtable.pausedBadge")
      : isJudging
        ? t("theWorld.state.running")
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
              {!isRemoved && statusKind !== "idle" ? (
                <span
                  className={`the-world-rpg-status is-${statusKind}`}
                  data-testid="world-roundtable-drawer-status"
                  data-status={statusKey}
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
            <div className="the-world-roundtable-more-wrap">
              <button
                ref={moreBtnRef}
                type="button"
                className={`the-world-btn is-icon-only the-world-roundtable-more-btn${moreMenuOpen ? " is-active" : ""}`}
                data-testid="world-roundtable-more-btn"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                aria-label={t("theWorld.roundtable.drawer.moreAria", { name: title })}
                title={t("theWorld.roundtable.drawer.moreTitle")}
                onClick={() => setMoreMenuOpen((prev) => !prev)}
              >
                <MoreGlyph />
              </button>
              {moreMenuOpen ? (
                <div
                  ref={moreMenuRef}
                  className="the-world-roundtable-more-menu"
                  role="menu"
                  data-testid="world-roundtable-more-menu"
                  aria-label={t("theWorld.roundtable.drawer.moreAria", { name: title })}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="the-world-roundtable-more-item is-danger"
                    data-testid="world-roundtable-delete-item"
                    aria-label={t("theWorld.roundtable.drawer.deleteAria", { name: title })}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onDeleteTaskforce();
                    }}
                  >
                    <TrashGlyph />
                    <span>{t("theWorld.roundtable.drawer.deleteTitle")}</span>
                  </button>
                </div>
              ) : null}
            </div>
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

      {/* 출발지(제독 지휘실 등) 복귀 바 — 사령관·목표 서랍과 동일한 막대·자리·문구 규칙 */}
      {(() => {
        const returnOrigin = store.drawerReturnStack.at(-1) ?? null;
        if (!returnOrigin) return null;
        return (
          <div className="the-world-drawer-subbar" data-testid="world-roundtable-return-subbar">
            <button
              type="button"
              className={`the-world-drawer-back-btn${returnOrigin.kind === "admiral" ? " is-admiral-return" : ""}`}
              data-testid={
                returnOrigin.kind === "admiral"
                  ? "world-drawer-back-to-admiral"
                  : returnOrigin.kind === "warRoom"
                    ? "world-drawer-back-to-war-room"
                    : returnOrigin.kind === "mailbox"
                      ? "world-drawer-back-to-mailbox"
                      : "world-drawer-back-to-roundtable"
              }
              onClick={() => {
                playDistrictHover();
                returnFromDrawerOrigin();
              }}
            >
              <WorldIcon name="wheelBack" size={12} />
              <span>
                {returnOrigin.kind === "admiral"
                  ? t("theWorld.admiral.backToCommandRoom")
                  : returnOrigin.kind === "warRoom"
                    ? t("theWorld.drawer.backToWarRoom")
                    : returnOrigin.kind === "mailbox"
                      ? t("theWorld.drawer.backToMailbox")
                      : t("theWorld.drawer.backToRoundtable")}
              </span>
            </button>
          </div>
        );
      })()}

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
