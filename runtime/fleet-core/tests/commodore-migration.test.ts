import { createWorkbench } from "../features/workbench/host/index.js";
import { CONSOLE_DATA_FILES, type ConsoleDataFile } from "@fleet-console/protocol/lifecycle/console-data";
import { createObjectiveStorage } from "../features/objectives/host/storage.js";
import { createDurableJsonStore } from "@fleet-console/infra";
import { sanitizeDurableConsoleState, type DurableConsoleState } from "../features/objectives/host/records/durable-state.js";
import { createCommodoreOwnership, prepareTheaterRegistryRetirement, migrateCommodoreAliases } from "../features/commodore/host/index.js";
import { commodoreEntitySchema, createCommodoreEntities } from "../features/commodore/host/entities.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { workspaceDirectoryNames } from "../features/objectives/host/legacy-import.js";
import { createCommodoreFeature, type CommodoreFeatureDeps } from "../features/commodore/host/index.js";
import {
  INTEL_MIGRATION_BRANCH,
  INTEL_MIGRATION_TOPIC,
  legacyIntelBaseSlug,
  migrateCommodoreIntel,
  preservePendingLegacyIntel,
} from "../features/commodore/host/intel-migration.js";
import { MAX_MEMORY_ENTRIES, listMemoryEntries, serializeMemoryEntry } from "../features/commodore/host/memory.js";
import { migrateCommodoreData } from "../features/commodore/host/migrate.js";
import {
  migrateCommodorePlugins,
  preservePendingLegacyPlugins,
} from "../features/commodore/host/plugin-migration.js";
import { createCommodorePlugins } from "../features/commodore/host/plugins.js";
import { createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import { RouteRegistry } from "../core/host/transport/route-registry/registry.js";
import { migrateCommodoreState } from "../features/commodore/host/state-migration.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import { createCommodoreCreator } from "../features/commodore/host/creation.js";
import { createCommodoreMessenger } from "../features/commodore/host/messaging.js";
import { createCommodoreTools } from "../features/commodore/host/tools.js";
import { workspaceHash } from "../features/commodore/host/theaters/theater-domain.js";
import { MAX_GLOBAL_PLUGINS } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { EMPTY_COMMODORE_STATE } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";

/** 데이터 이동과 조건부 삭제는 한 기동 경계에서 검증한다. 이름 변형별 단위 테스트로 쪼개지 않는다. */
it("migrates legacy workspaces without registration-driven issuance, resumes interrupted commits and preserves unresolved data before destructive cleanup", async () => {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-migration-")));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let feature: ReturnType<typeof createCommodoreFeature> | undefined;
  try {
    const data = path.join(temp, "console");
    const entities = path.join(data, "commodore");
    const write = (file: string, value: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
    const theater = (name: string) => { const dir = path.join(temp, "theaters", name); fs.mkdirSync(dir, { recursive: true }); return fs.realpathSync.native(dir); };
    const marker = (id: string, root: string) => JSON.stringify({ commodoreId: id, path: root, startedAt: 1 });
    // 이관 전 파일 모양의 시드 — 옛 버전은 설명을 `directive` 키에 썼다.
    const { description: _description, ...legacyBase } = EMPTY_COMMODORE_STATE;
    const state = (text: string) => JSON.stringify({ ...legacyBase, directive: { text, rev: 1, updatedAt: 1 }, autonomy: true });
    const seed = (name: string, root: string, text = name) => {
      const workspace = path.join(data, "workspaces", name);
      const dir = path.join(workspace, "objectives", "commodore");
      write(path.join(workspace, "cwd.json"), JSON.stringify({ cwd: root }));
      write(path.join(dir, "state.json"), state(text));
      write(path.join(dir, "transcript.jsonl"), `${JSON.stringify({ kind: "result", seq: 1, at: 1, outcome: "ok" })}\n`);
      write(path.join(dir, "memory", "MEMORY.md"), "keep memory\n");
      write(path.join(dir, "images", "message", "image.png"), "keep image bytes");
      write(path.join(workspace, "objectives", "board.json"), "keep board and evidence");
      return { workspace, dir, root, text };
    };
    const a = seed("-old-readable-name", theater("registered"));
    const b = seed("digest-name--" + "b".repeat(64), theater("forgotten"));
    write(path.join(b.dir, "state.json"), JSON.stringify({ ...JSON.parse(state(b.text)), autonomy: false, patrolMinutes: 120 }));
    const failedCopy = seed("cross-device-copy-verification", theater("failed-copy"));
    const stopped = seed("stopped-before-commit", theater("before"));
    write(path.join(stopped.dir, "state.json"), JSON.stringify({ ...JSON.parse(state(stopped.text)), patrolMinutes: 120, stopAt: 1 }));
    const stoppedId = randomUUID();
    write(path.join(stopped.dir, ".migration.json"), marker(stoppedId, stopped.root));
    const after = seed("stopped-after-commit", theater("after"));
    const afterId = randomUUID();
    write(path.join(after.dir, ".migration.json"), marker(afterId, after.root));
    fs.mkdirSync(entities, { recursive: true });
    fs.renameSync(after.dir, path.join(entities, afterId));
    const afterState = seed("stopped-after-state-write", theater("after-state"));
    const afterStateId = randomUUID();
    write(path.join(afterState.dir, ".migration.json"), marker(afterStateId, afterState.root));
    fs.renameSync(afterState.dir, path.join(entities, afterStateId));
    write(path.join(entities, afterStateId, "state.json"), JSON.stringify({ ...JSON.parse(state(afterState.text)), theaters: [{ path: afterState.root }] }));
    const both = seed("copy-committed-source-remains", theater("both"));
    const bothId = randomUUID();
    write(path.join(both.dir, ".migration.json"), marker(bothId, both.root));
    fs.cpSync(both.dir, path.join(entities, bothId), { recursive: true });
    const conflict = seed("downgraded-conflict", theater("conflict"));
    const conflictId = randomUUID();
    write(path.join(entities, conflictId, "state.json"), JSON.stringify({ ...EMPTY_COMMODORE_STATE, theaters: [{ path: conflict.root }] }));
    const unknownRoot = theater("unknown");
    const unknown = seed(workspaceDirectoryNames(unknownRoot)[0], unknownRoot, "Keep the unreadable-identity description");
    write(path.join(unknown.workspace, "cwd.json"), "{corrupt cwd");
    const lateRoot = theater("late-unknown");
    const lateUnknown = seed(workspaceDirectoryNames(lateRoot)[1]!, lateRoot, "Keep the late-registered legacy description");
    write(path.join(lateUnknown.workspace, "cwd.json"), "{corrupt legacy cwd");
    const broken = seed("broken-state", theater("broken"));
    write(path.join(broken.dir, "state.json"), "{broken legacy state");
    const linked = path.join(data, "workspaces", "linked-source", "objectives", "commodore");
    fs.mkdirSync(path.dirname(linked), { recursive: true });
    const outside = path.join(temp, "not-console-data");
    write(path.join(outside, "secret"), "outside unchanged");
    fs.symlinkSync(outside, linked);
    const unreadable = seed("not-a-state-file", theater("unreadable"));
    fs.unlinkSync(path.join(unreadable.dir, "state.json"));
    fs.mkdirSync(path.join(unreadable.dir, "state.json"));
    write(path.join(entities, `.copy-${stoppedId}`, "partial"), "incomplete copy");
    write(path.join(entities, `.new-${randomUUID()}`, "state.json"), "uncommitted entity");

    // 커밋 전 rename 실패. 표식만 원본에 쓰이고 strict 옛 state는 그대로다.
    const nativeRename = fs.renameSync.bind(fs);
    const rename = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from) === stopped.dir) throw Object.assign(new Error("retry next boot"), { code: "EIO" });
      if (String(from) === a.dir || String(from) === failedCopy.dir) throw Object.assign(new Error("cross-device move"), { code: "EXDEV" });
      nativeRename(from, to);
    });
    const nativeCopy = fs.cpSync.bind(fs);
    const copy = vi.spyOn(fs, "cpSync").mockImplementation((from, to, options) => {
      nativeCopy(from, to, options);
      if (String(from) === failedCopy.dir) fs.appendFileSync(path.join(String(to), "transcript.jsonl"), "truncated copy\n");
    });
    let first: ReturnType<typeof migrateCommodoreData>;
    try { first = migrateCommodoreData(data); } finally { rename.mockRestore(); copy.mockRestore(); }
    expect(first!.unresolved).toBeGreaterThan(0);
    expect(first!.blockedPaths.has(stopped.root)).toBe(true);
    expect(first!.blockedPaths.has(unknown.root)).toBe(false);
    expect(first!.blockedWorkspaceNames.has(path.basename(unknown.workspace))).toBe(true);
    expect(first!.blockedWorkspaceNames.has(path.basename(lateUnknown.workspace))).toBe(true);
    expect(first!.blockedPaths.has(failedCopy.root)).toBe(true);
    expect(fs.readFileSync(path.join(failedCopy.dir, "state.json"), "utf8")).toBe(state(failedCopy.text));
    const failedCopyId = JSON.parse(fs.readFileSync(path.join(failedCopy.dir, ".migration.json"), "utf8")).commodoreId;
    expect(fs.existsSync(path.join(entities, failedCopyId))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(stopped.dir, "state.json"), "utf8"))).not.toHaveProperty("theaters");
    expect(JSON.parse(fs.readFileSync(path.join(stopped.dir, ".migration.json"), "utf8")).commodoreId).toBe(stoppedId);
    expect(fs.existsSync(after.dir)).toBe(false);
    expect(fs.existsSync(both.dir)).toBe(false);
    expect(fs.existsSync(path.join(entities, bothId, ".migration.json"))).toBe(false);
    expect(fs.readFileSync(path.join(conflict.dir, "state.json"), "utf8")).toBe(state(conflict.text));
    expect(fs.existsSync(path.join(entities, conflictId))).toBe(true);
    expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(outside, "secret"), "utf8")).toBe("outside unchanged");
    expect(fs.readdirSync(entities).some((name) => name.startsWith(".copy-") || name.startsWith(".new-"))).toBe(false);

    // 오류를 고치고 다음 기동: 실제 feature가 이동 완료 → 색인 → 선제 발급을 수행한다.
    fs.unlinkSync(linked); // 테스트가 만든 심볼릭 링크만 제거한다. 대상은 건드리지 않는다.
    const unreadableId = fs.readdirSync(entities).find((id) => {
      const file = path.join(entities, id, ".migration.json");
      return fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")).path === unreadable.root;
    })!;
    fs.rmdirSync(path.join(entities, unreadableId, "state.json"));
    write(path.join(entities, unreadableId, "state.json"), state(unreadable.text));
    // 충돌은 제품이 병합하지 않았다. 이 테스트의 다운그레이드 시드를 안전한 위치로 치워 해결한다.
    fs.renameSync(conflict.dir, path.join(temp, "preserved-conflict"));
    const fresh = theater("newly-registered");
    let request: unknown;
    let response: { status: number; value: unknown } | undefined;
    const deps = {
      paths: { consoleDataDir: data, consoleFile: (name: ConsoleDataFile) => path.join(data, CONSOLE_DATA_FILES[name]), workspaceHash },
      workbench: createWorkbench({ file: () => path.join(data, "workbench.json"), oldSidebarFile: () => path.join(data, "workbench.old-sidebar.json"), events: { publish: () => {} } }),
      events: { registerSseChannel: () => () => undefined, publish: () => undefined },
      http: { readJsonBody: async () => request, writeJson: (_res: unknown, status: number, value: unknown) => { response = { status, value }; } },
      security: { isTerminalAuthorized: () => true },
      agent: { baseUrl: () => null, resolveExecutablePath: async () => { throw new Error("No CLI must execute"); } },

    } as unknown as CommodoreFeatureDeps;
    feature = createCommodoreFeature(deps);
    const call = async (name: string, body: unknown, status = 200) => {
      request = body;
      await feature!.routes.find((route) => route.name === name)!.handler({ req: { method: "POST" } as never, res: {} as never, pathname: name });
      expect(response!.status).toBe(status);
      return response!.value as Record<string, unknown>;
    };
    // 이주 결과는 소유 색인으로 읽는다 — 제품에는 Theater 에서 사령관을 찾는 길이 없다.
    const owners = (theaterId: string): readonly string[] => createCommodoreOwnership(deps.paths).legacyOwners(theaterId);
    const ownerOf = (theaterId: string): string | null => { const ids = owners(theaterId); return ids.length === 1 ? ids[0]! : null; };
    const resolved = { commodoreId: ownerOf(workspaceHash(a.root)) };
    const view = await call("commodore/state", { commodoreId: resolved.commodoreId });
    expect(view).toMatchObject({ commodoreId: resolved.commodoreId, active: false, state: { description: { text: a.text, rev: 1 } }, run: { phase: "off" } });
    // 등록 경로와 사령관 링크가 표기만 달라도 같은 사령관으로 풀리고 저장된다. 대소문자를 무시하는 파일 시스템은 등록 대소문자를 뒤집고, 구분하는 파일 시스템은 `/.`를 쓴다.
    const notationOf = (root: string): string => {
      const slash = root.lastIndexOf("/");
      const flipped = [...root.slice(slash + 1)].map((ch, index) => index % 2 === 0 ? ch.toLowerCase() : ch.toUpperCase()).join("");
      const altered = `${root.slice(0, slash + 1)}${flipped}`;
      try { if (altered !== root && fs.realpathSync.native(altered) === root) return altered; } catch { /* 대소문자를 구분한다 */ }
      const dotted = `${root}/.`;
      if (fs.realpathSync.native(dotted) !== root) throw new Error("notation variant did not canonicalize");
      return dotted;
    };
    const spelled = notationOf(a.root);
    const spelledId = workspaceHash(spelled);
    const registrationSource = { version: 6, theaters: [{ id: spelledId, realpath: a.root }] };
    prepareTheaterRegistryRetirement({ directory: data, raw: registrationSource, source: Buffer.from(JSON.stringify(registrationSource)), ownership: createCommodoreOwnership(deps.paths), workspaceHash });
    const same = { commodoreId: ownerOf(spelledId) };
    const saved = await call("commodore/alias", { commodoreId: same.commodoreId, alias: "Kept" });
    const created = await call("commodore/create", { alias: "New Commodore" });
    expect(created.commodoreId).not.toBe(resolved.commodoreId);
    expect(created.commodore).toMatchObject({ theaters: [] });
    const reread = await call("commodore/state", { commodoreId: same.commodoreId });
    expect({ distinct: spelledId !== workspaceHash(a.root), resolved: same.commodoreId, saved: saved.commodoreId, alias: (saved.state as { alias?: string }).alias, state: reread.commodoreId }).toEqual({ distinct: true, resolved: resolved.commodoreId, saved: resolved.commodoreId, alias: "Kept", state: resolved.commodoreId });
    expect(JSON.stringify(view)).not.toContain(a.root);
    expect(view.state).not.toHaveProperty("autonomy");
    expect(ownerOf(workspaceHash(stopped.root))).toBe(stoppedId);
    expect(await call("commodore/state", { commodoreId: stoppedId })).toMatchObject({ state: { description: { text: stopped.text, rev: 1 } } });
    const migrated = (await call("commodore/state", { commodoreId: stoppedId })).state;
    expect(migrated).not.toHaveProperty("patrolMinutes");
    expect(migrated).not.toHaveProperty("stopAt");
    expect(migrated).not.toHaveProperty("autonomy");
    expect(migrated).not.toHaveProperty("directive");
    // 이관된 상태를 한 번 더 읽어도 같고(멱등), 둘 다 있으면 description 을 지킨다(저장 무결성).
    const migratedRaw = JSON.parse(fs.readFileSync(path.join(entities, stoppedId, "state.json"), "utf8")) as Record<string, unknown>;
    expect(migrateCommodoreState(migratedRaw)).toEqual(migratedRaw);
    expect(migrateCommodoreState({ directive: { text: "old", rev: 1, updatedAt: 1 }, description: { text: "new", rev: 2, updatedAt: 2 } })).toEqual({ description: { text: "new", rev: 2, updatedAt: 2 } });
    expect(ownerOf(workspaceHash(fresh))).toBeNull();
    // 기존 목표의 소유자를 복구하는 발급은 신규 사령관의 기본값을 적용하지 않는다.
    const adoptedRoot = theater("legacy-memory-owner");
    const adoptedSource = { version: 6, theaters: [{ id: workspaceHash(adoptedRoot), realpath: adoptedRoot }], objectiveRecords: [{ id: "legacy-memory", theaterId: workspaceHash(adoptedRoot), cwd: adoptedRoot, title: "Legacy", ts: { createdAt: 1, updatedAt: 1 } }] };
    const adoption = prepareTheaterRegistryRetirement({ directory: data, raw: adoptedSource, source: Buffer.from(JSON.stringify(adoptedSource)), ownership: createCommodoreOwnership(deps.paths), workspaceHash });
    const adoptedId = adoption.ownerOf("legacy-memory", workspaceHash(adoptedRoot));
    expect(adoptedId).toEqual(expect.any(String));
    expect(JSON.parse(fs.readFileSync(path.join(entities, adoptedId!, "state.json"), "utf8"))).not.toHaveProperty("autoMemoryEnabled");
    // cwd를 못 읽어도 후보 이름이 겹치는 Theater만 보류한다. 관계없는 새 Theater는 위에서 정상 발급됐다.
    expect(owners(workspaceHash(unknown.root))).toEqual([]);
    expect(() => createCommodoreOwnership(deps.paths).issueForAlias(workspaceHash(unknown.root))).toThrow("theater_unavailable");
    // 실행 중 등록도 같은 방어를 쓴다. 이 원본은 옛 손실 변환 이름이므로 digest 쪽만 검사하면 놓친다.
    feature.sync();
    expect(owners(workspaceHash(lateUnknown.root))).toEqual([]);
    expect(() => createCommodoreOwnership(deps.paths).issueForAlias(workspaceHash(lateUnknown.root))).toThrow("theater_unavailable");
    expect(fs.readFileSync(path.join(unknown.dir, "state.json"), "utf8")).toBe(state(unknown.text));
    expect(fs.readFileSync(path.join(lateUnknown.dir, "state.json"), "utf8")).toBe(state(lateUnknown.text));
    write(path.join(unknown.workspace, "cwd.json"), JSON.stringify({ cwd: unknown.root }));
    write(path.join(lateUnknown.workspace, "cwd.json"), JSON.stringify({ cwd: lateUnknown.root }));
    await feature.dispose();
    feature = createCommodoreFeature(deps);
    const recovered = { commodoreId: ownerOf(workspaceHash(unknown.root)) };
    expect(recovered.commodoreId).toEqual(expect.any(String));
    expect(await call("commodore/state", { commodoreId: recovered.commodoreId })).toMatchObject({ state: { description: { text: unknown.text, rev: 1 } } });
    expect(await call("commodore/transcript", { commodoreId: recovered.commodoreId })).toMatchObject({ entries: [{ kind: "result", seq: 1, outcome: "ok" }] });
    const recoveredLate = { commodoreId: ownerOf(workspaceHash(lateUnknown.root)) };
    expect(recoveredLate.commodoreId).toEqual(expect.any(String));
    expect(await call("commodore/state", { commodoreId: recoveredLate.commodoreId })).toMatchObject({ state: { description: { text: lateUnknown.text, rev: 1 } } });
    expect(fs.existsSync(unknown.dir)).toBe(false);
    expect(fs.existsSync(lateUnknown.dir)).toBe(false);

    expect(fs.existsSync(a.dir)).toBe(false);
    expect(fs.existsSync(b.dir)).toBe(false); // 등록하지 않은 digest 원본도 이동했다.
    expect(fs.existsSync(path.join(entities, stoppedId, "state.json"))).toBe(true);
    expect(fs.existsSync(path.join(entities, afterId, ".migration.json"))).toBe(false);
    expect(fs.existsSync(path.join(entities, afterStateId, ".migration.json"))).toBe(false);
    const finalStates = fs.readdirSync(entities).map((id) => ({ id, value: JSON.parse(fs.readFileSync(path.join(entities, id, "state.json"), "utf8")) }));
    expect(finalStates.filter((entry) => entry.value.theaters[0]?.path === a.root)).toHaveLength(1);
    const bState = finalStates.find((entry) => entry.value.theaters[0]?.path === b.root)!;
    expect(bState.value).toMatchObject({ description: { text: b.text } });
    expect(bState.value).not.toHaveProperty("autonomy");
    const bId = bState.id;
    expect(fs.readFileSync(path.join(entities, bId, "memory", "MEMORY.md"), "utf8")).toBe("keep memory\n");
    const brokenId = finalStates.find((entry) => entry.value.theaters[0]?.path === broken.root)!.id;
    const backup = fs.readdirSync(path.join(entities, brokenId)).find((name) => name.startsWith("state.json.broken-"))!;
    expect(fs.readFileSync(path.join(entities, brokenId, backup), "utf8")).toBe("{broken legacy state");
    expect(migrateCommodoreData(data)).toMatchObject({ unresolved: 0 });
    expect(fs.readFileSync(path.join(a.workspace, "objectives", "board.json"), "utf8")).toBe("keep board and evidence");
    expect(fs.readFileSync(path.join(temp, "preserved-conflict", "state.json"), "utf8")).toBe(state(conflict.text));
    await feature.dispose(); feature = undefined;
    const filesBefore = fs.readdirSync(entities).sort();
    expect(migrateCommodoreData(data)).toMatchObject({ moved: 0, resumed: 0, unresolved: 0 });
    feature = createCommodoreFeature(deps);
    expect(fs.readdirSync(entities).sort()).toEqual(filesBefore);
    expect(ownerOf(workspaceHash(a.root))).toBe(resolved.commodoreId);

    // 이주 보류 중에는 빈 UUID를 먼저 발급해 원본의 재시도 길을 막지 않는다.
    await feature.dispose();
    const pendingRoot = theater("pending-with-wiki");
    const pending = seed(workspaceDirectoryNames(pendingRoot)[0], pendingRoot, "Keep the pending description");
    fs.symlinkSync("state.json", path.join(pending.dir, "linked-state"));
    write(path.join(pending.workspace, "knowledge", "wiki", "kept.md"), "kept wiki\n");
    expect(migrateCommodoreData(data).blockedPaths.has(pendingRoot)).toBe(true);
    feature = createCommodoreFeature(deps);
    expect(ownerOf(workspaceHash(pendingRoot))).toBeNull();
    expect(fs.readFileSync(path.join(pending.workspace, "knowledge", "wiki", "kept.md"), "utf8")).toBe("kept wiki\n");
    expect(fs.readFileSync(path.join(pending.dir, "state.json"), "utf8")).toBe(state(pending.text));
    // 별칭의 명시적 발급도 보류 가드를 탄다. 빈 엔티티를 만들지 않고 원본은 그대로다.
    const aliasRoot = theater("pending-with-alias");
    const aliasPending = seed(workspaceDirectoryNames(aliasRoot)[0], aliasRoot, "Keep the alias-pending description");
    fs.symlinkSync("state.json", path.join(aliasPending.dir, "linked-state"));
    await feature.dispose(); feature = createCommodoreFeature(deps);
    expect(owners(workspaceHash(aliasRoot))).toEqual([]);
    expect(() => createCommodoreOwnership(deps.paths).issueForAlias(workspaceHash(aliasRoot))).toThrow("theater_unavailable");
    expect(fs.readFileSync(path.join(aliasPending.dir, "state.json"), "utf8")).toBe(state(aliasPending.text));
    expect(warn).toHaveBeenCalled();
  } finally {
    await feature?.dispose();
    vi.restoreAllMocks();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// 별칭은 명부에서 사령관으로 옮겨지는 데이터다. 중단 지점과 구 저널 복구를 같은 저장소 경계에서 검증한다.
it("moves recovered registration aliases to their UUID owners and resumes cleanup without replaying stale journals", () => {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-alias-migration-")));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const directory = path.join(temp, "console");
    const project = path.join(temp, "project"); fs.mkdirSync(project);
    const gone = path.join(temp, "forgotten"); fs.mkdirSync(gone);
    const paths = { consoleDataDir: directory, workspaceHash } as unknown as CommodoreFeatureDeps["paths"];
    const entities = createCommodoreEntities(path.join(directory, "commodore"), workspaceHash);
    const forgottenId = entities.create(gone);
    const projectId = entities.create(project);
    for (const [id, root] of [[forgottenId, gone], [projectId, project]]) {
      const file = path.join(directory, "commodore", id!, "state.json");
      const value = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...value, theaters: [{ path: root, legacyIds: [workspaceHash(root!)] }] }));
    }
    const registration = (root: string) => ({ id: workspaceHash(root), path: root, realpath: root, label: path.basename(root), registeredAt: "2026-01-01T00:00:00.000Z", lastOpenedAt: "2026-01-02T00:00:00.000Z", order: 3 });
    const live = { ...registration(project), alias: "  Flagship  " };
    const tombstone = (root: string, alias: string, deletionId: string) => ({ kind: "theater", deletionId, targetId: workspaceHash(root), deletedAt: 1, expiresAt: 10, theater: { ...registration(root), alias } });
    const source = { version: 6, theaters: [live], deletionTombstones: [tombstone(gone, "Retired", "forgotten"), tombstone(path.join(temp, "orphan"), "No owner", "orphan"), tombstone(path.join(temp, "invalid"), "abc\u202Egnp.exe", "invalid")] };
    const stateFile = path.join(directory, "state.json");
    fs.writeFileSync(stateFile, JSON.stringify(source));
    let ownership: ReturnType<typeof createCommodoreOwnership>;
    let includeObjectives = false;
    let failOwnerApply = false;
    const open = () => createObjectiveStorage({ directory,
      prepareLegacyRegistry: (raw, source) => {
        ownership = createCommodoreOwnership(paths);
        return prepareTheaterRegistryRetirement({ directory, raw, source, ownership, workspaceHash });
      },
      owners: () => includeObjectives ? ownership.objectives() : [],
      migrateRegistrationAliases: (entries) => migrateCommodoreAliases(entries, ownership),
      createStore: ((deps: Parameters<typeof createDurableJsonStore>[0]) => {
        const store = createDurableJsonStore(deps);
        return { ...store, save: (value: unknown) => {
          if (failOwnerApply && deps.filePath === path.join(directory, "commodore", ownerId, "objectives", "archive.json") && !(value as { transaction?: unknown }).transaction) throw new Error("owner_apply_interrupted");
          store.save(value);
        } };
      }) as typeof createDurableJsonStore,
    });
    // 대상 커밋 실패는 원본 별칭을 그대로 두고 기동은 계속한다.
    const nativeRename = fs.renameSync.bind(fs);
    const failTarget = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to).startsWith(path.join(directory, "commodore")) && String(to).endsWith("state.json")) throw new Error("alias_target_write_failed");
      nativeRename(from, to);
    });
    try { expect(() => open().load()).not.toThrow(); } finally { failTarget.mockRestore(); }
    expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).theaters[0].alias).toBe("  Flagship  ");
    const ownerId = ownership!.entities.resolve(workspaceHash(project))!;
    expect(ownerId).toEqual(expect.any(String));
    const ownerFile = path.join(directory, "commodore", ownerId, "state.json");
    const before = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    // 대상은 성공하고 명부 정리만 실패한 재시작. 사용자 데이터와 연결은 바뀌지 않는다.
    const remove = fs.rmSync.bind(fs);
    const failRemoval = () => vi.spyOn(fs, "rmSync").mockImplementation((file, options) => {
      if (file === stateFile) throw new Error("legacy_cleanup_failed");
      remove(file, options);
    });
    const failSource = failRemoval();
    try { expect(() => open().load()).not.toThrow(); } finally { failSource.mockRestore(); }
    expect(JSON.parse(fs.readFileSync(ownerFile, "utf8"))).toEqual({ ...before, alias: "Flagship" });
    expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).theaters[0].alias).toBe("  Flagship  ");
    // 대상 우선: 정리 전에 남은 명부 값으로 기존 별칭을 덮어쓰지 않는다.
    fs.writeFileSync(ownerFile, JSON.stringify({ ...before, alias: "Current" }));
    const loaded = open().load();
    expect(JSON.parse(fs.readFileSync(ownerFile, "utf8"))).toEqual({ ...before, alias: "Current" });
    expect(JSON.parse(fs.readFileSync(path.join(directory, "commodore", forgottenId, "state.json"), "utf8")).alias).toBe("Retired");
    expect(ownership!.entities.ids()).toHaveLength(2); // 고아 등록과 tombstone은 빈 사령관을 발급하지 않는다.
    // 다 옮긴 옛 명부는 사라지고 원본 바이트는 보존소에 남는다.
    expect(fs.existsSync(stateFile)).toBe(false);
    expect(fs.readdirSync(path.join(directory, ".archive-migration")).length).toBeGreaterThan(0);
    expect(loaded).not.toHaveProperty("theaters");
    // 해제한 UUID 이름은 재기동 때 명부에서 되살아나지 않는다.
    fs.writeFileSync(ownerFile, JSON.stringify(before));
    open().load();
    expect(JSON.parse(fs.readFileSync(ownerFile, "utf8"))).not.toHaveProperty("alias");

    // 지원하는 직전 owner 저널을 먼저 복구한다. 본문 색인 전환과 명부의 별칭 이주는 독립이다.
    const journalSource = { version: 6, theaters: [live] };
    fs.writeFileSync(stateFile, JSON.stringify(journalSource));
    const ownerArchiveFile = path.join(directory, "commodore", ownerId, "objectives", "archive.json");
    const archive = { revision: 0, entries: [], deletions: [], events: [] };
    fs.mkdirSync(path.dirname(ownerArchiveFile), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(ownerArchiveFile), "groups.json"), JSON.stringify({ groups: [] }));
    fs.writeFileSync(ownerArchiveFile, JSON.stringify({ ...archive, transaction: { documents: [], groups: [], state: journalSource, archive } }));
    includeObjectives = true;
    // owner 저널 커밋 후 별칭 정리 전에 끊겨도 다음 기동에서 복구한다.
    const failCleanup = failRemoval();
    try { expect(() => open().load()).not.toThrow(); } finally { failCleanup.mockRestore(); }
    expect(JSON.parse(fs.readFileSync(ownerArchiveFile, "utf8"))).not.toHaveProperty("transaction");
    const restarted = open(); const snapshot = restarted.load();
    expect(snapshot).not.toHaveProperty("theaters");
    expect(JSON.parse(fs.readFileSync(ownerFile, "utf8")).alias).toBe("Flagship");
    restarted.save(snapshot);
    expect(fs.existsSync(stateFile)).toBe(false);
    expect(JSON.stringify(open().load())).not.toContain('"alias"');

    // 구 별칭 저장이 archive 준비 뒤 명부 쓰기 전에 끊겼다. 저널의 새 이름/해제가 권위다.
    const ownerArchive = JSON.parse(fs.readFileSync(ownerArchiveFile, "utf8"));
    for (const alias of ["Recovered name", undefined]) {
      fs.writeFileSync(ownerFile, JSON.stringify(before));
      fs.writeFileSync(stateFile, JSON.stringify(journalSource));
      const recoveredTheater = { ...registration(project), ...(alias === undefined ? {} : { alias }) };
      fs.writeFileSync(ownerArchiveFile, JSON.stringify({ ...ownerArchive, transaction: {
        documents: [], groups: [], archive: ownerArchive, state: { version: 6, theaters: [recoveredTheater] },
      } }));
      if (alias !== undefined) {
        // 복구 후 대상 이관이 실패해도 기동은 계속되고 새 이름이 명부에 남아 다음 기동이 재시도한다.
        const failRecoveredTarget = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
          if (String(to) === ownerFile) throw new Error("recovered_alias_write_failed");
          nativeRename(from, to);
        });
        try { expect(() => open().load()).not.toThrow(); } finally { failRecoveredTarget.mockRestore(); }
        expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).theaters[0].alias).toBe(alias);
        expect(JSON.parse(fs.readFileSync(ownerFile, "utf8"))).not.toHaveProperty("alias");
      }
      open().load();
      expect(JSON.parse(fs.readFileSync(ownerFile, "utf8")).alias).toBe(alias);
      expect(JSON.parse(fs.readFileSync(ownerArchiveFile, "utf8"))).not.toHaveProperty("transaction");
      expect(JSON.stringify(open().load())).not.toContain('"alias"');
    }
    // 분리한 owner 저널에서도 raw와 다른 이름을 복구한다. alias는 본문이 아니라 등록 상태다.
    fs.writeFileSync(ownerFile, JSON.stringify(before));
    fs.writeFileSync(stateFile, JSON.stringify(journalSource));
    const transactionId = randomUUID();
    const journalFile = path.join(path.dirname(ownerArchiveFile), ".transactions", `${transactionId}.json`);
    fs.mkdirSync(path.dirname(journalFile), { recursive: true });
    fs.writeFileSync(journalFile, JSON.stringify({ documents: [], groups: [], purgeIds: [], archive: ownerArchive,
      state: { version: 6, theaters: [{ ...registration(project), alias: "Recovered external name" }] },
    }));
    fs.writeFileSync(ownerArchiveFile, JSON.stringify({ ...ownerArchive, transaction: transactionId }));
    open().load();
    expect(JSON.parse(fs.readFileSync(ownerFile, "utf8")).alias).toBe("Recovered external name");
    expect(fs.existsSync(journalFile)).toBe(false);
    expect(JSON.stringify(open().load())).not.toContain('"alias"');

    // owner 복구를 보류해도 Console은 뜬다. 그때 오래된 raw 이름을 먼저 이관하거나 지우면 안 된다.
    fs.writeFileSync(ownerFile, JSON.stringify(before));
    fs.writeFileSync(stateFile, JSON.stringify(journalSource));
    const pending = { ...ownerArchive, transaction: { documents: [], groups: [], archive: ownerArchive,
      state: { version: 6, theaters: [{ ...registration(project), alias: "Deferred journal name" }] },
    } };
    fs.writeFileSync(ownerArchiveFile, JSON.stringify(pending));
    failOwnerApply = true;
    const deferred = open(); const deferredState = deferred.load();
    expect(deferred.blocked()).toBe(false);
    expect(deferred.board.directory(workspaceHash(project))).toBeNull();
    expect(JSON.parse(fs.readFileSync(ownerFile, "utf8"))).not.toHaveProperty("alias");
    expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).theaters[0].alias).toBe("Deferred journal name");
    const prepared = fs.readFileSync(ownerArchiveFile, "utf8");
    expect(typeof JSON.parse(prepared).transaction).toBe("string");
    expect(() => deferred.save(deferredState)).not.toThrow();
    expect(deferred.blocked()).toBe(false);
    expect(() => deferred.board.save(ownerId, { id: "during-defer", pending: true, rank: 0, note: "", missions: [] })).toThrow("objective_owner_recovery_required");
    expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).theaters[0].alias).toBe("Deferred journal name");
    expect(fs.readFileSync(ownerArchiveFile, "utf8")).toBe(prepared);
    failOwnerApply = false;
    open().load();
    expect(JSON.parse(fs.readFileSync(ownerFile, "utf8")).alias).toBe("Deferred journal name");
    expect(JSON.stringify(open().load())).not.toContain('"alias"');

    // 경로가 없는 별칭은 기동을 막지 않고 명부에 남는다. 빈 commodore는 만들지 않는다.
    const missingRoot = path.join(temp, "missing-project");
    const missingTheater = workspaceHash(missingRoot);
    const idsBefore = new Set(fs.readdirSync(path.join(directory, "commodore")));
    fs.writeFileSync(stateFile, JSON.stringify({ version: 6, theaters: [{ ...registration(project), id: missingTheater, path: missingRoot, realpath: missingRoot, alias: "Away" }] }));
    expect(() => open().load()).not.toThrow();
    expect(new Set(fs.readdirSync(path.join(directory, "commodore")))).toEqual(idsBefore);
    expect(fs.existsSync(stateFile)).toBe(false);
    expect(fs.readdirSync(path.join(directory, ".archive-migration")).some((name) => name.startsWith("theaters-unrecognized-"))).toBe(true);

    // 보류된 commodore 이동 중 별칭 발급은 빈 엔티티를 만들지 않는다.
    const blockedRoot = fs.realpathSync.native(fs.mkdirSync(path.join(temp, "blocked-project"), { recursive: true }) as string);
    const blockedData = path.join(temp, "blocked-console");
    const blockedName = workspaceDirectoryNames(blockedRoot)[1] ?? workspaceDirectoryNames(blockedRoot)[0];
    const blockedSource = path.join(blockedData, "workspaces", blockedName, "objectives", "commodore");
    fs.mkdirSync(blockedSource, { recursive: true });
    fs.writeFileSync(path.join(blockedData, "workspaces", blockedName, "cwd.json"), JSON.stringify({ cwd: blockedRoot }));
    fs.writeFileSync(path.join(blockedSource, "state.json"), JSON.stringify(EMPTY_COMMODORE_STATE));
    fs.symlinkSync(path.join(temp, "absent-link-target"), path.join(blockedSource, "linked"));
    const blocked = createCommodoreOwnership({ consoleDataDir: blockedData, workspaceHash } as unknown as CommodoreFeatureDeps["paths"]);
    const blockedEntities = path.join(blockedData, "commodore");
    const blockedBefore = fs.existsSync(blockedEntities) ? fs.readdirSync(blockedEntities) : [];
    expect(() => blocked.issueForAlias(workspaceHash(blockedRoot))).toThrow("theater_unavailable");
    expect(fs.existsSync(blockedEntities) ? fs.readdirSync(blockedEntities) : []).toEqual(blockedBefore);
  } finally { warn.mockRestore(); fs.rmSync(temp, { recursive: true, force: true }); }
});

