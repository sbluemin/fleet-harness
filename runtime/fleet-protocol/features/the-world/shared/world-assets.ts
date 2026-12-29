/**
 * 「더 월드」 장면에서만 쓰는 모델과 표면 그림의 목록과 내려받기 계약.
 *
 * 앱에는 목록만 들어가고, 파일은 콘솔이 월드 릴리스(`world-vN`)에서 받아 둔다. 릴리스에는 그때 바뀐 파일만
 * 올라가므로 목록이 파일마다 올라간 릴리스를 적는다. import가 없는 순수 TS라 릴리스 스크립트도 바로 읽는다.
 */

/** `POST`는 목록을 보내 받기를 시작하거나 지켜보고, `GET <경로>/<파일 이름>`은 받아 둔 파일을 읽는다. */
export const THE_WORLD_ASSETS_PATH = "/api/v1/the-world/assets";
/** 월드 릴리스마다 함께 올라가는 전체 목록. */
export const WORLD_ASSET_LIST_NAME = "world-list.json";
export const WORLD_ASSET_LIST_SCHEMA = 1;

const RELEASE_TAG = /^world-v([1-9]\d{0,5})$/;
const FILE_PATH = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.(glb\.gz|glb|webp|jpg)$/;
const FILE_NAME = /^[0-9a-f]{64}\.(glb\.gz|glb|webp|jpg)$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const MAX_FILES = 5_000;
const MAX_FILE_BYTES = 128 * 1024 * 1024;

export interface WorldAssetFile {
  /** 내용의 sha256. */
  readonly hash: string;
  readonly size: number;
  /** 이 파일이 올라간 월드 릴리스. 아직 올리지 않은 개발 빌드에는 없다. */
  readonly release?: string;
}

export interface WorldAssetList {
  readonly schema: typeof WORLD_ASSET_LIST_SCHEMA;
  /** `assets/world/` 아래 경로별 파일. */
  readonly files: Readonly<Record<string, WorldAssetFile>>;
}

export type WorldAssetsFailure =
  /** 인터넷이나 GitHub에 닿지 못했다. */
  | "offline"
  /** 디스크에 쓰지 못했다. */
  | "storage"
  /** 릴리스에 파일이 없거나 내용이 목록과 다르다. */
  | "release";

export type WorldAssetsStatus =
  | { readonly state: "ready" }
  | { readonly state: "downloading"; readonly doneBytes: number; readonly totalBytes: number }
  /** 새 파일을 받지 못했지만 전에 받은 월드가 있다. `substitutes`는 못 받은 경로에 대신 쓸 파일 이름이다. */
  | { readonly state: "stale"; readonly error: WorldAssetsFailure; readonly substitutes: Readonly<Record<string, string>> }
  | { readonly state: "failed"; readonly error: WorldAssetsFailure };

export function worldReleaseNumber(tag: string): number | null {
  const match = RELEASE_TAG.exec(tag);
  return match ? Number(match[1]) : null;
}

/** 릴리스 자산과 받아 둔 파일이 함께 쓰는 이름. 경로가 달라도 내용이 같으면 하나다. */
export function worldAssetFileName(path: string, hash: string): string {
  const extension = FILE_PATH.exec(path)?.[1];
  if (!extension) throw new Error(`Unsupported world asset: ${path}`);
  return `${hash}.${extension}`;
}

export function isWorldAssetPath(path: string): boolean {
  return FILE_PATH.test(path);
}

export function isWorldAssetFileName(name: string): boolean {
  return FILE_NAME.test(name);
}

/** 믿을 수 없는 목록을 검사한다. `released`면 모든 파일에 올라간 릴리스가 있어야 한다. */
export function parseWorldAssetList(value: unknown, options: { readonly released: boolean }): WorldAssetList | null {
  if (!isRecord(value) || value.schema !== WORLD_ASSET_LIST_SCHEMA || !isRecord(value.files)) return null;
  const entries = Object.entries(value.files);
  if (entries.length === 0 || entries.length > MAX_FILES) return null;
  const files: Record<string, WorldAssetFile> = {};
  for (const [path, file] of entries) {
    if (!isWorldAssetPath(path) || !isRecord(file)) return null;
    const { hash, size, release } = file;
    if (typeof hash !== "string" || !SHA256_HEX.test(hash)) return null;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_BYTES) return null;
    if (release === undefined ? options.released : typeof release !== "string" || worldReleaseNumber(release) === null) return null;
    files[path] = { hash, size, ...(typeof release === "string" ? { release } : {}) };
  }
  return { schema: WORLD_ASSET_LIST_SCHEMA, files };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
