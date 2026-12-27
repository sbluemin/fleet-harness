import { RepeatWrapping, SRGBColorSpace, TextureLoader, type MeshStandardMaterial } from "three";

/** 산장과 명당 의자의 같은 목재 무늬. UV는 glTF 기준이다. */
export function applyAlpineTimber(material: MeshStandardMaterial): void {
  const map = new TextureLoader().load(new URL("./timber.jpg", import.meta.url).href);
  map.colorSpace = SRGBColorSpace;
  map.flipY = false;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 4;
  material.map = map;
  material.addEventListener("dispose", () => map.dispose());
}
