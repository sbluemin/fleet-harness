import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

import { PUBLIC_READ_ADDRESSES } from "@fleet-console/protocol/api/public-addresses";

import { CONNECTION_ID_PATTERN, parsePopupSlotUrl } from "../bridge/index.js";

/**
 * Desktop이 소유한 화면 번들의 사용자 지정 앱 스킴(`fleet-desktop://app`).
 *
 * - 특권 등록은 `app.whenReady()` 전에 호출해야 한다(`registerDesktopAppScheme`).
 * - 정적 파일 응답은 `dist/screen/` 아래 실제 파일만 경로 포함·심볼릭 링크 검사를 거쳐
 *   `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`와
 *   함께 돌려준다.
 * - `/s/` 밖이고 실제 파일이 없는 GET 경로 가운데 마지막 조각에 확장자가 없으면 SPA 라우팅을 위해
 *   `index.html`로 되돌린다. 확장자가 있는 없는 파일은 404다.
 * - `/s/<connectionId>/api/v1/…` 중계 경로는 다음 임무(서버 승인)에서 연결하고, 등록되지 않은
 *   연결 id는 404로 답한다.
 * - 화면 세션의 요청 관문은 `fleet-desktop://app`과 계약 7절의 `PUBLIC_READ_ADDRESSES`
 *   (정확 일치 GET, 쿠키·자격 제거, 목록 밖 리다이렉트 차단) 외의 모든 요청을 막는다.
 */

export const DESKTOP_APP_SCHEME = "fleet-desktop";
export const DESKTOP_APP_HOST = "app";
export const DESKTOP_APP_ORIGIN = `${DESKTOP_APP_SCHEME}://${DESKTOP_APP_HOST}`;
/** Desktop 화면의 라우터 기준 경로(`shell.routeBase`, `""` 또는 `/` 시작·끝 `/` 없음). */
export const DESKTOP_APP_ROUTE_BASE = "";
export const DESKTOP_SCREEN_ENTRY_URL = `${DESKTOP_APP_ORIGIN}${DESKTOP_APP_ROUTE_BASE}/index.html`;
export const DESKTOP_COMPANION_OVERLAY_URL = `${DESKTOP_APP_ORIGIN}/companion-overlay.html`;
export const DESKTOP_COMPANION_CHAT_URL = `${DESKTOP_APP_ORIGIN}/companion-chat.html`;
export const DESKTOP_SCREEN_PARTITION = "persist:fleet-desktop-screen";
/**
 * 떼어낸 브라우저 창 문서(`browser-window.html`) 전용 세션 파티션.
 * 화면 문서와 같은 출처(`fleet-desktop://app`)를 쓰더라도 세션을 분리해 `/s/<connectionId>` 중계
 * 처리기를 아예 걸지 않는다 — 주소가 아니라 구조로 서버 중계 접근을 차단한다.
 */
export const DESKTOP_DETACHED_WINDOW_PARTITION = "fleet-desktop-detached";

/**
 * 특권 스킴 설정의 단일 정의.
 * - Electron 43.1.0 macOS 실측 결과 `corsEnabled` 없이도 중첩 ES 모듈(`<script type="module">`)과
 *   공개 읽기 주소 `fetch`가 정상 동작하므로 `corsEnabled`는 넣지 않는다.
 * - `codeCache`는 지금 켜지 않는다. 실제 화면 번들이 실린 뒤 두 번째 기동 적재 시간을
 *   `codeCache: true`와 비교 실측할 때 이 한 곳만 바꿔 잰다.
 */
export const DESKTOP_APP_PRIVILEGED_SCHEME = {
  scheme: DESKTOP_APP_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
  },
} as const;

const PUBLIC_READ_ADDRESS_SET: ReadonlySet<string> = new Set(PUBLIC_READ_ADDRESSES);

const CONNECT_SRC_SOURCES = ["'self'", ...PUBLIC_READ_ADDRESSES].join(" ");

/**
 * `runtime/fleet-core/core/host/transport/http-infra.ts`의 `CONSOLE_SECURITY_HEADERS`에 맞추되,
 * Desktop에서는 소켓을 메인이 중계하므로 `ws:`·`wss:`를 열지 않고 `img.shields.io`도 열지 않는다.
 * 바깥 `connect-src` 항목은 계약 7절의 `PUBLIC_READ_ADDRESSES`에서만 가져온다(항목 추가는 계약 개정).
 *
 * `script-src`·`worker-src`·`style-src`·`font-src`는 앱 자산 경로(`/assets/`, `/theme-boot.js`,
 * `/popup.css`)로 좁혀 같은 출처의 `/s/<connectionId>/…`·`/chrome-frames/…` 응답이 스크립트·워커·
 * 스타일·글꼴로 실행되지 못하게 막는다. 정적 자산 경로는 3xx 리다이렉트를 절대 내지 않으므로
 * CSP3 리다이렉트 뒤 경로 무시 규칙으로 우회할 수 없다.
 */
