/**
 * Interactive standalone preview workbench mounting `mountBrowserChrome(host, deps)`
 * without Electron main or bridge wiring.
 *
 * Supports query params for automated baseline side-by-side captures:
 *   ?bare=1&mode=managed|remote-control|view-only&layout=vertical-collapsed|vertical-pinned|horizontal
 *   &scenario=active|agent-locked|empty|unavailable-shared|disconnected
 *   &surface=pane|window&theme=dark|light&lang=ko|en&platform=darwin|win32
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import type {
  ChromeBridgeActionKey,
  ChromeBridgeClient,
  ChromeLang,
  ChromeSnapshot,
  ChromeSurfaceMode,
} from "../../../bridge/chrome.js";
import { mountBrowserChrome } from "../mount.js";
import type { ChromePopoverRequest, RemoteFramePacket } from "../types.js";
import {
  buildPreviewRemoteFrame,
  buildPreviewSnapshot,
  type PreviewMode,
  type PreviewOptions,
  type PreviewScenario,
  type PreviewTabLayout,
} from "./fixtures.js";
import "./preview.css";

function readInitialParams(): {
  readonly bare: boolean;
  readonly theme: "dark" | "light";
  readonly options: PreviewOptions;
} {
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const value = params.get(key);
    return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  };
  return {
    bare: params.get("bare") === "1",
    theme: pick("theme", ["dark", "light"] as const, "dark"),
    options: {
      mode: pick("mode", ["managed", "remote-control", "view-only"] as const, "managed"),
      layout: pick("layout", ["vertical-collapsed", "vertical-pinned", "horizontal"] as const, "vertical-collapsed"),
      scenario: pick(
        "scenario",
        ["active", "agent-locked", "empty", "unavailable-shared", "disconnected"] as const,
        "active",
      ),
      surfaceMode: pick("surface", ["pane", "window"] as const, "pane"),
      lang: pick("lang", ["ko", "en"] as const, "ko"),
      platform: pick("platform", ["darwin", "win32"] as const, "darwin"),
      spaceId: "default",
      activeTabId: "tab-1",
    },
  };
}

export function ChromePreviewApp(): ReactElement {
  const initial = useMemo(() => readInitialParams(), []);
  const [theme, setTheme] = useState<"dark" | "light">(initial.theme);
  const [options, setOptions] = useState<PreviewOptions>(initial.options);
  const [log, setLog] = useState<readonly string[]>([]);
  const [popover, setPopover] = useState<ChromePopoverRequest | null>(null);
  const [pageRect, setPageRect] = useState<{ width: number; height: number } | null>(null);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const snapshotRef = useRef<ChromeSnapshot>(buildPreviewSnapshot(options));
  const snapshotListenersRef = useRef(new Set<() => void>());
  const frameListenersRef = useRef(new Set<(frame: RemoteFramePacket | null) => void>());
  const pageAreaObserverRef = useRef<ResizeObserver | null>(null);

  const snapshot = useMemo(() => buildPreviewSnapshot(options), [options]);
  const framePacket = useMemo(() => buildPreviewRemoteFrame(snapshot), [snapshot]);

  // Sync theme attribute on root html for `chrome.css` light/dark selectors.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.viewMode = "desktop";
  }, [theme]);

  // Push updated snapshots and remote frame packets into the mounted `mountBrowserChrome` root.
  useEffect(() => {
    snapshotRef.current = snapshot;
    for (const listener of snapshotListenersRef.current) listener();
    for (const listener of frameListenersRef.current) listener(framePacket);
  }, [snapshot, framePacket]);

  // Mount the real `mountBrowserChrome` root once into `hostRef`.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const record = (name: string, args: unknown): void => {
      const line = `${name} ${JSON.stringify(args)}`;
      setLog((prev) => [line, ...prev.slice(0, 29)]);
    };

    const mockCall = (key: ChromeBridgeActionKey) => async (args: unknown): Promise<unknown> => {
      record(`chrome.${key}`, args);
      if (key === "setStripPrefs") {
        const patch = args as { pinned?: boolean; orientation?: "vertical" | "horizontal" };
        setOptions((prev) => {
          const nextLayout: PreviewTabLayout =
            patch.orientation === "horizontal"
              ? "horizontal"
              : patch.orientation === "vertical"
                ? "vertical-collapsed"
                : patch.pinned === true
                  ? "vertical-pinned"
                  : patch.pinned === false
                    ? "vertical-collapsed"
                    : prev.layout;
          return { ...prev, layout: nextLayout };
        });
      } else if (key === "selectTab") {
        const { tabId } = args as { tabId: string };
        setOptions((prev) => ({ ...prev, activeTabId: tabId }));
      } else if (key === "selectSpace") {
        const { spaceId } = args as { spaceId: string };
        setOptions((prev) => ({ ...prev, spaceId }));
      } else if (key === "detach") {
        setOptions((prev) => ({ ...prev, surfaceMode: "window" }));
      } else if (key === "reattach") {
        setOptions((prev) => ({ ...prev, surfaceMode: "pane" }));
      } else if (key === "suggest") {
        return { suggestions: [], settings: null };
      } else if (key === "listImportSources") {
        return { available: false, reason: "no_profiles", profiles: [] };
      } else if (key === "deliverAttachment") {
        return { delivered: true };
      } else if (key === "captureScreenshot" || key === "setSuggestEnabled" || key === "importChromeProfile") {
        return null;
      }
      return undefined;
    };

    const actions = {
      navigate: mockCall("navigate"),
      newTab: mockCall("newTab"),
      selectTab: mockCall("selectTab"),
      closeTab: mockCall("closeTab"),
      selectSpace: mockCall("selectSpace"),
      setStripPrefs: mockCall("setStripPrefs"),
      detach: mockCall("detach"),
      reattach: mockCall("reattach"),
      requestHide: mockCall("requestHide"),
      openExternal: mockCall("openExternal"),
      setDraft: mockCall("setDraft"),
      suggest: mockCall("suggest"),
      setSuggestEnabled: mockCall("setSuggestEnabled"),
      captureScreenshot: mockCall("captureScreenshot"),
      annotateInspect: mockCall("annotateInspect"),
      deliverAttachment: mockCall("deliverAttachment"),
      setViewport: mockCall("setViewport"),
      setViewerQuality: mockCall("setViewerQuality"),
      setProfile: mockCall("setProfile"),
      setDefaultProfile: mockCall("setDefaultProfile"),
      listImportSources: mockCall("listImportSources"),
      importChromeProfile: mockCall("importChromeProfile"),
      clearProfile: mockCall("clearProfile"),
      answerPageDialog: mockCall("answerPageDialog"),
      setControl: mockCall("setControl"),
      sendRemoteInput: mockCall("sendRemoteInput"),
      answerSelectPopup: mockCall("answerSelectPopup"),
      answerPermission: mockCall("answerPermission"),
      openFileChooser: mockCall("openFileChooser"),
      cancelFileChooser: mockCall("cancelFileChooser"),
      pickPassword: mockCall("pickPassword"),
      answerPasswordPrompt: mockCall("answerPasswordPrompt"),
      setPasswordRevealRect: mockCall("setPasswordRevealRect"),
    } as unknown as ChromeBridgeClient;

    const handle = mountBrowserChrome(host, {
      getSnapshot: () => snapshotRef.current,
      subscribe: (listener) => {
        snapshotListenersRef.current.add(listener);
        return () => {
          snapshotListenersRef.current.delete(listener);
        };
      },
      actions,
      popups: null,
      remoteFrames: {
        getCurrent: () => buildPreviewRemoteFrame(snapshotRef.current),
        subscribe: (listener) => {
          frameListenersRef.current.add(listener);
          return () => {
            frameListenersRef.current.delete(listener);
          };
        },
      },
      onPopoverChange: (next) => setPopover(next),
      onPageAreaElement: (element) => {
        pageAreaObserverRef.current?.disconnect();
        pageAreaObserverRef.current = null;
        if (!element) {
          setPageRect(null);
          return;
        }
        const update = (): void => {
          const box = element.getBoundingClientRect();
          setPageRect({ width: Math.round(box.width), height: Math.round(box.height) });
        };
        update();
        if (typeof ResizeObserver === "function") {
          const observer = new ResizeObserver(update);
          observer.observe(element);
          pageAreaObserverRef.current = observer;
        }
      },
    });

    return () => {
      pageAreaObserverRef.current?.disconnect();
      pageAreaObserverRef.current = null;
      handle.unmount();
    };
  }, []);

  return (
    <div className="fc-preview-shell">
      {!initial.bare && (
        <div className="fc-preview-controls">
          <label>
            Mode
            <select
              value={options.mode}
              onChange={(event) => setOptions((prev) => ({ ...prev, mode: event.currentTarget.value as PreviewMode }))}
            >
              <option value="managed">Managed (Native)</option>
              <option value="remote-control">Remote Control</option>
              <option value="view-only">View Only</option>
            </select>
          </label>

          <label>
            Tabs
            <select
              value={options.layout}
              onChange={(event) =>
                setOptions((prev) => ({ ...prev, layout: event.currentTarget.value as PreviewTabLayout }))
              }
            >
              <option value="vertical-collapsed">Vertical (Collapsed)</option>
              <option value="vertical-pinned">Vertical (Pinned)</option>
              <option value="horizontal">Horizontal</option>
            </select>
          </label>

          <label>
            Scenario
            <select
              value={options.scenario}
              onChange={(event) =>
                setOptions((prev) => ({ ...prev, scenario: event.currentTarget.value as PreviewScenario }))
              }
            >
              <option value="active">Active Tab</option>
              <option value="agent-locked">Agent Control Locked</option>
              <option value="empty">Empty Space</option>
              <option value="unavailable-shared">Unavailable (Shared)</option>
              <option value="disconnected">Remote Disconnected</option>
            </select>
          </label>

          <label>
            Surface
            <select
              value={options.surfaceMode}
              onChange={(event) =>
                setOptions((prev) => ({ ...prev, surfaceMode: event.currentTarget.value as ChromeSurfaceMode }))
              }
            >
              <option value="pane">Pane</option>
              <option value="window">Detached Window</option>
            </select>
          </label>

          <label>
            Space
            <select
              value={options.spaceId}
              onChange={(event) => setOptions((prev) => ({ ...prev, spaceId: event.currentTarget.value }))}
            >
              <option value="default">Default</option>
              <option value="commodore:alpha">Commodore: Alpha</option>
              <option value="commodore:beta">Commodore: Beta</option>
            </select>
          </label>

          <label>
            Platform
            <select
              value={options.platform}
              onChange={(event) =>
                setOptions((prev) => ({ ...prev, platform: event.currentTarget.value as "darwin" | "win32" }))
              }
            >
              <option value="darwin">macOS</option>
              <option value="win32">Windows</option>
            </select>
          </label>

          <label>
            Theme
            <select value={theme} onChange={(event) => setTheme(event.currentTarget.value as "dark" | "light")}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </label>

          <label>
            Lang
            <select
              value={options.lang}
              onChange={(event) => setOptions((prev) => ({ ...prev, lang: event.currentTarget.value as ChromeLang }))}
            >
              <option value="ko">한국어</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>
      )}

      <div className="fc-preview-main">
        <div ref={hostRef} className="fc-preview-host" />
        {!initial.bare && (
          <aside className="fc-preview-inspector">
            <h3>PageArea Rect</h3>
            <pre className="fc-preview-meta">
              {pageRect ? `${pageRect.width} × ${pageRect.height} CSS px` : "unmounted"}
            </pre>
            <h3>Pending Popover (Mission #22)</h3>
            <pre className="fc-preview-meta">{popover ? JSON.stringify(popover, null, 2) : "none"}</pre>
            <h3>Bridge Calls</h3>
            <ul className="fc-preview-log">
              {log.length === 0 ? <li>No actions emitted yet</li> : log.map((entry, idx) => <li key={idx}>{entry}</li>)}
            </ul>
          </aside>
        )}
      </div>
    </div>
  );
}
