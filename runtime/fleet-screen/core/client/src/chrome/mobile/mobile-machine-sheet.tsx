import { ConsoleManagementSurface } from "../components/console-management-surface.js";
import { useT } from "../../i18n/index.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { MobileSheet } from "./mobile-sheet.js";
import { pushMobileSheet } from "./mobile-store.js";

/** 콘솔 하나의 관리 시트. 다른 함대의 대표와, 이어지지 않은 머신이 연다. */
export function openMachineSheet(server: ServerStore): void {
  pushMobileSheet({ kind: "custom", render: (dismiss) => <MachineSheet server={server} onClose={dismiss} /> });
}

function MachineSheet({ server, onClose }: { readonly server: ServerStore; readonly onClose: () => void }) {
  const t = useT();
  return <MobileSheet title={t("chrome.consoles.manageThis")} onClose={onClose}>
    <ConsoleManagementSurface store={server} onClose={onClose} onPair={() => pushMobileSheet({ kind: "connect-fleet" })} />
  </MobileSheet>;
}
