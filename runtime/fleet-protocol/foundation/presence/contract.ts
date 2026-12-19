/**
 * Shared real-time remote collaboration presence contract (v1).
 *
 * Pure, runtime-agnostic definitions (Node, browser, Desktop, Mobile) — no Web APIs,
 * no Node built-ins, no DOM globals, and no external imports.
 *
 * Wire transport reuses the existing console event socket (`EVENTS_TICKET_PATH` -> `EVENTS_WS_PATH`).
 * Ticket POST bodies stay empty or `{}`. Clients advertise capability with the optional
 * `X-Fleet-Presence` header:
 * - Standard: `1/<kind>` (e.g. `1/desktop`, `1/browser`, `1/ios`, `1/android`).
 * - Local browser tabs sharing one profile: `1/browser;key=<profileKey>` where `<profileKey>`
 *   is an opaque ephemeral key matching `/^[A-Za-z0-9._-]{8,64}$/`.
 *
 * Both `<kind>` and `<profileKey>` are hints only and NEVER grant authorization:
 * - Remote listeners always group by pairing identity (ignoring `<profileKey>`).
 * - Servers verify real session/listener identity and per-target permissions independently.
 * - Backward compatibility: servers without presence support ignore `X-Fleet-Presence` and never
 *   emit `presence:devices`. Clients stay quiet until the first valid `presence:devices` frame.
 */

export const PRESENCE_PROTOCOL_VERSION = 1 as const;

export const PRESENCE_NEGOTIATION_HEADER = "X-Fleet-Presence";
export const PRESENCE_NEGOTIATION_HEADER_LOWER = "x-fleet-presence";

export const PRESENCE_EVENTS = {
  devices: "presence:devices",
  activity: "presence:activity",
  audience: "presence:audience",
  cursor: "presence:cursor",
  click: "presence:click",
} as const;

export type PresenceEventName = (typeof PRESENCE_EVENTS)[keyof typeof PRESENCE_EVENTS];

export const PRESENCE_DEVICE_KINDS = ["desktop", "browser", "ios", "android"] as const;
export type PresenceDeviceKind = (typeof PRESENCE_DEVICE_KINDS)[number];

export const PRESENCE_DEVICE_STATES = ["online", "away"] as const;
export type PresenceDeviceState = (typeof PRESENCE_DEVICE_STATES)[number];

export const PRESENCE_SURFACES = ["flow", "world", "browser", "companion"] as const;
export type PresenceSurface = (typeof PRESENCE_SURFACES)[number];

export const PRESENCE_ACTIVITY_MODES = ["viewing", "editing", "dragging", "driving", "idle"] as const;
export type PresenceActivityMode = (typeof PRESENCE_ACTIVITY_MODES)[number];

export type PresenceConversationScope = "commander" | "group";

export const PRESENCE_DEVICE_NAME_MAX_LENGTH = 48;
export const PRESENCE_OPAQUE_ID_MAX_LENGTH = 128;
export const PRESENCE_PROFILE_KEY_MIN_LENGTH = 8;
export const PRESENCE_PROFILE_KEY_MAX_LENGTH = 64;
export const PRESENCE_MAX_DEVICES_PER_LIST = 256;

export const PRESENCE_RATE_LIMITS = {
  activity: { maxPerSecond: 2, minIntervalMs: 500 },
  cursor: { maxPerSecond: 12, minIntervalMs: 1000 / 12 },
  click: { maxPerSecond: 4, minIntervalMs: 250 },
} as const;

export const PRESENCE_TIMINGS = {
  disconnectGraceMs: 30_000,
  editingIdleResetMs: 5_000,
  cursorStaleHideMs: 3_000,
  cursorFadeOutMs: 150,
  cursorLerpMs: 100,
  cursorJumpResetMs: 250,
  cursorSnapEpsilonPx: 0.5,
  clickRippleMs: 360,
  deviceTransitionMs: 160,
  activityTransitionMs: 120,
  /** Short console-side debounce for mobile `away` flicker (never delays revocation/removal). */
  mobileAwayDebounceMs: 1_500,
} as const;

