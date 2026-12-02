// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type { ManagedConnection } from "@fleet-console/screen/connection";
import { createMemoryDesktopBridge } from "../bridge-client.js";
import { DesktopSocketOpenError, RELAY_REQUEST_ID_HEADER } from "./connections.js";
import {
  bindDesktopWakeEvents,
  createDesktopConnectionTransport,
  DesktopTransportError,
  RELAY_ERROR_HEADER,
} from "./connection-transport.js";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeSseResponse(chunks: readonly string[], options: { readonly holdOpen?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!options.holdOpen) controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Desktop ConnectionTransport (shared createConnection seam)", () => {
  it("resolves real server 401 as Response, maps X-Fleet-Relay-Error and network failures to TransportError, and preserves AbortError", async () => {
    const fake = createMemoryDesktopBridge();
    const relayIds: string[] = [];
    const responses: Array<() => Promise<Response>> = [
      // 1) Server answered 401 with reason -> MUST resolve as Response (never rejected).
      async () => new Response(JSON.stringify({ reason: "reclaimed" }), { status: 401 }),
      // 2) Main relay refused due to pinned certificate fingerprint mismatch -> TransportError("pairing-needed").
      async () => new Response(null, { status: 502, headers: { [RELAY_ERROR_HEADER]: "pairing-needed" } }),
      // 3) Main relay unreachable -> TransportError("unreachable").
      async () => new Response(null, { status: 502, headers: { [RELAY_ERROR_HEADER]: "unreachable" } }),
      // 4) Network rejection / Response.error() -> TransportError("unreachable").
      async () => { throw new TypeError("Failed to fetch"); },
    ];

    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const relayId = new Headers(init?.headers).get(RELAY_REQUEST_ID_HEADER) ?? "";
      relayIds.push(relayId);
      const next = responses.shift();
      if (next) return next();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    });

    const handle = createDesktopConnectionTransport(
      fake.bridge,
      { id: "remote-1", kind: "remote", closed: false },
      { fetch: fetchMock },
    );

    try {
      const resp401 = await handle.transport.request("/api/v1/contract");
      expect(resp401.status).toBe(401);
      expect(await resp401.json()).toEqual({ reason: "reclaimed" });

      await expect(handle.transport.request("/api/v1/contract")).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopTransportError && err.transport === "pairing-needed" && err.relayReason === "pairing-needed";
      });

      await expect(handle.transport.request("/api/v1/contract")).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopTransportError && err.transport === "unreachable" && err.relayReason === "unreachable";
      });

      await expect(handle.transport.request("/api/v1/contract")).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopTransportError && err.transport === "unreachable";
      });

      // 5) Caller abort cancels upstream relay and propagates AbortError (NOT TransportError).
      const abort = new AbortController();
      const pending = handle.transport.request("/api/v1/slow", { signal: abort.signal });
      const abortRelayId = relayIds.at(-1)!;
      abort.abort(new DOMException("User canceled", "AbortError"));
      await expect(pending).rejects.toSatisfy((err: unknown) => {
        return !(err instanceof DesktopTransportError) && String((err as { name?: unknown })?.name) === "AbortError";
      });
      expect(fake.canceledRelayIds).toContain(abortRelayId);
    } finally {
      handle.dispose();
    }
  });

  it("sets join to null for home server and maps all four JoinOutcome variants for remote servers", async () => {
    const fake = createMemoryDesktopBridge();
    const homeHandle = createDesktopConnectionTransport(fake.bridge, { id: "home", kind: "home", closed: false });
    expect(homeHandle.transport.join).toBeNull();
    expect(homeHandle.transport.mediaUrl("/api/v1/media/1")).toBe("/s/home/api/v1/media/1");
    homeHandle.dispose();

    const remoteHandle = createDesktopConnectionTransport(fake.bridge, { id: "remote-1", kind: "remote", closed: false });
    expect(remoteHandle.transport.join).not.toBeNull();
    try {
      fake.setNextJoinOutcome({ kind: "joined", access: "monitoring" });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "joined", access: "monitoring" });

      fake.setNextJoinOutcome({ kind: "pairing-needed" });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "pairing-needed" });

      fake.setNextJoinOutcome({ kind: "ended", reason: "reclaimed" });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "ended", reason: "reclaimed" });

      fake.setNextJoinOutcome({ kind: "unreachable", retryAfterMs: 3000 });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "unreachable", retryAfterMs: 3000 });

      // The cause reaches main unchanged, so main can refuse everything but a "reopen" join while closed.
      fake.setNextJoinOutcome({ kind: "joined", access: "full" });
      await remoteHandle.transport.join!("reopen");
      const joinCalls = fake.calls.filter((call) => call.action === "connections.join");
      expect(joinCalls.at(-2)?.args).toEqual({ id: "remote-1", cause: "session-lost" });
      expect(joinCalls.at(-1)?.args).toEqual({ id: "remote-1", cause: "reopen" });
    } finally {
      remoteHandle.dispose();
    }
  });

  it("provides a single-shot non-reconnecting TransportEventStream with early onopen, single onerror, and explicit cancelRelay", async () => {
    const fake = createMemoryDesktopBridge();
    const relayIds: string[] = [];
    let mode: "open-hold" | "eof" | "relay-err" = "open-hold";

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      relayIds.push(new Headers(init?.headers).get(RELAY_REQUEST_ID_HEADER) ?? "");
      if (mode === "open-hold") return makeSseResponse(["event: tick\ndata: 1\n\n"], { holdOpen: true });
      if (mode === "eof") return makeSseResponse(["data: last\n\n"], { holdOpen: false });
      return new Response(null, { status: 502, headers: { [RELAY_ERROR_HEADER]: "unreachable" } });
    });

    const handle = createDesktopConnectionTransport(
      fake.bridge,
      { id: "home", kind: "home", closed: false },
      { fetch: fetchMock },
    );

    try {
      // 1) Open happens BEFORE onopen is attached -> delivered when assigned; close() cancels relay and suppresses further callbacks.
      const s1 = handle.transport.openEvents("/api/v1/events");
      const received: string[] = [];
      s1.on("tick", (d) => received.push(d));
      await flushMicrotasks();
      let opens = 0;
      s1.onopen = () => { opens += 1; };
      expect(opens).toBe(1);
      expect(received).toEqual(["1"]);
      s1.close();
      s1.close(); // idempotent
      expect(fake.canceledRelayIds).toContain(relayIds[0]);

      // 2) EOF fires onerror once and NEVER reconnects on its own.
      mode = "eof";
      const s2 = handle.transport.openEvents("/api/v1/events");
      let eofErrors = 0;
      s2.onerror = () => { eofErrors += 1; };
      await flushMicrotasks();
      await flushMicrotasks();
      expect(eofErrors).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(2); // no self-reconnect!
      expect(fake.canceledRelayIds).toContain(relayIds[1]);

      // 3) Relay error fires onerror once even if assigned after failure.
      mode = "relay-err";
      const s3 = handle.transport.openEvents("/api/v1/events");
      await flushMicrotasks();
      let lateErrors = 0;
      s3.onerror = () => { lateErrors += 1; };
      expect(lateErrors).toBe(1);
      expect(fake.canceledRelayIds).toContain(relayIds[2]);
    } finally {
      handle.dispose();
    }
  });

  it("maps openSocket 401 ticket to SocketOpenError(unreachable, unauthorized), buffers early frames, and persists only closedFlag.set(true)", async () => {
    const fake = createMemoryDesktopBridge();
    const handle = createDesktopConnectionTransport(
      fake.bridge,
      { id: "remote-1", kind: "remote", closed: false },
    );

    try {
      // ClosedFlag synchronous read/write: set(true) persists to main; set(false) updates local mirror only (main clears on reopen join).
      expect(handle.transport.closedFlag.get()).toBe(false);
      handle.transport.closedFlag.set(true);
      expect(handle.transport.closedFlag.get()).toBe(true);
      expect(fake.persistedClosed.get("remote-1")).toBe(true);
      expect(fake.calls.filter((c) => c.action === "connections.setClosed")).toHaveLength(1);

      handle.transport.closedFlag.set(false);
      expect(handle.transport.closedFlag.get()).toBe(false);
      // Still 1 setClosed call — set(false) is NOT sent to main (main clears on successful reopen join).
      expect(fake.calls.filter((c) => c.action === "connections.setClosed")).toHaveLength(1);

      // Ticket 401 -> SocketOpenError("unreachable", "unauthorized").
      fake.setNextSocketOpenResult({ ok: false, kind: "unreachable", code: "unauthorized" });
      await expect(handle.transport.openSocket("chat", {})).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopSocketOpenError && err.kind === "unreachable" && err.code === "unauthorized";
      });

      // Open success + pre-attach FIFO frame & close buffering.
      fake.setNextSocketOpenResult({ ok: true, socketId: "sock-42", grant: { role: "control" } });
      const opened = await handle.transport.openSocket("chat", {});
      expect(opened.grant).toEqual({ role: "control" });
      fake.emitSocketMessage("sock-42", "hello");
      fake.emitSocketClosed("sock-42", 1000, "done");
      const seq: string[] = [];
      opened.socket.onmessage = (ev) => seq.push(`msg:${String(ev.data)}`);
      opened.socket.onclose = (ev) => seq.push(`close:${ev.code}`);
      expect(seq).toEqual(["msg:hello", "close:1000"]);
    } finally {
      handle.dispose();
    }
  });

  it("forwards bridge connections.wake and window online events to ManagedConnection.wake", () => {
    const fake = createMemoryDesktopBridge();
    const wakeLog: Array<{ id: string; reason: string }> = [];
    const makeManaged = (id: string): ManagedConnection => ({
      id,
      wake(reason: "online" | "resume") { wakeLog.push({ id, reason }); },
    } as unknown as ManagedConnection);
    const conns = [makeManaged("home"), makeManaged("remote-1")];
    const targetWin = new EventTarget() as unknown as Pick<Window, "addEventListener" | "removeEventListener"> & EventTarget;

    const unbind = bindDesktopWakeEvents(fake.bridge, () => conns, targetWin);
    try {
      fake.emitConnectionsWake({ reason: "resume" });
      fake.emitConnectionsWake({ reason: "online", id: "home" });
      targetWin.dispatchEvent(new Event("online"));
      expect(wakeLog).toEqual([
        { id: "home", reason: "resume" },
        { id: "remote-1", reason: "resume" },
        { id: "home", reason: "online" },
        { id: "home", reason: "online" },
        { id: "remote-1", reason: "online" },
      ]);
    } finally {
      unbind();
    }
  });
});
