// MIGRATION: `fleet.ts`에서 바로 가져오게 바꾸고 이 파일을 지운다.
export { fleetIdOf } from "./server-store.js";
export { fleetLeadOf, followFleetLead, getFleetLead, getFleetMachines, subscribeFleetLead, useFleetLead } from "./fleet.js";
import type { ServerStore } from "./server-store.js";
export const staysInFleet = (): boolean => false;
export const goToFleetLead = (): ServerStore | null => null;
