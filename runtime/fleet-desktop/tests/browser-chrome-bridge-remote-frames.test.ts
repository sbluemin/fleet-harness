import { describe, expect, it } from "vitest";
import {
  REMOTE_FRAME_STREAM_CONTENT_TYPE,
  createRemoteBrowserFrameDecoder,
  type RemoteBrowserDecodedFrame,
} from "@fleet-console/protocol/desktop";

import type { ChromeRemoteFrameTicket, ChromeSurfaceRef } from "../bridge/chrome.js";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import {
  CHROME_FRAME_STREAM_PREFIX,
  CHROME_FRAME_TAB_HEADER,
  createChromeBridgeHandlers,
  createRemoteFrameHub,
  createSingleConsoleSurfaceResolver,
  parseChromeFrameStreamUrl,
  type ChromeBridgeCaller,
  type ChromeBridgePageEvents,
  type ResolvedChromeSurface,
} from "../src/browser-chrome-bridge/index.js";

function makeJpeg(markerByte: number, extraBytes = 8): Uint8Array {
  const out = new Uint8Array(4 + extraBytes);
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = markerByte & 0xff;
  for (let i = 4; i < out.length; i += 1) out[i] = i & 0xff;
  return out;
}

function decodeChunks(chunks: readonly Uint8Array[]): RemoteBrowserDecodedFrame[] {
  const frames: RemoteBrowserDecodedFrame[] = [];
  const feed = createRemoteBrowserFrameDecoder((f) => frames.push(f), 4 * 1024 * 1024);
  for (const chunk of chunks) feed(chunk);
  return frames;
}

function makeStreamUrl(surface: ChromeSurfaceRef, tabId: string, ticket?: string): string {
  const base = `${DESKTOP_APP_ORIGIN}${CHROME_FRAME_STREAM_PREFIX}${encodeURIComponent(surface.connectionId)}/${encodeURIComponent(surface.surfaceId)}?tabId=${encodeURIComponent(tabId)}`;
  return ticket === undefined ? base : `${base}&ticket=${encodeURIComponent(ticket)}`;
}

