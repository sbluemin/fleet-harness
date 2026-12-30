import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RemotePreviewHub,
  createRemotePreviewRouter,
  receivesRemotePreviewState,
  receivesRemotePreviewViewers,
  toRemotePreviewTarget,
  type RemotePreviewSubscriber,
  type RemotePreviewRouteDeps,
} from "../features/computer-use/host/remote-preview.js";
import {
  DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH,
  REMOTE_PREVIEW_STATE_PATH,
  readRemotePreviewState,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";

/**
 * 원격 미리보기(결정 8cd1a62d)의 노출 범위: 원격 full에게만, 창을 알아볼 식별자 없이.
 */

const jpeg = (marker: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, marker, 0xff, 0xd9]);
const target = (id = "target-1", overrides: Partial<{ ownerKind: "objective" | "commodore"; objectiveId: string | null; commodoreId: string | null; actor: string; minimized: true }> = {}) => ({
  id,
  ownerKind: "commodore" as const,
  objectiveId: null,
  commodoreId: "commodore-1",
  actor: "commodore-1",
  ...overrides,
});

const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); })));
  vi.useRealTimers();
});

describe("RemotePreviewHub", () => {
  it("reports the host-off state and drops state with its target", () => {
    const hub = new RemotePreviewHub();
    expect(hub.state()).toEqual({ targets: [], target: null, sending: false });
    hub.update([target()], false);
    expect(hub.state()).toEqual({ targets: [target()], target: target(), sending: false });
    expect(hub.update([], true)).toBe(true);
    expect(hub.state()).toEqual({ targets: [], target: null, sending: false });
  });

  it("strips native window identity before anything reaches a remote screen", () => {
    const projected = toRemotePreviewTarget({ ...target(), pid: 5, windowId: 10, processStartedAt: 100, title: "Secret.txt" } as Parameters<typeof toRemotePreviewTarget>[0]);
    expect(projected).toEqual(target());
    expect(readRemotePreviewState({ target: { ...target(), title: "Secret.txt", windowId: 10 }, sending: true })).toEqual({ targets: [target()], target: target(), sending: true });
    expect(readRemotePreviewState({
      targets: [
        { ...target("target-1"), title: "Secret.txt", windowId: 10 },
        { ...target("target-2", { ownerKind: "objective", objectiveId: "obj-1", actor: "member-1" }), pid: 99, title: "Private" },
      ],
      sending: true,
    })).toEqual({
      targets: [
        target("target-1"),
        target("target-2", { ownerKind: "objective", objectiveId: "obj-1", actor: "member-1" }),
      ],
      target: null,
      sending: true,
    });
  });

  it("carries only a true minimized flag to remote screens, and announces the change", () => {
    const native = { ...target(), pid: 5, windowId: 10, processStartedAt: 100, title: "Secret.txt" };
    expect(toRemotePreviewTarget({ ...native, minimized: true } as Parameters<typeof toRemotePreviewTarget>[0])).toEqual({ ...target(), minimized: true });
    expect(toRemotePreviewTarget({ ...native, minimized: false } as Parameters<typeof toRemotePreviewTarget>[0])).toEqual(target());
    expect(readRemotePreviewState({ target: { ...target(), minimized: true }, sending: true })).toEqual({ targets: [{ ...target(), minimized: true }], target: { ...target(), minimized: true }, sending: true });
    expect(readRemotePreviewState({ target: { ...target(), minimized: "yes" }, sending: true })).toEqual({ targets: [target()], target: target(), sending: true });

    const hub = new RemotePreviewHub();
    hub.update([target()], true);
    // 같은 대상이 최소화되면 원격에 알릴 상태가 바뀐다.
    expect(hub.update([{ ...target(), minimized: true }], true)).toBe(true);
    expect(hub.state()).toEqual({ targets: [{ ...target(), minimized: true }], target: { ...target(), minimized: true }, sending: true });
    expect(hub.update([{ ...target(), minimized: true }], true)).toBe(false);
    expect(hub.update([target()], true)).toBe(true);
    expect(hub.state()).toEqual({ targets: [target()], target: target(), sending: true });
  });
});

