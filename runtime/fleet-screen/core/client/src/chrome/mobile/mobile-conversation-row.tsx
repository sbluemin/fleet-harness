import { mobileObjectiveMode } from "./mobile-objective-label.js";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";

import type { MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { ObjectiveClusterRowMark } from "../../../../../features/objectives/shared/objective-clusters.js";

import { ObjectiveAvatar, clusterFaceFacts, clusterWorkingMembers, mongleStateOfMark, type ClusterWorkingMember } from "../../../../../features/commodore/client/avatars/avatars.js";
import { useClusterIndex, type ClusterIndex } from "../../../../../features/objectives/client/objective-clusters.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../../../../features/execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../../../features/execution/client/objective-marks.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import type { ConsoleState, ObjectiveRecord } from "../../integration/types.js";
import { useMachine } from "../../runtime/machine-scope.js";
import type { FleetRow } from "../../integration/fleet-read.js";
import { useEachMachine, useFleetClusterIndexes, useFleetConsoleStates } from "./mobile-fleet.js";
import { MobileMarkedRow } from "./mobile-row-mark.js";

/**
 * 대화 목록의 한 행이 읽는 사실. 대화의 단위는 지휘관 묶음이다 — 최상위 Objective 하나가 행 하나이고, 묶음의 구성원은 행으로 서지 않고
 * 지휘관 아바타 옆 미니 아바타로만 선다. 아바타 얼굴·구성원 셈법은 데스크톱 대화 중심 화면 사이드바와 같은 원천(`features/commodore/client/avatars`)이다.
 */
export interface MobileConversation {
  readonly objectiveRecord: ObjectiveRecord;
  readonly executionMode?: ExecutionMode | undefined;
  /** 지휘관의 얼굴 — 사이드바와 같은 기준(`mongleStateOf`)을 지난다. 묶음 줄이 「완료」면 쉬거나 휴면일 때 완료 얼굴이다. */
  readonly face: MongleState;
  /** 지금 일하는 구성원(최대 3). 묶음이 아니면 비어 있다. */
  readonly minis: readonly ClusterWorkingMember[];
  /** 묶음의 구성원 수(자리표시 제외). 묶음이 아니면 0이다. */
  readonly memberCount: number;
  /** 목표(묶음)의 뿌리인가 — 검색 결과의 종류 라벨이 읽는다. */
  readonly isCluster: boolean;
  /** 대표 줄의 맡은 이 표식 — 구조 없는 목표도 `rowOf`에 선언된 표식을 읽는다. */
  readonly rowMark?: ObjectiveClusterRowMark;
}

/**
 * Objective 하나를 대화로 읽는 함수 — 목록 행·검색 결과·Objective 화면 머리·정보 화면이 같은 셈법을 쓴다. 구성원 Objective도 읽을 수 있고
 * (묶음의 뿌리가 아니라 미니 아바타 없이 자기 얼굴만 가진다), 상태가 바뀌면 새 함수가 선다.
 */
export function useMobileConversationOf(state: ConversationFacts): (objectiveRecord: ObjectiveRecord) => MobileConversation {
  const index = useClusterIndex();
  const machine = useMachine();
  const readIdleArrival = () => getIdleArrivalIds(machine);
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, readIdleArrival, readIdleArrival);
  const { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime } = state;
  return useMemo(
    () => (objectiveRecord: ObjectiveRecord) => conversationOf(objectiveRecord, { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime }, index, idleArrivalIds),
    [idleArrivalIds, index, nestedObjectiveRecords, objectiveRecordRuntime, objectiveRecords],
  );
}

type ConversationFacts = Pick<ConsoleState, "objectiveRecords" | "nestedObjectiveRecords" | "objectiveRecordRuntime">;

function conversationOf(objectiveRecord: ObjectiveRecord, state: ConversationFacts, index: ClusterIndex, idleArrivalIds: ReadonlySet<string>): MobileConversation {
  const mark = resolveObjectiveMarkVisual({ activity: resolveObjectiveActivity(objectiveRecord, state.objectiveRecordRuntime), objectiveId: objectiveRecord.id, idleArrivalIds });
  const layout = index.rootOf.get(objectiveRecord.id);
  const members = layout ? layout.cluster.members.filter((member) => !member.pending && member.objectiveId !== objectiveRecord.id) : [];
  return {
    objectiveRecord,
    executionMode: mobileObjectiveMode(index, objectiveRecord.id),
    // 완료 지휘관은 활동만 읽으면 「쉼/휴면」이다 — 묶음 줄의 「완료」를 임무 완료 사실로 넘겨 지휘관 목록·검색·대화 머리가 같은 낱말을 쓴다.
    face: mongleStateOfMark(mark, { ...clusterFaceFacts(index.clusters, objectiveRecord.id), ...(isFinishedConversation(index, objectiveRecord.id) ? { workDone: true } : {}) }),
    minis: layout ? clusterWorkingMembers(layout.cluster, objectiveRecord.id, state) : [],
    memberCount: members.length,
    isCluster: layout !== undefined,
    rowMark: index.rowOf.get(objectiveRecord.id)?.cluster.row?.mark,
  };
}

/**
 * 대화 얼굴에 완료 사실을 더할지 — 그 Objective이 뿌리인 묶음 줄이 「완료」이고 사람에게 넘긴 항목이 없을 때.
 * 남의 줄에 fold로 든 Objective은 거른다.
 */
export function isFinishedConversation(index: ClusterIndex, objectiveId: string): boolean {
  const layout = index.rowOf.get(objectiveId);
  const row = layout?.cluster.row;
  return layout?.cluster.root === objectiveId && row?.glyph === "done" && row.personTurnAt === undefined;
}

