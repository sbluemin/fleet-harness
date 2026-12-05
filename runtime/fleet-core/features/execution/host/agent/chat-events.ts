import { homedir } from "node:os";
import type { RuntimeEvent, RuntimeHistoryEntry, RuntimeTaskStep, RuntimeTool } from "@fleet-console/agent-runtime/canonical";
import type { ConsoleActionInput } from "@fleet-console/protocol/features/execution/shared/control";
import type { ContextRowOrigin, ContextRowOriginKind } from "@fleet-console/protocol/features/workspace/shared/context-origin";

import { isChatCommandLane, type ChatCommandConsoleTarget } from "./chat-command-policy.js";
import { splitQuotedPrompt, type ComposerQuote } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { splitLaunchAttachmentInstructions } from "./launch-attachments.js";
import { unwrapFleetLazyToolCall } from "../runtime-inputs/antigravity-lazy-mcp.js";

/**
 * Chat Mode의 브라우저行 이벤트 어휘와, 두 원천(트랜스크립트 JSONL·SDK 메시지 스트림)을
 * 같은 어휘로 옮기는 매퍼.
 *
 * 이벤트에는 텍스트·도구 요약·도구 결과 요약만 싣는다 — providerSession 식별자·트랜스크립트
 * 경로·원문 파일 경로는 서버 상태로만 남는다(Console 보안 계약). 도구 결과는 첫 줄만, 상한
 * 아래로, 경로 정규화와 자격 증명 마스킹을 통과한 뒤에야 나간다. thinking 블록은 두 원천
 * 모두에서 버린다 — thought 내용은 공개 출력 꼬리가 되어선 안 된다(Terminal 플러그인 불변식).
 */

/** 쓰기 계열 도구가 남긴 파일 변경 — 도구 입력에서 접는다(원문 본문은 싣지 않는다). */
/** 사람이 아닌 발화자 — 브라우저 DTO 에 실리며 제목만 싣고 경로·세션 신원은 없다. */
export type ChatOrigin = { readonly kind: "objectiveRecord"; readonly objectiveId: string; readonly title: string; readonly roster?: true } | { readonly kind: "plugin"; readonly pluginId: string; readonly humanInput?: ConsoleActionInput["humanInput"] };

/**
 * 사용자가 함께 보낸 이미지 하나. 브라우저에 가는 것은 미리보기 라우트의 좌표(id)뿐이고 호스트
 * 경로는 서버에 남는다. `lapsed`는 지시 줄은 남았지만 바이트가 이미 회수된 자리다 — 지난
 * 프로세스의 재생이 여기로 온다(스토어는 기동 때 자기 네임스페이스를 비운다).
 */
export type ChatAttachment = { readonly id: string } | { readonly lapsed: true } | { readonly quote: ComposerQuote };

/**
 * 말풍선 문면에서 인용 줄(`[Fleet quote] …`)을 떼어 인용 첨부로 옮긴다 — 다른 표면이 입력창에 붙인 인용은 프롬프트 끝 줄로
 * 합성되어 오므로, 라이브와 재생이 같은 판정으로 문면과 칩을 가른다.
 */
export function splitDisplayQuotes(text: string): { readonly text: string; readonly attachments: readonly ChatAttachment[] } {
  const split = splitQuotedPrompt(text);
  return { text: split.text, attachments: split.quotes.map((quote) => ({ quote })) };
}

export interface AgentChatChange {
  readonly file: string;
  /** Edit 입력의 줄 수. 파일시스템 diff가 아니다. */
  readonly added: number;
  readonly removed: number;
  /** Write 입력 줄 수. 이전 버전이 없으므로 diff의 추가 줄이 아니다. */
  readonly written?: number;
}

export interface AgentChatQuestionOption {
  readonly label: string;
  readonly description: string;
}

/**
 * 모델이 사용자에게 내민 질문 하나. 다른 도구 입력과 달리 본문을 그대로 싣는다 — 이 문장들은
 * 모델이 **사용자에게 보여주려고** 쓴 것이라, 실행 결과가 새는 경로가 아니다. 대신 상한은 진다.
 */
export interface AgentChatQuestion {
  readonly header: string;
  readonly question: string;
  readonly multiSelect: boolean;
  readonly options: readonly AgentChatQuestionOption[];
}

/** 답을 기다리는 두 형태. 통로(canUseTool)는 하나지만 화면에서 하는 말이 다르다. */
export type AgentChatAskForm = "question" | "plan";

/**
 * 턴보다 오래 사는 작업의 종류. SDK의 `task_type`을 제품 어휘로 접는다 —
 * `local_agent`/`local_bash`/`local_workflow`가 오늘 실제로 도착하는 값이고,
 * 새 종류는 `other`로 떨어져 조용히 사라지지 않는다.
 */
export type AgentChatJobKind = "agent" | "shell" | "workflow" | "other";

/** 잡의 결말. SDK `task_notification.status`를 그대로 옮긴 축이다. */
export type AgentChatJobStatus = "completed" | "failed" | "stopped";

/** 워크플로 한 단계 안에서 돈 에이전트 하나. 단계·사용량은 `task_progress`가 실어 온다. */
export interface AgentChatJobAgent {
  readonly label: string;
  /**
   * 이 에이전트가 **실제로 응답한** 신원. `workflow_progress[].model`은 요청·부모 핀이라
   * 여기 두지 않는다 — 자식 전사록 `assistant.message.model`만 확정 값이다. 아직 못 읽었으면
   * 비워 화면이 확정하지 않은 채 "—"를 그리게 둔다.
   */
  readonly model?: string;
  readonly state: string;
  readonly tokens?: number;
  readonly tools?: number;
  readonly durationMs?: number;
  /** 에이전트가 돌려준 값의 첫 줄 — 도구 결과와 같은 문(캡·마스킹·경로 정규화)을 지난다. */
  readonly result?: string;
}

/** 워크플로 단계 하나와 그 아래에서 돈 에이전트들. */
export interface AgentChatJobStage {
  readonly title: string;
  readonly agents: readonly AgentChatJobAgent[];
}

/** 문맥 창을 나눠 쓰는 한 덩어리. */
export interface AgentChatContextSlice {
  readonly name: string;
  readonly tokens: number;
  /** MCP 도구가 속한 서버 이름. 도구가 아닌 항목이나 서버를 모르는 도구에는 없다. */
  readonly server?: string;
  /** 스킬의 vendor 출처 식별자(`userSettings`, `built-in` 등). 스킬이 아닌 항목에는 없다. */
  readonly source?: string;
  /** 플러그인 스킬의 플러그인 이름. */
  readonly plugin?: string;
  /** 서버가 판별한 출처 축(원시 경로 미포함). */
  readonly origin?: ContextRowOrigin;
  /** 홈·프로젝트 출처 안의 세부 갈래. */
  readonly originKind?: ContextRowOriginKind;
  /** 사람이 읽는 묶음 표시명(작전 구역 이름·정규화한 서버/플러그인 이름 등). */
  readonly groupLabel?: string;
}

/**
 * 압축이 실제로 그은 경계의 숫자. `trigger`는 자식이 말한 그대로다 — 자동(문맥이 차서 자식이
 * 스스로)과 수동(`/compact`)을 우리가 경로로 추측하지 않는다. 옛 자식은 싣지 않을 수 있다.
 */
export interface AgentChatCompactResult {
  readonly before: number;
  readonly after?: number;
  readonly durationMs?: number;
  readonly trigger?: "auto" | "manual";
}

export type AgentChatStreamEvent =
  | { readonly kind: "replay-start" }
  /** 접속 시점의 snapshot이 모두 도착했다. 이 앞의 live opener는 복원이지 새 도착이 아니다. */
  | { readonly kind: "snapshot-end"; readonly turns: number }
  /**
   * 이 턴이 **시작될 때까지의** 문맥 창 내역.
   *
   * 종료 시점이 아닌 이유는 실측이다: 자식은 턴이 시작되면 control 채널을 닫아, 턴이 시작하는
   * 그 순간의 요청만 답을 받는다(+0ms 성공, +250ms부터 턴이 끝날 때까지 전부 거절). 그래서 방금
   * 끝난 턴이 더한 몫은 다음 턴이 시작될 때 비로소 드러나고, 화면은 그 지연을 감추지 않는다.
   *
   * 저널에 남는 이유는 두 가지다: 재접속한 브라우저가 지금 총량을 되찾고, 지나간 턴이 각자
   * 자기 시작 시점의 총량을 간직해 턴별 증가분이 재생에서도 같은 값으로 읽힌다.
   */
  | {
      readonly kind: "context";
      /** 실제로 쓰인 몫의 합. 예약분과 남은 자리는 여기 들어가지 않는다. */
      readonly total: number;
      readonly max: number;
      /** 자동 압축을 위해 미리 비워 둔 자리. 쓴 것이 아니지만 쓸 수도 없다. */
      readonly reserved?: number;
      /** 자동 압축이 걸리는 지점. 꺼져 있으면 생략한다 — 없는 임계선을 그리지 않기 위해서다. */
      readonly compactAt?: number;
      readonly slices: readonly AgentChatContextSlice[];
      readonly memoryFiles?: readonly AgentChatContextSlice[];
      readonly mcpTools?: readonly AgentChatContextSlice[];
      readonly skills?: readonly AgentChatContextSlice[];
      /**
       * 이 내역이 언제의 것인가. 부재는 `"start"`이며 그것이 옛 저널의 뜻이기도 하다.
       *
       * 두 값이 갈리는 자리는 총량이다. `"start"`는 이 턴이 **시작될 때**의 값이라 턴이 도는 동안
       * 흐른 라이브 총량보다 작을 수 있고, 그때 총량까지 갈아 끼우면 화면의 숫자가 뒤로 간다.
       * `"end"`는 턴이 닫힌 뒤 다시 물어 받은 값이므로 무조건 권위다.
       */
      readonly asOf?: "start" | "end";
    }
  /**
   * 턴이 도는 동안의 총량. **라이브 전용이며 저널에 싣지 않는다.**
   *
   * control 채널로는 이 값을 얻을 수 없다 — 실측하면 그 왕복이 21~88초이고 요청이 직렬로 줄을
   * 서므로, 턴 중에 물어 봐야 답은 턴이 끝난 뒤에 온다. 대신 SDK가 모델 호출마다 흘리는
   * `message_delta`의 usage를 읽는다. 그 합(`input_tokens` + 캐시 읽기/쓰기)은 자식이 세는
   * spent 총량과 **같은 수**였고(실측 5건 일대일), 그래서 이것은 추정이 아니라 측정이다.
   *
   * 내역은 실리지 않는다. 카테고리 분해는 control 채널만 알고, 그것은 턴이 닫힌 뒤에 온다.
   */
  | { readonly kind: "context-live"; readonly total: number; readonly max: number }
  | { readonly kind: "replay-end"; readonly turns: number }
  /** `by` 는 사람이 아닌 저자 — 플러그인·다른 Objective 이 보낸 지시. 없으면 사람이 친 것이다. */
  | { readonly kind: "dispatch"; readonly text: string; readonly format?: "markdown"; readonly attachments?: readonly ChatAttachment[]; readonly at?: number; readonly by?: ChatOrigin }
  /**
   * 도는 턴이 사용자의 말 하나를 집어갔다 — 새 턴을 열지 않고 **그 턴 안에** 선다.
   *
   * `dispatch`와 가르는 것은 모양이 아니라 사실이다. 저쪽은 이 말이 한 턴을 열었다는 뜻이고,
   * 이쪽은 이미 돌던 턴이 도중에 이 말을 읽었다는 뜻이다. 한 kind로 합치면 원장이 턴을
   * 하나 더 세우고, 사용자는 자기가 고쳐 준 방향이 다음 턴의 일이었다고 읽는다.
   */
  | { readonly kind: "turn-inject"; readonly text: string; readonly format?: "markdown"; readonly attachments?: readonly ChatAttachment[]; readonly at?: number; readonly by?: ChatOrigin }
  /**
   * 자식이 문맥을 비웠다(`/clear`). 서버가 이 신호를 받아 저널을 비우고 `cleared`를 낸다 —
   * 이 이벤트 자체는 원장에 남지 않는다.
   */
  | { readonly kind: "reset"; readonly at?: number }
  /**
   * 이 세션의 기록을 비웠다. 화면의 원장도 함께 비운다.
   *
   * 이음매 한 줄로 끝내지 않는 이유: 자식이 잊은 대화를 화면이 계속 보여 주면, 그 위쪽을 읽고
   * 이어서 묻는 사람에게 화면이 거짓말을 한다. 문맥이 사라진 대화는 **읽을 수 있는 기록**이
   * 아니라 오해의 원천이므로, 자식과 화면이 같은 것을 잊는다.
   */
  | { readonly kind: "cleared"; readonly at?: number }
  /**
   * 정비 명령 하나가 시작했다. **턴이 아니다.**
   *
   * 턴 문법(회전하는 노드·경과 시계·흐르는 글)은 "모델이 생각하고 있다"를 말한다. 이 명령들은
   * 세션의 상태를 바꾸는 즉시 동작이고 그 중 둘은 모델을 아예 부르지 않으므로, 턴으로 그리면
   * 화면이 없는 사고를 그린다.
   */
  | { readonly kind: "command"; readonly name: string; readonly at?: number }
  /**
   * 그 명령이 지나는 단계. 지금은 압축 하나뿐이며, 자식의 `status` 메시지가 실어 온다.
   *
   * `inTurn`은 정비 줄 **밖에서** 자식이 스스로 압축할 때만 실린다(자동 압축). 그 순간 대화 턴이
   * 열려 있었는지를 원장에 남겨, 재접속한 화면이 경계를 그 턴 안에 둘지 독립 줄로 세울지를
   * 재생 경계로 추측하지 않게 한다 — `received.inTurn`과 같은 이유다. 정비 줄의 진행에는 없다.
   */
  | { readonly kind: "command-progress"; readonly phase: "compacting"; readonly inTurn?: boolean }
  /** 그 명령의 결말. `compact`는 실제로 되찾은 문맥을 함께 싣는다. `inTurn`은 위와 같다. */
  | {
      readonly kind: "command-end";
      readonly ok: boolean;
      /** 자식이 돌려준 한 줄. 압축처럼 숫자가 있는 결말에서는 생략된다. */
      readonly summary?: string;
      /** 압축 전후의 토큰과 소요 시간 — 자식의 `compact_boundary`가 말한 값이다. */
      readonly compact?: AgentChatCompactResult;
      readonly inTurn?: boolean;
    }
  | { readonly kind: "turn-start"; readonly at?: number }
  /**
   * 모델 요청이 시작되었다(message_start, api_retry). 라이브 전용이며 저널에 싣지 않는다.
   * 자발 턴을 열 때 쓰이며 원장에 남기지 않는다.
   */
  | { readonly kind: "request-start" }
  | { readonly kind: "text"; readonly text: string }
  /** 라이브 전용 글자 단위 델타 — 저널에는 싣지 않는다. 완성 text 이벤트가 정정 앵커다. */
  | { readonly kind: "text-delta"; readonly text: string }
  /**
   * 도구 이름이 인자보다 먼저 알려지는 경로. 프로바이더는 이름을 올린 뒤 인자 JSON을 몇 초에
   * 걸쳐 흘리고(실측 8.5s), 게이트웨이는 그 자리에서 content_block_start를 낸다
   * (core-ai-gateway anthropic/protocol.ts).
   *
   * 다만 **오늘 이 이벤트는 실제로 도착하지 않는다**: Agent SDK 0.3.212의 `stream_event`는
   * 타입상 BetaRawMessageStreamEvent 전부를 실을 수 있지만, 실측(2026-08-16, 34초짜리 Write
   * 한 건)에서 tool_use 블록의 시작은 한 번도 넘어오지 않았고 완성 assistant 메시지가 올 때에야
   * 스텝이 섰다. 매핑을 남겨 두는 이유는 그 경로가 열리는 즉시 8.5초가 회수되기 때문이고,
   * 그때까지 그 공백은 원장 꼬리의 "생각 중" 한 줄이 진다.
   *
   * 라이브 전용이다 — 재생 때는 완성 tool 이벤트가 같은 스텝을 세운다.
   */
  | { readonly kind: "tool-start"; readonly id: string; readonly name: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly detail: string;
      /** 상한과 가림을 적용한 입력 발췌. 옛 저널에는 없다. */
      readonly toolDetail?: AgentChatToolDetail;
      /** tool-start·tool-result와 같은 스텝임을 잇는 축. 트랜스크립트 재생에도 실린다. */
      readonly id?: string;
      /** 좌표가 Objective cwd 밖을 가리킨다 — 표시형으로 접히면 구별되지 않으므로 따로 싣는다. */
      readonly outside?: boolean;
      readonly change?: AgentChatChange;
    }
  /** 스텝의 결말. ok는 도구가 돌려준 사실이지 턴의 성패가 아니다. */
  | { readonly kind: "tool-result"; readonly id: string; readonly ok: boolean; readonly summary: string; readonly toolDetail?: AgentChatToolDetail; readonly recipientObjectiveId?: string }
  /**
   * 다른 세션이 이 세션에 보낸 말 한 통 — 도구 줄 하나로 선다.
   *
   * **이 세션의 스트림이 만드는 이벤트가 아니다.** 이 줄의 근거는 오직 **보내는 쪽 라이브 스트림**의
   * 도구 호출과 그 결과다 — 이 경로는 어느 쪽 트랜스크립트도 읽지 않는다. 호출이 성공한 뒤에 서버가
   * 받는 세션의 원장에 이 줄을 세운다.
   *
   * 그래서 출처는 본문이 아니라 서버가 들고 있는 값이다: `from`은 보낸 Objective의 런치 이름(없으면 표시 제목)이며,
   * 발신자가 본문에 무엇을 적든 그 값은 여기 오지 않는다. `id`는 `<보낸 Objective>:<tool_use id>`
   * 라 같은 호출이 두 번 관측돼도 줄은 하나다.
   *
   * 트랜스크립트 재생에서는 절대 만들어지지 않는다 — 기록을 되읽어 세우면 지난 발신이 오늘의
   * 수신으로 다시 서고, 메모리 원장과 재생본이 서로 다른 원장이 된다.
   */
  | { readonly kind: "received"; readonly id: string; readonly from: string; readonly senderObjectiveId?: string; readonly text: string; readonly inTurn: boolean; readonly at?: number }
  /**
   * 모델이 멈춰 서서 사용자를 기다린다. 저널에 남는 이벤트여야 하는 이유는 만료가 없기 때문이다 —
   * 재접속한 브라우저가 이 이벤트로 같은 카드를 다시 세우지 못하면, 대기는 영영 보이지 않는 채로
   * 세션 하나를 붙든다.
   */
  | {
      readonly kind: "ask";
      /** tool_use id. 답변 라우트가 이 좌표로 대기 중인 질문을 찾는다. */
      readonly id: string;
      readonly form: AgentChatAskForm;
      /** form="question"일 때의 질문들. */
      readonly questions?: readonly AgentChatQuestion[];
      /** form="plan"일 때의 계획 본문(마크다운). */
      readonly plan?: string;
      /**
       * 계획이 상한에 잘렸다. 승인은 "본 것에 동의한다"는 뜻이라, 보여 주지 못한 단계가 있으면
       * 카드는 승인을 열지 않는다 — 잘린 앞부분만 보고 누른 승인은 전문을 통과시킨다.
       */
      readonly truncated?: true;
    }
  /** 그 대기의 결말. answered/dismissed는 질문, approved/revised는 계획이 쓴다. */
  | {
      readonly kind: "ask-settled";
      readonly id: string;
      readonly outcome: "answered" | "dismissed" | "approved" | "revised";
      /** 사람이 아닌 답변자 — 플러그인·다른 Objective. */
      readonly by?: ChatOrigin;
      /** 접힌 줄이 보일 값 — header → 사용자가 고른 것. */
      readonly answers?: readonly { readonly header: string; readonly value: string }[];
    }
  /** answer는 SDK result가 말한 최종 응답 텍스트다 — 클라이언트가 마지막 text를 Answer로 승격할 때의 서버 권위. */
  /**
   * `stopped`는 사용자가 끊은 턴이다 — 실패와 같은 자리에 두지 않는 이유는 결말이 다르기 때문이다.
   * 실패는 "하려던 일이 안 됐다"이고 중지는 "하려던 일을 그만두게 했다"이며, 후자에는 고칠 것이 없다.
   */
  | { readonly kind: "turn-end"; readonly ok: boolean; readonly durationMs?: number; readonly answer?: string; readonly stopped?: boolean; readonly failure?: import("@fleet-console/protocol/features/execution/shared/control").ConsoleTurnFailure }
  /**
   * 턴보다 오래 사는 작업 하나가 등록됐다. 이 축이 원장의 턴 시계와 별개로 존재해야 하는
   * 이유는 단순하다 — 백그라운드 작업은 정의상 턴을 넘겨서 살고, 턴 시계 하나로는 그것을
   * 참되게 말할 수 없다. `id`는 SDK의 `task_id`이며 잡의 유일한 좌표다.
   */
  | {
      readonly kind: "job";
      readonly id: string;
      readonly jobKind: AgentChatJobKind;
      readonly title: string;
      /** 이 잡을 낳은 도구 스텝. 원장의 그 줄과 잡을 잇는다. */
      readonly toolUseId?: string;
      /** 서브에이전트 유형 또는 워크플로 이름 — "누구의 작업인가"의 답. */
      readonly who?: string;
      readonly at?: number;
    }
  /** 도는 동안의 맥박. 값이 없는 필드는 싣지 않는다(0과 미상은 다르다). */
  | {
      readonly kind: "job-progress";
      readonly id: string;
      readonly note?: string;
      readonly tokens?: number;
      readonly tools?: number;
      readonly durationMs?: number;
      readonly lastTool?: string;
      readonly stages?: readonly AgentChatJobStage[];
    }
  /**
   * 잡의 결말. `stopped`는 실패가 아니라 끝나기 전에 거둬진 것이다.
   * `status`가 없으면 **끝났다는 사실만** 아는 것이다 — 알아보지 못한 결말에 성공을 적는 것이
   * 이 원장이 고치려는 바로 그 거짓말이므로, 모르면 비워 둔다.
   */
  | {
      readonly kind: "job-end";
      readonly id: string;
      readonly status?: AgentChatJobStatus;
      readonly summary?: string;
      readonly tokens?: number;
      readonly tools?: number;
      readonly durationMs?: number;
    }
  /**
   * 지금 살아 있는 잡의 전량. REPLACE 시맨틱이다 — 세는 것이 아니라 통째로 갈아 끼운다.
   * 워크플로 1건은 spawn 1회에 stop N회를 내므로 가감산 카운터는 반드시 어긋난다.
   */
  | { readonly kind: "jobs"; readonly ids: readonly string[] }
  /**
   * 아직 시작하지 않은 예약 지시의 전량. `jobs`와 같은 REPLACE 시맨틱이며, 라이브 전용이다 —
   * 큐는 지나간 사실이 아니라 지금의 사정이라 저널에 쌓을 것이 없고, 재접속은 구독 시점의
   * 스냅숏 하나로 자리를 되찾는다.
   *
   * 서버가 권위인 이유는 취소 때문이다. 화면이 자기 카운터를 들고 있으면 취소가 무엇을 지웠는지
   * 서버와 화면이 각자 말하게 되고, 그 둘이 어긋나는 순간 사용자는 취소되지 않은 지시를 취소된
   * 것으로 읽는다.
   */
  | { readonly kind: "queue"; readonly entries: readonly AgentChatQueueEntry[] }
  /**
   * 채팅 중 모델·강도를 바꿔 자식에 적용했다. 원장의 기록 줄이 되며, `effort`는 런치 어휘다
   * (`null`은 모델 기본).
   */
  | {
      readonly kind: "coordinates";
      readonly model: string;
      readonly effort: string | null;
      readonly from: { readonly model: string; readonly effort: string | null };
      readonly at?: number;
    }
  /** 턴이 닫히면 적용될 예약. REPLACE 시맨틱이며 `null`은 예약이 없다는 뜻이다. */
  | { readonly kind: "coordinates-pending"; readonly pending: { readonly model: string; readonly effort: string | null } | null }
  | { readonly kind: "error"; readonly code: string };

