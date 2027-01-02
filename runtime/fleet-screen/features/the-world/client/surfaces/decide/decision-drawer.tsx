import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { AdmiralAvatar } from "../../../../admiral/client/admiral-avatar.js";
import type { WorldActorSpec } from "../../../shared/world-types.js";
import type { TheWorldClientDeps } from "../../deps.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import { KitButton } from "../kit/world-kit.js";
import { useWorldDrawerResize } from "../world-drawer-resize.js";
import { indexCommodoreActors } from "../world-panel-data.js";
import { CommodoreFace, DecisionCard } from "./decision-card.js";
import { decisionName, type WorldDecision } from "./decisions.js";
import { useDecisionKeys } from "./use-decision-keys.js";

/** 카드 안에 물음이 없는 것만 제목을 붙인다. */
const LEAD_KEYS = {
  criteria: "theWorld.standup2.decide.criteria",
  review: "theWorld.standup2.decide.review",
  followup: "theWorld.standup2.decide.followup",
  taskforce: "theWorld.standup2.decide.taskforce",
} as const;

export interface WorldDecisionDrawerProps {
  readonly decisions: readonly WorldDecision[];
  /** 알림에서 열었을 때 먼저 볼 것. 없으면 맨 앞부터 본다. */
  readonly firstKey?: string | null;
  readonly actors: readonly WorldActorSpec[];
  readonly deps: Pick<TheWorldClientDeps, "renderApprovalCard" | "renderDecision">;
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenChat: (decision: WorldDecision) => void;
  readonly onFocusActor: (actorId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onClose: () => void;
}

/**
 * 「결정」 서랍. 승인, 질문, 검토를 한 번에 하나씩 본다. 답하거나 미루면 다음 것으로 넘어간다.
 * 뒤를 가리지 않으므로 바깥을 눌러도 닫히지 않는다. 닫는 길은 Esc와 닫기 버튼이다.
 */
export const WorldDecisionDrawer = memo(function WorldDecisionDrawer({
  decisions,
  firstKey = null,
  actors,
  deps,
  locale,
  onOpenChat,
  onFocusActor,
  onOpenObjective,
  onClose,
}: WorldDecisionDrawerProps) {
  const t = getWorldT(locale);
  const drawerRef = useRef<HTMLElement | null>(null);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const [chosenKey, setChosenKey] = useState(firstKey);
  const [laterKeys, setLaterKeys] = useState<ReadonlySet<string>>(() => new Set());
  const indexRef = useRef(0);
  const actorById = useMemo(() => indexCommodoreActors(actors), [actors]);

  // 고른 것이 사라지면 그 자리에 온 다음 것을 연다. 미룬 것은 나머지를 다 본 뒤에 다시 나온다.
  const chosen = decisions.findIndex(({ key }) => key === chosenKey);
  const open = decisions.filter(({ key }) => !laterKeys.has(key));
  const current = chosen >= 0
    ? decisions[chosen]!
    : decisions.slice(indexRef.current).find(({ key }) => !laterKeys.has(key)) ?? open[0] ?? decisions[0] ?? null;
  const currentKey = current?.key ?? null;
  useEffect(() => {
    indexRef.current = Math.max(0, decisions.findIndex(({ key }) => key === currentKey));
    setChosenKey(currentKey);
  }, [currentKey, decisions]);

  useWorldDrawerResize(drawerRef);
  useDecisionKeys(drawerRef, currentKey, { enabled: true });
  useEffect(() => { drawerRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    queueRef.current?.querySelector("[aria-current]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [currentKey]);

  usePopupDismiss({
    open: true,
    surfaceRef: drawerRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (_reason, event) => {
      const target = event?.target instanceof HTMLElement ? event.target : null;
      if (target && drawerRef.current?.contains(target) && /^(?:INPUT|TEXTAREA)$/.test(target.tagName)) {
        drawerRef.current.focus({ preventScroll: true });
        return;
      }
      onClose();
    },
  });

  const later = () => {
    if (!current) return;
    playDistrictHover();
    const next = new Set(laterKeys).add(current.key);
    const index = decisions.indexOf(current);
    const following = [...decisions.slice(index + 1), ...decisions.slice(0, index)].find(({ key }) => !next.has(key));
    if (!following) {
      onClose();
      return;
    }
    setLaterKeys(next);
    setChosenKey(following.key);
  };

  const nameOf = (decision: WorldDecision) =>
    decisionName(decision, (decision.commodoreId && actorById.get(decision.commodoreId)) || null, t("theWorld.standup2.decide.someone"));
  const actor = (current?.commodoreId && actorById.get(current.commodoreId)) || null;
  const focusId = current ? current.actorId ?? actor?.id ?? null : null;
  const name = current ? nameOf(current) : "";
  const lead = current && current.kind in LEAD_KEYS ? t(LEAD_KEYS[current.kind as keyof typeof LEAD_KEYS]) : null;

  return (
    <section
      ref={drawerRef}
      className="twk twk-win twk-in twk-decide"
      role="dialog"
      aria-label={t("theWorld.standup2.decide.title")}
      tabIndex={-1}
      data-testid="world-decision-drawer"
      data-decision-key={currentKey ?? undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <header className="twk-head">
        <h3 className="twk-sp">{t("theWorld.standup2.decide.title")}</h3>
        {decisions.length > 1 ? (
          <div ref={queueRef} className="twk-decide-queue" role="group" aria-label={t("theWorld.standup2.decide.queue", { count: decisions.length })}>
            {decisions.map((decision) => (
              <button
                key={decision.key}
                type="button"
                className={`twk-decide-turn${decision === current ? " is-on" : ""}${laterKeys.has(decision.key) ? " is-later" : ""}`}
                aria-current={decision === current ? "true" : undefined}
                title={nameOf(decision)}
                aria-label={t("theWorld.standup2.decide.of", { name: nameOf(decision) })}
                onClick={() => {
                  playDistrictHover();
                  setChosenKey(decision.key);
                }}
              >
                <CommodoreFace actor={(decision.commodoreId && actorById.get(decision.commodoreId)) || null} size={26} />
              </button>
            ))}
          </div>
        ) : null}
        <KitButton icon="close" label={t("theWorld.standup2.close")} onClick={onClose} />
      </header>

      {current ? (
        <>
          <div className="twk-scroll twk-decide-body">
            <div className="twk-fx twk-decide-who">
              <button
                type="button"
                className="twk-decide-go"
                disabled={!focusId}
                title={focusId ? t("theWorld.standup2.decide.go", { name }) : undefined}
                aria-label={t("theWorld.standup2.decide.go", { name })}
                onClick={() => {
                  if (!focusId) return;
                  playDistrictSelect();
                  onFocusActor(focusId);
                }}
              >
                <CommodoreFace actor={actor} size={40} />
              </button>
              <div className="twk-main">
                <span className="twk-name twk-one" data-tone={actor?.tone}>{name}</span>
                {current.about ? (
                  <button
                    type="button"
                    className="twk-sub twk-one twk-decide-about"
                    disabled={!current.objectiveId || !current.commodoreId}
                    title={t("theWorld.standup2.decide.goal")}
                    onClick={() => {
                      if (current.objectiveId && current.commodoreId) onOpenObjective(current.commodoreId, current.objectiveId);
                    }}
                  >
                    {current.about}
                  </button>
                ) : null}
              </div>
              {current.commodoreId || current.taskforceId ? (
                <KitButton icon="chat" size="sm" onClick={() => onOpenChat(current)}>{t("theWorld.standup2.chat")}</KitButton>
              ) : null}
            </div>
            {lead ? <h3 className="twk-decide-lead">{lead}</h3> : null}
            <DecisionCard itemKey={current.key}>
              {current.approval
                ? deps.renderApprovalCard?.({ approvalId: current.approval.id, onOpenBrowserTab: onClose })
                : current.admiral
                  ? deps.renderDecision?.("admiral", `${current.admiral.delegationId}:${current.admiral.askId}`)
                  : deps.renderDecision?.("person", current.key)}
            </DecisionCard>
          </div>
          <footer className="twk-decide-foot">
            <KitButton onClick={later}>{t("theWorld.standup2.later")}</KitButton>
          </footer>
        </>
      ) : (
        <div className="twk-decide-done">
          <AdmiralAvatar state="idle" size={72} decorative />
          <h3>{t("theWorld.standup2.decide.done")}</h3>
          <p className="twk-sub">{t("theWorld.standup2.decide.doneSub")}</p>
        </div>
      )}
    </section>
  );
});