describe("remote preview event recipients", () => {
  const subscriber = (overrides: Partial<RemotePreviewSubscriber>): RemotePreviewSubscriber => ({ audience: "remote", client: "browser", access: "full", ...overrides });
  it("sends preview state only to full remote screens and viewer counts only to the local Desktop", () => {
    expect(receivesRemotePreviewState(subscriber({}))).toBe(true);
    expect(receivesRemotePreviewState(subscriber({ client: "desktop" }))).toBe(true);
    expect(receivesRemotePreviewState(subscriber({ access: "monitoring" }))).toBe(false);
    expect(receivesRemotePreviewState(subscriber({ client: "objective-browser" }))).toBe(false);
    expect(receivesRemotePreviewState(subscriber({ audience: "local", access: null }))).toBe(false);
    expect(receivesRemotePreviewViewers(subscriber({ audience: "local", client: "desktop", access: null }))).toBe(true);
    expect(receivesRemotePreviewViewers(subscriber({ audience: "local", client: "browser", access: null }))).toBe(false);
    expect(receivesRemotePreviewViewers(subscriber({ client: "desktop" }))).toBe(false);
    expect(receivesRemotePreviewViewers(subscriber({ client: "desktop", access: "monitoring" }))).toBe(false);
  });
});

/**
 * 실제 HTTP 위의 라우터. 리스너·세션·출처는 헤더로 흉내 낸다 — 서버의 실제 판정 함수는 같은 자리에 꽂힌다.
 * x-test-listener: local|remote, x-test-session: <handle>:<full|monitoring>, x-test-origin: exact|none, x-test-read: same|cross, user-agent: Electron/…
 */
async function serve(hub: RemotePreviewHub, still?: Pick<RemotePreviewRouteDeps, "captureTarget" | "captureStill">) {
  const router = createRemotePreviewRouter({
    hub,
    isLoopbackListener: (req) => req.headers["x-test-listener"] !== "remote",
    isExactConsoleOrigin: (req) => req.headers["x-test-origin"] === "exact",
    isSameOriginConsoleRead: (req) => req.headers["x-test-read"] !== "cross",
    isDesktopClient: (req) => /\bElectron\//u.test(String(req.headers["user-agent"] ?? "")),
    remoteSession: (req) => {
      if (req.headers["x-test-listener"] !== "remote") return null;
      const raw = req.headers["x-test-session"];
      if (typeof raw !== "string") return null;
      const [, access] = raw.split(":");
      return { access: access === "monitoring" ? "monitoring" : "full" };
    },
    writeJson: (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); },
    withSecurityHeaders: (headers) => headers,
    refresh: () => { refreshed += 1; },
    ...(still ?? { captureTarget: () => null, captureStill: async () => null }),
  });
  let refreshed = 0;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    void router({ req, res, pathname }).then((handled) => { if (!handled) { res.writeHead(418); res.end(); } });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const host = { "x-test-origin": "exact", "user-agent": "Mozilla/5.0 Electron/43.1.0", "content-type": "image/jpeg" };
  const readState = (session: string | null, extra: Record<string, string> = {}) =>
    fetch(`${base}${REMOTE_PREVIEW_STATE_PATH}`, { headers: { "x-test-listener": "remote", ...(session ? { "x-test-session": session } : {}), ...extra } });
  return { base, readState, host, refreshes: () => refreshed };
}

