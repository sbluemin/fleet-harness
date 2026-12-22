import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { readConsoleLockFile } from "@fleet-console/lifecycle";
import {
  DESKTOP_BROWSER_OWNER_HEADER,
  DESKTOP_DEVELOPMENT_ENV,
  DESKTOP_OWNER_ID_ENV,
  DESKTOP_OWNER_KIND_ENV,
  DESKTOP_PROTOCOL_VERSION,
  DESKTOP_PROTOCOL_VERSION_ENV,
  DESKTOP_RESOURCE_ROOT_ENV,
} from "@fleet-console/protocol/desktop";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";
import {
  REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
  REMOTE_STREAM_PROTOCOL_VERSION,
  REMOTE_STREAM_PUBLISHER_WS_PATH,
  REMOTE_STREAM_VIEWER_TICKET_PATH,
  REMOTE_STREAM_VIEWER_WS_PATH,
  type RemoteStreamCapabilities,
  type RemoteStreamChannel,
  type RemoteStreamControlMessage,
  type RemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";

import { createConsoleServer, type ConsoleServer } from "../core/host/bootstrap/server.js";
import { DesktopEngine } from "../features/browser/host/desktop-engine.js";
import { createBrowserRemoteStreamAdapter } from "../features/browser/host/remote-stream-adapter.js";
import { BrowserService } from "../features/browser/host/service.js";
import { REMOTE_PREVIEW_MAX_SESSIONS } from "../features/computer-use/host/remote-preview.js";
import { createComputerUseRemoteStreamAdapter } from "../features/computer-use/host/remote-stream-adapter.js";
import { parseAccessLink } from "../features/remote-access/host/access-link.js";
import {
  REMOTE_STREAM_SOCKET_OPEN,
  RemoteStreamHub,
  createRemoteStreamTicketRegistry,
  createRemoteStreamTransport,
  type RemoteStreamSocket,
  type RemoteStreamViewerContext,
} from "../foundation/remote-stream/index.js";

class MockStreamSocket extends EventEmitter implements RemoteStreamSocket {
  readyState = REMOTE_STREAM_SOCKET_OPEN;
  bufferedAmount = 0;
  readonly sent: RemoteStreamPacket[] = [];
  readonly rawSent: Uint8Array[] = [];
  closedCode: number | undefined;
  closedReason: string | undefined;

  send(data: Uint8Array | Buffer): void {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.rawSent.push(new Uint8Array(bytes));
    const decoded = decodeRemoteStreamPacket(bytes);
    if (!decoded.ok) throw new Error(`hub emitted invalid wire packet: ${decoded.error}`);
    this.sent.push(decoded.packet);
  }

  close(code?: number, reason?: string): void {
    if (this.readyState !== REMOTE_STREAM_SOCKET_OPEN) return;
    this.readyState = 3;
    this.closedCode = code;
    this.closedReason = reason;
    this.emit("close");
  }

  receive(packet: RemoteStreamPacket): void {
    const encoded = encodeRemoteStreamPacket(packet);
    this.emit("message", Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength), true);
  }

  receiveRaw(bytes: Uint8Array, isBinary = true): void {
    this.emit("message", Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), isBinary);
  }
}

const jpegBytes = (marker: number): Uint8Array => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, marker, 0xff, 0xd9]);
const videoBytes = (marker: number): Uint8Array => new Uint8Array([0x00, 0x00, 0x00, 0x01, marker]);

function hello(capabilities: RemoteStreamCapabilities): RemoteStreamPacket {
  return { kind: "control", message: { type: "hello", version: REMOTE_STREAM_PROTOCOL_VERSION, capabilities } };
}

function decoderConfig(channel: RemoteStreamChannel, targetId: string, streamEpoch = 1, codec: "h264" | "vp9" = "h264"): RemoteStreamPacket {
  return {
    kind: "decoder-config",
    header: {
      channel,
      targetId,
      streamEpoch,
      codec,
      codecString: codec === "h264" ? "avc1.42001f" : "vp09.00.10.08",
      codedWidth: 1280,
      codedHeight: 720,
      cssWidth: 640,
      cssHeight: 360,
      avcFormat: "annexb",
    },
    description: new Uint8Array([1, 2, 3, 4]),
  };
}

function videoChunk(
  channel: RemoteStreamChannel,
  targetId: string,
  seq: number,
  chunkType: "key" | "delta",
  streamEpoch = 1,
  codec: "h264" | "vp9" = "h264",
): RemoteStreamPacket {
  return {
    kind: "video-chunk",
    header: {
      channel,
      targetId,
      streamEpoch,
      seq,
      codec,
      chunkType,
      timestampUs: seq * 33_333,
      capturedAtMs: 1_700_000_000_000 + seq * 33,
      width: 1280,
      height: 720,
      cssWidth: 640,
      cssHeight: 360,
    },
    data: videoBytes(seq & 0xff),
  };
}

function jpegFrame(channel: RemoteStreamChannel, targetId: string, seq: number, streamEpoch = 1): RemoteStreamPacket {
  return {
    kind: "jpeg",
    header: {
      channel,
      targetId,
      streamEpoch,
      seq,
      capturedAtMs: 1_700_000_000_000 + seq * 50,
      width: 1280,
      height: 720,
      cssWidth: 640,
      cssHeight: 360,
    },
    data: jpegBytes(seq & 0xff),
  };
}

function viewerContext(overrides: Partial<RemoteStreamViewerContext> = {}): RemoteStreamViewerContext {
  return {
    viewerId: overrides.viewerId ?? `viewer-${Math.random().toString(36).slice(2, 8)}`,
    audience: overrides.audience ?? "remote",
    sessionHandle: overrides.sessionHandle === undefined ? "session-1" : overrides.sessionHandle,
    access: overrides.access === undefined ? "full" : overrides.access,
    client: overrides.client ?? "desktop",
    canViewBrowser: overrides.canViewBrowser ?? true,
    isLive: overrides.isLive ?? (() => true),
    touch: overrides.touch ?? (() => true),
  };
}

function controlMessages(socket: MockStreamSocket): RemoteStreamControlMessage[] {
  return socket.sent
    .filter((packet): packet is Extract<RemoteStreamPacket, { readonly kind: "control" }> => packet.kind === "control")
    .map((packet) => packet.message);
}

const cleanupFns: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()!();
  }
  vi.restoreAllMocks();
});

