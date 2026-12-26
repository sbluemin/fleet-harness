import { ChromeContention, isChromeContention } from "../../browser/client/chrome-contention.js";
import { createElement } from "react";
import type { AgentChatTranscriptAttachment, AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import { CHROME_DISCONNECTED_CODE } from "../../browser/client/fleet-chrome-recovery.js";
import { FleetChromeRecoveryNote } from "../../browser/client/fleet-chrome-recovery-note.js";
import { splitQuotedPrompt } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { CONVERSATION_REFERENCE_MARK, type ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { type ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { Translate } from "@fleet-console/i18n";

import { skippedMessageReasons, undeliveredMessageSeqs, cliBlockedMessageSeqs } from "@fleet-console/protocol/features/commodore/shared/contracts/delivery";
import { commodoreCliCause } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { COMMODORES_TOOL_NAMES } from "@fleet-console/protocol/features/commodore/shared/tool-names";
import { stripCommodoreReportMarkers } from "@fleet-console/protocol/features/commodore/shared/report-markers";
import { isAdmiralDelegationEntry, type CommodoreAsk, type CommodoreLiveEvent, type CommodoreMessageReference, type CommodoreReport, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { CommodoreBoardObjective as Objective } from "../../objectives/shared/commodore-board-client.js";
import { commodoreLanguage, readCommodore } from "./commodore-state.js";
import type { AskCardEntry } from "../../execution/shared/conversation/ask-card.js";
import { ENDED_ASK_CODES } from "./commodore-ask.js";
import { commodoreEn, type CommodoreMessageKey } from "./i18n/index.js";
import { getT as getConsoleT } from "../../../core/client/src/i18n/index.js";
import { COMPACT_STATUS_CHIP_KEY } from "../../objectives/client/objective-status-chip.js";

export const clockTime = (at: number): string => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

type T = Translate<CommodoreMessageKey>;


/**
 * 사람의 말 한 줄의 문면과 참조 — 본문 속 지휘관 참조(`references`)는 그 자리의 토큰이다. 그룹 대화의 '@사령관'이 가리킨 목표
 * (`objective`)도 같은 토큰으로 본문 맨 앞에 선다(예전의 `[제목 · id]` 원문 접두). 서버는 본문의 표식 수와 참조 수가 같을 때만 기록하므로
 * 맨 앞 표식 하나를 더해도 짝이 맞는다.
 */
function messageWords(entry: Extract<CommodoreTranscriptEntry, { kind: "message" }>): { readonly text: string; readonly references?: readonly ConversationReference[] } {
  const source: readonly CommodoreMessageReference[] = [...(entry.objective ? [entry.objective] : []), ...(entry.references ?? [])];
  const references: ConversationReference[] = source.map((ref) => {
    if (ref.kind === "peerObjective") return { id: ref.id, label: ref.title, kind: ref.kind, commodoreId: ref.commodoreId };
    if (ref.kind === "tool" || ref.kind === "tab") return { id: ref.id, label: ref.title, kind: ref.kind };
    if (ref.kind === "commodore") return { id: `commodore:${ref.id}`, label: ref.title, kind: "commodore" };
    if (ref.kind === "plugin") return { id: `plugin:${ref.id}`, label: ref.title, kind: "plugin" };
    if (ref.kind === "file") {
      const path = typeof ref.path === "string" ? ref.path : ref.id;
      return { id: `file:${path}`, label: ref.title, kind: "file", detail: path };
    }
    return { id: ref.id, label: ref.title };
  });
  const text = entry.objective ? `${CONVERSATION_REFERENCE_MARK}\n${entry.text}` : entry.text;
  return references.length ? { text, references } : { text };
}

/** 사령관 연락의 첨부 — 사본은 받는 사령관 보관소에만 둔다(`host/messaging.ts` 가 `save(input.to, …)`).
 * 보낸 쪽은 받는 쪽 보관소(`to.id`)를, 받은 쪽은 자기 보관소(보는 Theater)를 같은 messageId 로 가리킨다.
 * 첨부 경로 권한은 터미널 인가만 보므로(소유 검사 없음) 보낸 쪽이 받는 쪽 사본을 읽을 수 있다.
 * 사본이 없으면(옛 기록·trim·전송 실패) 그 자리는 404 — 전언 화면은 `hideLapsed` 로 그리지 않는다.
 * `preview.url`은 계약 경로로 두고, `ChatDispatchAttachments`가 허용 목록 검사 뒤 `serverMediaUrl`로 해석한다. */
function delegationImages(ownerCommodoreId: string, entry: Extract<CommodoreTranscriptEntry, { kind: "sent" } | { kind: "received" }>): readonly { readonly preview: { readonly id: string; readonly url: string } }[] | undefined {
  if (!entry.attachments?.length) return undefined;
  return entry.attachments.map(({ id }) => ({
    preview: {
      id,
      url: `/api/v1/commodore/attachment?${new URLSearchParams({ commodoreId: ownerCommodoreId, messageId: entry.messageId, attachmentId: id })}`,
    },
  }));
}

/** 미리보기는 기록 사본만 가리킨다 — 사본을 만들기 전의 옛 기록은 전달용 미리보기를 열지 않는다. */
function messageImages(theaterId: string, entry: Extract<CommodoreTranscriptEntry, { kind: "message" }>): readonly AgentChatTranscriptAttachment[] {
  return entry.attachments?.map(({ id, preview }) => preview && entry.messageId
    ? {
        preview: {
          id,
          url: `/api/v1/commodore/attachment?${new URLSearchParams({ commodoreId: readCommodore(theaterId).view?.commodoreId ?? "", messageId: entry.messageId, attachmentId: id })}`,
        },
      }
    : { reference: id }) ?? [];
}

/** 다른 표면(파일 문서)이 입력창에 붙여 보낸 인용은 문면 끝 줄로 실려 있다 — 말풍선 문면에서 떼어 인용 칩으로 세운다. */
function quotedMessageWords(entry: Extract<CommodoreTranscriptEntry, { kind: "message" }>) {
  const words = messageWords(entry);
  const split = splitQuotedPrompt(words.text);
  return { ...words, text: split.text, quotes: split.quotes };
}

/**
 * 사령관 기록 → 대화 중심 화면의 대화 어휘(SDK `ctx.chat.Conversation`). Objective 대화와 같은 문법이다: 사람의 말은 오른쪽 말풍선,
 * 사령관의 글은 왼쪽 말풍선(턴 안의 글마다 하나 — 그룹 대화의 저널과 같다), 보드에 반영된 행위는 가운데 행위 줄, 턴 중지·실패와 모델 대체는
 * 노트 줄이다. 보드를 읽기만 한 도구와 실패한 도구 시도(`ok === false`)는 실제 보드 변화를 만들지 않으므로 본류에 두지 않는다. 메신저처럼 대화만 남도록
 * 깨움·세션 교대(열림·재시작·멈춤)·문맥 압축 같은 실행 경과도 세우지 않는다.
 * 라이브 글자 흐름은 마지막 확정 줄 뒤의 흐르는 말풍선 하나다.
 */
export function commodoreConversationEntries(t: T, theaterId: string, entries: readonly CommodoreTranscriptEntry[], live: readonly CommodoreLiveEvent[], objectives: readonly Objective[], asks?: readonly CommodoreAsk[], finished: readonly Objective[] | null = null, name = t("commodore.name"), clearedAt: number | null = null, archived?: CommodoreObjectiveIndex["archived"]): readonly AgentConversationEntry[] {
  const commodore: ConversationSpeaker = { kind: "commodore", commodoreId: theaterId, name };
  const mentionResults = new Map(entries.flatMap((entry) => entry.kind === "mention-result" ? [[entry.messageSeq, entry.unrelayed] as const] : []));
  const human: ConversationSpeaker = { kind: "human", name: "Human" };
  const undelivered = undeliveredMessageSeqs(entries);
  const skipped = skippedMessageReasons(entries);
  // CLI가 없거나 로그인이 없어 처리되지 못한 말 — 말풍선 아래 「보내지 못함」과 원인 카드가 함께 선다.
  const cliBlocked = cliBlockedMessageSeqs(entries);
  const hiddenFailures = supersededFailureIndices(entries);
  // 이 말 뒤에 깨움이 없으면 아직 다음 턴이 집어가지 않았다. 깨움이 뒤에 서면 그 말이 처리되기 시작한 것이다.
  // 도는 턴이 집은 말(delivered)은 이미 읽혔고, 다시 실린 말(requeued)은 그 뒤의 깨움이 집을 때까지 기다린다.
  const lastWakeSeq = entries.reduce((max, entry) => entry.kind === "wake" ? Math.max(max, entry.seq) : max, -1);
  const delivered = new Set(entries.flatMap((entry) => (entry.kind === "delivered" ? entry.seqs : [])));
  const requeuedWaiting = new Set(entries.flatMap((entry) => (entry.kind === "requeued" && entry.seq > lastWakeSeq ? entry.seqs : [])));
  const index: CommodoreObjectiveIndex = { live: objectives, finished, archived };
  const out: AgentConversationEntry[] = [];
  let replyTurn: string | undefined;
  // 실패한 턴의 1줄 요약 — 바로 뒤의 재시도 예약(error 줄)이 같은 실패를 한 줄로 잇는다.
  let failureDetail: string | undefined;
  // 보관 성공 전용 archive/remove 도구는 후속 사령관 응답의 보고 목표 줄로 통합한다.
  let pendingArchiveTools: Extract<CommodoreTranscriptEntry, { kind: "tool" }>[] = [];
  let chromeNoteTurn: string | undefined;
  for (const [position, entry] of entries.entries()) {
    // 1:1 대화 뷰는 제독 위임 턴 줄(요청·답·결과)을 그리지 않는다 — 위임 결과는 제독 화면 몫이다.
    if (isAdmiralDelegationEntry(entry)) continue;
    switch (entry.kind) {
      case "message": {
        const { text, references, quotes } = quotedMessageWords(entry);
        const attachments = [...messageImages(theaterId, entry), ...quotes.map((quote) => ({ quote }))];
        const unrelayed = mentionResults.get(entry.seq);
        const skippedReason = skipped.get(entry.seq);
        const blocked = cliBlocked.has(entry.seq);
        out.push({ kind: "message", id: `c${entry.seq}`, at: entry.at, objectiveId: "", speaker: human, text, streaming: false, ...(references ? { references } : {}),
          ...(skippedReason ? { deliveryNote: t("commodore.message.skipped") } : unrelayed?.length ? { deliveryNote: t("commodore.message.unrelayed", { names: unrelayed.map((peer) => peer.alias).join(", ") }) } : blocked ? { deliveryNote: t("commodore.cli.notSent") } : {}),
          ...(attachments?.length ? { attachments } : {}), ...(!blocked && undelivered.has(entry.seq) && !skippedReason ? { undelivered: true as const } : {}),
          ...((entry.seq > lastWakeSeq || requeuedWaiting.has(entry.seq)) && !undelivered.has(entry.seq) && !skippedReason && !blocked && !delivered.has(entry.seq) ? { pending: true as const } : {}) });
        break;
      }
      case "sent":
      case "received": {
        const peer = entry.kind === "sent" ? entry.to : entry.from;
        const other: ConversationSpeaker = { kind: "commodore", commodoreId: peer.id, name: peer.alias };
        const owner = entry.kind === "sent" ? entry.to.id : (readCommodore(theaterId).view?.commodoreId ?? theaterId);
        const attachments = delegationImages(owner, entry);
        out.push({ kind: "delegation", id: `c${entry.seq}`, at: entry.at, sender: entry.kind === "sent" ? commodore : other,
          recipients: [entry.kind === "sent" ? other : commodore], text: entry.text, result: entry.kind === "sent" && entry.error ? errorWord(t, entry.error) : "",
          ok: entry.kind === "received" || entry.ok, received: entry.kind === "received",
          ...(entry.kind === "sent" ? { via: "sent" as const } : {}),
          ...(attachments ? { attachments } : {}) });
        break;
      }
      case "text": {
        const text = stripCommodoreReportMarkers(entry.text);
        if (text.trim()) {
          replyTurn = entry.turnId;
          const report = pendingArchiveTools.length > 0
            ? mergeArchiveReport(entry.report, pendingArchiveTools, `archive:c${entry.seq}`)
            : entry.report;
          pendingArchiveTools = [];
          out.push({ kind: "message", id: `c${entry.seq}`, at: entry.at, objectiveId: "", speaker: commodore, text, format: "markdown", streaming: false,
            ...(report ? { report: withArchivedTargets(report, index) } : {}) });
        }
        break;
      }
      case "read-media": {
        const last = out.at(-1);
        const media = { id: entry.id, recording: entry.recording === true };
        if (last?.kind === "message" && last.speaker === commodore && replyTurn === entry.turnId) {
          out[out.length - 1] = { ...last, readMedia: [...(last.readMedia ?? []), media] };
        } else {
          out.push({ kind: "message", id: `c${entry.seq}`, at: entry.at, objectiveId: "", speaker: commodore, text: "", streaming: false, readMedia: [media] });
        }
        replyTurn = entry.turnId;
        break;
      }
      case "tool":
        if (isPureArchivedTool(entry)) pendingArchiveTools.push(entry);
        // 플릿 크롬이 끊겨 거절된 도구는 그 턴에 한 줄만 세우고, 그 줄이 설정 → 브라우저 바로가기를 단다.
        if (entry.ok === false && isChromeContention(entry.error)) {
          out.push({ kind: "note", id: "chrome:" + entry.seq, at: entry.at, text: "",
            render: createElement(ChromeContention, { code: entry.error, scope: "commodore:" + theaterId, at: entry.at, language: commodoreLanguage() }),
          });
          break;
        }
        if (entry.ok === false && entry.error === CHROME_DISCONNECTED_CODE && chromeNoteTurn !== (entry.turnId ?? `seq:${entry.seq}`)) {
          chromeNoteTurn = entry.turnId ?? `seq:${entry.seq}`;
          out.push({
            kind: "note", id: `c${entry.seq}`, at: entry.at, text: t("commodore.log.chromeDisconnected"),
            render: createElement(FleetChromeRecoveryNote, { language: commodoreLanguage() }),
          });
        }
        break;
      case "result":
        pendingArchiveTools = [];
        if (entry.outcome === "error") {
          if (hiddenFailures.has(position)) { failureDetail = undefined; break; }
          // 바로 뒤의 재시도 예약(error 줄)이 같은 실패다 — 두 줄 경고 대신 그 한 줄에 요약을 실어 보낸다.
          if (retryTail(entries, position)) failureDetail = entry.detail;
          else out.push({ kind: "note", id: `c${entry.seq}`, at: entry.at, tone: "warn", text: t("commodore.log.turnError", { reason: failureWord(t, entry.error, entry.detail) }) });
        }
        else if (entry.outcome === "cancelled") out.push({ kind: "note", id: `c${entry.seq}`, at: entry.at, text: t("commodore.log.turnStopped") });
        break;
      // 세션 교대 자체는 세우지 않고, 고른 모델 대신 다른 모델로 돈다는 안내만 남긴다 — 사람이 모델을 다시 골라야 할 수 있다.
      case "session": {
        pendingArchiveTools = [];
        const fallback = entry.reason ? fallbackWord(t, entry.reason) : "";
        if (fallback) out.push({ kind: "note", id: `c${entry.seq}`, at: entry.at, text: fallback });
        break;
      }
      case "error": {
        pendingArchiveTools = [];
        const detail = failureDetail ?? entry.detail;
        failureDetail = undefined;
        if (hiddenFailures.has(position)) break;
        // CLI 원인은 대화 카드가 원인·해결·다시 보내기를 말한다 — 「오류 · …」 줄을 겹쳐 세우지 않는다.
        if (commodoreCliCause(entry.code)) break;
        const code = failureWord(t, entry.code, detail);
        out.push({ kind: "note", id: `c${entry.seq}`, at: entry.at, tone: "warn", text: entry.retryAt ? t("commodore.log.errorRetry", { code, time: clockTime(entry.retryAt) }) : t("commodore.log.error", { code }) });
        break;
      }
      // 다시 보내도 성공할 수 없어 건너뛴 말 — 말풍선 배지 옆에 사유와 다음 안내를 한 줄로 남긴다.
      case "skipped":
        out.push({ kind: "note", id: `c${entry.seq}`, at: entry.at, tone: "warn", text: t("commodore.log.skipped", { reason: failureWord(t, entry.code, entry.detail) }) });
        break;
      // 질문과 답변은 correlationId로 연결해 한 카드에 표시한다.
      case "ask": {
        const status = askStatusWord(t, entry.askId, asks);
        const target = objectiveTarget(t, index, entry.objective?.id, entry.objective?.title);
        const questions = entry.questions.map((question) => ({
          question: question.text,
          options: questionOptions(t, question),
        }));
        const record: AskCardEntry = {
          kind: "board-action", id: `c${entry.seq}`, at: entry.at, speaker: commodore, objectiveId: target.id ?? "",
          action: t("commodore.board.ask.logged"), actionKey: "ask", correlationId: entry.askId, target, ...(status ? { status: { text: status } } : {}),
          askBody: { reason: entry.reason, questions },
          text: [entry.reason, ...entry.questions.map((question, index) => questionLine(t, question, entry.questions.length > 1 ? index + 1 : 0))].join("\n\n"),
        };
        out.push(record);
        break;
      }
      case "ask-answered": {
        const answers = entry.answers.map((answer) => ({ question: answer.question, answer: answerWords(answer) }));
        const record: AskCardEntry = {
          kind: "board-action", id: `c${entry.seq}`, at: entry.at, speaker: human, objectiveId: "",
          action: t("commodore.board.ask.answered"), actionKey: "ask-answered", correlationId: entry.askId, target: {},
          askAnswers: answers,
          text: answers.map(({ question, answer }) => `${question}\n\n→ ${answer}`).join("\n\n"),
        };
        out.push(record);
        break;
      }
      case "wake":
        pendingArchiveTools = [];
        break;
      case "compacted":
      case "thinking":
      case "undelivered":
      case "delivered":
      case "requeued":
      case "unheard":
      case "wake-scope":
        break;
    }
  }
  return commodoreConversationLiveEntries(t, entries, live, withConsultations(t, out, commodore, objectives, finished, clearedAt), name, theaterId);
}

/**
 * 대화의 마지막 사건이 CLI 원인(없음·미로그인) 실패인가 — 그때만 원인 카드를 세운다. 뒤에 새 턴·새 말·성공 결말이
 * 서면 지난 실패이므로 카드를 내린다.
 */
export function commodoreCliFailure(entries: readonly CommodoreTranscriptEntry[]): "missing" | "signedout" | null {
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at]!;
    if (entry.kind === "error") return commodoreCliCause(entry.code);
    if (entry.kind === "result" || entry.kind === "wake" || entry.kind === "message" || entry.kind === "text" || entry.kind === "tool"
      || entry.kind === "session" || entry.kind === "ask" || entry.kind === "ask-answered" || entry.kind === "skipped" || entry.kind === "compacted") return null;
  }
  return null;
}

/**
 * 사령관 대화의 자문 표시 경계 — 상태가 아직 읽히지 않았으면(`view === null && clearedAt === null`) 불러오는 동안 지난 자문이
 * 잠깐 번쩍이지 않게 `Infinity` 로 가리고, 읽힌 뒤에는 저장된 비우기 시각(없으면 `null`)을 그대로 돌려준다.
 *
 * `page` 를 주면 자문도 대화 기록과 같은 쪽을 따른다 — 기록이 아직 오지 않았으면 가리고, 더 이전 쪽이 남아 있으면(`hasMore`)
 * 불러온 첫 줄보다 이른 자문은 가린다. 그 자문은 위로 올려 그 구간의 기록을 불러올 때 함께 선다. 경계는 배타(`at > cutoff`)라
 * 첫 줄과 같은 시각의 자문은 보인다.
 */
export function commodoreConsultationCutoff(
  view: { readonly state: { readonly transcriptClearedAt?: number | undefined } } | null,
  clearedAt: number | null,
  page?: { readonly entries: readonly { readonly at: number }[]; readonly hasMore: boolean; readonly transcriptLoaded: boolean },
): number | null {
  const cleared = clearedAt !== null ? clearedAt : view !== null ? view.state.transcriptClearedAt ?? null : Number.POSITIVE_INFINITY;
  if (!page) return cleared;
  if (!page.transcriptLoaded) return Number.POSITIVE_INFINITY;
  if (!page.hasMore) return cleared;
  const first = page.entries[0];
  if (!first) return Number.POSITIVE_INFINITY;
  return cleared === null ? first.at - 1 : Math.max(cleared, first.at - 1);
}

/**
 * 지휘관이 이 사령관에게 구한 자문 — 질문·답은 전언 줄(`자문 요청`/`자문 답변`)로 각자의 시각 자리에 끼우고, 본문은 슬라이드 창에서 읽는다.
 * 기록 줄이 아니라 보드의 자문 기록이 원천이다(깨움 줄은 대화에 서지 않는다). `clearedAt` 이 있으면 그 시각 이하의 줄만 사령관 대화에서 숨긴다(보드 기록은 그대로다).
 * 화면은 `commodoreConsultationCutoff` 에 읽은 쪽을 넘겨, 비우기 경계와 읽은 쪽의 첫 줄 중 늦은 쪽을 이 경계로 준다.
 */
function withConsultations(t: T, out: readonly AgentConversationEntry[], commodore: ConversationSpeaker, live: readonly Objective[], finished: readonly Objective[] | null, clearedAt: number | null = null): readonly AgentConversationEntry[] {
  const seen = new Set<string>();
  const consults: AgentConversationEntry[] = [];
  for (const objective of [...live, ...(finished ?? [])]) {
    if (seen.has(objective.id)) continue;
    seen.add(objective.id);
    const commander: ConversationSpeaker = { kind: "commander", name: t("commodore.consult.commander", { title: objective.title }), objectiveId: objective.id, objectiveExecutionMode: objective.executionMode };
    for (const consult of objective.consults ?? []) {
      const correlationId = `${objective.id}:${consult.id}`;
      if (clearedAt === null || consult.at > clearedAt) {
        consults.push({
          kind: "delegation",
          id: `consult:${objective.id}:${consult.id}:ask`,
          at: consult.at,
          sender: commander,
          recipients: [commodore],
          text: consult.question,
          result: "",
          received: true,
          via: "consult",
          correlationId,
        });
      }
      if (!consult.reply) continue;
      const { text, at } = consult.reply;
      if (clearedAt !== null && at <= clearedAt) continue;
      consults.push({
        kind: "delegation",
        id: `consult:${objective.id}:${consult.id}:reply`,
        at,
        sender: commodore,
        recipients: [commander],
        text: text ?? "",
        result: "",
        received: false,
        via: "consult-reply",
        correlationId,
        ...(text === null ? { noAdvice: true as const } : {}),
      });
    }
  }
  if (consults.length === 0) return out;
  // 기록 순서는 그대로 두고, 자문 줄만 시각이 처음으로 그보다 늦은 줄 앞에 끼운다.
  consults.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const merged: AgentConversationEntry[] = [];
  let next = 0;
  for (const entry of out) {
    while (next < consults.length && entry.at !== null && (consults[next]!.at ?? 0) < entry.at) merged.push(consults[next++]!);
    merged.push(entry);
  }
  merged.push(...consults.slice(next));
  return merged;
}

/** 확정 투영은 그대로 두고 같은 스트림 경계의 델타만 이어 붙인다. 목표가 없는 글로 보고 대상을 넘기지 않는다. */
export function commodoreConversationLiveEntries(t: T, entries: readonly CommodoreTranscriptEntry[], live: readonly CommodoreLiveEvent[], confirmed: readonly AgentConversationEntry[], name = t("commodore.name"), commodoreId?: string): readonly AgentConversationEntry[] {
  if (!live.length) return confirmed;
  const boundary = entries.findLast((entry) => entry.kind === "wake" || entry.kind === "result" || entry.kind === "session" || entry.kind === "error");
  if (boundary?.kind !== "wake") return confirmed;
  const speaker: ConversationSpeaker = { kind: "commodore", name, ...(commodoreId ? { commodoreId } : {}) };
  const groups: { key: string; report: CommodoreReport | undefined; text: string }[] = [];
  for (const event of live) {
    if (event.kind !== "text-delta" || !event.text) continue;
    const key = [event.turnId, event.source, event.threadObjectiveId, event.report?.blockId].join("\0");
    const last = groups.at(-1);
    if (last && last.key === key) {
      last.text += event.text;
    } else {
      groups.push({ key, report: event.report, text: event.text });
    }
  }
  const messages: Extract<AgentConversationEntry, { kind: "message" }>[] = [];
  for (const group of groups) {
    const text = stripCommodoreReportMarkers(group.text);
    if (!text) continue;
    const id = group.report ? `live:${group.report.blockId}` : messages.length ? `live:${messages.length}` : "live";
    messages.push({ kind: "message", id, at: null, objectiveId: "", speaker, text, format: "markdown", streaming: true, ...(group.report ? { report: group.report } : {}) });
  }
  return messages.length ? [...confirmed, ...messages] : confirmed;
}


/** 문맥 토큰을 사람이 읽는 크기로(1.2k·750k·1M). */
export function formatContextTokens(tokens: number): string {
  if (tokens < 1_000) return String(Math.round(tokens));
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    const text = millions < 10 ? millions.toFixed(1) : String(Math.round(millions));
    return `${text.endsWith(".0") ? text.slice(0, -2) : text}M`;
  }
  const thousands = tokens / 1_000;
  return thousands < 10 ? `${thousands.toFixed(1)}k` : `${Math.round(thousands)}k`;
}

/** 도구 action 낱말과 보드 행위 kind 의 대응표 — 다른 행위나 실패 호출이 이웃 행위의 `why` 를 잘못 물려받지 않게 거른다. */
const TOOL_ACTION_BOARD_KINDS: Readonly<Record<string, readonly string[]>> = {
  commence: ["commence"],
  plan: ["plan"],
  steer: ["steer"],
  complete: ["complete"],
  reopen: ["reopen"],
  extend: ["extend"],
  return: ["edit"],
  criteria_edit: ["edit"],
  promote: ["commence"],
  criteria_approve: ["criteria-approved"],
  criteria_reject: ["criteria-rejected"],
  criteria: ["criteria-approved", "criteria-rejected"],
  hand_off: ["hand-off"],
  hand_to_person: ["hand-off"],
  decision_update: ["decision"],
  followup: ["followup-selected"],
  followup_retry: ["followup-selected"],
  discard: ["followup-discarded"],
  followup_discard: ["followup-discarded"],
  followup_abandon: ["followup-discarded"],
  edit: ["edit"],
  edit_title: ["edit"],
  edit_brief: ["edit"],
  edit_due: ["edit"],
  mission_add: ["edit"],
  mission_patch: ["edit", "mission-reopened"],
  mission_remove: ["edit"],
  criterion_add: ["edit"],
  criterion_patch: ["edit"],
  criterion_remove: ["edit"],
  member: ["edit"],
  add: [],
  remove: [],
  merge: [],
  restore: [],
  archive: [],
  purge: [],
  stop: [],
  compact: [],
  message: [],
  create: [],
};

function findIndexedObjective(index: CommodoreObjectiveIndex, objectiveId: string | undefined): Objective | undefined {
  if (!objectiveId) return undefined;
  return index.live.find((candidate) => candidate.id === objectiveId) ?? index.finished?.find((candidate) => candidate.id === objectiveId);
}

/** 보관은 작업 상태보다 먼저 서고, 진행 신호가 아니므로 중립 톤이다. */
export function archivedTargetState(language: string) {
  return { text: getConsoleT(language === "ko" ? "ko" : "en")(COMPACT_STATUS_CHIP_KEY.archived), tone: "neutral" } as const;
}

/** 목표의 현재 실시간 상태 — 과거 액션명 대신 보드의 지금 상태를 배지로 표시한다. */
function objectiveLiveStatus(
  t: T,
  index: CommodoreObjectiveIndex,
  objectiveId: string | undefined,
): { readonly text: string; readonly tone: "active" | "done" | "warn" | "fail" | "neutral" } | undefined {
  const objective = findIndexedObjective(index, objectiveId);
  if (!objective || objective.removed) return undefined;
  if (objective.done) return { text: t("commodore.status.done"), tone: "done" };
  if (objective.awaitingReview) return { text: t("commodore.status.review"), tone: "warn" };
  if (objective.awaitingHandoff) return { text: t("commodore.status.handoff"), tone: "warn" };
  if (objective.stopped) return { text: t("commodore.status.stopped"), tone: "warn" };
  if (objective.planning) return { text: t("commodore.status.planning"), tone: "active" };
  if (objective.running || objective.commenced) return { text: t("commodore.status.running"), tone: "active" };
  return { text: t("commodore.status.pending"), tone: "neutral" };
}

/**
 * 행위 줄을 펼치면 서는 이유 — 도구 호출이 기록한 첨언(summary)·보드가 남긴 사령관의 「왜」·브리핑·승인된 기준 문구.
 * 실패한 도구 호출(`ok === false`)은 보드에 기록되지 않았으므로 이웃 행위의 이유를 빌리지 않는다.
 */
function actionReason(theaterId: string, index: CommodoreObjectiveIndex, tool: Extract<CommodoreTranscriptEntry, { kind: "tool" }>): string | undefined {
  if (tool.ok === false) return undefined;
  const directSummary = tool.summary?.trim();
  if (directSummary) return directSummary;
  const objective = findIndexedObjective(index, tool.objectiveId);
  if (!objective) return undefined;
  const mine = (by: unknown): by is { readonly kind: "commodore"; readonly commodoreId: string; readonly why?: string } =>
    typeof by === "object" && by !== null && (by as { kind?: unknown }).kind === "commodore" && (by as { commodoreId?: unknown }).commodoreId === theaterId;
  if (tool.action === "add") {
    const why = mine(objective.addedBy) ? objective.addedBy.why?.trim() : undefined;
    return why || objective.brief?.trim() || undefined;
  }
  const allowedKinds = tool.action && Object.hasOwn(TOOL_ACTION_BOARD_KINDS, tool.action) ? TOOL_ACTION_BOARD_KINDS[tool.action] : undefined;
  if (tool.action === "criteria_approve" || tool.action === "criteria_reject") {
    const windowMatches = (objective.actions ?? []).filter(
      (action) => mine(action.by) && (allowedKinds === undefined || allowedKinds.includes(action.kind)) && Math.abs(action.at - tool.at) <= 60_000,
    );
    let best: (typeof windowMatches)[number] | undefined;
    for (const candidate of windowMatches) {
      if (!best || Math.abs(candidate.at - tool.at) < Math.abs(best.at - tool.at)) best = candidate;
    }
    if (!best) return undefined;
    // approve("all") 는 보드에서 한 번의 동기 reduce 로 같은 시각(수 ms 안)에 여러 건을 기록한다.
    // 1분 안에 따로 호출한 다른 승인·거절 호출과 섞이지 않도록 가장 가까운 호출 묶음만 취한다.
    const matched = tool.action === "criteria_approve"
      ? windowMatches.filter((action) => Math.abs(action.at - best.at) <= 500)
      : [best];
    const whys = matched.map((action) => (mine(action.by) ? action.by.why?.trim() : "")).filter((v): v is string => Boolean(v));
    if (whys.length > 0) return whys.join("\n");
    const proposals = matched.map((action) => action.proposalText?.trim()).filter((v): v is string => Boolean(v));
    if (proposals.length === 1) return proposals[0];
    if (proposals.length > 1) return proposals.map((item) => `- ${item}`).join("\n");
    return undefined;
  }
  const candidates = tool.action === "answer"
    ? objective.decisions.flatMap((decision) => (mine(decision.by) ? [{ at: decision.at, why: decision.by.why }] : []))
    : (objective.actions ?? []).flatMap((action) => (mine(action.by) && (allowedKinds === undefined || allowedKinds.includes(action.kind)) ? [{ at: action.at, why: action.by.why }] : []));
  let best: { readonly at: number; readonly why?: string | undefined } | undefined;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate.at - tool.at);
    if (distance <= 60_000 && (!best || distance < Math.abs(best.at - tool.at))) best = candidate;
  }
  const matchedWhy = best?.why?.trim();
  if (matchedWhy) return matchedWhy;
  if (tool.action === "plan") return objective.planRequest?.trim() || undefined;
  return undefined;
}