export const DESKTOP_APP_CSP = [
  "default-src 'self'",
  `script-src ${DESKTOP_APP_ORIGIN}/assets/ ${DESKTOP_APP_ORIGIN}/theme-boot.js`,
  `style-src ${DESKTOP_APP_ORIGIN}/assets/ ${DESKTOP_APP_ORIGIN}/popup.css 'unsafe-inline'`,
  "img-src 'self' data: blob:",
  `font-src ${DESKTOP_APP_ORIGIN}/assets/ data:`,
  `connect-src ${CONNECT_SRC_SOURCES}`,
  "object-src 'none'",
  "frame-src 'none'",
  `worker-src ${DESKTOP_APP_ORIGIN}/assets/ blob:`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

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
        codeCache?: boolean;
      };
    }>,
  ): void;
}

/** `app.whenReady()` 전에 한 번 호출해 `fleet-desktop`을 특권 스킴으로 등록한다. */
export function registerDesktopAppScheme(registrar: PrivilegedSchemeRegistrar): void {
  registrar.registerSchemesAsPrivileged([
    { ...DESKTOP_APP_PRIVILEGED_SCHEME, privileges: { ...DESKTOP_APP_PRIVILEGED_SCHEME.privileges } },
  ]);
}

/**
 * 정확히 `fleet-desktop://app` 출처인지 검사한다.
 * Node.js의 WHATWG URL 파서는 사용자 지정 스킴의 `parsed.origin`을 `"null"`로 돌려주므로
 * 프로토콜·호스트·포트·사용자 정보를 직접 대조한다.
 */
export function isDesktopAppOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === `${DESKTOP_APP_SCHEME}:`
      && parsed.hostname === DESKTOP_APP_HOST
      && parsed.port === ""
      && parsed.username === ""
      && parsed.password === "";
  } catch {
    return false;
  }
}

/** 주 화면 문서의 허용 SPA 라우트 접두(`runtime/fleet-screen/core/client/src/app/app.tsx` `SCREEN_ROUTE_PATHS`). */
export const ALLOWED_MAIN_SCREEN_SPA_ROUTES = ["/objectives", "/settings"] as const;

/**
 * `fleet-desktop://app` URL에서 WHATWG URL 정규화 전 원문 경로를 검증해
 * 탐색 우회(`.·..`, 인코딩된 `/`·`\`, 제어문자·NUL, 이중 인코딩, 중간 `//`)를 거른 뒤
 * 정규화된 pathname을 돌려준다.
 */
function parseSafeDesktopAppPathname(url: string): string | null {
  if (!isDesktopAppOrigin(url)) return null;
  const qIndex = url.indexOf("?");
  const hIndex = url.indexOf("#");
  const pathEnd = qIndex >= 0 && hIndex >= 0
    ? Math.min(qIndex, hIndex)
    : qIndex >= 0
      ? qIndex
      : hIndex >= 0
        ? hIndex
        : url.length;
  const beforeQuery = url.slice(0, pathEnd);
  if (beforeQuery.includes("\\") || CONTROL_OR_NUL_PATTERN.test(beforeQuery)) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const rawParts = extractRawAppPathAndSearch(url);
  if (rawParts) {
    const rawSegments = rawParts.pathname.slice(1).split("/");
    for (let i = 0; i < rawSegments.length; i += 1) {
      const segment = rawSegments[i]!;
      if (segment.length === 0) {
        if (i === rawSegments.length - 1) continue;
        return null;
      }
      if (decodeSafeSegment(segment) === null) return null;
    }
  }

  return parsed.pathname;
}

function isAllowedMainSpaRoutePath(pathname: string): boolean {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/u, "") : pathname;
  for (const prefix of ALLOWED_MAIN_SCREEN_SPA_ROUTES) {
    if (trimmed === prefix) return true;
    if (trimmed.startsWith(`${prefix}/`) && isExtensionlessSpaPath(trimmed)) return true;
  }
  return false;
}

