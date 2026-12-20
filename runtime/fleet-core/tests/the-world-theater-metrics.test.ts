import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { EventPort, HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import {
  DEFAULT_WORLD_WEATHER_MODE,
  THE_WORLD_CHANNEL,
  THE_WORLD_STATE_PATH,
  resolveEffectiveCommodoreHat,
  hasCommodoreHatClearance,
  type TheWorldStateResponse,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { COMMODORE_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { createCommodoreEntities } from "../features/commodore/host/entities.js";
import { createCommodoreRoutes } from "../features/commodore/host/routes.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import { createTheWorldFeature } from "../features/the-world/host/index.js";
import { createTheaterMetricsScanner } from "../features/the-world/host/theater-metrics.js";

const CLEAN_GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet-test@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet-test@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
};

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd,
    env: CLEAN_GIT_ENV,
    stdio: "pipe",
  });
}

describe("createTheaterMetricsScanner — bounded Git pulse & containment", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collects read-only Git pulse (branch, dirty, linked worktrees, last commit), falls back for non-Git, rejects symlinks, and never leaks raw paths", async () => {
    const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-metrics-")));
    tempDirs.push(tmpBase);

    // 1. Git repo with dirty files and 1 linked worktree
    const gitRepo = path.join(tmpBase, "alpha-repo");
    const linkedWt = path.join(tmpBase, "alpha-wt-linked");
    fs.mkdirSync(gitRepo);
    runGit(gitRepo, ["init", "-b", "feat/pulse-test"]);
    fs.writeFileSync(path.join(gitRepo, "README.md"), "# alpha\n");
    runGit(gitRepo, ["add", "README.md"]);
    runGit(gitRepo, ["commit", "-m", "feat: initial radar commit"]);
    runGit(gitRepo, ["worktree", "add", "-b", "feat/wt-side", linkedWt]);

    // Make 2 dirty changes: 1 modified tracked file + 1 untracked file
    fs.writeFileSync(path.join(gitRepo, "README.md"), "# alpha modified\n");
    fs.writeFileSync(path.join(gitRepo, "notes.txt"), "untracked\n");

    // 2. Non-Git directory (outside any Git repository)
    const nonGitDir = path.join(tmpBase, "plain-folder");
    fs.mkdirSync(nonGitDir);
    fs.writeFileSync(path.join(nonGitDir, "hello.txt"), "hi\n");

    // 3. Symlink directory (must be rejected as missing, never probed)
    const symlinkDir = path.join(tmpBase, "symlink-repo");
    fs.symlinkSync(gitRepo, symlinkDir);

    const scanner = createTheaterMetricsScanner();
    try {
      const metrics = await scanner.scanTargets([
        { theaterId: "t-git", rootPath: gitRepo },
        { theaterId: "t-git-shared", rootPath: gitRepo },
        { theaterId: "t-nongit", rootPath: nonGitDir },
        { theaterId: "t-symlink", rootPath: symlinkDir },
      ]);

      expect(metrics["t-git"]?.status).toBe("available");
      expect(metrics["t-git"]?.git).toMatchObject({
        state: "git",
        branch: "feat/pulse-test",
        detached: false,
        dirtyCount: 2,
        worktreeCount: 1,
        lastCommitSubject: "feat: initial radar commit",
      });
      expect(typeof metrics["t-git"]?.git?.lastCommitAt).toBe("number");
      expect(metrics["t-git-shared"]?.git).toEqual(metrics["t-git"]?.git);

      expect(metrics["t-nongit"]?.status).toBe("available");
      expect(metrics["t-nongit"]?.git).toEqual({
        state: "not_git",
        branch: null,
        detached: false,
        dirtyCount: 0,
        worktreeCount: 0,
        lastCommitSubject: null,
        lastCommitAt: null,
      });

      expect(metrics["t-symlink"]?.status).toBe("missing");
      expect(metrics["t-symlink"]?.git).toBeUndefined();

      // Security invariant: serialized response must never contain raw filesystem paths
      const serialized = JSON.stringify(metrics);
      expect(serialized).not.toContain(tmpBase);
      expect(serialized).not.toContain("alpha-repo");
      expect(serialized).not.toContain("alpha-wt-linked");
      expect(serialized).not.toContain("plain-folder");
    } finally {
      scanner.dispose();
    }
  });

  it("persists the-world/state.json and commodore/<id>/state.json world.giftHat with atomic merge, ifUnset guard, live sync, santa rejection, and safe fallback", async () => {
    const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-state-")));
    tempDirs.push(tmpBase);

    const published: { readonly channel: string; readonly payload: unknown }[] = [];
    const registeredChannels = new Set<string>();
    const events: EventPort = {
      publish(channel, payload) {
        published.push({ channel, payload });
      },
      subscribe: () => () => undefined,
      registerSseChannel(channel) {
        registeredChannels.add(channel);
        return () => { registeredChannels.delete(channel); };
      },
    };
    const writes: { readonly status: number; readonly body: unknown }[] = [];
    let nextBody: unknown = {};
    const httpPort: HttpPort = {
      writeJson(_res: http.ServerResponse, status: number, body: unknown) {
        writes.push({ status, body });
      },
      readJsonBody: async <T>() => nextBody as T,
    } as unknown as HttpPort;
    const security: HttpSecurityPort = {
      isTerminalAuthorized: () => true,
    } as unknown as HttpSecurityPort;
    const fakeReq = (method: string) => ({ method, url: THE_WORLD_STATE_PATH, headers: {} }) as unknown as http.IncomingMessage;
    const fakeRes = () => ({}) as unknown as http.ServerResponse;

    // 1. Pre-seed the-world/state.json with an unknown future field and partial Phase-2 field (missing weatherMode).
    const worldStateFile = path.join(tmpBase, "the-world", "state.json");
    fs.mkdirSync(path.dirname(worldStateFile), { recursive: true });
    fs.writeFileSync(worldStateFile, JSON.stringify({ version: 1, auroraEnabled: false, stamps: ["first_dive"] }), "utf8");

    let theWorldEnabled = false;
    const feature = createTheWorldFeature({
      isEnabled: () => theWorldEnabled,
      consoleDataDir: tmpBase,
      events,
      listCommodoreTheaters: () => [],
      http: httpPort,
      security,
    });
    const stateRoute = feature.routes.find((r) => r.path === THE_WORLD_STATE_PATH)!;
    expect(registeredChannels.has(THE_WORLD_CHANNEL)).toBe(true);

    // 2. experiments.theWorld OFF: GET succeeds safely with default "clear" fallback and persistedFields; POST fails closed (403).
    await stateRoute.handler({ req: fakeReq("GET"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)?.status).toBe(200);
    expect(writes.at(-1)?.body).toMatchObject({
      state: { version: 1, weatherMode: DEFAULT_WORLD_WEATHER_MODE, auroraEnabled: false },
      persisted: true,
      persistedFields: ["auroraEnabled"],
    });
    nextBody = { weatherMode: "snow" };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)).toEqual({ status: 403, body: { error: "the_world_disabled" } });

    // 3. experiments.theWorld ON: field-level ifUnset migrates unset fields (weatherMode + Phase-2 fields) without overwriting persisted auroraEnabled, preserves unknown future fields, and emits live event.
    theWorldEnabled = true;
    nextBody = {};
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)).toEqual({ status: 400, body: { error: "invalid_request" } });

    nextBody = {
      weatherMode: "snow",
      auroraEnabled: true,
      unlockedStamps: ["first_dive", "photo_snap"],
      caughtFishCounts: { golden_koi: 2 },
      releasedFishIds: ["golden_koi"],
      operationFlag: {
        id: "flag-1",
        villageId: "village:c1",
        districtId: "district:c1:th1",
        commodoreId: "c1",
        commodoreName: "Alpha",
        label: "Op Dawn",
        directive: "Ship Phase 2",
        x: 12.5,
        z: -4.25,
        createdAt: 1700000000000,
      },
      pinnedDestinations: ["village:c1"],
      mailboxReadKeys: ["mail-1"],
      focusDailySessions: { date: "2026-12-20", count: 3 },
      ifUnset: true,
    };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)?.status).toBe(200);
    expect((writes.at(-1)?.body as TheWorldStateResponse)).toMatchObject({
      state: {
        version: 1,
        weatherMode: "snow",
        auroraEnabled: false,
        unlockedStamps: ["first_dive", "photo_snap"],
        caughtFishCounts: { golden_koi: 2 },
        releasedFishIds: ["golden_koi"],
        operationFlag: { id: "flag-1", label: "Op Dawn" },
        pinnedDestinations: ["village:c1"],
        mailboxReadKeys: ["mail-1"],
        focusDailySessions: { date: "2026-12-20", count: 3 },
      },
      persisted: true,
    });
    const worldDisk = JSON.parse(fs.readFileSync(worldStateFile, "utf8")) as Record<string, unknown>;
    expect(worldDisk).toMatchObject({
      version: 1,
      weatherMode: "snow",
      auroraEnabled: false,
      unlockedStamps: ["first_dive", "photo_snap"],
      caughtFishCounts: { golden_koi: 2 },
      releasedFishIds: ["golden_koi"],
      pinnedDestinations: ["village:c1"],
      mailboxReadKeys: ["mail-1"],
      focusDailySessions: { date: "2026-12-20", count: 3 },
      stamps: ["first_dive"],
    });
    expect(published.filter((e) => e.channel === THE_WORLD_CHANNEL).at(-1)?.payload).toMatchObject({
      op: "state",
      state: { version: 1, weatherMode: "snow", auroraEnabled: false, unlockedStamps: ["first_dive", "photo_snap"] },
      persisted: true,
    });

    // 4. Second ifUnset must not overwrite persisted fields, and partial corrupt field on reload falls back safely without losing valid fields.
    const worldEventsBefore = published.length;
    nextBody = { weatherMode: "rain", unlockedStamps: ["campfire_party"], ifUnset: true };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect((writes.at(-1)?.body as TheWorldStateResponse).state.weatherMode).toBe("snow");
    expect((writes.at(-1)?.body as TheWorldStateResponse).state.unlockedStamps).toEqual(["first_dive", "photo_snap"]);
    expect(published.length).toBe(worldEventsBefore);

    // Partial corrupt field in the-world/state.json keeps valid fields and falls back only the corrupt field.
    feature.dispose();
    fs.writeFileSync(worldStateFile, JSON.stringify({
      ...worldDisk,
      auroraEnabled: "not-a-boolean",
      operationFlag: { broken: true },
    }), "utf8");
    const partiallyRecovered = createTheWorldFeature({
      isEnabled: () => true,
      consoleDataDir: tmpBase,
      events,
      listCommodoreTheaters: () => [],
      http: httpPort,
      security,
    });
    expect(partiallyRecovered.stateStore?.readState()).toMatchObject({
      state: {
        version: 1,
        weatherMode: "snow",
        auroraEnabled: true,
        operationFlag: null,
        unlockedStamps: ["first_dive", "photo_snap"],
      },
      persisted: true,
    });
    expect(partiallyRecovered.stateStore?.readState().persistedFields).not.toContain("auroraEnabled");
    expect(partiallyRecovered.stateStore?.readState().persistedFields).not.toContain("operationFlag");
    partiallyRecovered.dispose();

    // 5. Completely corrupt the-world/state.json falls back cleanly to defaults on reload.
    fs.writeFileSync(worldStateFile, "{not-valid-json", "utf8");
    const reloaded = createTheWorldFeature({
      isEnabled: () => true,
      consoleDataDir: tmpBase,
      events,
      listCommodoreTheaters: () => [],
      http: httpPort,
      security,
    });
    expect(reloaded.stateStore?.readState()).toMatchObject({
      state: { version: 1, weatherMode: "clear", auroraEnabled: true, unlockedStamps: [], operationFlag: null },
      persisted: false,
      persistedFields: [],
    });
    reloaded.dispose();

    // 5b. Symlinked the-world directory must be refused on write without touching external target.
    const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-outside-")));
    tempDirs.push(outsideDir);
    const outsideSentinel = path.join(outsideDir, "state.json");
    fs.writeFileSync(outsideSentinel, JSON.stringify({ sentinel: true }), "utf8");
    const symlinkConsoleDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-symroot-")));
    tempDirs.push(symlinkConsoleDir);
    fs.symlinkSync(outsideDir, path.join(symlinkConsoleDir, "the-world"));
    const symFeature = createTheWorldFeature({
      isEnabled: () => true,
      consoleDataDir: symlinkConsoleDir,
      events,
      listCommodoreTheaters: () => [],
      http: httpPort,
      security,
    });
    const symStateRoute = symFeature.routes.find((r) => r.path === THE_WORLD_STATE_PATH)!;
    nextBody = { weatherMode: "snow" };
    await symStateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)).toEqual({ status: 409, body: { error: "world_state_path_invalid" } });
    expect(JSON.parse(fs.readFileSync(outsideSentinel, "utf8"))).toEqual({ sentinel: true });
    symFeature.dispose();

    // 6. Commodore world.giftHat atomic merge, santa rejection, ifUnset guard, and corrupt world field fallback.
    const entities = createCommodoreEntities(path.join(tmpBase, "commodore"), (p) => `th:${path.basename(p)}`);
    const cid = entities.create();
    const wakeFlags: (boolean | undefined)[] = [];
    const commodoreStore = createCommodoreStore({
      dirOf: entities.dirOf,
      commodoreIds: entities.ids,
      theatersOf: entities.theatersOf,
      theaterIdsOf: entities.theaterIds,
      replaceTheatersInIndex: entities.replaceTheatersInIndex,
      emit: (ev) => published.push({ channel: COMMODORE_CHANNEL, payload: ev }),
    });
    commodoreStore.subscribe((ev, meta) => {
      if (ev.op === "state" && ev.change === "world") wakeFlags.push(meta?.wake);
    });
    commodoreStore.setAlias(cid, "Alpha");
    commodoreStore.setDescription(cid, "Keep existing fields");

    const routes = createCommodoreRoutes(
      { host: { http: httpPort, security } },
      commodoreStore,
      { theaterIds: entities.theaterIds },
    );
    const worldRoute = routes.find((r) => r.name === "commodore/world")!;

    // Reject "santa" — Santa hat must never be persisted.
    nextBody = { commodoreId: cid, giftHat: "santa" };
    await worldRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: "/api/v1/commodore/world" });
    expect(writes.at(-1)).toEqual({ status: 400, body: { error: "invalid_request" } });

    // ifUnset migration sets giftHat once without waking the Commodore turn or dropping existing fields.
    nextBody = { commodoreId: cid, giftHat: "crown", ifUnset: true };
    await worldRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: "/api/v1/commodore/world" });
    expect(writes.at(-1)?.status).toBe(200);
    expect(wakeFlags).toEqual([false]);
    const cidStatePath = path.join(entities.dirOf(cid)!, "state.json");
    expect(JSON.parse(fs.readFileSync(cidStatePath, "utf8"))).toMatchObject({
      alias: "Alpha",
      description: { text: "Keep existing fields" },
      world: { giftHat: "crown" },
    });

    // Second ifUnset does not overwrite existing giftHat, but DOES migrate unset village/district fields atomically.
    nextBody = {
      commodoreId: cid,
      giftHat: "explorer",
      villageBiome: "sakura",
      villageLandmark: "fountain",
      villageEmblem: "crown",
      districtStyle: { "th-1": 2 },
      districtNote: { "th-1": "Harbor HQ" },
      ifUnset: true,
    };
    await worldRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: "/api/v1/commodore/world" });
    expect(writes.at(-1)?.status).toBe(200);
    expect(commodoreStore.read(cid)?.world).toEqual({
      giftHat: "crown",
      villageBiome: "sakura",
      villageLandmark: "fountain",
      villageEmblem: "crown",
      districtStyle: { "th-1": 2 },
      districtNote: { "th-1": "Harbor HQ" },
    });

    // Partial merge of districtStyle & districtNote preserves sibling theaters and supports single-key deletion.
    nextBody = {
      commodoreId: cid,
      districtStyle: { "th-2": 1 },
      districtNote: { "th-1": null, "th-2": "North Dock" },
    };
    await worldRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: "/api/v1/commodore/world" });
    expect(writes.at(-1)?.status).toBe(200);
    expect(commodoreStore.read(cid)?.world).toEqual({
      giftHat: "crown",
      villageBiome: "sakura",
      villageLandmark: "fountain",
      villageEmblem: "crown",
      districtStyle: { "th-1": 2, "th-2": 1 },
      districtNote: { "th-2": "North Dock" },
    });

    // Corrupt world field on disk falls back per-field without losing valid world fields or alias/description.
    const rawCid = JSON.parse(fs.readFileSync(cidStatePath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(cidStatePath, JSON.stringify({
      ...rawCid,
      world: { giftHat: "santa", villageBiome: "citadel", villageLandmark: "invalid-lm", districtNote: { "th-2": "Kept", "th-3": 999 } },
    }), "utf8");
    commodoreStore.forget(cid);
    const recovered = commodoreStore.read(cid);
    expect(recovered?.alias).toBe("Alpha");
    expect(recovered?.description.text).toBe("Keep existing fields");
    expect(recovered?.world).toEqual({
      villageBiome: "citadel",
      districtNote: { "th-2": "Kept" },
    });

    // Deleting the commodore entity removes commodore/<id>/state.json automatically.
    const retiredDir = entities.remove(cid);
    fs.rmSync(retiredDir, { recursive: true, force: true });
    expect(fs.existsSync(cidStatePath)).toBe(false);

    // 7. Direction 1 priority helper: giftHat > snow santa > default.
    expect(resolveEffectiveCommodoreHat("crown", "snow")).toBe("crown");
    expect(resolveEffectiveCommodoreHat(null, "snow")).toBe("santa");
    expect(resolveEffectiveCommodoreHat(null, "clear")).toBeNull();
    expect(resolveEffectiveCommodoreHat("none", "snow")).toBe("none");
    expect(hasCommodoreHatClearance(null, "snow")).toBe(true);
    expect(hasCommodoreHatClearance("crown", "clear")).toBe(true);
    expect(hasCommodoreHatClearance(null, "clear")).toBe(false);
    expect(hasCommodoreHatClearance("none", "snow")).toBe(false);
  });
});
