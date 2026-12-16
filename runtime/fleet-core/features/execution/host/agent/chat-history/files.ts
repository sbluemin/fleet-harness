import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { NOFOLLOW_FLAG } from "@fleet-console/infra";

/** Never create the parent: only the Objective store can create or restore an Objective. */
export async function scopedFile(root: string, file: string): Promise<string> {
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) throw new Error("history_outside_root");
  const canonical = path.join(await fs.realpath(root), relative);
  const dir = path.dirname(canonical);
  if (await fs.realpath(dir) !== dir) throw new Error("history_unsafe_directory");
  return canonical;
}

/** Check the actual descriptor too. A link to an ordinary file isn't a journal. */
async function openFile(file: string, writing: boolean) {
  const before = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (writing && error.code === "ENOENT") return null;
    throw error;
  });
  if (before && (!before.isFile() || before.nlink !== 1)) throw new Error("history_unsafe_file");
  const flags = writing ? constants.O_WRONLY | constants.O_APPEND | (before ? 0 : constants.O_CREAT | constants.O_EXCL) : constants.O_RDONLY;
  const handle = await fs.open(file, flags | NOFOLLOW_FLAG, 0o600);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (before && (stat.ino !== before.ino || stat.dev !== before.dev)) || await fs.realpath(file) !== file) {
      throw new Error("history_unsafe_file");
    }
    return { handle, size: stat.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function appendLine(file: string, line: string): Promise<void> {
  const { handle } = await openFile(file, true);
  try {
    // The leading newline seals off a torn final record left by a killed process.
    await handle.appendFile(`\n${line}\n`);
  } finally {
    await handle.close();
  }
}

/** Bounded snapshot: don't follow a growing file, or parse a partial first line. */
export async function readLines(file: string, maxBytes: number, signal?: AbortSignal) {
  const { handle, size } = await openFile(file, false);
  try {
    const start = Math.max(0, size - maxBytes);
    const bytes = Buffer.allocUnsafe(size - start);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const snapshot = bytes.subarray(0, offset);
    function* lines() {
      let from = 0;
      while (from < snapshot.length) {
        const end = snapshot.indexOf(10, from);
        if ((from || !start) && end !== from) {
          yield { line: snapshot.toString("utf8", from, end < 0 ? undefined : end), position: start + from + 1 };
        }
        from = end < 0 ? snapshot.length : end + 1;
      }
    }
    return { lines: lines(), truncated: start > 0 };
  } finally {
    await handle.close();
  }
}
