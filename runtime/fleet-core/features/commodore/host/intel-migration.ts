import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { NOFOLLOW_FLAG } from "@fleet-console/infra";
import { COMMODORE_ID } from "./entities.js";
import {
  listMemoryEntries,
  MAX_MEMORY_DESCRIPTION,
  MAX_MEMORY_TITLE,
  memorySlugSchema,
  parseMemoryEntryFile,
  prepareMemoryDirectory,
  rebuildMemoryIndex,
  resolveMemoryTopicDir,
  serializeMemoryEntry,
  writeFileAtomic,
  type MemoryEntry,
} from "./memory.js";

/**
 * 구형 사령관 `intel` → fleet-memory(`theater/정보/`) 1회 이관.
 *
 * 공개 프로토콜·스키마에서 `intel`/`sources`가 제거되어도 이관 자체가 깨지지 않도록 최소 구형 읽기 경계를
 * 이 파일 안에 자급한다. 메모리 디렉터리 준비·직렬화·파싱·색인 갱신은 `memory.ts`의 기존 구현을 그대로 재사용한다.
 * 각 사령관별로 모든 메모리 항목과 `MEMORY.md` 색인이 디스크에 커밋·검증된 뒤에만 원본 `state.json`의 `intel`을 비운다.
 * 중단·재시작 시 동일 직렬화 본문을 인식해 중복 없이 이어 가고, 이미 다른 내용의 메모리가 같은 slug를 점유 중이면
 * 기존 파일을 보존하고 다음 suffix로 피한다.
 */

export const INTEL_MIGRATION_BRANCH = "theater" as const;
export const INTEL_MIGRATION_TOPIC = "정보".normalize("NFC");

/** ISO-8601 4자리 연도(`9999-12-31T23:59:59.999Z`) 상한 — `memory.ts`의 `z.iso.datetime()`이 왕복할 수 있는 범위다. */
const MAX_LEGACY_TIMESTAMP_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
const MAX_LEGACY_INTEL_TEXT = 4_000;
const MEMORY_INDEX_FILE = "MEMORY.md";
const MIGRATION_MARKER_FILE = ".migration.json";
const MAX_SLUG_ATTEMPTS = 10_000;

const legacyTimestampSchema = z.number().int().nonnegative().max(MAX_LEGACY_TIMESTAMP_MS);

/** 구형 `state.json`의 `intel` 항목 최소 읽기 스키마. */
const legacyIntelItemSchema = z.object({
  id: z.string().min(1).max(128),
  at: legacyTimestampSchema,
  source: z.string().min(1).max(128),
  text: z.string().min(1).max(MAX_LEGACY_INTEL_TEXT).refine((value) => value.trim().length > 0),
  editedAt: legacyTimestampSchema.optional(),
}).strict();

type LegacyIntelItem = z.output<typeof legacyIntelItemSchema>;

/** `Why` 출처 표기 보강용 구형 `sources` 최소 읽기 스키마 — 손상된 출처가 있어도 유효한 `intel` 이관을 막지 않는다. */
const legacySourceItemSchema = z.object({
  id: z.string().min(1).max(128),
  label: z.string().trim().min(1).max(200),
  locator: z.string().trim().min(1).max(512),
});

type LegacySourceItem = z.output<typeof legacySourceItemSchema>;

export interface CommodoreIntelMigrationResult {
  readonly migratedCommodores: number;
  readonly migratedEntries: number;
  readonly unresolved: number;
}

/** 구형 `intel.id`에서 결정적 기본 slug를 만든다. 충돌 시 `-2`, `-3` 순으로 회피한다. */
export function legacyIntelBaseSlug(id: string): string {
  const hash = createHash("sha256").update(id).digest("hex").slice(0, 8);
  const cleaned = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  const slug = cleaned ? `intel-${cleaned}-${hash}` : `intel-${hash}`;
  return memorySlugSchema.parse(slug);
}

/** 미이관 구형 `intel`이 남아 있는지 판정한다(`undefined`와 빈 배열 `[]`만 완료로 본다). */
export function hasPendingLegacyIntel(record: Record<string, unknown>): boolean {
  if (!Object.hasOwn(record, "intel") || record.intel === undefined) return false;
  return !(Array.isArray(record.intel) && record.intel.length === 0);
}

