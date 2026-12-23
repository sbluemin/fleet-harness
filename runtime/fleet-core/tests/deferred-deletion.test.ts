import { createObjectiveStorage } from "../features/objectives/host/storage.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createDeferredDeletionCoordinator, DeferredDeletionError } from "../features/workspace/host/deferred-deletion.js";
import { createCommodoreAgentSettings } from "../features/settings/host/agent-options.js";
import type { AgentOptionsData } from "@fleet-console/infra";
import { STATE_VERSION, type DurableConsoleState, type DurableDeletionTombstone } from "../features/workspace/host/durable-state.js";
import { createDurableJsonStore, type DurableJsonStore } from "@fleet-console/infra";
import { type ArchivedObjective, type ArchiveLifecycleEvent } from "../features/workspace/host/objective-archive-storage.js";
import { createObjectiveArchiveCoordinator } from "../features/workspace/host/objective-archive.js";
import { createObjectiveArchiveRouter } from "../features/workspace/host/objective-archive-routes.js";
import { createSanitizedOpDto, createObjectiveRecordsStore, type ObjectiveRecord } from "../features/objectives/host/records/objective-records-domain.js";
import type { TheaterRegistration } from "../features/workspace/host/theaters/theater-domain.js";

const THEATER: TheaterRegistration = {
  id: "theater",
  path: "/work/theater",
  realpath: "/work/theater",
  label: "theater",
  registeredAt: "2026-01-01T00:00:00.000Z",
  lastOpenedAt: "2026-01-01T00:00:00.000Z",
};

describe("deferred deletion coordinator", () => {
  it("returns the same receipt for repeated deletion and blocks recreation during grace", () => {
    const harness = createHarness();
    harness.objectiveRecords.create(makeObjective("op"));

    const first = harness.coordinator.deleteObjective("op");
    const repeated = harness.coordinator.deleteObjective("op");

    expect(repeated).toEqual(first);
    expect(harness.coordinator.hasPendingObjective("op")).toBe(true);
    expect(harness.events.filter((event) => event.channel === "objective:deleted")).toHaveLength(1);
  });

  it("restores legacy Theater tombstones as owner Objectives without a registry", async () => {
    const harness = createHarness();
    harness.objectiveRecords.create(makeObjective("op-a"));
    harness.objectiveRecords.create(makeObjective("op-b"));
    const deletion = legacyTheaterTombstone(harness.objectiveRecords.list());
    harness.objectiveRecords.replace([]);
    harness.coordinator.load([deletion]);

    const restored = await harness.coordinator.restore(deletion.deletionId);

    expect(restored).toEqual({ ok: true, kind: "theater", targetId: THEATER.id });
    expect(harness.objectiveRecords.listByTheater(THEATER.id).map((objectiveRecord) => objectiveRecord.id)).toEqual(["op-a", "op-b"]);
    expect(harness.events.filter((event) => event.channel === "objective:restored")).toHaveLength(2);
  });

  it("purges retired Theater settings without deleting the owning Commodore settings", async () => {
    const harness = createHarness();
    let data: AgentOptionsData = { claudeCodeTheaterSystemPrompts: { [THEATER.id]: { mode: "off", body: "private instructions" } } };
    const prompts = createCommodoreAgentSettings({ load: () => data, update: (mutate) => (data = mutate(data)) });
    prompts.migrate([{ commodoreId: "c1", theaterIds: [THEATER.id] }]);
    harness.beforePurge.value = (_nodes, tombstone) => { if (tombstone.kind === "theater") prompts.purge(tombstone.targetId); };
    const deletion = legacyTheaterTombstone();
    harness.coordinator.load([deletion]);
    expect(data.claudeCodeCommodoreSystemPrompts?.c1).toEqual({ mode: "off", body: "private instructions" });
    await harness.coordinator.restore(deletion.deletionId);
    const again = legacyTheaterTombstone();
    harness.coordinator.load([again]);
    harness.clock.value = again.expiresAt;
    harness.coordinator.sweepExpired();
    expect(data.claudeCodeTheaterSystemPrompts).toBeUndefined();
    expect(data.claudeCodeCommodoreSystemPrompts?.c1).toEqual({ mode: "off", body: "private instructions" });
  });

  it("rolls memory back when the durable save fails", () => {
    const harness = createHarness();
    harness.objectiveRecords.create(makeObjective("op"));
    harness.failSave.value = true;

    expect(() => harness.coordinator.deleteObjective("op")).toThrow("save_failed");
    expect(harness.objectiveRecords.get("op")).not.toBeNull();
    expect(harness.coordinator.list()).toEqual([]);
    expect(harness.events).toEqual([]);
  });

  it("rejects restore after expiry and purges on a startup sweep", async () => {
    const harness = createHarness();
    harness.objectiveRecords.create(makeObjective("op"));
    const deletion = harness.coordinator.deleteObjective("op");
    if (!deletion) throw new Error("expected deletion");
    harness.clock.value = deletion.expiresAt;

    await expect(harness.coordinator.restore(deletion.deletionId)).rejects.toMatchObject({ status: 404 } satisfies Partial<DeferredDeletionError>);
    expect(harness.coordinator.list()).toEqual([]);
    expect(harness.events.some((event) => event.channel === "objective:purged")).toBe(true);

    const startup = createHarness();
    startup.clock.value = 10_000;
    startup.coordinator.load([makeExpiredTombstone()]);
    startup.coordinator.sweepExpired();
    expect(startup.coordinator.list()).toEqual([]);
    expect(startup.events).toEqual([expect.objectContaining({ channel: "objective:purged" })]);
  });
});

