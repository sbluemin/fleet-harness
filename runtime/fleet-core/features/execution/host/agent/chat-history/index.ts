import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import type { ReadImage } from "../read-image.js";
import { readImage, saveImage } from "./images.js";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentChatJournalEvent, AgentChatStreamEvent } from "../chat-events.js";
import { boundarySchema, displayEvent } from "./display.js";
import { appendLine, readLines, scopedFile } from "./files.js";
import { groupFilter, readTranscriptHistory, type LegacyReplayContext } from "./legacy.js";

export interface LegacyChatHistory { readonly transcriptPaths: readonly string[] }
interface HistoryContext extends LegacyReplayContext { readonly cwd: string; readonly legacy?: LegacyChatHistory }
interface PageOptions { readonly tail?: boolean; readonly group?: boolean; readonly transcript?: boolean }
export interface ChatHistory {
  saveImage?(image: ReadImage): Promise<string | undefined>;
  readImage?(id: string): Promise<ReadImage | null>;
  replay(sink: (event: AgentChatStreamEvent, at: number) => void, signal: AbortSignal): Promise<{ turns: number }>;
  append(event: AgentChatStreamEvent, at: number): void;
  boundary(info: { at: number; reason: "open" | "resume" | "provider-switch" | "account-switch" | "clear"; model: string }): void;
  page(cursor: string | undefined, limit: number, options?: PageOptions): Promise<{
    entries: readonly AgentChatJournalEvent[]; nextCursor: string | null; truncated: boolean;
  }>;
  flush(): Promise<void>;
}
export interface ChatHistoryStore {
  open(objectiveId: string, context: HistoryContext): ChatHistory;
  /** Capture before deleting the record; call only after the durable deletion succeeds. */
  prepareRemoval(objectiveId: string): () => Promise<void>;
}
interface StoreOptions {
  readonly consoleDataDir: string;
  readonly resolveObjective: (id: string) => { readonly commodoreId?: string; readonly parentObjectiveId?: string } | undefined | null;
  readonly legacyProjectsDir?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const JOURNAL_CAP = 2_000;
const TRANSCRIPT_KINDS = new Set(["dispatch", "text", "tool", "ask", "ask-settled", "turn-end", "command", "command-end", "job", "job-end", "error"]);
const segment = (value: string): boolean => /^[a-zA-Z0-9_-]{1,200}$/.test(value);

// Only old, captured top-level Claude transcripts. No searching by id, following
// subagent output paths, importing settings or launching a CLI to read history.
async function legacyEntries(context: HistoryContext, projects: string, options: PageOptions, signal?: AbortSignal) {
  const entries: AgentChatJournalEvent[] = [];
  let truncated = false;
  for (const candidate of new Set(context.legacy?.transcriptPaths)) {
    signal?.throwIfAborted();
    if (typeof candidate !== "string" || !path.isAbsolute(candidate) || path.dirname(path.dirname(candidate)) !== projects || !/^[\w-]+\.jsonl$/.test(path.basename(candidate))) continue;
    const file = await scopedFile(projects, candidate).catch(() => null);
    if (!file) continue;
    const history = await readTranscriptHistory(file, { ...context, limit: JOURNAL_CAP, maxBytes: MAX_BYTES, full: !options.group, signal });
    if (!history) continue;
    for (const entry of history.entries) {
      if (options.transcript && !TRANSCRIPT_KINDS.has(entry.event.kind)) continue;
      const parsed = displayEvent.safeParse(entry.event);
      if (parsed.success) entries.push({ ...entry, event: parsed.data });
    }
    truncated ||= history.truncated || entries.length > JOURNAL_CAP;
    if (entries.length > JOURNAL_CAP) entries.splice(0, entries.length - JOURNAL_CAP);
  }
  return { entries: entries.map((entry, i) => ({ ...entry, seq: i + 1 })), truncated };
}

async function snapshot(file: string, context: HistoryContext, projects: string, options: PageOptions, signal?: AbortSignal) {
  const journal = await readLines(file, MAX_BYTES, signal).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  let truncated = journal?.truncated ?? false;
  let cleared = false;
  let group = groupFilter();
  const entries = new Map<string | number, AgentChatJournalEvent>();
  for (const { line, position } of journal?.lines ?? []) {
    signal?.throwIfAborted();
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || !Number.isFinite(row.at) || Math.abs(row.at) > 8.64e15) continue;
    if (row.reason === "clear" && boundarySchema.safeParse(row).success) {
      cleared = true;
      truncated = false;
      entries.clear();
      group = groupFilter();
      continue;
    }
    if (!row.event || (options.transcript && !TRANSCRIPT_KINDS.has(row.event.kind))) continue;
    const parsed = displayEvent.safeParse(row.event);
    if (!parsed.success || (options.group && !group(parsed.data))) continue;
    const event = parsed.data;
    // Progress is a snapshot. Replace it at its latest position, just like the
    // live journal. Reserve the first window for legacy entries so a missing
    // legacy file or a rolling byte window cannot shift a Fleet cursor.
    const key = event.kind === "job-progress" ? event.id : position;
    entries.delete(key);
    entries.set(key, { seq: JOURNAL_CAP + position, at: row.at, event });
    if (entries.size > JOURNAL_CAP) {
      entries.delete(entries.keys().next().value!);
      truncated = true;
    }
  }
  const legacy = cleared || truncated ? { entries: [], truncated: false } : await legacyEntries(context, projects, options, signal);
  const rows = [...legacy.entries, ...entries.values()];
  return { entries: rows.slice(-JOURNAL_CAP), truncated: truncated || legacy.truncated || rows.length > JOURNAL_CAP };
}

