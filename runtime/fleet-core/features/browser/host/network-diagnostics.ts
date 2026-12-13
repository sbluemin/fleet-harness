/**
 * 네트워크 진단 정보 정제(allowlist-first) 유틸리티.
 * URL, 요청/응답 헤더, 요청/응답 본문에서 자격 증명·토큰·개인정보를 기본 제외하고
 * 안전한 진단 메타데이터만 남긴다.
 */

export const REQUEST_HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "content-length",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "origin",
  "pragma",
  "range",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "x-requested-with",
  "x-request-id",
  "x-correlation-id",
  "x-trace-id",
  "x-fixture-trace",
  "traceparent",
  "tracestate",
  "x-amzn-trace-id",
  "cf-ray",
]);

export const RESPONSE_HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  "age",
  "cache-control",
  "content-encoding",
  "content-length",
  "content-type",
  "etag",
  "expires",
  "last-modified",
  "location",
  "retry-after",
  "server",
  "vary",
  "via",
  "x-cache",
  "x-content-type-options",
  "x-correlation-id",
  "x-fixture-trace",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-request-id",
  "x-response-time",
  "x-trace-id",
  "traceparent",
  "cf-ray",
  "x-amzn-requestid",
]);

const HEADER_VALUE_MAX_LEN = 200;
const HEADER_MAX_COUNT = 24;
const URL_MAX_LEN = 512;
const URL_MATCH_MAX_LEN = 4096;
const URL_MAX_QUERY_PARAMS = 16;
const URL_MAX_QUERY_KEY_LEN = 64;

const REQUEST_BODY_MAX_RAW_BYTES = 16 * 1024;
const REQUEST_BODY_MAX_DEPTH = 4;
const REQUEST_BODY_MAX_KEYS = 20;
const REQUEST_BODY_MAX_ITEMS = 20;
const REQUEST_BODY_MAX_NODES = 60;
const REQUEST_BODY_MAX_STRING_LEN = 160;
const REQUEST_BODY_MAX_SUMMARY_CHARS = 2048;

const SENSITIVE_HEADER_NAME_RE = /(?:auth|cookie|token|secret|key|pass|cred|session)/i;
const SENSITIVE_KEY_RE = /(?:pass|pwd|secret|token|auth|cookie|session|key|cred|jwt|bearer|otp|pin|ssn|cvv|cvc|card|email|phone|private|signature|sig|csrf|xsrf|(?:auth|oauth|verify|verification|otp|mfa|pass|access|recovery|security|pin|invite|reset)[_-]?code|passcode)/i;
const SENSITIVE_QUERY_KEY_RE = /(?:pass|pwd|secret|token|auth|cookie|session|key|cred|jwt|bearer|otp|pin|ssn|cvv|cvc|card|email|phone|private|signature|sig|csrf|xsrf|code)/i;
const SENSITIVE_PATH_RE = /(?:^|\/)(?:login|signin|sign-in|auth|oauth|oauth2|token|tokens|password|passwd|register|signup|sign-up|session|sessions|2fa|mfa|otp|secret|secrets|credential|credentials|payment|payments|checkout|card|cards)(?:\/|$)/i;

