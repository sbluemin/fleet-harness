/**
 * 서버 chat-stream 이벤트의 브라우저 쪽 어휘와 해석기.
 *
 * 서버 모듈(server/agent-api/chat-events.ts)과 같은 union을 손으로 복제한다 — 클라이언트
 * 번들이 서버 디렉터리를 import하면 Node 의존이 딸려 들어온다. 두 정의의 일치는
 * tests/agent-chat-events.test.ts가 못 박는다.
 */

import { normalizeComposerQuote, type ComposerQuote } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import type { ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { ConsoleActionInput } from "@fleet-console/protocol/features/execution/shared/control";
import {
  CONTEXT_ROW_ORIGIN_KINDS,
  CONTEXT_ROW_ORIGINS,
  contextSources,
  type ContextSources,
  type ContextRowOrigin,
  type ContextRowOriginKind,
} from "@fleet-console/protocol/features/workspace/shared/context-origin";

/** 쓰기 계열 도구가 남긴 파일 변경 — 서버가 도구 입력에서 접어 보낸다. */
export interface AgentChatChange {
  readonly file: string;
  readonly added: number;
  readonly removed: number;
  readonly written?: number;
}

export interface AgentChatQuestionOption {
  readonly label: string;
  readonly description: string;
}

export interface AgentChatQuestion {
  readonly header: string;
  readonly question: string;
  readonly multiSelect: boolean;
  readonly options: readonly AgentChatQuestionOption[];
}

export type AgentChatAskForm = "question" | "plan";
export type AgentChatAskOutcome = "answered" | "dismissed" | "approved" | "revised";

/** 사람이 아닌 발화자 — 플러그인·다른 Objective 가 보낸·답한 것. 제목만 온다. */
export type AgentChatOrigin = { readonly kind: "objectiveRecord"; readonly objectiveId: string; readonly title: string; readonly roster?: true } | { readonly kind: "plugin"; readonly pluginId: string; readonly label?: string; readonly humanInput?: ConsoleActionInput["humanInput"] };
export function readChatOrigin(value: unknown): AgentChatOrigin | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "objectiveRecord" && typeof record.objectiveId === "string") return { kind: "objectiveRecord", objectiveId: record.objectiveId, title: typeof record.title === "string" ? record.title : record.objectiveId, ...(record.roster === true ? { roster: true as const } : {}) };
  if (record.kind === "plugin" && typeof record.pluginId === "string") {
    const input = record.humanInput as ConsoleActionInput["humanInput"];
    const valid = input && typeof input.id === "string" && /^[0-9a-f-]{36}$/i.test(input.id)
      && (input.targetObjectiveId === undefined || (typeof input.targetObjectiveId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(input.targetObjectiveId)));
    const act = valid && (input.act === "start" || input.act === "plan" || input.act === "steer") ? input.act : undefined;
    return { kind: "plugin", pluginId: record.pluginId, ...(valid ? { humanInput: { id: input.id, ...(input.targetObjectiveId ? { targetObjectiveId: input.targetObjectiveId } : {}), ...(input.copy === true ? { copy: true } : {}), ...(act ? { act } : {}), ...(input.author === "commodore" ? { author: "commodore" as const } : {}) } } : {}) };
  }
  return undefined;
}
export function chatOriginLabel(origin: AgentChatOrigin): string { return origin.kind === "objectiveRecord" ? origin.title : origin.pluginId; }

/**
 * 사용자가 함께 보낸 이미지 하나. 브라우저가 쥐는 것은 미리보기 라우트의 좌표뿐이다 — 호스트
 * 경로는 서버에 남는다. `lapsed`는 바이트가 이미 회수된 자리이며, 지난 프로세스의 재생이 여기로 온다.
 */
export type AgentChatAttachment = { readonly id: string } | { readonly preview: { readonly id: string; readonly url: string } } | { readonly lapsed: true } | { readonly reference: string } | { readonly quote: ComposerQuote };

function readChatAttachments(value: unknown): readonly AgentChatAttachment[] {
  if (!Array.isArray(value)) return [];
  const attachments: AgentChatAttachment[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id === "string" && record.id.length > 0) attachments.push({ id: record.id });
    else if (record.preview && typeof record.preview === "object") {
      const preview = record.preview as Record<string, unknown>;
      if (typeof preview.id === "string" && preview.id.length > 0 && typeof preview.url === "string") attachments.push({ preview: { id: preview.id, url: preview.url } });
    }
    else if (record.lapsed === true) attachments.push({ lapsed: true });
    else if (typeof record.reference === "string" && record.reference.length > 0) attachments.push({ reference: record.reference });
    else if (record.quote !== undefined) {
      const quote = normalizeComposerQuote(record.quote);
      if (quote) attachments.push({ quote });
    }
  }
  return attachments;
}

/** 원장에 선 카드 하나. settled가 붙으면 접힌 줄로 바뀐다. */
export interface AgentChatAsk {
  readonly id: string;
  readonly form: AgentChatAskForm;
  readonly questions: readonly AgentChatQuestion[];
  readonly plan?: string;
  /** 계획이 잘렸다 — 보여 주지 못한 단계가 있으므로 카드는 승인을 열지 않는다. */
  readonly truncated?: true;
  readonly outcome?: AgentChatAskOutcome;
  readonly answers?: readonly { readonly header: string; readonly value: string }[];
  readonly by?: AgentChatOrigin;
}

/** 턴보다 오래 사는 작업의 종류. 서버 모듈의 같은 이름과 한 벌이다. */
export type AgentChatJobKind = "agent" | "shell" | "workflow" | "other";

/** 잡의 결말. `stopped`는 실패가 아니라 끝나기 전에 거둬진 것이다. */
export type AgentChatJobStatus = "completed" | "failed" | "stopped";

export interface AgentChatJobAgent {
  readonly label: string;
  readonly model?: string;
  readonly state: string;
  readonly tokens?: number;
  readonly tools?: number;
  readonly durationMs?: number;
  readonly result?: string;
}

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
  /** 사람이 읽는 묶음 표시명. */
  readonly groupLabel?: string;
}

export type AgentChatStreamEvent =
  | { readonly kind: "replay-start" }
  /** 접속 시점의 snapshot이 모두 도착했다. 이 앞의 live opener는 복원이지 새 도착이 아니다. */
  | { readonly kind: "snapshot-end"; readonly turns: number }
  /**
   * 측정된 문맥 창 내역. control 채널만이 카테고리 분해를 알고, 그 왕복은 30초쯤 걸린다(실측).
   * `asOf`가 그 값이 언제의 것인지 말한다 — 부재는 `"start"`이며 옛 저널의 뜻이기도 하다.
   */
  | ContextSources & {
      readonly kind: "context";
      /** 실제로 쓰인 몫의 합. 예약분과 남은 자리는 여기 들어가지 않는다. */
      readonly total: number;
      readonly max: number;
      /** 자동 압축을 위해 미리 비워 둔 자리. 쓴 것이 아니지만 쓸 수도 없다. */
      readonly reserved?: number;
      readonly compactAt?: number;
      readonly slices: readonly AgentChatContextSlice[];
      readonly memoryFiles?: readonly AgentChatContextSlice[];
      readonly mcpTools?: readonly AgentChatContextSlice[];
      readonly skills?: readonly AgentChatContextSlice[];
      readonly asOf?: "start" | "end";
    }
  /** 라이브 전용 총량 — 저널에 실리지 않는다. 내역은 없다(control 채널만 그것을 안다). */
  | { readonly kind: "context-live"; readonly total: number; readonly max: number }
  | { readonly kind: "replay-end"; readonly turns: number }
  /** `undelivered`는 플러그인 기록(SDK 채팅 기록)만 싣는다 — 세션에 닿지 못한 사람의 말. 서버 스트림은 싣지 않는다. */
  /** `references`도 플러그인 기록만 싣는다 — 사람이 문면 속에 둔 참조(SDK `ConversationReference`). */
  | { readonly kind: "dispatch"; readonly text: string; readonly queueId?: string; readonly format?: "markdown"; readonly references?: readonly ConversationReference[]; readonly attachments?: readonly AgentChatAttachment[]; readonly at?: number; readonly by?: AgentChatOrigin; readonly undelivered?: true }
  /** 도는 턴이 사용자의 말 하나를 집어갔다 — 새 턴을 열지 않고 그 턴 안에 선다. */
  | { readonly kind: "turn-inject"; readonly text: string; readonly queueId?: string; readonly format?: "markdown"; readonly references?: readonly ConversationReference[]; readonly attachments?: readonly AgentChatAttachment[]; readonly at?: number; readonly by?: AgentChatOrigin }
  /**
   * 다른 세션이 이 세션에 보낸 메시지. 서버가 보낸 쪽의 성공한 도구 호출을 관측해 확정한다 —
   * `from`은 서버가 확정한 보낸 세션 이름, `text`는 서버가 가리고 자른 본문이다. `id`는 중복 없는 좌표다.
   */
  | { readonly kind: "received"; readonly id: string; readonly from: string; readonly senderObjectiveId?: string; readonly text: string; readonly inTurn: boolean; readonly at?: number }
  /** 자식이 문맥을 비웠다. 서버가 저널을 비우고 `cleared`를 내므로 화면은 이것을 그리지 않는다. */
  | { readonly kind: "reset"; readonly at?: number }
  /** 이 세션의 기록을 비웠다 — 화면의 원장도 함께 비운다. */
  | { readonly kind: "cleared"; readonly at?: number }
  /** 정비 명령 하나가 시작했다. 턴이 아니므로 사고를 그리지 않는다. */
  | { readonly kind: "command"; readonly name: string; readonly at?: number }
  /** `inTurn`은 정비 줄 밖에서 자식이 스스로 압축할 때만 실린다 — 그 순간 대화 턴이 열려 있었는가. */
  | { readonly kind: "command-progress"; readonly phase: "compacting"; readonly inTurn?: boolean }
  | {
      readonly kind: "command-end";
      readonly ok: boolean;
      readonly summary?: string;
      readonly compact?: AgentChatCompact;
      readonly inTurn?: boolean;
    }
  | { readonly kind: "turn-start"; readonly at?: number }
  /** 모델 요청 시작 신호 (message_start, api_retry). 라이브 전용이며 저널에 실리지 않는다. */
  | { readonly kind: "request-start" }
  | { readonly kind: "text"; readonly text: string }
  /** 라이브 전용 글자 단위 델타 — 저널에는 실리지 않으며, 완성 text 이벤트가 정정 앵커다. */
  | { readonly kind: "text-delta"; readonly text: string }
  /** 라이브 전용 — 인자 JSON이 끝나기 전에 도착하는 도구 이름. 완성 tool 이벤트가 좌표를 채운다. */
  | { readonly kind: "tool-start"; readonly id: string; readonly name: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly detail: string;
      readonly toolDetail?: AgentChatToolDetail;
      readonly id?: string;
      readonly outside?: boolean;
      readonly change?: AgentChatChange;
      /** 플러그인 기록만 싣는다 — `detail` 속 참조(SDK `ConversationReference`). 줄은 그 이름을 글자 단추로 세운다. */
      readonly references?: readonly ConversationReference[];
    }
  | { readonly kind: "tool-result"; readonly id: string; readonly ok: boolean; readonly summary: string; readonly toolDetail?: AgentChatToolDetail; readonly recipientObjectiveId?: string }
  /** 모델이 멈춰 서서 사용자를 기다린다. 저널에 남으므로 재접속해도 같은 카드가 다시 선다. */
  | {
      readonly kind: "ask";
      readonly id: string;
      readonly form: AgentChatAskForm;
      readonly questions?: readonly AgentChatQuestion[];
      readonly plan?: string;
      readonly truncated?: true;
    }
  | {
      readonly kind: "ask-settled";
      readonly id: string;
      readonly outcome: AgentChatAskOutcome;
      readonly answers?: readonly { readonly header: string; readonly value: string }[];
      readonly by?: AgentChatOrigin;
    }
  /** answer는 SDK result가 말한 최종 응답 텍스트 — 마지막 text의 Answer 승격에 대한 서버 권위. */
  | { readonly kind: "turn-end"; readonly ok: boolean; readonly durationMs?: number; readonly answer?: string; readonly stopped?: boolean; readonly modelRefusal?: string }
  | {
      readonly kind: "job";
      readonly id: string;
      readonly jobKind: AgentChatJobKind;
      readonly title: string;
      readonly toolUseId?: string;
      readonly who?: string;
      readonly at?: number;
    }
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
  | {
      readonly kind: "job-end";
      readonly id: string;
      /** 없으면 끝났다는 사실만 아는 것이다 — 알아보지 못한 결말에 성공을 적지 않는다. */
      readonly status?: AgentChatJobStatus;
      readonly summary?: string;
      readonly tokens?: number;
      readonly tools?: number;
      readonly durationMs?: number;
    }
  | { readonly kind: "jobs"; readonly ids: readonly string[] }
  /** 아직 시작하지 않은 예약 지시의 전량 — `jobs`와 같은 REPLACE 시맨틱이고 라이브 전용이다. */
  | { readonly kind: "queue"; readonly entries: readonly AgentChatQueueEntry[]; readonly receipt?: { readonly clientSendId: string; readonly entryId: string } }
  /** 채팅 중 바꾼 모델·강도가 자식에 적용됐다. `effort`는 런치 어휘다(`null`은 모델 기본). */
  | {
      readonly kind: "coordinates";
      readonly model: string;
      readonly effort: string | null;
      readonly from: AgentChatCoordinatePair;
      readonly at?: number;
    }
  /** 턴이 닫히면 적용될 예약 — REPLACE 시맨틱이며 `null`은 예약이 없다. */
  | { readonly kind: "coordinates-pending"; readonly pending: AgentChatCoordinatePair | null }
  | { readonly kind: "error"; readonly code: string };

/** 모델과 강도 한 쌍. 강도는 런치 어휘이고 `null`은 모델 기본이다. */
export interface AgentChatCoordinatePair {
  readonly model: string;
  readonly effort: string | null;
}