/** One ordered writer per Fleet session across live sessions, reopen and cold reads. */
export function createChatHistoryStore(opts: StoreOptions): ChatHistoryStore {
  const projects = path.resolve(opts.legacyProjectsDir ?? path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(homedir(), ".claude"), "projects"));
  const imageWrites = new Map<string, Promise<unknown>>();
  function queueImage<T>(file: string, work: () => Promise<T>) {
    const write = Promise.resolve(imageWrites.get(file)).then(work).catch(() => undefined).finally(() => {
      if (imageWrites.get(file) === write) imageWrites.delete(file);
    });
    imageWrites.set(file, write);
    return write;
  }
  const writers = new Map<string, { lines: string[]; done: Promise<void> }>();
  // Each committed removal invalidates old handles. A retry that recreates the
  // same member id must wait for the unlink before reading or writing its file.
  const removals = new Map<string, Promise<void>>();
  function locate(id: string) {
    const record = segment(id) ? opts.resolveObjective(id) : null;
    const owner = record?.commodoreId;
    const parent = record?.parentObjectiveId ?? id;
    if (!owner || !segment(owner) || !segment(parent)) return null;
    return path.join(opts.consoleDataDir, CONSOLE_DATA_DIRECTORIES.commodore, owner, "objectives", parent, `chat-${id}.jsonl`);
  }
  function enqueue(file: string, line: string) {
    const current = writers.get(file);
    if (current) { current.lines.push(line); return; }
    const lines = [line];
    const previousRemoval = removals.get(file);
    const done = Promise.resolve().then(async () => {
      try {
        await previousRemoval;
        while (lines.length) {
          const safe = await scopedFile(opts.consoleDataDir, file);
          await appendLine(safe, lines.splice(0).join("\n"));
        }
      } catch {
        // No raw paths or input in diagnostics. A failed write must not break a turn.
        console.warn("[chat] history_write_failed");
      } finally {
        // Retire synchronously with the final queue check so that a subsequent
        // append always has either a running drain or a new one.
        if (writers.get(file)?.lines === lines) writers.delete(file);
      }
    });
    writers.set(file, { lines, done });
  }
  return {
    open(id, context) {
      const file = locate(id);
      const previousRemoval = file ? removals.get(file) : undefined;
      const flush = async () => {
        if (file) await Promise.all([removals.get(file), writers.get(file)?.done, imageWrites.get(file)]);
      };
      const active = () => file && removals.get(file) === previousRemoval && locate(id) === file ? file : null;
      async function read(options: PageOptions, signal?: AbortSignal) {
        await flush();
        const target = active();
        if (!target) return { entries: [], truncated: false };
        const safe = await scopedFile(opts.consoleDataDir, target);
        return snapshot(safe, context, projects, options, signal);
      }
      return {
        async saveImage(image) {
          await previousRemoval;
          const target = active();
          if (!target) return;
          return queueImage(target, () => saveImage(opts.consoleDataDir, target, image));
        },
        async readImage(imageId) {
          await previousRemoval;
          const target = active();
          return target ? readImage(opts.consoleDataDir, target, imageId).catch(() => null) : null;
        },
        async replay(sink, signal) {
          signal.throwIfAborted();
          const { entries } = await read({}, signal);
          signal.throwIfAborted();
          const unanswered = new Set<string>();
          let sawJobs = false;
          for (const { event, at } of entries) {
            signal.throwIfAborted();
            sink(event, at ?? Date.now());
            if (event.kind === "ask") unanswered.add(event.id);
            if (event.kind === "ask-settled") unanswered.delete(event.id);
            if (event.kind === "job" || event.kind === "job-progress" || event.kind === "jobs") sawJobs = true;
          }
          // A terminated CLI cannot answer a recovered permission card or own a
          // running job. Close the UI only; these are not new transcript events.
          const end = entries.at(-1)?.at ?? Date.now();
          for (const id of unanswered) sink({ kind: "ask-settled", id, outcome: "dismissed" }, end);
          if (sawJobs) sink({ kind: "jobs", ids: [] }, end);
          return { turns: countReplayedTurns(entries) };
        },
        append(event, at) {
          try {
            const target = active();
            if (!target || !Number.isFinite(at)) return;
            const parsed = displayEvent.safeParse(event);
            if (parsed.success) enqueue(target, JSON.stringify({ at, event: parsed.data }));
          } catch {
            console.warn("[chat] history_write_failed");
          }
        },
        boundary(info) {
          const target = active();
          const parsed = boundarySchema.safeParse(info);
          if (!target || !parsed.success) return;
          enqueue(target, JSON.stringify(parsed.data));
          if (info.reason === "clear") void queueImage(target, async () => {
            await previousRemoval;
            const safe = await scopedFile(opts.consoleDataDir, target);
            await fs.rm(safe + ".images", { recursive: true, force: true });
          });
        },
        async page(cursor, limit, options = {}) {
          const after = cursor ? Number(cursor) : 0;
          if (!Number.isSafeInteger(after) || after < 0) throw new Error("cursor_expired");
          const { entries, truncated } = await read(options);
          if (options.tail && !cursor) return { entries: entries.slice(-limit), nextCursor: null, truncated: truncated || entries.length > limit };
          const remaining = entries.filter(({ seq }) => seq > after);
          const page = remaining.slice(0, limit);
          return { entries: page, nextCursor: remaining.length > limit && page.length ? String(page.at(-1)!.seq) : null, truncated: truncated && after < (entries[0]?.seq ?? 1) - 1 };
        },
        flush,
      };
    },
    prepareRemoval(id) {
      const file = locate(id);
      if (!file) return async () => {};
      const previousRemoval = removals.get(file);
      return () => {
        const current = removals.get(file);
        if (current && current !== previousRemoval) return current;
        const pending = writers.get(file)?.done;
        writers.delete(file);
        const removal = Promise.all([previousRemoval, pending, imageWrites.get(file)]).then(async () => {
          try {
            const safe = await scopedFile(opts.consoleDataDir, file);
            await fs.rm(safe + ".images", { recursive: true, force: true });
            const stat = await fs.lstat(safe);
            if (stat.isFile() && stat.nlink === 1) await fs.unlink(safe);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        });
        removals.set(file, removal);
        return removal;
      };
    },
  };
}

