import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { z } from "zod";

import { CommodoreStoreError } from "./errors.js";

/**
 * fleet-memory — 사령관만 쓰는 Theater 의 기억. 사령관 폴더 안 `memory/` 하나에 갈래·주제·항목 세 단계로 둔다.
 *
 * ```
 * commodore/memory/MEMORY.md                  쓰기마다 다시 만드는 인덱스(손으로 쓰지 않는다)
 * commodore/memory/<갈래>/<주제>/<slug>.md    항목 하나 = 사실 하나
 * ```
 *
 * 쓰는 쪽은 사령관 도구뿐이고 화면은 읽기만 한다. 사령관 상태와 같은 원칙으로 잠금·감시 없이 tmp→rename 으로 쓰고, 다 쓴 뒤에
 * 인덱스를 다시 만들고 마지막에 알린다. 읽기는 세 단계 밖의 파일·링크를 건너뛰고, 깨진 항목은 빼고 보여 준다.
 */

import { isDefaultMemoryBranch, memoryBranches, type MemoryBranch, type MemoryEntry, type MemorySource } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
export { MEMORY_BRANCHES, type MemoryBranch, type MemoryEntry, type MemorySource } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";

export const MAX_MEMORY_ENTRIES = 200;
export const MAX_MEMORY_LINKS = 10;
export const MAX_MEMORY_SOURCES = 10;
export const MAX_MEMORY_TITLE = 80;
export const MAX_MEMORY_DESCRIPTION = 200;
export const MAX_MEMORY_BODY = 1_500;
/** 정리가 원본 지시를 그대로 이어 붙인 How의 상한 — 새로 쓰는 글(MAX_MEMORY_BODY)보다 넉넉해야 묶음을 잘게 쪼개지 않는다. */
export const MAX_MEMORY_JOINED_HOW = 2 * MAX_MEMORY_BODY;
/** 턴마다 싣는 인덱스의 상한(UTF-8 바이트) — 원칙은 제목까지, 나머지는 키만 싣고 넘치면 나머지를 갈래 요약으로 줄인다. */
export const MAX_MEMORY_INDEX_PROMPT = 4 * 1024;

export interface MemoryStoredRecord {
  readonly entry: MemoryEntry;
  readonly raw: string;
  readonly version: string;
}

export interface MemoryListFilter {
  readonly branch?: MemoryBranch;
  readonly topic?: string;
}

