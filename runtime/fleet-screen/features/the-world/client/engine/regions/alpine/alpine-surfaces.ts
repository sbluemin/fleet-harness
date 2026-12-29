import { MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader } from "three";
import { worldAsset } from "../../../world-assets.js";

export const ALPINE_TILE_METRES = { snow: 4, rock: 8 } as const;
type AlpineSurface = keyof typeof ALPINE_TILE_METRES;
const urls = {
  snow: worldAsset("regions/alpine/snow.webp"),
  rock: worldAsset("regions/alpine/rock.webp"),
};

function tile(url: string) {
  const map = new TextureLoader().load(url);
  map.flipY = false;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

/** 정점 색 위에 얹는 무채색 결. glTF처럼 위에서 시작하는 UV 한 칸이 ALPINE_TILE_METRES만큼이다. */
export function createAlpineSurfaceMaterial(surface: AlpineSurface, vertexColors = true): MeshStandardMaterial {
  const map = tile(urls[surface]);
  map.colorSpace = SRGBColorSpace;
  const material = new MeshStandardMaterial({
    name: surface, map, vertexColors, roughness: surface === "snow" ? 0.91 : 0.84,
  });
  if (surface === "rock") {
    const normal = tile(worldAsset("regions/alpine/rock-normal.webp"));
    material.normalMap = normal;
    material.normalScale.set(0.42, -0.42);
    material.addEventListener("dispose", () => normal.dispose());
  }
  // 지역이 사라질 때 재질과 함께 전용 텍스처도 해제한다.
  material.addEventListener("dispose", () => map.dispose());
  return material;
}