/** 가리킨 시각까지 표시된 마지막 대화 항목. 아직 없으면 이전 기록을 더 읽는다. */
export function commodoreConversationTarget(entries: readonly AgentConversationEntry[], at: number): string | null {
  let found: string | null = null;
  for (const entry of entries) {
    if (entry.at === null) continue;
    if (entry.at <= at) found = entry.id;
    else break;
  }
  return found;
}

function isPureArchivedTool(entry: Extract<CommodoreTranscriptEntry, { kind: "tool" }>): boolean {
  return entry.ok !== false && (entry.action === "archive" || entry.action === "remove") && !!entry.archived?.length && !entry.deletedCount;
}

function mergeArchiveReport(
  existing: CommodoreReport | undefined,
  tools: readonly Extract<CommodoreTranscriptEntry, { kind: "tool" }>[],
  fallbackBlockId: string,
): CommodoreReport | undefined {
  const archived = tools.flatMap((tool) => tool.archived ?? []);
  if (!archived.length) return existing;
  const objectives = [...(existing?.objectives ?? [])];
  let changed = false;
  for (const item of archived) {
    const index = objectives.findIndex((entry) => entry.id === item.id);
    if (index >= 0) {
      const current = objectives[index]!;
      // 이미 호스트가 기록한 후속 상태(예: archive 뒤 restore)·갱신 제목은 보존하고, 상태 없는 구기록만 보완한다.
      if (!current.state) {
        objectives[index] = { ...current, state: "archive" };
        changed = true;
      }
      continue;
    }
    objectives.push({ id: item.id, title: item.title, state: "archive" });
    changed = true;
  }
  if (!changed) return existing;
  return existing ? { ...existing, objectives } : { blockId: fallbackBlockId, objectives };
}

