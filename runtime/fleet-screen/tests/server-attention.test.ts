// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONSOLE_ROSTER_PATH } from "@fleet-console/protocol/desktop/console-section";
import { APPROVAL_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import { resetConsoleChannelsForTest } from "../core/client/src/integration/objective-records-sse.js";
import { createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { getServerAttentionSnapshot, startServerAttention } from "../core/client/src/runtime/server-attention.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";

/** The roster behind each machine's sidebar rows. */
describe("a machine's attention", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    resetConsoleChannelsForTest();
    vi.useRealTimers();
  });

  function follow(id: string, options: { readonly status?: "open" | "closed"; readonly roster: () => Response }) {
    const storage = createScreenStorage({ backend: null });
    const connection = createFakeServerConnection({
      id, kind: "remote", accessPath: "ssh", status: options.status ?? "open",
      onRequest: (path) => path.startsWith(CONSOLE_ROSTER_PATH) || path.includes("roster") ? options.roster() : new Response("{}", { status: 404 }),
    });
    const server = createServerStore({ connection, screenStorage: storage });
    cleanups.push(() => { server.dispose(); storage.dispose(); }, startServerAttention(server));
    return { connection, read: () => getServerAttentionSnapshot(server), asked: () => connection.requests.length };
  }

  it("asks a closed machine nothing, and asks a machine without a roster only until it answers", async () => {
    vi.useFakeTimers();
    const closed = follow("closed", { status: "closed", roster: () => new Response("{}", { status: 404 }) });
    const old = follow("old", { roster: () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(old.read().rosterStatus).toBe("unsupported");
    const asked = old.asked();
    old.connection.emitEvent("commodore", JSON.stringify({ op: "run", commodoreId: "c", run: { phase: "running" } }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(old.asked()).toBe(asked);
    expect(closed.asked()).toBe(0);
    expect(closed.connection.openStreams.size).toBe(0);
    expect(closed.read().rosterStatus).toBe("idle");
  });

  it("shows a turn that starts at once, and folds a burst of news into one more read", async () => {
    vi.useFakeTimers();
    let run: "quiet" | "working" = "quiet";
    const machine = follow("busy", {
      roster: () => Response.json({ v: 1, more: 0, sections: [], commodores: [{ id: "c", name: "Dawn", look: null, run }] }),
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(machine.asked()).toBe(1);
    expect(machine.read()).toMatchObject({ rosterStatus: "ok", working: 0 });

    run = "working";
    machine.connection.emitEvent("commodore", JSON.stringify({ op: "run", commodoreId: "c", run: { phase: "running" } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(machine.asked()).toBe(2);
    expect(machine.read().working).toBe(1);

    run = "quiet";
    for (let count = 0; count < 5; count += 1) {
      await vi.advanceTimersByTimeAsync(50);
      machine.connection.emitEvent("objective:changed", JSON.stringify({ objectiveRecord: { id: "goal" } }));
    }
    expect(machine.asked()).toBe(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(machine.asked()).toBe(3);
    expect(machine.read().working).toBe(0);
    // News that already carries its own facts reads nothing.
    machine.connection.emitEvent(APPROVAL_CHANNEL, JSON.stringify({ requests: [{ id: "a" }, { id: "b" }] }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(machine.read().pendingApprovals).toBe(2);
    expect(machine.asked()).toBe(3);
  });
});
