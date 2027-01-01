import {
  FLEET_CHROME_LIMIT, isDesktopRecordCommand, type FleetChromeCommand, type FleetChromeResult,
} from "@fleet-console/protocol/desktop";
import { createRecorder } from "../recorder.js";
import type { FleetChromeHost } from "./host.js";

type Step = { name: string; input: Record<string, unknown> };
type Batch = {
  results: { index: number; name: string; value?: unknown; error?: string }[];
  completed: number;
  stoppedAt?: number;
  error?: string;
  dialog?: unknown;
};

function joinBatch(first: Batch, reply: FleetChromeResult, next: Step): FleetChromeResult {
  const tail = reply.value as Batch | undefined;
  const offset = first.completed;
  if (reply.error || !tail) {
    const error = reply.error ?? "invalid_batch";
    return { value: { ...first, error, stoppedAt: offset,
      results: [...first.results, { index: offset, name: next.name, error }] } };
  }
  const value = {
    ...tail,
    results: [...first.results, ...tail.results.map(step => ({ ...step, index: offset + step.index }))],
    completed: offset + tail.completed,
    ...(tail.stoppedAt === undefined ? {} : { stoppedAt: offset + tail.stoppedAt }),
  };
  // Two individually valid replies can exceed the relay budget together.
  if (Buffer.byteLength(JSON.stringify(value)) > FLEET_CHROME_LIMIT) return { error: "response_too_large" };
  return { value };
}

function changesTab(step: Step, current?: unknown) {
  return step.name === "tabs_create"
    || (!["preview", "tabs_context", "tabs_close", "compare_tabs"].includes(step.name)
      && typeof step.input.tabId === "string" && step.input.tabId !== current);
}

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

  // A recording follows the selected tab, and even a read of another tab moves
  // the selection. Drain the last authorized frame before forwarding that read.
  async function forward(next: FleetChromeCommand): Promise<FleetChromeResult> {
    let preserved = false;
    let prefix: Batch | undefined;
    const steps = next.action === "browser_batch" && Array.isArray(next.input.actions)
      ? next.input.actions as Step[]
      : [{ name: next.action, input: next.input }];
    const batch = (actions: Step[]) => host.run({ ...next, input: { ...next.input, actions } });
    for (const [id, job] of sessions) {
      const { request } = job;
      if (request.owner !== next.owner) continue;
      if (next.action === "cleanup" || (next.action === "release" && next.participant === request.participant)) {
        await recorder.run({ action: "cancel", id });
        continue;
      }
      if (job.moved || next.participant !== request.participant || next.groupKey !== request.groupKey) continue;
      if (!steps.some(step => changesTab(step))) continue;
      let current = request.input.tabId;
      if (!current) {
        // Older extensions do not return the opaque tab id with a frame.
        const context = await host.run({ ...request, action: "tabs_context", input: {} });
        current = (context.value as { currentTabId?: unknown } | undefined)?.currentTabId;
      }
      if (sessions.get(id) !== job) return { error: "chrome_control_released" };
      const index = steps.findIndex(step => changesTab(step, current));
      if (index < 0) continue;
      // Keep the extension's stop-on-error and dialog handling. Never replay
      // the prefix, including when a release races its last action.
      if (index > 0 && !prefix) {
        const reply = await batch(steps.slice(0, index));
        const value = reply.value as Batch | undefined;
        if (reply.error || !value || value.error || value.dialog || value.stoppedAt !== undefined
          || value.completed !== index || value.results.length !== index) return reply;
        prefix = value;
      }
      const failed = (error: string) => prefix ? joinBatch(prefix, { error }, steps[prefix.completed]!) : { error };
      if (sessions.get(id) !== job) return failed("chrome_control_released");
      try {
        await recorder.finishCapture(id, !!prefix);
        await renders.get(id)?.();
      } catch (error) {
        return failed(error instanceof Error ? error.message : "record_capture_failed");
      }
      if (sessions.get(id) !== job) return failed("chrome_control_released");
      job.moved = true;
      preserved = true;
    }
    const result = prefix
      ? joinBatch(prefix, await batch(steps.slice(prefix.completed)), steps[prefix.completed]!)
      : await host.run(next);
    if (!preserved) return result;
    if (next.action === "browser_batch" && result.value && typeof result.value === "object") {
      const index = prefix?.completed ?? 0;
      const recordingStoppedBefore = { index, name: steps[index]!.name };
      return { ...result, value: { ...result.value, recordingStoppedBefore }, recordingPreserved: true };
    }
    return { ...result, recordingPreserved: true };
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
