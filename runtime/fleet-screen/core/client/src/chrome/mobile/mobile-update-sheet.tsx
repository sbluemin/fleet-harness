import type { ServerStore } from "../../runtime/server-store.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { openWhatsNew } from "../../integration/store.js";
import { useConsoleUpdateAction } from "../components/console-update-action.js";
import { closeMobileSheets, popMobileSheet, pushMobileSheet } from "./mobile-store.js";
import { MobileSheet } from "./mobile-sheet.js";

export function useMobileUpdateReady(): boolean {
  return useConsoleState().updateAvailable;
}

export function openMobileUpdateSheet(store: ServerStore): void {
  pushMobileSheet({ kind: "custom", render: () => <MobileUpdateSheet store={store} /> });
}

function MobileUpdateSheet({ store }: { store: ServerStore }) {
  const t = useT();
  const action = useConsoleUpdateAction(store);
  const detail = [action.machine, action.detail].filter(Boolean).join(" · ");
  return <MobileSheet title={action.title} onClose={popMobileSheet} footer={
    <button type="button" className="mobile-pill-secondary is-inverse" disabled={action.disabled} onClick={action.apply}>{action.label}</button>
  }>
    <div className="mobile-update-sheet" role="status">
      {detail ? <p className={action.armed ? "is-warn" : undefined}>{detail}</p> : null}
      <button type="button" className="mobile-update-sheet-link" onClick={action.armed ? action.cancel : () => { closeMobileSheets(); openWhatsNew(); }}>
        {t(action.armed ? "common.cancel" : "chrome.updateNotice.releaseNotes")}
      </button>
    </div>
  </MobileSheet>;
}
