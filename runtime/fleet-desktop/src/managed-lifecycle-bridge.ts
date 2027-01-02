import type { HomeUseKind } from "@fleet-console/protocol/desktop/home-use";
import {
  consoleLifecycleActions,
  type ConsoleLifecycleAction,
  type ConsoleManagedLifecycle,
  type ConsoleManagedPhase,
  type ConsoleManagementRelation,
} from "@fleet-console/protocol/lifecycle/management";

import type {
  BridgeManagedConsoleDetails,
  BridgeManagedPermissionKind,
  BridgeManagedUnmanage,
  BridgeManagedServerListResult,
  BridgeOsPermissionStatus,
  BridgeServerSetupCandidate,
  BridgeServerSetupJob,
  BridgeServerSetupPlace,
} from "../bridge/index.js";
import { HOME_CONNECTION_ID, type ConnectionRegistry } from "./connection-registry.js";
import type { SshConsoleManager } from "./ssh-console-manager.js";
import { parseSshDestination } from "./ssh-host.js";
import {
  wslConsoleDetail,
  type ConsoleManagedDetail,
  type ConsoleSetupJob,
  type WslConsoleManager,
} from "./wsl-console-manager.js";

/**
 * Desktop 메인 프로세스 관리 수명 명령 판정, 관리 상세·WSL·권한 IPC 처리기 및 `connections.wake` 발화기 (`src/managed-lifecycle-bridge.ts`).
 *
 * - `shell.managedRun` / `managedGetDetails` / `managedTakeOver` / `managedMaintenance` / `managedRemove` / `managedRequestPermission`:
 *   - 오직 메인의 관리 증명(`managedKey !== null`, 집 또는 등록된 WSL·SSH)이 있는 연결만 허용한다.
 *   - 원격 서버(`requiresJoin === true` 또는 `managedKey === null`)·미등록 id는 관리자를 부르지 않고 즉시 거절한다.
 *   - 문서가 준 문자열을 주소나 명령으로 해석하지 않으며, 호출 시점에 감독자·WSL 관리자의 최신 증명으로
 *     `consoleLifecycleActions(...)` 허용 여부를 재판정한다.
 *   - 반환 DTO에는 서버 출처·호스트·포트·파일 경로·인증서 지문·명령 문자열을 절대 싣지 않는다.
 * - `connections.wake`:
 *   - `powerMonitor` 절전 복귀 → `{ reason: "resume" }`
 *   - OS 네트워크 복귀 → `{ reason: "online" }`
 *   - 관리 서버(집·WSL) 복귀 세 경우(업데이트 뒤 재기동, 수명 명령 재시작/시작, 사이드카 스스로 다시 뜸) →
 *     `{ reason: "online", id: targetId }` (공용 연결의 `incompatible` 복귀 경로 포함).
 */

export interface ManagedProofState {
  readonly management: ConsoleManagementRelation;
  readonly lifecycle: ConsoleManagedLifecycle | null;
  readonly identityProven: boolean;
}

export interface ManagedHomePermissions {
  readonly screenRecording: BridgeOsPermissionStatus;
  readonly accessibility: BridgeOsPermissionStatus;
}

type MaintenanceKind = NonNullable<BridgeManagedConsoleDetails["maintenance"]>["kind"];
export interface ManagedHomePort {
  readonly updateStatus?: () => { updating: boolean; failed: boolean };
  readonly state: () => Promise<ManagedProofState>;
  /** 허용된 수명 동작(`start` | `restart`)을 실행하고 새 집 Console origin을 돌려준다. */
  readonly run: (action: "start" | "restart") => Promise<string>;
  readonly version?: () => string | null;
  readonly permissions?: () => ManagedHomePermissions | undefined;
}

export interface ManagedWslTargetSnapshot {
  readonly key: string;
  readonly label: string;
  readonly origin: string | null;
  readonly version?: string | null;
  readonly phase?: ConsoleManagedPhase | null;
  readonly phaseStartedAt?: number | null;
  readonly state: ManagedProofState;
  readonly detail?: ConsoleManagedDetail;
  /** How this computer reaches it. Absent means WSL. */
  readonly path?: "ssh";
  readonly ssh?: NonNullable<BridgeManagedConsoleDetails["ssh"]>;
  readonly homeUse?: BridgeManagedConsoleDetails["homeUse"];
  /** The token relayed screen requests must carry. It goes to the relay only, never into details. */
  readonly localKey?: string | null;
}

/** What the bridge asks of the Consoles this Desktop manages beside the home one, whichever way it reaches them. */
export interface ManagedWslPort {
  readonly retryMaintenanceDiscovery?: (key: string) => void;
  readonly list: () => Promise<readonly ManagedWslTargetSnapshot[]>;
  readonly run: (key: string, action: ConsoleLifecycleAction) => Promise<string | null>;
  readonly takeOver: (key: string) => Promise<unknown>;
  readonly maintenance: (key: string, kind: MaintenanceKind) => Promise<unknown>;
  readonly remove: (key: string) => Promise<boolean>;
  readonly setHomeUse?: (key: string, kind: HomeUseKind, on: boolean) => void;
}

/** Places of one kind the add window can install on. Reading candidates contacts no server and wakes no distribution. */
export interface ManagedSetupPort {
  readonly candidates: () => Promise<readonly BridgeServerSetupCandidate[]>;
  readonly jobs: () => readonly ConsoleSetupJob[];
  readonly connect: (address: string) => void;
  readonly dismiss: (address: string) => void;
  readonly answer: (address: string, move: boolean) => boolean;
}

