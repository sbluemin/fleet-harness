import http from "node:http";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createManagedUpdateSubscriptions, type DelegatedUpdate } from "../src/desktop-update-sync.js";
import { createManagedConnections, type ManagedLookupResult } from "../src/managed-connections.js";
import { managedBrowserHeaders } from "../src/browser-connection.js";

const home = { key: "home", accessPath: "loopback" as const, origin: "http://127.0.0.1:41001", token: "home", ownerId: "desktop" };
const wsl = { key: "wsl:one", accessPath: "wsl" as const, origin: "http://127.0.0.1:41002", token: "wsl", ownerId: "desktop" };

it("listens only on proven targets, consumes an offer once, and rebinds results to the replacement WSL lease", async () => {
  const next = { ...wsl, token: "replacement" };
  const remote = { ...home, origin: "https://192.0.2.10:7443" };
  const serverId = randomUUID();
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const signals = new Map<string, AbortSignal>();
  const leases = new Map<string, { generation: string; leaseId: string }>();
  const requests: string[] = [];
  const results: unknown[] = [];
  let replaced = false;
  const fetcher: typeof fetch = async (url, init) => {
    const { origin, pathname } = new URL(String(url));
    requests.push(origin);
    if (origin === remote.origin) throw new Error("remote request");
    if (pathname.endsWith("/contract")) return Response.json({ contract: { major: 2, minor: 2 }, capabilities: ["console-update-v1"], server: { id: serverId, version: replaced && origin === wsl.origin ? "1.1.0" : "1.0.0" } });
    const connection = origin === home.origin ? home : replaced ? next : wsl;
    if (init?.method === "DELETE") return Response.json({ ok: true });
    expect(init?.headers).toMatchObject(managedBrowserHeaders(connection));
    expect(init?.redirect).toBe("error");
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (pathname.endsWith("/lease")) {
      const lease = { generation: leases.get(connection.token)?.generation ?? randomUUID(), leaseId: randomUUID() };
      leases.set(connection.token, lease);
      return Response.json({ ...lease, serverId, expiresInMs: 30_000 });
    }
    if (pathname.endsWith("/events")) {
      signals.set(connection.token, init!.signal!);
      return new Response(new ReadableStream({ start(controller) { streams.set(connection.token, controller); } }));
    }
    if (pathname.endsWith("/result")) results.push(body);
    return Response.json({ ...body, decision: "commit", ok: true });
  };
  const applied: string[] = [];
  const subscriptions = createManagedUpdateSubscriptions({ fetch: fetcher, async run(intent) {
    await intent.claim();
    await intent.permit();
    applied.push(intent.connection.key);
    replaced = true;
    subscriptions.sync([home, next]);
  } });
  try {
    subscriptions.sync([home, wsl, remote]);
    await vi.waitFor(() => expect(streams.size).toBe(2));
    // Quit preparation is reversible. Even if the same generation is still alive, the old lease is not.
    const previous = leases.get(wsl.token)!;
    const oldStream = streams.get(wsl.token)!;
    subscriptions.sync([home], [wsl]);
    expect(signals.get(home.token)!.aborted).toBe(false);
    subscriptions.pause();
    expect(signals.get(wsl.token)!.aborted).toBe(true);
    subscriptions.sync([home, wsl]);
    subscriptions.resume();
    subscriptions.sync([], [wsl]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(leases.get(wsl.token)).toBe(previous);
    subscriptions.sync([home, wsl]);
    await vi.waitFor(() => expect(streams.get(wsl.token)).not.toBe(oldStream));
    expect(leases.get(wsl.token)!.leaseId).not.toBe(previous.leaseId);
    const generation = leases.get(wsl.token)!.generation;
    const offer = { operationId: randomUUID(), generation, fromVersion: "1.0.0", targetVersion: "1.1.0", remainingMs: 15_000, sha256: "a".repeat(64), size: 1 };
    const frame = `event: offer\ndata: ${JSON.stringify(offer)}\n\n`;
    streams.get(wsl.token)!.enqueue(new TextEncoder().encode(frame + frame));
    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(applied).toEqual([wsl.key]);
    expect(results[0]).toMatchObject({ step: "completed", generation, operationId: offer.operationId, leaseId: leases.get(next.token)!.leaseId });
    expect(requests).not.toContain(remote.origin);
  } finally { subscriptions.stop(); }
});

it("preserves only an open WSL stream on list failure and waits for proof after a disconnect", async () => {
  vi.useFakeTimers();
  const lease = { serverId: randomUUID(), generation: randomUUID(), leaseId: randomUUID(), expiresInMs: 30_000 };
  const streams: { signal: AbortSignal; controller: ReadableStreamDefaultController<Uint8Array> }[] = [];
  const leases: (string | undefined)[] = [];
  const stopRequests: string[] = [];
  const stopped = vi.fn();
  const failures: string[] = [];
  const run = vi.fn(async (intent: DelegatedUpdate) => {
    await intent.claim();
    await intent.permit();
    stopped();
  });
  const subscriptions = createManagedUpdateSubscriptions({ run, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/contract")) return Response.json({ contract: { major: 2, minor: 2 }, capabilities: ["console-update-v1"], server: { id: lease.serverId, version: "1.0.0" } });
    if (path.endsWith("/events")) return new Response(new ReadableStream({ start(controller) { streams.push({ signal: init!.signal!, controller }); } }));
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (path.endsWith("/lease")) {
      if (init?.method === "POST") leases.push(body.leaseId);
      return Response.json(lease);
    }
    if (body.step === "stopping") {
      stopRequests.push(body.operationId);
      // A late stop ACK cannot cross an intervening loss of proof, even after recovery.
      failedList();
      prove();
    }
    if (body.step === "failed") failures.push(body.operationId);
    return Response.json({ ...body, decision: "commit", ok: true });
  } });
  const managed = createManagedConnections();
  const settle = (entries: ManagedLookupResult["entries"]) =>
    managed.settle([{ owns: (key) => key === wsl.key, entries }]).connections;
  const prove = () => subscriptions.sync(settle([{ kind: "proven", connection: wsl }]));
  const failedList = () => subscriptions.sync([], settle("failed"));
  const heartbeat = new TextEncoder().encode(": heartbeat\n\n");
  try {
    failedList();
    await vi.advanceTimersByTimeAsync(0);
    expect(streams).toHaveLength(0);
    prove();
    await vi.advanceTimersByTimeAsync(0);
    const first = streams[0]!;
    failedList();
    expect(first.signal.aborted).toBe(false);
    const offer = { operationId: randomUUID(), generation: lease.generation, fromVersion: "1.0.0", targetVersion: "1.1.0", remainingMs: 15_000, sha256: "a".repeat(64), size: 1 };
    first.controller.enqueue(new TextEncoder().encode(`event: offer\ndata: ${JSON.stringify(offer)}\n\n`));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).not.toHaveBeenCalled();
    expect(leases).toEqual([undefined, lease.leaseId]);
    prove();
    expect(first.signal.aborted).toBe(false);
    const retry = { ...offer, operationId: randomUUID() };
    first.controller.enqueue(new TextEncoder().encode(`event: offer\ndata: ${JSON.stringify(retry)}\n\n`));
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledOnce();
    expect(stopRequests).toEqual([retry.operationId]);
    expect(stopped).not.toHaveBeenCalled();
    expect(failures).toEqual([offer.operationId, retry.operationId]);
    failedList();
    first.controller.close();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(streams).toHaveLength(1);
    expect(leases).toHaveLength(2);

    prove();
    await vi.advanceTimersByTimeAsync(0);
    const second = streams[1]!;
    // Two list timeouts. The third poll proves the same Console 82 ms past the 45 s boundary.
    await vi.advanceTimersByTimeAsync(20_000);
    failedList();
    second.controller.enqueue(heartbeat);
    await vi.advanceTimersByTimeAsync(15_000);
    failedList();
    await vi.advanceTimersByTimeAsync(10_082);
    expect(second.signal.aborted).toBe(false);
    const late = { ...offer, operationId: randomUUID() };
    second.controller.enqueue(new TextEncoder().encode(`event: offer\ndata: ${JSON.stringify(late)}\n\n`));
    await vi.advanceTimersByTimeAsync(0);
    expect(failures).toContain(late.operationId);
    expect(run).toHaveBeenCalledOnce();
    prove();

    // A failed observation past 45 s still drops the stream immediately.
    await vi.advanceTimersByTimeAsync(15_000);
    failedList();
    second.controller.enqueue(heartbeat);
    await vi.advanceTimersByTimeAsync(15_000);
    failedList();
    second.controller.enqueue(heartbeat);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(second.signal.aborted).toBe(false);
    failedList();
    expect(second.signal.aborted).toBe(true);

    // Without another observation, even a responsive stream gets at most one list timeout.
    prove();
    await vi.advanceTimersByTimeAsync(25_000);
    const third = streams[2]!;
    third.controller.enqueue(heartbeat);
    failedList();
    await vi.advanceTimersByTimeAsync(24_999);
    expect(third.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(third.signal.aborted).toBe(true);

    prove();
    await vi.advanceTimersByTimeAsync(0);
    failedList();
    subscriptions.sync(settle([])); // A successful empty list ends management immediately.
    expect(streams[3]!.signal.aborted).toBe(true);

    // A lookup failure during the contract probe cannot complete a new subscription.
    prove();
    failedList();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(streams).toHaveLength(4);
  } finally { subscriptions.stop(); vi.useRealTimers(); }
});

