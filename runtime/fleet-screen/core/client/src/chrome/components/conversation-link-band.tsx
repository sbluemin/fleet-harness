import { useConsoleStateOf } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { useFleetLead } from "../../runtime/fleet.js";
import { useManagedServer } from "../../runtime/managed-server.js";
import { useOptionalSlotValue } from "../../runtime/screen-context.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { MOBILE_QUIET_MS, useActiveSince, useHeldFor, useTappedSince } from "../mobile/mobile-connection-band.js";
import { ReconnectButton } from "./reconnect-button.js";

/**
 * 대표가 아닌 머신이 끊기면 그 대화에만 서는 한 줄. 말과 때는 휴대폰의 연결 띠를 따른다. 짧은 끊김은 말하지 않고,
 * 오래 가거나 사람이 화면을 누르면 말한다. 지난 대화는 그대로 두어 계속 읽는다. 대표의 연결은 앱의 띠가 말한다.
 */
export function ConversationLinkBand({ machine }: { readonly machine: ServerStore | null }) {
  const t = useT();
  const lead = useFleetLead();
  const { connection, connectionLostAt } = useConsoleStateOf(machine);
  const status = useOptionalSlotValue(machine?.connection.status ?? null, "open");
  const { displayState } = useManagedServer(machine);
  // 끄거나 다시 켜는 중인 머신은 끊긴 것이 아니다. 끊긴 채 화면을 열었으면 끊긴 때를 몰라 연 때부터 센다.
  const down = machine !== null && machine !== lead && (displayState === null || displayState === "running")
    && connection !== "live" && (connectionLostAt !== null || status === "reconnecting");
  const seenAt = useActiveSince(down, machine?.id ?? "");
  const lostAt = down ? connectionLostAt ?? seenAt : null;
  const held = useHeldFor(lostAt, MOBILE_QUIET_MS);
  const tapped = useTappedSince(lostAt, machine?.id ?? "");
  if (!machine || lostAt === null || !(held || tapped)) return null;
  const failed = status !== "open";
  return (
    <div className="conversation-link-band" role="status" aria-live="polite">
      <span>{t(failed ? "mobile.band.failed" : "mobile.band.reconnecting")}</span>
      {failed ? <ReconnectButton server={machine} /> : null}
    </div>
  );
}
