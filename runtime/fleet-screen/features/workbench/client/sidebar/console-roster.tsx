import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { MONGLE_ACTIVITIES, commodoreAvatarKey, fallbackMongleBase, objectiveRecordAvatarKey, type AvatarBook, type MongleActivity } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import type { ConsoleRosterActivity, ConsoleRosterBoard, ConsoleRosterCommander, ConsoleRosterLook, ConsoleRosterRow, ConsoleRosterSummary, ConsoleRosterTaskforce } from "@fleet-console/protocol/desktop/console-section";
import type { ObjectiveClusterRow } from "../../../objectives/shared/objective-clusters.js";
import type { ServerAttentionSnapshot } from "../../../../core/client/src/runtime/server-attention.js";
import { ServerScope } from "../../../../core/client/src/runtime/server-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { CommodoreMark } from "../../../commodore/client/commodore-header.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { TaskforceStack } from "../../../commodore/client/taskforce/taskforce-stack.js";
import { ComputerUseServerScope } from "../../../computer-use/client/computer-screen-share.js";
import type { ObjectiveActivityVisual, ObjectiveMarkVisual } from "../../../execution/client/objective-activity.js";
import { OBJECTIVE_HANDED_NOTE, OBJECTIVE_ROW_NOTES } from "../../../objectives/client/clusters.js";
import { isDueDateOverdue } from "../../../objectives/client/local-date.js";
import type { ConsoleState } from "../../../../core/client/src/integration/types.js";
import { AvatarBookScope } from "../../../commodore/client/avatars/avatar-events.js";
import { clusterWorkingMembers, mongleStateOfMark } from "../../../commodore/client/avatars/avatars.js";
import { MongleAvatar } from "../../../character/portrait/mongle-avatar.js";
import { commanderObjectiveId, layoutCluster } from "../../../objectives/client/objective-clusters.js";
import { rosterActivityVisual } from "./objective-records-side-bar-store.js";
import { ClusterAvatarComposite, type ClusterRowPresentation, type SideBarRowItem } from "./side-bar-cluster-row.js";
import { TheaterSectionHeader } from "../../../commodore/client/theaters/theater-section-header.js";

/**
 * 명부(`/api/v1/commodore/roster`)를 사이드바의 공용 줄이 받는 값으로 옮긴다. 줄을 그리는 컴포넌트는 여기 없다 —
 * 어느 머신이든 머리는 `TheaterSectionHeader`, 지휘관은 `SideBarClusterRow` 하나다. 날짜의 지남과 「새 답」처럼
 * 보는 쪽이 아는 사실만 여기서 더하고, 정렬·표시 대상·메모는 보내는 쪽과 화면이 같은 공유 판정을 쓴다.
 */

type Steps = ServerAttentionSnapshot["steps"];

export interface RosterEntry {
  readonly item: SideBarRowItem;
  readonly presentation: ClusterRowPresentation;
}

/** `boards` 를 보내지 않는 옛 머신의 줄. 모르는 값(검토·메모·기한·구성원)은 비워 둔다. */
export function legacyRosterRow(commander: ConsoleRosterCommander): ConsoleRosterRow {
  const mode = commander.voyage ? "voyage" as const : commander.executionMode;
  return {
    id: commander.id, title: commander.title, done: commander.done, total: commander.total, look: commander.look ?? null,
    activity: commander.run === "working" ? "running" : commander.run === "waiting" ? "awaiting" : "idle",
    ...(mode ? { executionMode: mode } : {}),
  };
}

function doing(activity: ConsoleRosterActivity, id: string, step: MongleActivity | undefined, steps: Steps): MongleActivity | null {
  if (activity === "background") return "background";
  if (activity !== "running") return null;
  if (!steps.has(id)) return step ?? null;
  const live = steps.get(id);
  return MONGLE_ACTIVITIES.find((known) => known === live) ?? null;
}

const toneOf = (look: ConsoleRosterLook | null) => look && isIdentityTone(look.tone) ? look.tone : null;
const baseOf = (look: ConsoleRosterLook | null, key: string) => look?.base ?? fallbackMongleBase(key);

