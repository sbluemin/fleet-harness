import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  DESKTOP_RECORD_CAPTURE_GAP_MS, DESKTOP_RECORD_FRAME_MS, DESKTOP_RECORD_MAX_BYTES, DESKTOP_RECORD_MAX_MS,
  DESKTOP_RECORD_MAX_RETAINED, DESKTOP_RECORD_RETAIN_MS,
  isDesktopRecordReply, type DesktopRecordCaptureGap, type DesktopRecordCommand, type DesktopRecordReply,
  type DesktopRecordTruncatedReason,
} from "@fleet-console/protocol/desktop";
import type { ChromeRecording } from "../../browser/host/mcp.js";
import type { BrowserCaller, BrowserService } from "../../browser/host/service.js";
import type { ComputerUseService } from "../../computer-use/host/computer-use.js";

const DEFAULT_ACTIVE_WAIT_MS = DESKTOP_RECORD_MAX_MS + 2_000;
const DEFAULT_FULL_WAIT_MS = 2_000;
const DEFAULT_POLL_INTERVAL_MS = 250;

export class RecordToolError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "RecordToolError";
    this.code = code;
    this.details = details;
  }
}

export interface RecordToolDeps {
  readonly browser: Pick<BrowserService, "record">;
  readonly computerUse: Pick<ComputerUseService, "record">;
  readonly evidenceDirectory: (sessionId: string) => string | null;
  readonly dataDir: string;
  readonly activeWaitMs?: number;
  readonly fullWaitMs?: number;
  readonly pollIntervalMs?: number;
}
export interface RecordToolCtx {
  readonly objectiveId: string | null;
  readonly browser: (BrowserCaller & { readonly browserId: string }) | null;
  readonly chrome?: (tabId?: string) => ChromeRecording;
  readonly computer: () => { readonly owner: string; readonly actor: string } | null;
  readonly session: AbortSignal;
  readonly lifetime: AbortSignal;
  readonly signal: AbortSignal;
  readonly onRecorded?: (bytes: Buffer) => Promise<void> | void;
}

const start = z.object({
  target: z.enum(["browser", "chrome", "computer"]).describe("Fleet Browser tab, Fleet Chrome tab under your control (select first, no activation needed), or the current authorized Computer Use window."),
  render: z.boolean().optional().describe("Chrome only. Keep a hidden page rendering during recording without selecting it. The page may receive focus and visibility events. Defaults to false."),
  tabId: z.string().min(1).max(256).optional().describe("Browser or Chrome. Defaults to your current tab."),
  region: z.object({
    x: z.number().int().min(0).max(65535), y: z.number().int().min(0).max(65535),
    width: z.number().int().min(1).max(65535), height: z.number().int().min(1).max(65535),
  }).strict().optional().describe("Crop within the target, from top left (viewport CSS pixels for browser and chrome, capture pixels for computer)."),
}).strict();

type Send = (command: DesktopRecordCommand, signal?: AbortSignal) => Promise<DesktopRecordReply>;
function resolveTarget(deps: RecordToolDeps, ctx: RecordToolCtx, args: z.infer<typeof start>): Send {
  if (args.target === "chrome") {
    if (!ctx.chrome) throw new Error("record_chrome_access_required");
    const send = ctx.chrome(args.tabId);
    return (command, signal) => send(command, signal, args.render);
  }
  if (args.render !== undefined) throw new Error("record_unexpected_render");
  const browser = ctx.browser;
  if (!browser) throw new Error("record_session_unavailable");
  if (args.target === "browser") return (command, signal) => deps.browser.record(browser, { command, tabId: args.tabId }, signal);
  if (args.tabId !== undefined) throw new Error("record_unexpected_tab");
  const identity = ctx.computer();
  if (!identity) throw new Error("record_computer_access_required");
  return async (command, signal) => {
    const allowed = () => {
      const now = ctx.computer();
      return now?.owner === identity.owner && now.actor === identity.actor;
    };
    if (command.action !== "cancel" && !allowed()) throw new Error("record_computer_access_required");
    const result = await deps.computerUse.record(identity.owner, identity.actor, command, signal);
    if (command.action !== "cancel" && !allowed()) throw new Error("record_computer_access_required");
    return result;
  };
}

