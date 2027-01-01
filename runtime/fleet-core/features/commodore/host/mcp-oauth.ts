import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";

import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthProtectedResourceMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";

// undici와 @modelcontextprotocol/sdk(zod·ajv·hono 포함 ~200개 파일)는 실제로 원격 MCP OAuth가
// 실행될 때만 동적으로 불러와 Console 콜드 스타트 시 불필요한 파일 I/O를 줄인다.
interface McpOAuthSdkModules {
  readonly clientAuth: typeof import("@modelcontextprotocol/sdk/client/auth.js");
  readonly authErrors: typeof import("@modelcontextprotocol/sdk/server/auth/errors.js");
  readonly sharedAuth: typeof import("@modelcontextprotocol/sdk/shared/auth.js");
  readonly authUtils: typeof import("@modelcontextprotocol/sdk/shared/auth-utils.js");
  readonly revocationMetadataSchema: { parse(value: unknown): Record<string, unknown> };
}

let mcpOAuthSdkPromise: Promise<McpOAuthSdkModules> | null = null;
let loadedMcpOAuthSdk: McpOAuthSdkModules | null = null;
let undiciModulePromise: Promise<typeof import("undici")> | null = null;

function loadMcpOAuthSdk(): Promise<McpOAuthSdkModules> {
  if (!mcpOAuthSdkPromise) {
    mcpOAuthSdkPromise = Promise.all([
      import("@modelcontextprotocol/sdk/client/auth.js"),
      import("@modelcontextprotocol/sdk/server/auth/errors.js"),
      import("@modelcontextprotocol/sdk/shared/auth.js"),
      import("@modelcontextprotocol/sdk/shared/auth-utils.js"),
    ]).then(([clientAuth, authErrors, sharedAuth, authUtils]) => {
      // SDK의 OIDC 스키마가 제외하는 폐기 정보만 OAuth와 같은 규칙으로 검증한다.
      const revocationMetadataSchema = sharedAuth.OAuthMetadataSchema.pick({
        revocation_endpoint: true,
        revocation_endpoint_auth_methods_supported: true,
      }).strip();
      const loaded: McpOAuthSdkModules = { clientAuth, authErrors, sharedAuth, authUtils, revocationMetadataSchema };
      loadedMcpOAuthSdk = loaded;
      return loaded;
    });
  }
  return mcpOAuthSdkPromise;
}

function loadUndici(): Promise<typeof import("undici")> {
  undiciModulePromise ??= import("undici");
  return undiciModulePromise;
}

/**
 * 일반 원격 MCP 서버용 OAuth 2.1 클라이언트 서비스.
 *
 * - RFC 9728(PRM) → RFC 8414 / OIDC 메타데이터 탐색, PKCE(S256)·state·iss(RFC 9207) 검증,
 *   동적 등록(RFC 7591)과 사전 등록 앱(GitHub·Asana 및 일반 정적 앱)을 지원한다.
 * - Figma는 클라이언트 허용 목록 제약으로 기존 Claude 인증 경로를 유지하므로 제외한다.
 * - 토큰과 정적 앱 설정은 주입된 문자열 저장소(`vault`)에만 보관하고, 연결(`id`)별 동시 갱신을
 *   단일 비행으로 직렬화해 회전한 refresh_token을 원자적으로 교체한다.
 */

export interface McpOAuthVault {
  read(id: string): Promise<string | null>;
  write(id: string, value: string): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface McpOAuthStartInput {
  readonly id: string;
  readonly url: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
}

export interface McpOAuthFlow {
  readonly url: string;
  readonly privateAuthHost?: string;
  readonly done: Promise<void>;
  cancel(): void;
  submitCallback(url: string): Promise<void>;
}

export interface McpOAuthClientInfo {
  readonly configured: boolean;
  readonly redirectUri: string;
  readonly secretRequired: boolean;
}

export type McpOAuthErrorCode =
  | "expired"
  | "client"
  | "registration"
  | "callback"
  | "timeout"
  | "unreachable"
  | "unsupported"
  | "cancelled"
  | "mcp_vault_unavailable"
  | "mcp_vault_corrupt"
  | "error";

export interface McpOAuthOptions {
  readonly now?: () => number;
  readonly fetch?: FetchLike;
  /** DNS 조회 주입(테스트용). 생략하면 기본 fetch 사용 시에만 시스템 DNS로 주소 대역 검사를 수행한다. */
  readonly lookup?: (hostname: string) => Promise<readonly string[]>;
  /** 정적 앱에 안내할 고정 루프백 콜백 포트. 기본값은 45821이다. */
  readonly callbackPort?: number;
  /** 루프백(127.0.0.1/localhost/[::1]) HTTP MCP 서버 허용 여부. 기본값은 true다(원격 서버의 루프백 탐색은 항상 차단). */
  readonly allowLoopback?: boolean;
  /** 브라우저 로그인 완료 대기 상한(ms). 기본값은 5분이다. */
  readonly flowTimeoutMs?: number;
  /** 개별 OAuth HTTP 요청 시간 상한(ms). 기본값은 15초다. */
  readonly requestTimeoutMs?: number;
  /** 만료 전 선제 갱신 여유 시간(ms). 기본값은 30초다. */
  readonly refreshSkewMs?: number;
  /** 가림 처리된 진단 로그 수신기. */
  readonly log?: (level: "info" | "warn", message: string) => void;
}

export interface McpOAuthService {
  start(input: McpOAuthStartInput): Promise<McpOAuthFlow>;
  clientInfo(id: string, url: string): Promise<McpOAuthClientInfo | undefined>;
  connected(id: string): Promise<boolean>;
  accessToken(id: string, options?: { readonly forceRefresh?: boolean }): Promise<string | null>;
  disconnect(id: string, options?: { readonly clearClient?: boolean }): Promise<void>;
  dispose(): void;
}

const DEFAULT_CALLBACK_PORT = 45_821;
const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_PATH = "/oauth/callback";
const DEFAULT_FLOW_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_REVOCATION_TIMEOUT_MS = 5_000;
const DEFAULT_REFRESH_SKEW_MS = 30_000;
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ERROR_MESSAGE_LENGTH = 320;
const CLIENT_NAME = "Fleet Console";
const RECORD_VERSION = 1;

interface KnownStaticService {
  readonly id: "github" | "asana";
  readonly secretRequired: boolean;
}

interface StoredClientInfo {
  readonly client_id: string;
  readonly client_secret?: string;
  readonly client_id_issued_at?: number;
  readonly client_secret_expires_at?: number;
  readonly token_endpoint_auth_method?: string;
  readonly redirect_uris?: readonly string[];
}

interface StoredTokens {
  readonly access_token: string;
  readonly token_type: string;
  readonly refresh_token?: string;
  readonly expires_in?: number;
  readonly scope?: string;
  readonly id_token?: string;
}

type OAuthNetwork = "public" | "loopback" | { readonly privateHost: string };

interface StoredMcpOAuthRecord {
  /** 로그인 시에만 부여한다. 이후 DNS 변경으로 공인 서버에 사설망 예외가 생기면 안 된다. */
  readonly privateHost?: string;
  /** 별도 인증 서버도 로그인 시 확인한 대역을 유지한다. 기존 레코드는 MCP와 같은 호스트만 사설이다. */
  readonly privateAuthHost?: string;
  readonly version: 1;
  readonly url: string;
  readonly authorizationServerUrl: string;
  readonly resource?: string;
  readonly resourceMetadata?: OAuthProtectedResourceMetadata;
  readonly metadata?: AuthorizationServerMetadata;
  readonly client: StoredClientInfo;
  readonly clientSource: "dcr" | "static";
  readonly redirectUri: string;
  readonly scope?: string;
  readonly tokens?: StoredTokens;
  readonly expiresAt?: number;
  /** 이전 로그인의 토큰이 만료·거부되어 재인증이 필요한 상태(공개 서버와 구분). */
  readonly expired?: true;
  /** DCR 클라이언트가 서버에서 거부되어 다음 로그인 시 새로 등록해야 하는 상태. */
  readonly clientInvalidated?: true;
  readonly updatedAt: number;
}

interface StaticHint {
  readonly secretRequired: boolean;
}

interface DiscoveryResult {
  readonly authNetwork: OAuthNetwork;
  readonly authorizationServerUrl: string;
  readonly metadata?: AuthorizationServerMetadata;
  readonly resourceMetadata?: OAuthProtectedResourceMetadata;
  readonly resource?: URL;
  readonly scope?: string;
}

interface CallbackListener {
  readonly port: number;
  readonly redirectUri: string;
  readonly server: Server;
  refs: number;
  closed: boolean;
}

interface PendingFlow {
  readonly id: string;
  readonly generation: number;
  readonly state: string;
  readonly redirectUri: string;
  readonly redirectPath: string;
  readonly serverUrl: string;
  readonly network: OAuthNetwork;
  readonly discovery: DiscoveryResult;
  readonly client: StoredClientInfo;
  readonly clientSource: "dcr" | "static";
  readonly codeVerifier: string;
  readonly listener: CallbackListener;
  readonly abortController: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
  claimed: boolean;
  resolveDone: () => void;
  rejectDone: (error: unknown) => void;
  exchangePromise?: Promise<void>;
}

const REDACT_KV_RE = /\b(access_token|refresh_token|id_token|client_secret|code_verifier|code)=([^&\s"'`]+)/gi;
const REDACT_JSON_RE = /"(access_token|refresh_token|id_token|client_secret|code_verifier)"\s*:\s*"([^"]*)"/gi;
const REDACT_AUTH_HEADER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi;
const REDACT_TOKEN_PREFIX_RE = /\b(?:gh[opusr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

/** 오류 문구·로그에 토큰·비밀값·인가 코드가 남지 않도록 가린다. */
export function redactMcpOAuthText(text: string, extraSecrets: readonly (string | undefined)[] = []): string {
  let out = text
    .replace(/\s*Raw body:\s*[\s\S]*$/i, "")
    .replace(REDACT_JSON_RE, '"$1":"[redacted]"')
    .replace(REDACT_KV_RE, "$1=[redacted]")
    .replace(REDACT_AUTH_HEADER_RE, "$1 [redacted]")
    .replace(REDACT_TOKEN_PREFIX_RE, "[redacted]");
  for (const secret of extraSecrets) {
    if (!secret || secret.length < 4) continue;
    if (out.includes(secret)) out = out.split(secret).join("[redacted]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && out.includes(encoded)) out = out.split(encoded).join("[redacted]");
  }
  return out.length > MAX_ERROR_MESSAGE_LENGTH ? `${out.slice(0, MAX_ERROR_MESSAGE_LENGTH)}…` : out;
}

export class McpOAuthError extends Error {
  readonly code: McpOAuthErrorCode;
  readonly reason?: string;
  readonly oauthError?: string;
  readonly status?: number;

  constructor(
    code: McpOAuthErrorCode,
    message: string,
    options?: {
      readonly cause?: unknown;
      readonly reason?: string;
      readonly oauthError?: string;
      readonly status?: number;
      readonly secrets?: readonly (string | undefined)[];
    },
  ) {
    super(
      redactMcpOAuthText(message, options?.secrets),
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "McpOAuthError";
    this.code = code;
    this.reason = options?.reason;
    this.oauthError = options?.oauthError;
    this.status = options?.status;
  }
}

export function isMcpOAuthError(error: unknown): error is McpOAuthError {
  return error instanceof McpOAuthError;
}

/** Figma MCP 서버 여부 — 허용 목록 제약으로 기존 Claude 인증 경로를 사용한다. */
export function isFigmaMcpUrl(rawUrl: string): boolean {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) return false;
  const host = normalizeHostname(parsed.hostname);
  return host === "figma.com" || host === "mcp.figma.com" || host.endsWith(".figma.com");
}

function matchKnownStaticService(rawUrl: string): KnownStaticService | undefined {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) return undefined;
  const host = normalizeHostname(parsed.hostname);
  if (host === "api.githubcopilot.com") return { id: "github", secretRequired: true };
  if (host === "mcp.asana.com") return { id: "asana", secretRequired: true };
  return undefined;
}

function tryParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function normalizeHostname(hostname: string): string {
  const trimmed = hostname.trim().toLowerCase();
  const unwrapped = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  return unwrapped.endsWith(".") ? unwrapped.slice(0, -1) : unwrapped;
}

function isLoopbackHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function isRestrictedHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (isIP(host) !== 0) return isRestrictedIp(host);
  return false;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    nums.push(value);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isPrivateIpv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a, b] = parseIpv4(ip)!;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isRestrictedIpv4(ip: string): boolean {
  const octets = parseIpv4(ip);
  if (!octets) return true;
  const [a, b, c] = octets;
  // 0.0.0.0/8 (unspecified), 127.0.0.0/8 (loopback), RFC 1918
  if (a === 0 || a === 127 || isPrivateIpv4(ip)) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 169 && b === 254) return true;
  // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 198.18.0.0/15 (benchmark), 198.51.100.0/24, 203.0.113.0/24
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved/broadcast)
  if (a >= 224) return true;
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const cleaned = normalizeHostname(ip).split("%")[0] ?? "";
  if (!cleaned) return null;
  let working = cleaned;
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) into two 16-bit groups
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4(working.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = working.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  const groups = [...left, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"), ...right];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    out.push(Number.parseInt(group, 16));
  }
  return out;
}

