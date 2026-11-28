import { describe, expect, it, vi } from "vitest";

import type { DesktopEventStream } from "../src/desktop-event-stream.js";
import { createDesktopUpdateSynchronizer, createSupervisedConsoleUpdateSubscription } from "../src/desktop-update-sync.js";

const HOME = "http://127.0.0.1:41001";
const RESTARTED_HOME = "http://127.0.0.1:41002";
const REMOTE = "https://192.0.2.10:7443";

function fakeStream() {
  const calls: string[] = [];
  const stream: DesktopEventStream = {
    start: vi.fn(async (origin: string) => { calls.push(`start ${origin}`); }),
    stop: vi.fn(() => { calls.push("stop"); }),
  };
  return { stream, calls };
}

describe("supervised Console update subscription", () => {
  it("keeps one subscription on the home Console however often the window follows another Console", async () => {
    const { stream, calls } = fakeStream();
    const subscription = createSupervisedConsoleUpdateSubscription(stream);

    await subscription.follow(HOME);
    // followConsole runs on every window switch (home → remote → home); the home origin does not change.
    await subscription.follow(HOME);
    await subscription.follow(HOME);

    expect(calls).toEqual([`start ${HOME}`]);
  });

  it("moves to the new home origin when the home Console restarts on another port", async () => {
    const { stream, calls } = fakeStream();
    const subscription = createSupervisedConsoleUpdateSubscription(stream);

    await subscription.follow(HOME);
    await subscription.follow(RESTARTED_HOME);

    expect(calls).toEqual([`start ${HOME}`, `start ${RESTARTED_HOME}`]);
  });

  it("stops without a home and subscribes again after the window is recreated", async () => {
    const { stream, calls } = fakeStream();
    const subscription = createSupervisedConsoleUpdateSubscription(stream);

    await subscription.follow(null);
    await subscription.follow(HOME);
    subscription.stop();
    await subscription.follow(HOME);

    expect(calls).toEqual(["stop", `start ${HOME}`, "stop", `start ${HOME}`]);
  });

  it("does not remember a home it failed to subscribe to", async () => {
    const { stream } = fakeStream();
    vi.mocked(stream.start).mockRejectedValueOnce(new Error("desktop_update_origin_invalid"));
    const subscription = createSupervisedConsoleUpdateSubscription(stream);

    await expect(subscription.follow(HOME)).rejects.toThrow("desktop_update_origin_invalid");
    await subscription.follow(HOME);

    expect(stream.start).toHaveBeenCalledTimes(2);
  });
});

/**
 * Two consoles each hold a pending delegated update. The shell supervises only the home one; the
 * window standing on the remote one must neither silence home nor carry out the remote request.
 */
function twoConsoleFetch() {
  const requested: string[] = [];
  const pending: Record<string, { requestId: string; requestedVersion: string }> = {
    [HOME]: { requestId: "home-request", requestedVersion: "1.321.0" },
    [RESTARTED_HOME]: { requestId: "restarted-home-request", requestedVersion: "1.322.0" },
    [REMOTE]: { requestId: "remote-request", requestedVersion: "9.0.0" },
  };
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requested.push(`${url.origin}${url.pathname}`);
    const request = pending[url.origin];
    if (!request) return new Response(null, { status: 404 });
    if (url.pathname === "/api/v1/desktop/update") return Response.json(request);
    const frame = `event: desktop:update\ndata: ${JSON.stringify(request)}\n\n`;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame));
        // Keep the stream open like the Console does, until the shell aborts it.
        init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  });
  return { fetchImpl, requested };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("supervised Console update subscription with the real synchronizer", () => {
  it("carries out the home request once while the window stands on a remote Console, and never reads the remote one", async () => {
    const { fetchImpl, requested } = twoConsoleFetch();
    const applied: string[] = [];
    const subscription = createSupervisedConsoleUpdateSubscription(createDesktopUpdateSynchronizer({
      fetch: fetchImpl as unknown as typeof fetch,
      applyUpdate: (version) => applied.push(version),
      reconnectDelayMs: 60_000,
    }));

    // Startup at home, then the window switches to the remote Console and back: each switch follows home.
    await subscription.follow(HOME);
    await subscription.follow(HOME);
    await settle();
    await subscription.follow(HOME);
    await settle();

    expect(applied).toEqual(["1.321.0"]);
    expect(requested.some((url) => url.startsWith(REMOTE))).toBe(false);
    subscription.stop();
  });

  it("hears the restarted home Console's request after the home origin moves", async () => {
    const { fetchImpl, requested } = twoConsoleFetch();
    const applied: string[] = [];
    const subscription = createSupervisedConsoleUpdateSubscription(createDesktopUpdateSynchronizer({
      fetch: fetchImpl as unknown as typeof fetch,
      applyUpdate: (version) => applied.push(version),
      reconnectDelayMs: 60_000,
    }));

    await subscription.follow(HOME);
    await settle();
    await subscription.follow(RESTARTED_HOME);
    await settle();

    expect(applied).toEqual(["1.321.0", "1.322.0"]);
    expect(requested).toContain(`${RESTARTED_HOME}/api/v1/desktop/update/events`);
    expect(requested.some((url) => url.startsWith(REMOTE))).toBe(false);
    subscription.stop();
  });
});