const AUTH_SCHEME_VALUE_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?\b/g;
const KNOWN_SECRET_PREFIX_RE = /\b(?:(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_SECRET_VALUE_RE = /^[A-Za-z0-9+/_-]{40,}={0,2}$/;

export interface SanitizedHeadersResult {
  readonly headers: Record<string, string>;
  readonly omittedCount: number;
}

export type NetworkRequestBodySummary =
  | {
    readonly omitted: true;
    readonly reason: "sensitive_endpoint" | "unsupported_content_type" | "too_large" | "unparseable" | "unavailable" | "summary_too_large";
    readonly contentType: string | null;
    readonly bytes: number;
  }
  | {
    readonly omitted: false;
    readonly contentType: string | null;
    readonly bytes: number;
    readonly summary: unknown;
  };

function containsHeaderSecret(value: string): boolean {
  AUTH_SCHEME_VALUE_RE.lastIndex = 0;
  JWT_RE.lastIndex = 0;
  KNOWN_SECRET_PREFIX_RE.lastIndex = 0;
  return AUTH_SCHEME_VALUE_RE.test(value) || JWT_RE.test(value) || KNOWN_SECRET_PREFIX_RE.test(value);
}

function isOpaqueSecretString(value: string): boolean {
  if (value.length < 40) return false;
  if (/^https?:\/\//i.test(value)) return false;
  if (UUID_RE.test(value)) return false;
  return OPAQUE_SECRET_VALUE_RE.test(value);
}

function redactInlineSecrets(value: string): { readonly text: string; readonly changed: boolean } {
  let changed = false;
  const replace = (input: string, re: RegExp): string => {
    re.lastIndex = 0;
    return input.replace(re, () => {
      changed = true;
      return "[redacted]";
    });
  };
  let out = replace(value, AUTH_SCHEME_VALUE_RE);
  out = replace(out, JWT_RE);
  out = replace(out, KNOWN_SECRET_PREFIX_RE);
  if (!changed && isOpaqueSecretString(out.trim())) {
    return { text: "[redacted]", changed: true };
  }
  return { text: out, changed };
}

function sanitizeSearchParams(params: URLSearchParams): string {
  const parts: string[] = [];
  let count = 0;
  let truncated = false;
  for (const [rawKey] of params) {
    if (count >= URL_MAX_QUERY_PARAMS) {
      truncated = true;
      break;
    }
    count += 1;
    const safeKey = rawKey.length > URL_MAX_QUERY_KEY_LEN || containsHeaderSecret(rawKey) || isOpaqueSecretString(rawKey)
      ? "[omitted]"
      : rawKey;
    const marker = SENSITIVE_QUERY_KEY_RE.test(rawKey) ? "[redacted]" : "[omitted]";
    parts.push(`${safeKey}=${marker}`);
  }
  if (parts.length === 0) return "";
  if (truncated) parts.push("…=[omitted]");
  return `?${parts.join("&")}`;
}

function clampString(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen - 1)}…`;
}

/**
 * URL 에서 userinfo(username/password), #hash, 쿼리 값을 제거한다.
 * 경로와 호스트는 유지해 `wait_for(network_url_contains)` 경로 매칭 호환성을 지킨다.
 */
export function sanitizeNetworkUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  const trimmed = rawUrl.trim();
  if (/^data:/i.test(trimmed)) {
    const comma = trimmed.indexOf(",");
    const prefix = comma >= 0 ? trimmed.slice(0, Math.min(comma, 80)) : trimmed.slice(0, 80);
    return `${prefix},[omitted]`;
  }
  const isRelative = trimmed.startsWith("/") && !trimmed.startsWith("//");
  try {
    const parsed = isRelative ? new URL(trimmed, "http://placeholder.invalid") : new URL(trimmed);
    const search = sanitizeSearchParams(parsed.searchParams);
    if (isRelative) {
      return clampString(`${parsed.pathname}${search}`, URL_MAX_LEN);
    }
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    parsed.search = "";
    const base = `${parsed.origin !== "null" ? `${parsed.origin}${parsed.pathname}` : `${parsed.protocol}//${parsed.host}${parsed.pathname}`}`;
    return clampString(`${base}${search}`, URL_MAX_LEN);
  } catch {
    const withoutHash = trimmed.replace(/#.*$/, "");
    const withoutQuery = withoutHash.replace(/\?.*$/, "");
    const withoutUserinfo = withoutQuery.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@]*@/, "$1");
    return clampString(withoutUserinfo, URL_MAX_LEN);
  }
}

/**
 * `wait_for(network_url_contains)` 내부 매칭 전용 URL 정제.
 * 출력에는 절대 노출하지 않으며 userinfo·#hash·민감 쿼리값·시크릿 패턴은 제거하고,
 * 비민감 쿼리값과 긴 경로(최대 4096자)는 매칭을 위해 유지한다.
 */
export function sanitizeNetworkMatchUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  const trimmed = rawUrl.trim();
  if (/^data:/i.test(trimmed)) return sanitizeNetworkUrl(trimmed);
  const isRelative = trimmed.startsWith("/") && !trimmed.startsWith("//");
  try {
    const parsed = isRelative ? new URL(trimmed, "http://placeholder.invalid") : new URL(trimmed);
    const parts: string[] = [];
    for (const [rawKey, rawVal] of parsed.searchParams) {
      const sensitive = SENSITIVE_QUERY_KEY_RE.test(rawKey)
        || containsHeaderSecret(rawKey)
        || isOpaqueSecretString(rawKey)
        || containsHeaderSecret(rawVal)
        || isOpaqueSecretString(rawVal.trim());
      parts.push(`${rawKey}=${sensitive ? "[redacted]" : rawVal}`);
    }
    const search = parts.length > 0 ? `?${parts.join("&")}` : "";
    if (isRelative) {
      return `${parsed.pathname}${search}`.slice(0, URL_MATCH_MAX_LEN);
    }
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    parsed.search = "";
    const base = `${parsed.origin !== "null" ? `${parsed.origin}${parsed.pathname}` : `${parsed.protocol}//${parsed.host}${parsed.pathname}`}`;
    return `${base}${search}`.slice(0, URL_MATCH_MAX_LEN);
  } catch {
    return sanitizeNetworkUrl(trimmed);
  }
}

export function isSensitiveNetworkPath(rawUrl: string): boolean {
  if (!rawUrl) return false;
  let pathname = rawUrl;
  try {
    const parsed = rawUrl.startsWith("/") ? new URL(rawUrl, "http://placeholder.invalid") : new URL(rawUrl);
    pathname = parsed.pathname;
  } catch {
    pathname = rawUrl.replace(/[?#].*$/, "");
  }
  return SENSITIVE_PATH_RE.test(pathname);
}

/** allowlist-first 헤더 정제. 허용목록에 없거나 민감 패턴이 섞인 헤더는 제외하고 건수만 센다. */
export function sanitizeHeaders(raw: unknown, direction: "request" | "response"): SanitizedHeadersResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { headers: {}, omittedCount: 0 };
  }
  const allowlist = direction === "request" ? REQUEST_HEADER_ALLOWLIST : RESPONSE_HEADER_ALLOWLIST;
  const headers: Record<string, string> = {};
  let omittedCount = 0;
  let keptCount = 0;

  for (const [rawName, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    if (!allowlist.has(name) || SENSITIVE_HEADER_NAME_RE.test(name)) {
      omittedCount += 1;
      continue;
    }
    let textValue = Array.isArray(rawValue)
      ? rawValue.map((item) => String(item ?? "")).join(", ")
      : String(rawValue ?? "");
    textValue = textValue.trim();
    if (direction === "response" && name === "location" && textValue) {
      textValue = sanitizeNetworkUrl(textValue);
    }
    if (containsHeaderSecret(textValue)) {
      omittedCount += 1;
      continue;
    }
    if (keptCount >= HEADER_MAX_COUNT) {
      omittedCount += 1;
      continue;
    }
    headers[name] = clampString(textValue, HEADER_VALUE_MAX_LEN);
    keptCount += 1;
  }

  return { headers, omittedCount };
}

function extractContentType(rawHeaders: unknown): string | null {
  if (!rawHeaders || typeof rawHeaders !== "object" || Array.isArray(rawHeaders)) return null;
  for (const [name, value] of Object.entries(rawHeaders as Record<string, unknown>)) {
    if (name.trim().toLowerCase() === "content-type") {
      const str = Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
      const mediaType = str.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      return mediaType ? clampString(mediaType, 80) : null;
    }
  }
  return null;
}

function sanitizeDiagnosticValue(
  value: unknown,
  depth: number,
  budget: { remaining: number },
): unknown {
  if (budget.remaining <= 0) return "[truncated]";
  budget.remaining -= 1;

  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    const redacted = redactInlineSecrets(value);
    return clampString(redacted.text, REQUEST_BODY_MAX_STRING_LEN);
  }
  if (depth >= REQUEST_BODY_MAX_DEPTH) return "[truncated]";

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    const limit = Math.min(value.length, REQUEST_BODY_MAX_ITEMS);
    for (let i = 0; i < limit; i += 1) {
      if (budget.remaining <= 0) {
        out.push("[truncated]");
        break;
      }
      out.push(sanitizeDiagnosticValue(value[i], depth + 1, budget));
    }
    if (value.length > limit) out.push(`[+${value.length - limit} more]`);
    return out;
  }

  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    let kept = 0;
    for (const [key, entryVal] of entries) {
      if (kept >= REQUEST_BODY_MAX_KEYS || budget.remaining <= 0) {
        out["…"] = `[+${entries.length - kept} keys omitted]`;
        break;
      }
      kept += 1;
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = "[redacted]";
      } else {
        out[key] = sanitizeDiagnosticValue(entryVal, depth + 1, budget);
      }
    }
    return out;
  }

  return "[omitted]";
}

/**
 * 요청 본문은 기본 제외하며, 비민감 엔드포인트의 JSON / form-urlencoded 에 한해
 * 민감 키·시크릿 패턴을 마스킹한 제한된 진단 요약만 반환한다.
 */
export function summarizeRequestBody(
  rawUrl: string,
  rawHeaders: unknown,
  postData: unknown,
  hasPostData: unknown,
): NetworkRequestBodySummary | null {
  const hasStringData = typeof postData === "string" && postData.length > 0;
  if (!hasStringData && hasPostData !== true) return null;

  const contentType = extractContentType(rawHeaders);
  if (!hasStringData) {
    return { omitted: true, reason: "unavailable", contentType, bytes: 0 };
  }

  const bytes = Buffer.byteLength(postData, "utf8");
  if (isSensitiveNetworkPath(rawUrl)) {
    return { omitted: true, reason: "sensitive_endpoint", contentType, bytes };
  }

  const isJson = contentType !== null && /^application\/(?:[a-z0-9.+-]+\+)?json$/i.test(contentType);
  const isForm = contentType === "application/x-www-form-urlencoded";
  if (!isJson && !isForm) {
    return { omitted: true, reason: "unsupported_content_type", contentType, bytes };
  }

  if (bytes > REQUEST_BODY_MAX_RAW_BYTES) {
    return { omitted: true, reason: "too_large", contentType, bytes };
  }

  let parsed: unknown;
  try {
    if (isJson) {
      parsed = JSON.parse(postData);
    } else {
      const params = new URLSearchParams(postData);
      const record: Record<string, string | string[]> = {};
      for (const [k, v] of params) {
        const existing = record[k];
        if (existing === undefined) record[k] = v;
        else if (Array.isArray(existing)) existing.push(v);
        else record[k] = [existing, v];
      }
      parsed = record;
    }
  } catch {
    return { omitted: true, reason: "unparseable", contentType, bytes };
  }

  const summary = sanitizeDiagnosticValue(parsed, 0, { remaining: REQUEST_BODY_MAX_NODES });
  try {
    const serialized = JSON.stringify(summary);
    if (serialized.length > REQUEST_BODY_MAX_SUMMARY_CHARS) {
      return { omitted: true, reason: "summary_too_large", contentType, bytes };
    }
  } catch {
    return { omitted: true, reason: "unparseable", contentType, bytes };
  }

  return { omitted: false, contentType, bytes, summary };
}

function redactResponseJson(value: unknown, state: { changed: boolean }, depth = 0): unknown {
  if (depth > 16) return value;
  if (typeof value === "string") {
    const redacted = redactInlineSecrets(value);
    if (redacted.changed) state.changed = true;
    return redacted.text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactResponseJson(item, state, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        state.changed = true;
        out[key] = "[redacted]";
      } else {
        out[key] = redactResponseJson(entryVal, state, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * 응답 본문에서 JSON 민감 키와 인라인 시크릿(Bearer/Basic/JWT/알려진 키 접두사)을 마스킹한다.
 * 마스킹 대상이 없으면 원본 문자열을 그대로 돌려주어 기존 응답 계약을 유지한다.
 */
export function sanitizeResponseBody(
  mimeType: string | null,
  body: string,
  base64: boolean,
): { readonly body: string; readonly base64: boolean; readonly redacted: boolean } {
  if (base64 || !body) return { body, base64, redacted: false };
  const trimmed = body.trimStart();
  const maybeJson = (mimeType !== null && /json/i.test(mimeType)) || trimmed.startsWith("{") || trimmed.startsWith("[");
  if (maybeJson) {
    try {
      const parsed = JSON.parse(body);
      const state = { changed: false };
      const sanitized = redactResponseJson(parsed, state);
      if (!state.changed) return { body, base64, redacted: false };
      return { body: JSON.stringify(sanitized), base64, redacted: true };
    } catch {
      // JSON 파싱 실패 시 인라인 시크릿 정제로 폴백한다.
    }
  }
  const inline = redactInlineSecrets(body);
  return { body: inline.text, base64, redacted: inline.changed };
}
