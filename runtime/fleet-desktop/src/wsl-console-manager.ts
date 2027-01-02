import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createConsoleHealthClient, observeConsoleLockFile, requestConsoleStop, type ConsoleLockFilePayload } from "@fleet-console/lifecycle";
import { DESKTOP_DEVELOPMENT_ENV, DESKTOP_OWNER_ID_ENV, DESKTOP_OWNER_KIND_ENV, DESKTOP_PROTOCOL_VERSION, DESKTOP_PROTOCOL_VERSION_ENV, DESKTOP_RESOURCE_ROOT_ENV, DESKTOP_RESOURCE_ROOT_MARKER, formatDesktopResourceRootMarker, resolveCanonicalStableConsolePaths } from "@fleet-console/protocol/desktop";
import { classifyConsoleManagement, type ConsoleManagedLifecycle, type ConsoleManagedPhase, type ConsoleManagementRelation } from "@fleet-console/protocol/lifecycle/management";

import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";
import { CONSOLE_UPDATE_CAPABILITY } from "@fleet-console/protocol/api/contract";
import { readHomeUse, type HomeUse, type HomeUseKind } from "@fleet-console/protocol/desktop/home-use";
import { UPDATE_MANAGER_ENV } from "@fleet-console/protocol/features/updates/shared/manager";
import { readManagedContract, type DelegatedUpdate } from "./desktop-update-sync.js";
import type { ManagedBrowserConnection } from "./browser-connection.js";
import type { ManagedLookupEntry } from "./managed-connections.js";
import { isNewerConsoleVersion, verifyDelegatedArtifact } from "./runtime/release-check.js";
import { downloadVerifiedNodeArchive, type NodeRuntimeManifest } from "./runtime/node-bootstrap.js";
import type { WslDistro, WslHost, WslRunResult } from "./wsl-host.js";
import { FLEET_RELOCATION_JOURNAL, FLEET_RELOCATION_SOURCE } from "./fleet-relocation.js";
import { WSL_NODE_UNTAR_SOURCE } from "./wsl-node-untar.js";
import type { BridgeServerSetupFailure, BridgeServerSetupStep } from "../bridge/index.js";

export type MaintenanceKind = "node-only" | "migrate-legacy";
export type WslUpdateIntent = DelegatedUpdate | { kind: MaintenanceKind };
export interface MaintenanceOffer { readonly kind: MaintenanceKind; readonly installed: string; readonly target: string; }
export interface ConsoleRuntimeUpdate {
  readonly node: { readonly installed: string; readonly target: string };
  readonly console: { readonly installed: string; readonly target: string };
}

export interface ConsoleManagedDetail {
  readonly installing?: true;
  readonly failure?: "download" | "install" | "start" | "other-owner" | "stop";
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
  /**
   * The Fleet directory this Console is installed in, relative to the home. Fixed when the place is added. A registration
   * without it is from before each fleet had its own and means the user's `.fleet`.
   */
  readonly directory?: string;
  /** Set from the move into the fleet's own directory until the Console has been seen running there: where to go back to. */
  readonly movedFrom?: string;
  /** What the person chose for the data in the shared directory, until that is done. The next start goes on with it. */
  readonly moving?: "data" | "fresh";
  /** WSL only: the Console was on when it was last seen, so the next Desktop launch turns it back on. */
  readonly resume?: boolean;
  /** What this machine may use of this computer. The person turns each on in Manage machines; absent means nothing. */
  readonly homeUse?: HomeUse;
}

/** One "install and connect" the person asked for. It outlives the window that started it. */
export interface ConsoleSetupJob {
  readonly address: string;
  readonly step: BridgeServerSetupStep;
  readonly startedAt: number;
  readonly stepStartedAt: number;
  /** Set where the person has a choice about data that is already there. */
  readonly data?: {
    /** A Console the person already uses here, which ends its running work to move. */
    readonly inUse: boolean;
    readonly choice: "move" | "fresh" | null;
    readonly progress: MoveProgress | null;
  };
  readonly result: null
    | { readonly ok: true; readonly key: string; readonly autostart: boolean | null; readonly claudeMissing: boolean }
    | { readonly ok: false; readonly failure: BridgeServerSetupFailure };
}

/** `unverified`: a start was refused because this look could not tell whether a Console holds the slot; another try may judge it. */
export type WslConsoleFailure = "download" | "install" | "start" | "other-owner" | "unverified" | "stop";
/** Bytes of records gone through, of those there are. The rest of the data moves by a rename. */
export interface MoveProgress { readonly done: number; readonly total: number; }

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

export interface WslConsoleManagerOptions {
  readonly host: WslHost;
  readonly ownerId: string;
  readonly registryFile: string;
  /** Windows-side directory for downloaded, verified archives. */
  readonly cacheDirectory: string;
  /** The user's Fleet directory inside the distribution, relative to their home: `.fleet`, or an isolated one in development. */
  readonly fleetDirectory: string;
  /**
   * This fleet's own directory, where a new Console goes and one from before moves to when the person asks. Throws while
   * the fleet has no id. Without it every Console stays in `fleetDirectory`.
   */
  readonly newDirectory?: () => string;
  /** Development runs keep their data beside their runtime instead of in the user's standard slot. */
  readonly isolatedData: boolean;
  readonly desktopVersion: string;
  readonly development: boolean;
  readonly packageName: string;
  /** Only WSL previously installed the web package under this managed prefix. */
  readonly previousPackageName?: string;
  readonly nodeManifest: () => NodeRuntimeManifest;
  /** A verified Console package tarball on this side. */
  readonly consoleTarball: () => Promise<string>;
  /** Resolves the package's dependencies for Linux here and returns the archive to hand in. */
  readonly bundle: (tarball: string, arch: "x64" | "arm64") => Promise<string>;
  /** Same release as a fresh install. Resolving metadata downloads no runtime and starts no distribution. */
  readonly consoleTarget?: () => Promise<{ readonly version: string; readonly release?: ConsoleReleaseManifest; readonly tarball: (directory: string) => Promise<string> }>;
  /** Windows checks the staged package metadata (and the delegated manifest digest) before any stop. */
  readonly verifyCandidate?: (file: string, version: string, artifact: DelegatedUpdate["artifact"]) => Promise<void>;
  readonly confirmMaintenance?: (label: string, offer: MaintenanceOffer) => Promise<boolean>;
  /** Whether the Console's Node also trusts the system's certificate authorities (TLS-inspecting proxies). Decided by the host. */
  readonly systemCa: boolean;
  /** Extra variables for the Console's environment (development isolation only). */
  readonly extraEnvironment?: Readonly<Record<string, string>>;
  readonly log: { info(message: string): void; error(message: string): void };
  readonly onChange?: () => void;
  /** A registration left the list for good, after the list was saved. Gets the key its managed connection was hosted under. */
  readonly onForget?: (connectionKey: string) => void;
  /** What a machine may use of this computer changed. */
  readonly onHomeUse?: (connectionKey: string) => void;
  readonly probeTimeoutMs?: number;
  readonly startTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  /** How long Quit waits for a transition already under way before it looks at the Console as it stands. */
  readonly quitWaitMs?: number;
  /** How long a move under way may go without an answer from its machine before this Desktop stops waiting for it. */
  readonly moveUnansweredMs?: number;
  /** Delay between `wsl.exe` listing retries during Quit. */
  readonly quitListRetryDelayMs?: number;
  readonly resumeListRetryDelayMs?: number;
}