describe("Objective archive persistence and deletion", () => {
  it("batches sanitized descriptions in order and observes archive and restore immediately", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      h.objectiveRecords.create({ ...makeObjective("parent"), session: { harness: "claude-code", id: "provider-session" } });
      h.save();
      let currentMode: "swarm" | "solo" = "swarm";
      const router = createObjectiveArchiveRouter({
        archive: h.archive, isAuthorized: () => false, readJsonBody: async () => null,
        sanitize: (node) => createSanitizedOpDto(node, { includeSessionNames: true }),
        executionModeOf: (id) => (id === "parent" ? currentMode : undefined),
        writeJson: (res, status, body) => Object.assign(res, { status, body }),
      });
      const request = async (ids: string[], method = "GET") => {
        const pathname = "/api/v1/objectives/records/archive/descriptions";
        const url = pathname + "?" + new URLSearchParams(ids.map((id): [string, string] => ["objectiveId", id]));
        const res: { status?: number; body?: unknown } = {};
        expect(await router({ req: { method, url } as never, res: res as never, pathname })).toBe(true);
        return res;
      };
      const check = async (location: string) => {
        const response = await request(["parent", "missing", "parent"]);
        const parent = { objectiveId: "parent", description: { location, rootObjectiveId: "parent", executionMode: currentMode, objectiveRecord: { executionMode: currentMode } } };
        expect(response).toMatchObject({ status: 200, body: { descriptions: [
          parent, { objectiveId: "missing", description: null }, parent,
        ] } });
        expect(JSON.stringify(response)).not.toContain("provider-session");
      };
      await check("active");
      const receipt = await h.archive.archive("parent");
      await check("archived");
      currentMode = "solo";
      await h.archive.undoArchive(receipt);
      await check("active");
      expect((await request(["parent"], "POST")).status).toBe(405);
      expect((await request(Array(48).fill("parent"))).status).toBe(200);
      for (const ids of [[], ["parent", ""], ["x".repeat(129)], Array(49).fill("parent")]) {
        expect(await request(ids)).toEqual({ status: 400, body: { error: "invalid_archive_request" } });
      }
    });
  });

  // 기존 유예 삭제 시험은 두 파일 이동·자식 세션 보존·복원 경계를 거치지 않는다.
  it("parks an Objective with its child sessions and restores the complete dormant record", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      h.objectiveRecords.create({ ...makeObjective("parent"), ...({ session: { harness: "claude-code", id: "provider-session", transcriptPath: "/private/transcript" } }) });
      h.objectiveRecords.createChild({ parentObjectiveId: "parent", childSessionId: "11111111-1111-4111-8111-111111111111", ...({ session: { harness: "claude-code", sessionName: "표시용 구성원", id: "private-child-session", transcriptPath: "/private/child-transcript" } }) });
      h.save();
      await expect(h.archive.archive("11111111-1111-4111-8111-111111111111")).rejects.toThrow("child_session_not_closable");
      const receipt = await h.archive.archive("parent");
      expect(h.stopped).toEqual(["parent", "11111111-1111-4111-8111-111111111111"]);
      expect(h.objectiveRecords.list()).toEqual([]);
      expect(h.archive.describe("11111111-1111-4111-8111-111111111111")?.location).toBe("archived");
      expect(h.objectiveRecords.get("11111111-1111-4111-8111-111111111111")).toBeNull();
      expect(h.events.map((event) => event.channel)).toEqual(["objective:archived"]);
      expect(() => h.objectiveRecords.create(makeObjective("11111111-1111-4111-8111-111111111111"))).toThrow("objectiveRecord_exists");
      expect(JSON.parse(fs.readFileSync(path.join(directory, "state.json"), "utf8")).objectiveRecords).toBeUndefined();
      const saved = JSON.parse(fs.readFileSync(path.join(directory, "commodore/owner/objectives/archive.json"), "utf8"));
      expect(saved.entries).toEqual([{ objectiveId: "parent", archiveId: receipt.archiveId, archivedAt: receipt.archivedAt }]);
      const objectiveFile = path.join(directory, "commodore/owner/objectives/parent/objective.json");
      expect(JSON.parse(fs.readFileSync(objectiveFile, "utf8")).sessions[0].session.id).toBe("private-child-session");
      h.storage.board.save("c1", { ...h.storage.board.list("c1")[0]!, note: "archived note", missions: [{ id: "m1", text: "retain", records: [{ at: 1, lines: ["proof"] }] }] } as never);
      expect(JSON.parse(fs.readFileSync(objectiveFile, "utf8")).note).toBe("archived note");
      expect(fs.readFileSync(path.join(directory, "commodore/owner/objectives/archive.json"), "utf8")).not.toContain("archived note");
      expect(JSON.stringify(saved)).not.toMatch(/"(?:payload|geometry|theaterId|pluginId|userQuestions|resumeAvailable|launchKey)"\s*:/);
      const routerFor = (archive: typeof h.archive) => createObjectiveArchiveRouter({ archive, isAuthorized: () => false,
        readJsonBody: async <T,>() => ({}) as T, sanitize: (node) => createSanitizedOpDto(node, { includeSessionNames: true }),
        writeJson: (res, status, body) => Object.assign(res, { status, body }),
      });
      const router = routerFor(h.archive);
      const readback: { status?: number; body?: unknown } = {};
      await router({ req: { method: "GET" } as never, res: readback as never, pathname: "/api/v1/objectives/records/parent/describe" });
      expect(readback.status).toBe(200);
      expect(JSON.stringify(readback.body)).not.toMatch(/provider-session|private-child-session|\/private\//);
      expect(JSON.stringify(readback.body)).toContain("표시용 구성원");
      expect(h.archive.describe("11111111-1111-4111-8111-111111111111")?.objectiveRecord.note).toBe("archived note");
      const denied: { status?: number } = {};
      await router({ req: { method: "POST" } as never, res: denied as never, pathname: "/api/v1/objectives/records/child/restore" });
      expect(denied.status).toBe(401);
      expect(h.objectiveRecords.get("11111111-1111-4111-8111-111111111111")).toBeNull();
      const expectDescriptions = async (route: typeof router, expected: unknown) => {
        const ids = ["parent", "11111111-1111-4111-8111-111111111111"];
        const get = async (path: string) => {
          const res: { status?: number; body?: unknown } = {};
          const url = "/api/v1/objectives/records/" + path;
          await route({ req: { method: "GET", url } as never, res: res as never, pathname: url.split("?")[0]! });
          expect(res.status).toBe(200);
          return res.body;
        };
        const descriptions = await Promise.all(ids.map(async (objectiveId) => ({
          objectiveId, description: await get(objectiveId + "/describe"),
        })));
        for (const row of descriptions) expect(row.description).toEqual(expected);
        expect(await get("archive/descriptions?objectiveId=" + ids.join("&objectiveId="))).toEqual({ descriptions });
      };
      await expectDescriptions(router, readback.body);
      const restarted = createArchiveHarness(directory);
      expect(restarted.archive.listArchived().total).toBe(1);
      expect(restarted.objectiveRecords.list()).toEqual([]);
      expect(restarted.storage.board.list("c1")[0]).toMatchObject({ note: "archived note", missions: [{ id: "m1", records: [{ lines: ["proof"] }] }] });
      const restored = await restarted.archive.undoArchive(receipt);
      expect(restored.rootObjectiveId).toBe("parent");
      expect(restored.objectiveRecords.map((node) => node.id).sort()).toEqual(["parent"]);
      expect(restored.objectiveRecords.every((node) => node.restoredDormant === true)).toBe(true);
      expect(restarted.objectiveRecords.get("parent")?.session).toEqual({ harness: "claude-code", id: "provider-session", transcriptPath: "/private/transcript" });
      expect(restarted.objectiveRecords.get("11111111-1111-4111-8111-111111111111")?.restoredDormant).toBe(true);
      expect(restarted.objectiveRecords.list()).toHaveLength(1);
      expect(restarted.storage.board.list("c1")[0]?.note).toBe("archived note");
      expect(() => restarted.storage.board.forget("c1", "parent")).toThrow("archive_recovery_required");
      expect(restarted.archive.listArchived().entries).toEqual([]);
      await restarted.archive.archive("parent");
      const confirm = restarted.archive.previewPurge("parent");
      await expect(restarted.archive.purge({ ...confirm, revision: confirm.revision - 1 })).rejects.toThrow("archive_revision_conflict");
      const pending = await restarted.archive.purge(confirm);
      expect(restarted.events.filter((event) => event.channel === "objective:purged")).toEqual([]);
      restarted.clock.value = pending.purgeAt;
      await restarted.archive.sweepExpired();
      await expectDescriptions(routerFor(restarted.archive), null);
      expect(restarted.events.filter((event) => event.channel === "objective:purged").map((event) => event.objectiveId).sort()).toEqual(["parent"]);
      expect(restarted.archive.describe("parent")).toBeNull();
      expect(restarted.archive.describe("11111111-1111-4111-8111-111111111111")).toBeNull();
      expect(createArchiveHarness(directory).archive.describe("parent")).toBeNull();
      expect(fs.existsSync(path.dirname(objectiveFile))).toBe(false);
      expect(() => restarted.storage.board.save("c1", { id: "parent", note: "late", missions: [], rank: 0 })).toThrow("archive_recovery_required");
    });
  });

  // 유예 삭제는 기존 tombstone과 다르다. 새 지원 경로의 핵심은 만료 전 디스크 불변·재기동 취소·원자적인 일괄 확정이다.
  it("keeps pending batches intact on disk, cancels on undo or restart, and commits the exact batch atomically", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      h.objectiveRecords.create(makeObjective("a"));
      h.objectiveRecords.create(makeObjective("b"));
      h.objectiveRecords.createChild({ parentObjectiveId: "a", childSessionId: "11111111-1111-4111-8111-111111111111", ...({ session: { harness: "claude-code", id: "secret", sessionName: "구성원 이름" } }) });
      h.save();
      await h.archive.archive("a"); await h.archive.archive("b");
      const files = ["state.json", "commodore/owner/objectives/archive.json"].map((name) => path.join(directory, name));
      const before = files.map((file) => fs.readFileSync(file, "utf8"));
      const stale = h.archive.previewBatch(["a", "b"]);
      await expect(h.archive.purge({ ...stale, objectiveIds: ["a", "a"] })).rejects.toThrow("invalid_archive_request");
      const pending = await h.archive.purge(stale);
      expect(files.map((file) => fs.readFileSync(file, "utf8"))).toEqual(before);
      expect(h.archive.listArchived().pendingPurges).toEqual([expect.objectContaining({ objectiveIds: ["a", "b"], purgeId: pending.purgeId })]);
      await expect(h.archive.restore("a")).rejects.toThrow("pending_deletion");
      expect(() => h.deletion.deleteObjective("a")).toThrow("objectiveRecord_busy");
      await expect(h.archive.purge(stale)).rejects.toThrow("archive_revision_conflict");
      await h.archive.undoPurge(pending.purgeId);
      h.clock.value = pending.purgeAt;
      await h.archive.sweepExpired();
      expect(files.map((file) => fs.readFileSync(file, "utf8"))).toEqual(before);
      const abandoned = await h.archive.purge(h.archive.previewBatch(["a", "b"]));
      h.archive.dispose(); // 종료와 크래시 모두 메모리 보류를 잃고 디스크 원본만 읽는다.
      const restarted = createArchiveHarness(directory);
      restarted.clock.value = abandoned.purgeAt + 60_000;
      await restarted.archive.sweepExpired();
      expect(restarted.archive.listArchived().entries.map((entry) => entry.objectiveRecord.id).sort()).toEqual(["a", "b"]);
      expect(restarted.archive.listArchived().pendingPurges).toEqual([]);
      expect(restarted.archive.describe("11111111-1111-4111-8111-111111111111")?.objectiveRecord?.sessions?.[0]?.session).toEqual({ harness: "claude-code", id: "secret", sessionName: "구성원 이름" });
      await expect(restarted.archive.restoreBatch({ ...restarted.archive.previewBatch(["a", "b"]), objectiveIds: ["a", "missing"] })).rejects.toThrow("unknown_objectiveRecord");
      expect(restarted.objectiveRecords.list()).toEqual([]);
      await expect(restarted.archive.purge(stale)).rejects.toThrow("archive_revision_conflict");
      const restored = await restarted.archive.restoreBatch(restarted.archive.previewBatch(["a", "b"]));
      expect(restored.objectiveRecords.map((node) => node.id).sort()).toEqual(["a", "b"]);
      expect(restored.objectiveRecords.every((node) => node.restoredDormant === true)).toBe(true);
      expect(restored.objectiveRecords[0]?.sessions?.[0]?.restoredDormant).toBe(true);
      await restarted.archive.archive("a"); await restarted.archive.archive("b");
      const final = await restarted.archive.purge(restarted.archive.previewBatch(["a", "b"]));
      restarted.clock.value = final.purgeAt - 1;
      await restarted.archive.sweepExpired();
      expect(restarted.archive.listArchived().total).toBe(2);
      restarted.clock.value = final.purgeAt;
      await expect(restarted.archive.undoPurge(final.purgeId)).rejects.toThrow("archive_undo_conflict");
      restarted.fault.finalize = true;
      await expect(restarted.archive.sweepExpired()).rejects.toThrow("archive_finalize_failed");
      expect(restarted.events.filter((event) => event.channel === "objective:purged")).toEqual([]);
      const recovered = createArchiveHarness(directory);
      recovered.archive.flushEvents();
      expect(recovered.archive.listArchived().entries).toEqual([]);
      expect(recovered.events.filter((event) => event.channel === "objective:purged").map((event) => event.objectiveId).sort()).toEqual(["a", "b"]);
      expect(recovered.archive.describe("11111111-1111-4111-8111-111111111111")).toBeNull();
      recovered.archive.dispose(); restarted.archive.dispose();
    });
  });

  it("recovers a durable move before publishing either storage location after a crash", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      h.objectiveRecords.create(makeObjective("op")); h.save();
      h.fault.state = true;
      await expect(h.archive.archive("op")).rejects.toThrow("state_write_failed");
      expect(() => h.save()).toThrow("archive_recovery_required");
      expect(h.events).toEqual([]);
      const recovered = createArchiveHarness(directory);
      expect(recovered.objectiveRecords.get("op")).toBeNull();
      expect(recovered.archive.describe("op")?.location).toBe("archived");
      recovered.fault.finalize = true;
      await expect(recovered.archive.restore("op")).rejects.toThrow("archive_finalize_failed");
      const restored = createArchiveHarness(directory);
      expect(restored.objectiveRecords.get("op")).not.toBeNull();
      expect(restored.archive.listArchived().total).toBe(0);
      expect(restored.objectiveRecords.list()).toHaveLength(1);
    });
  });

  it("deletes archived clusters through grace and purge, preserving original locations on Theater undo", async () => {
    await withArchiveDirectory(async (directory) => {
      let h = createArchiveHarness(directory, true);
      h.objectiveRecords.create({ ...makeObjective("parent"), cwd: THEATER.path });
      h.objectiveRecords.createChild({ parentObjectiveId: "parent", childSessionId: "11111111-1111-4111-8111-111111111111" }); h.save();
      await h.archive.archive("parent");
      const archived = h.storage.entries();
      const theaterDeletion = { ...legacyTheaterTombstone(archived.map((entry) => entry.objectiveRecord)), archived: Object.fromEntries(archived.map((entry) => [entry.objectiveRecord.id, { archiveId: entry.archiveId, archivedAt: entry.archivedAt }])) };
      h.save([theaterDeletion], []); h.deletion.load([theaterDeletion]);
      const objectiveFile = path.join(directory, "commodore/owner/objectives/parent/objective.json");
      expect(fs.existsSync(objectiveFile)).toBe(true);
      h.storage.board.save("c1", { ...h.storage.board.list("c1")[0]!, note: "grace preserved" });
      const index = JSON.parse(fs.readFileSync(path.join(directory, "commodore/owner/objectives/archive.json"), "utf8"));
      expect(index.deletions[0].objectiveIds).toEqual(["parent"]);
      expect(index.deletions[0]).not.toHaveProperty("objectives");
      const locationOwnerIndex = JSON.parse(fs.readFileSync(path.join(directory, "commodore/location-owner/objectives/archive.json"), "utf8"));
      expect(locationOwnerIndex.deletions[0].objectiveIds).toEqual([]);
      expect(JSON.parse(fs.readFileSync(objectiveFile, "utf8")).cwd).toBe(THEATER.path);
      expect(() => h.storage.board.forget("c1", "parent")).toThrow("archive_recovery_required");
      h = createArchiveHarness(directory, true);
      expect(JSON.parse(fs.readFileSync(path.join(directory, "state.json"), "utf8"))).not.toHaveProperty("theaters");
      expect(h.deletion.list()).toHaveLength(1);
      await h.deletion.restore(theaterDeletion.deletionId);
      expect(h.storage.board.list("c1")[0]?.note).toBe("grace preserved");
      expect(JSON.parse(fs.readFileSync(objectiveFile, "utf8")).note).toBe("grace preserved");
      expect(h.objectiveRecords.get("parent")).toBeNull();
      expect(h.objectiveRecords.get("11111111-1111-4111-8111-111111111111")).toBeNull();
      expect(h.archive.describe("11111111-1111-4111-8111-111111111111")?.location).toBe("archived");
      expect(h.archive.describe("parent")?.objectiveRecord).toMatchObject({ commodoreId: "c1", cwd: THEATER.path, theaterId: THEATER.id });
      await h.archive.archive("parent");
      const deletion = h.deletion.deleteObjective("parent")!;
      expect(h.archive.listArchived().total).toBe(0);
      await expect(h.archive.access("11111111-1111-4111-8111-111111111111")).rejects.toThrow("pending_deletion");
      h.clock.value = deletion.expiresAt;
      h.deletion.sweepExpired();
      expect(h.purged).toEqual(["parent"]);
      const boot = createArchiveHarness(directory, true);
      expect(boot.archive.listArchived().total).toBe(0);
      expect(boot.deletion.list()).toEqual([]);
      expect(boot.objectiveRecords.list()).toEqual([]);
      expect(fs.existsSync(path.dirname(objectiveFile))).toBe(false);
      expect(fs.readFileSync(path.join(directory, "commodore", "owner", "objectives", "archive.json"), "utf8")).not.toContain('"id": "parent"');
    });
  });

  it("refuses corrupt or conflicting stores instead of replacing them with empty state", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory); h.objectiveRecords.create(makeObjective("op")); h.save();
      await h.archive.archive("op");
      const archiveFile = path.join(directory, "commodore", "owner", "objectives", "archive.json");
      const intact = fs.readFileSync(archiveFile, "utf8");
      const nativeOpen = fs.openSync.bind(fs);
      const busy = vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof fs.openSync>) => {
        if (String(args[0]) === archiveFile) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        return nativeOpen(...args);
      });
      try {
        const failed = createArchiveHarness(directory);
        expect(failed.storage.blocked()).toBe(false);
        expect(failed.storage.board.list("c1")).toEqual([]);
        expect(() => failed.storage.board.save("c1", { id: "during-busy", pending: true, rank: 0, note: "", missions: [] })).toThrow("objective_owner_recovery_required");
        expect(fs.readFileSync(archiveFile, "utf8")).toBe(intact);
      } finally { busy.mockRestore(); }
      const afterBusy = createArchiveHarness(directory);
      expect(fs.readFileSync(archiveFile, "utf8")).toBe(intact);
      expect(afterBusy.storage.entries().map((row) => row.objectiveRecord.id)).toContain("op");
      fs.unlinkSync(archiveFile);
      const objectiveFile = path.join(directory, "commodore", "owner", "objectives", "op", "objective.json");
      const objectiveBytes = fs.readFileSync(objectiveFile, "utf8");
      const missingIndex = createArchiveHarness(directory);
      expect(missingIndex.storage.blocked()).toBe(false);
      expect(missingIndex.storage.board.directory("c1")).toBe(path.dirname(archiveFile));
      expect(missingIndex.storage.board.list("c1").map((row) => row.id)).not.toContain("op");
      expect(() => missingIndex.storage.board.save("c1", { id: "new", pending: true, rank: 0, note: "", missions: [] })).not.toThrow();
      expect(fs.readFileSync(objectiveFile, "utf8")).toBe(objectiveBytes);
      if (fs.existsSync(archiveFile)) expect(JSON.parse(fs.readFileSync(archiveFile, "utf8")).entries ?? []).not.toContainEqual(expect.objectContaining({ objectiveId: "op" }));
      fs.writeFileSync(archiveFile, intact);
      fs.writeFileSync(archiveFile, "{broken");
      const brokenIndex = createArchiveHarness(directory);
      expect(brokenIndex.storage.blocked()).toBe(false);
      expect(brokenIndex.storage.board.directory("c1")).toBe(path.dirname(archiveFile));
      expect(brokenIndex.storage.board.list("c1").map((row) => row.id)).not.toContain("op");
      expect(fs.readFileSync(objectiveFile, "utf8")).toBe(objectiveBytes);
      expect(fs.readFileSync(path.join(path.dirname(archiveFile), ".archive-migration", `${createHash("sha256").update("{broken").digest("hex")}.json`), "utf8")).toBe("{broken");
      expect(() => brokenIndex.storage.board.save("c1", { id: "added", pending: true, rank: 0, note: "", missions: [] })).not.toThrow();
      const brokenRestart = createArchiveHarness(directory);
      expect(brokenRestart.storage.board.list("c1").map((row) => row.id)).toContain("added");
      expect(brokenRestart.storage.board.list("c1").map((row) => row.id)).not.toContain("op");
      const recovered = fs.readFileSync(archiveFile, "utf8");
      expect(recovered).not.toContain("owner_recovery_required");
      const stable = createArchiveHarness(directory);
      expect(fs.readFileSync(archiveFile, "utf8")).toBe(recovered);
      expect(stable.storage.board.list("c1").map((row) => row.id)).toContain("added");
      const otherDir = path.join(directory, "commodore", "other", "objectives");
      fs.mkdirSync(path.join(otherDir, "kept"), { recursive: true });
      fs.writeFileSync(path.join(otherDir, "groups.json"), JSON.stringify({ groups: [] }));
      fs.writeFileSync(path.join(otherDir, "archive.json"), JSON.stringify({ revision: 0, entries: [], deletions: [], events: [] }));
      fs.writeFileSync(path.join(otherDir, "kept", "objective.json"), JSON.stringify({ id: "kept", cwd: directory, title: "Kept", rank: 1, note: "", missions: [], ts: { createdAt: 1, updatedAt: 1 }, session: { harness: "claude-code", id: "kept-session" } }));
      const pairedStore = createDurableJsonStore<DurableConsoleState>({ filePath: path.join(directory, "state.json"), lockDir: null, sensitivity: "sensitive", sanitize: (value) => value as DurableConsoleState });
      const openHeld = fs.openSync.bind(fs);
      const blockHeld = vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof fs.openSync>) => {
        if (String(args[0]) === archiveFile) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        return openHeld(...args);
      });
      try {
        const paired = createObjectiveStorage({ directory, stateStore: pairedStore, owners: () => [
          { directory: path.dirname(archiveFile), commodoreId: "c1", legacyTheaterId: THEATER.id, legacyCwd: directory, theaterIdOf: () => THEATER.id },
          { directory: otherDir, commodoreId: "c2", legacyTheaterId: "t2", legacyCwd: directory, theaterIdOf: () => THEATER.id },
        ] });
        const loaded = paired.load();
        paired.board.list("c1");
        const beforeHeld = fs.readFileSync(archiveFile, "utf8");
        const kept = loaded.objectiveRecords.find((node) => node.id === "kept");
        expect(kept?.commodoreId).toBe("c2");
        paired.save({ ...loaded, objectiveRecords: [...loaded.objectiveRecords.map((node) => node.id === "kept" ? { ...node, title: "saved while neighbor held" } : node), { ...kept!, id: "ghost-held", commodoreId: "c1" }] });
        expect(paired.blocked()).toBe(false);
        expect(fs.readFileSync(archiveFile, "utf8")).toBe(beforeHeld);
        expect(JSON.parse(fs.readFileSync(path.join(otherDir, "kept", "objective.json"), "utf8")).title).toBe("saved while neighbor held");
      } finally { blockHeld.mockRestore(); }
      const lateFile = path.join(path.dirname(archiveFile), "added", "objective.json");
      const lateBytes = fs.readFileSync(lateFile);
      const late = createObjectiveStorage({ directory, stateStore: pairedStore, owners: () => [
        { directory: path.dirname(archiveFile), commodoreId: "c1", legacyTheaterId: THEATER.id, legacyCwd: directory, theaterIdOf: () => THEATER.id },
        { directory: otherDir, commodoreId: "c2", legacyTheaterId: "t2", legacyCwd: directory, theaterIdOf: () => THEATER.id },
      ] });
      const failLate = vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof fs.openSync>) => {
        if (String(args[0]) === archiveFile) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        return openHeld(...args);
      });
      let lateLoaded: DurableConsoleState;
      try { lateLoaded = late.load(); } finally { failLate.mockRestore(); }
      expect(late.board.list("c1").map((row) => row.id)).toContain("added");
      expect(() => late.board.save("c1", { id: "during-late", pending: true, rank: 0, note: "", missions: [] })).toThrow("objective_owner_recovery_required");
      late.save({ ...lateLoaded, objectiveRecords: lateLoaded.objectiveRecords.filter((node) => node.commodoreId !== "c1").map((node) => node.id === "kept" ? { ...node, title: "saved after neighbor recovered" } : node) });
      expect(fs.readFileSync(lateFile)).toEqual(lateBytes);
      const cutDir = path.join(directory, "commodore", "cut", "objectives");
      fs.mkdirSync(path.join(cutDir, "doomed"), { recursive: true });
      fs.writeFileSync(path.join(cutDir, "groups.json"), JSON.stringify({ groups: [{ id: "g-cut", name: "Cut", color: "blue", order: 0, createdAt: 1 }] }));
      fs.writeFileSync(path.join(cutDir, "archive.json"), JSON.stringify({ revision: 0, entries: [], deletions: [], events: [] }));
      fs.writeFileSync(path.join(cutDir, "doomed", "objective.json"), JSON.stringify({ id: "doomed", cwd: directory, title: "Doomed", rank: 1, note: "", missions: [], ts: { createdAt: 1, updatedAt: 1 }, session: { harness: "claude-code", id: "doomed-session" } }));
      const cutOwner = () => [{ directory: cutDir, commodoreId: "c3", legacyTheaterId: THEATER.id, legacyCwd: directory, theaterIdOf: () => THEATER.id }];
      const cut = createObjectiveStorage({ directory, stateStore: pairedStore, owners: cutOwner });
      const cutLoaded = cut.load();
      cut.save({ ...cutLoaded, objectiveRecords: cutLoaded.objectiveRecords.filter((node) => node.id !== "doomed") });
      const cutRestart = createObjectiveStorage({ directory, stateStore: pairedStore, owners: cutOwner }).load();
      expect(cutRestart.objectiveRecords.map((node) => node.id)).not.toContain("doomed");
      expect(fs.existsSync(path.join(cutDir, "doomed", "objective.json"))).toBe(false);
    });
  });

  it("skips folders whose names cannot be Objective ids instead of holding the whole board", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      h.objectiveRecords.create(makeObjective("parent"));
      h.save();
      await h.archive.archive("parent");
      h.objectiveRecords.create(makeObjective("active"));
      h.save();
      const board = path.join(directory, "commodore/owner/objectives");
      const strays = ["~", "stray folder"].map((name) => path.join(board, name));
      for (const stray of strays) {
        fs.mkdirSync(path.join(stray, ".claude"), { recursive: true });
        fs.writeFileSync(path.join(stray, ".claude", "settings.json"), "{}");
        fs.writeFileSync(path.join(stray, "settings.json.bak"), "{}");
      }
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const restarted = createArchiveHarness(directory);
        expect(restarted.storage.ownerRecoveryRequired("c1")).toBe(false);
        expect(restarted.storage.board.list("c1").map((row) => row.id).sort()).toEqual(["active", "parent"]);
        expect(restarted.archive.describe("parent")?.location).toBe("archived");
        expect(() => restarted.storage.assertTheatersMutable("c1")).not.toThrow();
        restarted.objectiveRecords.create(makeObjective("after"));
        restarted.save();
        expect(createArchiveHarness(directory).storage.board.list("c1").map((row) => row.id).sort()).toEqual(["active", "after", "parent"]);
        expect(warn.mock.calls.flat().join("\n")).toContain('skipped non-objective folder "~"');
      } finally { warn.mockRestore(); }
      for (const stray of strays) {
        expect(fs.readFileSync(path.join(stray, ".claude", "settings.json"), "utf8")).toBe("{}");
        expect(fs.readFileSync(path.join(stray, "settings.json.bak"), "utf8")).toBe("{}");
      }
    });
  });

  it("purges only expired archived roots and leaves manual undo, active, and re-archived entries", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      const day = 86_400_000;
      const start = 5_000_000_000;
      h.clock.value = start;
      h.objectiveRecords.create(makeObjective("live"));
      h.objectiveRecords.create(makeObjective("old"));
      h.objectiveRecords.createChild({ parentObjectiveId: "old", childSessionId: "11111111-1111-4111-8111-111111111111" });
      h.objectiveRecords.create(makeObjective("young"));
      h.objectiveRecords.create(makeObjective("held"));
      h.objectiveRecords.create(makeObjective("reborn"));
      h.objectiveRecords.create(makeObjective("future"));
      h.save();
      await h.archive.archive("old");
      await h.archive.archive("held");
      await h.archive.archive("reborn");
      h.clock.value = start + 30 * day - 1;
      await h.archive.archive("young");
      h.clock.value = start + 30 * day + 5_000;
      await h.archive.archive("future");
      h.clock.value = start + 30 * day;
      await h.archive.restore("reborn");
      await h.archive.archive("reborn");
      const pending = await h.archive.purge(h.archive.previewPurge("held"));
      await h.archive.sweepRetention();
      expect(h.archive.listArchived().entries.map((entry) => entry.objectiveRecord.id).sort()).toEqual(["future", "held", "old", "reborn", "young"]);

      h.retention.days = 1;
      await h.archive.sweepRetention();
      expect(h.archive.describe("old")).toBeNull();
      expect(h.archive.describe("11111111-1111-4111-8111-111111111111")).toBeNull();
      expect(h.events.filter((event) => event.channel === "objective:purged").map((event) => event.objectiveId)).toEqual(["old"]);
      expect(h.archive.listArchived().entries.map((entry) => entry.objectiveRecord.id).sort()).toEqual(["future", "held", "reborn", "young"]);
      expect(h.objectiveRecords.get("live")?.id).toBe("live");
      await h.archive.undoPurge(pending.purgeId);
      expect(h.archive.describe("held")?.location).toBe("archived");

      // 허용 밖(0·366)은 꺼짐으로 취급해 지우지 않는다.
      h.retention.days = 0;
      h.clock.value += 14 * day;
      await h.archive.sweepRetention();
      expect(h.archive.describe("young")?.location).toBe("archived");
      h.retention.days = 366;
      await h.archive.sweepRetention();
      expect(h.archive.describe("young")?.location).toBe("archived");

      h.retention.days = null;
      const before = h.scheduled.length;
      await h.archive.startRetention();
      expect(h.archive.describe("young")?.location).toBe("archived");
      const armed = h.scheduled.slice(before).find((item) => item.delay === 60_000);
      expect(armed?.delay).toBe(60_000);
      h.retention.days = 14;
      armed?.run();
      await h.archive.sweepRetention();
      expect(h.archive.describe("young")).toBeNull();
      h.objectiveRecords.create(makeObjective("fresh"));
      await h.archive.archive("fresh");
      const next = h.scheduled.filter((item) => item.delay === 60_000).at(-1);
      const armedCount = h.scheduled.filter((item) => item.delay === 60_000).length;
      h.archive.dispose();
      expect(h.cleared.has(next?.handle)).toBe(true);
      next?.run();
      await h.archive.sweepRetention();
      expect(h.scheduled.filter((item) => item.delay === 60_000)).toHaveLength(armedCount);
      expect(h.archive.describe("fresh")?.location).toBe("archived");
    });
  });

  it("arms the next retention check only after the in-flight sweep, including one blocked by stop", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      const day = 86_400_000;
      h.clock.value = 5_000_000_000;
      h.objectiveRecords.create(makeObjective("blocker"));
      h.objectiveRecords.create(makeObjective("old"));
      h.save();
      await h.archive.archive("old");
      h.clock.value += 30 * day;
      h.retention.days = 30;
      let release: () => void = () => {};
      h.stopGate.current = new Promise<void>((resolve) => { release = resolve; });
      const archiving = h.archive.archive("blocker");
      await vi.waitFor(() => { expect(h.stopped).toContain("blocker"); });
      const starting = h.archive.startRetention();
      expect(h.scheduled.filter((item) => item.delay === 60_000)).toHaveLength(0);
      expect(h.archive.describe("old")?.location).toBe("archived");
      release();
      h.stopGate.current = null;
      await archiving;
      await starting;
      expect(h.archive.describe("old")).toBeNull();
      expect(h.scheduled.filter((item) => item.delay === 60_000)).toHaveLength(1);
      h.archive.dispose();
      h.scheduled.find((item) => item.delay === 60_000)?.run();
      await h.archive.sweepRetention();
      expect(h.scheduled.filter((item) => item.delay === 60_000)).toHaveLength(1);
    });
  });

  it("does not overwrite an archive journal when automatic retention fails to commit", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      const day = 86_400_000;
      h.clock.value = 5_000_000_000;
      h.objectiveRecords.create(makeObjective("old"));
      h.save();
      await h.archive.archive("old");
      h.clock.value += 30 * day;
      h.retention.days = 30;
      h.fault.finalize = true;
      await expect(h.archive.sweepRetention()).rejects.toThrow("archive_finalize_failed");
      expect(h.storage.blocked()).toBe(true);
      const journal = fs.readFileSync(path.join(directory, "commodore", "owner", "objectives", "archive.json"), "utf8");
      expect(journal).toContain("\"transaction\"");
      await expect(h.archive.sweepRetention()).rejects.toThrow("archive_recovery_required");
      expect(fs.readFileSync(path.join(directory, "commodore", "owner", "objectives", "archive.json"), "utf8")).toBe(journal);
      const recovered = createArchiveHarness(directory);
      expect(recovered.archive.describe("old")).toBeNull();
    });
  });

  // 읽기 전용 공유 폴더를 품은 보관 목표도 자동 삭제가 정리하고, 내부 심볼릭 링크가 가리키는 외부 경로는 손대지 않는다.
  it("purges expired archived objectives containing read-only directories without altering symlink targets", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory);
      const day = 86_400_000;
      h.clock.value = 5_000_000_000;
      h.objectiveRecords.create(makeObjective("readonly-old"));
      h.save();
      await h.archive.archive("readonly-old");

      const objectiveRoot = path.join(directory, "commodore", "owner", "objectives", "readonly-old");
      const readonlyDir = path.join(objectiveRoot, "shared", "measure-baseline");
      const lockedNested = path.join(readonlyDir, "nested");
      fs.mkdirSync(lockedNested, { recursive: true });
      fs.writeFileSync(path.join(readonlyDir, "entry.txt"), "baseline");
      fs.writeFileSync(path.join(lockedNested, "leaf.txt"), "leaf");

      const outsideDir = path.join(directory, "outside-readonly");
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(outsideDir, "keep.txt"), "outside");
      fs.symlinkSync(outsideDir, path.join(objectiveRoot, "shared", "external-link"));

      const outsideHardlink = path.join(directory, "outside-hardlink.txt");
      fs.writeFileSync(outsideHardlink, "shared-inode");
      fs.chmodSync(outsideHardlink, 0o444);
      fs.linkSync(outsideHardlink, path.join(readonlyDir, "hardlinked.txt"));

      fs.chmodSync(path.join(readonlyDir, "entry.txt"), 0o444);
      fs.chmodSync(lockedNested, 0o000);
      fs.chmodSync(readonlyDir, 0o555);
      fs.chmodSync(outsideDir, 0o555);

      try {
        h.clock.value += 3 * day;
        h.retention.days = 3;
        await h.archive.sweepRetention();
        expect(h.storage.blocked()).toBe(false);
        expect(h.archive.describe("readonly-old")).toBeNull();
        expect(fs.existsSync(objectiveRoot)).toBe(false);
        expect(h.events.filter((event) => event.channel === "objective:purged").map((event) => event.objectiveId)).toEqual(["readonly-old"]);
        expect(fs.readFileSync(path.join(outsideDir, "keep.txt"), "utf8")).toBe("outside");
        expect(fs.readFileSync(outsideHardlink, "utf8")).toBe("shared-inode");
        if (process.platform !== "win32") {
          expect(fs.statSync(outsideDir).mode & 0o777).toBe(0o555);
          expect(fs.statSync(outsideHardlink).mode & 0o777).toBe(0o444);
        }
      } finally {
        for (const target of [outsideDir, outsideHardlink, readonlyDir, lockedNested]) {
          try { fs.chmodSync(target, 0o700); } catch { /* 이미 지워졌으면 건너뛴다. */ }
        }
      }
    });
  });

  // 삭제 실패는 해당 소유자 저널에만 머물러 전역 blocked로 번지지 않고, 원인이 풀리면 재시작 없이 복구·잠금 해제를 마친다.
  it("isolates purge failures to the affected owner and retries deferred journal recovery in-process without restart", async () => {
    await withArchiveDirectory(async (directory) => {
      const h = createArchiveHarness(directory, true);
      const day = 86_400_000;
      h.clock.value = 5_000_000_000;
      h.objectiveRecords.create(makeObjective("c1-live"));
      h.objectiveRecords.create(makeObjective("c1-old"));
      h.objectiveRecords.create({ ...makeObjective("c2-old"), commodoreId: "c2" });
      h.save();
      await h.archive.archive("c1-old");
      await h.archive.archive("c2-old");

      const c1OldDir = path.join(directory, "commodore", "owner", "objectives", "c1-old");
      const c1ArchiveFile = path.join(directory, "commodore", "owner", "objectives", "archive.json");
      const nativeRm = fs.rmSync.bind(fs);
      let failC1Purge = true;
      const rmSpy = vi.spyOn(fs, "rmSync").mockImplementation((...args: Parameters<typeof fs.rmSync>) => {
        if (failC1Purge && String(args[0]) === c1OldDir) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
        return nativeRm(...args);
      });
      try {
        h.clock.value += 3 * day;
        h.retention.days = 3;
        await expect(h.archive.sweepRetention()).rejects.toThrow("EBUSY");
        // 다른 소유자와 전역 저장소는 살아 있고, 실패한 소유자만 저널 보류로 잠긴다.
        expect(h.storage.blocked()).toBe(false);
        expect(h.archive.describe("c2-old")).toBeNull();
        expect(h.events.filter((event) => event.channel === "objective:purged").map((event) => event.objectiveId)).toEqual(["c2-old"]);
        expect(h.storage.ownerRecoveryRequired("c1")).toBe(true);
        expect(h.storage.ownerRecoveryRequired("c2")).toBe(false);
        const deferredArchive = fs.readFileSync(c1ArchiveFile, "utf8");
        expect(deferredArchive).toContain("\"transaction\"");
        expect(() => h.storage.board.save("c1", { id: "while-held", pending: true, rank: 0, note: "", missions: [] })).toThrow("objective_owner_recovery_required");
        expect(() => h.storage.board.save("c2", { id: "c2-writable", pending: true, rank: 0, note: "", missions: [] })).not.toThrow();

        // 재시도 간격 안에서는 보류 소유자의 저널을 덮거나 오류를 던지지 않는다.
        await expect(h.archive.sweepRetention()).resolves.toBeUndefined();
        expect(fs.readFileSync(c1ArchiveFile, "utf8")).toBe(deferredArchive);

        // 재기동 직후에도 복구가 막혀 보류된 소유자가, 원인이 풀리고 간격이 지나면 재시작 없이 스스로 풀린다.
        const restarted = createArchiveHarness(directory, true);
        restarted.clock.value = h.clock.value;
        expect(restarted.storage.blocked()).toBe(false);
        expect(restarted.storage.ownerRecoveryRequired("c1")).toBe(true);
        expect(() => restarted.storage.board.save("c1", { id: "still-held", pending: true, rank: 0, note: "", missions: [] })).toThrow("objective_owner_recovery_required");

        failC1Purge = false;
        restarted.clock.value += 30_000;
        expect(() => restarted.storage.board.save("c1", { id: "recovered-live", pending: true, rank: 0, note: "", missions: [] })).not.toThrow();
        expect(restarted.storage.ownerRecoveryRequired("c1")).toBe(false);
        expect(fs.existsSync(c1OldDir)).toBe(false);
        expect(JSON.parse(fs.readFileSync(c1ArchiveFile, "utf8"))).not.toHaveProperty("transaction");
        await restarted.archive.sweepRetention();
        expect(restarted.events.filter((event) => event.channel === "objective:purged").map((event) => event.objectiveId)).toEqual(["c1-old"]);
        expect(restarted.archive.describe("c1-old")).toBeNull();
      } finally {
        rmSpy.mockRestore();
      }
    });
  });
});

