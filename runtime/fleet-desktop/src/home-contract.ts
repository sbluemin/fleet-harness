import {
  API_CONTRACT_MINOR,
  API_CONTRACT_PATH,
  judgeApiContract,
  type ApiContractCompatibility,
  type ApiContractInfo,
} from "@fleet-console/protocol/api/contract";
import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";

import { isNewerConsoleVersion, type ReleaseCheckResult } from "./runtime/release-check.js";

/**
 * 집 Console에 요구하는 최소 API 계약 minor.
 * 화면(`runtime/fleet-screen/connection/create-connection.ts` `REQUIRED_API_MINOR`)과 같은 값이다.
 */
export const HOME_REQUIRED_API_MINOR = API_CONTRACT_MINOR;

/**
 * 계약이 없거나 부족한 집 Console은 필수 업데이트이므로 일반 부팅 조회(3초)보다 긴 시간 제한으로 다시 확인한다.
 */
export const REQUIRED_UPDATE_RELEASE_TIMEOUT_MS = 15_000;

const DEFAULT_CONTRACT_PROBE_TIMEOUT_MS = 5_000;

export type HomeContractCheckResult = ApiContractCompatibility | "unreachable";

export interface CheckHomeConsoleContractOptions {
  readonly fetch?: typeof fetch;
  readonly requiredMinor?: number;
  readonly timeoutMs?: number;
}

export interface DownloadedConsoleTarball {
  readonly path: string;
  readonly cleanup: () => Promise<void>;
}