export function commodoreBoardActionFromTool(
  t: T,
  theaterId: string,
  index: CommodoreObjectiveIndex,
  commodore: ConversationSpeaker,
  entry: Extract<CommodoreTranscriptEntry, { kind: "tool" }>,
): Extract<AgentConversationEntry, { kind: "board-action" }> | null {
  if (!entry.action || entry.ok === false) return null;
  // 자문 답은 자문 기록에, 보관은 후속 응답의 보고 목표에 표시한다.
  if (entry.action === "consult_answer" || entry.action === "archive" || entry.action === "remove" || isCreatedCommodoreTool(entry)) return null;
  const rawTarget = objectiveTarget(t, index, entry.objectiveId, entry.title);
  const target = entry.deletedCount && !rawTarget.id && entry.title ? { label: entry.title } : rawTarget;
  const targetState = rawTarget.archived
    ? archivedTargetState(commodoreLanguage() ?? "en")
    : objectiveLiveStatus(t, index, entry.objectiveId);
  return {
    kind: "board-action",
    id: `c${entry.seq}`,
    at: entry.at,
    speaker: commodore,
    objectiveId: target.id ?? "",
    action: actionWord(t, entry.action),
    actionKey: entry.action,
    target,
    ...(targetState ? { targetState } : {}),
    text: actionReason(theaterId, index, entry) ?? "",
  };
}