async function withArchiveDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const root = path.resolve(".fleet/isolated/archive-tests");
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, "case-"));
  try { await run(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

function createArchiveHarness(directory: string, crossOwner = false) {
  const fault = { state: false, finalize: false };
  const clock = { value: 1_000 };
  const diskState = createDurableJsonStore<DurableConsoleState>({ filePath: path.join(directory, "state.json"), lockDir: null, sensitivity: "sensitive", sanitize: (value) => value as DurableConsoleState });
  const stateStore: DurableJsonStore<DurableConsoleState> = { ...diskState, save: (state) => { if (fault.state) throw new Error("state_write_failed"); diskState.save(state); } };
  const storage = createObjectiveStorage({ directory, stateStore, now: () => clock.value, owners: () => [{ directory: path.join(directory, "commodore/owner/objectives"), commodoreId: "c1", legacyTheaterId: crossOwner ? "owner-home" : THEATER.id, legacyCwd: directory, theaterIdOf: () => THEATER.id }, ...(crossOwner ? [{ directory: path.join(directory, "commodore/location-owner/objectives"), commodoreId: "c2", legacyTheaterId: THEATER.id, legacyCwd: directory, theaterIdOf: () => THEATER.id }] : [])], createStore: ((deps: Parameters<typeof createDurableJsonStore>[0]) => {
    const store = createDurableJsonStore(deps);
    return { ...store, save: (value: unknown) => { if (fault.finalize && deps.filePath.endsWith("archive.json") && !(value as { transaction?: unknown }).transaction) throw new Error("archive_finalize_failed"); store.save(value); } };
  }) as typeof createDurableJsonStore });
  const state = storage.load();
  const objectiveRecords = createObjectiveRecordsStore({ now: () => clock.value, isReserved: (id) => storage.entries().some((entry) => entry.objectiveRecord.id === id || entry.objectiveRecord.sessions?.some((child) => child.id === id)) });
  objectiveRecords.replace(state.objectiveRecords);
  const events: ArchiveLifecycleEvent[] = [];
  const purged: string[] = [];
  const stopped: string[] = [];
  const retention = { days: null as number | null };
  const scheduled: Array<{ delay: number; run: () => void; handle: ReturnType<typeof setTimeout> }> = [];
  const cleared = new Set<unknown>();
  const stopGate: { current: Promise<void> | null } = { current: null };
  const snapshot = (tombstones = deletion.list()): DurableConsoleState => ({ version: STATE_VERSION, objectiveRecords: objectiveRecords.list(), deletionTombstones: tombstones });
  const save = (tombstones?: readonly DurableDeletionTombstone[], entries?: readonly ArchivedObjective[]) => storage.save(snapshot(tombstones), entries);
  const deletion = createDeferredDeletionCoordinator({ objectiveRecords, archives: storage.entries, save,
    assertMutable: (id) => archive.assertMutable(id),
    now: () => clock.value, beforePurge: (nodes) => purged.push(...nodes.map((node) => node.id).sort()),
    publish: () => {},
    setTimer: () => ({ unref() {} }) as unknown as ReturnType<typeof setTimeout>, clearTimer: () => {},
  });
  deletion.load(state.deletionTombstones ?? []);
  const archive = createObjectiveArchiveCoordinator({ objectiveRecords, storage, snapshot,
    canAccessObjective: (root) => root.commodoreId === "c1", pendingDeletion: deletion.hasPendingObjective,
    stop: async (node) => { stopped.push(node.id); if (stopGate.current) await stopGate.current; }, use: async () => {}, now: () => clock.value,
    publish: (event) => events.push(event), publishChanged: () => {},
    readRetentionDays: () => retention.days,
    setTimer: ((run: () => void, delay: number) => {
      const handle = { unref() {} } as ReturnType<typeof setTimeout>;
      scheduled.push({ delay, run, handle });
      return handle;
    }) as typeof setTimeout,
    clearTimer: ((handle: ReturnType<typeof setTimeout>) => { cleared.add(handle); }) as typeof clearTimeout,
  });
  return { objectiveRecords, archive, deletion, storage, save, fault, clock, events, purged, stopped, retention, scheduled, cleared, stopGate };
}

function createHarness() {
  const clock = { value: 1_000 };
  const failSave = { value: false };
  const beforePurge: { value: ((objectiveRecords: readonly ObjectiveRecord[], tombstone: DurableDeletionTombstone) => void) | null } = { value: null };
  const objectiveRecords = createObjectiveRecordsStore({ now: () => clock.value });
  const events: Array<{ readonly channel: string; readonly payload: unknown }> = [];
  const coordinator = createDeferredDeletionCoordinator({
    objectiveRecords,
    now: () => clock.value,
    randomId: () => `deletion-${clock.value}`,
    save: () => {
      if (failSave.value) throw new Error("save_failed");
    },
    beforePurge: (purged, tombstone) => beforePurge.value?.(purged, tombstone),
    publish: (channel, payload) => events.push({ channel, payload }),
    setTimer: () => ({ unref: () => {} }) as unknown as ReturnType<typeof setTimeout>,
    clearTimer: () => {},
  });
  return { beforePurge, clock, coordinator, events, failSave, objectiveRecords };
}

function makeObjective(id: string) {
  return {
    id,
    commodoreId: "c1",
    theaterId: THEATER.id,
    type: "agent",
    pluginId: null,
    title: id,
    payload: { cwd: THEATER.path },
    geometry: null,
  };
}

function makeExpiredTombstone(): DurableDeletionTombstone {
  return {
    deletionId: "expired",
    targetId: "expired-op",
    deletedAt: 1,
    expiresAt: 2,
    kind: "objectiveRecord",
    objectiveRecord: {
      ...makeObjective("expired-op"),
      ts: { createdAt: 1, updatedAt: 1 },
    },
  };
}

/** 삭제 writer를 다시 만들지 않고, 이전 호스트가 남긴 미만료 tombstone만 시드한다. */
function legacyTheaterTombstone(objectiveRecords: readonly ObjectiveRecord[] = []): Extract<DurableDeletionTombstone, { kind: "theater" }> {
  return { kind: "theater", deletionId: "legacy-theater", targetId: THEATER.id, deletedAt: 1_000, expiresAt: 10_000, theater: THEATER, objectiveRecords };
}

