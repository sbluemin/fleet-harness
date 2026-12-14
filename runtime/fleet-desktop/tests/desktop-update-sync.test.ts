import http from "node:http";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createManagedUpdateSubscriptions } from "../src/desktop-update-sync.js";
import { managedBrowserHeaders } from "../src/browser-connection.js";

const home = { key: "home", accessPath: "loopback" as const, origin: "http://127.0.0.1:41001", token: "home", ownerId: "desktop" };
const wsl = { key: "wsl:one", accessPath: "wsl" as const, origin: "http://127.0.0.1:41002", token: "wsl", ownerId: "desktop" };

it("listens only on proven targets, consumes an offer once, and rebinds results to the replacement WSL lease", async () => {
  const next = { ...wsl, token: "replacement" };
  const remote = { ...home, origin: "https://192.0.2.10:7443" };
  const serverId = randomUUID();
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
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
    if (pathname.endsWith("/events")) return new Response(new ReadableStream({ start(controller) { streams.set(connection.token, controller); } }));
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
    subscriptions.pause();
    subscriptions.sync([home, wsl]);
    subscriptions.resume();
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
