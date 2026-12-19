import { randomUUID } from "node:crypto";
import path from "node:path";
import { marked } from "marked";
import type { AgentToolSpec } from "@fleet-console/agent-runtime/tools";
import type { DesktopComputerRecordTarget, DesktopRecordCommand, DesktopRecordReply } from "@fleet-console/protocol/desktop";
import type { ComputerUseRelayHub } from "./desktop-relay.js";
import { FleetHelperError, normalizeAppKey, type FleetHelperClient, type Frame, type HelperElement, type HelperHello, type HelperWindow, type SnapshotWindow } from "../runtime/fleet-helper.js";
import type { ClipboardLease, ClipboardRestoration, ComputerUseCaptureFailure, ComputerUseHostState, ComputerUsePermissions, ComputerUsePlatform, ComputerUseResult, ComputerUseWindowIdentity, ComputerUseWindowState, ResolvedApp } from "../runtime/platform.js";
import { COMPUTER_USE_PERMISSIONS, type ComputerUseOs, type ComputerUsePermission, type ComputerUseSettingsStatus } from "@fleet-console/protocol/features/computer-use/shared/status";
import { computerUseTools, computerUseToolsFor } from "./computer-use-tools.js";
import { dragPoint, InvalidComputerUseParameters, isElementId, parseDeviceInput, type Action, type ActionArgs, type DeviceTool, type OpenArgs, type Point, type StateArgs, type VerifyArgs } from "./computer-use-input.js";
import { textResult, gateResult, nativeRole, offeredAction, renderAction, renderApps, renderError, renderOpen, renderSessionEnd, renderSessionStatus, renderState, renderVerify, windowLine } from "./computer-use-render.js";

const IDLE_TIMEOUT_MS = 5 * 60_000;
/** 같은 권한의 macOS 요청 창은 이 간격 안에서 한 번만 띄운다. 에이전트가 거듭 호출해도 창이 쌓이지 않게 한다. */
const PERMISSION_REQUEST_INTERVAL_MS = 5 * 60_000;
/** Desktop relay 상한(16) 중 `--platform`·`--paste-lease` 여유를 남긴 동시 활성 세션 상한. */
export const MAX_CONCURRENT_OPERATORS = 8;
const WINDOWS_AUMID = /^[A-Za-z0-9][A-Za-z0-9._-]*_[a-z0-9]{13}![A-Za-z0-9._-]+$/u;

/** 이번 호출에서 Fleet이 요청 창을 띄웠는지("requested"), 간격 안이라 건너뛰었는지("recent"). 모르면 없음. */
export type PermissionRequestOutcome = "requested" | "recent";
const ACTION_NAMES = new Set<string>(computerUseTools[3].inputSchema.properties.action.enum);
interface Caller { actor?: string; canDeliver?: () => boolean }
type IssuedElement = Pick<HelperElement, "role" | "actions" | "settable">;
interface KnownWindow { id: string; identity: string; issued: Map<string, IssuedElement>; closed: boolean }
interface View { id: string; frame: Frame; width: number; height: number }
interface DeviceOutput { result: ComputerUseResult; code: string }
export interface ComputerUseRecentCall { tool: DeviceTool; action?: Action; code: string }

/** 현재 기기를 사용 중인 조작자 스냅숏. `id`는 세대별 불투명 중지 핸들이며 재사용되지 않는다. */
export interface ActiveComputerUseOperator {
  readonly id: string;
  readonly owner: string;
  readonly apps: readonly string[];
}

export type ComputerUseCaptureTarget = ComputerUseWindowIdentity & { readonly owner: string };
export interface ComputerUseCaptureUnavailable {
  readonly owner: string;
  readonly reason: ComputerUseCaptureFailure;
}

type DeliveryFailure = "timeout" | null;
type SharedResource = "foreground" | "clipboard";
const RESOURCE_ORDER: readonly SharedResource[] = ["foreground", "clipboard"];

export interface ComputerUseStatus {
  readonly enabled: boolean;
  readonly supported: boolean;
  readonly installation: "unchecked" | "available" | "missing" | "unsupported";
  readonly warning: string | null;
  readonly state: "off" | "idle" | "starting" | "ready" | "running" | "stopping";
  readonly activeTool: string | null;
  readonly elapsedMs: number;
  readonly stage: string | null;
  readonly apps: readonly string[];
  readonly cleanupStatus: "not_requested" | "not_needed" | "notified" | "failed";
  readonly threadReleaseStatus: "not_requested" | "not_needed";
  readonly cleanupFailure: DeliveryFailure;
  readonly captureStopped: "unverified";
  readonly error: string | null;
  readonly lastCall: { readonly tool: string; readonly outcome: string; readonly elapsedMs: number; readonly error: string | null } | null;
}

export interface ComputerUseDiagnostic {
  tool: string;
  scope: "model_output";
  phase: "end";
  elapsedMs: number;
  outcome: "error" | "returned" | "unknown";
  error?: string;
  textChars: number;
  imageCount: number;
  imageBytes: number;
}

interface AppTarget {
  readonly appKey: string;
  readonly explicitAppKey: boolean;
  readonly appLabel: string;
  readonly normalizedPath?: string;
}

interface AppLease {
  appKey: string;
  explicitAppKey: boolean;
  readonly owner: string;
  appLabel: string;
  normalizedPath?: string;
}

interface FrontRetry {
  actor: string;
  window: string;
  expires: number;
  focusToken?: string;
  finish?: () => Promise<void>;
  observed?: { targets: Set<string>; view?: string };
}

interface WindowGrant {
  readonly actor: string;
  readonly lease: AppLease;
  recording?: { readonly id: string; readonly controller: AbortController };
}

interface CallerSession {
  grant?: WindowGrant;
  frontRetry?: FrontRetry;
  readonly id: string;
  readonly owner: string;
  readonly lifetime: AbortController;
  readonly windows: Map<string, KnownWindow>;
  readonly liveWindows: Map<string, KnownWindow>;
  readonly leasedAppKeys: Set<string>;
  readonly actors: Set<string>;
  client: FleetHelperClient | null;
  unsubscribeClient: (() => void) | null;
  established: boolean;
  busy: boolean;
  starting: boolean;
  stopping: boolean;
  stoppingPromise: Promise<void> | null;
  activeTool: string | null;
  startedAt: number | null;
  stage: string | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  clipboardCleanup: Promise<ClipboardRestoration | undefined> | null;
  captureTarget: ComputerUseCaptureTarget | null;
  captureUnavailable: ComputerUseCaptureFailure | null;
}

class AppBusyError extends Error {
  constructor(
    readonly appLabel: string,
    readonly hint = "Another session is currently using this app. Work with a different app, wait until it finishes, or stop that session in Settings.",
  ) { super("computer_use_app_busy"); }
}

class ConcurrencyUnsupportedError extends Error {
  constructor() { super("computer_use_busy"); }
}

interface ResourceWaiter {
  readonly signal: AbortSignal;
  readonly onAbort: () => void;
  readonly resolve: (release: () => void) => void;
  readonly reject: (error: Error) => void;
}

/** 공유 OS 자원(전면·포커스·클립보드)을 짧은 구간만 FIFO 직렬화한다. 중단된 대기자는 즉시 폐기된다. */
class ResourceLock {
  private held = false;
  private readonly queue: ResourceWaiter[] = [];

  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new FleetHelperError("computer_use_stopped"));
    if (!this.held) {
      this.held = true;
      return Promise.resolve(this.makeRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: ResourceWaiter = {
        signal,
        onAbort: () => {
          const index = this.queue.indexOf(waiter);
          if (index >= 0) this.queue.splice(index, 1);
          reject(new FleetHelperError("computer_use_stopped"));
        },
        resolve,
        reject,
      };
      this.queue.push(waiter);
      signal.addEventListener("abort", waiter.onAbort, { once: true });
    });
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (this.queue.length > 0) {
        const next = this.queue.shift()!;
        next.signal.removeEventListener("abort", next.onAbort);
        if (next.signal.aborted) {
          next.reject(new FleetHelperError("computer_use_stopped"));
          continue;
        }
        next.resolve(this.makeRelease());
        return;
      }
      this.held = false;
    };
  }
}

class SharedResourceGate {
  private readonly locks: Record<SharedResource, ResourceLock> = {
    foreground: new ResourceLock(),
    clipboard: new ResourceLock(),
  };

  reserveForeground(signal: AbortSignal) { return this.locks.foreground.acquire(signal); }

  async withResources<T>(resources: readonly SharedResource[], signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    if (resources.length === 0) {
      if (signal.aborted) throw new FleetHelperError("computer_use_stopped");
      return run();
    }
    const ordered = RESOURCE_ORDER.filter((name) => resources.includes(name));
    const releases: (() => void)[] = [];
    try {
      for (const resource of ordered) {
        releases.push(await this.locks[resource].acquire(signal));
      }
      if (signal.aborted) throw new FleetHelperError("computer_use_stopped");
      return await run();
    } finally {
      for (let i = releases.length - 1; i >= 0; i--) releases[i]!();
    }
  }
}

