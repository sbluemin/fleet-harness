import { DEFAULT_FONTS, fontFamilyForAxis, type ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";
import type { DesktopEntryFonts } from "@fleet-console/protocol/desktop";
import type http from "node:http";

import { DESKTOP_SCREEN_PERMISSION_PATH, DESKTOP_WINDOW_COMMAND_EVENTS_PATH, DESKTOP_WINDOW_COMMAND_PATH, isDesktopScreenPermissionSnapshot, isDesktopWindowCommandSnapshot, type BrowserSurfaceModeKind, type DesktopScreenPermissionReason, type DesktopScreenPermissionSnapshot, type DesktopWindowCommand, type DesktopWindowCommandSnapshot } from "@fleet-console/protocol/desktop";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { ConsoleThemeId } from "../../../features/settings/host/settings-domain.js";

interface DesktopRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly pathname: string;
}

export const DESKTOP_WINDOW_COMMAND_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "POST",
    path: DESKTOP_WINDOW_COMMAND_PATH,
    summary: "Ask the shell that owns this window to enter or leave native fullscreen, request macOS Accessibility permission, open Screen Recording settings, or tell it the freshly loaded screen has drawn its first data.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "GET",
    path: DESKTOP_WINDOW_COMMAND_PATH,
    summary: "Read the window command snapshot (always empty; commands are never parked).",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "GET",
    path: DESKTOP_WINDOW_COMMAND_EVENTS_PATH,
    summary: "Stream window commands the owning shell must perform.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "sse",
  },
];

interface DesktopWindowCommandRouteDeps {
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  /** 요청한 창의 셸 주인에게만 흘린다. 주인을 가릴 수 없는 요청은 조용히 버린다. */
  readonly requestCommand: (req: http.IncomingMessage, command: DesktopWindowCommand, spaceId?: string) => void;
  readonly subscribe: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly writeNoContent: (res: http.ServerResponse) => void;
}

export function createDesktopWindowCommandRouter(deps: DesktopWindowCommandRouteDeps): (context: DesktopRouteContext) => Promise<boolean> {
  return async ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_WINDOW_COMMAND_PATH && pathname !== DESKTOP_WINDOW_COMMAND_EVENTS_PATH) return false;
    if (!deps.isAuthorized(req)) {
      deps.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    if (pathname === DESKTOP_WINDOW_COMMAND_EVENTS_PATH) {
      if (req.method !== "GET") {
        deps.writeJson(res, 405, { error: "Method not allowed" });
        return true;
      }
      deps.subscribe(req, res);
      return true;
    }
    if (req.method === "GET") {
      deps.writeJson(res, 200, { command: null } satisfies DesktopWindowCommandSnapshot);
      return true;
    }
    if (req.method !== "POST") {
      deps.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    const body = await deps.readJsonBody<unknown>(req);
    if (!isDesktopWindowCommandSnapshot(body) || body.command === null) {
      deps.writeJson(res, 400, { error: "invalid_desktop_window_command" });
      return true;
    }
    deps.requestCommand(req, body.command, body.spaceId);
    deps.writeNoContent(res);
    return true;
  };
}

export const DESKTOP_SCREEN_PERMISSION_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "GET",
    path: DESKTOP_SCREEN_PERMISSION_PATH,
    summary: "Read the fixed screen-recording permission reason on the loopback listener. A same-origin page may omit Origin and prove itself with Sec-Fetch-Site; a cross-site read is refused.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "PUT",
    path: DESKTOP_SCREEN_PERMISSION_PATH,
    summary: "Record the screen-recording permission reason from the Desktop main process. The renderer cannot set it.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
];

interface DesktopScreenPermissionRouteDeps {
  readonly getReason: () => DesktopScreenPermissionReason | null;
  readonly setReason: (reason: DesktopScreenPermissionReason | null) => void;
  readonly isLoopback: (req: http.IncomingMessage) => boolean;
  /** 미리보기가 읽는 쪽. 루프백 위에서 같은 출처임이 확인된 요청만 통과한다. */
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  /**
   * Desktop 메인 프로세스의 보고. 렌더러는 User-Agent를 바꾸지 못하고 Sec-Fetch-Site를 지우지 못한다.
   */
  readonly isShellReport: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly writeNoContent: (res: http.ServerResponse) => void;
}