export function rosterEntry(row: ConsoleRosterRow, { commodoreId, today, steps, unseen, legacy }: {
  readonly commodoreId: string;
  readonly today: string;
  readonly steps: Steps;
  readonly unseen: ReadonlySet<string>;
  /** `legacyRosterRow` 로 옮긴 줄. 조용하다는 말만으로는 진행인지 검토 대기인지 모른다. */
  readonly legacy: boolean;
}): RosterEntry {
  const members = row.members ?? [];
  const facts: ObjectiveClusterRow = {
    order: 0, fold: [],
    ...(row.glyph ? { glyph: row.glyph } : {}),
    ...(row.due ? { due: { date: row.due, overdue: isDueDateOverdue(row.due, false, today) } } : {}),
    ...(row.personTurnAt !== undefined ? { personTurnAt: row.personTurnAt, personNote: OBJECTIVE_HANDED_NOTE } : {}),
    ...(row.total > 0 ? { progress: { done: row.done, total: row.total } } : {}),
    ...(row.notes ? { notes: row.notes.map((kind) => OBJECTIVE_ROW_NOTES[kind]) } : {}),
  };
  const layout = layoutCluster({
    // 화면의 묶음 id 와 같다. 고른 머신의 상태로 넘어갈 때 줄이 다시 마운트되지 않는다.
    id: `objectives:${row.id}`, theaterId: "", commodoreId, title: row.title, executionMode: row.executionMode,
    ...(row.glyph === "fresh" ? { avatarObjectiveId: row.id } : { root: row.id }),
    members: members.map((member) => ({
      objectiveId: member.id, name: member.name, label: member.name, after: [],
      progress: member.activity === "awaiting" ? "awaiting" as const : "running" as const,
    })),
    row: facts,
  });
  const visual = rosterActivityVisual(row.activity);
  const mark: ObjectiveMarkVisual = visual === "idle" && unseen.has(row.id) ? "unseen" : visual;
  const own = doing(row.activity, row.id, row.step, steps);
  const activities = [own, ...members.map((member) => doing(member.activity, member.id, member.step, steps))];
  const commander = <MongleAvatar base={baseOf(row.look, objectiveRecordAvatarKey(row.id))} tone={toneOf(row.look)} role="commander"
    state={mongleStateOfMark(mark, { session: row.glyph !== "fresh", awaitingReview: row.glyph === "review", personTurn: row.personTurnAt !== undefined })}
    activity={own} size={members.length > 0 ? 26 : 30} label={row.title} decorative />;
  return {
    item: { layout, row: facts, anchor: null, fold: [] },
    presentation: {
      state: row.glyph ?? mark, unknown: legacy && row.activity === "idle",
      activity: activities.find((activity) => activity !== null && activity !== "background") ?? activities.find((activity) => activity !== null) ?? null,
      avatar: <ClusterAvatarComposite full={30} placement="sidebar" leadNode={commander} miniNodes={members.map((member) => (
        <span key={member.id} className="side-bar-cluster-avatars-mini">
          <MongleAvatar base={baseOf(member.look, objectiveRecordAvatarKey(member.id))} tone={toneOf(member.look)} role="member"
            state={mongleStateOfMark(rosterActivityVisual(member.activity))} activity={doing(member.activity, member.id, member.step, steps)} size={14} label="" decorative />
        </span>
      ))} />,
    },
  };
}

/** 줄 안쪽의 훅이 그 머신의 읽은 자리·도구 사용·얼굴을 읽게 한다. `store` 가 null 이면 화면의 서버 그대로다. */
export function RosterScope({ store, use, roster, children }: {
  readonly store: ServerStore | null;
  readonly use: unknown;
  readonly roster: ConsoleRosterSummary | null;
  readonly children: ReactNode;
}) {
  const book = useMemo((): AvatarBook | null => store ? Object.fromEntries((roster?.commodores ?? []).flatMap(({ id, look }) =>
    look ? [[commodoreAvatarKey(id), { base: look.base, tone: toneOf(look), origin: look.base }]] : [])) : null, [store, roster]);
  return <ServerScope server={store}><ComputerUseServerScope server={store} use={use}><AvatarBookScope.Provider value={book}>{children}</AvatarBookScope.Provider></ComputerUseServerScope></ServerScope>;
}

type HeaderFrame = Pick<ComponentProps<typeof TheaterSectionHeader>, "accessory" | "active" | "dragging" | "dropTarget" | "dragOffsetY" | "menuTarget" | "onContextMenu" | "onPointerDragStart" | "unavailable" | "editingAvatar" | "avatarEditRequest" | "onFinishAvatarEdit">;

