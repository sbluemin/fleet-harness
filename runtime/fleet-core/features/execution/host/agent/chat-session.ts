import { CONTEXT_RESERVED_NAME, CONTEXT_UNSPENT, contextDetailRowsOf } from "./context-breakdown.js";
import type { ModelSpeedChoice } from "@fleet-console/ai-gateway";
import { resolveNativeClaudeModelAlias } from "@fleet-console/agent-runtime/fleet";
import { RuntimeError, type RuntimeCommand, type RuntimeAgent, type RuntimeContextUsage, type RuntimeEvent, type RuntimeHistoryEntry, type RuntimeId, type RuntimePermissionDecision, type RuntimeSession, type RuntimeSessionId } from "@fleet-console/agent-runtime/canonical";
import { randomUUID } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";

import {
  AI_GATEWAY_MODEL_ENV,
  compactThresholdTokens,
  findGatewayModel,
  type CodexExecutionSlot,
  type CodexPinnedSelection,
  type CodexTurnBinder,
  type CompactCeiling,
} from "@fleet-console/ai-gateway";
import { createChatSdkFactory, fallbackContextWindow, loadRuntimeHistory, openChatRuntime, providerSessionRecord, runtimeOfModel, runtimeToolName, type CreateChatSdk, type RuntimeHosts, type RuntimeInputsTarget, type RuntimeSessionInputs } from "./runtime-port.js";

export { createChatSdkFactory, type CreateChatSdk };
/** 세션 정책이 고르는 시스템 프롬프트 탑재 방식 — 정책 핸들이 같은 값을 싣는다. */
type ChatSystemPrompt = { readonly mode: "replace" | "append"; readonly text: string } | { readonly mode: "preset" };
type ServedMcpServer = NonNullable<RuntimeSessionInputs["servedMcpServers"]>[number];

import {
  AGENT_CHAT_ASK_TOOLS,
  agentChatAskFromToolInput,
  chatActualModelFromTranscript,
  chatEventsFromRuntimeEvent,
  chatEventsFromHistoryTool,
  chatWorkflowAgentSlotsOf,
  chatReplayFromTranscriptLine,
  chatShellTailFromOutput,
  chatSubagentIdentity,
  chatSubagentTrailFromTranscript,
  maskChatText,
  maskSecrets,
  overlayWorkflowActualModels,
  readChatCommandLaneName,
  isSessionNameShaped,
  OBJECTIVE_MESSAGE_TOOLS,
  sessionMessageRefusal,
  tagChatOrigin,
  type AgentChatCatalog,
  type AgentChatCatalogEntry,
  type AgentChatCompactResult,
  type AgentChatJobDetail,
  type AgentChatJobIdentity,
  type AgentChatJobKind,
  type AgentChatJournalEvent,
  type AgentChatQuestion,
  type AgentChatQueueEntry,
  type AgentChatStreamEvent,
  type ChatAttachment,
  type ChatEventMapOptions,
  type ChatOrigin,
} from "./chat-events.js";
import { createChatStepReporter, type ChatStepReporter } from "./chat-step.js";
import type { ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";

import { classifyChatCommand, isClassifiedChatCommand } from "./chat-command-policy.js";
import { resolveChatLaunchEffort } from "./launch.js";
import type { CapturedAgentSession } from "./types.js";

/**
 * Chat Mode 세션 하나의 서버 소유 상태.
 *
 * PTY가 없다 — 같은 Claude 세션을 core-agent SDK가 **사용자의 실제 Claude 홈에서** 이어받아
 * 돌린다. 트랜스크립트는 터미널이 쓰던 그 파일 하나이고, 이 세션은 그것을 옮기지 않고 그대로
 * 키운다 — Console 재시작·터미널 복귀(--resume)가 전부 같은 경로 하나를
 * 권위로 삼게 하기 위해서다. 매 턴이 끝나면 좌표만 다시 확정한다.
 */

/**
 * 이 세션이 어디서 시작하는가. `resume`은 이미 있는 트랜스크립트가 세션 id를 말해 주고,
 * `fresh`는 SDK가 첫 턴에 만들어 준 뒤에야 그것을 안다.
 *
 * 둘 다 **같은 파일**을 키운다. Chat Mode와 터미널은 한 세션의 두 얼굴이므로 트랜스크립트도
 * 하나여야 하고, 그래서 SDK는 사용자의 실제 Claude 홈을 그대로 쓴다 — 사본을 따로 키우다
 * 되쓰는 왕복은 원본을 덮어쓸 위험만 남기고 아무것도 사지 못했다.
 */
export type AgentChatSessionOrigin =
  | { readonly kind: "resume"; readonly transcriptPath: string }
  | { readonly kind: "fresh" };

/** 이 세션이 도는 모델·강도. `launchEffort`는 payload에 실리는 런치 어휘 그대로다. */
interface ChatCoordinates {
  readonly model: string;
  readonly launchEffort: string | null;
  readonly effort?: string;
  readonly contextWindow?: number;
}

/**
 * 채팅 중 모델·강도 변경의 결말. `scheduled`는 턴이 도는 중이라 그 턴이 닫히는 경계로 미뤘다는 뜻이다.
 * `context_exceeds_window`는 지금 문맥이 새 모델의 창보다 커서, 바꾸면 다음 턴이 넘친다는 뜻이다.
 */
export type AgentChatCoordinatesResult =
  | { readonly ok: true; readonly applied: "now" | "scheduled" | "unchanged" }
  | { readonly ok: false; readonly error: "invalid_effort" | "context_exceeds_window" }
  | { readonly ok: false; readonly error: "coordinates_apply_failed"; readonly cause?: import("@fleet-console/protocol/features/execution/shared/control").ConsoleCoordinatesFailureCause };

export interface AgentChatSessionSeed {
  readonly additionalDirectories?: readonly string[];
  /** Console의 CLI 경로 우선순위로 고른 실행기. 새 SDK 인스턴스를 만들 때 다시 해석한다. */
  readonly resolveExecutablePath?: () => Promise<string>;
  readonly baseUrl: string;
  readonly model: string;
  /**
   * 이 모델의 **실제** 문맥 창(카탈로그 값). 자식이 재는 창이 아니다 — 광고는 `[1m]`(1M 좌표)이고
   * 그 답을 그대로 그리면 500k 모델도 1M으로 보인다.
   *
   * 부재는 카탈로그에 없는 id다. 그때는 자식이 말한 수를 그대로 둔다.
   */
  readonly contextWindow?: number;
  /**
   * 자동 압축 시점 정책. 자식이 태어날 때의 `modelSettings`와 화면의 압축 지점이 같은 값을 읽는다.
   * 세션이 열릴 때 한 번 고정한다.
   */
  readonly compactCeiling?: CompactCeiling | null;
  readonly effort?: string;
  /** 사람이 그 모델에 고른 속도 — 자식 env의 게이트웨이 요청 헤더로 실린다. 그 모델 요청에만 AI Gateway 설정보다 앞선다. */
  readonly modelSpeed?: ModelSpeedChoice;
  /** 호스트가 소유한 논리 턴 단위 Codex 계정 고정기. 없으면 슬롯 헤더를 주입하지 않는다. */
  readonly codexTurns?: CodexTurnBinder;
  /**
   * 세션 도중 바꾼 모델의 카탈로그 창을 다시 읽는다. `contextWindow`와 같은 규칙이다 — 네이티브
   * Claude 모델과 카탈로그 밖 id는 `undefined`다.
   */
  readonly resolveContextWindow?: (model: string) => number | undefined;
  /**
   * 적용된 모델·강도를 Objective payload에 남긴다. 재개·터미널·같은 세션을 보는 다른 탭이 모두
   * 그 좌표를 읽으므로, 자식에 적용한 순간이 곧 payload를 고치는 순간이어야 한다.
   */
  readonly onCoordinatesApplied?: (coordinates: { readonly model: string; readonly effort: string | null }) => void;
  readonly cwd: string;
  /** `true`이면 `cwd`가 Console 내부 목표 작업 폴더(`commodore/<id>/objectives`)라 컨텍스트 프로젝트 이름으로 쓰지 않는다. */
  readonly ignoreCwdAsProject?: boolean;
  /**
   * 자식 세션의 표시 이름(`-n`). 터미널 런치가 CLI에 싣는 것과 같은 Objective의 세션 이름이며,
   * 다른 세션이 `SendMessage`로 이 세션을 부르는 주소다.
   */
  readonly sessionName?: string;
  /**
   * 사용자의 실제 Claude 홈(`CLAUDE_CONFIG_DIR` 또는 `~/.claude`). 터미널로 띄운 CLI가 쓰는
   * 바로 그 홈이며, 트랜스크립트가 한 자리에서 자라는 근거다.
   */
  readonly claudeConfigDir: string;
  readonly origin: AgentChatSessionOrigin;
  /** 보존된 이전 세션들의 트랜스크립트 파일 경로 목록 — 화면 저널 재생 시 시간 순서대로 이어 읽는다. */
  readonly previousTranscriptPaths?: readonly string[];
  /**
   * Claude Code 자신의 기본 시스템 프롬프트를 이 세션에 실을지. `{ mode: "preset" }`이면 켜고,
   * `undefined`는 결함이 아니라 사용자의 설정(`off`)이다 — SDK는 이 필드가 없으면 그 프롬프트를
   * 아예 붙이지 않는다. 터미널에서 같은 Objective을 열면 같은 설정이 CLI 플래그로 나타난다.
   */
  readonly systemPrompt?: ChatSystemPrompt;
  /**
   * Fleet MCP 좌표를 이 세션 수명에 맞춰 발급한다. 값이 아니라 함수인 이유는 발급물이 세션
   * 토큰이기 때문이다 — seed를 만드는 쪽은 세션이 실제로 생겼는지 모르므로, 여기서 발급하면
   * 이미 살아 있는 세션에 대해 발급된 토큰이 주인 없이 남는다.
   *
   * 세션당 한 번만 불리고, 결과는 SDK와 같은 자리에 캐시된다.
   */
  readonly resolveFleetMcpServers?: (target?: RuntimeInputsTarget) => Promise<readonly ServedMcpServer[]>;
  /**
   * 이 대화가 마지막으로 쓴 provider 좌표 — 전사록을 남기지 않는 런타임의 세션이다. 그 모델이 같은 런타임에서 돌면 이 대화를
   * 이어 간다(지난 기록은 런타임이 되돌려 준다).
   */
  readonly savedSession?: RuntimeSessionId;
  /**
   * 이 대화가 지난날 쓴 provider 좌표 중 전사록을 남기지 않는 런타임의 것, 오래된 순. 재생이 그 런타임에서 기록만 불러와 화면에
   * 세운다(`previousTranscriptPaths`의 짝).
   */
  readonly previousRuntimeSessions?: readonly (RuntimeSessionId & { /** 그 앞에 선 `previousTranscriptPaths` 수. */ readonly after?: number })[];
  /** Claude 밖 런타임을 띄우는 호스트 몫. 그 런타임의 몫이 없으면 그 모델의 세션은 실행기 없음으로 실패한다. */
  readonly runtimes?: RuntimeHosts;
  /**
   * 이 세션의 Claude 좌표와 능력 표면을 admiral에서 확정해 온다. 세션 id, 플러그인 트리,
   * 스킬 억제, 설정 층, 시스템 프롬프트 정책이 한 핸들에 함께 실린다 — 터미널 세션이
   * `--session-id`·`--plugin-url`·`--settings`로 받는 것과 같은 값이다.
   */
  readonly resolveClaudeSession?: () => Promise<ClaudeSessionHandle>;
  /** Host tool restrictions read once per new SDK child, not on tool calls. */
  readonly resolveAdditionalDisallowedTools?: () => readonly string[];
  /** Claude 세션/SDK 기동이 실패했을 때 호출되는 콜백. */
  readonly onClaudeSessionFailed?: () => void;
  /** 위에서 발급한 토큰을 되돌린다. 세션 dispose에서만 불린다. */
  readonly releaseFleetMcpServers?: () => void;
  /**
   * 트랜스크립트에 적힌 첨부 경로를 미리보기 id로 되돌린다. 재생만 쓰며, 이 훅이 없으면 지난
   * 턴의 첨부는 바이트 없는 자리로 그려진다 — 경로는 어느 쪽이든 브라우저로 가지 않는다.
   */
  readonly resolveAttachmentId?: (filePath: string) => string | null;
  /** 성공·실패와 무관하게 발신 대상만 해석한다. 반환한 불투명 Objective id는 tool-result에 싣고 전달 부작용은 없다. */
  readonly resolveSessionMessageRecipient?: (to: string) => string | undefined | Promise<string | undefined>;
  /**
   * 이 세션이 다른 세션으로 **성공적으로 보낸** 말 한 통. 받는 쪽의 원장에 수신 줄을 세우는 유일한 문이다.
   *
   * 라이브 도구 호출과 그 성공 결과만 관측한다. 어느 쪽 트랜스크립트도 읽지 않으며, 실패한 발신에서는
   * 부르지 않는다. 대상은 이미 서버가 해석한 Objective 좌표다 — 세션은 레지스트리를 모른다.
   */
  readonly onSessionMessageSent?: (sent: { readonly recipientObjectiveId?: string; readonly text: string; readonly toolUseId: string }) => void;
  readonly cancelComputerUse?: () => void;
  readonly acceptProviderSessionId?: (sessionId: string) => boolean;
  readonly onProviderSessionUpdate: (providerSession: CapturedAgentSession) => boolean | void;
  /**
   * 이 세션의 실행 활동을 Objective 활동축에 보고한다. 반환 false는 축이 이 보고를 받지 못했다는
   * 뜻이며, 그때는 턴을 시작하지 않는다 — 배선이 끊긴 채 도는 턴은 화면에 휴면으로 보이고,
   * 그 조용한 거짓말이 이 계약이 존재하는 이유다.
   */
  readonly reportActivity: (working: boolean) => boolean;
  /** 자식에 닿았던 턴이 어떤 결말로든 닫힐 때 — 중단을 포함한다. 에이전트 사용 표식(브라우저·Computer Use)이 여기서 내려간다. */
  readonly onTurnSettled?: () => void;
  readonly onTurnEnd?: (output: import("@fleet-console/protocol/features/execution/shared/control").ConsoleObjectiveObservation["output"]) => void;
  /**
   * 턴이 닫힐 때 transcript의 마지막 cwd를 보고한다.
   * 절대 경로는 여기서 호스트 추적기로만 들어가고 브라우저로는 투영만 나간다.
   */
  readonly onCwdChanged?: (cwd: string) => void;
  /**
   * 활동축이 이 세션의 보고를 받을 수 있는지 묻기만 한다 — 아무것도 쓰지 않는다.
   * 쓰는 프로브는 진행 중 턴을 유휴로 뒤집고 그 전이를 방송해, 첫 턴이 도는 중에 들어온
   * 두 번째 메시지가 조기 턴 종료 신호를 만든다.
   */
  readonly canReportActivity: () => boolean;
  /**
   * 사용자의 답을 기다리는 구간을 활동축에 보고한다. 진행 중 턴 안에서만 서므로 working 보고를
   * 끄지 않는다 — 이 값을 읽는 쪽이 대기를 작업보다 앞세운다.
   */
  readonly reportAwaiting: (awaiting: boolean) => void;
  /**
   * 턴보다 오래 사는 작업이 지금 이 세션에 남아 있는지 활동축에 보고한다.
   *
   * 절대값이다 — 원장이 바뀔 때마다 다시 계산해 보낸다. 증감으로 두면 한 워크플로가 에이전트
   * 수만큼 결말을 내는 동안 카운터가 먼저 말라, 아직 도는 작업이 유휴로 읽힌다.
   *
   * 이 축은 작업 중임을 주장하지 않는다. 거짓 유휴를 막을 뿐이며, 턴이 도는 동안에는 읽는 쪽이
   * 작업 중을 앞세운다.
   */
  readonly reportBackgroundPending: (pending: boolean) => void;
  /**
   * 열린 턴 안에서 지금 하는 일의 계열을 세션 스냅샷에 싣는다(몽글 아바타의 활동 연기). 계열이 바뀔 때만, 최소 간격을 두고
   * 부른다. 턴이 닫힐 때는 부르지 않는다 — 축이 턴 종료 보고와 함께 지운다.
   */
  readonly reportStep?: (step: import("./types.js").AgentWorkStep | null, detail?: string | null) => void;
}

/**
 * 사용자에게 건넨 답변. 한 질문에 하나씩이며, 값은 고른 라벨(다중 선택은 콤마로 이어 붙인 것)
 * 이거나 사용자가 직접 쓴 문장이다 — 도구는 목록 밖 문자열도 그대로 받아들인다(실측).
 */
export interface AgentChatAnswerInput {
  /** 질문 카드: 질문 순서대로의 답. 빈 문자열은 "그 질문은 건너뛴다"가 아니라 거절 사유가 된다. */
  readonly answers?: readonly string[];
  /** 계획 카드: 승인. */
  readonly approve?: boolean;
  /** 질문의 물리기와 계획의 수정 요청이 함께 쓰는 자리 — 자식에게 오류 결과로 전달된다. */
  readonly message?: string;
}

export type AgentChatAnswerResult =
  | { readonly ok: true; readonly outcome: "answered" | "dismissed" | "approved" | "revised" }
  | { readonly ok: false; readonly error: "ask_not_found" | "invalid_answer" | "plan_truncated" };

/** 답을 기다리며 붙들고 있는 도구 호출 하나. */
interface PendingAsk {
  readonly form: "question" | "plan";
  readonly input: Readonly<Record<string, unknown>>;
  readonly questions: readonly AgentChatQuestion[];
  /**
   * 답을 실을 키 — 도구가 받은 **원본** 질문 텍스트다. 카드가 보여 주는 questions[].question은
   * 상한과 trim을 지난 표시용이라, 그것을 키로 쓰면 400자를 넘거나 앞뒤 공백이 있는 질문에서
   * 키가 어긋난다. 그때 라우트는 200을 돌려주고 카드는 접히는데 모델은 답을 못 받는다.
   */
  readonly answerKeys: readonly string[];
  /**
   * 계획이 상한에 잘렸다. 승인 거절은 카드가 아니라 여기서 진다 — 버튼을 감추는 것은 화면의
   * 예의일 뿐이고, 리로드하지 않은 옛 번들은 그 사실을 모른 채 승인을 보낼 수 있다.
   * 보지 못한 것을 승인할 수 없다는 규칙은 그 요청이 닿는 자리에 있어야 규칙이 된다.
   */
  readonly truncated: boolean;
  readonly settle: (permission: { behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message: string }) => void;
}

/** 사람에게 묻는 도구 호출에 돌려주는 거절 — 자식이 읽는 사실 한 줄이다. 도구 이름은 문맥에 싣지 않는다. */
const USER_QUESTIONS_OFF = "This session has no way to ask the person directly. Raise what needs deciding through the channel your instructions name, or state it in your reply.";

const JOURNAL_CAP = 2_000;
/** 유휴 채팅 런타임 자식을 회수하기까지의 기본 유휴 시간(15분). */
export const DEFAULT_CHAT_IDLE_TTL_MS = 15 * 60_000;

export interface AgentChatRegistryOptions {
  /** 유휴 런타임 자식 회수 시한(ms). `null` 또는 `<= 0`이면 자동 유휴 회수를 끈다. */
  readonly idleTtlMs?: number | null;
}

function normalizeIdleTtlMs(raw: number | null | undefined): number | null {
  if (raw === undefined) return DEFAULT_CHAT_IDLE_TTL_MS;
  if (raw === null || typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
  return raw;
}
/** 전사 쪽에 싣는 저널 줄 — 표시용(델타·큐·맥박)은 뺀다. */
const JOURNAL_PAGE_KINDS: ReadonlySet<string> = new Set(["dispatch", "text", "tool", "ask", "ask-settled", "turn-end", "command", "command-end", "job", "job-end", "error"]);
/**
 * 세션 간 메시지를 보내는 도구. 이 이름의 **top-level** 호출만 관측한다 — 서브에이전트가 부른
 * 것은 `parent_tool_use_id`를 달고 오며, 그것을 부모 세션의 발신으로 세우면 사람이 보내지 않은
 * 말이 부모 이름으로 남는다.
 */
const SESSION_MESSAGE_TOOL = "SendMessage";
/** 이 세션을 나중에 다시 깨우도록 예약하는 도구 — 성공한 호출이 있으면 그 턴은 외부 대기를 건 채 닫힌 것이다. */
const WAKE_SCHEDULING_TOOLS: ReadonlySet<string> = new Set(["ScheduleWakeup", "CronCreate"]);
/** 결말을 기다리는 발신 호출의 상한. 도구 결과는 보통 곧바로 오므로 넉넉한 창이다. */
const PENDING_SENT_MESSAGE_CAP = 64;
/**
 * 수신 줄 중복 방지 창. 같은 발신 호출이 두 번 관측되는 일은 그 호출 근처에서만 일어나므로 최근
 * 창이면 충분하다 — 저널 상한과는 별개의 값이고, 오래 산 세션에서 이 집합만 무한히 자라지 않게 한다.
 */
const RECEIVED_MESSAGE_ID_CAP = 512;
/**
 * 예약 칩이 화면에 세우는 문면의 상한. 전문은 서버가 그대로 들고 있다가 자기 차례에 보내고,
 * 브라우저로는 한 줄에 들어갈 만큼만 나간다 — 6만 자짜리 초안이 큐 스냅숏마다 소켓을 지나면
 * 예약 하나가 대화 전체보다 무거워진다.
 */
const QUEUE_PREVIEW_CHARS = 200;
/** 블록을 내지 않는 런타임의 텍스트 청크를 모으는 상한 — 원장 한 줄의 상한(`capText`)보다 넉넉하다. */
const MAX_PENDING_TEXT = 64_000;

/**
 * 예약된 지시 하나가 들고 있는 두 문면.
 *
 * `text`는 자식에게 보낼 프롬프트다 — 첨부가 있으면 호스트 절대 경로가 붙어 있다. `display`는
 * 사람이 실제로 쓴 문장이고, 화면으로 나가는 것은 이쪽뿐이다. 둘을 하나로 합치면 예약 칩이
 * 임시 파일 경로를 브라우저로 실어 보낸다.
 */
interface QueuedDispatch {
  readonly text: string;
  readonly display: string;
  readonly format?: "markdown";
  /** 함께 보낸 이미지의 미리보기 좌표. 말풍선이 썸네일을 그리는 근거이며 경로는 싣지 않는다. */
  readonly attachments: readonly ChatAttachment[];
  /** 대신 보낸 발신자. 문면이 비어도 칩이 출처로 서는 근거다. */
  readonly by?: ChatOrigin;
}

/**
 * 도는 턴에 건네 두고 자식이 집어가기를 기다리는 말 하나.
 *
 * `queueId`를 함께 드는 이유는 화면의 칩이 그 좌표로 서 있기 때문이다 — 자식이 집어갔다고
 * 말하는 순간 그 칩을 내리려면 어느 칩인지 알아야 한다.
 */
interface HostedDispatch {
  readonly queueId: string;
  readonly display: string;
  readonly format?: "markdown";
  readonly attachments: readonly ChatAttachment[];
  readonly by?: ChatOrigin;
  readonly onSettled?: (outcome: "succeeded" | "failed" | "interrupted" | "unknown") => void;
}

/** `send`가 받는 표시 문면 한 벌 — 자식에게 갈 프롬프트와 갈라서 다룬다. */
export interface ChatDispatchPresentation {
  readonly display?: string;
  /** `display` 를 마크다운으로 그린다. 자식에게 가는 `text` 와 무관한, 원장만의 형식이다. */
  readonly format?: "markdown" | "text";
  readonly attachments?: readonly ChatAttachment[];
}

const displayFormat = (presentation: ChatDispatchPresentation): { readonly format?: "markdown" } => (presentation.format === "markdown" ? { format: "markdown" } : {});

function countReplayedTurns(entries: readonly AgentChatJournalEvent[]): number {
  let count = 0;
  let turnOpen = false;
  let hasContent = false;
  for (const { event } of entries) {
    if (event.kind === "dispatch") {
      count += 1;
      turnOpen = true;
      hasContent = false;
    } else if (event.kind === "turn-start") {
      // dispatch 바로 뒤의 start는 같은 턴의 시작 좌표다. 반면 내용 뒤의 start는 transcript
      // carrier가 여는 다음 bubbleless 턴이고, 열린 턴이 없을 때의 start도 새 턴이다.
      if (!turnOpen || hasContent) count += 1;
      turnOpen = true;
      hasContent = false;
    } else if (event.kind === "text"
      || event.kind === "tool-start"
      || event.kind === "tool"
      || event.kind === "received"
      || event.kind === "ask") {
      // 상한이 턴 중간을 자르면 첫 retained 이벤트가 내용일 수 있다. 클라이언트 appendItem이
      // 만드는 bubbleless 턴과 같은 한 턴을 여기서도 센다.
      if (!turnOpen) count += 1;
      turnOpen = true;
      hasContent = true;
    } else if (event.kind === "turn-end") {
      turnOpen = false;
      hasContent = false;
    }
  }
  return count;
}

const TOOL_NAME_CAP = 500;
/**
 * 문맥 카테고리 중 **쓴 것이 아닌** 자리의 이름. vendor가 영어 고정으로 붙인다(실측).
 *
 * 이름으로 가르는 것이 취약하다는 것은 안다. 다만 vendor는 이 둘을 구조적으로 구분해 주지
 * 않으며(`isDeferred`는 다른 축이다), 매칭이 어긋나면 미터가 늘 100%를 가리켜 곧바로 눈에
 * 띈다 — 조용히 틀리는 실패가 아니다.
 */
/** 잡 id→종류. 상세 라우트의 첫 문이라 상한이 필요하지만, 잡은 도구 호출보다 훨씬 드물다. */
const JOB_KIND_CAP = 200;
/**
 * 출력 파일에서 실제로 읽어 올리는 바이트. 꼬리 상한(200줄 · 24k자)을 넉넉히 덮으면서, 몇십 MB
 * 짜리 빌드 로그가 카드 한 번 여는 것으로 서버 메모리에 통째로 올라오지 않게 막는 창이다.
 */
const JOB_TAIL_READ_BYTES = 256 * 1024;
/**
 * 서브에이전트 전사록의 창. 같은 이유로 두되 훨씬 넉넉하다 — JSONL 한 줄이 도구 결과를 통째로
 * 실어 셸 출력 한 줄보다 몇 배 무겁고(실측 표본 19줄 126KB), 창이 좁으면 발자국이 200스텝
 * 상한이 아니라 창 때문에 조용히 짧아진다.
 */
const JOB_TRANSCRIPT_READ_BYTES = 4 * 1024 * 1024;
/**
 * 모델 id는 assistant 레코드 앞쪽에 있다. 마지막 줄이 창보다 크면 256KiB 꼬리는 그 줄의
 * 뒷부분만 쥐고 JSON이 깨진다. cwd 읽기와 같이 창을 넓히되, 발자국 전사록 상한(4MiB)에서 멈춘다.
 */
const JOB_MODEL_READ_WINDOWS: readonly number[] = [256 * 1024, 1024 * 1024, JOB_TRANSCRIPT_READ_BYTES];
const AGENT_COORD_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** 세션 하나의 자식 전사록 읽기 동시성. 잡마다 곱하지 않는다. */
const WORKFLOW_READ_CONCURRENCY = 4;

interface WorkflowJobModelState {
  /** fold와 같은 그룹·cap 순서의 CLI `workflow_agent.index` 키. 키 없는 칸은 잇지 않는다. */
  keys: readonly (string | undefined)[];
  readonly idsByKey: Map<string, string>;
  readonly models: Map<string, string>;
  readonly files: Map<string, string>;
  readonly bytes: Map<string, number>;
  readonly reading: Set<string>;
}

/**
 * 잡 상세가 지나는 문. 자격증명 마스킹은 그대로고 경로만 원문으로 나간다 — 이 표면이 답하는
 * 질문이 "그 작업이 무엇을 건드렸나"이고, 접힌 좌표로는 답이 되지 않기 때문이다(제품 결정).
 */
const JOB_DETAIL_OPTIONS = (cwd: string): ChatEventMapOptions => ({ cwd, fullPaths: true });

/**
 * 파일의 마지막 `windowBytes`만 읽는다.
 *
 * 창이 파일 중간에서 시작하면 앞머리는 두 가지 의미로 깨져 있다: 줄이 잘렸고, 그 첫 바이트가
 * UTF-8 시퀀스 한가운데일 수 있다. 그래서 **바이트 수준에서** 이어짐 바이트(`10xxxxxx`)를 먼저
 * 걷어내고, 그다음 줄 경계에 맞춘다.
 *
 * 줄 맞춤에는 단서가 하나 붙는다 — 맞춰서 아무것도 남지 않으면 맞추지 않는다. 마지막 한 줄이
 * 창보다 큰 경우(큰 JSON 레코드 하나를 찍는 명령)에 개행이 창의 맨 끝에만 있거나 아예 없어서,
 * 그대로 잘라내면 화면이 **빈 꼬리**를 보인다. 잘린 줄 하나가 빈 화면보다 정직하다.
 */
const TRANSCRIPT_CWD_READ_WINDOWS: readonly number[] = [64 * 1024, 1024 * 1024, 8 * 1024 * 1024];

/** 꼬리 창의 마지막 완전한 레코드가 말하는 절대 cwd. 잘린 첫 줄과 cwd 없는 레코드는 건너뛴다. */
export function latestTranscriptCwd(text: string): string | null {
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim();
    if (!line) continue;
    try {
      const record = JSON.parse(line) as { readonly cwd?: unknown };
      if (typeof record.cwd === "string" && path.isAbsolute(record.cwd)) return record.cwd;
    } catch {
      // 창 경계에서 잘린 줄이거나 JSON이 아닌 줄 — 다음 레코드를 본다.
    }
  }
  return null;
}

/**
 * 트랜스크립트 줄을 재생 저널 이벤트로 바꾸는 상태 기계. 세션의 재개 재생과 휴면 이력 읽기가 같은 해석을 쓴다.
 *
 * `map`은 줄 하나의 해석(`chatReplayFromTranscriptLine`)이고, `emit`은 확정된 이벤트를 받는다. `at`이 없으면 그
 * 줄에 시각이 없었다는 뜻이다 — 어떤 시각으로 메울지는 호출자가 정한다. 상태(턴 묶기·운반체 접기·압축 경계
 * 보류)는 이 안에만 있고 파일·세션·SDK에는 닿지 않는다.
 */
export function createTranscriptReplayer(
  map: (line: string) => { readonly at?: number; readonly events: readonly AgentChatStreamEvent[] },
  emit: (event: AgentChatStreamEvent, at: number | undefined) => void,
): { line(raw: string): void; end(): void; turns(): number } {
  let turns = 0;
  // 재생 턴의 소요 시간은 트랜스크립트가 이미 들고 있다 — 디스패치 줄과 그 턴 마지막 줄의
  // 시각 차이다. 이것이 없으면 접힘 줄이 과거 턴에서만 시간을 잃는다.
  let turnAt: number | null = null;
  let lastAt: number | null = null;
  // 재생이 지금 턴 안에 있는가. `turnAt`은 시각이 없는 줄에서 null이라 그것만으로는 가를 수 없다.
  let inReplayedTurn = false;
  const closeReplayedTurn = (): void => {
    if (turnAt !== null && lastAt !== null && lastAt > turnAt) {
      emit({ kind: "turn-end", ok: true, durationMs: lastAt - turnAt }, lastAt);
    }
    turnAt = null;
    lastAt = null;
    inReplayedTurn = false;
  };
  // 사람 발화로는 서지 않지만 모델을 깨우는 주입 운반체는 말풍선 없는 여는 이벤트로 온다.
  // 그것을 곧바로 발행하지 않고 붙잡아 두는 이유는 두 가지다.
  //   1) 한 번의 주입이 여러 줄로 온다(슬래시 명령은 command-message·command-name·
  //      local-command-stdout이 잇따른다). 줄마다 턴을 열면 한 지시가 턴 서넛으로 쪼개진다.
  //   2) 뒤에 아무 내용도 따라오지 않는 운반체가 있다. 그 자리에 턴을 세우면 화면에는 아무것도
  //      그려지지 않으면서 "이전 턴 N개 재생됨"의 N만 늘어난다.
  // 그래서 여는 이벤트는 **실제 내용이 뒤따를 때** 비로소 발행하고, 연달아 온 운반체는 하나로
  // 접는다. 접힌 턴의 시작 시각은 묶음의 첫 줄이다 — 소요 시간은 그 지점부터 재는 것이 옳다.
  let pendingOpenAt: number | null | undefined;
  const openPendingTurn = (): void => {
    if (pendingOpenAt === undefined) return;
    const at = pendingOpenAt;
    pendingOpenAt = undefined;
    closeReplayedTurn();
    turns += 1;
    turnAt = at;
    inReplayedTurn = true;
    emit(at === null ? { kind: "turn-start" } : { kind: "turn-start", at }, at ?? undefined);
  };
  // 압축 경계는 붙잡아 두었다가 다음 줄을 보고 자리를 정한다. 같은 턴의 내용이 뒤따르면 그 턴 안에서
  // 일어난 압축이고(라이브의 `inTurn: true`와 같다), 새 턴이 열리거나 파일이 끝나면 턴 사이의 독립 줄이다.
  // 경계는 턴을 열지 않고 턴의 끝 시각도 늘리지 않는다 — 그러면 재생 턴 수와 소요 시간이 경계 하나로 바뀐다.
  // `/compact`는 운반체 줄에 둘러싸여 오므로 늘 독립 줄로 선다.
  let heldCompaction: { readonly event: Extract<AgentChatStreamEvent, { kind: "command-end" }>; readonly at: number | undefined } | null = null;
  const flushCompaction = (inTurn: boolean): void => {
    const held = heldCompaction;
    if (!held) return;
    heldCompaction = null;
    if (inTurn) {
      openPendingTurn();
    } else {
      // 앞 턴을 먼저 닫는다. 결말이 독립 줄 뒤에 오면 화면은 그것을 그 줄의 결말로 읽는다.
      closeReplayedTurn();
    }
    emit({ ...held.event, inTurn: inTurn && inReplayedTurn }, held.at);
  };
  return {
    line(line) {
      if (line.trim().length === 0) return;
      const mapped = map(line);
      const boundary = mapped.events.length === 1 && mapped.events[0]!.kind === "command-end" ? mapped.events[0]! : null;
      if (boundary?.kind === "command-end") {
        flushCompaction(false);
        heldCompaction = { event: boundary, at: mapped.at };
        return;
      }
      if (heldCompaction && mapped.events.length > 0) {
        const opens = mapped.events[0]!.kind === "dispatch" || mapped.events[0]!.kind === "turn-start";
        flushCompaction(!opens);
      }
      for (const event of mapped.events) {
        if (event.kind === "turn-start") {
          // 묶음의 첫 줄만 시작 시각으로 남긴다.
          if (pendingOpenAt === undefined) pendingOpenAt = mapped.at ?? null;
          continue;
        }
        if (event.kind === "dispatch") {
          // 사람이 친 지시가 왔다 — 앞의 운반체는 응답을 부르지 못한 채 끝났으므로 버린다.
          pendingOpenAt = undefined;
          closeReplayedTurn();
          turns += 1;
          turnAt = mapped.at ?? null;
          inReplayedTurn = true;
        } else {
          openPendingTurn();
        }
        emit(event, mapped.at);
      }
      // 붙잡아 둔 운반체는 아직 턴이 아니다 — 그 줄의 시각으로 앞 턴의 끝을 늘리지 않는다.
      if (mapped.events.length > 0 && mapped.at !== undefined && pendingOpenAt === undefined) lastAt = mapped.at;
    },
    end() {
      flushCompaction(false);
      closeReplayedTurn();
    },
    turns: () => turns,
  };
}

/** 그룹 대화 리듀서가 읽는 저널 종류. 도구는 세션 간 메시지와 목표 message 도구, 그리고 그 결과만 남는다. */
const HISTORY_EVENT_KINDS: ReadonlySet<string> = new Set(["dispatch", "turn-inject", "text", "turn-end"]);

/** 재생의 신원 보정은 읽기 전용이다 — 라이브 발신 관측·수신 전달·턴 발신 기록을 건드리지 않는다. */
async function resolveReplayRecipients(
  line: string,
  resolve: AgentChatSessionSeed["resolveSessionMessageRecipient"],
  recipients: Map<string, string>,
): Promise<void> {
  if (!resolve) return;
  let message: { readonly type?: unknown; readonly parent_tool_use_id?: unknown; readonly message?: unknown };
  try { message = JSON.parse(line) as typeof message; } catch { return; }
  if (!message || message.type !== "assistant" || message["parent_tool_use_id"] != null) return;
  const content = (message as { readonly message?: { readonly content?: unknown } }).message?.content;
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const { type, name, id, input } = block as { readonly type?: unknown; readonly name?: unknown; readonly id?: unknown; readonly input?: unknown };
    if (type !== "tool_use" || name !== SESSION_MESSAGE_TOOL || typeof id !== "string" || !id) continue;
    if (!input || typeof input !== "object" || Array.isArray(input)) continue;
    const { to, message: text } = input as { readonly to?: unknown; readonly message?: unknown };
    if (typeof to !== "string" || !to || typeof text !== "string" || !text.trim()) continue;
    // 재생 시점의 소켓 소유자는 발신 당시 수신자가 아니다 — 주소는 원문으로 남긴다.
    if (to.startsWith("uds:")) continue;
    try {
      const recipient = await resolve(to);
      if (recipient) recipients.set(id, recipient);
    } catch {
      // 읽을 수 없는 등록은 원문 대상으로 남는다 — 재생 자체를 막지 않는다.
    }
    if (recipients.size > PENDING_SENT_MESSAGE_CAP) {
      const oldest = recipients.keys().next();
      if (!oldest.done) recipients.delete(oldest.value);
    }
  }
}

