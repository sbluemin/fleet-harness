import { commodoreAvatarKey, objectiveRecordAvatarKey, type AvatarBook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { readConsoleRosterBoard, type ConsoleRosterLook } from "@fleet-console/protocol/desktop/console-section";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { EMPTY_RUN_TOTALS, type CommodoreRunStatus } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { noteRosterCommodores, serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { avatarBookOf, loadAvatarBookOf, subscribeAvatarBooks } from "../../../../features/commodore/client/avatars/avatar-events.js";
import { findAnyObjective } from "../../../../features/objectives/client/objectives-state.js";
import { getConversationMachine, moveConversation } from "../runtime/conversation-machine.js";
import { getFleetMachines, onEveryMachine, subscribeFleet } from "../runtime/fleet.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { getServerAttentionSnapshot, startServerAttention, subscribeServerAttention } from "../runtime/server-attention.js";
import type { ServerStore } from "../runtime/server-store.js";
import { machineOfObjective, setObjectiveUseRequestIds } from "./store.js";

/** 함대의 머신을 한 화면에 모으는 공용 부품. 더 월드, 플로우, 태스크포스가 함께 쓴다. */

/** 이어져 있지 않은 머신. 사이드바의 흐린 줄과 같은 판정이다. */
export function isMachineOff(server: ServerStore): boolean {
  const lifecycle = getScreenSlots()?.shell.managed?.states.get().get(server.id)?.lifecycle;
  return server.connection.status.get() !== "open" || (lifecycle !== undefined && lifecycle !== null && lifecycle !== "running");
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

/** 그 목표(지휘관·구성원)가 사는 머신. 보관한 목표는 기록에 없어 보드에서 찾는다. */
export function serverOfObjective(objectiveId: string): ServerStore | null {
  return machineOfObjective(objectiveId) ?? getFleetMachines().find((server) => findAnyObjective(objectiveId, server) !== null) ?? null;
}

function lookEntry(key: string, look: ConsoleRosterLook | null | undefined): readonly [string, AvatarBook[string]][] {
  return look ? [[key, { base: look.base, origin: look.base, tone: look.tone && isIdentityTone(look.tone) ? look.tone : null }]] : [];
}

/** 얼굴을 바꾸면 책이 먼저 바뀐다. 책을 읽지 못한 머신만 명부가 실은 얼굴로 그린다. */
function machineBook(server: ServerStore): AvatarBook {
  const { roster } = getServerAttentionSnapshot(server);
  return {
    ...Object.fromEntries((roster?.commodores ?? []).flatMap(({ id, look }) => [
      ...lookEntry(commodoreAvatarKey(id), look),
      ...(readConsoleRosterBoard(roster, id)?.rows ?? []).flatMap((row) => [
        ...lookEntry(objectiveRecordAvatarKey(row.id), row.look), ...(row.members ?? []).flatMap((member) => lookEntry(objectiveRecordAvatarKey(member.id), member.look)),
      ]),
    ])),
    ...avatarBookOf(server),
  };
}

const mergeBooks = memoize((): AvatarBook => Object.assign({}, ...getFleetMachines().map(machineBook)));
export function readFleetBook(): AvatarBook | null {
  const machines = getFleetMachines();
  // 머신이 하나면 화면이 읽는 책 그대로다.
  if (machines.length <= 1) return null;
  return mergeBooks(machines.flatMap((server) => [server, avatarBookOf(server), getServerAttentionSnapshot(server).roster]));
}
/** 함대의 얼굴이 바뀌면 부른다. */
export function subscribeFleetBook(listener: () => void): () => void {
  const offs = [onEveryMachine((server) => subscribeServerAttention(server, listener)), subscribeAvatarBooks(listener), subscribeFleet(listener)];
  return () => { for (const off of offs) off(); };
}

/** 함대의 모든 머신에서 명부를 받아, 목록을 읽지 못한 머신의 사령관과 얼굴도 알아 둔다. */
export function keepFleetRosters(): () => void {
  return onEveryMachine((server) => {
    const note = (): void => {
      const { roster, use } = getServerAttentionSnapshot(server);
      noteRosterCommodores(server, (roster?.commodores ?? []).map(({ id }) => id));
      const requests = (use as { readonly requests?: unknown } | null)?.requests;
      if (Array.isArray(requests)) setObjectiveUseRequestIds(requests.flatMap((request: unknown) => {
        const id = (request as { readonly objectiveId?: unknown } | null)?.objectiveId;
        return typeof id === "string" ? [id] : [];
      }), server);
    };
    const readFaces = (): void => { if (!avatarBookOf(server)) void loadAvatarBookOf(server); };
    const offs = [startServerAttention(server), subscribeServerAttention(server, note), server.subscribeStatus(readFaces)];
    note();
    readFaces();
    return () => { for (const off of offs) off(); };
  });
}

// ── MIGRATION: 플로우, 태스크포스, 휴대폰, 컴패니언이 옮겨 가면 여기부터 끝까지 지운다. ──────────────────
export { onEveryMachine };
export function standOn(server: ServerStore | null): void {
  if (server && server !== getConversationMachine()) moveConversation(server);
}
export function standWithCommodore(commodoreId: string): void {
  standOn(serverOfCommodore(commodoreId));
}
export function followMachine(server: ServerStore, on: {
  readonly attention: () => void;
  readonly status: () => void;
  readonly label: () => void;
  readonly list: () => void;
}): () => void {
  const offs = [
    subscribeServerAttention(server, on.attention),
    server.subscribeStatus(on.status),
    server.connection.label.subscribe(on.label),
    subscribeCommodoreList(on.list, server),
  ];
  return () => { for (const off of offs) off(); };
}
