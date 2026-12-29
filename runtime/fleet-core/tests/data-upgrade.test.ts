import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONSOLE_DATA_FILES, type ConsoleDataFile } from "@fleet-console/protocol/lifecycle/console-data";
import { RETIRED_CONSOLE_FILES } from "@fleet-console/protocol/lifecycle/console-data-retired";
import { upgradeConsoleData } from "../core/host/bootstrap/data-upgrade.js";
import { createConsoleDataPaths } from "../core/host/bootstrap/paths.js";
import { createWorkbenchStore } from "../features/workbench/host/store.js";
import { createConsoleSettingsStore } from "../features/settings/host/settings-domain.js";
import { createObjectiveStorage } from "../features/objectives/host/storage.js";
import { createAvatarStore, pruneAvatars } from "../features/commodore/host/avatars.js";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

const A = "10000000-0000-4000-8000-00000000000a", B = "10000000-0000-4000-8000-00000000000b", SECTION = "20000000-0000-4000-8000-000000000001";
const conversation = { layout: { columns: [{ tiles: [{ id: "objectives", kind: "entry", entryId: "objectives" }], weights: [1] }], columnWeights: [1], below: { tiles: [], weights: [] }, splitRatio: null, belowRatio: null, expandedTileId: null }, updatedAt: 5 };
const fleetSidebar = { v: 1, seeded: true, sections: [], membership: [], order: [{ consoleId: "home", commodoreId: A }], unsectionedCollapsed: false };
const oldSettings = {
  version: 1,
  commodoreOrder: [B, A], commodoreSidebar: { sections: [{ id: SECTION, name: "Work", collapsed: true }], membership: { [A]: SECTION }, unsectionedCollapsed: false }, unifiedSidebar: fleetSidebar,
  plugins: { quota: { toolbarProviders: ["claude"] } }, agent: { commodoreSettingsMigrated: { [A]: true } },
  general: {
    theme: "maritime", sideBarDoubleClickOpen: true, reduceMotion: true, calmAvatars: false, uiFont: { source: "builtin", id: "jetbrains-mono", size: 16 },
    seenFeatureTours: ["commissioning", "effort-confirm-tip", "taskforce-intro"], language: "ko",
    experiments: { computerUse: false, computerUseRemotePreview: true, theWorld: true, commodore: true, taskforce: true, commandBoard: true, admiral: true, analystModel: "sonnet[1m]", analystEffort: "medium", commodoreModel: "opus[1m]", commodoreEffort: "high" },
  },
};
/** `source`는 경로가 든 JSON을 문자열로 담는다. */
const pluginRecords = (dir: string, name: string, root = path.join(dir, name)) => ({
  "registry.json": { version: 1, marketplaces: [{ name: "m", revisions: { tool: { source: JSON.stringify([path.join(root, "claude", "plugins", "marketplaces", "m"), "./"]), sha: "a" } } }], trusted: {} },
  "claude/plugins/installed_plugins.json": { version: 2, plugins: { "tool@m": [{ installPath: path.join(root, "claude", "plugins", "cache", "m", "tool", "1.0.0"), version: "1.0.0" }] } },
  "claude/plugins/known_marketplaces.json": { m: { installLocation: path.join(root, "claude", "plugins", "marketplaces", "m"), note: path.join(dir, "commodore-plugins-mine") } },
});
const PLUGIN_FILES = ["global.json", "claude/plugins/cache/m/tool/1.0.0/SKILL.md", "mcp-vault/key", "mcp-vault/a.sealed"] as const;
const content = (from: string) => JSON.stringify({ from });

