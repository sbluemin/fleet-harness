import { useT } from "../../../../core/client/src/i18n/index.js";
import { useFleetName, type Fleet } from "../../../../core/client/src/runtime/fleets.js";
import { useSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import { useServerAttention } from "../../../../core/client/src/runtime/server-attention.js";
import { isServerWaiting } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import "./fleet-switcher.css";

/** 사람을 기다리는 일이 있다는 점. */
export function FleetWaitingDot() {
  const t = useT();
  return <span className="fleet-waiting-dot" role="img" aria-label={t("fleet.waiting")} />;
}

/** 함대 한 줄의 사실 — 데스크톱 메뉴와 휴대폰 시트가 함께 쓴다. */
export function useFleetRow(fleet: Fleet, fleets: readonly Fleet[]) {
  const t = useT();
  const name = useFleetName(fleet.lead);
  const status = useSlotValue(fleet.lead.connection.status);
  const detail = useSlotValue(fleet.lead.connection.detail);
  const label = useSlotValue(fleet.lead.connection.label);
  // 같은 머신을 링크로 따로 연결해 두었으면 이름이 겹친다. 그때만 구별할 글자를 붙인다.
  const same = fleets.filter((other) => other.lead.connection.label.get().trim() === label.trim());
  const twin = same.length < 2 ? null : detail && same.every((other) => other === fleet || other.lead.connection.detail.get() !== detail) ? detail : String(same.indexOf(fleet) + 1);
  return { name, twin, broken: status === "open" || status === "connecting" ? null : t(status === "reconnecting" ? "screen.status.reconnecting" : status === "closed" ? "fleet.disconnected" : `screen.status.${status}`) };
}

/** 함대에 사람을 기다리는 일이 있는가. 머신 하나를 보는 훅을 머신마다 세운다. */
export function FleetAttention({ fleet }: { readonly fleet: Fleet }) {
  return <>{fleet.machines.map((store) => <MachineAttention key={store.id} store={store} />)}</>;
}
function MachineAttention({ store }: { readonly store: ServerStore }) {
  const status = useSlotValue(store.connection.status);
  const attention = useServerAttention(store);
  return status === "open" && isServerWaiting(store, attention) ? <FleetWaitingDot /> : null;
}