describe("RemoteStreamHub core scheduling, negotiation, backpressure, and recovery", () => {
  it("isolates slow-viewer delta drops, recovers on fresh keyframe, and never attaches mid-GOP deltas after a cached past keyframe", () => {
    let now = 1_000;
    const hub = new RemoteStreamHub({
      now: () => now,
      deltaBackpressureBytes: 1024,
      keyframeBackpressureBytes: 4096,
      keyframeThrottleMs: 400,
    });
    hub.registerAdapter({
      channel: "computer-use",
      authorizeViewer: (_viewer, targetId) => ({ ok: true, publisherTargetId: targetId }),
      authorizePublisher: (_pub, targetId) => ({ ok: true, viewerTargetId: targetId }),
    });

    const pub = new MockStreamSocket();
    hub.attachPublisher(pub, { publisherId: "pub-1", authorizedChannels: new Set(["computer-use"]) });
    pub.receive(hello({ codecs: ["h264", "vp9"], jpeg: true }));

    const fast = new MockStreamSocket();
    const slow = new MockStreamSocket();
    hub.attachViewer(fast, viewerContext({ viewerId: "fast", sessionHandle: "s-fast" }));
    hub.attachViewer(slow, viewerContext({ viewerId: "slow", sessionHandle: "s-slow" }));
    fast.receive(hello({ codecs: ["h264", "vp9"], jpeg: true }));
    slow.receive(hello({ codecs: ["h264", "vp9"], jpeg: true }));

    fast.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1", quality: "high" } });
    slow.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1", quality: "balanced" } });

    const demands = controlMessages(pub).filter((m) => m.type === "target-demand");
    expect(demands.at(-1)).toMatchObject({
      channel: "computer-use",
      targetId: "win-1",
      viewerCount: 2,
      mode: "h264",
      quality: "high",
    });

    pub.receive(decoderConfig("computer-use", "win-1", 1, "h264"));
    pub.receive(videoChunk("computer-use", "win-1", 1, "key", 1, "h264"));
    pub.receive(videoChunk("computer-use", "win-1", 2, "delta", 1, "h264"));

    // Slow viewer hits delta backpressure; fast viewer must keep receiving every delta without stalling or falling back to JPEG.
    slow.bufferedAmount = 2048;
    now += 500;
    pub.receive(videoChunk("computer-use", "win-1", 3, "delta", 1, "h264"));
    pub.receive(videoChunk("computer-use", "win-1", 4, "delta", 1, "h264"));

    // Even after buffer drains, slow viewer MUST NOT receive delta 5 because deltas 3..4 were missed.
    slow.bufferedAmount = 0;
    pub.receive(videoChunk("computer-use", "win-1", 5, "delta", 1, "h264"));

    // Hub requested a keyframe for backpressure without falling back to JPEG.
    const keyReqs = controlMessages(pub).filter((m) => m.type === "request-keyframe");
    expect(keyReqs).toHaveLength(1);
    expect(keyReqs[0]).toMatchObject({ targetId: "win-1", reason: "backpressure" });
    expect(controlMessages(fast).some((m) => m.type === "stream-state" && m.mode === "jpeg")).toBe(false);

    // Late joiner subscribes mid-GOP (after key 1 + deltas 2..5): must receive config, NOT key 1 followed by delta 6!
    const late = new MockStreamSocket();
    hub.attachViewer(late, viewerContext({ viewerId: "late", sessionHandle: "s-late" }));
    late.receive(hello({ codecs: ["h264"], jpeg: true }));
    late.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1" } });
    pub.receive(videoChunk("computer-use", "win-1", 6, "delta", 1, "h264"));

    // Next fresh keyframe (seq 7) recovers both slow and late viewers cleanly, then delta 8 reaches all three.
    pub.receive(videoChunk("computer-use", "win-1", 7, "key", 1, "h264"));
    pub.receive(videoChunk("computer-use", "win-1", 8, "delta", 1, "h264"));

    const videoSeqs = (sock: MockStreamSocket) =>
      sock.sent
        .filter((p): p is Extract<RemoteStreamPacket, { readonly kind: "video-chunk" }> => p.kind === "video-chunk")
        .map((p) => `${p.header.chunkType}:${p.header.seq}`);

    expect(videoSeqs(fast)).toEqual(["key:1", "delta:2", "delta:3", "delta:4", "delta:5", "delta:6", "key:7", "delta:8"]);
    expect(videoSeqs(slow)).toEqual(["key:1", "delta:2", "key:7", "delta:8"]);
    expect(videoSeqs(late)).toEqual(["key:7", "delta:8"]);
    expect(late.sent.some((p) => p.kind === "decoder-config")).toBe(true);
  });

  it("delivers an intact static-screen cached keyframe immediately to a late viewer when no intermediate deltas exist", () => {
    const hub = new RemoteStreamHub();
    hub.registerAdapter({
      channel: "computer-use",
      authorizeViewer: (_v, id) => ({ ok: true, publisherTargetId: id }),
      authorizePublisher: (_p, id) => ({ ok: true, viewerTargetId: id }),
    });
    const pub = new MockStreamSocket();
    hub.attachPublisher(pub, { publisherId: "pub", authorizedChannels: new Set(["computer-use"]) });
    pub.receive(hello({ codecs: ["h264"], jpeg: true }));

    const v1 = new MockStreamSocket();
    hub.attachViewer(v1, viewerContext({ viewerId: "v1", sessionHandle: "s1" }));
    v1.receive(hello({ codecs: ["h264"], jpeg: true }));
    v1.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-static" } });

    pub.receive(decoderConfig("computer-use", "win-static", 1, "h264"));
    pub.receive(videoChunk("computer-use", "win-static", 1, "key", 1, "h264"));

    // Static screen: no deltas arrived after key 1, so v2 gets key 1 immediately and contiguous delta 2 next.
    const v2 = new MockStreamSocket();
    hub.attachViewer(v2, viewerContext({ viewerId: "v2", sessionHandle: "s2" }));
    v2.receive(hello({ codecs: ["h264"], jpeg: true }));
    v2.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-static" } });
    pub.receive(videoChunk("computer-use", "win-static", 2, "delta", 1, "h264"));

    const v2Chunks = v2.sent
      .filter((p): p is Extract<RemoteStreamPacket, { readonly kind: "video-chunk" }> => p.kind === "video-chunk")
      .map((p) => `${p.header.chunkType}:${p.header.seq}`);
    expect(v2Chunks).toEqual(["key:1", "delta:2"]);
  });

  it("uses single encoding per target and scopes mixed-codec or viewer-reported fallback to that target only", () => {
    const hub = new RemoteStreamHub();
    hub.registerAdapter({
      channel: "computer-use",
      authorizeViewer: (_v, id) => ({ ok: true, publisherTargetId: id }),
      authorizePublisher: (_p, id) => ({ ok: true, viewerTargetId: id }),
    });
    const pub = new MockStreamSocket();
    hub.attachPublisher(pub, { publisherId: "pub", authorizedChannels: new Set(["computer-use"]) });
    pub.receive(hello({ codecs: ["h264", "vp9"], jpeg: true }));

    const h264Viewer = new MockStreamSocket();
    const vp9Viewer = new MockStreamSocket();
    hub.attachViewer(h264Viewer, viewerContext({ viewerId: "v-h264", sessionHandle: "s1" }));
    hub.attachViewer(vp9Viewer, viewerContext({ viewerId: "v-vp9", sessionHandle: "s2" }));
    h264Viewer.receive(hello({ codecs: ["h264"], jpeg: true }));
    vp9Viewer.receive(hello({ codecs: ["vp9"], jpeg: true }));

    // win-a and win-b both start in h264 for h264Viewer.
    h264Viewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-a" } });
    h264Viewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-b" } });

    // vp9Viewer joins win-a only -> no common codec on win-a -> win-a falls back to jpeg; win-b stays h264!
    vp9Viewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-a" } });

    const latestFor = (id: string) =>
      [...controlMessages(pub)]
        .filter((m): m is Extract<RemoteStreamControlMessage, { readonly type: "target-demand" }> => m.type === "target-demand")
        .reverse()
        .find((d) => d.targetId === id);
    expect(latestFor("win-a")).toMatchObject({ mode: "jpeg", fallbackReason: "codec-unsupported", viewerCount: 2 });
    expect(latestFor("win-b")).toMatchObject({ mode: "h264", viewerCount: 1 });

    // Even after vp9Viewer unsubscribes, win-a stays locked in jpeg while active demand continues (no oscillation).
    vp9Viewer.receive({ kind: "control", message: { type: "unsubscribe", channel: "computer-use", targetId: "win-a" } });
    expect(latestFor("win-a")).toMatchObject({ mode: "jpeg", viewerCount: 1 });

    // Authorized viewer reporting real decode error on win-b transitions win-b to jpeg.
    h264Viewer.receive({
      kind: "control",
      message: { type: "fallback-request", channel: "computer-use", targetId: "win-b", mode: "jpeg", reason: "decoder-error", codec: "h264" },
    });
    expect(latestFor("win-b")).toMatchObject({ mode: "jpeg", fallbackReason: "decoder-error", viewerCount: 1 });
  });

  it("lets affected viewers reopen after publisher transport loss without replaying the old generation", () => {
    const hub = new RemoteStreamHub();
    hub.registerAdapter({ channel: "computer-use", authorizeViewer: (_v, id) => ({ ok: true, publisherTargetId: id }), authorizePublisher: (_p, id) => ({ ok: true, viewerTargetId: id }) });
    const caps = { codecs: ["h264"] as const, jpeg: true as const };
    const publisher = () => {
      const ws = new MockStreamSocket();
      hub.attachPublisher(ws, { publisherId: "manager", authorizedChannels: new Set(["computer-use"]), isLive: () => true });
      ws.receive(hello(caps));
      return ws;
    };
    const watch = () => {
      const ws = new MockStreamSocket();
      hub.attachViewer(ws, viewerContext());
      ws.receive(hello(caps));
      ws.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1" } });
      return ws;
    };
    const first = publisher();
    const viewer = watch();
    first.receive(decoderConfig("computer-use", "win-1", 5));
    first.receive(videoChunk("computer-use", "win-1", 1, "key", 5));
    first.close();
    expect(hub.hasCachedMedia("computer-use", "win-1")).toBe(false);
    expect(viewer.closedCode).toBe(1012); // existing clients reacquire a ticket on transport close
    const fresh = watch();
    const resumed = publisher();
    expect(controlMessages(resumed)).toContainEqual(expect.objectContaining({ type: "target-demand", targetId: "win-1", viewerCount: 1 }));
    resumed.receive(decoderConfig("computer-use", "win-1", 1));
    resumed.receive(videoChunk("computer-use", "win-1", 1, "key", 1));
    expect(fresh.sent.filter(p => p.kind === "video-chunk").map(p => p.header.streamEpoch)).toEqual([1]);
    hub.dispose();
  });

  it("stops an open publisher immediately when manager proof is revoked and purges epochs, caches, and demands on revocation or replacement", () => {
    const demandHistory: Array<{ targetId: string; viewerCount: number }> = [];
    const hub = new RemoteStreamHub();
    hub.registerAdapter({
      channel: "computer-use",
      authorizeViewer: (_v, id) => ({ ok: true, publisherTargetId: id }),
      authorizePublisher: (_p, id) => ({ ok: true, viewerTargetId: id }),
      onTargetDemandChanged: (targetId, demand) => demandHistory.push({ targetId, viewerCount: demand.viewerCount }),
    });

    // 1. Live proof revocation on an already-open publisher socket.
    let managerProofLive = true;
    const pub1 = new MockStreamSocket();
    hub.attachPublisher(pub1, {
      publisherId: "pub-1",
      authorizedChannels: new Set(["computer-use"]),
      isLive: () => managerProofLive,
    });
    pub1.receive(hello({ codecs: ["h264"], jpeg: true }));

    const viewer = new MockStreamSocket();
    hub.attachViewer(viewer, viewerContext({ viewerId: "v-1", sessionHandle: "s-1" }));
    viewer.receive(hello({ codecs: ["h264"], jpeg: true }));
    viewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1" } });

    pub1.receive(decoderConfig("computer-use", "win-1", 5, "h264"));
    pub1.receive(videoChunk("computer-use", "win-1", 1, "key", 5, "h264"));
    expect(hub.hasCachedMedia("computer-use", "win-1")).toBe(true);
    expect(hub.targetViewerCount("computer-use", "win-1")).toBe(1);

    // Proof is revoked; the open publisher attempts to emit another frame -> must be rejected, socket closed, and all state purged.
    managerProofLive = false;
    const viewerSentBefore = viewer.sent.length;
    pub1.receive(videoChunk("computer-use", "win-1", 2, "delta", 5, "h264"));

    expect(pub1.readyState).toBe(3);
    expect(pub1.closedCode).toBe(1008);
    expect(pub1.closedReason).toBe("publisher_revoked");
    expect(hub.hasCachedMedia("computer-use", "win-1")).toBe(false);
    expect(hub.targetViewerCount("computer-use", "win-1")).toBe(0);
    expect(demandHistory.at(-1)).toEqual({ targetId: "win-1", viewerCount: 0 });
    expect(viewer.sent.slice(viewerSentBefore)).toEqual([
      {
        kind: "control",
        message: {
          type: "stream-state",
          channel: "computer-use",
          targetId: "win-1",
          streamEpoch: 5,
          mode: "h264",
          status: "ended",
          reason: "publisher-disconnected",
        },
      },
    ]);

    // 2. Publisher replacement / supersede purges prior epoch (5), cached media, viewer subscriptions, and demands so new publisher starts cleanly at epoch 1.
    const pub2 = new MockStreamSocket();
    hub.attachPublisher(pub2, { publisherId: "pub-2", authorizedChannels: new Set(["computer-use"]), isLive: () => true });
    pub2.receive(hello({ codecs: ["h264"], jpeg: true }));
    viewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1" } });
    pub2.receive(decoderConfig("computer-use", "win-1", 5, "h264"));
    pub2.receive(videoChunk("computer-use", "win-1", 1, "key", 5, "h264"));
    expect(hub.hasCachedMedia("computer-use", "win-1")).toBe(true);

    const pub3 = new MockStreamSocket();
    hub.attachPublisher(pub3, { publisherId: "pub-3", authorizedChannels: new Set(["computer-use"]), isLive: () => true });
    expect(pub2.readyState).toBe(3);
    expect(pub2.closedCode).toBe(1000);
    expect(pub2.closedReason).toBe("superseded");
    expect(hub.hasCachedMedia("computer-use", "win-1")).toBe(false);
    expect(hub.targetViewerCount("computer-use", "win-1")).toBe(0);
    expect(demandHistory.at(-1)).toEqual({ targetId: "win-1", viewerCount: 0 });
    expect(controlMessages(viewer).at(-1)).toMatchObject({
      type: "stream-state",
      channel: "computer-use",
      targetId: "win-1",
      status: "ended",
      reason: "superseded",
    });

    // Late frames from superseded pub2 are ignored, while pub3 starts fresh at streamEpoch = 1.
    pub2.receive(videoChunk("computer-use", "win-1", 2, "delta", 5, "h264"));
    expect(hub.hasCachedMedia("computer-use", "win-1")).toBe(false);

    pub3.receive(hello({ codecs: ["h264"], jpeg: true }));
    viewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1" } });
    pub3.receive(decoderConfig("computer-use", "win-1", 1, "h264"));
    pub3.receive(videoChunk("computer-use", "win-1", 1, "key", 1, "h264"));
    const lastVideo = [...viewer.sent]
      .reverse()
      .find((p): p is Extract<RemoteStreamPacket, { readonly kind: "video-chunk" }> => p.kind === "video-chunk");
    expect(lastVideo?.header).toMatchObject({ targetId: "win-1", streamEpoch: 1, seq: 1, chunkType: "key" });
  });
});

