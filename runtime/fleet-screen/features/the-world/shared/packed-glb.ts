/**
 * 설치 파일에 싣는 GLB의 무손실 재배열. 정점·인덱스 값을 바이트 자리별로 모으면 gzip이 훨씬 잘 줄인다.
 * 빌드(`fleet-web/packed-glb-plugin.ts`)가 배열을 바꾸고 화면이 읽을 때 원래 바이트로 되돌린다. Node도 읽으므로 import를 두지 않는다.
 *
 * gzip을 푼 형식: `FGLB` | plan 길이(u32) | plan JSON(4바이트 정렬) | 재배열한 GLB
 */

/** [GLB 안의 위치, 원소 수, 원소 바이트, 값 바이트, 앞 원소와의 차이인지(1·0)] */
export type PackedGlbView = readonly [offset: number, count: number, stride: number, width: 1 | 2 | 4, delta: 0 | 1];

export const PACKED_GLB_MAGIC = 0x424c4746;

/** 재배열하지 않은 GLB는 받은 그대로 돌려준다. */
export function unpackGlb(data: ArrayBuffer): ArrayBuffer {
  if (data.byteLength < 8) return data;
  const header = new DataView(data);
  if (header.getUint32(0, true) !== PACKED_GLB_MAGIC) return data;
  const planBytes = header.getUint32(4, true);
  const plan = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 8, planBytes))) as readonly PackedGlbView[];
  const packed = new Uint8Array(data, 8 + planBytes);
  const glb = data.slice(8 + planBytes);
  const out = new Uint8Array(glb);
  for (const [offset, count, stride, width, delta] of plan) {
    const end = offset + count * stride;
    let read = offset;
    for (let byte = 0; byte < stride; byte += 1) {
      for (let at = offset + byte; at < end; at += stride) out[at] = packed[read++]!;
    }
    if (!delta) continue;
    // 정수로 더하면 넘친 자리가 잘려 원래 비트가 그대로 돌아온다.
    const values = width === 4 ? new Uint32Array(glb, offset, (count * stride) / 4)
      : width === 2 ? new Uint16Array(glb, offset, (count * stride) / 2)
      : new Uint8Array(glb, offset, count * stride);
    const step = stride / width;
    for (let i = step; i < values.length; i += 1) values[i] = values[i]! + values[i - step]!;
  }
  return glb;
}
