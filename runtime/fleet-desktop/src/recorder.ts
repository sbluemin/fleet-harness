import { setTimeout as delay } from "node:timers/promises";
import {
  DESKTOP_RECORD_CAPTURE_GAP_MS, DESKTOP_RECORD_FRAME_MS, DESKTOP_RECORD_MAX_BYTES,
  DESKTOP_RECORD_MAX_CAPTURE_GAPS, DESKTOP_RECORD_MAX_EDGE, DESKTOP_RECORD_MAX_MS, DESKTOP_RECORD_MAX_RETAINED,
  DESKTOP_RECORD_MAX_SEGMENTS, DESKTOP_RECORD_RETAIN_MS,
  type DesktopRecordCommand, type DesktopRecordReply, type DesktopRecordTruncatedReason,
} from "@fleet-console/protocol/desktop";
import { createWebpEncoder } from "./record-webp.js";

const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const RETAIN_MS = DESKTOP_RECORD_RETAIN_MS;
type Clip = Extract<DesktopRecordReply, { status: "stopped" }>;
type Job = {
  readonly cancel: AbortController;
  readonly stop: AbortController;
  result: Promise<Clip | Error>;
  retrieving?: boolean;
  finishOnNextFrame?: boolean;
  expiry?: NodeJS.Timeout;
};

export interface DesktopRecorder {
  busyError?(id: string): "record_busy" | "record_busy_active" | "record_busy_full" | null;
  run(command: DesktopRecordCommand, capture?: () => Promise<Buffer>, onCaptureEnd?: () => void): Promise<DesktopRecordReply>;
  dispose(): void;
}