/** 예약된 지시 하나 — 좌표와 사용자가 쓴 문면. 취소는 이 좌표로만 닿는다. */
export interface AgentChatQueueEntry {
  readonly id: string;
  readonly text: string;
  readonly by?: ChatOrigin;
}

/**
 * 저널에 실리는 형태. seq는 재접속 클라이언트가 중복 반영을 걸러내는 단조 축이고, at은
 * 이벤트가 서버 원장에 선 시각이다. 클라이언트 수신 시각으로 생각 공백을 재면 재접속 뒤
 * snapshot이 한꺼번에 도착할 때 모든 공백이 0초가 된다 — 원장 시각이어야 라이브 턴을
 * 다시 붙여도 공백과 활동 경계를 같은 시간축으로 복원한다.
 */
export interface AgentChatJournalEvent {
  readonly seq: number;
  readonly at?: number;
  readonly event: AgentChatStreamEvent;
}

export interface AgentChatToolDetail {
  /** 각 섹션은 실제 도구 입력·결과이며 가상의 파일시스템 스냅샷이 아니다. */
  readonly sections: readonly {
    readonly kind: "command" | "output" | "read" | "write" | "before" | "after" | "message" | "result";
    readonly text: string;
    readonly truncated?: boolean;
    readonly totalLines?: number;
    /** CLI Read 결과에 번호 접두가 있었다면 그 첫 번째 실제 파일 행. */
    readonly firstLine?: number;
    /** 정화 과정에서 실제로 내용이 가려졌을 때만 고지를 표시한다. */
    readonly masked?: true;
    /** Edit의 이전·새 입력 쌍. 파일 행 번호가 아니라 발췌 안의 위치다. */
    readonly pair?: number;
  }[];
}

const MAX_TOOL_DETAIL_CHARS = 160;
const MAX_TOOL_RESULT_CHARS = 120;
const MAX_TEXT_CHARS = 60_000;
/** 질문 본문의 상한. 모델이 쓴 문장이라 실어도 되지만, 카드가 패널을 삼키지 않을 만큼만 싣는다. */
const MAX_QUESTION_CHARS = 400;
/** header 전용 상한. 옵션 라벨은 자르지 않는다 — 아래 주석 참조. */
const MAX_HEADER_CHARS = 120;
const MAX_OPTION_DESC_CHARS = 400;
/** 계획 본문 상한 — 텍스트 이벤트와 같다. 넘으면 잘린 사실을 이벤트가 함께 말한다. */
const MAX_PLAN_CHARS = 60_000;
const MAX_QUESTIONS = 4;
const MAX_OPTIONS = 4;

/**
 * 답을 기다리며 멈추는 두 도구. 통로는 `canUseTool` 하나이고, 이 집합 밖의 도구는 그 콜백을
 * 그냥 통과한다 — 채팅 세션은 권한 게이트를 새로 세우지 않는다(모드는 그대로 bypass다).
 */
export const AGENT_CHAT_ASK_TOOLS: ReadonlySet<string> = new Set(["AskUserQuestion", "ExitPlanMode"]);

/** 쓰기 계열 — 이 도구들만 변경 장부에 오른다. */
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/**
 * 성공했을 때의 결과가 곧 내용인 도구들. 이쪽 결과의 첫 줄은 파일 본문·검색 히트·가져온
 * 페이지의 첫 줄이라, 요약으로 실으면 스텝 칩이 내용 유출 경로가 된다. 쓰기 계열도 같은
 * 이유로 비운다 — 그쪽은 변경 줄 수가 이미 결말을 말한다. 실패는 예외다: 무엇이 잘못됐는지는
 * 내용이 아니라 판단에 필요한 사실이므로 첫 줄을 그대로 싣는다.
 */
const CONTENT_RESULT_TOOLS = new Set([
  "Read", "NotebookRead", "Glob", "Grep", "WebFetch", "WebSearch", "Task", "Agent",
]);

/**
 * 좌표가 파일을 가리키는 입력 필드. NotebookEdit만 `notebook_path`를 쓰므로 이 목록에서 빠지면
 * 노트북 편집은 대상도 변경 장부도 Theater 밖 표식도 없이 지나간다.
 */
const PATH_KEYS = ["file_path", "path", "notebook_path"];

interface TranscriptContentBlock {
  readonly type?: unknown;
  readonly text?: unknown;
  readonly name?: unknown;
  readonly id?: unknown;
  readonly input?: unknown;
  readonly tool_use_id?: unknown;
  readonly content?: unknown;
  readonly is_error?: unknown;
}

interface TranscriptLine {
  readonly type?: unknown;
  /** `system` 줄의 종류. 압축 경계(`compact_boundary`)만 읽는다. */
  readonly subtype?: unknown;
  /** 압축 경계의 숫자. 라이브 스트림과 같은 값을 CLI가 camelCase로 적는다. */
  readonly compactMetadata?: unknown;
  readonly isMeta?: unknown;
  readonly isSidechain?: unknown;
  readonly isCompactSummary?: unknown;
  readonly error?: unknown;
  readonly timestamp?: unknown;
  /**
   * 이 줄을 누가 만들었는가. CLI가 출처를 아는 줄에만 실린다 — 관측된 값은 `human`(사람 입력),
   * `task-notification`(백그라운드 작업 결말), `peer`(다른 세션)다. 사람 발화에 `human` 아닌
   * kind가 붙을 이유가 없으므로, **필드가 있는데 human이 아니면** 주입으로 읽는다.
   *
   * 반대로 **부재는 아무것도 뜻하지 않는다.** 이 필드가 없는 사람 발화가 실제로 있다(구버전 CLI가
   * 남긴 줄, 새 세션이 보낸 `promptSource:"sdk"` 줄). 부재를 "사람 아님"으로 읽으면 지시가
   * 조용히 사라진다.
   */
  readonly origin?: { readonly kind?: unknown };
  /** 도는 턴이 도중에 집어간 말(`queued_command`)이 여기 실린다. 그 말에는 `message`가 없다. */
  readonly attachment?: { readonly type?: unknown; readonly prompt?: unknown; readonly commandMode?: unknown; readonly origin?: { readonly kind?: unknown } };
  readonly message?: {
    readonly role?: unknown;
    readonly content?: unknown;
  };
}

/** 경로 표시를 cwd 기준으로 상대화하기 위한 매퍼 옵션. */
export interface ChatEventMapOptions {
  readonly cwd?: string;
  /**
   * 경로를 접지 않고 원문 그대로 싣는다. 백그라운드 작업 표면(선반·시트·잡 상세)만 켠다.
   *
   * 그 표면의 유일한 목적이 "그 작업이 실제로 무엇을 건드렸나"에 답하는 것이고, `…/two/segments`로
   * 접힌 좌표로는 답이 되지 않기 때문이다 — 같은 파일명이 저장소 안에 여럿 있고, 접힌 꼬리는
   * 어느 쪽인지 말하지 않는다. 제품 소유자의 명시적 결정이며 Console AGENTS.md의 DTO 제약이
   * 같은 예외를 적어 둔다.
   *
   * 자격증명 마스킹은 이 플래그가 켜져도 그대로 지난다. 경로를 보여 주는 것과 도구 출력에 섞여
   * 들어온 토큰을 원문으로 흘리는 것은 다른 결정이고, 후자는 요청되지 않았다.
   */
  readonly fullPaths?: boolean;
  /**
   * tool_use id → 도구 이름. 결과 블록은 자기가 어떤 도구의 결말인지 모르므로, 무엇을 요약해도
   * 되는지 판단하려면 이 축이 필요하다. 세션이 소유하고 매퍼는 읽기만 한다.
   */
  readonly toolNames?: ReadonlyMap<string, string>;
  /**
   * tool_use id → 그 도구 입력이 실어 온 `description` 원문. 세션이 소유하고 매퍼는 읽기만 한다.
   *
   * 잡 제목에는 같은 문장의 사본이 둘 있고, 권위는 이쪽이다. 알림이 싣는 값은 자식이 자기
   * 태스크 레코드에서 다시 꺼낸 사본이고 그 레코드는 디스크를 왕복하는데, Windows 한국어
   * 환경에서 그 사본만 ANSI 코드페이지(CP949)를 지나 CJK가 깨진 채 도착하는 것이 보고됐다
   * (2026-08-27). 모델이 실제로 쓴 그 문장은 같은 스트림의 tool_use 입력으로 이미 한 번
   * 흘렀으므로, 사본을 받아 적는 대신 원본을 되찾는다.
   */
  readonly toolTitles?: ReadonlyMap<string, string>;
  /**
   * 재생이 만난 첨부 경로를 미리보기 id로 되돌린다. 경로 자체는 어떤 경우에도 이벤트에 오르지
   * 않는다 — 이 훅이 없거나 null을 돌려주면 바이트 없는 자리(`lapsed`)로 그려진다.
   */
  readonly resolveAttachmentId?: (filePath: string) => string | null;
}