type ConsoleTarget = Awaited<ReturnType<NonNullable<WslConsoleManagerOptions["consoleTarget"]>>>;
interface InstalledVersions { readonly nodeVersion: string; readonly consoleVersion: string; }
interface Discovery<T> { value?: T; pending?: boolean; retryAt: number; }
interface RuntimeDiscovery {
  readonly lock: ConsoleLockFilePayload;
  readonly installed: Discovery<InstalledVersions>;
  readonly legacy: Discovery<boolean>;
  readonly movable: Discovery<boolean>;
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
/** A Fleet directory below the home. No segment is `.` or `..`, so a registry cannot point a deletion elsewhere. */
const FLEET_DIRECTORY = /^\.fleet[A-Za-z0-9-]*(?:\/[A-Za-z0-9-]+)*$/u;
export const FLEETS_DIRECTORY = ".fleet/fleets";
const INSTALL_TIMEOUT_MS = 5 * 60_000;
const MINIMUM_GLIBC = [2, 28] as const;
/** The Node and package archives, what they unpack to, and a second copy while an update is staged. */
const MINIMUM_FREE_KIB = 1_000_000;
const TRANSFER_TIMEOUT_MS = 5 * 60_000;
const RELOCATION_POLL_MS = 500;
const RELOCATION_UNANSWERED_MS = 10 * 60_000;
const RESUME_LIST_ATTEMPTS = 12;
const RESUME_LIST_RETRY_DELAY_MS = 5_000;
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

/** What the directory every Fleet on this account shares holds, and whether this fleet has its own beside it. */
interface SharedDirectory { readonly data: boolean; readonly runtime: "none" | "mine" | "theirs"; readonly fleet: boolean; }
/** The move failed and everything is where it was, running if it ran. */
class MoveUndone extends Error {}
/** The machine did not say how the move goes. */
class MoveUnanswered extends Error {}

/**
 * The lifecycle below is written for a Linux account this Desktop reaches through commands. The protected members are
 * the places where a server reached over SSH differs (`ssh-console-manager.ts`); everything else is one procedure.
 */
export class WslConsoleManager {
  protected records: WslConsoleRecord[] = [];
  /** Jobs that wait for the person to choose about data that is already there. */
  private readonly choices = new Map<string, (move: boolean) => void>();
  protected readonly busy = new Map<string, { readonly phase: ConsoleManagedPhase; readonly startedAt: number }>();
  private targetCache: { until: number; value: Promise<ConsoleTarget>; resolved: ConsoleTarget | null } | null = null;
  private readonly discoveries = new Map<string, RuntimeDiscovery>();
  /** Update failures can remain relevant even while the previous Console is still running. */
  protected readonly runningFailures = new Set<string>();
  protected readonly failures = new Map<string, WslConsoleFailure>();
  protected readonly jobs = new Map<string, ConsoleSetupJob>();
  private readonly health = createConsoleHealthClient();
  /** The transition each Console is in, so Quit can wait for it instead of skipping a Console that is busy. */
  protected readonly inFlight = new Map<string, Promise<unknown>>();
  protected quitting = false;
  /** Consoles left on have not been turned back on yet, so finding them stopped at Quit says nothing about the person's wish. */
  private resumePending = false;
  private watching: ReturnType<typeof setInterval> | null = null;
  private lastSeen = "";
  /** Distributions seen Running in the most recent successful `listDistros()` call; fallback on Quit if listing keeps failing. */
  private lastRunningDistros: ReadonlySet<string> = new Set();

  constructor(protected readonly options: WslConsoleManagerOptions) {
    try { this.records = this.readRegistry(); }
    catch (error) { this.registryUnread = true; options.log.error(`${path.basename(options.registryFile)} could not be read: ${String(error)}`); }
  }