it("keeps credentials on direct local manager requests and never follows a redirect", async () => {
  const serverId = randomUUID();
  const lease = { serverId, generation: randomUUID(), leaseId: randomUUID(), expiresInMs: 30_000 };
  const calls: { url?: string; authorization?: string; origin?: string }[] = [];
  const server = http.createServer((req, res) => {
    calls.push({ url: req.url, authorization: req.headers.authorization, origin: req.headers.origin });
    req.resume();
    if (req.url?.endsWith("/contract")) res.end(JSON.stringify({ contract: { major: 2, minor: 2 }, server: { id: serverId, version: "1.0.0" }, capabilities: ["console-update-v1"] }));
    else if (req.url?.endsWith("/lease")) res.end(JSON.stringify(lease));
    else res.writeHead(302, { Location: "/unexpected" }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const subscriptions = createManagedUpdateSubscriptions({ run: async () => { throw new Error("unexpected"); } });
  try {
    subscriptions.sync([{ ...wsl, origin }]);
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(4));
    expect(calls[0]?.authorization).toBeUndefined();
    expect(calls.slice(1).every((c) => c.url?.startsWith("/api/v1/desktop/update-manager/") && c.authorization === "Bearer wsl" && !c.origin)).toBe(true);
  } finally {
    subscriptions.stop();
    server.closeAllConnections();
    server.close();
  }
});

it("only a new legacy home request, never a retained snapshot or WSL, reaches the home transition", async () => {
  const runs = vi.fn(async () => {});
  const origins: string[] = [];
  const fetcher: typeof fetch = async (url) => {
    const { origin, pathname } = new URL(String(url));
    if (pathname.endsWith("/contract")) return Response.json({ contract: { major: 2, minor: 1 }, server: { id: randomUUID(), version: "1.0.0" }, capabilities: [] });
    origins.push(origin);
    const frame = () => `event: desktop:update\ndata: ${JSON.stringify({ requestId: randomUUID(), requestedVersion: "1.1.0" })}\n\n`;
    return new Response(frame() + frame());
  };
  const subscriptions = createManagedUpdateSubscriptions({ fetch: fetcher, run: runs });
  try {
    subscriptions.sync([home, wsl]);
    await vi.waitFor(() => expect(runs).toHaveBeenCalledOnce());
    expect(origins).toEqual([home.origin]);
  } finally { subscriptions.stop(); }
});
