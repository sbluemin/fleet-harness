import { DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, UnsignedByteType } from "three";

/**
 * 땅과 길의 가까운 무늬. Blender에서 풀잎·흙알·자갈을 심어 위에서 내려다본 그림이라 밝기와 높이가 서로 맞는다.
 * 원본은 왼쪽 절반이 밝기, 오른쪽 절반이 높이인 회색 그림이고, 여기서 한 번에 읽는 네 채널로 바꾼다.
 * r, g = x, z 방향 기울기(0.5가 평평), b = 밝기(0.5가 평균), a = 높이.
 */
const TILES = {
  turf: { url: new URL("../assets/ground/turf.webp", import.meta.url).href, relief: 0.105, meters: 4 },
  earth: { url: new URL("../assets/ground/earth.webp", import.meta.url).href, relief: 0.06, meters: 2.6 },
  gravel: { url: new URL("../assets/ground/gravel.webp", import.meta.url).href, relief: 0.067, meters: 4 },
} as const;

/** 셰이더가 기울기를 되돌릴 때 곱하는 값. */
export const GROUND_TILE_SLOPE = 1.5;
export const GROUND_TILE_METERS = { turf: TILES.turf.meters, earth: TILES.earth.meters, gravel: TILES.gravel.meters } as const;

/** 그림을 받기 전에는 평평한 평균값 한 칸이라 땅이 먼저 색만으로 그려진다. */
export function createGroundTile(kind: keyof typeof TILES): DataTexture {
  const texture = new DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, RGBAFormat, UnsignedByteType);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.colorSpace = NoColorSpace;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  if (typeof Image === "undefined") return texture;

  let disposed = false;
  const markDisposed = (): void => { disposed = true; };
  texture.addEventListener("dispose", markDisposed);
  const { url, relief, meters } = TILES[kind];
  const image = new Image();
  image.src = url;
  image.decode().then(() => {
    if (disposed) return;
    const size = image.height;
    const data = packGroundTile(readPixels(image), size, (relief * size) / meters);
    // 크기가 달라지므로 한 칸짜리 GPU 저장소를 버리고 새로 올린다.
    texture.removeEventListener("dispose", markDisposed);
    texture.dispose();
    texture.image = { data, width: size, height: size };
    texture.needsUpdate = true;
  }, (error: unknown) => console.warn(`[the-world] ground-${kind}`, error));
  return texture;
}

function readPixels(image: HTMLImageElement): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  return data;
}

/** `rise`는 높이 0..1이 한 화소 너비의 몇 배인지다. */
export function packGroundTile(source: ArrayLike<number>, size: number, rise: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size * size * 4);
  const heightAt = (x: number, y: number): number => source[(((y + size) % size) * size * 2 + size + ((x + size) % size)) * 4]!;
  const scale = (rise / 255 / 2 / GROUND_TILE_SLOPE) * 127;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      out[at] = slopeByte((heightAt(x + 1, y) - heightAt(x - 1, y)) * scale);
      out[at + 1] = slopeByte((heightAt(x, y + 1) - heightAt(x, y - 1)) * scale);
      out[at + 2] = source[(y * size * 2 + x) * 4]!;
      out[at + 3] = heightAt(x, y);
    }
  }
  return out;
}

function slopeByte(value: number): number {
  return Math.round(128 + Math.max(-127, Math.min(127, value)));
}
