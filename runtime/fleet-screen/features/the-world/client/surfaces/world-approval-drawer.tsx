import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useRef } from "react";

import type { WorldQuestApprovalSummary } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { getWorldT } from "../i18n/index.js";
import { useApprovalClock, WorldApprovalItem } from "./world-approval-card.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";
import { WorldIcon } from "./world-icons.js";
import "./world-approval.css";

export interface WorldApprovalDrawerProps {
  readonly approvals: readonly WorldQuestApprovalSummary[];
  readonly deps: TheWorldClientDeps;
  readonly onFocusActor?: ((actorId: string) => void) | undefined;
  readonly onClose: () => void;
}

/**
 * 더 월드 좌측(사이드바 오른쪽) 풀하이트 인월드 「권한 승인」 드로어.
 *
 * `.the-world-drawer` · `useWorldDrawerResize` · `usePopupDismiss`(Esc LIFO) 구조를 재사용해
 * 모든 대기 승인(`computer.use` · `commodore.description`)을 상세 정보와 함께 나열하고
 * 2D 이탈 없이 월드 안에서 원클릭 허용·거부를 완결한다.
 */
export const WorldApprovalDrawer = memo(function WorldApprovalDrawer({
  approvals,
  deps,
  onFocusActor,
  onClose,
}: WorldApprovalDrawerProps) {
  const t = getWorldT(deps.commodore.language());
  const drawerRef = useRef<HTMLElement | null>(null);
  const drawerResize = useWorldDrawerResize(drawerRef);
  const hasExpiring = approvals.some((item) => item.expiresAt !== undefined);
  const now = useApprovalClock(hasExpiring);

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

  return (
    <aside
      ref={drawerRef}
      style={drawerResize.drawerStyle}
      className={`the-world-drawer the-world-approval-drawer${drawerResize.hasCustomWidth ? " has-custom-width" : ""}${drawerResize.isResizing ? " is-resizing" : ""}`}
      data-tone="amber"
      data-testid="world-approval-drawer"
      role="dialog"
      aria-label={t("theWorld.approval.drawerAria")}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* 우측(월드 쪽) 경계 드래그 리사이즈 핸들 — 오른쪽으로 끌거나 → 키로 넓힘 (더블클릭으로 기본 너비 복원) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("theWorld.approval.drawerResizeAria")}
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

      <header className="the-world-drawer-head">
        <div className="the-world-drawer-identity">
          <div className="the-world-drawer-portrait the-world-approval-drawer-portrait" data-tone="amber" aria-hidden="true">
            <WorldIcon name="bell" size={18} tone="amber" />
          </div>
          <div className="the-world-drawer-identity-meta">
            <div className="the-world-drawer-title-row">
              <span className="the-world-drawer-name">{t("theWorld.approval.drawerTitle")}</span>
            </div>
            <span className="the-world-approval-drawer-sub">
              {t("theWorld.approval.drawerSubtitle", { count: approvals.length })}
            </span>
          </div>
        </div>

        <div className="the-world-drawer-controls">
          <button
            type="button"
            className="the-world-btn is-icon-only the-world-approval-drawer-close"
            data-testid="world-approval-drawer-close"
            aria-label={t("theWorld.approval.drawerCloseAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={14} />
          </button>
        </div>
      </header>

      <div className="the-world-approval-drawer-body">
        {approvals.length === 0 ? (
          <div className="the-world-approval-drawer-empty" role="status">
            <WorldIcon name="trophy" size={22} tone="moss" />
            <span>{t("theWorld.approval.drawerEmpty")}</span>
          </div>
        ) : (
          approvals.map((approval) => (
            <article
              key={approval.id}
              className="the-world-approval-drawer-item"
              data-testid={`world-approval-drawer-item-${approval.id}`}
            >
              <WorldApprovalItem
                approval={approval}
                deps={deps}
                now={now}
                onFocusActor={onFocusActor}
                allowTestId={`world-approval-drawer-allow-${approval.id}`}
                denyTestId={`world-approval-drawer-deny-${approval.id}`}
                focusTestId={`world-approval-drawer-focus-${approval.id}`}
              />
            </article>
          ))
        )}
      </div>
    </aside>
  );
});
