import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createConsoleHealthClient, observeConsoleLockFile, requestConsoleStop, type ConsoleLockFilePayload } from "@fleet-console/lifecycle";
import { DESKTOP_DEVELOPMENT_ENV, DESKTOP_OWNER_ID_ENV, DESKTOP_OWNER_KIND_ENV, DESKTOP_PROTOCOL_VERSION, DESKTOP_PROTOCOL_VERSION_ENV, DESKTOP_RESOURCE_ROOT_ENV, DESKTOP_RESOURCE_ROOT_MARKER, formatDesktopResourceRootMarker, resolveCanonicalStableConsolePaths } from "@fleet-console/protocol/desktop";
import { classifyConsoleManagement, type ConsoleManagedLifecycle, type ConsoleManagedPhase, type ConsoleManagementRelation } from "@fleet-console/protocol/lifecycle/management";

import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";
import { CONSOLE_UPDATE_CAPABILITY } from "@fleet-console/protocol/api/contract";
import { UPDATE_MANAGER_ENV } from "@fleet-console/protocol/features/updates/shared/manager";
import { readManagedContract, type DelegatedUpdate } from "./desktop-update-sync.js";
import type { ManagedBrowserConnection } from "./browser-connection.js";
import type { ManagedLookupEntry } from "./managed-connections.js";
import { isNewerConsoleVersion, verifyDelegatedArtifact } from "./runtime/release-check.js";
import { downloadVerifiedNodeArchive, type NodeRuntimeManifest } from "./runtime/node-bootstrap.js";
import type { WslDistro, WslHost, WslRunResult } from "./wsl-host.js";
import { WSL_NODE_UNTAR_SOURCE } from "./wsl-node-untar.js";

export type MaintenanceKind = "node-only" | "migrate-legacy";
export type WslUpdateIntent = DelegatedUpdate | { kind: MaintenanceKind };
export interface MaintenanceOffer { readonly kind: MaintenanceKind; readonly installed: string; readonly target: string; }
export interface ConsoleRuntimeUpdate {
  readonly node: { readonly installed: string; readonly target: string };
  readonly console: { readonly installed: string; readonly target: string };
}

export interface ConsoleManagedDetail {
  readonly installing?: true;
  readonly failure?: "build-tools" | "download" | "install" | "start" | "other-owner" | "stop";
  readonly unverified?: true;
  readonly takeover?: true;
  readonly maintenance?: MaintenanceOffer;
  readonly updating?: true;
}

/**
 * The WSL Consoles this Desktop manages (docs/console-lifecycle-contract.md, "WSL Consoles").
 *
 * One registered distribution holds one Console, run as that distribution's default Linux user from a runtime this
 * Desktop installed under the user's Fleet directory. Management is proved exactly as for the native Console: the
 * lock's owner record names this Desktop and a token-authenticated health answer comes from the lock's pid. The
 * Console is started detached inside the distribution, so it outlives this process and is found again by that proof;
 * it is stopped only through the stop request. Nothing here signals a Linux process or ends a distribution.
 */
export interface WslConsoleRecord {
  readonly id: string;
  readonly distro: string;
  readonly user: string;
  readonly uid: number;
  readonly home: string;
  readonly arch: "x64" | "arm64";
  /** Cached missing build tools while the managed runtime is not yet installed; omitted once runtime is ready or unknown. */
  readonly missingTools?: readonly string[];
}

/** `unverified`: a start was refused because this look could not tell whether a Console holds the slot; another try may judge it. */
export type WslConsoleFailure = "build-tools" | "download" | "install" | "start" | "other-owner" | "unverified" | "stop";

export interface WslConsoleView {
  readonly key: string;
  readonly distro: string;
  /** Where the Console answers; null while it is not running. */
  readonly origin: string | null;
  readonly version: string | null;
  readonly management: ConsoleManagementRelation;
  readonly lifecycle: ConsoleManagedLifecycle | null;
  /** Active transition phase; stays "restarting" across the full restart span. */
  readonly phase: ConsoleManagedPhase | null;
  /** Epoch ms when the current transition phase began, or null when idle. */
  readonly phaseStartedAt: number | null;
  /** Cached missing build tools while runtime is not yet installed; [] means checked and ready; null means unknown or runtime installed. */
  readonly missingTools: readonly string[] | null;
  readonly identityProven: boolean;
  /** The runtime is being installed before the first start. */
  readonly installing: boolean;
  readonly failure: WslConsoleFailure | null;
  /** A Console started from a terminal holds the slot: the person may hand it to this Desktop. */
  readonly takeover: boolean;
  readonly update: ConsoleRuntimeUpdate | null;
  readonly maintenance?: MaintenanceOffer;
  readonly updating: boolean;
}

/** What one look inside a distribution found, before the person adds it. */
export interface WslInspection {
  readonly distro: string;
  readonly user: string;
  readonly version: 1 | 2 | null;
  readonly runtime: "ready" | "missing";
  readonly runtimeDirectory: string;
  /** Build tools the Console's native module needs and the distribution lacks. Desktop never installs them. */
  readonly missingTools: readonly string[];
  /** A Console already in this user's standard slot, by who manages it. `stale` is a lock an ended Console left. */
  readonly existing: "none" | "stale" | ConsoleManagementRelation;
  /** The user installed `fleet` themselves. It is left alone and never run. */
  readonly ownFleet: boolean;
}

export interface WslConsoleManagerOptions {
  readonly host: WslHost;
  readonly ownerId: string;
  readonly registryFile: string;
  /** Windows-side directory for downloaded, verified archives. */
  readonly cacheDirectory: string;
  /** The user's Fleet directory inside the distribution, relative to their home: `.fleet`, or an isolated one in development. */
  readonly fleetDirectory: string;
  /** Development runs keep their data beside their runtime instead of in the user's standard slot. */
  readonly isolatedData: boolean;
  readonly desktopVersion: string;
  readonly development: boolean;
  readonly packageName: string;
  /** Only WSL previously installed the web package under this managed prefix. */
  readonly previousPackageName?: string;
  readonly nodeManifest: () => NodeRuntimeManifest;
  /** A verified Console package tarball on the Windows side. */
  readonly consoleTarball: () => Promise<string>;
  /** Same release as a fresh install. Resolving metadata downloads no runtime and starts no distribution. */
  readonly consoleTarget?: () => Promise<{ readonly version: string; readonly release?: ConsoleReleaseManifest; readonly tarball: (directory: string) => Promise<string> }>;
  /** Windows checks the staged package metadata (and the delegated manifest digest) before any stop. */
  readonly verifyCandidate?: (file: string, version: string, artifact: DelegatedUpdate["artifact"]) => Promise<void>;
  readonly confirmMaintenance?: (label: string, offer: MaintenanceOffer) => Promise<boolean>;
  /** Whether Node in the distribution also trusts the system's certificate authorities (TLS-inspecting proxies). Decided by the host. */
  readonly systemCa: boolean;
  /** Extra variables for the Console's environment (development isolation only). */
  readonly extraEnvironment?: Readonly<Record<string, string>>;
  readonly log: { info(message: string): void; error(message: string): void };
  readonly onChange?: () => void;
  readonly probeTimeoutMs?: number;
  readonly startTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  /** How long Quit waits for a transition already under way before it looks at the Console as it stands. */
  readonly quitWaitMs?: number;
  /** Delay between `wsl.exe` listing retries during Quit. */
  readonly quitListRetryDelayMs?: number;
}

type ConsoleTarget = Awaited<ReturnType<NonNullable<WslConsoleManagerOptions["consoleTarget"]>>>;
interface InstalledVersions { readonly nodeVersion: string; readonly consoleVersion: string; }
interface Discovery<T> { value?: T; pending?: boolean; retryAt: number; }
interface RuntimeDiscovery {
  readonly lock: ConsoleLockFilePayload;
  readonly installed: Discovery<InstalledVersions>;
  readonly legacy: Discovery<boolean>;
}
const DISCOVERY_RETRY_MS = 5_000;
function sameInstance(a: ConsoleLockFilePayload, b: ConsoleLockFilePayload): boolean {
  return a.pid === b.pid && a.startedAt === b.startedAt && a.token === b.token && a.endpoint === b.endpoint && a.version === b.version;
}
export interface Layout { readonly runtime: string; readonly node: string; readonly pkg: string; readonly cli: string; readonly lock: string; readonly data: string | null; readonly fleet: string; }
export interface Observed {
  readonly management: ConsoleManagementRelation;
  readonly lifecycle: ConsoleManagedLifecycle | null;
  readonly identityProven: boolean;
  readonly origin: string | null;
  readonly version: string | null;
  readonly lock: ConsoleLockFilePayload | null;
  /**
   * This look could not judge the Console: the lock could not be read, the health probe got no answer, or the
   * distribution did not say whether the lock's pid lives. A refused listener or a lock that is gone is a judgment.
   */
  readonly unverified?: true;
}

