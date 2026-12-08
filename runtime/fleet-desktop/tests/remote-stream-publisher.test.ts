import type { WebContents, WebContentsView } from "electron";
import { describe, expect, it, vi } from "vitest";

import {
  REMOTE_STREAM_PROTOCOL_VERSION,
  negotiateRemoteStreamTarget,
  type RemoteStreamCapabilities,
  type RemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";

import type {
  BridgeStreamSenderCommand,
  BridgeStreamSenderRawFrame,
} from "../bridge/stream-sender.js";
import type { BrowserStreamJpegFallbackOptions, BrowserViewStreamInfo } from "../src/browser-views.js";
import type { ManagedStreamWebSocket } from "../src/connection-socket-relay.js";
import {
  computeBrowserRawFrameDimensions,
  createRemoteStreamPublisher,
  parseJpegDimensions,
  type SubscribableNativeImage,
} from "../src/remote-stream-publisher.js";
import { applyOwnScreenWindowPolicy } from "../src/window-policy.js";

/** Minimal valid JPEG with SOF0 marker (width=640, height=360). */
function makeSofJpeg(width = 640, height = 360): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 0x0b, // length = 11
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9, // EOI
  ]);
}

function makeManagedConn(origin = "http://127.0.0.1:41234", token = "tok-1") {
  return {
    key: "home",
    origin,
    token,
    ownerId: "owner-1",
    accessPath: "loopback" as const,
  };
}

function makeFakeNativeImage(width: number, height: number, fillByte = 0x42): SubscribableNativeImage & {
  resizeCount: number;
  toBitmapCount: number;
} {
  const rec = {
    resizeCount: 0,
    toBitmapCount: 0,
    isEmpty: () => width <= 0 || height <= 0,
    getSize: () => ({ width, height }),
    resize(opts: { readonly width?: number; readonly height?: number }) {
      rec.resizeCount += 1;
      const w = opts.width ?? width;
      const h = opts.height ?? height;
      return {
        isEmpty: () => false,
        getSize: () => ({ width: w, height: h }),
        resize: () => {
          throw new Error("unexpected nested resize");
        },
        toBitmap: () => {
          rec.toBitmapCount += 1;
          return Buffer.alloc(w * h * 4, fillByte);
        },
      };
    },
    toBitmap() {
      rec.toBitmapCount += 1;
      return Buffer.alloc(width * height * 4, fillByte);
    },
  };
  return rec;
}

