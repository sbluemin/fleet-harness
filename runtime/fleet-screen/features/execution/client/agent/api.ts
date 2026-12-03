import type { ObjectiveGeometry, ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { getActiveServer, requestServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import {
  readAgentChatCatalogPayload,
  readAgentChatJobDetailPayload,
  type AgentChatCatalog,
  type AgentChatJobDetail,
} from "./chat/chat-events.js";
import type { AgentCliMetadata, ObjectiveWorkspace, SessionInfo, SessionStep } from "./types.js";

export interface ObjectiveRecordsSnapshot {
  readonly objectiveRecords: readonly ObjectiveRecord[];
}

const FORBIDDEN_BROWSER_PAYLOAD_KEYS = ["canonicalCwd", "cwd", "providerSession", "ticket", "token", "transcriptPath", "prompt", "persona", "toolAllowlist"] as const;

export class AgentApiError extends Error {
  readonly status: number;
  /**
   * 거절이 프롬프트를 몇 글자 줄이라고 말할 때 그 수. 서버만 아는 값이라(상한이 그 실행의
   * argv 전체에 달려 있다) 브라우저가 되계산할 수 없어, 코드와 함께 실어 나른다.
   */
  readonly shortenByChars?: number;
  /**
   * 거절이 "지금은 안 된다"고만 말하지 않고 **무엇이 끝나야 되는지**를 함께 말할 때의 그 사유.
   * 기다림의 대상이 여럿이면 사용자의 다음 행동도 갈리므로, 화면이 그 차이를 그릴 수 있어야 한다.
   */
  readonly reason?: string;

  constructor(status: number, message: string, shortenByChars?: number, reason?: string) {
    super(message);
    this.name = "AgentApiError";
    this.status = status;
    if (shortenByChars !== undefined) this.shortenByChars = shortenByChars;
    if (reason !== undefined) this.reason = reason;
  }
}

export async function fetchAgentState(signal?: AbortSignal, targetStore?: ServerStore | null): Promise<readonly AgentCliMetadata[]> {
  const response = await requestServer("/api/v1/agent/state", { signal }, targetStore ?? getActiveServer());
  await assertOk(response);
  const payload = await response.json() as { readonly agentClis?: unknown };
  if (!Array.isArray(payload.agentClis)) throw new AgentApiError(response.status, "Invalid agent state response");
  return payload.agentClis.map((cli) => assertAgentCliMetadata(cli, response.status));
}

export type AgentCliStatus = "missing" | "signedout" | "ready";

const inFlightCliStatusByServer = new WeakMap<ServerStore, Promise<AgentCliStatus>>();
let inFlightCliStatusUnbound: Promise<AgentCliStatus> | null = null;

/** 지휘관 채팅의 CLI 문 — 사령관 채팅과 같은 읽기 전용 판정. 판정 실패는 `ready`로 접어 막지 않는다. */
export function fetchAgentCliStatus(signal?: AbortSignal, targetStore?: ServerStore | null): Promise<AgentCliStatus> {
  const store = targetStore ?? getActiveServer();
  if (!signal) {
    const existing = store ? inFlightCliStatusByServer.get(store) : inFlightCliStatusUnbound;
    if (existing) return existing;
  }
  const run = (async (): Promise<AgentCliStatus> => {
    const response = await requestServer("/api/v1/agent/cli-status", { signal }, store);
    if (!response.ok) return "ready";
    const payload = await response.json().catch(() => null) as { readonly status?: unknown } | null;
    return payload?.status === "missing" || payload?.status === "signedout" || payload?.status === "ready"
      ? payload.status
      : "ready";
  })();
  if (!signal) {
    // 모바일 본문 풀처럼 같은 서버의 여러 컴포저가 동시에 마운트돼도 서버 단위 CLI 판정은 한 비행에 합류한다.
    const tracked = run.finally(() => {
      if (store) {
        if (inFlightCliStatusByServer.get(store) === tracked) inFlightCliStatusByServer.delete(store);
      } else if (inFlightCliStatusUnbound === tracked) {
        inFlightCliStatusUnbound = null;
      }
    });
    if (store) inFlightCliStatusByServer.set(store, tracked);
    else inFlightCliStatusUnbound = tracked;
    return tracked;
  }
  return run;
}

export async function fetchSessions(signal?: AbortSignal, targetStore?: ServerStore | null): Promise<readonly SessionInfo[]> {
  const response = await requestServer("/api/v1/agent/sessions", { signal }, targetStore ?? getActiveServer());
  await assertOk(response);
  const payload = await response.json() as { readonly sessions?: unknown };
  if (!Array.isArray(payload.sessions)) throw new AgentApiError(response.status, "Invalid agent sessions response");
  return payload.sessions.map((session) => assertSessionInfo(session, response.status));
}

export async function fetchObjectiveRecordsSnapshot(signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectiveRecordsSnapshot> {
  const response = await requestServer("/api/v1/objectives/records", { signal }, targetStore ?? getActiveServer());
  await assertOk(response);
  const payload = await response.json() as { readonly objectiveRecords?: unknown };
  if (!Array.isArray(payload.objectiveRecords)) throw new AgentApiError(response.status, "Invalid objectives response");
  return { objectiveRecords: payload.objectiveRecords.map((objectiveRecord) => assertObjectiveRecord(objectiveRecord, response.status)) };
}

export async function messageAgentSession(
  sessionId: string,
  text: string,
  attachmentIds?: readonly string[],
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<void> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...(attachmentIds?.length ? { attachmentIds } : {}) }),
    signal,
  }, targetStore ?? getActiveServer());
  if (!response.ok) {
    // 서버 거절 코드를 그대로 실어 던진다 — 새 세션 멘션 컴포저가 초안을 지키면서
    // 무엇이 잘못됐는지 말하려면 상태 코드만으로는 부족하다.
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(
      response.status,
      typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`,
    );
  }
}

/**
 * 대기 중인 질문에 답한다. message 라우트가 아닌 이유는 그쪽이 새 턴을 큐에 넣기 때문이다 —
 * 이 답은 진행 중 턴 안으로 들어간다.
 */
export async function answerAgentChatAsk(
  sessionId: string,
  body: {
    readonly askId: string;
    readonly answers?: readonly string[];
    readonly approve?: boolean;
    readonly message?: string;
  },
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<void> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/chat-answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  }, targetStore ?? getActiveServer());
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(response.status, typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`);
  }
}