export const STOPPED: Observed = { management: "this-desktop", lifecycle: "stopped", identityProven: false, origin: null, version: null, lock: null };
export const LINUX_PATH = /^\/[A-Za-z0-9._/-]+$/u;
const BUILD_TOOLS: readonly string[] = ["python3", "make", "g++"];
const INSTALL_TIMEOUT_MS = 15 * 60_000;
const TRANSFER_TIMEOUT_MS = 5 * 60_000;
const QUIT_LIST_ATTEMPTS = 3;
const QUIT_LIST_RETRY_DELAY_MS = 250;
const QUIT_LIST_BUDGET_MS = 10_000;
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const fields = (output: string): Map<string, string> => new Map(output.split(/\r?\n/u).map((line) => /^([a-z0-9_]+)=(.*)$/u.exec(line)).filter((row): row is RegExpExecArray => row !== null).map((row) => [row[1]!, row[2]!.trim()]));

/** What a look at a lock found: `payload.endpoint` is where this Desktop reaches the Console. */
export type ManagedLockLook =
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" }
  | { readonly kind: "refused" }
  | { readonly kind: "owner"; readonly payload: ConsoleLockFilePayload };

/**
 * The lifecycle below is written for a Linux account this Desktop reaches through commands. The protected members are
 * the places where a server reached over SSH differs (`ssh-console-manager.ts`); everything else is one procedure.
 */
export class WslConsoleManager {
  protected records: WslConsoleRecord[] = [];
  protected readonly busy = new Map<string, { readonly phase: ConsoleManagedPhase; readonly startedAt: number }>();
  private targetCache: { until: number; value: Promise<ConsoleTarget>; resolved: ConsoleTarget | null } | null = null;
  private readonly discoveries = new Map<string, RuntimeDiscovery>();
  /** Update failures can remain relevant even while the previous Console is still running. */
  protected readonly runningFailures = new Set<string>();
  protected readonly failures = new Map<string, WslConsoleFailure>();
  protected readonly inspections = new Map<string, WslConsoleRecord>();
  private readonly health = createConsoleHealthClient();
  /** The transition each Console is in, so Quit can wait for it instead of skipping a Console that is busy. */
  protected readonly inFlight = new Map<string, Promise<unknown>>();
  protected quitting = false;
  private watching: ReturnType<typeof setInterval> | null = null;
  private lastSeen = "";
  /** Distributions seen Running in the most recent successful `listDistros()` call; fallback on Quit if listing keeps failing. */
  private lastRunningDistros: ReadonlySet<string> = new Set();

  constructor(protected readonly options: WslConsoleManagerOptions) {
    try {
      const stored = JSON.parse(fs.readFileSync(options.registryFile, "utf8")) as { readonly consoles?: unknown };
      if (Array.isArray(stored.consoles)) this.records = stored.consoles.filter(isRecord);
    } catch { /* No registry yet, or one that cannot be read: nothing is managed until the person adds it again. */ }
  }

  /** Tools the package installation needs in the distribution. */
  protected readonly buildTools: readonly string[] = BUILD_TOOLS;
  /** The path a proved Console is reached by, and the key its managed connection is hosted under. */
  protected readonly accessPath: ManagedBrowserConnection["accessPath"] = "wsl";
  protected connectionKey(id: string): string { return wslConnectionKey(id); }
  /** What a registration reads as while nothing in it can be asked. A stopped distribution runs nothing. */
  protected unasked(): Observed { return STOPPED; }
  /** Variables that name this manager to the Console it starts. */
  protected managerEnvironment(): Record<string, string> { return { [UPDATE_MANAGER_ENV]: "wsl-v1" }; }
  /** Credentials for the version contract of a Console, which an open loopback does not need. */
  protected contractHeaders(_lock: ConsoleLockFilePayload): Record<string, string> { return {}; }
  /** Turns the verified package tarball into the file handed to the distribution. */
  protected async packageArchive(_record: WslConsoleRecord, tarball: string, _directory: string): Promise<string> { return tarball; }
  /** Shell commands that install `archive` under `prefix`, run with `bin` as the Node directory. */
  protected installCommand(record: WslConsoleRecord, input: { readonly archive: string; readonly prefix: string; readonly bin: string; readonly npmrc: string }): string {
    return `env -i ${this.installerEnvironment(record)} PATH="${input.bin}:/usr/local/bin:/usr/bin:/bin" npm_config_userconfig="${input.npmrc}/.no-user-npmrc" npm_config_globalconfig="${input.npmrc}/.no-global-npmrc" npm_config_update_notifier=false npm install --prefix "${input.prefix}" --no-audit --no-fund --loglevel=error "${input.archive}" </dev/null`;
  }
  /** Shell commands that make a copied installation in the current directory fit a replaced Node. */
  protected rebuildCommand(record: WslConsoleRecord, input: { readonly bin: string; readonly npmrc: string }): string {
    return `env -i ${this.installerEnvironment(record)} PATH="${input.bin}:/usr/local/bin:/usr/bin:/bin" npm_config_userconfig="${input.npmrc}/.no-user-npmrc" npm_config_globalconfig="${input.npmrc}/.no-global-npmrc" npm_config_update_notifier=false npm rebuild --no-audit --no-fund --loglevel=error </dev/null`;
  }
  protected async lookAtLock(record: WslConsoleRecord, lockFile: string): Promise<ManagedLockLook> {
    const seen = observeConsoleLockFile(this.options.host.windowsPath(record.distro, lockFile));
    if (seen.kind === "absent" || seen.kind === "unknown") return { kind: seen.kind };
    return seen.kind !== "owner" || seen.untrusted !== null ? { kind: "refused" } : { kind: "owner", payload: seen.instance.payload };
  }

  /** Only registered distributions still present on Windows. Listing never wakes them. */
  async startupTargets(): Promise<readonly { key: string; distro: string }[]> {
    if (!this.records.length) return [];
    const available = new Set((await this.readDistros()).map(entry => entry.name));
    return this.records.filter(record => available.has(record.distro)).map(record => ({ key: record.id, distro: record.distro }));
  }

  /** Distributions as `wsl.exe` lists them, with which ones are already managed. Starts none. Throws when `wsl.exe` could not list them. */
  async distros(): Promise<readonly { readonly name: string; readonly running: boolean; readonly version: 1 | 2 | null; readonly managed: boolean }[]> {
    const listed = await this.readDistros();
    const managed = new Set(this.records.map((record) => record.distro));
    return listed.map((distro) => ({ ...distro, managed: managed.has(distro.name) }));
  }

  /** True only when `wsl.exe --status` definitively reports that WSL 2 cannot be used on this PC. Starts no distro. */
  async wsl2Unavailable(): Promise<boolean> {
    if (!this.options.host.wsl2Unavailable) return false;
    return this.options.host.wsl2Unavailable().catch(() => false);
  }

  /** The origins of managed Consoles that proved themselves just now; the window may be sent to these. */
  async origins(): Promise<readonly string[]> {
    return (await this.list()).filter((view) => view.origin !== null && view.identityProven).map((view) => view.origin!);
  }

  /** Proven running Consoles this Desktop manages. */
  async managedBrowsers(): Promise<readonly ManagedBrowserConnection[]> {
    return (await this.managedBrowserLookup()).flatMap((entry) => entry.kind === "proven" ? [entry.connection] : []);
  }

  /**
   * Each registered Console as one look judges it, for the Fleet Browser and Computer Use hosts (`managed-connections.ts`):
   * `proven` when it is this Desktop's and running, `unverified` when this look could not judge it, and no entry when it
   * was seen stopped, removed, another owner's, or ending. A stopped distribution is not observed: reading its files would
   * start it. Throws when `wsl.exe` could not list distributions, so the caller knows that none of them was judged.
   * Callers refresh the hosts from `onChange` (start, stop, restart, update, takeOver, remove, and watch).
   */
  async managedBrowserLookup(): Promise<readonly ManagedLookupEntry[]> {
    if (this.records.length === 0) return [];
    const listed = await this.readDistros();
    const running = new Set(listed.filter((distro) => distro.running).map((distro) => distro.name));
    const entries: ManagedLookupEntry[] = [];
    for (const record of this.records) {
      const key = this.connectionKey(record.id);
      const seen = running.has(record.distro) ? await this.observe(record).catch(() => unread()) : this.unasked();
      if (seen.management === "this-desktop" && seen.identityProven && seen.lifecycle === "running" && seen.origin && seen.lock) {
        entries.push({ kind: "proven", connection: { key, origin: seen.origin, token: seen.lock.token, ownerId: this.options.ownerId, accessPath: this.accessPath } });
      } else if (seen.unverified && (seen.lock === null || seen.management === "this-desktop")) {
        entries.push({ kind: "unverified", key, token: seen.lock?.token ?? null });
      }
    }
    return entries;
  }

