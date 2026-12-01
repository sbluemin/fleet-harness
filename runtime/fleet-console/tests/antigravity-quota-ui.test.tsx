// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AiGatewayCompactCard } from "../features/ai-gateway/client/gateway-models-card.js";
import type { ModelRoster } from "../features/ai-gateway/shared/models.js";
import { RoutingPoolPanel, useRoutingPoolData } from "../features/commodore/client/commodore-routing-pool.js";
import { getT } from "../features/commodore/client/i18n/index.js";
import type { SystemPromptSettingsState } from "../features/settings/client/execution-settings.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted((): SystemPromptSettingsState => {
  const neon = "antigravity--fixture-neon";
  const codex = "codex--gpt-6-luna";
  const base = { contextWindow: null, fast: false, description: null };
  return {
    aiGateway: { models: [{ id: neon, efforts: ["low"] }, { id: codex }] },
    aiGatewayCatalog: { providers: [
      { id: "antigravity", models: [{ ...base, id: neon, name: "Fixture Neon", effort: { levels: ["low", "high"] } }] },
      { id: "codex", models: [{ ...base, id: codex, name: "Fixture Codex", effort: null }] },
    ] },
    antigravityAcp: { enabled: true, status: "ready" },
    aiGatewayLogin: { codex: "signed_out" },
    wireLogEnabled: false, compactCeiling: null, xaiEndpoint: "cli-proxy",
  };
});

vi.mock("../features/settings/client/execution-settings.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../features/settings/client/execution-settings.js")>(),
  useSystemPromptSettingsStore: () => ({ state, loading: false, error: null, savingFields: new Set() }),
  loadSystemPromptSettings: vi.fn(),
}));
vi.mock("../features/ai-gateway/client/model-auth.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../features/ai-gateway/client/model-auth.js")>(),
  useModelAuthStore: () => ({ state: null, error: null, busyProvider: null }),
  loadModelAuth: vi.fn(),
}));

it("keeps ACP model readiness and efforts visible without suggesting quota support", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onOpenQuota = vi.fn();
  const network = vi.fn(async (path: string) => {
    if (path === "/api/v1/settings/global") return Response.json({}); // locale settings
    throw new Error(`Unexpected request in the fixture: ${path}`);
  });
  vi.stubGlobal("fetch", network);
  const t = getT("en");
  // A signed-out Codex is outside the launch roster, so its existing Usage panel action is expected.
  const roster: ModelRoster = [];
  function Fixture() {
    const pool = useRoutingPoolData(roster, t);
    return <><AiGatewayCompactCard /><RoutingPoolPanel t={t} pool={pool} showHelp={false} onCloseHelp={() => {}} onOpenQuota={onOpenQuota} /></>;
  }
  const usageAction = () => host.querySelector<HTMLButtonElement>(".commodore-pool-detail .commodore-pool-link-btn");
  const expand = async (model: string) => {
    const chip = [...host.querySelectorAll<HTMLButtonElement>(".commodore-pool-strip button[aria-expanded]")].find((entry) => entry.textContent?.includes(model));
    expect(chip).toBeDefined();
    await act(async () => chip!.click());
  };
  try {
    await act(async () => root.render(<Fixture />));
    const settingsToggle = host.querySelector<HTMLInputElement>('input[aria-label="Antigravity ACP"]');
    expect(settingsToggle?.checked).toBe(true);
    expect(settingsToggle?.closest(".ai-gateway-login-row")?.querySelector("[role=status]")?.textContent).toMatch(/Models found|모델 확인됨/);
    await expand("Fixture Neon");
    expect(host.textContent).not.toMatch(/Usage limits unconfirmed|사용 한도 미확인/);
    expect(host.querySelector(".commodore-pool-detail")?.textContent).toContain("Availability unconfirmed");
    expect(host.querySelector('.commodore-pool-detail button[aria-label="low"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('.commodore-pool-detail button[aria-label="high"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(usageAction()).toBeNull();
    await expand("Fixture Codex");
    expect(usageAction()?.textContent).toBe("Sign in from Usage panel");
    await act(async () => usageAction()!.click());
    expect(onOpenQuota).toHaveBeenCalledOnce();
    expect(network.mock.calls.map(([path]) => path)).toEqual(["/api/v1/settings/global"]);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
