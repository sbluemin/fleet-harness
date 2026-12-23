import fs from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";

import { SHARED_FOLDER_LIMITS, type SharedFolderEntry, type SharedFolderKind, type SharedFolderList } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { imageInfo } from "./attachments.js";

/** shared/ 바깥을 가리키는 읽기는 404 로 — 본문에 바깥 경로나 실제 경로를 넣지 않는다. */
export class UnknownSharedFile extends Error {}

const insideShared = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

export const sameSharedFile = (a: fs.BigIntStats, b: fs.BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** shared/ 기준 상대 경로의 어휘 검사 — 비었거나 절대·역참조·역슬래시·제어 문자는 받기 전에 막는다. */
export const isUnsafeSharedPath = (raw: string) => {
  if (!raw || raw.length > 1024 || raw.includes("\\")) return true;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return true;
  if (raw.startsWith("/")) return true;
  return raw.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
};

/** RFC 5987 filename* 값 — 구분자·제어 문자가 없는 basename 이 들어온다. */
export const encodeSharedFilename = (name: string) => encodeURIComponent(name).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** 엄격한 UTF-8 이고 NUL 바이트가 없으면 텍스트다. */
export const isSharedText = (data: Buffer) => {
  if (data.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(data); return true; }
  catch { return false; }
};

/**
 * 읽은 바이트로 다시 판정 — 목록의 kind 를 믿지 않는다. imageInfo 가 잡는 머리만 이미지이고,
 * SVG·HTML 은 텍스트(또는 file)로만 나가 image/svg+xml·text/html 을 절대 내보내지 않는다.
 */
export const kindOfSharedData = (data: Buffer, size: number): SharedFolderKind => {
  if (imageInfo(data)) return "image";
  if (size <= SHARED_FOLDER_LIMITS.textBytes && isSharedText(data)) return "text";
  return "file";
};

/** 목록용 겉핥기 판정 — 1 MiB 이하는 전부, 그 위는 머리(64 KiB)만 읽는다. 실패하면 내려받기 전용으로 둔다. */
const classifySharedEntry = async (file: string, stat: fs.Stats): Promise<SharedFolderKind> => {
  try {
    const stop = stat.size <= SHARED_FOLDER_LIMITS.textBytes ? stat.size : 65536;
    const head = Math.min(stat.size, stop);
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return "file";
      const data = Buffer.alloc(head);
      let offset = 0;
      while (offset < head) {
        const { bytesRead } = await handle.read(data, offset, head - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return kindOfSharedData(data.subarray(0, offset), stat.size);
    } finally { await handle.close(); }
  } catch { return "file"; }
};

/** shared/ 재귀 목록 — lstat 기준이라 링크를 따라가지 않고, 링크·특수 파일은 빼고 일반 파일만 담는다. */
export const listSharedFolder = async (root: string): Promise<SharedFolderList> => {
  const entries: SharedFolderEntry[] = [];
  let truncated = false;
  let stopped = false;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (stopped) return;
    let names: string[];
    try { names = await fs.promises.readdir(dir); }
    catch { return; }
    names.sort();
    for (const name of names) {
      if (stopped) return;
      const file = path.join(dir, name);
      let stat: fs.Stats;
      try { stat = await fs.promises.lstat(file); }
      catch { continue; }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (depth + 1 > SHARED_FOLDER_LIMITS.depth) {
          // 깊이 한도 — 안에 든 것이 있으면 잘라낸 것으로 본다.
          try { if ((await fs.promises.readdir(file)).length > 0) truncated = true; }
          catch { /* 읽을 수 없으면 건너뛴다 */ }
          continue;
        }
        await walk(file, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if (depth + 1 > SHARED_FOLDER_LIMITS.depth) { truncated = true; continue; }
      if (entries.length >= SHARED_FOLDER_LIMITS.entries) { truncated = true; stopped = true; return; }
      entries.push({ path: path.relative(root, file).split(path.sep).join("/"), bytes: stat.size, modifiedAt: Math.floor(stat.mtimeMs), kind: await classifySharedEntry(file, stat) });
    }
  };
  await walk(root, 0);
  entries.sort((a, b) => b.modifiedAt - a.modifiedAt || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { entries, truncated };
};

/** shared/ 안의 한 자리 검사 — 어느 단계의 심볼릭 링크도 따라가지 않고 실경로가 shared/ 안인지 확인한다. */
export const inspectShared = async (root: string, segments: readonly string[]) => {
  try {
    if ((await fs.promises.lstat(root)).isSymbolicLink()) throw new UnknownSharedFile();
    let current = root;
    for (const segment of segments) {
      current = path.join(current, segment);
      if ((await fs.promises.lstat(current)).isSymbolicLink()) throw new UnknownSharedFile();
    }
    if (!insideShared(root, await fs.promises.realpath(current))) throw new UnknownSharedFile();
    const stat = await fs.promises.lstat(current, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw new UnknownSharedFile();
    if (typeof process.getuid === "function" && stat.uid !== BigInt(process.getuid())) throw new UnknownSharedFile();
    return { current, stat };
  } catch (error) {
    if (error instanceof UnknownSharedFile) throw error;
    throw new UnknownSharedFile();
  }
};

/** 텍스트 한도를 넘는 파일은 이만큼의 머리만 읽어 이미지 여부를 가린다 — 나머지는 메모리에 올리지 않고 흘려보낸다. */
export const SHARED_HEAD_BYTES = 64 * 1024;

/**
 * shared/ 파일 하나를 연다 — 확인-열기 사이 바꿔치기를 막으려고 O_NOFOLLOW 로 열고
 * fstat(dev/ino)이 lstat 과 같은지, 머리를 읽은 뒤에도 같은지 확인한다(evidence.ts 의 방식).
 * 텍스트 한도 이하는 통째로(`whole`), 그보다 크면 머리만 읽고 열린 핸들을 돌려준다 — 큰 파일을 버퍼 하나로 잡지 않는다.
 * 돌려받은 쪽이 핸들을 닫는다.
 */
export const openSharedFile = async (root: string, raw: string) => {
  const segments = raw.split("/");
  const before = await inspectShared(root, segments);
  const handle = await fs.promises.open(before.current, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)).catch((error) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP") throw new UnknownSharedFile();
    throw error;
  });
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || !sameSharedFile(before.stat, opened)) throw new UnknownSharedFile();
    const size = Number(opened.size);
    const whole = size <= SHARED_FOLDER_LIMITS.textBytes;
    const head = Buffer.alloc(whole ? size : SHARED_HEAD_BYTES);
    let offset = 0;
    while (offset < head.length) {
      const { bytesRead } = await handle.read(head, offset, head.length - offset, offset);
      if (bytesRead === 0) throw new UnknownSharedFile();
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const named = await inspectShared(root, segments);
    if (!sameSharedFile(opened, after) || !sameSharedFile(after, named.stat)) throw new UnknownSharedFile();
    return { handle, size, head, whole, stat: opened, name: segments[segments.length - 1]! };
  } catch (error) {
    await handle.close();
    throw error;
  }
};
