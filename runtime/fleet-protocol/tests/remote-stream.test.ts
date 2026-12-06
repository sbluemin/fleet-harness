import {
  REMOTE_STREAM_MAX_DECODER_DESCRIPTION_BYTES,
  REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
  REMOTE_STREAM_PUBLISHER_WS_PATH,
  REMOTE_STREAM_VIEWER_TICKET_PATH,
  REMOTE_STREAM_VIEWER_WS_PATH,
  negotiateRemoteStreamTarget,
  pickRemoteStreamQuality,
  type RemoteStreamCapabilities,
  type RemoteStreamDecoderConfigHeader,
  type RemoteStreamJpegFrameHeader,
  type RemoteStreamMediaMode,
  type RemoteStreamPacket,
  type RemoteStreamVideoChunkHeader,
  type RemoteStreamViewerDemand,
} from "../foundation/remote-stream/contract.js";
import {
  createRemoteStreamPublisherState,
  createRemoteStreamSessionState,
  transitionRemoteStreamPublisher,
  transitionRemoteStreamSession,
} from "../foundation/remote-stream/fallback.js";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
  type RemoteStreamWireErrorCode,
} from "../foundation/remote-stream/wire.js";
import vectors from "../foundation/remote-stream/vectors/remote-stream.json" with { type: "json" };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`Assertion failed (${label}): expected ${b}, got ${a}`);
  }
}

function assertThrows(fn: () => void, expectedFragment: string, label: string): void {
  try {
    fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert(message.includes(expectedFragment), `${label}: expected error containing "${expectedFragment}", got "${message}"`);
    return;
  }
  throw new Error(`Assertion failed (${label}): expected throw containing "${expectedFragment}"`);
}

function fromBase64(encoded: string): Uint8Array {
  if (encoded.length === 0) return new Uint8Array(0);
  const bin = atob(encoded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const SAMPLE_AVCC = new Uint8Array([0x01, 0x42, 0x00, 0x1f]);
const SAMPLE_KEY = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65]);
const SAMPLE_DELTA = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41]);

test("fixed endpoint paths stay under /api/v1/ and distinguish viewer vs publisher upgrades", () => {
  assert(REMOTE_STREAM_VIEWER_TICKET_PATH.startsWith("/api/v1/"), "viewer ticket path prefix");
  assert(REMOTE_STREAM_VIEWER_WS_PATH.startsWith("/api/v1/"), "viewer ws path prefix");
  assert(REMOTE_STREAM_PUBLISHER_WS_PATH.startsWith("/api/v1/desktop/"), "publisher ws path prefix");
  assertEqual(
    new Set<string>([REMOTE_STREAM_VIEWER_TICKET_PATH, REMOTE_STREAM_VIEWER_WS_PATH, REMOTE_STREAM_PUBLISHER_WS_PATH]).size,
    3,
    "distinct upgrade paths",
  );
});