function isRestrictedIp(rawIp: string): boolean {
  const ip = normalizeHostname(rawIp);
  const version = isIP(ip);
  if (version === 4) return isRestrictedIpv4(ip);
  if (version !== 6) return true;
  const groups = expandIpv6(ip);
  if (!groups) return true;
  // :: (unspecified) and ::1 (loopback)
  const firstSevenZero = groups.slice(0, 7).every((g) => g === 0);
  if (firstSevenZero && (groups[7] === 0 || groups[7] === 1)) return true;
  // ::ffff:0:0/96 (IPv4-mapped) or 64:ff9b::/96 (NAT64)
  if (
    (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) ||
    (groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0))
  ) {
    const a = (groups[6]! >> 8) & 0xff;
    const b = groups[6]! & 0xff;
    const c = (groups[7]! >> 8) & 0xff;
    const d = groups[7]! & 0xff;
    return isRestrictedIpv4(`${a}.${b}.${c}.${d}`);
  }
  const first = groups[0]!;
  // fc00::/7 (unique local), fe80::/10 (link-local), ff00::/8 (multicast), fec0::/10 (deprecated site-local)
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xffc0) === 0xfec0) return true;
  if ((first & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 (documentation)
  if (first === 0x2001 && groups[1] === 0x0db8) return true;
  return false;
}

function assertSafeUrl(raw: string | URL, network: OAuthNetwork, label: string): URL {
  const url = typeof raw === "string" ? tryParseUrl(raw) : raw;
  if (!url) throw new McpOAuthError("unsupported", `Invalid ${label} URL.`, { reason: "unsafe_url" });
  if (url.username || url.password) {
    throw new McpOAuthError("unsupported", `${label} URL must not include embedded credentials.`, {
      reason: "unsafe_url",
    });
  }
  if (network !== "public") {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new McpOAuthError("unsupported", `${label} URL must use http or https.`, { reason: "unsafe_url" });
    }
    const host = normalizeHostname(url.hostname);
    const allowed = network === "loopback"
      ? isLoopbackHostname(host)
      : host === network.privateHost && (!isIP(host) || isPrivateIpv4(host));
    if (!allowed) {
      throw new McpOAuthError("unsupported", `${label} URL is outside the MCP server's allowed hosts.`, {
        reason: "unsafe_url",
      });
    }
    return url;
  }
  if (url.protocol !== "https:") {
    throw new McpOAuthError("unsupported", `${label} URL must use https.`, { reason: "unsafe_url" });
  }
  if (isRestrictedHostname(url.hostname)) {
    throw new McpOAuthError("unsupported", `${label} URL targets a restricted host.`, { reason: "unsafe_url" });
  }
  return url;
}

function normalizeIssuer(raw: string): string {
  const parsed = tryParseUrl(raw);
  if (!parsed) return raw.replace(/\/+$/, "");
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

function isResourceAllowed(serverUrl: URL, configuredResource: string): boolean {
  const configured = tryParseUrl(configuredResource);
  if (!configured) return false;
  if (configured.origin !== serverUrl.origin) return false;
  const reqPath = serverUrl.pathname.replace(/\/+$/, "") || "/";
  const cfgPath = configured.pathname.replace(/\/+$/, "") || "/";
  if (cfgPath === "/") return true;
  return reqPath === cfgPath || reqPath.startsWith(`${cfgPath}/`);
}

function inferSecretRequired(metadata: AuthorizationServerMetadata | undefined, known?: KnownStaticService): boolean {
  if (known) return known.secretRequired;
  const methods = metadata?.token_endpoint_auth_methods_supported;
  if (!methods || methods.length === 0) return true;
  return !methods.includes("none");
}

function selectRegistrationAuthMethod(metadata: AuthorizationServerMetadata | undefined): string {
  const methods = metadata?.token_endpoint_auth_methods_supported;
  if (!methods || methods.length === 0 || methods.includes("none")) return "none";
  if (methods.includes("client_secret_basic")) return "client_secret_basic";
  if (methods.includes("client_secret_post")) return "client_secret_post";
  return methods[0]!;
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function parseStoredRecord(raw: string | null): StoredMcpOAuthRecord | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== RECORD_VERSION) return null;
  if (typeof obj.url !== "string" || typeof obj.authorizationServerUrl !== "string") return null;
  if (obj.clientSource !== "dcr" && obj.clientSource !== "static") return null;
  if (typeof obj.redirectUri !== "string") return null;
  if (!obj.client || typeof obj.client !== "object") return null;
  const client = obj.client as Record<string, unknown>;
  if (typeof client.client_id !== "string" || !client.client_id.trim()) return null;
  if (client.client_secret !== undefined && typeof client.client_secret !== "string") return null;
  if (obj.tokens !== undefined) {
    if (!obj.tokens || typeof obj.tokens !== "object") return null;
    const tokens = obj.tokens as Record<string, unknown>;
    if (typeof tokens.access_token !== "string" || !tokens.access_token) return null;
    if (typeof tokens.token_type !== "string") return null;
    if (tokens.refresh_token !== undefined && typeof tokens.refresh_token !== "string") return null;
  }
  if (obj.expired !== undefined && obj.expired !== true) return null;
  if (obj.clientInvalidated !== undefined && obj.clientInvalidated !== true) return null;
  return obj as unknown as StoredMcpOAuthRecord;
}

function computeExpiresAt(tokens: Pick<OAuthTokens, "expires_in">, nowMs: number): number | undefined {
  if (typeof tokens.expires_in !== "number" || !Number.isFinite(tokens.expires_in)) return undefined;
  return nowMs + Math.max(0, tokens.expires_in) * 1000;
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const errCode = (error as { code?: unknown }).code;
  const cause = (error as Error & { cause?: unknown }).cause;
  const causeCode = cause && typeof cause === "object" ? (cause as { code?: unknown }).code : undefined;
  const code = typeof errCode === "string" ? errCode : typeof causeCode === "string" ? causeCode : undefined;
  if (code && /^(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE|ETIMEDOUT)$/.test(code)) {
    return true;
  }
  return /fetch failed|network|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN/i.test(error.message);
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || /timed? ?out|timeout/i.test(error.message);
}

