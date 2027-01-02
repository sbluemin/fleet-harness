import type { ConversationParticipant, ConversationPreview, ConversationSpeaker, GroupTimelineEntry, GroupTimelineSnapshot, ObjectiveClusterConversation } from "../../../shared/conversation/types.js";
import { CHROME_DISCONNECTED_CODE, isChromeDisconnectedResult } from "../../../../browser/client/fleet-chrome-recovery.js";
import { isPersonQueueEntry, OBJECTIVE_MESSAGE_TOOLS, reduceContextLive, reduceContextSnapshot, rosterAddress, type AgentChatContext, type AgentChatJournalEvent, type AgentChatQueueEntry } from "./chat-events.js";

const ENTRY_CAP = 600;
const TEXT_CAP = 60_000;
/** 보드 행위와 그 행위에 덧붙인 말풍선을 같은 행위로 읽는 간격 — 말은 전달 뒤, 행위 기록은 그 앞뒤에 남는다. */
const VOICED_ACT_WINDOW_MS = 60_000;
export interface ConversationJournal {
  readonly entries: readonly GroupTimelineEntry[];
  readonly draftId: string | null;
  readonly truncated: boolean;
  /** 지금 열린 턴의 좌표 — 지시(dispatch)나 턴 시작이 열고 턴 끝이 닫는다. 말과 전언이 이 값을 `turn` 으로 단다. */
  readonly turn?: string | null;
  /** 직전에 닫힌 턴의 좌표 — `turn-end(ok:false)` 직후 도착하는 `error` 사건을 같은 턴으로 합친다. */
  readonly lastClosedTurn?: string | null;
  /**
   * 아직 시작하지 않은 예약의 전량. 서버 큐와 같은 REPLACE 이고 라이브 전용이라 재생·이력에는 없다.
   * 화면은 여기서 사람의 말만 대기 말풍선으로 세우고, 처리가 시작되거나 취소되면 이 목록에서 빠진다.
   */
  readonly queue: readonly AgentChatQueueEntry[];
  /**
   * 예약마다 처음 본 시각. 대기 말의 자리다. 다음 스냅샷이 와도 남은 예약은 처음 자리를 지킨다 —
   * 스냅샷 시각을 통째로 다시 매기면 앞서 보낸 말이 그사이 선 다른 말 뒤로 건너뛴다. 모르면 없다.
   */
  readonly queueSeen: ReadonlyMap<string, number>;
  /** 이 참여자의 지금 문맥 창. 한 턴도 측정되지 않았으면 없다 — 컨텍스트 레일이 읽는다. */
  readonly context: AgentChatContext | null;
  /** 이 참여자의 최신 CLI 원인 실패(없음·미로그인). 새 지시나 성공 결말에서 지워진다. */
  readonly cliFailure?: "missing" | "signedout" | null;
  /** 이 참여자에게 사람이 마지막으로 보낸 말 — C2 원인 카드의 「다시 보내기」가 쓴다. */
  readonly lastHumanPrompt?: string | null;
  /** 이 참여자의 턴이 사람의 정지로 닫힌 시각들. */
  readonly stops?: readonly number[];
}
export const EMPTY_CONVERSATION_JOURNAL: ConversationJournal = { entries: [], draftId: null, truncated: false, turn: null, lastClosedTurn: null, queue: [], queueSeen: new Map(), context: null, cliFailure: null, lastHumanPrompt: null };
const objectiveRecordSpeaker = (id: string): ConversationSpeaker => ({ kind: "objectiveRecord", objectiveId: id, name: id });
/** 「> 」 인용 한 겹을 걷는다 — 플러그인이 덧붙인 말을 지시 아래 인용으로 실어 보낸 모양이다. */
const unquote = (text: string): string => text.split("\n").map((line) => line.replace(/^>\s?/, "")).join("\n").trim();
const atOf = (entry: AgentChatJournalEvent): number | null => {
  const event = entry.event;
  return entry.at ?? ("at" in event && typeof event.at === "number" ? event.at : null);
};