test("positive wire packet vectors round-trip byte-for-byte", () => {
  for (const entry of vectors.packets.positive) {
    const expectedFrame = fromBase64(entry.frameBase64);
    const decoded = decodeRemoteStreamPacket(expectedFrame);
    assert(decoded.ok, `${entry.name}: decode failed (${decoded.ok ? "" : decoded.error})`);

    let runtimePacket: RemoteStreamPacket;
    if (entry.packet.kind === "control") {
      runtimePacket = { kind: "control", message: entry.packet.message as never };
      assertEqual(decoded.packet, runtimePacket, `${entry.name} control payload`);
    } else if (entry.packet.kind === "decoder-config") {
      const description = fromBase64(entry.packet.descriptionBase64 ?? "");
      runtimePacket = { kind: "decoder-config", header: entry.packet.header as RemoteStreamDecoderConfigHeader, description };
      assert(decoded.packet.kind === "decoder-config", `${entry.name} kind`);
      assertEqual(decoded.packet.header, runtimePacket.header, `${entry.name} header`);
      assert(bytesEqual(decoded.packet.description, description), `${entry.name} description bytes`);
    } else if (entry.packet.kind === "video-chunk") {
      const data = fromBase64(entry.packet.dataBase64 ?? "");
      runtimePacket = { kind: "video-chunk", header: entry.packet.header as RemoteStreamVideoChunkHeader, data };
      assert(decoded.packet.kind === "video-chunk", `${entry.name} kind`);
      assertEqual(decoded.packet.header, runtimePacket.header, `${entry.name} header`);
      assert(bytesEqual(decoded.packet.data, data), `${entry.name} chunk bytes`);
    } else {
      const data = fromBase64(entry.packet.dataBase64 ?? "");
      runtimePacket = { kind: "jpeg", header: entry.packet.header as RemoteStreamJpegFrameHeader, data };
      assert(decoded.packet.kind === "jpeg", `${entry.name} kind`);
      assertEqual(decoded.packet.header, runtimePacket.header, `${entry.name} header`);
      assert(bytesEqual(decoded.packet.data, data), `${entry.name} jpeg bytes`);
    }

    const reencoded = encodeRemoteStreamPacket(runtimePacket);
    assert(bytesEqual(reencoded, expectedFrame), `${entry.name}: re-encoded bytes differ`);

    // Verify decoding from a non-zero byteOffset view (such as a pooled Node Buffer slab).
    const padded = new Uint8Array(expectedFrame.byteLength + 11);
    padded.set(expectedFrame, 7);
    const sliced = decodeRemoteStreamPacket(padded.subarray(7, 7 + expectedFrame.byteLength));
    assert(sliced.ok, `${entry.name}: non-zero byteOffset decode failed`);
  }
});

test("negative wire packet vectors fail closed with exact error codes", () => {
  for (const entry of vectors.packets.negative) {
    const raw = fromBase64(entry.frameBase64);
    const decoded = decodeRemoteStreamPacket(raw);
    assert(!decoded.ok, `${entry.name}: unexpectedly succeeded`);
    assertEqual(decoded.error, entry.expectedError as RemoteStreamWireErrorCode, `${entry.name} error`);
  }

  // Encoder also rejects oversized payloads and non-JPEG data before emitting bytes.
  assertThrows(
    () =>
      encodeRemoteStreamPacket({
        kind: "decoder-config",
        header: {
          channel: "browser",
          targetId: "tab-1",
          streamEpoch: 1,
          codec: "h264",
          codecString: "avc1.42001f",
          codedWidth: 1280,
          codedHeight: 800,
        },
        description: new Uint8Array(REMOTE_STREAM_MAX_DECODER_DESCRIPTION_BYTES + 1),
      }),
    "payload_too_large",
    "oversized decoder description",
  );

  assertThrows(
    () =>
      encodeRemoteStreamPacket({
        kind: "video-chunk",
        header: {
          channel: "computer-use",
          targetId: "win-1",
          streamEpoch: 1,
          seq: 1,
          codec: "vp9",
          chunkType: "key",
          timestampUs: 0,
          capturedAtMs: 100,
          width: 1280,
          height: 720,
        },
        data: new Uint8Array(REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES + 1),
      }),
    "payload_too_large",
    "oversized media payload",
  );

  assertThrows(
    () =>
      encodeRemoteStreamPacket({
        kind: "jpeg",
        header: {
          channel: "browser",
          targetId: "tab-1",
          streamEpoch: 1,
          seq: 1,
          capturedAtMs: 100,
          width: 1280,
          height: 800,
        },
        data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      }),
    "invalid_jpeg",
    "non-jpeg payload",
  );
});

test("target mode negotiation and quality arbitration match golden vectors", () => {
  for (const entry of vectors.negotiation) {
    const actual = negotiateRemoteStreamTarget(
      entry.publisher as RemoteStreamCapabilities,
      entry.viewers as readonly RemoteStreamViewerDemand[],
      entry.previous as { active: boolean; mode: RemoteStreamMediaMode; fallbackReason?: never } | undefined,
    );
    assertEqual(actual, entry.expected, entry.name);
  }

  assertEqual(pickRemoteStreamQuality(["low", "balanced", "high"]), "high", "highest quality");
  assertEqual(pickRemoteStreamQuality([null, undefined]), "balanced", "default balanced");
});