function withReplayRecipient(event: AgentChatStreamEvent, recipients: Map<string, string>): AgentChatStreamEvent {
  if (event.kind !== "tool-result") return event;
  const recipientObjectiveId = recipients.get(event.id);
  recipients.delete(event.id);
  return recipientObjectiveId ? { ...event, recipientObjectiveId } : event;
}

/**
 * 휴면 세션의 지난 대화를 트랜스크립트에서 읽기 전용으로 투영한다 — 재개 재생과 같은 해석
 * (`chatReplayFromTranscriptLine` + `createTranscriptReplayer`)으로, 세션·SDK·자식 프로세스를 세우지 않고.
 *
 * 그룹 대화가 쓰는 줄만 남기고(다른 도구의 입출력은 바이트의 대부분인데 그 화면에 쓰이지 않는다) 마지막 `limit`
 * 줄만 링으로 쥔다. 파일이 `maxBytes`보다 크면 꼬리만 줄 단위로 흘려 읽는다. 시각이 없는 줄은 시각 없이 둔다 —
 * 과거를 지금 시각으로 꾸미지 않는다. 읽지 못하면 `null`이다.
 */
export async function readTranscriptHistory(
  transcriptPath: string,
  options: { readonly cwd?: string; readonly limit: number; readonly maxBytes: number; readonly resolveSessionMessageRecipient?: AgentChatSessionSeed["resolveSessionMessageRecipient"] },
): Promise<{ readonly entries: readonly AgentChatJournalEvent[]; readonly truncated: boolean } | null> {
  const stat = await fs.stat(transcriptPath).catch(() => null);
  if (!stat?.isFile()) return null;
  const start = Math.max(0, stat.size - options.maxBytes);
  const toolNames = new Map<string, string>();
  const recipients = new Map<string, string>();
  const ring: AgentChatJournalEvent[] = [];
  let seq = 0;
  let overflow = false;
  const keep = (raw: AgentChatStreamEvent, at: number | undefined): void => {
    const event = withReplayRecipient(raw, recipients);
    if (event.kind === "tool") {
      if ((event.name !== SESSION_MESSAGE_TOOL && (typeof event.name !== "string" || !OBJECTIVE_MESSAGE_TOOLS.has(event.name))) || event.id === undefined) return;
      toolNames.set(event.id, event.name);
    } else if (event.kind === "tool-result") {
      if (!toolNames.has(event.id)) return;
    } else if (!HISTORY_EVENT_KINDS.has(event.kind)) {
      return;
    }
    seq += 1;
    ring.push(at === undefined ? { seq, event } : { seq, at, event });
    // 매 줄 shift하지 않는다 — 두 배가 차면 한 번에 앞을 잘라 낸다.
    if (ring.length >= options.limit * 2) { ring.splice(0, ring.length - options.limit); overflow = true; }
  };
  const replayer = createTranscriptReplayer((line) => chatReplayFromTranscriptLine(line, { ...(options.cwd ? { cwd: options.cwd } : {}), toolNames }), keep);
  const stream = createReadStream(transcriptPath, { encoding: "utf8", start });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let first = start > 0;
  try {
    for await (const line of lines) {
      // 꼬리부터 읽으면 첫 줄은 반쪽이다.
      if (first) { first = false; continue; }
      await resolveReplayRecipients(line, options.resolveSessionMessageRecipient, recipients);
      replayer.line(line);
    }
  } catch {
    return null;
  } finally {
    lines.close();
    stream.destroy();
  }
  replayer.end();
  const entries = ring.length > options.limit ? ring.slice(-options.limit) : ring;
  return { entries, truncated: overflow || ring.length > options.limit || start > 0 };
}

