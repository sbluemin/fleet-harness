/**
 * Minimal sandboxed preload for Fleet Browser web page views (`sandbox: true`, `contextIsolation: true`).
 *
 * Electron overrides `window.prompt` in every renderer world to throw `prompt() is not supported.`.
 * This preload exposes a single temporary synchronous IPC bridge function (`__fleetPromptBridge`)
 * which `Page.addScriptToEvaluateOnNewDocument` binds to `window.prompt` and immediately deletes
 * from `window` before any page script executes. Zero Node or Electron APIs are exposed to the page.
 */
import { contextBridge, ipcRenderer } from "electron";

const PROMPT_CHANNEL = "fleet-browser:prompt";
const PROMPT_BRIDGE_KEY = "__fleetPromptBridge";
const PROMPT_TEXT_MAX = 2_000;

function clampText(value: unknown): string {
  if (value === undefined || value === null) return "";
  const text = String(value);
  return text.length > PROMPT_TEXT_MAX ? text.slice(0, PROMPT_TEXT_MAX) : text;
}

contextBridge.exposeInMainWorld(
  PROMPT_BRIDGE_KEY,
  (message?: unknown, defaultValue?: unknown): string | null => {
    const reply: unknown = ipcRenderer.sendSync(PROMPT_CHANNEL, {
      message: clampText(message),
      defaultPrompt: clampText(defaultValue),
    });
    return typeof reply === "string" ? reply : null;
  },
);