/**
 * 도는 턴을 끊는다.
 *
 * 이 문은 **턴만** 닫는다. 이미 태어난 백그라운드 작업은 계속 살며, 그것을 멈추는 문은
 * `stopAgentChatJob`이 따로 연다.
 */
export async function stopAgentChatTurn(sessionId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<void> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/chat-stop`, { method: "POST", signal }, targetStore ?? getActiveServer());
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(response.status, typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`);
  }
}

/**
 * 채팅 중 모델·강도를 바꾼다. `effort`는 런치 어휘이고 `null`은 모델 기본이다. 돌려주는 값은
 * `now`(적용됨)·`scheduled`(도는 턴이 닫히면 적용)·`unchanged`다.
 */
export async function changeAgentChatCoordinates(
  sessionId: string,
  body: { readonly model: string; readonly effort: string | null },
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<"now" | "scheduled" | "unchanged"> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/chat-coordinates`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: body.model, ...(body.effort === null ? {} : { effort: body.effort }) }),
    signal,
  }, targetStore ?? getActiveServer());
  const payload = await response.json().catch(() => null) as { readonly error?: unknown; readonly applied?: unknown } | null;
  if (!response.ok) {
    throw new AgentApiError(response.status, typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`);
  }
  return payload?.applied === "scheduled" || payload?.applied === "unchanged" ? payload.applied : "now";
}

/** 턴이 닫히면 적용될 모델·강도 예약을 거둔다. */
export async function cancelAgentChatCoordinates(sessionId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<void> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/chat-coordinates`, { method: "DELETE", signal }, targetStore ?? getActiveServer());
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(response.status, typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`);
  }
}

/**
 * 백그라운드 작업 하나를 멈춘다.
 *
 * 성공은 "자식이 중단 요청을 받았다"까지다 — 잡 줄이 닫히는 것은 자식이 보내는 결말 알림이
 * 하는 일이므로, 호출부가 낙관적으로 상태를 고쳐 쓰지 않는다.
 */
export async function stopAgentChatJob(sessionId: string, jobId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<void> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/chat-job-stop`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId }),
    signal,
  }, targetStore ?? getActiveServer());
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(response.status, typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`);
  }
}

/**
 * 잡 하나의 상세 — 서브에이전트의 도구 발자국, 또는 셸 출력의 꼬리.
 *
 * 스트림이 아니라 요청인 이유는 크기다. 사용자가 그 잡을 연 그때만 한 번 읽는다.
 * 404는 "아직/이미 없음"이며 오류가 아니다 — 호출부가 빈 상태를 그리게 null을 돌려준다.
 */