/** 주 화면 문서 허용 경로(`/`, `/index.html`, SPA 라우트 `/objectives`·`/settings`). */
export function isAllowedMainScreenDocumentUrl(url: string): boolean {
  const pathname = parseSafeDesktopAppPathname(url);
  if (pathname === null) return false;
  return pathname === "/"
    || pathname === "/index.html"
    || isAllowedMainSpaRoutePath(pathname);
}

/** 떼어낸 브라우저 창 문서 허용 경로(`/browser-window.html`). */
export function isAllowedDetachedWindowDocumentUrl(url: string): boolean {
  const pathname = parseSafeDesktopAppPathname(url);
  if (pathname === null) return false;
  return pathname === "/browser-window.html";
}

/** 팝업 층 슬롯 문서 허용 경로(`/popup.html?slot=<primary|guard|toast|rail>`). */
export function isAllowedPopupSlotDocumentUrl(url: string): boolean {
  const pathname = parseSafeDesktopAppPathname(url);
  if (pathname !== "/popup.html") return false;
  return parsePopupSlotUrl(url, DESKTOP_APP_ORIGIN) !== null;
}

/** 데스크톱 컴패니언 투명 오버레이 문서 허용 경로(`/companion-overlay.html`). */
export function isAllowedCompanionOverlayDocumentUrl(url: string): boolean {
  const pathname = parseSafeDesktopAppPathname(url);
  if (pathname === null) return false;
  return pathname === "/companion-overlay.html";
}

/** 데스크톱 컴패니언 별도 대화 창 문서 허용 경로(`/companion-chat.html`). */
export function isAllowedCompanionChatDocumentUrl(url: string): boolean {
  const pathname = parseSafeDesktopAppPathname(url);
  if (pathname === null) return false;
  return pathname === "/companion-chat.html";
}

export type DesktopAppDocumentKind =
  | "any"
  | "main"
  | "detached"
  | "popup"
  | "companion-overlay"
  | "companion-chat";

/**
 * `fleet-desktop://app` 안의 앱 문서 경로인지 판정하는 단일 규칙.
 * 이동 울타리(`window-policy.ts`·`popup-layer-pool.ts`·세션 요청 관문), 다리 인가(`screen-bridge.ts`),
 * 창 미리보기 캡처 범위 검사(`computer-capture.ts`)가 모두 이 한 함수를 같이 쓴다.
 *
 * - `"main"`: `/`, `/index.html`, SPA 라우트 `/objectives`(·하위), `/settings`(·하위)
 * - `"detached"`: `/browser-window.html`
 * - `"popup"`: `/popup.html?slot=<primary|guard|toast|rail>`
 * - `"companion-overlay"`: `/companion-overlay.html`
 * - `"companion-chat"`: `/companion-chat.html`
 * - `"any"`(기본값): 위 다섯 중 하나
 *
 * `/s/…` 중계, `/chrome-frames/…`, 정적 자산(`/assets/…`), 탐색 우회(`..`·`%2e`·`\`·`//`),
 * 그 밖의 경로와 다른 출처는 모두 거절한다.
 */
export function isAllowedDesktopDocumentUrl(
  url: string,
  kind: DesktopAppDocumentKind = "any",
): boolean {
  if (kind === "main") return isAllowedMainScreenDocumentUrl(url);
  if (kind === "detached") return isAllowedDetachedWindowDocumentUrl(url);
  if (kind === "popup") return isAllowedPopupSlotDocumentUrl(url);
  if (kind === "companion-overlay") return isAllowedCompanionOverlayDocumentUrl(url);
  if (kind === "companion-chat") return isAllowedCompanionChatDocumentUrl(url);
  return isAllowedMainScreenDocumentUrl(url)
    || isAllowedPopupSlotDocumentUrl(url)
    || isAllowedDetachedWindowDocumentUrl(url)
    || isAllowedCompanionOverlayDocumentUrl(url)
    || isAllowedCompanionChatDocumentUrl(url);
}

/** 화면 문서 항해 울타리 별칭(`isAllowedDesktopDocumentUrl(url, "any")`). */
export function isAllowedDesktopScreenUrl(url: string): boolean {
  return isAllowedDesktopDocumentUrl(url, "any");
}

