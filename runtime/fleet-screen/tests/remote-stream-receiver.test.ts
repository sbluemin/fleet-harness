// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  encodeRemoteStreamPacket,
  decodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";
import type {
  RemoteStreamControlMessage,
  RemoteStreamPacket,
  RemoteStreamViewerControlMessage,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  createRemoteStreamClient,
  createRemoteStreamTargetSession,
  type ImageBitmapLike,
  type RemoteStreamSocketLike,
  type WebCodecsVideoDecoderConfigLike,
  type WebCodecsVideoDecoderLike,
  type WebCodecsVideoFrameLike,
} from "../foundation/remote-stream/index.js";

function makeJpeg(tag: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, tag & 0xff, 0x11, 0x22, 0x33, 0x44]);
}

function createMockCanvas() {
  const drawn: Array<{ readonly src: unknown; readonly w: number; readonly h: number }> = [];
  const cleared: number[] = [];
  const ctx = {
    drawImage: vi.fn((src: unknown, _x: number, _y: number, w: number, h: number) => {
      drawn.push({ src, w, h });
    }),
    clearRect: vi.fn((_x: number, _y: number, w: number, h: number) => {
      cleared.push(w * h);
    }),
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, drawn, cleared };
}

describe("remote-stream receiver foundation (WebCodecs, JPEG fallback, generation fence)", () => {
  it("decodes WebCodecs video, recovers individually on backpressure, and auto-falls back to JPEG on decoder error without painting stale frames", async () => {
    const controls: RemoteStreamViewerControlMessage[] = [];
    const configuredConfigs: WebCodecsVideoDecoderConfigLike[] = [];
    let outputCb: ((frame: WebCodecsVideoFrameLike) => void) | null = null;
    let errorCb: ((err: unknown) => void) | null = null;
    let currentDecoder: (WebCodecsVideoDecoderLike & { queueSize: number; decodedCount: number }) | null = null;

    class MockVideoDecoder implements WebCodecsVideoDecoderLike {
      state: "unconfigured" | "configured" | "closed" = "unconfigured";
      queueSize = 0;
      decodedCount = 0;
      get decodeQueueSize() {
        return this.queueSize;
      }
      constructor(init: { output: (frame: WebCodecsVideoFrameLike) => void; error: (err: unknown) => void }) {
        outputCb = init.output;
        errorCb = init.error;
        currentDecoder = this;
      }
      static async isConfigSupported(cfg: WebCodecsVideoDecoderConfigLike) {
        return { supported: cfg.codec.startsWith("avc1") };
      }
      configure(cfg: WebCodecsVideoDecoderConfigLike) {
        configuredConfigs.push(cfg);
        this.state = "configured";
      }
      decode(_chunk: unknown) {
        this.decodedCount += 1;
      }
      reset() {
        this.state = "unconfigured";
        this.queueSize = 0;
      }
      close() {
        this.state = "closed";
      }
    }

    class MockEncodedVideoChunk {
      constructor(readonly init: unknown) {}
    }

    let resolveLateBitmap!: (bitmap: ImageBitmapLike) => void;
    let bitmapCall = 0;
    const closedBitmaps: string[] = [];
    const createImageBitmapMock = vi.fn(async (): Promise<ImageBitmapLike> => {
      bitmapCall += 1;
      if (bitmapCall === 1) {
        return { width: 800, height: 600, close: () => closedBitmaps.push("jpeg-1") };
      }
      return await new Promise<ImageBitmapLike>((resolve) => {
        resolveLateBitmap = resolve;
      });
    });

    const { canvas, drawn, cleared } = createMockCanvas();
    const session = createRemoteStreamTargetSession({
      capabilities: { codecs: ["h264"], jpeg: true },
      sendControl: (msg) => controls.push(msg),
      rendererDeps: {
        VideoDecoderCtor: MockVideoDecoder,
        EncodedVideoChunkCtor: MockEncodedVideoChunk,
        createImageBitmap: createImageBitmapMock,
        maxDecodeQueueSize: 2,
      },
    });
    session.subscribeTarget({ channel: "browser", targetId: "tab-1" });

    session.handlePacket({
      kind: "control",
      message: {
        type: "subscribed",
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        mode: "h264",
        quality: "balanced",
      },
    });
    session.handlePacket({
      kind: "decoder-config",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        codec: "h264",
        codecString: "avc1.42001f",
        codedWidth: 1280,
        codedHeight: 720,
        cssWidth: 1280,
        cssHeight: 720,
      },
      description: new Uint8Array([1, 2, 3]),
    });

    // A hidden target may already be configuring before the first canvas mounts.
    session.attachCanvas(canvas);
    // Chunk arriving while isConfigSupported is in flight is queued and drained once configured.
    session.handlePacket({
      kind: "video-chunk",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        seq: 1,
        codec: "h264",
        chunkType: "key",
        timestampUs: 1_000,
        capturedAtMs: 500,
        width: 1280,
        height: 720,
        cssWidth: 1280,
        cssHeight: 720,
      },
      data: new Uint8Array([0x00, 0x00, 0x00, 0x01]),
    });

    await vi.waitFor(() => expect(currentDecoder?.decodedCount).toBe(1));
    expect(configuredConfigs[0]?.hardwareAcceleration).toBe("prefer-hardware");

    const frame1Close = vi.fn();
    outputCb!({ codedWidth: 1280, codedHeight: 720, timestamp: 1_000, close: frame1Close });
    expect(drawn).toHaveLength(1);
    expect(frame1Close).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().mode).toBe("h264");
    expect(session.getSnapshot().hasFrame).toBe(true);

    // The same subscribed target can attach a new React canvas without a new wire config.
    session.attachCanvas(null);
    const replacement = createMockCanvas();
    session.attachCanvas(replacement.canvas);
    expect(controls.at(-1)).toMatchObject({ type: "request-keyframe", reason: "decoder-recovery" });
    const staleMountClose = vi.fn();
    outputCb!({ codedWidth: 1280, codedHeight: 720, timestamp: 1_000, close: staleMountClose });
    expect(replacement.drawn).toHaveLength(0);
    expect(staleMountClose).toHaveBeenCalledOnce();
    const paintAfterMount = vi.fn();
    session.handlePacket({
      kind: "video-chunk",
      header: { channel: "browser", targetId: "tab-1", streamEpoch: 1, seq: 2, codec: "h264", chunkType: "key", timestampUs: 1_500, capturedAtMs: 510, width: 1280, height: 720 },
      data: new Uint8Array([2]),
    });
    await vi.waitFor(() => expect(currentDecoder?.decodedCount).toBeGreaterThan(0));
    outputCb!({ codedWidth: 1280, codedHeight: 720, timestamp: 1_500, close: paintAfterMount });
    expect(replacement.drawn).toHaveLength(1);
    expect(drawn).toHaveLength(1);
    expect(paintAfterMount).toHaveBeenCalledOnce();
    session.attachCanvas(canvas);

    // Backpressure on slow viewer requests individual keyframe without triggering JPEG fallback.
    currentDecoder!.queueSize = 5;
    session.handlePacket({
      kind: "video-chunk",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        seq: 3,
        codec: "h264",
        chunkType: "delta",
        timestampUs: 2_000,
        capturedAtMs: 516,
        width: 1280,
        height: 720,
      },
      data: new Uint8Array([0x02]),
    });
    expect(controls.at(-1)).toEqual({
      type: "request-keyframe",
      channel: "browser",
      targetId: "tab-1",
      reason: "backpressure",
    });
    expect(session.getSnapshot().mode).toBe("h264");
    expect(session.getSnapshot().phase).toBe("awaiting-keyframe");

    // Stale VideoFrame output callback captured from old generation after decoder error must NOT paint.
    const staleOutput = outputCb!;
    errorCb!(new Error("decode_boom"));
    expect(controls.at(-1)).toEqual({
      type: "fallback-request",
      channel: "browser",
      targetId: "tab-1",
      mode: "jpeg",
      reason: "decoder-error",
      codec: "h264",
    });
    expect(session.getSnapshot().mode).toBe("jpeg");

    const staleVideoClose = vi.fn();
    staleOutput({ codedWidth: 1280, codedHeight: 720, timestamp: 2_000, close: staleVideoClose });
    expect(drawn).toHaveLength(1);
    expect(staleVideoClose).toHaveBeenCalledTimes(1);

    // Fallback JPEG arrives and renders onto the exact same canvas.
    session.handlePacket({
      kind: "jpeg",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 2,
        seq: 1,
        capturedAtMs: 600,
        width: 800,
        height: 600,
      },
      data: makeJpeg(0x01),
    });
    await vi.waitFor(() => expect(drawn).toHaveLength(2));
    expect(closedBitmaps).toEqual(["jpeg-1"]);

    // Second JPEG starts decoding, then permission is revoked BEFORE createImageBitmap resolves.
    session.handlePacket({
      kind: "jpeg",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 2,
        seq: 2,
        capturedAtMs: 650,
        width: 800,
        height: 600,
      },
      data: makeJpeg(0x02),
    });
    await vi.waitFor(() => expect(createImageBitmapMock).toHaveBeenCalledTimes(2));

    const clearsBeforeRevoke = cleared.length;
    session.revoke("unauthorized");
    expect(cleared.length).toBeGreaterThan(clearsBeforeRevoke);
    expect(session.getSnapshot().hasFrame).toBe(false);

    // Late bitmap finishes after revocation -> MUST close without painting!
    const lateBitmapClose = vi.fn();
    resolveLateBitmap({ width: 800, height: 600, close: lateBitmapClose });
    await Promise.resolve();
    await Promise.resolve();
    expect(drawn).toHaveLength(2);
    expect(lateBitmapClose).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().hasFrame).toBe(false);

    session.dispose();
  });

  it("multiplexes targets over one WS, isolates per-target frames, and resubscribes cleanly on reconnect", async () => {
    const sentControls: RemoteStreamControlMessage[] = [];
    const openedSockets: Array<RemoteStreamSocketLike & { emit: (packet: RemoteStreamPacket) => void; drop: () => void }> = [];

    const openSocket = vi.fn(async () => {
      const sock: RemoteStreamSocketLike & { emit: (packet: RemoteStreamPacket) => void; drop: () => void } = {
        readyState: 1,
        onmessage: null,
        onclose: null,
        onerror: null,
        send(data) {
          if (typeof data === "string") return;
          const bytes = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data);
          const decoded = decodeRemoteStreamPacket(bytes);
          if (decoded.ok && decoded.packet.kind === "control") {
            sentControls.push(decoded.packet.message);
          }
        },
        close() {
          (this as { readyState: number }).readyState = 3;
        },
        emit(packet) {
          const encoded = encodeRemoteStreamPacket(packet);
          const ab = new ArrayBuffer(encoded.byteLength);
          new Uint8Array(ab).set(encoded);
          this.onmessage?.({ data: ab });
        },
        drop() {
          (this as { readyState: number }).readyState = 3;
          this.onclose?.({ code: 1006, reason: "dropped" });
        },
      };
      openedSockets.push(sock);
      return sock;
    });

    const createImageBitmapMock = vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() }));
    const canvasA = createMockCanvas();
    const canvasB = createMockCanvas();

    let scheduledReconnect: (() => void) | null = null;
    const client = createRemoteStreamClient({
      openSocket,
      capabilities: { codecs: [], jpeg: true },
      rendererDeps: { createImageBitmap: createImageBitmapMock },
      setTimeout: (cb) => {
        scheduledReconnect = cb;
        return 1;
      },
      clearTimeout: () => {
        scheduledReconnect = null;
      },
    });

    const sessA = client.acquireTarget({ channel: "computer-use", targetId: "win-a" });
    const sessB = client.acquireTarget({ channel: "computer-use", targetId: "win-b" });
    sessA.attachCanvas(canvasA.canvas);
    sessB.attachCanvas(canvasB.canvas);

    await vi.waitFor(() => expect(openedSockets).toHaveLength(1));
    expect(sentControls.map((m) => m.type)).toEqual(["hello", "subscribe", "subscribe"]);

    openedSockets[0]!.emit({
      kind: "jpeg",
      header: { channel: "computer-use", targetId: "win-a", streamEpoch: 1, seq: 1, capturedAtMs: 100, width: 640, height: 360 },
      data: makeJpeg(0x0a),
    });
    await vi.waitFor(() => expect(canvasA.drawn).toHaveLength(1));
    expect(canvasB.drawn).toHaveLength(0);

    // Drop transport -> reconnects -> sends fresh hello + subscribe for both targets.
    sentControls.length = 0;
    openedSockets[0]!.drop();
    expect(scheduledReconnect).not.toBeNull();
    scheduledReconnect!();

    await vi.waitFor(() => expect(openedSockets).toHaveLength(2));
    expect(sentControls.map((m) => m.type)).toEqual(["hello", "subscribe", "subscribe"]);

    client.releaseTarget({ channel: "computer-use", targetId: "win-a" });
    client.releaseTarget({ channel: "computer-use", targetId: "win-b" });
    expect(openedSockets[1]!.readyState).toBe(3);

    client.dispose();
  });

  it("gates media, fallback, and late async decoder/bitmap callbacks while paused (protocol a771a523f) and resumes cleanly", async () => {
    const controls: RemoteStreamViewerControlMessage[] = [];
    let outputCb: ((frame: WebCodecsVideoFrameLike) => void) | null = null;
    let errorCb: ((err: unknown) => void) | null = null;
    let decoderCount = 0;

    class MockVideoDecoder implements WebCodecsVideoDecoderLike {
      state: "unconfigured" | "configured" | "closed" = "unconfigured";
      decodeQueueSize = 0;
      constructor(init: { output: (frame: WebCodecsVideoFrameLike) => void; error: (err: unknown) => void }) {
        outputCb = init.output;
        errorCb = init.error;
        decoderCount += 1;
      }
      static async isConfigSupported() {
        return { supported: true };
      }
      configure() {
        this.state = "configured";
      }
      decode() {}
      reset() {
        this.state = "unconfigured";
      }
      close() {
        this.state = "closed";
      }
    }
    class MockEncodedVideoChunk {
      constructor(readonly init: unknown) {}
    }

    let resolvePausedBitmap!: (bitmap: ImageBitmapLike) => void;
    const createImageBitmapMock = vi.fn(
      () => new Promise<ImageBitmapLike>((resolve) => { resolvePausedBitmap = resolve; }),
    );

    const { canvas, drawn, cleared } = createMockCanvas();
    const session = createRemoteStreamTargetSession({
      capabilities: { codecs: ["h264"], jpeg: true },
      sendControl: (msg) => controls.push(msg),
      rendererDeps: {
        VideoDecoderCtor: MockVideoDecoder,
        EncodedVideoChunkCtor: MockEncodedVideoChunk,
        createImageBitmap: createImageBitmapMock,
      },
    });
    session.attachCanvas(canvas);
    session.subscribeTarget({ channel: "computer-use", targetId: "win-1" });
    session.handlePacket({
      kind: "control",
      message: { type: "subscribed", channel: "computer-use", targetId: "win-1", streamEpoch: 1, mode: "h264", quality: "balanced" },
    });
    session.handlePacket({
      kind: "decoder-config",
      header: { channel: "computer-use", targetId: "win-1", streamEpoch: 1, codec: "h264", codecString: "avc1.42001f", codedWidth: 640, codedHeight: 360 },
      description: new Uint8Array([1, 2]),
    });
    session.handlePacket({
      kind: "video-chunk",
      header: { channel: "computer-use", targetId: "win-1", streamEpoch: 1, seq: 1, codec: "h264", chunkType: "key", timestampUs: 1_000, capturedAtMs: 100, width: 640, height: 360 },
      data: new Uint8Array([1, 2, 3]),
    });
    await vi.waitFor(() => expect(decoderCount).toBe(1));
    const prePauseOutput = outputCb!;
    const prePauseError = errorCb!;

    // Paint initial frame, then start a pending JPEG decode right before pause.
    prePauseOutput({ codedWidth: 640, codedHeight: 360, timestamp: 1_000, close: vi.fn() });
    expect(drawn).toHaveLength(1);

    session.handlePacket({
      kind: "jpeg",
      header: { channel: "computer-use", targetId: "win-1", streamEpoch: 1, seq: 2, capturedAtMs: 120, width: 640, height: 360 },
      data: makeJpeg(0x21),
    });
    await vi.waitFor(() => expect(createImageBitmapMock).toHaveBeenCalledTimes(1));

    // Pause arrives: clears surface, bumps renderGeneration, ignores late callbacks & new packets.
    const clearsBeforePause = cleared.length;
    const controlsBeforePause = controls.length;
    session.handlePacket({
      kind: "control",
      message: { type: "stream-state", channel: "computer-use", targetId: "win-1", streamEpoch: 1, mode: "h264", status: "paused" },
    });
    expect(cleared.length).toBeGreaterThan(clearsBeforePause);
    expect(session.getSnapshot().hasFrame).toBe(false);

    // Late VideoFrame output, late VideoDecoder error, and late ImageBitmap resolution MUST NOT paint or send fallback.
    const lateVideoClose = vi.fn();
    prePauseOutput({ codedWidth: 640, codedHeight: 360, timestamp: 2_000, close: lateVideoClose });
    prePauseError(new Error("late_decoder_err"));
    const lateBitmapClose = vi.fn();
    resolvePausedBitmap({ width: 640, height: 360, close: lateBitmapClose });
    await Promise.resolve();
    await Promise.resolve();

    expect(lateVideoClose).toHaveBeenCalledTimes(1);
    expect(lateBitmapClose).toHaveBeenCalledTimes(1);
    expect(drawn).toHaveLength(1);
    expect(controls.length).toBe(controlsBeforePause);

    // New JPEG and decoder-config arriving while paused are gated by protocol a771a523f.
    session.handlePacket({
      kind: "jpeg",
      header: { channel: "computer-use", targetId: "win-1", streamEpoch: 1, seq: 3, capturedAtMs: 150, width: 640, height: 360 },
      data: makeJpeg(0x22),
    });
    expect(createImageBitmapMock).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().hasFrame).toBe(false);

    // Resume via stream-state live -> accepts fresh config + keyframe and paints again.
    session.handlePacket({
      kind: "control",
      message: { type: "stream-state", channel: "computer-use", targetId: "win-1", streamEpoch: 2, mode: "h264", status: "live" },
    });
    session.handlePacket({
      kind: "decoder-config",
      header: { channel: "computer-use", targetId: "win-1", streamEpoch: 2, codec: "h264", codecString: "avc1.42001f", codedWidth: 640, codedHeight: 360 },
      description: new Uint8Array([1, 2]),
    });
    session.handlePacket({
      kind: "video-chunk",
      header: { channel: "computer-use", targetId: "win-1", streamEpoch: 2, seq: 1, codec: "h264", chunkType: "key", timestampUs: 3_000, capturedAtMs: 200, width: 640, height: 360 },
      data: new Uint8Array([4, 5, 6]),
    });
    await vi.waitFor(() => expect(decoderCount).toBe(2));
    const resumedFrameClose = vi.fn();
    outputCb!({ codedWidth: 640, codedHeight: 360, timestamp: 3_000, close: resumedFrameClose });
    expect(drawn).toHaveLength(2);
    expect(resumedFrameClose).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().hasFrame).toBe(true);

    session.dispose();
  });
});
