import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConsoleUpdateProgress } from "../../../core/client/src/integration/types.js";
import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { bindTransitionalServer } from "../../../core/client/src/runtime/transitional/index.js";
import {
  configureServerUpdateStorage,
  dismissUpdateWatch,
  hydrateUpdateProgress,
  requestConsoleUpdate,
  useUpdateProgress,
  type UpdateProgressSnapshot,
} from "../client/update-progress-store.js";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => { values.clear(); },
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key); },
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

function readProgress(): UpdateProgressSnapshot {
  let snapshot: UpdateProgressSnapshot | null = null;
  function Probe(): null {
    snapshot = useUpdateProgress();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (snapshot === null) throw new Error("update progress snapshot was not read");
  return snapshot;
}

describe("a screen waiting before an update is accepted (over ServerConnection)", () => {
  const session = memoryStorage();
  const local = memoryStorage();
  let testStorage: BoundTestStorage | null = null;
  let boundStore: ServerStore | null = null;
  let unbindServer: (() => void) | null = null;

  beforeEach(() => {
    session.clear();
    local.clear();
    vi.stubGlobal("window", { sessionStorage: session, localStorage: local });
    vi.stubGlobal("location", { reload() {} });
    testStorage = bindTestStorage();
    configureServerUpdateStorage(null, null);
    dismissUpdateWatch();
  });

  afterEach(() => {
    dismissUpdateWatch();
    configureServerUpdateStorage(null, null);
    unbindServer?.();
    unbindServer = null;
    boundStore?.dispose();
    boundStore = null;
    testStorage?.unbind();
    testStorage = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function attachFakeServer(onRequest: (path: string, init?: RequestInit) => Response | Promise<Response>): void {
    const conn = createFakeServerConnection({ id: "srv-update", kind: "home", status: "open", onRequest });
    boundStore = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    unbindServer = bindTransitionalServer(boundStore);
  }

  it("keeps preparing until the apply answer, then releases the button after a delegated restart does not arrive", async () => {
    vi.useFakeTimers();
    const description = "The update worker did not finish its checks within 15s. The update did not ask the Console to stop and installed nothing.";
    let resolveApply: (response: Response) => void = () => {};
    attachFakeServer((path) => {
      if (path.startsWith("/api/v1/updates/apply")) {
        return new Promise<Response>((resolve) => { resolveApply = resolve; });
      }
      return Response.json({ state: "idle" } satisfies ConsoleUpdateProgress);
    });

    const pending = requestConsoleUpdate("1.1.0");
    await vi.advanceTimersByTimeAsync(0);
    expect(readProgress().preparing).toBe("update-preflight");

    resolveApply(new Response(JSON.stringify({
      error: "update_worker_unavailable",
      progress: {
        state: "failed",
        phase: "failed",
        startedAt: "2026-08-19T00:00:00.000Z",
        fromVersion: "1.0.0",
        targetVersion: "1.1.0",
        reason: "preflight-timeout",
        failureStage: "preflight",
        description,
      },
    }), { status: 503, headers: { "Content-Type": "application/json" } }));
    await pending;
    const failed = readProgress();
    expect(failed.preparing).toBeNull();
    expect(failed.outcome).toBe("failed");
    expect(failed.progress?.description).toBe(description);

    const again = requestConsoleUpdate("1.1.0");
    await vi.advanceTimersByTimeAsync(0);
    resolveApply(new Response(JSON.stringify({ status: "delegated" }), { status: 202, headers: { "Content-Type": "application/json" } }));
    await again;
    await vi.advanceTimersByTimeAsync(60_000);
    const released = readProgress();
    expect(released.preparing).toBeNull();
    expect(released.watching).toBe(false);
  });

  it("shows a refreshed tab the preflight wait, then the stop curtain only after preflight, and a timeout without that curtain", async () => {
    vi.useFakeTimers();
    let currentProgress: ConsoleUpdateProgress = {
      state: "running",
      phase: "starting",
      startedAt: "2026-08-19T00:00:00.000Z",
      fromVersion: "1.0.0",
      targetVersion: "1.1.0",
      wait: "update-preflight",
    };
    attachFakeServer((path) => {
      if (!path.startsWith("/api/v1/updates/progress")) throw new Error(path);
      return Response.json(currentProgress);
    });

    hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    // 옛 hydrate는 이 키에 stopping을 써서 정지 커튼을 연다. 준비 중에는 그 키가 없어야 한다.
    expect(session.getItem("fleet-console.update.stage")).toBeNull();
    expect(readProgress().preparing).toBe("update-preflight");
    expect(readProgress().watching).toBe(false);

    currentProgress = {
      state: "running",
      phase: "preflight-ok",
      startedAt: "2026-08-19T00:00:00.000Z",
      fromVersion: "1.0.0",
      targetVersion: "1.1.0",
    };
    await vi.advanceTimersByTimeAsync(1_500);
    const accepted = readProgress();
    expect(accepted.watching).toBe(true);
    expect(accepted.stage).toBe("stopping");
    expect(accepted.preparing).toBeNull();

    dismissUpdateWatch();
    session.clear();
    currentProgress = {
      state: "running",
      phase: "starting",
      startedAt: "2026-08-19T00:00:00.000Z",
      fromVersion: "1.0.0",
      targetVersion: "1.1.0",
      wait: "update-preflight",
    };
    hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(readProgress().watching).toBe(false);
    expect(readProgress().preparing).toBe("update-preflight");

    currentProgress = {
      state: "failed",
      phase: "failed",
      startedAt: "2026-08-19T00:00:00.000Z",
      fromVersion: "1.0.0",
      targetVersion: "1.1.0",
      reason: "preflight-timeout",
      failureStage: "preflight",
      error: "preflight_timeout",
      description: "The update worker did not finish its checks before the Console was asked to stop.",
    };
    await vi.advanceTimersByTimeAsync(1_500);
    const timedOut = readProgress();
    expect(timedOut.outcome).toBe("failed");
    expect(timedOut.progress?.reason).toBe("preflight-timeout");
    expect(timedOut.watching).toBe(false);
    expect(session.getItem("fleet-console.update.stage")).toBeNull();
  });
});
