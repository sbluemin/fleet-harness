import { useCallback, useSyncExternalStore } from "react";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

import type { AgentClientState, AgentCliMetadata, SessionInfo, SessionStep } from "./types.js";

type Listener = () => void;

export const AGENT_STORE_RETAIN_KEY = "execution:agent";

interface AgentStoreBucket {
  state: AgentClientState;
  readonly steps: Map<string, SessionStep>;
  readonly stepDetails: Map<string, string>;
}

function createInitialState(): AgentClientState {
  return {
    connection: "connecting",
    connectionError: null,
    agentClis: [],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    turnState: {},
  };
}

function createBucket(): AgentStoreBucket {
  return {
    state: createInitialState(),
    steps: new Map(),
    stepDetails: new Map(),
  };
}

function disposeBucket(bucket: AgentStoreBucket): void {
  bucket.steps.clear();
  bucket.stepDetails.clear();
  bucket.state = createInitialState();
}

const agentStoreBucket = createServerBucket<AgentStoreBucket>({
  key: AGENT_STORE_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function getBucket(targetStore?: ServerStore | null): AgentStoreBucket {
  return agentStoreBucket.current(targetStore);
}

const listeners = new Set<Listener>();
const stepListeners = new Map<string, Set<Listener>>();
const allStepListeners = new Set<Listener>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function emitAllSteps(): void {
  for (const set of [...stepListeners.values()]) {
    for (const listener of [...set]) listener();
  }
  for (const listener of [...allStepListeners]) listener();
}

// 활성 서버가 바뀌면 비-React 구독자(group-timeline-store, avatar-activity 등)가
// 새 활성 서버의 버킷을 즉시 읽도록 알린다.
agentStoreBucket.subscribeActive(() => {
  emit();
  emitAllSteps();
}, { immediate: false });

export function useAgentState(): AgentClientState {
  const bucket = agentStoreBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.state,
    [bucket],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function getAgentState(targetStore?: ServerStore | null): AgentClientState {
  return getBucket(targetStore).state;
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setAgentState(patch: Partial<AgentClientState>, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  bucket.state = { ...bucket.state, ...patch };
  emit();
}

export function hydrateAgentClis(agentClis: readonly AgentCliMetadata[], targetStore?: ServerStore | null): void {
  setAgentState({ agentClis }, targetStore);
}

export function hydrateSessions(sessions: readonly SessionInfo[], targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const byId: Record<string, SessionInfo> = {};
  const byTurnState: Record<string, SessionInfo["turnState"]> = {};
  const nextIds = new Set<string>();
  for (const incoming of sessions) {
    nextIds.add(incoming.sessionId);
    const session = splitSessionStep(bucket, incoming);
    byId[session.sessionId] = session;
    byTurnState[session.sessionId] = session.turnState;
  }
  for (const existingId of new Set([...bucket.steps.keys(), ...bucket.stepDetails.keys()])) {
    if (!nextIds.has(existingId)) setBucketSessionStep(bucket, existingId, undefined, undefined);
  }
  setAgentState({
    sessions: byId,
    sessionOrder: [...sessions].sort((a, b) => b.createdAt - a.createdAt).map((session) => session.sessionId),
    turnState: byTurnState,
  }, targetStore);
}

export function applySessionUpdate(incoming: SessionInfo, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const session = splitSessionStep(bucket, incoming);
  // 지금 하는 일(step)만 바뀐 프레임은 세션 목록을 갈아 끼우지 않는다 — 목록을 구독하는 모든 표면이 다시 그려지지 않게,
  // 계열은 Objective 별 구독(`useSessionStep`)으로만 흐른다. Chat 턴 동안 이 프레임이 대부분이다.
  const current = bucket.state.sessions[session.sessionId];
  if (current && sameSessionInfo(current, session)) return;
  const known = Boolean(current);
  setAgentState({
    sessions: { ...bucket.state.sessions, [session.sessionId]: session },
    sessionOrder: known ? bucket.state.sessionOrder : [session.sessionId, ...bucket.state.sessionOrder],
    turnState: { ...bucket.state.turnState, [session.sessionId]: session.turnState },
  }, targetStore);
}

export function removeSession(sessionId: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  setBucketSessionStep(bucket, sessionId, undefined, undefined);
  const { [sessionId]: _removed, ...sessions } = bucket.state.sessions;
  const { [sessionId]: _turnRemoved, ...turnState } = bucket.state.turnState;
  setAgentState({
    sessions,
    sessionOrder: bucket.state.sessionOrder.filter((id) => id !== sessionId),
    activeSessionId: bucket.state.activeSessionId === sessionId ? null : bucket.state.activeSessionId,
    turnState,
  }, targetStore);
}

export function selectSession(sessionId: string | null, targetStore?: ServerStore | null): void {
  setAgentState({ activeSessionId: sessionId }, targetStore);
}

// ── 지금 하는 일(step) — 세션 목록과 따로 산다. 몽글 아바타만 Objective 하나씩 구독한다. ──

function setBucketSessionStep(
  bucket: AgentStoreBucket,
  sessionId: string,
  step: SessionStep | undefined,
  detail: string | undefined,
): void {
  const prevStep = bucket.steps.get(sessionId);
  const prevDetail = bucket.stepDetails.get(sessionId);
  if (prevStep === step && prevDetail === detail) return;
  if (step) bucket.steps.set(sessionId, step);
  else bucket.steps.delete(sessionId);
  if (detail) bucket.stepDetails.set(sessionId, detail);
  else bucket.stepDetails.delete(sessionId);
  for (const listener of [...(stepListeners.get(sessionId) ?? [])]) listener();
  for (const listener of [...allStepListeners]) listener();
}

/** 세션 정보에서 step·stepDetail 을 떼어 계열 상점에 싣고, 나머지를 돌려준다. */
function splitSessionStep(bucket: AgentStoreBucket, incoming: SessionInfo): SessionInfo {
  setBucketSessionStep(bucket, incoming.sessionId, incoming.step, incoming.stepDetail);
  if (incoming.step === undefined && incoming.stepDetail === undefined) return incoming;
  const { step: _step, stepDetail: _stepDetail, ...session } = incoming;
  return session;
}

export function getSessionStep(sessionId: string, targetStore?: ServerStore | null): SessionStep | undefined {
  return getBucket(targetStore).steps.get(sessionId);
}

export function getSessionStepDetail(sessionId: string, targetStore?: ServerStore | null): string | undefined {
  return getBucket(targetStore).stepDetails.get(sessionId);
}

export function subscribeSessionStep(sessionId: string, listener: Listener): () => void {
  const set = stepListeners.get(sessionId) ?? new Set<Listener>();
  set.add(listener);
  stepListeners.set(sessionId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) stepListeners.delete(sessionId);
  };
}

export function subscribeAllSessionSteps(listener: Listener): () => void {
  allStepListeners.add(listener);
  return () => {
    allStepListeners.delete(listener);
  };
}

function sameSessionInfo(left: SessionInfo, right: SessionInfo): boolean {
  const leftKeys = Object.keys(left) as (keyof SessionInfo)[];
  if (leftKeys.length !== Object.keys(right).length) return false;
  for (const key of leftKeys) {
    const a = left[key];
    const b = right[key];
    if (a === b) continue;
    if (key === "workspace" && a && b && typeof a === "object" && typeof b === "object") {
      const wa = a as SessionInfo["workspace"] & object;
      const wb = b as SessionInfo["workspace"] & object;
      if (wa.folder === wb.folder && wa.outside === wb.outside && wa.branch === wb.branch) continue;
    }
    return false;
  }
  return true;
}