function createManagerPort(manager: WslConsoleManager): Omit<ManagedWslPort, "list"> & Omit<ManagedSetupPort, "candidates"> {
  return {
    run: (key, action) => action === "start" ? manager.start(key) : action === "restart" ? manager.restart(key) : manager.stop(key).then(() => null),
    takeOver: (key) => manager.takeOver(key),
    maintenance: (key, kind) => manager.update(key, { kind }),
    remove: (key) => manager.remove(key),
    setHomeUse: (key, kind, on) => manager.setHomeUse(key, kind, on),
    retryMaintenanceDiscovery: (key) => manager.retryMaintenanceDiscovery(key),
    jobs: () => manager.listJobs(),
    connect: (address) => { manager.connect(address); },
    dismiss: (address) => manager.forgetJob(address),
    answer: (address, move) => manager.answer(address, move),
  };
}

async function listTargets(manager: WslConsoleManager): Promise<readonly ManagedWslTargetSnapshot[]> {
  return (await manager.list()).map((view) => ({
    key: view.key, label: view.distro, origin: view.origin, version: view.version, phase: view.phase, phaseStartedAt: view.phaseStartedAt,
    state: { management: view.management, lifecycle: view.lifecycle, identityProven: view.identityProven },
    detail: wslConsoleDetail(view),
  }));
}

export function createManagedWslPort(manager: WslConsoleManager): ManagedWslPort & ManagedSetupPort {
  return {
    ...createManagerPort(manager),
    // Windows itself leads its localhost into the distribution, so there is no tunnel to turn on.
    list: async () => (await listTargets(manager)).map((target) => {
      const { browser, chrome } = manager.homeUse(target.key);
      return { ...target, homeUse: { browser, chrome } };
    }),
    candidates: async () => (await manager.distros()).filter((distro) => !distro.managed).map((distro) => ({ via: "wsl" as const, address: distro.name, detail: null })),
  };
}

/** Servers over SSH: the same port plus what only they have. */
export interface ManagedSshPort extends ManagedWslPort, ManagedSetupPort {
  readonly has: (key: string) => boolean;
  readonly trust: (address: string, fingerprint: string) => Promise<void>;
  readonly setAutostart: (key: string, on: boolean) => Promise<boolean | null>;
  readonly uninstall: (key: string) => Promise<void>;
  readonly reconnect: (key: string) => Promise<void>;
}

export function createManagedSshPort(manager: SshConsoleManager, readCandidates: () => readonly { readonly address: string; readonly detail: string | null }[]): ManagedSshPort {
  return {
    ...createManagerPort(manager),
    has: (key) => manager.has(key),
    list: async () => (await listTargets(manager)).map((target) => ({
      ...target,
      path: "ssh" as const,
      homeUse: manager.homeUse(target.key),
      ssh: { link: manager.linkFailure(target.key), connected: manager.isLinked(target.key), autostart: manager.autostart(target.key) },
      localKey: manager.localKeyOf(target),
    })),
    candidates: async () => { const taken = new Set(manager.registered()); return readCandidates().filter((entry) => !taken.has(entry.address)).map((entry) => ({ ...entry, via: "ssh" as const })); },
    trust: (address, fingerprint) => manager.trust(address, fingerprint),
    setAutostart: (key, on) => manager.setAutostart(key, on),
    uninstall: (key) => manager.uninstall(key),
    reconnect: (key) => manager.reconnect(key),
  };
}

/** Both kinds of managed target in one list, each call going to the manager that registered the key. */
export function joinManagedPorts(wsl: ManagedWslPort | null, ssh: ManagedSshPort): ManagedWslPort {
  const portOf = (key: string): ManagedWslPort => {
    if (ssh.has(key)) return ssh;
    if (!wsl) throw new Error("managed_target_unknown");
    return wsl;
  };
  return {
    list: async () => (await Promise.all([wsl?.list() ?? [], ssh.list()])).flat(),
    run: async (key, action) => portOf(key).run(key, action),
    takeOver: async (key) => portOf(key).takeOver(key),
    maintenance: async (key, kind) => portOf(key).maintenance(key, kind),
    remove: async (key) => portOf(key).remove(key),
    setHomeUse: (key, kind, on) => portOf(key).setHomeUse?.(key, kind, on),
    retryMaintenanceDiscovery: (key) => (ssh.has(key) ? ssh : wsl)?.retryMaintenanceDiscovery?.(key),
  };
}

export interface ManagedWakeEvent {
  readonly reason: "online" | "resume";
  readonly id?: string;
}

export type ManagedRecoveryCause = "update" | "lifecycle" | "self-recovery";

export interface PowerMonitorLike {
  on(event: "resume", listener: () => void): unknown;
  removeListener(event: "resume", listener: () => void): unknown;
}

export interface ManagedLifecycleBridgeDeps {
  readonly registry: ConnectionRegistry;
  readonly managedHome?: ManagedHomePort;
  readonly managedWsl?: ManagedWslPort;
  readonly managedSsh?: ManagedSshPort;
  /** WSL distributions the add window can install on. Absent where there is no WSL. */
  readonly wslSetup?: ManagedSetupPort;
  readonly powerMonitor?: PowerMonitorLike;
  readonly emitWake: (event: ManagedWakeEvent) => void;
  readonly emitManagedTargetsChanged?: (targets: readonly string[]) => void;
  readonly emitManagedDetailsChanged?: (event: { readonly target: string; readonly details: BridgeManagedConsoleDetails | null }) => void;
  readonly onManagedConnectionRemoved?: (id: string) => void;
  readonly requestPermission?: (kind: BridgeManagedPermissionKind) => boolean;
  readonly openLogsFolder?: (target?: string) => Promise<void> | void;
  readonly confirmUnmanage?: (label: string) => Promise<boolean>;
  readonly log?: (message: string) => void;
}

