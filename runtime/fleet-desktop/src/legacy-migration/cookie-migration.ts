import fs from "node:fs";
import path from "node:path";

import { normalizeFingerprint } from "@fleet-console/protocol/remote";

import {
  COOKIE_FILE_MODE,
  type ConnectionRegistry,
  type KnownHostEntry,
  type RegisteredConnection,
} from "../connection-registry.js";
import { isRemoteConsoleOrigin } from "../console-links.js";
import { pinHostname } from "../remote-access.js";

/**
 * 구 셸(`session.defaultSession`)의 원격 Console 페어링 쿠키를 새 셸의
 * `desktop-relay-cookies.json`으로 1회성 이전한다(`src/legacy-migration/cookie-migration.ts`).
 *
 * 보안·신뢰 불변식(사령관 점검 다섯):
 * 1. 오직 `known-hosts.json`에 등록된 원격 출처의 `fleet_console_pairing_<port>` 쿠키만
 *    해당 출처의 저장된 SHA-256 지문에 묶어 이전한다. 세션 쿠키(`fleet_console_session_*`),
 *    형제 포트 쿠키, 기타 쿠키, 미등록 출처, 비보안·도메인 범위 쿠키는 모두 거절한다.
 * 2. userData의 완료 표식(`desktop-legacy-cookie-migration.json`)으로 정확히 한 번만 실행된다.
 *    이전 뒤 새 셸에서 서버를 잊어도 다음 기동에 옛 저장소에서 되살아나지 않는다.
 * 3. 옛 저장소(`session.defaultSession.cookies`와 `known-hosts.json`)는 읽기만 한다.
 *    옛 셸로 되돌아가도 기존 페어링이 그대로 유지된다.
 * 4. 쿠키 값·출처·지문·원문 오류 메시지는 로그·표식 파일·반환값 어디에도 남기지 않는다
 *    (개수와 불투명 연결 id만 기록).
 * 5. `known-hosts.json`에 유효한 원격 호스트가 없거나 이미 완료된 경우 `readLegacyCookies`
 *    (`session.defaultSession.cookies.get`)를 단 한 번도 호출하지 않아 macOS 키체인에 닿지 않는다.
 */

const SHA256_HEX_RE = /^[0-9A-F]{64}$/u;
const LEGACY_COOKIE_MIGRATION_MARKER = "desktop-legacy-cookie-migration.json";
const MAX_CONSECUTIVE_FAILURES = 3;

export interface LegacyCookieLike {
  readonly name: string;
  readonly value: string;
  readonly domain?: string;
  readonly hostOnly?: boolean;
  readonly path?: string;
  readonly secure?: boolean;
  readonly httpOnly?: boolean;
  readonly expirationDate?: number;
}

export interface LegacyCookieMigrationFs {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: "utf8"): string;
  mkdirSync(dirPath: string, options: { recursive: true }): unknown;
  writeFileSync(
    filePath: string,
    content: string,
    options: { readonly encoding: "utf8"; readonly mode?: number },
  ): void;
  renameSync(oldPath: string, newPath: string): void;
  chmodSync?(filePath: string, mode: number): void;
}

export interface LegacyPairingCookieMigrationOptions {
  /** Electron `userData` 디렉터리(1회 완료 표식 저장 위치). */
  readonly userDataDir: string;
  /** 기존 Console의 `known-hosts.json` 경로(읽기 전용). */
  readonly knownHostsPath: string;
  /** 새 셸의 연결 명부(지문·포트 대조 후 페어링 쿠키만 저장). */
  readonly registry: Pick<ConnectionRegistry, "findByOrigin" | "importLegacyPairingCookie">;
  /**
   * 옛 셸 세션(`session.defaultSession.cookies.get`) 읽기 전용 조회기.
   * `known-hosts.json`에 유효한 원격 호스트가 없으면 단 한 번도 호출하지 않는다.
   */
  readonly readLegacyCookies: (origin: string) => Promise<readonly LegacyCookieLike[]>;
  /** 1회 완료 표식 파일 경로(기본 `<userDataDir>/desktop-legacy-cookie-migration.json`). */
  readonly markerPath?: string;
  readonly fileSystem?: LegacyCookieMigrationFs;
  readonly now?: () => number;
  /** 쿠키 값·출처·원문 오류를 절대 받지 않는 진단 로거. */
  readonly log?: (message: string) => void;
}

