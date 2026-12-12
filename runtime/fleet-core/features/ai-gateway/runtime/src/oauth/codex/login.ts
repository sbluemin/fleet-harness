import { createHash, randomUUID } from "node:crypto";
import type { CodexLoginIntent, LoginStart, LoginStatus } from "@fleet-console/protocol/features/ai-gateway/shared/oauth";
import type { CodexAccountView } from "@fleet-console/protocol/features/ai-gateway/shared/quota";

import type { AuthService, AuthStorageData, AuthStorageEntry } from "../../auth/types.js";
import type { ProviderResult } from "../../quota/types.js";
import type { CredentialResolverDeps } from "../../transport/credentials.js";
import { resolveCodexCredentials, type CodexCredentials } from "../../upstream/codex/credentials.js";
import { fetchCodexUsage } from "../../upstream/codex/quota.js";
import {
  jwtExpiresAt, jwtPayload, oauthRecord, OAuthRequestError, requestOAuthJson,
  type DeviceAuthorization, type DevicePollResult,
} from "../device-code.js";
import { createLoginSessions, type LoginFlow } from "../login-sessions.js";
import {
  isRefreshableOAuthEntry, isSubscriptionSignedOutEntry, SUBSCRIPTION_REFRESH_WINDOW_MS, SUBSCRIPTION_SIGNED_OUT_ENTRY,
  type SubscriptionAuthResult, type SubscriptionOAuthDeps, type SubscriptionOAuthEntry, type SubscriptionTokenGrant,
} from "../subscription.js";
import {
  allocateShortTag, CODEX_JWT_AUTH_CLAIM, deriveShortTag, extractCodexClaims, isDuplicateCodexAccount, isSha256Hex,
  isValidShortTag, matchesCodexReauthTarget, mergeCodexDisplay, mergePersonFingerprint, sanitizeStoredDisplay,
  sanitizeStoredPerson, type CodexAccountIdentity, type StoredCodexDisplay, type StoredPersonFingerprint,
} from "./identity.js";

export { CODEX_JWT_AUTH_CLAIM };
export type { CodexLoginIntent };

export const CODEX_AUTH_PROVIDER_ID = "Fleet AI Gateway with Codex";
/** 추가 계정(#2..N)·Console 공통 선택·1번 메타 형제 키. 1번 자격은 `CODEX_AUTH_PROVIDER_ID` v1 유지. */
export const CODEX_ACCOUNTS_STORE_ID = "Fleet AI Gateway with Codex:accounts";
export const CODEX_PRIMARY_ACCOUNT_ID = "primary";

/** Codex CLI의 공개 client id. 등록되지 않은 id는 거절되므로 재사용한다. */
export const CODEX_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const CODEX_DEVICE_USERCODE_URL = "https://auth.openai.com/api/accounts/deviceauth/usercode";
export const CODEX_DEVICE_TOKEN_URL = "https://auth.openai.com/api/accounts/deviceauth/token";
export const CODEX_OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const CODEX_DEVICE_REDIRECT_URI = "https://auth.openai.com/deviceauth/callback";
export const CODEX_DEVICE_VERIFICATION_URL = "https://auth.openai.com/codex/device";
export const CODEX_DEVICE_LIFETIME_MS = 15 * 60_000;

const REFRESH_FAILURE_BACKOFF_MS = 30_000;
const VALID_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const JSON_HEADERS = { Accept: "application/json", "Content-Type": "application/json" };
const FORM_HEADERS = { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" };

export interface CodexAuthEntry extends SubscriptionOAuthEntry {
  readonly refreshToken?: string;
  readonly accountId: string;
}

export interface CodexAccountPin {
  readonly id: string;
  readonly connectionKey: string;
}

export type CodexAccountRow = CodexAccountView & CodexAccountPin;

export interface CodexAccountsSnapshot {
  readonly revision: number;
  readonly selectedId: string | null;
  readonly rows: readonly CodexAccountRow[];
}

export interface CodexOAuthDeps extends SubscriptionOAuthDeps {
  readonly fetch?: typeof fetch;
  /** 있으면 1번 Fleet 항목이 없을 때만 Codex CLI `auth.json`을 읽는다. 쓰지 않는다. */
  readonly cliCredentials?: CredentialResolverDeps;
  /** 저장된 계정 목록이나 선택이 바뀐 직후 호출된다. 실패는 저장을 되돌리지 않는다. */
  readonly onAccountsChanged?: () => void;
}

type AccountErrorCode = "account_not_found" | "account_conflict" | "duplicate_account" | "local_not_found" | "account_mismatch";
type RefreshableEntry = CodexAuthEntry & { readonly refreshToken: string };
type CodexGrant = SubscriptionTokenGrant & { readonly refreshToken: string; readonly idToken?: string };
type RefreshOutcome = { readonly status: "ok"; readonly grant: CodexGrant } | { readonly status: "rejected" };

interface StoredPrimaryMeta {
  readonly connectionKey: string;
  readonly accountId: string;
  /** 평문 refreshToken 중복 저장 대신 외부 교체 감지용 비교 해시만 보관한다. */
  readonly refreshTokenHash: string;
  readonly shortTag: string;
  readonly generation: number;
  readonly display?: StoredCodexDisplay;
  readonly person?: StoredPersonFingerprint;
}

interface StoredAddedAccount extends RefreshableEntry {
  readonly id: string;
  readonly connectionKey: string;
  readonly shortTag: string;
  readonly generation: number;
  readonly display?: StoredCodexDisplay;
  readonly person?: StoredPersonFingerprint;
}

interface AccountsState {
  readonly present: boolean;
  readonly selectedId: string | null;
  readonly primaryEpoch: number;
  readonly primary?: StoredPrimaryMeta;
  readonly order: readonly string[];
  readonly accounts: Readonly<Record<string, StoredAddedAccount>>;
}

interface ResolvedSlot {
  readonly id: string;
  readonly primary: boolean;
  readonly origin: "fleet" | "cli";
  readonly entry: CodexAuthEntry;
  readonly connectionKey: string;
  readonly shortTag: string;
  readonly generation: number;
  readonly display?: StoredCodexDisplay;
  readonly person?: StoredPersonFingerprint;
}

type PrimaryRaw = { readonly kind: "fleet"; readonly entry: RefreshableEntry } | { readonly kind: "absent" | "signed_out" | "unavailable" };
type ReadSlotResult = { readonly status: "ok"; readonly slot: ResolvedSlot } | { readonly status: "signed_out" | "expired" | "unavailable" };
type DocSnapshot = { readonly primaryRaw: PrimaryRaw; readonly stored: AccountsState };

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const ownEntry = (doc: AuthStorageData, key: string): AuthStorageEntry | undefined => (hasOwn(doc, key) ? doc[key] : undefined);
const ownAccount = (accounts: Readonly<Record<string, StoredAddedAccount>>, id: string): StoredAddedAccount | undefined =>
  (hasOwn(accounts, id) ? accounts[id] : undefined);
const accountError = (code: AccountErrorCode): Error => new Error(code);
const nonEmpty = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const validAccountId = (value: unknown): value is string =>
  typeof value === "string" && VALID_ACCOUNT_ID.test(value) && !RESERVED_KEYS.has(value);
const nonNegInt = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);

const sha256Hex = (input: string): string => createHash("sha256").update(input).digest("hex");
const hashKey = (prefix: string, parts: readonly string[]): string => `${prefix}_${sha256Hex(JSON.stringify([prefix, ...parts])).slice(0, 32)}`;
const hashRefreshToken = (token: string): string => sha256Hex(`codex-primary-refresh:v1\0${token}`);
const slotTagSeed = (scope: string, accountId: string, person?: StoredPersonFingerprint): string =>
  JSON.stringify([scope, accountId, person?.userId ?? null, person?.sub ?? null]);

function pollInterval(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  return Math.min(60, (Number.isFinite(parsed) && parsed > 0 ? parsed : 5) + 3);
}