export interface ManagedRunResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface ManagedLifecycleBridge {
  /** `shell.managedRun` 처리기. 관리 증명이 없는 원격·미등록 대상은 즉시 거절한다. */
  run(target: string, action: ConsoleLifecycleAction): Promise<ManagedRunResult>;
  /** `shell.managedGetDetails` 처리기. 관리 대상이 아니면 null. */
  getDetails(target: string): Promise<BridgeManagedConsoleDetails | null>;
  cachedDetails(target: string): BridgeManagedConsoleDetails | undefined;
  /** `shell.managedRequestPermission` 처리기. 관리 증명이 있는 대상만 OS 권한 안내를 연다. */
  requestPermission(target: string, kind: BridgeManagedPermissionKind): { readonly ok: boolean };
  /** `shell.managedServerList` 처리기. 이름만 읽는다. 어느 서버에도 접속하지 않고 배포판도 깨우지 않는다. */
  setupList(): Promise<BridgeManagedServerListResult>;
  /** `shell.managedServerConnect` 처리기. 주소가 아니면 null. 결과는 일감으로 돌아온다. */
  setupConnect(place: BridgeServerSetupPlace): BridgeServerSetupJob | null;
  setupDismiss(place: BridgeServerSetupPlace): void;
  /** `shell.managedServerChoose` 처리기. 그 자리의 일감이 사람의 답을 기다릴 때만 받는다. */
  setupChoose(place: BridgeServerSetupPlace, move: boolean): ManagedRunResult;
  /** 화면에 넘길 수 있는 일감 목록. */
  setupJobs(): readonly BridgeServerSetupJob[];
  sshTrust(address: string, fingerprint: string): Promise<ManagedRunResult>;
  setAutostart(target: string, on: boolean): Promise<ManagedRunResult>;
  /** `shell.managedSetHomeUse` 처리기. 이 머신이 이 컴퓨터의 브라우저·크롬·터널을 쓸지 정한다. 서버에 묻지 않으므로 연결이 없어도 된다. */
  setHomeUse(target: string, kind: HomeUseKind, on: boolean): ManagedRunResult;
  /** 서버에 설치한 것까지 지운다. 목록에서만 빼는 것은 `remove`다. */
  uninstall(target: string): Promise<ManagedRunResult>;
  /** `shell.managedReconnect` 처리기. 사람이 누르면 다음 자동 시도를 기다리지 않고 SSH를 다시 잇는다. */
  reconnect(target: string): Promise<ManagedRunResult>;
  /** `shell.managedTakeOver` 처리기. */
  takeOver(target: string): Promise<ManagedRunResult>;
  /** `shell.managedMaintenance` 처리기. */
  maintenance(target: string, kind: MaintenanceKind): Promise<ManagedRunResult>;
  /** `shell.managedRemove` 처리기. */
  remove(target: string): Promise<ManagedRunResult>;
  /** `shell.managedOpenLogsFolder` 처리기. */
  openLogsFolder(target?: string): Promise<{ readonly ok: true }>;
  /** 집 서버가 업데이트·수명 명령·자체 복구로 다시 떴을 때 명부 origin을 갱신하고 `wake("online", "home")`을 민다. */
  notifyHomeRecovered(origin: string, cause: ManagedRecoveryCause): void;
  /** 관리 WSL 서버가 업데이트·자체 복구 등으로 다시 떴을 때 `wake("online", id)`를 민다. */
  notifyManagedServerRecovered(targetId: string, origin: string | null, cause: ManagedRecoveryCause): void;
  /** OS 네트워크 복귀 시 모든 연결에 `wake("online")`을 민다. */
  notifyNetworkOnline(): void;
  /** 등록된 WSL 관리 서버 상태를 읽어 명부와 `managedTargetsChanged`·`managedDetailsChanged`를 맞추고, 스스로 복구된 서버에 `wake`를 민다. */
  syncManagedWsl(): Promise<void>;
  /** 집 서버 상세 스냅샷을 갱신해 구독 중인 화면에 알린다. */
  refreshHomeDetails(): Promise<void>;
  dispose(): void;
}

function detailsPayloadKey(details: BridgeManagedConsoleDetails | null | undefined): string | null {
  if (!details) return null;
  return JSON.stringify({ ...details, revision: 0 });
}

