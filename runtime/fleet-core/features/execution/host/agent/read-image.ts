import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import type { RuntimeReadImage } from "@fleet-console/agent-runtime/canonical";
import { DESKTOP_RECORD_MAX_BYTES } from "@fleet-console/protocol/desktop";
import { NOFOLLOW_FLAG } from "@fleet-console/infra";
import { sniffLaunchAttachmentImage } from "./launch-attachments.js";

const MAX_BYTES = DESKTOP_RECORD_MAX_BYTES;
export type ReadImage = { id: string; recording?: true; bytes: Buffer; mime: NonNullable<ReturnType<typeof sniffLaunchAttachmentImage>>["mime"] };

/** Use only the runtime's completed read, never a path supplied by a display client or tool text. */
async function readLocal(file: string, roots: readonly string[]): Promise<Buffer | null> {
  if (!path.isAbsolute(file) || file.split(path.sep).includes("..")) return null;
  for (const root of roots) {
    const relative = path.relative(root, file);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    const target = path.join(await fs.realpath(root), relative);
    const before = await fs.lstat(target);
    if (!before.isFile() || before.nlink !== 1 || before.size > MAX_BYTES || await fs.realpath(target) !== target) return null;
    const handle = await fs.open(target, constants.O_RDONLY | NOFOLLOW_FLAG | constants.O_NONBLOCK);
    try {
      const valid = async () => {
        const stat = await handle.stat();
        return stat.isFile() && stat.nlink === 1 && stat.ino === before.ino && stat.dev === before.dev
          && stat.size === before.size && stat.ctimeMs === before.ctimeMs && await fs.realpath(target) === target;
      };
      if (!await valid()) return null;
      const bytes = Buffer.alloc(before.size);
      if ((await handle.read(bytes)).bytesRead !== bytes.length || !await valid()) return null;
      return bytes;
    } finally { await handle.close(); }
  }
  return null;
}

export async function captureReadImage(source: RuntimeReadImage, roots: readonly string[]): Promise<ReadImage | null> {
  try {
    const bytes = "path" in source ? await readLocal(source.path, roots)
      : source.base64.length <= 4 * Math.ceil(MAX_BYTES / 3) ? Buffer.from(source.base64, "base64") : null;
    if (!bytes || bytes.length > MAX_BYTES) return null;
    return capturedMedia(bytes);
  } catch { return null; } // A missing preview must never interrupt a turn.
}

export function capturedMedia(bytes: Buffer): ReadImage | null {
  const image = sniffLaunchAttachmentImage(bytes);
  if (!image || bytes.length > MAX_BYTES) return null;
  const recording = image.mime === "image/webp" && bytes.toString("latin1", 12, 16) === "VP8X" && (bytes[20]! & 2) !== 0;
  return { id: randomUUID(), bytes, mime: image.mime, ...(recording ? { recording: true } : {}) };
}