describe("main-process RemoteStreamPublisher & window-policy guards", () => {
  it("parses JPEG SOF dimensions and computes aspect-preserving even raw frame dimensions under pixel area caps", () => {
    expect(parseJpegDimensions(makeSofJpeg(1280, 720))).toEqual({ width: 1280, height: 720 });
    expect(parseJpegDimensions(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();

    // Balanced has a 1280px width cap, even though its height cap permits tall tabs.
    expect(computeBrowserRawFrameDimensions(2560, 1440, "balanced")).toEqual({ width: 1280, height: 720 });
    // Portrait 1080x2160 at balanced -> 800x1600 (exact 1:2 portrait ratio, NOT squashed into landscape box)
    expect(computeBrowserRawFrameDimensions(1080, 2160, "balanced")).toEqual({ width: 800, height: 1600 });
    // Portrait 1080x2160 at low (maxLongEdge=1200) -> 600x1200
    expect(computeBrowserRawFrameDimensions(1080, 2160, "low")).toEqual({ width: 600, height: 1200 });
    // Portrait 600x1400 at high -> untouched 600x1400 (area 840k <= 2.07M, long edge <= 1920)
    expect(computeBrowserRawFrameDimensions(600, 1400, "high")).toEqual({ width: 600, height: 1400 });
    // Ultra-tall 800x2400 at high -> 640x1920 (long edge 1920, NOT distorted to 1080 height)
    expect(computeBrowserRawFrameDimensions(800, 2400, "high")).toEqual({ width: 640, height: 1920 });
  });

  it("streams watched browser tab via beginFrameSubscription(false) with 1 in-flight + latest-1 backpressure, pacing flush for static end frames, uplink-verified 2s safety net, and strict unauthorized/unwatch teardown", async () => {
    let clockMs = 10_000;
    const scheduled: Array<{ readonly id: number; readonly delayMs: number; readonly cb: () => void; cancelled: boolean }> = [];
    let nextTimerId = 1;
    const emittedCommands: BridgeStreamSenderCommand[] = [];
    const emittedFrames: BridgeStreamSenderRawFrame[] = [];
    const sentPackets: RemoteStreamPacket[] = [];
    let hubOnMessage: ((data: Uint8Array | string) => void) | null = null;
    let socketOpen = false;
    const jpegFallbackCalls: Array<{ viewId: string; active: boolean }> = [];
    let activeJpegFallback: BrowserStreamJpegFallbackOptions | null = null;

    let frameCallback: ((image: SubscribableNativeImage, dirtyRect: { x: number; y: number; width: number; height: number }) => void) | null = null;
    const beginCalls: Array<{ readonly onlyDirty: boolean }> = [];
    let endCalls = 0;
    let invalidateCalls = 0;

    const fakeTabWebContents = {
      isDestroyed: () => false,
      beginFrameSubscription: (onlyDirty: boolean, cb: typeof frameCallback) => {
        beginCalls.push({ onlyDirty });
        frameCallback = cb;
      },
      endFrameSubscription: () => {
        endCalls += 1;
        frameCallback = null;
      },
      invalidate: () => {
        invalidateCalls += 1;
      },
    };

    let viewInfo: BrowserViewStreamInfo | null = {
      view: { webContents: fakeTabWebContents } as unknown as WebContentsView,
      attached: true,
      watching: false,
      emulated: false,
      cssWidth: 1280,
      cssHeight: 800,
    };

    const publisher = createRemoteStreamPublisher({
      openPublisherSocket: async ({ onMessage }) => {
        hubOnMessage = onMessage;
        socketOpen = true;
        const ws: ManagedStreamWebSocket = {
          send(data) {
            if (!socketOpen || typeof data === "string") return false;
            const decoded = decodeRemoteStreamPacket(data);
            if (decoded.ok) sentPackets.push(decoded.packet);
            return true;
          },
          close() {
            socketOpen = false;
          },
          isOpen: () => socketOpen,
        };
        return ws;
      },
      resolveConnection: (id) =>
        id === "home"
          ? { id: "home", origin: "http://127.0.0.1:41234", requiresJoin: false, approved: true, closed: false }
          : null,
      resolveConnectionIdByOrigin: (origin) => (origin === "http://127.0.0.1:41234" ? "home" : null),
      getConsoleContents: () => ({ isDestroyed: () => false } as unknown as WebContents),
      getBrowserView: (_origin, viewId) => (viewId === "view-1" ? viewInfo : null),
      setBrowserJpegFallback: (_origin, viewId, options) => {
        jpegFallbackCalls.push({ viewId, active: options !== null });
        activeJpegFallback = options;
      },
      emitCommand: (cmd) => emittedCommands.push(cmd),
      emitRawFrame: (frame) => emittedFrames.push(frame),
      userAgent: () => "FleetDesktop/1.0",
      firstUsableVideoTimeoutMs: 2_000,
      rawFrameAckTimeoutMs: 1_000,
      schedule: (cb, delayMs) => {
        const entry = { id: nextTimerId++, delayMs, cb, cancelled: false };
        scheduled.push(entry);
        return entry.id as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: (handle) => {
        const entry = scheduled.find((item) => item.id === (handle as unknown as number));
        if (entry) entry.cancelled = true;
      },
      now: () => clockMs,
    });

    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    publisher.syncManagedConnections([makeManagedConn()]);
    await vi.waitFor(() => {
      expect(sentPackets.some((p) => p.kind === "control" && p.message.type === "hello")).toBe(true);
    });

    // Demand arrives BEFORE view is marked watching -> must NOT beginFrameSubscription or emit start-video yet!
    // Use quality="low" (maxFps=15, minInterval=67ms) to exercise both 1 in-flight + latest-1 backpressure and pacing flush.
    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "browser",
          targetId: "view-1",
          viewerCount: 1,
          mode: "h264",
          quality: "low",
          keyframeRequestSeq: 1,
        },
      }),
    );
    expect(beginCalls).toHaveLength(0);
    expect(emittedCommands).toHaveLength(0);

    // Watch becomes active -> starts beginFrameSubscription(onlyDirty=false) + invalidate(), emits start-video, keeps CDP OFF.
    viewInfo = { ...viewInfo, watching: true };
    publisher.onBrowserWatchChanged("http://127.0.0.1:41234", "view-1", true);
    expect(beginCalls).toEqual([{ onlyDirty: false }]);
    expect(invalidateCalls).toBe(1);
    expect(emittedCommands).toHaveLength(1);
    expect(emittedCommands[0]).toMatchObject({
      op: "start-video",
      channel: "browser",
      targetId: "view-1",
      codec: "h264",
    });
    expect(jpegFallbackCalls.every((c) => c.active === false)).toBe(true);
    const streamKey = emittedCommands[0]!.streamKey;
    const firstEpoch = emittedCommands[0]!.op === "start-video" ? emittedCommands[0]!.streamEpoch : 0;
    const firstVideoTimer = scheduled.find((s) => !s.cancelled && s.delayMs === 2_000)!;
    expect(firstVideoTimer).toBeDefined();

    // 1. Backpressure: 1 in-flight + latest 1 (dropped middle frame NEVER calls resize/toBitmap!).
    const img1 = makeFakeNativeImage(2560, 1440, 0x11);
    const img2Dropped = makeFakeNativeImage(2560, 1440, 0x22);
    const img3Latest = makeFakeNativeImage(1080, 2160, 0x33); // portrait!
    frameCallback!(img1, { x: 0, y: 0, width: 100, height: 100 });
    expect(emittedFrames).toHaveLength(1);
    expect(emittedFrames[0]).toMatchObject({
      streamKey,
      streamEpoch: firstEpoch,
      frameSeq: 1,
      width: 960,
      height: 540,
      pixelFormat: "BGRA",
    });

    // While frame 1 is in-flight, img2 and img3 arrive -> neither is converted yet!
    clockMs += 10;
    frameCallback!(img2Dropped, { x: 0, y: 0, width: 10, height: 10 });
    clockMs += 10;
    frameCallback!(img3Latest, { x: 0, y: 0, width: 10, height: 10 });
    expect(emittedFrames).toHaveLength(1);
    expect(img2Dropped.resizeCount).toBe(0);
    expect(img2Dropped.toBitmapCount).toBe(0);
    expect(img3Latest.resizeCount).toBe(0);
    expect(img3Latest.toBitmapCount).toBe(0);

    // Late/stale ackFrame with wrong epoch or wrong seq is ignored -> frame 1 stays in-flight!
    publisher.ackFrame({ streamKey, streamEpoch: firstEpoch + 1, frameSeq: 1 });
    publisher.ackFrame({ streamKey, streamEpoch: firstEpoch, frameSeq: 99 });
    expect(emittedFrames).toHaveLength(1);

    // Matching ackFrame arrives while within low 15fps pacing interval (20ms < 67ms) ->
    // img3Latest is scheduled on pacingTimer so the final static frame is NOT left stale!
    publisher.ackFrame({ streamKey, streamEpoch: firstEpoch, frameSeq: 1 });
    expect(emittedFrames).toHaveLength(1);
    const pacingTimer = scheduled.find((s) => !s.cancelled && s.delayMs < 1_000)!;
    expect(pacingTimer).toBeDefined();

    clockMs += 60;
    pacingTimer.cb();
    expect(emittedFrames).toHaveLength(2);
    // Portrait 1080x2160 at low preserved as 600x1200!
    expect(emittedFrames[1]).toMatchObject({
      streamKey,
      streamEpoch: firstEpoch,
      frameSeq: 2,
      width: 600,
      height: 1200,
      pixelFormat: "BGRA",
    });
    expect(emittedFrames[1]!.bgra.byteLength).toBe(600 * 1200 * 4);
    expect(emittedFrames[1]!.bgra[0]).toBe(0x33);
    // img2Dropped was NEVER converted!
    expect(img2Dropped.resizeCount).toBe(0);
    expect(img2Dropped.toBitmapCount).toBe(0);
    publisher.ackFrame({ streamKey, streamEpoch: firstEpoch, frameSeq: 2 });

    // 2. 2s safety net is NOT cleared by keyframe-emitted notice alone — ONLY by actual uplink send of decoder-config + key!
    publisher.reportTargetEvent({ streamKey, streamEpoch: firstEpoch, event: "keyframe-emitted" });
    expect(firstVideoTimer.cancelled).toBe(false);

    const decConfig = encodeRemoteStreamPacket({
      kind: "decoder-config",
      header: {
        channel: "browser",
        targetId: "view-1",
        streamEpoch: firstEpoch,
        codec: "h264",
        codecString: "avc1.42e01f",
        codedWidth: 1280,
        codedHeight: 720,
        avcFormat: "annexb",
        hardwareAccelerated: true,
      },
      description: Uint8Array.from([0, 0, 0, 1, 0x67]),
    });
    expect(publisher.sendPacket({ streamKey, packet: decConfig })).toEqual({ ok: true });
    expect(firstVideoTimer.cancelled).toBe(false);

    const keyChunk = encodeRemoteStreamPacket({
      kind: "video-chunk",
      header: {
        channel: "browser",
        targetId: "view-1",
        streamEpoch: firstEpoch,
        seq: 1,
        codec: "h264",
        chunkType: "key",
        timestampUs: 1000,
        capturedAtMs: clockMs,
        width: 1280,
        height: 720,
      },
      data: Uint8Array.from([0, 0, 0, 1, 0x65, 0x88]),
    });
    expect(publisher.sendPacket({ streamKey, packet: keyChunk })).toEqual({ ok: true });
    expect(firstVideoTimer.cancelled).toBe(true);

    // 3. Unauthorized late callback (different WebContents or unwatch) drops frame and ends subscription!
    const capturedStaleCallback = frameCallback!;
    viewInfo = { ...viewInfo, watching: false };
    const staleImg = makeFakeNativeImage(1280, 720, 0x99);
    capturedStaleCallback(staleImg, { x: 0, y: 0, width: 100, height: 100 });
    expect(staleImg.toBitmapCount).toBe(0);
    expect(emittedFrames).toHaveLength(2);
    expect(endCalls).toBe(1);

    // Watch revoke (false) MUST advance wire epoch and emit stream-state(paused) to evict hub cache/latestVideoSeq.
    publisher.onBrowserWatchChanged("http://127.0.0.1:41234", "view-1", false);
    const pausedEpoch = firstEpoch + 1;
    expect(sentPackets.at(-1)).toEqual({
      kind: "control",
      message: {
        type: "stream-state",
        channel: "browser",
        targetId: "view-1",
        streamEpoch: pausedEpoch,
        mode: "h264",
        status: "paused",
      },
    });

    // Re-approving watch (true) MUST advance to a brand-new wire epoch (pausedEpoch + 1) so new encoder seq=1
    // starts cleanly with config+key and cannot collide with old epoch's latestVideoSeq or late ackFrame(frameSeq=1).
    viewInfo = { ...viewInfo, watching: true };
    publisher.onBrowserWatchChanged("http://127.0.0.1:41234", "view-1", true);
    const resumedEpoch = pausedEpoch + 1;
    expect(emittedCommands.at(-1)).toMatchObject({
      op: "start-video",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: resumedEpoch,
    });
    expect(sentPackets.at(-1)).toEqual({
      kind: "control",
      message: {
        type: "stream-state",
        channel: "browser",
        targetId: "view-1",
        streamEpoch: resumedEpoch,
        mode: "h264",
        status: "live",
      },
    });

    // Dispatch frameSeq=1 on resumedEpoch, then confirm a late ack from firstEpoch(frameSeq=1) CANNOT free resumedEpoch!
    clockMs += 100;
    frameCallback!(makeFakeNativeImage(1280, 720, 0x44), { x: 0, y: 0, width: 100, height: 100 });
    expect(emittedFrames.at(-1)).toMatchObject({ streamEpoch: resumedEpoch, frameSeq: 1 });
    const blockedImg = makeFakeNativeImage(1280, 720, 0x45);
    clockMs += 100;
    frameCallback!(blockedImg, { x: 0, y: 0, width: 100, height: 100 });
    publisher.ackFrame({ streamKey, streamEpoch: firstEpoch, frameSeq: 1 });
    expect(blockedImg.toBitmapCount).toBe(0);
    publisher.ackFrame({ streamKey, streamEpoch: resumedEpoch, frameSeq: 1 });
    expect(emittedFrames.at(-1)).toMatchObject({ streamEpoch: resumedEpoch, frameSeq: 2 });
    publisher.ackFrame({ streamKey, streamEpoch: resumedEpoch, frameSeq: 2 });

    // Security boundary on sendPacket: rejects forged control packets, stale epochs (including firstEpoch), and wrong targets.
    const forgedControl = encodeRemoteStreamPacket({
      kind: "control",
      message: {
        type: "hello",
        version: REMOTE_STREAM_PROTOCOL_VERSION,
        capabilities: { codecs: ["h264"], jpeg: true },
      },
    });
    expect(publisher.sendPacket({ streamKey, packet: forgedControl })).toEqual({ ok: false });

    const staleFirstEpochChunk = encodeRemoteStreamPacket({
      kind: "video-chunk",
      header: {
        channel: "browser",
        targetId: "view-1",
        streamEpoch: firstEpoch,
        seq: 1,
        codec: "h264",
        chunkType: "key",
        timestampUs: 0,
        capturedAtMs: clockMs,
        width: 1280,
        height: 800,
      },
      data: new Uint8Array([1, 2, 3]),
    });
    expect(publisher.sendPacket({ streamKey, packet: staleFirstEpochChunk })).toEqual({ ok: false });

    const validChunk = encodeRemoteStreamPacket({
      kind: "video-chunk",
      header: {
        channel: "browser",
        targetId: "view-1",
        streamEpoch: resumedEpoch,
        seq: 1,
        codec: "h264",
        chunkType: "key",
        timestampUs: 0,
        capturedAtMs: clockMs,
        width: 1280,
        height: 800,
      },
      data: new Uint8Array([1, 2, 3]),
    });
    expect(publisher.sendPacket({ streamKey, packet: validChunk })).toEqual({ ok: true });

    // Capture unavailable triggers JPEG fallback via setBrowserJpegFallback (sent over the SAME WS).
    publisher.reportTargetEvent({
      streamKey,
      streamEpoch: resumedEpoch,
      event: "capture-unavailable",
      reason: "capture-unavailable",
    });
    expect(activeJpegFallback).not.toBeNull();
    const sentBeforeJpeg = sentPackets.length;
    const browserJpeg = Buffer.from(makeSofJpeg(800, 600));
    activeJpegFallback!.onFrame({
      jpeg: browserJpeg,
      width: 800,
      height: 600,
      cssWidth: 800,
      cssHeight: 600,
    });
    // Identical static JPEG frame must be skipped (deduplicated).
    activeJpegFallback!.onFrame({
      jpeg: browserJpeg,
      width: 800,
      height: 600,
      cssWidth: 800,
      cssHeight: 600,
    });
    const jpegPackets = sentPackets.slice(sentBeforeJpeg).filter((p) => p.kind === "jpeg");
    expect(jpegPackets).toHaveLength(1);
    const jpegEpoch1 = jpegPackets[0]!.kind === "jpeg" ? jpegPackets[0]!.header.streamEpoch : 0;
    expect(jpegEpoch1).toBeGreaterThan(resumedEpoch);

    // Watch revoke -> re-approve in JPEG fallback mode ALSO advances wire epoch, stops/drops while unwatched, and restarts seq=1!
    const staleJpegCallback = activeJpegFallback!.onFrame;
    viewInfo = { ...viewInfo, watching: false };
    publisher.onBrowserWatchChanged("http://127.0.0.1:41234", "view-1", false);
    expect(activeJpegFallback).toBeNull();
    const sentAtJpegPause = sentPackets.length;
    staleJpegCallback({ jpeg: Buffer.from(makeSofJpeg(640, 480)), width: 640, height: 480, cssWidth: 640, cssHeight: 480 });
    expect(sentPackets.length).toBe(sentAtJpegPause);

    viewInfo = { ...viewInfo, watching: true };
    publisher.onBrowserWatchChanged("http://127.0.0.1:41234", "view-1", true);
    expect(activeJpegFallback).not.toBeNull();
    activeJpegFallback!.onFrame({ jpeg: browserJpeg, width: 800, height: 600, cssWidth: 800, cssHeight: 600 });
    const jpegPkt2 = sentPackets.at(-1);
    expect(jpegPkt2?.kind).toBe("jpeg");
    if (jpegPkt2?.kind === "jpeg") {
      expect(jpegPkt2.header.streamEpoch).toBeGreaterThan(jpegEpoch1 + 1);
      expect(jpegPkt2.header.seq).toBe(1);
    }

    // Closing view stops fallback and emits stream-state ended.
    publisher.onBrowserViewClosed("http://127.0.0.1:41234", "view-1");
    expect(activeJpegFallback).toBeNull();
    expect(
      sentPackets.some(
        (p) =>
          p.kind === "control"
          && p.message.type === "stream-state"
          && p.message.status === "ended"
          && p.message.reason === "target-closed",
      ),
    ).toBe(true);

    publisher.dispose();
  });

  it("fetches computer-use offscreen stills over loopback and discards late completions after target removal or minimization", async () => {
    const sentPackets: RemoteStreamPacket[] = [];
    let hubOnMessage: ((data: Uint8Array | string) => void) | null = null;
    let socketOpen = false;
    let resolveStillFetch: ((res: Response) => void) | null = null;
    let stillFetchCalls = 0;

    const publisher = createRemoteStreamPublisher({
      openPublisherSocket: async ({ onMessage }) => {
        hubOnMessage = onMessage;
        socketOpen = true;
        return {
          send(data) {
            if (!socketOpen || typeof data === "string") return false;
            const decoded = decodeRemoteStreamPacket(data);
            if (decoded.ok) sentPackets.push(decoded.packet);
            return true;
          },
          close() {
            socketOpen = false;
          },
          isOpen: () => socketOpen,
        };
      },
      resolveConnection: (id) =>
        id === "home"
          ? { id: "home", origin: "http://127.0.0.1:41234", requiresJoin: false, approved: true, closed: false }
          : null,
      resolveConnectionIdByOrigin: (origin) => (origin === "http://127.0.0.1:41234" ? "home" : null),
      getConsoleContents: () => null,
      getBrowserView: () => null,
      setBrowserJpegFallback: () => {},
      emitCommand: () => {},
      userAgent: () => "FleetDesktop/1.0",
      fetch: (async () => {
        stillFetchCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveStillFetch = resolve;
        });
      }) as typeof fetch,
    });

    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true });
    publisher.syncManagedConnections([makeManagedConn()]);
    await vi.waitFor(() => {
      expect(hubOnMessage).not.toBeNull();
    });

    // Sync an offscreen computer-use target (no live track).
    publisher.syncComputerTargets({
      connectionId: "home",
      targets: [{ targetId: "win-offscreen", hasTrack: false, offscreen: true, minimized: false }],
    });

    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "computer-use",
          targetId: "win-offscreen",
          viewerCount: 1,
          mode: "h264",
          quality: "balanced",
          keyframeRequestSeq: 1,
        },
      }),
    );

    await vi.waitFor(() => {
      expect(stillFetchCalls).toBe(1);
      expect(resolveStillFetch).not.toBeNull();
    });

    // Revoke/minimize target BEFORE the in-flight still fetch resolves -> late JPEG MUST be discarded!
    publisher.syncComputerTargets({
      connectionId: "home",
      targets: [{ targetId: "win-offscreen", hasTrack: false, offscreen: true, minimized: true }],
    });
    const jpegBytes = makeSofJpeg(640, 360);
    resolveStillFetch!(new Response(Buffer.from(jpegBytes), { status: 200, headers: { "Content-Type": "image/jpeg" } }));
    await new Promise((r) => setTimeout(r, 20));

    expect(sentPackets.filter((p) => p.kind === "jpeg")).toHaveLength(0);

    // Unminimize target -> next still completes while authorized and IS delivered as FRS1 JPEG.
    resolveStillFetch = null;
    publisher.syncComputerTargets({
      connectionId: "home",
      targets: [{ targetId: "win-offscreen", hasTrack: false, offscreen: true, minimized: false }],
    });
    await vi.waitFor(() => {
      expect(stillFetchCalls).toBe(2);
      expect(resolveStillFetch).not.toBeNull();
    });
    resolveStillFetch!(new Response(Buffer.from(jpegBytes), { status: 200, headers: { "Content-Type": "image/jpeg" } }));
    await vi.waitFor(() => {
      expect(sentPackets.filter((p) => p.kind === "jpeg")).toHaveLength(1);
    });

    const delivered = sentPackets.find((p) => p.kind === "jpeg");
    if (delivered?.kind === "jpeg") {
      expect(delivered.header.width).toBe(640);
      expect(delivered.header.height).toBe(360);
      expect(delivered.header.targetId).toBe("win-offscreen");
    }

    publisher.dispose();
  });

  it("window-policy denies all media requests on main now that obsolete tab media exception is removed", () => {
    let checkHandler:
      | ((wc: unknown, permission: string, origin: string, details: Record<string, unknown>) => boolean)
      | null = null;
    let requestHandler:
      | ((wc: unknown, permission: string, cb: (allowed: boolean) => void, details: Record<string, unknown>) => void)
      | null = null;

    const fakeContents = {
      on: () => {},
      setWindowOpenHandler: () => {},
      session: {
        setPermissionCheckHandler: (fn: typeof checkHandler) => {
          checkHandler = fn;
        },
        setPermissionRequestHandler: (fn: typeof requestHandler) => {
          requestHandler = fn;
        },
      },
    } as unknown as WebContents;

    applyOwnScreenWindowPolicy(fakeContents, {
      role: "main",
    });

    const requestPerm = (wc: unknown, permission: string, details: Record<string, unknown>): boolean => {
      let granted = false;
      requestHandler!(wc, permission, (allowed) => {
        granted = allowed;
      }, details);
      return granted;
    };

    const mainUrl = "fleet-desktop://app/index.html";
    expect(checkHandler!(fakeContents, "media", "fleet-desktop://app", { requestingUrl: mainUrl, isMainFrame: true, mediaType: "video" })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: mainUrl, isMainFrame: true, mediaTypes: ["video"] })).toBe(false);
    expect(checkHandler!(fakeContents, "media", "fleet-desktop://app", { requestingUrl: mainUrl, isMainFrame: true, mediaType: "audio" })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: mainUrl, isMainFrame: true, mediaTypes: ["video", "audio"] })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: mainUrl, isMainFrame: false, mediaTypes: ["video"] })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: "https://evil.example/", isMainFrame: true, mediaTypes: ["video"] })).toBe(false);
  });

  it("triggers 2s first-usable-video fallback to CDP JPEG when no config+key reaches uplink, ending beginFrameSubscription cleanly", async () => {
    const scheduled: Array<{ readonly id: number; readonly delayMs: number; readonly cb: () => void; cancelled: boolean }> = [];
    let nextTimerId = 1;
    let hubOnMessage: ((data: Uint8Array | string) => void) | null = null;
    let socketOpen = false;
    let endCalls = 0;
    const jpegFallbackCalls: Array<{ viewId: string; active: boolean }> = [];
    const sentPackets: RemoteStreamPacket[] = [];

    const fakeTabWebContents = {
      isDestroyed: () => false,
      beginFrameSubscription: () => {},
      endFrameSubscription: () => {
        endCalls += 1;
      },
      invalidate: () => {},
    };
    const viewInfo: BrowserViewStreamInfo = {
      view: { webContents: fakeTabWebContents } as unknown as WebContentsView,
      attached: true,
      watching: true,
      emulated: false,
      cssWidth: 1280,
      cssHeight: 800,
    };

    const publisher = createRemoteStreamPublisher({
      openPublisherSocket: async ({ onMessage }) => {
        hubOnMessage = onMessage;
        socketOpen = true;
        return {
          send(data) {
            if (!socketOpen || typeof data === "string") return false;
            const decoded = decodeRemoteStreamPacket(data);
            if (decoded.ok) sentPackets.push(decoded.packet);
            return true;
          },
          close() {
            socketOpen = false;
          },
          isOpen: () => socketOpen,
        };
      },
      resolveConnection: () => ({ id: "home", origin: "http://127.0.0.1:41234", requiresJoin: false, approved: true, closed: false }),
      resolveConnectionIdByOrigin: () => "home",
      getConsoleContents: () => ({ isDestroyed: () => false } as unknown as WebContents),
      getBrowserView: () => viewInfo,
      setBrowserJpegFallback: (_origin, viewId, options) => {
        jpegFallbackCalls.push({ viewId, active: options !== null });
      },
      emitCommand: () => {},
      emitRawFrame: () => {},
      userAgent: () => "FleetDesktop/1.0",
      firstUsableVideoTimeoutMs: 2_000,
      schedule: (cb, delayMs) => {
        const entry = { id: nextTimerId++, delayMs, cb, cancelled: false };
        scheduled.push(entry);
        return entry.id as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: (handle) => {
        const entry = scheduled.find((item) => item.id === (handle as unknown as number));
        if (entry) entry.cancelled = true;
      },
    });

    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    publisher.syncManagedConnections([makeManagedConn()]);
    await vi.waitFor(() => {
      expect(sentPackets.some((p) => p.kind === "control" && p.message.type === "hello")).toBe(true);
    });

    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "browser",
          targetId: "view-1",
          viewerCount: 1,
          mode: "h264",
          quality: "balanced",
          keyframeRequestSeq: 1,
        },
      }),
    );

    const safetyTimer = scheduled.find((s) => !s.cancelled && s.delayMs === 2_000)!;
    expect(safetyTimer).toBeDefined();
    expect(jpegFallbackCalls.every((c) => c.active === false)).toBe(true);

    // Firing 2s timer with 0 uplink config+key ends beginFrameSubscription and activates CDP JPEG fallback!
    safetyTimer.cb();
    expect(endCalls).toBe(1);
    expect(jpegFallbackCalls.at(-1)).toEqual({ viewId: "view-1", active: true });
    expect(
      sentPackets.some(
        (p) => p.kind === "control" && p.message.type === "stream-state" && p.message.status === "fallback" && p.message.mode === "jpeg",
      ),
    ).toBe(true);

    publisher.dispose();
  });

  it("drains multiple browser subscriptions fairly without starvation and stops/falls back only the stalled subscription on ack timeout", async () => {
    let clockMs = 50_000;
    const scheduled: Array<{ readonly id: number; readonly delayMs: number; readonly cb: () => void; cancelled: boolean }> = [];
    let nextTimerId = 1;
    let hubOnMessage: ((data: Uint8Array | string) => void) | null = null;
    let socketOpen = false;
    const emittedFrames: BridgeStreamSenderRawFrame[] = [];
    const sentPackets: RemoteStreamPacket[] = [];
    const jpegFallbackByView = new Map<string, boolean>();
    const callbacksByView = new Map<string, (image: SubscribableNativeImage, dirtyRect: { x: number; y: number; width: number; height: number }) => void>();
    const endCallsByView = new Map<string, number>();

    const makeViewInfo = (viewId: string): BrowserViewStreamInfo => ({
      view: {
        webContents: {
          isDestroyed: () => false,
          beginFrameSubscription: (_onlyDirty: boolean, cb: (image: SubscribableNativeImage, dirtyRect: { x: number; y: number; width: number; height: number }) => void) => {
            callbacksByView.set(viewId, cb);
          },
          endFrameSubscription: () => {
            endCallsByView.set(viewId, (endCallsByView.get(viewId) ?? 0) + 1);
            callbacksByView.delete(viewId);
          },
          invalidate: () => {},
        },
      } as unknown as WebContentsView,
      attached: true,
      watching: true,
      emulated: false,
      cssWidth: 1280,
      cssHeight: 720,
    });
    const views = new Map<string, BrowserViewStreamInfo>([
      ["view-a", makeViewInfo("view-a")],
      ["view-b", makeViewInfo("view-b")],
    ]);

    const publisher = createRemoteStreamPublisher({
      openPublisherSocket: async ({ onMessage }) => {
        hubOnMessage = onMessage;
        socketOpen = true;
        return {
          send(data) {
            if (!socketOpen || typeof data === "string") return false;
            const decoded = decodeRemoteStreamPacket(data);
            if (decoded.ok) sentPackets.push(decoded.packet);
            return true;
          },
          close() {
            socketOpen = false;
          },
          isOpen: () => socketOpen,
        };
      },
      resolveConnection: () => ({ id: "home", origin: "http://127.0.0.1:41234", requiresJoin: false, approved: true, closed: false }),
      resolveConnectionIdByOrigin: () => "home",
      getConsoleContents: () => ({ isDestroyed: () => false } as unknown as WebContents),
      getBrowserView: (_origin, viewId) => views.get(viewId) ?? null,
      setBrowserJpegFallback: (_origin, viewId, options) => {
        jpegFallbackByView.set(viewId, options !== null);
      },
      emitCommand: () => {},
      emitRawFrame: (frame) => emittedFrames.push(frame),
      userAgent: () => "FleetDesktop/1.0",
      firstUsableVideoTimeoutMs: 2_000,
      rawFrameAckTimeoutMs: 1_000,
      schedule: (cb, delayMs) => {
        const entry = { id: nextTimerId++, delayMs, cb, cancelled: false };
        scheduled.push(entry);
        return entry.id as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: (handle) => {
        const entry = scheduled.find((item) => item.id === (handle as unknown as number));
        if (entry) entry.cancelled = true;
      },
      now: () => clockMs,
    });

    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    publisher.syncManagedConnections([makeManagedConn()]);
    await vi.waitFor(() => {
      expect(sentPackets.some((p) => p.kind === "control" && p.message.type === "hello")).toBe(true);
    });

    for (const targetId of ["view-a", "view-b"]) {
      hubOnMessage!(
        encodeRemoteStreamPacket({
          kind: "control",
          message: {
            type: "target-demand",
            channel: "browser",
            targetId,
            viewerCount: 1,
            mode: "h264",
            quality: "balanced",
            keyframeRequestSeq: 1,
          },
        }),
      );
    }

    // 1. Fair round-robin drain: while view-a is in-flight, both view-a & view-b queue pending frames.
    //    Acking view-a MUST pick view-b next (no starvation of view-b), then acking view-b picks view-a!
    callbacksByView.get("view-a")!(makeFakeNativeImage(800, 600, 0x10), { x: 0, y: 0, width: 800, height: 600 });
    expect(emittedFrames.at(-1)?.streamKey).toContain("view-a");
    const frameA1 = emittedFrames.at(-1)!;
    callbacksByView.get("view-a")!(makeFakeNativeImage(800, 600, 0x11), { x: 0, y: 0, width: 800, height: 600 });
    callbacksByView.get("view-b")!(makeFakeNativeImage(800, 600, 0x20), { x: 0, y: 0, width: 800, height: 600 });
    expect(emittedFrames).toHaveLength(1);

    publisher.ackFrame({ streamKey: frameA1.streamKey, streamEpoch: frameA1.streamEpoch, frameSeq: frameA1.frameSeq });
    expect(emittedFrames).toHaveLength(2);
    const frameB1 = emittedFrames.at(-1)!;
    expect(frameB1.streamKey).toContain("view-b");

    callbacksByView.get("view-b")!(makeFakeNativeImage(800, 600, 0x21), { x: 0, y: 0, width: 800, height: 600 });
    publisher.ackFrame({ streamKey: frameB1.streamKey, streamEpoch: frameB1.streamEpoch, frameSeq: frameB1.frameSeq });
    expect(emittedFrames).toHaveLength(3);
    const frameA2 = emittedFrames.at(-1)!;
    expect(frameA2.streamKey).toContain("view-a");

    // 2. Simulate first usable config+key succeeded for view-a (so 2s initial timer is already cleared),
    //    then renderer hangs and stops acking frameA2 -> ack timeout (1s) MUST stop ONLY view-a, switch view-a to JPEG,
    //    and immediately drain view-b's pending frame without touching view-b's live video subscription!
    expect(
      publisher.sendPacket({
        streamKey: frameA2.streamKey,
        packet: encodeRemoteStreamPacket({
          kind: "decoder-config",
          header: {
            channel: "browser",
            targetId: "view-a",
            streamEpoch: frameA2.streamEpoch,
            codec: "h264",
            codecString: "avc1.42e01f",
            codedWidth: 800,
            codedHeight: 600,
            avcFormat: "annexb",
            hardwareAccelerated: true,
          },
          description: Uint8Array.from([0, 0, 0, 1, 0x67]),
        }),
      }),
    ).toEqual({ ok: true });
    expect(
      publisher.sendPacket({
        streamKey: frameA2.streamKey,
        packet: encodeRemoteStreamPacket({
          kind: "video-chunk",
          header: {
            channel: "browser",
            targetId: "view-a",
            streamEpoch: frameA2.streamEpoch,
            seq: 1,
            codec: "h264",
            chunkType: "key",
            timestampUs: 1000,
            capturedAtMs: clockMs,
            width: 800,
            height: 600,
          },
          data: Uint8Array.from([0, 0, 0, 1, 0x65]),
        }),
      }),
    ).toEqual({ ok: true });

    // Queue pending frames on both view-a and view-b while frameA2 is hung without ack.
    const staleCallbackA = callbacksByView.get("view-a")!;
    staleCallbackA(makeFakeNativeImage(800, 600, 0x12), { x: 0, y: 0, width: 800, height: 600 });
    callbacksByView.get("view-b")!(makeFakeNativeImage(800, 600, 0x22), { x: 0, y: 0, width: 800, height: 600 });

    const ackTimeoutTimer = scheduled.find((s) => !s.cancelled && s.delayMs === 1_000)!;
    expect(ackTimeoutTimer).toBeDefined();
    ackTimeoutTimer.cb();

    // view-a was safely stopped and recovered to CDP JPEG; view-b stayed live and drained its pending raw frame!
    expect(endCallsByView.get("view-a")).toBe(1);
    expect(jpegFallbackByView.get("view-a")).toBe(true);
    expect(endCallsByView.get("view-b") ?? 0).toBe(0);
    expect(jpegFallbackByView.get("view-b")).not.toBe(true);
    expect(emittedFrames).toHaveLength(4);
    expect(emittedFrames.at(-1)?.streamKey).toContain("view-b");

    // Late callback on stopped view-a sends 0 further raw frames (no 1s infinite resend loop!).
    staleCallbackA(makeFakeNativeImage(800, 600, 0x13), { x: 0, y: 0, width: 800, height: 600 });
    expect(emittedFrames.filter((f) => f.streamKey.includes("view-a"))).toHaveLength(2);

    publisher.dispose();
  });

  it("waits for first real capability confirmation before opening publisher WS, retries after initial open rejection, negotiates H.264 via negotiateRemoteStreamTarget without false JPEG lock, and keeps real per-demand fallback locked", async () => {
    const scheduled: Array<{ readonly id: number; readonly delayMs: number; readonly callback: () => void; cancelled: boolean }> = [];
    let nextTimerId = 1;
    let openAttempts = 0;
    let hubOnMessage: ((data: Uint8Array | string) => void) | null = null;
    let socketOpen = false;
    const sentPackets: RemoteStreamPacket[] = [];
    const emittedCommands: BridgeStreamSenderCommand[] = [];

    const publisher = createRemoteStreamPublisher({
      openPublisherSocket: async ({ onMessage }) => {
        openAttempts += 1;
        if (openAttempts === 1) {
          throw new Error("socket hang up");
        }
        hubOnMessage = onMessage;
        socketOpen = true;
        return {
          send(data) {
            if (!socketOpen || typeof data === "string") return false;
            const decoded = decodeRemoteStreamPacket(data);
            if (decoded.ok) sentPackets.push(decoded.packet);
            return true;
          },
          close() {
            socketOpen = false;
          },
          isOpen: () => socketOpen,
        };
      },
      resolveConnection: (id) =>
        id === "home"
          ? { id: "home", origin: "http://127.0.0.1:41234", requiresJoin: false, approved: true, closed: false }
          : null,
      resolveConnectionIdByOrigin: (origin) => (origin === "http://127.0.0.1:41234" ? "home" : null),
      getConsoleContents: () => ({ isDestroyed: () => false } as unknown as WebContents),
      getBrowserView: () => null,
      setBrowserJpegFallback: () => {},
      emitCommand: (cmd) => emittedCommands.push(cmd),
      userAgent: () => "FleetDesktop Electron/43.1.0",
      capabilityProbeTimeoutMs: 2_000,
      schedule: (callback, delayMs) => {
        const entry = { id: nextTimerId++, delayMs, callback, cancelled: false };
        scheduled.push(entry);
        return entry.id as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: (handle) => {
        const entry = scheduled.find((item) => item.id === (handle as unknown as number));
        if (entry) entry.cancelled = true;
      },
    });

    // 1. Before probe completes, syncManagedConnections must NOT open WS or send a temporary empty-codec hello.
    publisher.syncManagedConnections([makeManagedConn()]);
    expect(openAttempts).toBe(0);
    expect(scheduled.filter((s) => !s.cancelled)).toHaveLength(1);
    const probeTimer = scheduled[0]!;
    expect(probeTimer.delayMs).toBe(2_000);

    // 2. First real capability confirmation cancels probe timer and opens publisher WS (1st attempt rejects -> schedules reconnect).
    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    expect(probeTimer.cancelled).toBe(true);
    await vi.waitFor(() => {
      expect(openAttempts).toBe(1);
      expect(scheduled.filter((s) => !s.cancelled)).toHaveLength(1);
    });
    const reconnectTimer = scheduled.find((s) => !s.cancelled)!;
    expect(reconnectTimer.delayMs).toBeGreaterThan(0);

    // 3. Fire scheduled reconnect -> 2nd open succeeds and sends exactly 1 hello carrying real H.264 capability.
    reconnectTimer.callback();
    await vi.waitFor(() => {
      expect(openAttempts).toBe(2);
      expect(sentPackets.filter((p) => p.kind === "control" && p.message.type === "hello")).toHaveLength(1);
    });
    const firstHello = sentPackets.find((p) => p.kind === "control" && p.message.type === "hello");
    expect(firstHello?.kind === "control" && firstHello.message.type === "hello" ? firstHello.message.capabilities : null).toEqual({
      codecs: ["h264"],
      jpeg: true,
      maxWidth: 1920,
      maxHeight: 1080,
    });

    // Identical capability report emits 0 duplicate hellos.
    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    expect(sentPackets.filter((p) => p.kind === "control" && p.message.type === "hello")).toHaveLength(1);

    publisher.syncComputerTargets({
      connectionId: "home",
      targets: [{ targetId: "win-1", hasTrack: true, minimized: false, offscreen: false }],
    });

    // 4. Real public hub negotiation (`negotiateRemoteStreamTarget`) yields H.264 on the very first demand!
    const viewerDemands = [{ capabilities: { codecs: ["h264"], jpeg: true } as RemoteStreamCapabilities, quality: "balanced" as const }];
    const initialPubCaps =
      firstHello?.kind === "control" && firstHello.message.type === "hello"
        ? firstHello.message.capabilities
        : { codecs: [], jpeg: true };
    const firstNegotiated = negotiateRemoteStreamTarget(initialPubCaps, viewerDemands);
    expect(firstNegotiated).toEqual({ mode: "h264" });

    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "computer-use",
          targetId: "win-1",
          viewerCount: 1,
          mode: firstNegotiated.mode,
          quality: "balanced",
          keyframeRequestSeq: 1,
        },
      }),
    );
    const firstVideoCmd = emittedCommands.find((c) => c.op === "start-video" && c.targetId === "win-1");
    expect(firstVideoCmd).toMatchObject({ op: "start-video", channel: "computer-use", targetId: "win-1", codec: "h264" });

    // 5. Real runtime fallback MUST stay locked for the active demand even if capabilities change later.
    if (firstVideoCmd?.op !== "start-video") {
      throw new Error("expected start-video command");
    }
    publisher.reportTargetEvent({
      streamKey: firstVideoCmd.streamKey,
      streamEpoch: firstVideoCmd.streamEpoch,
      event: "encoder-failed",
      codec: "h264",
      reason: "encoder-error",
    });
    expect(emittedCommands.some((c) => c.op === "start-jpeg" && c.targetId === "win-1" && c.reason === "encoder-error")).toBe(true);

    const updatedCaps: RemoteStreamCapabilities = { codecs: ["vp9", "h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 };
    publisher.reportCapabilities(updatedCaps);
    expect(sentPackets.filter((p) => p.kind === "control" && p.message.type === "hello")).toHaveLength(2);

    // Real hub (`contract.ts:681`) keeps active JPEG locked for the same demand; publisher must NOT promote back to video.
    const dualCodecViewer = [{ capabilities: { codecs: ["h264", "vp9"], jpeg: true } as RemoteStreamCapabilities, quality: "balanced" as const }];
    const sameDemandReeval = negotiateRemoteStreamTarget(updatedCaps, dualCodecViewer, {
      active: true,
      mode: "jpeg",
      fallbackReason: "encoder-error",
    });
    expect(sameDemandReeval).toEqual({ mode: "jpeg", fallbackReason: "encoder-error" });
    const videoCountBeforeSameDemand = emittedCommands.filter((c) => c.op === "start-video").length;
    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "computer-use",
          targetId: "win-1",
          viewerCount: 1,
          mode: sameDemandReeval.mode,
          quality: "balanced",
          keyframeRequestSeq: 1,
        },
      }),
    );
    expect(emittedCommands.filter((c) => c.op === "start-video")).toHaveLength(videoCountBeforeSameDemand);

    // Only a brand-new demand (after viewerCount drops to 0) negotiates a healthy codec (`vp9`) again.
    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "computer-use",
          targetId: "win-1",
          viewerCount: 0,
          mode: "jpeg",
          quality: "balanced",
          keyframeRequestSeq: 1,
        },
      }),
    );
    const freshDemand = negotiateRemoteStreamTarget(updatedCaps, dualCodecViewer);
    expect(freshDemand).toEqual({ mode: "vp9" });
    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "computer-use",
          targetId: "win-1",
          viewerCount: 1,
          mode: freshDemand.mode,
          quality: "balanced",
          keyframeRequestSeq: 2,
        },
      }),
    );
    expect(emittedCommands.filter((c) => c.op === "start-video")).toHaveLength(videoCountBeforeSameDemand + 1);
    expect(emittedCommands.filter((c) => c.op === "start-video").at(-1)).toMatchObject({
      op: "start-video",
      targetId: "win-1",
      codec: "vp9",
    });

    publisher.dispose();
  });

  it("falls back to jpeg-only publisher hello when probe times out, and cancels pending probe timer on dispose", async () => {
    const runProbeCase = async (disposeBeforeTimeout: boolean) => {
      const scheduled: Array<{ readonly id: number; readonly delayMs: number; readonly callback: () => void; cancelled: boolean }> = [];
      let nextTimerId = 1;
      let openCount = 0;
      const hellos: RemoteStreamCapabilities[] = [];

      const publisher = createRemoteStreamPublisher({
        openPublisherSocket: async () => {
          openCount += 1;
          let open = true;
          return {
            send(data) {
              if (!open || typeof data === "string") return false;
              const decoded = decodeRemoteStreamPacket(data);
              if (decoded.ok && decoded.packet.kind === "control" && decoded.packet.message.type === "hello") {
                hellos.push(decoded.packet.message.capabilities);
              }
              return true;
            },
            close() {
              open = false;
            },
            isOpen: () => open,
          };
        },
        resolveConnection: () => ({ id: "home", origin: "http://127.0.0.1:41234", requiresJoin: false, approved: true, closed: false }),
        resolveConnectionIdByOrigin: () => "home",
        getConsoleContents: () => ({ isDestroyed: () => false } as unknown as WebContents),
        getBrowserView: () => null,
        setBrowserJpegFallback: () => {},
        emitCommand: () => {},
        userAgent: () => "FleetDesktop Electron/43.1.0",
        capabilityProbeTimeoutMs: 1_500,
        schedule: (callback, delayMs) => {
          const entry = { id: nextTimerId++, delayMs, callback, cancelled: false };
          scheduled.push(entry);
          return entry.id as unknown as ReturnType<typeof setTimeout>;
        },
        cancel: (handle) => {
          const entry = scheduled.find((item) => item.id === (handle as unknown as number));
          if (entry) entry.cancelled = true;
        },
      });

      publisher.syncManagedConnections([makeManagedConn()]);
      expect(openCount).toBe(0);
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]!.delayMs).toBe(1_500);

      if (disposeBeforeTimeout) {
        publisher.dispose();
        expect(scheduled[0]!.cancelled).toBe(true);
        // Even if an external harness invokes a stale callback, disposed publisher never opens WS.
        scheduled[0]!.callback();
        expect(openCount).toBe(0);
        return { openCount, hellos };
      }

      scheduled[0]!.callback();
      await vi.waitFor(() => {
        expect(openCount).toBe(1);
        expect(hellos).toHaveLength(1);
      });
      publisher.dispose();
      return { openCount, hellos };
    };

    const timedOut = await runProbeCase(false);
    expect(timedOut.openCount).toBe(1);
    expect(timedOut.hellos[0]?.codecs).toEqual([]);
    expect(timedOut.hellos[0]?.jpeg).toBe(true);
    expect(
      negotiateRemoteStreamTarget(timedOut.hellos[0]!, [{ capabilities: { codecs: ["h264"], jpeg: true }, quality: "balanced" }]),
    ).toEqual({ mode: "jpeg", fallbackReason: "webcodecs-unsupported" });

    const disposedEarly = await runProbeCase(true);
    expect(disposedEarly.openCount).toBe(0);
    expect(disposedEarly.hellos).toHaveLength(0);
  });

  it("does not create ghost slots for zero-viewer demands and evicts ended missing-target slots (M14)", async () => {
    const sentPackets: RemoteStreamPacket[] = [];
    let hubOnMessage: ((data: Uint8Array | string) => void) | null = null;
    let socketOpen = false;

    const publisher = createRemoteStreamPublisher({
      openPublisherSocket: async ({ onMessage }) => {
        hubOnMessage = onMessage;
        socketOpen = true;
        return {
          send(data) {
            if (!socketOpen || typeof data === "string") return false;
            const decoded = decodeRemoteStreamPacket(data);
            if (decoded.ok) sentPackets.push(decoded.packet);
            return true;
          },
          close() { socketOpen = false; },
          isOpen: () => socketOpen,
        };
      },
      resolveConnection: (id) =>
        id === "home"
          ? { id: "home", origin: "http://127.0.0.1:41234", requiresJoin: false, approved: true, closed: false }
          : null,
      resolveConnectionIdByOrigin: (origin) => (origin === "http://127.0.0.1:41234" ? "home" : null),
      getConsoleContents: () => null,
      getBrowserView: () => null,
      setBrowserJpegFallback: () => {},
      emitCommand: () => {},
      emitRawFrame: () => {},
      userAgent: () => "FleetDesktop/1.0",
      fetch: (async () => new Response(null, { status: 404 })) as typeof fetch,
    });

    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true });
    publisher.syncManagedConnections([makeManagedConn()]);
    await vi.waitFor(() => expect(hubOnMessage).not.toBeNull());
    sentPackets.length = 0;

    // 1. viewerCount === 0 for unknown target must NOT create a slot.
    hubOnMessage!(encodeRemoteStreamPacket({
      kind: "control",
      message: {
        type: "target-demand",
        channel: "browser",
        targetId: "ghost-view",
        viewerCount: 0,
        mode: "jpeg",
        quality: "balanced",
        keyframeRequestSeq: 0,
      },
    }));
    publisher.onBrowserViewClosed("http://127.0.0.1:41234", "ghost-view");
    expect(sentPackets).toHaveLength(0);

    // 2. viewerCount > 0 for missing browser target emits ended once, then evicts the slot.
    hubOnMessage!(encodeRemoteStreamPacket({
      kind: "control",
      message: {
        type: "target-demand",
        channel: "browser",
        targetId: "missing-view",
        viewerCount: 1,
        mode: "jpeg",
        quality: "balanced",
        keyframeRequestSeq: 1,
      },
    }));
    const endedAfterDemand = sentPackets.filter(
      (p) => p.kind === "control" && p.message.type === "stream-state" && p.message.status === "ended",
    );
    expect(endedAfterDemand).toHaveLength(1);

    // Subsequent onBrowserViewClosed finds no retained slot and emits no duplicate packet.
    sentPackets.length = 0;
    publisher.onBrowserViewClosed("http://127.0.0.1:41234", "missing-view");
    expect(sentPackets).toHaveLength(0);

    publisher.dispose();
  });
});
