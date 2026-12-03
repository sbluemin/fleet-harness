// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { createChatSocketSession } from "../../features/execution/client/agent/chat/chat-store.js";
import { createFakeScreenSlots, createFakeServerConnection, createFakeSocket, createSocketOpenError } from "../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../../core/client/src/runtime/screen-storage.js";
import { createServerStore } from "../../core/client/src/runtime/server-store.js";
import { bindTransitionalServer } from "../../core/client/src/runtime/transitional/index.js";
import { getT } from "../../features/execution/client/agent/i18n/index.js";
import { createImeShiftEnterHandler } from "../../features/execution/client/terminal/shared/ime-shift-enter.js";
import {
  createTerminalConnection,
  type TerminalConnectionStatus,
  type TerminalGridSize,
} from "../../features/execution/client/terminal/shared/terminal-connection.js";
import { describeTerminalFailure } from "../../features/execution/client/terminal/shared/terminal-failure.js";
import {
  TERMINAL_HUMAN_KEY_GRACE_MS,
  TERMINAL_HUMAN_NEXT_INPUT_CAP_MS,
  bindTerminalHumanInputDomListeners,
  createTerminalHumanInputGate,
} from "../../features/execution/client/terminal/shared/terminal-human-input.js";
import {
  computeRemoteGridCanvasLayout,
  estimateLocalTerminalGrid,
  sameRemoteGridLayout,
} from "../../features/execution/client/terminal/shared/terminal-surface.js";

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

function decodeFrames(sent: readonly (string | ArrayBufferLike | ArrayBufferView)[]): Array<string | { readonly bytes: string }> {
  const decoder = new TextDecoder();
  return sent.map((item) => (typeof item === "string" ? item : { bytes: decoder.decode(item) }));
}