export type LegacyPairingCookieMigrationResult =
  | { readonly status: "already_completed" }
  | { readonly status: "abandoned"; readonly attempts: number }
  | { readonly status: "no_known_hosts" }
  | {
      readonly status: "migrated";
      readonly inspectedHosts: number;
      readonly migratedCount: number;
      readonly migratedIds: readonly string[];
    }
  | {
      readonly status: "failed";
      readonly attempts: number;
      readonly failedHosts: number;
      readonly migratedCount: number;
      readonly migratedIds: readonly string[];
    };

interface MigrationMarkerFile {
  readonly schemaVersion: 1;
  readonly status: "completed" | "failed" | "abandoned";
  readonly updatedAt: string;
  readonly attempts?: number;
  readonly inspectedHosts?: number;
  readonly migratedCount?: number;
}

interface ValidatedKnownRemoteHost {
  readonly rawOrigin: string;
  readonly origin: string;
  readonly hostname: string;
  readonly port: number;
  readonly fingerprint: string;
}

export function legacyPairingCookieName(port: number): string {
  return `fleet_console_pairing_${port}`;
}

type KnownHostsLoadResult =
  | { readonly ok: true; readonly hosts: readonly ValidatedKnownRemoteHost[] }
  | { readonly ok: false };

function isEnoentError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === "object"
    && "code" in error
    && (error as { readonly code?: unknown }).code === "ENOENT",
  );
}

function loadValidatedKnownHosts(
  fileSystem: LegacyCookieMigrationFs,
  knownHostsPath: string,
): KnownHostsLoadResult {
  if (!fileSystem.existsSync(knownHostsPath)) return { ok: true, hosts: [] };
  let rawText: string;
  try {
    rawText = fileSystem.readFileSync(knownHostsPath, "utf8");
  } catch (error: unknown) {
    if (isEnoentError(error)) return { ok: true, hosts: [] };
    return { ok: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false };
  const doc = parsed as { readonly version?: unknown; readonly hosts?: unknown };
  if (doc.version !== 1 || !Array.isArray(doc.hosts)) return { ok: false };

  const seenOrigins = new Set<string>();
  const valid: ValidatedKnownRemoteHost[] = [];
  for (const raw of doc.hosts as readonly KnownHostEntry[]) {
    if (!raw || typeof raw !== "object") continue;
    if (typeof raw.origin !== "string" || !isRemoteConsoleOrigin(raw.origin)) continue;
    let url: URL;
    try {
      url = new URL(raw.origin);
    } catch {
      continue;
    }
    if (url.protocol !== "https:") continue;
    const port = url.port === "" ? 443 : Number(url.port);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) continue;
    if (typeof raw.fingerprint !== "string") continue;
    let fingerprint: string;
    try {
      fingerprint = normalizeFingerprint(raw.fingerprint);
    } catch {
      continue;
    }
    if (!SHA256_HEX_RE.test(fingerprint)) continue;
    if (seenOrigins.has(url.origin)) continue;
    seenOrigins.add(url.origin);
    valid.push({
      rawOrigin: raw.origin,
      origin: url.origin,
      hostname: pinHostname(url.hostname),
      port,
      fingerprint,
    });
  }
  return { ok: true, hosts: valid };
}

/**
 * 구 셸 세션에서 읽은 쿠키 목록 중 이 원격 호스트의 페어링 쿠키 1건만 엄격하게 고른다.
 * - `fleet_console_pairing_<port>` 이름 정확 일치(세션·형제 포트·기타 쿠키 전부 배제)
 * - `Secure` 필수, 호스트 한정(`hostOnly !== false`, 점 접두 도메인 배제, 호스트명 일치)
 * - `Path`가 있으면 `/`만 허용, 만료 시각이 있으면 아직 유효해야 한다.
 */