function isCreatedCommodoreTool(tool: Extract<CommodoreTranscriptEntry, { kind: "tool" }>): boolean {
  return COMMODORES_TOOL_NAMES.has(tool.name) && tool.action === "create" && tool.ok !== false && !!tool.commodoreId && !!tool.alias;
}

/** 답의 첫 줄. 접힌 줄·메인 1줄 알림 요약에서 마크다운 기호를 걷고 한 줄만 뽑는다. */
export function plainFirstLine(text: string): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\s*[-*]\s+/, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .trim();
}

/** 기록 줄은 보드와 완료 목록 외에 미완료 목표도 담긴 보관함 제목을 함께 본다. */
export interface CommodoreObjectiveIndex {
  readonly live: readonly Objective[];
  readonly finished: readonly Objective[] | null;
  /** 소유 사령관의 보관함. null이면 보드나 보관함을 아직 확인하지 못했다. */
  readonly archived?: ReadonlyMap<string, string> | null;
}

function withArchivedTargets(report: CommodoreReport, index: CommodoreObjectiveIndex): CommodoreReport {
  const { archived } = index;
  if (!archived?.size) return report;
  return { ...report, objectives: report.objectives.map((item) => {
    const title = archived.get(item.id);
    return title === undefined ? item : { ...item, title, state: "archive" };
  }) };
}

