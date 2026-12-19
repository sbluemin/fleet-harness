/**
 * Shared Console-to-Phone objective handoff contract (v1).
 *
 * Pure, runtime-agnostic definitions (Node, browser, Desktop, Mobile) — no Web APIs,
 * no Node built-ins, no DOM globals, and no external imports.
 *
 * Wire transport reuses the existing unified console events WebSocket
 * (`POST /api/v1/events/ticket` -> `GET /api/v1/events/ws`):
 * - Mobile clients advertise support with the optional header `X-Fleet-Objective-Handoff: 1`
 *   on `POST /api/v1/events/ticket` (keeping `X-Fleet-Presence` and `presence:devices`
 *   strict 4-field rows untouched for backward compatibility).
 * - Servers verify that the target phone is connected to THIS Console with an active,
 *   live `full`-access session and negotiated handoff v1 before dispatching a single-target
 *   `objectives:phone-handoff` frame.
 * - Mobile clients never auto-switch screens on receipt; they display Commodore name and
 *   Objective title and verify live ownership via `POST /api/v1/objectives/objective/get` on tap.
 */

export const OBJECTIVE_PHONE_HANDOFF_VERSION = 1 as const;

export const OBJECTIVE_PHONE_HANDOFF_HEADER = "X-Fleet-Objective-Handoff";
export const OBJECTIVE_PHONE_HANDOFF_HEADER_LOWER = "x-fleet-objective-handoff";
export const OBJECTIVE_PHONE_HANDOFF_HEADER_VALUE = "1";

export const OBJECTIVE_PHONE_HANDOFF_EVENT = "objectives:phone-handoff";

export const OBJECTIVE_PHONE_HANDOFF_TARGETS_PATH = "/api/v1/objectives/phone-handoff/targets";
export const OBJECTIVE_PHONE_HANDOFF_SEND_PATH = "/api/v1/objectives/phone-handoff/send";

export const OBJECTIVE_PHONE_HANDOFF_ID_MAX_LENGTH = 128;
export const OBJECTIVE_PHONE_HANDOFF_COMMODORE_NAME_MAX_LENGTH = 80;
export const OBJECTIVE_PHONE_HANDOFF_TITLE_MAX_LENGTH = 200;

export type PhoneHandoffDeviceKind = "ios" | "android";

export interface ObjectivePhoneHandoffTarget {
  readonly deviceId: string;
  readonly name: string;
  readonly kind: PhoneHandoffDeviceKind;
}

export interface ObjectivePhoneHandoffTargetsResponse {
  readonly targets: readonly ObjectivePhoneHandoffTarget[];
}

export interface ObjectivePhoneHandoffSendRequest {
  readonly objectiveId: string;
  readonly commodoreId: string;
  readonly deviceId: string;
}

export interface ObjectivePhoneHandoffSendSuccess {
  readonly ok: true;
  readonly handoffId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly kind: PhoneHandoffDeviceKind;
  readonly sentAt: number;
}

export type ObjectivePhoneHandoffErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "forbidden"
  | "unknown_objective"
  | "target_not_found"
  | "target_offline"
  | "target_unauthorized"
  | "target_unsupported"
  | "delivery_failed";

/** S->Phone `objectives:phone-handoff` payload (strict 7 fields). */
export interface ObjectivePhoneHandoffPayload {
  readonly v: typeof OBJECTIVE_PHONE_HANDOFF_VERSION;
  readonly handoffId: string;
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly commodoreName: string;
  readonly objectiveTitle: string;
  readonly sentAt: number;
}

export type ObjectivePhoneHandoffHeaderResult =
  | { readonly status: "absent" }
  | { readonly status: "supported"; readonly version: typeof OBJECTIVE_PHONE_HANDOFF_VERSION }
  | { readonly status: "unsupported-version"; readonly version: number }
  | { readonly status: "invalid" };

export type ObjectivePhoneHandoffParseResult =
  | { readonly status: "apply"; readonly data: ObjectivePhoneHandoffPayload }
  | { readonly status: "ignore"; readonly reason: "unsupported-version" | "unknown-event" }
  | { readonly status: "reject"; readonly reason: string };

const SAFE_OPAQUE_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const HEADER_VERSION_PATTERN = /^([1-9][0-9]*)$/u;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/gu;
const MULTI_SPACE = /\s+/gu;

