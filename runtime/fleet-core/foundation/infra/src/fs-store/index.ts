// fs-store 공개 배럴 — durable-I/O primitive

export type {
  AtomicWriteOptions,
  CreateDurableJsonStoreDeps,
  DirectoryLockDeps,
  DurableJsonStore,
  Sensitivity,
} from "./types.js";

export { createDurableJsonStore } from "./json-store.js";
export { withDirectoryLock } from "./directory-lock.js";
export {
  NOFOLLOW_FLAG,
  safeLstat,
  ensureSafeDirectory,
} from "./secure-fs.js";
// [MEDIUM #8] atomic-write.js에서 직접 export — json-store.js 통과 re-export 제거
export { writeAtomicSync } from "./atomic-write.js";
