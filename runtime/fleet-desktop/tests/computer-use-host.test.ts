import type { ChildProcessByStdio, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  DESKTOP_BROWSER_OWNER_HEADER, DESKTOP_COMPUTER_USE_EVENT, DESKTOP_COMPUTER_USE_EVENTS_PATH,
  DESKTOP_COMPUTER_USE_HEARTBEAT_MS, DESKTOP_COMPUTER_USE_MAX_PROCESSES, DESKTOP_COMPUTER_USE_RELAY_PATH,
  isDesktopComputerUseRelayBody, type DesktopComputerUseRelayBody,
} from "@fleet-console/protocol/desktop";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedBrowserConnection } from "../src/browser-connection.js";
import { computerUseHelperConfiguration, createComputerUseHost } from "../src/computer-use-host.js";
import { createRecorder } from "../src/recorder.js";

// Run the real channel and recorder without an Electron renderer or access to a real window.
let encodeGate: ((frame: number) => Promise<void>) | null = null;
vi.mock("../src/record-webp.js", () => ({
  createWebpEncoder: async () => {
    let frames = 0;
    let inFlight = false;
    let disposed = false;
    return {
      async addFrame() {
        inFlight = true;
        try {
          await encodeGate?.(frames + 1);
          if (disposed) throw new Error("record_cancelled");
          frames += 1;
        } finally {
          inFlight = false;
        }
      },
      dispose() { disposed = true; },
      finish(durationMs: number, options?: { readonly allowPending?: boolean }) {
        if (disposed || (inFlight && !options?.allowPending)) throw new Error("record_encode_failed");
        return { bytes: Buffer.alloc(30), frames: Math.max(1, frames), width: 10, height: 10, durationMs };
      },
    };
  },
}));

const HOME = { key: "home", origin: "http://127.0.0.1:4679", token: "test-lock", ownerId: "test-owner", accessPath: "loopback" } satisfies ManagedBrowserConnection;
const WSL = { ...HOME, key: "wsl:ubuntu", origin: "http://127.0.0.1:4680", token: "wsl-lock", accessPath: "wsl" } satisfies ManagedBrowserConnection;
const REMOTE = { ...HOME, key: "viewer", origin: "https://remote.example:4681" };
const UNMANAGED = { ...HOME, key: "unmanaged", origin: "http://127.0.0.1:4682" };

class FakeHelper extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly kill = vi.fn(() => true);
}

