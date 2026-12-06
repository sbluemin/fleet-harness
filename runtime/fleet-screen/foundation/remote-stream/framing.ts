/**
 * Incremental 16-byte `FRS1` binary packet splitter for byte-stream transports
 * (e.g. Desktop D1 local app-scheme `ReadableStream` carrying multiplexed/chunked `FRS1` frames).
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
 * byte chunks (split or coalesced) and validates every packet with `decodeRemoteStreamPacket`.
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

  let buffer: Uint8Array = new Uint8Array(0);

  return (chunk: Uint8Array): void => {
    if (chunk.byteLength === 0) return;

    if (buffer.byteLength === 0) {
      buffer = chunk;
    } else {
      const merged = new Uint8Array(buffer.byteLength + chunk.byteLength);
      merged.set(buffer, 0);
      merged.set(chunk, buffer.byteLength);
      buffer = merged;
    }

    let offset = 0;
    while (buffer.byteLength - offset >= REMOTE_STREAM_ENVELOPE_HEADER_BYTES) {
      if (
        buffer[offset] !== MAGIC_0
        || buffer[offset + 1] !== MAGIC_1
        || buffer[offset + 2] !== MAGIC_2
        || buffer[offset + 3] !== MAGIC_3
      ) {
        buffer = new Uint8Array(0);
        throw new RemoteStreamFramingError("invalid_magic");
      }
      if (buffer[offset + 4] !== REMOTE_STREAM_PROTOCOL_VERSION) {
        buffer = new Uint8Array(0);
        throw new RemoteStreamFramingError("unsupported_version");
      }

      const view = new DataView(buffer.buffer, buffer.byteOffset + offset, REMOTE_STREAM_ENVELOPE_HEADER_BYTES);
      const headerLength = view.getUint32(8, false);
      const payloadLength = view.getUint32(12, false);

      if (headerLength < 2 || headerLength > maxHeaderBytes) {
        buffer = new Uint8Array(0);
        throw new RemoteStreamFramingError("header_too_large");
      }
      if (payloadLength > maxMediaPayloadBytes) {
        buffer = new Uint8Array(0);
        throw new RemoteStreamFramingError("payload_too_large");
      }

      const packetLength = REMOTE_STREAM_ENVELOPE_HEADER_BYTES + headerLength + payloadLength;
      if (packetLength > maxPacketBytes) {
        buffer = new Uint8Array(0);
        throw new RemoteStreamFramingError("payload_too_large");
      }

      if (buffer.byteLength - offset < packetLength) {
        break;
      }

      const packetSlice = buffer.subarray(offset, offset + packetLength);
      const decoded = decodeRemoteStreamPacket(packetSlice, options);
      offset += packetLength;
      if (!decoded.ok) {
        buffer = new Uint8Array(0);
        throw new RemoteStreamFramingError(decoded.error);
      }
      onPacket(decoded.packet);
    }

    if (offset > 0) {
      if (offset >= buffer.byteLength) {
        buffer = new Uint8Array(0);
      } else {
        const remaining = new Uint8Array(buffer.byteLength - offset);
        remaining.set(buffer.subarray(offset));
        buffer = remaining;
      }
    } else if (buffer === chunk) {
      // Detach from caller's reusable chunk buffer when carrying trailing bytes across reads.
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      buffer = copy;
    }
  };
}
