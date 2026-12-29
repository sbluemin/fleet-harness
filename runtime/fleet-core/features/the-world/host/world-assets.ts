import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { consoleReleaseAssetUrl } from "@fleet-console/protocol/release";
import {
  isWorldAssetFileName,
  parseWorldAssetList,
  worldAssetFileName,
  type WorldAssetList,
  type WorldAssetsFailure,
  type WorldAssetsStatus,
} from "@fleet-console/protocol/features/the-world/shared/world-assets";
import { fetchReleaseAsset, ReleaseRequestError, type ConsoleReleaseFetch } from "@fleet-console/updates";

/**
 * 월드 파일 보관소 — `<consoleDataDir>/the-world/assets/`.
 *
 * - `files/<sha256>.<확장자>`는 다 받아 내용을 확인한 파일, `downloading/`은 받다 만 파일, `list.json`은 마지막으로 다 받은 목록이다.
 * - 무엇이 필요한지는 화면이 보낸 목록이 정한다. 데스크톱 앱과 브라우저의 버전이 달라도 저마다 자기 파일을 읽는다.
 * - 주소는 언제나 이 저장소의 월드 릴리스이고, 목록의 sha256과 다른 내용은 버린다.
 */

const PARALLEL_DOWNLOADS = 8;
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 800;
/** 이 시간 동안 한 바이트도 오지 않으면 끊긴 것으로 본다. */
const IDLE_TIMEOUT_MS = 20_000;

interface NeededFile {
  readonly name: string;
  readonly size: number;
  readonly hash: string;
  readonly release: string;
}

interface DownloadJob {
  readonly key: string;
  readonly totalBytes: number;
  /** 파일마다 지금까지 디스크에 있는 바이트. */
  readonly received: Map<string, number>;
  readonly abort: AbortController;
}

export interface WorldAssetStoreOptions {
  readonly consoleDataDir: string;
  readonly fetch?: ConsoleReleaseFetch;
}

class AssetError extends Error {
  constructor(readonly failure: WorldAssetsFailure, options?: ErrorOptions) {
    super(`world_assets_${failure}`, options);
  }
}

function neededFiles(list: WorldAssetList): NeededFile[] {
  const byName = new Map<string, NeededFile>();
  for (const [file, { hash, size, release }] of Object.entries(list.files)) {
    const name = worldAssetFileName(file, hash);
    byName.set(name, { name, hash, size, release: release! });
  }
  return [...byName.values()];
}

