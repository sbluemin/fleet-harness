import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { toggleVideo, VideoControls } from "@fleet-console/ui/video-controls";
import { reducedMotion, useZoom, ZoomControls, type Swipe, type Zoom } from "@fleet-console/ui/zoom";
import { getT } from "../../i18n/index.js";
import { pushBackLayer } from "../mobile/mobile-back.js";
import { pushOverlayHistory, releaseOverlayHistory } from "../mobile/mobile-overlay-history.js";
import {
  closeUnifiedViewer, getUnifiedViewerState, selectUnifiedViewerIndex, subscribeUnifiedViewer,
  type UnifiedViewerEditorHandle, type UnifiedViewerImageEditorContext, type UnifiedViewerItem, type UnifiedViewerState,
} from "./unified-media-viewer-store.js";
import "@fleet-console/ui/video-controls.css";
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
  if (item.kind === "image") return t(item.recording ? "viewer.recording" : "viewer.image");
  if (item.kind === "video") return t("viewer.video");
  if (item.kind === "text") return t(item.renderMode === "code" ? "viewer.code" : "viewer.document");
  return t("viewer.file");
}

function CopyButton({ value, label, t }: { value: string; label: "viewer.copy" | "viewer.copyPath"; t: T }) {
  const [status, setStatus] = useState<"viewer.copied" | "viewer.copyFailed" | null>(null);
  async function copy() {
    try { await navigator.clipboard.writeText(value); setStatus("viewer.copied"); }
    catch { setStatus("viewer.copyFailed"); }
  }
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), 1600);
    return () => window.clearTimeout(timer);
  }, [status]);
  return <button type="button" onClick={copy} aria-live="polite">{t(status ?? label)}</button>;
}

