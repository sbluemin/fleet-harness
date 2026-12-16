import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { CodexAccountView } from "@fleet-console/protocol/features/models/shared/quota";
import type { AuthService, AuthStorageData, AuthStorageEntry } from "../auth/types.js";
import { object } from "../quota/windows.js";

export type AccountProvider = "claude" | "codex";
export interface RuntimeAccount extends CodexAccountView {
  readonly connectionKey: string;
  readonly identity?: string;
  readonly needsLogin?: boolean;
}
export interface RuntimeAccounts {
  readonly revision: number;
  readonly selectedId: string | null;
  readonly rows: readonly RuntimeAccount[];
}

// Keep both historical store keys. They identify the previous format, not a current provider.
const OLD_PRIMARY = "Fleet AI Gateway with Codex";
const STORE = { codex: `${OLD_PRIMARY}:accounts`, claude: "Claude CLI:accounts" };
const EMPTY: RuntimeAccounts = { revision: 0, selectedId: null, rows: [] };
const validId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{12}$/.test(id);
export const accountIdentity = (value: string) => createHash("sha256").update(value.trim().toLowerCase()).digest("hex");

export function accountEmail(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 254) return undefined;
  return /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value) ? value : undefined;
}

export function newRuntimeAccount(primary: boolean): RuntimeAccount {
  const id = randomBytes(6).toString("hex");
  return { id, shortTag: id.slice(0, 6), primary, connectionKey: randomUUID() };
}

// Explicit allow-list: neither migration nor a subsequent selection carries forward token fields.
function entry(accounts: RuntimeAccounts): AuthStorageEntry {
  return { key: "", type: "cli-accounts", version: 2, revision: accounts.revision, selectedId: accounts.selectedId,
    rows: accounts.rows.map(({ id, primary, shortTag, email, identity, connectionKey, needsLogin }) =>
      ({ id, primary, shortTag, email, identity, connectionKey, needsLogin })) };
}

function parse(raw: AuthStorageEntry | undefined): RuntimeAccounts {
  if (!raw) return EMPTY;
  if (raw.type !== "cli-accounts" || raw.version !== 2 || !Array.isArray(raw.rows) || typeof raw.revision !== "number"
    || !Number.isSafeInteger(raw.revision) || raw.revision < 0) throw new Error("account_conflict");
  const seen = new Set<string>();
  const rows = raw.rows.map((value: unknown): RuntimeAccount => {
    const row = object(value);
    if (!row || !validId(row.id) || seen.has(row.id) || typeof row.connectionKey !== "string" || !row.connectionKey
      || (row.identity !== undefined && (typeof row.identity !== "string" || !/^[0-9a-f]{64}$/.test(row.identity)))) throw new Error("account_conflict");
    seen.add(row.id);
    return {
      id: row.id, primary: row.primary === true, connectionKey: row.connectionKey,
      shortTag: typeof row.shortTag === "string" && /^[a-z0-9_-]{1,12}$/i.test(row.shortTag) ? row.shortTag : row.id.slice(0, 6),
      email: accountEmail(row.email), identity: row.identity, needsLogin: row.needsLogin === true,
    };
  });
  const selectedId = validId(raw.selectedId) && seen.has(raw.selectedId) ? raw.selectedId : null;
  return { rows, revision: raw.revision, selectedId };
}

function migrate(doc: AuthStorageData): AuthStorageData | undefined {
  const old = doc[OLD_PRIMARY];
  const accounts = doc[STORE.codex];
  // A rollback can write a v1 primary next to an already converted roster. Never
  // adopt that sign-in or rotate any of the existing Console account handles.
  if (accounts?.type === "cli-accounts") {
    if (!old || (old.type === "cli-migrated" && old.key === "" && Object.keys(old).length === 2)) return;
    return { ...doc, [OLD_PRIMARY]: { key: "", type: "cli-migrated" } };
  }
  if (!accounts && !old) return;
  if (accounts && (accounts.type !== "codex-accounts" || accounts.version !== 1)) throw new Error("account_conflict");
  const rows: RuntimeAccount[] = [];
  const selected = accounts ? accounts.selectedId : "primary";
  let selectedId: string | null = null;
  function add(oldId: string, raw: unknown) {
    const value = object(raw);
    if (!value || typeof value.accountId !== "string" || !value.accountId) return;
    const row = newRuntimeAccount(oldId === "primary");
    if (selected === oldId) selectedId = row.id;
    rows.push({ ...row, needsLogin: true, identity: accountIdentity(value.accountId), email: accountEmail(object(value.display)?.email),
      shortTag: typeof value.shortTag === "string" && /^[a-z0-9_-]{1,12}$/i.test(value.shortTag) ? value.shortTag : row.shortTag });
  }
  add("primary", accounts?.primary ?? old);
  const added = object(accounts?.accounts) ?? {};
  const order: unknown[] = Array.isArray(accounts?.order) ? accounts.order : [];
  for (const id of new Set([...order, ...Object.keys(added)])) {
    if (typeof id === "string" && id !== "primary" && Object.hasOwn(added, id)) add(id, added[id]);
  }
  return { ...doc, ...(old ? { [OLD_PRIMARY]: { key: "", type: "cli-migrated" } } : {}),
    [STORE.codex]: entry({ rows, selectedId, revision: 1 }) };
}

/** One atomic conversion of the previous primary + extra accounts. Never import a personal CLI home. */
export function createRuntimeAccountStore(auth: AuthService) {
  let migration: Promise<boolean> | undefined;
  function ready() {
    migration ??= auth.updateDocument(migrate).catch((error) => { migration = undefined; throw error; });
    return migration;
  }
  // Begin conversion at bootstrap, even if the quota panel is never opened. A locked store retries on access.
  void ready().catch(() => undefined);
  return {
    async list(provider: AccountProvider) {
      await ready();
      return parse(await auth.getEntry(STORE[provider]));
    },
    async save(provider: AccountProvider, snapshot: RuntimeAccounts, rows: readonly RuntimeAccount[], selectedId: string | null) {
      await ready();
      await auth.updateEntry(STORE[provider], (current) => {
        if (parse(current).revision !== snapshot.revision) throw new Error("account_conflict");
        return entry({ revision: snapshot.revision + 1, selectedId, rows });
      });
    },
  };
}
