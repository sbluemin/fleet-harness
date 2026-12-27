import { MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader } from "three";

export const ALPINE_TILE_METRES = { snow: 4, rock: 8 } as const;
type AlpineSurface = keyof typeof ALPINE_TILE_METRES;
const urls = {
  snow: new URL("./snow.webp", import.meta.url),
  rock: new URL("./rock.webp", import.meta.url),
};

/** 정점 색 위에 얹는 무채색 결. glTF처럼 위에서 시작하는 UV 한 칸이 ALPINE_TILE_METRES만큼이다. */
export function createAlpineSurfaceMaterial(surface: AlpineSurface, vertexColors = true): MeshStandardMaterial {
  const map = new TextureLoader().load(urls[surface].href);
  map.flipY = false;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 4;
  map.colorSpace = SRGBColorSpace;
  const material = new MeshStandardMaterial({
    name: surface, map, vertexColors, roughness: surface === "snow" ? 0.91 : 0.84,
  });
  // 지역이 사라질 때 재질과 함께 전용 텍스처도 해제한다.
  material.addEventListener("dispose", () => map.dispose());
  return material;
}
