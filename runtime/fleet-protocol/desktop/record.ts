import { RESULT_LIMITS } from "../features/objectives/shared/results.js";

// Target identities belong to the Browser and Computer Use channels, never to the codec.
export const DESKTOP_RECORD_MAX_SEGMENTS = 16;
export const DESKTOP_RECORD_MAX_MS = 10_000;
export const DESKTOP_RECORD_RETAIN_MS = 120_000;
export const DESKTOP_RECORD_MAX_RETAINED = 3;
export const DESKTOP_RECORD_MAX_EDGE = 1280;
export const DESKTOP_RECORD_MAX_BYTES = RESULT_LIMITS.imageBytes;
export const DESKTOP_RECORD_FRAME_MS = 60;
/** Minimum interval between completed captures that counts as a sampling gap rather than normal jitter. */
export const DESKTOP_RECORD_CAPTURE_GAP_MS = 250;
export const DESKTOP_RECORD_MAX_CAPTURE_GAPS = Math.ceil(DESKTOP_RECORD_MAX_MS / DESKTOP_RECORD_CAPTURE_GAP_MS);
export interface DesktopRecordRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface DesktopRecordCaptureGap {
  readonly atMs: number;
  readonly durationMs: number;
}
export type DesktopRecordTruncatedReason = "capture_timeout" | "limit";
export type DesktopRecordCommand =
  | { readonly action: "start"; readonly id: string; readonly region?: DesktopRecordRegion }
  | { readonly action: "stop" | "cancel"; readonly id: string };
export type DesktopRecordReply =
  | { readonly status: "started" | "cancelled" }
  | (DesktopRecordClip & {
      readonly previousSegments?: readonly DesktopRecordClip[];
      readonly truncated?: true;
      readonly truncatedReason?: DesktopRecordTruncatedReason;
      readonly beforeTabChange?: true;
    });

export interface DesktopRecordClip {
  readonly status: "stopped";
  readonly webpBase64: string;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly durationMs: number;
  readonly maxCaptureGapMs?: number;
  readonly captureGaps?: readonly DesktopRecordCaptureGap[];
}

function integer(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isCaptureGap(input: unknown): input is DesktopRecordCaptureGap {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const gap = input as Partial<DesktopRecordCaptureGap>;
  return integer(gap.atMs, 0, DESKTOP_RECORD_MAX_MS)
    && integer(gap.durationMs, DESKTOP_RECORD_CAPTURE_GAP_MS, DESKTOP_RECORD_MAX_MS);
}

export function isDesktopRecordCommand(input: unknown): input is DesktopRecordCommand {
  if (!input || typeof input !== "object") return false;
  const { id, action, region } = input as { id?: unknown; action?: unknown; region?: DesktopRecordRegion };
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(id)) return false;
  if (action !== "start") return (action === "stop" || action === "cancel") && region === undefined;
  return region === undefined || (!!region && integer(region.x, 0, 65535) && integer(region.y, 0, 65535)
    && integer(region.width, 1, 65535) && integer(region.height, 1, 65535));
}

export function isDesktopRecordReply(input: unknown): input is DesktopRecordReply {
  if (!input || typeof input !== "object") return false;
  const reply = input as Partial<DesktopRecordReply>;
  if (reply.status !== "stopped") return reply.status === "started" || reply.status === "cancelled";
  return (reply.beforeTabChange === undefined || reply.beforeTabChange === true)
    && (reply.truncated === undefined || reply.truncated === true)
    && (reply.truncatedReason === undefined
      || (reply.truncated === true && (reply.truncatedReason === "capture_timeout" || reply.truncatedReason === "limit")))
    && validClip(reply) && (reply.previousSegments === undefined ||
    (Array.isArray(reply.previousSegments) && reply.previousSegments.length < DESKTOP_RECORD_MAX_SEGMENTS &&
      reply.previousSegments.every((clip) => clip?.status === "stopped" && clip.previousSegments === undefined && validClip(clip))));
}

function validClip(reply: Partial<DesktopRecordClip>): boolean {
  return integer(reply.width, 1, DESKTOP_RECORD_MAX_EDGE) && integer(reply.height, 1, DESKTOP_RECORD_MAX_EDGE)
    && integer(reply.frames, 1, DESKTOP_RECORD_MAX_MS) && integer(reply.durationMs, 1, DESKTOP_RECORD_MAX_MS)
    && (reply.maxCaptureGapMs === undefined || integer(reply.maxCaptureGapMs, 0, DESKTOP_RECORD_MAX_MS))
    && (reply.captureGaps === undefined || (Array.isArray(reply.captureGaps)
      && reply.captureGaps.length <= DESKTOP_RECORD_MAX_CAPTURE_GAPS
      && reply.captureGaps.every(isCaptureGap)))
    && typeof reply.webpBase64 === "string" && reply.webpBase64.length >= 16
    && reply.webpBase64.length <= Math.ceil(DESKTOP_RECORD_MAX_BYTES / 3) * 4;
}