test("receiver session enforces config->key gating, css viewport preservation, and slow-viewer recovery without JPEG fallback", () => {
  let state = createRemoteStreamSessionState({ codecs: ["h264", "vp9"], jpeg: true }, "balanced");

  let step = transitionRemoteStreamSession(state, {
    type: "subscribe",
    target: { channel: "browser", targetId: "tab-1" },
    quality: "high",
  });
  state = step.state;
  assertEqual(state.phase, "subscribing", "subscribing phase");
  assertEqual(step.actions, [
    { type: "send-control", message: { type: "subscribe", channel: "browser", targetId: "tab-1", quality: "high" } },
  ], "subscribe action");

  step = transitionRemoteStreamSession(state, {
    type: "subscribed",
    message: { type: "subscribed", channel: "browser", targetId: "tab-1", streamEpoch: 1, mode: "h264", quality: "high" },
  });
  state = step.state;
  assertEqual(state.phase, "awaiting-config", "awaiting-config");

  const configHeader: RemoteStreamDecoderConfigHeader = {
    channel: "browser",
    targetId: "tab-1",
    streamEpoch: 1,
    codec: "h264",
    codecString: "avc1.42001f",
    codedWidth: 1280,
    codedHeight: 800,
    cssWidth: 640,
    cssHeight: 400,
  };
  step = transitionRemoteStreamSession(state, { type: "decoder-config", header: configHeader, description: SAMPLE_AVCC });
  state = step.state;
  assertEqual(state.phase, "awaiting-keyframe", "awaiting-keyframe");
  assert(step.actions.some((a) => a.type === "configure-decoder"), "emits configure-decoder");

  // Delta before first keyframe must be dropped.
  step = transitionRemoteStreamSession(state, {
    type: "video-chunk",
    header: {
      channel: "browser", targetId: "tab-1", streamEpoch: 1, seq: 1, codec: "h264", chunkType: "delta",
      timestampUs: 0, capturedAtMs: 1000, width: 1280, height: 800, cssWidth: 640, cssHeight: 400,
    },
    data: SAMPLE_DELTA,
  });
  state = step.state;
  assertEqual(state.phase, "awaiting-keyframe", "delta dropped before key");
  assertEqual(step.actions.length, 0, "no decode action before key");

  // First keyframe enters streaming-video.
  step = transitionRemoteStreamSession(state, {
    type: "video-chunk",
    header: {
      channel: "browser", targetId: "tab-1", streamEpoch: 1, seq: 2, codec: "h264", chunkType: "key",
      timestampUs: 33333, capturedAtMs: 1033, width: 1280, height: 800, cssWidth: 640, cssHeight: 400,
    },
    data: SAMPLE_KEY,
  });
  state = step.state;
  assertEqual(state.phase, "streaming-video", "streaming-video after key");
  assertEqual(step.actions.length, 1, "decodes keyframe");
  assert(step.actions[0]?.type === "decode-video-chunk" && step.actions[0].header.cssWidth === 640, "preserves cssWidth");

  // Seq gap on delta (2 -> 4) requests keyframe recovery individually without triggering JPEG fallback.
  step = transitionRemoteStreamSession(state, {
    type: "video-chunk",
    header: {
      channel: "browser", targetId: "tab-1", streamEpoch: 1, seq: 4, codec: "h264", chunkType: "delta",
      timestampUs: 99999, capturedAtMs: 1100, width: 1280, height: 800, cssWidth: 640, cssHeight: 400,
    },
    data: SAMPLE_DELTA,
  });
  state = step.state;
  assertEqual(state.phase, "awaiting-keyframe", "awaits keyframe on gap");
  assertEqual(state.forceJpegForTarget, false, "never forces JPEG on packet loss");
  assertEqual(step.actions, [
    { type: "send-control", message: { type: "request-keyframe", channel: "browser", targetId: "tab-1", reason: "packet-loss" } },
  ], "requests keyframe");

  // Subsequent keyframe (seq 5) recovers video playback cleanly.
  step = transitionRemoteStreamSession(state, {
    type: "video-chunk",
    header: {
      channel: "browser", targetId: "tab-1", streamEpoch: 1, seq: 5, codec: "h264", chunkType: "key",
      timestampUs: 133333, capturedAtMs: 1133, width: 1280, height: 800, cssWidth: 640, cssHeight: 400,
    },
    data: SAMPLE_KEY,
  });
  state = step.state;
  assertEqual(state.phase, "streaming-video", "recovered on keyframe");
  assertEqual(state.lastSeq, 5, "updated lastSeq");

  // Video pause clears decoder + surface, drops late video chunks, and resumes only after explicit live notice + config + key.
  step = transitionRemoteStreamSession(state, {
    type: "stream-state",
    message: { type: "stream-state", channel: "browser", targetId: "tab-1", streamEpoch: 1, mode: "h264", status: "paused" },
  });
  state = step.state;
  assertEqual(state.paused, true, "video paused");
  assertEqual(step.actions.map((a) => a.type), ["reset-decoder", "clear-surface"], "video pause resets decoder and clears surface");
  assertEqual(
    transitionRemoteStreamSession(state, {
      type: "video-chunk",
      header: { channel: "browser", targetId: "tab-1", streamEpoch: 1, seq: 6, codec: "h264", chunkType: "key", timestampUs: 166666, capturedAtMs: 1166, width: 1280, height: 800 },
      data: SAMPLE_KEY,
    }).actions.length,
    0,
    "video keyframe ignored while paused",
  );
  state = transitionRemoteStreamSession(state, {
    type: "stream-state",
    message: { type: "stream-state", channel: "browser", targetId: "tab-1", streamEpoch: 1, mode: "h264", status: "live" },
  }).state;
  assertEqual(state.paused, false, "video resumed on explicit live notice");
  assertEqual(state.phase, "awaiting-config", "video awaits config after resume");
  state = transitionRemoteStreamSession(state, { type: "decoder-config", header: configHeader, description: SAMPLE_AVCC }).state;
  step = transitionRemoteStreamSession(state, {
    type: "video-chunk",
    header: { channel: "browser", targetId: "tab-1", streamEpoch: 1, seq: 6, codec: "h264", chunkType: "key", timestampUs: 166666, capturedAtMs: 1166, width: 1280, height: 800, cssWidth: 640, cssHeight: 400 },
    data: SAMPLE_KEY,
  });
  assertEqual(step.state.phase, "streaming-video", "video resumes on first valid post-resume keyframe");
  assertEqual(step.actions.length, 1, "decodes resumed keyframe");
});