// ---------------------------------------------------------------------------
// Wire payload & target/anchor types
// ---------------------------------------------------------------------------

/** Strict 4-field device row shared with iOS/Android `mobile-presence.json`. */
export interface PresenceDeviceRow {
  readonly id: string;
  readonly name: string;
  readonly kind: PresenceDeviceKind;
  readonly state: PresenceDeviceState;
}

/** S->C `presence:devices` payload (strict 4 fields). */
export interface PresenceDevicesPayload {
  readonly v: typeof PRESENCE_PROTOCOL_VERSION;
  readonly rev: number;
  readonly selfId: string;
  readonly devices: readonly PresenceDeviceRow[];
}

/** Normalized coordinate inside an anchor's CSS box (`0 <= u, v <= 1`, never clamped). */
export interface PresencePoint {
  readonly u: number;
  readonly v: number;
}

export interface PresenceActivityClientPayload {
  readonly v: typeof PRESENCE_PROTOCOL_VERSION;
  readonly seq: number;
  readonly surface: PresenceSurface;
  readonly target: string | null;
  readonly mode: PresenceActivityMode;
}

export interface PresenceActivityServerPayload extends PresenceActivityClientPayload {
  readonly deviceId: string;
}

export interface PresenceAudiencePayload {
  readonly v: typeof PRESENCE_PROTOCOL_VERSION;
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly enabled: boolean;
}

export interface PresenceCursorVisibleClientPayload {
  readonly v: typeof PRESENCE_PROTOCOL_VERSION;
  readonly seq: number;
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly anchor: string;
  readonly point: PresencePoint;
  readonly visible: true;
}

export interface PresenceCursorHiddenClientPayload {
  readonly v: typeof PRESENCE_PROTOCOL_VERSION;
  readonly seq: number;
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly visible: false;
}

export type PresenceCursorClientPayload =
  | PresenceCursorVisibleClientPayload
  | PresenceCursorHiddenClientPayload;

export type PresenceCursorServerPayload = PresenceCursorClientPayload & { readonly deviceId: string };

export interface PresenceClickClientPayload {
  readonly v: typeof PRESENCE_PROTOCOL_VERSION;
  readonly seq: number;
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly anchor: string;
  readonly point: PresencePoint;
}

export interface PresenceClickServerPayload extends PresenceClickClientPayload {
  readonly deviceId: string;
}

export type PresenceParseResult<T> =
  | { readonly status: "apply"; readonly data: T }
  | { readonly status: "ignore"; readonly reason: "unsupported-version" | "stale-rev" | "stale-seq" | "unknown-event" }
  | { readonly status: "reject"; readonly reason: string };

export type PresenceNegotiationResult =
  | { readonly status: "absent" }
  | {
      readonly status: "supported";
      readonly version: typeof PRESENCE_PROTOCOL_VERSION;
      readonly kind: PresenceDeviceKind;
      readonly profileKey?: string;
    }
  | { readonly status: "unsupported-version"; readonly version: number; readonly kind: PresenceDeviceKind }
  | { readonly status: "invalid" };

export type PresenceTargetRef =
  | { readonly kind: "objective"; readonly objectiveId: string }
  | { readonly kind: "board"; readonly boardId: string }
  | { readonly kind: "review-queue"; readonly scopeId: string }
  | { readonly kind: "conversation"; readonly scope: PresenceConversationScope; readonly conversationId: string }
  | { readonly kind: "browser-tab"; readonly tabId: string; readonly pageEpoch: number }
  | { readonly kind: "world-room"; readonly roomId: string }
  | { readonly kind: "world-mailbox"; readonly mailboxId: string };

export type PresenceAnchorRef =
  | { readonly kind: "card"; readonly cardId: string }
  | { readonly kind: "section"; readonly sectionId: string }
  | { readonly kind: "entry"; readonly entryId: string }
  | { readonly kind: "signpost"; readonly signpostId: string }
  | { readonly kind: "viewport" };

