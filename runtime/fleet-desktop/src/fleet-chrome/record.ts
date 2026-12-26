import {
  FLEET_CHROME_LIMIT, isDesktopRecordCommand, type FleetChromeCommand, type FleetChromeResult,
} from "@fleet-console/protocol/desktop";
import { createRecorder } from "../recorder.js";
import type { FleetChromeHost } from "./host.js";

// One codec per manager stream. A replacement connection cannot stop or
// retrieve its predecessor's recordings, even on the same Chrome profile.
export function createChromeRecorder(host: FleetChromeHost) {
  const recorder = createRecorder();

  async function run(request: FleetChromeCommand): Promise<FleetChromeResult> {
    const { command, tabId } = request.input;
    if (!isDesktopRecordCommand(command)) return { error: "record_arguments_invalid" };
    const crop = command.action === "start" ? command.region : undefined;
    const region = crop && [crop.x, crop.y, crop.width, crop.height];
    let controlId: string | undefined;
    const capture = async () => {
      // Unknown actions in older extensions can acquire a different tab.
      const [major = 0, minor = 0, patch = 0] = (host.status().version ?? "").split(".").map(Number);
      if (!(major > 0 || minor > 1 || (minor === 1 && patch >= 10))) throw new Error("record_update_chrome_extension");
      const result = await host.run({ ...request, action: "record_frame", input: { tabId, controlId, region } });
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
      const value = await recorder.run(command.action === "start" ? { action: "start", id: command.id } : command, capture);
      // Leave room for the relay envelope. An oversized POST would reset all participants.
      if (value.status === "stopped" && value.webpBase64.length > FLEET_CHROME_LIMIT - 16384) {
        return { error: "record_too_large" };
      }
      return { value };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "record_capture_failed" };
    }
  }

  return { run, dispose: recorder.dispose };
}
