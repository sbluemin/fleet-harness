import {
  FLEET_CHROME_LIMIT, isDesktopRecordCommand, type FleetChromeCommand, type FleetChromeResult,
} from "@fleet-console/protocol/desktop";
import { createRecorder } from "../recorder.js";
import type { FleetChromeHost } from "./host.js";

// One codec per manager stream. A replacement connection cannot stop or
// retrieve its predecessor's recordings, even on the same Chrome profile.
export function createChromeRecorder(host: FleetChromeHost) {
  const recorder = createRecorder({ splitOnResize: true });
  const renders = new Map<string, () => Promise<void>>();

  // Older extensions may interpret unknown actions as requests to take control.
  function supports(minPatch: number) {
    const [major = 0, minor = 0, patch = 0] = (host.status().version ?? "").split(".").map(Number);
    return major > 0 || minor > 1 || (minor === 1 && patch >= minPatch);
  }

  async function run(request: FleetChromeCommand): Promise<FleetChromeResult> {
    const { command, tabId } = request.input;
    if (!isDesktopRecordCommand(command)) return { error: "record_arguments_invalid" };
    const crop = command.action === "start" ? command.region : undefined;
    const region = crop && [crop.x, crop.y, crop.width, crop.height];
    const renderId = command.action === "start" && request.input.render === true ? command.id : undefined;
    let controlId: string | undefined;
    let cleanup: Promise<void> | undefined;
    const finish = async () => {
      if (!renderId || !renders.has(renderId)) return;
      // The extension also expires the render if the connection disappears.
      cleanup ??= (async () => {
        try {
          if (supports(11)) await host.run({ ...request, action: "record_end", input: { renderId } });
        } catch { /* The profile disconnected. */ }
        finally { renders.delete(renderId); }
      })();
      await cleanup;
    };
    const capture = async () => {
      if (!supports(renderId ? 11 : 10)) throw new Error("record_update_chrome_extension");
      if (renderId) renders.set(renderId, finish);
      const result = await host.run({ ...request, action: "record_frame", input: { tabId, controlId, region, renderId } });
      if (result.error === "response_too_large") throw new Error("record_too_large");
      if (result.error && !["chrome_tab_outside_group", "record_chrome_access_lost", "tab_required", "tab_closed", "tab_not_found"].includes(result.error)) {
        throw new Error("record_capture_failed");
      }
      const frame = result.value as { data?: unknown; controlId?: unknown } | undefined;
      if (result.error || typeof frame?.data !== "string" || typeof frame.controlId !== "string"
        || (controlId && frame.controlId !== controlId)) throw new Error("record_chrome_access_lost");
      controlId = frame.controlId;
      return Buffer.from(frame.data, "base64");
    };
    try {
      // Chrome crops in viewport CSS coordinates before transfer to Desktop.
      const value = await recorder.run(command.action === "start" ? { action: "start", id: command.id } : command, capture, finish);
      // Leave room for the relay envelope. An oversized POST would reset all participants.
      if (value.status === "stopped") {
        const clips = [...(value.previousSegments ?? []), value];
        let remaining = FLEET_CHROME_LIMIT - 16384;
        for (const [index, clip] of clips.entries()) {
          remaining -= clip.webpBase64.length;
          if (remaining >= 0) continue;
          const last = clips[index - 1];
          if (!last) return { error: "record_too_large" };
          return { value: { ...last, previousSegments: clips.slice(0, index - 1), truncated: true } };
        }
      }
      return { value };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "record_capture_failed" };
    } finally {
      // The recorder also invokes finish on automatic stop, failure and disposal.
      if (command.action !== "start") await renders.get(command.id)?.();
    }
  }

  return { run, dispose: recorder.dispose };
}
