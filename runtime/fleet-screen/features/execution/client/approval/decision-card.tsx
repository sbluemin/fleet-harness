import { DirectReviewAction } from "../../../objectives/client/decision-packet.js";
import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";

import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import type { CoreMessageKey } from "../../../../core/client/src/i18n/messages/index.js";
import { MachineChip } from "../../../../core/client/src/chrome/components/machine-chip.js";
import { MachineScope } from "../../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { openObjectiveFromCluster, renderHandedFollowup, renderInboxDetail, useObjectiveTheater } from "../../../commodore/client/board.js";
import { CommodoreAskCard } from "../../../commodore/client/commodore-ask.js";
import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";
import { useCommodoreMongleState } from "../../../commodore/client/commodore-header.js";
import { commodoreSectionLabel, readCommodoreList, subscribeCommodoreList } from "../../../commodore/client/commodore-list.js";
import { askObjectiveTitle, useCommodoreView } from "../../../commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { TaskforcePause } from "../../../commodore/client/taskforce/chain-limit.js";
import { taskforceT } from "../../../commodore/client/taskforce/i18n.js";
import { openTaskforce } from "../../../commodore/client/taskforce/nav.js";
import { loadTaskforce, resumeTaskforce, TASKFORCE_ALREADY_RESUMED, useTaskforce } from "../../../commodore/client/taskforce/state.js";
import { TaskforceStack } from "../../../commodore/client/taskforce/taskforce.js";

import { ignoreApprovalRepeat } from "./cards.js";
import type { PersonDecision, PersonDecisions } from "./decisions.js";
import { closeApprovalList, noteEndedDecision } from "./store.js";

type CommodoreDecision = Extract<PersonDecision, { readonly commodoreId: string }>;

/** 사이드바와 같은 이름 — 사령관은 별칭(없으면 첫 Theater), 단체방은 태스크포스 이름. */
export function useDeciderName(): (decision: PersonDecision) => string {
  const language = useConsoleLocale();
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => subscribeCommodoreList(refresh), []);
  return (decision) => {
    if (decision.kind === "taskforce") return decision.room.name;
    return commodoreLabel(decision.commodoreId, decision.server, language);
  };
}

function commodoreLabel(commodoreId: string, server: ServerStore, language: "en" | "ko"): string {
  const fallback = getCommodoreT(language)("commodore.name");
  const row = readCommodoreList(server).find((candidate) => candidate.commodoreId === commodoreId);
  return row ? commodoreSectionLabel(row, fallback) : fallback;
}

export function DeciderAvatar({ decision, size }: { readonly decision: PersonDecision; readonly size: number }) {
  if (decision.kind === "taskforce") return <TaskforceStack members={decision.room.members} size={size} />;
  return <DeciderCommodoreAvatar commodoreId={decision.commodoreId} size={size} />;
}

function DeciderCommodoreAvatar({ commodoreId, size }: { readonly commodoreId: string; readonly size: number }) {
  const state = useCommodoreMongleState(commodoreId);
  return <CommodoreAvatar commodoreId={commodoreId} state={state} size={size} label="" decorative />;
}

export function decisionWhat(decision: PersonDecision): CoreMessageKey {
  return `approval.decision.${decision.kind}`;
}

/**
 * 승인 목록의 결정 한 건. 접으면 한 줄, 펼치면 그 자리에서 처리한다. 처리하는 칸은 원래 화면(사령관 입력창, 태스크포스 방)의 부품 그대로라
 * 초안과 보내는 길이 하나다. 모두 그 일이 있는 머신의 것을 읽고 그 머신으로 보낸다. 머리(누가·무엇을)와 면만 이 목록의 것이다.
 */
export function ApprovalDecisionCard({ decision, ...fold }: { readonly decision: PersonDecision } & Fold) {
  const language = useConsoleLocale();
  const t = useT();
  const onEnded = (error?: unknown) => noteEndedDecision(decision.key, error instanceof Error && error.message === "ask_withdrawn");
  return (
    <MachineScope machine={decision.server}>
      {decision.kind === "taskforce" ? (
        <DecisionFrame {...fold} decision={decision} linkLabel={t("approval.open")} link={() => openTaskforce(decision.room.id)}>
          <PausedRoom id={decision.room.id} server={decision.server} language={language} onEnded={onEnded} />
        </DecisionFrame>
      ) : <CommodoreDecisionCard {...fold} decision={decision} language={language} onEnded={onEnded} />}
    </MachineScope>
  );
}

