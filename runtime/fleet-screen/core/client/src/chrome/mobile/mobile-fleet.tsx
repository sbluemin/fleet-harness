import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";

import { useAvatarClaims } from "../../../../../features/commodore/client/avatars/avatars.js";
import { commodoreListLoaded, readCommodoreList, serverOfCommodore, subscribeCommodoreList } from "../../../../../features/commodore/client/commodore-list.js";
import { indexClusters, type ClusterIndex } from "../../../../../features/objectives/client/objective-clusters.js";
import { StoppedConnectionCard } from "../../app/connection-status-card.js";
import { useFeatureRegistry } from "../../integration/feature-registry-context.js";
import { rosterRows } from "../../integration/fleet-machines.js";
import { createFleetRows, findFleetObjective, type FleetRow } from "../../integration/fleet-read.js";
import { getServerConsoleState, machineOfObjective, subscribeServerConsoleState } from "../../integration/store.js";
import type { ConsoleState } from "../../integration/types.js";
import { getFleetLead, getFleetMachines, onEveryMachine, subscribeFleet, useFleetLead, useFleetMachines } from "../../runtime/fleet.js";
import { useMachineLabel } from "../../runtime/machine-label.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import { useManagedServer } from "../../runtime/managed-server.js";
import { useOptionalSlotValue } from "../../runtime/screen-context.js";
import { getServerAttentionSnapshot, subscribeServerAttention } from "../../runtime/server-attention.js";
import { useServerBootState } from "../../runtime/server-boot.js";
import { isServerConnectionStoppedForStage } from "../../runtime/server-navigation.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";

/** 휴대폰의 목록 화면이 함대의 모든 머신을 읽는 부품. 줄마다 자기 머신을 들고 다닌다. */

export interface OnMachine<T> {
  readonly server: ServerStore;
  readonly value: T;
}

/** 머신마다 값 하나씩 읽는다. `subscribe`와 `read`는 모듈에 두고, `read`는 그대로인 값이면 같은 참조를 돌려준다. */
export function useEachMachine<T>(subscribe: (listener: () => void, server: ServerStore) => () => void, read: (server: ServerStore) => T): readonly OnMachine<T>[] {
  const machines = useFleetMachines();
  const cache = useRef<readonly OnMachine<T>[]>([]);
  const on = useCallback((listener: () => void) => {
    const offs = machines.map((server) => subscribe(listener, server));
    return () => { for (const off of offs) off(); };
  }, [machines, subscribe]);
  const get = (): readonly OnMachine<T>[] => {
    const next = machines.map((server) => ({ server, value: read(server) }));
    const last = cache.current;
    const same = last.length === next.length && next.every((entry, index) => entry.server === last[index]!.server && Object.is(entry.value, last[index]!.value));
    return same ? last : (cache.current = next);
  };
  return useSyncExternalStore(on, get, get);
}

export type FleetCommodore = FleetRow<ConsoleCommodoreSummary>;

const NO_COMMODORES: readonly ConsoleCommodoreSummary[] = [];
const knownByRoster = new WeakMap<object, readonly ConsoleCommodoreSummary[]>();

/** 목록을 읽지 못한 머신은 마지막 명부의 이름으로 세운다. */
function knownCommodores(server: ServerStore): readonly ConsoleCommodoreSummary[] {
  const listed = readCommodoreList(server);
  const { roster } = getServerAttentionSnapshot(server);
  if (listed.length > 0 || !roster || commodoreListLoaded(server) && server.connection.status.get() === "open") return listed;
  let rows = knownByRoster.get(roster);
  if (!rows) knownByRoster.set(roster, rows = roster.commodores.length > 0 ? rosterRows(server) : NO_COMMODORES);
  return rows;
}

const known = createFleetRows<ConsoleCommodoreSummary>((listener) => {
  const offs = [subscribeCommodoreList(listener), onEveryMachine((server) => subscribeServerAttention(server, listener))];
  return () => { for (const off of offs) off(); };
}, knownCommodores);

/** 함대의 모든 사령관. 대표의 사령관이 맨 앞이다. */
export const useFleetCommodores: () => readonly FleetCommodore[] = known.use;

/** 모든 머신의 목록을 한 번은 읽었는가. */
export function useFleetCommodoresLoaded(): boolean {
  const each = useEachMachine(subscribeCommodoreList, commodoreListLoaded);
  return each.length > 0 && each.every(({ value }) => value);
}

const subscribeState = (listener: () => void, server: ServerStore): (() => void) => subscribeServerConsoleState(server, listener);

/** 정해진 머신의 상태. `null`이면 빈 상태다. */
export function useConsoleStateOf(server: ServerStore | null): ConsoleState {
  const on = useCallback((listener: () => void) => subscribeServerConsoleState(server, listener), [server]);
  const read = () => getServerConsoleState(server);
  return useSyncExternalStore(on, read, read);
}

export function useFleetConsoleStates(): readonly OnMachine<ConsoleState>[] {
  return useEachMachine(subscribeState, getServerConsoleState);
}

/** 머신마다의 목표 묶음. */
export function useFleetClusterIndexes(): ReadonlyMap<ServerStore, ClusterIndex> {
  const { objectiveRecordClusters: source } = useFeatureRegistry();
  const read = useCallback((server: ServerStore) => indexClusters(source.get(server)), [source]);
  const each = useEachMachine(source.subscribe, read);
  return useMemo(() => new Map(each.map(({ server, value }) => [server, value])), [each]);
}

function AvatarClaims() {
  useAvatarClaims();
  return null;
}

