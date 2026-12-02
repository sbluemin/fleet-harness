/**
 * Deterministic preview fixtures and baseline capture presets for Fleet Browser React chrome.
 *
 * Covers every baseline state in `baseline/macos/README.md` (`chrome-01-default` through
 * `chrome-20-detached-window` plus `popup-01-conversation-dock` through `popup-06-modal-plugins`),
 * managed/remote-control/view-only modes, all 3 tab strip layouts, detached window cutouts,
 * light/dark themes, and ko/en locales.
 */

import type {
  ChromeLang,
  ChromeSnapshot,
  ChromeSuggestion,
  ChromeSurfaceMode,
  DesktopBrowserChrome,
} from "../../../bridge/chrome.js";
import type { AnnotateElementInfo, AnnotateMark } from "../popups/AnnotateOverlay.js";
import type { PageDialogView } from "../popups/PageDialogCard.js";
import type { RemoteFramePacket } from "../remote-input.js";
import type { ChromeLocalModalRequest, ChromePopoverRequest } from "../types.js";

export type PreviewMode = "managed" | "remote-control" | "view-only";
export type PreviewTabLayout = "vertical-collapsed" | "vertical-pinned" | "horizontal";
export type PreviewScenario = "active" | "agent-locked" | "empty" | "unavailable-shared" | "disconnected";

export type SampleScreenPopupId =
  | "popup-01-conversation-dock"
  | "popup-02-quota-summary"
  | "popup-03-composer-settings"
  | "popup-04-context-rail"
  | "popup-05-conversation-shell"
  | "popup-06-modal-plugins";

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

export interface PreviewPresetConfig {
  readonly id: string;
  readonly label: string;
  readonly options?: Partial<PreviewOptions>;
  readonly snapshotPatch?: (base: ChromeSnapshot) => ChromeSnapshot;
  readonly initialPopover?: ChromePopoverRequest | null;
  readonly initialModal?: ChromeLocalModalRequest | null;
  readonly initialSuggestions?: readonly ChromeSuggestion[];
  readonly previewPromptDialog?: PageDialogView | null;
  readonly initialAnnotateMarks?: readonly AnnotateMark[];
  readonly initialAnnotateHover?: AnnotateElementInfo | null;
  readonly focusAddressBar?: boolean;
  readonly screenPopup?: SampleScreenPopupId | null;
  readonly splitBaseline?: boolean;
}

/** Minimal valid inline 1×1 JPEG data URL accepted by `isSafeFrameSrc` for previewing remote frames without a server. */
export const PREVIEW_REMOTE_FRAME_JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

/** Inline SVG favicon (safe base64 data URI) for preview tabs. */
const PREVIEW_FAVICON_BLUE =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PHJlY3Qgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2IiByeD0iNCIgZmlsbD0iIzM4N2NmNiIvPjxjaXJjbGUgY3g9IjgiIGN5PSI4IiByPSIzLjUiIGZpbGw9IiNmZmYiLz48L3N2Zz4=";

const PREVIEW_FAVICON_GREEN =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PHJlY3Qgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2IiByeD0iNCIgZmlsbD0iIzJlYTA2ZSIvPjxwYXRoIGQ9Ik00LjUgOC4ybDIuNCAyLjMgNC42LTUiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIxLjgiIGZpbGw9Im5vbmUiLz48L3N2Zz4=";

export const PREVIEW_SUGGESTIONS: readonly ChromeSuggestion[] = [
  { value: "http://127.0.0.1:19300/fixture", title: "Fleet Baseline Fixture", favicon: PREVIEW_FAVICON_BLUE, history: true },
  { value: "https://docs.fleet.dev/architecture/desktop-transition", title: "Desktop Architecture Transition — Fleet Docs", favicon: PREVIEW_FAVICON_GREEN, history: true },
  { value: "127.0.0.1 localhost dev server", title: "127.0.0.1 localhost dev server", favicon: null, history: false },
];