describe("Browser and Computer Use host adapters", () => {
  it("maps browser tabId <-> viewId, isolates tabs, syncs DesktopEngine watches, and revokes on close", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    engine.relay("manager", { hello: { product: "Chrome/1", userAgent: "Mozilla/5.0", hostLabel: "studio", platform: "darwin", accessPath: "loopback" } });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: engine.connected,
        reason: engine.connected ? null : "desktop_required",
        host: engine.connected ? "manager" : null,
        executionHost: { managed: true, connected: engine.connected, status: engine.connected ? "connected" : "manager_disconnected", hostLabel: "studio", platform: "darwin", accessPath: "loopback" },
      }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });

    const autoRelay = setInterval(() => {
      const snap = engine.snapshot();
      for (const view of snap.views) {
        engine.relay("manager", { attached: [view.id], sizes: [{ viewId: view.id, width: 1280, height: 720, scale: 1 }] });
      }
      for (const cmd of snap.commands) {
        engine.relay("manager", {
          results: [{
            id: cmd.id,
            result: cmd.method === "Page.getNavigationHistory" ? { currentIndex: 0, entries: [{ url: "https://example.com" }] } : {},
          }],
        });
      }
    }, 5);
    cleanupFns.push(() => clearInterval(autoRelay));

    const tab1 = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/1", "user");
    const tab2 = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/2", "user");
    const view1 = service.viewIdOfTab(BROWSER_GLOBAL_ID, tab1.id)!;
    const view2 = service.viewIdOfTab(BROWSER_GLOBAL_ID, tab2.id)!;
    expect(view1).not.toBe(tab1.id);

    const hub = new RemoteStreamHub();
    const browserAdapter = createBrowserRemoteStreamAdapter({
      hub,
      desktopEngine: engine,
      browserService: service,
      executionHost: () => service.availability().executionHost,
    });
    hub.registerAdapter(browserAdapter.adapter);

    const managerPub = new MockStreamSocket();
    hub.attachPublisher(managerPub, { publisherId: "mgr", authorizedChannels: new Set(["browser", "computer-use"]) });
    managerPub.receive(hello({ codecs: ["h264"], jpeg: true }));

    // Renderer-only publisher without manager proof MUST NOT publish browser frames.
    const rendererPub = new MockStreamSocket();
    hub.attachPublisher(rendererPub, { publisherId: "renderer", authorizedChannels: new Set(["computer-use"]) });

    const viewer = new MockStreamSocket();
    hub.attachViewer(viewer, viewerContext({ viewerId: "v-browser", access: "monitoring", canViewBrowser: true }));
    viewer.receive(hello({ codecs: ["h264"], jpeg: true }));

    // Subscribing directly with internal viewId is rejected (viewId is never a valid viewer key).
    viewer.receive({ kind: "control", message: { type: "subscribe", channel: "browser", targetId: view1 } });
    expect(controlMessages(viewer).at(-1)).toMatchObject({ type: "error", code: "target_unavailable", channel: "browser", targetId: view1 });

    // Subscribing with tab1.id maps to view1, updates DesktopEngine watch + quality.
    viewer.receive({ kind: "control", message: { type: "subscribe", channel: "browser", targetId: tab1.id, quality: "high" } });
    expect(engine.snapshot().watchedViewIds).toEqual([view1]);
    expect(engine.snapshot().viewerCapture).toBe("high");
    expect(controlMessages(managerPub).at(-1)).toMatchObject({ type: "target-demand", channel: "browser", targetId: view1, viewerCount: 1, quality: "high" });

    // Renderer publisher attempting to inject browser frames is rejected.
    rendererPub.receive(jpegFrame("browser", view1, 1, 1));
    expect(controlMessages(rendererPub).at(-1)).toMatchObject({ type: "error", code: "unauthorized", channel: "browser" });

    // Manager publishes view1 (delivered as tab1.id) and view2 (never crosses to tab1 viewer).
    managerPub.receive(decoderConfig("browser", view1, 1, "h264"));
    managerPub.receive(videoChunk("browser", view1, 1, "key", 1, "h264"));
    managerPub.receive(videoChunk("browser", view2, 1, "key", 1, "h264"));

    const receivedChunks = viewer.sent.filter((p): p is Extract<RemoteStreamPacket, { readonly kind: "video-chunk" }> => p.kind === "video-chunk");
    expect(receivedChunks).toHaveLength(1);
    expect(receivedChunks[0]!.header.targetId).toBe(tab1.id);

    // Closing tab1 immediately purges cache, sends ended to viewer, and releases DesktopEngine watch.
    await engine.send("Target.closeTarget", { targetId: view1 });
    expect(controlMessages(viewer).at(-1)).toMatchObject({ type: "stream-state", channel: "browser", targetId: tab1.id, status: "ended", reason: "target-closed" });
    expect(hub.hasCachedMedia("browser", view1)).toBe(false);
    expect(engine.snapshot().watchedViewIds).toEqual([]);
  });

  it("enforces Computer Use remote-only/full, sending, commodore+objective multi-window isolation, session cap, and revocation", () => {
    const viewerCounts: number[] = [];
    const hub = new RemoteStreamHub();
    const cuAdapter = createComputerUseRemoteStreamAdapter({
      hub,
      onViewersChanged: (count) => viewerCounts.push(count),
    });
    hub.registerAdapter(cuAdapter.adapter);

    const objTarget = { id: "win-obj", ownerKind: "objective" as const, objectiveId: "obj-1", commodoreId: "cmd-1", actor: "member-1" };
    const cmdTarget = { id: "win-cmd", ownerKind: "commodore" as const, objectiveId: null, commodoreId: "cmd-1", actor: "cmd-1" };
    cuAdapter.sync([objTarget, cmdTarget], true);

    const pub = new MockStreamSocket();
    hub.attachPublisher(pub, { publisherId: "cu-pub", authorizedChannels: new Set(["computer-use"]) });
    pub.receive(hello({ codecs: ["h264"], jpeg: true }));

    // Loopback viewer and monitoring viewer are both rejected.
    const loopbackViewer = new MockStreamSocket();
    hub.attachViewer(loopbackViewer, viewerContext({ viewerId: "v-local", audience: "local", sessionHandle: null, access: null }));
    loopbackViewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-obj" } });
    expect(controlMessages(loopbackViewer).at(-1)).toMatchObject({ type: "error", code: "unauthorized", detail: "remote_only" });

    const monitoringViewer = new MockStreamSocket();
    hub.attachViewer(monitoringViewer, viewerContext({ viewerId: "v-mon", audience: "remote", sessionHandle: "s-mon", access: "monitoring" }));
    monitoringViewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-obj" } });
    expect(controlMessages(monitoringViewer).at(-1)).toMatchObject({ type: "error", code: "unauthorized", detail: "preview_full_only" });

    // One remote full session subscribes to BOTH multi-window targets (objective + commodore chat) -> counts as 1 session.
    const fullViewer = new MockStreamSocket();
    hub.attachViewer(fullViewer, viewerContext({ viewerId: "v-full-1", audience: "remote", sessionHandle: "s-1", access: "full" }));
    fullViewer.receive(hello({ codecs: ["h264"], jpeg: true }));
    fullViewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-obj" } });
    fullViewer.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-cmd" } });
    expect(cuAdapter.viewers()).toBe(1);

    pub.receive(decoderConfig("computer-use", "win-obj", 1, "h264"));
    pub.receive(videoChunk("computer-use", "win-obj", 1, "key", 1, "h264"));
    pub.receive(decoderConfig("computer-use", "win-cmd", 1, "h264"));
    pub.receive(videoChunk("computer-use", "win-cmd", 1, "key", 1, "h264"));

    // Distinct session cap (REMOTE_PREVIEW_MAX_SESSIONS = 4): sessions 2..4 admitted, 5th rejected with busy.
    for (let i = 2; i <= REMOTE_PREVIEW_MAX_SESSIONS; i += 1) {
      const sock = new MockStreamSocket();
      hub.attachViewer(sock, viewerContext({ viewerId: `v-full-${i}`, audience: "remote", sessionHandle: `s-${i}`, access: "full" }));
      sock.receive(hello({ codecs: ["h264"], jpeg: true }));
      sock.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-cmd" } });
      expect(controlMessages(sock).some((m) => m.type === "subscribed")).toBe(true);
    }
    const overflow = new MockStreamSocket();
    hub.attachViewer(overflow, viewerContext({ viewerId: "v-full-overflow", audience: "remote", sessionHandle: "s-overflow", access: "full" }));
    overflow.receive({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-cmd" } });
    expect(controlMessages(overflow).at(-1)).toMatchObject({ type: "error", code: "busy", detail: "preview_busy" });

    // Removing win-obj ends ONLY win-obj; win-cmd keeps streaming without interruption!
    cuAdapter.sync([cmdTarget], true);
    expect(controlMessages(fullViewer).at(-1)).toMatchObject({ type: "stream-state", channel: "computer-use", targetId: "win-obj", status: "ended", reason: "target-closed" });
    expect(hub.hasCachedMedia("computer-use", "win-obj")).toBe(false);
    expect(hub.hasCachedMedia("computer-use", "win-cmd")).toBe(true);

    // Turning sending off immediately terminates win-cmd, purges cache, drops viewers to 0, and rejects further publishes.
    cuAdapter.sync([cmdTarget], false);
    expect(controlMessages(fullViewer).at(-1)).toMatchObject({ type: "stream-state", channel: "computer-use", targetId: "win-cmd", status: "ended", reason: "sending-disabled" });
    expect(hub.hasCachedMedia("computer-use", "win-cmd")).toBe(false);
    expect(cuAdapter.viewers()).toBe(0);
    expect(viewerCounts.at(-1)).toBe(0);
  });
});