/**
 * 지금 제목을 우선하고 지워졌거나 합쳐진 목표는 이름만 남긴다. 보드·완료 목록·보관함을 다 읽기 전에는
 * 기록의 id 와 제목을 유지한다. 어디에도 없어도 삭제로 단정하지 않고 보드에 없다고만 알린다.
 */
export function objectiveTarget(t: T, index: CommodoreObjectiveIndex, objectiveId: string | undefined, title: string | undefined): { readonly id?: string; readonly label?: string; readonly archived?: boolean } {
  if (!objectiveId) return title ? { label: title } : {};
  const objective = findIndexedObjective(index, objectiveId);
  if (objective?.removed) return { label: objective.title };
  if (objective && !objective.archived) return { id: objective.id, label: objective.title };
  const label = index.archived?.get(objectiveId);
  if (label !== undefined) return { id: objectiveId, label, archived: true };
  if (objective) return { id: objective.id, label: objective.title, archived: true };
  if (index.finished === null || !index.archived) return { id: objectiveId, ...(title ? { label: title } : {}) };
  return { label: t("commodore.target.gone") };
}

/* ── 사령관의 질문 줄 ─────────────────────────────────────────────── */

type AskEntry = Extract<CommodoreTranscriptEntry, { kind: "ask" }>;
type AnsweredEntry = Extract<CommodoreTranscriptEntry, { kind: "ask-answered" }>;

