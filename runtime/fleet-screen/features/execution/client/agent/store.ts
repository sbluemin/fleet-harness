import { useCallback, useSyncExternalStore } from "react";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { getTransitionalServer, subscribeTransitionalServer } from "../../../../core/client/src/runtime/transitional/index.js";

import type { AgentClientState, AgentCliMetadata, SessionInfo, SessionStep } from "./types.js";

type Listener = () => void;

export const AGENT_STORE_RETAIN_KEY = "execution:agent";

interface AgentStoreBucket {
  state: AgentClientState;
  readonly steps: Map<string, SessionStep>;
}

function createInitialState(): AgentClientState {
  return {
    connection: "connecting",
    connectionError: null,
    agentClis: [],
    sessions: {},
    sessionOrder: [],
    activeTerminalSessionId: null,
    turnState: {},
  };
}

function createBucket(): AgentStoreBucket {
  return {
    state: createInitialState(),
    steps: new Map(),
  };
}

function disposeBucket(bucket: AgentStoreBucket): void {
  bucket.steps.clear();
  bucket.state = createInitialState();
}

const unboundBucket: AgentStoreBucket = createBucket();

function getBucket(targetStore?: ServerStore | null): AgentStoreBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<AgentStoreBucket>(AGENT_STORE_RETAIN_KEY, createBucket, disposeBucket);
}

const listeners = new Set<Listener>();
const stepListeners = new Map<string, Set<Listener>>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function emitAllSteps(): void {
  for (const set of [...stepListeners.values()]) {
    for (const listener of [...set]) listener();
  }
}

// 활성 서버가 바뀌면 비-React 구독자(group-timeline-store, avatar-activity 등)가
// 새 활성 서버의 버킷을 즉시 읽도록 알린다.
subscribeTransitionalServer(() => {
  emit();
  emitAllSteps();
});

export function useAgentState(): AgentClientState {
  const activeServer = useOptionalActiveServerStore();
  const getSnapshot = useCallback(
    () => getBucket(activeServer ?? undefined).state,
    [activeServer],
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
  const nextIds = new Set<string>();
  for (const incoming of sessions) {
    nextIds.add(incoming.sessionId);
    const session = splitSessionStep(bucket, incoming);
    byId[session.sessionId] = session;
  }
  for (const existingId of [...bucket.steps.keys()]) {
    if (!nextIds.has(existingId)) setBucketSessionStep(bucket, existingId, undefined);
  }
  setAgentState({
    sessions: byId,
    sessionOrder: [...sessions].sort((a, b) => b.createdAt - a.createdAt).map((session) => session.sessionId),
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
  setBucketSessionStep(bucket, sessionId, undefined);
  const { [sessionId]: _removed, ...sessions } = bucket.state.sessions;
  const { [sessionId]: _turnRemoved, ...turnState } = bucket.state.turnState;
  setAgentState({
    sessions,
    sessionOrder: bucket.state.sessionOrder.filter((id) => id !== sessionId),
    activeTerminalSessionId: bucket.state.activeTerminalSessionId === sessionId ? null : bucket.state.activeTerminalSessionId,
    turnState,
  }, targetStore);
}

export function selectSession(sessionId: string | null, targetStore?: ServerStore | null): void {
  setAgentState({ activeTerminalSessionId: sessionId }, targetStore);
}

// ── 지금 하는 일(step) — 세션 목록과 따로 산다. 몽글 아바타만 Objective 하나씩 구독한다. ──

function setBucketSessionStep(bucket: AgentStoreBucket, sessionId: string, step: SessionStep | undefined): void {
  if (bucket.steps.get(sessionId) === step) return;
  if (step) bucket.steps.set(sessionId, step);
  else bucket.steps.delete(sessionId);
  for (const listener of [...(stepListeners.get(sessionId) ?? [])]) listener();
}

/** 세션 정보에서 step 을 떼어 계열 상점에 싣고, 나머지를 돌려준다. */
function splitSessionStep(bucket: AgentStoreBucket, incoming: SessionInfo): SessionInfo {
  setBucketSessionStep(bucket, incoming.sessionId, incoming.step);
  if (incoming.step === undefined) return incoming;
  const { step: _step, ...session } = incoming;
  return session;
}

export function getSessionStep(sessionId: string, targetStore?: ServerStore | null): SessionStep | undefined {
  return getBucket(targetStore).steps.get(sessionId);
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
