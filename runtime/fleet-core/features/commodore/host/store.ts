import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { canonicalModelId } from "@fleet-console/protocol/features/models/shared/models";
import { isWorldAdmiralHat, type WorldAdmiralHat } from "@fleet-console/protocol/features/commodore/shared/avatars";
import {
  isWorldDistrictStyleVariant,
  isWorldVillageBiome,
  isWorldVillageEmblem,
  isWorldVillageLandmark,
  MAX_COMMODORE_WORLD_DISTRICTS,
  MAX_DISTRICT_NOTE_LEN,
  MAX_WORLD_DISTRICT_KEY_LEN,
  type WorldDistrictStyleVariant,
  type WorldVillageBiome,
  type WorldVillageEmblem,
  type WorldVillageLandmark,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { createCommodoreImages } from "./images.js";
import { hasPendingLegacyIntel, preservePendingLegacyIntel } from "./intel-migration.js";
import { createCommodoreMemory, writeFileAtomic, type CommodoreMemory } from "./memory.js";
import { createCommodoreMemoryConsolidation, type CommodoreMemoryConsolidation } from "./memory-consolidation-store.js";
import { hasPendingLegacyPlugins, preservePendingLegacyPlugins } from "./plugin-migration.js";
export { writeFileAtomic } from "./memory.js";

import { commodoreTheatersSchema } from "./entities.js";
import { CommodoreStoreError } from "./errors.js";
import { admiralLine, foldAdmiralLines, isAdmiralExchangeEntry } from "./admiral-lines.js";
import { migrateCommodoreState } from "./state-migration.js";
import type { CommodoreAdmiralLine } from "@fleet-console/protocol/features/commodore/shared/admiral-exchange";
import type { CommodoreLastMessage, CommodoreReplySummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { pairedCliFailureError, unheardWakes, type CommodoreUnheardWakes } from "@fleet-console/protocol/features/commodore/shared/contracts/delivery";
import { commodoreLastMessage, isCountableCommodoreReply } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { EMPTY_COMMODORE_STATE, EMPTY_RUN_TOTALS, MAX_DESCRIPTION, MAX_KEPT_ASKS, MAX_OPEN_ASKS, MAX_ASK_REASON, MAX_TRANSCRIPT_PAGE, type CommodoreAsk, type CommodoreCoordinates, type CommodoreErrand, type CommodoreEvent, type CommodoreRoutine, type RoutineInput, type RoutineUpdate, MAX_ERRANDS, MAX_ROUTINES, type CommodoreRunTotals, type CommodoreState, type CommodoreStateChange, type CommodoreTranscriptEntry, type CommodoreTranscriptInput, type CommodoreTranscriptTurnMeta, type CommodoreWorldState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { commodoreStateSchema, commodoreTranscriptEntrySchema, errandInputSchema, routineInputSchema } from "./schemas/types.js";

/**
 * 사령관 상태 저장소 — Console 데이터의 `commodore/<UUID>/` 하나.
 *
 * ```
 * commodore/state.json         자율 운영·설명·Theater 별 좌표
 * commodore/transcript.jsonl   사령관 기록(한 줄 한 항목, seq 단조 증가)
 * commodore/images/<메시지>/<첨부>.<확장자>   기록을 따라 보존·정리하는 이미지 사본
 * commodore/memory/…           사령관만 쓰는 fleet-memory(`memory.ts`)
 * ```
 *
 * 목표 저장소와 같은 원칙이다: Console 이 유일한 쓰는 쪽이라 잠금도 감시도 없고, 모든 변경은 `commit` 한 곳을 지나 tmp→rename
 * 으로 쓰인 뒤에야 캐시가 갈리고 마지막에 사건으로 방송된다. 기록은 덧붙이기만 하고, 파일이 자라면 최근 절반만 남긴다.
 */

export type DelegationRoute = (commodoreId: string, objectiveId?: string, origin?: string, turn?: string) => string | undefined;

export interface CommodoreStoreOptions {
  readonly route?: DelegationRoute;
  /** 사령관 엔티티 디렉터리. UUID를 모르거나 안전하게 읽을 수 없으면 null. */
  readonly dirOf: (commodoreId: string) => string | null;
  readonly commodoreIds?: () => readonly string[];
  readonly theatersOf: (commodoreId: string) => readonly { readonly path: string }[];
  readonly replaceTheatersInIndex?: (id: string, rows: readonly { readonly path: string }[]) => void;
  readonly theaterIdsOf: (commodoreId: string) => readonly string[];
  readonly emit: (event: CommodoreEvent) => void;
  readonly now?: () => number;
  /** 기록 사본의 Theater 별 총량 — 생략하면 제품 기본 상한이다. */
  readonly maxRetainedImageBytes?: number;
}

export interface CommodoreTranscriptPage {
  readonly entries: readonly CommodoreTranscriptEntry[];
  /** 더 오래된 항목이 남아 있다 — 첫 항목의 seq 를 `before` 로 넘겨 이어 읽는다. */
  readonly hasMore: boolean;
  readonly clearedThrough: number;
  /** `person`으로 읽은 쪽과 같은 구간에서 제독과 주고받은 줄. */
  readonly admiral?: readonly CommodoreAdmiralLine[];
}

export interface CommodoreStoreEventMeta {
  /** false 면 브라우저 방송은 유지하되 사령관 깨움만 건너뛴다. */
  readonly wake?: boolean;
}

export interface CommodoreStore {
  readonly route: DelegationRoute;
  forget(commodoreId: string): void;
  /** Theater 를 모르거나 폴더를 읽을 수 없으면 null. 없는 파일은 빈 상태다. */
  read(commodoreId: string): CommodoreState | null;
  setTheaters(commodoreId: string, rows: readonly { readonly path: string }[]): CommodoreState;
  announceCreated(commodoreId: string): void;
  setAlias(commodoreId: string, alias: string | null): CommodoreState;
  /** 더 월드 공유 외형·마을 꾸미기(`world.*`) 원자 병합 저장. 산타모자는 거부하며 사령관 턴을 깨우지 않는다. */
  setWorld(
    commodoreId: string,
    patch: {
      readonly giftHat?: WorldAdmiralHat | null | undefined;
      readonly villageBiome?: WorldVillageBiome | null | undefined;
      readonly villageLandmark?: WorldVillageLandmark | null | undefined;
      readonly villageEmblem?: WorldVillageEmblem | null | undefined;
      readonly districtStyle?: Readonly<Record<string, WorldDistrictStyleVariant | null>> | null | undefined;
      readonly districtNote?: Readonly<Record<string, string | null>> | null | undefined;
    },
    options?: { readonly ifUnset?: boolean },
  ): { readonly state: CommodoreState; readonly changed: boolean };
  /** 더 월드 마을 자리 번호를 저장한다. 사령관 턴을 깨우지 않는다. */
  setVillageSeat(commodoreId: string, seat: number): CommodoreState;
  routineAdd(commodoreId: string, input: RoutineInput): CommodoreRoutine;
  routineUpdate(commodoreId: string, routineId: string, input: RoutineUpdate, actor: "person" | "commodore"): CommodoreState;
  routineRemove(commodoreId: string, routineId: string, actor: "person" | "commodore"): CommodoreState;
  routinesRun(commodoreId: string, routineIds: readonly string[]): CommodoreState;
  routineNoticesRead(commodoreId: string, noticeIds: readonly string[]): void;
  /** 하던 일을 적거나 `errandId` 로 고친다. 고칠 때 링크를 생략하면 있던 링크를 지킨다. 위임은 처음 적을 때만 남긴다. */
  errandSave(commodoreId: string, input: Omit<CommodoreErrand, "id" | "admiralDelegationId">, errandId?: string, admiralDelegationId?: string): CommodoreErrand;
  /** 끝낸 일을 지운다. 같은 위임의 하던 일이 더 없으면 그 위임에 완료를 남긴다. */
  errandDone(commodoreId: string, errandId: string): void;
  /** 거둔 위임이 적어 둔 하던 일을 지운다. 남기면 새 세션이 이어서 한다. */
  errandsRecall(commodoreId: string, delegationId: string): void;
  /** 하던 일이 남은 채 사람이 턴을 멈췄는지 남긴다(`errandsHeld`). */
  errandsHold(commodoreId: string, held: boolean): void;
  /** 본문이 그대로면 rev 도 그대로다 — 같은 설명을 다시 저장해 사령관을 깨우지 않는다. `wake: false` 는 저장·방송하되 사령관 깨움만 건너뛴다. */
  setDescription(commodoreId: string, text: string, options?: { readonly wake?: boolean }): CommodoreState;
  setCoordinates(commodoreId: string, coordinates: CommodoreCoordinates | null): CommodoreState;
  /** 사령관이 만드는 목표의 지휘관 모델·강도·속도 — null 은 「라우팅」이다. */
  setCommander(commodoreId: string, commander: { readonly model: string; readonly effort?: string; readonly speed?: "standard" | "fast" | "ultrafast" } | null): CommodoreState;
  /** 사람이 이 Theater 를 보는 언어를 남긴다 — 같으면 아무 일도 없다. */
  setLanguage(commodoreId: string, language: "en" | "ko"): CommodoreState;
  /** 누적 셈을 더한다(세션 +1, 비용 +, 행위 +). 감독자가 턴 결과마다 부른다. */
  addRunTotals(commodoreId: string, delta: Partial<CommodoreRunTotals>): CommodoreState;
  /** 감독자가 세션을 거둔 뒤 부른다. 기록 파일을 지우되 설명·설정은 보존한다. */
  transcriptClear(commodoreId: string): CommodoreState;
  readonly images: ReturnType<typeof createCommodoreImages>;
  /** fleet-memory — 쓰기는 사령관 도구만, 화면은 읽기만 한다. 바뀌면 `memory` 사건이 나간다. */
  readonly memory: CommodoreMemory;
  /** fleet-memory 정리 저장소 — 후보 선별·더티/재시도 상태·가역 보관·CAS·복구·로컬 기록의 단일 소유자. */
  readonly memoryConsolidation: CommodoreMemoryConsolidation;
  transcriptAppend(commodoreId: string, input: CommodoreTranscriptInput, clientSendId?: string): CommodoreTranscriptEntry;
  delegationEntries(commodoreId: string, delegationId: string, afterSeq: number): readonly CommodoreTranscriptEntry[];
  /** `person`이면 사람의 1:1 대화로 읽는다 — 제독과 주고받은 줄은 `entries`와 `limit`에 넣지 않고 같은 구간의 것을 접어 `admiral`로 준다. 내부 소비자는 원장 전체를 읽는다. */
  transcriptRead(commodoreId: string, options?: { readonly limit?: number; readonly before?: number; readonly person?: boolean }): CommodoreTranscriptPage;
  /** 원장 검색용. 화면의 턴 경계 확장 없이 before 미만의 최근 limit개만 검증해 돌려준다. */
  transcriptScan(commodoreId: string, limit: number, before?: number): CommodoreTranscriptPage;
  /** 삭제 경계 뒤의 해당 요청과 그 턴의 공개 답변·결과만 돌려준다. */
  transcriptRequest(commodoreId: string, requestSeq: number): readonly CommodoreTranscriptEntry[];
  /** 마지막 세션이 듣지 못한 깨움 — 화면 페이지를 거슬러 올라가며 같은 파일을 다시 읽지 않는다. */
  transcriptUnheard(commodoreId: string): CommodoreUnheardWakes | null;
  /** Clear 경계 뒤 미처리 사령관 연락 — 한 번 읽어 복원하며 화면 페이지 상한을 적용하지 않는다. */
  pendingReceived(commodoreId: string): readonly Extract<CommodoreTranscriptEntry, { kind: "received" }>[];
  /** 턴은 마쳤지만 아직 끝나지 않은 제독 위임의 원래 요청. 끝났거나 거뒀거나 한 번도 턴을 마치지 않았으면 null이다. */
  unfinishedDelegation(commodoreId: string, delegationId: string): { readonly seq: number; readonly request: string } | null;
  /** 이 연락이 잇는 제독 위임. 그 위임의 턴에서 보낸 말에 대한 답이고, 그 위임이 아직 끝나지 않았을 때만 돌려준다. */
  repliedDelegation(commodoreId: string, mail: Pick<Extract<CommodoreTranscriptEntry, { kind: "received" }>, "from" | "replyTo">): { readonly id: string; readonly request: string } | null;
  /** 사령관이 목표를 완료한 턴에서 그 목표에 이어져 쓴 마무리 글과 완료 턴의 결말 여부. 무관한 대화·목표와 섞인 글은 싣지 않는다. */
  objectiveClosingReplies(
    commodoreId: string,
    objectiveIds: readonly string[],
    options?: { readonly afterSeq?: number; readonly afterAt?: number; readonly delegationId?: string },
  ): { readonly replies: Readonly<Record<string, string>>; readonly settled: readonly string[] };
  transcriptReplies(commodoreId: string): CommodoreReplySummary;
  /** 대화의 마지막 말(사람의 메시지나 사령관의 답) — 목록 요약이 싣는다. 처음 한 번만 파일을 읽고 이후는 덧붙임이 갈아 끼운다. */
  transcriptLast(commodoreId: string, from?: "commodore"): CommodoreLastMessage | null;
  /**
   * 사람에게 묻는다 — 기록에 `ask` 줄을 남긴다. 같은 목표에 같은 질문이 이미 서 있으면 그 질문을 그대로 둔다(reused).
   * 서 있는 질문이 상한(`MAX_OPEN_ASKS`)이면 `too_many_asks`.
   */
  askAdd(commodoreId: string, input: { readonly questions: readonly AskQuestionInput[]; readonly blockingMissionId?: string; readonly reason: string; readonly objective: { readonly id: string; readonly title: string } | null; readonly turnMeta?: CommodoreTranscriptTurnMeta }): { readonly state: CommodoreState; readonly ask: CommodoreAsk; readonly reused: boolean };
  /** 사령관이 질문을 거둔다. 이미 거둔 질문은 그대로(withdrawn false), 답한 질문은 `ask_already_answered`. */
  askWithdraw(commodoreId: string, askId: string): { readonly state: CommodoreState; readonly ask: CommodoreAsk; readonly withdrawn: boolean };
  /**
   * 사람의 답 — 모든 질문에 한 번에. 기록에 `ask-answered` 줄을 남긴다. 같은 답의 재전송은 그 결과를 그대로(repeated),
   * 다른 답은 `ask_already_answered`, 거둔 질문은 `ask_withdrawn`, 모르는 질문은 `unknown_ask`, 어긋난 답은 `invalid_answers`.
   */
  askAnswer(commodoreId: string, askId: string, answers: readonly AskAnswerInput[]): { readonly state: CommodoreState; readonly ask: CommodoreAsk; readonly repeated: boolean };
  /** 사령관이 답을 읽었다 — 답한 질문에 읽은 시각을 남긴다. */
  askRead(commodoreId: string, askIds: readonly string[]): CommodoreState;
  refreshAskRoutes(commodoreId: string): void;
  /** 저장된 상태를 읽을 수 있는 사령관 — 재시작 복원이 읽는다. 폴더를 읽을 수 없는 Theater 는 빠진다. */
  availableCommodores(): readonly string[];
  /** 서버 안 구독 — 감독자가 설명 변경을 깨움 이유로 받는다. 브라우저 방송(`emit`)과 별개다. */
  subscribe(listener: (event: CommodoreEvent, meta?: CommodoreStoreEventMeta) => void): () => void;
}

export interface AskQuestionInput {
  readonly previousAskId?: string | null | undefined;
  readonly header?: string | undefined;
  readonly text: string;
  readonly options: readonly { readonly label: string; readonly description?: string | undefined }[];
  readonly multiSelect?: boolean | undefined;
}
export interface AskAnswerInput {
  readonly questionId: string;
  readonly selectedOptionIds: readonly string[];
  readonly text: string;
}

/** 서 있는 질문은 모두, 끝난 질문은 최근 것부터 남긴다 — 순서는 물은 순서 그대로. */
function keptAsks(asks: readonly CommodoreAsk[]): CommodoreAsk[] {
  const settled = asks.filter((ask) => ask.settled).sort((a, b) => b.settled!.at - a.settled!.at);
  const dropped = new Set(settled.slice(Math.max(0, MAX_KEPT_ASKS - asks.filter((ask) => !ask.settled).length)).map((ask) => ask.id));
  return asks.filter((ask) => !dropped.has(ask.id));
}

/** 제독은 원본을 읽고 사령관 대화는 직접·단체방 질문만 읽는다. */
export function commodoreChatState(state: CommodoreState): CommodoreState {
  return state.asks?.some((ask) => ask.admiralDelegationId)
    ? { ...state, asks: state.asks.filter((ask) => !ask.admiralDelegationId) } : state;
}

/** 기록에 싣는 답 — 질문 원문, 고른 선택지 이름, 직접 쓴 말. */
export function askAnswerLines(ask: CommodoreAsk): { readonly question: string; readonly selected: readonly string[]; readonly text: string }[] {
  return (ask.settled?.answers ?? []).map((answer) => {
    const question = ask.questions.find((entry) => entry.id === answer.questionId);
    return { question: question?.text ?? "", selected: answer.selectedOptionIds.flatMap((id) => question?.options.filter((option) => option.id === id).map((option) => option.label) ?? []), text: answer.text };
  });
}

const STATE_FILE = "state.json";
const TRANSCRIPT_FILE = "transcript.jsonl";
/** 기록 파일이 이 크기를 넘으면 최근 절반만 남긴다. */
const TRANSCRIPT_COMPACT_BYTES = 4 * 1024 * 1024;
const DEFAULT_PAGE = 200;
/** 턴 경계(`wake`~`result`) 안에 속하는 기록 종류 — 페이지 절단이 이 안쪽이면 직전 여는 `wake`까지 함께 돌려준다. */
const TURN_BODY_KINDS: ReadonlySet<CommodoreTranscriptEntry["kind"]> = new Set([
  "wake-scope", "text", "thinking", "read-media", "tool", "result", "ask", "compacted", "delivered",
]);

export function createCommodoreStore(options: CommodoreStoreOptions): CommodoreStore {
  const now = options.now ?? Date.now;
  const states = new Map<string, CommodoreState>();
  const pendingLegacyIntel = new Map<string, { readonly intel: unknown; readonly sources?: unknown } | null>();
  const pendingLegacyPlugins = new Map<string, { readonly plugins?: unknown; readonly objectiveExcluded?: unknown } | null>();
  const summaries = new Map<string, {
    seq: number;
    last: CommodoreLastMessage | null;
    response: CommodoreLastMessage | null;
    replies: CommodoreReplySummary;
  }>();
  const listeners = new Set<(event: CommodoreEvent, meta?: CommodoreStoreEventMeta) => void>();

  const dirFor = (commodoreId: string): string => {
    const dir = options.dirOf(commodoreId);
    if (!dir) throw new CommodoreStoreError("theater_unavailable");
    return dir;
  };
  const imageOwner = (entry: CommodoreTranscriptEntry) => entry.kind === "read-media" ? entry.id
    : entry.kind === "message" || entry.kind === "received" ? entry.messageId : undefined;
  const images = createCommodoreImages((commodoreId) => {
    const dir = options.dirOf(commodoreId);
    if (!dir) throw new CommodoreStoreError("theater_unavailable");
    return dir;
  }, {
    maxBytes: options.maxRetainedImageBytes,
    messageSeqs: (commodoreId) => new Map(readTranscriptFile(path.join(dirFor(commodoreId), TRANSCRIPT_FILE)).flatMap((entry) => { const id = imageOwner(entry); return id ? [[id, entry.seq] as const] : []; })),
    // 미처리 수신(mail)은 전달 원본이므로 trim에서 지우지 않는다 — 받은 처리가 끝나면 보호가 풀려 다음 정리에 거둔다.
    // 제독 위임 이미지도 받는 쪽 사본이 유일한 원본이다 — 그 위임 턴이 끝나거나(실패 재시도 중은 유지) 격리될 때까지 trim에서 지킨다.
    // 종료로 끊긴 턴(cancelled)의 말은 미배달·재실음으로 다시 줄을 서므로 그 줄이 보호를 되살린다. 사람이 멈춘 턴은 말을 소비해 풀린 채 둔다.
    protectedMessageIds: (commodoreId) => {
      const pending = new Map<number, string>();
      const delegatedSeqs = new Map<string, number>();
      const delegatedCopies = new Map<number, string>();
      for (const entry of readTranscriptFile(path.join(dirFor(commodoreId), TRANSCRIPT_FILE))) {
        if (entry.kind === "received" && entry.messageId) pending.set(entry.seq, entry.messageId);
        else if (entry.kind === "received-read") for (const seq of entry.seqs) pending.delete(seq);
        else if (entry.kind === "message" && entry.admiralDelegationId && entry.messageId && entry.attachments?.length) {
          pending.set(entry.seq, entry.messageId);
          delegatedSeqs.set(entry.admiralDelegationId, entry.seq);
          delegatedCopies.set(entry.seq, entry.messageId);
        } else if (entry.kind === "result" && entry.admiralDelegationId && entry.outcome !== "error") {
          const seq = delegatedSeqs.get(entry.admiralDelegationId);
          if (seq !== undefined) pending.delete(seq);
        } else if (entry.kind === "skipped") {
          for (const seq of entry.seqs) if (delegatedCopies.has(seq)) pending.delete(seq);
        } else if (entry.kind === "undelivered" || entry.kind === "requeued") {
          for (const seq of entry.seqs) { const messageId = delegatedCopies.get(seq); if (messageId) pending.set(seq, messageId); }
        }
      }
      return new Set(pending.values());
    },
  });
  const pruneImages = (commodoreId: string, kept?: ReadonlySet<string>) => {
    try { images.prune(commodoreId, kept); }
    catch { console.warn("[objectives] commodore image cleanup failed; retained copies will be retried on the next cleanup"); }
  };
  const stateFile = (commodoreId: string) => path.join(dirFor(commodoreId), STATE_FILE);
  const transcriptFile = (commodoreId: string) => path.join(dirFor(commodoreId), TRANSCRIPT_FILE);

  // 기동 중 한 사령관의 깨움·최근 결과·미전달 메시지·연락을 연달아 복원한다.
  // 매번 경계와 원문을 확인하고 같은 동기 작업 안에서만 마지막 원장의 검증 결과를 재사용한다.
  let recovery: { file: string; raw: string; entries: CommodoreTranscriptEntry[] } | undefined;
  const readForRecovery = (commodoreId: string, begin = false): CommodoreTranscriptEntry[] => {
    const file = transcriptFile(commodoreId);
    const raw = readContainedFile(path.dirname(file), file, "transcript");
    if (!raw) return [];
    if (recovery?.file === file && recovery.raw === raw) return recovery.entries;
    const entries = parseTranscript(raw);
    if (begin && raw.length <= TRANSCRIPT_COMPACT_BYTES) {
      if (!recovery) queueMicrotask(() => { recovery = undefined; });
      recovery = { file, raw, entries };
    }
    return entries;
  };

  const load = (commodoreId: string): CommodoreState => {
    const cached = states.get(commodoreId);
    if (cached) return cached;
    const loaded = readStateFile(stateFile(commodoreId));
    states.set(commodoreId, loaded.state);
    pendingLegacyIntel.set(commodoreId, loaded.legacyIntel);
    pendingLegacyPlugins.set(commodoreId, loaded.legacyPlugins);
    return loaded.state;
  };

  const broadcast = (event: CommodoreEvent, meta?: CommodoreStoreEventMeta) => {
    options.emit(event);
    for (const listener of listeners) {
      try { listener(event, meta); } catch (error) { console.warn(`[objectives] commodore listener failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
  };

  /** 상태 한 건을 검증해 쓰고, 성공한 뒤에만 캐시를 갈고 방송한다. */
  const commit = (commodoreId: string, next: CommodoreState, change: CommodoreStateChange, nextTheaters?: readonly { readonly path: string }[], meta?: CommodoreStoreEventMeta): CommodoreState => {
    const parsed = commodoreStateSchema.safeParse(next);
    if (!parsed.success) throw new CommodoreStoreError("invalid_request");
    const file = stateFile(commodoreId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const theaters = commodoreTheatersSchema.parse(nextTheaters ?? options.theatersOf(commodoreId));
    const basePayload: Record<string, unknown> = { ...parsed.data, theaters };
    const cachedLegacyIntel = pendingLegacyIntel.get(commodoreId);
    const withLegacyIntel = cachedLegacyIntel === undefined
      ? preservePendingLegacyIntel(file, basePayload)
      : cachedLegacyIntel === null
        ? basePayload
        : { ...basePayload, ...cachedLegacyIntel };
    const cachedLegacyPlugins = pendingLegacyPlugins.get(commodoreId);
    const payload = cachedLegacyPlugins === undefined
      ? preservePendingLegacyPlugins(file, withLegacyIntel)
      : cachedLegacyPlugins === null
        ? withLegacyIntel
        : { ...withLegacyIntel, ...cachedLegacyPlugins };
    writeFileAtomic(file, JSON.stringify(payload));
    if (nextTheaters) options.replaceTheatersInIndex?.(commodoreId, theaters);
    states.set(commodoreId, parsed.data);
    broadcast({ op: "state", commodoreId, theaterIds: options.theaterIdsOf(commodoreId), state: parsed.data, change }, meta);
    return parsed.data;
  };

  // 순번·미리보기·답 수를 같은 원장 읽기에서 얻는다. 목록을 다시 그릴 때는 본문을 열지 않는다.
  const summarize = (id: string, entries: readonly CommodoreTranscriptEntry[]) => {
    const floor = load(id).transcriptClearedThrough ?? 0;
    let last: CommodoreLastMessage | null = null;
    let response: CommodoreLastMessage | null = null;
    let firstSeq = 0;
    let lastSeq = 0;
    let count = 0;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]!;
      if (entry.seq <= floor) break;
      if (!response) {
        const preview = commodoreLastMessage(entry);
        last ??= preview;
        if (preview?.from === "commodore") response = preview;
      }
      if (!isCountableCommodoreReply(entry)) continue;
      if (!count) lastSeq = entry.seq;
      firstSeq = entry.seq;
      count++;
    }
    const summary = { seq: Math.max(floor, entries.at(-1)?.seq ?? 0), last, response, replies: { firstSeq, lastSeq, count } };
    summaries.set(id, summary);
    return summary;
  };
  const summaryOf = (id: string) => summaries.get(id) ?? summarize(id, readForRecovery(id));

  const append = (commodoreId: string, input: CommodoreTranscriptInput, clientSendId?: string): CommodoreTranscriptEntry => {
    const summary = summaryOf(commodoreId);
    const entry = { ...input, seq: summary.seq + 1, at: now() } as CommodoreTranscriptEntry;
    const parsed = commodoreTranscriptEntrySchema.safeParse(entry);
    if (!parsed.success) throw new CommodoreStoreError("invalid_request");
    const file = transcriptFile(commodoreId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(parsed.data)}\n`, { mode: 0o600 });
    summary.seq = parsed.data.seq;
    const last = commodoreLastMessage(parsed.data);
    if (last) summary.last = last;
    if (last?.from === "commodore") summary.response = last;
    if (isCountableCommodoreReply(parsed.data)) {
      const { firstSeq, count } = summary.replies;
      summary.replies = { firstSeq: firstSeq || summary.seq, lastSeq: summary.seq, count: count + 1 };
    }
    const kept = compactIfLarge(file);
    if (kept) {
      summarize(commodoreId, kept);
      pruneImages(commodoreId, new Set(kept.flatMap((entry) => imageOwner(entry) ?? [])));
    }
    const dropped = parsed.data.kind === "skipped" ? delegationAt(readContainedFile(path.dirname(file), file, "transcript") ?? "", parsed.data.seqs) : undefined;
    broadcast({ op: "transcript", commodoreId, theaterIds: options.theaterIdsOf(commodoreId), entry: parsed.data, ...(dropped ? { droppedDelegationId: dropped } : {}), ...(clientSendId ? { clientSendId } : {}) });
    return parsed.data;
  };

  let trackNormalMemoryChange: ((commodoreId: string, change: "save" | "update" | "delete", ref: string) => void) | undefined;
  const memory = createCommodoreMemory({
    dirFor,
    now,
    writeFile: writeFileAtomic,
    onChange: (commodoreId, change, ref, meta) => {
      if ((meta?.source ?? "normal") === "normal" && change !== "verify") {
        trackNormalMemoryChange?.(commodoreId, change, ref);
      }
      broadcast({ op: "memory", commodoreId, theaterIds: options.theaterIdsOf(commodoreId), change, ref });
    },
  });
  const memoryConsolidation = createCommodoreMemoryConsolidation({
    dirFor,
    memory,
    now,
    writeFile: writeFileAtomic,
    emitMemoryChange: (commodoreId, change, ref) =>
      broadcast({ op: "memory", commodoreId, theaterIds: options.theaterIdsOf(commodoreId), change, ref }),
  });
  trackNormalMemoryChange = (commodoreId, change, ref) => {
    try { memoryConsolidation.recordNormalChange(commodoreId, change, ref); }
    catch (error) { console.warn(`[objectives] commodore memory change tracking failed: ${error instanceof Error ? error.message : String(error)}`); }
  };

  return {
    route: options.route ?? ((_id, _objective, origin, turn) => turn ?? origin),
    forget(commodoreId) { states.delete(commodoreId); pendingLegacyIntel.delete(commodoreId); pendingLegacyPlugins.delete(commodoreId); summaries.delete(commodoreId); },
    read(commodoreId) {
      try { return load(commodoreId); }
      catch (error) {
        if (error instanceof CommodoreStoreError && error.code === "theater_unavailable") return null;
        throw error;
      }
    },
    setTheaters(commodoreId, rows) {
      if (!options.replaceTheatersInIndex) throw new CommodoreStoreError("commodore_unavailable");
      const current = load(commodoreId);
      if (isDeepStrictEqual(options.theatersOf(commodoreId), rows)) return current;
      return commit(commodoreId, current, "theaters", rows);
    },
    announceCreated(commodoreId) { broadcast({ op: "state", commodoreId, theaterIds: options.theaterIdsOf(commodoreId), state: load(commodoreId), change: "created" }); },
    setAlias(commodoreId, alias) {
      const current = load(commodoreId);
      if ((current.alias ?? null) === alias) return current;
      const { alias: _alias, ...rest } = current;
      return commit(commodoreId, alias === null ? rest : { ...rest, alias }, "alias");
    },
    setWorld(commodoreId, patch, setOptions) {
      const current = load(commodoreId);
      const prevWorld: CommodoreWorldState = current.world ?? {};
      const nextWorld: CommodoreWorldState = {
        ...prevWorld,
        ...(prevWorld.districtStyle ? { districtStyle: { ...prevWorld.districtStyle } } : {}),
        ...(prevWorld.districtNote ? { districtNote: { ...prevWorld.districtNote } } : {}),
      };
      let changed = false;

      if (Object.hasOwn(patch, "giftHat") && patch.giftHat !== undefined) {
        if (patch.giftHat !== null && !isWorldAdmiralHat(patch.giftHat)) {
          throw new CommodoreStoreError("invalid_request");
        }
        if (!(setOptions?.ifUnset && prevWorld.giftHat !== undefined) && prevWorld.giftHat !== patch.giftHat) {
          nextWorld.giftHat = patch.giftHat;
          changed = true;
        }
      }
      if (Object.hasOwn(patch, "villageBiome") && patch.villageBiome !== undefined) {
        if (patch.villageBiome !== null && !isWorldVillageBiome(patch.villageBiome)) {
          throw new CommodoreStoreError("invalid_request");
        }
        if (!(setOptions?.ifUnset && prevWorld.villageBiome !== undefined) && prevWorld.villageBiome !== patch.villageBiome) {
          nextWorld.villageBiome = patch.villageBiome;
          changed = true;
        }
      }
      if (Object.hasOwn(patch, "villageLandmark") && patch.villageLandmark !== undefined) {
        if (patch.villageLandmark !== null && !isWorldVillageLandmark(patch.villageLandmark)) {
          throw new CommodoreStoreError("invalid_request");
        }
        if (!(setOptions?.ifUnset && prevWorld.villageLandmark !== undefined) && prevWorld.villageLandmark !== patch.villageLandmark) {
          nextWorld.villageLandmark = patch.villageLandmark;
          changed = true;
        }
      }
      if (Object.hasOwn(patch, "villageEmblem") && patch.villageEmblem !== undefined) {
        if (patch.villageEmblem !== null && !isWorldVillageEmblem(patch.villageEmblem)) {
          throw new CommodoreStoreError("invalid_request");
        }
        if (!(setOptions?.ifUnset && prevWorld.villageEmblem !== undefined) && prevWorld.villageEmblem !== patch.villageEmblem) {
          nextWorld.villageEmblem = patch.villageEmblem;
          changed = true;
        }
      }
      if (Object.hasOwn(patch, "districtStyle") && patch.districtStyle !== undefined) {
        if (patch.districtStyle === null) {
          if (!(setOptions?.ifUnset && prevWorld.districtStyle !== undefined)) {
            if (prevWorld.districtStyle === undefined || Object.keys(prevWorld.districtStyle).length > 0) {
              nextWorld.districtStyle = {};
              changed = true;
            }
          }
        } else {
          if (typeof patch.districtStyle !== "object" || Array.isArray(patch.districtStyle)) {
            throw new CommodoreStoreError("invalid_request");
          }
          for (const [key, value] of Object.entries(patch.districtStyle)) {
            if (key.length === 0 || key.length > MAX_WORLD_DISTRICT_KEY_LEN) {
              throw new CommodoreStoreError("invalid_request");
            }
            if (value !== null && !isWorldDistrictStyleVariant(value)) {
              throw new CommodoreStoreError("invalid_request");
            }
          }
          if (!(setOptions?.ifUnset && prevWorld.districtStyle !== undefined)) {
            const merged: Record<string, WorldDistrictStyleVariant> = { ...(prevWorld.districtStyle ?? {}) };
            for (const [key, value] of Object.entries(patch.districtStyle)) {
              if (value === null) {
                delete merged[key];
              } else {
                merged[key] = value;
              }
            }
            if (Object.keys(merged).length > MAX_COMMODORE_WORLD_DISTRICTS) {
              throw new CommodoreStoreError("invalid_request");
            }
            if (prevWorld.districtStyle === undefined || !isDeepStrictEqual(prevWorld.districtStyle, merged)) {
              nextWorld.districtStyle = merged;
              changed = true;
            }
          }
        }
      }
      if (Object.hasOwn(patch, "districtNote") && patch.districtNote !== undefined) {
        if (patch.districtNote === null) {
          if (!(setOptions?.ifUnset && prevWorld.districtNote !== undefined)) {
            if (prevWorld.districtNote === undefined || Object.keys(prevWorld.districtNote).length > 0) {
              nextWorld.districtNote = {};
              changed = true;
            }
          }
        } else {
          if (typeof patch.districtNote !== "object" || Array.isArray(patch.districtNote)) {
            throw new CommodoreStoreError("invalid_request");
          }
          for (const [key, value] of Object.entries(patch.districtNote)) {
            if (key.length === 0 || key.length > MAX_WORLD_DISTRICT_KEY_LEN) {
              throw new CommodoreStoreError("invalid_request");
            }
            if (value !== null && typeof value !== "string") {
              throw new CommodoreStoreError("invalid_request");
            }
          }
          if (!(setOptions?.ifUnset && prevWorld.districtNote !== undefined)) {
            const merged: Record<string, string> = { ...(prevWorld.districtNote ?? {}) };
            for (const [key, value] of Object.entries(patch.districtNote)) {
              if (value === null) {
                delete merged[key];
              } else {
                const trimmed = value.trim().slice(0, MAX_DISTRICT_NOTE_LEN);
                if (trimmed) {
                  merged[key] = trimmed;
                } else {
                  delete merged[key];
                }
              }
            }
            if (Object.keys(merged).length > MAX_COMMODORE_WORLD_DISTRICTS) {
              throw new CommodoreStoreError("invalid_request");
            }
            if (prevWorld.districtNote === undefined || !isDeepStrictEqual(prevWorld.districtNote, merged)) {
              nextWorld.districtNote = merged;
              changed = true;
            }
          }
        }
      }

      if (!changed) {
        return { state: current, changed: false };
      }
      const saved = commit(commodoreId, { ...current, world: nextWorld }, "world", undefined, { wake: false });
      return { state: saved, changed: true };
    },
    setVillageSeat(commodoreId, seat) {
      const current = load(commodoreId);
      if (current.world?.villageSeat === seat) return current;
      return commit(commodoreId, { ...current, world: { ...current.world, villageSeat: seat } }, "world", undefined, { wake: false });
    },
    routineAdd(commodoreId, input) {
      const current = load(commodoreId);
      const parsed = routineInputSchema.safeParse(input);
      if (!parsed.success || (input.schedule.kind === "once" && input.schedule.at <= now())) throw new CommodoreStoreError("invalid_request");
      const routines = current.routines ?? [];
      if (routines.length >= MAX_ROUTINES) throw new CommodoreStoreError("routine_limit");
      if (routines.some((r) => r.name === parsed.data.name)) throw new CommodoreStoreError("routine_name_taken");
      const routine: CommodoreRoutine = { ...parsed.data, id: `r_${randomUUID()}`, enabled: true, createdAt: now(), updatedAt: now() };
      commit(commodoreId, { ...current, routines: [...routines, routine] }, "routines");
      return routine;
    },
    routineUpdate(commodoreId, routineId, input, actor) {
      const current = load(commodoreId);
      const routines = current.routines ?? [];
      const routine = routines.find((r) => r.id === routineId);
      if (!routine) throw new CommodoreStoreError("unknown_routine");
      if (actor === "commodore" && input.enabled === true && routine.pausedBy === "person") throw new CommodoreStoreError("routine_paused_by_person");
      const parsed = routineInputSchema.safeParse({ name: input.name ?? routine.name, task: input.task ?? routine.task, schedule: input.schedule ?? routine.schedule });
      if (!parsed.success || (input.schedule?.kind === "once" && input.schedule.at <= now())) throw new CommodoreStoreError("invalid_request");
      if (routines.some((r) => r.id !== routineId && r.name === parsed.data.name)) throw new CommodoreStoreError("routine_name_taken");
      const { pausedBy, ...rest } = routine;
      const enabled = input.enabled ?? routine.enabled;
      const pause = actor === "person" && input.enabled !== undefined ? !enabled : pausedBy === "person";
      const fields = { ...rest, ...parsed.data, enabled, ...(pause ? { pausedBy: "person" as const } : {}) };
      if (isDeepStrictEqual(routine, fields)) return current;
      const next = { ...fields, updatedAt: now() };
      return commit(commodoreId, { ...current, routines: routines.map((r) => r.id === routineId ? next : r) }, "routines");
    },
    routineRemove(commodoreId, routineId, actor) {
      const current = load(commodoreId);
      const routine = current.routines?.find((r) => r.id === routineId);
      if (!routine) throw new CommodoreStoreError("unknown_routine");
      return commit(commodoreId, { ...current, routines: current.routines!.filter((r) => r.id !== routineId),
        ...(actor === "person" ? { routineNotices: [...(current.routineNotices ?? []), { id: randomUUID(), name: routine.name }] } : {}),
      }, "routines");
    },
    routinesRun(commodoreId, routineIds) {
      const current = load(commodoreId);
      const ids = new Set(routineIds);
      return commit(commodoreId, { ...current, routines: (current.routines ?? []).flatMap((r) => !ids.has(r.id) || !r.enabled ? [r] : r.schedule.kind === "once" ? [] : [{ ...r, lastRunAt: now() }]) }, "routines");
    },
    routineNoticesRead(commodoreId, noticeIds) {
      const current = load(commodoreId);
      if (!noticeIds.length) return;
      const ids = new Set(noticeIds);
      commit(commodoreId, { ...current, routineNotices: (current.routineNotices ?? []).filter((n) => !ids.has(n.id)) }, "routines");
    },
    errandSave(commodoreId, input, errandId, admiralDelegationId) {
      const current = load(commodoreId);
      const errands = current.errands ?? [];
      const existing = errandId === undefined ? undefined : errands.find((item) => item.id === errandId);
      if (errandId !== undefined && !existing) throw new CommodoreStoreError("unknown_errand");
      if (!existing && errands.length >= MAX_ERRANDS) throw new CommodoreStoreError("errand_limit");
      const parsed = errandInputSchema.safeParse(input);
      if (!parsed.success) throw new CommodoreStoreError("invalid_request");
      const link = parsed.data.link ?? existing?.link;
      const origin = existing ? existing.admiralDelegationId : admiralDelegationId;
      // 모델이 매번 되받아 쓰는 id 라 짧게 둔다.
      const errand: CommodoreErrand = { id: existing?.id ?? `e_${randomUUID().slice(0, 8)}`, title: parsed.data.title, next: parsed.data.next, ...(link ? { link } : {}), ...(origin ? { admiralDelegationId: origin } : {}) };
      if (existing && isDeepStrictEqual(existing, errand)) return existing;
      commit(commodoreId, { ...current, errands: existing ? errands.map((item) => item.id === errand.id ? errand : item) : [...errands, errand] }, "errands");
      return errand;
    },
    errandDone(commodoreId, errandId) {
      const current = load(commodoreId);
      const errands = current.errands ?? [];
      const done = errands.find((item) => item.id === errandId);
      if (!done) throw new CommodoreStoreError("unknown_errand");
      const rest = errands.filter((item) => item.id !== errandId);
      const origin = done.admiralDelegationId;
      if (origin && !rest.some((item) => item.admiralDelegationId === origin)) {
        // 이미 완료로 보고한 위임의 답을 제목만으로 덮지 않는다. 거둔 위임은 제독의 원장이 거른다.
        const last = readForRecovery(commodoreId, true).findLast((entry) => (entry.kind === "result" || entry.kind === "delegation-report") && entry.admiralDelegationId === origin);
        if (!(last && "delegationReport" in last && last.delegationReport?.status === "completed")) {
          // 제목은 기다리던 때의 말("병합 대기")이라, 끝났다고 문장으로 적지 않으면 아직 남은 일로 읽힌다.
          const finished = current.language === "ko" ? `"${done.title}" 일을 끝까지 마쳤습니다.` : `Finished everything in "${done.title}".`;
          // 지우기 전에 남긴다. 사이에 꺼지면 하던 일이 남아 다시 끝낼 수 있고, 완료를 잃지 않는다.
          append(commodoreId, { kind: "delegation-report", admiralDelegationId: origin, delegationReport: { status: "completed", summary: [finished, done.link].filter(Boolean).join("\n") } });
        }
      }
      commit(commodoreId, { ...current, errands: rest }, "errands");
    },
    errandsRecall(commodoreId, delegationId) {
      const { errandsHeld, ...current } = load(commodoreId);
      const errands = current.errands ?? [];
      const rest = errands.filter((item) => item.admiralDelegationId !== delegationId);
      if (rest.length !== errands.length) commit(commodoreId, { ...current, errands: rest, ...(errandsHeld && rest.length ? { errandsHeld } : {}) }, "errands");
    },
    errandsHold(commodoreId, held) {
      const { errandsHeld = false, ...current } = load(commodoreId);
      const next = held && !!current.errands?.length;
      if (next !== errandsHeld) commit(commodoreId, next ? { ...current, errandsHeld: true } : current, "errands");
    },
    setDescription(commodoreId, text, options) {
      if (text.length > MAX_DESCRIPTION) throw new CommodoreStoreError("invalid_request");
      const current = load(commodoreId);
      if (current.description.text === text) return current;
      return commit(
        commodoreId,
        { ...current, description: { text, rev: current.description.rev + 1, updatedAt: now() } },
        "description",
        undefined,
        options?.wake === false ? { wake: false } : undefined,
      );
    },
    setCoordinates(commodoreId, coordinates) {
      const current = load(commodoreId);
      const { model: _model, effort: _effort, speed: _speed, fast: _fast, ...rest } = current;
      return commit(commodoreId, coordinates ? { ...rest, model: coordinates.model, effort: coordinates.effort, ...(coordinates.speed !== undefined ? { speed: coordinates.speed } : {}) } : rest, "coordinates");
    },
    setCommander(commodoreId, commander) {
      const current = load(commodoreId);
      const { commanderModel: _model, commanderEffort: _effort, commanderSpeed: _speed, commanderFast: _fast, ...rest } = current;
      if (!commander) return commit(commodoreId, rest, "commander");
      return commit(commodoreId, { ...rest, commanderModel: commander.model, ...(commander.effort ? { commanderEffort: commander.effort } : {}), ...(commander.speed !== undefined ? { commanderSpeed: commander.speed } : {}) }, "commander");
    },
    setLanguage(commodoreId, language) {
      const current = load(commodoreId);
      if (current.language === language) return current;
      return commit(commodoreId, { ...current, language }, "language");
    },
    addRunTotals(commodoreId, delta) {
      const current = load(commodoreId);
      const run = current.run ?? EMPTY_RUN_TOTALS;
      return commit(commodoreId, { ...current, run: { session: run.session + (delta.session ?? 0), costUsd: run.costUsd + (delta.costUsd ?? 0), actions: run.actions + (delta.actions ?? 0) } }, "run");
    },
    transcriptClear(commodoreId) {
      const current = load(commodoreId);
      const clearedThrough = summaryOf(commodoreId).seq + 1;
      // 삭제 도중 프로세스가 내려가도 남은 파일의 옛 줄을 읽지 않게 경계를 먼저 영속한다.
      const state = commit(commodoreId, { ...current, transcriptClearedThrough: clearedThrough, transcriptClearedAt: now() }, "clear");
      summarize(commodoreId, []);
      fs.rmSync(transcriptFile(commodoreId), { force: true });
      pruneImages(commodoreId);
      return state;
    },
    images,
    memory,
    memoryConsolidation,
    transcriptAppend: append,
    transcriptReplies(commodoreId) { return summaryOf(commodoreId).replies; },
    transcriptLast(commodoreId, from) {
      const summary = summaryOf(commodoreId);
      return from === "commodore" ? summary.response : summary.last;
    },
    delegationEntries(commodoreId, delegationId, afterSeq) {
      const floor = Math.max(afterSeq, load(commodoreId).transcriptClearedThrough ?? 0);
      const all = readForRecovery(commodoreId, true);
      const pairedErrors = new Set<number>();
      for (let at = 0; at < all.length; at += 1) {
        const entry = all[at]!;
        if (entry.seq <= floor || entry.kind !== "undelivered" || !entry.seqs.includes(afterSeq)) continue;
        const cliError = pairedCliFailureError(all, at);
        if (cliError && cliError.seq > floor) pairedErrors.add(cliError.seq);
      }
      return all.filter((entry) => entry.seq > floor && (
        // 실패 줄은 아래처럼 그 말의 미배달과 짝지은 것만 제독이 읽는다.
        ("admiralDelegationId" in entry && entry.admiralDelegationId === delegationId && entry.kind !== "error")
        || ((entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued") && entry.seqs.includes(afterSeq))
        || (entry.kind === "error" && pairedErrors.has(entry.seq))
      ));
    },
    transcriptScan(commodoreId, limit, before = Infinity) {
      const clearedThrough = load(commodoreId).transcriptClearedThrough ?? 0;
      const file = transcriptFile(commodoreId);
      const raw = readContainedFile(path.dirname(file), file, "transcript") ?? "";
      const entries: CommodoreTranscriptEntry[] = [];
      for (const entry of transcriptFromEnd(raw)) {
        if (entry.seq <= clearedThrough || entry.seq >= before) continue;
        if (entries.length === limit) return { entries: entries.reverse(), hasMore: true, clearedThrough };
        entries.push(entry);
      }
      return { entries: entries.reverse(), hasMore: false, clearedThrough };
    },
    transcriptRead(commodoreId, pageOptions) {
      const limit = Math.max(1, Math.min(MAX_TRANSCRIPT_PAGE, pageOptions?.limit ?? DEFAULT_PAGE));
      const clearedThrough = load(commodoreId).transcriptClearedThrough ?? 0;
      const file = transcriptFile(commodoreId);
      const raw = readContainedFile(path.dirname(file), file, "transcript") ?? "";
      const cached = recovery?.file === file && recovery.raw === raw ? recovery.entries : undefined;
      const before = pageOptions?.before;
      const entries: CommodoreTranscriptEntry[] = [];
      const exchanged: CommodoreAdmiralLine[] = [];
      let keep = limit;
      let seekWake = false;
      for (const entry of transcriptFromEnd(raw, cached)) {
        if (entry.seq <= clearedThrough || (before !== undefined && entry.seq >= before)) continue;
        if (pageOptions?.person) {
          const dropped = entry.kind === "skipped" ? delegationAt(raw, entry.seqs) : undefined;
          if (dropped || isAdmiralExchangeEntry(entry)) {
            const line = admiralLine(entry, dropped);
            if (line) exchanged.push(line);
            continue;
          }
        }
        entries.push(entry);
        if (entries.length < limit) continue;
        if (entries.length === limit) {
          // 역순이므로 페이지의 첫 턴 경계는 배열 끝에서 찾는다.
          const first = entries.findLast(({ kind }) => kind === "wake" || kind === "session" || TURN_BODY_KINDS.has(kind));
          seekWake = first !== undefined && TURN_BODY_KINDS.has(first.kind);
        } else if (!seekWake || entry.kind === "result" || entry.kind === "session") {
          break;
        } else if (entry.kind === "wake") {
          // 여는 줄을 찾은 경우에만 페이지를 확장한다. 그 앞의 유효한 한 줄로 hasMore를 판정한다.
          keep = entries.length;
          seekWake = false;
        }
      }
      const hasMore = entries.length > keep;
      if (hasMore) entries.length = keep;
      entries.reverse();
      return { entries: cached ? structuredClone(entries) : entries, hasMore, clearedThrough, ...(pageOptions?.person ? { admiral: admiralPage(raw, exchanged.reverse(), hasMore ? entries[0]!.seq : 0, clearedThrough) } : {}) };
    },
    transcriptRequest(commodoreId, requestSeq) {
      const cleared = load(commodoreId).transcriptClearedThrough ?? 0;
      if (requestSeq <= cleared) return [];
      // 화면 페이지 크기와 무관하게 원장을 한 번만 읽는다. 도구·생각 줄이 길어도 결과까지 찾는다.
      const source = readForRecovery(commodoreId, true);
      const index = source.findIndex((entry) => entry.seq === requestSeq && entry.kind === "message");
      if (index < 0) return [];
      const anchor = source[index]!;
      if (anchor.kind === "message" && anchor.admiralDelegationId) {
        return [anchor, ...source.slice(index + 1).filter((entry) =>
          (entry.kind === "text" || entry.kind === "result") && entry.admiralDelegationId === anchor.admiralDelegationId)];
      }
      const visible = [anchor];
      let turn: string | undefined;
      let started = false;
      // 이미 돌던 턴에는 이 요청의 delivered 뒤부터만 답변을 귀속한다.
      for (let i = index - 1; i >= 0; i--) {
        const prior = source[i]!;
        if (prior.seq <= cleared || prior.kind === "session" || prior.kind === "result") break;
        if (prior.kind === "wake") { turn = prior.turnId; break; }
      }
      for (let i = index + 1; i < source.length; i++) {
        const entry = source[i]!;
        if (entry.kind === "message") { visible.push(entry); break; }
        if ((entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued") && entry.seqs.includes(requestSeq)) break;
        if (entry.kind === "wake") {
          if (started || entry.source === "wake") break;
          turn = entry.turnId;
          started = true;
        } else if (entry.kind === "delivered" && entry.seqs.includes(requestSeq) && turn) {
          started = true;
        } else if (entry.kind === "text" || entry.kind === "result") {
          if (!started) {
            if (entry.kind === "result") turn = undefined;
            continue;
          }
          if (entry.turnId !== turn) break;
          visible.push(entry);
          if (entry.kind === "result") break;
        }
      }
      return structuredClone(visible);
    },
    transcriptUnheard(commodoreId) {
      const clearedThrough = load(commodoreId).transcriptClearedThrough ?? 0;
      const entries = readForRecovery(commodoreId, true);
      return unheardWakes(entries.filter((entry) => entry.seq > clearedThrough));
    },
    pendingReceived(commodoreId) {
      const clearedThrough = load(commodoreId).transcriptClearedThrough ?? 0;
      const pending = new Map<number, Extract<CommodoreTranscriptEntry, { kind: "received" }>>();
      const source = readForRecovery(commodoreId);
      for (const entry of source) {
        if (entry.seq <= clearedThrough) continue;
        if (entry.kind === "received") pending.set(entry.seq, entry);
        else if (entry.kind === "received-read") for (const seq of entry.seqs) pending.delete(seq);
      }
      const mail = [...pending.values()];
      return source === recovery?.entries ? structuredClone(mail) : mail;
    },
    repliedDelegation(commodoreId, { from, replyTo }) {
      if (!replyTo) return null;
      const entries = readForRecovery(commodoreId, true);
      const sent = entries.findLastIndex((entry) => entry.kind === "sent" && entry.ok && entry.messageId === replyTo && entry.to.id === from.id);
      // 턴은 하나씩 돈다. 보낸 줄 바로 앞의 깨움이 그 말을 한 턴이고, 사이에 결말이 있으면 턴 밖에서 보낸 말이다.
      const opened = entries.slice(0, Math.max(sent, 0)).findLast((entry) => entry.kind === "wake" || entry.kind === "result");
      const id = opened?.kind === "wake" ? opened.admiralDelegationId : undefined;
      const order = id && this.unfinishedDelegation(commodoreId, id);
      return id && order ? { id, request: order.request } : null;
    },
    unfinishedDelegation(commodoreId, delegationId) {
      const entries = readForRecovery(commodoreId, true);
      const result = entries.findLast((entry) => (entry.kind === "result" || entry.kind === "delegation-report") && entry.admiralDelegationId === delegationId);
      if (result?.kind !== "result" || result.outcome === "cancelled") return null;
      const status = result.outcome === "ok" ? result.delegationReport?.status : undefined;
      if (status === "completed" || status === "failed") return null;
      const order = entries.find((entry) => entry.kind === "message" && entry.admiralDelegationId === delegationId);
      if (order?.kind !== "message" || entries.some((entry) => entry.kind === "skipped" && entry.seq > order.seq && entry.seqs.includes(order.seq))) return null;
      return { seq: order.seq, request: order.text };
    },
    objectiveClosingReplies(commodoreId, objectiveIds, options) {
      if (!objectiveIds.length) return { replies: {}, settled: [] };
      const floor = Math.max(options?.afterSeq ?? 0, load(commodoreId).transcriptClearedThrough ?? 0);
      const afterAt = options?.afterAt ?? 0;
      const entries = readForRecovery(commodoreId, true).filter((entry) => entry.seq > floor && entry.at >= afterAt);
      const allowed = new Set(objectiveIds);
      const nonObjectiveWake = new Set(["message", "mail", "routine", "description", "description-proposal", "taskforce", "empty", "errands"]);
      const replies: Record<string, string> = {};
      const settled: string[] = [];

      for (const objectiveId of allowed) {
        const completeTool = entries.findLast((entry) =>
          entry.kind === "tool" && entry.action === "complete" && entry.ok !== false && entry.objectiveId === objectiveId && !!entry.turnId);
        if (!completeTool || completeTool.kind !== "tool" || !completeTool.turnId) continue;
        const turnId = completeTool.turnId;
        const turnEntries = entries.filter((entry) => "turnId" in entry && entry.turnId === turnId);
        const result = turnEntries.findLast((entry) => entry.kind === "result");
        if (!result || result.kind !== "result") continue;
        settled.push(objectiveId);
        if (result.outcome !== "ok") continue;

        const wake = turnEntries.find((entry) => entry.kind === "wake");
        if (!wake || wake.kind !== "wake") continue;
        // 다른 위임의 턴이나 사람 대화·연락·루틴·TF가 섞인 턴의 글은 싣지 않는다.
        if (wake.admiralDelegationId && wake.admiralDelegationId !== options?.delegationId) continue;
        if (entries.some((entry) => entry.kind === "delivered" && entry.seq > wake.seq && entry.seq < result.seq)) continue;
        const ownDelegationTurn = !!options?.delegationId && wake.admiralDelegationId === options.delegationId;
        if (!ownDelegationTurn) {
          if (wake.source !== "wake") continue;
          if (wake.reasons.some((token) => nonObjectiveWake.has(token.split(":")[0] ?? token))) continue;
        }

        const wakeScope = turnEntries.find((entry) => entry.kind === "wake-scope");
        const wokeOther = wakeScope?.kind === "wake-scope"
          ? wakeScope.woke.some((item) => !allowed.has(item.id)) || (wakeScope.wokeMore ?? 0) > 0
          : false;
        const touchedOther = turnEntries.some((entry) => entry.kind === "tool" && !!entry.objectiveId && !allowed.has(entry.objectiveId));
        const postTexts = turnEntries.filter((entry): entry is Extract<CommodoreTranscriptEntry, { kind: "text" }> =>
          entry.kind === "text" && entry.seq > completeTool.seq && !!entry.text.trim());
        const hasSeparatedOtherReport = postTexts.some((entry) =>
          !!entry.report?.objectives.length && entry.report.objectives.some((item) => !allowed.has(item.id)));

        const picked = postTexts.flatMap((entry) => {
          if (entry.admiralDelegationId && entry.admiralDelegationId !== options?.delegationId) return [];
          if (entry.report?.objectives.length) {
            if (!entry.report.objectives.some((item) => item.id === objectiveId)) return [];
            if (!entry.report.objectives.every((item) => allowed.has(item.id))) return [];
            if ((wokeOther || touchedOther) && !hasSeparatedOtherReport) return [];
            return [entry.text.trim()];
          }
          if (!wokeOther && !touchedOther && (entry.threadObjectiveId === objectiveId || wake.threadObjectiveId === objectiveId || ownDelegationTurn)) {
            return [entry.text.trim()];
          }
          return [];
        });
        if (picked.length) replies[objectiveId] = picked.join("\n\n");
      }
      return { replies, settled };
    },
    askAdd(commodoreId, input) {
      const reason = input.reason.trim();
      if (!reason || reason.length > MAX_ASK_REASON) throw new CommodoreStoreError("invalid_request");
      const current = load(commodoreId);
      const asks = current.asks ?? [];
      // 근거가 달라도 같은 목표에 같은 질문이 서 있으면 초안과 최초 요청을 그대로 둔다.
      const shape = (questions: readonly AskQuestionInput[]) =>
        questions.map((question) => ({ ...(question.header ? { header: question.header } : {}), text: question.text, options: question.options.map((option) => ({ label: option.label, ...(option.description ? { description: option.description } : {}) })), multiSelect: question.options.length > 0 && question.multiSelect === true }));
      const objectiveId = input.objective?.id ?? null;
      const same = asks.find((ask) => !ask.settled && ask.admiralDelegationId === input.turnMeta?.admiralDelegationId && ask.taskforceId === input.turnMeta?.taskforceId && ask.objectiveId === objectiveId && isDeepStrictEqual(shape(ask.questions), shape(input.questions)));
      if (same) return { state: current, ask: same, reused: true };
      if (asks.filter((ask) => !ask.settled).length >= MAX_OPEN_ASKS) throw new CommodoreStoreError("too_many_asks", undefined, { limit: MAX_OPEN_ASKS });
      const ask: CommodoreAsk = {
        id: `a_${randomUUID()}`, at: now(), reason, objectiveId,
        ...(input.turnMeta?.admiralDelegationId ? { admiralDelegationId: input.turnMeta.admiralDelegationId } : {}),
        ...(input.turnMeta?.taskforceId ? { taskforceId: input.turnMeta.taskforceId } : {}),
        ...(objectiveId && input.blockingMissionId ? { blockingMissionId: input.blockingMissionId } : {}),
        questions: shape(input.questions).map((question, index) => {
          const { previousAskId } = input.questions[index]!;
          return {
            id: randomUUID(), ...question,
            ...(previousAskId !== undefined ? { previousAskId } : {}),
            options: question.options.map((option) => ({ id: randomUUID(), ...option })),
          };
        }),
      };
      const state = commit(commodoreId, { ...current, asks: keptAsks([...asks, ask]) }, "asks");
      const turnMeta = input.turnMeta
        ? { ...(input.turnMeta.admiralDelegationId ? { admiralDelegationId: input.turnMeta.admiralDelegationId } : {}), ...(input.turnMeta.taskforceId ? { taskforceId: input.turnMeta.taskforceId } : {}), ...(input.turnMeta.turnId ? { turnId: input.turnMeta.turnId } : {}), ...(input.turnMeta.source ? { source: input.turnMeta.source } : {}), ...(input.turnMeta.threadObjectiveId ? { threadObjectiveId: input.turnMeta.threadObjectiveId } : {}) }
        : {};
      append(commodoreId, { kind: "ask", ...turnMeta, askId: ask.id, reason, questions: ask.questions.map((question) => ({ text: question.text, options: question.options.map((option) => option.label), multiSelect: question.multiSelect })), ...(input.objective ? { objective: { id: input.objective.id, title: input.objective.title.slice(0, 200) } } : {}) });
      return { state, ask, reused: false };
    },
    askWithdraw(commodoreId, askId) {
      const current = load(commodoreId);
      const ask = (current.asks ?? []).find((entry) => entry.id === askId);
      if (!ask) throw new CommodoreStoreError("unknown_ask");
      if (ask.settled?.outcome === "answered") throw new CommodoreStoreError("ask_already_answered");
      if (ask.settled) return { state: current, ask, withdrawn: false };
      const withdrawn: CommodoreAsk = { ...ask, settled: { at: now(), by: "commodore", outcome: "withdrawn" } };
      const state = commit(commodoreId, { ...current, asks: keptAsks((current.asks ?? []).map((entry) => (entry.id === askId ? withdrawn : entry))) }, "asks");
      return { state, ask: withdrawn, withdrawn: true };
    },
    askAnswer(commodoreId, askId, input) {
      const current = load(commodoreId);
      const ask = (current.asks ?? []).find((entry) => entry.id === askId);
      if (!ask) throw new CommodoreStoreError("unknown_ask");
      if (ask.settled?.outcome === "withdrawn") throw new CommodoreStoreError("ask_withdrawn");
      // 모든 질문에 정확히 한 번 — 고른 것은 그 질문의 선택지, 하나 고르기는 하나까지, 빈 답은 받지 않는다(결정 요청과 같은 규칙).
      const byQuestion = new Map(input.map((answer) => [answer.questionId, answer]));
      if (byQuestion.size !== input.length || input.length !== ask.questions.length) throw new CommodoreStoreError("invalid_answers");
      const answers = ask.questions.map((question) => {
        const answer = byQuestion.get(question.id);
        if (!answer) throw new CommodoreStoreError("invalid_answers");
        const picked = new Set(answer.selectedOptionIds);
        if (picked.size !== answer.selectedOptionIds.length || [...picked].some((id) => !question.options.some((option) => option.id === id)) || (!question.multiSelect && picked.size > 1)) throw new CommodoreStoreError("invalid_answers");
        if (picked.size === 0 && !answer.text.trim()) throw new CommodoreStoreError("invalid_answers");
        return { questionId: question.id, selectedOptionIds: question.options.filter((option) => picked.has(option.id)).map((option) => option.id), text: answer.text };
      });
      // 이미 답한 질문 — 같은 답의 재전송(응답을 잃은 재시도)은 그 결과를, 다른 답은 덮지 않고 거절한다.
      if (ask.settled) {
        if (!isDeepStrictEqual(ask.settled.answers, answers)) throw new CommodoreStoreError("ask_already_answered");
        return { state: current, ask, repeated: true };
      }
      const answered: CommodoreAsk = { ...ask, settled: { at: now(), by: "human", outcome: "answered", answers } };
      const state = commit(commodoreId, { ...current, asks: keptAsks((current.asks ?? []).map((entry) => (entry.id === askId ? answered : entry))) }, "asks");
      append(commodoreId, { kind: "ask-answered", ...(ask.admiralDelegationId ? { admiralDelegationId: ask.admiralDelegationId } : {}), askId, answers: askAnswerLines(answered) });
      return { state, ask: answered, repeated: false };
    },
    refreshAskRoutes(commodoreId) {
      const state = load(commodoreId);
      if (!state.asks?.length || !options.route) return;
      let changed = false;
      const asks = state.asks.map((ask) => {
        if (!ask.admiralDelegationId || ask.taskforceId || (ask.settled && (ask.readAt !== undefined || ask.settled.outcome !== "answered"))) return ask;
        const owner = this.route(commodoreId, ask.objectiveId ?? undefined, ask.admiralDelegationId, ask.admiralDelegationId);
        if (owner === ask.admiralDelegationId) return ask;
        changed = true;
        const { admiralDelegationId: _prior, ...rest } = ask;
        return owner ? { ...rest, admiralDelegationId: owner } : rest;
      });
      if (changed) commit(commodoreId, { ...state, asks }, "asks");
    },
    askRead(commodoreId, askIds) {
      const current = load(commodoreId);
      const unread = new Set(askIds);
      if (!(current.asks ?? []).some((ask) => unread.has(ask.id) && ask.settled?.outcome === "answered" && ask.readAt === undefined)) return current;
      const at = now();
      return commit(commodoreId, { ...current, asks: (current.asks ?? []).map((ask) => (unread.has(ask.id) && ask.settled?.outcome === "answered" && ask.readAt === undefined ? { ...ask, readAt: at } : ask)) }, "asks");
    },
    availableCommodores() {
      const ids = new Set<string>([...states.keys(), ...(options.commodoreIds?.() ?? [])]);
      const result: string[] = [];
      for (const commodoreId of ids) {
        try { load(commodoreId); result.push(commodoreId); }
        catch { /* 읽을 수 없는 Theater 는 복원 대상이 아니다 — 폴더가 돌아오면 다음 읽기가 다시 푼다. */ }
      }
      return result;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * 원장·상태 읽기의 실경로 경계 — 파일이 정규 파일이 아니거나(링크 등) dir 실경로
 * 밖을 가리키면 없는 것으로 본다(깨진 줄 건너뛰기와 같은 fail-closed). 없으면 null.
 */
function readContainedFile(dir: string, file: string, label: string): string | null {
  let stat: fs.Stats;
  try { stat = fs.lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    console.warn(`[objectives] commodore ${label} is not a regular file, ignored: ${file}`);
    return null;
  }
  try {
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(file);
    const relative = path.relative(realDir, realFile);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("outside");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    console.warn(`[objectives] commodore ${label} escapes its directory, ignored: ${file}`);
    return null;
  }
  try { return fs.readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function foldCommodoreModels(state: CommodoreState): CommodoreState {
  const model = state.model ? canonicalModelId(state.model) : state.model;
  const commanderModel = state.commanderModel ? canonicalModelId(state.commanderModel) : state.commanderModel;
  if (model === state.model && commanderModel === state.commanderModel) return state;
  return { ...state, ...(model ? { model } : {}), ...(commanderModel ? { commanderModel } : {}) };
}

function readStateFile(file: string): {
  readonly state: CommodoreState;
  readonly legacyIntel: { readonly intel: unknown; readonly sources?: unknown } | null;
  readonly legacyPlugins: { readonly plugins?: unknown; readonly objectiveExcluded?: unknown } | null;
} {
  const raw = readContainedFile(path.dirname(file), file, "state");
  if (raw === null) return { state: EMPTY_COMMODORE_STATE, legacyIntel: null, legacyPlugins: null };
  try {
    const record: unknown = JSON.parse(raw);
    if (record && typeof record === "object" && !Array.isArray(record)) {
      const obj = record as Record<string, unknown>;
      const { theaters: _theaters, ...state } = obj;
      const legacyIntel = hasPendingLegacyIntel(obj)
        ? { intel: obj.intel, ...(Object.hasOwn(obj, "sources") && obj.sources !== undefined ? { sources: obj.sources } : {}) }
        : null;
      const legacyPlugins = hasPendingLegacyPlugins(obj)
        ? {
            ...(Object.hasOwn(obj, "plugins") && obj.plugins !== undefined ? { plugins: obj.plugins } : {}),
            ...(Object.hasOwn(obj, "objectiveExcluded") && obj.objectiveExcluded !== undefined ? { objectiveExcluded: obj.objectiveExcluded } : {}),
          }
        : null;
      const parsed = commodoreStateSchema.safeParse(migrateCommodoreState(state));
      if (parsed.success) return { state: foldCommodoreModels(parsed.data), legacyIntel, legacyPlugins };
    }
  } catch { /* 아래에서 치운다 */ }
  console.warn(`[objectives] commodore state unreadable, set aside: ${file}`);
  try { fs.renameSync(file, `${file}.broken-${Date.now()}-${randomUUID()}`); } catch { /* 치우지 못해도 빈 상태로 간다 */ }
  return { state: EMPTY_COMMODORE_STATE, legacyIntel: null, legacyPlugins: null };
}

/** 깨진 줄은 건너뛴다 — 기록은 보여 주는 것이지 상태가 아니라 한 줄의 손상이 전체를 막지 않는다. */
function readTranscriptFile(file: string): CommodoreTranscriptEntry[] {
  const raw = readContainedFile(path.dirname(file), file, "transcript");
  return raw === null ? [] : parseTranscript(raw);
}

function parseTranscriptLine(line: string): CommodoreTranscriptEntry | undefined {
  if (!line.trim()) return;
  try {
    const parsed = commodoreTranscriptEntrySchema.safeParse(JSON.parse(line));
    if (parsed.success) return parsed.data;
  } catch { /* 손상된 줄은 건너뛴다. */ }
}

/** 복원 중 검증한 같은 원문이 있으면 재사용하고, 그 밖에는 필요한 줄까지만 뒤에서부터 검증한다. */
function* transcriptFromEnd(raw: string, cached?: readonly CommodoreTranscriptEntry[]): Generator<CommodoreTranscriptEntry> {
  if (cached) {
    for (let index = cached.length - 1; index >= 0; index--) yield cached[index]!;
    return;
  }
  let end = raw.length;
  while (end > 0) {
    const start = raw.lastIndexOf("\n", end - 1) + 1;
    const entry = parseTranscriptLine(raw.slice(start, end));
    end = start - 1;
    if (entry) yield entry;
  }
}

/** 이 말들이 제독의 위임인가. 위임은 한 건씩 돌므로 첫 말만 본다. 줄은 늘 `seq`로 시작한다. */
function delegationAt(raw: string, seqs: readonly number[]): string | undefined {
  const found = raw.lastIndexOf(`{"seq":${seqs[0]},`);
  const end = raw.indexOf("\n", found);
  const entry = found < 0 ? undefined : parseTranscriptLine(raw.slice(found, end < 0 ? undefined : end));
  return entry?.kind === "message" ? entry.admiralDelegationId : undefined;
}

/** 쪽의 구간에 든 주고받음. 앞 쪽에서 맡은 일이 이 구간에서 이어지면 그 요청의 글도 함께 준다. */
function admiralPage(raw: string, exchanged: readonly CommodoreAdmiralLine[], from: number, clearedThrough: number): readonly CommodoreAdmiralLine[] {
  const lines = foldAdmiralLines(exchanged.filter((line) => line.seq >= from));
  const asked = new Set(lines.flatMap((line) => line.kind === "request" ? [line.id] : []));
  const earlier: CommodoreAdmiralLine[] = [];
  for (const id of new Set(lines.map((line) => line.id))) {
    if (asked.has(id)) continue;
    // 위임의 첫 줄은 요청이다. 앞부분을 모두 검증하지 않고 그 줄만 읽는다.
    const found = raw.indexOf(JSON.stringify(id));
    const end = raw.indexOf("\n", found);
    const entry = found < 0 ? undefined : parseTranscriptLine(raw.slice(raw.lastIndexOf("\n", found) + 1, end < 0 ? undefined : end));
    const line = entry && entry.seq > clearedThrough ? admiralLine(entry) : null;
    if (line?.kind === "request") earlier.push({ ...line, earlier: true });
  }
  return [...earlier, ...lines];
}

function parseTranscript(raw: string): CommodoreTranscriptEntry[] {
  const entries: CommodoreTranscriptEntry[] = [];
  for (const line of raw.split("\n")) {
    const entry = parseTranscriptLine(line);
    if (entry) entries.push(entry);
  }
  return entries;
}

function compactIfLarge(file: string): readonly CommodoreTranscriptEntry[] | undefined {
  let size: number;
  try { size = fs.statSync(file).size; } catch { return; }
  if (size <= TRANSCRIPT_COMPACT_BYTES) return;
  const entries = readTranscriptFile(file);
  // 사령관 연락은 이 기록 자체가 미처리 큐다. 오래된 표시 이력을 줄여도 아직 읽지 않은 수신은 버리지 않는다.
  const read = new Set(entries.flatMap((entry) => entry.kind === "received-read" ? entry.seqs : []));
  const half = Math.floor(entries.length / 2);
  const kept = entries.filter((entry, index) => index >= half || (entry.kind === "received" && !read.has(entry.seq)));
  writeFileAtomic(file, kept.map((entry) => JSON.stringify(entry)).join("\n") + (kept.length ? "\n" : ""));
  return kept;
}
