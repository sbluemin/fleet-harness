import fs from "node:fs";
import path from "node:path";

/**
 * Desktop이 소유한 화면 번들의 사용자 지정 앱 스킴(`fleet-desktop://app`).
 *
 * - 특권 등록은 `app.whenReady()` 전에 호출해야 한다(`registerDesktopAppScheme`).
 * - 정적 파일 응답은 `dist/screen/` 아래 실제 파일만 경로 포함·심볼릭 링크 검사를 거쳐
 *   `Content-Security-Policy`와 `X-Content-Type-Options: nosniff`와 함께 돌려준다.
 * - `/s/<connectionId>/api/v1/…` 중계 경로는 다음 임무(서버 승인)에서 연결하고, 등록되지 않은
 *   연결 id는 404로 답한다.
 * - 화면 세션의 `webRequest.onBeforeRequest`는 `fleet-desktop://app` 밖의 모든 요청을 막는다.
 */

export const DESKTOP_APP_SCHEME = "fleet-desktop";
export const DESKTOP_APP_HOST = "app";
export const DESKTOP_APP_ORIGIN = `${DESKTOP_APP_SCHEME}://${DESKTOP_APP_HOST}`;
export const DESKTOP_SCREEN_ENTRY_URL = `${DESKTOP_APP_ORIGIN}/index.html`;
export const DESKTOP_SCREEN_PARTITION = "persist:fleet-desktop-screen";

/** 브리지 요청을 보낼 수 있는 Desktop 자기 문서 경로. */
export const DESKTOP_APP_ALLOWED_DOCUMENTS: ReadonlySet<string> = new Set([
  "/",
  "/index.html",
  "/diagnostic.html",
  "/browser-window.html",
]);

/**
 * `standard`·`secure`·`supportFetchAPI`·`stream`에 더해 ES 모듈(`<script type="module">`) 적재를 위해
 * `corsEnabled: true`를 켠다.
 */
export const DESKTOP_APP_PRIVILEGED_SCHEME = {
  scheme: DESKTOP_APP_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
  },
} as const;

export const DESKTOP_APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

const CONNECTION_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

export interface PrivilegedSchemeRegistrar {
  registerSchemesAsPrivileged(
    customSchemes: Array<{
      scheme: string;
      privileges?: {
        standard?: boolean;
        secure?: boolean;
        supportFetchAPI?: boolean;
        corsEnabled?: boolean;
        stream?: boolean;
      };
    }>,
  ): void;
}

/** `app.whenReady()` 전에 한 번 호출해 `fleet-desktop`을 특권 스킴으로 등록한다. */
export function registerDesktopAppScheme(registrar: PrivilegedSchemeRegistrar): void {
  registrar.registerSchemesAsPrivileged([{ ...DESKTOP_APP_PRIVILEGED_SCHEME, privileges: { ...DESKTOP_APP_PRIVILEGED_SCHEME.privileges } }]);
}

/** 정확히 `fleet-desktop://app` 출처인지 검사한다. */
export function isDesktopAppOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === `${DESKTOP_APP_SCHEME}:`
      && parsed.hostname === DESKTOP_APP_HOST
      && parsed.port === ""
      && parsed.origin === DESKTOP_APP_ORIGIN;
  } catch {
    return false;
  }
}

/** 화면 문서 항해 울타리: `fleet-desktop://app` 안으로만 허용한다. */
export function isAllowedDesktopScreenUrl(url: string): boolean {
  return isDesktopAppOrigin(url);
}

/** 화면 세션 `onBeforeRequest` 관문: `fleet-desktop://app` 밖의 요청을 모두 차단한다. */
export function isAllowedScreenRequestUrl(url: string): boolean {
  return isDesktopAppOrigin(url);
}

/** `/s/<connectionId>/api/v1/…` 중계 경로를 분해한다. 계약 경로가 아니면 null. */
export interface ParsedRelayPath {
  readonly connectionId: string;
  readonly contractPath: string;
}

