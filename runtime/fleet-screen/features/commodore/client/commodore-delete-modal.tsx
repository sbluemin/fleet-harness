import { useId, useRef, useSyncExternalStore } from "react";
import { getOwnerWindow, PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { CommodoreDeleteFlow, type CommodoreDeleteFrame } from "./commodore-delete-body.js";
import { announceCommodoreDeletion } from "./commodore-delete-events.js";

let target: { readonly id: string; readonly opener: HTMLElement | null; readonly server: ServerStore | null } | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };
registerConnectionSwitchReset("commodore:delete-modal", () => {
  if (target !== null) { target = null; emit(); }
});
/** `server`는 그 사령관이 사는 머신이다. 생략하면 화면의 서버다. */
export function requestCommodoreDelete(id: string, opener?: HTMLElement | null, server?: ServerStore | null): void {
  target = { id, server: server ?? getActiveServer(), opener: opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null) }; emit();
}
export function CommodoreDeleteModal() {
  const current = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => target, () => null);
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  if (!current) return null;
  const close = (restore: boolean) => {
    target = null; emit();
    if (restore) requestAnimationFrame(() => {
      if (current.opener?.isConnected) {
        getOwnerWindow(current.opener)?.focus?.();
        current.opener.focus({ preventScroll: true });
      }
    });
  };
  return <CommodoreDeleteFlow key={current.id} commodoreId={current.id} server={current.server} language={language} onClose={() => close(true)}
    onComplete={(notice) => { close(false); announceCommodoreDeletion(notice); }} renderFrame={(frame) => <CommodoreDeleteDialog frame={frame} />} />;
}
export function CommodoreDeleteDialog({ frame }: { readonly frame: CommodoreDeleteFrame }) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const layerId = usePopupLayerId();
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: panel,
    dismissOnOutsidePointer: frame.step === 1,
    outsidePolicy: "topmost",
    onDismiss: () => frame.close(),
  });
  usePopupFocus({
    open: true,
    layerId,
    containerRef: panel,
    trapTab: true,
    restoreFocus: false,
  });
  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="commodore-create-scrim commodore-delete-scrim" role="presentation">
        <div ref={panel} className="commodore-create commodore-delete" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={frame.questionId} tabIndex={-1}>
          <header className="commodore-create-head"><h2 id={titleId}>{frame.title}</h2><button type="button" className="commodore-create-close" disabled={frame.busy} aria-label={frame.closeLabel} onClick={frame.close}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg></button></header>
          <div className="commodore-create-body">{frame.body}</div><footer className="commodore-create-foot">{frame.footer}</footer>
        </div>
      </div>
    </PopupPortal>
  );
}