describe("main-process RemoteFrameHub (ticket-bound app-scheme binary frame stream)", () => {
  it("parses valid app-scheme frame stream URLs and rejects traversal, bad origin, and colon connectionIds", () => {
    expect(
      parseChromeFrameStreamUrl(
        `${DESKTOP_APP_ORIGIN}${CHROME_FRAME_STREAM_PREFIX}remote-1/viewer-1?tabId=tab-42&ticket=abcdefghijklmnop1234`,
      ),
    ).toEqual({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      tabId: "tab-42",
      ticket: "abcdefghijklmnop1234",
    });

    // Missing ticket parses with ticket=null (rejected with 403 by handleRequest).
    expect(
      parseChromeFrameStreamUrl(`${DESKTOP_APP_ORIGIN}${CHROME_FRAME_STREAM_PREFIX}remote-1/viewer-1?tabId=tab-42`),
    ).toEqual({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      tabId: "tab-42",
      ticket: null,
    });

    // Rejects wrong origin, path traversal, missing tabId, colon in connectionId, and extra segments.
    expect(parseChromeFrameStreamUrl("https://evil.example/chrome-frames/remote-1/viewer-1?tabId=tab-1")).toBeNull();
    expect(parseChromeFrameStreamUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/../viewer-1?tabId=tab-1`)).toBeNull();
    expect(parseChromeFrameStreamUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/%2e%2e/viewer-1?tabId=tab-1`)).toBeNull();
    expect(parseChromeFrameStreamUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/bad:id/viewer-1?tabId=tab-1`)).toBeNull();
    expect(parseChromeFrameStreamUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/remote-1/viewer-1`)).toBeNull();
    expect(parseChromeFrameStreamUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/remote-1/viewer-1/extra?tabId=tab-1`)).toBeNull();
  });

  it("rejects opening without ticket, replaying a used ticket, expired ticket, cross-surface/cross-tab ticket, and detached cross-surface requests", async () => {
    let clockMs = 10_000;
    const hub = createRemoteFrameHub({ ticketTtlMs: 3_000, now: () => clockMs });
    const surfaceA: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-a" };
    const surfaceB: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-b" };
    const allowWindow = (ctx: { readonly windowId: string }) => ({ ok: true as const, windowId: ctx.windowId });

    // 1. Opening without a ticket is rejected (403).
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1")), allowWindow).status).toBe(403);

    // 2. Runtime guard refuses missing authorize callback (no unauthenticated fallback).
    const orphanTicket = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    const uncheckedCall = hub.handleRequest as unknown as (req: Request) => Response;
    expect(uncheckedCall(new Request(makeStreamUrl(surfaceA, "tab-1", orphanTicket.ticket))).status).toBe(403);
    // Clean up unconsumed orphan ticket.
    hub.clearSurface(surfaceA);

    // 3. Replaying a consumed one-time ticket is rejected (403).
    const t1 = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    const res1 = hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", t1.ticket)), allowWindow);
    expect(res1.status).toBe(200);
    expect(hub.stats().pendingTickets).toBe(0);
    const replayRes = hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", t1.ticket)), allowWindow);
    expect(replayRes.status).toBe(403);
    await res1.body!.cancel();

    // 4. Expired ticket is rejected (403).
    const tExpired = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    clockMs += 3_001;
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", tExpired.ticket)), allowWindow).status).toBe(403);

    // 5. Ticket bound to surfaceA cannot open surfaceB or a different tabId (and is consumed on attempt).
    const tWrongSurface = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceB, "tab-1", tWrongSurface.ticket)), allowWindow).status).toBe(403);
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", tWrongSurface.ticket)), allowWindow).status).toBe(403);

    const tWrongTab = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-2", tWrongTab.ticket)), allowWindow).status).toBe(403);

    // 6. Authorizer mismatch (windowId no longer owns surface) is rejected (403).
    const tWrongWin = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    expect(
      hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", tWrongWin.ticket)), () => ({
        ok: true,
        windowId: "win-other",
      })).status,
    ).toBe(403);

    // 7. Bridge `chrome.openRemoteFrames`: detached window requesting another surface's ticket is rejected
    //    with `bridge_rejected:unauthorized_frame`, while requesting its own surface succeeds.
    const makeSurface = (ref: ChromeSurfaceRef, kind: "managed" | "remote-control"): ResolvedChromeSurface => ({
      ref,
      windowId: "win-detached",
      kind,
      mode: "window",
      browserId: "global",
      chrome: null,
      spaceId: "default",
      control: null,
      activeTabUrl: null,
      chooseSpace: () => null,
      patchUi: () => {},
      notify: () => {},
      getSuggestSettings: () => null,
      detachToWindow: () => {},
      reattachToPane: () => {},
      openExternal: () => {},
    });
    const remoteSurfaceA = makeSurface(surfaceA, "remote-control");
    const pageEvents: ChromeBridgePageEvents = {
      emitPresentationChanged: () => {},
      emitHostRequest: () => {},
      emitAttachment: () => {},
    };
    const handlers = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => remoteSurfaceA }),
      pageEvents,
      issueRemoteFrameTicket: (input) => hub.issueTicket(input),
      lang: () => "en",
    });

    const detachedForB: ChromeBridgeCaller = { kind: "detached-window", windowId: "win-detached", surface: surfaceB };
    const detachedForA: ChromeBridgeCaller = { kind: "detached-window", windowId: "win-detached", surface: surfaceA };

    await expect(
      handlers.dispatch("chrome.openRemoteFrames", { surface: surfaceA, tabId: "tab-1" }, detachedForB),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");
    expect(hub.stats().pendingTickets).toBe(0);

    const issued = (await handlers.dispatch(
      "chrome.openRemoteFrames",
      { surface: surfaceA, tabId: "tab-1" },
      detachedForA,
    )) as ChromeRemoteFrameTicket | null;
    expect(issued).not.toBeNull();
    expect(issued!.expiresInMs).toBe(3_000);
    expect(issued!.ticket.length).toBeGreaterThanOrEqual(24);

    const okRes = hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", issued!.ticket)), (ctx) => ({
      ok: true,
      windowId: ctx.windowId,
    }));
    expect(okRes.status).toBe(200);
    await okRes.body!.cancel();

    // Managed surfaces return null from chrome.openRemoteFrames (no remote frame stream).
    const managedSurface = makeSurface(surfaceA, "managed");
    const managedHandlers = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => managedSurface }),
      pageEvents,
      issueRemoteFrameTicket: (input) => hub.issueTicket(input),
      lang: () => "en",
    });
    await expect(
      managedHandlers.dispatch("chrome.openRemoteFrames", { surface: surfaceA, tabId: "tab-1" }, detachedForA),
    ).resolves.toBeNull();
    hub.dispose();
  });

  it("replays latest cached frame, enforces monotonic seq & JPEG magic, and drops superseded frames under backpressure", async () => {
    const hub = createRemoteFrameHub({ maxFrameBytes: 64 * 1024 });
    const surface: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };

    // Rejects non-JPEG bytes.
    expect(
      hub.pushFrame(surface, "tab-1", {
        seq: 1,
        at: 100,
        width: 800,
        height: 600,
        cssWidth: 800,
        cssHeight: 600,
        jpeg: new Uint8Array([0x00, 0x01, 0x02]),
      }),
    ).toBe(false);

    // Seed cached frame before consumer connects -> replayed immediately on first read.
    expect(
      hub.pushFrame(surface, "tab-1", {
        seq: 1,
        at: 100,
        width: 1280,
        height: 800,
        cssWidth: 1280,
        cssHeight: 800,
        jpeg: makeJpeg(0x01),
      }),
    ).toBe(true);
    // Stale seq is rejected.
    expect(
      hub.pushFrame(surface, "tab-1", {
        seq: 1,
        at: 101,
        width: 1280,
        height: 800,
        cssWidth: 1280,
        cssHeight: 800,
        jpeg: makeJpeg(0x99),
      }),
    ).toBe(false);

    const { ticket } = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    const response = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", ticket), { method: "GET" }), () => ({
      ok: true,
      windowId: "win-main",
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(REMOTE_FRAME_STREAM_CONTENT_TYPE);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(response.headers.get(CHROME_FRAME_TAB_HEADER)).toBe("tab-1");
    expect(hub.stats().activeStreams).toBe(1);

    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    const decoded1 = decodeChunks([first.value!]);
    expect(decoded1).toHaveLength(1);
    expect(decoded1[0]!.seq).toBe(1);
    expect(decoded1[0]!.cssWidth).toBe(1280);
    expect(decoded1[0]!.jpeg[3]).toBe(0x01);

    // Push a burst of 3 frames BEFORE consumer calls reader.read() -> 1-slot coalescing drops seq 2 & 3, delivers only seq 4.
    hub.pushFrame(surface, "tab-1", { seq: 2, at: 110, width: 1280, height: 800, cssWidth: 1280, cssHeight: 800, jpeg: makeJpeg(0x02) });
    hub.pushFrame(surface, "tab-1", { seq: 3, at: 120, width: 1280, height: 800, cssWidth: 1280, cssHeight: 800, jpeg: makeJpeg(0x03) });
    hub.pushFrame(surface, "tab-1", { seq: 4, at: 130, width: 1280, height: 800, cssWidth: 1280, cssHeight: 800, jpeg: makeJpeg(0x04) });

    const second = await reader.read();
    expect(second.done).toBe(false);
    const decoded2 = decodeChunks([second.value!]);
    expect(decoded2).toHaveLength(1);
    expect(decoded2[0]!.seq).toBe(4);
    expect(decoded2[0]!.jpeg[3]).toBe(0x04);
    expect(hub.stats().droppedFrames).toBe(2);
    expect(hub.stats().deliveredFrames).toBe(2);

    await reader.cancel();
    expect(hub.stats().activeStreams).toBe(0);
    expect(hub.stats().cachedTabs).toBe(0);
    expect(hub.stats().cachedBytes).toBe(0);
    hub.dispose();
  });

  it("evicts cached frames when the last subscriber leaves or switches tabs, and enforces tab-count and byte caps", async () => {
    const surface: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };
    const allowWindow = (ctx: { readonly windowId: string }) => ({ ok: true as const, windowId: ctx.windowId });

    // 1. Tab switch evicts old tab's cached frame; same-tab reconnect preserves it; closeWindow evicts it.
    const hub = createRemoteFrameHub({ maxCachedTabs: 2, maxCachedBytes: 4_096 });
    hub.pushFrame(surface, "tab-1", {
      seq: 1,
      at: 10,
      width: 640,
      height: 480,
      cssWidth: 640,
      cssHeight: 480,
      jpeg: makeJpeg(0x11, 200),
    });
    expect(hub.stats().cachedTabs).toBe(1);
    expect(hub.stats().cachedBytes).toBeGreaterThan(200);

    const t1 = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    const res1 = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", t1.ticket)), allowWindow);
    const reader1 = res1.body!.getReader();
    await reader1.read();

    // Reconnecting to the SAME tab preserves cached frame replay.
    const t1Reconnect = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    const res1b = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", t1Reconnect.ticket)), allowWindow);
    const reader1b = res1b.body!.getReader();
    const replayed = await reader1b.read();
    expect(replayed.done).toBe(false);
    expect(decodeChunks([replayed.value!])[0]!.jpeg[3]).toBe(0x11);

    // Switching to tab-2 closes tab-1's stream and immediately evicts tab-1's cached buffer.
    hub.pushFrame(surface, "tab-2", {
      seq: 1,
      at: 20,
      width: 640,
      height: 480,
      cssWidth: 640,
      cssHeight: 480,
      jpeg: makeJpeg(0x22, 200),
    });
    expect(hub.stats().cachedTabs).toBe(2);

    const t2 = hub.issueTicket({ surface, tabId: "tab-2", windowId: "win-main" });
    const res2 = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-2", t2.ticket)), allowWindow);
    const reader2 = res2.body!.getReader();
    await reader2.read();
    expect(hub.stats().cachedTabs).toBe(1);

    // Closing the window drops the last subscriber for tab-2 and evicts its cached buffer.
    hub.closeWindow("win-main");
    expect(hub.stats().activeStreams).toBe(0);
    expect(hub.stats().cachedTabs).toBe(0);
    expect(hub.stats().cachedBytes).toBe(0);

    // 2. maxCachedTabs (2): evicts unwatched tabs first while protecting an actively watched tab.
    hub.pushFrame(surface, "tab-watched", {
      seq: 1,
      at: 30,
      width: 640,
      height: 480,
      cssWidth: 640,
      cssHeight: 480,
      jpeg: makeJpeg(0x31, 100),
    });
    const tw = hub.issueTicket({ surface, tabId: "tab-watched", windowId: "win-main" });
    const resWatched = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-watched", tw.ticket)), allowWindow);
    const watchedReader = resWatched.body!.getReader();
    await watchedReader.read();

    hub.pushFrame(surface, "tab-idle-1", {
      seq: 1,
      at: 31,
      width: 640,
      height: 480,
      cssWidth: 640,
      cssHeight: 480,
      jpeg: makeJpeg(0x32, 100),
    });
    hub.pushFrame(surface, "tab-idle-2", {
      seq: 1,
      at: 32,
      width: 640,
      height: 480,
      cssWidth: 640,
      cssHeight: 480,
      jpeg: makeJpeg(0x33, 100),
    });
    expect(hub.stats().cachedTabs).toBe(2);

    // Verify tab-watched was NOT evicted (reconnect replays its cached frame immediately).
    const tw2 = hub.issueTicket({ surface, tabId: "tab-watched", windowId: "win-main" });
    const resWatched2 = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-watched", tw2.ticket)), allowWindow);
    const watchedReader2 = resWatched2.body!.getReader();
    const watchedReplay = await watchedReader2.read();
    expect(watchedReplay.done).toBe(false);
    expect(decodeChunks([watchedReplay.value!])[0]!.jpeg[3]).toBe(0x31);
    await watchedReader2.cancel();
    hub.dispose();

    // 3. maxCachedBytes cap bounds total bytes, and an oversized-for-cache frame is still delivered live.
    const tightHub = createRemoteFrameHub({ maxCachedTabs: 8, maxCachedBytes: 600, maxFrameBytes: 4_096 });
    const smallA = makeJpeg(0x41, 300);
    const smallB = makeJpeg(0x42, 300);
    tightHub.pushFrame(surface, "tab-a", {
      seq: 1,
      at: 40,
      width: 320,
      height: 240,
      cssWidth: 320,
      cssHeight: 240,
      jpeg: smallA,
    });
    expect(tightHub.stats().cachedTabs).toBe(1);
    expect(tightHub.stats().cachedBytes).toBeLessThanOrEqual(600);

    tightHub.pushFrame(surface, "tab-b", {
      seq: 1,
      at: 41,
      width: 320,
      height: 240,
      cssWidth: 320,
      cssHeight: 240,
      jpeg: smallB,
    });
    // Both encoded frames exceed 600 bytes together -> tab-a evicted so cachedBytes stays <= 600.
    expect(tightHub.stats().cachedTabs).toBe(1);
    expect(tightHub.stats().cachedBytes).toBeLessThanOrEqual(600);

    // Live frame larger than maxCachedBytes (600) is delivered to an active stream without exceeding cache cap.
    const tLive = tightHub.issueTicket({ surface, tabId: "tab-b", windowId: "win-main" });
    const resLive = tightHub.handleRequest(new Request(makeStreamUrl(surface, "tab-b", tLive.ticket)), allowWindow);
    const liveReader = resLive.body!.getReader();
    await liveReader.read(); // initial cached frame

    expect(
      tightHub.pushFrame(surface, "tab-b", {
        seq: 2,
        at: 42,
        width: 320,
        height: 240,
        cssWidth: 320,
        cssHeight: 240,
        jpeg: makeJpeg(0x43, 800),
      }),
    ).toBe(true);
    expect(tightHub.stats().cachedBytes).toBeLessThanOrEqual(600);
    expect(tightHub.stats().cachedTabs).toBe(0);

    const liveChunk = await liveReader.read();
    expect(liveChunk.done).toBe(false);
    expect(decodeChunks([liveChunk.value!])[0]!.jpeg[3]).toBe(0x43);
    await liveReader.cancel();
    tightHub.dispose();
  });

  it("replaces previous stream on same (window, surface) and closes immediately on clearSurface / closeWindow / unauthorized", async () => {
    const hub = createRemoteFrameHub();
    const surface: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };

    // Wrong method and authorizer 403 reject cleanly.
    const tPost = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    expect(
      hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", tPost.ticket), { method: "POST" }), () => ({
        ok: true,
        windowId: "win-main",
      })).status,
    ).toBe(405);
    expect(
      hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", tPost.ticket), { method: "GET" }), () => ({
        ok: false,
        status: 403,
      })).status,
    ).toBe(403);

    // Opening a second stream for the same (windowId, surface) closes the first immediately (Windows abort defense).
    const t1 = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    const res1 = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", t1.ticket)), () => ({
      ok: true,
      windowId: "win-main",
    }));
    const reader1 = res1.body!.getReader();
    expect(hub.stats().activeStreams).toBe(1);

    const t2 = hub.issueTicket({ surface, tabId: "tab-2", windowId: "win-main" });
    const res2 = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-2", t2.ticket)), () => ({
      ok: true,
      windowId: "win-main",
    }));
    const reader2 = res2.body!.getReader();
    expect(hub.stats().activeStreams).toBe(1);
    await expect(reader1.read()).resolves.toEqual({ done: true, value: undefined });

    // Closing the window revokes pending tickets and terminates active streams immediately.
    hub.issueTicket({ surface, tabId: "tab-2", windowId: "win-main" });
    expect(hub.stats().pendingTickets).toBe(1);
    hub.closeWindow("win-main");
    expect(hub.stats().activeStreams).toBe(0);
    expect(hub.stats().pendingTickets).toBe(0);
    await expect(reader2.read()).resolves.toEqual({ done: true, value: undefined });

    // clearSurface drops cached buffers as well as streams.
    hub.pushFrame(surface, "tab-2", { seq: 1, at: 1, width: 640, height: 480, cssWidth: 640, cssHeight: 480, jpeg: makeJpeg(0x0a) });
    expect(hub.stats().cachedTabs).toBe(1);
    hub.clearSurface(surface);
    expect(hub.stats().cachedTabs).toBe(0);
  });
});