  async list(): Promise<readonly WslConsoleView[]> {
    if (this.records.length === 0) return [];
    const listed = await this.readDistros();
    const running = new Set(listed.filter((distro) => distro.running).map((distro) => distro.name));
    return Promise.all(this.records.map(async (record) => {
      // A stopped distribution runs nothing, and reading its files would start it.
      const seen = running.has(record.distro) ? await this.observe(record).catch(() => unknown()) : this.unasked();
      const activeBusy = this.busy.get(record.id) ?? null;
      const phase = activeBusy?.phase ?? null;
      const phaseStartedAt = activeBusy?.startedAt ?? null;
      if (seen.lifecycle !== "running") this.invalidateVersions(record.id);
      else {
        if (!this.runningFailures.has(record.id)) this.failures.delete(record.id);
        if (seen.management === "this-desktop" && seen.identityProven && record.missingTools !== undefined) {
          this.setMissingTools(record.id, undefined, false);
        }
      }
      const eligible = !phase && !this.quitting && seen.management === "this-desktop" && seen.identityProven && seen.lifecycle === "running";
      // Neither release lookup nor the first installed-version read delays the directory or its periodic observation.
      const discovery = eligible && seen.lock && seen.origin ? this.refreshVersions(record, seen.origin, seen.lock) : null;
      const update = this.cachedUpdate(discovery?.installed.value);
      const maintenance = update ? this.maintenanceOffer(update, discovery?.legacy.value === true) : null;
      const failure = this.failures.get(record.id) ?? null;
      const lifecycle = phase === "stopping" ? "stopping" : phase ? "starting" : failure && seen.lifecycle === "stopped" ? "failed" : seen.lifecycle;
      const currentRecord = this.records.find((entry) => entry.id === record.id) ?? record;
      return {
        key: record.id, distro: record.distro, origin: seen.identityProven ? seen.origin : null, version: seen.version, management: seen.management, lifecycle,
        phase, phaseStartedAt, missingTools: currentRecord.missingTools ?? null,
        identityProven: seen.identityProven, installing: phase === "installing", failure: phase ? null : failure,
        takeover: !phase && seen.management === "cli" && seen.identityProven,
        update, ...(maintenance ? { maintenance } : {}), updating: phase === "updating",
      };
    }));
  }

  /** Looks inside one distribution. This is the person's explicit step, so a stopped distribution starts. */
  async inspect(distro: string): Promise<WslInspection> {
    const listed = (await this.options.host.distros()).find((entry) => entry.name === distro);
    if (!listed) throw new Error("wsl_distro_unknown");
    const result = await this.options.host.sh(distro, null, `
echo user=$(id -un); echo uid=$(id -u); echo home=$HOME; echo machine=$(uname -m)
for tool in ${this.buildTools.join(" ")}; do command -v "$tool" >/dev/null 2>&1 || echo "missing_$(echo "$tool" | tr -c 'a-z0-9\\n' '_')=1"; done
shell=$(getent passwd "$(id -un)" | cut -d: -f7); [ -x "$shell" ] || shell=/bin/sh
own=$(timeout 20 setsid -w "$shell" -lic 'printf "\\n__FLEET_OWN__%s\\n" "$(command -v fleet 2>/dev/null)"' 2>/dev/null </dev/null | sed -n 's/^__FLEET_OWN__//p' | grep '^/' | grep -v '^/mnt/' | tail -1)
[ -n "$own" ] && echo own_fleet=1
echo slots=$(ls -d /tmp/fleet-console-*-stable 2>/dev/null | tr '\\n' ' ')
`, 45_000);
    const read = fields(result.stdout);
    const user = read.get("user") ?? "";
    const uid = Number(read.get("uid"));
    const home = read.get("home") ?? "";
    const arch = read.get("machine") === "x86_64" ? "x64" : read.get("machine") === "aarch64" ? "arm64" : null;
    if (result.code !== 0 || !user || !Number.isSafeInteger(uid) || uid < 0 || !LINUX_PATH.test(home) || arch === null) {
      this.options.log.error(`wsl inspect ${distro} unusable: code=${result.code} user=${user} uid=${read.get("uid")} home=${home} machine=${read.get("machine")} ${result.stderr.slice(-300)}`);
      throw new Error("wsl_distro_unusable");
    }
    const missingTools = this.buildTools.filter((tool) => read.has(`missing_${tool.replace(/[^a-z0-9]/gu, "_")}`));
    const baseRecord: WslConsoleRecord = { id: randomUUID(), distro, user, uid, home, arch };
    const runtime = await this.runtime(baseRecord);
    const runtimeReady = runtime.node && runtime.console;
    // Build tools are only needed to install the Console package; Node-only repair unpacks a prebuilt archive.
    const record: WslConsoleRecord = runtime.console ? baseRecord : { ...baseRecord, missingTools };
    this.inspections.set(distro, record);
    // Consoles already in the standard slots of this distribution, by who manages them.
    const ranked: WslInspection["existing"][] = [];
    for (const slot of (read.get("slots") ?? "").split(" ").filter((entry) => /^\/tmp\/fleet-console-\d+-stable$/u.test(entry))) {
      const seen = await this.observeLock(record, `${slot}/console.lock`).catch(() => unknown());
      ranked.push(seen.management === "unknown" ? "unknown" : seen.lock === null ? "none" : seen.identityProven || seen.lifecycle !== "stopped" ? seen.management : "stale");
    }
    const order: readonly WslInspection["existing"][] = ["other-desktop", "this-desktop", "cli", "unknown", "stale", "none"];
    const existing = order.find((kind) => ranked.includes(kind)) ?? "none";
    return {
      distro, user, version: listed.version, runtime: runtimeReady ? "ready" : "missing",
      runtimeDirectory: this.layout(record).runtime,
      missingTools, existing, ownFleet: read.has("own_fleet"),
    };
  }

  /** Registers a distribution the person just inspected. Registering starts and installs nothing. */
  add(distro: string): WslConsoleRecord {
    const existing = this.records.find((record) => record.distro === distro);
    if (existing) return existing;
    const record = this.inspections.get(distro);
    if (!record) throw new Error("wsl_distro_not_inspected");
    this.records = [...this.records, record];
    this.save();
    return record;
  }

  /** Forgets the registration only. The Console's data, the installed runtime, and the distribution stay. */
  async remove(key: string): Promise<boolean> {
    const view = (await this.list()).find((entry) => entry.key === key);
    // A Console this Desktop still runs would be left without a manager.
    if (this.quitting || !view || this.busy.has(key) || (view.management === "this-desktop" && view.lifecycle !== "stopped" && view.lifecycle !== "failed")) return false;
    this.records = this.records.filter((record) => record.id !== key);
    this.failures.delete(key);
    this.runningFailures.delete(key);
    this.invalidateVersions(key);
    this.save();
    this.options.onChange?.();
    return true;
  }

  /** Explicit user-initiated build-tool re-check. May wake a stopped distribution, on the same basis as `inspect()`. */
  async checkTools(key: string): Promise<readonly string[]> {
    const record = this.record(key);
    if (this.quitting) throw new Error("wsl_console_quitting");
    if (this.busy.has(record.id)) throw new Error("wsl_console_busy");
    const present = await this.runtime(record);
    if (!present.ok) throw new Error("wsl_check_tools_failed");
    if (present.console) {
      this.setMissingTools(record.id, undefined, false);
      if (this.failures.get(record.id) === "build-tools") this.failures.delete(record.id);
      this.options.onChange?.();
      return [];
    }
    this.setMissingTools(record.id, present.missingTools, false);
    if (present.missingTools.length === 0 && this.failures.get(record.id) === "build-tools") {
      this.failures.delete(record.id);
    }
    this.options.onChange?.();
    return present.missingTools;
  }

  async start(key: string): Promise<string> {
    const record = this.record(key);
    return this.exclusive(record, "starting", () => this.startLocked(record));
  }

  protected async startLocked(record: WslConsoleRecord): Promise<string> {
    const before = await this.observe(record);
    if (before.management === "this-desktop" && before.lifecycle === "running" && before.origin) return before.origin;
    // Another owner's Console holds the slot, or this look could not tell whether one does. Either way it is neither
    // stopped nor started beside; only the reason differs, since a look that judged nothing may judge on the next try.
    if (before.lifecycle !== "stopped") throw this.fail(record, before.unverified ? "unverified" : "other-owner");
    const packageName = await this.ensureRuntime(record);
    return this.launch(record, packageName);
  }

  private async launch(record: WslConsoleRecord, packageName = this.options.packageName): Promise<string> {
    if (this.quitting) throw new Error("wsl_console_quitting");
    if (this.busy.get(record.id)?.phase === "installing") this.setPhase(record.id, "starting");
    const launched = await this.options.host.sh(record.distro, record.user, this.launchScript(record, packageName), 60_000);
    if (launched.code !== 0 || !launched.stdout.includes("launched")) { this.options.log.error(`wsl start ${record.distro}: ${launched.stderr.slice(-400)}`); throw this.fail(record, "start"); }
    const deadline = Date.now() + (this.options.startTimeoutMs ?? 60_000);
    while (Date.now() < deadline) {
      const seen = await this.observe(record).catch(() => unknown());
      if (seen.management === "this-desktop" && seen.lifecycle === "running" && seen.origin) return seen.origin;
      if (seen.management === "this-desktop" && seen.lifecycle === "running") throw this.fail(record, "start");
      if (seen.lock !== null && seen.management !== "this-desktop") throw this.fail(record, "other-owner");
      await sleep(300);
    }
    throw this.fail(record, "start");
  }

  async stop(key: string): Promise<void> {
    const record = this.record(key);
    await this.exclusive(record, "stopping", () => this.stopLocked(record));
  }

  protected async stopLocked(record: WslConsoleRecord): Promise<void> {
    const seen = await this.observe(record);
    if (seen.lifecycle === "stopped") return;
    // Only a Console this Desktop manages and has just proved is asked to stop.
    if (seen.management !== "this-desktop" || !seen.identityProven || !seen.lock) throw this.fail(record, "other-owner");
    await this.requestStop(record, seen.lock);
  }

