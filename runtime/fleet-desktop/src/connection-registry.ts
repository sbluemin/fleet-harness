import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { normalizeFingerprint, pinHostname, sanitizeAccessLabel } from "@fleet-console/protocol/remote";

import { CONNECTION_ID_PATTERN, isValidConnectionId } from "../bridge/index.js";
import { isLoopbackConsoleOrigin, isRemoteConsoleOrigin } from "./console-links.js";
import type { RemoteCertificatePins, RemotePinRecord } from "./remote-access.js";

/**
 * Desktop 메인 프로세스 연결 명부 (`src/connection-registry.ts`).
 *
 * - 서버 출처(`origin`)·호스트·포트·인증서 지문·쿠키·관리 락 토큰은 이 명부와 메인 프로세스에만 남는다.
 * - 문서(렌더러)로 나가는 투영(`ConnectionProjection`)은 `{ id, kind, label, closed, requiresJoin }`뿐이다.
 * - 기존 Console의 `known-hosts.json` 저장 형식을 바꾸지 않고 그대로 읽어 오며(성공 기준 7),
 *   재기동 뒤에도 같은 서버에 같은 불투명 `connectionId`와 `closed` 플래그를 유지한다.
 * - 연결별 쿠키 항아리는 포트로 격리되고, `cookieGeneration`과 연결별 비동기 잠금(`withCookieLock`)으로
 *   늦게 도착한 중계 응답의 `Set-Cookie`가 방금 끝난 join·재페어링 쿠키를 덮어쓰지 못하게 막는다.
 */

export const HOME_CONNECTION_ID = "home";
export const MAX_CONNECTION_LABEL_LENGTH = 120;

const FLEET_CONSOLE_COOKIE_RE = /^fleet_console_(?:session|pairing)_(\d+)$/u;
const SHA256_HEX_RE = /^[0-9A-F]{64}$/u;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/gu;

/** 문서(렌더러)에 노출할 수 있는 유일한 연결 표현. 비밀·주소·지문 없음. */
export interface ConnectionProjection {
  readonly id: string;
  /** 집 Console 통합 사이드바(`unifiedSidebar`)와 공유하는 안정 기계 id(집 `"home"`, 원격 `knownHostId`, 관리 WSL `managedKey`, 그 외 `id`). */
  readonly machineId: string;
  readonly accessPath: import("@fleet-console/protocol/lifecycle/management").ConsoleAccessPath;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly closed: boolean;
  readonly requiresJoin: boolean;
}

/** 기존 Console `known-hosts.json`의 항목 모양(저장 형식 변경 금지). */
export interface KnownHostEntry {
  readonly id: string;
  readonly label: string;
  readonly origin: string;
  readonly hostname: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly addedAt?: number;
  readonly lastOpenedAt?: number | null;
}

/** 메인 프로세스 전용 쿠키 한 건. */
export interface StoredConnectionCookie {
  readonly name: string;
  readonly value: string;
  readonly expiresAtMs: number | null;
  readonly secure: boolean;
  readonly httpOnly: boolean;
}

/** 메인 내부에서 중계·join·소켓·수명 명령 판정에 쓰는 연결 기록. */
export interface RegisteredConnection {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  /** 현재 접속 출처(루프백 http 또는 원격 https). 중지된 관리 WSL 서버는 null일 수 있다. */
  readonly origin: string | null;
  readonly hostname: string | null;
  readonly port: number | null;
  /** 원격 서버의 대문자 SHA-256 지문. 루프백(집·WSL)은 null. */
  readonly fingerprint: string | null;
  /** 사용자가 지문을 확인해 승인한 연결인지. false면 중계·소켓·join 모두 서버에 닿지 않는다. */
  readonly approved: boolean;
  /** 영속 저장된 closed 여부. true 동안 일반 중계·소켓과 non-reopen join은 전부 거절한다. */
  readonly closed: boolean;
  /** 원격 페어링 쿠키 기반 `POST /api/v1/join`이 필요한지(집·로컬 관리 서버는 false). */
  readonly requiresJoin: boolean;
  /** 이 Desktop이 직접 관리하는 서버의 내부 식별자(`"home"` 또는 WSL key). 원격은 null. */
  readonly managedKey: string | null;
  /** 기존 `known-hosts.json` 레코드 id(동기화용). */
  readonly knownHostId: string | null;
  /** 현재 쿠키 세대(join 성공·재페어링 때마다 1 증가). */
  readonly cookieGeneration: number;
}

export interface RequestCredentialsSnapshot {
  readonly cookieGeneration: number;
  readonly cookieHeader: string | null;
  /** 토큰을 요구하는 관리 루프백 Console에만 있다. 중계가 `LOCAL_KEY_HEADER`로 싣고 문서에는 주지 않는다. */
  readonly localKey: string | null;
}

