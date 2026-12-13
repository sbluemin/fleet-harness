import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { getT } from "../../i18n/index.js";
import { pushBackLayer } from "../mobile/mobile-back.js";
import { pushOverlayHistory, releaseOverlayHistory } from "../mobile/mobile-overlay-history.js";
import {
  closeUnifiedViewer, getUnifiedViewerState, selectUnifiedViewerIndex, subscribeUnifiedViewer,
  type UnifiedViewerItem, type UnifiedViewerState,
} from "./unified-media-viewer-store.js";
import "./unified-media-viewer.css";

type T = ReturnType<typeof getT>;

// Split only the indicated line. HTML, SVG and markdown in chat files remain literal text.
function source(text: string, line?: number, column = 1) {
  if (!line) return text;
  let start = 0;
  for (let i = 1; i < line; i++) {
    start = text.indexOf("\n", start) + 1;
    if (!start) return text;
  }
  const newline = text.indexOf("\n", start);
  const end = newline < 0 ? text.length : newline;
  const point = Math.min(end, start + Math.max(0, column - 1));
  return <>{text.slice(0, start)}<mark>{text.slice(start, point)}<span data-file-point="" />{text.slice(point, end) || " "}</mark>{text.slice(end)}</>;
}

function badge(item: UnifiedViewerItem, t: T) {
  if (item.badge) return item.badge;
  if (item.kind === "image") return t("viewer.image");
  if (item.kind === "text") return t(item.renderMode === "code" ? "viewer.code" : "viewer.document");
  return t("viewer.file");
}

function CopyPath({ path, t }: { path: string; t: T }) {
  const [status, setStatus] = useState<"viewer.copyPath" | "viewer.copied" | "viewer.copyFailed">("viewer.copyPath");
  async function copyPath() {
    try { await navigator.clipboard.writeText(path); setStatus("viewer.copied"); }
    catch { setStatus("viewer.copyFailed"); }
  }
  return <button type="button" onClick={copyPath} aria-live="polite">{t(status)}</button>;
}

function ViewerContent({ item, t, close }: { item: UnifiedViewerItem; t: T; close: () => void }) {
  const [actual, setActual] = useState(false);
  const [broken, setBroken] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const path = "path" in item ? item.path : null;
  const location = item.kind === "text" && item.line ? `:${item.line}${item.column ? `:${item.column}` : ""}` : "";
  const subtitle = "subtitle" in item && item.subtitle;
  const note = "note" in item && item.note;
  const caption = [item.groupLabel, note, subtitle].filter(Boolean).join(" · ");
  useLayoutEffect(() => {
    frame.current?.querySelector("[data-file-point]")?.scrollIntoView?.({ block: "center", inline: "center" });
  }, [location]);
  return <>
    <header className="media-viewer-header">
      <div className="media-viewer-meta" aria-live="polite">
        <span className="media-viewer-kind">{badge(item, t)}</span>
        <div>
          <strong title={item.title}>{item.title}</strong>
          {path && <span title={path + location}>{path}{location}</span>}
        </div>
      </div>
      <div className="media-viewer-actions">
        {item.kind === "image" && !broken && <button type="button" aria-pressed={actual} onClick={() => setActual(!actual)}>{actual ? "100%" : t("viewer.fit")}</button>}
        {path && <CopyPath path={path} t={t} />}
        {"downloadUrl" in item && item.downloadUrl && <a href={item.downloadUrl} download={item.downloadName ?? path?.split(/[\\/]/).at(-1) ?? item.title} aria-label={t("viewer.download")} title={t("viewer.download")}>
          <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 2v11m-5-5 5 5 5-5M3 17h14" /></svg>
        </a>}
        <button type="button" className="media-viewer-close" onClick={close} title={`${t("common.close")} (Esc)`} aria-label={t("common.close")}>
          <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m4 4 12 12M16 4 4 16" /></svg>
        </button>
      </div>
    </header>
    <div ref={frame} className="media-viewer-frame" data-actual={actual} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      {item.kind === "image" && !broken && <img className="media-viewer-image" src={item.src} alt={item.title} draggable={false} onError={() => setBroken(true)} />}
      {item.kind === "text" && <div className="media-viewer-text">{item.renderContent ? item.renderContent() : <pre tabIndex={0}>{source(item.text ?? "", item.line, item.column)}</pre>}</div>}
      {item.kind === "external" && <div className="media-viewer-external">{item.renderBody ? item.renderBody() : item.title}</div>}
      {(broken || item.kind === "error") && <p role="alert">{item.kind === "error" ? item.message : t("viewer.broken")}</p>}
    </div>
    {caption && <div className="media-viewer-caption" title={caption}>{caption}</div>}
  </>;
}

