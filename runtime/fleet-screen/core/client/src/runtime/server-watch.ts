// MIGRATION: 함대의 머신은 언제나 실시간이다. `isFleetMachine`·`getFleetMachines`로 바꾸고 이 파일을 지운다.
import { getFleetLead, getFleetMachines, isFleetMachine } from "./fleet.js";
import type { ServerStore } from "./server-store.js";
export const isServerLive = (server: ServerStore | null): boolean => server === getFleetLead() || isFleetMachine(server);
export const isServerWatched = isFleetMachine;
export const liveServers = (): readonly (ServerStore | null)[] => { const machines = getFleetMachines(); return machines.length ? machines : [null]; };
