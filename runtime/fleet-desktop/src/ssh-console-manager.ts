import fs from "node:fs";

import type { ConsoleLockFilePayload } from "@fleet-console/lifecycle";
import { DESKTOP_LOCAL_KEY_ENV, DESKTOP_LOCAL_KEY_REQUIRED, DESKTOP_OWNER_ID_ENV } from "@fleet-console/protocol/desktop";
import { UPDATE_MANAGER_ENV } from "@fleet-console/protocol/features/updates/shared/manager";
import { classifyConsoleLockContent } from "@fleet-console/protocol/lifecycle";

import type { BridgeServerSetupFailure } from "../bridge/index.js";
import { parseSshDestination, SshError, type SshFailure, type SshHost } from "./ssh-host.js";
import { sshConnectionKey } from "./browser-connection.js";
import type { WslRunResult } from "./wsl-host.js";
import { fields, FLEETS_DIRECTORY, unknown, WslConsoleManager, type ManagedLockLook, type Observed, type WslConsoleManagerOptions, type WslConsoleRecord, type WslConsoleView } from "./wsl-console-manager.js";

/** `autostart`: true and false are the person's choice as it stands on the server; null means the server cannot do it. */
export interface SshConsoleRecord extends WslConsoleRecord { readonly autostart?: boolean | null; }

export interface SshConsoleManagerOptions extends Omit<WslConsoleManagerOptions, "host"> {
  readonly host: SshHost;
}

/** The first line of the unit Desktop writes. A unit without it belongs to someone else. */
const UNIT_MARK = "# Written by Fleet Console Desktop";

/**
 * Consoles on Linux servers this Desktop reaches over SSH (docs/console-lifecycle-contract.md, "SSH Consoles").
 *
 * The procedure is the WSL one: an installed runtime under the account's Fleet directory, proof by the lock's owner and
 * a token-authenticated health answer, stop by request, staged updates with rollback. What differs is the way there
 * (ssh and a tunnel), that other accounts share the server (every request carries the token), and that quitting Desktop
 * leaves the Console running.
 */
export class SshConsoleManager extends WslConsoleManager {
  protected override readonly accessPath = "ssh" as const;
  private readonly ssh: SshHost;

  constructor(server: SshConsoleManagerOptions) {
    super(server);
    this.ssh = server.host;
  }

  /** Connects every registered server in the background. */
  connectAll(): void { this.connectRecords(this.records); }
  protected override connectRecords(records: readonly WslConsoleRecord[]): void {
    for (const record of records) {
      this.ssh.keep(record.distro);
      // A move the last Desktop left behind: its Console is stopped until this ends.
      if (record.moving) this.start(record.id).catch((error: unknown) => this.options.log.error(`ssh move ${record.distro}: ${String(error)}`));
    }
  }
  registered(): readonly string[] { return this.records.map((record) => record.distro); }
  isLinked(key: string): boolean { return this.ssh.isOpen(this.record(key).distro); }
  addresses(): readonly string[] {
    return [...new Set([...this.records.map((record) => record.distro), ...[...this.jobs.values()].filter((job) => job.result === null).map((job) => job.address)])];
  }
  /** Why a registered server is not connected; null while it is connected or being tried. */
  linkFailure(key: string): SshFailure | null { return this.ssh.isOpen(this.record(key).distro) ? null : this.ssh.failure(this.record(key).distro); }
  autostart(key: string): boolean | null { return (this.record(key) as SshConsoleRecord).autostart ?? null; }
  /** The token relayed screen requests must carry, for a view this manager just listed. */
  localKeyOf(view: Pick<WslConsoleView, "key" | "origin">): string | null { return view.origin === null ? null : this.keys.get(view.key) ?? null; }
  private readonly keys = new Map<string, string>();

  // ── connecting ───────────────────────────────────────────────────────────────

  hostKey(address: string): Promise<{ readonly fingerprint: string }> { return this.ssh.hostKey(address); }
  /** Trusts the key only while the server still shows the one the person compared. */
  async trust(address: string, fingerprint: string): Promise<void> {
    const key = await this.ssh.hostKey(address);
    if (key.fingerprint !== fingerprint) throw new SshError("host-changed");
    await this.ssh.trust(address, key);
  }

