// MIGRATION: 부르는 쪽이 `apiOfServer(lead)`와 서버별 구독을 바로 쓰게 바꾸고 이 파일을 지운다.
import type { ClientConsoleEventsCapability } from "../../../../features/workbench/shared/navigation-ports.js";
import { followFleetLead } from "../runtime/fleet.js";
import { createClientCapabilities } from "./http-capabilities.js";
import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "./objective-records-sse.js";

/** 함대의 대표에게 보내는 요청. */
export const fleetLeadApi = createClientCapabilities().api;

/** 함대의 대표에게서 오는 소식. */
export const fleetLeadEvents: ClientConsoleEventsCapability = {
  subscribe: (channel, onEvent) => followFleetLead((lead) => subscribeServerConsoleChannel(lead, channel, onEvent)),
  onReconnect: (listener) => followFleetLead((lead) => subscribeServerConsoleReconnect(lead, listener)),
};