/**
 * 트랜스크립트 한 줄을 이벤트 목록으로 옮긴다. 대화가 아닌 줄(mode/snapshot/attachment 등),
 * meta 줄, sidechain(서브에이전트) 줄은 빈 목록이다.
 */
export function chatEventsFromTranscriptLine(raw: string, options: ChatEventMapOptions = {}): readonly AgentChatStreamEvent[] {
  return chatReplayFromTranscriptLine(raw, options).events;
}

/**
 * 재생이 쓰는 형태 — 이벤트와 함께 그 줄의 시각을 돌려준다. 재생 턴에는 turn-end가 없어
 * 소요 시간을 말할 수 없는데, 트랜스크립트가 이미 그 값을 들고 있다: 디스패치 줄의 시각과
 * 그 턴 마지막 줄의 시각 차이다. 한 번의 파싱으로 둘 다 얻으려고 매핑과 같은 문을 쓴다.
 */
export function chatReplayFromTranscriptLine(
  raw: string,
  options: ChatEventMapOptions = {},
): { readonly at?: number; readonly events: readonly AgentChatStreamEvent[] } {
  let line: TranscriptLine;
  try {
    line = JSON.parse(raw) as TranscriptLine;
  } catch {
    return { events: [] };
  }
  const parsedAt = typeof line.timestamp === "string" ? Date.parse(line.timestamp) : Number.NaN;
  const events = eventsFromTranscriptLine(line, options);
  return Number.isFinite(parsedAt) ? { at: parsedAt, events } : { events };
}

/**
 * 이 문면이 **정비 줄로 그려질** 명령인가. 그 이름을, 아니면 `null`.
 *
 * 판정이 정책표 하나에 모여 있어야 하는 이유: 어느 명령이 턴을 열지 말아야 하는가는 그 명령이
 * 무엇인지의 성질이지 문면의 성질이 아니다. 문면만 보고 가르면 새 명령을 지원할 때 두 곳을
 * 고쳐야 하고, 한쪽만 고친 판본은 그 명령을 사고하는 턴으로 그린다.
 */
export function readChatCommandLaneName(text: string): string | null {
  // 두 번째 `/`가 나오면 명령이 아니다 — `/Users/…` 같은 경로가 명령으로 읽히지 않게 하는 규칙이며,
  // 컴포저 덱이 `/`를 깨울 때 쓰는 규칙(`readSlashToken`)과 같은 모양이다.
  const match = /^\/([A-Za-z0-9:_-]+)(\s|$)/.exec(text);
  if (!match) return null;
  const name = match[1]!;
  return isChatCommandLane(name) ? name : null;
}

/**
 * 플러그인이 보낸 말의 출처 표식 — 자식에게 가는 문면의 맨 앞에 호스트만 붙인다.
 *
 * 저널은 메모리에 있고 상한이 있어, 세션을 다시 열거나 Console을 재시작하면 원장은 트랜스크립트에서
 * 다시 선다. 그때 남는 것은 자식이 받은 문면뿐이라 `by`와 원장 문면(`display`)이 사라지고, 플러그인이
 * 보낸 지시가 사람이 친 말풍선으로 되살아난다. 별도 저장소를 두는 대신 그 문면 자체에 출처를 싣는다.
 *
 * `shown`은 본문 안에서 원장에 설 구간(UTF-16 오프셋)이다. 재생은 문장 모양을 짐작하지 않고 이
 * 구간만 잘라 세우므로, 라이브와 같은 문면이 선다. 구간이 없으면 원장 문면이 빈 줄이다.
 *
 * 위조는 두 겹으로 막는다. 호스트는 모든 대화 문면의 선두 표식을 무력화한 뒤에 자기 표식을 붙이고
 * (`neutralizeChatOriginTag`), 재생은 문면의 **정확히 0번 자리**에 있는 첫 표식만 읽는다. 그래서
 * 사람·다른 Objective이 보낸 표식은 앞에 보이지 않는 글자가 붙어 읽히지 않고, 플러그인이 본문에
 * 심은 표식은 호스트 표식 뒤에 서므로 읽히지 않는다.
 */
const CHAT_ORIGIN_TAG = /^<fleet-origin plugin="([A-Za-z0-9._-]{1,128})"(?: shown="(\d{1,6})-(\d{1,6})")?( format="markdown")?(?: human="([A-Za-z0-9_-]{1,1024})")?\/>\n/;
const CHAT_ORIGIN_PLUGIN_ID = /^[A-Za-z0-9._-]{1,128}$/;
// `\s`는 BOM(U+FEFF)을 포함하고 U+200B는 포함하지 않는다 — 무력화한 문면은 다시 걸리지 않는다.
const CHAT_ORIGIN_TAG_LEAD = /^\s*<fleet-origin\b/i;

/** 선두의 출처 표식을 읽히지 않게 만든다. 앞에 폭 없는 공백 하나를 세울 뿐 모델이 읽을 뜻은 그대로다. */
export function neutralizeChatOriginTag(text: string): string {
  return CHAT_ORIGIN_TAG_LEAD.test(text) ? `​${text}` : text;
}

/**
 * 자식에게 보낼 문면. 플러그인 출처이고 정비 명령이 아닐 때만 표식을 붙인다 — `/compact`에
 * 붙이면 명령이 아니라 말이 된다. 그 밖의 출처는 무력화만 거친다.
 */
export function tagChatOrigin(text: string, by: ChatOrigin | undefined, display: string, format?: "markdown"): string {
  const body = neutralizeChatOriginTag(text);
  if (by?.kind !== "plugin" || !CHAT_ORIGIN_PLUGIN_ID.test(by.pluginId) || body.startsWith("/")) return body;
  const start = display.length > 0 ? body.lastIndexOf(display) : -1;
  const shown = start >= 0 ? ` shown="${start}-${start + display.length}"` : "";
  const human = by.humanInput ? ` human="${Buffer.from(JSON.stringify(by.humanInput)).toString("base64url")}"` : "";
  return `<fleet-origin plugin="${by.pluginId}"${shown}${format === "markdown" ? ' format="markdown"' : ""}${human}/>\n${body}`;
}

/** 트랜스크립트의 압축 경계를 라이브 `compact_boundary`와 같은 결말로 옮긴다. 압축 전 크기가 없으면 경계라고 말할 근거가 없다. */
function compactEndFromTranscript(meta: unknown): readonly AgentChatStreamEvent[] {
  if (!meta || typeof meta !== "object") return [];
  const row = meta as { readonly preTokens?: unknown; readonly postTokens?: unknown; readonly durationMs?: unknown; readonly trigger?: unknown };
  if (typeof row.preTokens !== "number") return [];
  return [{
    kind: "command-end",
    ok: true,
    compact: {
      before: row.preTokens,
      ...(typeof row.postTokens === "number" ? { after: row.postTokens } : {}),
      ...(typeof row.durationMs === "number" ? { durationMs: row.durationMs } : {}),
      ...(row.trigger === "auto" || row.trigger === "manual" ? { trigger: row.trigger } : {}),
    },
  }];
}

function readHumanInputTag(encoded: string): ConsoleActionInput["humanInput"] {
  try {
    const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!value || typeof value.id !== "string" || !/^[0-9a-f-]{36}$/i.test(value.id)) return undefined;
    if (value.targetObjectiveId !== undefined && (typeof value.targetObjectiveId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.targetObjectiveId))) return undefined;
    // 행위·작성자는 표시만 바꾼다 — 모르는 값은 버리고 사람 입력 표식 자체는 지킨다(옛 표식과 같은 모양).
    const act = value.act === "start" || value.act === "plan" || value.act === "steer" ? value.act : undefined;
    return { id: value.id, ...(value.targetObjectiveId ? { targetObjectiveId: value.targetObjectiveId } : {}), ...(value.copy === true ? { copy: true } : {}), ...(act ? { act } : {}), ...(value.author === "commodore" ? { author: "commodore" as const } : {}) };
  } catch { return undefined; }
}

