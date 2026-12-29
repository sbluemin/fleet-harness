import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { writeFileAtomic } from "../store.js";
import {
  DEFAULT_TASKFORCE_LEDGER_PAGE,
  MAX_TASKFORCE_LEDGER_PAGE,
  MAX_TASKFORCE_IMAGE_BYTES,
  MAX_TASKFORCE_IMAGES,
  DEFAULT_TASKFORCE_CHAIN_LIMIT,
  TASKFORCE_ID,
  type TaskforceAction,
  type TaskforceChainLimit,
  type TaskforceEvent,
  type TaskforceJudgingStatus,
  type TaskforceLedgerEntry,
  type TaskforceLedgerImage,
  type TaskforcePluginReference,
  type TaskforceSpeaker,
  type TaskforceState,
  type TaskforceStateChange,
  type TaskforceSummary,
  type TaskforceSystemCode,
} from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import {
  taskforceCreateSchema,
  taskforceJudgingSnapshotSchema,
  taskforceLedgerEntrySchema,
  taskforceStateSchema,
} from "../schemas/taskforce.js";
import { TaskforceStoreError } from "../errors.js";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";

/**
 * TaskForce 저장소 — Console 데이터의 `taskforce/<TF UUID>/` 하나.
 *
 * ```
 * taskforce/<TF UUID>/state.json      TF 상태 한 건(성원·주제·chain·readSeq·lastSeq)
 * taskforce/<TF UUID>/ledger.jsonl    원장(한 줄 한 항목, seq 단조 증가, 덧붙이기만)
 * taskforce/<TF UUID>/images/<seq>/   원장 항목의 이미지 사본
 * taskforce/<TF UUID>/receipts.jsonl  다른 머신이 부탁한 말의 번호
 * taskforce/fleet.json                머신: 함대 콘솔에 보낼 말과 넘긴 방 (`fleet-machine.ts`)
 * taskforce/moved/<TF UUID>/          머신: 함대 콘솔로 옮긴 방의 보관본
 * taskforce/incoming/<TF UUID>/       함대 콘솔: 머신에서 받는 중인 방 (`fleet-home.ts`)
 * ```
 * 방은 번호 모양의 폴더만이다.
 *
 * Console이 유일한 쓰는 쪽이라 잠금도 감시도 없고, 상태 변경은 tmp→rename으로 쓰고
 * 원장은 덧붙인 뒤에야 캐시가 갈리고 마지막에 사건으로 방송한다. 보관 정책은 전부 보관 —
 * 원장을 줄이지 않는다(사령관 기록의 절반 압축과 다르다). TF 내용은 사령관 1:1 기록에
 * 절대 쓰지 않는다.
 *
 * 상한에 닿은 발언과 멈춤을 같은 상태 쓰기로 확정한다. 사람의 새 말은 보류한 지목을
 * 취소하고, continue만 원문을 가리키는 chain-resumed 항목으로 전달을 허용한다.
 */

export interface TaskforceStoreOptions {
  /** `taskforce` 루트 — Console 데이터 디렉터리 아래. */
  readonly root: string;
  readonly emit: (event: TaskforceEvent) => void;
  readonly now?: () => number;
}

export interface TaskforceCreateInput {
  readonly name: string;
  readonly topic: string;
  readonly members: readonly string[];
  readonly initialQuestion?: { readonly text: string; readonly mentions?: readonly string[] };
}

export interface TaskforceAppendInput {
  readonly speaker: TaskforceSpeaker;
  readonly text: string;
  readonly mentions?: readonly string[];
  readonly replyTo?: number;
  readonly respondingTo?: number;
  readonly supersedes?: number;
  readonly admiralDelegationId?: string;
  readonly actions?: readonly TaskforceAction[];
  readonly images?: readonly TaskforceLedgerImage[];
  readonly contextReferences?: readonly TaskforcePluginReference[];
}

export interface TaskforceImageUpload {
  readonly name: string;
  readonly mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  readonly bytes: Uint8Array;
}

/** 다른 머신이 부탁한 말의 번호와 적힌 자리. 다시 온 부탁을 가려낸다. */
const RECEIPTS_FILE = "receipts.jsonl";
const STATE_FILE = "state.json";
const LEDGER_FILE = "ledger.jsonl";
const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" } as const;

/**
 * 성원이 아직 읽지 않은 항목. 취소한 지목은 재기동·다른 깨움에도 되살리지 않는다. 읽음 커서의 연속성을 위해
 * 원문 위치는 남기고, 재개한 지목만 그 자리에서 일반 발언으로 판단한다.
 */
export function pendingEntries(state: TaskforceState, ledger: readonly TaskforceLedgerEntry[], commodoreId: string): readonly TaskforceLedgerEntry[] {
  const through = state.readSeq[commodoreId] ?? 0;
  const entries = ledger.filter((entry) => entry.seq > through);
  if (!entries.some((entry) => entry.deferred)) return entries;
  const resumed = new Set<number>();
  for (const entry of entries) {
    if (entry.speaker.kind === "person" || entry.speaker.kind === "admiral") resumed.clear();
    if (entry.speaker.kind === "system" && entry.speaker.code === "chain-resumed" && entry.replyTo && entry.mentions.includes(commodoreId)) {
      resumed.add(entry.replyTo);
    }
    // 단일 지목에 이미 게시했다면 명시적인 인용이 없어도 재전달하지 않는다.
    const answered = entry.replyTo ?? entry.respondingTo;
    if (answered && entry.speaker.kind === "commodore" && entry.speaker.commodoreId === commodoreId && entry.text) resumed.delete(answered);
  }
  return entries.map((entry) => entry.deferred && resumed.has(entry.seq) ? { ...entry, deferred: false } : entry);
}

