import {
  type BufferGeometry,
  GLSL3,
  Group,
  Mesh,
  NoColorSpace,
  RepeatWrapping,
  ShaderMaterial,
  TextureLoader,
} from "three";

import { disposeObjectTree } from "../instanced-buckets.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../meadow-shaders.js";
import { loadNavalModel } from "../regions/naval-base/load-model.js";
import type { FarSkyUniforms } from "./far-sky-uniforms.js";
import { worldAsset } from "../../world-assets.js";

/**
 * 걸어서 닿지 않는 먼 산맥. Blender에서 침식한 지형 한 장이 원점에서 690~1330m를 두르고,
 * 방향마다 그쪽 지역을 닮는다(서 설산, 북서 침엽 산, 북 숲, 북동 단풍, 남동 들, 남 붉은 대지, 남서 카르스트).
 * 동쪽 바다는 비워 둔다.
 *
 * 정점 색 rgb는 그늘까지 담은 바탕색, a는 숲이 덮은 비율이다.
 * `uv`는 둘레 길이와 비탈 높이(m), `uv1`은 침엽 비율과 퇴적층이 드러난 비율이다.
 */
const VERTEX = /* glsl */ `
in vec4 color;
in vec2 uv1;
out vec4 vTint;
out vec3 vWorld;
out vec3 vNormalW;
out vec2 vSlope;
out vec2 vKind;
void main() {
  vTint = color;
  vKind = uv1;
  vSlope = uv;
  vNormalW = normal;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
in vec4 vTint;
in vec3 vWorld;
in vec3 vNormalW;
in vec2 vSlope;
in vec2 vKind;
out vec4 fragColor;

uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyLight;
uniform vec3 uGroundLight;
uniform float uFogDensity;
uniform float uOvercast;
uniform float uSnow;
uniform float uNight;
uniform sampler2D uCanopy;

float canopyAt(vec2 uv) {
  vec3 c = texture(uCanopy, uv).rgb;
  return mix(c.g, c.r, vKind.x);
}

void main() {
  vec3 n = normalize(vNormalW);
  float steep = 1.0 - n.y;
  float leaf = canopyAt(vSlope / 76.0);
  // 같은 무늬를 크게 한 번 더 겹쳐 되풀이를 감추고 군락의 짙고 옅음을 만든다.
  float stand = canopyAt(vSlope / 331.0 + 0.37);
  float crown = leaf * 1.65 * (0.72 + stand * 0.62);
  vec3 albedo = vTint.rgb * mix(1.0, crown, vTint.a);
  // 붉은 대지의 절벽에는 가로로 이어진 지층이 드러난다.
  float bed = vWorld.y + sin(vSlope.x * 0.021) * 2.4 + stand * 7.0 + leaf * 1.3;
  float layer = smoothstep(0.35, 0.95, sin(bed * 0.92)) * 0.26 + smoothstep(0.2, 0.9, sin(bed * 0.37 + 1.3)) * 0.22;
  albedo *= 1.0 - layer * vKind.y * smoothstep(0.10, 0.30, steep);
  // 바위와 눈에도 큰 무늬로 잔주름을 준다.
  albedo *= 1.0 + (stand - 0.45) * 0.34 * (1.0 - vTint.a);

  float snow = uSnow * smoothstep(0.62, 0.22, steep) * mix(0.90, 0.30 + 0.62 * smoothstep(0.36, 0.72, leaf), vTint.a);
  albedo = mix(albedo, vec3(0.86, 0.91, 0.97), snow);

  float sun = max(dot(n, uSunDir), 0.0);
  // 낮은 해가 능선을 비출 때는 볕면과 그늘면이 더 갈린다.
  // 노을빛을 그대로 곱하면 눈이 녹슨 색이 되므로 분홍으로 옮기고, 밤에는 달빛 윤곽이 남을 만큼 올린다.
  float dusk = smoothstep(0.0, 0.38, uNight) * (1.0 - smoothstep(0.38, 0.82, uNight));
  vec3 sunlight = mix(uSunColor, vec3(1.75, 0.98, 0.92), dusk * 0.72);
  vec3 light = (sunlight * sun + mix(uGroundLight, uSkyLight, n.y * 0.5 + 0.5)) * (1.0 + smoothstep(0.45, 0.95, uNight) * 3.2);
  vec3 col = albedo * light * 0.31831;

  // 멀수록, 골짜기일수록 하늘빛에 잠긴다.
  float dist = distance(vWorld, cameraPosition);
  float haze = 1.0 - exp(-pow(dist * mix(0.00050 + dusk * 0.00014, 0.00108, uOvercast), 1.45));
  // 붉은 대지는 메마른 공기 너머로 제 색을 더 오래 지킨다.
  haze *= 1.0 - vKind.y * 0.42;
  // 놀이가 짙은 안개를 깔면 먼 산도 함께 묻힌다.
  haze = 1.0 - (1.0 - haze) * exp(-max(uFogDensity - 0.003, 0.0) * dist);
  float valley = exp(-max(vWorld.y, 0.0) * 0.030) * smoothstep(300.0, 900.0, dist);
  haze = clamp(haze + valley * (0.24 - haze * 0.20), 0.0, 0.94);
  vec3 toward = normalize(vWorld - cameraPosition);
  float glow = pow(max(dot(toward, uSunDir), 0.0), 5.0) * (1.0 - uNight) * (1.0 - uOvercast);
  vec3 air = mix(uSkyHorizon, uSkyTop, 0.12 * (1.0 - uOvercast));
  // 돔의 황혼층과 같은 색: 해 쪽은 살구빛, 반대쪽은 연보랏빛
  air = mix(air, mix(vec3(0.54, 0.32, 0.65), vec3(1.18, 0.53, 0.19), dot(toward, uSunDir) * 0.5 + 0.5), dusk * (1.0 - uOvercast) * 0.55);
  air += uSunColor * glow * 0.07;
  fragColor = vec4(mix(col, air, haze), 1.0);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export interface FarRange {
  readonly group: Group;
  dispose(): void;
}

export function createFarRange(sky: FarSkyUniforms): FarRange {
  const group = new Group();
  group.name = "far-range";
  let disposed = false;
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    uniforms: { ...sky, uCanopy: { value: null } },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
  });

  async function mount(): Promise<void> {
    const [model, canopy] = await Promise.all([
      loadNavalModel(worldAsset("scene/horizon/range.glb.gz")),
      new TextureLoader().loadAsync(worldAsset("scene/horizon/canopy.webp")),
    ]);
    if (disposed) {
      disposeObjectTree(model.scene);
      canopy.dispose();
      return;
    }
    canopy.wrapS = canopy.wrapT = RepeatWrapping;
    canopy.colorSpace = NoColorSpace;
    canopy.anisotropy = 4;
    material.uniforms["uCanopy"]!.value = canopy;
    model.scene.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const geometry = node.geometry as BufferGeometry;
      geometry.computeVertexNormals();
      node.material.dispose();
      node.material = material;
      // 가까운 땅이 먼저 깊이를 채운 뒤 그려 가려진 비탈은 계산하지 않는다.
      node.renderOrder = 9;
    });
    group.add(model.scene);
  }
  // 이미지 디코더가 없는 단위 테스트에서는 배경 없이 하늘만 만든다.
  if (typeof Image !== "undefined") {
    void mount().catch((error: unknown) => console.warn("[the-world] Far range", error));
  }

  return {
    group,
    dispose() {
      disposed = true;
      group.traverse((node) => {
        if (node instanceof Mesh) (node.geometry as BufferGeometry).dispose();
      });
      material.uniforms["uCanopy"]!.value?.dispose();
      material.dispose();
    },
  };
}
