import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  DESKTOP_RECORD_CAPTURE_GAP_MS, DESKTOP_RECORD_FRAME_MS, DESKTOP_RECORD_MAX_BYTES, DESKTOP_RECORD_MAX_MS,
  isDesktopRecordReply, type DesktopRecordCaptureGap, type DesktopRecordCommand, type DesktopRecordReply,
} from "@fleet-console/protocol/desktop";
import type { ChromeRecording } from "../../browser/host/mcp.js";
import type { BrowserCaller, BrowserService } from "../../browser/host/service.js";
import type { ComputerUseService } from "../../computer-use/host/computer-use.js";

export interface RecordToolDeps {
  readonly browser: Pick<BrowserService, "record">;
  readonly computerUse: Pick<ComputerUseService, "record">;
  readonly evidenceDirectory: (sessionId: string) => string | null;
  readonly dataDir: string;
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
): string | undefined {
  const parts: string[] = [];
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

async function save(deps: RecordToolDeps, ctx: RecordToolCtx, result: DesktopRecordReply): Promise<Record<string, unknown>> {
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
    const warning = formatRecordWarning(frames, maxCaptureGapMs, captureGaps);
    return {
      path: file, bytes: data.length, width, height, frames, durationMs,
      ...(maxCaptureGapMs !== undefined ? { maxCaptureGapMs } : {}),
      ...(captureGaps && captureGaps.length > 0 ? { captureGaps } : {}),
      ...(warning ? { warning } : {}),
      ...(ctx.objectiveId === null ? { temporary: "Available until this session ends." } : { evidencePath: name, sealed: false }),
    };
  } catch { throw new Error("record_save_failed"); }
}

export function createRecordToolSpecs(deps: RecordToolDeps) {
  // Neither the target nor the opaque Desktop id can be supplied to stop by another caller.
  const sessions = new WeakMap<AbortSignal, { stop: (signal: AbortSignal) => Promise<DesktopRecordReply>; cancel: () => Promise<void> }>();
  async function begin(input: unknown, ctx: RecordToolCtx): Promise<Record<string, unknown>> {
    const args = start.parse(input);
    const send = resolveTarget(deps, ctx, args);
    const { session, lifetime, signal } = ctx;
    if (sessions.has(session)) throw new Error("record_already_started");
    const id = randomUUID();
    const ended = AbortSignal.any([session, lifetime]);
    const clear = () => {
      ended.removeEventListener("abort", abort);
      if (sessions.get(session) === job) sessions.delete(session);
    };
    const abort = () => { void job.cancel().catch(() => {}); };
    let ready = false;
    const job = {
      async cancel() {
        clear();
        await send({ action: "cancel", id });
      },
      async stop(call: AbortSignal) {
        if (!ready) throw new Error("record_not_ready");
        ready = false;
        try {
          const result = await send({ action: "stop", id }, call);
          if (call.aborted || ended.aborted || sessions.get(session) !== job) throw new Error("record_cancelled");
          clear();
          return result;
        } catch (error) { abort(); throw error; }
      },
    };
    if (ended.aborted || signal.aborted) throw new Error("record_cancelled");
    sessions.set(session, job);
    ended.addEventListener("abort", abort, { once: true });
    try {
      const result = await send({ action: "start", id, region: args.region }, signal);
      if (result.status !== "started" || ended.aborted || signal.aborted || sessions.get(session) !== job) throw new Error("record_cancelled");
      ready = true;
      return { status: "started", maxDurationMs: DESKTOP_RECORD_MAX_MS, next: "Perform the interaction now, then call stop." };
    } catch (error) { abort(); throw error; }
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
        if (result.status !== "stopped" || !result.previousSegments) return save(deps, ctx, result);
        if (!isDesktopRecordReply(result)) throw new Error("record_invalid_result");
        const segments = [];
        for (const clip of [...result.previousSegments, result]) {
          segments.push(await save(deps, ctx, clip));
        }
        return { ...segments[0], segments, reason: result.truncated
          ? "Recording limit reached. Only earlier segments were saved."
          : "Capture dimensions changed. Files are in chronological order." };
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
