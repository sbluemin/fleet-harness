import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NOFOLLOW_FLAG, writeAtomicSync } from "@fleet-console/infra/fs-store";
import { isDeepStrictEqual } from "node:util";
import { sanitizeObjectiveRecord } from "../../workspace/host/durable-state.js";
import { documentFromBoard, documentFromObjective, object, type ObjectiveDocument, type ObjectiveDocumentContext } from "./storage-codec.js";
import type { StoredObjective } from "@fleet-console/protocol/features/objectives/shared/types";

/** 옛 원본에서 아직 없는 id만 현재 owner 트리로 복사한다. 원본은 지우지 않는다. */
export interface LegacyQuarantine {
  id: string | null;
  sourceHash: string;
  location: string;
  reason: string;
}
export interface LegacyImportResult {
  documents: readonly ObjectiveDocument[];
  entries: readonly { archiveId: string; archivedAt: number; objectiveId: string }[];
  deletions: readonly { deletionId: string; targetId: string; deletedAt: number; expiresAt: number; kind: "objective" | "theater"; objectiveIds: readonly string[] }[];
  events: readonly { eventId: string; channel: "objective:archived" | "objective:restored" | "objective:deleted" | "objective:purged"; objectiveId: string; sessionIds: readonly string[] }[];
  quarantine: readonly LegacyQuarantine[];
  /** 옛 원본에서 이 owner로 귀속된 id. 다시 수입하지 않도록 원장에 남긴다. */
  touched: readonly string[];
}
const ledgerFile = (dir: string) => path.join(dir, ".archive-migration", "imported.json");
export function readImportedIds(dir: string): { readonly ok: true; readonly ids: Set<string> } | { readonly ok: false } {
  const file = ledgerFile(dir);
  if (!exists(file)) return { ok: true, ids: new Set() };
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { ids?: unknown };
    return { ok: true, ids: new Set(Array.isArray(raw.ids) ? raw.ids.filter((id): id is string => typeof id === "string" && segment(id)) : []) };
  } catch { return { ok: false }; }
}
export function rememberImported(dir: string, ids: readonly string[]): void {
  const prior = readImportedIds(dir);
  const next = prior.ok ? prior.ids : new Set<string>();
  const before = [...next].sort().join("\n");
  for (const id of ids) if (segment(id)) next.add(id);
  const sorted = [...next].sort();
  if (prior.ok && exists(ledgerFile(dir)) && before === sorted.join("\n")) return;
  fs.mkdirSync(path.dirname(ledgerFile(dir)), { recursive: true, mode: 0o700 });
  writeAtomicSync(ledgerFile(dir), JSON.stringify({ ids: sorted }));
}
const pendingFile = (dir: string) => path.join(dir, ".archive-migration", "pending-index.json");
export function readPendingIndex(dir: string): Set<string> {
  try {
    const raw = JSON.parse(fs.readFileSync(pendingFile(dir), "utf8")) as { ids?: unknown };
    return new Set(Array.isArray(raw.ids) ? raw.ids.filter((id): id is string => typeof id === "string") : []);
  } catch { return new Set(); }
}
export function recordPendingIndex(dir: string, id: string): void {
  const ids = readPendingIndex(dir);
  ids.add(id);
  fs.mkdirSync(path.dirname(pendingFile(dir)), { recursive: true, mode: 0o700 });
  const tmp = `${pendingFile(dir)}.${process.pid}-${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ids: [...ids].sort() }), { flag: "wx", mode: 0o600 });
  fs.renameSync(tmp, pendingFile(dir));
}
export function clearPendingIndex(dir: string, ids: readonly string[]): void {
  const left = readPendingIndex(dir);
  const before = [...left].sort().join("\n");
  for (const id of ids) left.delete(id);
  const sorted = [...left].sort();
  if (exists(pendingFile(dir)) && before === sorted.join("\n")) return;
  fs.mkdirSync(path.dirname(pendingFile(dir)), { recursive: true, mode: 0o700 });
  writeAtomicSync(pendingFile(dir), JSON.stringify({ ids: sorted }));
}

const channels: Record<string, LegacyImportResult["events"][number]["channel"]> = {
  "operation:archived": "objective:archived", "operation:restored": "objective:restored", "operation:deleted": "objective:deleted", "operation:purged": "objective:purged",
  "objective:archived": "objective:archived", "objective:restored": "objective:restored", "objective:deleted": "objective:deleted", "objective:purged": "objective:purged",
};
/** 드라이브 문자나 UNC 접두가 있는 경로만 Windows 경로다. path.win32.isAbsolute는 POSIX "/x"도 참이다. */
const isWindowsPath = (value: string) => /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
const segment = (id: string) => /^[a-zA-Z0-9_-]{1,200}$/.test(id);

function sameCwd(left: string, right: string): boolean {
  const slash = (value: string) => value.replace(/[\\/]+/g, "/").replace(/\/+$/, "");
  const a = slash(left);
  const b = slash(right);
  // win32 경로는 드라이브 문자만이 아니라 전체 대소문자를 접는다. POSIX 경로는 구분한다.
  if (isWindowsPath(left) && isWindowsPath(right)) return a.toLowerCase() === b.toLowerCase();
  return a === b;
}
function legacyNames(cwd: string): readonly string[] {
  const names = new Set<string>();
  const add = (value: string) => {
    const legacy = value.replace(/[^a-zA-Z0-9]/g, "-");
    if (legacy && legacy.length <= 255) names.add(legacy);
  };
  add(cwd);
  const drive = /^([A-Za-z])(?=[:\\/])/.exec(cwd);
  const letter = drive?.[1];
  if (letter) add((letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase()) + cwd.slice(1));
  return [...names];
}
/** 목표가 폴더별 `workspaces/<이름>`에 살던 시절의 폴더 이름. 읽지 못한 옛 데이터도 이름으로 보호할 때 쓴다. */
export function workspaceDirectoryNames(canonicalCwd: string): readonly [current: string, ...legacy: string[]] {
  if (!canonicalCwd) throw new Error("Workspace cwd is required");
  const legacy = canonicalCwd.replace(/[^a-zA-Z0-9]/g, "-");
  // 해시 접미사와 잠금 디렉터리의 .lock까지 파일명 길이 한도 안에 남긴다.
  const current = `${legacy.slice(0, 180)}--${createHash("sha256").update(canonicalCwd).digest("hex")}`;
  return legacy.length <= 255 ? [current, legacy] : [current];
}
function hashOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
function readSource(file: string): Buffer {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("legacy_unreadable");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try { return fs.readFileSync(fd); } finally { fs.closeSync(fd); }
}
/** 직전 보드의 pending 초안은 객체다. 현행 문서는 pending: true와 펼친 제목·시각만 받는다. */
function expandPendingDraft(raw: Record<string, unknown>): Record<string, unknown> {
  if (!object(raw.pending)) return raw;
  const draft = raw.pending;
  const createdAt = Number(draft.createdAt);
  const session = {
    ...(typeof draft.sessionName === "string" ? { sessionName: draft.sessionName } : {}),
    ...(typeof draft.model === "string" ? { model: draft.model } : {}),
    ...(typeof draft.effort === "string" ? { effort: draft.effort } : {}),
  };
  return { ...raw, pending: true,
    ...(typeof draft.title === "string" ? { title: draft.title } : {}),
    ...(Number.isFinite(createdAt) ? { ts: { createdAt, updatedAt: createdAt } } : {}),
    ...(Object.keys(session).length ? { session } : {}),
  };
}
function renameKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renameKeys);
  if (!object(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const next = key === "operationId" ? "id" : key === "operationIntent" ? "lifecycleIntent" : key === "parentOperationId" ? "parentObjectiveId" : key === "ownerOperationId" ? "ownerObjectiveId" : key;
    if (next === "ownerObjectiveId" && "ownerObjectiveId" in out) continue;
    out[next] = key === "kind" && item === "operation" ? "objectiveRecord" : renameKeys(item);
  }
  return out;
}
function exists(file: string): boolean {
  try { fs.lstatSync(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
function copyTree(source: string, target: string): void {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    const link = fs.readlinkSync(source);
    try {
      fs.symlinkSync(link, target);
      if (fs.readlinkSync(target) !== link) throw new Error("link_mismatch");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        console.warn(`[objectives] symlink skipped: ${source}; original preserved`);
        return;
      }
      throw error;
    }
    return;
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(source)) copyTree(path.join(source, name), path.join(target, name));
    return;
  }
  if (stat.isFile()) {
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    if (!fs.readFileSync(source).equals(fs.readFileSync(target))) throw new Error("copy_mismatch");
    fs.chmodSync(target, 0o600);
    return;
  }
  throw new Error("unsupported_file");
}

interface RecordHit { node: ReturnType<typeof sanitizeObjectiveRecord>; archived?: { archiveId: string; archivedAt: number }; deleted?: { deletionId: string; targetId: string; deletedAt: number; expiresAt: number; kind: "objective" | "theater" }; purged?: { eventId: string; sessionIds: readonly string[] } }

export function readLegacyObjectiveRecord(value: unknown): ReturnType<typeof sanitizeObjectiveRecord> {
  const renamed = renameKeys(value);
  return sanitizeObjectiveRecord(object(renamed) ? { ...renamed, id: renamed.id ?? renamed.operationId } : renamed);
}
/** 옛 `state.json`에 판 번호 말고 남은 것이 있는가. */
export function legacyRows(raw: unknown): raw is Record<string, unknown> {
  return object(raw) && Object.keys(raw).some((key) => key !== "version" && key !== "revision" && !(Array.isArray(raw[key]) && raw[key].length === 0));
}

/** 옛 `state.json`이 든 목표가 모두 옮겨졌는가. 읽을 수 없는 행은 옮기지 못한 것이다. 퇴역한 셸 목표만 옮기지 않는다. */
export function legacyObjectivesSettled(raw: Record<string, unknown>, settled: ReadonlySet<string>): boolean {
  const rows = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
  const bodies = [...rows(raw.operations), ...rows(raw.objectiveRecords),
    ...rows(raw.deletionTombstones).flatMap((row) => object(row) ? [row.operation, row.objectiveRecord, ...rows(row.operations), ...rows(row.objectiveRecords), ...rows(row.descendants)] : [])];
  return bodies.every((body) => {
    if (body === undefined || body === null) return true;
    const id = readLegacyObjectiveRecord(body)?.id;
    return id ? settled.has(id) : object(body) && body.type === "shell";
  });
}

/** 직전 명부의 별칭만 다룬다. archive/백업은 이관 원본이 아니다. */
export interface LegacyTheaterAlias {
  readonly theaterId: string;
  readonly alias: unknown;
  readonly registered: boolean;
}
export function legacyTheaterAliases(source: Record<string, unknown>): readonly LegacyTheaterAlias[] {
  const aliases: LegacyTheaterAlias[] = [];
  const collect = (value: unknown, registered: boolean) => {
    if (object(value) && typeof value.id === "string" && Object.hasOwn(value, "alias")) aliases.push({ theaterId: value.id, alias: value.alias, registered });
  };
  if (Array.isArray(source.theaters)) for (const theater of source.theaters) collect(theater, true);
  if (Array.isArray(source.deletionTombstones)) for (const row of source.deletionTombstones) if (object(row) && row.kind === "theater") collect(row.theater, false);
  return aliases;
}

/** 복구 중인 구 저널은 기존 해시의 입력을 유지한다. 기동이 끝나면 이 임시 사본도 정리한다. */
export function retainRegistrationAliases(source: Record<string, unknown>, normalized: Record<string, unknown>): Record<string, unknown> {
  const retain = (value: unknown, old: unknown): unknown => object(value) && object(old) && Object.hasOwn(old, "alias") ? { ...value, alias: old.alias } : value;
  const oldTheaters = Array.isArray(source.theaters) ? source.theaters : [];
  const oldDeletions = Array.isArray(source.deletionTombstones) ? source.deletionTombstones : [];
  return { ...normalized,
    theaters: Array.isArray(normalized.theaters) ? normalized.theaters.map((row) => retain(row, oldTheaters.find((old) => object(row) && object(old) && old.id === row.id))) : normalized.theaters,
    ...(Array.isArray(normalized.deletionTombstones) ? { deletionTombstones: normalized.deletionTombstones.map((row) => {
      if (!object(row) || row.kind !== "theater") return row;
      const old = oldDeletions.find((old) => object(old) && old.deletionId === row.deletionId);
      return { ...row, theater: retain(row.theater, object(old) ? old.theater : undefined) };
    }) } : {}),
  };
}

function collect(previousRaw: Record<string, unknown>, archive: unknown, theaterIds: ReadonlySet<string>): Map<string, RecordHit> {
  const hits = new Map<string, RecordHit>();
  const take = (value: unknown, extra?: Partial<RecordHit>) => {
    const node = readLegacyObjectiveRecord(value);
    if (!node || !theaterIds.has(node.theaterId) || !segment(node.id)) return;
    const prior = hits.get(node.id);
    hits.set(node.id, { node, ...prior, ...extra });
  };
  for (const key of ["operations", "objectiveRecords"] as const) {
    const rows = previousRaw[key];
    if (Array.isArray(rows)) for (const row of rows) take(row);
  }
  for (const row of Array.isArray(previousRaw.deletionTombstones) ? previousRaw.deletionTombstones : []) {
    if (!object(row) || typeof row.deletionId !== "string" || !Number.isFinite(row.deletedAt) || !Number.isFinite(row.expiresAt)) continue;
    const kind = row.kind === "theater" ? "theater" as const : "objective" as const;
    for (const body of [row.operation, row.objectiveRecord, ...(Array.isArray(row.operations) ? row.operations : []), ...(Array.isArray(row.objectiveRecords) ? row.objectiveRecords : []), ...(Array.isArray(row.descendants) ? row.descendants : [])]) {
      take(body, { deleted: { deletionId: row.deletionId, targetId: kind === "theater" && object(row.theater) && typeof row.theater.id === "string" ? row.theater.id : "", deletedAt: row.deletedAt as number, expiresAt: row.expiresAt as number, kind } });
    }
  }
  const visit = (raw: unknown) => {
    if (!object(raw)) return;
    for (const row of Array.isArray(raw.entries) ? raw.entries : []) {
      if (!object(row)) continue;
      take(row.operation ?? row.objective, typeof row.archiveId === "string" && Number.isFinite(row.archivedAt) ? { archived: { archiveId: row.archiveId, archivedAt: row.archivedAt as number } } : {});
    }
    for (const row of Array.isArray(raw.deletions) ? raw.deletions : []) {
      if (!object(row) || typeof row.deletionId !== "string" || !Number.isFinite(row.deletedAt) || !Number.isFinite(row.expiresAt)) continue;
      const kind = row.kind === "theater" ? "theater" as const : "objective" as const;
      const bodies = [row.operation, row.objective, ...(Array.isArray(row.operations) ? row.operations : []), ...(Array.isArray(row.objectives) ? row.objectives : []), ...(Array.isArray(row.descendants) ? row.descendants : [])];
      for (const body of bodies) take(body, { deleted: { deletionId: row.deletionId, targetId: typeof row.targetId === "string" ? row.targetId : "", deletedAt: row.deletedAt as number, expiresAt: row.expiresAt as number, kind } });
    }
    for (const row of Array.isArray(raw.events) ? raw.events : []) {
      if (!object(row) || typeof row.eventId !== "string") continue;
      const channel = channels[String(row.channel)];
      if (channel !== "objective:purged") continue;
      const body = row.operation ?? row.objective;
      const sessions = object(body) && Array.isArray(body.childSessions) ? body.childSessions.flatMap((child) => object(child) && typeof child.id === "string" ? [child.id] : []) : [];
      take(body, { purged: { eventId: row.eventId, sessionIds: sessions.filter(segment) } });
    }
    if (object(raw.transaction)) visit(raw.transaction.archive ?? raw.transaction);
  };
  visit(archive);
  return hits;
}

export function importMissingObjectives(deps: {
  dataDir: string;
  owner: ObjectiveDocumentContext & { readonly directory: string };
  previousRaw: Record<string, unknown>;
  ownerOf?: (objectiveId: string, theaterId: string, explicit?: string) => string | null;
  known: ReadonlySet<string>;
  /** 다른 commodore가 이미 가져간 옛 목표. 같은 Theater를 둔 commodore가 여럿이어도 한 번만 이주한다. */
  claimed: ReadonlySet<string>;
  quarantined: readonly { id: string | null; sourceHash: string; reason: string }[];
  prepareDir: (dir: string) => void;
  writeJson: (file: string, value: unknown) => void;
  accept: (value: unknown) => ObjectiveDocument;
  warn: (message: string) => void;
}): LegacyImportResult {
  const empty = { documents: [], entries: [], deletions: [], events: [], quarantine: [], touched: [] };
  const ledger = readImportedIds(deps.owner.directory);
  if (!ledger.ok) {
    deps.warn(`[objectives] owner ${deps.owner.commodoreId}: imported.json unreadable; import skipped`);
    return empty;
  }
  const pending = readPendingIndex(deps.owner.directory);
  const touched = new Set<string>(ledger.ids);
  const documents: ObjectiveDocument[] = [];
  const entries: LegacyImportResult["entries"][number][] = [];
  const deletions: { deletionId: string; targetId: string; deletedAt: number; expiresAt: number; kind: "objective" | "theater"; objectiveIds: string[] }[] = [];
  const events: LegacyImportResult["events"][number][] = [];
  const quarantine: LegacyQuarantine[] = [];
  const noteIndex = (id: string, hit?: RecordHit) => {
    if (!hit) return;
    if (hit.archived && !entries.some((row) => row.objectiveId === id)) entries.push({ ...hit.archived, objectiveId: id });
    if (hit?.deleted) {
      const prior = deletions.find((row) => row.deletionId === hit.deleted!.deletionId);
      if (prior) { if (!prior.objectiveIds.includes(id)) prior.objectiveIds.push(id); }
      else deletions.push({ ...hit.deleted, targetId: hit.deleted.kind === "objective" ? id : hit.deleted.targetId || deps.owner.legacyTheaterId, objectiveIds: [id] });
    }
  };
  const warnOnce = (key: string, message: string) => { if (!quarantine.some((row) => row.location === key)) deps.warn(message); };
  let archive: unknown = null;
  const archiveFile = path.join(deps.dataDir, "operations-archive.json");
  if (exists(archiveFile)) {
    try { archive = JSON.parse(fs.readFileSync(archiveFile, "utf8")); }
    catch { warnOnce(archiveFile, `[objectives] operations-archive.json: unreadable; original preserved`); }
  }
  const theaterIds = new Set([deps.owner.legacyTheaterId, ...(deps.owner.legacyTheaterIds ?? [])].filter((id) => id.length > 0));
  const belongs = (id: string, theaterId: string, explicit?: string) => deps.ownerOf
    ? deps.ownerOf(id, theaterId, explicit) === deps.owner.commodoreId
    : !explicit || explicit === deps.owner.commodoreId;
  const records = new Map([...collect(deps.previousRaw, archive, theaterIds)].filter(([id, hit]) => hit.node && belongs(id, hit.node.theaterId, hit.node.commodoreId)));
  const folders = deps.owner.legacyFolders ?? [{ path: deps.owner.legacyCwd, ids: [...theaterIds] }];
  const cwdFor = (theaterId?: string) => folders.find((folder) => theaterId && folder.ids.includes(theaterId))?.path ?? deps.owner.legacyCwd;
  const trees: { dir: string; whole: boolean; name: string; cwd: string; theaterId: string }[] = [];
  for (const folder of folders) {
    if (!folder.path) continue;
    const names = new Set<string>(legacyNames(folder.path));
    try { for (const name of workspaceDirectoryNames(folder.path)) names.add(name); } catch { /* 사라진 경로도 옛 이름으로 찾는다. */ }
    for (const name of names) {
      const root = path.join(deps.dataDir, "workspaces", name);
      const objectives = path.join(root, "objectives");
      if (!exists(objectives) || fs.lstatSync(root).isSymbolicLink() || fs.lstatSync(objectives).isSymbolicLink()) continue;
      let identity: string | null = null;
      const identityFile = path.join(root, "cwd.json");
      if (exists(identityFile) && !fs.lstatSync(identityFile).isSymbolicLink()) {
        try {
          const parsed = JSON.parse(fs.readFileSync(identityFile, "utf8")) as { cwd?: unknown };
          identity = typeof parsed.cwd === "string" ? parsed.cwd : null;
        } catch { identity = null; }
      }
      const legacyName = legacyNames(folder.path).includes(name);
      if (!legacyName && identity !== null && !sameCwd(identity, folder.path)) continue;
      trees.push({ dir: objectives, name, whole: identity !== null && sameCwd(identity, folder.path), cwd: folder.path, theaterId: folder.ids[0] ?? "" });
    }
  }
  const wanted = new Map<string, { source?: string; hit?: RecordHit; cwd?: string }>();
  for (const tree of trees) {
    let entriesOnDisk: fs.Dirent[] = [];
    try { entriesOnDisk = fs.readdirSync(tree.dir, { withFileTypes: true }); }
    catch (error) { deps.warn(`[objectives] ${tree.name}: ${error instanceof Error ? error.message : "unreadable"}; original preserved`); continue; }
    for (const entry of entriesOnDisk) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "commodore") continue;
      const id = entry.name;
      if (!segment(id)) {
        quarantine.push({ id: null, sourceHash: hashOf(Buffer.from(id)), location: path.join(tree.name, id), reason: "legacy_unreadable" });
        continue;
      }
      if (touched.has(id)) continue;
      if (deps.known.has(id)) {
        if (pending.has(id)) noteIndex(id, records.get(id));
        touched.add(id);
        continue;
      }
      if (deps.claimed.has(id)) continue;
      const source = path.join(tree.dir, id);
      if (entry.isSymbolicLink()) {
        quarantine.push({ id, sourceHash: hashOf(Buffer.from(source)), location: source, reason: "legacy_unreadable" });
        continue;
      }
      const file = path.join(source, "objective.json");
      let bodyTheater: string | undefined;
      let bodyOwner: string | undefined;
      if (exists(file) && !fs.lstatSync(file).isSymbolicLink()) {
        try {
          const raw = renameKeys(JSON.parse(fs.readFileSync(file, "utf8")));
          bodyOwner = object(raw) && typeof raw.commodoreId === "string" ? raw.commodoreId : undefined;
          const draft = object(raw) && object(raw.pending) ? raw.pending : undefined;
          bodyTheater = object(raw) && typeof raw.theaterId === "string" ? raw.theaterId : draft && typeof draft.theaterId === "string" ? draft.theaterId : undefined;
        } catch { /* 본문 판정 실패는 복사 단계에서 격리한다. */ }
      }
      const hit = records.get(id);
      const owned = tree.whole || (bodyTheater !== undefined && theaterIds.has(bodyTheater)) || (hit?.node != null && theaterIds.has(hit.node.theaterId));
      if (!owned) {
        const bytes = exists(file) ? fs.readFileSync(file) : Buffer.from(id);
        quarantine.push({ id, sourceHash: hashOf(bytes), location: file, reason: "legacy_unattributed" });
        deps.warn(`[objectives] ${id}: legacy_unattributed; original preserved`);
        continue;
      }
      if (!belongs(id, hit?.node?.theaterId ?? bodyTheater ?? tree.theaterId, bodyOwner ?? hit?.node?.commodoreId)) continue;
      wanted.set(id, { source, hit, cwd: tree.cwd });
    }
  }
  for (const [id, hit] of records) {
    if (touched.has(id)) continue;
    if (deps.known.has(id)) { if (pending.has(id)) noteIndex(id, hit); touched.add(id); continue; }
    if (deps.claimed.has(id)) continue;
    if (!wanted.has(id)) wanted.set(id, { hit });
  }

  deps.prepareDir(deps.owner.directory);
  for (const name of fs.readdirSync(deps.owner.directory)) {
    if (name.startsWith(".import-")) fs.rmSync(path.join(deps.owner.directory, name), { recursive: true, force: true });
  }
  for (const [id, item] of wanted) {
    const sourceFile = item.source ? path.join(item.source, "objective.json") : "";
    const sourceBytes = sourceFile && exists(sourceFile) ? readSource(sourceFile) : Buffer.from(JSON.stringify(item.hit?.node ?? { id }));
    const sourceHash = hashOf(sourceBytes);
    if (deps.quarantined.some((row) => row.id === id && row.sourceHash === sourceHash && row.reason === "legacy_unreadable")) continue;
    const staging = path.join(deps.owner.directory, `.import-${id}`);
    try {
      const backupDir = path.join(deps.owner.directory, ".archive-migration");
      deps.prepareDir(backupDir);
      const backup = path.join(backupDir, `${sourceHash}.json`);
      if (!exists(backup)) {
        const fd = fs.openSync(backup, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG, 0o600);
        try { fs.writeFileSync(fd, sourceBytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      if (!readSource(backup).equals(sourceBytes)) throw new Error("legacy_backup_mismatch");
      if (item.source) copyTree(item.source, staging);
      else fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
      const boardFile = path.join(staging, "objective.json");
      const parsed = exists(boardFile) ? renameKeys(JSON.parse(fs.readFileSync(boardFile, "utf8"))) : { id, rank: 0, note: "", missions: [] };
      if (!object(parsed)) throw new SyntaxError("legacy_unreadable");
      const raw = expandPendingDraft(parsed);
      const fallbackCwd = item.hit?.node?.cwd ?? item.cwd ?? cwdFor(item.hit?.node?.theaterId);
      const board = { rank: 0, note: "", missions: [], ...raw, id, ...(typeof raw.cwd === "string" ? {} : { cwd: fallbackCwd }) } as StoredObjective;
      let doc = documentFromBoard(board);
      if (item.hit?.node) doc = documentFromObjective({ ...item.hit.node, commodoreId: deps.owner.commodoreId }, doc);
      if (!doc.cwd) doc = { ...doc, cwd: fallbackCwd };
      doc = deps.accept(renameKeys(doc));
      deps.writeJson(boardFile, doc);
      if (!isDeepStrictEqual(JSON.parse(readSource(boardFile).toString("utf8")), doc)) throw new Error("legacy_verification_failed");
      recordPendingIndex(deps.owner.directory, id);
      fs.renameSync(staging, path.join(deps.owner.directory, id));
      documents.push(doc);
      touched.add(id);
      const hit = item.hit;
      if (hit?.archived && !deps.known.has(id)) entries.push({ ...hit.archived, objectiveId: id });
      if (hit?.deleted) {
        const prior = deletions.find((row) => row.deletionId === hit.deleted!.deletionId);
        if (prior) prior.objectiveIds = [...prior.objectiveIds, id];
        else deletions.push({ ...hit.deleted, targetId: hit.deleted.kind === "objective" ? id : hit.deleted.targetId || deps.owner.legacyTheaterId, objectiveIds: [id] });
      }
      if (hit?.purged) events.push({ eventId: hit.purged.eventId, channel: "objective:purged", objectiveId: id, sessionIds: hit.purged.sessionIds });
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      const permanent = error instanceof SyntaxError || (error instanceof Error && /^(objective_|invalid_|archive_)/.test(error.message));
      if (permanent) quarantine.push({ id, sourceHash, location: sourceFile || id, reason: "legacy_unreadable" });
      deps.warn(`[objectives] ${id}: ${error instanceof Error ? error.message : "legacy_unreadable"}; original preserved`);
    }
  }
  return { documents, entries, deletions, events, quarantine, touched: [...touched] };
}