/** 재생 문면이 호스트 표식으로 시작하면 출처와 원장 문면을 되찾는다. */
function readChatOriginTag(text: string, options: ChatEventMapOptions): { readonly by: ChatOrigin; readonly text: string; readonly format?: "markdown"; readonly attachments?: readonly ChatAttachment[] } | null {
  const match = CHAT_ORIGIN_TAG.exec(text);
  if (!match) return null;
  const body = text.slice(match[0].length);
  const start = match[2] === undefined ? 0 : Number(match[2]);
  const end = match[3] === undefined ? 0 : Number(match[3]);
  const quoted = splitDisplayQuotes(start <= end ? body.slice(start, end).trim() : "");
  const attachments = [...transcriptAttachments(splitLaunchAttachmentInstructions(body).paths, options), ...quoted.attachments];
  return {
    by: { kind: "plugin", pluginId: match[1]!, ...(match[5] ? { humanInput: readHumanInputTag(match[5]) } : {}) },
    text: quoted.text,
    ...(match[4] ? { format: "markdown" as const } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

function transcriptAttachments(paths: readonly string[], options: ChatEventMapOptions): readonly ChatAttachment[] {
  return paths.map((filePath): ChatAttachment => {
    const id = options.resolveAttachmentId?.(filePath) ?? null;
    return id === null ? { lapsed: true } : { id };
  });
}

function eventsFromTranscriptLine(line: TranscriptLine, options: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  // auto-compact가 남긴 이어짐 요약은 런타임 메타다 — 사람이 친 지시처럼 재생하면
  // "전환이 세션을 summarize했다"로 읽힌다. isMeta가 없는 별도 플래그라 따로 거른다.
  if (line.isMeta === true || line.isSidechain === true || line.isCompactSummary === true) return [];
  const at = typeof line.timestamp === "string" ? Date.parse(line.timestamp) : Number.NaN;
  const atField = Number.isFinite(at) ? { at } : {};
  if (line.type === "user") {
    // 도구 응답을 실은 user 줄은 사람이 친 지시가 아니다 — 재생에서도 스텝의 결말로 옮긴다.
    const results = toolResultsFrom(line.message?.content, options);
    if (results.length > 0) return results;
    const text = readUserText(line.message?.content);
    if (text === null) return [];
    // 목표 전달은 사람이 친 말이 아니다. 재생하면 받은 메시지 줄로 서고, 머리의 모델 문면은 말풍선이 되지 않는다.
    const relay = objectiveRelayReceipt(text);
    // 새 턴을 여는 전달이다. received 만 내면 재생기가 턴을 세지 못하고 앞 턴의 소요 시간에 붙는다. 말풍선(dispatch)은 세우지 않는다.
    if (relay) return [{ kind: "turn-start", ...atField }, { kind: "received", id: relay.id, from: relay.from, text: relay.body, inTurn: true, ...atField }];
    // 호스트가 붙인 출처 표식은 운반체 판정보다 먼저 읽는다 — SDK로 보낸 줄에 CLI가 어떤 출처를
    // 달든, 이 줄은 플러그인이 보낸 지시이고 라이브에서 그렇게 섰다.
    const tagged = isInjectedOrigin(line.origin) ? null : readChatOriginTag(text, options);
    if (tagged) return [{ kind: "dispatch", ...tagged, ...atField }];
    // 사람이 친 것이 아닌 운반체는 지휘 로그에 사용자 발화로 서지 않는다. 다만 본문만 걷고 턴
    // 경계까지 지우면 뒤따르는 응답이 앞 턴에 얹혀 앞 턴의 Answer를 갈아치우므로, 말풍선 없는
    // 여는 이벤트만 남긴다. 그 이벤트가 실제로 턴이 될지는 재생 루프가 정한다(지연 발행).
    if (isInjectedCarrier(line, text)) return [{ kind: "turn-start", ...atField }];
    // 이 줄이 첨부와 함께 보낸 턴이면, 서버가 합성한 경로 지시가 그대로 적혀 있다. 재생에서도
    // 문면과 첨부를 갈라 세운다 — 그러지 않으면 새로고침 한 번이 걷어낸 경로를 도로 불러온다.
    // 인용 줄도 같은 자리에서 갈라 칩으로 세운다.
    const attached = splitLaunchAttachmentInstructions(text);
    const quoted = splitDisplayQuotes(attached.text);
    const attachments = [...transcriptAttachments(attached.paths, options), ...quoted.attachments];
    if (attachments.length === 0) return [{ kind: "dispatch", text, ...atField }];
    return [{ kind: "dispatch", text: quoted.text, attachments, ...atField }];
  }
  if (line.type === "assistant") {
    // 미로그인 합성 오류 메시지("Not logged in · Please run /login")는 말풍선 대신 C2 원인 카드 오류 코드로 재생해
    // 콘솔 재기동 뒤에도 원인 카드와 「다시 보내기」가 유지되게 한다(후속 턴이 있으면 dispatch·성공 turn-end가 지운다).
    if (line.error === "authentication_failed") return [{ kind: "error", code: "chat_cli_signed_out" }];
    return eventsFromAssistantContent(line.message?.content, options);
  }
  // 압축 경계. 세션을 다시 열어도 "어디서부터 요약된 기억인가"는 라이브에서 본 것과 같은 사실이다.
  // 턴 안에 둘지 독립 줄로 세울지는 이 줄만 보고는 알 수 없어 재생 루프가 정한다(`inTurn`을 싣지 않는다).
  if (line.type === "system" && line.subtype === "compact_boundary") {
    return compactEndFromTranscript(line.compactMetadata);
  }
  // 도는 턴이 도중에 집어간 말. 표식 없는 것은 전처럼 재생하지 않는다 — 사람의 말과 다른 세션의
  // 전언이 같은 모양으로 오고, 이 자리에서 둘을 가를 근거가 없다. 목표 전달 첫 줄만은 예외다.
  if (line.type === "attachment" && line.attachment?.type === "queued_command" && line.attachment.commandMode === "prompt") {
    const text = readUserText(line.attachment.prompt);
    const relay = text === null ? null : objectiveRelayReceipt(text);
    if (relay) return [{ kind: "received", id: relay.id, from: relay.from, text: relay.body, inTurn: true, ...atField }];
    if (isInjectedOrigin(line.attachment.origin)) return [];
    const tagged = text === null ? null : readChatOriginTag(text, options);
    if (tagged) return [{ kind: "turn-inject", ...tagged, ...atField }];
  }
  return [];
}

/**
 * SDK가 흘려보내는 메시지 하나를 이벤트 목록으로 옮긴다. 사용자 프롬프트는 send 시점에
 * 이미 dispatch로 저널에 올랐으므로 여기서는 assistant·user(도구 응답)·result만 본다.
 */
export function chatEventsFromSdkMessage(message: {
  readonly type: string;
  readonly [key: string]: unknown;
}, options: ChatEventMapOptions = {}): readonly AgentChatStreamEvent[] {
  // 중첩 서브에이전트 프레임. SDK는 기본값에서도 서브에이전트의 tool_use/tool_result를
  // parent_tool_use_id와 함께 부모 스트림에 흘린다(forwardSubagentText는 텍스트·thinking까지
  // 연다). 재생 경로가 isSidechain을 버리듯이, 라이브도 그 프레임을 메인 원장에 세우지 않는다 —
  // 세우면 서브에이전트가 읽은 파일·쓴 글이 호스트 Answer·원장에 한 번 더 선다. 잡 원장
  // (task_started 등)은 system 축이라 이 문에 닿지 않는다.
  if (typeof message.parent_tool_use_id === "string" && message.parent_tool_use_id.length > 0) {
    return [];
  }
  if (message.type === "stream_event") {
    // stream_event에서는 text_delta와 tool_use 블록의
    // 시작만 취한다 — thinking_delta는 공개 출력 금지 불변식에 따라 버리고, input_json_delta는
    // 부분 인자라 좌표로 쓸 수 없다(완성 tool 이벤트가 그 자리를 채운다).
    const inner = (message as { readonly event?: unknown }).event;
    if (!inner || typeof inner !== "object") return [];
    const innerType = (inner as { readonly type?: unknown }).type;
    if (innerType === "message_start") {
      return [{ kind: "request-start" }];
    }
    if (innerType === "content_block_start") {
      const block = (inner as { readonly content_block?: unknown }).content_block;
      if (!block || typeof block !== "object") return [];
      const start = block as { readonly type?: unknown; readonly id?: unknown; readonly name?: unknown };
      if (start.type !== "tool_use") return [];
      if (typeof start.id !== "string" || start.id.length === 0) return [];
      if (typeof start.name !== "string" || start.name.length === 0) return [];
      return [{ kind: "tool-start", id: start.id, name: start.name }];
    }
    if (innerType !== "content_block_delta") return [];
    const delta = (inner as { readonly delta?: unknown }).delta;
    if (!delta || typeof delta !== "object") return [];
    const text = (delta as { readonly type?: unknown; readonly text?: unknown });
    if (text.type === "text_delta" && typeof text.text === "string" && text.text.length > 0) {
      return [{ kind: "text-delta", text: capText(text.text) }];
    }
    return [];
  }
  // 백그라운드 작업 축. 이 다섯 subtype은 오늘도 도착하고 있었고(2026-08-16 실측), 여기서
  // 집어내지 않으면 아래 `return []`로 조용히 사라진다 — 턴 시계가 유일한 시계가 되는 지점이다.
  if (message.type === "system") {
    switch (message.subtype) {
      case "api_retry":
        return [{ kind: "request-start" }];
      case "task_started":
        return jobStartedEvent(message, options);
      case "task_progress":
        return jobProgressEvent(message, options);
      case "task_updated":
        return jobUpdatedEvent(message);
      case "task_notification":
        return jobEndEvent(message, options);
      case "background_tasks_changed":
        return jobsChangedEvent(message);
      // 로컬 슬래시 명령(`/usage` 등)이 자식 안에서 만들어 낸 출력. 벤더가 "전사록에
      // assistant 문면으로 보이는 것"이라 규정하므로 같은 `text` 이벤트로 싣는다.
      //
      // 버리면 안 되는 이유는 덱이다: 컴포저가 목록에서 권한 항목을 세워 놓고 그 결과가
      // 아무 데도 나타나지 않으면, 사용자가 보는 것은 "고를 수는 있는데 아무 일도 안 하는
      // 명령"이다 — 그것은 덱이 없는 것보다 나쁘다.
      // 압축 진행. `status`는 `compacting` → `null`로 오가고, 실패는 `compact_result`가 말한다.
      case "status": {
        const status = (message as { readonly status?: unknown }).status;
        if (status === "compacting") return [{ kind: "command-progress", phase: "compacting" }];
        const failed = (message as { readonly compact_result?: unknown }).compact_result === "failed";
        if (!failed) return [];
        const error = (message as { readonly compact_error?: unknown }).compact_error;
        return [{
          kind: "command-end",
          ok: false,
          ...(typeof error === "string" && error.trim().length > 0 ? { summary: capText(error) } : {}),
        }];
      }
      // 압축이 실제로 그은 경계. 되찾은 문맥의 유일한 권위다 — 우리가 앞뒤 총량을 따로 재면
      // 자식이 센 것과 다른 수를 말하게 된다.
      case "compact_boundary": {
        const meta = (message as { readonly compact_metadata?: unknown }).compact_metadata;
        if (!meta || typeof meta !== "object") return [];
        const row = meta as { readonly pre_tokens?: unknown; readonly post_tokens?: unknown; readonly duration_ms?: unknown; readonly trigger?: unknown };
        if (typeof row.pre_tokens !== "number") return [];
        return [{
          kind: "command-end",
          ok: true,
          compact: {
            before: row.pre_tokens,
            ...(typeof row.post_tokens === "number" ? { after: row.post_tokens } : {}),
            ...(typeof row.duration_ms === "number" ? { durationMs: row.duration_ms } : {}),
            ...(row.trigger === "auto" || row.trigger === "manual" ? { trigger: row.trigger } : {}),
          },
        }];
      }
      case "local_command_output": {
        const content = (message as { readonly content?: unknown }).content;
        return typeof content === "string" && content.trim().length > 0
          ? [{ kind: "text", text: capText(content) }]
          : [];
      }
      default:
        return [];
    }
  }
  // 자식이 문맥을 비웠다. 벤더는 이것을 system subtype이 아니라 **자기 타입**으로 낸다
  // (SDK 0.3.212 `SDKConversationResetMessage`) — 위 switch 밑에 두면 닿지 않는다.
  if (message.type === "conversation_reset") {
    return [{ kind: "reset", at: Date.now() }];
  }
  if (message.type === "assistant") {
    // 미로그인 합성 오류 메시지("Not logged in · Please run /login")는 C2 원인 카드가 대신 설명하므로 지휘관 말풍선으로 내보내지 않는다.
    if ((message as { readonly error?: unknown }).error === "authentication_failed") return [];
    const body = (message as { readonly message?: { readonly content?: unknown } }).message;
    return eventsFromAssistantContent(body?.content, options);
  }
  if (message.type === "user") {
    const body = (message as { readonly message?: { readonly content?: unknown } }).message;
    return toolResultsFrom(body?.content, options);
  }
  if (message.type === "result") {
    const durationMs = (message as { readonly duration_ms?: unknown }).duration_ms;
    const ok = (message as { readonly is_error?: unknown }).is_error !== true;
    const result = (message as { readonly result?: unknown }).result;
    const raw = message as { readonly error?: unknown; readonly subtype?: unknown; readonly errors?: unknown; readonly error_details?: unknown; readonly last_assistant_message?: unknown; readonly api_error?: unknown };
    const details = typeof raw.error_details === "string" ? raw.error_details
      : Array.isArray(raw.errors) ? raw.errors.filter((value): value is string => typeof value === "string").join("\n") : undefined;
    const failure = ok ? undefined : {
      error: typeof raw.error === "string" ? raw.error : typeof raw.subtype === "string" ? raw.subtype : "unknown",
      ...(details !== undefined ? { error_details: details } : {}),
      ...(typeof raw.last_assistant_message === "string" ? { last_assistant_message: raw.last_assistant_message }
        : typeof result === "string" ? { last_assistant_message: result } : {}),
      ...(typeof raw.api_error === "string" && raw.api_error.length > 0 ? { api_error: raw.api_error } : {}),
    };
    return [{
      kind: "turn-end",
      ok,
      ...(failure ? { failure } : {}),
      ...(typeof durationMs === "number" && Number.isFinite(durationMs) ? { durationMs } : {}),
      ...(ok && typeof result === "string" && result.trim().length > 0 ? { answer: capText(result) } : {}),
    }];
  }
  return [];
}

/**
 * Canonical 런타임 사건 하나를 이벤트 목록으로 옮긴다 — 라이브 대화의 유일한 문이다. 어느 런타임이 돌리든 같은 규칙을 지난다.
 *
 * 서브에이전트 프레임(`parentToolCallId`)은 메인 원장에 세우지 않는다(재생이 isSidechain을 버리는 것과 같다). 텍스트 청크는
 * 표시용 `text-delta`이고, 블록 전체(`complete`)가 원장의 `text`다 — 블록을 내지 않는 런타임의 청크는 호출자가 모아 낸다.
 * 도구는 입력이 오기 전의 시작(`tool-start`)과 입력이 완성된 스텝(`tool`)을 가른다.
 */
export function chatEventsFromRuntimeEvent(event: RuntimeEvent, options: ChatEventMapOptions = {}): readonly AgentChatStreamEvent[] {
  switch (event.kind) {
    case "model-request":
      return [{ kind: "request-start" }];
    case "text":
      if (event.parentToolCallId || event.text.length === 0) return [];
      return [{ kind: event.complete ? "text" : "text-delta", text: capText(event.text) }];
    case "tool-start": {
      if (event.call.parentToolCallId) return [];
      const name = runtimeToolDisplayName(event.call.tool);
      return event.input === undefined ? [{ kind: "tool-start", id: event.call.id, name }] : [toolCallEvent(event.call.id, name, event.input, options)];
    }
    case "tool-update": {
      if (event.parentToolCallId || event.input === undefined) return [];
      const name = options.toolNames?.get(event.callId);
      return name === undefined ? [] : [toolCallEvent(event.callId, name, event.input, options)];
    }
    case "tool-end":
      if (event.parentToolCallId) return [];
      return [toolResultEvent(event.callId, event.status !== "success", event.output, options)];
    case "turn-ended": {
      const result = event.result;
      const durationMs = result.durationMs !== undefined && Number.isFinite(result.durationMs) ? { durationMs: result.durationMs } : {};
      if (result.status === "success") {
        return [{ kind: "turn-end", ok: true, ...durationMs,
          ...(result.answer !== undefined && result.answer.trim().length > 0 ? { answer: capText(result.answer) } : {}) }];
      }
      const failure = result.status === "cancelled" ? { error: "cancelled" } : {
        error: result.failure.reason ?? result.failure.code,
        ...(result.failure.details === undefined ? {} : { error_details: result.failure.details }),
        ...(result.failure.lastMessage === undefined ? {} : { last_assistant_message: result.failure.lastMessage }),
        ...(result.failure.apiError === undefined ? {} : { api_error: result.failure.apiError }),
      };
      return [{ kind: "turn-end", ok: false, failure, ...durationMs }];
    }
    case "compaction":
      if (event.phase === "started") return [{ kind: "command-progress", phase: "compacting" }];
      if (event.phase === "failed") {
        return [{ kind: "command-end", ok: false, ...(event.error !== undefined && event.error.trim().length > 0 ? { summary: capText(event.error) } : {}) }];
      }
      if (event.beforeTokens === undefined) return [];
      return [{ kind: "command-end", ok: true, compact: {
        before: event.beforeTokens,
        ...(event.afterTokens === undefined ? {} : { after: event.afterTokens }),
        ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
        ...(event.trigger === undefined ? {} : { trigger: event.trigger }),
      } }];
    case "context-cleared":
      return [{ kind: "reset", at: Date.now() }];
    case "task":
      return jobEventsFromRuntimeTask(event, options);
    case "tasks":
      return [{ kind: "jobs", ids: event.tasks.map((task) => task.taskId) }];
    default:
      return [];
  }
}

/** 재생 도구는 표시만 한다. 라이브 호출 추적은 거치지 않고, 같은 입력·결과 마스킹을 쓴다. */
export function chatEventsFromHistoryTool(event: Extract<RuntimeHistoryEntry, { kind: "history-tool" }>, options: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  if (event.call.parentToolCallId) return [];
  const { id, tool } = event.call;
  const name = runtimeToolDisplayName(tool);
  const start: AgentChatStreamEvent = event.input === undefined
    ? { kind: "tool-start", id, name }
    : toolCallEvent(id, name, event.input, options);
  return event.result ? [start, toolResultEvent(id, event.result.status !== "success", event.result.output, options, name)] : [start];
}

/** Fleet가 도구를 부르는 이름 — MCP 도구는 `mcp__<서버>__<도구>`다. 원장·세션 간 메시지 규칙이 이 이름 위에 있다. */
export function runtimeToolDisplayName(tool: RuntimeTool): string {
  return tool.source === "mcp" ? `mcp__${tool.server}__${tool.name}` : tool.name;
}

/** 단계 트리를 접는 규칙(`foldWorkflowProgress`)이 읽는 행 모양으로 옮긴다. */
function workflowRows(steps: readonly RuntimeTaskStep[] | undefined): unknown {
  return steps?.map((step) => step.type === "phase" ? { type: "workflow_phase", title: step.title } : {
    type: "workflow_agent", phaseTitle: step.phase, label: step.label, state: step.state, tokens: step.tokens,
    toolCalls: step.toolCalls, durationMs: step.durationMs, resultPreview: step.result, index: step.index, agentId: step.agentId,
  });
}

/** 런타임 작업 사건의 워크플로 칸 — 단계 트리와 같은 순서의 CLI index 키와 자식 세션 좌표. */
export function chatWorkflowAgentSlotsOf(steps: readonly RuntimeTaskStep[] | undefined, options: ChatEventMapOptions = {}): readonly ChatWorkflowAgentSlot[] {
  return chatWorkflowAgentSlots(workflowRows(steps), options);
}

function jobEventsFromRuntimeTask(event: Extract<RuntimeEvent, { kind: "task" }>, caller: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  const id = event.taskId;
  if (id.length === 0) return [];
  const options = jobSurfaceOptions(caller);
  const usage = {
    ...(event.usage?.tokens === undefined ? {} : { tokens: event.usage.tokens }),
    ...(event.usage?.toolCalls === undefined ? {} : { tools: event.usage.toolCalls }),
    ...(event.usage?.durationMs === undefined ? {} : { durationMs: event.usage.durationMs }),
  };
  if (event.phase === "started") {
    const who = event.agent ?? event.workflow;
    const toolUseId = event.parentToolCallId;
    const description = (toolUseId === undefined ? undefined : options.toolTitles?.get(toolUseId)) ?? event.description;
    return [{
      kind: "job",
      id,
      jobKind: event.taskKind ?? "other",
      title: description === undefined ? id : safeJobText(description, options, MAX_JOB_TITLE_CHARS),
      ...(toolUseId !== undefined ? { toolUseId } : {}),
      ...(who !== undefined ? { who: safeJobText(who, options, MAX_JOB_TITLE_CHARS) } : {}),
      at: Date.now(),
    }];
  }
  if (event.phase === "updated") {
    const stages = foldWorkflowProgress(workflowRows(event.steps), options).stages;
    return [{
      kind: "job-progress",
      id,
      ...(event.description !== undefined ? { note: safeJobText(event.description, options, MAX_JOB_TITLE_CHARS) } : {}),
      ...usage,
      ...(event.lastTool !== undefined ? { lastTool: safeJobText(event.lastTool, options, MAX_JOB_AGENT_LABEL_CHARS) } : {}),
      ...(stages.length > 0 ? { stages } : {}),
    }];
  }
  // 아는 세 결말만 옮긴다. 모르는 결말이면 결말을 주장하지 않는다.
  const status: AgentChatJobStatus | undefined = event.outcome === "success" ? "completed" : event.outcome === "failed" ? "failed" : event.outcome === "cancelled" ? "stopped" : undefined;
  return [{
    kind: "job-end",
    id,
    ...(status !== undefined ? { status } : {}),
    ...(event.summary !== undefined ? { summary: safeJobBody(event.summary, options, MAX_JOB_SUMMARY_CHARS) } : {}),
    ...usage,
  }];
}

// ── 백그라운드 잡 매핑 ────────────────────────────────────────────────────────

const MAX_JOB_TITLE_CHARS = 120;
/**
 * 서브에이전트의 보고는 칩이 아니라 본문이다 — 마크다운 구조를 지닌 채 상세 화면에 펼쳐지므로
 * 한 줄짜리 상한으로는 문단이 잘린다. 저널 한 항목이 지는 무게로는 넉넉하되 무한하지는 않게 둔다.
 */
const MAX_JOB_SUMMARY_CHARS = 8_000;
const MAX_JOB_AGENT_LABEL_CHARS = 80;
const MAX_JOB_STAGES = 24;
const MAX_JOB_AGENTS_PER_STAGE = 64;
/** 발자국은 "일했는가"에 답하는 목록이지 읽을거리가 아니다 — 넘치면 앞을 잘라 최근을 남긴다. */
const MAX_JOB_TRAIL_STEPS = 200;
/** 셸 출력은 실측 438KB까지 자란다. 꼬리만 싣고, 전체가 필요하면 터미널이 제 집이다. */
const MAX_JOB_TAIL_LINES = 200;
const MAX_JOB_TAIL_CHARS = 24_000;

/** 잡 하나의 스텝 한 줄. 원장의 스텝과 같은 어휘를 쓴다 — 같은 것을 두 번 발명하지 않는다. */
export interface AgentChatJobStep {
  readonly name: string;
  readonly detail?: string;
  readonly failed?: boolean;
  readonly outcome?: string;
}

/**
 * 잡을 열었을 때 한 번 읽어 오는 상세.
 *
 * 저널에 싣지 않는 이유는 크기다. 전사록과 명령 출력은 잡 하나당 수백 KB까지 자라고, 저널에
 * 들어가면 재접속마다 전량이 다시 흐른다. 사용자가 그 잡을 연 그때만 잘라서 읽는다.
 */
export type AgentChatJobDetail =
  | {
      readonly kind: "agent";
      readonly steps: readonly AgentChatJobStep[];
      readonly truncated: boolean;
      /** 이 에이전트가 누구였는가. 없으면 자식이 메타를 남기지 않은 것이다. */
      readonly identity?: AgentChatJobIdentity;
    }
  | { readonly kind: "shell"; readonly tail: string; readonly truncated: boolean };

/**
 * 서브에이전트의 신원 — 전사록 옆의 `*.meta.json`이 실어 온다.
 *
 * 스트림이 싣는 `who`(subagent_type)와 겹치는 것은 종류뿐이고, 모델과 중첩 깊이는 그쪽에 없다.
 * "누가 이 일을 했나"에 답하는 표면이 잡 상세 하나뿐이므로 여기서 함께 읽는다.
 */
export interface AgentChatJobIdentity {
  readonly agentType?: string;
  readonly model?: string;
  readonly depth?: number;
}

/** 메타 파일 한 장을 신원으로 읽는다. 모양이 어긋난 필드는 통째로 빠진다 — 추측하지 않는다. */
export function chatSubagentIdentity(raw: string, options: ChatEventMapOptions = {}): AgentChatJobIdentity | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const surface = jobSurfaceOptions(options);
  const agentType = readString(record.agentType);
  const model = readString(record.model);
  const depth = readCount(record.spawnDepth);
  const identity: AgentChatJobIdentity = {
    ...(agentType !== undefined ? { agentType: safeJobText(agentType, surface, MAX_JOB_AGENT_LABEL_CHARS) } : {}),
    ...(model !== undefined ? { model: safeJobText(model, surface, MAX_JOB_AGENT_LABEL_CHARS) } : {}),
    ...(depth !== undefined ? { depth } : {}),
  };
  return Object.keys(identity).length > 0 ? identity : null;
}

/**
 * 컴포저 덱이 세우는 항목 하나.
 *
 * `kind`는 SDK가 준 필드가 아니라 **우리가 붙인 분류**다. 벤더는 내장 명령과 스킬을 같은
 * `SlashCommand` 레코드로 주고 카테고리를 말하지 않으므로, init이 실어 온 스킬 이름 집합으로
 * 여기서 가른다. init을 못 받았으면 전부 `command`로 선다.
 */
export interface AgentChatCatalogEntry {
  readonly name: string;
  readonly description: string;
  /** 인자를 받는다는 표시. 빈 문자열이면 인자 없이 바로 실행되는 항목이다. */
  readonly argumentHint: string;
  /**
   * `@` 에이전트가 고정으로 쓰는 모델. 벤더 값(별칭이든 전체 id든) 그대로이며, 세션 모델을
   * 따르면 `null`이다. 명령·스킬 항목에는 싣지 않는다.
   */
  readonly model?: string | null;
  /**
   * 이 항목이 **자식이 아니라 Console로** 가는 좌표. 없으면 평범한 통과 항목이다.
   *
   * 서버가 문구가 아니라 좌표를 싣는 이유는 `chat-command-policy.ts`에 적혀 있다.
   */
  readonly console?: ChatCommandConsoleTarget;
}

/**
 * 컴포저의 `/`와 `@`가 세우는 목록.
 *
 * 두 글자를 한 응답에 담는 이유는 출처가 하나이기 때문이다 — 같은 자식에게 한 번 물어 둘을
 * 함께 얻는다. 나누어 두 번 물으면 턴이 시작된 사이에 두 번째가 `null`로 떨어져, 화면이
 * 반쪽짜리 덱을 그리게 된다.
 */
export interface AgentChatCatalog {
  /** `/` 1단 — 자식의 내장 명령. */
  readonly commands: readonly AgentChatCatalogEntry[];
  /** `/` 2단 — 이 Theater가 실어 준 스킬. */
  readonly skills: readonly AgentChatCatalogEntry[];
  /** `@` — Task 도구로 부르는 서브에이전트. 슬래시 문법이 아니라 별도 글자를 쓴다. */
  readonly agents: readonly AgentChatCatalogEntry[];
  /**
   * 정책표가 모르는 내장 명령의 이름들. 자식이 새로 얻은 기능이 여기 실린다.
   *
   * 숨기지 않고 세는 이유는 fail-open이기 때문이다 — 모르는 것을 조용히 지우면 자식의 새 기능이
   * 아무 신호 없이 사라지고, 그 침묵은 잘못 통과시키는 것보다 알아채기 어렵다. 이 목록이 비어
   * 있지 않다는 사실 자체가 정책표를 갱신하라는 신호다.
   */
  readonly unclassified: readonly string[];
}

/**
 * 서브에이전트 전사록에서 도구 발자국을 뽑는다.
 *
 * 전문이 아니라 발자국인 이유는, 사용자가 카드 앞에서 묻는 것이 "무엇을 읽었나"가 아니라
 * **"정말 일했나"**이기 때문이다. 도구 이름과 좌표 한 줄이면 3초 안에 답이 나오고, 원문이
 * 브라우저로 흐르지 않으니 정화기가 지켜야 할 문도 좁다.
 *
 * 재생 경로(`chatReplayFromTranscriptLine`)를 그대로 쓸 수 없다: 그쪽은 `isSidechain`을 버리는데
 * 서브에이전트 전사록은 **전부** 사이드체인이다. 그것이 이 함수가 따로 있는 유일한 이유다.
 */
export function chatSubagentTrailFromTranscript(
  raw: string,
  options: ChatEventMapOptions = {},
): { readonly steps: readonly AgentChatJobStep[]; readonly truncated: boolean } {
  const toolNames = new Map<string, string>();
  const steps: AgentChatJobStep[] = [];
  const indexById = new Map<string, number>();
  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    let parsed: TranscriptLine;
    try {
      parsed = JSON.parse(line) as TranscriptLine;
    } catch {
      continue;
    }
    if (parsed.type === "assistant") {
      for (const event of eventsFromAssistantContent(parsed.message?.content, { ...options, toolNames })) {
        if (event.kind !== "tool") continue;
        if (event.id !== undefined) {
          toolNames.set(event.id, event.name);
          indexById.set(event.id, steps.length);
        }
        steps.push({
          name: event.name,
          ...(event.detail !== undefined && event.detail.length > 0 ? { detail: event.detail } : {}),
        });
      }
      continue;
    }
    if (parsed.type !== "user") continue;
    for (const event of toolResultsFrom(parsed.message?.content, { ...options, toolNames })) {
      if (event.kind !== "tool-result" || event.id === undefined) continue;
      const at = indexById.get(event.id);
      // 짝 없는 결말은 버린다 — 좌표 없는 결말은 어느 줄의 결말인지 말할 수 없다.
      if (at === undefined) continue;
      const step = steps[at];
      if (step === undefined) continue;
      steps[at] = {
        ...step,
        ...(event.ok ? {} : { failed: true }),
        ...(event.summary.length > 0 ? { outcome: event.summary } : {}),
      };
    }
  }
  // 넘치면 **앞을** 자른다. 뒤를 자르면 그 에이전트가 마지막에 무엇을 했는지가 사라지는데,
  // 발자국을 여는 사람이 보려는 것은 대개 결말 쪽이다.
  const truncated = steps.length > MAX_JOB_TRAIL_STEPS;
  return { steps: truncated ? steps.slice(-MAX_JOB_TRAIL_STEPS) : steps, truncated };
}

/**
 * 셸이 남긴 출력의 꼬리.
 *
 * 원시 명령 출력이므로 잡 본문과 같은 문(경로 정규화·축약·자격증명 마스킹)을 지나되, 줄 구조는
 * 지킨다 — 로그는 줄이 곧 의미라 여기서 접으면 읽을 수 없는 한 문단이 된다.
 *
 * 글자 상한도 **끝에서** 자른다. 앞에서 자르면 마지막 200줄 중 가장 오래된 부분만 남는데,
 * 그것은 꼬리가 아니라 머리다 — 화면이 "마지막 부분만 표시합니다"라고 말하는 동안 정반대를
 * 보이게 된다(긴 JSON 한 줄을 찍는 명령에서 바로 걸린다).
 */
export function chatShellTailFromOutput(raw: string, options: ChatEventMapOptions = {}): { readonly tail: string; readonly truncated: boolean } {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  // 파일 끝의 개행 하나가 만든 빈 줄은 출력이 아니다.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const cutLines = lines.length > MAX_JOB_TAIL_LINES;
  const joined = (cutLines ? lines.slice(-MAX_JOB_TAIL_LINES) : lines).join("\n");
  const cutChars = joined.length > MAX_JOB_TAIL_CHARS;
  // 정화는 길이를 늘리지 않는다(경로 축약·마스킹 모두 줄인다) — 그래서 먼저 끝에서 자르면
  // safeJobBody의 앞자르기 상한에 다시 걸리지 않는다.
  const text = safeJobBody(cutChars ? joined.slice(-MAX_JOB_TAIL_CHARS) : joined, options, MAX_JOB_TAIL_CHARS);
  return { tail: text, truncated: cutLines || cutChars };
}

/**
 * SDK `task_type`을 제품 어휘로 접는다. 모르는 값은 `other`로 남긴다 — 새 종류가 생겼을 때
 * 목록에서 조용히 빠지는 것보다, 이름 없는 잡으로 서서 눈에 띄는 쪽이 낫다.
 *
 * 세션이 REPLACE 목록에서 직접 종류를 읽을 때도 같은 표를 쓴다 — 스트림 이벤트와 활동축이
 * 서로 다른 어휘로 셸을 가르면, 화면에 셸로 선 잡이 축에서는 에이전트 작업으로 세어진다.
 */
export function readJobKind(value: unknown): AgentChatJobKind {
  if (value === "local_agent") return "agent";
  if (value === "local_bash") return "shell";
  if (value === "local_workflow") return "workflow";
  return "other";
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function capTo(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * 잡 표면의 한 줄 텍스트는 도구 결과와 같은 문을 지난다 — 자격증명 마스킹, 그리고 `fullPaths`가
 * 꺼져 있을 때의 경로 정규화·축약.
 */
function safeJobText(raw: string, options: ChatEventMapOptions, max: number): string {
  const flat = raw.replace(/\s+/g, " ").trim();
  return capTo(maskSecrets(foldPathsUnlessFull(flat, options)), max);
}

/**
 * 경로 문을 한 자리에 모은다. `fullPaths`면 원문 그대로 지나가고, 아니면 기존 두 벌(cwd·홈
 * 정규화 → 남은 절대 경로 축약)을 그대로 지난다.
 */
function foldPathsUnlessFull(value: string, options: ChatEventMapOptions): string {
  if (options.fullPaths === true) return value;
  return abbreviateAbsolutePaths(normalizePathTokens(value, options.cwd));
}

/**
 * 본문으로 펼쳐지는 잡 텍스트. 같은 문을 지나되 줄 구조는 지킨다 — 여기서 공백을 한 칸으로
 * 접으면 마크다운 보고가 통째로 한 문단이 되어, 제목·목록·코드 블록이 전부 원문 기호로 남는다.
 */
/**
 * 전사용 정화 — 경로 정규화·축약·비밀 마스킹만 하고 꼬리를 자르지 않는다. 상한을 넘는 본문만
 * 앞부분을 남기고 `truncated` 로 알린다(잡 꼬리 helper 는 마지막 줄들을 남기므로 대화 본문에는 맞지 않는다).
 */
export function maskChatText(raw: string, options: ChatEventMapOptions = {}, max = 64_000): { readonly text: string; readonly truncated: boolean } {
  const masked = safeJobBody(raw, options, Number.MAX_SAFE_INTEGER);
  return masked.length > max ? { text: masked.slice(0, max), truncated: true } : { text: masked, truncated: false };
}

function safeJobBody(raw: string, options: ChatEventMapOptions, max: number): string {
  // 줄 끝 공백과 줄바꿈 표기만 고른다. 줄 안의 공백은 건드리지 않는다 — 여기서 접으면 중첩
  // 목록의 들여쓰기, 들여쓴 코드 블록, 펜스 안의 Python·YAML이 전부 무너진 채 렌더러에 닿는다.
  const lines = raw.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trimEnd());
  const joined = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return capTo(maskSecrets(foldPathsUnlessFull(joined, options)), max);
}

/**
 * 잡 표면으로 나가는 값들의 옵션. 경로를 접지 않는 결정은 이 표면 하나에만 걸리므로, 잡 매퍼가
 * 스스로 켠다 — 스트림 매퍼 한 번의 호출 안에서 원장 줄과 잡 줄이 함께 만들어지기 때문에,
 * 호출자가 켜면 원장의 도구 줄까지 함께 펴진다.
 */
function jobSurfaceOptions(options: ChatEventMapOptions): ChatEventMapOptions {
  return { ...options, fullPaths: true };
}

function jobStartedEvent(message: Readonly<Record<string, unknown>>, caller: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  const id = readString(message.task_id);
  if (id === undefined) return [];
  const options = jobSurfaceOptions(caller);
  // 서브에이전트는 유형이, 워크플로는 이름이 "누구의 작업인가"를 말한다. 셸에는 둘 다 없다.
  // 워크플로 이름은 모델이 쓴 스크립트의 meta.name이므로 자유 텍스트와 같은 문을 지나야 한다.
  const who = readString(message.subagent_type) ?? readString(message.workflow_name);
  // 제목은 도구 입력의 description — 모델이 쓴 자유 텍스트다. 절대 경로나 자격증명 모양이
  // 들어올 수 있고, 이 값은 저널에 실려 스트립·카드·상세 세 곳에 그대로 그려진다. 다른 잡
  // 텍스트와 같은 문(경로 정규화·축약·마스킹)을 지나지 않으면 이 표면이 유출 경로가 된다.
  //
  // 원본을 먼저 보는 이유는 사본만 깨져 도착하는 경로가 있기 때문이다(`toolTitles`). 원본이
  // 없으면 — 도구 호출 없이 선 잡이거나 원장 상한이 그 호출을 이미 밀어냈으면 — 알림이 아는
  // 유일한 값으로 되돌아간다. 아는 것이 사본뿐일 때 제목을 비우는 쪽이 더 나쁘다.
  const toolUseId = readString(message.tool_use_id);
  const description = (toolUseId === undefined ? undefined : options.toolTitles?.get(toolUseId))
    ?? readString(message.description);
  return [{
    kind: "job",
    id,
    jobKind: readJobKind(message.task_type),
    title: description === undefined ? id : safeJobText(description, options, MAX_JOB_TITLE_CHARS),
    ...(toolUseId !== undefined ? { toolUseId } : {}),
    ...(who !== undefined ? { who: safeJobText(who, options, MAX_JOB_TITLE_CHARS) } : {}),
    at: Date.now(),
  }];
}

function jobProgressEvent(message: Readonly<Record<string, unknown>>, caller: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  const id = readString(message.task_id);
  if (id === undefined) return [];
  const options = jobSurfaceOptions(caller);
  const usage = message.usage as { readonly total_tokens?: unknown; readonly tool_uses?: unknown; readonly duration_ms?: unknown } | undefined;
  const stages = foldWorkflowProgress(message.workflow_progress, options).stages;
  const note = readString(message.description);
  const lastTool = readString(message.last_tool_name);
  return [{
    kind: "job-progress",
    id,
    ...(note !== undefined ? { note: safeJobText(note, options, MAX_JOB_TITLE_CHARS) } : {}),
    ...(readCount(usage?.total_tokens) !== undefined ? { tokens: readCount(usage?.total_tokens) as number } : {}),
    ...(readCount(usage?.tool_uses) !== undefined ? { tools: readCount(usage?.tool_uses) as number } : {}),
    ...(readCount(usage?.duration_ms) !== undefined ? { durationMs: readCount(usage?.duration_ms) as number } : {}),
    ...(lastTool !== undefined ? { lastTool: safeJobText(lastTool, options, MAX_JOB_AGENT_LABEL_CHARS) } : {}),
    ...(stages.length > 0 ? { stages } : {}),
  }];
}

/**
 * 상태 패치. 결말의 권위는 `task_notification`이지만, 그것이 오기 전에 `killed`가 먼저 도착하는
 * 경우가 있다(실측: 셸 백그라운드는 턴 종료 직후 killed → stopped 순서). 여기서는 종결 상태만
 * 옮기고, 진행 중 상태 변화는 맥박이 이미 말하므로 싣지 않는다.
 */
function jobUpdatedEvent(message: Readonly<Record<string, unknown>>): readonly AgentChatStreamEvent[] {
  const id = readString(message.task_id);
  if (id === undefined) return [];
  const patch = message.patch as { readonly status?: unknown } | undefined;
  const status = patch?.status;
  if (status === "completed") return [{ kind: "job-end", id, status: "completed" }];
  if (status === "failed") return [{ kind: "job-end", id, status: "failed" }];
  if (status === "killed") return [{ kind: "job-end", id, status: "stopped" }];
  return [];
}

function jobEndEvent(message: Readonly<Record<string, unknown>>, caller: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  const id = readString(message.task_id);
  if (id === undefined) return [];
  const options = jobSurfaceOptions(caller);
  // 아는 세 값만 결말로 옮긴다. 값이 없거나 처음 보는 값이면 결말을 주장하지 않는다 —
  // 기본값을 completed로 두면 SDK가 새 상태를 하나 추가하는 날 원장이 조용히 거짓 완료를 그린다.
  const raw = message.status;
  const status: AgentChatJobStatus | undefined =
    raw === "completed" ? "completed" : raw === "failed" ? "failed" : raw === "stopped" ? "stopped" : undefined;
  const usage = message.usage as { readonly total_tokens?: unknown; readonly tool_uses?: unknown; readonly duration_ms?: unknown } | undefined;
  // 서브에이전트의 summary는 그 에이전트가 돌려준 보고 그 자체다 — 실행 출력이 그대로 흐르는
  // 경로이므로 도구 결과와 같은 문을 지난다.
  const summary = readString(message.summary);
  return [{
    kind: "job-end",
    id,
    ...(status !== undefined ? { status } : {}),
    ...(summary !== undefined ? { summary: safeJobBody(summary, options, MAX_JOB_SUMMARY_CHARS) } : {}),
    ...(readCount(usage?.total_tokens) !== undefined ? { tokens: readCount(usage?.total_tokens) as number } : {}),
    ...(readCount(usage?.tool_uses) !== undefined ? { tools: readCount(usage?.tool_uses) as number } : {}),
    ...(readCount(usage?.duration_ms) !== undefined ? { durationMs: readCount(usage?.duration_ms) as number } : {}),
  }];
}

function jobsChangedEvent(message: Readonly<Record<string, unknown>>): readonly AgentChatStreamEvent[] {
  const tasks = message.tasks;
  if (!Array.isArray(tasks)) return [];
  const ids: string[] = [];
  for (const task of tasks) {
    if (!task || typeof task !== "object") continue;
    const id = readString((task as { readonly task_id?: unknown }).task_id);
    if (id !== undefined) ids.push(id);
  }
  return [{ kind: "jobs", ids }];
}

/**
 * `task_progress.workflow_progress`를 단계 트리로 접는다. 이 배열은 SDK 타입 선언에는 없고
 * 전선에서만 관측된다(2026-08-16 실측) — 그래서 읽어낸 만큼만 쓰고, 못 읽으면 빈 배열을 돌려
 * 워크플로 카드가 단계 없이도 완결되게 둔다. 여기서 던지면 맥박 하나가 통째로 사라진다.
 *
 * `row.model`은 요청·부모 핀이다(실측: 워크플로 표가 Astra로 고정되는 이유). 확정 모델은
 * 자식 전사록만 말하므로 여기서는 싣지 않는다. 서버 좌표는 CLI가 행을 가르는
 * `workflow_agent.index`이며 브라우저 DTO에는 나가지 않는다.
 */
export interface ChatWorkflowAgentSlot {
  /** CLI `hUn`과 같은 `${type}:${index}`. index가 없으면 칸만 있고 좌표는 없다. */
  readonly key?: string;
  readonly agentId?: string;
}

function workflowAgentRowKey(row: Readonly<Record<string, unknown>>): string | undefined {
  const index = readCount(row.index);
  return index === undefined ? undefined : `workflow_agent:${index}`;
}

function foldWorkflowProgress(
  value: unknown,
  options: ChatEventMapOptions,
): { readonly stages: readonly AgentChatJobStage[]; readonly slots: readonly ChatWorkflowAgentSlot[] } {
  if (!Array.isArray(value)) return { stages: [], slots: [] };
  const order: string[] = [];
  const byTitle = new Map<string, AgentChatJobAgent[]>();
  const slotsByTitle = new Map<string, ChatWorkflowAgentSlot[]>();
  const ensure = (title: string): AgentChatJobAgent[] => {
    let bucket = byTitle.get(title);
    if (!bucket) {
      bucket = [];
      byTitle.set(title, bucket);
      slotsByTitle.set(title, []);
      order.push(title);
    }
    return bucket;
  };
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (row.type === "workflow_phase") {
      const title = readString(row.title);
      // 단계 제목도 모델이 쓴 스크립트의 meta.phases[].title이다 — 제목과 같은 문을 지난다.
      if (title !== undefined) ensure(safeJobText(title, options, MAX_JOB_AGENT_LABEL_CHARS));
      continue;
    }
    if (row.type !== "workflow_agent") continue;
    const phaseTitle = readString(row.phaseTitle);
    const title = phaseTitle === undefined ? "" : safeJobText(phaseTitle, options, MAX_JOB_AGENT_LABEL_CHARS);
    const bucket = ensure(title);
    if (bucket.length >= MAX_JOB_AGENTS_PER_STAGE) continue;
    const label = readString(row.label);
    const result = readString(row.resultPreview);
    bucket.push({
      label: label === undefined ? "" : safeJobText(label, options, MAX_JOB_AGENT_LABEL_CHARS),
      state: readString(row.state) ?? "unknown",
      ...(readCount(row.tokens) !== undefined ? { tokens: readCount(row.tokens) as number } : {}),
      ...(readCount(row.toolCalls) !== undefined ? { tools: readCount(row.toolCalls) as number } : {}),
      ...(readCount(row.durationMs) !== undefined ? { durationMs: readCount(row.durationMs) as number } : {}),
      ...(result !== undefined ? { result: safeJobText(result, options, MAX_TOOL_RESULT_CHARS) } : {}),
    });
    const key = workflowAgentRowKey(row);
    const agentId = readString(row.agentId);
    slotsByTitle.get(title)?.push({
      ...(key === undefined ? {} : { key }),
      ...(agentId === undefined ? {} : { agentId }),
    });
  }
  return {
    stages: order.slice(0, MAX_JOB_STAGES).map((title) => ({ title, agents: byTitle.get(title) ?? [] })),
    slots: order.slice(0, MAX_JOB_STAGES).flatMap((title) => slotsByTitle.get(title) ?? []),
  };
}

/**
 * 단계 트리와 같은 순서로, CLI index 키와 자식 세션 좌표. 표시 단계와 같은 문
 * (`jobProgressEvent`의 jobSurfaceOptions)을 지나지 않으면 경로 제목이 접혀 칸이 섞인다.
 */
export function chatWorkflowAgentSlots(
  value: unknown,
  options: ChatEventMapOptions = {},
): readonly ChatWorkflowAgentSlot[] {
  return foldWorkflowProgress(value, jobSurfaceOptions(options)).slots;
}

/**
 * 자식 전사록에서 실제로 응답한 모델을 읽는다. 마지막 assistant 줄의 `message.model`이 권위다 —
 * 요청 핀·부모 신원·최상위 필드가 아니다. 없으면 확정하지 않는다.
 */
export function chatActualModelFromTranscript(raw: string): string | undefined {
  let model: string | undefined;
  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const record = parsed as { readonly type?: unknown; readonly message?: unknown };
    if (record.type !== "assistant") continue;
    const message = record.message;
    if (!message || typeof message !== "object") continue;
    const id = (message as { readonly model?: unknown }).model;
    if (typeof id === "string" && id.length > 0) model = capTo(id, MAX_JOB_AGENT_LABEL_CHARS);
  }
  return model;
}

