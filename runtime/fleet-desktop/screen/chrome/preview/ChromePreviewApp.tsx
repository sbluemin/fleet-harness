/**
 * Interactive standalone preview workbench mounting Fleet Browser React chrome over an
 * in-document fake `PopupLayerSlot` (`root`, `hold()`, `show()`).
 *
 * Supports query params for automated baseline side-by-side captures (`baseline/macos/README.md`):
 *   ?bare=1&state=chrome-01-default ... chrome-20-detached-window
 *   ?bare=1&state=popup-01-conversation-dock ... popup-06-modal-plugins (1440×799 Console 879 | Pane 560)
 *   &split=1&theme=dark|light&lang=ko|en&platform=darwin|win32
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { PopupLayerProvider, PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import type {
  ChromeBridgeActionKey,
  ChromeBridgeClient,
  ChromeLang,
  ChromeSnapshot,
  ChromeSurfaceMode,
} from "../../../bridge/chrome.js";
import { BrowserChrome } from "../BrowserChrome.js";
import type { ChromeLocalModalRequest, ChromePopoverRequest, PopupLayerSlot, RemoteFramePacket } from "../types.js";
import {
  BASELINE_PRESETS,
  buildPreviewRemoteFrame,
  buildPreviewSnapshot,
  PREVIEW_ANNOTATE_HOVER,
  PREVIEW_REMOTE_FRAME_JPEG,
  PREVIEW_SUGGESTIONS,
  resolveBaselinePreset,
  type PreviewMode,
  type PreviewOptions,
  type PreviewScenario,
  type PreviewTabLayout,
  type SampleScreenPopupId,
} from "./fixtures.js";
import "./preview.css";

interface SamplePopupSpec {
  readonly id: SampleScreenPopupId;
  readonly title: string;
  readonly subtitle: string;
  readonly isModal: boolean;
  readonly rect: { readonly left: number; readonly top: number; readonly width: number };
  readonly items: readonly string[];
}

const SAMPLE_SCREEN_POPUPS: readonly SamplePopupSpec[] = [
  {
    id: "popup-01-conversation-dock",
    title: "앱 메뉴 (#sidebar-emblem-menu)",
    subtitle: "Console 상단에서 열려 브라우저 칸 경계(880px) 위로 겹침",
    isModal: false,
    rect: { left: 740, top: 56, width: 248 },
    items: ["새 사령관 만들기", "원격 Console 연결", "브라우저 칸 토글", "설정"],
  },
  {
    id: "popup-02-quota-summary",
    title: "사용 한도 팝오버 (quota-popover)",
    subtitle: "879px Console 오른쪽 끝에서 열려 페이지 자리 위로 겹침",
    isModal: false,
    rect: { left: 710, top: 56, width: 310 },
    items: ["Claude Max · 42% 남음", "Gemini Pro · 88% 남음", "Codex · 71% 남음"],
  },
  {
    id: "popup-03-composer-settings",
    title: "사령관 모델 설정 (commodore-settings-popover)",
    subtitle: "입력창 위에서 열려 브라우저 레일·페이지 위로 겹침",
    isModal: false,
    rect: { left: 700, top: 510, width: 300 },
    items: ["자동 라우팅", "추론 깊이: 높음", "도구 승인: 표준"],
  },
  {
    id: "popup-04-context-rail",
    title: "컨텍스트 레일 플라이아웃 (context-rail-fly)",
    subtitle: "Console 우측 경계에서 페이지 위로 펼쳐지는 플라이아웃",
    isModal: false,
    rect: { left: 760, top: 140, width: 260 },
    items: ["목표 브리프", "진행 중인 임무 (3)", "최근 변경 파일 (12)"],
  },
  {
    id: "popup-05-conversation-shell",
    title: "목표 프로필 팝오버 (conversation-profile-popover)",
    subtitle: "상단 헤더에서 열려 구분선(879px)을 넘어 표시됨",
    isModal: false,
    rect: { left: 730, top: 64, width: 280 },
    items: ["대전환 데스크톱", "활성 구성원 4명", "증거 폴더 열기"],
  },
  {
    id: "popup-06-modal-plugins",
    title: "플러그인 모달 (aria-modal)",
    subtitle: "1440×799 창 위 모달 시트 (Console + 페이지 위 스크림)",
    isModal: true,
    rect: { left: 480, top: 220, width: 480 },
    items: ["installed: agent-browser", "installed: frontend-design", "installed: project-skills"],
  },
];

function SampleScreenPopup({
  spec,
  onClose,
}: {
  readonly spec: SamplePopupSpec;
  readonly onClose: () => void;
}): ReactElement {
  const layerId = usePopupLayerId();
  const cardRef = useRef<HTMLDivElement | null>(null);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    onDismiss: () => onClose(),
    dismissOnOutsidePointer: !spec.isModal,
    dismissOnEscape: true,
  });

  usePopupFocus({
    open: true,
    layerId,
    containerRef: cardRef,
    autoFocus: true,
    trapTab: true,
  });

  return (
    <PopupPortal open mode="modal" blocking={spec.isModal} layerId={layerId}>
      <div
        className="fc-popup-layer-item is-hold"
        data-fc-popup={spec.id}
        style={{
          zIndex: spec.isModal ? 25 : 15,
          pointerEvents: "auto",
          background: spec.isModal ? "var(--dialog-scrim)" : "transparent",
          backdropFilter: spec.isModal ? "var(--dialog-scrim-backdrop)" : undefined,
        }}
      >
        <div
          ref={cardRef}
          className={spec.isModal ? "fc-dialog" : "fc-sample-popup-card"}
          role={spec.isModal ? "dialog" : "menu"}
          aria-modal={spec.isModal ? "true" : undefined}
          aria-label={spec.title}
          style={{
            position: "fixed",
            left: `${spec.rect.left}px`,
            top: `${spec.rect.top}px`,
            width: `${spec.rect.width}px`,
            pointerEvents: "auto",
          }}
        >
          <div className="fc-sample-popup-title">{spec.title}</div>
          <div className="fc-sample-popup-sub">{spec.subtitle}</div>
          {spec.items.map((item) => (
            <button key={item} className="fc-menu-item" type="button" onClick={onClose}>
              <span className="fc-menu-body">
                <strong>{item}</strong>
              </span>
            </button>
          ))}
          {spec.isModal && (
            <div className="fc-dialog-actions">
              <button className="fc-button is-primary" type="button" onClick={onClose}>
                닫기
              </button>
            </div>
          )}
        </div>
      </div>
    </PopupPortal>
  );
}

function readInitialParams(): {
  readonly bare: boolean;
  readonly theme: "dark" | "light";
  readonly presetId: string;
  readonly splitBaseline: boolean;
  readonly options: PreviewOptions;
} {
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const value = params.get(key);
    return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  };
  const presetParam = params.get("state") ?? params.get("preset");
  const resolved = resolveBaselinePreset(presetParam);

  const baseOptions: PreviewOptions = {
    mode: pick("mode", ["managed", "remote-control", "view-only"] as const, resolved?.options?.mode ?? "managed"),
    layout: pick(
      "layout",
      ["vertical-collapsed", "vertical-pinned", "horizontal"] as const,
      resolved?.options?.layout ?? "vertical-collapsed",
    ),
    scenario: pick(
      "scenario",
      ["active", "agent-locked", "empty", "unavailable-shared", "disconnected"] as const,
      resolved?.options?.scenario ?? "active",
    ),
    surfaceMode: pick("surface", ["pane", "window"] as const, resolved?.options?.surfaceMode ?? "pane"),
    lang: pick("lang", ["ko", "en"] as const, "ko"),
    platform: pick("platform", ["darwin", "win32"] as const, resolved?.options?.platform ?? "darwin"),
    spaceId: resolved?.options?.spaceId ?? "default",
    activeTabId: resolved?.options?.activeTabId ?? "tab-1",
  };

  return {
    bare: params.get("bare") === "1",
    theme: pick("theme", ["dark", "light"] as const, "dark"),
    presetId: resolved?.id ?? "chrome-01-default",
    splitBaseline: params.get("split") === "1" || resolved?.splitBaseline === true,
    options: baseOptions,
  };
}

export function ChromePreviewApp(): ReactElement {
  const initial = useMemo(() => readInitialParams(), []);
  const [theme, setTheme] = useState<"dark" | "light">(initial.theme);
  const [presetId, setPresetId] = useState<string>(initial.presetId);
  const [splitBaseline, setSplitBaseline] = useState<boolean>(initial.splitBaseline);
  const [options, setOptions] = useState<PreviewOptions>(initial.options);
  const [activeScreenPopup, setActiveScreenPopup] = useState<SampleScreenPopupId | null>(
    () => resolveBaselinePreset(initial.presetId)?.screenPopup ?? null,
  );
  const [log, setLog] = useState<readonly string[]>([]);
  const [popover, setPopover] = useState<ChromePopoverRequest | null>(null);
  const [modal, setModal] = useState<ChromeLocalModalRequest | null>(null);
  const [pageRect, setPageRect] = useState<{ width: number; height: number } | null>(null);
  const [leaseCounts, setLeaseCounts] = useState<{ hold: number; show: number }>({ hold: 0, show: 0 });
  const [chromeInstanceKey, setChromeInstanceKey] = useState(0);

  const popupRootNodeRef = useRef<HTMLDivElement | null>(null);
  const popupRootListenersRef = useRef(new Set<() => void>());
  const frameListenersRef = useRef(new Set<(frame: RemoteFramePacket | null) => void>());
  const pageAreaObserverRef = useRef<ResizeObserver | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);

  const activePreset = useMemo(() => resolveBaselinePreset(presetId), [presetId]);

  const snapshot = useMemo<ChromeSnapshot>(() => {
    const base = buildPreviewSnapshot(options);
    return activePreset?.snapshotPatch ? activePreset.snapshotPatch(base) : base;
  }, [options, activePreset]);

  const framePacket = useMemo(() => buildPreviewRemoteFrame(snapshot), [snapshot]);

  // In-document fake PopupLayerSlot matching `@fleet-console/screen/slots` (`root`, `hold()`, `show()`).
  const fakePopupSlot = useMemo<PopupLayerSlot>(() => {
    let hold = 0;
    let show = 0;
    const sync = () => setLeaseCounts({ hold, show });
    return {
      root: {
        get: () => popupRootNodeRef.current,
        subscribe: (listener) => {
          popupRootListenersRef.current.add(listener);
          return () => {
            popupRootListenersRef.current.delete(listener);
          };
        },
      },
      hold() {
        hold += 1;
        sync();
        let released = false;
        return () => {
          if (released) return;
          released = true;
          hold = Math.max(0, hold - 1);
          sync();
        };
      },
      show() {
        show += 1;
        sync();
        let released = false;
        return () => {
          if (released) return;
          released = true;
          show = Math.max(0, show - 1);
          sync();
        };
      },
    };
  }, []);

  const setPopupRootRef = (node: HTMLDivElement | null): void => {
    if (popupRootNodeRef.current === node) return;
    popupRootNodeRef.current = node;
    for (const listener of popupRootListenersRef.current) listener();
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.viewMode = "desktop";
  }, [theme]);

  useEffect(() => {
    for (const listener of frameListenersRef.current) listener(framePacket);
  }, [framePacket]);

  useEffect(() => {
    if (!activePreset?.focusAddressBar) return;
    const timer = setTimeout(() => {
      shellRef.current?.querySelector<HTMLInputElement>(".fc-url-input")?.focus();
    }, 30);
    return () => clearTimeout(timer);
  }, [activePreset, chromeInstanceKey]);

  const actions = useMemo<ChromeBridgeClient>(() => {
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
        return {
          suggestions: PREVIEW_SUGGESTIONS,
          settings: { enabled: true, prompted: true, saving: false, failed: false },
        };
      } else if (key === "setSuggestEnabled") {
        const { enabled } = args as { enabled: boolean };
        return { enabled, prompted: true };
      } else if (key === "listImportSources") {
        return {
          available: true,
          reason: null,
          profiles: [
            { id: "Default", name: "Personal", account: "dev@fleet.dev" },
            { id: "Profile 1", name: "Work", account: "ops@fleet.dev" },
          ],
        };
      } else if (key === "captureScreenshot") {
        return {
          data: PREVIEW_REMOTE_FRAME_JPEG.split(",")[1] ?? "",
          mime: "image/jpeg",
          width: 506,
          height: 747,
        };
      } else if (key === "annotateInspect") {
        return PREVIEW_ANNOTATE_HOVER;
      } else if (key === "deliverAttachment") {
        return { delivered: true };
      }
      return undefined;
    };

    return {
      navigate: mockCall("navigate"),
      newTab: mockCall("newTab"),
      selectTab: mockCall("selectTab"),
      setTabAlias: mockCall("setTabAlias"),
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
      setViewportPan: mockCall("setViewportPan"),
      sendViewportPanInput: mockCall("sendViewportPanInput"),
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
      openRemoteFrames: mockCall("openRemoteFrames"),
    } as unknown as ChromeBridgeClient;
  }, []);

  const remoteFrames = useMemo(
    () => ({
      getCurrent: () => framePacket,
      subscribe: (listener: (frame: RemoteFramePacket | null) => void) => {
        frameListenersRef.current.add(listener);
        return () => {
          frameListenersRef.current.delete(listener);
        };
      },
    }),
    [framePacket],
  );

  const handlePageAreaElement = (element: HTMLElement | null): void => {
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
  };

  const applyPreset = (nextId: string): void => {
    const resolved = resolveBaselinePreset(nextId);
    setPresetId(nextId);
    setPopover(resolved?.initialPopover ?? null);
    setModal(resolved?.initialModal ?? null);
    setActiveScreenPopup(resolved?.screenPopup ?? null);
    if (resolved) {
      if (resolved.splitBaseline !== undefined) setSplitBaseline(resolved.splitBaseline);
      setOptions((prev) => ({
        mode: resolved.options?.mode ?? "managed",
        layout: resolved.options?.layout ?? "vertical-collapsed",
        scenario: resolved.options?.scenario ?? "active",
        surfaceMode: resolved.options?.surfaceMode ?? "pane",
        lang: prev.lang,
        platform: resolved.options?.platform ?? prev.platform,
        spaceId: resolved.options?.spaceId ?? "default",
        activeTabId: resolved.options?.activeTabId ?? "tab-1",
      }));
    }
    setChromeInstanceKey((prev) => prev + 1);
  };

  const chromeElement = (
    <BrowserChrome
      key={chromeInstanceKey}
      state={snapshot}
      actions={actions}
      popups={fakePopupSlot}
      onPageAreaElement={handlePageAreaElement}
      remoteFrames={remoteFrames}
      onPopoverChange={setPopover}
      onModalChange={setModal}
      initialPopover={activePreset?.initialPopover ?? null}
      initialModal={activePreset?.initialModal ?? null}
      initialSuggestions={activePreset?.initialSuggestions}
      previewPromptDialog={activePreset?.previewPromptDialog ?? null}
      initialAnnotateMarks={activePreset?.initialAnnotateMarks}
      initialAnnotateHover={activePreset?.initialAnnotateHover ?? null}
    />
  );

  const activePopupSpec = SAMPLE_SCREEN_POPUPS.find((item) => item.id === activeScreenPopup) ?? null;

  return (
    <PopupLayerProvider slot={fakePopupSlot} screenRoot={shellRef.current}>
      <div ref={shellRef} className="fc-preview-shell">
        {!initial.bare && (
          <div className="fc-preview-controls">
            <label>
              Baseline Preset
              <select value={presetId} onChange={(event) => applyPreset(event.currentTarget.value)}>
                {BASELINE_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </label>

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

            <button
              type="button"
              onClick={() => setSplitBaseline((prev) => !prev)}
            >
              {splitBaseline ? "1440×799 Split: ON" : "1440×799 Split: OFF"}
            </button>
          </div>
        )}

        <div className="fc-preview-main">
          <div className={`fc-preview-stage-wrap${splitBaseline ? " is-split-baseline" : ""}`}>
            {splitBaseline ? (
              <div className="fc-preview-split-frame">
                <section className="fc-preview-console-pane" aria-label="Console 879px">
                  <header className="fc-preview-console-band">
                    <strong>Fleet Console (879px baseline)</strong>
                    <div className="fc-preview-console-triggers">
                      {SAMPLE_SCREEN_POPUPS.map((spec, idx) => (
                        <button
                          key={spec.id}
                          type="button"
                          className={`fc-preview-console-btn${activeScreenPopup === spec.id ? " is-active" : ""}`}
                          onClick={() =>
                            setActiveScreenPopup((prev) => (prev === spec.id ? null : spec.id))
                          }
                        >
                          {idx < 5 ? `Popup ${idx + 1}` : "Modal"}
                        </button>
                      ))}
                    </div>
                  </header>
                  <div className="fc-preview-console-body">
                    <p>Window 1440×799 — Console 879px | Divider 1px | Browser Pane 560px (rail 54px + page 506×747).</p>
                    <p>Click any trigger above or pass <code>?bare=1&amp;state=popup-01-conversation-dock</code> through <code>popup-06-modal-plugins</code> to verify popups crossing over the Browser Pane on the shared popup layer.</p>
                  </div>
                </section>
                <div className="fc-preview-divider" role="separator" aria-orientation="vertical" />
                <div className="fc-preview-browser-pane">{chromeElement}</div>
              </div>
            ) : (
              <div className="fc-preview-host">{chromeElement}</div>
            )}
          </div>

          {!initial.bare && (
            <aside className="fc-preview-inspector">
              <h3>PopupLayerSlot &amp; PageArea</h3>
              <pre className="fc-preview-meta">
                {`preset: ${presetId}\npopup hold: ${leaseCounts.hold} | show: ${leaseCounts.show}\npageArea: ${pageRect ? `${pageRect.width}×${pageRect.height}` : "unmounted"}\npopover: ${popover ? popover.kind : "none"}\nmodal: ${modal ? modal.kind : "none"}\nscreenPopup: ${activeScreenPopup ?? "none"}`}
              </pre>
              <h3>Bridge Actions ({log.length})</h3>
              <ul className="fc-preview-log">
                {log.map((entry, idx) => (
                  <li key={`${idx}:${entry}`}>{entry}</li>
                ))}
              </ul>
            </aside>
          )}
        </div>

        {activePopupSpec && (
          <SampleScreenPopup spec={activePopupSpec} onClose={() => setActiveScreenPopup(null)} />
        )}

        <div ref={setPopupRootRef} className="fc-preview-popup-root" data-preview-popup-root="true" />
      </div>
    </PopupLayerProvider>
  );
}
