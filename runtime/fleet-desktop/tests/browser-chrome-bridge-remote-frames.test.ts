import { describe, expect, it } from "vitest";
import {
  REMOTE_STREAM_ENVELOPE_HEADER_BYTES,
  type RemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";

import {
  CHROME_REMOTE_STREAM_CONTENT_TYPE,
  type ChromeRemoteFrameTicket,
  type ChromeSurfaceRef,
} from "../bridge/chrome.js";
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

function makeJpegPacket(tabId: string, seq: number, markerByte: number, extraBytes = 8, streamEpoch = 1): Uint8Array {
  return encodeRemoteStreamPacket({
    kind: "jpeg",
    header: {
      channel: "browser",
      targetId: tabId,
      streamEpoch,
      seq,
      capturedAtMs: 100 + seq * 10,
      width: 1280,
      height: 800,
      cssWidth: 1280,
      cssHeight: 800,
    },
    data: makeJpeg(markerByte, extraBytes),
  });
}

function makeVideoChunkPacket(
  tabId: string,
  seq: number,
  chunkType: "key" | "delta",
  payloadByte: number,
  payloadSize = 64,
  streamEpoch = 1,
): Uint8Array {
  const data = new Uint8Array(payloadSize);
  data.fill(payloadByte & 0xff);
  return encodeRemoteStreamPacket({
    kind: "video-chunk",
    header: {
      channel: "browser",
      targetId: tabId,
      streamEpoch,
      seq,
      codec: "h264",
      chunkType,
      timestampUs: seq * 33_333,
      capturedAtMs: 100 + seq * 33,
      width: 1280,
      height: 800,
      cssWidth: 1280,
      cssHeight: 800,
    },
    data,
  });
}

function decodePacketStream(chunks: readonly Uint8Array[]): RemoteStreamPacket[] {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const packets: RemoteStreamPacket[] = [];
  let cursor = 0;
  while (cursor + REMOTE_STREAM_ENVELOPE_HEADER_BYTES <= merged.byteLength) {
    const view = new DataView(merged.buffer, merged.byteOffset + cursor, REMOTE_STREAM_ENVELOPE_HEADER_BYTES);
    const headerLength = view.getUint32(8, false);
    const payloadLength = view.getUint32(12, false);
    const frameLength = REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerLength + payloadLength;
    const slice = merged.subarray(cursor, cursor + frameLength);
    const decoded = decodeRemoteStreamPacket(slice);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) packets.push(decoded.packet);
    cursor += frameLength;
  }
  expect(cursor).toBe(merged.byteLength);
  return packets;
}

function makeStreamUrl(surface: ChromeSurfaceRef, tabId: string, ticket?: string): string {
  const base = `${DESKTOP_APP_ORIGIN}${CHROME_FRAME_STREAM_PREFIX}${encodeURIComponent(surface.connectionId)}/${encodeURIComponent(surface.surfaceId)}?tabId=${encodeURIComponent(tabId)}`;
  return ticket === undefined ? base : `${base}&ticket=${encodeURIComponent(ticket)}`;
}

