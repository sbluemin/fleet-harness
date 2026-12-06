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
    const firstEpoch = emittedCommands[0]!.op === "start-video" ? emittedCommands[0]!.streamEpoch : 0;
    expect(firstEpoch).toBeGreaterThan(0);

    // Delayed clearTabCapture from a different/stale streamEpoch MUST NOT erase the active reservation!
    publisher.clearTabCapture(streamKey, firstEpoch + 99);
    expect(publisher.isTabCaptureReservationActive()).toBe(true);

    // Matching epoch clears reservation cleanly right after getUserMedia resolves.
    publisher.clearTabCapture(streamKey, firstEpoch);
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
});
