/** Injected at document start by core/webhost. Gives the page the same `window.fleetDesktop` the Electron preload does. */
import { createScreenPreloadApi } from "./api.js";

type Handler = { postMessage(message: string): Promise<string> };
type WebView2 = { postMessage(message: unknown): void; addEventListener(type: "message", listener: (event: { data: unknown }) => void): void };
type Incoming = {
  readonly deliver?: unknown;
  readonly reply?: number; readonly value?: unknown; readonly error?: string | boolean;
  readonly stream?: number; readonly bytes?: unknown; readonly end?: boolean;
};

/**
 * WebView2 withholds a response until its body has ended, so an event stream answers with `X-Fleet-Stream: <id>` and an empty
 * body and its bytes come as messages. `fetch` gives the page the same streaming `Response` it gets everywhere else.
 */
function restoreEventStreams(cancel: (id: number) => void): (id: number, message: Incoming) => void {
  type Stream = { early: Incoming[]; controller: ReadableStreamDefaultController<Uint8Array> | null };
  const open = new Map<number, Stream>();
  const over = new Set<number>();
  const feed = (id: number, stream: Stream, message: Incoming): void => {
    if (!stream.controller) { stream.early.push(message); return; }
    if (message.bytes !== undefined) { stream.controller.enqueue(decode(message.bytes) as Uint8Array); return; }
    open.delete(id);
    if (message.error) stream.controller.error(new TypeError("network error")); else stream.controller.close();
  };
  const entry = (id: number): Stream => {
    let stream = open.get(id);
    if (!stream) { stream = { early: [], controller: null }; open.set(id, stream); }
    return stream;
  };
  const fetchNative = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetchNative(input, init);
    const id = Number(response.headers.get("X-Fleet-Stream"));
    if (!id) return response;
    const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
    const stream = entry(id);
    const stop = (): void => { open.delete(id); over.add(id); cancel(id); };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream.controller = controller;
        for (const message of stream.early.splice(0)) feed(id, stream, message);
        const abort = (): void => { if (open.has(id)) { stop(); controller.error(signal?.reason ?? new DOMException("The user aborted a request.", "AbortError")); } };
        if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
      },
      cancel: stop,
    });
    const headers = new Headers(response.headers);
    headers.delete("X-Fleet-Stream");
    const restored = new Response(body, { status: response.status, statusText: response.statusText, headers });
    Object.defineProperty(restored, "url", { value: response.url });
    return restored;
  };
  // Bytes already on their way when the page stopped reading are dropped.
  return (id, message) => { if (over.has(id)) { if (message.bytes === undefined) over.delete(id); return; } feed(id, entry(id), message); };
}

/** WebView2 ignores download links to our own scheme without raising any event, so the app fetches those itself. */
function forwardDownloads(send: (url: string, name: string) => void): void {
  const forward = (link: HTMLAnchorElement): boolean => {
    if (!link.hasAttribute("download") || !link.href.startsWith("fleet-desktop://app/")) return false;
    send(link.href, link.download);
    return true;
  };
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[download]") : null;
    if (!event.defaultPrevented && link && forward(link)) event.preventDefault();
  });
  // A link outside the document (`createElement("a")`, then `click()`) never reaches the listener above.
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { if (this.isConnected || !forward(this)) click.call(this); };
}

/** macOS answers each message itself. WebView2 only has one-way messages, so calls carry a number and replies name it. */
function connectNative(deliver: (envelope: unknown) => void): ((call: string) => Promise<unknown>) | null {
  const host = globalThis as unknown as { webkit?: { messageHandlers?: Record<string, Handler> }; chrome?: { webview?: WebView2 } };
  const webkit = host.webkit?.messageHandlers?.fleetDesktop;
  if (webkit) {
    Object.defineProperty(window, "__fleetDesktopDeliver", { value: deliver });
    return async (call) => JSON.parse(await webkit.postMessage(call)) as unknown;
  }
  const webview = host.chrome?.webview;
  if (!webview) return null;
  // wry listens first, and its failure on anything but a string keeps the message from our listener. Tauri then reads the string:
  // it answers what it cannot parse by running a script in the page, but drops a message without its key in silence.
  const post = (body: object): void => webview.postMessage(JSON.stringify({ cmd: "", callback: 0, error: 0, payload: null, __TAURI_INVOKE_KEY__: "", ...body }));
  const streams = restoreEventStreams((id) => post({ cancelStream: id }));
  forwardDownloads((url, name) => post({ download: url, name }));
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let next = 0;
  webview.addEventListener("message", ({ data }) => {
    const message = data as Incoming;
    if (message.deliver !== undefined) return deliver(message.deliver);
    if (message.stream !== undefined) return streams(message.stream, message);
    const call = typeof message.reply === "number" ? waiting.get(message.reply) : undefined;
    if (!call) return;
    waiting.delete(message.reply as number);
    if (message.error !== undefined) call.reject(new Error(String(message.error))); else call.resolve(message.value);
  });
  return (call) => new Promise((resolve, reject) => { next += 1; waiting.set(next, { resolve, reject }); post({ fleet: next, call }); });
}

function encode(_key: string, value: unknown): unknown {
  if (!(value instanceof Uint8Array)) return value;
  let text = "";
  for (let at = 0; at < value.length; at += 0x8000) text += String.fromCharCode(...value.subarray(at, at + 0x8000));
  return { $b64: btoa(text) };
}
function decode(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === "$b64") return Uint8Array.from(atob((value as { $b64: string }).$b64), (char) => char.charCodeAt(0));
  for (const key of keys) (value as Record<string, unknown>)[key] = decode((value as Record<string, unknown>)[key]);
  return value;
}

if (window === window.top && location.protocol === "fleet-desktop:" && location.pathname !== "/__fleet/blank") {
  let listener: ((event: unknown, envelope: unknown) => void) | null = null;
  const call = connectNative((envelope) => listener?.(null, decode(envelope)));
  if (call) {
    const api = createScreenPreloadApi({
      sendSync: () => {
        const request = new XMLHttpRequest();
        request.open("GET", "fleet-desktop://app/__fleet/bootstrap", false);
        request.send();
        return JSON.parse(request.responseText) as unknown;
      },
      invoke: async (_channel, action, args) => {
        try {
          return decode(await call(JSON.stringify({ action, args }, encode)));
        } catch (error) {
          throw error instanceof Error ? error : new Error(String(error));
        }
      },
      on: (_channel, next) => { listener = next; },
    });
    Object.defineProperty(window, "fleetDesktop", { value: api, enumerable: true });
  }
  // Electron shows no context menu of its own; a webview would offer Reload and the like.
  window.addEventListener("contextmenu", (event) => event.preventDefault());
}
