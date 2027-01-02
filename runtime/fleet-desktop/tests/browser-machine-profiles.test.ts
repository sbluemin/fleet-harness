import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBrowserHistoryStorage } from "../src/browser-history.js";
import { alignMachine, createBrowserMachineProfiles } from "../src/browser-machine-profiles.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const HOME = { key: "home" };
const SSH = { key: `ssh:${A}` };
const WSL = { key: `wsl:${B}` };

describe("browser profiles of machines", () => {
  let base: string;
  let root: string;
  const seed = (name: string): string => {
    const directory = path.join(root, name);
    fs.mkdirSync(path.join(directory, "Network"), { recursive: true });
    fs.writeFileSync(path.join(directory, "Network", "Cookies"), name);
    return directory;
  };
  beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-machine-profiles-")); root = path.join(base, "browser-profiles"); fs.mkdirSync(root); });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it("opens this computer's storage for every machine, keeps only what this computer keeps, and lets no machine name or erase a profile", () => {
    const profiles = createBrowserMachineProfiles(root);
    // An older Core that was set to keep sign-ins still follows this computer, which has not said so.
    const own = profiles.forPartition(SSH, "p", "default");
    expect(own).toEqual({ memory: expect.stringContaining(SSH.key) });
    expect(profiles.forHistory(SSH, "default")).toBeNull();
    // While nothing is kept, everyone is in one temporary session, whoever opened it. This computer can start another.
    expect(profiles.forPartition(WSL, "p", null)).toEqual(own);
    expect(profiles.forPartition(HOME, "temporary", null)).toEqual(own);
    expect(profiles.forPartition(HOME, "temporary", null)).toEqual(own);
    expect(profiles.forPartition(HOME, "another", null)).toEqual({ memory: "another" });
    expect(profiles.forPartition(WSL, "p2", null)).toEqual({ memory: "another" });
    profiles.follow(true);
    expect(profiles.forPartition(HOME, "p", "default")).toEqual({ profile: "default" });
    // Tabs already open stay together; the next browser follows.
    expect(profiles.forPartition(SSH, "p", "default")).toEqual(own);
    for (const machine of [SSH, WSL]) {
      expect(profiles.forPartition(machine, "next", "default")).toEqual({ profile: "default" });
      expect(profiles.forHistory(machine, "default")).toBe("default");
      expect(() => profiles.forClear(machine, "default")).toThrow("browser_profile_shared");
    }
    expect(profiles.forClear(HOME, "default")).toBe("default");
    for (const connection of [HOME, SSH, WSL]) for (const other of [`machine-${A}`, "../default"]) {
      expect(() => profiles.forPartition(connection, "other", other)).toThrow("browser_profile_invalid");
      expect(() => profiles.forHistory(connection, other)).toThrow("browser_profile_invalid");
      expect(() => profiles.forClear(connection, other)).toThrow("browser_profile_invalid");
    }
    expect(() => profiles.forPartition({ key: "ssh:../default" }, "p", null)).toThrow("browser_profile_invalid");
    const history = createBrowserHistoryStorage(root);
    const { revision } = history.command({ action: "read" }, null);
    history.command({ action: "write", data: "temporary", revision }, null);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("deletes the removed machine's folder and nothing else, through no link", async () => {
    const profiles = createBrowserMachineProfiles(root);
    profiles.follow(true);
    const kept = [seed("default"), seed(`machine-${B}`)];
    const outside = path.join(base, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "file"), "kept");
    const own = seed(`machine-${A}`);
    fs.symlinkSync(outside, path.join(own, "linked"), "dir");
    await expect(profiles.erase(A)).rejects.toThrow("browser_profile_invalid");
    expect(() => profiles.forget(HOME)).toThrow("browser_profile_invalid");
    profiles.forget(SSH);
    expect(() => profiles.forPartition(SSH, "late", "default")).toThrow("browser_profile_invalid");
    await profiles.erase(A);
    expect(fs.readdirSync(root).sort()).toEqual(["default", `machine-${B}`]);
    for (const directory of kept) expect(fs.readFileSync(path.join(directory, "Network", "Cookies"), "utf8")).toBe(path.basename(directory));
    expect(fs.readFileSync(path.join(outside, "file"), "utf8")).toBe("kept");

    // A link standing where a machine's folder belongs is neither followed nor used.
    fs.rmSync(path.join(root, `machine-${B}`), { recursive: true });
    fs.symlinkSync(outside, path.join(root, `machine-${B}`), "dir");
    profiles.forget(WSL);
    await expect(profiles.erase(B)).rejects.toThrow("browser_profile_invalid");
    expect(fs.readFileSync(path.join(outside, "file"), "utf8")).toBe("kept");
  });

  it("finishes at the next launch only the removals it marked", async () => {
    const first = createBrowserMachineProfiles(root);
    seed("default"); seed(`machine-${A}`); seed(`machine-${B}`);
    // The app ended before the folder was gone.
    first.forget(SSH);
    await createBrowserMachineProfiles(root).finishRemovals(new Set([B]));
    expect(fs.readdirSync(root).sort()).toEqual(["default", `machine-${B}`]);
    await createBrowserMachineProfiles(root).finishRemovals(new Set());
    expect(fs.readdirSync(root).sort()).toEqual(["default", `machine-${B}`]);
  });

  it("tells a machine's Core this computer's choice, and switches it only when the Core can leave open tabs alone", async () => {
    const connection = { key: SSH.key, origin: "http://127.0.0.1:4311", token: "t", ownerId: "o", accessPath: "ssh" } as const;
    const posts: [string, unknown][] = [];
    let tabs: unknown[] = [];
    let known: Record<string, unknown> = {};
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push([new URL(url).pathname, JSON.parse(String(init.body))]);
      return Response.json({ profile: null, defaultProfile: null, tabs, ...known });
    });
    await alignMachine(fetch, connection, true);
    // An older Core would drop a tab that is just opening.
    expect(posts).toEqual([["/api/v1/browser/default-profile", { profile: "default", followsHome: true }]]);
    known = { profileFollowsHome: true };
    tabs = [{}];
    posts.length = 0;
    await alignMachine(fetch, connection, true);
    expect(posts.map(([pathname]) => pathname)).toEqual(["/api/v1/browser/default-profile"]);
    tabs = [];
    await alignMachine(fetch, connection, true);
    expect(posts.at(-1)).toEqual(["/api/v1/browser/objectives/global/profile", { profile: "default", whenIdle: true }]);
    posts.length = 0;
    await alignMachine(fetch, connection, false);
    expect(posts).toEqual([]);
  });
});