  async restart(key: string): Promise<string> {
    const record = this.record(key);
    return this.exclusive(record, "restarting", async () => {
      await this.stopLocked(record);
      return this.startLocked(record);
    });
  }

  private async target() {
    if (!this.options.consoleTarget) return null;
    if (!this.targetCache || this.targetCache.until <= Date.now()) {
      const value = this.options.consoleTarget();
      const cache = { until: Date.now() + 60 * 60_000, value, resolved: this.targetCache?.resolved ?? null };
      this.targetCache = cache;
      void value.then((resolved) => {
        if (this.targetCache !== cache) return;
        cache.resolved = resolved;
        this.options.onChange?.();
      }, () => { if (this.targetCache === cache) cache.until = Date.now() + 60_000; });
    }
    return this.targetCache.value;
  }

  private invalidateVersions(key: string): void {
    this.discoveries.delete(key);
  }

  /** A user reopened details. The next proven list pass may retry unsuccessful reads now. */
  retryMaintenanceDiscovery(key: string): void {
    const discovery = this.discoveries.get(key);
    if (!discovery) return;
    discovery.installed.retryAt = 0;
    discovery.legacy.retryAt = 0;
  }

  private maintenanceOffer(update: ConsoleRuntimeUpdate, legacy: boolean): MaintenanceOffer | null {
    if (legacy && isNewerConsoleVersion(update.console.target, update.console.installed)) return { kind: "migrate-legacy", ...update.console };
    if (isNewerConsoleVersion(update.node.target, update.node.installed)) return { kind: "node-only", ...update.node };
    return null;
  }

  private refreshVersions(record: WslConsoleRecord, origin: string, lock: ConsoleLockFilePayload): RuntimeDiscovery | null {
    if (!this.options.consoleTarget) return null;
    void this.target().catch(() => undefined);
    const cached = this.discoveries.get(record.id);
    const discovery: RuntimeDiscovery = cached && sameInstance(cached.lock, lock) ? cached
      : { lock, installed: { retryAt: 0 }, legacy: { retryAt: 0 } };
    this.discoveries.set(record.id, discovery);
    const probe = <T>(slot: Discovery<T>, read: () => Promise<T | undefined>) => {
      if (slot.pending || slot.value !== undefined || Date.now() < slot.retryAt) return;
      slot.pending = true;
      void read().catch(() => undefined).then((value) => {
        slot.pending = false;
        // A late response cannot populate a restarted or no-longer-managed instance.
        if (this.discoveries.get(record.id) !== discovery || this.quitting || this.busy.has(record.id)) return;
        if (value === undefined) { slot.retryAt = Date.now() + DISCOVERY_RETRY_MS; return; }
        slot.value = value;
        this.options.onChange?.();
      });
    };
    probe(discovery.installed, async () => {
      const runtime = await this.runtime(record);
      return runtime.ok && runtime.node && runtime.console && runtime.consoleVersion === lock.version
        ? { nodeVersion: runtime.nodeVersion, consoleVersion: runtime.consoleVersion } : undefined;
    });
    probe(discovery.legacy, async () => {
      const info = await readManagedContract(origin, undefined, this.contractHeaders(lock));
      return info.server.version === lock.version ? !info.capabilities.includes(CONSOLE_UPDATE_CAPABILITY) : undefined;
    });
    return discovery;
  }

  private cachedUpdate(installed?: InstalledVersions): ConsoleRuntimeUpdate | null {
    const target = this.targetCache?.resolved;
    if (!target || !installed) return null;
    const node = { installed: installed.nodeVersion, target: this.options.nodeManifest().version };
    const console = { installed: installed.consoleVersion, target: target.version };
    if (!node.installed || !console.installed) return null;
    return isNewerConsoleVersion(node.target, node.installed) || isNewerConsoleVersion(console.target, console.installed) ? { node, console } : null;
  }

  /** A local exception is not a second route to the normal update. All intents share this target's lock. */
  async update(key: string, intent: WslUpdateIntent): Promise<string> {
    const record = this.record(key);
    return this.exclusive(record, "updating", async () => {
      const prove = async () => {
        if (!(await this.readDistros()).some((d) => d.name === record.distro && d.running)) throw this.fail(record, "other-owner");
        const seen = await this.observe(record);
        if (seen.management !== "this-desktop" || !seen.identityProven || seen.lifecycle !== "running" || !seen.lock || !seen.origin) throw this.fail(record, "other-owner");
        if (this.quitting || this.record(key).distro !== record.distro) throw new Error("handoff_aborted");
        return seen.lock;
      };
      const expected = await prove();
      const origin = new URL(expected.endpoint).origin;
      const same = (lock: ConsoleLockFilePayload) => sameInstance(expected, lock) && classifyConsoleManagement(lock.owner, this.options.ownerId) === "this-desktop";
      if (intent.kind === "delegated") {
        if (intent.connection.key !== this.connectionKey(key) || intent.connection.token !== expected.token || intent.connection.ownerId !== this.options.ownerId
          || intent.connection.origin !== origin || intent.fromVersion !== expected.version || !intent.artifact) throw new Error("target_changed");
        await intent.claim();
      }
      const legacy = intent.kind === "migrate-legacy" ? await readManagedContract(origin, undefined, this.contractHeaders(expected)) : null;
      if (legacy && (legacy.capabilities.includes(CONSOLE_UPDATE_CAPABILITY) || legacy.server.version !== expected.version)) throw new Error("target_changed");
      await this.recover(record, { running: true, cleanup: true });
      const initial = await this.runtime(record);
      if (!initial.ok || !initial.console || !initial.node || initial.consoleVersion !== expected.version) throw new Error("target_changed");
      const target = intent.kind === "node-only" ? null : await this.options.consoleTarget?.();
      const update = { node: { installed: initial.nodeVersion, target: this.options.nodeManifest().version },
        console: { installed: initial.consoleVersion, target: target?.version ?? initial.consoleVersion } };
      const changeNode = isNewerConsoleVersion(update.node.target, update.node.installed);
      const changeConsole = intent.kind !== "node-only";
      if (changeConsole ? !target || !isNewerConsoleVersion(target.version, initial.consoleVersion) : !changeNode) throw new Error("target_changed");
      if (intent.kind === "delegated" && intent.targetVersion !== target?.version) throw new Error("target_changed");
      const confirmation = intent.kind === "delegated" ? null : this.maintenanceOffer(update, !!legacy);
      if (intent.kind !== "delegated" && confirmation?.kind !== intent.kind) throw new Error("target_changed");
      await fs.promises.mkdir(this.options.cacheDirectory, { recursive: true });
      const download = await fs.promises.mkdtemp(path.join(this.options.cacheDirectory, "update-"));
      try {
        const { runtime } = this.layout(record);
        const stage = `${runtime}/.runtime-staging-${randomUUID()}`;
        let archive: { readonly path: string; readonly name: string } | null = null;
        let tarball: string | null = null;
        try {
          if (changeNode) {
            const manifest = this.options.nodeManifest();
            const nodeTarget = manifest.targets[`linux-${record.arch}`];
            if (!nodeTarget) throw new Error("wsl_node_target_missing");
            archive = { path: (await downloadVerifiedNodeArchive({ directory: download, manifest, target: nodeTarget })).path, name: nodeTarget.archive };
          }
          if (changeConsole && target) {
            tarball = await target.tarball(download);
            if (!this.options.verifyCandidate) throw new Error("unverified_installation");
            let artifact = intent.kind === "delegated" ? intent.artifact : null;
            if (artifact && initial.packageName === this.options.previousPackageName) {
              if (!target.release || target.release.version !== target.version) throw new Error("target_changed");
              await verifyDelegatedArtifact(target.release, true, artifact);
              artifact = target.release.tarball;
            }
            await this.options.verifyCandidate(tarball, target.version, artifact);
            tarball = await this.packageArchive(record, tarball, download);
          }
        } catch (error) {
          const failure = this.fail(record, "download");
          if (error instanceof Error && ["target_changed", "checksum_mismatch"].includes(error.message)) throw error;
          throw failure;
        }
        if (confirmation && !await this.options.confirmMaintenance?.(record.distro, confirmation)) throw new Error("handoff_aborted");
        if (this.quitting || !same(await prove())) throw new Error("target_changed");
        const nextPackage = changeConsole ? this.options.packageName : initial.packageName;
        const migrating = changeConsole && initial.packageName === this.options.previousPackageName;
        let stopped = false;
        let promoted = false;
        try {
          if (archive) {
            const placed = await this.placeNode(record, archive.path, archive.name, `${stage}/node`);
            if (placed.code !== 0) { this.options.log.error(`wsl update node ${record.distro}: ${placed.stderr.slice(-400)}`); throw this.fail(record, "install"); }
          }
          if (tarball) {
            const handed = await this.options.host.pipe(record.distro, record.user, { file: tarball }, `mkdir -p ${stage} && cat > ${stage}/console.tgz`, TRANSFER_TIMEOUT_MS);
            if (handed.code !== 0) throw this.fail(record, "install");
          }
          if (this.quitting) throw new Error("wsl_console_quitting");
          const script = this.updateScript(record, stage, update, changeNode, changeConsole, nextPackage);
          // A migration can finish npm in a separate tree before requesting permission to stop the old process.
          if (migrating) await this.stageUpdate(record, script);
          // Downloading may have taken minutes: authority is proved again immediately before the stop request.
          if (!(await this.readDistros()).some((d) => d.name === record.distro && d.running)) throw this.fail(record, "other-owner");
          const installedBeforeStop = await this.runtime(record);
          if (!installedBeforeStop.ok || installedBeforeStop.packageName !== initial.packageName || installedBeforeStop.consoleVersion !== initial.consoleVersion || installedBeforeStop.nodeVersion !== initial.nodeVersion
            || !same(await prove())) throw new Error("target_changed");
          if (legacy) {
            const check = await readManagedContract(origin, undefined, this.contractHeaders(expected));
            if (check.server.id !== legacy.server.id || check.server.version !== legacy.server.version || check.capabilities.includes(CONSOLE_UPDATE_CAPABILITY)) throw new Error("target_changed");
          }
          if (intent.kind === "delegated") await intent.permit();
          const held = await this.lookAtLock(record, this.layout(record).lock);
          if (this.quitting || held.kind !== "owner" || !same(held.payload)) throw new Error("target_changed");
          await this.requestStop(record, expected);
          if ((await this.observe(record)).lifecycle !== "stopped") throw this.fail(record, "other-owner");
          await this.recover(record);
          stopped = true;
          if (!migrating) await this.stageUpdate(record, script);
          // A timed-out npm command can keep running in WSL. It only writes staging: promotion is a separate step.
          if (this.quitting) throw new Error("wsl_console_quitting");
          if ((await this.observe(record)).lifecycle !== "stopped" || this.quitting) throw this.fail(record, "other-owner");
          const placed = await this.options.host.sh(record.distro, record.user, this.promoteScript(record, stage, changeNode), 20_000);
          if (placed.code !== 0 || !placed.stdout.includes("installed")) {
            await this.options.host.sh(record.distro, record.user, this.recoveryScript(record, { forceRestore: true }), 20_000).catch(() => undefined);
            throw this.fail(record, "install");
          }
          promoted = true;
          await this.recover(record).catch((error) => { this.failures.delete(record.id); this.options.log.error(`wsl update cleanup ${record.distro}: ${String(error)}`); });
          const nextOrigin = await this.launch(record, nextPackage);
          const next = await prove();
          if (next.version !== update.console.target || next.token === expected.token) throw new Error("version_mismatch");
          if (legacy) {
            const info = await readManagedContract(nextOrigin, undefined, this.contractHeaders(next));
            if (legacy.server.id !== info.server.id || info.server.version !== next.version || !info.capabilities.includes(CONSOLE_UPDATE_CAPABILITY)) throw new Error("result_unconfirmed");
          }
          return nextOrigin;
        } catch (error) {
          if (migrating && stopped && !promoted && !this.quitting && (await this.observe(record)).lifecycle === "stopped") {
            const restored = await this.runtime(record);
            if (restored.ok && restored.packageName === initial.packageName && restored.consoleVersion === initial.consoleVersion) {
              await this.launch(record, restored.packageName);
            }
          }
          if (!this.failures.has(record.id) && !this.quitting) this.failures.set(record.id, "install");
          throw error;
        } finally {
          // Only this transition's staging directory; Console data and the previous runtime are never cleanup targets.
          if (promoted) await this.options.host.sh(record.distro, record.user, `rm -rf "${stage}"`, 20_000).catch(() => undefined);
          else this.options.log.error(`wsl update staging retained for recovery: ${stage}`);
        }
      } finally { await fs.promises.rm(download, { recursive: true, force: true }).catch(() => {}); }
    });
  }