function CommodoreDecisionCard({ decision, language, onEnded, ...fold }: Fold & {
  readonly decision: CommodoreDecision;
  readonly language: "en" | "ko";
  readonly onEnded: (error?: unknown) => void;
}) {
  const { commodoreId } = decision;
  const ct = getCommodoreT(language);
  const board = useObjectiveTheater(commodoreId);
  const view = useCommodoreView(commodoreId);
  let objectiveId: string | null;
  let title: string | null;
  let reason: string;
  if (decision.kind === "ask") {
    ({ objectiveId, reason } = decision.ask);
    title = objectiveId ? askObjectiveTitle(board, view?.asks?.objectives, objectiveId) : null;
  } else {
    objectiveId = decision.objective.id;
    title = decision.objective.title;
    reason = decision.hold?.reason ?? "";
  }
  const executionMode = decision.kind === "ask"
    ? board.objectives.find(item => item.id === objectiveId)?.executionMode ?? (objectiveId ? view?.asks.objectives[objectiveId]?.executionMode : undefined)
    : decision.objective.executionMode;
  const openObjective = () => {
    if (objectiveId) openObjectiveFromCluster(board.objectives.find((item) => item.id === objectiveId)?.theaterId, objectiveId, decision.server);
  };
  // 질문은 사령관 옆에 목표를, 다음 줄에 첫 물음을 보여 준다.
  const question = decision.kind === "ask" ? decision.ask.questions[0]?.text : null;
  let body: ReactNode;
  if (decision.kind === "ask") body = <CommodoreAskCard ask={decision.ask} theaterId={commodoreId} t={ct} language={language} onEnded={onEnded} />;
  else if (decision.kind === "followup") body = renderHandedFollowup(decision.objective.id, { language, open: openObjective, onEnded });
  else if (decision.kind === "review" && !decision.hold) body = <DirectReviewAction objective={decision.objective} language={language} />;
  else body = renderInboxDetail(decision.objective.id, decision.kind, { language, onEnded });
  return (
    <DecisionFrame {...fold} decision={decision} askTitle={question ? title : null} subject={question || (title ? <><SwarmGlyph mode={executionMode} />{title}</> : null)} reason={reason} {...(title ? { linkLabel: ct("commodore.inbox.open"), link: openObjective } : {})}>
      {body}
    </DecisionFrame>
  );
}

interface Fold { readonly open: boolean; readonly onToggle: () => void }

function DecisionFrame({ decision, askTitle, subject, reason, linkLabel, link, open, onToggle, children }: Fold & {
  readonly decision: PersonDecision;
  readonly askTitle?: string | null;
  readonly subject?: ReactNode;
  readonly reason?: string;
  readonly linkLabel?: string;
  readonly link?: () => void;
  readonly children: ReactNode;
}) {
  const t = useT();
  const titleId = `approval-decision-${decision.key}`;
  const what = t(decisionWhat(decision));
  return (
    <article data-person-only="" className={`approval-card is-decision${open ? "" : " is-folded"}`} role="group" aria-labelledby={titleId} onKeyDown={ignoreApprovalRepeat}>
      <div className="approval-card-top">
        <button type="button" className="approval-fold" aria-expanded={open} onClick={onToggle}>
          <span className="approval-decider"><DeciderAvatar decision={decision} size={28} /></span>
          <span className="approval-card-head" id={titleId}>
            <span className="approval-card-title-line">
              <span className="approval-card-title" title={askTitle ?? undefined}>{useDeciderName()(decision)}{askTitle && <> · {askTitle}</>}</span>
              <MachineChip server={decision.server} />
            </span>
            <span className="approval-card-from">{decision.kind === "ask" && subject ? subject : <>{what}{subject && <> · {subject}</>}</>}</span>
          </span>
          {open ? null : <ChevronGlyph direction="down" />}
        </button>
        {open && link ? <button type="button" className="approval-open" onClick={() => { closeApprovalList(); link(); }}>{linkLabel}</button> : null}
      </div>
      {open && reason ? <p className="approval-lead">{reason}</p> : null}
      {open ? <div className="commodore-decision-inline" data-commodore-ask-id={decision.kind === "ask" ? decision.key : undefined}>{children}</div> : null}
    </article>
  );
}

/** 한도에서 멈춘 태스크포스 — 방 안의 멈춤 줄 그대로. 이어받을 사령관은 방 상태에만 있어 처음 보일 때 읽는다. */
function PausedRoom({ id, server, language, onEnded }: { readonly id: string; readonly server: ServerStore; readonly language: "en" | "ko"; readonly onEnded: () => void }) {
  const { state } = useTaskforce(id);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const loaded = state !== undefined && state !== null;
  useEffect(() => { if (!loaded) void loadTaskforce(id, false, server); }, [id, loaded, server]);
  if (!state) return null;
  const resume = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    void resumeTaskforce(state)
      .catch((error: unknown) => { if (error instanceof Error && error.message === TASKFORCE_ALREADY_RESUMED) onEnded(); else setFailed(true); })
      .finally(() => setBusy(false));
  };
  return (
    <>
      <TaskforcePause chain={state.chain} language={language} memberName={(memberId) => commodoreLabel(memberId, server, language)} busy={busy} onResume={resume} />
      {failed ? <p className="approval-error" role="alert">{taskforceT(language)("taskforce.failed")}</p> : null}
    </>
  );
}

interface Arrival { readonly count: number; readonly row: PersonDecision | null }

/** 처음 읽은 뒤 새로 온 결정만 센다. 끊겼다 돌아온 머신의 결정은 이미 본 것이다. */
export function useDecisionArrival({ items, loaded }: PersonDecisions): Arrival {
  const seen = useRef(new WeakMap<ServerStore, ReadonlySet<string>>());
  const [arrival, setArrival] = useState<Arrival>({ count: 0, row: null });
  useEffect(() => {
    let row: PersonDecision | undefined;
    for (const server of loaded) {
      const before = seen.current.get(server);
      const own = items.filter((item) => item.server === server);
      seen.current.set(server, new Set(own.map(({ key }) => key)));
      if (before) row ??= own.find(({ key }) => !before.has(key));
    }
    const fresh = row;
    if (fresh) setArrival(({ count }) => ({ count: count + 1, row: fresh }));
  }, [items, loaded]);
  return arrival;
}