function formatRecordWarning(
  frames: number,
  maxCaptureGapMs?: number,
  captureGaps?: readonly DesktopRecordCaptureGap[],
  truncated?: true,
  truncatedReason?: DesktopRecordTruncatedReason,
): string | undefined {
  const parts: string[] = [];
  if (truncated) {
    parts.push(truncatedReason === "capture_timeout"
      ? "Recording stopped early because frame capture timed out. Only frames captured before the stall were saved; later actions are not included."
      : truncatedReason === "limit"
        ? "Recording stopped early because the recording limit was reached. Only earlier frames were saved."
        : "Recording stopped early because the recording timed out. Only frames encoded before the timeout were saved; later actions may not be included.");
  }
  if (frames === 1) parts.push("No motion captured. Check the target and timing.");
  const gaps = captureGaps ?? [];
  const maxGap = maxCaptureGapMs ?? (gaps.length > 0 ? Math.max(...gaps.map((g) => g.durationMs)) : undefined);
  if (gaps.length > 0 || (maxGap !== undefined && maxGap >= DESKTOP_RECORD_CAPTURE_GAP_MS)) {
    const count = Math.max(1, gaps.length);
    const summary = gaps.length > 0
      ? gaps.slice(0, 5).map((g) => `${g.durationMs}ms at ${g.atMs}ms`).join(", ") + (gaps.length > 5 ? `, +${gaps.length - 5} more` : "")
      : `max ${maxGap}ms`;
    parts.push(
      `Capture gap detected (${count} ${count === 1 ? "interval" : "intervals"} >= ${DESKTOP_RECORD_CAPTURE_GAP_MS}ms; ${summary}; target ~${DESKTOP_RECORD_FRAME_MS}ms). Unlike still-screen deduplication, frames were not sampled during these intervals, so an apparent freeze or jump there may be a recorder stall rather than product UI stutter.`,
    );
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function truncatedNotice(
  truncated?: true,
  truncatedReason?: DesktopRecordTruncatedReason,
  hasSegments = false,
): Record<string, unknown> {
  if (!truncated) return {};
  return {
    truncated: true,
    ...(truncatedReason ? { truncatedReason } : {}),
    reason: truncatedReason === "capture_timeout"
      ? "Frame capture timed out. Only frames captured before the stall were saved."
      : truncatedReason === "limit"
        ? (hasSegments
          ? "Recording limit reached. Only earlier segments were saved."
          : "Recording limit reached. Only earlier frames were saved.")
        : (hasSegments
          ? "Recording timed out. Only completed earlier segments were saved."
          : "Recording timed out. Only frames encoded before the timeout were saved."),
  };
}

async function save(
  deps: RecordToolDeps,
  ctx: RecordToolCtx,
  result: DesktopRecordReply,
  options?: { readonly truncated?: true; readonly truncatedReason?: DesktopRecordTruncatedReason },
): Promise<Record<string, unknown>> {
  if (!isDesktopRecordReply(result) || result.status !== "stopped") throw new Error("record_invalid_result");
  const { webpBase64, width, height, frames, durationMs, maxCaptureGapMs, captureGaps } = result;
  const data = Buffer.from(webpBase64, "base64");
  if (data.length > DESKTOP_RECORD_MAX_BYTES || data.length < 30 || data.toString("latin1", 0, 4) !== "RIFF"
    || data.readUInt32LE(4) + 8 !== data.length || data.toString("latin1", 8, 12) !== "WEBP") throw new Error("record_invalid_result");
  const name = `clip-${randomUUID()}.webp`;
  // An objective owns its unsealed file. A standalone Commodore has no evidence store.
  try {
    const root = ctx.objectiveId === null ? mkdtempSync(path.join(realpathSync(deps.dataDir), "clip-")) : deps.evidenceDirectory(ctx.objectiveId);
    if (!root) throw new Error("record_no_directory");
    if (ctx.objectiveId === null) ctx.session.addEventListener("abort", () => {
      try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort on shutdown */ }
    }, { once: true });
    const file = path.join(root, name);
    writeFileSync(file, data, { flag: "wx", mode: 0o600 });
    // Display history takes a copy of these validated bytes. It never reopens the temporary file.
    try { await ctx.onRecorded?.(data); } catch { /* The recording itself is already saved. */ }
    const warning = formatRecordWarning(frames, maxCaptureGapMs, captureGaps, options?.truncated, options?.truncatedReason);
    return {
      path: file, bytes: data.length, width, height, frames, durationMs,
      ...(maxCaptureGapMs !== undefined ? { maxCaptureGapMs } : {}),
      ...(captureGaps && captureGaps.length > 0 ? { captureGaps } : {}),
      ...(warning ? { warning } : {}),
      ...(ctx.objectiveId === null ? { temporary: "Available until this session ends." } : { evidencePath: name, sealed: false }),
    };
  } catch { throw new Error("record_save_failed"); }
}

type BusyCode = "record_busy" | "record_busy_active" | "record_busy_full";
type RecordTarget = z.infer<typeof start>["target"];

interface Waiter {
  wake: () => void;
}

interface TrackedRecording {
  readonly startedAt: number;
  readonly activeUntil: number;
  readonly expiresAt: number;
}

class TargetTracker {
  private readonly records = new Map<string, TrackedRecording>();
  private readonly queue: Waiter[] = [];

  private prune(now: number): void {
    for (const [id, entry] of this.records) {
      if (entry.expiresAt <= now) this.records.delete(id);
    }
  }

  markStarted(id: string, now: number): void {
    this.prune(now);
    const activeUntil = now + DESKTOP_RECORD_MAX_MS;
    this.records.set(id, {
      startedAt: now,
      activeUntil,
      expiresAt: activeUntil + DESKTOP_RECORD_RETAIN_MS,
    });
  }

  markReleased(id: string): void {
    if (this.records.delete(id)) this.wakeHead();
  }

  enqueue(waiter: Waiter): void {
    this.queue.push(waiter);
  }

  dequeue(waiter: Waiter): void {
    const idx = this.queue.indexOf(waiter);
    if (idx === -1) return;
    this.queue.splice(idx, 1);
    if (idx === 0) this.wakeHead();
  }

  isHead(waiter: Waiter): boolean {
    return this.queue[0] === waiter;
  }

  wakeHead(): void {
    this.queue[0]?.wake();
  }

  estimateRetrySeconds(kind: BusyCode, now: number): number {
    this.prune(now);
    const maxActiveSec = Math.ceil(DESKTOP_RECORD_MAX_MS / 1000);
    const maxRetainSec = Math.ceil(DESKTOP_RECORD_RETAIN_MS / 1000);
    let latestActiveUntil: number | undefined;
    let earliestExpiry: number | undefined;
    for (const entry of this.records.values()) {
      if (entry.activeUntil > now && (latestActiveUntil === undefined || entry.activeUntil > latestActiveUntil)) {
        latestActiveUntil = entry.activeUntil;
      }
      if (entry.expiresAt > now && (earliestExpiry === undefined || entry.expiresAt < earliestExpiry)) {
        earliestExpiry = entry.expiresAt;
      }
    }
    if (kind === "record_busy_active") {
      const remainingMs = latestActiveUntil !== undefined ? Math.max(1_000, latestActiveUntil - now) : DESKTOP_RECORD_MAX_MS;
      return Math.max(1, Math.min(maxActiveSec, Math.ceil(remainingMs / 1000)));
    }
    if (kind === "record_busy_full") {
      const remainingMs = earliestExpiry !== undefined ? Math.max(1_000, earliestExpiry - now) : DESKTOP_RECORD_RETAIN_MS;
      return Math.max(1, Math.min(maxRetainSec, Math.ceil(remainingMs / 1000)));
    }
    if (latestActiveUntil !== undefined) {
      return Math.max(1, Math.min(maxActiveSec, Math.ceil(Math.max(1_000, latestActiveUntil - now) / 1000)));
    }
    if (this.records.size >= DESKTOP_RECORD_MAX_RETAINED && earliestExpiry !== undefined) {
      return Math.max(1, Math.min(maxRetainSec, Math.ceil(Math.max(1_000, earliestExpiry - now) / 1000)));
    }
    return maxActiveSec;
  }
}

function recordErrorCode(error: unknown): string | null {
  if (error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  return error instanceof Error ? error.message : null;
}

function normalizeRecordError(error: unknown): unknown {
  if (error instanceof RecordToolError) return error;
  if (recordErrorCode(error) === "record_timeout") {
    return new RecordToolError("record_timeout", "Recording timed out before a clip could be saved.");
  }
  return error;
}

function isBusyCode(code: string | null): code is BusyCode {
  return code === "record_busy" || code === "record_busy_active" || code === "record_busy_full";
}

function buildBusyError(kind: BusyCode, tracker: TargetTracker, waitedMs: number, now: number): RecordToolError {
  const retryAfterSeconds = tracker.estimateRetrySeconds(kind, now);
  const waitedSec = Math.max(1, Math.round(waitedMs / 1000));
  if (kind === "record_busy_active") {
    return new RecordToolError(
      kind,
      `Another recording is currently active on this target (each recording runs up to ${DESKTOP_RECORD_MAX_MS / 1000}s). Waited ${waitedSec}s and no slot opened. Retry in about ${retryAfterSeconds}s.`,
      { reason: "another_recording_active", retryAfterSeconds, waitedMs },
    );
  }
  if (kind === "record_busy_full") {
    return new RecordToolError(
      kind,
      `The recorder is full with ${DESKTOP_RECORD_MAX_RETAINED} unretrieved recordings waiting for stop or cancel (retained up to ${DESKTOP_RECORD_RETAIN_MS / 1000}s each). Retry once an earlier caller retrieves its clip or in about ${retryAfterSeconds}s when the oldest clip expires.`,
      { reason: "unretrieved_recordings_full", retryAfterSeconds, waitedMs },
    );
  }
  return new RecordToolError(
    kind,
    `The recorder is still busy after waiting ${waitedSec}s (another recording may be active for up to ${DESKTOP_RECORD_MAX_MS / 1000}s, or up to ${DESKTOP_RECORD_MAX_RETAINED} unretrieved clips may be retained for up to ${DESKTOP_RECORD_RETAIN_MS / 1000}s). Retry in about ${retryAfterSeconds}s.`,
    { reason: "recorder_busy", retryAfterSeconds, waitedMs },
  );
}

function waitUntilWokenOrTimeout(waiter: Waiter, ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      waiter.wake = () => {};
      resolve();
    };
    waiter.wake = done;
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal.addEventListener("abort", done, { once: true });
  });
}

