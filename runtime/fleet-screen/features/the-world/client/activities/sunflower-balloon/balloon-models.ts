import { BufferGeometry, Mesh, MeshStandardMaterial } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { worldAsset } from "../../world-assets.js";

const modelUrl = worldAsset("activities/sunflower-balloon/balloon.glb");

/** 열기구 한 벌(`models/balloon.glb`)의 부품 이름. 모두 정점 색으로 칠한 한 덩이 메쉬다. */
const PARTS = [
  "Envelope", "Basket", "Pad", "Sock", "SockPole", "Target", "Wagon", "Wheel",
  "StarLantern", "Gull", "WingL", "WingR", "Raincloud", "Meteor",
] as const;
export type BalloonPart = (typeof PARTS)[number];
export type BalloonParts = Readonly<Record<BalloonPart, BufferGeometry>>;

export async function loadBalloonParts(): Promise<BalloonParts> {
  const { scene } = await new GLTFLoader().loadAsync(modelUrl);
  const parts: Partial<Record<BalloonPart, BufferGeometry>> = {};
  scene.updateMatrixWorld(true);
  for (const name of PARTS) {
    const node = scene.getObjectByName(name);
    if (!(node instanceof Mesh)) throw new Error(`Missing balloon part: ${name}`);
    const geometry = node.geometry as BufferGeometry;
    geometry.applyMatrix4(node.matrixWorld);
    parts[name] = geometry;
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) m.dispose();
  }
  return parts as BalloonParts;
}

export interface PaintUniforms {
  /** 스스로 빛나는 정도(0~). 등과 별등에 쓴다. */
  readonly glow: { value: number };
  /** 버너 불빛이 기구 안쪽에서 비치는 정도(0~1). */
  readonly fire: { value: number };
  readonly fade: { value: number };
}

/** 정점 색 재질. 셰이더 하나를 함께 쓰고 빛나는 정도만 재질마다 다르다. */
export function paint(night: { value: number }): { material: MeshStandardMaterial; uniforms: PaintUniforms } {
  const uniforms: PaintUniforms = { glow: { value: 0 }, fire: { value: 0 }, fade: { value: 1 } };
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.78 });
  material.customProgramCacheKey = () => "the-world-balloon";
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uGlow: uniforms.glow, uFire: uniforms.fire, uFade: uniforms.fade, uBalloonNight: night });
    shader.vertexShader = `varying float vPartY;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPartY = position.y;");
    shader.fragmentShader = `varying float vPartY;\nuniform float uGlow, uFire, uFade, uBalloonNight;\n${shader.fragmentShader}`
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
        if (uFade < 1.) {
          vec2 cell = floor(mod(gl_FragCoord.xy, 4.));
          float grain = fract((cell.x * 5. + cell.y * 11.) / 16.) + .03;
          if (grain > uFade) discard;
        }`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * (mix(.15, .06, uBalloonNight) + uGlow);
        float flame = uFire * (1. - smoothstep(3.2, 9.6, vPartY)) * step(3., vPartY);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .62, .28) * flame * mix(.55, 1.5, uBalloonNight);`);
  };
  return { material, uniforms };
}