/** 아직 모습이 없는 사령관과 지휘관의 얼굴을 머신마다 한 번에 정한다. 셸이 한 번 세운다. */
export function FleetAvatarClaims() {
  return useFleetMachines().map((server) => <MachineScope key={server.id} machine={server}><AvatarClaims /></MachineScope>);
}

/** 이어져 있지 않은 머신이면 그 까닭의 문구 키. */
export function useMachineOff(server: ServerStore) {
  const status = useOptionalSlotValue(server.connection.status, "open");
  const managed = useManagedServer(server);
  if (managed.displayState === "stopped") return "fleet.machineOff" as const;
  return managed.label || status !== "open" ? managed.statusLabel : null;
}

// ── 대화가 사는 머신 ─────────────────────────────────────────────────────

/** 시작하지 않은 목표에는 기록이 없어 보드에서도 찾는다. */
export function machineOfGoal(objectiveId: string): ServerStore | null {
  return machineOfObjective(objectiveId) ?? findFleetObjective(objectiveId)?.server ?? null;
}

export interface ConversationOwner {
  readonly kind: "objective" | "commodore";
  readonly id: string;
}

const LAST_PLACE_KEY = "fleet.mobile.conversation-place";

/**
 * 주소에 적힌 대화가 사는 머신을 찾는다. 새로고침 직후에는 그 머신이 아직 함대 목록에 없을 수 있어(대표가 나중에 알려 준다),
 * 마지막으로 연 대화의 머신을 이 탭에 적어 두고 그 머신의 기록이 올 때까지 기다린다.
 */
function rememberPlace(owner: ConversationOwner, server: ServerStore): void {
  getFleetLead()?.sessionStorage.set(LAST_PLACE_KEY, `${owner.kind}:${owner.id}@${server.id}`);
}

function rememberedMachineId(owner: ConversationOwner): string | null {
  const prefix = `${owner.kind}:${owner.id}@`;
  const saved = getFleetLead()?.sessionStorage.get(LAST_PLACE_KEY);
  return saved?.startsWith(prefix) ? saved.slice(prefix.length) : null;
}

function findMachine({ kind, id }: ConversationOwner): ServerStore | null {
  return kind === "objective" ? machineOfObjective(id) : serverOfCommodore(id);
}

/** 이 머신이 아직 말하지 않아 그 대화가 있는지 알 수 없는가. */
function stillUnread(server: ServerStore, kind: ConversationOwner["kind"]): boolean {
  const status = server.connection.status.get();
  if (status === "unauthorized" || status === "incompatible") return false;
  return kind === "objective" ? !getServerConsoleState(server).objectiveRecordsHydrated : !commodoreListLoaded(server);
}

function isWaiting(owner: ConversationOwner): boolean {
  if (findMachine(owner) !== null) return false;
  const machines = getFleetMachines();
  const remembered = rememberedMachineId(owner);
  if (remembered !== null) {
    const machine = machines.find((server) => server.id === remembered);
    return machine === undefined || stillUnread(machine, owner.kind);
  }
  return machines.some((server) => stillUnread(server, owner.kind));
}

function subscribePlaces(listener: () => void): () => void {
  const offs = [
    subscribeFleet(listener),
    subscribeCommodoreList(listener),
    onEveryMachine((server) => {
      const own = [subscribeServerConsoleState(server, listener), server.subscribeStatus(listener)];
      return () => { for (const off of own) off(); };
    }),
  ];
  return () => { for (const off of offs) off(); };
}

export function useConversationPlace(owner: ConversationOwner | null): { readonly machine: ServerStore | null; readonly waiting: boolean } {
  const readMachine = () => owner && findMachine(owner);
  const readWaiting = () => owner !== null && isWaiting(owner);
  const machine = useSyncExternalStore(subscribePlaces, readMachine, readMachine);
  const waiting = useSyncExternalStore(subscribePlaces, readWaiting, readWaiting);
  const kind = owner?.kind;
  const id = owner?.id;
  useEffect(() => { if (kind && id && machine) rememberPlace({ kind, id }, machine); }, [kind, id, machine]);
  return { machine, waiting };
}

/** 대표가 아닌 머신이 끊기면 그 대화 자리에만 다시 잇는 카드를 세운다. 대표가 끊기면 화면 전체를 덮는 것은 앱이 한다. */
export function ConversationConnection({ machine, active, leading, onBack, children }: {
  readonly machine: ServerStore | null;
  readonly active: boolean;
  readonly leading: "back" | "menu";
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const lead = useFleetLead();
  const status = useOptionalSlotValue(machine?.connection.status ?? null, "open");
  const boot = useServerBootState(machine);
  const { lifecycle } = useManagedServer(machine);
  const stopped = machine !== null && machine !== lead && isServerConnectionStoppedForStage(status, boot, lifecycle);
  if (!stopped) return children;
  return <StoppedConversation machine={machine} active={active} leading={leading} onBack={onBack} />;
}

function StoppedConversation({ machine, active, leading, onBack }: {
  readonly machine: ServerStore;
  readonly active: boolean;
  readonly leading: "back" | "menu";
  readonly onBack: () => void;
}) {
  const label = useMachineLabel(machine);
  useClaimMobileBar(active ? { variant: "centered", title: label, leading, round: true, ...(leading === "back" ? { onBack } : {}) } : null);
  return (
    <section className="mobile-conversation-stop" aria-label={label} data-screen-state={machine.connection.status.get()}>
      <StoppedConnectionCard store={machine} scoped />
    </section>
  );
}
