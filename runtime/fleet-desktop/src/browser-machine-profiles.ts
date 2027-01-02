import fs from "node:fs";
import path from "node:path";

import { DESKTOP_BROWSER_DEFAULT_PROFILE } from "@fleet-console/protocol/desktop";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";

import { browserJsonHeaders, managedBrowserHeaders, type ManagedBrowserConnection } from "./browser-connection.js";
import { HOME_CONNECTION_KEY } from "./sidecar-supervisor.js";

const MACHINE_KEY = /^(?:ssh|wsl):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u;
const REMOVED_MARKER = /^machine-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.removed$/u;
const REQUEST_TIMEOUT_MS = 5_000;
export const BROWSER_DEFAULT_PROFILE_PATH = "/api/v1/browser/default-profile";

/** The machine a connection belongs to, or null for this computer's own Console. */
function machineOf(connection: Pick<ManagedBrowserConnection, "key">): string | null {
  if (connection.key === HOME_CONNECTION_KEY) return null;
  const id = MACHINE_KEY.exec(connection.key)?.[1];
  if (!id) throw new Error("browser_profile_invalid");
  return id;
}

/** Where a view and its cookies live: a profile's folder, or a partition that only exists in memory. */
export type BrowserPlace = { readonly profile: string } | { readonly memory: string };

/**
 * Which browser storage a Console's requests open. Every Console this Desktop serves shares this computer's: the kept
 * profile `default`, or while this computer keeps nothing, the temporary session its own browser has open. A Console only
 * says "keep" (`default`) or "temporary" (`null`), so none can name a folder. A machine keeps something only while this
 * computer keeps sign-ins and the machine's Core says so too, so a session shown as temporary is never stored.
 *
 * Machines had a profile each before (`machine-<id>`). Nothing opens those folders any more. Removing a machine from the
 * fleet still deletes the one it left.
 */
export function createBrowserMachineProfiles(root: string) {
  /** This computer's setting; null until it was read once. */
  let keeps: boolean | null = null;
  /** The temporary session in use, and whether this computer's own Console is in it yet. */
  let memory: { readonly name: string; home: boolean } | null = null;
  /** The last partition each Console opened, by machine; null is this computer. Every tab of a partition stays in the session its first tab got. */
  const opened = new Map<string | null, { readonly partition: string; readonly place: BrowserPlace }>();
  const removed = new Set<string>();

  const asked = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (value !== DESKTOP_BROWSER_DEFAULT_PROFILE) throw new Error("browser_profile_invalid");
    return value;
  };
  const machine = (connection: Pick<ManagedBrowserConnection, "key">): string | null => {
    const id = machineOf(connection);
    if (id !== null && removed.has(id)) throw new Error("browser_profile_invalid");
    return id;
  };
  const marker = (id: string): string => path.join(root, `machine-${id}.removed`);

  return {
    keeps: (): boolean | null => keeps,
    follow(value: boolean): void { keeps = value; },
    /** The storage for a view or a cookie import in `partition`. */
    forPartition(connection: Pick<ManagedBrowserConnection, "key">, partition: string, requested: unknown): BrowserPlace {
      const profile = asked(requested);
      const id = machine(connection);
      if (profile !== null && (id === null || keeps)) return settle({ profile });
      // This computer starting another temporary session means a fresh one. Everyone else joins the one that is there.
      if (!memory || (id === null && memory.home && opened.get(null)?.partition !== partition)) memory = { name: id === null ? partition : `${connection.key}/${partition}`, home: false };
      if (id === null) memory.home = true;
      return settle({ memory: memory.name });

      function settle(place: BrowserPlace): BrowserPlace {
        const known = opened.get(id);
        if (known?.partition === partition) return known.place;
        opened.set(id, { partition, place });
        return place;
      }
    },
    /** The profile a history request reads and writes; null means nothing may reach the disk. */
    forHistory(connection: Pick<ManagedBrowserConnection, "key">, requested: unknown): string | null {
      const profile = asked(requested);
      const id = machine(connection);
      if (id === null || profile === null) return profile;
      const known = opened.get(id);
      return known ? "profile" in known.place ? known.place.profile : null : keeps ? profile : null;
    },
    /** The profile a Console may erase. Only this computer's own Console may: the profile is shared, and a machine would sign out everyone. */
    forClear(connection: Pick<ManagedBrowserConnection, "key">, requested: unknown): string {
      const profile = asked(requested);
      if (profile === null) throw new Error("browser_profile_invalid");
      if (machine(connection) !== null) throw new Error("browser_profile_shared");
      return profile;
    },
    /**
     * A machine left the fleet. From here its connection opens nothing, and the marker lets the next launch finish what
     * this run cannot.
     */
    forget(connection: Pick<ManagedBrowserConnection, "key">): { readonly id: string; readonly profile: string } {
      const id = machineOf(connection);
      if (id === null) throw new Error("browser_profile_invalid");
      removed.add(id);
      opened.delete(id);
      const profile = `machine-${id}`;
      if (fs.lstatSync(path.join(root, profile), { throwIfNoEntry: false })) fs.writeFileSync(marker(id), "", { mode: 0o600 });
      return { id, profile };
    },
    /** Deletes the folder a forgotten machine had. */
    async erase(id: string): Promise<void> {
      if (!removed.has(id)) throw new Error("browser_profile_invalid");
      await removeMachineProfile(root, id);
      fs.rmSync(marker(id), { force: true });
    },
    /** At launch, before any machine's session opens: finishes the removals earlier runs marked. Unmarked folders stay. */
    async finishRemovals(registered: ReadonlySet<string>): Promise<void> {
      for (const name of fs.existsSync(root) ? fs.readdirSync(root) : []) {
        const id = REMOVED_MARKER.exec(name)?.[1];
        if (!id) continue;
        if (!registered.has(id)) await removeMachineProfile(root, id);
        fs.rmSync(marker(id), { force: true });
      }
    },
  };
}