async function openAttachedSocket(options: {
  readonly role?: "control" | "viewer";
  readonly initialSize?: TerminalGridSize;
  readonly now?: () => number;
  readonly onInputHeldChange?: (held: boolean | null) => void;
  readonly onGridChange?: (grid: TerminalGridSize | null) => void;
} = {}) {
  const grantedRole = options.role ?? "control";
  const conn = createFakeServerConnection({
    onSocket: () => ({ socket: createFakeSocket(), grant: { role: grantedRole } }),
  });
  const terminal = new FakeTerminal();
  const gate = createTerminalHumanInputGate(options.now ? { now: options.now } : {});
  const connection = createTerminalConnection({
    ticketFields: { cli: "claude", commodoreId: "comm-1", theaterId: "theater-1" },
    terminal,
    isHumanInput: () => gate.consumeHumanInput(),
    ...(options.onInputHeldChange ? { onInputHeldChange: options.onInputHeldChange } : {}),
    ...(options.onGridChange ? { onGridChange: options.onGridChange } : {}),
    openSocket: (kind, fields) => conn.socket(kind, fields),
  });
  if (options.initialSize) {
    connection.resize(options.initialSize.cols, options.initialSize.rows);
  }
  connection.start();
  await vi.waitFor(() => expect(conn.sockets).toHaveLength(1));
  const socket = conn.sockets[0]!.socket;
  socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
  terminal.releaseDrain();
  return { connection, gate, socket, sockets: conn.sockets, terminal };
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

    const container = document.createElement("div");
    const imeTarget = document.createElement("textarea");
    container.appendChild(imeTarget);
    document.body.appendChild(container);
    const dom = bindTerminalHumanInputDomListeners({
      gate,
      containerTarget: container,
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

    const container = document.createElement("div");
    const imeTarget = document.createElement("textarea");
    container.appendChild(imeTarget);
    document.body.appendChild(container);
    const dom = bindTerminalHumanInputDomListeners({
      gate,
      containerTarget: container,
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

    const container = document.createElement("div");
    const imeTarget = document.createElement("textarea");
    const pointerTarget = document.createElement("div");
    container.append(imeTarget, pointerTarget);
    document.body.appendChild(container);
    let mouseMode = "none";
    let alternateScreen = false;
    const dom = bindTerminalHumanInputDomListeners({
      gate,
      containerTarget: container,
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

    // Advance past one-shot paste consumption and drop held back to false to test TUI click + binary + wheel.
    clock += TERMINAL_HUMAN_KEY_GRACE_MS + 10;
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
    clock += TERMINAL_HUMAN_KEY_GRACE_MS + 10;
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

  it("blocks auto-replies and control frames before the initial input{held} frame arrives on 1.0 sockets and never demotes to viewer on legacy 4000/4002", async () => {
    let clock = 6_000;
    const { connection, gate, socket, sockets, terminal } = await openAttachedSocket({
      initialSize: { cols: 110, rows: 35 },
      now: () => clock,
    });
    expect(connection.getInputHeld()).toBeNull();
    // 1.0 contract §8: zero resize/flow/ack or auto-reply frames go out before input{held: true}.
    expect(socket.sent).toEqual([]);

    terminal.emitData("\x1b[?1;2c");
    terminal.emitBinary("\x1b[M !!");
    connection.resize(120, 40);
    connection.setFlowControl(true);
    connection.acknowledge(1024);
    expect(socket.sent).toEqual([]);

    // Genuine human input before the initial input frame still sends take_input first, then bytes.
    gate.onKeyEvent({ type: "keydown", key: "a" });
    terminal.emitData("a");
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "a" },
    ]);

    // Receiving input{held: true} negotiates latest resize + flow and enables normal output/ack.
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: true }));
    expect(connection.getInputHeld()).toBe(true);
    expect(socket.sent).toEqual([
      JSON.stringify({ type: "resize", cols: 120, rows: 40 }),
      JSON.stringify({ type: "flow", enabled: true }),
    ]);

    socket.sent.length = 0;
    terminal.emitData("\x1b[?1;2c");
    connection.acknowledge(512);
    expect(decodeFrames(socket.sent)).toEqual([
      { bytes: "\x1b[?1;2c" },
      JSON.stringify({ type: "ack", bytes: 512 }),
    ]);

    // Contract §8: 1.0 servers never send 4000/4002; even if a close carries 4000, the client
    // reconnects as control without requesting role:"viewer".
    socket.triggerClose(4000, "terminal_replaced");
    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 2_000 });
    expect(sockets[1]?.fields).not.toHaveProperty("role");

    gate.dispose();
    connection.dispose();
  });

  it("automatically reconnects after an unexpected server disconnect/restart and resets inputHeld/grid cleanly", async () => {
    let calls = 0;
    const conn = createFakeServerConnection({
      onSocket: () => {
        const generation = 100 + calls;
        calls += 1;
        return { socket: createFakeSocket(), grant: { role: "control", generation } };
      },
    });
    const terminal = new FakeTerminal();
    const heldChanges: Array<boolean | null> = [];
    const gridChanges: Array<TerminalGridSize | null> = [];
    const generations: Array<number | undefined> = [];

    const connection = createTerminalConnection({
      ticketFields: { cli: "claude", commodoreId: "comm-1", theaterId: "theater-1" },
      terminal,
      onAttach: ({ generation }) => { generations.push(generation); },
      onInputHeldChange: (held) => heldChanges.push(held),
      onGridChange: (grid) => gridChanges.push(grid),
      openSocket: (kind, fields) => conn.socket(kind, fields),
    });
    connection.resize(90, 28);
    connection.start();

    await vi.waitFor(() => expect(conn.sockets).toHaveLength(1));
    conn.sockets[0]!.socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    terminal.releaseDrain();
    conn.sockets[0]!.socket.receive(JSON.stringify({ type: "input", held: false }));
    conn.sockets[0]!.socket.receive(JSON.stringify({ type: "grid", cols: 80, rows: 24 }));
    expect(connection.getInputHeld()).toBe(false);

    // Server drops socket (e.g. session dropped / server restarted, non-terminal close code 1006).
    conn.sockets[0]!.socket.triggerClose(1006);
    expect(connection.getInputHeld()).toBeNull();

    // Connection loop automatically re-opens socket #2 via connection.socket without user action.
    await vi.waitFor(() => expect(conn.sockets).toHaveLength(2), { timeout: 2_000 });
    expect(calls).toBe(2);
    expect(generations).toEqual([100, 101]);

    conn.sockets[1]!.socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    terminal.releaseDrain();
    conn.sockets[1]!.socket.receive(JSON.stringify({ type: "input", held: true }));
    expect(connection.getInputHeld()).toBe(true);
    expect(heldChanges).toEqual([false, null, true]);
    expect(gridChanges[gridChanges.length - 1]).toBeNull();

    connection.dispose();
  });

  it("passes follow-up bytes (slow RTT typing, chunked paste, TUI mouse drag) while takeInputPending without re-checking grace windows", async () => {
    let clock = 10_000;
    const { connection, gate, socket, terminal } = await openAttachedSocket({ now: () => clock });
    socket.sent.length = 0;

    socket.receive(JSON.stringify({ type: "input", held: false }));

    // 1. Keystroke triggers take_input; 300ms later (well past 60ms key grace) before held: true arrives,
    // follow-up onData MUST still be forwarded in order without another take_input.
    gate.onKeyEvent({ type: "keydown", key: "a" });
    terminal.emitData("a");
    expect(connection.isTakeInputPending()).toBe(true);

    clock += 300;
    expect(gate.isHumanInputActive()).toBe(false);
    terminal.emitData("continued-typing-or-paste-chunk");

    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "a" },
      { bytes: "continued-typing-or-paste-chunk" },
    ]);

    // 2. TUI mouse drag: pointerdown sends take_input + button down; 300ms later drag report still goes through while pending.
    socket.receive(JSON.stringify({ type: "input", held: false }));
    socket.sent.length = 0;
    expect(connection.isTakeInputPending()).toBe(false);

    gate.notePointerClick();
    terminal.emitData("\x1b[<0;10;5M");
    clock += 300;
    terminal.emitData("\x1b[<32;18;5M");

    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x1b[<0;10;5M" },
      { bytes: "\x1b[<32;18;5M" },
    ]);

    gate.dispose();
    connection.dispose();
  });

  it("opens IME commit and paste as a one-shot next-onData mark surviving 500ms stalls and blocking subsequent auto-replies", async () => {
    vi.useFakeTimers();
    let clock = 20_000;
    const { connection, gate, socket, terminal } = await openAttachedSocket({ now: () => clock });
    socket.sent.length = 0;

    socket.receive(JSON.stringify({ type: "input", held: false }));

    // Simulate a 500ms main-thread block between compositionend("한") and xterm's setTimeout(0) onData("한").
    gate.onCompositionStart();
    gate.onCompositionEnd("한");
    clock += 500;
    setTimeout(() => {
      terminal.emitData("한");
    }, 0);
    vi.runAllTimers();

    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "한" },
    ]);

    // Direct one-shot verification when not pending: the 1st onData consumes the mark,
    // and an immediate 2nd auto-reply is rejected even before the 2s cap expires.
    const standaloneGate = createTerminalHumanInputGate({ now: () => clock });
    standaloneGate.onCompositionEnd("글");
    expect(standaloneGate.consumeHumanInput()).toBe(true);
    expect(standaloneGate.consumeHumanInput()).toBe(false);

    standaloneGate.onPaste();
    clock += 500;
    expect(standaloneGate.consumeHumanInput()).toBe(true);
    expect(standaloneGate.consumeHumanInput()).toBe(false);

    // If no onData ever arrives, the mark expires after the 2s safety ceiling.
    standaloneGate.onCompositionEnd("가");
    clock += TERMINAL_HUMAN_NEXT_INPUT_CAP_MS + 10;
    expect(standaloneGate.consumeHumanInput()).toBe(false);

    // Also verify end-to-end on socket: after server denies/returns held: false, a second auto-reply is dropped.
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: false }));
    terminal.emitData("\x1b[12;34R");
    expect(socket.sent).toEqual([]);

    standaloneGate.dispose();
    gate.dispose();
    connection.dispose();
  });

  it("computes scaled and letterboxed remote grid layouts and estimates local grid size accurately", () => {
    // Larger remote grid -> uniform scale down to fit without clipping.
    const scaled = computeRemoteGridCanvasLayout({
      grid: { cols: 120, rows: 40 },
      cell: { width: 10, height: 20 },
      viewport: { width: 600, height: 400 },
      appliedZoom: 1,
    });
    expect(scaled).toEqual({
      width: 1200,
      height: 800,
      left: 0,
      top: 0,
      fitScale: 0.5,
      effectiveScale: 0.5,
      mode: "scaled",
    });

    // Smaller remote grid -> 1:1 native text centered with letterbox margins (never stretched up).
    const letterboxed = computeRemoteGridCanvasLayout({
      grid: { cols: 80, rows: 24 },
      cell: { width: 10, height: 20 },
      viewport: { width: 1200, height: 800 },
      appliedZoom: 1,
    });
    expect(letterboxed).toEqual({
      width: 800,
      height: 480,
      left: 200,
      top: 160,
      fitScale: 1,
      effectiveScale: 1,
      mode: "letterboxed",
    });

    // Zoomed canvas combines appliedZoom with fitScale.
    const zoomed = computeRemoteGridCanvasLayout({
      grid: { cols: 120, rows: 40 },
      cell: { width: 20, height: 40 },
      viewport: { width: 600, height: 400 },
      appliedZoom: 2,
    });
    expect(zoomed).toEqual({
      width: 2400,
      height: 1600,
      left: 0,
      top: 0,
      fitScale: 0.5,
      effectiveScale: 0.25,
      mode: "scaled",
    });

    // Exact match -> no shrink, no offset.
    const exact = computeRemoteGridCanvasLayout({
      grid: { cols: 80, rows: 24 },
      cell: { width: 10, height: 20 },
      viewport: { width: 800, height: 480 },
      appliedZoom: 1,
    });
    expect(exact?.mode).toBe("exact");

    // Local grid estimation keeps pendingSize accurate while watching.
    expect(estimateLocalTerminalGrid({
      cell: { width: 10, height: 20 },
      viewport: { width: 950, height: 500 },
      appliedZoom: 1,
    })).toEqual({ cols: 95, rows: 25 });

    // Input-right badge copy uses plain user language without claiming another device is typing.
    const ko = getT("ko");
    const en = getT("en");
    expect(ko("terminal.inputRight.watching")).toBe("지금은 보기만 하고 있어요. 키를 누르면 이 화면에서 입력해요.");
    expect(ko("terminal.inputRight.takeInput")).toBe("입력 가져오기");
    expect(en("terminal.inputRight.watching")).toBe("Watching only — press a key to type here");
    expect(en("terminal.inputRight.takeInput")).toBe("Take input");

    // Mobile inset box (e.g. 390x844 viewport minus inset calc(10px + 56px) 14px 10px -> 362x768 canvas box)
    // constrains the remote grid inside .terminal-canvas without spilling under the top bar or side margins,
    // and recalculates cleanly when --m-chrome-top grows while sameRemoteGridLayout stops duplicate observer passes.
    const mobileInitial = computeRemoteGridCanvasLayout({
      grid: { cols: 100, rows: 30 },
      cell: { width: 8, height: 18 },
      viewport: { width: 362, height: 768 },
      appliedZoom: 1,
    });
    expect(mobileInitial).not.toBeNull();
    expect(mobileInitial!.mode).toBe("scaled");
    expect(mobileInitial!.width * mobileInitial!.effectiveScale).toBeLessThanOrEqual(362.01);
    expect(mobileInitial!.height * mobileInitial!.effectiveScale).toBeLessThanOrEqual(768.01);

    const mobileDuplicate = computeRemoteGridCanvasLayout({
      grid: { cols: 100, rows: 30 },
      cell: { width: 8, height: 18 },
      viewport: { width: 362, height: 768 },
      appliedZoom: 1,
    });
    expect(sameRemoteGridLayout(mobileInitial, mobileDuplicate)).toBe(true);

    const mobileTallerChrome = computeRemoteGridCanvasLayout({
      grid: { cols: 100, rows: 30 },
      cell: { width: 8, height: 18 },
      viewport: { width: 362, height: 728 },
      appliedZoom: 1,
    });
    expect(sameRemoteGridLayout(mobileInitial, mobileTallerChrome)).toBe(false);
    expect(mobileTallerChrome!.top).toBeLessThan(mobileInitial!.top);
  });

  it("runs ancestor capture listeners BEFORE xterm's earlier child listeners (paste stopPropagation + sync onData, mousedown, wheel)", async () => {
    let clock = 30_000;
    const { connection, gate, socket, terminal } = await openAttachedSocket({ now: () => clock });
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: false }));

    // Reconstruct xterm's exact DOM hierarchy inside container:
    // container (.terminal-canvas-stage) -> .xterm -> .xterm-screen + textarea.xterm-helper-textarea
    const container = document.createElement("div");
    const xtermEl = document.createElement("div");
    const screenEl = document.createElement("div");
    const textarea = document.createElement("textarea");
    xtermEl.append(screenEl, textarea);
    container.appendChild(xtermEl);
    document.body.appendChild(container);

    let mouseMode = "none";
    let alternateScreen = false;

    // 1. Register xterm's OWN listeners FIRST (exactly as terminal.open() does):
    //    - paste on textarea calls stopPropagation() and synchronously emits onData (Clipboard.ts:46-58).
    //    - mousedown on screenEl synchronously emits SGR click onData.
    //    - wheel on screenEl calls stopPropagation() and synchronously emits arrow key onData.
    textarea.addEventListener("paste", (event) => {
      event.stopPropagation();
      terminal.emitData("\x1b[200~cmd-v-pasted\x1b[201~");
    });
    screenEl.addEventListener("mousedown", () => {
      if (mouseMode !== "none") terminal.emitData("\x1b[<0;12;6M");
    });
    screenEl.addEventListener("wheel", (event) => {
      event.stopPropagation();
      if (alternateScreen) terminal.emitData("\x1b[A");
    });

    // 2. Register OUR gate listeners AFTER xterm (as terminal-surface.tsx does after terminal.open()).
    const dom = bindTerminalHumanInputDomListeners({
      gate,
      containerTarget: container,
      getMouseTrackingMode: () => mouseMode,
      isAlternateScreen: () => alternateScreen,
    });

    // 3. Cmd+V / context-menu Paste (NO keydown grace!): our container capture listener MUST run before
    //    xterm's textarea paste listener, so paste is NOT dropped and leaves NO dangling mark behind.
    textarea.dispatchEvent(new Event("paste", { bubbles: true }));
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x1b[200~cmd-v-pasted\x1b[201~" },
    ]);

    // Verify no stale mark was left armed after paste: reset to held=false and emit auto-reply -> 0 frames.
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: false }));
    terminal.emitData("\x1b[12;34R");
    expect(socket.sent).toEqual([]);

    // 4. Synchronous xterm mousedown on .xterm-screen under mouse tracking -> capture runs first.
    mouseMode = "any";
    screenEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x1b[<0;12;6M" },
    ]);

    // 5. Synchronous xterm wheel with stopPropagation on .xterm-screen in alternate screen -> capture runs first.
    clock += TERMINAL_HUMAN_KEY_GRACE_MS + 10;
    socket.sent.length = 0;
    socket.receive(JSON.stringify({ type: "input", held: false }));
    mouseMode = "none";
    alternateScreen = true;
    screenEl.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -120 }));
    expect(decodeFrames(socket.sent)).toEqual([
      JSON.stringify({ type: "take_input" }),
      { bytes: "\x1b[A" },
    ]);

    dom.dispose();
    gate.dispose();
    connection.dispose();
  });

  it("automatically reconnects a chat socket after an unexpected server disconnect (canary parity)", async () => {
    const conn = createFakeServerConnection({
      onSocket: () => ({ socket: createFakeSocket(), grant: { role: "control" } }),
    });
    const states: string[] = [];

    const session = createChatSocketSession({
      objectiveId: "chat-obj-1",
      onConnection: (state) => states.push(state),
      onEvent: () => undefined,
      openSocket: (kind, fields) => conn.socket(kind, fields),
    });

    session.start();
    await vi.waitFor(() => expect(conn.sockets).toHaveLength(1));
    expect(conn.sockets[0]?.kind).toBe("chat");
    expect(conn.sockets[0]?.fields).toEqual({ objectiveId: "chat-obj-1" });
    expect(states).toEqual(["connecting", "open"]);

    // Server restarts / drops socket -> loop re-opens a chat socket via connection.socket automatically.
    conn.sockets[0]!.socket.triggerClose(1006, "restart");
    await vi.waitFor(() => expect(conn.sockets).toHaveLength(2), { timeout: 2_000 });
    expect(conn.sockets[1]?.kind).toBe("chat");
    expect(conn.sockets[1]?.fields).toEqual({ objectiveId: "chat-obj-1" });
    expect(states[states.length - 1]).toBe("open");

    session.dispose();
  });

  it("buffers pre-input resize/flow changes (0 pre-replay_end frames) and flushes only the final size and flow once input{held: true} arrives", async () => {
    const conn = createFakeServerConnection({
      onSocket: () => ({ socket: createFakeSocket(), grant: { role: "control" } }),
    });
    const terminal = new FakeTerminal();
    const statuses: TerminalConnectionStatus[] = [];

    const connection = createTerminalConnection({
      ticketFields: { cli: "claude" },
      terminal,
      onStatus: (status) => statuses.push(status),
      openSocket: (kind, fields) => conn.socket(kind, fields),
    });
    connection.resize(100, 30);
    connection.setFlowControl(true);
    connection.start();

    await vi.waitFor(() => expect(conn.sockets).toHaveLength(1));
    const ws = conn.sockets[0]!.socket;

    // 1.0 contract §8: zero frames go out before replay_end + input{held: true}.
    expect(ws.sent).toEqual([]);
    // Status remains "connecting" until replay_end confirms attach completed.
    expect(statuses).toEqual(["connecting"]);

    // 80 rapid resizes + repeated flow toggles during slow cold start MUST NOT hit the wire before input{held: true}.
    for (let i = 1; i <= 80; i += 1) {
      connection.resize(100 + i, 30 + (i % 5));
      connection.setFlowControl(i % 2 === 1);
    }
    connection.setFlowControl(false);
    connection.acknowledge(4096);
    expect(ws.sent).toEqual([]);

    // replay_end transitions to live; resize/flow still wait for 1.0 input{held: true}.
    ws.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    expect(statuses).toEqual(["connecting", "live"]);
    expect(ws.sent).toEqual([]);

    // 1.0 server grants input{held: true} -> flushes ONLY the latest size (flow matches default false).
    ws.receive(JSON.stringify({ type: "input", held: true }));
    expect(ws.sent).toEqual([JSON.stringify({ type: "resize", cols: 180, rows: 30 })]);

    // Reconnect case: zero pre-input frames across rapid changes, then flushes final size + flow:true once held:true arrives.
    ws.triggerClose(1006);
    await vi.waitFor(() => expect(conn.sockets).toHaveLength(2), { timeout: 2_000 });
    const ws2 = conn.sockets[1]!.socket;
    expect(ws2.sent).toEqual([]);
    connection.resize(120, 40);
    connection.resize(180, 30);
    connection.setFlowControl(true);
    expect(ws2.sent).toEqual([]);
    ws2.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    expect(ws2.sent).toEqual([]);
    ws2.receive(JSON.stringify({ type: "input", held: true }));
    expect(ws2.sent).toEqual([
      JSON.stringify({ type: "resize", cols: 180, rows: 30 }),
      JSON.stringify({ type: "flow", enabled: true }),
    ]);

    connection.dispose();
  });

  it("auto-recovers from a single transient 1008 without live/connecting flicker, and backs off + reports failure on repeated 1008", async () => {
    vi.useFakeTimers();
    const conn = createFakeServerConnection({
      onSocket: () => ({ socket: createFakeSocket(), grant: { role: "control" } }),
    });
    const terminal = new FakeTerminal();
    const statuses: Array<{ readonly kind: TerminalConnectionStatus; readonly code?: string }> = [];

    const connection = createTerminalConnection({
      ticketFields: { cli: "claude" },
      terminal,
      onStatus: (kind, code) => statuses.push({ kind, ...(code === undefined ? {} : { code }) }),
      openSocket: (kind, fields) => conn.socket(kind, fields),
    });
    connection.resize(100, 30);
    connection.start();

    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    };

    // Part 1: single transient 1008 -> automatic recovery in 250ms, NO "live" flicker and NO "failed" notice.
    await flushMicrotasks();
    expect(conn.sockets).toHaveLength(1);
    conn.sockets[0]!.socket.triggerClose(1008, "terminal_buffer_overflow");
    await flushMicrotasks();
    expect(statuses).toEqual([{ kind: "connecting" }]);

    await vi.advanceTimersByTimeAsync(249);
    expect(conn.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(conn.sockets).toHaveLength(2);
    conn.sockets[1]!.socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    expect(statuses).toEqual([{ kind: "connecting" }, { kind: "live" }]);

    // Drop the live socket (1006) -> reconnects cleanly in 250ms with fresh failure budget.
    statuses.length = 0;
    conn.sockets[1]!.socket.triggerClose(1006);
    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();
    expect(conn.sockets).toHaveLength(3);
    expect(statuses).toEqual([{ kind: "connecting" }]);

    // Part 2: repeated 1008 (3 consecutive failures) -> exponential backoff (500ms -> 1000ms -> 2000ms),
    // "failed" reported at threshold (2) through describeTerminalFailure, ZERO "live" emissions during loop.
    conn.sockets[2]!.socket.triggerClose(1008, "terminal_buffer_overflow");
    await flushMicrotasks();
    expect(statuses).toEqual([{ kind: "connecting" }]);

    // 1st failure waits 500ms (250ms already advanced after 1006).
    await vi.advanceTimersByTimeAsync(499);
    expect(conn.sockets).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(conn.sockets).toHaveLength(4);

    // 2nd consecutive 1008 hits FAILURE_REPORT_THRESHOLD -> emits "failed" with terminal_buffer_overflow.
    conn.sockets[3]!.socket.triggerClose(1008, "terminal_buffer_overflow");
    await flushMicrotasks();
    expect(statuses).toEqual([
      { kind: "connecting" },
      { kind: "failed", code: "terminal_buffer_overflow" },
    ]);
    const notice = describeTerminalFailure("terminal_buffer_overflow", getT("ko"));
    expect(notice.diagnostic).toBe("terminal_buffer_overflow");

    // 2nd failure waits 1000ms.
    await vi.advanceTimersByTimeAsync(999);
    expect(conn.sockets).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(conn.sockets).toHaveLength(5);

    // 3rd consecutive 1008 waits 2000ms; still ZERO "live" or "connecting" flicker.
    conn.sockets[4]!.socket.triggerClose(1008, "terminal_buffer_overflow");
    await flushMicrotasks();
    expect(statuses.some((s) => s.kind === "live")).toBe(false);
    expect(statuses.filter((s) => s.kind === "connecting")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(conn.sockets).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(conn.sockets).toHaveLength(6);

    // Attempt #6 succeeds (replay_end) -> transitions to "live" and resets failure counter + backoff.
    conn.sockets[5]!.socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
    expect(statuses[statuses.length - 1]).toEqual({ kind: "live" });

    connection.dispose();
  });

  it("maps SocketOpenError refusals/unreachable/monitoring_read_only through serverSocket and waits for ServerStore reopen", async () => {
    vi.useFakeTimers();
    const monitoringNotices: Array<{ readonly connectionId: string; readonly path: string }> = [];
    let attempt = 0;
    const conn = createFakeServerConnection({
      id: "home-term",
      onSocket: () => {
        attempt += 1;
        if (attempt === 1 || attempt === 2) {
          throw createSocketOpenError("refused", "theater_not_found");
        }
        if (attempt === 3) {
          throw createSocketOpenError("unreachable", null);
        }
        return { socket: createFakeSocket(), grant: { role: "control", generation: 7 } };
      },
    });
    const screenStorage = createScreenStorage({ backend: createFakeScreenSlots().storage });
    const store = createServerStore({
      connection: conn,
      screenStorage,
      onMonitoringReadOnly: (info) => monitoringNotices.push(info),
    });
    const unbind = bindTransitionalServer(store);
    try {
      const terminal = new FakeTerminal();
      const statuses: Array<{ readonly kind: TerminalConnectionStatus; readonly code?: string }> = [];
      const connection = createTerminalConnection({
        serverStore: store,
        ticketFields: { cli: "claude", commodoreId: "c1", theaterId: "missing" },
        colorScheme: "dark",
        terminal,
        onStatus: (kind, code) => statuses.push({ kind, ...(code === undefined ? {} : { code }) }),
      });
      connection.start();

      const flush = async () => {
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      };
      // Attempt 1 refused -> below threshold, silent retry.
      await flush();
      expect(statuses).toEqual([{ kind: "connecting" }]);
      // Attempt 2 refused -> threshold reached, maps code into describeTerminalFailure.
      await vi.advanceTimersByTimeAsync(250);
      await flush();
      expect(statuses[statuses.length - 1]).toEqual({ kind: "failed", code: "theater_not_found" });
      expect(describeTerminalFailure("theater_not_found", getT("ko")).diagnostic).toBe("theater_not_found");

      // Attempt 3 unreachable (code: null) -> maps to console_unreachable.
      await vi.advanceTimersByTimeAsync(500);
      await flush();
      expect(statuses[statuses.length - 1]).toEqual({ kind: "failed", code: "console_unreachable" });
      expect(describeTerminalFailure("console_unreachable", getT("ko")).diagnostic).toBeUndefined();

      // Connection closes before attempt 4 -> ServerStore throws unavailable("closed"), pauses until reopen.
      conn.status.set("closed");
      await vi.advanceTimersByTimeAsync(1_000);
      await flush();
      expect(attempt).toBe(3);
      // Advancing timers while closed does not spam socket() calls.
      await vi.advanceTimersByTimeAsync(10_000);
      await flush();
      expect(attempt).toBe(3);

      // Reopen resumes immediately and connects attempt 4 with full Contract 7.2 fields.
      conn.status.set("open");
      await flush();
      expect(attempt).toBe(4);
      expect(conn.sockets[0]?.fields).toEqual({
        cli: "claude",
        commodoreId: "c1",
        theaterId: "missing",
        colorScheme: "dark",
      });
      conn.sockets[0]!.socket.receive(JSON.stringify({ type: "replay_end", alternateScreenActive: false }));
      expect(statuses[statuses.length - 1]).toEqual({ kind: "live" });
      connection.dispose();

      // monitoring_read_only refusal: ServerStore notifies once and terminal stops retrying immediately.
      let readOnlyCalls = 0;
      const roConn = createFakeServerConnection({
        id: "ro-term",
        onSocket: () => {
          readOnlyCalls += 1;
          throw createSocketOpenError("refused", "monitoring_read_only");
        },
      });
      const roStore = createServerStore({
        connection: roConn,
        screenStorage,
        onMonitoringReadOnly: (info) => monitoringNotices.push(info),
      });
      const unbindRo = bindTransitionalServer(roStore);
      try {
        const roStatuses: Array<{ readonly kind: TerminalConnectionStatus; readonly code?: string }> = [];
        const roTerminalConn = createTerminalConnection({
          serverStore: roStore,
          ticketFields: { cli: "claude" },
          terminal: new FakeTerminal(),
          onStatus: (kind, code) => roStatuses.push({ kind, ...(code === undefined ? {} : { code }) }),
        });
        roTerminalConn.start();
        await flush();
        await vi.advanceTimersByTimeAsync(5_000);
        await flush();
        expect(readOnlyCalls).toBe(1);
        expect(monitoringNotices).toEqual([{ connectionId: "ro-term", path: "/api/v1/standalone-cli/ticket" }]);
        expect(roStatuses).toEqual([
          { kind: "connecting" },
          { kind: "failed", code: "monitoring_read_only" },
        ]);
        roTerminalConn.dispose();
      } finally {
        unbindRo();
        roStore.dispose();
      }
    } finally {
      unbind();
      store.dispose();
    }
  });
});