/** 예약된 지시 하나. 취소는 이 좌표로만 닿는다. */
export interface AgentChatQueueEntry {
  readonly id: string;
  readonly text: string;
  /** 함께 예약된 첨부 수. 문면 없이 첨부만 보낸 예약은 칩이 이 수로 선다. */
  readonly attachments?: number;
  /** 대신 보낸 발신자 — 플러그인 출처면 칩이 원장 줄과 같은 출처 표식으로 선다. */
  readonly by?: AgentChatOrigin;
}

/**
 * 사람이 보낸 예약인가. 플러그인이 혼자 넣은 지시와 다른 Objective·사령관이 보낸 말은
 * 대화에 사용자 말로 세우지 않는다 — 그 말은 처리가 시작될 때 출처 줄로 선다.
 */
export function isPersonQueueEntry(entry: AgentChatQueueEntry): boolean {
  if (entry.text.trim().length === 0 && !entry.attachments) return false;
  const by = entry.by;
  if (!by) return true;
  return by.kind === "plugin" && !!by.humanInput && by.humanInput.author !== "commodore";
}

export interface AgentChatJournalEvent {
  readonly seq: number;
  /** 서버 원장에 선 시각. 옛 서버의 부재는 스토어가 수신 시각으로 보완한다. */
  readonly at?: number;
  readonly event: AgentChatStreamEvent;
}

export function readChatJournalEvent(raw: string): AgentChatJournalEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const entry = parsed as { readonly seq?: unknown; readonly at?: unknown; readonly event?: unknown };
  if (typeof entry.seq !== "number" || !entry.event || typeof entry.event !== "object") return null;
  const at = typeof entry.at === "number" && Number.isFinite(entry.at) ? entry.at : undefined;
  const journal = at === undefined ? { seq: entry.seq } : { seq: entry.seq, at };
  const event = entry.event as { readonly kind?: unknown } & Record<string, unknown>;
  switch (event.kind) {
    case "replay-start":
      return { ...journal, event: { kind: "replay-start" } };
    case "snapshot-end":
      return { ...journal, event: { kind: "snapshot-end", turns: numberOr(event.turns, 0) } };
    case "context": {
      // 총량과 창 크기가 없으면 그릴 수 있는 것이 없다. 0짜리 미터는 사실이 아니라 빈칸이다.
      if (typeof event.total !== "number" || typeof event.max !== "number" || event.max <= 0) return null;
      return {
        ...journal,
        event: {
          kind: "context",
          total: event.total,
          max: event.max,
          ...(typeof event.reserved === "number" ? { reserved: event.reserved } : {}),
          ...(typeof event.compactAt === "number" ? { compactAt: event.compactAt } : {}),
          ...contextSources({ totalSource: event.totalSource, breakdownSource: event.breakdownSource }),
          slices: readContextSlices(event.slices),
          ...(Array.isArray(event.memoryFiles) ? { memoryFiles: readContextSlices(event.memoryFiles) } : {}),
          ...(Array.isArray(event.mcpTools) ? { mcpTools: readContextSlices(event.mcpTools) } : {}),
          ...(Array.isArray(event.skills) ? { skills: readContextSlices(event.skills) } : {}),
          // 모르는 값은 부재와 같이 다룬다 — 그것이 옛 저널의 뜻이고, 새 값이 들어오더라도
          // 총량을 권위로 삼는 쪽(`"end"`)으로 오해되지 않는다.
          ...(event.asOf === "end" ? { asOf: "end" as const } : {}),
        },
      };
    }
    case "context-live": {
      if (typeof event.total !== "number" || typeof event.max !== "number" || event.max <= 0) return null;
      return { ...journal, event: { kind: "context-live", total: event.total, max: event.max } };
    }
    case "replay-end":
      return { ...journal, event: { kind: "replay-end", turns: numberOr(event.turns, 0) } };
    case "dispatch":
    case "turn-inject": {
      if (typeof event.text !== "string") return null;
      const attachments = readChatAttachments(event.attachments);
      const by = readChatOrigin(event.by);
      return { ...journal, event: {
        kind: event.kind,
        text: event.text,
        ...(typeof event.queueId === "string" ? { queueId: event.queueId } : {}),
        ...(event.format === "markdown" ? { format: "markdown" as const } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...atField(event.at),
        ...(by ? { by } : {}),
      } };
    }
    case "received":
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      if (typeof event.from !== "string" || event.from.length === 0) return null;
      if (typeof event.text !== "string") return null;
      return { ...journal, event: { kind: "received", id: event.id, from: event.from, ...(typeof event.senderObjectiveId === "string" && event.senderObjectiveId ? { senderObjectiveId: event.senderObjectiveId } : {}), text: event.text, inTurn: event.inTurn === true, ...atField(event.at) } };
    case "reset":
      return { ...journal, event: { kind: "reset", ...atField(event.at) } };
    case "cleared":
      return { ...journal, event: { kind: "cleared", ...atField(event.at) } };
    case "command":
      if (typeof event.name !== "string" || event.name.length === 0) return null;
      return { ...journal, event: { kind: "command", name: event.name, ...atField(event.at) } };
    case "command-progress":
      if (event.phase !== "compacting") return null;
      return { ...journal, event: { kind: "command-progress", phase: "compacting", ...(typeof event.inTurn === "boolean" ? { inTurn: event.inTurn } : {}) } };
    case "command-end": {
      const compact = event.compact;
      const readCompact = (): AgentChatCompact | null => {
        if (!compact || typeof compact !== "object") return null;
        const row = compact as Record<string, unknown>;
        if (typeof row.before !== "number") return null;
        return {
          before: row.before,
          ...(typeof row.after === "number" ? { after: row.after } : {}),
          ...(typeof row.durationMs === "number" ? { durationMs: row.durationMs } : {}),
          ...(row.trigger === "auto" || row.trigger === "manual" ? { trigger: row.trigger } : {}),
        };
      };
      const numbers = readCompact();
      return {
        ...journal,
        event: {
          kind: "command-end",
          ok: event.ok !== false,
          ...(typeof event.inTurn === "boolean" ? { inTurn: event.inTurn } : {}),
          ...(typeof event.summary === "string" && event.summary.length > 0 ? { summary: event.summary } : {}),
          ...(numbers ? { compact: numbers } : {}),
        },
      };
    }
    case "turn-start":
      return { ...journal, event: { kind: "turn-start", ...atField(event.at) } };
    case "text":
      if (typeof event.text !== "string") return null;
      return { ...journal, event: { kind: "text", text: event.text } };
    case "text-delta":
      if (typeof event.text !== "string") return null;
      return { ...journal, event: { kind: "text-delta", text: event.text } };
    case "tool-start":
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      if (typeof event.name !== "string" || event.name.length === 0) return null;
      return { ...journal, event: { kind: "tool-start", id: event.id, name: event.name } };
    case "tool":
      if (typeof event.name !== "string") return null;
      return {
        ...journal,
        event: {
          kind: "tool",
          name: event.name,
          detail: typeof event.detail === "string" ? event.detail : "",
          ...(typeof event.id === "string" && event.id.length > 0 ? { id: event.id } : {}),
          ...(event.outside === true ? { outside: true } : {}),
          ...(readChange(event.change) ? { change: readChange(event.change) as AgentChatChange } : {}),
          ...(readToolDetail(event.toolDetail) ? { toolDetail: readToolDetail(event.toolDetail) as AgentChatToolDetail } : {}),
        },
      };
    case "ask": {
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      if (event.form !== "question" && event.form !== "plan") return null;
      const questions = readQuestions(event.questions);
      const plan = typeof event.plan === "string" && event.plan.length > 0 ? event.plan : undefined;
      // 형태가 비면 카드가 아무것도 못 그린다 — 빈 카드를 세우느니 이벤트를 버린다.
      if (event.form === "question" ? questions.length === 0 : plan === undefined) return null;
      return {
        ...journal,
        event: {
          kind: "ask",
          id: event.id,
          form: event.form,
          ...(questions.length > 0 ? { questions } : {}),
          ...(plan !== undefined ? { plan } : {}),
          ...(event.truncated === true ? { truncated: true } : {}),
        },
      };
    }
    case "ask-settled": {
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      const outcome = event.outcome;
      if (outcome !== "answered" && outcome !== "dismissed" && outcome !== "approved" && outcome !== "revised") return null;
      const answers = Array.isArray(event.answers)
        ? event.answers.flatMap((raw) => {
          if (!raw || typeof raw !== "object") return [];
          const row = raw as { readonly header?: unknown; readonly value?: unknown };
          if (typeof row.header !== "string" || typeof row.value !== "string") return [];
          return [{ header: row.header, value: row.value }];
        })
        : [];
      return {
        ...journal,
        event: { kind: "ask-settled", id: event.id, outcome, ...(answers.length > 0 ? { answers } : {}), ...(readChatOrigin(event.by) ? { by: readChatOrigin(event.by) } : {}) },
      };
    }
    case "tool-result":
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      return {
        ...journal,
        event: {
          kind: "tool-result",
          id: event.id,
          ok: event.ok === true,
          summary: typeof event.summary === "string" ? event.summary : "",
          ...(typeof event.recipientObjectiveId === "string" && event.recipientObjectiveId ? { recipientObjectiveId: event.recipientObjectiveId } : {}),
          ...(readToolDetail(event.toolDetail) ? { toolDetail: readToolDetail(event.toolDetail) as AgentChatToolDetail } : {}),
        },
      };
    case "turn-end": {
      // 런타임이 가린 미지원 사유만 표시한다. 다른 실패의 원문은 채팅에 옮기지 않는다.
      const failure = event.failure as { error?: unknown; error_details?: unknown } | undefined;
      const modelRefusal = event.ok === false && failure?.error === "model_unsupported" && typeof failure.error_details === "string"
        ? failure.error_details.trim().slice(0, 2_000) : "";
      return {
        ...journal,
        event: {
          kind: "turn-end",
          ...(modelRefusal ? { modelRefusal } : {}),
          ok: event.ok === true,
          ...(typeof event.durationMs === "number" && Number.isFinite(event.durationMs) ? { durationMs: event.durationMs } : {}),
          ...(typeof event.answer === "string" && event.answer.length > 0 ? { answer: event.answer } : {}),
          ...(event.stopped === true ? { stopped: true } : {}),
        },
      };
    }
    case "job": {
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      if (typeof event.title !== "string") return null;
      return {
        ...journal,
        event: {
          kind: "job",
          id: event.id,
          jobKind: readJobKind(event.jobKind),
          title: event.title,
          ...(typeof event.toolUseId === "string" && event.toolUseId.length > 0 ? { toolUseId: event.toolUseId } : {}),
          ...(typeof event.who === "string" && event.who.length > 0 ? { who: event.who } : {}),
          ...atField(event.at),
        },
      };
    }
    case "job-progress": {
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      return {
        ...journal,
        event: {
          kind: "job-progress",
          id: event.id,
          ...(typeof event.note === "string" && event.note.length > 0 ? { note: event.note } : {}),
          ...countField("tokens", event.tokens),
          ...countField("tools", event.tools),
          ...countField("durationMs", event.durationMs),
          ...(typeof event.lastTool === "string" && event.lastTool.length > 0 ? { lastTool: event.lastTool } : {}),
          ...(Array.isArray(event.stages) ? { stages: readStages(event.stages) } : {}),
        },
      };
    }
    case "job-end": {
      if (typeof event.id !== "string" || event.id.length === 0) return null;
      return {
        ...journal,
        event: {
          kind: "job-end",
          id: event.id,
          ...(event.status === "completed" || event.status === "failed" || event.status === "stopped"
            ? { status: event.status }
            : {}),
          ...(typeof event.summary === "string" && event.summary.length > 0 ? { summary: event.summary } : {}),
          ...countField("tokens", event.tokens),
          ...countField("tools", event.tools),
          ...countField("durationMs", event.durationMs),
        },
      };
    }
    case "jobs": {
      if (!Array.isArray(event.ids)) return null;
      return {
        ...journal,
        event: { kind: "jobs", ids: event.ids.filter((id): id is string => typeof id === "string" && id.length > 0) },
      };
    }
    case "queue": {
      if (!Array.isArray(event.entries)) return null;
      const entries: AgentChatQueueEntry[] = [];
      for (const raw of event.entries) {
        if (!raw || typeof raw !== "object") continue;
        const candidate = raw as { readonly id?: unknown; readonly text?: unknown; readonly attachments?: unknown; readonly by?: unknown };
        if (typeof candidate.id !== "string" || candidate.id.length === 0) continue;
        if (typeof candidate.text !== "string") continue;
        const by = readChatOrigin(candidate.by);
        const attachments = typeof candidate.attachments === "number" && Number.isInteger(candidate.attachments) && candidate.attachments > 0 ? candidate.attachments : undefined;
        entries.push({ id: candidate.id, text: candidate.text, ...(attachments ? { attachments } : {}), ...(by ? { by } : {}) });
      }
      const echo = event.receipt as { clientSendId?: unknown; entryId?: unknown } | undefined;
      const receipt = typeof echo?.clientSendId === "string" && typeof echo.entryId === "string"
        ? { clientSendId: echo.clientSendId, entryId: echo.entryId } : undefined;
      return { ...journal, event: { kind: "queue", entries, ...(receipt ? { receipt } : {}) } };
    }
    case "coordinates": {
      const to = readCoordinatePair(event);
      const from = readCoordinatePair(event.from);
      if (!to || !from) return null;
      return { ...journal, event: { kind: "coordinates", ...to, from, ...atField(event.at) } };
    }
    case "coordinates-pending": {
      if (event.pending === null) return { ...journal, event: { kind: "coordinates-pending", pending: null } };
      const pending = readCoordinatePair(event.pending);
      return pending ? { ...journal, event: { kind: "coordinates-pending", pending } } : null;
    }
    case "error":
      if (typeof event.code !== "string") return null;
      return { ...journal, event: { kind: "error", code: event.code } };
    default:
      return null;
  }
}

function readCoordinatePair(value: unknown): AgentChatCoordinatePair | null {
  if (!value || typeof value !== "object") return null;
  const pair = value as { readonly model?: unknown; readonly effort?: unknown };
  if (typeof pair.model !== "string" || pair.model.length === 0) return null;
  return { model: pair.model, effort: typeof pair.effort === "string" && pair.effort.length > 0 ? pair.effort : null };
}

