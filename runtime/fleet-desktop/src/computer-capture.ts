import { execFile } from "node:child_process";
import { desktopCapturer, shell, systemPreferences, type Streams, type WebContents } from "electron";
import {
  DESKTOP_COMPUTER_CAPTURE_PATH,
  DESKTOP_SCREEN_PERMISSION_PATH,
  DESKTOP_SCREEN_PERMISSION_REPORT_AGENT,
  isDesktopComputerCaptureTarget,
  type DesktopComputerCaptureTarget,
  type DesktopScreenPermissionReason,
  type DesktopScreenPermissionSnapshot,
} from "@fleet-console/protocol/desktop";

import type { BridgeManagedPrepareCaptureInput, BridgeManagedPrepareCaptureResult } from "../bridge/index.js";
import { isAllowedDesktopDocumentUrl, isDesktopAppOrigin } from "./app-scheme.js";

type WindowVerification = "matches" | "mismatch" | "unknown";
export interface WindowVerifier {
  readonly executable: string;
  readonly env: NodeJS.ProcessEnv;
}

export const DEFAULT_CAPTURE_RESERVATION_TTL_MS = 5_000;
/** claim된 뒤 진행 중인 요청 전체의 상한(Windows ARM64 x64 에뮬레이션 .NET single-file 헬퍼 콜드 실행 포함). */
export const DEFAULT_CAPTURE_IN_FLIGHT_TIMEOUT_MS = 20_000;

