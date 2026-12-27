import {
  FLEET_CHROME_LIMIT, isDesktopRecordCommand, type FleetChromeCommand, type FleetChromeResult,
} from "@fleet-console/protocol/desktop";
import { createRecorder } from "../recorder.js";
import type { FleetChromeHost } from "./host.js";

// One codec per manager stream. A replacement connection cannot stop or
// retrieve its predecessor's recordings, even on the same Chrome profile.
export function createChromeRecorder(host: FleetChromeHost) {
  // Leave room for the relay envelope, metadata and base64 expansion across all segments.
  const sessions = new Map<string, { request: FleetChromeCommand; moved: boolean }>();
  const recorder = createRecorder({
    splitOnResize: true, maxBytes: (FLEET_CHROME_LIMIT - 16384) / 4 * 3,
    onDiscard: (id) => sessions.delete(id),
  });
  const renders = new Map<string, () => Promise<void>>();

  // Older extensions may interpret unknown actions as requests to take control.
  function supports(minPatch: number) {
    const [major = 0, minor = 0, patch = 0] = (host.status().version ?? "").split(".").map(Number);
    return major > 0 || minor > 1 || (minor === 1 && patch >= minPatch);
  }

  // The extension releases the current control lease even for a read of
  // another tab. Drain the last authorized frame before forwarding that read.
  async function forward(next: FleetChromeCommand): Promise<FleetChromeResult> {
    let preserved = false;
    for (const [id, job] of sessions) {
      const { request } = job;
      if (request.owner !== next.owner) continue;
      if (next.action === "cleanup" || (next.action === "release" && next.participant === request.participant)) {
        await recorder.run({ action: "cancel", id });
        continue;
      }
      if (job.moved || next.participant !== request.participant || next.groupKey !== request.groupKey) continue;
      const steps = next.action === "browser_batch" && Array.isArray(next.input.actions)
        ? next.input.actions as { name: string; input: Record<string, unknown> }[]
        : [{ name: next.action, input: next.input }];
      const targets = steps.filter(step => !["preview", "tabs_context", "tabs_close", "compare_tabs"].includes(step.name));
      if (!targets.some(step => step.name === "tabs_create" || typeof step.input.tabId === "string")) continue;
      let current = request.input.tabId;
      if (!current) {
        // Older extensions do not return the opaque tab id with a frame.
        const context = await host.run({ ...request, action: "tabs_context", input: {} });
        current = (context.value as { currentTabId?: unknown } | undefined)?.currentTabId;
      }
      if (!targets.some(step => step.name === "tabs_create" || (step.input.tabId && step.input.tabId !== current))) continue;
      try {
        await recorder.finishCapture(id);
        await renders.get(id)?.();
      } catch (error) {
        return { error: error instanceof Error ? error.message : "record_capture_failed" };
      }
      if (!sessions.has(id)) return { error: "record_cancelled" };
      job.moved = true;
      preserved = true;
    }
    const result = await host.run(next);
    const response = preserved ? { ...result, recordingPreserved: true } : result;
    return response;
  }

  async function run(request: FleetChromeCommand): Promise<FleetChromeResult> {
    if (request.action !== "record") return forward(request);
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
      if (result.error === "record_busy") throw new Error("record_busy");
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
      if (command.action === "start" && !recorder.busyError?.(command.id)) {
        sessions.set(command.id, { request, moved: false });
      }
      const session = sessions.get(command.id);
      // Chrome crops in viewport CSS coordinates before transfer to Desktop.
      const value = await recorder.run(command.action === "start" ? { action: "start", id: command.id } : command, capture, finish);
      return { value: session?.moved && value.status === "stopped" ? { ...value, beforeTabChange: true } : value };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "record_capture_failed" };
    } finally {
      // The recorder also invokes finish on automatic stop, failure and disposal.
      if (command.action !== "start") await renders.get(command.id)?.();
    }
  }

  return { run, dispose: recorder.dispose };
}