/** 가려진 공개 Chat 사건만 읽는다. received는 활동/턴을 열지 않고, 사고는 표시 원장에 들어오지 않는다. */
export function reduceConversationJournal(state: ConversationJournal, row: AgentChatJournalEvent, objectiveId: string): ConversationJournal {
  const event = row.event;
  if (event.kind === "cleared") return EMPTY_CONVERSATION_JOURNAL;
  let entries = [...state.entries];
  let draftId = state.draftId;
  let turn = state.turn ?? null;
  let lastClosedTurn = state.lastClosedTurn ?? null;
  let cliFailure = state.cliFailure ?? null;
  let lastHumanPrompt = state.lastHumanPrompt ?? null;
  let stops = state.stops ?? [];
  const id = `message:${objectiveId}:${row.seq}`;
  // 턴 좌표는 그 턴을 연 사건의 seq 다. 여는 사건 없이 말이 먼저 오면(중간부터 읽은 기록) 그 말이 턴을 연다.
  const turnOf = () => turn ?? (turn = `turn:${objectiveId}:${row.seq}`);
  const at = atOf(row);
  const speaker = objectiveRecordSpeaker(objectiveId);
  switch (event.kind) {
    case "dispatch":
    case "turn-inject": {
      // 지시는 새 턴을 연다. 도는 턴에 끼워 넣은 말(turn-inject)은 그 턴 안이다.
      if (event.kind === "dispatch") {
        turn = `turn:${objectiveId}:${row.seq}`;
        lastClosedTurn = null;
        cliFailure = null;
        lastHumanPrompt = null;
      }
      const origin = event.by;
      // 사람·사령관의 말 없이 플러그인이 혼자 보낸 지시는 발화자가 아니라 출처다 — 말풍선이 아닌 가운데 알림 줄로 선다.
      if (origin?.kind === "plugin" && !origin.humanInput) {
        entries.push({ kind: "plugin-notice", id, at, objectiveId, pluginId: origin.pluginId, recipient: speaker, text: event.text,
          ...(event.format === "markdown" ? { format: "markdown" as const } : {}) });
        break;
      }
      const human = origin?.kind === "plugin" ? origin.humanInput : undefined;
      const via = human?.act;
      const by: ConversationSpeaker = human?.author === "commodore" ? { kind: "commodore", name: "Commodore" }
        : origin?.kind === "objectiveRecord" ? { kind: "objectiveRecord", objectiveId: origin.objectiveId, name: origin.title }
          : { kind: "human", name: "Human" };
      // 보드 행위에 덧붙인 말은 프롬프트 속 인용 그대로 표시 문면이 된다 — 다시 연 뒤에도 같은 구간이 서도록 인용은 호스트에 두고 여기서 걷는다.
      const text = via ? unquote(event.text) : event.text;
      if (event.kind === "dispatch" && by.kind === "human" && text.trim().length > 0) lastHumanPrompt = text;
      // 로스터가 넣은 말은 그룹 말풍선이 아니다. 전언은 보낸 쪽 message 도구 줄이 지고, 받는 쪽 원장은 「받은 메시지」로 읽는다.
      if (origin?.kind === "objectiveRecord" && origin.roster === true && origin.objectiveId !== objectiveId) break;
      const recipient = human?.targetObjectiveId ? objectiveRecordSpeaker(human.targetObjectiveId) : via ? speaker : undefined;
      entries.push({ kind: "message", id: human ? `human:${human.id}` : id, at, objectiveId, speaker: by, text,
        ...((event.format || by.kind !== "human") && !via ? { format: "markdown" as const } : {}),
        ...(event.attachments?.length ? { attachments: event.attachments } : {}), streaming: false,
        ...(recipient ? { recipient } : {}), ...(human?.copy ? { copied: true } : {}), ...(via ? { via } : {}) });
      break;
    }
    case "text-delta":
    case "text": {
      const streaming = event.kind === "text-delta";
      const draftIndex = draftId ? entries.findLastIndex((entry) => entry.id === draftId) : -1;
      const draft = entries[draftIndex];
      if (draft?.kind === "message") {
        // 초안 뒤에 다른 말이 와도 원래 자리와 시각을 지킨다. id와 줄 수가 그대로라 중복 제거와 길이 제한을 다시 적용할 필요가 없다.
        entries[draftIndex] = streaming
          ? { ...draft, text: (draft.text + event.text).slice(0, TEXT_CAP) }
          : { ...draft, text: event.text, streaming: false };
        return { ...state, entries, draftId: streaming ? draftId : null };
      }
      draftId = streaming ? id : null;
      entries.push({ kind: "message", id, at, objectiveId, speaker, text: streaming ? event.text.slice(0, TEXT_CAP) : event.text, format: "markdown", streaming, turn: turnOf() });
      break;
    }
    case "tool": {
      // 그룹 전언은 보낸 쪽 원장의 message 도구 줄뿐이다. SendMessage 와 받은 줄은 전언이 아니다.
      if (typeof event.name !== "string" || !OBJECTIVE_MESSAGE_TOOLS.has(event.name) || !event.id) return state;
      const message = event.toolDetail?.sections.find((section) => section.kind === "message")?.text ?? "";
      const split = message.indexOf("\n");
      const hasRecipient = message.startsWith("→ ");
      const token = hasRecipient ? message.slice(2, split < 0 ? undefined : split).trim() : "";
      const address = rosterAddress(token);
      const recipients: ConversationSpeaker[] = address?.kind === "id"
        ? [{ kind: "objectiveRecord", objectiveId: address.id, name: address.id }]
        : address?.kind === "commander"
          ? [{ kind: "commander", name: "commander" }]
          : address?.kind === "role"
            ? [{ kind: "objectiveRecord", name: address.role }]
            : [];
      entries.push({
        kind: "delegation", id: `delegation:${objectiveId}:${event.id}`, at, sender: speaker, recipients,
        text: hasRecipient ? (split < 0 ? "" : message.slice(split + 1)) : message,
        result: "", received: false, turn: turnOf(),
      });
      break;
    }
    case "read-media": {
      const media = { id: event.id, recording: event.recording === true };
      const last = entries.at(-1);
      if (last?.kind === "message" && last.speaker.kind === "objectiveRecord" && last.turn === turnOf()) {
        entries[entries.length - 1] = { ...last, readMedia: [...(last.readMedia ?? []), media] };
      } else {
        entries.push({ kind: "message", id, at, objectiveId, speaker, text: "", readMedia: [media], streaming: false, turn: turnOf() });
      }
      break;
    }
    case "tool-result": {
      // 플릿 크롬이 끊겨 도구가 거절됐으면 그 턴에 한 줄만 세운다 — 화면이 그 자리에 설정 → 브라우저 바로가기를 단다.
      // `turn` 을 달지 않는다: 턴 실패(turn_failed) 판정은 이 줄과 무관하다.
      const busy = !event.ok && event.summary?.match(/"error"\s*:\s*"(chrome_shared_in_use|tab_in_use)"/)?.[1];
      if (busy) {
        entries.push({ kind: "session-error", id, at, objectiveId, speaker, code: busy });
        break;
      }
      if (!event.ok && isChromeDisconnectedResult(event.summary)) {
        const chromeId = `session-error:${objectiveId}:${CHROME_DISCONNECTED_CODE}:${turn ?? row.seq}`;
        if (entries.some((entry) => entry.id === chromeId)) return state;
        entries.push({ kind: "session-error", id: chromeId, at, objectiveId, speaker, code: CHROME_DISCONNECTED_CODE });
        break;
      }
      const target = `delegation:${objectiveId}:${event.id}`;
      if (!entries.some((entry) => entry.kind === "delegation" && entry.id === target)) return state;
      const result = event.toolDetail?.sections.filter((section) => section.kind === "result").map((section) => section.text).join("\n") || event.summary;
      entries = entries.map((entry) => entry.kind === "delegation" && entry.id === target ? { ...entry, result, ok: event.ok } : entry);
      break;
    }
    case "turn-start":
      // 지시가 이미 연 턴이면 그 턴이 이어진다. 다른 세션의 말이 깨운 턴은 여기서 열린다.
      if (turn !== null) return state;
      turn = `turn:${objectiveId}:${row.seq}`;
      lastClosedTurn = null;
      break;
    case "turn-end": {
      const closedTurn = turn;
      entries = entries.map((entry) => entry.kind === "message" && entry.streaming ? { ...entry, streaming: false } : entry);
      draftId = null;
      turn = null;
      lastClosedTurn = closedTurn;
      if (event.stopped === true && at !== null) stops = [...stops, at].slice(-ENTRY_CAP);
      if (event.ok) {
        cliFailure = null;
      } else if (event.stopped !== true && cliFailure === null) {
        const hasTurnError = closedTurn !== null && entries.some((entry) => entry.kind === "session-error" && entry.turn === closedTurn);
        if (!hasTurnError) {
          entries.push({
            kind: "session-error",
            id: `session-error:${objectiveId}:${closedTurn ?? row.seq}`,
            at,
            objectiveId,
            speaker,
            code: "turn_failed",
            ...(closedTurn ? { turn: closedTurn } : {}),
            ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
          });
        }
      }
      break;
    }
    case "error": {
      const targetTurn = turn ?? lastClosedTurn;
      if (event.code === "chat_cli_unavailable" || event.code === "chat_cli_signed_out") {
        // CLI 원인 실패는 전용 CliFailureCard가 책임진다 — 직전 turn-end(ok:false)가 남긴 일반 turn_failed는 걷어 중복 노출을 막는다.
        const filtered = targetTurn
          ? entries.filter((entry) => !(entry.kind === "session-error" && entry.turn === targetTurn && entry.code === "turn_failed"))
          : entries;
        return {
          ...state,
          entries: filtered,
          cliFailure: event.code === "chat_cli_unavailable" ? "missing" : "signedout",
        };
      }
      const existingIndex = targetTurn
        ? entries.findIndex((entry) => entry.kind === "session-error" && entry.turn === targetTurn && entry.code === "turn_failed")
        : -1;
      if (existingIndex >= 0) {
        const current = entries[existingIndex]!;
        if (current.kind === "session-error") {
          entries[existingIndex] = { ...current, code: event.code, at: current.at ?? at };
        }
      } else {
        entries.push({
          kind: "session-error",
          id: `session-error:${objectiveId}:${targetTurn ?? row.seq}:${event.code}`,
          at,
          objectiveId,
          speaker,
          code: event.code,
          ...(targetTurn ? { turn: targetTurn } : {}),
        });
      }
      break;
    }
    case "queue": {
      // 예약 전량 교체. 저널 줄은 건드리지 않는다 — 대기 말은 이 스냅샷에서만 서고, 확정 말과 섞어 세지 않는다.
      const seen = new Map<string, number>();
      event.entries.forEach((entry, index) => {
        const first = state.queueSeen.get(entry.id) ?? (at === null ? undefined : at + index);
        if (first !== undefined) seen.set(entry.id, first);
      });
      return { ...state, queue: event.entries, queueSeen: seen };
    }
    case "context": return { ...state, context: reduceContextSnapshot(state.context, event) };
    case "context-live": return { ...state, context: reduceContextLive(state.context, event) };
    default: return state;
  }
  // 수신/재생의 동일 좌표는 한 번만 세운다. 결과 갱신은 기존 자리를 유지한다.
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const unique = [...byId.values()];
  return { entries: unique.slice(-ENTRY_CAP), draftId, truncated: state.truncated || unique.length > ENTRY_CAP, turn, lastClosedTurn, queue: state.queue, queueSeen: state.queueSeen, context: state.context, cliFailure, lastHumanPrompt, stops };
}

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim().slice(0, 240);