/** Single source of truth for allowed anchor kinds per target kind (empty = activity-only). */
const ALLOWED_ANCHORS_BY_TARGET: Readonly<Record<PresenceTargetRef["kind"], readonly PresenceAnchorRef["kind"][]>> = {
  objective: ["section"],
  board: ["card"],
  "review-queue": [],
  conversation: ["entry"],
  "browser-tab": ["viewport"],
  "world-room": ["signpost"],
  "world-mailbox": [],
};

// ---------------------------------------------------------------------------
// Internal validation helpers
// ---------------------------------------------------------------------------

const SAFE_OPAQUE_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const SAFE_SEGMENT_ID = /^[A-Za-z0-9._-]{1,120}$/u;
const SAFE_PROFILE_KEY = /^[A-Za-z0-9._-]{8,64}$/u;
const NEGOTIATION_PATTERN = /^([1-9][0-9]*)\/([a-z]+)(?:;key=([A-Za-z0-9._-]+))?$/u;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/gu;
const MULTI_SPACE = /\s+/gu;

const EVENT_KEYS = new Set(["event", "data"]);
const DEVICES_PAYLOAD_KEYS = new Set(["v", "rev", "selfId", "devices"]);
const DEVICE_ROW_KEYS = new Set(["id", "name", "kind", "state"]);
const AUDIENCE_KEYS = new Set(["v", "surface", "target", "enabled"]);
const ACTIVITY_C2S_KEYS = new Set(["v", "seq", "surface", "target", "mode"]);
const CURSOR_VISIBLE_C2S_KEYS = new Set(["v", "seq", "surface", "target", "anchor", "point", "visible"]);
const CURSOR_HIDDEN_C2S_KEYS = new Set(["v", "seq", "surface", "target", "visible"]);
const CLICK_C2S_KEYS = new Set(["v", "seq", "surface", "target", "anchor", "point"]);
const POINT_KEYS = new Set(["u", "v"]);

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

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isValidPoint(value: unknown): value is PresencePoint {
  if (!isRecord(value) || !hasExactKeys(value, POINT_KEYS)) return false;
  return typeof value.u === "number" && Number.isFinite(value.u) && value.u >= 0 && value.u <= 1
    && typeof value.v === "number" && Number.isFinite(value.v) && value.v >= 0 && value.v <= 1;
}

function isValidDeviceName(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > PRESENCE_DEVICE_NAME_MAX_LENGTH) return false;
  if (value.trim().length === 0) return false;
  CONTROL_CHARS.lastIndex = 0;
  return !CONTROL_CHARS.test(value);
}

function checkVersion(raw: unknown): "ok" | "ignore" | "reject" {
  if (!isRecord(raw)) return "reject";
  if (typeof raw.v !== "number" || !Number.isSafeInteger(raw.v) || raw.v < 1) return "reject";
  return raw.v === PRESENCE_PROTOCOL_VERSION ? "ok" : "ignore";
}

function reject<T>(reason: string): PresenceParseResult<T> {
  return { status: "reject", reason };
}

function ignore<T>(reason: "unsupported-version" | "stale-rev" | "stale-seq" | "unknown-event"): PresenceParseResult<T> {
  return { status: "ignore", reason };
}

function apply<T>(data: T): PresenceParseResult<T> {
  return { status: "apply", data };
}

/**
 * Shared S->C envelope adapter: checks `v` first (so future versions are ignored),
 * validates and strips `deviceId`, then delegates payload checks to the C->S parser.
 */
function parseWithServerDeviceId<T extends object>(
  raw: unknown,
  parseClient: (clientPayload: unknown, lastSeq: number) => PresenceParseResult<T>,
  lastSeq: number,
): PresenceParseResult<T & { readonly deviceId: string }> {
  const ver = checkVersion(raw);
  if (ver === "reject") return reject("invalid_version");
  if (ver === "ignore") return ignore("unsupported-version");
  const record = raw as Record<string, unknown>;
  if (!isPresenceOpaqueId(record.deviceId)) return reject("invalid_device_id");
  const { deviceId, ...withoutDeviceId } = record;
  const result = parseClient(withoutDeviceId, lastSeq);
  if (result.status !== "apply") return result;
  return apply({ ...result.data, deviceId });
}

