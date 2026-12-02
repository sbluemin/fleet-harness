/**
 * Deterministic preview fixtures for visual and interactive verification of Fleet Browser React chrome.
 * Supports managed, remote-control, and view-only modes, all three tab strip layouts,
 * agent-control lock state, detached window cutouts, light/dark themes, and ko/en locales.
 */

import type { ChromeLang, ChromeSnapshot, ChromeSurfaceMode, DesktopBrowserChrome } from "../../../bridge/chrome.js";
import type { RemoteFramePacket } from "../remote-input.js";

export type PreviewMode = "managed" | "remote-control" | "view-only";
export type PreviewTabLayout = "vertical-collapsed" | "vertical-pinned" | "horizontal";
export type PreviewScenario = "active" | "agent-locked" | "empty" | "unavailable-shared" | "disconnected";

export interface PreviewOptions {
  readonly mode: PreviewMode;
  readonly layout: PreviewTabLayout;
  readonly scenario: PreviewScenario;
  readonly surfaceMode: ChromeSurfaceMode;
  readonly lang: ChromeLang;
  readonly platform: "darwin" | "win32";
  readonly spaceId: string;
  readonly activeTabId: string | null;
}

/** Minimal valid inline 1×1 JPEG data URL accepted by `isSafeFrameSrc` for previewing remote frames without a server. */
export const PREVIEW_REMOTE_FRAME_JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

/** Inline SVG favicon (safe base64 data URI) for preview tabs. */
const PREVIEW_FAVICON_BLUE =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PHJlY3Qgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2IiByeD0iNCIgZmlsbD0iIzM4N2NmNiIvPjxjaXJjbGUgY3g9IjgiIGN5PSI4IiByPSIzLjUiIGZpbGw9IiNmZmYiLz48L3N2Zz4=";

const PREVIEW_FAVICON_GREEN =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PHJlY3Qgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2IiByeD0iNCIgZmlsbD0iIzJlYTA2ZSIvPjxwYXRoIGQ9Ik00LjUgOC4ybDIuNCAyLjMgNC42LTUiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIxLjgiIGZpbGw9Im5vbmUiLz48L3N2Zz4=";

export function buildPreviewChrome(options: PreviewOptions): DesktopBrowserChrome {
  const unavailable = options.scenario === "unavailable-shared";
  const empty = options.scenario === "empty" || unavailable;
  const agentLocked = options.scenario === "agent-locked";

  const tabs = empty
    ? []
    : [
      {
        id: "tab-1",
        spaceId: "default",
        url: "https://docs.fleet.dev/architecture/desktop-transition#page-slot",
        title: "Desktop Architecture Transition — Fleet Docs",
        favicon: PREVIEW_FAVICON_BLUE,
        loading: false,
        canGoBack: true,
        canGoForward: false,
      },
      {
        id: "tab-2",
        spaceId: "default",
        url: "https://github.com/sbluemin/fleet-harness/pulls",
        title: "Pull Requests · fleet-harness",
        favicon: PREVIEW_FAVICON_GREEN,
        loading: agentLocked,
        canGoBack: true,
        canGoForward: true,
      },
      {
        id: "tab-3",
        spaceId: "default",
        url: "https://localhost:5173/preview",
        title: "Local Dev Preview",
        favicon: null,
        loading: false,
        canGoBack: false,
        canGoForward: false,
      },
      {
        id: "tab-cmd-1",
        spaceId: "commodore:alpha",
        url: "https://status.example.test/deployments",
        title: "Release Dashboard",
        favicon: PREVIEW_FAVICON_BLUE,
        loading: false,
        canGoBack: true,
        canGoForward: false,
      },
    ];

  const activeTabId = empty
    ? null
    : tabs.some((tab) => tab.id === options.activeTabId)
      ? options.activeTabId
      : (tabs.find((tab) => tab.spaceId === options.spaceId)?.id ?? tabs[0]?.id ?? null);

  return {
    browserId: "global",
    spaces: [
      {
        id: "default",
        kind: "default",
        label: "",
        driving: agentLocked,
        agentTabIds: agentLocked ? ["tab-1"] : [],
        viewportPreset: "responsive",
        control: agentLocked ? "agent" : undefined,
        attention: null,
        pointer: agentLocked ? { tabId: "tab-1", x: 320, y: 180, kind: "click", seq: 4, actor: "Admiral" } : null,
      },
      {
        id: "commodore:alpha",
        kind: "commodore",
        label: "Alpha",
        driving: true,
        agentTabIds: ["tab-cmd-1"],
        viewportPreset: "responsive",
        control: "agent",
        attention: null,
        pointer: null,
      },
      {
        id: "commodore:beta",
        kind: "commodore",
        label: "Beta",
        driving: false,
        agentTabIds: [],
        viewportPreset: "responsive",
        control: options.spaceId === "default" ? "user" : "agent",
        attention: options.spaceId === "default" ? { reason: "Confirm sign-in" } : null,
        pointer: null,
      },
    ],
    tabs,
    activeTabId,
    viewport: { preset: "responsive", width: 1024, height: 720, setBy: null },
    driving: agentLocked,
    profile: "default",
    defaultProfile: "default",
    available: !unavailable,
    reason: unavailable ? "shared" : null,
  };
}

export function buildPreviewSnapshot(options: PreviewOptions): ChromeSnapshot {
  const chrome = buildPreviewChrome(options);
  const orientation = options.layout === "horizontal" ? "horizontal" : "vertical";
  const pinned = options.layout === "vertical-pinned";
  const leading = options.surfaceMode === "window" && options.platform === "darwin" ? 76 : 0;
  const trailing = options.platform === "win32" ? 138 : 0;
  const agentLocked = options.scenario === "agent-locked" && options.mode !== "view-only";

  const viewOnly =
    options.mode === "managed"
      ? null
      : {
        place:
          options.scenario === "disconnected"
            ? options.lang === "ko"
              ? "관리 Desktop 연결 끊김"
              : "Managing Desktop disconnected"
            : options.lang === "ko"
              ? "관리 Desktop"
              : "Managing Desktop",
        status: options.scenario === "disconnected" ? ("manager_disconnected" as const) : ("connected" as const),
        control: options.mode === "remote-control",
        shortcuts: ["Mod+KeyK", "Mod+KeyP"],
        viewerQuality: "balanced" as const,
      };

  return {
    surface: { connectionId: "conn-preview", surfaceId: "surface-main" },
    lang: options.lang,
    platform: options.platform,
    mode: options.surfaceMode,
    chrome,
    spaceId: options.spaceId,
    pinned,
    orientation,
    autoExpand: true,
    leading,
    trailing,
    zoom: 1,
    busy: false,
    notice: null,
    info: null,
    suggest: { enabled: false, prompted: true, saving: false, failed: false },
    captureAvailable: true,
    importUnavailable: false,
    draft: null,
    control: agentLocked
      ? {
        holder: "agent",
        spaceId: options.spaceId,
        reason: null,
        pointer: { x: 320, y: 180, kind: "click", seq: 4, actor: "Admiral" },
      }
      : null,
    passwordPrompt: null,
    passwordPicker: null,
    viewOnly,
  };
}

export function buildPreviewRemoteFrame(snapshot: ChromeSnapshot): RemoteFramePacket | null {
  if (!snapshot.viewOnly || snapshot.viewOnly.status !== "connected") return null;
  const tabId = snapshot.chrome?.activeTabId ?? null;
  if (!tabId) return null;
  return {
    tabId,
    src: PREVIEW_REMOTE_FRAME_JPEG,
    meta: { cssWidth: 1024, cssHeight: 720 },
  };
}
