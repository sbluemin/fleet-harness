import { COMMODORE_SURFACE_ID } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { commodoreListFailed, commodoreListLoaded, readCommodoreList, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { TASKFORCE_SURFACE_ID } from "../../../../features/commodore/client/taskforce/nav.js";
import { readFleetTaskforces } from "../../../../features/commodore/client/taskforce/fleet-taskforces.js";
import { subscribeTaskforces, taskforcesListed } from "../../../../features/commodore/client/taskforce/state.js";
import { FLEET_FEED_SURFACE_ID } from "../../../../features/fleet-feed/client/nav.js";
import { FRESH_SURFACE_ID } from "../../../../features/objectives/client/surface-ids.js";
import { getConversationSurface, openConversationSurface, subscribeConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { selectAdmiral } from "../../../../features/workbench/client/conversation/show-console-chat.js";
import { getFleetLead, getFleetMachines, onEveryMachine, subscribeFleet } from "../runtime/fleet.js";
import type { ServerStore } from "../runtime/server-store.js";
import { getServerConsoleState, subscribeServerConsoleState } from "./store.js";

/**
 * 새로고침해도 보던 대화로 돌아온다. 이 탭의 저장소에 대화와 그 머신을 적어 두고, 새로고침한 문서에서만 다시 연다.
 * 앱이나 탭을 새로 열면 지금처럼 제독에서 시작한다. 휴대폰 배치는 주소와 `mobile-fleet.tsx`가 맡는다.
 */
const PLACE_KEY = "fleet-console.conversation.place";

interface Place {
  readonly surfaceId: string;
  readonly params: Readonly<Record<string, string | boolean>>;
  readonly machineId: string;
}

/**
 * 대화마다 다시 열 때 필요한 값만 남긴다. 한 번 보여 주면 끝나는 요청(질문 펼치기, 특정 턴)은 되풀이하지 않는다.
 * 첫 값이 없으면 열 수 없는 대화다. 전체 채팅처럼 하나뿐인 대화는 값 없이 연다.
 */
const KEPT_PARAMS: Readonly<Record<string, readonly string[]>> = {
  [FLEET_FEED_SURFACE_ID]: [],
  [COMMODORE_SURFACE_ID]: ["commodoreId", "theaterId", "objectiveId", "readOnly"],
  [TASKFORCE_SURFACE_ID]: ["taskforceId"],
  [FRESH_SURFACE_ID]: ["objectiveId", "commodoreId", "theaterId"],
};

function placeOf(surfaceId: string, params: Readonly<Record<string, unknown>>, machineId: string): Place | null {
  const keys = KEPT_PARAMS[surfaceId];
  if (!keys || keys[0] !== undefined && typeof params[keys[0]] !== "string") return null;
  const kept = keys.flatMap((key) => {
    const value = params[key];
    return typeof value === "string" || value === true ? [[key, value] as const] : [];
  });
  return { surfaceId, params: Object.fromEntries(kept), machineId };
}

function openPlace(): Place | null {
  const surface = getConversationSurface();
  if (surface) return surface.server ? placeOf(surface.surfaceId, surface.params, surface.server.id) : null;
  for (const server of getFleetMachines()) {
    const { activeObjectiveId: objectiveId, objectiveRecords } = getServerConsoleState(server);
    if (objectiveId === null) continue;
    // 기록이 아직 오지 않아도 열 수 있는 시작 화면으로 돌아간다. 이미 시작한 목표면 기록이 오는 대로 그 대화로 넘어간다.
    return placeOf(FRESH_SURFACE_ID, { objectiveId, commodoreId: objectiveRecords.find(({ id }) => id === objectiveId)?.commodoreId }, server.id);
  }
  return null;
}

function readPlace(lead: ServerStore): Place | null {
  try {
    const saved = JSON.parse(lead.sessionStorage.get(PLACE_KEY) ?? "null") as Partial<Place> | null;
    return typeof saved?.surfaceId === "string" && typeof saved.machineId === "string" && saved.params
      ? placeOf(saved.surfaceId, saved.params, saved.machineId) : null;
  } catch {
    return null;
  }
}

const isReload = (): boolean =>
  (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";

let restored = false;
/** 이 문서가 보던 대화를 다시 열었는가. 새로고침 전에 이미 따른 창의 요청을 또 따르지 않게 한다. */
export const wasConversationRestored = (): boolean => restored;

/**
 * 되살린 사령관이나 단체방이 그사이 지워졌으면 제독으로 돌아간다. 그 머신의 목록을 읽을 때까지는 기다린다.
 * 지워진 목표는 그 시작 화면이 스스로 닫는다.
 */
function leaveIfGone({ surfaceId, params }: Place, server: ServerStore): () => void {
  const room = surfaceId === TASKFORCE_SURFACE_ID;
  if (!room && surfaceId !== COMMODORE_SURFACE_ID) return () => undefined;
  const listed = () => room ? taskforcesListed(server) : commodoreListLoaded(server) && !commodoreListFailed(server);
  const there = () => room
    ? readFleetTaskforces().some(({ id }) => id === params.taskforceId)
    : readCommodoreList(server).some(({ commodoreId }) => commodoreId === params.commodoreId);
  const key = room ? "taskforceId" : "commodoreId";
  let checked = false;
  const check = (): void => {
    if (checked || !listed()) return;
    checked = true;
    const surface = getConversationSurface();
    if (surface?.surfaceId === surfaceId && surface.params[key] === params[key] && !there()) selectAdmiral();
  };
  check();
  return room ? subscribeTaskforces(check, server) : subscribeCommodoreList(check, server);
}

/** `reloaded`는 시험에서만 넘긴다. */
export function keepConversationPlace(reloaded: boolean = isReload()): () => void {
  restored = false;
  /** 다시 열 대화. 그 머신이 아직 함대에 없으면(대표가 나중에 알려 준다) 들고 기다린다. */
  let waiting: Place | null = null;
  let waitingFor: ServerStore | null = null;
  let done = !reloaded;
  let stopWatching = (): void => undefined;
  let last: { readonly lead: ServerStore; readonly value: string | null } | null = null;

  const sync = (): void => {
    const lead = getFleetLead();
    if (!lead) return;
    if (!done && waitingFor !== lead) {
      waitingFor = lead;
      waiting = readPlace(lead);
    }
    let place = openPlace();
    // 기다리는 동안 사람이나 링크가 다른 대화를 열었으면 그것이 먼저다.
    if (place) { waiting = null; done = true; }
    if (waiting) {
      const machine = getFleetMachines(lead).find(({ id }) => id === waiting?.machineId);
      if (!machine) return;
      place = waiting;
      waiting = null;
      done = true;
      restored = true;
      openConversationSurface(place.surfaceId, place.params, machine);
      stopWatching = leaveIfGone(place, machine);
      return;
    }
    const value = place && JSON.stringify(place);
    if (last?.lead === lead && last.value === value) return;
    last = { lead, value };
    lead.sessionStorage.set(PLACE_KEY, value);
  };

  /** 사람이 무언가 하기 시작했으면 늦게 온 대화로 화면을 바꾸지 않는다. */
  const giveUp = (event: Event): void => {
    if (done || event instanceof KeyboardEvent && (event.metaKey || event.ctrlKey || ["Meta", "Control", "Shift", "Alt"].includes(event.key))) return;
    done = true;
    waiting = null;
    sync();
  };
  window.addEventListener("pointerdown", giveUp, true);
  window.addEventListener("keydown", giveUp, true);
  const offs = [
    subscribeFleet(sync),
    subscribeConversationSurface(sync),
    onEveryMachine((server) => subscribeServerConsoleState(server, sync)),
  ];
  sync();
  return () => {
    window.removeEventListener("pointerdown", giveUp, true);
    window.removeEventListener("keydown", giveUp, true);
    stopWatching();
    for (const off of offs) off();
  };
}
