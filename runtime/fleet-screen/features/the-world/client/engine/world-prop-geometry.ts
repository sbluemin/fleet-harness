/**
 * The World — 회화풍 자연물 소품과 천 소품(마을 깃발·시장 천막)
 * 경량 곡면 지오메트리·공유 셰이더 빌더.
 *
 * 삼각형·드로콜 예산 준수:
 * - village flag cloth (`bannerInstGeo`): ≤ 72 tris (실제 48 tris, 단일 InstancedMesh, +0 draw call)
 * - market awning (`district-tier1-b` RoofTint): ≤ 400 tris (실제 212 tris, +0 draw call)
 * - 깃발·시장 천막 모두 동일 `the-world-painterly-cloth-v1` WebGL 프로그램 공유.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Matrix4,
  Mesh,
  Vector3,
  type MeshStandardMaterial,
  type Object3D,
  type RingGeometry,
} from "three";

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Blender에서 정점 색과 바람 가중치(`_SWAY`)까지 칠해 둔 소품을 유기물 재질이 읽는 이름으로 바꿔 꺼낸다. */
export function takePaintedGeometry(model: Object3D): BufferGeometry {
  const painted: BufferGeometry[] = [];
  model.traverse((child) => {
    if (child instanceof Mesh) painted.push(child.geometry as BufferGeometry);
  });
  const geo = painted[0]?.clone();
  if (!geo?.hasAttribute("color") || !geo.hasAttribute("_sway")) throw new Error("Missing painted prop attributes");
  geo.setAttribute("aSway", geo.getAttribute("_sway"));
  geo.deleteAttribute("_sway");
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** 생성 시 한 번만 원래 정점에 윤곽과 물빛 그라데이션을 굽는다. 기존 인덱스와 부드러운 법선은 유지한다. */
export function paintAquaticGeometry(
  geo: BufferGeometry,
  shade: number,
  light: number,
  sculpt: (p: Vector3, normalY: number) => number,
  modelMatrix?: Matrix4,
): void {
  const src = geo.getAttribute("position");
  const normal = geo.getAttribute("normal");
  // GLB의 정규화된 정수 좌표는 원래 바운드 밖의 꽃잎·지느러미 끝을 담을 수 없다.
  const pos = new BufferAttribute(new Float32Array(src.count * 3), 3);
  const colors = new BufferAttribute(new Float32Array(src.count * 3), 3);
  const inv = modelMatrix?.clone().invert();
  const p = new Vector3();
  const low = new Color(shade);
  const high = new Color(light);
  const tint = new Color();
  for (let i = 0; i < src.count; i += 1) {
    p.fromBufferAttribute(src, i);
    if (modelMatrix) p.applyMatrix4(modelMatrix);
    tint.copy(low).lerp(high, clamp01(sculpt(p, normal.getY(i))));
    if (inv) p.applyMatrix4(inv);
    pos.setXYZ(i, p.x, p.y, p.z);
    colors.setXYZ(i, tint.r, tint.g, tint.b);
  }
  geo.setAttribute("position", pos);
  geo.setAttribute("color", colors);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
}

/** 고리 안쪽은 가늘게 사라지고 바깥쪽은 물결을 따라 이어지는 포말. */
export function paintWaterRipple(ring: RingGeometry): void {
  const { innerRadius, outerRadius } = ring.parameters;
  paintAquaticGeometry(ring, 0x142c42, 0xffffff, (p) => {
    const angle = Math.atan2(p.z, p.x);
    const crest = 0.70 + 0.30 * Math.cos(3 * angle + 0.7);
    const outer = p.length() > (innerRadius + outerRadius) * 0.5;
    if (!outer) p.multiplyScalar(1.12 + 0.15 * (1 - crest));
    return outer ? crest : 0.08;
  });
}

/**
 * V-추가1 — 마을 깃발용 경량 분할 천 메시 (`bannerInstGeo` 대체).
 *
 * 깃대(`x = 0`)에서 꼬리(`x = 1`)까지 8×2 분할(32 tris, 홀로그램 3×2).
 * `uv` 및 `aClothFlex`(깃대 0 → 꼬리 1)를 내장해 단일 `InstancedMesh`(+0 draw call)로
 * 부드러운 직조·주름·바람 펄럭임을 표현한다.
 */
export function createFlagClothGeometry(compact = false): BufferGeometry {
  const segX = compact ? 3 : 8;
  const segY = 2;
  const positions: number[] = [];
  const uvs: number[] = [];
  const clothFlex: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= segY; iy += 1) {
    const v = iy / segY;
    for (let ix = 0; ix <= segX; ix += 1) {
      const u = ix / segX;
      // 깃대 쪽은 직선 고정, 바깥쪽으로 갈수록 살짝 부드러운 페넌트 테이퍼 + 은은한 중력 처짐
      const taper = 1.0 - 0.10 * Math.pow(u, 1.45);
      const droop = -0.042 * u * u;
      // 끝단 세로 중심을 안으로 접어 두 갈래로 자른다. 안쪽 열도 함께 당겨 면 뒤집힘을 피한다.
      const fold = 1 - Math.abs(2 * v - 1);
      const x = u - 0.19 * u * u * fold;
      const y = (v - 0.5) * taper + droop;
      const z = (Math.sin(u * Math.PI * 2.35) * 0.045 + 0.021 * fold) * smoothstep(0, 0.25, u);
      positions.push(x, y, z);
      uvs.push(u, v);
      clothFlex.push(smoothstep(0.0, 0.20, u) * (0.32 + 0.68 * u));
    }
  }

  const rowStride = segX + 1;
  for (let iy = 0; iy < segY; iy += 1) {
    for (let ix = 0; ix < segX; ix += 1) {
      const a = iy * rowStride + ix;
      const b = a + 1;
      const c = a + rowStride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setAttribute("aClothFlex", new BufferAttribute(new Float32Array(clothFlex), 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * V-추가1 — `district-tier1-b` 시장 노점의 평면 단색 천막을
 * 부드러운 늘어짐 곡면 + 스캘럽 처마 플랩 + 펄럭이는 모서리 깃발(총 212 tris, 예산 ≤ 400 tris)로 교체한다.
 *
 * 좌표는 `district-tier1-b` 루트 월드 기준(`x ∈ [-1.36, 1.36]`, `z ∈ [-1.14, 1.14]`,
 * 뒤 `y = 1.57` → 앞 `y = 1.96`, 모서리 깃발 `x ∈ [-1.14, -0.60], y ∈ [2.38, 2.66], z = 0.95`)으로 생성한 뒤
 * 대상 노드의 역행렬(`invNodeMatrix`)로 변환해 기존 `sub.localMatrix`와 정확히 정합한다.
 */
export function buildMarketAwningGeometry(invNodeMatrix: Matrix4): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const clothFlex: number[] = [];
  const indices: number[] = [];

  // x = ±0.38, ±1.15의 네 서까래 바로 위에 봉제선을 둔다. 양 끝은 짧은 돌출부다.
  const ribs = [-1.36, -1.15, -0.9, -0.64, -0.38, -0.19, 0, 0.19, 0.38, 0.64, 0.9, 1.15, 1.36];
  const minZ = -1.14;
  const maxZ = 1.14;
  // district-tier1-b 전체 메시가 바닥판 제거 보정으로 -0.055 하강한 기둥 높이에 정확히 밀착
  const backY = 1.57;
  const frontY = 1.96;

  const slopeY = (tz: number): number => backY + tz * (frontY - backY);

  // 1. 천막 지붕 본체 (12 × 5 = 120 tris): 서까래 사이 미세한 처짐 + 앞뒤 완만한 천 곡선
  const segX = ribs.length - 1;
  const segZ = 5;
  const roofBase = 0;
  for (let iz = 0; iz <= segZ; iz += 1) {
    const tz = iz / segZ;
    const z = minZ + tz * (maxZ - minZ);
    const beamWeight = Math.sin(tz * Math.PI); // 앞뒤 보(tz=0,1)에서는 0, 중앙에서 1
    for (let ix = 0; ix <= segX; ix += 1) {
      const x = ribs[ix]!;
      const tx = (x + 1.36) / 2.72;
      // 지지선에서는 고정하고, 지지선 사이만 처지게 해 바람이 불어도 들보가 천을 뚫지 않는다.
      const bay = Math.abs(x) < 0.38 ? (x + 0.38) / 0.76 : (Math.abs(x) - 0.38) / 0.77;
      const slack = Math.sin(Math.PI * Math.min(1, bay));
      const y = slopeY(tz) + 0.028 - slack * (0.012 + 0.064 * beamWeight);
      positions.push(x, y, z);
      uvs.push(tx, tz * 0.84);
      clothFlex.push(0.48 * beamWeight * slack);
    }
  }
  const strideX = segX + 1;
  for (let iz = 0; iz < segZ; iz += 1) {
    for (let ix = 0; ix < segX; ix += 1) {
      const a = roofBase + iz * strideX + ix;
      const b = a + 1;
      const c = a + strideX;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // 2. 지붕의 바깥 고리를 그대로 따라가서 주름이 깊어져도 처마와 지붕 사이에 틈이 나지 않게 한다.
  const appendSkirt = (start: number, step: number, count: number, nx: number, nz: number): void => {
    const base = positions.length / 3;
    for (let i = 0; i <= count; i += 1) {
      const edge = start + step * i;
      const x = positions[edge * 3]!;
      const y = positions[edge * 3 + 1]!;
      const z = positions[edge * 3 + 2]!;
      const u = nz !== 0 ? uvs[edge * 2]! : (z - minZ) / (maxZ - minZ);
      const fold = Math.abs(Math.sin((i / count) * Math.PI * (nz !== 0 ? 6 : 2)));
      const flare = 0.048 * fold;
      positions.push(x, y, z, x + nx * flare, y - 0.135 - 0.094 * fold, z + nz * flare);
      uvs.push(u, 0.85, u, 1.0);
      clothFlex.push(clothFlex[edge]!, 0.88);
    }
    for (let i = 0; i < count; i += 1) {
      const a = base + i * 2;
      const b = a + 2;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  };
  const front = roofBase + segZ * strideX;
  appendSkirt(front, 1, segX, 0, 1);
  appendSkirt(roofBase + segX, -1, segX, 0, -1);
  appendSkirt(front + segX, -strideX, segZ, 1, 0);
  appendSkirt(roofBase, strideX, segZ, -1, 0);

  // 3. 노점 모서리 미니 깃발 (6 × 2 = 24 tris): 기존 깃대(-1.14, 2.38..2.66, 0.95)에 부착
  const flagSegX = 6;
  const flagSegY = 2;
  const flagBase = positions.length / 3;
  for (let iy = 0; iy <= flagSegY; iy += 1) {
    const v = iy / flagSegY;
    for (let ix = 0; ix <= flagSegX; ix += 1) {
      const u = ix / flagSegX;
      const fx = -1.14 + u * 0.56;
      const taper = 1.0 - 0.14 * u;
      const fy = 2.465 + (v - 0.5) * 0.28 * taper - 0.02 * u * u;
      const fz = 0.95 + Math.sin(u * Math.PI * 1.5) * 0.018 * smoothstep(0.0, 0.25, u);
      positions.push(fx, fy, fz);
      // uv.y >= 1.2 구간은 모서리 단색 페넌트로 표식(천막 줄무늬 제외, 마을 깃발과 동일한 단색 천 마감)
      uvs.push(u, 1.2 + v);
      clothFlex.push(smoothstep(0.0, 0.18, u) * (0.45 + 0.55 * u));
    }
  }
  const fStride = flagSegX + 1;
  for (let iy = 0; iy < flagSegY; iy += 1) {
    for (let ix = 0; ix < flagSegX; ix += 1) {
      const a = flagBase + iy * fStride + ix;
      const b = a + 1;
      const c = a + fStride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  // 루트 공간 → 대상 메시 로컬 공간으로 변환
  const tmpV = new Vector3();
  for (let i = 0; i < positions.length; i += 3) {
    tmpV.set(positions[i]!, positions[i + 1]!, positions[i + 2]!).applyMatrix4(invNodeMatrix);
    positions[i] = tmpV.x;
    positions[i + 1] = tmpV.y;
    positions[i + 2] = tmpV.z;
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setAttribute("aClothFlex", new BufferAttribute(new Float32Array(clothFlex), 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * `district-tier1`·`district-tier1-c` 등 기존 천막 GLB 메시가 `uv`·`aClothFlex` 속성을
 * 갖추도록 로컬 바운드 기준으로 안전하게 보강한다(공유 천 셰이더 프로그램 호환).
 */
export function ensurePlanarClothAttributes(geo: BufferGeometry): void {
  const posAttr = geo.getAttribute("position");
  if (!posAttr || posAttr.count === 0) return;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < posAttr.count; i += 1) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const spanX = Math.max(0.001, maxX - minX);
  const spanY = Math.max(0.001, maxY - minY);
  const spanZ = Math.max(0.001, maxZ - minZ);

  const uvs = new Float32Array(posAttr.count * 2);
  const flex = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i += 1) {
    const tx = (posAttr.getX(i) - minX) / spanX;
    const ty = (posAttr.getY(i) - minY) / spanY;
    const tz = (posAttr.getZ(i) - minZ) / spanZ;
    uvs[i * 2] = tx;
    uvs[i * 2 + 1] = tz * 0.65 + (1.0 - ty) * 0.35;
    // 하단 천 가장자리일수록 잔잔한 바람 흔들림, 상단 용마루/지지대는 고정
    const edgeFactor = 1.0 - smoothstep(0.18, 0.82, ty);
    const spanFactor = Math.sin(clamp01(tx) * Math.PI);
    flex[i] = 0.08 + 0.42 * edgeFactor * (0.4 + 0.6 * spanFactor);
  }
  geo.setAttribute("uv", new BufferAttribute(uvs, 2));
  geo.setAttribute("aClothFlex", new BufferAttribute(flex, 1));
}

export interface PainterlyClothWeatherUniforms {
  readonly uNight: { value: number };
  readonly uSnow: { value: number };
}

export interface PainterlyClothShaderOptions {
  readonly mode: "flag" | "awning";
  readonly timeUniform: { value: number };
  readonly weather?: PainterlyClothWeatherUniforms | undefined;
}

const DEFAULT_CLOTH_NIGHT_UNIFORM = { value: 0 };
const DEFAULT_CLOTH_SNOW_UNIFORM = { value: 0 };

/**
 * 마을 깃발(`bannerInstanced`)과 시장 천막(`district-tier1*` `RoofTint`)이
 * **단일 WebGL 셰이더 프로그램(`the-world-painterly-cloth-v2`)**을 공유하도록 주입하는 회화풍 천 셰이더.
 *
 * - 무광 린넨 직조·수채화 명암·은은한 줄무늬/테두리 마감(번들거림 없는 `roughness >= 0.90`).
 * - `aClothFlex` 기반 잔잔한 바람 펄럭임 + 법선 기울기 보정으로 낮·밤 조명 모두에 부드러운 천 주름 표현.
 * - 눈 날씨(`uSnow > 0`)에서는 천막 상향 면(`uClothMode > 0.5`)에 파우더 적설·달빛 설경 알베도를 통일 적용한다.
 */
export function applyPainterlyClothShader(
  mat: MeshStandardMaterial,
  options: PainterlyClothShaderOptions,
): void {
  const isAwning = options.mode === "awning";
  mat.side = DoubleSide;
  mat.roughness = isAwning ? 0.92 : 0.90;
  mat.metalness = 0.0;
  mat.envMapIntensity = isAwning ? 0.44 : 0.42;
  mat.customProgramCacheKey = () => "the-world-painterly-cloth-v2";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uClothTime"] = options.timeUniform;
    shader.uniforms["uClothMode"] = { value: isAwning ? 1.0 : 0.0 };
    shader.uniforms["uClothStripeMix"] = { value: isAwning ? 0.25 : 0.0 };
    shader.uniforms["uClothWaveAmp"] = { value: isAwning ? 0.022 : 0.074 };
    shader.uniforms["uClothWaveFreq"] = { value: isAwning ? 4.4 : 5.4 };
    shader.uniforms["uClothSpeed"] = { value: isAwning ? 2.0 : 3.0 };
    shader.uniforms["uNight"] = options.weather?.uNight ?? DEFAULT_CLOTH_NIGHT_UNIFORM;
    shader.uniforms["uSnow"] = options.weather?.uSnow ?? DEFAULT_CLOTH_SNOW_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        attribute float aClothFlex;
        uniform float uClothTime;
        uniform float uClothMode;
        uniform float uClothWaveAmp;
        uniform float uClothWaveFreq;
        uniform float uClothSpeed;
        varying vec2 vClothUv;
        varying vec3 vClothWorldPos;
        varying vec3 vClothWorldNorm;
        varying float vClothWave;
        varying float vClothFlex;
        mat3 twClothNormalMat3(mat3 m) {
          mat3 cof = mat3(
            cross(m[1], m[2]),
            cross(m[2], m[0]),
            cross(m[0], m[1])
          );
          return dot(m[0], cof[0]) < 0.0 ? -cof : cof;
        }
        `,
      )
      .replace(
        "#include <beginnormal_vertex>",
        /* glsl */ `
        #include <beginnormal_vertex>
        vec3 clothOrigin = vec3(modelMatrix[3][0], modelMatrix[3][1], modelMatrix[3][2]);
        #ifdef USE_INSTANCING
          vec4 instOrig = modelMatrix * vec4(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2], 1.0);
          clothOrigin = instOrig.xyz;
        #endif
        float clothPhase = clothOrigin.x * 0.73 + clothOrigin.z * 0.61 + clothOrigin.y * 1.17;
        float clothArg1 = uv.x * uClothWaveFreq - uClothTime * uClothSpeed + clothPhase;
        float clothArg2 = uv.x * (uClothWaveFreq * 1.82) + uv.y * 2.5 - uClothTime * (uClothSpeed * 1.38) + clothPhase * 1.3;
        float clothW1 = sin(clothArg1);
        float clothW2 = sin(clothArg2);
        float clothWaveVal = clothW1 * 0.76 + clothW2 * 0.24;
        float clothSlope = (cos(clothArg1) * uClothWaveFreq * 0.76 + cos(clothArg2) * uClothWaveFreq * 1.82 * 0.24) * uClothWaveAmp * aClothFlex;
        if (uClothMode < 0.5) {
          objectNormal = normalize(objectNormal + vec3(-clothSlope * 0.55, 0.0, 0.0));
        } else {
          objectNormal = normalize(objectNormal + vec3(-clothSlope * 0.32, 0.0, -clothSlope * 0.22));
        }
        `,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        float clothDisp = clothWaveVal * uClothWaveAmp * aClothFlex;
        if (uClothMode < 0.5) {
          transformed.z += clothDisp;
          transformed.y -= 0.028 * aClothFlex * uv.x;
        } else {
          transformed.y += clothDisp * 0.52;
          transformed.z += clothDisp * 0.68;
        }
        vClothUv = uv;
        vClothWave = clothWaveVal * aClothFlex;
        vClothFlex = aClothFlex;
        vec4 cwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          cwp = instanceMatrix * cwp;
        #endif
        cwp = modelMatrix * cwp;
        vClothWorldPos = cwp.xyz;
        #ifdef USE_INSTANCING
          mat3 cNormMat = mat3(modelMatrix) * mat3(instanceMatrix);
        #else
          mat3 cNormMat = mat3(modelMatrix);
        #endif
        vClothWorldNorm = normalize(twClothNormalMat3(cNormMat) * objectNormal);
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform float uClothMode;
        uniform float uClothStripeMix;
        uniform float uNight;
        uniform float uSnow;
        varying vec2 vClothUv;
        varying vec3 vClothWorldPos;
        varying vec3 vClothWorldNorm;
        varying float vClothWave;
        varying float vClothFlex;
        float twClothHash(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }
        float twClothNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          float n000 = twClothHash(i + vec3(0.0, 0.0, 0.0));
          float n100 = twClothHash(i + vec3(1.0, 0.0, 0.0));
          float n010 = twClothHash(i + vec3(0.0, 1.0, 0.0));
          float n110 = twClothHash(i + vec3(1.0, 1.0, 0.0));
          float n001 = twClothHash(i + vec3(0.0, 0.0, 1.0));
          float n101 = twClothHash(i + vec3(1.0, 0.0, 1.0));
          float n011 = twClothHash(i + vec3(0.0, 1.0, 1.0));
          float n111 = twClothHash(i + vec3(1.0, 1.0, 1.0));
          return mix(
            mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
            mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
            f.z
          );
        }
        `,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 warmLinen = vec3(0.86, 0.80, 0.68);
          float wash = (twClothNoise(vClothWorldPos * 3.4) - 0.5) * 0.085;
          float warp = sin(vClothUv.x * 92.0) * 0.5 + 0.5;
          float weft = sin(vClothUv.y * 58.0) * 0.5 + 0.5;
          float weave = ((warp * 0.55 + weft * 0.45) - 0.5) * 0.055;
          float foldShade = 1.0 + vClothWave * 0.085;
          vec3 wn = normalize(vClothWorldNorm);
          float hemi = mix(0.90, 1.05, clamp(wn.y * 0.5 + 0.5, 0.0, 1.0));

          if (uClothMode < 0.5 || vClothUv.y > 1.1) {
            // 마을 깃발 및 노점 모서리 페넌트: 단색 린넨 톤 + 은은한 상하 봉제선·크림 장식선 + 깃대 주름 음영
            float flagV = vClothUv.y > 1.1 ? (vClothUv.y - 1.2) : vClothUv.y;
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, 0.07);
            float poleShadow = mix(0.84, 1.0, smoothstep(0.0, 0.16, vClothUv.x));
            float borderY = min(flagV, 1.0 - flagV);
            float hemDark = mix(0.88, 1.0, smoothstep(0.0, 0.075, borderY));
            float trimBand = smoothstep(0.08, 0.105, borderY) * (1.0 - smoothstep(0.135, 0.16, borderY));
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, trimBand * 0.18);
            diffuseColor.rgb *= poleShadow * hemDark * foldShade * (1.0 + wash + weave) * hemi;
          } else {
            // 시장 천막: 은은한 크림 린넨 줄무늬 + 서까래 사이 천 골 음영 + 스캘럽 처마 마감
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, 0.12);
            float stripeCoord = vClothUv.x * 6.0;
            float stripeFrac = fract(stripeCoord);
            float stripeMask = smoothstep(0.05, 0.16, stripeFrac) * (1.0 - smoothstep(0.45, 0.56, stripeFrac));
            float ribCrease = mix(0.93, 1.04, 0.5 + 0.5 * cos(stripeFrac * 6.2831853));
            float valanceBand = smoothstep(0.82, 0.90, vClothUv.y);
            float hemEdge = mix(1.0, 0.88, smoothstep(0.93, 1.0, vClothUv.y));
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, stripeMask * uClothStripeMix);
            diffuseColor.rgb *= ribCrease * mix(1.0, 0.94, valanceBand) * hemEdge * foldShade * (1.0 + wash + weave) * hemi;
            // 눈 날씨 T1 천막/노점 지붕 상향 면 파우더 적설·서리 통일 (맑음·노을·비 uSnow=0 완전 불변)
            if (uSnow > 0.005) {
              float topY = gl_FrontFacing ? wn.y : -wn.y;
              float awningUp = smoothstep(0.24, 0.68, topY) * (1.0 - valanceBand * 0.75);
              float drift = 0.80 + 0.20 * twClothNoise(vClothWorldPos * 1.45);
              float frostHi = smoothstep(0.55, 0.90, topY) * 0.10;
              float cLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
              vec3 cooledAwning = mix(diffuseColor.rgb, vec3(cLuma) * mix(vec3(0.96, 0.98, 1.02), vec3(0.84, 0.90, 0.98), uNight), awningUp * uSnow * 0.42);
              vec3 snowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.76, 0.84, 0.95), uNight);
              float snowAmt = clamp((awningUp * drift * 0.74 + frostHi) * uSnow, 0.0, 0.82);
              diffuseColor.rgb = mix(cooledAwning, snowCol, snowAmt);
            }
          }
        }
        `,
      );
  };
  mat.needsUpdate = true;
}
