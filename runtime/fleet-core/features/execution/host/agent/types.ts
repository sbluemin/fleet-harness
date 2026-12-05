export type AgentSessionStatus = "starting" | "registered" | "closed" | "error" | "dormant";

export type AgentTurnState = "none" | "running" | "ended";

export type AgentModelActivity = "working" | "not-working";
/**
 * Chat 세션이 턴 안에서 지금 하는 일의 계열 — 몽글 아바타의 활동 연기가 읽는다. 생각(think)은 도구도 글자도 흐르지 않는
 * 1초 이상의 공백이고, 나머지는 도구 계열·답 쓰기·압축이다. 터미널 세션에는 없다.
 */
export type AgentWorkStep = "think" | "read" | "edit" | "run" | "fetch" | "delegate" | "text" | "compact";

// Claude Notification hook의 notification_type 값. 이 목록 밖(예: AskUserQuestion=PreToolUse는 필드
// 자체가 없음)은 reason 없이 흘려, 클라이언트가 실제 입력 대기로 처리하게 한다. 임의 문자열이
// 브라우저 페이로드로 새는 것도 막는다. 목록과 유니온을 따로 적으면 한쪽만 늘어나 조용히 어긋나므로
// 목록을 유일한 출처로 두고 유니온을 파생시킨다.
export const AGENT_ATTENTION_REASONS = [
  "idle_prompt",
  "permission_prompt",
  "auth_success",
  "elicitation_dialog",
  "elicitation_complete",
  "elicitation_response",
] as const;

export type AgentAttentionReason = (typeof AGENT_ATTENTION_REASONS)[number];

/** hook stdin(JSON)의 notification_type을 알려진 reason으로 정규화한다. 알 수 없거나 부재면 undefined. */
export function normalizeAttentionReason(value: unknown): AgentAttentionReason | undefined {
  return typeof value === "string" && (AGENT_ATTENTION_REASONS as readonly string[]).includes(value)
    ? (value as AgentAttentionReason)
    : undefined;
}

export type AgentLabelSource = "user" | "auto";

// Provider-derived titles are durable server state. Keep this separate from
// AgentLabelSource because that union is projected into browser session DTOs.
export interface AgentProviderTitleMarker {
  readonly source: "provider";
}

export interface AgentSession {
  readonly harness: "claude-code";
  readonly model?: string;
  readonly effort?: string;
  readonly sessionName?: string;
  /** 생성 시 고정한 auto-memory 정책(true=끔, false=켬). 생략은 기존 설정이며 재개·재기동도 그대로 따른다. */
  readonly disableAutoMemory?: boolean;
  /** 사람이 그 모델에 고른 속도(일반·Fast·Ultrafast). 그 모델 요청에만 AI Gateway 설정보다 앞서고, 재개·재기동도 그대로 따른다. */
  readonly modelSpeed?: { readonly model: string; readonly speed: "standard" | "fast" | "ultrafast" };
  readonly id?: string;
  /** `id`를 낸 런타임. 생략은 Claude다 — 전사록(`transcriptPath`)을 남기지 않는 런타임의 좌표만 적는다. */
  readonly runtime?: "antigravity";
  readonly transcriptPath?: string;
  readonly source?: string;
  readonly capturedAt?: string;
  readonly previousSessions?: readonly CapturedAgentSession[];
}

export interface CapturedAgentSession extends AgentSession {
  readonly id: string;
  readonly capturedAt: string;
}

export interface AgentDurableObjective {
  readonly sessionId: string;
  readonly theaterId: string;
  readonly cwd: string;
  readonly label?: string;
  readonly labelSource?: AgentLabelSource;
  readonly providerTitle?: AgentProviderTitleMarker;
  readonly createdAt: number;
  readonly session?: CapturedAgentSession;
}

/**
 * Objective이 지금 서 있는 자리 — 브라우저 DTO용 투영이다. 절대 경로는 여기 오지 않는다:
 * `folder`는 Theater 루트 기준 상대 경로(루트면 null)이고, Theater 밖이면 basename 하나만 남기고
 * `outside`로 표식한다. `branch`는 git이 아니거나 읽지 못하면 null이다.
 */
export interface AgentSessionWorkspace {
  readonly folder: string | null;
  readonly outside: boolean;
  readonly branch: string | null;
}