async function readFileTail(file: string, windowBytes: number): Promise<{ readonly text: string; readonly headCut: boolean } | null> {
  const handle = await fs.open(file, "r").catch(() => null);
  if (handle === null) return null;
  try {
    const stat = await handle.stat();
    const start = Math.max(0, stat.size - windowBytes);
    const length = stat.size - start;
    if (length <= 0) return { text: "", headCut: false };
    const buffer = Buffer.alloc(length);
    const read = await handle.read(buffer, 0, length, start);
    let slice = buffer.subarray(0, read.bytesRead);
    if (start > 0) {
      let at = 0;
      while (at < slice.length && (slice[at]! & 0xC0) === 0x80) at += 1;
      slice = slice.subarray(at);
      const firstBreak = slice.indexOf(0x0A);
      if (firstBreak >= 0 && firstBreak + 1 < slice.length) slice = slice.subarray(firstBreak + 1);
    }
    return { text: slice.toString("utf8"), headCut: start > 0 };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * 닫힌 턴 뒤에 이 이벤트가 오면 모델이 다시 말하기 시작한 것이다. 잡 이벤트는 여기 들지 않는다 —
 * 백그라운드 맥박은 턴이 닫힌 뒤에도 계속 흐르는 것이 정상이고, 그것으로 턴을 열면 아무 말도
 * 없는 빈 턴이 선다.
 */

/**
 * 모델·강도 변경을 거절한 원 예외를 옮긴다 — 문자열을 자르지 않고 스택(호스트 경로)은 싣지 않는다. SDK 가 붙이는 분류·종료 좌표를 함께 싣고,
 * 문장에서는 자격 증명 모양만 치환한다(SDK 는 control 응답 오류를 마스킹 없이 넘기고, Gateway 는 공급자 본문을 그대로 중계한다).
 */
function coordinatesFailureCause(error: unknown): import("@fleet-console/protocol/features/execution/shared/control").ConsoleCoordinatesFailureCause {
  if (!(error instanceof Error)) return { message: maskSecrets(String(error)) };
  const tagged = error as { readonly code?: unknown; readonly errorClass?: unknown; readonly exitCode?: unknown; readonly signal?: unknown };
  const code = tagged.code;
  return {
    message: maskSecrets(error.message), ...(error.name ? { name: error.name } : {}),
    ...(typeof code === "string" || typeof code === "number" ? { code: String(code) } : {}),
    ...(typeof tagged.errorClass === "string" ? { errorClass: tagged.errorClass } : {}),
    ...(typeof tagged.exitCode === "number" ? { exitCode: tagged.exitCode } : {}),
    ...(typeof tagged.signal === "string" ? { signal: tagged.signal } : {}),
  };
}

function opensChatTurn(event: AgentChatStreamEvent): boolean {
  return event.kind === "text" || event.kind === "text-delta" || event.kind === "tool" || event.kind === "tool-start";
}

class AgentChatSession {
  readonly objectiveId: string;
  private readonly seed: AgentChatSessionSeed;
  private readonly createSdk: CreateChatSdk;
  /** admiral이 확정한 이 세션의 좌표. 세션당 한 번 받아 두고 dispose에서 반납한다. */
  private claudeSession: ClaudeSessionHandle | null = null;
  private claudeSessionFlight: Promise<ClaudeSessionHandle> | null = null;
  /**
   * Fleet MCP 좌표. 세션당 한 번 발급하고 dispose에서 되돌린다 — 턴마다 발급하면 반납되지 않은
   * 토큰이 턴 수만큼 쌓인다.
   */
  private fleetMcpServers: readonly ServedMcpServer[] | null = null;
  private fleetMcpFlight: Promise<readonly ServedMcpServer[]> | null = null;
  /**
   * resume 좌표는 트랜스크립트 파일명이 말하는 세션 id다 — 캡처 id는 드리프트할 수 있다.
   * `fresh`는 아직 세션이 없으므로 null로 출발하고, 첫 SDK 메시지의 session_id가 이 자리를 채운다.
   */
  private latestSessionId: string | null;
  /** `latestSessionId`를 낸 런타임. */
  private latestRuntime: RuntimeId = "claude";
  /** 이 프로세스가 이 대화의 지난 기록을 이미 원장에 세웠다 — 다시 열 때 기록을 다시 받지 않는다. */
  private historyShown = false;
  /** 런타임이 되돌려 준 지난 기록을 원장에 세우는 중인 상태. */
  private history: { replay: ReturnType<typeof createRuntimeHistoryReplay>; done: () => void } | null = null;
  /** 이미 Objective에 심은 세션 id. 같은 좌표를 매 턴 다시 심지 않기 위한 축이다. */
  private reportedSessionId: string | null = null;
  /** 마지막으로 알린 자식 cwd. 실행 cwd로 출발하므로 같은 자리는 다시 알리지 않는다. */
  private reportedCwd: string;
  /** SDK 관측 이후 늦게 끝난 transcript 읽기가 이전 위치를 되살리지 못하게 한다. */
  private cwdObservationRevision = 0;
  /** 날고 있는 좌표 심기. 리더가 메시지마다 이 자리를 지나므로 겹치지 않게 붙든다. */
  private syncFlight: Promise<void> | null = null;
  /** 그 비행 중에 들어온 요청이 있었다. 착지 후 좌표가 아직 남아 있으면 한 번 더 간다. */
  private syncDirty = false;
  private journal: AgentChatJournalEvent[] = [];
  private seq = 0;
  private readonly listeners = new Set<(event: AgentChatJournalEvent) => void>();
  private turnFlight: Promise<void> = Promise.resolve();
  private pendingTurns = 0;
  /**
   * 아직 자기 차례가 오지 않은 예약 지시(좌표 → 전문). 취소가 닿는 자리이며, 자기 차례에
   * 이 맵에서 사라지는 것이 곧 "시작했다"는 뜻이다 — 시작한 턴은 더 이상 취소가 아니라 중지의
   * 몫이므로 두 문이 같은 지시를 두고 겹치지 않는다.
   */
  private readonly queuedDispatches = new Map<string, QueuedDispatch>();
  private queueSeq = 0;
  /**
   * 이미 자식에게 건넨 말(자식의 좌표 → 이 세션의 좌표와 표시 문면).
   *
   * `queuedDispatches`와 다른 맵인 이유는 **누가 붙들고 있는가**가 다르기 때문이다. 저쪽은
   * 아직 우리 손에 있어 취소가 닿지만, 이쪽은 이미 건네서 돌려받을 수 없다 — 자식의
   * `command_lifecycle`만이 그 말이 어디에 있는지 말해 준다. 두 맵을 합치면 취소 버튼이
   * 돌려받을 수 없는 말 위에도 서게 된다.
   */
  private readonly hostedDispatches = new Map<string, HostedDispatch>();
  /**
   * 아직 결말을 못 본 세션 간 메시지 호출(tool_use id → 보낼 곳과 본문).
   *
   * 호출만으로 수신 줄을 세우지 않는 이유는 실패가 조용하기 때문이다 — 이름이 틀렸거나 상대가
   * 없으면 도구는 오류를 돌려주는데, 그때 이미 세운 줄은 오지 않은 말을 받은 것으로 보인다.
   */
  private readonly pendingSentMessages = new Map<string, { readonly to: string; readonly text: string }>();
  /** 이미 원장에 세운 수신 줄의 좌표. 같은 호출이 두 번 관측돼도 줄은 하나다. */
  private readonly receivedMessageIds = new Set<string>();
  /** 트랜스크립트에서 이미 알린 peer 메시지(msg_id). 이 세션 객체가 선 뒤에 닿은 것만 알린다. */
  /** 열린 턴에서 결과까지 성공한 세션 간 메시지의 받는 이름 — 턴이 열릴 때 비운다. */
  private turnSentTo: string[] = [];
  /** 열린 턴이 사람이 입력창에서 보낸 말로 열렸다. */
  private turnByPerson = false;
  /** 열린 턴에서 결과를 기다리는 깨움 예약 호출(tool_use id). */
  private readonly pendingWakeCalls = new Set<string>();
  /** 열린 턴에서 깨움 예약이 성공했다. */
  private turnScheduledWake = false;
  /** 이번 턴을 닫는 SDK result 의 원문 그대로 — 원장의 표시 상한을 지나지 않는다. */
  private turnRawAnswer: string | undefined;
  /** 마지막으로 닫힌 턴의 보고와 그 `turn-end` 줄의 seq — 관측(`readConsoleOutput`)이 종료 이벤트와 같은 값을 말하게 한다. */
  private endedTurnReport: { readonly seq: number; readonly report: import("@fleet-console/protocol/features/execution/shared/control").ConsoleTurnReport } | undefined;
  private disposed = false;
  /**
   * 이 세션이 붙들고 있는 자식. 턴마다 세우고 접는 것이 아니라 **Objective이 열려 있는 동안**
   * 살아 있으며, 그 수명이 곧 백그라운드 작업의 수명이다 — 턴 단위 실행은 vendor가 single-turn으로
   * 보고 자식의 입력을 닫아, Claude Code의 wind-down이 백그라운드 셸을 유예 뒤 kill한다.
   */
  private session: RuntimeSession | null = null;
  private sessionFlight: Promise<RuntimeSession> | null = null;
  /** 세션이 접히면 여는 중인 자식도 접는다. */
  private readonly lifetime = new AbortController();
  /** 원장을 정산한 자식 — 같은 자식의 두 번째 정산(늦게 끝난 리더)은 닫기만 한다. */
  private readonly retiredSessions = new WeakSet<RuntimeSession>();
  /** 이미 화면에 세운 지난 런타임 좌표. */
  private readonly replayedRuntimeSessions = new WeakSet<object>();
  /**
   * 블록 전체를 따로 내지 않는 런타임의 텍스트 청크. 도구·결말 경계에서 원장의 `text` 한 줄로 낸다 — 블록을 내는 런타임
   * (`complete-text`)이면 비어 있다.
   */
  private pendingText = "";
  /** 자식이 물어 와 답을 기다리는 권한 요청 — 런타임이 그 요청을 거두면 대기 중인 카드도 접는다. */
  private readonly permissionAborts = new Map<string, AbortController>();
  /**
   * 자식이 받아 주는 것들의 목록. 세션이 열린 **직후 한 번만** 읽는다.
   *
   * 폴링하지 않는 이유는 두 가지다. 첫째, 이 목록은 자식의 수명 동안 움직이지 않는다 —
   * 스킬·플러그인이 다시 읽히는 사건은 이 세션을 접고 여는 사건이다. 둘째, 턴이 도는 동안에는
   * control 채널이 닫혀 물어도 `null`만 온다(`getContextUsage`와 같은 벽). 그래서 채널이 확실히
   * 열려 있는 유일한 창 — 열자마자, 첫 턴 전 — 에 한 번 읽고 그 값을 계속 쓴다.
   */
  /**
   * 두 축을 **따로** 들고 있는다. `null`은 "아직 읽지 못했다"이고, 빈 배열은 "물어봤는데 없다"다.
   *
   * 한 객체로 합쳐 두 축을 함께 세우면 한쪽의 일시적 실패가 다른 쪽까지 끌고 들어간다: 계약상
   * `null`인 응답을 `[]`로 접어 캐시하면 그 세션 내내 덱이 빈 채로 굳고 다시 물어볼 계기도 없다.
   * 따로 들면 실패한 축만 다음 읽기에서 재시도되고, 성공한 축은 그동안에도 제 몫을 한다.
   *
   * 둘 다 채워질 때까지 기다리지 않는 이유도 계약이다: `supportedAgents`가 없는 SDK 빌드는
   * 그 축이 **영구히** `null`이라, 둘을 요구하면 그런 빌드에서 덱이 영영 서지 않는다.
   */
  private rawCommands: readonly RuntimeCommand[] | null = null;
  private rawAgents: readonly RuntimeAgent[] | null = null;
  /** 지금 목록이 명령·스킬을 가르는 정보와 함께 왔는가(`skill-catalog`). */
  private catalogClassified = true;
  private catalogFlight: Promise<void> | null = null;
  /**
   * 지금까지 스킬로 확인된 이름들. `supportedCommands()`는 내장 명령과 스킬을 한 레코드 타입으로
   * 섞어 주고 카테고리 필드가 없으므로, 이 집합이 둘을 가르는 유일한 근거다.
   *
   * **두 출처의 합집합**이며 덮어쓰지 않고 쌓는다 — 실측(2026-08-29)에서 둘은 서로를 포함하지
   * 않았다: `reloadSkills()`는 grill-me·doctor·debug를 빼먹고, init은 delegation·eli5·review를
   * 빼먹는다. 어느 한쪽만 믿으면 그쪽이 놓친 스킬이 명령 칸에 선다.
   *
   * 비어 있으면 전부 명령으로 선다 — 틀린 카테고리보다 한 카테고리가 낫다.
   */
  private skillNames: Set<string> = new Set();
  /** 이 세션의 init에서 Fleet 플러그인 적재를 이미 판정했는가. 세션당 한 번만 알린다. */
  /** 세션 스트림을 소진하는 리더. dispose가 착지를 기다리는 자리다. */
  private readerDone: Promise<void> | null = null;
  /**
   * 지금 화면에 열려 있는 턴이 있는가.
   *
   * 스트림이 턴마다 끝나지 않으므로 이 축이 필요하다. 여는 자리는 둘 — 사용자가 보낸 디스패치와,
   * 백그라운드 작업이 끝나 자식이 모델을 다시 깨운 뒤 흐르기 시작한 내용이다. 닫는 자리는 `result`
   * 하나이고, 중지도 여기를 닫는다.
   */
  private turnOpen = false;
  /** 열린 턴에서 지금 하는 일의 계열을 접어 보고한다. 보고할 곳이 없으면 null. */
  private readonly stepReporter: ChatStepReporter | null;
  /**
   * 지금 도는 정비 명령. 값이 있으면 이 왕복은 턴이 아니라 원장의 정비 줄로 그려지고,
   * 자식이 흘리는 조각들은 턴 내용이 아니라 그 줄의 진행·결말로 읽힌다.
   */
  private commandLane: {
    readonly name: string;
    readonly claudeSessionBefore?: string | null;
    /**
     * 자식이 먼저 말한 결말(압축 경계·압축 실패). **여기 보관하고 즉시 닫지 않는다.**
     *
     * 닫으면 `awaitingTurn`이 풀려 다음 디스패치가 곧바로 시작하는데, 이 명령의 `result`는
     * 그 뒤에 온다(실측: 경계가 result보다 앞선다). 그러면 늦은 result가 `commandLane === null`
     * 상태로 들어와 **방금 열린 사용자 턴**을 닫아, 그 턴의 진짜 답이 떨어져 나가거나 남의
     * 턴에 붙는다. 턴이 자기 result를 기다리는 것과 같은 규율을 이 레인도 진다.
     */
    pendingEnd?: {
      readonly ok: boolean;
      readonly summary?: string;
      readonly compact?: AgentChatCompactResult;
    };
  } | null = null;
  /** 이 세션이 연 누적 턴 수. 저널이 앞을 버려도 재접속 receipt가 비교할 단조 좌표다. */
  private observedTurns = 0;
  /** 열린 턴의 완주를 기다리는 디스패치. 턴이 닫히면 풀린다. */
  private awaitingTurn: (() => void) | null = null;
  /**
   * 열린 턴이 닫히기를 기다리는 디스패치들.
   *
   * 자식이 백그라운드 완료로 스스로 깨어나 연 턴은 아무도 기다리지 않는다. 그 창에 사용자
   * 메시지가 들어오면 자기 턴을 세우지 못한 채 남의 결말에 실려 나가므로, 여기서 줄을 세운다.
   */
  private readonly turnCloseWaiters = new Set<() => void>();
  /**
   * 중지한 턴이 아직 자기 `result`를 내지 않았다.
   *
   * 자식은 중단을 받아도 그 턴의 결말을 **반드시** 낸다(실측: `interrupt()` 뒤 2ms에
   * `error_during_execution`). 그것은 이미 닫은 턴의 것이므로 새 턴의 결말로 읽으면 안 되고,
   * 그 사이에 들어온 디스패치는 그 한 건이 지나갈 때까지 기다린다.
   */
  private settlingStoppedTurn = false;
  /**
   * 지금 열린 턴의 프롬프트가 자식에 실제로 닿았는가.
   *
   * 닿지 않은 턴에는 자식이 낼 결말도 없다 — 세션을 여는 동안(자식 spawn·플러그인·MCP 발급은
   * 몇 초가 걸린다) 사용자가 중지하면 그 턴은 자식이 존재조차 모른 채 닫힌다. 그때 결말을
   * 기다리기 시작하면 오지 않을 것을 기다리며 세션이 영구히 막힌다.
   */
  private turnReachedChild = false;
  /**
   * 지금 살아 있다고 알려진 잡. 세션이 끊기면 이 잡들은 자식과 함께 사라지므로, 원장에 "도는 중"
   * 으로 남겨 두지 않고 거둬진 것으로 닫는다 — 화면이 없는 작업을 기다리게 두지 않기 위해서다.
   */
  private readonly liveJobs = new Set<string>();
  /**
   * 이미 결말을 낸 잡. 이름 붙은 에이전트는 다음 지시를 기다리며 세션에 상주하므로, 자기 결말을 낸
   * 뒤에도 살아 있는 작업 목록에 계속 실려 온다(PTY 쪽 hook payload에서 실측된 것과 같은 registry다).
   * 그 항목을 목록에 있다는 이유로 다시 살아 있는 작업으로 읽으면, 이 축에는 시한이 없으므로 세션이
   * 끝날 때까지 유휴·입력 대기 전이가 통째로 막힌다. 기억은 목록이 지워 준다 — 더 이상 실리지 않는
   * id는 registry에서 사라진 것이므로 버린다.
   */
  private readonly settledJobs = new Set<string>();
  /**
   * 중지 세대. 중지는 도는 턴 하나가 아니라 **그 시점의 큐 전체**를 끊어야 한다 — 큐에 밀려
   * 있던 턴이 중지 직후 태연히 시작하면, 사용자가 멈춘 것은 화면에서 멈추지 않는다. 각 턴은
   * 자기가 큐에 들어간 세대를 기억하고, 세대가 어긋나면 시작하지 않거나 중지된 것으로 닫힌다.
   */
  private stopEpoch = 0;
  /**
   * tool_use id → 도구 이름. 결과 블록은 자기가 어떤 도구의 결말인지 모르는데, 무엇을 요약해도
   * 되는지는 도구가 정한다(읽기·쓰기 계열의 성공 결과는 내용이라 싣지 않는다). 긴 세션에서
   * 무한히 자라지 않게 상한을 두고 오래된 것부터 버린다 — 결과는 호출 직후에 오므로 잃을 게 없다.
   */
  private readonly toolNames = new Map<string, string>();
  /**
   * tool_use id → 그 도구 입력이 실어 온 `description`. 잡 제목의 원본이다.
   *
   * 알림(`task_started`)도 같은 문장을 싣고 오지만 그것은 자식이 자기 태스크 레코드에서 다시
   * 꺼낸 사본이고, Windows 한국어 환경에서 그 사본만 CJK가 깨진 채 도착하는 것이 보고됐다
   * (2026-08-27). 모델이 쓴 문장 자체는 이 스트림의 assistant 줄에 이미 흘렀으므로 여기서
   * 붙잡아 둔다 — 도구 호출은 언제나 그것이 낳은 잡보다 먼저 온다.
   *
   * `toolNames`와 같은 상한·같은 퇴장 규칙을 쓴다. 잡은 자기를 낳은 호출 직후에 서므로 오래된
   * 항목을 버려서 잃는 제목은 없다.
   */
  private readonly toolTitles = new Map<string, string>();
  /** 잡 id → 종류. 상세를 어디서 읽을지 정하고, 동시에 상세 라우트가 받는 좌표의 화이트리스트다. */
  private readonly jobKinds = new Map<string, AgentChatJobKind>();
  /**
   * 잡 id → 그 작업이 출력을 남긴 파일. `task_notification.output_file`이 알려 주는 절대 경로다.
   *
   * 이벤트에 싣지 않고 여기 두는 이유는 두 가지다. 하나는 보안 — 호스트 절대 경로는 브라우저
   * DTO에 실리지 않는다. 다른 하나는 정확성 — 이 경로는 세션마다 다른 임시 뿌리 아래에 있어
   * (실측: config dir이 아니라 CLI의 temp 뿌리) 우리가 재구성할 수 있는 값이 아니다.
   */
  private readonly jobOutputs = new Map<string, string>();
  /**
   * 워크플로 잡 하나의 실제 모델 상태. 잡 id가 주인이라 에이전트 수가 JOB_KIND_CAP을 넘어도
   * 같은 잡의 칸을 밀어내지 않고, 원장에 그 잡이 더 이상 없으면 함께 버린다.
   */
  private readonly workflowJobs = new Map<string, WorkflowJobModelState>();
  private workflowReadsActive = 0;
  private readonly workflowReadWaiters: Array<() => void> = [];
  /** `subagents/workflows` 한 번의 목록. 에이전트마다 readdir하지 않는다. */
  private workflowRunListing: { readonly root: string; readonly names: readonly string[] } | null = null;
  /**
   * 답을 기다리는 도구 호출들. 만료는 두지 않는다(제품 결정) — 사용자가 답하거나 물릴 때까지,
   * 아니면 턴이 끊길 때까지 산다. 그래서 이 맵을 비우는 자리는 셋뿐이다: answer(), 턴 중단,
   * dispose(). 어느 경로로도 비워지지 않으면 SDK는 무기한 멈춘다(권한 요청에 park deadline이 없다).
   */
  private readonly pendingAsks = new Map<string, PendingAsk>();
  /**
   * 문맥 스냅숏의 세대. 턴마다 하나씩 오르며, 늦게 도착한 응답이 자기 턴의 것인지 가른다 —
   * 답은 턴이 끝난 뒤에 오므로(실측), 그 사이 새 턴이 시작했다면 그 값은 남의 턴 자리에 앉는다.
   */
  private contextGeneration = 0;
  /**
   * control 요청이 하나 떠 있는가.
   *
   * 겹쳐 던지면 자식이 직렬로 처리한다 — 실측하면 요청 하나에 약 30초가 들고, 셋을 던진 마지막
   * 답은 100초 뒤에 왔다. 그래서 앞선 요청이 살아 있는 동안에는 새로 던지지 않는다. 놓친 창은
   * 다음 경계(턴 시작·턴 종료)가 다시 얻는다.
   */
  private contextInFlight = false;
  /** 턴이 도는 동안 흘러간 라이브 총량. 턴 경계에서 비운다. */
  private liveContextTotal: number | null = null;
  /** 가장 최근에 안 문맥 점유(실제 창 기준). 창이 작은 모델로 내려가는 변경을 막는 근거다. */
  private lastContextTotal: number | null = null;
  /**
   * 이 세션이 지금 도는 모델·강도. 시드에서 시작하고 사용자가 채팅 중에 바꾸면 갈아 끼운다.
   * 자식에 적용한 뒤에만 바뀐다 — 적용 전에 바꾸면 계기의 창과 payload가 자식보다 앞서 간다.
   */
  private coordinates: ChatCoordinates;
  /** 턴이 도는 동안 고른 좌표. 그 턴이 닫히는 경계에서 적용된다. */
  private pendingCoordinates: ChatCoordinates | null = null;
  /** 좌표를 자식에 적용하는 중. 다음 디스패치는 이것이 끝난 뒤에 자식에게 간다. */
  private coordinateFlight: Promise<boolean> | null = null;
  /** 지금 자식에 적용 중인 좌표. 이미 자식에게 건넨 예약은 거둘 수 없다. */
  private applyingCoordinates: ChatCoordinates | null = null;
  private forgetCoordinatesRefusal(): void {
    this.coordinatesRefusal = null;
  }
  /** 자식이 마지막으로 거절한 좌표와 그 원 예외. 그 좌표를 곧바로 적용하려던 호출자가 실패 사유로 돌려준다. */
  private coordinatesRefusal: { readonly target: ChatCoordinates; readonly cause: import("@fleet-console/protocol/features/execution/shared/control").ConsoleCoordinatesFailureCause } | null = null;
  private readonly idleTtlMs: number | null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** 유휴 회수로 의도적으로 닫는 중인 자식. readSession은 오류를 남기지 않고 종료한다. */
  private readonly idleClosingSessions = new WeakSet<RuntimeSession>();
  /** 유휴 회수 닫기가 착지할 때까지의 비행. 새 ensureSession·dispose는 이것이 끝난 뒤 진행한다. */
  private childCloseFlight: Promise<void> | null = null;
  /** 라이브 Claude 자식별 호스트 발급 Codex 슬롯(자식 수명 내내 단일 선택만 고정). */
  private readonly sessionSlots = new WeakMap<RuntimeSession, CodexExecutionSlot>();
  /** 현재 열린 턴에 고정된 Codex 선택(자식 종료 뒤에도 closeTurn에서 실패 복구용으로 보존). */
  private activeTurnCodexSelection: CodexPinnedSelection | null = null;
  /** 직전 실패 턴의 종료 revision과 Codex 선택 — 지휘관 1회 자동 복구 재시도만 승계한다. */
  private lastFailedTurnCodex: { readonly revision: number; readonly selection: CodexPinnedSelection } | null = null;
  /** `armRecoveryRetry`로 무장된 지휘관 1회 복구 전송. 동기 `send()`가 일치할 때만 1회 소비한다. */
  private armedRecoveryRetry: {
    readonly token: string;
    readonly revision: number;
    readonly text: string;
    readonly selection: CodexPinnedSelection;
  } | null = null;
  /** 유휴 중 백그라운드 작업이 끝나 자식이 결과를 보고하려 스스로 깨어날 수 있는 1회 창. */
  private pendingBackgroundWake = false;
  /** 선택 변경으로 자식을 교체하기 전 진행 중인 백그라운드 작업 종료를 기다리는 대기자. */
  private readonly backgroundJobWaiters = new Set<() => void>();
  /** 이 세션 인스턴스의 라이브 Claude 자식에서 실제로 관측한 최신 세션 id. */
  private observedClaudeSessionId: string | null = null;
  /** `/clear`로 문맥이 비워진 뒤 아직 새 Claude 전사록이 확인되지 않은 상태. 이전 좌표로 되돌아가지 않게 막는다. */
  private contextCleared = false;

  constructor(objectiveId: string, seed: AgentChatSessionSeed, createSdk: CreateChatSdk, idleTtlMs: number | null = DEFAULT_CHAT_IDLE_TTL_MS) {
    this.objectiveId = objectiveId;
    this.seed = seed;
    this.createSdk = createSdk;
    this.idleTtlMs = idleTtlMs;
    this.stepReporter = seed.reportStep ? createChatStepReporter(seed.reportStep) : null;
    this.coordinates = {
      model: seed.model,
      launchEffort: seed.effort ?? null,
      ...(seed.effort ? { effort: seed.effort } : {}),
      ...(seed.contextWindow === undefined ? {} : { contextWindow: seed.contextWindow }),
    };
    this.reportedCwd = seed.cwd;
    this.latestSessionId = seed.origin.kind === "resume"
      ? path.basename(seed.origin.transcriptPath, ".jsonl")
      : null;
    // 전사록이 아닌 기록은 첫 재생이 끝날 때 세운다(`replayTranscript`).
    this.historyShown = seed.origin.kind === "resume" || seed.savedSession === undefined;
    if (this.latestSessionId === null && seed.savedSession) {
      // 이미 Objective에 적힌 좌표다 — 같은 좌표를 다시 적지 않는다.
      this.latestSessionId = seed.savedSession.id;
      this.latestRuntime = seed.savedSession.runtime;
      this.reportedSessionId = seed.savedSession.id;
    }
  }

  get busy(): boolean {
    return this.pendingTurns > 0;
  }

  /** 호스트 내부의 자원 사실이다. 관측 DTO나 플러그인 상태에는 노출하지 않는다. */
  get hasChild(): boolean {
    return this.session !== null || this.sessionFlight !== null || this.childCloseFlight !== null;
  }

  /** 진행 중 턴·백그라운드 작업·질문/권한 대기·예약 깨움·제어 비행이 없을 때만 유휴로 본다. */
  isIdleForDispose(): boolean {
    if (this.disposed) return false;
    if (this.sessionFlight !== null) return false;
    if (this.pendingTurns > 0 || this.turnOpen || this.commandLane !== null || this.settlingStoppedTurn) return false;
    if (this.queuedDispatches.size > 0 || this.hostedDispatches.size > 0) return false;
    if (this.liveJobs.size > 0) return false;
    if (this.pendingAsks.size > 0 || this.permissionAborts.size > 0) return false;
    if (this.turnScheduledWake || this.pendingWakeCalls.size > 0) return false;
    if (this.coordinateFlight !== null || this.pendingCoordinates !== null) return false;
    if (this.catalogFlight !== null || this.history !== null) return false;
    return true;
  }

  /** 진행 중 턴·백그라운드 작업·질문/권한 대기·예약 깨움·제어 비행이 없을 때만 유휴 자식을 회수한다. */
  private canEvictIdle(): boolean {
    return this.session !== null && this.childCloseFlight === null && this.isIdleForDispose();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === null) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private refreshIdleTimer(): void {
    this.clearIdleTimer();
    if (this.idleTtlMs === null || !this.canEvictIdle()) return;
    const handle = setTimeout(() => {
      if (this.idleTimer === handle) this.idleTimer = null;
      void this.reclaimIdleChild();
    }, this.idleTtlMs);
    handle.unref?.();
    this.idleTimer = handle;
  }

  private activeSlot(): CodexExecutionSlot | undefined {
    return this.session ? this.sessionSlots.get(this.session) : undefined;
  }

  private revokeSessionSlot(session: RuntimeSession): CodexPinnedSelection | null {
    const slot = this.sessionSlots.get(session);
    if (!slot) return null;
    const selection = slot.currentSelection();
    slot.revoke();
    this.sessionSlots.delete(session);
    return selection;
  }

  private isCodexTurnModel(): boolean {
    if (!this.seed.codexTurns || runtimeOfModel(this.coordinates.model) !== "claude") return false;
    const override = process.env[AI_GATEWAY_MODEL_ENV]?.trim();
    return findGatewayModel(override || this.coordinates.model)?.provider === "codex";
  }

  private syncCodexSlotState(slot: CodexExecutionSlot | undefined = this.activeSlot()): void {
    if (!slot) return;
    slot.setBackgroundTasksActive(this.liveJobs.size > 0);
    slot.setImplicitWakeAllowed(
      this.hostedDispatches.size > 0
        || this.liveJobs.size > 0
        || this.pendingBackgroundWake
        || this.turnScheduledWake,
    );
  }

  private notifyBackgroundJobWaiters(): void {
    for (const wake of [...this.backgroundJobWaiters]) wake();
  }

  /**
   * 선택 변경으로 기존 자식을 교체하기 전, 진행 중인 백그라운드 작업이 끝날 때까지 기다린다.
   * 중지(`stopTurn`)·세션 퇴역·`dispose`가 일어나면 즉시 대기를 푼다.
   */
  private async awaitBackgroundJobsBeforeRotate(session: RuntimeSession, stopped: () => boolean): Promise<void> {
    if (this.liveJobs.size === 0 || stopped() || this.disposed || this.session !== session) return;
    await new Promise<void>((resolve) => {
      const check = () => {
        if (this.liveJobs.size === 0 || stopped() || this.disposed || this.session !== session) {
          this.backgroundJobWaiters.delete(check);
          resolve();
        }
      };
      this.backgroundJobWaiters.add(check);
      check();
    });
  }

  /**
   * 다음 논리 턴의 Codex 선택이 기존 자식의 불변 슬롯 선택과 다를 때,
   * 진행 중인 백그라운드 작업 종료를 기다린 뒤 구 슬롯을 폐기하고 구 자식을 닫아
   * 새 슬롯의 새 자식으로 동일 전사록을 resume하게 준비한다.
   */
  private async rotateChildForCodexSelection(
    session: RuntimeSession,
    stopped: () => boolean,
    options: { readonly waitTurnClose: boolean },
  ): Promise<void> {
    while (this.liveJobs.size > 0 || (options.waitTurnClose && (this.turnOpen || this.settlingStoppedTurn))) {
      if (stopped() || this.disposed || this.session !== session) return;
      if (options.waitTurnClose && (this.turnOpen || this.settlingStoppedTurn)) {
        await this.awaitTurnClose();
      } else {
        await this.awaitBackgroundJobsBeforeRotate(session, stopped);
      }
    }
    if (stopped() || this.disposed || this.session !== session) return;
    this.revokeSessionSlot(session);
    this.clearIdleTimer();
    const reader = this.readerDone;
    this.idleClosingSessions.add(session);
    this.retiredSessions.add(session);
    if (this.session === session) {
      this.session = null;
      this.readerDone = null;
    }
    this.pendingBackgroundWake = false;
    const flight = Promise.resolve().then(async () => {
      try {
        await session.close().catch(() => undefined);
        if (reader) await reader.catch(() => undefined);
        if (this.syncFlight) await this.syncFlight.catch(() => undefined);
        await this.syncProviderSession().catch(() => undefined);
        if (this.fleetMcpFlight) await this.fleetMcpFlight.catch(() => undefined);
        this.fleetMcpServers = null;
        this.seed.releaseFleetMcpServers?.();
        if (this.claudeSessionFlight) await this.claudeSessionFlight.catch(() => undefined);
        this.claudeSession = null;
      } finally {
        if (this.childCloseFlight === flight) this.childCloseFlight = null;
      }
    });
    this.childCloseFlight = flight;
    await flight;
  }

  /**
   * 지휘관의 일시적 모델 오류 1회 자동 복구(`recoverCommander`)가 직전 실패 턴의
   * Codex 계정 고정을 승계할 수 있도록 무장한다. 일치하는 복구 `send()` 1회에만 소비된다.
   */
  armRecoveryRetry(revision: number, text: string): () => void {
    const failed = this.lastFailedTurnCodex;
    const trimmed = text.trim();
    if (this.disposed || !failed || failed.revision !== revision || !trimmed) return () => {};
    const token = randomUUID();
    const armed = { token, revision, text: trimmed, selection: failed.selection };
    this.armedRecoveryRetry = armed;
    return () => {
      if (this.armedRecoveryRetry?.token === token) this.armedRecoveryRetry = null;
    };
  }

  /**
   * 유휴 런타임 자식만 회수하고 세션 셸(저널·라이브 구독자·최신 좌표)은 유지한다.
   * 검사 직후 같은 동기 턴에서 자식을 분리하고 `childCloseFlight`를 세워, 닫는 중 들어온 입력은
   * 이전 자식 종료와 토큰 반납이 끝난 뒤 최신 좌표로 재개한다.
   */
  async reclaimIdleChild(): Promise<boolean> {
    if (this.childCloseFlight) { await this.childCloseFlight; return false; }
    if (!this.canEvictIdle()) return false;
    const session = this.session;
    if (!session) return false;
    this.revokeSessionSlot(session);
    this.clearIdleTimer();
    const reader = this.readerDone;
    this.idleClosingSessions.add(session);
    this.retiredSessions.add(session);
    this.session = null;
    this.readerDone = null;
    const flight = Promise.resolve().then(async () => {
      try {
        await session.close().catch(() => undefined);
        if (reader) await reader.catch(() => undefined);
        if (this.syncFlight) await this.syncFlight.catch(() => undefined);
        await this.syncProviderSession().catch(() => undefined);
        if (this.fleetMcpFlight) await this.fleetMcpFlight.catch(() => undefined);
        this.fleetMcpServers = null;
        this.seed.releaseFleetMcpServers?.();
      } finally {
        if (this.childCloseFlight === flight) this.childCloseFlight = null;
      }
    });
    this.childCloseFlight = flight;
    await flight;
    return true;
  }

  async replayTranscript(): Promise<void> {
    // 재생 경계는 과거가 0턴이어도 남긴다. 같은 서버 안에서 브라우저만 다시 연결하면 이 저널이
    // chat-born 세션의 첫 턴들을 되쓰는데, 경계가 없으면 과거 Answer를 새 도착으로 알릴 수 있다.
    this.push({ kind: "replay-start" });
    if (!this.historyShown) {
      // 전사록을 남기지 않는 런타임의 대화 — 그 런타임이 되돌려 주는 기록을 같은 재생 경계 안에 세운다.
      const earlier = await this.replayPreviousRuntimeSessions();
      this.push({ kind: "replay-end", turns: earlier + await this.replayRuntimeHistory() });
      return;
    }
    const hasPrevious = (this.seed.previousTranscriptPaths?.length ?? 0) > 0;
    if (this.seed.origin.kind === "fresh" && !hasPrevious) {
      this.push({ kind: "replay-end", turns: await this.replayPreviousRuntimeSessions(Infinity) });
      return;
    }
    // 전사록을 남기지 않는 런타임의 지난 대화는 그 런타임이 되돌려 주는 기록으로, 지난 전사록 사이 제자리에 세운다.
    let runtimeTurns = 0;
    const recipients = new Map<string, string>();
    const replayer = createTranscriptReplayer(
      (line) => chatReplayFromTranscriptLine(line, { cwd: this.seed.cwd, toolNames: this.toolNames, ...(this.seed.resolveAttachmentId ? { resolveAttachmentId: this.seed.resolveAttachmentId } : {}) }),
      (event, at) => {
        this.rememberTool(event);
        // 트랜스크립트 줄의 시각을 저널 시각으로 보존한다. 재연결 클라이언트도 라이브와 같은
        // 시간축으로 턴의 공백과 활동 경계를 복원해야 한다.
        this.push(withReplayRecipient(event, recipients), at ?? Date.now());
      },
    );
    if (hasPrevious) {
      for (const [index, transcriptPath] of this.seed.previousTranscriptPaths!.entries()) {
        if (this.dueRuntimeReplays(index)) { replayer.end(); runtimeTurns += await this.replayPreviousRuntimeSessions(index); }
        try {
          const raw = await fs.readFile(transcriptPath, "utf8");
          for (const line of raw.split("\n")) {
            await resolveReplayRecipients(line, this.seed.resolveSessionMessageRecipient, recipients);
            replayer.line(line);
          }
        } catch {
          // 개별 이전 세션 파일 부재는 건너뛴다.
        }
      }
    }
    if (this.dueRuntimeReplays(Infinity)) { replayer.end(); runtimeTurns += await this.replayPreviousRuntimeSessions(Infinity); }
    if (this.seed.origin.kind === "resume") {
      const transcriptPath = this.seed.origin.transcriptPath;
      try {
        const raw = await fs.readFile(transcriptPath, "utf8");
        for (const line of raw.split("\n")) {
          await resolveReplayRecipients(line, this.seed.resolveSessionMessageRecipient, recipients);
          replayer.line(line);
        }
        replayer.end();
      } catch {
        // 트랜스크립트를 읽지 못해도 세션은 계속된다 — 로그가 비어 보일 뿐 새 턴은 돌 수 있다.
        this.push({ kind: "error", code: "chat_replay_unavailable" });
      }
    } else {
      replayer.end();
    }
    const turns = replayer.turns();
    this.push({ kind: "replay-end", turns: turns + runtimeTurns });
  }

  /** 지난 런타임 좌표들의 기록을 차례로 불러와 세운다. 불러오지 못한 좌표는 건너뛴다. 돌려주는 값은 세운 턴 수다. */
  /** 아직 세우지 않은, 앞에 선 전사록이 `index`개 이하인 지난 런타임 좌표가 있는가. */
  private dueRuntimeReplays(index: number): boolean {
    return (this.seed.previousRuntimeSessions ?? []).some((session) => !this.replayedRuntimeSessions.has(session) && (session.after ?? 0) <= index);
  }

  private async replayPreviousRuntimeSessions(upTo = Infinity): Promise<number> {
    let turns = 0;
    for (const session of this.seed.previousRuntimeSessions ?? []) {
      if (this.replayedRuntimeSessions.has(session) || (session.after ?? 0) > upTo) continue;
      this.replayedRuntimeSessions.add(session);
      if (this.disposed) break;
      const history = await loadRuntimeHistory(this.seed.runtimes ? { runtimes: this.seed.runtimes } : {}, session, {
        model: this.coordinates.model,
        ...(this.coordinates.effort ? { effort: this.coordinates.effort } : {}),
        cwd: this.seed.cwd,
        signal: this.lifetime.signal,
      }).catch(() => null);
      if (!history?.length) continue;
      const replay = createRuntimeHistoryReplay((event) => this.push(event), this.seed.cwd);
      for (const event of history) replay.ingest(event);
      replay.end();
      turns += replay.turns;
    }
    return turns;
  }

  /**
   * 저장한 좌표의 대화를 열고, 런타임이 되돌려 주는 지난 기록(`history-message`…`history-end`)이 다 설 때까지 기다린다. 기록을 내지
   * 않는 열기(이어 가기만 하거나 새로 연 경우)는 기다리지 않는다. 돌려주는 값은 재생한 턴 수다.
   */
  private async replayRuntimeHistory(): Promise<number> {
    const saved = this.savedSession();
    let done!: () => void;
    const finished = new Promise<void>((resolve) => { done = resolve; });
    const replay = createRuntimeHistoryReplay((event) => this.push(event), this.seed.cwd);
    const record = { replay, done };
    this.history = record;
    try {
      const session = await this.ensureSession();
      const loads = session.capabilities.load === true && saved !== undefined
        && session.id.runtime === saved.runtime && session.id.id === saved.id;
      if (loads) await finished;
    } catch {
      // 열지 못했으면 기록도 없다 — 그 실패는 열기가 이미 원장에 말했다.
    } finally {
      if (this.history === record) this.history = null;
      this.historyShown = true;
      this.refreshIdleTimer();
    }
    return replay.turns;
  }

  private endHistory(): void {
    this.history?.replay.end();
    this.history?.done();
  }

  /** 저널 전체를 명시적인 재생 경계 안에서 되돌려준 뒤 라이브 이벤트를 흘린다. 반환값은 구독 해제다. */
  subscribe(listener: (event: AgentChatJournalEvent) => void): () => void {
    const snapshot = this.journal;
    const retainedStart = snapshot.findIndex((entry) => entry.event.kind === "replay-start");
    const retainedEnd = snapshot.findIndex((entry) => entry.event.kind === "replay-end");
    const boundaryCoversSnapshot = retainedStart === 0 && retainedEnd === snapshot.length - 1;
    if (!boundaryCoversSnapshot) {
      // 원래 경계가 상한에 밀렸거나 그 뒤로 live 턴이 쌓였더라도, 이 접속에서 되쓰는 snapshot은
      // 과거다 — 단 하나, 지금 도는 턴만은 예외다. 새 세션 관찰자는 첫 턴이 이미 시작된 뒤에야
      // 붙으므로, 그 진행 중 턴까지 경계 안에 넣으면 클라이언트가 그것을 재생된 과거로 읽어
      // "작업 중"이 아니라 "작업함"으로 굳힌다(재생 turn-start는 done으로 세운다). 진행 중 턴의
      // 시작부터는 경계 밖으로 흘려, 그 turn-start가 live로 도착해 working으로 서게 한다.
      // 여는 좌표(dispatch/turn-start)를 찾으면 거기서부터가 live다. 상한이 그 좌표까지 밀어냈으면
      // (-1) 마지막 turn-end 뒤 꼬리 전체가 진행 중 턴이지만 여는 이벤트가 없다 — 그 꼬리를 그대로
      // 경계 안에 두면 클라이언트가 done으로 닫고, 서버는 여전히 열린 것으로 알아 새 turn-start를
      // 내지 않으므로 이후 델타가 무시되어 정확히 이 수정이 없애려는 "끝난 척" 상태로 굳는다.
      // 그래서 꼬리를 live로 흘리되 앞에 합성 turn-start를 세워 working 턴을 열어 받게 한다.
      // 정비 줄(`/compact` 등)도 도는 중이면 같은 규율을 진다 — 그 줄은 `turnOpen`을 세우지 않지만,
      // 경계 안에 들어가면 클라이언트의 replay-end가 working 줄을 숫자 없는 「완료」로 닫는다.
      const lane = this.commandLane;
      const split = this.turnOpen || lane !== null ? this.inFlightLiveSplit(snapshot, lane !== null) : null;
      const liveFrom = split ? split.from : -1;
      const syntheticStart = split?.synthetic ?? false;
      const replayEnd = liveFrom === -1 ? snapshot.length : liveFrom;
      const replayed = snapshot.slice(0, replayEnd);
      const live = snapshot.slice(replayEnd);
      if (replayed.length === 0) {
        // 재생할 정착 이벤트가 없다 — 상한이 원래 경계까지 밀어낸 것이다(FIFO 소거라 여는 좌표가
        // 밀렸으면 그 앞도 다 밀린다: syntheticStart는 곧 여기다). 앞세우는 합성 프레임은 저널
        // seq가 없으므로, 첫 live seq 바로 아래에 **서로 다른 오름차순** 값을 준다. 같은 seq를
        // 겹쳐 주면 seq<=lastSeq로 중복을 거르는 소비자가 경계·opener·첫 내용을 버린다(빈 replayed는
        // 상한 소거뿐이라 첫 live seq가 커서 음수로 내려가지 않는다).
        const firstLiveSeq = live[0]?.seq ?? this.seq;
        const lead = syntheticStart ? 3 : 2;
        let seq = firstLiveSeq - lead;
        listener({ seq, event: { kind: "replay-start" } });
        listener({ seq: seq += 1, event: { kind: "replay-end", turns: 0 } });
        if (syntheticStart) {
          listener({
            seq: seq += 1,
            event: lane !== null ? { kind: "command", name: lane.name, at: Date.now() } : { kind: "turn-start" },
          });
        }
      } else {
        // 남아 있는 원래 경계는 snapshot 전체의 바깥 경계가 아니다. 그대로 보내면 원래 replay-end
        // 뒤에 쌓인 과거 live 턴이 새 도착으로 읽히므로, 합성한 바깥 경계만 전달한다. replayed가
        // 비지 않으면 여는 좌표가 살아 있어 live 쪽에 있으므로 합성 turn-start는 필요 없다.
        listener({ seq: snapshot[0]?.seq ?? this.seq, event: { kind: "replay-start" } });
        for (const entry of replayed) {
          if (entry.event.kind !== "replay-start" && entry.event.kind !== "replay-end") listener(entry);
        }
        listener({ seq: replayed.at(-1)?.seq ?? this.seq, event: { kind: "replay-end", turns: countReplayedTurns(replayed) } });
      }
      // 경계 밖: 지금 도는 턴의 이벤트를 live로 흘린다 — 클라이언트가 새로 여는 working 턴이 된다.
      for (const entry of live) {
        if (entry.event.kind !== "replay-start" && entry.event.kind !== "replay-end") listener(entry);
      }
    } else {
      for (const entry of snapshot) listener(entry);
    }
    // 예약은 저널에 없다(라이브 전용). 재접속한 화면이 자기 힘으로 되찾을 길이 없으므로 여기서
    // 한 번 실어 준다 — 재생 경계 **뒤**여야 한다. 앞에 두면 replay-start가 그 자리를 곧바로 비운다.
    // snapshot-end **앞**이기도 하다: 예약은 이번 접속이 발견한 사정이지 새 도착이 아니다.
    if (this.queuedDispatches.size > 0) {
      listener({ seq: this.seq, event: { kind: "queue", entries: this.queueEntries() } });
    }
    // 이 접속이 보유하던 snapshot의 끝. replay-end 뒤에 live로 복원한 진행 중 턴도 여기까지는
    // 새 도착이 아니다. 이후 push()가 보내는 이벤트만 이번 접속의 진짜 live tail이다.
    listener({ seq: this.seq + 0.5, event: { kind: "snapshot-end", turns: this.observedTurns } });
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * 지금 도는 턴을 재생 경계 밖으로 가르는 자리. 진행 중 턴은 (a) 마지막 turn-end 뒤이면서
   * (b) 원래 재생 경계(replayTranscript가 남긴 replay-end) 뒤에 있다 — 두 조건을 함께 봐야 한다.
   * resume 트랜스크립트의 마지막 턴은 소요 시간 좌표가 없으면 turn-end 없이 남으므로(closeReplayedTurn),
   * turn-end만 기준으로 잡으면 그 **과거** 턴의 여는 좌표를 골라 live로 흘려 버린다 — 그러면 지난 턴이
   * 새 도착·working으로 읽혀 재접속마다 미확인·예약 집계가 흔들린다. 두 경계의 더 뒤에서부터 찾는다.
   * 여는 좌표가 상한에 밀려 없으면 `synthetic`으로, 꼬리를 live로 흘리며 합성 opener를 앞세운다.
   * 정비 줄이 도는 중(`commandLane`)이면 여는 좌표는 `command`이고, 그때만 직전 정비 줄의 `command-end`도 바닥이 된다.
   */
  private inFlightLiveSplit(snapshot: readonly AgentChatJournalEvent[], commandLane: boolean): { readonly from: number; readonly synthetic: boolean } {
    let lastEnd = -1;
    let lastReplayEnd = -1;
    for (let i = snapshot.length - 1; i >= 0; i -= 1) {
      const kind = snapshot[i]?.event.kind;
      // 일반 턴 안의 자동 압축도 `command-end`(경계)를 남기지만 그 턴은 아직 열려 있다 — 바닥은 정비 줄일 때만 그것을 본다.
      if ((kind === "turn-end" || (commandLane && kind === "command-end")) && lastEnd === -1) lastEnd = i;
      if (kind === "replay-end" && lastReplayEnd === -1) lastReplayEnd = i;
      if (lastEnd !== -1 && lastReplayEnd !== -1) break;
    }
    const floor = Math.max(lastEnd, lastReplayEnd);
    for (let i = floor + 1; i < snapshot.length; i += 1) {
      const kind = snapshot[i]?.event.kind;
      if (commandLane ? kind === "command" : kind === "dispatch" || kind === "turn-start") return { from: i, synthetic: false };
    }
    return { from: floor + 1, synthetic: true };
  }

  /**
   * 턴을 직렬화해 실행한다. 반환은 큐 등록 시점이다 — 진행·실패는 저널 이벤트로 전달된다.
   * 실패한 턴은 반드시 run.close()로 슬롯을 반납한다(스파이크에서 실증한 함정).
   */
  /**
   * 활동축이 이 세션의 턴을 받을 수 있는지 미리 확인한다. 큐에 넣은 뒤에는 HTTP 응답이 이미
   * 떠났으므로, 거절은 요청 경계에서만 시끄러울 수 있다.
   */
  canReportActivity(): boolean {
    return this.seed.canReportActivity();
  }

  private consoleOutputCache: { readonly seq: number; readonly busy: boolean; readonly value: import("@fleet-console/protocol/features/execution/shared/control").ConsoleObjectiveObservation["output"] } | undefined;

  /**
   * 플러그인 제어 경로의 전사 페이지 — 저널을 seq 순으로 잘라 준다. 표시용 이벤트(델타·큐·맥박)는 빼고
   * 사람이 읽는 것과 같은 줄(지시·답·도구·질문·턴 결말·잡 결말)만 싣는다. 본문 정화는 호출자가 한다.
   */
  readJournalPage(afterSeq: number, limit: number): { readonly entries: readonly AgentChatJournalEvent[]; readonly nextSeq: number | null; readonly headCut: boolean } {
    const rows = this.journal.filter((entry) => entry.seq > afterSeq && JOURNAL_PAGE_KINDS.has(entry.event.kind));
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { entries: page, nextSeq: rows.length > page.length && last ? last.seq : null, headCut: afterSeq < (this.journal[0]?.seq ?? 1) - 1 && this.journal.length >= JOURNAL_CAP };
  }

  /** 전사의 마지막 `limit` 줄 — 같은 줄 거름. `earlier` 는 그 앞에 줄이 더 있다(저널 상한에 잘린 머리 포함)는 뜻이다. */
  readJournalTail(limit: number): { readonly entries: readonly AgentChatJournalEvent[]; readonly earlier: boolean } {
    const rows = this.journal.filter((entry) => JOURNAL_PAGE_KINDS.has(entry.event.kind));
    return { entries: rows.slice(-limit), earlier: rows.length > limit || this.journal.length >= JOURNAL_CAP };
  }

  /** 지금 열려 있는 질문 카드 — 플러그인 제어 경로가 답할 수 있는 좌표와 형식. 답 본문(원본 질문 키)은 싣지 않는다. */
  listPendingAsks(): readonly { readonly id: string; readonly form: "question" | "plan"; readonly questions: readonly AgentChatQuestion[] }[] {
    return [...this.pendingAsks].map(([id, pending]) => ({ id, form: pending.form, questions: pending.questions }));
  }

  /** 저널이 아는 잡들 — 살아 있는 것과 결말을 본 것. 상세는 `readJobDetail`. */
  listJobs(): readonly { readonly id: string; readonly kind: string; readonly title?: string; readonly who?: string; readonly live: boolean; readonly status?: string; readonly summary?: string }[] {
    const rows = new Map<string, { id: string; kind: string; title?: string; who?: string; live: boolean; status?: string; summary?: string }>();
    for (const { event } of this.journal) {
      if (event.kind === "job") rows.set(event.id, { id: event.id, kind: event.jobKind, title: event.title, who: event.who, live: this.liveJobs.has(event.id) });
      else if (event.kind === "job-end") { const row = rows.get(event.id); if (row) { row.live = false; row.status = event.status; row.summary = event.summary; } }
    }
    return [...rows.values()];
  }

  readConsoleOutput(): import("@fleet-console/protocol/features/execution/shared/control").ConsoleObjectiveObservation["output"] {
    const busy = this.pendingTurns > 0 || this.turnOpen || this.settlingStoppedTurn;
    if (this.consoleOutputCache?.seq === this.seq && this.consoleOutputCache.busy === busy) return this.consoleOutputCache.value;
    const start = this.journal.findLastIndex(({ event }) => event.kind === "dispatch" || event.kind === "turn-start");
    const entries = this.journal.slice(Math.max(0, start));
    const text = entries.flatMap(({ event }) => event.kind === "text" ? [event.text] : []).join("\n\n");
    const endEntry = entries.findLast(({ event }) => event.kind === "turn-end");
    const ending = endEntry?.event;
    const safe = chatShellTailFromOutput(text, { cwd: this.seed.cwd });
    const value: import("@fleet-console/protocol/features/execution/shared/control").ConsoleObjectiveObservation["output"] = {
      status: text ? "available" : "unavailable", ...(text ? { text: safe.tail, truncated: safe.truncated || start < 0 } : {}),
      revision: endEntry?.seq ?? this.seq,
      outcome: busy ? "running" : ending?.kind === "turn-end" ? (ending.stopped ? "interrupted" : ending.ok ? "succeeded" : "failed") : "unknown",
      ...(!busy && ending?.kind === "turn-end" && ending.failure ? { failure: ending.failure } : {}),
      ...(!busy && endEntry && this.endedTurnReport?.seq === endEntry.seq ? { report: this.endedTurnReport.report } : {}),
    };
    this.consoleOutputCache = { seq: this.seq, busy, value };
    return value;
  }

  send(text: string, presentation: ChatDispatchPresentation = {}, onSettled?: (outcome: "succeeded" | "failed" | "interrupted" | "unknown") => void, by?: ChatOrigin): void {
    if (this.disposed) { onSettled?.("unknown"); return; }
    this.clearIdleTimer();
    let codexTurnCarry: CodexPinnedSelection | undefined;
    const armed = this.armedRecoveryRetry;
    const isRecoveryOrigin = by?.kind === "plugin" && by.humanInput === undefined;
    if (
      armed !== null
      && isRecoveryOrigin
      && !this.turnOpen
      && !this.settlingStoppedTurn
      && this.commandLane === null
      && this.lastFailedTurnCodex?.revision === armed.revision
      && this.readConsoleOutput().revision === armed.revision
      && text.trim() === armed.text
    ) {
      codexTurnCarry = armed.selection;
      this.armedRecoveryRetry = null;
    } else {
      this.armedRecoveryRetry = null;
      this.lastFailedTurnCodex = null;
    }
    const id = `q${++this.queueSeq}`;
    // 턴이 도는 동안 보낸 말은 그 턴이 집어간다 — Claude Code CLI와 같은 자리다. 앞 턴이 닫히기를
    // 기다리는 줄에 세우면 사용자가 방향을 고쳐 준 말이 이미 끝난 일에 대고 도착한다.
    if (this.handOverToRunningTurn(id, text, presentation, onSettled, by)) return;
    this.pendingTurns += 1;
    this.queuedDispatches.set(id, { text, display: presentation.display ?? text, ...displayFormat(presentation), attachments: presentation.attachments ?? [], ...(by ? { by } : {}) });
    // 접수를 곧바로 말한다. HTTP 응답보다 이 알림이 먼저 닿을 수 있고, 그것이 이 축을 서버가
    // 소유하는 이유다 — 화면이 자기 카운터를 세면 취소가 무엇을 지웠는지 둘이 따로 말하게 된다.
    this.pushQueue();
    this.turnFlight = this.turnFlight
      // 이 메시지는 사용자가 별도로 예약한 다음 턴이다. 현재 턴의 중지는 지금 도는 일만 닫으며,
      // 이미 접수된 다음 지시까지 취소하지 않는다 — 그 문은 `cancelQueued`가 따로 연다.
      // dispatch는 앞 턴이 닫힐 때까지 기다린 뒤 자기 세대를 잡으므로 중단 result가 늦게 와도
      // 새 지시의 결말로 읽히지 않는다.
      .then(() => {
        // 자기 차례에 자리가 비어 있으면 그 사이 취소된 것이다. 취소는 좌표를 지우는 것이
        // 전부이고, 판정은 이 한 줄이 진다 — 별도의 취소 집합을 두면 그것이 영원히 자란다.
        if (!this.queuedDispatches.delete(id)) { onSettled?.("interrupted"); return; }
        // 시작한 지시는 더 이상 예약이 아니다. 화면의 칩은 여기서 내려가고, 그 자리는 도는 턴이 잇는다.
        this.pushQueue();
        const before = this.seq;
        return this.dispatch(text, { display: presentation.display ?? text, ...displayFormat(presentation), attachments: presentation.attachments ?? [] }, by, codexTurnCarry).then(() => {
          const endingKind = readChatCommandLaneName(text) === null ? "turn-end" : "command-end";
          const end = this.journal.findLast((entry) => entry.seq > before && entry.event.kind === endingKind)?.event;
          onSettled?.(end?.kind === "turn-end" ? end.stopped ? "interrupted" : end.ok ? "succeeded" : "failed" : end?.kind === "command-end" ? end.ok ? "succeeded" : "failed" : "unknown");
        });
      })
      .catch(() => undefined)
      .finally(() => {
        this.pendingTurns -= 1;
        this.refreshIdleTimer();
      });
  }

  /**
   * 도는 턴에 말 하나를 건넨다. 건넸으면 `true` — 부른 쪽은 줄 세우기를 그만둔다.
   *
   * [왜 줄을 세우지 않나] 자식은 이 말을 **다음 도구 라운드 경계에서** 집어가 같은 턴 안에서
   * 방향을 고친다(0.3.269 실측, `priority:"next"`). Claude Code CLI가 사람이 친 말에 쓰는
   * 자리와 같다. 앞 턴이 닫히기를 기다리게 하면 그 말은 이미 끝난 일에 대고 도착한다.
   *
   * [왜 여기서 원장에 세우지 않나] 지금 세우면 거짓말이 될 수 있다. 자식이 이 말을 도는 턴에
   * 집어갈지, 아니면 그 사이 턴이 닫혀 제 턴으로 설지는 자식만 안다 — 원장은 자식이
   * `command_lifecycle: started`로 말해 준 뒤에 선다(`trackHandover`).
   *
   * [무엇이 이 문을 닫나] 정비 명령(`/compact` 등)은 자기 줄 하나가 지시와 결말을 함께 지므로
   * 도는 턴에 얹을 자리가 없고, 중지를 정산하는 중이거나 아직 자식에게 닿지 않은 턴은 "도는
   * 턴"이 아니다.
   */
  private handOverToRunningTurn(
    id: string,
    text: string,
    presentation: ChatDispatchPresentation,
    onSettled?: (outcome: "succeeded" | "failed" | "interrupted" | "unknown") => void,
    by?: ChatOrigin,
  ): boolean {
    if (readChatCommandLaneName(text) !== null) return false;
    if (this.commandLane !== null) return false;
    if (!this.turnOpen || this.settlingStoppedTurn || !this.turnReachedChild) return false;
    const session = this.session;
    if (session === null || !session.steer) return false;
    const display = presentation.display ?? text;
    const attachments = presentation.attachments ?? [];
    // 칩은 그대로 선다. 다만 이 칩은 "아직 우리 손에 있다"가 아니라 "건넸고 곧 집혀간다"이므로
    // 취소가 닿지 않는다 — `cancelQueued`가 이 좌표를 보지 못하는 것이 그 계약이다.
    const messageId = randomUUID();
    this.hostedDispatches.set(messageId, {
      queueId: id,
      display,
      ...displayFormat(presentation),
      attachments,
      ...(by ? { by } : {}),
      ...(onSettled ? { onSettled } : {}),
    });
    this.syncCodexSlotState();
    this.queuedDispatches.set(id, { text, display, ...displayFormat(presentation), attachments, ...(by ? { by } : {}) });
    this.pushQueue();
    // 건네지 못했으면 건넨 척하지 않는다. 칩을 걷고 거짓을 남기지 않은 채 실패를 말한다.
    const reject = (): void => {
      if (!this.hostedDispatches.delete(messageId)) return;
      this.syncCodexSlotState();
      this.queuedDispatches.delete(id);
      this.pushQueue();
      onSettled?.("failed");
      this.refreshIdleTimer();
    };
    try {
      void session.steer({ id: messageId, content: tagChatOrigin(text, by, display, displayFormat(presentation).format) }).catch(reject);
    } catch { reject(); }
    return true;
  }

  /**
   * 자식이 건네받은 말의 행방을 말해 온다 — 이 세션이 그 말을 원장에 세우는 유일한 근거다.
   *
   * `started`가 곧 "도는 턴이 집어갔다"이고, 그때 칩을 내리고 그 턴 안에 사람의 말을 세운다.
   * 그 사이 턴이 닫혔다면 자식은 이 말을 제 턴으로 세운 것이므로 평소의 `dispatch`로 돌아간다 —
   * 한 자리에서 두 모양을 가르는 것이 아니라, 자식이 무엇을 했는지 받아 적는 것이다.
   */
  private trackHandover(messageId: string, state: "started" | "cancelled"): void {
    const hosted = this.hostedDispatches.get(messageId);
    if (hosted === undefined) return;
    if (state === "started") {
      this.hostedDispatches.delete(messageId);
      this.queuedDispatches.delete(hosted.queueId);
      this.pushQueue();
      const attachments = hosted.attachments.length > 0 ? { attachments: hosted.attachments } : {};
      const by = hosted.by ? { by: hosted.by } : {};
      const format = hosted.format ? { format: hosted.format } : {};
      if (hosted.by?.kind === "objectiveRecord" && hosted.by.roster === true) {
        // 로스터 전달은 사용자 말풍선이 아니다. 받은 메시지 줄로 서고, 턴이 닫혀 있었으면 그 다음 답이 그 줄에 잇는다.
        this.pushRosterReceived(hosted.by, hosted.display, this.turnOpen);
        if (!this.turnOpen) this.openTurn("handover");
      } else if (this.turnOpen) {
        this.push({ kind: "turn-inject", text: hosted.display, ...format, ...attachments, at: Date.now(), ...by });
      } else {
        // 건네는 사이 턴이 닫혔다. 자식은 이 말로 제 턴을 세우므로 원장도 그렇게 선다.
        this.push({ kind: "dispatch", text: hosted.display, ...format, ...attachments, at: Date.now(), ...by });
        this.openTurn("handover");
      }
      // 결말은 도는 턴의 것이다 — 이 말만의 `turn-end`는 오지 않으므로 여기서 정산한다.
      hosted.onSettled?.("succeeded");
      this.syncCodexSlotState();
      this.refreshIdleTimer();
      return;
    }
    if (state === "cancelled") {
      this.hostedDispatches.delete(messageId);
      this.queuedDispatches.delete(hosted.queueId);
      this.pushQueue();
      hosted.onSettled?.("interrupted");
      this.syncCodexSlotState();
      this.refreshIdleTimer();
    }
  }

  /**
   * 아직 시작하지 않은 예약 지시 하나를 사용자가 거둔다.
   *
   * 이 문이 닿는 것은 **시작 전**의 지시뿐이다. 이미 도는 턴은 `stopTurn`의 몫이고, 자기 차례에
   * 좌표가 사라진 예약은 조용히 건너뛴다 — 자식은 그 문면을 본 적이 없으므로 되돌릴 것도 없다.
   *
   * 돌려주는 값은 "거둘 것이 있었는가"다. 없는데 true를 돌려주면 화면이 칩을 지우고, 그 지시는
   * 잠시 뒤 태연히 시작한다.
   */
  cancelQueued(id: string): boolean {
    if (this.disposed) return false;
    // 이미 자식에게 건넨 말은 돌려받을 수 없다. 칩만 지우면 화면에서는 거둔 것처럼 보이고
    // 모델은 그 말을 읽는다 — 그 한 줄의 거짓이 이 가드가 있는 이유다.
    for (const hosted of this.hostedDispatches.values()) if (hosted.queueId === id) return false;
    if (!this.queuedDispatches.delete(id)) return false;
    this.pushQueue();
    this.refreshIdleTimer();
    return true;
  }

  /**
   * 지금 예약된 지시들. 화면에 나가는 것은 **사람이 쓴 문면**이지 자식에게 보낼 프롬프트가 아니다 —
   * 후자에는 첨부의 호스트 절대 경로가 붙어 있고(`composeLaunchPromptWithAttachments`), 호스트 경로는
   * 브라우저 DTO에 실리지 않는다는 것이 이 저장소의 규약이다. 길이는 한 줄에 들어갈 만큼만 자른다.
   */
  private queueEntries(): readonly AgentChatQueueEntry[] {
    // 첨부는 개수만 싣는다 — 문면 없이 첨부만 예약된 칩이 빈칸으로 서지 않게 하는 근거이고, 좌표·경로는 싣지 않는다.
    return [...this.queuedDispatches].map(([id, queued]) => ({ id, text: queued.display.slice(0, QUEUE_PREVIEW_CHARS), ...(queued.attachments.length > 0 ? { attachments: queued.attachments.length } : {}), ...(queued.by ? { by: queued.by } : {}) }));
  }

  /**
   * 예약 전량을 라이브 구독자에게 흘린다. `jobs`와 같은 REPLACE 시맨틱이고, 같은 이유로 저널에
   * 남기지 않는다 — 큐는 지나간 사실이 아니라 지금의 사정이라 재생할 것이 없다.
   */
  private pushQueue(): void {
    this.pushEphemeral({ kind: "queue", entries: this.queueEntries() });
  }

  /**
   * 사용자가 채팅 중에 모델·강도를 바꾼다. 자식은 살아 있고 대화도 그대로 이어진다.
   *
   * 턴이 도는 동안에는 바로 적용하지 않고 예약한다 — 턴 도중에는 자식이 control 채널을 닫아 둘 수
   * 있고, 한 답이 두 모델에 걸치면 그 답을 누가 했는지 말할 수 없다. 예약은 그 턴이 닫히는 경계에서
   * 적용되고, 다음 말은 적용이 끝난 뒤에 자식에게 간다.
   *
   * `launchEffort`는 런치 어휘다 — `null`은 모델 기본.
   */
  async changeCoordinates(model: string, launchEffort: string | null): Promise<AgentChatCoordinatesResult> {
    this.clearIdleTimer();
    const canonical = resolveNativeClaudeModelAlias(model) ?? model;
    let target: ChatCoordinates;
    if (launchEffort === null) {
      target = this.makeCoordinates(canonical, null, undefined);
    } else {
      const resolved = resolveChatLaunchEffort(launchEffort);
      if (!resolved) { this.refreshIdleTimer(); return { ok: false, error: "invalid_effort" }; }
      target = this.makeCoordinates(canonical, launchEffort, resolved.effort);
    }
    // 창이 작은 모델로 내려가면 지금 문맥이 새 창을 넘을 수 있다. 그 변경은 다음 턴을 넘치게 하므로
    // 받지 않는다 — 먼저 요약해 문맥을 줄이는 것이 사용자의 길이다.
    const occupied = this.lastContextTotal;
    if (target.model !== this.coordinates.model && occupied !== null && occupied > modelCapacity(target)) {
      this.refreshIdleTimer();
      return { ok: false, error: "context_exceeds_window" };
    }
    // 새 시도는 지난 거절을 거둔다 — 같은 좌표를 다시 고른 예약이 다른 까닭(문맥 초과·다른 곳의 변경)으로 사라져도 옛 원 예외를 그 예약의 거절로 읽지 않게.
    this.forgetCoordinatesRefusal();
    if (sameCoordinates(target, this.coordinates) && this.coordinateFlight === null) {
      // 적용된 값으로 되돌리는 것은 예약을 거두는 것과 같다.
      if (this.pendingCoordinates !== null) this.setPendingCoordinates(null);
      this.refreshIdleTimer();
      return { ok: true, applied: "unchanged" };
    }
    if (this.turnOpen || this.commandLane !== null || this.settlingStoppedTurn || this.coordinateFlight !== null
      || (this.session === null && this.sessionFlight !== null)) {
      this.setPendingCoordinates(target);
      return { ok: true, applied: "scheduled" };
    }
    this.setPendingCoordinates(target);
    const applied = await this.applyPendingCoordinates();
    if (applied !== false) return { ok: true, applied: "now" };
    const refusal = this.coordinatesRefusal?.target === target ? this.coordinatesRefusal : null;
    return { ok: false, error: "coordinates_apply_failed", ...(refusal ? { cause: refusal.cause } : {}) };
  }

  /**
   * 지금 좌표와 턴 경계를 기다리는 예약. 예약은 적용하는 비행 내내 남고, 성공하면 같은 동기 블록에서 좌표가 바뀐 뒤에야 비워진다 —
   * 그래서 "예약 없음 + 옛 좌표"는 적용 중이 아니라 적용되지 않았다는 뜻이다(버림·실패·취소).
   */
  readCoordinates(): import("@fleet-console/protocol/features/execution/shared/control").ConsoleCoordinates {
    const pending = this.pendingCoordinates;
    const refused = this.coordinatesRefusal;
    return {
      model: this.coordinates.model,
      effort: this.coordinates.launchEffort,
      pending: pending === null ? null : { model: pending.model, effort: pending.launchEffort },
      ...(refused ? { refused: { model: refused.target.model, effort: refused.target.launchEffort, cause: refused.cause } } : {}),
    };
  }

  /** 예약한 좌표를 거둔다. 거둘 것이 없었거나 이미 자식에 적용하는 중이면 false다. */
  cancelPendingCoordinates(): boolean {
    if (this.pendingCoordinates === null) return false;
    // 자식에게 건넨 뒤에는 거둘 수 없다 — 성공으로 답하면 화면은 취소를 말하고 자식은 바뀐 모델로 답한다.
    if (this.pendingCoordinates === this.applyingCoordinates) return false;
    this.setPendingCoordinates(null);
    this.refreshIdleTimer();
    return true;
  }

  private makeCoordinates(model: string, launchEffort: string | null, effort: string | undefined): ChatCoordinates {
    // 같은 모델이면 세션을 열 때 받은 창을 그대로 쓴다 — 바꾸지 않은 축을 다시 조회하면 그 사이
    // 카탈로그가 바뀐 경우 같은 모델의 창이 세션 도중에 흔들린다.
    const contextWindow = model === this.coordinates?.model
      ? this.coordinates.contextWindow
      : this.seed.resolveContextWindow?.(model);
    return {
      model,
      launchEffort,
      ...(effort ? { effort } : {}),
      ...(contextWindow === undefined ? {} : { contextWindow }),
    };
  }

  /**
   * 예약 표시는 모든 탭이 함께 본다. 저널에는 최신 하나만 남긴다 — 재접속한 탭은 그 하나로
   * 지금의 예약을 안다.
   */
  private setPendingCoordinates(next: ChatCoordinates | null): void {
    this.pendingCoordinates = next;
    const at = this.journal.findIndex((held) => held.event.kind === "coordinates-pending");
    if (at >= 0) this.journal.splice(at, 1);
    this.push({
      kind: "coordinates-pending",
      pending: next === null ? null : { model: next.model, effort: next.launchEffort },
    });
  }

  /**
   * 예약한 좌표를 자식에 적용한다. 자식이 없으면 다음에 태어날 자식이 이 값으로 선다.
   *
   * 비행은 동기로 세운다 — 부르는 자리(턴 종료·정비 줄 종료)는 곧바로 줄 선 디스패치를 깨우고,
   * 깨어난 디스패치는 이 비행을 보고 기다려야 한다. 돌려주는 값은 적용했는가이며, 예약이 없으면
   * `null`이다.
   */
  private applyPendingCoordinates(): Promise<boolean | null> {
    if (this.coordinateFlight) return this.coordinateFlight;
    const target = this.pendingCoordinates;
    if (target === null || this.disposed) return Promise.resolve(null);
    // 예약한 뒤 그 턴이 문맥을 키웠을 수 있다. 창이 작은 모델로 가는 예약은 적용 직전에 다시 재고,
    // 이제 넘친다면 적용하지 않는다 — 적용하면 다음 말이 새 모델의 창을 넘는다.
    const occupied = this.lastContextTotal;
    if (target.model !== this.coordinates.model && occupied !== null && occupied > modelCapacity(target)) {
      this.setPendingCoordinates(null);
      this.push({ kind: "error", code: "chat_coordinates_context_exceeded" });
      return Promise.resolve(false);
    }
    this.applyingCoordinates = target;
    const flight = (async (): Promise<boolean> => {
      const previous = this.coordinates;
      const session = this.session;
      try {
        if (session) {
          if (!session.configure) throw new Error("chat_coordinates_unsupported");
          // 바뀐 축만 싣는다 — 강도를 건드리지 않은 변경이 그 세션의 강도를 모델 기본으로 되돌리지 않게.
          await session.configure({ model: target.model, ...(target.effort !== previous.effort ? { effort: target.effort ?? null } : {}) });
        }
      } catch (error) {
        // 그 모델은 이 세션의 런타임이 돌리지 않는다. 지금 자식을 접고 새 좌표로 다음 자식을 연다 — 다음 말이 그 자식을 세운다.
        if (session && error instanceof RuntimeError && error.code === "unsupported") {
          this.retireSession(session);
          return this.adoptCoordinates(target, previous);
        }
        // 적용하지 못한 좌표를 적용한 척하지 않는다. 예약을 거두고 화면에 실패를 말한다 — 그 사이
        // 새로 접수된 예약은 이 실패의 것이 아니므로 남겨, 뒤이은 적용이 가져가게 한다.
        // 원 예외는 버리지 않는다 — 같은 실패 코드 뒤의 서로 다른 원인(공급자 한도·세션 생성 실패 등)을 가르는 유일한 근거다.
        this.coordinatesRefusal = { target, cause: coordinatesFailureCause(error) };
        if (this.pendingCoordinates === target) this.setPendingCoordinates(null);
        this.push({ kind: "error", code: "chat_coordinates_failed" });
        return false;
      }
      return this.adoptCoordinates(target, previous);
    })();
    this.coordinateFlight = flight;
    void flight.finally(() => {
      if (this.coordinateFlight === flight) this.coordinateFlight = null;
      if (this.applyingCoordinates === target) this.applyingCoordinates = null;
      // 적용하는 사이 사용자가 또 골랐다면, 그 값은 지금 자식이 한가할 때 이어서 적용한다.
      if (this.pendingCoordinates !== null && !this.turnOpen && this.commandLane === null) void this.applyPendingCoordinates();
      else this.refreshIdleTimer();
    });
    return flight;
  }

  /** 적용한 좌표를 이 세션의 것으로 삼고 Objective과 화면에 알린다. */
  private adoptCoordinates(target: ChatCoordinates, previous: ChatCoordinates): boolean {
    {
      this.coordinates = target;
      this.coordinatesRefusal = null;
      // 자식이 이전 모델에서 말한 좌표는 새 모델의 것이 아니다. 다음 스냅숏까지는 모델 id에서 유도한다.
      if (this.pendingCoordinates === target) this.setPendingCoordinates(null);
      this.seed.onCoordinatesApplied?.({ model: target.model, effort: target.launchEffort });
      this.push({
        kind: "coordinates",
        model: target.model,
        effort: target.launchEffort,
        from: { model: previous.model, effort: previous.launchEffort },
        at: Date.now(),
      });
      return true;
    }
  }

  /** 이 대화가 마지막으로 쓴 provider 좌표. */
  private savedSession(): RuntimeSessionId | undefined {
    return this.latestSessionId ? { runtime: this.latestRuntime, id: this.latestSessionId } : this.seed.savedSession;
  }

  /**
   * 도는 턴을 사용자가 끊는다.
   *
   * 이 자리가 여는 문은 **턴 하나**다. 자식은 죽지 않으며, 이미 태어난 백그라운드 작업도 계속
   * 산다 — 그것을 멈추는 문은 `stopJob`이 따로 연다. 턴만 끊는 것이 CLI의 Esc와 같은 자리다.
   *
   * 돌려주는 값은 "끊을 것이 있었는가"다. 없는데 true를 돌려주면 화면이 멈춤을 그리고 아무 일도
   * 일어나지 않는다.
   */
  async interruptForConsole(): Promise<boolean> {
    const session = this.session;
    if (!session || this.disposed || !this.turnOpen) return false;
    this.activeSlot()?.cancelTurn({ draining: this.turnReachedChild });
    this.lastFailedTurnCodex = null;
    this.armedRecoveryRetry = null;
    this.activeTurnCodexSelection = null;
    // UI의 낙관적 stop과 달리 MCP는 자식의 확인 전 완료를 보고하지 않는다.
    let wake!: () => void;
    const closed = new Promise<boolean>((resolve) => { wake = () => resolve(true); this.turnCloseWaiters.add(wake); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        session.interrupt().then(() => closed),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 25_000); }),
      ]);
    } finally { if (timer) clearTimeout(timer); this.turnCloseWaiters.delete(wake); }
  }

  stopTurn(): boolean {
    if (this.disposed) return false;
    if (this.pendingTurns === 0 && !this.turnOpen) return false;
    this.stopEpoch += 1;
    this.seed.cancelComputerUse?.();
    // 붙들린 권한 응답을 먼저 푼다. 남겨 두면 응답을 기다리는 promise 하나가 남아 자식이 그
    // 도구 호출에서 영영 멈춘다 — 턴 종료 경로가 비우는 그 맵을 여기서도 비워야 한다.
    this.abandonAsks("The turn was stopped before the question was answered.");
    // 자식은 이 턴의 결말을 곧 낸다. 화면은 지금 닫지만, 그 한 건이 다음 턴의 결말로 읽히지
    // 않도록 표시해 둔다 — 중지 직후의 새 메시지가 그것에 실려 나가는 것이 그 결함이다.
    //
    // 프롬프트가 아직 자식에 닿지 않았다면 기다릴 결말도 없다. 그때 표시를 세우면 오지 않을
    // 것을 기다리며 이후 모든 메시지가 막힌다.
    const shouldDrain = this.turnOpen && this.turnReachedChild;
    if (shouldDrain) this.settlingStoppedTurn = true;
    this.activeSlot()?.cancelTurn({ draining: shouldDrain });
    this.lastFailedTurnCodex = null;
    this.armedRecoveryRetry = null;
    this.activeTurnCodexSelection = null;
    this.notifyBackgroundJobWaiters();
    // 자식에게 중단을 알린다. 응답을 기다리지 않는 이유는 이 자리가 HTTP 요청 경계이기 때문이고,
    // 실패해도 아래에서 턴은 이미 닫힌 것으로 그린다 — 그 뒤 도착하는 result는 닫힌 턴에 붙지
    // 않는다(turnOpen이 false다).
    void this.session?.interrupt().catch(() => undefined);
    this.closeTurn({ stopped: true });
    return true;
  }

  /**
   * 백그라운드 작업 하나를 사용자가 멈춘다.
   *
   * 좌표는 SDK가 발급한 `task_id`이며, 우리가 그 잡을 실제로 본 적이 있어야 한다(`jobKinds`가
   * 그 문이다) — 브라우저가 지어낸 id는 자식에 닿지 않는다. 결말은 자식이 내는 `stopped` 알림이
   * 말하므로, 여기서 원장을 미리 고쳐 쓰지 않는다.
   */
  async stopJob(jobId: string): Promise<boolean> {
    if (this.disposed) return false;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) return false;
    if (!this.jobKinds.has(jobId)) return false;
    const session = this.session;
    if (!session?.stopTask) return false;
    try {
      await session.stopTask(jobId);
      return true;
    } catch {
      return false;
    }
  }

  /** 지금 답을 기다리는 도구 호출이 있는가. 라우트가 대기 유무를 묻는 자리. */
  get awaiting(): boolean {
    return this.pendingAsks.size > 0;
  }

  /**
   * 대기 중인 질문 하나를 사용자의 답으로 푼다.
   *
   * 답변이 자식에게 닿는 통로는 권한 응답 하나다: 질문은 `updatedInput.answers`(질문 텍스트 → 답)로,
   * 계획은 allow 자체가 승인이 되고, 거절 메시지는 계획 쪽에서 곧 수정 요청이 되어 모델이 계획을
   * 고쳐 다시 낸다(실측).
   */
  answer(id: string, input: AgentChatAnswerInput, by?: ChatOrigin): AgentChatAnswerResult {
    const pending = this.pendingAsks.get(id);
    if (!pending) return { ok: false, error: "ask_not_found" };
    const message = typeof input.message === "string" ? input.message.trim() : "";

    if (pending.form === "plan") {
      // 잘린 계획은 승인만 막는다. 수정 요청은 그대로 열려 있어 더 짧은 계획을 받을 수 있고,
      // 대기도 유지된다 — 여기서 대기를 풀면 사용자는 답할 자리를 잃는다.
      if (pending.truncated && input.approve === true) return { ok: false, error: "plan_truncated" };
      this.pendingAsks.delete(id);
      if (input.approve === true) {
        pending.settle({ behavior: "allow", updatedInput: { ...pending.input } });
        this.settleAsk(id, "approved", undefined, by);
        return { ok: true, outcome: "approved" };
      }
      if (message.length === 0) {
        this.pendingAsks.set(id, pending);
        return { ok: false, error: "invalid_answer" };
      }
      pending.settle({ behavior: "deny", message });
      this.settleAsk(id, "revised", undefined, by);
      return { ok: true, outcome: "revised" };
    }

    // 물리기 — 답을 주지 않고 나간다. 07번 실측대로 턴은 깨지지 않고 모델이 그 사실을 알고 계속한다.
    if (!Array.isArray(input.answers)) {
      this.pendingAsks.delete(id);
      pending.settle({
        behavior: "deny",
        message: message.length > 0 ? message : "The user dismissed the question without answering.",
      });
      this.settleAsk(id, "dismissed", undefined, by);
      return { ok: true, outcome: "dismissed" };
    }

    const values = input.answers.map((value) => (typeof value === "string" ? value.trim() : ""));
    if (values.length !== pending.questions.length || values.some((value) => value.length === 0)) {
      return { ok: false, error: "invalid_answer" };
    }
    const answers: Record<string, string> = {};
    pending.answerKeys.forEach((key, index) => {
      answers[key] = values[index] ?? "";
    });
    this.pendingAsks.delete(id);
    pending.settle({ behavior: "allow", updatedInput: { ...pending.input, answers } });
    this.settleAsk(id, "answered", pending.questions.map((question, index) => ({
      header: question.header,
      value: values[index] ?? "",
    })), by);
    return { ok: true, outcome: "answered" };
  }

  /** 결말을 저널에 남기고, 남은 대기가 없으면 활동축의 대기 표시를 거둔다. */
  private settleAsk(
    id: string,
    outcome: "answered" | "dismissed" | "approved" | "revised",
    answers?: readonly { readonly header: string; readonly value: string }[],
    by?: ChatOrigin,
  ): void {
    this.push({ kind: "ask-settled", id, outcome, ...(answers ? { answers } : {}), ...(by ? { by } : {}) });
    if (this.pendingAsks.size === 0) {
      this.seed.reportAwaiting(false);
      this.refreshIdleTimer();
    }
  }

  /**
   * 남은 대기를 전부 거절로 접는다. 턴이 끊기거나 세션이 사라지는 자리에서 부른다 — 풀리지 않은
   * promise 하나가 SDK 스트림을 영원히 붙들기 때문이다.
   */
  private abandonAsks(reason: string): void {
    if (this.pendingAsks.size === 0) return;
    for (const [id, pending] of this.pendingAsks) {
      this.pendingAsks.delete(id);
      pending.settle({ behavior: "deny", message: reason });
      this.push({ kind: "ask-settled", id, outcome: "dismissed" });
    }
    this.seed.reportAwaiting(false);
    this.refreshIdleTimer();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.clearIdleTimer();
    this.stepReporter?.dispose();
    // 아직 시작하지 않은 예약은 여기서 거둔다. 남겨 두면 접는 도중에 자기 차례가 와 새 턴을
    // 세우고, dispose는 그 턴의 완주를 기다리며 Objective 삭제·셧다운을 그만큼 붙든다.
    this.queuedDispatches.clear();
    // 건넨 말의 결말은 자식이 말해 주는데, 그 자식을 지금 접는다. 기다리는 쪽을 풀어 주지 않으면
    // 오지 않을 `command_lifecycle`을 영원히 기다린다.
    for (const hosted of this.hostedDispatches.values()) hosted.onSettled?.("unknown");
    this.hostedDispatches.clear();
    this.workflowJobs.clear();
    this.workflowRunListing = null;
    for (const wake of this.workflowReadWaiters.splice(0)) wake();
    this.abandonAsks("The chat session closed before the question was answered.");
    // 세션과 SDK를 먼저 접는다 — 자식이 죽어야 리더 스트림이 끝나고 대기 중인 디스패치가 풀린다.
    // 순서를 뒤집어 턴 완주를 먼저 기다리면, 멈춘 턴 하나가 Objective 삭제·Console 셧다운을
    // 무기한 막는다. 살아 있던 백그라운드 작업도 자식과 함께 거둬진다 — 터미널 세션을 닫는 것과
    // 같은 결말이며, 원장은 아래 리더 종료 경로가 정직하게 닫는다.
    this.lifetime.abort();
    this.lastFailedTurnCodex = null;
    this.armedRecoveryRetry = null;
    this.activeTurnCodexSelection = null;
    this.pendingBackgroundWake = false;
    this.notifyBackgroundJobWaiters();
    const session = this.session;
    this.session = null;
    if (session) {
      this.revokeSessionSlot(session);
      await session.close().catch(() => undefined);
    }
    if (this.childCloseFlight) await this.childCloseFlight.catch(() => undefined);
    if (this.readerDone) await this.readerDone.catch(() => undefined);
    // 줄 서 있던 디스패치를 깨운다. 닫을 턴이 없어 closeTurn이 그냥 돌아가는 경로에서도 이들을
    // 남겨 두면 turnFlight가 영영 착지하지 않아 dispose가 그 자리에서 멈춘다.
    this.releaseTurnCloseWaiters();
    await this.turnFlight.catch(() => undefined);
    // 날고 있는 좌표 심기를 착지시킨다 — 끝난 세션이 뒤늦게 Objective을 고쳐 쓰지 않게.
    if (this.syncFlight) await this.syncFlight.catch(() => undefined);
    // 첫 조회가 파일 생성보다 빨랐을 수 있다 — 더는 메시지가 오지 않으므로 종료 후 한 번 확정한다.
    await this.syncProviderSession().catch(() => undefined);
    // 발급이 아직 날고 있으면 그것부터 착지시킨다 — 먼저 반납하면 뒤늦게 도착한 토큰이 주인
    // 없이 남는다. 반납 자체는 라벨로 지우므로 발급된 적 없는 세션에서도 무해하다.
    if (this.fleetMcpFlight) await this.fleetMcpFlight.catch(() => undefined);
    this.seed.releaseFleetMcpServers?.();
    // 발급이 아직 날고 있으면 착지시킨다 — 트리 자체는 세션의 것이라 여기서 걷지 않는다.
    if (this.claudeSessionFlight) await this.claudeSessionFlight.catch(() => undefined);
    this.claudeSession = null;
    this.listeners.clear();
  }

  /** 도구 이벤트가 지나갈 때 id→이름을 적어 둔다. 결과 요약 정책이 이 축 위에서 결정된다. */
  private rememberTool(event: AgentChatStreamEvent): void {
    // 잡의 종류는 상세를 어디서 읽어야 하는지를 정한다 — 서브에이전트는 전사록, 셸은 출력 파일.
    // 그리고 이 맵이 곧 상세 라우트의 첫 번째 문이다: 여기 없는 id는 파일 시스템에 닿기 전에
    // 거절된다. task_id는 SDK만 발급하므로 브라우저가 지어낸 좌표는 이 문을 통과할 수 없다.
    if (event.kind === "job") {
      this.rememberJobKind(event.id, event.jobKind);
      return;
    }
    if (event.kind !== "tool" && event.kind !== "tool-start") return;
    if (event.id === undefined) return;
    this.toolNames.set(event.id, event.name);
    if (this.toolNames.size > TOOL_NAME_CAP) {
      const oldest = this.toolNames.keys().next();
      if (!oldest.done) this.toolNames.delete(oldest.value);
    }
  }

  /**
   * 잡 하나의 종류를 적는다. 긴 세션에서 무한히 자라지 않게 상한을 두고 오래된 것부터 버리되, 아직
   * 살아 있는 잡은 건너뛴다 — 그 종류는 활동축이 지금 읽고 있고, 잃으면 축이 무의견으로 굳는다.
   */
  private rememberJobKind(jobId: string, kind: AgentChatJobKind, incoming?: ReadonlySet<string>): void {
    this.jobKinds.set(jobId, kind);
    if (this.jobKinds.size <= JOB_KIND_CAP) return;
    for (const oldest of this.jobKinds.keys()) {
      if (this.liveJobs.has(oldest) || incoming?.has(oldest) === true) continue;
      this.jobKinds.delete(oldest);
      return;
    }
  }

  /**
   * 살아 있는 작업 목록이 알려 준 종류를 적어 둔다.
   *
   * `background_tasks_changed`는 `task_type`을 싣고 오지만 스트림 이벤트(`jobs`)는 id만 나른다 —
   * 화면은 종류를 이미 첫 등장(`job`)에서 받았기 때문이다. 활동축은 사정이 다르다: 셸을 세지
   * 않으려면 이 목록에서 처음 본 잡의 종류도 알아야 하고, 그 값은 원본 메시지에만 있다.
   */
  private rememberJobKinds(tasks: Extract<RuntimeEvent, { kind: "tasks" }>["tasks"]): void {
    // 이 목록은 `trackJob`이 `liveJobs`를 갈아 끼우기 전에 도착한다 — 그래서 상한을 넘길 때
    // 살아 있는 잡만 지키면 지금 막 실려 온 잡의 종류가 그 자리에서 버려진다. 이번 목록도 함께 지킨다.
    const incoming = new Set(tasks.map((task) => task.taskId));
    for (const task of tasks) {
      // 종류를 싣지 않은 행은 종류에 대해 아무 말도 하지 않은 것이다. 그것을 `other`로 적으면 첫 등장이
      // 알려 준 종류를 지워, 도는 워크플로가 그 자리에서 축에서 사라진다.
      if (task.taskKind === undefined) continue;
      this.rememberJobKind(task.taskId, task.taskKind, incoming);
    }
  }

  /**
   * 이번 assistant 줄이 낸 도구 호출들의 `description`을 붙잡아 둔다.
   *
   * 여기가 그 문장이 서버에 닿는 첫 자리이고, 그래서 잡 제목의 원본이다. 뒤따라 오는
   * `task_started`도 같은 문장을 싣지만 그것은 자식의 태스크 레코드를 지나온 사본이며,
   * 그 경로에서만 CJK가 깨지는 것이 보고됐다(`toolTitles` 참조).
   *
   * 도구 이름과 달리 이벤트를 거치지 않고 원본 메시지에서 직접 읽는다 — 스텝 이벤트는
   * description을 나르지 않고, 나르게 만들면 브라우저로 가는 어휘에 쓰이지 않는 필드가 하나
   * 늘어난다. 이 값은 서버 안에서만 산다.
   */
  private rememberToolTitle(callId: string, input: unknown): void {
    if (!input || typeof input !== "object" || Array.isArray(input)) return;
    const description = (input as { readonly description?: unknown }).description;
    if (typeof description !== "string" || description.length === 0) return;
    this.toolTitles.set(callId, description);
    if (this.toolTitles.size > TOOL_NAME_CAP) {
      const oldest = this.toolTitles.keys().next();
      if (!oldest.done) this.toolTitles.delete(oldest.value);
    }
  }

  /**
   * init이 실어 온 스킬 이름을 적어 둔다.
   *
   * `supportedCommands()`가 내장 명령과 스킬을 한 타입으로 섞어 주고 카테고리를 말하지 않으므로,
   * 이 이름 집합이 둘을 가르는 유일한 근거다. init은 세션당 한 번 오고, 못 받으면 집합은 비어
   * 있다 — 그때 덱은 전부 명령으로 세운다(틀린 카테고리보다 한 카테고리가 낫다).
   */
  /** 자식이 init 에서 광고한 도구 이름 — 이 프로세스가 모델에게 내놓은 실제 목록이다. init 을 아직 못 봤으면 null. */
  private advertisedToolNames: readonly string[] | null = null;
  /** 자식이 init 에서 광고한 도구 이름. 모르면 null — 없는 목록은 누락의 증거가 아니다. */
  readAdvertisedTools(): readonly string[] | null {
    return this.advertisedToolNames;
  }

  private rememberInventory(event: Extract<RuntimeEvent, { kind: "inventory" }>): void {
    if (event.tools) this.advertisedToolNames = [...event.tools];
    // 더한다 — reloadSkills가 이미 채워 둔 이름을 지우면 그쪽만 아는 스킬이 명령으로 되돌아간다.
    for (const name of event.skills ?? []) this.skillNames.add(name);
  }

  /**
   * 자식이 "받아 주는 목록이 바뀌었다"고 알려 왔다(`/reload-skills` 실측). 캐시를 버려 다음
   * 읽기가 다시 묻게 한다.
   *
   * 이 신호를 놓치면 덱은 세션이 접힐 때까지 낡은 목록을 세운다 — 방금 추가한 스킬이 보이지
   * 않는데 화면은 아무 말도 하지 않는 상태다. 원본 두 축만 비우고 `skillNames`는 남기는 이유는
   * 그 집합이 세 출처의 합집합이고, 사라진 스킬을 명령 칸으로 되돌리는 것이 낡은 채로 두는 것보다
   * 나쁘기 때문이다(잘못된 칸에 서면 정책표가 그것을 내장 명령으로 재단한다).
   */
  private invalidateCatalog(): void {
    this.rawCommands = null;
    this.rawAgents = null;
  }

  /**
   * 결말 알림이 알려 준 출력 파일 경로를 적어 둔다.
   *
   * 이 경로를 우리가 재구성하지 않는 이유는 실측이다: 셸 출력은 격리 config dir이 아니라 CLI가
   * 고른 **별개의 임시 뿌리** 아래 `<slug>/<sessionId>/tasks/<taskId>.output`에 앉는다. 그 뿌리는
   * 우리가 정하지도, 알 수도 없다 — SDK가 말해 주는 좌표가 유일한 권위다.
   */
  private rememberJobOutput(id: string, file: string | undefined): void {
    if (id.length === 0) return;
    if (typeof file !== "string" || !path.isAbsolute(file)) return;
    this.jobOutputs.set(id, file);
    if (this.jobOutputs.size > JOB_KIND_CAP) {
      const oldest = this.jobOutputs.keys().next();
      if (!oldest.done) this.jobOutputs.delete(oldest.value);
    }
  }

  /**
   * 잡 하나의 상세를 읽는다 — 서브에이전트의 도구 발자국, 또는 셸 출력의 꼬리.
   *
   * 워크플로는 여기서 답하지 않는다: 단계 트리가 이미 맥박으로 흐르고 있어 그것이 곧 상세다.
   *
   * 두 좌표의 출처가 다르다. 셸 출력은 **SDK가 알려 준 경로**를 그대로 쓴다(재구성 불가 — 위 참조).
   * 서브에이전트 전사록은 이 세션의 격리 config dir 아래 부모 트랜스크립트와 나란한 자리에서
   * 읽는다. SDK의 `getSubagentMessages`를 쓸 수 없어서다: 그 함수는 config dir을 인자로 받지 않고
   * 프로세스 환경에서 찾는데(0.3.212 확인) Chat Mode 세션은 저마다 격리된 dir을 쓰므로, Console
   * 프로세스에서 부르면 언제나 남의 뿌리를 뒤진다.
   *
   * 어느 쪽도 못 찾으면 null을 돌려 화면이 "없다"고 말하게 둔다 — 배치가 바뀌는 날 조용히 틀린
   * 것을 보이는 것보다 낫다.
   */
  async readJobDetail(jobId: string): Promise<AgentChatJobDetail | null> {
    if (this.disposed) return null;
    // 파일 이름의 일부가 될 값이다. 맵 조회가 이미 막지만, 경로를 짓는 자리에서 한 번 더 본다.
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) return null;
    const kind = this.jobKinds.get(jobId);
    if (kind !== "agent" && kind !== "shell") return null;
    if (kind === "shell") {
      const file = this.jobOutputs.get(jobId);
      if (file === undefined) return null;
      return await this.readShellTail(file);
    }
    const dir = await this.resolveJobSessionDir();
    if (dir === null) return null;
    // 전사록도 같은 이유로 창을 둔다 — 도구 결과가 큰 에이전트의 전사록은 작업 길이에 비례해
    // 자라고, 발자국이 최근 200스텝만 남기는 것과 무관하게 파일 전체가 메모리에 올라온다.
    // 창을 셸보다 넉넉히 잡는 이유는 한 줄이 훨씬 무겁기 때문이다(실측 표본 19줄 126KB).
    const base = path.join(dir, "subagents", `agent-${jobId}`);
    const window = await readFileTail(`${base}.jsonl`, JOB_TRANSCRIPT_READ_BYTES);
    if (window === null) return null;
    const trail = chatSubagentTrailFromTranscript(window.text, JOB_DETAIL_OPTIONS(this.seed.cwd));
    // 신원은 전사록과 별개의 파일이고 없을 수 있다 — 없다고 발자국까지 버리지 않는다.
    const identity = await this.readJobIdentity(`${base}.meta.json`);
    return {
      kind: "agent",
      steps: trail.steps,
      truncated: trail.truncated || window.headCut,
      ...(identity !== null ? { identity } : {}),
    };
  }

  private async readJobIdentity(file: string): Promise<AgentChatJobIdentity | null> {
    try {
      // 메타는 한 줄짜리 JSON이라 창을 두지 않는다. 자식이 아직 쓰지 않았으면 ENOENT로 떨어진다.
      const raw = await fs.readFile(file, "utf8");
      return chatSubagentIdentity(raw, { cwd: this.seed.cwd });
    } catch {
      return null;
    }
  }

  private async readShellTail(file: string): Promise<AgentChatJobDetail | null> {
    const window = await readFileTail(file, JOB_TAIL_READ_BYTES);
    if (window === null) return null;
    const tail = chatShellTailFromOutput(window.text, JOB_DETAIL_OPTIONS(this.seed.cwd));
    return { kind: "shell", tail: tail.tail, truncated: tail.truncated || window.headCut };
  }

  /**
   * 워크플로 맥박을 원장에 싣기 전에, 이미 아는 실제 모델을 얹고 아직 모르는 칸은 자식
   * 전사록에서 읽는다. 요청·부모 핀은 매퍼가 이미 버렸다.
   */
  private ingestWorkflowProgress(
    event: Extract<AgentChatStreamEvent, { readonly kind: "job-progress" }>,
    steps: Extract<RuntimeEvent, { kind: "task" }>["steps"],
    options: ChatEventMapOptions,
  ): void {
    const slots = chatWorkflowAgentSlotsOf(steps, options);
    if (slots.length > 0) {
      const job = this.ensureWorkflowJob(event.id);
      job.keys = slots.map((slot) => slot.key);
      for (const slot of slots) {
        if (slot.key === undefined || slot.agentId === undefined) continue;
        job.idsByKey.set(slot.key, slot.agentId);
      }
    }
    this.ingest(this.paintWorkflowModels(event));
    void this.enrichWorkflowProgress(event.id);
  }

  private ensureWorkflowJob(jobId: string): WorkflowJobModelState {
    const held = this.workflowJobs.get(jobId);
    if (held) return held;
    const created = {
      keys: [] as readonly (string | undefined)[],
      idsByKey: new Map<string, string>(),
      models: new Map<string, string>(),
      files: new Map<string, string>(),
      bytes: new Map<string, number>(),
      reading: new Set<string>(),
    };
    this.workflowJobs.set(jobId, created);
    return created;
  }

  private workflowAgentIds(job: WorkflowJobModelState): readonly (string | undefined)[] {
    return job.keys.map((key) => (key === undefined ? undefined : job.idsByKey.get(key)));
  }

  private paintWorkflowModels(
    event: Extract<AgentChatStreamEvent, { readonly kind: "job-progress" }>,
  ): Extract<AgentChatStreamEvent, { readonly kind: "job-progress" }> {
    if (event.stages === undefined || event.stages.length === 0) return event;
    const job = this.workflowJobs.get(event.id);
    if (job === undefined || job.keys.length === 0) return event;
    const stages = overlayWorkflowActualModels(event.stages, this.workflowAgentIds(job), job.models);
    return stages === event.stages ? event : { ...event, stages };
  }

  /**
   * 원장에 더 이상 없는 잡의 모델 좌표를 버린다. 읽고 있는 잡은 끝까지 두고, 살아 있는 잡과
   * 저널이 아직 재생할 잡은 남긴다.
   */
  private pruneWorkflowJobs(): void {
    const retained = new Set<string>(this.liveJobs);
    for (const { event } of this.journal) {
      if (event.kind === "job" || event.kind === "job-progress" || event.kind === "job-end") retained.add(event.id);
    }
    for (const [jobId, job] of this.workflowJobs) {
      if (retained.has(jobId) || job.reading.size > 0) continue;
      this.workflowJobs.delete(jobId);
    }
  }

  /**
   * 자식 전사록 꼬리에서 실제 응답 모델을 읽는다. 파일을 못 찾으면 다음 맥박이 다시 시도한다.
   * 이미 아는 칸도 파일이 커졌으면 다시 읽는다 — fallback이 마지막 assistant.model을 바꾸기 때문이다.
   */
  private async enrichWorkflowProgress(jobId: string): Promise<void> {
    if (this.disposed) return;
    const job = this.workflowJobs.get(jobId);
    if (job === undefined) return;
    const pending: string[] = [];
    for (const id of this.workflowAgentIds(job)) {
      if (id === undefined || !AGENT_COORD_RE.test(id)) continue;
      if (job.reading.has(id)) continue;
      pending.push(id);
    }
    if (pending.length === 0) return;
    for (const id of pending) job.reading.add(id);
    try {
      await Promise.all(pending.map((id) => this.withWorkflowReadSlot(async () => {
        const file = await this.locateWorkflowAgentTranscript(jobId, id);
        if (file === null || this.disposed) return;
        const held = this.workflowJobs.get(jobId);
        if (held === undefined) return;
        const size = await fs.stat(file).then((info) => info.size).catch(() => null);
        if (size === null) return;
        if (size === held.bytes.get(id) && held.models.has(id)) return;
        const model = await this.readActualModelFromTranscript(file);
        held.bytes.set(id, size);
        if (model === undefined) return;
        held.models.set(id, model);
      })));
    } finally {
      const held = this.workflowJobs.get(jobId);
      if (held) for (const id of pending) held.reading.delete(id);
    }
    if (this.disposed) return;
    this.republishWorkflowProgress(jobId);
    this.pruneWorkflowJobs();
  }

  private republishWorkflowProgress(jobId: string): void {
    const held = this.journal.findLast((entry) => entry.event.kind === "job-progress" && entry.event.id === jobId);
    if (held === undefined || held.event.kind !== "job-progress") return;
    const painted = this.paintWorkflowModels(held.event);
    if (painted === held.event) return;
    this.ingest(painted);
  }

  private async withWorkflowReadSlot<T>(work: () => Promise<T>): Promise<T> {
    while (!this.disposed && this.workflowReadsActive >= WORKFLOW_READ_CONCURRENCY) {
      await new Promise<void>((resolve) => {
        this.workflowReadWaiters.push(resolve);
      });
    }
    this.workflowReadsActive += 1;
    try {
      return await work();
    } finally {
      this.workflowReadsActive -= 1;
      this.workflowReadWaiters.shift()?.();
    }
  }

  /**
   * 꼬리에서 완전한 assistant 레코드를 찾을 때까지 창만 넓힌다. 파일 전체를 올리지는 않는다.
   */
  private async readActualModelFromTranscript(file: string): Promise<string | undefined> {
    for (const windowBytes of JOB_MODEL_READ_WINDOWS) {
      const window = await readFileTail(file, windowBytes);
      if (window === null) return undefined;
      const model = chatActualModelFromTranscript(window.text);
      if (model !== undefined || !window.headCut) return model;
    }
    return undefined;
  }

  /**
   * 워크플로 에이전트 전사록. 일반 서브에이전트는 `subagents/agent-<id>.jsonl`이고, 워크플로
   * 자식은 `subagents/workflows/<run>/agent-<id>.jsonl`에 앉는다(Claude Code 실측). 경로 자체는
   * 브라우저로 나가지 않는다.
   */
  private async locateWorkflowAgentTranscript(jobId: string, agentId: string): Promise<string | null> {
    const job = this.workflowJobs.get(jobId);
    const cached = job?.files.get(agentId);
    if (cached !== undefined && await isExistingFile(cached)) return cached;
    const dir = await this.resolveJobSessionDir();
    if (dir === null) return null;
    const subagents = path.join(dir, "subagents");
    const direct = path.join(subagents, `agent-${agentId}.jsonl`);
    if (await isExistingFile(direct)) {
      this.workflowJobs.get(jobId)?.files.set(agentId, direct);
      return direct;
    }
    const found = await this.findWorkflowRunTranscript(subagents, agentId);
    if (found !== null) this.workflowJobs.get(jobId)?.files.set(agentId, found);
    return found;
  }

  private async findWorkflowRunTranscript(subagents: string, agentId: string): Promise<string | null> {
    const root = path.join(subagents, "workflows");
    const names = await this.listWorkflowRunDirs(root);
    for (const name of names) {
      const candidate = path.join(root, name, `agent-${agentId}.jsonl`);
      if (await isExistingFile(candidate)) return candidate;
    }
    if (this.workflowRunListing?.root === root) {
      this.workflowRunListing = null;
      const refreshed = await this.listWorkflowRunDirs(root);
      for (const name of refreshed) {
        const candidate = path.join(root, name, `agent-${agentId}.jsonl`);
        if (await isExistingFile(candidate)) return candidate;
      }
    }
    return null;
  }

  private async listWorkflowRunDirs(root: string): Promise<readonly string[]> {
    if (this.workflowRunListing?.root === root) return this.workflowRunListing.names;
    const runs = await fs.readdir(root, { withFileTypes: true }).catch(() => null);
    if (runs === null) return [];
    const names = runs.filter((run) => run.isDirectory() && AGENT_COORD_RE.test(run.name)).map((run) => run.name);
    this.workflowRunListing = { root, names };
    return names;
  }

  /**
   * 이 세션의 부산물(서브에이전트 전사록·도구 결과)이 앉은 디렉터리.
   *
   * 트랜스크립트가 앉은 자리를 그대로 따라간다 — 공유 홈에는 남의 세션도 함께 살아서
   * "projects 아래 디렉터리가 하나뿐"이라는 지름길이 성립하지 않기 때문이다.
   */
  private async resolveJobSessionDir(): Promise<string | null> {
    const sessionId = this.latestSessionId;
    if (!sessionId) return null;
    const transcriptPath = await this.locateTranscript(sessionId);
    if (!transcriptPath) return null;
    return path.join(path.dirname(transcriptPath), sessionId);
  }

  /**
   * 자식이 도구를 쓰기 전에 부르는 자리. 대화형 도구 둘만 여기서 멈춰 사용자를 기다리고,
   * 나머지는 즉시 통과한다.
   *
   * 반환 promise는 answer()가 풀 때까지 열려 있고, 그동안 SDK 스트림도 함께 멈춘다 — 그것이
   * 이 기능의 작동 방식이자 위험이다. 그래서 푸는 자리를 셋으로 못 박고(answer·중단·dispose),
   * 형태를 못 읽은 입력은 카드를 세우지 않고 그냥 통과시킨다.
   */
  private async askUser(
    name: string,
    input: Readonly<Record<string, unknown>>,
    context: { readonly toolUseId: string; readonly signal: AbortSignal },
  ): Promise<{ behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message: string }> {
    if (!AGENT_CHAT_ASK_TOOLS.has(name)) return { behavior: "allow" };
    // 도구 목록에서 이미 빠지므로 여기 닿는 질문은 없어야 한다 — 닿으면 카드도 대기도 세우지 않고 거절한다.
    // 계획 승인(ExitPlanMode)도 도구 목록에서 빠진다 — 이 거절 밖이며, 닿으면 지난 세션과 같은 카드를 세운다.
    if (name === "AskUserQuestion") return { behavior: "deny", message: USER_QUESTIONS_OFF };
    const id = context.toolUseId.length > 0 ? context.toolUseId : `ask-${this.seq + 1}`;
    const parsed = agentChatAskFromToolInput(name, id, input);
    if (!parsed) return { behavior: "allow" };
    const ask = parsed.event;
    if (this.disposed) return { behavior: "deny", message: "The chat session is closing." };

    // 이미 끊긴 턴에는 카드를 세우지 않는다. AbortSignal은 지나간 abort를 재생하지 않으므로,
    // 등록 전에 끊겼다면 아래 리스너는 영영 불리지 않는다 — 턴 종료의 abandonAsks가 결국
    // 거두긴 하지만, 그 사이 이미 끝난 턴의 질문이 화면에 서고 사이드바가 대기라고 말한다.
    if (context.signal.aborted) {
      return { behavior: "deny", message: "The turn ended before the question was answered." };
    }

    return new Promise((resolve) => {
      let settled = false;
      const settle = (permission: { behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message: string }): void => {
        if (settled) return;
        settled = true;
        context.signal.removeEventListener("abort", onAbort);
        resolve(permission);
      };
      function onAbort(): void {
        settle({ behavior: "deny", message: "The turn ended before the question was answered." });
      }
      // 턴이 끊기면 카드도 끝난다. 이 배선이 없으면 중단된 턴의 질문이 맵에 남아, 다음 턴이
      // 시작될 때까지 사이드바가 대기라고 말한다.
      context.signal.addEventListener("abort", onAbort, { once: true });
      this.pendingAsks.set(id, {
        form: ask.form,
        input,
        questions: ask.questions ?? [],
        answerKeys: parsed.answerKeys,
        truncated: ask.truncated === true,
        settle: (permission) => {
          settle(permission);
          this.pendingAsks.delete(id);
        },
      });
      this.clearIdleTimer();
      this.push(ask);
      this.seed.reportAwaiting(true);
    });
  }

  /**
   * 자식에게 문맥 **내역**을 묻고, 답이 오면 저널에 싣는다. 두 경계에서 불린다 — 턴을 보내기
   * 직전(`"start"`)과 턴이 닫힌 직후(`"end"`).
   *
   * 왕복이 느리다는 것이 이 배선의 전제다(실측 21~88초, 요청 하나에 약 30초, 직렬 큐). 그래서
   * 총량은 이 채널에 맡기지 않고 `message_delta` usage가 진다. 여기서 얻는 것은 카테고리 분해 —
   * 그것만은 control 채널이 유일한 출처다.
   *
   * 턴 중에는 아예 묻지 않는다. 자식이 턴이 시작되면 control을 닫아 +0ms의 요청만 답을 받고
   * 그 뒤는 전부 "Query closed before response received"로 끝난다(실측). 유휴 폴링도 하지 않는다 —
   * 답은 오지만 요청마다 30초를 태우고 큐만 밀린다.
   *
   * 응답을 기다리지 않는 이유는 스트림 때문이다: 여기서 await하면 첫 메시지 소비가 그만큼 늦다.
   */
  private requestContextSnapshot(session: RuntimeSession, asOf: "start" | "end"): void {
    // 앞선 요청이 떠 있으면 던지지 않는다. 겹쳐 던진 만큼 자식이 직렬로 밀어내므로, 두 번째 답은
    // 첫 번째보다 30초 늦게 오고 그 사이 경계는 이미 지나가 있다.
    if (this.contextInFlight) return;
    // 응답은 이 턴이 **끝난 뒤에** 도착한다(실측: turn-end → context). 그래서 어느 턴의 값인지를
    // 세대로 붙들어 둔다 — 다음 턴이 이미 시작했다면 이 값은 그 턴의 것이 아니고, 그대로 실으면
    // 리듀서가 남의 턴에 붙여 증가분을 한 턴씩 밀어 버린다. 새 턴은 자기 스냅숏을 따로 받는다.
    const generation = ++this.contextGeneration;
    this.contextInFlight = true;
    const settle = (usage: RuntimeContextUsage | undefined): void => {
      this.contextInFlight = false;
      if (usage && generation === this.contextGeneration) this.pushContext(usage, asOf);
    };
    // 이 표시 하나 때문에 턴이 죽어서는 안 된다. 계약상 이 메서드는 있어야 하지만, 없거나 동기로
    // 던지는 런이 오면 그 예외는 턴 루프까지 올라가 대화 전체를 실패로 닫는다(실측: 계약을
    // 따르지 않는 대역 하나가 세션 테스트 10건을 그렇게 무너뜨렸다).
    try {
      if (!session.getContextUsage) { this.contextInFlight = false; return; }
      void session.getContextUsage().then(settle, () => {
        this.contextInFlight = false;
      });
    } catch {
      // 문맥 표시가 없는 턴은 여전히 온전한 턴이다.
      this.contextInFlight = false;
    }
  }

  /**
   * 턴 시작 시점의 문맥을 저널에 심는다.
   *
   * 총량을 vendor의 `total`이 아니라 **카테고리 합으로 다시 세는** 이유는 실측이다: 게이트웨이
   * 세션에서 그 값(24,948)은 카테고리 합(129,670)과 크게 어긋났다 — 전자는 게이트웨이가 실제로
   * 읽은 토큰이고 후자는 CLI가 센 로컬 배분이다. 화면은 내역과 총량을 나란히 세우므로 둘이
   * 다른 셈을 쓰면 사용자가 보는 자리에서 모순이 드러난다. 내역이 곧 총량이어야 한다.
   *
   * 예약분(자동 압축 여유)과 남은 자리는 **쓴 것이 아니다**. 같은 목록에 두면 합이 언제나 창
   * 전체가 되어 미터가 항상 100%를 가리킨다.
   */
  private pushContext(usage: RuntimeContextUsage, asOf: "start" | "end"): void {
    const categories = usage.breakdown ?? [];
    const spent = categories.filter((category) =>
      !category.deferred && category.tokens > 0 && !CONTEXT_UNSPENT.has(category.label));
    const reserved = categories.find((category) => category.label === CONTEXT_RESERVED_NAME);
    const window = this.realWindow();
    const slices = spent.map((category) => ({
      name: category.label,
      tokens: window ? window.unproject(category.tokens) : category.tokens,
    }));
    // 내역을 내지 않는 런타임은 점유 총량만 말한다 — 그때는 그 수가 총량이다.
    const total = categories.length > 0 ? slices.reduce((sum, slice) => sum + slice.tokens, 0) : usage.usedTokens ?? 0;
    this.lastContextTotal = total;
    const compactAt = usage.compactAtTokens ?? null;
    const memoryFiles = usage.memoryFiles ?? [];
    const detailRows = contextDetailRowsOf(
      usage,
      window ? window.unproject : undefined,
      {
        ...(this.fleetMcpServers?.length ? { fleetMcpServers: this.fleetMcpServers.map((server) => server.name) } : {}),
        ...(this.claudeSession?.pluginDirs?.length ? { fleetPluginDirs: this.claudeSession.pluginDirs } : {}),
        claudeHomeDir: this.seed.claudeConfigDir,
        ...(this.seed.additionalDirectories?.length ? { theaterDirs: this.seed.additionalDirectories } : {}),
        cwd: this.seed.cwd,
        ...(this.seed.ignoreCwdAsProject ? { ignoreCwdAsProject: true } : {}),
        readsUserClaudeHome: true,
      },
    );
    this.push({
      kind: "context",
      asOf,
      total,
      max: window ? window.max : usage.windowTokens ?? fallbackContextWindow(this.coordinates.model),
      // 예약분은 되돌리지 않고 **갈아 끼운다**. 자식의 값은 자기 좌표의 여유(max − compactAt)이고
      // 실제 여유는 정책이 정하는 다른 수다 — 같은 비율로 늘리면 있지도 않은 자리를 예약해 둔다.
      ...(window
        ? (window.max > window.compactAt ? { reserved: window.max - window.compactAt } : {})
        : (reserved && reserved.tokens > 0 ? { reserved: reserved.tokens } : {})),
      ...(compactAt === null ? {} : { compactAt: window ? window.compactAt : compactAt }),
      slices,
      ...(memoryFiles.length > 0
        ? { memoryFiles: memoryFiles.map((file) => ({ name: file.path, tokens: window ? window.unproject(file.tokens) : file.tokens })) }
        : {}),
      ...(detailRows.mcpTools.length > 0 ? { mcpTools: detailRows.mcpTools } : {}),
      ...(detailRows.skills.length > 0 ? { skills: detailRows.skills } : {}),
    });
  }

  /**
   * 턴이 도는 동안 총량을 흘린다. 미터가 이 턴을 따라 움직이는 유일한 경로다.
   *
   * 읽는 것은 `message_delta`의 usage **하나뿐**이며, 그것은 소거로 남은 결과다(실측):
   * `message_start`와 완성 `assistant`의 usage는 언제나 0으로 오고, `result.usage`는 그 턴의 모든
   * 모델 호출을 **합산한** 값이어서 창 점유가 아니다 — 도구를 다섯 번 돈 턴에서 61,630이었고 같은
   * 순간의 실제 점유는 15,785였다. 그것을 총량으로 쓰면 미터가 네 배로 뛴다.
   *
   * 서브에이전트의 usage도 제외한다. 그 창은 부모의 창이 아니다.
   */
  private trackLiveContext(usage: RuntimeContextUsage): void {
    const total = usage.usedTokens;
    if (total === undefined) return;
    const window = this.realWindow();
    const live = window ? window.unproject(total) : total;
    // 같은 수를 다시 실으면 구독자가 같은 렌더를 한 번 더 한다. 델타는 모델 호출마다 오므로
    // 도구 하나가 아무것도 더하지 않은 호출에서 그런 일이 실제로 생긴다.
    if (this.liveContextTotal === live) return;
    this.liveContextTotal = live;
    this.lastContextTotal = live;
    this.pushEphemeral({
      kind: "context-live",
      total: live,
      max: window ? window.max : usage.windowTokens ?? fallbackContextWindow(this.coordinates.model),
    });
  }

  /**
   * 카탈로그 창과 그 창의 압축 지점. 토큰은 다시 스케일하지 않는다.
   *
   * `null`은 시드에 카탈로그 창이 없다는 뜻이다. 그때는 자식이 말한 수를 그대로 둔다.
   */
  private realWindow(): {
    readonly max: number;
    readonly compactAt: number;
    readonly unproject: (tokens: number) => number;
  } | null {
    const max = this.coordinates.contextWindow;
    if (typeof max !== "number" || !Number.isFinite(max) || max <= 0) return null;
    const ceiling = this.seed.compactCeiling ?? null;
    return {
      max,
      compactAt: compactThresholdTokens(max, ceiling),
      unproject: (tokens) => tokens,
    };
  }

  private push(event: AgentChatStreamEvent, at = Date.now()): void {
    const entry: AgentChatJournalEvent = { seq: ++this.seq, at, event };
    // 잡의 맥박은 누적이 아니라 스냅숏이다 — 매번 그 잡의 단계 트리 전체를 다시 실어 오고,
    // 리듀서도 통째로 갈아 끼운다. 저널에 겹겹이 쌓으면 재접속이 이미 지나간 트리를 수십 번
    // 되재생하고, 상한(JOURNAL_CAP)에 걸린 세션에서는 그 무게가 디스패치·응답·잡 시작 같은
    // 되돌릴 수 없는 이력을 앞에서부터 밀어낸다. 같은 잡의 이전 맥박은 자리를 비켜 준다.
    if (event.kind === "job-progress") {
      const at = this.journal.findIndex((held) => held.event.kind === "job-progress" && held.event.id === event.id);
      if (at >= 0) this.journal.splice(at, 1);
    }
    this.journal.push(entry);
    if (this.journal.length > JOURNAL_CAP) this.journal.splice(0, this.journal.length - JOURNAL_CAP);
    this.pruneWorkflowJobs();
    for (const listener of this.listeners) listener(entry);
  }

  /**
   * 라이브 구독자에게만 흘리고 저널에는 남기지 않는다 — 글자 단위 델타를 저널(cap 2000)에
   * 쌓으면 즉시 소진된다. 재접속 리플레이는 완성 text 이벤트(병합본)로 같은 내용을 복원하고,
   * 그 완성 이벤트가 델타 유실의 정정 앵커를 겸한다. seq는 저널과 한 축을 공유한다.
   */
  private pushEphemeral(event: AgentChatStreamEvent): void {
    const entry: AgentChatJournalEvent = { seq: ++this.seq, at: Date.now(), event };
    for (const listener of this.listeners) listener(entry);
  }

  /**
   * admiral이 확정한 이 세션의 좌표를 한 번만 받아 둔다.
   *
   * 두 번 받으면 안 된다 — 두 번째 호출은 같은 트리에 홀더를 하나 더 세우고, dispose가 반납하는
   * 것은 마지막 것뿐이라 첫 홀더가 영원히 남는다. 발급자가 없는 seed(테스트·구세대 배선)는
   * 여기서 실패하고, 그 실패가 곧 `chat_session_unavailable`이다.
   */
  private async resolveClaudeSession(): Promise<ClaudeSessionHandle> {
    if (this.claudeSession) return this.claudeSession;
    if (!this.claudeSessionFlight) {
      this.claudeSessionFlight = (async () => {
        const resolve = this.seed.resolveClaudeSession;
        if (!resolve) throw new Error("Fleet plugin session resolver is unavailable");
        try {
          const handle = await resolve();
          this.claudeSession = handle;
          return handle;
        } catch (error) {
          this.seed.onClaudeSessionFailed?.();
          throw error;
        }
      })().finally(() => {
        this.claudeSessionFlight = null;
      });
    }
    return this.claudeSessionFlight;
  }

  /**
   * Fleet MCP 좌표를 세션당 한 번 발급해 캐시한다. 발급자가 없는 seed(테스트·구세대 배선)는
   * 빈 목록으로 내려가고, 그 세션은 Fleet 도구 없이 돈다.
   */
  private async ensureFleetMcpServers(target: RuntimeInputsTarget = {}): Promise<readonly ServedMcpServer[]> {
    if (this.fleetMcpServers) return this.fleetMcpServers;
    const resolve = this.seed.resolveFleetMcpServers;
    if (!resolve) return [];
    if (!this.fleetMcpFlight) {
      this.fleetMcpFlight = (async () => {
        const servers = await resolve(target);
        this.fleetMcpServers = servers;
        return servers;
      })().finally(() => {
        this.fleetMcpFlight = null;
      });
    }
    return this.fleetMcpFlight;
  }

  /**
   * 첫 턴을 기다리지 않고 자식을 연다. 자식이 떠 있어야 세션 목록에 이름으로 등록되고, 그래야
   * 다른 세션의 `SendMessage`가 프롬프트를 받기 전인 채팅에도 닿는다 — 터미널 패널이 뜨자마자
   * CLI가 서는 것과 같은 자리다.
   *
   * 기다리지 않고 실패도 삼킨다. 여기서 못 연 세션은 첫 메시지가 같은 비행으로 다시 열고, 그
   * 실패는 그 턴이 채팅 저널에 말한다.
   */
  open(): void {
    if (this.disposed) return;
    void this.prepare().catch(() => undefined);
  }

  /** 명시적으로 SDK 주소를 준비한다. 실패는 muster 호출자에게 그대로 돌아간다. */
  async prepare(): Promise<void> {
    if (this.disposed) throw new Error("chat_session_disposed");
    await this.ensureSession();
  }

  /**
   * Claude 자식을 다시 열 때 실제 재개 가능한 최신 좌표로 요청을 맞춘다.
   * - 라이브 Claude 자식에서 관측한 id의 전사록이 실제로 존재하면 그 id를 resume한다(fresh 시작·회전·/clear 뒤 포함).
   * - `/clear` 뒤 아직 새 전사록이 없으면 이전 resume 좌표로 되돌아가지 않고 새 세션으로 연다.
   * - 첫 기동이나 전사록 생성 전 prepare-only 상태는 초기 정책(fresh/resume/`markNextOpenFresh`)을 그대로 따른다.
   */
  private async resolveClaudeOpenPolicy(base: ClaudeSessionHandle): Promise<ClaudeSessionHandle> {
    if (!base.sdk?.request) return base;
    const observed = this.observedClaudeSessionId;
    if (observed !== null && await this.locateTranscript(observed) !== null) {
      const { sessionId: _sessionId, resume: _resume, forkSession: _forkSession, ...rest } = base.sdk.request;
      return {
        ...base,
        sdk: { ...base.sdk, request: { ...rest, resume: observed } },
      };
    }
    if (this.contextCleared) {
      const { sessionId: _sessionId, resume: _resume, forkSession: _forkSession, ...rest } = base.sdk.request;
      return {
        ...base,
        sdk: { ...base.sdk, request: { ...rest, sessionId: observed ?? randomUUID() } },
      };
    }
    return base;
  }

  /**
   * 자식 하나를 열고, 그 스트림을 끝까지 소진하는 리더를 세운다. 세션당 한 번이다.
   *
   * 턴이 아니라 세션이 실행 정책을 소유한다 — 모델·강도·doctrine·도구 좌표·cwd는 자식이 사는
   * 동안 바뀌지 않고, 바뀌어야 한다면 그것은 이 세션을 접고 새로 여는 사건이다.
   */
  private async ensureSession(initialCodexSelection?: CodexPinnedSelection): Promise<RuntimeSession> {
    this.clearIdleTimer();
    if (this.childCloseFlight) await this.childCloseFlight;
    if (this.disposed) throw new Error("chat session disposed");
    if (this.session) {
      this.refreshIdleTimer();
      return this.session;
    }
    if (!this.sessionFlight) {
      this.sessionFlight = (async () => {
        try {
          // 세션 좌표를 확정하지 못하면 정책 훅·도구 좌표·모델 정책이 없는 세션이 된다. 그런 세션을
          // 조용히 계속 돌리면 같은 Objective을 다르게 연 세션과 능력이 갈리고 그 차이는 화면에
          // 드러나지 않는다 — 구체 코드를 저널에 남기고 턴을 실패시킨다. 실패한 턴이 무장 해제된
          // 세션보다 낫다.
          const basePolicy = await this.resolveClaudeSession()
            .catch((error: unknown) => {
              this.push({ kind: "error", code: "chat_session_unavailable" });
              throw error instanceof Error ? error : new Error("Fleet plugin session unavailable");
            });
          const policy = await this.resolveClaudeOpenPolicy(basePolicy);
          const codexSlot = this.seed.codexTurns && runtimeOfModel(this.coordinates.model) === "claude"
            ? this.seed.codexTurns.issueSlot({
                allowImplicitTurn: true,
                ...(initialCodexSelection ? { selection: initialCodexSelection } : {}),
              })
            : undefined;
          let session: RuntimeSession;
          try {
            session = await openChatRuntime({
              createSdk: this.createSdk,
              baseUrl: this.seed.baseUrl,
              claudeConfigDir: this.seed.claudeConfigDir,
              ...(this.seed.compactCeiling === undefined ? {} : { compactCeiling: this.seed.compactCeiling }),
              ...(this.seed.modelSpeed ? { modelSpeed: this.seed.modelSpeed } : {}),
              ...(codexSlot ? { codexSlot } : {}),
              ...(this.seed.resolveExecutablePath ? { resolveExecutablePath: this.seed.resolveExecutablePath } : {}),
              ...(this.seed.runtimes ? { runtimes: this.seed.runtimes } : {}),
              onUnavailable: (code) => this.push({ kind: "error", code }),
            }, {
              objectiveId: this.objectiveId,
              model: this.coordinates.model,
              ...(this.coordinates.effort ? { effort: this.coordinates.effort } : {}),
              ...(this.coordinates.contextWindow === undefined ? {} : { contextWindow: this.coordinates.contextWindow }),
              cwd: this.seed.cwd,
              ...(this.seed.sessionName ? { sessionName: this.seed.sessionName } : {}),
              policy,
              // 세션이 런타임에 넘기는 정책 결과. 어느 런타임이 돌리든 같은 묶음이다.
              ...(this.savedSession() ? { saved: this.savedSession()! } : {}),
              historyShown: this.historyShown,
              label: `chat:${this.objectiveId}`,
              inputs: async (target) => ({
                // Fleet 도구를 못 붙이는 것은 세션을 죽일 사유가 아니지만 조용히 넘길 사유도 아니다 —
                // 도구 없이 도는 세션은 게이트웨이 로스터를 읽지 못한 채 위임을 판단한다.
                servedMcpServers: await this.ensureFleetMcpServers(target).catch(() => {
                  this.push({ kind: "error", code: "chat_fleet_tools_unavailable" });
                  return [] as readonly ServedMcpServer[];
                }),
                ...(policy.pluginEnv ? { env: policy.pluginEnv } : {}),
                ...(policy.sdk?.request?.plugins?.length ? { plugins: policy.sdk.request.plugins } : {}),
                ...(this.seed.additionalDirectories === undefined ? {} : { additionalDirectories: this.seed.additionalDirectories }),
              }),
              disallowedTools: this.seed.resolveAdditionalDisallowedTools?.() ?? [],
              signal: this.lifetime.signal,
            });
          } catch (error) {
            codexSlot?.revoke();
            // 트리는 그대로 둔다 — 이 세션의 것이고, 다음 시도가 같은 자리를 다시 쓴다.
            this.claudeSession = null;
            throw error;
          }
          if (this.disposed) {
            codexSlot?.revoke();
            await session.close().catch(() => undefined);
            throw new Error("chat session disposed");
          }
          this.session = session;
          if (codexSlot) {
            this.sessionSlots.set(session, codexSlot);
            this.syncCodexSlotState(codexSlot);
          }
          this.pendingText = "";
          this.readerDone = this.readSession(session);
          this.primeCatalog(session);
          // 여는 사이 고른 좌표는 첫 말보다 먼저 적용한다. 디스패치는 이 비행을 기다린 뒤 보낸다.
          this.applyPendingCoordinates();
          return session;
        } catch (error) {
          this.seed.onClaudeSessionFailed?.();
          throw error;
        }
      })().finally(() => {
        this.sessionFlight = null;
        this.refreshIdleTimer();
      });
    }
    return this.sessionFlight;
  }

  /**
   * 컴포저 덱이 세울 목록을 읽어 캐시에 눕힌다. 세션이 열린 직후 한 번만 부른다.
   *
   * await하지 않는다 — 여기서 기다리면 첫 디스패치가 control 왕복만큼 늦다. 덱을 여는 쪽이
   * `readCatalog()`에서 이 비행을 기다리므로, 늦는 것은 덱뿐이고 대화는 늦지 않는다.
   *
   * `null`(못 물었다)과 빈 배열(물었는데 없다)을 가른다: `null`이면 캐시를 세우지 않아 다음
   * 요청이 다시 시도하고, 빈 배열이면 "이 세션엔 없다"를 캐시한다.
   */
  /**
   * 디스크에 스킬로 놓여 있는 이름들. 분류의 **셋째 출처**다.
   *
   * SDK의 두 출처가 서로를 포함하지 않고, init은 첫 턴 전에는 오지 않는다 — 그래서 `/`만 눌러
   * 연 세션에서는 사용자가 자기 손으로 만든 스킬(`~/.claude/skills/<이름>`)마저 명령 칸에 섰다.
   * 디렉터리 이름이 곧 스킬 이름이라는 규약은 Skills 플러그인이 이미 쓰고 있는 것과 같다.
   *
   * 여기서 읽은 이름은 **분류에만** 쓴다 — 목록에 무엇이 있는지는 여전히 SDK가 정한다. 그래서
   * 디스크에만 있고 세션이 싣지 않은 이름은 애초에 행이 되지 않는다.
   */
  private async readSkillDirNames(): Promise<readonly string[]> {
    const roots = [
      path.join(this.seed.claudeConfigDir, "skills"),
      path.join(this.seed.cwd, ".claude", "skills"),
    ];
    const names: string[] = [];
    for (const root of roots) {
      try {
        for (const entry of await fs.readdir(root, { withFileTypes: true })) {
          // 심볼릭 링크도 센다. `Dirent.isDirectory()`는 **링크 자신**을 보고하므로 링크로 걸어 둔
          // 스킬은 전부 false가 된다 — 실측한 홈에서는 9개 중 8개가 링크였고, 그래서 사용자가
          // 자기 손으로 만든 스킬이 명령 칸에 섰다. 링크가 가리키는 곳까지 따라가 확인한다.
          if (entry.isDirectory()) { names.push(entry.name); continue; }
          if (!entry.isSymbolicLink()) continue;
          try {
            if ((await fs.stat(path.join(root, entry.name))).isDirectory()) names.push(entry.name);
          } catch {
            // 끊긴 링크는 스킬이 아니다.
          }
        }
      } catch {
        // 없는 디렉터리는 결함이 아니다 — 그 층에 스킬이 없다는 뜻일 뿐이다.
      }
    }
    return names;
  }

  private primeCatalog(session: RuntimeSession): void {
    if (this.catalogFlight) return;
    // 명령과 스킬을 가르는 정보(스킬 목록)를 주는 런타임만 분류한다. 그 밖의 런타임이 광고한 명령은 전부 그 런타임의 명령이다.
    const classified = session.capabilities["skill-catalog"] === true;
    this.catalogClassified = classified;
    this.catalogFlight = (async () => {
      try {
        // 런타임이 그 목록을 내지 않으면 "못 물었다"(`undefined`)와 같다.
        const [commands, agents, skills, onDisk] = await Promise.all([
          session.listCommands?.(),
          session.listAgents?.(),
          // 스킬 이름의 **주 출처**다. init 메시지의 `skills`는 첫 턴과 함께 오므로(실측),
          // `/`만 눌러 연 세션에서는 오지 않는다 — 그것에 기대면 그 세션 내내 스킬 전부가
          // 명령 칸에 선다. 이 요청은 턴과 무관하게 답한다.
          session.listSkills?.(),
          classified ? this.readSkillDirNames() : Promise.resolve([] as readonly string[]),
        ]);
        if (skills) for (const entry of skills) this.skillNames.add(entry.name);
        for (const name of onDisk) this.skillNames.add(name);
        // 답한 축만 굳힌다. `null`을 `[]`로 접으면 "못 물었다"가 "없다"로 바뀌어, 일시적 실패
        // 하나가 그 세션의 덱을 영구히 비운다.
        //
        // 분류는 여기서 굳히지 않는다 — init은 control 왕복과 경쟁하므로 이 시점에 스킬 이름이
        // 아직 없을 수 있고, 그러면 스킬이 영영 명령 칸에 선다. 원본만 들고 읽을 때 가른다.
        if (commands) this.rawCommands = commands;
        if (agents) this.rawAgents = agents;
        // 에이전트 목록을 내지 않는 런타임은 "없다"다 — 다시 물을 것이 없다.
        else if (!session.listAgents) this.rawAgents = [];
      } catch {
        // 카탈로그가 없는 세션도 온전한 세션이다 — 덱만 비고 대화는 그대로 돈다.
      } finally {
        this.catalogFlight = null;
        this.refreshIdleTimer();
      }
    })();
  }

  /**
   * 덱이 세울 목록. 세션이 아직 없으면 **연다** — 사용자가 `/`나 `@`를 친 것이 곧 이 세션의
   * 능력을 묻는 행위이므로, 그 순간이 자식을 열 이유로 충분하다(첫 턴을 기다리면 갓 연 채팅의
   * 첫 덱은 반드시 비어 있다).
   *
   * 못 읽었으면 `null`이다. 화면은 그것을 빈 목록이 아니라 "아직 모른다"로 그려야 한다.
   */
  async readCatalog(): Promise<AgentChatCatalog | null> {
    if (this.disposed) return null;
    this.clearIdleTimer();
    try {
    // 아직 못 읽은 축이 하나라도 있으면 다시 묻는다. 그 자리는 셋이고 대응은 같다: 세션을 갓
    // 열었을 때, `commands_changed`가 캐시를 버린 뒤, 그리고 한 축만 실패했을 때 — 마지막이
    // 재시도의 유일한 통로다.
    if (this.rawCommands === null || this.rawAgents === null) {
      let session: RuntimeSession;
      try {
        session = await this.ensureSession();
      } catch {
        return null;
      }
      this.primeCatalog(session);
      await this.catalogFlight;
    }
    // 둘 다 못 읽었으면 "아직 모른다"다 — 빈 덱과 구별되어야 화면이 그 둘을 다르게 그린다.
    if (this.rawCommands === null && this.rawAgents === null) return null;
    const raw = { commands: this.rawCommands ?? [], agents: this.rawAgents ?? [] };
    // 분류는 매 읽기마다 지금의 스킬 이름으로 다시 센다 — init이 카탈로그 왕복보다 늦게
    // 도착해도 다음 읽기에서 스킬 칸이 제대로 선다.
    const toEntry = (entry: RuntimeCommand): AgentChatCatalogEntry => ({
      name: entry.name,
      description: entry.description ?? "",
      argumentHint: entry.argumentHint ?? "",
    });
    // 같은 이름이 둘 이상 올 수 있다(실측: 플러그인 스킬과 평범한 스킬이 같은 `frontend-design`
    // 으로 왔다). 두 행은 **같은 텍스트를 보내므로** 사용자에게는 고를 수 없는 중복이고, 설명이
    // 덜 꾸며진 쪽을 남긴다(플러그인 쪽은 `(이름) `이 앞에 붙는다).
    const dedupe = (entries: readonly AgentChatCatalogEntry[]): readonly AgentChatCatalogEntry[] => {
      const byName = new Map<string, AgentChatCatalogEntry>();
      for (const entry of entries) {
        const seen = byName.get(entry.name);
        if (!seen) { byName.set(entry.name, entry); continue; }
        if (seen.description.startsWith("(") && !entry.description.startsWith("(")) byName.set(entry.name, entry);
      }
      return [...byName.values()];
    };
    // 내장 명령에만 정책을 건다. 스킬·에이전트는 사용자·프로젝트가 놓은 것이라 Console이 그
    // 의미를 판단할 근거가 없다 — 표에 올리면 남의 물건을 우리 기준으로 지우게 된다.
    //
    // 그 "내장 명령"의 판정에 정책표가 **네 번째 출처**로 들어온다. 스킬 이름의 세 출처(init·
    // reloadSkills·디스크)는 전부 긍정 증거이고 셋 다 놓치는 부류가 있다 — CLI 번들에 실려 오는
    // 스킬(`/doctor`·`/batch`·`/debug`·`/design-sync`…)은 디스크에 없고 reloadSkills도 세지
    // 않아, 첫 턴이 init을 실어 오기 전까지 명령 칸에 섰다(실측 6건). 정책표는 실재하는 내장
    // 명령의 전량이므로 "표에 없다"가 곧 "내장 명령이 아니다"이고, 그 부정 증거가 셋이 놓친
    // 자리를 메운다. 새 판본의 진짜 내장 명령이 잠시 스킬 칸에 서는 것이 대가인데, 그것은
    // 머리글 하나가 틀리는 일이고 통과 여부는 바뀌지 않는다 — 반대 방향(스킬이 명령으로 서서
    // 정책표의 재단을 받는 것)보다 훨씬 가볍다.
    const agents = dedupe(raw.agents.map((entry) => ({
      name: entry.name,
      description: entry.description ?? "",
      argumentHint: "",
      model: entry.model ?? null,
    })));
    // 분류 정보를 주지 않는 런타임이 광고한 명령은 전부 그대로 실행되는 그 런타임의 명령이다 — Claude 내장 명령의 정책표를
    // 대지 않는다(그 표가 가리는 이름이 다른 런타임에서는 다른 명령이다).
    if (!this.catalogClassified) return { commands: dedupe(raw.commands.map(toEntry)), skills: [], agents, unclassified: [] };
    const isBuiltIn = (name: string): boolean => !this.skillNames.has(name) && isClassifiedChatCommand(name);
    const commands: AgentChatCatalogEntry[] = [];
    for (const entry of dedupe(raw.commands.filter((row) => isBuiltIn(row.name)).map(toEntry))) {
      const rule = classifyChatCommand(entry.name);
      if (rule.disposition === "hidden") continue;
      commands.push(rule.target === undefined ? entry : { ...entry, console: rule.target });
    }
    // 어느 출처도 스킬이라 말하지 않았고 정책표도 모르는 이름. 스킬 칸에 세워 두되 이름을 함께
    // 실어 보낸다 — 표를 갱신할 사람이 그 목록을 봐야 이 추정이 사실로 굳는다.
    const unclassified = raw.commands
      .filter((row) => !this.skillNames.has(row.name) && !isClassifiedChatCommand(row.name))
      .map((row) => row.name);
    return {
      commands,
      skills: dedupe(raw.commands.filter((row) => !isBuiltIn(row.name)).map(toEntry)),
      agents,
      unclassified: [...new Set(unclassified)],
    };
    } finally {
      this.refreshIdleTimer();
    }
  }

  /**
   * 세션 스트림을 끝까지 읽는다. 이 루프가 사는 동안 자식은 "사용자가 아직 있다"고 보므로,
   * 백그라운드 작업이 턴을 넘어 살고 그 결말 알림도 받을 자리가 있다.
   *
   * 여기서 끝나는 것은 턴이 아니라 세션이다 — 자식이 죽거나 우리가 접었을 때만 빠져나온다. 읽는 것은 Canonical 사건뿐이다.
   */
  private async readSession(session: RuntimeSession): Promise<void> {
    let verifiedSessionId: string | null = null;
    let sawSession = false;
    // 블록 전체를 내는 런타임이면 청크는 표시용일 뿐이다. 아니면 청크를 모아 경계에서 원장 줄로 낸다.
    const completeText = session.capabilities["complete-text"] === true;
    /** 이 연결의 도구 호출 이름(서브에이전트 것 포함) — 입력이 뒤늦게 오는 호출의 이름을 잇는다. */
    const callNames = new Map<string, string>();
    const mapOptions = (): ChatEventMapOptions => ({ cwd: this.seed.cwd, toolNames: this.toolNames, toolTitles: this.toolTitles });
    try {
      for await (const event of session.events) {
        if (this.disposed || this.idleClosingSessions.has(session)) break;
        if (event.kind === "session") {
          const id = event.session.id;
          if (id !== verifiedSessionId) {
            if (this.seed.acceptProviderSessionId && !this.seed.acceptProviderSessionId(id)) {
              this.push({ kind: "error", code: "session_id_conflict" });
              break;
            }
            verifiedSessionId = id;
          }
          this.latestSessionId = id;
          this.latestRuntime = event.session.runtime;
          if (event.session.runtime === "claude") this.observedClaudeSessionId = id;
          sawSession = true;
        }
        // 아직 심지 않은 좌표가 있으면 심는다. 판정을 "id가 바뀌었는가"로 두면 이어받은 세션의
        // **첫** 좌표가 영영 심기지 않는다 — 그 id는 처음부터 알고 있었으므로 바뀌지 않는다.
        if (sawSession && this.latestSessionId !== this.reportedSessionId) this.syncProviderSessionOnce();
        if (event.kind === "session-ended") {
          if (event.failure && !this.disposed && !this.idleClosingSessions.has(session)) this.push({ kind: "error", code: "chat_session_lost" });
          break;
        }
        let recipients: ReadonlyMap<string, string> = new Map();
        switch (event.kind) {
          case "input-started": case "input-cancelled":
            if (!this.hostedDispatches.has(event.inputId)) break;
            // 끼워 넣은 말보다 먼저 나온 글은 그 말 앞에 남는다.
            if (event.kind === "input-started") this.flushPendingText();
            this.trackHandover(event.inputId, event.kind === "input-started" ? "started" : "cancelled");
            continue;
          case "text":
            if (!event.complete && !completeText && !event.parentToolCallId) this.pendingText = (this.pendingText + event.text).slice(-MAX_PENDING_TEXT);
            break;
          case "tool-start": case "tool-update": {
            const callId = event.kind === "tool-start" ? event.call.id : event.callId;
            if (event.kind === "tool-start") callNames.set(callId, runtimeToolName(event.call.tool));
            const parent = event.kind === "tool-start" ? event.call.parentToolCallId : event.parentToolCallId;
            if (!parent) this.flushPendingText();
            if (event.input === undefined) break;
            this.rememberToolTitle(callId, event.input);
            const name = callNames.get(callId);
            if (!parent && name !== undefined) this.trackSentCall(callId, name, event.input);
            break;
          }
          case "tool-end":
            callNames.delete(event.callId);
            if (!event.parentToolCallId) recipients = await this.trackSentResult(event.callId, event.status !== "success", event.output);
            if (this.disposed) return;
            break;
          case "history-message": case "history-tool":
            this.history?.replay.ingest(event);
            continue;
          case "history-end":
            this.endHistory();
            continue;
          case "turn-ended":
            this.historyShown = true;
            // 자식이 사라진 턴은 세션의 끝이 정산한다(`retireSession`).
            if (event.result.status === "failed" && event.result.failure.code === "disconnected") continue;
            this.flushPendingText();
            // 원장의 답(answer)은 표시용 상한(capText)을 지난다 — 턴 보고에는 결과 원문 전체를 싣는다(자르지 않는다).
            this.turnRawAnswer = event.result.status === "success" && event.result.answer !== undefined && event.result.answer.trim().length > 0
              ? event.result.answer : undefined;
            break;
          case "context":
            this.trackLiveContext(event.usage);
            continue;
          case "inventory":
            this.rememberInventory(event);
            continue;
          case "commands-changed":
            this.invalidateCatalog();
            continue;
          case "tasks":
            this.rememberJobKinds(event.tasks);
            break;
          case "task":
            if (event.phase === "ended") this.rememberJobOutput(event.taskId, event.outputFile);
            break;
          case "permission-requested":
            this.answerPermission(session, event.request);
            continue;
          case "permission-ended":
            if (event.outcome === "cancelled") this.permissionAborts.get(event.requestId)?.abort();
            continue;
          default:
            break;
        }
        const options = mapOptions();
        for (const mapped of chatEventsFromRuntimeEvent(event, options)) {
          if (mapped.kind === "job-progress" && event.kind === "task") {
            this.ingestWorkflowProgress(mapped, event.steps, options);
            continue;
          }
          const recipientObjectiveId = mapped.kind === "tool-result" ? recipients.get(mapped.id) : undefined;
          this.ingest(recipientObjectiveId && mapped.kind === "tool-result" ? { ...mapped, recipientObjectiveId } : mapped);
        }
      }
    } catch {
      // 자식이 끊겼다. 다음 디스패치가 새 자식을 세우고 마지막 좌표로 이어붙인다.
      if (!this.disposed && !this.idleClosingSessions.has(session)) this.push({ kind: "error", code: "chat_session_lost" });
    } finally {
      this.endHistory();
      this.pendingText = "";
      for (const controller of this.permissionAborts.values()) controller.abort();
      this.permissionAborts.clear();
      this.retireSession(session);
    }
  }

  /** 모아 둔 텍스트 청크를 원장의 `text` 한 줄로 낸다. 중지를 정산하는 동안의 글은 버린다. */
  private flushPendingText(): void {
    const text = this.pendingText;
    this.pendingText = "";
    if (text.length === 0 || this.settlingStoppedTurn) return;
    for (const event of chatEventsFromRuntimeEvent({ kind: "text", sequence: 0, turnId: "", text, complete: true }, { cwd: this.seed.cwd })) this.ingest(event);
  }

  /**
   * 자식이 물어 온 권한 요청에 답한다. 대화형 도구만 사용자를 기다리고 나머지는 곧바로 허용한다(`askUser`). 런타임이 그 요청을
   * 거두면(턴 종료) 기다리던 카드도 접는다.
   */
  private answerPermission(session: RuntimeSession, request: Extract<RuntimeEvent, { kind: "permission-requested" }>["request"]): void {
    const controller = new AbortController();
    this.permissionAborts.set(request.id, controller);
    this.clearIdleTimer();
    const input = request.input !== null && typeof request.input === "object" && !Array.isArray(request.input) ? request.input as Readonly<Record<string, unknown>> : {};
    void this.askUser(runtimeToolName(request.call.tool), input, { toolUseId: request.call.id, signal: controller.signal })
      .then((answer) => {
        const decision: RuntimePermissionDecision = answer.behavior === "allow"
          ? { decision: "allow-once", ...(answer.updatedInput ? { input: answer.updatedInput } : {}) }
          : { decision: "deny", reason: answer.message };
        return session.respondToPermission(request.id, decision);
      })
      .catch(() => undefined)
      .finally(() => {
        this.permissionAborts.delete(request.id);
        this.refreshIdleTimer();
      });
  }

  /**
   * 이 세션이 다른 세션에 말을 보냈는가 — **보내는 쪽의 라이브 스트림**에서만 읽는다.
   *
   * 여기가 유일한 관측 지점인 이유는 이 경로가 트랜스크립트를 전혀 읽지 않기 때문이다. 세우는 근거는
   * 보내는 자식이 라이브로 부른 도구 호출과 그 결과, 그 둘뿐이다.
   *
   * 호출과 결말을 잇는 것은 도구 호출 id다. 호출만 보고 세우지 않는 이유는 실패가 조용하기
   * 때문이고(이름이 틀리면 오류가 돌아온다), 결말만 보고 세울 수 없는 이유는 결과에 본문이 없기
   * 때문이다. 그래서 둘을 붙잡아 두었다가 성공한 쌍의 도착만 내보낸다. 수신자 좌표는 실패에서도
   * 해석하지만 도착 보고·수신 줄·턴 발신 기록은 성공과 분리한다. 서브에이전트의 발신은 부모의 것이 아니다.
   *
   * 매퍼(`chatEventsFromRuntimeEvent`)에 두지 않는 이유는 그 문이 재생과 같은 어휘를 쓰기 때문이다 — 거기 두면 재생이 지난
   * 발신을 오늘의 수신으로 다시 세운다.
   */
  private trackSentCall(callId: string, name: string, input: unknown): void {
    if (WAKE_SCHEDULING_TOOLS.has(name) && this.turnOpen && callId.length > 0) this.pendingWakeCalls.add(callId);
    if (this.seed.resolveSessionMessageRecipient === undefined && this.seed.onSessionMessageSent === undefined) return;
    if (name !== SESSION_MESSAGE_TOOL || callId.length === 0) return;
    if (!input || typeof input !== "object" || Array.isArray(input)) return;
    const { to, message: body } = input as { readonly to?: unknown; readonly message?: unknown };
    // 본문 없는 호출은 말이 아니다 — 같은 도구가 알림 구독에도 쓰이며, 그 호출에는 보낼 말이 없다.
    if (typeof to !== "string" || to.length === 0) return;
    if (typeof body !== "string" || body.trim().length === 0) return;
    this.pendingSentMessages.set(callId, { to, text: body });
    if (this.pendingSentMessages.size > PENDING_SENT_MESSAGE_CAP) {
      const oldest = this.pendingSentMessages.keys().next();
      if (!oldest.done) this.pendingSentMessages.delete(oldest.value);
    }
  }

  private async trackSentResult(callId: string, isError: boolean, output: unknown): Promise<ReadonlyMap<string, string>> {
    const recipients = new Map<string, string>();
    if (this.pendingWakeCalls.delete(callId) && !isError && this.turnOpen) {
      this.turnScheduledWake = true;
      this.syncCodexSlotState();
    }
    if (this.seed.resolveSessionMessageRecipient === undefined && this.seed.onSessionMessageSent === undefined) return recipients;
    if (this.pendingSentMessages.size === 0) return recipients;
    const sent = this.pendingSentMessages.get(callId);
    if (sent === undefined) return recipients;
    this.pendingSentMessages.delete(callId);
    let recipientObjectiveId: string | undefined;
    try {
      // 휴면 구성원에게 보내 실패해도 명부 신원은 해석된다. 해석 자체는 도착 사실이 아니다.
      recipientObjectiveId = await this.seed.resolveSessionMessageRecipient?.(sent.to);
      if (recipientObjectiveId && !this.disposed) recipients.set(callId, recipientObjectiveId);
    } catch {
      // 대상 등록을 읽을 수 없으면 좌표는 무의견이다. 도구가 돌려준 성공/실패는 그대로 남긴다.
    }
    if (this.disposed || isError || sessionMessageRefusal(output) !== null) return recipients;
    if (this.turnOpen) this.turnSentTo.push(sent.to);
    try {
      this.seed.onSessionMessageSent?.({ ...(recipientObjectiveId ? { recipientObjectiveId } : {}), text: sent.text, toolUseId: callId });
    } catch {
      // 전달 배선이 넘어져도 보낸 세션은 계속 산다 — 이 관측은 대화의 곁가지지 대화 자체가 아니다.
    }
    return recipients;
  }

  /**
   * 다른 세션이 보낸 말 하나를 이 세션의 원장에 세운다. 대상 해석을 끝낸 호스트만 부른다.
   *
   * 턴을 열지 않는다. 이 줄은 **관측**이지 이 세션의 자식이 지금 무엇을 한다는 신호가 아니며,
   * 여기서 턴을 열면 아무도 닫지 않아 받기만 한 세션이 영영 일하는 것으로 보인다. 자식이 실제로
   * 그 말을 읽고 움직이면 그때 흐르는 내용이 제 턴을 연다.
   *
   * 본문과 출처는 **둘 다** 같은 문(`maskChatText`)을 지난다. 런치 이름도 사람이 짓는 값이라 경로나
   * 자격증명 모양이 섞일 수 있고, 브라우저로 나가는 값에 masking 없는 자리를 하나라도 두지 않는다.
   */
  /**
   * 로스터 전달을 받은 메시지 줄로 세운다. `from` 은 역할(지휘관은 `Commander`)이고 세션 이름은 버린다.
   * 말풍선(`dispatch`)을 함께 세우지 않는다 — 그러면 받는 이 원장에 사용자 말이 다시 선다.
   */
  private pushRosterReceived(by: Extract<ChatOrigin, { kind: "objectiveRecord" }>, display: string, inTurn: boolean): void {
    const from = by.title.trim();
    if (from.length === 0 || isSessionNameShaped(from) || display.length === 0) return;
    this.push({ kind: "received", id: randomUUID(), from, senderObjectiveId: by.objectiveId, text: display, inTurn, at: Date.now() });
  }

  noteReceived(entry: { readonly id: string; readonly from: string; readonly senderObjectiveId?: string; readonly text: string }): void {
    if (this.disposed) return;
    if (entry.id.length === 0 || entry.from.length === 0) return;
    if (this.receivedMessageIds.has(entry.id)) return;
    this.receivedMessageIds.add(entry.id);
    if (this.receivedMessageIds.size > RECEIVED_MESSAGE_ID_CAP) {
      const oldest = this.receivedMessageIds.values().next();
      if (!oldest.done) this.receivedMessageIds.delete(oldest.value);
    }
    const from = maskChatText(entry.from, { cwd: this.seed.cwd }).text;
    const text = maskChatText(entry.text, { cwd: this.seed.cwd }).text;
    if (from.length === 0 || text.length === 0) return;
    // 수신 당시 열린 턴인지 원장에 남긴다. 재접속 때 과거 재생 경계로 위치를 추측하지 않는다.
    this.push({ kind: "received", id: entry.id, from, ...(entry.senderObjectiveId ? { senderObjectiveId: entry.senderObjectiveId } : {}), text, inTurn: this.turnOpen, at: Date.now() });
  }

  /**
   * 리더가 만든 이벤트 하나를 원장에 반영한다. 턴 경계도 여기서 결정된다.
   *
   * 스트림이 턴마다 끝나지 않으므로 경계는 내용이 말한다: `result`가 열린 턴을 닫고, 닫힌 뒤에
   * 다시 흐르기 시작한 내용이 새 턴을 연다. 후자가 백그라운드 작업이 끝나 자식이 모델을 다시
   * 깨운 자리이며, 그것을 앞 턴에 이어 붙이면 사용자가 읽은 답이 갈아치워진다.
   */
  /**
   * 정비 줄이 도는 동안의 조각들.
   *
   * 무엇을 취하는지가 곧 이 레인의 계약이다: 진행(압축)과 결말만 취하고, 자식이 함께 흘리는
   * 대화 조각(text·tool·ask)은 버린다. 그것들이 이 줄에 실려도 그릴 자리가 없고, 턴으로
   * 새어 나가면 정비 동작 하나가 대화 한 턴으로 둔갑한다.
   */
  private ingestCommandLane(lane: NonNullable<AgentChatSession["commandLane"]>, event: AgentChatStreamEvent): void {
    // 잡 축은 레인과 무관하게 산다 — 백그라운드 작업은 문맥이 아니라 프로세스라, 정비 중에
    // 끝난 잡의 결말이 사라지면 그 작업은 영영 도는 것으로 남는다.
    this.trackJob(event);
    if (event.kind === "job" || event.kind === "job-progress" || event.kind === "job-end" || event.kind === "jobs") {
      this.push(event);
      return;
    }
    if (event.kind === "command-progress") {
      this.push(event);
      return;
    }
    if (event.kind === "command-end") {
      // 자식이 스스로 낸 결말(압축 경계·압축 실패)은 `result`보다 먼저 오며 숫자를 싣는다.
      // 보관만 하고 닫지 않는 이유는 `commandLane.pendingEnd`에 적혀 있다.
      this.commandLane = {
        name: lane.name,
        ...(lane.claudeSessionBefore === undefined ? {} : { claudeSessionBefore: lane.claudeSessionBefore }),
        pendingEnd: {
          ok: event.ok,
          ...(event.summary === undefined ? {} : { summary: event.summary }),
          ...(event.compact === undefined ? {} : { compact: event.compact }),
        },
      };
      return;
    }
    if (event.kind === "reset") {
      this.clearJournal();
      return;
    }
    if (event.kind === "turn-end") {
      // 이 레인의 유일한 종점이다. 자식이 숫자 있는 결말을 먼저 냈으면 그것이 이기고,
      // 아니면 result가 실어 온 한 줄이 결말이 된다.
      const pending = lane.pendingEnd;
      this.endCommandLane(pending ?? {
        ok: event.ok,
        ...(event.answer === undefined ? {} : { summary: event.answer }),
      });
      return;
    }
    if (event.kind === "error") this.push(event);
  }

  /**
   * 이 세션의 기록을 통째로 비운다. `/clear`가 자식의 문맥을 끊었을 때만 불린다.
   *
   * 저널을 남기고 이음매만 긋는 선택지도 있었지만, 그러면 자식이 기억하지 못하는 대화가 화면에
   * 계속 남아 그것을 읽고 이어 묻는 사람에게 거짓말을 한다. `seq`는 계속 자란다 — 브라우저가
   * 그 좌표로 중복을 거르므로 되돌리면 이미 받은 이벤트가 다시 그려진다.
   */
  private clearJournal(): void {
    if (this.latestRuntime === "claude") {
      this.contextCleared = true;
      if (this.commandLane?.claudeSessionBefore === this.observedClaudeSessionId) {
        this.observedClaudeSessionId = null;
      }
    }
    // 살아 있는 잡의 좌표는 대화가 아니다. 통째로 지우면 재접속한 브라우저가 그 잡의 시작을 못 본
    // 채로 남는다 — 리듀서는 좌표만 든 맥박·결말에서 `kind: "other"`·제목=id인 스텁을 세우므로,
    // 아직 도는 작업이 Work 면에서 사라지거나 이름 없는 조각으로 되살아난다. `liveJobs`가 서버에
    // 그대로 남는 것과 화면이 그것을 되찾을 수 있는 것은 다른 문제다.
    //
    // 끝난 잡의 자취는 함께 지운다. 그쪽은 되찾을 진행이 없고, 남기면 비운 원장에 지나간 작업만
    // 떠 있게 된다.
    this.journal = this.journal.filter(({ event }) =>
      (event.kind === "job" || event.kind === "job-progress") && this.liveJobs.has(event.id));
    this.pruneWorkflowJobs();
    this.push({ kind: "cleared", at: Date.now() });
  }

  private ingest(event: AgentChatStreamEvent): void {
    // 정비 줄이 도는 동안 자식이 흘리는 것은 대화가 아니라 그 명령의 진행이다. 여기서 갈라
    // 두지 않으면 `text` 하나가 턴을 열어(opensChatTurn), 사고하지 않는 동작이 사고하는
    // 것처럼 그려진다 — 이 레인이 존재하는 이유가 바로 그 그림을 없애는 것이다.
    if (this.commandLane) {
      this.ingestCommandLane(this.commandLane, event);
      return;
    }
    if (event.kind === "turn-end") {
      // 중지가 표시해 둔 결말은 여기서 소진된다. 열린 턴이 있으면 그 턴이 이 결말의 주인이고,
      // 없으면 이미 닫은 턴의 것이므로 그리지 않고 줄 서 있던 디스패치만 깨운다.
      const settling = this.settlingStoppedTurn;
      this.settlingStoppedTurn = false;
      if (this.turnOpen) {
        this.closeTurn({ ok: event.ok, ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }), ...(event.answer === undefined ? {} : { answer: event.answer }), ...(event.failure ? { failure: event.failure } : {}) });
      } else if (settling) {
        this.activeSlot()?.settleDraining();
        this.releaseTurnCloseWaiters();
        this.refreshIdleTimer();
      } else if (event.ok === false) {
        this.openTurn("child");
        this.closeTurn({ ok: false, ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }), ...(event.failure ? { failure: event.failure } : {}) });
      }
      if (event.ok === false && event.failure?.error === "authentication_failed") {
        this.push({ kind: "error", code: "chat_cli_signed_out" });
      }
      return;
    }
    if (event.kind === "request-start") {
      if (!this.turnOpen && !this.settlingStoppedTurn) {
        this.openTurn("child");
      }
      if (this.turnOpen) this.stepReporter?.observe(event);
      return;
    }
    // 자발 압축은 정비 줄 밖에서 온다. 이미 열린 턴 안의 자동 압축은 그 턴이 가지고, 유휴일 때만 여기서 연다.
    // 종점은 다음 result이고, result 없이 자식이 끝나면 retireSession이 닫는다. 수동 /compact는 위에서 정비 줄이 가져간다.
    if (event.kind === "command-progress" && event.phase === "compacting" && !this.turnOpen && !this.settlingStoppedTurn) {
      this.openTurn("child");
    }
    if (!this.turnOpen && opensChatTurn(event)) this.openTurn("child");
    if (this.turnOpen) this.stepReporter?.observe(event);
    this.rememberTool(event);
    this.trackJob(event);
    // 대화형 도구는 스텝을 세우지 않는다 — 카드가 이미 그 자리에 서 있고, 그 옆에 "질문함"
    // 한 줄을 더 세우면 같은 사건이 두 번 읽힌다. 결과 줄은 짝을 못 찾아 스스로 버려진다.
    if ((event.kind === "tool" || event.kind === "tool-start") && AGENT_CHAT_ASK_TOOLS.has(event.name)) return;
    // tool-start는 완성 tool 이벤트가 같은 스텝을 다시 세우므로 저널에 남기지 않는다 —
    // 남기면 재접속 리플레이에서 좌표 없는 빈 스텝이 한 줄 더 선다.
    if (event.kind === "text-delta" || event.kind === "tool-start") this.pushEphemeral(event);
    // 정비 줄 밖의 압축은 자식이 스스로 한 것이다. 그 순간 턴이 열려 있었는지를 함께 남긴다 —
    // 재접속한 화면은 모든 턴을 닫힌 것으로 다시 세우므로, 그 사실 없이는 경계를 둘 자리를 모른다.
    else if (event.kind === "command-progress" || event.kind === "command-end") this.push({ ...event, inTurn: this.turnOpen });
    else this.push(event);
  }

  /** 살아 있는 잡의 집합을 이벤트대로 따라간다. `jobs`는 세는 것이 아니라 통째로 갈아 끼운다. */
  private trackJob(event: AgentChatStreamEvent): void {
    if (event.kind === "job") {
      this.liveJobs.add(event.id);
      // 같은 좌표가 다시 시작을 알렸다면 그것은 더 이상 끝난 잡이 아니다. 기억을 남겨 두면 바로
      // 다음 목록이 지금 일하고 있는 에이전트를 상주 항목으로 오인해 축에서 지운다.
      this.settledJobs.delete(event.id);
    } else if (event.kind === "job-end") {
      const removed = this.liveJobs.delete(event.id);
      this.settledJobs.add(event.id);
      if (removed && !this.turnOpen) this.pendingBackgroundWake = true;
    } else if (event.kind === "jobs") {
      const previous = new Set(this.liveJobs);
      this.liveJobs.clear();
      for (const id of event.ids) {
        if (!this.settledJobs.has(id)) this.liveJobs.add(id);
      }
      if (!this.turnOpen) {
        for (const id of previous) {
          if (!this.liveJobs.has(id)) {
            this.pendingBackgroundWake = true;
            break;
          }
        }
      }
      const listed = new Set(event.ids);
      for (const id of [...this.settledJobs]) {
        if (!listed.has(id)) this.settledJobs.delete(id);
      }
    } else return;
    this.syncCodexSlotState();
    if (this.liveJobs.size === 0) this.notifyBackgroundJobWaiters();
    this.syncBackgroundPending();
    this.refreshIdleTimer();
  }

  /**
   * 살아 있는 잡 목록을 활동축의 백그라운드 대기값으로 접는다.
   *
   * 세는 것은 에이전트 작업뿐이다 — 서브에이전트(이름 붙은 팀메이트 포함)와 워크플로우. 셸과 MCP
   * 감시 작업은 세지 않는다: 사람이 기다리는 것은 자기 일을 대신 하는 에이전트이지 그 에이전트가
   * 남긴 명령이 아니고, 그것까지 세면 긴 백그라운드 명령 하나가 세션을 유휴 밖에 세워 둔다.
   *
   * 처음 보는 종류는 세지 않는다. 이 축에는 시한이 없으므로 여기서 세면 상주하는 미지 잡 하나가
   * 에이전트 작업이 다 끝난 뒤에도 배지를 영영 켜 둔다. 새 종류를 놓치는 쪽은 이 기능이 없던 상태로
   * 돌아갈 뿐이고, 그 종류는 화면의 잡 목록에 `other`로 서서 눈에 띈다.
   *
   * 턴 경계는 여기서 보지 않는다. 턴이 도는 동안에도 값은 서지만, 읽는 쪽이 작업 중을 앞세우므로
   * 화면에 나타나는 것은 턴이 닫힌 뒤부터다 — 그 순간이 곧 "남은 것은 백그라운드뿐"인 순간이다.
   */
  private syncBackgroundPending(): void {
    let pending = false;
    for (const id of this.liveJobs) {
      const kind = this.jobKinds.get(id);
      if (kind === "agent" || kind === "workflow") {
        pending = true;
        break;
      }
    }
    // 마지막으로 보낸 값을 여기 기억해 두지 않는다. 이쪽 기억은 축이 스스로 비워진 사실을 모른 채
    // "이미 보냈다"며 다음 보고를 삼킨다. 원장이 바뀔 때마다 절대값을 다시 보내고, 같은 값인지는
    // 활동축이 판단하게 둔다.
    this.seed.reportBackgroundPending(pending);
  }

  /**
   * 턴 하나를 연다. 화면의 스피너와 활동축이 같은 순간에 켜지는 자리다.
   *
   * 이미 열려 있으면 다시 열지 않는다. 자식은 자기 큐를 갖고 있어 도는 중에도 메시지를 받는데
   * (백그라운드가 끝나 모델이 다시 깨어난 턴이 그 상태다), 그때 두 번째 `turn-start`를 세우면
   * 원장에 닫히지 않는 턴이 겹쳐 남는다 — 결말은 하나뿐이기 때문이다.
   */
  private openTurn(source: "dispatch" | "handover" | "child"): boolean {
    if (this.turnOpen) return true;
    // 새 턴의 출처와 무관하게 같은 활동축을 켠다. 아직 보내지 않은 지시만 보고 실패 시 거절할 수 있다.
    if (!this.seed.reportActivity(true) && source === "dispatch") return false;
    this.clearIdleTimer();
    this.turnOpen = true;
    this.observedTurns += 1;
    // 자식이 집어 간 지시도 이미 자식의 턴이다. 새 디스패치만 send()가 닿기를 기다린다.
    this.turnReachedChild = source !== "dispatch";
    this.turnSentTo = [];
    this.turnScheduledWake = false;
    this.pendingBackgroundWake = false;
    this.pendingWakeCalls.clear();
    if (source !== "dispatch") {
      const slot = this.activeSlot();
      if (slot && this.isCodexTurnModel()) {
        void slot.beginTurn({ ifAbsent: true }).then((selection) => {
          if (selection && this.turnOpen && this.activeSlot() === slot) this.activeTurnCodexSelection = selection;
        });
      }
    }
    this.syncCodexSlotState();
    // 이 턴을 연 지시 — 지난 턴의 끝 뒤에 선 마지막 dispatch 다. 없으면 자식이 스스로 연 턴이다.
    const opener = this.journal.findLast(({ event }) => event.kind === "dispatch" || event.kind === "turn-end")?.event;
    this.turnByPerson = source !== "child" && opener?.kind === "dispatch" && opener.by === undefined;
    this.push({ kind: "turn-start", at: Date.now() });
    this.stepReporter?.turnOpened();
    return true;
  }

  /**
   * 열린 턴을 닫는다. 부르는 자리는 셋 — 자식의 `result`, 사용자의 중지, 세션의 소멸.
   *
   * 대기 중인 디스패치를 여기서 푼다. 그것이 풀려야 큐에 있던 다음 메시지가 시작하고, 풀리지
   * 않으면 세션은 조용히 멈춘 채 사용자의 다음 문장을 영영 받지 않는다.
   */
  private closeTurn(end: { readonly ok?: boolean; readonly stopped?: boolean; readonly durationMs?: number; readonly answer?: string; readonly failure?: import("@fleet-console/protocol/features/execution/shared/control").ConsoleTurnFailure }): void {
    if (!this.turnOpen) return;
    this.turnOpen = false;
    this.stepReporter?.turnClosed();
    // SDK 대화 세션이 살아 있어도 기기 제어는 이 턴과 함께 끝난다.
    this.seed.cancelComputerUse?.();
    const reachedChild = this.turnReachedChild;
    this.turnReachedChild = false;
    this.push({
      kind: "turn-end",
      ok: end.ok ?? end.stopped !== true,
      ...(end.stopped === true ? { stopped: true } : {}),
      ...(end.durationMs === undefined ? {} : { durationMs: end.durationMs }),
      ...(end.answer === undefined ? {} : { answer: end.answer }),
      ...(end.failure ? { failure: end.failure } : {}),
    });
    const activeSlot = this.activeSlot();
    const endedSelection = activeSlot?.endTurn({ draining: end.stopped === true && this.settlingStoppedTurn })
      ?? this.activeTurnCodexSelection;
    this.activeTurnCodexSelection = null;
    if (end.ok === false && !end.stopped && endedSelection !== null) {
      this.lastFailedTurnCodex = { revision: this.seq, selection: endedSelection };
    } else {
      this.lastFailedTurnCodex = null;
      this.armedRecoveryRetry = null;
    }
    this.syncCodexSlotState(activeSlot);
    // 세션 간 메시지를 관측하는 세션만 보고를 싣는다 — 관측하지 않으면 빈 sentTo 는 "보내지 않았다"가 아니라 "모른다"다.
    const answer = end.ok !== false && end.stopped !== true ? this.turnRawAnswer ?? end.answer : undefined;
    this.turnRawAnswer = undefined;
    const report: import("@fleet-console/protocol/features/execution/shared/control").ConsoleTurnReport | undefined = this.seed.onSessionMessageSent === undefined ? undefined : {
      sentTo: this.turnSentTo, byPerson: this.turnByPerson, ...(answer === undefined ? {} : { answer }),
      pendingWork: this.liveJobs.size > 0 || this.turnScheduledWake,
    };
    this.endedTurnReport = report ? { seq: this.seq, report } : undefined;
    this.consoleOutputCache = undefined;
    // 다음 queued 턴이 output을 덮기 전, 이 종료 좌표를 구독자에게 보낸다.
    this.seed.onTurnEnd?.({
      status: "unavailable", revision: this.seq,
      outcome: end.stopped ? "interrupted" : end.ok === false ? "failed" : "succeeded",
      ...(end.failure ? { failure: end.failure } : {}),
      ...(report ? { report } : {}),
    });
    // 답이 풀리지 않은 채 턴이 닫히면 자식은 그 도구 호출에서 멈춘 채 남는다.
    this.abandonAsks("The turn ended before the question was answered.");
    // 남은 작업을 여기서 한 번 더 절대값으로 말한다. 이 축은 두 어댑터가 같은 필드에 쓰므로, 죽어가는
    // PTY의 마지막 정리나 뒤늦은 hook 하나가 채팅이 세운 값을 지울 수 있다 — 그리고 잡 원장은 다음
    // 잡이 뜨거나 끝날 때까지 다시 말하지 않는다. 작업 중 보고보다 **먼저** 말하는 것이 중요하다:
    // 순서를 뒤집으면 그 사이 한 프레임이 남은 작업을 잊은 채 유휴로 그려진다.
    this.syncBackgroundPending();
    this.seed.reportActivity(false);
    // 라이브 총량은 이 턴의 것이었다. 다음 턴의 첫 delta가 자기 값을 세울 때까지, 화면은 방금
    // 실린 총량을 그대로 들고 있는다 — 여기서 비우면 턴이 끝나는 순간 미터가 뒤로 간다.
    this.liveContextTotal = null;
    // 예약한 좌표는 이 경계에서 적용한다. 줄 서 있던 디스패치를 깨우기 **전에** 비행을 세워야
    // 깨어난 디스패치가 그것을 보고 기다린다.
    this.applyPendingCoordinates();
    const awaiting = this.awaitingTurn;
    this.awaitingTurn = null;
    awaiting?.();
    this.releaseTurnCloseWaiters();
    // 방금 끝난 턴이 더한 몫의 **내역**은 여기서만 얻는다. 총량은 이미 delta가 실어 주었고,
    // 이 답은 30초쯤 뒤에 도착해 카테고리를 정정한다(실측). 세션이 없으면 물어볼 상대도 없다.
    const session = this.session;
    if (session) this.requestContextSnapshot(session, "end");
    if (reachedChild) this.seed.onTurnSettled?.();
    // 자식에 닿은 턴은 중단됐어도 cwd를 옮겼을 수 있다 — 자식과 그 작업은 중단을 넘어 살아 있으므로
    // 위치 동기화는 턴의 결말과 무관하게 한다.
    if (reachedChild && this.seed.onCwdChanged) void this.reportTranscriptCwd();
    this.refreshIdleTimer();
  }

  /**
   * 트랜스크립트 꼬리에서 자식의 현재 cwd를 읽는다. Claude Code는 user·assistant 레코드마다
   * 그 시점의 cwd를 적으므로(EnterWorktree·Bash `cd` 뒤에 바뀐다 — 실측), 마지막 레코드가 곧 지금
   * 자리다. 파일 전체가 아니라 꼬리 창만 읽고, 못 읽으면 무의견이다.
   */
  private async reportTranscriptCwd(): Promise<void> {
    const revision = ++this.cwdObservationRevision;
    const sessionId = this.latestSessionId;
    if (!sessionId || this.disposed) return;
    const transcriptPath = await this.locateTranscript(sessionId);
    if (!transcriptPath) return;
    // 마지막 레코드가 창보다 클 수 있다(큰 도구 결과). 창 경계에서 잘린 줄은 파싱되지 않으므로
    // 완전한 레코드를 찾을 때까지 창을 넓히되, 파일 전체를 읽었으면 거기서 멈춘다.
    let cwd: string | null = null;
    for (const windowBytes of TRANSCRIPT_CWD_READ_WINDOWS) {
      const window = await readFileTail(transcriptPath, windowBytes);
      if (window === null) return;
      cwd = latestTranscriptCwd(window.text);
      if (cwd !== null || !window.headCut) break;
    }
    if (cwd === null || cwd === this.reportedCwd || this.disposed || sessionId !== this.latestSessionId || revision !== this.cwdObservationRevision) return;
    this.reportedCwd = cwd;
    this.seed.onCwdChanged?.(cwd);
  }

  /** 자리가 비었음을 줄 서 있던 디스패치들에게 알린다. 결말 하나가 전부를 깨운다. */
  private releaseTurnCloseWaiters(): void {
    if (this.turnCloseWaiters.size === 0) return;
    const waiters = [...this.turnCloseWaiters];
    this.turnCloseWaiters.clear();
    for (const wake of waiters) wake();
  }

  /**
   * 열린 턴이 닫힐 때까지 기다린다.
   *
   * 억제가 아니라 대기여야 하는 이유: 열린 턴에 그냥 올라타면 그 턴의 `result`가 이 디스패치를
   * 풀어 버린다. 사용자의 프롬프트는 아직 자식 안에서 도는데 원장은 끝났다고 말하고, 큐의 다음
   * 메시지가 그 위에서 조기에 시작한다.
   */
  private async awaitTurnClose(): Promise<void> {
    if (!this.turnOpen && !this.settlingStoppedTurn) return;
    await new Promise<void>((resolve) => {
      this.turnCloseWaiters.add(resolve);
    });
  }

  /**
   * 자식이 사라졌다. 열린 턴과 살아 있던 잡을 정직하게 닫고, 다음 디스패치가 새 자식을 세우도록
   * 자리를 비운다.
   *
   * 잡을 `stopped`로 닫는 이유: 그 작업들은 자식과 함께 사라졌다. 원장에 "도는 중"으로 남겨 두면
   * 화면은 오지 않을 결말을 기다리고, 그 조용한 거짓말이 이 원장이 고치려던 바로 그것이다.
   */
  private retireSession(session: RuntimeSession): void {
    // 이미 정산한 자식이다(런타임이 바뀌는 좌표 변경이 먼저 접었다). 그 리더가 늦게 끝나도 지금 대화의 턴·잡·건넨 말은 다음 자식의
    // 것이므로 건드리지 않고 닫기만 한다.
    if (this.retiredSessions.has(session)) {
      this.revokeSessionSlot(session);
      void session.close().catch(() => undefined);
      return;
    }
    this.retiredSessions.add(session);
    const retiredSelection = this.revokeSessionSlot(session);
    if (retiredSelection !== null && this.activeTurnCodexSelection === null) {
      this.activeTurnCodexSelection = retiredSelection;
    }
    this.pendingBackgroundWake = false;
    if (this.session === session) {
      this.clearIdleTimer();
      this.session = null;
      // 다음 자식은 그때의 허용으로 Fleet MCP를 다시 받는다 — 실험 스위치(Computer Use 등)는 자식 런치마다
      // 다시 읽힌다. 죽은 자식의 토큰은 여기서 반납해야 같은 라벨로 다시 발급할 수 있다.
      this.fleetMcpServers = null;
      if (!this.fleetMcpFlight) this.seed.releaseFleetMcpServers?.();
    }
    this.readerDone = null;
    // 스트림이 끝났다고 슬롯이 돌아오지는 않는다 — SDK 인스턴스는 `close()`를 받아야 자리를
    // 비운다. 부르지 않으면 다음 메시지의 openSession이 "이미 세션이 돈다"로 거절되고, 그때부터
    // 이 Objective은 dispose될 때까지 한 마디도 받지 못한다.
    // 이미 접힌 세션을 다시 닫는 것은 무해하다(계약상 멱등).
    void session.close().catch(() => undefined);
    // 건넨 말의 행방을 말해 줄 자식이 사라졌다. 칩을 걷고 기다리는 쪽을 풀어 준다 — 남겨 두면
    // 오지 않을 `command_lifecycle`을 기다리며 화면에 집혀가지 않는 칩이 영원히 선다.
    if (this.hostedDispatches.size > 0) {
      for (const [messageId, hosted] of this.hostedDispatches) {
        this.queuedDispatches.delete(hosted.queueId);
        this.hostedDispatches.delete(messageId);
        hosted.onSettled?.("unknown");
      }
      this.pushQueue();
    }
    for (const id of [...this.liveJobs]) this.push({ kind: "job-end", id, status: "stopped" });
    this.liveJobs.clear();
    this.settledJobs.clear();
    this.notifyBackgroundJobWaiters();
    // 원장이 비었으니 축도 비어야 한다. 여기서 걷지 않으면 자식과 함께 사라진 작업이 TTL이
    // 만료될 때까지 이 Objective을 백그라운드로 세워 둔다.
    this.syncBackgroundPending();
    // 자식이 사라졌으니 기다리던 결말은 오지 않는다. 표시를 걷고 줄을 풀어 준다 — 그러지 않으면
    // 다음 디스패치가 오지 않을 result를 영원히 기다린다.
    //
    // 정비 줄도 여기서 함께 정산해야 한다: 그 줄은 `turnOpen`을 세우지 않으므로 `closeTurn`이
    // 곧바로 되돌아가고, 그러면 `awaitingTurn`이 영영 풀리지 않아 `turnFlight`가 멈춘 채 이
    // 세션의 다음 메시지가 전부 대기열에 갇힌다.
    this.settlingStoppedTurn = false;
    this.endCommandLane({ ok: false });
    this.closeTurn({ ok: false });
    this.releaseTurnCloseWaiters();
  }

  /**
   * 사용자의 메시지 하나를 자식에게 보내고 그 턴이 닫힐 때까지 기다린다.
   *
   * 기다리는 이유는 자식의 사정이 아니라 화면의 사정이다 — 자식은 자기 큐를 갖고 있어 턴 중에
   * 받아도 잃지 않지만, 원장은 턴 하나씩 그리므로 앞 턴이 닫힌 뒤 다음 디스패치를 세운다.
   */
  private async dispatch(
    text: string,
    presentation: { readonly display: string; readonly format?: "markdown"; readonly attachments: readonly ChatAttachment[] },
    by?: ChatOrigin,
    codexTurnCarry?: CodexPinnedSelection,
  ): Promise<void> {
    if (this.disposed) return;
    // 이 턴이 자기 세대를 기억한다. 도중에 중지가 눌리면 세대가 어긋나고, 그 어긋남이 곧
    // "실패가 아니라 중지"라는 판정이다.
    const epoch = this.stopEpoch;
    const stopped = (): boolean => epoch !== this.stopEpoch;
    // 자식이 스스로 깨어나 연 턴이 아직 돌고 있으면 그것이 닫힌 뒤에 선다. 그 턴에 올라타면
    // 남의 결말이 이 디스패치를 풀어, 아직 답하지도 않은 프롬프트가 끝난 것으로 그려진다.
    await this.awaitTurnClose();
    // 기다리는 동안 세션이 접혔거나 중지가 눌렸다면 이 턴은 시작하지 않는다.
    if (this.disposed || stopped()) return;
    // Codex 턴이면 턴을 열기 전에 선택을 스냅숏하고, 기존 자식의 슬롯과 선택이 다르면
    // 진행 중인 이전 작업 종료 뒤 구 슬롯을 폐기·교체한다. Codex와 무관한 턴·자식은 건드리지 않는다.
    let nextCodexSelection: CodexPinnedSelection | undefined;
    if (this.isCodexTurnModel()) {
      nextCodexSelection = codexTurnCarry ?? await this.seed.codexTurns!.snapshotSelection();
      if (this.disposed || stopped()) return;
      const existingSession = this.session;
      const existingSlot = existingSession ? this.sessionSlots.get(existingSession) : undefined;
      if (existingSession && existingSlot && !existingSlot.matchesSelection(nextCodexSelection)) {
        await this.rotateChildForCodexSelection(existingSession, stopped, { waitTurnClose: true });
        if (this.disposed || stopped()) return;
      }
    }
    // 정비 명령은 말풍선도 턴도 세우지 않는다 — 자기 줄 하나가 지시와 진행과 결말을 함께 진다.
    const lane = readChatCommandLaneName(text);
    if (lane === null) {
      // 원장에 서는 것은 사람이 쓴 문면과 첨부 좌표뿐이다 — 자식에게 갈 `text`에는 첨부의 호스트
      // 절대 경로가 붙어 있고, 그 경로는 브라우저 DTO에 오르지 않는다(예약 칩과 같은 계약).
      // 로스터 전달은 그 말풍선 대신 받은 메시지 줄이다. 모델 문면의 머리(보낸 이·messageId)는 화면에 없다.
      if (by?.kind === "objectiveRecord" && by.roster === true) this.pushRosterReceived(by, presentation.display, false);
      else this.push({
        kind: "dispatch",
        text: presentation.display,
        ...(presentation.format ? { format: presentation.format } : {}),
        ...(presentation.attachments.length > 0 ? { attachments: presentation.attachments } : {}),
        at: Date.now(),
        ...(by ? { by } : {}),
      });
    } else {
      this.clearIdleTimer();
      this.commandLane = { name: lane, claudeSessionBefore: this.observedClaudeSessionId };
      this.push({ kind: "command", name: lane, at: Date.now() });
    }
    // 활동 보고가 먼저다. 실패하면 자식을 부르지 않는다 — 턴이 도는데 축이 휴면이라고 말하는
    // 상태를 만들지 않기 위해, 여기서는 일을 시작하지 않는 쪽을 고른다.
    const started = lane === null ? this.openTurn("dispatch") : this.seed.reportActivity(true);
    if (!started) {
      this.push({ kind: "error", code: "chat_activity_unavailable" });
      this.endCommandLane({ ok: false });
      if (lane === null) this.push({ kind: "turn-end", ok: false });
      return;
    }
    try {
      let session = await this.ensureSession(nextCodexSelection);
      // 세션을 여는 동안 중지가 눌렸다면 이 턴은 이미 아무도 기다리지 않는다. 자식은 그대로 두고
      // 턴만 접는다 — 세션은 다음 메시지의 것이다.
      if (stopped()) {
        this.endCommandLane({ ok: false });
        this.closeTurn({ stopped: true });
        return;
      }
      // 세션을 얻은 뒤 이 자리에 닿기까지 자식이 죽었을 수 있다(startup 실패는 리더를 곧바로
      // 끝낸다). 폐기된 세션의 `send()`는 조용히 버려지므로 기다릴 결말도 생기지 않는다 —
      // 그 자리에 대기를 걸면 이 세션의 큐 전체가 영영 풀리지 않는다.
      if (this.session !== session) {
        this.endCommandLane({ ok: false });
        this.closeTurn({ ok: false });
        return;
      }
      const settled = new Promise<void>((resolve) => {
        this.awaitingTurn = resolve;
      });
      // 문맥 내역은 보내기 **직전**에 묻는다. 턴이 돌기 시작하면 자식이 control 채널을 닫는다.
      // 정비 명령은 이 스냅숏을 건너뛴다 — 그 셋은 문맥을 **바꾸는** 쪽이라 시작 시점의 값이
      // 남을 자리가 없고, 끝난 뒤에 다시 묻는 것이 유일하게 뜻이 있는 측정이다.
      // 턴 경계에서 적용 중인 모델·강도가 있으면 그것이 끝난 뒤에 보낸다 — 먼저 보내면 이 말이
      // 바꾸기 전의 모델로 답해진다.
      if (this.coordinateFlight) await this.coordinateFlight;
      if (this.session !== session || stopped()) {
        this.endCommandLane({ ok: false });
        this.closeTurn(stopped() ? { stopped: true } : { ok: false });
        return;
      }
      let slot = this.sessionSlots.get(session);
      if (slot && this.isCodexTurnModel()) {
        if (nextCodexSelection === undefined) {
          nextCodexSelection = codexTurnCarry ?? await this.seed.codexTurns!.snapshotSelection();
          if (this.session !== session || stopped()) {
            this.endCommandLane({ ok: false });
            this.closeTurn(stopped() ? { stopped: true } : { ok: false });
            return;
          }
        }
        if (!slot.matchesSelection(nextCodexSelection)) {
          await this.rotateChildForCodexSelection(session, stopped, { waitTurnClose: false });
          if (stopped() || this.disposed) {
            this.endCommandLane({ ok: false });
            this.closeTurn({ stopped: true });
            return;
          }
          session = await this.ensureSession(nextCodexSelection);
          if (this.session !== session || stopped()) {
            this.endCommandLane({ ok: false });
            this.closeTurn(stopped() ? { stopped: true } : { ok: false });
            return;
          }
          slot = this.sessionSlots.get(session);
        }
        if (slot) {
          const bound = await slot.beginTurn({ selection: nextCodexSelection });
          if (!bound || this.session !== session || stopped()) {
            slot.endTurn({ draining: false });
            this.endCommandLane({ ok: false });
            this.closeTurn(stopped() ? { stopped: true } : { ok: false });
            return;
          }
          this.activeTurnCodexSelection = bound;
        }
      }
      if (lane === null) this.requestContextSnapshot(session, "start");
      await session.send({ id: randomUUID(), content: tagChatOrigin(text, by, presentation.display, presentation.format) });
      // 이제부터 이 턴은 자식의 것이기도 하다 — 중지해도 자식이 결말을 낸다.
      this.turnReachedChild = true;
      await settled;
      // 문맥을 바꾼 명령의 결과는 계기에 곧바로 실린다 — 압축이 얼마를 되찾았는지, 초기화 뒤
      // 창이 얼마나 비었는지는 지금 물어야 알 수 있다.
      if (lane !== null && this.session === session) this.requestContextSnapshot(session, "end");
    } catch (error) {
      // 중지는 실패가 아니다 — 오류 줄을 세우면 사용자가 스스로 한 일을 고장으로 읽는다.
      this.endCommandLane({ ok: !stopped() ? false : true });
      if (stopped()) this.closeTurn({ stopped: true });
      else {
        // ensureSdk()가 이미 CLI 없음 오류(chat_cli_unavailable)를 push했다면 일반 실패 코드로 덮어쓰지 않는다.
        const alreadyClassified = error instanceof Error && error.message === "chat_cli_unavailable";
        if (!alreadyClassified) this.push({ kind: "error", code: "chat_turn_failed" });
        this.closeTurn({ ok: false });
      }
    }
  }

  /**
   * 도는 정비 줄을 닫는다. 이미 닫혔으면 아무 일도 하지 않는다.
   *
   * 이 자리가 `closeTurn`과 나란히 불리는 이유: 두 레인은 배타적이라 어느 한쪽만 열려 있고,
   * 실패 경로는 둘 중 무엇이 열려 있었는지 알 필요 없이 양쪽을 닫으면 된다.
   */
  private endCommandLane(end: {
    readonly ok: boolean;
    readonly summary?: string;
    readonly compact?: AgentChatCompactResult;
  }): void {
    if (!this.commandLane) return;
    this.commandLane = null;
    this.activeSlot()?.endTurn({ draining: false });
    this.activeTurnCodexSelection = null;
    this.lastFailedTurnCodex = null;
    this.armedRecoveryRetry = null;
    this.syncCodexSlotState();
    this.push({
      kind: "command-end",
      ok: end.ok,
      ...(end.summary === undefined ? {} : { summary: end.summary }),
      ...(end.compact === undefined ? {} : { compact: end.compact }),
    });
    this.seed.reportActivity(false);
    this.applyPendingCoordinates();
    const waiting = this.awaitingTurn;
    this.awaitingTurn = null;
    waiting?.();
    this.releaseTurnCloseWaiters();
    this.refreshIdleTimer();
  }

  /**
   * 이 세션의 트랜스크립트 좌표를 Objective에 심는다.
   *
   * 공유 홈에서는 옮길 파일이 없다 — 트랜스크립트는 이미 정본 자리에서 자라고 있다. 남는 일은
   * 좌표를 확정하는 것뿐이며, 세션 id가 바뀌지 않는 한 다시 할 일도 없다(resume이 새 id를 낳는
   * 경우에만 다시 확정한다).
   */
  /**
   * 좌표 심기를 한 번에 하나만 날린다.
   *
   * 리더는 메시지마다 이 자리를 지난다. 첫 시도가 파일을 못 찾아 실패하는 것은 정상이므로
   * (자식이 아직 트랜스크립트를 만들지 않았다) 다음 메시지가 다시 시도해야 하는데, 가드가 없으면
   * 그 사이 도착한 메시지들이 같은 좌표를 겹쳐 심어 Objective write-back이 여러 번 인다.
   */
  private syncProviderSessionOnce(): void {
    // 날고 있는 동안 들어온 요청은 버리지 않고 기억한다. 첫 조회가 파일을 못 찾는 것은 정상
    // 경로이고(자식이 아직 트랜스크립트를 만들지 않았다), 그 재시도를 삼키면 마지막 프레임에서
    // 요청된 좌표가 영영 심기지 않는다.
    if (this.syncFlight) {
      this.syncDirty = true;
      return;
    }
    this.syncDirty = false;
    this.syncFlight = this.syncProviderSession()
      .catch(() => undefined)
      .finally(() => {
        this.syncFlight = null;
        // 아직 심지 못한 좌표가 남아 있을 때만 한 번 더 간다 — 심었다면 다시 갈 이유가 없다.
        if (this.disposed || !this.syncDirty) return;
        if (this.latestSessionId !== this.reportedSessionId) this.syncProviderSessionOnce();
      });
  }

  private async syncProviderSession(): Promise<void> {
    const sessionId = this.latestSessionId;
    if (!sessionId || sessionId === this.reportedSessionId) return;
    // 좌표를 못 찾으면 심지 않는다 — 없는 파일을 durable 권위로 가리키면 터미널 복귀·
    // 재시작이 조용히 세션을 잃는다. 다음 턴이 다시 시도한다.
    const record = await providerSessionRecord({ runtime: this.latestRuntime, id: sessionId }, (id) => this.locateTranscript(id));
    if (!record) return;
    this.reportedSessionId = sessionId;
    const accepted = this.seed.onProviderSessionUpdate({
      harness: "claude-code",
      ...record,
      source: "chat-mode",
      capturedAt: new Date().toISOString(),
    });
    if (accepted === false) {
      this.push({ kind: "error", code: "session_id_conflict" });
      const activeSession = this.session;
      if (activeSession) void activeSession.close().catch(() => undefined);
    }
  }

  /**
   * 세션 id가 앉은 트랜스크립트 파일. resume은 원 경로의 이웃을 먼저 보고, 없으면 projects
   * 아래를 훑는다 — cwd → 디렉터리 이름 인코딩 규칙을 재구현하지 않기 위해서이고, 세션 id가
   * 고유하므로 훑어서 찾은 것은 우리 것이 맞다.
   *
   * 공유 홈에는 남의 세션도 함께 산다. 격리 dir 시절의 "디렉터리가 하나뿐"이라는 지름길은
   * 여기서 성립하지 않는다.
   */
  private async locateTranscript(sessionId: string): Promise<string | null> {
    if (this.seed.origin.kind === "resume") {
      const sibling = path.join(path.dirname(this.seed.origin.transcriptPath), `${sessionId}.jsonl`);
      if (await isExistingFile(sibling)) return sibling;
    }
    const projectsRoot = path.join(this.seed.claudeConfigDir, "projects");
    const entries = await fs.readdir(projectsRoot, { withFileTypes: true }).catch(() => null);
    if (!entries) return null;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(projectsRoot, entry.name, `${sessionId}.jsonl`);
      if (await isExistingFile(candidate)) return candidate;
    }
    return null;
  }
}

