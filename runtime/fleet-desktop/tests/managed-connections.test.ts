import type { ChildProcessByStdio, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { DESKTOP_COMPUTER_USE_EVENT, DESKTOP_COMPUTER_USE_EVENTS_PATH, DESKTOP_COMPUTER_USE_RELAY_PATH } from "@fleet-console/protocol/desktop";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ManagedBrowserConnection } from "../src/browser-connection.js";
import { createManagedBrowserHost, type ManagedBrowserDisplay } from "../src/browser-host.js";
import type { DesktopBrowserViews } from "../src/browser-views.js";
import { computerUseHelperConfiguration, createComputerUseHost } from "../src/computer-use-host.js";
import { createManagedConnections, MANAGED_PROOF_GRACE_MS, type ManagedLookupEntry, type ManagedLookupResult } from "../src/managed-connections.js";

const HOME = { key: "home", origin: "http://127.0.0.1:4679", token: "home-lock", ownerId: "test-owner", accessPath: "loopback" } satisfies ManagedBrowserConnection;
const WSL = { key: "wsl:one", origin: "http://127.0.0.1:4680", token: "wsl-lock", ownerId: "test-owner", accessPath: "wsl" } satisfies ManagedBrowserConnection;
const OTHER_WSL = { ...WSL, key: "wsl:two", origin: "http://127.0.0.1:4681", token: "other-lock" } satisfies ManagedBrowserConnection;

const proven = (connection: ManagedBrowserConnection): ManagedLookupEntry => ({ kind: "proven", connection });
const unverified = (key: string, token: string | null): ManagedLookupEntry => ({ kind: "unverified", key, token });
const home = (entries: ManagedLookupResult["entries"]): ManagedLookupResult => ({ owns: (key) => key === "home", entries });
const wsl = (entries: ManagedLookupResult["entries"]): ManagedLookupResult => ({ owns: (key) => key.startsWith("wsl:"), entries });

describe("managed connections", () => {
  it("keeps a connection only through lookups that could not judge it, and only on a fresh enough proof", () => {
    let now = 0;
    const managed = createManagedConnections({ now: () => now });
    expect(managed.settle([home([proven(HOME)]), wsl([proven(WSL), proven(OTHER_WSL)])]).connections).toEqual([HOME, WSL, OTHER_WSL]);

    // `wsl.exe` could not list: every WSL connection stands on its last proof, and the home Console is judged on its own.
    now = 15_000;
    expect(managed.settle([home([]), wsl("failed")])).toEqual({ connections: [WSL, OTHER_WSL], kept: ["wsl:one", "wsl:two"] });

    // One distribution could not be judged: only it stands on its last proof; the other was seen to end and goes now.
    now = 30_000;
    expect(managed.settle([home([]), wsl([unverified("wsl:one", "wsl-lock")])])).toEqual({ connections: [WSL], kept: ["wsl:one"] });

    // Still undecided at the edge of the grace, then past it: a proof that old no longer vouches for the Console.
    now = MANAGED_PROOF_GRACE_MS;
    expect(managed.settle([home([]), wsl([unverified("wsl:one", null)])]).connections).toEqual([WSL]);
    now = MANAGED_PROOF_GRACE_MS + 1;
    expect(managed.settle([home([]), wsl([unverified("wsl:one", null)])])).toEqual({ connections: [], kept: [] });

    // An undecided look at a Console never proved here hosts nothing.
    expect(managed.settle([home([unverified("home", "home-lock")]), wsl("failed")]).connections).toEqual([]);
  });

  it("drops a connection at once when its lock now carries another token, and takes a fresh proof as it comes", () => {
    let now = 0;
    const managed = createManagedConnections({ now: () => now });
    managed.settle([home([proven(HOME)])]);
    now = 1_000;
    // Another instance's lock that could not be proved: the held token is not that Console's, so nothing is kept.
    expect(managed.settle([home([unverified("home", "a-new-lock")])]).connections).toEqual([]);
    const restarted = { ...HOME, token: "a-new-lock" };
    expect(managed.settle([home([proven(restarted)])]).connections).toEqual([restarted]);
    // A proof restarts the grace.
    now = 1_000 + MANAGED_PROOF_GRACE_MS;
    expect(managed.settle([home("failed")]).connections).toEqual([restarted]);
  });
});

class FakeHelper extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly kill = vi.fn(() => true);
}

