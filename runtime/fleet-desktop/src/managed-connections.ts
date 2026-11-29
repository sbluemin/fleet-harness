import type { ManagedBrowserConnection } from "./browser-connection.js";

/**
 * How long a proved connection outlives lookups that could not judge it (docs/console-lifecycle-contract.md, "Management,
 * operation, and access path"). Three 15-second observations: one slow health answer or one failed `wsl.exe` call does
 * not end the Fleet Browser views and Computer Use helpers working for that Console, and a Console nobody can vouch for
 * any more is not hosted for long on a proof that has gone stale.
 */
export const MANAGED_PROOF_GRACE_MS = 45_000;

/**
 * One Console as one lookup judged it. A Console the lookup saw is not managed by this Desktop any more — stopped,
 * removed, another owner, a listener that refused, a lock written by another instance — has no entry: its hosting ends
 * at once.
 */
export type ManagedLookupEntry =
  | { readonly kind: "proven"; readonly connection: ManagedBrowserConnection }
  /** The lookup could not tell (no answer in time, a read that failed). `token` is the lock token it read, if it read one. */
  | { readonly kind: "unverified"; readonly key: string; readonly token: string | null };

/** One source's answer, or `failed` when it could not look at all: then every connection it answers for is unverified. */
export interface ManagedLookupResult {
  readonly owns: (key: string) => boolean;
  readonly entries: readonly ManagedLookupEntry[] | "failed";
}

export interface ManagedConnectionSettlement {
  /** The one list both the Fleet Browser host and the Computer Use host are synced to. */
  readonly connections: readonly ManagedBrowserConnection[];
  /** Keys held on an earlier proof because this lookup could not judge them. */
  readonly kept: readonly string[];
}

/**
 * Turns lookups into the managed connections this Desktop hosts. A proof replaces what was held; a Console the lookup
 * saw is not managed is dropped; one it could not judge keeps its connection while the last proof is at most `graceMs`
 * old and the lock it read, if any, still carries that connection's token.
 */
export function createManagedConnections(options: { readonly graceMs?: number; readonly now?: () => number } = {}) {
  const graceMs = options.graceMs ?? MANAGED_PROOF_GRACE_MS;
  const now = options.now ?? Date.now;
  let held = new Map<string, { readonly connection: ManagedBrowserConnection; readonly provenAt: number }>();

  return {
    /** Call only with the lookup that is applied, so a late, older lookup never changes what is held. */
    settle(results: readonly ManagedLookupResult[]): ManagedConnectionSettlement {
      const at = now();
      const next = new Map<string, { readonly connection: ManagedBrowserConnection; readonly provenAt: number }>();
      const kept: string[] = [];
      const keep = (key: string, token: string | null): void => {
        const previous = held.get(key);
        if (!previous || next.has(key) || at - previous.provenAt > graceMs) return;
        if (token !== null && token !== previous.connection.token) return;
        next.set(key, previous);
        kept.push(key);
      };
      for (const result of results) {
        if (result.entries === "failed") {
          for (const key of held.keys()) if (result.owns(key)) keep(key, null);
          continue;
        }
        for (const entry of result.entries) {
          if (entry.kind === "proven") {
            if (result.owns(entry.connection.key)) next.set(entry.connection.key, { connection: entry.connection, provenAt: at });
          } else if (result.owns(entry.key)) {
            keep(entry.key, entry.token);
          }
        }
      }
      held = next;
      return { connections: [...next.values()].map(({ connection }) => connection), kept };
    },
  };
}