// A channel owns its capture callbacks and results. No process-wide lookup by agent-supplied id.
export function createRecorder({
  splitOnResize = false, maxBytes = DESKTOP_RECORD_MAX_BYTES, onDiscard,
}: { splitOnResize?: boolean; maxBytes?: number; onDiscard?: (id: string) => void } = {}): DesktopRecorder & {
  finishCapture(id: string, afterNextFrame?: boolean): Promise<void>;
} {
  const jobs = new Map<string, Job>();
  let active: Job | undefined;
  let disposed = false;

  function discard(id: string, job: Job) {
    if (jobs.get(id) !== job) return;
    jobs.delete(id);
    onDiscard?.(id);
    clearTimeout(job.expiry);
    job.cancel.abort();
    job.stop.abort();
  }

  function busyError(id: string): "record_busy" | "record_busy_active" | "record_busy_full" | null {
    if (jobs.has(id)) return "record_busy";
    if (active) return "record_busy_active";
    if (jobs.size >= DESKTOP_RECORD_MAX_RETAINED) return "record_busy_full";
    return null;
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
      if (!current || current.retrieving) throw new Error("record_not_found");
      current.retrieving = true;
      current.stop.abort();
      const result = await current.result;
      if (jobs.get(id) !== current) throw new Error("record_cancelled");
      discard(id, current);
      if (result instanceof Error) throw result;
      return result;
    }
    const busy = busyError(id);
    if (busy) throw new Error(busy);
    if (!capture || command.action !== "start") throw new Error("record_no_target");

    // Resolve start only after a real frame. Capture on its own clock: encoding a Retina
    // image can take longer than the entire transition we want to see.
    const cancel = new AbortController();
    const stop = new AbortController();
    const { signal } = cancel;
    const watchdogMs = DESKTOP_RECORD_MAX_MS + 5_000;
    let ready!: () => void;
    let armWatchdog!: () => void;
    let salvage: (() => Clip | null) | undefined;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const previousSegments: Clip[] = [];
    const record = async (): Promise<Clip> => {
      let remaining = maxBytes;
      const openEncoder = () => createWebpEncoder({
        signal, region: command.region, maxEdge: DESKTOP_RECORD_MAX_EDGE, maxBytes: remaining,
      });
      let encoder = await openEncoder();
      let encoding = Promise.resolve();
      try {
        signal.throwIfAborted();
        let previous = await capture();
        await encoder.addFrame(previous, 0);
        const start = performance.now();
        let failure: unknown;
        let queued = 0, pendingBytes = 0;
        let lastCaptureAt = 0, lastEncodedAt = 0, maxCaptureGapMs = 0;
        const rawGaps: { startMs: number; durationMs: number }[] = [];
        const noteGap = (startMs: number, endMs: number) => {
          const gap = Math.max(0, endMs - startMs);
          if (gap > maxCaptureGapMs) maxCaptureGapMs = gap;
          if (splitOnResize || (gap >= DESKTOP_RECORD_CAPTURE_GAP_MS && rawGaps.length < DESKTOP_RECORD_MAX_CAPTURE_GAPS)) {
            rawGaps.push({ startMs, durationMs: gap });
          }
        };
        // Chrome can change device metrics mid-capture. Keep one clock and one
        // watchdog across segments, and rotate only inside the serial encoder queue.
        let segmentStart = 0;
        let truncated = false;
        let truncatedReason: DesktopRecordTruncatedReason | undefined;
        let hasFrame = true;
        const finishSegment = (end: number, allowPending = false): Clip => {
          const { bytes, leadTrimMs = 0, ...metadata } = encoder.finish(
            Math.max(1, end - segmentStart),
            allowPending ? { allowPending: true } : undefined,
          );
          const gaps = rawGaps.filter((gap) => gap.startMs >= segmentStart && gap.startMs < end);
          const captureGaps = gaps.filter((gap) => gap.durationMs >= DESKTOP_RECORD_CAPTURE_GAP_MS).map((gap) => ({
            atMs: Math.max(0, Math.min(metadata.durationMs, gap.startMs - segmentStart - leadTrimMs)),
            durationMs: gap.durationMs,
          }));
          return {
            status: "stopped",
            ...metadata,
            maxCaptureGapMs: splitOnResize ? Math.max(0, ...gaps.map((gap) => gap.durationMs)) : maxCaptureGapMs,
            ...(captureGaps.length > 0 ? { captureGaps } : {}),
            webpBase64: bytes.toString("base64"),
          };
        };
        salvage = () => {
          if (!hasFrame) return null;
          const duration = Math.min(Math.round(performance.now() - start), DESKTOP_RECORD_MAX_MS);
          const lastKnownAt = queued > 0 ? lastEncodedAt : lastCaptureAt;
          const endAt = Math.min(
            DESKTOP_RECORD_MAX_MS,
            Math.max(segmentStart + 1, Math.min(duration, lastKnownAt + DESKTOP_RECORD_FRAME_MS)),
          );
          const clip = finishSegment(endAt, true);
          encoder.dispose();
          hasFrame = false;
          // Omit truncatedReason on the wire so older Consoles' strict validator still accepts the clip.
          return {
            ...clip,
            ...(previousSegments.length ? { previousSegments: [...previousSegments] } : {}),
            truncated: true as const,
          };
        };
        // Reset the watchdog once startup finishes so slow encoder init does not eat recording time.
        armWatchdog();
        ready();
        const append = (image: Buffer, at: number) => {
          queued++;
          pendingBytes += image.length;
          encoding = encoding.then(async () => {
            if (failure || signal.aborted || (truncated && truncatedReason !== "capture_timeout")) return;
            try {
              await encoder.addFrame(image, at - segmentStart);
              lastEncodedAt = at;
            } catch (error) {
              if (!splitOnResize || !(error instanceof Error) || error.message !== "record_target_resized") throw error;
              if (previousSegments.length + 1 >= DESKTOP_RECORD_MAX_SEGMENTS) {
                truncated = true;
                truncatedReason = "limit";
                return;
              }
              const segment = finishSegment(at);
              // Charge base64 padding as well. All files share one transport budget.
              remaining -= segment.webpBase64.length / 4 * 3;
              previousSegments.push(segment);
              hasFrame = false;
              if (remaining <= 0) {
                truncated = true;
                truncatedReason = "limit";
                return;
              }
              encoder.dispose();
              segmentStart = at;
              encoder = await openEncoder();
              await encoder.addFrame(image, 0);
              lastEncodedAt = at;
              hasFrame = true;
            }
          }).catch((error: unknown) => {
            // addFrame checks its budget before writing a patch. The prefix is still valid.
            if (splitOnResize && error instanceof Error && error.message === "record_too_large") {
              truncated = true;
              truncatedReason = "limit";
            } else failure = error;
          }).finally(() => {
            queued--;
            pendingBytes -= image.length;
          });
        };
        while (!stop.signal.aborted && !failure && !truncated) {
          const at = Math.round(performance.now() - start);
          if (at >= DESKTOP_RECORD_MAX_MS) break;
          // Bound both frame count and memory. Drop ticks under sustained load, not
          // timestamps: the resulting animation still plays at the original speed.
          if (queued < 8 && pendingBytes < MAX_PENDING_BYTES) {
            // A frame already in flight can predate the last action of a Chrome batch.
            const lastFrame = job.finishOnNextFrame;
            let image: Buffer;
            try {
              image = await capture();
            } catch (error) {
              if (error instanceof Error && error.message === "record_capture_timeout") {
                truncated = true;
                truncatedReason = "capture_timeout";
                break;
              }
              if (!splitOnResize || !(error instanceof Error) || error.message !== "record_too_large") throw error;
              truncated = true;
              truncatedReason = "limit";
              break;
            }
            signal.throwIfAborted();
            // Track completed-capture spacing separately from still-frame deduplication.
            const capturedAt = Math.min(Math.round(performance.now() - start), DESKTOP_RECORD_MAX_MS);
            noteGap(lastCaptureAt, capturedAt);
            lastCaptureAt = capturedAt;
            if (!image.equals(previous)) {
              append(image, Math.max(1, at));
              previous = image;
            }
            if (lastFrame) break;
          }
          const wait = Math.min(at + DESKTOP_RECORD_FRAME_MS, DESKTOP_RECORD_MAX_MS) - (performance.now() - start);
          if (wait > 0) await delay(wait, undefined, { signal: stop.signal }).catch(() => {});
        }
        const duration = Math.min(Math.round(performance.now() - start), DESKTOP_RECORD_MAX_MS);
        const endAt = truncatedReason === "capture_timeout"
          ? Math.max(1, Math.min(duration, lastCaptureAt + DESKTOP_RECORD_FRAME_MS))
          : duration;
        if (truncatedReason !== "capture_timeout") noteGap(lastCaptureAt, duration);
        await encoding;
        if (failure) throw failure;
        signal.throwIfAborted();
        const clip = hasFrame ? finishSegment(endAt) : previousSegments.pop()!;
        hasFrame = false;
        return previousSegments.length || truncated
          ? {
              ...clip,
              ...(previousSegments.length ? { previousSegments } : {}),
              ...(truncated ? { truncated: true as const, ...(truncatedReason ? { truncatedReason } : {}) } : {}),
            }
          : clip;
      } finally {
        salvage = undefined;
        // A capture can fail while a replacement encoder is still opening.
        if (splitOnResize) await encoding;
        encoder.dispose();
      }
    };

    let watchdog: NodeJS.Timeout | undefined;
    let settled = false;
    const interrupted = new Promise<Clip>((resolve, reject) => {
      const onTimeout = () => {
        if (settled) return;
        settled = true;
        // Salvage committed frames before aborting so delayed encodes or captures still return a clip.
        // Explicit cancellation removes the job, so stop cannot retrieve these.
        let clip: Clip | null = null;
        try {
          clip = salvage?.() ?? null;
        } catch {
          clip = null;
        }
        if (!clip) {
          const last = previousSegments.at(-1);
          if (last) {
            const earlier = previousSegments.slice(0, -1);
            clip = {
              ...last,
              ...(earlier.length ? { previousSegments: earlier } : {}),
              truncated: true,
            };
          }
        }
        stop.abort();
        if (clip) resolve(clip);
        else reject(new Error("record_timeout"));
        cancel.abort();
      };
      armWatchdog = () => {
        if (settled || signal.aborted) return;
        clearTimeout(watchdog);
        watchdog = setTimeout(onTimeout, watchdogMs);
      };
      armWatchdog();
      signal.addEventListener("abort", () => {
        if (settled) return;
        settled = true;
        reject(new Error("record_cancelled"));
      }, { once: true });
    });
    const job: Job = { cancel, stop, result: Promise.race([record(), interrupted]).finally(() => {
      settled = true;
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
    busyError,
    run,
    // End sampling without consuming the result. Normal retention, cancellation
    // and the single authorized stop still govern retrieval.
    async finishCapture(id, afterNextFrame = false) {
      const job = jobs.get(id);
      if (!job) throw new Error("record_not_found");
      if (afterNextFrame) job.finishOnNextFrame = true;
      else job.stop.abort();
      const result = await job.result;
      if (result instanceof Error) throw result;
      if (jobs.get(id) !== job) throw new Error("record_cancelled");
    },
    dispose() {
      disposed = true;
      for (const [id, job] of jobs) discard(id, job);
    },
  };
}
