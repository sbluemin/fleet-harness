/**
 * Binary WebSocket packet framing for `@fleet-console/protocol/foundation/remote-stream`.
 *
 * Wire layout (big-endian, 16-byte fixed prefix):
 * - bytes 0..3:   ASCII magic `"FRS1"` (`0x46 0x52 0x53 0x31`)
 * - byte 4:       protocol version (`1`)
 * - byte 5:       packet kind (`1` control, `2` decoder-config, `3` video-chunk, `4` jpeg)
 * - byte 6:       flags (bit 0 = keyframe, set iff kind=video-chunk & chunkType="key"; bits 1..7 must be 0)
 * - byte 7:       reserved (must be 0)
 * - bytes 8..11:  uint32 headerLength (UTF-8 JSON header bytes)
 * - bytes 12..15: uint32 payloadLength (raw binary payload bytes)
 * - bytes 16..16+headerLength-1: UTF-8 JSON header
 * - bytes 16+headerLength..end:  raw binary payload
 */

import {
  REMOTE_STREAM_ENVELOPE_HEADER_BYTES,
  REMOTE_STREAM_MAX_DECODER_DESCRIPTION_BYTES,
  REMOTE_STREAM_MAX_HEADER_BYTES,
  REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
  REMOTE_STREAM_PROTOCOL_VERSION,
  isRemoteStreamControlMessage,
  isRemoteStreamDecoderConfigHeader,
  isRemoteStreamJpegFrameHeader,
  isRemoteStreamVideoChunkHeader,
  type RemoteStreamPacket,
} from "./contract.js";

export const REMOTE_STREAM_WIRE_MAGIC = "FRS1" as const;

const MAGIC_0 = 0x46; // 'F'
const MAGIC_1 = 0x52; // 'R'
const MAGIC_2 = 0x53; // 'S'
const MAGIC_3 = 0x31; // '1'

export const REMOTE_STREAM_WIRE_KIND_CONTROL = 1;
export const REMOTE_STREAM_WIRE_KIND_DECODER_CONFIG = 2;
export const REMOTE_STREAM_WIRE_KIND_VIDEO_CHUNK = 3;
export const REMOTE_STREAM_WIRE_KIND_JPEG = 4;

export const REMOTE_STREAM_WIRE_FLAG_KEYFRAME = 0x01;

export type RemoteStreamWireErrorCode =
  | "truncated_envelope"
  | "invalid_magic"
  | "unsupported_version"
  | "invalid_kind"
  | "invalid_flags"
  | "invalid_reserved"
  | "header_too_large"
  | "payload_too_large"
  | "length_mismatch"
  | "unexpected_payload"
  | "empty_payload"
  | "invalid_utf8"
  | "invalid_json"
  | "invalid_header"
  | "invalid_jpeg";

export type RemoteStreamDecodeResult =
  | { readonly ok: true; readonly packet: RemoteStreamPacket }
  | { readonly ok: false; readonly error: RemoteStreamWireErrorCode };

