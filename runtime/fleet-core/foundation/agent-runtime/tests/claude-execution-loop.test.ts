import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createClaudeExecutionEventDecoder,
  createClaudeExecutionLoop,
  createClaudeRuntimePort,
  type ClaudeExecutionEvent,
  type ClaudeExecutionLoopOptions,
  type ClaudeExecutionSettlement,
  type ClaudeExecutionTurn,
} from "../src/claude/index.js";
import type { ClaudeMessage, ClaudeRun, ClaudeSdk, ClaudeSession, ClaudeTurn } from "../src/claude/index.js";
import type { RuntimeEvent } from "../src/canonical/index.js";
import * as root from "../src/index.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("public boundary", () => {
  it("exports the loop and decoder only from the claude subpath", () => {
    expect("createClaudeExecutionLoop" in root).toBe(false);
    expect("createClaudeExecutionEventDecoder" in root).toBe(false);
  });
});

describe("execution event decoder", () => {
  it("carries the assistant API error code to the result when the result has no text", () => {
    // 2.1.329 실측: 미로그인은 assistant `error: "authentication_failed"` 뒤 결과가 원문을 싣지 않을 수 있다.
    const decoder = createClaudeExecutionEventDecoder();
    expect(decoder.decode({ type: "assistant", message: { content: [] }, error: "authentication_failed" })).toEqual([]);
    expect(decoder.decode({ type: "result", is_error: true, session_id: "child-session" })).toEqual([
      { kind: "result", isError: true, detail: "authentication_failed", source: "message", error: "authentication_failed" },
    ]);
    // 다음 턴에는 이전 assistant 오류가 따라가지 않는다.
    expect(decoder.decode({ type: "result", is_error: false, session_id: "child-session" })).toEqual([
      { kind: "result", isError: false, source: "message" },
    ]);
  });
});

describe("createClaudeExecutionLoop lifecycle", () => {
  it("is start-idempotent and concurrent-call safe, creating one SDK", async () => {
    const created = deferred<ClaudeSdk>();
    const createSdk = vi.fn(() => created.promise);
    const loop = makeLoop({ createSdk });
    const first = loop.start();
    const second = loop.start();
    expect(createSdk).toHaveBeenCalledOnce();
    created.resolve(fakeSdk());
    await Promise.all([first, second]);
    await loop.start();
    expect(createSdk).toHaveBeenCalledOnce();
    await loop.dispose();
  });
});

describe("createClaudeExecutionLoop isolation", () => {
  it("starts every child fresh even after observing a session_id", async () => {
    const sdk = fakeSdk({
      startTurn: async () => immediateRun([
        { type: "system", subtype: "init", session_id: "child-session" },
        resultMessage(),
      ]),
    });
    const loop = makeLoop({
      createSdk: async () => sdk,
    });
    await loop.start();
    await loop.run("first");
    await loop.run("second");
    expect(sdk.startTurn.mock.calls[1]?.[0]).toEqual({ model: "sonnet", prompt: "second" });
    expect(sdk.startTurn.mock.calls[0]?.[0].prompt).toBe("first");
    await loop.dispose();
  });
});