describe("Remote stream WS wire transport (4 MiB payload + header/envelope) and Console server gates", () => {
  it("relays a full 4 MiB media payload + header + 16-byte FRS1 envelope over real ws without rejection", async () => {
    const hub = new RemoteStreamHub();
    hub.registerAdapter({
      channel: "computer-use",
      authorizeViewer: (_v, id) => ({ ok: true, publisherTargetId: id }),
      authorizePublisher: (_p, id) => ({ ok: true, viewerTargetId: id }),
    });
    const tickets = createRemoteStreamTicketRegistry();
    const transport = createRemoteStreamTransport({
      hub,
      tickets,
      resolveViewerTicketPrincipal: () => ({
        ok: true,
        context: { audience: "remote", sessionHandle: "s-4m", access: "full", client: "desktop", canViewBrowser: true },
      }),
      resolveViewerUpgradeBinding: () => ({ audience: "remote", sessionHandle: "s-4m" }),
      requestLifetime: () => ({ isLive: () => true, touch: () => true }),
      authorizePublisherUpgrade: () => ({
        authorizedChannels: new Set<RemoteStreamChannel>(["computer-use"]),
        isLive: () => true,
      }),
      writeJson: (res, status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      },
    });

    const srv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      void Promise.resolve(transport.handleTicketRoute({ req, res, pathname })).then((handled) => {
        if (!handled) { res.writeHead(404); res.end(); }
      });
    });
    srv.on("upgrade", (req, socket, head) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (transport.handleViewerUpgrade({ req, socket, head, pathname })) return;
      if (transport.handlePublisherUpgrade({ req, socket, head, pathname })) return;
      socket.destroy();
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    cleanupFns.push(async () => {
      transport.close();
      hub.dispose();
      await new Promise<void>((resolve) => { srv.closeAllConnections(); srv.close(() => resolve()); });
    });

    const port = (srv.address() as AddressInfo).port;
    const baseHttp = `http://127.0.0.1:${port}`;
    const baseWs = `ws://127.0.0.1:${port}`;

    // Ticket endpoint accepts both empty body and `{}` and rejects arbitrary non-empty fields.
    const emptyRes = await fetch(`${baseHttp}${REMOTE_STREAM_VIEWER_TICKET_PATH}`, { method: "POST" });
    expect(emptyRes.status).toBe(200);
    const { ticket } = await emptyRes.json() as { ticket: string };

    const objRes = await fetch(`${baseHttp}${REMOTE_STREAM_VIEWER_TICKET_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(objRes.status).toBe(200);

    const badRes = await fetch(`${baseHttp}${REMOTE_STREAM_VIEWER_TICKET_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetId: "win-1" }),
    });
    expect(badRes.status).toBe(400);

    const pubWs = new WebSocket(`${baseWs}${REMOTE_STREAM_PUBLISHER_WS_PATH}`);
    const viewerWs = new WebSocket(`${baseWs}${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=${encodeURIComponent(ticket)}`);
    cleanupFns.push(() => { pubWs.close(); viewerWs.close(); });
    await Promise.all([
      new Promise<void>((resolve, reject) => { pubWs.once("open", () => resolve()); pubWs.once("error", reject); }),
      new Promise<void>((resolve, reject) => { viewerWs.once("open", () => resolve()); viewerWs.once("error", reject); }),
    ]);

    const viewerInbox: RemoteStreamPacket[] = [];
    viewerWs.on("message", (data) => {
      const decoded = decodeRemoteStreamPacket(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      if (decoded.ok) viewerInbox.push(decoded.packet);
    });

    pubWs.send(encodeRemoteStreamPacket(hello({ codecs: ["h264"], jpeg: true })));
    viewerWs.send(encodeRemoteStreamPacket(hello({ codecs: [], jpeg: true })));
    viewerWs.send(encodeRemoteStreamPacket({
      kind: "control",
      message: { type: "subscribe", channel: "computer-use", targetId: "win-4m" },
    }));

    await vi.waitFor(() => {
      expect(viewerInbox.some((p) => p.kind === "control" && p.message.type === "subscribed")).toBe(true);
    });

    // Build an exact 4 MiB JPEG payload (total wire frame > 4 MiB due to FRS1 16-byte prefix + JSON header).
    const maxJpeg = new Uint8Array(REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES);
    maxJpeg[0] = 0xff;
    maxJpeg[1] = 0xd8;
    maxJpeg[2] = 0xff;
    maxJpeg[maxJpeg.byteLength - 2] = 0xff;
    maxJpeg[maxJpeg.byteLength - 1] = 0xd9;
    pubWs.send(encodeRemoteStreamPacket({
      kind: "jpeg",
      header: {
        channel: "computer-use",
        targetId: "win-4m",
        streamEpoch: 1,
        seq: 1,
        capturedAtMs: Date.now(),
        width: 3840,
        height: 2160,
      },
      data: maxJpeg,
    }));

    await vi.waitFor(() => {
      const received = viewerInbox.find((p) => p.kind === "jpeg");
      expect(received).toBeDefined();
      if (received?.kind === "jpeg") {
        expect(received.data.byteLength).toBe(REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES);
      }
    });
  });

  const remoteHost = findBindableHost();
  it.skipIf(remoteHost === null)("enforces narrow monitoring ticket/WS exception, ticket isolation, publisher proof, and session revocation on createConsoleServer", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-stream-hub-srv-"));
    const dataRoot = path.join(dir, "fleet-home");
    const consoleDataDir = path.join(dataRoot, "console");
    fs.mkdirSync(consoleDataDir, { recursive: true });
    cleanupFns.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const remotePort = await reservePort(remoteHost!);
    fs.writeFileSync(
      path.join(consoleDataDir, "settings.json"),
      JSON.stringify({
        version: 1,
        general: {
          remoteAccess: {
            enabled: true,
            listenAddress: remoteHost,
            advertisedHost: remoteHost,
            listenPort: { mode: "custom", value: remotePort },
            advertisedPort: { mode: "custom", value: remotePort },
            acknowledgment: { version: 1, listenAddress: remoteHost, listenPort: remotePort, advertisedHost: remoteHost, advertisedPort: remotePort },
          },
        },
        plugins: {},
      }),
    );

    const ownerId = "desktop-manager-test-1";
    const consolePackageRoot = path.resolve(import.meta.dirname, "../../fleet-console");
    vi.stubEnv(DESKTOP_DEVELOPMENT_ENV, "1");
    vi.stubEnv(DESKTOP_PROTOCOL_VERSION_ENV, String(DESKTOP_PROTOCOL_VERSION));
    vi.stubEnv(DESKTOP_OWNER_KIND_ENV, "desktop");
    vi.stubEnv(DESKTOP_OWNER_ID_ENV, ownerId);
    vi.stubEnv(DESKTOP_RESOURCE_ROOT_ENV, consolePackageRoot);
    cleanupFns.push(() => { vi.unstubAllEnvs(); });

    const server: ConsoleServer = createConsoleServer({
      port: 0,
      version: "test",
      agentRuntime: {
        carrierRuntime: { jobs: { streaming: { register: () => () => {} } } },
        cleanup: vi.fn(async () => undefined),
      } as never,
      dataDir: dataRoot,
      systemFonts: { getFonts: async () => [] },
    });
    cleanupFns.push(() => server.stop());
    const loopbackEndpoint = await server.start({ dir, lockFile: path.join(dir, "console.lock") });
    const lock = readConsoleLockFile(path.join(dir, "console.lock"))!;
    const loopbackOrigin = loopbackEndpoint.slice(0, -1);
    const remoteOrigin = `https://${remoteHost}:${remotePort}`;

    const joinRemote = async (access: "full" | "monitoring", label: string) => {
      const linkRes = await fetch(`${loopbackEndpoint}api/v1/access-links?access=${access}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${lock.token}` },
      });
      expect(linkRes.status).toBe(201);
      const { link } = await linkRes.json() as { link: string };
      const parsed = parseAccessLink(link);
      const join = await tlsRequest(remoteHost!, remotePort, "POST", "/api/v1/join", {
        Origin: remoteOrigin,
        "Content-Type": "application/json",
      }, JSON.stringify({ token: parsed.token, device: label }));
      expect(join.status).toBe(200);
      const cookies = (join.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]!).join("; ");
      const statusRes = await fetch(`${loopbackEndpoint}api/v1/access-links`);
      const status = await statusRes.json() as { devices: Array<{ device: string; sessionHandle: string | null }> };
      const matched = status.devices.find((d) => d.device === label && d.sessionHandle !== null);
      expect(matched?.sessionHandle).toBeTruthy();
      return { cookie: cookies, handle: matched!.sessionHandle! };
    };

    const monitoring = await joinRemote("monitoring", "Monitoring Viewer");
    const full = await joinRemote("full", "Full Viewer");

    // 1. Monitoring Desktop CAN issue a remote-stream ticket (empty `{}`), but other POSTs remain 403 monitoring_read_only.
    const monTicketRes = await tlsRequest(remoteHost!, remotePort, "POST", REMOTE_STREAM_VIEWER_TICKET_PATH, {
      Origin: remoteOrigin,
      Cookie: monitoring.cookie,
      "User-Agent": "FleetDesktop Electron/42",
      "Content-Type": "application/json",
    }, "{}");
    expect(monTicketRes.status).toBe(200);
    const { ticket: monTicket } = JSON.parse(monTicketRes.body) as { ticket: string };

    const blockedPost = await tlsRequest(remoteHost!, remotePort, "POST", "/api/v1/computer-use/stop", {
      Origin: remoteOrigin,
      Cookie: monitoring.cookie,
    });
    expect(blockedPost.status).toBe(403);
    expect(JSON.parse(blockedPost.body)).toEqual({ error: "monitoring_read_only" });

    const blockedChatTicket = await tlsRequest(remoteHost!, remotePort, "POST", "/api/v1/agent/ticket", {
      Origin: remoteOrigin,
      Cookie: monitoring.cookie,
      "Content-Type": "application/json",
    }, JSON.stringify({ objectiveId: "x", channel: "chat" }));
    expect(blockedChatTicket.status).toBe(403);
    expect(JSON.parse(blockedChatTicket.body)).toEqual({ error: "monitoring_read_only" });

    // 2. Remote-stream ticket CANNOT open the chat WS ("/"), and cannot be redeemed by a different session!
    await expect(openTlsWs(`wss://${remoteHost}:${remotePort}/?ticket=${encodeURIComponent(monTicket)}`, {
      Origin: remoteOrigin,
      Cookie: full.cookie,
    })).rejects.toThrow();

    // 3. Cross-session ticket redemption fails and burns the ticket.
    const fullTicketRes = await tlsRequest(remoteHost!, remotePort, "POST", REMOTE_STREAM_VIEWER_TICKET_PATH, {
      Origin: remoteOrigin,
      Cookie: full.cookie,
    });
    expect(fullTicketRes.status).toBe(200);
    const { ticket: fullTicket } = JSON.parse(fullTicketRes.body) as { ticket: string };
    await expect(openTlsWs(`wss://${remoteHost}:${remotePort}${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=${encodeURIComponent(fullTicket)}`, {
      Origin: remoteOrigin,
      Cookie: monitoring.cookie,
    })).rejects.toThrow();
    // Even the real owner cannot reuse the burned ticket.
    await expect(openTlsWs(`wss://${remoteHost}:${remotePort}${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=${encodeURIComponent(fullTicket)}`, {
      Origin: remoteOrigin,
      Cookie: full.cookie,
    })).rejects.toThrow();

    // 4. Remote listener NEVER admits publisher WS upgrade (not even with valid lock-token + owner proof).
    await expect(openTlsWs(`wss://${remoteHost}:${remotePort}${REMOTE_STREAM_PUBLISHER_WS_PATH}`, {
      Origin: remoteOrigin,
      Cookie: full.cookie,
      Authorization: `Bearer ${lock.token}`,
      [DESKTOP_BROWSER_OWNER_HEADER]: ownerId,
    })).rejects.toThrow();

    // 5. Loopback publisher WS requires managed lock-token + owner proof:
    //    both non-Desktop browser AND loopback Desktop renderer (exact Origin + Electron UA, no lock proof)
    //    AND Sec-Fetch-Site requests are rejected.
    const loopbackWsBase = loopbackOrigin.replace("http://", "ws://");
    await expect(openLoopbackWs(`${loopbackWsBase}${REMOTE_STREAM_PUBLISHER_WS_PATH}`, {
      Origin: loopbackOrigin,
      "User-Agent": "Chrome/140",
    })).rejects.toThrow();
    await expect(openLoopbackWs(`${loopbackWsBase}${REMOTE_STREAM_PUBLISHER_WS_PATH}`, {
      Origin: loopbackOrigin,
      "User-Agent": "Electron/42",
    })).rejects.toThrow();
    await expect(openLoopbackWs(`${loopbackWsBase}${REMOTE_STREAM_PUBLISHER_WS_PATH}`, {
      Authorization: `Bearer ${lock.token}`,
      [DESKTOP_BROWSER_OWNER_HEADER]: ownerId,
      "Sec-Fetch-Site": "same-origin",
    })).rejects.toThrow();
    await expect(openLoopbackWs(`${loopbackWsBase}${REMOTE_STREAM_PUBLISHER_WS_PATH}`, {
      Authorization: `Bearer ${lock.token}`,
      [DESKTOP_BROWSER_OWNER_HEADER]: "wrong-owner",
    })).rejects.toThrow();

    // 5b. Managing Desktop main process with lock-token + owner proof connects cleanly and completes hello/hello-ack.
    const mgrPubWs = await openLoopbackWs(`${loopbackWsBase}${REMOTE_STREAM_PUBLISHER_WS_PATH}`, {
      Authorization: `Bearer ${lock.token}`,
      [DESKTOP_BROWSER_OWNER_HEADER]: ownerId,
    });
    cleanupFns.push(() => mgrPubWs.close());
    const mgrInbox: RemoteStreamPacket[] = [];
    mgrPubWs.on("message", (data) => {
      const decoded = decodeRemoteStreamPacket(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      if (decoded.ok) mgrInbox.push(decoded.packet);
    });
    mgrPubWs.send(encodeRemoteStreamPacket(hello({ codecs: ["h264", "vp9"], jpeg: true })));
    await vi.waitFor(() => {
      expect(mgrInbox).toContainEqual({
        kind: "control",
        message: { type: "hello-ack", version: REMOTE_STREAM_PROTOCOL_VERSION, capabilities: { codecs: ["h264", "vp9"], jpeg: true } },
      });
    });

    // 6. Monitoring Desktop opens viewer WS with a fresh ticket: computer-use is rejected (preview_full_only),
    //    browser subscribe passes viewer authorization (only reports browser_unavailable since no managing Desktop attached).
    const monWs = await openTlsWs(`wss://${remoteHost}:${remotePort}${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=${encodeURIComponent(monTicket)}`, {
      Origin: remoteOrigin,
      Cookie: monitoring.cookie,
      "User-Agent": "FleetDesktop Electron/42",
    });
    cleanupFns.push(() => monWs.close());

    const monInbox: RemoteStreamPacket[] = [];
    monWs.on("message", (data) => {
      const decoded = decodeRemoteStreamPacket(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      if (decoded.ok) monInbox.push(decoded.packet);
    });

    monWs.send(encodeRemoteStreamPacket({ kind: "control", message: { type: "subscribe", channel: "computer-use", targetId: "win-1" } }));
    monWs.send(encodeRemoteStreamPacket({ kind: "control", message: { type: "subscribe", channel: "browser", targetId: "tab-1" } }));

    await vi.waitFor(() => {
      const controls = monInbox
        .filter((p): p is Extract<RemoteStreamPacket, { readonly kind: "control" }> => p.kind === "control")
        .map((p) => p.message);
      expect(controls).toContainEqual(expect.objectContaining({ type: "error", code: "unauthorized", channel: "computer-use", detail: "preview_full_only" }));
      expect(controls).toContainEqual(expect.objectContaining({ type: "error", code: "target_unavailable", channel: "browser", detail: "browser_unavailable" }));
    });

    // 6b. Remote web (full) and remote mobile (full, X-Fleet-Presence: 1/ios) are denied the browser channel.
    for (const extraHeaders of [{ "User-Agent": "Mozilla/5.0 Chrome/140" }, { "X-Fleet-Presence": "1/ios" }] as readonly Record<string, string>[]) {
      const nonDesktopTicketRes = await tlsRequest(remoteHost!, remotePort, "POST", REMOTE_STREAM_VIEWER_TICKET_PATH, {
        Origin: remoteOrigin,
        Cookie: full.cookie,
        "Content-Type": "application/json",
        ...extraHeaders,
      }, "{}");
      expect(nonDesktopTicketRes.status).toBe(200);
      const { ticket: nonDesktopTicket } = JSON.parse(nonDesktopTicketRes.body) as { ticket: string };
      const nonDesktopWs = await openTlsWs(`wss://${remoteHost}:${remotePort}${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=${encodeURIComponent(nonDesktopTicket)}`, {
        Origin: remoteOrigin,
        Cookie: full.cookie,
        ...extraHeaders,
      });
      cleanupFns.push(() => nonDesktopWs.close());
      const inbox: RemoteStreamPacket[] = [];
      nonDesktopWs.on("message", (data) => {
        const decoded = decodeRemoteStreamPacket(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        if (decoded.ok) inbox.push(decoded.packet);
      });
      nonDesktopWs.send(encodeRemoteStreamPacket({ kind: "control", message: { type: "subscribe", channel: "browser", targetId: "tab-1" } }));
      await vi.waitFor(() => {
        const controls = inbox
          .filter((p): p is Extract<RemoteStreamPacket, { readonly kind: "control" }> => p.kind === "control")
          .map((p) => p.message);
        expect(controls).toContainEqual(expect.objectContaining({ type: "error", code: "unauthorized", channel: "browser" }));
      });
      nonDesktopWs.close();
    }

    // 7. Revoking monitoring session closes its viewer WS immediately.
    const closed = new Promise<void>((resolve) => monWs.once("close", () => resolve()));
    const revokeRes = await fetch(`${loopbackEndpoint}api/v1/access-sessions/${encodeURIComponent(monitoring.handle)}`, {
      method: "DELETE",
      headers: { Origin: loopbackOrigin },
    });
    expect(revokeRes.status).toBe(204);
    await closed;
  });
});

function findBindableHost(): string | null {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return null;
}

function reservePort(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.once("error", reject);
    srv.listen(0, host, () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

function tlsRequest(
  host: string,
  port: number,
  method: string,
  requestPath: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host, port, path: requestPath, method, headers, rejectUnauthorized: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.once("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function openTlsWs(url: string, headers: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers, rejectUnauthorized: false });
    ws.once("open", () => resolve(ws));
    ws.once("error", (err) => reject(err));
    ws.once("unexpected-response", (_req, res) => reject(new Error(`unexpected status ${res.statusCode}`)));
  });
}

function openLoopbackWs(url: string, headers: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("error", (err) => reject(err));
    ws.once("unexpected-response", (_req, res) => reject(new Error(`unexpected status ${res.statusCode}`)));
  });
}
