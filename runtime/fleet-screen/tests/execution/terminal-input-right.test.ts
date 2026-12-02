// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { createImeShiftEnterHandler } from "../../features/execution/client/terminal/shared/ime-shift-enter.js";
import {
  createTerminalConnection,
  type TerminalGridSize,
  type WebSocketLike,
} from "../../features/execution/client/terminal/shared/terminal-connection.js";
import {
  TERMINAL_HUMAN_IME_FINALIZE_GRACE_MS,
  TERMINAL_HUMAN_KEY_GRACE_MS,
  TERMINAL_HUMAN_PASTE_GRACE_MS,
  bindTerminalHumanInputDomListeners,
  createTerminalHumanInputGate,
} from "../../features/execution/client/terminal/shared/terminal-human-input.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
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

class FakeWebSocket implements WebSocketLike {
  binaryType: BinaryType = "blob";
  readyState = 0;
  readonly sent: Array<string | Uint8Array> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent<ArrayBuffer | string>) => void) | null = null;
  onclose: ((event: { readonly code?: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  readonly send = (data: string | Uint8Array) => {
    this.sent.push(data);
  };

  readonly close = (code = 1000) => {
    this.readyState = 3;
    this.onclose?.({ code });
  };

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(data: ArrayBuffer | string): void {
    this.onmessage?.({ data } as MessageEvent<ArrayBuffer | string>);
  }
}

function decodeFrames(sent: readonly (string | Uint8Array)[]): Array<string | { readonly bytes: string }> {
  const decoder = new TextDecoder();
  return sent.map((item) => (typeof item === "string" ? item : { bytes: decoder.decode(item) }));
}

function stubTicketFetch(role: "control" | "viewer" = "control", generation?: number) {
  let calls = 0;
  const fetchMock = vi.fn(async () => {
    calls += 1;
    const payload: Record<string, unknown> = { ticket: `ticket-${calls}`, ttlMs: 10_000, role };
    if (generation !== undefined) payload.generation = generation + calls - 1;
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function openAttachedSocket(options: {
  readonly role?: "control" | "viewer";
  readonly initialSize?: TerminalGridSize;
  readonly now?: () => number;
  readonly onInputHeldChange?: (held: boolean | null) => void;
  readonly onGridChange?: (grid: TerminalGridSize | null) => void;
} = {}) {
  stubTicketFetch(options.role ?? "control");
  const terminal = new FakeTerminal();
  const gate = createTerminalHumanInputGate(options.now ? { now: options.now } : {});
  const sockets: FakeWebSocket[] = [];
  const connection = createTerminalConnection({
    objectiveId: "session-input-right",
    terminal,
    ticketPath: "/ticket",
    wsPath: "/ws",
    location: { host: "console.test", protocol: "http:" },
    isHumanInput: () => gate.isHumanInputActive(),
    ...(options.onInputHeldChange ? { onInputHeldChange: options.onInputHeldChange } : {}),
    ...(options.onGridChange ? { onGridChange: options.onGridChange } : {}),
    webSocketFactory: () => {
      const ws = new FakeWebSocket();
      sockets.push(ws);
      return ws;
    },
  });
  if (options.initialSize) {
    connection.resize(options.initialSize.cols, options.initialSize.rows);
  }
  connection.start();
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  socket.open();
  socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
  terminal.releaseDrain();
  return { connection, gate, socket, sockets, terminal };
}

describe("terminal input right (contract section 8)", () => {
  it("preserves the first Korean IME syllable (and rapid 2nd syllable + Shift+Enter) on a held=false screen", async () => {
    vi.useFakeTimers();
    let clock = 1_000;
    const { connection, gate, socket, terminal } = await openAttachedSocket({
      initialSize: { cols: 100, rows: 30 },
      now: () => clock,
    });
    socket.sent.length = 0;

    socket.receive(JSON.stringify({ type: "input", held: false }));
    expect(connection.getInputHeld()).toBe(false);

    const imeTarget = document.createElement("textarea");
    const pointerTarget = document.createElement("div");
    const dom = bindTerminalHumanInputDomListeners({
      gate,
      imeTarget,
      pointerTarget,
      getMouseTrackingMode: () => "none",
      isAlternateScreen: () => false,
    });
    const imeShiftEnter = createImeShiftEnterHandler(() => {
      gate.runAsHumanInput(() => terminal.emitData("\n"));
    });

    // Process/229 keydowns + compositionstart/update do NOT send take_input prematurely.
    expect(gate.onKeyEvent({ type: "keydown", key: "Process", keyCode: 229, isComposing: true })).toBe(false);
    imeTarget.dispatchEvent(new Event("compositionstart"));
    imeShiftEnter.onCompositionStart();
    imeTarget.dispatchEvent(new Event("compositionupdate"));
    expect(socket.sent).toEqual([]);

    // Commit "한" -> xterm CompositionHelper emits onData("한") in setTimeout(0).
    const commitEvent = new Event("compositionend") as Event & { data?: string };
    Object.defineProperty(commitEvent, "data", { value: "한" });
    imeTarget.dispatchEvent(commitEvent);
    imeShiftEnter.onCompositionEnd();

    // Even if user immediately starts composing "글" before setTimeout(0) runs, the grace window stays open.
    imeTarget.dispatchEvent(new Event("compositionstart"));
    setTimeout(() => {
      terminal.emitData("한");
    }, 0);
    // Shift+Enter right after compositionend queues LF behind "한".
    imeShiftEnter.handleKeyEvent({ type: "keydown", key: "Enter", shiftKey: true, isComposing: false });

    clock += 10;
    vi.runAllTimers();

    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "한" },
      { bytes: "\n" },
    ]);

    imeShiftEnter.dispose();
    dom.dispose();
    gate.dispose();
    connection.dispose();
  });

  it("sends zero frames when IME composition is cancelled with Escape, even if a terminal auto-reply arrives right after", async () => {
    let clock = 2_000;
    const { connection, gate, socket, terminal } = await openAttachedSocket({ now: () => clock });
    socket.sent.length = 0;

    socket.receive(JSON.stringify({ type: "input", held: false }));

    const imeTarget = document.createElement("textarea");
    const pointerTarget = document.createElement("div");
    const dom = bindTerminalHumanInputDomListeners({
      gate,
      imeTarget,
      pointerTarget,
      getMouseTrackingMode: () => "none",
      isAlternateScreen: () => false,
    });

    imeTarget.dispatchEvent(new Event("compositionstart"));
    imeTarget.dispatchEvent(new Event("compositionupdate"));
    // Cancel via Escape (even if browser omits isComposing on the Escape keydown).
    expect(gate.onKeyEvent({ type: "keydown", key: "Escape", isComposing: false })).toBe(false);
    const cancelEvent = new Event("compositionend") as Event & { data?: string };
    Object.defineProperty(cancelEvent, "data", { value: "" });
    imeTarget.dispatchEvent(cancelEvent);

    // Background TUI CPR query right after cancel must still be blocked.
    terminal.emitData("\x1b[12;34R");
    expect(socket.sent).toEqual([]);

    dom.dispose();
    gate.dispose();
    connection.dispose();
  });

  it("forwards paste, TUI mouse clicks/wheel, and mobile key bar with take_input first while blocking non-human replies", async () => {
    let clock = 3_000;
    const { connection, gate, socket, terminal } = await openAttachedSocket({ now: () => clock });
    socket.sent.length = 0;

    socket.receive(JSON.stringify({ type: "input", held: false }));

    const imeTarget = document.createElement("textarea");
    const pointerTarget = document.createElement("div");
    let mouseMode = "none";
    let alternateScreen = false;
    const dom = bindTerminalHumanInputDomListeners({
      gate,
      imeTarget,
      pointerTarget,
      getMouseTrackingMode: () => mouseMode,
      isAlternateScreen: () => alternateScreen,
    });

    // 1. Auto-replies without human input are dropped completely.
    terminal.emitData("\x1b[I"); // focus in
    terminal.emitData("\x1b[O"); // focus out
    terminal.emitData("\x1b[?1;2c"); // DA1
    terminal.emitData("\x1b[>0;276;0c"); // DA2
    terminal.emitData("\x1b[12;34R"); // CPR
    terminal.emitData("\x1b]10;rgb:ffff/ffff/ffff\x07"); // OSC 10 color reply
    terminal.emitData("\x1b[<35;10;5M"); // mouse hover move
    expect(socket.sent).toEqual([]);

    // 2. Clicking a plain terminal (mouseTrackingMode === "none") to focus does NOT allow focus reply \x1b[I.
    pointerTarget.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    terminal.emitData("\x1b[I");
    // Normal scrollback wheel does NOT open gate either.
    pointerTarget.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120 }));
    terminal.emitData("\x1b[12;34R");
    // Standalone modifier or Cmd+C does NOT open gate.
    expect(gate.onKeyEvent({ type: "keydown", key: "Shift" })).toBe(false);
    expect(gate.onKeyEvent({ type: "keydown", key: "c", metaKey: true })).toBe(false);
    terminal.emitData("\x1b[?1;2c");
    expect(socket.sent).toEqual([]);

    // 3. Paste opens grace window -> take_input then bracketed paste bytes.
    imeTarget.dispatchEvent(new Event("paste"));
    terminal.emitData("\x1b[200~hello world\x1b[201~");
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x1b[200~hello world\x1b[201~" },
    ]);

    // Advance past paste grace window and drop held back to false to test TUI click + binary + wheel.
    clock += TERMINAL_HUMAN_PASTE_GRACE_MS + 10;
    socket.receive(JSON.stringify({ type: "input", held: false }));
    socket.sent.length = 0;

    // Hover move under mouse tracking still blocked (pointermove/mousemove is never listened).
    mouseMode = "any";
    pointerTarget.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    terminal.emitData("\x1b[<35;20;8M");
    expect(socket.sent).toEqual([]);

    // TUI click opens gate for both SGR (onData) and legacy binary (onBinary).
    pointerTarget.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    terminal.emitData("\x1b[<0;20;8M");
    terminal.emitBinary("\x1b[M !!");
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x1b[<0;20;8M" },
      { bytes: "\x1b[M !!" },
    ]);

    // Alternate screen wheel (even with mouseMode === "none") opens gate.
    clock += TERMINAL_HUMAN_KEY_GRACE_MS + 10;
    socket.receive(JSON.stringify({ type: "input", held: false }));
    socket.sent.length = 0;
    mouseMode = "none";
    alternateScreen = true;
    pointerTarget.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
    terminal.emitData("\x1b[A");
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x1b[A" },
    ]);

    // Programmatic mobile key bar input opens gate synchronously.
    clock += TERMINAL_HUMAN_KEY_GRACE_MS + 10;
    socket.receive(JSON.stringify({ type: "input", held: false }));
    socket.sent.length = 0;
    gate.runAsHumanInput(() => terminal.emitData("\x03"));
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x03" },
    ]);

    dom.dispose();
    gate.dispose();
    connection.dispose();
  });

  it("suppresses resize, flow, and ack while held=false and sends resize (and flow) once upon receiving held=true", async () => {
    const heldHistory: Array<boolean | null> = [];
    const gridHistory: Array<TerminalGridSize | null> = [];
    const { connection, gate, socket } = await openAttachedSocket({
      initialSize: { cols: 120, rows: 40 },
      onInputHeldChange: (held) => heldHistory.push(held),
      onGridChange: (grid) => gridHistory.push(grid),
    });
    socket.sent.length = 0;

    socket.receive(JSON.stringify({ type: "input", held: false }));
    socket.receive(JSON.stringify({ type: "grid", cols: 80, rows: 24 }));
    expect(heldHistory).toEqual([false]);
    expect(gridHistory).toEqual([null, { cols: 80, rows: 24 }]);

    // While held === false, resize, flow, and ack must NOT go over the wire,
    // but latest pendingSize and flowControl preference are remembered.
    connection.resize(132, 42);
    connection.setFlowControl(true);
    connection.acknowledge(4096);
    expect(socket.sent).toEqual([]);

    // Receiving held: true immediately negotiates latest local size + flow once.
    socket.receive(JSON.stringify({ type: "input", held: true }));
    expect(socket.sent).toEqual([
      JSON.stringify({ type: "resize", cols: 132, rows: 42 }),
      JSON.stringify({ type: "flow", enabled: true }),
    ]);

    // Duplicate held: true does not re-send resize or flow.
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: true }));
    expect(socket.sent).toEqual([]);

    // Now ack flows normally while held === true.
    connection.acknowledge(2048);
    expect(socket.sent).toEqual([JSON.stringify({ type: "ack", bytes: 2048 })]);

    gate.dispose();
    connection.dispose();
  });

  it("never sends duplicate take_input while held=true or while a prior take_input is in flight", async () => {
    let clock = 5_000;
    const { connection, gate, socket, terminal } = await openAttachedSocket({ now: () => clock });
    socket.sent.length = 0;

    socket.receive(JSON.stringify({ type: "input", held: false }));

    // Two rapid keystrokes before server replies with held: true -> exactly ONE take_input.
    gate.onKeyEvent({ type: "keydown", key: "a" });
    terminal.emitData("a");
    gate.onKeyEvent({ type: "keydown", key: "b" });
    terminal.emitData("b");
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "a" },
      { bytes: "b" },
    ]);

    // Calling explicit takeInput() while already pending does not send another take_input.
    connection.takeInput();
    expect(socket.sent).toHaveLength(3);

    // Server grants held: true -> subsequent typing and terminal auto-replies send 0 take_input.
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: true }));
    connection.takeInput();
    gate.onKeyEvent({ type: "keydown", key: "c" });
    terminal.emitData("c");
    clock += TERMINAL_HUMAN_IME_FINALIZE_GRACE_MS + 10;
    terminal.emitData("\x1b[12;34R"); // terminal auto-reply is allowed while held === true
    expect(decodeFrames(socket.sent)).toEqual([
      { bytes: "c" },
      { bytes: "\x1b[12;34R" },
    ]);

    // Another screen takes input (held: false) -> explicit takeInput() sends take_input once again.
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: false }));
    connection.takeInput();
    connection.takeInput();
    expect(socket.sent).toEqual([JSON.stringify({ type: "take_input" })]);

    gate.dispose();
    connection.dispose();
  });

  it("preserves legacy server behavior when no input/held frame has ever been received on the socket", async () => {
    const { connection, gate, socket, terminal } = await openAttachedSocket({
      initialSize: { cols: 110, rows: 35 },
    });
    expect(connection.getInputHeld()).toBeNull();
    expect(socket.sent).toEqual([JSON.stringify({ type: "resize", cols: 110, rows: 35 })]);
    socket.sent.length = 0;

    // Without any human DOM event (auto-replies + direct typing), legacy sockets forward everything
    // with zero take_input frames and honor resize/flow/ack identically to before.
    terminal.emitData("\x1b[?1;2c");
    terminal.emitData("ls\r");
    terminal.emitBinary("\x1b[M !!");
    connection.resize(120, 40);
    connection.setFlowControl(true);
    connection.acknowledge(1024);
    connection.takeInput();

    expect(decodeFrames(socket.sent)).toEqual([
      { bytes: "\x1b[?1;2c" },
      { bytes: "ls\r" },
      { bytes: "\x1b[M !!" },
      JSON.stringify({ type: "resize", cols: 120, rows: 40 }),
      JSON.stringify({ type: "flow", enabled: true }),
      JSON.stringify({ type: "ack", bytes: 1024 }),
    ]);

    gate.dispose();
    connection.dispose();
  });

  it("automatically reconnects after an unexpected server disconnect/restart and resets inputHeld/grid cleanly", async () => {
    const fetchMock = stubTicketFetch("control", 100);
    const terminal = new FakeTerminal();
    const heldChanges: Array<boolean | null> = [];
    const gridChanges: Array<TerminalGridSize | null> = [];
    const generations: Array<number | undefined> = [];
    const sockets: FakeWebSocket[] = [];

    const connection = createTerminalConnection({
      objectiveId: "session-reconnect",
      terminal,
      ticketPath: "/ticket",
      wsPath: "/ws",
      location: { host: "console.test", protocol: "http:" },
      onAttach: ({ generation }) => { generations.push(generation); },
      onInputHeldChange: (held) => heldChanges.push(held),
      onGridChange: (grid) => gridChanges.push(grid),
      webSocketFactory: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
    });
    connection.resize(90, 28);
    connection.start();

    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    terminal.releaseDrain();
    sockets[0]!.receive(JSON.stringify({ type: "input", held: false }));
    sockets[0]!.receive(JSON.stringify({ type: "grid", cols: 80, rows: 24 }));
    expect(connection.getInputHeld()).toBe(false);

    // Server drops socket (e.g. session dropped / server restarted, non-terminal close code 1006).
    sockets[0]!.close(1006);
    expect(connection.getInputHeld()).toBeNull();

    // Connection loop automatically re-requests ticket and opens socket #2 without user action.
    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 2_000 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(generations).toEqual([100, 101]);

    sockets[1]!.open();
    sockets[1]!.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    terminal.releaseDrain();
    sockets[1]!.receive(JSON.stringify({ type: "input", held: true }));
    expect(connection.getInputHeld()).toBe(true);
    expect(heldChanges).toEqual([false, null, true]);
    expect(gridChanges[gridChanges.length - 1]).toBeNull();

    connection.dispose();
  });
});
