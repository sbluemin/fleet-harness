import type http from "node:http";

import { DESKTOP_SCREEN_PERMISSION_PATH, isDesktopScreenPermissionSnapshot, type BrowserSurfaceModeKind, type DesktopScreenPermissionReason } from "@fleet-console/protocol/desktop";
import { catalogEntry } from "../transport/catalog-entry.js";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";

interface DesktopRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly pathname: string;
}

interface DesktopHttpDeps {
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}

interface DesktopMutationDeps extends DesktopHttpDeps {
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeNoContent: (res: http.ServerResponse) => void;
}

function rejectDesktopRequest(deps: Pick<DesktopHttpDeps, "writeJson">, res: http.ServerResponse, status: number, error: string): true {
  deps.writeJson(res, status, { error });
  return true;
}

const desktopStrictPut = catalogEntry("Desktop", "PUT", "origin-strict");
const desktopStrictStream = catalogEntry("Desktop", "GET", "origin-strict", "sse");

export const DESKTOP_SCREEN_PERMISSION_API_CATALOG: readonly ApiCatalogEntry[] = [
  desktopStrictPut(
    DESKTOP_SCREEN_PERMISSION_PATH,
    "Record the screen-recording permission reason from the Desktop main process. The renderer cannot set it.",
  ),
];

interface DesktopScreenPermissionRouteDeps extends Omit<DesktopMutationDeps, "isAuthorized"> {
  readonly setReason: (reason: DesktopScreenPermissionReason | null) => void;
  readonly isLoopback: (req: http.IncomingMessage) => boolean;
  /**
   * Desktop 메인 프로세스의 보고. 렌더러는 User-Agent를 바꾸지 못하고 Sec-Fetch-Site를 지우지 못한다.
   */
  readonly isShellReport: (req: http.IncomingMessage) => boolean;
}

export function createDesktopScreenPermissionRouter(deps: DesktopScreenPermissionRouteDeps): (context: DesktopRouteContext) => Promise<boolean> {
  return async ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_SCREEN_PERMISSION_PATH) return false;
    if (!deps.isLoopback(req)) {
      return rejectDesktopRequest(deps, res, 404, "not_found");
    }
    if (req.method !== "PUT") {
      return rejectDesktopRequest(deps, res, 405, "Method not allowed");
    }
    if (!deps.isShellReport(req)) {
      return rejectDesktopRequest(deps, res, 401, "unauthorized");
    }
    const body = await deps.readJsonBody<unknown>(req);
    if (!isDesktopScreenPermissionSnapshot(body)) {
      return rejectDesktopRequest(deps, res, 400, "invalid_desktop_screen_permission");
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
 * 게시가 도착할 때마다 그 창의 Objective SSE에 실리는 이벤트. SSE를 여는 구 앱만 받는다.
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

interface DesktopShellRouteDeps extends DesktopMutationDeps {
  readonly setShell: (req: http.IncomingMessage, snapshot: DesktopShellSnapshot) => void;
  /** 루프백 게시가 받아들여진 뒤. 관리 창 증명을 기록하는 쪽은 서버다. */
  readonly onPublished?: (req: http.IncomingMessage) => void;
}

export const DESKTOP_SHELL_API_CATALOG: readonly ApiCatalogEntry[] = [
  desktopStrictPut(
    DESKTOP_SHELL_PATH,
    "Publish the console the attached Desktop launched, so this window can go back to it.",
  ),
];

export function createDesktopShellRouter(deps: DesktopShellRouteDeps): (context: DesktopRouteContext) => Promise<boolean> {
  return async ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_SHELL_PATH) return false;
    if (req.method !== "PUT") {
      return rejectDesktopRequest(deps, res, 405, "Method not allowed");
    }
    if (!deps.isAuthorized(req)) {
      return rejectDesktopRequest(deps, res, 401, "unauthorized");
    }
    const body = await deps.readJsonBody<unknown>(req);
    if (!isDesktopShellSnapshot(body)) {
      return rejectDesktopRequest(deps, res, 400, "invalid_desktop_shell");
    }
    deps.setShell(req, body);
    deps.onPublished?.(req);
    deps.writeNoContent(res);
    return true;
  };
}

/** 기존 셸의 읽기 전용 호환 경로. 원격 세션에도 노출되므로 새 요청은 절대 싣지 않는다. */
export const DESKTOP_UPDATE_EVENTS_PATH = "/api/v1/desktop/update/events";
export const DESKTOP_UPDATE_EVENT = "desktop:update";

type DesktopUpdateRequestSnapshot = { readonly requestedVersion: null; readonly requestId: null };

interface DesktopUpdateRouteDeps extends DesktopHttpDeps {
  readonly subscribe: (res: http.ServerResponse, snapshot: DesktopUpdateRequestSnapshot) => void;
}

export const DESKTOP_UPDATE_API_CATALOG: readonly ApiCatalogEntry[] = [
  desktopStrictStream(
    DESKTOP_UPDATE_EVENTS_PATH,
    "Serve the empty legacy Desktop update stream.",
  ),
];

export function createDesktopUpdateRouter(deps: DesktopUpdateRouteDeps): (context: DesktopRouteContext) => boolean {
  return ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_UPDATE_EVENTS_PATH) return false;
    if (req.method !== "GET") {
      return rejectDesktopRequest(deps, res, 405, "Method not allowed");
    }
    if (!deps.isAuthorized(req)) {
      return rejectDesktopRequest(deps, res, 401, "unauthorized");
    }
    const snapshot: DesktopUpdateRequestSnapshot = { requestedVersion: null, requestId: null };
    deps.subscribe(res, snapshot);
    return true;
  };
}