/** 질문의 지금 — 상태에 남은 질문에서 읽는다. 보관 상한 밖으로 밀려난 질문은 모른다(말하지 않는다). */
function askStatusWord(t: T, askId: string, asks: readonly CommodoreAsk[] | undefined): string | null {
  const ask = asks?.find((candidate) => candidate.id === askId);
  if (!ask) return null;
  if (!ask.settled) return t("commodore.board.ask.status.open");
  return t(ask.settled.outcome === "withdrawn" ? "commodore.board.ask.status.withdrawn" : "commodore.board.ask.status.answered");
}

function questionOptions(t: T, question: AskEntry["questions"][number]): string {
  if (!question.options.length) return "";
  return `${question.options.join(" / ")}${question.multiSelect ? ` (${t("commodore.board.ask.multi")})` : ""}`;
}

/** 질문 한 줄 — 번호(여럿일 때), 질문, 선택지 이름(「 / 」로 잇는다), 여러 개 고르기 표시. */
function questionLine(t: T, question: AskEntry["questions"][number], n: number): string {
  const options = questionOptions(t, question);
  return `${n ? `${n}. ` : ""}${question.text}${options ? ` — ${options}` : ""}`;
}

const answerWords = (answer: AnsweredEntry["answers"][number]): string => [answer.selected.join(" · "), answer.text.trim()].filter(Boolean).join(" — ");

