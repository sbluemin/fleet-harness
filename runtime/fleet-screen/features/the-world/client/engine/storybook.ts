import { DoubleSide, type Material, type MeshStandardMaterial, SRGBColorSpace, type Texture, TextureLoader } from "three";
import { worldAsset } from "../world-assets.js";

// glTF의 UV 원점은 왼쪽 위다. 그림마다 마지막 재질이 사라질 때까지 한 장만 쓴다.
function sharedAtlas(path: string, anisotropy: number): (material: Material) => Texture {
  let atlas: Texture | undefined;
  let users = 0;
  return (material) => {
    if (!atlas) {
      atlas = new TextureLoader().load(worldAsset(path));
      atlas.colorSpace = SRGBColorSpace;
      atlas.flipY = false;
      atlas.anisotropy = anisotropy;
    }
    users++;
    function release(): void {
      material.removeEventListener("dispose", release);
      if (--users === 0) {
        atlas?.dispose();
        atlas = undefined;
      }
    }
    material.addEventListener("dispose", release);
    return atlas;
  };
}

/** 정점 색 위에 목재·돌·천 등의 결을 더한다. */
const acquireStorybookAtlas = sharedAtlas("scene/storybook.jpg", 4);
export const acquireWildlifeAtlas = sharedAtlas("scene/wildlife.webp", 2);
export const acquireSpraysAtlas = sharedAtlas("scene/sprays.webp", 1);

export function applyStorybookAtlas(material: MeshStandardMaterial): void {
  material.map = acquireStorybookAtlas(material);
}

/** 가지와 속잎은 불투명하게, 가장자리의 꽃과 잎은 틈을 남겨 같은 묶음으로 그린다. */
export function applySpraysAtlas(material: MeshStandardMaterial): void {
  material.map = acquireSpraysAtlas(material);
  material.alphaTest = 0.42;
  material.side = DoubleSide;
}
