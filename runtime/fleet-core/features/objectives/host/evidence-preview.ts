import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { imageInfo } from "./attachments.js";

const inflate = promisify(zlib.inflate);
const deflate = promisify(zlib.deflate);

function chunk(type: string, bytes: Buffer): Buffer {
  const block = Buffer.alloc(bytes.length + 12);
  block.writeUInt32BE(bytes.length);
  block.write(type, 4);
  bytes.copy(block, 8);
  block.writeUInt32BE(zlib.crc32(block.subarray(4, -4)), block.length - 4);
  return block;
}

function paeth(left: number, up: number, corner: number): number {
  const a = Math.abs(up - corner), b = Math.abs(left - corner), c = Math.abs(left + up - 2 * corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

// 브라우저의 8비트 RGB 캡처만 다룬다. 색상 프로필·투명도·애니메이션 등 다른 청크가 있으면 원본을 쓴다.
function screenshot(data: Buffer) {
  const info = imageInfo(data);
  if (info?.type !== "image/png" || !info.width || !info.height || !zlib.crc32) return;
  const w = info.width, h = info.height;
  if (w < 1000 || h < 600 || w * h > 5_000_000) return;
  const header = Buffer.from(data.subarray(16, 29));
  if (header[8] !== 8 || header[9] !== 2 || header[10] || header[11] || header[12]) return;

  const parts: Buffer[] = [];
  for (let pos = 8; pos < data.length;) {
    const size = data.readUInt32BE(pos), end = pos + 12 + size;
    if (end > data.length || zlib.crc32(data.subarray(pos + 4, end - 4)) !== data.readUInt32BE(end - 4)) return;
    const type = data.toString("latin1", pos + 4, pos + 8);
    if (pos === 8) {
      if (type !== "IHDR" || size !== 13) return;
    } else if (type === "IDAT" && parts.length < 2048) {
      parts.push(data.subarray(pos + 8, end - 4));
    } else if (type === "IEND" && size === 0 && end === data.length) {
      return { w, h, header, parts };
    } else return;
    pos = end;
  }
  return;
}

async function decode(parts: Buffer[], w: number, h: number) {
  const stride = w * 3 + 1;
  const raw = await inflate(Buffer.concat(parts), { maxOutputLength: stride * h });
  if (raw.length !== stride * h) return;
  for (let y = 0; y < h; y++) {
    if (y % 128 === 0) await setImmediate();
    const row = y * stride, filter = raw[row]!;
    if (filter === 0) continue;
    if (filter > 4) return;
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + 3 ? raw[i - 3]! : 0;
      const up = y ? raw[i - stride]! : 0;
      const corner = y && i > row + 3 ? raw[i - stride - 3]! : 0;
      raw[i] = raw[i]! + (filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner));
    }
  }

  return raw;
}

async function resize(data: Buffer) {
  const png = screenshot(data);
  if (!png) return;
  const { w, h, header, parts } = png;
  const raw = await decode(parts, w, h);
  if (!raw) return;
  const stride = w * 3 + 1;
  // 4픽셀을 3개(면적 가중치 3:1, 2:2, 1:3)로 줄인다. 끝 픽셀도 남긴다.
  const scale = 0.75;
  const width = Math.ceil(w * scale), height = Math.ceil(h * scale);
  const pitch = width * 3 + 1, pixels = Buffer.alloc(height * pitch);
  for (let y = 0; y < height; y++) {
    if (y % 128 === 0) await setImmediate();
    const top = Math.floor(y / scale), bottom = Math.min(top + 1, h - 1);
    const wy = y % 3 + 1;
    const row = y * pitch;
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x / scale), right = Math.min(left + 1, w - 1);
      const wx = x % 3 + 1;
      for (let c = 0; c < 3; c++) {
        const a = left * 3 + c + 1, b = right * 3 + c + 1;
        const u = raw[top * stride + a]! * (4 - wx) + raw[top * stride + b]! * wx;
        const v = raw[bottom * stride + a]! * (4 - wx) + raw[bottom * stride + b]! * wx;
        pixels[row + x * 3 + c + 1] = (u * (4 - wy) + v * wy + 8) >> 4;
      }
    }
    pixels[row] = 1; // Sub
    for (let i = row + pitch - 1; i > row + 3; i--) pixels[i] = pixels[i]! - pixels[i - 3]!;
  }
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  const compressed = await deflate(pixels);
  return { width, height, data: Buffer.concat([data.subarray(0, 8), chunk("IHDR", header), chunk("IDAT", compressed), data.subarray(-12)]) };
}

// 한꺼번에 연 사진 수만큼 압축 해제 버퍼가 쌓이지 않게 한다. 변환 실패는 원본 열람을 막지 않는다.
let pending = Promise.resolve();
export function evidencePreview(data: Buffer) {
  const preview = pending.then(() => resize(data)).catch(() => undefined);
  pending = preview.then(() => {});
  return preview;
}
