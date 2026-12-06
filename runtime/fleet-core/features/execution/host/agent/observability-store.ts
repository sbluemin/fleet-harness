import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type {
  AgentAttentionReason,
  AgentDurableObjective,
  AgentLabelSource,
  AgentModelActivity,
  AgentProviderTitleMarker,
  AgentSessionAttentionEvent,
  AgentSessionInfo,
  AgentSessionStatus,
  AgentSessionUpdatedEvent,
  AgentSessionWorkspace,
  AgentWorkStep,
  CapturedAgentSession,
} from "./types.js";

export interface ConsoleObservabilityStoreDeps {
  readonly canonicalizeTheaterPath?: (cwd: string) => string;
  readonly now?: () => number;
  readonly workspaceHash?: (canonicalCwd: string) => string;
}

interface AgentSessionState {
  readonly sessionId: string;
  readonly cwd: string;
  readonly canonicalCwd: string;
  readonly cwdLabel: string;
  label?: string;
  labelSource?: AgentLabelSource;
  providerTitle?: AgentProviderTitleMarker;
  autoNamePromptSeen?: boolean;
  cliId?: string;
  cliLabel?: string;
  readonly createdAt: number;
  readonly theaterId: string;
  status: AgentSessionStatus;
  modelActivity?: AgentModelActivity;
  attentionPending?: boolean;
  backgroundPending?: boolean;
  /** 활동축을 Chat 어댑터가 채우는 중이라는 표시. 활동 자체는 위 두 필드가 진다. */
  chatActive?: boolean;
  /** Chat 턴 안에서 지금 하는 일의 계열. 턴이 닫히거나 세션이 비활성화되면 지운다. */
  step?: AgentWorkStep;
  /** 실행 중 도구의 정규화·마스킹 1줄 요약. 턴이 닫히거나 도구가 끝나면 지운다. */
  stepDetail?: string;
  session?: CapturedAgentSession;
  /** 현재 작업 폴더·브랜치 투영. 추적기가 옵트인 동안만 채우고, 끄면 지운다. */
  workspace?: AgentSessionWorkspace;
  /**
   * 세션 세대. 세션을 세울 때마다 새 무작위 값이다 — 같은 Objective id 위에서 이전 실행과
   * 새 실행을 가른다. 휴면 투영에는 싣지 않는다.
   */
  sessionGeneration?: string;
}

interface AutoNameSessionResult {
  readonly session: AgentSessionInfo;
  readonly renamed: boolean;
}

type AgentSessionEventListener = (event: AgentSessionUpdatedEvent | AgentSessionAttentionEvent) => void;