async function isExistingFile(candidate: string): Promise<boolean> {
  const stat = await fs.stat(candidate).catch(() => null);
  return stat?.isFile() === true;
}

export class AgentChatRegistry {
  private readonly sessions = new Map<string, AgentChatSession>();
  private readonly ensureFlights = new Map<string, Promise<AgentChatSession>>();
  /** dispose 진행 중 tombstone — 이 창에서의 ensure 재진입이 두 번째 필자를 만든다. */
  private readonly disposals = new Map<string, Promise<void>>();
  private readonly generations = new Map<string, number>();
  private readonly createSdk: CreateChatSdk;
  private readonly idleTtlMs: number | null;

  constructor(createSdk: CreateChatSdk = createChatSdkFactory(), options: AgentChatRegistryOptions = {}) {
    this.createSdk = createSdk;
    this.idleTtlMs = normalizeIdleTtlMs(options.idleTtlMs);
  }

  has(objectiveId: string): boolean {
    return this.sessions.has(objectiveId);
  }

  isBusy(objectiveId: string): boolean {
    return this.sessions.get(objectiveId)?.busy === true;
  }

  /** 세션이 없으면 만들고 트랜스크립트를 재생한다. 동시 진입은 한 생성으로 수렴한다. */
  async ensure(objectiveId: string, seed: () => AgentChatSessionSeed): Promise<AgentChatSession> {
    // dispose가 진행 중이면 새 세션을 만들지 않는다 — 터미널 복귀와 경합해 같은 Claude 세션의
    // 이중 필자가 되는 창이다. 호출자(스트림·메시지 라우트)는 chat_unavailable로 답한다.
    if (this.disposals.has(objectiveId)) throw new Error("chat_session_disposing");
    const existing = this.sessions.get(objectiveId);
    if (existing) return existing;
    const inFlight = this.ensureFlights.get(objectiveId);
    if (inFlight) return inFlight;
    const flight = (async () => {
      const session = new AgentChatSession(objectiveId, seed(), this.createSdk, this.idleTtlMs);
      await session.replayTranscript();
      this.sessions.set(objectiveId, session);
      return session;
    })().finally(() => {
      this.ensureFlights.delete(objectiveId);
    });
    this.ensureFlights.set(objectiveId, flight);
    return flight;
  }

