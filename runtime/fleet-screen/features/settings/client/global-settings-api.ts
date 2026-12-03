import { DEFAULT_FONTS, readFontSettings, migrateTerminalFont } from "@fleet-console/protocol/features/settings/shared/fonts";
import { resolveExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { sanitizeShortcutBindings } from "@fleet-console/protocol/features/settings/shared/shortcuts";
import { DEFAULT_AVATAR_FUZZ, sanitizeAvatarFuzz } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { ApiError } from "../../../core/client/src/integration/api.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { getTransitionalStorage, hasTransitionalStorage } from "../../../core/client/src/runtime/transitional/index.js";
import { normalizeUiFont } from "./ui-font.js";
import { type ConsoleLanguagePreference, type CommanderFolds, type CommanderSortKey, type CommanderSortPreference, type GlobalSettingsMutationResult, type GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import { REMOTE_AUTO_PORT_MAX, REMOTE_AUTO_PORT_MIN, REMOTE_PORT_MAX, REMOTE_PORT_MIN, isValidRemoteAccessAcknowledgment, isValidRemoteAccessId, isValidRemoteAccessPort, isValidRemoteAccessState, isValidRemoteFingerprint, isValidRemoteTimestamp, type RemoteAccessClass, type RemoteAccessInterface, type RemoteAccessLink, type RemoteAccessLinkSummary, type RemoteAccessPairedDevice, type RemoteAccessStatus } from "../../remote-access/client/contracts.js";

export async function fetchGlobalSettingsState(
  signal?: AbortSignal,
  targetServer?: ServerStore | null,
): Promise<GlobalSettingsState> {
  const originServer = targetServer ?? getActiveServer();
  const response = await requestServer("/api/v1/settings/global", { signal }, originServer);
  await assertOk(response);
  const payload = await response.json() as Partial<GlobalSettingsState>;
  const initial = assertGlobalSettingsState(payload, response.status);
  if (payload.fontsMigrationPending !== true) return initial;
  // 옛 브라우저 키는 이관 입력으로만 읽고 남겨 둔다. 서버가 서버 값 우선/한 번만을 결정한다.
  let terminal: unknown = null;
  try {
    const device = hasTransitionalStorage() ? getTransitionalStorage().device : null;
    const raw = device?.get("fleet-plugin.terminal.font") ?? device?.get("fleet-console.terminalFont") ?? null;
    if (raw) terminal = JSON.parse(raw);
  } catch { /* 접근 불가·손상 값은 서버 값과 기본값으로 이관한다. */ }
  if (!migrateTerminalFont(terminal)) terminal = null;
  const migrated = await requestServer("/api/v1/settings/fonts/migration", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ terminal }), signal,
  }, originServer);
  // 모니터링 클라이언트는 읽을 수 있지만 쓸 수 없다. 이관이 권한 없는 읽기까지 가로막으면 안 된다.
  if (migrated.status === 401 || migrated.status === 403) return initial;
  await assertOk(migrated);
  const confirmed = await requestServer("/api/v1/settings/global", { signal }, originServer);
  await assertOk(confirmed);
  return assertGlobalSettingsState(await confirmed.json(), confirmed.status);
}

export async function updateGlobalSettings(
  patch: Partial<GlobalSettingsState>,
  signal?: AbortSignal,
  targetServer?: ServerStore | null,
): Promise<GlobalSettingsMutationResult> {
  const response = await requestServer("/api/v1/settings/global", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
    signal,
  }, targetServer);
  await assertOk(response);
  const payload = await response.json() as { readonly state?: unknown };
  if (!payload || typeof payload !== "object" || !("state" in payload)) {
    throw new ApiError(response.status, "Invalid global settings mutation response");
  }
  return { state: assertGlobalSettingsState(payload.state, response.status) };
}

export async function fetchRemoteAccessStatus(signal?: AbortSignal, targetServer?: ServerStore | null): Promise<RemoteAccessStatus> {
  const response = await requestServer("/api/v1/access-links", { signal }, targetServer);
  await assertOk(response);
  const payload = await response.json();
  if (!isRemoteAccessStatus(payload)) throw new ApiError(response.status, "Invalid remote access status response");
  return payload;
}

export async function revokeRemoteAccessLink(id: string, signal?: AbortSignal, targetServer?: ServerStore | null): Promise<void> {
  await assertRevoked(await requestServer(`/api/v1/access-links/${encodeURIComponent(id)}`, { method: "DELETE", signal }, targetServer));
}

/** 지금 붙어 있는 접속만 끊는다. 그 기기는 여전히 페어링되어 있어 스스로 다시 붙을 수 있다. */
export async function revokeRemoteAccessSession(handle: string, signal?: AbortSignal, targetServer?: ServerStore | null): Promise<void> {
  await assertRevoked(await requestServer(`/api/v1/access-sessions/${encodeURIComponent(handle)}`, { method: "DELETE", signal }, targetServer));
}

