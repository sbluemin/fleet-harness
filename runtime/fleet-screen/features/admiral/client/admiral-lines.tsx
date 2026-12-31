import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  admiralDelegationState,
  admiralObjectiveState,
  type AdmiralDelegation,
  type AdmiralLineState,
  type AdmiralReport,
  type AdmiralReportObjective,
  type AdmiralReportRow,
  type AdmiralStateView,
  type AdmiralTask,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { ChatGoalLine } from "../../execution/client/agent/chat/group/chat-goal-line.js";
import { ChatInlineHeaderItem } from "../../execution/client/agent/chat/group/chat-inline-header.js";
import { StreamedMarkdown } from "../../execution/client/agent/streamed-markdown.js";
import { useAvatarToneOf } from "../../commodore/client/avatars/avatar-accent.js";
import { KeyedAvatar } from "../../commodore/client/avatars/avatars.js";
import { TaskforceStack } from "../../commodore/client/taskforce/taskforce-stack.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { openTaskforce } from "../../commodore/client/taskforce/taskforce.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import { focusAdmiralAsk, openAdmiralRailOverview } from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

/** 이보다 많은 목표는 급한 것부터 `FOLDED_GOALS`개만 보이고 접는다. */
const MAX_OPEN_GOALS = 5;
const FOLDED_GOALS = 4;
const URGENCY: readonly AdmiralLineState[] = ["failed", "waiting", "stopped", "running", "queued", "done", "cancelled", "archived"];

export const byUrgency = (a: AdmiralLineState, b: AdmiralLineState): number => URGENCY.indexOf(a) - URGENCY.indexOf(b);

/** 채팅의 줄이 읽는 지금 상태. 원장에서 내려간 위임이나 지운 목표는 모르는 것으로 둔다. */
export interface AdmiralLineLookup {
  objective(id: string): AdmiralLineState | undefined;
  delegation(id: string): AdmiralLineState | undefined;
  delegationOf(id: string): AdmiralDelegation | undefined;
  /** 작전 번호나 거기 속한 위임 번호로 찾는다. */
  taskOf(id: string | undefined): AdmiralTask | undefined;
  operation(id: string): AdmiralLineState | undefined;
}

export function readAdmiralLines(state: Pick<AdmiralStateView, "commodores" | "delegations" | "tasks"> | null | undefined): AdmiralLineLookup {
  const objectives = new Map<string, AdmiralLineState>();
  const delegations = new Map((state?.delegations ?? []).map((item) => [item.id, item] as const));
  for (const item of delegations.values()) for (const row of item.objectives ?? []) objectives.set(row.objectiveId, admiralObjectiveState(row));
  for (const { objectives: rows } of state?.commodores ?? []) for (const row of rows) objectives.set(row.objectiveId, admiralObjectiveState(row));
  const tasks = new Map<string, AdmiralTask>();
  for (const task of state?.tasks ?? []) for (const id of [task.id, ...task.delegationIds]) tasks.set(id, task);

  const delegation = (id: string): AdmiralLineState | undefined => {
    const item = delegations.get(id);
    if (!item) return undefined;
    if (item.excludedAt !== undefined) return "cancelled";
    if (item.recoveredBy) return "done";
    return admiralDelegationState(item, (item.objectives ?? []).map((row) => objectives.get(row.objectiveId) ?? admiralObjectiveState(row)));
  };
  return {
    objective: (id) => objectives.get(id),
    delegation,
    delegationOf: (id) => delegations.get(id),
    taskOf: (id) => id === undefined ? undefined : tasks.get(id),
    operation(id) {
      const task = tasks.get(id);
      if (!task) return undefined;
      if (task.status === "completed") return "done";
      if (task.status === "cancelled" || task.status === "closed") return "cancelled";
      const states = task.delegationIds.flatMap((key) => {
        const item = delegations.get(key);
        return item && item.excludedAt === undefined && !item.recoveredBy ? [delegation(key)!] : [];
      });
      if (states.some((item) => item === "failed" || item === "waiting")) return "waiting";
      if (states.some((item) => item === "running" || item === "queued") || (task.upcoming?.length && !task.hold)) return "running";
      return states.includes("stopped") ? "stopped" : task.status === "attention" ? "waiting" : "running";
    },
  };
}

export function useAdmiralLines(state: AdmiralStateView | null | undefined): AdmiralLineLookup {
  const { commodores, delegations, tasks } = state ?? {};
  return useMemo(() => readAdmiralLines(commodores && delegations && tasks ? { commodores, delegations, tasks } : null), [commodores, delegations, tasks]);
}