  get(objectiveId: string): AgentChatSession | undefined {
    return this.sessions.get(objectiveId);
  }

  /**
   * 이 Objective의 채팅이 접힌 횟수. 접기가 시작되는 순간 오른다 — 비동기로 자식을 여는 쪽이
   * 시작할 때 읽은 값과 비교해, 그 사이 채팅을 떠났으면 열지 않는다.
   */
  generation(objectiveId: string): number {
    return this.generations.get(objectiveId) ?? 0;
  }

  async dispose(objectiveId: string, options?: { readonly ifIdle?: boolean }): Promise<void> {
    if (options?.ifIdle) {
      const pending = this.disposals.get(objectiveId);
      if (pending) return pending;
      if (this.ensureFlights.has(objectiveId)) return;
      const session = this.sessions.get(objectiveId);
      if (!session || !session.isIdleForDispose()) return;
      // 완료는 이미 열린 소켓을 닫지 않는다. 준비 중이던 이전 요청은 무효화하되,
      // 다음 입력과 기존 구독자가 같은 셸을 사용하도록 타이머와 같은 자식 회수 경로를 탄다.
      this.generations.set(objectiveId, this.generation(objectiveId) + 1);
      await session.reclaimIdleChild();
      return;
    }
    this.generations.set(objectiveId, this.generation(objectiveId) + 1);
    const pending = this.disposals.get(objectiveId);
    if (pending) return pending;
    // tombstone은 동기로 먼저 세운다 — 이후 도착하는 ensure는 전부 거부되고, 이미 in-flight인
    // 생성은 완주를 기다린 뒤 접는다. 그냥 돌아가면 DELETE가 터미널을 되살린 뒤에 pending
    // ensure가 chat 세션을 등록해 같은 Claude 세션의 이중 필자가 된다.
    const disposal = (async () => {
      const flight = this.ensureFlights.get(objectiveId);
      if (flight) await flight.then(() => undefined, () => undefined);
      const session = this.sessions.get(objectiveId);
      if (!session) return;
      this.sessions.delete(objectiveId);
      await session.dispose();
    })();
    this.disposals.set(objectiveId, disposal);
    try {
      await disposal;
    } finally {
      this.disposals.delete(objectiveId);
    }
  }

