import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useMemo, useRef } from "react";

import type { WorldActorSpec, WorldTaskforceSummary } from "../../shared/world-types.js";
import { getWorldT } from "../i18n/index.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldRoundtablePopoverProps {
  readonly open: boolean;
  readonly taskforces: readonly WorldTaskforceSummary[];
  readonly actors: readonly WorldActorSpec[];
  readonly taskforceEnabled: boolean;
  readonly activeTaskforceId?: string | null | undefined;
  readonly locale?: ConsoleLocale | undefined;
  readonly onOpenTaskforce: (taskforceId: string) => void;
  readonly onCreateTaskforce?: (() => void) | undefined;
  readonly onOpenTaskforceSettings?: (() => void) | undefined;
  readonly onOpenWarRoom: () => void;
  readonly onClose: () => void;
}

/**
 * 광장 서북쪽 「합동 작전 원탁 (Taskforce Roundtable)」 팝오버.
 *
 * 활성 태스크포스 목록(참여 사령관 아바타 · 실시간 조율 표시 · 최근 발언 미리보기)을
 * 한눈에 보고 원하는 태스크포스로 바로 들어가거나, 새 태스크포스 소집 / 함대 상황실로 이동한다.
 */
export const WorldRoundtablePopover = memo(function WorldRoundtablePopover({
  open,
  taskforces,
  actors,
  taskforceEnabled,
  activeTaskforceId,
  locale,
  onOpenTaskforce,
  onCreateTaskforce,
  onOpenTaskforceSettings,
  onOpenWarRoom,
  onClose,
}: WorldRoundtablePopoverProps) {
  const t = getWorldT(locale);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside" && event?.target !== backdropRef.current) return;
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

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      role="presentation"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
    >
      <section
        ref={panelRef}
        className="the-world-panel the-world-roundtable-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.roundtable.modalAria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <span className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="crew" size={18} tone="indigo" />
            </span>
            <div>
              <h2 className="the-world-dialogue-name">{t("theWorld.roundtable.label")}</h2>
              <p className="the-world-dialogue-role">
                {taskforces.length > 0
                  ? t("theWorld.roundtable.subtitleActive", { count: taskforces.length })
                  : t("theWorld.roundtable.subtitleEmpty")}
              </p>
            </div>
          </div>

          <button
            type="button"
            className="the-world-chat-icon-btn"
            aria-label={t("theWorld.roundtable.closeAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={15} />
          </button>
        </header>

        <div className="the-world-panel-body the-world-roundtable-body">
          {taskforces.length > 0 ? (
            <div className="the-world-roundtable-list">
              {taskforces.map((tf) => {
                const members = tf.memberCommodoreIds
                  .map((cid) => commodoreById.get(cid))
                  .filter((a): a is WorldActorSpec => a !== undefined);
                const isJudging = tf.judgingCount > 0;
                const isActive = activeTaskforceId === tf.id;
                return (
                  <button
                    key={tf.id}
                    type="button"
                    className={`the-world-roundtable-item${isJudging ? " is-judging" : ""}${isActive ? " is-active" : ""}`}
                    aria-current={isActive ? "true" : undefined}
                    aria-label={t("theWorld.roundtable.openItemAria", { name: tf.name })}
                    onClick={() => onOpenTaskforce(tf.id)}
                  >
                    <div className="the-world-roundtable-item-top">
                      <span className="the-world-roundtable-item-name">{tf.name}</span>
                      <div className="the-world-roundtable-item-badges">
                        {isActive ? (
                          <span className="the-world-roundtable-badge is-active">
                            {t("theWorld.roundtable.activeBadge")}
                          </span>
                        ) : null}
                        {isJudging ? (
                          <span className="the-world-roundtable-badge is-judging">
                            <span className="the-world-work-chip-dot" aria-hidden="true" />
                            <span>{t("theWorld.roundtable.judgingBadge", { count: tf.judgingCount })}</span>
                          </span>
                        ) : (
                          <span className="the-world-roundtable-badge">
                            {t("theWorld.roundtable.memberCount", { count: tf.memberCommodoreIds.length })}
                          </span>
                        )}
                      </div>
                    </div>

                    {members.length > 0 ? (
                      <div className="the-world-roundtable-members">
                        {members.slice(0, 5).map((member) => (
                          <span key={member.id} className="the-world-roundtable-member-pill">
                            <MongleAvatar
                              base={member.baseId}
                              tone={member.tone}
                              role={member.role}
                              state={member.state}
                              activity={member.activity}
                              size={18}
                              label={member.name}
                              decorative
                            />
                            <span>{member.name}</span>
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {tf.previewText ? (
                      <p className="the-world-roundtable-preview">{tf.previewText}</p>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="the-world-roundtable-empty">
              <div className="the-world-roundtable-empty-icon" aria-hidden="true">
                <WorldIcon name="crew" size={22} tone="indigo" />
              </div>
              <p className="the-world-roundtable-empty-title">{t("theWorld.roundtable.emptyTitle")}</p>
              <p className="the-world-roundtable-empty-desc">{t("theWorld.roundtable.emptyDesc")}</p>
              {!taskforceEnabled ? (
                <p className="the-world-roundtable-empty-hint">{t("theWorld.roundtable.experimentHint")}</p>
              ) : null}
            </div>
          )}

          <div className="the-world-roundtable-actions">
            {taskforceEnabled && onCreateTaskforce ? (
              <button
                type="button"
                className="the-world-primary-action"
                onClick={onCreateTaskforce}
              >
                <WorldIcon name="recruit" size={14} tone="inherit" />
                <span>{t("theWorld.roundtable.createBtn")}</span>
              </button>
            ) : !taskforceEnabled && onOpenTaskforceSettings ? (
              <button
                type="button"
                className="the-world-primary-action"
                onClick={onOpenTaskforceSettings}
              >
                <WorldIcon name="settings" size={14} tone="inherit" />
                <span>{t("theWorld.roundtable.openSettingsBtn")}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="the-world-secondary-action"
              onClick={onOpenWarRoom}
            >
              <WorldIcon name="warRoom" size={14} tone="amber" />
              <span>{t("theWorld.roundtable.openWarRoomBtn")}</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
});