describe("remote preview routes", () => {
  it("only captures the current offscreen target for the exact-origin loopback Desktop, with no frame on permission denial or release", async () => {
    const hub = new RemotePreviewHub();
    const window = { ...target(), pid: 5, windowId: 10, processStartedAt: 100, title: "Fixture", offscreen: true };
    let live: typeof window | null = window;
    let reply: () => Promise<Buffer | null> = async () => jpeg(7);
    const captureStill = vi.fn(() => reply());
    const { base, host } = await serve(hub, { captureTarget: () => live, captureStill });
    const read = (params = "target=target-1", headers: Record<string, string> = host) => fetch(`${base}${DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH}?${params}`, { method: "POST", headers });
    for (const tier of ["full", "monitoring"]) {
      expect((await read(undefined, { ...host, "x-test-listener": "remote", "x-test-session": `viewer:${tier}` })).status).toBe(404);
    }
    expect((await read(undefined, { ...host, "x-test-origin": "none" })).status).toBe(403);
    expect((await read(undefined, { ...host, "user-agent": "Chrome/140" })).status).toBe(403);
    expect((await read("target=target-1&pid=5")).status).toBe(400);
    expect((await read("target=unexpected")).status).toBe(204);
    live = { ...window, offscreen: false };
    expect((await read()).status).toBe(204);
    expect(captureStill).not.toHaveBeenCalled();

    live = window;
    const shown = await read();
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/jpeg");
    expect(shown.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await shown.arrayBuffer())).toEqual(jpeg(7));
    expect(captureStill).toHaveBeenCalledWith(window, expect.any(AbortSignal));

    // 권한 없음은 헬퍼 포트에서 null로 돌아온다. HTTP는 조용히 장을 내지 않는다.
    reply = async () => null;
    expect((await read()).status).toBe(204);
    for (const next of [{ ...window, id: "target-2" }, null]) {
      let release!: (bytes: Buffer) => void;
      live = window;
      captureStill.mockClear();
      reply = () => new Promise<Buffer>((resolve) => { release = resolve; });
      const pending = read();
      await vi.waitFor(() => expect(captureStill).toHaveBeenCalledTimes(1));
      expect((await read()).status).toBe(204);
      expect(captureStill).toHaveBeenCalledTimes(1);
      live = next;
      release(jpeg(8));
      const response = await pending;
      expect(response.status).toBe(204);
      expect((await response.arrayBuffer()).byteLength).toBe(0);
    }
  });

  it("lets a full remote screen that subscribed late read the current state once, and refuses every other reader", async () => {
    const hub = new RemotePreviewHub();
    const { base, readState, refreshes } = await serve(hub);
    hub.update([target()], true);
    expect((await fetch(`${base}${REMOTE_PREVIEW_STATE_PATH}`)).status).toBe(404);
    expect((await readState(null)).status).toBe(401);
    expect((await readState("watcher:monitoring")).status).toBe(403);
    expect((await readState("session-a:full", { "x-test-read": "cross" })).status).toBe(403);
    const before = refreshes();
    const response = await readState("session-a:full");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ targets: [target()], target: target(), sending: true });
    // 읽기 전에 캡처 대상·설정에 맞춘다.
    expect(refreshes()).toBe(before + 1);
    hub.update([target()], false);
    expect(await (await readState("session-a:full")).json()).toEqual({ targets: [target()], target: target(), sending: false });
    // 최소화 여부도 같은 관문 뒤에서만 읽힌다.
    hub.update([{ ...target(), minimized: true }], true);
    expect(await (await readState("session-a:full")).json()).toEqual({ targets: [{ ...target(), minimized: true }], target: { ...target(), minimized: true }, sending: true });
    expect((await readState("watcher:monitoring")).status).toBe(403);
    expect((await fetch(`${base}${REMOTE_PREVIEW_STATE_PATH}`)).status).toBe(404);
  });

  it("captures concurrent offscreen stills independently and lists every target", async () => {
    const hub = new RemotePreviewHub();
    const t1 = target("target-1", { ownerKind: "commodore", objectiveId: null, commodoreId: "commodore-1", actor: "commodore-1" });
    const t2 = target("target-2", { ownerKind: "objective", objectiveId: "obj-1", commodoreId: "commodore-1", actor: "member-1" });
    const windows = new Map([
      ["target-1", { ...t1, pid: 5, windowId: 10, processStartedAt: 100, title: "W1", offscreen: true }],
      ["target-2", { ...t2, pid: 6, windowId: 20, processStartedAt: 200, title: "W2", offscreen: true }],
    ]);
    const captureStill = vi.fn(async (win: { windowId: number }) => jpeg(win.windowId));
    const captureTarget = vi.fn((id: string) => windows.get(id) ?? null);
    const { base, host, readState } = await serve(hub, { captureTarget, captureStill });

    // 각 offscreen 대상은 자기 id로 조회되며 서로 겹치지 않는다.
    const [s1, s2] = await Promise.all([
      fetch(`${base}${DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH}?target=target-1`, { method: "POST", headers: host }),
      fetch(`${base}${DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH}?target=target-2`, { method: "POST", headers: host }),
    ]);
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);
    expect(Buffer.from(await s1.arrayBuffer()).equals(jpeg(10))).toBe(true);
    expect(Buffer.from(await s2.arrayBuffer()).equals(jpeg(20))).toBe(true);
    expect(captureTarget).toHaveBeenCalledWith("target-1");
    expect(captureTarget).toHaveBeenCalledWith("target-2");

    hub.update([t1, t2], true);
    expect(await (await readState("session-a:full")).json()).toEqual({ targets: [t1, t2], target: null, sending: true });
  });
});
