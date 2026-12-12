import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { resolveAiGatewaySelection, writeGatewayModelCacheForHome } from "@fleet-console/ai-gateway";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe("Claude gateway model discovery cache", () => {
  it("writes the discovery cache in provider clusters even when membership was interleaved", () => {
    const configDir = mkdtempSync(path.join(os.tmpdir(), "fleet-ai-gateway-claude-"));
    temporaryDirectories.push(configDir);

    const selection = resolveAiGatewaySelection({
      version: 1,
      models: [
        { id: "gemini--gemini-4-hydrogen" },
        { id: "codex--gpt-6.2-sol" },
        { id: "gemini--gemini-4-carbon" },
        { id: "codex--gpt-6-luna" },
      ],
    });
    writeGatewayModelCacheForHome({
      baseUrl: "http://127.0.0.1:4310/api/v1/ai-gateway",
      configDir,
      models: selection.models,
    });

    const cache = JSON.parse(readFileSync(path.join(configDir, "cache", "gateway-models.json"), "utf8")) as {
      readonly baseUrl: string;
      readonly models: readonly { readonly id: string }[];
    };
    expect(cache.baseUrl).toBe("http://127.0.0.1:4310/api/v1/ai-gateway");
    expect(cache.models.map((model) => model.id)).toEqual([
      "claude-gateway--codex--gpt-6.2-sol[1m]",
      "claude-gateway--codex--gpt-6-luna[1m]",
      "claude-gateway--gemini--gemini-4-carbon[1m]",
      "claude-gateway--gemini--gemini-4-hydrogen[1m]",
    ]);
  });

  it("writes an empty cache when the settings enable no models (opt-in)", () => {
    const configDir = mkdtempSync(path.join(os.tmpdir(), "fleet-ai-gateway-claude-"));
    temporaryDirectories.push(configDir);

    const selection = resolveAiGatewaySelection({ version: 1 });
    writeGatewayModelCacheForHome({
      baseUrl: "http://127.0.0.1:4310/api/v1/ai-gateway",
      configDir,
      models: selection.models,
    });

    const cache = JSON.parse(readFileSync(path.join(configDir, "cache", "gateway-models.json"), "utf8")) as {
      readonly models: readonly { readonly id: string }[];
    };
    expect(cache.models).toHaveLength(0);
  });
});