/**
 * 일반 `store.commit`이 미이관 구형 `intel`(과 `sources`)을 실수로 덮어쓰지 않도록 디스크 원본에서 보존한다.
 * 스키마가 이미 `intel`을 포함하는 경우(구버전 호환)는 그대로 통과시키고, 스키마에서 `intel`이 제거된 뒤
 * 기동 이관이 실패·보류되어 디스크에 `intel`이 남아 있을 때만 원시 필드를 함께 유지한다.
 */
export function preservePendingLegacyIntel(
  stateFile: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (Object.hasOwn(payload, "intel")) return payload;
  if (!lstatOrNull(stateFile)) return payload;
  const existingRaw = readRegularContainedFile(path.dirname(stateFile), stateFile);
  const existing: unknown = JSON.parse(existingRaw);
  if (!isPlainObject(existing)) throw new Error("intel_migration_invalid_state_record");
  if (!hasPendingLegacyIntel(existing)) return payload;
  return {
    ...payload,
    intel: existing.intel,
    ...(Object.hasOwn(existing, "sources") && existing.sources !== undefined ? { sources: existing.sources } : {}),
  };
}

/**
 * 현재 스키마 호환을 위해 `intel`을 빈 배열로 비운다.
 * 스키마에서 `intel`/`sources`가 제거된 뒤에는 키 삭제로 줄여도 이관 멱등성이 그대로 유지된다.
 */
function clearLegacyIntel(record: Record<string, unknown>): Record<string, unknown> {
  return { ...record, intel: [] };
}

/** Console 슬롯 lock 아래, `migrateCommodoreData` 직후이자 `createCommodoreEntities` 전에 실행한다. */
export function migrateCommodoreIntel(dataDir: string): CommodoreIntelMigrationResult {
  let migratedCommodores = 0;
  let migratedEntries = 0;
  let unresolved = 0;
  try {
    const rootStat = lstatOrNull(dataDir);
    if (!rootStat) return { migratedCommodores, migratedEntries, unresolved };
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("intel_migration_unsafe_root");
    const root = fs.realpathSync.native(dataDir);
    const entitiesRoot = path.join(root, "commodore");
    const entitiesStat = lstatOrNull(entitiesRoot);
    if (!entitiesStat) return { migratedCommodores, migratedEntries, unresolved };
    ensureExistingContainedDirectory(root, entitiesRoot);

    for (const entry of fs.readdirSync(entitiesRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!COMMODORE_ID.test(entry.name)) continue;
      try {
        const outcome = migrateCommodoreDir(entitiesRoot, entry.name);
        if (outcome.migrated > 0) {
          migratedCommodores += 1;
          migratedEntries += outcome.migrated;
        }
      } catch (error) {
        unresolved += 1;
        console.warn(`[commodore] intel migration ${entry.name}: ${error instanceof Error ? error.message : "intel_migration_failed"}; source preserved`);
      }
    }
  } catch (error) {
    unresolved += 1;
    console.warn(`[commodore] intel migration console-data: ${error instanceof Error ? error.message : "intel_migration_io_failed"}; source preserved`);
  }
  return { migratedCommodores, migratedEntries, unresolved };
}