export function askMarkdown(t: T, entry: AskEntry, asks: readonly CommodoreAsk[] | undefined): string {
  const head = [`**${t("commodore.board.ask.logged")}**`, entry.objective?.title, askStatusWord(t, entry.askId, asks)].filter(Boolean).join(" · ");
  const lines = entry.questions.map((question, index) => `- ${questionLine(t, question, entry.questions.length > 1 ? index + 1 : 0)}`);
  return [head, `> ${entry.reason.replaceAll("\n", "\n> ")}`, ...lines].join("\n\n");
}

/**
 * 사람의 답 — 질문은 사령관 쪽 줄(물음)에 이미 서 있으므로 사람의 말풍선에는 고른 답과 쓴 말만 둔다. 질문이 여럿이면 물음의 번호를 그대로 붙인다.
 */
export function answeredText(entry: AnsweredEntry): string {
  const many = entry.answers.length > 1;
  return entry.answers.map((answer, index) => `${many ? `${index + 1}. ` : ""}${answerWords(answer) || "—"}`).join("\n");
}

export function errorWord(t: T, code: string): string {
  const key = `commodore.errorCode.${code}`;
  return Object.hasOwn(commodoreEn, key) ? t(key as CommodoreMessageKey) : t("commodore.errorCode.failed");
}

