// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RuntimeModelSelect } from "../../execution/client/components/runtime-model-select.js";
import { getT } from "./i18n/index.js";
import { LaunchControl } from "./launch-control.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("checks only on click, refreshes every picker, and keeps verified choices when a later check fails", async () => {
  let finishGet!: (response: Response) => void;
  let finishPost!: (response: Response) => void;
  const oldCatalog = new Promise<Response>((resolve) => { finishGet = resolve; });
  const discovery = new Promise<Response>((resolve) => { finishPost = resolve; });
  const post = vi.fn().mockReturnValueOnce(discovery).mockResolvedValueOnce(Response.json({ error: "chat_runtime_discovery_failed" }, { status: 503 }));
  const fetch = vi.fn((url: string, init?: RequestInit) => init?.method === "POST" ? post(url, init) : oldCatalog);
  vi.stubGlobal("fetch", fetch);
  const rootElement = document.body.appendChild(document.createElement("div"));
  const root = createRoot(rootElement);
  const choose = vi.fn();
  const t = getT("en");
  const button = (label: string) => [...document.querySelectorAll("button")].find((row) => row.textContent?.trim() === label);
  const notice = () => document.querySelector('[role="status"]')?.textContent;
  try {
    await act(async () => root.render(<>
      <LaunchControl t={t} model={undefined} effort={undefined} locked={false} onChange={choose} startAtList canPickAntigravity triggerLabel="Objective model" />
      <RuntimeModelSelect onPick={vi.fn()} />
    </>));
    await act(async () => rootElement.querySelector<HTMLButtonElement>('[aria-label="Objective model"]')!.click());
    expect(post).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/agent/runtime-models");
    expect(rootElement.querySelector("select")).toBeNull();
    const check = button("Check Antigravity models")!;
    expect(check).toBeDefined();
    await act(async () => { check.click(); check.click(); });
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/v1/agent/runtime-models/discover", expect.objectContaining({
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }));
    expect(check.disabled).toBe(true);
    expect(notice()).toBe("Checking Antigravity models…");
    await act(async () => finishPost(Response.json({ models: [{ runtime: "antigravity", model: "agy/opaque", label: "Verified model" }] })));
    expect(button("Antigravity · Verified model")).toBeDefined();
    expect(rootElement.querySelector('select option[value="agy/opaque"]')?.textContent).toBe("Verified model");
    expect(notice()).toBe("Antigravity models updated.");
    await act(async () => finishGet(Response.json({ models: [] })));
    expect(button("Antigravity · Verified model")).toBeDefined();
    await act(async () => button("Check Antigravity models")!.click());
    expect(notice()).toBe("Could not check Antigravity models. Try again.");
    expect(button("Check Antigravity models")?.disabled).toBe(false);
    expect(post).toHaveBeenCalledTimes(2);
    await act(async () => button("Antigravity · Verified model")!.click());
    expect(choose).toHaveBeenCalledExactlyOnceWith({ runtime: "antigravity", model: "agy/opaque" });
  } finally {
    act(() => root.unmount());
    rootElement.remove();
    vi.unstubAllGlobals();
  }
});