describe("createClaudeExecutionLoop cancel and dispose", () => {

  it("cancels only the active run and is safe to call repeatedly", async () => {
    const first = hangingRun();
    const second = hangingRun();
    const runs = [first, second];
    const sdk = fakeSdk({ startTurn: async () => runs.shift() ?? immediateRun([resultMessage()]) });
    const loop = makeLoop({ createSdk: async () => sdk });
    await loop.start();
    const running = loop.run("one");
    await first.started;
    loop.cancel();
    loop.cancel();
    await running;
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).not.toHaveBeenCalled();
    const later = loop.run("two");
    await second.started;
    second.close();
    await later;
    expect(second.close).toHaveBeenCalled();
    await loop.dispose();
  });

  it("closes an active turn on dispose, skips queued turns, and disposes the SDK once", async () => {
    const active = hangingRun({ throwOnClose: true });
    const startTurn = vi.fn(async (turn: ClaudeTurn) => {
      if (turn.prompt === "active") return active;
      return immediateRun([resultMessage()]);
    });
    const sdk = fakeSdk({ startTurn });
    const loop = makeLoop({ createSdk: async () => sdk });
    await loop.start();
    const first = loop.run("active");
    const queued = loop.run("queued");
    await active.started;
    await loop.dispose();
    await expect(first).resolves.toBeUndefined();
    await expect(queued).resolves.toBeUndefined();
    expect(startTurn.mock.calls.map((call) => call[0].prompt)).toEqual(["active"]);
    expect(active.close).toHaveBeenCalledOnce();
    expect(sdk.dispose).toHaveBeenCalledOnce();
    await loop.dispose();
    expect(active.close).toHaveBeenCalledOnce();
    expect(sdk.dispose).toHaveBeenCalledOnce();
  });

  it.each(["session", "resident-loop"] as const)("%s forwards background tasks between turns and bills each turn once", async (kind) => {
    const queue: ClaudeMessage[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const push = (message: ClaudeMessage) => {
      queue.push(message);
      wake?.();
      wake = null;
    };
    const fakeSession: ClaudeSession = {
      send() {},
      async interrupt() {},
      async setModel() {},
      async supportedCommands() { return []; },
      async supportedAgents() { return []; },
      async reloadSkills() { return []; },
      async applySessionSettings() {},
      async getContextUsage() { return null; },
      async stopTask() {},
      async backgroundTasks() { return false; },
      close() {
        closed = true;
        wake?.();
        wake = null;
      },
      async *[Symbol.asyncIterator]() {
        while (!closed || queue.length > 0) {
          const next = queue.shift();
          if (next) { yield next; continue; }
          await new Promise<void>((resolve) => { wake = resolve; });
        }
      },
    };
    const sdk = {
      ...fakeSdk(),
      openSession: vi.fn(async () => fakeSession),
    } as unknown as ClaudeSdk;
    const port = createClaudeRuntimePort({
      execution: kind === "session" ? { kind } : { kind, settlement: "result" },
      createSdk: async () => sdk,
      sdkOptions: {
        home: { kind: "subscription", configDir: process.cwd() },
        models: ["sonnet"],
      },
    });
    const cwd = path.join(path.parse(process.cwd()).root, "theater");
    const runtime = await port.open({ model: "sonnet", cwd });
    const received: RuntimeEvent[] = [];
    const reader = (async () => {
      for await (const event of runtime.events) received.push(event);
    })();
    try {
      await runtime.send({ id: "t1", content: "Run background job" });
      await vi.waitFor(() => expect(sdk.openSession).toHaveBeenCalledOnce());
      const id = "abcdabcd-0000-4000-a000-0123456789ab";
      push({ type: "system", subtype: "init", session_id: "../other-home" });
      push({ type: "system", subtype: "init", session_id: id, parent_tool_use_id: "subagent" });
      push({ type: "system", subtype: "init", session_id: id, cwd: "not-the-launch-cwd" });
      push({ type: "system", subtype: "task_started", task_id: "bg-1", task_type: "local_bash" });
      push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bg-1", task_type: "local_bash" }] });
      const usage = { input_tokens: 23, output_tokens: 12 };
      push({ ...resultMessage("started"), usage, total_cost_usd: 0.125 });
      await vi.waitFor(() => expect(received.some((event) => event.kind === "turn-ended")).toBe(true));

      push({ type: "system", subtype: "task_updated", task_id: "bg-1", patch: { status: "completed" } });
      push({ type: "system", subtype: "task_notification", task_id: "bg-1", status: "completed" });
      push({ type: "system", subtype: "background_tasks_changed", tasks: [] });
      await vi.waitFor(() => expect(received.filter((event) => event.kind === "tasks")).toHaveLength(2));

      await runtime.send({ id: "t2", content: "Read the result" });
      push({ ...resultMessage("done"), usage, total_cost_usd: 0.375 });
      await vi.waitFor(() => expect(received.filter((event) => event.kind === "turn-ended")
        .map((event) => event.result.usage?.costUsd)).toEqual([0.125, 0.25]));
      expect(sdk.openSession).toHaveBeenCalledOnce();
      if (kind === "session") {
        const key = process.platform === "win32" ? `${cwd[0]}--theater` : "-theater";
        expect(received.filter((event) => event.kind === "artifacts").map((event) => event.dir))
          .toEqual([path.join(process.cwd(), "projects", key, id)]);
      }
      expect(received.filter((event) => event.kind === "task" || event.kind === "tasks").map((event) =>
        event.kind === "task" ? { kind: event.kind, phase: event.phase, taskId: event.taskId } : { kind: event.kind, tasks: event.tasks },
      )).toEqual([
        { kind: "task", phase: "started", taskId: "bg-1" },
        { kind: "tasks", tasks: [expect.objectContaining({ taskId: "bg-1" })] },
        { kind: "task", phase: "ended", taskId: "bg-1" },
        { kind: "task", phase: "ended", taskId: "bg-1" },
        { kind: "tasks", tasks: [] },
      ]);
    } finally {
      await runtime.close();
      await reader;
    }
  });

  it("resident-loop rejects sends during runtime-opened turns, protects queued sends, and opens late-pickup steers", async () => {
    vi.useFakeTimers();
    const queue: ClaudeMessage[] = [];
    const sends: { readonly text: string; readonly messageId?: string }[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const push = (message: ClaudeMessage) => {
      queue.push(message);
      wake?.();
      wake = null;
    };
    const fakeSession: ClaudeSession = {
      send(input, opts) {
        sends.push({
          text: typeof input === "string" ? input : JSON.stringify(input),
          ...(opts?.messageId ? { messageId: opts.messageId } : {}),
        });
      },
      async interrupt() {},
      async setModel() {},
      async supportedCommands() { return []; },
      async supportedAgents() { return []; },
      async reloadSkills() { return []; },
      async applySessionSettings() {},
      async getContextUsage() { return null; },
      async stopTask() {},
      async backgroundTasks() { return false; },
      close() {
        closed = true;
        wake?.();
        wake = null;
      },
      async *[Symbol.asyncIterator]() {
        while (!closed || queue.length > 0) {
          const next = queue.shift();
          if (next) { yield next; continue; }
          await new Promise<void>((resolve) => { wake = resolve; });
        }
      },
    };
    const sdk = {
      ...fakeSdk(),
      openSession: vi.fn(async () => fakeSession),
    } as unknown as ClaudeSdk;
    const port = createClaudeRuntimePort({
      execution: { kind: "resident-loop", settlement: "result" },
      createSdk: async () => sdk,
      sdkOptions: {
        home: { kind: "subscription", configDir: process.cwd() },
        models: ["sonnet"],
      },
    });
    const runtime = await port.open({ model: "sonnet", cwd: process.cwd() });
    const received: RuntimeEvent[] = [];
    const reader = (async () => {
      for await (const event of runtime.events) received.push(event);
    })();
    const flush = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    };
    try {
      const id = "abcdabcd-0000-4000-a000-0123456789ab";
      await runtime.send({ id: "t1", content: "Run background job" });
      await flush();
      push(resultMessage("started"));
      await flush();

      // 1. system/init opens a runtime turn; new send() and steer() are rejected without writing to stdin.
      push({ type: "system", subtype: "init", session_id: id });
      await flush();
      const runtimeStarted = received.find((event) => event.kind === "turn-started");
      expect(runtimeStarted).toMatchObject({ kind: "turn-started", by: "runtime" });
      await expect(runtime.send({ id: "t2", content: "New directive" })).rejects.toThrow("runtime_turn_active");
      await expect(runtime.steer!({ id: "s0", content: "Nope" })).rejects.toThrow();
      expect(sends).toHaveLength(1);
      push(resultMessage("auto-done"));
      await flush();
      expect(received.find((event) => event.kind === "turn-ended" && runtimeStarted?.kind === "turn-started" && event.turnId === runtimeStarted.turnId))
        .toMatchObject({ result: { status: "success", answer: "auto-done" } });

      // 2. Pipe-race: queued primary waits while a concurrent runtime turn runs as its own formal turn.
      await runtime.send({ id: "t2", content: "New directive" });
      await flush();
      const t2MessageId = sends[1]?.messageId;
      expect(t2MessageId).toBeTruthy();
      const startedBeforeRace = received.filter((event) => event.kind === "turn-started").length;
      push({ type: "command_lifecycle", command_uuid: t2MessageId!, state: "queued" });
      push({ type: "system", subtype: "init", session_id: id });
      push(resultMessage("preempt-auto"));
      push({ type: "command_lifecycle", command_uuid: t2MessageId!, state: "started" });
      push(resultMessage("t2-done"));
      await flush();
      const raceStarts = received.filter((event) => event.kind === "turn-started");
      expect(raceStarts).toHaveLength(startedBeforeRace + 1);
      expect(received.find((event) => event.kind === "turn-ended" && event.turnId === raceStarts.at(-1)!.turnId))
        .toMatchObject({ result: { status: "success", answer: "preempt-auto" } });
      expect(received.find((event) => event.kind === "turn-ended" && event.turnId === "t2"))
        .toMatchObject({ result: { status: "success", answer: "t2-done" } });

      // 3. A3: a steer held past HELD_RESULT_MS opens a formal runtime turn when later started.
      await runtime.send({ id: "t3", content: "Hold steer" });
      await flush();
      await runtime.steer!({ id: "s1", content: "Late steer" });
      const steerMessageId = sends[3]?.messageId;
      expect(steerMessageId).toBeTruthy();
      push(resultMessage("t3-first"));
      await flush();
      expect(received.some((event) => event.kind === "turn-ended" && event.turnId === "t3")).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      await flush();
      expect(received.some((event) => event.kind === "turn-ended" && event.turnId === "t3")).toBe(true);
      const startedBeforeA3 = received.filter((event) => event.kind === "turn-started").length;
      push({ type: "command_lifecycle", command_uuid: steerMessageId!, state: "started" });
      await flush();
      const a3Started = received.filter((event) => event.kind === "turn-started");
      expect(a3Started).toHaveLength(startedBeforeA3 + 1);
      expect(a3Started.at(-1)).toMatchObject({ kind: "turn-started", by: "runtime" });
      push(resultMessage("a3-done"));
      await flush();
      expect(received.find((event) => event.kind === "turn-ended" && event.turnId === a3Started.at(-1)!.turnId))
        .toMatchObject({ result: { status: "success", answer: "a3-done" } });

      // 4. Burst: result immediately followed in the same chunk by init / idle-running-init still opens a runtime turn.
      for (const lead of ["init", "idle-running-init"] as const) {
        const startedBeforeBurst = received.filter((event) => event.kind === "turn-started").length;
        const burstId = `burst-${lead}`;
        await runtime.send({ id: burstId, content: `Burst ${lead}` });
        await flush();
        push(resultMessage("host"));
        if (lead === "idle-running-init") {
          push({ type: "system", subtype: "session_state_changed", state: "idle" });
          push({ type: "system", subtype: "session_state_changed", state: "running" });
        }
        push({ type: "system", subtype: "init", session_id: id });
        push({ type: "stream_event", event: { type: "message_start" } });
        push(textDelta("AUTO"));
        push(resultMessage("auto-burst"));
        await flush();
        const burstStarts = received.filter((event) => event.kind === "turn-started");
        expect(burstStarts).toHaveLength(startedBeforeBurst + 1);
        expect(received.find((event) => event.kind === "turn-ended" && event.turnId === burstId))
          .toMatchObject({ result: { status: "success", answer: "host" } });
        expect(received.find((event) => event.kind === "turn-ended" && event.turnId === burstStarts.at(-1)!.turnId))
          .toMatchObject({ result: { status: "success", answer: "auto-burst" } });
        expect(received.some((event) => event.kind === "text" && event.turnId === burstStarts.at(-1)!.turnId && event.text === "AUTO")).toBe(true);
      }

      // 5. Cancelling a primary turn that is queued in stdin closes the child so the stopped input cannot execute later.
      await runtime.send({ id: "t-queued-cancel", content: "Should not run after cancel" });
      await flush();
      const queuedCancelId = sends.at(-1)?.messageId;
      expect(queuedCancelId).toBeTruthy();
      push({ type: "command_lifecycle", command_uuid: queuedCancelId!, state: "queued" });
      await flush();
      await runtime.interrupt();
      await flush();
      expect(closed).toBe(true);
      expect(received.find((event) => event.kind === "turn-ended" && event.turnId === "t-queued-cancel"))
        .toMatchObject({ result: { status: "cancelled" } });
    } finally {
      await runtime.close();
      await reader;
    }
  });
});