function ViewerContent({
  item,
  t,
  language,
  zoom,
  close,
  editing,
  onStartEdit,
  onBackdropClick,
  editorContext,
  confirmBar,
}: {
  item: UnifiedViewerItem;
  t: T;
  language: ConsoleLocale;
  zoom: Zoom;
  close: () => void;
  editing: boolean;
  onStartEdit: () => void;
  onBackdropClick: (event: React.MouseEvent<HTMLElement>) => void;
  editorContext: UnifiedViewerImageEditorContext | null;
  confirmBar: ReactNode;
}) {
  const recording = item.kind === "image" && item.recording && item.thumbSrc;
  const [playing, setPlaying] = useState(() => !recording || (document.documentElement.dataset.reduceMotion !== "on"
    && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches));
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [broken, setBroken] = useState(false);
  const [loadedText, setLoadedText] = useState<string | null>(null);
  const text = item.kind === "text" ? item.text ?? loadedText : null;
  const frame = useRef<HTMLDivElement>(null);
  const path = "path" in item ? item.path : null;
  const location = item.kind === "text" && item.line ? `:${item.line}${item.column ? `:${item.column}` : ""}` : "";
  const subtitle = "subtitle" in item && item.subtitle;
  const note = "note" in item && item.note;
  const caption = [item.groupLabel, note, subtitle].filter(Boolean).join(" · ");
  useLayoutEffect(() => {
    frame.current?.querySelector("[data-file-point]")?.scrollIntoView?.({ block: "center", inline: "center" });
  }, [location]);
  const imageEdit = item.kind === "image" ? item.edit : undefined;
  const zoomable = (item.kind === "image" || item.kind === "video") && !broken && !editing;
  const { stageRef, planeRef } = zoom;
  const setFrame = useCallback((node: HTMLDivElement | null) => { frame.current = node; stageRef(node); }, [stageRef]);
  return <>
    <header className="media-viewer-header">
      <div className="media-viewer-meta" aria-live="polite">
        <span className="media-viewer-kind">{badge(item, t)}</span>
        <div>
          <strong title={item.title}>{item.title}</strong>
          {path && path + location !== item.title && <span title={path + location}>{path}{location}</span>}
        </div>
      </div>
      <div className="media-viewer-actions">
        {item.kind === "image" && !broken && !editing && item.action}
        {imageEdit && !broken && !editing && (
          <button
            type="button"
            className="media-viewer-edit"
            disabled={imageEdit.disabled}
            aria-label={imageEdit.label}
            title={imageEdit.label}
            onClick={onStartEdit}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.2 2.6 13.4 6.8 6.2 14H2.8v-3.4z" />
              <path d="M8 3.8 12.2 8" />
            </svg>
            <span>{imageEdit.buttonText ?? t("viewer.edit")}</span>
          </button>
        )}
        {recording && !broken && <button type="button" onClick={() => setPlaying(!playing)}>{t(playing ? "viewer.stop" : "viewer.play")}</button>}
        {zoomable && <ZoomControls zoom={zoom} language={language} />}
        {text !== null && <CopyButton value={text} label="viewer.copy" t={t} />}
        {path && !editing && <CopyButton value={path} label="viewer.copyPath" t={t} />}
        {"downloadUrl" in item && item.downloadUrl && !editing && <a href={item.downloadUrl} download={item.downloadName ?? path?.split(/[\\/]/).at(-1) ?? item.title} aria-label={t("viewer.download")} title={t("viewer.download")}>
          <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 2v11m-5-5 5 5 5-5M3 17h14" /></svg>
        </a>}
        <button type="button" className="media-viewer-close" onClick={close} title={`${t("common.close")} (Esc)`} aria-label={t("common.close")}>
          <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m4 4 12 12M16 4 4 16" /></svg>
        </button>
      </div>
    </header>
    <div ref={setFrame} className="media-viewer-frame" onClick={onBackdropClick}>
      {editing && imageEdit && editorContext ? (
        imageEdit.renderEditor(editorContext)
      ) : (
        <>
          {zoomable && (
            <div ref={planeRef} className="media-viewer-plane" onClick={onBackdropClick}>
              {item.kind === "image" ? (
                <img
                  className="media-viewer-image"
                  src={recording && !playing ? recording : item.src}
                  alt={item.title}
                  draggable={false}
                  onError={() => {
                    setBroken(true);
                    item.onError?.();
                  }}
                />
              ) : (
                <video
                  ref={setVideo}
                  className="media-viewer-image"
                  src={item.src}
                  playsInline
                  preload="metadata"
                  aria-label={item.title}
                  onClick={() => toggleVideo(video)}
                  onError={() => setBroken(true)}
                />
              )}
            </div>
          )}
          {item.kind === "text" && <div className="media-viewer-text" tabIndex={0}>{item.renderContent ? item.renderContent(setLoadedText) : <pre>{source(item.text ?? "", item.line, item.column)}</pre>}</div>}
          {item.kind === "external" && <div className="media-viewer-external">{item.renderBody ? item.renderBody() : item.title}</div>}
          {(broken || item.kind === "error") && <p role="alert">{item.kind === "error" ? item.message : t(item.kind === "video" ? "viewer.brokenVideo" : "viewer.broken")}</p>}
        </>
      )}
    </div>
    {confirmBar ?? (!editing && (caption || item.kind === "video") ? <div className="media-viewer-below">
      {item.kind === "video" && !broken && <VideoControls video={video} language={language} />}
      {caption && <div className="media-viewer-caption" title={caption}>{caption}</div>}
    </div> : null)}
  </>;
}

const FLICK = 0.4;
const EDGE = 0.25;

/**
 * 모바일에서 맞춤 크기의 화면을 미는 손짓. 좌우는 이전·다음, 아래는 닫기다.
 * 칸의 `translate` 만 움직여 확대가 쓰는 `transform` 과 섞이지 않는다. 축소가 덜 끝나도 밀 수 있다.
 */
class ViewerSwipe implements Swipe {
  private x = 0;
  private y = 0;
  private frame = 0;
  private axis: "x" | "y" | null = null;
  /** 넘어가거나 닫히는 중. 끝날 때까지 새 손짓을 받지 않는다. */
  private leaving = false;
  /** 새 화면이 들어올 쪽. */
  private entering: -1 | 0 | 1 = 0;
  private trail: { readonly at: number; readonly x: number; readonly y: number }[] = [];