export function admiralLineLabel(state: AdmiralLineState, language: AdmiralLanguage): string {
  return getAdmiralT(language)(`admiral.line.${state}`);
}

/** 지금과 달라져 글과 어긋날 때만 남기는 당시 상태. 진행 중이던 일이 끝난 것처럼 당연한 변화에는 붙이지 않는다. */
export function pastLineState(then: AdmiralLineState, now: AdmiralLineState): AdmiralLineState | undefined {
  if (then === now || then === "running" || then === "queued" || (then === "done" && now === "archived")) return undefined;
  return then;
}

function useOpenObjective() {
  const nav = useAdmiralNavigation();
  return (objectiveId: string, commodoreId?: string | undefined) => {
    if (nav?.openObjective) nav.openObjective(objectiveId, commodoreId ?? null);
    else openObjectiveDetail({ objectiveId, ...(commodoreId ? { commodoreId } : {}) });
  };
}

/** 목표 한 줄. `then`은 보고할 때의 상태다. */
export function AdmiralGoalLine({ goal, then, lines, language, index, receivedAt }: {
  readonly goal: Pick<AdmiralReportObjective, "objectiveId" | "commodoreId" | "title">;
  readonly then: AdmiralLineState;
  readonly lines: AdmiralLineLookup;
  readonly language: AdmiralLanguage;
  readonly index?: number | undefined;
  readonly receivedAt?: number | undefined;
}) {
  const open = useOpenObjective();
  const now = lines.objective(goal.objectiveId) ?? then;
  const past = pastLineState(then, now);
  return (
    <ChatGoalLine
      id={goal.objectiveId}
      title={goal.title}
      mark={now}
      stateLabel={admiralLineLabel(now, language)}
      pastLabel={past && admiralLineLabel(past, language)}
      index={index}
      receivedAt={receivedAt}
      onOpen={() => open(goal.objectiveId, goal.commodoreId)}
    />
  );
}

/** 작전 한 줄. 이름 앞에 작전의 그림 문자가 선다. */
export function AdmiralOperationLine({ title, emoji, state, stateLabel, language, receivedAt, onOpen, testId }: {
  readonly title: string;
  readonly emoji: string;
  readonly state: AdmiralLineState | undefined;
  readonly stateLabel?: string | undefined;
  readonly language: AdmiralLanguage;
  readonly receivedAt?: number | undefined;
  readonly onOpen?: (() => void) | undefined;
  readonly testId?: string | undefined;
}) {
  return (
    <ChatInlineHeaderItem
      className="admiral-operation-line"
      testId={testId}
      glyph={emoji}
      label={title}
      mark={state}
      stateLabel={state && (stateLabel ?? admiralLineLabel(state, language))}
      tone="amber"
      receivedAt={receivedAt}
      onClick={onOpen}
    />
  );
}

export function useOpenOperation() {
  const nav = useAdmiralNavigation();
  const panel = nav?.activityPanel;
  const open = nav?.openOperation;
  return useCallback((taskId: string) => {
    if (open) {
      open(taskId);
      return;
    }
    openAdmiralRailOverview(undefined, taskId);
    panel?.setOpen(true);
  }, [open, panel]);
}

function AdmiralTargetLine({ row, members, lines, language, receivedAt }: {
  readonly row: AdmiralReportRow;
  readonly members: readonly string[];
  readonly lines: AdmiralLineLookup;
  readonly language: AdmiralLanguage;
  readonly receivedAt: number | undefined;
}) {
  const nav = useAdmiralNavigation();
  const toneOf = useAvatarToneOf();
  // 목표가 있으면 상태는 목표 줄에만 둔다.
  const now = row.objectives.length ? undefined : lines.delegation(row.delegationId) ?? row.state;
  const past = now && pastLineState(row.state, now);
  const { taskforceId, commodoreId } = row;
  return (
    <ChatInlineHeaderItem
      className="admiral-target-line"
      glyph={taskforceId ? <TaskforceStack members={members} size={18} />
        : <KeyedAvatar avatarKey={commodoreAvatarKey(commodoreId)} role="commodore" state="idle" size={18} label="" decorative placement="transcript" />}
      label={row.alias}
      mark={now}
      stateLabel={now && admiralLineLabel(now, language)}
      pastLabel={past && admiralLineLabel(past, language)}
      tone={toneOf(taskforceId ? members[0] ? commodoreAvatarKey(members[0]) : `theater:taskforce:${taskforceId}` : commodoreAvatarKey(commodoreId))}
      receivedAt={receivedAt}
      onClick={() => {
        if (taskforceId) (nav?.openTaskforce ?? openTaskforce)(taskforceId);
        else (nav?.openCommodore ?? openCommodoreConversation)(commodoreId);
      }}
    />
  );
}