/**
 * 이미 아는 실제 모델을 단계 트리에 얹는다. 모르는 칸은 비워 두고, 이미 확정한 칸은 좌표가
 * 빠져도 지우지 않는다 — 뒤 맥박이 agentId 없이 오면 아는 것을 잊지 않기 위해서다.
 */
export function overlayWorkflowActualModels(
  stages: readonly AgentChatJobStage[],
  agentIds: readonly (string | undefined)[],
  models: ReadonlyMap<string, string>,
): readonly AgentChatJobStage[] {
  let index = 0;
  let changed = false;
  const next = stages.map((stage) => {
    let stageChanged = false;
    const agents = stage.agents.map((agent) => {
      const id = agentIds[index++];
      const model = id === undefined ? undefined : models.get(id);
      if (model === undefined || model === agent.model) return agent;
      stageChanged = true;
      changed = true;
      return { ...agent, model };
    });
    return stageChanged ? { ...stage, agents } : stage;
  });
  return changed ? next : stages;
}

function eventsFromAssistantContent(content: unknown, options: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  if (!Array.isArray(content)) return [];
  const events: AgentChatStreamEvent[] = [];
  for (const block of content as readonly TranscriptContentBlock[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
      events.push({ kind: "text", text: capText(block.text) });
      continue;
    }
    if (block.type === "tool_use" && typeof block.name === "string" && block.name.length > 0) {
      events.push(toolCallEvent(typeof block.id === "string" ? block.id : undefined, block.name, block.input, options));
    }
    // thinking·redacted_thinking은 의도적으로 버린다.
  }
  return events;
}

