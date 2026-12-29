import type { ClientConsoleEventsCapability } from "../../../../features/workspace/shared/navigation-ports.js";
import { getGlobalSettingsStoreState, loadGlobalSettings } from "../../../../features/settings/client/global-settings-store.js";
import { followFleetLead, getFleetLead, subscribeFleetLead } from "../runtime/fleet-lead.js";
import { getActiveServer, getBoundActiveServerAccess } from "../runtime/server-bucket.js";
import type { ServerStore } from "../runtime/server-store.js";
import { createClientCapabilities } from "./http-capabilities.js";
import { ensureServerSseConnected, subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "./objective-records-sse.js";

/** 활성 서버가 아니라 함대의 대표에게 보내는 요청. */
export const fleetLeadApi = createClientCapabilities(undefined, {
  ...getBoundActiveServerAccess(),
  active: getFleetLead,
  subscribeActive: (listener) => subscribeFleetLead(() => listener(getFleetLead(), "switch", null)),
}).api;

/** 함대의 대표에게서 오는 소식. 다른 머신의 사령관을 보는 동안에도 끊기지 않는다. */
export const fleetLeadEvents: ClientConsoleEventsCapability = {
  subscribe: (channel, onEvent) => followFleetLead((lead) => subscribeServerConsoleChannel(lead, channel, onEvent)),
  onReconnect(listener) {
    let first = true;
    return followFleetLead((lead) => {
      // 다른 함대를 보는 동안 놓친 소식은 돌아온 뒤에 한 번 읽는다. 이때는 전환이 아직 끝나지 않았다.
      const timer = first ? null : setTimeout(listener, 0);
      first = false;
      const off = subscribeServerConsoleReconnect(lead, listener);
      return () => { if (timer !== null) clearTimeout(timer); off(); };
    });
  },
};

/** 보고 있지 않은 대표는 부팅하지 않는다. 제독과 월드가 쓸 실시간 연결과 설정만 챙긴다. */
export function keepFleetLeadReady(): () => void {
  return followFleetLead((lead: ServerStore) => {
    const check = (): void => {
      if (getActiveServer() === lead || !lead.isOpen()) return;
      ensureServerSseConnected(lead);
      // 집 서버의 설정은 기기 표시 설정이라 화면이 이미 읽는다.
      const settings = getGlobalSettingsStoreState(lead);
      if (lead.kind !== "home" && !settings.state && !settings.loading) void loadGlobalSettings(undefined, lead);
    };
    check();
    return lead.subscribeStatus(check);
  });
}