export interface RecoverHomeConsoleOptions {
  readonly installedVersion: () => string | null;
  readonly runningVersion?: () => Promise<string | null>;
  /** 긴 시간 제한(기본 15초)으로 최신 Console 릴리스를 다시 조회한다. */
  readonly checkRelease: (currentVersion: string) => Promise<ReleaseCheckResult>;
  readonly ensureNodeRuntime?: () => Promise<void>;
  /** 기존 sidecar를 내리기 전에 새 릴리스 tarball을 먼저 내려받아 검증한다. */
  readonly downloadTarball: (release: ConsoleReleaseManifest) => Promise<DownloadedConsoleTarball>;
  /** Windows 파일 잠금을 피하기 위해 교체 설치 직전에 구버전 sidecar를 정지한다. */
  readonly stopSidecar: () => Promise<void>;
  readonly installRelease: (release: ConsoleReleaseManifest, tarballPath: string) => Promise<void>;
  /** 설치가 끝난 최신 런타임으로 sidecar를 다시 띄워 Console URL을 돌려준다. */
  readonly startSidecar: () => Promise<string>;
  readonly onProgress?: (
    state: "checking" | "node" | "installing" | "starting",
    detail?: string,
    progress?: number,
  ) => Promise<void>;
  readonly log?: (message: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `/api/v1/contract` 응답 본문을 화면(`create-connection.ts` `parseApiContractInfo`)과
 * 동일한 규칙으로 검증한다. 형식이 어긋나면 `null`(계약 부재)로 본다.
 */
export function parseApiContractInfo(value: unknown): ApiContractInfo | null {
  if (!isRecord(value)) return null;
  if (!isRecord(value.contract) || !isRecord(value.server) || !Array.isArray(value.capabilities)) return null;
  const { major, minor } = value.contract;
  const { id, version } = value.server;
  if (
    typeof major !== "number"
    || !Number.isInteger(major)
    || typeof minor !== "number"
    || !Number.isInteger(minor)
  ) {
    return null;
  }
  if (typeof id !== "string" || typeof version !== "string") return null;
  if (!value.capabilities.every((item) => typeof item === "string")) return null;
  return {
    contract: { major, minor },
    server: { id, version },
    capabilities: [...value.capabilities],
  };
}

/**
 * 집 Console을 띄운 뒤 화면을 싣기 전에 메인 프로세스가 직접 `/api/v1/contract`를 확인한다.
 * - `200` + 유효한 계약: `judgeApiContract(info, requiredMinor)`로 판정(`compatible` / `update-server` / `update-screen`).
 * - `404` 또는 유효하지 않은 계약 본문: 계약 엔드포인트가 없는 옛 Console로 보고 `update-server`를 돌려준다.
 * - 계약이 맞는 설치본에서는 루프백 1회 조회만으로 즉시 `compatible`이 돌아와 추가 대기가 0이다.
 */
export async function checkHomeConsoleContract(
  origin: string,
  options: CheckHomeConsoleContractOptions = {},
): Promise<HomeContractCheckResult> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const requiredMinor = options.requiredMinor ?? HOME_REQUIRED_API_MINOR;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONTRACT_PROBE_TIMEOUT_MS;
  let response: Response;
  try {
    response = await fetcher(`${origin}${API_CONTRACT_PATH}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return "unreachable";
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return judgeApiContract(null, requiredMinor);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return "unreachable";
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return judgeApiContract(null, requiredMinor);
  }
  return judgeApiContract(parseApiContractInfo(parsed), requiredMinor);
}

/**
 * 집 Console의 `/api/v1/status`에서 실행 중인 버전을 읽는다(채택된 구버전 프로세스 판별용).
 * 실패하거나 형식이 맞지 않으면 `null`을 돌려준다.
 */
export async function readHomeRunningVersion(
  origin: string,
  options: { readonly fetch?: typeof fetch; readonly timeoutMs?: number } = {},
): Promise<string | null> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONTRACT_PROBE_TIMEOUT_MS;
  try {
    const response = await fetcher(`${origin}/api/v1/status`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const body = await response.json();
    if (!isRecord(body) || typeof body.version !== "string" || body.version.length === 0) return null;
    return body.version;
  } catch {
    return null;
  }
}

/**
 * 계약이 없거나 부족한 집 Console에 대해 필수 업데이트 회복을 수행한다.
 *
 * 1. 긴 시간 제한으로 최신 릴리스를 다시 조회한다.
 * 2. 새 릴리스가 있으면 기존 sidecar를 내리기 전에 tarball을 먼저 내려받아 검증한 뒤,
 *    구버전 sidecar를 정지 → 설치 → 새 sidecar 기동 순서로 교체한다.
 * 3. 디스크에 이미 실행 중인 프로세스보다 새 설치본이 올라와 있으면(구버전 프로세스 채택)
 *    구버전 sidecar를 정지하고 디스크의 새 설치본으로 다시 띄운다.
 * 4. 새 릴리스가 없거나 조회에 실패하면 `null`을 돌려 진입 화면의 "다시 시도" 안내로 넘긴다.
 */
export async function recoverIncompatibleHomeConsole(
  options: RecoverHomeConsoleOptions,
): Promise<string | null> {
  await options.onProgress?.("checking");
  if (options.ensureNodeRuntime) {
    await options.ensureNodeRuntime();
  }
  const installedVersion = options.installedVersion();
  const check = await options.checkRelease(installedVersion ?? "");
  if (check.release) {
    const release = check.release;
    options.log?.(`home console contract missing; installing required Console ${release.version}`);
    await options.onProgress?.("installing", `Fleet Console ${release.version}`, 0);
    const downloaded = await options.downloadTarball(release);
    try {
      await options.stopSidecar();
      await options.installRelease(release, downloaded.path);
    } finally {
      await downloaded.cleanup().catch(() => {});
    }
    await options.onProgress?.("starting");
    return options.startSidecar();
  }

  // 이미 디스크에 더 새 설치본이 있는데 실행 중이던 옛 프로세스를 채택한 경우 재기동으로 전환한다.
  if (installedVersion && options.runningVersion) {
    const running = await options.runningVersion().catch(() => null);
    if (running && isNewerConsoleVersion(installedVersion, running)) {
      options.log?.(`home console running ${running} behind installed ${installedVersion}; restarting sidecar`);
      await options.onProgress?.("starting");
      await options.stopSidecar();
      return options.startSidecar();
    }
  }

  return null;
}
