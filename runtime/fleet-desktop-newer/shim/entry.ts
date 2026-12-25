/** Injected at document start by core/webhost.rs. Gives the page the same `window.fleetDesktop` the Electron preload does. */
import { createScreenPreloadApi } from "./api.js";

type Handler = { postMessage(message: string): Promise<string> };
const native = (globalThis as unknown as { webkit?: { messageHandlers?: Record<string, Handler> } }).webkit?.messageHandlers?.fleetDesktop;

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

if (native && window === window.top && location.protocol === "fleet-desktop:" && location.pathname !== "/__fleet/blank") {
  let listener: ((event: unknown, envelope: unknown) => void) | null = null;
  Object.defineProperty(window, "__fleetDesktopDeliver", { value: (envelope: unknown) => listener?.(null, decode(envelope)) });
  const api = createScreenPreloadApi({
    sendSync: () => {
      const request = new XMLHttpRequest();
      request.open("GET", "fleet-desktop://app/__fleet/bootstrap", false);
      request.send();
      return JSON.parse(request.responseText) as unknown;
    },
    invoke: async (_channel, action, args) => {
      try {
        return decode(JSON.parse(await native.postMessage(JSON.stringify({ action, args }, encode))));
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
    on: (_channel, next) => { listener = next; },
  });
  Object.defineProperty(window, "fleetDesktop", { value: api, enumerable: true });
}