  /** The list exists but could not be read, so what it holds is not in `records` and must not be written over. */
  private registryUnread = false;
  /** Every registered Console; none when there is no list yet. Throws when there is one and it cannot be read. */
  private readRegistry(): WslConsoleRecord[] {
    let text: string;
    try { text = fs.readFileSync(this.options.registryFile, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const stored = JSON.parse(text) as { readonly consoles?: unknown } | null;
    if (!Array.isArray(stored?.consoles)) throw new Error("registry_invalid");
    return stored.consoles.filter(isRecord).map((record) => ({ ...record, directory: record.directory ?? this.options.fleetDirectory }));
  }
  /** Before the first write after a failed read: takes the list back in if it reads now, or else sets the file aside. */
  private keepUnreadRegistry(): void {
    let stored: WslConsoleRecord[] = [];
    try { stored = this.readRegistry(); }
    catch { fs.renameSync(this.options.registryFile, `${this.options.registryFile}.unreadable-${Date.now()}`); }
    const recovered = stored.filter((old) => !this.records.some((record) => record.id === old.id || record.distro === old.distro));
    this.records = [...recovered, ...this.records];
    this.registryUnread = false;
    this.connectRecords(recovered);
  }
  /** Connects registrations the list just gave. A distribution on this computer is found by looking and needs nothing. */
  protected connectRecords(_records: readonly WslConsoleRecord[]): void {}

  /** The path a proved Console is reached by, and the key its managed connection is hosted under. */
  protected readonly accessPath: ManagedBrowserConnection["accessPath"] = "wsl";
  protected connectionKey(id: string): string { return wslConnectionKey(id); }
  /** What a registration reads as while nothing in it can be asked. A stopped distribution runs nothing. */
  protected unasked(): Observed { return STOPPED; }
  /** Variables that name this manager to the Console it starts. */
  protected managerEnvironment(): Record<string, string> { return { [UPDATE_MANAGER_ENV]: "wsl-v1" }; }
  /** Credentials for the version contract of a Console, which an open loopback does not need. */
  protected contractHeaders(_lock: ConsoleLockFilePayload): Record<string, string> { return {}; }
  /** Unpacks a finished package tree into `directory` with the Node at `node`. */
  protected async placePackage(record: WslConsoleRecord, archive: string, directory: string, node: string): Promise<WslRunResult> {
    // The bundle's top directory is `node_modules`, and the unpacker drops one level.
    const target = `${directory}/node_modules`;
    const prepared = await this.options.host.sh(record.distro, record.user, `set -eu\nmkdir -p "${target}"\n${this.writeUntar(target)}`, 20_000);
    if (prepared.code !== 0) return prepared;
    return this.options.host.pipe(record.distro, record.user, { archive }, this.untarCommand(node, target), INSTALL_TIMEOUT_MS);
  }
  protected async lookAtLock(record: WslConsoleRecord, lockFile: string): Promise<ManagedLockLook> {
    const seen = observeConsoleLockFile(this.options.host.windowsPath(record.distro, lockFile));
    if (seen.kind === "absent" || seen.kind === "unknown") return { kind: seen.kind };
    return seen.kind !== "owner" || seen.untrusted !== null ? { kind: "refused" } : { kind: "owner", payload: seen.instance.payload };
  }

  /** Distributions as `wsl.exe` lists them, with which ones are already managed. Starts none. Throws when `wsl.exe` could not list them. */
  async distros(): Promise<readonly { readonly name: string; readonly running: boolean; readonly version: 1 | 2 | null; readonly managed: boolean }[]> {
    const listed = await this.readDistros();
    const managed = new Set(this.records.map((record) => record.distro));
    return listed.map((distro) => ({ ...distro, managed: managed.has(distro.name) }));
  }

  has(key: string): boolean { return this.records.some((record) => record.id === key); }
  /** Every registration, running or not, with the key its managed connection is hosted under. */
  machines(): readonly { readonly id: string; readonly address: string; readonly connectionKey: string; readonly homeUse: HomeUse }[] {
    return this.records.map(({ id, distro, homeUse }) => ({ id, address: distro, connectionKey: this.connectionKey(id), homeUse: readHomeUse(homeUse) }));
  }
  protected find(address: string): WslConsoleRecord | undefined { return this.records.find((record) => record.distro === address); }

  /**
   * Turns on what was on when Desktop last ended, and settles when every start has. A registration the person
   * stopped, or one whose distribution is gone, is left alone. A failure stays in that Console's own state.
   */
  async resume(): Promise<void> {
    if (!this.records.some((record) => record.resume)) return;
    this.resumePending = true;
    // Right after the window opens this computer is busy, and `wsl.exe` can fail to list the distributions for a while.
    let listed: readonly WslDistro[] | null = null;
    for (let attempt = 1; listed === null; attempt++) {
      try { listed = await this.readDistros(); }
      catch (error) {
        if (attempt >= RESUME_LIST_ATTEMPTS) throw error;
        await sleep(this.options.resumeListRetryDelayMs ?? RESUME_LIST_RETRY_DELAY_MS);
      }
      if (this.quitting) return;
    }
    this.resumePending = false;
    const names = new Set(listed.map((distro) => distro.name));
    await Promise.all(this.records.filter((record) => record.resume && names.has(record.distro)).map((record) => this.start(record.id)
      .catch((error: unknown) => this.options.log.error(`wsl resume ${record.distro}: ${String(error)}`))));
  }
  resumes(key: string): boolean { return this.records.some((record) => record.id === key && record.resume === true); }
  setResume(key: string, resume: boolean): void {
    if (this.accessPath !== "wsl" || !this.has(key) || this.resumes(key) === resume) return;
    this.records = this.records.map((record) => record.id === key ? { ...record, resume } : record);
    this.save(false);
  }

  homeUse(key: string): HomeUse { return readHomeUse(this.records.find((record) => record.id === key)?.homeUse); }
  setHomeUse(key: string, kind: HomeUseKind, on: boolean): void {
    if (!this.has(key)) throw new Error("managed_target_unknown");
    if (this.homeUse(key)[kind] === on) return;
    this.records = this.records.map((record) => record.id === key ? { ...record, homeUse: { ...readHomeUse(record.homeUse), [kind]: on } } : record);
    this.save();
    this.options.onHomeUse?.(this.connectionKey(key));
  }

  // ── adding ───────────────────────────────────────────────────────────────────

  job(address: string): ConsoleSetupJob | null { return this.jobs.get(address) ?? null; }
  /** Unfinished and unread jobs, newest first, so a reopened window shows what happened. */
  listJobs(): readonly ConsoleSetupJob[] { return [...this.jobs.values()].sort((a, b) => b.startedAt - a.startedAt); }
  forgetJob(address: string): void { if (this.jobs.get(address)?.result) { this.jobs.delete(address); this.options.onChange?.(); } }

  /** Starts, or joins, the job for one address. Failures are the job's result, never an exception. */
  connect(address: string): ConsoleSetupJob {
    const running = this.jobs.get(address);
    if (running && running.result === null) return running;
    const now = Date.now();
    const job: ConsoleSetupJob = { address, step: "check", startedAt: now, stepStartedAt: now, result: null };
    this.jobs.set(address, job);
    this.options.onChange?.();
    void this.runJob(address);
    return job;
  }

  protected setJob(address: string, patch: Partial<Pick<ConsoleSetupJob, "step" | "result" | "data">>): void {
    const job = this.jobs.get(address);
    if (!job || job.result !== null || (patch.step === job.step && patch.result === undefined && patch.data === undefined)) return;
    this.jobs.set(address, { ...job, ...patch, ...(patch.step && patch.step !== job.step ? { stepStartedAt: Date.now() } : {}) });
    this.options.onChange?.();
  }

  private async runJob(address: string): Promise<void> {
    const known = this.find(address);
    let added: string | null = null;
    try {
      await this.reach(address);
      const seen = await this.prepare(address);
      if ("unsupported" in seen) {
        if (!known) this.release(address);
        this.setJob(address, { result: { ok: false, failure: seen.unsupported } });
        return;
      }
      let record = known ?? seen.record;
      const place = known ? await this.placeOfKnown(known) : await this.placeOfNew(record, seen.shared);
      const choice = place.ask ? await this.choose(address, place.inUse) : null;
      const moving = choice === true ? "data" as const : place.leave ? "fresh" as const : undefined;
      if (!known) {
        // What this Desktop left in the shared directory goes along, so nothing of it starts there again.
        if (moving) record = { ...record, directory: this.options.fleetDirectory, moving };
        this.records = [...this.records, record];
        this.save();
        added = record.id;
      }
      if (moving && known) await this.move(record.id, moving);
      else await this.start(record.id);
      const autostart = await this.settled(record.id, !known);
      this.setJob(address, { result: { ok: true, key: record.id, autostart, claudeMissing: seen.claudeMissing } });
    } catch (error) {
      const failure = error instanceof MoveUndone ? { reason: "move" as const } : await this.describe(error, address, added ?? known?.id ?? null);
      this.options.log.error(`${this.accessPath} connect ${address}: ${error instanceof Error ? error.message : String(error)}`);
      // A place that never ran a Console for the person is not left in their list. One in the middle of a move is.
      if (added !== null && !this.records.some((record) => record.id === added && record.moving)) this.forget(added);
      else if (added === null && !known) this.release(address);
      this.setJob(address, { result: { ok: false, failure } });
    }
  }

  // ── data that is already there ───────────────────────────────────────────────

  /**
   * A Console registered before fleets had their own directory. Opened without being asked for, so the person meets the
   * same question they get when they add a machine; until they answer it runs where it is.
   */
  private askAboutData(record: WslConsoleRecord): void {
    if (this.quitting || this.jobs.has(record.distro) || !this.canSwitch(record)) return;
    const now = Date.now();
    this.jobs.set(record.distro, { address: record.distro, step: "choose", startedAt: now, stepStartedAt: now, data: { inUse: true, choice: null, progress: null }, result: null });
    this.choices.set(record.distro, (move) => { void this.runChoice(record, move); });
    this.options.onChange?.();
  }
  private async runChoice(record: WslConsoleRecord, move: boolean): Promise<void> {
    try {
      await this.move(record.id, move ? "data" : "fresh");
      this.setJob(record.distro, { result: { ok: true, key: record.id, autostart: await this.settled(record.id, false), claudeMissing: false } });
    } catch (error) {
      this.options.log.error(`${this.accessPath} choice ${record.distro}: ${String(error)}`);
      this.setJob(record.distro, { result: { ok: false, failure: error instanceof MoveUndone ? { reason: "move" } : await this.describe(error, record.distro, record.id) } });
    }
  }
  private choose(address: string, inUse: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      this.choices.set(address, resolve);
      this.setJob(address, { step: "choose", data: { inUse, choice: null, progress: null } });
    });
  }
  /** The person's answer. False when nothing there waits for one. */
  answer(address: string, move: boolean): boolean {
    const resolve = this.choices.get(address);
    const job = this.jobs.get(address);
    if (!resolve || !job?.data || this.quitting) return false;
    this.choices.delete(address);
    // A new place gets its runtime first; the move or the start says so itself when its turn comes.
    this.setJob(address, { step: !job.data.inUse ? "install" : move ? "move" : "start", data: { ...job.data, choice: move ? "move" : "fresh" } });
    resolve(move);
    return true;
  }

