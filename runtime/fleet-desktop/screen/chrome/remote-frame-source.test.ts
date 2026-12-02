import { describe, expect, it, vi } from "vitest";
import {
  REMOTE_FRAME_STREAM_CONTENT_TYPE,
  encodeRemoteBrowserFrame,
} from "@fleet-console/protocol/desktop/browser-remote";

import {
  buildChromeFrameStreamPath,
  createAppSchemeRemoteFrameSource,
  type RemoteFramePacket,
} from "./index.js";

function makeJpeg(tag: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, tag & 0xff, 0x01, 0x02, 0x03, 0x04]);
}

describe("createAppSchemeRemoteFrameSource (renderer consumer)", () => {
  it("requests a fresh single-use ticket per open, decodes FBF1 binary chunks, revokes superseded blob URLs, and clears on tab switch", async () => {
    const requestedUrls: string[] = [];
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;
    let ticketSeq = 0;

    const openRemoteFrames = vi.fn(async ({ tabId }: { readonly surface: unknown; readonly tabId: string }) => ({
      ticket: `ticket-${tabId}-${++ticketSeq}-abcdef0123456789`,
      expiresInMs: 5_000,
    }));

    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const fakeFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      requestedUrls.push(String(input));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": REMOTE_FRAME_STREAM_CONTENT_TYPE },
      });
    });

    const source = createAppSchemeRemoteFrameSource({
      surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
      openRemoteFrames,
      fetch: fakeFetch,
      createObjectUrl: () => {
        const next = `blob:fleet-desktop://app/frame-${++urlSeq}`;
        createdUrls.push(next);
        return next;
      },
      revokeObjectUrl: (url) => {
        revokedUrls.push(url);
      },
    });

    const packets: Array<RemoteFramePacket | null> = [];
    const unsub = source.subscribe((p) => packets.push(p));

    source.setActiveTab("tab-1");
    await vi.waitFor(() => expect(streamController).not.toBeNull());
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

    // Send 2 frames packed inside a single network chunk -> only the latest frame (seq 2) creates a Blob URL.
    const f1 = encodeRemoteBrowserFrame(
      { seq: 1, at: 100, width: 1280, height: 800, cssWidth: 1280, cssHeight: 800 },
      makeJpeg(0x01),
    );
    const f2 = encodeRemoteBrowserFrame(
      { seq: 2, at: 110, width: 1280, height: 800, cssWidth: 1280, cssHeight: 800 },
      makeJpeg(0x02),
    );
    const combined = new Uint8Array(f1.byteLength + f2.byteLength);
    combined.set(f1, 0);
    combined.set(f2, f1.byteLength);
    streamController!.enqueue(combined);

    await vi.waitFor(() => expect(packets).toHaveLength(1));
    expect(packets[0]).toEqual({
      tabId: "tab-1",
      src: "blob:fleet-desktop://app/frame-1",
      meta: { cssWidth: 1280, cssHeight: 800 },
    });
    expect(createdUrls).toEqual(["blob:fleet-desktop://app/frame-1"]);
    expect(revokedUrls).toEqual([]);

    // Next frame revokes frame-1 immediately after publishing frame-2.
    const f3 = encodeRemoteBrowserFrame(
      { seq: 3, at: 120, width: 1280, height: 800, cssWidth: 640, cssHeight: 400 },
      makeJpeg(0x03),
    );
    streamController!.enqueue(f3);

    await vi.waitFor(() => expect(packets).toHaveLength(2));
    expect(packets[1]).toEqual({
      tabId: "tab-1",
      src: "blob:fleet-desktop://app/frame-2",
      meta: { cssWidth: 640, cssHeight: 400 },
    });
    expect(revokedUrls).toEqual(["blob:fleet-desktop://app/frame-1"]);

    // Switching tabs clears stale packet, revokes frame-2, and acquires a fresh ticket for tab-2.
    source.setActiveTab("tab-2");
    expect(source.getCurrent()).toBeNull();
    expect(revokedUrls).toEqual(["blob:fleet-desktop://app/frame-1", "blob:fleet-desktop://app/frame-2"]);
    await vi.waitFor(() => expect(requestedUrls).toHaveLength(2));
    expect(requestedUrls[1]).toBe(
      "/chrome-frames/remote-1/viewer-1?tabId=tab-2&ticket=ticket-tab-2-2-abcdef0123456789",
    );

    unsub();
    source.dispose();
  });
});