/** 명부로 그리는 머리. 이름 변경은 그 머신을 고른 뒤에 한다. */
export function rosterHeader({ commodoreId, name, preview, look, board, run, taskforce, hat, outfit, language, frame, onOpen }: {
  readonly commodoreId: string;
  readonly name: string;
  readonly preview: string | undefined;
  readonly look: ConsoleRosterLook | null;
  readonly board: ConsoleRosterBoard | null;
  readonly run: "working" | "waiting" | "quiet" | undefined;
  readonly taskforce: ConsoleRosterTaskforce | null;
  readonly hat: ComponentProps<typeof MongleAvatar>["hat"];
  readonly outfit: ComponentProps<typeof MongleAvatar>["outfit"];
  readonly language: "en" | "ko";
  readonly frame: HeaderFrame;
  readonly onOpen: () => void;
}): ReactNode {
  const shared = {
    ...frame, selectedOverride: frame.active, editingAlias: false, clampAlias: (value: string) => value,
    onStartAliasEdit: () => undefined, onFinishAliasEdit: () => undefined, onOpenInbox: onOpen, onReselect: undefined,
  };
  const head = { label: name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0 };
  if (commodoreId.startsWith("taskforce:")) {
    return <TheaterSectionHeader {...shared} theater={{ ...head, id: commodoreId }} lastResponse={taskforce ? taskforce.preview || taskforce.topic : preview} showStatusLiveTick={false}
      {...(taskforce ? { taskforce } : {})}
      presentation={{ live: !!taskforce && taskforce.judging.length > 0 && !taskforce.chainPaused, mark: null, needsRetry: false, handoff: null }}
      avatarOverride={<span className="side-bar-theater-anchor is-avatar" aria-hidden="true"><TaskforceStack members={taskforce?.members ?? []} /></span>} />;
  }
  const t = getCommodoreT(language);
  const state = board?.face ?? (run === "waiting" ? "decision" : run === "working" ? "running" : "idle");
  const decisions = board?.decisions ?? 0;
  const waiting = decisions > 0 ? t("commodore.inbox.waiting", { n: decisions }) : null;
  const open = t("commodore.mark.open", { theater: name });
  const mark = <CommodoreMark total={decisions} warn={state === "error"} onOpen={onOpen}
    label={[open, waiting].filter(Boolean).join(", ")} title={[name, waiting, open].filter(Boolean).join("\n")}
    glyph={<MongleAvatar base={baseOf(look, commodoreAvatarKey(commodoreId))} tone={toneOf(look)} role="commodore" state={state}
      activity={state === "running" ? board?.step ?? null : null} hat={hat} outfit={outfit} size={18} label={name} decorative className="objectives-commodore-mark-glyph" figure />} />;
  return <TheaterSectionHeader {...shared} theater={{ ...head, id: commodoreId, commodore: { id: commodoreId } }} lastResponse={preview}
    showStatusLiveTick={board?.rows.some((row) => row.activity === "awaiting") ?? false}
    presentation={{ live: board ? board.face === "running" : run === "working", mark, needsRetry: board?.needsRetry === true, handoff: board?.handoff ? { reason: board.handoff, onOpen } : null }} />;
}

const signature = (face: string, decisions: number, rows: readonly (readonly unknown[])[]) => JSON.stringify([face, decisions, rows.map((row) => JSON.stringify(row)).sort()]);
const resting = (activity: ObjectiveActivityVisual) => activity === "ended" ? "idle" : activity;

/** 명부의 상태와 화면의 상태가 같은 말을 하는지 견주는 서명. 순서와 구성원의 얼굴은 넣지 않는다. */
export function rosterSignature(board: ConsoleRosterBoard): string {
  return signature(board.face, board.decisions, board.rows.map((row) => [row.id, row.title, row.glyph ?? null, resting(rosterActivityVisual(row.activity)), row.done, row.total, row.personTurnAt ?? null, row.due ?? null, row.notes ?? [], row.members?.length ?? 0]));
}

export function liveSignature(face: { readonly state: string; readonly decisions: number }, items: readonly SideBarRowItem[], state: Pick<ConsoleState, "objectiveRecords" | "nestedObjectiveRecords" | "objectiveRecordRuntime">): string {
  return signature(face.state, face.decisions, items.map(({ row, anchor, layout: { cluster } }) => [
    commanderObjectiveId(cluster), cluster.title.trim().slice(0, 120), row.glyph ?? null, resting(anchor?.status ?? "idle"), row.progress?.done ?? 0, row.progress?.total ?? 0,
    row.personTurnAt ?? null, row.due?.date ?? null, row.notes?.map((note) => note.kind) ?? [], clusterWorkingMembers(cluster, cluster.root, state).length,
  ]));
}

/** 새로 고른 머신의 상태가 명부와 같아지기를 기다리는 한도. 끝내 다르면 화면의 상태를 따른다. */
const HANDOVER_MS = 4_000;

/**
 * 고른 머신의 줄을 화면의 상태로 넘겨도 되는가. 고른 직후의 상태는 비었거나 지난 방문의 것이라, 명부와 같은 말을 할 때까지
 * 마지막 명부를 이어서 보인다. 견줄 명부가 없으면 바로 넘긴다.
 */
export function useRosterHandover(standing: boolean, live: string | null, roster: string | null): boolean {
  const [settled, setSettled] = useState(false);
  const ready = standing && (roster === null || live === roster);
  if (!standing && settled) setSettled(false);
  if (ready && !settled) setSettled(true);
  const waiting = standing && !settled && !ready;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => setSettled(true), HANDOVER_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  return standing && (settled || ready);
}