const FRAME_KEYS = new Set(["event", "data"]);
const PAYLOAD_KEYS = new Set([
  "v",
  "handoffId",
  "commodoreId",
  "objectiveId",
  "commodoreName",
  "objectiveTitle",
  "sentAt",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(record);
  if (keys.length !== allowed.size) return false;
  for (const key of keys) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isValidOpaqueId(value: unknown): value is string {
  return typeof value === "string" && value.length <= OBJECTIVE_PHONE_HANDOFF_ID_MAX_LENGTH && SAFE_OPAQUE_ID.test(value);
}

function isValidDisplayText(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return false;
  if (value.trim().length === 0) return false;
  CONTROL_CHARS.lastIndex = 0;
  return !CONTROL_CHARS.test(value);
}

export function isPhoneHandoffDeviceKind(value: unknown): value is PhoneHandoffDeviceKind {
  return value === "ios" || value === "android";
}

export function parseObjectivePhoneHandoffHeader(
  raw: string | readonly string[] | null | undefined,
): ObjectivePhoneHandoffHeaderResult {
  if (raw === null || raw === undefined) return { status: "absent" };
  if (Array.isArray(raw)) {
    if (raw.length === 0) return { status: "absent" };
    if (raw.length !== 1) return { status: "invalid" };
    raw = raw[0];
  }
  if (typeof raw !== "string") return { status: "invalid" };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { status: "absent" };
  const match = HEADER_VERSION_PATTERN.exec(trimmed);
  if (!match?.[1]) return { status: "invalid" };
  const version = Number(match[1]);
  if (!Number.isSafeInteger(version) || version < 1) return { status: "invalid" };
  if (version !== OBJECTIVE_PHONE_HANDOFF_VERSION) {
    return { status: "unsupported-version", version };
  }
  return { status: "supported", version: OBJECTIVE_PHONE_HANDOFF_VERSION };
}

export function sanitizePhoneHandoffText(
  raw: string | null | undefined,
  fallback: string,
  maxLength: number,
): string {
  if (typeof raw === "string") {
    const cleaned = raw.replace(CONTROL_CHARS, "").replace(MULTI_SPACE, " ").trim();
    if (cleaned.length > 0) {
      return cleaned.slice(0, maxLength).trim();
    }
  }
  const safeFallback = fallback.replace(CONTROL_CHARS, "").replace(MULTI_SPACE, " ").trim();
  return (safeFallback || "Objective").slice(0, maxLength).trim();
}

export function parseObjectivePhoneHandoffPayload(raw: unknown): ObjectivePhoneHandoffParseResult {
  if (!isRecord(raw)) return { status: "reject", reason: "invalid_version" };
  if (!isPositiveSafeInt(raw.v)) return { status: "reject", reason: "invalid_version" };
  if (raw.v !== OBJECTIVE_PHONE_HANDOFF_VERSION) {
    return { status: "ignore", reason: "unsupported-version" };
  }
  if (!hasExactKeys(raw, PAYLOAD_KEYS)) return { status: "reject", reason: "unexpected_keys" };
  if (!isValidOpaqueId(raw.handoffId)) return { status: "reject", reason: "invalid_handoff_id" };
  if (!isValidOpaqueId(raw.commodoreId)) return { status: "reject", reason: "invalid_commodore_id" };
  if (!isValidOpaqueId(raw.objectiveId)) return { status: "reject", reason: "invalid_objective_id" };
  if (!isValidDisplayText(raw.commodoreName, OBJECTIVE_PHONE_HANDOFF_COMMODORE_NAME_MAX_LENGTH)) {
    return { status: "reject", reason: "invalid_commodore_name" };
  }
  if (!isValidDisplayText(raw.objectiveTitle, OBJECTIVE_PHONE_HANDOFF_TITLE_MAX_LENGTH)) {
    return { status: "reject", reason: "invalid_objective_title" };
  }
  if (!isPositiveSafeInt(raw.sentAt)) return { status: "reject", reason: "invalid_sent_at" };
  return {
    status: "apply",
    data: {
      v: OBJECTIVE_PHONE_HANDOFF_VERSION,
      handoffId: raw.handoffId,
      commodoreId: raw.commodoreId,
      objectiveId: raw.objectiveId,
      commodoreName: raw.commodoreName,
      objectiveTitle: raw.objectiveTitle,
      sentAt: raw.sentAt,
    },
  };
}

export function parseObjectivePhoneHandoffFrame(frame: unknown): ObjectivePhoneHandoffParseResult {
  if (!isRecord(frame)) return { status: "reject", reason: "frame_not_an_object" };
  if (frame.event !== OBJECTIVE_PHONE_HANDOFF_EVENT) {
    return { status: "ignore", reason: "unknown-event" };
  }
  if (!hasExactKeys(frame, FRAME_KEYS)) return { status: "reject", reason: "unexpected_keys" };
  return parseObjectivePhoneHandoffPayload(frame.data);
}