  async disposeAll(): Promise<void> {
    const objectiveIds = new Set([...this.sessions.keys(), ...this.ensureFlights.keys()]);
    await Promise.all([...objectiveIds].map((objectiveId) => this.dispose(objectiveId)));
  }
}

function sameCoordinates(a: ChatCoordinates, b: ChatCoordinates): boolean {
  return a.model === b.model && a.launchEffort === b.launchEffort;
}

/** 이 좌표의 모델이 실제로 담을 수 있는 문맥. 카탈로그 창이 없으면 Claude Code의 두 좌표 중 하나다. */
function modelCapacity(coordinates: ChatCoordinates): number {
  const window = coordinates.contextWindow;
  if (typeof window === "number" && Number.isFinite(window) && window > 0) return window;
  return fallbackContextWindow(coordinates.model);
}

/** 그룹 대화의 휴면 세션은 이 런타임 이력에서 말풍선만 뽑는다. 개인 채팅의 도구 원장은 싣지 않는다. */
export function runtimeHistoryJournal(history: readonly RuntimeHistoryEntry[], cwd?: string): readonly AgentChatStreamEvent[] {
  const events: AgentChatStreamEvent[] = [];
  const replay = createRuntimeHistoryReplay((event) => events.push(event), cwd);
  for (const event of history) {
    if (event.kind === "history-message") replay.ingest(event);
  }
  replay.end();
  return events;
}

