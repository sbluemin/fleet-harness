// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_READ_ADDRESSES } from "@fleet-console/protocol/api/public-addresses";
import { ConsoleHelpMenu } from "../core/client/src/chrome/components/command-band-system-cluster.js";
import { bindScreenSlotsForTest, bindScreenStorageForTest, createFakeScreenSlots } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("public-read GitHub stars contract", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) {
      act(() => { root?.unmount(); });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
    bindScreenSlotsForTest(null);
    bindScreenStorageForTest(null);
    vi.restoreAllMocks();
  });

  function mountHelpMenu() {
    const bundle = createFakeScreenSlots();
    const storage = createScreenStorage({ backend: bundle.slots.shell.storage });
    bindScreenSlotsForTest(bundle.slots);
    bindScreenStorageForTest(storage);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<ConsoleHelpMenu />);
    });
    return { bundle, storage };
  }

  it("performs a single credential-free GET to PUBLIC_READ_ADDRESSES[0] and serves subsequent opens from device cache", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ stargazers_count: 1520 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { storage } = mountHelpMenu();
    const trigger = container?.querySelector<HTMLButtonElement>(".command-band-help");
    expect(trigger).not.toBeNull();

    // Opening the menu triggers one credential-free public GET.
    act(() => { trigger?.click(); });
    await flushUi();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe(PUBLIC_READ_ADDRESSES[0]);
    expect(init?.method).toBe("GET");
    expect(init?.credentials).toBe("omit");
    expect(container?.querySelector(".command-band-github-stars-count")?.textContent).toBe("1.5k");
    expect(storage.device.get("fleet-console.github-stars")).not.toBeNull();

    // Closing and reopening within TTL reads device cache and issues no additional GET.
    act(() => { trigger?.click(); });
    act(() => { trigger?.click(); });
    await flushUi();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(container?.querySelector(".command-band-github-stars-count")?.textContent).toBe("1.5k");
  });
});