function isRelayOrChromeFramesAppPath(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  const candidates = [parsed.pathname];
  const rawParts = extractRawAppPathAndSearch(rawUrl);
  if (rawParts) {
    candidates.push(rawParts.pathname);
    try {
      candidates.push(decodeURIComponent(rawParts.pathname));
    } catch {
      return true;
    }
  }
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    if (
      lower === "/s"
      || lower.startsWith("/s/")
      || lower === "/chrome-frames"
      || lower.startsWith("/chrome-frames/")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Electron `webRequest.onBeforeRequest`의 `details.resourceType` 기준 `/s/`·`/chrome-frames/` 차단 목록.
 * Chromium은 사용자 지정 스킴(`fleet-desktop://`)의 `protocol.handle` 요청에 `Sec-Fetch-*` 헤더를
 * 싣지 않으므로, 브라우저 프로세스의 `webRequest` `resourceType`으로 문서·프레임·스크립트·스타일·객체
 * 용도의 중계 접근을 원천 차단한다(`xhr`[fetch·EventSource], `image`, `media`, `other`만 허용).
 */
const BLOCKED_RELAY_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  "mainFrame",
  "subFrame",
  "script",
  "stylesheet",
  "object",
  "font",
  "cspReport",
  "ping",
]);

/**
 * 계약 7절의 공개 읽기 주소(`PUBLIC_READ_ADDRESSES`)에 대한 정확 일치 검사.
 * 쿼리·하위 경로·다른 호스트·POST 등 다른 메서드는 전부 거절한다(CORS 프리플라이트 OPTIONS만 예외).
 */
export function isAllowedPublicReadRequest(url: string, method: string): boolean {
  if (!PUBLIC_READ_ADDRESS_SET.has(url)) return false;
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "OPTIONS";
}

/**
 * Chromium 내장 개발자 도구 로컬 자산(`devtools://devtools/bundled/…`, `devtools://theme/…`).
 * Electron 43.1.0 실측에서 `<all_urls>` 관문이 이 스킴을 막으면 개발자 도구가 `ERR_BLOCKED_BY_CLIENT`로
 * 열리지 않는다. 세션 밖 네트워크로 나가지 않는 내장 경로만 통과시킨다.
 */
function isBuiltinDevToolsUrl(url: string): boolean {
  return url.startsWith("devtools://devtools/bundled/") || url.startsWith("devtools://theme/");
}

/**
 * 화면 세션 `onBeforeRequest` 관문 판정:
 * `fleet-desktop://app`, 세션 밖으로 나가지 않는 내장 개발자 도구 자산, 그리고 계약 7절
 * `PUBLIC_READ_ADDRESSES`(정확 일치 GET, `allowPublicRead`가 켜진 화면 세션만)만 통과시킨다.
 * `resourceType`이 주어지면 모든 `subFrame`, 비앱 문서 `mainFrame`, 그리고 `/s/`·`/chrome-frames/`에
 * 대한 문서·스크립트·스타일·객체 요청을 차단한다.
 */
export function isAllowedScreenRequestUrl(
  url: string,
  method = "GET",
  options: { readonly allowPublicRead?: boolean; readonly resourceType?: string } = {},
): boolean {
  if (isBuiltinDevToolsUrl(url)) return true;
  const resourceType = options.resourceType;
  if (isDesktopAppOrigin(url)) {
    if (resourceType === "subFrame") return false;
    if (resourceType === "mainFrame") return isAllowedDesktopScreenUrl(url);
    if (resourceType !== undefined && isRelayOrChromeFramesAppPath(url)) {
      return !BLOCKED_RELAY_RESOURCE_TYPES.has(resourceType);
    }
    return true;
  }
  if (options.allowPublicRead === false) return false;
  if (resourceType !== undefined && BLOCKED_RELAY_RESOURCE_TYPES.has(resourceType)) return false;
  return isAllowedPublicReadRequest(url, method);
}

/**
 * `/s/<connectionId>/api/v1/…` 중계 경로의 검증 완료 결과.
 * 다음 임무의 중계 처리기는 `request.url`을 다시 파싱하지 않고 이 값만 사용한다.
 */
export interface ParsedRelayPath {
  readonly connectionId: string;
  /** 검사를 통과한 원문 계약 경로(`/api/v1/…`, 쿼리 미포함). 메인은 재인코딩·재정규화하지 않는다. */
  readonly contractPath: string;
  /** 원문 쿼리 문자열(`?…` 또는 `""`). 경로 판정에 쓰지 않고 상류로 그대로 넘긴다. */
  readonly search: string;
}

const CONTROL_OR_NUL_PATTERN = /[\u0000-\u001f\u007f]/u;
const PERCENT_HEX_PATTERN = /%[0-9a-fA-F]{2}/u;
const MAX_DOUBLE_DECODE_PASSES = 4;

