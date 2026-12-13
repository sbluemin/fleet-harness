import { exposableEffortLadder, findGatewayModel, GATEWAY_MODELS, toClaudeGatewayModelId } from "@fleet-console/ai-gateway";
import { describe, expect, it } from "vitest";

import { buildAgentCliLaunchKinds } from "../../features/execution/host/agent/agent-cli-launch-kinds.js";
import { buildModelRoster, createModelRosterHost } from "../../features/ai-gateway/host/model-roster.js";
import { parseModelRoster } from "@fleet-console/protocol/features/ai-gateway/shared/models";

describe("buildModelRoster login filter", () => {
  it("shows a signed-in provider's whole catalog and ladder, hides signed-out providers, and keeps unknown providers", () => {
    const roster = buildModelRoster("agent", {
      claude: "ok",
      codex: "signed_out",
    });
    const claude = roster.find((group) => group.id === "gateway:claude");
    const claudeIds = GATEWAY_MODELS.filter((model) => model.provider === "claude").map((model) => toClaudeGatewayModelId(model)).sort();
    expect(claude?.rows.map((row) => row.launch.model).sort()).toEqual(claudeIds);
    const sonnet = findGatewayModel("claude--sonnet-1m");
    expect(sonnet).toBeDefined();
    expect(claude?.rows.find((row) => row.launch.model === "sonnet[1m]")?.effortAxis).toEqual([...(sonnet ? exposableEffortLadder(sonnet) : [])]);
    expect(roster.some((group) => group.id === "gateway:codex")).toBe(false);
    expect(roster.some((group) => group.id === "gateway:gemini")).toBe(true);

    const signedIn = buildModelRoster("launch", {
      claude: "ok",
      codex: "ok",
    });
    const sol = signedIn.find((group) => group.id === "gateway:codex")?.rows.find((row) => row.launch.model === "codex--gpt-6.2-sol");
    const solModel = findGatewayModel("codex--gpt-6.2-sol");
    expect(solModel).toBeDefined();
    const ladder = solModel ? exposableEffortLadder(solModel) : [];
    expect(sol?.effortAxis).toEqual([...ladder.filter((effort) => effort !== "max" || ladder.includes("max"))]);
    expect(sol?.chips?.map((chip) => chip.id)).toEqual([...ladder]);
    expect(sol?.gatedEfforts).toEqual(ladder.includes("max") ? ["max"] : []);
    // 브라우저가 받는 로스터는 클라이언트 파서를 거친다 — 속도 지원 표식이 빠지면 선택기에 상위 속도 행이 서지 않고 고른 속도가 실행에 닿지 않는다.
    const parsedRoster = parseModelRoster(JSON.parse(JSON.stringify(signedIn))).find((group) => group.id === "gateway:codex")?.rows;
    const parsedSol = parsedRoster?.find((row) => row.launch.model === "codex--gpt-6.2-sol");
    const parsedAstra = parsedRoster?.find((row) => row.launch.model === "codex--gpt-6.2-astra");
    expect(parsedSol?.fastSupported).toBe(true);
    // Ultrafast는 카탈로그가 sol에만 선언한다 — astra는 Fast까지만.
    expect(parsedSol?.ultrafastSupported).toBe(true);
    expect(parsedAstra?.fastSupported).toBe(true);
    expect(parsedAstra?.ultrafastSupported).toBeUndefined();

    expect(buildAgentCliLaunchKinds(
      [{ id: "claude", label: "Claude", available: true, signedIn: true }],
      "agent",
      { claude: "signed_out", codex: "signed_out", gemini: "signed_out", anthropic: "signed_out", antigravity: "signed_out" },
    )[0]?.variants?.map((group) => group.id)).toEqual(["roster-fallback"]);

    // 사용량 수집 동의가 꺼져 생긴 Claude not_connected는 자격 로그아웃이 아니다. 숨기지 않는다.
    const consentOff = buildModelRoster("agent", { claude: "not_connected", codex: "signed_out" });
    const consentClaude = consentOff.find((group) => group.id === "gateway:claude");
    expect(consentClaude?.rows.map((row) => row.launch.model).sort()).toEqual(claudeIds);
    expect(consentClaude?.rows.find((row) => row.launch.model === "sonnet[1m]")?.effortAxis).toEqual([...(sonnet ? exposableEffortLadder(sonnet) : [])]);
    expect(consentOff.some((group) => group.id === "gateway:codex")).toBe(false);
    expect(buildModelRoster("agent", { claude: "signed_out" }).some((group) => group.id === "gateway:claude")).toBe(false);

    expect(buildModelRoster("agent").map((group) => group.id)).toEqual(buildModelRoster("agent", {}).map((group) => group.id));
    expect(createModelRosterHost({}).roster("agent").length).toBeGreaterThan(0);
  });

  it("keeps disabled reasons and does not attach variants to a disabled gateway kind", () => {
    const result = buildAgentCliLaunchKinds(
      [{ id: "claude", label: "Claude (Gateway)", available: false, signedIn: true }],
      "agent",
      { claude: "ok" },
    );
    expect(result).toEqual([
      { id: "claude", type: "agent", title: "Claude (Gateway)", disabled: true, disabledReason: "Not installed" },
    ]);
  });

  it("splits launch catalog availability by runtime so agy-only and claude-only environments stay truthful", () => {
    const agyOnly = buildAgentCliLaunchKinds(
      [{ id: "claude", label: "Claude", available: false, signedIn: true }],
      "agent",
      { claude: "not_connected", antigravity: "ok" },
      { antigravity: true },
    );
    expect(agyOnly).toHaveLength(2);
    expect(agyOnly[0]).toEqual({ id: "claude", type: "agent", title: "Claude", disabled: true, disabledReason: "Not installed" });
    expect(agyOnly[1]?.id).toBe("antigravity");
    expect(agyOnly[1]?.disabled).toBeUndefined();
    expect(agyOnly[1]?.variants?.map((group) => group.id)).toEqual(["gateway:antigravity"]);
    expect(agyOnly[1]?.variants?.[0]?.rows.some((row) => row.launch.model === "antigravity--gemini-4-neon")).toBe(true);

    const claudeOnly = buildAgentCliLaunchKinds(
      [{ id: "claude", label: "Claude", available: true, signedIn: true }],
      "agent",
      { claude: "ok", antigravity: "ok" },
      { antigravity: false },
    );
    expect(claudeOnly[0]?.id).toBe("claude");
    expect(claudeOnly[0]?.disabled).toBeUndefined();
    expect(claudeOnly[0]?.variants?.some((group) => group.id === "gateway:antigravity")).toBe(false);
    expect(claudeOnly[0]?.variants?.some((group) => group.id === "gateway:claude")).toBe(true);
    expect(claudeOnly[1]).toEqual({ id: "antigravity", type: "agent", title: "Antigravity", disabled: true, disabledReason: "Not installed" });

    const agySignedOut = buildAgentCliLaunchKinds(
      [{ id: "claude", label: "Claude", available: false, signedIn: true }],
      "agent",
      { antigravity: "signed_out" },
      { antigravity: true },
    );
    expect(agySignedOut).toEqual([
      { id: "claude", type: "agent", title: "Claude", disabled: true, disabledReason: "Not installed" },
      { id: "antigravity", type: "agent", title: "Antigravity", disabled: true, disabledReason: "Sign in required" },
    ]);
  });
});
