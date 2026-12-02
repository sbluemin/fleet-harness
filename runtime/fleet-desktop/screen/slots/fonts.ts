import type { BridgeDeviceFont, DesktopBridgeClient } from "../bridge-client.js";
import type { FontSlot } from "./contract.js";
import { createSlotValue } from "./slot-value.js";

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

function probeMonospace(doc: Document, family: string): boolean {
  try {
    const canvas = doc.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    const escaped = family.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
    ctx.font = `16px "${escaped}", sans-serif`;
    const narrow = ctx.measureText(MONO_NARROW).width;
    const wide = ctx.measureText(MONO_WIDE).width;
    return Math.abs(wide - narrow) <= MONO_THRESHOLD_PX;
  } catch {
    return false;
  }
}

/**
 * Document-first device font provider (`lane-design.md` §4.1 decision #2):
 * tries `window.queryLocalFonts()` first, then falls back to `bridge.fonts.listDeviceFonts()`
 * if the custom scheme does not expose the Local Font Access API.
 * Never persists or logs the enumerated font list.
 */
export function createDefaultDeviceFontsProvider(
  bridge: DesktopBridgeClient,
  targetWindow: LocalFontsWindow | undefined = typeof window !== "undefined" ? (window as LocalFontsWindow) : undefined,
): DeviceFontsProvider {
  return {
    async list() {
      if (targetWindow && typeof targetWindow.queryLocalFonts === "function") {
        try {
          const faces = await targetWindow.queryLocalFonts();
          if (faces.length > 0) {
            const seen = new Set<string>();
            const families: string[] = [];
            for (const face of faces) {
              const name = face.family.trim();
              if (!name || name.startsWith(".") || seen.has(name)) continue;
              seen.add(name);
              families.push(name);
            }
            families.sort((a, b) => a.localeCompare(b));
            return families.map((family) => ({
              family,
              monospace: probeMonospace(targetWindow.document, family),
            }));
          }
        } catch {
          // Fall through to bridge fallback or null on denial/unsupported scheme.
        }
      }
      if (bridge.fonts?.listDeviceFonts) {
        try {
          const res = await bridge.fonts.listDeviceFonts();
          return res.fonts;
        } catch {
          return null;
        }
      }
      return null;
    },
  };
}

export interface FontSlotOptions {
  readonly deviceFontsProvider?: DeviceFontsProvider;
}

export function createFontSlot(
  bridge: DesktopBridgeClient,
  options: FontSlotOptions = {},
): { readonly slot: FontSlot; readonly dispose: () => void } {
  const provider = options.deviceFontsProvider ?? createDefaultDeviceFontsProvider(bridge);
  const scale = createSlotValue<number>(bridge.bootstrap.fonts.scale);
  const unsubScale = bridge.on.fontsScaleChanged(({ scale: next }) => scale.set(next));

  const slot: FontSlot = {
    listDeviceFonts() {
      return provider.list();
    },
    bundled: DESKTOP_BUNDLED_FONTS,
    scale,
  };

  return {
    slot,
    dispose() {
      unsubScale();
    },
  };
}
