import fs from "node:fs";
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
  const currentToken = (): string | null => { try { return (JSON.parse(fs.readFileSync(path.join(slot(), "console.lock"), "utf8")) as { token: string }).token; } catch { return null; } };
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
      if (method === "POST") { fs.rmSync(path.join(slot(), "console.lock"), { force: true }); return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 }); }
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
      log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 5_000, quitWaitMs: 200, ...options,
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

  it("adds a server in this fleet's own directory, and finds the data of an earlier registration again", async () => {
    const units = path.join(server.home, ".config", "systemd", "user");
    const add = async (address: string): Promise<unknown> => {
      manager.connect(address);
      await vi.waitFor(() => expect(manager.job(address)?.result).not.toBeNull(), 10_000);
      const result = manager.job(address)!.result;
      manager.forgetJob(address);
      return result;
    };
    const stored = (address: string): unknown => (JSON.parse(fs.readFileSync(registryFile(), "utf8")) as { consoles: { distro: string }[] }).consoles.find((entry) => entry.distro === address);
    const installedBy = (owner: string): void => {
      fs.mkdirSync(path.join(server.home, ".fleet", "desktop", "runtime"), { recursive: true });
      fs.writeFileSync(path.join(server.home, ".fleet", "desktop", "runtime", "start-console.sh"), `FLEET_CONSOLE_OWNER_ID="${owner}"\n`);
    };
    server.say("systemd", "");
    let fleet = "11111111-1111-4111-8111-111111111111";
    const options = { fleetDirectory: ".fleet", isolatedData: false, newDirectory: () => `.fleet/fleets/${fleet}` };

    // Another Desktop's installation in the shared directory is not this fleet's.
    installedBy("another-desktop");
    directory = options.newDirectory();
    publish();
    manager = makeManager(options);
    await expect(add("gpu")).resolves.toMatchObject({ ok: true, autostart: true });
    expect(stored("gpu")).toMatchObject({ directory });
    expect(fs.readdirSync(units)).toEqual([`fleet-console-${fleet}.service`]);
    expect(fs.readFileSync(path.join(units, `fleet-console-${fleet}.service`), "utf8")).toContain(`ExecStart=${runtime()}/start-console.sh`);

    // Uninstalled and added again, it goes back to its data even if the fleet's id has changed since.
    await manager.uninstall((stored("gpu") as { id: string }).id);
    expect(fs.existsSync(path.join(server.home, ".fleet", "desktop", "runtime", "start-console.sh"))).toBe(true);
    fleet = "22222222-2222-4222-8222-222222222222";
    publish();
    manager = makeManager(options);
    await expect(add("gpu")).resolves.toMatchObject({ ok: true });
    expect(stored("gpu")).toMatchObject({ directory });

    // One this Desktop installed in the shared directory and forgot before it remembered places.
    installedBy("this-desktop");
    directory = ".fleet";
    publish();
    manager = makeManager({ ...options, isolatedData: true });
    await expect(add("old-box")).resolves.toMatchObject({ ok: true });
    expect(stored("old-box")).toMatchObject({ directory: ".fleet" });
    expect(stored("build-box")).toMatchObject({ directory: ".fleet" });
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