test("receiver isolates target switches, drops stale frames on reconnect, and falls back to JPEG on decode failure", () => {
  let state = createRemoteStreamSessionState({ codecs: ["h264"], jpeg: true }, "balanced");
  state = transitionRemoteStreamSession(state, { type: "subscribe", target: { channel: "computer-use", targetId: "win-a" } }).state;
  state = transitionRemoteStreamSession(state, {
    type: "decoder-config",
    header: { channel: "computer-use", targetId: "win-a", streamEpoch: 2, codec: "h264", codecString: "avc1.42001f", codedWidth: 1280, codedHeight: 720 },
    description: SAMPLE_AVCC,
  }).state;

  // Switch from win-a to win-b: unsubscribes win-a, resets decoder, clears surface, subscribes win-b.
  let step = transitionRemoteStreamSession(state, { type: "subscribe", target: { channel: "computer-use", targetId: "win-b" } });
  state = step.state;
  assertEqual(step.actions.map((a) => a.type), ["send-control", "reset-decoder", "clear-surface", "send-control"], "target switch cleanup");

  // Late win-a frame is ignored completely.
  step = transitionRemoteStreamSession(state, {
    type: "jpeg",
    header: { channel: "computer-use", targetId: "win-a", streamEpoch: 2, seq: 9, capturedAtMs: 2000, width: 1280, height: 720 },
    data: SAMPLE_JPEG,
  });
  assertEqual(step.actions.length, 0, "ignores stale win-a frame");

  // Local decode error triggers JPEG fallback request and renders incoming JPEG.
  step = transitionRemoteStreamSession(state, { type: "local-fallback", reason: "decoder-error", codec: "h264" });
  state = step.state;
  assertEqual(state.phase, "streaming-jpeg", "enters streaming-jpeg");
  assertEqual(step.actions, [
    { type: "send-control", message: { type: "fallback-request", channel: "computer-use", targetId: "win-b", mode: "jpeg", reason: "decoder-error", codec: "h264" } },
  ], "sends fallback-request");

  step = transitionRemoteStreamSession(state, {
    type: "jpeg",
    header: { channel: "computer-use", targetId: "win-b", streamEpoch: 3, seq: 1, capturedAtMs: 2100, width: 1280, height: 720 },
    data: SAMPLE_JPEG,
  });
  state = step.state;
  assert(step.actions.some((a) => a.type === "render-jpeg"), "renders JPEG fallback frame");

  // Disconnect -> reconnect resubscribes current target and retains fallback request.
  step = transitionRemoteStreamSession(state, { type: "transport-disconnected" });
  state = step.state;
  assertEqual(state.phase, "reconnecting", "reconnecting");
  // Late async callback while reconnecting must not mutate state or emit controls.
  assertEqual(transitionRemoteStreamSession(state, { type: "local-fallback", reason: "decoder-init-failed" }).actions.length, 0, "ignores late callback during reconnecting");
  step = transitionRemoteStreamSession(state, { type: "transport-connected" });
  state = step.state;
  assertEqual(state.phase, "subscribing", "resubscribing after reconnect");
  assertEqual(step.actions.length, 2, "resends subscribe + fallback-request");

  // Subscribed at epoch 4 ignores stale ended/paused from epoch 3, clears pixels on paused(epoch 4), and ignores late pre-pause frame.
  state = transitionRemoteStreamSession(state, {
    type: "subscribed",
    message: { type: "subscribed", channel: "computer-use", targetId: "win-b", streamEpoch: 4, mode: "jpeg", quality: "balanced" },
  }).state;
  step = transitionRemoteStreamSession(state, {
    type: "stream-state",
    message: { type: "stream-state", channel: "computer-use", targetId: "win-b", streamEpoch: 3, mode: "jpeg", status: "ended", reason: "target-closed" },
  });
  state = step.state;
  assertEqual(state.phase, "streaming-jpeg", "stale ended(epoch 3) ignored at epoch 4");
  assertEqual(state.streamEpoch, 4, "epoch does not regress");
  assertEqual(step.actions.length, 0, "no actions on stale ended");

  state = transitionRemoteStreamSession(state, {
    type: "jpeg",
    header: { channel: "computer-use", targetId: "win-b", streamEpoch: 4, seq: 2, capturedAtMs: 2200, width: 1280, height: 720 },
    data: SAMPLE_JPEG,
  }).state;
  step = transitionRemoteStreamSession(state, {
    type: "stream-state",
    message: { type: "stream-state", channel: "computer-use", targetId: "win-b", streamEpoch: 4, mode: "jpeg", status: "paused" },
  });
  state = step.state;
  assertEqual(state.paused, true, "paused flag retained");
  assert(step.actions.some((a) => a.type === "clear-surface"), "paused clears stale pixels");

  // While paused (before explicit hub resume), late config/key/JPEG (even higher seq) and async fallback are ignored.
  for (const duringPause of [
    { type: "jpeg", header: { channel: "computer-use", targetId: "win-b", streamEpoch: 4, seq: 3, capturedAtMs: 2201, width: 1280, height: 720 }, data: SAMPLE_JPEG },
    { type: "decoder-config", header: { channel: "computer-use", targetId: "win-b", streamEpoch: 4, codec: "h264", codecString: "avc1.42001f", codedWidth: 1280, codedHeight: 720 }, description: SAMPLE_AVCC },
    { type: "video-chunk", header: { channel: "computer-use", targetId: "win-b", streamEpoch: 4, seq: 3, codec: "h264", chunkType: "key", timestampUs: 66666, capturedAtMs: 2202, width: 1280, height: 720 }, data: SAMPLE_KEY },
    { type: "local-fallback", reason: "decoder-init-failed", codec: "h264" },
  ] as const) {
    const blocked = transitionRemoteStreamSession(state, duringPause);
    assertEqual(blocked.state, state, `paused ignores ${duringPause.type}`);
    assertEqual(blocked.actions.length, 0, `paused emits no actions for ${duringPause.type}`);
  }

  // Explicit hub resume re-enables media, rejects pre-pause seq, and renders first valid post-resume frame.
  step = transitionRemoteStreamSession(state, {
    type: "stream-state",
    message: { type: "stream-state", channel: "computer-use", targetId: "win-b", streamEpoch: 4, mode: "jpeg", status: "fallback", reason: "decoder-error" },
  });
  state = step.state;
  assertEqual(state.paused, false, "resumed clears paused flag");
  assertEqual(
    transitionRemoteStreamSession(state, {
      type: "jpeg",
      header: { channel: "computer-use", targetId: "win-b", streamEpoch: 4, seq: 2, capturedAtMs: 2203, width: 1280, height: 720 },
      data: SAMPLE_JPEG,
    }).actions.length,
    0,
    "pre-pause seq rejected after resume",
  );
  step = transitionRemoteStreamSession(state, {
    type: "jpeg",
    header: { channel: "computer-use", targetId: "win-b", streamEpoch: 4, seq: 3, capturedAtMs: 2210, width: 1280, height: 720 },
    data: SAMPLE_JPEG,
  });
  state = step.state;
  assert(step.actions.some((a) => a.type === "render-jpeg"), "renders first valid JPEG after explicit resume");

  // Legitimate ended(epoch 4) (including from paused) clears surface and refuses resurrection until fresh subscribe.
  state = transitionRemoteStreamSession(state, {
    type: "stream-state",
    message: { type: "stream-state", channel: "computer-use", targetId: "win-b", streamEpoch: 4, mode: "jpeg", status: "paused" },
  }).state;
  step = transitionRemoteStreamSession(state, {
    type: "stream-state",
    message: { type: "stream-state", channel: "computer-use", targetId: "win-b", streamEpoch: 4, mode: "jpeg", status: "ended", reason: "sending-disabled" },
  });
  state = step.state;
  assertEqual(state.phase, "ended", "ended state");
  assertEqual(state.paused, false, "ended clears paused flag");
  assertEqual(state.endReason, "sending-disabled", "end reason");
  assert(step.actions.some((a) => a.type === "clear-surface"), "clears surface on ended");

  for (const postEndEvent of [
    { type: "stream-state", message: { type: "stream-state", channel: "computer-use", targetId: "win-b", streamEpoch: 5, mode: "jpeg", status: "live" } },
    { type: "stream-state", message: { type: "stream-state", channel: "computer-use", targetId: "win-b", streamEpoch: 5, mode: "h264", status: "fallback", reason: "viewer-fallback" } },
    { type: "jpeg", header: { channel: "computer-use", targetId: "win-b", streamEpoch: 5, seq: 1, capturedAtMs: 2300, width: 1280, height: 720 }, data: SAMPLE_JPEG },
    { type: "local-fallback", reason: "decoder-error", codec: "h264" },
  ] as const) {
    const blocked = transitionRemoteStreamSession(state, postEndEvent);
    assertEqual(blocked.state, state, `ended refuses ${postEndEvent.type} resurrection`);
    assertEqual(blocked.actions.length, 0, `ended emits no actions for ${postEndEvent.type}`);
  }

  // Only a fresh subscribe starts a new lifecycle after ended.
  step = transitionRemoteStreamSession(state, { type: "subscribe", target: { channel: "computer-use", targetId: "win-b" } });
  assertEqual(step.state.phase, "subscribing", "fresh subscribe leaves ended");
  assertEqual(step.state.endReason, null, "clears endReason on fresh subscribe");
  assertEqual(step.state.forceJpegForTarget, false, "resets per-target fallback on fresh subscribe after ended");
});