/**
 * 문서가 중계 경로(`/s/<connectionId>/api/v1/…`)로 보낼 수 없는 계약 경로 목록.
 * HTTP 중계와 이벤트 스트림 열기가 모두 같은 `validateRelayContractPath`/`parseRelayPath`를 지난다.
 * `/api/v1/desktop/update-manager`는 신선한 로컬 관리 증명을 갖춘 메인 전용이다.
 * `/api/v1/join`은 메인이 직접 실행하는 붙기·다시 열기·서버 추가 전용이다(계약 7.1).
 */
export const RELAY_BLOCKED_CONTRACT_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/join",
  "/api/v1/desktop/update-manager",
]);

/**
 * 경로 조각 하나를 디코딩하며 탐색 우회(`.·..`, 인코딩된 `/`·`\`, 제어문자·NUL, 잘못된 `%` 인코딩,
 * 이중 인코딩으로 위험 문자에 도달하는 값)를 검사하고, 안전하면 최종 디코딩 문자열을 돌려준다.
 *
 * 이중 인코딩 정책: 상류에는 원문 경로를 재인코딩 없이 그대로 넘기므로 서버가 한 번만 디코딩하면
 * `%252e%252e`는 리터럴이지만, 두 번 디코딩하는 경로를 원천 차단하기 위해 반복 디코딩했을 때
 * `.`·`..`·`/`·`\`·제어문자로 풀리거나 과도하게 중첩된 인코딩은 모두 거절한다.
 */
function decodeSafeSegment(rawSegment: string): string | null {
  if (rawSegment.length === 0) return null;
  if (rawSegment.includes("\\") || CONTROL_OR_NUL_PATTERN.test(rawSegment)) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return null;
  }

  const isUnsafeDecoded = (value: string): boolean =>
    value === "."
    || value === ".."
    || value.includes("/")
    || value.includes("\\")
    || CONTROL_OR_NUL_PATTERN.test(value);

  if (isUnsafeDecoded(decoded)) return null;

  // 1회 디코딩 뒤에도 유효한 %XX가 남아 있으면 이중 인코딩으로 위험 문자에 도달하는지 확인한다.
  let current = decoded;
  for (let pass = 0; pass < MAX_DOUBLE_DECODE_PASSES; pass += 1) {
    if (!PERCENT_HEX_PATTERN.test(current)) return current;
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      // 예: `100%25` -> `100%`처럼 리터럴 % 뒤에 16진 쌍이 아닌 경우.
      return current;
    }
    if (isUnsafeDecoded(next)) return null;
    if (next === current) return current;
    current = next;
  }
  return PERCENT_HEX_PATTERN.test(current) ? null : current;
}

