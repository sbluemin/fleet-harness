// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { encodeRemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/wire";
import type { RemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/contract";

import {
  buildChromeFrameStreamPath,
  CHROME_REMOTE_FRAME_TAB_HEADER,
  CHROME_REMOTE_STREAM_CONTENT_TYPE,
  createAppSchemeRemoteFrameSource,
  type ChromeRemoteStreamControlInput,
  type RemoteFramePacket,
} from "./index.js";

function makeJpeg(tag: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, tag & 0xff, 0x01, 0x02, 0x03, 0x04]);
}

function createFakeCanvas(): {
  readonly canvas: HTMLCanvasElement;
  readonly drawCalls: Array<{ readonly width: number; readonly height: number }>;
  readonly clearCalls: number[];
} {
  const drawCalls: Array<{ readonly width: number; readonly height: number }> = [];
  const clearCalls: number[] = [];
  const ctx = {
    drawImage: vi.fn((_src: unknown, _x: number, _y: number, w: number, h: number) => {
      drawCalls.push({ width: w, height: h });
    }),
    clearRect: vi.fn((_x: number, _y: number, w: number, h: number) => {
      clearCalls.push(w * h);
    }),
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, drawCalls, clearCalls };
}

describe("createAppSchemeRemoteFrameSource (D1 FRS1 renderer consumer)", () => {
  it("announces capabilities, splits fragmented/coalesced FRS1 packets, renders on shared canvas, and clears stale results on tab switch", async () => {
    const requestedUrls: string[] = [];
    const controlCalls: ChromeRemoteStreamControlInput[] = [];
    let ticketSeq = 0;

    const openRemoteFrames = vi.fn(async ({ tabId }: { readonly surface: unknown; readonly tabId: string }) => ({
      ticket: `ticket-${tabId}-${++ticketSeq}-abcdef0123456789`,
      expiresInMs: 5_000,
    }));
    const remoteStreamControl = vi.fn(async (input: ChromeRemoteStreamControlInput) => {
      controlCalls.push(input);
    });

    const controllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
    const fakeFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      requestedUrls.push(String(input));
      const tabId = new URL(String(input), "https://fleet-desktop.local").searchParams.get("tabId") ?? "";
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.push(controller);
        },
      });
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": CHROME_REMOTE_STREAM_CONTENT_TYPE,
          [CHROME_REMOTE_FRAME_TAB_HEADER]: tabId,
        },
      });
    });

    const closedBitmaps: number[] = [];
    let bitmapId = 0;
    const createImageBitmapMock = vi.fn(async () => {
      const id = ++bitmapId;
      return {
        width: 1280,
        height: 800,
        close: () => {
          closedBitmaps.push(id);
        },
      };
    });

    const { canvas, drawCalls, clearCalls } = createFakeCanvas();

    const source = createAppSchemeRemoteFrameSource({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      openRemoteFrames,
      remoteStreamControl,
      fetch: fakeFetch,
      capabilities: { codecs: [], jpeg: true },
      rendererDeps: { createImageBitmap: createImageBitmapMock },
    });
    source.getSession().attachCanvas(canvas);

    const packets: Array<RemoteFramePacket | null> = [];
    const unsub = source.subscribe((p) => packets.push(p));

    source.setActiveTab("tab-1");
    await vi.waitFor(() => expect(controllers).toHaveLength(1));

    expect(controlCalls[0]).toEqual({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      tabId: "tab-1",
      action: "capabilities",
      capabilities: { codecs: [], jpeg: true },
    });
    expect(openRemoteFrames).toHaveBeenCalledWith({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      tabId: "tab-1",
    });
    expect(requestedUrls[0]).toBe(
      buildChromeFrameStreamPath(
        { connectionId: "remote-1", surfaceId: "viewer-1" },
        "tab-1",
        "ticket-tab-1-1-abcdef0123456789",
      ),
    );

    // Pack subscribed + 2 JPEG FRS1 packets across a fragmented 16-byte prefix and coalesced tail.
    const subscribedBytes = encodeRemoteStreamPacket({
      kind: "control",
      message: {
        type: "subscribed",
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        mode: "jpeg",
        quality: "balanced",
      },
    });
    const jpeg1: RemoteStreamPacket = {
      kind: "jpeg",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        seq: 1,
        capturedAtMs: 100,
        width: 1280,
        height: 800,
        cssWidth: 1280,
        cssHeight: 800,
      },
      data: makeJpeg(0x01),
    };
    const jpeg2: RemoteStreamPacket = {
      kind: "jpeg",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        seq: 2,
        capturedAtMs: 110,
        width: 1280,
        height: 800,
        cssWidth: 640,
        cssHeight: 400,
      },
      data: makeJpeg(0x02),
    };
    // Split across 4 chunks: mid-prefix (byte 7), mid-header, mid-payload of a multi-KB JPEG,
    // and final tail coalesced with a complete second packet (zero-copy fast path).
    const bigJpeg1 = new Uint8Array(4096);
    bigJpeg1[0] = 0xff;
    bigJpeg1[1] = 0xd8;
    bigJpeg1[2] = 0xff;
    bigJpeg1[3] = 0x01;
    const bytes1 = encodeRemoteStreamPacket({ ...jpeg1, data: bigJpeg1 });
    const bytes2 = encodeRemoteStreamPacket(jpeg2);

    const combined = new Uint8Array(subscribedBytes.byteLength + bytes1.byteLength + bytes2.byteLength);
    combined.set(subscribedBytes, 0);
    combined.set(bytes1, subscribedBytes.byteLength);
    combined.set(bytes2, subscribedBytes.byteLength + bytes1.byteLength);

    const p1Start = subscribedBytes.byteLength;
    controllers[0]!.enqueue(combined.subarray(0, 7));
    controllers[0]!.enqueue(combined.subarray(7, p1Start + 24));
    controllers[0]!.enqueue(combined.subarray(p1Start + 24, p1Start + 1500));
    controllers[0]!.enqueue(combined.subarray(p1Start + 1500));

    await vi.waitFor(() => expect(packets.length).toBeGreaterThanOrEqual(1));
    expect(packets.at(-1)).toEqual({
      tabId: "tab-1",
      src: null,
      meta: { cssWidth: 640, cssHeight: 400 },
    });
    expect(drawCalls.length).toBeGreaterThanOrEqual(1);
    expect(closedBitmaps.length).toBe(drawCalls.length);

    // Subsequent frame with identical CSS dimensions paints on canvas without redundant React packet emits.
    const emitsBeforeSameSize = packets.length;
    const drawsBeforeSameSize = drawCalls.length;
    controllers[0]!.enqueue(
      encodeRemoteStreamPacket({
        kind: "jpeg",
        header: {
          channel: "browser",
          targetId: "tab-1",
          streamEpoch: 1,
          seq: 3,
          capturedAtMs: 120,
          width: 1280,
          height: 800,
          cssWidth: 640,
          cssHeight: 400,
        },
        data: makeJpeg(0x03),
      }),
    );
    await vi.waitFor(() => expect(drawCalls.length).toBeGreaterThan(drawsBeforeSameSize));
    expect(packets.length).toBe(emitsBeforeSameSize);

    // Switching tabs clears stale packet/canvas immediately and opens a fresh ticket for tab-2.
    const clearsBeforeSwitch = clearCalls.length;
    source.setActiveTab("tab-2");
    expect(source.getCurrent()).toBeNull();
    expect(clearCalls.length).toBeGreaterThan(clearsBeforeSwitch);
    await vi.waitFor(() => expect(requestedUrls).toHaveLength(2));
    expect(requestedUrls[1]).toBe(
      "/chrome-frames/remote-1/viewer-1?tabId=tab-2&ticket=ticket-tab-2-2-abcdef0123456789",
    );

    unsub();
    source.dispose();
  });

  it("rejects mismatched X-Fleet-Frame-Tab-Id responses without rendering", async () => {
    const openRemoteFrames = vi.fn(async () => ({
      ticket: "ticket-mismatch-abcdef0123456789",
      expiresInMs: 5_000,
    }));
    const fakeFetch: typeof globalThis.fetch = vi.fn(async () => {
      const bytes = encodeRemoteStreamPacket({
        kind: "jpeg",
        header: {
          channel: "browser",
          targetId: "tab-other",
          streamEpoch: 1,
          seq: 1,
          capturedAtMs: 100,
          width: 640,
          height: 400,
        },
        data: makeJpeg(0x09),
      });
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": CHROME_REMOTE_STREAM_CONTENT_TYPE,
          [CHROME_REMOTE_FRAME_TAB_HEADER]: "tab-other",
        },
      });
    });

    const createImageBitmapMock = vi.fn(async () => ({ width: 640, height: 400, close: vi.fn() }));
    const { canvas, drawCalls } = createFakeCanvas();

    const source = createAppSchemeRemoteFrameSource({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      openRemoteFrames,
      fetch: fakeFetch,
      capabilities: { codecs: [], jpeg: true },
      rendererDeps: { createImageBitmap: createImageBitmapMock },
    });
    source.getSession().attachCanvas(canvas);
    const unsub = source.subscribe(() => undefined);

    source.setActiveTab("tab-1");
    await vi.waitFor(() => expect(fakeFetch).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    expect(source.getCurrent()).toBeNull();
    expect(drawCalls).toHaveLength(0);
    expect(createImageBitmapMock).not.toHaveBeenCalled();

    unsub();
    source.dispose();
  });

  it("cancels an idle reader immediately on dispose and removes pause abort listeners after retry timers fire", async () => {
    const cancelSpy = vi.fn();
    let fetchCalls = 0;
    const openRemoteFrames = vi.fn(async () => {
      fetchCalls += 1;
      if (fetchCalls <= 3) throw new Error("transient_open_failure");
      return {
        ticket: "ticket-cancel-abcdef0123456789",
        expiresInMs: 5_000,
      };
    });

    const addSpy = vi.spyOn(AbortSignal.prototype, "addEventListener");
    const removeSpy = vi.spyOn(AbortSignal.prototype, "removeEventListener");
    let streamOpened = false;
    const fakeFetch: typeof globalThis.fetch = vi.fn(async () => {
      streamOpened = true;
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelSpy();
        },
      });
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": CHROME_REMOTE_STREAM_CONTENT_TYPE,
          [CHROME_REMOTE_FRAME_TAB_HEADER]: "tab-1",
        },
      });
    });

    const scheduled: Array<() => void> = [];
    const source = createAppSchemeRemoteFrameSource({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      openRemoteFrames,
      fetch: fakeFetch,
      capabilities: { codecs: [], jpeg: true },
      setTimeout: (fn) => {
        scheduled.push(fn);
        return scheduled.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: () => undefined,
    });
    const unsub = source.subscribe(() => undefined);

    try {
      source.setActiveTab("tab-1");
      // Step through 3 consecutive retry pauses; each completed timer must detach its abort listener.
      for (let i = 1; i <= 3; i += 1) {
        await vi.waitFor(() => expect(scheduled.length).toBe(i));
        scheduled[i - 1]!();
      }
      await vi.waitFor(() => expect(streamOpened).toBe(true));

      const pauseRemoves = removeSpy.mock.calls.filter(([type]) => type === "abort").length;
      expect(pauseRemoves).toBeGreaterThanOrEqual(3);

      // While idle awaiting reader.read(), dispose() must cancel the underlying ReadableStream immediately.
      source.dispose();
      await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));

      await vi.waitFor(() => {
        const totalAdds = addSpy.mock.calls.filter(([type]) => type === "abort").length;
        const totalRemoves = removeSpy.mock.calls.filter(([type]) => type === "abort").length;
        expect(totalRemoves).toBeGreaterThanOrEqual(totalAdds);
      });
    } finally {
      unsub();
      source.dispose();
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });
});