  private async stageUpdate(record: WslConsoleRecord, script: string): Promise<void> {
    const result = await this.options.host.sh(record.distro, record.user, script, INSTALL_TIMEOUT_MS);
    if (result.code !== 0 || !result.stdout.includes("prepared")) {
      this.options.log.error(`wsl update install ${record.distro}: ${result.stderr.slice(-600)}`);
      throw new Error("wsl_console_install");
    }
  }

  private updateScript(record: WslConsoleRecord, stage: string, update: ConsoleRuntimeUpdate, changeNode: boolean, changeConsole: boolean, packageName: string): string {
    const { runtime } = this.layout(record);
    const nodeRoot = changeNode ? `${stage}/node` : `${runtime}/node`;
    const expectedNode = changeNode ? update.node.target : update.node.installed;
    const expectedConsole = changeConsole ? update.console.target : update.console.installed;
    if (![expectedNode, expectedConsole].every((version) => /^\d+\.\d+\.\d+(?:-exp\.\d+)?$/u.test(version))) throw this.fail(record, "install");
    return `
set -eu
stage="${stage}"
runtime="${runtime}"
[ "$("${nodeRoot}/bin/node" -v)" = "v${expectedNode}" ]
mkdir -p "$runtime/.installer/home" "$runtime/.installer/tmp"
${changeConsole ? this.installCommand(record, { archive: "$stage/console.tgz", prefix: "$stage/console", bin: `${nodeRoot}/bin`, npmrc: "$stage" }) : `cp -a "$runtime/console/latest" "$stage/console"
cd "$stage/console"
${this.rebuildCommand(record, { bin: `${nodeRoot}/bin`, npmrc: "$stage" })}`}
"${nodeRoot}/bin/node" -e 'const p=process.argv[1]; if(require(p+"/package.json").version!==process.argv[2])process.exit(1); const r=require("node:module").createRequire(p+"/package.json"); r("ws")' "$stage/console/node_modules/${packageName}" "${expectedConsole}"
[ -f "$stage/console/node_modules/${packageName}/dist/cli.mjs" ]
${this.markerCommands(`$stage/console/node_modules/${packageName}`).join("\n")}
echo prepared
`;
  }

  /** A durable rollback directory also recovers a shell abandoned before its EXIT trap could run. */
  private recoveryScript(record: WslConsoleRecord, options: { readonly forceRestore?: boolean; readonly running?: boolean; readonly cleanup?: boolean } = {}): string {
    const { runtime } = this.layout(record);
    return `
set -eu
runtime="${runtime}"
backup="$runtime/.update-rollback"
if [ -d "$backup" ] && ${options.running ? '[ -f "$backup/committed" ]' : 'true'}; then
  ${options.forceRestore ? 'rm -f "$backup/committed"' : ':'}
  if [ ! -f "$backup/committed" ]; then
    if [ -d "$backup/console" ]; then rm -rf "$runtime/console/latest"; mv "$backup/console" "$runtime/console/latest"; fi
    if [ -d "$backup/node" ]; then rm -rf "$runtime/node"; mv "$backup/node" "$runtime/node"; fi
  fi
  retired="$runtime/.retired-rollback-$$"
  mv "$backup" "$retired"
  rm -rf "$retired" || :
fi
${options.cleanup ? `for staging in "$runtime"/.runtime-staging-* "$runtime"/.update-????????-????-????-????-????????????; do
  [ ! -d "$staging" ] || rm -rf "$staging"
done` : ''}
`;
  }

  private async recover(record: WslConsoleRecord, options: { readonly running?: boolean; readonly cleanup?: boolean } = {}): Promise<void> {
    this.invalidateVersions(record.id);
    const recovered = await this.options.host.sh(record.distro, record.user, this.recoveryScript(record, options), 20_000);
    if (recovered.code !== 0) throw this.fail(record, "install");
  }

  private promoteScript(record: WslConsoleRecord, stage: string, changeNode: boolean): string {
    const { runtime } = this.layout(record);
    return `
set -eu
runtime="${runtime}"
stage="${stage}"
backup="$runtime/.update-rollback"
[ ! -e "$backup" ]
mkdir "$backup"
rollback() {
  rc=$?
  trap - EXIT HUP INT TERM
  if [ ! -f "$backup/committed" ]; then
    if [ -d "$backup/console" ]; then rm -rf "$runtime/console/latest"; mv "$backup/console" "$runtime/console/latest"; fi
    if [ -d "$backup/node" ]; then rm -rf "$runtime/node"; mv "$backup/node" "$runtime/node"; fi
  fi
  exit "$rc"
}
trap rollback EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
${changeNode ? 'mv "$runtime/node" "$backup/node"\nmv "$stage/node" "$runtime/node"' : ''}
mv "$runtime/console/latest" "$backup/console"
mv "$stage/console" "$runtime/console/latest"
: > "$backup/committed"
echo installed
`;
  }

  /**
   * The person hands a Console they started from a terminal to this Desktop: it is asked to stop through its own stop
   * request, and this Desktop starts it again as its manager. Never done unasked, and never to another Desktop's Console.
   */
  async takeOver(key: string): Promise<string> {
    const record = this.record(key);
    return this.exclusive(record, "stopping", async () => {
      const seen = await this.observe(record);
      if (seen.management !== "cli" || !seen.identityProven || !seen.lock) throw this.fail(record, "other-owner");
      await this.requestStop(record, seen.lock);
      this.setPhase(record.id, "starting");
      return this.startLocked(record);
    });
  }

  /**
   * Quit: the Consoles this Desktop manages and that answer as its own are asked to stop. A stopped distribution is not
   * woken: Quit queries `wsl.exe` (retrying briefly on failure) and, if listing still fails, observes only distributions
   * seen running in the most recent successful listing so stopped or never-listed distributions stay untouched. From here
   * on nothing is started, and a transition already under way is waited for, within a bound, so a Console that was just
   * launched is stopped rather than left behind.
   */
  beginQuit(): void {
    this.quitting = true;
    this.unwatch();
    this.discoveries.clear();
  }