function isBlockedRelayContractPath(decodedPath: string): boolean {
  const trimmed = decodedPath.length > 1 ? decodedPath.replace(/\/+$/u, "") : decodedPath;
  const lower = trimmed.toLowerCase();
  for (const blocked of RELAY_BLOCKED_CONTRACT_PATHS) {
    const blockedLower = blocked.toLowerCase();
    if (lower === blockedLower || lower.startsWith(`${blockedLower}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * 계약 경로(`/api/v1/…`)와 원문 쿼리 문자열을 검증한다.
 * HTTP 중계와 이벤트 스트림 열기가 모두 이 함수를 지난다.
 * 통과 시 원문 `contractPath`와 `search`를 재인코딩·재정규화 없이 그대로 돌려준다.
 */
export function validateRelayContractPath(
  contractPath: string,
  search = "",
): { readonly contractPath: string; readonly search: string } | null {
  if (!contractPath.startsWith("/api/v1/")) return null;
  if (contractPath.includes("\\") || CONTROL_OR_NUL_PATTERN.test(contractPath)) return null;
  if (search.length > 0 && (!search.startsWith("?") || /[\u0000\r\n]/u.test(search))) return null;

  const segments = contractPath.slice(1).split("/");
  if (segments.length < 3 || segments[0] !== "api" || segments[1] !== "v1") return null;

  const decodedSegments: string[] = [];
  for (const segment of segments) {
    const decoded = decodeSafeSegment(segment);
    if (decoded === null) return null;
    decodedSegments.push(decoded);
  }

  const normalizedDecodedPath = `/${decodedSegments.join("/")}`;
  if (isBlockedRelayContractPath(normalizedDecodedPath)) return null;

  return { contractPath, search };
}

/**
 * `/s/<connectionId>/api/v1/…` 경로와 원문 쿼리 문자열을 검증한다.
 * 경로 조각마다 디코딩 검사를 통과한 경우에만 원문 `contractPath`와 `search`를 그대로 돌려준다.
 */
export function parseRelayPath(pathname: string, search = ""): ParsedRelayPath | null {
  if (!pathname.startsWith("/s/")) return null;
  if (pathname.includes("\\") || CONTROL_OR_NUL_PATTERN.test(pathname)) return null;

  const rest = pathname.slice(3);
  const slashIndex = rest.indexOf("/");
  if (slashIndex <= 0) return null;

  const rawConnectionId = rest.slice(0, slashIndex);
  const connectionId = decodeSafeSegment(rawConnectionId);
  if (connectionId === null || !CONNECTION_ID_PATTERN.test(connectionId)) return null;

  const validated = validateRelayContractPath(rest.slice(slashIndex), search);
  if (!validated) return null;

  return { connectionId, contractPath: validated.contractPath, search: validated.search };
}

/**
 * `fleet-desktop://app/s/<connectionId>/api/v1/…` 원문 URL에서 WHATWG URL 정규화가
 * `..`·`%2e%2e`를 접기 전에 원문 경로와 쿼리를 떼어 `parseRelayPath`로 검증한다.
 */
export function parseRelayRequestUrl(rawUrl: string): ParsedRelayPath | null {
  if (!isDesktopAppOrigin(rawUrl)) return null;
  const rawParts = extractRawAppPathAndSearch(rawUrl);
  if (!rawParts) return null;
  return parseRelayPath(rawParts.pathname, rawParts.search);
}

export type DesktopRelayHandler = (
  request: Request,
  target: ParsedRelayPath,
) => Response | Promise<Response>;

export type DesktopChromeFramesHandler = (request: Request) => Response | Promise<Response>;

export interface DesktopAppProtocolHandlerOptions {
  readonly screenDistDir: string;
  /** 화면 세션 전용 서버 중계 처리기. 떼어낸 창 세션에는 절대 연결하지 않는다. */
  readonly relayHandler?: DesktopRelayHandler;
  /** 원격 브라우저 프레임 스트림(`/chrome-frames/…`) 처리기. */
  readonly chromeFramesHandler?: DesktopChromeFramesHandler;
  readonly log?: (message: string) => void;
}

export type DetachedWindowAppProtocolHandlerOptions = Omit<DesktopAppProtocolHandlerOptions, "relayHandler">;

/**
 * 떼어낸 브라우저 창 세션(`DESKTOP_DETACHED_WINDOW_PARTITION`) 전용 앱 스킴 처리기.
 * 정적 자산과 `/chrome-frames/…` 프레임 통로만 걸고 `/s/<connectionId>` 서버 중계 자리는
 * 구조적으로 연결하지 않는다.
 */
export function createDetachedWindowAppProtocolHandler(
  options: DetachedWindowAppProtocolHandlerOptions,
): (request: Request) => Promise<Response> {
  return createDesktopAppProtocolHandler({
    screenDistDir: options.screenDistDir,
    ...(options.chromeFramesHandler ? { chromeFramesHandler: options.chromeFramesHandler } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
}

export function createDesktopAppProtocolHandler(
  options: DesktopAppProtocolHandlerOptions,
): (request: Request) => Promise<Response> {
  const rootDir = path.resolve(options.screenDistDir);

  const serveFileFromRoot = (canonicalTarget: string, size: number, method: "GET" | "HEAD"): Response => {
    const ext = path.extname(canonicalTarget).toLowerCase();
    const headers: Record<string, string> = {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      "Content-Length": String(size),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": DESKTOP_APP_CSP,
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    };
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    const stream = fs.createReadStream(canonicalTarget);
    const body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
    return new Response(body, { status: 200, headers });
  };

  const resolveContainedFile = async (candidatePath: string): Promise<
    | { readonly kind: "ok"; readonly canonicalTarget: string; readonly size: number }
    | { readonly kind: "forbidden"; readonly reason: "traversal" | "symlink" }
    | { readonly kind: "missing" }
  > => {
    if (!isContainedPath(rootDir, candidatePath)) {
      return { kind: "forbidden", reason: "traversal" };
    }
    let canonicalRoot: string;
    let canonicalTarget: string;
    try {
      [canonicalRoot, canonicalTarget] = await Promise.all([
        fs.promises.realpath(rootDir),
        fs.promises.realpath(candidatePath),
      ]);
    } catch {
      return { kind: "missing" };
    }
    if (!isContainedPath(canonicalRoot, canonicalTarget)) {
      return { kind: "forbidden", reason: "symlink" };
    }
    try {
      const stat = await fs.promises.stat(canonicalTarget);
      if (!stat.isFile()) {
        return { kind: "missing" };
      }
      return { kind: "ok", canonicalTarget, size: stat.size };
    } catch {
      return { kind: "missing" };
    }
  };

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

    // 중계 자리: /s/ 아래는 원문 경로의 각 조각을 디코딩 검증해 계약 경로(/api/v1/…)만 중계 처리기에 넘기고, 그 외는 404.
    const rawParts = extractRawAppPathAndSearch(request.url);
    const rawPathname = rawParts?.pathname ?? null;
    if (
      parsed.pathname === "/s"
      || parsed.pathname.startsWith("/s/")
      || rawPathname === "/s"
      || (rawPathname !== null && rawPathname.startsWith("/s/"))
    ) {
      const target = parseRelayRequestUrl(request.url);
      if (!target || !options.relayHandler) {
        return textResponse(404, "Not Found");
      }
      return options.relayHandler(request, target);
    }

    // 원격 브라우저 프레임 스트림 자리: 한 번 쓰는 표로 검증하는 처리기에만 넘기고 SPA 되돌림으로 보내지 않는다.
    if (
      parsed.pathname === "/chrome-frames"
      || parsed.pathname.startsWith("/chrome-frames/")
      || rawPathname === "/chrome-frames"
      || (rawPathname !== null && rawPathname.startsWith("/chrome-frames/"))
    ) {
      if (!options.chromeFramesHandler) {
        return textResponse(404, "Not Found");
      }
      return options.chromeFramesHandler(request);
    }

    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return textResponse(405, "Method Not Allowed");
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPathname ?? parsed.pathname);
    } catch {
      return textResponse(400, "Bad Request");
    }
    if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
      return textResponse(403, "Forbidden");
    }

    // URL 표준화 전 원문 pathname에 상위 디렉터리 참조가 포함돼 있으면 되돌림 전에 차단한다.
    if (hasTraversalSegment(decodedPath)) {
      options.log?.(`app-scheme blocked path traversal: ${parsed.pathname}`);
      return textResponse(403, "Forbidden");
    }

    const relative = decodedPath.replace(/^\/+/u, "") || "index.html";
    const resolved = path.resolve(rootDir, relative);
    const direct = await resolveContainedFile(resolved);
    if (direct.kind === "forbidden") {
      options.log?.(`app-scheme blocked ${direct.reason}: ${parsed.pathname}`);
      return textResponse(403, "Forbidden");
    }
    if (direct.kind === "ok") {
      return serveFileFromRoot(direct.canonicalTarget, direct.size, method);
    }

    // SPA 문서 항해 되돌림: /s/ 밖이고 실제 파일이 없으며 마지막 경로 조각에 확장자가 없는 GET이면 index.html.
    if (method === "GET" && isExtensionlessSpaPath(decodedPath)) {
      const fallback = await resolveContainedFile(path.resolve(rootDir, "index.html"));
      if (fallback.kind === "ok") {
        return serveFileFromRoot(fallback.canonicalTarget, fallback.size, "GET");
      }
    }

    return textResponse(404, "Not Found");
  };
}

export interface ScreenRequestGateSession {
  webRequest: {
    onBeforeRequest(
      filter: { readonly urls: readonly string[] },
      listener: (
        details: { readonly url: string; readonly method?: string; readonly resourceType?: string },
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void;
    onBeforeSendHeaders(
      filter: { readonly urls: readonly string[] },
      listener: (
        details: { readonly url: string; readonly requestHeaders: Record<string, string> },
        callback: (response: { cancel?: boolean; requestHeaders?: Record<string, string> }) => void,
      ) => void,
    ): void;
    onHeadersReceived(
      filter: { readonly urls: readonly string[] },
      listener: (
        details: {
          readonly url: string;
          readonly statusCode?: number;
          readonly responseHeaders?: Record<string, string[]>;
        },
        callback: (response: { cancel?: boolean; responseHeaders?: Record<string, string[]> }) => void,
      ) => void,
    ): void;
  };
}

export interface ScreenRequestGateOptions {
  readonly onBlocked?: (blockedOriginOrScheme: string) => void;
  /** 기본값 true. 떼어낸 브라우저 창 세션에서는 false로 외부 공개 읽기까지 전부 막는다. */
  readonly allowPublicRead?: boolean;
}

/**
 * 화면 세션의 모든 네트워크 요청을 `fleet-desktop://app`과 계약 7절 `PUBLIC_READ_ADDRESSES` 안으로 가둔다.
 * - 그 밖의 요청(다른 URL·쿼리·하위 경로·POST 등·목록 밖 리다이렉트)은 전부 취소한다.
 * - `PUBLIC_READ_ADDRESSES` 요청에서는 송신 `Cookie`·`Authorization`과 응답 `Set-Cookie`를 제거한다.
 */
export function installScreenSessionRequestGate(
  targetSession: ScreenRequestGateSession,
  options: ScreenRequestGateOptions = {},
): void {
  const allowPublicRead = options.allowPublicRead !== false;
  targetSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    const method = details.method ?? "GET";
    if (isAllowedScreenRequestUrl(details.url, method, {
      allowPublicRead,
      ...(details.resourceType !== undefined ? { resourceType: details.resourceType } : {}),
    })) {
      callback({ cancel: false });
      return;
    }
    options.onBlocked?.(safeRequestOrigin(details.url));
    callback({ cancel: true });
  });

  targetSession.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
    if (isDesktopAppOrigin(details.url)) {
      callback({ requestHeaders: details.requestHeaders });
      return;
    }
    const stripped: Record<string, string> = {};
    for (const [key, value] of Object.entries(details.requestHeaders)) {
      const lower = key.toLowerCase();
      if (lower === "cookie" || lower === "authorization") continue;
      stripped[key] = value;
    }
    callback({ requestHeaders: stripped });
  });

  targetSession.webRequest.onHeadersReceived({ urls: ["<all_urls>"] }, (details, callback) => {
    if (isDesktopAppOrigin(details.url)) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    const headers = details.responseHeaders;
    if (!headers) {
      callback({});
      return;
    }
    // 바깥 공개 주소가 목록 밖으로 리다이렉트하면 추적 전에 즉시 차단한다.
    if (typeof details.statusCode === "number" && details.statusCode >= 300 && details.statusCode < 400) {
      const locationEntry = Object.entries(headers).find(([key]) => key.toLowerCase() === "location");
      const rawLocation = locationEntry?.[1]?.[0];
      if (typeof rawLocation === "string") {
        let resolvedTarget: string | null = null;
        try {
          resolvedTarget = new URL(rawLocation, details.url).toString();
        } catch {
          resolvedTarget = null;
        }
        if (!resolvedTarget || !isAllowedPublicReadRequest(resolvedTarget, "GET")) {
          options.onBlocked?.(resolvedTarget ? safeRequestOrigin(resolvedTarget) : "invalid_redirect");
          callback({ cancel: true });
          return;
        }
      }
    }

    const stripped: Record<string, string[]> = {};
    for (const [key, values] of Object.entries(headers)) {
      if (key.toLowerCase() === "set-cookie") continue;
      stripped[key] = values;
    }
    callback({ responseHeaders: stripped });
  });
}

/**
 * 떼어낸 브라우저 창 세션(`DESKTOP_DETACHED_WINDOW_PARTITION`) 전용 요청 관문.
 * `fleet-desktop://app`(정적 자산·`/chrome-frames/…`)과 내장 개발자 도구만 허용하고,
 * 외부 공개 읽기 주소(`PUBLIC_READ_ADDRESSES`)를 포함한 모든 바깥 요청을 차단한다.
 */
export function installDetachedWindowRequestGate(
  targetSession: ScreenRequestGateSession,
  options: Omit<ScreenRequestGateOptions, "allowPublicRead"> = {},
): void {
  installScreenSessionRequestGate(targetSession, { ...options, allowPublicRead: false });
}

function extractRawAppPathAndSearch(rawUrl: string): { readonly pathname: string; readonly search: string } | null {
  const prefix = `${DESKTOP_APP_ORIGIN}/`;
  if (rawUrl.slice(0, prefix.length).toLowerCase() !== prefix) return null;
  const tail = rawUrl.slice(DESKTOP_APP_ORIGIN.length);
  const hashIndex = tail.indexOf("#");
  const withoutHash = hashIndex >= 0 ? tail.slice(0, hashIndex) : tail;
  const queryIndex = withoutHash.indexOf("?");
  return {
    pathname: queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash,
    search: queryIndex >= 0 ? withoutHash.slice(queryIndex) : "",
  };
}

function hasTraversalSegment(decodedPath: string): boolean {
  return decodedPath.split("/").some((segment) => segment === "..");
}

function isExtensionlessSpaPath(decodedPath: string): boolean {
  const trimmed = decodedPath.replace(/\/+$/u, "");
  if (trimmed.length === 0) return true;
  const lastSegment = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  if (lastSegment.length === 0) return true;
  if (lastSegment.startsWith(".")) return false;
  return path.posix.extname(lastSegment) === "";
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
      "Referrer-Policy": "no-referrer",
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
