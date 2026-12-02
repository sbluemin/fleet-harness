import { describe, expect, it, vi } from "vitest";

import { createTerminalSessionManager } from "../../features/execution/host/terminal/session-manager.js";
import type { TerminalPtyHandle, TerminalSocket, TerminalSocketData } from "../../features/execution/host/terminal/terminal-types.js";

const DA_QUERY = "\x1b[c";
const DA_RESPONSE = "\x1b[?1;2c";
const CONTEXT = { sessionId: "session-a", cwd: "/work" } as const;

describe("session-manager terminal query replay", () => {
  it("delegates live terminal queries and answers again after detach", async () => {
    const { manager, pty } = await createHarness();
    const socket = createMockSocket();
    await manager.attach(socket, CONTEXT);

    pty.emitData(DA_QUERY);
    expect(pty.written).toEqual([]);
    expect(socket.sent.filter((frame) => frame.binary).map((frame) => frame.data.toString("utf8"))).toEqual([DA_QUERY]);

    socket.emitClose();
    pty.emitData(DA_QUERY);
    expect(pty.written).toEqual([DA_RESPONSE]);
    expect(socket.sent.filter((frame) => frame.binary).map((frame) => frame.data.toString("utf8"))).toEqual([DA_QUERY]);
    await manager.stop();
  });

  it("sends replayed binary scrollback before one text replay-end frame", async () => {
    const { manager, pty } = await createHarness();
    pty.emitData("detached-output");
    const socket = createMockSocket();

    await manager.attach(socket, CONTEXT);

    expect(socket.sent).toHaveLength(5);
    expect(socket.sent[0]).toMatchObject({ binary: false });
    expect(JSON.parse(socket.sent[0]?.data.toString("utf8") ?? "null")).toEqual({ type: "replay_state", alternateScreenActive: false, mouseProtocol: "none", mouseEncoding: "default" });
    expect(socket.sent[1]).toMatchObject({ binary: true });
    expect(socket.sent[1]?.data.toString("utf8")).toBe("detached-output");
    expect(socket.sent[2]).toMatchObject({ binary: false });
    expect(JSON.parse(socket.sent[2]?.data.toString("utf8") ?? "null")).toEqual({ type: "replay_end", alternateScreenActive: false, mouseProtocol: "none", mouseEncoding: "default" });
    expect(socket.sent[3]).toMatchObject({ binary: false });
    expect(JSON.parse(socket.sent[3]?.data.toString("utf8") ?? "null")).toEqual({ type: "input", held: true });
    expect(socket.sent[4]).toMatchObject({ binary: false });
    expect(JSON.parse(socket.sent[4]?.data.toString("utf8") ?? "null")).toEqual({ type: "grid", cols: 80, rows: 24 });
    await manager.stop();
  });

  /**
   * 흐름 제어: 화면이 파싱했다고 알리지 않은 출력이 쌓이면 PTY 읽기를 멈추고, 알림이 오면 다시 연다.
   * 멈춘 PTY를 화면이 사라진 뒤에도 둔다면 그 셸의 자식 프로세스는 아무도 보지 않는 출력에 막혀 멈춘다 —
   * 제어 소켓이 떨어지면 반드시 풀려야 한다.
   */
  it("pauses PTY reads on unacknowledged output and releases them when the control socket goes away", async () => {
    const { manager, pty } = await createHarness();
    const socket = createMockSocket();
    await manager.attach(socket, CONTEXT);
    const control = (frame: Record<string, unknown>) => socket.emitMessage(Buffer.from(JSON.stringify(frame)), false);
    const burst = "x".repeat(64 * 1024);

    control({ type: "flow", enabled: true });
    pty.emitData(burst);
    pty.emitData(burst);
    pty.emitData(burst);
    expect(pty.flow).toEqual(["pause"]);

    control({ type: "ack", bytes: 3 * burst.length });
    expect(pty.flow).toEqual(["pause", "resume"]);

    pty.emitData(burst);
    pty.emitData(burst);
    pty.emitData(burst);
    expect(pty.flow).toEqual(["pause", "resume", "pause"]);
    socket.emitClose();
    expect(pty.flow).toEqual(["pause", "resume", "pause", "resume"]);
    await manager.stop();
  });

  it("writes client binary input to the PTY without UTF-8 replacement", async () => {
    const { manager, pty } = await createHarness();
    const socket = createMockSocket();
    await manager.attach(socket, CONTEXT);
    const report = Buffer.from([0x1b, 0x5b, 0x4d, 0x80, 0xff, 0x00]);

    socket.emitMessage(report, true);

    expect(pty.written).toHaveLength(1);
    expect(Buffer.isBuffer(pty.written[0])).toBe(true);
    expect([...pty.written[0] as Buffer]).toEqual([...report]);
    await manager.stop();
  });

  it("transfers input right only on take_input, drops non-holder input/resize/flow, answers queries when unheld, and keeps viewers read-only", async () => {
    const { manager, pty } = await createHarness();
    const socketA = createMockSocket();
    const socketB = createMockSocket();
    const viewer = createMockSocket();
    const textFrames = (socket: MockSocket) => socket.sent.filter((frame) => !frame.binary).map((frame) => JSON.parse(frame.data.toString("utf8")));
    const binaryFrames = (socket: MockSocket) => socket.sent.filter((frame) => frame.binary).map((frame) => frame.data.toString("utf8"));
    const sendControl = (socket: MockSocket, frame: Record<string, unknown>) => socket.emitMessage(Buffer.from(JSON.stringify(frame)), false);

    // 1. 첫 control 소켓 A는 즉시 입력권(held: true)을 얻고, 두 번째 control B와 viewer V는 A를 끊지 않고 held: false로 붙는다.
    await manager.attach(socketA, CONTEXT);
    await manager.attach(socketB, CONTEXT);
    expect(manager.attachViewer(viewer, CONTEXT.sessionId)).toBe(true);
    expect(socketA.closed).toEqual([]);
    expect(textFrames(socketA).slice(-2)).toEqual([{ type: "input", held: true }, { type: "grid", cols: 80, rows: 24 }]);
    expect(textFrames(socketB).slice(-2)).toEqual([{ type: "input", held: false }, { type: "grid", cols: 80, rows: 24 }]);
    expect(textFrames(viewer).slice(-2)).toEqual([{ type: "input", held: false }, { type: "grid", cols: 80, rows: 24 }]);

    pty.emitData("broadcast");
    expect(binaryFrames(socketA)).toEqual(["broadcast"]);
    expect(binaryFrames(socketB)).toEqual(["broadcast"]);
    expect(binaryFrames(viewer)).toEqual(["broadcast"]);

    // 2. 비홀더 B의 바이너리 입력(자동 터미널 응답 포함)·resize·flow·ack는 입력권을 옮기지 않고 전부 폐기된다.
    const resizesBefore = pty.resizes.length;
    socketB.emitMessage(Buffer.from("\x1b[?1;2c", "utf8"), true);
    sendControl(socketB, { type: "resize", cols: 99, rows: 33 });
    sendControl(socketB, { type: "flow", enabled: true });
    sendControl(socketB, { type: "ack", bytes: 10 });
    expect(pty.written).toEqual([]);
    expect(pty.resizes).toHaveLength(resizesBefore);
    expect(textFrames(socketA).filter((frame) => frame.type === "input")).toEqual([{ type: "input", held: true }]);

    // 홀더 A의 resize만 PTY에 적용되고 A·B·V 전체에 grid가 브로드캐스트된다.
    sendControl(socketA, { type: "resize", cols: 100, rows: 30 });
    expect(pty.resizes.at(-1)).toEqual({ cols: 100, rows: 30 });
    expect(textFrames(socketA).at(-1)).toEqual({ type: "grid", cols: 100, rows: 30 });
    expect(textFrames(socketB).at(-1)).toEqual({ type: "grid", cols: 100, rows: 30 });
    expect(textFrames(viewer).at(-1)).toEqual({ type: "grid", cols: 100, rows: 30 });

    // 3. A가 흐름 제어로 PTY를 멈춘 상태에서 B가 take_input 직후 held: true 왕복을 기다리지 않고 바이너리를 보내면
    //    흐름 제어가 풀리고, A→false / B→true가 송신되며, 직후 바이너리가 FIFO 순서대로 PTY에 기록된다.
    sendControl(socketA, { type: "flow", enabled: true });
    const burst = "x".repeat(64 * 1024);
    pty.emitData(burst);
    pty.emitData(burst);
    pty.emitData(burst);
    expect(pty.flow).toEqual(["pause"]);

    sendControl(socketB, { type: "take_input" });
    socketB.emitMessage(Buffer.from("한", "utf8"), true);
    socketB.emitMessage(Buffer.from("글", "utf8"), true);
    expect(pty.flow).toEqual(["pause", "resume"]);
    expect(textFrames(socketA).at(-1)).toEqual({ type: "input", held: false });
    expect(textFrames(socketB).at(-1)).toEqual({ type: "input", held: true });
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["한", "글"]);

    // 이전 홀더 A의 지연 바이너리·resize는 폐기되고, 새 홀더 B의 resize만 적용된다.
    socketA.emitMessage(Buffer.from("late-a", "utf8"), true);
    sendControl(socketA, { type: "resize", cols: 90, rows: 25 });
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["한", "글"]);
    expect(pty.resizes.at(-1)).toEqual({ cols: 100, rows: 30 });

    sendControl(socketB, { type: "resize", cols: 120, rows: 40 });
    expect(pty.resizes.at(-1)).toEqual({ cols: 120, rows: 40 });
    expect(textFrames(socketA).at(-1)).toEqual({ type: "grid", cols: 120, rows: 40 });
    expect(textFrames(socketB).at(-1)).toEqual({ type: "grid", cols: 120, rows: 40 });
    expect(textFrames(viewer).at(-1)).toEqual({ type: "grid", cols: 120, rows: 40 });

    // 4. 현재 홀더 B의 중복 take_input은 무해한 no-op이다.
    const aSentBeforeDup = socketA.sent.length;
    const bSentBeforeDup = socketB.sent.length;
    sendControl(socketB, { type: "take_input" });
    expect(socketA.sent).toHaveLength(aSentBeforeDup);
    expect(socketB.sent).toHaveLength(bSentBeforeDup);

    // 5. 홀더 B가 끊어져도 A는 자동 승격되지 않으며, 홀더 부재 동안 A의 바이너리는 버려지고
    //    PTY의 DA 질의는 서버가 대신 응답한다. 이후 A가 take_input을 보내면 비로소 입력권을 얻는다.
    socketB.emitClose();
    expect(textFrames(socketA).at(-1)).toEqual({ type: "grid", cols: 120, rows: 40 });
    socketA.emitMessage(Buffer.from("stale-auto-reply", "utf8"), true);
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["한", "글"]);

    pty.emitData(DA_QUERY);
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["한", "글", DA_RESPONSE]);

    sendControl(socketA, { type: "take_input" });
    expect(textFrames(socketA).at(-1)).toEqual({ type: "input", held: true });
    socketA.emitMessage(Buffer.from("ok", "utf8"), true);
    pty.emitData(DA_QUERY);
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["한", "글", DA_RESPONSE, "ok"]);

    // 6. viewer 소켓은 take_input·바이너리·resize를 보내도 전부 무시된다.
    sendControl(viewer, { type: "take_input" });
    viewer.emitMessage(Buffer.from("viewer-key", "utf8"), true);
    sendControl(viewer, { type: "resize", cols: 60, rows: 20 });
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["한", "글", DA_RESPONSE, "ok"]);
    expect(pty.resizes.at(-1)).toEqual({ cols: 120, rows: 40 });
    expect(textFrames(socketA).at(-1)).toEqual({ type: "input", held: true });

    // 세션 종료 시 모든 control·viewer 소켓이 4001 terminal_closed로 닫힌다.
    expect(manager.terminate(CONTEXT.sessionId)).toBe(true);
    expect(socketA.closed).toEqual([{ code: 4001, reason: "terminal_closed" }]);
    expect(viewer.closed).toEqual([{ code: 4001, reason: "terminal_closed" }]);
    await manager.stop();
  });

  it("buffers control frames arriving while attach is awaiting session launch and drains them in FIFO order after input/grid (with bounded overflow protection)", async () => {
    // 1. 기동 대기 중 도착한 프레임은 replay_state → replay_end → input → grid 뒤에 FIFO 순서로 처리된다.
    const launchGate = createDeferred<void>();
    const pty = createMockPty();
    const manager = createTerminalSessionManager({
      launch: async (cwd) => {
        await launchGate.promise;
        return { bin: "mock", args: [], cwd: cwd ?? "/", env: {} };
      },
      startShell: () => pty,
    });
    const textFrames = (socket: MockSocket) => socket.sent.filter((frame) => !frame.binary).map((frame) => JSON.parse(frame.data.toString("utf8")));

    const socketA = createMockSocket();
    const attachA = manager.attach(socketA, CONTEXT);
    socketA.emitMessage(Buffer.from(JSON.stringify({ type: "resize", cols: 110, rows: 35 })), false);
    socketA.emitMessage(Buffer.from("first", "utf8"), true);
    socketA.emitMessage(Buffer.from("second", "utf8"), true);
    launchGate.resolve();
    await attachA;

    expect(textFrames(socketA)).toEqual([
      { type: "replay_state", alternateScreenActive: false, mouseProtocol: "none", mouseEncoding: "default" },
      { type: "replay_end", alternateScreenActive: false, mouseProtocol: "none", mouseEncoding: "default" },
      { type: "input", held: true },
      { type: "grid", cols: 80, rows: 24 },
      { type: "grid", cols: 110, rows: 35 },
    ]);
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["first", "second"]);

    // 이미 살아 있는 세션에 두 번째 소켓 B가 붙는 마이크로태스크 사이 도착한 take_input + 즉시 입력도 순서대로 처리된다.
    const socketB = createMockSocket();
    const attachB = manager.attach(socketB, CONTEXT);
    socketB.emitMessage(Buffer.from(JSON.stringify({ type: "take_input" })), false);
    socketB.emitMessage(Buffer.from("한", "utf8"), true);
    socketB.emitMessage(Buffer.from("글", "utf8"), true);
    await attachB;

    expect(textFrames(socketB)).toEqual([
      { type: "replay_state", alternateScreenActive: false, mouseProtocol: "none", mouseEncoding: "default" },
      { type: "replay_end", alternateScreenActive: false, mouseProtocol: "none", mouseEncoding: "default" },
      { type: "input", held: false },
      { type: "grid", cols: 110, rows: 35 },
      { type: "input", held: true },
    ]);
    expect(textFrames(socketA).at(-1)).toEqual({ type: "input", held: false });
    expect(pty.written.map((chunk) => chunk.toString("utf8"))).toEqual(["first", "second", "한", "글"]);

    // 2. 프레임 수 상한(64) 초과 시 1008 terminal_buffer_overflow로 닫고 세션을 오염시키지 않는다.
    const frameCapGate = createDeferred<void>();
    const frameCapPty = createMockPty();
    const frameCapManager = createTerminalSessionManager({
      launch: async (cwd) => {
        await frameCapGate.promise;
        return { bin: "mock", args: [], cwd: cwd ?? "/", env: {} };
      },
      startShell: () => frameCapPty,
    });
    const floodByCount = createMockSocket();
    const countAttach = frameCapManager.attach(floodByCount, CONTEXT);
    for (let i = 0; i < 64; i += 1) floodByCount.emitMessage(Buffer.from("a", "utf8"), true);
    expect(floodByCount.closed).toEqual([]);
    floodByCount.emitMessage(Buffer.from("b", "utf8"), true);
    expect(floodByCount.closed).toEqual([{ code: 1008, reason: "terminal_buffer_overflow" }]);
    frameCapGate.resolve();
    await countAttach;
    expect(floodByCount.sent).toEqual([]);
    expect(frameCapPty.written).toEqual([]);

    // 3. 누적 바이트 상한(64 KiB) 초과 시에도 1008 terminal_buffer_overflow로 닫고 세션을 오염시키지 않는다.
    const byteCapGate = createDeferred<void>();
    const byteCapPty = createMockPty();
    const byteCapManager = createTerminalSessionManager({
      launch: async (cwd) => {
        await byteCapGate.promise;
        return { bin: "mock", args: [], cwd: cwd ?? "/", env: {} };
      },
      startShell: () => byteCapPty,
    });
    const floodByBytes = createMockSocket();
    const byteAttach = byteCapManager.attach(floodByBytes, CONTEXT);
    floodByBytes.emitMessage(Buffer.alloc(32 * 1024, 0x61), true);
    floodByBytes.emitMessage(Buffer.alloc(32 * 1024, 0x62), true);
    expect(floodByBytes.closed).toEqual([]);
    floodByBytes.emitMessage(Buffer.from("x", "utf8"), true);
    expect(floodByBytes.closed).toEqual([{ code: 1008, reason: "terminal_buffer_overflow" }]);
    byteCapGate.resolve();
    await byteAttach;
    expect(floodByBytes.sent).toEqual([]);
    expect(byteCapPty.written).toEqual([]);

    await manager.stop();
    await frameCapManager.stop();
    await byteCapManager.stop();
  });

  it("assigns monotonic generation from startup clock per spawned PTY", async () => {
    const manager = createTerminalSessionManager({
      initialGeneration: 1_700_000_000_000,
      launch: async (cwd) => ({ bin: "mock", args: [], cwd: cwd ?? "/", env: {} }),
      startShell: () => createMockPty(),
    });

    expect(manager.getSessionGeneration("session-a")).toBeNull();
    await manager.createSession({ sessionId: "session-a", cwd: "/work" });
    expect(manager.getSessionGeneration("session-a")).toBe(1_700_000_000_000);

    expect(manager.terminate("session-a")).toBe(true);
    expect(manager.getSessionGeneration("session-a")).toBeNull();

    await manager.createSession({ sessionId: "session-a", cwd: "/work" });
    expect(manager.getSessionGeneration("session-a")).toBe(1_700_000_000_001);

    await manager.createSession({ sessionId: "session-b", cwd: "/work" });
    expect(manager.getSessionGeneration("session-b")).toBe(1_700_000_000_002);

    await manager.stop();
  });

  it("closes orphaned sockets with 4001 when a session disappears during attach or attachViewer without writing to the PTY", async () => {
    // 1. attach가 기동을 기다리는(마이크로태스크 대기) 동안 PTY가 종료되면 소켓을 4001로 닫고 버퍼 입력을 쓰지 않는다.
    const { manager: m1, pty: pty1 } = await createHarness();
    const orphanWait = createMockSocket();
    const waitAttach = m1.attach(orphanWait, CONTEXT);
    orphanWait.emitMessage(Buffer.from("must-not-write", "utf8"), true);
    pty1.emitExit();
    await waitAttach;
    expect(orphanWait.closed).toEqual([{ code: 4001, reason: "terminal_closed" }]);
    expect(orphanWait.sent).toEqual([]);
    expect(pty1.written).toEqual([]);

    // 이미 넘침(1008)으로 닫힌 소켓이나 이미 닫힌 소켓에는 세션이 사라져도 4001을 중복 전송하지 않는다.
    const { manager: m1b, pty: pty1b } = await createHarness();
    const overflowSocket = createMockSocket();
    const alreadyClosedSocket = createMockSocket();
    const overflowAttach = m1b.attach(overflowSocket, CONTEXT);
    const closedAttach = m1b.attach(alreadyClosedSocket, CONTEXT);
    for (let i = 0; i <= 64; i += 1) overflowSocket.emitMessage(Buffer.from("x", "utf8"), true);
    alreadyClosedSocket.emitClose();
    pty1b.emitExit();
    await Promise.all([overflowAttach, closedAttach]);
    expect(overflowSocket.closed).toEqual([{ code: 1008, reason: "terminal_buffer_overflow" }]);
    expect(alreadyClosedSocket.closed).toEqual([]);
    expect(pty1b.written).toEqual([]);

    // 2. attach가 재생 프레임을 보내는 동안 세션이 사라지면 controls에 들어가지 못한 소켓을 4001로 닫고 버퍼를 쓰지 않는다.
    const { manager: m2, pty: pty2 } = await createHarness();
    let terminatedDuringReplay = false;
    const orphanReplay = createMockSocket({
      onSend: () => {
        if (terminatedDuringReplay) return;
        terminatedDuringReplay = true;
        m2.terminate(CONTEXT.sessionId);
      },
    });
    const replayAttach = m2.attach(orphanReplay, CONTEXT);
    orphanReplay.emitMessage(Buffer.from("must-not-write-replay", "utf8"), true);
    await replayAttach;
    expect(orphanReplay.closed).toEqual([{ code: 4001, reason: "terminal_closed" }]);
    expect(pty2.written).toEqual([]);

    // 3. attachViewer가 재생을 보내는 동안 세션이 사라져 viewers에 들어가지 못한 소켓도 4001로 닫는다.
    const { manager: m3 } = await createHarness();
    let terminatedDuringViewerReplay = false;
    const orphanViewer = createMockSocket({
      onSend: () => {
        if (terminatedDuringViewerReplay) return;
        terminatedDuringViewerReplay = true;
        m3.terminate(CONTEXT.sessionId);
      },
    });
    expect(m3.attachViewer(orphanViewer, CONTEXT.sessionId)).toBe(true);
    expect(orphanViewer.closed).toEqual([{ code: 4001, reason: "terminal_closed" }]);

    await Promise.all([m1.stop(), m1b.stop(), m2.stop(), m3.stop()]);
  });

});