  constructor(private readonly root: () => HTMLElement | null, private readonly close: () => void) {}

  readonly start = (dx: number, dy: number): void => {
    if (this.leaving) return;
    this.axis = Math.abs(dx) > Math.abs(dy) ? "x" : dy > 0 ? "y" : null;
    this.trail = [];
    if (this.axis) this.stop();
  };

  readonly move = (dx: number, dy: number, at: number): void => {
    if (this.leaving || !this.axis) return;
    const last = this.trail.at(-1) ?? { x: 0, y: 0 };
    this.trail = [...this.trail.filter((point) => at - point.at < 100), { at, x: last.x + dx, y: last.y + dy }];
    if (this.axis === "x") {
      const next = this.x + dx;
      this.paint(this.x + dx * (next && !this.neighbor(next > 0 ? -1 : 1) ? EDGE : 1), this.y);
    } else this.paint(this.x, Math.max(0, this.y + dy));
  };

  readonly end = (released: boolean, at: number): void => {
    const { axis, trail } = this;
    if (this.leaving || !axis) return;
    this.axis = null;
    const [first] = trail;
    const last = trail.at(-1);
    // 멈췄다가 놓으면 튕긴 것이 아니다.
    const speed = first && last && last.at > first.at && at - last.at < 80 ? (last[axis] - first[axis]) / (last.at - first.at) : 0;
    const { width, height } = this.size();
    // 방향은 이번에 민 쪽이다. 앞 화면이 아직 들어오는 중이면 자리와 방향이 반대일 수 있다.
    const way = Math.sign(last?.[axis] ?? 0);
    const passed = speed * way > FLICK
      || this[axis] * way > (axis === "x" ? width * 0.28 : Math.min(160, height * 0.22)) && speed * way > -FLICK / 4;
    if (released && passed && axis === "y" && way > 0) {
      this.leaving = true;
      this.close();
      this.run(this.x, this.y + 160, 140);
      return;
    }
    const direction = way > 0 ? -1 : 1;
    if (released && passed && axis === "x" && this.neighbor(direction)) {
      const target = -direction * width;
      this.leaving = true;
      this.run(target, 0, Math.min(150, Math.max(70, Math.abs(target - this.x) / Math.max(1, Math.abs(speed)))), () => {
        this.leaving = false;
        this.entering = direction;
        const index = getUnifiedViewerState()?.activeIndex ?? 0;
        selectUnifiedViewerIndex(index + direction);
        // 그사이 목록이 줄어 갈 곳이 없으면 돌아온다.
        if (getUnifiedViewerState()?.activeIndex === index) { this.entering = 0; this.run(0, 0, 220); }
      });
      return;
    }
    this.run(0, 0, 220);
  };

  /** 화면이 바뀐 직후, 그리기 전에 부른다. 밀어서 바뀌었으면 반대쪽에서 들어오고 아니면 제자리다. */
  readonly settle = (): void => {
    const from = this.entering;
    this.stop();
    this.entering = 0;
    this.leaving = false;
    this.axis = null;
    this.paint(from && !reducedMotion() ? from * this.size().width : 0, 0);
    if (this.x) this.run(0, 0, 240);
  };

  readonly stop = (): void => { cancelAnimationFrame(this.frame); this.frame = 0; };

  private neighbor(direction: -1 | 1): boolean {
    const state = getUnifiedViewerState();
    return state?.items[state.activeIndex + direction] !== undefined;
  }

  private size() { return { width: this.root()?.clientWidth || 1, height: this.root()?.clientHeight || 1 }; }