export function selectLegacyPairingCookie(
  cookies: readonly LegacyCookieLike[],
  host: Pick<ValidatedKnownRemoteHost, "hostname" | "port">,
  nowMs: number,
): { readonly name: string; readonly value: string; readonly expiresAtMs: number | null } | null {
  const expectedName = legacyPairingCookieName(host.port);
  for (const cookie of cookies) {
    if (!cookie || typeof cookie !== "object") continue;
    if (cookie.name !== expectedName) continue;
    if (typeof cookie.value !== "string" || cookie.value.length === 0 || /[\r\n\u0000;]/u.test(cookie.value)) {
      continue;
    }
    if (cookie.secure !== true) continue;
    if (cookie.hostOnly === false) continue;
    if (typeof cookie.domain === "string") {
      if (cookie.domain.startsWith(".")) continue;
      if (pinHostname(cookie.domain) !== host.hostname) continue;
    }
    if (typeof cookie.path === "string" && cookie.path.length > 0 && cookie.path !== "/") {
      continue;
    }
    let expiresAtMs: number | null = null;
    if (cookie.expirationDate !== undefined) {
      if (typeof cookie.expirationDate !== "number" || !Number.isFinite(cookie.expirationDate)) continue;
      expiresAtMs = Math.floor(cookie.expirationDate * 1000);
      if (expiresAtMs <= nowMs) continue;
    }
    return { name: expectedName, value: cookie.value, expiresAtMs };
  }
  return null;
}

function readMarker(
  fileSystem: LegacyCookieMigrationFs,
  markerPath: string,
): MigrationMarkerFile | null {
  if (!fileSystem.existsSync(markerPath)) return null;
  try {
    const parsed = JSON.parse(fileSystem.readFileSync(markerPath, "utf8")) as Partial<MigrationMarkerFile>;
    if (
      parsed
      && parsed.schemaVersion === 1
      && (parsed.status === "completed" || parsed.status === "failed" || parsed.status === "abandoned")
    ) {
      return parsed as MigrationMarkerFile;
    }
  } catch {
    // 손상된 표식은 없는 것으로 취급한다.
  }
  return null;
}

function writeMarkerAtomic(
  fileSystem: LegacyCookieMigrationFs,
  markerPath: string,
  payload: MigrationMarkerFile,
): void {
  const tmpPath = `${markerPath}.tmp`;
  fileSystem.mkdirSync(path.dirname(markerPath), { recursive: true });
  fileSystem.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: COOKIE_FILE_MODE,
  });
  fileSystem.chmodSync?.(tmpPath, COOKIE_FILE_MODE);
  fileSystem.renameSync(tmpPath, markerPath);
}

function findMatchingRegistryEntry(
  registry: Pick<ConnectionRegistry, "findByOrigin">,
  host: ValidatedKnownRemoteHost,
): RegisteredConnection | null {
  const entry = registry.findByOrigin(host.rawOrigin) ?? registry.findByOrigin(host.origin);
  if (!entry) return null;
  if (entry.kind !== "remote" || !entry.requiresJoin || !entry.approved) return null;
  if (entry.port !== host.port || !entry.fingerprint) return null;
  let entryFp: string;
  try {
    entryFp = normalizeFingerprint(entry.fingerprint);
  } catch {
    return null;
  }
  if (entryFp !== host.fingerprint) return null;
  return entry;
}

/**
 * 구 셸(`session.defaultSession`)에 남아 있는 원격 Console 페어링 쿠키를
 * `known-hosts.json`의 출처·지문에 대조해 새 셸의 연결 쿠키 저장소로 1회성 이전한다.
 */
