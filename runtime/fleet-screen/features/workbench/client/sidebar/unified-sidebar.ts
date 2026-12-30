import { useSyncExternalStore } from "react";
import {
  UNIFIED_SIDEBAR_HOME,
  projectUnifiedSidebar,
  readConsoleRosterTaskforces,
  reconcileUnifiedSidebar,
  seedUnifiedFromSnapshots,
  withoutUnifiedConsole,
  type ConsoleRosterCommodore,
  type UnifiedMachineSnapshot,
  type UnifiedSidebarLayout,
  type UnifiedSidebarMachine,
  type UnifiedSidebarRow,
} from "@fleet-console/protocol/desktop/console-section";
import { applySidebarCommand, findSidebarRow, fleetSidebarPlacement, type FleetSidebarPlacement } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { SIDEBAR_CHANNEL, type SidebarCommand } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { createListenerSet } from "../../../../core/client/src/integration/listener-set.js";
import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../../../../core/client/src/integration/objective-records-sse.js";
import { findServer, followFleetLead, getFleetLead, getFleetMachines, subscribeFleet, useFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import { getScreenSlots } from "../../../../core/client/src/runtime/screen-runtime.js";
import { getServerAttentionSnapshot, startServerAttention, subscribeServerAttention } from "../../../../core/client/src/runtime/server-attention.js";
import { isServerBootAuthorized, subscribeServerBoot } from "../../../../core/client/src/runtime/server-boot.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { createSidebarSource, type SidebarReading } from "./sidebar-source.js";
import { subscribeSidebar } from "./sidebar-state.js";

/**
 * 함대의 왼쪽 목록. 데스크톱, 브라우저, 휴대폰이 모두 이 컨트롤러 하나를 읽고, 섹션과 순서와 접힘은 대표의 콘솔에 한 벌만 있다.
 *
 * - 바꾸는 것은 명령 하나씩 차례로 보낸다. 화면에는 먼저 적용해 보이고, 거절되면 서버의 배치로 돌아온다.
 * - 이 컴퓨터의 홈에서만 다른 머신의 행을 명부에 맞춰 채우고 걷는다. 홈은 그 명부를 모른다.
 * - 다른 화면이 바꾸면 대표가 `SIDEBAR_CHANNEL`로 알리고, 그때 다시 읽는다.
 */

const RETAIN_KEY = "workbench:fleet-sidebar";
/** 답을 받을 때마다 다시 정리할 것이 생기면 여기서 멈추고 다음 변화를 기다린다. */
const MAX_TIDIES_IN_A_ROW = 3;

export type SidebarRunResult = { readonly createdSectionId?: string } | null;

export interface FleetSidebar {
  readonly placement: FleetSidebarPlacement;
  /** 마지막 변경이 거절되었다. 다음 변경을 시작하면 풀린다. */
  readonly error: boolean;
  /** 거절되면 null이다. */
  readonly run: (command: SidebarCommand) => Promise<SidebarRunResult>;
}

export interface UnifiedSidebarController extends FleetSidebar {
  readonly machines: readonly UnifiedSidebarMachine[];
  readonly rows: readonly UnifiedSidebarRow[];
}

interface Job {
  readonly command: SidebarCommand;
  /** 만든 섹션이 서버의 id를 받을 때까지 쓰는 이름. */
  readonly draftId: string;
  readonly done: (result: SidebarRunResult) => void;
}

interface ScreenSidebar {
  readonly subscribe: (listener: () => void) => () => void;
  /** 줄까지 그리는 화면. 머신마다의 명부를 읽기 시작한다. */
  readonly subscribeRows: (listener: () => void) => () => void;
  readonly getPlacement: () => FleetSidebarPlacement;
  readonly getSnapshot: () => UnifiedSidebarController;
  readonly run: FleetSidebar["run"];
  readonly dispose: () => void;
}

/** 배치와 화면이 머신을 가리키는 이름. 대표는 `"home"`, 그 외는 런타임이 넘긴 `machineId`(없으면 `store.id`). */
export function resolveStoreMachineId(store: ServerStore, homeStoreId: string): string {
  if (store.id === homeStoreId) return UNIFIED_SIDEBAR_HOME;
  return store.connection.machineId ?? store.id;
}

type Lifecycle = "running" | "stopped" | "starting" | "stopping" | "failed";

function mapMachineStatus(store: ServerStore, lifecycle: Lifecycle | null): UnifiedSidebarMachine["status"] {
  if (lifecycle && lifecycle !== "running") {
    if (lifecycle === "stopping") return "stopping";
    if (lifecycle === "starting") return null;
    return "unreachable";
  }
  switch (store.connection.status.get()) {
    case "open": return "ready";
    case "unauthorized": return "untrusted";
    case "closed":
    case "incompatible":
    case "reconnecting":
      return "unreachable";
    case "connecting":
      return null;
  }
}

function readLifecycle(store: ServerStore): Lifecycle | null {
  const managed = getScreenSlots()?.shell.managed;
  return managed?.targets.get().includes(store.id) ? managed.states.get()?.get(store.id)?.lifecycle ?? null : null;
}

function snapshotOf(store: ServerStore, lead: ServerStore): UnifiedMachineSnapshot {
  const lifecycle = readLifecycle(store);
  const label = store.connection.label.get() || store.id;
  const connStatus = store.connection.status.get();
  const attention = getServerAttentionSnapshot(store);

  // 꺼진 머신은 마지막 명부로 행을 흐리게 남긴다. 한 번도 읽지 못했으면 하단 머신 알림 줄이 상태와 복구 동작을 준다.
  let roster: UnifiedMachineSnapshot["roster"] = null;
  const running = connStatus === "open" && (!lifecycle || lifecycle === "running");
  const commodores: readonly ConsoleRosterCommodore[] = attention.roster ? [
    ...attention.roster.commodores,
    // 태스크포스도 한 줄이다. 그 머신의 상태로 그리는 줄과 같은 `taskforce:` id 를 쓴다.
    ...readConsoleRosterTaskforces(attention.roster).map((row) => ({
      id: `taskforce:${row.id}`, name: row.name, look: null, run: row.judging.length > 0 && !row.chainPaused ? "working" as const : "quiet" as const, ...(row.section ? { section: row.section } : {}),
    })),
  ] : [];
  if (attention.roster !== null && connStatus !== "unauthorized" && connStatus !== "incompatible") {
    roster = {
      status: running && attention.rosterStatus === "ok" ? "ok" : "unavailable",
      more: attention.roster.more,
      sections: attention.roster.sections ?? [],
      commodores: running ? commodores : commodores.map(({ run: _run, commanders: _commanders, moreCommanders: _more, ...rest }) => rest),
      ...(attention.roster.unsectionedCollapsed ? { unsectionedCollapsed: true as const } : {}),
    };
  } else if (connStatus === "reconnecting") {
    roster = { status: "unavailable", more: 0, sections: [], commodores: [] };
  } else if (running && (attention.rosterStatus === "unsupported" || attention.rosterStatus === "unavailable")) {
    roster = { status: attention.rosterStatus, more: 0, sections: [], commodores: [] };
  }

  return {
    consoleId: resolveStoreMachineId(store, lead.id),
    label,
    address: store.connection.detail.get() ?? label,
    home: store === lead,
    kind: store.connection.accessPath === "loopback" || store.connection.accessPath === "wsl" ? "local" : "remote",
    status: mapMachineStatus(store, lifecycle),
    entryId: store.id,
    // Homes older than SSH Consoles refuse a layout that names a path they do not know.
    path: store.connection.accessPath === "ssh" ? "remote" : store.connection.accessPath,
    roster,
  };
}

/** 배치와 명부를 맞춰 그릴 줄. 배치에 아직 없는 줄은 뒤에 선다. */
function project(layout: UnifiedSidebarLayout, snapshots: readonly UnifiedMachineSnapshot[]): Pick<UnifiedSidebarController, "machines" | "rows"> {
  // 짝지은 기기의 배치는 행이 어느 머신의 것인지 모르므로, 명부에서 찾는다. id는 함대에서 하나뿐이다.
  const homes = new Map<string, string>();
  for (const { consoleId, roster } of snapshots) for (const { id } of roster?.commodores ?? []) if (!homes.has(id)) homes.set(id, consoleId);
  const order = [...new Set([...layout.order.map((row) => row.commodoreId), ...homes.keys()])]
    .flatMap((commodoreId) => { const consoleId = homes.get(commodoreId); return consoleId ? [{ consoleId, commodoreId }] : []; });
  const { machines, rows } = projectUnifiedSidebar({ ...layout, order }, snapshots);
  return {
    rows,
    machines: machines.map((machine) => {
      const store = machine.home ? null : findServer(machine.entryId ?? "");
      if (!store) return machine;
      const lifecycle = readLifecycle(store);
      if (lifecycle && lifecycle !== "running") return { ...machine, creatable: false, createBlock: "unreachable" as const };
      return store.connection.access.get() === "monitoring" ? { ...machine, creatable: false, createBlock: "access" as const } : machine;
    }),
  };
}

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** 명령이 가리키는 행이 배치에 아직 없으면 뒤에 세운다. 서버는 알고 있을 수 있다. */
function withRows(layout: UnifiedSidebarLayout, command: SidebarCommand): UnifiedSidebarLayout {
  const ids = command.op === "move" ? [command.rowId, command.targetId] : command.op === "create" ? [command.rowId] : [];
  const missing = ids.flatMap((id) => id && !findSidebarRow(layout, id) ? [{ consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: id }] : []);
  return missing.length > 0 ? { ...layout, order: [...layout.order, ...missing] } : layout;
}

function createScreenSidebar(lead: ServerStore): ScreenSidebar {
  const source = createSidebarSource(lead);
  const listeners = createListenerSet();
  const cleanups: Array<() => void> = [];
  const watched = new Map<ServerStore, { readonly consoleId: string; readonly stop: () => void }>();
  /** 함대에서 빠진 머신. 그 행을 걷은 배치가 저장될 때까지 기억한다. */
  const forgotten = new Set<string>();
  const jobs: Job[] = [];
  let disposed = false;
  let attending = false;
  let working = false;
  /** 대표에게서 다시 읽어야 한다. */
  let stale = true;
  /** 대표가 마지막으로 말한 배치에 이 화면의 정리를 얹은 것. 함대의 배치를 읽지 못했으면 null이고 대표의 자기 배치로 그린다. */
  let held: UnifiedSidebarLayout | null = null;
  let revision: string | undefined;
  let untidy = false;
  let error = false;
  let placement = fleetSidebarPlacement(source.own());

  const base = (): UnifiedSidebarLayout => held ?? source.own();
  const ready = (): boolean => !disposed && lead.connection.status.get() === "open" && isServerBootAuthorized(lead);
  const apply = (layout: UnifiedSidebarLayout, job: Job): UnifiedSidebarLayout => {
    const placed = withRows(layout, job.command);
    return applySidebarCommand(placed, job.command, () => job.draftId) ?? layout;
  };

  let snapshot: UnifiedSidebarController;
  const refresh = (): void => {
    if (disposed) return;
    const snapshots = attending ? getFleetMachines(lead).map((store) => snapshotOf(store, lead)) : [];
    if (source.computer && source.voice() !== "own" && !stale) {
      const before = held;
      let next = held ?? seedUnifiedFromSnapshots(snapshots, () => crypto.randomUUID());
      if (next) {
        for (const consoleId of forgotten) next = withoutUnifiedConsole(next, consoleId);
        // 홈의 행은 홈이 스스로 채우고 걷는다. 그러지 않는 옛 홈에서만 함께 맞춘다.
        next = reconcileUnifiedSidebar(next, source.voice() === "layouts" ? snapshots : snapshots.filter((item) => !item.home), () => crypto.randomUUID());
        if (!before || !same(before, next)) { held = next; untidy = true; }
      }
    }
    const shown = jobs.reduce(apply, base());
    const nextPlacement = fleetSidebarPlacement(shown);
    if (!same(placement, nextPlacement)) placement = nextPlacement;
    snapshot = { placement, error, run, ...project(shown, snapshots) };
    listeners.emit();
  };

  const adopt = (reading: SidebarReading | null): void => {
    held = reading?.layout ?? null;
    revision = reading?.revision;
    untidy = false;
    refresh();
  };

  /** 읽기, 정리, 명령을 한 번에 하나씩 보낸다. 마지막에 온 답이 언제나 가장 새 배치다. */
  const work = async (): Promise<void> => {
    if (working) return;
    working = true;
    let tidies = 0;
    try {
      while (ready()) {
        const job = jobs[0];
        if (stale) {
          stale = false;
          try { adopt(await source.read()); } catch { stale = true; break; }
        } else if (untidy && held && tidies < MAX_TIDIES_IN_A_ROW) {
          tidies += 1;
          try { adopt(await source.tidy(held, revision)); } catch { untidy = true; break; }
        } else if (job) {
          try {
            const reading = await source.send(job.command, apply(base(), job));
            jobs.shift();
            const createdSectionId = reading?.createdSectionId ?? (job.command.op === "create" && source.voice() === "layouts" ? job.draftId : undefined);
            if (createdSectionId) jobs.forEach((later, index) => { jobs[index] = { ...later, command: renamed(later.command, job.draftId, createdSectionId) }; });
            adopt(reading);
            job.done(createdSectionId ? { createdSectionId } : {});
          } catch {
            jobs.shift();
            error = true;
            stale = source.voice() !== "own";
            refresh();
            job.done(null);
          }
        } else break;
      }
    } finally { working = false; }
  };
  const again = (): void => { refresh(); void work(); };
  const reread = (): void => { stale = true; void work(); };

  const run = (command: SidebarCommand): Promise<SidebarRunResult> => {
    if (disposed) return Promise.resolve(null);
    error = false;
    admit(command);
    const draft: Omit<Job, "done"> = { command, draftId: crypto.randomUUID() };
    return new Promise((done) => {
      jobs.push({ ...draft, done });
      again();
    });
  };
  /** 명부보다 먼저 그려진 다른 머신의 행을 옮기면, 그 행을 먼저 배치에 넣는다. */
  const admit = (command: SidebarCommand): void => {
    if (!source.computer || !held || (command.op !== "move" && command.op !== "create")) return;
    for (const id of [command.rowId, command.op === "move" ? command.targetId : undefined]) {
      if (!id || findSidebarRow(held, id)) continue;
      const row = snapshot.rows.find((item) => item.commodoreId === id && !item.home);
      if (row) { held = { ...held, order: [...held.order, { consoleId: row.consoleId, commodoreId: id }] }; untidy = true; }
    }
  };

  const watch = (store: ServerStore): (() => void) => {
    const offs = [store.connection.label, store.connection.detail, store.connection.status, store.connection.contract, store.connection.access].map((value) => value.subscribe(again));
    if (!attending) return () => { for (const off of offs) off(); };
    let seen = getServerAttentionSnapshot(store);
    offs.push(startServerAttention(store), subscribeServerAttention(store, () => {
      const { roster, rosterStatus } = getServerAttentionSnapshot(store);
      // 승인·안 읽음·도구 계열만 바뀐 알림은 배치와 무관하다.
      if (roster === seen.roster && rosterStatus === seen.rosterStatus) return;
      seen = getServerAttentionSnapshot(store);
      again();
    }));
    return () => { for (const off of offs) off(); };
  };
  const follow = (): void => {
    // 화면이 내려가는 중이면 빠진 머신이 아니라 함대가 통째로 없어진 것이다.
    if (disposed || findServer(lead.id) !== lead) return;
    const machines = getFleetMachines(lead);
    for (const [store, { consoleId, stop }] of watched) {
      if (machines.includes(store)) continue;
      stop();
      watched.delete(store);
      forgotten.add(consoleId);
    }
    for (const store of machines) {
      const consoleId = resolveStoreMachineId(store, lead.id);
      forgotten.delete(consoleId);
      if (!watched.has(store)) watched.set(store, { consoleId, stop: watch(store) });
    }
    again();
  };
  const attend = (): void => {
    if (attending || disposed) return;
    attending = true;
    for (const { stop } of watched.values()) stop();
    watched.clear();
    follow();
  };

  snapshot = { placement, error, run, machines: [], rows: [] };
  cleanups.push(
    subscribeFleet(follow),
    subscribeServerBoot(lead, () => { void work(); }),
    subscribeServerConsoleChannel(lead, SIDEBAR_CHANNEL, () => { if (source.voice() !== "own") reread(); }),
    // 끊긴 동안 다른 화면이 바꿨거나, 대표가 새 버전으로 바뀌었을 수 있다.
    subscribeServerConsoleReconnect(lead, reread),
    subscribeSidebar(() => { if (held === null) again(); }, lead),
  );
  const managed = getScreenSlots()?.shell.managed;
  if (managed) cleanups.push(managed.targets.subscribe(refresh), managed.states.subscribe(refresh));
  // 정리하는 화면은 줄을 그리지 않아도 명부를 읽는다.
  if (source.computer) attend(); else follow();

  return {
    subscribe: listeners.subscribe,
    subscribeRows(listener) { attend(); return listeners.subscribe(listener); },
    getPlacement: () => placement,
    getSnapshot: () => snapshot,
    run,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const cleanup of cleanups) cleanup();
      for (const { stop } of watched.values()) stop();
      watched.clear();
      for (const job of jobs.splice(0)) job.done(null);
      listeners.clear();
    },
  };
}