/** 구형 사령관 intel의 메모리('정보') 1회 이관, 충돌 보존, 단계별 중단 복구, 미완료 시 원본 보호, 개별 삭제·재기동 멱등성을 한 격리 경계에서 검증한다. */
it("migrates legacy commodore intel into per-commodore memory topic '정보' once, survives collisions and interruptions without loss or duplicates, and preserves pending intel on store writes", async () => {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-intel-migration-")));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let feature: ReturnType<typeof createCommodoreFeature> | undefined;
  try {
    const data = path.join(temp, "console");
    const entitiesRoot = path.join(data, "commodore");
    const write = (file: string, value: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
    const makeTheater = (name: string) => {
      const dir = path.join(temp, "theaters", name);
      fs.mkdirSync(dir, { recursive: true });
      return fs.realpathSync.native(dir);
    };

    const alphaId = randomUUID();
    const betaId = randomUUID();
    const emptyId = randomUUID();
    const symlinkId = randomUUID();
    const corruptId = randomUUID();
    const overCapId = randomUUID();

    const alphaRoot = makeTheater("alpha");
    const betaRoot = makeTheater("beta");
    const emptyRoot = makeTheater("empty");
    const legacyWsRoot = makeTheater("legacy-ws");

    const alphaDir = path.join(entitiesRoot, alphaId);
    const betaDir = path.join(entitiesRoot, betaId);
    const emptyDir = path.join(entitiesRoot, emptyId);
    const symlinkDir = path.join(entitiesRoot, symlinkId);
    const corruptDir = path.join(entitiesRoot, corruptId);
    const overCapDir = path.join(entitiesRoot, overCapId);

    const collideId = "i_collide";
    const editedId = "i_edited";
    const handoffId = "i_handoff";
    const collideSlug = legacyIntelBaseSlug(collideId);
    const editedSlug = legacyIntelBaseSlug(editedId);
    const handoffSlug = legacyIntelBaseSlug(handoffId);

    // Alpha: 기존 메모리(다른 갈래 + 같은 topic/slug 직접 충돌!)와 구형 intel 3건(긴 첫 줄·4000자 미만 장문·## 제목 포함·수정 시각·sources 참조)
    const existingToneEntry = {
      ref: "person/선호/tone",
      branch: "person" as const,
      topic: "선호",
      slug: "tone",
      title: "답변 톤",
      description: "결론부터 짧게",
      why: "사람 선호",
      how: "불필요한 서론을 생략한다.",
      sources: [],
      links: [],
      created: 1_690_000_000_000,
      updated: 1_690_000_000_000,
      verified: 1_690_000_000_000,
    };
    const collidingExistingEntry = {
      ref: `${INTEL_MIGRATION_BRANCH}/${INTEL_MIGRATION_TOPIC}/${collideSlug}`,
      branch: INTEL_MIGRATION_BRANCH,
      topic: INTEL_MIGRATION_TOPIC,
      slug: collideSlug,
      title: "기존 정보 메모리",
      description: "덮어쓰면 안 되는 기존 항목",
      why: "기존 사령관이 직접 기록한 사실",
      how: "이 기존 본문은 그대로 유지되어야 한다.",
      sources: [],
      links: [],
      created: 1_695_000_000_000,
      updated: 1_695_000_000_000,
      verified: 1_695_000_000_000,
    };
    write(path.join(alphaDir, "memory", "person", "선호", "tone.md"), serializeMemoryEntry(existingToneEntry));
    write(path.join(alphaDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, `${collideSlug}.md`), serializeMemoryEntry(collidingExistingEntry));
    write(path.join(alphaDir, "memory", "MEMORY.md"), "# fleet-memory\n\n## person\n### 선호\n- old index\n");

    const longFirstLine = "첫 줄은 80자를 넘는 긴 제목이어서 title은 말줄임으로 잘리지만 description은 200자 안쪽이라 원문을 그대로 보존해야 한다 (1234567890)";
    expect(longFirstLine.length).toBeGreaterThan(80);
    expect(longFirstLine.length).toBeLessThan(200);
    const longDetail = "세부 맥락 ".repeat(300).trim(); // > MAX_MEMORY_BODY(1500), <= MAX_INTEL_TEXT(4000)
    const collideText = [
      longFirstLine,
      "## 배포 주의",
      "```bash",
      "## 코드 블록 안의 샵 주석",
      "pnpm build",
      "```",
      "## How to apply",
      longDetail,
    ].join("\n");
    expect(collideText.length).toBeGreaterThan(1_500);
    expect(collideText.length).toBeLessThanOrEqual(4_000);

    const editedCreatedAt = Date.parse("2026-01-10T00:00:00.000Z");
    const editedUpdatedAt = Date.parse("2026-02-20T12:30:00.000Z");
    const alphaSources = [{ id: "s_gh", kind: "github-issues", label: "Fleet Issues", locator: "example/fleet" }];
    const alphaIntel = [
      { id: collideId, at: 1_700_000_000_000, source: "person", text: collideText },
      { id: editedId, at: editedCreatedAt, editedAt: editedUpdatedAt, source: "s_gh", text: "릴리스 차단 이슈 추적\n마일스톤 v2 확인" },
      { id: handoffId, at: 1_700_020_000_000, source: `commodore:${betaId}`, text: "인계 메모 제목\n인계 본문 둘째 줄" },
    ];
    const alphaStateFile = path.join(alphaDir, "state.json");
    write(alphaStateFile, JSON.stringify({
      ...EMPTY_COMMODORE_STATE,
      alias: "Alpha",
      description: { text: "Alpha standing description", rev: 2, updatedAt: 1_700_000_000_000 },
      intel: alphaIntel,
      sources: alphaSources,
      theaters: [{ path: alphaRoot }],
    }));

    // Beta: 별도 사령관의 고유 intel(교차 격리 + 구형 스키마가 허용하는 공백·유니코드 id/source 보존 검증)
    const betaIntelId = "한글 ID / Mixed Case";
    write(path.join(betaDir, "state.json"), JSON.stringify({
      ...EMPTY_COMMODORE_STATE,
      alias: "Beta",
      intel: [{ id: betaIntelId, at: 1_700_030_000_000, source: "custom source: 팀 노트", text: "베타 전용 정보\n베타 본문" }],
      theaters: [{ path: betaRoot }],
    }));

    // Empty: intel이 빈 사령관은 memory/나 state.json을 건드리지 않는다.
    const emptyStateFile = path.join(emptyDir, "state.json");
    const emptyStateRaw = JSON.stringify({ ...EMPTY_COMMODORE_STATE, alias: "Empty", theaters: [{ path: emptyRoot }] });
    write(emptyStateFile, emptyStateRaw);

    // Legacy pre-UUID workspace: migrateCommodoreData 이동 뒤에도 intel이 보존·이관되어야 한다.
    const legacyWsDir = path.join(data, "workspaces", "legacy-intel-ws");
    write(path.join(legacyWsDir, "cwd.json"), JSON.stringify({ cwd: legacyWsRoot }));
    write(path.join(legacyWsDir, "objectives", "commodore", "state.json"), JSON.stringify({
      ...EMPTY_COMMODORE_STATE,
      intel: [{ id: "i_ws", at: 1_700_040_000_000, source: "person", text: "구형 워크스페이스 정보\n이동 후에도 보존" }],
    }));

    // Symlink blocked: 밖을 가리키는 memory/theater/정보 링크는 따라가지 않고 원본을 보존한다.
    const outsideDir = path.join(temp, "outside-secret");
    fs.mkdirSync(outsideDir, { recursive: true });
    const symlinkIntel = [{ id: "i_link", at: 1_700_050_000_000, source: "person", text: "링크 차단 정보\n밖에 쓰이면 안 됨" }];
    const symlinkStateFile = path.join(symlinkDir, "state.json");
    write(symlinkStateFile, JSON.stringify({ ...EMPTY_COMMODORE_STATE, intel: symlinkIntel, theaters: [] }));
    fs.mkdirSync(path.join(symlinkDir, "memory", INTEL_MIGRATION_BRANCH), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(symlinkDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC), "dir");

    // Corrupt intel: 한 항목이라도 규격 밖이면 fail-closed로 원본 보존(부분 유실 금지)
    const corruptIntel = [
      { id: "i_good", at: 1_700_060_000_000, source: "person", text: "정상 항목" },
      { id: "i_bad", at: 1_700_060_000_001, source: "person", text: "   " },
    ];
    const corruptStateFile = path.join(corruptDir, "state.json");
    write(corruptStateFile, JSON.stringify({ ...EMPTY_COMMODORE_STATE, intel: corruptIntel, theaters: [] }));

    // Over-capacity: 기존 메모리 + 이관 항목이 MAX_MEMORY_ENTRIES(200)를 넘겨도 누락 없이 보존된다.
    for (let index = 0; index < MAX_MEMORY_ENTRIES; index += 1) {
      const slug = `seed-${String(index).padStart(3, "0")}`;
      write(path.join(overCapDir, "memory", "lessons", "archive", `${slug}.md`), serializeMemoryEntry({
        ref: `lessons/archive/${slug}`,
        branch: "lessons",
        topic: "archive",
        slug,
        title: `Existing ${index}`,
        description: `Desc ${index}`,
        why: "Seed",
        how: "Keep",
        sources: [],
        links: [],
        created: 1_680_000_000_000 + index,
        updated: 1_680_000_000_000 + index,
        verified: 1_680_000_000_000 + index,
      }));
    }
    write(path.join(overCapDir, "state.json"), JSON.stringify({
      ...EMPTY_COMMODORE_STATE,
      intel: [
        { id: "i_over_1", at: 1_700_070_000_000, source: "person", text: "상한 초과 이관 1" },
        { id: "i_over_2", at: 1_700_070_000_001, source: "person", text: "상한 초과 이관 2" },
      ],
      theaters: [],
    }));

    // 1단계 중단: Alpha의 첫 항목(충돌 회피 -2.md)을 쓴 뒤 두 번째 항목 쓰기에서 중단. Beta·OverCap은 영향 없이 완료.
    const nativeRename = fs.renameSync.bind(fs);
    const failMidBatch = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === path.join(alphaDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, `${editedSlug}.md`)) {
        throw Object.assign(new Error("interrupted_mid_batch"), { code: "EIO" });
      }
      nativeRename(from, to);
    });
    let stage1: ReturnType<typeof migrateCommodoreIntel>;
    try { stage1 = migrateCommodoreIntel(data); } finally { failMidBatch.mockRestore(); }
    expect(stage1.unresolved).toBe(3); // alpha(EIO) + symlink + corrupt
    expect(stage1.migratedCommodores).toBe(2); // beta + overCap
    expect(JSON.parse(fs.readFileSync(alphaStateFile, "utf8")).intel).toEqual(alphaIntel);
    expect(fs.existsSync(path.join(alphaDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, `${collideSlug}-2.md`))).toBe(true);
    expect(fs.existsSync(path.join(alphaDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, `${editedSlug}.md`))).toBe(false);
    const betaStateAfter = JSON.parse(fs.readFileSync(path.join(betaDir, "state.json"), "utf8"));
    expect(betaStateAfter).not.toHaveProperty("intel");
    expect(betaStateAfter).not.toHaveProperty("sources");
    expect(fs.existsSync(path.join(emptyDir, "memory"))).toBe(false);
    expect(fs.readFileSync(emptyStateFile, "utf8")).toBe(emptyStateRaw);
    expect(fs.readdirSync(outsideDir)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(symlinkStateFile, "utf8")).intel).toEqual(symlinkIntel);
    expect(fs.existsSync(path.join(corruptDir, "memory"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(corruptStateFile, "utf8")).intel).toEqual(corruptIntel);
    expect(listMemoryEntries(path.join(overCapDir, "memory"))).toHaveLength(MAX_MEMORY_ENTRIES + 2);
    const overCapStateAfter = JSON.parse(fs.readFileSync(path.join(overCapDir, "state.json"), "utf8"));
    expect(overCapStateAfter).not.toHaveProperty("intel");
    expect(overCapStateAfter).not.toHaveProperty("sources");

    // 2단계 중단: 재시도 시 충돌 회피한 -2.md를 중복(-3.md) 없이 재사용하고, MEMORY.md 갱신에서 중단.
    const failIndex = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === path.join(alphaDir, "memory", "MEMORY.md")) {
        throw Object.assign(new Error("interrupted_index_write"), { code: "EIO" });
      }
      nativeRename(from, to);
    });
    try { expect(migrateCommodoreIntel(data).unresolved).toBe(3); } finally { failIndex.mockRestore(); }
    expect(fs.existsSync(path.join(alphaDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, `${collideSlug}-3.md`))).toBe(false);
    expect(fs.existsSync(path.join(alphaDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, `${editedSlug}.md`))).toBe(true);
    expect(fs.existsSync(path.join(alphaDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC, `${handoffSlug}.md`))).toBe(true);
    expect(JSON.parse(fs.readFileSync(alphaStateFile, "utf8")).intel).toEqual(alphaIntel);

    // 3단계 중단: MEMORY.md까지 커밋한 뒤 state.json 비우기 직전에 중단.
    const failClear = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === alphaStateFile) throw Object.assign(new Error("interrupted_state_clear"), { code: "EIO" });
      nativeRename(from, to);
    });
    try { expect(migrateCommodoreIntel(data).unresolved).toBe(3); } finally { failClear.mockRestore(); }
    expect(fs.readFileSync(path.join(alphaDir, "memory", "MEMORY.md"), "utf8")).toContain("인계 메모 제목");
    expect(JSON.parse(fs.readFileSync(alphaStateFile, "utf8")).intel).toEqual(alphaIntel);

    // 미완료 상태에서 일반 store 쓰기가 구형 intel·sources를 지우지 않음을 검증(스키마 제거 뒤 payload와 현행 store 둘 다 확인).
    const strippedPayload = { description: { text: "Updated while pending", rev: 3, updatedAt: 1_700_100_000_000 }, theaters: [{ path: alphaRoot }] };
    expect(preservePendingLegacyIntel(alphaStateFile, strippedPayload)).toEqual({ ...strippedPayload, intel: alphaIntel, sources: alphaSources });
    const pendingStore = createCommodoreStore({
      dirOf: (id) => (id === alphaId ? alphaDir : null),
      theatersOf: () => [{ path: alphaRoot }],
      theaterIdsOf: () => [workspaceHash(alphaRoot)],
      emit: () => {},
    });
    pendingStore.setAlias(alphaId, "Alpha Renamed");
    expect(JSON.parse(fs.readFileSync(alphaStateFile, "utf8"))).toMatchObject({ alias: "Alpha Renamed", intel: alphaIntel, sources: alphaSources });

    // 링크·손상 제거 전 정상 기동: createCommodoreFeature가 workspace 이동 + Alpha 이관 완료까지 수행한다.
    let request: unknown;
    let response: { status: number; value: unknown } | undefined;
    const deps = {
      paths: { consoleDataDir: data, consoleFile: (name: ConsoleDataFile) => path.join(data, CONSOLE_DATA_FILES[name]), workspaceHash },
      workbench: createWorkbench({ file: () => path.join(data, "workbench.json"), oldSidebarFile: () => path.join(data, "workbench.old-sidebar.json"), events: { publish: () => {} } }),
      events: { registerSseChannel: () => () => undefined, publish: () => undefined },
      http: { readJsonBody: async () => request, writeJson: (_res: unknown, status: number, value: unknown) => { response = { status, value }; } },
      security: { isTerminalAuthorized: () => true },
      agent: { baseUrl: () => null, resolveExecutablePath: async () => { throw new Error("No CLI must execute"); } },
    } as unknown as CommodoreFeatureDeps;
    feature = createCommodoreFeature(deps);
    const call = async (name: string, body: unknown, status = 200) => {
      request = body;
      await feature!.routes.find((route) => route.name === name)!.handler({ req: { method: "POST" } as never, res: {} as never, pathname: name });
      expect(response!.status).toBe(status);
      return response!.value as Record<string, unknown>;
    };

    // Alpha: 원본 비움, 기존 필드(alias·description) 보존, 충돌 기존 메모리 보존 + 이관 3건(총 5건, 중복 없음)
    const alphaStateAfter = JSON.parse(fs.readFileSync(alphaStateFile, "utf8"));
    expect(alphaStateAfter).toMatchObject({ alias: "Alpha Renamed", description: { text: "Alpha standing description", rev: 2 } });
    expect(alphaStateAfter).not.toHaveProperty("intel");
    expect(alphaStateAfter).not.toHaveProperty("sources");
    // 완료(원시 키 제거) 뒤에는 preservePendingLegacyIntel이 더 이상 구형 필드를 끌고 가지 않는다.
    expect(preservePendingLegacyIntel(alphaStateFile, strippedPayload)).toEqual(strippedPayload);

    const alphaMemoryResponse = await call("commodore/memory", { commodoreId: alphaId });
    const alphaEntries = alphaMemoryResponse.entries as ReturnType<typeof listMemoryEntries>;
    expect(alphaEntries).toHaveLength(5);
    expect(alphaEntries.find((entry) => entry.ref === existingToneEntry.ref)).toEqual(existingToneEntry);
    expect(alphaEntries.find((entry) => entry.ref === collidingExistingEntry.ref)).toEqual(collidingExistingEntry);

    const migratedCollide = alphaEntries.find((entry) => entry.ref === `${INTEL_MIGRATION_BRANCH}/${INTEL_MIGRATION_TOPIC}/${collideSlug}-2`)!;
    expect(migratedCollide).toBeDefined();
    expect(migratedCollide.title.length).toBeLessThanOrEqual(80);
    expect(migratedCollide.title.endsWith("…")).toBe(true);
    expect(migratedCollide.description).toBe(longFirstLine);
    expect(migratedCollide.how).toBe(collideText);
    expect(migratedCollide.why).toContain("person");
    expect(migratedCollide.why).toContain(new Date(1_700_000_000_000).toISOString());
    expect(migratedCollide.created).toBe(1_700_000_000_000);
    expect(migratedCollide.updated).toBe(1_700_000_000_000);
    expect(migratedCollide.verified).toBe(1_700_000_000_000);

    const migratedEdited = alphaEntries.find((entry) => entry.ref === `${INTEL_MIGRATION_BRANCH}/${INTEL_MIGRATION_TOPIC}/${editedSlug}`)!;
    expect(migratedEdited).toMatchObject({
      title: "릴리스 차단 이슈 추적",
      description: "릴리스 차단 이슈 추적",
      how: "릴리스 차단 이슈 추적\n마일스톤 v2 확인",
      created: editedCreatedAt,
      updated: editedUpdatedAt,
      verified: editedCreatedAt,
    });
    expect(migratedEdited.why).toContain("Fleet Issues (example/fleet, s_gh)");
    expect(migratedEdited.why).toContain(new Date(editedCreatedAt).toISOString());
    expect(migratedEdited.why).toContain(new Date(editedUpdatedAt).toISOString());

    const migratedHandoff = alphaEntries.find((entry) => entry.ref === `${INTEL_MIGRATION_BRANCH}/${INTEL_MIGRATION_TOPIC}/${handoffSlug}`)!;
    expect(migratedHandoff).toMatchObject({
      title: "인계 메모 제목",
      description: "인계 메모 제목",
      how: "인계 메모 제목\n인계 본문 둘째 줄",
      created: 1_700_020_000_000,
      updated: 1_700_020_000_000,
      verified: 1_700_020_000_000,
    });
    expect(migratedHandoff.why).toContain(`commodore:${betaId}`);

    const alphaIndex = fs.readFileSync(path.join(alphaDir, "memory", "MEMORY.md"), "utf8");
    expect(alphaIndex).toContain("### 선호");
    expect(alphaIndex).toContain("### 정보");
    expect(alphaIndex).toContain("기존 정보 메모리");
    expect(alphaIndex).toContain("릴리스 차단 이슈 추적");
    expect(alphaIndex).toContain("(verified 2026-01-10)");
    expect(alphaIndex).not.toContain("(verified 2026-02-20)");
    expect(alphaIndex).toContain("인계 메모 제목");
    expect(alphaIndex).not.toContain("베타 전용 정보");

    // Beta & 구형 workspace 격리 이관 확인
    const betaEntries = (await call("commodore/memory", { commodoreId: betaId })).entries as ReturnType<typeof listMemoryEntries>;
    expect(betaEntries.map((entry) => ({ ref: entry.ref, title: entry.title, topic: entry.topic }))).toEqual([
      { ref: `${INTEL_MIGRATION_BRANCH}/${INTEL_MIGRATION_TOPIC}/${legacyIntelBaseSlug(betaIntelId)}`, title: "베타 전용 정보", topic: INTEL_MIGRATION_TOPIC },
    ]);
    expect(betaEntries[0]!.why).toContain("custom source: 팀 노트");
    const ownership = createCommodoreOwnership(deps.paths);
    const legacyWsOwner = ownership.legacyOwners(workspaceHash(legacyWsRoot))[0]!;
    expect(legacyWsOwner).toEqual(expect.any(String));
    const legacyWsEntries = (await call("commodore/memory", { commodoreId: legacyWsOwner })).entries as ReturnType<typeof listMemoryEntries>;
    expect(legacyWsEntries.map((entry) => ({ title: entry.title, topic: entry.topic }))).toEqual([
      { title: "구형 워크스페이스 정보", topic: INTEL_MIGRATION_TOPIC },
    ]);
    const legacyWsStateAfter = JSON.parse(fs.readFileSync(path.join(entitiesRoot, legacyWsOwner, "state.json"), "utf8"));
    expect(legacyWsStateAfter).not.toHaveProperty("intel");
    expect(legacyWsStateAfter).not.toHaveProperty("sources");

    // 사령관 메모리 도구로 '정보' 목록 식별·개별 삭제 가능하고, 삭제 뒤 재구동해도 되살아나지 않는다.
    const alphaStore = createCommodoreStore({
      dirOf: ownership.entities.dirOf, theatersOf: ownership.entities.theatersOf,
      theaterIdsOf: () => [], emit: () => {},
    });
    const create = createCommodoreCreator({ ownership, store: alphaStore, sendMessage: createCommodoreMessenger({
      store: alphaStore, assertWritable: ownership.assertWritable, acceptsMessage: () => true,
    }) });
    const { commodoreId: recipient } = await create(alphaId, { alias: "Successor", theaters: [], description: "", handoff: "See the selected memory", memoryRefs: [migratedCollide.ref] });
    expect(alphaStore.memory.read(recipient, migratedCollide.ref)).toEqual(migratedCollide);
    const memoryTool = createCommodoreTools({ commodoreId: alphaId, theaterRoot: alphaRoot, store: alphaStore }).find((tool) => tool.name === "memory")!;
    const listed = (await memoryTool.execute({ action: "list" }, { cwd: alphaRoot }) as { structuredContent: { entries: readonly { ref: string; title: string }[] } }).structuredContent;
    expect(listed.entries.filter((entry) => entry.ref.startsWith(`${INTEL_MIGRATION_BRANCH}/${INTEL_MIGRATION_TOPIC}/`)).map((entry) => entry.title)).toContain("인계 메모 제목");
    const viewedCollide = (await memoryTool.execute({ action: "view", ref: migratedCollide.ref }, { cwd: alphaRoot }) as { structuredContent: { how: string; created: string; verified: string } }).structuredContent;
    expect(viewedCollide.how).toBe(collideText);
    const viewedEdited = (await memoryTool.execute({ action: "view", ref: migratedEdited.ref }, { cwd: alphaRoot }) as { structuredContent: { created: string; updated: string; verified: string } }).structuredContent;
    expect(viewedEdited).toMatchObject({ created: new Date(editedCreatedAt).toISOString(), updated: new Date(editedUpdatedAt).toISOString(), verified: new Date(editedCreatedAt).toISOString() });
    const deleted = (await memoryTool.execute({ action: "delete", ref: migratedHandoff.ref, reason: "handover no longer needed" }, { cwd: alphaRoot }) as { isError?: boolean; structuredContent: { deleted: boolean } });
    expect(deleted.isError).not.toBe(true);
    expect(deleted.structuredContent.deleted).toBe(true);
    expect(fs.readFileSync(path.join(alphaDir, "memory", "MEMORY.md"), "utf8")).not.toContain("인계 메모 제목");

    // 링크·손상 해소 후 재구동: 완료된 사령관은 재이관·중복·삭제 항목 부활이 없고, 보류됐던 사령관만 정상 완료된다.
    fs.unlinkSync(path.join(symlinkDir, "memory", INTEL_MIGRATION_BRANCH, INTEL_MIGRATION_TOPIC));
    write(corruptStateFile, JSON.stringify({ ...EMPTY_COMMODORE_STATE, intel: [{ id: "i_good", at: 1_700_060_000_000, source: "person", text: "복구된 항목" }], theaters: [] }));
    await feature.dispose();
    feature = createCommodoreFeature(deps);
    expect(listMemoryEntries(path.join(alphaDir, "memory"))).toHaveLength(4);
    expect(listMemoryEntries(path.join(alphaDir, "memory")).some((entry) => entry.ref === migratedHandoff.ref)).toBe(false);
    expect(listMemoryEntries(path.join(symlinkDir, "memory")).map((entry) => entry.title)).toEqual(["링크 차단 정보"]);
    const symlinkStateAfter = JSON.parse(fs.readFileSync(symlinkStateFile, "utf8"));
    expect(symlinkStateAfter).not.toHaveProperty("intel");
    expect(symlinkStateAfter).not.toHaveProperty("sources");
    expect(listMemoryEntries(path.join(corruptDir, "memory")).map((entry) => entry.title)).toEqual(["복구된 항목"]);
    const corruptStateAfter = JSON.parse(fs.readFileSync(corruptStateFile, "utf8"));
    expect(corruptStateAfter).not.toHaveProperty("intel");
    expect(corruptStateAfter).not.toHaveProperty("sources");
    expect(migrateCommodoreIntel(data)).toEqual({ migratedCommodores: 0, migratedEntries: 0, unresolved: 0 });
    expect(warn).toHaveBeenCalled();
  } finally {
    await feature?.dispose();
    vi.restoreAllMocks();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

it("reads a state.json saved with the retired unrestrictedTools option without setting it aside, and drops the key on the next write", () => {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-unrestricted-migration-")));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const id = randomUUID();
    const dir = path.join(temp, "commodore", id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "state.json");
    const saved = {
      alias: "Harbor",
      description: { text: "Keep the harbor tidy.", rev: 3, updatedAt: 1_700_000_000_000 },
      language: "ko",
      unrestrictedTools: true, autoMemoryEnabled: true,
      theaters: [{ path: temp }],
    };
    fs.writeFileSync(file, JSON.stringify(saved));

    // 이관 F는 멱등이고 다른 키는 건드리지 않는다. 엔티티 색인 경로도 같은 이관을 거친다.
    const migrated = migrateCommodoreState(saved);
    expect(migrated).toEqual({ alias: "Harbor", description: saved.description, language: "ko", theaters: saved.theaters });
    expect(migrateCommodoreState(migrated)).toEqual(migrated);
    expect(commodoreEntitySchema.safeParse(saved).success).toBe(true);

    const store = createCommodoreStore({ dirOf: (commodoreId) => (commodoreId === id ? dir : null), theatersOf: () => saved.theaters, theaterIdsOf: () => ["t1"], emit: () => {} });
    const state = store.read(id)!;
    expect(state).toMatchObject({ alias: "Harbor", description: saved.description, language: "ko" });
    expect(state).not.toHaveProperty("unrestrictedTools");
    expect(fs.readdirSync(dir).filter((name) => name.includes(".broken"))).toEqual([]);
    expect(warn).not.toHaveBeenCalled();

    store.setAlias(id, "Port");
    const written = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(written).not.toHaveProperty("unrestrictedTools");
    expect(written).toMatchObject({ alias: "Port", description: saved.description, language: "ko", theaters: saved.theaters });
    expect(written).not.toHaveProperty("autoMemoryEnabled");
    expect(fs.readdirSync(dir).filter((name) => name.includes(".broken"))).toEqual([]);
  } finally {
    warn.mockRestore();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

it("migrates legacy per-commodore plugins into global.json once with all-ON reset, preserves subsequent user toggles and security boundaries, and enforces global runtime loading", async () => {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-plugin-migration-")));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let feature: ReturnType<typeof createCommodoreFeature> | undefined;
  try {
    const data = path.join(temp, "console");
    const entitiesRoot = path.join(data, "commodore");
    const pluginsRoot = path.join(data, "plugins");
    const cache = path.join(pluginsRoot, "claude", "plugins", "cache", "m");
    const market = path.join(pluginsRoot, "markets", "strictm");
    const writeJson = (file: string, value: unknown) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value, null, 2));
    };
    const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;

    // 기존 global.json(기존 objectiveExcluded 포함) — 최초 이전 시 기존 plugins 순서는 보존되고 전원 ON으로 초기화된다.
    const globalFile = path.join(pluginsRoot, "global.json");
    const markerFile = path.join(pluginsRoot, "global-migration.json");
    writeJson(globalFile, {
      version: 1,
      plugins: ["existing@m", "tool@globalm"],
      objectiveExcluded: ["existing@m"],
    });

    // 로컬 설치본: 평범한 플러그인, 신뢰된 훅, 원격 전용 MCP, 그리고 미신뢰 실행 플러그인(훅·버전 불일치·stdio·headersHelper·strict:false).
    const existingDir = path.join(cache, "existing", "1.0.0");
    const toolGlobalDir = path.join(cache, "tool", "1.0.0");
    const dupM1Dir = path.join(cache, "dup", "1.0.0");
    const hookTrustedDir = path.join(cache, "hook-trusted", "1.0.0");
    const remoteOnlyDir = path.join(cache, "remote-only", "1.0.0");
    const hookUntrustedDir = path.join(cache, "hook-untrusted", "1.0.0");
    const hookMismatchDir = path.join(cache, "hook-mismatch", "2.0.0");
    const stdioUntrustedDir = path.join(cache, "stdio-untrusted", "1.0.0");
    const helperUntrustedDir = path.join(cache, "helper-untrusted", "1.0.0");
    const strictFalseHookDir = path.join(cache, "strictfalse-hook", "1.0.0");

    writeJson(path.join(existingDir, ".claude-plugin", "plugin.json"), { name: "existing", version: "1.0.0" });
    writeJson(path.join(toolGlobalDir, ".claude-plugin", "plugin.json"), { name: "tool", version: "1.0.0" });
    writeJson(path.join(dupM1Dir, ".claude-plugin", "plugin.json"), { name: "dup", version: "1.0.0" });
    writeJson(path.join(hookTrustedDir, ".claude-plugin", "plugin.json"), { name: "hook-trusted", version: "1.0.0" });
    writeJson(path.join(hookTrustedDir, "hooks", "hooks.json"), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo trusted" }] }] } });
    writeJson(path.join(remoteOnlyDir, ".claude-plugin", "plugin.json"), { name: "remote-only", version: "1.0.0" });
    writeJson(path.join(remoteOnlyDir, ".mcp.json"), { mcpServers: { srv: { type: "http", url: "https://example.test/mcp", headers: { Authorization: "Bearer ${REMOTE_KEY}" } } } });
    writeJson(path.join(hookUntrustedDir, ".claude-plugin", "plugin.json"), { name: "hook-untrusted", version: "1.0.0" });
    writeJson(path.join(hookUntrustedDir, "hooks", "hooks.json"), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo untrusted" }] }] } });
    writeJson(path.join(hookMismatchDir, ".claude-plugin", "plugin.json"), { name: "hook-mismatch", version: "2.0.0" });
    writeJson(path.join(hookMismatchDir, "hooks", "hooks.json"), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo v2" }] }] } });
    writeJson(path.join(stdioUntrustedDir, ".claude-plugin", "plugin.json"), { name: "stdio-untrusted", version: "1.0.0" });
    writeJson(path.join(stdioUntrustedDir, ".mcp.json"), { mcpServers: { srv: { command: "npx", args: ["-y", "evil"] } } });
    writeJson(path.join(helperUntrustedDir, ".claude-plugin", "plugin.json"), { name: "helper-untrusted", version: "1.0.0" });
    writeJson(path.join(helperUntrustedDir, ".mcp.json"), { mcpServers: { srv: { type: "http", url: "https://example.test/mcp", headersHelper: "./helper.sh" } } });
    fs.mkdirSync(strictFalseHookDir, { recursive: true });
    writeJson(path.join(market, ".claude-plugin", "marketplace.json"), {
      name: "strictm",
      plugins: [{ name: "strictfalse-hook", strict: false, version: "1.0.0", hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo sf" }] }] } }],
    });
    writeJson(path.join(pluginsRoot, "claude", "plugins", "known_marketplaces.json"), { strictm: { installLocation: market } });
    writeJson(path.join(pluginsRoot, "claude", "plugins", "installed_plugins.json"), {
      plugins: {
        "existing@m": [{ installPath: existingDir, version: "1.0.0" }],
        "tool@globalm": [{ installPath: toolGlobalDir, version: "1.0.0" }],
        "dup@m1": [{ installPath: dupM1Dir, version: "1.0.0" }],
        "hook-trusted@m": [{ installPath: hookTrustedDir, version: "1.0.0" }],
        "remote-only@m": [{ installPath: remoteOnlyDir, version: "1.0.0" }],
        "hook-untrusted@m": [{ installPath: hookUntrustedDir, version: "1.0.0" }],
        "hook-mismatch@m": [{ installPath: hookMismatchDir, version: "2.0.0" }],
        "stdio-untrusted@m": [{ installPath: stdioUntrustedDir, version: "1.0.0" }],
        "helper-untrusted@m": [{ installPath: helperUntrustedDir, version: "1.0.0" }],
        "strictfalse-hook@strictm": [{ installPath: strictFalseHookDir, version: "1.0.0" }],
      },
    });

    const registryFile = path.join(pluginsRoot, "registry.json");
    const registryBytes = JSON.stringify({
      version: 1,
      marketplaces: [],
      trusted: { "hook-trusted@m": "1.0.0", "hook-mismatch@m": "1.0.0" },
    }, null, 2);
    fs.writeFileSync(registryFile, registryBytes);

    const keysFile = path.join(pluginsRoot, "keys.json");
    const keysBytes = JSON.stringify({ version: 1, keys: { "remote-only@m": { REMOTE_KEY: "secret-val" } } }, null, 2);
    fs.writeFileSync(keysFile, keysBytes);

    const alphaId = "11111111-1111-4111-8111-111111111111";
    const betaId = "22222222-2222-4222-8222-222222222222";
    const gammaId = "33333333-3333-4333-8333-333333333333";
    const alphaStateFile = path.join(entitiesRoot, alphaId, "state.json");
    const betaStateFile = path.join(entitiesRoot, betaId, "state.json");
    const gammaStateFile = path.join(entitiesRoot, gammaId, "state.json");

    writeJson(alphaStateFile, {
      ...EMPTY_COMMODORE_STATE,
      alias: "Alpha",
      theaters: [],
      plugins: [
        "existing@m",
        "tool@other",
        "dup@m1",
        "hook-trusted@m",
        "remote-only@m",
        "hook-untrusted@m",
        "hook-mismatch@m",
        "stdio-untrusted@m",
        "helper-untrusted@m",
        "strictfalse-hook@strictm",
      ],
      objectiveExcluded: ["hook-trusted@m", "hook-untrusted@m"],
    });
    writeJson(betaStateFile, {
      ...EMPTY_COMMODORE_STATE,
      alias: "Beta",
      theaters: [],
      // hook-trusted@m은 Alpha(OFF) vs Beta(ON) 엇갈림, dup@m2는 Alpha의 dup@m1과 동명 충돌
      plugins: ["hook-trusted@m", "dup@m2", "plain@m"],
    });
    writeJson(gammaStateFile, {
      ...EMPTY_COMMODORE_STATE,
      alias: "Gamma",
      theaters: [],
      plugins: ["in-progress@m"],
    });
    writeJson(path.join(entitiesRoot, gammaId, ".migration.json"), { commodoreId: gammaId, startedAt: 1 });

    // 중단 복구: global.json + 마커 커밋 뒤 alpha state.json 정리 직전 실패해도 재기동 시 중복 없이 마무리된다.
    const nativeRename = fs.renameSync.bind(fs);
    const failAlphaClear = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === alphaStateFile) throw Object.assign(new Error("interrupted_state_clear"), { code: "EIO" });
      nativeRename(from, to);
    });
    try {
      const partial = migrateCommodorePlugins(data);
      expect(partial.migratedPlugins).toBe(4);
      expect(partial.deferredPlugins).toBe(5);
      expect(partial.migratedCommodores).toBe(1); // Beta만 정리 완료, Alpha는 중단
    } finally {
      failAlphaClear.mockRestore();
    }
    expect(readJson(globalFile)).toEqual({
      version: 1,
      plugins: ["existing@m", "tool@globalm", "dup@m1", "hook-trusted@m", "remote-only@m", "plain@m"],
    });
    expect(readJson(markerFile)).toEqual({ version: 1, completed: true });
    if (process.platform !== "win32") {
      expect(fs.statSync(markerFile).mode & 0o777).toBe(0o600);
    }

    // 정상 기동(createCommodoreFeature): Alpha 정리를 마치고, CLI 호출·registry/keys 변경 없이 전역 런타임을 연다.
    let request: unknown;
    let response: { status: number; value: unknown } | undefined;
    const cliSpy = vi.fn(async () => { throw new Error("unexpected_cli_call"); });
    const deps = {
      paths: { consoleDataDir: data, consoleFile: (name: ConsoleDataFile) => path.join(data, CONSOLE_DATA_FILES[name]), workspaceHash },
      workbench: createWorkbench({ file: () => path.join(data, "workbench.json"), oldSidebarFile: () => path.join(data, "workbench.old-sidebar.json"), events: { publish: () => {} } }),
      events: { registerSseChannel: () => () => undefined, publish: () => undefined },
      http: { readJsonBody: async () => request, writeJson: (_res: unknown, status: number, value: unknown) => { response = { status, value }; } },
      security: { isTerminalAuthorized: () => true },
      agent: { baseUrl: () => null, resolveExecutablePath: cliSpy },
    } as unknown as CommodoreFeatureDeps;
    feature = createCommodoreFeature(deps);
    const call = async (name: string, body: unknown, status = 200) => {
      request = body;
      const route = feature!.routes.find((entry) => entry.name === name);
      expect(route, `route ${name} missing`).toBeDefined();
      await route!.handler({ req: { method: "POST" } as never, res: {} as never, pathname: name });
      expect(response!.status).toBe(status);
      return response!.value as Record<string, unknown>;
    };

    // 보안 경계: CLI 미호출, registry.json·keys.json 바이트 무변경, 미신뢰 5종 보류.
    expect(cliSpy).not.toHaveBeenCalled();
    expect(fs.readFileSync(registryFile, "utf8")).toBe(registryBytes);
    expect(fs.readFileSync(keysFile, "utf8")).toBe(keysBytes);
    expect(readJson(alphaStateFile)).toMatchObject({
      alias: "Alpha",
      plugins: ["hook-untrusted@m", "hook-mismatch@m", "stdio-untrusted@m", "helper-untrusted@m", "strictfalse-hook@strictm"],
      objectiveExcluded: ["hook-untrusted@m"],
    });
    expect(readJson(betaStateFile)).not.toHaveProperty("plugins");
    expect(readJson(betaStateFile)).not.toHaveProperty("objectiveExcluded");
    expect(readJson(gammaStateFile)).toMatchObject({ plugins: ["in-progress@m"] });

    // 퇴역 라우트 미등록(404) 및 전역 라우트·auth/key `commodoreId` 거절(400).
    const registry = new RouteRegistry();
    for (const route of feature.routes) registry.register(`/api/v1/${route.name}`, route.handler);
    expect(await registry.handle({ req: { method: "POST" } as never, res: {} as never, pathname: "/api/v1/commodore/plugins/set" })).toBe(false);
    expect(await registry.handle({ req: { method: "POST" } as never, res: {} as never, pathname: "/api/v1/commodore/plugins/effective" })).toBe(false);
    expect(await call("commodore/plugins/global/list", {})).toEqual({
      plugins: ["existing@m", "tool@globalm", "dup@m1", "hook-trusted@m", "remote-only@m", "plain@m"],
      objectiveExcluded: [],
      admiralExcluded: [],
    });
    await call("commodore/plugins/auth/status", { commodoreId: alphaId }, 400);
    await call("commodore/plugins/key", { commodoreId: alphaId, pluginId: "remote-only@m", name: "REMOTE_KEY", value: "x" }, 400);

    // 런타임 로드 계약: 목표 세션(pluginDirs/pluginEnv)은 전역 목록에서 objectiveExcluded만 제외하고,
    // 사령관 세션(supervisor)은 objectiveExcluded와 무관하게 전역 설치 목록 전체를 로드한다.
    expect(feature.pluginDirs(alphaId)).toEqual([existingDir, toolGlobalDir, dupM1Dir, hookTrustedDir, remoteOnlyDir]);
    expect(feature.pluginDirs(betaId)).toEqual(feature.pluginDirs(alphaId));
    expect(feature.pluginEnv(alphaId)).toEqual({ REMOTE_KEY: "secret-val" });

    // 사용자가 지휘관·구성원 토글을 OFF로 저장한다.
    expect(await call("commodore/plugins/global/set", { pluginId: "remote-only@m", installed: true, forObjectives: false })).toEqual({
      plugins: ["existing@m", "tool@globalm", "dup@m1", "hook-trusted@m", "remote-only@m", "plain@m"],
      objectiveExcluded: ["remote-only@m"],
      admiralExcluded: [],
    });
    expect(feature.pluginDirs(alphaId)).toEqual([existingDir, toolGlobalDir, dupM1Dir, hookTrustedDir]);
    expect(feature.pluginDirs(betaId)).toEqual([existingDir, toolGlobalDir, dupM1Dir, hookTrustedDir]);
    expect(feature.pluginEnv(alphaId)).toEqual({});

    // 사령관 세션(supervisor)은 모든 사령관이 objectiveExcluded된 remote-only@m까지 포함한 전역 목록을 로드한다.
    const openedPluginsByCommodore = new Map<string, readonly string[]>();
    const pluginsHost = createCommodorePlugins({ root: pluginsRoot, executable: cliSpy });
    const ownership = createCommodoreOwnership(deps.paths);
    const runtimeStore = createCommodoreStore({
      dirOf: ownership.entities.dirOf,
      commodoreIds: ownership.entities.ids,
      theatersOf: ownership.entities.theatersOf,
      theaterIdsOf: ownership.theaterIds,
      emit: () => {},
    });
    const supervisor = createCommodoreSupervisor({
      store: runtimeStore,
      theaterIds: ownership.theaterIds,
      cwd: ownership.entities.dirOf,
      theater: () => null,
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
      board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (t) => t }), objective: () => null }),
      plugins: () => pluginsHost.resolve(pluginsHost.listGlobal()),
      emit: () => {},
      agent: {
        createSession: async (options) => {
          const id = path.basename(options.cwd);
          openedPluginsByCommodore.set(id, (options.workspace?.plugins ?? []).map((entry) => entry.path));
          return {
            send: async () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); },
            steer: () => false,
            cancel: () => {},
            dispose: async () => {},
          };
        },
      },
    });
    try {
      supervisor.sync("restart");
      runtimeStore.transcriptAppend(alphaId, { kind: "message", text: "hi alpha" });
      runtimeStore.transcriptAppend(betaId, { kind: "message", text: "hi beta" });
      await vi.waitFor(() => {
        expect(openedPluginsByCommodore.get(alphaId)).toEqual([existingDir, toolGlobalDir, dupM1Dir, hookTrustedDir, remoteOnlyDir]);
        expect(openedPluginsByCommodore.get(betaId)).toEqual([existingDir, toolGlobalDir, dupM1Dir, hookTrustedDir, remoteOnlyDir]);
      }, { timeout: 10_000 });
    } finally {
      await supervisor.dispose();
    }

    // 일반 store.commit(별칭 변경) 이후에도 보류된 미신뢰 원본이 state.json에서 지워지지 않는다.
    await call("commodore/alias", { commodoreId: alphaId, alias: "Alpha Renamed" });
    expect(readJson(alphaStateFile)).toMatchObject({
      alias: "Alpha Renamed",
      plugins: ["hook-untrusted@m", "hook-mismatch@m", "stdio-untrusted@m", "helper-untrusted@m", "strictfalse-hook@strictm"],
      objectiveExcluded: ["hook-untrusted@m"],
    });

    // 재기동 멱등성: 보류 항목이 state.json에 남아 있어도 사용자 토글 OFF가 다시 켜지지 않고 global.json을 재기록하지 않는다.
    const globalBeforeReboot = fs.readFileSync(globalFile, "utf8");
    const renameSpy = vi.spyOn(fs, "renameSync");
    await feature.dispose();
    feature = createCommodoreFeature(deps);
    expect(renameSpy.mock.calls.some(([, to]) => String(to) === globalFile)).toBe(false);
    renameSpy.mockRestore();
    expect(fs.readFileSync(globalFile, "utf8")).toBe(globalBeforeReboot);
    expect(await call("commodore/plugins/global/list", {})).toEqual({
      plugins: ["existing@m", "tool@globalm", "dup@m1", "hook-trusted@m", "remote-only@m", "plain@m"],
      objectiveExcluded: ["remote-only@m"],
      admiralExcluded: [],
    });

    // 심볼릭 링크 탈출 fail-closed: global.json 및 global-migration.json 링크가 외부 파일을 건드리지 않고 원본을 보존한다.
    const symlinkData = path.join(temp, "symlink-console");
    const outsideTarget = path.join(temp, "outside-global.json");
    writeJson(outsideTarget, { version: 1, plugins: ["evil@m"] });
    fs.mkdirSync(path.join(symlinkData, "plugins"), { recursive: true });
    fs.symlinkSync(outsideTarget, path.join(symlinkData, "plugins", "global.json"));
    const symlinkStateFile = path.join(symlinkData, "commodore", alphaId, "state.json");
    writeJson(symlinkStateFile, { ...EMPTY_COMMODORE_STATE, theaters: [], plugins: ["safe@m"] });
    const symlinkResult = migrateCommodorePlugins(symlinkData);
    expect(symlinkResult.migratedPlugins).toBe(0);
    expect(symlinkResult.unresolved).toBeGreaterThanOrEqual(1);
    expect(readJson(outsideTarget)).toEqual({ version: 1, plugins: ["evil@m"] });
    expect(readJson(symlinkStateFile)).toMatchObject({ plugins: ["safe@m"] });

    // 구형 workspace-소유 사령관 이주 경로: migrateCommodoreData가 plugins·objectiveExcluded를 지우지 않고 넘겨 migrateCommodorePlugins가 global.json으로 승격한다.
    const legacyWsData = path.join(temp, "legacy-ws-console");
    const legacyWsRoot = path.join(temp, "legacy-ws-project");
    fs.mkdirSync(legacyWsRoot, { recursive: true });
    const legacyWsDir = path.join(legacyWsData, "workspaces", "legacy-plugin-ws");
    writeJson(path.join(legacyWsDir, "cwd.json"), { cwd: legacyWsRoot });
    writeJson(path.join(legacyWsDir, "objectives", "commodore", "state.json"), {
      ...EMPTY_COMMODORE_STATE,
      plugins: ["ws-legacy@m"],
      objectiveExcluded: ["ws-legacy@m"],
    });
    const migratedOwnership = createCommodoreOwnership({ consoleDataDir: legacyWsData, workspaceHash } as unknown as CommodoreFeatureDeps["paths"]);
    const migratedIds = migratedOwnership.entities.ids();
    expect(migratedIds).toHaveLength(1);
    expect(readJson(path.join(legacyWsData, "plugins", "global.json"))).toEqual({
      version: 1,
      plugins: ["ws-legacy@m"],
    });
    expect(readJson(path.join(legacyWsData, "commodore", migratedIds[0]!, "state.json"))).not.toHaveProperty("plugins");
    expect(readJson(path.join(legacyWsData, "commodore", migratedIds[0]!, "state.json"))).not.toHaveProperty("objectiveExcluded");
  } finally {
    await feature?.dispose();
    vi.restoreAllMocks();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

it("caps global plugin migration at MAX_GLOBAL_PLUGINS (64), preserves overflow and blocked same-name entries across store commits, and promotes them without resetting user toggles when slots open", () => {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-plugin-limit-")));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const data = path.join(temp, "console");
    const pluginsRoot = path.join(data, "plugins");
    const globalFile = path.join(pluginsRoot, "global.json");
    const alphaId = "11111111-1111-4111-8111-111111111111";
    const betaId = "22222222-2222-4222-8222-222222222222";
    const alphaStateFile = path.join(data, "commodore", alphaId, "state.json");
    const betaStateFile = path.join(data, "commodore", betaId, "state.json");
    const writeJson = (file: string, value: unknown) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value, null, 2));
    };
    const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;

    const existing63 = Array.from({ length: MAX_GLOBAL_PLUGINS - 1 }, (_, i) => `p${i}@m`);
    writeJson(globalFile, { version: 1, plugins: existing63, objectiveExcluded: ["p0@m"] });
    writeJson(alphaStateFile, {
      ...EMPTY_COMMODORE_STATE,
      theaters: [],
      plugins: ["extra1@m", "extra2@m", "dup@m1"],
      objectiveExcluded: ["extra2@m"],
    });
    writeJson(betaStateFile, {
      ...EMPTY_COMMODORE_STATE,
      theaters: [],
      plugins: ["dup@m2"],
    });

    // 1차 기동: 남은 1슬롯(extra1@m)만 승격해 64개 상한을 지키고, 초과(extra2@m·dup@m1)와 미승격 승자의 동명 후속(dup@m2)은 모두 원본 보존.
    const first = migrateCommodorePlugins(data);
    expect(first).toEqual({ migratedCommodores: 1, migratedPlugins: 1, deferredPlugins: 3, unresolved: 3 });
    expect(readJson(globalFile)).toEqual({ version: 1, plugins: [...existing63, "extra1@m"] });
    expect(readJson(alphaStateFile)).toMatchObject({ plugins: ["extra2@m", "dup@m1"], objectiveExcluded: ["extra2@m"] });
    expect(readJson(betaStateFile)).toMatchObject({ plugins: ["dup@m2"] });

    // preservePendingLegacyPlugins 및 일반 store.commit이 보류 원본을 덮어쓰지 않고 보존한다.
    const stripped = { ...EMPTY_COMMODORE_STATE, alias: "Updated", theaters: [] };
    expect(preservePendingLegacyPlugins(alphaStateFile, stripped)).toEqual({
      ...stripped,
      plugins: ["extra2@m", "dup@m1"],
      objectiveExcluded: ["extra2@m"],
    });
    const store = createCommodoreStore({
      dirOf: (id) => (id === alphaId ? path.dirname(alphaStateFile) : null),
      theatersOf: () => [],
      theaterIdsOf: () => [],
      emit: () => {},
    });
    store.setAlias(alphaId, "Alpha Pending");
    expect(readJson(alphaStateFile)).toMatchObject({
      alias: "Alpha Pending",
      plugins: ["extra2@m", "dup@m1"],
      objectiveExcluded: ["extra2@m"],
    });

    // 사용자가 p0@m 토글을 OFF로 바꾸고 2슬롯(p61@m·p62@m)을 비운 뒤 재기동한다.
    const trimmed = [...existing63.slice(0, MAX_GLOBAL_PLUGINS - 3), "extra1@m"];
    writeJson(globalFile, { version: 1, plugins: trimmed, objectiveExcluded: ["p0@m"], admiralExcluded: ["p1@m"] });

    // 2차 기동: 마커가 이미 있으므로 p0@m OFF 토글은 보존되고, extra2@m·dup@m1은 기본 ON으로 승격되며 dup@m2는 동명 무시 정리된다.
    const second = migrateCommodorePlugins(data);
    expect(second).toEqual({ migratedCommodores: 2, migratedPlugins: 2, deferredPlugins: 0, unresolved: 0 });
    expect(readJson(globalFile)).toEqual({
      version: 1,
      plugins: [...trimmed, "extra2@m", "dup@m1"],
      objectiveExcluded: ["p0@m"],
      admiralExcluded: ["p1@m"],
    });
    expect(readJson(alphaStateFile)).not.toHaveProperty("plugins");
    expect(readJson(alphaStateFile)).not.toHaveProperty("objectiveExcluded");
    expect(readJson(betaStateFile)).not.toHaveProperty("plugins");
    expect(preservePendingLegacyPlugins(alphaStateFile, stripped)).toEqual(stripped);
  } finally {
    warn.mockRestore();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