export async function migrateLegacyPairingCookies(
  options: LegacyPairingCookieMigrationOptions,
): Promise<LegacyPairingCookieMigrationResult> {
  const fileSystem = options.fileSystem ?? fs;
  const now = options.now ?? (() => Date.now());
  const markerPath = options.markerPath ?? path.join(options.userDataDir, LEGACY_COOKIE_MIGRATION_MARKER);

  // 1. 완료·포기 표식이 이미 있으면 `known-hosts.json`도 옛 쿠키 저장소도 열지 않는다.
  const existingMarker = readMarker(fileSystem, markerPath);
  if (existingMarker?.status === "completed") {
    return { status: "already_completed" };
  }
  if (existingMarker?.status === "abandoned") {
    return { status: "abandoned", attempts: existingMarker.attempts ?? MAX_CONSECUTIVE_FAILURES };
  }

  const currentMs = now();
  const timestamp = new Date(currentMs).toISOString();

  const recordFailureAttempt = (
    inspectedHosts: number,
    failedHosts: number,
    migratedIds: readonly string[],
    reason: "known-hosts" | "hosts",
  ): LegacyPairingCookieMigrationResult => {
    const attempts = (existingMarker?.attempts ?? 0) + 1;
    const nextStatus = attempts >= MAX_CONSECUTIVE_FAILURES ? "abandoned" : "failed";
    try {
      writeMarkerAtomic(fileSystem, markerPath, {
        schemaVersion: 1,
        status: nextStatus,
        updatedAt: timestamp,
        attempts,
        inspectedHosts,
        migratedCount: migratedIds.length,
      });
    } catch {
      options.log?.("legacy-cookie-migration marker write failed");
    }
    if (reason === "known-hosts") {
      options.log?.(`legacy-cookie-migration known-hosts read/parse ${nextStatus} attempts=${attempts}`);
    } else {
      options.log?.(
        `legacy-cookie-migration ${nextStatus} attempts=${attempts} failedHosts=${failedHosts} migrated=${migratedIds.length}`,
      );
    }
    if (nextStatus === "abandoned") {
      return { status: "abandoned", attempts };
    }
    return {
      status: "failed",
      attempts,
      failedHosts,
      migratedCount: migratedIds.length,
      migratedIds,
    };
  };

  // 2. `known-hosts.json`을 읽고 검사한다.
  //    - 읽기·해석 실패는 "원격 없음"으로 치지 않고 실패 시도로 센다(3회 연속 실패 시 abandoned).
  //    - 파일이 없거나 유효한 원격 호스트가 0개면 옛 쿠키 저장소를 열지 않고(키체인 미접촉) completed 표식을 남긴다.
  const knownHostsLoad = loadValidatedKnownHosts(fileSystem, options.knownHostsPath);
  if (!knownHostsLoad.ok) {
    return recordFailureAttempt(0, 0, [], "known-hosts");
  }
  const knownHosts = knownHostsLoad.hosts;
  if (knownHosts.length === 0) {
    try {
      writeMarkerAtomic(fileSystem, markerPath, {
        schemaVersion: 1,
        status: "completed",
        updatedAt: timestamp,
        inspectedHosts: 0,
        migratedCount: 0,
      });
    } catch {
      options.log?.("legacy-cookie-migration marker write failed");
    }
    options.log?.("legacy-cookie-migration completed inspected=0 migrated=0 ids=none");
    return { status: "no_known_hosts" };
  }

  // 명부에 동일 출처·동일 지문으로 등록된 원격 항목만 대상으로 삼는다.
  const matched: Array<{ readonly host: ValidatedKnownRemoteHost; readonly entry: RegisteredConnection }> = [];
  for (const host of knownHosts) {
    const entry = findMatchingRegistryEntry(options.registry, host);
    if (entry) matched.push({ host, entry });
  }

  const migratedIds: string[] = [];
  let failedHosts = 0;

  // 3. 일치하는 원격 호스트에 한해 읽기 전용으로 옛 페어링 쿠키만 조회한다.
  for (const { host, entry } of matched) {
    let legacyCookies: readonly LegacyCookieLike[];
    try {
      legacyCookies = await options.readLegacyCookies(host.origin);
    } catch {
      // 원문 오류 메시지는 기록하지 않는다(불투명 연결 id만).
      failedHosts += 1;
      options.log?.(`legacy-cookie-migration read failed id=${entry.id}`);
      continue;
    }
    const pairingCookie = selectLegacyPairingCookie(legacyCookies, host, currentMs);
    if (!pairingCookie) continue;
    let imported: boolean;
    try {
      imported = await options.registry.importLegacyPairingCookie({
        id: entry.id,
        expectedFingerprint: host.fingerprint,
        name: pairingCookie.name,
        value: pairingCookie.value,
        expiresAtMs: pairingCookie.expiresAtMs,
      });
    } catch {
      failedHosts += 1;
      options.log?.(`legacy-cookie-migration persist failed id=${entry.id}`);
      continue;
    }
    if (imported) {
      migratedIds.push(entry.id);
    }
  }

  if (failedHosts > 0) {
    return recordFailureAttempt(matched.length, failedHosts, migratedIds, "hosts");
  }

  // 4. 모든 대상 호스트를 정상 확인했으므로 완료 표식을 남겨 다음 기동부터 건너뛴다.
  try {
    writeMarkerAtomic(fileSystem, markerPath, {
      schemaVersion: 1,
      status: "completed",
      updatedAt: timestamp,
      inspectedHosts: matched.length,
      migratedCount: migratedIds.length,
    });
  } catch {
    options.log?.("legacy-cookie-migration marker write failed");
  }

  options.log?.(
    `legacy-cookie-migration completed inspected=${matched.length} migrated=${migratedIds.length} ids=${migratedIds.join(",") || "none"}`,
  );

  return {
    status: "migrated",
    inspectedHosts: matched.length,
    migratedCount: migratedIds.length,
    migratedIds,
  };
}