function harness(overrides: { readonly status?: number; readonly onPost?: (body: DesktopComputerUseRelayBody) => Promise<Response> } = {}) {
  const channels: { id: string; origin: string; send: (body: unknown) => void; finish: () => void; heartbeat: () => void }[] = [];
  const posted: DesktopComputerUseRelayBody[] = [];
  const requests: { origin: string; token: string | null; owner: string | null; redirect: RequestInit["redirect"] }[] = [];
  const children: FakeHelper[] = [];
  const log = vi.fn();
  const launch = vi.fn((_file: string, _args: readonly string[], _options: SpawnOptions) => {
    const child = new FakeHelper();
    children.push(child);
    queueMicrotask(() => child.emit("spawn"));
    return child as unknown as ChildProcessByStdio<PassThrough, PassThrough, null>;
  });
  const host = createComputerUseHost({
    platform: "win32", hostLabel: () => "test-windows", log, spawn: launch,
    helper: computerUseHelperConfiguration({
      Path: "C:/sidecar/bin;C:/Windows/System32", APPDATA: "C:/user/AppData/Roaming", SystemRoot: "C:/Windows",
      GH_TOKEN: "user-test-token", NODE_OPTIONS: "ignored", ELECTRON_RUN_AS_NODE: "ignored",
      FLEET_CONSOLE_OWNER_ID: "ignored", fleet_console_lock_token: "ignored", FLEET_CONSOLE_LOCK_FILE: "ignored",
      FLEET_MOD_TOKEN: "ignored", FLEET_COMPACT_HOOK_TOKEN: "ignored",
      FLEET_COMPUTER_USE_HELPER: process.execPath, FLEET_COMPUTER_USE_PLATFORM_VERSION: "1", FLEET_COMPUTER_USE_FAULT: "ignored",
    }, false),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      requests.push({ origin: url.origin, token: headers.get("Authorization"), owner: headers.get(DESKTOP_BROWSER_OWNER_HEADER), redirect: init?.redirect });
      if (url.pathname === DESKTOP_COMPUTER_USE_RELAY_PATH) {
        const parsed: unknown = JSON.parse(String(init?.body));
        if (!isDesktopComputerUseRelayBody(parsed)) throw new Error("invalid relay body");
        posted.push(parsed);
        return overrides.onPost?.(parsed) ?? new Response(null, { status: 204 });
      }
      expect(url.pathname).toBe(DESKTOP_COMPUTER_USE_EVENTS_PATH);
      if (overrides.status) return new Response(null, { status: overrides.status });
      const id = url.searchParams.get("channel")!;
      const stream = new ReadableStream<Uint8Array>({ start(controller) {
        const write = (text: string) => controller.enqueue(new TextEncoder().encode(text));
        channels.push({ id, origin: url.origin, send: (body) => {
          write(`event: ${DESKTOP_COMPUTER_USE_EVENT}\r\ndata: ${JSON.stringify(body)}\r\n\r`);
          write("\n");
        }, finish: () => controller.close(), heartbeat: () => write(": keepalive\n\n") });
      } });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    },
  });
  return { host, channels, requests, posted, children, launch, log, events: () => posted.flatMap((body) => "events" in body ? body.events : []) };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  encodeGate = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Desktop-owned computer use", () => {
  it("takes fault injection only from the Desktop process in development", () => {
    vi.stubEnv("FLEET_COMPUTER_USE_FAULT", "self_check");
    const serviceEnv = { FLEET_COMPUTER_USE_FAULT: "hang" };
    expect(computerUseHelperConfiguration(serviceEnv, false).env).toEqual({});
    expect(computerUseHelperConfiguration(serviceEnv, true).env).toEqual({ FLEET_COMPUTER_USE_FAULT: "self_check" });
  });

  it("uses proved WSL and home connections, relays ordered bytes, and fixes spawn parameters", async () => {
    let completeHello!: () => void;
    let completeFirstEvent!: () => void;
    const heldHello = new Promise<Response>((resolve) => { completeHello = () => resolve(new Response(null, { status: 204 })); });
    const heldFirstEvent = new Promise<Response>((resolve) => { completeFirstEvent = () => resolve(new Response(null, { status: 204 })); });
    const h = harness({ onPost: async (body) => {
      if ("hello" in body && body.hello.accessPath === "wsl") return heldHello;
      if ("events" in body && body.events.some((event) => event.op === "spawned" && event.process === "first")) return heldFirstEvent;
      return new Response(null, { status: 204 });
    } });
    h.host.sync([HOME, WSL, REMOTE]);
    expect(h.requests.map(({ origin }) => origin)).toEqual([HOME.origin, WSL.origin]);
    expect(h.host.managesOrigin(WSL.origin)).toBe(true);
    expect(h.host.managesOrigin(REMOTE.origin)).toBe(false);
    expect(h.host.managesOrigin(UNMANAGED.origin)).toBe(false);
    const wsl = h.channels[1]!;
    wsl.send({ op: "ready", channel: wsl.id });
    await settle();
    expect(h.posted).toEqual([{ channel: wsl.id, hello: {
      relayVersion: 1, recording: true, platform: "win32", osRelease: expect.any(String), hostLabel: "test-windows", accessPath: "wsl",
      helper: { available: true, platformVersion: 1 },
    } }]);
    wsl.send({ op: "spawn", process: "invalid", mode: "--not-a-mode" });
    wsl.send({ op: "spawn", process: "first", mode: "session", args: ["ignored"], env: { TEST_TOKEN: "ignored" }, command: "ignored.exe" });
    wsl.send({ op: "spawn", process: "second", mode: "platform" });
    wsl.send({ op: "spawn", process: "third", mode: "paste-lease" });
    await settle();
    expect(h.launch).not.toHaveBeenCalled();
    completeHello();
    await settle();
    expect(h.launch.mock.calls).toEqual([[], ["--platform"], ["--paste-lease"]].map((args) => [
      process.execPath, args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"], env: {
        Path: "C:/sidecar/bin;C:/Windows/System32", APPDATA: "C:/user/AppData/Roaming", SystemRoot: "C:/Windows", GH_TOKEN: "user-test-token",
      } },
    ]));
    const child = h.children[1]!;
    const stdin: Buffer[] = [];
    child.stdin.on("data", (bytes: Buffer) => stdin.push(bytes));
    const received = Buffer.from([0xff, 0x00, 0xe2, 0x80]);
    const returned = Buffer.from([0x02, 0x01, 0xff]);
    wsl.send({ op: "stdin", process: "second", data: received.toString("base64") });
    wsl.send({ op: "stdin-end", process: "second" });
    child.stdout.write(returned);
    await settle();
    child.emit("close", 7);
    expect(Buffer.concat(stdin)).toEqual(received);
    expect(child.stdin.writableEnded).toBe(true);
    expect(h.events()).toEqual([{ op: "spawned", process: "first" }]); // Later events cannot overtake the held POST.
    completeFirstEvent();
    await settle();
    expect(h.events()).toEqual([
      { op: "spawned", process: "first" }, { op: "spawned", process: "second" }, { op: "spawned", process: "third" },
      { op: "stdout", process: "second", data: returned.toString("base64") }, { op: "exit", process: "second", code: 7 },
    ]);
    expect(h.requests.filter(({ origin }) => origin === WSL.origin).every(({ token, owner, redirect }) =>
      token === "Bearer wsl-lock" && owner === "test-owner" && redirect === "error")).toBe(true);
    wsl.send({ op: "kill", process: "first" });
    await settle();
    expect(h.children[0]!.kill).toHaveBeenCalledWith("SIGKILL");
    const lease = h.children[2]!;
    const stopped = h.host.stop();
    expect(lease.stdin.destroyed).toBe(true);
    expect(lease.kill).not.toHaveBeenCalled();
    lease.emit("close", 0);
    await stopped;
  });

  it("keeps raw recording frames in one window-bound helper and tears it down when management ends", async () => {
    const h = harness();
    h.host.sync([HOME]);
    const channel = h.channels[0]!;
    channel.send({ op: "ready", channel: channel.id });
    const target = { pid: 15, windowId: 9, processStartedAt: 100 };
    const command = { op: "record", request: "r1", command: { action: "start", id: "clip" } };
    channel.send(command); // No target. Never fall back to a display.
    await settle();
    expect(h.children).toHaveLength(0);
    channel.send({ ...command, target });
    await settle();
    const child = h.children[0]!;
    const request = child.stdin.read() as Buffer;
    expect(JSON.parse(request.subarray(8).toString())).toEqual({ method: "recordWindow", version: 1, params: target });
    const answer = JSON.stringify({ version: 1, ok: true, result: { mime: "image/png", data: "cHJpdmF0ZQ==" } }) + "\n";
    child.stdout.write(answer.slice(0, 20));
    child.stdout.write(answer.slice(20));
    await settle();
    expect(h.events()).toEqual([{ op: "record", request: "r1", reply: { status: "started" } }]);
    h.host.sync([]);
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    await h.host.stop();
  });

  it("reports long capture stalls while keeping steady still-screen sampling free of capture gaps", async () => {
    vi.useRealTimers();
    const recorder = createRecorder();
    const stillFrame = Buffer.from("identical-frame");
    await recorder.run({ action: "start", id: "still" }, async () => stillFrame);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const still = await recorder.run({ action: "stop", id: "still" });
    expect(still.status).toBe("stopped");
    if (still.status === "stopped") {
      expect(still.maxCaptureGapMs).toBeLessThan(250);
      expect(still.captureGaps).toBeUndefined();
    }

    let n = 0;
    await recorder.run({ action: "start", id: "stalled" }, async () => {
      n += 1;
      if (n === 3) await new Promise((resolve) => setTimeout(resolve, 350));
      return Buffer.from(`frame-${n}`);
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stalled = await recorder.run({ action: "stop", id: "stalled" });
    expect(stalled.status).toBe("stopped");
    if (stalled.status === "stopped") {
      expect(stalled.maxCaptureGapMs).toBeGreaterThanOrEqual(300);
      expect(stalled.captureGaps).toHaveLength(1);
      expect(stalled.captureGaps?.[0]?.durationMs).toBeGreaterThanOrEqual(300);
    }
    recorder.dispose();
  });

  it("distinguishes active recording busy from full unretrieved retention slots", async () => {
    const recorder = createRecorder();
    const frame = Buffer.from("frame");
    const startAndAutoFinish = async (id: string) => {
      let releaseSecond!: () => void;
      let calls = 0;
      const capture = async () => {
        calls += 1;
        if (calls === 2) await new Promise<void>((resolve) => { releaseSecond = resolve; });
        return frame;
      };
      await recorder.run({ action: "start", id }, capture);
      return async () => {
        await vi.advanceTimersByTimeAsync(10_500);
        releaseSecond?.();
        await settle();
      };
    };

    const finish1 = await startAndAutoFinish("r1");
    await expect(recorder.run({ action: "start", id: "r2" }, async () => frame)).rejects.toThrow("record_busy_active");

    // Let three recordings reach max duration without stop so all retention slots fill.
    await finish1();
    const finish2 = await startAndAutoFinish("r2");
    await finish2();
    const finish3 = await startAndAutoFinish("r3");
    await finish3();

    await expect(recorder.run({ action: "start", id: "r4" }, async () => frame)).rejects.toThrow("record_busy_full");
    await expect(recorder.run({ action: "stop", id: "r1" })).resolves.toMatchObject({ status: "stopped" });
    await expect(recorder.run({ action: "start", id: "r4" }, async () => frame)).resolves.toEqual({ status: "started" });
    recorder.dispose();
  });

  it("preserves encoded frames as a truncated clip on mid-recording capture timeout while still failing on initial timeout or target close", async () => {
    vi.useRealTimers();
    const recorder = createRecorder();

    // Initial-frame timeout still rejects start (no frames recorded yet).
    await expect(
      recorder.run({ action: "start", id: "init-timeout" }, async () => { throw new Error("record_capture_timeout"); }),
    ).rejects.toThrow("record_capture_timeout");

    // Mid-recording capture timeout saves prior frames, marks truncation, and frees the active slot.
    let n = 0;
    await expect(
      recorder.run({ action: "start", id: "mid-timeout" }, async () => {
        n += 1;
        if (n === 3) throw new Error("record_capture_timeout");
        return Buffer.from(`frame-${n}`);
      }),
    ).resolves.toEqual({ status: "started" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(recorder.busyError?.("next")).toBeNull();
    const partial = await recorder.run({ action: "stop", id: "mid-timeout" });
    expect(partial).toMatchObject({
      status: "stopped",
      truncated: true,
      truncatedReason: "capture_timeout",
    });
    if (partial.status === "stopped") {
      expect(partial.frames).toBeGreaterThanOrEqual(2);
      expect(partial.previousSegments).toBeUndefined();
    }

    // Target close still fails and discards rather than returning a partial clip.
    let closedN = 0;
    await recorder.run({ action: "start", id: "closed" }, async () => {
      closedN += 1;
      if (closedN === 2) throw new Error("record_target_closed");
      return Buffer.from(`closed-${closedN}`);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await expect(recorder.run({ action: "stop", id: "closed" })).rejects.toThrow("record_target_closed");
    recorder.dispose();
  });

  it("salvages committed frames on watchdog timeout, resets the watchdog after startup, and distinguishes unsalvageable timeout from cancel", async () => {
    const recorder = createRecorder();

    // 1. Slow startup (6s) does not shorten the 15s post-start watchdog budget.
    let slowStartCalls = 0;
    const slowStart = recorder.run({ action: "start", id: "slow-start" }, async () => {
      slowStartCalls += 1;
      if (slowStartCalls === 1) await new Promise((resolve) => setTimeout(resolve, 6_000));
      return Buffer.from(`slow-${slowStartCalls}`);
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(slowStart).resolves.toEqual({ status: "started" });
    await vi.advanceTimersByTimeAsync(10_500);
    const full = await recorder.run({ action: "stop", id: "slow-start" });
    expect(full).toMatchObject({ status: "stopped" });
    if (full.status === "stopped") expect(full.truncated).toBeUndefined();

    // 2. When encoding is still pending past the 15s watchdog, stop saves committed frames as truncated.
    let releaseStuckEncode: (() => void) | undefined;
    encodeGate = async (frame) => {
      if (frame === 2) await new Promise<void>((resolve) => { releaseStuckEncode = resolve; });
    };
    let stuckCalls = 0;
    await expect(
      recorder.run({ action: "start", id: "slow-encode" }, async () => Buffer.from(`enc-${++stuckCalls}`)),
    ).resolves.toEqual({ status: "started" });
    await settle();
    const stopPromise = recorder.run({ action: "stop", id: "slow-encode" });
    await vi.advanceTimersByTimeAsync(15_000);
    const salvaged = await stopPromise;
    releaseStuckEncode?.();
    encodeGate = null;
    expect(salvaged).toMatchObject({ status: "stopped", truncated: true });
    if (salvaged.status === "stopped") {
      expect(salvaged.truncatedReason).toBeUndefined();
      expect(salvaged.frames).toBeGreaterThanOrEqual(1);
    }

    // 3. Startup hanging past 15s (nothing to save) rejects with record_timeout, distinct from cancel -> record_cancelled.
    const timedOutStart = recorder.run({ action: "start", id: "hang-start" }, () => new Promise<Buffer>(() => {}));
    const timedOutAssertion = expect(timedOutStart).rejects.toThrow("record_timeout");
    await vi.advanceTimersByTimeAsync(15_000);
    await timedOutAssertion;

    const cancelledStart = recorder.run({ action: "start", id: "cancel-start" }, () => new Promise<Buffer>(() => {}));
    const cancelledAssertion = expect(cancelledStart).rejects.toThrow("record_cancelled");
    await expect(recorder.run({ action: "cancel", id: "cancel-start" })).resolves.toEqual({ status: "cancelled" });
    await cancelledAssertion;
    recorder.dispose();
  });

  it("caps simultaneous helpers, kills them as the stream ends, and replaces revoked credentials", async () => {
    const h = harness();
    h.host.sync([]); // The supervisor has not proved the home Console yet.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.requests).toHaveLength(0);
    h.host.sync([HOME]);
    const first = h.channels[0]!;
    first.send({ op: "ready", channel: first.id });
    for (let i = 0; i <= DESKTOP_COMPUTER_USE_MAX_PROCESSES; i++) first.send({ op: "spawn", process: `p${i}`, mode: "session" });
    await settle();
    expect(h.children).toHaveLength(DESKTOP_COMPUTER_USE_MAX_PROCESSES);
    expect(h.events()).toContainEqual({ op: "error", process: `p${DESKTOP_COMPUTER_USE_MAX_PROCESSES}`, reason: "too_many_processes" });
    first.finish();
    await settle();
    expect(h.children.every(({ kill }) => kill.mock.calls.length === 1)).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(h.channels).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const second = h.channels[1]!;
    expect(second.id).not.toBe(first.id);
    second.send({ op: "ready", channel: second.id });
    second.send({ op: "spawn", process: "session", mode: "session" });
    await settle();
    const prior = h.children.at(-1)!;
    h.host.sync([{ ...HOME, token: "replacement-lock" }]);
    expect(prior.kill).toHaveBeenCalledWith("SIGKILL");
    expect(h.requests.at(-1)?.token).toBe("Bearer replacement-lock");
    const third = h.channels[2]!;
    third.send({ op: "ready", channel: third.id });
    third.send({ op: "spawn", process: "session", mode: "session" });
    await settle();
    const current = h.children.at(-1)!;
    h.host.sync([]);
    expect(current.kill).toHaveBeenCalledWith("SIGKILL");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.channels).toHaveLength(3);
    await h.host.stop();
  });

  it("backs off slowly on legacy 404 responses without repeatedly logging", async () => {
    const h = harness({ status: 404 });
    h.host.sync([HOME]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(h.requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.requests).toHaveLength(3);
    h.host.sync([{ ...HOME, token: "new-lock" }]);
    expect(h.requests.at(-1)?.token).toBe("Bearer new-lock");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.requests.filter(({ token }) => token === "Bearer test-lock")).toHaveLength(3);
    expect(h.log).toHaveBeenCalledTimes(1);
    await h.host.stop();
  });

  it("honors heartbeat comments, then expires a silent channel and bounds a stuck clipboard release", async () => {
    const h = harness();
    h.host.sync([HOME]);
    const stream = h.channels[0]!;
    stream.send({ op: "ready", channel: stream.id });
    stream.send({ op: "spawn", process: "one", mode: "session" });
    stream.send({ op: "spawn", process: "lease", mode: "paste-lease" });
    await settle();
    const [child, lease] = h.children as [FakeHelper, FakeHelper];
    await vi.advanceTimersByTimeAsync(2 * DESKTOP_COMPUTER_USE_HEARTBEAT_MS);
    stream.heartbeat();
    await settle();
    await vi.advanceTimersByTimeAsync(3 * DESKTOP_COMPUTER_USE_HEARTBEAT_MS - 1);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(lease.stdin.destroyed).toBe(true);
    expect(lease.kill).not.toHaveBeenCalled();
    const stopped = h.host.stop();
    await vi.advanceTimersByTimeAsync(3_000);
    await stopped;
    expect(lease.kill).toHaveBeenCalledWith("SIGKILL");
  });
});
