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
    const clearedTabCaptures: string[] = [];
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
          clearedTabCaptures.push(input.streamKey);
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
      expect(fake.clearedTabCaptures).toContain("rs-1-browser-view-1");
    });

    tabTrack.pushFrame(makeFakeFrame(0));
    await vi.waitFor(() => {
      expect(fake.sentPackets.some((p) => p.streamKey === "rs-1-browser-view-1")).toBe(true);
    });

    // Stopping browser tab stream MUST stop the self-opened track!
    fake.emit({ op: "stop", streamKey: "rs-1-browser-view-1" });
    expect(tabTrack.stopSpy).toHaveBeenCalledTimes(1);
  });
});
