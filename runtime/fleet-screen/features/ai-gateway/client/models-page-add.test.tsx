// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AiGatewayCatalogProvider, AiGatewayProviderId } from "../../settings/client/execution-settings.js";
import type { PoolEntryView, RoutingPoolData } from "../../commodore/client/commodore-routing-pool.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { getModelsT } from "./i18n.js";
import { AddModelsCard } from "./models-page.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  root = null;
  mountNode = null;
});

function model(id: string, name: string) {
  return { id, name, contextWindow: null, fast: false, description: null, effort: null };
}

function fakePool(signedIn: readonly AiGatewayProviderId[], inPool: readonly string[]): RoutingPoolData & { readonly addModel: ReturnType<typeof vi.fn> } {
  const providers: AiGatewayCatalogProvider[] = [
    { id: "claude", models: [model("claude-opus", "Claude Opus")] },
    { id: "gemini", models: [model("gemini-neon", "Gemini")] },
    { id: "codex", models: [model("codex-gpt", "Codex GPT")] },
  ];
  const entries = inPool.map((id) => ({ entry: { id }, provider: providers.find((group) => group.models.some((item) => item.id === id))!.id }) as unknown as PoolEntryView);
  return {
    providers,
    entries,
    priority: [],
    saving: false,
    thresholds: null,
    providerVisible: (providerId: AiGatewayProviderId) => signedIn.includes(providerId),
    addModel: vi.fn(),
    togglePriority: vi.fn(),
  } as unknown as RoutingPoolData & { readonly addModel: ReturnType<typeof vi.fn> };
}

function render(pool: RoutingPoolData): HTMLElement {
  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);
  act(() => root!.render(<AddModelsCard t={getModelsT("en")} ct={getCommodoreT("en")} pool={pool} onRemove={() => {}} />));
  return mountNode;
}

describe("AddModelsCard", () => {
  it("lists only signed-in providers' models, in the groups and the filter chips", () => {
    // Gemini는 이미 풀에 담겨 있지만 Gemini는 로그인하지 않았다 — 담기 목록에서는 빠진다(풀 목록 쪽 표시는 이 카드 밖이다).
    const pool = fakePool(["claude"], ["gemini-neon"]);
    const node = render(pool);

    const chips = [...node.querySelectorAll(".models-filter-chip")].map((chip) => chip.textContent);
    expect(chips).toEqual(["All", "Claude"]);
    const rows = [...node.querySelectorAll(".models-add-name")].map((row) => row.firstChild?.textContent);
    expect(rows).toEqual(["Claude Opus"]);
    expect(node.querySelector(".models-add-signin")).toBeNull();

    const row = node.querySelector<HTMLButtonElement>(".models-add-row.is-draggable");
    act(() => row!.click());
    expect(pool.addModel).toHaveBeenCalledWith(pool.providers[0], pool.providers[0]!.models[0]);
  });
});
