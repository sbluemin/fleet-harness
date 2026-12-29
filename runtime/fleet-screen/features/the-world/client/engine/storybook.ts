import { type MeshStandardMaterial, SRGBColorSpace, type Texture, TextureLoader } from "three";
import { worldAsset } from "../world-assets.js";

let atlas: Texture | undefined;
let users = 0;

/** 정점 색 위에 목재·돌·천 등의 결을 더한다. glTF의 UV 원점은 왼쪽 위다. */
export function applyStorybookAtlas(material: MeshStandardMaterial): void {
  if (!atlas) {
    atlas = new TextureLoader().load(worldAsset("scene/storybook.jpg"));
    atlas.colorSpace = SRGBColorSpace;
    atlas.flipY = false;
    atlas.anisotropy = 4;
  }
  material.map = atlas;
  users++;
  function release(): void {
    material.removeEventListener("dispose", release);
    if (--users === 0) {
      atlas?.dispose();
      atlas = undefined;
    }
  }
  material.addEventListener("dispose", release);
}
