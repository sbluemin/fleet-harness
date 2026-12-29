import {
  BufferGeometry,
  Float32BufferAttribute,
  GLSL3,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NoColorSpace,
  ShaderMaterial,
  TextureLoader,
} from "three";

import { GLSL3_TONEMAP_AND_COLORSPACE } from "../meadow-shaders.js";
import type { FarSkyUniforms } from "./far-sky-uniforms.js";
import { worldAsset } from "../../world-assets.js";

/**
 * 하늘에 뜬 뭉게구름. Blender 볼륨을 여섯 방향 빛으로 따로 구운 그림이라 해의 방향과 색을 그대로 받는다.
 * 위 절반의 rgb는 오른쪽·왼쪽·위, 아래 절반의 rgb는 아래·앞·뒤에서 비춘 밝기이고 a는 구름의 두께다.
 */
const ATLAS_COLUMNS = 2;
const ATLAS_ROWS = 6;

/** [방위각(도), 밑면 고도각(도), 너비(도), 그림 번호, 좌우 뒤집기, 흐르는 속도 배율] */
const CLOUDS: readonly (readonly [number, number, number, number, 0 | 1, number])[] = [
  // 산등성이 뒤로 피어오르는 큰 적운
  [-168, 9.0, 27, 0, 0, 1.0], [-116, 8.0, 30, 1, 1, 0.9], [-70, 7.5, 23, 2, 0, 1.05],
  [-22, 3.2, 26, 0, 1, 0.95], [20, 2.8, 29, 1, 0, 1.0], [62, 6.5, 24, 2, 1, 0.9],
  [104, 9.5, 29, 0, 0, 1.05], [146, 8.0, 26, 1, 0, 1.0],
  // 그 사이의 낮고 납작한 구름
  [-142, 11, 19, 3, 0, 1.15], [-92, 13, 16, 5, 1, 1.2], [-46, 9, 19, 3, 1, 1.1], [0, 6.5, 17, 5, 0, 1.2],
  [42, 9, 18, 3, 0, 1.15], [84, 14, 14, 5, 0, 1.2], [126, 12, 17, 3, 1, 1.1], [172, 15, 15, 5, 1, 1.2],
  // 머리 위로 흩어진 조각
  [-155, 27, 17, 4, 0, 1.4], [-101, 31, 22, 3, 0, 1.35], [-57, 25, 16, 4, 1, 1.4], [-8, 29, 21, 5, 1, 1.35],
  [37, 24, 17, 4, 0, 1.4], [77, 33, 20, 3, 1, 1.35], [119, 26, 17, 4, 1, 1.4], [163, 34, 22, 5, 0, 1.35],
];

const VERTEX = /* glsl */ `
in vec4 aPlace;  // 방위각, 밑면 고도각, 너비(모두 라디안), 속도
in vec2 aLook;   // 그림 번호, 뒤집기
uniform float uTime;
uniform vec3 uSunDir;
out vec2 vCell;
flat out vec2 vOrigin;
flat out vec3 vSun;
out float vRise;
void main() {
  float az = aPlace.x + uTime * 0.00055 * aPlace.w;
  float rise = aPlace.y + aPlace.z * 0.25;
  vec3 toward = vec3(cos(az) * cos(rise), sin(rise), sin(az) * cos(rise));
  vec3 right = normalize(vec3(-toward.z, 0.0, toward.x));
  vec3 up = cross(right, toward);
  vec2 corner = vec2(position.x, position.y * 0.5) * aPlace.z;
  vec3 dir = toward + right * corner.x + up * corner.y;
  // 걸어 다니면 구름도 아주 조금 비켜 보인다.
  vec3 fromCamera = dir * 2600.0 - cameraPosition * vec3(0.30, 0.45, 0.30);
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * fromCamera, 1.0);
  gl_Position.z = gl_Position.w;
  vRise = normalize(fromCamera).y;
  float mirror = mix(1.0, -1.0, aLook.y);
  vCell = vec2(position.x * mirror + 0.5, position.y + 0.5);
  vOrigin = vec2(mod(aLook.x, 2.0), floor(aLook.x * 0.5));
  vSun = vec3(dot(uSunDir, right) * mirror, dot(uSunDir, up), -dot(uSunDir, toward));
}
`;