/** access token의 `https://api.openai.com/auth` claim에서 ChatGPT 계정 id를 꺼낸다. */
export function codexAccountIdFromToken(accessToken: string): string | undefined {
  return nonEmpty(oauthRecord(jwtPayload(accessToken)?.[CODEX_JWT_AUTH_CLAIM])?.chatgpt_account_id);
}

function tokenGrant(status: number, body: Record<string, unknown>, nowMs: number): CodexGrant {
  const accessToken = nonEmpty(body.access_token);
  const refreshToken = nonEmpty(body.refresh_token);
  const expiresIn = body.expires_in;
  if (status !== 200 || !accessToken || !refreshToken || typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new OAuthRequestError(status);
  }
  const idToken = nonEmpty(body.id_token);
  return { accessToken, refreshToken, accessExpiresAt: nowMs + expiresIn * 1000, ...(idToken ? { idToken } : {}) };
}

/** 1번 Fleet 항목이 없을 때 status·추론이 같이 보는 읽기 전용 판정. 네트워크를 부르지 않는다. */
export async function codexCliSubscriptionPresent(deps: CredentialResolverDeps, nowMs = Date.now()): Promise<boolean> {
  const credentials = await resolveCodexCredentials(deps);
  if (credentials?.accountId === undefined) return false;
  const expiresAt = jwtExpiresAt(credentials.accessToken);
  return expiresAt === undefined || expiresAt > nowMs;
}

export function parseCodexAuthEntry(entry: AuthStorageEntry | undefined): CodexAuthEntry | undefined {
  return entry !== undefined && isRefreshableOAuthEntry(entry) && nonEmpty(entry.accountId) !== undefined
    ? entry as CodexAuthEntry : undefined;
}

const toPrimaryEntry = (entry: RefreshableEntry): AuthStorageEntry => ({
  key: entry.key, type: "oauth", refreshToken: entry.refreshToken,
  accessExpiresAt: entry.accessExpiresAt, accountId: entry.accountId, version: 1,
});

function parsePrimaryMeta(value: unknown): StoredPrimaryMeta | undefined {
  const rec = oauthRecord(value);
  const connectionKey = rec ? nonEmpty(rec.connectionKey) : undefined;
  const accountId = rec ? nonEmpty(rec.accountId) : undefined;
  const refreshTokenHash = rec && isSha256Hex(rec.refreshTokenHash) ? rec.refreshTokenHash : undefined;
  const shortTag = rec && isValidShortTag(rec.shortTag) ? rec.shortTag : undefined;
  if (!rec || !connectionKey || !accountId || !refreshTokenHash || !shortTag) return undefined;
  const display = sanitizeStoredDisplay(rec.display, accountId);
  const person = sanitizeStoredPerson(rec.person);
  return {
    connectionKey, accountId, refreshTokenHash, shortTag, generation: nonNegInt(rec.generation),
    ...(display ? { display } : {}), ...(person ? { person } : {}),
  };
}

function parseAddedAccount(id: string, value: unknown): StoredAddedAccount | undefined {
  if (!validAccountId(id) || id === CODEX_PRIMARY_ACCOUNT_ID) return undefined;
  const rec = oauthRecord(value);
  const base = rec ? parseCodexAuthEntry(rec as AuthStorageEntry) : undefined;
  const connectionKey = rec ? nonEmpty(rec.connectionKey) : undefined;
  const shortTag = rec && isValidShortTag(rec.shortTag) ? rec.shortTag : undefined;
  if (!rec || !base || base.refreshToken === undefined || !connectionKey || !shortTag) return undefined;
  const display = sanitizeStoredDisplay(rec.display, base.accountId);
  const person = sanitizeStoredPerson(rec.person);
  return {
    id, key: base.key, type: "oauth", refreshToken: base.refreshToken, accessExpiresAt: base.accessExpiresAt,
    accountId: base.accountId, version: 1, connectionKey, shortTag, generation: nonNegInt(rec.generation),
    ...(display ? { display } : {}), ...(person ? { person } : {}),
  };
}

function parseStoredAccounts(raw: AuthStorageEntry | undefined): AccountsState {
  const empty = Object.create(null) as Record<string, StoredAddedAccount>;
  if (raw === undefined) return { present: false, selectedId: CODEX_PRIMARY_ACCOUNT_ID, primaryEpoch: 0, order: [], accounts: empty };
  const rec = oauthRecord(raw);
  if (!rec || rec.type !== "codex-accounts" || rec.version !== 1) {
    return { present: true, selectedId: null, primaryEpoch: 0, order: [], accounts: empty };
  }
  const accounts = Object.create(null) as Record<string, StoredAddedAccount>;
  const rawAccounts = oauthRecord(rec.accounts);
  if (rawAccounts) {
    for (const [id, entry] of Object.entries(rawAccounts)) {
      const parsed = parseAddedAccount(id, entry);
      if (parsed) accounts[id] = parsed;
    }
  }
  const order: string[] = [];
  const seen = new Set<string>();
  const addOrder = (id: unknown) => {
    if (typeof id === "string" && hasOwn(accounts, id) && !seen.has(id)) { seen.add(id); order.push(id); }
  };
  if (Array.isArray(rec.order)) rec.order.forEach(addOrder);
  Object.keys(accounts).forEach(addOrder);
  const primary = parsePrimaryMeta(rec.primary);
  const selectedId = rec.selectedId === null ? null : validAccountId(rec.selectedId) ? rec.selectedId : null;
  return { present: true, selectedId, primaryEpoch: nonNegInt(rec.primaryEpoch), ...(primary ? { primary } : {}), order, accounts };
}

function buildAccountsEntry(
  stored: AccountsState,
  patch: {
    readonly selectedId?: string | null;
    readonly primaryEpoch?: number;
    readonly primary?: StoredPrimaryMeta | undefined;
    readonly order?: readonly string[];
    readonly accounts?: Readonly<Record<string, StoredAddedAccount>>;
  } = {},
): AuthStorageEntry {
  const primary = "primary" in patch ? patch.primary : stored.primary;
  return {
    key: "", type: "codex-accounts", version: 1,
    selectedId: patch.selectedId !== undefined ? patch.selectedId : stored.selectedId,
    primaryEpoch: patch.primaryEpoch ?? stored.primaryEpoch,
    ...(primary !== undefined ? { primary } : {}),
    order: [...(patch.order ?? stored.order)],
    accounts: { ...(patch.accounts ?? stored.accounts) },
  };
}

function classifyPrimary(raw: AuthStorageEntry | undefined): PrimaryRaw {
  if (raw === undefined) return { kind: "absent" };
  if (isSubscriptionSignedOutEntry(raw)) return { kind: "signed_out" };
  const parsed = parseCodexAuthEntry(raw);
  return parsed?.refreshToken !== undefined ? { kind: "fleet", entry: parsed as RefreshableEntry } : { kind: "unavailable" };
}

function parseSnapshot(doc: AuthStorageData): DocSnapshot {
  return {
    primaryRaw: classifyPrimary(ownEntry(doc, CODEX_AUTH_PROVIDER_ID)),
    stored: parseStoredAccounts(ownEntry(doc, CODEX_ACCOUNTS_STORE_ID)),
  };
}

function resolveAddedSlot(account: StoredAddedAccount): ResolvedSlot {
  const claims = extractCodexClaims({ accessToken: account.key, accountId: account.accountId });
  const display = mergeCodexDisplay(account.display, claims.display, account.accountId);
  const person = mergePersonFingerprint(account.person, claims.person);
  return {
    id: account.id, primary: false, origin: "fleet", entry: toPrimaryEntry(account) as CodexAuthEntry,
    connectionKey: account.connectionKey, shortTag: account.shortTag, generation: account.generation,
    ...(display ? { display } : {}), ...(person ? { person } : {}),
  };
}

