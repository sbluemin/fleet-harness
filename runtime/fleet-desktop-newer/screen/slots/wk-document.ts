/**
 * WKWebView-only document lifecycle & scrollbar-style helpers:
 * 1. Mirrors `document.hidden` to `<html data-fleet-document-hidden>` so `screen/base.css`
 *    pauses CSS animations and transitions while the main window is closed/hidden.
 * 2. Detects macOS classic ("Always") vs overlay ("When scrolling") thin scrollbars via a
 *    ResizeObserver on a hidden probe element (zero polling, live-updates on OS setting changes)
 *    and sets `<html data-fleet-classic-scrollbars="1">` so `scrollbar-width: thin` scrollers
 *    match Chromium's 11px gutter in "Always" mode while keeping 0px overlay in "When scrolling".
 */
export function installWkDocumentHelpers(doc: Document = document): () => void {
  const root = doc.documentElement;
  const syncHidden = (): void => {
    root.toggleAttribute("data-fleet-document-hidden", doc.hidden);
  };
  syncHidden();
  doc.addEventListener("visibilitychange", syncHidden);

  let probe: HTMLDivElement | null = null;
  let observer: ResizeObserver | null = null;

  const syncClassicScrollbars = (): void => {
    if (!probe) return;
    const gutter = probe.offsetWidth - probe.clientWidth;
    root.toggleAttribute("data-fleet-classic-scrollbars", gutter > 0);
  };

  if (doc.body) {
    probe = doc.createElement("div");
    probe.className = "fleet-wk-scrollbar-probe";
    probe.setAttribute("aria-hidden", "true");
    const inner = doc.createElement("div");
    inner.className = "fleet-wk-scrollbar-probe-inner";
    probe.appendChild(inner);
    doc.body.appendChild(probe);
    syncClassicScrollbars();
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(syncClassicScrollbars);
      observer.observe(inner);
    }
  }

  return () => {
    doc.removeEventListener("visibilitychange", syncHidden);
    root.removeAttribute("data-fleet-document-hidden");
    root.removeAttribute("data-fleet-classic-scrollbars");
    observer?.disconnect();
    probe?.remove();
    probe = null;
    observer = null;
  };
}