export interface MemoryChangeMeta {
  readonly source: "normal" | "consolidation" | "copy" | "restore";
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 주제 이름은 화면에 그대로 서는 디렉터리 이름이다 — 글자·숫자로 시작하고, 끝이 공백·점이 아니다. */
const TOPIC = /^[\p{L}\p{N}](?:[\p{L}\p{N} ._-]{0,38}[\p{L}\p{N}_-])?$/u;
const INDEX_FILE = "MEMORY.md";
/** 항목 파일이 절을 나누는 제목 줄 — 본문에는 들어올 수 없다. */
const BODY_HEADING = /^## /m;

// 최대 ref 160자 = 갈래 14 + 주제 40 코드포인트(UTF-16 최대 80) + slug 64 + 구분자 2.
// 지도·목록 필터와 Windows 장치 이름은 경로 키로 쓰지 않는다.
const RESERVED_BRANCH = /^(?:all|description|objective|link|con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
export const memoryBranchSchema = z.string().max(14).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .refine((key) => !RESERVED_BRANCH.test(key));
export const memoryTopicSchema = z.string().transform((value) => value.normalize("NFC")).pipe(z.string().regex(TOPIC));
export const memorySlugSchema = z.string().regex(SLUG);
export const memoryRefSchema = z.string().min(5).max(160);


export interface MemorySaveInput {
  readonly branch: MemoryBranch;
  readonly topic: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly why: string;
  readonly how: string;
  readonly sources?: readonly MemorySource[];
  readonly links?: readonly string[];
}

export type MemoryPatch = Partial<Pick<MemorySaveInput, "title" | "description" | "why" | "how" | "sources" | "links">>;
export type MemoryChange = "save" | "update" | "verify" | "delete";

export interface CommodoreMemory {
  /** 갈래·주제·제목 순. 사령관 폴더를 모르면 `theater_unavailable`. */
  list(commodoreId: string, filter?: MemoryListFilter): readonly MemoryEntry[];
  /** 없으면 `unknown_memory`, 이름이 규칙 밖이면 `invalid_ref`. */
  read(commodoreId: string, ref: string): MemoryEntry;
  /** 디스크 원문·다이제스트 버전·출처를 함께 읽는다. */
  inspect(commodoreId: string, ref: string): MemoryStoredRecord;
  /** 전체 항목의 원문·버전·출처를 읽는다. */
  inspectAll(commodoreId: string, filter?: MemoryListFilter): readonly MemoryStoredRecord[];
  save(commodoreId: string, input: MemorySaveInput): MemoryEntry;
  /** 새 사령관으로 선택한 기억을 복사한다. 이관은 재검증이 아니므로 원래 시각을 보존한다. */
  copy(commodoreId: string, entry: MemoryEntry): MemoryEntry;
  /** 준 필드만 바꾸고 갱신·검증 시각을 갱신한다. 빈 패치는 본문을 유지하고 검증 시각만 갱신한다. */
  update(commodoreId: string, ref: string, patch: MemoryPatch): { readonly entry: MemoryEntry; readonly change: "update" | "verify" };
  remove(commodoreId: string, ref: string): void;
  /** MEMORY.md 본문 — 항목이 없으면 빈 문자열. */
  index(commodoreId: string): string;
}

export interface CommodoreMemoryOptions {
  /** Console 데이터의 사령관 폴더(`commodore/<UUID>`). 모르면 `theater_unavailable` 을 던진다. */
  readonly dirFor: (commodoreId: string) => string;
  readonly now: () => number;
  readonly onChange: (commodoreId: string, change: MemoryChange, ref: string, meta?: MemoryChangeMeta) => void;
  readonly writeFile: (file: string, data: string) => void;
}

/**
 * 비밀 값처럼 보이는 문자열 — 기억은 오래 남고 사람 화면에 보이므로 키·토큰은 받지 않는다. 정확한 판별이 아니라 흔한 모양의 거절이다.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i,
];

const PEM_PRIVATE_KEY_BLOCK = /-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g;

export function looksSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

/** `looksSecret`가 탐지하는 토큰·키 패턴을 원문에서 `[redacted]`로 가린다. */
export function maskMemorySecrets(text: string): string {
  let masked = text.replace(PEM_PRIVATE_KEY_BLOCK, "[redacted]");
  for (const pattern of SECRET_PATTERNS) {
    const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
    masked = masked.replace(new RegExp(pattern.source, flags), "[redacted]");
  }
  return masked;
}

/** 디스크 원문 바이트 기준 CAS 버전 다이제스트. */
export function memoryContentVersion(raw: string): string {
  return `sha256:${createHash("sha256").update(raw, "utf8").digest("hex")}`;
}

/** 호스트 좌표(상대 경로/논리 ID) 검증 — 절대 경로·상위 이동·제어문자·비밀 값 거절. */
export function isSafeMemoryLocator(locator: string): boolean {
  const trimmed = locator.trim();
  if (!trimmed || trimmed.length > 300 || trimmed !== locator) return false;
  if (/[\r\n\0]/.test(trimmed)) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(trimmed)) return false;
  if (trimmed.split(/[\\/]/).some((segment) => segment === "..")) return false;
  if (looksSecret(trimmed)) return false;
  return true;
}

/** ref 를 갈래·주제·slug 로 — 규칙 밖이면 `invalid_ref`. 디렉터리 이름은 NFC 로 맞춘다. */
export function parseMemoryRef(ref: string): { readonly branch: MemoryBranch; readonly topic: string; readonly slug: string } {
  if (typeof ref !== "string") throw new CommodoreStoreError("invalid_ref");
  const parts = ref.split("/");
  if (parts.length !== 3) throw new CommodoreStoreError("invalid_ref");
  return parseMemoryParts(parts[0], parts[1], parts[2]);
}

function parseMemoryParts(branchKey: unknown, topicName: unknown, slugName: unknown) {
  const branch = memoryBranchSchema.safeParse(branchKey);
  const topic = memoryTopicSchema.safeParse(topicName);
  const slug = memorySlugSchema.safeParse(slugName);
  if (!branch.success || !topic.success || !slug.success) throw new CommodoreStoreError("invalid_ref");
  return { branch: branch.data, topic: topic.data, slug: slug.data };
}

const refOf = (branch: string, topic: string, slug: string) => `${branch}/${topic}/${slug}`;

/** 소유자나 저장 폴더 자체가 링크이면 그 아래의 실경로 비교도 신뢰할 수 없다. */
export function memoryDirectory(owner: string, name: "memory" | "memory-maintenance"): string {
  const root = path.join(owner, name);
  for (const dir of [owner, root]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new CommodoreStoreError("invalid_ref");
  }
  return root;
}

export function createCommodoreMemory(options: CommodoreMemoryOptions): CommodoreMemory {
  const rootFor = (commodoreId: string) => memoryDirectory(options.dirFor(commodoreId), "memory");
  const filterRecords = (records: MemoryStoredRecord[], filter?: MemoryListFilter): MemoryStoredRecord[] => {
    if (!filter?.branch && !filter?.topic) return records;
    const topic = filter.topic?.normalize("NFC");
    return records.filter((record) =>
      (filter.branch === undefined || record.entry.branch === filter.branch)
      && (topic === undefined || record.entry.topic === topic));
  };
  const inspectAll = (commodoreId: string, filter?: MemoryListFilter): MemoryStoredRecord[] =>
    filterRecords(listMemoryStoredRecords(rootFor(commodoreId)), filter);
  const list = (commodoreId: string, filter?: MemoryListFilter): MemoryEntry[] =>
    inspectAll(commodoreId, filter).map((record) => record.entry);

  const fileOf = (commodoreId: string, ref: string) => {
    const { branch, topic, slug } = parseMemoryRef(ref);
    const root = rootFor(commodoreId);
    const topicDir = resolveMemoryTopicDir(root, branch, topic);
    return { root, branch, topic, slug, topicDir, file: path.join(topicDir, `${slug}.md`) };
  };

  const inspect = (commodoreId: string, ref: string): MemoryStoredRecord => {
    const { root, branch, topic, slug, topicDir, file } = fileOf(commodoreId, ref);
    if (!isRealDir(root) || !isRealDir(path.join(root, branch)) || !isRealDir(topicDir) || !isRealFile(file) || !containedInMemoryRoot(root, file)) {
      throw new CommodoreStoreError("unknown_memory");
    }
    const found = parseMemoryStoredRecord(fs.readFileSync(file, "utf8"), branch, topic, slug);
    if (!found) throw new CommodoreStoreError("unknown_memory");
    return found;
  };

  const find = (commodoreId: string, ref: string): MemoryEntry => inspect(commodoreId, ref).entry;

  /** 항목을 쓰고 인덱스를 다시 만든다. */
  const write = (commodoreId: string, entry: MemoryEntry) => {
    const { root, branch, topicDir, file } = fileOf(commodoreId, entry.ref);
    prepareMemoryDirectory(root, [path.join(root, branch), topicDir]);
    assertMemoryFileTarget(root, file);
    assertMemoryFileTarget(root, path.join(root, INDEX_FILE));
    options.writeFile(file, serializeMemoryEntry(entry));
    rebuildIndex(commodoreId);
  };

  const rebuildIndex = (commodoreId: string) => {
    rebuildMemoryIndex(rootFor(commodoreId), options.writeFile);
  };

  const checkText = (fields: readonly (string | undefined)[]) => {
    if (fields.some((field) => field !== undefined && looksSecret(field))) throw new CommodoreStoreError("memory_secret");
  };
  /** 항목 파일의 절 제목(`## `)과 같은 줄이 본문에 있으면 다시 읽을 때 절이 갈린다 — 쓰기 전에 거절한다. */
  const checkBody = (fields: readonly (string | undefined)[]) => {
    if (fields.some((field) => field !== undefined && BODY_HEADING.test(field))) throw new CommodoreStoreError("memory_heading");
  };

  const checkLinks = (commodoreId: string, self: string, links: readonly string[] | undefined): string[] | undefined => {
    if (links === undefined) return undefined;
    const normalized = [...new Set(links.map((link) => { const { branch, topic, slug } = parseMemoryRef(link); return refOf(branch, topic, slug); }))].filter((link) => link !== self);
    if (normalized.length > MAX_MEMORY_LINKS) throw new CommodoreStoreError("invalid_request");
    return normalized;
  };

  const save = (
    commodoreId: string,
    input: MemorySaveInput,
    timestamps?: Pick<MemoryEntry, "created" | "updated" | "verified">,
    source: MemoryChangeMeta["source"] = "normal",
    principle = false,
  ): MemoryEntry => {
    const { branch, topic, slug } = parseMemoryParts(input.branch, input.topic, input.slug);
    const ref = refOf(branch, topic, slug);
    checkText([branch, input.title, input.description, input.why, input.how, topic, slug, ...(input.links ?? []), ...(input.sources ?? []).map((src) => src.title)]);
    // 복사는 이미 읽힌 How의 본문 제목까지 보존한다. Why는 다음 절과 구분해야 한다.
    checkBody([input.why, timestamps ? undefined : input.how]);
    const existing = list(commodoreId);
    if (existing.some((entry) => entry.ref === ref)) throw new CommodoreStoreError("memory_exists");
    if (existing.length >= MAX_MEMORY_ENTRIES) throw new CommodoreStoreError("too_many_memories");
    const at = options.now();
    const entry: MemoryEntry = {
      ref, branch, topic, slug,
      title: input.title, description: input.description, why: input.why, how: input.how,
      ...(principle ? { principle } : {}),
      sources: (input.sources ?? []).slice(0, MAX_MEMORY_SOURCES),
      links: checkLinks(commodoreId, ref, input.links) ?? [],
      created: timestamps?.created ?? at, updated: timestamps?.updated ?? at, verified: timestamps?.verified ?? at,
    };
    write(commodoreId, entry);
    options.onChange(commodoreId, "save", ref, { source });
    return entry;
  };

  return {
    list,
    read: find,
    inspect,
    inspectAll,
    save: (commodoreId, input) => save(commodoreId, input, undefined, "normal"),
    copy: (commodoreId, entry) => save(commodoreId, entry, entry, "copy", entry.principle),
    update(commodoreId, ref, patch) {
      const currentRecord = inspect(commodoreId, ref);
      const current = currentRecord.entry;
      checkText([patch.title, patch.description, patch.why, patch.how, ...(patch.links ?? []), ...(patch.sources ?? []).map((src) => src.title)]);
      checkBody([patch.why, patch.how]);
      const links = checkLinks(commodoreId, current.ref, patch.links);
      const changed = [patch.title, patch.description, patch.why, patch.how, patch.sources, patch.links].some((value) => value !== undefined);
      const at = options.now();
      const entry: MemoryEntry = {
        ...current,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.why !== undefined ? { why: patch.why } : {}),
        ...(patch.how !== undefined ? { how: patch.how } : {}),
        ...(patch.sources !== undefined ? { sources: patch.sources.slice(0, MAX_MEMORY_SOURCES) } : {}),
        ...(links !== undefined ? { links } : {}),
        ...(changed ? { updated: at } : {}),
        verified: at,
      };
      write(commodoreId, entry);
      const change = changed ? "update" : "verify";
      options.onChange(commodoreId, change, current.ref, { source: "normal" });
      return { entry, change };
    },
    remove(commodoreId, ref) {
      const current = find(commodoreId, ref);
      const { root, file } = fileOf(commodoreId, current.ref);
      if (!containedInMemoryRoot(root, file)) throw new CommodoreStoreError("unknown_memory");
      assertMemoryFileTarget(root, path.join(root, INDEX_FILE));
      fs.unlinkSync(file);
      pruneEmptyMemoryDirs(file);
      rebuildIndex(commodoreId);
      options.onChange(commodoreId, "delete", current.ref, { source: "normal" });
    },
    index(commodoreId) {
      const root = rootFor(commodoreId);
      const file = path.join(root, INDEX_FILE);
      if (!isRealDir(root) || !isRealFile(file) || !containedInMemoryRoot(root, file)) return "";
      try { return fs.readFileSync(file, "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
    },
  };
}

/** tmp→rename. tmp 는 매번 새 이름으로 배타 생성해 이미 있는 자리(특히 밖을 가리키는 링크)를 따라가며 쓰지 않는다. */
export function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}-${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* 없으면 그만 */ }
    throw error;
  }
}