function makeLoop(overrides: Partial<ClaudeExecutionLoopOptions> = {}) {
  const settlement: ClaudeExecutionSettlement = overrides.settlement ?? { kind: "result" };
  return createClaudeExecutionLoop({
    createSdk: overrides.createSdk ?? (async () => fakeSdk()),
    buildTurn: overrides.buildTurn ?? (() => ({ model: "sonnet" })),
    settlement,
    ...(overrides.onEvent ? { onEvent: overrides.onEvent } : {}),
  });
}

function fakeSdk(overrides: {
  startTurn?: (turn: ClaudeTurn) => Promise<ClaudeRun>;
} = {}): ClaudeSdk & {
  readonly dispose: ReturnType<typeof vi.fn>;
  readonly startTurn: ReturnType<typeof vi.fn>;
} {
  const dispose = vi.fn(async () => undefined);
  const startTurn = vi.fn(overrides.startTurn ?? (async () => immediateRun([resultMessage()])));
  return {
    configDir: "/tmp/fake",
    models: ["sonnet"],
    startTurn,
    // 실행 루프는 턴 축만 쓴다 — 세션을 부르는 순간이 있다면 그것은 계약 위반이므로 던진다.
    openSession: async () => {
      throw new Error("the execution loop must not open a session");
    },
    dispose,
  };
}