/** user 줄에 실린 tool_result 블록들을 스텝의 결말로 옮긴다. */
function toolResultsFrom(content: unknown, options: ChatEventMapOptions): readonly AgentChatStreamEvent[] {
  if (!Array.isArray(content)) return [];
  const events: AgentChatStreamEvent[] = [];
  for (const block of content as readonly TranscriptContentBlock[]) {
    if (!block || typeof block !== "object" || block.type !== "tool_result") continue;
    if (typeof block.tool_use_id !== "string" || block.tool_use_id.length === 0) continue;
    events.push(toolResultEvent(block.tool_use_id, block.is_error === true, block.content, options));
  }
  return events;
}

/** 도구 호출 하나의 결말. 원천(전사록·런타임 사건)과 무관하게 같은 요약·상세 규칙을 지난다. */
function toolResultEvent(id: string, isError: boolean, content: unknown, options: ChatEventMapOptions, tool = options.toolNames?.get(id)): AgentChatStreamEvent {
  const refusal = tool === "SendMessage" && !isError ? sessionMessageRefusal(content) : null;
  const ok = !isError && refusal === null;
  // 성공한 전달의 영수증(JSON)은 보낸 본문을 되풀이할 뿐이라 요약도 상세도 싣지 않는다.
  // 본문으로 말한 거절은 영수증 대신 그 사유 한 줄을 싣는다.
  const delivered = ok && tool === "SendMessage";
  const quiet = delivered || (ok && tool !== undefined && (CONTENT_RESULT_TOOLS.has(tool) || WRITE_TOOLS.has(tool)));
  const toolDetail = delivered ? null
    : refusal !== null ? (refusal ? { sections: [detailExcerpt(refusal, 1, TOOL_DETAIL_SIDE_BYTES, false, options)] } : null)
      : toolResultDetail(tool, content, options);
  return {
    kind: "tool-result",
    id,
    ok,
    summary: quiet ? "" : summarizeToolResult(refusal ?? content, options),
    ...(toolDetail ? { toolDetail } : {}),
  };
}

/** 도구 호출 하나의 스텝. 입력이 완성된 호출만 선다. */
function toolCallEvent(id: string | undefined, rawName: string, rawInput: unknown, options: ChatEventMapOptions): AgentChatStreamEvent {
  const unwrapped = unwrapFleetLazyToolCall(rawName, rawInput);
  const name = unwrapped ? unwrapped.displayName : rawName;
  const input = unwrapped ? unwrapped.input : rawInput;
  const change = changeFromToolInput(name, input, options);
  const toolDetail = toolInputDetail(name, input, options);
  return {
    kind: "tool",
    name,
    detail: summarizeToolInput(input, options, name),
    ...(toolDetail ? { toolDetail } : {}),
    ...(id !== undefined && id.length > 0 ? { id } : {}),
    ...(pathIsOutsideCwd(input, options.cwd) ? { outside: true } : {}),
    ...(change ? { change } : {}),
  };
}

function readUserText(content: unknown): string | null {
  if (typeof content === "string") return normalizeDispatchText(content);
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content as readonly TranscriptContentBlock[]) {
    // tool_result가 섞인 user 줄은 도구 응답 운반체다 — 사람이 친 지시가 아니다.
    if (block?.type === "tool_result") return null;
    if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return normalizeDispatchText(parts.join("\n"));
}

/**
 * CLI가 user 줄로 남기지만 사람이 친 것이 아닌 운반체들. 이 목록은 **지목형**이다 — 아는 것만
 * 버리고 모르는 것은 통과시킨다. 반대로 하면(모르는 것을 버리면) 새 형태의 사람 발화가 조용히
 * 사라지는데, 노이즈 한 줄보다 지시 한 줄을 잃는 쪽이 훨씬 비싸다.
 *
 * `local-command-caveat`·`system-reminder`는 대개 `isMeta`로도 걸리지만, 그 플래그를 달지 않는
 * 판본이 있어 여기서도 지목한다.
 *
 * 목록은 **종류를 더 가르지 않는다.** 어느 운반체가 모델을 깨우는지를 여기서 미리 나누려던 판본이
 * 있었으나 그 분류는 실물에서 틀렸다 — `/clean-code` 같은 슬래시 명령은 `<command-message>` 줄로
 * 시작해 뒤에 응답을 달고 온다(실측 14건). 부산물로 분류해 침묵시키면 그 응답이 앞 턴에 얹혀
 * 앞 턴의 Answer를 갈아치운다. "내용 없는 턴은 열지 않는다"는 판정은 재생 루프가 진다: 여는
 * 이벤트는 실제 내용이 뒤따를 때 비로소 발행되고 연속된 운반체는 턴 하나로 접힌다
 * (`chat-session.ts`의 지연 발행). 그래서 이 목록은 종류를 몰라도 되고, 새 운반체가 생겨도
 * 같은 규칙으로 옳게 동작한다.
 */
const INJECTED_TRANSCRIPT_TAGS: ReadonlySet<string> = new Set([
  "task-notification",
  "local-command-stdout",
  "local-command-caveat",
  "command-name",
  "command-message",
  "system-reminder",
  "bash-input",
  "bash-stdout",
]);

/**
 * 선두 태그의 **이름만** 뽑는다. 접두 문자열 비교로는 속성 있는 태그를 놓친다 —
 * `"<system-reminder source=\"carrier-completion\">".startsWith("<system-reminder>")`는 false이고,
 * Fleet 자신이 CLI에 붙여넣는 캐리어 완료 신호가 정확히 그 형태다.
 */
const LEADING_TAG_NAME = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>])/;

/**
 * `origin.kind`가 실렸는데 사람이 아니라고 말하는가. 부재는 판정하지 않는다 —
 * 그 이유는 `TranscriptLine.origin` 주석에 있다.
 */
function isInjectedOrigin(origin: TranscriptLine["origin"]): boolean {
  const kind = origin?.kind;
  return typeof kind === "string" && kind.length > 0 && kind !== "human";
}

/**
 * 이 user 줄이 사람이 친 지시가 아니라 주입 운반체인가.
 *
 * 두 축을 함께 본다. `origin.kind`는 CLI가 출처를 아는 줄에만 실리므로 있으면 권위이고, 그 필드가
 * 없는 판본과 `origin.kind==="human"`으로 오는 붙여넣기(Fleet의 캐리어 완료 신호)는 본문 태그로만
 * 갈린다. 어느 축도 화이트리스트가 아니다 — **아는 것만 지목**하고 모르는 것은 통과시킨다.
 */
function isInjectedCarrier(line: TranscriptLine, text: string): boolean {
  if (isInjectedOrigin(line.origin)) return true;
  const tag = LEADING_TAG_NAME.exec(text.trimStart())?.[1];
  return tag !== undefined && INJECTED_TRANSCRIPT_TAGS.has(tag);
}

function normalizeDispatchText(text: string): string | null {
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : capText(trimmed);
}

/**
 * 파서의 결과. 이벤트와 답변 키가 갈라져 있는 이유는 둘의 수신자가 다르기 때문이다 —
 * 이벤트는 브라우저가 그릴 것이라 상한과 trim을 지나지만, 답변 키는 도구가 답을 맞춰 볼
 * 좌표라 **원문 그대로**여야 한다. 표시용으로 가공한 문자열을 키로 쓰면 400자를 넘거나
 * 앞뒤 공백이 있는 질문에서 키가 어긋나, 라우트는 200을 돌려주는데 모델은 답을 받지 못한다.
 */
export interface AgentChatAskParse {
  readonly event: Extract<AgentChatStreamEvent, { kind: "ask" }>;
  /** 질문 순서대로의 원본 질문 텍스트. 이벤트의 questions와 길이·순서가 같다. */
  readonly answerKeys: readonly string[];
}