function readQuestions(value: unknown): readonly AgentChatQuestion[] {
  if (!Array.isArray(value)) return [];
  const questions: AgentChatQuestion[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.question !== "string" || entry.question.length === 0) continue;
    if (typeof entry.header !== "string" || entry.header.length === 0) continue;
    const options: AgentChatQuestionOption[] = [];
    if (Array.isArray(entry.options)) {
      for (const rawOption of entry.options) {
        if (!rawOption || typeof rawOption !== "object") continue;
        const option = rawOption as Record<string, unknown>;
        if (typeof option.label !== "string" || option.label.length === 0) continue;
        options.push({
          label: option.label,
          description: typeof option.description === "string" ? option.description : "",
        });
      }
    }
    if (options.length === 0) continue;
    questions.push({
      header: entry.header,
      question: entry.question,
      multiSelect: entry.multiSelect === true,
      options,
    });
  }
  return questions;
}

function readJobKind(value: unknown): AgentChatJobKind {
  return value === "agent" || value === "shell" || value === "workflow" ? value : "other";
}

function countField<K extends string>(key: K, value: unknown): Record<K, number> | Record<string, never> {
  return typeof value === "number" && Number.isFinite(value) ? ({ [key]: value } as Record<K, number>) : {};
}

function readStages(value: readonly unknown[]): readonly AgentChatJobStage[] {
  const stages: AgentChatJobStage[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const stage = raw as { readonly title?: unknown; readonly agents?: unknown };
    if (typeof stage.title !== "string") continue;
    const agents: AgentChatJobAgent[] = [];
    if (Array.isArray(stage.agents)) {
      for (const rawAgent of stage.agents) {
        if (!rawAgent || typeof rawAgent !== "object") continue;
        const agent = rawAgent as Record<string, unknown>;
        if (typeof agent.label !== "string") continue;
        agents.push({
          label: agent.label,
          ...(typeof agent.model === "string" && agent.model.length > 0 ? { model: agent.model } : {}),
          state: typeof agent.state === "string" ? agent.state : "unknown",
          ...countField("tokens", agent.tokens),
          ...countField("tools", agent.tools),
          ...countField("durationMs", agent.durationMs),
          ...(typeof agent.result === "string" && agent.result.length > 0 ? { result: agent.result } : {}),
        });
      }
    }
    stages.push({ title: stage.title, agents });
  }
  return stages;
}

const TOOL_DETAIL_KINDS = new Set(["command", "output", "read", "write", "before", "after", "message", "result"]);
function readToolDetail(value: unknown): AgentChatToolDetail | null {
  if (!value || typeof value !== "object" || !Array.isArray((value as { sections?: unknown }).sections)) return null;
  const sections = (value as { sections: unknown[] }).sections.slice(0, 42).flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const section = raw as Record<string, unknown>;
    if (typeof section.kind !== "string" || !TOOL_DETAIL_KINDS.has(section.kind) || typeof section.text !== "string") return [];
    return [{
      kind: section.kind as AgentChatToolDetail["sections"][number]["kind"],
      text: section.text.slice(0, 16 * 1024),
      ...(section.truncated === true ? { truncated: true } : {}),
      ...(typeof section.totalLines === "number" && Number.isFinite(section.totalLines) ? { totalLines: section.totalLines } : {}),
      ...(typeof section.firstLine === "number" && Number.isSafeInteger(section.firstLine) && section.firstLine > 0 ? { firstLine: section.firstLine } : {}),
      ...(section.masked === true ? { masked: true as const } : {}),
      ...(typeof section.pair === "number" && Number.isInteger(section.pair) ? { pair: section.pair } : {}),
    }];
  });
  return sections.length > 0 ? { sections } : null;
}

function readChange(value: unknown): AgentChatChange | null {
  if (!value || typeof value !== "object") return null;
  const change = value as { readonly file?: unknown; readonly added?: unknown; readonly removed?: unknown; readonly written?: unknown };
  if (typeof change.file !== "string" || change.file.length === 0) return null;
  return { file: change.file, added: numberOr(change.added, 0), removed: numberOr(change.removed, 0),
    ...(typeof change.written === "number" && Number.isFinite(change.written) && change.written >= 0 ? { written: change.written } : {}) };
}

/** 이름과 토큰 수가 갖춰진 항목만 남긴다. 이름 없는 조각은 미터에 자리를 차지할 자격이 없다. */
function readContextSlices(value: unknown): readonly AgentChatContextSlice[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row: unknown) => {
    const slice = row as {
      readonly name?: unknown;
      readonly tokens?: unknown;
      readonly server?: unknown;
      readonly source?: unknown;
      readonly plugin?: unknown;
      readonly origin?: unknown;
      readonly originKind?: unknown;
      readonly groupLabel?: unknown;
    };
    return typeof slice?.name === "string" && slice.name.length > 0 && typeof slice.tokens === "number"
      ? [{
          name: slice.name,
          tokens: slice.tokens,
          ...(typeof slice.server === "string" && slice.server.length > 0 ? { server: slice.server } : {}),
          ...(typeof slice.source === "string" && slice.source.length > 0 ? { source: slice.source } : {}),
          ...(typeof slice.plugin === "string" && slice.plugin.length > 0 ? { plugin: slice.plugin } : {}),
          ...(typeof slice.origin === "string" && CONTEXT_ROW_ORIGINS.has(slice.origin) ? { origin: slice.origin as ContextRowOrigin } : {}),
          ...(typeof slice.originKind === "string" && CONTEXT_ROW_ORIGIN_KINDS.has(slice.originKind) ? { originKind: slice.originKind as ContextRowOriginKind } : {}),
          ...(typeof slice.groupLabel === "string" && slice.groupLabel.length > 0 ? { groupLabel: slice.groupLabel } : {}),
        }]
      : [];
  });
}

function atField(value: unknown): { readonly at?: number } {
  return typeof value === "number" && Number.isFinite(value) ? { at: value } : {};
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

// ── 그룹핑: 평평한 이벤트 스트림 → 지휘 로그의 턴 구조 ────────────────────────

/** 스텝의 결말. running은 아직 돌아오지 않은 것이고, done은 결과 없이 턴이 닫힌 것이다. */
export type AgentChatStepState = "running" | "ok" | "fail" | "done";

export interface AgentChatToolDetail {
  readonly sections: readonly {
    readonly kind: "command" | "output" | "read" | "write" | "before" | "after" | "message" | "result";
    readonly text: string;
    readonly truncated?: boolean;
    readonly totalLines?: number;
    readonly firstLine?: number;
    readonly masked?: true;
    readonly pair?: number;
  }[];
}

export interface AgentChatTurnItem {
  /**
   * `thought`는 도구도 글자도 흐르지 않은 공백이 끝난 자리에 남는 흔적이다. 내용은 없고
   * 시간만 있다 — 생각 내용은 공개 출력 금지 불변식에 따라 클라이언트에 오지 않으므로, 이
   * 아이템이 나르는 것은 "그 사이 N초가 지났다"뿐이다. 서버 저널 시각으로 다시 계산되므로
   * 브라우저 재연결과 프로세스 재시작 뒤에도 같은 흔적이 복원된다.
   */
  /**
   * `inject`는 도는 턴이 도중에 집어간 사용자의 말이다. 턴을 여는 `dispatch`와 달리 이미
   * 돌던 턴 **안에** 서며, 그 자리가 곧 "여기서 방향이 바뀌었다"는 좌표다.
   */
  /**
   * `received`는 다른 세션이 보낸 메시지다. 도구 줄과 같은 한 줄로 서고 펼치면 본문이 보인다.
   * 도는 턴에 도착하면 그 턴의 스텝이고, 닫힌 뒤에 도착하면 다음 턴의 머리에 선다.
   */
  /**
   * `compact`는 도는 턴 안에서 자식이 스스로 문맥을 압축한 자리다. 일어난 순서 그대로 원장에
   * 서며, `compact`가 없으면 아직 압축 중이고 `failed`면 압축이 실패했다.
   */
  readonly type: "text" | "tool" | "ask" | "thought" | "inject" | "received" | "compact";
  /** type="compact"의 경계 숫자. */
  readonly compact?: AgentChatCompact;
  /** type="compact"가 실패로 끝났다. 요약된 것이 없으므로 경계가 아니다. */
  readonly failed?: true;
  /** type="thought"의 길이. */
  readonly durationMs?: number;
  /** type="ask"일 때의 카드. 대기 중이면 누를 수 있고, 결말이 붙으면 한 줄로 접힌다. */
  readonly ask?: AgentChatAsk;
  readonly text?: string;
  readonly name?: string;
  readonly detail?: string;
  readonly id?: string;
  readonly state?: AgentChatStepState;
  /** 라이브 화면에서 이 스텝이 처음 열린 수신 시각. 빠른 Shell의 시각 수명에만 쓰며 저널 계약은 아니다. */
  readonly startedAt?: number;
  /** 라이브 결과가 돌아온 수신 시각. 시작 시각과 함께 있을 때만 짧은 완료 이음매를 만든다. */
  readonly settledAt?: number;
  readonly result?: string;
  readonly toolDetail?: AgentChatToolDetail;
  readonly outside?: boolean;
  readonly change?: AgentChatChange;
  readonly queueId?: string;
  /** type="inject"의 문면 형식 — markdown 이면 본문을 마크다운으로 그린다. */
  readonly format?: "markdown";
  /** type="inject"가 함께 나른 이미지의 미리보기 좌표. */
  readonly attachments?: readonly AgentChatAttachment[];
  /** type="inject" 문면 속 참조 — 평문 본문의 그 자리에 토큰이 선다. type="tool"이면 `detail` 속 참조(플러그인 기록)다. */
  readonly references?: readonly ConversationReference[];
  /** type="inject"를 보낸 저자 — 사람이 아니면 실린다. */
  readonly by?: AgentChatOrigin;
  /** type="received"를 보낸 세션 이름 — 서버가 확정한 값이다. */
  readonly from?: string;
  /** type="inject"·"received"의 수신 시각. */
  readonly at?: number;
}

/** 압축이 실제로 그은 경계의 숫자 — 자식이 말한 값 그대로다. */
export interface AgentChatCompact {
  readonly before: number;
  readonly after?: number;
  readonly durationMs?: number;
  readonly trigger?: "auto" | "manual";
}

export interface AgentChatTurn {
  readonly dispatch: { readonly text: string; readonly queueId?: string; readonly format?: "markdown"; readonly references?: readonly ConversationReference[]; readonly attachments?: readonly AgentChatAttachment[]; readonly at?: number; readonly by?: AgentChatOrigin; readonly undelivered?: true } | null;
  readonly items: readonly AgentChatTurnItem[];
  /**
   * `stopped`가 `error`와 따로 있는 이유는 결말이 다르기 때문이다. 실패는 하려던 일이 안 된
   * 것이고 중지는 사용자가 그만두게 한 것이며, 후자에는 고칠 것이 없다 — 같은 자리에 두면
   * 자기가 누른 버튼의 결과를 고장으로 읽게 된다.
   */
  readonly state: "done" | "working" | "error" | "stopped";
  readonly durationMs?: number;
  readonly toolCount: number;
  /** 라이브 델타 누적 버퍼 — 완성 text 이벤트가 도착하면 비워지고 아이템으로 확정된다. */
  readonly draft: string;
  /** turn-end가 실어온 서버 권위의 최종 응답 텍스트. */
  readonly answer?: string;
  /** turn-start 시각 — 진행 중 elapsed 티커의 기준. */
  readonly startedAt?: number;
  /**
   * 지금 열려 있는 공백의 시작 — 도는 스텝도, 흐르는 글자도, 기다리는 질문도 없는 구간에
   * 들어선 시각. 다음 활동이 닫으면서 `thought` 아이템으로 남긴다. 라이브 이벤트의 수신
   * 시각(`receivedAt`)으로 움직인다. 라이브와 재생 모두 서버 저널의 같은 시간축을 쓴다.
   */
  readonly idleSince?: number;
  /**
   * 이 턴이 **시작될 때**의 문맥 총량. 이 턴이 더한 몫은 다음 턴의 같은 값과의 차이다.
   *
   * 턴마다 남는 이유는 그 값이 그 시점의 사실이기 때문이다 — 지금 총량 하나로는 어느 턴이
   * 문맥을 태웠는지 영영 알 수 없다. 스냅숏을 못 받은 턴은 이 값이 없고, 그때는 증가분을
   * 지어내지 않고 빈칸으로 둔다.
   */
  readonly contextBefore?: number;
  /**
   * 이 항목은 대화의 턴이 아니라 **정비 명령**이다. 있으면 원장은 턴 문법을 통째로 쓰지 않는다.
   *
   * 별도 목록이 아니라 턴 목록에 함께 사는 이유는 순서다 — 명령과 대화는 한 시간축 위에서
   * 일어나고, 두 목록으로 나누면 그 순서를 화면이 다시 맞춰야 한다.
   */
  readonly command?: {
    readonly name: string;
    /** 지금 지나는 단계. 압축만이 시간이 걸린다. */
    readonly phase?: "compacting";
    /** 자식이 돌려준 한 줄. */
    readonly summary?: string;
    /** 압축이 실제로 되찾은 문맥. */
    readonly compact?: AgentChatCompact;
    /**
     * 사람이 낸 명령이 아니라 자식이 스스로 한 압축의 결말이다 — 턴이 닫혀 있던 사이에 일어나
     * 어느 턴에도 담을 수 없었던 경우. 라벨이 `/compact`가 아니라 이 값을 말한다.
     */
    readonly trigger?: "auto" | "manual";
    /** 채팅 중 모델·강도를 바꾼 기록. 이 줄은 자식에게 간 명령이 아니라 Console이 적용한 결말이다. */
    readonly coordinates?: { readonly from: AgentChatCoordinatePair; readonly to: AgentChatCoordinatePair };
  };
}

/** 지금 문맥 창의 내역. 마지막으로 끝난 턴 시점의 값이다. */
export interface AgentChatContext extends ContextSources {
  /** 내역과 짝이 맞는 **측정된** 총량. 예약분과 남은 자리는 여기 들어가지 않는다. */
  readonly total: number;
  readonly max: number;
  /**
   * 지금 흐르고 있는 총량. 부재는 "이 턴이 아직 아무것도 더하지 않았다"가 아니라 "라이브 값이
   * 없다"이며, 그때 화면은 `total`을 쓴다. 내역은 여기에 없다 — 있는 것은 총량 하나뿐이다.
   */
  readonly liveTotal?: number;
  /** 자동 압축을 위해 미리 비워 둔 자리. */
  readonly reserved?: number;
  readonly compactAt?: number;
  readonly slices: readonly AgentChatContextSlice[];
  readonly memoryFiles: readonly AgentChatContextSlice[];
  readonly mcpTools: readonly AgentChatContextSlice[];
  readonly skills: readonly AgentChatContextSlice[];
}

/**
 * 턴보다 오래 사는 작업 하나. 원장의 턴 시계와 나란히 도는 두 번째 시계이며, 잡의 좌표는
 * `id`(SDK task_id) 하나다. `open`은 살아 있는지, `status`는 어떻게 끝났는지 — 둘은 다른
 * 축이다: 목록에서 빠졌는데 결말 보고가 오지 않은 잡은 끝났지만 **어떻게 끝났는지 모르는** 것이고,
 * 그 상태에 성공 표식을 붙이는 것이 이 표면이 고치려는 바로 그 거짓말이다.
 */
export interface AgentChatJob {
  readonly id: string;
  readonly kind: AgentChatJobKind;
  readonly title: string;
  readonly who?: string;
  readonly toolUseId?: string;
  readonly startedAt?: number;
  readonly open: boolean;
  readonly status?: AgentChatJobStatus;
  readonly summary?: string;
  readonly note?: string;
  readonly lastTool?: string;
  readonly tokens?: number;
  readonly tools?: number;
  readonly durationMs?: number;
  readonly stages: readonly AgentChatJobStage[];
  /**
   * 이 잡에 대해 결말 보고가 도착한 횟수.
   *
   * 값 자체를 읽는 화면은 없다 — 이것은 **"보고가 하나 더 왔다"는 사실 자체**를 나르는 축이다.
   * 백그라운드 셸은 `task_updated`가 먼저 닫고 출력 파일의 좌표는 뒤따르는 `task_notification`이
   * 들고 오는데, 그 알림이 status만 싣고 오면(매퍼가 허용하는 형태다) 다른 필드는 하나도 바뀌지
   * 않는다. 보고의 내용에서 도착을 추론하면 그때 상세가 "기록 없음"에 굳는다.
   */
  readonly ends: number;
}

/** 잡 상세의 스텝 한 줄 — 원장의 스텝과 같은 어휘를 쓴다. */
export interface AgentChatJobStep {
  readonly name: string;
  readonly detail?: string;
  readonly failed?: boolean;
  readonly outcome?: string;
}

/**
 * 잡을 열었을 때 한 번 요청해 오는 상세. 저널이 아니라 요청인 이유는 크기다 — 전사록과 명령
 * 출력은 잡 하나당 수백 KB까지 자란다.
 */
export type AgentChatJobDetail =
  | {
      readonly kind: "agent";
      readonly steps: readonly AgentChatJobStep[];
      readonly truncated: boolean;
      readonly identity?: AgentChatJobIdentity;
    }
  | { readonly kind: "shell"; readonly tail: string; readonly truncated: boolean };

/** 서브에이전트가 누구였는가 — 서버가 전사록 옆 메타에서 읽어 보낸다. 서버 타입의 사본이다. */
export interface AgentChatJobIdentity {
  readonly agentType?: string;
  readonly model?: string;
  readonly depth?: number;
}

/** 서버 payload를 상세로 읽는다. 모양이 어긋나면 null — 화면은 "없다"를 그린다. */
export function readAgentChatJobDetailPayload(payload: unknown): AgentChatJobDetail | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  const truncated = value.truncated === true;
  if (value.kind === "shell") {
    return typeof value.tail === "string" ? { kind: "shell", tail: value.tail, truncated } : null;
  }
  if (value.kind !== "agent" || !Array.isArray(value.steps)) return null;
  const identity = readJobIdentityPayload(value.identity);
  const steps: AgentChatJobStep[] = [];
  for (const entry of value.steps) {
    if (!entry || typeof entry !== "object") continue;
    const step = entry as Record<string, unknown>;
    if (typeof step.name !== "string" || step.name.length === 0) continue;
    steps.push({
      name: step.name,
      ...(typeof step.detail === "string" && step.detail.length > 0 ? { detail: step.detail } : {}),
      ...(step.failed === true ? { failed: true } : {}),
      ...(typeof step.outcome === "string" && step.outcome.length > 0 ? { outcome: step.outcome } : {}),
    });
  }
  return { kind: "agent", steps, truncated, ...(identity !== null ? { identity } : {}) };
}