  async recoverFromFailedQuit(): Promise<void> {
    // Even a transition skipped by the bounded quit listing must not resume under a new permission.
    await Promise.allSettled(this.inFlight.values());
    this.quitting = false;
  }

  async stopAll(): Promise<void> {
    this.beginQuit();
    if (this.records.length === 0) return;
    const running = (await this.listRunningForQuit()) ?? this.lastRunningDistros;
    await Promise.all(this.records.filter((record) => running.has(record.distro)).map(async (record) => {
      try {
        const work = this.inFlight.get(record.id);
        if (this.busy.get(record.id)?.phase === "updating") await work;
        else await Promise.race([work, sleep(this.options.quitWaitMs ?? 15_000)]);
        const seen = await this.observe(record);
        if (seen.management === "this-desktop" && seen.identityProven && seen.lock) await this.requestStop(record, seen.lock);
      } catch (error) {
        this.options.log.error(`wsl stop on quit ${record.distro}: ${String(error)}`);
      }
    }));
  }

  /** Reads the live distribution list, recording Running names on success. Throws `wsl_list_failed` when `wsl.exe` could not list them. */
  private async readDistros(): Promise<readonly WslDistro[]> {
    // An empty list is an answer; a list wsl.exe could not give is not, and must not read as every distribution stopped.
    const listed = await this.options.host.listDistros();
    if (listed === null) throw new Error("wsl_list_failed");
    this.lastRunningDistros = new Set(listed.filter((distro) => distro.running).map((distro) => distro.name));
    return listed;
  }

  /**
   * Lists running distributions for Quit, retrying briefly on transient `wsl.exe` failures within a bounded budget.
   * Returns `null` when every attempt fails so Quit can fall back to the last known running set.
   */
  private async listRunningForQuit(): Promise<ReadonlySet<string> | null> {
    const started = Date.now();
    const delayMs = Math.max(0, this.options.quitListRetryDelayMs ?? QUIT_LIST_RETRY_DELAY_MS);
    let lastError: unknown = null;
    let attempts = 0;
    for (let attempt = 1; attempt <= QUIT_LIST_ATTEMPTS; attempt++) {
      attempts = attempt;
      try {
        const listed = await this.readDistros();
        return new Set(listed.filter((distro) => distro.running).map((distro) => distro.name));
      } catch (error) {
        lastError = error;
      }
      if (attempt < QUIT_LIST_ATTEMPTS && Date.now() - started + delayMs < QUIT_LIST_BUDGET_MS) {
        if (delayMs > 0) await sleep(delayMs);
      } else {
        break;
      }
    }
    this.options.log.error(
      `wsl stop on quit: wsl_list_failed after ${attempts} attempt(s) (${String(lastError)}); falling back to last known running distributions (${this.lastRunningDistros.size})`,
    );
    return null;
  }

  /**
   * A managed WSL Console has no child handle to tell this Desktop it ended, so its state is read again on an interval
   * and `onChange` fires when it differs. Nothing is read while nothing is registered.
   */
  watch(intervalMs: number): void {
    if (this.watching) return;
    this.watching = setInterval(() => {
      if (this.records.length === 0 || this.busy.size > 0) return;
      void this.list().then((views) => {
        const seen = JSON.stringify(views.map((view) => [view.key, view.lifecycle, view.phase, view.management, view.origin, view.maintenance, view.updating, view.failure, view.missingTools]));
        if (seen !== this.lastSeen) { this.lastSeen = seen; this.options.onChange?.(); }
      }).catch(() => undefined);
    }, intervalMs);
    this.watching.unref?.();
  }

  unwatch(): void {
    if (this.watching) clearInterval(this.watching);
    this.watching = null;
  }

  protected record(key: string): WslConsoleRecord {
    const record = this.records.find((entry) => entry.id === key);
    if (!record) throw new Error("wsl_console_unknown");
    return record;
  }

  protected setPhase(key: string, phase: ConsoleManagedPhase): void {
    const current = this.busy.get(key);
    if (current?.phase === phase) return;
    this.busy.set(key, { phase, startedAt: Date.now() });
    this.options.onChange?.();
  }

  private setMissingTools(key: string, missingTools: readonly string[] | undefined, notify = true): void {
    const idx = this.records.findIndex((entry) => entry.id === key);
    if (idx < 0) return;
    const current = this.records[idx]!;
    const prev = current.missingTools;
    const same = prev === undefined && missingTools === undefined
      ? true
      : prev !== undefined && missingTools !== undefined
        && prev.length === missingTools.length
        && prev.every((tool, i) => tool === missingTools[i]);
    if (same) return;
    const { missingTools: _omitted, ...rest } = current;
    const updated: WslConsoleRecord = missingTools === undefined ? rest : { ...rest, missingTools: [...missingTools] };
    this.records = this.records.map((entry, i) => (i === idx ? updated : entry));
    this.save(notify);
  }

  protected async exclusive<T>(record: WslConsoleRecord, phase: ConsoleManagedPhase, run: () => Promise<T>): Promise<T> {
    if (this.quitting) throw new Error("wsl_console_quitting");
    if (this.busy.has(record.id)) throw new Error("wsl_console_busy");
    this.busy.set(record.id, { phase, startedAt: Date.now() });
    this.invalidateVersions(record.id);
    this.runningFailures.delete(record.id);
    this.failures.delete(record.id);
    this.options.onChange?.();
    const work = run();
    const settled = work.then(() => undefined, () => undefined);
    this.inFlight.set(record.id, settled);
    try { return await work; } catch (error) {
      if (phase === "updating" && this.failures.has(record.id) && this.failures.get(record.id) !== "start") this.runningFailures.add(record.id);
      throw error;
    } finally {
      if (this.inFlight.get(record.id) === settled) this.inFlight.delete(record.id);
      this.invalidateVersions(record.id);
      this.busy.delete(record.id);
      this.options.onChange?.();
    }
  }

  protected fail(record: WslConsoleRecord, failure: WslConsoleFailure): Error {
    this.failures.set(record.id, failure);
    return new Error(`wsl_console_${failure.replace("-", "_")}`);
  }

  protected layout(record: WslConsoleRecord, packageName = this.options.packageName): Layout {
    const fleet = `${record.home}/${this.options.fleetDirectory}`;
    const runtime = `${fleet}/desktop/runtime`;
    const pkg = `${runtime}/console/latest/node_modules/${packageName}`;
    const data = this.options.isolatedData ? `${fleet}/console` : null;
    // The standard slot is the one a terminal `fleet` uses too, so one lock guards the user's data whoever starts it.
    const lock = data ? `${data}/console.lock` : resolveCanonicalStableConsolePaths({ tmpDir: "/tmp", uid: record.uid, fleetDataDir: fleet }).lockFile.replace(/\\/gu, "/");
    return { fleet, runtime, node: `${runtime}/node/bin/node`, pkg, cli: `${pkg}/dist/cli.mjs`, lock, data };
  }

  protected observe(record: WslConsoleRecord): Promise<Observed> {
    return this.observeLock(record, this.layout(record).lock);
  }

  /** Reads one lock in a running distribution and proves, or fails to prove, the instance behind it. */
  protected async observeLock(record: WslConsoleRecord, lockFile: string): Promise<Observed> {
    const seen = await this.lookAtLock(record, lockFile);
    if (seen.kind === "absent") return STOPPED;
    // A lock that could not be read says nothing either way; a symlink, another user's lock, or an untrusted one is a judgment.
    if (seen.kind === "unknown") return unread();
    if (seen.kind !== "owner") return unknown();
    const lock = seen.payload;
    const management = classifyConsoleManagement(lock.owner, this.options.ownerId);
    const mine = management === "this-desktop";
    let origin: string;
    try { origin = new URL(lock.endpoint).origin; } catch { return unknown(); }
    const version = typeof lock.version === "string" && lock.version ? lock.version : null;
    const probe = await this.health.probe({ pid: lock.pid, endpoint: lock.endpoint, token: lock.token }, { timeoutMs: this.options.probeTimeoutMs ?? 2_500 });
    if (probe.healthy && probe.health?.pid === lock.pid) return { management, lifecycle: mine ? "running" : null, identityProven: true, origin, version, lock };
    if (probe.starting) return { management, lifecycle: mine ? "starting" : null, identityProven: false, origin: null, version, lock };
    // The lock's pid is a Linux pid: only the distribution can say whether its writer still lives, and a check that did
    // not answer is not its answer.
    const liveness = await this.options.host.sh(record.distro, record.user, `[ -d /proc/${lock.pid} ] && echo alive || echo gone`, 10_000).catch(() => null);
    const answer = liveness?.code === 0 ? liveness.stdout.trim() : "";
    // An ended Console's lock is left for the Console that starts next to reclaim; nobody else removes it.
    if (answer === "gone") return { ...STOPPED, lock };
    const stopping: Observed = { management, lifecycle: mine ? "stopping" : null, identityProven: false, origin: null, version, lock };
    // A refused listener behind a live pid is a Console cleaning up. No answer in time, another answer, or an unread pid judges nothing.
    return answer === "alive" && probe.refused ? stopping : { ...stopping, unverified: true };
  }