/** 실경로가 기억 폴더 안인지 — 밖을 가리키는 링크로 된 갈래·주제·파일은 없는 것으로 본다. */
export function containedInMemoryRoot(root: string, target: string): boolean {
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(target);
    const relative = path.relative(realRoot, real);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch { return false; }
}

/**
 * 쓰기 전에 기억 폴더·갈래·주제 자리 중 이미 있는 것이 링크이거나 디렉터리가 아니면 거절한다 —
 * mkdir 이 링크를 따라 밖에 디렉터리를 만들기 전에 막고, 만든 뒤에도 실경로 담김을 한 번 더 본다.
 */
export function prepareMemoryDirectory(root: string, dirs: readonly string[]): void {
  for (const dir of [root, ...dirs]) {
    try {
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new CommodoreStoreError("invalid_ref");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  fs.mkdirSync(dirs.at(-1) ?? root, { recursive: true, mode: 0o700 });
  for (const dir of dirs) if (!containedInMemoryRoot(root, dir)) throw new CommodoreStoreError("invalid_ref");
}

/** 이미 있는 NFC 동등 주제 폴더가 있으면 그 이름을 재사용한다(NFD 파일시스템 호환). */
export function resolveMemoryTopicDir(root: string, branch: MemoryBranch, topic: string): string {
  const normalized = topic.normalize("NFC");
  const branchDir = path.join(root, branch);
  // 대소문자를 구별하지 않는 파일시스템에서도 다른 이름의 폴더를 덮어쓰지 않는다.
  if (fs.existsSync(branchDir) && (!isRealDir(branchDir) || !fs.readdirSync(root).includes(branch))) {
    throw new CommodoreStoreError("invalid_ref");
  }
  if (isRealDir(branchDir) && containedInMemoryRoot(root, branchDir)) {
    for (const entry of fs.readdirSync(branchDir, { withFileTypes: true })) {
      if (entry.name.normalize("NFC") === normalized) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) throw new CommodoreStoreError("invalid_ref");
        return path.join(branchDir, entry.name);
      }
    }
  }
  return path.join(branchDir, normalized);
}