  /** `ask`: there is data to choose about. `leave`: this Desktop's runtime is in the shared directory and leaves it either way. */
  private async placeOfKnown(record: WslConsoleRecord): Promise<{ readonly ask: boolean; readonly inUse: boolean; readonly leave: boolean }> {
    const seen = this.canSwitch(record) && !record.moving ? await this.observe(record) : null;
    const mine = seen?.management === "this-desktop" && seen.identityProven && (await this.options.host.sh(record.distro, record.user, this.installedHere(this.layout(record).runtime), 20_000)).code === 0;
    return { ask: mine, inUse: true, leave: mine };
  }
  private async placeOfNew(record: WslConsoleRecord, shared: SharedDirectory): Promise<{ readonly ask: boolean; readonly inUse: boolean; readonly leave: boolean }> {
    const none = { ask: false, inUse: false, leave: false };
    // This fleet has a Console here already: the choice was made.
    if (!this.options.newDirectory || shared.fleet || shared.runtime === "theirs") return none;
    const seen = await this.observeLock(record, this.layout(record, this.options.packageName, this.options.fleetDirectory).lock);
    // Someone else's Console runs on that data, or this look could not tell: it is not on offer.
    const running = seen.management === "this-desktop" && seen.identityProven && seen.lifecycle === "running";
    if (!running && seen.lifecycle !== "stopped") return none;
    return { ask: shared.data, inUse: running, leave: shared.runtime === "mine" };
  }
  private unsettled(record: WslConsoleRecord): boolean { return this.records.some((entry) => entry.id === record.id && (entry.moving !== undefined || entry.movedFrom !== undefined)); }
  private canSwitch(record: WslConsoleRecord): boolean { return this.destination(record) !== null; }

  /** Makes sure commands can run there. The person asked for it, so a stopped distribution may start afterwards. */
  protected async reach(address: string): Promise<void> {
    if (!(await this.readDistros()).some((distro) => distro.name === address)) throw new Error("wsl_distro_unknown");
  }
  /** Lets go of an address that was not kept. */
  protected release(_address: string): void { /* A distribution holds nothing open. */ }
  /** What is left to do once the Console runs. Answers whether it starts with its server; null where that has no meaning. */
  protected async settled(_key: string, _added: boolean): Promise<boolean | null> { return null; }

  protected async describe(error: unknown, address: string, key: string | null): Promise<BridgeServerSetupFailure> {
    const record = this.records.find((entry) => entry.id === key);
    const failure = record ? this.failures.get(record.id) ?? null : null;
    if (record && (failure === "other-owner" || failure === "unverified")) {
      const seen = await this.observe(record).catch(() => unknown());
      return seen.management === "other-desktop" ? { reason: "occupied-desktop" } : { reason: "occupied-cli", command: "fleet console stop" };
    }
    if (failure === "download" || failure === "install") return { reason: failure };
    if (record) return { reason: "start" };
    if (error instanceof Error && error.message === "wsl_distro_unknown") return { reason: "not-found" };
    this.options.log.error(`wsl reach ${address}: ${String(error)}`);
    return { reason: await this.options.host.wsl2Unavailable?.().catch(() => false) ? "wsl2" : "unreachable" };
  }

