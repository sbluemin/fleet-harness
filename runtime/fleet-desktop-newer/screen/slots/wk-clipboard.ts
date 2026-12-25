/**
 * WKWebView clipboard fallback (W11).
 *
 * WebKit rejects `navigator.clipboard.write()` / `writeText()` with `NotAllowedError` whenever
 * the call occurs after an `await` (for example, after composing a postcard PNG in The World
 * Photo Studio or fetching a link/token). When native WebKit clipboard write rejects on
 * `fleet-desktop://app`, fall back to the write-only `shell.clipboardWrite` bridge action.
 */

import type { BridgeClipboardWriteInput } from "../../bridge/shell.js";

type ClipboardWriteFn = (input: BridgeClipboardWriteInput) => Promise<{ readonly ok: boolean }>;

let installed = false;

async function writeViaBridge(
  bridgeWrite: ClipboardWriteFn,
  items: readonly ClipboardItem[],
): Promise<boolean> {
  for (const item of items) {
    if (item.types.includes("image/png")) {
      const blob = await item.getType("image/png");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const res = await bridgeWrite({ pngBytes: bytes });
      return res?.ok === true;
    }
    if (item.types.includes("text/plain")) {
      const blob = await item.getType("text/plain");
      const text = await blob.text();
      const res = await bridgeWrite({ text });
      return res?.ok === true;
    }
  }
  return false;
}

export function installWkClipboardFallback(bridgeWrite: ClipboardWriteFn | undefined): void {
  if (installed || !bridgeWrite || typeof navigator === "undefined" || !navigator.clipboard) return;
  if (typeof window !== "undefined" && window.location?.protocol !== "fleet-desktop:") return;
  installed = true;

  const clipboard = navigator.clipboard;
  const nativeWriteText = typeof clipboard.writeText === "function" ? clipboard.writeText.bind(clipboard) : null;
  const nativeWrite = typeof clipboard.write === "function" ? clipboard.write.bind(clipboard) : null;

  if (nativeWriteText) {
    try {
      Object.defineProperty(clipboard, "writeText", {
        configurable: true,
        writable: true,
        value: async (text: string): Promise<void> => {
          try {
            await nativeWriteText(text);
            return;
          } catch (nativeErr) {
            const res = await bridgeWrite({ text }).catch(() => ({ ok: false }));
            if (res.ok) return;
            throw nativeErr;
          }
        },
      });
    } catch {
      // Ignore if navigator.clipboard property is non-configurable.
    }
  }

  if (nativeWrite) {
    try {
      Object.defineProperty(clipboard, "write", {
        configurable: true,
        writable: true,
        value: async (data: ClipboardItems): Promise<void> => {
          try {
            await nativeWrite(data);
            return;
          } catch (nativeErr) {
            const ok = await writeViaBridge(bridgeWrite, Array.from(data)).catch(() => false);
            if (ok) return;
            throw nativeErr;
          }
        },
      });
    } catch {
      // Ignore if navigator.clipboard property is non-configurable.
    }
  }
}