function oldConsole() {
  const fleet = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-data-upgrade-")));
  roots.push(fleet);
  const dir = path.join(fleet, "console");
  const write = (file: string, value: string) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), value, { mode: 0o644 }); };
  for (const { from } of RETIRED_CONSOLE_FILES) write(from, content(from));
  for (const [file, value] of Object.entries(pluginRecords(dir, "commodore-plugins"))) write(`commodore-plugins/${file}`, JSON.stringify(value));
  for (const file of PLUGIN_FILES) write(file.startsWith("mcp-vault/") ? file : `commodore-plugins/${file}`, content(file));
  write("errors.jsonl.1", "rotated");
  write("settings.json", JSON.stringify(oldSettings));
  write("conversation-workbench.json", JSON.stringify({ version: 1, layouts: { [`session:commodore:commodore:${A}`]: conversation } }));
  write("console-use/state.json", JSON.stringify({ version: 3, automations: [] }));
  write("server-id", "id");
  const warn = vi.fn<(message: string) => void>();
  return { fleet, dir, write, warn, read: (file: string) => fs.readFileSync(path.join(dir, file), "utf8"), upgrade: () => { upgradeConsoleData({ dir, fleetDataDir: fleet, warn }); } };
}

const files = (dir: string, at = ""): string[] => fs.readdirSync(path.join(dir, at), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? files(dir, path.posix.join(at, entry.name)) : [path.posix.join(at, entry.name)]).sort();

/** 옮긴 뒤의 모습. 몇 번을 끊겼다 이어도 여기에 닿아야 한다. */
function expectUpgraded(h: ReturnType<typeof oldConsole>) {
  expect(files(h.dir)).toEqual([...RETIRED_CONSOLE_FILES.map(({ to }) => CONSOLE_DATA_FILES[to]), "logs/errors.jsonl.1", "server-id", "settings.json", "workbench.json", ...[...Object.keys(pluginRecords("", "")), ...PLUGIN_FILES].map((file) => `plugins/${file}`)].sort());
  for (const { from, to } of RETIRED_CONSOLE_FILES) expect(h.read(CONSOLE_DATA_FILES[to])).toBe(content(from));
  expect(fs.readdirSync(h.dir).sort()).toEqual(["admiral", "agent-runtime", "commodore", "logs", "models", "plugins", "server-id", "settings.json", "workbench.json"]);
  for (const [file, value] of Object.entries(pluginRecords(h.dir, "plugins"))) expect(JSON.parse(h.read(`plugins/${file}`)), file).toEqual(value);
  for (const file of PLUGIN_FILES) expect(h.read(`plugins/${file}`)).toBe(content(file));
  expect(createWorkbenchStore(() => path.join(h.dir, "workbench.json")).load()).toEqual({
    version: 1, sidebar: { order: [B, A], ...oldSettings.commodoreSidebar }, fleetSidebar, conversations: { [`session:commodore:commodore:${A}`]: conversation },
  });
  const settings = JSON.parse(h.read("settings.json"));
  expect(Object.keys(settings).sort()).toEqual(["general", "quota", "version"]);
  expect(settings.quota).toEqual({ toolbarProviders: ["claude"] });
  expect(settings.general).toEqual({
    theme: "dark", language: "ko", lightMotion: true, seenFeatureTours: ["commissioning", "taskforce-intro"],
    experiments: { computerUse: false, computerUseRemotePreview: true, theWorld: true },
    fonts: expect.objectContaining({ ui: { font: { source: "builtin", id: "jetbrains-mono" }, size: 16, cjk: "" } }),
  });
}

