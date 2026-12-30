import type { ComponentProps, CSSProperties } from "react";

import { useT } from "../../../core/client/src/i18n/index.js";
import { useFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { useManagedServer } from "../../../core/client/src/runtime/managed-server.js";
import { useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { MachineScope } from "../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { CommodoreAvatar } from "../../commodore/client/commodore-avatar.js";
import { MachineGlyph, machineTag, unifiedMachineTone } from "../../workbench/client/sidebar/machine-mark.js";
import { resolveStoreMachineId } from "../../workbench/client/sidebar/unified-sidebar.js";
import type { CommandBoardCommodore } from "./command-board-data.js";

/** 사령관의 상태와 모자는 그 사령관이 사는 머신에서 읽는다. */
export function BoardCommodoreAvatar({ commodore, ...props }: { readonly commodore: CommandBoardCommodore } & Omit<ComponentProps<typeof CommodoreAvatar>, "commodoreId" | "label" | "decorative">) {
  return <MachineScope machine={commodore.server}><CommodoreAvatar commodoreId={commodore.id} label="" decorative {...props} /></MachineScope>;
}

/** 이어지지 않은 머신의 이름과 상태. */
export function useMachineText(server: ServerStore): { readonly text: string; readonly off: boolean } {
  const t = useT();
  const label = useOptionalSlotValue(server.connection.label, "") || server.id;
  const status = useOptionalSlotValue(server.connection.status, "open");
  const managed = useManagedServer(server);
  const state = managed.displayState === "stopped" ? t("fleet.machineOff")
    : managed.label ? t(managed.label)
    : status !== "open" ? t(managed.statusLabel) : null;
  return { text: [label, machineTag(server, t), state].filter(Boolean).join(" · "), off: state !== null };
}

function AwayMachineMark({ server }: { readonly server: ServerStore }) {
  const lead = useFleetLead();
  const { text } = useMachineText(server);
  return (
    <span className="command-board-machine" role="img" aria-label={text} title={text}
      style={{ "--mc": `var(--id-${unifiedMachineTone(resolveStoreMachineId(server, lead?.id ?? ""))})` } as CSSProperties}>
      <MachineGlyph />
    </span>
  );
}

/** 이름 옆의 머신 표시. 사이드바와 같은 그림과 색이고, 대표의 사령관에는 서지 않는다. */
export function MachineMark({ commodore }: { readonly commodore: Pick<CommandBoardCommodore, "server" | "away"> | undefined }) {
  return commodore?.away && commodore.server ? <AwayMachineMark server={commodore.server} /> : null;
}

/** 목표를 거둔 머신을 알린다. 말없이 빠지면 끝난 일로 보인다. */
export function OffMachineNote({ servers }: { readonly servers: readonly ServerStore[] }) {
  return servers.length === 0 ? null : (
    <span className="command-board-off-machines" role="status">
      {servers.map((server) => <OffMachine key={server.id} server={server} />)}
    </span>
  );
}

function OffMachine({ server }: { readonly server: ServerStore }) {
  const { text } = useMachineText(server);
  return <span title={text}>{text}</span>;
}