function assertMemoryFileTarget(root: string, file: string): void {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || !containedInMemoryRoot(root, file))) {
    throw new CommodoreStoreError("invalid_ref");
  }
}

/** MEMORY.md 색인을 링크 검사를 거쳐 원자적으로 다시 쓴다. */
export function rebuildMemoryIndex(
  root: string,
  writeFile: (file: string, data: string) => void = writeFileAtomic,
  entries: readonly MemoryEntry[] = listMemoryEntries(root),
): string {
  prepareMemoryDirectory(root, []);
  const indexFile = path.join(root, INDEX_FILE);
  assertMemoryFileTarget(root, indexFile);
  const rendered = renderMemoryIndex(entries);
  writeFile(indexFile, rendered);
  return rendered;
}

/** 사령관 `memory/` 트리를 읽어 원문·버전·출처와 함께 갈래·주제·제목 순으로 정렬한다. */
export function listMemoryStoredRecords(root: string): MemoryStoredRecord[] {
  if (!isRealDir(root)) return [];
  const records: MemoryStoredRecord[] = [];
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    const branch = dir.name;
    if (!dir.isDirectory() || !memoryBranchSchema.safeParse(branch).success) continue;
    const branchDir = path.join(root, branch);
    if (!isRealDir(branchDir) || !containedInMemoryRoot(root, branchDir)) continue;
    for (const topicName of fs.readdirSync(branchDir)) {
      const topic = topicName.normalize("NFC");
      if (!memoryTopicSchema.safeParse(topic).success) continue;
      const topicDir = path.join(branchDir, topicName);
      if (!isRealDir(topicDir) || !containedInMemoryRoot(root, topicDir)) continue;
      for (const fileName of fs.readdirSync(topicDir)) {
        if (!fileName.endsWith(".md")) continue;
        const slug = fileName.slice(0, -3);
        if (!SLUG.test(slug)) continue;
        const file = path.join(topicDir, fileName);
        if (!isRealFile(file) || !containedInMemoryRoot(root, file)) continue;
        const raw = fs.readFileSync(file, "utf8");
        const record = parseMemoryStoredRecord(raw, branch, topic, slug);
        if (record) records.push(record);
        else console.warn(`[objectives] commodore memory entry unreadable, skipped: ${refOf(branch, topic, slug)}`);
      }
    }
  }
  const order = new Map(memoryBranches(records.map(({ entry }) => entry)).map((key, i) => [key, i]));
  return records.sort(({ entry: a }, { entry: b }) =>
    order.get(a.branch)! - order.get(b.branch)! || a.topic.localeCompare(b.topic)
    || a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug));
}