export function createDesktopScreenPermissionRouter(deps: DesktopScreenPermissionRouteDeps): (context: DesktopRouteContext) => Promise<boolean> {
  return async ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_SCREEN_PERMISSION_PATH) return false;
    if (!deps.isLoopback(req)) {
      deps.writeJson(res, 404, { error: "not_found" });
      return true;
    }
    if (req.method === "GET") {
      if (!deps.isAuthorized(req)) {
        deps.writeJson(res, 401, { error: "unauthorized" });
        return true;
      }
      const body: DesktopScreenPermissionSnapshot = { reason: deps.getReason() };
      deps.writeJson(res, 200, body);
      return true;
    }
    if (req.method !== "PUT") {
      deps.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    if (!deps.isShellReport(req)) {
      deps.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const body = await deps.readJsonBody<unknown>(req);
    if (!isDesktopScreenPermissionSnapshot(body)) {
      deps.writeJson(res, 400, { error: "invalid_desktop_screen_permission" });
      return true;
    }
    deps.setReason(body.reason);
    deps.writeNoContent(res);
    return true;
  };
}

/**
 * 이 요청의 창이 어느 브라우저 표면인지.
 * - `native`: 루프백 Desktop 셸이고, 그 셸이 관리 창으로 증명된 뒤.
 * - `remote`: 루프백이 아닌 Desktop 셸이고, 호출부가 원격 조작 자격(유효한 full 원격 세션·Electron UA·console origin·`browser-remote-control`)을 넘긴 때.
 * - `viewer`: 그 밖. 웹·모바일·자격 없는 원격·증명 없는 Desktop.
 */
export function browserSurfaceMode(input: { readonly loopback: boolean; readonly desktopShell: boolean; readonly managingShellProven: boolean; readonly remoteControl?: boolean }): BrowserSurfaceModeKind {
  if (input.loopback && input.desktopShell && input.managingShellProven) return "native";
  if (!input.loopback && input.desktopShell && input.remoteControl === true) return "remote";
  return "viewer";
}

export const DESKTOP_SHELL_PATH = "/api/v1/desktop/shell";
/**
 * 게시가 도착할 때마다 그 창의 Objective 스트림에 실리는 이벤트. 화면은 뜨자마자 한 번 묻지만,
 * 콘솔이 재기동한 뒤 셸이 다시 게시하는 순간은 그 물음보다 늦을 수 있다 — 그 뒤늦은 답을
 * 화면까지 나르는 길이 이것이다.
 */
export const DESKTOP_SHELL_EVENT = "desktop:shell";

/**
 * 창을 들고 있는 셸이 자기에 대해 알려 주는 한 가지 사실: 이 앱이 처음 띄운 콘솔이 어디인가.
 *
 * 콘솔은 이것을 스스로 알 수 없다. 원격 콘솔이 서빙한 화면에서 "이 컴퓨터"로 돌아가려면
 * 그 화면은 자기가 아닌 다른 origin을 가리켜야 하는데, 그 주소를 아는 것은 셸뿐이다.
 * 브라우저 단독으로 열었을 때는 비어 있고, 그때는 돌아갈 곳도 없다.
 */
export interface DesktopShellSnapshot {
  readonly homeOrigin: string | null;
  /** 창을 든 Desktop 앱의 버전. 도움말 메뉴가 "어느 Desktop이 이 창을 들고 있는가"를 적는 데 쓴다. 옛 Desktop은 보내지 않는다. */
  readonly version?: string;
  /**
   * 이 셸이 해석하는 Console 신호. 화면은 버전 번호를 짐작하지 않고 이 목록으로 셸의 능력을 안다 — 예:
   * "local-fonts"는 원격 화면의 서체 목록 요청 항해를 가로채 확인창으로 묻는다는 뜻이다. 옛 Desktop은 보내지 않는다.
   */
  readonly capabilities?: readonly string[];
}

export const emptyDesktopShell = (): DesktopShellSnapshot => ({ homeOrigin: null });

const DESKTOP_VERSION_SHAPE = /^[0-9A-Za-z.+-]{1,64}$/u;
const DESKTOP_CAPABILITY_SHAPE = /^[a-z][a-z0-9-]{0,31}$/u;
const MAX_DESKTOP_CAPABILITIES = 16;

function isDesktopShellSnapshot(value: unknown): value is DesktopShellSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  const keys = Object.keys(entry);
  if (!keys.includes("homeOrigin") || keys.some((key) => key !== "homeOrigin" && key !== "version" && key !== "capabilities")) return false;
  if ("version" in entry && (typeof entry.version !== "string" || !DESKTOP_VERSION_SHAPE.test(entry.version))) return false;
  if ("capabilities" in entry && (!Array.isArray(entry.capabilities) || entry.capabilities.length > MAX_DESKTOP_CAPABILITIES
    || entry.capabilities.some((capability) => typeof capability !== "string" || !DESKTOP_CAPABILITY_SHAPE.test(capability)))) return false;
  return entry.homeOrigin === null || (typeof entry.homeOrigin === "string" && isConsoleOriginShape(entry.homeOrigin));
}

