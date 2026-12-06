import { afterEach, describe, expect, it, vi } from "vitest";

import { decodeRemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/wire";

import type {
  BridgeStreamSenderCommand,
  BridgeStreamSenderTargetEvent,
} from "../../bridge/stream-sender.js";
import {
  createDesktopStreamSender,
  type DesktopStreamSenderBridge,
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
    const synced: Array<{ connectionId: string; targets: readonly unknown[] }> = [];
    const sentPackets: Array<{ streamKey: string; packet: Uint8Array }> = [];
    const events: BridgeStreamSenderTargetEvent[] = [];
    const clearedTabCaptures: Array<{ readonly streamKey: string; readonly streamEpoch?: number }> = [];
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
        async clearTabCapture(input) {
          clearedTabCaptures.push(input);
          return { ok: true };
        },
      },
      on: {
        streamSenderCommand(listener) {
          commandListeners.add(listener);
          return () => commandListeners.delete(listener);
        },
      },
    };

    return {
      bridge,
      emit(cmd: BridgeStreamSenderCommand) {
        for (const listener of [...commandListeners]) listener(cmd);
      },
      synced,
      sentPackets,
      events,
      clearedTabCaptures,
      capabilities,
    };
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

  it("stops self-opened browser tab capture tracks on stop and clears main tab capture reservation", async () => {
    const wc = installFakeWebCodecs();
    cleanups.push(wc.restore);
    const fake = createFakeBridge();
    const tabTrack = createFakeStreamTrack("tab-track-1");

    const sender = createDesktopStreamSender(fake.bridge, {
      getTabMediaStream: async () => tabTrack.stream,
    });
    cleanups.push(() => sender.dispose());

    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-1",
      connectionId: "home",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
      mediaSourceId: "tab:source-1",
      cssWidth: 1280,
      cssHeight: 800,
    });

    await vi.waitFor(() => {
      expect(fake.clearedTabCaptures.some((c) => c.streamKey === "rs-1-browser-view-1")).toBe(true);
    });

    tabTrack.pushFrame(makeFakeFrame(0));
    await vi.waitFor(() => {
      expect(fake.sentPackets.some((p) => p.streamKey === "rs-1-browser-view-1")).toBe(true);
    });

    // Stopping browser tab stream MUST stop the self-opened track!
    fake.emit({ op: "stop", streamKey: "rs-1-browser-view-1" });
    expect(tabTrack.stopSpy).toHaveBeenCalledTimes(1);
  });

  it("times out hung browser tab getUserMedia to JPEG fallback, stops late-resolved tracks, and isolates stale generations from newer reservations", async () => {
    const wc = installFakeWebCodecs();
    cleanups.push(wc.restore);
    const fake = createFakeBridge();

    const timers: Array<{ readonly id: number; readonly delayMs: number; readonly cb: () => void; cancelled: boolean }> = [];
    let nextTimerId = 1;
    const pendingResolvers: Array<{
      readonly sourceId: string;
      readonly resolve: (stream: MediaStream) => void;
      readonly reject: (err: Error) => void;
    }> = [];

    const sender = createDesktopStreamSender(fake.bridge, {
      getTabMediaStream: (sourceId) =>
        new Promise<MediaStream>((resolve, reject) => {
          pendingResolvers.push({ sourceId, resolve, reject });
        }),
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

    // 1. First start-video hangs in getTabMediaStream -> finite acquire timer must fire and fall back ONLY epoch 1.
    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-1",
      connectionId: "home",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: 1,
      codec: "h264",
      quality: "balanced",
      mediaSourceId: "tab:source-hung-1",
      cssWidth: 1280,
      cssHeight: 800,
    });
    expect(pendingResolvers).toHaveLength(1);
    const acquireTimer1 = timers.find((t) => !t.cancelled);
    expect(acquireTimer1).toBeDefined();
    expect(acquireTimer1!.delayMs).toBeGreaterThan(0);

    acquireTimer1!.cb();
    expect(fake.events).toEqual([
      {
        streamKey: "rs-1-browser-view-1",
        streamEpoch: 1,
        event: "capture-unavailable",
        reason: "capture-unavailable",
      },
    ]);
    expect(fake.clearedTabCaptures).toEqual([{ streamKey: "rs-1-browser-view-1", streamEpoch: 1 }]);

    // Late resolution of epoch 1's hung getUserMedia MUST immediately stop all its tracks and emit 0 extra events/clears!
    const lateTrack1 = createFakeStreamTrack("late-track-1");
    pendingResolvers[0]!.resolve(lateTrack1.stream);
    await Promise.resolve();
    await Promise.resolve();
    expect(lateTrack1.stopSpy).toHaveBeenCalledTimes(1);
    expect(fake.events).toHaveLength(1);
    expect(fake.clearedTabCaptures).toHaveLength(1);

    // 2. Generation 2 hangs, then gets stopped & replaced by generation 3 (epoch 3):
    //    stale generation 2 resolving/rejecting late MUST NOT report events, cancel gen 3's timer, or clear gen 3's reservation!
    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-1",
      connectionId: "home",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: 2,
      codec: "h264",
      quality: "balanced",
      mediaSourceId: "tab:source-hung-2",
    });
    expect(pendingResolvers).toHaveLength(2);
    const acquireTimer2 = timers.find((t) => !t.cancelled && t.id !== acquireTimer1!.id);
    expect(acquireTimer2).toBeDefined();

    fake.emit({ op: "stop", streamKey: "rs-1-browser-view-1" });
    expect(acquireTimer2!.cancelled).toBe(true);

    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-1",
      connectionId: "home",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: 3,
      codec: "h264",
      quality: "balanced",
      mediaSourceId: "tab:source-live-3",
    });
    expect(pendingResolvers).toHaveLength(3);
    const acquireTimer3 = timers.find((t) => !t.cancelled && t.id !== acquireTimer1!.id && t.id !== acquireTimer2!.id);
    expect(acquireTimer3).toBeDefined();

    // Late resolution of superseded epoch 2 stops its own late track, leaves epoch 3 timer & reservation untouched, and emits 0 events!
    const lateTrack2 = createFakeStreamTrack("late-track-2");
    pendingResolvers[1]!.resolve(lateTrack2.stream);
    await Promise.resolve();
    await Promise.resolve();
    expect(lateTrack2.stopSpy).toHaveBeenCalledTimes(1);
    expect(acquireTimer3!.cancelled).toBe(false);
    expect(fake.events).toHaveLength(1);
    expect(fake.clearedTabCaptures).toHaveLength(1);

    // Epoch 3 succeeds cleanly and clears ONLY epoch 3's reservation.
    const liveTrack3 = createFakeStreamTrack("live-track-3");
    pendingResolvers[2]!.resolve(liveTrack3.stream);
    await vi.waitFor(() => {
      expect(fake.clearedTabCaptures).toEqual([
        { streamKey: "rs-1-browser-view-1", streamEpoch: 1 },
        { streamKey: "rs-1-browser-view-1", streamEpoch: 3 },
      ]);
    });
    expect(acquireTimer3!.cancelled).toBe(true);
    expect(liveTrack3.stopSpy).not.toHaveBeenCalled();

    fake.emit({ op: "stop", streamKey: "rs-1-browser-view-1" });
    expect(liveTrack3.stopSpy).toHaveBeenCalledTimes(1);

    // 3. Disposing while a tab getUserMedia is pending cancels its acquire timer and stops late tracks with 0 bridge calls.
    fake.emit({
      op: "start-video",
      streamKey: "rs-1-browser-view-1",
      connectionId: "home",
      channel: "browser",
      targetId: "view-1",
      streamEpoch: 4,
      codec: "h264",
      quality: "balanced",
      mediaSourceId: "tab:source-hung-4",
    });
    expect(pendingResolvers).toHaveLength(4);
    const acquireTimer4 = timers.find((t) => !t.cancelled && t.id > acquireTimer3!.id);
    expect(acquireTimer4).toBeDefined();

    sender.dispose();
    expect(acquireTimer4!.cancelled).toBe(true);
    const lateTrack4 = createFakeStreamTrack("late-track-4");
    pendingResolvers[3]!.resolve(lateTrack4.stream);
    await Promise.resolve();
    await Promise.resolve();
    expect(lateTrack4.stopSpy).toHaveBeenCalledTimes(1);
    expect(fake.events).toHaveLength(1);
    expect(fake.clearedTabCaptures).toHaveLength(2);
  });
});