/** 원장 한 쪽 — 새 쪽부터 `limit`개, 오래된 순서로. */
export function ledgerPage(entries: readonly TaskforceLedgerEntry[], options?: { readonly limit?: number; readonly before?: number }): { readonly entries: readonly TaskforceLedgerEntry[]; readonly hasMore: boolean } {
  const limit = Math.max(1, Math.min(MAX_TASKFORCE_LEDGER_PAGE, options?.limit ?? DEFAULT_TASKFORCE_LEDGER_PAGE));
  const before = options?.before;
  const scoped = before === undefined ? entries : entries.filter((entry) => entry.seq < before);
  return { entries: scoped.slice(Math.max(0, scoped.length - limit)), hasMore: scoped.length > limit };
}

export function taskforceSummary(state: TaskforceState, preview: TaskforceLedgerEntry | null): TaskforceSummary {
  return {
    id: state.id, name: state.name, topic: state.topic, members: [...state.members],
    lastSeq: state.lastSeq, createdAt: state.createdAt,
    counts: { ...(state.counts ?? { person: 0, commodore: 0 }) },
    judging: state.chain.paused ? [] : [...(state.judging?.judging ?? [])],
    chainPaused: state.chain.paused,
    ...(preview ? { preview: { seq: preview.seq, at: preview.at, text: preview.text, speaker: preview.speaker } } : {}),
  };
}

export interface TaskforceStore {
  /** 읽을 수 있는 TF — 재시작 복원이 읽는다. 폴더를 읽을 수 없는 자리는 빠진다. */
  availableTaskforces(onSkipped?: () => void): readonly string[];
  list(): readonly TaskforceSummary[];
  read(taskforceId: string): TaskforceState | null;
  lastEntry(taskforceId: string): TaskforceLedgerEntry | null;
  readLedger(taskforceId: string, options?: { readonly limit?: number; readonly before?: number }): { readonly entries: readonly TaskforceLedgerEntry[]; readonly hasMore: boolean };
  /** 성원 commodore가 아직 읽지 않은 항목 — 판단 턴이 싣는다. */
  pending(taskforceId: string, commodoreId: string): readonly TaskforceLedgerEntry[];
  create(input: TaskforceCreateInput, clientSendId?: string): { readonly state: TaskforceState; readonly entry: TaskforceLedgerEntry; readonly initialEntry?: TaskforceLedgerEntry };
  /** 사람·사령관의 말 — 원장에 덧붙이고 성원에게 알린다. */
  append(taskforceId: string, input: TaskforceAppendInput, clientSendId?: string): { readonly state: TaskforceState; readonly entry: TaskforceLedgerEntry };
  /** 판단 턴이 성공한 뒤 부른다 — 읽은 위치를 전진시킨다. */
  advanceReadSeq(taskforceId: string, commodoreId: string, through: number): TaskforceState;
  update(taskforceId: string, input: { readonly name?: string; readonly topic?: string; readonly chainLimit?: TaskforceChainLimit }): TaskforceState;
  addMembers(taskforceId: string, commodoreIds: readonly string[]): TaskforceState;
  removeMember(taskforceId: string, commodoreId: string): TaskforceState;
  /** 사령관 삭제가 부른다 — 속한 모든 TF에서 빼고 system 항목을 남긴다. */
  removeCommodoreFromAll(commodoreId: string): readonly string[];
  /** 판단 스냅샷을 조용히 영속한다 — 읽을 때의 모습이다. 판단 사건 방송은 런타임이 따로 낸다. */
  saveJudging(taskforceId: string, snapshot: Omit<TaskforceJudgingStatus, "taskforceId">): TaskforceState;
  /**
   * 보드 쓰기 묶음 — 같은 턴에 말한 사령관의 성공한 보드 쓰기를 그 말(`replyTo`) 아래에
   * 덧붙인다. chain을 건드리지 않고 렌더용으로만 방송한다(깨우지 않는다).
   */
  appendActions(taskforceId: string, commodoreId: string, input: { readonly actions: readonly TaskforceAction[]; readonly replyTo: number }): { readonly state: TaskforceState; readonly entry: TaskforceLedgerEntry } | null;
  /** 화면이 본 정지에 한해서만 한도를 초기화하고 남은 지목을 잇는다. */
  continue(taskforceId: string, pauseSeq?: number): TaskforceState;
  /** TF 디렉터리째 지운다 — 되돌릴 수 없는 삭제의 커밋점이다. */
  delete(taskforceId: string): void;
  saveImages(taskforceId: string, seq: number, images: readonly TaskforceImageUpload[]): readonly TaskforceLedgerImage[];
  readImage(taskforceId: string, seq: number, imageId: string): { readonly bytes: Buffer; readonly mime: TaskforceLedgerImage["mime"]; readonly name: string } | null;
  /** 같은 TF의 동시 post로 seq가 어긋났을 때 사본 디렉터리를 실제 seq로 옮긴다. */
  moveImages(taskforceId: string, fromSeq: number, toSeq: number): void;
  /** `seq` 뒤에 쌓인 항목 전부. */
  entriesAfter(taskforceId: string, seq: number): readonly TaskforceLedgerEntry[];
  /** 다른 머신이 부탁한 말. 같은 번호가 다시 오면 적지 않고 이미 적힌 자리를 돌려준다. */
  appendOnce(taskforceId: string, opId: string, input: TaskforceAppendInput | { readonly commodoreId: string; readonly actions: readonly TaskforceAction[]; readonly replyTo: number }): number;
  /** 그 부탁이 적힌 자리. */
  receipt(taskforceId: string, opId: string): number | null;
  /** 밖에서 제자리에 놓은 방을 연다. */
  adopt(taskforceId: string): void;
  /** 방 폴더를 통째로 `archive`로 옮기고 놓는다. */
  release(taskforceId: string, archive: string): void;
  /** 우리가 둔 사본 파일만 거둔다 — append가 거절됐을 때의 되돌리기다. */
  removeImages(taskforceId: string, seq: number, imageIds: readonly string[]): void;
  forget(taskforceId: string): void;
  subscribe(listener: (event: TaskforceEvent) => void): () => void;
}