  protected override reach(address: string): Promise<void> { return this.ssh.open(address); }
  protected override release(address: string): void { this.ssh.drop(address); }
  protected override async settled(key: string, added: boolean): Promise<boolean | null> {
    if (added) await this.setAutostart(key, true).catch(() => undefined);
    return this.autostart(key);
  }

  protected override async describe(error: unknown, address: string, key: string | null): Promise<BridgeServerSetupFailure> {
    const lost = this.ssh.isOpen(address) ? null : this.ssh.failure(address) ?? "unreachable";
    const link = error instanceof SshError ? error.failure : lost;
    if (link === null) return key === null ? { reason: "failed" } : super.describe(error, address, key);
    if (link === "host-unknown") {
      // The person compares this with what the server's administrator gave them; nothing is trusted yet.
      try { return { reason: link, fingerprint: (await this.ssh.hostKey(address)).fingerprint }; } catch (cause) { return { reason: cause instanceof SshError ? cause.failure : "failed" }; }
    }
    const command = link === "auth" ? copyKeyCommand(address) : link === "host-changed" ? `ssh-keygen -R ${await this.ssh.knownHostName(address)}` : link === "unreachable" || link === "failed" ? signInCommand(address) : null;
    return { reason: link, ...(command === null ? {} : { command }) };
  }

  // ── where a server differs from a distribution ───────────────────────────────

  protected override connectionKey(id: string): string { return sshConnectionKey(id); }
  /** A server that does not answer may well be running its Console. */
  protected override unasked(): Observed { return { ...unknown(), management: "this-desktop", unverified: true }; }
  protected override managerEnvironment(): Record<string, string> {
    return { [UPDATE_MANAGER_ENV]: "ssh-v1", [DESKTOP_LOCAL_KEY_ENV]: DESKTOP_LOCAL_KEY_REQUIRED };
  }
  protected override contractHeaders(lock: ConsoleLockFilePayload): Record<string, string> { return { Authorization: `Bearer ${lock.token}` }; }
  /** Sent compressed and unpacked by the server's own tar: the link may be slow, and a Linux server's tar works. */
  protected override async placePackage(record: WslConsoleRecord, archive: string, directory: string): Promise<WslRunResult> {
    const sent = await this.ssh.pipe(record.distro, record.user, { file: archive }, `mkdir -p ${directory} && cat > ${directory}/.package.tgz`, 5 * 60_000);
    if (sent.code !== 0) return sent;
    return this.ssh.sh(record.distro, record.user, `set -eu\ncd "${directory}"\ntar -xzf .package.tgz\nrm -f .package.tgz\n`, 5 * 60_000);
  }

  protected override async lookAtLock(record: WslConsoleRecord, lockFile: string): Promise<ManagedLockLook> {
    const directory = lockFile.slice(0, lockFile.lastIndexOf("/"));
    const read = await this.ssh.sh(record.distro, record.user, `
if [ ! -e "${lockFile}" ] && [ ! -L "${lockFile}" ]; then echo __absent__; exit 0; fi
[ ! -L "${lockFile}" ] && [ -f "${lockFile}" ] && [ -O "${lockFile}" ] && [ ! -L "${directory}" ] && [ -O "${directory}" ] || { echo __refused__; exit 0; }
[ "$(stat -c %a "${lockFile}") $(stat -c %a "${directory}")" = "600 700" ] || { echo __refused__; exit 0; }
cat "${lockFile}"
`, 15_000);
    if (read.code !== 0) return { kind: "unknown" };
    const text = read.stdout.trim();
    if (text === "__absent__") return { kind: "absent" };
    if (text === "__refused__") return { kind: "refused" };
    const content = classifyConsoleLockContent(text);
    if (content.kind === "ownerless") return { kind: "unknown" };
    const payload = content.payload as unknown as ConsoleLockFilePayload;
    if (typeof payload.token !== "string" || payload.token.length === 0 || !Number.isFinite(payload.startedAt) || payload.host !== "127.0.0.1"
      || !Number.isInteger(payload.port) || payload.port < 1 || payload.port > 65535 || payload.endpoint !== `http://127.0.0.1:${payload.port}/`) return { kind: "refused" };
    if (this.jobs.has(record.distro) && this.jobs.get(record.distro)!.step === "start") this.setJob(record.distro, { step: "tunnel" });
    let port: number;
    try { port = await this.ssh.forward(record.distro, payload.port); } catch { return { kind: "unknown" }; }
    return { kind: "owner", payload: { ...payload, endpoint: `http://127.0.0.1:${port}/` } };
  }