/** 신원은 전부 선택 필드다 — 하나도 못 읽으면 줄 자체를 세우지 않는다. */
function readJobIdentityPayload(value: unknown): AgentChatJobIdentity | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const identity: AgentChatJobIdentity = {
    ...(typeof record.agentType === "string" && record.agentType.length > 0 ? { agentType: record.agentType } : {}),
    ...(typeof record.model === "string" && record.model.length > 0 ? { model: record.model } : {}),
    ...(typeof record.depth === "number" && Number.isFinite(record.depth) && record.depth >= 0 ? { depth: record.depth } : {}),
  };
  return Object.keys(identity).length > 0 ? identity : null;
}

/**
 * Console이 자식 대신 답하는 축. 서버 `ChatCommandConsoleTarget`의 브라우저 사본이다.
 *
 * 값을 좁혀 두는 이유는 화면이 이 값으로 **행동**을 고르기 때문이다 — 서버가 새 좌표를 늘렸는데
 * 화면이 그것을 모르면, 열린 문 없이 이름만 있는 행이 선다. 파서가 아는 값만 통과시킨다.
 */
export type ChatCommandConsoleTarget = "context" | "clear" | "model" | "effort";

const CONSOLE_TARGETS: readonly ChatCommandConsoleTarget[] = ["context", "clear", "model", "effort"];

/** 컴포저 덱이 세우는 항목 하나. 서버 `AgentChatCatalogEntry`의 브라우저 사본이다. */
export interface AgentChatCatalogEntry {
  readonly name: string;
  readonly description: string;
  /** 인자를 받는다는 표시. 비어 있으면 인자 없이 바로 실행되는 항목이다. */
  readonly argumentHint: string;
  /** `@` 에이전트의 고정 모델. 세션 모델을 따르거나 명령·스킬 항목이면 `null`이다. */
  readonly model: string | null;
  /** 자식이 아니라 Console이 받는 항목이다. 없으면 평범한 통과 항목. */
  readonly console?: ChatCommandConsoleTarget;
}

/** `/`와 `@`가 세우는 목록. 출처가 하나이므로 한 응답으로 온다. */
export interface AgentChatCatalog {
  readonly commands: readonly AgentChatCatalogEntry[];
  readonly skills: readonly AgentChatCatalogEntry[];
  readonly agents: readonly AgentChatCatalogEntry[];
  /** 서버의 정책표가 모르는 내장 명령. 비어 있지 않다는 것 자체가 표를 갱신하라는 신호다. */
  readonly unclassified: readonly string[];
}

function readCatalogEntries(value: unknown): readonly AgentChatCatalogEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: AgentChatCatalogEntry[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const entry = row as Record<string, unknown>;
    // 이름이 없으면 부를 수 없다 — 고를 수는 있는데 보낼 수는 없는 행을 만들지 않는다.
    if (typeof entry.name !== "string" || entry.name.length === 0) continue;
    const target = CONSOLE_TARGETS.find((known) => known === entry.console);
    entries.push({
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      argumentHint: typeof entry.argumentHint === "string" ? entry.argumentHint : "",
      model: typeof entry.model === "string" && entry.model.length > 0 ? entry.model : null,
      ...(target ? { console: target } : {}),
    });
  }
  return entries;
}

/**
 * 서버 payload를 카탈로그로 읽는다. 모양이 어긋나면 `null` — 화면은 빈 목록이 아니라
 * "아직 모른다"를 그려야 하므로 둘을 가른다.
 */
export function readAgentChatCatalogPayload(payload: unknown): AgentChatCatalog | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  return {
    commands: readCatalogEntries(value.commands),
    skills: readCatalogEntries(value.skills),
    agents: readCatalogEntries(value.agents),
    unclassified: Array.isArray(value.unclassified)
      ? value.unclassified.filter((name): name is string => typeof name === "string" && name.length > 0)
      : [],
  };
}

export interface AgentChatLogState {
  readonly turns: readonly AgentChatTurn[];
  readonly replaying: boolean;
  /** 현재 접속이 보유하던 snapshot을 아직 받고 있다. replay-end 뒤의 in-flight tail도 포함한다. */
  readonly snapshotting: boolean;
  /** 이 세션에서 snapshot으로 이미 관찰한 누적 턴 수. 저널 상한과 무관한 단조 좌표다. */
  readonly observedTurns: number;
  readonly errorCode: string | null;
  readonly modelRefusal: string | null;
  /** 도착 순서를 지키는 잡 원장. 살아 있는 것과 끝난 것이 한 목록에 함께 산다. */
  readonly jobs: readonly AgentChatJob[];
  /** 마지막으로 끝난 턴 시점의 문맥 창. 아직 한 턴도 끝나지 않았으면 null이다. */
  readonly context: AgentChatContext | null;
  /** 서버가 접수했으나 아직 시작하지 않은 지시들. 서버가 권위이고 화면은 그대로 그린다. */
  readonly queue: readonly AgentChatQueueEntry[];
  /** 지금 도는 턴이 닫히면 적용될 모델·강도. 서버가 권위다. */
  readonly coordinatesPending: AgentChatCoordinatePair | null;
  /**
   * 자식의 능력 목록이 바뀐 횟수. `/reload-skills`가 끝날 때마다 오른다.
   *
   * 서버가 자기 캐시를 버리는 것만으로는 화면이 따라오지 않는다 — 컴포저는 덱을 처음 열 때 한 번만
   * 카탈로그를 읽고 그 사본을 마운트 내내 들고 있으므로, 갱신 신호가 없으면 방금 추가한 스킬이
   * 패널을 다시 세울 때까지 보이지 않는다. 이 좌표가 그 사본의 만료를 말한다.
   */
  readonly catalogEpoch: number;
}

/** 서버 chat-events의 MAX_TEXT_CHARS와 같은 상한 — 확정 text가 이 길이로 도착하므로 draft도 같은 캡을 진다. */
const MAX_DRAFT_CHARS = 60_000;

/** 결과와 다음 호출 사이의 왕복을 생각 구간으로 기록하지 않도록 짧은 공백은 버린다. */
const MIN_THOUGHT_MS = 1_000;

/**
 * 스토어가 이벤트에 붙이는 서버 원장 시각. 라이브와 재생 모두 같은 값으로 공백을 재므로
 * snapshot이 한꺼번에 도착해도 흔적이 0초로 무너지지 않는다. 옛 서버처럼 저널 시각이 없으면
 * 라이브에서만 수신 시각으로 보완하고 재생에서는 모르는 길이를 지어내지 않는다.
 */
export type AgentChatClockedEvent = AgentChatStreamEvent & { readonly receivedAt?: number };

const TRANSIENT_TURN_ERROR_CODES: ReadonlySet<string> = new Set([
  "chat_cli_unavailable",
  "chat_cli_signed_out",
  "chat_turn_failed",
  "chat_model_unsupported",
  "chat_account_switch_pending",
]);

/** 지휘관 채팅의 CLI 원인 오류 코드 → C2 원인 카드가 읽는 원인. */
export function agentChatCliFailure(errorCode: string | null): "missing" | "signedout" | null {
  if (errorCode === "chat_cli_unavailable") return "missing";
  if (errorCode === "chat_cli_signed_out") return "signedout";
  return null;
}

export const initialAgentChatLogState: AgentChatLogState = {
  turns: [],
  replaying: false,
  snapshotting: true,
  observedTurns: 0,
  errorCode: null,
  modelRefusal: null,
  jobs: [],
  context: null,
  queue: [],
  coordinatesPending: null,
  catalogEpoch: 0,
};

/**
 * `context` 사건 하나를 지금 문맥에 반영한다. 턴 종료 스냅숏은 무조건 권위다 — 그 시점의 측정이므로 라이브가 더 말할 것이 없다.
 * 턴 시작 스냅숏은 왕복 때문에 턴이 한참 돈 뒤에 도착하고(실측 20~30초), 그 값은 이 턴이 시작될 때의 것이다. 그때 라이브를
 * 버리면 화면의 숫자가 뒤로 간다 — 이미 흐른 총량이 더 크면 그것을 지키고 내역만 받는다.
 */
export function reduceContextSnapshot(
  previous: AgentChatContext | null,
  event: Extract<AgentChatStreamEvent, { readonly kind: "context" }>,
): AgentChatContext {
  const live = event.asOf === "end"
    ? undefined
    : (previous?.liveTotal !== undefined && previous.liveTotal > event.total ? previous.liveTotal : undefined);
  return {
    total: event.total,
    max: event.max,
    ...(live === undefined ? {} : { liveTotal: live }),
    ...(event.reserved !== undefined ? { reserved: event.reserved } : {}),
    ...(event.compactAt !== undefined ? { compactAt: event.compactAt } : {}),
    ...contextSources(event),
    slices: event.slices,
    memoryFiles: event.memoryFiles ?? [],
    mcpTools: event.mcpTools ?? [],
    skills: event.skills ?? [],
  };
}

/** 모델 호출마다 흐르는 총량 하나를 반영한다. 내역은 건드리지 않고, 아직 측정이 없으면 총량만 아는 상태로 세운다. */
export function reduceContextLive(
  previous: AgentChatContext | null,
  event: { readonly total: number; readonly max: number },
): AgentChatContext {
  // 창이 바뀌거나 사용량이 줄면 이전 내역과 새 총량을 한 창에 섞지 않는다.
  return previous && previous.max === event.max && event.total >= previous.total
    ? { ...previous, totalSource: "measured", liveTotal: event.total }
    : { total: 0, totalSource: "measured", max: event.max, liveTotal: event.total, slices: [], memoryFiles: [], mcpTools: [], skills: [] };
}