  /** Looks at the account before anything is written to it. */
  private async prepare(address: string): Promise<{ readonly record: WslConsoleRecord; readonly claudeMissing: boolean; readonly shared: SharedDirectory } | { readonly unsupported: BridgeServerSetupFailure }> {
    const known = this.find(address);
    const directory = known?.directory ?? this.options.newDirectory?.() ?? this.options.fleetDirectory;
    if (!FLEET_DIRECTORY.test(directory)) throw new Error("fleet_directory_invalid");
    const result = await this.options.host.sh(address, null, `
echo system=$(uname -s); echo machine=$(uname -m); echo user=$(id -un); echo uid=$(id -u); echo home=$HOME
[ -r /etc/os-release ] && (. /etc/os-release; echo name=$PRETTY_NAME)
echo libc=$(getconf GNU_LIBC_VERSION 2>/dev/null)
echo free=$(df -Pk "$HOME" 2>/dev/null | awk 'NR==2 {print $4}')
shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7); [ -x "$shell" ] || shell=/bin/sh
echo claude=$(timeout 20 setsid -w "$shell" -lic 'printf "\\n__FLEET_CLAUDE__%s\\n" "$(command -v claude)"' 2>/dev/null </dev/null | sed -n 's/^__FLEET_CLAUDE__//p' | tail -1)
${known ? "" : `[ -n "$(ls -A "$HOME/${this.options.fleetDirectory}/console/commodore" 2>/dev/null)" ] && echo data=1
[ -e "$HOME/${directory}/console" ] && echo fleet=1
if [ -d "$HOME/${this.options.fleetDirectory}/desktop/runtime" ]; then if ${this.installedHere(`$HOME/${this.options.fleetDirectory}/desktop/runtime`)}; then echo runtime=mine; else echo runtime=theirs; fi; fi`}
:
`, 45_000);
    const read = fields(result.stdout);
    if (result.code === null || !read.has("system")) throw new Error("command_unanswered");
    const system = read.get("system")!;
    const machine = read.get("machine") ?? "";
    const name = read.get("name") || system;
    if (system !== "Linux") return { unsupported: { reason: "os", detail: system === "Darwin" ? "macOS" : name || "unknown" } };
    const arch = machine === "x86_64" ? "x64" : machine === "aarch64" ? "arm64" : null;
    if (arch === null) return { unsupported: { reason: "arch", detail: machine } };
    const libc = /^glibc (\d+)\.(\d+)/u.exec(read.get("libc") ?? "");
    if (!libc || Number(libc[1]) < MINIMUM_GLIBC[0] || (Number(libc[1]) === MINIMUM_GLIBC[0] && Number(libc[2]) < MINIMUM_GLIBC[1])) return { unsupported: { reason: "libc", detail: name } };
    const user = read.get("user") ?? "";
    const uid = Number(read.get("uid"));
    const home = read.get("home") ?? "";
    if (!user || !Number.isSafeInteger(uid) || uid < 0 || !LINUX_PATH.test(home)) return { unsupported: { reason: "os", detail: name } };
    const record: WslConsoleRecord = { id: randomUUID(), distro: address, user, uid, home, arch, directory };
    const free = Number(read.get("free"));
    if (!known && Number.isFinite(free) && free > 0 && free < MINIMUM_FREE_KIB && !(await this.runtime(record)).console) return { unsupported: { reason: "disk", detail: name } };
    const claude = read.get("claude") ?? "";
    // WSL adds the Windows PATH to a login shell, and the Console starts without it.
    return { record, claudeMissing: !claude || (this.accessPath === "wsl" && claude.startsWith("/mnt/")),
      shared: { data: read.has("data"), fleet: read.has("fleet"), runtime: read.get("runtime") === "mine" ? "mine" : read.has("runtime") ? "theirs" : "none" } };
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
      else if (!this.runningFailures.has(record.id)) this.failures.delete(record.id);
      const eligible = !phase && !this.quitting && seen.management === "this-desktop" && seen.identityProven && seen.lifecycle === "running";
      // Neither release lookup nor the first installed-version read delays the directory or its periodic observation.
      const discovery = eligible && seen.lock && seen.origin ? this.refreshVersions(record, seen.origin, seen.lock) : null;
      const update = this.cachedUpdate(discovery?.installed.value);
      const maintenance = update ? this.maintenanceOffer(update, discovery?.legacy.value === true) : null;
      const failure = this.failures.get(record.id) ?? null;
      const lifecycle = phase === "stopping" ? "stopping" : phase ? "starting" : failure && seen.lifecycle === "stopped" ? "failed" : seen.lifecycle;
      return {
        key: record.id, distro: record.distro, origin: seen.identityProven ? seen.origin : null, version: seen.version, management: seen.management, lifecycle,
        phase, phaseStartedAt,
        identityProven: seen.identityProven, installing: phase === "installing", failure: phase ? null : failure,
        takeover: !phase && seen.management === "cli" && seen.identityProven,
        update, ...(maintenance ? { maintenance } : {}), updating: phase === "updating",
      };
    }));
  }

  /** Forgets the registration only. The Console's data, the installed runtime, and the distribution stay. */
  async remove(key: string): Promise<boolean> {
    const view = (await this.list()).find((entry) => entry.key === key);
    // A Console this Desktop still runs would be left without a manager.
    if (this.quitting || !view || this.busy.has(key) || (view.management === "this-desktop" && view.lifecycle !== "stopped" && view.lifecycle !== "failed")) return false;
    this.forget(key);
    return true;
  }

  protected forget(key: string): void {
    this.records = this.records.filter((record) => record.id !== key);
    this.failures.delete(key);
    this.runningFailures.delete(key);
    this.invalidateVersions(key);
    this.save();
    this.options.onForget?.(this.connectionKey(key));
  }

  async start(key: string): Promise<string> {
    const record = this.record(key);
    const origin = await this.exclusive(record, "starting", () => this.startLocked(record));
    this.setResume(key, true);
    return origin;
  }

  protected async startLocked(record: WslConsoleRecord): Promise<string> {
    const before = await this.observe(record);
    if (before.management === "this-desktop" && before.lifecycle === "running" && before.origin) {
      if (!this.unsettled(record)) return before.origin;
      // The last Desktop ended between the person's choice and the end of the move.
      if (this.canSwitch(record)) return this.moveLocked(record);
      await this.settleRelocation(record);
      return before.origin;
    }
    // Another owner's Console holds the slot, or this look could not tell whether one does. Either way it is neither
    // stopped nor started beside; only the reason differs, since a look that judged nothing may judge on the next try.
    if (before.lifecycle !== "stopped") throw this.fail(record, before.unverified ? "unverified" : "other-owner");
    // A move that was cut off left the runtime in either directory, so it is finished before anything is installed.
    if (this.unsettled(record)) return this.moveLocked(record);
    const packageName = await this.ensureRuntime(record);
    this.setJob(record.distro, { step: "start" });
    return this.launch(record, packageName);
  }

  // ── moving into the fleet's directory ────────────────────────────────────────

  protected directoryOf(record: WslConsoleRecord): string {
    // A transition holds the record it began with, and the move happens inside one.
    return (this.records.find((entry) => entry.id === record.id) ?? record).directory ?? this.options.fleetDirectory;
  }
  private place(record: WslConsoleRecord, change: Pick<WslConsoleRecord, "directory" | "movedFrom" | "moving">): void {
    this.records = this.records.map((entry) => entry.id === record.id ? { ...entry, ...change } : entry);
    this.save(false);
  }
  /** The directory `record` could move to; null once it has, or while this fleet cannot be named. */
  private destination(record: WslConsoleRecord): string | null {
    if (!this.options.newDirectory || !this.has(record.id) || this.directoryOf(record) !== this.options.fleetDirectory) return null;
    try { return this.options.newDirectory(); } catch { return null; }
  }
  /**
   * Whether the runtime at `runtime`, and so the data beside it, is this Desktop's alone. A distribution belongs to one
   * Windows user, so only a start file from a Desktop that came in over SSH says otherwise.
   */
  protected installedHere(runtime: string): string { return `[ ! -e "${runtime}/start-console.sh" ]`; }

  /**
   * Takes a Console out of the shared directory, with its data or to start anew beside it. It stops, moves, and starts
   * again; when that fails it runs where it was.
   */
  private async move(key: string, moving: "data" | "fresh"): Promise<string> {
    const record = this.record(key);
    return this.exclusive(record, moving === "data" ? "moving" : "restarting", async () => {
      const seen = await this.observe(record);
      if (!this.canSwitch(record) || seen.management !== "this-desktop" || (seen.lifecycle !== "stopped" && !seen.identityProven)) throw this.fail(record, "other-owner");
      this.place(record, { moving });
      return this.moveLocked(record);
    });
  }

  private async moveLocked(record: WslConsoleRecord): Promise<string> {
    const moving = this.records.find((entry) => entry.id === record.id)?.moving ?? "data";
    const phase = moving === "data" ? "moving" as const : "restarting" as const;
    this.setPhase(record.id, phase);
    let ran = false;
    try {
      const to = this.destination(record);
      if (to !== null) {
        ran = (await this.observe(record)).lifecycle === "running";
        // The move needs a Node there, and one the person started from a terminal has none of ours.
        if (!ran && !await this.relocationBegun(record, to)) {
          this.setPhase(record.id, "starting");
          await this.ensureRuntime(record);
        }
        this.setPhase(record.id, phase);
        // One that goes on after a lost connection shows its progress in whichever job asked for it.
        const data = this.jobs.get(record.distro)?.data ?? { inUse: true, choice: moving === "data" ? "move" as const : "fresh" as const, progress: null };
        if (moving === "data") this.setJob(record.distro, { step: "move", data });
        await this.stopLocked(record);
        await this.runRelocation(record, to, "forward", moving === "data");
        this.place(record, { directory: to, movedFrom: this.options.fleetDirectory });
        this.options.log.info(`${this.accessPath} move ${record.distro}: ${moving} ${this.options.fleetDirectory} -> ${to}`);
      }
      const packageName = await this.ensureRuntime(record);
      this.setPhase(record.id, phase);
      this.setJob(record.distro, { step: "start" });
      const origin = await this.launch(record, packageName);
      await this.settleRelocation(record);
      return origin;
    } catch (error) {
      this.options.log.error(`${this.accessPath} move ${record.distro}: ${String(error)}`);
      // Out of reach is not failed: the move may be going on there, and the next start joins it.
      if (this.quitting || error instanceof MoveUnanswered || !await this.undoRelocation(record)) {
        if (!this.quitting && !this.failures.has(record.id)) this.failures.set(record.id, "start");
        throw error;
      }
      if (ran) await this.launch(record, await this.ensureRuntime(record));
      throw new MoveUndone("wsl_console_move_undone");
    }
  }

  private setProgress(address: string, progress: MoveProgress): void {
    const data = this.jobs.get(address)?.data;
    if (data) this.setJob(address, { data: { ...data, progress } });
  }
  /** Whether a move was started there and not settled. One that has only just started has no journal yet. */
  private async relocationBegun(record: WslConsoleRecord, to: string): Promise<boolean> {
    const seen = await this.options.host.sh(record.distro, record.user, `if [ -e "${record.home}/${to}/${FLEET_RELOCATION_JOURNAL}" ] || [ -e "${record.home}/${to}/.relocation.pid" ]; then echo begun=1; fi`, 20_000);
    if (seen.code !== 0) throw new MoveUnanswered("relocation_unanswered");
    return fields(seen.stdout).has("begun");
  }

  /**
   * Runs the move on that machine, apart from the command that starts it: a lost connection or a Desktop that quits does
   * not cut it off, and asking again joins the one under way. The other direction waits for that one to end and then
   * does its own work: what one of them reports says nothing about the other.
   */
  private async runRelocation(record: WslConsoleRecord, to: string, direction: "forward" | "back", data = true): Promise<void> {
    const from = this.options.fleetDirectory;
    const work = `${record.home}/${to}/.relocation`;
    const ask = (script: string) => this.options.host.sh(record.distro, record.user, script, 60_000);
    const alive = `pid=$(cat "${work}.pid" 2>/dev/null) && kill -0 "$pid" 2>/dev/null && { [ ! -r "/proc/$pid/cmdline" ] || grep -q relocation.cjs "/proc/$pid/cmdline"; }`;
    // In braces, so the shell has read all of it before a background child shares its input.
    const begin = () => ask(`{
set -eu
if ${alive}; then
  if [ "$(cat "${work}.way" 2>/dev/null)" = ${direction} ]; then echo begun=1; else echo other=1; fi
  exit 0
fi
umask 077
mkdir -p "${record.home}/${to}"
node="${record.home}/${from}/desktop/runtime/node/bin/node"
[ -x "$node" ] || node="${record.home}/${to}/desktop/runtime/node/bin/node"
# The runtime moves too, and WSL 1 does not let a directory go while a file in it is open, not even through a hard link.
cp -f "$node" "${work}.node"
cat > "${work}.cjs" <<'FLEET_RELOCATION'
${FLEET_RELOCATION_SOURCE}FLEET_RELOCATION
cd "${record.home}"
nohup setsid env -i HOME="${record.home}" "${work}.node" --no-warnings "${work}.cjs" "${record.home}" "${from}" "${to}" ${direction}${data ? "" : " runtime"} >"${work}.out" 2>"${work}.err" </dev/null &
child=$!
echo ${direction} > "${work}.way"
echo "$child" > "${work}.pid"
tries=0
while [ $tries -lt 50 ]; do
  [ "$(cut -d' ' -f6 "/proc/$child/stat" 2>/dev/null)" = "$child" ] && break
  kill -0 "$child" 2>/dev/null || break
  tries=$((tries + 1)); sleep 0.1
done
echo begun=1
exit 0
}`);
    const patience = this.options.moveUnansweredMs ?? RELOCATION_UNANSWERED_MS;
    let answered = Date.now();
    /** Waits out a connection that is gone for a while; Desktop reconnects by itself. */
    const outOfReach = async (): Promise<void> => {
      if (this.quitting || Date.now() - answered >= patience) throw new MoveUnanswered("relocation_unanswered");
      await sleep(RELOCATION_POLL_MS * 4);
    };
    for (;;) {
      const begun = await begin();
      if (begun.code === null) { await outOfReach(); continue; }
      answered = Date.now();
      const read = fields(begun.stdout);
      if (read.has("begun")) break;
      if (!read.has("other")) throw new Error(`relocation_not_started: ${begun.stderr.slice(-400)}`);
      if (this.quitting) throw new Error("wsl_console_quitting");
      await sleep(RELOCATION_POLL_MS);
    }
    for (;;) {
      const seen = await ask(`tail -n 1 "${work}.out" 2>/dev/null\nif ${alive}; then echo alive=1; fi\n:`);
      const read = fields(seen.stdout);
      if (seen.code !== 0) { await outOfReach(); continue; }
      answered = Date.now();
      const [done, total] = (read.get("progress") ?? "").split("/").map(Number);
      if (direction === "forward" && Number.isFinite(done) && Number.isFinite(total)) this.setProgress(record.distro, { done: done!, total: total! });
      if (read.has("relocated")) break;
      if (!read.has("alive")) {
        const why = await ask(`tail -n 1 "${work}.out" 2>/dev/null\ntail -c 400 "${work}.err"`);
        if (why.code !== 0) { await outOfReach(); continue; }
        // It may have ended between the two questions.
        if (fields(why.stdout).has("relocated")) break;
        throw new Error(`relocation_failed: ${why.stdout.slice(-400)}`);
      }
      if (this.quitting) throw new Error("wsl_console_quitting");
      await sleep(RELOCATION_POLL_MS);
    }
    await ask(`rm -f "${work}.pid" "${work}.out" "${work}.err" "${work}.cjs" "${work}.node" "${work}.way"`);
  }

  /** Puts a Console back where it ran. False when that cannot be done safely now; the move then goes on at the next start. */
  private async undoRelocation(record: WslConsoleRecord): Promise<boolean> {
    const from = this.records.find((entry) => entry.id === record.id)?.movedFrom;
    const to = from ? this.directoryOf(record) : this.destination(record);
    if (to === null) return false;
    try {
      if (from) {
        await this.stopLocked(record);
        if ((await this.observe(record)).lifecycle !== "stopped") return false;
      }
      // Without a journal nothing was moved yet, or all of it was settled.
      if (await this.relocationBegun(record, to)) await this.runRelocation(record, to, "back");
      else if (from) return false;
    } catch (error) { this.options.log.error(`${this.accessPath} move undo ${record.distro}: ${String(error)}`); return false; }
    this.place(record, { directory: this.options.fleetDirectory, movedFrom: undefined, moving: undefined });
    this.failures.delete(record.id);
    return true;
  }

  private async settleRelocation(record: WslConsoleRecord): Promise<void> {
    const from = this.records.find((entry) => entry.id === record.id)?.movedFrom;
    try {
      if (from) await this.relocated(record, from);
      const settled = await this.options.host.sh(record.distro, record.user, `rm -f "${this.layout(record).fleet}"/.relocation.*`, 20_000);
      if (settled.code !== 0) throw new Error(settled.stderr.slice(-400));
      this.place(record, { movedFrom: undefined, moving: undefined });
    } catch (error) { this.options.log.error(`${this.accessPath} move settle ${record.distro}: ${String(error)}`); }
  }
  /** What else named the old directory on that machine. A failure leaves the move unsettled, so the next start repeats this. */
  protected async relocated(_record: WslConsoleRecord, _from: string): Promise<void> { /* A distribution starts nothing by itself. */ }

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
    this.setResume(key, false);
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
      : { lock, installed: { retryAt: 0 }, legacy: { retryAt: 0 }, movable: { retryAt: 0 } };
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
    if (this.destination(record) !== null) probe(discovery.movable, async () => {
      const asked = await this.options.host.sh(record.distro, record.user, `if ${this.installedHere(this.layout(record).runtime)}; then echo mine=yes; else echo mine=no; fi`, 20_000);
      const mine = fields(asked.stdout).get("mine");
      if (asked.code !== 0 || mine === undefined) return undefined;
      if (mine === "yes") this.askAboutData(record);
      return mine === "yes";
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
            tarball = await this.options.bundle(tarball, record.arch);
          }
        } catch (error) {
          const failure = this.fail(record, "download");
          if (error instanceof Error && ["target_changed", "checksum_mismatch"].includes(error.message)) throw error;
          throw failure;
        }
        if (confirmation && !await this.options.confirmMaintenance?.(record.distro, confirmation)) throw new Error("handoff_aborted");
        if (this.quitting || !same(await prove())) throw new Error("target_changed");
        const nextPackage = changeConsole ? this.options.packageName : initial.packageName;
        let stopped = false;
        let promoted = false;
        try {
          if (archive) {
            const placed = await this.placeNode(record, archive.path, archive.name, `${stage}/node`);
            if (placed.code !== 0) { this.options.log.error(`wsl update node ${record.distro}: ${placed.stderr.slice(-400)}`); throw this.fail(record, "install"); }
          }
          if (tarball) {
            const handed = await this.placePackage(record, tarball, `${stage}/console`, archive ? `${stage}/node/bin/node` : this.layout(record).node);
            if (handed.code !== 0) { this.options.log.error(`wsl update install ${record.distro}: ${handed.stderr.slice(-600)}`); throw this.fail(record, "install"); }
          }
          if (this.quitting) throw new Error("wsl_console_quitting");
          // The whole replacement stands beside the running one before permission to stop is requested.
          await this.stageUpdate(record, this.updateScript(record, stage, update, changeNode, changeConsole, nextPackage));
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
          if ((await this.observe(record)).lifecycle !== "stopped" || this.quitting) throw this.fail(record, "other-owner");
          const placed = await this.options.host.sh(record.distro, record.user, this.promoteScript(record, stage, changeNode), 20_000);
          if (placed.code !== 0 || !placed.stdout.includes("installed")) {
            await this.options.host.sh(record.distro, record.user, this.recoveryScript(record, { forceRestore: true }), 20_000).catch(() => undefined);
            throw this.fail(record, "install");
          }
          promoted = true;
          this.discardInstallerCaches(record);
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
          // The previous installation is whole again, so the person gets the Console they had.
          if (stopped && !promoted && !this.quitting && (await this.observe(record)).lifecycle === "stopped") {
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
${changeConsole ? "" : `cp -a "$runtime/console/latest" "$stage/console"
`}"${nodeRoot}/bin/node" -e 'const p=process.argv[1]; if(require(p+"/package.json").version!==process.argv[2])process.exit(1); const r=require("node:module").createRequire(p+"/package.json"); r("ws")' "$stage/console/node_modules/${packageName}" "${expectedConsole}"
[ -f "$stage/console/node_modules/${packageName}/dist/cli.mjs" ]
${this.finishCommands("$stage/console", packageName).join("\n")}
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

  /** npm's caches from the time packages were installed inside the distribution. Large, so nothing waits for their removal. */
  private discardInstallerCaches(record: WslConsoleRecord): void {
    void this.options.host.sh(record.distro, record.user, `rm -rf "${this.layout(record).runtime}/.installer"`, INSTALL_TIMEOUT_MS).catch(() => undefined);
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
    }).then((origin) => { this.setResume(key, true); return origin; });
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
    const listed = await this.listRunningForQuit();
    const running = listed ?? this.lastRunningDistros;
    // Ended outside Desktop, so the next launch does not wake it. One that failed to start is tried again.
    const ended = (record: WslConsoleRecord) => { if (!this.resumePending && !this.failures.has(record.id) && !this.records.some((entry) => entry.id === record.id && entry.moving)) this.setResume(record.id, false); };
    if (listed) for (const record of this.records) if (!listed.has(record.distro)) ended(record);
    await Promise.all(this.records.filter((record) => running.has(record.distro)).map(async (record) => {
      try {
        const work = this.inFlight.get(record.id);
        if (this.busy.get(record.id)?.phase === "updating") await work;
        else await Promise.race([work, sleep(this.options.quitWaitMs ?? 15_000)]);
        const seen = await this.observe(record);
        if (seen.management === "this-desktop" && seen.identityProven && seen.lock) {
          this.setResume(record.id, true);
          await this.requestStop(record, seen.lock);
        } else if (seen.lifecycle === "stopped") ended(record);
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
        const seen = JSON.stringify(views.map((view) => [view.key, view.lifecycle, view.phase, view.management, view.origin, view.maintenance, view.updating, view.failure]));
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
    const address = this.records.find((record) => record.id === key)?.distro;
    if (address && phase === "installing") this.setJob(address, { step: "install" });
    this.options.onChange?.();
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
      if ((phase === "updating" || phase === "moving") && this.failures.has(record.id) && this.failures.get(record.id) !== "start") this.runningFailures.add(record.id);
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

  protected layout(record: WslConsoleRecord, packageName = this.options.packageName, directory = this.directoryOf(record)): Layout {
    const fleet = `${record.home}/${directory}`;
    const runtime = `${fleet}/desktop/runtime`;
    const pkg = `${runtime}/console/latest/node_modules/${packageName}`;
    const data = this.options.isolatedData || directory !== this.options.fleetDirectory ? `${fleet}/console` : null;
    // A fleet's own directory holds its lock, so it runs beside any other Console of this user. The standard slot is the one a terminal `fleet` uses too, so one lock guards the user's data whoever starts it.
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

  protected async runtime(record: WslConsoleRecord): Promise<{ readonly ok: boolean; readonly node: boolean; readonly console: boolean; readonly nodeVersion: string; readonly consoleVersion: string; readonly hasRollback: boolean; readonly packageName: string }> {
    const { runtime, node, pkg } = this.layout(record);
    const previous = this.options.previousPackageName && this.layout(record, this.options.previousPackageName).pkg;
    const result = await this.options.host.sh(record.distro, record.user, `
echo node=$("${node}" -v 2>/dev/null)
pkg="${pkg}"
${previous ? `if [ ! -f "$pkg/dist/cli.mjs" ] && [ -f "${previous}/dist/cli.mjs" ]; then pkg="${previous}"; echo previous=1; fi` : ""}
[ -f "$pkg/dist/cli.mjs" ] && echo console=1
echo console_version=$("${node}" -p 'require(process.argv[1]).version' "$pkg/package.json" 2>/dev/null)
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
      hasRollback: read.has("rollback"),
    };
  }

  /** Trust settings for the Console's Node. */
  private trustEnvironment(): Record<string, string> {
    return this.options.systemCa ? { NODE_USE_SYSTEM_CA: "1" } : {};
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

  /** What an unpacked tree needs before promotion. An archive made on Windows carries no executable bits. */
  private finishCommands(directory: string, packageName: string): string[] {
    return [`for tool in "${directory}"/node_modules/@vscode/ripgrep-*/bin/*; do [ ! -f "$tool" ] || chmod 755 "$tool"; done`, ...this.markerCommands(`${directory}/node_modules/${packageName}`)];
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
    const host = this.options.host;
    const prepared = await host.sh(record.distro, record.user, `
set -eu
rm -rf "${directory}"
mkdir -p "${directory}/bin"
${this.writeUntar(directory)}`, 20_000);
    if (prepared.code !== 0) return prepared;
    const binary = await host.pipe(record.distro, record.user, { archive, member: `${top}/bin/node` }, `cat > ${directory}/bin/node && chmod 755 ${directory}/bin/node`, TRANSFER_TIMEOUT_MS);
    if (binary.code !== 0) return binary;
    return host.pipe(record.distro, record.user, { archive, exclude: `${top}/bin/node` }, this.untarCommand(`${directory}/bin/node`, directory), TRANSFER_TIMEOUT_MS);
  }

  private writeUntar(directory: string): string {
    return `cat > "${directory}/.fleet-untar.cjs" <<'FLEET_UNTAR'\n${WSL_NODE_UNTAR_SOURCE}FLEET_UNTAR\n`;
  }
  /** The unpacking Node inherits nothing (NODE_OPTIONS and the like) from the distribution. */
  private untarCommand(node: string, directory: string): string {
    return `env -i ${node} ${directory}/.fleet-untar.cjs ${directory} && rm -f ${directory}/.fleet-untar.cjs`;
  }

  /** Installs what is missing of the managed runtime. Files are downloaded and verified on Windows, then handed in. */
  private async ensureRuntime(record: WslConsoleRecord): Promise<string> {
    const initial = await this.runtime(record);
    await this.recover(record, { cleanup: true });
    const present = initial.hasRollback ? await this.runtime(record) : initial;
    // A Console installed before the marker was written is repaired in place, with no reinstall.
    if (present.console) await this.restoreMarker(record, present.packageName);
    if (present.node && present.console) {
      if (present.packageName === this.options.previousPackageName) {
        return this.migrateStoppedConsole(record, present);
      }
      return present.packageName;
    }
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
      let archive: string;
      try { archive = await this.options.bundle(await this.options.consoleTarball(), record.arch); } catch (error) { this.options.log.error(`wsl console download: ${String(error)}`); throw this.fail(record, "download"); }
      const home = `${runtime}/console`;
      await this.options.host.sh(record.distro, record.user, `rm -rf "${home}/.staging"`, 60_000);
      const handed = await this.placePackage(record, archive, `${home}/.staging`, `${runtime}/node/bin/node`);
      const installed = handed.code !== 0 ? handed : await this.options.host.sh(record.distro, record.user, `
set -eu
cd "${home}"
[ -f ".staging/node_modules/${this.options.packageName}/dist/cli.mjs" ]
${this.finishCommands(".staging", this.options.packageName).join("\n")}
rm -rf latest.old
[ ! -d latest ] || mv latest latest.old
mv .staging latest || { [ ! -d latest.old ] || mv latest.old latest; exit 1; }
rm -rf latest.old .incoming.tgz
echo installed
`, INSTALL_TIMEOUT_MS);
      if (installed.code !== 0 || !installed.stdout.includes("installed")) { this.options.log.error(`wsl console install ${record.distro}: ${installed.stderr.slice(-600)}`); throw this.fail(record, "install"); }
    }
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
        if (this.busy.get(record.id)?.phase === "starting") this.setPhase(record.id, "installing");
        const sent = await this.placePackage(record, await this.options.bundle(file, record.arch), `${stage}/console`, this.layout(record).node);
        if (sent.code !== 0) throw new Error(`transfer_failed: ${sent.stderr.slice(-400)}`);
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
    if (promoted.code === 0 && promoted.stdout.includes("installed")) {
      this.discardInstallerCaches(record);
      return this.options.packageName;
    }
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
    if (this.registryUnread) this.keepUnreadRegistry();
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
  return typeof record.id === "string" && typeof record.distro === "string" && typeof record.user === "string" && Number.isSafeInteger(record.uid)
    && typeof record.home === "string" && LINUX_PATH.test(record.home) && (record.arch === "x64" || record.arch === "arm64")
    && (record.directory === undefined || isFleetDirectory(record.directory)) && (record.movedFrom === undefined || isFleetDirectory(record.movedFrom)) && (record.moving === undefined || record.moving === "data" || record.moving === "fresh");
}

function isFleetDirectory(value: unknown): value is string { return typeof value === "string" && FLEET_DIRECTORY.test(value); }
