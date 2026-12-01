import path from "node:path";

import { createDurableJsonStore } from "@fleet-console/infra";

interface CompactCheckpoint {
  readonly id: string;
  readonly binding: string;
  readonly requestKey: string;
  readonly encryptedContent: string;
  readonly summary: string;
}

interface StoredCheckpoint extends CompactCheckpoint {
  readonly updatedAt: number;
}

interface StoredState {
  readonly version: 2;
  readonly checkpoints: readonly StoredCheckpoint[];
}

export interface ClaudeCodexCompactionStore {
  readRetry(binding: string, requestKey: string): CompactCheckpoint | undefined;
  readCheckpoint(binding: string, id: string): CompactCheckpoint | undefined;
  writeCheckpoint(checkpoint: CompactCheckpoint): boolean;
}

const MAX_CHECKPOINTS = 16;
const RETRY_TTL_MS = 10 * 60_000;
const CHECKPOINT_TTL_MS = 30 * 24 * 60 * 60_000;
const DIGEST = /^[a-f0-9]{64}$/;
const CHECKPOINT_ID = /^[a-f0-9-]{36}$/;

export function createClaudeCodexCompactionStore(options: {
  readonly directory: string;
  readonly now?: () => number;
}): ClaudeCodexCompactionStore {
  const filePath = path.join(options.directory, "claude-codex-compaction.json");
  const now = options.now ?? Date.now;
  const durable = createDurableJsonStore<StoredState>({
    filePath,
    lockDir: `${filePath}.lock`,
    sanitize: sanitizeStoredState,
    sensitivity: "sensitive",
  });
  const read = () => durable.load().checkpoints;
  return {
    readRetry: (binding, requestKey) => read().find((entry) =>
      entry.binding === binding && entry.requestKey === requestKey && now() - entry.updatedAt <= RETRY_TTL_MS),
    readCheckpoint: (binding, id) => read().find((entry) =>
      entry.binding === binding && entry.id === id && now() - entry.updatedAt <= CHECKPOINT_TTL_MS),
    writeCheckpoint: (checkpoint) => {
      const entry = sanitizeCheckpoint({ ...checkpoint, updatedAt: now() });
      if (!entry) return false;
      durable.update((state) => ({ version: 2, checkpoints: [entry, ...state.checkpoints.filter((old) =>
        !(old.binding === entry.binding && old.requestKey === entry.requestKey)
        && entry.updatedAt - old.updatedAt <= CHECKPOINT_TTL_MS)].slice(0, MAX_CHECKPOINTS) }));
      return true;
    },
  };
}

function sanitizeStoredState(value: unknown): StoredState {
  // v1 checkpoints lack a continuation proof; never replay them based on the session alone.
  const checkpoints = isRecord(value) && value.version === 2 && Array.isArray(value.checkpoints)
    ? value.checkpoints.slice(0, MAX_CHECKPOINTS).flatMap((item) => sanitizeCheckpoint(item) ?? [])
    : [];
  return { version: 2, checkpoints };
}

function sanitizeCheckpoint(value: unknown): StoredCheckpoint | undefined {
  if (!isRecord(value)) return undefined;
  const { id, binding, requestKey, encryptedContent, summary, updatedAt } = value;
  if (typeof id !== "string" || !CHECKPOINT_ID.test(id)
    || typeof binding !== "string" || !DIGEST.test(binding)
    || typeof requestKey !== "string" || !DIGEST.test(requestKey)
    || typeof encryptedContent !== "string" || !encryptedContent || encryptedContent.length > 1_000_000
    || typeof summary !== "string" || !summary || summary.length > 512_000
    || typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return undefined;
  return { id, binding, requestKey, encryptedContent, summary, updatedAt };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