  private run(x: number, y: number, ms: number, done?: () => void): void {
    this.stop();
    const from = { x: this.x, y: this.y };
    if (reducedMotion() || (from.x === x && from.y === y)) { this.paint(x, y); done?.(); return; }
    const began = performance.now();
    const tick = (now: number) => {
      const part = Math.min(1, Math.max(0, now - began) / ms);
      const eased = 1 - (1 - part) ** 3;
      this.frame = part < 1 ? requestAnimationFrame(tick) : 0;
      this.paint(from.x + (x - from.x) * eased, from.y + (y - from.y) * eased);
      if (part === 1) done?.();
    };
    this.frame = requestAnimationFrame(tick);
  }

  private paint(x: number, y: number): void {
    this.x = x;
    this.y = y;
    const root = this.root();
    const frame = root?.querySelector<HTMLElement>(".media-viewer-frame");
    if (!root || !frame) return;
    frame.style.translate = x || y ? `${x}px ${y}px` : "";
    if (y) root.style.setProperty("--viewer-pull", String(Math.min(1, y / 320)));
    else root.style.removeProperty("--viewer-pull");
    root.toggleAttribute("data-swiping", Boolean(x || y));
  }
}

/** 글처럼 확대하지 않는 화면은 옆으로만 넘긴다. 세로 스크롤과, 옆으로 스크롤되는 글은 브라우저에 남긴다. */
function swipeUnzoomable(frame: HTMLElement, swipe: Swipe): () => void {
  let from: { readonly x: number; readonly y: number } | null = null;
  let last = { x: 0, y: 0 };
  let swiping = false;
  const scrollsSideways = (target: EventTarget | null) => {
    for (let node = target as Element | null; node && node !== frame.parentElement; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  };
  const finish = (released: boolean, at: number) => {
    from = null;
    if (!swiping) return;
    swiping = false;
    swipe.end(released, at);
  };
  const onStart = (event: TouchEvent) => {
    finish(false, event.timeStamp);
    const [touch] = event.touches;
    if (event.touches.length !== 1 || !touch || frame.querySelector(":scope > .media-viewer-plane") || scrollsSideways(event.target)) return;
    from = last = { x: touch.clientX, y: touch.clientY };
  };
  const onMove = (event: TouchEvent) => {
    const [touch] = event.touches;
    if (!from || !touch) return;
    const next = { x: touch.clientX, y: touch.clientY };
    if (!swiping) {
      const dx = next.x - from.x;
      const dy = next.y - from.y;
      if (Math.hypot(dx, dy) < 8) return;
      // 글을 고르는 중이거나 세로로 움직이면 이번 손짓은 끝까지 넘기지 않는다.
      if (Math.abs(dx) < Math.abs(dy) * 1.5 || !event.cancelable || !window.getSelection()?.isCollapsed) { from = null; return; }
      swiping = true;
      swipe.start(dx, 0);
    }
    event.preventDefault();
    swipe.move(next.x - last.x, 0, event.timeStamp);
    last = next;
  };
  const onEnd = (event: TouchEvent) => finish(event.type === "touchend", event.timeStamp);
  frame.addEventListener("touchstart", onStart, { passive: true });
  frame.addEventListener("touchmove", onMove, { passive: false });
  frame.addEventListener("touchend", onEnd);
  frame.addEventListener("touchcancel", onEnd);
  return () => {
    frame.removeEventListener("touchstart", onStart);
    frame.removeEventListener("touchmove", onMove);
    frame.removeEventListener("touchend", onEnd);
    frame.removeEventListener("touchcancel", onEnd);
  };
}

/** 확대 중에는 넘기지 않는다. 끌거나 누르다가 다른 파일로 넘어가면 보던 곳을 잃는다. */
function ViewerNavigation({ items, activeIndex, locked, t }: Pick<UnifiedViewerState, "items" | "activeIndex"> & { locked: boolean; t: T }) {
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { current.current?.scrollIntoView?.({ block: "nearest", inline: "center" }); }, [activeIndex]);
  return <>
    <button type="button" className="media-viewer-step is-prev" aria-label={t("viewer.previous")} disabled={locked || activeIndex === 0} onClick={() => selectUnifiedViewerIndex(activeIndex - 1)}><ChevronGlyph direction="left" /></button>
    <button type="button" className="media-viewer-step is-next" aria-label={t("viewer.next")} disabled={locked || activeIndex === items.length - 1} onClick={() => selectUnifiedViewerIndex(activeIndex + 1)}><ChevronGlyph direction="right" /></button>
    <footer className="media-viewer-footer">
      <nav inert={locked}>{items.map((item, index) => {
        const label = [item.groupLabel, item.title].filter(Boolean).join(" · ");
        return <button type="button" key={item.id} ref={index === activeIndex ? current : null} title={label} aria-label={label} aria-current={index === activeIndex} onClick={() => selectUnifiedViewerIndex(index)}>
          {item.kind === "image" ? <img loading="lazy" src={item.thumbSrc ?? item.src} alt="" draggable={false} /> : badge(item, t)}
        </button>;
      })}</nav>
      <span role="status">{t("viewer.position", { count: items.length, index: activeIndex + 1 })}</span>
    </footer>
  </>;
}

