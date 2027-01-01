import { worldDay, worldSailings } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import { CONSOLE_DATA_FILES, worldPhotoFile } from "@fleet-console/protocol/lifecycle/console-data";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { EventPort, HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import {
  DEFAULT_WORLD_WEATHER_MODE,
  MAX_ACTIVITY_ITEM_STACK,
  MAX_ACTIVITY_ITEM_TYPES,
  MAX_ACTIVITY_NOTE_ENTRIES,
  MAX_ACTIVITY_NOTE_LEN,
  MAX_ACTIVITY_RECORD_ENTRIES,
  THE_WORLD_CHANNEL,
  WORLD_ALBUM_PATH,
  WORLD_ALBUM_LIMIT,
  THE_WORLD_STATE_PATH,
  THE_WORLD_STATE_VERSION,
  resolveEffectiveCommodoreHat,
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

    const feature = createTheWorldFeature({
      album: { index: path.join(tmpBase, CONSOLE_DATA_FILES.worldAlbum), photo: id => path.join(tmpBase, worldPhotoFile(id)) },
      consoleDataDir: tmpBase,
      events,
      listCommodoreTheaters: () => [],
      http: httpPort,
      security,
    });
    const stateRoute = feature.routes.find((r) => r.path === THE_WORLD_STATE_PATH)!;
    expect(registeredChannels.has(THE_WORLD_CHANNEL)).toBe(true);

    // A full album must keep its first print and wall selection until a separate delete request.
    const photos = feature.routes.find(r => r.path === WORLD_ALBUM_PATH)!;
    const albumRequest = async (body: unknown, method = "POST") => {
      nextBody = body;
      await photos.handler({ req: fakeReq(method), res: fakeRes(), pathname: WORLD_ALBUM_PATH });
      return writes.at(-1)!;
    };
    const print = { kind: "save", jpeg: "data:image/jpeg;base64,/9j/2Q==", place: "Pier", missions: ["harbor"] };
    const first = (await albumRequest(print)).body as { photos: { id: string }[] };
    const firstId = first.photos[0]!.id;
    await albumRequest({ kind: "hang", id: firstId });
    for (let i = 1; i < WORLD_ALBUM_LIMIT; i++) await albumRequest(print);
    expect((await albumRequest(print)).status).toBe(409);
    const index = JSON.parse(fs.readFileSync(path.join(tmpBase, "the-world", "album.json"), "utf8"));
    expect(index.photos).toHaveLength(WORLD_ALBUM_LIMIT);
    expect(index).toMatchObject({ exhibited: firstId, completed: ["harbor"] });
    expect((await albumRequest({ kind: "remove", id: firstId })).status).toBe(400);
    expect((await albumRequest({ kind: "remove", id: firstId }, "DELETE")).body).toMatchObject({ exhibited: null });
    expect(fs.existsSync(path.join(tmpBase, "the-world", `photo-${firstId}.json`))).toBe(false);
    expect((await albumRequest(print)).status).toBe(200);
    nextBody = {};
    writes.length = 0;

    // 2. GET returns defaults alongside the persisted fields.
    await stateRoute.handler({ req: fakeReq("GET"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)?.status).toBe(200);
    expect(writes.at(-1)?.body).toMatchObject({
      state: { version: 1, weatherMode: DEFAULT_WORLD_WEATHER_MODE, auroraEnabled: false },
      persisted: true,
      persistedFields: ["auroraEnabled"],
    });

    // 3. Migrate unset fields without overwriting existing or unknown fields.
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
      wardrobe: { owned: ["dawn-lantern"], outfits: {} },
      collection: {
        boxes: 101, opened: 2, dust: 11, levels: { "dawn-lantern": 2, broken: 8 },
        fragments: { "harbor-gull": 4, bad: -1 },
        lastDrops: [{ materialId: "old:petal", propIds: ["harbor-gull"], dustPropIds: [], dust: 0, materialOverflow: false }],
      },
    }), "utf8");
    const partiallyRecovered = createTheWorldFeature({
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
    // Re-save a past draw table and a partially damaged map without losing progress.
    partiallyRecovered.stateStore!.setState({ weatherMode: "rain" });
    expect(JSON.parse(fs.readFileSync(worldStateFile, "utf8")).collection).toMatchObject({
      boxes: 101, opened: 2, dust: 11, levels: { "dawn-lantern": 2 }, fragments: { "harbor-gull": 4 },
      lastDrops: [{ materialId: "old:petal", propIds: ["harbor-gull"] }],
    });
    expect(partiallyRecovered.stateStore!.readState().state.collection!.levels).not.toHaveProperty("broken");

    // The whole delivery and its receipt must survive a lost response and a retry after restart.
    nextBody = { activityMutation: { collection: { kind: "openAll", count: 101, opened: 2 } } };
    const bulkRoute = partiallyRecovered.routes.find(r => r.path === THE_WORLD_STATE_PATH)!;
    await bulkRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const bulk = writes.at(-1)!.body as TheWorldStateResponse;
    const receipt = bulk.state.collection!.lastBulkReceipt!;
    expect(bulk.activityMutationResult).toEqual({ applied: true, receipt });
    expect(receipt.count).toBe(101);
    const sum = (entries: Readonly<Record<string, number>>) => Object.values(entries).reduce((a, b) => a + b, 0);
    expect(sum(receipt.materials) + sum(receipt.fragments) + receipt.dust).toBe(404);
    expect(bulk.state.activityItems).toEqual(receipt.materials);
    expect(bulk.state.collection).toMatchObject({ boxes: 0, opened: 103, dust: 11 + receipt.dust, fragments: receipt.fragments });
    partiallyRecovered.dispose();
    const restarted = createTheWorldFeature({ consoleDataDir: tmpBase, events, listCommodoreTheaters: () => [], http: httpPort, security });
    const retryRoute = restarted.routes.find(r => r.path === THE_WORLD_STATE_PATH)!;
    await retryRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)?.body).toMatchObject({ activityMutationResult: { applied: false, reason: "stale_collection" } });
    expect((writes.at(-1)!.body as TheWorldStateResponse).state).toEqual(bulk.state);
    // Two screens finish the same final sailing. Only one box survives a restart.
    const day = worldDay();
    const courses = worldSailings(day);
    for (const id of [...courses, courses[2]!]) {
      nextBody = { activityMutation: { collection: { kind: "sailing", id, day } } };
      await retryRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    }
    expect(writes.at(-1)?.body).toMatchObject({ activityMutationResult: { applied: false, reason: "stale_collection" } });
    restarted.dispose();
    const sailed = createTheWorldFeature({ consoleDataDir: tmpBase, events, listCommodoreTheaters: () => [], http: httpPort, security });
    expect(sailed.stateStore!.readState().state.collection).toMatchObject({ boxes: 1, sailings: { day, cleared: courses } });
    sailed.dispose();

    // 5. Completely corrupt the-world/state.json falls back cleanly to defaults on reload.
    fs.writeFileSync(worldStateFile, "{not-valid-json", "utf8");
    const reloaded = createTheWorldFeature({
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
      { sendReceiptsFile: path.join(tmpBase, CONSOLE_DATA_FILES.commodoreSendReceipts), host: { http: httpPort, security } },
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

    // On a fleet machine that has no stamps of its own, the lead's count decides. One write gives or swaps the hat, and a refusal leaves the worn one.
    const machineWorld = createCommodoreRoutes(
      { sendReceiptsFile: path.join(tmpBase, CONSOLE_DATA_FILES.commodoreSendReceipts), host: { http: httpPort, security } },
      commodoreStore,
      { theaterIds: entities.theaterIds, worldStampCount: () => 0 },
    ).find((r) => r.name === "commodore/world")!;
    const give = async (commodoreId: string, body: Record<string, unknown>) => {
      nextBody = { commodoreId, ...body };
      await machineWorld.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: "/api/v1/commodore/world" });
      const file = path.join(entities.dirOf(commodoreId)!, "state.json");
      const saved = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { world?: { giftHat?: string | null } }).world?.giftHat : undefined;
      return [writes.at(-1)?.status, saved];
    };
    const bare = entities.create();
    expect(await give(bare, { giftHat: "flower_crown" })).toEqual([400, undefined]);
    expect(await give(bare, { giftHat: "flower_crown", leadStamps: 2 })).toEqual([200, "flower_crown"]);
    expect(await give(cid, { giftHat: "flower_crown", leadStamps: 1 })).toEqual([400, "crown"]);
    expect(await give(cid, { giftHat: "flower_crown", leadStamps: 2 })).toEqual([200, "flower_crown"]);
    expect(await give(cid, { giftHat: "explorer" })).toEqual([200, "explorer"]);
    expect(await give(cid, { giftHat: null })).toEqual([200, null]);
    expect(await give(cid, { giftHat: "crown", ifUnset: true })).toEqual([200, null]);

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
  });

  it("preserves legacy v1 saves, keeps unknown prefix:name IDs, merges activityMutation atomically, and enforces add-only caps", async () => {
    const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-activity-store-")));
    tempDirs.push(tmpBase);
    const worldDir = path.join(tmpBase, "the-world");
    const worldStateFile = path.join(worldDir, "state.json");
    fs.mkdirSync(worldDir, { recursive: true, mode: 0o700 });

    // 1. Seed a legacy v1 save file without activityItems/activityRecords/activityNotes, plus an unknown top-level field.
    const legacyDisk = {
      version: 1,
      weatherMode: "sakura",
      auroraEnabled: false,
      unlockedStamps: ["first_dive", "photo_snap"],
      caughtFishCounts: { meadow_minnow: 4 },
      releasedFishIds: ["meadow_minnow"],
      futureTopLevel: { preserved: true },
      updatedAt: 1_700_000_000_000,
    };
    fs.writeFileSync(worldStateFile, JSON.stringify(legacyDisk, null, 2), "utf8");

    const writes: { status: number; body: unknown }[] = [];
    let nextBody: unknown = {};
    const httpPort: HttpPort = {
      writeJson: (_res, status, body) => {
        writes.push({ status, body });
      },
      readJsonBody: async <T>() => nextBody as T,
      securityHeaders: () => ({}),
    };
    const security: HttpSecurityPort = {
      validateHost: () => true,
      isLockAuthorized: () => true,
      isTerminalAuthorized: () => true,
      isWriteAdmitted: () => true,
      expectedOrigin: () => "http://127.0.0.1:47470",
    };
    const published: { channel: string; payload: unknown }[] = [];
    const events: EventPort = {
      registerSseChannel: () => () => {},
      publish: (channel, payload) => {
        published.push({ channel, payload });
      },
      subscribe: () => () => {},
    };
    const fakeReq = (method: string) => ({ method, url: THE_WORLD_STATE_PATH }) as http.IncomingMessage;
    const fakeRes = () => ({}) as http.ServerResponse;

    const feature = createTheWorldFeature({
      consoleDataDir: tmpBase,
      events,
      listCommodoreTheaters: () => [],
      http: httpPort,
      security,
    });
    const stateRoute = feature.routes.find((r) => r.path === THE_WORLD_STATE_PATH)!;

    // Legacy v1 fields load untouched and version remains 1.
    expect(THE_WORLD_STATE_VERSION).toBe(1);
    await stateRoute.handler({ req: fakeReq("GET"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const initial = writes.at(-1)?.body as TheWorldStateResponse;
    expect(initial.state).toMatchObject({
      version: 1,
      weatherMode: "sakura",
      auroraEnabled: false,
      unlockedStamps: ["first_dive", "photo_snap"],
      caughtFishCounts: { meadow_minnow: 4 },
      releasedFishIds: ["meadow_minnow"],
      activityItems: {},
      activityRecords: {},
      activityNotes: {},
    });

    // 2. Reject invalid IDs (e.g. "constructor" / missing prefix:name) and reject mixing activityMutation with other fields or ifUnset.
    for (const badBody of [
      { activityMutation: { collection: { kind: "open", count: 5, opened: 0 } } },
      { activityMutation: { collection: { kind: "open", count: 1, opened: 0 }, itemDeltas: [{ id: "shell:scallop", delta: 1 }] } },
      { activityMutation: { itemDeltas: [{ id: "constructor", delta: 1 }] } },
      { activityMutation: { itemDeltas: [{ id: "no_colon_id", delta: 1 }] } },
      { weatherMode: "rain", activityMutation: { itemDeltas: [{ id: "mushroom:red", delta: 1 }] } },
      { ifUnset: true, activityMutation: { itemDeltas: [{ id: "mushroom:red", delta: 1 }] } },
      { activityMutation: { noteOps: [{ id: "constellation:custom", value: "a".repeat(MAX_ACTIVITY_NOTE_LEN + 1) }] } },
    ]) {
      nextBody = badBody;
      await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
      expect(writes.at(-1)).toEqual({ status: 400, body: { error: "invalid_request" } });
    }

    // 3. Concurrent-style host delta merge: two independent additions + unknown future prefix:name IDs preserved.
    nextBody = {
      activityMutation: {
        itemDeltas: [{ id: "mushroom:glow_cap", delta: 3 }, { id: "future:unknown_orb", delta: 2 }],
        recordOps: [{ id: "stele:forest_1", mode: "set", value: 1 }],
        noteOps: [{ id: "constellation:summer", value: "여름별|0-1,1-2" }],
      },
    };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)?.status).toBe(200);
    expect((writes.at(-1)?.body as TheWorldStateResponse).activityMutationResult).toEqual({ applied: true });

    nextBody = {
      activityMutation: {
        itemDeltas: [{ id: "shell:star_conch", delta: 1 }],
        recordOps: [{ id: "stone_tower:best", mode: "max", value: 7 }],
        noteOps: [{ id: "constellation:summer", value: "여름별자리|0-1,1-2,2-3" }],
      },
    };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const merged = writes.at(-1)?.body as TheWorldStateResponse;
    expect(merged.activityMutationResult).toEqual({ applied: true });
    expect(merged.state.activityItems).toEqual({
      "mushroom:glow_cap": 3,
      "future:unknown_orb": 2,
      "shell:star_conch": 1,
    });
    expect(merged.state.activityRecords).toEqual({
      "stele:forest_1": 1,
      "stone_tower:best": 7,
    });
    // Later note value wins.
    expect(merged.state.activityNotes).toEqual({
      "constellation:summer": "여름별자리|0-1,1-2,2-3",
    });

    // 4. Atomic craft succeeds when sufficient, and rejects atomically on insufficient items (no partial writes).
    nextBody = {
      activityMutation: {
        itemDeltas: [
          { id: "mushroom:glow_cap", delta: -2 },
          { id: "shell:star_conch", delta: -1 },
          { id: "snack:skewer", delta: 1 },
        ],
        recordOps: [{ id: "recipe:skewer", mode: "set", value: 1 }],
      },
    };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const crafted = writes.at(-1)?.body as TheWorldStateResponse;
    expect(crafted.activityMutationResult).toEqual({ applied: true });
    expect(crafted.state.activityItems).toEqual({
      "mushroom:glow_cap": 1,
      "future:unknown_orb": 2,
      "snack:skewer": 1,
    });

    const eventsBeforeFail = published.length;
    // Another client already used this slot. Do not spend its remaining ingredient.
    nextBody = { activityMutation: {
      itemDeltas: [{ id: "mushroom:glow_cap", delta: -1 }],
      recordOps: [{ id: "recipe:skewer", mode: "set", value: 1, expected: 0 }],
    } };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(writes.at(-1)?.body).toMatchObject({
      activityMutationResult: { applied: false, reason: "stale_activity" },
      state: { activityItems: { "mushroom:glow_cap": 1 } },
    });
    nextBody = {
      activityMutation: {
        itemDeltas: [
          { id: "mushroom:glow_cap", delta: -2 },
          { id: "snack:skewer", delta: 1 },
        ],
        recordOps: [{ id: "recipe:should_not_commit", mode: "set", value: 1 }],
      },
    };
    await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const failedCraft = writes.at(-1)?.body as TheWorldStateResponse;
    expect(failedCraft.activityMutationResult).toEqual({ applied: false, reason: "insufficient_items" });
    expect(failedCraft.state.activityItems["mushroom:glow_cap"]).toBe(1);
    expect(failedCraft.state.activityItems["snack:skewer"]).toBe(1);
    expect(failedCraft.state.activityRecords["recipe:should_not_commit"]).toBeUndefined();
    expect(published.length).toBe(eventsBeforeFail);
    // Wardrobe ownership and ingredient consumption must commit together, including on replay.
    const craftProp = async (quantity: number) => {
      nextBody = { activityMutation: {
        itemDeltas: [{ id: "future:unknown_orb", delta: -quantity }],
        wardrobe: { acquire: ["orb-lantern"] },
      } };
      await stateRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
      return writes.at(-1)?.body as TheWorldStateResponse;
    };
    const insufficient = await craftProp(3);
    expect(insufficient.state.wardrobe.owned).toEqual([]);
    expect(insufficient.state.activityItems["future:unknown_orb"]).toBe(2);
    expect((await craftProp(1)).state.wardrobe.owned).toEqual(["orb-lantern"]);
    expect((await craftProp(1)).activityMutationResult).toEqual({ applied: false, reason: "already_owned" });
    expect(JSON.parse(fs.readFileSync(worldStateFile, "utf8"))).toMatchObject({
      activityItems: { "future:unknown_orb": 1 }, wardrobe: { owned: ["orb-lantern"] },
    });
    feature.dispose();

    // 5. Caps enforced on ADD only; pre-existing disk values above cap are NOT truncated on READ,
    // while adding new types or stacking above cap is blocked and consuming still works.
    const overCapItems: Record<string, number> = {};
    for (let i = 0; i < MAX_ACTIVITY_ITEM_TYPES + 2; i += 1) {
      overCapItems[`item:k_${i}`] = i === 0 ? MAX_ACTIVITY_ITEM_STACK + 10 : 1;
    }
    const overCapRecords: Record<string, number> = {};
    for (let i = 0; i < MAX_ACTIVITY_RECORD_ENTRIES + 2; i += 1) {
      overCapRecords[`rec:k_${i}`] = 1;
    }
    const overCapNotes: Record<string, string> = {};
    for (let i = 0; i < MAX_ACTIVITY_NOTE_ENTRIES + 1; i += 1) {
      overCapNotes[`note:k_${i}`] = `n${i}`;
    }
    fs.writeFileSync(worldStateFile, JSON.stringify({
      ...legacyDisk,
      wardrobe: { owned: ["orb-lantern"], outfits: { admiral: { hand: "orb-lantern" } } },
      activityItems: overCapItems,
      activityRecords: overCapRecords,
      activityNotes: overCapNotes,
    }, null, 2), "utf8");

    const cappedFeature = createTheWorldFeature({
      consoleDataDir: tmpBase,
      events,
      listCommodoreTheaters: () => [],
      http: httpPort,
      security,
    });
    const cappedRoute = cappedFeature.routes.find((r) => r.path === THE_WORLD_STATE_PATH)!;
    const loadedCap = cappedFeature.stateStore!.readState();
    expect(Object.keys(loadedCap.state.activityItems).length).toBe(MAX_ACTIVITY_ITEM_TYPES + 2);
    expect(loadedCap.state.activityItems["item:k_0"]).toBe(MAX_ACTIVITY_ITEM_STACK + 10);
    expect(Object.keys(loadedCap.state.activityRecords).length).toBe(MAX_ACTIVITY_RECORD_ENTRIES + 2);
    expect(Object.keys(loadedCap.state.activityNotes).length).toBe(MAX_ACTIVITY_NOTE_ENTRIES + 1);

    // Adding a brand-new item ID is blocked; existing items preserved.
    nextBody = { activityMutation: { itemDeltas: [{ id: "item:brand_new", delta: 1 }] } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect((writes.at(-1)?.body as TheWorldStateResponse).activityMutationResult).toEqual({
      applied: false,
      reason: "item_type_cap",
    });

    // Adding to an already-over-cap stack is blocked, while consuming (-1) succeeds without truncating.
    nextBody = { activityMutation: { itemDeltas: [{ id: "item:k_0", delta: 1 }] } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect((writes.at(-1)?.body as TheWorldStateResponse).activityMutationResult).toEqual({
      applied: false,
      reason: "item_stack_cap",
    });

    nextBody = { activityMutation: { itemDeltas: [{ id: "item:k_0", delta: -1 }] } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const afterConsume = writes.at(-1)?.body as TheWorldStateResponse;
    expect(afterConsume.activityMutationResult).toEqual({ applied: true });
    expect(afterConsume.state.activityItems["item:k_0"]).toBe(MAX_ACTIVITY_ITEM_STACK + 9);

    // Adding a brand-new record or note past cap is blocked while preserving existing entries.
    nextBody = { activityMutation: { recordOps: [{ id: "rec:brand_new", mode: "set", value: 1 }] } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect((writes.at(-1)?.body as TheWorldStateResponse).activityMutationResult).toEqual({
      applied: false,
      reason: "record_entry_cap",
    });

    nextBody = { activityMutation: { noteOps: [{ id: "note:brand_new", value: "hello" }] } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect((writes.at(-1)?.body as TheWorldStateResponse).activityMutationResult).toEqual({
      applied: false,
      reason: "note_entry_cap",
    });

    // 6. clearActivityState must be standalone (400 when mixed) and clears only the 3 activity fields
    // while keeping existing world fields and unknown top-level disk fields intact.
    const mixedClearBodies: unknown[] = [
      { clearWardrobe: true },
      { clearActivityState: true, weatherMode: "clear" },
      { clearActivityState: true, ifUnset: true },
      { clearActivityState: true, activityMutation: { itemDeltas: [{ id: "item:k_0", delta: -1 }] } },
    ];
    for (const bad of mixedClearBodies) {
      nextBody = bad;
      await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
      expect(writes.at(-1)?.status).toBe(400);
    }

    const updatedAtBeforeClear = cappedFeature.stateStore!.readState().updatedAt;
    nextBody = { clearActivityState: true };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const clearedRes = writes.at(-1);
    expect(clearedRes?.status).toBe(200);
    const clearedBody = clearedRes?.body as TheWorldStateResponse;
    expect(clearedBody.state.activityItems).toEqual({});
    expect(clearedBody.state.activityRecords).toEqual({});
    expect(clearedBody.state.activityNotes).toEqual({});
    expect(clearedBody.state.weatherMode).toBe("sakura");
    expect(clearedBody.state.unlockedStamps).toEqual(["first_dive", "photo_snap"]);
    expect(clearedBody.state.caughtFishCounts).toEqual({ meadow_minnow: 4 });
    expect(clearedBody.updatedAt).toBeGreaterThan(updatedAtBeforeClear);

    // Legacy top-level unknown field & legacy world fields remained intact on disk.
    const finalDisk = JSON.parse(fs.readFileSync(worldStateFile, "utf8")) as Record<string, unknown>;
    expect(finalDisk.version).toBe(1);
    expect(finalDisk.weatherMode).toBe("sakura");
    expect(finalDisk.unlockedStamps).toEqual(["first_dive", "photo_snap"]);
    expect(finalDisk.caughtFishCounts).toEqual({ meadow_minnow: 4 });
    expect(finalDisk.activityItems).toEqual({});
    expect(finalDisk.activityRecords).toEqual({});
    expect(finalDisk.activityNotes).toEqual({});
    expect(finalDisk.futureTopLevel).toEqual({ preserved: true });
    expect(finalDisk.wardrobe).toEqual({ owned: ["orb-lantern"], outfits: { admiral: { hand: "orb-lantern" } } });

    // One locked slot must reject the whole replacement, including the pending gift.
    const target = "commodore:one";
    const replace = { head: "basic-hat-crown", hand: "orb-lantern" };
    nextBody = { activityMutation: { wardrobe: { target, replace: { ...replace, back: "basic-cape-aurora" } } } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect((writes.at(-1)?.body as TheWorldStateResponse).activityMutationResult).toEqual({ applied: false, reason: "collection_locked" });
    expect(JSON.parse(fs.readFileSync(worldStateFile, "utf8")).wardrobe).toEqual(finalDisk.wardrobe);
    nextBody = { activityMutation: { wardrobe: { target, replace } } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(JSON.parse(fs.readFileSync(worldStateFile, "utf8"))).toMatchObject({
      wardrobe: { outfits: { [target]: { full: true, ...replace } } },
      collection: { reactions: { one: "orb-lantern" } },
    });
    nextBody = { clearActivityState: true, clearWardrobe: true };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(JSON.parse(fs.readFileSync(worldStateFile, "utf8")).wardrobe).toEqual({ owned: [], outfits: {} });
    // A stamp reward can be worn without becoming inventory. Empty inventory must still reset the outfit.
    const basic = { target: "commanders:one", slot: "head", id: "basic-hat-flower-crown" };
    nextBody = { activityMutation: { wardrobe: { ...basic, slot: "back", id: "basic-cape-aurora" } } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect((writes.at(-1)?.body as TheWorldStateResponse).activityMutationResult).toEqual({ applied: false, reason: "collection_locked" });
    nextBody = { activityMutation: { wardrobe: basic } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(cappedFeature.stateStore!.readState().state).toMatchObject({
      wardrobe: { owned: [], outfits: { [basic.target]: { head: basic.id } } },
      collection: { collected: 0 },
    });
    nextBody = { clearActivityState: true, clearWardrobe: true };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    expect(JSON.parse(fs.readFileSync(worldStateFile, "utf8")).wardrobe).toEqual({ owned: [], outfits: {} });
    // Two clients try to open the same delivery. A restart must preserve exactly the
    // committed receipt and reset cannot replay the welcome boxes.
    cappedFeature.awardObjective("first");
    cappedFeature.awardObjective("first");
    expect(cappedFeature.stateStore!.readState().state.collection?.boxes).toBe(1);
    nextBody = { activityMutation: { collection: { kind: "open", count: 1, opened: 0 } } };
    await cappedRoute.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const opened = writes.at(-1)?.body as TheWorldStateResponse;
    expect(opened.activityMutationResult).toEqual({ applied: true, drops: opened.state.collection!.lastDrops });
    expect(opened.state.collection).toMatchObject({ boxes: 0, opened: 1 });
    cappedFeature.dispose();
    const resumed = createTheWorldFeature({ consoleDataDir: tmpBase, events, listCommodoreTheaters: () => [], http: httpPort, security });
    resumed.awardObjective("first");
    const route = resumed.routes.find(r => r.path === THE_WORLD_STATE_PATH)!;
    await route.handler({ req: fakeReq("POST"), res: fakeRes(), pathname: THE_WORLD_STATE_PATH });
    const stale = writes.at(-1)?.body as TheWorldStateResponse;
    expect(stale.activityMutationResult).toEqual({ applied: false, reason: "stale_collection" });
    expect(stale.state).toEqual(opened.state);
    expect(stale.state).not.toHaveProperty("collectionReceipts");
    // A failed state rename must not strand an already confirmed objective on restart.
    fs.renameSync(worldStateFile, worldStateFile + ".saved");
    fs.mkdirSync(worldStateFile);
    resumed.awardObjective("second");
    resumed.dispose();
    fs.rmdirSync(worldStateFile);
    fs.renameSync(worldStateFile + ".saved", worldStateFile);
    const recovered = createTheWorldFeature({ consoleDataDir: tmpBase, events, listCommodoreTheaters: () => [], http: httpPort, security });
    expect(recovered.stateStore!.readState().state.collection?.boxes).toBe(1);
    recovered.awardObjective("second");
    expect(recovered.stateStore!.readState().state.collection?.boxes).toBe(1);
    recovered.dispose();
  });
});