const identityOf = (w: DesktopComputerRecordTarget) => `${w.pid}:${w.windowId}:${w.processStartedAt}`;
const sameFrame = (a: Frame, b: Frame) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.w - b.w) < 1 && Math.abs(a.h - b.h) < 1;
const address = (w: DesktopComputerRecordTarget) => ({ pid: w.pid, windowId: w.windowId, processStartedAt: w.processStartedAt });
// 최소화·숨김 창은 앞으로 올리지 않고 읽고 조작한다(헬퍼가 타이핑·키·드래그만 거절한다). 다른 스페이스의 창은 화면 캡처로 보기만 한다(dbdbe742).
const availableReason = (w: HelperWindow, viewOnly: boolean) => !w.onCurrentSpace && !w.hidden && !w.minimized && !viewOnly ? "other_space" : undefined;
const unavailable = (reason?: string) => new FleetHelperError("window_unavailable", false, { reason });
const withOk = (result: ComputerUseResult): DeviceOutput => ({ result, code: "ok" });
const pointInView = (point: Point, view: View) => point.x >= 0 && point.y >= 0 && point.x < view.width && point.y < view.height;

/** 콘솔 표시용 앱 이름만 남긴다. 파일 경로·제어 문자는 제거한다. */
function sanitizeAppLabel(value: string | undefined, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  let cleaned = value.replace(/[\u0000-\u001f\u007f]/gu, "").trim();
  if (!cleaned) return fallback;
  if (cleaned.includes("/") || cleaned.includes("\\") || /^[A-Za-z]:/u.test(cleaned)) {
    cleaned = path.win32.basename(cleaned).replace(/\.(?:app|exe|lnk)$/iu, "").trim();
  } else if (WINDOWS_AUMID.test(cleaned)) {
    const pkg = cleaned.split("_")[0];
    if (pkg) cleaned = pkg;
  }
  if (cleaned.length > 80) cleaned = cleaned.slice(0, 80).trim();
  return cleaned || fallback;
}

function normalizePath(value: string, os: ComputerUseOs): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (os === "win32") return path.win32.normalize(trimmed).toLowerCase();
  return path.posix.normalize(trimmed).replace(/\/+$/u, "").toLowerCase();
}

function appTargetForWindow(w: HelperWindow, os: ComputerUseOs): AppTarget {
  const explicit = normalizeAppKey(w.appKey);
  const appLabel = sanitizeAppLabel(w.app || w.bundleId || w.bundlePath, "App");
  const normalizedPath = w.bundlePath ? normalizePath(w.bundlePath, os) : undefined;
  if (explicit) {
    return { appKey: explicit, explicitAppKey: true, appLabel, ...(normalizedPath ? { normalizedPath } : {}) };
  }
  const bundleId = w.bundleId.trim();
  let appKey: string;
  if (os === "win32") {
    if (WINDOWS_AUMID.test(bundleId)) appKey = `win:aumid:${bundleId.toLowerCase()}`;
    else if (normalizedPath) appKey = `win:exe:${normalizedPath}`;
    else if (bundleId) appKey = `win:bin:${bundleId.toLowerCase()}`;
    else appKey = `win:pid:${w.pid}:${Math.round(w.processStartedAt)}`;
  } else {
    if (bundleId) appKey = `mac:bundle:${bundleId.toLowerCase()}`;
    else if (normalizedPath) appKey = `mac:path:${normalizedPath}`;
    else appKey = `mac:pid:${w.pid}:${Math.round(w.processStartedAt)}`;
  }
  return { appKey, explicitAppKey: false, appLabel, ...(normalizedPath ? { normalizedPath } : {}) };
}

function appTargetForResolved(resolved: Extract<ResolvedApp, { readonly app: string }>, os: ComputerUseOs): AppTarget {
  const explicit = normalizeAppKey(resolved.appKey);
  const appLabel = sanitizeAppLabel(resolved.appLabel ?? resolved.app, "App");
  const isAumid = os === "win32" && WINDOWS_AUMID.test(resolved.app.trim());
  const normalizedPath = isAumid ? undefined : normalizePath(resolved.app, os);
  if (explicit) {
    return { appKey: explicit, explicitAppKey: true, appLabel, ...(normalizedPath ? { normalizedPath } : {}) };
  }
  const appKey = os === "win32"
    ? (isAumid ? `win:aumid:${resolved.app.trim().toLowerCase()}` : `win:exe:${normalizedPath ?? resolved.app.trim().toLowerCase()}`)
    : `mac:path:${normalizedPath ?? resolved.app.trim().toLowerCase()}`;
  return { appKey, explicitAppKey: false, appLabel, ...(normalizedPath ? { normalizedPath } : {}) };
}

export class ComputerUseService {
  private readonly sessions = new Map<string, CallerSession>();
  private readonly stoppingSessions = new Set<Promise<void>>();
  private readonly appLeases = new Map<string, AppLease>();
  private readonly shared = new SharedResourceGate();
  private globalLifetime = new AbortController();
  private permissionHelper: FleetHelperClient | null = null;
  private permissionIdleTimer: ReturnType<typeof setTimeout> | null = null;
  /** `hello.appConcurrency === true` 협상 결과. 아직 hello 전이면 null. */
  private concurrencySupport: boolean | null = null;
  private installation: ComputerUseStatus["installation"] = "unchecked";
  private cleanupStatus: ComputerUseStatus["cleanupStatus"] = "not_requested";
  private cleanupFailure: DeliveryFailure = null;
  private lastCall: ComputerUseStatus["lastCall"] = null;
  private stopping: Promise<void> | null = null;
  /** `stop()`이 불릴 때마다 오른다. 요청 도중에 멈췄으면 그 요청의 헬퍼를 넘겨받지 않는다. */
  private stops = 0;
  private windowSequence = 0;
  private viewSequence = 0;
  private lastCaptureOwner: string | null = null;
  private readonly views = new Map<string, Map<string, View>>();
  private selfCheckFailed = false;
  private failedSelfCheck(client: FleetHelperClient, hello = client.hello) {
    return Boolean(hello && !hello.selfCheck.ok && hello.selfCheck.reason !== "permission_required");
  }
  private permissionsRead: { at: number; result: Promise<ComputerUsePermissions | null> } | null = null;
  private readonly permissionRequestedAt = new Map<ComputerUsePermission, number>();
  private readonly recent = new Map<string, ComputerUseRecentCall[]>();

  constructor(private readonly deps: {
    readonly enabled: () => boolean;
    readonly platform: ComputerUsePlatform;
    readonly relay?: Pick<ComputerUseRelayHub, "record">;
    readonly diagnostic?: (event: ComputerUseDiagnostic) => void;
    readonly onFailure?: (kind: string, error: unknown) => void;
    readonly onCaptureTargets?: (targets: readonly ComputerUseCaptureTarget[]) => void;
    readonly onActiveOwnerChange?: (owner: string | null) => void;
  }) {}

  /** 문구·도구 설명을 고르는 OS. 헬퍼가 도는 관리 Desktop의 OS이고, 모르면 macOS로 읽는다. */
  private get os(): ComputerUseOs { return this.deps.platform.host().platform === "win32" ? "win32" : "darwin"; }
  /** 헬퍼를 띄우는 관리 Desktop의 연결. */
  host(): ComputerUseHostState { return this.deps.platform.host(); }
  /** 현재 연결된 헬퍼가 앱 단위 동시 점유 계약을 지원하는지. hello 전이면 null. */
  supportsConcurrency(): boolean | null { return this.concurrencySupport; }

  private activeSessions(): CallerSession[] {
    if (this.stopping) return [];
    const active: CallerSession[] = [];
    for (const session of this.sessions.values()) {
      if (!session.stopping && session.established) active.push(session);
    }
    return active;
  }