export interface DecodeRemoteStreamPacketOptions {
  /** Optional stricter payload cap in bytes; clamped to protocol hard maximums. */
  readonly maxMediaPayloadBytes?: number;
  readonly maxHeaderBytes?: number;
  readonly maxDecoderDescriptionBytes?: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function isValidJpegPrefix(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function clampBound(value: number | undefined, hardMax: number): number {
  if (value === undefined) return hardMax;
  if (!Number.isSafeInteger(value) || value < 0) return hardMax;
  return Math.min(value, hardMax);
}

/**
 * Encode one `RemoteStreamPacket` into a single binary WebSocket frame.
 * Validates schema and finite byte limits before returning so invalid packets are never emitted.
 */
export function encodeRemoteStreamPacket(packet: RemoteStreamPacket): Uint8Array {
  let kindByte: number;
  let flags = 0;
  let headerObj: unknown;
  let payload: Uint8Array;

  switch (packet.kind) {
    case "control":
      if (!isRemoteStreamControlMessage(packet.message)) {
        throw new Error("invalid_header");
      }
      kindByte = REMOTE_STREAM_WIRE_KIND_CONTROL;
      headerObj = packet.message;
      payload = new Uint8Array(0);
      break;
    case "decoder-config":
      if (!isRemoteStreamDecoderConfigHeader(packet.header)) {
        throw new Error("invalid_header");
      }
      if (packet.description.byteLength > REMOTE_STREAM_MAX_DECODER_DESCRIPTION_BYTES) {
        throw new RangeError("payload_too_large");
      }
      kindByte = REMOTE_STREAM_WIRE_KIND_DECODER_CONFIG;
      headerObj = packet.header;
      payload = packet.description;
      break;
    case "video-chunk":
      if (!isRemoteStreamVideoChunkHeader(packet.header)) {
        throw new Error("invalid_header");
      }
      if (packet.data.byteLength === 0) {
        throw new RangeError("empty_payload");
      }
      if (packet.data.byteLength > REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES) {
        throw new RangeError("payload_too_large");
      }
      kindByte = REMOTE_STREAM_WIRE_KIND_VIDEO_CHUNK;
      flags = packet.header.chunkType === "key" ? REMOTE_STREAM_WIRE_FLAG_KEYFRAME : 0;
      headerObj = packet.header;
      payload = packet.data;
      break;
    case "jpeg":
      if (!isRemoteStreamJpegFrameHeader(packet.header)) {
        throw new Error("invalid_header");
      }
      if (packet.data.byteLength > REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES) {
        throw new RangeError("payload_too_large");
      }
      if (!isValidJpegPrefix(packet.data)) {
        throw new Error("invalid_jpeg");
      }
      kindByte = REMOTE_STREAM_WIRE_KIND_JPEG;
      headerObj = packet.header;
      payload = packet.data;
      break;
    default:
      throw new Error("invalid_kind");
  }

  const headerBytes = textEncoder.encode(JSON.stringify(headerObj));
  if (headerBytes.byteLength < 2 || headerBytes.byteLength > REMOTE_STREAM_MAX_HEADER_BYTES) {
    throw new RangeError("header_too_large");
  }

  const totalLength = REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerBytes.byteLength + payload.byteLength;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer, out.byteOffset, REMOTE_STREAM_ENVELOPE_HEADER_BYTES);

  out[0] = MAGIC_0;
  out[1] = MAGIC_1;
  out[2] = MAGIC_2;
  out[3] = MAGIC_3;
  out[4] = REMOTE_STREAM_PROTOCOL_VERSION;
  out[5] = kindByte;
  out[6] = flags;
  out[7] = 0;
  view.setUint32(8, headerBytes.byteLength, false);
  view.setUint32(12, payload.byteLength, false);
  out.set(headerBytes, REMOTE_STREAM_ENVELOPE_HEADER_BYTES);
  if (payload.byteLength > 0) {
    out.set(payload, REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerBytes.byteLength);
  }
  return out;
}

/**
 * Decode and strictly validate one binary WebSocket frame.
 * Returned binary payloads (`description` / `data`) are zero-copy `Uint8Array` subarrays of `input`.
 */
export function decodeRemoteStreamPacket(
  input: Uint8Array | ArrayBuffer,
  options?: DecodeRemoteStreamPacketOptions,
): RemoteStreamDecodeResult {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < REMOTE_STREAM_ENVELOPE_HEADER_BYTES) {
    return { ok: false, error: "truncated_envelope" };
  }
  if (
    bytes[0] !== MAGIC_0
    || bytes[1] !== MAGIC_1
    || bytes[2] !== MAGIC_2
    || bytes[3] !== MAGIC_3
  ) {
    return { ok: false, error: "invalid_magic" };
  }
  if (bytes[4] !== REMOTE_STREAM_PROTOCOL_VERSION) {
    return { ok: false, error: "unsupported_version" };
  }

  const kindByte = bytes[5];
  if (
    kindByte !== REMOTE_STREAM_WIRE_KIND_CONTROL
    && kindByte !== REMOTE_STREAM_WIRE_KIND_DECODER_CONFIG
    && kindByte !== REMOTE_STREAM_WIRE_KIND_VIDEO_CHUNK
    && kindByte !== REMOTE_STREAM_WIRE_KIND_JPEG
  ) {
    return { ok: false, error: "invalid_kind" };
  }

