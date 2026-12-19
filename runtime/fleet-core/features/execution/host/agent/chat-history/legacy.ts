import { chatReplayFromTranscriptLine, OBJECTIVE_MESSAGE_TOOLS, type AgentChatJournalEvent, type AgentChatStreamEvent } from "../chat-events.js";
import { readLines } from "./files.js";

const SESSION_MESSAGE_TOOL = "SendMessage";
const PENDING_SENT_MESSAGE_CAP = 64;

export interface LegacyReplayContext {
  readonly cwd?: string;
  readonly resolveAttachmentId?: (filePath: string) => string | null;
  readonly resolveSessionMessageRecipient?: (to: string) => string | undefined | Promise<string | undefined>;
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
const HISTORY_EVENT_KINDS: ReadonlySet<string> = new Set(["dispatch", "turn-inject", "text", "read-media", "turn-end"]);

/** 재생의 신원 보정은 읽기 전용이다 — 라이브 발신 관측·수신 전달·턴 발신 기록을 건드리지 않는다. */
async function resolveReplayRecipients(
  line: string,
  resolve: LegacyReplayContext["resolveSessionMessageRecipient"],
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

export function groupFilter() {
  const tools = new Set<string>();
  return (event: AgentChatStreamEvent): boolean => {
    if (event.kind === "tool" && event.id && (event.name === SESSION_MESSAGE_TOOL || OBJECTIVE_MESSAGE_TOOLS.has(event.name))) {
      tools.add(event.id);
      return true;
    }
    if (event.kind === "tool-result") return tools.delete(event.id);
    return HISTORY_EVENT_KINDS.has(event.kind);
  };
}

/** 전사록 자체는 옮기지 않는다. 읽기 전용 투영에서 도구 호출과 결과의 짝을 복원한다. */
export async function readTranscriptHistory(
  transcriptPath: string,
  options: LegacyReplayContext & { readonly limit: number; readonly maxBytes: number; readonly full?: boolean; readonly signal?: AbortSignal },
): Promise<{ readonly entries: readonly AgentChatJournalEvent[]; readonly truncated: boolean } | null> {
  const snapshot = await readLines(transcriptPath, options.maxBytes, options.signal).catch(() => null);
  if (!snapshot) return null;
  const recipients = new Map<string, string>();
  const toolNames = new Map<string, string>();
  const group = groupFilter();
  const entries: AgentChatJournalEvent[] = [];
  let seq = 0;
  const replayer = createTranscriptReplayer(
    (line) => chatReplayFromTranscriptLine(line, { cwd: options.cwd, resolveAttachmentId: options.resolveAttachmentId, toolNames }),
    (raw, at) => {
      const event = withReplayRecipient(raw, recipients);
      if (event.kind === "tool" && event.id) toolNames.set(event.id, event.name);
      if (event.kind === "tool-result") toolNames.delete(event.id);
      if (!options.full && !group(event)) return;
      entries.push({ seq: ++seq, ...(at === undefined ? {} : { at }), event });
      if (entries.length >= options.limit * 2) entries.splice(0, entries.length - options.limit);
    },
  );
  for (const { line } of snapshot.lines) {
    options.signal?.throwIfAborted();
    await resolveReplayRecipients(line, options.resolveSessionMessageRecipient, recipients);
    try { replayer.line(line); } catch { /* 한 줄이 손상돼도 뒤의 기록은 읽는다. */ }
  }
  replayer.end();
  return { entries: entries.slice(-options.limit), truncated: snapshot.truncated || seq > options.limit };
}