function migrateCommodoreDir(entitiesRoot: string, id: string): { readonly migrated: number } {
  const dir = path.join(entitiesRoot, id);
  ensureExistingContainedDirectory(entitiesRoot, dir);
  // workspace → UUID 이주가 아직 완료되지 않은 디렉터리는 다음 기동에서 그 이주가 끝난 뒤 처리한다.
  if (lstatOrNull(path.join(dir, MIGRATION_MARKER_FILE)) !== null) return { migrated: 0 };

  const stateFile = path.join(dir, "state.json");
  if (!lstatOrNull(stateFile)) return { migrated: 0 };
  const rawStateText = readRegularContainedFile(dir, stateFile);
  let parsedRaw: unknown;
  try { parsedRaw = JSON.parse(rawStateText); } catch { return { migrated: 0 }; }
  if (!isPlainObject(parsedRaw)) return { migrated: 0 };
  if (!hasPendingLegacyIntel(parsedRaw)) return { migrated: 0 };
  if (!Array.isArray(parsedRaw.intel)) throw new Error("intel_migration_invalid_intel_field");

  // 한 항목이라도 규격 밖이면 조용히 누락하지 않고 이 사령관의 이관을 보류한다(fail-closed).
  const items: LegacyIntelItem[] = [];
  for (const entry of parsedRaw.intel) {
    const parsed = legacyIntelItemSchema.safeParse(entry);
    if (!parsed.success) throw new Error("intel_migration_invalid_intel_item");
    items.push(parsed.data);
  }

  const sourcesById = new Map<string, LegacySourceItem>();
  if (Array.isArray(parsedRaw.sources)) {
    for (const candidate of parsedRaw.sources) {
      const parsed = legacySourceItemSchema.safeParse(candidate);
      if (parsed.success && !sourcesById.has(parsed.data.id)) sourcesById.set(parsed.data.id, parsed.data);
    }
  }

  const memoryRoot = path.join(dir, "memory");
  const memoryStat = lstatOrNull(memoryRoot);
  if (memoryStat && (!memoryStat.isDirectory() || memoryStat.isSymbolicLink() || !isContainedPath(dir, memoryRoot))) {
    throw new Error("intel_migration_unsafe_memory_root");
  }
  const existingBefore = memoryStat ? listMemoryEntries(memoryRoot) : [];

  const branchDir = path.join(memoryRoot, INTEL_MIGRATION_BRANCH);
  const topicDir = resolveMemoryTopicDir(memoryRoot, INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC);
  prepareMemoryDirectory(memoryRoot, [branchDir, topicDir]);
  ensureExistingContainedDirectory(dir, memoryRoot);

  const claimedSlugs = new Set<string>();
  const committedEntries: MemoryEntry[] = [];

  for (const item of items) {
    const baseSlug = legacyIntelBaseSlug(item.id);
    const template = buildMigratedEntry(item, baseSlug, sourcesById);
    const expectedSerialized = serializeMemoryEntry(template);

    let resolvedEntry: MemoryEntry | null = null;
    for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt += 1) {
      const slug = candidateSlug(baseSlug, attempt);
      if (claimedSlugs.has(slug)) continue;
      const file = path.join(topicDir, `${slug}.md`);
      if (lstatOrNull(file)) {
        const existingRaw = readRegularContainedFile(memoryRoot, file);
        if (existingRaw === expectedSerialized) {
          // 이전 실행의 중단 지점에서 이미 커밋된 동일 항목 — 다시 쓰거나 복제하지 않는다.
          const parsed = parseMemoryEntryFile(existingRaw, INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, slug);
          if (!parsed) throw new Error("intel_migration_entry_verification_failed");
          resolvedEntry = parsed;
          claimedSlugs.add(slug);
          break;
        }
        // 기존 메모리와 slug 충돌 — 기존 항목을 그대로 두고 다음 후보 slug를 고른다.
        continue;
      }
      writeFileAtomic(file, expectedSerialized);
      const written = readRegularContainedFile(memoryRoot, file);
      const reparsed = parseMemoryEntryFile(written, INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, slug);
      if (written !== expectedSerialized || !reparsed) throw new Error("intel_migration_entry_verification_failed");
      resolvedEntry = reparsed;
      claimedSlugs.add(slug);
      break;
    }
    if (!resolvedEntry) throw new Error("intel_migration_slug_exhausted");
    committedEntries.push(resolvedEntry);
  }

  // 기존 메모리와 새 이관 항목이 모두 실제 메모리 트리에서 온전히 읽히는지 확인한 뒤 색인을 갱신한다.
  const afterEntries = listMemoryEntries(memoryRoot);
  const afterByRef = new Map(afterEntries.map((entry) => [entry.ref, entry]));
  for (const prior of existingBefore) {
    const current = afterByRef.get(prior.ref);
    if (!current || !isDeepStrictEqual(current, prior)) throw new Error("intel_migration_existing_memory_mismatch");
  }
  for (const expected of committedEntries) {
    const current = afterByRef.get(expected.ref);
    if (!current || !isDeepStrictEqual(current, expected)) throw new Error("intel_migration_committed_entry_missing");
  }

  const indexFile = path.join(memoryRoot, MEMORY_INDEX_FILE);
  const renderedIndex = rebuildMemoryIndex(memoryRoot, writeFileAtomic, afterEntries);
  if (readRegularContainedFile(memoryRoot, indexFile) !== renderedIndex) {
    throw new Error("intel_migration_index_verification_failed");
  }

  // 모든 메모리 파일과 MEMORY.md 색인이 커밋·검증된 뒤에만 원본 state.json을 비운다.
  const clearedRecord = clearLegacyIntel(parsedRaw);
  writeFileAtomic(stateFile, JSON.stringify(clearedRecord));
  if (!isDeepStrictEqual(JSON.parse(readRegularContainedFile(dir, stateFile)), clearedRecord)) {
    throw new Error("intel_migration_state_verification_failed");
  }

  return { migrated: committedEntries.length };
}