/**
 * 이벤트 하나를 로그 상태에 접는다. 재생 구간의 턴은 전부 done으로 닫고, 라이브 구간은
 * turn-start/turn-end가 상태를 옮긴다. dispatch는 항상 새 턴을 연다.
 */
export function reduceAgentChatLog(state: AgentChatLogState, event: AgentChatClockedEvent): AgentChatLogState {
  // 서버 원장 시각은 라이브와 재생 모두 같은 시간축이다. 옛 서버처럼 시각이 없을 때만 undefined다.
  const now = event.receivedAt;
  switch (event.kind) {
    case "replay-start":
      return { ...initialAgentChatLogState, observedTurns: state.observedTurns, replaying: true };
    case "snapshot-end":
      return { ...state, snapshotting: false, observedTurns: event.turns };
    case "replay-end": {
      // 이 이벤트 앞의 턴은 전부 재생된 과거다. 보통은 각 턴이 turn-end로 닫히지만 두 경우에
      // 열린 채 남는다: 마지막 턴의 시각 차가 없어 서버가 소요 시간을 말하지 못했을 때, 그리고
      // 저널이 상한(JOURNAL_CAP)에 걸려 replay-start가 잘려 나가 replaying이 false로 시작했을 때.
      // 후자에서는 settleLastTurn이 무력하므로 플래그와 무관하게 닫는다 — 지나간 턴이 "작업 중"
      // 티커를 단 채 굳는 것보다는, 시간을 말하지 않는 편이 정직하다.
      const last = state.turns.at(-1);
      const turns = last !== undefined && last.state === "working"
        ? [...state.turns.slice(0, -1), { ...last, state: "done" as const }]
        : state.turns;
      // event.turns(재생된 턴 수)는 더는 화면에 쓰지 않는다 — 경계만 닫고 카운트는 버린다.
      return { ...state, turns, replaying: false };
    }
    case "context": {
      const context = reduceContextSnapshot(state.context, event);
      // 턴별 증가분은 **시작 시점** 총량으로만 센다. 그 턴에 붙여 두면 재생에서도 같은 턴이 같은
      // 값을 지녀 증가분이 흔들리지 않는다. 종료 스냅숏은 그 자리를 건드리지 않는다 — 덮으면
      // 다음 턴과의 차이가 이 턴이 더한 몫을 두 번 세거나 아예 지운다.
      const held = { ...state, context };
      return state.turns.length === 0 || event.asOf === "end"
        ? held
        : withLastTurn(held, (turn) => ({ ...turn, contextBefore: event.total }));
    }
    case "context-live": {
      const context = reduceContextLive(state.context, event);
      return { ...state, context };
    }
    case "dispatch": {
      const turn: AgentChatTurn = {
        dispatch: { text: event.text, ...(event.queueId ? { queueId: event.queueId } : {}), ...(event.format ? { format: event.format } : {}), ...(event.references?.length ? { references: event.references } : {}), ...(event.attachments && event.attachments.length > 0 ? { attachments: event.attachments } : {}), ...(event.at !== undefined ? { at: event.at } : {}), ...(event.by ? { by: event.by } : {}), ...(event.undelivered ? { undelivered: true as const } : {}) },
        items: [],
        // synthetic replay에서는 저널의 live dispatch 뒤에 같은 턴의 turn-start가 따라온다. 여기서
        // 미리 done으로 닫으면 그 start가 별도 턴을 만들므로, replay-end나 다음 dispatch가 닫게 둔다.
        state: "working",
        toolCount: 0,
        draft: "",
      };
      const clearedError = state.errorCode !== null && TRANSIENT_TURN_ERROR_CODES.has(state.errorCode) ? null : state.errorCode;
      return { ...state, errorCode: clearedError, modelRefusal: null, turns: [...settleLastTurn(state), turn] };
    }
    case "turn-inject": {
      // 새 턴을 열지 않는다 — 이 말은 도는 턴이 도중에 읽은 것이고, 그 사실이 이 아이템의 전부다.
      // 턴이 없으면(재생 중간 잘림) `appendItem`이 디스패치 없는 턴으로 담는다.
      return appendItem(wakeLastTurn(state, now), {
        type: "inject",
        text: event.text,
        ...(event.queueId ? { queueId: event.queueId } : {}),
        ...(event.format ? { format: event.format } : {}),
        ...(event.references?.length ? { references: event.references } : {}),
        ...(event.attachments && event.attachments.length > 0 ? { attachments: event.attachments } : {}),
        ...(event.by ? { by: event.by } : {}),
        ...(event.at !== undefined ? { at: event.at } : {}),
      });
    }
    case "received": {
      const item: AgentChatTurnItem = {
        type: "received",
        id: event.id,
        from: event.from,
        text: event.text,
        ...(event.at !== undefined ? { at: event.at } : {}),
      };
      // 서버가 중복을 걸러 보내지만, 같은 좌표가 두 번 서면 한 메시지가 두 번 온 것으로 읽힌다.
      if (state.turns.some((turn) => turn.items.some((existing) => existing.type === "received" && existing.id === event.id))) return state;
      const last = state.turns.at(-1);
      // 수신 당시 서버의 턴 상태를 그대로 따른다. 과거 재생 경계가 생략돼도 위치는 바뀌지 않는다.
      const open = event.inTurn && last !== undefined && !last.command && !receivedHead(last);
      if (open) return appendItem(wakeLastTurn(state, now), item);
      // 닫힌 턴이나 명령 뒤의 수신은 다음 턴의 머리다. 수신만으로 진행 중 명령을 닫거나 순서를 바꾸지 않는다.
      const head: AgentChatTurn = { dispatch: null, items: [item], state: "done", toolCount: 0, draft: "" };
      if (receivedHead(last)) return withLastTurn(state, (turn) => ({ ...turn, items: [...turn.items, item] }));
      return { ...state, turns: [...(last?.command ? state.turns : settleLastTurn(state)), head] };
    }
    // 자식의 초기화 신호 자체는 화면이 그리지 않는다 — 서버가 그것을 받아 저널을 비우고
    // `cleared`를 내며, 화면은 그 결과만 따른다. 두 곳에서 각자 지우면 재생과 라이브가 갈린다.
    case "reset":
      return state;
    case "cleared":
      // 자식이 잊은 대화를 화면이 계속 보여 주면 그 위쪽을 읽는 사람에게 거짓말이 된다.
      // 잡은 남긴다 — 백그라운드 작업은 문맥이 아니라 살아 있는 프로세스다.
      return { ...state, turns: [], context: null };
    case "command": {
      const turn: AgentChatTurn = {
        dispatch: { text: `/${event.name}`, ...(event.at !== undefined ? { at: event.at } : {}) },
        items: [],
        state: "working",
        toolCount: 0,
        draft: "",
        command: { name: event.name },
      };
      return { ...state, turns: [...settleLastTurn(state), turn] };
    }
    case "command-progress": {
      if (event.inTurn !== undefined) return beginChildCompaction(state, event.inTurn);
      const at = commandTurnIndex(state.turns);
      const last = state.turns[at];
      const command = last?.command;
      if (!last || !command) return state;
      return {
        ...state,
        turns: state.turns.map((turn, index) => index === at ? { ...last, command: { ...command, phase: event.phase } } : turn),
      };
    }
    case "command-end": {
      if (event.inTurn !== undefined) return endChildCompaction(state, event, event.inTurn);
      const at = commandTurnIndex(state.turns);
      const last = state.turns[at];
      const command = last?.command;
      if (!last || !command) return state;
      // 스킬을 다시 읽은 명령이 끝났다 — 컴포저가 들고 있는 카탈로그 사본은 이 시점부터 낡았다.
      const catalogEpoch = command.name === "reload-skills" && event.ok
        ? state.catalogEpoch + 1
        : state.catalogEpoch;
      return {
        ...state,
        catalogEpoch,
        turns: state.turns.map((turn, index) => index !== at ? turn : {
          ...last,
          state: event.ok ? "done" : "error",
          command: {
            name: command.name,
            ...(event.summary === undefined ? {} : { summary: event.summary }),
            ...(event.compact === undefined ? {} : { compact: event.compact }),
          },
        }),
      };
    }
    case "turn-start": {
      // 백그라운드 작업이 끝나면 SDK가 모델을 다시 깨워 두 번째 응답을 낸다(실측: 하나의
      // startTurn이 result를 두 번 낸다). 그 응답을 이미 닫힌 턴에 이어 붙이면 앞 턴의 Answer가
      // 뒤 응답으로 갈아치워진다 — 디스패치 없는 새 턴으로 세운다.
      //
      // 재생에서도 같은 줄이 온다: 트랜스크립트의 주입 운반체는 말풍선 없이 이 이벤트만 남긴다.
      // 그 턴은 이미 끝난 과거이므로 dispatch 턴과 같이 done으로 세운다 — working으로 세우면
      // 소요 시간을 말할 수 없는 마지막 턴이 "작업 중"으로 굳는다.
      const settled: AgentChatTurn["state"] = state.replaying ? "done" : "working";
      const last = state.turns.at(-1);
      // capped 저널의 live dispatch/start는 내용이 끼지 않은 연속 쌍이라 한 턴이다. 반대로
      // transcript carrier의 start는 앞 dispatch가 이미 내용을 낸 뒤 오므로 말풍선 없는 다음 턴이다.
      const opensCarrier = state.replaying
        && last?.dispatch !== null
        && (last?.items.length ?? 0) > 0;
      // 받은 메시지만 선 머리 턴은 이 턴의 시작이다 — 그 메시지가 깨운 턴이 거기 이어진다.
      if (receivedHead(last)) {
        return withLastTurn(state, (turn) => ({
          ...turn,
          state: settled,
          ...(event.at !== undefined ? { startedAt: event.at } : {}),
          ...(now !== undefined ? { idleSince: now } : {}),
        }));
      }
      if (!last || last.state !== "working" || opensCarrier) {
        const turn: AgentChatTurn = {
          dispatch: null,
          items: [],
          state: settled,
          toolCount: 0,
          draft: "",
          ...(event.at !== undefined ? { startedAt: event.at } : {}),
          // 턴이 열리자마자 첫 공백이다 — 첫 도구가 나가기까지가 첫 번째 생각이다.
          ...(now !== undefined ? { idleSince: now } : {}),
        };
        return { ...state, turns: [...settleLastTurn(state), turn] };
      }
      return withLastTurn(state, (turn) => ({
        ...turn,
        state: settled,
        ...(event.at !== undefined ? { startedAt: event.at } : {}),
        ...(now !== undefined ? { idleSince: now } : {}),
      }));
    }
    case "text":
      // 완성 text는 흘러온 델타의 정정 앵커다 — 버퍼를 비우고 확정 아이템으로 치환한다.
      return withLastTurn(appendItem(wakeLastTurn(state, now), { type: "text", text: event.text }), (turn) => ({ ...turn, draft: "" }));
    case "text-delta":
      // 델타 개별은 서버가 캡을 지키지만 누적 버퍼는 여기서 다시 상한을 진다 — 병합 앵커가
      // 도착하기 전의 초장문 응답이 draft를 무한히 키우면 매 렌더가 그 전체를 복사한다.
      return withLastTurn(state, (turn) => {
        if (turn.state !== "working" || turn.draft.length >= MAX_DRAFT_CHARS) return turn;
        // 첫 델타가 공백을 닫는다 — 글자가 흐르기 시작한 순간부터는 생각이 아니라 말이다.
        const woken = wakeTurn(turn, now);
        return { ...woken, draft: (woken.draft + event.text).slice(0, MAX_DRAFT_CHARS) };
      });
    case "tool-start":
      // 이름만 아는 스텝을 먼저 세운다. 뒤따르는 완성 tool 이벤트가 같은 id로 좌표를 채운다.
      // 시작 시각은 라이브 수신 시각이 있을 때만 남긴다 — 재생에는 running 표면도 인지 바닥도 없다.
      return appendItem(wakeLastTurn(state, now), {
        type: "tool",
        name: event.name,
        detail: "",
        id: event.id,
        state: "running",
        ...(now !== undefined && !state.replaying && agentChatToolFamily(event.name) === "run" ? { startedAt: now } : {}),
      });
    case "tool": {
      // 재생 구간의 스텝은 이미 끝난 일이다 — 결과 줄이 뒤따르면 ok/fail로 다시 옮겨 붙는다.
      const initial: AgentChatStepState = state.replaying ? "done" : "running";
      const filled: AgentChatTurnItem = {
        type: "tool",
        name: event.name,
        detail: event.detail,
        ...(event.toolDetail ? { toolDetail: event.toolDetail } : {}),
        state: initial,
        ...(event.id !== undefined ? { id: event.id } : {}),
        ...(initial === "running" && now !== undefined && agentChatToolFamily(event.name) === "run" ? { startedAt: now } : {}),
        ...(event.outside === true ? { outside: true } : {}),
        ...(event.change ? { change: event.change } : {}),
        ...(event.references?.length ? { references: event.references } : {}),
      };
      // tool-start가 이미 세운 스텝이면 새 줄을 만들지 않고 그 자리를 채운다.
      const woken = wakeLastTurn(state, now);
      const merged = event.id !== undefined
        ? mergeItemById(woken, event.id, (item) => ({
          ...filled,
          state: item.state ?? initial,
          ...(item.startedAt !== undefined ? { startedAt: item.startedAt } : {}),
        }))
        : null;
      return merged ?? appendItem(woken, filled);
    }
    case "ask":
      return appendItem(wakeLastTurn(state, now), {
        type: "ask",
        ask: {
          id: event.id,
          form: event.form,
          questions: event.questions ?? [],
          ...(event.plan !== undefined ? { plan: event.plan } : {}),
          ...(event.truncated === true ? { truncated: true } : {}),
        },
      });
    case "ask-settled": {
      // 재생 구간에서는 여러 턴이 한꺼번에 쌓이므로 마지막 턴만 보면 짝을 놓친다.
      const merged = mergeAskById(state, event.id, (ask) => ({
        ...ask,
        outcome: event.outcome,
        ...(event.answers ? { answers: event.answers } : {}),
        ...(event.by ? { by: event.by } : {}),
      }));
      // 답이 붙으면 모델의 차례다 — 다음 호출까지의 공백이 다시 생각이다.
      return merged ? restLastTurn(merged, now) : state;
    }
    case "tool-result": {
      const merged = mergeItemById(state, event.id, (item) => ({
        ...item,
        state: event.ok ? "ok" : "fail",
        ...(now !== undefined && !state.replaying ? { settledAt: now } : {}),
        ...(event.summary.length > 0 ? { result: event.summary } : {}),
        ...(event.toolDetail ? { toolDetail: { sections: [...(item.toolDetail?.sections ?? []), ...event.toolDetail.sections] } } : {}),
      }));
      // 짝을 못 찾은 결과는 버린다 — 좌표 없는 결말은 원장에 세울 자리가 없다.
      // 마지막 도는 스텝이 결과를 받으면 공백이 열린다 — 다음 호출을 짓는 시간이 여기서 잰다.
      return merged ? restLastTurn(merged, now) : state;
    }
    case "turn-end": {
      // 최종 text와 결말 사이에 낀 수신은 답변 승격을 가리지 않도록 답변 뒤의 머리 줄로 남긴다.
      const ending = state.turns.at(-1);
      let tail = ending?.items.length ?? 0;
      while (tail > 0 && ending?.items[tail - 1]?.type === "received") tail -= 1;
      const moved = ending?.draft.length === 0 && ending.items[tail - 1]?.type === "text"
        ? ending.items.slice(tail) : [];
      const trimmed = moved.length > 0
        ? withLastTurn(state, (turn) => ({ ...turn, items: turn.items.slice(0, -moved.length) })) : state;
      // 마지막 공백은 흔적을 남기지 않는다 — 턴이 닫히는 것은 활동이 아니라 결말이다.
      const closed = withLastTurn(trimmed, (turn) => ({
        ...withoutIdle(turn),
        // 델타만 받고 완성 text 없이 턴이 끝나면(스트림 조기 종료) 버퍼를 아이템으로 회수한다.
        ...(turn.draft.length > 0
          ? { items: [...settleRunningSteps(turn.items), { type: "text" as const, text: turn.draft }], draft: "" }
          : { items: settleRunningSteps(turn.items), draft: "" }),
        state: event.stopped === true ? "stopped" : event.ok ? "done" : "error",
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        ...(event.answer !== undefined ? { answer: event.answer } : {}),
      }));
      const nextErrorCode = event.ok
        ? (state.errorCode !== null && TRANSIENT_TURN_ERROR_CODES.has(state.errorCode) ? null : state.errorCode)
        : state.errorCode;
      const modelRefusal = nextErrorCode === "chat_model_unsupported" ? event.modelRefusal ?? null : null;
      const settled = nextErrorCode === closed.errorCode && modelRefusal === closed.modelRefusal
        ? closed : { ...closed, errorCode: nextErrorCode, modelRefusal };
      return moved.length > 0
        ? { ...settled, turns: [...settled.turns, { dispatch: null, items: moved, state: "done" as const, toolCount: 0, draft: "" }] }
        : settled;
    }
    case "job": {
      const existing = state.jobs.find((job) => job.id === event.id);
      const next: AgentChatJob = {
        id: event.id,
        kind: event.jobKind,
        title: event.title,
        ...(event.who !== undefined ? { who: event.who } : {}),
        ...(event.toolUseId !== undefined ? { toolUseId: event.toolUseId } : {}),
        ...(event.at !== undefined ? { startedAt: event.at } : {}),
        open: true,
        stages: existing?.stages ?? [],
        ends: existing?.ends ?? 0,
      };
      return {
        ...state,
        jobs: existing
          ? state.jobs.map((job) => (job.id === event.id ? { ...job, ...next } : job))
          : [...state.jobs, next],
      };
    }
    case "job-progress":
      return mergeJob(state, event.id, (job) => ({
        ...job,
        // 맥박이 도착했다는 것 자체가 살아 있다는 사실이다.
        open: job.status === undefined ? true : job.open,
        ...(event.note !== undefined ? { note: event.note } : {}),
        ...(event.lastTool !== undefined ? { lastTool: event.lastTool } : {}),
        ...(event.tokens !== undefined ? { tokens: event.tokens } : {}),
        ...(event.tools !== undefined ? { tools: event.tools } : {}),
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        // 단계 트리는 전량 교체다 — 병합하면 사라진 에이전트가 영원히 남는다.
        ...(event.stages !== undefined ? { stages: event.stages } : {}),
      }));
    case "job-end":
      return mergeJob(state, event.id, (job) => ({
        ...job,
        open: false,
        // 내용이 아니라 도착을 센다 — status만 실은 알림도 이 값을 움직여야 상세가 다시 묻는다.
        ends: job.ends + 1,
        // 결말을 알아보지 못한 보고는 이미 세워 둔 결말을 지우지 않는다 — 근거 없는 값으로
        // 근거 있는 값을 덮는 셈이 된다.
        ...(event.status !== undefined ? { status: event.status } : {}),
        ...(event.summary !== undefined ? { summary: event.summary } : {}),
        ...(event.tokens !== undefined ? { tokens: event.tokens } : {}),
        ...(event.tools !== undefined ? { tools: event.tools } : {}),
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      }));
    case "jobs": {
      // REPLACE 시맨틱: 목록이 곧 살아 있는 전량이다. 여기서 빠진 잡은 더 이상 돌지 않지만,
      // 그것이 어떻게 끝났는지는 이 이벤트가 말하지 않는다 — status는 job-end만 세운다.
      //
      // 목록이 아는 잡을 원장이 모를 수도 있다. 상한에 걸린 저널이 그 잡의 시작을 앞에서
      // 밀어냈는데 이 스냅숏만 남은 재접속이 그렇고, 셸은 맥박을 하나도 내지 않으므로 되살릴
      // 근거가 이 목록 말고는 없다. 모르는 좌표를 버리면 목록이 살아 있다고 말하는 작업이
      // 탭에서도 배지에서도 스트립에서도 사라진다 — 맥박·결말이 이미 하는 대로 자리를 세운다.
      const live = new Set(event.ids);
      const known = new Set(state.jobs.map((job) => job.id));
      const seeded: readonly AgentChatJob[] = event.ids
        .filter((id) => !known.has(id))
        .map((id) => ({ id, kind: "other" as const, title: id, open: true, stages: [], ends: 0 }));
      return {
        ...state,
        jobs: [...state.jobs.map((job) => ({ ...job, open: live.has(job.id) })), ...seeded],
      };
    }
    case "queue":
      // REPLACE 시맨틱: 목록이 곧 예약 전량이다. 서버가 접수·시작·취소마다 다시 보내므로
      // 여기서 세거나 지우지 않는다 — 화면이 자기 셈을 들면 취소가 어긋나는 자리가 생긴다.
      return { ...state, queue: event.entries };
    case "coordinates-pending":
      return { ...state, coordinatesPending: event.pending };
    case "coordinates": {
      // 정비 줄로 선다 — 말풍선도 턴 노드도 없이 한 줄이 무엇에서 무엇으로 바뀌었는지 말한다.
      // 앞 턴은 건드리지 않는다: 서버는 턴 경계에서만 적용하므로 닫을 것이 없고, 닫으면 스스로
      // 깨어난 턴을 끝난 것으로 그릴 수 있다.
      const to = { model: event.model, effort: event.effort };
      const turn: AgentChatTurn = {
        dispatch: { text: event.model !== event.from.model ? "/model" : "/effort", ...(event.at !== undefined ? { at: event.at } : {}) },
        items: [],
        state: "done",
        toolCount: 0,
        draft: "",
        command: { name: event.model !== event.from.model ? "model" : "effort", coordinates: { from: event.from, to } },
      };
      return { ...state, turns: [...state.turns, turn] };
    }
    case "error":
      return { ...state, errorCode: event.code, modelRefusal: null };
    default:
      return state;
  }
}