  protected override async observeLock(record: WslConsoleRecord, lockFile: string): Promise<Observed> {
    const seen = await super.observeLock(record, lockFile);
    if (seen.management !== "this-desktop" || !seen.identityProven || !seen.lock || !seen.origin) return seen;
    const admission = this.keys.get(record.id) === seen.lock.token ? "closed" : await this.admission(seen.origin);
    if (admission === "closed") {
      this.keys.set(record.id, seen.lock.token);
      this.open.delete(record.id);
      return seen;
    }
    this.keys.delete(record.id);
    if (admission === "unknown") return { ...seen, identityProven: false, origin: null, unverified: true };
    if (!this.open.has(record.id)) this.options.log.error(`ssh console ${record.distro} accepts requests without its token; not connecting`);
    this.open.add(record.id);
    this.runningFailures.add(record.id);
    this.failures.set(record.id, "start");
    // Without an address nothing connects to it. It stays proven, so the person can stop it.
    return { ...seen, origin: null };
  }

  /**
   * Whether the Console turns away a request without its token. Asked once for each token, so also of a Console that was
   * running before this Desktop looked: one too old to know the setting starts without a word and sits open to every
   * account on the server.
   */
  private async admission(origin: string): Promise<"closed" | "open" | "unknown"> {
    return fetch(`${origin}/api/v1/contract`, { redirect: "manual", signal: AbortSignal.timeout(5_000) }).then((response) => response.status === 401 ? "closed" : "open", () => "unknown");
  }
  private readonly open = new Set<string>();

  protected override async startLocked(record: WslConsoleRecord): Promise<string> {
    try { return await super.startLocked(record); }
    catch (error) {
      if (!this.open.has(record.id)) throw error;
      await this.stopLocked(record).catch(() => undefined);
      throw this.fail(record, "start");
    }
  }

  /**
   * The start lives in a file of its own so the server can run the same one after a restart. The file holds the owner id
   * and paths, no credential.
   */
  protected override launchScript(record: WslConsoleRecord): string {
    const { node, cli, runtime } = this.layout(record);
    const launcher = this.launcher(record);
    // In braces, so the shell has read all of it before a background child shares its input.
    return `{
set -eu
umask 077
cat > "${launcher}.tmp" <<'FLEET_LAUNCH'
#!/bin/sh
cd "$HOME" || exit 1
name=$(id -un)
shell=$(getent passwd "$name" | cut -d: -f7); [ -x "$shell" ] || shell=/bin/sh
found=$(timeout 20 setsid -w "$shell" -lic 'printf "\\n__FLEET_PATH__%s\\n" "$PATH"' 2>/dev/null </dev/null | sed -n 's/^__FLEET_PATH__//p' | tail -1)
[ -n "$found" ] || found=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
exec env -i HOME="$HOME" USER="$name" LOGNAME="$name" SHELL="$shell" LANG="\${LANG:-C.UTF-8}" TERM=xterm-256color PATH="${runtime}/node/bin:$found" ${this.launchAssignments(record)} "${node}" "${cli}" serve >/dev/null 2>&1 </dev/null
FLEET_LAUNCH
chmod 700 "${launcher}.tmp"
mv -f "${launcher}.tmp" "${launcher}"
nohup setsid "${launcher}" >/dev/null 2>&1 </dev/null &
child=$!
tries=0
while [ $tries -lt 50 ]; do
  [ "$(cut -d' ' -f6 "/proc/$child/stat" 2>/dev/null)" = "$child" ] && break
  tries=$((tries + 1)); sleep 0.1
done
echo launched
exit 0
}`;
  }
  private launcher(record: WslConsoleRecord): string { return `${this.layout(record).runtime}/start-console.sh`; }
  /** One unit for each Fleet directory, so fleets on one account start side by side. The shared directory keeps the name it always had. */
  private unit(record: WslConsoleRecord, directory = this.directoryOf(record)): string {
    if (this.options.isolatedData) return `fleet-console-dev-${this.options.ownerId.replace(/[^A-Za-z0-9]/gu, "").slice(0, 8)}.service`;
    return directory.startsWith(`${FLEETS_DIRECTORY}/`) ? `fleet-console-${directory.slice(FLEETS_DIRECTORY.length + 1)}.service` : "fleet-console.service";
  }
  /** The start file names the Desktop that installed the runtime, whether or not its Console runs. */
  protected override installedHere(runtime: string): string {
    return `grep -qF '${DESKTOP_OWNER_ID_ENV}="${this.options.ownerId}"' "${runtime}/start-console.sh" 2>/dev/null`;
  }

