import { setTimeout as delay } from "node:timers/promises";
import {
  DESKTOP_RECORD_CAPTURE_GAP_MS, DESKTOP_RECORD_FRAME_MS, DESKTOP_RECORD_MAX_BYTES,
  DESKTOP_RECORD_MAX_CAPTURE_GAPS, DESKTOP_RECORD_MAX_EDGE, DESKTOP_RECORD_MAX_MS,
  type DesktopRecordCommand, type DesktopRecordReply,
} from "@fleet-console/protocol/desktop";
import { createWebpEncoder } from "./record-webp.js";

const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const RETAIN_MS = 120_000;
type Clip = Extract<DesktopRecordReply, { status: "stopped" }>;
type Job = {
  readonly cancel: AbortController;
  readonly stop: AbortController;
  result: Promise<Clip | Error>;
  expiry?: NodeJS.Timeout;
};

export type DesktopRecorder = ReturnType<typeof createRecorder>;

// A channel owns its capture callbacks and results. No process-wide lookup by agent-supplied id.
export function createRecorder() {
  const jobs = new Map<string, Job>();
  let active: Job | undefined;
  let disposed = false;

  function discard(id: string, job: Job) {
    if (jobs.get(id) !== job) return;
    jobs.delete(id);
    clearTimeout(job.expiry);
    job.cancel.abort();
    job.stop.abort();
  }

  async function run(command: DesktopRecordCommand, capture?: () => Promise<Buffer>, onCaptureEnd?: () => void): Promise<DesktopRecordReply> {
    const { id } = command;
    const current = jobs.get(id);
    if (command.action === "cancel") {
      if (current) discard(id, current);
      return { status: "cancelled" };
    }
    if (disposed) throw new Error("record_disconnected");
    if (command.action === "stop") {
      if (!current || current.stop.signal.aborted) throw new Error("record_not_found");
      current.stop.abort();
      const result = await current.result;
      if (current.cancel.signal.aborted) throw new Error("record_cancelled");
      discard(id, current);
      if (result instanceof Error) throw result;
      return result;
    }
    if (active || current || jobs.size >= 3) throw new Error("record_busy");
    if (!capture || command.action !== "start") throw new Error("record_no_target");

    // Resolve start only after a real frame. Capture on its own clock: encoding a Retina
    // image can take longer than the entire transition we want to see.
    const cancel = new AbortController();
    const stop = new AbortController();
    const { signal } = cancel;
    let ready!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const record = async (): Promise<Clip> => {
      const encoder = await createWebpEncoder({
        signal, region: command.region, maxEdge: DESKTOP_RECORD_MAX_EDGE, maxBytes: DESKTOP_RECORD_MAX_BYTES,
      });
      try {
        signal.throwIfAborted();
        let previous = await capture();
        await encoder.addFrame(previous, 0);
        const start = performance.now();
        ready();
        let encoding = Promise.resolve();
        let failure: unknown;
        let queued = 0, pendingBytes = 0;
        let lastCaptureAt = 0, maxCaptureGapMs = 0;
        const rawGaps: { startMs: number; durationMs: number }[] = [];
        const noteGap = (startMs: number, endMs: number) => {
          const gap = Math.max(0, endMs - startMs);
          if (gap > maxCaptureGapMs) maxCaptureGapMs = gap;
          if (gap >= DESKTOP_RECORD_CAPTURE_GAP_MS && rawGaps.length < DESKTOP_RECORD_MAX_CAPTURE_GAPS) {
            rawGaps.push({ startMs, durationMs: gap });
          }
        };
        const append = (image: Buffer, at: number) => {
          queued++;
          pendingBytes += image.length;
          encoding = encoding.then(async () => {
            if (!failure && !signal.aborted) await encoder.addFrame(image, at);
          }).catch((error: unknown) => { failure = error; }).finally(() => {
            queued--;
            pendingBytes -= image.length;
          });
        };
        while (!stop.signal.aborted && !failure) {
          const at = Math.round(performance.now() - start);
          if (at >= DESKTOP_RECORD_MAX_MS) break;
          // Bound both frame count and memory. Drop ticks under sustained load, not
          // timestamps: the resulting animation still plays at the original speed.
          if (queued < 8 && pendingBytes < MAX_PENDING_BYTES) {
            const image = await capture();
            signal.throwIfAborted();
            // Track completed-capture spacing separately from still-frame deduplication.
            const capturedAt = Math.min(Math.round(performance.now() - start), DESKTOP_RECORD_MAX_MS);
            noteGap(lastCaptureAt, capturedAt);
            lastCaptureAt = capturedAt;
            if (!image.equals(previous)) {
              append(image, Math.max(1, at));
              previous = image;
            }
          }
          const wait = Math.min(at + DESKTOP_RECORD_FRAME_MS, DESKTOP_RECORD_MAX_MS) - (performance.now() - start);
          if (wait > 0) await delay(wait, undefined, { signal: stop.signal }).catch(() => {});
        }
        const duration = Math.min(Math.round(performance.now() - start), DESKTOP_RECORD_MAX_MS);
        noteGap(lastCaptureAt, duration);
        await encoding;
        if (failure) throw failure;
        signal.throwIfAborted();
        const { bytes, leadTrimMs = 0, ...metadata } = encoder.finish(Math.max(1, duration));
        const captureGaps = rawGaps.map((gap) => ({
          atMs: Math.max(0, Math.min(metadata.durationMs, gap.startMs - leadTrimMs)),
          durationMs: gap.durationMs,
        }));
        return {
          status: "stopped",
          ...metadata,
          maxCaptureGapMs,
          ...(captureGaps.length > 0 ? { captureGaps } : {}),
          webpBase64: bytes.toString("base64"),
        };
      } finally {
        encoder.dispose();
      }
    };

    const watchdog = setTimeout(() => cancel.abort(), DESKTOP_RECORD_MAX_MS + 5_000);
    const interrupted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("record_cancelled")), { once: true });
    });
    const job: Job = { cancel, stop, result: Promise.race([record(), interrupted]).finally(() => {
      clearTimeout(watchdog);
      if (active === job) active = undefined;
      if (jobs.get(id) === job) job.expiry = setTimeout(() => discard(id, job), RETAIN_MS);
      onCaptureEnd?.();
    }).catch((error: unknown) => error instanceof Error && /^record_[a-z_]+$/u.test(error.message) ? error : new Error("record_capture_failed")) };
    active = job;
    jobs.set(id, job);
    const failure = await Promise.race([started, job.result]);
    if (failure instanceof Error || signal.aborted) {
      discard(id, job);
      throw failure instanceof Error ? failure : new Error("record_cancelled");
    }
    return { status: "started" };
  }

  return {
    run,
    dispose() {
      disposed = true;
      for (const [id, job] of jobs) discard(id, job);
    },
  };
}