export function createTaskforceStore(options: TaskforceStoreOptions): TaskforceStore {
  const now = options.now ?? Date.now;
  const root = path.resolve(options.root);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error("taskforce_root_invalid");
  const base = fs.realpathSync.native(root);

  const states = new Map<string, TaskforceState>();
  const lastSeqs = new Map<string, number>();
  const lastEntries = new Map<string, TaskforceLedgerEntry | null>();
  const listeners = new Set<(event: TaskforceEvent) => void>();

  const broadcast = (event: TaskforceEvent) => {
    options.emit(event);
    for (const listener of listeners) {
      try { listener(event); } catch (error) { console.warn(`[objectives] taskforce listener failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
  };

  /** 존재하지 않는 끝 경로도 실제 부모까지 풀어 검사한다. 링크로 보관소 밖을 읽거나 지우지 않는다. */
  const realPath = (file: string): string => {
    try { return fs.realpathSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = path.dirname(file);
      if (parent === file) throw error;
      return path.join(realPath(parent), path.basename(file));
    }
  };
  const contained = (dir: string, relative: string): string => {
    const basis = realPath(dir);
    const candidate = path.resolve(basis, relative);
    const inside = (file: string) => { const rel = path.relative(basis, file); return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };
    if (!inside(candidate) || !inside(realPath(candidate))) throw new TaskforceStoreError("invalid_request");
    return candidate;
  };

  const dirOf = (taskforceId: string): string | null => {
    if (!TASKFORCE_ID.test(taskforceId)) return null;
    try {
      const dir = path.join(base, taskforceId);
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(dir) !== dir) return null;
      return dir;
    } catch { return null; }
  };
  /**
   * 매 읽기마다 TF 자신의 디렉터리를 재검증한다 — leaf 파일 검사·base containment만으로는
   * 디렉터리째 바꾼 경우를 막지 못하고, 캐시된 상태가 파일 권한 경계를 대신하지 않는다.
   * 검증에 실패하면 없는 TF와 같이 다룬다(fail-closed).
   */
  const verifyDir = (taskforceId: string): void => {
    if (dirOf(taskforceId) === null) throw new TaskforceStoreError("unknown_taskforce");
  };
  const stateFile = (taskforceId: string): string => path.join(base, taskforceId, STATE_FILE);
  const ledgerFile = (taskforceId: string): string => path.join(base, taskforceId, LEDGER_FILE);

  /**
   * 원장·상태 읽기의 실경로 경계 — 파일이 정규 파일이 아니거나(링크 등) 보관소
   * 실경로 밖을 가리키면 없는 것으로 본다(깨진 줄 건너뛰기와 같은 fail-closed).
   */
  const readContainedFile = (file: string, label: string): string | null => {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      console.warn(`[objectives] taskforce ${label} is not a regular file, ignored: ${file}`);
      return null;
    }
    try {
      const relative = path.relative(base, fs.realpathSync(file));
      if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("outside");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      console.warn(`[objectives] taskforce ${label} escapes its directory, ignored: ${file}`);
      return null;
    }
    try { return fs.readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };

  // 실행 중인 턴은 재시작을 넘지 않는다. reviewing은 실시간 사건과 메모리의 읽기 응답에만
  // 싣고, 이전 서버도 엄격하게 검증하는 state.json에는 기존 판단 스냅샷 모양을 유지한다.
  const writeStateFile = (state: TaskforceState) => {
    const stored = state.judging?.reviewing
      ? { ...state, judging: { ...state.judging, reviewing: undefined } }
      : state;
    writeFileAtomic(stateFile(state.id), JSON.stringify(stored));
  };

  const readStateFile = (taskforceId: string): TaskforceState | null => {
    const raw = readContainedFile(stateFile(taskforceId), "state");
    if (raw === null) return null;
    let decoded: unknown;
    try { decoded = JSON.parse(raw); } catch { /* 아래에서 치운다 */ }
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
      const { status, closedAt, ...current } = decoded as Record<string, unknown>;
      const parsed = taskforceStateSchema.safeParse(current);
      if (parsed.success && parsed.data.id === taskforceId) {
        // 이전에 마친 TF도 일반 TF다. 과거 항목으로 갑자기 깨우지 않도록 성원의 읽음을 끝에 맞춘다.
        const state = status === "closed"
          ? { ...parsed.data, readSeq: { ...parsed.data.readSeq, ...Object.fromEntries(parsed.data.members.map((member) => [member, parsed.data.lastSeq])) } }
          : parsed.data;
        // 이관 쓰기 실패는 손상이 아니다 — 파일을 치우지 않고 호출자에게 실패를 전한다.
        if (status !== undefined || closedAt !== undefined) writeStateFile(state);
        return state;
      }
    }
    console.warn(`[objectives] taskforce state unreadable, set aside: ${taskforceId}`);
    try { fs.renameSync(stateFile(taskforceId), `${stateFile(taskforceId)}.broken-${Date.now()}-${randomUUID()}`); } catch { /* 치우지 못해도 빈자리로 간다 */ }
    return null;
  };

  /** 깨진 줄은 건너뛴다 — 원장은 보여 주는 것이지 상태가 아니라 한 줄의 손상이 전체를 막지 않는다. */
  const readLedgerFile = (taskforceId: string): TaskforceLedgerEntry[] => {
    const raw = readContainedFile(ledgerFile(taskforceId), "ledger");
    if (raw === null) return [];
    const entries: TaskforceLedgerEntry[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = taskforceLedgerEntrySchema.safeParse(JSON.parse(line));
        if (parsed.success) entries.push(parsed.data);
      } catch { /* 건너뛴다 */ }
    }
    return entries;
  };

  const remainingTargets = ({ chain: { pause }, members, readSeq }: TaskforceState) =>
    pause?.targets.filter((id) => members.includes(id) && (readSeq[id] ?? Infinity) < pause.seq) ?? [];

  /** 상태 한 건을 검증해 쓰고, 성공한 뒤에만 캐시를 갈고 방송한다. */
  const commit = (taskforceId: string, next: TaskforceState, change: TaskforceStateChange): TaskforceState => {
    const pause = next.chain.pause;
    if (pause) next = { ...next, chain: { ...next.chain, pause: { ...pause, targets: remainingTargets(next) } } };
    const parsed = taskforceStateSchema.safeParse(next);
    if (!parsed.success) throw new TaskforceStoreError("invalid_request");
    if (parsed.data.id !== taskforceId) throw new TaskforceStoreError("invalid_request");
    const file = stateFile(taskforceId);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeStateFile(parsed.data);
    states.set(taskforceId, parsed.data);
    lastSeqs.set(taskforceId, parsed.data.lastSeq);
    broadcast({ op: "taskforce-state", taskforceId, state: parsed.data, change });
    return parsed.data;
  };

  const seqOf = (taskforceId: string): number => {
    const known = lastSeqs.get(taskforceId);
    if (known !== undefined) return known;
    const state = load(taskforceId);
    const entries = readLedgerFile(taskforceId);
    const seq = Math.max(state.lastSeq, entries.length ? entries[entries.length - 1]!.seq : 0);
    lastSeqs.set(taskforceId, seq);
    return seq;
  };

  const load = (taskforceId: string): TaskforceState => {
    // 캐시를 읽기 전에 디렉터리를 재검증한다 — 바꿔치기된 디렉터리의 옛 상태·원장을 읽지 않는다.
    verifyDir(taskforceId);
    const cached = states.get(taskforceId);
    if (cached) return cached;
    const state = readStateFile(taskforceId);
    if (!state) throw new TaskforceStoreError("unknown_taskforce");
    states.set(taskforceId, state);
    return state;
  };

  /**
   * 원장 append — seq를 찍어 덧붙이고 lastSeq·chain을 전진시킨 뒤
   * 원장과 상태 사건을 낸다. 재개 때만 상태를 먼저 알린다.
   */
  const appendToState = (
    current: TaskforceState,
    input: TaskforceAppendInput & { readonly previousTopic?: string },
    clientSendId?: string,
  ): { state: TaskforceState; entry: TaskforceLedgerEntry } => {
    const taskforceId = current.id;
    if (input.speaker.kind === "commodore" && !current.members.includes(input.speaker.commodoreId)) throw new TaskforceStoreError("invalid_request");
    if ((input.images ?? []).reduce((bytes, image) => bytes + image.size, 0) > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) throw new TaskforceStoreError("invalid_request");
    const mentions = [...new Set(input.mentions ?? [])];
    // 나감 등 system 항목은 커밋 뒤 성원이 아닌 대상도 있어 모양만 검증한다. 재개 대상은 continue에서 확인한다.
    if (input.speaker.kind !== "system" && mentions.some((id) => !current.members.includes(id))) throw new TaskforceStoreError("invalid_request");
    if (input.replyTo !== undefined && (input.replyTo < 1 || input.replyTo > current.lastSeq)) throw new TaskforceStoreError("invalid_request");
    if (input.respondingTo !== undefined && (input.speaker.kind !== "commodore" || input.replyTo !== undefined || input.respondingTo > current.lastSeq)) throw new TaskforceStoreError("invalid_request");
    // 문구나 답글 관계로 대체를 추측하지 않는다. 같은 방에 남아 있는 사람 발언만 대체한다.
    if (input.supersedes !== undefined && (input.speaker.kind !== "person" || input.supersedes > current.lastSeq
      || !readLedgerFile(taskforceId).some((entry) => entry.seq === input.supersedes && entry.speaker.kind === "person"))) {
      throw new TaskforceStoreError("invalid_request");
    }
    if (input.speaker.kind !== "system" && !input.text.trim() && !(input.actions?.length)) throw new TaskforceStoreError("invalid_request");
    const { contextReferences: rawContextReferences, ...restInput } = input;
    const contextReferences = rawContextReferences?.length ? rawContextReferences : undefined;
    const seq = seqOf(taskforceId) + 1;
    const { speaker } = input;
    const resumed = speaker.kind === "system" && speaker.code === "chain-resumed";
    const chain = speaker.kind === "person" || speaker.kind === "admiral" || resumed
      ? { count: 0, limit: current.chain.limit, paused: false }
      : speaker.kind === "commodore" ? chainAfterPost(current.chain, speaker.commodoreId, seq, mentions, input.replyTo ?? input.respondingTo) : current.chain;
    const deferred = speaker.kind === "commodore" && chain.paused && mentions.length > 0;
    const entry = { ...restInput, mentions, ...(deferred ? { deferred } : {}), ...(contextReferences ? { contextReferences } : {}), seq, at: now() } as TaskforceLedgerEntry;
    const parsed = taskforceLedgerEntrySchema.safeParse(entry);
    if (!parsed.success) throw new TaskforceStoreError("invalid_request");
    // 방을 만든 주제까지만 읽은 상태로 시작한다. 이후 발언은 읽음 확인이 아니다.
    const readSeq = current.lastSeq === 0 && input.speaker.kind === "system" && input.speaker.code === "created"
      ? Object.fromEntries(current.members.map((member) => [member, parsed.data.seq]))
      : current.readSeq;
    // 말 수 — system·admiral 항목은 세지 않고, 보드 쓰기 묶음(빈 본문)도 세지 않는다.
    const baseCounts = current.counts ?? { person: 0, commodore: 0 };
    const counts = (input.speaker.kind === "person" || input.speaker.kind === "commodore") && input.text.trim()
      ? { ...baseCounts, [input.speaker.kind]: baseCounts[input.speaker.kind] + 1 }
      : baseCounts;
    const next: TaskforceState = { ...current, chain, readSeq, counts, lastSeq: parsed.data.seq };
    const result = taskforceStateSchema.safeParse(next);
    if (!result.success) throw new TaskforceStoreError("invalid_request");
    const validated = result.data;
    const file = ledgerFile(taskforceId);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${JSON.stringify(parsed.data)}\n`, { mode: 0o600 });
    lastSeqs.set(taskforceId, parsed.data.seq);
    lastEntries.set(taskforceId, parsed.data);
    writeStateFile(validated);
    states.set(taskforceId, validated);
    // 재개로 곧장 나가는 판단 사건이 화면의 멈춤 처리에 가려지지 않게 먼저 연다.
    const opening = current.chain.paused && !chain.paused;
    if (opening) broadcast({ op: "taskforce-state", taskforceId, state: validated, change: resumed ? "continued" : "ledger" });
    broadcast({ op: "taskforce-ledger", taskforceId, entry: parsed.data, ...(clientSendId ? { clientSendId } : {}) });
    if (!opening) broadcast({ op: "taskforce-state", taskforceId, state: validated, change: "ledger" });
    if (chain.paused && !current.chain.paused) appendSystem(taskforceId, "chain-paused", "");
    return { state: resumed || chain.paused ? load(taskforceId) : validated, entry: parsed.data };
  };

  /** 사령관의 말 한마디 뒤의 연쇄. 상한에 닿으면 그 말에서 멈춘다. */
  const chainAfterPost = (before: TaskforceState["chain"], commodoreId: string, seq: number, mentions: readonly string[], answered: number | undefined): TaskforceState["chain"] => {
    const chain = { ...before, count: before.count + 1 };
    if (!chain.paused && chain.limit !== null && chain.count >= chain.limit) {
      chain.paused = true;
      chain.pause = { seq, targets: mentions.filter((id) => id !== commodoreId) };
    } else if (chain.pause && answered === chain.pause.seq) {
      // 이미 돌던 턴이 정지 중에 답했다면 다시 부르지 않는다.
      chain.pause = { ...chain.pause, targets: chain.pause.targets.filter((id) => id !== commodoreId) };
    }
    return chain;
  };

  const receiptOf = (taskforceId: string, opId: string, input?: Parameters<TaskforceStore["appendOnce"]>[2]): number | null => {
    const raw = readContainedFile(path.join(base, taskforceId, RECEIPTS_FILE), "receipts");
    if (!raw?.includes(opId)) return null;
    let seq: number | null = null;
    for (const line of raw.split("\n")) {
      if (!line.includes(opId)) continue;
      try { const row = JSON.parse(line) as { op?: unknown; seq?: unknown }; if (row.op === opId && typeof row.seq === "number") seq = row.seq; } catch { /* 적다 만 줄 */ }
    }
    if (seq === null) return null;
    const entry = readLedgerFile(taskforceId).find((row) => row.seq === seq);
    if (entry?.speaker.kind !== "commodore") return null;
    if (input && ("commodoreId" in input
      ? entry.text || entry.speaker.commodoreId !== input.commodoreId || JSON.stringify(entry.actions) !== JSON.stringify(input.actions)
      : entry.text !== input.text || JSON.stringify(entry.speaker) !== JSON.stringify(input.speaker))) return null;
    // 원장까지 적고 꺼졌으면 상태가 한 줄 뒤처져 있다.
    const state = load(taskforceId);
    if (state.lastSeq < seq) {
      const chain = entry.text ? chainAfterPost(state.chain, entry.speaker.commodoreId, seq, entry.mentions, entry.replyTo ?? entry.respondingTo) : state.chain;
      commit(taskforceId, { ...state, lastSeq: seq, chain, counts: { ...state.counts, commodore: state.counts.commodore + (entry.text ? 1 : 0) } }, "ledger");
      if (chain.paused && !state.chain.paused) appendSystem(taskforceId, "chain-paused", "");
    }
    return seq;
  };

  const appendEntry: TaskforceStore["append"] = (taskforceId, input, clientSendId) =>
    appendToState(load(taskforceId), input, clientSendId);

  /** 참여·연쇄 제한 같은 system 항목도 같은 원장에 남긴다. */
  const appendSystem = (taskforceId: string, code: TaskforceSystemCode, text: string, mentions: readonly string[] = []): { state: TaskforceState; entry: TaskforceLedgerEntry } =>
    appendEntry(taskforceId, { speaker: { kind: "system", code }, text, mentions });

  const summaryOf = (state: TaskforceState): TaskforceSummary => {
    const preview = lastEntries.get(state.id) ?? readLedgerFile(state.id).at(-1) ?? null;
    if (preview !== undefined && preview !== null) lastEntries.set(state.id, preview);
    return taskforceSummary(state, preview);
  };

  const availableTaskforces = (onSkipped?: () => void): readonly string[] => {
    let names: string[];
    try { names = fs.readdirSync(base); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      onSkipped?.();
      return [];
    }
    return names.filter((name) => {
      if (!TASKFORCE_ID.test(name)) return false;
      // 목록도 디렉터리 검증을 먼저 거친다 — 바꿔치기된 자리의 state를 읽고 치우지 않는다.
      try { verifyDir(name); }
      catch { onSkipped?.(); return false; }
      if (readStateFile(name) !== null) return true;
      onSkipped?.();
      return false;
    }).sort();
  };
  const forget = (taskforceId: string) => { states.delete(taskforceId); lastSeqs.delete(taskforceId); lastEntries.delete(taskforceId); };

  const storeRef: TaskforceStore = {
    availableTaskforces,
    list() { return availableTaskforces().map((id) => summaryOf(load(id))); },
    read(taskforceId) {
      try { return load(taskforceId); }
      catch (error) {
        if (error instanceof TaskforceStoreError && error.code === "unknown_taskforce") return null;
        throw error;
      }
    },
    lastEntry(taskforceId) {
      const known = lastEntries.get(taskforceId);
      if (known !== undefined) return known;
      load(taskforceId);
      const last = readLedgerFile(taskforceId).at(-1) ?? null;
      lastEntries.set(taskforceId, last);
      return last;
    },
    readLedger(taskforceId, pageOptions) {
      load(taskforceId);
      return ledgerPage(readLedgerFile(taskforceId), pageOptions);
    },
    pending(taskforceId, commodoreId) {
      const state = load(taskforceId);
      return pendingEntries(state, readLedgerFile(taskforceId), commodoreId);
    },
    entriesAfter(taskforceId, seq) {
      load(taskforceId);
      return readLedgerFile(taskforceId).filter((entry) => entry.seq > seq);
    },
    appendOnce(taskforceId, opId, input) {
      load(taskforceId);
      const written = receiptOf(taskforceId, opId, input);
      if (written !== null) return written;
      // 자리를 먼저 적는다. 원장에 적기 전에 꺼지면 그 자리가 비어 있거나 다른 말이라 다시 적고, 적은 뒤에 꺼지면 같은 말을 찾아낸다.
      const file = path.join(base, taskforceId, RECEIPTS_FILE);
      if (readContainedFile(file, "receipts") === null && fs.existsSync(file)) throw new TaskforceStoreError("invalid_request");
      fs.appendFileSync(file, `${JSON.stringify({ op: opId, seq: seqOf(taskforceId) + 1 })}\n`, { mode: 0o600 });
      return ("commodoreId" in input
        ? storeRef.appendActions(taskforceId, input.commodoreId, input)
        : appendEntry(taskforceId, input))!.entry.seq;
    },
    receipt(taskforceId, opId) { return receiptOf(taskforceId, opId); },
    adopt(taskforceId) {
      forget(taskforceId);
      const state = load(taskforceId);
      broadcast({ op: "taskforce-state", taskforceId, state, change: "created" });
      const last = readLedgerFile(taskforceId).at(-1);
      if (last) { lastEntries.set(taskforceId, last); broadcast({ op: "taskforce-ledger", taskforceId, entry: last }); }
    },
    release(taskforceId, archive) {
      load(taskforceId);
      const dir = dirOf(taskforceId);
      if (!dir) throw new TaskforceStoreError("unknown_taskforce");
      fs.renameSync(dir, archive);
      forget(taskforceId);
      broadcast({ op: "taskforce-removed", taskforceId, moved: true });
    },
    create(input, clientSendId) {
      // 첫 질문과 지목까지 검증한 뒤에만 방을 만든다.
      const parsed = taskforceCreateSchema.safeParse(input);
      if (!parsed.success) throw new TaskforceStoreError("invalid_request");
      const { name, topic, members, initialQuestion } = parsed.data;
      const id = randomUUID();
      if (!TASKFORCE_ID.test(id)) throw new TaskforceStoreError("invalid_request");
      const dir = path.join(base, id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const state: TaskforceState = {
        id, name, topic, members, createdAt: now(),
        readSeq: Object.fromEntries(members.map((member) => [member, 0])),
        chain: { count: 0, limit: DEFAULT_TASKFORCE_CHAIN_LIMIT, paused: false },
        lastSeq: 0,
        counts: { person: 0, commodore: 0 },
      };
      commit(id, state, "created");
      const created = appendSystem(id, "created", topic);
      if (!initialQuestion) return created;
      const question = appendEntry(id, { speaker: { kind: "person" }, ...initialQuestion }, clientSendId);
      return { state: question.state, entry: created.entry, initialEntry: question.entry };
    },
    append: appendEntry,
    advanceReadSeq(taskforceId, commodoreId, through) {
      const current = load(taskforceId);
      const next = Math.max(current.readSeq[commodoreId] ?? 0, Math.min(Math.floor(through), current.lastSeq));
      if (next === (current.readSeq[commodoreId] ?? 0)) return current;
      return commit(taskforceId, { ...current, readSeq: { ...current.readSeq, [commodoreId]: next } }, "read");
    },
    update(taskforceId, input) {
      const current = load(taskforceId);
      const name = input.name?.trim();
      const topic = input.topic?.trim();
      if ((name !== undefined && !name) || (topic !== undefined && !topic)) throw new TaskforceStoreError("invalid_request");
      const next: TaskforceState = {
        ...current,
        ...(name !== undefined && name !== current.name ? { name } : {}),
        ...(topic !== undefined && topic !== current.topic ? { topic } : {}),
        // 상한만 바꾼다 — 쌓인 수와 멈춤은 그대로다. 낮춘 상한은 다음 사령관 발언에서 멈춘다.
        ...(input.chainLimit !== undefined && input.chainLimit !== current.chain.limit ? { chain: { ...current.chain, limit: input.chainLimit } } : {}),
      };
      if (next.name === current.name && next.topic === current.topic && next.chain === current.chain) return current;
      if (next.topic !== current.topic) {
        // 변경 전 주제는 생성 글과 다를 수 있다. 원장과 함께 새 상태를 한 번만 방송한다.
        return appendToState(next, {
          speaker: { kind: "system", code: "topic-changed" }, text: next.topic, previousTopic: current.topic,
        }).state;
      }
      return commit(taskforceId, next, "updated");
    },
    addMembers(taskforceId, commodoreIds) {
      const current = load(taskforceId);
      const fresh = [...new Set(commodoreIds)];
      if (!fresh.length || fresh.length !== commodoreIds.length) throw new TaskforceStoreError("invalid_request");
      if (fresh.some((id) => current.members.includes(id))) throw new TaskforceStoreError("invalid_request");
      const members = [...current.members, ...fresh];
      if (members.length > 32) throw new TaskforceStoreError("invalid_request");
      const committed = commit(taskforceId, {
        ...current, members,
        readSeq: { ...current.readSeq, ...Object.fromEntries(fresh.map((member) => [member, current.lastSeq])) },
      }, "member-added");
      // 새로 든 성원은 이미 쌓인 말을 다시 판단하지 않는다 — readSeq를 끝으로 둔다.
      appendSystem(taskforceId, "member-added", "", fresh);
      return load(taskforceId) ?? committed;
    },
    removeMember(taskforceId, commodoreId) {
      const current = load(taskforceId);
      if (!current.members.includes(commodoreId)) throw new TaskforceStoreError("invalid_request");
      const committed = commit(taskforceId, {
        ...current,
        members: current.members.filter((member) => member !== commodoreId),
        readSeq: Object.fromEntries(Object.entries(current.readSeq).filter(([member]) => member !== commodoreId)),
      }, "member-removed");
      appendSystem(taskforceId, "member-removed", "", [commodoreId]);
      return load(taskforceId) ?? committed;
    },
    removeCommodoreFromAll(commodoreId) {
      const touched: string[] = [];
      for (const id of availableTaskforces()) {
        try {
          if (load(id).members.includes(commodoreId)) { storeRef.removeMember(id, commodoreId); touched.push(id); }
        } catch { /* 읽을 수 없는 TF는 다음 기회가 다시 본다 */ }
      }
      return touched;
    },
    saveJudging(taskforceId, snapshot) {
      const current = load(taskforceId);
      const members = snapshot.judging.filter((member) => current.members.includes(member)).sort();
      const judging = taskforceJudgingSnapshotSchema.safeParse({
        judging: members,
        ...(snapshot.reviewing ? { reviewing: snapshot.reviewing.filter((member) => members.includes(member)).sort() } : {}),
        outcomes: { ...snapshot.outcomes },
        at: snapshot.at,
      });
      if (!judging.success) throw new TaskforceStoreError("invalid_request");
      // 판단 스냅샷은 읽을 때의 모습이라 사건으로 방송하지 않는다 — 판단 사건이 따로 나간다.
      const validated = taskforceStateSchema.parse({ ...current, judging: judging.data });
      writeStateFile(validated);
      states.set(taskforceId, validated);
      return validated;
    },
    appendActions(taskforceId, commodoreId, input) {
      const current = load(taskforceId);
      if (!current.members.includes(commodoreId) || !input.actions.length) throw new TaskforceStoreError("invalid_request");
      if (input.replyTo < 1 || input.replyTo > current.lastSeq) throw new TaskforceStoreError("invalid_request");
      const entry = { speaker: { kind: "commodore", commodoreId } as const, text: "", mentions: [] as string[], actions: [...input.actions], replyTo: input.replyTo, seq: seqOf(taskforceId) + 1, at: now() };
      const parsed = taskforceLedgerEntrySchema.safeParse(entry);
      if (!parsed.success) throw new TaskforceStoreError("invalid_request");
      const file = ledgerFile(taskforceId);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o600 });
      fs.appendFileSync(file, `${JSON.stringify(parsed.data)}\n`, { mode: 0o600 });
      lastSeqs.set(taskforceId, parsed.data.seq);
      lastEntries.set(taskforceId, parsed.data);
      // chain은 건드리지 않는다 — 이것은 말이 아니라 같은 턴의 보드 쓰기 묶음이다.
      const validated = taskforceStateSchema.parse({ ...current, lastSeq: parsed.data.seq });
      writeStateFile(validated);
      states.set(taskforceId, validated);
      lastSeqs.set(taskforceId, validated.lastSeq);
      broadcast({ op: "taskforce-ledger", taskforceId, entry: parsed.data });
      broadcast({ op: "taskforce-state", taskforceId, state: validated, change: "ledger" });
      return { state: validated, entry: parsed.data };
    },
    continue(taskforceId, pauseSeq) {
      const current = load(taskforceId);
      const { paused, pause } = current.chain;
      if (!paused || (pauseSeq !== undefined && pauseSeq !== (pause?.seq ?? current.lastSeq))) return current;
      const remaining = remainingTargets(current);
      const source = pause && remaining.length ? storeRef.readLedger(taskforceId, { before: pause.seq + 1, limit: 1 }).entries[0] : null;
      const targets = source?.deferred && source.seq === pause?.seq && source.speaker.kind === "commodore"
        ? remaining.filter((id) => source.mentions.includes(id))
        : [];
      return appendEntry(taskforceId, {
        speaker: { kind: "system", code: "chain-resumed" }, text: "", mentions: targets,
        ...(targets.length && pause ? { replyTo: pause.seq } : {}),
      }).state;
    },
    delete(taskforceId) {
      load(taskforceId);
      const dir = dirOf(taskforceId);
      if (!dir || path.dirname(dir) !== base) throw new TaskforceStoreError("unknown_taskforce");
      fs.rmSync(dir, { recursive: true, force: true });
      forget(taskforceId);
      broadcast({ op: "taskforce-removed", taskforceId });
    },
    saveImages(taskforceId, seq, images) {
      load(taskforceId);
      if (!images.length || images.length > MAX_TASKFORCE_IMAGES || images.reduce((bytes, image) => bytes + image.bytes.byteLength, 0) > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) throw new TaskforceStoreError("invalid_request");
      const seen = new Set<string>();
      const dir = contained(path.join(base, taskforceId), `images/${seq}`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const saved: TaskforceLedgerImage[] = [];
      try {
        for (const image of images) {
          if (!(image.mime in EXTENSIONS) || image.bytes.byteLength > MAX_TASKFORCE_IMAGE_BYTES) throw new TaskforceStoreError("invalid_request");
          const id = randomUUID();
          if (seen.has(id)) throw new TaskforceStoreError("invalid_request");
          seen.add(id);
          fs.writeFileSync(contained(dir, `${id}.${EXTENSIONS[image.mime]}`), image.bytes, { flag: "wx", mode: 0o600 });
          saved.push({ id, mime: image.mime, name: image.name, size: image.bytes.byteLength });
        }
      } catch (error) {
        for (const item of saved) {
          for (const extension of Object.values(EXTENSIONS)) {
            try { fs.unlinkSync(contained(dir, `${item.id}.${extension}`)); } catch { /* 다음 정리 때 다시 거둔다 */ }
          }
        }
        throw error;
      }
      return saved;
    },
    moveImages(taskforceId, fromSeq, toSeq) {
      if (fromSeq === toSeq) return;
      load(taskforceId);
      const from = contained(path.join(base, taskforceId), `images/${fromSeq}`);
      const to = contained(path.join(base, taskforceId), `images/${toSeq}`);
      try {
        if (!fs.lstatSync(from).isDirectory() || fs.lstatSync(from).isSymbolicLink()) return;
      } catch { return; }
      fs.mkdirSync(to, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(from)) {
        const source = contained(from, name);
        try {
          if (!fs.lstatSync(source).isFile()) continue;
          fs.renameSync(source, contained(to, name));
        } catch { /* 다음 정리가 다시 본다 */ }
      }
      try { fs.rmdirSync(from); } catch { /* 비지 않았으면 둔다 */ }
    },
    removeImages(taskforceId, seq, imageIds) {
      if (!imageIds.length) return;
      let dir: string;
      try { dir = contained(path.join(base, taskforceId), `images/${seq}`); }
      catch { return; }
      for (const imageId of imageIds) {
        for (const extension of Object.values(EXTENSIONS)) {
          try { fs.unlinkSync(contained(dir, `${imageId}.${extension}`)); } catch { /* 없으면 그만 */ }
        }
      }
      try { fs.rmdirSync(dir); } catch { /* 남은 파일이 있으면 둔다 */ }
    },
    readImage(taskforceId, seq, imageId) {
      if (!TASKFORCE_ID.test(taskforceId)) return null;
      try {
        const dir = contained(path.join(base, taskforceId), `images/${seq}`);
        for (const [mime, extension] of Object.entries(EXTENSIONS)) {
          const file = contained(dir, `${imageId}.${extension}`);
          let fd: number;
          try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
          try {
            const stat = fs.fstatSync(fd);
            if (!stat.isFile() || stat.size > MAX_TASKFORCE_IMAGE_BYTES) return null;
            return { bytes: fs.readFileSync(fd), mime: mime as TaskforceLedgerImage["mime"], name: `${imageId}.${extension}` };
          } finally { fs.closeSync(fd); }
        }
      } catch { /* 사본이 없거나 안전하게 읽을 수 없으면 회수된 자리다. */ }
      return null;
    },
    forget,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return storeRef;
}

export type { TaskforceLedgerImage as TaskforceStoredImage };