function isPermanentTokenRejection(error: unknown): boolean {
  const authErrors = loadedMcpOAuthSdk?.authErrors;
  if (!authErrors) return false;
  if (
    error instanceof authErrors.InvalidGrantError ||
    error instanceof authErrors.InvalidClientError ||
    error instanceof authErrors.UnauthorizedClientError
  ) {
    return true;
  }
  if (error instanceof authErrors.OAuthError) {
    return ["invalid_grant", "invalid_client", "unauthorized_client", "bad_verification_code", "expired_token"].includes(
      error.errorCode,
    );
  }
  return false;
}

function isTransientError(error: unknown): boolean {
  if (error instanceof McpOAuthError) {
    return error.code === "timeout" || error.code === "unreachable";
  }
  const authErrors = loadedMcpOAuthSdk?.authErrors;
  if (
    authErrors && (
      error instanceof authErrors.ServerError ||
      error instanceof authErrors.TemporarilyUnavailableError ||
      error instanceof authErrors.TooManyRequestsError
    )
  ) {
    return true;
  }
  return isTimeoutError(error) || isNetworkError(error);
}

function classifyVaultError(error: unknown, fallbackMessage: string): McpOAuthError {
  if (error instanceof McpOAuthError) return error;
  const code =
    error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : undefined;
  if (code === "mcp_vault_corrupt") {
    return new McpOAuthError("mcp_vault_corrupt", "Stored OAuth credentials are corrupt.", { cause: error });
  }
  if (code === "mcp_vault_unavailable") {
    return new McpOAuthError("mcp_vault_unavailable", fallbackMessage, { cause: error });
  }
  return new McpOAuthError("mcp_vault_unavailable", fallbackMessage, { cause: error });
}

function classifyOAuthFailure(
  error: unknown,
  stage: "discovery" | "registration" | "exchange" | "refresh",
  secrets: readonly (string | undefined)[] = [],
): McpOAuthError {
  if (error instanceof McpOAuthError) return error;
  if (isTimeoutError(error)) {
    return new McpOAuthError("timeout", "OAuth request timed out.", { cause: error, secrets });
  }
  if (isNetworkError(error)) {
    return new McpOAuthError("unreachable", "Unable to reach the OAuth server.", { cause: error, secrets });
  }
  const authErrors = loadedMcpOAuthSdk?.authErrors;
  if (authErrors && error instanceof authErrors.AccessDeniedError) {
    return new McpOAuthError("callback", error.message || "Authorization was denied.", {
      cause: error,
      reason: "denied",
      oauthError: error.errorCode,
      secrets,
    });
  }
  if (authErrors && error instanceof authErrors.InvalidGrantError) {
    return new McpOAuthError("expired", error.message || "OAuth grant was rejected.", {
      cause: error,
      oauthError: error.errorCode,
      secrets,
    });
  }
  if (
    authErrors && (
      error instanceof authErrors.InvalidClientMetadataError ||
      error instanceof authErrors.InvalidClientError ||
      error instanceof authErrors.UnauthorizedClientError
    )
  ) {
    return new McpOAuthError(
      stage === "refresh" ? "expired" : "registration",
      error.message || "OAuth client was rejected by the authorization server.",
      { cause: error, oauthError: error.errorCode, secrets },
    );
  }
  if (authErrors && error instanceof authErrors.OAuthError) {
    const statusMatch = /^HTTP\s+(\d{3}):/i.exec(error.message);
    const status = statusMatch ? Number(statusMatch[1]) : undefined;
    if (stage === "registration" && (status === 403 || status === 400 || status === 401)) {
      return new McpOAuthError("registration", error.message || "Dynamic client registration was refused.", {
        cause: error,
        oauthError: error.errorCode,
        status,
        secrets,
      });
    }
    if (stage === "exchange" && ["bad_verification_code", "expired_token", "invalid_grant"].includes(error.errorCode)) {
      return new McpOAuthError("expired", error.message || "Authorization code was rejected.", {
        cause: error,
        oauthError: error.errorCode,
        status,
        secrets,
      });
    }
    return new McpOAuthError("error", error.message || "OAuth server returned an error.", {
      cause: error,
      oauthError: error.errorCode,
      status,
      secrets,
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/Incompatible auth server/i.test(message)) {
    return new McpOAuthError("unsupported", message, { cause: error, secrets });
  }
  return new McpOAuthError("error", message || "OAuth request failed.", { cause: error, secrets });
}

function callbackHtml(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;
}

function writeCallbackResponse(res: ServerResponse, status: number, title: string, body: string): void {
  if (res.headersSent) return;
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'",
    "x-content-type-options": "nosniff",
    connection: "close",
  });
  res.end(callbackHtml(title, body));
}

async function discoverServerMetadata(issuer: URL, fetchFn: FetchLike): Promise<AuthorizationServerMetadata | undefined> {
  const { clientAuth, revocationMetadataSchema } = await loadMcpOAuthSdk();
  const oidcUrls = clientAuth.buildDiscoveryUrls(issuer).filter(entry => entry.type === "oidc");
  let oidcDocument: unknown;
  const metadata = await clientAuth.discoverAuthorizationServerMetadata(issuer, {
    fetchFn: async (input, init) => {
      const response = await fetchFn(input, init);
      // SDK가 채택하는 첫 성공 응답을 그대로 사용해 다른 탐색 후보의 정보가 섞이지 않게 한다.
      if (response.ok && oidcUrls.some(({ url }) => url.href === String(input))) {
        oidcDocument = await response.clone().json();
      }
      return response;
    },
  });
  if (!metadata || oidcDocument === undefined) return metadata;
  return { ...metadata, ...revocationMetadataSchema.parse(oidcDocument) };
}