function ReportGoals({ row, lines, language, receivedAt }: {
  readonly row: AdmiralReportRow;
  readonly lines: AdmiralLineLookup;
  readonly language: AdmiralLanguage;
  readonly receivedAt: number | undefined;
}) {
  const t = getAdmiralT(language);
  const [open, setOpen] = useState(false);
  const folds = row.objectives.length > MAX_OPEN_GOALS;
  // 보고할 때의 급한 차례로 한 번만 세운다. 상태가 바뀔 때마다 줄이 옮겨 다니지 않게 한다.
  const goals = folds ? [...row.objectives].sort((a, b) => byUrgency(a.state, b.state)) : row.objectives;
  const draw = (goal: AdmiralReportObjective, index: number): ReactNode => (
    <div key={goal.objectiveId} className="admiral-goal">
      <AdmiralGoalLine goal={goal} then={goal.state} lines={lines} language={language} index={index + 1} receivedAt={receivedAt} />
      {goal.note ? <p className="admiral-line-note">{goal.note}</p> : null}
    </div>
  );
  if (!folds) return <>{goals.map(draw)}</>;
  return (
    <>
      {goals.slice(0, FOLDED_GOALS).map(draw)}
      <div className="admiral-goal-fold" data-open={open || undefined} inert={!open}>
        <div>{goals.slice(FOLDED_GOALS).map((goal) => draw(goal, 0))}</div>
      </div>
      <button type="button" className="admiral-goal-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? t("admiral.line.less") : t("admiral.line.more", { n: goals.length - FOLDED_GOALS })}
      </button>
    </>
  );
}

/** 보고 위에 서는 위임과 목표. `plain`이면 제독의 글 대신 각 위임의 본문까지 여기서 그린다. */
export function AdmiralReportLines({ report, lines, membersOf, language, receivedAt }: {
  readonly report: AdmiralReport;
  readonly lines: AdmiralLineLookup;
  readonly membersOf: (taskforceId: string) => readonly string[];
  readonly language: AdmiralLanguage;
  readonly receivedAt?: number | undefined;
}) {
  const t = getAdmiralT(language);
  return (
    <>
      {report.rows.map((row) => {
        const live = lines.delegationOf(row.delegationId);
        // 질문을 전한 보고에만 둔다. 그 뒤에 온 질문은 입력창 위의 카드가 알린다.
        const ask = row.state === "waiting" && live?.excludedAt === undefined ? live?.openAsks?.[0] : undefined;
        return (
          <div key={row.delegationId} className="admiral-lines" data-testid="admiral-report-lines">
            <AdmiralTargetLine row={row} members={row.taskforceId ? membersOf(row.taskforceId) : []} lines={lines} language={language} receivedAt={receivedAt} />
            <ReportGoals row={row} lines={lines} language={language} receivedAt={receivedAt} />
            {report.plain && row.body ? (
              <StreamedMarkdown text={row.body} streaming={false} className="agent-chat-answer-body markdown-body group-chat-md admiral-line-body" language={language} siteLinks />
            ) : null}
            {ask ? (
              <button type="button" className="admiral-report-decide" data-testid="admiral-report-decide-btn" onClick={() => focusAdmiralAsk(row.delegationId, ask.id)}>
                {t("admiral.line.decide")}
              </button>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/** 쓰는 중인 보고. 다 쓴 글에 남을 줄을 지금 원장으로 먼저 세워 글이 끝날 때 자리가 밀리지 않게 한다. */
export function liveAdmiralReport(delegationIds: readonly string[], lines: AdmiralLineLookup): AdmiralReport {
  return {
    rows: delegationIds.flatMap((id) => {
      const item = lines.delegationOf(id);
      if (!item) return [];
      return [{
        delegationId: id, taskId: item.taskId, commodoreId: item.commodoreId, alias: item.commodoreAlias,
        ...(item.taskforceId ? { taskforceId: item.taskforceId } : {}),
        state: lines.delegation(id)!,
        objectives: (item.objectives ?? []).map((row) => ({
          objectiveId: row.objectiveId, ...(row.commodoreId ? { commodoreId: row.commodoreId } : {}), title: row.title,
          state: lines.objective(row.objectiveId) ?? admiralObjectiveState(row),
        })),
      }];
    }),
  };
}