/** 앞 명령이 만든 섹션을 가리키던 명령에 서버가 준 id를 넣는다. */
function renamed(command: SidebarCommand, from: string, to: string): SidebarCommand {
  return {
    ...command,
    ...("sectionId" in command && command.sectionId === from ? { sectionId: to } : {}),
    ...("afterId" in command && command.afterId === from ? { afterId: to } : {}),
  } as SidebarCommand;
}

const sidebarOf = (lead: ServerStore): ScreenSidebar => lead.retain<ScreenSidebar>(RETAIN_KEY, () => createScreenSidebar(lead), (sidebar) => sidebar.dispose());

const NOWHERE: UnifiedSidebarController = {
  placement: { v: 1, sections: [], membership: {}, order: [], unsectionedCollapsed: false }, error: false, run: () => Promise.resolve(null), machines: [], rows: [],
};
const UNSUBSCRIBED = () => () => undefined;

/** 배치와 그릴 줄 전부. 넓은 화면의 사이드바가 쓴다. */
export function useUnifiedSidebar(): UnifiedSidebarController {
  const lead = useFleetLead();
  const sidebar = lead && sidebarOf(lead);
  const read = sidebar ? sidebar.getSnapshot : () => NOWHERE;
  return useSyncExternalStore(sidebar ? sidebar.subscribeRows : UNSUBSCRIBED, read, read);
}

