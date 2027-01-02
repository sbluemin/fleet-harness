import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { useRef, useState } from "react";

import type { WorldActorSpec } from "../../../shared/world-types.js";
import { playDistrictHover } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import type { WorldOperationFlag } from "../../world-store.js";
import { KitButton } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import { ActorFace } from "./actor-face.js";

export interface WorldAlongProps {
  readonly locale: ConsoleLocale | undefined;
  /** 함께 걷는 사령관. 감출 때는 빈 목록을 준다. */
  readonly companions: readonly WorldActorSpec[];
  readonly others: readonly { readonly actor: WorldActorSpec; readonly busy: boolean }[];
  readonly onEndAll: () => void;
  readonly onRemove: (actor: WorldActorSpec) => void;
  readonly onJoin: (actor: WorldActorSpec) => void;
  readonly onRecruitAll: () => void;
  readonly flag: WorldOperationFlag | null;
  readonly onJumpFlag: (flag: WorldOperationFlag) => void;
  readonly onChatFlag: (flag: WorldOperationFlag) => void;
  readonly onClearFlag: () => void;
  readonly shared: { readonly theaterId: string; readonly label: string; readonly villages: number } | null;
  readonly onJumpShared: () => void;
  readonly onClearShared: () => void;
}

/** 길잡이 위에 차곡차곡 쌓이는 줄: 함께 걷는 사람, 작전 깃발, 함께 쓰는 구역. */
export function WorldAlong(props: WorldAlongProps) {
  const { locale, companions, flag, shared } = props;
  const t = getWorldT(locale);
  return (
    <>
      {companions.length > 0 ? <Companions {...props} /> : null}
      {flag ? (
        <div className="twk-hud-goal" role="region" aria-label={t("theWorld.opFlag.hudAria", { label: flag.label })}>
          <button type="button" className="twk-hud-goal-main" aria-label={t("theWorld.opFlag.hudJumpAria", { label: flag.label })} onClick={() => props.onJumpFlag(flag)}>
            <WorldIcon name="flag" size={16} />
            <b className="twk-one">{flag.label}</b>
            <span className="twk-sub twk-one">{flag.directive || flag.commodoreName}</span>
          </button>
          <KitButton size="sm" icon="chat" label={t("theWorld.opFlag.hudChatAria", { name: flag.commodoreName })} onClick={() => props.onChatFlag(flag)} />
          <KitButton size="sm" icon="close" label={t("theWorld.opFlag.hudClearAria")} onClick={props.onClearFlag} />
        </div>
      ) : null}
      {shared ? (
        <div className="twk-hud-goal" role="region" aria-label={t("theWorld.sharedArcs.hudAria", { name: shared.label })} data-shared-arc-hud-theater-id={shared.theaterId}>
          <button type="button" className="twk-hud-goal-main" onClick={props.onJumpShared}>
            <WorldIcon name="crew" size={16} />
            <b className="twk-one">{shared.label}</b>
            <span className="twk-sub">{t("theWorld.hud2.sharedVillages", { count: shared.villages })}</span>
          </button>
          <KitButton size="sm" icon="close" label={t("theWorld.sharedArcs.hudClearAria")} onClick={props.onClearShared} />
        </div>
      ) : null}
    </>
  );
}

function Companions({ locale, companions, others, onEndAll, onRemove, onJoin, onRecruitAll }: WorldAlongProps) {
  const t = getWorldT(locale);
  const [open, setOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  usePopupDismiss({ open, surfaceRef: shellRef, outsidePolicy: "topmost", onDismiss: () => setOpen(false) });
  const idle = others.filter((entry) => !entry.busy);
  return (
    <div ref={shellRef} className="twk-hud-along" data-open={open || undefined}>
      <div className="twk-hud-goal">
        <button
          type="button"
          className="twk-hud-goal-main"
          aria-expanded={open}
          aria-label={t("theWorld.companion.rosterToggleAria")}
          onClick={() => { playDistrictHover(); setOpen(!open); }}
        >
          <span className="twk-hud-faces">{companions.slice(0, 3).map((actor) => <ActorFace key={actor.id} actor={actor} size={24} />)}</span>
          <b>{t("theWorld.hud2.walking")}</b>
          <span className="twk-sub">{t("theWorld.hud2.people", { count: companions.length })}</span>
        </button>
      </div>
      {open ? (
        <section className="twk-pop twk-in twk-hud-roster" role="dialog" aria-label={t("theWorld.companion.rosterAria")}>
          <div className="twk-scroll">
            {companions.map((actor) => (
              <div key={actor.id} className="twk-row">
                <ActorFace actor={actor} size={28} />
                <b className="twk-main twk-one">{actor.name}</b>
                <KitButton size="sm" aria-label={t("theWorld.companion.removeOneAria", { name: actor.name })} onClick={() => onRemove(actor)}>{t("theWorld.hud2.part")}</KitButton>
              </div>
            ))}
            {others.length > 0 ? <div className="twk-cap">{t("theWorld.hud2.callMore")}</div> : null}
            {others.map(({ actor, busy }) => (
              <div key={actor.id} className="twk-row">
                <ActorFace actor={actor} size={28} />
                <span className="twk-main twk-one">{actor.name}</span>
                {busy
                  ? <span className="twk-dim">{t("theWorld.companion.busyLabel")}</span>
                  : <KitButton size="sm" tone="soft" onClick={() => onJoin(actor)}>{t("theWorld.hud2.call")}</KitButton>}
              </div>
            ))}
          </div>
          <div className="twk-fx twk-hud-roster-foot">
            {idle.length > 0 ? <KitButton size="sm" tone="soft" icon="plus" onClick={onRecruitAll}>{t("theWorld.companion.recruitAll")}</KitButton> : null}
            <span className="twk-sp" />
            <KitButton size="sm" onClick={() => { setOpen(false); onEndAll(); }}>{t("theWorld.hud2.partAll")}</KitButton>
          </div>
        </section>
      ) : null}
    </div>
  );
}
