import { promisify } from "node:util";
import { constants, gunzipSync, gzip } from "node:zlib";

import { PACKED_GLB_MAGIC, type PackedGlbView, unpackGlb } from "@fleet-console/screen/packed-glb";
import type { Plugin } from "vite";

const compress = promisify(gzip);
const COMPONENT_BYTES: Readonly<Record<number, 1 | 2 | 4>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPONENTS: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

interface GlbJson {
  readonly bufferViews?: readonly { readonly byteOffset?: number; readonly byteLength: number; readonly byteStride?: number }[];
  readonly accessors?: readonly { readonly bufferView?: number; readonly componentType: number; readonly type: string }[];
}

/**
 * 브라우저 빌드의 GLB를 무손실로 다시 압축한다. v1.384.0까지의 Console은 64MiB가 넘는 설치 파일을 거절하므로,
 * 그 상한을 없앤 첫 릴리스를 옛 버전도 받을 수 있게 한다. 그 릴리스가 나가면 이 커밋을 통째로 되돌린다.
 * 되돌린 바이트가 원본과 다르면 빌드가 실패한다.
 */
export function packGlbAssets(): Plugin {
  return {
    name: "fleet-pack-glb-assets",
    apply: "build",
    async generateBundle(_options, bundle) {
      const pending = Object.values(bundle).flatMap((output) =>
        output.type === "asset" && typeof output.source !== "string" && /\.glb(?:-[^/]*\.gz)?$/u.test(output.fileName) ? [output] : []);
      let before = 0;
      let after = 0;
      // 압축은 libuv 스레드에서 돈다. 몇 개씩만 겹쳐 메모리를 묶어 두지 않는다.
      await Promise.all(Array.from({ length: 4 }, async () => {
        for (let asset = pending.pop(); asset; asset = pending.pop()) {
          const source = asset.source as Uint8Array;
          const packed = await packGlb(source);
          before += source.byteLength;
          after += Math.min(packed.byteLength, source.byteLength);
          if (packed.byteLength < source.byteLength) asset.source = packed;
        }
      }));
      this.info(`GLB assets: ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB`);
    },
  };
}

export async function packGlb(source: Uint8Array): Promise<Uint8Array> {
  const glb = source[0] === 0x1f && source[1] === 0x8b ? gunzipSync(source) : Buffer.from(source);
  if (glb.toString("latin1", 0, 4) !== "glTF" || glb.toString("latin1", 16, 20) !== "JSON") throw new Error("Not a binary glTF 2.0 file");
  const jsonBytes = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonBytes)) as GlbJson;
  const binStart = 28 + jsonBytes;
  const body = Buffer.from(glb);
  const plan: PackedGlbView[] = [];
  for (const [index, view] of (json.bufferViews ?? []).entries()) {
    const accessor = json.accessors?.find((entry) => entry.bufferView === index);
    const width = accessor && COMPONENT_BYTES[accessor.componentType];
    const components = accessor && TYPE_COMPONENTS[accessor.type];
    if (!width || !components) continue;
    const stride = view.byteStride ?? width * components;
    const offset = binStart + (view.byteOffset ?? 0);
    const count = Math.floor(view.byteLength / stride);
    if (count < 2 || offset % width !== 0 || stride % width !== 0) continue;
    const raw = glb.subarray(offset, offset + count * stride);
    const candidates = [
      { delta: null, bytes: raw },
      { delta: 0 as const, bytes: splitBytes(raw, count, stride) },
      { delta: 1 as const, bytes: splitBytes(subtractPrevious(raw, stride, width), count, stride) },
    ];
    // 순서를 고를 때는 빠른 압축으로 충분하다. 실제로 싣는 파일은 아래에서 가장 세게 압축한다.
    const sizes = await Promise.all(candidates.map(async ({ bytes }) => (await compress(bytes, { level: 4 })).byteLength));
    const best = candidates[sizes.indexOf(Math.min(...sizes))]!;
    if (best.delta === null) continue;
    best.bytes.copy(body, offset);
    plan.push([offset, count, stride, width, best.delta]);
  }
  let planText = JSON.stringify(plan);
  planText += " ".repeat((4 - (planText.length % 4)) % 4);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(PACKED_GLB_MAGIC, 0);
  head.writeUInt32LE(planText.length, 4);
  const container = Buffer.concat([head, Buffer.from(planText, "latin1"), body]);
  const restored = unpackGlb(container.buffer.slice(container.byteOffset, container.byteOffset + container.byteLength) as ArrayBuffer);
  if (!glb.equals(new Uint8Array(restored))) throw new Error("Packed GLB does not restore to its source bytes");
  return await compress(container, { level: constants.Z_BEST_COMPRESSION });
}

function subtractPrevious(raw: Buffer, stride: number, width: 1 | 2 | 4): Buffer {
  const out = Buffer.from(raw);
  for (let at = stride; at < raw.length; at += width) {
    if (width === 4) out.writeUInt32LE((raw.readUInt32LE(at) - raw.readUInt32LE(at - stride)) >>> 0, at);
    else if (width === 2) out.writeUInt16LE((raw.readUInt16LE(at) - raw.readUInt16LE(at - stride)) & 0xffff, at);
    else out[at] = raw[at]! - raw[at - stride]!;
  }
  return out;
}

/** 원소마다 섞여 있는 바이트를 자리별로 모은다. */
function splitBytes(raw: Buffer, count: number, stride: number): Buffer {
  const out = Buffer.allocUnsafe(raw.length);
  let write = 0;
  for (let byte = 0; byte < stride; byte += 1) {
    for (let i = 0; i < count; i += 1) out[write++] = raw[i * stride + byte]!;
  }
  return out;
}
