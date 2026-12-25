/**
 * WKURLSchemeHandler request-body compatibility for `fleet-desktop://app`.
 *
 * WebKit's `WKURLSchemeHandler` delivers empty `HTTPBody` for `Blob`, `File`, `FormData`, and
 * `ReadableStream` bodies, while `ArrayBuffer` and `string` bodies arrive whole. This helper
 * serializes those bodies into an `ArrayBuffer` (preserving or populating `Content-Type`,
 * including `multipart/form-data; boundary=...` for `FormData`) before `fetch` sends them to
 * the app origin, while keeping string/ArrayBuffer/body-less requests synchronous.
 */

const APP_ORIGIN = "fleet-desktop://app";

/**
 * Returns true only inside macOS WKWebView (where `core/webhost/macos.rs` registers
 * `window.webkit.messageHandlers.fleetDesktop` and `theme-boot.js` marks
 * `document.documentElement.dataset.fleetWebview = "webkit"`). Returns false in Windows
 * WebView2 (Chromium) and standard browsers so WebKit-only workarounds stay inactive there.
 */
export function isWkWebView(
  targetWindow: Window | undefined = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!targetWindow) return false;
  if (targetWindow.document?.documentElement?.dataset?.fleetWebview === "webkit") {
    return true;
  }
  const wk = (targetWindow as unknown as {
    readonly webkit?: { readonly messageHandlers?: Record<string, unknown> };
  }).webkit;
  return typeof wk?.messageHandlers?.fleetDesktop === "object" && wk.messageHandlers.fleetDesktop !== null;
}

export function isAppOriginRequest(
  input: RequestInfo | URL,
  baseHref: string | undefined = typeof location !== "undefined" ? location.href : undefined,
): boolean {
  let rawUrl: string;
  if (typeof input === "string") {
    rawUrl = input;
  } else if (input instanceof URL) {
    rawUrl = input.href;
  } else if (typeof Request !== "undefined" && input instanceof Request) {
    rawUrl = input.url;
  } else {
    return false;
  }
  try {
    const resolved = baseHref ? new URL(rawUrl, baseHref) : new URL(rawUrl);
    return resolved.origin === APP_ORIGIN || `${resolved.protocol}//${resolved.host}` === APP_ORIGIN;
  } catch {
    return false;
  }
}

function viewToExactArrayBuffer(view: ArrayBufferView): ArrayBuffer {
  const copy = new ArrayBuffer(view.byteLength);
  new Uint8Array(copy).set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy;
}

export function needsAsyncAppBodyNormalization(body: BodyInit | null | undefined): boolean {
  if (body == null || typeof body === "string" || body instanceof ArrayBuffer) return false;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  if (typeof FormData !== "undefined" && body instanceof FormData) return true;
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return true;
  return false;
}

/**
 * Synchronous fast-path normalization for `ArrayBufferView` and `URLSearchParams`.
 * Returns the body unchanged if it is null/undefined/string/ArrayBuffer or requires async reading.
 */
export function normalizeSyncAppBody(
  body: BodyInit | null | undefined,
  headers: Headers,
): BodyInit | null | undefined {
  if (body == null || typeof body === "string" || body instanceof ArrayBuffer) return body;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    }
    return body.toString();
  }
  if (ArrayBuffer.isView(body)) {
    return viewToExactArrayBuffer(body);
  }
  return body;
}

function escapeMultipartQuoted(value: string): string {
  return value.replace(/\r/gu, "%0D").replace(/\n/gu, "%0A").replace(/"/gu, "%22");
}

async function encodeFormDataFallback(form: FormData): Promise<{ readonly contentType: string; readonly buffer: ArrayBuffer }> {
  const boundary = `----FleetFormBoundary${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const [name, value] of form.entries()) {
    const safeName = escapeMultipartQuoted(name);
    if (typeof value === "string") {
      chunks.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"\r\n\r\n${value}\r\n`));
    } else {
      const filename = typeof (value as File).name === "string" ? (value as File).name : "blob";
      const safeFile = escapeMultipartQuoted(filename);
      const mime = value.type || "application/octet-stream";
      chunks.push(
        encoder.encode(
          `--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"; filename="${safeFile}"\r\nContent-Type: ${mime}\r\n\r\n`,
        ),
      );
      chunks.push(new Uint8Array(await value.arrayBuffer()));
      chunks.push(encoder.encode("\r\n"));
    }
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { contentType: `multipart/form-data; boundary=${boundary}`, buffer: out.buffer };
}

function setFormDataContentType(headers: Headers, contentType: string): void {
  const existing = headers.get("content-type");
  if (!existing || /^multipart\/form-data\s*$/iu.test(existing)) {
    headers.set("content-type", contentType);
  }
}