/**
 * 화면 동작(보내기·이름 바꾸기·세션)이 던진 오류의 한 낱말 — 이미 끝난 질문의 거절은 그 사유 낱말로, 꺼짐·비활성은 그 문구로 보인다.
 * 기록의 실패 줄을 옮기는 `failureWord` 와 달리 원문을 요약하지 않는다 — 동작 실패는 코드가 곧 사유다.
 */
export function actionFailureWord(t: T, error: unknown): string {
  const code = error instanceof Error ? error.message : "failed";
  if (ENDED_ASK_CODES.has(code) || code === "decision_ended") return errorWord(t, code);
  return code === "commodore_disabled" ? t("commodore.failed.disabled") : code === "commodore_inactive" ? t("commodore.failed.inactive") : t("commodore.failed", { code });
}

/**
 * 실패 한 줄의 이유 — 분류 코드는 코드별 문구로, 분류에 걸리지 않은 실패는 원문을 가린 1줄 요약으로 보인다.
 * 「턴 실패: 턴 실패」처럼 코드 문구와 요약이 겹치지 않게, 일반 코드(`turn_failed`)는 요약을 쓴다.
 */
export function failureWord(t: T, code: string | undefined, detail?: string): string {
  const known = code !== undefined && Object.hasOwn(commodoreEn, `commodore.errorCode.${code}`);
  if (known && code !== "turn_failed") return errorWord(t, code);
  // 옛 기록의 `error`는 코드가 아니라 원문이다 — 한 낱말 코드가 아니면 그 원문을 그대로 요약으로 쓴다.
  const summary = (detail ?? (code !== undefined && !/^[a-z][a-z0-9_]*$/.test(code) ? code : undefined))?.trim();
  return summary || t("commodore.meta.error");
}

/**
 * 실패한 턴 바로 뒤의 재시도 예약 줄 — 둘은 같은 실패라 화면에는 한 줄로 선다.
 * 사이에 낀 세션 교대·압축 같은 안내는 건너뛰고, 새 턴(깨움·결말·말·글·도구)을 만나면 다른 사건으로 본다.
 */
function retryTail(entries: readonly CommodoreTranscriptEntry[], index: number): Extract<CommodoreTranscriptEntry, { kind: "error" }> | null {
  for (let at = index + 1; at < entries.length; at += 1) {
    const entry = entries[at]!;
    if (entry.kind === "error") return entry;
    if (entry.kind === "result" || entry.kind === "wake" || entry.kind === "message" || entry.kind === "text" || entry.kind === "tool" || entry.kind === "ask" || entry.kind === "ask-answered") return null;
  }
  return null;
}

/** 건너뛰기로 끝난 실패 구간 — 앞선 `result(error)`·`error` 줄은 같은 사유를 겹쳐 세우지 않는다. */
function supersededFailureIndices(entries: readonly CommodoreTranscriptEntry[]): ReadonlySet<number> {
  const hidden = new Set<number>();
  for (const [position, entry] of entries.entries()) {
    if (entry.kind !== "skipped" || !entry.seqs.length) continue;
    const floorSeq = Math.min(...entry.seqs);
    for (let i = position - 1; i >= 0; i -= 1) {
      const candidate = entries[i]!;
      if (candidate.seq < floorSeq) break;
      if (candidate.kind === "result" && candidate.outcome === "ok") break;
      if ((candidate.kind === "result" && candidate.outcome === "error") || candidate.kind === "error") hidden.add(i);
    }
  }
  return hidden;
}

/** 깨움 이유 — `code` 또는 `code:N` 토큰. 모르는 토큰(문장)은 그대로 보인다. */
export function reasonWord(t: T, reason: string): string {
  const match = /^([a-z][a-z-]*)(?::(\d+))?$/.exec(reason);
  if (!match) return reason;
  const key = `commodore.reason.${match[1]}`;
  return key in commodoreEn ? t(key as CommodoreMessageKey, { n: match[2] ?? "" }).trim() : reason;
}

/** 세션 기록의 로스터 폴백(`fallback:<reason>:<model>`) — 실제로 도는 모델과 사유. 다른 사유는 표시하지 않는다. */
export function fallbackWord(t: T, reason: string): string {
  const match = /^fallback:(model_off|roster_empty):(.+)$/u.exec(reason);
  if (!match) return "";
  return t(match[1] === "roster_empty" ? "commodore.log.fallback.rosterEmpty" : "commodore.log.fallback.modelOff", { model: match[2]! });
}

/** 보드 쓰기 행위의 낱말 — 낱말이 없는 action 도 내부 식별자 대신 일반 낱말로 선다. */
export function actionWord(t: T, action: string): string {
  const key = `commodore.action.${action}`;
  return Object.hasOwn(commodoreEn, key) ? t(key as CommodoreMessageKey) : t("commodore.action.unknown");
}