/** 돌아갈 곳도 origin이어야 한다 — 경로가 섞이면 셸이 아무 데나 항해한다. */
function isConsoleOriginShape(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return parsed.origin === origin && (parsed.protocol === "http:" || parsed.protocol === "https:");
  } catch {
    return false;
  }
}

interface DesktopShellRouteDeps {
  /** 요청자에 따라 답이 달라진다 — 이 값을 되돌려 받을 자격은 게시한 창에만 있다. */
  readonly getShell: (req: http.IncomingMessage) => DesktopShellSnapshot;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly setShell: (req: http.IncomingMessage, snapshot: DesktopShellSnapshot) => void;
  /** 루프백 게시가 받아들여진 뒤. 관리 창 증명을 기록하는 쪽은 서버다. */
  readonly onPublished?: (req: http.IncomingMessage) => void;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly writeNoContent: (res: http.ServerResponse) => void;
}

export const DESKTOP_SHELL_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "GET",
    path: DESKTOP_SHELL_PATH,
    summary: "Read where the Desktop that published it can send this window home; every other viewer reads nothing.",
    category: "Desktop",
    gate: "loopback",
    transport: "http",
  },
  {
    method: "PUT",
    path: DESKTOP_SHELL_PATH,
    summary: "Publish the console the attached Desktop launched, so this window can go back to it.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
];

export function createDesktopShellRouter(deps: DesktopShellRouteDeps): (context: DesktopRouteContext) => Promise<boolean> {
  return async ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_SHELL_PATH) return false;
    if (req.method === "GET") {
      deps.writeJson(res, 200, deps.getShell(req));
      return true;
    }
    if (req.method !== "PUT") {
      deps.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    if (!deps.isAuthorized(req)) {
      deps.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const body = await deps.readJsonBody<unknown>(req);
    if (!isDesktopShellSnapshot(body)) {
      deps.writeJson(res, 400, { error: "invalid_desktop_shell" });
      return true;
    }
    deps.setShell(req, body);
    deps.onPublished?.(req);
    deps.writeNoContent(res);
    return true;
  };
}

export interface DesktopTitleBarOverlay {
  readonly color: string;
  readonly symbolColor: string;
  readonly height: number;
}

/**
 * Desktop이 스스로 그리는 판(진입 화면·종료 인사)과 창 바탕의 색. 진입 화면은 Console CSS를 가져오지
 * 않으므로 theme.css의 같은 이름 토큰 값을 여기 옮겨 둔다 — theme.css의 해당 토큰을 바꾸면 여기도 고친다.
 * canvas는 Electron이 읽는 hex(`--canvas-sea-far`)이고, tokens는 진입 CSS 변수 이름 그대로의 oklch 값이다.
 */
export interface DesktopEntryPalette {
  readonly scheme: "dark" | "light";
  readonly canvas: string;
  readonly tokens: Readonly<Record<DesktopEntryToken, string>>;
  readonly fonts?: DesktopEntryFonts;
  /**
   * 플릿 브라우저 크롬(주소줄·레일·메뉴·주석)이 그리는 Console 토큰의 이 테마(대화 중심 화면 기준) 실제 값. 같은 이름의 `theme.css` 토큰이 원천이고,
   * `design-contract.test.ts` 가 값 하나하나를 그 선언과 대조한다. 이 필드를 모르는 Desktop은 무시하고, 이 필드가 없는 Console을 만난 Desktop은
   * 크롬의 기본 판(다크)을 쓴다.
   */
  readonly browser?: Readonly<Record<DesktopBrowserToken, string>>;
}

export type DesktopBrowserToken =
  | "ink-abyss" | "canvas-abyss" | "ink-deep" | "ink-veil" | "ink-rim" | "ink-fog" | "ink-muted" | "ink-spectral" | "ink-pearl"
  | "hairline" | "hairline-strong" | "popover-face" | "id-crimson" | "id-cerulean" | "id-moss"
  | "agent-control-badge" | "agent-control-badge-ink" | "aurora" | "coral" | "positive" | "text-on-brass";

export type DesktopEntryToken =
  | "ink-abyss" | "ink-deep" | "ink-veil" | "ink-rim" | "ink-fog" | "ink-muted" | "ink-spectral" | "ink-pearl"
  | "brass" | "aurora" | "positive" | "coral" | "hairline" | "hairline-strong";

/**
 * 창 맨 위 크롬의 기하 — 네이티브 컨트롤(macOS 신호등·Windows 캡션 버튼)이 세로 가운데를 맞출 웹 쪽 맨 위 줄의 CSS 높이다.
 * 대화 중심 화면의 맨 위 줄(52px)이다. 이 필드를 모르는 옛 Desktop은 무시하고 자기 기본값을 쓴다.
 */
export interface DesktopChromeGeometry {
  readonly band: number;
}