// ---------------------------------------------------------------------------
// Type guards & capability helpers
// ---------------------------------------------------------------------------

export function isPresenceDeviceKind(value: unknown): value is PresenceDeviceKind {
  return value === "desktop" || value === "browser" || value === "ios" || value === "android";
}

export function isPresenceSurface(value: unknown): value is PresenceSurface {
  return value === "flow" || value === "world" || value === "browser" || value === "companion";
}

export function isPresenceActivityMode(value: unknown): value is PresenceActivityMode {
  return value === "viewing" || value === "editing" || value === "dragging" || value === "driving" || value === "idle";
}

export function isPresenceOpaqueId(value: unknown): value is string {
  return typeof value === "string" && value.length <= PRESENCE_OPAQUE_ID_MAX_LENGTH && SAFE_OPAQUE_ID.test(value);
}

export function isPresenceProfileKey(value: unknown): value is string {
  return typeof value === "string" && SAFE_PROFILE_KEY.test(value);
}

export function isMobilePresenceDeviceKind(kind: PresenceDeviceKind): boolean {
  return kind === "ios" || kind === "android";
}

/** Mobile devices and monitoring connections receive `presence:devices` only. */
export function supportsDetailedPresence(
  kind: PresenceDeviceKind,
  access: "full" | "monitoring" | null,
): boolean {
  return access !== "monitoring" && !isMobilePresenceDeviceKind(kind);
}

// ---------------------------------------------------------------------------
// Negotiation header
// ---------------------------------------------------------------------------

export function formatPresenceNegotiationHeader(kind: PresenceDeviceKind, profileKey?: string): string {
  if (profileKey !== undefined) {
    if (kind !== "browser" || !isPresenceProfileKey(profileKey)) {
      throw new Error("profileKey is only valid for kind='browser' and must match [A-Za-z0-9._-]{8,64}");
    }
    return `${PRESENCE_PROTOCOL_VERSION}/${kind};key=${profileKey}`;
  }
  return `${PRESENCE_PROTOCOL_VERSION}/${kind}`;
}

export function parsePresenceNegotiationHeader(
  raw: string | readonly string[] | null | undefined,
): PresenceNegotiationResult {
  if (raw === null || raw === undefined) return { status: "absent" };
  if (Array.isArray(raw)) {
    if (raw.length === 0) return { status: "absent" };
    if (raw.length !== 1) return { status: "invalid" };
    raw = raw[0];
  }
  if (typeof raw !== "string") return { status: "invalid" };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { status: "absent" };
  const match = NEGOTIATION_PATTERN.exec(trimmed);
  if (!match) return { status: "invalid" };
  const versionText = match[1];
  const kindText = match[2];
  const keyText = match[3];
  if (!versionText || !kindText || !isPresenceDeviceKind(kindText)) return { status: "invalid" };
  if (keyText !== undefined && (kindText !== "browser" || !isPresenceProfileKey(keyText))) {
    return { status: "invalid" };
  }
  const version = Number(versionText);
  if (!Number.isSafeInteger(version) || version < 1) return { status: "invalid" };
  if (version !== PRESENCE_PROTOCOL_VERSION) {
    return { status: "unsupported-version", version, kind: kindText };
  }
  return keyText !== undefined
    ? { status: "supported", version: PRESENCE_PROTOCOL_VERSION, kind: kindText, profileKey: keyText }
    : { status: "supported", version: PRESENCE_PROTOCOL_VERSION, kind: kindText };
}

// ---------------------------------------------------------------------------
// Name sanitization
// ---------------------------------------------------------------------------

const DEFAULT_KIND_LABELS: Readonly<Record<PresenceDeviceKind, string>> = {
  desktop: "Desktop",
  browser: "Browser",
  ios: "iOS",
  android: "Android",
};