export function createManagedLifecycleBridge(deps: ManagedLifecycleBridgeDeps): ManagedLifecycleBridge {
  const { registry } = deps;
  const inFlight = new Set<string>();
  const lastWslRunningOrigin = new Map<string, string | null>();
  const lastDetailsByTarget = new Map<string, BridgeManagedConsoleDetails>();
  const revisionByTarget = new Map<string, number>();
  let homeRestartStartedAt: number | null = null;
  let lastManagedTargetsJson = JSON.stringify(registry.managedTargetIds());
  let disposed = false;

  // Serialized sync queue: at most one `managedWsl.list()` runs at a time, and any request that
  // arrives mid-flight coalesces into a single follow-up pass whose completion its caller awaits.
  let syncRunning = false;
  let queuedSyncPromise: Promise<void> | null = null;
  let resolveQueuedSync: (() => void) | null = null;
  let queuedForceTargets = new Set<string>();

  const nextRevision = (target: string): number => {
    const next = (revisionByTarget.get(target) ?? 0) + 1;
    revisionByTarget.set(target, next);
    return next;
  };

  const emitTargetsIfChanged = (): void => {
    const targets = registry.managedTargetIds();
    const serialized = JSON.stringify(targets);
    if (serialized === lastManagedTargetsJson) return;
    lastManagedTargetsJson = serialized;
    deps.emitManagedTargetsChanged?.(targets);
  };

  const emitDetailsIfChanged = (
    target: string,
    details: BridgeManagedConsoleDetails | null,
    force = false,
  ): BridgeManagedConsoleDetails | null => {
    if (disposed) return details;
    const prev = lastDetailsByTarget.get(target);
    if (!force && detailsPayloadKey(prev) === detailsPayloadKey(details)) {
      return prev ?? null;
    }
    if (details === null) {
      lastDetailsByTarget.delete(target);
      deps.emitManagedDetailsChanged?.({ target, details: null });
      return null;
    }
    const stamped: BridgeManagedConsoleDetails = { ...details, revision: nextRevision(target) };
    lastDetailsByTarget.set(target, stamped);
    deps.emitManagedDetailsChanged?.({ target, details: stamped });
    return stamped;
  };

  const emitWakeSafe = (event: ManagedWakeEvent): void => {
    if (disposed) return;
    deps.emitWake(event);
  };

  const buildHomeDetails = async (): Promise<BridgeManagedConsoleDetails | null> => {
    const conn = registry.get(HOME_CONNECTION_ID);
    if (!conn || conn.managedKey !== HOME_CONNECTION_ID || !deps.managedHome) return null;
    const state = await deps.managedHome.state();
    const update = deps.managedHome.updateStatus?.();
    const restarting = homeRestartStartedAt !== null;
    const lifecycle = restarting ? "starting" : state.lifecycle;
    const phase: ConsoleManagedPhase | null = restarting ? "restarting" : update?.updating ? "updating" : null;
    const phaseStartedAt = restarting ? homeRestartStartedAt : null;
    const actions = restarting || update?.updating ? [] : consoleLifecycleActions({ ...state, home: true });
    const permissions = deps.managedHome.permissions?.();
    return {
      target: conn.id,
      label: conn.label,
      home: true,
      version: deps.managedHome.version?.() ?? null,
      management: state.management,
      path: "loopback",
      lifecycle,
      phase,
      phaseStartedAt,
      revision: revisionByTarget.get(conn.id) ?? 0,
      unmanage: null,
      actions,
      installing: false,
      updating: update?.updating ?? false,
      takeover: false,
      removable: false,
      failure: update?.failed ? "install" : null,
      unverified: false,
      maintenance: null,
      ...(permissions ? { permissions } : {}),
    };
  };

  const resolveWslPhase = (view: ManagedWslTargetSnapshot): ConsoleManagedPhase | null => {
    if (view.phase !== undefined) return view.phase;
    const detail = view.detail ?? {};
    if (detail.updating === true) return "updating";
    if (detail.installing === true) return "installing";
    return null;
  };

  const computeWslUnmanage = (view: ManagedWslTargetSnapshot): Exclude<BridgeManagedUnmanage, null> => {
    const detail = view.detail ?? {};
    const phase = resolveWslPhase(view);
    // Forgetting a server leaves its Console running there, so there is nothing to stop first.
    if (view.path === "ssh") return phase !== null ? "stop-first" : "allowed";
    if (phase !== null || detail.installing === true || detail.updating === true) return "stop-first";
    if (
      view.state.management === "this-desktop"
      && view.state.lifecycle !== "stopped"
      && view.state.lifecycle !== "failed"
    ) {
      return "stop-first";
    }
    return "allowed";
  };

  const isWslRemovable = (view: ManagedWslTargetSnapshot): boolean => computeWslUnmanage(view) === "allowed";

  const buildWslDetails = (
    targetId: string,
    label: string,
    view: ManagedWslTargetSnapshot,
  ): BridgeManagedConsoleDetails => {
    const detail = view.detail ?? {};
    const phase = resolveWslPhase(view);
    const phaseStartedAt = phase !== null ? (view.phaseStartedAt ?? null) : null;
    const actions = phase !== null ? [] : consoleLifecycleActions({ ...view.state, home: false });
    const unmanage = computeWslUnmanage(view);
    const removable = unmanage === "allowed";
    return {
      target: targetId,
      label,
      home: false,
      version: view.version ?? null,
      management: view.state.management,
      path: view.path ?? "wsl",
      lifecycle: view.state.lifecycle,
      phase,
      phaseStartedAt,
      revision: revisionByTarget.get(targetId) ?? 0,
      unmanage,
      actions,
      installing: phase === "installing" || detail.installing === true,
      updating: phase === "updating" || detail.updating === true,
      takeover: detail.takeover === true,
      removable,
      failure: detail.failure ?? null,
      unverified: detail.unverified === true,
      maintenance: detail.maintenance ?? null,
      ...(view.ssh ? { ssh: view.ssh } : {}),
      ...(view.homeUse ? { homeUse: view.homeUse } : {}),
    };
  };

  const refreshHomeDetails = async (): Promise<void> => {
    if (disposed) return;
    try {
      const details = await buildHomeDetails();
      if (details) emitDetailsIfChanged(HOME_CONNECTION_ID, details);
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge home details failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const onResume = (): void => {
    deps.log?.("managed-lifecycle-bridge powerMonitor resume -> connections.wake(resume)");
    emitWakeSafe({ reason: "resume" });
  };
  deps.powerMonitor?.on("resume", onResume);

  const notifyHomeRecovered = (origin: string, cause: ManagedRecoveryCause): void => {
    if (disposed) return;
    registry.registerHome({ origin });
    emitTargetsIfChanged();
    deps.log?.(`managed-lifecycle-bridge home recovered cause=${cause} -> connections.wake(online, home)`);
    emitWakeSafe({ reason: "online", id: HOME_CONNECTION_ID });
    void refreshHomeDetails();
  };

  const notifyManagedServerRecovered = (
    targetId: string,
    origin: string | null,
    cause: ManagedRecoveryCause,
  ): void => {
    if (disposed) return;
    const connection = registry.get(targetId);
    if (!connection || connection.managedKey === null || connection.requiresJoin) return;
    if (connection.managedKey === HOME_CONNECTION_ID) {
      if (origin) notifyHomeRecovered(origin, cause);
      return;
    }
    lastWslRunningOrigin.set(connection.managedKey, origin);
    deps.log?.(`managed-lifecycle-bridge managed target recovered id=${targetId} cause=${cause}`);
    emitWakeSafe({ reason: "online", id: targetId });
  };

  const runSyncManagedWslPass = async (forceTargets: ReadonlySet<string>): Promise<void> => {
    if (disposed || !deps.managedWsl) return;
    let views: readonly ManagedWslTargetSnapshot[];
    try {
      views = await deps.managedWsl.list();
    } catch (error: unknown) {
      // Preserve 4744d84e invariant: a failed list never mutates cached state or registry.
      deps.log?.(`managed-lifecycle-bridge wsl list failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (disposed) return;

    const previousManagedIds = new Set(registry.managedTargetIds().filter((id) => id !== HOME_CONNECTION_ID));
    const previousPayloadKeys = new Map<string, string | null>();
    for (const id of previousManagedIds) {
      previousPayloadKeys.set(id, detailsPayloadKey(lastDetailsByTarget.get(id)));
    }
    const stampedInPass = new Set<string>();

    // `registry.syncManagedTargets`가 구독자를 동기 호출할 때 구 `lifecycle: "stopped"` 캐시로
    // 관리 WSL 연결이 누락되지 않도록 이미 등록된 대상의 상세 캐시를 먼저 최신 상태로 맞춘다.
    for (const view of views) {
      const existing = registry.findByManagedKey(view.key);
      if (existing) {
        const draft = buildWslDetails(existing.id, view.label || existing.label, view);
        const changed = previousPayloadKeys.get(existing.id) !== detailsPayloadKey(draft) || forceTargets.has(existing.id);
        if (changed) {
          const stamped: BridgeManagedConsoleDetails = { ...draft, revision: nextRevision(existing.id) };
          lastDetailsByTarget.set(existing.id, stamped);
          stampedInPass.add(existing.id);
        }
      }
    }

    registry.syncManagedTargets(
      views.map((view) => ({
        managedKey: view.key,
        label: view.label,
        origin: view.state.management === "this-desktop" && view.state.identityProven && view.state.lifecycle === "running"
          ? view.origin
          : null,
        ...(view.path ? { path: view.path } : {}),
        ...(view.localKey === undefined ? {} : { localKey: view.localKey }),
      })),
    );
    emitTargetsIfChanged();

    const activeKeys = new Set<string>();
    const activeTargetIds = new Set<string>();
    for (const view of views) {
      activeKeys.add(view.key);
      const registered = registry.findByManagedKey(view.key);
      if (registered) {
        activeTargetIds.add(registered.id);
        const draft = buildWslDetails(registered.id, registered.label, view);
        if (stampedInPass.has(registered.id)) {
          const current = lastDetailsByTarget.get(registered.id)!;
          const finalDetails = current.label === draft.label ? current : { ...draft, revision: current.revision };
          lastDetailsByTarget.set(registered.id, finalDetails);
          if (!disposed) {
            deps.emitManagedDetailsChanged?.({ target: registered.id, details: finalDetails });
          }
        } else {
          const changed = previousPayloadKeys.get(registered.id) !== detailsPayloadKey(draft) || forceTargets.has(registered.id);
          if (changed) {
            const stamped: BridgeManagedConsoleDetails = { ...draft, revision: nextRevision(registered.id) };
            lastDetailsByTarget.set(registered.id, stamped);
            if (!disposed) {
              deps.emitManagedDetailsChanged?.({ target: registered.id, details: stamped });
            }
          }
        }
      }
      const isProvenRunning =
        view.state.management === "this-desktop"
        && view.state.identityProven
        && view.state.lifecycle === "running"
        && view.origin !== null;
      const currentOrigin = isProvenRunning ? view.origin : null;
      const hadPrevious = lastWslRunningOrigin.has(view.key);
      const prevOrigin = lastWslRunningOrigin.get(view.key) ?? null;
      lastWslRunningOrigin.set(view.key, currentOrigin);

      // 중지·끊김 상태였다가 스스로 다시 떴거나 새 포트로 재기동된 관리 WSL 서버에 wake를 민다.
      if (hadPrevious && currentOrigin !== null && currentOrigin !== prevOrigin) {
        if (registered && !inFlight.has(registered.id)) {
          deps.log?.(`managed-lifecycle-bridge wsl self-recovered id=${registered.id}`);
          emitWakeSafe({ reason: "online", id: registered.id });
        }
      }
    }
    for (const key of [...lastWslRunningOrigin.keys()]) {
      if (!activeKeys.has(key)) lastWslRunningOrigin.delete(key);
    }
    for (const oldId of previousManagedIds) {
      if (!activeTargetIds.has(oldId)) {
        emitDetailsIfChanged(oldId, null);
        deps.onManagedConnectionRemoved?.(oldId);
      }
    }
  };

  const syncManagedWslInternal = (forceTarget?: string): Promise<void> => {
    if (disposed || !deps.managedWsl) return Promise.resolve();
    if (forceTarget) queuedForceTargets.add(forceTarget);

    if (syncRunning) {
      if (!queuedSyncPromise) {
        queuedSyncPromise = new Promise<void>((resolve) => {
          resolveQueuedSync = resolve;
        });
      }
      return queuedSyncPromise;
    }

    syncRunning = true;
    const firstPassForce = queuedForceTargets;
    queuedForceTargets = new Set<string>();

    let resolveFirstPass!: () => void;
    const firstPassPromise = new Promise<void>((resolve) => {
      resolveFirstPass = resolve;
    });

    void (async () => {
      try {
        try {
          await runSyncManagedWslPass(firstPassForce);
        } finally {
          resolveFirstPass();
        }
        while (queuedSyncPromise !== null && !disposed) {
          const finishQueued = resolveQueuedSync;
          queuedSyncPromise = null;
          resolveQueuedSync = null;
          const nextForce = queuedForceTargets;
          queuedForceTargets = new Set<string>();
          try {
            await runSyncManagedWslPass(nextForce);
          } finally {
            finishQueued?.();
          }
        }
      } finally {
        syncRunning = false;
        if (resolveQueuedSync) {
          const finish = resolveQueuedSync;
          queuedSyncPromise = null;
          resolveQueuedSync = null;
          finish();
        }
      }
    })();

    return firstPassPromise;
  };

  const syncManagedWsl = (): Promise<void> => syncManagedWslInternal();

  const resolveManagedWslConnection = (target: string) => {
    const connection = registry.get(target);
    if (!connection || connection.managedKey === null || connection.requiresJoin || connection.managedKey === HOME_CONNECTION_ID) {
      return null;
    }
    return connection;
  };

  const run = async (target: string, action: ConsoleLifecycleAction): Promise<ManagedRunResult> => {
    if (disposed) return { ok: false, reason: "disposed" };

    // 1. 명부에서 관리 증명 여부 확인: 원격 서버·미등록 id는 즉시 거절한다.
    const connection = registry.get(target);
    if (!connection || connection.managedKey === null || connection.requiresJoin) {
      deps.log?.(`managed-lifecycle-bridge refused unmanaged target action=${action}`);
      return { ok: false, reason: "not_managed" };
    }

    if (inFlight.has(connection.id)) {
      return { ok: false, reason: "busy" };
    }

    inFlight.add(connection.id);
    let didRunWslAction = false;
    let wslSynced = false;
    let didStartHomeRestart = false;
    try {
      // 2. 집 Console 판정: 호출 시점의 감독자 증명(`managedState`)으로 허용 동작을 다시 판정한다.
      if (connection.managedKey === HOME_CONNECTION_ID) {
        if (!deps.managedHome) {
          return { ok: false, reason: "managed_home_unavailable" };
        }
        if (action === "stop") {
          return { ok: false, reason: "action_not_allowed" };
        }
        const state = await deps.managedHome.state();
        if (!consoleLifecycleActions({ ...state, home: true }).includes(action)) {
          return { ok: false, reason: "action_not_allowed" };
        }
        if (action === "restart") {
          homeRestartStartedAt = Date.now();
          didStartHomeRestart = true;
          await refreshHomeDetails();
        }
        const origin = await deps.managedHome.run(action);
        homeRestartStartedAt = null;
        didStartHomeRestart = false;
        notifyHomeRecovered(origin, "lifecycle");
        return { ok: true };
      }

      // 3. 등록된 로컬 WSL 관리 Console 판정: 최신 WSL 증명 목록으로 허용 동작을 다시 판정한다.
      if (!deps.managedWsl) {
        return { ok: false, reason: "managed_wsl_unavailable" };
      }
      const views = await deps.managedWsl.list();
      const view = views.find((entry) => entry.key === connection.managedKey);
      if (!view || !consoleLifecycleActions({ ...view.state, home: false }).includes(action)) {
        return { ok: false, reason: "action_not_allowed" };
      }
      didRunWslAction = true;
      const origin = await deps.managedWsl.run(connection.managedKey, action);
      lastWslRunningOrigin.set(connection.managedKey, origin);
      await syncManagedWsl();
      wslSynced = true;
      if ((action === "start" || action === "restart") && origin !== null) {
        emitWakeSafe({ reason: "online", id: connection.id });
      }
      return { ok: true };
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "managed_run_failed";
      deps.log?.(`managed-lifecycle-bridge run failed target=${connection.id} action=${action}: ${detail}`);
      // 내부 경로·포트·프로세스 메시지가 문서로 새지 않게 고정 오류 코드만 돌려준다.
      return { ok: false, reason: "managed_run_failed" };
    } finally {
      if (didStartHomeRestart) {
        homeRestartStartedAt = null;
        await refreshHomeDetails();
      }
      if (didRunWslAction && !wslSynced) {
        await syncManagedWsl();
      }
      inFlight.delete(connection.id);
    }
  };

  const getDetails = async (target: string): Promise<BridgeManagedConsoleDetails | null> => {
    if (disposed) return null;
    const connection = registry.get(target);
    if (!connection || connection.managedKey === null || connection.requiresJoin) {
      return null;
    }
    const cached = lastDetailsByTarget.get(connection.id);
    if (connection.managedKey === HOME_CONNECTION_ID) {
      if (cached) {
        void refreshHomeDetails();
        return cached;
      }
      try {
        const details = await buildHomeDetails();
        if (details) return emitDetailsIfChanged(HOME_CONNECTION_ID, details);
        return null;
      } catch (error: unknown) {
        deps.log?.(`managed-lifecycle-bridge getDetails(home) failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    }
    if (!deps.managedWsl) return null;
    deps.managedWsl.retryMaintenanceDiscovery?.(connection.managedKey);
    if (cached) {
      void syncManagedWsl();
      return cached;
    }
    await syncManagedWsl();
    return lastDetailsByTarget.get(connection.id) ?? null;
  };

  const requestPermission = (target: string, kind: BridgeManagedPermissionKind): { readonly ok: boolean } => {
    if (disposed) return { ok: false };
    const connection = registry.get(target);
    if (!connection || connection.managedKey === null || connection.requiresJoin) {
      deps.log?.(`managed-lifecycle-bridge refused permission request for unmanaged target kind=${kind}`);
      return { ok: false };
    }
    if (!deps.requestPermission) return { ok: false };
    return { ok: deps.requestPermission(kind) };
  };

  const takeOver = async (target: string): Promise<ManagedRunResult> => {
    if (disposed) return { ok: false, reason: "disposed" };
    const connection = resolveManagedWslConnection(target);
    if (!connection || !deps.managedWsl?.takeOver) {
      return { ok: false, reason: "not_managed" };
    }
    if (inFlight.has(connection.id)) return { ok: false, reason: "busy" };
    inFlight.add(connection.id);
    let didRun = false;
    let synced = false;
    try {
      const views = await deps.managedWsl.list();
      const view = views.find((entry) => entry.key === connection.managedKey);
      if (!view || view.detail?.takeover !== true) {
        return { ok: false, reason: "not_allowed" };
      }
      didRun = true;
      await deps.managedWsl.takeOver(connection.managedKey!);
      await syncManagedWsl();
      synced = true;
      emitWakeSafe({ reason: "online", id: connection.id });
      return { ok: true };
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge takeOver failed target=${connection.id}: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, reason: "managed_takeover_failed" };
    } finally {
      if (didRun && !synced) await syncManagedWsl();
      inFlight.delete(connection.id);
    }
  };

  const maintenance = async (target: string, kind: MaintenanceKind): Promise<ManagedRunResult> => {
    if (disposed) return { ok: false, reason: "disposed" };
    const connection = resolveManagedWslConnection(target);
    if (!connection || !deps.managedWsl?.maintenance) {
      return { ok: false, reason: "not_managed" };
    }
    if (inFlight.has(connection.id)) return { ok: false, reason: "busy" };
    inFlight.add(connection.id);
    let didRun = false;
    let synced = false;
    try {
      const views = await deps.managedWsl.list();
      const view = views.find((entry) => entry.key === connection.managedKey);
      if (!view || view.state.management !== "this-desktop" || !view.state.identityProven || view.state.lifecycle !== "running" || view.detail?.maintenance?.kind !== kind) {
        return { ok: false, reason: "no_update" };
      }
      didRun = true;
      await deps.managedWsl.maintenance(connection.managedKey!, kind);
      await syncManagedWsl();
      synced = true;
      emitWakeSafe({ reason: "online", id: connection.id });
      return { ok: true };
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge update failed target=${connection.id}: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, reason: "managed_update_failed" };
    } finally {
      if (didRun && !synced) await syncManagedWsl();
      inFlight.delete(connection.id);
    }
  };

  const remove = async (target: string): Promise<ManagedRunResult> => {
    if (disposed) return { ok: false, reason: "disposed" };
    const connection = resolveManagedWslConnection(target);
    if (!connection || !deps.managedWsl?.remove) {
      return { ok: false, reason: "not_managed" };
    }
    if (inFlight.has(connection.id)) return { ok: false, reason: "busy" };
    inFlight.add(connection.id);
    try {
      const views = await deps.managedWsl.list();
      const view = views.find((entry) => entry.key === connection.managedKey);
      if (!view || !isWslRemovable(view)) {
        return { ok: false, reason: "not_removable" };
      }
      if (deps.confirmUnmanage && !(await deps.confirmUnmanage(connection.label))) {
        return { ok: false, reason: "canceled" };
      }
      const removed = await deps.managedWsl.remove(connection.managedKey!);
      if (!removed) {
        return { ok: false, reason: "not_removable" };
      }
      await syncManagedWsl();
      emitDetailsIfChanged(connection.id, null);
      return { ok: true };
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge remove failed target=${connection.id}: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, reason: "managed_remove_failed" };
    } finally {
      inFlight.delete(connection.id);
    }
  };

  const setupPorts = (["ssh", "wsl"] as const).flatMap((via) => {
    const port = via === "ssh" ? deps.managedSsh : deps.wslSetup;
    return port ? [{ via, port }] : [];
  });
  /** An SSH address is parsed before it goes anywhere. A distribution name must be one `wsl.exe` lists, which the manager checks. */
  const setupPlace = ({ via, address: input }: BridgeServerSetupPlace) => {
    const port = setupPorts.find((entry) => entry.via === via)?.port;
    const address = via === "ssh" ? parseSshDestination(input)?.address : input;
    return port && address ? { port, address } : null;
  };
  const setupJobs = (): readonly BridgeServerSetupJob[] => setupPorts.flatMap(({ via, port }) => port.jobs().map((job) => ({ via, job })))
    .sort((a, b) => b.job.startedAt - a.job.startedAt)
    .map(({ via, job: { address, step, stepStartedAt, data, result } }) => {
      const job = { via, address, step, stepStartedAt, ...(data ? { data } : {}) };
      if (result === null || !result.ok) return { ...job, result };
      const target = registry.findByManagedKey(result.key)?.id;
      // The list has not caught up with the new registration yet; the next change carries the finished job.
      return { ...job, result: target ? { ok: true as const, target, autostart: result.autostart, claudeMissing: result.claudeMissing } : null };
    });
  const setupList = async (): Promise<BridgeManagedServerListResult> => {
    if (disposed) return { candidates: [], jobs: [] };
    const candidates = await Promise.all(setupPorts.map(({ via, port }) => port.candidates().catch((error: unknown) => {
      deps.log?.(`managed-lifecycle-bridge ${via} candidates failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    })));
    return { candidates: candidates.flat(), jobs: setupJobs() };
  };
  const setupConnect = (input: BridgeServerSetupPlace): BridgeServerSetupJob | null => {
    const place = disposed ? null : setupPlace(input);
    if (!place) return null;
    place.port.connect(place.address);
    return setupJobs().find((job) => job.via === input.via && job.address === place.address) ?? null;
  };
  const sshTrust = async (input: string, fingerprint: string): Promise<ManagedRunResult> => {
    const address = parseSshDestination(input)?.address;
    if (disposed || !deps.managedSsh || !address) return { ok: false, reason: "not_managed" };
    try {
      await deps.managedSsh.trust(address, fingerprint);
      return { ok: true };
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge sshTrust failed: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, reason: "trust_failed" };
    }
  };
  const runOnServer = async (target: string, name: string, work: (key: string) => Promise<unknown>): Promise<ManagedRunResult> => {
    if (disposed) return { ok: false, reason: "disposed" };
    const connection = resolveManagedWslConnection(target);
    if (!connection || !deps.managedSsh?.has(connection.managedKey!)) return { ok: false, reason: "not_managed" };
    if (inFlight.has(connection.id)) return { ok: false, reason: "busy" };
    inFlight.add(connection.id);
    try {
      await work(connection.managedKey!);
      return { ok: true };
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge ${name} failed target=${connection.id}: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, reason: `managed_${name}_failed` };
    } finally {
      inFlight.delete(connection.id);
      await syncManagedWsl();
    }
  };
  const setAutostart = (target: string, on: boolean): Promise<ManagedRunResult> => runOnServer(target, "autostart", async (key) => {
    if (await deps.managedSsh!.setAutostart(key, on) !== on) throw new Error("autostart_unavailable");
  });
  const setHomeUse = (target: string, kind: HomeUseKind, on: boolean): ManagedRunResult => {
    const connection = disposed ? null : resolveManagedWslConnection(target);
    const known = connection ? lastDetailsByTarget.get(connection.id) : undefined;
    if (!connection || !deps.managedWsl?.setHomeUse || known?.homeUse?.[kind] === undefined) return { ok: false, reason: "not_managed" };
    try {
      deps.managedWsl.setHomeUse(connection.managedKey!, kind, on);
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge homeUse failed target=${connection.id}: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, reason: "managed_home_use_failed" };
    }
    // The next look at the machine may take a while, and this part of it is already known.
    emitDetailsIfChanged(connection.id, { ...known, homeUse: { ...known.homeUse, [kind]: on } });
    return { ok: true };
  };
  const uninstall = (target: string): Promise<ManagedRunResult> => runOnServer(target, "uninstall", (key) => deps.managedSsh!.uninstall(key));
  const reconnect = async (target: string): Promise<ManagedRunResult> => {
    const result = await runOnServer(target, "reconnect", (key) => deps.managedSsh!.reconnect(key));
    if (result.ok) emitWakeSafe({ reason: "online", id: target });
    return result;
  };

  const openLogsFolder = async (target?: string): Promise<{ readonly ok: true }> => {
    if (disposed) return { ok: true };
    try {
      await deps.openLogsFolder?.(target);
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge openLogsFolder failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true };
  };

  return {
    run,
    getDetails,
    cachedDetails: (target) => lastDetailsByTarget.get(target),
    requestPermission,
    setupList,
    setupConnect,
    setupDismiss: (input) => { const place = setupPlace(input); place?.port.dismiss(place.address); },
    setupChoose: (input, move) => { const place = disposed ? null : setupPlace(input); return place?.port.answer(place.address, move) ? { ok: true } : { ok: false, reason: "not_waiting" }; },
    setupJobs,
    sshTrust,
    setAutostart,
    setHomeUse,
    uninstall,
    reconnect,
    takeOver,
    maintenance,
    remove,
    openLogsFolder,
    notifyHomeRecovered,
    notifyManagedServerRecovered,
    notifyNetworkOnline(): void {
      deps.log?.("managed-lifecycle-bridge network online -> connections.wake(online)");
      emitWakeSafe({ reason: "online" });
    },
    syncManagedWsl,
    refreshHomeDetails,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      deps.powerMonitor?.removeListener("resume", onResume);
      inFlight.clear();
      lastDetailsByTarget.clear();
    },
  };
}