export interface ConnectionCookieCipher {
  /**
   * 암호화 사용 가능 여부를 실제 쿠키 읽기·쓰기 시점에만 게으르게 확인한다.
   * 생략하면 항상 암호화 가능으로 간주한다.
   */
  isAvailable?(): boolean;
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Electron `safeStorage`를 감싸는 게으른 쿠키 암·복호화기.
 *
 * `browser-password-vault.ts`와 같은 규칙으로, 실제로 암호화된 쿠키 파일을 읽거나
 * 첫 쿠키를 저장할 때까지 `safeStorage.isEncryptionAvailable()`을 부르지 않는다.
 * 쿠키 파일이 없고 원격 쿠키도 저장하지 않는 기동에서는 OS 키체인에 한 번도 닿지 않는다.
 */
export function createSafeStorageCookieCipher(storage: SafeStorageLike): ConnectionCookieCipher {
  return {
    isAvailable: (): boolean => {
      try {
        return storage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt: (plaintext: string): string => storage.encryptString(plaintext).toString("base64"),
    decrypt: (ciphertext: string): string => storage.decryptString(Buffer.from(ciphertext, "base64")),
  };
}

export const COOKIE_FILE_MODE = 0o600;

export interface ConnectionRegistryFileSystem {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: "utf8"): string;
  mkdirSync(dirPath: string, options: { recursive: true }): unknown;
  writeFileSync(
    filePath: string,
    content: string,
    options: "utf8" | { readonly encoding: "utf8"; readonly mode?: number },
  ): void;
  renameSync(oldPath: string, newPath: string): void;
  chmodSync?(filePath: string, mode: number): void;
}

export interface ConnectionRegistryOptions {
  /** Desktop 전용 연결 메타 파일(불투명 id 매핑, closed, 선호 id). 비밀·쿠키 미포함. */
  readonly statePath?: string;
  /** 중계 전용 쿠키 저장 파일(메인 전용, 암호화 가능). */
  readonly cookiesPath?: string;
  /** 기존 Console의 `known-hosts.json` 경로(형식 유지, 읽기·호환 동기화용). */
  readonly knownHostsPath?: string;
  /** 쿠키 저장소 암·복호화기(Electron `safeStorage` 어댑터). */
  readonly cookieCipher?: ConnectionCookieCipher;
  /** 기존 핀 장부와 동기화할 때 넘긴다. */
  readonly pins?: RemoteCertificatePins;
  readonly fileSystem?: ConnectionRegistryFileSystem;
  readonly now?: () => number;
  readonly initialLocale?: string;
  readonly randomId?: () => string;
  readonly log?: (message: string) => void;
}

export interface RegisterHomeInput {
  readonly origin: string;
  readonly label?: string;
}

export interface RegisterManagedTargetInput {
  readonly managedKey: string;
  readonly label: string;
  readonly origin: string | null;
  /** 관리 Console에 닿는 길. 생략하면 WSL이다. */
  readonly path?: "wsl" | "ssh";
  /** 모든 루프백 요청에 락 토큰을 요구하는 Console의 토큰. 메모리에만 두고 저장하지 않는다. */
  readonly localKey?: string | null;
}

export interface RegisterRemoteInput {
  readonly id?: string;
  readonly origin: string;
  readonly hostname: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly label: string;
  /** 기본값 true. 테스트나 승인 전 단계 검증에서 false로 등록할 수 있다. */
  readonly approved?: boolean;
  readonly knownHostId?: string | null;
  /** 재페어링 시 기존 closed 플래그를 해제할지 여부. */
  readonly clearClosed?: boolean;
}

export interface CommitRemotePairingInput {
  readonly origin: string;
  readonly hostname: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly label: string;
  readonly setCookieHeaders: readonly string[];
  readonly clearClosed?: boolean;
}

export type CommitRemotePairingResult =
  | { readonly ok: true; readonly connection: RegisteredConnection; readonly repaired: boolean }
  | { readonly ok: false; readonly reason: "remote_link_cookie_failed" | "remote_target_persist_failed" };

export interface LegacyPairingCookieImportInput {
  readonly id: string;
  /** `known-hosts.json`에 저장된 정규화 전/후 SHA-256 지문. 명부 항목의 지문과 일치해야만 수락한다. */
  readonly expectedFingerprint: string;
  /** 반드시 `fleet_console_pairing_<port>` 형식이어야 하며 세션 쿠키나 형제 포트 쿠키는 거절한다. */
  readonly name: string;
  readonly value: string;
  readonly expiresAtMs: number | null;
}

export interface ConnectionRegistry {
  /** 문서(렌더러)에 내려 줄 안전한 목록 투영. */
  listProjections(): readonly ConnectionProjection[];
  homeId(): string | null;
  preferredId(): string | null;
  setPreferredId(id: string | null): void;
  /** 이 Desktop이 관리하는 연결 id 목록(집 + 등록된 WSL). */
  managedTargetIds(): readonly string[];

  /** 메인 내부 조회(출처·지문·승인·closed 포함). */
  get(id: string): RegisteredConnection | null;
  findByOrigin(origin: string): RegisteredConnection | null;
  findByManagedKey(managedKey: string): RegisteredConnection | null;
  listInternal(): readonly RegisteredConnection[];

  /** 집 서버 등록/갱신(재기동·포트 변경 시에도 `id: "home"` 유지). */
  registerHome(input: RegisterHomeInput): RegisteredConnection;
  /** 앱 표시 로케일 변경 시 기본 집 서버 라벨("This computer" / "이 컴퓨터")을 동기화한다. */
  setLocale(locale: string): void;
  /** 관리 WSL 서버 동기화(등록 유지, 중지 시 origin=null). */
  syncManagedTargets(targets: readonly RegisterManagedTargetInput[]): void;
  /** 기존 `known-hosts.json` 또는 집 `/api/v1/remote-hosts` 목록을 비파괴적으로 반영한다. */
  importKnownHosts(hosts: readonly KnownHostEntry[]): void;
  /** 승인된(또는 명시된 상태의) 원격 서버 등록·재페어링. 같은 origin이면 기존 `connectionId` 유지. */
  upsertRemote(input: RegisterRemoteInput): { readonly connection: RegisteredConnection; readonly repaired: boolean };
  /**
   * 토큰 join 2xx 응답의 쿠키 정책 검증 + 원격 서버 등록/재페어링 + 영속 저장을 원자적으로 커밋한다.
   * - 쿠키 정책 위반(`Domain`, 포트 불일치, 비보안 쿠키, 쿠키 부재) 시 명부·쿠키를 전혀 건드리지 않고
   *   `remote_link_cookie_failed`를 돌려준다.
   * - 상태·쿠키 파일 저장 또는 핀 저장 실패 시 메모리·파일 변경을 모두 되돌리고
   *   `remote_target_persist_failed`를 돌려준다.
   */
  commitRemotePairing(input: CommitRemotePairingInput): Promise<CommitRemotePairingResult>;
  /** 이름 변경(문서 `connections.rename`). */
  rename(id: string, label: string): RegisteredConnection | null;
  /** 원격 서버 삭제(집·관리 대상은 거절). */
  forget(id: string): { readonly removed: boolean; readonly connection: RegisteredConnection | null };

  /** 영속 `closed = true` 기록(401 with reason 또는 문서 `setClosed(true)`). false는 여기서 받지 않는다. */
  markClosed(id: string): boolean;
  /**
   * 오직 메인의 `"reopen"` join 또는 재페어링 성공 안에서만 `closed = false`를 원자적으로 푼다.
   * 문서의 `setClosed(false)`는 절대 이 함수를 호출하지 않는다.
   */
  clearClosedOnAuthorizedJoin(id: string): boolean;

  /** 연결별 쿠키 잠금(join 커밋과 중계 `Set-Cookie` 반영이 같은 잠금을 공유한다). */
  withCookieLock<T>(id: string, work: () => Promise<T> | T): Promise<T>;
  /** 요청 출발 시점의 `cookieGeneration`과 해당 포트에 맞는 `Cookie` 헤더를 원자적으로 스냅샷한다. */
  snapshotRequestCredentials(id: string): RequestCredentialsSnapshot | null;
  /** 구 셸 세션 등에서 1회성으로 기존 페어링·세션 쿠키를 채워 넣는다(이미 쿠키가 있으면 건드리지 않음). */
  seedCookiesIfEmpty(id: string, cookies: readonly { readonly name: string; readonly value: string }[]): Promise<boolean>;
  /**
   * 구 셸(`session.defaultSession`)의 페어링 쿠키 1건을 지문·포트 바인딩 검증 후 1회성으로 가져온다.
   * - `fleet_console_pairing_<port>` 이름만 허용하며 세션 쿠키(`fleet_console_session_*`)·타 쿠키는 거절한다.
   * - `expectedFingerprint`가 명부 항목의 SHA-256 지문과 정확히 일치할 때만 저장한다.
   * - 이미 같은 이름의 쿠키가 있으면 덮어쓰지 않고 `false`를 돌려준다.
   * - 디스크 저장(`persistCookiesStrict`)이 실패하면 메모리 변경을 되돌리고 고정 오류를 던진다.
   */
  importLegacyPairingCookie(input: LegacyPairingCookieImportInput): Promise<boolean>;
  /**
   * join 성공 시 새 쿠키를 저장하고 `cookieGeneration`을 1 올린다.
   * - `rejectIfClosed: true`이면 잠금 안에서 `closed === true`인 경우 쿠키를 커밋하지 않고 `{ committed: false, closed: true }`를 돌려준다.
   * - `clearClosed: true`이면 같은 잠금 안에서 `closed = false`를 응답 반환 전에 원자적으로 해제한다.
   */
  commitJoinCookies(
    id: string,
    setCookieHeaders: readonly string[],
    options?: { readonly clearClosed?: boolean; readonly rejectIfClosed?: boolean },
  ): Promise<{ readonly committed: boolean; readonly closed: boolean; readonly cookieGeneration: number }>;
  /**
   * 중계 응답의 `Set-Cookie`를 반영한다.
   * 요청 출발 시점의 `expectedGeneration`이 현재 `cookieGeneration`과 같을 때만 반영하며,
   * 그사이 join·재페어링이 세대를 올렸으면 조용히 버리고 `false`를 돌려준다.
   */
  applyRelaySetCookies(
    id: string,
    expectedGeneration: number,
    setCookieHeaders: readonly string[],
  ): Promise<boolean>;
  /** 특정 연결의 저장 쿠키를 비우고 세대를 올린다(401 페어링 만료·삭제 등). */
  clearCookies(id: string): Promise<void>;

  /** 투영 목록(`listProjections`, `homeId`)이 바뀔 때 구독한다. */
  subscribe(listener: () => void): () => void;
  /** 디스크 즉시 저장. */
  flush(): void;
}

interface PersistedConnectionMeta {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly origin: string | null;
  readonly hostname: string | null;
  readonly port: number | null;
  readonly fingerprint: string | null;
  readonly approved: boolean;
  readonly closed: boolean;
  readonly requiresJoin: boolean;
  readonly managedKey: string | null;
  readonly knownHostId: string | null;
}

interface PersistedRegistryFile {
  readonly schemaVersion: 1;
  readonly preferredId: string | null;
  /** 같은 서버(origin 또는 managedKey)에 재기동 후에도 같은 불투명 id를 돌려주기 위한 매핑. */
  readonly idByOrigin: Readonly<Record<string, string>>;
  readonly idByManagedKey: Readonly<Record<string, string>>;
  readonly connections: readonly PersistedConnectionMeta[];
  /**
   * 새 셸에서 사용자가 잊은 원격 출처 목록. 읽기 전용 `known-hosts.json`을 수정하지 않고도
   * 다음 기동 때 잊은 서버가 되살아나지 않게 막는다(사용자가 다시 추가하면 해제된다).
   */
  readonly forgottenKnownOrigins?: readonly string[];
}

interface PersistedCookieBucketV2 {
  /** 이 쿠키들을 받은 서버의 정규화된 SHA-256 지문(상태 파일과 어긋나면 기동 시 폐기). */
  readonly fingerprint: string | null;
  readonly cookies: readonly StoredConnectionCookie[];
}

interface PersistedCookiesFileV1 {
  readonly schemaVersion: 1;
  readonly encrypted: boolean;
  /** encrypted=true이면 cipher.encrypt(JSON), false이면 평문 JSON record. */
  readonly data: string | Readonly<Record<string, readonly StoredConnectionCookie[]>>;
}

interface PersistedCookiesFileV2 {
  readonly schemaVersion: 2;
  readonly encrypted: boolean;
  /** encrypted=true이면 cipher.encrypt(JSON), false이면 평문 JSON record. */
  readonly data: string | Readonly<Record<string, PersistedCookieBucketV2>>;
}

type PersistedCookiesFile = PersistedCookiesFileV1 | PersistedCookiesFileV2;

interface InternalEntry {
  id: string;
  kind: "home" | "remote";
  label: string;
  origin: string | null;
  hostname: string | null;
  port: number | null;
  fingerprint: string | null;
  approved: boolean;
  closed: boolean;
  requiresJoin: boolean;
  managedKey: string | null;
  knownHostId: string | null;
  localKey?: string | null;
  managedPath?: "wsl" | "ssh";
  cookieGeneration: number;
  cookies: Map<string, StoredConnectionCookie>;
}

function sanitizeLabel(raw: string, fallback: string): string {
  const cleaned = raw.replace(CONTROL_CHAR_RE, "").replace(/\s+/gu, " ").trim().slice(0, MAX_CONNECTION_LABEL_LENGTH);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function resolveDefaultHomeConnectionLabel(locale?: string | null): string {
  return typeof locale === "string" && locale.trim().toLowerCase().startsWith("ko")
    ? "이 컴퓨터"
    : "This computer";
}

function isDefaultHomeConnectionLabel(label: string): boolean {
  return label === "This computer" || label === "이 컴퓨터" || label === "Home";
}

function parseOriginHostPort(origin: string): { readonly hostname: string; readonly port: number } | null {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const port = parsed.port === "" ? (parsed.protocol === "https:" ? 443 : 80) : Number(parsed.port);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) return null;
    return { hostname: pinHostname(parsed.hostname), port };
  } catch {
    return null;
  }
}

/**
 * `Set-Cookie` 헤더 한 줄을 파싱한다.
 * - `Domain` 속성이 있는 쿠키는 형제 호스트·포트 오염을 막기 위해 거절한다(`request-guard.ts`와 동일 규칙).
 * - `fleet_console_(session|pairing)_<port>` 이름의 쿠키는 반드시 해당 연결의 `port`와 일치해야 한다.
 */
export function parseSetCookieForPort(
  line: string,
  expectedPort: number | null,
  nowMs: number,
):
  | { readonly action: "set"; readonly cookie: StoredConnectionCookie }
  | { readonly action: "delete"; readonly name: string }
  | null {
  if (typeof line !== "string" || line.length === 0 || /[\r\n\u0000]/u.test(line)) return null;
  const parts = line.split(";");
  const nameValue = parts[0]?.trim() ?? "";
  const eq = nameValue.indexOf("=");
  if (eq <= 0) return null;
  const name = nameValue.slice(0, eq).trim();
  const value = nameValue.slice(eq + 1).trim();
  if (name.length === 0 || /[\s;,]/u.test(name)) return null;

  const portMatch = FLEET_CONSOLE_COOKIE_RE.exec(name);
  if (portMatch !== null) {
    if (expectedPort === null || Number(portMatch[1]) !== expectedPort) return null;
  }

  let expiresAtMs: number | null = null;
  let maxAgeSeen = false;
  let secure = false;
  let httpOnly = false;
  let expired = false;

  for (let i = 1; i < parts.length; i += 1) {
    const attr = parts[i]!.trim();
    if (attr.length === 0) continue;
    const attrEq = attr.indexOf("=");
    const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
    const attrVal = attrEq === -1 ? "" : attr.slice(attrEq + 1).trim();

    if (attrName === "domain") {
      // 서버는 Domain을 내지 않는다. 형제 포트·하위 도메인 침범을 막기 위해 거절한다.
      return null;
    }
    if (attrName === "secure") {
      secure = true;
    } else if (attrName === "httponly") {
      httpOnly = true;
    } else if (attrName === "max-age") {
      const seconds = Number(attrVal);
      if (Number.isFinite(seconds)) {
        maxAgeSeen = true;
        if (seconds <= 0) {
          expired = true;
        } else {
          expiresAtMs = nowMs + Math.floor(seconds * 1000);
        }
      }
    } else if (attrName === "expires" && !maxAgeSeen) {
      const parsedMs = Date.parse(attrVal);
      if (Number.isFinite(parsedMs)) {
        if (parsedMs <= nowMs) expired = true;
        else expiresAtMs = parsedMs;
      }
    }
  }

  if (expired || value.length === 0) {
    return { action: "delete", name };
  }
  return {
    action: "set",
    cookie: { name, value, expiresAtMs, secure, httpOnly },
  };
}

function toRegistered(entry: InternalEntry): RegisteredConnection {
  return {
    id: entry.id,
    kind: entry.kind,
    label: entry.label,
    origin: entry.origin,
    hostname: entry.hostname,
    port: entry.port,
    fingerprint: entry.fingerprint,
    approved: entry.approved,
    closed: entry.closed,
    requiresJoin: entry.requiresJoin,
    managedKey: entry.managedKey,
    knownHostId: entry.knownHostId,
    cookieGeneration: entry.cookieGeneration,
  };
}

function resolveMachineId(entry: InternalEntry): string {
  if (entry.kind === "home") return HOME_CONNECTION_ID;
  if (entry.knownHostId) return entry.knownHostId;
  if (entry.managedKey) return entry.managedKey;
  return entry.id;
}

function toProjection(entry: InternalEntry): ConnectionProjection {
  return {
    id: entry.id,
    machineId: resolveMachineId(entry),
    accessPath: entry.requiresJoin || entry.managedKey === null ? "remote" : entry.managedKey === HOME_CONNECTION_ID ? "loopback" : entry.managedPath ?? "wsl",
    kind: entry.kind,
    label: entry.label,
    closed: entry.closed,
    requiresJoin: entry.requiresJoin,
  };
}

function writeAtomicJson(
  fileSystem: ConnectionRegistryFileSystem,
  filePath: string,
  payload: unknown,
  mode?: number,
): void {
  const tmpPath = `${filePath}.tmp`;
  fileSystem.mkdirSync(path.dirname(filePath), { recursive: true });
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  if (mode !== undefined) {
    fileSystem.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
    fileSystem.chmodSync?.(tmpPath, mode);
  } else {
    fileSystem.writeFileSync(tmpPath, content, "utf8");
  }
  fileSystem.renameSync(tmpPath, filePath);
}

export function createConnectionRegistry(options: ConnectionRegistryOptions = {}): ConnectionRegistry {
  const fileSystem = options.fileSystem ?? fs;
  const now = options.now ?? (() => Date.now());
  const randomId = options.randomId ?? (() => crypto.randomUUID());
  let currentLocale = options.initialLocale ?? "en";

  const entries = new Map<string, InternalEntry>();
  const idByOrigin = new Map<string, string>();
  const idByManagedKey = new Map<string, string>();
  const forgottenKnownOrigins = new Set<string>();
  const cookieLocks = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();
  let preferredConnectionId: string | null = null;
  let lastProjectionSignature = "";

  const computeProjectionSignature = (): string => {
    const list = [...entries.values()].map(toProjection);
    const home = entries.has(HOME_CONNECTION_ID) ? HOME_CONNECTION_ID : null;
    return JSON.stringify({ home, list });
  };

  const notifyIfChanged = (): void => {
    const nextSig = computeProjectionSignature();
    if (nextSig === lastProjectionSignature) return;
    lastProjectionSignature = nextSig;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // 구독자 오류가 명부 상태를 깨지 않게 격리한다.
      }
    }
  };

  const persistStateStrict = (): void => {
    if (!options.statePath) return;
    const payload: PersistedRegistryFile = {
      schemaVersion: 1,
      preferredId: preferredConnectionId,
      idByOrigin: Object.fromEntries(idByOrigin.entries()),
      idByManagedKey: Object.fromEntries(idByManagedKey.entries()),
      connections: [...entries.values()]
        .filter((e) => e.kind !== "home")
        .map((e) => ({
          id: e.id,
          kind: e.kind,
          label: e.label,
          origin: e.origin,
          hostname: e.hostname,
          port: e.port,
          fingerprint: e.fingerprint,
          approved: e.approved,
          closed: e.closed,
          requiresJoin: e.requiresJoin,
          managedKey: e.managedKey,
          knownHostId: e.knownHostId,
        })),
      ...(forgottenKnownOrigins.size > 0 ? { forgottenKnownOrigins: [...forgottenKnownOrigins] } : {}),
    };
    writeAtomicJson(fileSystem, options.statePath, payload);
  };

  const persistState = (): void => {
    try {
      persistStateStrict();
    } catch (error: unknown) {
      options.log?.(`connection-registry state save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const isCookieCipherAvailable = (): boolean => {
    if (!options.cookieCipher) return false;
    if (!options.cookieCipher.isAvailable) return true;
    try {
      return options.cookieCipher.isAvailable();
    } catch {
      return false;
    }
  };

  const persistCookiesStrict = (): void => {
    if (!options.cookiesPath) return;
    const byId: Record<string, PersistedCookieBucketV2> = {};
    const currentMs = now();
    for (const entry of entries.values()) {
      const live: StoredConnectionCookie[] = [];
      for (const cookie of entry.cookies.values()) {
        if (cookie.expiresAtMs !== null && cookie.expiresAtMs <= currentMs) continue;
        live.push(cookie);
      }
      if (live.length > 0) {
        byId[entry.id] = {
          fingerprint: entry.fingerprint,
          cookies: live,
        };
      }
    }
    const hasCookies = Object.keys(byId).length > 0;
    if (!hasCookies) {
      // 저장할 쿠키가 없고 파일도 아직 없으면 키체인 조회·빈 파일 생성을 건너뛴다.
      if (!fileSystem.existsSync(options.cookiesPath)) return;
      const emptyPayload: PersistedCookiesFileV2 = { schemaVersion: 2, encrypted: false, data: {} };
      writeAtomicJson(fileSystem, options.cookiesPath, emptyPayload, COOKIE_FILE_MODE);
      return;
    }
    const payload: PersistedCookiesFileV2 = isCookieCipherAvailable() && options.cookieCipher
      ? { schemaVersion: 2, encrypted: true, data: options.cookieCipher.encrypt(JSON.stringify(byId)) }
      : { schemaVersion: 2, encrypted: false, data: byId };
    writeAtomicJson(fileSystem, options.cookiesPath, payload, COOKIE_FILE_MODE);
  };

  const persistCookies = (): void => {
    try {
      persistCookiesStrict();
    } catch {
      // 오류 메시지에 쿠키 원문이 섞일 수 있으므로 고정 문구만 기록한다.
      options.log?.("connection-registry cookie save failed");
    }
  };

  const syncPinForEntry = (entry: InternalEntry): void => {
    if (!options.pins || !entry.approved || !entry.origin || !entry.hostname || entry.port === null || !entry.fingerprint) {
      return;
    }
    const pinRecord: RemotePinRecord = {
      origin: entry.origin,
      hostname: entry.hostname,
      port: entry.port,
      fingerprint: entry.fingerprint,
    };
    options.pins.pin(pinRecord);
  };

  const allocateRemoteId = (origin: string, candidateId?: string): string => {
    const remembered = idByOrigin.get(origin);
    if (remembered && isValidConnectionId(remembered) && remembered !== HOME_CONNECTION_ID) {
      const owner = entries.get(remembered);
      if (!owner || owner.origin === origin) {
        return remembered;
      }
    }
    if (
      candidateId
      && isValidConnectionId(candidateId)
      && candidateId !== HOME_CONNECTION_ID
      && (!entries.has(candidateId) || entries.get(candidateId)?.origin === origin)
    ) {
      idByOrigin.set(origin, candidateId);
      return candidateId;
    }
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const generated = randomId();
      if (CONNECTION_ID_PATTERN.test(generated) && generated !== HOME_CONNECTION_ID && !entries.has(generated)) {
        idByOrigin.set(origin, generated);
        return generated;
      }
    }
    const fallback = `conn-${crypto.randomBytes(12).toString("hex")}`;
    idByOrigin.set(origin, fallback);
    return fallback;
  };

  const allocateManagedId = (managedKey: string, path: "wsl" | "ssh" = "wsl"): string => {
    const remembered = idByManagedKey.get(managedKey);
    if (remembered && isValidConnectionId(remembered) && remembered !== HOME_CONNECTION_ID) {
      return remembered;
    }
    const candidate = `${path}-${managedKey}`.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 64);
    const chosen =
      isValidConnectionId(candidate) && candidate !== HOME_CONNECTION_ID && !entries.has(candidate)
        ? candidate
        : `${path}-${crypto.randomBytes(10).toString("hex")}`;
    idByManagedKey.set(managedKey, chosen);
    return chosen;
  };

  const loadFromDisk = (): void => {
    if (options.statePath && fileSystem.existsSync(options.statePath)) {
      try {
        const parsed = JSON.parse(fileSystem.readFileSync(options.statePath, "utf8")) as Partial<PersistedRegistryFile>;
        if (parsed && parsed.schemaVersion === 1) {
          if (typeof parsed.preferredId === "string" && isValidConnectionId(parsed.preferredId)) {
            preferredConnectionId = parsed.preferredId;
          }
          if (parsed.idByOrigin && typeof parsed.idByOrigin === "object") {
            for (const [origin, id] of Object.entries(parsed.idByOrigin)) {
              if (typeof origin === "string" && isValidConnectionId(id) && id !== HOME_CONNECTION_ID) {
                idByOrigin.set(origin, id);
              }
            }
          }
          if (parsed.idByManagedKey && typeof parsed.idByManagedKey === "object") {
            for (const [key, id] of Object.entries(parsed.idByManagedKey)) {
              if (typeof key === "string" && isValidConnectionId(id) && id !== HOME_CONNECTION_ID) {
                idByManagedKey.set(key, id);
              }
            }
          }
          if (Array.isArray(parsed.forgottenKnownOrigins)) {
            for (const origin of parsed.forgottenKnownOrigins) {
              if (typeof origin === "string" && origin.length > 0) {
                forgottenKnownOrigins.add(origin);
              }
            }
          }
          if (Array.isArray(parsed.connections)) {
            for (const raw of parsed.connections) {
              if (!raw || typeof raw !== "object" || !isValidConnectionId(raw.id) || raw.id === HOME_CONNECTION_ID) {
                continue;
              }
              const normalizedFp =
                typeof raw.fingerprint === "string" && SHA256_HEX_RE.test(normalizeFingerprint(raw.fingerprint))
                  ? normalizeFingerprint(raw.fingerprint)
                  : null;
              const entry: InternalEntry = {
                id: raw.id,
                kind: "remote",
                label: sanitizeLabel(typeof raw.label === "string" ? raw.label : "", raw.id),
                origin: typeof raw.origin === "string" ? raw.origin : null,
                hostname: typeof raw.hostname === "string" ? pinHostname(raw.hostname) : null,
                port: typeof raw.port === "number" && Number.isSafeInteger(raw.port) ? raw.port : null,
                fingerprint: normalizedFp,
                approved: raw.approved === true,
                closed: raw.closed === true,
                requiresJoin: raw.requiresJoin !== false,
                managedKey: typeof raw.managedKey === "string" ? raw.managedKey : null,
                knownHostId: typeof raw.knownHostId === "string" ? raw.knownHostId : null,
                ...(raw.id.startsWith("ssh-") ? { managedPath: "ssh" as const } : {}),
                cookieGeneration: 0,
                cookies: new Map(),
              };
              entries.set(entry.id, entry);
              if (entry.origin) idByOrigin.set(entry.origin, entry.id);
              if (entry.managedKey) idByManagedKey.set(entry.managedKey, entry.id);
              syncPinForEntry(entry);
            }
          }
        }
      } catch (error: unknown) {
        options.log?.(`connection-registry state load ignored: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // 기존 Console `known-hosts.json`을 변경 없이 읽어 온다(성공 기준 7).
    if (options.knownHostsPath && fileSystem.existsSync(options.knownHostsPath)) {
      try {
        const parsed = JSON.parse(fileSystem.readFileSync(options.knownHostsPath, "utf8")) as {
          readonly version?: unknown;
          readonly hosts?: unknown;
        };
        if (parsed?.version === 1 && Array.isArray(parsed.hosts)) {
          importKnownHostsInternal(parsed.hosts as KnownHostEntry[], false);
        }
      } catch (error: unknown) {
        options.log?.(`connection-registry known-hosts load ignored: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // 쿠키 저장소 복원 (schemaVersion 2는 id별 지문 대조, 구 1판은 지문 없이 하위 호환 읽기)
    if (options.cookiesPath && fileSystem.existsSync(options.cookiesPath)) {
      try {
        const parsed = JSON.parse(fileSystem.readFileSync(options.cookiesPath, "utf8")) as Partial<PersistedCookiesFile>;
        if (parsed && (parsed.schemaVersion === 1 || parsed.schemaVersion === 2)) {
          let decoded: unknown = null;
          if (parsed.encrypted === true) {
            if (typeof parsed.data !== "string" || !isCookieCipherAvailable() || !options.cookieCipher) {
              options.log?.("connection-registry cookies decryption unavailable on load; discarded stored cookies");
            } else {
              try {
                decoded = JSON.parse(options.cookieCipher.decrypt(parsed.data));
              } catch {
                // 키체인 거절·손상 암호문 등으로 복호화에 실패하면 쿠키를 버리고 다음 저장이 덮어쓴다(값 기록 금지).
                options.log?.("connection-registry cookies decryption failed on load; discarded stored cookies");
              }
            }
          } else if (parsed.encrypted === false && parsed.data && typeof parsed.data === "object") {
            decoded = parsed.data;
          }
          if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
            const currentMs = now();
            for (const [id, rawValue] of Object.entries(decoded as Record<string, unknown>)) {
              const entry = entries.get(id);
              if (!entry) continue;

              let list: unknown;
              if (parsed.schemaVersion === 2) {
                if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) continue;
                const bucket = rawValue as { readonly fingerprint?: unknown; readonly cookies?: unknown };
                let bucketFp: string | null = null;
                if (typeof bucket.fingerprint === "string") {
                  try {
                    bucketFp = normalizeFingerprint(bucket.fingerprint);
                  } catch {
                    continue;
                  }
                } else if (bucket.fingerprint !== null) {
                  continue;
                }
                const entryFp = entry.fingerprint !== null ? normalizeFingerprint(entry.fingerprint) : null;
                // 상태 파일과 쿠키 파일 쓰기 사이의 강제 종료로 새 지문 항목에 옛 신원 쿠키가
                // 남는 것을 막기 위해 지문이 다르면(또는 원격인데 지문이 없으면) 그 id의 쿠키를 버린다.
                if (entryFp !== bucketFp || (entry.requiresJoin && bucketFp === null)) {
                  options.log?.(`connection-registry discarded mismatched-fingerprint cookies on load id=${id}`);
                  continue;
                }
                list = bucket.cookies;
              } else {
                list = rawValue;
              }

              if (!Array.isArray(list)) continue;
              for (const rawCookie of list) {
                if (!rawCookie || typeof rawCookie !== "object") continue;
                const c = rawCookie as Partial<StoredConnectionCookie>;
                if (typeof c.name !== "string" || typeof c.value !== "string" || c.name.length === 0 || c.value.length === 0) {
                  continue;
                }
                const portMatch = FLEET_CONSOLE_COOKIE_RE.exec(c.name);
                if (portMatch !== null && (entry.port === null || Number(portMatch[1]) !== entry.port)) {
                  continue;
                }
                const expiresAtMs = typeof c.expiresAtMs === "number" && Number.isFinite(c.expiresAtMs) ? c.expiresAtMs : null;
                if (expiresAtMs !== null && expiresAtMs <= currentMs) continue;
                entry.cookies.set(c.name, {
                  name: c.name,
                  value: c.value,
                  expiresAtMs,
                  secure: c.secure === true,
                  httpOnly: c.httpOnly !== false,
                });
              }
            }
          }
        }
      } catch {
        // 원문 JSON·암호문 조각이 로그로 새지 않도록 고정 사유만 기록한다.
        options.log?.("connection-registry cookies load ignored: invalid cookie store");
      }
    }

    lastProjectionSignature = computeProjectionSignature();
  };

  const importKnownHostsInternal = (hosts: readonly KnownHostEntry[], emitAndSave: boolean): void => {
    let changed = false;
    for (const raw of hosts) {
      if (!raw || typeof raw !== "object") continue;
      if (typeof raw.origin !== "string" || !isRemoteConsoleOrigin(raw.origin)) continue;
      let normalizedOrigin = raw.origin;
      try {
        normalizedOrigin = new URL(raw.origin).origin;
      } catch {
        continue;
      }
      if (forgottenKnownOrigins.has(raw.origin) || forgottenKnownOrigins.has(normalizedOrigin)) continue;
      const parsed = parseOriginHostPort(raw.origin);
      if (!parsed) continue;
      const fp = typeof raw.fingerprint === "string" ? normalizeFingerprint(raw.fingerprint) : "";
      if (!SHA256_HEX_RE.test(fp)) continue;

      const existingByOrigin = [...entries.values()].find((e) => e.origin === raw.origin && e.kind === "remote");
      if (existingByOrigin) {
        // 기동 시 읽기 전용 `known-hosts.json`을 읽을 때는 이미 새 셸 상태 파일에 저장된
        // 지문·이름(재페어링·이름 변경 결과)을 옛 값으로 덮어쓰지 않는다.
        if (!emitAndSave) {
          if (existingByOrigin.knownHostId === null && typeof raw.id === "string" && raw.id.length > 0) {
            existingByOrigin.knownHostId = raw.id;
          }
          continue;
        }
        const nextLabel = sanitizeLabel(typeof raw.label === "string" ? raw.label : "", existingByOrigin.label);
        if (
          existingByOrigin.fingerprint !== fp
          || existingByOrigin.label !== nextLabel
          || existingByOrigin.knownHostId !== (typeof raw.id === "string" ? raw.id : existingByOrigin.knownHostId)
        ) {
          existingByOrigin.fingerprint = fp;
          existingByOrigin.label = nextLabel;
          existingByOrigin.hostname = parsed.hostname;
          existingByOrigin.port = parsed.port;
          existingByOrigin.approved = true;
          if (typeof raw.id === "string" && raw.id.length > 0) existingByOrigin.knownHostId = raw.id;
          syncPinForEntry(existingByOrigin);
          changed = true;
        }
        continue;
      }

      const id = allocateRemoteId(raw.origin, typeof raw.id === "string" ? raw.id : undefined);
      const entry: InternalEntry = {
        id,
        kind: "remote",
        label: sanitizeLabel(typeof raw.label === "string" ? raw.label : "", parsed.hostname),
        origin: raw.origin,
        hostname: parsed.hostname,
        port: parsed.port,
        fingerprint: fp,
        approved: true,
        closed: false,
        requiresJoin: true,
        managedKey: null,
        knownHostId: typeof raw.id === "string" && raw.id.length > 0 ? raw.id : null,
        cookieGeneration: 0,
        cookies: new Map(),
      };
      entries.set(id, entry);
      syncPinForEntry(entry);
      changed = true;
    }

    if (changed && emitAndSave) {
      persistState();
      notifyIfChanged();
    }
  };

  const withCookieLock = async <T>(id: string, work: () => Promise<T> | T): Promise<T> => {
    const previous = cookieLocks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => next);
    cookieLocks.set(id, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (cookieLocks.get(id) === tail) {
        cookieLocks.delete(id);
      }
    }
  };

  const applySetCookieLinesLocked = (entry: InternalEntry, lines: readonly string[]): boolean => {
    const currentMs = now();
    let mutated = false;
    for (const line of lines) {
      const parsed = parseSetCookieForPort(line, entry.port, currentMs);
      if (!parsed) continue;
      if (parsed.action === "delete") {
        if (entry.cookies.delete(parsed.name)) mutated = true;
      } else {
        entry.cookies.set(parsed.cookie.name, parsed.cookie);
        mutated = true;
      }
    }
    return mutated;
  };

  loadFromDisk();

  return {
    listProjections(): readonly ConnectionProjection[] {
      const result: ConnectionProjection[] = [];
      const home = entries.get(HOME_CONNECTION_ID);
      if (home) result.push(toProjection(home));
      for (const entry of entries.values()) {
        if (entry.id === HOME_CONNECTION_ID) continue;
        result.push(toProjection(entry));
      }
      return result;
    },

    homeId(): string | null {
      return entries.has(HOME_CONNECTION_ID) ? HOME_CONNECTION_ID : null;
    },

    preferredId(): string | null {
      if (preferredConnectionId && entries.has(preferredConnectionId)) return preferredConnectionId;
      if (entries.has(HOME_CONNECTION_ID)) return HOME_CONNECTION_ID;
      const first = entries.keys().next().value;
      return typeof first === "string" ? first : null;
    },

    setPreferredId(id: string | null): void {
      if (id !== null && !entries.has(id)) return;
      if (preferredConnectionId === id) return;
      preferredConnectionId = id;
      persistState();
    },

    managedTargetIds(): readonly string[] {
      const ids: string[] = [];
      if (entries.has(HOME_CONNECTION_ID)) ids.push(HOME_CONNECTION_ID);
      for (const entry of entries.values()) {
        if (entry.id !== HOME_CONNECTION_ID && entry.managedKey !== null) {
          ids.push(entry.id);
        }
      }
      return ids;
    },

    get(id: string): RegisteredConnection | null {
      const entry = entries.get(id);
      return entry ? toRegistered(entry) : null;
    },

    findByOrigin(origin: string): RegisteredConnection | null {
      for (const entry of entries.values()) {
        if (entry.origin === origin) return toRegistered(entry);
      }
      return null;
    },

    findByManagedKey(managedKey: string): RegisteredConnection | null {
      for (const entry of entries.values()) {
        if (entry.managedKey === managedKey) return toRegistered(entry);
      }
      return null;
    },

    listInternal(): readonly RegisteredConnection[] {
      return [...entries.values()].map(toRegistered);
    },

    registerHome(input: RegisterHomeInput): RegisteredConnection {
      if (!isLoopbackConsoleOrigin(input.origin)) {
        throw new Error("connection_registry_invalid_home_origin");
      }
      const parsed = parseOriginHostPort(input.origin);
      if (!parsed) throw new Error("connection_registry_invalid_home_origin");

      const existing = entries.get(HOME_CONNECTION_ID);
      const defaultLabel = resolveDefaultHomeConnectionLabel(currentLocale);
      const existingLabel = existing && !isDefaultHomeConnectionLabel(existing.label) ? existing.label : undefined;
      const label = sanitizeLabel(input.label ?? existingLabel ?? defaultLabel, defaultLabel);
      const entry: InternalEntry = existing ?? {
        id: HOME_CONNECTION_ID,
        kind: "home",
        label,
        origin: input.origin,
        hostname: parsed.hostname,
        port: parsed.port,
        fingerprint: null,
        approved: true,
        closed: false,
        requiresJoin: false,
        managedKey: HOME_CONNECTION_ID,
        knownHostId: null,
        cookieGeneration: 0,
        cookies: new Map(),
      };
      entry.label = label;
      entry.origin = input.origin;
      entry.hostname = parsed.hostname;
      entry.port = parsed.port;
      entry.approved = true;
      entry.closed = false;
      entry.requiresJoin = false;
      entry.managedKey = HOME_CONNECTION_ID;
      entries.set(HOME_CONNECTION_ID, entry);
      if (preferredConnectionId === null) preferredConnectionId = HOME_CONNECTION_ID;
      notifyIfChanged();
      return toRegistered(entry);
    },

    setLocale(nextLocale: string): void {
      if (typeof nextLocale !== "string" || nextLocale.trim().length === 0) return;
      currentLocale = nextLocale;
      const home = entries.get(HOME_CONNECTION_ID);
      if (!home || !isDefaultHomeConnectionLabel(home.label)) return;
      const nextLabel = resolveDefaultHomeConnectionLabel(currentLocale);
      if (home.label === nextLabel) return;
      home.label = nextLabel;
      notifyIfChanged();
    },

    syncManagedTargets(targets: readonly RegisterManagedTargetInput[]): void {
      const activeKeys = new Set<string>();
      let changed = false;
      for (const target of targets) {
        if (!target.managedKey || target.managedKey === HOME_CONNECTION_ID) continue;
        activeKeys.add(target.managedKey);
        const parsed = target.origin !== null && isLoopbackConsoleOrigin(target.origin)
          ? parseOriginHostPort(target.origin)
          : null;
        const origin = parsed ? target.origin : null;
        const existing = [...entries.values()].find((e) => e.managedKey === target.managedKey);
        const localKey = origin === null ? null : target.localKey ?? null;
        if (existing) {
          existing.localKey = localKey;
          existing.managedPath = target.path ?? "wsl";
          const nextLabel = sanitizeLabel(target.label, existing.label);
          if (existing.label !== nextLabel || existing.origin !== origin) {
            existing.label = nextLabel;
            existing.origin = origin;
            existing.hostname = parsed?.hostname ?? null;
            existing.port = parsed?.port ?? null;
            changed = true;
          }
          continue;
        }
        const id = allocateManagedId(target.managedKey, target.path);
        entries.set(id, {
          id,
          kind: "remote",
          label: sanitizeLabel(target.label, target.path === "ssh" ? "SSH" : "WSL"),
          origin,
          hostname: parsed?.hostname ?? null,
          port: parsed?.port ?? null,
          fingerprint: null,
          approved: true,
          closed: false,
          requiresJoin: false,
          managedKey: target.managedKey,
          knownHostId: null,
          localKey,
          managedPath: target.path ?? "wsl",
          cookieGeneration: 0,
          cookies: new Map(),
        });
        changed = true;
      }

      for (const [id, entry] of [...entries.entries()]) {
        if (entry.managedKey !== null && entry.managedKey !== HOME_CONNECTION_ID && !activeKeys.has(entry.managedKey)) {
          entries.delete(id);
          changed = true;
        }
      }

      if (changed) {
        persistState();
        notifyIfChanged();
      }
    },

    importKnownHosts(hosts: readonly KnownHostEntry[]): void {
      importKnownHostsInternal(hosts, true);
    },

    upsertRemote(input: RegisterRemoteInput): { readonly connection: RegisteredConnection; readonly repaired: boolean } {
      if (!isRemoteConsoleOrigin(input.origin)) {
        throw new Error("connection_registry_invalid_remote_origin");
      }
      const parsed = parseOriginHostPort(input.origin);
      if (!parsed) throw new Error("connection_registry_invalid_remote_origin");
      const fingerprint = normalizeFingerprint(input.fingerprint);
      if (!SHA256_HEX_RE.test(fingerprint)) {
        throw new Error("connection_registry_invalid_fingerprint");
      }
      const approved = input.approved !== false;
      forgottenKnownOrigins.delete(input.origin);
      try {
        forgottenKnownOrigins.delete(new URL(input.origin).origin);
      } catch {
        // already validated above
      }

      const existing = [...entries.values()].find((e) => e.origin === input.origin && e.kind === "remote");
      if (existing) {
        const fingerprintChanged = existing.fingerprint !== null && existing.fingerprint !== fingerprint;
        existing.hostname = parsed.hostname;
        existing.port = parsed.port;
        existing.fingerprint = fingerprint;
        existing.approved = approved;
        if (fingerprintChanged && existing.cookies.size > 0) {
          // 지문이 바뀌면 옛 신원이 발급한 쿠키는 새 신원에 전달되지 않게 비운다.
          existing.cookies.clear();
          persistCookies();
        }
        if (input.clearClosed) {
          existing.closed = false;
        }
        if (input.knownHostId !== undefined) {
          existing.knownHostId = input.knownHostId;
        }
        syncPinForEntry(existing);
        persistState();
        notifyIfChanged();
        return { connection: toRegistered(existing), repaired: true };
      }

      const id = allocateRemoteId(input.origin, input.id);
      const label = sanitizeLabel(sanitizeAccessLabel(input.label) || input.label, parsed.hostname);
      const entry: InternalEntry = {
        id,
        kind: "remote",
        label,
        origin: input.origin,
        hostname: parsed.hostname,
        port: parsed.port,
        fingerprint,
        approved,
        closed: false,
        requiresJoin: true,
        managedKey: null,
        knownHostId: input.knownHostId ?? null,
        cookieGeneration: 0,
        cookies: new Map(),
      };
      entries.set(id, entry);
      syncPinForEntry(entry);
      persistState();
      notifyIfChanged();
      return { connection: toRegistered(entry), repaired: false };
    },

    async commitRemotePairing(input: CommitRemotePairingInput): Promise<CommitRemotePairingResult> {
      if (!isRemoteConsoleOrigin(input.origin)) {
        return { ok: false, reason: "remote_target_persist_failed" };
      }
      const parsedOrigin = parseOriginHostPort(input.origin);
      if (!parsedOrigin) {
        return { ok: false, reason: "remote_target_persist_failed" };
      }
      let fingerprint: string;
      try {
        fingerprint = normalizeFingerprint(input.fingerprint);
      } catch {
        return { ok: false, reason: "remote_target_persist_failed" };
      }

      // 1. 쿠키 정책을 명부·디스크 변경 전에 전부 선검증한다.
      //    원격 HTTPS join은 하나 이상의 유효한 Secure 쿠키를 내려야 하며,
      //    Domain 속성·포트 불일치·잘못된 형식의 쿠키가 하나라도 있으면 전체를 거절한다.
      if (input.setCookieHeaders.length === 0) {
        return { ok: false, reason: "remote_link_cookie_failed" };
      }
      const currentMs = now();
      const parsedCookies: Array<
        | { readonly action: "set"; readonly cookie: StoredConnectionCookie }
        | { readonly action: "delete"; readonly name: string }
      > = [];
      let setCount = 0;
      for (const line of input.setCookieHeaders) {
        const parsedCookie = parseSetCookieForPort(line, parsedOrigin.port, currentMs);
        if (!parsedCookie) {
          return { ok: false, reason: "remote_link_cookie_failed" };
        }
        if (parsedCookie.action === "set") {
          if (!parsedCookie.cookie.secure) {
            return { ok: false, reason: "remote_link_cookie_failed" };
          }
          setCount += 1;
        }
        parsedCookies.push(parsedCookie);
      }
      if (setCount === 0) {
        return { ok: false, reason: "remote_link_cookie_failed" };
      }

      // 2. 기존 항목 여부 확인 및 잠금 키 결정(같은 연결의 중계 Set-Cookie와 직렬화).
      const existingBeforeLock = [...entries.values()].find((e) => e.origin === input.origin && e.kind === "remote");
      const lockKey = existingBeforeLock?.id ?? `new:${input.origin}`;

      return withCookieLock(lockKey, (): CommitRemotePairingResult => {
        const existing = [...entries.values()].find((e) => e.origin === input.origin && e.kind === "remote");
        const hadIdByOrigin = idByOrigin.has(input.origin);
        const prevIdByOrigin = idByOrigin.get(input.origin);
        const normalizedOrigin = new URL(input.origin).origin;
        const forgottenKeysRemoved: string[] = [];
        for (const candidate of new Set([input.origin, normalizedOrigin])) {
          if (forgottenKnownOrigins.delete(candidate)) forgottenKeysRemoved.push(candidate);
        }
        const restoreForgotten = (): void => {
          for (const key of forgottenKeysRemoved) forgottenKnownOrigins.add(key);
        };

        if (existing) {
          // 기존 항목 스냅샷(저장 실패 시 완전 롤백용)
          const snapshot = {
            hostname: existing.hostname,
            port: existing.port,
            fingerprint: existing.fingerprint,
            approved: existing.approved,
            closed: existing.closed,
            cookieGeneration: existing.cookieGeneration,
            cookies: new Map(existing.cookies),
          };
          const fingerprintChanged = existing.fingerprint !== null && existing.fingerprint !== fingerprint;
          existing.hostname = parsedOrigin.hostname;
          existing.port = parsedOrigin.port;
          existing.fingerprint = fingerprint;
          existing.approved = true;
          if (input.clearClosed) {
            existing.closed = false;
          }
          if (fingerprintChanged) {
            existing.cookies.clear();
          }
          for (const item of parsedCookies) {
            if (item.action === "delete") existing.cookies.delete(item.name);
            else existing.cookies.set(item.cookie.name, item.cookie);
          }
          existing.cookieGeneration += 1;

          let stateWritten = false;
          try {
            persistStateStrict();
            stateWritten = true;
            persistCookiesStrict();
            syncPinForEntry(existing);
          } catch (error: unknown) {
            options.log?.(`connection-registry commitRemotePairing persist failed: ${error instanceof Error ? error.message : String(error)}`);
            existing.hostname = snapshot.hostname;
            existing.port = snapshot.port;
            existing.fingerprint = snapshot.fingerprint;
            existing.approved = snapshot.approved;
            existing.closed = snapshot.closed;
            existing.cookieGeneration = snapshot.cookieGeneration;
            existing.cookies.clear();
            for (const [k, v] of snapshot.cookies.entries()) existing.cookies.set(k, v);
            restoreForgotten();
            if (stateWritten) {
              try { persistStateStrict(); } catch { /* best-effort rollback */ }
            }
            // syncPinForEntry는 메모리 장부(createPinLedger)라 실제로 예외를 던지지 않는다.
            try { syncPinForEntry(existing); } catch { /* best-effort rollback */ }
            return { ok: false, reason: "remote_target_persist_failed" };
          }
          notifyIfChanged();
          return { ok: true, connection: toRegistered(existing), repaired: true };
        }

        const id = allocateRemoteId(input.origin);
        const label = sanitizeLabel(sanitizeAccessLabel(input.label) || input.label, parsedOrigin.hostname);
        const newCookies = new Map<string, StoredConnectionCookie>();
        for (const item of parsedCookies) {
          if (item.action === "delete") newCookies.delete(item.name);
          else newCookies.set(item.cookie.name, item.cookie);
        }
        const entry: InternalEntry = {
          id,
          kind: "remote",
          label,
          origin: input.origin,
          hostname: parsedOrigin.hostname,
          port: parsedOrigin.port,
          fingerprint,
          approved: true,
          closed: false,
          requiresJoin: true,
          managedKey: null,
          knownHostId: null,
          cookieGeneration: 1,
          cookies: newCookies,
        };
        entries.set(id, entry);

        let stateWritten = false;
        try {
          persistStateStrict();
          stateWritten = true;
          persistCookiesStrict();
          syncPinForEntry(entry);
        } catch (error: unknown) {
          options.log?.(`connection-registry commitRemotePairing persist failed: ${error instanceof Error ? error.message : String(error)}`);
          entries.delete(id);
          if (hadIdByOrigin && prevIdByOrigin !== undefined) idByOrigin.set(input.origin, prevIdByOrigin);
          else idByOrigin.delete(input.origin);
          restoreForgotten();
          if (stateWritten) {
            try { persistStateStrict(); } catch { /* best-effort rollback */ }
          }
          // pins.unpin은 메모리 장부(createPinLedger)라 실제로 예외를 던지지 않는다.
          try { options.pins?.unpin(input.origin); } catch { /* best-effort rollback */ }
          return { ok: false, reason: "remote_target_persist_failed" };
        }
        notifyIfChanged();
        return { ok: true, connection: toRegistered(entry), repaired: false };
      });
    },

    rename(id: string, label: string): RegisteredConnection | null {
      const entry = entries.get(id);
      if (!entry) return null;
      const cleaned = sanitizeLabel(label, "");
      if (cleaned.length === 0) return null;
      if (entry.label === cleaned) return toRegistered(entry);
      entry.label = cleaned;
      persistState();
      notifyIfChanged();
      return toRegistered(entry);
    },

    forget(id: string): { readonly removed: boolean; readonly connection: RegisteredConnection | null } {
      const entry = entries.get(id);
      if (!entry || entry.kind === "home" || entry.managedKey !== null) {
        return { removed: false, connection: null };
      }
      const snapshot = toRegistered(entry);
      entries.delete(id);
      if (entry.origin) {
        options.pins?.unpin(entry.origin);
        forgottenKnownOrigins.add(entry.origin);
        try {
          forgottenKnownOrigins.add(new URL(entry.origin).origin);
        } catch {
          // best effort
        }
      }
      if (preferredConnectionId === id) {
        preferredConnectionId = entries.has(HOME_CONNECTION_ID) ? HOME_CONNECTION_ID : null;
      }
      persistState();
      persistCookies();
      notifyIfChanged();
      return { removed: true, connection: snapshot };
    },

    markClosed(id: string): boolean {
      const entry = entries.get(id);
      if (!entry || !entry.requiresJoin) return false;
      if (entry.closed) return true;
      entry.closed = true;
      persistState();
      notifyIfChanged();
      return true;
    },

    clearClosedOnAuthorizedJoin(id: string): boolean {
      const entry = entries.get(id);
      if (!entry || !entry.requiresJoin) return false;
      if (!entry.closed) return true;
      entry.closed = false;
      persistState();
      notifyIfChanged();
      return true;
    },

    withCookieLock,

    snapshotRequestCredentials(id: string): RequestCredentialsSnapshot | null {
      const entry = entries.get(id);
      if (!entry) return null;
      const currentMs = now();
      const pairs: string[] = [];
      for (const [name, cookie] of [...entry.cookies.entries()]) {
        if (cookie.expiresAtMs !== null && cookie.expiresAtMs <= currentMs) {
          entry.cookies.delete(name);
          continue;
        }
        const portMatch = FLEET_CONSOLE_COOKIE_RE.exec(name);
        if (portMatch !== null && (entry.port === null || Number(portMatch[1]) !== entry.port)) {
          continue;
        }
        pairs.push(`${cookie.name}=${cookie.value}`);
      }
      return {
        cookieGeneration: entry.cookieGeneration,
        cookieHeader: pairs.length > 0 ? pairs.join("; ") : null,
        localKey: entry.requiresJoin ? null : entry.localKey ?? null,
      };
    },

    async seedCookiesIfEmpty(
      id: string,
      cookies: readonly { readonly name: string; readonly value: string }[],
    ): Promise<boolean> {
      return withCookieLock(id, () => {
        const entry = entries.get(id);
        if (!entry || entry.cookies.size > 0 || cookies.length === 0) return false;
        let added = false;
        for (const item of cookies) {
          if (!item.name || !item.value) continue;
          const portMatch = FLEET_CONSOLE_COOKIE_RE.exec(item.name);
          if (portMatch !== null && (entry.port === null || Number(portMatch[1]) !== entry.port)) {
            continue;
          }
          entry.cookies.set(item.name, {
            name: item.name,
            value: item.value,
            expiresAtMs: null,
            secure: entry.origin?.startsWith("https:") === true,
            httpOnly: true,
          });
          added = true;
        }
        if (added) persistCookies();
        return added;
      });
    },

    async importLegacyPairingCookie(input: LegacyPairingCookieImportInput): Promise<boolean> {
      return withCookieLock(input.id, () => {
        const entry = entries.get(input.id);
        if (
          !entry
          || entry.kind !== "remote"
          || !entry.requiresJoin
          || !entry.approved
          || !entry.origin
          || !isRemoteConsoleOrigin(entry.origin)
          || entry.port === null
          || !entry.fingerprint
        ) {
          return false;
        }
        let expectedFp: string;
        try {
          expectedFp = normalizeFingerprint(input.expectedFingerprint);
        } catch {
          return false;
        }
        if (!SHA256_HEX_RE.test(expectedFp)) return false;
        if (normalizeFingerprint(entry.fingerprint) !== expectedFp) return false;
        const expectedName = `fleet_console_pairing_${entry.port}`;
        if (input.name !== expectedName) return false;
        if (typeof input.value !== "string" || input.value.length === 0 || /[\r\n\u0000;]/u.test(input.value)) {
          return false;
        }
        if (input.expiresAtMs !== null) {
          if (!Number.isFinite(input.expiresAtMs) || input.expiresAtMs <= now()) return false;
        }
        // 이미 새 셸에 해당 페어링 쿠키가 있으면 덮어쓰지 않는다.
        if (entry.cookies.has(expectedName)) return false;
        entry.cookies.set(expectedName, {
          name: expectedName,
          value: input.value,
          expiresAtMs: input.expiresAtMs,
          secure: true,
          httpOnly: true,
        });
        try {
          persistCookiesStrict();
        } catch {
          entry.cookies.delete(expectedName);
          options.log?.("connection-registry cookie save failed");
          throw new Error("legacy_pairing_cookie_persist_failed");
        }
        return true;
      });
    },

    async commitJoinCookies(
      id: string,
      setCookieHeaders: readonly string[],
      commitOptions: { readonly clearClosed?: boolean; readonly rejectIfClosed?: boolean } = {},
    ): Promise<{ readonly committed: boolean; readonly closed: boolean; readonly cookieGeneration: number }> {
      return withCookieLock(id, () => {
        const entry = entries.get(id);
        if (!entry) return { committed: false, closed: false, cookieGeneration: -1 };
        if (commitOptions.rejectIfClosed && entry.closed) {
          return { committed: false, closed: true, cookieGeneration: entry.cookieGeneration };
        }
        applySetCookieLinesLocked(entry, setCookieHeaders);
        entry.cookieGeneration += 1;
        let closedChanged = false;
        if (commitOptions.clearClosed && entry.closed) {
          entry.closed = false;
          closedChanged = true;
        }
        persistCookies();
        if (closedChanged) {
          persistState();
          notifyIfChanged();
        }
        return { committed: true, closed: entry.closed, cookieGeneration: entry.cookieGeneration };
      });
    },

    async applyRelaySetCookies(
      id: string,
      expectedGeneration: number,
      setCookieHeaders: readonly string[],
    ): Promise<boolean> {
      if (setCookieHeaders.length === 0) return false;
      return withCookieLock(id, () => {
        const entry = entries.get(id);
        if (!entry) return false;
        // 요청이 떠난 뒤 join·재페어링이 쿠키 세대를 올렸으면 늦게 온 Set-Cookie는 버린다.
        if (entry.cookieGeneration !== expectedGeneration) return false;
        const mutated = applySetCookieLinesLocked(entry, setCookieHeaders);
        if (mutated) persistCookies();
        return mutated;
      });
    },

    async clearCookies(id: string): Promise<void> {
      await withCookieLock(id, () => {
        const entry = entries.get(id);
        if (!entry) return;
        entry.cookies.clear();
        entry.cookieGeneration += 1;
        persistCookies();
      });
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    flush(): void {
      persistState();
      persistCookies();
    },
  };
}