describe("main-process RemoteFrameHub (D1 FRS1 pass-through remote stream)", () => {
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
    hub.clearSurface(surfaceA);

    // 3. Replaying an already-used ticket is rejected (403).
    const singleUse = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    const firstRes = hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", singleUse.ticket)), allowWindow);
    expect(firstRes.status).toBe(200);
    await firstRes.body!.cancel();
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", singleUse.ticket)), allowWindow).status).toBe(403);

    // 4. Expired ticket is rejected (403).
    const expiring = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    clockMs += 3_001;
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", expiring.ticket)), allowWindow).status).toBe(403);

    // 5. Cross-surface and cross-tab ticket reuse are rejected (403) and consume the ticket.
    const crossSurfaceTicket = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceB, "tab-1", crossSurfaceTicket.ticket)), allowWindow).status).toBe(403);
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", crossSurfaceTicket.ticket)), allowWindow).status).toBe(403);

    const crossTabTicket = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-main" });
    expect(hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-2", crossTabTicket.ticket)), allowWindow).status).toBe(403);

    // 6. Window ownership mismatch in authorizer is rejected (403).
    const wrongOwnerTicket = hub.issueTicket({ surface: surfaceA, tabId: "tab-1", windowId: "win-detached-a" });
    expect(
      hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", wrongOwnerTicket.ticket)), () => ({
        ok: true,
        windowId: "win-detached-b",
      })).status,
    ).toBe(403);

    // 7. Bridge `chrome.openRemoteFrames` and `chrome.remoteStreamControl`: detached cross-surface rejected.
    const makeSurface = (ref: ChromeSurfaceRef, kind: ResolvedChromeSurface["kind"]): ResolvedChromeSurface => ({
      ref,
      windowId: "win-detached-a",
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
    const pageEvents: ChromeBridgePageEvents = {
      emitPresentationChanged: () => {},
      emitHostRequest: () => {},
      emitAttachment: () => {},
    };
    const surfaceAObj = makeSurface(surfaceA, "view-only");
    const handlers = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => surfaceAObj }),
      pageEvents,
      issueRemoteFrameTicket: (input) => hub.issueTicket(input),
      lang: () => "en",
    });

    const detachedForB: ChromeBridgeCaller = { kind: "detached-window", windowId: "win-detached-b", surface: surfaceB };
    await expect(
      handlers.dispatch("chrome.openRemoteFrames", { surface: surfaceA, tabId: "tab-1" }, detachedForB),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(
      handlers.dispatch(
        "chrome.remoteStreamControl",
        { surface: surfaceA, tabId: "tab-1", action: "request-keyframe", reason: "decoder-recovery" },
        detachedForB,
      ),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");

    const detachedForA: ChromeBridgeCaller = { kind: "detached-window", windowId: "win-detached-a", surface: surfaceA };
    const issued = (await handlers.dispatch(
      "chrome.openRemoteFrames",
      { surface: surfaceA, tabId: "tab-1" },
      detachedForA,
    )) as ChromeRemoteFrameTicket | null;
    expect(issued).not.toBeNull();
    const okRes = hub.handleRequest(new Request(makeStreamUrl(surfaceA, "tab-1", issued!.ticket)), (ctx) => ({
      ok: ctx.windowId === "win-detached-a",
      windowId: ctx.windowId,
      status: 403,
    }));
    expect(okRes.status).toBe(200);
    await okRes.body!.cancel();

    // Managed surfaces return null from chrome.openRemoteFrames.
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

  it("replays initial subscribed/stream-state/decoder-config/GOP packets without loss and coalesces JPEG under backpressure", async () => {
    const hub = createRemoteFrameHub({ maxPacketBytes: 64 * 1024 });
    const surface: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };

    // Rejects invalid / non-FRS1 bytes and cross-tab packets.
    expect(hub.pushPacket(surface, "tab-1", new Uint8Array([0x00, 0x01, 0x02]))).toBe(false);
    expect(hub.pushPacket(surface, "tab-1", makeJpegPacket("tab-2", 1, 0x01))).toBe(false);

    // Seed initial control + decoder-config + keyframe BEFORE stream opens (simulates packets arriving between capabilities & fetch).
    const subscribedPkt = encodeRemoteStreamPacket({
      kind: "control",
      message: { type: "subscribed", channel: "browser", targetId: "tab-1", streamEpoch: 1, mode: "h264", quality: "balanced" },
    });
    const statePkt = encodeRemoteStreamPacket({
      kind: "control",
      message: { type: "stream-state", channel: "browser", targetId: "tab-1", streamEpoch: 1, mode: "h264", status: "live" },
    });
    const cfgPkt = encodeRemoteStreamPacket({
      kind: "decoder-config",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        codec: "h264",
        codecString: "avc1.42001f",
        codedWidth: 1280,
        codedHeight: 800,
        avcFormat: "annexb",
      },
      description: new Uint8Array(0),
    });
    const keyPkt = makeVideoChunkPacket("tab-1", 1, "key", 0xaa);

    expect(hub.pushPacket(surface, "tab-1", subscribedPkt)).toBe(true);
    expect(hub.pushPacket(surface, "tab-1", statePkt)).toBe(true);
    expect(hub.pushPacket(surface, "tab-1", cfgPkt)).toBe(true);
    expect(hub.pushPacket(surface, "tab-1", keyPkt)).toBe(true);

    const { ticket } = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    const response = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", ticket), { method: "GET" }), () => ({
      ok: true,
      windowId: "win-main",
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(CHROME_REMOTE_STREAM_CONTENT_TYPE);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(response.headers.get(CHROME_FRAME_TAB_HEADER)).toBe("tab-1");
    expect(hub.stats().activeStreams).toBe(1);

    const reader = response.body!.getReader();
    const initialChunks: Uint8Array[] = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await reader.read();
      expect(res.done).toBe(false);
      initialChunks.push(res.value!);
    }
    const decodedInitial = decodePacketStream(initialChunks);
    expect(decodedInitial.map((p) => p.kind)).toEqual(["control", "control", "decoder-config", "video-chunk"]);

    // JPEG burst before reader pulls -> coalesces to latest JPEG only.
    hub.pushPacket(surface, "tab-1", makeJpegPacket("tab-1", 2, 0x02));
    hub.pushPacket(surface, "tab-1", makeJpegPacket("tab-1", 3, 0x03));
    hub.pushPacket(surface, "tab-1", makeJpegPacket("tab-1", 4, 0x04));

    const nextJpeg = await reader.read();
    expect(nextJpeg.done).toBe(false);
    const decodedJpeg = decodePacketStream([nextJpeg.value!]);
    expect(decodedJpeg).toHaveLength(1);
    expect(decodedJpeg[0]!.kind).toBe("jpeg");
    if (decodedJpeg[0]!.kind === "jpeg") {
      expect(decodedJpeg[0]!.header.seq).toBe(4);
      expect(decodedJpeg[0]!.data[3]).toBe(0x04);
    }
    expect(hub.stats().droppedFrames).toBe(2);

    await reader.cancel();
    expect(hub.stats().activeStreams).toBe(0);
    expect(hub.stats().cachedTabs).toBe(0);
    expect(hub.stats().cachedBytes).toBe(0);

    // GOP cache integrity: when an intermediate delta overflows maxCachedBytes, never replay a broken delta gap.
    const smallBudgetHub = createRemoteFrameHub({ maxCachedBytes: 700 });
    smallBudgetHub.pushPacket(surface, "tab-gap", statePkt.subarray(0));
    smallBudgetHub.pushPacket(
      surface,
      "tab-gap",
      encodeRemoteStreamPacket({
        kind: "decoder-config",
        header: {
          channel: "browser",
          targetId: "tab-gap",
          streamEpoch: 1,
          codec: "h264",
          codecString: "avc1.42001f",
          codedWidth: 640,
          codedHeight: 480,
        },
        description: new Uint8Array(0),
      }),
    );
    smallBudgetHub.pushPacket(surface, "tab-gap", makeVideoChunkPacket("tab-gap", 1, "key", 0x01, 100));
    smallBudgetHub.pushPacket(surface, "tab-gap", makeVideoChunkPacket("tab-gap", 2, "delta", 0x02, 500)); // overflows 700 -> clears GOP
    smallBudgetHub.pushPacket(surface, "tab-gap", makeVideoChunkPacket("tab-gap", 3, "delta", 0x03, 20)); // small delta must NOT append onto broken GOP
    const gapTicket = smallBudgetHub.issueTicket({ surface, tabId: "tab-gap", windowId: "win-main" });
    const gapRes = smallBudgetHub.handleRequest(new Request(makeStreamUrl(surface, "tab-gap", gapTicket.ticket)), () => ({
      ok: true,
      windowId: "win-main",
    }));
    const gapReader = gapRes.body!.getReader();
    const firstGap = await gapReader.read();
    const decodedGap = decodePacketStream([firstGap.value!]);
    expect(decodedGap[0]!.kind).toBe("decoder-config");
    // No broken video-chunk replayed; next keyframe recovers cleanly.
    smallBudgetHub.pushPacket(surface, "tab-gap", makeVideoChunkPacket("tab-gap", 4, "key", 0x04, 64));
    const secondGap = await gapReader.read();
    const decodedKey = decodePacketStream([secondGap.value!]);
    expect(decodedKey[0]!.kind === "video-chunk" && decodedKey[0]!.header.seq).toBe(4);
    await gapReader.cancel();
    smallBudgetHub.dispose();
    hub.dispose();
  });

  it("recovers slow video subscribers by dropping deltas, notifying backpressure once, and resuming cleanly at next keyframe", async () => {
    const backpressures: Array<{ surface: ChromeSurfaceRef; tabId: string }> = [];
    const hub = createRemoteFrameHub({
      maxSubscriberQueuePackets: 4,
      onSubscriberBackpressure: (surface, tabId) => backpressures.push({ surface, tabId }),
    });
    const surface: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };
    const allowWindow = (ctx: { readonly windowId: string }) => ({ ok: true as const, windowId: ctx.windowId });

    const { ticket } = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    const response = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", ticket)), allowWindow);
    const reader = response.body!.getReader();

    const cfg = encodeRemoteStreamPacket({
      kind: "decoder-config",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        codec: "h264",
        codecString: "avc1.42001f",
        codedWidth: 640,
        codedHeight: 480,
      },
      description: new Uint8Array(0),
    });
    hub.pushPacket(surface, "tab-1", cfg);
    hub.pushPacket(surface, "tab-1", makeVideoChunkPacket("tab-1", 1, "key", 0x01));
    hub.pushPacket(surface, "tab-1", makeVideoChunkPacket("tab-1", 2, "delta", 0x02));
    hub.pushPacket(surface, "tab-1", makeVideoChunkPacket("tab-1", 3, "delta", 0x03));
    // Queue now has 4 packets (limit=4); next delta triggers delta drop + awaitingKeyframe + single backpressure callback.
    hub.pushPacket(surface, "tab-1", makeVideoChunkPacket("tab-1", 4, "delta", 0x04));
    hub.pushPacket(surface, "tab-1", makeVideoChunkPacket("tab-1", 5, "delta", 0x05));

    expect(backpressures).toHaveLength(1);
    expect(backpressures[0]!.tabId).toBe("tab-1");

    // Next keyframe clears awaitingKeyframe and delivers cleanly.
    hub.pushPacket(surface, "tab-1", makeVideoChunkPacket("tab-1", 6, "key", 0x06));

    const first = await reader.read();
    const second = await reader.read();
    const decoded = decodePacketStream([first.value!, second.value!]);
    expect(decoded[0]!.kind).toBe("decoder-config");
    expect(decoded[1]!.kind).toBe("video-chunk");
    if (decoded[1]!.kind === "video-chunk") {
      expect(decoded[1]!.header.chunkType).toBe("key");
      expect(decoded[1]!.header.seq).toBe(6);
    }

    await reader.cancel();
    hub.dispose();
  });

  it("evicts cached tabs on tab switch, closeWindow, clearSurface, and respects maxCachedTabs / maxCachedBytes", async () => {
    const surface: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };
    const allowWindow = (ctx: { readonly windowId: string }) => ({ ok: true as const, windowId: ctx.windowId });

    const hub = createRemoteFrameHub({ maxCachedTabs: 2, maxCachedBytes: 8_192 });
    hub.pushPacket(surface, "tab-1", makeJpegPacket("tab-1", 1, 0x11, 200));
    expect(hub.stats().cachedTabs).toBe(1);

    const t1 = hub.issueTicket({ surface, tabId: "tab-1", windowId: "win-main" });
    const res1 = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-1", t1.ticket)), allowWindow);
    const reader1 = res1.body!.getReader();
    await reader1.read();

    // Switching to tab-2 closes tab-1's stream and immediately evicts tab-1's cached buffer.
    hub.pushPacket(surface, "tab-2", makeJpegPacket("tab-2", 1, 0x22, 200));
    expect(hub.stats().cachedTabs).toBe(2);

    const t2 = hub.issueTicket({ surface, tabId: "tab-2", windowId: "win-main" });
    const res2 = hub.handleRequest(new Request(makeStreamUrl(surface, "tab-2", t2.ticket)), allowWindow);
    const reader2 = res2.body!.getReader();
    await expect(reader1.read()).resolves.toEqual({ done: true, value: undefined });
    await reader2.read();
    expect(hub.stats().cachedTabs).toBe(1);

    // Closing the window revokes tickets, terminates streams, and evicts cache.
    hub.issueTicket({ surface, tabId: "tab-2", windowId: "win-main" });
    hub.closeWindow("win-main");
    expect(hub.stats().activeStreams).toBe(0);
    expect(hub.stats().pendingTickets).toBe(0);
    expect(hub.stats().cachedTabs).toBe(0);
    await expect(reader2.read()).resolves.toEqual({ done: true, value: undefined });

    // clearSurface drops cached buffers as well.
    hub.pushPacket(surface, "tab-2", makeJpegPacket("tab-2", 2, 0x0a));
    expect(hub.stats().cachedTabs).toBe(1);
    hub.clearSurface(surface);
    expect(hub.stats().cachedTabs).toBe(0);
    hub.dispose();
  });
});
