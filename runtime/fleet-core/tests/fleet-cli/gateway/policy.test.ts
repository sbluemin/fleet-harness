import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { createAiGatewaySettingsStore, type AiGatewaySettingsStore } from "@fleet-console/ai-gateway";
import { afterEach, describe, expect, it } from "vitest";

import {
  GATEWAY_SET_KEYS,
  applyGatewaySetting,
  buildCompactCeilingChoices,
  nextPriorityDefault,
  resolveCompactCeilingChoice,
  describeGatewayPolicy,
  isGatewaySetKey,
  parseProviderPriority,
  writeProviderPriority,
} from "../../../cli/gateway/policy.js";

const dataDirs: string[] = [];

function createStore(): AiGatewaySettingsStore {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "fleet-gateway-policy-"));
  dataDirs.push(dataDir);
  return createAiGatewaySettingsStore({ dataDir });
}

afterEach(() => {
  while (dataDirs.length > 0) {
    const dataDir = dataDirs.pop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  }
});

describe("fleet gateway set", () => {

  it("writes the compact ceiling and refuses unsupported values", () => {
    const store = createStore();
    expect(applyGatewaySetting(store, "compact-ceiling", "early")).toEqual({
      ok: true,
      summary: "compact-ceiling = early",
    });
    expect(store.read().compactCeiling).toBe("early");

    const rejected = applyGatewaySetting(store, "compact-ceiling", "somewhere-else");
    expect(rejected.ok).toBe(false);
    expect(store.read().compactCeiling).toBe("early");
  });

  it("parses a provider order and rejects unknown or repeated providers", () => {
    expect(parseProviderPriority("gemini,codex")).toEqual(["gemini", "codex"]);
    expect(parseProviderPriority(" gemini , codex ")).toEqual(["gemini", "codex"]);
    expect(parseProviderPriority("none")).toEqual([]);
    expect(parseProviderPriority("gemini,gemini")).toBe("invalid");
    expect(parseProviderPriority("bogus")).toBe("invalid");
    expect(parseProviderPriority("")).toBe("invalid");
  });
});

describe("interactive spend priority defaults", () => {
  const ALL = ["codex", "gemini", "anthropic", "claude"] as const;

  it("walks the stored order while it lasts, then terminates", () => {
    const stored = ["gemini", "codex"] as const;
    expect(nextPriorityDefault(stored, [], ALL)).toBe("gemini");
    expect(nextPriorityDefault(stored, ["gemini"], ALL.filter((p) => p !== "gemini"))).toBe("codex");
    // 저장된 둘을 다 지나면 기본은 Done이라, 부분 순위가 전체 랭킹으로 자라지 않는다.
    expect(nextPriorityDefault(stored, ["gemini", "codex"], ["anthropic", "claude"])).toBe("");
  });
});