const FRAGMENT = /* glsl */ `
in vec2 vCell;
flat in vec2 vOrigin;
flat in vec3 vSun;
in float vRise;
out vec4 fragColor;

uniform sampler2D uBaked;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uSunColor;
uniform float uOvercast;
uniform float uNight;

const vec2 GRID = vec2(${ATLAS_COLUMNS}.0, ${ATLAS_ROWS}.0);

void main() {
  vec2 cell = clamp(vCell, vec2(0.003), vec2(0.997));
  vec2 uv = vec2(vOrigin.x + cell.x, GRID.y - 1.0 - vOrigin.y + cell.y) / GRID;
  vec4 side = texture(uBaked, uv);
  if (side.a < 0.004) discard;
  vec3 depth = texture(uBaked, uv - vec2(0.0, 0.5)).rgb;
  vec3 sun = vSun;
  vec3 w = sun * sun;
  float lit = w.x * (sun.x > 0.0 ? side.r : side.g)
    + w.y * (sun.y > 0.0 ? side.b : depth.r)
    + w.z * (sun.z > 0.0 ? depth.g : depth.b);
  float sunset = smoothstep(0.0, 0.38, uNight) * (1.0 - smoothstep(0.38, 0.82, uNight));
  float night = smoothstep(0.45, 0.95, uNight);
  // 해를 등진 구름은 얇은 가장자리로 빛이 새어 나온다.
  float rim = side.a * (1.0 - side.a) * 4.0 * max(-sun.z, 0.0);
  float open = side.b * 0.58 + depth.g * 0.30 + depth.r * 0.12;

  vec3 sunTint = mix(mix(vec3(1.95, 1.88, 1.76), vec3(1.62, 0.64, 0.30), sunset), vec3(0.17, 0.24, 0.43), night);
  vec3 shade = mix(mix(vec3(0.50, 0.70, 0.99), vec3(0.34, 0.18, 0.36), sunset), vec3(0.045, 0.075, 0.17), night);
  vec3 col = sunTint * (lit * (1.0 - uOvercast * 0.72) + rim * 0.55 * (1.0 - uOvercast));
  col += shade * (0.34 + open * 0.86) * (1.0 - uOvercast * 0.18);
  col = mix(col, vec3(dot(col, vec3(0.30, 0.59, 0.11))) * vec3(0.66, 0.72, 0.80), uOvercast * 0.85);
  // 지평선에 가까운 구름은 공기 빛에 잠긴다.
  float haze = (1.0 - smoothstep(0.02, 0.42, vRise)) * mix(0.42, 0.62, uOvercast);
  col = mix(col, mix(uSkyHorizon, uSkyTop, 0.10) * mix(1.12, 1.0, night), haze);
  float alpha = smoothstep(0.0, 0.92, side.a) * smoothstep(-0.01, 0.05, vRise);
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export interface FarClouds {
  readonly mesh: Mesh;
  dispose(): void;
}

export function createFarClouds(sky: FarSkyUniforms): FarClouds {
  const quad = new BufferGeometry();
  quad.setAttribute("position", new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", quad.getAttribute("position"));
  geometry.setIndex(quad.getIndex());
  // 높이 뜬 작은 구름을 먼저, 앞에 놓일 큰 적운을 나중에 겹친다.
  const order = [...CLOUDS].reverse();
  const rad = Math.PI / 180;
  geometry.setAttribute("aPlace", new InstancedBufferAttribute(new Float32Array(
    order.flatMap(([az, rise, width, , , speed]) => [az * rad, rise * rad, width * rad, speed]),
  ), 4));
  geometry.setAttribute("aLook", new InstancedBufferAttribute(new Float32Array(
    order.flatMap(([, , , image, flip]) => [image, flip]),
  ), 2));
  geometry.instanceCount = order.length;

  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: { ...sky, uBaked: { value: null } },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "far-clouds";
  mesh.frustumCulled = false;
  // 무지개·오로라·유성과 물보다 먼저 그려 그것들이 구름 앞에 온다.
  mesh.renderOrder = -1;
  mesh.visible = false;
  let disposed = false;
  if (typeof Image !== "undefined") {
    new TextureLoader().loadAsync(worldAsset("scene/horizon/clouds.webp")).then((texture) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = NoColorSpace;
      material.uniforms["uBaked"]!.value = texture;
      mesh.visible = true;
    }).catch((error: unknown) => console.warn("[the-world] Far clouds", error));
  }

  return {
    mesh,
    dispose() {
      disposed = true;
      quad.dispose();
      geometry.dispose();
      material.uniforms["uBaked"]!.value?.dispose();
      material.dispose();
    },
  };
}