/**
 * 큐 스냅샷의 사람 말을 대기 말풍선으로. 배열이 같을 때는 같은 객체를 돌려준다 — 다른 참여자의
 * 델타가 도착할 때마다 대기 말을 다시 만들면 그 말풍선이 매번 다시 그려진다.
 */
const pendingPrompts = new WeakMap<readonly AgentChatQueueEntry[], { readonly floor: number | null; readonly built: readonly GroupTimelineEntry[] }>();
function queuedPrompts(objectiveId: string, journal: ConversationJournal): readonly GroupTimelineEntry[] {
  // 앞선 예약이 처리되기 시작하면 그 확정 말은 집어간 시각에 선다. 남은 대기 말은 그보다 위로 올라가지 않는다 —
  // 아직 처리 전인 말이 이미 처리된 앞 말보다 먼저 보낸 것처럼 읽히지 않게. 그 밖의 말 사이에서는 처음 자리를 지킨다.
  const floor = journal.entries.reduce<number | null>((max, entry) => entry.kind === "message" && entry.speaker.kind === "human" && entry.at !== null && (max === null || entry.at > max) ? entry.at : max, null);
  const cached = pendingPrompts.get(journal.queue);
  if (cached && cached.floor === floor) return cached.built;
  const built: GroupTimelineEntry[] = [];
  // 큐 순서가 보낸 순서다. 바닥으로 끌어올린 말끼리도 그 순서를 지키도록, 앞 대기 말보다 늦은 자리에만 둔다.
  let last = floor;
  for (const entry of journal.queue) {
    // 문면 없이 첨부만 예약된 말은 대기 말풍선에 그릴 것이 없다(예약에는 첨부 좌표가 없다) — 처리가 시작되면 확정 말이 첨부와 함께 선다.
    if (!isPersonQueueEntry(entry) || entry.text.trim().length === 0) continue;
    const seen = journal.queueSeen.get(entry.id) ?? null;
    const at = seen === null ? null : last !== null && seen <= last ? last + 0.001 : seen;
    if (at !== null) last = at;
    const human = entry.by?.kind === "plugin" ? entry.by.humanInput : undefined;
    const recipient = human?.targetObjectiveId ? objectiveRecordSpeaker(human.targetObjectiveId) : undefined;
    built.push({
      kind: "message",
      // 사람이 보드로 보낸 말은 확정 말과 같은 id 다. 처리가 시작되면 그 말이 이 자리를 그대로 잇고, 둘은 동시에 서지 않는다.
      id: human ? `human:${human.id}` : `pending:${objectiveId}:${entry.id}`,
      at,
      objectiveId,
      speaker: { kind: "human", name: "Human" },
      // 보드 행위에 덧붙인 말은 인용으로 실려 온다 — 확정 말과 같은 문면이 되도록 같은 자리에서 걷는다.
      text: human?.act ? unquote(entry.text) : entry.text,
      streaming: false,
      pending: true,
      ...(recipient ? { recipient } : {}),
      ...(human?.copy ? { copied: true } : {}),
      ...(human?.act ? { via: human.act } : {}),
    });
  }
  pendingPrompts.set(journal.queue, { floor, built });
  return built;
}