describe("console data upgrade", () => {
  it("moves the old layout once, keeps every value and leaves a settled layout alone", () => {
    const h = oldConsole();
    h.upgrade();
    expectUpgraded(h);
    if (process.platform !== "win32") {
      for (const { to } of RETIRED_CONSOLE_FILES) expect(fs.statSync(path.join(h.dir, CONSOLE_DATA_FILES[to])).mode & 0o777, to).toBe(0o600);
      for (const directory of ["models", "models/quota", "logs", "commodore"]) expect(fs.statSync(path.join(h.dir, directory)).mode & 0o777, directory).toBe(0o700);
    }
    const settled = files(h.dir).map((file) => [file, h.read(file), fs.statSync(path.join(h.dir, file)).mtimeMs]);
    h.upgrade();
    expect(files(h.dir).map((file) => [file, h.read(file), fs.statSync(path.join(h.dir, file)).mtimeMs])).toEqual(settled);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("reaches the same layout after being cut off at any step", () => {
    const cutAt = (step: number): boolean => {
      const h = oldConsole();
      let left = step;
      let cut = false;
      const { renameSync, rmSync, rmdirSync } = fs;
      // 프로세스가 죽은 뒤에는 어떤 쓰기도 없다. 단계마다 오류를 삼키는 코드도 그 뒤로는 아무것도 바꾸지 못해야 한다.
      const dying = <T extends unknown[]>(run: (...args: T) => void) => (...args: T): void => {
        if (left-- <= 0) { cut = true; throw Object.assign(new Error("killed"), { code: "EIO" }); }
        run(...args);
      };
      const spies = [
        vi.spyOn(fs, "renameSync").mockImplementation(dying(renameSync)),
        vi.spyOn(fs, "rmSync").mockImplementation(dying(rmSync) as typeof rmSync),
        vi.spyOn(fs, "rmdirSync").mockImplementation(dying(rmdirSync) as typeof rmdirSync),
      ];
      syncBuiltinESMExports();
      try { h.upgrade(); } catch { /* 배치와 설정을 쓰지 못하면 기동도 멈춘다 */ }
      for (const spy of spies) spy.mockRestore();
      syncBuiltinESMExports();
      // 로그인 파일은 끊긴 때에도 한 곳에만 있다.
      expect(["auth.json", CONSOLE_DATA_FILES.modelAuth].filter((file) => fs.existsSync(path.join(h.dir, file)))).toHaveLength(1);
      h.upgrade();
      expectUpgraded(h);
      return cut;
    };
    let step = 0;
    while (cutAt(step)) step += 1;
    expect(step).toBeGreaterThan(RETIRED_CONSOLE_FILES.length);
  });

  it("uses the old place for one run when a file cannot be moved, then finishes", () => {
    const h = oldConsole();
    const { renameSync } = fs;
    const blocked = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from).endsWith("auth.json")) throw Object.assign(new Error(`${String(from)} is open`), { code: "EIO" });
      renameSync(from, to);
    });
    h.upgrade();
    blocked.mockRestore();
    const paths = createConsoleDataPaths({ fleetDataDir: h.fleet });
    expect(paths.file("modelAuth")).toBe(path.join(h.dir, "auth.json"));
    expect(paths.file("modelSettings")).toBe(path.join(h.dir, "models", "settings.json"));
    expect(h.warn.mock.calls.flat().join("\n")).toContain("auth.json");
    expect(h.warn.mock.calls.flat().join("\n")).not.toContain(h.dir);
    h.upgrade();
    expectUpgraded(h);
    expect(paths.file("modelAuth")).toBe(path.join(h.dir, "models", "auth.json"));
  });

  it("keeps plugins and MCP logins together in the old place for one run when the plugins cannot be moved", () => {
    const h = oldConsole();
    const { renameSync } = fs;
    const blocked = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from) === path.join(h.dir, "commodore-plugins")) throw Object.assign(new Error("open"), { code: "EIO" });
      renameSync(from, to);
    });
    h.upgrade();
    blocked.mockRestore();
    const paths = createConsoleDataPaths({ fleetDataDir: h.fleet });
    expect([paths.directory("plugins"), paths.directory("mcpVault")]).toEqual([path.join(h.dir, "commodore-plugins"), path.join(h.dir, "mcp-vault")]);
    expect(JSON.parse(h.read("commodore-plugins/registry.json"))).toEqual(pluginRecords(h.dir, "commodore-plugins")["registry.json"]);
    h.upgrade();
    expectUpgraded(h);
    expect([paths.directory("plugins"), paths.directory("mcpVault")]).toEqual([path.join(h.dir, "plugins"), path.join(h.dir, "plugins", "mcp-vault")]);
  });

  it("stops the start when the layout cannot be saved, but not when only the settings cannot", () => {
    const { renameSync } = fs;
    const upgradeWithout = (h: ReturnType<typeof oldConsole>, name: string): string => {
      const blocked = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (path.basename(String(to)) === name) throw Object.assign(new Error(`${String(to)} is full`), { code: "ENOSPC" });
        renameSync(from, to);
      });
      syncBuiltinESMExports();
      try { h.upgrade(); return ""; } catch (error) { return (error as Error).message; } finally { blocked.mockRestore(); syncBuiltinESMExports(); }
    };
    const stopped = oldConsole();
    const before = files(stopped.dir).map((file) => [file, stopped.read(file)]);
    const message = upgradeWithout(stopped, "workbench.json");
    expect(message).toContain("ENOSPC");
    expect(message).not.toContain(stopped.dir);
    expect(files(stopped.dir).map((file) => [file, stopped.read(file)])).toEqual(before);
    stopped.upgrade();
    expectUpgraded(stopped);

    // 모델 설정도 이름이 settings.json이라 함께 막힌다. 둘 다 옛 자리의 것을 쓰며 켜진다.
    const started = oldConsole();
    expect(upgradeWithout(started, "settings.json")).toBe("");
    expect(createWorkbenchStore(() => path.join(started.dir, "workbench.json")).load().sidebar.order).toEqual([B, A]);
    expect(JSON.parse(started.read("settings.json"))).toEqual(oldSettings);
    expect(fs.existsSync(path.join(started.dir, "conversation-workbench.json"))).toBe(true);
    started.upgrade();
    expectUpgraded(started);
  });

  it("lets the current file win after a downgrade and leaves no copy of the old one", () => {
    const h = oldConsole();
    h.upgrade();
    h.write("auth.json", "typed on the older version");
    h.write("commodore-plugins/registry.json", "made by the older version");
    h.write("mcp-vault/key", "made by the older version");
    h.write("auth.json.broken-1", "damaged");
    h.write("avatars.json", h.read(CONSOLE_DATA_FILES.avatars));
    h.write("conversation-workbench.json", JSON.stringify({ version: 1, layouts: {} }));
    h.write("settings.json", JSON.stringify({ ...JSON.parse(h.read("settings.json")), commodoreOrder: [A, B] }));
    h.upgrade();
    expectUpgraded(h);
  });

  it("keeps a damaged original while nothing has replaced it", () => {
    const h = oldConsole();
    fs.rmSync(path.join(h.dir, "auth.json"));
    h.write("auth.json.broken-1", "damaged");
    h.upgrade();
    expect(h.read("auth.json.broken-1")).toBe("damaged");
  });

  it.skipIf(process.platform === "win32")("never follows or moves a link, and keeps a folder it does not recognize", () => {
    const h = oldConsole();
    const outside = path.join(h.fleet, "outside.json");
    fs.writeFileSync(outside, "theirs", { mode: 0o644 });
    fs.rmSync(path.join(h.dir, "auth.json"));
    fs.symlinkSync(outside, path.join(h.dir, "auth.json"));
    h.write("approvals/notes.txt", "mine");
    h.write("plugins/mine/file", "mine");
    h.upgrade();
    expect(fs.lstatSync(path.join(h.dir, "auth.json")).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(h.dir, CONSOLE_DATA_FILES.modelAuth))).toBe(false);
    expect([fs.readFileSync(outside, "utf8"), fs.statSync(outside).mode & 0o777]).toEqual(["theirs", 0o644]);
    expect(h.read("approvals/notes.txt")).toBe("mine");
    expect(h.read("plugins/mine/file")).toBe("mine");
  });

  it.skipIf(process.platform === "win32")("neither takes from nor trusts a file behind a linked folder", () => {
    const h = oldConsole();
    const outside = path.join(h.fleet, "outside");
    fs.mkdirSync(outside);
    fs.renameSync(path.join(h.dir, "approvals", "requests.json"), path.join(outside, "requests.json"));
    fs.writeFileSync(path.join(outside, "auth.json"), "theirs");
    fs.rmdirSync(path.join(h.dir, "approvals"));
    for (const folder of ["approvals", "models"]) fs.symlinkSync(outside, path.join(h.dir, folder));
    h.upgrade();
    expect(fs.readdirSync(outside).sort()).toEqual(["auth.json", "requests.json"]);
    expect(fs.statSync(path.join(outside, "requests.json")).mode & 0o777).toBe(0o644);
    expect(h.read("auth.json")).toBe(content("auth.json"));
    expect(h.read("ai-gateway.json")).toBe(content("ai-gateway.json"));
  });

  it("never takes plugins or logins behind a linked folder for its own, and keeps the originals", () => {
    const h = oldConsole();
    const outside = path.join(h.fleet, "outside");
    fs.mkdirSync(path.join(outside, "mcp-vault"), { recursive: true });
    for (const file of ["registry.json", "mcp-vault/key"]) fs.writeFileSync(path.join(outside, file), "theirs");
    fs.symlinkSync(outside, path.join(h.dir, "plugins"), "junction");
    h.upgrade();
    const paths = createConsoleDataPaths({ fleetDataDir: h.fleet });
    expect([paths.directory("plugins"), paths.directory("mcpVault")]).toEqual([path.join(h.dir, "commodore-plugins"), path.join(h.dir, "mcp-vault")]);
    expect(h.read("mcp-vault/key")).toBe(content("mcp-vault/key"));
    expect(h.read("commodore-plugins/global.json")).toBe(content("global.json"));
    expect(files(outside)).toEqual(["mcp-vault/key", "registry.json"]);
  });

  it("keeps using a login in the Fleet root that could not be moved", () => {
    const h = oldConsole();
    const { renameSync } = fs;
    const original = path.join(h.fleet, "auth.json");
    renameSync(path.join(h.dir, "auth.json"), original);
    const blocked = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from) === original) throw Object.assign(new Error("open"), { code: "EIO" });
      renameSync(from, to);
    });
    h.upgrade();
    blocked.mockRestore();
    const paths = createConsoleDataPaths({ fleetDataDir: h.fleet });
    expect(paths.file("modelAuth")).toBe(original);
    fs.writeFileSync(paths.file("modelAuth"), "signed in meanwhile");
    h.upgrade();
    expect(h.read(CONSOLE_DATA_FILES.modelAuth)).toBe("signed in meanwhile");
    expect(fs.existsSync(original)).toBe(false);
  });

  it("never lets an older login in the Fleet root replace a recent one that could not be moved", () => {
    const h = oldConsole();
    const { renameSync } = fs;
    const [recent, older] = [path.join(h.dir, "auth.json"), path.join(h.fleet, "auth.json")];
    fs.writeFileSync(older, "older");
    const blocked = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from) === recent) throw Object.assign(new Error("open"), { code: "EIO" });
      renameSync(from, to);
    });
    h.upgrade();
    blocked.mockRestore();
    expect(createConsoleDataPaths({ fleetDataDir: h.fleet }).file("modelAuth")).toBe(recent);
    expect(fs.readFileSync(older, "utf8")).toBe("older");
    h.upgrade();
    expectUpgraded(h);
    expect(fs.existsSync(older)).toBe(false);
  });

  it("keeps faces stored under the older objective key", () => {
    const h = oldConsole();
    h.write("avatars.json", JSON.stringify({ version: 1, avatars: { "operation:a": { base: 1 }, "operation:b": { base: 2 }, "objective:b": { base: 3 } } }));
    h.upgrade();
    expect(JSON.parse(h.read(CONSOLE_DATA_FILES.avatars))).toEqual({ version: 1, avatars: { "objective:a": { base: 1 }, "objective:b": { base: 3 } } });
  });

  it("takes login, model and agent settings from the Fleet root, and only for the root's own Console", () => {
    const h = oldConsole();
    const own = ["auth.json", "ai-gateway.json"] as const;
    for (const file of own) { fs.renameSync(path.join(h.dir, file), path.join(h.fleet, file)); }
    fs.writeFileSync(path.join(h.fleet, "settings.json"), JSON.stringify({ claudeCodeWireLogEnabled: true }));
    const checkout = path.join(h.fleet, "checkout", ".fleet", "console");
    fs.mkdirSync(checkout, { recursive: true });
    upgradeConsoleData({ dir: checkout, fleetDataDir: h.fleet, warn: h.warn });
    expect(files(checkout)).toEqual([]);
    h.upgrade();
    for (const [file, name] of [["auth.json", "modelAuth"], ["ai-gateway.json", "modelSettings"]] as const satisfies readonly (readonly [string, ConsoleDataFile])[]) {
      expect(h.read(CONSOLE_DATA_FILES[name])).toBe(content(file));
      expect(fs.existsSync(path.join(h.fleet, file))).toBe(false);
    }
  });

  it("leaves settings written by a newer version and damaged settings untouched", () => {
    for (const raw of [JSON.stringify({ version: 2, commodoreOrder: [A] }), "{ damaged"]) {
      const h = oldConsole();
      h.write("settings.json", raw);
      h.upgrade();
      expect(h.read("settings.json")).toBe(raw);
      expect(createConsoleSettingsStore({ file: path.join(h.dir, "settings.json") }).readSnapshot()).toEqual({ version: 1, general: {} });
    }
  });
});