function mergeJob(
  state: AgentChatLogState,
  id: string,
  update: (job: AgentChatJob) => AgentChatJob,
): AgentChatLogState {
  if (!state.jobs.some((job) => job.id === id)) {
    // 시작을 못 본 잡의 맥박·결말이 먼저 올 수 있다(재접속 직후). 좌표만으로 세운다.
    const seeded: AgentChatJob = { id, kind: "other", title: id, open: true, stages: [], ends: 0 };
    return { ...state, jobs: [...state.jobs, update(seeded)] };
  }
  return { ...state, jobs: state.jobs.map((job) => (job.id === id ? update(job) : job)) };
}

/** 지금 돌고 있는 잡. 스트립과 탭 배지가 세는 것이 이것이다. */
export function openAgentChatJobs(state: AgentChatLogState): readonly AgentChatJob[] {
  return state.jobs.filter((job) => job.open);
}

/**
 * 턴이 닫히면 아직 돌지 않은 스텝은 done으로 가라앉는다 — 결과를 못 받았을 뿐 실패는 아니다.
 * running을 그대로 두면 끝난 턴에 진행 링이 영원히 돈다.
 */
function settleRunningSteps(items: readonly AgentChatTurnItem[]): readonly AgentChatTurnItem[] {
  if (!items.some((item) => item.state === "running")) return items;
  return items.map((item) => (item.state === "running" ? { ...item, state: "done" as const } : item));
}

/** 뷰가 소비하는 턴의 파생 형태 — 원장(과정)과 Answer(결론)와 스트리밍 말미를 가른다. */
export interface AgentChatTurnView {
  /** 접힌 원장에 들어가는 과정 아이템 — Answer로 승격된 말미 텍스트는 제외된다. */
  readonly ledger: readonly AgentChatTurnItem[];
  /** done 턴의 확정 응답. 서버 권위(turn-end.answer)가 있으면 그것, 없으면 말미 text 승격. */
  readonly answer: string | null;
  /** working 턴이 지금 흘리고 있는 말미 텍스트(확정 text 아이템 + 델타 버퍼). */
  readonly streamingText: string | null;
  /** 이 턴이 건드린 파일 — 같은 파일의 여러 쓰기는 한 줄로 합친다. */
  readonly changes: readonly AgentChatChange[];
  /** 아직 답하지 않은 카드가 있는가 — 이 턴은 일하는 중이 아니라 기다리는 중이다. */
  readonly awaiting: boolean;
  /** 턴 머리에 선 받은 메시지 — 원장에서 빠지고 접힘 밖에 선다. */
  readonly received: readonly AgentChatTurnItem[];
}

/**
 * 턴을 뷰 구조로 가른다. done 턴의 말미 text 아이템은 Answer로 승격되어 원장에서 빠진다 —
 * 서버 answer가 있으면 그것이 권위이고, 말미 text와 같은 내용이면 중복을 걷어낸다. 재생 턴은
 * turn-end 이벤트가 없으므로 말미 승격 규칙이 곧 Answer 판정이다.
 */
export function splitAgentChatTurn(turn: AgentChatTurn): AgentChatTurnView {
  // 턴 머리에 선 받은 메시지는 과정이 아니다 — 접힘 밖에서 이 턴을 연 것으로 선다.
  let headCount = 0;
  while (turn.items[headCount]?.type === "received") headCount += 1;
  const received = turn.items.slice(0, headCount);
  const body = headCount > 0 ? turn.items.slice(headCount) : turn.items;
  // 결말 없이 닫힌 압축 자리는 그리지 않는다 — 일어났다고 말할 근거가 없다.
  const items = turn.state === "working" ? body : body.filter((item) => !isPendingCompaction(item));
  const last = items.at(-1);
  const trailingText = last?.type === "text" ? last.text ?? "" : null;
  const changes = collectChanges(items);
  const awaiting = items.some((item) => item.type === "ask" && item.ask?.outcome === undefined);
  if (turn.state === "working") {
    const streaming = (trailingText ?? "") + turn.draft;
    return {
      ledger: trailingText !== null ? items.slice(0, -1) : items,
      answer: null,
      streamingText: streaming.length > 0 ? streaming : null,
      changes,
      awaiting,
      received,
    };
  }
  if (turn.state === "error") {
    return { ledger: items, answer: null, streamingText: null, changes, awaiting, received };
  }
  // 중지된 턴에서 흐르던 글은 Answer가 아니다 — 끝까지 쓰이지 않았으므로 그 이름을 줄 수 없다.
  // 그렇다고 접힘 속에 넣지도 않는다: 방금 멈춘 사람이 가장 먼저 보려는 것이 그 글이고,
  // 접어 두면 자기가 무엇을 멈췄는지 확인하려고 한 번 더 눌러야 한다.
  if (turn.state === "stopped") {
    return {
      ledger: trailingText !== null ? items.slice(0, -1) : items,
      answer: null,
      streamingText: trailingText !== null && trailingText.length > 0 ? trailingText : null,
      changes,
      awaiting,
      received,
    };
  }
  if (turn.answer !== undefined) {
    const promoted = trailingText !== null && trailingText.trim() === turn.answer.trim();
    return {
      ledger: promoted ? items.slice(0, -1) : items,
      answer: turn.answer,
      streamingText: null,
      changes,
      awaiting,
      received,
    };
  }
  if (trailingText !== null && trailingText.length > 0) {
    return { ledger: items.slice(0, -1), answer: trailingText, streamingText: null, changes, awaiting, received };
  }
  return { ledger: items, answer: null, streamingText: null, changes, awaiting, received };
}

/**
 * 도구 이름을 계열로 접는다. 원장이 스텝을 하나하나 세는 대신 "무엇을 몇 번 했는가"로 읽히려면
 * 집계 축이 이름이 아니라 계열이어야 한다 — Read와 NotebookRead는 사용자에게 같은 일이다.
 */