export function countReplayedTurns(entries: readonly AgentChatJournalEvent[]): number {
  let count = 0;
  let turnOpen = false;
  let hasContent = false;
  for (const { event } of entries) {
    if (event.kind === "dispatch") {
      count += 1;
      turnOpen = true;
      hasContent = false;
    } else if (event.kind === "turn-start") {
      // dispatch 바로 뒤의 start는 같은 턴의 시작 좌표다. 반면 내용 뒤의 start는 transcript
      // carrier가 여는 다음 bubbleless 턴이고, 열린 턴이 없을 때의 start도 새 턴이다.
      if (!turnOpen || hasContent) count += 1;
      turnOpen = true;
      hasContent = false;
    } else if (event.kind === "text"
      || event.kind === "tool-start"
      || event.kind === "tool"
      || event.kind === "received"
      || event.kind === "ask") {
      // 상한이 턴 중간을 자르면 첫 retained 이벤트가 내용일 수 있다. 클라이언트 appendItem이
      // 만드는 bubbleless 턴과 같은 한 턴을 여기서도 센다.
      if (!turnOpen) count += 1;
      turnOpen = true;
      hasContent = true;
    } else if (event.kind === "turn-end") {
      turnOpen = false;
      hasContent = false;
    }
  }
  return count;
}
