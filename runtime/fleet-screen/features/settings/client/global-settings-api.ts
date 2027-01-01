import { DEFAULT_FONTS, readFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";
import { legacyMotionFields, motionEventPayload, readConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import { resolveExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { sanitizeShortcutBindings } from "@fleet-console/protocol/features/settings/shared/shortcuts";
import { DEFAULT_AVATAR_FUZZ, sanitizeAvatarFuzz } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { sanitizeCommodoreChatWidth } from "@fleet-console/protocol/features/commodore/shared/chat-width";
import { ApiError } from "../../../core/client/src/integration/api.js";
import { requestTo } from "../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { normalizeUiFont } from "./ui-font.js";
import { type ConsoleLanguagePreference, type GlobalSettingsMutationResult, type GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import { isValidRemoteAccessId, isValidRemoteAccessState, isValidRemoteFingerprint, isValidRemoteTimestamp, type RemoteAccessClass, type RemoteAccessInterface, type RemoteAccessLink, type RemoteAccessLinkSummary, type RemoteAccessPairedDevice, type RemoteAccessStatus } from "../../remote-access/client/contracts.js";
import { drainResponse } from "../../../connection/response-body.js";

export async function fetchGlobalSettingsState(
  signal: AbortSignal | undefined,
  server: ServerStore | null,
): Promise<GlobalSettingsState> {
  const response = await requestTo(server, "/api/v1/settings/global", { signal });
  await assertOk(response);
  const payload = await response.json() as Partial<GlobalSettingsState>;
  return assertGlobalSettingsState(payload, response.status);
}

export async function updateGlobalSettings(
  patch: Partial<GlobalSettingsState>,
  signal: AbortSignal | undefined,
  server: ServerStore | null,
): Promise<GlobalSettingsMutationResult> {
  // 구서버도 이해할 수 있도록 `motion` 변경 시 파생 필드(`lightMotion`, `lowerUnfocusedFrameRate`)를 함께 보낸다.
  const body = patch.motion !== undefined ? { ...patch, ...motionEventPayload(patch.motion) } : patch;
  const response = await requestTo(server, "/api/v1/settings/global", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  await assertOk(response);
  const payload = await response.json() as { readonly state?: unknown };
  if (!payload || typeof payload !== "object" || !("state" in payload)) {
    throw new ApiError(response.status, "Invalid global settings mutation response");
  }
  return { state: assertGlobalSettingsState(payload.state, response.status) };
}

export async function fetchRemoteAccessStatus(signal: AbortSignal | undefined, server: ServerStore | null): Promise<RemoteAccessStatus> {
  const response = await requestTo(server, "/api/v1/access-links", { signal });
  await assertOk(response);
  const payload = await response.json();
  if (!isRemoteAccessStatus(payload)) throw new ApiError(response.status, "Invalid remote access status response");
  return payload;
}

export async function revokeRemoteAccessLink(id: string, signal: AbortSignal | undefined, server: ServerStore | null): Promise<void> {
  await assertRevoked(await requestTo(server, `/api/v1/access-links/${encodeURIComponent(id)}`, { method: "DELETE", signal }));
}

/** 지금 붙어 있는 접속만 끊는다. 그 기기는 여전히 페어링되어 있어 스스로 다시 붙을 수 있다. */
export async function revokeRemoteAccessSession(handle: string, signal: AbortSignal | undefined, server: ServerStore | null): Promise<void> {
  await assertRevoked(await requestTo(server, `/api/v1/access-sessions/${encodeURIComponent(handle)}`, { method: "DELETE", signal }));
}

/** 페어링을 거둔다. 새 액세스 링크 없이는 다시 붙지 못한다. */
export async function revokeRemoteAccessDevice(id: string, signal: AbortSignal | undefined, server: ServerStore | null): Promise<void> {
  await assertRevoked(await requestTo(server, `/api/v1/paired-devices/${encodeURIComponent(id)}`, { method: "DELETE", signal }));
}

/**
 * 이미 사라진 자격의 회수는 실패가 아니다 — 목록이 낡았을 뿐이고, 사용자가 원한 상태는
 * 이미 참이다. 404를 오류로 띄우면 "안 없어졌다"는 반대 인상을 준다.
 */
async function assertRevoked(response: Response): Promise<void> {
  if (response.status === 404) return;
  await assertOk(response);
  drainResponse(response);
}

export async function rotateRemoteIdentity(signal: AbortSignal | undefined, server: ServerStore | null): Promise<void> {
  const response = await requestTo(server, "/api/v1/remote-identity/rotations", { method: "POST", signal });
  await assertOk(response);
  drainResponse(response);
}

function isLinkSummary(value: unknown): value is RemoteAccessLinkSummary {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<RemoteAccessLinkSummary>;
  return isValidRemoteAccessId(entry.id) && (entry.access === "full" || entry.access === "monitoring")
    && isValidRemoteTimestamp(entry.issuedAt)
    && isValidRemoteTimestamp(entry.expiresAt)
    && entry.expiresAt > entry.issuedAt;
}

function isInterfaceCandidate(value: unknown): value is RemoteAccessInterface {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<RemoteAccessInterface>;
  return (entry.kind === "tailscale" || entry.kind === "local") && typeof entry.label === "string" && typeof entry.address === "string";
}

function isPairedDevice(value: unknown): value is RemoteAccessPairedDevice {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<RemoteAccessPairedDevice>;
  return isValidRemoteAccessId(entry.id) && (entry.device === null || typeof entry.device === "string")
    && (entry.access === "full" || entry.access === "monitoring")
    && isValidRemoteTimestamp(entry.pairedAt)
    && isValidRemoteTimestamp(entry.lastSeenAt)
    && (entry.sessionHandle === null || isValidRemoteAccessId(entry.sessionHandle));
}

function isRejectedJoins(value: unknown): value is RemoteAccessStatus["rejectedJoins"] {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<RemoteAccessStatus["rejectedJoins"]>;
  return typeof entry.count === "number" && Number.isInteger(entry.count) && entry.count >= 0
    && (entry.lastAt === null || isValidRemoteTimestamp(entry.lastAt));
}

function isRemoteAccessStatus(value: unknown): value is RemoteAccessStatus {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<RemoteAccessStatus>;
  const listener = entry.listener as Partial<RemoteAccessStatus["listener"]> | null | undefined;
  if (!listener) return false;
  return typeof listener.listening === "boolean"
    && (listener.origin === null || typeof listener.origin === "string")
    && (listener.lastError === null || typeof listener.lastError === "string")
    && entry.publicReachability === "unverified"
    && isRejectedJoins(entry.rejectedJoins)
    && isValidRemoteFingerprint(entry.fingerprint)
    && Array.isArray(entry.links) && entry.links.every(isLinkSummary)
    && Array.isArray(entry.devices) && entry.devices.every(isPairedDevice)
    && Array.isArray(entry.interfaces) && entry.interfaces.every(isInterfaceCandidate);
}

function isRemoteAccessLink(value: unknown): value is RemoteAccessLink {
  if (!value || typeof value !== "object") return false;
  const link = value as Partial<RemoteAccessLink>;
  return isValidRemoteAccessId(link.id) && isNonEmptyString(link.link)
    && (link.access === "full" || link.access === "monitoring")
    && isValidRemoteTimestamp(link.expiresAt)
    && isValidRemoteFingerprint(link.fingerprint) && link.fingerprint !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export async function createRemoteAccessLink(
  access: RemoteAccessClass,
  signal: AbortSignal | undefined,
  server: ServerStore | null,
): Promise<RemoteAccessLink> {
  const response = await requestTo(server, `/api/v1/access-links?access=${access}`, { method: "POST", signal });
  await assertOk(response);
  const payload = await response.json();
  if (!isRemoteAccessLink(payload)) throw new ApiError(response.status, "Invalid remote access link response");
  return payload;
}

async function assertOk(response: Response): Promise<void> {
  if (response.ok) return;
  let message = response.statusText || `HTTP ${response.status}`;
  try {
    const payload = await response.json() as { error?: unknown };
    if (typeof payload.error === "string") message = payload.error;
  } catch {
    // 응답 본문이 JSON이 아니면 statusText를 사용한다.
  }
  throw new ApiError(response.status, message);
}

/** 구서버의 제독 지원 여부는 컴패니언이 실제 응답으로 판단한다. 저장값 정제 시에는 사라지는 정보다. */
export function readServerExperiments(raw: unknown) {
  const settings = resolveExperimentSettings(raw);
  return { ...settings, admiral: (raw as { admiral?: unknown } | null)?.admiral === true };
}

function assertGlobalSettingsState(value: unknown, status: number): GlobalSettingsState {
  const payload = value as Partial<GlobalSettingsState> & { readonly reduceMotion?: boolean; readonly calmAvatars?: boolean };
  if (
    !payload
    || (payload.consolePortMode !== "dynamic" && payload.consolePortMode !== "static")
    || (payload.consoleStaticPort !== null && !isValidConsoleStaticPort(payload.consoleStaticPort))
    || !isSeenFeatureTours(payload.seenFeatureTours)
    || (payload.theme !== "dark" && payload.theme !== "light")
    || !isConsoleLanguagePreference(payload.language)
    || (payload.remoteAccess !== undefined && !isValidRemoteAccessState(payload.remoteAccess))
  ) {
    throw new ApiError(status, "Invalid global settings state response");
  }
  const motion = readConsoleMotionLevel(payload);
  const legacyMotion = legacyMotionFields(motion);
  return {
    consolePortMode: payload.consolePortMode,
    consoleStaticPort: payload.consoleStaticPort,
    ...(payload.remoteAccess === undefined ? {} : { remoteAccess: payload.remoteAccess }),
    seenFeatureTours: payload.seenFeatureTours,
    theme: payload.theme,
    motion,
    lightMotion: legacyMotion.lightMotion,
    avatarFuzz: sanitizeAvatarFuzz(payload.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ,
    sidebarCommanderAvatar: payload.sidebarCommanderAvatar !== false,
    sidebarHideCommanders: payload.sidebarHideCommanders === true,
    // 구서버 응답에는 없다 — 대화 폭의 기본은 가운데 칸을 채우는 `full`이다.
    commodoreChatWidth: sanitizeCommodoreChatWidth(payload.commodoreChatWidth) ?? "full",
    lowerUnfocusedFrameRate: legacyMotion.lowerUnfocusedFrameRate,
    taskforceBubbleColor: payload.taskforceBubbleColor === true,
    uiFont: normalizeUiFont(payload.uiFont),
    fonts: readFontSettings(payload.fonts) ?? DEFAULT_FONTS,
    language: payload.language,
    // 구서버 응답에서 빠진 항목도 서버와 같은 기본값을 쓴다.
    experiments: readServerExperiments(payload.experiments),
    // 구서버 응답에는 없다 — 빈 객체가 곧 전부 기본값이다.
    shortcuts: sanitizeShortcutBindings(payload.shortcuts) ?? {},
    // 구서버 응답에는 없다 — 자동 영구 삭제는 고른 사람만 켜므로 부재·미지의 값은 꺼짐이다.
    archiveRetentionDays: typeof payload.archiveRetentionDays === "number"
      && Number.isInteger(payload.archiveRetentionDays)
      && payload.archiveRetentionDays >= 1
      && payload.archiveRetentionDays <= 365
      ? payload.archiveRetentionDays
      : null,
  };
}

function isValidConsoleStaticPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

function isConsoleLanguagePreference(value: unknown): value is ConsoleLanguagePreference {
  return value === "auto" || value === "en" || value === "ko";
}

function isSeenFeatureTours(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.length <= 64
    && value.every((item) => typeof item === "string" && item.length <= 64)
    && new Set(value).size === value.length;
}