export function createConsoleObservabilityStore(deps: ConsoleObservabilityStoreDeps = {}) {
  const now = deps.now ?? Date.now;
  const canonicalizeTheaterPath = deps.canonicalizeTheaterPath ?? defaultCanonicalizeTheaterPath;
  const workspaceHash = deps.workspaceHash ?? defaultWorkspaceHash;
  const sessionsById = new Map<string, AgentSessionState>();
  const allListeners = new Set<AgentSessionEventListener>();

  function subscribeAll(listener: AgentSessionEventListener): () => void {
    allListeners.add(listener);
    return () => {
      allListeners.delete(listener);
    };
  }

  function createPendingSession(input: { readonly sessionId: string; readonly cwd: string; readonly cliId?: string; readonly createdAt?: number }): AgentSessionInfo {
    if (!path.isAbsolute(input.cwd)) throw new Error("Agent session cwd must be absolute");
    const createdAt = input.createdAt ?? now();
    const canonicalCwd = canonicalizeTheaterPath(input.cwd);
    const theaterId = workspaceHash(canonicalCwd);
    const previous = sessionsById.get(input.sessionId);
    if (previous) clearBackgroundPending(previous);
    const state: AgentSessionState = {
      sessionId: input.sessionId,
      cwd: input.cwd,
      canonicalCwd,
      cwdLabel: path.basename(input.cwd) || input.cwd,
      cliId: input.cliId,
      createdAt,
      theaterId,
      status: "starting",
      sessionGeneration: crypto.randomUUID(),
    };
    sessionsById.set(state.sessionId, state);
    return toAgentSessionInfo(state);
  }

  function injectDormantObjective(objectiveRecord: AgentDurableObjective): AgentSessionInfo {
    const previous = sessionsById.get(objectiveRecord.sessionId);
    if (previous) clearBackgroundPending(previous);
    const state: AgentSessionState = {
      sessionId: objectiveRecord.sessionId,
      cwd: objectiveRecord.cwd,
      canonicalCwd: canonicalizeTheaterPath(objectiveRecord.cwd),
      cwdLabel: path.basename(objectiveRecord.cwd) || objectiveRecord.cwd,
      label: objectiveRecord.label,
      labelSource: objectiveRecord.labelSource,
      providerTitle: objectiveRecord.providerTitle,
      createdAt: objectiveRecord.createdAt,
      theaterId: objectiveRecord.theaterId,
      status: "dormant",
      session: objectiveRecord.session,
      // 다시 주입해도 마지막 기동의 세대는 남는다 — 세대는 기동만 바꾼다.
      ...(previous?.sessionGeneration ? { sessionGeneration: previous.sessionGeneration } : {}),
    };
    sessionsById.set(state.sessionId, state);
    return toAgentSessionInfo(state);
  }

  function listSessions(): readonly AgentSessionInfo[] {
    return Array.from(sessionsById.values()).map(toAgentSessionInfo).sort((a, b) => b.createdAt - a.createdAt);
  }

  function updateSessionProviderSession(sessionId: string, providerSession: CapturedAgentSession): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    if (!session) return null;
    session.session = providerSession;
    return toAgentSessionInfo(session);
  }

  function setSessionWorkspace(sessionId: string, workspace: AgentSessionWorkspace | null): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    if (!session) return null;
    if (workspace) session.workspace = workspace;
    else delete session.workspace;
    return toAgentSessionInfo(session);
  }

  /**
   * 이 세션의 채팅 활성 상태를 전환한다. 활성화하면 `registered`, 해제하면 `dormant`로 돌아가고
   * 이전 활동 표식(`modelActivity`·`attentionPending`·`step`·`backgroundPending`)을 비운다.
   */
  function setSessionChatActive(sessionId: string, active: boolean): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    if (!session) return null;
    if ((session.chatActive === true) === active) return null;
    if (active) {
      session.chatActive = true;
      session.status = "registered";
    } else {
      delete session.chatActive;
      session.status = "dormant";
    }
    delete session.modelActivity;
    delete session.attentionPending;
    delete session.step;
    delete session.stepDetail;
    clearBackgroundPending(session);
    return toAgentSessionInfo(session);
  }

  /** Chat 어댑터의 턴 경계 보고. */
  function setSessionChatWorking(sessionId: string, working: boolean): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    // 활성화하지 않은 세션에 턴 신호가 오면 배선 오류다 — 조용히 만들어 내지 않고 실패로 돌린다.
    if (!session || session.chatActive !== true) return null;
    const next: AgentModelActivity = working ? "working" : "not-working";
    // 턴이 끝나면 기다리던 것도 함께 끝난다 — 대기를 남겨 두면 유휴 세션이 영영 대기로 읽힌다.
    // 반대로 턴이 도는 동안의 working 보고는 대기를 지우지 않는다: 질문 카드가 뜬 순간
    // 배지가 "작업 중"으로 되돌아가지 않게 한다.
    const clearsAttention = !working && session.attentionPending === true;
    // 지금 하는 일은 턴 안의 사실이다 — 턴이 닫히면 함께 걷는다.
    if (!working) {
      delete session.step;
      delete session.stepDetail;
    }
    if (session.modelActivity === next && !clearsAttention) return toAgentSessionInfo(session);
    session.modelActivity = next;
    if (clearsAttention) delete session.attentionPending;
    return toAgentSessionInfo(session);
  }

  /**
   * Chat 턴 안에서 지금 하는 일의 계열. 바뀌지 않았으면 null 이라 방송하지 않는다. 활성화하지 않은 세션이나
   * 도는 턴이 없는 세션에는 서지 않는다 — 늦게 도착한 보고가 닫힌 턴에 계열을 되살리지 않게 한다.
   */
  function setSessionChatStep(sessionId: string, step: AgentWorkStep | null, detail?: string | null): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    if (!session || session.chatActive !== true) return null;
    const isWorking = session.modelActivity === "working";
    const next = isWorking ? step ?? undefined : undefined;
    const cleanDetail = isWorking && typeof detail === "string" && detail.trim().length > 0 ? detail.trim().slice(0, 80) : undefined;
    if (session.step === next && session.stepDetail === cleanDetail) return null;
    if (next) session.step = next;
    else delete session.step;
    if (cleanDetail) session.stepDetail = cleanDetail;
    else delete session.stepDetail;
    return toAgentSessionInfo(session);
  }

  /**
   * 채팅 표면의 백그라운드 대기 보고. `chatActive`가 채팅 보고의 소유권을 확인한다 — 채팅의 원장은
   * 세션 스트림 자체이고 세션이 사라지면 반드시 걷히므로 여기에 시한을 두지 않는다.
   */
  function setSessionChatBackgroundPending(sessionId: string, pending: boolean): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    if (!session || session.chatActive !== true) return null;
    session.backgroundPending = pending;
    return toAgentSessionInfo(session);
  }

  /** 사용자의 답을 기다리는 구간. 진행 중 턴 안에서만 서므로 작업 보고를 끄지 않는다 — 읽는 쪽이 대기를 작업보다 앞세운다. */
  function setSessionChatAwaiting(sessionId: string, awaiting: boolean): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    if (!session || session.chatActive !== true) return null;
    if ((session.attentionPending === true) === awaiting) return toAgentSessionInfo(session);
    if (awaiting) session.attentionPending = true;
    else delete session.attentionPending;
    return toAgentSessionInfo(session);
  }

  function renameSession(sessionId: string, rawLabel: string): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    if (!session) return null;
    const label = rawLabel.trim().slice(0, 200);
    if (label.length === 0) {
      // 빈 rename은 사용자가 기본 표시명으로 되돌린 것이다. label과 labelSource를 함께 지워
      // 다음 프롬프트부터 자동 작명이 재활성화되게 한다.
      delete session.label;
      delete session.labelSource;
      delete session.providerTitle;
    } else {
      session.label = label;
      session.labelSource = "user";
      delete session.providerTitle;
    }
    return toAgentSessionInfo(session);
  }

  // 자동 작명: 사용자 수동 또는 provider 라벨이 없는 세션의 첫 유효 프롬프트에만 적용한다.
  // labelSource 미설정 레거시 세션은 label 유무로 보수 해석해 기존 사용자 라벨을 보호한다.
  // 처리 여부는 패널의 인메모리 상태에만 남기며 durable objectiveRecord에는 포함하지 않는다.
  function autoNameSession(sessionId: string, label: string | null): AutoNameSessionResult | null {
    const session = sessionsById.get(sessionId);
    if (!session) return null;
    const effectiveSource: AgentLabelSource | undefined = session.labelSource ?? (session.label ? "user" : undefined);
    if (effectiveSource === "user" || session.providerTitle || session.autoNamePromptSeen) {
      return { session: toAgentSessionInfo(session), renamed: false };
    }
    const next = label?.trim().slice(0, 200) ?? "";
    if (next.length === 0) {
      return { session: toAgentSessionInfo(session), renamed: false };
    }
    session.autoNamePromptSeen = true;
    if (next === session.label) return { session: toAgentSessionInfo(session), renamed: false };
    session.label = next;
    session.labelSource = "auto";
    return { session: toAgentSessionInfo(session), renamed: true };
  }

  function notifySessionUpdated(session: AgentSessionInfo): void {
    const event: AgentSessionUpdatedEvent = { type: "session:updated", session };
    for (const listener of allListeners) listener(event);
  }

  function getSessionInfo(sessionId: string): AgentSessionInfo | null {
    const session = sessionsById.get(sessionId);
    return session ? toAgentSessionInfo(session) : null;
  }

  function notifySessionAttention(session: AgentSessionInfo, reason?: AgentAttentionReason): void {
    const state = sessionsById.get(session.sessionId);
    if (state && reason !== "idle_prompt") state.attentionPending = true;
    const event: AgentSessionAttentionEvent = {
      type: "session:attention",
      session: state ? toAgentSessionInfo(state) : session,
      reason,
    };
    // 입력 대기 알림은 1회성 신호다. session:updated와 같은 aggregate 경로로 흘린다.
    for (const listener of allListeners) listener(event);
  }

  function clearBackgroundPending(session: AgentSessionState): void {
    session.backgroundPending = false;
  }

  function removeSession(sessionId: string): boolean {
    const session = sessionsById.get(sessionId);
    if (session) clearBackgroundPending(session);
    return sessionsById.delete(sessionId);
  }

  function clear(): void {
    for (const session of sessionsById.values()) clearBackgroundPending(session);
    sessionsById.clear();
    allListeners.clear();
  }

  return {
    clear,
    listSessions,
    createPendingSession,
    getSessionInfo,
    injectDormantObjective,
    notifySessionAttention,
    notifySessionUpdated,
    renameSession,
    autoNameSession,
    subscribeAll,
    updateSessionProviderSession,
    setSessionWorkspace,
    setSessionChatActive,
    setSessionChatBackgroundPending,
    setSessionChatWorking,
    setSessionChatAwaiting,
    setSessionChatStep,
    removeSession,
  };
}