export const PREVIEW_ANNOTATE_MARKS: readonly AnnotateMark[] = [
  {
    kind: "stroke",
    stroke: { tool: "rect", color: "#d94343", a: { x: 48, y: 74 }, b: { x: 268, y: 152 } },
  },
  {
    kind: "stroke",
    stroke: { tool: "arrow", color: "#2f6fdd", a: { x: 310, y: 210 }, b: { x: 245, y: 135 } },
  },
  {
    kind: "pin",
    pin: { x: 268, y: 112, text: "Check padding above primary button" },
  },
];

export const PREVIEW_ANNOTATE_HOVER: AnnotateElementInfo = {
  tag: "button",
  id: "btn-submit",
  classes: ["primary"],
  box: { x: 64, y: 88, width: 148, height: 36 },
  component: "FixtureToolbar",
  styles: { color: "rgb(47, 111, 221)", "font-size": "13px", "font-family": '"Pretendard", sans-serif' },
};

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

export const BASELINE_PRESETS: readonly PreviewPresetConfig[] = [
  { id: "chrome-01-default", label: "chrome-01-default (기본 + 세로 레일)" },
  { id: "chrome-02-addressbar-focus", label: "chrome-02-addressbar-focus", focusAddressBar: true },
  {
    id: "chrome-03-addressbar-suggestions",
    label: "chrome-03-addressbar-suggestions",
    initialPopover: { kind: "suggestions", query: "127.0.0.1" },
    initialSuggestions: PREVIEW_SUGGESTIONS,
    snapshotPatch: (base) => ({ ...base, draft: "127.0.0.1" }),
  },
  {
    id: "chrome-04-addressbar-loading",
    label: "chrome-04-addressbar-loading",
    snapshotPatch: (base) => ({
      ...base,
      chrome: base.chrome
        ? {
            ...base.chrome,
            tabs: base.chrome.tabs.map((tab) => (tab.id === base.chrome!.activeTabId ? { ...tab, loading: true } : tab)),
          }
        : null,
    }),
  },
  {
    id: "chrome-05-addressbar-error",
    label: "chrome-05-addressbar-error",
    snapshotPatch: (base) => ({
      ...base,
      notice:
        base.lang === "ko"
          ? "http://127.0.0.1:19399/ 에 연결할 수 없어요 (ERR_CONNECTION_REFUSED)."
          : "Could not connect to http://127.0.0.1:19399/ (ERR_CONNECTION_REFUSED).",
    }),
  },
  {
    id: "chrome-06-rail-vertical-pinned",
    label: "chrome-06-rail-vertical-pinned",
    options: { layout: "vertical-pinned" },
  },
  {
    id: "chrome-07-tab-context-menu",
    label: "chrome-07-tab-context-menu",
    initialPopover: { kind: "tabs-menu", x: 932, y: 120 },
  },
  {
    id: "chrome-08-rail-horizontal",
    label: "chrome-08-rail-horizontal",
    options: { layout: "horizontal" },
  },
  {
    id: "chrome-09-space-grid",
    label: "chrome-09-space-grid",
    initialPopover: { kind: "spaces" },
  },
  {
    id: "chrome-10-more-menu",
    label: "chrome-10-more-menu",
    initialPopover: { kind: "menu" },
  },
  {
    id: "chrome-11-dialog-alert",
    label: "chrome-11-dialog-alert",
    snapshotPatch: (base) => ({
      ...base,
      chrome: base.chrome
        ? {
            ...base.chrome,
            tabs: base.chrome.tabs.map((tab) =>
              tab.id === base.chrome!.activeTabId
                ? { ...tab, dialog: { id: "dlg-alert", type: "alert", message: "Baseline alert message from page." } }
                : tab,
            ),
          }
        : null,
    }),
  },
  {
    id: "chrome-12-dialog-confirm",
    label: "chrome-12-dialog-confirm",
    snapshotPatch: (base) => ({
      ...base,
      chrome: base.chrome
        ? {
            ...base.chrome,
            tabs: base.chrome.tabs.map((tab) =>
              tab.id === base.chrome!.activeTabId
                ? { ...tab, dialog: { id: "dlg-confirm", type: "confirm", message: "Proceed with this action?" } }
                : tab,
            ),
          }
        : null,
    }),
  },
  {
    id: "chrome-13-dialog-prompt",
    label: "chrome-13-dialog-prompt",
    previewPromptDialog: {
      id: "dlg-prompt",
      type: "prompt",
      message: "Enter a label for this snapshot:",
      defaultPrompt: "release-v1",
    },
  },
  {
    id: "chrome-14-select-card",
    label: "chrome-14-select-card (원격 선택 카드)",
    options: { mode: "remote-control" },
    snapshotPatch: (base) => ({
      ...base,
      viewOnly: base.viewOnly
        ? {
            ...base.viewOnly,
            selectPopup: {
              id: "sel-baseline",
              tabId: "tab-1",
              multiple: false,
              rect: { x: 40, y: 120, width: 200, height: 32 },
              options: [
                { index: 0, label: "Canary channel", value: "canary", disabled: false, selected: true },
                { index: 1, label: "Stable channel", value: "stable", disabled: false, selected: false },
                { index: 2, label: "Nightly (disabled)", value: "nightly", disabled: true, selected: false },
              ],
            },
          }
        : null,
    }),
  },
  {
    id: "chrome-15-permission-card",
    label: "chrome-15-permission-card (원격 권한 카드)",
    options: { mode: "remote-control" },
    snapshotPatch: (base) => ({
      ...base,
      viewOnly: base.viewOnly
        ? {
            ...base.viewOnly,
            permissionPrompts: [
              { id: "perm-geo", tabId: "tab-1", origin: "http://127.0.0.1:19300", permission: "geolocation" },
            ],
          }
        : null,
    }),
  },
  {
    id: "chrome-16-password-card",
    label: "chrome-16-password-card (비밀번호 저장 카드)",
    snapshotPatch: (base) => ({
      ...base,
      passwordPrompt: {
        id: "pw-baseline",
        tabId: "tab-1",
        mode: "save",
        origin: "http://127.0.0.1:19300",
        username: "demo@fleet.local",
        maskedLength: 10,
        hasPassword: true,
        canReveal: true,
      },
    }),
  },
  {
    id: "chrome-17-annotation-editor",
    label: "chrome-17-annotation-editor (주석 편집기)",
    initialModal: { kind: "annotate" },
    initialAnnotateMarks: PREVIEW_ANNOTATE_MARKS,
    initialAnnotateHover: PREVIEW_ANNOTATE_HOVER,
  },
  {
    id: "chrome-18-toast",
    label: "chrome-18-toast (토스트)",
    snapshotPatch: (base) => ({
      ...base,
      notice: "file: URLs are not served by the Fleet Browser.",
    }),
  },
  {
    id: "chrome-19a-guard-agent",
    label: "chrome-19a-guard-agent (에이전트 제어 가드)",
    options: { scenario: "agent-locked" },
    snapshotPatch: (base) => ({
      ...base,
      control: {
        holder: "agent",
        spaceId: "default",
        reason: null,
        pointer: { x: 260, y: 210, kind: "click", seq: 4, actor: "Guard obj" },
      },
    }),
  },
  {
    id: "chrome-19b-guard-person",
    label: "chrome-19b-guard-person (사람 제어 가드)",
    snapshotPatch: (base) => ({
      ...base,
      control: {
        holder: "user",
        spaceId: "default",
        reason: base.lang === "ko" ? "2단계 인증을 완료해 주세요" : "Complete 2FA sign-in",
        pointer: null,
      },
    }),
  },
  {
    id: "chrome-20-detached-window",
    label: "chrome-20-detached-window (떼어낸 창)",
    options: { surfaceMode: "window", platform: "darwin" },
  },
  // Extra surface coverage presets
  {
    id: "chrome-rail-flyout",
    label: "extra: rail-flyout (레일 호버 펼침)",
    initialPopover: { kind: "rail-flyout" },
  },
  {
    id: "chrome-file-chooser",
    label: "extra: file-chooser (원격 파일 선택)",
    options: { mode: "remote-control" },
    snapshotPatch: (base) => ({
      ...base,
      viewOnly: base.viewOnly
        ? { ...base.viewOnly, fileChooser: { id: "fc-1", tabId: "tab-1", multiple: true } }
        : null,
    }),
  },
  {
    id: "chrome-password-picker",
    label: "extra: password-picker (복수 계정 선택)",
    snapshotPatch: (base) => ({
      ...base,
      passwordPicker: {
        origin: "https://app.fleet.dev",
        usernames: ["dev@fleet.dev", "admin@fleet.dev"],
        origins: ["https://app.fleet.dev", "https://sso.fleet.dev"],
      },
    }),
  },
  {
    id: "chrome-profile-switch",
    label: "extra: switch-profile (프로필 전환 확인)",
    initialModal: { kind: "switch-profile", profile: null },
  },
  {
    id: "chrome-clear-profile",
    label: "extra: clear-profile (프로필 비우기 확인)",
    initialModal: { kind: "clear-profile" },
  },
  {
    id: "chrome-import",
    label: "extra: import-chrome (Chrome 가져오기)",
    initialModal: {
      kind: "import-chrome",
      sources: {
        available: true,
        reason: null,
        profiles: [
          { id: "Default", name: "Personal", account: "dev@fleet.dev" },
          { id: "Profile 1", name: "Work", account: "ops@fleet.dev" },
        ],
      },
    },
  },
  {
    id: "chrome-toast-action",
    label: "extra: toast-action (동작 토스트)",
    snapshotPatch: (base) => ({
      ...base,
      info: {
        text: base.lang === "ko" ? "내 프로필을 쓰고 있어요." : "Now using my profile.",
        action: {
          label: base.lang === "ko" ? "새 Session도 이렇게 열기" : "Start new Sessions this way too",
          defaultProfile: "default",
        },
      },
    }),
  },
  // Success Criterion 2 side-by-side 1440×799 Console 879 | Pane 560 popups (5 popups + 1 modal)
  {
    id: "popup-01-conversation-dock",
    label: "SC2 popup-01: 앱 메뉴 (1440×799)",
    screenPopup: "popup-01-conversation-dock",
    splitBaseline: true,
  },
  {
    id: "popup-02-quota-summary",
    label: "SC2 popup-02: 사용 한도 팝오버 (1440×799)",
    screenPopup: "popup-02-quota-summary",
    splitBaseline: true,
  },
  {
    id: "popup-03-composer-settings",
    label: "SC2 popup-03: 사령관 모델 설정 팝오버 (1440×799)",
    screenPopup: "popup-03-composer-settings",
    splitBaseline: true,
  },
  {
    id: "popup-04-context-rail",
    label: "SC2 popup-04: 컨텍스트 레일 플라이아웃 (1440×799)",
    screenPopup: "popup-04-context-rail",
    splitBaseline: true,
  },
  {
    id: "popup-05-conversation-shell",
    label: "SC2 popup-05: 목표 프로필 팝오버 (1440×799)",
    screenPopup: "popup-05-conversation-shell",
    splitBaseline: true,
  },
  {
    id: "popup-06-modal-plugins",
    label: "SC2 popup-06: 모달 (1440×799)",
    screenPopup: "popup-06-modal-plugins",
    splitBaseline: true,
  },
];

const PRESET_ALIASES: Readonly<Record<string, string>> = {
  "chrome-19-guard-agent": "chrome-19a-guard-agent",
  "chrome-19-guard-user": "chrome-19b-guard-person",
};

export function resolveBaselinePreset(name: string | null | undefined): PreviewPresetConfig | null {
  if (!name) return null;
  const canonical = PRESET_ALIASES[name] ?? name;
  return BASELINE_PRESETS.find((preset) => preset.id === canonical) ?? null;
}