/** 원장 줄과 표시 발화자가 같으면 확정 줄 객체를 재사용한다. 수명·연결 상태가 아닌 약한 투영 캐시다. */
const resolvedEntries = new WeakMap<GroupTimelineEntry, { readonly key: string; readonly entry: GroupTimelineEntry }>();
function resolvedEntry(item: GroupTimelineEntry, speakers: readonly ConversationSpeaker[], build: () => GroupTimelineEntry): GroupTimelineEntry {
  const key = JSON.stringify(speakers);
  const cached = resolvedEntries.get(item);
  if (cached?.key === key) return cached.entry;
  const entry = build();
  resolvedEntries.set(item, { key, entry });
  return entry;
}

/**
 * 메시지 도구가 남긴 받는 이 힌트를 로스터 발화자로 푼다.
 * 지휘관은 종류로, 로스터 id 는 참여자 id 로, 역할은 이름이 하나일 때만. 세션 이름과 못 찾는 힌트는 없다.
 */
function resolveRosterRecipient(hint: ConversationSpeaker, speakers: ReadonlyMap<string, ConversationSpeaker>, participants: readonly ConversationParticipant[]): ConversationSpeaker | null {
  if (hint.kind === "commander" || hint.name === "commander") return participants.find((participant) => participant.speaker.kind === "commander")?.speaker ?? null;
  if (hint.objectiveId && speakers.has(hint.objectiveId)) return speakers.get(hint.objectiveId)!;
  const named = participants.filter((participant) => participant.speaker.name === hint.name);
  return named.length === 1 ? named[0]!.speaker : null;
}