/** 사람 말이 턴을 열고, 다음 사람 말이나 이력 끝에서 턴을 닫는다. */
function createRuntimeHistoryReplay(emit: (event: AgentChatStreamEvent) => void, cwd?: string) {
  const options = cwd ? { cwd } : {};
  let inTurn = false;
  let turns = 0;
  const begin = (event: AgentChatStreamEvent): void => {
    emit(event);
    inTurn = true;
    turns += 1;
  };
  const end = (): void => {
    if (inTurn) emit({ kind: "turn-end", ok: true });
    inTurn = false;
  };
  const assistant = (event: AgentChatStreamEvent): void => {
    if (!inTurn) begin({ kind: "turn-start" });
    emit(event);
  };
  return {
    get turns() { return turns; },
    end,
    ingest(event: RuntimeHistoryEntry): void {
      if (event.kind === "history-tool") {
        for (const item of chatEventsFromHistoryTool(event, options)) assistant(item);
        return;
      }
      const raw = typeof event.content === "string" ? event.content
        : event.content.flatMap((block) => block.kind === "text" ? [block.text] : []).join("\n");
      const text = maskChatText(event.role === "user" ? raw.replace(/^<fleet-origin\b[^>]*\/>\n/, "") : raw, options).text;
      if (event.role === "user") {
        end();
        begin(text.length > 0 ? { kind: "dispatch", text } : { kind: "turn-start" });
      } else if (text.length > 0) assistant({ kind: "text", text });
    },
  };
}