/** The Fleet Browser host and the Computer Use host as main.ts drives them: both synced to one settled list. */
function desktop() {
  const sessions: { origin: string; stop: ReturnType<typeof vi.fn> }[] = [];
  const display = {
    apply: () => undefined, conceal: () => undefined, target: () => null, lastPage: () => null, inputLocked: () => false, refresh: () => undefined, dispose: () => undefined,
  } as unknown as ManagedBrowserDisplay;
  const browser = createManagedBrowserHost({
    display,
    createSession: (connection) => {
      const session = { origin: connection.origin, stop: vi.fn() };
      sessions.push(session);
      return { start: async () => undefined, stop: session.stop, places: () => undefined, refresh: () => undefined, relaySurface: () => undefined } as unknown as DesktopBrowserViews;
    },
  });
  const channels: { id: string; origin: string; signal: AbortSignal; send: (body: unknown) => void }[] = [];
  const helpers: FakeHelper[] = [];
  const computer = createComputerUseHost({
    platform: "win32", hostLabel: () => "test-windows", log: () => undefined,
    helper: computerUseHelperConfiguration({ FLEET_COMPUTER_USE_HELPER: process.execPath, FLEET_COMPUTER_USE_PLATFORM_VERSION: "1" }, false),
    spawn: (_file: string, _args: readonly string[], _options: SpawnOptions) => {
      const child = new FakeHelper();
      helpers.push(child);
      queueMicrotask(() => child.emit("spawn"));
      return child as unknown as ChildProcessByStdio<PassThrough, PassThrough, null>;
    },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === DESKTOP_COMPUTER_USE_RELAY_PATH) return new Response(null, { status: 204 });
      expect(url.pathname).toBe(DESKTOP_COMPUTER_USE_EVENTS_PATH);
      const stream = new ReadableStream<Uint8Array>({ start(controller) {
        channels.push({ id: url.searchParams.get("channel")!, origin: url.origin, signal: init!.signal!, send: (body) => controller.enqueue(new TextEncoder().encode(`event: ${DESKTOP_COMPUTER_USE_EVENT}\ndata: ${JSON.stringify(body)}\n\n`)) });
      } });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  let now = 0;
  const managed = createManagedConnections({ now: () => now });
  return {
    sessions, channels, helpers, computer,
    async sync(at: number, results: readonly ManagedLookupResult[]) {
      now = at;
      const { connections } = managed.settle(results);
      computer.sync(connections);
      await browser.sync(connections, null);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

describe("managed connections across both hosts", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps Fleet Browser sessions and Computer Use helpers through a failed lookup and ends them when management is seen to end", async () => {
    const host = desktop();
    await host.sync(0, [home([proven(HOME)]), wsl([proven(WSL)])]);
    expect(host.sessions.map(({ origin }) => origin)).toEqual([HOME.origin, WSL.origin]);
    expect(host.channels.map(({ origin }) => origin)).toEqual([HOME.origin, WSL.origin]);
    // A Computer Use helper is running for the WSL Console.
    const channel = host.channels[1]!;
    channel.send({ op: "ready", channel: channel.id });
    await vi.advanceTimersByTimeAsync(0);
    channel.send({ op: "spawn", process: "session", mode: "session" });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.helpers).toHaveLength(1);
    const untouched = () => {
      expect(host.sessions).toHaveLength(2);
      expect(host.sessions.every(({ stop }) => stop.mock.calls.length === 0)).toBe(true);
      expect(host.channels).toHaveLength(2);
      expect(host.channels.every(({ signal }) => !signal.aborted)).toBe(true);
      expect(host.helpers[0]!.kill).not.toHaveBeenCalled();
    };

    // ① `wsl.exe` could not list distributions.
    await host.sync(15_000, [home([proven(HOME)]), wsl("failed")]);
    untouched();
    // ② The distribution's own look got no answer from the Console's health endpoint.
    await host.sync(30_000, [home([proven(HOME)]), wsl([unverified(WSL.key, WSL.token)])]);
    untouched();

    // The Console was seen stopped: its session and helper end at once, inside the grace, and the home Console stays.
    await host.sync(31_000, [home([proven(HOME)]), wsl([])]);
    expect(host.sessions[1]!.stop).toHaveBeenCalledOnce();
    expect(host.channels[1]!.signal.aborted).toBe(true);
    expect(host.helpers[0]!.kill).toHaveBeenCalledWith("SIGKILL");
    expect(host.sessions[0]!.stop).not.toHaveBeenCalled();
    expect(host.channels[0]!.signal.aborted).toBe(false);
    expect(host.computer.managesOrigin(WSL.origin)).toBe(false);
    await host.computer.stop();
  });

  it("ends hosting once lookups have failed for longer than the grace", async () => {
    const host = desktop();
    await host.sync(0, [home([proven(HOME)]), wsl([proven(WSL)])]);
    await host.sync(MANAGED_PROOF_GRACE_MS, [home([proven(HOME)]), wsl("failed")]);
    expect(host.channels[1]!.signal.aborted).toBe(false);
    await host.sync(MANAGED_PROOF_GRACE_MS + 15_000, [home([proven(HOME)]), wsl("failed")]);
    expect(host.sessions[1]!.stop).toHaveBeenCalledOnce();
    expect(host.channels[1]!.signal.aborted).toBe(true);
    expect(host.sessions[0]!.stop).not.toHaveBeenCalled();
    await host.computer.stop();
  });
});