export function createWorldAssetStore(options: WorldAssetStoreOptions) {
  const worldDir = path.join(options.consoleDataDir, CONSOLE_DATA_DIRECTORIES.theWorld);
  const root = path.join(worldDir, "assets");
  const filesDir = path.join(root, "files");
  const downloadingDir = path.join(root, "downloading");
  const listFile = path.join(root, "list.json");
  const fetchImpl: ConsoleReleaseFetch = options.fetch
    ?? ((url, init) => fetch(url, { ...init, headers: { accept: "application/octet-stream", ...init.headers } }));

  /** 이 콘솔이 켜진 뒤 화면들이 쓴 목록. 열려 있는 다른 버전의 화면이 읽을 파일은 지우지 않는다. */
  const inUse = new Map<string, WorldAssetList>();
  let job: DownloadJob | null = null;
  let failure: { readonly key: string; readonly error: WorldAssetsFailure } | null = null;

  const sizeOf = (file: string): number | null => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isFile() ? stat.size : null;
  };
  const has = (file: Pick<NeededFile, "name" | "size">): boolean => sizeOf(path.join(filesDir, file.name)) === file.size;

  function prepareDirectories(): void {
    for (const dir of [worldDir, root, filesDir, downloadingDir]) {
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (!stat) fs.mkdirSync(dir, { mode: 0o700 });
      // 링크를 따라가면 보관소 밖의 파일을 쓰거나 지울 수 있다.
      else if (!stat.isDirectory()) throw new AssetError("storage");
    }
  }

  function readSavedList(): WorldAssetList | null {
    try {
      return parseWorldAssetList(JSON.parse(fs.readFileSync(listFile, "utf8")), { released: true });
    } catch {
      return null;
    }
  }

  /** 다 받은 목록을 적고, 어느 화면도 쓰지 않는 파일을 지운다. */
  function settle(list: WorldAssetList): void {
    prepareDirectories();
    const text = `${JSON.stringify(list, null, 2)}\n`;
    let saved: string | null = null;
    try { saved = fs.readFileSync(listFile, "utf8"); } catch { /* 처음 받았다. */ }
    if (saved !== text) {
      const temporary = `${listFile}.tmp`;
      fs.writeFileSync(temporary, text, { mode: 0o600 });
      fs.renameSync(temporary, listFile);
    }
    const keep = new Set([...inUse.values()].flatMap((used) => neededFiles(used).map(({ name }) => name)));
    for (const dir of [filesDir, downloadingDir]) {
      for (const name of fs.readdirSync(dir)) {
        if (!keep.has(name) && isWorldAssetFileName(name)) fs.rmSync(path.join(dir, name), { force: true });
      }
    }
  }

  async function downloadOnce(file: NeededFile, current: DownloadJob): Promise<void> {
    const partial = path.join(downloadingDir, file.name);
    let from = sizeOf(partial) ?? 0;
    if (from > file.size) from = 0;
    if (from < file.size) {
      const idle = new AbortController();
      const signal = AbortSignal.any([current.abort.signal, idle.signal]);
      let timer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
      try {
        const response = await fetchReleaseAsset(
          consoleReleaseAssetUrl(file.release, file.name), fetchImpl, signal, from > 0 ? { range: `bytes=${from}-` } : undefined,
        );
        if (response.status !== 206) from = 0;
        const handle = await fs.promises.open(partial, from > 0 ? "a" : "w", 0o600).catch((cause: unknown) => { throw new AssetError("storage", { cause }); });
        try {
          current.received.set(file.name, from);
          for await (const chunk of response.body ?? []) {
            clearTimeout(timer);
            timer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
            from += chunk.byteLength;
            if (from > file.size) throw new AssetError("release");
            await handle.writeFile(chunk).catch((cause: unknown) => { throw new AssetError("storage", { cause }); });
            current.received.set(file.name, from);
          }
        } finally {
          await handle.close();
        }
      } finally {
        clearTimeout(timer);
      }
      if (from < file.size) throw new AssetError("offline");
    }
    const digest = createHash("sha256").update(await fs.promises.readFile(partial)).digest("hex");
    if (digest !== file.hash) {
      await fs.promises.rm(partial, { force: true });
      current.received.set(file.name, 0);
      throw new AssetError("release");
    }
    await fs.promises.rename(partial, path.join(filesDir, file.name));
    current.received.set(file.name, file.size);
  }

  async function download(file: NeededFile, current: DownloadJob): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await downloadOnce(file, current);
        return;
      } catch (error) {
        const failed = error instanceof AssetError ? error
          : new AssetError(error instanceof ReleaseRequestError && error.status === 404 ? "release"
            : (error as NodeJS.ErrnoException).syscall && (error as NodeJS.ErrnoException).path ? "storage" : "offline", { cause: error });
        if (current.abort.signal.aborted || failed.failure === "storage" || attempt === ATTEMPTS) throw failed;
        await new Promise((resolve) => { setTimeout(resolve, RETRY_DELAY_MS * attempt); });
      }
    }
  }

  function start(key: string, list: WorldAssetList, missing: readonly NeededFile[]): void {
    failure = null;
    prepareDirectories();
    const current: DownloadJob = {
      key,
      totalBytes: missing.reduce((sum, { size }) => sum + size, 0),
      received: new Map(missing.map(({ name, size }) => [name, Math.min(size, sizeOf(path.join(downloadingDir, name)) ?? 0)])),
      abort: new AbortController(),
    };
    job = current;
    const queue = [...missing];
    const worker = async (): Promise<void> => {
      for (let file = queue.shift(); file && !current.abort.signal.aborted; file = queue.shift()) await download(file, current);
    };
    void Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker)).then(
      () => { if (!current.abort.signal.aborted) settle(list); },
    ).catch((error: unknown) => {
      current.abort.abort();
      const reason = error instanceof AssetError ? error.failure : "storage";
      failure = { key, error: reason };
      console.warn(`[the-world] world_assets_${reason}`);
    }).finally(() => { if (job === current) job = null; });
  }

  function failedStatus(list: WorldAssetList, error: WorldAssetsFailure): WorldAssetsStatus {
    const saved = readSavedList();
    // 한 번이라도 다 받은 적이 있어야 월드가 온전히 선다. 처음 받다 만 파일로는 들어가지 않는다.
    if (!saved) return { state: "failed", error };
    const substitutes: Record<string, string> = {};
    let usable = false;
    for (const [file, { hash, size }] of Object.entries(list.files)) {
      if (has({ name: worldAssetFileName(file, hash), size })) { usable = true; continue; }
      const old = saved.files[file];
      if (!old) continue;
      const name = worldAssetFileName(file, old.hash);
      if (has({ name, size: old.size })) { substitutes[file] = name; usable = true; }
    }
    if (!usable) return { state: "failed", error };
    // 이 화면은 닫힐 때까지 옛 파일을 읽는다. 다른 화면이 새 파일을 다 받아도 지우지 않는다.
    inUse.set("substitutes", saved);
    return { state: "stale", error, substitutes };
  }

  return {
    /** 목록의 파일이 다 있으면 `ready`. 없으면 받기를 시작하고, `retry`가 아니면 앞서 실패한 까닭을 그대로 돌려준다. */
    ensure(list: WorldAssetList, retry: boolean): WorldAssetsStatus {
      const key = createHash("sha256").update(JSON.stringify(list)).digest("hex");
      inUse.set(key, list);
      if (job && job.key !== key) return { state: "downloading", doneBytes: 0, totalBytes: 0 };
      if (job) {
        return { state: "downloading", doneBytes: [...job.received.values()].reduce((sum, bytes) => sum + bytes, 0), totalBytes: job.totalBytes };
      }
      const missing = neededFiles(list).filter((file) => !has(file));
      try {
        if (missing.length === 0) {
          settle(list);
          failure = null;
          return { state: "ready" };
        }
        if (failure?.key === key && !retry) return failedStatus(list, failure.error);
        start(key, list, missing);
      } catch {
        // 파일이 다 있으면 목록을 적거나 옛 파일을 지우지 못해도 월드는 열린다.
        return missing.length === 0 ? { state: "ready" } : failedStatus(list, "storage");
      }
      return { state: "downloading", doneBytes: 0, totalBytes: missing.reduce((sum, { size }) => sum + size, 0) };
    },
    async open(name: string): Promise<{ readonly handle: fs.promises.FileHandle; readonly size: number } | null> {
      if (!isWorldAssetFileName(name)) return null;
      try {
        const handle = await fs.promises.open(path.join(filesDir, name), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        const stat = await handle.stat();
        if (stat.isFile()) return { handle, size: stat.size };
        await handle.close();
      } catch { /* 아직 받지 않았다. */ }
      return null;
    },
    dispose(): void {
      job?.abort.abort();
    },
  };
}
