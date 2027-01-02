import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SshConsoleManager, type SshConsoleManagerOptions } from "../src/ssh-console-manager.js";
import { classifySshFailure, createSshHost, parseSshDestination, readSshConfigHosts, type SshHost } from "../src/ssh-host.js";

const FINGERPRINT_KEY = Buffer.from("first key").toString("base64");
const FINGERPRINT = "SHA256:3Tj+h/pSEZKJ9KAuQB24B2ANv+h9cgs15tCv9zQ6has";

/**
 * Runs the remote command in a local `sh` whose HOME is the "server". `stat`, `uname` and `getconf` answer as Linux
 * does, so the same scripts run on a developer's Mac.
 */
function fakeServer(root: string): { readonly ssh: string; readonly home: string; readonly calls: () => string[]; readonly say: (name: string, value: string | null) => void } {
  const home = path.join(root, "server");
  const bin = path.join(root, "bin");
  const answers = path.join(root, "answers");
  for (const directory of [home, bin, answers]) fs.mkdirSync(directory, { mode: 0o700 });
  const script = (name: string, body: string): string => { const file = path.join(bin, name); fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return file; };
  script("uname", `case "$1" in -m) echo x86_64;; *) cat "${answers}/system" 2>/dev/null || echo Linux;; esac`);
  script("getconf", `echo "glibc 2.39"`);
  script("systemctl", `[ -f "${answers}/systemd" ]`);
  script("loginctl", `[ -f "${answers}/systemd" ] && echo yes`);
  if (process.platform === "darwin") script("stat", `[ "$1" = -c ] && exec /usr/bin/stat -f %Lp "$3"; exec /usr/bin/stat "$@"`);
  const ssh = script("ssh", `
echo "$*" >> "${root}/calls"
for argument; do case "$argument" in UserKnownHostsFile=*) file=\${argument#*=}; file=\${file#\\"}; file=\${file%\\"}
  echo "server ssh-ed25519 $(cat "${answers}/key" 2>/dev/null || echo ${FINGERPRINT_KEY})" > "$file"; exit 255;; esac; done
[ -f "${answers}/refusal" ] && { cat "${answers}/refusal" >&2; exit 255; }
if [ "$1" = -G ]; then echo "userknownhostsfile ${root}/known_hosts"; exit 0; fi
while [ "$1" != -- ]; do shift; done; shift 2
cd "${home}" && HOME="${home}" PATH="${bin}:$PATH" exec sh -c "$*"`);
  return {
    ssh, home,
    calls: () => fs.existsSync(path.join(root, "calls")) ? fs.readFileSync(path.join(root, "calls"), "utf8").trim().split("\n") : [],
    say: (name, value) => value === null ? fs.rmSync(path.join(answers, name), { force: true }) : fs.writeFileSync(path.join(answers, name), value),
  };
}