export function sanitizePresenceDeviceName(
  raw: string | null | undefined,
  kind: PresenceDeviceKind,
  fallbackIndex?: number,
): string {
  if (typeof raw === "string") {
    const cleaned = raw.replace(CONTROL_CHARS, "").replace(MULTI_SPACE, " ").trim();
    if (cleaned.length > 0) {
      return cleaned.slice(0, PRESENCE_DEVICE_NAME_MAX_LENGTH).trim();
    }
  }
  const base = DEFAULT_KIND_LABELS[kind];
  if (typeof fallbackIndex === "number" && Number.isSafeInteger(fallbackIndex) && fallbackIndex >= 1) {
    return `${base} ${fallbackIndex}`.slice(0, PRESENCE_DEVICE_NAME_MAX_LENGTH);
  }
  return base;
}

// ---------------------------------------------------------------------------
// Cross-surface target IDs, anchors, and single allowed-pair check
// ---------------------------------------------------------------------------

export function formatPresenceTarget(ref: PresenceTargetRef): string | null {
  let encoded: string;
  switch (ref.kind) {
    case "objective":
      if (!SAFE_SEGMENT_ID.test(ref.objectiveId)) return null;
      encoded = `objective:${ref.objectiveId}`;
      break;
    case "board":
      if (!SAFE_SEGMENT_ID.test(ref.boardId)) return null;
      encoded = `board:${ref.boardId}`;
      break;
    case "review-queue":
      if (!SAFE_SEGMENT_ID.test(ref.scopeId)) return null;
      encoded = `review:${ref.scopeId}`;
      break;
    case "conversation":
      if (!SAFE_SEGMENT_ID.test(ref.conversationId)) return null;
      if (ref.scope !== "commander" && ref.scope !== "group") return null;
      encoded = `conv:${ref.scope}:${ref.conversationId}`;
      break;
    case "browser-tab":
      if (!SAFE_SEGMENT_ID.test(ref.tabId) || !isNonNegativeSafeInt(ref.pageEpoch)) return null;
      encoded = `tab:${ref.tabId}:${ref.pageEpoch}`;
      break;
    case "world-room":
      if (!SAFE_SEGMENT_ID.test(ref.roomId)) return null;
      encoded = `world:${ref.roomId}`;
      break;
    case "world-mailbox":
      if (!SAFE_SEGMENT_ID.test(ref.mailboxId)) return null;
      encoded = `mailbox:${ref.mailboxId}`;
      break;
  }
  return encoded.length <= PRESENCE_OPAQUE_ID_MAX_LENGTH ? encoded : null;
}

export function parsePresenceTarget(target: string): PresenceTargetRef | null {
  if (!isPresenceOpaqueId(target)) return null;
  const parts = target.split(":");
  switch (parts[0]) {
    case "objective":
      return parts.length === 2 && parts[1] && SAFE_SEGMENT_ID.test(parts[1])
        ? { kind: "objective", objectiveId: parts[1] }
        : null;
    case "board":
      return parts.length === 2 && parts[1] && SAFE_SEGMENT_ID.test(parts[1])
        ? { kind: "board", boardId: parts[1] }
        : null;
    case "review":
      return parts.length === 2 && parts[1] && SAFE_SEGMENT_ID.test(parts[1])
        ? { kind: "review-queue", scopeId: parts[1] }
        : null;
    case "conv":
      return parts.length === 3
        && (parts[1] === "commander" || parts[1] === "group")
        && parts[2]
        && SAFE_SEGMENT_ID.test(parts[2])
        ? { kind: "conversation", scope: parts[1], conversationId: parts[2] }
        : null;
    case "tab": {
      if (parts.length !== 3 || !parts[1] || !parts[2] || !SAFE_SEGMENT_ID.test(parts[1])) return null;
      if (!/^(?:0|[1-9][0-9]*)$/u.test(parts[2])) return null;
      const pageEpoch = Number(parts[2]);
      return isNonNegativeSafeInt(pageEpoch) ? { kind: "browser-tab", tabId: parts[1], pageEpoch } : null;
    }
    case "world":
      return parts.length === 2 && parts[1] && SAFE_SEGMENT_ID.test(parts[1])
        ? { kind: "world-room", roomId: parts[1] }
        : null;
    case "mailbox":
      return parts.length === 2 && parts[1] && SAFE_SEGMENT_ID.test(parts[1])
        ? { kind: "world-mailbox", mailboxId: parts[1] }
        : null;
    default:
      return null;
  }
}

