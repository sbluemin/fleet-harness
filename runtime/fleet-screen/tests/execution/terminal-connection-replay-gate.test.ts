import { afterEach, describe, expect, it, vi } from "vitest";

import { createFakeServerConnection, createFakeSocket } from "../../core/client/src/runtime/fake-slots.js";
import { createTerminalConnection } from "../../features/execution/client/terminal/shared/terminal-connection.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("terminal connection replay input gate", () => {
  it("subscribes input only after replay output has drained while preserving resize", async () => {
    const conn = createFakeServerConnection({
      onSocket: () => ({ socket: createFakeSocket(), grant: { role: "control" } }),
    });
    const terminal = new FakeTerminal();
    const connection = createTerminalConnection({
      ticketFields: { cli: "claude", commodoreId: "comm-a", theaterId: "theater-a" },
      terminal,
      openSocket: (kind, fields) => conn.socket(kind, fields),
    });
    connection.resize(120, 40);
    connection.start();
    await vi.waitFor(() => expect(conn.sockets).toHaveLength(1));
    const socket = conn.sockets[0]!.socket;
    expect(conn.sockets[0]?.kind).toBe("terminal");
    expect(conn.sockets[0]?.fields).toEqual({ cli: "claude", commodoreId: "comm-a", theaterId: "theater-a" });

    expect(socket.sent).toEqual([]);
    terminal.emitData("before-replay-end");
    expect(socket.sent).toEqual([]);

    socket.receive(JSON.stringify({
      type: "replay_state",
      alternateScreenActive: false,
      mouseProtocol: "none",
      mouseEncoding: "default",
    }));
    const replay = new TextEncoder().encode("replayed-output");
    socket.receive(replay.buffer);
    expect(terminal.written).toEqual([replay]);

    socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    socket.receive(JSON.stringify({ type: "input", held: true }));
    expect(terminal.pendingDrains).toHaveLength(1);
    terminal.emitData("while-draining");
    expect(socket.sent).toEqual([JSON.stringify({ type: "resize", cols: 120, rows: 40 })]);

    terminal.releaseDrain();
    expect(socket.sent).toEqual([JSON.stringify({ type: "resize", cols: 120, rows: 40 })]);
    terminal.emitData("live-input");
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[1]).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(socket.sent[1] as Uint8Array)).toBe("live-input");

    vi.useFakeTimers();
    connection.dispose();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not let a closed socket's late drain close the reconnected socket's replay window", async () => {
    const conn = createFakeServerConnection({
      onSocket: () => ({ socket: createFakeSocket(), grant: { role: "control" } }),
    });
    const terminal = new FakeTerminal();
    const replayStates: boolean[] = [];
    const connection = createTerminalConnection({
      ticketFields: { cli: "claude", commodoreId: "comm-c", theaterId: "theater-c" },
      terminal,
      onReplayStateChange: (replaying) => replayStates.push(replaying),
      openSocket: (kind, fields) => conn.socket(kind, fields),
    });
    connection.start();
    await vi.waitFor(() => expect(conn.sockets).toHaveLength(1));

    // The first socket asks to close its window, but its drain has not run yet.
    conn.sockets[0]!.socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    expect(terminal.pendingDrains).toHaveLength(1);

    // It dies first, and the reconnect opens a fresh replay window.
    conn.sockets[0]!.socket.triggerClose(1006, "dropped");
    await vi.waitFor(() => expect(conn.sockets).toHaveLength(2), { timeout: 2_000 });
    expect(conn.sockets[1]?.kind).toBe("terminal");
    expect(conn.sockets[1]?.fields).toEqual({ cli: "claude", commodoreId: "comm-c", theaterId: "theater-c" });
    expect(replayStates).toEqual([true, true]);

    // The dead socket's callback finally lands. It must not close the live socket's window.
    terminal.releaseDrain();
    expect(replayStates).toEqual([true, true]);

    // Only the live socket's own replay_end closes it.
    conn.sockets[1]!.socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    terminal.releaseDrain();
    expect(replayStates).toEqual([true, true, false]);

    connection.dispose();
  });
});

class FakeTerminal {
  readonly written: Uint8Array[] = [];
  readonly pendingDrains: Array<() => void> = [];
  private binaryListener: ((data: string) => void) | null = null;
  private dataListener: ((data: string) => void) | null = null;

  readonly onBinary = (listener: (data: string) => void) => {
    this.binaryListener = listener;
    return {
      dispose: () => {
        if (this.binaryListener === listener) this.binaryListener = null;
      },
    };
  };

  readonly onData = (listener: (data: string) => void) => {
    this.dataListener = listener;
    return {
      dispose: () => {
        if (this.dataListener === listener) this.dataListener = null;
      },
    };
  };

  readonly write = (data: Uint8Array) => {
    this.written.push(data);
  };

  readonly drain = (callback: () => void) => {
    this.pendingDrains.push(callback);
  };

  emitBinary(data: string): void {
    this.binaryListener?.(data);
  }

  emitData(data: string): void {
    this.dataListener?.(data);
  }

  releaseDrain(): void {
    this.pendingDrains.shift()?.();
  }
}
