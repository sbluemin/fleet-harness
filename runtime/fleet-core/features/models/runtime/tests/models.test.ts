import { lowestQualifyingEffort } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import { describe, expect, it } from "vitest";
import modelsData from "../models.json" with { type: "json" };
import { claudeAutoCompactTarget, claudeModelAutoCompactWindows, compactThresholdTokens } from "../src/context.js";
import { loadoutMetrics } from "../src/fleet/model-loadout.js";
import {
  applyClaudeNativeModels, catalogModelRuntime, catalogProviderDefault, findCatalogModel, catalogModelIntelligence, CATALOG_MODELS, CATALOG_ROLE_THRESHOLDS,
  catalogModelQualifiesForRole, parseCatalogModelsRegistry, recommendedCatalogModelRole, recommendedModelRole, runtimeNativeModel,
} from "../src/models.js";

describe("model catalog", () => {
  it("rejects malformed registry data at module boundaries", () => {
    const extraField = minimalRegistry() as Record<string, unknown>;
    extraField.unexpected = true;
    expect(() => parseCatalogModelsRegistry(extraField)).toThrow();

    const duplicate = minimalRegistry();
    duplicate.providers.codex.models.push({ modelId: "codex-model", name: "Again" });
    expect(() => parseCatalogModelsRegistry(duplicate)).toThrow(/Duplicate model id/);

    const invalidTier = minimalRegistry();
    invalidTier.providers.antigravity.models[0] = {
      modelId: "gemini-4-neon",
      name: "Neon",
      fastSupported: true,
    };
    expect(() => parseCatalogModelsRegistry(invalidTier)).toThrow(/only supported by Codex/);

    const legacyAutoCompactThreshold = minimalRegistry();
    legacyAutoCompactThreshold.providers.codex.models[0] = {
      modelId: "codex-model",
      name: "Model",
      contextWindow: 272_000,
      // 컴팩션 예산 분모는 폐기된 개념이다. 실제 창보다 작은 분모는 남은 용량을
      // 1M 좌표의 100% 위로 밀어내 Claude Code가 컴팩트할 수 없는 상태를 만든다.
      autoCompactThreshold: 258_400,
    };
    expect(() => parseCatalogModelsRegistry(legacyAutoCompactThreshold)).toThrow();

    const duplicateEffort = minimalRegistry();
    duplicateEffort.providers.codex.models[0] = {
      modelId: "codex-model",
      name: "Model",
      effort: { supported: true, levels: ["low", "low"] },
    };
    expect(() => parseCatalogModelsRegistry(duplicateEffort)).toThrow(/levels contain duplicates/);

    // 판단 지표는 모델이 실제로 내놓는 강도에만 붙는다.
    for (const metric of ["scores", "costPerTaskUsd"]) {
      const unadvertised = minimalRegistry();
      unadvertised.providers.codex.models[0] = {
        modelId: "codex-model",
        name: "Model",
        effort: { supported: true, levels: ["low", "high"], default: "low" },
        intelligence: { source: "https://example.com/model", metricsObservedAt: "2026-08-01", scores: {}, [metric]: { max: 60 } },
      };
      expect(() => parseCatalogModelsRegistry(unadvertised)).toThrow(/not an advertised level/);
    }

    const undated = minimalRegistry();
    undated.providers.claude.models[0]!.intelligence = {
      source: "https://example.com/model", scores: {}, timePerTaskMinutes: { low: 1 },
    };
    expect(() => parseCatalogModelsRegistry(undated)).toThrow(/metricsObservedAt/);

    // 파생 공급자는 자기 모델을 선언하지 않는다 — 네이티브가 아닌 가족을 가리키면 그 항목이 어디서도 만들어지지 않는다.
    const foreignFamily = minimalRegistry();
    foreignFamily.providers.anthropic.families = ["ember"];
    expect(() => parseCatalogModelsRegistry(foreignFamily)).toThrow(/not native/);

    // Claude의 가족 별칭 규칙이 다른 런타임으로 번지지 않는다.
    const foreignNative = minimalRegistry();
    Object.assign(foreignNative.providers.codex, { native: true });
    expect(() => parseCatalogModelsRegistry(foreignNative)).toThrow(/Only claude can be a native/);
  });

  it("preserves zero and gaps in routing metrics and omits metrics with no exposed values", () => {
    expect(loadoutMetrics(["low", "high"], {
      source: "https://example.com/model", scores: { high: 25 }, costPerTaskUsd: { low: 0 }, timePerTaskMinutes: { medium: 6 },
    })).toStrictEqual({ scores: [null, 25], cost: [0, null] });
  });

  it("keeps stored Codex choices on their CLI model and actual 500k window", () => {
    const models = CATALOG_MODELS.filter((model) => model.provider === "codex");
    expect(catalogProviderDefault("codex").id).toBe("codex--gpt-6.3-astra");
    expect(models.map((model) => model.id)).not.toContain("codex--gpt-6.2-astra");
    expect(runtimeNativeModel("codex--gpt-6.2-astra", "high")).toEqual({ runtime: "codex", model: "gpt-6.3-astra", effort: "high" });
    for (const model of models) {
      const legacy = `claude-gateway--${model.id}[1m]`;
      expect(catalogModelRuntime(legacy)).toBe("codex");
      expect(runtimeNativeModel(model.id, "max")).toEqual({ runtime: "codex", model: model.id.slice("codex--".length), effort: "max" });
      expect(model.contextWindow).toBe(500_000);
      expect(compactThresholdTokens(model.contextWindow!)).toBe(484_000);
      const levels = ["low", "medium", "high", "xhigh", "max"];
      if (model.id === "codex--gpt-6.3-astra") levels.push("persistent");
      expect(model.effort).toMatchObject({ levels });
    }
  });

  it("passes Persistent only to Astra 6.3 and keeps Helium effort separate from its ACP id", () => {
    const astra = "codex--gpt-6.3-astra";
    expect(CATALOG_MODELS.filter((m) => m.effort.supported && m.effort.levels.includes("persistent")).map((m) => m.id)).toEqual([astra]);
    expect(runtimeNativeModel(astra, "persistent")).toEqual({ runtime: "codex", model: "gpt-6.3-astra", effort: "persistent" });
    expect(catalogModelIntelligence(astra)?.scores.persistent).toBeUndefined();
    for (const effort of ["low", "medium", "high", "xhigh"]) {
      expect(runtimeNativeModel("antigravity--gemini-helium", effort)).toEqual({ runtime: "antigravity", model: "gemini-helium", effort });
    }
  });

  it("derives the Anthropic API-key entries from the Claude families so name, description, ladder and metrics never diverge", () => {
    const ladder = ["low", "medium", "high", "xhigh", "max"];
    const row = (value: string, resolvedModel: string) => ({ value, resolvedModel, displayName: value, effortLevels: ladder });
    applyClaudeNativeModels([row("opus[1m]", "claude-opus-5-5[1m]"), row("sonnet", "claude-sonnet-5-5"), row("haiku", "claude-haiku-5-5")]);
    const pair = (family: string) => ({
      claude: CATALOG_MODELS.find((model) => model.id === `claude--${family}-1m`)!,
      anthropic: CATALOG_MODELS.find((model) => model.id === `anthropic--${family}-1m`)!,
    });
    const families = parseCatalogModelsRegistry(modelsData).providers.claude.models;
    for (const family of ["opus", "sonnet", "haiku"]) {
      const { claude, anthropic } = pair(family);
      expect(anthropic.displayName).toBe(claude.displayName.replace("Claude-", "Anthropic-"));
      expect(anthropic.description).toBe(claude.description);
      expect(anthropic.effort).toEqual(claude.effort);
      expect(anthropic.contextWindow).toBe(claude.contextWindow);
      expect(anthropic.upstreamId).toBe(claude.upstreamId);
      const intelligence = catalogModelIntelligence(claude.id);
      expect(catalogModelIntelligence(anthropic.id)).toBe(intelligence);
      const declared = families.find((entry) => entry.modelId === family)!.intelligence!;
      for (const key of ["scores", "costPerTaskUsd", "timePerTaskMinutes"] as const) {
        const metric = intelligence![key];
        expect(metric).toEqual(declared[key]);
        if (metric !== undefined) expect(Object.isFrozen(metric)).toBe(true);
      }
    }
    expect(pair("opus").anthropic).toMatchObject({ displayName: "Anthropic-Opus 5.5", upstreamId: "claude-opus-5-5" });
    // Fable은 범위 밖이고, 구독 항목의 별칭(`opus`)은 구독 항목이 계속 갖는다.
    expect(CATALOG_MODELS.some((model) => model.id === "anthropic--fable-1m")).toBe(false);
    expect(findCatalogModel("opus")?.provider).toBe("claude");

    // 버전이 오르면 라벨과 상류 id만 바뀌고 카탈로그 id는 그대로다.
    applyClaudeNativeModels([row("opus[1m]", "claude-opus-5-6[1m]")]);
    expect(pair("opus").anthropic).toMatchObject({ id: "anthropic--opus-1m", displayName: "Anthropic-Opus 5.6", upstreamId: "claude-opus-5-6" });
    applyClaudeNativeModels([]);
  });

  it("checks each role independently at the score of the selected effort", () => {
    const { lead, overseer } = CATALOG_ROLE_THRESHOLDS;
    const scores = { low: 52, medium: 53, high: 56, xhigh: 57 };
    const efforts = Object.keys(scores);
    expect(lowestQualifyingEffort(scores, efforts, overseer)).toBe("medium");
    expect(lowestQualifyingEffort(scores, efforts, lead)).toBe("xhigh");
    expect(Object.values(scores).map(recommendedModelRole)).toEqual([undefined, "overseer", "overseer", "lead"]);
    // 제독 기준은 선택기 안내 전용이라 라우팅 풀 추천 역할로 나오지 않는다.
    expect(CATALOG_ROLE_THRESHOLDS.admiral).toBe(48);
    expect(lowestQualifyingEffort({ low: 47, medium: 48 }, ["low", "medium"], CATALOG_ROLE_THRESHOLDS.admiral)).toBe("medium");
    expect(recommendedModelRole(50)).toBeUndefined();
    expect(catalogModelQualifiesForRole("codex--gpt-6.3-astra", "medium", "admiral")).toBe(true);

    const model = "codex--gpt-6.3-astra";
    expect(catalogModelQualifiesForRole(model, "medium", "lead")).toBe(false);
    expect(catalogModelQualifiesForRole(model, "medium", "overseer")).toBe(true);
    expect(catalogModelQualifiesForRole(model, "high", "lead")).toBe(true);
    expect(catalogModelQualifiesForRole(model, "high", "overseer")).toBe(true);
    expect(catalogModelQualifiesForRole("antigravity--gemini-pro-orchestrator-neon", "high", "lead")).toBe(false);
    expect(recommendedModelRole(undefined)).toBeUndefined();
    // Claude 가족은 단일 1M 카탈로그 id로 점수를 찾는다. 점수가 없는 강도는 추천하지 않는다.
    const opus = catalogModelIntelligence("claude--opus-1m");
    expect(opus?.scores.max).toBeTypeOf("number");
    expect(recommendedCatalogModelRole("claude--opus-1m", "max")).toBe(recommendedModelRole(opus?.scores.max));
    expect(recommendedCatalogModelRole("antigravity--gemini-pro-orchestrator-neon", "high")).toBeUndefined();
  });

  it("gives every name of a Claude model the same auto-compact window", () => {
    // Claude Code takes the first of several keys that name one model, so a window that differs by name
    // would make object order decide when a session compacts.
    const opus = { ...CATALOG_MODELS.find((model) => model.claudeAlias === "opus")!, upstreamId: "claude-opus-5-5" };
    const models = [opus];
    const windows = claudeModelAutoCompactWindows(models, null);
    expect(Object.keys(windows).sort()).toEqual(["claude-opus-5-5[1m]", "opus[1m]"]);
    expect(windows["opus[1m]"]).toBe(windows["claude-opus-5-5[1m]"]);
    // 네이티브 Claude 가족은 1M 창 그대로다.
    expect(windows["opus[1m]"]).toBe(1_000_000);
    // A session's alias, its pinned id, and an id the catalog has not learned yet all reach the same names.
    for (const requested of ["opus[1m]", "claude-opus-5-5[1m]", "claude-opus-5-6[1m]"]) {
      expect(claudeAutoCompactTarget(requested, models).keys).toEqual(expect.arrayContaining(["opus[1m]", "claude-opus-5-5[1m]", requested]));
    }
  });
});

function minimalRegistry() {
  const provider = (name: string, modelId: string) => {
    const models: Array<Record<string, unknown>> = [
      { modelId, name: "Model" },
    ];
    return { name, defaultModel: modelId, source: "test fixture", models };
  };
  return {
    version: 1,
    updatedAt: "2026-08-01T00:00:00Z",
    intelligenceIndex: { name: "Test Index", observedAt: "2026-08-01", note: "test fixture" },
    roleThresholds: { lead: 57, overseer: 53, admiral: 48 },
    providers: {
      codex: { ...provider("Codex", "codex-model"), runtime: "codex" },
      antigravity: { ...provider("Antigravity", "gemini-4-neon"), runtime: "antigravity" },
      anthropic: { name: "Anthropic", derivedFrom: "claude", families: ["sonnet"], defaultModel: "sonnet", source: "test fixture" },
      claude: { ...provider("Claude", "sonnet"), native: true },
    },
  };
}