/** 사령관 `memory/` 트리를 읽어 갈래·주제·제목 순으로 정렬한다. 링크와 깨진 항목은 건너뛴다. */
export function listMemoryEntries(root: string): MemoryEntry[] {
  return listMemoryStoredRecords(root).map((record) => record.entry);
}

function isRealDir(target: string): boolean {
  try { return fs.lstatSync(target).isDirectory(); } catch { return false; }
}

function isRealFile(target: string): boolean {
  try {
    const stat = fs.lstatSync(target);
    return stat.isFile() && stat.nlink === 1;
  } catch { return false; }
}

export function pruneEmptyMemoryDirs(file: string): void {
  const topicDir = path.dirname(file);
  const branchDir = path.dirname(topicDir);
  try {
    fs.rmdirSync(topicDir);
    if (!isDefaultMemoryBranch(path.basename(branchDir))) fs.rmdirSync(branchDir);
  } catch { /* 다른 항목이 남아 있으면 그대로 둔다. */ }
}

const FRONTMATTER_KEYS = ["title", "description", "sources", "links", "created", "updated", "verified"] as const;

/** frontmatter 값은 한 줄 JSON 이다 — 문자열·배열 모두 유효한 YAML 이기도 해 사람이 열어도 읽힌다. */
export function serializeMemoryEntry(entry: MemoryEntry): string {
  const head = {
    title: entry.title,
    description: entry.description,
    sources: entry.sources.map((source) => ({ objectiveId: source.objectiveId, title: source.title })),
    links: entry.links,
    created: new Date(entry.created).toISOString(),
    updated: new Date(entry.updated).toISOString(),
    verified: new Date(entry.verified).toISOString(),
  };
  return [
    "---",
    ...FRONTMATTER_KEYS.map((key) => `${key}: ${JSON.stringify(head[key])}`),
    ...(entry.principle ? ["principle: true"] : []),
    "---",
    "",
    "## Why",
    entry.why.trim(),
    "",
    "## How to apply",
    entry.how.trim(),
    "",
  ].join("\n");
}