test("publisher enforces single encoding per target and forbids auto-promotion oscillation during active demand", () => {
  let state = createRemoteStreamPublisherState(
    { channel: "browser", targetId: "view-42" },
    { codecs: ["h264", "vp9"], jpeg: true },
  );

  // Viewer count 0 -> 1 starts H.264 video at streamEpoch 1.
  let step = transitionRemoteStreamPublisher(state, {
    type: "demand",
    message: { type: "target-demand", channel: "browser", targetId: "view-42", viewerCount: 1, mode: "h264", quality: "balanced", keyframeRequestSeq: 1 },
  });
  state = step.state;
  assertEqual(state.status, "live", "live video");
  assertEqual(state.mode, "h264", "h264 mode");
  assertEqual(state.streamEpoch, 1, "epoch 1");

  // Offscreen tab capture unavailability falls back to JPEG (epoch 2) and locks fallback for this demand.
  step = transitionRemoteStreamPublisher(state, { type: "capture-unavailable", reason: "offscreen-capture" });
  state = step.state;
  assertEqual(state.status, "fallback", "fallback status");
  assertEqual(state.mode, "jpeg", "jpeg mode");
  assertEqual(state.streamEpoch, 2, "epoch 2");
  assertEqual(state.fallbackLockedForDemand, true, "locked during active demand");

  // Capture becoming available again during the same active demand must NOT auto-promote back to video.
  step = transitionRemoteStreamPublisher(state, { type: "capture-available" });
  state = step.state;
  assertEqual(state.status, "fallback", "stays in fallback during same demand");
  assertEqual(state.mode, "jpeg", "no oscillation");
  assertEqual(step.actions.length, 0, "no redundant restart");

  // When viewerCount drops to 0, publisher stops capture and clears per-demand fallback lock.
  step = transitionRemoteStreamPublisher(state, {
    type: "demand",
    message: { type: "target-demand", channel: "browser", targetId: "view-42", viewerCount: 0, mode: "jpeg", quality: "balanced", keyframeRequestSeq: 1 },
  });
  state = step.state;
  assertEqual(state.status, "idle", "idle when viewerCount=0");
  assertEqual(state.fallbackLockedForDemand, false, "lock cleared on idle");
  assertEqual(step.actions, [{ type: "stop-capture" }], "stops capture");

  // Fresh demand (0 -> 1) starts H.264 cleanly at epoch 3.
  step = transitionRemoteStreamPublisher(state, {
    type: "demand",
    message: { type: "target-demand", channel: "browser", targetId: "view-42", viewerCount: 1, mode: "h264", quality: "high", keyframeRequestSeq: 2 },
  });
  state = step.state;
  assertEqual(state.status, "live", "restores video on fresh demand");
  assertEqual(state.mode, "h264", "h264 restored");
  assertEqual(state.streamEpoch, 3, "epoch 3");

  // Encoder failure records failed codec and falls back to JPEG permanently for that codec.
  step = transitionRemoteStreamPublisher(state, { type: "encoder-failed", codec: "h264", reason: "encoder-error" });
  state = step.state;
  assertEqual(state.status, "fallback", "fallback after encoder error");
  assertEqual(state.mode, "jpeg", "jpeg after encoder error");
  assertEqual(state.encoderFailedCodecs, ["h264"], "records failed h264");
});

console.log(`All ${passed} remote-stream protocol tests passed.`);