  const flags = bytes[6]!;
  if (kindByte === REMOTE_STREAM_WIRE_KIND_VIDEO_CHUNK) {
    if ((flags & ~REMOTE_STREAM_WIRE_FLAG_KEYFRAME) !== 0) {
      return { ok: false, error: "invalid_flags" };
    }
  } else if (flags !== 0) {
    return { ok: false, error: "invalid_flags" };
  }

  if (bytes[7] !== 0) {
    return { ok: false, error: "invalid_reserved" };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, REMOTE_STREAM_ENVELOPE_HEADER_BYTES);
  const headerLength = view.getUint32(8, false);
  const payloadLength = view.getUint32(12, false);

  const maxHeaderBytes = clampBound(options?.maxHeaderBytes, REMOTE_STREAM_MAX_HEADER_BYTES);
  const maxDescriptionBytes = clampBound(options?.maxDecoderDescriptionBytes, REMOTE_STREAM_MAX_DECODER_DESCRIPTION_BYTES);
  const maxMediaPayloadBytes = clampBound(options?.maxMediaPayloadBytes, REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES);

  if (headerLength < 2 || headerLength > maxHeaderBytes) {
    return { ok: false, error: "header_too_large" };
  }

  if (kindByte === REMOTE_STREAM_WIRE_KIND_CONTROL && payloadLength !== 0) {
    return { ok: false, error: "unexpected_payload" };
  }
  if (kindByte === REMOTE_STREAM_WIRE_KIND_DECODER_CONFIG && payloadLength > maxDescriptionBytes) {
    return { ok: false, error: "payload_too_large" };
  }
  if (
    (kindByte === REMOTE_STREAM_WIRE_KIND_VIDEO_CHUNK || kindByte === REMOTE_STREAM_WIRE_KIND_JPEG)
    && payloadLength === 0
  ) {
    return { ok: false, error: "empty_payload" };
  }
  if (
    (kindByte === REMOTE_STREAM_WIRE_KIND_VIDEO_CHUNK || kindByte === REMOTE_STREAM_WIRE_KIND_JPEG)
    && payloadLength > maxMediaPayloadBytes
  ) {
    return { ok: false, error: "payload_too_large" };
  }

  const expectedTotal = REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerLength + payloadLength;
  if (bytes.byteLength !== expectedTotal) {
    return { ok: false, error: "length_mismatch" };
  }

  const headerSlice = bytes.subarray(REMOTE_STREAM_ENVELOPE_HEADER_BYTES, REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerLength);
  let headerText: string;
  try {
    headerText = textDecoder.decode(headerSlice);
  } catch {
    return { ok: false, error: "invalid_utf8" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(headerText);
  } catch {
    return { ok: false, error: "invalid_json" };
  }

  const payload = bytes.subarray(REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerLength, expectedTotal);

  switch (kindByte) {
    case REMOTE_STREAM_WIRE_KIND_CONTROL:
      if (!isRemoteStreamControlMessage(parsed)) {
        return { ok: false, error: "invalid_header" };
      }
      return { ok: true, packet: { kind: "control", message: parsed } };

    case REMOTE_STREAM_WIRE_KIND_DECODER_CONFIG:
      if (!isRemoteStreamDecoderConfigHeader(parsed)) {
        return { ok: false, error: "invalid_header" };
      }
      return { ok: true, packet: { kind: "decoder-config", header: parsed, description: payload } };

    case REMOTE_STREAM_WIRE_KIND_VIDEO_CHUNK: {
      if (!isRemoteStreamVideoChunkHeader(parsed)) {
        return { ok: false, error: "invalid_header" };
      }
      const isKeyframeFlag = (flags & REMOTE_STREAM_WIRE_FLAG_KEYFRAME) !== 0;
      if (isKeyframeFlag !== (parsed.chunkType === "key")) {
        return { ok: false, error: "invalid_flags" };
      }
      return { ok: true, packet: { kind: "video-chunk", header: parsed, data: payload } };
    }

    case REMOTE_STREAM_WIRE_KIND_JPEG:
      if (!isRemoteStreamJpegFrameHeader(parsed)) {
        return { ok: false, error: "invalid_header" };
      }
      if (!isValidJpegPrefix(payload)) {
        return { ok: false, error: "invalid_jpeg" };
      }
      return { ok: true, packet: { kind: "jpeg", header: parsed, data: payload } };
  }
}