type FakeRun = ClaudeRun & { readonly close: ReturnType<typeof vi.fn> };

/**
 * 실 SDK와 같이, 앞 턴의 close() 전에는 다음 startTurn을 거부한다.
 * next() 거절만으로는 슬롯이 풀리지 않는 계약을 테스트가 그대로 재현한다.
 */
function exclusiveSdk(createRun: (turn: ClaudeTurn) => FakeRun): {
  readonly sdk: ClaudeSdk & {
    readonly dispose: ReturnType<typeof vi.fn>;
    readonly startTurn: ReturnType<typeof vi.fn>;
  };
  readonly runs: FakeRun[];
} {
  let active: FakeRun | null = null;
  const runs: FakeRun[] = [];
  const sdk = fakeSdk({
    startTurn: async (turn) => {
      if (active !== null) {
        throw new Error("A turn is already running on this instance. Await it, or create another instance.");
      }
      const run = createRun(turn);
      const innerClose = run.close;
      const close = vi.fn(() => {
        if (active === run) active = null;
        innerClose();
      });
      Object.assign(run, { close });
      active = run;
      runs.push(run);
      return run;
    },
  });
  return { sdk, runs };
}

function throwingIteratorFactory(error: unknown): FakeRun {
  const close = vi.fn();
  return {
    close,
    getContextUsage: async () => null,
    [Symbol.asyncIterator](): AsyncIterator<ClaudeMessage> {
      throw error;
    },
  };
}

