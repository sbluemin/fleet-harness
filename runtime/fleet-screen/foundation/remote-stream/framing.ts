/**
 * Incremental 16-byte `FRS1` binary packet splitter for byte-stream transports
 * (e.g. Desktop D1 local app-scheme `ReadableStream` carrying multiplexed/chunked `FRS1` frames).
 *
 * Linear O(N) buffering:
 * - Complete packets within a single read chunk are decoded zero-copy via `subarray`.
 * - Split 16-byte prefixes accumulate in a fixed 16-byte scratch array.
 * - Fragmented packets allocate one exact-sized `Uint8Array(packetLength)` once the prefix is
 *   validated and fill it linearly by offset across reads (zero quadratic re-copying).
 *
 * Leaf module under `runtime/fleet-screen/foundation/remote-stream/`:
 * imports ONLY `@fleet-console/protocol/foundation/remote-stream/{contract,wire}`.
 */

import {
  REMOTE_STREAM_ENVELOPE_HEADER_BYTES,
  REMOTE_STREAM_MAX_HEADER_BYTES,
  REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
  REMOTE_STREAM_MAX_PACKET_BYTES,
  REMOTE_STREAM_PROTOCOL_VERSION,
  type RemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  decodeRemoteStreamPacket,
  type DecodeRemoteStreamPacketOptions,
  type RemoteStreamWireErrorCode,
} from "@fleet-console/protocol/foundation/remote-stream/wire";

const MAGIC_0 = 0x46; // 'F'
const MAGIC_1 = 0x52; // 'R'
const MAGIC_2 = 0x53; // 'S'
const MAGIC_3 = 0x31; // '1'

export interface RemoteStreamPacketSplitterOptions extends DecodeRemoteStreamPacketOptions {
  readonly maxPacketBytes?: number;
}

export class RemoteStreamFramingError extends Error {
  readonly code: RemoteStreamWireErrorCode;

  constructor(code: RemoteStreamWireErrorCode) {
    super(`remote_stream_framing_${code}`);
    this.name = "RemoteStreamFramingError";
    this.code = code;
  }
}

/**
 * Create an incremental byte-stream feeder that restores individual `FRS1` packets from arbitrary
 * byte chunks (split or coalesced) in linear time and validates every packet with `decodeRemoteStreamPacket`.
 */
export function createRemoteStreamPacketSplitter(
  onPacket: (packet: RemoteStreamPacket) => void,
  options?: RemoteStreamPacketSplitterOptions,
): (chunk: Uint8Array) => void {
  const maxHeaderBytes = options?.maxHeaderBytes ?? REMOTE_STREAM_MAX_HEADER_BYTES;
  const maxMediaPayloadBytes = options?.maxMediaPayloadBytes ?? REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES;
  const maxPacketBytes = Math.min(
    options?.maxPacketBytes ?? REMOTE_STREAM_MAX_PACKET_BYTES,
    REMOTE_STREAM_MAX_PACKET_BYTES,
  );

  const prefix = new Uint8Array(REMOTE_STREAM_ENVELOPE_HEADER_BYTES);
  let prefixFilled = 0;
  let packetBuf: Uint8Array | null = null;
  let packetFilled = 0;

  const reset = (): void => {
    prefixFilled = 0;
    packetBuf = null;
    packetFilled = 0;
  };

  const parsePacketLength = (bytes: Uint8Array, offset: number): number => {
    if (
      bytes[offset] !== MAGIC_0
      || bytes[offset + 1] !== MAGIC_1
      || bytes[offset + 2] !== MAGIC_2
      || bytes[offset + 3] !== MAGIC_3
    ) {
      reset();
      throw new RemoteStreamFramingError("invalid_magic");
    }
    if (bytes[offset + 4] !== REMOTE_STREAM_PROTOCOL_VERSION) {
      reset();
      throw new RemoteStreamFramingError("unsupported_version");
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, REMOTE_STREAM_ENVELOPE_HEADER_BYTES);
    const headerLength = view.getUint32(8, false);
    const payloadLength = view.getUint32(12, false);

    if (headerLength < 2 || headerLength > maxHeaderBytes) {
      reset();
      throw new RemoteStreamFramingError("header_too_large");
    }
    if (payloadLength > maxMediaPayloadBytes) {
      reset();
      throw new RemoteStreamFramingError("payload_too_large");
    }

    const packetLength = REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerLength + payloadLength;
    if (packetLength > maxPacketBytes) {
      reset();
      throw new RemoteStreamFramingError("payload_too_large");
    }
    return packetLength;
  };

  const emitPacket = (slice: Uint8Array): void => {
    const decoded = decodeRemoteStreamPacket(slice, options);
    if (!decoded.ok) {
      reset();
      throw new RemoteStreamFramingError(decoded.error);
    }
    onPacket(decoded.packet);
  };

  return (chunk: Uint8Array): void => {
    let offset = 0;
    const total = chunk.byteLength;

    while (offset < total) {
      // 1. Continue filling an already-allocated fragmented packet linearly.
      if (packetBuf !== null) {
        const take = Math.min(packetBuf.byteLength - packetFilled, total - offset);
        packetBuf.set(chunk.subarray(offset, offset + take), packetFilled);
        packetFilled += take;
        offset += take;
        if (packetFilled === packetBuf.byteLength) {
          const completed = packetBuf;
          packetBuf = null;
          packetFilled = 0;
          emitPacket(completed);
        }
        continue;
      }

      // 2. Fast path: at packet boundary with a full 16-byte prefix available in this chunk.
      if (prefixFilled === 0 && total - offset >= REMOTE_STREAM_ENVELOPE_HEADER_BYTES) {
        const packetLength = parsePacketLength(chunk, offset);
        if (total - offset >= packetLength) {
          // Complete packet fits inside this chunk -> zero-copy decode.
          const slice = chunk.subarray(offset, offset + packetLength);
          offset += packetLength;
          emitPacket(slice);
        } else {
          // Packet spans subsequent chunks -> allocate once at exact validated length.
          const nextBuf = new Uint8Array(packetLength);
          const remaining = total - offset;
          nextBuf.set(chunk.subarray(offset, total), 0);
          packetBuf = nextBuf;
          packetFilled = remaining;
          offset = total;
        }
        continue;
      }

      // 3. Accumulate a split 16-byte prefix into the fixed scratch buffer.
      const takePrefix = Math.min(REMOTE_STREAM_ENVELOPE_HEADER_BYTES - prefixFilled, total - offset);
      prefix.set(chunk.subarray(offset, offset + takePrefix), prefixFilled);
      prefixFilled += takePrefix;
      offset += takePrefix;

      if (prefixFilled === REMOTE_STREAM_ENVELOPE_HEADER_BYTES) {
        const packetLength = parsePacketLength(prefix, 0);
        const nextBuf = new Uint8Array(packetLength);
        nextBuf.set(prefix, 0);
        prefixFilled = 0;
        packetBuf = nextBuf;
        packetFilled = REMOTE_STREAM_ENVELOPE_HEADER_BYTES;
        if (packetFilled === packetLength) {
          const completed = packetBuf;
          packetBuf = null;
          packetFilled = 0;
          emitPacket(completed);
        }
      }
    }
  };
}