  protected async requestStop(record: WslConsoleRecord, lock: ConsoleLockFilePayload): Promise<void> {
    const asked = await requestConsoleStop({ pid: lock.pid, endpoint: lock.endpoint, token: lock.token }, { timeoutMs: 5_000 });
    if (asked.kind === "rejected") throw this.fail(record, "stop");
    const deadline = Date.now() + (this.options.stopTimeoutMs ?? 30_000);
    while (Date.now() < deadline) {
      const seen = await this.observe(record).catch(() => unknown());
      if (seen.lifecycle === "stopped" || (seen.lock !== null && seen.lock.pid !== lock.pid)) return;
      await sleep(250);
    }
    // It did not end in time. It is left running and reported; no signal follows.
    throw this.fail(record, "stop");
  }

  protected async runtime(record: WslConsoleRecord): Promise<{ readonly ok: boolean; readonly node: boolean; readonly console: boolean; readonly nodeVersion: string; readonly consoleVersion: string; readonly missingTools: readonly string[]; readonly hasRollback: boolean; readonly packageName: string }> {
    const { runtime, node, pkg } = this.layout(record);
    const previous = this.options.previousPackageName && this.layout(record, this.options.previousPackageName).pkg;
    const result = await this.options.host.sh(record.distro, record.user, `
echo node=$("${node}" -v 2>/dev/null)
pkg="${pkg}"
${previous ? `if [ ! -f "$pkg/dist/cli.mjs" ] && [ -f "${previous}/dist/cli.mjs" ]; then pkg="${previous}"; echo previous=1; fi` : ""}
[ -f "$pkg/dist/cli.mjs" ] && echo console=1
echo console_version=$("${node}" -p 'require(process.argv[1]).version' "$pkg/package.json" 2>/dev/null)
for tool in ${this.buildTools.join(" ")}; do command -v "$tool" >/dev/null 2>&1 || echo "tool=$tool"; done
[ -d "${runtime}/.update-rollback" ] && echo rollback=1
:
`, 20_000);
    const read = fields(result.stdout);
    const nodeVersion = (read.get("node") ?? "").replace(/^v/u, "");
    return {
      ok: result.code === 0,
      node: /^\d+\.\d+\.\d+/u.test(nodeVersion),
      console: read.has("console"),
      packageName: read.has("previous") && this.options.previousPackageName ? this.options.previousPackageName : this.options.packageName,
      nodeVersion,
      consoleVersion: read.get("console_version") ?? "",
      missingTools: result.stdout.split(/\r?\n/u).filter((line) => line.startsWith("tool=")).map((line) => line.slice(5).trim()),
      hasRollback: read.has("rollback"),
    };
  }

  /** Trust settings for every Node this manager runs: the Console itself and the npm commands that install it. */
  private trustEnvironment(): Record<string, string> {
    return this.options.systemCa ? { NODE_USE_SYSTEM_CA: "1" } : {};
  }

  /** Procurement caches stay beside the managed runtime, not in the Linux user's real HOME. */
  protected installerEnvironment(record: WslConsoleRecord): string {
    const root = `${this.layout(record).runtime}/.installer`;
    const trust = Object.entries(this.trustEnvironment()).map(([name, value]) => ` ${name}="${value}"`).join("");
    return `HOME="${root}/home" XDG_CACHE_HOME="${root}/cache" TMPDIR="${root}/tmp" TMP="${root}/tmp" TEMP="${root}/tmp" npm_config_cache="${root}/npm-cache" npm_config_devdir="${root}/node-gyp"${trust}`;
  }

  /**
   * Commands that leave the Console package root `dir` with the Desktop resource-root marker, written whole and read
   * back. The Console refuses to start from a managed runtime without it, so it belongs to the package before the
   * package is promoted to `latest`. The content is the protocol's own, never a format of this manager.
   */
  private markerCommands(dir: string): string[] {
    const content = formatDesktopResourceRootMarker();
    if (!/^[0-9]+\n$/u.test(content)) throw new Error("wsl_resource_marker_unsupported");
    const file = `${dir}/${DESKTOP_RESOURCE_ROOT_MARKER}`;
    return [`printf %s '${content}' > "${file}.tmp"`, `mv -f "${file}.tmp" "${file}"`, `[ "$(cat "${file}")" = "${content.trim()}" ]`];
  }

  /** Gives the installed package root the marker it lacks. Only this Desktop's own runtime package is written. */
  private async restoreMarker(record: WslConsoleRecord, packageName = this.options.packageName): Promise<void> {
    const { pkg, cli } = this.layout(record, packageName);
    const file = `${pkg}/${DESKTOP_RESOURCE_ROOT_MARKER}`;
    const restored = await this.options.host.sh(record.distro, record.user, `
set -eu
[ -f "${cli}" ]
if [ "$(cat "${file}" 2>/dev/null || :)" != "${formatDesktopResourceRootMarker().trim()}" ]; then
${this.markerCommands(pkg).join("\n")}
fi
`, 20_000);
    if (restored.code !== 0) { this.options.log.error(`wsl console marker ${record.distro}: ${restored.stderr.slice(-400)}`); throw this.fail(record, "install"); }
  }

  /**
   * Unpacks a verified Node archive into `directory`, replacing it, with no help from the distribution's tar
   * (wsl-node-untar.ts): `bin/node` goes in alone, then that Node unpacks the rest of the archive around it.
   */
  private async placeNode(record: WslConsoleRecord, archive: string, archiveName: string, directory: string): Promise<WslRunResult> {
    const top = /^(node-v\d+\.\d+\.\d+-linux-(?:x64|arm64))\.tar\.(?:xz|gz)$/u.exec(archiveName)?.[1];
    if (!top || !LINUX_PATH.test(directory)) return { code: 1, stdout: "", stderr: `wsl_node_archive_unexpected: ${archiveName}` };
    const untar = `${directory}/.fleet-untar.cjs`;
    const host = this.options.host;
    const prepared = await host.sh(record.distro, record.user, `
set -eu
rm -rf "${directory}"
mkdir -p "${directory}/bin"
cat > "${untar}" <<'FLEET_UNTAR'
${WSL_NODE_UNTAR_SOURCE}FLEET_UNTAR
`, 20_000);
    if (prepared.code !== 0) return prepared;
    const binary = await host.pipe(record.distro, record.user, { archive, member: `${top}/bin/node` }, `cat > ${directory}/bin/node && chmod 755 ${directory}/bin/node`, TRANSFER_TIMEOUT_MS);
    if (binary.code !== 0) return binary;
    // Like every installer command, the unpacking Node inherits nothing (NODE_OPTIONS and the like) from the distribution.
    return host.pipe(record.distro, record.user, { archive, exclude: `${top}/bin/node` }, `env -i ${directory}/bin/node ${untar} ${directory} && rm -f ${untar}`, TRANSFER_TIMEOUT_MS);
  }

  /** Installs what is missing of the managed runtime. Files are downloaded and verified on Windows, then handed in. */
  private async ensureRuntime(record: WslConsoleRecord): Promise<string> {
    // Check runtime and build tools before cleanup/install so a missing build-tools environment fails fast.
    const initial = await this.runtime(record);
    if (!initial.console && initial.missingTools.length > 0 && !initial.hasRollback) {
      this.setMissingTools(record.id, initial.missingTools, false);
      throw this.fail(record, "build-tools");
    }
    await this.recover(record, { cleanup: true });
    const present = initial.hasRollback ? await this.runtime(record) : initial;
    // A Console installed before the marker was written is repaired in place, with no reinstall.
    if (present.console) await this.restoreMarker(record, present.packageName);
    if (present.node && present.console) {
      this.setMissingTools(record.id, undefined, false);
      if (present.packageName === this.options.previousPackageName) {
        return this.migrateStoppedConsole(record, present);
      }
      return present.packageName;
    }
    // Desktop does not run sudo: the person installs the build tools, then starts again.
    if (!present.console && present.missingTools.length > 0) {
      this.setMissingTools(record.id, present.missingTools, false);
      throw this.fail(record, "build-tools");
    }
    if (!present.console) this.setMissingTools(record.id, [], false);
    if (this.busy.get(record.id)?.phase === "starting") this.setPhase(record.id, "installing");
    const { runtime } = this.layout(record);
    if (!present.node) {
      const manifest = this.options.nodeManifest();
      const target = manifest.targets[`linux-${record.arch}`];
      if (!target) throw this.fail(record, "download");
      let archive: string;
      try { archive = (await downloadVerifiedNodeArchive({ directory: this.options.cacheDirectory, manifest, target })).path; } catch (error) { this.options.log.error(`wsl node download: ${String(error)}`); throw this.fail(record, "download"); }
      const staged = `${runtime}/node.staging`;
      const handed = await this.placeNode(record, archive, target.archive, staged);
      const placed = handed.code !== 0 ? handed : await this.options.host.sh(record.distro, record.user, `set -eu; [ -x ${staged}/bin/node ]; if [ -d ${runtime}/node ]; then mv ${runtime}/node ${staged}.old; fi; if mv ${staged} ${runtime}/node; then rm -rf ${staged}.old; else [ ! -d ${staged}.old ] || mv ${staged}.old ${runtime}/node; exit 1; fi`, 20_000);
      if (placed.code !== 0) { this.options.log.error(`wsl node install ${record.distro}: ${placed.stderr.slice(-400)}`); throw this.fail(record, "install"); }
    }
    if (!present.console) {
      let tarball: string;
      try { tarball = await this.packageArchive(record, await this.options.consoleTarball(), this.options.cacheDirectory); } catch (error) { this.options.log.error(`wsl console download: ${String(error)}`); throw this.fail(record, "download"); }
      const home = `${runtime}/console`;
      const handed = await this.options.host.pipe(record.distro, record.user, { file: tarball }, `mkdir -p ${home} && cat > ${home}/.incoming.tgz`, TRANSFER_TIMEOUT_MS);
      const installed = handed.code !== 0 ? handed : await this.options.host.sh(record.distro, record.user, `
cd "${home}" && mkdir -p "${runtime}/.installer/home" "${runtime}/.installer/tmp" && rm -rf .staging && ${this.installCommand(record, { archive: "./.incoming.tgz", prefix: ".staging", bin: `${runtime}/node/bin`, npmrc: home })} \\
  && ${this.markerCommands(`.staging/node_modules/${this.options.packageName}`).join(" && ")} \\
  && { [ ! -d latest ] || mv latest latest.old; } && { mv .staging latest || { [ ! -d latest.old ] || mv latest.old latest; exit 1; }; } && rm -rf latest.old .incoming.tgz && echo installed
`, INSTALL_TIMEOUT_MS);
      if (installed.code !== 0 || !installed.stdout.includes("installed")) { this.options.log.error(`wsl console install ${record.distro}: ${installed.stderr.slice(-600)}`); throw this.fail(record, "install"); }
    }
    this.setMissingTools(record.id, undefined, false);
    return present.console ? present.packageName : this.options.packageName;
  }

