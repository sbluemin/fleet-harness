import type { Readable, Writable } from "node:stream";
import type { DesktopComputerUseMode, DesktopComputerUsePlatform } from "@fleet-console/protocol/desktop";
import type { ComputerUseHostStatus, ComputerUsePermission } from "@fleet-console/protocol/features/computer-use/shared/status";
import type { FleetHelperClient } from "./fleet-helper.js";

/**
 * 헬퍼 프로세스 한 개. 헬퍼는 관리 Desktop이 띄우고, Console은 그 표준 입출력만 중계받는다.
 * `ChildProcess`가 그대로 맞는 좁은 모양이라 테스트는 실제 자식 프로세스를 넘길 수 있다.
 */
export interface HelperProcess {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: (code: number | null) => void): unknown;
}
export type SpawnHelper = (mode: DesktopComputerUseMode) => HelperProcess;

/** 헬퍼를 띄우는 관리 Desktop의 지금 상태. 브라우저 `BrowserExecutionHost`와 같은 판정이다. */
export interface ComputerUseHostState {
  readonly status: ComputerUseHostStatus;
  /** 관리 Desktop의 OS. 지금 연결이 없으면 마지막 hello, 그것도 없으면 예상값. 비관리면 null. */
  readonly platform: DesktopComputerUsePlatform | null;
  readonly osRelease: string | null;
  readonly hostLabel: string | null;
}

export interface ComputerUseWindowIdentity {
  readonly pid: number;
  readonly windowId: number;
  readonly processStartedAt: number;
  readonly title: string;
}

/** 공유 창을 식별하지 못한 이유 중 사람이 고칠 수 있는 것. 비민감 코드만 둔다. */
export type ComputerUseCaptureFailure = "accessibility_permission_required";
export interface ComputerUseResult {
  /** Host-side refusal before native dispatch; never inferred from app text. */
  readonly dispatchBlocked?: true;
  readonly captureWindow?: ComputerUseWindowIdentity | null;
  /** captureWindow가 null일 때만 — 식별 실패가 사람이 고칠 수 있는 권한 문제였는가. */
  readonly captureFailure?: ComputerUseCaptureFailure;
  readonly content: readonly Record<string, unknown>[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}
export interface ComputerUseOpenResult {
  readonly requestDispatched: boolean;
  readonly windowReady: boolean;
  readonly error?: string;
}

export type ResolvedApp = { readonly app: string; readonly appKey?: string; readonly appLabel?: string } | {
  readonly error: "exact_target_required" | "unambiguous_target_required" | "installed_target_required";
};
export interface ComputerUsePermissions {
  readonly accessibility: boolean;
  readonly screenRecording: boolean;
  readonly holder?: string;
}
export type WindowIdentityResult = "matches" | "mismatch" | "unknown";
export interface ComputerUseWindowState {
  readonly identity: WindowIdentityResult;
  readonly onscreen: boolean;
  /** 대상 창이 최소화되어 있는가. Windows 헬퍼만 싣는다 — 없으면 최소화가 아닌 것으로 읽는다. */
  readonly minimized?: boolean;
}
export type ClipboardRestoration = "restored" | "preserved_newer_contents" | "failed";
export interface ClipboardLease { finish(): Promise<ClipboardRestoration> }

export interface ComputerUsePlatform {
  supported(): boolean;
  host(): ComputerUseHostState;
  inspectInstallation(): Promise<boolean>;
  createClient(): FleetHelperClient;
  readPermissions(): Promise<ComputerUsePermissions | null>;
  windowState(target: ComputerUseWindowIdentity): Promise<ComputerUseWindowState>;
  captureStill(target: ComputerUseWindowIdentity, signal: AbortSignal): Promise<Buffer | null>;
  resolveApp(target: string, signal: AbortSignal): Promise<ResolvedApp>;
  openApp(app: string, signal: AbortSignal, activate: boolean): Promise<ComputerUseOpenResult>;
  openPrivacySettings(permissions: readonly ComputerUsePermission[]): Promise<boolean>;
  preparePaste(payload: { readonly text: string; readonly html?: string }, signal: AbortSignal): Promise<ClipboardLease>;
}

export function permissionHolderName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name && name.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(name) ? name : undefined;
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