function resultThenThrowOnClose(error: unknown = new Error("close failed")): FakeRun {
  const close = vi.fn(() => {
    throw error;
  });
  return {
    close,
    getContextUsage: async () => null,
    async *[Symbol.asyncIterator]() {
      yield resultMessage();
    },
  };
}

function immediateRun(
  messages: readonly ClaudeMessage[],
  iterateError?: unknown,
): ClaudeRun & { readonly close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  return {
    close,
    getContextUsage: async () => null,
    async *[Symbol.asyncIterator]() {
      for (const message of messages) yield message;
      if (iterateError !== undefined) throw iterateError;
    },
  };
}

function hangFirstNext(): ClaudeRun & {
  readonly close: ReturnType<typeof vi.fn>;
  readonly started: Promise<void>;
  releaseNext(message: ClaudeMessage): void;
} {
  const started = deferred<void>();
  const nextGate = deferred<ClaudeMessage>();
  let yielded = false;
  const close = vi.fn();
  return {
    close,
    getContextUsage: async () => null,
    started: started.promise,
    releaseNext(message) {
      nextGate.resolve(message);
    },
    [Symbol.asyncIterator]() {
      return {
        async next() {
          started.resolve();
          if (!yielded) {
            yielded = true;
            const value = await nextGate.promise;
            return { value, done: false };
          }
          return { value: undefined, done: true };
        },
        async return() {
          return { value: undefined, done: true };
        },
      };
    },
  };
}