export function formatPresenceAnchor(ref: PresenceAnchorRef): string | null {
  let encoded: string;
  switch (ref.kind) {
    case "card":
      if (!SAFE_SEGMENT_ID.test(ref.cardId)) return null;
      encoded = `card:${ref.cardId}`;
      break;
    case "section":
      if (!SAFE_SEGMENT_ID.test(ref.sectionId)) return null;
      encoded = `section:${ref.sectionId}`;
      break;
    case "entry":
      if (!SAFE_SEGMENT_ID.test(ref.entryId)) return null;
      encoded = `entry:${ref.entryId}`;
      break;
    case "signpost":
      if (!SAFE_SEGMENT_ID.test(ref.signpostId)) return null;
      encoded = `signpost:${ref.signpostId}`;
      break;
    case "viewport":
      encoded = "viewport";
      break;
  }
  return encoded.length <= PRESENCE_OPAQUE_ID_MAX_LENGTH ? encoded : null;
}

export function parsePresenceAnchor(anchor: string): PresenceAnchorRef | null {
  if (!isPresenceOpaqueId(anchor)) return null;
  if (anchor === "viewport") return { kind: "viewport" };
  const parts = anchor.split(":");
  if (parts.length !== 2 || !parts[1] || !SAFE_SEGMENT_ID.test(parts[1])) return null;
  switch (parts[0]) {
    case "card":
      return { kind: "card", cardId: parts[1] };
    case "section":
      return { kind: "section", sectionId: parts[1] };
    case "entry":
      return { kind: "entry", entryId: parts[1] };
    case "signpost":
      return { kind: "signpost", signpostId: parts[1] };
    default:
      return null;
  }
}

/**
 * Single authoritative check for whether a `(target, anchor)` pair may carry cursor/click pointers.
 * - `objective` -> `section` (shared across flow / commodore / commander detail sheets)
 * - `board` -> `card`
 * - `conversation` -> `entry` (shared across main console and Desktop companion)
 * - `browser-tab` -> `viewport`
 * - `world-room` -> `signpost`
 * - `review-queue`, `world-mailbox` -> activity-only (returns `false`)
 */
export function isAllowedPresenceTargetAnchor(
  target: string | PresenceTargetRef,
  anchor: string | PresenceAnchorRef,
): boolean {
  const parsedTarget = typeof target === "string" ? parsePresenceTarget(target) : target;
  const parsedAnchor = typeof anchor === "string" ? parsePresenceAnchor(anchor) : anchor;
  if (!parsedTarget || !parsedAnchor) return false;
  return ALLOWED_ANCHORS_BY_TARGET[parsedTarget.kind].includes(parsedAnchor.kind);
}

/** Whether two target IDs represent the same shared view (matches by target, ignoring surface). */
export function isSamePresenceTarget(a: string | null | undefined, b: string | null | undefined): boolean {
  return typeof a === "string" && typeof b === "string" && a.length > 0 && a === b;
}

/** Check whether pointer emission is allowed for the given target under current audience state. */
export function canEmitPresencePointer(
  audienceEnabledTargets: ReadonlySet<string>,
  target: string | null | undefined,
): boolean {
  if (typeof target !== "string" || !audienceEnabledTargets.has(target)) return false;
  const parsed = parsePresenceTarget(target);
  return parsed !== null && ALLOWED_ANCHORS_BY_TARGET[parsed.kind].length > 0;
}

// ---------------------------------------------------------------------------
// Strict allowlisted parsers (always allocate fresh objects)
// ---------------------------------------------------------------------------