  private nonStoppingSessionCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) if (!session.stopping) count++;
    return count;
  }

  private appsForSession(session: CallerSession): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const key of session.leasedAppKeys) {
      const lease = this.appLeases.get(key);
      if (!lease) continue;
      const label = sanitizeAppLabel(lease.appLabel);
      if (label && !seen.has(label)) { seen.add(label); names.push(label); }
    }
    return names;
  }

  activeOperators(): readonly ActiveComputerUseOperator[] {
    return this.activeSessions().map((session) => ({
      id: session.id,
      owner: session.owner,
      apps: this.appsForSession(session),
    }));
  }

  async stopOperator(id: string): Promise<boolean> {
    if (this.stopping) return false;
    let target: CallerSession | undefined;
    for (const session of this.sessions.values()) {
      if (session.id === id && !session.stopping) { target = session; break; }
    }
    if (!target) return false;
    await this.stopSession(target);
    return true;
  }

  private computeState(): ComputerUseStatus["state"] {
    if (this.stopping) return "stopping";
    const active = this.activeSessions();
    if (active.some((session) => session.starting)) return "starting";
    if (active.some((session) => session.busy)) return "running";
    if (active.some((session) => session.client?.live) || this.permissionHelper?.live) return "ready";
    return "idle";
  }

  status(): ComputerUseStatus {
    const supported = this.deps.platform.supported();
    const enabled = supported && this.deps.enabled();
    const failed = this.cleanupStatus === "failed";
    const active = this.activeSessions();
    const busy = active.find((session) => session.busy) ?? null;
    const apps: string[] = [];
    const seen = new Set<string>();
    for (const session of active) {
      for (const name of this.appsForSession(session)) {
        if (!seen.has(name)) { seen.add(name); apps.push(name); }
      }
    }
    return {
      enabled, supported, installation: this.installation,
      warning: failed ? "computer_use_cleanup_unconfirmed" : null,
      state: enabled ? this.computeState() : "off",
      activeTool: busy?.activeTool ?? null,
      elapsedMs: busy?.startedAt == null ? 0 : Math.max(0, Date.now() - busy.startedAt),
      stage: busy?.stage ?? null,
      apps,
      cleanupStatus: this.cleanupStatus, threadReleaseStatus: "not_needed", cleanupFailure: this.cleanupFailure,
      captureStopped: "unverified", error: failed ? "computer_use_cleanup_failed" : this.lastCall?.error ?? null, lastCall: this.lastCall,
    };
  }

  async inspectInstallation(): Promise<ComputerUseStatus["installation"]> {
    if (!this.deps.platform.supported()) return this.installation = "unsupported";
    return this.installation = await this.deps.platform.inspectInstallation() ? "available" : "missing";
  }
  async readStatus(options?: { freshPermissions?: boolean }): Promise<ComputerUseSettingsStatus> {
    const helperAvailable = await this.inspectInstallation() === "available";
    const hello = this.helperInfo();
    let permissions: ComputerUsePermissions | null = null;
    if (helperAvailable) {
      const now = Date.now();
      // 전송 시에는 설정 화면의 폴링 캐시로 방금 회수된 권한을 허용하지 않는다.
      if (options?.freshPermissions || !this.permissionsRead || now - this.permissionsRead.at >= 5000) {
        this.permissionsRead = { at: now, result: this.deps.platform.readPermissions() };
      }
      permissions = (await this.permissionsRead.result) ?? (!options?.freshPermissions && hello ? { ...hello.permissions, ...(hello.permissionHolder ? { holder: hello.permissionHolder } : {}) } : null);
    }
    const { enabled, supported } = this.status();
    const missingPermissions = permissions ? COMPUTER_USE_PERMISSIONS.filter((permission) => !permissions[permission]) : null;
    const permissionHolder = permissions?.holder ?? hello?.permissionHolder ?? null;
    return { enabled, supported, helperAvailable, missingPermissions, permissionHolder, selfCheckFailed: enabled && helperAvailable && this.selfCheckFailed, ...(this.os === "win32" ? { os: this.os } : {}), host: this.host().status };
  }
  /** 다른 참가자의 창이나 미리보기 전체 목록은 선택할 수 없다. 같은 창 조작은 녹화와 병행한다. */
  async record(owner: string, actor: string, command: DesktopRecordCommand, signal?: AbortSignal): Promise<DesktopRecordReply> {
    const relay = this.deps.relay;
    const session = this.sessions.get(owner);
    const grant = session?.grant;
    const target = session?.captureTarget;
    if (!relay || !session || !target || !grant || grant.actor !== actor) throw new Error("record_no_target");
    if (command.action === "start") {
      if (grant.recording) throw new Error("record_busy");
      grant.recording = { id: command.id, controller: new AbortController() };
    }
    const recording = grant.recording;
    if (!recording || recording.id !== command.id) throw new Error("record_not_found");
    if (command.action === "cancel") {
      delete grant.recording;
      recording.controller.abort();
      return relay.record(command);
    }
    const call = AbortSignal.any([recording.controller.signal, session.lifetime.signal, ...(signal ? [signal] : [])]);
    const valid = () => !call.aborted && this.deps.enabled() && session.client?.live && session.grant === grant
      && this.appLeases.get(grant.lease.appKey) === grant.lease && this.host().status === "connected";
    try {
      if (!valid()) throw new Error("record_cancelled");
      const reply = await relay.record(command, command.action === "start" ? address(target) : undefined, call);
      if (!valid()) throw new Error("record_cancelled");
      if (reply.status !== (command.action === "start" ? "started" : "stopped")) throw new Error("record_invalid_reply");
      if (command.action === "stop") delete grant.recording;
      return reply;
    } catch (error) {
      if (grant.recording === recording) this.cancelRecording(grant);
      throw error;
    }
  }

  private cancelRecording(grant: WindowGrant): void {
    const recording = grant.recording;
    if (!recording) return;
    delete grant.recording;
    recording.controller.abort();
    void this.deps.relay?.record({ action: "cancel", id: recording.id }).catch(() => {});
  }

  private revokeGrant(session: CallerSession): void {
    if (session.grant) this.cancelRecording(session.grant);
    delete session.grant;
  }

  async captureWindowState(target: ComputerUseWindowIdentity): Promise<ComputerUseWindowState> {
    return this.deps.enabled() ? this.deps.platform.windowState(target) : { identity: "mismatch", onscreen: false };
  }

  async captureStill(target: ComputerUseWindowIdentity, signal: AbortSignal): Promise<Buffer | null> {
    return this.deps.enabled() && this.activeOwner() !== null ? this.deps.platform.captureStill(target, signal) : null;
  }

  /** 하위 호환용 단일 소유자 조회. 다중 점유 상태는 `activeOperators()`가 말한다. */
  activeOwner(): string | null { return this.activeSessions()[0]?.owner ?? null; }
  captureTargets(): readonly ComputerUseCaptureTarget[] {
    const targets: ComputerUseCaptureTarget[] = [];
    for (const session of this.activeSessions()) {
      if (session.captureTarget) targets.push(session.captureTarget);
    }
    return targets;
  }
  captureUnavailabilities(): readonly ComputerUseCaptureUnavailable[] {
    const entries: ComputerUseCaptureUnavailable[] = [];
    for (const session of this.activeSessions()) {
      if (!session.captureTarget && session.captureUnavailable !== null) {
        entries.push({ owner: session.owner, reason: session.captureUnavailable });
      }
    }
    return entries;
  }
  captureUnavailableOwner(): string | null {
    const entries = this.captureUnavailabilities();
    const preferred = this.lastCaptureOwner ? entries.find((entry) => entry.owner === this.lastCaptureOwner) : undefined;
    return (preferred ?? entries[0])?.owner ?? null;
  }
  captureUnavailableReason(): ComputerUseCaptureFailure | null {
    const owner = this.captureUnavailableOwner();
    return owner ? this.sessions.get(owner)?.captureUnavailable ?? null : null;
  }
  release(owner: string): void {
    const session = this.sessions.get(owner);
    if (session && !session.stopping) void this.stopSession(session).catch((error) => this.reportFailure("computer_use_stop_failed", error));
  }
  releaseWhere(predicate: (owner: string) => boolean): void {
    for (const session of [...this.sessions.values()]) {
      if (!session.stopping && predicate(session.owner)) {
        void this.stopSession(session).catch((error) => this.reportFailure("computer_use_stop_failed", error));
      }
    }
  }
  stopDetached(): void { void this.stop().catch((error) => this.reportFailure("computer_use_stop_failed", error)); }
  recentCalls(actor: string): readonly ComputerUseRecentCall[] { return [...(this.recent.get(actor) ?? [])]; }
  async waitForRelease(): Promise<void> {
    const pending: Promise<void>[] = [...this.stoppingSessions];
    if (this.stopping) pending.push(this.stopping);
    if (pending.length) await Promise.all(pending);
  }
  rememberSessionEnd(actor: string): void { this.remember(actor, { tool: "computer_session", code: "ok" }); }
  private remember(actor: string, call: ComputerUseRecentCall): void {
    this.recent.set(actor, [...this.recentCalls(actor).slice(-4), call]);
  }
  helperInfo(): HelperHello | null {
    for (const session of this.sessions.values()) if (session.client?.hello) return session.client.hello;
    return this.permissionHelper?.hello ?? null;
  }
  forgetViews(actor: string): void {
    this.views.delete(actor);
    for (const session of this.sessions.values()) {
      session.actors.delete(actor);
      if (session.grant?.actor === actor) this.revokeGrant(session);
    }
  }
  forgetRecent(actor: string): void { this.recent.delete(actor); }

  private firstLiveClient(): FleetHelperClient | null {
    for (const session of this.sessions.values()) if (!session.stopping && session.client?.live) return session.client;
    return this.permissionHelper?.live ? this.permissionHelper : null;
  }

  private hasOtherEstablishedSession(owner: string): boolean {
    for (const session of this.sessions.values()) {
      if (session.owner !== owner && !session.stopping && session.established && session.client?.live) return true;
    }
    return false;
  }

  private notifyOperatorsChanged(): void {
    try { this.deps.onActiveOwnerChange?.(this.activeOwner()); }
    catch (error) { this.reportFailure("computer_use_owner_publish_failed", error); }
  }

  private reportFailure(kind: string, error: unknown): void {
    try { this.deps.onFailure?.(kind, error); } catch { /* 진단 실패가 정리를 막지 않는다. */ }
  }

  private publishCapture(session?: CallerSession, window?: SnapshotWindow, source?: WindowGrant | ComputerUseCaptureFailure): void {
    if (session) {
      const grant = window && !session.stopping && typeof source === "object" && session.actors.has(source.actor)
        && session.client?.hello?.permissions.screenRecording && session.client.hello.permissions.accessibility ? source : undefined;
      // 같은 창의 제목·프레임 갱신은 허가 교체가 아니다. 창을 바꿨다가 되돌아오면 새 허가다.
      if (!grant || !window || !session.captureTarget || identityOf(session.captureTarget) !== identityOf(window)
        || session.grant?.actor !== grant.actor || session.grant.lease !== grant.lease) {
        this.revokeGrant(session);
        if (grant) session.grant = grant;
      }
      session.captureTarget = window && !session.stopping ? { ...address(window), title: window.title, owner: session.owner } : null;
      session.captureUnavailable = !window && !session.stopping && typeof source === "string" ? source : null;
      if (session.captureTarget || session.captureUnavailable) this.lastCaptureOwner = session.owner;
    } else {
      this.lastCaptureOwner = null;
    }
    try {
      this.deps.onCaptureTargets?.(session ? this.captureTargets() : []);
    } catch (error) { this.reportFailure("computer_use_capture_publish_failed", error); }
  }

  private clearPermissionIdleTimer(): void {
    if (this.permissionIdleTimer) clearTimeout(this.permissionIdleTimer);
    this.permissionIdleTimer = null;
  }

  private clearSessionIdleTimer(session: CallerSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }

  private resetSessionReferences(session: CallerSession): void {
    this.revokeGrant(session);
    void session.frontRetry?.finish?.();
    delete session.frontRetry;
    session.windows.clear();
    session.liveWindows.clear();
    for (const actor of session.actors) this.views.delete(actor);
  }

  private releaseSessionAppLeases(session: CallerSession): boolean {
    let changed = false;
    for (const key of session.leasedAppKeys) {
      if (this.appLeases.get(key)?.owner === session.owner) {
        this.appLeases.delete(key);
        changed = true;
      }
    }
    session.leasedAppKeys.clear();
    return changed;
  }

  private releaseAppLease(session: CallerSession, appKey: string): void {
    if (session.grant?.lease.appKey === appKey) this.revokeGrant(session);
    if (this.appLeases.get(appKey)?.owner === session.owner) this.appLeases.delete(appKey);
    if (session.leasedAppKeys.delete(appKey)) this.notifyOperatorsChanged();
  }

  private hasForeignLease(owner: string): boolean {
    for (const lease of this.appLeases.values()) {
      if (lease.owner !== owner) return true;
    }
    return false;
  }

  private findForeignUnidentifiedLease(owner: string): AppLease | undefined {
    for (const lease of this.appLeases.values()) {
      if (lease.owner !== owner && !lease.explicitAppKey) return lease;
    }
    return undefined;
  }

  private findMatchingLease(target: AppTarget): AppLease | undefined {
    const exact = this.appLeases.get(target.appKey);
    if (exact) return exact;
    if (this.concurrencySupport !== true && target.normalizedPath) {
      for (const lease of this.appLeases.values()) {
        if (lease.normalizedPath === target.normalizedPath && (!lease.explicitAppKey || !target.explicitAppKey)) {
          return lease;
        }
      }
    }
    return undefined;
  }

  private acquireAppLease(session: CallerSession, target: AppTarget): { readonly lease: AppLease; readonly acquired: boolean } {
    // appConcurrency=true 헬퍼가 불확실한 대상(.lnk 등)에 appKey를 생략하면 경로·PID 추정으로 병렬 점유를 열지 않는다.
    // 단독 점유가 아닌 경우 양방향(누락 대상 진입·누락 대상 보유 중 타 호출자 진입) 모두 fail closed 거절한다.
    if (this.concurrencySupport === true) {
      const foreignUnidentified = this.findForeignUnidentifiedLease(session.owner);
      if (foreignUnidentified) {
        throw new AppBusyError(
          target.appLabel || foreignUnidentified.appLabel,
          "Another session is using an app that cannot be uniquely identified for concurrent use. Wait until it finishes or stop it in Settings.",
        );
      }
      if (!target.explicitAppKey && this.hasForeignLease(session.owner)) {
        throw new AppBusyError(
          target.appLabel,
          "This target could not be uniquely identified for concurrent use while another session is active. Use a canonical app target or stop other sessions first.",
        );
      }
    }
    const existing = this.findMatchingLease(target);
    if (existing) {
      if (existing.owner !== session.owner) throw new AppBusyError(target.appLabel || existing.appLabel);
      let changed = false;
      if (this.concurrencySupport !== true && target.explicitAppKey && !existing.explicitAppKey && existing.appKey !== target.appKey) {
        this.appLeases.delete(existing.appKey);
        session.leasedAppKeys.delete(existing.appKey);
        existing.appKey = target.appKey;
        existing.explicitAppKey = true;
        this.appLeases.set(existing.appKey, existing);
        session.leasedAppKeys.add(existing.appKey);
        changed = true;
      }
      if (!existing.normalizedPath && target.normalizedPath) existing.normalizedPath = target.normalizedPath;
      if (target.appLabel && existing.appLabel !== target.appLabel) {
        existing.appLabel = target.appLabel;
        changed = true;
      }
      if (changed) this.notifyOperatorsChanged();
      return { lease: existing, acquired: false };
    }
    const lease: AppLease = {
      appKey: target.appKey,
      explicitAppKey: target.explicitAppKey,
      owner: session.owner,
      appLabel: target.appLabel,
      ...(target.normalizedPath ? { normalizedPath: target.normalizedPath } : {}),
    };
    this.appLeases.set(lease.appKey, lease);
    session.leasedAppKeys.add(lease.appKey);
    this.notifyOperatorsChanged();
    return { lease, acquired: true };
  }

  private attachClientListeners(session: CallerSession, client: FleetHelperClient): void {
    session.unsubscribeClient?.();
    const offDisconnect = client.onDisconnect(() => {
      if (this.sessions.get(session.owner) !== session || session.client !== client || session.stopping) return;
      this.revokeGrant(session);
      // 진행 중 호출이 있으면 원래 오류(timeout/internal)를 가리지 않고 그 호출의 finally에서 회수한다.
      if (!session.busy) {
        void this.stopSession(session).catch((error) => this.reportFailure("computer_use_stop_failed", error));
      }
    });
    session.unsubscribeClient = offDisconnect;
  }

  private stopSession(session: CallerSession): Promise<void> {
    if (session.stoppingPromise) return session.stoppingPromise;
    session.stopping = true;
    session.lifetime.abort();
    this.clearSessionIdleTimer(session);
    session.captureTarget = null;
    session.captureUnavailable = null;
    session.unsubscribeClient?.();
    session.unsubscribeClient = null;
    const client = session.client;
    const clipboardCleanup = session.clipboardCleanup;
    session.client = null;
    this.resetSessionReferences(session);
    if (!client?.live && !clipboardCleanup) {
      this.releaseSessionAppLeases(session);
      if (this.sessions.get(session.owner) === session) this.sessions.delete(session.owner);
    }
    this.publishCapture(session);
    this.notifyOperatorsChanged();
    const promise = Promise.resolve().then(async () => {
      try {
        const [helperStopped, restored] = await Promise.all([client?.stop() ?? true, clipboardCleanup]);
        const clean = helperStopped && restored !== "failed";
        if (this.sessions.size <= 1 && !this.stopping) {
          this.cleanupStatus = !client && !clipboardCleanup ? "not_needed" : clean ? "notified" : "failed";
          this.cleanupFailure = clean ? null : "timeout";
        }
        if (!clean) this.reportFailure("computer_use_stop_failed", new Error("timeout"));
      } catch (error) {
        if (!this.stopping) {
          this.cleanupStatus = "failed";
          this.cleanupFailure = "timeout";
        }
        this.reportFailure("computer_use_stop_failed", error);
      } finally {
        this.releaseSessionAppLeases(session);
        if (this.sessions.get(session.owner) === session) this.sessions.delete(session.owner);
        if (this.sessions.size === 0 && !this.permissionHelper) this.concurrencySupport = null;
        this.publishCapture(session);
        this.notifyOperatorsChanged();
      }
    }).finally(() => { this.stoppingSessions.delete(promise); });
    session.stoppingPromise = promise;
    this.stoppingSessions.add(promise);
    return promise;
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stops++;
    this.clearPermissionIdleTimer();
    const oldGlobal = this.globalLifetime;
    this.globalLifetime = new AbortController();
    oldGlobal.abort();
    const sessions = [...this.sessions.values()];
    const clients: FleetHelperClient[] = [];
    const clipboardCleanups: Promise<ClipboardRestoration | undefined>[] = [];
    if (this.permissionHelper) {
      clients.push(this.permissionHelper);
      this.permissionHelper = null;
    }
    for (const session of sessions) {
      session.stopping = true;
      session.lifetime.abort();
      this.clearSessionIdleTimer(session);
      session.unsubscribeClient?.();
      session.unsubscribeClient = null;
      if (session.client) { clients.push(session.client); session.client = null; }
      if (session.clipboardCleanup) clipboardCleanups.push(session.clipboardCleanup);
      this.resetSessionReferences(session);
    }
    this.sessions.clear();
    this.appLeases.clear();
    this.views.clear();
    this.publishCapture();
    const pendingStops = [...this.stoppingSessions];
    this.stopping = Promise.resolve().then(async () => {
      try {
        const [helperResults, clipboardResults] = await Promise.all([
          Promise.all(clients.map((client) => client.stop())),
          Promise.all(clipboardCleanups),
          ...pendingStops,
        ]);
        const clean = helperResults.every(Boolean) && clipboardResults.every((value) => value !== "failed");
        this.cleanupStatus = clients.length === 0 && clipboardCleanups.length === 0 ? "not_needed" : clean ? "notified" : "failed";
        this.cleanupFailure = clean ? null : "timeout";
        if (!clean) this.reportFailure("computer_use_stop_failed", new Error("timeout"));
      } catch (error) {
        this.cleanupStatus = "failed";
        this.cleanupFailure = "timeout";
        this.reportFailure("computer_use_stop_failed", error);
      } finally {
        this.concurrencySupport = null;
        this.stopping = null;
      }
    });
    this.notifyOperatorsChanged();
    return this.stopping;
  }

  specs(): (AgentToolSpec & { id: DeviceTool })[] {
    return computerUseToolsFor(this.os).map(({ name, description, inputSchema }) => ({
      id: name, tag: name, title: name, promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [], description, parameters: inputSchema,
      execute: (args, context) => this.execute(name, args, context.sessionLabel, context.signal),
    }));
  }

  async execute(tool: DeviceTool, input: unknown, owner?: string, signal?: AbortSignal, caller?: Caller): Promise<ComputerUseResult> {
    const start = Date.now();
    const actor = caller?.actor ?? owner;
    let action: Action | undefined;
    if (typeof input === "object" && input !== null && "action" in input && typeof input.action === "string" && ACTION_NAMES.has(input.action)) action = input.action as Action;
    const { result, code } = await this.run(tool, input, owner, signal, caller);
    if (actor && caller?.canDeliver?.() !== false && !signal?.aborted) {
      this.remember(actor, { tool, ...(action ? { action } : {}), code });
    }
    try {
      const elapsedMs = Date.now() - start;
      const textChars = result.content.reduce((n, block) => n + (block.type === "text" && typeof block.text === "string" ? block.text.length : 0), 0);
      const imageCount = result.content.filter((block) => block.type === "image").length;
      const imageBytes = result.content.reduce((n, block) => n + (block.type === "image" && typeof block.data === "string" ? Buffer.byteLength(block.data, "base64") : 0), 0);
      this.deps.diagnostic?.({ tool, scope: "model_output", phase: "end", elapsedMs, outcome: code === "dispatch_unknown" || code === "effect_unknown" ? "unknown" : result.isError ? "error" : "returned", ...(result.isError ? { error: code } : {}), textChars, imageCount, imageBytes });
    } catch { /* 모델 반환 실패나 입력 재전송으로 이어지지 않는다. */ }
    return result;
  }

  private async run(tool: DeviceTool, input: unknown, owner?: string, signal?: AbortSignal, caller?: Caller): Promise<DeviceOutput> {
    const reject = (code: string, hint?: string, extra?: Record<string, unknown>) => ({ result: gateResult(code, hint, extra), code });
    if (!this.deps.platform.supported()) return reject("computer_use_platform_unsupported");
    if (!this.deps.enabled()) return reject("computer_use_disabled");
    if (!owner || signal?.aborted) return reject("computer_use_session_unavailable");
    let args;
    try { args = parseDeviceInput(tool, input, this.os); }
    catch (cause) {
      const error = cause instanceof FleetHelperError ? cause : new FleetHelperError("invalid_params");
      let action: ActionArgs | undefined;
      if (tool === "computer_action" && input && typeof input === "object" && "action" in input && typeof input.action === "string" && ACTION_NAMES.has(input.action)) {
        action = { action: input.action as Action, window: "window", reason: "" };
        if ("window" in input && typeof input.window === "string" && /^w[0-9]+$/u.test(input.window)) action.window = input.window;
        if ("target" in input && typeof input.target === "string" && isElementId(input.target)) action.target = input.target;
      }
      return { result: renderError(error, action, undefined, this.os), code: `not_sent:${error.code}` };
    }
    if (tool === "computer_session") {
      const own = this.sessions.get(owner);
      if ((args as { op: string }).op === "status") {
        const client = own?.client?.live
          ? own.client
          : this.concurrencySupport === false
            ? this.firstLiveClient()
            : this.permissionHelper?.live
              ? this.permissionHelper
              : null;
        return withOk(renderSessionStatus(true, client?.live ? client.hello : null, own?.activeTool ?? "idle"));
      }
      if (!own) {
        if (this.concurrencySupport === false && this.activeSessions().length > 0) return reject("computer_use_foreign_session");
        return withOk(renderSessionEnd(this.activeSessions().length === 0));
      }
      await this.stopSession(own);
      return withOk(renderSessionEnd(this.activeSessions().length === 0));
    }
    if (this.stopping) return reject("computer_use_busy", "Computer Use is stopping. Retry shortly.");
    const existing = this.sessions.get(owner);
    if (existing?.busy || existing?.stopping) {
      return reject("computer_use_busy", "A Computer Use call for your session is already running. Wait for it to finish.");
    }
    if (!existing) {
      if (this.concurrencySupport === false && this.hasOtherEstablishedSession(owner)) {
        return reject("computer_use_busy", "Another session owns Computer Use. Update Fleet Desktop for concurrent use of different apps, or stop it in Settings before switching.");
      }
      if (this.nonStoppingSessionCount() >= MAX_CONCURRENT_OPERATORS) {
        return reject("computer_use_busy", "Maximum concurrent Computer Use sessions reached. Stop or finish an active session before starting another.");
      }
    }
    const created = !existing;
    const session: CallerSession = existing ?? {
      id: randomUUID(),
      owner,
      lifetime: new AbortController(),
      windows: new Map(),
      liveWindows: new Map(),
      leasedAppKeys: new Set(),
      actors: new Set(),
      client: null,
      unsubscribeClient: null,
      established: false,
      busy: false,
      starting: false,
      stopping: false,
      stoppingPromise: null,
      activeTool: null,
      startedAt: null,
      stage: null,
      idleTimer: null,
      clipboardCleanup: null,
      captureTarget: null,
      captureUnavailable: null,
    };
    const actor = caller?.actor ?? owner;
    if (session.grant && session.grant.actor !== actor) this.revokeGrant(session);
    session.actors.add(actor);
    session.busy = true;
    session.activeTool = tool;
    session.startedAt = Date.now();
    session.stage = "installation";
    this.cleanupStatus = "not_requested";
    this.cleanupFailure = null;
    this.clearSessionIdleTimer(session);
    if (created) this.sessions.set(owner, session);
    const callSignal = AbortSignal.any([
      this.globalLifetime.signal,
      session.lifetime.signal,
      ...(signal ? [signal] : []),
    ]);
    const onAbort = () => {
      if (!session.stopping) {
        void this.stopSession(session).catch((error) => this.reportFailure("computer_use_stop_failed", error));
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    let output: DeviceOutput | undefined;
    let clipboard: ClipboardRestoration | undefined;
    let sent = false;
    let permissionRequest: PermissionRequestOutcome | undefined;
    try {
      this.assertActive(session, callSignal);
      const client = await this.startHelper(session, callSignal);
      this.assertActive(session, callSignal);
      permissionRequest = await this.requestMissingPermissions(client);
      this.assertActive(session, callSignal);
      session.stage = "helper_request";
      if (tool === "computer_open" && session.frontRetry) await this.restoreFront(session);
      switch (tool) {
        case "computer_apps": output = withOk(await this.list(session, client, (args as { query?: string }).query, callSignal)); break;
        case "computer_open": output = await this.open(session, args as OpenArgs, actor, callSignal); break;
        case "computer_state": output = withOk(await this.observe(session, client, args as StateArgs, actor, callSignal, caller)); break;
        case "computer_action": {
          const action = args as ActionArgs;
          const work = this.act(session, client, action, actor, callSignal, (value) => { clipboard = value; }, () => { sent = true; });
          if (action.action === "paste") session.clipboardCleanup = work.then(() => clipboard, () => clipboard);
          try { output = await work; }
          finally {
            session.clipboardCleanup = null;
            if (action.action !== "bring_to_front" && session.frontRetry?.focusToken) await this.restoreFront(session);
          }
          break;
        }
        case "computer_verify": output = await this.verify(session, client, args as VerifyArgs, actor, callSignal); break;
      }
      this.assertActive(session, callSignal);
      return output!;
    } catch (cause) {
      if (session.frontRetry && session.client) await this.restoreFront(session);
      if (cause instanceof AppBusyError) {
        return output = reject(
          "computer_use_app_busy",
          cause.hint,
          cause.appLabel ? { app: cause.appLabel } : undefined,
        );
      }
      if (cause instanceof ConcurrencyUnsupportedError) {
        return output = reject(
          "computer_use_busy",
          "Another session owns Computer Use. Update Fleet Desktop for concurrent use of different apps, or stop it in Settings before switching.",
        );
      }
      if (callSignal.aborted || session.lifetime.signal.aborted || signal?.aborted) {
        return output = reject("computer_use_stopped");
      }
      let error = cause instanceof FleetHelperError ? cause : new FleetHelperError("internal", sent);
      if (error.code === "permission_required") {
        this.revokeGrant(session);
        if (permissionRequest) error = new FleetHelperError(error.code, error.uncertain, { ...error.details, request: permissionRequest });
      }
      if (tool === "computer_state" || tool === "computer_action" || tool === "computer_verify") {
        if (error.code === "window_unavailable") this.publishCapture(session);
        else if (error.code === "permission_required" && Array.isArray(error.details?.missing) && error.details.missing.includes("accessibility")) this.publishCapture(session, undefined, "accessibility_permission_required");
      }
      const code = error.uncertain ? "dispatch_unknown" : tool === "computer_action" ? `not_sent:${error.code}` : error.code;
      return output = { result: renderError(error, tool === "computer_action" ? args as ActionArgs : undefined, clipboard, this.os), code };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      const startedAt = session.startedAt ?? Date.now();
      this.lastCall = { tool, outcome: output?.result.isError ? "error" : "returned", elapsedMs: Math.max(0, Date.now() - startedAt), error: output?.result.isError ? output.code : null };
      session.busy = false;
      session.starting = false;
      session.activeTool = null;
      session.startedAt = null;
      session.stage = null;
      if (!session.stopping && !callSignal.aborted) {
        if (session.client?.live) {
          session.idleTimer = setTimeout(() => {
            void this.stopSession(session).catch((error) => this.reportFailure("computer_use_stop_failed", error));
          }, IDLE_TIMEOUT_MS);
          session.idleTimer.unref();
        } else if (!session.established) {
          // 헬퍼 시작 전에 실패했으면(예: helper_missing, 구 헬퍼 단일 소유 거절) 빈 세션을 즉시 비운다.
          if (this.sessions.get(session.owner) === session) this.sessions.delete(session.owner);
          this.releaseSessionAppLeases(session);
        } else {
          // 호출 도중 헬퍼가 비정상 종료했으면 점유를 즉시 회수한다.
          void this.stopSession(session).catch((error) => this.reportFailure("computer_use_stop_failed", error));
        }
      }
    }
  }

  private assertActive(session: CallerSession, callSignal: AbortSignal): void {
    if (callSignal.aborted || session.stopping || session.lifetime.signal.aborted || !this.deps.enabled()) {
      throw new FleetHelperError("computer_use_stopped");
    }
  }

  private assertOwnsApp(session: CallerSession, appKey: string, appLabel: string): void {
    const lease = this.appLeases.get(appKey);
    if (!lease || lease.owner !== session.owner) throw new AppBusyError(appLabel);
  }

  private async startHelper(session: CallerSession, callSignal: AbortSignal): Promise<FleetHelperClient> {
    if (session.client?.live && !(await this.permissionsGrantedSince(session.client))) return session.client;
    const old = session.client;
    if (old) {
      session.unsubscribeClient?.();
      session.unsubscribeClient = null;
      session.client = null;
      await old.stop();
      this.assertActive(session, callSignal);
      this.resetSessionReferences(session);
    }
    return this.shared.withResources(["foreground"], callSignal, async () => {
      this.assertActive(session, callSignal);
      if (this.concurrencySupport === false && this.hasOtherEstablishedSession(session.owner)) {
        throw new ConcurrencyUnsupportedError();
      }
      // 설정 화면에서 화면 기록을 미뤄 둔 유휴 헬퍼가 있으면 첫 호출자가 이어 쓴다.
      if (this.permissionHelper?.live) {
        const adopted = this.permissionHelper;
        this.permissionHelper = null;
        this.clearPermissionIdleTimer();
        if (!(await this.permissionsGrantedSince(adopted))) {
          this.assertActive(session, callSignal);
          const hello = adopted.hello;
          const supports = hello?.appConcurrency === true;
          this.concurrencySupport = supports;
          if (!supports && this.hasOtherEstablishedSession(session.owner)) {
            await adopted.stop();
            throw new ConcurrencyUnsupportedError();
          }
          session.client = adopted;
          const newlyEstablished = !session.established;
          session.established = true;
          this.attachClientListeners(session, adopted);
          this.selfCheckFailed = this.failedSelfCheck(adopted, hello);
          if (newlyEstablished) this.notifyOperatorsChanged();
          return adopted;
        }
        await adopted.stop();
        this.assertActive(session, callSignal);
      }
      session.starting = true;
      if (await this.inspectInstallation() !== "available") throw new FleetHelperError("helper_missing");
      this.assertActive(session, callSignal);
      session.stage = "hello";
      const client = this.deps.platform.createClient();
      session.client = client;
      try {
        const hello = await client.start();
        const supports = hello.appConcurrency === true;
        if (this.concurrencySupport === null) this.concurrencySupport = supports;
        else if (!supports) this.concurrencySupport = false;
        if (session.client === client) this.selfCheckFailed = this.failedSelfCheck(client, hello);
        this.assertActive(session, callSignal);
        if (!supports && this.hasOtherEstablishedSession(session.owner)) {
          throw new ConcurrencyUnsupportedError();
        }
        const newlyEstablished = !session.established;
        session.established = true;
        this.attachClientListeners(session, client);
        if (newlyEstablished) this.notifyOperatorsChanged();
        return client;
      } catch (error) {
        await client.stop();
        if (session.client === client) session.client = null;
        throw error;
      } finally {
        session.starting = false;
      }
    });
  }

  /**
   * hello의 권한과 자가 점검은 그 헬퍼 프로세스가 사는 동안 고정이다. 시작 때 빠졌던 권한을 사용자가
   * 준 뒤에는 헬퍼를 새로 띄워야 새 hello가 그 권한으로 판정된다. 화면 기록 허용은 이미 떠 있는
   * 프로세스에 반영되지 않을 수 있으므로 다시 읽기보다 재시작한다.
   */
  private duePermissions(missing: readonly ComputerUsePermission[], now: number) {
    return missing.filter((permission) => now - (this.permissionRequestedAt.get(permission) ?? -Infinity) >= PERMISSION_REQUEST_INTERVAL_MS);
  }

  /**
   * 빠진 권한을 헬퍼 한 번의 요청으로 macOS에 묻는다. 헬퍼의 판정 대상(헬퍼를 띄운 앱) 이름으로 요청 창이 뜨고 목록에 오른다.
   * 손쉬운 사용이 아직 없으면 헬퍼는 화면 기록을 미뤄 두었다가 손쉬운 사용이 켜지는 즉시 묻는다(손쉬운 사용 창이 떠 있는 동안의
   * 화면 기록 요청은 macOS가 창 없이 버렸다). 헬퍼가 실제로 물은 권한만 간격 기록에 넣는다. 미룬 화면 기록은 기록하지 않으므로,
   * 사람이 손쉬운 사용을 거부했거나 헬퍼가 그사이 내려가도 다음 호출이 다시 이어 건다.
   */
  private async sendPermissionRequests(client: FleetHelperClient, due: readonly ComputerUsePermission[], now: number) {
    const reply = await client.request("requestPermissions", { permissions: [...due] });
    const requested = due.filter((permission) => reply.requested?.includes(permission));
    const deferred = due.filter((permission) => reply.deferred?.includes(permission));
    for (const permission of requested) this.permissionRequestedAt.set(permission, now);
    return { requested, deferred };
  }

  /**
   * 컴퓨터유즈가 처음 필요해질 때 빠진 권한을 묻는다. 둘 다 빠졌으면 손쉬운 사용 창이 먼저 뜨고, 사람이 켜는 즉시 화면 기록 창이
   * 이어서 뜬다. 요청 창과 시스템 설정 목록에는 헬퍼를 띄운 앱(TCC 판정 대상)이 올라가므로 사람이 + 로 앱을 찾아 넣지 않아도 된다.
   * 허용 뒤 다음 호출에서 permissionsGrantedSince가 헬퍼를 새로 띄운다. 이번 호출이 새로 보낸 것이 없고 간격 안에 물은 권한이
   * 있으면(화면 기록이 손쉬운 사용을 기다리는 중 포함) "recent"다.
   */
  private async requestMissingPermissions(client: FleetHelperClient, now = Date.now()): Promise<PermissionRequestOutcome | undefined> {
    const granted = client.hello?.permissions;
    if (!granted) return undefined;
    const missing = COMPUTER_USE_PERMISSIONS.filter((permission) => !granted[permission]);
    if (!missing.length) return undefined;
    const due = this.duePermissions(missing, now);
    const recent = due.length < missing.length ? "recent" : undefined;
    if (!due.length) return recent;
    try { return (await this.sendPermissionRequests(client, due, now)).requested.length ? "requested" : recent; }
    catch (error) { this.reportFailure("computer_use_permission_request_failed", error); return undefined; }
  }

  /**
   * 설정 화면의 "권한 요청". 간격 안에 이미 물었으면 macOS가 창을 다시 띄우지 않을 수 있으므로(한 번 거절된 요청은 다시 묻지 않는다)
   * 그때는 해당 시스템 설정 화면을 연다. 헬퍼가 떠 있지 않으면 새로 띄워 요청한다. 화면 기록을 미뤘으면 그 헬퍼를 유휴 대기
   * 헬퍼로 넘겨 감시가 살아 있게 하고, 아니면 바로 내린다.
   */
  async requestPermissions(): Promise<{ requested: ComputerUsePermission[] } | { opened: boolean } | null> {
    const { supported, helperAvailable, missingPermissions } = await this.readStatus();
    if (!supported || !helperAvailable || !missingPermissions?.length) return null;
    const now = Date.now();
    const due = this.duePermissions(missingPermissions, now);
    if (!due.length) return { opened: await this.deps.platform.openPrivacySettings(missingPermissions) };
    const live = this.firstLiveClient();
    const client = live ?? this.deps.platform.createClient();
    const stops = this.stops;
    let requested: ComputerUsePermission[];
    let kept = false;
    try {
      if (!live) await client.start();
      let deferred: ComputerUsePermission[];
      ({ requested, deferred } = await this.sendPermissionRequests(client, due, now));
      kept = !live && deferred.length > 0 && stops === this.stops && this.keepPermissionHelper(client);
    } finally {
      if (!live && !kept) await client.stop();
    }
    return requested.length ? { requested } : { opened: await this.deps.platform.openPrivacySettings(missingPermissions) };
  }

  /**
   * 화면 기록을 미룬 요청 헬퍼를 유휴 헬퍼 자리에 둔다. 그 헬퍼의 감시가 손쉬운 사용이 켜지는 즉시 화면 기록을 묻는다.
   * 소유자 없이 유휴 타이머만 걸므로, 에이전트가 쓰지 않으면 감시 기한(5분)과 같은 때 `stop()`으로 내려간다. 그사이
   * 에이전트가 시작하면 이 헬퍼를 이어 쓰고, 다시 누르면 새 헬퍼를 띄우지 않고 이 헬퍼로 묻는다.
   */
  private keepPermissionHelper(client: FleetHelperClient): boolean {
    if (this.permissionHelper || this.sessions.size > 0 || this.stopping || !client.live) return false;
    this.permissionHelper = client;
    this.clearPermissionIdleTimer();
    this.permissionIdleTimer = setTimeout(() => this.stopDetached(), IDLE_TIMEOUT_MS);
    this.permissionIdleTimer.unref();
    return true;
  }

  private async permissionsGrantedSince(client: FleetHelperClient): Promise<boolean> {
    const started = client.hello?.permissions;
    if (!started || COMPUTER_USE_PERMISSIONS.every((permission) => started[permission])) return false;
    const now = await this.deps.platform.readPermissions();
    return now !== null && COMPUTER_USE_PERMISSIONS.some((permission) => !started[permission] && now[permission]);
  }

  private registerWindow(session: CallerSession, w: HelperWindow): KnownWindow {
    const identity = identityOf(w);
    let known = session.liveWindows.get(identity);
    if (!known) {
      known = { id: `w${++this.windowSequence}`, identity, issued: new Map(), closed: false };
      session.liveWindows.set(identity, known);
      session.windows.set(known.id, known);
    }
    return known;
  }
  private closeWindow(session: CallerSession, known: KnownWindow) {
    if (session.captureTarget && identityOf(session.captureTarget) === known.identity) this.revokeGrant(session);
    session.liveWindows.delete(known.identity);
    known.closed = true;
    known.issued.clear();
    for (const actor of session.actors) this.views.get(actor)?.delete(known.id);
  }
  private async windowsNow(session: CallerSession, client: FleetHelperClient, callSignal: AbortSignal) {
    const rows = (await client.request("windows", {})).windows.filter((w) => Number.isFinite(w.processStartedAt) && w.processStartedAt > 0);
    this.assertActive(session, callSignal);
    const live = new Set(rows.map(identityOf));
    for (const known of session.liveWindows.values()) if (!live.has(known.identity)) this.closeWindow(session, known);
    return rows;
  }
  private async resolveWindow(session: CallerSession, client: FleetHelperClient, id: string, callSignal: AbortSignal, viewOnly = false) {
    const known = session.windows.get(id);
    if (!known || known.closed) throw unavailable(known?.closed ? "closed" : undefined);
    const windows = await this.windowsNow(session, client, callSignal);
    const window = windows.find((w) => identityOf(w) === known.identity);
    if (!window) throw unavailable("closed");
    const reason = availableReason(window, viewOnly);
    if (reason) throw unavailable(reason);
    return { known, window };
  }

  private async list(session: CallerSession, client: FleetHelperClient, query: string | undefined, callSignal: AbortSignal) {
    if (!query) return renderApps((await this.windowsNow(session, client, callSignal)).map((w) => windowLine(this.registerWindow(session, w).id, w, this.os)), undefined);
    const result = await client.request("windows", { query });
    this.assertActive(session, callSignal);
    return renderApps(result.windows.filter((w) => w.processStartedAt > 0).map((w) => windowLine(this.registerWindow(session, w).id, w, this.os)), result.installed);
  }

  private async open(session: CallerSession, args: OpenArgs, actor: string, callSignal: AbortSignal) {
    const resolved = await this.deps.platform.resolveApp(args.app, callSignal);
    this.assertActive(session, callSignal);
    if ("error" in resolved) throw new InvalidComputerUseParameters((this.os === "win32" ? {
      exact_target_required: "Use an absolute .exe or .lnk path, an exact AppUserModelID, or an exact Start menu app name.",
      unambiguous_target_required: "That name did not match exactly one Start menu app; use the absolute .exe or .lnk path.",
      installed_target_required: "Use an existing .exe or .lnk path.",
    } : {
      exact_target_required: "Use an exact .app path or an unambiguous bundle ID.",
      unambiguous_target_required: "Bundle ID did not match exactly one installation; use the exact .app path.",
      installed_target_required: "Use an existing .app bundle path.",
    })[resolved.error]);
    const target = appTargetForResolved(resolved, this.os);
    const { lease, acquired } = this.acquireAppLease(session, target);
    const { app } = resolved;
    this.views.delete(actor);
    this.publishCapture(session);
    try {
      const opened = await this.shared.withResources(["foreground"], callSignal, async () => {
        this.assertActive(session, callSignal);
        this.assertOwnsApp(session, lease.appKey, lease.appLabel);
        return this.deps.platform.openApp(app, callSignal, args.activate === true);
      });
      if (!opened.requestDispatched && acquired) this.releaseAppLease(session, lease.appKey);
      const result = renderOpen(opened.requestDispatched, Boolean(opened.error), app);
      return { result, code: result.isError ? opened.requestDispatched ? "dispatch_unknown" : "not_sent:open_failed" : "ok" };
    } catch (error) {
      if (acquired) this.releaseAppLease(session, lease.appKey);
      throw error;
    }
  }

  private rememberElements(known: KnownWindow, elements: HelperElement[]): void {
    if (known.closed) return;
    for (const { ref, role, actions, settable } of elements) {
      if (isElementId(ref)) known.issued.set(ref, { role, actions, settable });
    }
  }

  private issuedElement(known: KnownWindow, ref: string) {
    const element = known.issued.get(ref);
    if (!element) throw new FleetHelperError("stale_element");
    return element;
  }

  private async observe(session: CallerSession, client: FleetHelperClient, args: StateArgs, actor: string, callSignal: AbortSignal, caller?: Caller) {
    const { known, window } = await this.resolveWindow(session, client, args.window, callSignal, args.image === true);
    const { lease, acquired } = this.acquireAppLease(session, appTargetForWindow(window, this.os));
    try {
      if (args.expand) this.issuedElement(known, args.expand);
      const { elements, image, omitted, window: observed, viewOnly, imageNote } = await client.request("snapshot", {
        ...address(window), find: args.find, expand: args.expand, limit: args.limit ?? 200, valueLimit: 80, image: args.image ?? false,
      });
      this.assertActive(session, callSignal);
      if (identityOf(observed) !== known.identity) { this.closeWindow(session, known); throw unavailable("closed"); }
      // 필터에 보이지 않는다고 요소가 사라진 것은 아니다. 현재 동일성은 헬퍼가 확인한다.
      if (!args.expand) this.rememberElements(known, elements);
      if (client.hello?.permissions.accessibility === false) this.publishCapture(session, undefined, "accessibility_permission_required");
      else this.publishCapture(session, window.startedAtSource === "kernel" ? undefined : observed, { actor, lease });
      let view: string | undefined;
      if (args.image && image && caller?.canDeliver?.() !== false && image.width > 0 && image.height > 0 && ["image/png", "image/jpeg"].includes(image.mime) && image.data) {
        view = `v${++this.viewSequence}`;
        const views = this.views.get(actor) ?? new Map();
        views.set(args.window, { id: view, frame: { ...observed.frame }, width: image.width, height: image.height });
        this.views.set(actor, views);
      }
      const retry = session.frontRetry;
      if (retry?.focusToken && retry.actor === actor && retry.window === args.window && !viewOnly && !args.expand) {
        retry.observed = { targets: new Set(elements.map(({ ref }) => ref)), view };
      }
      const result = renderState(args.window, observed, elements, omitted, args.expand, view, viewOnly === true, this.os, imageNote);
      return view && image ? { ...result, content: [...result.content, { type: "image", data: image.data, mimeType: image.mime }] } : result;
    } catch (error) {
      if (acquired) this.releaseAppLease(session, lease.appKey);
      throw error;
    }
  }

  private resourcesForAction(args: ActionArgs): readonly SharedResource[] {
    if (args.action === "paste") return ["foreground", "clipboard"];
    // Windows는 동적 B-route(ForegroundGuard)·키상태(AttachThreadInput)가 액션 실행 중에 갈릴 수 있어 액션을 보수적으로 직렬화한다.
    // 순수 읽기(windows/snapshot/verify)는 락 없이 병렬 실행된다.
    if (this.os === "win32") return ["foreground"];
    if (args.foreground === true || args.action === "type" || args.action === "key" || args.action === "drag") return ["foreground"];
    return [];
  }

  private async ensureInputAllowed(client: FleetHelperClient, callSignal: AbortSignal): Promise<void> {
    const check = client.hello?.selfCheck;
    const needsRecheck = Boolean(client.hello && check && !check.ok && check.retryable === true);
    try {
      if (needsRecheck) {
        await this.shared.withResources(["foreground"], callSignal, () => client.ensureInputAllowed());
      } else {
        await client.ensureInputAllowed();
      }
    } finally {
      this.selfCheckFailed = this.failedSelfCheck(client);
    }
  }

  private async restoreFront(session: CallerSession) {
    const retry = session.frontRetry;
    delete session.frontRetry;
    await retry?.finish?.();
  }

  // Keep the same FIFO reservation across tool calls. A second helper borrowing focus
  // during observation would otherwise look like a user switch to the native guard.
  private async reserveFront(session: CallerSession, client: FleetHelperClient, signal: AbortSignal, actor: string, window: string) {
    const release = await this.shared.reserveForeground(signal);
    try { this.assertActive(session, signal); } catch (error) { release(); throw error; }
    const focusToken = randomUUID();
    let cleanup: Promise<void> | undefined;
    const finish = () => {
      clearTimeout(timer);
      // Cleanup is idempotent and must not change the dispatch verdict. Keep the
      // expired ticket until the next call so a late click cannot fall back to background.
      return cleanup ??= client.request("restoreFront", { focusToken }).then(release, release);
    };
    const timer = setTimeout(finish, 60_000);
    timer.unref();
    session.frontRetry = { actor, window, focusToken, expires: Date.now() + 60_000, finish };
    return focusToken;
  }

  private async act(session: CallerSession, client: FleetHelperClient, args: ActionArgs, actor: string, callSignal: AbortSignal, onClipboard: (value: ClipboardRestoration) => void, didSend: () => void): Promise<DeviceOutput> {
    const retry = session.frontRetry;
    const eligible = retry && retry.window === args.window && retry.actor === actor && Date.now() < retry.expires;
    if (args.action === "bring_to_front" && (!eligible || retry.focusToken)) throw new FleetHelperError("foreground_retry_unavailable");
    if (retry?.focusToken) {
      if (!eligible || args.action !== "click" || args.foreground || args.menu || !retry.observed ||
          !(args.target ? retry.observed.targets.has(args.target) : args.view && retry.observed.view === args.view)) {
        throw new FleetHelperError("foreground_target_changed");
      }
    } else delete session.frontRetry;
    await this.ensureInputAllowed(client, callSignal);
    // foreground 대체 경로는 macOS 헬퍼만 가진다. Windows는 메시지 경로와 UIA+전경 복원(결정 b753a115)으로 대신한다.
    if (args.foreground && this.os === "win32") throw new InvalidComputerUseParameters("foreground is not supported on Windows; controls without a background path already borrow focus briefly and restore it.");
    this.assertActive(session, callSignal);
    const { window, known } = await this.resolveWindow(session, client, args.window, callSignal);
    const { lease, acquired } = this.acquireAppLease(session, appTargetForWindow(window, this.os));
    let clipboard: ClipboardRestoration | undefined;
    try {
      if (args.action === "bring_to_front") {
        const focusToken = await this.reserveFront(session, client, callSignal, actor, args.window);
        this.assertActive(session, callSignal);
        this.assertOwnsApp(session, lease.appKey, lease.appLabel);
        if (!retry || Date.now() >= retry.expires) throw new FleetHelperError("foreground_retry_unavailable");
        const response = await client.request("bringToFront", { ...address(window), focusToken });
        if (response.active !== true) throw new FleetHelperError("foreground_unavailable");
        this.views.get(actor)?.delete(args.window);
        return withOk(textResult(`Brought ${args.window} to front; no click sent. Call computer_state on ${args.window}, recheck the target, then click once within 60 seconds. Focus is restored if still owned; end the session to cancel.`));
      }
      const element = args.target ? this.issuedElement(known, args.target) : undefined;
      const end = dragPoint(args.to);
      const point = args.x !== undefined && args.y !== undefined ? { x: args.x, y: args.y } : undefined;
      const view = point || end ? this.views.get(actor)?.get(args.window) : undefined;
      if (point || end) {
        if (!view || args.view !== view.id || !sameFrame(view.frame, window.frame)) {
          if (view && !sameFrame(view.frame, window.frame)) this.views.get(actor)?.delete(args.window);
          throw new FleetHelperError("coordinates_need_image");
        }
        if ((point && !pointInView(point, view)) || (end && !pointInView(end, view))) throw new InvalidComputerUseParameters("Coordinates must be inside the image.");
      }
      if (args.to && !end) this.issuedElement(known, args.to);
      if (args.action === "drag" && ["chromium", "electron", "catalyst"].includes(window.engine)) throw new FleetHelperError("drag_unsupported", false, { settableSlider: element?.role === "AXSlider" && element.settable === true });
      const name = args.action === "ax_action" ? element?.actions?.find((raw) => offeredAction(raw) === args.name) : undefined;
      if (args.action === "ax_action" && !name) throw new FleetHelperError("invalid_name");
      if (args.action === "paste" && (window.hidden || window.minimized)) {
        // paste는 cmd+v 키라 화면에 없는 창에는 닿지 않는다. 포커스와 클립보드를 건드리기 전에 거절한다.
        throw new FleetHelperError("needs_visible_window", false, { reason: window.hidden ? "hidden" : "minimized" });
      }
      this.assertActive(session, callSignal);
      this.publishCapture(session, window.startedAtSource === "kernel" ? undefined : window, { actor, lease });
      const target = { ...address(window), ref: args.target };
      const needed: readonly SharedResource[] = retry?.focusToken ? [] : this.resourcesForAction(args);
      const reply = await this.shared.withResources(needed, callSignal, async () => {
        this.assertActive(session, callSignal);
        this.assertOwnsApp(session, lease.appKey, lease.appLabel);
        let leaseHandle: ClipboardLease | undefined;
        let params: object;
        if (args.action === "paste") {
          const focus = await client.request("focus", target);
          if (!focus.editable) throw new FleetHelperError("no_editable_focus");
          this.assertActive(session, callSignal);
          try {
            const text = args.text!;
            const html = args.format === "md" ? await marked.parse(text, { async: false }) : args.format === "html" ? text : undefined;
            leaseHandle = await this.deps.platform.preparePaste({ text, ...(html === undefined ? {} : { html }) }, callSignal);
          } catch {
            throw new FleetHelperError("clipboard_prepare_failed");
          }
          // 일반 텍스트 붙여넣기만 헬퍼가 같은 문자열이 늘었는지로 검증한다. md·html은 필드 값이 원문과 달라 관측 결과를 그대로 쓴다.
          const plain = args.format === undefined || args.format === "text";
          params = { ...target, ref: args.target ?? focus.focusedRef, action: "key", key: "cmd+v", requireEditableFocus: true, ...(plain ? { text: args.text } : {}) };
        } else {
          params = { ...target, focusToken: retry?.focusToken, action: args.action, expectedFrame: view?.frame, name, ...point, text: args.text, key: args.key, direction: args.direction, pages: args.pages, foreground: retry?.focusToken ? undefined : args.foreground, menu: args.menu, to: end ?? (args.to ? { ref: args.to } : undefined) };
        }
        try {
          this.assertActive(session, callSignal);
          const result = await client.request("act", params).catch((error: unknown) => {
            if (!retry?.focusToken && args.action === "click" && !args.foreground && !args.menu && error instanceof FleetHelperError &&
                !error.uncertain && (error.code === "foreground_required" || error.code === "background_unavailable")) {
              session.frontRetry = { actor, window: args.window, expires: Date.now() + 60_000 };
              return null;
            }
            throw error;
          });
          if (!result) return null;
          if (!result.sent || !result.via || !["ax", "event", "event+focus", "foreground", "message", "message+keystate", "uia"].includes(result.via)) throw new FleetHelperError("timeout", true);
          didSend();
          return result;
        } finally {
          if (leaseHandle) {
            try { clipboard = await leaseHandle.finish(); } catch { clipboard = "failed"; }
            onClipboard(clipboard);
          }
        }
      });
      this.assertActive(session, callSignal);
      if (!reply) return { code: "not_sent:foreground_required", result: textResult(`click ${args.window}: not sent: foreground_required — No background path. Call computer_action with action bring_to_front, window ${args.window} and reason, then computer_state to recheck before one click.`, true) };
      const changes: string[] = [];
      for (const change of reply.windowsChanged ?? []) {
        if (change.op === "+" && change.window.processStartedAt > 0 && change.window.onCurrentSpace && change.window.title.trim()) {
          changes.push(`+ ${windowLine(this.registerWindow(session, change.window).id, change.window, this.os)}`);
        }
        if (change.op === "-") {
          const closed = session.liveWindows.get(identityOf(change.window));
          if (closed) {
            this.closeWindow(session, closed);
            changes.push(`- ${windowLine(closed.id, change.window, this.os)}`);
            if (closed === known) this.publishCapture(session);
          }
        }
      }
      // 헬퍼가 보조 창 변경만 보고 관측을 끝냈다면, 변화 없음으로 단정할 수 없다.
      const onlyWindowNoise = reply.observation === "changes" && reply.windowsChanged?.length && !changes.length && !reply.changes.length && !reply.changesMore;
      const { result, code, exposed } = renderAction(args, onlyWindowNoise ? { ...reply, observation: "unobservable" } : reply, changes, clipboard, this.os);
      this.rememberElements(known, exposed);
      return { result, code };
    } catch (error) {
      if (acquired && !callSignal.aborted && error instanceof FleetHelperError && !error.uncertain) {
        this.releaseAppLease(session, lease.appKey);
      }
      throw error;
    }
  }

  private async verify(session: CallerSession, client: FleetHelperClient, args: VerifyArgs, actor: string, callSignal: AbortSignal): Promise<DeviceOutput> {
    const unknown = (reason: string, index = 0) => ({ result: renderVerify({ status: "unknown", reason, index, waitedMs: 0 }, args.expect), code: "unknown" });
    try {
      const { window, known } = await this.resolveWindow(session, client, args.window, callSignal);
      const { lease, acquired } = this.acquireAppLease(session, appTargetForWindow(window, this.os));
      try {
        const stale = args.expect.findIndex((condition) => condition.target && !known.issued.has(condition.target));
        if (stale >= 0) {
          if (acquired) this.releaseAppLease(session, lease.appKey);
          return unknown("stale_element", stale);
        }
        this.publishCapture(session, window.startedAtSource === "kernel" ? undefined : window, { actor, lease });
        const expect = args.expect.map(({ target, role, ...rest }) => ({ ...rest, ref: target, role: role ? nativeRole(role) : undefined }));
        const reply = await client.request("verify", { ...address(window), expect, timeoutMs: args.timeoutMs ?? 0 });
        this.assertActive(session, callSignal);
        return { result: renderVerify(reply, args.expect), code: reply.status };
      } catch (error) {
        if (acquired) this.releaseAppLease(session, lease.appKey);
        throw error;
      }
    } catch (error) {
      if (error instanceof FleetHelperError && error.code === "window_unavailable") { this.publishCapture(session); return unknown("window_unavailable"); }
      throw error;
    }
  }
}
