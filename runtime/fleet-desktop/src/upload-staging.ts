import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REMOTE_FILE_CHOOSER_MAX_FILE_BYTES, REMOTE_FILE_CHOOSER_MAX_FILES, REMOTE_FILE_CHOOSER_MAX_TOTAL_BYTES } from "@fleet-console/protocol/desktop";

const DEFAULT_STAGING_TTL_MS = 30 * 60_000;

export interface UploadStagingOptions {
  readonly setTimeout?: typeof setTimeout;
  readonly clearTimeout?: typeof clearTimeout;
  readonly stagingTtlMs?: number;
}

function sanitizeUploadFilename(raw: string, index: number, used: Set<string>): string {
  const base = path.basename(raw.replace(/[\\/]/g, "/")).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").trim();
  const clean = !base || base === "." || base === ".." ? `file-${index + 1}` : base.slice(0, 180);
  if (!used.has(clean)) { used.add(clean); return clean; }
  const ext = path.extname(clean);
  const stem = ext ? clean.slice(0, -ext.length) : clean;
  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${stem}-${suffix}${ext}`;
    if (!used.has(candidate)) { used.add(candidate); return candidate; }
  }
}

/**
 * Private temporary copies of files from another machine, for a browser on this one to upload. A page reads a chosen
 * file only when it submits, so a copy stays until its owner removes it or the TTL ends.
 */
export function createUploadStaging(options: UploadStagingOptions = {}) {
  const schedule = options.setTimeout ?? setTimeout;
  const cancel = options.clearTimeout ?? clearTimeout;
  const ttlMs = options.stagingTtlMs ?? DEFAULT_STAGING_TTL_MS;
  const dirs = new Map<string, { readonly dir: string; readonly timer: ReturnType<typeof setTimeout> }>();
  let serial = 0;

  function remove(stagingId: string): void {
    const entry = dirs.get(stagingId);
    if (!entry) return;
    dirs.delete(stagingId);
    cancel(entry.timer);
    try { fs.rmSync(entry.dir, { recursive: true, force: true }); } catch { /* Already gone. */ }
  }

  return {
    async stage(count: number, files: Iterable<{ name: string; data: Buffer }> | AsyncIterable<{ name: string; data: Buffer }>): Promise<{ readonly stagingId: string; readonly paths: string[] }> {
      if (count === 0 || count > REMOTE_FILE_CHOOSER_MAX_FILES) throw new Error("stage_files_invalid");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-remote-upload-"));
      try { fs.chmodSync(dir, 0o700); } catch { /* As far as the platform allows. */ }
      const stagingId = `stage-${++serial}`;
      const timer = schedule(() => remove(stagingId), ttlMs);
      (timer as { unref?: () => void }).unref?.();
      dirs.set(stagingId, { dir, timer });
      const used = new Set<string>();
      const paths: string[] = [];
      let total = 0;
      try {
        for await (const { name, data } of files) {
          if (data.byteLength > REMOTE_FILE_CHOOSER_MAX_FILE_BYTES) throw new Error("stage_file_too_large");
          total += data.byteLength;
          if (total > REMOTE_FILE_CHOOSER_MAX_TOTAL_BYTES) throw new Error("stage_files_too_large");
          // The TTL or a removed machine can end the staging while a file is still arriving.
          if (!dirs.has(stagingId)) throw new Error("stage_cancelled");
          const target = path.join(dir, sanitizeUploadFilename(name, paths.length, used));
          fs.writeFileSync(target, data, { mode: 0o600 });
          paths.push(target);
        }
        if (!dirs.has(stagingId)) throw new Error("stage_cancelled");
        return { stagingId, paths };
      } catch (error) {
        remove(stagingId);
        throw error;
      }
    },
    remove,
    clear(): void { for (const stagingId of [...dirs.keys()]) remove(stagingId); },
  };
}

export type UploadStaging = ReturnType<typeof createUploadStaging>;