/** 배치와 명령. 줄은 부르는 화면이 자기 목록으로 그린다. */
export function useFleetSidebar(): FleetSidebar {
  const lead = useFleetLead();
  const sidebar = lead && sidebarOf(lead);
  const on = sidebar ? sidebar.subscribe : UNSUBSCRIBED;
  const readPlacement = sidebar ? sidebar.getPlacement : () => NOWHERE.placement;
  const readError = () => sidebar?.getSnapshot().error ?? false;
  return {
    placement: useSyncExternalStore(on, readPlacement, readPlacement),
    error: useSyncExternalStore(on, readError, readError),
    run: sidebar?.run ?? NOWHERE.run,
  };
}

/** 섹션과 차례만 읽는다. 줄의 상태가 바뀔 때마다 다시 그리지 않는다. */
export const useSidebarPlacement = (): FleetSidebarPlacement => useFleetSidebar().placement;

export function readSidebarPlacement(): FleetSidebarPlacement {
  const lead = getFleetLead();
  return lead ? sidebarOf(lead).getPlacement() : NOWHERE.placement;
}

export function subscribeSidebarPlacement(listener: () => void): () => void {
  let seen = readSidebarPlacement();
  const note = (): void => {
    const next = readSidebarPlacement();
    if (next === seen) return;
    seen = next;
    listener();
  };
  return followFleetLead((lead) => { note(); return sidebarOf(lead).subscribe(note); });
}