describe("SSH destinations", () => {
  it("reads what a person types or pastes, and nothing that ssh would take for an option", () => {
    expect(parseSshDestination(" ssh dev@build-box:2222 ")).toEqual({ address: "dev@build-box:2222", host: "build-box", user: "dev", port: 2222 });
    expect(parseSshDestination("ssh://dev@[fe80::1%en0]:22/")).toMatchObject({ host: "fe80::1%en0", user: "dev", port: 22 });
    for (const input of ["-oProxyCommand=calc", "dev@-oProxyCommand=calc", "-l@host", "host;id", "$(id)", "a b", "host:70000", "fleet://join?code=x", ""]) expect(parseSshDestination(input)).toBeNull();
  });

  it("lists named servers from the ssh config and its includes, without patterns or code hosts", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ssh-config-"));
    try {
      fs.mkdirSync(path.join(home, ".ssh", "more"), { recursive: true });
      fs.writeFileSync(path.join(home, ".ssh", "config"), "Include more/*\nHost build-box *.internal\n  HostName 10.0.0.7\n  User dev\nHost github.com\n  User git\nMatch host x\n  User nobody\nHost *\n  User everyone\n");
      fs.writeFileSync(path.join(home, ".ssh", "more", "a"), "Host gpu\n");
      expect(readSshConfigHosts(home)).toEqual([{ address: "gpu", detail: null }, { address: "build-box", detail: "dev@10.0.0.7" }]);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  it("tells a sign-in the person must fix from a server that may come back", () => {
    expect(classifySshFailure("dev@host: Permission denied (publickey,password).")).toBe("auth");
    expect(classifySshFailure("@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.")).toBe("host-changed");
    expect(classifySshFailure("No ED25519 host key is known for host and you have requested strict checking.\nHost key verification failed.")).toBe("host-unknown");
    expect(classifySshFailure("ssh: connect to host host port 22: Connection refused")).toBe("unreachable");
  });
});

describe.skipIf(process.platform === "win32")("SSH Consoles", () => {
  let root: string;
  let server: ReturnType<typeof fakeServer>;
  let host: SshHost;
  let manager: SshConsoleManager;
  let requests: { readonly method: string; readonly path: string; readonly key: boolean }[];
  /** What the Console on the server answers to a request without its token. */
  let openStatus: number;
  const registryFile = (): string => path.join(root, "ssh-consoles.json");
  /** The lock of the Console that runs, wherever it was moved. */
  const heldLock = (): string => [slot(), path.join(server.home, ".fleet/fleets/11111111-1111-4111-8111-111111111111/console")].map((place) => path.join(place, "console.lock")).find((file) => fs.existsSync(file)) ?? path.join(slot(), "console.lock");
  const currentToken = (): string | null => { try { return (JSON.parse(fs.readFileSync(heldLock(), "utf8")) as { token: string }).token; } catch { return null; } };
  let directory: string;
  const slot = (): string => path.join(server.home, directory, "console");
  const runtime = (): string => path.join(server.home, directory, "desktop", "runtime");

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ssh-")));
    server = fakeServer(root);
    openStatus = 401;
    directory = ".fleet-test";
    requests = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      const key = new Headers(init?.headers).get("authorization") === `Bearer ${currentToken()}`;
      const method = init?.method ?? "GET";
      requests.push({ method, path: new URL(String(url)).pathname, key });
      if (!key) return new Response("{}", { status: openStatus });
      if (method === "POST") { fs.rmSync(heldLock(), { force: true }); return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 }); }
      return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
    }));
    host = createSshHost({ ssh: server.ssh, targets: () => manager?.addresses() ?? [] });
    fs.writeFileSync(registryFile(), JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "build-box", user: "dev", uid: 1000, home: server.home, arch: "x64" }] }));
    manager = makeManager();
  });
  afterEach(() => { host.dropAll(); vi.unstubAllGlobals(); fs.rmSync(root, { recursive: true, force: true }); });

  function makeManager(options: Partial<SshConsoleManagerOptions> = {}): SshConsoleManager {
    return new SshConsoleManager({
      host, ownerId: "this-desktop", registryFile: registryFile(), cacheDirectory: root, fleetDirectory: ".fleet-test", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-core", nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }), consoleTarball: async () => "", bundle: async () => "",
      log: { info: console.log, error: console.log }, stopTimeoutMs: 5_000, quitWaitMs: 200, ...options,
    });
  }
  function publish(token = "secret"): void {
    fs.mkdirSync(slot(), { recursive: true, mode: 0o700 });
    fs.mkdirSync(runtime(), { recursive: true });
    fs.writeFileSync(path.join(slot(), "console.lock"), JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 45678, endpoint: "http://127.0.0.1:45678/", startedAt: Date.now(), token, version: "1.2.3", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 } }), { mode: 0o600 });
    fs.writeFileSync(path.join(slot(), "history.json"), "{}");
  }

  it("signs in with keys alone, to a known server, and passes the address behind the options", async () => {
    await expect(host.sh("dev@build-box:2222", null, "echo out; echo err >&2; exit 3")).resolves.toEqual({ code: 3, stdout: "out\n", stderr: "err\n" });
    await expect(host.sh("dev@build-box:2222", null, "cat; echo next")).resolves.toMatchObject({ code: 0, stdout: "next\n" });
    expect(server.calls()).toHaveLength(1);
    expect(server.calls()[0]).toContain("BatchMode=yes");
    expect(server.calls()[0]).toContain("StrictHostKeyChecking=yes");
    expect(server.calls()[0]).toMatch(/-p 2222 -l dev -- build-box sh$/u);
  });

  it("reaches a development server on its own port, but never on one this computer already answers at", async () => {
    await host.open("build-box");
    for (const address of ["127.0.0.1", "::1"]) {
      const own = net.createServer().listen(0, address);
      await new Promise((resolve) => own.once("listening", resolve));
      const { port } = own.address() as net.AddressInfo;
      const taken = await host.openPort("build-box", port);
      expect(taken.fresh).toBe(true);
      expect(taken.port).not.toBe(port);
      await new Promise((resolve) => own.close(resolve));
      // An open tab keeps the address it has, and that address keeps leading to the same server.
      await expect(host.openPort("build-box", port)).resolves.toEqual({ port: taken.port, remote: port, fresh: false });
      await expect(host.openPort("build-box", taken.port)).resolves.toEqual({ port: taken.port, remote: port, fresh: false });
      host.closePorts("build-box");
      await expect(host.openPort("build-box", taken.port)).resolves.toEqual({ port: taken.port, remote: port, fresh: true });
      host.closePorts("build-box");
    }
    const free = await host.openPort("build-box", 20_000 + Math.floor(Math.random() * 20_000));
    expect(server.calls().at(-1)).toContain(`-L 127.0.0.1:${free.port}:localhost:${free.port} -L [::1]:${free.port}:localhost:${free.port} `);
  });

  it("trusts an unknown server only while it shows the fingerprint the person compared", async () => {
    server.say("refusal", "Host key verification failed.\n");
    const job = manager.connect("new-box");
    expect(job.result).toBeNull();
    await vi.waitFor(() => expect(manager.job("new-box")?.result).not.toBeNull());
    expect(manager.job("new-box")!.result).toMatchObject({ ok: false, failure: { reason: "host-unknown", fingerprint: FINGERPRINT } });
    server.say("refusal", null);
    await expect(manager.hostKey("new-box")).resolves.toMatchObject({ fingerprint: FINGERPRINT });
    server.say("key", Buffer.from("another key").toString("base64"));
    await expect(manager.trust("new-box", FINGERPRINT)).rejects.toThrow("ssh_host_changed");
    expect(fs.existsSync(path.join(root, "known_hosts"))).toBe(false);
    server.say("key", null);
    await manager.trust("new-box", FINGERPRINT);
    expect(fs.readFileSync(path.join(root, "known_hosts"), "utf8")).toContain(FINGERPRINT_KEY);
    expect(manager.registered()).toEqual(["build-box"]);
  });

  it("writes nothing to a server it cannot run on, and does not keep it in the list", async () => {
    server.say("system", "Darwin\n");
    manager.connect("mac-mini");
    await vi.waitFor(() => expect(manager.job("mac-mini")?.result).toMatchObject({ ok: false, failure: { reason: "os" } }), 10_000);
    expect(fs.readdirSync(server.home)).toEqual([]);
    expect(manager.registered()).toEqual(["build-box"]);
  });

  it("never writes over a list it could not read, and takes it back once it reads", async () => {
    const list = fs.readFileSync(registryFile(), "utf8");
    const add = async (address: string): Promise<void> => {
      publish();
      manager.connect(address);
      await vi.waitFor(() => expect(manager.job(address)?.result).toMatchObject({ ok: true }), 10_000);
    };
    const addresses = (): string[] => (JSON.parse(fs.readFileSync(registryFile(), "utf8")) as { consoles: { distro: string }[] }).consoles.map((record) => record.distro);

    fs.writeFileSync(registryFile(), list.slice(0, 40));
    manager = makeManager();
    expect(manager.registered()).toEqual([]);
    fs.writeFileSync(registryFile(), list);
    await add("gpu");
    expect(addresses()).toEqual(["build-box", "gpu"]);
    expect(manager.registered()).toEqual(["build-box", "gpu"]);
    await vi.waitFor(() => expect(host.isOpen("build-box")).toBe(true), 10_000);

    fs.writeFileSync(registryFile(), list.slice(0, 40));
    manager = makeManager();
    await add("gpu");
    expect(addresses()).toEqual(["gpu"]);
    const [kept] = fs.readdirSync(root).filter((name) => name.startsWith("ssh-consoles.json.unreadable-"));
    expect(fs.readFileSync(path.join(root, kept!), "utf8")).toBe(list.slice(0, 40));
  });

  it("keeps the server's Console running through Quit and removal, and never reads a lost connection as stopped", async () => {
    publish();
    await host.open("build-box");
    const [view] = await manager.list();
    expect(view).toMatchObject({ management: "this-desktop", lifecycle: "running", identityProven: true });
    expect(manager.localKeyOf(view!)).toBe("secret");
    await expect(manager.managedBrowserLookup()).resolves.toMatchObject([{ kind: "proven", connection: { key: "ssh:one", accessPath: "ssh" } }]);

    server.say("refusal", "ssh: connect to host build-box port 22: Connection refused\n");
    host.dropAll();
    await expect(host.open("build-box")).rejects.toThrow("ssh_unreachable");
    expect((await manager.list())[0]!.lifecycle).not.toBe("stopped");
    server.say("refusal", null);

    await manager.stopAll();
    manager = makeManager();
    await expect(manager.remove("one")).resolves.toBe(true);
    expect(manager.registered()).toEqual([]);
    expect(requests.filter((request) => request.method === "POST")).toEqual([]);
    expect(fs.existsSync(path.join(slot(), "console.lock"))).toBe(true);
  });

  it("connects again at once when the person asks, even after a refusal it does not retry on its own", async () => {
    publish();
    server.say("refusal", "dev@build-box: Permission denied (publickey).\n");
    await expect(manager.reconnect("one")).rejects.toThrow("ssh_auth");
    host.keep("build-box");
    server.say("refusal", null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.isOpen("build-box")).toBe(false);
    await manager.reconnect("one");
    expect(host.isOpen("build-box")).toBe(true);
    expect((await manager.list())[0]).toMatchObject({ lifecycle: "running", identityProven: true });
  });

  it("stops the Console and deletes only what Desktop installed when it is uninstalled", async () => {
    publish();
    fs.writeFileSync(path.join(runtime(), "start-console.sh"), "");
    await manager.uninstall("one");
    expect(requests.filter((request) => request.method === "POST")).toEqual([{ method: "POST", path: "/api/v1/lifecycle/stop", key: true }]);
    expect(fs.existsSync(runtime())).toBe(false);
    expect(fs.existsSync(path.join(slot(), "history.json"))).toBe(true);
    expect(manager.registered()).toEqual([]);
  });

  it("writes and removes its own start-up unit, and leaves one of the same name that is not its own", async () => {
    const units = path.join(server.home, ".config", "systemd", "user");
    server.say("systemd", "");
    await expect(manager.setAutostart("one", true)).resolves.toBe(true);
    const [name] = fs.readdirSync(units);
    await expect(manager.setAutostart("one", false)).resolves.toBe(false);
    expect(fs.readdirSync(units)).toEqual([]);

    fs.writeFileSync(path.join(units, name!), "[Service]\nExecStart=/usr/bin/true\n");
    await expect(manager.setAutostart("one", true)).resolves.toBeNull();
    await expect(manager.setAutostart("one", false)).resolves.toBeNull();
    publish();
    await manager.uninstall("one");
    expect(fs.readFileSync(path.join(units, name!), "utf8")).toBe("[Service]\nExecStart=/usr/bin/true\n");
  });

  /** Runs one job to its end, answering its question about data that is already there. */
  async function add(address: string, answer: boolean | null = null): Promise<unknown> {
    manager.connect(address);
    if (answer !== null) {
      await vi.waitFor(() => expect(manager.job(address)).toMatchObject({ step: "choose", result: null }), 10_000);
      expect(manager.answer(address, answer)).toBe(true);
    }
    await vi.waitFor(() => expect(manager.job(address)?.result).not.toBeNull(), 10_000);
    const { result } = manager.job(address)!;
    manager.forgetJob(address);
    return result;
  }

  it("asks once about data that is already on the server, and starting fresh leaves that data alone", async () => {
    const fleet = "11111111-1111-4111-8111-111111111111";
    const units = path.join(server.home, ".config", "systemd", "user");
    const theirs = path.join(server.home, ".fleet", "console", "commodore", "theirs", "state.json");
    server.say("systemd", "");
    fs.mkdirSync(path.dirname(theirs), { recursive: true });
    fs.writeFileSync(theirs, "theirs");
    directory = `.fleet/fleets/${fleet}`;
    manager = makeManager({ fleetDirectory: ".fleet", isolatedData: false, newDirectory: () => directory });
    manager.connect("gpu");
    await vi.waitFor(() => expect(manager.job("gpu")).toMatchObject({ step: "choose", data: { inUse: false, choice: null } }), 10_000);
    expect(manager.registered()).toEqual(["build-box"]);
    // The install itself is not what this is about: the fleet's own Console is up by the time it is looked for.
    publish();
    manager.answer("gpu", false);
    await vi.waitFor(() => expect(manager.job("gpu")?.result).toMatchObject({ ok: true, autostart: true }), 10_000);
    const stored = JSON.parse(fs.readFileSync(registryFile(), "utf8")) as { consoles: { id: string }[] };
    expect(stored).toMatchObject({ consoles: [{ distro: "build-box", directory: ".fleet" }, { distro: "gpu", directory }] });
    expect(fs.readdirSync(units)).toEqual([`fleet-console-${fleet}.service`]);
    expect(fs.readFileSync(path.join(units, `fleet-console-${fleet}.service`), "utf8")).toContain(`ExecStart=${runtime()}/start-console.sh`);
    expect(fs.readFileSync(theirs, "utf8")).toBe("theirs");

    await manager.remove(stored.consoles[1]!.id);
    await expect(add("gpu")).resolves.toMatchObject({ ok: true });
  });

  /** A Console of this Desktop in the shared directory, in use, whose move the test can hold, refuse and undo. */
  const MOVED = ".fleet/fleets/11111111-1111-4111-8111-111111111111";
  const at = (place: string, ...rest: string[]): string => path.join(server.home, place, ...rest);
  const stored = (): Record<string, unknown> => (JSON.parse(fs.readFileSync(registryFile(), "utf8")) as { consoles: Record<string, unknown>[] }).consoles[0]!;
  function inUse(options: Partial<SshConsoleManagerOptions> = {}): string {
    // The runtime's Node stands in for the Console too: it takes the lock where it is told its data is.
    const node = at(".fleet", "desktop", "runtime", "node", "bin", "node");
    const cli = at(".fleet", "desktop", "runtime", "console", "latest", "node_modules", "@dotobokuri", "fleet-core", "dist", "cli.mjs");
    const lock = JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 45678, endpoint: "http://127.0.0.1:45678/", startedAt: 1, token: "secret", version: "1.2.3", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 } });
    for (const file of [node, cli]) fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(cli, "");
    fs.writeFileSync(node, `#!/bin/sh
case "$1" in -v) echo v24.0.0; exit;; -p) echo 1.2.3; exit;; --no-warnings) while [ -e "${root}/hold" ]; do /bin/sleep 0.05; done; exec "${process.execPath}" "$@";; esac
case "$FLEET_CONSOLE_DATA_DIR" in *fleets*) [ ! -e "${root}/refuse" ] || exit 1;; esac
umask 077; printf %s '${lock}' > "$FLEET_CONSOLE_DATA_DIR/console.lock"
`, { mode: 0o755 });
    // `setsid` and `timeout` are Linux's, and so is the /proc entry a start waits for between sleeps.
    for (const [name, body] of [["setsid", '[ "$1" = -w ] && exit 0\nexec "$@"'], ["timeout", 'shift\nexec "$@"'], ["sleep", ":"]] as const) fs.writeFileSync(path.join(root, "bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    server.say("systemd", "");
    directory = ".fleet";
    fs.writeFileSync(at(".fleet", "desktop", "runtime", "start-console.sh"), 'FLEET_CONSOLE_OWNER_ID="this-desktop"\n');
    publish();
    fs.chmodSync(slot(), 0o700);
    const original = JSON.stringify({ at: at(".fleet", "console", "x") });
    fs.writeFileSync(at(".fleet", "console", "state.json"), original);
    manager = makeManager({ fleetDirectory: ".fleet", isolatedData: true, newDirectory: () => MOVED, startTimeoutMs: 1_500, ...options });
    return original;
  }

  it("moves a Console already in use when the person chooses to, and runs it where it was when that fails", async () => {
    const units = path.join(server.home, ".config", "systemd", "user");
    const original = inUse();
    fs.writeFileSync(path.join(root, "refuse"), "");

    await expect(add("build-box", true)).resolves.toMatchObject({ ok: false, failure: { reason: "move" } });
    expect((await manager.list())[0]).toMatchObject({ lifecycle: "running", failure: null });
    expect(stored()).toMatchObject({ directory: ".fleet" });
    expect(stored()).not.toHaveProperty("moving");
    expect(fs.readFileSync(at(".fleet", "console", "state.json"), "utf8")).toBe(original);

    fs.rmSync(path.join(root, "refuse"));
    await expect(add("build-box", true)).resolves.toMatchObject({ ok: true });
    expect(stored()).toMatchObject({ directory: MOVED });
    expect(stored()).not.toHaveProperty("movedFrom");
    expect(fs.existsSync(at(".fleet", "console"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(at(MOVED, "console", "state.json"), "utf8"))).toEqual({ at: at(MOVED, "console", "x") });
    expect(fs.readdirSync(at(MOVED)).sort()).toEqual(["console", "desktop"]);
    expect(fs.existsSync(units)).toBe(false);
    // Once is all: the next time nothing is asked.
    await expect(add("build-box")).resolves.toMatchObject({ ok: true });
  }, 20_000);

  it("joins a move that outlived the connection, and undoes one only after it has ended", async () => {
    const original = inUse({ moveUnansweredMs: 100 });
    const hold = path.join(root, "hold");
    fs.writeFileSync(hold, "");
    manager.connect("build-box");
    await vi.waitFor(() => expect(manager.job("build-box")?.step).toBe("choose"), 10_000);
    manager.answer("build-box", true);
    await vi.waitFor(() => expect(fs.existsSync(at(MOVED, ".relocation.pid"))).toBe(true), 10_000);
    server.say("refusal", "ssh: connect to host build-box port 22: Connection refused\n");
    host.dropAll();
    await vi.waitFor(() => expect(manager.job("build-box")?.result).toMatchObject({ ok: false }), 10_000);
    // Nothing is taken back while it is unknown how far it is.
    expect(stored()).toMatchObject({ directory: ".fleet", moving: "data" });
    expect(fs.existsSync(at(MOVED, ".relocation.pid"))).toBe(true);
    server.say("refusal", null);

    // Undoing meets the forward run still at work: its answer is not taken for the undo's own.
    const undo = (manager as unknown as { undoRelocation(record: unknown): Promise<boolean> }).undoRelocation.bind(manager);
    const undone = undo(stored());
    setTimeout(() => fs.rmSync(hold), 700);
    await expect(undone).resolves.toBe(true);
    expect(stored()).toMatchObject({ directory: ".fleet" });
    expect(fs.readFileSync(at(".fleet", "console", "state.json"), "utf8")).toBe(original);
    expect(fs.existsSync(at(MOVED, "console"))).toBe(false);

    // Cut off again, and this time the next start finishes it.
    fs.writeFileSync(hold, "");
    await expect(manager.start("one")).resolves.toMatch(/^http:/u);
    manager.forgetJob("build-box");
    manager.connect("build-box");
    await vi.waitFor(() => expect(manager.job("build-box")?.step).toBe("choose"), 10_000);
    manager.answer("build-box", true);
    await vi.waitFor(() => expect(fs.existsSync(at(MOVED, ".relocation.pid"))).toBe(true), 10_000);
    server.say("refusal", "ssh: connect to host build-box port 22: Connection refused\n");
    host.dropAll();
    await vi.waitFor(() => expect(manager.job("build-box")?.result).toMatchObject({ ok: false }), 10_000);
    fs.rmSync(hold);
    server.say("refusal", null);
    await expect(manager.start("one")).resolves.toMatch(/^http:/u);
    expect(stored()).toMatchObject({ directory: MOVED });
    expect(stored()).not.toHaveProperty("moving");
    expect(JSON.parse(fs.readFileSync(at(MOVED, "console", "state.json"), "utf8"))).toEqual({ at: at(MOVED, "console", "x") });
  }, 40_000);

  it("settles a move whose Console already runs, so the server starts it from its new place", async () => {
    const units = path.join(server.home, ".config", "systemd", "user");
    inUse();
    await manager.setAutostart("one", true);
    fs.mkdirSync(at(MOVED), { recursive: true });
    fs.renameSync(at(".fleet", "console"), at(MOVED, "console"));
    fs.renameSync(at(".fleet", "desktop"), at(MOVED, "desktop"));
    fs.writeFileSync(at(MOVED, ".relocation.json"), "{}");
    fs.writeFileSync(registryFile(), JSON.stringify({ v: 1, consoles: [{ ...stored(), directory: MOVED, movedFrom: ".fleet", moving: "data" }] }));
    manager = makeManager({ fleetDirectory: ".fleet", isolatedData: false, newDirectory: () => MOVED });
    await expect(manager.start("one")).resolves.toMatch(/^http:/u);
    expect(fs.readdirSync(units)).toContain("fleet-console-11111111-1111-4111-8111-111111111111.service");
    expect(stored()).not.toHaveProperty("movedFrom");
    expect(stored()).not.toHaveProperty("moving");
    expect(fs.existsSync(at(MOVED, ".relocation.json"))).toBe(false);
  });

  it("deletes nothing through a link that leads out of the Fleet directory", async () => {
    const elsewhere = path.join(server.home, "work");
    fs.mkdirSync(path.join(elsewhere, "runtime"), { recursive: true });
    fs.mkdirSync(path.join(server.home, ".fleet-test"));
    fs.symlinkSync(elsewhere, path.join(server.home, ".fleet-test", "desktop"));
    await expect(manager.uninstall("one")).rejects.toThrow();
    expect(fs.existsSync(path.join(elsewhere, "runtime"))).toBe(true);
    expect(manager.registered()).toEqual(["build-box"]);
  });

  it("connects only to a Console that turns away a request without its token, found running or just started", async () => {
    publish();
    openStatus = 200;
    await host.open("build-box");
    const [open] = await manager.list();
    expect(open).toMatchObject({ management: "this-desktop", origin: null, failure: "start" });
    expect(manager.localKeyOf(open!)).toBeNull();
    await expect(manager.managedBrowserLookup()).resolves.toEqual([]);
    await expect(manager.start("one")).rejects.toThrow();
    expect(requests.at(-1)).toMatchObject({ method: "POST", path: "/api/v1/lifecycle/stop", key: true });

    publish("next");
    openStatus = 401;
    await expect(manager.start("one")).resolves.toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    const [closed] = await manager.list();
    expect(manager.localKeyOf(closed!)).toBe("next");
    // The proof is asked once for each token, not on every look.
    const asked = requests.filter((request) => !request.key).length;
    await manager.list();
    expect(requests.filter((request) => !request.key)).toHaveLength(asked);
  });
});