const TOOL_FAMILIES: Readonly<Record<string, string>> = {
  Read: "read",
  NotebookRead: "read",
  Write: "write",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Bash: "run",
  // 백그라운드 잡을 들여다보는 호출은 "실행"이 아니다 — 같은 계열에 두면 셸을 새로 돌린 것과
  // 구별되지 않고, 실제로 그렇게 읽혔다(실측: bash_id만 실은 BashOutput이 "셸 1회 실행"으로 접힘).
  BashOutput: "inspect",
  TaskOutput: "inspect",
  Glob: "search",
  Grep: "search",
  WebSearch: "search",
  WebFetch: "fetch",
  ListAgents: "agents",
  SendMessage: "send",
  Task: "delegate",
  Agent: "delegate",
  Workflow: "workflow",
  TaskStop: "stop",
  KillShell: "stop",
  TodoWrite: "plan",
  // 재생 구간에서만 이 이름들이 스텝으로 온다 — 라이브에서는 카드가 그 자리를 대신한다.
  AskUserQuestion: "ask",
  ExitPlanMode: "propose",
  // 이 Theater가 실어 준 절차를 부르는 호출 — 자기 계열을 가진다. 실측에서 14일 915회로 내장
  // 도구 6위였는데, 표에 없다는 이유만으로 "그 밖"의 점 하나로 서고 있었다.
  Skill: "skill",
  // 아래는 계열을 새로 만들지 않고 이미 있는 글자로 읽히는 이름들이다. 표에 없는 이름이 전부
  // 같은 점으로 떨어지면 그 점은 "모르는 것"이 아니라 "아직 안 적은 것"을 뜻하게 되고,
  // 그러면 점 자체가 아무 말도 하지 않는다.
  //
  // [무엇을 싣고 무엇을 남기는가] 계열은 글리프만이 아니라 **문장**을 정한다. 그래서 글리프가
  // 맞아도 그 계열의 문장이 거짓이 되는 이름은 여기 싣지 않는다 — `SendMessage`는
  // delegate(위임)가 아니라 전용 send(메시지 전달)이며 `ScheduleWakeup`은 plan(계획 갱신)이
  // 아니다. 아직 문장이 맞지 않는 이름은 점으로 두고 원래 도구 이름을 보여 준다.
  ToolSearch: "search",
  ListMcpResourcesTool: "search",
  // MCP 리소스를 가져오는 호출은 파일 읽기가 아니라 바깥에서 들여오는 일이다 — WebFetch와 같은 절.
  ReadMcpResourceTool: "fetch",
  // 글자는 이미 그려져 있었는데 어느 이름에도 걸려 있지 않았다.
  Artifact: "artifact",
  // 배경에서 도는 것을 지켜보는 호출 — BashOutput·TaskOutput과 같은 절이다.
  Monitor: "inspect",
};

/**
 * MCP 호출의 이름은 `mcp__<server>__<tool>` 한 덩어리로 온다. 서버 이름에도 `_`가 들 수 있으므로
 * 조각을 세지 않고 구분자 `__`를 앞에서부터 가장 이르게 찾는다 — 도구 이름에 남은 `__`는 도구의 것이다.
 */
const MCP_CALL = /^mcp__(.+?)__(.+)$/u;

/** MCP 호출이면 서버와 도구로 가른다. 아니면 undefined — 내장 도구는 이 축을 쓰지 않는다. */
export function agentChatMcpCall(name: string | undefined): { readonly server: string; readonly tool: string } | undefined {
  const match = name !== undefined ? MCP_CALL.exec(name) : null;
  return match?.[1] !== undefined && match[2] !== undefined ? { server: match[1], tool: match[2] } : undefined;
}

/**
 * 줄에 세울 도구 이름. MCP 호출은 서버 접두를 벗는다 — 어느 서버였는지는 그 스텝을 감싼 집계 절이
 * 이미 말하고, 접두까지 다시 쓰면 한 줄에 같은 서버 이름이 스텝 수만큼 되풀이된다.
 */
export function agentChatToolLabel(name: string | undefined): string {
  return agentChatMcpCall(name)?.tool ?? name ?? "";
}

/** 목표 message 도구. 계열은 send — 원장 동사는 「메시지 보냄」이고, 그룹 대화는 이 줄을 전언으로 읽는다. 옛 `fleet-objectives` 이름도 과거 전사 표시를 위해 알아본다. */
export const OBJECTIVE_MESSAGE_TOOL = "mcp__fleet-objectives__message";
export const OBJECTIVE_MESSAGE_TOOLS: ReadonlySet<string> = new Set([OBJECTIVE_MESSAGE_TOOL, "mcp__fleet-commander__member_message", "mcp__fleet-member__message_commander"]);

/**
 * 기동 세션 이름(`objective-xxxxxx-cmdr`, `objective-xxxxxx-member-N`).
 * 주소로 쓰면 받는 이를 비운다 — 세션 이름은 화면에 올리지 않는다.
 */
const SESSION_NAME_SHAPED = /^objective-[0-9a-f]{6}-(?:cmdr|member-\d+)$/i;
const ROSTER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionNameShaped(value: string): boolean {
  return SESSION_NAME_SHAPED.test(value);
}

export type RosterAddress =
  | { readonly kind: "commander" }
  | { readonly kind: "id"; readonly id: string }
  | { readonly kind: "role"; readonly role: string };

/** 메시지 도구의 `to`. 세션 이름 모양이면 null이다. */
export function rosterAddress(token: string): RosterAddress | null {
  const value = token.trim();
  if (value.length === 0 || isSessionNameShaped(value)) return null;
  if (value === "commander") return { kind: "commander" };
  if (ROSTER_ID.test(value)) return { kind: "id", id: value };
  return { kind: "role", role: value };
}

/**
 * 메시지 도구 원장 한 줄(`→ …`). 세션 이름과 로스터 id 는 비우고, 주소 `commander` 는 화면 언어의 지휘관이다.
 * 역할 문자열은 로스터에 적힌 그대로다.
 */
export function objectiveMessageLedgerDetail(detail: string, language: "en" | "ko"): string {
  const match = /^→ (\S+)$/.exec(detail.trim());
  if (!match) return detail;
  const address = rosterAddress(match[1]!);
  if (address === null) return "";
  if (address.kind === "id") return "";
  if (address.kind === "commander") return language === "ko" ? "→ 지휘관" : "→ Commander";
  return `→ ${address.role}`;
}

/** 받은 메시지 줄의 보낸 이. 호스트가 싣는 지휘관 역할 이름만 화면 언어로 바꾼다. 세션 이름과 id 는 비운다. */
export function rosterSenderLabel(from: string, language: "en" | "ko"): string {
  if (isSessionNameShaped(from) || ROSTER_ID.test(from)) return "";
  if (from === "Commander") return language === "ko" ? "지휘관" : "Commander";
  return from;
}

export function agentChatToolFamily(name: string | undefined): string {
  // 목표 message 도구는 MCP 접두를 달고 오지만 계열은 메시지 전달이다. 서버 절로 접으면
  // 「메시지 보냄」이 아니라 도구 이름이 선다.
  if (typeof name === "string" && OBJECTIVE_MESSAGE_TOOLS.has(name)) return "send";
  // MCP 도구는 이름이 곧 식별자라 표에 실을 수 없다. 대신 계열을 하나 두고, 집계는 그 안에서
  // 서버별로 갈린다 — 도구마다 절이 서면 서버 하나가 절 다섯 개로 흩어져 줄의 자리를 다 쓴다.
  if (agentChatMcpCall(name) !== undefined) return "mcp";
  return (name !== undefined ? TOOL_FAMILIES[name] : undefined) ?? "other";
}

/**
 * 집계 한 덩어리 — 계열과 그 계열로 끝난 스텝 수. `other`는 도구 이름별로, `mcp`는 서버별로
 * 따로 센다.
 */
export interface AgentChatStepGroup {
  readonly family: string;
  /** 절의 주어 — `other`는 도구 이름, `mcp`는 서버 이름. 그 밖의 계열에서는 비어 있다. */
  readonly name?: string;
  readonly count: number;
}

/** 생각의 흔적이 접히는 계열 이름. 도구 이름이 아니라 아이템 종류에서 온다. */
export const AGENT_CHAT_THINK_FAMILY = "think";

/**
 * 백그라운드 잡을 낳은 호출이 접히는 계열 이름. 도구 계열이 아니라 **그 호출이 무엇을 낳았는가**에서
 * 온다 — 같은 Bash 호출이라도 배경으로 띄운 것은 셸 절이 아니라 이 절로 간다. 한 잡이 어느 종류인지
 * (셸·위임·워크플로)는 작업 면이 지고, 원장은 "이 구간이 잡 N건을 낳았다"까지만 말한다.
 */
export const AGENT_CHAT_JOB_FAMILY = "job";

/**
 * 구간을 이루는 한 조각. 구간은 이 조각들의 **순서 있는** 목록이다 — 순서가 곧 시간이다.
 *
 * 조각을 순서로 두기 전에는 접힌 것이 전부 집계 한 줄로 구간 맨 위에 서고 접히지 않은 것이
 * 그 아래로 밀렸다. 그래서 "파일 하나 읽고 → 잡을 띄우고 → 넉 장 더 읽은" 구간이
 * "파일 5개 읽음" 다음에 잡이 서는 모양으로 그려졌다 — 원장이 일어난 순서를 뒤집은 셈이다.
 */
export type AgentChatLedgerPart =
  /**
   * 이웃한 완료 스텝을 한 줄로 접은 집계. 접히지 않는 조각이 오면 이 집계는 거기서 닫힌다.
   *
   * 잡을 낳은 호출도 여기로 접힌다. 예전에는 그 호출만 앵커 한 줄로 남았고, 완료한 잡이 많은
   * 턴은 원장의 꼬리가 결말 칩의 목록이 됐다 — ✓ 옆에 「완료」를 적는 줄이 잡마다 하나씩.
   * 지금은 같은 집계 문장 안의 한 절이 그 수를 말하고, 그 잡으로 가는 문은 이 집계를 펼치면 선다.
   */
  | { readonly kind: "tally"; readonly groups: readonly AgentChatStepGroup[]; readonly folded: readonly AgentChatTurnItem[] }
  /** 줄을 지키는 그 밖의 스텝 — 확인되지 않은 호출, 지금 도는 호출, 그리고 질문 카드. */
  | { readonly kind: "step"; readonly item: AgentChatTurnItem };

/**
 * 원장의 한 구간 — 모델이 남긴 문장 하나와, 그 문장 뒤에 이어진 스텝들.
 *
 * 턴 전체를 하나로 집계하면 숫자가 끝없이 커지기만 하고("셸 7회 실행 · 파일 19개 읽음"),
 * 무엇을 하려고 그 도구들을 썼는지가 사라진다. 구간을 가르는 것은 모델 자신의 문장이다:
 * 문장이 의도를 말하고 바로 아래 한 줄이 그 의도로 한 일을 말한다.
 */
export interface AgentChatLedgerSegment {
  /** 이 구간을 여는 문장. 첫 도구가 문장보다 먼저 오면 없다. */
  readonly note?: string;
  /** 이 구간의 조각들 — 도착한 순서 그대로다. */
  readonly parts: readonly AgentChatLedgerPart[];
}

/**
 * 원장을 구간으로 가른다. 구간의 경계는 모델의 문장이고, 각 구간은 그 문장 뒤에 이어진
 * 스텝들을 한 줄로 접는다 — 한 턴이 여러 번 "문장 → 한 일" 쌍으로 읽힌다.
 *
 * 도는 동안에도 예외는 없다. 예전에는 열린 구간이 최근 스텝 여덟 개를 전폭 행으로 세워 두었고,
 * 실측하면 그 행들이 로그 가시 영역의 58%를 먹었다 — 읽는 자리를 도구 목록이 밀어낸 것이다.
 * 지금은 도는 구간도 같은 집계 한 줄로 접히고, "일하는 중"은 그 줄이 스스로 진다(호출부가
 * 링과 물결, 그리고 지금 도는 도구의 이름을 그 줄에 붙인다).
 *
 * 결과가 온 스텝은 실패와 Theater 밖 표식을 포함해 같은 집계로 접힌다. 펼치면 표식은
 * 그대로 있다. 결과 없이 닫힌 스텝만 줄을 지킨다 — 확인되지 않은 것을 과거형으로 세면 안 된다.
 */
export function segmentAgentChatLedger(
  items: readonly AgentChatTurnItem[],
  /**
   * 백그라운드 잡을 낳은 호출인가. 이 스텝은 접히지 않고 태어난 자리에 그대로 서서, 그 잡을
   * 부른 문장과 그 뒤에 이어진 일 사이의 순서를 지킨다.
   */
  hasJob?: (item: AgentChatTurnItem) => boolean,
): readonly AgentChatLedgerSegment[] {
  const buckets: { note?: string; steps: AgentChatTurnItem[] }[] = [];
  for (const item of items) {
    if (item.type === "text") {
      const note = item.text !== undefined ? spokenNote(item.text) : undefined;
      buckets.push({ ...(note !== undefined ? { note } : {}), steps: [] });
      continue;
    }
    const last = buckets.at(-1);
    if (last) last.steps.push(item);
    else buckets.push({ steps: [item] });
  }
  if (buckets.length === 0) return [];

  return buckets
    .map((bucket) => foldSegment(bucket.note, bucket.steps, hasJob))
    // 문장도 스텝도 남지 않은 구간은 그리지 않는다 — 빈 구간도 구간 사이 간격은 그대로 받아서,
    // 긴 턴일수록 아무것도 말하지 않는 여백만 쌓인다.
    .filter((segment) => segment.note !== undefined || segment.parts.length > 0);
}

/**
 * 구간을 여는 문장. 내용은 한 글자도 손대지 않는다 — 문장은 공유 마크다운이 그리고, 그
 * 문법은 공백으로 쓰인다: 첫 줄의 네 칸은 코드 블록이고, 줄 끝 두 칸은 줄바꿈이며, 문단
 * 사이 빈 줄은 파서가 알아서 흡수한다. 다듬는 순간 모델이 쓴 형식이 표시 직전에 사라진다.
 * 여기서 가리는 것은 하나뿐이다: 공백밖에 없는 문장은 구간을 열 자격이 없는데도 빈 블록과
 * 구간 여백을 그대로 받아, 긴 턴일수록 아무것도 말하지 않는 여백만 쌓는다.
 */
function spokenNote(text: string): string | undefined {
  return text.trim().length > 0 ? text : undefined;
}