export function parsePresenceDevicesPayload(
  raw: unknown,
  lastRev = 0,
): PresenceParseResult<PresenceDevicesPayload> {
  const ver = checkVersion(raw);
  if (ver === "reject") return reject("invalid_version");
  if (ver === "ignore") return ignore("unsupported-version");
  const record = raw as Record<string, unknown>;
  if (!hasExactKeys(record, DEVICES_PAYLOAD_KEYS)) return reject("unexpected_keys");
  if (!isPositiveSafeInt(record.rev)) return reject("invalid_rev");
  if (record.rev <= lastRev) return ignore("stale-rev");
  if (!isPresenceOpaqueId(record.selfId)) return reject("invalid_self_id");
  if (!Array.isArray(record.devices) || record.devices.length === 0 || record.devices.length > PRESENCE_MAX_DEVICES_PER_LIST) {
    return reject("invalid_devices_list");
  }

  const seenIds = new Set<string>();
  const devices: PresenceDeviceRow[] = [];

  for (const entry of record.devices) {
    if (!isRecord(entry) || !hasExactKeys(entry, DEVICE_ROW_KEYS)) return reject("invalid_device_row");
    if (!isPresenceOpaqueId(entry.id)) return reject("invalid_device_id");
    if (seenIds.has(entry.id)) return reject("duplicate_device_id");
    if (!isValidDeviceName(entry.name)) return reject("invalid_device_name");
    if (!isPresenceDeviceKind(entry.kind)) {
      return reject("invalid_device_kind");
    }
    if (entry.state !== "online" && entry.state !== "away") return reject("invalid_device_state");
    seenIds.add(entry.id);
    devices.push({ id: entry.id, name: entry.name, kind: entry.kind, state: entry.state });
  }

  if (!seenIds.has(record.selfId)) return reject("self_id_not_unique_in_devices");
  return apply({ v: PRESENCE_PROTOCOL_VERSION, rev: record.rev, selfId: record.selfId, devices });
}

export function parsePresenceDevicesFrame(
  frame: unknown,
  lastRev = 0,
): PresenceParseResult<PresenceDevicesPayload> {
  if (!isRecord(frame)) return reject("frame_not_an_object");
  if (frame.event !== PRESENCE_EVENTS.devices) return ignore("unknown-event");
  if (!hasExactKeys(frame, EVENT_KEYS)) return reject("unexpected_keys");
  return parsePresenceDevicesPayload(frame.data, lastRev);
}

export function parsePresenceAudiencePayload(raw: unknown): PresenceParseResult<PresenceAudiencePayload> {
  const ver = checkVersion(raw);
  if (ver === "reject") return reject("invalid_version");
  if (ver === "ignore") return ignore("unsupported-version");
  const record = raw as Record<string, unknown>;
  if (!hasExactKeys(record, AUDIENCE_KEYS)) return reject("unexpected_keys");
  if (!isPresenceSurface(record.surface)) return reject("invalid_surface");
  if (typeof record.target !== "string" || !parsePresenceTarget(record.target)) return reject("invalid_target");
  if (typeof record.enabled !== "boolean") return reject("invalid_enabled");
  return apply({
    v: PRESENCE_PROTOCOL_VERSION,
    surface: record.surface,
    target: record.target,
    enabled: record.enabled,
  });
}

export function parsePresenceActivityClientPayload(
  raw: unknown,
  lastSeq = 0,
): PresenceParseResult<PresenceActivityClientPayload> {
  const ver = checkVersion(raw);
  if (ver === "reject") return reject("invalid_version");
  if (ver === "ignore") return ignore("unsupported-version");
  const record = raw as Record<string, unknown>;
  if (!hasExactKeys(record, ACTIVITY_C2S_KEYS)) return reject("unexpected_keys");
  if (!isPositiveSafeInt(record.seq)) return reject("invalid_seq");
  if (record.seq <= lastSeq) return ignore("stale-seq");
  if (!isPresenceSurface(record.surface)) return reject("invalid_surface");
  if (!isPresenceActivityMode(record.mode)) return reject("invalid_mode");
  if (record.mode === "idle") {
    if (record.target !== null) return reject("idle_must_clear_target");
  } else if (record.target !== null && (typeof record.target !== "string" || !parsePresenceTarget(record.target))) {
    return reject("invalid_target");
  }
  return apply({
    v: PRESENCE_PROTOCOL_VERSION,
    seq: record.seq,
    surface: record.surface,
    target: record.target,
    mode: record.mode,
  });
}