async function readBoundedResponse(response: Response, maxBytes: number): Promise<Response> {
  if (!response.body) return response;
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    await response.body.cancel().catch(() => undefined);
    throw new McpOAuthError("error", "OAuth server response exceeded size limit.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new McpOAuthError("error", "OAuth server response exceeded size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = Buffer.concat(chunks);
  return new Response(combined, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

function stripTrailingSlashKey(rawUrl: string): string {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) return rawUrl;
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  return `${parsed.origin}${pathname}`;
}

export function createMcpOAuth(vault: McpOAuthVault, options: McpOAuthOptions = {}): McpOAuthService {
  const now = options.now ?? Date.now;
  const baseFetch: FetchLike = options.fetch ?? fetch;
  const usesDefaultFetch = options.fetch === undefined;
  const allowLoopback = options.allowLoopback ?? true;
  const fixedCallbackPort = options.callbackPort ?? DEFAULT_CALLBACK_PORT;
  const fixedRedirectUri = `http://${CALLBACK_HOST}:${fixedCallbackPort}${CALLBACK_PATH}`;
  const flowTimeoutMs = options.flowTimeoutMs ?? DEFAULT_FLOW_TIMEOUT_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const refreshSkewMs = options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS;
  const log = (level: "info" | "warn", message: string, secrets: readonly (string | undefined)[] = []) => {
    options.log?.(level, redactMcpOAuthText(message, secrets));
  };

  /** 연결(`id`)별 세대 번호 — disconnect·재로그인 뒤 늦게 끝난 갱신이 저장소를 덮지 못하게 한다. */
  const generations = new Map<string, number>();
  /** 연결(`id`)별 저장소 쓰기 직렬화 — 비동기 vault에서 갱신과 disconnect/재로그인 쓰기가 엇갈리지 않게 한다. */
  const vaultLocks = new Map<string, Promise<void>>();
  const refreshing = new Map<string, Promise<string | null>>();
  const activeFlowsById = new Map<string, PendingFlow>();
  const activeFlowsByState = new Map<string, PendingFlow>();
  const listenersByPort = new Map<number, CallbackListener>();
  const staticHintsById = new Map<string, StaticHint>();
  const staticHintsByUrl = new Map<string, StaticHint>();
  let disposed = false;

  const generationOf = (id: string) => generations.get(id) ?? 0;
  const bumpGeneration = (id: string) => {
    const next = generationOf(id) + 1;
    generations.set(id, next);
    return next;
  };
  const withVaultLock = async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const previous = vaultLocks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => next);
    vaultLocks.set(id, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (vaultLocks.get(id) === tail) vaultLocks.delete(id);
    }
  };

  const readVault = async (id: string): Promise<StoredMcpOAuthRecord | null> => {
    let raw: string | null;
    try {
      raw = await vault.read(id);
    } catch (error) {
      throw classifyVaultError(error, "Credential storage is unavailable.");
    }
    if (raw === null) return null;
    const parsed = parseStoredRecord(raw);
    if (!parsed) {
      throw new McpOAuthError("mcp_vault_corrupt", "Stored OAuth credential record is corrupt.");
    }
    return parsed;
  };

  const writeVault = async (id: string, record: StoredMcpOAuthRecord): Promise<void> => {
    try {
      await vault.write(id, JSON.stringify(record));
    } catch (error) {
      throw classifyVaultError(error, "Unable to save credentials to storage.");
    }
  };

  const removeVault = async (id: string): Promise<void> => {
    try {
      await vault.remove(id);
    } catch (error) {
      throw classifyVaultError(error, "Unable to remove credentials from storage.");
    }
  };

  const resolveHost = async (host: string): Promise<readonly string[]> => {
    if (isIP(host)) return [host];
    if (!usesDefaultFetch && !options.lookup) return [];
    let addresses: readonly string[];
    try {
      if (options.lookup) {
        addresses = await options.lookup(host);
      } else {
        const resolved = await dnsLookup(host, { all: true, verbatim: true });
        addresses = resolved.map((entry) => entry.address);
      }
    } catch (error) {
      throw new McpOAuthError("unreachable", "Unable to resolve OAuth host.", { cause: error });
    }
    if (addresses.length === 0) {
      throw new McpOAuthError("unreachable", "OAuth host resolved to no addresses.");
    }
    return addresses;
  };

  const serverNetwork = async (url: URL, stored?: StoredMcpOAuthRecord): Promise<OAuthNetwork> => {
    const host = normalizeHostname(url.hostname);
    if (isLoopbackHostname(host)) {
      if (!allowLoopback) {
        throw new McpOAuthError("unsupported", "Loopback MCP server URLs are not allowed.", { reason: "unsafe_url" });
      }
      return "loopback";
    }
    // 이름의 접미사만으로 신뢰하지 않는다. 등록된 호스트의 모든 주소가 RFC 1918이어야 한다.
    if (!host || host.endsWith(".localhost") || url.username || url.password ||
        (url.protocol !== "http:" && url.protocol !== "https:")) return "public";
    if (stored && !stored.privateHost) return "public";
    if (stored && stored.privateHost !== host) {
      throw new McpOAuthError("unsupported", "The private MCP host has changed.", { reason: "unsafe_url" });
    }
    const addresses = await resolveHost(host);
    if (addresses.length && addresses.every(isPrivateIpv4)) return { privateHost: host };
    if (stored || addresses.some(isRestrictedIp)) {
      throw new McpOAuthError("unsupported", "MCP host resolved outside its allowed network.", { reason: "unsafe_url" });
    }
    return "public";
  };

  const storedAuthNetwork = (network: OAuthNetwork, record: StoredMcpOAuthRecord): OAuthNetwork => {
    if (typeof network !== "object") return network;
    const host = tryParseUrl(record.authorizationServerUrl)?.hostname;
    const privateHost = record.privateAuthHost ?? record.privateHost;
    return host && normalizeHostname(host) === privateHost ? { privateHost } : "public";
  };

  // 사설 MCP가 명시한 호스트만 별도로 분류한다. 리디렉션이나 공인 서버에는 사설망 권한을 넘기지 않는다.
  const advertisedNetwork = async (url: URL, parent: OAuthNetwork): Promise<OAuthNetwork> => {
    if (typeof parent !== "object" || normalizeHostname(url.hostname) === parent.privateHost) return parent;
    if (isLoopbackHostname(url.hostname)) return "public";
    return serverNetwork(url);
  };

  const verifyResolvedIps = async (url: URL, network: OAuthNetwork) => {
    const host = normalizeHostname(url.hostname);
    if (network === "loopback" || isIP(host)) return [];
    const addresses = await resolveHost(host);
    const allowed = network === "public"
      ? addresses.every(ip => !isRestrictedIp(ip))
      : addresses.length > 0 && addresses.every(isPrivateIpv4);
    if (!allowed) {
      throw new McpOAuthError("unsupported", "OAuth host resolved outside its allowed network.", { reason: "unsafe_url" });
    }
    return addresses.map(address => ({ address, family: isIP(address) }));
  };

  const makeSafeFetch = (
    network: OAuthNetwork,
    cfg: {
      readonly allowRedirects: boolean;
      readonly timeoutMs?: number;
      readonly signal?: AbortSignal;
      readonly normalizeTokenErrors?: boolean;
      readonly secrets?: readonly (string | undefined)[];
    },
  ): FetchLike => {
    return async (input, init) => {
      const initialRaw = typeof input === "string" ? input : input.href;
      let currentUrl = assertSafeUrl(initialRaw, network, "OAuth endpoint");
      const method = (init?.method ?? "GET").toUpperCase();
      const timeoutMs = cfg.timeoutMs ?? requestTimeoutMs;
      let headers = new Headers(init?.headers);

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const addresses = await verifyResolvedIps(currentUrl, network);
        const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
        if (init?.signal) signals.push(init.signal);
        if (cfg.signal) signals.push(cfg.signal);
        const combinedSignal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals);

        // 연결 시 DNS를 다시 조회하지 않고 검증한 주소만 쓴다. URL과 TLS 서버 이름은 그대로 둔다.
        const undici = usesDefaultFetch && addresses.length ? await loadUndici() : undefined;
        const dispatcher = undici ? new undici.Agent({
          connect: {
            lookup(_host, opts, callback) {
              if (opts.all) callback(null, addresses);
              else callback(null, addresses[0]!.address, addresses[0]!.family);
            },
          },
        }) : undefined;
        let response: Response;
        try {
          // Node 내장 fetch와 다른 버전의 Agent를 섞으면 WWW-Authenticate 등 응답 헤더가 유실될 수 있다.
          const request: RequestInit = { ...init, method, headers, redirect: "manual", signal: combinedSignal };
          response = dispatcher && undici
            ? await undici.fetch(currentUrl, { ...request, dispatcher } as Parameters<typeof undici.fetch>[1]) as Response
            : await baseFetch(currentUrl, request);
        } catch (error) {
          if (cfg.signal?.aborted) {
            throw new McpOAuthError("cancelled", "OAuth request was cancelled.", { cause: error });
          }
          if (isTimeoutError(error)) {
            throw new McpOAuthError("timeout", "OAuth request timed out.", { cause: error, secrets: cfg.secrets });
          }
          throw new McpOAuthError("unreachable", "Unable to reach the OAuth server.", {
            cause: error,
            secrets: cfg.secrets,
          });
        } finally {
          // close는 진행 중인 응답 본문을 모두 읽은 뒤에 끝난다.
          void dispatcher?.close().catch(() => undefined);
        }

        const isRedirect = response.status >= 300 && response.status < 400 && response.headers.has("location");
        if (isRedirect) {
          await response.body?.cancel().catch(() => undefined);
          if (!cfg.allowRedirects || method !== "GET") {
            throw new McpOAuthError("unsupported", "Unexpected redirect from OAuth endpoint.", {
              reason: "unsafe_url",
            });
          }
          if (hop === MAX_REDIRECTS) {
            throw new McpOAuthError("unsupported", "Too many redirects from OAuth endpoint.", {
              reason: "unsafe_url",
            });
          }
          const location = response.headers.get("location")!;
          const nextUrl = assertSafeUrl(new URL(location, currentUrl), network, "OAuth redirect");
          if (nextUrl.origin !== currentUrl.origin) {
            headers = new Headers(headers);
            headers.delete("authorization");
            headers.delete("cookie");
          }
          currentUrl = nextUrl;
          continue;
        }

        const bounded = await readBoundedResponse(response, MAX_RESPONSE_BYTES);
        // GitHub OAuth 토큰 엔드포인트는 오류를 HTTP 200 + {"error":"..."} 로 돌려주는 일이 있다.
        if (cfg.normalizeTokenErrors && bounded.ok) {
          const contentType = bounded.headers.get("content-type") ?? "";
          if (/json/i.test(contentType)) {
            const text = await bounded.text();
            try {
              const parsed = JSON.parse(text) as Record<string, unknown>;
              if (typeof parsed.error === "string" && typeof parsed.access_token !== "string") {
                const normalizedError =
                  parsed.error === "bad_verification_code" || parsed.error === "expired_token"
                    ? "invalid_grant"
                    : parsed.error === "incorrect_client_credentials"
                      ? "invalid_client"
                      : parsed.error;
                return new Response(JSON.stringify({ ...parsed, error: normalizedError }), {
                  status: 400,
                  statusText: "Bad Request",
                  headers: bounded.headers,
                });
              }
            } catch {
              // JSON이 아니면 그대로 SDK 파서에 맡긴다.
            }
            return new Response(text, {
              status: bounded.status,
              statusText: bounded.statusText,
              headers: bounded.headers,
            });
          }
        }
        return bounded;
      }

      throw new McpOAuthError("unsupported", "Too many redirects from OAuth endpoint.", { reason: "unsafe_url" });
    };
  };

  const validateDiscoveredMetadata = (info: DiscoveryResult, wwwAuthScope?: string): DiscoveryResult => {
    const { metadata, authNetwork: network } = info;
    if (metadata) {
      assertSafeUrl(metadata.issuer, network, "authorization server issuer");
      if (normalizeIssuer(metadata.issuer) !== normalizeIssuer(info.authorizationServerUrl)) {
        throw new McpOAuthError("unsupported", "Authorization server metadata issuer does not match discovery URL.", {
          reason: "unsafe_url",
        });
      }
      assertSafeUrl(metadata.authorization_endpoint, network, "authorization endpoint");
      assertSafeUrl(metadata.token_endpoint, network, "token endpoint");
      if (metadata.registration_endpoint) {
        assertSafeUrl(metadata.registration_endpoint, network, "registration endpoint");
      }
      if ("revocation_endpoint" in metadata && metadata.revocation_endpoint) {
        assertSafeUrl(metadata.revocation_endpoint, network, "revocation endpoint");
      }
      if (!metadata.response_types_supported.includes("code")) {
        throw new McpOAuthError("unsupported", "Authorization server does not support authorization code flow.");
      }
      if (
        metadata.code_challenge_methods_supported &&
        !metadata.code_challenge_methods_supported.includes("S256")
      ) {
        throw new McpOAuthError("unsupported", "Authorization server does not support PKCE S256.");
      }
    }

    const scope =
      wwwAuthScope?.trim() ||
      info.resourceMetadata?.scopes_supported?.filter((entry) => entry.trim().length > 0).join(" ") ||
      undefined;

    return { ...info, scope };
  };

  const discoverServer = async (
    serverUrl: URL,
    network: OAuthNetwork,
    stored: StoredMcpOAuthRecord | null,
  ): Promise<DiscoveryResult> => {
    const { clientAuth, authUtils } = await loadMcpOAuthSdk();
    const safeFetch = makeSafeFetch(network, { allowRedirects: true });
    const discover = async (resourceMetadataUrl?: URL) => {
      const resourceNetwork = resourceMetadataUrl ? await advertisedNetwork(resourceMetadataUrl, network) : network;
      let resourceMetadata: OAuthProtectedResourceMetadata | undefined;
      try {
        resourceMetadata = await clientAuth.discoverOAuthProtectedResourceMetadata(
          serverUrl, { resourceMetadataUrl }, makeSafeFetch(resourceNetwork, { allowRedirects: true }),
        );
      } catch (error) {
        // SDK와 같이 RFC 9728 미지원 시 MCP 원점을 발급자로 사용하되 주소 정책 위반은 전파한다.
        if (error instanceof McpOAuthError && error.reason === "unsafe_url") throw error;
      }

      let resource: URL | undefined;
      if (resourceMetadata) {
        assertSafeUrl(resourceMetadata.resource, network, "protected resource");
        if (!isResourceAllowed(serverUrl, resourceMetadata.resource)) {
          throw new McpOAuthError("unsupported", "Protected resource metadata does not match the MCP server URL.", {
            reason: "unsafe_url",
          });
        }
        resource = authUtils.resourceUrlFromServerUrl(resourceMetadata.resource);
      }

      const issuer = resourceMetadata?.authorization_servers?.[0];
      const asUrl = issuer ? tryParseUrl(issuer) : new URL("/", serverUrl);
      if (!asUrl) throw new McpOAuthError("unsupported", "Invalid authorization server URL.", { reason: "unsafe_url" });
      const parent = issuer ? resourceNetwork : network;
      const authNetwork = stored && normalizeIssuer(stored.authorizationServerUrl) === normalizeIssuer(asUrl.href)
        ? storedAuthNetwork(network, stored)
        : await advertisedNetwork(asUrl, parent);
      if (parent === "public" && typeof authNetwork === "object") {
        throw new McpOAuthError("unsupported", "Public metadata cannot select a private issuer.", { reason: "unsafe_url" });
      }
      assertSafeUrl(asUrl, authNetwork, "authorization server");
      const metadata = await discoverServerMetadata(asUrl, makeSafeFetch(authNetwork, { allowRedirects: true }));
      return { authorizationServerUrl: asUrl.href, authNetwork, resourceMetadata, resource, metadata };
    };

    let info;
    try {
      info = await discover();
    } catch (error) {
      throw classifyOAuthFailure(error, "discovery");
    }

    let wwwAuthScope: string | undefined;
    if (!info.resourceMetadata && !info.metadata) {
      // 표준 well-known 경로에 메타데이터가 없을 때만 401 WWW-Authenticate 의 resource_metadata/scope 를 확인한다.
      try {
        const probe = await safeFetch(serverUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "fleet-console", version: "1" },
            },
          }),
        });
        await probe.body?.cancel().catch(() => undefined);
        if (probe.status === 401) {
          const params = clientAuth.extractWWWAuthenticateParams(probe);
          wwwAuthScope = params.scope;
          if (params.resourceMetadataUrl) {
            info = await discover(params.resourceMetadataUrl);
          }
        }
      } catch (error) {
        if (error instanceof McpOAuthError && error.reason === "unsafe_url") throw error;
      }
    }

    return validateDiscoveredMetadata(info, wwwAuthScope);
  };

  const releaseListener = (listener: CallbackListener) => {
    listener.refs = Math.max(0, listener.refs - 1);
    if (listener.refs > 0 || listener.closed) return;
    listener.closed = true;
    if (listenersByPort.get(listener.port) === listener) listenersByPort.delete(listener.port);
    listener.server.close();
    listener.server.closeAllConnections?.();
  };

  const finishFlow = (flow: PendingFlow) => {
    if (flow.settled) return;
    flow.settled = true;
    if (flow.timer) {
      clearTimeout(flow.timer);
      flow.timer = null;
    }
    if (activeFlowsById.get(flow.id) === flow) activeFlowsById.delete(flow.id);
    if (activeFlowsByState.get(flow.state) === flow) activeFlowsByState.delete(flow.state);
    releaseListener(flow.listener);
  };

  const failFlow = (flow: PendingFlow, error: McpOAuthError) => {
    if (flow.settled) return;
    finishFlow(flow);
    flow.rejectDone(error);
  };

  const cancelFlow = (flow: PendingFlow) => {
    if (flow.settled) return;
    flow.abortController.abort();
    failFlow(flow, new McpOAuthError("cancelled", "OAuth sign-in was cancelled."));
  };

  const completeCallbackForFlow = async (flow: PendingFlow, callbackUrl: URL): Promise<void> => {
    if (flow.settled || flow.claimed) {
      throw new McpOAuthError("callback", "OAuth callback has already been processed.");
    }
    flow.claimed = true;
    if (activeFlowsByState.get(flow.state) === flow) activeFlowsByState.delete(flow.state);

    const secrets = [flow.client.client_secret, flow.codeVerifier];
    const work = (async () => {
      try {
        const expectedIssuer = flow.discovery.metadata?.issuer ?? flow.discovery.authorizationServerUrl;
        const issSupported =
          flow.discovery.metadata &&
          "authorization_response_iss_parameter_supported" in flow.discovery.metadata &&
          flow.discovery.metadata.authorization_response_iss_parameter_supported === true;
        const iss = callbackUrl.searchParams.get("iss");
        if (iss !== null) {
          if (normalizeIssuer(iss) !== normalizeIssuer(expectedIssuer)) {
            throw new McpOAuthError("callback", "OAuth callback issuer mismatch.");
          }
        } else if (issSupported) {
          throw new McpOAuthError("callback", "OAuth callback is missing required issuer parameter.");
        }

        const oauthErr = callbackUrl.searchParams.get("error");
        if (oauthErr) {
          const desc = callbackUrl.searchParams.get("error_description") ?? oauthErr;
          if (oauthErr === "access_denied") {
            throw new McpOAuthError("callback", desc, { reason: "denied", oauthError: oauthErr, secrets });
          }
          throw new McpOAuthError("callback", desc, { oauthError: oauthErr, secrets });
        }

        const code = callbackUrl.searchParams.get("code")?.trim();
        if (!code) {
          throw new McpOAuthError("callback", "OAuth callback did not include an authorization code.");
        }
        secrets.push(code);

        const safeTokenFetch = makeSafeFetch(flow.discovery.authNetwork, {
          allowRedirects: false,
          signal: flow.abortController.signal,
          normalizeTokenErrors: true,
          secrets,
        });

        const { clientAuth, authErrors } = await loadMcpOAuthSdk();
        let tokens: OAuthTokens;
        try {
          tokens = await clientAuth.exchangeAuthorization(flow.discovery.authorizationServerUrl, {
            metadata: flow.discovery.metadata,
            clientInformation: flow.client as OAuthClientInformationMixed,
            authorizationCode: code,
            codeVerifier: flow.codeVerifier,
            redirectUri: flow.redirectUri,
            resource: flow.discovery.resource,
            fetchFn: safeTokenFetch,
          });
        } catch (error) {
          const classified = classifyOAuthFailure(error, "exchange", secrets);
          if (
            flow.clientSource === "dcr" &&
            (error instanceof authErrors.InvalidClientError || error instanceof authErrors.UnauthorizedClientError)
          ) {
            await removeVault(flow.id).catch(() => undefined);
          }
          throw classified;
        }

        if (!tokens.access_token) {
          throw new McpOAuthError("error", "Authorization server returned an empty access token.", { secrets });
        }
        secrets.push(tokens.access_token, tokens.refresh_token, tokens.id_token);

        if (flow.settled || flow.abortController.signal.aborted || generationOf(flow.id) !== flow.generation) {
          throw new McpOAuthError("cancelled", "OAuth sign-in was cancelled.");
        }

        const storedTokens: StoredTokens = {
          access_token: tokens.access_token,
          token_type: tokens.token_type,
          ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
          ...(tokens.expires_in !== undefined ? { expires_in: tokens.expires_in } : {}),
          ...(tokens.scope !== undefined ? { scope: tokens.scope } : {}),
          ...(tokens.id_token !== undefined ? { id_token: tokens.id_token } : {}),
        };
        const record: StoredMcpOAuthRecord = {
          version: RECORD_VERSION,
          url: flow.serverUrl,
          ...(typeof flow.network === "object" && { privateHost: flow.network.privateHost }),
          ...(typeof flow.discovery.authNetwork === "object" && { privateAuthHost: flow.discovery.authNetwork.privateHost }),
          authorizationServerUrl: flow.discovery.authorizationServerUrl,
          ...(flow.discovery.resource ? { resource: flow.discovery.resource.href } : {}),
          ...(flow.discovery.resourceMetadata ? { resourceMetadata: flow.discovery.resourceMetadata } : {}),
          ...(flow.discovery.metadata ? { metadata: flow.discovery.metadata } : {}),
          client: flow.client,
          clientSource: flow.clientSource,
          redirectUri: flow.redirectUri,
          ...(flow.discovery.scope ? { scope: flow.discovery.scope } : {}),
          tokens: storedTokens,
          expiresAt: computeExpiresAt(tokens, now()),
          updatedAt: now(),
        };

        await withVaultLock(flow.id, async () => {
          if (flow.settled || flow.abortController.signal.aborted || generationOf(flow.id) !== flow.generation) {
            throw new McpOAuthError("cancelled", "OAuth sign-in was cancelled.");
          }
          bumpGeneration(flow.id);
          refreshing.delete(flow.id);
          await writeVault(flow.id, record);
        });
        log("info", `mcp-oauth connected id=${flow.id} source=${flow.clientSource}`, secrets);
        finishFlow(flow);
        flow.resolveDone();
      } catch (error) {
        const classified =
          error instanceof McpOAuthError ? error : classifyOAuthFailure(error, "exchange", secrets);
        log("warn", `mcp-oauth callback failed id=${flow.id} code=${classified.code}: ${classified.message}`, secrets);
        failFlow(flow, classified);
        throw classified;
      }
    })();

    flow.exchangePromise = work;
    return work;
  };

  const findFlowByState = (state: string): PendingFlow | undefined => {
    for (const [expected, flow] of activeFlowsByState) {
      if (constantTimeEquals(expected, state)) return flow;
    }
    return undefined;
  };

  const handleHttpCallback = (req: IncomingMessage, res: ServerResponse, listener: CallbackListener) => {
    if ((req.method ?? "GET").toUpperCase() !== "GET") {
      writeCallbackResponse(res, 405, "Method Not Allowed", "Only GET callbacks are accepted.");
      return;
    }
    const parsed = tryParseUrl(`http://${CALLBACK_HOST}:${listener.port}${req.url ?? "/"}`);
    if (!parsed || parsed.pathname !== CALLBACK_PATH) {
      writeCallbackResponse(res, 404, "Not Found", "Unknown OAuth callback path.");
      return;
    }
    const state = parsed.searchParams.get("state");
    if (!state) {
      writeCallbackResponse(res, 400, "Invalid Request", "Missing OAuth state parameter.");
      return;
    }
    const flow = findFlowByState(state);
    if (!flow || flow.listener !== listener || flow.settled || flow.claimed) {
      writeCallbackResponse(res, 400, "Invalid State", "This sign-in request is invalid or has expired.");
      return;
    }
    // 응답 HTML이 브라우저로 전송되기 전에 리스너가 소켓을 끊지 않도록 응답 완료까지 참조를 유지한다.
    listener.refs += 1;
    let released = false;
    const releaseResponse = () => {
      if (released) return;
      released = true;
      releaseListener(listener);
    };
    res.once("finish", releaseResponse);
    res.once("close", releaseResponse);
    void completeCallbackForFlow(flow, parsed).then(
      () => {
        writeCallbackResponse(res, 200, "Sign-in complete", "You can close this tab and return to Fleet.");
      },
      (error: unknown) => {
        const denied = error instanceof McpOAuthError && error.reason === "denied";
        writeCallbackResponse(
          res,
          denied ? 200 : 400,
          denied ? "Sign-in cancelled" : "Sign-in failed",
          denied
            ? "Authorization was denied. You can close this tab and return to Fleet."
            : "Fleet could not complete sign-in. Return to Fleet for details.",
        );
      },
    );
  };

  const openListenerOnPort = (port: number): Promise<CallbackListener> => {
    const existing = port > 0 ? listenersByPort.get(port) : undefined;
    if (existing && !existing.closed) {
      existing.refs += 1;
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      const server = createServer();
      const listener: CallbackListener = {
        port,
        redirectUri: "",
        server,
        refs: 1,
        closed: false,
      };
      server.on("request", (req, res) => handleHttpCallback(req, res, listener));
      server.once("error", (error) => {
        reject(error);
      });
      server.listen(port, CALLBACK_HOST, () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          server.close();
          reject(new McpOAuthError("callback", "Failed to determine OAuth callback port."));
          return;
        }
        const bound: CallbackListener = {
          port: address.port,
          redirectUri: `http://${CALLBACK_HOST}:${address.port}${CALLBACK_PATH}`,
          server,
          refs: 1,
          closed: false,
        };
        // request 핸들러가 실제 바인딩된 listener 객체를 보도록 바꾼다.
        server.removeAllListeners("request");
        server.on("request", (req, res) => handleHttpCallback(req, res, bound));
        server.unref?.();
        listenersByPort.set(bound.port, bound);
        resolve(bound);
      });
    });
  };

  const acquireListener = async (requireFixedPort: boolean): Promise<CallbackListener> => {
    try {
      return await openListenerOnPort(fixedCallbackPort);
    } catch (error) {
      const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
      if (!requireFixedPort && code === "EADDRINUSE") {
        try {
          return await openListenerOnPort(0);
        } catch (fallbackError) {
          throw new McpOAuthError("callback", "Unable to start local OAuth callback listener.", {
            cause: fallbackError,
          });
        }
      }
      throw new McpOAuthError(
        "callback",
        code === "EADDRINUSE"
          ? `OAuth callback port ${fixedCallbackPort} is already in use.`
          : "Unable to start local OAuth callback listener.",
        { cause: error },
      );
    }
  };

  const revokeTokensBestEffort = async (record: StoredMcpOAuthRecord): Promise<void> => {
    const endpoint =
      record.metadata && "revocation_endpoint" in record.metadata ? record.metadata.revocation_endpoint : undefined;
    if (!endpoint || !record.tokens) return;
    const serverUrl = tryParseUrl(record.url);
    if (!serverUrl) return;
    let network: OAuthNetwork;
    let revocationUrl: URL;
    try {
      const mcpNetwork = await serverNetwork(serverUrl, record);
      assertSafeUrl(serverUrl, mcpNetwork, "MCP server");
      network = storedAuthNetwork(mcpNetwork, record);
      revocationUrl = assertSafeUrl(endpoint, network, "revocation endpoint");
    } catch {
      return;
    }

    const supportedMethods =
      (record.metadata &&
      "revocation_endpoint_auth_methods_supported" in record.metadata &&
      Array.isArray(record.metadata.revocation_endpoint_auth_methods_supported)
        ? record.metadata.revocation_endpoint_auth_methods_supported
        : record.metadata?.token_endpoint_auth_methods_supported) ?? [];
    const { clientAuth } = await loadMcpOAuthSdk();
    const authMethod = clientAuth.selectClientAuthMethod(record.client as OAuthClientInformationMixed, supportedMethods);

    const targets: readonly { readonly token: string; readonly hint: "refresh_token" | "access_token" }[] = [
      ...(record.tokens.refresh_token ? [{ token: record.tokens.refresh_token, hint: "refresh_token" as const }] : []),
      { token: record.tokens.access_token, hint: "access_token" as const },
    ];
    const secrets = [record.client.client_secret, record.tokens.refresh_token, record.tokens.access_token];
    const safeFetch = makeSafeFetch(network, {
      allowRedirects: false,
      timeoutMs: DEFAULT_REVOCATION_TIMEOUT_MS,
      secrets,
    });

    for (const target of targets) {
      const params = new URLSearchParams({
        token: target.token,
        token_type_hint: target.hint,
      });
      const headers = new Headers({
        "content-type": "application/x-www-form-urlencoded",
      });
      if (authMethod === "client_secret_basic" && record.client.client_secret) {
        const credentials = Buffer.from(`${record.client.client_id}:${record.client.client_secret}`).toString("base64");
        headers.set("authorization", `Basic ${credentials}`);
      } else if (authMethod === "client_secret_post") {
        params.set("client_id", record.client.client_id);
        if (record.client.client_secret) params.set("client_secret", record.client.client_secret);
      } else {
        params.set("client_id", record.client.client_id);
      }
      try {
        const response = await safeFetch(revocationUrl, {
          method: "POST",
          headers,
          body: params,
        });
        await response.body?.cancel().catch(() => undefined);
      } catch (error) {
        log(
          "warn",
          `mcp-oauth revocation skipped: ${error instanceof Error ? error.message : String(error)}`,
          secrets,
        );
      }
    }
  };

  return {
    async clientInfo(id: string, url: string): Promise<McpOAuthClientInfo | undefined> {
      if (isFigmaMcpUrl(url)) return undefined;
      const known = matchKnownStaticService(url);
      const record = await readVault(id);
      const hasStaticClient = record?.clientSource === "static" && Boolean(record.client.client_id.trim());
      if (known) {
        const configured = hasStaticClient && (!known.secretRequired || Boolean(record?.client.client_secret));
        return {
          configured,
          redirectUri: record?.clientSource === "static" ? record.redirectUri : fixedRedirectUri,
          secretRequired: known.secretRequired,
        };
      }
      if (hasStaticClient && record) {
        const secretRequired = inferSecretRequired(record.metadata);
        return {
          configured: !secretRequired || Boolean(record.client.client_secret),
          redirectUri: record.redirectUri || fixedRedirectUri,
          secretRequired,
        };
      }
      const hint = staticHintsById.get(id) ?? staticHintsByUrl.get(stripTrailingSlashKey(url));
      if (hint) {
        return {
          configured: false,
          redirectUri: fixedRedirectUri,
          secretRequired: hint.secretRequired,
        };
      }
      return undefined;
    },

    async start(input: McpOAuthStartInput): Promise<McpOAuthFlow> {
      if (disposed) throw new McpOAuthError("cancelled", "OAuth service has been disposed.");
      const id = input.id.trim();
      if (!id) throw new McpOAuthError("error", "Server id is required.");
      if (isFigmaMcpUrl(input.url)) {
        throw new McpOAuthError("unsupported", "Figma MCP uses the Claude authentication path.", {
          reason: "figma_excluded",
        });
      }

      const parsedUrl = tryParseUrl(input.url);
      if (!parsedUrl) throw new McpOAuthError("unsupported", "Invalid MCP server URL.", { reason: "unsafe_url" });
      const knownStatic = matchKnownStaticService(parsedUrl.href);
      const providedClientId = input.clientId?.trim() || undefined;
      const providedClientSecret = input.clientSecret?.trim() || undefined;
      const existing = await readVault(id);

      // 정적 앱이 필수인 서비스(GitHub·Asana)는 탐색 전에 앱 설정 누락을 바로 알린다.
      if (knownStatic) {
        assertSafeUrl(parsedUrl, "public", "MCP server");
        const reusableStatic = existing?.clientSource === "static" ? existing.client : undefined;
        const effectiveClientId = providedClientId ?? reusableStatic?.client_id;
        const effectiveSecret =
          providedClientId !== undefined ? providedClientSecret : reusableStatic?.client_secret;
        if (!effectiveClientId || (knownStatic.secretRequired && !effectiveSecret)) {
          throw new McpOAuthError(
            "client",
            "Pre-registered OAuth client credentials are required for this server.",
            { secrets: [providedClientSecret] },
          );
        }
      }

      // 재인증도 저장된 앱 자격을 사용할 수 있으므로 최초 로그인 때의 대역을 유지한다.
      const network = await serverNetwork(parsedUrl, existing ?? undefined);
      const serverUrl = assertSafeUrl(parsedUrl, network, "MCP server");
      const discovery = await discoverServer(serverUrl, network, existing);
      if (!providedClientId && existing?.clientSource === "static" &&
          normalizeIssuer(existing.authorizationServerUrl) !== normalizeIssuer(discovery.authorizationServerUrl)) {
        throw new McpOAuthError("client", "The authorization server changed. Enter the app registration for the new issuer.");
      }
      const secretRequired = inferSecretRequired(discovery.metadata, knownStatic);
      const isStaticRequest =
        providedClientId !== undefined || Boolean(knownStatic) || existing?.clientSource === "static";

      if (!isStaticRequest && !discovery.metadata?.registration_endpoint) {
        const hint: StaticHint = { secretRequired };
        staticHintsById.set(id, hint);
        staticHintsByUrl.set(stripTrailingSlashKey(serverUrl.href), hint);
        throw new McpOAuthError(
          "client",
          "Authorization server does not support dynamic client registration; pre-registered client credentials are required.",
        );
      }

      if (isStaticRequest) {
        const reusableStatic = existing?.clientSource === "static" ? existing.client : undefined;
        const effectiveClientId = providedClientId ?? reusableStatic?.client_id;
        const effectiveSecret =
          providedClientId !== undefined ? providedClientSecret : reusableStatic?.client_secret;
        if (!effectiveClientId || (secretRequired && !effectiveSecret)) {
          const hint: StaticHint = { secretRequired };
          staticHintsById.set(id, hint);
          staticHintsByUrl.set(stripTrailingSlashKey(serverUrl.href), hint);
          throw new McpOAuthError(
            "client",
            "Pre-registered OAuth client credentials are required for this server.",
            { secrets: [providedClientSecret] },
          );
        }
      }

      // 같은 서버에 이전 대기 흐름이 있으면 정리하고 새 흐름을 시작한다.
      const previousFlow = activeFlowsById.get(id);
      if (previousFlow) cancelFlow(previousFlow);

      const listener = await acquireListener(isStaticRequest);
      try {
        let client: StoredClientInfo;
        let clientSource: "dcr" | "static";

        if (isStaticRequest) {
          const reusableStatic = existing?.clientSource === "static" ? existing.client : undefined;
          const clientId = (providedClientId ?? reusableStatic!.client_id).trim();
          const clientSecret =
            providedClientId !== undefined ? providedClientSecret : reusableStatic?.client_secret;
          client = {
            client_id: clientId,
            ...(clientSecret ? { client_secret: clientSecret } : {}),
            redirect_uris: [listener.redirectUri],
          };
          clientSource = "static";
        } else {
          const canReuseDcr =
            existing?.clientSource === "dcr" &&
            !existing.clientInvalidated &&
            normalizeIssuer(existing.authorizationServerUrl) === normalizeIssuer(discovery.authorizationServerUrl) &&
            existing.redirectUri === listener.redirectUri &&
            (existing.client.client_secret_expires_at === undefined ||
              existing.client.client_secret_expires_at === 0 ||
              existing.client.client_secret_expires_at * 1000 > now() + 60_000);

          if (canReuseDcr && existing) {
            client = existing.client;
          } else {
            const clientMetadata: OAuthClientMetadata = {
              client_name: CLIENT_NAME,
              redirect_uris: [listener.redirectUri],
              grant_types: ["authorization_code", "refresh_token"],
              response_types: ["code"],
              token_endpoint_auth_method: selectRegistrationAuthMethod(discovery.metadata),
              ...(discovery.scope ? { scope: discovery.scope } : {}),
            };
            const { clientAuth } = await loadMcpOAuthSdk();
            const safeRegFetch = makeSafeFetch(discovery.authNetwork, { allowRedirects: false });
            try {
              const registered = await clientAuth.registerClient(discovery.authorizationServerUrl, {
                metadata: discovery.metadata,
                clientMetadata,
                scope: discovery.scope,
                fetchFn: safeRegFetch,
              });
              client = {
                client_id: registered.client_id,
                ...(registered.client_secret ? { client_secret: registered.client_secret } : {}),
                ...(registered.client_id_issued_at !== undefined
                  ? { client_id_issued_at: registered.client_id_issued_at }
                  : {}),
                ...(registered.client_secret_expires_at !== undefined
                  ? { client_secret_expires_at: registered.client_secret_expires_at }
                  : {}),
                ...(registered.token_endpoint_auth_method
                  ? { token_endpoint_auth_method: registered.token_endpoint_auth_method }
                  : {}),
                redirect_uris: registered.redirect_uris,
              };
            } catch (error) {
              const classified = classifyOAuthFailure(error, "registration");
              if (classified.code === "registration") {
                const hint: StaticHint = { secretRequired };
                staticHintsById.set(id, hint);
                staticHintsByUrl.set(stripTrailingSlashKey(serverUrl.href), hint);
              }
              throw classified;
            }
          }
          clientSource = "dcr";
        }

        const state = randomBytes(32).toString("base64url");
        let authorizationUrl: URL;
        let codeVerifier: string;
        const { clientAuth } = await loadMcpOAuthSdk();
        try {
          const started = await clientAuth.startAuthorization(discovery.authorizationServerUrl, {
            metadata: discovery.metadata,
            clientInformation: client as OAuthClientInformationMixed,
            redirectUrl: listener.redirectUri,
            scope: discovery.scope,
            state,
            resource: discovery.resource,
          });
          authorizationUrl = assertSafeUrl(started.authorizationUrl, discovery.authNetwork, "authorization endpoint");
          // 브라우저로 넘기는 URL은 makeSafeFetch를 거치지 않는다.
          await verifyResolvedIps(authorizationUrl, discovery.authNetwork);
          codeVerifier = started.codeVerifier;
        } catch (error) {
          throw classifyOAuthFailure(error, "discovery", [client.client_secret]);
        }

        let resolveDone!: () => void;
        let rejectDone!: (error: unknown) => void;
        const done = new Promise<void>((resolve, reject) => {
          resolveDone = resolve;
          rejectDone = reject;
        });

        const flow: PendingFlow = {
          id,
          generation: generationOf(id),
          state,
          redirectUri: listener.redirectUri,
          redirectPath: CALLBACK_PATH,
          serverUrl: serverUrl.href,
          network,
          discovery,
          client,
          clientSource,
          codeVerifier,
          listener,
          abortController: new AbortController(),
          timer: null,
          settled: false,
          claimed: false,
          resolveDone,
          rejectDone,
        };

        flow.timer = setTimeout(() => {
          if (flow.settled || flow.claimed) return;
          flow.abortController.abort();
          failFlow(flow, new McpOAuthError("timeout", "OAuth sign-in timed out."));
        }, flowTimeoutMs);
        flow.timer.unref?.();

        activeFlowsById.set(id, flow);
        activeFlowsByState.set(state, flow);
        log("info", `mcp-oauth started id=${id} source=${clientSource}`, [client.client_secret, codeVerifier]);

        return {
          url: authorizationUrl.href,
          ...(typeof discovery.authNetwork === "object" && { privateAuthHost: authorizationUrl.hostname }),
          done,
          cancel() {
            cancelFlow(flow);
          },
          async submitCallback(rawCallbackUrl: string): Promise<void> {
            if (flow.settled) {
              throw new McpOAuthError("callback", "OAuth sign-in flow is no longer active.");
            }
            if (flow.claimed && flow.exchangePromise) {
              throw new McpOAuthError("callback", "OAuth callback has already been submitted.");
            }
            const parsedCallback = tryParseUrl(rawCallbackUrl.trim());
            if (
              !parsedCallback ||
              parsedCallback.protocol !== "http:" ||
              !isLoopbackHostname(parsedCallback.hostname) ||
              parsedCallback.pathname !== flow.redirectPath
            ) {
              throw new McpOAuthError("callback", "Invalid OAuth callback URL.");
            }
            const callbackState = parsedCallback.searchParams.get("state");
            if (!callbackState || !constantTimeEquals(callbackState, flow.state)) {
              throw new McpOAuthError("callback", "OAuth callback state mismatch.");
            }
            await completeCallbackForFlow(flow, parsedCallback);
          },
        };
      } catch (error) {
        releaseListener(listener);
        throw error;
      }
    },

    async connected(id: string): Promise<boolean> {
      const record = await readVault(id);
      if (!record?.tokens?.access_token) return false;
      if (record.expiresAt !== undefined && record.expiresAt <= now() && !record.tokens.refresh_token) {
        return false;
      }
      return true;
    },

    async accessToken(id: string, callOptions?: { readonly forceRefresh?: boolean }): Promise<string | null> {
      // 해제가 첫 조회 도중 시작되면 이전 레코드를 새 연결의 세대로 취급하지 않는다.
      // 이미 해제 중이면 삭제가 끝난 뒤 조회한다. 네트워크 요청은 잠금 밖에서 수행한다.
      const startGen = generationOf(id);
      const readCurrent = () => withVaultLock(id, () => readVault(id));
      const record = await readCurrent();
      if (generationOf(id) !== startGen) return (await readCurrent())?.tokens?.access_token ?? null;
      if (!record) return null;
      if (!record.tokens?.access_token) {
        if (record.expired) {
          throw new McpOAuthError("expired", "OAuth session has expired. Sign in again.", {
            oauthError: "invalid_grant",
          });
        }
        return null;
      }

      const forceRefresh = callOptions?.forceRefresh === true;
      const isExpired = record.expiresAt !== undefined && record.expiresAt <= now();
      const needsRefresh =
        forceRefresh || (record.expiresAt !== undefined && record.expiresAt - now() <= refreshSkewMs);

      if (!needsRefresh) return record.tokens.access_token;

      if (!record.tokens.refresh_token) {
        if (!forceRefresh && !isExpired) return record.tokens.access_token;
        await withVaultLock(id, async () => {
          if (generationOf(id) !== startGen) return;
          await writeVault(id, {
            ...record,
            tokens: undefined,
            expiresAt: undefined,
            expired: true,
            updatedAt: now(),
          });
        });
        throw new McpOAuthError("expired", "OAuth access token expired and no refresh token is available.", {
          oauthError: "invalid_grant",
        });
      }

      const existingRefresh = refreshing.get(id);
      if (existingRefresh) return existingRefresh;

      const work = (async (): Promise<string | null> => {
        const latest = await readCurrent();
        if (generationOf(id) !== startGen) return (await readCurrent())?.tokens?.access_token ?? null;
        if (!latest) return null;
        if (!latest.tokens?.access_token) {
          if (latest.expired) {
            throw new McpOAuthError("expired", "OAuth session has expired. Sign in again.", {
              oauthError: "invalid_grant",
            });
          }
          return null;
        }
        if (
          !forceRefresh &&
          latest.expiresAt !== undefined &&
          latest.expiresAt - now() > refreshSkewMs
        ) {
          return latest.tokens.access_token;
        }
        if (!latest.tokens.refresh_token) {
          if (!forceRefresh && (latest.expiresAt === undefined || latest.expiresAt > now())) {
            return latest.tokens.access_token;
          }
          await withVaultLock(id, async () => {
            if (generationOf(id) !== startGen) return;
            await writeVault(id, {
              ...latest,
              tokens: undefined,
              expiresAt: undefined,
              expired: true,
              updatedAt: now(),
            });
          });
          throw new McpOAuthError("expired", "OAuth access token expired and no refresh token is available.", {
            oauthError: "invalid_grant",
          });
        }

        const serverUrl = tryParseUrl(latest.url);
        if (!serverUrl) {
          throw new McpOAuthError("unsupported", "Stored MCP server URL is invalid.", { reason: "unsafe_url" });
        }
        const mcpNetwork = await serverNetwork(serverUrl, latest);
        assertSafeUrl(serverUrl, mcpNetwork, "MCP server");
        const network = storedAuthNetwork(mcpNetwork, latest);

        const secrets = [latest.client.client_secret, latest.tokens.refresh_token, latest.tokens.access_token];
        try {
          assertSafeUrl(latest.authorizationServerUrl, network, "authorization server");
          if (latest.metadata?.token_endpoint) {
            assertSafeUrl(latest.metadata.token_endpoint, network, "token endpoint");
          }
          const safeTokenFetch = makeSafeFetch(network, {
            allowRedirects: false,
            normalizeTokenErrors: true,
            secrets,
          });
          const { clientAuth } = await loadMcpOAuthSdk();
          const refreshed = await clientAuth.refreshAuthorization(latest.authorizationServerUrl, {
            metadata: latest.metadata,
            clientInformation: latest.client as OAuthClientInformationMixed,
            refreshToken: latest.tokens.refresh_token,
            resource: latest.resource ? new URL(latest.resource) : undefined,
            fetchFn: safeTokenFetch,
          });
          secrets.push(refreshed.access_token, refreshed.refresh_token, refreshed.id_token);

          if (!refreshed.access_token) {
            throw new McpOAuthError("error", "Authorization server returned an empty access token.", { secrets });
          }

          const nextTokens: StoredTokens = {
            access_token: refreshed.access_token,
            token_type: refreshed.token_type,
            refresh_token: refreshed.refresh_token ?? latest.tokens.refresh_token,
            ...(refreshed.expires_in !== undefined ? { expires_in: refreshed.expires_in } : {}),
            ...(refreshed.scope !== undefined
              ? { scope: refreshed.scope }
              : latest.tokens.scope !== undefined
                ? { scope: latest.tokens.scope }
                : {}),
            ...(refreshed.id_token !== undefined ? { id_token: refreshed.id_token } : {}),
          };
          const nextRecord: StoredMcpOAuthRecord = {
            ...latest,
            tokens: nextTokens,
            expiresAt: computeExpiresAt(refreshed, now()),
            expired: undefined,
            clientInvalidated: undefined,
            updatedAt: now(),
          };

          const superseded = await withVaultLock(id, async () => {
            if (generationOf(id) !== startGen) return true;
            await writeVault(id, nextRecord);
            return false;
          });
          if (superseded) {
            // 갱신 도중 disconnect 또는 새 로그인이 발생했으므로 이전 갱신 결과는 버리고 현재 상태를 따른다.
            const current = await readCurrent();
            return current?.tokens?.access_token ?? null;
          }
          log("info", `mcp-oauth refreshed id=${id}`, secrets);
          return nextTokens.access_token;
        } catch (error) {
          if (generationOf(id) !== startGen) {
            const current = await readCurrent();
            return current?.tokens?.access_token ?? null;
          }
          if (
            error instanceof McpOAuthError &&
            (error.code === "mcp_vault_unavailable" || error.code === "mcp_vault_corrupt")
          ) {
            throw error;
          }

          const classified = classifyOAuthFailure(error, "refresh", secrets);

          if (isPermanentTokenRejection(error)) {
            log("warn", `mcp-oauth refresh rejected id=${id} code=${classified.code}: ${classified.message}`, secrets);
            const authErrors = loadedMcpOAuthSdk?.authErrors;
            const invalidateClient =
              latest.clientSource === "dcr" &&
              Boolean(authErrors && (error instanceof authErrors.InvalidClientError || error instanceof authErrors.UnauthorizedClientError));
            await withVaultLock(id, async () => {
              if (generationOf(id) !== startGen) return;
              await writeVault(id, {
                ...latest,
                ...(invalidateClient ? { client: { client_id: latest.client.client_id }, clientInvalidated: true } : {}),
                tokens: undefined,
                expiresAt: undefined,
                expired: true,
                updatedAt: now(),
              });
            });
            throw new McpOAuthError("expired", classified.message, {
              cause: error,
              oauthError: classified.oauthError ?? "invalid_grant",
              secrets,
            });
          }

          if (isTransientError(error)) {
            log(
              "warn",
              `mcp-oauth refresh transient failure id=${id} code=${classified.code}: ${classified.message}`,
              secrets,
            );
            if (!forceRefresh && (latest.expiresAt === undefined || latest.expiresAt > now())) {
              return latest.tokens.access_token;
            }
            throw classified;
          }

          log("warn", `mcp-oauth refresh failed id=${id} code=${classified.code}: ${classified.message}`, secrets);
          throw classified;
        }
      })();

      refreshing.set(id, work);
      try {
        return await work;
      } finally {
        if (refreshing.get(id) === work) refreshing.delete(id);
      }
    },

    async disconnect(id: string, disconnectOptions?: { readonly clearClient?: boolean }): Promise<void> {
      bumpGeneration(id);
      const pending = activeFlowsById.get(id);
      if (pending) cancelFlow(pending);
      refreshing.delete(id);

      const record = await withVaultLock(id, async () => {
        let current: StoredMcpOAuthRecord | null;
        try {
          current = await readVault(id);
        } catch (error) {
          if (error instanceof McpOAuthError && error.code === "mcp_vault_corrupt") {
            await removeVault(id);
            return null;
          }
          throw error;
        }
        if (!current) {
          await removeVault(id);
          return null;
        }
        if (current.clientSource === "static" && disconnectOptions?.clearClient !== true) {
          await writeVault(id, {
            ...current,
            tokens: undefined,
            expiresAt: undefined,
            expired: undefined,
            updatedAt: now(),
          });
        } else {
          await removeVault(id);
        }
        return current;
      });

      if (record) {
        await revokeTokensBestEffort(record);
      }
      log("info", `mcp-oauth disconnected id=${id}`);
    },

    dispose(): void {
      disposed = true;
      for (const flow of [...activeFlowsById.values()]) cancelFlow(flow);
      activeFlowsById.clear();
      activeFlowsByState.clear();
      for (const listener of [...listenersByPort.values()]) {
        listener.refs = 0;
        listener.closed = true;
        listener.server.close();
        listener.server.closeAllConnections?.();
      }
      listenersByPort.clear();
    },
  };
}