function toAgentSessionInfo(state: AgentSessionState): AgentSessionInfo {
  return {
    sessionId: state.sessionId,
    cwdLabel: state.cwdLabel,
    label: state.label,
    labelSource: state.labelSource,
    cliId: state.cliId,
    cliLabel: state.cliLabel,
    status: state.status,
    turnState: "none",
    ...(state.modelActivity ? { modelActivity: state.modelActivity } : {}),
    ...(state.attentionPending === true ? { attentionPending: true } : {}),
    ...(state.backgroundPending === true ? { backgroundPending: true } : {}),
    ...(state.chatActive === true ? { chatActive: true } : {}),
    ...(state.step ? { step: state.step } : {}),
    ...(state.stepDetail ? { stepDetail: state.stepDetail } : {}),
    ...(state.workspace ? { workspace: state.workspace } : {}),
    createdAt: state.createdAt,
    theaterId: state.theaterId,
    resumeAvailable: state.session !== undefined,
    ...(state.sessionGeneration && state.status !== "dormant" ? { generation: state.sessionGeneration } : {}),
  };
}

function defaultWorkspaceHash(canonicalCwd: string): string {
  return crypto.createHash("sha256").update(canonicalCwd).digest("hex").slice(0, 12);
}

function defaultCanonicalizeTheaterPath(cwd: string): string {
  const resolved = path.resolve(cwd);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}
