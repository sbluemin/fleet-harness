import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useMemo, useRef } from "react";

import type { WorldActorSpec, WorldTaskforceSummary } from "../../../shared/world-types.js";
import { getWorldT } from "../../i18n/index.js";
import { KitButton, KitStatus } from "../kit/world-kit.js";
import { useWorldDrawerResize } from "../world-drawer-resize.js";
import { stripInlineMarkdown } from "../world-inline-markdown.js";
import { indexCommodoreActors } from "../world-panel-data.js";
import { CommodoreFace } from "./decision-card.js";

export interface WorldRoundtableListProps {
  readonly taskforces: readonly WorldTaskforceSummary[];
  readonly actors: readonly WorldActorSpec[];
  readonly locale?: ConsoleLocale | undefined;
  readonly onOpenTaskforce: (taskforceId: string) => void;
  readonly onCreateTaskforce?: (() => void) | undefined;
  readonly onOpenWarRoom: () => void;
  readonly onClose: () => void;
}

/** 원탁의 회의 목록. 고르면 같은 자리에서 대화가 이어진다. 뒤를 흐리지 않아 원탁에 앉은 사령관이 보인다. */
export const WorldRoundtableList = memo(function WorldRoundtableList({
  taskforces,
  actors,
  locale,
  onOpenTaskforce,
  onCreateTaskforce,
  onOpenWarRoom,
  onClose,
}: WorldRoundtableListProps) {
  const t = getWorldT(locale);
  const drawerRef = useRef<HTMLElement | null>(null);
  const actorById = useMemo(() => indexCommodoreActors(actors), [actors]);

  useWorldDrawerResize(drawerRef);
  useEffect(() => { drawerRef.current?.focus({ preventScroll: true }); }, []);
  usePopupDismiss({ open: true, surfaceRef: drawerRef, outsidePolicy: "topmost", onDismiss: onClose });

  return (
    <section
      ref={drawerRef}
      className="twk twk-win twk-in twk-rounds"
      role="dialog"
      aria-label={t("theWorld.standup2.rounds.title")}
      tabIndex={-1}
      data-testid="world-roundtable-list"
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <header className="twk-head">
        <h3 className="twk-sp">{t("theWorld.standup2.rounds.title")}</h3>
        <KitButton icon="close" label={t("theWorld.standup2.close")} onClick={onClose} />
      </header>
      <div className="twk-scroll twk-rounds-body">
        {taskforces.map((taskforce) => {
          const members = taskforce.memberCommodoreIds.flatMap((id) => actorById.get(id) ?? []);
          return (
            <button
              key={taskforce.id}
              type="button"
              className="twk-row"
              aria-label={t("theWorld.roundtable.openItemAria", { name: taskforce.name })}
              onClick={() => onOpenTaskforce(taskforce.id)}
            >
              <span className="twk-rounds-faces" title={members.map((member) => member.name).join(", ")}>
                {members.slice(0, 4).map((member) => <CommodoreFace key={member.id} actor={member} size={28} />)}
                {members.length > 4 ? <b className="twk-sub">+{members.length - 4}</b> : null}
              </span>
              <span className="twk-main">
                <b className="twk-one" style={{ display: "block" }}>{taskforce.name}</b>
                {taskforce.previewText ? <span className="twk-sub twk-one" style={{ display: "block" }}>{stripInlineMarkdown(taskforce.previewText)}</span> : null}
              </span>
              {taskforce.chainPaused ? (
                <KitStatus kind="ask"><span data-testid="world-roundtable-paused-badge">{t("theWorld.standup2.rounds.paused")}</span></KitStatus>
              ) : taskforce.judgingCount > 0 ? (
                <KitStatus kind="work">{t("theWorld.standup2.rounds.talking")}</KitStatus>
              ) : null}
            </button>
          );
        })}
        {taskforces.length === 0 ? (
          <div className="twk-rounds-empty">
            <b>{t("theWorld.standup2.rounds.empty")}</b>
            <p className="twk-sub">{t("theWorld.standup2.rounds.emptySub")}</p>
          </div>
        ) : null}
      </div>
      <footer className="twk-foot">
        <KitButton onClick={onOpenWarRoom}>{t("theWorld.standup2.rounds.warRoom")}</KitButton>
        <span className="twk-sp" />
        {onCreateTaskforce ? <KitButton icon="plus" tone="pri" onClick={onCreateTaskforce}>{t("theWorld.standup2.rounds.create")}</KitButton> : null}
      </footer>
    </section>
  );
});