export interface DesktopThemeSnapshot {
  readonly theme: ConsoleThemeId;
  readonly titleBarOverlay: DesktopTitleBarOverlay;
  /** 이 필드를 모르는 Desktop은 무시하고, 이 필드가 없는 Console을 만난 Desktop은 기본 판을 쓴다. */
  readonly entry: DesktopEntryPalette;
  readonly chrome: DesktopChromeGeometry;
}

export const DESKTOP_THEME_PATH = "/api/v1/desktop/theme";
export const DESKTOP_THEME_EVENTS_PATH = "/api/v1/desktop/theme/events";
export const DESKTOP_THEME_OVERLAY_PATH = "/api/v1/desktop/theme/overlay";
export const DESKTOP_THEME_EVENT = "desktop:theme";
/** '더 월드'처럼 전체 캔버스가 맨 위까지 차는 동안 Windows 캡션 버튼 바탕만 비울 때 쓰는 투명 색(#rrggbbaa). */
export const TRANSPARENT_TITLE_BAR_OVERLAY_COLOR = "#00000000";

/** 대화 중심 화면의 맨 위 줄 높이 — 클라이언트 `--conversation-top-row: 52px`(conversation.css)와 같다. */
const CONVERSATION_TOP_ROW = 52;

/**
 * 대화 중심 화면의 캡션 버튼 띠 — 오른쪽 위 열(세부 정보 또는 대화)의 바탕과 같은 색으로, 맨 위 줄 높이만큼 선다. 두 열은 같은
 * 바탕(`--canvas-abyss`)이라 세부 정보가 열려 있든 닫혀 있든 한 색이다. 이 화면의 다크는 「대화 다크」 한 벌이므로(theme.css)
 * #121212(L 18.2%)·보조 글자 회색(#a7a7a7, `--ink-muted` L 72.8%) 기호를 쓴다. 라이트는 그 테마의 `--canvas-abyss` sRGB 다.
 * 다크 값과 맨 위 줄 높이는 Desktop 의 첫 모습(window-policy.ts `INITIAL_WINDOWS_TITLE_BAR_OVERLAY`)과 같다 — 바꾸면 함께 바꾼다.
 */
const DESKTOP_CONVERSATION_OVERLAYS: Readonly<Record<ConsoleThemeId, DesktopThemeSnapshot["titleBarOverlay"]>> = {
  dark: { color: "#121212", symbolColor: "#a7a7a7", height: CONVERSATION_TOP_ROW },
  light: { color: "#fcfcfc", symbolColor: "#656565", height: CONVERSATION_TOP_ROW },
};

const DESKTOP_ENTRY_PALETTES: Readonly<Record<ConsoleThemeId, DesktopEntryPalette>> = {
  dark: {
    scheme: "dark",
    canvas: "#121212",
    tokens: {
      "ink-abyss": "oklch(18.2% 0 0)", "ink-deep": "oklch(21.8% 0 0)", "ink-veil": "oklch(34.9% 0 0)",
      "ink-rim": "oklch(45% 0 0)", "ink-fog": "oklch(58% 0 0)", "ink-muted": "oklch(72.8% 0 0)",
      "ink-spectral": "oklch(80% 0 0)", "ink-pearl": "oklch(97% 0 0)", brass: "oklch(80% 0.085 78)",
      aurora: "oklch(79% 0.08 205)", positive: "oklch(77% 0.095 158)", coral: "oklch(69% 0.12 25)",
      hairline: "oklch(28.5% 0 0)", "hairline-strong": "oklch(37% 0 0)",
    },
    browser: {
      "ink-abyss": "oklch(15% 0 0)", "canvas-abyss": "oklch(18.2% 0 0)", "ink-deep": "oklch(17.8% 0 0)", "ink-veil": "oklch(34.9% 0 0)",
      "ink-rim": "oklch(45% 0 0)", "ink-fog": "oklch(58% 0 0)", "ink-muted": "oklch(72.8% 0 0)", "ink-spectral": "oklch(80% 0 0)", "ink-pearl": "oklch(97% 0 0)",
      hairline: "oklch(28.5% 0 0)", "hairline-strong": "oklch(37% 0 0)", "popover-face": "oklch(23.9% 0 0)",
      "id-crimson": "oklch(72% 0.052 25)", "id-cerulean": "oklch(73% 0.05 235)", "id-moss": "oklch(74% 0.048 140)",
      "agent-control-badge": "oklch(57% 0.16 285)", "agent-control-badge-ink": "oklch(100% 0 0)", aurora: "oklch(79% 0.08 205)", coral: "oklch(69% 0.12 25)",
      positive: "oklch(77% 0.095 158)", "text-on-brass": "oklch(15% 0 0)",
    },
  },
  light: {
    scheme: "light",
    canvas: "#fcfcfc",
    tokens: {
      "ink-abyss": "oklch(99.1% 0 0)", "ink-deep": "oklch(95.5% 0 0)", "ink-veil": "oklch(90.5% 0 0)",
      "ink-rim": "oklch(80% 0 0)", "ink-fog": "oklch(53% 0 0)", "ink-muted": "oklch(52% 0 0)",
      "ink-spectral": "oklch(50.7% 0 0)", "ink-pearl": "oklch(22.6% 0 0)", brass: "oklch(56% 0.125 82)",
      aurora: "oklch(50% 0.1 210)", positive: "oklch(50% 0.12 160)", coral: "oklch(52% 0.16 25)",
      hairline: "oklch(86% 0 0)", "hairline-strong": "oklch(76% 0 0)",
    },
    browser: {
      "ink-abyss": "oklch(97% 0 0)", "canvas-abyss": "oklch(99.1% 0 0)", "ink-deep": "oklch(95.5% 0 0)", "ink-veil": "oklch(90.5% 0 0)",
      "ink-rim": "oklch(80% 0 0)", "ink-fog": "oklch(53% 0 0)", "ink-muted": "oklch(52% 0 0)", "ink-spectral": "oklch(50.7% 0 0)", "ink-pearl": "oklch(22.6% 0 0)",
      hairline: "oklch(86% 0 0)", "hairline-strong": "oklch(76% 0 0)", "popover-face": "oklch(100% 0 0)",
      "id-crimson": "oklch(54% 0.1 25)", "id-cerulean": "oklch(52% 0.09 235)", "id-moss": "oklch(53% 0.09 140)",
      "agent-control-badge": "oklch(57% 0.24 285)", "agent-control-badge-ink": "oklch(100% 0 0)", aurora: "oklch(50% 0.1 210)", coral: "oklch(52% 0.16 25)",
      positive: "oklch(50% 0.12 160)", "text-on-brass": "oklch(99.5% 0 0)",
    },
  },
};