export function parseRelayPath(pathname: string): ParsedRelayPath | null {
  if (!pathname.startsWith("/s/")) return null;
  const rest = pathname.slice(3);
  const slashIndex = rest.indexOf("/");
  if (slashIndex <= 0) return null;
  let connectionId: string;
  try {
    connectionId = decodeURIComponent(rest.slice(0, slashIndex));
  } catch {
    return null;
  }
  if (!CONNECTION_ID_PATTERN.test(connectionId)) return null;
  const contractPath = rest.slice(slashIndex);
  if (!contractPath.startsWith("/api/v1/")) return null;
  return { connectionId, contractPath };
}

export type DesktopRelayHandler = (
  request: Request,
  target: ParsedRelayPath,
) => Response | Promise<Response>;

export interface DesktopAppProtocolHandlerOptions {
  readonly screenDistDir: string;
  /** 다음 임무에서 연결할 서버 중계 처리기. 없거나 등록되지 않은 연결은 404. */
  readonly relayHandler?: DesktopRelayHandler;
  readonly log?: (message: string) => void;
}

export function createDesktopAppProtocolHandler(
  options: DesktopAppProtocolHandlerOptions,
): (request: Request) => Promise<Response> {
  const rootDir = path.resolve(options.screenDistDir);

  return async (request: Request): Promise<Response> => {
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return textResponse(400, "Bad Request");
    }

    if (parsed.protocol !== `${DESKTOP_APP_SCHEME}:` || parsed.hostname !== DESKTOP_APP_HOST || parsed.port !== "") {
      return textResponse(404, "Not Found");
    }

    // 중계 자리: /s/ 아래는 등록된 연결 id + /api/v1/ 계약 경로만 중계 처리기에 넘기고, 그 외는 404.
    if (parsed.pathname === "/s" || parsed.pathname.startsWith("/s/")) {
      const target = parseRelayPath(parsed.pathname);
      if (!target || !options.relayHandler) {
        return textResponse(404, "Not Found");
      }
      return options.relayHandler(request, target);
    }

    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return textResponse(405, "Method Not Allowed");
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(parsed.pathname);
    } catch {
      return textResponse(400, "Bad Request");
    }
    if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
      return textResponse(403, "Forbidden");
    }

    const relative = decodedPath.replace(/^\/+/u, "") || "index.html";
    const resolved = path.resolve(rootDir, relative);
    if (!isContainedPath(rootDir, resolved)) {
      options.log?.(`app-scheme blocked path traversal: ${parsed.pathname}`);
      return textResponse(403, "Forbidden");
    }

    let canonicalRoot: string;
    let canonicalTarget: string;
    try {
      canonicalRoot = fs.realpathSync(rootDir);
      canonicalTarget = fs.realpathSync(resolved);
    } catch {
      return textResponse(404, "Not Found");
    }
    if (!isContainedPath(canonicalRoot, canonicalTarget)) {
      options.log?.(`app-scheme blocked symlink escape: ${parsed.pathname}`);
      return textResponse(403, "Forbidden");
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(canonicalTarget);
    } catch {
      return textResponse(404, "Not Found");
    }
    if (!stat.isFile()) {
      return textResponse(404, "Not Found");
    }

    const body = method === "HEAD" ? null : fs.readFileSync(canonicalTarget);
    const ext = path.extname(canonicalTarget).toLowerCase();
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": DESKTOP_APP_CSP,
        "Cache-Control": "no-store",
      },
    });
  };
}

export interface ScreenRequestGateSession {
  webRequest: {
    onBeforeRequest(
      filter: { readonly urls: readonly string[] },
      listener: (
        details: { readonly url: string },
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void;
  };
}

export interface ScreenRequestGateOptions {
  readonly onBlocked?: (blockedOriginOrScheme: string) => void;
}

/**
 * 화면 세션의 모든 네트워크 요청을 `fleet-desktop://app` 안으로 가둔다.
 * 밖으로 나가는 HTTP·HTTPS·WS·WSS·file·다른 스킴 요청은 전부 취소한다.
 */
export function installScreenSessionRequestGate(
  targetSession: ScreenRequestGateSession,
  options: ScreenRequestGateOptions = {},
): void {
  targetSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    if (isAllowedScreenRequestUrl(details.url)) {
      callback({ cancel: false });
      return;
    }
    options.onBlocked?.(safeRequestOrigin(details.url));
    callback({ cancel: true });
  });
}

function isContainedPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function textResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

function safeRequestOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin !== "null" ? parsed.origin : parsed.protocol;
  } catch {
    return "invalid_url";
  }
}
