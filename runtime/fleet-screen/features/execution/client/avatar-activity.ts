import { useCallback, useMemo, useSyncExternalStore } from "react";

import type { Translate } from "@fleet-console/i18n";

import type { CoreMessageKey } from "../../../core/client/src/i18n/index.js";
import type { MongleActivity } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { ObjectiveRuntimeState } from "../shared/client-contract.js";

import { getServerConsoleState, machineOfObjective, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import { getSessionStep, subscribeSessionStep } from "./agent/store.js";
import type { SessionStep } from "./agent/types.js";

/**
 * Objective 이 작업 중일 때 지금 하는 일 — 몽글 아바타가 손·소품·큰 동작으로 연기하는 값이다. 사이드바·대화 머리·패널이 같은
 * 값을 읽는다. 원천은 둘이다: 공개 활동축(구성원 활동을 끌어올린 값)의 남은 작업(background)과, Chat 세션 스냅샷이 싣는
 * 지금 하는 일의 계열(`SessionInfo.step`). 터미널 세션은 계열을 싣지 않으므로 기본 리듬(null)이다.
 *
 * 플러그인 계약 `ObjectiveRuntimeState` 는 넓히지 않는다 — 계열은 실행 기능의 세션 상점에만 산다.
 */
export function objectiveRecordMongleActivity(runtime: ObjectiveRuntimeState | undefined, step: SessionStep | undefined): MongleActivity | null {
  if (!runtime || runtime.lifecycle !== "live") return null;
  if (runtime.activity === "background") return "background";
  if (runtime.activity !== "running") return null;
  return step ?? null;
}

/** 그 목표가 사는 머신에서 읽는다. */
function readMongleActivity(objectiveId: string): MongleActivity | null {
  const server = machineOfObjective(objectiveId);
  return objectiveRecordMongleActivity(getServerConsoleState(server).objectiveRecordRuntime[objectiveId], getSessionStep(objectiveId, server));
}

/**
 * 값 하나만 구독한다 — 스냅샷이 문자열이라 값이 그대로면 React 가 렌더를 건너뛴다. 계열은 그 Objective 의 것만 구독하므로
 * 다른 Objective 의 계열이 바뀌어도 이 아바타는 깨어나지 않는다.
 */
export function useObjectiveMongleActivity(objectiveId: string | null | undefined): MongleActivity | null {
  const server = objectiveId ? machineOfObjective(objectiveId) : null;
  const subscribe = useCallback((listener: () => void) => {
    if (!objectiveId) return () => undefined;
    const offConsole = subscribeServerConsoleState(server, listener);
    const offStep = subscribeSessionStep(objectiveId, listener);
    return () => {
      offConsole();
      offStep();
    };
  }, [objectiveId, server]);
  return useSyncExternalStore(subscribe, () => (objectiveId ? readMongleActivity(objectiveId) : null), () => null);
}

/**
 * 여러 Objective 의 계열을 한 번에 — 진행 줄(일하는 사람 여럿)과 사이드바 지휘관 행(지휘관과 구성원)이 읽는다. 자리마다 값이
 * 없으면 null 이다. 스냅샷은 이어 붙인 문자열이라 값이 그대로면 React 가 렌더를 건너뛴다.
 */
export function useObjectiveMongleActivities(objectiveIds: readonly (string | null | undefined)[]): readonly (MongleActivity | null)[] {
  const idsKey = objectiveIds.map((id) => id ?? "").join("\n");
  const serversKey = [...new Set(objectiveIds.flatMap((id) => (id ? [machineOfObjective(id)?.id ?? ""] : [])))].join("\n");
  const subscribe = useCallback((listener: () => void) => {
    const ids = idsKey.split("\n").filter(Boolean);
    const offs = [
      ...[...new Set(ids.map(machineOfObjective))].map((server) => subscribeServerConsoleState(server, listener)),
      ...ids.map((id) => subscribeSessionStep(id, listener)),
    ];
    return () => { for (const off of offs) off(); };
  }, [idsKey, serversKey]); // eslint-disable-line react-hooks/exhaustive-deps -- 목표가 사는 머신이 정해지면 다시 구독한다.
  const joined = useSyncExternalStore(
    subscribe,
    () => idsKey.split("\n").map((id) => (id ? readMongleActivity(id) ?? "" : "")).join("\n"),
    () => "",
  );
  return useMemo(() => {
    const parts = joined.split("\n");
    return objectiveIds.map((_, index) => (parts[index] || null) as MongleActivity | null);
  }, [joined, objectiveIds.length]); // eslint-disable-line react-hooks/exhaustive-deps -- 값은 joined 가 진다.
}

/**
 * 지금 하는 일을 사람의 말로 — 도구 이름·인자 원문 대신 계열 낱말 하나다. 모르는 계열(터미널 세션, 표에 없는 도구)은
 * 지금까지처럼 「작업하는 중」이다. 진행 줄과 사이드바 지휘관 행이 같은 낱말을 쓴다.
 */
export const CONVERSATION_ACTIVITY_PHRASE = {
  think: "conversation.activity.think",
  read: "conversation.activity.read",
  edit: "conversation.activity.edit",
  run: "conversation.activity.run",
  fetch: "conversation.activity.fetch",
  delegate: "conversation.activity.delegate",
  text: "conversation.activity.text",
  compact: "conversation.activity.compact",
  background: "conversation.activity.background",
} as const satisfies Record<MongleActivity, CoreMessageKey>;

export function conversationActivityPhrase(t: Translate<CoreMessageKey>, activity: MongleActivity | null | undefined): string {
  return t(activity ? CONVERSATION_ACTIVITY_PHRASE[activity] : "conversation.row.running");
}
