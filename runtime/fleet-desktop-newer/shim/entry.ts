/** Injected at document start by core/webhost. Gives the page the same `window.fleetDesktop` the Electron preload does. */
import { createScreenPreloadApi } from "./api.js";

type Handler = { postMessage(message: string): Promise<string> };
type WebView2 = { postMessage(message: unknown): void; addEventListener(type: "message", listener: (event: { data: unknown }) => void): void };
type Incoming = { readonly deliver?: unknown; readonly reply?: number; readonly value?: unknown; readonly error?: string };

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
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let next = 0;
  webview.addEventListener("message", ({ data }) => {
    const message = data as Incoming;
    if (message.deliver !== undefined) return deliver(message.deliver);
    const call = typeof message.reply === "number" ? waiting.get(message.reply) : undefined;
    if (!call) return;
    waiting.delete(message.reply as number);
    if (message.error !== undefined) call.reject(new Error(message.error)); else call.resolve(message.value);
  });
  return (call) => new Promise((resolve, reject) => { next += 1; waiting.set(next, { resolve, reject }); webview.postMessage({ fleet: next, call }); });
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
