import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { regionTexture } from "./flora.js";
import { GROUND, noise, pathClearance, TREES } from "./maple-layout.js";

const RADIUS = 86;
/** 지형 메쉬와 같은 격자와 대각선을 써서 땅에 붙인다. */
const CELL = 2;
/** 낙엽 한 장이 되풀이되는 폭(m). */
const TILE = 3.9;
const LIFT = 0.028;

function smooth(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 낙엽이 쌓인 정도(0..1). 나무 아래가 두껍고 길 가운데는 밟혀 성기다. */
export function litterDepth(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r > RADIUS || GROUND.surface?.(x, z) !== "grass") return 0;
  let shade = 0;
  for (const tree of TREES) {
    const d = Math.hypot(x - tree.x, z - tree.z) / (5.4 * tree.scale);
    if (d < 1) shade += (1 - d * d) ** 2;
  }
  const drift = 0.5 + 0.5 * Math.sin(x * 0.31 + Math.sin(z * 0.23) * 2.1) * Math.cos(z * 0.27 - x * 0.11);
  const wild = 0.44 + 0.3 * drift + 0.5 * Math.min(1, shade);
  const beside = pathClearance(x, z);
  const worn = 0.16 + 0.12 * drift;
  // 길섶에는 쓸려 온 잎이 띠를 이룬다.
  const bank = 0.22 * Math.exp(-((beside - 0.7) ** 2) / 0.8);
  return Math.min(1, worn + (wild - worn) * smooth(-0.7, 0.9, beside) + bank) * (1 - smooth(RADIUS - 14, RADIUS, r));
}

export function createLitter(ctx: RegionStageContext): Mesh {
  const side = RADIUS / CELL;
  const index = new Map<number, number>();
  const position: number[] = [], uv: number[] = [], depth: number[] = [], faces: number[] = [];
  const vertex = (i: number, j: number): number => {
    const key = (i + side) * 1000 + j + side;
    let at = index.get(key);
    if (at === undefined) {
      const x = i * CELL, z = j * CELL;
      index.set(key, at = depth.length);
      position.push(x, ctx.groundHeight(x, z) + LIFT, z);
      uv.push(x / TILE, z / TILE);
      depth.push(litterDepth(x, z) * (0.92 + 0.16 * noise(key, 3)));
    }
    return at;
  };
  for (let i = -side; i < side; i++) {
    for (let j = -side; j < side; j++) {
      const a = vertex(i, j), b = vertex(i + 1, j), c = vertex(i, j + 1), d = vertex(i + 1, j + 1);
      if (depth[a]! + depth[b]! + depth[c]! > 0) faces.push(a, c, b);
      if (depth[b]! + depth[c]! + depth[d]! > 0) faces.push(b, c, d);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  geometry.setAttribute("aDepth", new BufferAttribute(new Float32Array(depth), 1));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();

  const map = regionTexture(new URL("./litter.webp", import.meta.url), true);
  const material = new MeshStandardMaterial({
    map, roughness: 0.93, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  material.customProgramCacheKey = () => "maple-litter";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uSnow"] = ctx.uniforms.uSnow;
    shader.vertexShader = `attribute float aDepth;\nvarying float vDepth;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvDepth = aDepth;");
    // 알파에는 잎이 놓인 순서가 담겨 있다. 얇게 쌓인 곳에서는 먼저 놓인 잎부터 통째로 빠진다.
    shader.fragmentShader = `uniform float uSnow;\nvarying float vDepth;\n${shader.fragmentShader}`.replace(
      "#include <map_fragment>",
      `vec4 fallen = texture2D(map, vMapUv);
       float depth = vDepth * (1.0 - 0.94 * smoothstep(0.1, 0.8, uSnow));
       if (fallen.a < 1.0 - depth) discard;
       // 되풀이가 보이지 않게 넓은 얼룩으로 색을 흔든다.
       float patchy = sin(vMapUv.x * 1.13 + sin(vMapUv.y * 0.71) * 2.0) * cos(vMapUv.y * 0.93);
       diffuseColor.rgb *= fallen.rgb * (1.16 + 0.2 * patchy) * vec3(1.04, 0.94 + 0.1 * patchy, 0.72);`,
    );
  };
  material.addEventListener("dispose", () => map.dispose());
  const mesh = new Mesh(geometry, material);
  mesh.name = "maple-litter";
  mesh.receiveShadow = true;
  return mesh;
}
