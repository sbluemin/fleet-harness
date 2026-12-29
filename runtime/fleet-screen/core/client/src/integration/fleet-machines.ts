import { commodoreAvatarKey, objectiveRecordAvatarKey, type AvatarBook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { readConsoleRosterBoard, type ConsoleRosterLook } from "@fleet-console/protocol/desktop/console-section";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { EMPTY_RUN_TOTALS, type CommodoreRunStatus } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { noteRosterCommodores, readCommodoreList, serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { findAnyObjective } from "../../../../features/objectives/client/objectives-state.js";
import { avatarBookOf, loadAvatarBookOf, subscribeAvatarBooks } from "../../../../features/commodore/client/avatars/avatar-events.js";
import { getFleetMachines, subscribeFleetLead } from "../runtime/fleet-lead.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { getServerAttentionSnapshot, startServerAttention, subscribeServerAttention } from "../runtime/server-attention.js";
import { getActiveServer, selectActiveServer, subscribeActiveServer, subscribeServers } from "../runtime/server-bucket.js";
import type { ServerStore } from "../runtime/server-store.js";
import { watchServer } from "./objective-records-sse.js";
import { getServerConsoleState, setObjectiveUseRequestIds } from "./store.js";

/**
 * 함대의 머신을 한 화면에 모으는 공용 부품. 더 월드와 플로우가 함께 쓴다.
 * 누구를 언제까지 지켜보는지는 화면마다 정하고, 여기서는 머신 하나를 받는 법과 머신을 찾는 법만 정한다.
 */

/** 이어져 있지 않은 머신. 사이드바의 흐린 줄과 같은 판정이다. */
export function isMachineOff(server: ServerStore): boolean {
  const lifecycle = getScreenSlots()?.shell.managed?.states.get().get(server.id)?.lifecycle;
  return server.connection.status.get() !== "open" || (lifecycle !== undefined && lifecycle !== null && lifecycle !== "running");
}

/** 함대의 머신마다 `bind`를 부른다. 머신이 늘거나 줄거나 함대가 바뀌면 다시 맞춘다. */
export function onEveryMachine(bind: (server: ServerStore) => () => void): () => void {
  const offs = new Map<ServerStore, () => void>();
  const sync = (): void => {
    const machines = new Set(getFleetMachines());
    for (const [server, off] of offs) if (!machines.has(server)) { off(); offs.delete(server); }
    for (const server of machines) if (!offs.has(server)) offs.set(server, bind(server));
  };
  sync();
  const offServers = subscribeServers(sync);
  const offLead = subscribeFleetLead(sync);
  return () => {
    offServers();
    offLead();
    for (const off of offs.values()) off();
    offs.clear();
  };
}

/** 입력이 그대로면 같은 결과를 돌려준다. 화면은 렌더마다 읽는다. */
export function memoize<T>(compute: () => T): (inputs: readonly unknown[]) => T {
  let last: { readonly inputs: readonly unknown[]; readonly value: T } | null = null;
  return (inputs) => {
    if (last && last.inputs.length === inputs.length && inputs.every((input, index) => input === last!.inputs[index])) return last.value;
    last = { inputs, value: compute() };
    return last.value;
  };
}

export const NO_RUN: CommodoreRunStatus = { phase: "idle", totals: EMPTY_RUN_TOTALS };

/** 목록을 아직 읽지 못한 끊긴 머신은 사이드바처럼 마지막 명부의 이름으로 세운다. */
export function rosterRows(server: ServerStore): readonly ConsoleCommodoreSummary[] {
  return (getServerAttentionSnapshot(server).roster?.commodores ?? []).map(({ id, name }) => ({
    commodoreId: id, alias: name, label: name, theaters: [], active: false, run: NO_RUN,
  }));
}

/** 그 목표(지휘관·구성원)가 사는 머신. */
export function serverOfObjective(objectiveId: string): ServerStore | null {
  return getFleetMachines().find((server) => {
    const { objectiveRecords, nestedObjectiveRecords } = getServerConsoleState(server);
    return findAnyObjective(objectiveId, server) !== null
      || objectiveRecords.some((record) => record.id === objectiveId) || nestedObjectiveRecords.some((record) => record.id === objectiveId);
  }) ?? null;
}

/** 화면의 서버를 그 머신으로 옮긴다. 콘솔 화면을 여는 일은 이 뒤에 한다. 월드와 플로우는 그대로 있다. */
export function standOn(server: ServerStore | null): void {
  if (server && server !== getActiveServer()) selectActiveServer(server);
}

/** 그 사령관이 화면의 서버에 없으면 사는 머신으로 옮긴다. 이미 여기 있으면 그대로다. */
export function standWithCommodore(commodoreId: string): void {
  if (!readCommodoreList().some((row) => row.commodoreId === commodoreId)) standOn(serverOfCommodore(commodoreId));
}

function lookEntry(key: string, look: ConsoleRosterLook | null | undefined): readonly [string, AvatarBook[string]][] {
  return look ? [[key, { base: look.base, origin: look.base, tone: look.tone && isIdentityTone(look.tone) ? look.tone : null }]] : [];
}

/** 명부가 실은 얼굴이 책보다 새것이다. 얼굴이 바뀐 것은 사건으로 오지 않는다. */
function machineBook(server: ServerStore): AvatarBook {
  const { roster } = getServerAttentionSnapshot(server);
  return {
    ...avatarBookOf(server),
    ...Object.fromEntries((roster?.commodores ?? []).flatMap(({ id, look }) => [
      ...lookEntry(commodoreAvatarKey(id), look),
      ...(readConsoleRosterBoard(roster, id)?.rows ?? []).flatMap((row) => [
        ...lookEntry(objectiveRecordAvatarKey(row.id), row.look), ...(row.members ?? []).flatMap((member) => lookEntry(objectiveRecordAvatarKey(member.id), member.look)),
      ]),
    ])),
  };
}

const mergeBooks = memoize((): AvatarBook => Object.assign({}, ...getFleetMachines().map((server) =>
  server === getActiveServer() ? avatarBookOf(server) ?? machineBook(server) : machineBook(server))));
export function readFleetBook(): AvatarBook | null {
  const machines = getFleetMachines();
  // 머신이 하나면 화면이 읽는 책 그대로다.
  if (machines.length <= 1) return null;
  return mergeBooks([getActiveServer(), ...machines.flatMap((server) => [avatarBookOf(server), getServerAttentionSnapshot(server).roster])]);
}
/** 함대의 얼굴이 바뀌면 부른다. */
export function subscribeFleetBook(listener: () => void): () => void {
  const offs = [
    onEveryMachine((server) => subscribeServerAttention(server, listener)), subscribeAvatarBooks(listener), subscribeActiveServer(listener, { immediate: false }), subscribeServers(listener),
  ];
  return () => { for (const off of offs) off(); };
}

/** 머신 하나를 화면의 서버처럼 받는다. 스트림을 잇고, 명부에 적힌 사령관과 얼굴도 알아 둔다. */
export function followMachine(server: ServerStore, on: {
  readonly attention: () => void;
  readonly status: () => void;
  readonly label: () => void;
  readonly list: () => void;
}): () => void {
  const note = (): void => {
    noteRosterCommodores(server, (getServerAttentionSnapshot(server).roster?.commodores ?? []).map(({ id }) => id));
    if (server === getActiveServer()) return;
    const requests = (getServerAttentionSnapshot(server).use as { readonly requests?: unknown } | null)?.requests;
    if (Array.isArray(requests)) setObjectiveUseRequestIds(requests.flatMap((request: unknown) => {
      const id = (request as { readonly objectiveId?: unknown } | null)?.objectiveId;
      return typeof id === "string" ? [id] : [];
    }), server);
  };
  const offs = [
    startServerAttention(server),
    subscribeServerAttention(server, () => { note(); on.attention(); }),
    server.subscribeStatus(on.status),
    server.connection.label.subscribe(on.label),
    subscribeCommodoreList(on.list, server),
    watchServer(server),
  ];
  note();
  void loadAvatarBookOf(server);
  return () => { for (const off of offs) off(); };
}