/**
 * Async normalization for `Blob` (including `File`), `FormData`, and `ReadableStream`.
 * Populates `Content-Type` on `headers` when absent (or boundary-less `multipart/form-data`)
 * and returns an `ArrayBuffer` that `WKURLSchemeHandler` receives intact.
 */
export async function normalizeAsyncAppBody(
  body: BodyInit,
  headers: Headers,
): Promise<ArrayBuffer> {
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    if (!headers.has("content-type") && body.type) {
      headers.set("content-type", body.type);
    }
    return body.arrayBuffer();
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const serialized = new Response(body);
    const contentType = serialized.headers.get("content-type");
    if (contentType && /^multipart\/form-data;\s*boundary=/iu.test(contentType)) {
      setFormDataContentType(headers, contentType);
      return serialized.arrayBuffer();
    }
    const fallback = await encodeFormDataFallback(body);
    setFormDataContentType(headers, fallback.contentType);
    return fallback.buffer;
  }
  // ReadableStream or other BodyInit fallback.
  return new Response(body).arrayBuffer();
}

function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

function buildRequestInitFromRequest(
  request: Request,
  init: RequestInit | undefined,
  headers: Headers,
  body: BodyInit | null | undefined,
  signal: AbortSignal | null | undefined,
): RequestInit {
  return {
    method: init?.method ?? request.method,
    headers,
    ...(body !== undefined ? { body } : {}),
    credentials: init?.credentials ?? request.credentials,
    cache: init?.cache ?? request.cache,
    redirect: init?.redirect ?? request.redirect,
    referrer: init?.referrer ?? request.referrer,
    referrerPolicy: init?.referrerPolicy ?? request.referrerPolicy,
    mode: init?.mode ?? request.mode,
    ...(signal ? { signal } : {}),
  };
}

export function createAppOriginFetch(
  baseFetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
  getBaseHref: () => string | undefined = () => (typeof location !== "undefined" ? location.href : undefined),
): typeof globalThis.fetch {
  return function appOriginFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (!isAppOriginRequest(input, getBaseHref())) {
      return baseFetch(input, init);
    }

    const isReq = typeof Request !== "undefined" && input instanceof Request;
    const signal = init?.signal ?? (isReq ? input.signal : undefined);

    // Handle `fetch(new Request(...))` when no explicit `init.body` overrides the request body.
    if (isReq && init?.body === undefined) {
      const method = (init?.method ?? input.method).toUpperCase();
      if (method === "GET" || method === "HEAD" || input.body === null) {
        return baseFetch(input, init);
      }
      if (signal?.aborted) {
        return Promise.reject(abortReasonOf(signal));
      }
      const headers = new Headers(input.headers);
      if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      }
      return input.clone().arrayBuffer().then((buffer) => {
        if (signal?.aborted) {
          throw abortReasonOf(signal);
        }
        return baseFetch(input.url, buildRequestInitFromRequest(input, init, headers, buffer, signal));
      });
    }

    const body = init?.body;
    if (body == null || typeof body === "string" || body instanceof ArrayBuffer) {
      return baseFetch(input, init);
    }

    const headers = isReq ? new Headers(input.headers) : new Headers();
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }

    if (!needsAsyncAppBodyNormalization(body)) {
      const normalized = normalizeSyncAppBody(body, headers);
      if (isReq) {
        return baseFetch(input.url, buildRequestInitFromRequest(input, init, headers, normalized, signal));
      }
      return baseFetch(input, { ...init, headers, body: normalized });
    }

    if (signal?.aborted) {
      return Promise.reject(abortReasonOf(signal));
    }

    return normalizeAsyncAppBody(body, headers).then((buffer) => {
      if (signal?.aborted) {
        throw abortReasonOf(signal);
      }
      if (isReq) {
        return baseFetch(input.url, buildRequestInitFromRequest(input, init, headers, buffer, signal));
      }
      return baseFetch(input, { ...init, headers, body: buffer });
    });
  };
}

let fetchPatched = false;

/**
 * Wraps `window.fetch` once on `fleet-desktop:` WKWebView documents so any direct same-origin
 * upload converts `Blob`/`FormData`/`ReadableStream`/`Request` bodies to `ArrayBuffer`.
 * Delegates to the `window.fetch` already wrapped by `shim/entry.ts` (keeping streaming SSE intact)
 * and stays inactive on Windows WebView2, where native `Blob`/`FormData` arrive whole.
 */
export function installAppOriginFetch(): void {
  if (fetchPatched || typeof window === "undefined" || typeof window.fetch !== "function") return;
  if (window.location?.protocol !== "fleet-desktop:") return;
  if (!isWkWebView(window)) return;
  fetchPatched = true;
  const original = window.fetch.bind(window);
  window.fetch = createAppOriginFetch(original);
}