export async function readAgentChatJobDetail(
  sessionId: string,
  jobId: string,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<AgentChatJobDetail | null> {
  const query = `?jobId=${encodeURIComponent(jobId)}`;
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/chat-job${query}`, { signal }, targetStore ?? getActiveServer());
  if (response.status === 404 || response.status === 409) return null;
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(response.status, typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`);
  }
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  return readAgentChatJobDetailPayload(payload);
}

/**
 * 컴포저 덱이 세울 목록 — 이 세션의 명령·스킬·에이전트.
 *
 * 이 요청은 자식을 **열 수 있다**(서버가 그렇게 한다). 사용자가 `/`를 친 것이 곧 능력을 묻는
 * 행위이기 때문이며, 첫 전송을 기다리면 갓 연 채팅의 첫 덱은 반드시 빈다.
 *
 * 409는 실패가 아니라 "아직 못 읽었다"이므로 `null`이다 — 호출부는 빈 목록과 구분해 그린다.
 */
export async function readAgentChatCatalog(
  sessionId: string,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<AgentChatCatalog | null> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/chat-catalog`, { signal }, targetStore ?? getActiveServer());
  if (response.status === 404 || response.status === 409) return null;
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(response.status, typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`);
  }
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  return readAgentChatCatalogPayload(payload);
}