export interface DesktopThemeSnapshotOptions {
  /** true면 캡션 버튼 바탕만 투명(#00000000)으로 보내고 기호 색·높이·진입 팔레트는 테마 값을 유지한다. */
  readonly transparentOverlay?: boolean;
}

export function desktopThemeSnapshot(
  theme: ConsoleThemeId,
  fonts: ConsoleFontSettings = DEFAULT_FONTS,
  options?: DesktopThemeSnapshotOptions,
): DesktopThemeSnapshot {
  const entry = DESKTOP_ENTRY_PALETTES[theme];
  const baseOverlay = DESKTOP_CONVERSATION_OVERLAYS[theme];
  const overlay = options?.transparentOverlay
    ? { ...baseOverlay, color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR }
    : { ...baseOverlay };
  const chrome: DesktopChromeGeometry = { band: CONVERSATION_TOP_ROW };
  return { theme, titleBarOverlay: overlay, chrome, entry: { ...entry, tokens: { ...entry.tokens }, ...(entry.browser ? { browser: { ...entry.browser } } : {}), fonts: { ui: { family: fontFamilyForAxis(fonts, "ui"), size: fonts.ui.size }, content: { family: fontFamilyForAxis(fonts, "content"), size: fonts.content.size }, code: { family: fontFamilyForAxis(fonts, "code"), size: fonts.code.size } } } };
}

export function isDesktopThemeOverlayRequest(value: unknown): value is { readonly transparent: boolean } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  const keys = Object.keys(entry);
  return keys.length === 1 && keys[0] === "transparent" && typeof entry.transparent === "boolean";
}

interface DesktopThemeRouteDeps {
  readonly getTheme: () => ConsoleThemeId;
  readonly getFonts?: () => ConsoleFontSettings;
  readonly isTransparentOverlay?: (req: http.IncomingMessage) => boolean;
  readonly setTransparentOverlay?: (req: http.IncomingMessage, transparent: boolean) => void;
  readonly readJsonBody?: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly subscribe: (req: http.IncomingMessage, res: http.ServerResponse, snapshot: DesktopThemeSnapshot) => void;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly writeNoContent?: (res: http.ServerResponse) => void;
}

interface DesktopThemeRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly pathname: string;
}

export const DESKTOP_THEME_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "GET",
    path: DESKTOP_THEME_PATH,
    summary: "Get the Console-owned Desktop title bar and entry surface theme.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "GET",
    path: DESKTOP_THEME_EVENTS_PATH,
    summary: "Stream server-confirmed Desktop title bar and entry surface theme changes.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "sse",
  },
  {
    method: "PUT",
    path: DESKTOP_THEME_OVERLAY_PATH,
    summary: "Toggle transparent background for this window's Desktop title bar overlay while a full-bleed surface is open.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
];