interface MockPty extends TerminalPtyHandle {
  readonly flow: Array<"pause" | "resume">;
  readonly written: Array<string | Buffer>;
  readonly resizes: Array<{ readonly cols: number; readonly rows: number }>;
  emitData(data: string): void;
  emitExit(): void;
}

interface SentFrame {
  readonly data: Buffer;
  readonly binary: boolean;
}

interface MockSocket extends TerminalSocket {
  readonly sent: SentFrame[];
  readonly closed: Array<{ readonly code?: number; readonly reason?: string }>;
  emitMessage(data: TerminalSocketData, isBinary: boolean): void;
  emitClose(): void;
}

async function createHarness(options: { readonly scrollbackLimit?: number } = {}): Promise<{ readonly manager: ReturnType<typeof createTerminalSessionManager>; readonly pty: MockPty }> {
  const pty = createMockPty();
  const manager = createTerminalSessionManager({
    launch: async (cwd) => ({ bin: "mock", args: [], cwd: cwd ?? "/", env: {} }),
    startShell: () => pty,
    ...options,
  });
  await manager.createSession(CONTEXT);
  return { manager, pty };
}

function createMockPty(): MockPty {
  const dataListeners: Array<(data: string) => void> = [];
  const exitListeners: Array<() => void> = [];
  return {
    written: [],
    flow: [],
    resizes: [],
    pause() {
      this.flow.push("pause");
    },
    resume() {
      this.flow.push("resume");
    },
    emitData(data) {
      for (const listener of dataListeners) listener(data);
    },
    emitExit() {
      for (const listener of [...exitListeners]) listener();
    },
    onData(callback) {
      dataListeners.push(callback);
      return { dispose: () => removeListener(dataListeners, callback) };
    },
    onExit(callback) {
      exitListeners.push(callback);
      return { dispose: () => removeListener(exitListeners, callback) };
    },
    write(data) {
      this.written.push(data);
    },
    resize(cols, rows) {
      this.resizes.push({ cols, rows });
    },
    kill() {},
  };
}