export async function uploadLaunchAttachment(
  file: Blob,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<{ readonly id: string }> {
  const init: RequestInit = {
    method: "POST",
    // 서버는 라벨이 아니라 바이트로 이미지 여부를 판정한다 — Content-Type은 참고값일 뿐이다.
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
    signal,
  };
  // 시작 서버(`targetStore`)를 고정해 서버 전환(A→B)에도 진행 중인 업로드가 끊기지 않고 시작 서버에 완료되게 한다.
  const response = await requestServer("/api/v1/agent/attachments", init, targetStore ?? getActiveServer());
  if (!response.ok) {
    // 서버 거절 코드를 그대로 실어 던진다 — 컴포저가 칩을 지키면서 사유를 말하려면 코드가 필요하다.
    const payload = await response.json().catch(() => null) as { readonly error?: unknown } | null;
    throw new AgentApiError(
      response.status,
      typeof payload?.error === "string" ? payload.error : `Agent plugin request failed: ${response.status}`,
    );
  }
  const payload = await response.json() as { readonly id?: unknown };
  if (typeof payload.id !== "string" || payload.id.length === 0) {
    throw new AgentApiError(response.status, "attachment_upload_failed");
  }
  return { id: payload.id };
}

/**
 * 보낸 첨부의 미리보기 좌표. 브라우저가 이미지를 되찾는 유일한 주소이며, 쥔 것은 불투명 id뿐이다 —
 * 호스트 경로는 서버에 남는다. 이미 거둬진 첨부는 404로 답하고, 말풍선이 그것을 자리표로 그린다.
 */
export function agentChatAttachmentPreviewUrl(id: string, serverStore?: ServerStore | null): string {
  const path = `/api/v1/agent/attachments/${encodeURIComponent(id)}/preview`;
  return (serverStore ?? getActiveServer())?.mediaUrl(path) ?? path;
}

export async function discardLaunchAttachment(
  id: string,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<void> {
  const path = `/api/v1/agent/attachments/${encodeURIComponent(id)}`;
  const init: RequestInit = { method: "DELETE", signal };
  // 명시적 시작 서버(`targetStore`)가 있으면 반드시 시작 서버로만 DELETE를 보내 다른 서버로 새지 않게 한다.
  const response = await requestServer(path, init, targetStore ?? getActiveServer());
  await assertOk(response);
}

export async function terminateAgentSession(sessionId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<void> {
  const response = await requestServer(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE", signal }, targetStore ?? getActiveServer());
  await assertOk(response);
}

const SESSION_STEPS: ReadonlySet<string> = new Set<SessionStep>(["think", "read", "edit", "run", "fetch", "delegate", "text", "compact"]);

function isSessionStep(value: unknown): value is SessionStep {
  return typeof value === "string" && SESSION_STEPS.has(value);
}

export function assertSessionInfo(value: unknown, status: number): SessionInfo {
  const payload = value as Partial<SessionInfo>;
  if (
    !payload
    || typeof payload.sessionId !== "string"
    || typeof payload.cwdLabel !== "string"
    || typeof payload.status !== "string"
    || typeof payload.createdAt !== "number"
    || hasForbiddenBrowserPayloadKey(payload)
  ) {
    throw new AgentApiError(status, "Invalid agent session response");
  }
  const workspace = readWorkspace(payload.workspace);
  return {
    sessionId: payload.sessionId,
    terminalSessionId: typeof payload.terminalSessionId === "string" ? payload.terminalSessionId : payload.sessionId,
    cwdLabel: payload.cwdLabel,
    label: typeof payload.label === "string" ? payload.label : undefined,
    status: payload.status,
    turnState: payload.turnState === "running" || payload.turnState === "ended" ? payload.turnState : "none",
    modelActivity: payload.modelActivity === "working" || payload.modelActivity === "not-working" ? payload.modelActivity : undefined,
    attentionPending: typeof payload.attentionPending === "boolean" ? payload.attentionPending : undefined,
    backgroundPending: typeof payload.backgroundPending === "boolean" ? payload.backgroundPending : undefined,
    // 이 함수는 화이트리스트 재구성이다 — 여기 없는 필드는 서버가 실어 보내도 소실된다.
    // 활동축에 새 사실을 추가할 때는 반드시 이 목록도 함께 늘려야 한다.
    chatActive: typeof payload.chatActive === "boolean" ? payload.chatActive : undefined,
    ...(isSessionStep(payload.step) ? { step: payload.step } : {}),
    ...(workspace ? { workspace } : {}),
    createdAt: payload.createdAt,
    theaterId: typeof payload.theaterId === "string" ? payload.theaterId : undefined,
    tenantId: typeof payload.tenantId === "string" ? payload.tenantId : undefined,
    registrationId: typeof payload.registrationId === "string" ? payload.registrationId : undefined,
    resumeAvailable: payload.resumeAvailable === true,
    ...(typeof payload.generation === "string" && payload.generation ? { generation: payload.generation } : {}),
  };
}

async function assertOk(response: Response): Promise<void> {
  if (!response.ok) throw new AgentApiError(response.status, `Agent plugin request failed: ${response.status}`);
}

function assertAgentCliMetadata(value: unknown, status: number): AgentCliMetadata {
  const payload = value as Partial<AgentCliMetadata>;
  if (!payload || typeof payload.id !== "string" || typeof payload.label !== "string") {
    throw new AgentApiError(status, "Invalid Agent CLI metadata response");
  }
  return {
    id: payload.id,
    label: payload.label,
    available: payload.available === true,
    signedIn: payload.signedIn !== false,
  };
}

function assertObjectiveRecord(value: unknown, status: number): ObjectiveRecord {
  const payload = value as Partial<ObjectiveRecord>;
  if (
    !payload
    || typeof payload.id !== "string"
    || typeof payload.commodoreId !== "string"
    || typeof payload.theaterId !== "string"
    || typeof payload.type !== "string"
    || (payload.pluginId !== null && typeof payload.pluginId !== "string")
    || typeof payload.title !== "string"
    || !payload
    || typeof payload !== "object"
    || Array.isArray(payload)
    || !payload.ts
    || typeof payload.ts.createdAt !== "number"
    || typeof payload.ts.updatedAt !== "number"
    || hasForbiddenBrowserPayloadKey(payload)
    || hasForbiddenBrowserPayloadKey(payload)
  ) {
    throw new AgentApiError(status, "Invalid objectiveRecord response");
  }
  return {
    id: payload.id,
    commodoreId: payload.commodoreId!,
    theaterId: payload.theaterId,
    title: payload.title,
    ...(payload),
    ts: payload.ts,
  };
}

function readWorkspace(value: unknown): ObjectiveWorkspace | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as { readonly folder?: unknown; readonly outside?: unknown; readonly branch?: unknown };
  const folder = typeof record.folder === "string" && record.folder.length > 0 ? record.folder : null;
  const branch = typeof record.branch === "string" && record.branch.length > 0 ? record.branch : null;
  return { folder, outside: record.outside === true, branch };
}

function hasForbiddenBrowserPayloadKey(value: unknown): boolean {
  return containsForbiddenKey(value, new Set(FORBIDDEN_BROWSER_PAYLOAD_KEYS));
}

function containsForbiddenKey(value: unknown, forbidden: ReadonlySet<string>): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => containsForbiddenKey(item, forbidden));
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => forbidden.has(key) || containsForbiddenKey(item, forbidden));
}