/**
 * 대화형 도구의 입력을 카드가 읽을 이벤트로 옮긴다. 모양이 계약과 다르면 null을 돌려준다 —
 * 그때 세션은 카드를 세우지 않고 도구를 그냥 통과시킨다. 반쯤 읽은 질문을 세우는 것보다,
 * 모델이 답 없이 계속하는 편이 정직하다.
 */
export function agentChatAskFromToolInput(
  name: string,
  id: string,
  input: unknown,
): AgentChatAskParse | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  if (name === "ExitPlanMode") {
    const plan = typeof record.plan === "string" ? record.plan.trim() : "";
    if (plan.length === 0) return null;
    // 상한은 텍스트 이벤트와 같은 자리에 둔다 — 계획도 모델이 사람에게 읽히려고 쓴 문서다.
    // 그래도 넘는 계획은 잘리는데, 그때는 승인을 열지 않는다는 사실을 함께 싣는다.
    const truncated = plan.length > MAX_PLAN_CHARS;
    return {
      event: { kind: "ask", id, form: "plan", plan: cap(plan, MAX_PLAN_CHARS), ...(truncated ? { truncated: true } : {}) },
      answerKeys: [],
    };
  }
  if (name !== "AskUserQuestion") return null;
  if (!Array.isArray(record.questions)) return null;
  const questions: AgentChatQuestion[] = [];
  // 건너뛴 질문이 있으면 인덱스가 어긋나므로, 키는 실제로 실린 질문과 같은 걸음으로 쌓는다.
  const answerKeys: string[] = [];
  for (const raw of record.questions.slice(0, MAX_QUESTIONS)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    // 원문은 도구가 답을 맞춰 볼 키다 — trim도 상한도 표시용에만 건다.
    const rawQuestion = typeof entry.question === "string" ? entry.question : "";
    const question = rawQuestion.trim();
    if (question.length === 0) continue;
    const header = typeof entry.header === "string" && entry.header.trim().length > 0
      ? entry.header.trim()
      : question;
    const options: AgentChatQuestionOption[] = [];
    if (Array.isArray(entry.options)) {
      for (const rawOption of entry.options.slice(0, MAX_OPTIONS)) {
        if (!rawOption || typeof rawOption !== "object") continue;
        const option = rawOption as Record<string, unknown>;
        const label = typeof option.label === "string" ? option.label.trim() : "";
        if (label.length === 0) continue;
        options.push({
          // 라벨은 사용자가 고르면 그대로 답이 되어 도구로 돌아간다 — 표시용으로 자르면
          // 보이는 것과 보내는 것이 갈라져, 고른 것과 다른 값이 모델에게 간다. 길이는
          // 카드 CSS가 접는다. description은 답이 되지 않으므로 상한을 그대로 둔다.
          label,
          description: cap(typeof option.description === "string" ? option.description.trim() : "", MAX_OPTION_DESC_CHARS),
        });
      }
    }
    // 선택지가 없는 질문은 자유 입력 하나만 남는데, 그 모양은 도구 계약이 아니다.
    if (options.length === 0) continue;
    questions.push({
      header: cap(header, MAX_HEADER_CHARS),
      question: cap(question, MAX_QUESTION_CHARS),
      multiSelect: entry.multiSelect === true,
      options,
    });
    answerKeys.push(rawQuestion);
  }
  if (questions.length === 0) return null;
  return { event: { kind: "ask", id, form: "question", questions }, answerKeys };
}

function cap(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

// 상세는 실제 SDK 블록의 상한 있는 발췌이며 브라우저에 노출되는 전체 트랜스크립트가 아니다.
// 입력·결과는 편집 쌍이 여러 개여도 호출당 32 KiB 문자 예산을 절반씩 쓴다.
// 바이트 절단 경계의 UTF-8 대체 문자와 섹션 메타데이터가 쓸 공간을 남긴다.
const TOOL_DETAIL_SIDE_BYTES = 16 * 1024 - 256;
type ToolDetailSection = AgentChatToolDetail["sections"][number];

function maskDetailSecrets(value: string): string {
  // YAML의 맨 값과 들여쓴 블록은 첫 토큰만 가리면 뒷부분이 샌다. 같은 깊이의 다음 키는 남긴다.
  let scalarIndent: number | null = null;
  const yamlMasked = value.split("\n").map((line) => {
    const indent = /^[ \t]*/.exec(line)![0];
    if (scalarIndent !== null) {
      if (line.trim() === "") return line;
      if (indent.length > scalarIndent) return `${indent}[가림]`;
      scalarIndent = null;
    }
    const field = /^([ \t]*(?:-[ \t]+)?)(["']?\b(?:[a-z][a-z0-9_-]*[_-])?(?:api[_-]?key|token|secret|password|passwd|private[_-]?key|auth|cookie)["']?[ \t]*:[ \t]*)(.*)$/i.exec(line);
    if (!field) return line;
    const scalar = field[3]!.trim();
    // 문자열 리터럴은 아래에서 전체를 가린다. 코드의 env 참조와 타입·불리언은 자격증명이 아니다.
    if (!scalar || /^["'`[{]/.test(scalar)
      || /^(?:process\.env|import\.meta\.env|env)\.[A-Za-z_$][\w$]*\b/.test(scalar)
      || /^(?:string|number|boolean|unknown|never|null|undefined|object|any|true|false)(?:\s*[;,)\]}>]|$)/.test(scalar)) return line;
    scalarIndent = field[1]!.length;
    return `${field[1]}${field[2]}[가림]`;
  }).join("\n");
  return maskSecrets(yamlMasked)
    // 한 줄 flow mapping의 맨 값은 쉼표·닫는 괄호까지이며 이웃한 공개 필드는 보존한다.
    .replace(/([,{][ \t]*["']?\b(?:[a-z][a-z0-9_-]*[_-])?(?:api[_-]?key|token|secret|password|passwd|private[_-]?key|auth|cookie)["']?[ \t]*:[ \t]*)([^,\]}\n]+)/gi,
      (match, prefix: string, scalar: string) => {
        const plain = scalar.trim();
        if (!plain || /^["'`[{]/.test(plain)
          || /^(?:process\.env|import\.meta\.env|env)\.[A-Za-z_$][\w$]*\b/.test(plain)
          || /^(?:string|number|boolean|unknown|never|null|undefined|object|any|true|false)$/.test(plain)) return match;
        return `${prefix}[가림]${/[ \t]*$/.exec(scalar)![0]}`;
      })
    // 줄 수·바이트 상한을 적용하기 전에 키 본문 전체를 가려 뒤쪽 발췌에도 남지 않게 한다.
    .replace(/-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g,
      (block) => `[가림]${(block.match(/\n/g) ?? []).join("")}`)
    // 따옴표 값은 공백·개행·이스케이프까지 한 덩어리다. 코드 참조 예외는 맨 값에만 적용한다.
    .replace(/((?:["']?\b(?:[a-z][a-z0-9_-]*[_-])?(?:api[_-]?key|token|secret|password|passwd|private[_-]?key|auth|cookie)["']?)\s*[:=]\s*)("(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|`(?:\\[\s\S]|[^`\\])*(?:`|\\?$)|(?!(?:(?:process\.env|import\.meta\.env|env)\.[A-Za-z_$][\w$]*\b|(?:string|number|boolean|unknown|never|null|undefined|object|any|true|false)\s*(?:[;,)\]}>]|$)))[^\s"'`,;}{]+)/gi,
      (_match, prefix: string, secret: string) => {
        const quote = /^["'`]/.test(secret) ? secret[0] : "";
        // Read의 후속 파일 행 번호와 diff의 행 위치가 바뀌지 않게 개행 수는 남긴다.
        return `${prefix}${quote}[가림]${(secret.match(/\n/g) ?? []).join("")}${quote}`;
      });
}

function detailExcerpt(raw: string, lines: number, bytes: number, tail = false, options: ChatEventMapOptions = {}, inCode = false): ToolDetailSection & { readonly kind: "result" } {
  // 들여쓰기와 줄바꿈을 지킨다. 일반 채팅 요약은 빈 줄을 접는다.
  const normalized = raw.replace(/\r\n?/g, "\n");
  const safe = maskDetailSecrets(options.fullPaths === true ? normalized : abbreviateAbsolutePaths(normalizePathTokens(normalized, options.cwd), inCode));
  const all = safe.split("\n");
  const selected = tail ? all.slice(-lines) : all.slice(0, lines);
  const sliced = Buffer.from(selected.join("\n"), "utf8");
  const text = sliced.length > bytes
    ? Buffer.from(sliced.subarray(tail ? sliced.length - bytes : 0, tail ? sliced.length : bytes)).toString("utf8")
    : selected.join("\n");
  return { kind: "result", text, ...(safe !== normalized ? { masked: true as const } : {}), ...(all.length > selected.length || sliced.length > bytes ? { truncated: true, totalLines: all.length } : {}) };
}

/** 목표 message 도구. 원장 동사, 그룹 전언, 휴면 이력 필터가 이 이름들을 본다. 옛 `fleet-objectives` 이름도 과거 전사 표시를 위해 알아본다. */
export const OBJECTIVE_MESSAGE_TOOL = "mcp__fleet-objectives__message";
export const OBJECTIVE_MESSAGE_TOOLS: ReadonlySet<string> = new Set([OBJECTIVE_MESSAGE_TOOL, "mcp__fleet-commander__member_message", "mcp__fleet-member__message_commander"]);
/** `launch.ts` 의 세션 이름. 원장 한 줄에는 올리지 않는다. */
const SESSION_NAME_SHAPED = /^objective-[0-9a-f]{6}-(?:cmdr|member-\d+)$/i;
const ROSTER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionNameShaped(value: string): boolean {
  return SESSION_NAME_SHAPED.test(value);
}

/** 원장 한 줄. 세션 이름과 로스터 id 는 비운다. `commander` 와 역할은 클라이언트가 화면 언어로 읽는다. */
function objectiveMessageLedgerLine(to: string): string {
  const token = to.trim();
  if (token.length === 0 || isSessionNameShaped(token) || ROSTER_ID.test(token)) return "";
  return `→ ${token}`;
}

/**
 * 재생 문면의 첫 줄. `launch.ts` `relayModelText` 와 `auto-name.ts` 의 표식과 같다.
 * 힌트 접미(` — …`)는 있어도 된다 — 답장 안내 커밋이 첫 줄을 늘려도 말풍선으로 되살지 않게.
 */
const OBJECTIVE_RELAY_HEAD = /^\[message from (the Commander|member (.+?) \(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)))(?: — [^\]]*)?\]$/i;
/** `launch.ts` `channelNotice`. execution 이 objectives 를 import 하지 않으므로 문면을 여기 둔다. 역할 서버 분리 뒤 문면 4종 + 답장 도구명 확정 4종 + 이관 전 2종(옛 전사 표시용). */
const OBJECTIVE_CHANNEL_NOTICES = [
  "이 목표에서 SendMessage와 ListAgents는 없다. fleet-commander의 message 도구가 통로다. 지휘관은 to \"commander\", 구성원은 로스터 id 또는 역할이다. 세션 이름은 주소가 아니다.",
  "이 목표에서 SendMessage와 ListAgents는 없다. fleet-member의 message 도구가 통로다. 지휘관은 to \"commander\", 구성원은 로스터 id 또는 역할이다. 세션 이름은 주소가 아니다.",
  "SendMessage and ListAgents are no longer available in this objective. The fleet-commander message tool is the channel. Address the Commander with to \"commander\" and a member with their roster id or role. Session names are not addresses.",
  "SendMessage and ListAgents are no longer available in this objective. The fleet-member message tool is the channel. Address the Commander with to \"commander\" and a member with their roster id or role. Session names are not addresses.",
  "이 목표에서 SendMessage와 ListAgents는 없다. member_message 도구가 통로다. 지휘관은 to \"commander\", 구성원은 로스터 id 또는 역할이다. 세션 이름은 주소가 아니다.",
  "이 목표에서 SendMessage와 ListAgents는 없다. message_commander 도구가 통로다. 지휘관은 to \"commander\", 구성원은 로스터 id 또는 역할이다. 세션 이름은 주소가 아니다.",
  "SendMessage and ListAgents are no longer available in this objective. The member_message tool is the channel. Address the Commander with to \"commander\" and a member with their roster id or role. Session names are not addresses.",
  "SendMessage and ListAgents are no longer available in this objective. The message_commander tool is the channel. Address the Commander with to \"commander\" and a member with their roster id or role. Session names are not addresses.",
  "이 목표에서 SendMessage와 ListAgents는 없다. fleet-objectives의 message 도구가 통로다. 지휘관은 to \"commander\", 구성원은 로스터 id 또는 역할이다. 세션 이름은 주소가 아니다.",
  "SendMessage and ListAgents are no longer available in this objective. The fleet-objectives message tool is the channel. Address the Commander with to \"commander\" and a member with their roster id or role. Session names are not addresses.",
];

/**
 * 목표 전달 문면을 받은 메시지 줄로. 본문은 화면 문면(`display`)만 — 채널 안내와 머리 줄은 뺀다.
 * 보낸 이는 역할이다. 지휘관은 `Commander`(화면이 언어로 바꾼다). 세션 이름은 없다.
 */
function objectiveRelayReceipt(text: string): { readonly id: string; readonly from: string; readonly body: string } | null {
  const lines = text.split(/\r?\n/);
  const firstIndex = lines.findIndex((line) => line.trim().length > 0);
  if (firstIndex < 0) return null;
  const match = OBJECTIVE_RELAY_HEAD.exec(lines[firstIndex]!.trim());
  if (!match) return null;
  const named = match[1]!.toLowerCase() === "the commander" ? "Commander" : (match[2] ?? "member").trim() || "member";
  const from = isSessionNameShaped(named) ? "" : named;
  let cursor = firstIndex + 1;
  let id = "";
  while (cursor < lines.length && lines[cursor]!.trim().length > 0) {
    const messageId = /^messageId:\s*(\S+)/.exec(lines[cursor]!.trim());
    if (messageId) id = messageId[1]!;
    cursor += 1;
  }
  while (cursor < lines.length && lines[cursor]!.trim().length === 0) cursor += 1;
  let body = lines.slice(cursor).join("\n");
  for (const notice of OBJECTIVE_CHANNEL_NOTICES) {
    if (!body.startsWith(notice)) continue;
    body = body.slice(notice.length).replace(/^\r?\n\r?\n?/, "");
    break;
  }
  return { id: id.length > 0 ? id : `relay:${from}:${body.slice(0, 80)}`, from, body };
}

function toolInputDetail(name: string, input: unknown, options: ChatEventMapOptions): AgentChatToolDetail | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const row = input as Record<string, unknown>;
  const sections: ToolDetailSection[] = [];
  const add = (kind: ToolDetailSection["kind"], raw: unknown, lines: number, budget: number, pair?: number) => {
    if (typeof raw !== "string" || (raw.length === 0 && !["write", "before", "after"].includes(kind)) || budget <= 0) return;
    const excerpt = detailExcerpt(raw, lines, budget, false, options, kind === "write" || kind === "before" || kind === "after" || kind === "command");
    sections.push({ ...excerpt, kind, ...(pair !== undefined ? { pair } : {}) });
  };
  if (name === "Bash" || name === "Shell") add("command", row.command, 2_000, TOOL_DETAIL_SIDE_BYTES);
  else if (name === "Write") add("write", row.content, 200, TOOL_DETAIL_SIDE_BYTES);
  else if (name === "Edit") {
    add("before", row.old_string, 200, TOOL_DETAIL_SIDE_BYTES / 2, 0);
    add("after", row.new_string, 200, TOOL_DETAIL_SIDE_BYTES / 2, 0);
  } else if (name === "MultiEdit" && Array.isArray(row.edits)) {
    const edits = row.edits.slice(0, 20);
    const perPair = Math.floor(TOOL_DETAIL_SIDE_BYTES / Math.max(1, edits.length));
    for (const [index, edit] of edits.entries()) {
      if (!edit || typeof edit !== "object") continue;
      const fields = edit as Record<string, unknown>;
      add("before", fields.old_string, Math.floor(400 / Math.max(1, edits.length * 2)), Math.floor(perPair / 2), index);
      add("after", fields.new_string, Math.floor(400 / Math.max(1, edits.length * 2)), Math.floor(perPair / 2), index);
    }
    if (row.edits.length > edits.length && sections.length > 0) {
      const last = sections.length - 1;
      sections[last] = { ...sections[last]!, truncated: true };
    }
  } else if (name === "SendMessage") {
    // 수신자와 본문은 제공자 세션 신원이 아니다. 둘 다 사용자 텍스트로 취급해 가린다.
    add("message", typeof row.to === "string" ? `→ ${row.to}\n${typeof row.message === "string" ? row.message : ""}` : row.message, 200, TOOL_DETAIL_SIDE_BYTES);
  } else if (typeof name === "string" && OBJECTIVE_MESSAGE_TOOLS.has(name)) {
    // 그룹 전언이 이 구간에서 `to` 를 읽는다. 세션 이름도 여기 남기되, 원장 한 줄과 펼친 표시는 클라이언트에서 지운다.
    const to = typeof row.to === "string" ? row.to : "";
    const body = typeof row.text === "string" ? row.text : "";
    add("message", to.length > 0 ? `→ ${to}\n${body}` : body, 200, TOOL_DETAIL_SIDE_BYTES);
  }
  return sections.length > 0 ? { sections } : null;
}

function numberedReadContent(raw: string): { readonly text: string; readonly firstLine: number } | null {
  const source = raw.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  const rows = source.map((line) => /^(?:\s*)(\d+)(?:\t|:|→)(.*)$/.exec(line));
  if (rows.length === 0 || rows.some((row) => row === null)) return null;
  const firstLine = Number(rows[0]![1]);
  if (!Number.isSafeInteger(firstLine) || firstLine < 1 || rows.some((row, index) => Number(row![1]) !== firstLine + index)) return null;
  return { firstLine, text: rows.map((row) => row![2]).join("\n") };
}

function toolResultDetail(name: string | undefined, content: unknown, options: ChatEventMapOptions): AgentChatToolDetail | null {
  const raw = readResultText(content);
  if (raw === null || raw.length === 0) return null;
  const kind = name === "Read" || name === "NotebookRead" ? "read" : name === "Bash" || name === "Shell" ? "output" : "result";
  const limit = kind === "read" ? 200 : name === "ListAgents" ? 30 : 60;
  const numbered = kind === "read" ? numberedReadContent(raw) : null;
  // 공개 원장은 세션 이름만 말하고 불투명한 연결 참조는 노출하지 않는다.
  const display = name === "ListAgents" ? raw.replace(/\s+\[[0-9a-f]{6,}\]/gi, "") : numbered?.text ?? raw;
  return { sections: [{ ...detailExcerpt(display, limit, TOOL_DETAIL_SIDE_BYTES, kind === "output", options, kind === "read"), kind,
    ...(numbered ? { firstLine: numbered.firstLine } : {}), ...(display !== raw && name === "ListAgents" ? { masked: true as const } : {}) }] };
}

/**
 * 도구 입력에서 한 줄 요약을 뽑는다. 사람이 스캔할 좌표 성격의 필드만 고르고 상한을 둔다 —
 * 전체 입력(파일 본문·프롬프트)은 싣지 않는다. 경로 필드는 브라우저로 나가는 스트림이므로
 * raw 절대 경로 대신 표시형으로 옮긴다(Console 보안 계약).
 */
export function summarizeToolInput(input: unknown, options: ChatEventMapOptions = {}, name?: string): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const record = input as Record<string, unknown>;
  if (typeof name === "string" && OBJECTIVE_MESSAGE_TOOLS.has(name) && typeof record.to === "string") return objectiveMessageLedgerLine(record.to);
  for (const key of PATH_KEYS.concat(["to", "command", "pattern", "url", "query", "description", "prompt", "subject"])) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      const flat = value.replace(/\s+/g, " ").trim();
      const target = key === "to" && typeof record.message === "string" && record.message.trim().length > 0
        ? `→ ${flat} · ${record.message.trim().split(/\r?\n/, 1)[0]}`
        : key === "to" ? `→ ${flat}` : flat;
      const shown = maskDetailSecrets(options.fullPaths === true
        ? target
        : PATH_KEYS.includes(key)
          ? displayPath(target, options.cwd)
          : foldPathsUnlessFull(target, options));
      return shown.length > MAX_TOOL_DETAIL_CHARS ? `${shown.slice(0, MAX_TOOL_DETAIL_CHARS - 1)}…` : shown;
    }
  }
  return "";
}