/** 페어링을 거둔다. 새 액세스 링크 없이는 다시 붙지 못한다. */
export async function revokeRemoteAccessDevice(id: string, signal?: AbortSignal, targetServer?: ServerStore | null): Promise<void> {
  await assertRevoked(await requestServer(`/api/v1/paired-devices/${encodeURIComponent(id)}`, { method: "DELETE", signal }, targetServer));
}

/**
 * 이미 사라진 자격의 회수는 실패가 아니다 — 목록이 낡았을 뿐이고, 사용자가 원한 상태는
 * 이미 참이다. 404를 오류로 띄우면 "안 없어졌다"는 반대 인상을 준다.
 */
async function assertRevoked(response: Response): Promise<void> {
  if (response.status === 404) return;
  await assertOk(response);
}

export async function rotateRemoteIdentity(signal?: AbortSignal, targetServer?: ServerStore | null): Promise<void> {
  await assertOk(await requestServer("/api/v1/remote-identity/rotations", { method: "POST", signal }, targetServer));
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
  signal?: AbortSignal,
  targetServer?: ServerStore | null,
): Promise<RemoteAccessLink> {
  const response = await requestServer(`/api/v1/access-links?access=${access}`, { method: "POST", signal }, targetServer);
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
  return {
    consolePortMode: payload.consolePortMode,
    consoleStaticPort: payload.consoleStaticPort,
    ...(payload.remoteAccess === undefined ? {} : { remoteAccess: payload.remoteAccess }),
    seenFeatureTours: payload.seenFeatureTours,
    theme: payload.theme,
    // 구서버 응답에는 없다 — 기본은 꺼짐(한 번 클릭으로 열기)이다.
    sideBarDoubleClickOpen: payload.sideBarDoubleClickOpen === true,
    // 구서버 응답에는 lightMotion 대신 이전 두 필드만 있다 — 하나라도 켜져 있었으면 켠다.
    lightMotion: payload.lightMotion ?? (payload.reduceMotion === true || payload.calmAvatars === true),
    avatarFuzz: sanitizeAvatarFuzz(payload.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ,
    // 구서버 응답에는 없다 — 칩 줄의 기본은 접힘이다.
    commodoreComposerChipsExpanded: payload.commodoreComposerChipsExpanded === true,
    // 키 없음·손상값은 null이다 — "저장된 적 없음"과 명시 저장을 구분한다.
    commanderSort: toCommanderSortPreference(payload.commanderSort),
    commanderFolds: toCommanderFolds(payload.commanderFolds),
    commanderKeepExpanded: typeof payload.commanderKeepExpanded === "boolean" ? payload.commanderKeepExpanded : null,
    commanderShowSettled: typeof payload.commanderShowSettled === "boolean" ? payload.commanderShowSettled : null,
    conversationView: payload.conversationView === "chat" || payload.conversationView === "ledger" ? payload.conversationView : null,
    lowerUnfocusedFrameRate: payload.lowerUnfocusedFrameRate !== false,
    taskforceBubbleColor: payload.taskforceBubbleColor === true,
    uiFont: normalizeUiFont(payload.uiFont),
    fonts: readFontSettings(payload.fonts) ?? DEFAULT_FONTS,
    fontsMigrationPending: payload.fontsMigrationPending === true,
    language: payload.language,
    // 구서버 응답에는 없다 — 옵트인의 기본은 꺼짐이므로 부재를 기본값으로 정규화한다.
    experiments: resolveExperimentSettings(payload.experiments),
    // 구서버 응답에는 없다 — 빈 객체가 곧 전부 기본값이다.
    shortcuts: sanitizeShortcutBindings(payload.shortcuts) ?? {},
    // 구서버 응답에는 없다 — 자동 영구 삭제는 고른 사람만 켜므로 부재·미지의 값은 꺼짐이다.
    archiveRetentionDays: payload.archiveRetentionDays === 7 || payload.archiveRetentionDays === 30 || payload.archiveRetentionDays === 90 ? payload.archiveRetentionDays : null,
  };
}

function isValidConsoleStaticPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

const COMMANDER_SORT_KEYS: readonly CommanderSortKey[] = ["activity", "progress", "remaining", "due", "created", "name", "manual"];

/** 정렬·접힘 읽기 — 형태가 틀리면 null(키 없음과 같다)이다. */
function toCommanderSortPreference(value: unknown): CommanderSortPreference | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const candidate = value as Partial<CommanderSortPreference>;
  const key = candidate.key;
  const direction = candidate.direction;
  const answerFirst = candidate.answerFirst;
  const grouped = candidate.grouped;
  if (key === undefined || !COMMANDER_SORT_KEYS.includes(key)) return null;
  if (direction !== "asc" && direction !== "desc") return null;
  if (typeof answerFirst !== "boolean" || typeof grouped !== "boolean") return null;
  return { key, direction, answerFirst, grouped };
}

function toCommanderFolds(value: unknown): CommanderFolds | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const candidate = value as Partial<CommanderFolds>;
  const fresh = candidate.fresh;
  const done = candidate.done;
  const settled = candidate.settled;
  if (typeof fresh !== "boolean" || typeof done !== "boolean" || typeof settled !== "boolean") return null;
  return { fresh, done, settled };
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