export interface AgentTerminalSessionInfo {
  readonly sessionId: string;
  readonly terminalSessionId: string;
  readonly cwdLabel: string;
  /** 실험 기능(Objective 위치 표시)이 켜진 동안만 실린다. */
  readonly workspace?: AgentSessionWorkspace;
  readonly label?: string;
  readonly labelSource?: AgentLabelSource;
  readonly cliId?: string;
  readonly cliLabel?: string;
  readonly status: AgentSessionStatus;
  readonly turnState: AgentTurnState;
  readonly modelActivity?: AgentModelActivity;
  readonly attentionPending?: boolean;
  readonly backgroundPending?: boolean;
  /**
   * Chat Mode가 이 세션을 인수했는지. PTY는 접혔지만 core-agent SDK가 같은 provider 세션을 이어
   * 돌리므로 실행 표면은 살아 있다 — 수명 해석은 PTY의 유무가 아니라 이 값을 먼저 읽어야 한다.
   *
   * 활동 자체는 여기 실리지 않는다. 두 표면 모두 위의 `modelActivity`·`attentionPending`에 쓰고,
   * 이 값은 그것을 **누가 채웠는지**와 표면 표식만 정한다.
   */
  readonly chatActive?: boolean;
  /**
   * Chat 턴이 도는 동안 지금 하는 일의 계열. 계열이 바뀔 때만, 최소 간격을 두고 바뀐다. 턴이 닫히거나 모르는 도구면 없다.
   * 활동축(`modelActivity` 등)을 바꾸지 않는 표시용 사실이다 — 플러그인 계약 `ObjectiveRuntimeState` 에는 싣지 않는다.
   */
  readonly step?: AgentWorkStep;
  /**
   * 실행 중 도구의 정규화·마스킹 1줄 요약(예: `Bash · pnpm test`, `Edit · world-hud.tsx`).
   * 원시 절대경로·자격증명은 포함하지 않으며, 턴이 닫히거나 도구가 끝나면 비운다.
   */
  readonly stepDetail?: string;
  readonly createdAt: number;
  readonly theaterId: string;
  readonly registrationId?: string;
  readonly cliRunId?: string;
  readonly tenantId?: string;
  readonly resumeAvailable: boolean;
  /**
   * 살아 있는 PTY의 세대 — 기동마다 새 무작위 값이고 휴면에는 없다. 패널은 이 값으로 옛 소켓의 종료(4001)와
   * 방금 선 PTY를 가르고, 값이 바뀌면 터미널 표면을 새로 붙인다. provider 신원이 아니다.
   */
  readonly generation?: string;
}

export interface AgentObservedWorkspace {
  readonly tenantId: string;
  readonly tenantLabel: string;
  readonly createdAt: number;
  readonly sessions: number;
  readonly status: "live" | "closed" | "dormant";
  readonly cliRunId: string;
  readonly registrationId: string;
  readonly theaterId: string;
  readonly terminalSessionId?: string;
}

export interface AgentObservedEvent {
  readonly id: number;
  readonly tenantId: string;
  readonly jobId?: string;
  readonly type: string;
  readonly at: number;
  readonly event: Record<string, unknown>;
}

export interface AgentObservedJob {
  readonly jobId: string;
  readonly status: string;
  readonly updatedAt: number;
  /** First valid observer-only request, retained beyond the event window. */
  readonly request?: AgentObservedRequest;
  readonly events: readonly AgentObservedEvent[];
}

export interface AgentObservedRequestBlock {
  readonly tag: string;
  readonly hint: string;
  readonly required: boolean;
  readonly present: boolean;
  readonly body: string;
}

export interface AgentObservedRequest {
  readonly blocks: readonly AgentObservedRequestBlock[];
  readonly additional: string;
}

export interface AgentObserverTruncation {
  readonly droppedCount: number;
  readonly droppedBeforeId?: number;
}

export interface AgentWorkspaceJobs {
  readonly tenantId: string;
  readonly tenantLabel?: string;
  readonly jobs: readonly AgentObservedJob[];
  readonly truncation: AgentObserverTruncation;
}

export interface AgentSessionUpdatedEvent {
  readonly type: "session:updated";
  readonly session: AgentTerminalSessionInfo;
}

export interface AgentSessionAttentionEvent {
  readonly type: "session:attention";
  readonly session: AgentTerminalSessionInfo;
  readonly reason?: AgentAttentionReason;
}
