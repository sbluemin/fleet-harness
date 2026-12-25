import type { BridgeDeviceFont, DesktopBridgeClient } from "../bridge-client.js";
import { isWkWebView } from "./app-fetch.js";
import type { FontSlot, SlotValue } from "./contract.js";
import { createSlotValue } from "./slot-value.js";

/**
 * Contract §6.5 `fonts.deviceFonts` status:
 * window-level `"granted"` when device font enumeration is available (`window.queryLocalFonts`,
 * native CoreText `shell.listDeviceFonts`, or an injected provider), `"unavailable"` otherwise.
 */
export type DeviceFontsPermissionState = "granted" | "prompt" | "denied" | "unavailable";

/** Font families bundled into the Desktop screen Vite bundle (`screen/main.tsx`). */
export const DESKTOP_BUNDLED_FONTS: readonly string[] = Object.freeze([
  "Manrope Variable",
  "Pretendard Variable",
  "JetBrains Mono Variable",
  "Cascadia Code Variable",
  "Fira Code Variable",
  "Source Code Pro Variable",
  "Nanum Gothic Coding",
]);

export interface DeviceFontsProvider {
  list(): Promise<readonly BridgeDeviceFont[] | null>;
}

interface LocalFontData {
  readonly family: string;
}

type LocalFontsWindow = Window & {
  queryLocalFonts?: () => Promise<readonly LocalFontData[]>;
};

const MONO_NARROW = "iiiiiiiiii";
const MONO_WIDE = "MMMMMMMMMM";
const MONO_THRESHOLD_PX = 0.5;

function probeMonospaceWithContext(ctx: CanvasRenderingContext2D, family: string): boolean {
  try {
    const escaped = family.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
    ctx.font = `16px "${escaped}", sans-serif`;
    const narrow = ctx.measureText(MONO_NARROW).width;
    const wide = ctx.measureText(MONO_WIDE).width;
    return Math.abs(wide - narrow) <= MONO_THRESHOLD_PX;
  } catch {
    return false;
  }
}

function normalizeFamilyList(rawNames: readonly string[], doc: Document | undefined): readonly BridgeDeviceFont[] {
  const seen = new Set<string>();
  const families: string[] = [];
  for (const raw of rawNames) {
    const name = raw.trim();
    if (!name || name.startsWith(".") || seen.has(name)) continue;
    seen.add(name);
    families.push(name);
  }
  families.sort((a, b) => a.localeCompare(b));

  // WKWebView only resolves user-installed fonts on a connected canvas; attach one
  // hidden 1x1 probe canvas for the duration of the scan and remove it immediately.
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let attached = false;
  if (doc) {
    try {
      canvas = doc.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      if (doc.body && isWkWebView(doc.defaultView ?? undefined)) {
        canvas.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;visibility:hidden;pointer-events:none;";
        doc.body.appendChild(canvas);
        attached = true;
      }
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
  }
  try {
    return families.map((family) => ({
      family,
      monospace: ctx ? probeMonospaceWithContext(ctx, family) : false,
    }));
  } finally {
    if (attached && canvas) {
      canvas.remove();
    }
  }
}

function hasNativeDeviceFonts(bridge: DesktopBridgeClient): boolean {
  return (
    (bridge.bootstrap.platform === "darwin" || bridge.bootstrap.platform === "win32") &&
    typeof bridge.shell?.listDeviceFonts === "function"
  );
}

/**
 * Enumerates local fonts via native `shell.listDeviceFonts()` (DirectWrite on Windows WebView2,
 * where custom schemes cannot pre-grant `local-fonts` without user activation; CoreText fallback
 * on macOS WKWebView), or `window.queryLocalFonts()` elsewhere.
 * Never persists or logs the enumerated font list.
 */
export function createDefaultDeviceFontsProvider(
  bridge: DesktopBridgeClient,
  targetWindow: LocalFontsWindow | undefined = typeof window !== "undefined" ? (window as LocalFontsWindow) : undefined,
): DeviceFontsProvider {
  return {
    async list() {
      // On Windows WebView2, `window.queryLocalFonts()` stays in `"prompt"` on custom schemes and
      // rejects without transient user activation; enumerate via DirectWrite (`shell.listDeviceFonts`).
      if (bridge.bootstrap.platform === "win32" && typeof bridge.shell?.listDeviceFonts === "function") {
        try {
          const result = await bridge.shell.listDeviceFonts();
          if (result && Array.isArray(result.families) && result.families.length > 0) {
            return normalizeFamilyList(result.families, targetWindow?.document);
          }
        } catch {
          // Fall through to queryLocalFonts as a last resort.
        }
      }
      if (targetWindow && typeof targetWindow.queryLocalFonts === "function") {
        try {
          const faces = await targetWindow.queryLocalFonts();
          if (faces.length > 0) {
            return normalizeFamilyList(faces.map((f) => f.family), targetWindow.document);
          }
        } catch {
          // Fall through to native provider.
        }
      }
      if (bridge.bootstrap.platform === "darwin" && typeof bridge.shell?.listDeviceFonts === "function") {
        try {
          const result = await bridge.shell.listDeviceFonts();
          if (result && Array.isArray(result.families) && result.families.length > 0) {
            return normalizeFamilyList(result.families, targetWindow?.document);
          }
        } catch {
          // Return null when native enumeration is unavailable or rejected.
        }
      }
      return null;
    },
  };
}

export interface FontSlotOptions {
  readonly deviceFontsProvider?: DeviceFontsProvider;
  readonly targetWindow?: LocalFontsWindow | undefined;
}

export function resolveDesktopDeviceFontsPermission(
  bridge: DesktopBridgeClient,
  options: FontSlotOptions = {},
): DeviceFontsPermissionState {
  if (options.deviceFontsProvider) return "granted";
  const win = options.targetWindow !== undefined
    ? options.targetWindow
    : typeof window !== "undefined" ? (window as LocalFontsWindow) : undefined;
  if (win && typeof win.queryLocalFonts === "function") return "granted";
  if (hasNativeDeviceFonts(bridge)) return "granted";
  return "unavailable";
}

export function createFontSlot(
  bridge: DesktopBridgeClient,
  options: FontSlotOptions = {},
): {
  readonly slot: FontSlot;
  /** The same value as `slot.deviceFonts`. */
  readonly deviceFonts: SlotValue<DeviceFontsPermissionState>;
  readonly dispose: () => void;
} {
  const provider = options.deviceFontsProvider ?? createDefaultDeviceFontsProvider(bridge, options.targetWindow);
  const deviceFonts = createSlotValue<DeviceFontsPermissionState>(
    resolveDesktopDeviceFontsPermission(bridge, options),
  );
  const scale = createSlotValue<number>(bridge.bootstrap.fonts.scale);

  const slot: FontSlot = {
    deviceFonts,
    listDeviceFonts() {
      return provider.list();
    },
    bundled: DESKTOP_BUNDLED_FONTS,
    scale,
  };

  return {
    slot,
    deviceFonts,
    dispose() {},
  };
}