const sourceSchema = z.object({ objectiveId: z.string().min(1).max(128), title: z.string().min(1).max(300) });
const headSchema = z.object({
  title: z.string().min(1).max(MAX_MEMORY_TITLE),
  description: z.string().min(1).max(MAX_MEMORY_DESCRIPTION),
  sources: z.array(sourceSchema).max(MAX_MEMORY_SOURCES).catch([]),
  links: z.array(z.string().max(160)).max(MAX_MEMORY_LINKS).catch([]),
  created: z.iso.datetime(),
  updated: z.iso.datetime(),
  verified: z.iso.datetime(),
  principle: z.boolean().optional().catch(undefined),
});

export function parseMemoryStoredRecord(raw: string, branch: MemoryBranch, topic: string, slug: string): MemoryStoredRecord | null {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw.replaceAll("\r\n", "\n"));
  if (!match) return null;
  const head: Record<string, unknown> = {};
  for (const line of match[1]!.split("\n")) {
    const field = /^([a-zA-Z]+): (.*)$/.exec(line);
    if (!field) continue;
    try { head[field[1]!] = JSON.parse(field[2]!); } catch { return null; }
  }
  const parsed = headSchema.safeParse(head);
  if (!parsed.success) return null;
  const body = match[2]!;
  const { why, how } = parseBodySections(body);
  if (!why || !how) return null;
  const entry: MemoryEntry = {
    ref: refOf(branch, topic, slug), branch, topic, slug,
    ...(parsed.data.principle ? { principle: true } : {}),
    title: parsed.data.title, description: parsed.data.description, why, how,
    sources: parsed.data.sources,
    links: parsed.data.links.filter((link) => { try { parseMemoryRef(link); return true; } catch { return false; } }),
    created: Date.parse(parsed.data.created), updated: Date.parse(parsed.data.updated), verified: Date.parse(parsed.data.verified),
  };
  return {
    entry,
    raw,
    version: memoryContentVersion(raw),
  };
}