function addedSlotsOf(stored: AccountsState): ResolvedSlot[] {
  return stored.order.flatMap((id) => {
    const account = ownAccount(stored.accounts, id);
    return account ? [resolveAddedSlot(account)] : [];
  });
}

function resolveFleetPrimary(entry: RefreshableEntry, stored: AccountsState): ResolvedSlot {
  const claims = extractCodexClaims({ accessToken: entry.key, accountId: entry.accountId });
  const meta = stored.primary;
  if (meta && meta.accountId === entry.accountId && meta.refreshTokenHash === hashRefreshToken(entry.refreshToken)) {
    const display = mergeCodexDisplay(meta.display, claims.display, entry.accountId);
    const person = mergePersonFingerprint(meta.person, claims.person);
    return {
      id: CODEX_PRIMARY_ACCOUNT_ID, primary: true, origin: "fleet", entry,
      connectionKey: meta.connectionKey, shortTag: meta.shortTag, generation: meta.generation,
      ...(display ? { display } : {}), ...(person ? { person } : {}),
    };
  }
  return {
    id: CODEX_PRIMARY_ACCOUNT_ID, primary: true, origin: "fleet", entry,
    connectionKey: hashKey("legacy", [String(stored.primaryEpoch), entry.accountId, entry.refreshToken]),
    shortTag: deriveShortTag(slotTagSeed(CODEX_PRIMARY_ACCOUNT_ID, entry.accountId, claims.person)),
    generation: 0, ...(claims.display ? { display: claims.display } : {}), ...(claims.person ? { person: claims.person } : {}),
  };
}

/** 로컬 탐색 등 잠금 밖의 읽기 사이에 다른 1번으로 바뀌면 새 연결을 대신 변경하지 않는다. */
function requireSamePrimary(before: DocSnapshot, after: DocSnapshot): void {
  if (before.stored.primaryEpoch !== after.stored.primaryEpoch || before.primaryRaw.kind !== after.primaryRaw.kind) {
    throw accountError("account_conflict");
  }
  if (before.primaryRaw.kind === "fleet" && after.primaryRaw.kind === "fleet"
    && resolveFleetPrimary(before.primaryRaw.entry, before.stored).connectionKey !== resolveFleetPrimary(after.primaryRaw.entry, after.stored).connectionKey) {
    throw accountError("account_conflict");
  }
}

function resolveCliPrimary(
  credentials: CodexCredentials | null,
  stored: AccountsState,
  nowMs: number,
  cliRejected?: ReadonlySet<string>,
): ResolvedSlot | undefined {
  if (credentials?.accountId === undefined || cliRejected?.has(credentials.accessToken)) return undefined;
  const expiresAt = jwtExpiresAt(credentials.accessToken);
  if (expiresAt !== undefined && expiresAt <= nowMs) return undefined;
  const claims = extractCodexClaims({
    accessToken: credentials.accessToken, ...(credentials.idToken ? { idToken: credentials.idToken } : {}), accountId: credentials.accountId,
  });
  const candidate: CodexAccountIdentity = { accountId: credentials.accountId, ...(claims.person ? { person: claims.person } : {}) };
  if (hasDuplicate(candidate, addedSlotsOf(stored))) return undefined;
  return {
    id: CODEX_PRIMARY_ACCOUNT_ID, primary: true, origin: "cli",
    entry: { key: credentials.accessToken, type: "oauth", accessExpiresAt: expiresAt ?? Number.MAX_SAFE_INTEGER, accountId: credentials.accountId, version: 1 },
    connectionKey: hashKey("cli", [String(stored.primaryEpoch), credentials.accountId, credentials.accessToken]),
    shortTag: deriveShortTag(slotTagSeed("cli", credentials.accountId, claims.person)),
    generation: 0, ...(claims.display ? { display: claims.display } : {}), ...(claims.person ? { person: claims.person } : {}),
  };
}

const hasDuplicate = (candidate: CodexAccountIdentity, slots: readonly ResolvedSlot[], excludeId?: string): boolean =>
  slots.some((slot) => slot.id !== excludeId
    && isDuplicateCodexAccount(candidate, { accountId: slot.entry.accountId, ...(slot.person ? { person: slot.person } : {}) }));

function usedTagsOf(primarySlot: ResolvedSlot | undefined, stored: AccountsState, excludeId?: string): Set<string> {
  const used = new Set<string>();
  if (primarySlot && excludeId !== CODEX_PRIMARY_ACCOUNT_ID) used.add(primarySlot.shortTag);
  for (const id of stored.order) {
    if (id === excludeId) continue;
    const account = ownAccount(stored.accounts, id);
    if (account) used.add(account.shortTag);
  }
  return used;
}

function toAccountRow(slot: ResolvedSlot, usedTags: Set<string>): CodexAccountRow {
  const shortTag = isValidShortTag(slot.shortTag) && !usedTags.has(slot.shortTag)
    ? slot.shortTag : allocateShortTag(slotTagSeed(slot.id, slot.entry.accountId, slot.person), usedTags);
  usedTags.add(shortTag);
  return {
    id: slot.id, primary: slot.primary, shortTag, connectionKey: slot.connectionKey,
    ...(slot.display?.email ? { email: slot.display.email } : {}),
    ...(slot.display?.workspace ? { workspace: slot.display.workspace } : {}),
  };
}

async function readAuthDocument(authService: Pick<AuthService, "getEntry" | "readDocument">): Promise<AuthStorageData> {
  if (authService.readDocument) return authService.readDocument();
  const doc: AuthStorageData = {};
  const primary = await authService.getEntry(CODEX_AUTH_PROVIDER_ID);
  if (primary !== undefined) doc[CODEX_AUTH_PROVIDER_ID] = primary;
  const accounts = await authService.getEntry(CODEX_ACCOUNTS_STORE_ID);
  if (accounts !== undefined) doc[CODEX_ACCOUNTS_STORE_ID] = accounts;
  return doc;
}

async function transactAuth(authService: AuthService, mutate: (doc: AuthStorageData) => AuthStorageData | undefined): Promise<boolean> {
  // 이전 읽기 전용 어댑터는 허용하되 두 번의 독립 쓰기로 연결·선택을 분리하지 않는다.
  if (!authService.updateDocument) throw accountError("account_conflict");
  return authService.updateDocument(mutate);
}

/** CLI `fleet gateway status`용 읽기 전용 존재 판정. 현재 선택된 계정만 단일 읽기로 확인한다. */
export async function codexSubscriptionPresent(
  authService: Pick<AuthService, "getEntry" | "readDocument">,
  cliDeps?: CredentialResolverDeps,
  nowMs = Date.now(),
): Promise<boolean> {
  const { primaryRaw, stored } = parseSnapshot(await readAuthDocument(authService));
  if (stored.selectedId === null) return false;
  if (stored.selectedId !== CODEX_PRIMARY_ACCOUNT_ID) return ownAccount(stored.accounts, stored.selectedId) !== undefined;
  if (primaryRaw.kind === "fleet") return true;
  if (primaryRaw.kind !== "absent" || cliDeps === undefined) return false;
  return resolveCliPrimary(await resolveCodexCredentials(cliDeps), stored, nowMs) !== undefined;
}