function verifyWindow(
  verifier: WindowVerifier | undefined,
  target: DesktopComputerCaptureTarget,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<WindowVerification> {
  if (!verifier || signal.aborted || timeoutMs <= 0) return Promise.resolve("unknown");
  return new Promise<WindowVerification>((resolve) => {
    const { pid, windowId, processStartedAt } = target;
    const body = Buffer.from(JSON.stringify({ version: 1, method: "verifyWindowIdentity", params: { pid, windowId, processStartedAt } }));
    const child = execFile(
      verifier.executable,
      ["--platform"],
      { env: verifier.env, signal, timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 4096, windowsHide: true },
      (error, stdout) => {
        if (!error) {
          try {
            const result = JSON.parse(stdout);
            const identity = result?.result?.identity;
            if (result?.version === 1 && result.ok === true && (identity === "matches" || identity === "mismatch")) {
              resolve(identity);
              return;
            }
          } catch { /* A malformed reply is not proof of a mismatch. */ }
        }
        resolve("unknown");
      },
    );
    child.stdin?.on("error", () => resolve("unknown"));
    child.stdin?.end(Buffer.concat([Buffer.from(String(body.length).padStart(8, "0")), body]));
  }).catch(() => "unknown");
}

/** 화면 기록 권한 상태. 창 식별 실패와 권한 부족을 같은 로그 줄에서 가르기 위해 붙인다. 묻지 않고 읽기만 한다. */
function screenAccess(platform: NodeJS.Platform = process.platform): string {
  if (platform !== "darwin" && platform !== "win32") return "not_applicable";
  try { return systemPreferences.getMediaAccessStatus("screen"); } catch { return "unreadable"; }
}

/** macOS가 화면 기록을 막은 상태만 미리보기 사유가 된다. OS 문자열 자체는 나가지 않는다. */
const SCREEN_RECORDING_BLOCKED = new Set(["denied", "not-determined", "restricted"]);
/** macOS가 명시적으로 차단한 상태는 캡처 예약을 열기 전에 바로 사유를 돌려준다. */
const SCREEN_RECORDING_HARD_DENIED = new Set(["denied", "restricted"]);

function screenRecordingReason(platform: NodeJS.Platform = process.platform): DesktopScreenPermissionReason | null {
  if (platform !== "darwin") return null;
  return SCREEN_RECORDING_BLOCKED.has(screenAccess(platform)) ? "screen_recording_permission_required" : null;
}

/** 캡처를 거절하기 전에 사유를 남겨, 렌더러가 실패를 본 뒤에는 이미 읽을 수 있게 한다. 실패해도 캡처 판단은 그대로다. */
async function publishScreenPermission(
  origin: string,
  reason: DesktopScreenPermissionReason | null,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<boolean> {
  const body: DesktopScreenPermissionSnapshot = { reason };
  try {
    const response = await fetchImpl(`${origin}${DESKTOP_SCREEN_PERMISSION_PATH}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: origin, "User-Agent": DESKTOP_SCREEN_PERMISSION_REPORT_AGENT },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      redirect: "error",
    });
    return response.ok;
  } catch {
    return false;
  }
}

type CaptureTargetLookup =
  | { readonly kind: "match"; readonly target: DesktopComputerCaptureTarget }
  | { readonly kind: "mismatch" }
  | { readonly kind: "unavailable" };

async function readCaptureTarget(
  origin: string,
  requestedWindowId: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<CaptureTargetLookup> {
  const response = await fetchImpl(`${origin}${DESKTOP_COMPUTER_CAPTURE_PATH}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    redirect: "error",
  });
  if (!response.ok) return { kind: "unavailable" };
  const body = await response.json() as { targets?: unknown; target?: unknown };
  if (Array.isArray(body.targets)) {
    let hasAnyValid = false;
    for (const entry of body.targets) {
      if (!isDesktopComputerCaptureTarget(entry)) continue;
      hasAnyValid = true;
      if (entry.id === requestedWindowId) return { kind: "match", target: entry };
    }
    return hasAnyValid ? { kind: "mismatch" } : { kind: "unavailable" };
  }
  if (!isDesktopComputerCaptureTarget(body.target)) return { kind: "unavailable" };
  return body.target.id === requestedWindowId
    ? { kind: "match", target: body.target }
    : { kind: "mismatch" };
}

/** 사람이 미리보기에서 누를 때만 연다. 주소는 이 상수뿐이고 요청에서 읽지 않는다. */
const SCREEN_RECORDING_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
const SCREEN_SETTINGS_INTERVAL_MS = 5_000;
let lastScreenSettingsAt = 0;

export function openScreenRecordingSettings(log: (message: string) => void, now = Date.now()): void {
  if (process.platform !== "darwin") { log("computer capture screen recording settings ignored: platform"); return; }
  if (now - lastScreenSettingsAt < SCREEN_SETTINGS_INTERVAL_MS) { log("computer capture screen recording settings ignored: repeated"); return; }
  lastScreenSettingsAt = now;
  void shell.openExternal(SCREEN_RECORDING_SETTINGS_URL).then(
    () => log("computer capture screen recording settings opened"),
    () => log("computer capture screen recording settings failed"),
  );
}

/** 같은 클릭이 겹쳐 와도 OS 안내를 거듭 띄우지 않는 간격. */
const ACCESSIBILITY_REQUEST_INTERVAL_MS = 5_000;
let lastAccessibilityRequestAt = 0;

/**
 * 화면공유 창 식별에 필요한 손쉬운 사용 권한을 Desktop에서 묻는다. 이미 신뢰받으면 안내 없이 true다.
 * 사람이 관리 Console의 미리보기에서 누른 요청만 이 길로 온다.
 */
export function requestAccessibilityPermission(log: (message: string) => void, now = Date.now()): void {
  if (process.platform !== "darwin") { log("computer capture accessibility request ignored: platform"); return; }
  if (now - lastAccessibilityRequestAt < ACCESSIBILITY_REQUEST_INTERVAL_MS) { log("computer capture accessibility request ignored: repeated"); return; }
  lastAccessibilityRequestAt = now;
  let trusted: boolean | "unreadable";
  try { trusted = systemPreferences.isTrustedAccessibilityClient(true); } catch { trusted = "unreadable"; }
  log(`computer capture accessibility requested trusted=${trusted}`);
}

export interface OwnScreenComputerCaptureDeps {
  /** 관리 증명(`managedKey !== null`)이 있는 연결 id만 루프백 origin으로 해석한다. 원격·미관리·오프라인은 null. */
  readonly resolveManagedOrigin: (target: string) => string | null;
  /** 메인 프로세스의 관리 Console 조회 경로(`consoleFetch`). */
  readonly fetch?: typeof fetch;
  readonly verifier?: WindowVerifier;
  readonly log: (message: string) => void;
  readonly platform?: NodeJS.Platform;
  /** 예약된 `getDisplayMedia` 요청이 도착해 claim될 수 있는 시한(ms). */
  readonly reservationTtlMs?: number;
  /** claim된 뒤 진행 중인 요청 전체의 상한(ms). */
  readonly inFlightTimeoutMs?: number;
  /** 단일 헬퍼 검증 호출의 상한(ms). 생략 시 남은 진행 상한을 따른다. */
  readonly verifierTimeoutMs?: number;
  readonly now?: () => number;
}

export interface OwnScreenComputerCapture {
  prepare(input: BridgeManagedPrepareCaptureInput): Promise<BridgeManagedPrepareCaptureResult>;
  clear(): { readonly ok: true };
  isReservationActive(): boolean;
  attach(contents: Pick<WebContents, "mainFrame" | "session">): () => void;
  dispose(): void;
}

interface PendingCaptureReservation {
  readonly id: number;
  readonly target: string;
  readonly origin: string;
  readonly requestedWindowId: string;
  /** 예약된 `getDisplayMedia` 요청이 도착해 claim될 수 있는 시한. */
  readonly expiresAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface InFlightCapture {
  readonly id: number;
  readonly target: string;
  readonly origin: string;
  readonly requestedWindowId: string;
  /** claim된 뒤 진행 중인 요청 전체의 마감 시각. */
  readonly deadlineAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  cancel: () => void;
}

/**
 * 자기 화면 문서(`DESKTOP_SCREEN_PARTITION`)용 1회성 창 미리보기 캡처 제어기.
 *
 * - `shell.managedPrepareCapture({ target, windowId })`가 짧은 도착 시한(`reservationTtlMs`, 기본 5초)의 1회 예약을 건다.
 * - `window-policy.ts`의 `isCaptureReservationActive`와 `session.setDisplayMediaRequestHandler`가
 *   같은 예약·진행 상태를 본다.
 * - `setDisplayMediaRequestHandler`는 예약이 도착 시한 안에 살아 있고, 자기 문서 `mainFrame` +
 *   `fleet-desktop://app` 출처에서 온 영상 전용 요청만 동기적으로 claim한다.
 * - 아직 claim되지 않은 예약이 살아 있는 동안 겹치는 `prepare`는 거절해 다른 창으로 교차 배선되지 않게 막고,
 *   이미 claim되어 검증 중인 요청은 별도 맵에서 추적해 두 번째 예약이 진행 중인 첫 캡처를 끊지 않게 한다.
 * - claim된 뒤에는 도착 타이머를 끄고 별도 진행 상한(`inFlightTimeoutMs`, 기본 20초)으로 전환해
 *   Windows ARM64 헬퍼 첫 콜드 실행을 덮되, 상한 초과·`clear`·이동·종료·선택 변경 시 즉시 중단한다.
 * - 대상 검증은 관리 Console의 `DESKTOP_COMPUTER_CAPTURE_PATH` 조회(`targets` 복수 배열 우선, 구버전 `target` 호환),
 *   화면 권한 사유 게시, 헬퍼 창 신원 전후 검증, 선택 변경 거절을 그대로 수행한다.
 */
export function createOwnScreenComputerCapture(deps: OwnScreenComputerCaptureDeps): OwnScreenComputerCapture {
  const fetchImpl = deps.fetch ?? ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => globalThis.fetch(input, init));
  const platform = deps.platform ?? process.platform;
  const ttlMs = deps.reservationTtlMs ?? DEFAULT_CAPTURE_RESERVATION_TTL_MS;
  const inFlightTimeoutMs = deps.inFlightTimeoutMs ?? DEFAULT_CAPTURE_IN_FLIGHT_TIMEOUT_MS;
  const verifierTimeoutMs = deps.verifierTimeoutMs ?? inFlightTimeoutMs;
  const now = deps.now ?? (() => Date.now());

  const lifetime = new AbortController();
  let disposed = false;
  let reservationSeq = 0;
  let pendingReservation: PendingCaptureReservation | null = null;
  const inFlightCaptures = new Map<number, InFlightCapture>();
  let detachCurrent: (() => void) | null = null;

  const clearPendingReservation = (): void => {
    if (pendingReservation?.timer) {
      clearTimeout(pendingReservation.timer);
      pendingReservation.timer = null;
    }
    pendingReservation = null;
  };

  const removeInFlight = (id: number, abort: boolean): void => {
    const entry = inFlightCaptures.get(id);
    if (!entry) return;
    inFlightCaptures.delete(id);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (abort) entry.cancel();
  };

  const pruneExpired = (): void => {
    const currentNow = now();
    if (pendingReservation !== null && currentNow >= pendingReservation.expiresAt) {
      clearPendingReservation();
    }
    for (const [id, entry] of [...inFlightCaptures]) {
      if (currentNow >= entry.deadlineAt) {
        removeInFlight(id, true);
      }
    }
  };

  const clearAllReservations = (abortInFlight: boolean): void => {
    clearPendingReservation();
    for (const id of [...inFlightCaptures.keys()]) {
      removeInFlight(id, abortInFlight);
    }
  };

  const isReservationActive = (): boolean => {
    if (disposed) return false;
    pruneExpired();
    return pendingReservation !== null || inFlightCaptures.size > 0;
  };

  const clear = (): { readonly ok: true } => {
    clearAllReservations(true);
    return { ok: true };
  };

  const prepare = async (input: BridgeManagedPrepareCaptureInput): Promise<BridgeManagedPrepareCaptureResult> => {
    if (disposed) return { ok: false, reason: "unavailable" };
    pruneExpired();

    if (pendingReservation !== null) {
      deps.log("computer capture prepare rejected: reservation busy");
      return { ok: false, reason: "unavailable" };
    }

    if (platform !== "darwin" && platform !== "win32") {
      deps.log("computer capture prepare rejected: unsupported platform");
      return { ok: false, reason: "unavailable" };
    }

    const origin = deps.resolveManagedOrigin(input.target);
    if (!origin) {
      deps.log("computer capture prepare rejected: unmanaged or offline target");
      return { ok: false, reason: "unavailable" };
    }

    if (platform === "darwin" && SCREEN_RECORDING_HARD_DENIED.has(screenAccess(platform))) {
      if (!await publishScreenPermission(origin, "screen_recording_permission_required", fetchImpl, lifetime.signal)) {
        deps.log("computer capture screen permission unpublished");
      }
      deps.log(`computer capture prepare rejected: screen permission=${screenAccess(platform)}`);
      return { ok: false, reason: "screen-recording-permission" };
    }

    if (disposed) return { ok: false, reason: "unavailable" };
    pruneExpired();
    if (pendingReservation !== null) {
      deps.log("computer capture prepare rejected: reservation busy");
      return { ok: false, reason: "unavailable" };
    }

    const id = ++reservationSeq;
    const entry: PendingCaptureReservation = {
      id,
      target: input.target,
      origin,
      requestedWindowId: input.windowId,
      expiresAt: now() + ttlMs,
      timer: null,
    };
    entry.timer = setTimeout(() => {
      if (pendingReservation?.id === id) {
        clearPendingReservation();
      }
    }, ttlMs);
    entry.timer.unref?.();
    pendingReservation = entry;
    return { ok: true, expiresInMs: ttlMs };
  };

  const attach = (contents: Pick<WebContents, "mainFrame" | "session">): () => void => {
    detachCurrent?.();
    const attachAbort = new AbortController();
    let detached = false;

    contents.session.setDisplayMediaRequestHandler((request, callback) => {
      pruneExpired();
      const active = pendingReservation;
      if (disposed || attachAbort.signal.aborted || !active) {
        deps.log("computer capture rejected: reservation inactive");
        try {
          callback({});
        } catch {
          /* Electron 43 rejects videoRequested with an empty stream by throwing from callback({}). */
        }
        return;
      }

      // 1회성 예약을 동기적으로 소비해 두 번째 동시·연속 요청이 재사용하지 못하게 하고,
      // 도착 시한 타이머를 해제한 뒤 별도 진행 상한으로 전환한다.
      clearPendingReservation();

      const requestAbort = new AbortController();
      const requestSignal = AbortSignal.any([lifetime.signal, attachAbort.signal, requestAbort.signal]);
      const deadlineAt = now() + inFlightTimeoutMs;

      let answered = false;
      const respond: typeof callback = (streams: Streams) => {
        if (answered) return;
        answered = true;
        removeInFlight(active.id, false);
        try {
          callback(streams);
        } catch (error: unknown) {
          if (Object.keys(streams).length > 0) throw error;
          /* Electron 43 rejects videoRequested with an empty stream by throwing from callback({}). */
        }
      };
      const cancelInFlight = (): void => {
        if (!requestAbort.signal.aborted) requestAbort.abort();
        respond({});
      };

      const inFlight: InFlightCapture = {
        id: active.id,
        target: active.target,
        origin: active.origin,
        requestedWindowId: active.requestedWindowId,
        deadlineAt,
        timer: null,
        cancel: cancelInFlight,
      };
      inFlightCaptures.set(active.id, inFlight);

      const frame = request.frame;
      const sameFrame = () =>
        !requestSignal.aborted
        && frame !== null
        && request.frame === frame
        && frame === contents.mainFrame
        && typeof frame.url === "string"
        && isAllowedDesktopDocumentUrl(frame.url, "main");

      if (
        !sameFrame()
        || !isDesktopAppOrigin(request.securityOrigin)
        || !request.videoRequested
        || request.audioRequested
      ) {
        deps.log("computer capture rejected: request scope");
        respond({});
        return;
      }

      inFlight.timer = setTimeout(() => {
        if (inFlightCaptures.get(active.id) === inFlight) {
          deps.log("computer capture rejected: in-flight timeout");
          removeInFlight(active.id, true);
        }
      }, inFlightTimeoutMs);
      inFlight.timer.unref?.();

      void (async () => {
        const remainingInFlightMs = (): number => Math.max(0, inFlight.deadlineAt - now());

        const stillCurrent = () =>
          sameFrame()
          && inFlightCaptures.get(active.id) === inFlight
          && remainingInFlightMs() > 0
          && deps.resolveManagedOrigin(active.target) === active.origin;

        // The renderer reads the permission reason after getDisplayMedia rejects.
        if (!await publishScreenPermission(active.origin, screenRecordingReason(platform), fetchImpl, requestSignal)) {
          deps.log("computer capture screen permission unpublished");
        }

        const readTarget = async (): Promise<CaptureTargetLookup> => {
          if (!stillCurrent()) return { kind: "unavailable" };
          return readCaptureTarget(active.origin, active.requestedWindowId, fetchImpl, requestSignal);
        };

        const initialLookup = await readTarget();
        if (initialLookup.kind === "unavailable") {
          deps.log(`computer capture rejected: window identity unavailable, screen permission=${screenAccess(platform)}`);
          respond({});
          return;
        }
        if (initialLookup.kind === "mismatch") {
          deps.log("computer capture rejected: selection changed");
          respond({});
          return;
        }
        const target = initialLookup.target;

        // Electron 자신의 TCC 요청을 거친다. 목록은 floating 창을 생략할 수 있어 식별의 근거가 아니다.
        const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } });
        const source = sources.find((candidate) => candidate.id === `window:${target.windowId}:0`);
        // Windows는 목록의 정확한 `window:<hwnd>:0` 존재(HWND 하위 32비트 = Electron 소스 ID)에 더해 헬퍼로 pid+생성시각+HWND 세대를 전후 검증한다.
        const verifiesIdentity = platform === "darwin" || platform === "win32";
        if (platform !== "darwin" && !source) {
          deps.log(`computer capture rejected: exact window source unavailable, screen permission=${screenAccess(platform)}`);
          respond({});
          return;
        }

        const matchesWindow = async (): Promise<boolean> => {
          if (!stillCurrent()) return false;
          const budgetMs = Math.min(verifierTimeoutMs, remainingInFlightMs());
          if (budgetMs <= 0) {
            deps.log(`computer capture rejected: in-flight timeout, screen permission=${screenAccess(platform)}`);
            return false;
          }
          const verification = await verifyWindow(deps.verifier, target, requestSignal, budgetMs);
          if (verification === "matches") return true;
          const reason = verification === "mismatch" ? "window owner changed or closed" : "window verification unavailable";
          deps.log(`computer capture rejected: ${reason}, screen permission=${screenAccess(platform)}`);
          return false;
        };

        if (verifiesIdentity && !await matchesWindow()) { respond({}); return; }
        const currentLookup = await readTarget();
        if (
          currentLookup.kind !== "match"
          || currentLookup.target.id !== target.id
          || currentLookup.target.pid !== target.pid
          || currentLookup.target.windowId !== target.windowId
          || currentLookup.target.processStartedAt !== target.processStartedAt
          || !stillCurrent()
        ) {
          deps.log("computer capture rejected: selection changed");
          respond({});
          return;
        }
        if (verifiesIdentity && !await matchesWindow()) { respond({}); return; }
        if (!stillCurrent()) { respond({}); return; }

        deps.log(`computer capture source selected window=${target.windowId} listed=${source ? "yes" : "no"}, screen permission=${screenAccess(platform)}`);
        respond({ video: { id: `window:${target.windowId}:0`, name: target.title } });
      })().catch((error: unknown) => {
        if (!answered) {
          deps.log(`computer capture failed: ${error instanceof Error ? error.message : typeof error === "string" ? error : "unknown"}, screen permission=${screenAccess(platform)}`);
          respond({});
        }
      }).finally(() => {
        if (inFlightCaptures.get(active.id) === inFlight) removeInFlight(active.id, false);
      });
    }, { useSystemPicker: false });

    const detach = (): void => {
      if (detached) return;
      detached = true;
      attachAbort.abort();
      clearAllReservations(true);
      try {
        contents.session.setDisplayMediaRequestHandler(null);
      } catch { /* 세션이 이미 내려갔다. */ }
      if (detachCurrent === detach) detachCurrent = null;
    };
    detachCurrent = detach;
    return detach;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    lifetime.abort();
    detachCurrent?.();
    clearAllReservations(true);
  };

  return {
    prepare,
    clear,
    isReservationActive,
    attach,
    dispose,
  };
}