describe("avatar cleanup", () => {
  it("removes only faces nobody can bring back, and nothing while an owner is unread", () => {
    const h = oldConsole();
    const directory = path.join(h.dir, "commodore", A, "objectives");
    const doc = (id: string, extra: object = {}) => ({ id, cwd: h.dir, title: id, rank: 0, note: "", missions: [], ts: { createdAt: 1, updatedAt: 1 }, ...extra });
    const put = (value: { id: string }) => { fs.mkdirSync(path.join(directory, value.id), { recursive: true }); fs.writeFileSync(path.join(directory, value.id, "objective.json"), JSON.stringify(value)); };
    put(doc("active", { members: [{ id: "member", role: "Builder" }], sessions: [{ id: "session", ts: { createdAt: 1, updatedAt: 1 } }] }));
    put(doc("archived", { members: [{ id: "archived-member", role: "Builder" }] }));
    put(doc("trashed"));
    put(doc("waiting", { pending: true }));
    fs.writeFileSync(path.join(directory, "archive.json"), JSON.stringify({
      revision: 1, entries: [{ archiveId: "a1", archivedAt: 1, objectiveId: "archived" }],
      deletions: [{ deletionId: "d1", targetId: "trashed", deletedAt: 1, expiresAt: Date.now() + 60_000, kind: "objective", objectiveIds: ["trashed"] }], events: [],
    }));
    const file = path.join(h.dir, "faces.json");
    const kept = ["objective:active", "objective:member", "objective:session", "objective:archived", "objective:archived-member", "objective:trashed", "objective:waiting", `theater:commodore:${A}`, `theater:taskforce:${B}`];
    const gone = ["objective:deleted", "objective:deleted-member", `theater:commodore:${B}`];
    const look = { base: 1, origin: 1, tone: null };
    const store = createAvatarStore(() => file);
    store.save({ version: 1, avatars: Object.fromEntries([...kept, ...gone].map((key) => [key, look])) });
    const open = () => {
      const storage = createObjectiveStorage({ directory: h.dir, owners: () => [{ directory, commodoreId: A, legacyTheaterId: "t", legacyCwd: h.dir, theaterIdOf: () => "t" }] });
      storage.load();
      return storage.knownIds();
    };
    pruneAvatars(store, { objectives: open()!, commodores: new Set([A]) });
    expect(Object.keys(store.load().avatars).sort()).toEqual([...kept].sort());
    // 목표 하나라도 읽지 못하면 남은 얼굴의 주인을 단정할 수 없다.
    fs.writeFileSync(path.join(directory, "active", "objective.json"), "{ damaged");
    expect(open()).toBeNull();
  });
});