/** Codex(ChatGPT 구독) Console 다계정 로그인·선택·갱신·해제. 1번만 CLI 폴백을 소유하고 추가는 명시 로그인 전용이다. */
export function createCodexOAuth(deps: CodexOAuthDeps) {
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetch ?? fetch;
  const cli = deps.cliCredentials;
  const sessions = createLoginSessions({ now });

  let disposed = false;
  // 재시작 뒤에도 이전 프로세스 revision보다 큰 값으로 시작해 화면이 새 스냅샷을 무시하지 않게 한다.
  let revision = Math.max(1, Math.trunc(now()));
  let lastObservedFingerprint: string | undefined;
  let explicitPrimarySignOut = false;

  const slotGenerations = new Map<string, number>();
  const slotControllers = new Map<string, AbortController>();
  const inFlight = new Map<string, Promise<ReadSlotResult>>();
  const refreshFailures = new Map<string, number>();
  const cliRejected = new Set<string>();
  const refreshKey = (slot: ResolvedSlot, token: string) => `${slot.id}\0${slot.connectionKey}\0${hashRefreshToken(token)}`;

  const slotGen = (id: string) => slotGenerations.get(id) ?? 0;
  const slotController = (id: string) => {
    let controller = slotControllers.get(id);
    if (!controller) { controller = new AbortController(); slotControllers.set(id, controller); }
    return controller;
  };
  const resetSlot = (id: string) => {
    slotGenerations.set(id, slotGen(id) + 1);
    slotControllers.get(id)?.abort();
    slotControllers.set(id, new AbortController());
    for (const key of inFlight.keys()) if (key.startsWith(`${id}\0`)) inFlight.delete(key);
    for (const key of refreshFailures.keys()) if (key.startsWith(`${id}\0`)) refreshFailures.delete(key);
  };
  const advanceRevision = () => { revision = Math.max(revision + 1, Math.trunc(now())); lastObservedFingerprint = undefined; };
  const notifyChanged = () => { try { deps.onAccountsChanged?.(); } catch { /* ignore */ } };
  const notifyNotConnected = () => { try { deps.onQuota?.({ status: "not_connected" }); } catch { /* ignore */ } };

  const readSnapshot = async (): Promise<DocSnapshot> => parseSnapshot(await readAuthDocument(deps.authService));
  const readSnapshotSafe = async (): Promise<DocSnapshot | null> => { try { return await readSnapshot(); } catch { return null; } };
  const readCliSafe = async (): Promise<CodexCredentials | null> => {
    if (cli === undefined || explicitPrimarySignOut) return null;
    try { return await resolveCodexCredentials(cli); } catch { return null; }
  };

  /** 1번 슬롯의 현재 연결(Fleet 또는 읽기 전용 CLI)을 단일 스냅샷과 함께 해석한다. */
  async function resolvePrimaryLive(initial: DocSnapshot, strictRead: boolean): Promise<{ readonly snap: DocSnapshot; readonly slot?: ResolvedSlot }> {
    if (initial.primaryRaw.kind === "fleet") return { snap: initial, slot: resolveFleetPrimary(initial.primaryRaw.entry, initial.stored) };
    if (initial.primaryRaw.kind !== "absent" || explicitPrimarySignOut || cli === undefined) return { snap: initial };
    const cliGen = slotGen(CODEX_PRIMARY_ACCOUNT_ID);
    const cliSignal = slotController(CODEX_PRIMARY_ACCOUNT_ID).signal;
    const cliCreds = await readCliSafe();
    const after = strictRead ? await readSnapshot() : await readSnapshotSafe();
    if (!after) return { snap: { primaryRaw: { kind: "unavailable" }, stored: initial.stored } };
    if (after.primaryRaw.kind === "fleet") return { snap: after, slot: resolveFleetPrimary(after.primaryRaw.entry, after.stored) };
    if (after.primaryRaw.kind !== "absent" || explicitPrimarySignOut || cliSignal.aborted || cliGen !== slotGen(CODEX_PRIMARY_ACCOUNT_ID)) {
      return { snap: after };
    }
    return { snap: after, slot: resolveCliPrimary(cliCreds, after.stored, now(), cliRejected) };
  }

  async function loadStoredSlot(id: string): Promise<ReadSlotResult> {
    const snap = await readSnapshotSafe();
    if (!snap) return { status: "unavailable" };
    if (id === CODEX_PRIMARY_ACCOUNT_ID) {
      if (snap.primaryRaw.kind === "unavailable") return { status: "unavailable" };
      return snap.primaryRaw.kind === "fleet"
        ? { status: "ok", slot: resolveFleetPrimary(snap.primaryRaw.entry, snap.stored) }
        : { status: "signed_out" };
    }
    const added = ownAccount(snap.stored.accounts, id);
    return added ? { status: "ok", slot: resolveAddedSlot(added) } : { status: "signed_out" };
  }

  async function exchange(code: string, verifier: string, signal: AbortSignal): Promise<Extract<DevicePollResult, { state: "authorized" }>> {
    const { status, body } = await requestOAuthJson(fetchImpl, CODEX_OAUTH_TOKEN_URL, {
      method: "POST", headers: FORM_HEADERS, signal,
      body: new URLSearchParams({
        grant_type: "authorization_code", client_id: CODEX_OAUTH_CLIENT_ID,
        code, code_verifier: verifier, redirect_uri: CODEX_DEVICE_REDIRECT_URI,
      }),
    });
    const grant = tokenGrant(status, body, now());
    const accountId = codexAccountIdFromToken(grant.accessToken);
    if (!accountId) throw new OAuthRequestError(status);
    return { state: "authorized", ...grant, accountId };
  }

  async function refreshTokens(entry: RefreshableEntry, signal: AbortSignal): Promise<RefreshOutcome> {
    const { status, body } = await requestOAuthJson(fetchImpl, CODEX_OAUTH_TOKEN_URL, {
      method: "POST", headers: FORM_HEADERS, signal,
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: entry.refreshToken, client_id: CODEX_OAUTH_CLIENT_ID }),
    });
    if (status === 400 || status === 401) return { status: "rejected" };
    const grant = tokenGrant(status, body, now());
    const refreshedId = codexAccountIdFromToken(grant.accessToken);
    return refreshedId !== undefined && refreshedId !== entry.accountId ? { status: "rejected" } : { status: "ok", grant };
  }

  const deviceFlow: Omit<LoginFlow, "authorized"> = {
    async start(signal): Promise<DeviceAuthorization> {
      const { status, body } = await requestOAuthJson(fetchImpl, CODEX_DEVICE_USERCODE_URL, {
        method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ client_id: CODEX_OAUTH_CLIENT_ID }), signal,
      });
      const deviceCode = nonEmpty(body.device_auth_id);
      const userCode = nonEmpty(body.user_code);
      if (status !== 200 || !deviceCode || !userCode) throw new OAuthRequestError(status);
      return { deviceCode, userCode, verificationUri: CODEX_DEVICE_VERIFICATION_URL, expiresAt: now() + CODEX_DEVICE_LIFETIME_MS, interval: pollInterval(body.interval) };
    },
    async pollOnce(authorization, signal): Promise<DevicePollResult> {
      if (authorization.expiresAt <= now()) return { state: "expired" };
      const { status, body } = await requestOAuthJson(fetchImpl, CODEX_DEVICE_TOKEN_URL, {
        method: "POST", headers: JSON_HEADERS, signal,
        body: JSON.stringify({ device_auth_id: authorization.deviceCode, user_code: authorization.userCode }),
      });
      if (status === 403 || status === 404) return { state: "pending" };
      const code = nonEmpty(body.authorization_code);
      const verifier = nonEmpty(body.code_verifier);
      if (status !== 200 || !code || !verifier) throw new OAuthRequestError(status);
      return exchange(code, verifier, signal);
    },
  };

  async function movedOn(slot: ResolvedSlot, usedRefreshToken: string): Promise<ReadSlotResult | undefined> {
    const current = await loadStoredSlot(slot.id);
    if (current.status !== "ok") return current;
    if (current.slot.connectionKey !== slot.connectionKey) return { status: "signed_out" };
    return current.slot.entry.refreshToken !== usedRefreshToken ? current : undefined;
  }

  function refreshOnce(slot: ResolvedSlot, entry: RefreshableEntry, capturedEpoch: number): Promise<ReadSlotResult> {
    const flightKey = refreshKey(slot, entry.refreshToken);
    const pending = inFlight.get(flightKey);
    if (pending) return pending;
    const gen = slotGen(slot.id);
    const signal = slotController(slot.id).signal;
    const task = (async (): Promise<ReadSlotResult> => {
      let outcome: RefreshOutcome;
      try { outcome = await refreshTokens(entry, signal); } catch {
        if (gen === slotGen(slot.id)) refreshFailures.set(flightKey, now() + REFRESH_FAILURE_BACKOFF_MS);
        return await movedOn(slot, entry.refreshToken) ?? { status: "unavailable" };
      }
      if (disposed || gen !== slotGen(slot.id) || signal.aborted) {
        const cur = await loadStoredSlot(slot.id);
        return cur.status === "ok" && cur.slot.connectionKey !== slot.connectionKey ? { status: "signed_out" } : cur;
      }
      if (outcome.status === "rejected") {
        refreshFailures.set(flightKey, Infinity);
        return await movedOn(slot, entry.refreshToken) ?? { status: "expired" };
      }
      const { grant } = outcome;
      const claims = extractCodexClaims({ accessToken: grant.accessToken, ...(grant.idToken ? { idToken: grant.idToken } : {}), accountId: entry.accountId });
      if ((slot.person?.userId && claims.person?.userId && slot.person.userId !== claims.person.userId)
        || (slot.person?.sub && claims.person?.sub && slot.person.sub !== claims.person.sub)) {
        refreshFailures.set(flightKey, Infinity);
        return await movedOn(slot, entry.refreshToken) ?? { status: "expired" };
      }
      let displayChanged = false;
      try {
        const written = await transactAuth(deps.authService, (doc) => {
          const stored = parseStoredAccounts(ownEntry(doc, CODEX_ACCOUNTS_STORE_ID));
          const nextRefresh = grant.refreshToken;
          if (slot.id === CODEX_PRIMARY_ACCOUNT_ID) {
            const primary = classifyPrimary(ownEntry(doc, CODEX_AUTH_PROVIDER_ID));
            if (primary.kind !== "fleet" || stored.primaryEpoch !== capturedEpoch) return undefined;
            const cur = primary.entry;
            // 구버전이 1번만 다시 썼다면 이전 메타를 승계하지 않고 현재의 연결을 비교한다.
            const live = resolveFleetPrimary(cur, stored);
            if (cur.refreshToken !== entry.refreshToken || live.connectionKey !== slot.connectionKey) return undefined;
            const prevDisplay = live.display;
            const display = mergeCodexDisplay(prevDisplay, claims.display, cur.accountId);
            const person = mergePersonFingerprint(live.person, claims.person);
            if (JSON.stringify(prevDisplay ?? null) !== JSON.stringify(display ?? null)) displayChanged = true;
            return {
              ...doc,
              [CODEX_AUTH_PROVIDER_ID]: toPrimaryEntry({ ...cur, key: grant.accessToken, refreshToken: nextRefresh, accessExpiresAt: grant.accessExpiresAt }),
              [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
                primary: {
                  connectionKey: slot.connectionKey, accountId: cur.accountId, refreshTokenHash: hashRefreshToken(nextRefresh),
                  shortTag: live.shortTag, generation: live.generation,
                  ...(display ? { display } : {}), ...(person ? { person } : {}),
                },
              }),
            };
          }
          const cur = ownAccount(stored.accounts, slot.id);
          if (!cur || cur.accountId !== entry.accountId || cur.refreshToken !== entry.refreshToken
            || cur.connectionKey !== slot.connectionKey || cur.generation !== slot.generation) return undefined;
          const display = mergeCodexDisplay(cur.display, claims.display, cur.accountId);
          const person = mergePersonFingerprint(cur.person, claims.person);
          if (JSON.stringify(cur.display ?? null) !== JSON.stringify(display ?? null)) displayChanged = true;
          return {
            ...doc,
            [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
              accounts: {
                ...stored.accounts,
                [slot.id]: {
                  ...cur, key: grant.accessToken, refreshToken: nextRefresh, accessExpiresAt: grant.accessExpiresAt,
                  ...(display ? { display } : {}), ...(person ? { person } : {}),
                },
              },
            }),
          };
        });
        if (!written) return await movedOn(slot, entry.refreshToken) ?? { status: "unavailable" };
        refreshFailures.delete(flightKey);
      } catch {
        return await movedOn(slot, entry.refreshToken) ?? { status: "unavailable" };
      }
      if (displayChanged) { advanceRevision(); notifyChanged(); }
      const current = await loadStoredSlot(slot.id);
      return current.status === "ok" && current.slot.connectionKey !== slot.connectionKey ? { status: "signed_out" } : current;
    })().finally(() => { if (inFlight.get(flightKey) === task) inFlight.delete(flightKey); });
    inFlight.set(flightKey, task);
    return task;
  }

  async function finishSlot(slot: ResolvedSlot, capturedEpoch: number, options: { readonly force?: boolean; readonly failedKey?: string }): Promise<ReadSlotResult> {
    const { entry } = slot;
    const force = options.force === true && (options.failedKey === undefined || options.failedKey === entry.key);
    const usable = entry.accessExpiresAt > now();
    if (slot.origin === "cli" || entry.refreshToken === undefined) return !force && usable ? { status: "ok", slot } : { status: "expired" };
    if (!force && entry.accessExpiresAt - now() > SUBSCRIPTION_REFRESH_WINDOW_MS) return { status: "ok", slot };
    const retryAt = refreshFailures.get(refreshKey(slot, entry.refreshToken)) ?? 0;
    if (retryAt > now()) return !force && usable ? { status: "ok", slot } : { status: retryAt === Infinity ? "expired" : "unavailable" };
    let refreshed: ReadSlotResult;
    try { refreshed = await refreshOnce(slot, entry as RefreshableEntry, capturedEpoch); } catch { refreshed = { status: "unavailable" }; }
    if (refreshed.status === "signed_out") return refreshed;
    return refreshed.status !== "ok" && !force && usable ? { status: "ok", slot } : refreshed;
  }

  async function readSlot(options: { readonly pin?: CodexAccountPin; readonly force?: boolean; readonly failedKey?: string } = {}): Promise<ReadSlotResult> {
    if (disposed) return { status: "unavailable" };
    const snap = await readSnapshotSafe();
    if (disposed || !snap) return { status: "unavailable" };
    const targetId = options.pin ? options.pin.id : snap.stored.selectedId;
    if (targetId === null) return { status: "signed_out" };
    if (targetId === CODEX_PRIMARY_ACCOUNT_ID) {
      if (snap.primaryRaw.kind === "unavailable") return { status: "unavailable" };
      if (snap.primaryRaw.kind === "signed_out") return { status: "signed_out" };
      const { snap: latest, slot } = await resolvePrimaryLive(snap, false);
      if (disposed) return { status: "unavailable" };
      if (!slot) return latest.primaryRaw.kind === "unavailable" ? { status: "unavailable" } : { status: "signed_out" };
      if (options.pin && slot.connectionKey !== options.pin.connectionKey) return { status: "signed_out" };
      return finishSlot(slot, latest.stored.primaryEpoch, options);
    }
    const added = ownAccount(snap.stored.accounts, targetId);
    if (!added) return { status: "signed_out" };
    const slot = resolveAddedSlot(added);
    return options.pin && slot.connectionKey !== options.pin.connectionKey ? { status: "signed_out" } : finishSlot(slot, snap.stored.primaryEpoch, options);
  }

  async function listAccounts(): Promise<CodexAccountsSnapshot> {
    const startRev = revision;
    // 저장소 일시 오류는 빈 목록으로 위장하지 않고 호출자(QuotaService)로 전파한다.
    const { snap, slot: primarySlot } = await resolvePrimaryLive(await readSnapshot(), true);
    const usedTags = new Set<string>();
    const rows: CodexAccountRow[] = [];
    if (primarySlot) rows.push(toAccountRow(primarySlot, usedTags));
    for (const slot of addedSlotsOf(snap.stored)) rows.push(toAccountRow(slot, usedTags));
    const selectedId = snap.stored.selectedId !== null && rows.some((row) => row.id === snap.stored.selectedId) ? snap.stored.selectedId : null;
    const fingerprint = JSON.stringify({ selectedId, rows });
    if (revision === startRev) {
      if (lastObservedFingerprint !== undefined && lastObservedFingerprint !== fingerprint) {
        revision = Math.max(revision + 1, Math.trunc(now()));
      }
      lastObservedFingerprint = fingerprint;
      return { revision, selectedId, rows };
    }
    return { revision: startRev, selectedId, rows };
  }

  async function readSelectedPin(): Promise<CodexAccountPin | null> {
    if (disposed) return null;
    const snap = await readSnapshotSafe();
    if (disposed || !snap || snap.stored.selectedId === null) return null;
    if (snap.stored.selectedId !== CODEX_PRIMARY_ACCOUNT_ID) {
      const added = ownAccount(snap.stored.accounts, snap.stored.selectedId);
      return added ? { id: added.id, connectionKey: added.connectionKey } : null;
    }
    const { snap: latest, slot } = await resolvePrimaryLive(snap, false);
    if (disposed || latest.stored.selectedId !== CODEX_PRIMARY_ACCOUNT_ID || !slot) return null;
    return { id: slot.id, connectionKey: slot.connectionKey };
  }

  const read = async (options: { readonly pin?: CodexAccountPin; readonly force?: boolean; readonly failedKey?: string } = {}): Promise<SubscriptionAuthResult<CodexAuthEntry>> => {
    const result = await readSlot(options);
    return result.status === "ok" ? { status: "ok", entry: result.slot.entry, origin: result.slot.origin } : result;
  };

  const readSubscription = async (pin?: CodexAccountPin): Promise<{ readonly accessToken: string; readonly accountId: string } | null> => {
    const result = await readSlot(pin ? { pin } : {});
    return result.status === "ok" ? { accessToken: result.slot.entry.key, accountId: result.slot.entry.accountId } : null;
  };

  async function fetchUsage(pin?: CodexAccountPin): Promise<ProviderResult> {
    const auth = await readSlot(pin ? { pin } : {});
    if (auth.status !== "ok") {
      if (auth.status === "signed_out") return { status: "not_connected" };
      if (auth.status === "expired") return { status: "expired" };
      throw new Error("The saved Codex sign-in could not be used. Try again later or sign in again in Console.");
    }
    const result = await fetchCodexUsage({ accessToken: auth.slot.entry.key, accountId: auth.slot.entry.accountId }, { fetch: fetchImpl, now });
    if (result.status !== "expired") return result;
    if (auth.slot.origin === "cli") {
      cliRejected.add(auth.slot.entry.key);
      advanceRevision();
      notifyChanged();
      return { status: "not_connected" };
    }
    const retried = await readSlot({ pin: pin ?? { id: auth.slot.id, connectionKey: auth.slot.connectionKey }, force: true, failedKey: auth.slot.entry.key });
    if (retried.status === "signed_out") return { status: "not_connected" };
    if (retried.status !== "ok" || retried.slot.entry.key === auth.slot.entry.key) return { status: "expired" };
    return fetchCodexUsage({ accessToken: retried.slot.entry.key, accountId: retried.slot.entry.accountId }, { fetch: fetchImpl, now });
  }

  const isLegacyAmbiguous = (stored: AccountsState, primaryConnected: boolean): boolean =>
    (stored.selectedId !== null && stored.selectedId !== CODEX_PRIMARY_ACCOUNT_ID)
    || (stored.selectedId === null && (stored.order.length > 0 || primaryConnected))
    || (stored.selectedId === CODEX_PRIMARY_ACCOUNT_ID && !primaryConnected && stored.order.length > 0);

  async function start(intent?: CodexLoginIntent): Promise<LoginStart> {
    if (disposed) throw new Error("Sign-in service closed");
    const legacy = intent === undefined;
    let resolvedIntent: CodexLoginIntent;
    let resolvedReauth: { readonly id: string; readonly origin: "fleet" | "cli"; readonly connectionKey: string; readonly accountId: string; readonly person?: StoredPersonFingerprint } | undefined;

    if (legacy) {
      const { snap: latest, slot: primarySlot } = await resolvePrimaryLive(await readSnapshot(), true);
      if (isLegacyAmbiguous(latest.stored, primarySlot !== undefined)) throw accountError("account_conflict");
      if (primarySlot !== undefined) {
        resolvedIntent = { mode: "reauth", id: CODEX_PRIMARY_ACCOUNT_ID };
        resolvedReauth = { id: primarySlot.id, origin: primarySlot.origin, connectionKey: primarySlot.connectionKey, accountId: primarySlot.entry.accountId, ...(primarySlot.person ? { person: primarySlot.person } : {}) };
      } else {
        resolvedIntent = { mode: "primary" };
      }
    } else if (intent.mode === "primary") {
      const { slot: primarySlot } = await resolvePrimaryLive(await readSnapshot(), true);
      // 새 명시적 primary 모드는 이미 연결된 1번을 덮어쓰지 않는다(재인증은 reauth).
      if (primarySlot !== undefined) throw accountError("account_conflict");
      resolvedIntent = intent;
    } else if (intent.mode === "add") {
      resolvedIntent = intent;
    } else if (intent.mode === "reauth") {
      if (!validAccountId(intent.id)) throw accountError("account_not_found");
      const snap = await readSnapshot();
      const slot = intent.id === CODEX_PRIMARY_ACCOUNT_ID
        ? (await resolvePrimaryLive(snap, true)).slot
        : (() => { const added = ownAccount(snap.stored.accounts, intent.id); return added ? resolveAddedSlot(added) : undefined; })();
      if (!slot) throw accountError("account_not_found");
      resolvedReauth = { id: slot.id, origin: slot.origin, connectionKey: slot.connectionKey, accountId: slot.entry.accountId, ...(slot.person ? { person: slot.person } : {}) };
      resolvedIntent = intent;
    } else {
      throw accountError("account_conflict");
    }

    const finalIntent = resolvedIntent;
    const reauthTarget = resolvedReauth;
    const sessionKey = finalIntent.mode === "reauth" ? `codex:reauth:${finalIntent.id}` : `codex:${finalIntent.mode}`;
    const targetSlotId = finalIntent.mode === "primary" ? CODEX_PRIMARY_ACCOUNT_ID : finalIntent.mode === "reauth" ? finalIntent.id : undefined;
    const capturedTargetGen = targetSlotId !== undefined ? slotGen(targetSlotId) : undefined;

    return sessions.start(sessionKey, {
      ...deviceFlow,
      async authorized(token, signal): Promise<LoginStatus> {
        if (!token.refreshToken || !token.accountId || token.accessExpiresAt === undefined) throw new OAuthRequestError();
        signal.throwIfAborted();
        const entry: RefreshableEntry = { key: token.accessToken, type: "oauth", refreshToken: token.refreshToken, accessExpiresAt: token.accessExpiresAt, accountId: token.accountId, version: 1 };
        const claims = extractCodexClaims({ accessToken: token.accessToken, ...(token.idToken ? { idToken: token.idToken } : {}), accountId: token.accountId });
        const candidate: CodexAccountIdentity = { accountId: token.accountId, ...(claims.person ? { person: claims.person } : {}) };

        if (finalIntent.mode === "reauth" && reauthTarget && !matchesCodexReauthTarget(candidate, { accountId: reauthTarget.accountId, ...(reauthTarget.person ? { person: reauthTarget.person } : {}) })) {
          return { state: "failed", code: "account_mismatch" };
        }
        let cliSnapshot: CodexCredentials | null = null;
        if (cli !== undefined && !explicitPrimarySignOut) {
          const pre = await readSnapshotSafe();
          if (pre?.primaryRaw.kind === "absent") cliSnapshot = await readCliSafe();
        }

        let outcome: LoginStatus = { state: "signed_in" };
        const written = await transactAuth(deps.authService, (doc) => {
          // 트랜잭션 안에서 취소·세대·모호성·연결 상태를 최종 재검사한다.
          if (disposed || signal.aborted || (targetSlotId !== undefined && capturedTargetGen !== slotGen(targetSlotId))) {
            outcome = { state: "cancelled" };
            return undefined;
          }
          const { primaryRaw, stored } = parseSnapshot(doc);
          const primaryFleet = primaryRaw.kind === "fleet" ? resolveFleetPrimary(primaryRaw.entry, stored) : undefined;
          const primaryCli = primaryRaw.kind === "absent" && !explicitPrimarySignOut ? resolveCliPrimary(cliSnapshot, stored, now(), cliRejected) : undefined;
          const activePrimary = primaryFleet ?? primaryCli;
          const addedSlots = addedSlotsOf(stored);
          const allSlots = activePrimary ? [activePrimary, ...addedSlots] : addedSlots;

          if (finalIntent.mode === "primary") {
            if (legacy && isLegacyAmbiguous(stored, activePrimary !== undefined)) { outcome = { state: "failed" }; return undefined; }
            if (hasDuplicate(candidate, allSlots)) { outcome = { state: "failed", code: "duplicate_account" }; return undefined; }
            if (activePrimary !== undefined) { outcome = { state: "failed" }; return undefined; }
            const connectionKey = randomUUID();
            const shortTag = allocateShortTag(slotTagSeed(`${CODEX_PRIMARY_ACCOUNT_ID}:${connectionKey}`, entry.accountId, claims.person), usedTagsOf(undefined, stored, CODEX_PRIMARY_ACCOUNT_ID));
            const nextSelectedId = stored.selectedId === null && stored.order.length === 0 ? CODEX_PRIMARY_ACCOUNT_ID : stored.selectedId;
            return {
              ...doc,
              [CODEX_AUTH_PROVIDER_ID]: toPrimaryEntry(entry),
              [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
                selectedId: nextSelectedId, primaryEpoch: stored.primaryEpoch + 1,
                primary: {
                  connectionKey, accountId: entry.accountId, refreshTokenHash: hashRefreshToken(entry.refreshToken), shortTag,
                  generation: (stored.primary?.generation ?? 0) + 1,
                  ...(claims.display ? { display: claims.display } : {}), ...(claims.person ? { person: claims.person } : {}),
                },
              }),
            };
          }

          if (finalIntent.mode === "add") {
            if (hasDuplicate(candidate, allSlots)) { outcome = { state: "failed", code: "duplicate_account" }; return undefined; }
            const id = `acc_${randomUUID().replaceAll("-", "")}`;
            const connectionKey = randomUUID();
            const shortTag = allocateShortTag(slotTagSeed(`${id}:${connectionKey}`, entry.accountId, claims.person), usedTagsOf(activePrimary, stored));
            const nextSelectedId = stored.selectedId === CODEX_PRIMARY_ACCOUNT_ID && !activePrimary ? null : stored.selectedId;
            return {
              ...doc,
              [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
                selectedId: nextSelectedId, order: [...stored.order, id],
                accounts: {
                  ...stored.accounts,
                  [id]: { id, ...entry, connectionKey, shortTag, generation: 1, ...(claims.display ? { display: claims.display } : {}), ...(claims.person ? { person: claims.person } : {}) },
                },
              }),
            };
          }

          if (!reauthTarget) { outcome = { state: "cancelled" }; return undefined; }
          if (reauthTarget.id === CODEX_PRIMARY_ACCOUNT_ID) {
            if (legacy && isLegacyAmbiguous(stored, activePrimary !== undefined)) { outcome = { state: "failed" }; return undefined; }
            if (activePrimary?.connectionKey !== reauthTarget.connectionKey) { outcome = { state: "cancelled" }; return undefined; }
            if (!matchesCodexReauthTarget(candidate, { accountId: activePrimary.entry.accountId, ...(activePrimary.person ? { person: activePrimary.person } : {}) })) {
              outcome = { state: "failed", code: "account_mismatch" };
              return undefined;
            }
            if (hasDuplicate(candidate, addedSlots)) { outcome = { state: "failed", code: "duplicate_account" }; return undefined; }
            const used = usedTagsOf(undefined, stored, CODEX_PRIMARY_ACCOUNT_ID);
            const connectionKey = randomUUID();
            const shortTag = isValidShortTag(activePrimary.shortTag) && !used.has(activePrimary.shortTag)
              ? activePrimary.shortTag : allocateShortTag(slotTagSeed(`${CODEX_PRIMARY_ACCOUNT_ID}:${connectionKey}`, entry.accountId, claims.person), used);
            const display = mergeCodexDisplay(activePrimary.display, claims.display, entry.accountId);
            const person = mergePersonFingerprint(activePrimary.person, claims.person);
            return {
              ...doc,
              [CODEX_AUTH_PROVIDER_ID]: toPrimaryEntry(entry),
              [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
                primaryEpoch: stored.primaryEpoch + 1,
                primary: {
                  connectionKey, accountId: entry.accountId, refreshTokenHash: hashRefreshToken(entry.refreshToken), shortTag,
                  generation: (stored.primary?.generation ?? 0) + 1,
                  ...(display ? { display } : {}), ...(person ? { person } : {}),
                },
              }),
            };
          }

          const current = ownAccount(stored.accounts, reauthTarget.id);
          if (!current || current.connectionKey !== reauthTarget.connectionKey) { outcome = { state: "cancelled" }; return undefined; }
          const currentSlot = resolveAddedSlot(current);
          if (!matchesCodexReauthTarget(candidate, { accountId: currentSlot.entry.accountId, ...(currentSlot.person ? { person: currentSlot.person } : {}) })) {
            outcome = { state: "failed", code: "account_mismatch" };
            return undefined;
          }
          if (hasDuplicate(candidate, allSlots, reauthTarget.id)) { outcome = { state: "failed", code: "duplicate_account" }; return undefined; }
          const display = mergeCodexDisplay(current.display, claims.display, entry.accountId);
          const person = mergePersonFingerprint(current.person, claims.person);
          return {
            ...doc,
            [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
              accounts: {
                ...stored.accounts,
                [reauthTarget.id]: {
                  ...current, ...entry, connectionKey: randomUUID(), generation: current.generation + 1,
                  ...(display ? { display } : {}), ...(person ? { person } : {}),
                },
              },
            }),
          };
        });

        if (written) {
          if (targetSlotId === CODEX_PRIMARY_ACCOUNT_ID) { explicitPrimarySignOut = false; resetSlot(CODEX_PRIMARY_ACCOUNT_ID); }
          else if (targetSlotId !== undefined) resetSlot(targetSlotId);
          advanceRevision();
          notifyChanged();
        }
        return outcome;
      },
    });
  }

  async function logout(id?: string): Promise<void> {
    if (id !== undefined && !validAccountId(id)) throw accountError("account_not_found");
    if (id !== undefined && id !== CODEX_PRIMARY_ACCOUNT_ID) {
      let wasSelected = false;
      await transactAuth(deps.authService, (doc) => {
        const stored = parseStoredAccounts(ownEntry(doc, CODEX_ACCOUNTS_STORE_ID));
        if (!ownAccount(stored.accounts, id)) throw accountError("account_not_found");
        wasSelected = stored.selectedId === id;
        const nextAccounts = { ...stored.accounts };
        delete nextAccounts[id];
        return {
          ...doc,
          [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
            selectedId: wasSelected ? null : stored.selectedId,
            order: stored.order.filter((entryId) => entryId !== id),
            accounts: nextAccounts,
          }),
        };
      });
      sessions.cancelProvider(`codex:reauth:${id}`);
      resetSlot(id);
      advanceRevision();
      notifyChanged();
      if (wasSelected) notifyNotConnected();
      return;
    }

    const isLegacy = id === undefined;
    const pre = await readSnapshot();
    let cliActiveBeforeLock = false;
    let preCheckedCli = false;
    if (isLegacy) {
      if (pre.stored.selectedId !== null && pre.stored.selectedId !== CODEX_PRIMARY_ACCOUNT_ID) throw accountError("account_conflict");
      if (pre.stored.selectedId === null || pre.stored.order.length > 0) {
        const { snap: latest, slot: primarySlot } = await resolvePrimaryLive(pre, true);
        preCheckedCli = true;
        cliActiveBeforeLock = primarySlot?.origin === "cli";
        if (isLegacyAmbiguous(latest.stored, primarySlot !== undefined)) throw accountError("account_conflict");
      }
    } else {
      if (pre.primaryRaw.kind === "signed_out" || pre.primaryRaw.kind === "unavailable") throw accountError("account_not_found");
      if (pre.primaryRaw.kind === "absent") {
        preCheckedCli = true;
        cliActiveBeforeLock = resolveCliPrimary(await readCliSafe(), pre.stored, now(), cliRejected) !== undefined;
        if (!cliActiveBeforeLock) throw accountError("account_not_found");
      }
    }

    const cliGenBeforeLock = slotGen(CODEX_PRIMARY_ACCOUNT_ID);
    explicitPrimarySignOut = true;
    let wasSelected = false;
    try {
      await transactAuth(deps.authService, (doc) => {
        const current = parseSnapshot(doc);
        requireSamePrimary(pre, current);
        const { primaryRaw, stored } = current;
        const cliConnected = primaryRaw.kind === "absent" && cliActiveBeforeLock && cliGenBeforeLock === slotGen(CODEX_PRIMARY_ACCOUNT_ID);
        if (isLegacy) {
          const primaryConnected = primaryRaw.kind === "fleet" || cliConnected
            || (!preCheckedCli && primaryRaw.kind === "absent" && stored.selectedId === null);
          if (isLegacyAmbiguous(stored, primaryConnected)) throw accountError("account_conflict");
        } else {
          if (primaryRaw.kind !== "fleet" && !cliConnected) throw accountError("account_not_found");
        }
        wasSelected = stored.selectedId === CODEX_PRIMARY_ACCOUNT_ID;
        return {
          ...doc,
          [CODEX_AUTH_PROVIDER_ID]: { ...SUBSCRIPTION_SIGNED_OUT_ENTRY },
          [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, {
            selectedId: wasSelected && stored.order.length > 0 ? null : stored.selectedId,
            primaryEpoch: stored.primaryEpoch + 1,
            primary: undefined,
          }),
        };
      });
    } catch (error) {
      if (error instanceof Error && (error.message === "account_conflict" || error.message === "account_not_found")) {
        explicitPrimarySignOut = false;
        throw error;
      }
      sessions.cancelProvider("codex:primary");
      sessions.cancelProvider(`codex:reauth:${CODEX_PRIMARY_ACCOUNT_ID}`);
      resetSlot(CODEX_PRIMARY_ACCOUNT_ID);
      if (wasSelected || isLegacy) notifyNotConnected();
      throw error;
    }

    sessions.cancelProvider("codex:primary");
    sessions.cancelProvider(`codex:reauth:${CODEX_PRIMARY_ACCOUNT_ID}`);
    resetSlot(CODEX_PRIMARY_ACCOUNT_ID);
    explicitPrimarySignOut = false;
    advanceRevision();
    notifyChanged();
    if (wasSelected || isLegacy) notifyNotConnected();
  }

  async function select(id: string): Promise<void> {
    if (!validAccountId(id)) throw accountError("account_not_found");
    let cliCreds: CodexCredentials | null = null;
    const cliStartGen = slotGen(CODEX_PRIMARY_ACCOUNT_ID);
    const pre = id === CODEX_PRIMARY_ACCOUNT_ID ? await readSnapshot() : undefined;
    if (pre?.primaryRaw.kind === "absent" && !explicitPrimarySignOut && cli !== undefined) cliCreds = await readCliSafe();
    const written = await transactAuth(deps.authService, (doc) => {
      const current = parseSnapshot(doc);
      const { primaryRaw, stored } = current;
      if (pre) {
        requireSamePrimary(pre, current);
        const connected = primaryRaw.kind === "fleet"
          || (primaryRaw.kind === "absent" && !explicitPrimarySignOut && cliStartGen === slotGen(CODEX_PRIMARY_ACCOUNT_ID) && resolveCliPrimary(cliCreds, stored, now(), cliRejected) !== undefined);
        if (!connected) throw accountError("account_not_found");
      } else if (!ownAccount(stored.accounts, id)) {
        throw accountError("account_not_found");
      }
      if (stored.selectedId === id) return undefined;
      return { ...doc, [CODEX_ACCOUNTS_STORE_ID]: buildAccountsEntry(stored, { selectedId: id }) };
    });
    if (written) { advanceRevision(); notifyChanged(); }
  }

  async function discoverLocal(): Promise<void> {
    if (cli === undefined) throw accountError("local_not_found");
    const pre = await readSnapshot();
    if (pre.primaryRaw.kind === "fleet" || pre.primaryRaw.kind === "unavailable") throw accountError("account_conflict");
    let cliCreds: CodexCredentials | null = null;
    try { cliCreds = await resolveCodexCredentials(cli); } catch { cliCreds = null; }
    if (cliCreds?.accountId === undefined) throw accountError("local_not_found");
    const cliAccessToken = cliCreds.accessToken;
    const cliAccountId = cliCreds.accountId;
    const expiresAt = jwtExpiresAt(cliAccessToken);
    if (expiresAt !== undefined && expiresAt <= now()) throw accountError("local_not_found");

    const claims = extractCodexClaims({ accessToken: cliAccessToken, ...(cliCreds.idToken ? { idToken: cliCreds.idToken } : {}), accountId: cliAccountId });
    const candidate: CodexAccountIdentity = { accountId: cliAccountId, ...(claims.person ? { person: claims.person } : {}) };
    let clearedRejected = false;
    const written = await transactAuth(deps.authService, (doc) => {
      const current = parseSnapshot(doc);
      requireSamePrimary(pre, current);
      const { primaryRaw, stored } = current;
      if (hasDuplicate(candidate, addedSlotsOf(stored))) throw accountError("duplicate_account");
      if (primaryRaw.kind === "absent") {
        if (cliRejected.delete(cliAccessToken)) clearedRejected = true;
        explicitPrimarySignOut = false;
        return undefined;
      }
      const nextDoc: AuthStorageData = { ...doc };
      delete nextDoc[CODEX_AUTH_PROVIDER_ID];
      nextDoc[CODEX_ACCOUNTS_STORE_ID] = buildAccountsEntry(stored, {
        selectedId: stored.selectedId === null && stored.order.length === 0 ? CODEX_PRIMARY_ACCOUNT_ID : stored.selectedId,
        primaryEpoch: stored.primaryEpoch + 1,
        primary: undefined,
      });
      return nextDoc;
    });
    if (written || clearedRejected) {
      cliRejected.delete(cliAccessToken);
      explicitPrimarySignOut = false;
      sessions.cancelProvider("codex:primary");
      resetSlot(CODEX_PRIMARY_ACCOUNT_ID);
      advanceRevision();
      notifyChanged();
    }
  }

  return {
    start, status: sessions.status, cancel: sessions.cancel, logout, select, discoverLocal,
    listAccounts, readSelectedPin, read, readSubscription, fetchUsage,
    dispose() {
      disposed = true;
      sessions.dispose();
      for (const id of [...slotControllers.keys()]) { slotGenerations.set(id, slotGen(id) + 1); slotControllers.get(id)?.abort(); }
      slotControllers.clear();
      inFlight.clear();
      refreshFailures.clear();
      cliRejected.clear();
    },
  };
}

export type CodexOAuth = ReturnType<typeof createCodexOAuth>;