export function createDesktopThemeRouter(deps: DesktopThemeRouteDeps): (context: DesktopThemeRouteContext) => Promise<boolean> {
  return async ({ req, res, pathname }) => {
    if (pathname === DESKTOP_THEME_OVERLAY_PATH) {
      if (req.method !== "PUT") {
        deps.writeJson(res, 405, { error: "Method not allowed" });
        return true;
      }
      if (!deps.isAuthorized(req)) {
        deps.writeJson(res, 401, { error: "unauthorized" });
        return true;
      }
      const body = deps.readJsonBody ? await deps.readJsonBody<unknown>(req) : null;
      if (!isDesktopThemeOverlayRequest(body)) {
        deps.writeJson(res, 400, { error: "invalid_desktop_theme_overlay" });
        return true;
      }
      deps.setTransparentOverlay?.(req, body.transparent);
      if (deps.writeNoContent) {
        deps.writeNoContent(res);
      } else {
        res.writeHead(204);
        res.end();
      }
      return true;
    }
    if (pathname !== DESKTOP_THEME_PATH && pathname !== DESKTOP_THEME_EVENTS_PATH) return false;
    if (req.method !== "GET") {
      deps.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    if (!deps.isAuthorized(req)) {
      deps.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const snapshot = desktopThemeSnapshot(deps.getTheme(), deps.getFonts?.(), {
      transparentOverlay: deps.isTransparentOverlay?.(req) ?? false,
    });
    if (pathname === DESKTOP_THEME_PATH) {
      deps.writeJson(res, 200, snapshot);
      return true;
    }
    deps.subscribe(req, res, snapshot);
    return true;
  };
}

/**
 * 이 콘솔이 스스로 갈아 끼울 수 없는 설치 레이아웃일 때, 업데이트를 실제로 수행하는 것은
 * 창을 들고 있는 셸이다. 페이지는 셸에게 말을 걸 수 없고 걸어서도 안 되므로(렌더러는
 * 샌드박스이고 preload도 IPC도 없다), 방향은 반대로 흐른다 — 셸이 이 라우트의 구독자다.
 * 테마 동기화가 이미 쓰는 길과 같은 모양이며, 새 통로를 뚫지 않는다.
 *
 * 여기 실리는 것은 "요청됐다"는 사실 하나뿐이다. 무엇을 어떻게 설치할지는 셸의 강화된
 * 진입-흐름 트랜잭션이 정하며, 콘솔은 그 결정에 관여하지 않는다.
 */
export const DESKTOP_UPDATE_PATH = "/api/v1/desktop/update";
export const DESKTOP_UPDATE_EVENTS_PATH = "/api/v1/desktop/update/events";
export const DESKTOP_UPDATE_EVENT = "desktop:update";

export interface DesktopUpdateRequestSnapshot {
  /** 요청된 목표 버전. 대기 중인 요청이 없으면 null. */
  readonly requestedVersion: string | null;
  /** 이 요청의 표. 셸이 같은 요청을 두 번 수행하지 않기 위한 값이다. */
  readonly requestId: string | null;
}

export const emptyDesktopUpdateRequest = (): DesktopUpdateRequestSnapshot => ({ requestedVersion: null, requestId: null });

interface DesktopUpdateRouteDeps {
  readonly getUpdateRequest: () => DesktopUpdateRequestSnapshot;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly subscribe: (res: http.ServerResponse, snapshot: DesktopUpdateRequestSnapshot) => void;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}

export const DESKTOP_UPDATE_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "GET",
    path: DESKTOP_UPDATE_PATH,
    summary: "Read whether an update was requested for the shell that owns this window to perform.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "GET",
    path: DESKTOP_UPDATE_EVENTS_PATH,
    summary: "Stream update requests the owning shell must perform.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "sse",
  },
];

export function createDesktopUpdateRouter(deps: DesktopUpdateRouteDeps): (context: DesktopRouteContext) => boolean {
  return ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_UPDATE_PATH && pathname !== DESKTOP_UPDATE_EVENTS_PATH) return false;
    if (req.method !== "GET") {
      deps.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    if (!deps.isAuthorized(req)) {
      deps.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const snapshot = deps.getUpdateRequest();
    if (pathname === DESKTOP_UPDATE_PATH) {
      deps.writeJson(res, 200, snapshot);
      return true;
    }
    deps.subscribe(res, snapshot);
    return true;
  };
}