export function parseMemoryEntryFile(raw: string, branch: MemoryBranch, topic: string, slug: string): MemoryEntry | null {
  return parseMemoryStoredRecord(raw, branch, topic, slug)?.entry ?? null;
}

/** 본문 절 제목(`## `) 포함 여부 — 정리 저장소와 일반 저장소가 같은 검증을 쓴다. */
export function hasMemoryBodyHeading(text: string): boolean {
  return BODY_HEADING.test(text);
}

function parseBodySections(body: string): { readonly why: string; readonly how: string } {
  const lines = body.split("\n");
  // 절 제목은 줄 맨 앞의 `## ` 뿐이다 — 쓰기 검사(BODY_HEADING)와 같은 기준이라, 본문의 들여쓴 `## ` 줄은 본문으로 남는다.
  const whyStart = lines.findIndex((line) => line.trimEnd() === "## Why");
  if (whyStart < 0) return { why: "", how: "" };
  const howAfterWhy = lines.slice(whyStart + 1).findIndex((line) => line.trimEnd() === "## How to apply");
  if (howAfterWhy >= 0) {
    const howStart = whyStart + 1 + howAfterWhy;
    const whyRest = lines.slice(whyStart + 1, howStart);
    const whyEnd = whyRest.findIndex((line) => /^## /.test(line));
    const why = (whyEnd < 0 ? whyRest : whyRest.slice(0, whyEnd)).join("\n").trim();
    // `## How to apply`는 파일의 마지막 절이므로 끝까지 원문 그대로 복원한다(`## ` 줄·코드 블록 포함).
    const how = lines.slice(howStart + 1).join("\n").trim();
    return { why, how };
  }
  // 비표준 순서(`## How to apply`가 `## Why` 앞)의 기존 수동 파일 호환.
  const howStart = lines.findIndex((line) => line.trimEnd() === "## How to apply");
  if (howStart < 0) return { why: "", how: "" };
  const howRest = lines.slice(howStart + 1, whyStart);
  const howEnd = howRest.findIndex((line) => /^## /.test(line));
  const how = (howEnd < 0 ? howRest : howRest.slice(0, howEnd)).join("\n").trim();
  const whyRest = lines.slice(whyStart + 1);
  const whyEnd = whyRest.findIndex((line) => /^## /.test(line));
  const why = (whyEnd < 0 ? whyRest : whyRest.slice(0, whyEnd)).join("\n").trim();
  return { why, how };
}

/** MEMORY.md — 갈래·주제 머리 아래 한 줄씩. 사령관이 턴마다 받는 목록이자 사람이 폴더를 열었을 때의 입구다. */
export function renderMemoryIndex(entries: readonly MemoryEntry[]): string {
  if (!entries.length) return "";
  const lines: string[] = ["# fleet-memory", ""];
  for (const branch of memoryBranches(entries)) {
    const inBranch = entries.filter((entry) => entry.branch === branch);
    if (!inBranch.length) continue;
    lines.push(`## ${branch}`);
    for (const topic of [...new Set(inBranch.map((entry) => entry.topic))]) {
      lines.push(`### ${topic}`);
      for (const entry of inBranch.filter((item) => item.topic === topic)) {
        lines.push(`- [${entry.title.replace(/[\r\n]+/g, " ").replaceAll("]", ")")}](${entry.branch}/${encodeURI(entry.topic)}/${entry.slug}.md) — ${entry.description.replace(/[\r\n]+/g, " ")} (${entry.principle ? "principle, " : ""}verified ${new Date(entry.verified).toISOString().slice(0, 10)})`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