function Viewer({ state, layerId, language, mobile, t }: { state: UnifiedViewerState; layerId: string; language: ConsoleLocale; mobile: boolean; t: T }) {
  const root = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  /** 옆 칸이나 플로우 팝업 안에 섰다. 나머지 화면을 막지 않는다. */
  const seated = state.seat != null;
  const opener = useRef(state.opener);
  opener.current = state.opener;
  const { items, activeIndex } = state;
  const item = items[activeIndex];
  const multi = items.length > 1;
  const contentKey = item ? (item.kind === "image" && state.context !== "chat-file" ? `${item.id}\0${item.src}` : item.id) : "";
  const canEdit = item?.kind === "image" && item.edit !== undefined;

  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const editorHandleRef = useRef<UnifiedViewerEditorHandle | null>(null);
  const pointerDownTargetRef = useRef<EventTarget | null>(null);

  const editing = canEdit && editingKey === contentKey;
  const closeRef = useRef(() => {});
  const [swipe] = useState(() => new ViewerSwipe(() => root.current, () => closeRef.current()));
  const zoom = useZoom(true, mobile ? swipe : undefined);

  const exitEdit = useCallback(() => {
    setEditingKey(null);
    setDirty(false);
    setBusy(false);
    setConfirmLeave(false);
    editorHandleRef.current = null;
  }, []);

  const requestLeaveEdit = useCallback(() => {
    if (busy) return;
    if (dirty) {
      setConfirmLeave(true);
      return;
    }
    exitEdit();
  }, [busy, dirty, exitEdit]);

  const registerHandle = useCallback((handle: UnifiedViewerEditorHandle | null) => {
    editorHandleRef.current = handle;
  }, []);

  useLayoutEffect(() => {
    if (!editing) {
      if (editingKey !== null) setEditingKey(null);
      setDirty(false);
      setBusy(false);
      setConfirmLeave(false);
      editorHandleRef.current = null;
    }
  }, [editing, editingKey, contentKey]);

  useEffect(() => {
    if (confirmLeave) keepRef.current?.focus({ preventScroll: true });
  }, [confirmLeave]);

  // A replacement request may arrive during the outgoing animation.
  useLayoutEffect(() => {
    if (root.current) delete root.current.dataset.leaving;
  }, [state.onClose, state.renderSource]);

  useLayoutEffect(() => {
    if (!mobile) return;
    swipe.settle();
    const frame = root.current?.querySelector<HTMLElement>(".media-viewer-frame");
    // 편집 중에 옆으로 긋는 것은 그리기다. 넘기면 그리던 것이 사라진다.
    const release = frame && !editing && swipeUnzoomable(frame, swipe);
    return () => { if (release) release(); swipe.stop(); };
  }, [mobile, swipe, contentKey, editing, state.onClose, state.renderSource]);

  const close = useCallback(() => {
    const node = root.current;
    if (!node || node.dataset.leaving) return;
    node.dataset.leaving = "true";
    const animation = node.getAnimations?.()[0];
    if (!animation) return closeUnifiedViewer();
    const finish = () => { if (root.current === node && node.dataset.leaving) closeUnifiedViewer(); };
    void animation.finished.then(finish, finish);
  }, []);
  closeRef.current = close;

  const handleMobileBackRef = useRef<() => boolean>(() => {
    closeUnifiedViewer();
    return true;
  });
  handleMobileBackRef.current = () => {
    if (editing) {
      const win = root.current?.ownerDocument.defaultView;
      const escEvent = win?.KeyboardEvent ? new win.KeyboardEvent("keydown", { key: "Escape" }) : null;
      if (escEvent && editorHandleRef.current?.handleKeyDown?.(escEvent)) {
        return false;
      }
      if (confirmLeave) {
        setConfirmLeave(false);
        return false;
      }
      requestLeaveEdit();
      return false;
    }
    // 확대해 끌다가 화면 끝을 밀어 닫히지 않게, 뒤로 가기는 먼저 맞춤으로 돌아온다.
    if (zoom.zoomed) {
      zoom.reset();
      return false;
    }
    closeUnifiedViewer();
    return true;
  };

  useEffect(() => {
    if (!mobile) return;
    let historyId: number | null = null;
    const registerHistory = () => {
      historyId = pushOverlayHistory(() => {
        historyId = null;
        const closed = handleMobileBackRef.current();
        if (!closed) registerHistory();
      });
    };
    registerHistory();
    const release = pushBackLayer(() => {
      handleMobileBackRef.current();
    });
    return () => {
      release();
      if (historyId !== null) releaseOverlayHistory(historyId);
    };
  }, [mobile]);

  const dismiss = (event: globalThis.KeyboardEvent | null): void => {
    if (editing) {
      if (event && editorHandleRef.current?.handleKeyDown?.(event)) return;
      if (confirmLeave) {
        setConfirmLeave(false);
        return;
      }
      requestLeaveEdit();
      return;
    }
    close();
  };
  usePopupDismiss({
    open: !seated, layerId, surfaceRef: root, outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "blur") {
        closeUnifiedViewer();
        return;
      }
      dismiss(reason === "escape" ? event as globalThis.KeyboardEvent : null);
    },
  });
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  // 제자리에 선 것은 거기에 초점이 있을 때만 Esc를 듣는다. 칸과 팝업보다 먼저 물러난다.
  useEffect(() => {
    const node = root.current;
    if (!seated || !node) return;
    const { opener: from } = state;
    node.focus({ preventScroll: true });
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || !node.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      dismissRef.current(event);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (node.contains(document.activeElement) && from?.isConnected) from.focus({ preventScroll: true });
    };
  }, [seated]);
  usePopupFocus({ open: !seated, layerId, containerRef: root, initialFocusRef: root, returnFocusRef: opener, trapTab: true });

  useLayoutEffect(() => {
    if (editing || confirmLeave) return;
    const node = root.current;
    if (!node) return;
    const active = node.ownerDocument.activeElement;
    // 글은 열자마자 방향키로 읽는다. 좌우 화살표는 그대로 이전·다음으로 올라간다.
    const reader = node.querySelector<HTMLElement>(".media-viewer-text");
    if (!node.contains(active) || active?.matches(":disabled") || (reader && active === node)) (reader ?? node).focus({ preventScroll: true });
  }, [item?.id, editing, confirmLeave, zoom.zoomed]);

  useEffect(() => {
    if (!editing) return;
    const ownerDoc = root.current?.ownerDocument ?? document;
    const onDocKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" || event.defaultPrevented || event.isComposing) return;
      if (editorHandleRef.current?.handleKeyDown?.(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    ownerDoc.addEventListener("keydown", onDocKeyDown, true);
    return () => ownerDoc.removeEventListener("keydown", onDocKeyDown, true);
  }, [editing]);

  const handleBackdropClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    const downTarget = pointerDownTargetRef.current;
    pointerDownTargetRef.current = null;
    if (event.target !== event.currentTarget) return;
    if (downTarget !== null && downTarget !== event.currentTarget) return;
    if (editing) {
      requestLeaveEdit();
      return;
    }
    if (!zoom.zoomed) close();
  }, [close, editing, requestLeaveEdit, zoom.zoomed]);

  const startEdit = useCallback(() => {
    if (!canEdit || !contentKey) return;
    setDirty(false);
    setBusy(false);
    setConfirmLeave(false);
    setEditingKey(contentKey);
  }, [canEdit, contentKey]);

  const editorContext = useMemo<UnifiedViewerImageEditorContext | null>(() => {
    if (!editing || !item || item.kind !== "image") return null;
    return {
      item,
      language,
      dirty,
      setDirty,
      busy,
      setBusy,
      exitEdit,
      requestExitEdit: requestLeaveEdit,
      registerHandle,
    };
  }, [busy, dirty, editing, exitEdit, item, language, registerHandle, requestLeaveEdit]);

  function navigate(event: KeyboardEvent) {
    if (editing || busy || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.target as Element).closest('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === " " && item?.kind === "video" && !(event.target as Element).closest("button, a")) {
      event.preventDefault(); event.stopPropagation();
      toggleVideo(root.current?.querySelector("video") ?? null);
      return;
    }
    if (zoom.handleKey(event.key)) {
      event.preventDefault(); event.stopPropagation();
      return;
    }
    if (!multi || event.shiftKey || event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault(); event.stopPropagation();
    selectUnifiedViewerIndex(activeIndex + (event.key === "ArrowLeft" ? -1 : 1));
  }

  const confirmCopy = editing && confirmLeave && item?.kind === "image" ? item.edit?.confirm : null;
  const confirmBar = confirmCopy ? (
    <div className="media-viewer-confirm" role="alert">
      <span>{confirmCopy.message}</span>
      <button type="button" onClick={exitEdit}>{confirmCopy.discardLabel}</button>
      <button ref={keepRef} type="button" className="is-primary" onClick={() => setConfirmLeave(false)}>{confirmCopy.keepLabel}</button>
    </div>
  ) : null;

  return (
    <div
      className="media-viewer"
      data-context={state.context}
      data-multiple={multi}
      data-editing={editing ? "true" : undefined}
      data-zoomed={zoom.zoomed ? "true" : undefined}
      ref={root}
      tabIndex={-1}
      data-seated={seated || undefined}
      role={seated ? "region" : "dialog"}
      aria-modal={seated ? undefined : "true"}
      aria-label={state.heading ?? item?.title ?? t("viewer.file")}
      onKeyDown={navigate}
      onPointerDownCapture={(event) => { pointerDownTargetRef.current = event.target; }}
      onClick={handleBackdropClick}
    >
      {item && (
        <ViewerContent
          key={contentKey}
          item={item}
          t={t}
          language={language}
          zoom={zoom}
          close={editing ? requestLeaveEdit : close}
          editing={editing}
          onStartEdit={startEdit}
          onBackdropClick={handleBackdropClick}
          editorContext={editorContext}
          confirmBar={confirmBar}
        />
      )}
      {multi && !editing && <ViewerNavigation items={items} activeIndex={activeIndex} locked={zoom.zoomed} t={t} />}
    </div>
  );
}

export function UnifiedMediaViewerHost({ language = "en", mobile = false }: { language?: ConsoleLocale; mobile?: boolean }) {
  const state = useSyncExternalStore(subscribeUnifiedViewer, getUnifiedViewerState, () => null);
  const layerId = usePopupLayerId();
  if (!state) return null;
  const viewer = <Viewer state={state} layerId={layerId} language={language} mobile={mobile} t={getT(language)} />;
  return <>
    {state.renderSource?.(language)}
    {state.seat ? createPortal(viewer, state.seat) : <PopupPortal mode="modal" blocking layerId={layerId}>{viewer}</PopupPortal>}
  </>;
}