const NO_IDS: ReadonlySet<string> = new Set();

/** 함대의 모든 머신에 있는 최상위 Objective을 대화로 읽는다. */
export function useFleetConversations(): readonly FleetRow<MobileConversation>[] {
  const states = useFleetConsoleStates();
  const indexes = useFleetClusterIndexes();
  const arrivals = useEachMachine(subscribeIdleArrival, getIdleArrivalIds);
  return useMemo(() => states.flatMap(({ server, value }) => {
    const index = indexes.get(server);
    const idle = arrivals.find((entry) => entry.server === server)?.value ?? NO_IDS;
    return index ? value.objectiveRecords.map((record) => ({ server, item: conversationOf(record, value, index, idle) })) : [];
  }), [arrivals, indexes, states]);
}

/** 대화 행의 아바타 — 지휘관 얼굴 하나와, 일하는 구성원이 있으면 오른쪽 아래에 겹친 미니 아바타. */
export function ConversationAvatar({ conversation, size = 52 }: { readonly conversation: MobileConversation; readonly size?: number }) {
  const { objectiveRecord, face, minis } = conversation;
  const main = minis.length > 0 ? Math.round(size * 0.86) : size;
  return (
    // 미니 아바타 상자와 겹침 간격은 아바타 크기에 비례한다 — 목록 행(52)·머리 pill(36)·초상(72/54)·정보 화면(110)이 같은 모양이다.
    <span
      className="mobile-conv-avatar"
      data-has-minis={minis.length > 0 ? "true" : undefined}
      style={{ ["--conv-av-size" as string]: `${size}px`, ["--conv-mini" as string]: `${Math.round(size * 0.38)}px`, ["--conv-mini-overlap" as string]: `${Math.round(size * 0.13)}px`, ["--conv-mini-offset" as string]: `${Math.round(size * 0.07)}px` }}
    >
      <ObjectiveAvatar objectiveRecord={objectiveRecord} state={face} size={main} label="" decorative />
      {minis.length > 0 ? (
        <span className="mobile-conv-avatar-stack" aria-hidden="true">
          {minis.map((entry) => (
            <span className="mobile-conv-avatar-mini" key={entry.objectiveRecord.id}>
              <ObjectiveAvatar objectiveRecord={entry.objectiveRecord} role="member" state={mongleStateOfMark(entry.mark)} size={Math.round(size * 0.34)} label="" decorative />
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** 얼굴 상태를 말하는 낱말 — 대화 행 둘째 줄과 검색 결과 보조 줄이 같은 말을 쓴다. */
export function conversationStateWord(face: MongleState, t: ReturnType<typeof useT>): string {
  switch (face) {
    case "decision": return t("mobile.list.state.decision");
    case "awaiting": return t("mobile.search.state.awaiting");
    case "running": return t("mobile.search.state.running");
    case "unseen": return t("mobile.search.state.unseen");
    case "ended": return t("mobile.search.state.ended");
    case "fresh": return t("mobile.search.state.fresh");
    case "review": return t("mobile.search.state.review");
    case "done": return t("mobile.search.state.done");
    default: return t("mobile.search.state.idle");
  }
}

const timeFormats = new Map<string, Intl.DateTimeFormat>();
function timeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}:${JSON.stringify(options)}`;
  let format = timeFormats.get(key);
  if (!format) { format = new Intl.DateTimeFormat(locale, options); timeFormats.set(key, format); }
  return format;
}

/** 오늘이면 시각, 어제면 「어제」, 그 밖에는 월·일 — 행 오른쪽의 마지막 갱신 시각. */
export function useConversationTime(): (timestamp: number) => string {
  const locale = useConsoleLocale() === "ko" ? "ko-KR" : "en-US";
  const t = useT();
  // 한 목록은 같은 날짜를 기준으로 표시한다. 날짜나 언어가 바뀌면 그대로인 행도 다시 그린다.
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return useCallback((timestamp: number) => {
    const date = new Date(timestamp);
    if (timestamp >= startOfToday) return timeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(date);
    if (timestamp >= startOfToday - 86_400_000) return t("mobile.list.yesterday");
    return timeFormat(locale, { month: "short", day: "numeric" }).format(date);
  }, [locale, startOfToday, t]);
}

/** 대화 행 한 줄 — 아바타 · 제목 · (시각 또는 종류 라벨) · 둘째 줄. 둘째 줄은 호출부가 정한다. */
export function ConversationRow({ conversation, sub, trailing, onOpen }: {
  readonly conversation: MobileConversation;
  readonly sub: ReactNode;
  /** 오른쪽 위 칸 — 생략하면 마지막 갱신 시각. */
  readonly trailing?: ReactNode;
  readonly onOpen: () => void;
}) {
  const time = useConversationTime();
  return (
    <MobileMarkedRow mark={conversation.rowMark}>
      <button type="button" data-press="r1" className="mobile-conv-row" onClick={onOpen}>
        <span className="mobile-conv-row-av"><ConversationAvatar conversation={conversation} /></span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top">
            <span className="mobile-conv-row-title"><SwarmGlyph mode={conversation.executionMode} />{conversation.objectiveRecord.title}</span>
            <span className="mobile-conv-row-aside">{trailing ?? time(conversation.objectiveRecord.ts.updatedAt)}</span>
          </span>
          <span className="mobile-conv-row-sub">{sub}</span>
        </span>
      </button>
    </MobileMarkedRow>
  );
}