  // ── the person's choices ─────────────────────────────────────────────────────

  /** Starts the Console after a server restart through the account's own systemd, without sudo. */
  async setAutostart(key: string, on: boolean): Promise<boolean | null> {
    const record = this.record(key);
    const unit = this.unit(record);
    const result = await this.ssh.sh(record.distro, record.user, on ? `
command -v systemctl >/dev/null 2>&1 && command -v loginctl >/dev/null 2>&1 || { echo autostart=unavailable; exit 0; }
export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
${this.foreignUnit(unit)} && { echo autostart=unavailable; exit 0; }
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/${unit}" <<'FLEET_UNIT'
${UNIT_MARK}
[Unit]
Description=Fleet Console

[Service]
ExecStart=${this.launcher(record)}
TimeoutStopSec=30

[Install]
WantedBy=default.target
FLEET_UNIT
loginctl enable-linger >/dev/null 2>&1 </dev/null
if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ] && systemctl --user daemon-reload 2>/dev/null && systemctl --user enable "${unit}" >/dev/null 2>&1; then echo autostart=on
else rm -f "$HOME/.config/systemd/user/${unit}"; echo autostart=unavailable; fi
` : this.disableAutostart(unit), 30_000);
    const state = fields(result.stdout).get("autostart");
    if (result.code !== 0 || state === undefined) throw new Error("ssh_autostart_failed");
    const value = state === "on" ? true : state === "off" ? false : null;
    this.records = this.records.map((entry) => entry.id === key ? { ...entry, autostart: value } as SshConsoleRecord : entry);
    this.save();
    return value;
  }
  /** The start-up unit follows the Console. The one from before is removed only while it names the directory that moved. */
  protected override async relocated(record: WslConsoleRecord, from: string): Promise<void> {
    if (this.autostart(record.id) === true) await this.setAutostart(record.id, true);
    const unit = this.unit(record, from);
    if (unit === this.unit(record)) return;
    const removed = await this.ssh.sh(record.distro, record.user, `
if grep -qxF 'ExecStart=${record.home}/${from}/desktop/runtime/start-console.sh' "$HOME/.config/systemd/user/${unit}" 2>/dev/null; then
${this.disableAutostart(unit)}
fi
:
`, 30_000);
    if (removed.code !== 0) throw new Error("ssh_unit_move_failed");
  }
  /**
   * True when the account already has a unit of this name that Desktop did not write, wherever systemd finds it. A person
   * who runs a Console as a service would pick the same name, so theirs is neither replaced nor disabled.
   */
  private foreignUnit(unit: string): string {
    const file = `"$HOME/.config/systemd/user/${unit}"`;
    return `{ if [ -e ${file} ] || [ -L ${file} ]; then [ -L ${file} ] || ! grep -qxF '${UNIT_MARK}' ${file}; else [ -n "$(systemctl --user show -p FragmentPath --value "${unit}" 2>/dev/null)" ]; fi; }`;
  }
  /** Lingering stays as it is: the account may use it for something else. */
  private disableAutostart(unit: string): string {
    return `
export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if ${this.foreignUnit(unit)}; then echo autostart=unavailable; else
if command -v systemctl >/dev/null 2>&1; then systemctl --user disable "${unit}" >/dev/null 2>&1; fi
rm -f "$HOME/.config/systemd/user/${unit}"
if command -v systemctl >/dev/null 2>&1; then systemctl --user daemon-reload >/dev/null 2>&1; fi
echo autostart=off
fi
`;
  }