export function parsePresenceActivityServerPayload(
  raw: unknown,
  lastSeq = 0,
): PresenceParseResult<PresenceActivityServerPayload> {
  return parseWithServerDeviceId(raw, parsePresenceActivityClientPayload, lastSeq);
}

export function parsePresenceCursorClientPayload(
  raw: unknown,
  lastSeq = 0,
): PresenceParseResult<PresenceCursorClientPayload> {
  const ver = checkVersion(raw);
  if (ver === "reject") return reject("invalid_version");
  if (ver === "ignore") return ignore("unsupported-version");
  const record = raw as Record<string, unknown>;
  if (typeof record.visible !== "boolean") return reject("invalid_visible");
  if (!isPositiveSafeInt(record.seq)) return reject("invalid_seq");
  if (record.seq <= lastSeq) return ignore("stale-seq");
  if (!isPresenceSurface(record.surface)) return reject("invalid_surface");
  if (typeof record.target !== "string" || !parsePresenceTarget(record.target)) return reject("invalid_target");

  if (!record.visible) {
    if (!hasExactKeys(record, CURSOR_HIDDEN_C2S_KEYS)) return reject("unexpected_keys");
    return apply({
      v: PRESENCE_PROTOCOL_VERSION,
      seq: record.seq,
      surface: record.surface,
      target: record.target,
      visible: false,
    });
  }

  if (!hasExactKeys(record, CURSOR_VISIBLE_C2S_KEYS)) return reject("unexpected_keys");
  if (typeof record.anchor !== "string" || !isAllowedPresenceTargetAnchor(record.target, record.anchor)) return reject("invalid_anchor");
  if (!isValidPoint(record.point)) return reject("invalid_point");
  return apply({
    v: PRESENCE_PROTOCOL_VERSION,
    seq: record.seq,
    surface: record.surface,
    target: record.target,
    anchor: record.anchor,
    point: { u: record.point.u, v: record.point.v },
    visible: true,
  });
}

export function parsePresenceCursorServerPayload(
  raw: unknown,
  lastSeq = 0,
): PresenceParseResult<PresenceCursorServerPayload> {
  return parseWithServerDeviceId(raw, parsePresenceCursorClientPayload, lastSeq);
}

export function parsePresenceClickClientPayload(
  raw: unknown,
  lastSeq = 0,
): PresenceParseResult<PresenceClickClientPayload> {
  const ver = checkVersion(raw);
  if (ver === "reject") return reject("invalid_version");
  if (ver === "ignore") return ignore("unsupported-version");
  const record = raw as Record<string, unknown>;
  if (!hasExactKeys(record, CLICK_C2S_KEYS)) return reject("unexpected_keys");
  if (!isPositiveSafeInt(record.seq)) return reject("invalid_seq");
  if (record.seq <= lastSeq) return ignore("stale-seq");
  if (!isPresenceSurface(record.surface)) return reject("invalid_surface");
  if (typeof record.target !== "string" || !parsePresenceTarget(record.target)) return reject("invalid_target");
  if (typeof record.anchor !== "string" || !isAllowedPresenceTargetAnchor(record.target, record.anchor)) return reject("invalid_anchor");
  if (!isValidPoint(record.point)) return reject("invalid_point");
  return apply({
    v: PRESENCE_PROTOCOL_VERSION,
    seq: record.seq,
    surface: record.surface,
    target: record.target,
    anchor: record.anchor,
    point: { u: record.point.u, v: record.point.v },
  });
}

export function parsePresenceClickServerPayload(
  raw: unknown,
  lastSeq = 0,
): PresenceParseResult<PresenceClickServerPayload> {
  return parseWithServerDeviceId(raw, parsePresenceClickClientPayload, lastSeq);
}

export function createCursorHiddenClientPayload(
  seq: number,
  surface: PresenceSurface,
  target: string,
): PresenceCursorHiddenClientPayload {
  return {
    v: PRESENCE_PROTOCOL_VERSION,
    seq,
    surface,
    target,
    visible: false,
  };
}