/** Removes `machine-<id>` below the profile root and nothing else: a link in its place is left alone, and links inside it are removed, not followed. */
async function removeMachineProfile(root: string, id: string): Promise<void> {
  const directory = path.join(root, `machine-${id}`);
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return;
  if (!MACHINE_KEY.test(`ssh:${id}`) || stat.isSymbolicLink() || !stat.isDirectory()
    || path.dirname(fs.realpathSync(directory)) !== fs.realpathSync(root)) throw new Error("browser_profile_invalid");
  await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

/** Opens a profile's folder only where it really lies below the root. */
export function browserProfileDirectory(root: string, profile: string): string {
  const directory = path.join(root, profile);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (path.dirname(fs.realpathSync(directory)) !== fs.realpathSync(root)) throw new Error("browser_profile_invalid");
  return directory;
}

const BROWSER_PATH = `/api/v1/browser/objectives/${BROWSER_GLOBAL_ID}`;
type ConsoleFetch = (input: string, init?: RequestInit) => Promise<Response>;
interface BrowserStorageState { readonly profile: string | null; readonly defaultProfile: string | null; readonly tabs: number; readonly follows: boolean | null }

async function request(fetch: ConsoleFetch, connection: ManagedBrowserConnection, pathname: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${connection.origin}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...browserJsonHeaders(connection.origin), ...managedBrowserHeaders(connection) },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer: unknown = await response.json();
  if (!response.ok) throw new Error(`browser_storage_${response.status}`);
  return answer;
}

async function readState(fetch: ConsoleFetch, connection: ManagedBrowserConnection): Promise<BrowserStorageState> {
  const value = await request(fetch, connection, `${BROWSER_PATH}/state`) as { profile?: unknown; defaultProfile?: unknown; tabs?: unknown; profileFollowsHome?: unknown } | null;
  if (!value || !Array.isArray(value.tabs)) throw new Error("browser_storage_unreadable");
  const id = (profile: unknown): string | null => typeof profile === "string" ? profile : null;
  return { profile: id(value.profile), defaultProfile: id(value.defaultProfile), tabs: value.tabs.length, follows: typeof value.profileFollowsHome === "boolean" ? value.profileFollowsHome : null };
}

/** Whether this computer's Console starts its browser in the kept profile. */
export async function readKeepsLogins(fetch: ConsoleFetch, home: ManagedBrowserConnection): Promise<boolean> {
  return (await readState(fetch, home)).defaultProfile === DESKTOP_BROWSER_DEFAULT_PROFILE;
}

/**
 * Tells a machine's Core what this computer decided, so its history and labels agree with where Desktop stores things.
 * Open tabs are never closed for it: `whenIdle` covers a tab that opens in between. A Core that does not know it only
 * gets the default, which it takes up when it next starts.
 */
export async function alignMachine(fetch: ConsoleFetch, connection: ManagedBrowserConnection, keeps: boolean): Promise<void> {
  const profile = keeps ? DESKTOP_BROWSER_DEFAULT_PROFILE : null;
  const state = await readState(fetch, connection);
  if (state.defaultProfile !== profile || state.follows === false) await request(fetch, connection, BROWSER_DEFAULT_PROFILE_PATH, { profile, followsHome: true });
  if (state.follows !== null && state.profile !== profile && state.tabs === 0) await request(fetch, connection, `${BROWSER_PATH}/profile`, { profile, whenIdle: true });
}