function candidateSlug(base: string, attempt: number): string {
  if (attempt <= 1) return base;
  const suffix = `-${attempt}`;
  const prefix = base.slice(0, 64 - suffix.length).replace(/-+$/, "");
  return memorySlugSchema.parse(`${prefix || "intel"}${suffix}`);
}

function buildMigratedEntry(
  item: LegacyIntelItem,
  slug: string,
  sourcesById: ReadonlyMap<string, LegacySourceItem>,
): MemoryEntry {
  const normalizedText = item.text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const firstLine = normalizedText
    .split("\n")
    .map(normalizeSingleLine)
    .find((line) => line.length > 0) ?? (normalizeSingleLine(item.id) || "Legacy intel");
  const title = clipText(firstLine, MAX_MEMORY_TITLE);
  const description = clipText(firstLine, MAX_MEMORY_DESCRIPTION);

  const sourceMeta = sourcesById.get(item.source);
  const sourceLabel = sourceMeta
    ? `${normalizeSingleLine(sourceMeta.label)} (${normalizeSingleLine(sourceMeta.locator)}, ${normalizeSingleLine(item.source)})`
    : normalizeSingleLine(item.source);
  const atIso = new Date(item.at).toISOString();
  const editedPart = item.editedAt !== undefined ? `, edited: ${new Date(item.editedAt).toISOString()}` : "";
  const why = sanitizeSectionBody(`Legacy intel migrated (source: ${sourceLabel}, date: ${atIso}${editedPart}).`);
  const how = sanitizeSectionBody(normalizedText);

  const created = item.at;
  const verified = item.editedAt !== undefined ? Math.max(item.at, item.editedAt) : item.at;
  const updated = verified;

  return {
    ref: `${INTEL_MIGRATION_BRANCH}/${INTEL_MIGRATION_TOPIC}/${slug}`,
    branch: INTEL_MIGRATION_BRANCH,
    topic: INTEL_MIGRATION_TOPIC,
    slug,
    title,
    description,
    why,
    how,
    sources: [],
    links: [],
    created,
    updated,
    verified,
  };
}

function normalizeSingleLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

function clipText(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 1) return value.slice(0, max);
  let end = max - 1;
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  const prefix = value.slice(0, end).trimEnd();
  return `${prefix || value.slice(0, end)}…`;
}

function sanitizeSectionBody(value: string): string {
  // memory.ts의 section()은 줄 맨 앞의 `## `만 절 제목으로 구분한다. 본문 유실을 막기 위해 한 단계 낮춘다.
  return value.replace(/^## /gm, "### ").trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function lstatOrNull(target: string): fs.Stats | null {
  try { return fs.lstatSync(target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function isContainedPath(root: string, target: string): boolean {
  try {
    const realRoot = fs.realpathSync.native(root);
    const realTarget = fs.realpathSync.native(target);
    const relative = path.relative(realRoot, realTarget);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

function ensureExistingContainedDirectory(root: string, dir: string): void {
  const stat = lstatOrNull(dir);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink() || !isContainedPath(root, dir)) {
    throw new Error("intel_migration_unsafe_directory");
  }
}

function readRegularContainedFile(root: string, file: string): string {
  const stat = lstatOrNull(file);
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || !isContainedPath(root, file)) {
    throw new Error("intel_migration_unsafe_file");
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}