export function composeGroupTimeline(input: {
  readonly rootObjectiveId: string | null;
  readonly participants: readonly ConversationParticipant[];
  readonly journals: ReadonlyMap<string, ConversationJournal>;
  readonly board?: ObjectiveClusterConversation;
  readonly loading?: boolean;
  readonly unavailableObjectiveIds?: readonly string[];
}): GroupTimelineSnapshot {
  const speakers = new Map(input.participants.flatMap(({ speaker }) => speaker.objectiveId ? [[speaker.objectiveId, speaker] as const] : []));
  const resolve = (speaker: ConversationSpeaker): ConversationSpeaker => speaker.kind === "human" || !speaker.objectiveId ? speaker : speakers.get(speaker.objectiveId) ?? speaker;
  const entries = new Map<string, GroupTimelineEntry>();
  const waiting: GroupTimelineEntry[] = [];
  let truncated = input.board?.truncated === true;
  for (const [objectiveId, journal] of input.journals) {
    if (!speakers.has(objectiveId)) continue;
    truncated ||= journal.truncated;
    waiting.push(...queuedPrompts(objectiveId, journal));
    for (const item of journal.entries) {
      if (item.kind === "message") {
        const previous = entries.get(item.id);
        // 서버가 부여한 사람 발송 ID가 같을 때만 원본을 지휘관 사본보다 우선한다. 본문/시간으로 추측하지 않는다.
        if (previous?.kind !== "message" || previous.copied || !item.copied) {
          const speaker = resolve(item.speaker);
          const recipient = item.recipient ? resolve(item.recipient) : undefined;
          entries.set(item.id, resolvedEntry(item, recipient ? [speaker, recipient] : [speaker], () => ({ ...item, speaker, ...(recipient ? { recipient } : {}) })));
        }
        continue;
      }
      if (item.kind === "plugin-notice") {
        const recipient = resolve(item.recipient);
        entries.set(item.id, resolvedEntry(item, [recipient], () => ({ ...item, recipient })));
        continue;
      }
      if (item.kind === "session-error") {
        const speaker = resolve(item.speaker);
        entries.set(item.id, resolvedEntry(item, [speaker], () => ({ ...item, speaker })));
        continue;
      }
      if (item.kind !== "delegation") continue;
      // 보낸 이는 원장 id 접두의 참여자다. 받는 이는 로스터의 역할·지휘관만 — 풀리지 않는 힌트는 비운다.
      const senderId = [...speakers.keys()].sort((a, b) => b.length - a.length).find((id) => item.id.startsWith(`delegation:${id}:`));
      const sender = senderId ? speakers.get(senderId)! : resolve(item.sender);
      const resolvedRecipients = item.recipients.flatMap((hint) => {
        const recipient = resolveRosterRecipient(hint, speakers, input.participants);
        return recipient ? [recipient] : [];
      });
      // 전달이 실패했고 로스터에서 찾지 못한 힌트가 있으면(예: 존재하지 않는 구성원 이름), 실패 표면에 원래 대상 이름을 남긴다.
      const recipients = resolvedRecipients.length > 0
        ? resolvedRecipients
        : item.ok === false
          ? item.recipients.filter((hint) => hint.name.trim().length > 0)
          : [];
      entries.set(item.id, resolvedEntry(item, [sender, ...recipients], () => ({ ...item, sender, recipients })));
    }
  }
  // 대기 말은 확정 말 뒤에 얹는다. 같은 사람 발송 id 의 확정 말이 이미 있으면 그 말이 이긴다(중복으로 세우지 않는다).
  // 사본보다 원본을 남긴다 — 구성원에게 보낸 말의 지휘관 알림이 원본 말풍선을 가리지 않게.
  for (const item of waiting) {
    if (item.kind !== "message") continue;
    const previous = entries.get(item.id);
    if (previous?.kind === "message" && !previous.pending) continue;
    if (previous?.kind === "message" && previous.pending && !previous.copied && item.copied) continue;
    const speaker = resolve(item.speaker);
    const recipient = item.recipient ? resolve(item.recipient) : undefined;
    entries.set(item.id, resolvedEntry(item, recipient ? [speaker, recipient] : [speaker], () => ({ ...item, speaker, ...(recipient ? { recipient } : {}) })));
  }
  // 덧붙인 말이 제 말풍선(`via`)으로 선 보드 행위는 그 말풍선이 행위를 말한다 — 같은 행위의 빈 줄을 겹쳐 세우지 않는다.
  const voiced = [...entries.values()].flatMap((entry) => (entry.kind === "message" && entry.via && entry.at !== null ? [{ via: entry.via, kind: entry.speaker.kind, at: entry.at }] : []));
  for (const item of input.board?.events ?? []) {
    if (item.kind === "board-action" && item.voicedAs && item.at !== null) {
      const { voicedAs, at } = item;
      if (voiced.some((message) => message.via === voicedAs && message.kind === item.speaker.kind && Math.abs(message.at - at) <= VOICED_ACT_WINDOW_MS)) continue;
    }
    // 보드가 지은 말(자문)도 원장의 말처럼 발화자·받는 이를 명부의 표식으로 푼다.
    if (item.kind === "message") {
      const speaker = resolve(item.speaker);
      const recipient = item.recipient ? resolve(item.recipient) : undefined;
      entries.set(item.id, resolvedEntry(item, recipient ? [speaker, recipient] : [speaker], () => ({ ...item, speaker, ...(recipient ? { recipient } : {}) })));
      continue;
    }
    if (item.kind === "delegation") {
      const sender = resolve(item.sender);
      const recipients = item.recipients.map(resolve);
      entries.set(item.id, resolvedEntry(item, [sender, ...recipients], () => ({ ...item, sender, recipients })));
      continue;
    }
    entries.set(item.id, item);
  }
  // 시각을 모르는 대기 말은 대화 맨 아래에 선다. 지난 말 사이로 올라가면 "이미 처리된 말"로 읽힌다.
  const orderKey = (entry: GroupTimelineEntry): number => entry.kind === "message" && entry.pending && entry.at === null ? Number.MAX_SAFE_INTEGER : (entry.at ?? -Infinity);
  const ordered = [...entries.values()].sort((a, b) => orderKey(a) - orderKey(b) || a.id.localeCompare(b.id));
  const decision = input.board?.decision ?? null;
  const last = ordered.findLast((entry) => entry.kind === "message" && oneLine(entry.text));
  const preview: ConversationPreview | null = decision
    ? { kind: "decision", text: oneLine(decision.title), at: decision.createdAt }
    : last?.kind === "message" ? { kind: "message", text: oneLine(last.text), at: last.at, speaker: last.speaker } : null;
  const rootJournal = input.rootObjectiveId ? input.journals.get(input.rootObjectiveId) : undefined;
  const cliFailure = rootJournal?.cliFailure ?? null;
  const cliFailurePrompt = cliFailure ? (rootJournal?.lastHumanPrompt ?? null) : null;
  const stops = [...input.journals].flatMap(([objectiveId, journal]) => speakers.has(objectiveId) ? (journal.stops ?? []).map((at) => ({ objectiveId, at })) : []);
  return { rootObjectiveId: input.rootObjectiveId, entries: ordered, participants: input.participants,
    working: input.participants.filter((participant) => participant.activity === "running").map((participant) => participant.speaker),
    decision, holds: input.board?.holds ?? [], preview, loading: input.loading ?? false, truncated, unavailableObjectiveIds: input.unavailableObjectiveIds ?? [],
    ...(cliFailure ? { cliFailure, ...(cliFailurePrompt ? { cliFailurePrompt } : {}) } : {}),
    ...(stops.length > 0 ? { stops } : {}) };
}
