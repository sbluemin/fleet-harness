import { afterEach, describe, expect, it, vi } from "vitest";

import { decodeRemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/wire";

import type {
  BridgeStreamSenderAckFrameInput,
  BridgeStreamSenderCommand,
  BridgeStreamSenderRawFrame,
  BridgeStreamSenderTargetEvent,
} from "../../bridge/stream-sender.js";
import {
  createDesktopStreamSender,
  type DesktopStreamSenderBridge,
  type RawVideoFrameInitLike,
  type VideoFrameLike,
} from "./index.js";

interface FakeFrame {
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly timestamp: number;
  closed: boolean;
  clone(): FakeFrame;
  close(): void;
}

function makeFakeFrame(timestamp: number, width = 1280, height = 720): FakeFrame {
  const frame: FakeFrame = {
    codedWidth: width,
    codedHeight: height,
    timestamp,
    closed: false,
    clone() {
      return makeFakeFrame(timestamp, width, height);
    },
    close() {
      frame.closed = true;
    },
  };
  return frame;
}

interface FakeTrackController {
  readonly track: MediaStreamTrack;
  readonly stream: MediaStream;
  readonly stopSpy: ReturnType<typeof vi.fn>;
  pushFrame(frame: FakeFrame): void;
  fireEnded(): void;
}

function createFakeStreamTrack(id: string): FakeTrackController {
  const listeners = new Map<string, Set<() => void>>();
  let readyState: MediaStreamTrackState = "live";
  const stopSpy = vi.fn(() => {
    readyState = "ended";
  });
  const pendingReads: Array<(res: ReadableStreamReadResult<FakeFrame>) => void> = [];
  const queuedFrames: FakeFrame[] = [];
  let cancelled = false;

  const track = {
    id,
    kind: "video",
    get readyState() {
      return readyState;
    },
    stop: stopSpy,
    addEventListener: (type: string, cb: () => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener: (type: string, cb: () => void) => {
      listeners.get(type)?.delete(cb);
    },
    __readable: {
      getReader() {
        return {
          read(): Promise<ReadableStreamReadResult<FakeFrame>> {
            if (cancelled) return Promise.resolve({ done: true, value: undefined });
            if (queuedFrames.length > 0) {
              return Promise.resolve({ done: false, value: queuedFrames.shift()! });
            }
            return new Promise((resolve) => {
              pendingReads.push(resolve);
            });
          },
          async cancel() {
            cancelled = true;
            while (pendingReads.length > 0) {
              pendingReads.shift()!({ done: true, value: undefined });
            }
          },
          releaseLock() {},
        };
      },
    },
  } as unknown as MediaStreamTrack;

  const stream = {
    getVideoTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;

  return {
    track,
    stream,
    stopSpy,
    pushFrame(frame: FakeFrame) {
      if (cancelled) return;
      if (pendingReads.length > 0) {
        pendingReads.shift()!({ done: false, value: frame });
      } else {
        queuedFrames.push(frame);
      }
    },
    fireEnded() {
      readyState = "ended";
      for (const cb of [...(listeners.get("ended") ?? [])]) cb();
    },
  };
}

interface FakeEncoderRecord {
  readonly configs: unknown[];
  readonly encodes: Array<{ timestamp: number; keyFrame: boolean }>;
  closed: boolean;
}

function installFakeWebCodecs() {
  const encoders: FakeEncoderRecord[] = [];
  const origVideoEncoder = (globalThis as Record<string, unknown>).VideoEncoder;
  const origProcessor = (globalThis as Record<string, unknown>).MediaStreamTrackProcessor;

  class FakeVideoEncoder {
    state: "unconfigured" | "configured" | "closed" = "unconfigured";
    encodeQueueSize = 0;
    private readonly output: (chunk: unknown, metadata?: unknown) => void;
    private readonly record: FakeEncoderRecord = { configs: [], encodes: [], closed: false };

    static async isConfigSupported(config: { codec?: string }) {
      return { supported: config.codec?.startsWith("avc1") || config.codec?.startsWith("vp09") };
    }

    constructor(init: { output: (chunk: unknown, metadata?: unknown) => void }) {
      this.output = init.output;
      encoders.push(this.record);
    }

    configure(config: unknown) {
      this.state = "configured";
      this.record.configs.push(config);
    }

    encode(frame: FakeFrame, options?: { keyFrame?: boolean }) {
      const keyFrame = Boolean(options?.keyFrame);
      this.record.encodes.push({ timestamp: frame.timestamp, keyFrame });
      const payload = new Uint8Array([keyFrame ? 0x65 : 0x41, 0x01, 0x02, 0x03]);
      this.output(
        {
          type: keyFrame ? "key" : "delta",
          timestamp: frame.timestamp,
          duration: 33_333,
          byteLength: payload.byteLength,
          copyTo: (dest: Uint8Array) => dest.set(payload),
        },
        keyFrame
          ? {
            decoderConfig: {
              codec: "avc1.42001f",
              codedWidth: frame.codedWidth,
              codedHeight: frame.codedHeight,
            },
          }
          : undefined,
      );
    }

    close() {
      this.state = "closed";
      this.record.closed = true;
    }
  }

  class FakeMediaStreamTrackProcessor {
    readonly readable: unknown;
    constructor(init: { track: { __readable: unknown } }) {
      this.readable = init.track.__readable;
    }
  }

  (globalThis as Record<string, unknown>).VideoEncoder = FakeVideoEncoder;
  (globalThis as Record<string, unknown>).MediaStreamTrackProcessor = FakeMediaStreamTrackProcessor;

  return {
    encoders,
    restore() {
      if (origVideoEncoder === undefined) delete (globalThis as Record<string, unknown>).VideoEncoder;
      else (globalThis as Record<string, unknown>).VideoEncoder = origVideoEncoder;
      if (origProcessor === undefined) delete (globalThis as Record<string, unknown>).MediaStreamTrackProcessor;
      else (globalThis as Record<string, unknown>).MediaStreamTrackProcessor = origProcessor;
    },
  };
}

describe("Desktop screen remote stream sender (shared WebCodecs encoder & track ownership)", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  function createFakeBridge() {
    const commandListeners = new Set<(cmd: BridgeStreamSenderCommand) => void>();
    const frameListeners = new Set<(frame: BridgeStreamSenderRawFrame) => void>();
    const synced: Array<{ connectionId: string; targets: readonly unknown[] }> = [];
    const sentPackets: Array<{ streamKey: string; packet: Uint8Array }> = [];
    const events: BridgeStreamSenderTargetEvent[] = [];
    const ackedFrames: BridgeStreamSenderAckFrameInput[] = [];
    const capabilities: unknown[] = [];

    const bridge: DesktopStreamSenderBridge = {
      streamSender: {
        async reportCapabilities(input) {
          capabilities.push(input.capabilities);
          return { ok: true };
        },
        async syncComputerTargets(input) {
          synced.push(input);
          return { ok: true };
        },
        async sendPacket(input) {
          sentPackets.push(input);
          return { ok: true };
        },
        async reportTargetEvent(input) {
          events.push(input);
          return { ok: true };
        },
        async ackFrame(input) {
          ackedFrames.push(input);
          return { ok: true };
        },
      },
      on: {
        streamSenderCommand(listener) {
          commandListeners.add(listener);
          return () => commandListeners.delete(listener);
        },
        streamSenderFrame(listener) {
          frameListeners.add(listener);
          return () => frameListeners.delete(listener);
        },
      },
    };

    return {
      bridge,
      emit(cmd: BridgeStreamSenderCommand) {
        for (const listener of [...commandListeners]) listener(cmd);
      },
      emitFrame(frame: BridgeStreamSenderRawFrame) {
        for (const listener of [...frameListeners]) listener(frame);
      },
      synced,
      sentPackets,
      events,
      ackedFrames,
      capabilities,
    };
  }

  function createFakeRawVideoFrameCtor() {
    const created: Array<{ readonly init: RawVideoFrameInitLike; closed: boolean; readonly byteLength: number }> = [];
    class FakeRawVideoFrame implements VideoFrameLike {
      readonly codedWidth: number;
      readonly codedHeight: number;
      readonly displayWidth: number;
      readonly displayHeight: number;
      readonly timestamp: number;
      readonly duration = null;
      private readonly rec: { readonly init: RawVideoFrameInitLike; closed: boolean; readonly byteLength: number };

      constructor(data: AllowSharedBufferSource, init: RawVideoFrameInitLike) {
        this.codedWidth = init.codedWidth;
        this.codedHeight = init.codedHeight;
        this.displayWidth = init.codedWidth;
        this.displayHeight = init.codedHeight;
        this.timestamp = init.timestamp;
        this.rec = { init, closed: false, byteLength: data.byteLength };
        created.push(this.rec);
      }

      clone(): VideoFrameLike {
        return new FakeRawVideoFrame(new Uint8Array(this.rec.byteLength), this.rec.init);
      }

      close(): void {
        this.rec.closed = true;
      }
    }
    return { Ctor: FakeRawVideoFrame, created };
  }

  it("encodes borrowed computer-use tracks independently, forces static-screen keyframes from cloned lastFrame, and NEVER stops borrowed tracks", async () => {
    const wc = installFakeWebCodecs();
    cleanups.push(wc.restore);
    const fake = createFakeBridge();

    const firstSender = createDesktopStreamSender(fake.bridge);
    // Duplicate session guard disposes the previous session on the same bridge before installing the new one.
    const sender = createDesktopStreamSender(fake.bridge);
    expect(sender).not.toBe(firstSender);
    cleanups.push(() => sender.dispose());

    const trackA = createFakeStreamTrack("track-a");
    const trackB = createFakeStreamTrack("track-b");

    sender.port.syncComputerTargets("home", [
      { targetId: "win-1", stream: trackA.stream, offscreen: false },
      { targetId: "win-2", stream: trackB.stream, offscreen: false },
    ]);

    fake.emit({
      op: "start-video",
      streamKey: "rs-1-computer-use-win-1",
      connectionId: "home",
      channel: "computer-use",
      targetId: "win-1",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
    });
    fake.emit({
      op: "start-video",
      streamKey: "rs-1-computer-use-win-2",
      connectionId: "home",
      channel: "computer-use",
      targetId: "win-2",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
    });

    trackA.pushFrame(makeFakeFrame(0));
    trackB.pushFrame(makeFakeFrame(0));

    await vi.waitFor(() => {
      const chunksA = fake.sentPackets.filter((p) => p.streamKey === "rs-1-computer-use-win-1");
      const chunksB = fake.sentPackets.filter((p) => p.streamKey === "rs-1-computer-use-win-2");
      expect(chunksA.length).toBeGreaterThanOrEqual(2);
      expect(chunksB.length).toBeGreaterThanOrEqual(2);
    });
    // Independent encoders created per target.
    expect(wc.encoders).toHaveLength(2);

    // Static screen: NO new frame arrives on trackA, yet emit-keyframe immediately re-emits decoder-config + keyframe!
    const beforeCount = fake.sentPackets.filter((p) => p.streamKey === "rs-1-computer-use-win-1").length;
    fake.emit({ op: "emit-keyframe", streamKey: "rs-1-computer-use-win-1", streamEpoch: 1 });

    await vi.waitFor(() => {
      const after = fake.sentPackets.filter((p) => p.streamKey === "rs-1-computer-use-win-1");
      expect(after.length).toBeGreaterThanOrEqual(beforeCount + 2);
    });
    const recentA = fake.sentPackets
      .filter((p) => p.streamKey === "rs-1-computer-use-win-1")
      .slice(beforeCount)
      .map((p) => {
        const res = decodeRemoteStreamPacket(p.packet);
        return res.ok ? res.packet : null;
      });
    expect(recentA[0]?.kind).toBe("decoder-config");
    expect(recentA[1]?.kind).toBe("video-chunk");
    if (recentA[1]?.kind === "video-chunk") {
      expect(recentA[1].header.chunkType).toBe("key");
    }

    // Stop win-1 and dispose -> borrowed computer tracks MUST NOT have track.stop() called!
    fake.emit({ op: "stop", streamKey: "rs-1-computer-use-win-1" });
    sender.dispose();
    expect(trackA.stopSpy).not.toHaveBeenCalled();
    expect(trackB.stopSpy).not.toHaveBeenCalled();
    expect(wc.encoders.every((e) => e.closed)).toBe(true);
  });

  it("encodes browser raw BGRA frames through shared TargetStreamEncoder, acks only after valid consumption, supports static forced keyframe, and enforces 2s usable-video timeout", async () => {
    const wc = installFakeWebCodecs();
    cleanups.push(wc.restore);
    const fake = createFakeBridge();
    const rawVf = createFakeRawVideoFrameCtor();
    const timers: Array<{ readonly id: number; readonly delayMs: number; readonly cb: () => void; cancelled: boolean }> = [];
    let nextTimerId = 1;

    const sender = createDesktopStreamSender(fake.bridge, {
      VideoFrame: rawVf.Ctor,
      initialFrameTimeoutMs: 2_000,
      setTimeout: (cb, delayMs) => {
        const entry = { id: nextTimerId++, delayMs, cb, cancelled: false };
        timers.push(entry);
        return entry.id;
      },
      clearTimeout: (handle) => {
        const entry = timers.find((t) => t.id === handle);
        if (entry) entry.cancelled = true;
      },
    });
    cleanups.push(() => sender.dispose());

    // 1. Start browser stream -> arms 2s first-usable-video timer.
    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-1",
      connectionId: "home",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
      cssWidth: 640,
      cssHeight: 1280,
    });
    expect(timers).toHaveLength(1);
    expect(timers[0]!.delayMs).toBe(2_000);

    // Wrong epoch and bad stride frames MUST be rejected without creating VideoFrame or sending ackFrame.
    fake.emitFrame({
      streamKey: "rs-1-browser-view-1",
      streamEpoch: 99,
      frameSeq: 1,
      width: 640,
      height: 1280,
      timestampUs: 1000,
      pixelFormat: "BGRA",
      bgra: new Uint8Array(640 * 1280 * 4),
    });
    fake.emitFrame({
      streamKey: "rs-1-browser-view-1",
      streamEpoch: 1,
      frameSeq: 2,
      width: 640,
      height: 1280,
      timestampUs: 2000,
      pixelFormat: "BGRA",
      bgra: new Uint8Array(16), // mismatched stride
    });
    expect(rawVf.created).toHaveLength(0);
    expect(fake.ackedFrames).toHaveLength(0);

    // Valid portrait BGRA frame (640x1280) passes through shared TargetStreamEncoder (preScaled: no landscape squash)
    // -> emits decoder-config + key video-chunk, cancels 2s timer, and acks AFTER consumption!
    fake.emitFrame({
      streamKey: "rs-1-browser-view-1",
      streamEpoch: 1,
      frameSeq: 1,
      width: 640,
      height: 1280,
      timestampUs: 10_000,
      pixelFormat: "BGRA",
      bgra: new Uint8Array(640 * 1280 * 4),
      cssWidth: 640,
      cssHeight: 1280,
    });

    await vi.waitFor(() => {
      expect(fake.sentPackets).toHaveLength(2);
      expect(fake.ackedFrames).toEqual([{ streamKey: "rs-1-browser-view-1", streamEpoch: 1, frameSeq: 1 }]);
    });
    expect(timers[0]!.cancelled).toBe(true);
    const decodedPackets = fake.sentPackets.map((p) => {
      const res = decodeRemoteStreamPacket(p.packet);
      return res.ok ? res.packet : null;
    });
    expect(decodedPackets[0]?.kind).toBe("decoder-config");
    if (decodedPackets[0]?.kind === "decoder-config") {
      expect(decodedPackets[0].header.codedWidth).toBe(640);
      expect(decodedPackets[0].header.codedHeight).toBe(1280);
    }
    expect(decodedPackets[1]?.kind).toBe("video-chunk");
    if (decodedPackets[1]?.kind === "video-chunk") {
      expect(decodedPackets[1].header.chunkType).toBe("key");
      expect(decodedPackets[1].header.width).toBe(640);
      expect(decodedPackets[1].header.height).toBe(1280);
    }

    // Static page forced keyframe: NO new raw BGRA frame arrives, yet emit-keyframe re-emits config + key from cached lastFrame!
    fake.emit({ op: "emit-keyframe", streamKey: "rs-1-browser-view-1", streamEpoch: 1 });
    await vi.waitFor(() => {
      expect(fake.sentPackets.length).toBeGreaterThanOrEqual(4);
    });
    // Still only 1 ackFrame (forced keyframe did not invent fake frame acks).
    expect(fake.ackedFrames).toHaveLength(1);

    // Stopping browser stream closes encoder and all cached VideoFrames cleanly.
    fake.emit({ op: "stop", streamKey: "rs-1-browser-view-1" });
    expect(wc.encoders[0]!.closed).toBe(true);
    expect(rawVf.created.every((f) => f.closed)).toBe(true);

    // 2. If no usable frame arrives within 2s on epoch 2 -> reports capture-unavailable for epoch 2 only.
    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-1",
      connectionId: "home",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: 2,
      codec: "h264",
      quality: "balanced",
    });
    const timer2 = timers.find((t) => !t.cancelled && t.id > timers[0]!.id);
    expect(timer2).toBeDefined();
    timer2!.cb();
    expect(fake.events.some((e) => e.streamEpoch === 2 && e.event === "capture-unavailable")).toBe(true);

    // 3. Stopping a browser stream with multiple queued raw frames closes every queued VideoFrame deterministically.
    const countBeforeBurst = rawVf.created.length;
    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-2",
      connectionId: "home",
      channel: "browser",
      targetId: "view-2",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
      cssWidth: 640,
      cssHeight: 360,
    });
    for (let seq = 1; seq <= 4; seq += 1) {
      fake.emitFrame({
        streamKey: "rs-1-browser-view-2",
        streamEpoch: 1,
        frameSeq: seq,
        width: 640,
        height: 360,
        timestampUs: seq * 16_666,
        pixelFormat: "BGRA",
        bgra: new Uint8Array(640 * 360 * 4),
      });
    }
    fake.emit({ op: "stop", streamKey: "rs-1-browser-view-2" });
    await vi.waitFor(() => {
      const burstFrames = rawVf.created.slice(countBeforeBurst);
      expect(burstFrames).toHaveLength(4);
      expect(burstFrames.every((f) => f.closed)).toBe(true);
    });
  });

  it("closes newly constructed VideoEncoder if configure() throws synchronously", async () => {
    const createdRecords: Array<{ closed: boolean }> = [];
    class ThrowingConfigureVideoEncoder {
      state = "unconfigured";
      encodeQueueSize = 0;
      private readonly rec = { closed: false };
      static async isConfigSupported() {
        return { supported: true };
      }
      constructor() {
        createdRecords.push(this.rec);
      }
      configure() {
        throw new Error("configure_boom");
      }
      encode() {}
      close() {
        this.state = "closed";
        this.rec.closed = true;
      }
    }

    const fake = createFakeBridge();
    const rawVf = createFakeRawVideoFrameCtor();
    const sender = createDesktopStreamSender(fake.bridge, {
      VideoEncoder: ThrowingConfigureVideoEncoder as never,
      VideoFrame: rawVf.Ctor,
      probeCapabilities: async () => ({ codecs: ["h264"], jpeg: false }),
      setTimeout: (() => 1) as never,
      clearTimeout: () => {},
    });
    cleanups.push(() => sender.dispose());

    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-throw",
      connectionId: "home",
      channel: "browser",
      targetId: "view-throw",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
    });
    fake.emitFrame({
      streamKey: "rs-1-browser-throw",
      streamEpoch: 1,
      frameSeq: 1,
      width: 320,
      height: 240,
      timestampUs: 1_000,
      pixelFormat: "BGRA",
      bgra: new Uint8Array(320 * 240 * 4),
    });

    await vi.waitFor(() => {
      expect(fake.events.some((e) => e.streamKey === "rs-1-browser-throw" && e.event === "encoder-failed")).toBe(true);
    });
    expect(createdRecords).toHaveLength(1);
    expect(createdRecords[0]!.closed).toBe(true);
    expect(rawVf.created.every((f) => f.closed)).toBe(true);
  });

  it("does not retain a dead slot when MediaStreamTrackProcessor throws synchronously during start", async () => {
    class ThrowingTrackProcessor {
      constructor() {
        throw new Error("processor_init_failed");
      }
    }

    const fake = createFakeBridge();
    const fakeTrack = createFakeStreamTrack("track-sync-fail");
    const sender = createDesktopStreamSender(fake.bridge, {
      MediaStreamTrackProcessor: ThrowingTrackProcessor as never,
      probeCapabilities: async () => ({ codecs: [], jpeg: true }),
      setTimeout: (() => 1) as never,
      clearTimeout: () => {},
    });
    cleanups.push(() => sender.dispose());

    sender.port.syncComputerTargets("home", [
      { targetId: "screen-sync-fail", stream: fakeTrack.stream, offscreen: false },
    ]);

    fake.emit({
      op: "start-jpeg",
      streamKey: "rs-1-computer-sync-fail",
      connectionId: "home",
      channel: "computer-use",
      targetId: "screen-sync-fail",
      streamEpoch: 1,
      quality: "balanced",
      reason: "webcodecs-unsupported",
    });

    await vi.waitFor(() => {
      expect(
        fake.events.filter(
          (e) => e.streamKey === "rs-1-computer-sync-fail" && e.event === "capture-unavailable",
        ),
      ).toHaveLength(1);
    });

    // Marking the target offscreen should NOT fire a duplicate capture-unavailable on a leaked dead slot.
    sender.port.syncComputerTargets("home", [
      { targetId: "screen-sync-fail", stream: fakeTrack.stream, offscreen: true },
    ]);
    await Promise.resolve();
    expect(
      fake.events.filter(
        (e) => e.streamKey === "rs-1-computer-sync-fail" && e.event === "capture-unavailable",
      ),
    ).toHaveLength(1);
  });

  it("evicts lastMetaJsonByConn when computer targets empty without sending duplicate empty syncs (M19)", () => {
    const fake = createFakeBridge();
    const sender = createDesktopStreamSender(fake.bridge, {
      probeCapabilities: async () => ({ codecs: [], jpeg: true }),
    });
    cleanups.push(() => sender.dispose());

    // Initial empty sync for an unknown connection is a no-op.
    sender.port.syncComputerTargets("ephemeral-1", []);
    expect(fake.synced).toHaveLength(0);

    // Non-empty -> empty sends one non-empty and one empty sync, then further empty syncs are no-ops.
    const track = createFakeStreamTrack("t1");
    sender.port.syncComputerTargets("ephemeral-1", [{ targetId: "win-1", stream: track.stream, offscreen: false }]);
    sender.port.syncComputerTargets("ephemeral-1", []);
    sender.port.syncComputerTargets("ephemeral-1", []);
    expect(fake.synced).toEqual([
      { connectionId: "ephemeral-1", targets: [{ targetId: "win-1", hasTrack: true, offscreen: false }] },
      { connectionId: "ephemeral-1", targets: [] },
    ]);
  });

  it("supports WKWebView W4 without MediaStreamTrackProcessor by fetching /__frame/<id> raw BGRA frames for computer-use", async () => {
    const wc = installFakeWebCodecs();
    // Simulate WKWebView main thread: VideoEncoder + VideoFrame exist, MediaStreamTrackProcessor is absent.
    delete (globalThis as Record<string, unknown>).MediaStreamTrackProcessor;
    const origVideoFrame = (globalThis as Record<string, unknown>).VideoFrame;
    const rawVf = createFakeRawVideoFrameCtor();
    (globalThis as Record<string, unknown>).VideoFrame = rawVf.Ctor;
    cleanups.push(() => {
      if (origVideoFrame === undefined) delete (globalThis as Record<string, unknown>).VideoFrame;
      else (globalThis as Record<string, unknown>).VideoFrame = origVideoFrame;
      wc.restore();
    });

    const fake = createFakeBridge();
    const fetchedUrls: string[] = [];
    const frameBytes = new Uint8Array(320 * 240 * 4);
    frameBytes.fill(0x5a);

    const sender = createDesktopStreamSender(fake.bridge, {
      VideoFrame: rawVf.Ctor,
      fetchFrame: (async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchedUrls.push(url);
        return new Response(frameBytes, { status: 200 });
      }) as typeof fetch,
    });
    cleanups.push(() => sender.dispose());

    await vi.waitFor(() => {
      expect(fake.capabilities).toHaveLength(1);
    });
    expect((fake.capabilities[0] as { codecs: string[] }).codecs).toEqual(["h264", "vp9"]);

    fake.emit({
      op: "start-video",
      streamKey: "rs-1-computer-use-win-9",
      connectionId: "home",
      channel: "computer-use",
      targetId: "win-9",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
    });

    // Rejects non-/__frame/ URLs without fetching.
    fake.emitFrame({
      streamKey: "rs-1-computer-use-win-9",
      streamEpoch: 1,
      frameSeq: 1,
      width: 320,
      height: 240,
      timestampUs: 1000,
      pixelFormat: "BGRA",
      frameUrl: "https://evil.example/frame",
    });
    expect(fetchedUrls).toHaveLength(0);

    // Fetches same-origin /__frame/<id> into Uint8Array, encodes decoder-config + key, and acks frameSeq.
    fake.emitFrame({
      streamKey: "rs-1-computer-use-win-9",
      streamEpoch: 1,
      frameSeq: 2,
      width: 320,
      height: 240,
      timestampUs: 2000,
      pixelFormat: "BGRA",
      frameUrl: "/__frame/frame-abc",
    });

    await vi.waitFor(() => {
      expect(fetchedUrls).toEqual(["/__frame/frame-abc"]);
      expect(fake.sentPackets.length).toBeGreaterThanOrEqual(2);
      expect(fake.ackedFrames).toEqual([{ streamKey: "rs-1-computer-use-win-9", streamEpoch: 1, frameSeq: 2 }]);
    });
  });
});