function foldSegment(
  note: string | undefined,
  steps: readonly AgentChatTurnItem[],
  hasJob?: (item: AgentChatTurnItem) => boolean,
): AgentChatLedgerSegment {
  const parts: AgentChatLedgerPart[] = [];
  // 지금 열려 있는 집계. 접히지 않는 조각을 만나면 닫히고, 다음 완료 스텝이 새 집계를 연다 —
  // 이 열고 닫음이 구간 안의 시간 순서를 지킨다.
  let groups: AgentChatStepGroup[] | null = null;
  let folded: AgentChatTurnItem[] | null = null;
  let seen: Map<string, number> | null = null;
  for (const step of steps) {
    // 카드는 접지 않는다 — 접힌 질문은 답할 수 없고, 답한 뒤의 한 줄도 그 턴이 무엇으로
    // 갈렸는지 말하는 증거라 집계에 삼켜지면 안 된다.
    // 결과 없이 닫힌 스텝(`done`)을 과거형으로 세면, 같은 이유로 변경 장부에서 뺀 그 쓰기를
    // 원장이 다시 했다고 말하는 셈이다 — 확인되지 않은 것과 지금 도는 것은 줄을 지킨다.
    // 생각의 흔적은 사용자에게 보이지 않는다. 자기 줄이나 집계 절을 만들지 않고 건너뛰되,
    // 이웃한 완료 스텝의 집계는 끊지 않는다.
    const thought = step.type === "thought";
    if (thought) continue;
    // 변경 띠는 파일별 목차이고 호출 잎은 실제 입력/결과를 읽는 자리다. 성공한 쓰기도
    // 호출별 상세를 되찾을 수 있도록 순서대로 남긴다. 실패/미확인 쓰기는 적용을 주장하지 않는다.
    // 잡을 낳은 호출은 결과를 기다리지 않고 접힌다. 호출 자체는 잡을 띄우자마자 돌아오므로
    // 그 상태가 무엇이든(`ok`·`done`·아직 `running`) 원장이 말할 것은 하나다: 여기서 잡이 태어났다.
    // 그 잡이 어떻게 끝났는지는 호출의 상태가 아니라 잡 자신의 결말이고, 그 결말은 절이 진다.
    const job = step.type !== "ask" && hasJob?.(step) === true;
    const foldable = step.type !== "ask" && (job || step.state === "ok" || step.state === "fail");
    if (!foldable) {
      groups = null;
      folded = null;
      seen = null;
      parts.push({ kind: "step", item: step });
      continue;
    }
    if (groups === null || folded === null || seen === null) {
      groups = [];
      folded = [];
      seen = new Map();
      parts.push({ kind: "tally", groups, folded });
    }
    folded.push(step);
    // 잡을 낳은 호출은 자기 도구의 계열로 가지 않는다. 배경으로 띄운 Bash를 "셸 N회 실행"에
    // 더하면 앞에서 돌아 끝난 셸과 아직 도는 잡이 같은 숫자에 섞여, 그 숫자가 무엇을 세는지가
    // 사라진다 — 잡은 잡의 절에서 자기 결말과 함께 센다.
    const family = job ? AGENT_CHAT_JOB_FAMILY : agentChatToolFamily(step.name);
    // 계열 하나가 한 절인 것이 기본이지만, 두 계열은 주어를 따로 센다: `other`는 도구 이름이,
    // `mcp`는 서버가 그 절의 주어다.
    const subject = family === "other"
      ? step.name ?? ""
      : family === "mcp"
        ? agentChatMcpCall(step.name)?.server ?? ""
        : undefined;
    const key = subject === undefined ? family : `${family}:${subject}`;
    const found = seen.get(key);
    if (found === undefined) {
      seen.set(key, groups.length);
      groups.push({
        family,
        count: 1,
        ...(subject !== undefined ? { name: subject } : {}),
      });
    } else {
      const current = groups[found];
      if (current) {
        groups[found] = {
          ...current,
          count: current.count + 1,
        };
      }
    }
  }
  return { ...(note !== undefined ? { note } : {}), parts };
}

/**
 * 변경 장부에 오르는 스텝인가.
 *
 * 결과가 ok로 돌아온 쓰기만 장부에 오른다. 실패한 쓰기는 남지 않은 변경이고, 결과 없이
 * 끝난 쓰기(턴이 중간에 닫혀 done으로 가라앉은 스텝)는 일어났는지 자체를 모른다 —
 * 모르는 것을 "바뀌었다"로 세우면 이 원장이 고치려던 거짓말을 다시 하는 셈이다.
 *
 * 집계 줄도 같은 눈금을 쓴다: 장부가 이미 이름과 줄 수로 말한 쓰기를 집계가 다시 세지 않는다.
 */
export function agentChatChangeLedgerStep(item: AgentChatTurnItem): boolean {
  return item.change !== undefined && item.state === "ok";
}

/** 같은 파일을 여러 번 쓴 턴은 파일 하나로 합산한다 — 장부는 파일 단위다. */
function collectChanges(items: readonly AgentChatTurnItem[]): readonly AgentChatChange[] {
  const byFile = new Map<string, { file: string; added: number; removed: number; written: number }>();
  for (const item of items) {
    if (!item.change || !agentChatChangeLedgerStep(item)) continue;
    // 옛 저널은 Write 입력 줄 수를 `added`에 실었다. 이전 버전이 없으므로 diff의 추가 줄은 아니었다.
    const written = item.name === "Write" ? item.change.written ?? item.change.added : item.change.written ?? 0;
    const added = item.name === "Write" ? 0 : item.change.added;
    const entry = byFile.get(item.change.file);
    if (entry) {
      entry.added += added;
      entry.removed += item.change.removed;
      entry.written += written;
    } else {
      byFile.set(item.change.file, { file: item.change.file, added, removed: item.change.removed, written });
    }
  }
  return [...byFile.values()];
}

/**
 * 열린 공백을 닫는다. 활동이 도착한 순간 호출된다 — 공백이 흔적을 남길 만큼 길었으면
 * `thought` 아이템을 활동 앞에 세우고, 아니면 시계만 지운다. 시계가 없으면(재생·시각 없는
 * 이벤트) 아무것도 세우지 않는다: 모르는 길이를 지어내지 않는다.
 */
function wakeTurn(turn: AgentChatTurn, now: number | undefined): AgentChatTurn {
  if (turn.idleSince === undefined) return turn;
  const rested = withoutIdle(turn);
  if (now === undefined) return rested;
  const durationMs = now - turn.idleSince;
  if (durationMs < MIN_THOUGHT_MS) return rested;
  return { ...rested, items: [...rested.items, { type: "thought", durationMs }] };
}

function wakeLastTurn(state: AgentChatLogState, now: number | undefined): AgentChatLogState {
  if (state.turns.at(-1)?.idleSince === undefined) return state;
  return withLastTurn(state, (turn) => wakeTurn(turn, now));
}

/**
 * 공백을 연다 — 화면이 "생각 중…"을 세우는 조건과 같은 조건이다: 도는 턴에서 도는 스텝도,
 * 흐르는 글자도, 기다리는 질문도 없을 때. 조건이 갈리면 화면이 생각한다고 말한 시간과
 * 흔적이 센 시간이 다른 값이 된다.
 */
function restTurn(turn: AgentChatTurn, now: number | undefined): AgentChatTurn {
  if (now === undefined || (turn.state !== "working" && turn.state !== "done") || turn.idleSince !== undefined) return turn;
  const blocked = turn.items.some((item) =>
    item.state === "running" || (item.type === "ask" && item.ask?.outcome === undefined));
  if (blocked || turn.draft.length > 0 || turn.items.at(-1)?.type === "text") return turn;
  return { ...turn, idleSince: now };
}

function restLastTurn(state: AgentChatLogState, now: number | undefined): AgentChatLogState {
  return withLastTurn(state, (turn) => restTurn(turn, now));
}

/**
 * 자식이 스스로 시작한 압축 — 정비 줄이 아니다(`inTurn`이 실린 것이 그 표식이다).
 *
 * 도는 턴 안이면 그 턴의 원장에 일어난 순서대로 선다. 턴이 닫혀 있던 사이라면 진행은 세우지
 * 않는다: 결말이 오지 않으면 아무 턴도 아닌 "작업 중" 줄이 원장 끝에 남아, 뒤따르는 턴의 글을
 * 그 줄이 받아 버린다. 그 경우는 결말만 독립 줄로 선다.
 */
function beginChildCompaction(state: AgentChatLogState, inTurn: boolean): AgentChatLogState {
  const last = state.turns.at(-1);
  if (!inTurn || !last || last.command) return state;
  if (last.items.some(isPendingCompaction)) return state;
  return appendItem(state, { type: "compact" });
}

function endChildCompaction(
  state: AgentChatLogState,
  event: Extract<AgentChatStreamEvent, { kind: "command-end" }>,
  inTurn: boolean,
): AgentChatLogState {
  // 실패는 숫자가 없다. 성공인데 숫자가 없는 결말은 경계라고 말할 근거가 없으므로 세우지 않는다.
  if (event.ok && event.compact === undefined) return state;
  const settled: AgentChatTurnItem = event.ok
    ? { type: "compact", compact: event.compact! }
    : { type: "compact", failed: true, ...(event.summary === undefined ? {} : { text: event.summary }) };
  const last = state.turns.at(-1);
  if (inTurn && last && !last.command) {
    let pending = -1;
    for (let index = last.items.length - 1; index >= 0; index -= 1) {
      if (isPendingCompaction(last.items[index]!)) { pending = index; break; }
    }
    if (pending < 0) return appendItem(state, settled);
    return withLastTurn(state, (turn) => ({ ...turn, items: turn.items.map((item, index) => (index === pending ? settled : item)) }));
  }
  const row: AgentChatTurn = {
    dispatch: null,
    items: [],
    state: event.ok ? "done" : "error",
    toolCount: 0,
    draft: "",
    command: {
      name: "compact",
      trigger: event.compact?.trigger ?? "auto",
      ...(event.compact === undefined ? {} : { compact: event.compact }),
      ...(event.summary === undefined ? {} : { summary: event.summary }),
    },
  };
  return { ...state, turns: [...settleLastTurn(state), row] };
}

/** 아직 결말을 받지 못한 압축 자리. */
export function isPendingCompaction(item: AgentChatTurnItem): boolean {
  return item.type === "compact" && item.compact === undefined && item.failed !== true;
}

/** 명령 뒤에 수신 머리가 붙어도 명령의 진행·결말은 원래 명령에 돌려준다. */
function commandTurnIndex(turns: readonly AgentChatTurn[]): number {
  let at = turns.length - 1;
  while (at >= 0 && receivedHead(turns[at])) at -= 1;
  return turns[at]?.command ? at : -1;
}

/** 닫힌 턴 뒤에 도착한 받은 메시지만 서 있는, 아직 시작하지 않은 턴인가. */
function receivedHead(turn: AgentChatTurn | undefined): boolean {
  return turn !== undefined
    && turn.dispatch === null
    && !turn.command
    && turn.state !== "working"
    && turn.items.length > 0
    && turn.items.every((item) => item.type === "received");
}

function withoutIdle(turn: AgentChatTurn): AgentChatTurn {
  if (turn.idleSince === undefined) return turn;
  const { idleSince, ...rest } = turn;
  void idleSince;
  return rest;
}

function settleLastTurn(state: AgentChatLogState): readonly AgentChatTurn[] {
  if (!state.replaying) return state.turns;
  const last = state.turns.at(-1);
  if (!last || last.state === "done") return state.turns;
  return [...state.turns.slice(0, -1), { ...last, state: "done" }];
}

function withLastTurn(state: AgentChatLogState, update: (turn: AgentChatTurn) => AgentChatTurn): AgentChatLogState {
  const last = state.turns.at(-1);
  if (!last) return state;
  const next = update(last);
  return next === last ? state : { ...state, turns: [...state.turns.slice(0, -1), next] };
}

/**
 * 마지막 턴에서 같은 id의 스텝을 찾아 갱신한다. 없으면 null — 호출부가 새로 세울지 버릴지 고른다.
 * 재생 구간에서는 여러 턴이 한 번에 쌓이므로 마지막 턴만 보고 판단하면 짝을 놓친다: 뒤에서부터
 * 훑어 처음 만나는 턴에서 잇는다.
 */
function mergeItemById(
  state: AgentChatLogState,
  id: string,
  update: (item: AgentChatTurnItem) => AgentChatTurnItem,
): AgentChatLogState | null {
  for (let turnIndex = state.turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = state.turns[turnIndex];
    if (!turn) continue;
    const itemIndex = turn.items.findIndex((item) => item.type === "tool" && item.id === id);
    if (itemIndex < 0) continue;
    const current = turn.items[itemIndex];
    if (!current) continue;
    const items = [...turn.items];
    items[itemIndex] = update(current);
    const turns = [...state.turns];
    turns[turnIndex] = { ...turn, items };
    return { ...state, turns };
  }
  return null;
}

/** 마지막 턴부터 거슬러 올라가며 같은 id의 카드를 찾아 갱신한다. 없으면 null. */
function mergeAskById(
  state: AgentChatLogState,
  id: string,
  update: (ask: AgentChatAsk) => AgentChatAsk,
): AgentChatLogState | null {
  for (let turnIndex = state.turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = state.turns[turnIndex];
    if (!turn) continue;
    const itemIndex = turn.items.findIndex((item) => item.type === "ask" && item.ask?.id === id);
    if (itemIndex < 0) continue;
    const current = turn.items[itemIndex];
    if (!current?.ask) continue;
    const items = [...turn.items];
    items[itemIndex] = { ...current, ask: update(current.ask) };
    const turns = [...state.turns];
    turns[turnIndex] = { ...turn, items };
    return { ...state, turns };
  }
  return null;
}

function appendItem(state: AgentChatLogState, item: AgentChatTurnItem): AgentChatLogState {
  const last = state.turns.at(-1);
  // 재생이 dispatch 이전의 assistant 줄로 시작할 수 있다(파일 중간 잘림) — 디스패치 없는 턴으로 담는다.
  if (!last) {
    const turn: AgentChatTurn = { dispatch: null, items: [item], state: state.replaying ? "done" : "working", toolCount: item.type === "tool" ? 1 : 0, draft: "" };
    return { ...state, turns: [turn] };
  }
  return withLastTurn(state, (turn) => ({
    ...turn,
    items: [...turn.items, item],
    toolCount: turn.toolCount + (item.type === "tool" ? 1 : 0),
  }));
}