/** CLI가 실패 사유를 감싸는 경계만 화면에서 벗긴다. 저널의 원본 상세와 복사는 그대로 남는다. */
function stripToolErrorWrapper(value: string): string {
  return /^\s*<tool_use_error>([\s\S]*?)<\/tool_use_error>\s*$/u.exec(value)?.[1]?.trim() ?? value;
}

/**
 * 도구 결과에서 한 줄 요약을 뽑는다. 도구가 돌려준 본문 전체는 싣지 않는다 — 첫 줄만,
 * 상한 아래로, 경로 정규화와 자격 증명 마스킹을 통과시킨다. 모델이 고른 문장이 아니라
 * 실행 결과가 그대로 흐르는 경로이므로, 도구 입력 요약보다 좁은 문을 지난다.
 */
export function summarizeToolResult(content: unknown, options: ChatEventMapOptions = {}): string {
  const text = readResultText(content);
  if (text === null) return "";
  const first = stripToolErrorWrapper(text).split("\n").map((line) => line.trim()).find((line) => line.length > 0);
  if (first === undefined) return "";
  const masked = maskSecrets(foldPathsUnlessFull(first.replace(/\s+/g, " ").trim(), options));
  return masked.length > MAX_TOOL_RESULT_CHARS ? `${masked.slice(0, MAX_TOOL_RESULT_CHARS - 1)}…` : masked;
}

/**
 * cwd·홈 정규화를 지나고도 남은 절대 경로를 표시형으로 접는다. 도구 결과는 실행 출력이 그대로
 * 흐르는 경로라 우리 두 접두 밖의 절대 경로가 원문으로 나갈 수 있다 — 실측에서 실패한 쓰기의
 * EACCES 메시지가 다른 사용자의 홈 경로를 실어 왔다. 원장의 경로 필드가 이미 쓰는 규칙과 같게
 * 마지막 두 조각만 남긴다.
 *
 * 두 벌로 훑는다. 먼저 따옴표로 감싼 경로를 통째로 — 공백이 든 경로는 실제 오류 메시지에서
 * 거의 언제나 이 모양이라(`can't open file '/a/My Project/x.py'`), 이것이 공백 문제의 현실적인
 * 답이다. 그다음 공백 없는 맨 경로를 POSIX·Windows 드라이브·UNC 세 형태로.
 *
 * 따옴표 없는 공백 경로는 의도적으로 건드리지 않는다: 산문과 경로를 가를 근거가 없어 공백을
 * 욕심내면 문장을 먹는다. 그런 경로도 앞 조각은 이 규칙에 잘려 나가므로 사용자 이름 같은
 * 식별 정보는 남지 않는다. URL(`scheme://…`)과 이미 정규화된 `./`·`~/`, 그리고 이미 접힌
 * `…/`는 어느 벌에서도 다시 잡지 않는다.
 */
/**
 * 맨 경로는 "무엇으로 시작하는가"가 아니라 "어디서 시작하는가"로 잡는다. 조각의 첫 글자를
 * 열거하면 `/équipe/…`나 `/사용자/…` 같은 비ASCII 경로가 통째로 빠져나가고, 문자 클래스를
 * 넓히는 싸움은 끝나지 않는다. 대신 경로는 경계에서만 시작할 수 있게 한다 — 문자열 처음,
 * 공백, 따옴표, 여는 괄호, `=` 뒤. 그러면 URL(`scheme://…`), 이미 접힌 `…/`, 정규화된
 * `./`·`~/`, 그리고 `읽기/쓰기`·`and/or` 같은 산문 속 슬래시는 어느 것도 경계가 아니라
 * 저절로 걸러진다.
 */
const QUOTED_ABSOLUTE_PATH = /(['"`])((?:[A-Za-z]:[\\/]|\\\\|\/)[^'"`\n]*)\1/g;
const BARE_ABSOLUTE_PATH = /(?<![^\s'"`([{=])(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s'"`,;:()[\]<>]+/g;
// 코드 발췌에는 /api/v1/x, /** 주석, 정규식, JSX 닫는 태그가 나올 수 있다.
// 코드 안에서는 파일시스템 루트 모양만 접고 자유 출력에는 기존 규칙을 쓴다.
const CODE_FILE_ROOT = /^\/(?:Users|home|private|var|tmp|Volumes|mnt|media|root|workspace|workspaces|srv|data|opt|usr|Applications|Library|System|etc|dev|proc|run|storage)(?:\/|$)/;

function abbreviateAbsolutePaths(value: string, inCode = false): string {
  const fold = (path: string) => !inCode || /^[A-Za-z]:[\\/]|^\\\\/.test(path) || CODE_FILE_ROOT.test(path) ? foldPath(path) : path;
  return value
    // uds 배송 좌표는 일반 절대 경로 정규식을 빠져나간다. 공개 문면에서 가리고 별도의 Objective id로 해석한다.
    .replace(/\buds:\/[^\s"'<>]+/gu, "uds:…")
    .replace(QUOTED_ABSOLUTE_PATH, (_match, quote: string, path: string) => `${quote}${fold(path)}${quote}`)
    .replace(BARE_ABSOLUTE_PATH, (match) => fold(match));
}

function foldPath(path: string): string {
  const segments = path.split(/[\\/]/).filter((segment) => segment.length > 0 && !/^[A-Za-z]:$/.test(segment));
  if (segments.length < 2) return path;
  return `…/${segments.slice(-2).join("/")}`;
}

/**
 * 세션 간 메시지 도구가 **실패를 본문으로 말했는가**. `is_error` 없이 `{"success":false}` 하나로
 * 돌아오는 거절이 있어(상대가 없거나 이름이 중복인 경로) 그 모양만 따로 읽는다. 거절이면 영수증의
 * `message`·`error` 낱말(없으면 빈 문자열)을, 아니면 null 을 돌려준다. 읽을 수 없는 본문은 실패로
 * 보지 않는다 — 성공한 전달을 침묵시키는 쪽이 더 나쁜 오류다.
 */
export function sessionMessageRefusal(content: unknown): string | null {
  const texts = typeof content === "string" ? [content]
    : Array.isArray(content)
      ? (content as readonly TranscriptContentBlock[]).flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [part.text] : [])
      : [];
  for (const text of texts) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || (parsed as { readonly success?: unknown }).success !== false) continue;
      const fields = parsed as Record<string, unknown>;
      return [fields.message, fields.error].find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim() ?? "";
    } catch {
      // JSON이 아닌 결과 본문은 판정 근거가 없다.
    }
  }
  return null;
}

function readResultText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content as readonly TranscriptContentBlock[]) {
    if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

/**
 * 눈에 띄는 자격 증명 모양을 가린다. 완전한 비밀 탐지가 아니라, 실행 출력이 그대로 흐르는
 * 경로에서 가장 흔한 토큰 모양이 원문으로 남지 않게 하는 최소 방어다.
 */
export function maskSecrets(value: string): string {
  return value
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, "$1-…")
    .replace(/\b(gh[pousr]|xox[baprs])_[A-Za-z0-9_-]{16,}/g, "$1_…")
    .replace(/\bAKIA[0-9A-Z]{12,}/g, "AKIA…")
    .replace(/\b(?:Bearer|Authorization:)\s+[A-Za-z0-9._~+/=-]{16,}/gi, "Bearer …")
    .replace(/\beyJ[A-Za-z0-9._-]{24,}/g, "eyJ…");
}

/**
 * 쓰기 계열 도구의 입력에서 변경 한 건을 접는다. 파일 본문은 싣지 않고 줄 수만 센다 —
 * "무엇이 얼마나 바뀌었는가"는 좌표이지 내용이 아니다.
 */
function changeFromToolInput(name: string, input: unknown, options: ChatEventMapOptions = {}): AgentChatChange | null {
  if (!WRITE_TOOLS.has(name)) return null;
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const raw = PATH_KEYS
    .map((key) => record[key])
    .find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? null;
  if (raw === null) return null;
  const file = displayPath(raw.trim(), options.cwd);
  if (name === "Write") {
    return { file, added: 0, removed: 0, written: lineCount(record.content) };
  }
  if (name === "Edit") {
    return { file, added: lineCount(record.new_string), removed: lineCount(record.old_string) };
  }
  if (name === "MultiEdit") {
    let added = 0;
    let removed = 0;
    const edits = Array.isArray(record.edits) ? record.edits : [];
    for (const edit of edits) {
      if (!edit || typeof edit !== "object") continue;
      const entry = edit as Record<string, unknown>;
      added += lineCount(entry.new_string);
      removed += lineCount(entry.old_string);
    }
    return { file, added, removed };
  }
  // NotebookEdit는 셀 단위라 줄 수를 세지 않는다 — 파일이 바뀌었다는 사실만 장부에 올린다.
  return { file, added: 0, removed: 0 };
}

function lineCount(value: unknown): number {
  if (typeof value !== "string" || value.length === 0) return 0;
  return value.replace(/\n$/, "").split("\n").length;
}

/** 도구 입력의 경로 좌표가 Objective cwd 밖을 가리키는지. 좌표가 없으면 false다. */
function pathIsOutsideCwd(input: unknown, cwd: string | undefined): boolean {
  if (!cwd || !input || typeof input !== "object" || Array.isArray(input)) return false;
  const record = input as Record<string, unknown>;
  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value !== "string" || value.trim().length === 0) continue;
    const normalized = resolveDotSegments(value.trim().replace(/\\/g, "/"));
    if (!normalized.startsWith("/") && !/^[A-Za-z]:\//.test(normalized)) return false;
    const root = resolveDotSegments(cwd.replace(/\\/g, "/")).replace(/\/+$/, "");
    if (root.length <= 1) return false;
    return normalized !== root && !normalized.startsWith(`${root}/`);
  }
  return false;
}

/**
 * `.`·`..`를 접은 뒤에 경로를 비교한다. 문자열 접두만 보면 `/repo/../etc/passwd`가 `/repo/`로
 * 시작한다는 이유로 Theater 안쪽이 되는데, 도구는 밖에 쓴다 — 경계 표식이 지켜야 할 바로 그
 * 경우에 침묵하게 된다. 표시형(displayPath)과 판정(pathIsOutsideCwd)이 같은 함수를 써야
 * 원장의 경로와 그 표식이 서로 다른 사실을 말하지 않는다.
 */
function resolveDotSegments(path: string): string {
  if (!path.includes("./") && !path.endsWith("/.") && !path.endsWith("/..")) return path;
  const parts = path.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === ".") continue;
    if (part === "..") {
      // 루트를 나타내는 선두의 빈 조각은 남긴다 — 그것이 절대 경로라는 사실이다.
      if (out.length > 1 || (out.length === 1 && out[0] !== "")) out.pop();
      continue;
    }
    out.push(part);
  }
  const joined = out.join("/");
  return joined.length > 0 ? joined : "/";
}

/**
 * 자유 텍스트 요약(command·prompt 등) 안의 경로 토큰을 표시형으로 정규화한다: Objective cwd
 * 접두는 `.`으로, 홈 디렉터리 접두는 `~`로 바꾼다. 셸 관용 표기라 의미를 해치지 않으면서
 * 작업공간·홈 절대 경로가 브라우저 스트림에 원문으로 실리지 않게 한다.
 */
function normalizePathTokens(value: string, cwd: string | undefined): string {
  let result = value;
  if (cwd) {
    const root = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    if (root.length > 1) result = result.split(root).join(".");
  }
  const home = homedir().replace(/\\/g, "/").replace(/\/+$/, "");
  if (home.length > 1) result = result.split(home).join("~");
  return result;
}

/**
 * 절대 경로를 브라우저 표시형으로 옮긴다: Objective cwd 안이면 상대 경로, 밖이면 마지막 두
 * 조각만 남긴 축약형이다. 상대 경로는 이미 안전하므로 그대로 둔다.
 */
function displayPath(value: string, cwd: string | undefined): string {
  const normalized = resolveDotSegments(value.replace(/\\/g, "/"));
  if (!normalized.startsWith("/") && !/^[A-Za-z]:\//.test(normalized)) return value;
  if (cwd) {
    const root = resolveDotSegments(cwd.replace(/\\/g, "/")).replace(/\/+$/, "");
    if (normalized === root) return ".";
    if (normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1);
  }
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  return `…/${segments.slice(-2).join("/")}`;
}

function capText(text: string): string {
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}…` : text;
}