  /** Only the list forgets the server. Its Console keeps running there. */
  override async remove(key: string): Promise<boolean> {
    if (this.quitting || this.busy.has(key) || !this.records.some((record) => record.id === key)) return false;
    this.forget(key);
    return true;
  }

  /** Stops the Console and deletes what Desktop installed on the server. The Console's data stays. */
  async uninstall(key: string): Promise<void> {
    const record = this.record(key);
    await this.exclusive(record, "stopping", async () => {
      await this.ssh.open(record.distro);
      await this.stopLocked(record);
      const { runtime, fleet } = this.layout(record);
      if (!runtime.startsWith(`${record.home}/`) || !runtime.endsWith("/desktop/runtime")) throw this.fail(record, "stop");
      // Every directory between the home and the runtime: nothing is deleted through a link.
      const parents = fleet.slice(record.home.length + 1).split("/").map((_, index, all) => `[ ! -L "${record.home}/${all.slice(0, index + 1).join("/")}" ]`).join(" && ");
      const removed = await this.ssh.sh(record.distro, record.user, `
${this.disableAutostart(this.unit(record))}
${parents} && [ ! -L "${fleet}/desktop" ] && [ ! -L "${runtime}" ] || exit 3
rm -rf "${runtime}"
rmdir "${fleet}/desktop" 2>/dev/null
[ ! -e "${runtime}" ] && echo removed=1
`, 120_000);
      if (!fields(removed.stdout).has("removed")) { this.options.log.error(`ssh uninstall ${record.distro}: ${removed.stderr.slice(-400)}`); throw this.fail(record, "stop"); }
    });
    this.forget(key);
  }

  protected override forget(key: string): void {
    const record = this.records.find((entry) => entry.id === key);
    if (!record) return;
    this.keys.delete(key);
    this.open.delete(key);
    super.forget(key);
    this.ssh.drop(record.distro);
  }

  /** Quit closes the connections and nothing else: work on the server goes on. */
  override async stopAll(): Promise<void> {
    this.beginQuit();
    // An update that already stopped the Console finishes first, or the server would be left without one.
    await Promise.allSettled([...this.inFlight.values()].map((work) => Promise.race([work, new Promise((resolve) => setTimeout(resolve, this.options.quitWaitMs ?? 15_000).unref?.())])));
    this.ssh.dropAll();
  }
  override async recoverFromFailedQuit(): Promise<void> {
    await super.recoverFromFailedQuit();
    this.connectAll();
  }

  /** After a sleep or a network change, half-open connections are replaced at once instead of timing out. */
  wake(): void { if (!this.quitting) this.ssh.reconnectAll(); }
  /** The person asked. An install or update under way keeps the connection it is using. */
  async reconnect(key: string): Promise<void> {
    const { distro } = this.record(key);
    if (!this.quitting && !this.busy.has(key)) await this.ssh.reconnect(distro);
  }

  /** Whether a registry file holds any server, so Desktop can skip everything here when none was added. */
  static hasServers(registryFile: string): boolean {
    try { return (JSON.parse(fs.readFileSync(registryFile, "utf8")) as { readonly consoles?: readonly unknown[] }).consoles?.length !== 0; } catch { return false; }
  }
}

/** What the person runs to register their key. Windows ships no `ssh-copy-id`, so it sends the public key by hand. */
function copyKeyCommand(address: string, platform: NodeJS.Platform = process.platform): string {
  const target = commandTarget(address);
  return platform === "win32"
    ? `type $env:USERPROFILE\\.ssh\\id_ed25519.pub | ssh ${target} "mkdir -p .ssh && cat >> .ssh/authorized_keys"`
    : `ssh-copy-id ${target}`;
}
function signInCommand(address: string): string { return `ssh ${commandTarget(address)}`; }
/** The address was parsed to letters, digits and `._-:[]%`, so it needs no quoting. */
function commandTarget(address: string): string {
  const target = parseSshDestination(address);
  return target ? `${target.port === null ? "" : `-p ${target.port} `}${target.user === null ? "" : `${target.user}@`}${target.host}` : address;
}

