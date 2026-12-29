import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { normalizeModelPoolSettings, parseModelPoolUpdate, resolveModelPoolSelection } from "../../src/settings/index.js";
import { buildModelCandidates, buildModelLoadout } from "../../src/fleet/model-loadout.js";
import { decideModelRoutingBatch, type ModelRoutingBatchOptions } from "../../src/fleet/routing-batch.js";
import { decideModelRoutingAssignment } from "../../src/fleet/routing-decision.js";
import { parseCodexUsage } from "../../src/quota/codex.js";
import { createModelSettingsStore } from "../../src/settings/store.js";
import { applyClaudeNativeModels, catalogModelIntelligence, findCatalogModel } from "../../src/models.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  applyClaudeNativeModels([]);
  while (temporaryDirectories.length > 0) {
    rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
  }
});

/** 격리된 Fleet 데이터 루트. 실 사용자 홈(`~/.fleet`)을 절대 건드리지 않게 항상 주입한다. */
function createDataDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fleet-models-"));
  temporaryDirectories.push(dir);
  return dir;
}

describe("models settings store", () => {
  it("persists as a single file in the Fleet data root", () => {
    const dataDir = createDataDir();
    const store = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });

    expect(store.path).toBe(path.join(dataDir, "settings.json"));
    expect(store.read()).toEqual({ version: 1 });
    // 읽기만으로는 파일이 생기지 않는다 — 미구성과 "빈 설정을 저장함"은 다른 상태다.
    expect(existsSync(store.path)).toBe(false);

    store.write({ models: [{ id: "codex--gpt-6.2-sol" }] });
    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({
      version: 1,
      effortSelectionVersion: 1,
      models: [{ id: "codex--gpt-6.2-sol" }],
    });
  });

  it("persists and explicitly clears providerPriority", () => {
    const store = createModelSettingsStore({ filePath: path.join(createDataDir(), "settings.json") });

    store.write({ providerPriority: ["codex"] });
    expect(store.read()).toEqual({ version: 1, effortSelectionVersion: 1, models: [], providerPriority: ["codex"] });

    store.write({ models: [{ id: "codex--gpt-6-luna" }] });
    expect(store.read()).toEqual({
      version: 1,
      effortSelectionVersion: 1,
      models: [{ id: "codex--gpt-6-luna" }],
      providerPriority: ["codex"],
    });

    store.write({ providerPriority: [] });
    expect(store.read()).toEqual({ version: 1, effortSelectionVersion: 1, models: [] });
  });

  it("ignores a stored compact-timing choice and drops it on the next save without touching the models", () => {
    const store = createModelSettingsStore({ filePath: path.join(createDataDir(), "settings.json") });
    const models = [{ id: "codex--gpt-6-luna", efforts: ["low", "medium"] }];
    writeFileSync(store.path, JSON.stringify({
      version: 1, rosterSeedVersion: 5, effortSelectionVersion: 1, models, providerPriority: ["codex"], compactCeiling: "early",
    }), "utf-8");
    const kept = { version: 1, rosterSeedVersion: 5, effortSelectionVersion: 1, models, providerPriority: ["codex"] };
    expect(store.read()).toEqual(kept);
    store.write({ models });
    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual(kept);
  });

  it("carries a retired model's stored choice forward to the model that replaced it", () => {
    // 카탈로그에서 뺀 모델을 켜 둔 풀이 업데이트 뒤 조용히 비지 않는다. 강도·속도 선택은 그대로 이어지고,
    // 다음 저장은 후속 id로 쓴다. 실행 경로의 Claude 표기도 같은 후속 모델로 풀린다.
    const dataDir = createDataDir();
    writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({
      version: 1,
      rosterSeedVersion: 5,
      effortSelectionVersion: 1,
      models: [{ id: "codex--gpt-6.1-sol", efforts: ["low", "medium", "high"] }, { id: "gpt-6.2-astra", fast: true }],
    }), "utf-8");

    const store = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    const carried = [{ id: "codex--gpt-6.2-sol", efforts: ["low", "medium", "high"] }, { id: "codex--gpt-6.3-astra", speed: "fast" }];
    expect(store.read().models).toEqual(carried);
    store.write({ models: store.read().models });
    expect(JSON.parse(readFileSync(store.path, "utf-8")).models).toEqual(carried);

    expect(findCatalogModel("claude-gateway--codex--gpt-6.1-sol[1m]")?.id).toBe("codex--gpt-6.2-sol");
    expect(findCatalogModel("gpt-6-astra")?.id).toBe("codex--gpt-6.3-astra");
  });

  it("migrates the roster once: seeds an unchosen roster, adds Claude to a Claude-less list, and never re-adds what the user turned off", () => {
    const seed = ["claude--fable-1m", "claude--opus-1m", "claude--sonnet-1m"];
    const claude = seed.map((id) => ({ id, efforts: ["low", "medium", "high"] }));

    // 한 번도 고르지 않은 설치(키 부재) — 기본 로스터를 써 넣고 표식을 남긴다.
    const fresh = createModelSettingsStore({ filePath: path.join(createDataDir(), "settings.json") });
    expect(fresh.seedModels(seed)).toBe(true);
    const seeded = { version: 1, models: claude, rosterSeedVersion: 5, effortSelectionVersion: 1 };
    expect(fresh.read()).toEqual(seeded);
    // 멱등 — 두 번째 기동은 아무것도 바꾸지 않고, 사용자가 그 뒤 고친 로스터(Claude를 끈 것 포함)도 되살리지 않는다.
    expect(fresh.seedModels(seed)).toBe(false);
    expect(fresh.read()).toEqual(seeded);
    fresh.write({ models: [{ id: "codex--gpt-6.2-sol" }] });
    expect(fresh.seedModels(seed)).toBe(false);
    expect(fresh.read()).toEqual({ version: 1, models: [{ id: "codex--gpt-6.2-sol" }], rosterSeedVersion: 5, effortSelectionVersion: 1 });

    // 업그레이드 — Claude 없이 비어 있지 않은 목록에는 Claude를 뒤에 더한다(예전에는 Claude가 늘 깔려 있었다).
    const upgraded = createModelSettingsStore({ filePath: path.join(createDataDir(), "settings.json") });
    writeFileSync(upgraded.path, JSON.stringify({ version: 1, models: [{ id: "codex--gpt-6.2-sol", efforts: ["high"] }] }));
    expect(upgraded.seedModels(seed)).toBe(true);
    expect(upgraded.read()?.models).toEqual([{ id: "codex--gpt-6.2-sol", efforts: ["low", "medium", "high"] }, ...claude]);
    // 이행 뒤 사용자가 Claude를 끄면 다음 기동이 다시 넣지 않는다.
    upgraded.write({ models: [{ id: "codex--gpt-6.2-sol", efforts: ["high"] }] });
    expect(upgraded.seedModels(seed)).toBe(false);
    expect(upgraded.read()?.models).toEqual([{ id: "codex--gpt-6.2-sol", efforts: ["low", "medium", "high"] }]);

    // Claude 항목이 이미 있는 목록은 사용자가 Claude를 고른 것이다 — 목록은 그대로, 표식만 남긴다.
    const chosen = createModelSettingsStore({ filePath: path.join(createDataDir(), "settings.json") });
    writeFileSync(chosen.path, JSON.stringify({ version: 1, models: [{ id: "claude--opus-1m" }, { id: "codex--gpt-6.2-sol" }] }));
    expect(chosen.seedModels(seed)).toBe(false);
    expect(chosen.read()).toEqual({ version: 1, models: [{ id: "claude--opus-1m" }, { id: "codex--gpt-6.2-sol" }], rosterSeedVersion: 5, effortSelectionVersion: 1 });

    // 승계가 먼저다 — 옛 자리의 선별을 받은 뒤 같은 규칙으로 이행한다.
    const dataDir = createDataDir();
  });

  it("releases a Claude host-only flag left from the ignored era once, then honours one the user sets again", () => {
    const seed = ["claude--fable-1m", "claude--opus-1m", "claude--sonnet-1m"];
    const delegable = (store: ReturnType<typeof createModelSettingsStore>) => resolveModelPoolSelection(store.read()).delegationModels.map((model) => model.id);
    const onDisk = (value: unknown) => {
      const dataDir = createDataDir();
      writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify(value), "utf-8");
      const store = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
      // CLI처럼 호스트 시드 없이 저장해도 아직 수행하지 않은 이행 표식은 건너뛰지 않는다.
      const before = store.read();
      store.write({ models: before.models });
      expect(store.read().rosterSeedVersion).toBe(before.rosterSeedVersion);
      return store;
    };

    // 1판까지 끝난 설치 — Claude hostOnly는 그 시기 화면에서 꺼진 것으로 보였다. 한 번 지우고, 다른 공급자 표식·강도는 둔다.
    const seeded = onDisk({ version: 1, models: [{ id: "claude--opus-1m", efforts: ["high"], hostOnly: true }, { id: "codex--gpt-6.2-sol", hostOnly: true }], rosterSeedVersion: 1 });
    expect(seeded.seedModels(seed)).toBe(true);
    expect(seeded.read()).toEqual({ version: 1, models: [{ id: "claude--opus-1m", efforts: ["low", "medium", "high"] }], rosterSeedVersion: 5, effortSelectionVersion: 1 });
    expect(delegable(seeded)).toEqual(["claude--opus-1m"]);
    // 4판 이후의 hostOnly 키는 버린다. 항목은 켠 채로 남고, 빠진 low는 다시 합쳐진다.
    seeded.write({ models: [{ id: "claude--opus-1m", efforts: ["high"], hostOnly: true }, { id: "codex--gpt-6.2-sol", hostOnly: true }] } as never);
    expect(seeded.seedModels(seed)).toBe(false);
    expect(seeded.read()?.models).toEqual([
      { id: "claude--opus-1m", efforts: ["low", "medium", "high"] },
      { id: "codex--gpt-6.2-sol" },
    ]);
    expect(delegable(seeded)).toEqual(["codex--gpt-6.2-sol", "claude--opus-1m"]);

    // 표식 없는 옛 설치 — 1판(Claude가 이미 있으니 목록은 그대로)과 2판(해제)이 한 번에 돈다. 구 200k 좌표는 1M id로 접힌다.
    const legacy = onDisk({ version: 1, models: [{ id: "claude--sonnet", hostOnly: true }] });
    expect(legacy.seedModels(seed)).toBe(true);
    expect(legacy.read()).toEqual({ version: 1, models: [{ id: "claude--sonnet-1m" }], rosterSeedVersion: 5, effortSelectionVersion: 1 });
    // Claude 없는 목록 — 1판이 Claude를 더하고, 다른 공급자의 호스트 전용은 그대로다.
    const claudeless = onDisk({ version: 1, models: [{ id: "codex--gpt-6.2-sol", hostOnly: true }] });
    expect(claudeless.seedModels(seed)).toBe(true);
    expect(claudeless.read()?.models).toEqual(seed.map((id) => ({ id, efforts: ["low", "medium", "high"] })));
    // 해제할 것이 없는 1판 설치는 표식만 올린다.
    const clean = onDisk({ version: 1, models: [{ id: "claude--sonnet" }], rosterSeedVersion: 1 });
    expect(clean.seedModels(seed)).toBe(false);
    expect(clean.read()).toEqual({ version: 1, models: [{ id: "claude--sonnet-1m" }], rosterSeedVersion: 5, effortSelectionVersion: 1 });

    // 2판 설치의 3판(1M 단일화) — 같은 가족의 200k·1M 두 좌표는 먼저 나온 자리 한 행으로 합친다. 노출 강도는 합집합,
    // 사용자가 다시 둔 호스트 전용은 어느 한쪽만 켰어도 남는다. 2판의 해제는 다시 돌지 않는다.
    const doubled = onDisk({ version: 1, models: [
      { id: "claude--sonnet", efforts: ["high"], hostOnly: true },
      { id: "codex--gpt-6.2-sol" },
      { id: "claude--sonnet-1m", efforts: ["low"] },
      { id: "claude--opus" },
      { id: "claude--opus-1m", efforts: ["max"] },
    ], rosterSeedVersion: 2 });
    expect(doubled.seedModels(seed)).toBe(true);
    const merged = [
      { id: "codex--gpt-6.2-sol" },
      // 한쪽이 사다리 전체였으면 전체다. hostOnly로 합쳐진 Sonnet은 켠 목록에서 빠진다.
      { id: "claude--opus-1m" },
    ];
    expect(doubled.read()).toEqual({ version: 1, models: merged, rosterSeedVersion: 5, effortSelectionVersion: 1 });
    expect(JSON.parse(readFileSync(doubled.path, "utf-8")).models).toEqual(merged);
    expect(delegable(doubled)).toEqual(["codex--gpt-6.2-sol", "claude--opus-1m"]);
    // 2판에서 Claude를 끈 목록은 3판이 되살리지 않는다.
    const claudeOff = onDisk({ version: 1, models: [{ id: "codex--gpt-6.2-sol" }], rosterSeedVersion: 2 });
    expect(claudeOff.seedModels(seed)).toBe(false);
    expect(claudeOff.read()).toEqual({ version: 1, models: [{ id: "codex--gpt-6.2-sol" }], rosterSeedVersion: 5, effortSelectionVersion: 1 });

    // 4판: hostOnly는 켜 둔 변형을 남긴 채 빠지고, 남은 계열은 가장 큰 창 하나, 강도는 low–high에 켠 xhigh·max만 더한다.
    const migrated = onDisk({
      version: 1,
      rosterSeedVersion: 3,
      models: [
        { id: "codex--gpt-6.2-sol", efforts: ["medium"] },
        { id: "codex--gpt-6.2-sol-1m-fast", hostOnly: true, efforts: ["max"] },
        { id: "claude--opus-1m", efforts: ["xhigh", "max"] },
        { id: "gemini--gemini-4-hydrogen", efforts: ["high"] },
      ],
    });
    expect(migrated.seedModels(seed)).toBe(true);
    expect(migrated.read()?.models).toEqual([
      { id: "codex--gpt-6.2-sol", efforts: ["low", "medium", "high"] },
      { id: "claude--opus-1m" },
    ]);
    expect(migrated.seedModels(seed)).toBe(false);
  });

  it("limits only automatic commanders to enabled recommended efforts and falls back when none qualify", async () => {
    const astra = "codex--gpt-6.3-astra";
    const luna = "codex--gpt-6-luna";
    const items = [{ key: "task", prompt: "A small edit" }];
    const exposure = resolveModelPoolSelection({ version: 1, models: [{ id: luna }, { id: astra }] });
    const requests: Parameters<ModelRoutingBatchOptions["choose"]>[0][] = [];
    const choose: ModelRoutingBatchOptions["choose"] = async (input) => {
      requests.push(input);
      return { t0: { seat: "c0", difficulty: "low" } };
    };
    const commander = { model: astra, effort: "medium" };
    const [lead] = await decideModelRoutingBatch(items, exposure, { target: "commander", choose });
    expect(lead).toMatchObject({ ...commander, via: "route" });
    expect(requests[0]?.criteria).toEqual({ c0: astra });
    expect(requests[0]?.state.model_pool).toMatchObject({
      models: [{ modelId: astra, efforts: ["medium", "high", "xhigh"], scores: [54, 58, 59] }],
    });

    await decideModelRoutingBatch(items, exposure, { target: "member", commanderAssignment: commander, choose });
    expect(requests[1]?.state).toMatchObject({ commanderAssignment: commander, model_pool: buildModelLoadout(exposure) });

    // MAX만 추천 점수에 도달하는 설정에서는 일반 후보를 그대로 보낸다.
    const limited = { ...exposure, effortExposure: { [astra]: ["low", "max"] as const } };
    await decideModelRoutingBatch(items, limited, { target: "commander", choose });
    expect(requests[2]?.state.model_pool).toEqual(buildModelLoadout(limited));
  });

  it("keeps automatic assignments on the first usable subscription through judgment and fallback", async () => {
    const first = "codex--gpt-6-luna";
    const second = "antigravity--gemini-4-neon";
    const pool = resolveModelPoolSelection({
      version: 1, models: [{ id: second }, { id: first }], providerPriority: ["codex", "antigravity"],
    });
    const fetchedAt = Date.now();
    const exposure = (usedPercent: number) => ({
      ...pool,
      quota: { codex: { status: "ok", fetchedAt, ...parseCodexUsage({
        rateLimits: { primary: { usedPercent, resetsAt: fetchedAt + 3 * 3_600_000, windowDurationMins: 300 } },
      }) } },
    });
    const items = [{ key: "a", prompt: "Investigate a race" }, { key: "b", prompt: "Fix a typo" }];
    let offered: Readonly<Record<string, string>> | undefined;
    const decisions = await decideModelRoutingBatch(items, exposure(70), {
      target: "commander",
      choose: async input => {
        offered = input.criteria;
        return { t0: { seat: "c0" }, t1: { seat: "c99" } };
      },
    });
    expect(offered).toEqual({ c0: first });
    expect(decisions).toMatchObject([{ model: first, via: "route" }, { model: first, via: "rule" }]);
    expect(decideModelRoutingAssignment({ surface: "agent" }, exposure(99.9)).model).toBe(first);
    expect(decideModelRoutingAssignment({ surface: "stage" }, exposure(100)).model).toBe(second);

    // 배정 확정 전에 1순위가 리셋되면 직전 판단에서 고른 2순위를 쓰지 않는다.
    let latest = exposure(100);
    const refreshed = await decideModelRoutingBatch(items, latest, {
      target: "member", refreshExposure: () => latest,
      choose: async () => {
        latest = exposure(0);
        return { t0: { seat: "c0" } };
      },
    });
    expect(refreshed).toMatchObject([{ model: first, via: "rule" }, { model: first, via: "rule" }]);
  });

  it("migrates high once and keeps a later opt-out through writes, restart, and delegation", () => {
    const dataDir = createDataDir();
    const store = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    const id = "codex--gpt-6.2-sol";
    writeFileSync(store.path, JSON.stringify({ version: 1, rosterSeedVersion: 4, models: [
      { id, fast: true, efforts: ["low", "medium", "xhigh"] },
    ] }));
    // 표식을 쓰기 전 읽기에서도 high를 잃지 않고, 나머지 선택은 그대로 남는다.
    const migrated = [{ id, speed: "fast", efforts: ["low", "medium", "high", "xhigh"] }];
    expect(store.read().models).toEqual(migrated);
    store.seedModels([]);
    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ version: 1, rosterSeedVersion: 5, effortSelectionVersion: 1, models: migrated });

    const off = parseModelPoolUpdate({ models: [{ id, fast: true, efforts: ["low", "medium"] }] });
    if (!off.ok) throw new Error("valid effort choice rejected");
    // 4판에서 시드보다 먼저 저장해도 로스터 표식은 그대로 두고, 독립 표식으로 high 끔을 보존한다.
    writeFileSync(store.path, JSON.stringify({ version: 1, rosterSeedVersion: 4, models: migrated }));
    store.write(off.value);
    expect(store.read().rosterSeedVersion).toBe(4);
    expect(store.read().effortSelectionVersion).toBe(1);
    const restarted = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    expect(restarted.seedModels([])).toBe(false);
    const settings = restarted.read();
    expect(normalizeModelPoolSettings(settings)).toEqual(settings);
    expect(settings.models).toEqual([{ id, speed: "fast", efforts: ["low", "medium"] }]);
    const exposure = resolveModelPoolSelection(settings);
    expect(buildModelCandidates(exposure).candidates[0]?.efforts).toEqual(["low", "medium"]);
    const { scores, costPerTaskUsd, timePerTaskMinutes } = catalogModelIntelligence(id)!;
    expect(buildModelLoadout(exposure).models[0]).toMatchObject({
      efforts: ["low", "medium"],
      scores: [scores.low, scores.medium],
      cost: [costPerTaskUsd?.low, costPerTaskUsd?.medium],
      time: [timePerTaskMinutes?.low, timePerTaskMinutes?.medium],
    });
    // deep의 목표 high도 노출 사다리 안의 medium으로 내려간다. 명시 stage 요청도 같은 규칙이다.
    expect(decideModelRoutingAssignment({ surface: "agent", requestedModel: "opus" }, exposure).effort).toBe("medium");
    expect(decideModelRoutingAssignment({ surface: "stage", requestedEffort: "high" }, exposure).effort).toBe("medium");

    restarted.write({ models: [{ id, fast: true, efforts: ["low", "medium", "high"] }] });
    expect(buildModelCandidates(resolveModelPoolSelection(restarted.read())).candidates[0]?.efforts).toEqual(["low", "medium", "high"]);

    // Console보다 CLI를 먼저 쓴 설치에서도 새 선택은 구판 이행과 독립적으로 유지된다.
    const freshDir = createDataDir();
    const cli = createModelSettingsStore({ filePath: path.join(freshDir, "settings.json") });
    cli.write(off.value);
    expect(cli.read().rosterSeedVersion).toBeUndefined();
    expect(cli.read().models).toEqual([{ id, speed: "fast", efforts: ["low", "medium"] }]);
    expect(cli.seedModels(["claude--opus-1m"])).toBe(true);
    const afterConsoleStart = createModelSettingsStore({ filePath: path.join(freshDir, "settings.json") }).read();
    expect(afterConsoleStart.rosterSeedVersion).toBe(5);
    expect(afterConsoleStart.effortSelectionVersion).toBe(1);
    expect(afterConsoleStart.models).toEqual([
      { id, speed: "fast", efforts: ["low", "medium"] },
      { id: "claude--opus-1m", efforts: ["low", "medium", "high"] },
    ]);

    // Ultrafast도 같은 저장 경로를 왕복한다 — 새 스토어가 그 등급을 그대로 읽고 Codex 요청 등급으로 해석한다.
    restarted.write({ models: [{ id, speed: "ultrafast", efforts: ["low", "medium"] }] });
    const ultrafastStore = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    expect(ultrafastStore.read().models).toEqual([{ id, speed: "ultrafast", efforts: ["low", "medium"] }]);
    expect(resolveModelPoolSelection(ultrafastStore.read()).models[0]?.serviceTier).toBe("ultrafast");
  });

  it("preserves explicit effort choices while the native ladder is unresolved across restarts", () => {
    const dataDir = createDataDir();
    const id = "claude--haiku-1m";
    const ladder = ["low", "medium", "high", "xhigh", "max"];
    const resolve = () => applyClaudeNativeModels([
      { value: "haiku[1m]", resolvedModel: "claude-haiku-5-5[1m]", displayName: "Haiku 5.5", effortLevels: ladder },
    ]);
    const store = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    store.seedModels([]);
    resolve();
    store.write({ models: [{ id, efforts: ["low", "medium"] }] });
    const chosen = [{ id, efforts: ["low", "medium"] }];

    // 재기동 직후에는 CLI 표가 없다. 현행판 시드도 저장을 거치므로 이때 선택을 지우면 안 된다.
    applyClaudeNativeModels([]);
    const restarted = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    expect(restarted.read().models).toEqual(chosen);
    expect(restarted.seedModels([])).toBe(false);
    restarted.write({ models: restarted.read().models });
    expect(JSON.parse(readFileSync(restarted.path, "utf-8")).models).toEqual(chosen);
    expect(normalizeModelPoolSettings(restarted.read()).models).toEqual(chosen);

    const unresolved = buildModelLoadout({
      delegationModels: [findCatalogModel(id)!, findCatalogModel("antigravity--gemini-pro-orchestrator")!],
    }).models;
    expect(unresolved).toHaveLength(2);
    for (const model of unresolved) {
      expect(model.efforts).toEqual([]);
      for (const key of ["scores", "cost", "time"]) expect(model).not.toHaveProperty(key);
    }

    resolve();
    const exposure = resolveModelPoolSelection(restarted.read());
    expect(buildModelCandidates(exposure).candidates[0]?.efforts).toEqual(["low", "medium"]);
    // 사다리가 알려지면 없는 단계 제거와 전체 사다리의 키 생략은 종전처럼 적용한다.
    restarted.write({ models: [{ id, efforts: ["low", "medium", "retired"] }] });
    expect(restarted.read().models).toEqual(chosen);
    restarted.write({ models: [{ id, efforts: ladder }] });
    expect(restarted.read().models).toEqual([{ id }]);
  });

  it("cleans up its own orphaned temp files", () => {
    const dataDir = createDataDir();
    const store = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    store.write({ models: [{ id: "codex--gpt-6.2-sol" }] });
    // writeAtomicSync이 실제로 만드는 이름은 `<파일명>.<pid>.<ts>.<rand>.<host>.tmp`다.
    // 정리 접두가 그 규약과 어긋나면 고아 temp가 영원히 쌓인다.
    const orphan = `${store.path}.999.1.abc.host.tmp`;
    writeFileSync(orphan, "{}", "utf-8");
    utimesSync(orphan, new Date(0), new Date(0));

    store.write({ models: [{ id: "codex--gpt-6-luna" }] });

    expect(existsSync(orphan)).toBe(false);
    // 같은 접두를 가진 락 디렉터리는 파일이 아니므로 정리 대상이 아니다.
    expect(store.read().models).toEqual([{ id: "codex--gpt-6-luna" }]);
  });

  it("skips boot rewrites when roster and effort markers are already current", () => {
    const dataDir = createDataDir();
    const rawOnDisk = JSON.stringify({
      version: 1,
      rosterSeedVersion: 5,
      effortSelectionVersion: 1,
      models: [{ id: "removed-provider--old-model" }, { id: "claude--sonnet-1m" }],
      providerPriority: ["removed-provider", "codex"],
    });
    const settingsPath = path.join(dataDir, "settings.json");
    writeFileSync(settingsPath, rawOnDisk, "utf-8");

    const store = createModelSettingsStore({ filePath: path.join(dataDir, "settings.json") });
    expect(store.seedModels(["claude--fable-1m", "claude--opus-1m", "claude--sonnet-1m"])).toBe(false);
    expect(readFileSync(settingsPath, "utf-8")).toBe(rawOnDisk);
    expect(store.read()).toEqual({
      version: 1,
      rosterSeedVersion: 5,
      effortSelectionVersion: 1,
      models: [{ id: "claude--sonnet-1m" }],
      providerPriority: ["codex"],
    });
    expect(parseModelPoolUpdate({ models: [{ id: "removed-provider--old-model" }] })).toEqual({ ok: false });
    expect(parseModelPoolUpdate({ providerPriority: ["removed-provider"] })).toEqual({ ok: false });
  });
});
