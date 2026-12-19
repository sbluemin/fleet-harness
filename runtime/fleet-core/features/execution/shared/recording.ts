/** Fleet Desktop writes the first full frame as an opaque VP8 chunk in ANMF.
 * Return a standalone still for both thumbnail strips, never the animation on failure. */
export function recordingPoster(data: Uint8Array): Buffer | null {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.toString("latin1", 8, 16) !== "WEBPVP8X" || !(bytes[20]! & 2)) return null;
  for (let pos = 12; pos + 8 <= bytes.length; ) {
    const size = bytes.readUInt32LE(pos + 4);
    const end = pos + 8 + size;
    if (end > bytes.length) return null;
    if (bytes.toString("latin1", pos, pos + 4) === "ANMF") {
      const start = pos + 24;
      const codec = bytes.toString("latin1", start, start + 4);
      if (start + 8 > end || (codec !== "VP8 " && codec !== "VP8L")) return null;
      const length = bytes.readUInt32LE(start + 4);
      if (start + 8 + length + length % 2 !== end) return null;
      const poster = Buffer.concat([bytes.subarray(0, 12), bytes.subarray(start, end)]);
      poster.writeUInt32LE(poster.length - 8, 4);
      return poster;
    }
    pos = end + size % 2;
  }
  return null;
}