export function createRecordToolSpecs(deps: RecordToolDeps) {
  const activeWaitMs = Math.max(0, deps.activeWaitMs ?? DEFAULT_ACTIVE_WAIT_MS);
  const fullWaitMs = Math.max(0, deps.fullWaitMs ?? DEFAULT_FULL_WAIT_MS);
  const pollIntervalMs = Math.max(10, deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const trackers = new Map<RecordTarget, TargetTracker>();
  const trackerFor = (target: RecordTarget): TargetTracker => {
    let tracker = trackers.get(target);
    if (!tracker) {
      tracker = new TargetTracker();
      trackers.set(target, tracker);
    }
    return tracker;
  };
  // Neither the target nor the opaque Desktop id can be supplied to stop by another caller.
  const sessions = new WeakMap<AbortSignal, { target: RecordTarget; stop: (signal: AbortSignal) => Promise<DesktopRecordReply>; cancel: () => Promise<void> }>();
  async function begin(input: unknown, ctx: RecordToolCtx): Promise<Record<string, unknown>> {
    const args = start.parse(input);
    const send = resolveTarget(deps, ctx, args);
    const { session, lifetime, signal } = ctx;
    if (sessions.has(session)) throw new Error("record_already_started");
    const ended = AbortSignal.any([session, lifetime]);
    if (ended.aborted || signal.aborted) throw new Error("record_cancelled");
    const tracker = trackerFor(args.target);
    const waitAbort = new AbortController();
    const callSignal = AbortSignal.any([signal, ended, waitAbort.signal]);
    let currentId = randomUUID();
    let ready = false;
    let needsRemoteCancel = false;
    let cancelled = false;
    const clear = () => {
      ended.removeEventListener("abort", abort);
      if (sessions.get(session) === job) sessions.delete(session);
    };
    const abort = () => { void job.cancel().catch(() => {}); };
    const job = {
      target: args.target,
      async cancel() {
        const shouldRemoteCancel = needsRemoteCancel;
        const cancelId = currentId;
        cancelled = true;
        ready = false;
        needsRemoteCancel = false;
        waitAbort.abort();
        clear();
        if (shouldRemoteCancel) {
          try { await send({ action: "cancel", id: cancelId }); }
          finally { tracker.markReleased(cancelId); }
        } else {
          tracker.markReleased(cancelId);
        }
      },
      async stop(call: AbortSignal) {
        if (!ready) throw new Error("record_not_ready");
        ready = false;
        const stopId = currentId;
        try {
          const result = await send({ action: "stop", id: stopId }, call);
          if (call.aborted || ended.aborted || sessions.get(session) !== job) throw new Error("record_cancelled");
          needsRemoteCancel = false;
          clear();
          tracker.markReleased(stopId);
          return result;
        } catch (error) { abort(); throw normalizeRecordError(error); }
      },
    };
    sessions.set(session, job);
    ended.addEventListener("abort", abort, { once: true });
    const startedWaitAt = Date.now();
    const activeDeadline = startedWaitAt + activeWaitMs;
    let fullDeadline: number | null = null;
    let lastBusy: BusyCode | null = null;
    let waiter: Waiter | null = null;

    const tryStart = async (): Promise<boolean> => {
      if (cancelled || callSignal.aborted || sessions.get(session) !== job) throw new Error("record_cancelled");
      currentId = randomUUID();
      needsRemoteCancel = true;
      try {
        const result = await send({ action: "start", id: currentId, region: args.region }, callSignal);
        if (result.status !== "started" || cancelled || callSignal.aborted || sessions.get(session) !== job) {
          throw new Error("record_cancelled");
        }
        return true;
      } catch (error) {
        const code = recordErrorCode(error);
        if (isBusyCode(code)) {
          needsRemoteCancel = false;
          lastBusy = code;
          if (code === "record_busy_full") {
            if (fullDeadline === null) fullDeadline = Math.min(activeDeadline, Date.now() + fullWaitMs);
          } else {
            fullDeadline = null;
          }
          return false;
        }
        throw error;
      }
    };

    try {
      let startedOk = await tryStart();
      if (!startedOk) {
        waiter = { wake: () => {} };
        tracker.enqueue(waiter);
        while (!startedOk) {
          if (cancelled || callSignal.aborted || sessions.get(session) !== job) throw new Error("record_cancelled");
          const now = Date.now();
          const deadline = fullDeadline !== null ? Math.min(activeDeadline, fullDeadline) : activeDeadline;
          const remaining = deadline - now;
          if (remaining <= 0) {
            throw buildBusyError(lastBusy ?? "record_busy", tracker, now - startedWaitAt, now);
          }
          const waitMs = tracker.isHead(waiter) ? Math.min(pollIntervalMs, remaining) : remaining;
          await waitUntilWokenOrTimeout(waiter, waitMs, callSignal);
          if (cancelled || callSignal.aborted || sessions.get(session) !== job) throw new Error("record_cancelled");
          if (!tracker.isHead(waiter)) continue;
          startedOk = await tryStart();
        }
      }
      ready = true;
      tracker.markStarted(currentId, Date.now());
      const waitedMs = Date.now() - startedWaitAt;
      return {
        status: "started",
        maxDurationMs: DESKTOP_RECORD_MAX_MS,
        ...(lastBusy !== null ? { waitedMs } : {}),
        next: "Perform the interaction now, then call stop.",
      };
    } catch (error) { abort(); throw normalizeRecordError(error); }
    finally {
      if (waiter) tracker.dequeue(waiter);
    }
  }
  return [
    {
      id: "start", parameters: start, execute: begin,
      description: `Record one permitted Desktop target for up to ${DESKTOP_RECORD_MAX_MS / 1000} seconds without audio. Avoid sensitive content.`,
    },
    {
      id: "stop", parameters: z.object({}).strict(),
      description: "Save WebP and capture timing even after automatic stop. In objectives, seal evidencePath with result_seal where supported.",
      async execute(_input: unknown, ctx: RecordToolCtx): Promise<Record<string, unknown>> {
        const job = sessions.get(ctx.session);
        if (!job) throw new Error("record_not_started");
        const result = await job.stop(ctx.signal);
        if (ctx.session.aborted || ctx.lifetime.aborted || ctx.signal.aborted) throw new Error("record_cancelled");
        const notice = job.target === "chrome" && result.status === "stopped" && result.beforeTabChange === true
          ? { recording: "Only frames from before the tab change were saved. Returning to the original tab did not resume recording." }
          : {};
        if (result.status !== "stopped" || !result.previousSegments) {
          const truncation = result.status === "stopped" ? truncatedNotice(result.truncated, result.truncatedReason) : {};
          return {
            ...await save(deps, ctx, result, result.status === "stopped" ? { truncated: result.truncated, truncatedReason: result.truncatedReason } : undefined),
            ...truncation,
            ...notice,
          };
        }
        if (!isDesktopRecordReply(result)) throw new Error("record_invalid_result");
        const segments = [];
        for (const clip of [...result.previousSegments, result]) {
          segments.push(await save(deps, ctx, clip));
        }
        const truncation = truncatedNotice(result.truncated, result.truncatedReason, true);
        return {
          ...segments[0],
          ...truncation,
          ...notice,
          segments,
          reason: truncation.reason ?? "Capture dimensions changed. Files are in chronological order.",
        };
      },
    },
    {
      id: "cancel", parameters: z.object({}).strict(), description: "Discard this session's recording without saving it.",
      async execute(_input: unknown, ctx: RecordToolCtx): Promise<Record<string, unknown>> {
        await sessions.get(ctx.session)?.cancel();
        return { status: "cancelled" };
      },
    },
  ] as const;
}
