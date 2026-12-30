import { REMOTE_FILE_CHOOSER_MAX_FILE_BYTES, type FleetChromeCommand, type FleetChromeResult } from "@fleet-console/protocol/desktop";
import { createUploadStaging } from "../upload-staging.js";

type Step = { name: string; input: Record<string, unknown> };
type Run = (command: FleetChromeCommand) => Promise<FleetChromeResult>;

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

const isUpload = ({ name, input }: Step) => name === "act" && input.action === "upload";

/**
 * Upload files for one Console's Chrome commands. Chrome opens paths on this computer, so a Console on another system
 * may only name files it offers, and those are fetched into a private folder first.
 */
export function createChromeUploads(options: { readonly allowPaths: boolean }) {
  const staging = createUploadStaging();
  const held = new Map<string, { readonly owner: string; readonly tabs: Set<string> }>();
  let disposed = false;

  function drop(matches: (entry: { readonly owner: string; readonly tabs: Set<string> }) => boolean): void {
    for (const [stagingId, entry] of held) {
      if (!matches(entry)) continue;
      held.delete(stagingId);
      staging.remove(stagingId);
    }
  }

  async function run(
    { uploads = [], ...command }: FleetChromeCommand,
    { fetchFile, isCurrent, next }: {
      readonly fetchFile: (id: string, limit: number) => Promise<Buffer>;
      readonly isCurrent: () => boolean;
      readonly next: Run;
    },
  ): Promise<FleetChromeResult> {
    if (command.action === "cleanup") drop(({ owner }) => owner === command.owner);
    const batch = command.action === "browser_batch";
    const steps = batch && Array.isArray(command.input.actions)
      ? command.input.actions as Step[] : [{ name: command.action, input: command.input }];
    const ids = new Set(uploads.map(({ id }) => id));
    const paths = steps.filter(isUpload).flatMap(({ input }) => Array.isArray(input.files) ? input.files : []);
    if (!options.allowPaths && !paths.every((file) => ids.has(file as string))) return { error: "browser_upload_path_denied" };
    if (uploads.length === 0) {
      const result = await next(command);
      closeTabs(batch, steps, result);
      return result;
    }

    // The batch may select another tab later, so an upload that names no tab is resolved first.
    let selected: unknown;
    if (steps.some((step) => isUpload(step) && step.input.tabId === undefined)) {
      const context = await next({ ...command, action: "tabs_context", input: {} }).catch(() => null);
      selected = record(context?.value)?.currentTabId;
    }
    let staged: { readonly stagingId: string; readonly paths: string[] };
    try {
      staged = await staging.stage(uploads.length, (async function* () {
        for (const { id, name } of uploads) yield { name, data: await fetchFile(id, REMOTE_FILE_CHOOSER_MAX_FILE_BYTES) };
      })());
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return { error: message.startsWith("stage_") ? message : "browser_file_stage_failed" };
    }
    // The turn can end while its files are arriving. It must not act on the page after that.
    if (!isCurrent()) {
      staging.remove(staged.stagingId);
      return { error: "chrome_control_released" };
    }
    const local = new Map(uploads.map(({ id }, index) => [id, staged.paths[index]!]));
    const placed = steps.map((step) => isUpload(step)
      ? { ...step, input: { ...step.input, files: (step.input.files as string[]).map((file) => local.get(file) ?? file) } } : step);
    const input = batch ? { ...command.input, actions: placed } : placed[0]!.input;
    let result: FleetChromeResult;
    try { result = await next({ ...command, input }); } catch (error) { staging.remove(staged.stagingId); throw error; }

    const tabs = uploadedTabs(batch, steps, result, typeof selected === "string" ? selected : undefined);
    if (tabs === null || disposed) staging.remove(staged.stagingId);
    else held.set(staged.stagingId, { owner: command.owner, tabs });
    closeTabs(batch, steps, result);
    return result;
  }

  /** The tabs now holding the files, or null when no upload succeeded. Files in an unknown tab stay until the TTL. */
  function uploadedTabs(batch: boolean, steps: readonly Step[], result: FleetChromeResult, current: string | undefined): Set<string> | null {
    const tabs = new Set<string>();
    let uploaded = false;
    for (const [index, value] of succeeded(batch, result)) {
      const step = steps[index];
      if (!step) continue;
      const named = step.input.tabId ?? record(value)?.tabId;
      if (typeof named === "string") current = named;
      if (!isUpload(step)) continue;
      uploaded = true;
      if (current !== undefined) tabs.add(current);
    }
    return uploaded ? tabs : null;
  }

  function closeTabs(batch: boolean, steps: readonly Step[], result: FleetChromeResult): void {
    if (held.size === 0) return;
    for (const [index, value] of succeeded(batch, result)) {
      const closed = record(value)?.tabId;
      if (steps[index]?.name !== "tabs_close" || typeof closed !== "string") continue;
      drop(({ tabs }) => tabs.delete(closed) && tabs.size === 0);
    }
  }

  function succeeded(batch: boolean, result: FleetChromeResult): [number, unknown][] {
    if (result.error) return [];
    if (!batch) return [[0, result.value]];
    const results = record(result.value)?.results;
    return (Array.isArray(results) ? results as { index: number; value?: unknown; error?: string }[] : [])
      .filter(({ error }) => !error).map(({ index, value }) => [index, value]);
  }

  return {
    run,
    dispose(): void { disposed = true; held.clear(); staging.clear(); },
  };
}