function ViewerNavigation({ items, activeIndex, t }: Pick<UnifiedViewerState, "items" | "activeIndex"> & { t: T }) {
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { current.current?.scrollIntoView?.({ block: "nearest", inline: "center" }); }, [activeIndex]);
  return <>
    <button type="button" className="media-viewer-step is-prev" aria-label={t("viewer.previous")} disabled={activeIndex === 0} onClick={() => selectUnifiedViewerIndex(activeIndex - 1)}><ChevronGlyph direction="left" /></button>
    <button type="button" className="media-viewer-step is-next" aria-label={t("viewer.next")} disabled={activeIndex === items.length - 1} onClick={() => selectUnifiedViewerIndex(activeIndex + 1)}><ChevronGlyph direction="right" /></button>
    <footer className="media-viewer-footer">
      <nav>{items.map((item, index) => {
        const label = [item.groupLabel, item.title].filter(Boolean).join(" · ");
        return <button type="button" key={item.id} ref={index === activeIndex ? current : null} title={label} aria-label={label} aria-current={index === activeIndex} onClick={() => selectUnifiedViewerIndex(index)}>
          {item.kind === "image" ? <img loading="lazy" src={item.thumbSrc ?? item.src} alt="" draggable={false} /> : badge(item, t)}
        </button>;
      })}</nav>
      <span role="status">{t("viewer.position", { count: items.length, index: activeIndex + 1 })}</span>
    </footer>
  </>;
}

function Viewer({ state, layerId, t }: { state: UnifiedViewerState; layerId: string; t: T }) {
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef(state.opener);
  opener.current = state.opener;
  const { items, activeIndex } = state;
  const item = items[activeIndex];
  const multi = items.length > 1;
  // A replacement request may arrive during the outgoing animation.
  useLayoutEffect(() => {
    if (root.current) delete root.current.dataset.leaving;
  }, [state.onClose, state.renderSource]);
  const close = () => {
    const node = root.current;
    if (!node || node.dataset.leaving) return;
    node.dataset.leaving = "true";
    const animation = node.getAnimations?.()[0];
    if (!animation) return closeUnifiedViewer();
    const finish = () => { if (root.current === node && node.dataset.leaving) closeUnifiedViewer(); };
    void animation.finished.then(finish, finish);
  };
  usePopupDismiss({
    open: true, layerId, surfaceRef: root, outsidePolicy: "topmost",
    onDismiss: (reason) => reason === "blur" ? closeUnifiedViewer() : close(),
  });
  usePopupFocus({ open: true, layerId, containerRef: root, initialFocusRef: root, returnFocusRef: opener, trapTab: true });
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const active = node.ownerDocument.activeElement;
    if (!node.contains(active) || active?.matches(":disabled")) node.focus({ preventScroll: true });
  }, [item?.id]);
  function navigate(event: KeyboardEvent) {
    if (!multi || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if ((event.target as Element).closest('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault(); event.stopPropagation();
    selectUnifiedViewerIndex(activeIndex + (event.key === "ArrowLeft" ? -1 : 1));
  }
  return <div className="media-viewer" data-context={state.context} data-multiple={multi} ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label={state.heading ?? item?.title ?? t("viewer.file")} onKeyDown={navigate} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    {item && <ViewerContent key={item.kind === "image" && state.context !== "chat-file" ? item.src : item.id} item={item} t={t} close={close} />}
    {multi && <ViewerNavigation items={items} activeIndex={activeIndex} t={t} />}
  </div>;
}

export function UnifiedMediaViewerHost({ language = "en", mobile = false }: { language?: ConsoleLocale; mobile?: boolean }) {
  const state = useSyncExternalStore(subscribeUnifiedViewer, getUnifiedViewerState, () => null);
  const layerId = usePopupLayerId();
  const open = state !== null;
  useEffect(() => {
    if (!mobile || !open) return;
    let historyId: number | null = pushOverlayHistory(() => { historyId = null; closeUnifiedViewer(); });
    const release = pushBackLayer(closeUnifiedViewer);
    return () => {
      release();
      if (historyId !== null) releaseOverlayHistory(historyId);
    };
  }, [mobile, open]);
  if (!state) return null;
  return <>
    {state.renderSource?.(language)}
    <PopupPortal mode="modal" blocking layerId={layerId}>
      <Viewer state={state} layerId={layerId} t={getT(language)} />
    </PopupPortal>
  </>;
}