/**
 * 셸이 자기 자신을 갱신하는 일의 상태와 명령.
 *
 * 방향이 둘이라 길도 둘이다. 상태는 수행자인 셸만 알므로 셸이 게시하고 창이 읽는다(`shell-update`) —
 * 변화는 화면이 이미 열어 둔 Objective 스트림에 `desktop:shell-update`로 실린다(집 주소와 같은 문법).
 * 명령은 창에서만 나오므로 창이 보내고 셸이 구독한다(`shell-update/command`) — 렌더러는 샌드박스이고
 * preload도 IPC도 없으니, 셸에게 말을 거는 길은 이 콘솔을 거치는 것뿐이다.
 *
 * Console 갱신 요청(`desktop/update`)과 섞지 않는다. 그쪽은 "관리형 Console을 갈아 끼워 달라"는
 * 한 가지 요청만 나르며, 옛 셸이 그 신호를 받으면 즉시 재시작한다 — 내려받기 명령이 그 길로 흘러가면
 * 사용자가 누른 적 없는 재시작이 일어난다.
 */
export const DESKTOP_SHELL_UPDATE_PATH = "/api/v1/desktop/shell-update";
export const DESKTOP_SHELL_UPDATE_COMMAND_PATH = "/api/v1/desktop/shell-update/command";
export const DESKTOP_SHELL_UPDATE_COMMAND_EVENTS_PATH = "/api/v1/desktop/shell-update/command/events";
export const DESKTOP_SHELL_UPDATE_EVENT = "desktop:shell-update";
export const DESKTOP_SHELL_UPDATE_COMMAND_EVENT = "desktop:shell-update-command";

/**
 * `available`과 `ready` 사이에 `downloading`이 있는 것이 이 설계의 핵심이다 — 설치본은 미리 받아 두지
 * 않으므로, 사용자가 누른 뒤에야 받기 시작하고 그 기다림이 화면에 보여야 한다.
 */
export type DesktopShellUpdateStage = "idle" | "available" | "downloading" | "ready" | "error";

export interface DesktopShellUpdateSnapshot {
  readonly stage: DesktopShellUpdateStage;
  /** 갱신 후보 버전. idle이면 null. */
  readonly version: string | null;
  /** downloading일 때 0–100의 정수, 그 밖에는 null. */
  readonly percent: number | null;
  /** 실패를 짧게 설명하는 코드. error가 아니면 null. */
  readonly failure: string | null;
}

export const emptyDesktopShellUpdate = (): DesktopShellUpdateSnapshot => ({ stage: "idle", version: null, percent: null, failure: null });

const SHELL_UPDATE_STAGES: readonly DesktopShellUpdateStage[] = ["idle", "available", "downloading", "ready", "error"];
const SHELL_UPDATE_VERSION_SHAPE = /^[0-9A-Za-z.+-]{1,64}$/u;
const SHELL_UPDATE_FAILURE_SHAPE = /^[A-Za-z0-9_]{1,64}$/u;

export function isDesktopShellUpdateSnapshot(value: unknown): value is DesktopShellUpdateSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  const keys = Object.keys(entry).sort();
  if (keys.length !== 4 || keys.join(",") !== "failure,percent,stage,version") return false;
  if (typeof entry.stage !== "string" || !SHELL_UPDATE_STAGES.includes(entry.stage as DesktopShellUpdateStage)) return false;
  if (entry.version !== null && (typeof entry.version !== "string" || !SHELL_UPDATE_VERSION_SHAPE.test(entry.version))) return false;
  if (entry.percent !== null && (typeof entry.percent !== "number" || !Number.isInteger(entry.percent) || entry.percent < 0 || entry.percent > 100)) return false;
  if (entry.failure !== null && (typeof entry.failure !== "string" || !SHELL_UPDATE_FAILURE_SHAPE.test(entry.failure))) return false;
  // 단계가 말하는 것과 값이 어긋나면 화면이 앞뒤 없는 문장을 쓴다 — 여기서 막는다.
  if (entry.stage === "downloading" && entry.percent === null) return false;
  if ((entry.stage === "available" || entry.stage === "downloading" || entry.stage === "ready") && entry.version === null) return false;
  if (entry.stage === "error" && entry.failure === null) return false;
  return true;
}

/** 창이 셸에게 시킬 수 있는 일. 확인과 내려받기와 재시작, 그 셋뿐이다. */
export type DesktopShellUpdateCommandKind = "check" | "download" | "restart";

export interface DesktopShellUpdateCommandSnapshot {
  readonly command: DesktopShellUpdateCommandKind | null;
  /** 이 명령의 표. 셸이 같은 명령을 두 번 수행하지 않기 위한 값이다. */
  readonly commandId: string | null;
}

export const emptyDesktopShellUpdateCommand = (): DesktopShellUpdateCommandSnapshot => ({ command: null, commandId: null });

const SHELL_UPDATE_COMMANDS: readonly DesktopShellUpdateCommandKind[] = ["check", "download", "restart"];
const SHELL_UPDATE_COMMAND_ID_SHAPE = /^[A-Za-z0-9._-]{1,128}$/u;

