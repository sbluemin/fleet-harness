import {
  consoleLifecycleActions,
  type ConsoleLifecycleAction,
  type ConsoleManagedLifecycle,
  type ConsoleManagementRelation,
} from "@fleet-console/protocol/lifecycle/management";

import { HOME_CONNECTION_ID, type ConnectionRegistry } from "./connection-registry.js";

/**
 * Desktop 메인 프로세스 관리 수명 명령 판정 및 `connections.wake` 발화기 (`src/managed-lifecycle-bridge.ts`).
 *
 * - `shell.managedRun({ target, action })`:
 *   - 오직 메인의 관리 증명(`managedKey !== null`, 집 또는 등록된 로컬 WSL)이 있는 연결만 허용한다.
 *   - 원격 서버(`requiresJoin === true` 또는 `managedKey === null`)·미등록 id는 관리자를 부르지 않고 즉시 거절한다.
 *   - 문서가 준 문자열을 주소나 명령으로 해석하지 않으며, 호출 시점에 감독자·WSL 관리자의 최신 증명으로
 *     `consoleLifecycleActions(...)` 허용 여부를 재판정한다.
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

export interface ManagedHomePort {
  readonly state: () => Promise<ManagedProofState>;
  /** 허용된 수명 동작(`start` | `restart`)을 실행하고 새 집 Console origin을 돌려준다. */
  readonly run: (action: "start" | "restart") => Promise<string>;
}

export interface ManagedWslTargetSnapshot {
  readonly key: string;
  readonly label: string;
  readonly origin: string | null;
  readonly state: ManagedProofState;
}

export interface ManagedWslPort {
  readonly list: () => Promise<readonly ManagedWslTargetSnapshot[]>;
  readonly run: (key: string, action: ConsoleLifecycleAction) => Promise<string | null>;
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
  readonly powerMonitor?: PowerMonitorLike;
  readonly emitWake: (event: ManagedWakeEvent) => void;
  readonly emitManagedTargetsChanged?: (targets: readonly string[]) => void;
  readonly log?: (message: string) => void;
}

export interface ManagedRunResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface ManagedLifecycleBridge {
  /** `shell.managedRun` 처리기. 관리 증명이 없는 원격·미등록 대상은 즉시 거절한다. */
  run(target: string, action: ConsoleLifecycleAction): Promise<ManagedRunResult>;
  /** 집 서버가 업데이트·수명 명령·자체 복구로 다시 떴을 때 명부 origin을 갱신하고 `wake("online", "home")`을 민다. */
  notifyHomeRecovered(origin: string, cause: ManagedRecoveryCause): void;
  /** 관리 WSL 서버가 업데이트·자체 복구 등으로 다시 떴을 때 `wake("online", id)`를 민다. */
  notifyManagedServerRecovered(targetId: string, origin: string | null, cause: ManagedRecoveryCause): void;
  /** OS 네트워크 복귀 시 모든 연결에 `wake("online")`을 민다. */
  notifyNetworkOnline(): void;
  /** 등록된 WSL 관리 서버 상태를 읽어 명부와 `managedTargetsChanged`를 맞추고, 스스로 복구된 서버에 `wake`를 민다. */
  syncManagedWsl(): Promise<void>;
  dispose(): void;
}

export function createManagedLifecycleBridge(deps: ManagedLifecycleBridgeDeps): ManagedLifecycleBridge {
  const { registry } = deps;
  const inFlight = new Set<string>();
  const lastWslRunningOrigin = new Map<string, string | null>();
  let lastManagedTargetsJson = JSON.stringify(registry.managedTargetIds());
  let disposed = false;

  const emitTargetsIfChanged = (): void => {
    const targets = registry.managedTargetIds();
    const serialized = JSON.stringify(targets);
    if (serialized === lastManagedTargetsJson) return;
    lastManagedTargetsJson = serialized;
    deps.emitManagedTargetsChanged?.(targets);
  };

  const emitWakeSafe = (event: ManagedWakeEvent): void => {
    if (disposed) return;
    deps.emitWake(event);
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

  const syncManagedWsl = async (): Promise<void> => {
    if (disposed || !deps.managedWsl) return;
    let views: readonly ManagedWslTargetSnapshot[];
    try {
      views = await deps.managedWsl.list();
    } catch (error: unknown) {
      deps.log?.(`managed-lifecycle-bridge wsl list failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (disposed) return;

    registry.syncManagedTargets(
      views.map((view) => ({
        managedKey: view.key,
        label: view.label,
        origin: view.state.management === "this-desktop" && view.state.identityProven && view.state.lifecycle === "running"
          ? view.origin
          : null,
      })),
    );
    emitTargetsIfChanged();

    const activeKeys = new Set<string>();
    for (const view of views) {
      activeKeys.add(view.key);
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
        const registered = registry.findByManagedKey(view.key);
        if (registered && !inFlight.has(registered.id)) {
          deps.log?.(`managed-lifecycle-bridge wsl self-recovered id=${registered.id}`);
          emitWakeSafe({ reason: "online", id: registered.id });
        }
      }
    }
    for (const key of [...lastWslRunningOrigin.keys()]) {
      if (!activeKeys.has(key)) lastWslRunningOrigin.delete(key);
    }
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
        const origin = await deps.managedHome.run(action);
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
      const origin = await deps.managedWsl.run(connection.managedKey, action);
      lastWslRunningOrigin.set(connection.managedKey, origin);
      await syncManagedWsl();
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
      inFlight.delete(connection.id);
    }
  };

  return {
    run,
    notifyHomeRecovered,
    notifyManagedServerRecovered,
    notifyNetworkOnline(): void {
      deps.log?.("managed-lifecycle-bridge network online -> connections.wake(online)");
      emitWakeSafe({ reason: "online" });
    },
    syncManagedWsl,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      deps.powerMonitor?.removeListener("resume", onResume);
      inFlight.clear();
    },
  };
}
