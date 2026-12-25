import { Group } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWorldAssetRegistry } from "./world-asset-registry.js";

interface Request {
  readonly url: string;
  readonly signal: AbortSignal;
  readonly answer: (response: Partial<Response>) => void;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe("월드 모델 미리 받기", () => {
  let requests: Request[] = [];

  beforeEach(() => {
    requests = [];
    vi.stubGlobal("window", { setTimeout, clearTimeout, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
    // Node의 Request는 상대 주소를 받지 않는다.
    vi.stubGlobal("Request", class {
      readonly signal: AbortSignal;
      constructor(readonly url: string, init: { signal: AbortSignal }) {
        this.signal = init.signal;
      }
    });
    vi.stubGlobal("fetch", ({ url, signal }: { url: string; signal: AbortSignal }) => new Promise((resolve, reject) => {
      requests.push({ url, signal, answer: (response) => resolve(response as Response) });
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const mount = (registry: ReturnType<typeof createWorldAssetRegistry>, slots: readonly ("tree-oak" | "bench" | "well" | "windmill" | "bush" | "reeds")[]): void => {
    for (const slot of slots) registry.mountSlot({ slot, container: new Group(), mountFallback: () => {} });
  };

  it("셰이더를 준비하는 동안 몇 개씩만 받고 풀지는 않는다", async () => {
    const registry = createWorldAssetRegistry({ isBootReady: () => false });
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(8));
    mount(registry, ["bench", "well", "windmill", "bush", "reeds"]);
    await settle();
    expect(requests).toHaveLength(4);
    // 광장에 서는 모델을 먼저 받는다.
    expect(requests.slice(0, 2).map(({ url }) => url).join()).toMatch(/w(ell|indmill).*w(ell|indmill)/);

    requests[0]!.answer({ status: 200, arrayBuffer });
    await settle();
    expect(arrayBuffer).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(5);
    registry.dispose();
  });

  it("준비 도중에 나가면 받던 것을 취소하고 경고를 남기지 않는다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const registry = createWorldAssetRegistry({ isBootReady: () => false });
    mount(registry, ["bench", "well"]);
    await settle();
    registry.dispose();
    await settle();
    expect(requests.every(({ signal }) => signal.aborted)).toBe(true);
    expect(requests).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
  });
});