function createMockSocket(options: { readonly onSend?: () => void } = {}): MockSocket {
  const messageListeners: Array<(data: TerminalSocketData, isBinary: boolean) => void> = [];
  const closeListeners: Array<() => void> = [];
  return {
    readyState: 1,
    sent: [],
    closed: [],
    send(data, sendOptions) {
      this.sent.push({ data: Buffer.from(data), binary: sendOptions.binary });
      options.onSend?.();
    },
    close(code, reason) {
      this.closed.push({ code, reason });
      (this as { readyState: number }).readyState = 3;
    },
    on(_event: "message", listener: (data: TerminalSocketData, isBinary: boolean) => void) {
      messageListeners.push(listener);
    },
    once(_event: "close", listener: () => void) {
      closeListeners.push(listener);
    },
    emitMessage(data, isBinary) {
      for (const listener of messageListeners) listener(data, isBinary);
    },
    emitClose() {
      (this as { readyState: number }).readyState = 3;
      for (const listener of closeListeners) listener();
    },
  };
}

function createDeferred<T>(): { readonly promise: Promise<T>; resolve(value: T | PromiseLike<T>): void } {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

function removeListener<T>(listeners: T[], listener: T): void {
  const index = listeners.indexOf(listener);
  if (index >= 0) listeners.splice(index, 1);
}