export function isDesktopShellUpdateCommandSnapshot(value: unknown): value is DesktopShellUpdateCommandSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  const keys = Object.keys(entry).sort();
  if (keys.length !== 2 || keys.join(",") !== "command,commandId") return false;
  if (entry.command === null && entry.commandId === null) return true;
  if (typeof entry.command !== "string" || !SHELL_UPDATE_COMMANDS.includes(entry.command as DesktopShellUpdateCommandKind)) return false;
  return typeof entry.commandId === "string" && SHELL_UPDATE_COMMAND_ID_SHAPE.test(entry.commandId);
}

/** 창이 보내는 명령 요청. 표는 서버가 붙인다 — 창이 고른 표를 믿으면 한 창이 다른 창의 명령을 덮어쓸 수 있다. */
export function isDesktopShellUpdateCommandRequest(value: unknown): value is { readonly command: DesktopShellUpdateCommandKind } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (Object.keys(entry).length !== 1) return false;
  return typeof entry.command === "string" && SHELL_UPDATE_COMMANDS.includes(entry.command as DesktopShellUpdateCommandKind);
}

export const DESKTOP_SHELL_UPDATE_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "GET",
    path: DESKTOP_SHELL_UPDATE_PATH,
    summary: "Read what the shell that owns this window knows about its own update.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "PUT",
    path: DESKTOP_SHELL_UPDATE_PATH,
    summary: "Publish the owning shell's own update state.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "POST",
    path: DESKTOP_SHELL_UPDATE_COMMAND_PATH,
    summary: "Ask the owning shell to check, download, or install its own update.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "GET",
    path: DESKTOP_SHELL_UPDATE_COMMAND_PATH,
    summary: "Read the pending shell update command.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "GET",
    path: DESKTOP_SHELL_UPDATE_COMMAND_EVENTS_PATH,
    summary: "Stream shell update commands the owning shell must perform.",
    category: "Desktop",
    gate: "origin-strict",
    transport: "sse",
  },
];

interface DesktopShellUpdateRouteDeps {
  readonly getUpdate: (req: http.IncomingMessage) => DesktopShellUpdateSnapshot;
  readonly setUpdate: (req: http.IncomingMessage, snapshot: DesktopShellUpdateSnapshot) => void;
  readonly getCommand: (req: http.IncomingMessage) => DesktopShellUpdateCommandSnapshot;
  readonly requestCommand: (req: http.IncomingMessage, command: DesktopShellUpdateCommandKind) => void;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly subscribeCommand: (req: http.IncomingMessage, res: http.ServerResponse, snapshot: DesktopShellUpdateCommandSnapshot) => void;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly writeNoContent: (res: http.ServerResponse) => void;
}

export function createDesktopShellUpdateRouter(deps: DesktopShellUpdateRouteDeps): (context: DesktopRouteContext) => Promise<boolean> {
  const paths = new Set<string>([DESKTOP_SHELL_UPDATE_PATH, DESKTOP_SHELL_UPDATE_COMMAND_PATH, DESKTOP_SHELL_UPDATE_COMMAND_EVENTS_PATH]);
  return async ({ req, res, pathname }) => {
    if (!paths.has(pathname)) return false;
    if (!deps.isAuthorized(req)) {
      deps.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    if (pathname === DESKTOP_SHELL_UPDATE_PATH) {
      if (req.method === "GET") {
        deps.writeJson(res, 200, deps.getUpdate(req));
        return true;
      }
      if (req.method !== "PUT") {
        deps.writeJson(res, 405, { error: "Method not allowed" });
        return true;
      }
      const body = await deps.readJsonBody<unknown>(req);
      if (!isDesktopShellUpdateSnapshot(body)) {
        deps.writeJson(res, 400, { error: "invalid_desktop_shell_update" });
        return true;
      }
      deps.setUpdate(req, body);
      deps.writeNoContent(res);
      return true;
    }
    if (pathname === DESKTOP_SHELL_UPDATE_COMMAND_PATH) {
      if (req.method === "GET") {
        deps.writeJson(res, 200, deps.getCommand(req));
        return true;
      }
      if (req.method !== "POST") {
        deps.writeJson(res, 405, { error: "Method not allowed" });
        return true;
      }
      const body = await deps.readJsonBody<unknown>(req);
      if (!isDesktopShellUpdateCommandRequest(body)) {
        deps.writeJson(res, 400, { error: "invalid_desktop_shell_update_command" });
        return true;
      }
      deps.requestCommand(req, body.command);
      deps.writeNoContent(res);
      return true;
    }
    if (req.method !== "GET") {
      deps.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    deps.subscribeCommand(req, res, deps.getCommand(req));
    return true;
  };
}