  /** Only a stopped, Desktop-managed installation is eligible. Never change a running Console on discovery. */
  private async migrateStoppedConsole(record: WslConsoleRecord, installed: InstalledVersions & { packageName: string }): Promise<string> {
    const { runtime } = this.layout(record);
    const stage = `${runtime}/.runtime-staging-${randomUUID()}`;
    try {
      const target = await this.options.consoleTarget?.();
      if (!target || !installed.consoleVersion || (target.version !== installed.consoleVersion && !isNewerConsoleVersion(target.version, installed.consoleVersion))) {
        return installed.packageName;
      }
      await fs.promises.mkdir(this.options.cacheDirectory, { recursive: true });
      const download = await fs.promises.mkdtemp(path.join(this.options.cacheDirectory, "migrate-"));
      try {
        const file = await target.tarball(download);
        if (!this.options.verifyCandidate) throw new Error("unverified_installation");
        await this.options.verifyCandidate(file, target.version, target.release?.tarball ?? null);
        const sent = await this.options.host.pipe(record.distro, record.user, { file }, `mkdir -p ${stage} && cat > ${stage}/console.tgz`, TRANSFER_TIMEOUT_MS);
        if (sent.code !== 0) throw new Error("transfer_failed");
      } finally { await fs.promises.rm(download, { recursive: true, force: true }); }
      const update = {
        node: { installed: installed.nodeVersion, target: installed.nodeVersion },
        console: { installed: installed.consoleVersion, target: target.version },
      };
      const script = this.updateScript(record, stage, update, false, true, this.options.packageName);
      await this.stageUpdate(record, script);
    } catch (error) {
      this.options.log.error(`wsl package migration deferred: ${String(error)}`);
      return installed.packageName;
    }
    const current = await this.runtime(record);
    if (!current.ok || current.packageName !== installed.packageName || current.consoleVersion !== installed.consoleVersion
      || current.nodeVersion !== installed.nodeVersion || (await this.observe(record)).lifecycle !== "stopped" || this.quitting) throw this.fail(record, "other-owner");
    const promoted = await this.options.host.sh(record.distro, record.user, this.promoteScript(record, stage, false), 20_000);
    await this.recover(record, { cleanup: true });
    if (promoted.code === 0 && promoted.stdout.includes("installed")) return this.options.packageName;
    const restored = await this.runtime(record);
    if (!restored.ok || !restored.console) throw this.fail(record, "install");
    return restored.packageName;
  }

  /** The Console's environment as shell assignments: who manages it, where its package and data are, and nothing inherited. */
  protected launchAssignments(record: WslConsoleRecord, packageName = this.options.packageName): string {
    const { pkg, data, fleet } = this.layout(record, packageName);
    const environment: Record<string, string> = {
      ...this.options.extraEnvironment,
      [DESKTOP_OWNER_KIND_ENV]: "desktop", [DESKTOP_OWNER_ID_ENV]: this.options.ownerId, [DESKTOP_PROTOCOL_VERSION_ENV]: String(DESKTOP_PROTOCOL_VERSION), [DESKTOP_RESOURCE_ROOT_ENV]: pkg,
      FLEET_CONSOLE_DESKTOP_VERSION: this.options.desktopVersion,
      ...(this.options.development ? { [DESKTOP_DEVELOPMENT_ENV]: "1" } : {}),
      ...(data ? { FLEET_DATA_DIR: fleet, FLEET_CONSOLE_DATA_DIR: data, FLEET_CONSOLE_DIR: data } : {}),
      ...this.trustEnvironment(),
      ...this.managerEnvironment(),
    };
    return Object.entries(environment).filter(([name, value]) => /^[A-Z][A-Z0-9_]*$/u.test(name) && /^[A-Za-z0-9 _./:@=+-]*$/u.test(value)).map(([name, value]) => `${name}="${value}"`).join(" ");
  }

  /**
   * Starts the Console in a session of its own, so it does not end with the `wsl.exe` that carried the command. Its PATH
   * is the user's login-shell PATH without the Windows entries WSL appends, so agent CLIs resolve as in their terminal.
   * The login shell is asked in a session of its own too: an interactive shell that shares the command's terminal is
   * stopped by job control and never answers. The command returns only once the Console leads its own session: the
   * session that carried the command is torn down the moment it returns, and a Console still in it dies with it.
   */
  protected launchScript(record: WslConsoleRecord, packageName = this.options.packageName): string {
    const { node, cli, runtime } = this.layout(record, packageName);
    const assignments = this.launchAssignments(record, packageName);
    return `
cd "$HOME" || exit 1
name=$(id -un)
shell=$(getent passwd "$name" | cut -d: -f7); [ -x "$shell" ] || shell=/bin/sh
found=$(timeout 20 setsid -w "$shell" -lic 'printf "\\n__FLEET_PATH__%s\\n" "$PATH"' 2>/dev/null </dev/null | sed -n 's/^__FLEET_PATH__//p' | tail -1)
[ -n "$found" ] || found=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
found=$(printf %s "$found" | tr ':' '\\n' | grep -v '^/mnt/' | paste -sd: -)
nohup setsid env -i HOME="$HOME" USER="$name" LOGNAME="$name" SHELL="$shell" LANG="\${LANG:-C.UTF-8}" TERM=xterm-256color PATH="${runtime}/node/bin:$found" ${assignments} "${node}" "${cli}" serve >/dev/null 2>&1 </dev/null &
child=$!
tries=0
while [ $tries -lt 50 ]; do
  [ "$(cut -d' ' -f6 "/proc/$child/stat" 2>/dev/null)" = "$child" ] && break
  tries=$((tries + 1)); sleep 0.1
done
echo launched
`;
  }

  protected save(notify = true): void {
    fs.mkdirSync(path.dirname(this.options.registryFile), { recursive: true });
    const staging = `${this.options.registryFile}.${process.pid}.tmp`;
    fs.writeFileSync(staging, `${JSON.stringify({ v: 1, consoles: this.records }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(staging, this.options.registryFile);
    if (notify) this.options.onChange?.();
  }
}

export function unknown(): Observed {
  return { management: "unknown", lifecycle: null, identityProven: false, origin: null, version: null, lock: null };
}

/** A look that failed before it judged anything. */
export function unread(): Observed {
  return { ...unknown(), unverified: true };
}

/**
 * What the Console section shows about a WSL Console. A start refused because the look could not judge travels as the
 * `other-owner` failure it always was plus the additive `unverified`, so a page from before it still reads a failure it knows.
 */
export function wslConsoleDetail(view: WslConsoleView): ConsoleManagedDetail {
  return {
    ...(view.installing ? { installing: true as const } : {}),
    ...(view.failure === "unverified" ? { failure: "other-owner" as const, unverified: true as const } : view.failure ? { failure: view.failure } : {}),
    ...(view.takeover ? { takeover: true as const } : {}),
    ...(view.maintenance ? { maintenance: view.maintenance } : {}),
    ...(view.updating ? { updating: true as const } : {}),
  };
}

/** The managed-connection key of a registered WSL Console. */
export function wslConnectionKey(id: string): string {
  return `wsl:${id}`;
}

export function isWslConnectionKey(key: string): boolean {
  return key.startsWith("wsl:");
}

function isRecord(value: unknown): value is WslConsoleRecord {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const toolsOk = record.missingTools === undefined
    || (Array.isArray(record.missingTools) && record.missingTools.every((item) => typeof item === "string"));
  return typeof record.id === "string" && typeof record.distro === "string" && typeof record.user === "string" && Number.isSafeInteger(record.uid)
    && typeof record.home === "string" && LINUX_PATH.test(record.home) && (record.arch === "x64" || record.arch === "arm64") && toolsOk;
}
