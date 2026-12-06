import type { WebContents, WebContentsView } from "electron";
import { describe, expect, it, vi } from "vitest";

import {
  REMOTE_STREAM_PROTOCOL_VERSION,
  type RemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";

import type { BridgeStreamSenderCommand } from "../bridge/stream-sender.js";
import type { BrowserStreamJpegFallbackOptions, BrowserViewStreamInfo } from "../src/browser-views.js";
import type { ManagedStreamWebSocket } from "../src/connection-socket-relay.js";
import { createRemoteStreamPublisher, parseJpegDimensions } from "../src/remote-stream-publisher.js";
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

describe("main-process RemoteStreamPublisher & window-policy tab capture guard", () => {
  it("parses JPEG SOF dimensions without full decode", () => {
    expect(parseJpegDimensions(makeSofJpeg(1280, 720))).toEqual({ width: 1280, height: 720 });
    expect(parseJpegDimensions(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();
  });

  it("coordinates browser watched-tab GPU capture with 1-shot reservation, zero concurrent CDP screencast, and fallback on emulated/unavailable views", async () => {
    let clockMs = 10_000;
    const emittedCommands: BridgeStreamSenderCommand[] = [];
    const sentPackets: RemoteStreamPacket[] = [];
    let hubOnMessage: ((data: Uint8Array | string) => void) | null = null;
    let socketOpen = false;
    const jpegFallbackCalls: Array<{ viewId: string; active: boolean }> = [];
    let activeJpegFallback: BrowserStreamJpegFallbackOptions | null = null;

    let viewInfo: BrowserViewStreamInfo | null = {
      view: { webContents: { isDestroyed: () => false } } as unknown as WebContentsView,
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
      userAgent: () => "FleetDesktop/1.0",
      getMediaSourceId: () => "tab:source-1",
      now: () => clockMs,
    });

    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    publisher.syncManagedConnections([makeManagedConn()]);
    await vi.waitFor(() => {
      expect(sentPackets.some((p) => p.kind === "control" && p.message.type === "hello")).toBe(true);
    });

    // Demand arrives BEFORE view is marked watching -> must NOT arm tab capture reservation yet!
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
    expect(publisher.isTabCaptureReservationActive()).toBe(false);
    expect(emittedCommands).toHaveLength(0);

    // Watch becomes active -> arms 1-shot reservation, emits start-video, and keeps CDP screencast OFF.
    viewInfo = { ...viewInfo, watching: true };
    publisher.onBrowserWatchChanged("http://127.0.0.1:41234", "view-1", true);
    expect(publisher.isTabCaptureReservationActive()).toBe(true);
    expect(emittedCommands).toHaveLength(1);
    expect(emittedCommands[0]).toMatchObject({
      op: "start-video",
      channel: "browser",
      targetId: "view-1",
      codec: "h264",
      mediaSourceId: "tab:source-1",
    });
    expect(jpegFallbackCalls.every((c) => c.active === false)).toBe(true);
    const streamKey = emittedCommands[0]!.streamKey;

    // Renderer clears reservation right after getUserMedia resolves.
    publisher.clearTabCapture(streamKey);
    expect(publisher.isTabCaptureReservationActive()).toBe(false);

    // Security boundary on sendPacket: rejects forged control packets, stale epochs, and wrong targets.
    const forgedControl = encodeRemoteStreamPacket({
      kind: "control",
      message: {
        type: "hello",
        version: REMOTE_STREAM_PROTOCOL_VERSION,
        capabilities: { codecs: ["h264"], jpeg: true },
      },
    });
    expect(publisher.sendPacket({ streamKey, packet: forgedControl })).toEqual({ ok: false });

    const wrongEpochChunk = encodeRemoteStreamPacket({
      kind: "video-chunk",
      header: {
        channel: "browser",
        targetId: "view-1",
        streamEpoch: 99,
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
    expect(publisher.sendPacket({ streamKey, packet: wrongEpochChunk })).toEqual({ ok: false });

    const validChunk = encodeRemoteStreamPacket({
      kind: "video-chunk",
      header: {
        channel: "browser",
        targetId: "view-1",
        streamEpoch: 1,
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
      streamEpoch: 1,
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

  it("window-policy permits video-only media strictly while tab capture reservation is active and blocks audio or subframes", () => {
    let reservationActive = false;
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
      isTabCaptureReservationActive: () => reservationActive,
    });

    const requestPerm = (wc: unknown, permission: string, details: Record<string, unknown>): boolean => {
      let granted = false;
      requestHandler!(wc, permission, (allowed) => {
        granted = allowed;
      }, details);
      return granted;
    };

    const mainUrl = "fleet-desktop://app/index.html";
    // Inactive reservation -> denied.
    expect(checkHandler!(fakeContents, "media", "fleet-desktop://app", { requestingUrl: mainUrl, isMainFrame: true, mediaType: "video" })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: mainUrl, isMainFrame: true, mediaTypes: ["video"] })).toBe(false);

    // Active reservation -> video-only on mainFrame allowed; audio, subframe, and wrong origin STILL denied!
    reservationActive = true;
    expect(checkHandler!(fakeContents, "media", "fleet-desktop://app", { requestingUrl: mainUrl, isMainFrame: true, mediaType: "video" })).toBe(true);
    expect(requestPerm(fakeContents, "media", { requestingUrl: mainUrl, isMainFrame: true, mediaTypes: ["video"] })).toBe(true);

    expect(checkHandler!(fakeContents, "media", "fleet-desktop://app", { requestingUrl: mainUrl, isMainFrame: true, mediaType: "audio" })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: mainUrl, isMainFrame: true, mediaTypes: ["video", "audio"] })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: mainUrl, isMainFrame: false, mediaTypes: ["video"] })).toBe(false);
    expect(requestPerm(fakeContents, "media", { requestingUrl: "https://evil.example/", isMainFrame: true, mediaTypes: ["video"] })).toBe(false);
    expect(requestPerm({}, "media", { requestingUrl: mainUrl, isMainFrame: true, mediaTypes: ["video"] })).toBe(false);
  });

  it("retries after an initial publisher socket open rejection, deduplicates identical hello updates, and upgrades from startup webcodecs-unsupported fallback when codecs arrive", async () => {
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
    await vi.waitFor(() => {
      expect(openAttempts).toBe(1);
      expect(scheduled.filter((s) => !s.cancelled)).toHaveLength(1);
    });
    expect(scheduled[0]!.delayMs).toBeGreaterThan(0);

    // Fire the scheduled reconnect -> 2nd attempt succeeds and sends exactly 1 initial hello.
    scheduled[0]!.callback();
    await vi.waitFor(() => {
      expect(openAttempts).toBe(2);
      expect(sentPackets.filter((p) => p.kind === "control" && p.message.type === "hello")).toHaveLength(1);
    });

    publisher.syncComputerTargets({
      connectionId: "home",
      targets: [{ targetId: "win-1", hasTrack: true, minimized: false, offscreen: false }],
    });

    // Startup demand arrives before renderer finishes probing codecs -> falls back with webcodecs-unsupported.
    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "computer-use",
          targetId: "win-1",
          viewerCount: 1,
          mode: "jpeg",
          quality: "balanced",
          keyframeRequestSeq: 1,
        },
      }),
    );

    // Identical capabilities must NOT emit duplicate hello packets.
    publisher.reportCapabilities({ codecs: [], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    expect(sentPackets.filter((p) => p.kind === "control" && p.message.type === "hello")).toHaveLength(1);

    // Once renderer reports real H.264 support, publisher sends 1 updated hello and unlocks startup fallback.
    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    expect(sentPackets.filter((p) => p.kind === "control" && p.message.type === "hello")).toHaveLength(2);
    // Repeated identical report emits 0 additional hellos.
    publisher.reportCapabilities({ codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 });
    expect(sentPackets.filter((p) => p.kind === "control" && p.message.type === "hello")).toHaveLength(2);

    // Hub re-negotiates demand to h264 -> publisher immediately emits start-video for win-1.
    hubOnMessage!(
      encodeRemoteStreamPacket({
        kind: "control",
        message: {
          type: "target-demand",
          channel: "computer-use",
          targetId: "win-1",
          viewerCount: 1,
          mode: "h264",
          quality: "balanced",
          keyframeRequestSeq: 2,
        },
      }),
    );
    expect(emittedCommands.some((c) => c.op === "start-video" && c.channel === "computer-use" && c.targetId === "win-1" && c.codec === "h264")).toBe(true);

    publisher.dispose();
  });
});