function hangUntilReleasedThenMessages(
  messages: readonly ClaudeMessage[],
): ClaudeRun & {
  readonly close: ReturnType<typeof vi.fn>;
  readonly started: Promise<void>;
  release(): void;
} {
  const started = deferred<void>();
  const gate = deferred<void>();
  const close = vi.fn();
  return {
    close,
    getContextUsage: async () => null,
    started: started.promise,
    release() {
      gate.resolve();
    },
    async *[Symbol.asyncIterator]() {
      started.resolve();
      await gate.promise;
      for (const message of messages) yield message;
    },
  };
}

function resultThenHang(): ClaudeRun & { readonly close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  return {
    close,
    getContextUsage: async () => null,
    async *[Symbol.asyncIterator]() {
      yield resultMessage();
      // close()가 이터레이터를 끝내지 않는다. 메시지 종점 뒤에 EOF를 기다리면 run()이 멈춘다.
      await new Promise(() => undefined);
    },
  };
}

/**
 * 생성기가 아니라 수동 이터레이터. 첫 next는 result를 주고 return()은 호출 측이 풀어 주기 전에는
 * 끝나지 않는다. 생성기 return()은 yield 자리에서 바로 끝나서 약한 가짜다.
 */
function resultThenHangReturn(): ClaudeRun & {
  readonly close: ReturnType<typeof vi.fn>;
  releaseReturn(): void;
} {
  let yielded = false;
  const returnGate = deferred<void>();
  const close = vi.fn();
  return {
    close,
    getContextUsage: async () => null,
    releaseReturn() {
      returnGate.resolve();
    },
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (!yielded) {
            yielded = true;
            return { value: resultMessage(), done: false };
          }
          await new Promise(() => undefined);
          return { value: undefined, done: true };
        },
        async return() {
          await returnGate.promise;
          return { value: undefined, done: true };
        },
      };
    },
  };
}

/** close()가 next/return 어느 쪽도 풀지 않는다. 취소·폐기가 EOF를 기다리면 멈춘다. */
function neverUnblockOnClose(options: { throwFromClose?: boolean } = {}): ClaudeRun & {
  readonly close: ReturnType<typeof vi.fn>;
  readonly started: Promise<void>;
} {
  const started = deferred<void>();
  const close = vi.fn(() => {
    if (options.throwFromClose) throw new Error("close failed");
  });
  return {
    close,
    getContextUsage: async () => null,
    started: started.promise,
    [Symbol.asyncIterator]() {
      return {
        async next() {
          started.resolve();
          await new Promise(() => undefined);
          return { value: undefined, done: true };
        },
        async return() {
          await new Promise(() => undefined);
          return { value: undefined, done: true };
        },
      };
    },
  };
}

function hangPastClose(): ClaudeRun & {
  readonly close: ReturnType<typeof vi.fn>;
  readonly started: Promise<void>;
} {
  const started = deferred<void>();
  const close = vi.fn();
  return {
    close,
    getContextUsage: async () => null,
    started: started.promise,
    async *[Symbol.asyncIterator]() {
      started.resolve();
      // close()가 이터레이터를 끝내지 않는다. 워치독 종점은 EOF를 기다리면 안 된다.
      await new Promise(() => undefined);
    },
  };
}

function hangingRun(options: { throwOnClose?: boolean } = {}): ClaudeRun & {
  readonly close: ReturnType<typeof vi.fn>;
  readonly started: Promise<void>;
} {
  let closed = false;
  const gate = deferred<void>();
  const started = deferred<void>();
  const close = vi.fn(() => {
    closed = true;
    gate.resolve();
  });
  return {
    close,
    getContextUsage: async () => null,
    started: started.promise,
    async *[Symbol.asyncIterator]() {
      started.resolve();
      if (!closed) await gate.promise;
      if (options.throwOnClose) throw new Error("run closed");
    },
  };
}

function resultMessage(result?: string): ClaudeMessage {
  return {
    type: "result",
    is_error: false,
    session_id: "child-session",
    ...(result === undefined ? {} : { result }),
  };
}

function textDelta(text: string): ClaudeMessage {
  return {
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
