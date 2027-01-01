/**
 * 멀리 선 나무의 단순 모델과 재질. 한 그루가 60삼각형 이하다. 어디에 언제 그릴지는 부르는 쪽이 정한다.
 *
 * - 원점은 밑동 중심, +Y가 위, 높이는 1이다.
 * - `aLeaf`는 잎 1 · 줄기 0이다. 인스턴스 색은 잎에만 곱한다.
 * - `aSnow`는 잎 덩어리마다 아래 0에서 꼭대기 1까지로, 눈이 쌓이는 높이다.
 */

import { BufferAttribute, BufferGeometry, MeshStandardMaterial } from "three";

export type TreeSilhouetteKind = "round" | "pointed";

/** 한 그루의 삼각형 상한. */
export const TREE_SILHOUETTE_MAX_TRIANGLES = 60;

type Rgb = readonly [number, number, number];
type Vec3 = readonly [number, number, number];

const TRUNK: Rgb = [0.23, 0.10, 0.051];

class SilhouetteBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly leaves: number[] = [];
  private readonly snow: number[] = [];
  private readonly indices: number[] = [];

  private vertex(p: Vec3, n: Vec3, c: Rgb, leaf: number, snow = 0): number {
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0] / len, n[1] / len, n[2] / len);
    this.colors.push(c[0], c[1], c[2]);
    this.leaves.push(leaf);
    this.snow.push(snow);
    return this.leaves.length - 1;
  }

  /** 네모기둥 줄기. 양 끝은 땅과 잎에 묻히므로 막지 않는다(8삼각형). */
  trunk(height: number, bottomR: number, topR: number, color: Rgb, topX = 0): void {
    const first = this.leaves.length;
    for (let i = 0; i <= 4; i += 1) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const n: Vec3 = [Math.cos(a), 0.1, Math.sin(a)];
      this.vertex([n[0] * bottomR, -0.1, n[2] * bottomR], n, color, 0);
      this.vertex([topX + n[0] * topR, height, n[2] * topR], n, color, 0);
    }
    for (let i = 0; i < 4; i += 1) {
      const a = first + i * 2;
      this.indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  /** 잎 끝이 들쭉날쭉한 수관 한 단. 톱니 테두리 위로 봉긋하고 밑은 그늘진다(16삼각형). */
  clump(center: Vec3, radius: Vec3, turn: number, top: Rgb, shade: Rgb): void {
    const [x, y, z] = center;
    const crown = this.vertex([x, y + radius[1], z], [0, 1, 0], top, 1, 1);
    const under = this.vertex([x, y - radius[1] * 0.55, z], [0, -1, 0], [shade[0] * 0.78, shade[1] * 0.84, shade[2] * 0.9], 1);
    const rim = this.leaves.length;
    for (let i = 0; i < 8; i += 1) {
      const a = i * Math.PI / 4 + turn;
      const tip = i % 2 === 0;
      const r = tip ? 1 : 0.8;
      const t = tip ? 0.3 : 0.68;
      this.vertex(
        [x + Math.cos(a) * radius[0] * r, y + radius[1] * (tip ? -0.34 : 0.26), z + Math.sin(a) * radius[2] * r],
        [Math.cos(a), tip ? 0.32 : 0.75, Math.sin(a)],
        [shade[0] + (top[0] - shade[0]) * t, shade[1] + (top[1] - shade[1]) * t, shade[2] + (top[2] - shade[2]) * t],
        1, t,
      );
    }
    for (let i = 0; i < 8; i += 1) {
      const p = rim + i;
      const q = rim + (i + 1) % 8;
      this.indices.push(crown, q, p, under, p, q);
    }
  }

  /** 가지 끝과 골이 번갈아 나오는 침엽수 치마 한 단. 밑면을 막으면 14삼각형, 열면 8삼각형이다. */
  skirt(baseY: number, topY: number, radius: number, side: Rgb, under: Rgb, turn: number, closed = true): void {
    const segs = 8;
    const rim: number[] = [];
    const floor: number[] = [];
    const slope = radius / (topY - baseY);
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2 + turn;
      const tip = i % 2 === 0;
      const r = radius * (tip ? 1.06 : 0.8);
      const p: Vec3 = [Math.cos(a) * r, baseY + (tip ? -0.02 : 0.035), Math.sin(a) * r];
      const light = tip ? 1.12 : 0.76;
      rim.push(this.vertex(p, [Math.cos(a), slope, Math.sin(a)], [side[0] * light, side[1] * light, side[2] * light], 1, tip ? 0.1 : 0.3));
      if (closed) floor.push(this.vertex(p, [0, -1, 0], under, 1));
    }
    for (let i = 0; i < segs; i += 1) {
      const mid = ((i + 0.5) / segs) * Math.PI * 2 + turn;
      const peak = this.vertex([0, topY, 0], [Math.cos(mid), slope, Math.sin(mid)], side, 1, 1);
      this.indices.push(rim[i]!, peak, rim[(i + 1) % segs]!);
    }
    if (closed) for (let i = 1; i < segs - 1; i += 1) this.indices.push(floor[0]!, floor[i]!, floor[i + 1]!);
  }

  build(): BufferGeometry {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(this.positions), 3));
    geo.setAttribute("normal", new BufferAttribute(new Float32Array(this.normals), 3));
    geo.setAttribute("color", new BufferAttribute(new Float32Array(this.colors), 3));
    geo.setAttribute("aSnow", new BufferAttribute(new Float32Array(this.snow), 1));
    geo.setAttribute("aLeaf", new BufferAttribute(new Float32Array(this.leaves), 1));
    geo.setIndex(this.indices);
    geo.computeBoundingSphere();
    return geo;
  }
}

/** 밑동이 원점이고 높이가 1이다. 잎의 정점 색은 인스턴스 색에 곱하는 명암, 줄기의 정점 색은 그대로 쓰는 색이다. */
export function createTreeSilhouetteGeometry(kind: TreeSilhouetteKind): BufferGeometry {
  const b = new SilhouetteBuilder();
  if (kind === "round") {
    b.trunk(0.54, 0.064, 0.036, TRUNK, 0.025);
    b.clump([0.12, 0.575, 0.05], [0.35, 0.20, 0.36], 0.2, [1.04, 1.06, 0.95], [0.58, 0.69, 0.73]);
    b.clump([-0.13, 0.665, -0.06], [0.33, 0.20, 0.34], 0.75, [1.14, 1.11, 0.98], [0.66, 0.77, 0.78]);
    b.clump([0.03, 0.805, 0.01], [0.27, 0.195, 0.28], 0.45, [1.26, 1.19, 1.03], [0.78, 0.86, 0.83]);
  } else {
    b.trunk(0.25, 0.045, 0.034, TRUNK);
    b.skirt(0.17, 0.54, 0.30, [0.68, 0.75, 0.79], [0.42, 0.54, 0.61], 0);
    b.skirt(0.34, 0.72, 0.26, [0.83, 0.87, 0.86], [0.51, 0.62, 0.66], 0.48);
    b.skirt(0.51, 0.86, 0.21, [0.98, 1.02, 0.92], [0.62, 0.70, 0.70], 0.96, false);
    b.skirt(0.68, 1, 0.15, [1.16, 1.14, 1.0], [0.67, 0.76, 0.74], 1.44, false);
  }
  return b.build();
}

/** 두 모양이 함께 쓰는 재질. `snowUniform`은 장면의 눈 세기(0..1)다. 눈은 잎 덩어리의 윗부분에만 얹혀 흰 덩어리가 되지 않는다. */
export function createTreeSilhouetteMaterial(snowUniform: { value: number }, nightUniform: { value: number }): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  material.customProgramCacheKey = () => "the-world-tree-silhouette-v4";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uSnow"] = snowUniform;
    shader.uniforms["uNight"] = nightUniform;
    shader.vertexShader = `attribute float aBlossom;\nattribute float aLeaf;\nattribute float aSnow;\nvarying float vLeaf;\nvarying float vSnow;\n${shader.vertexShader}`.replace(
      "#include <color_vertex>",
      /* glsl */ `
      #include <color_vertex>
      vColor.rgb = mix(color.rgb, vColor.rgb, aLeaf);
      vLeaf = aLeaf;
      vSnow = aSnow;
      `,
    ).replace("#include <begin_vertex>", /* glsl */ `
      #include <begin_vertex>
      // 같은 56면 안에서 아래 두 단은 옆으로 벌리고 맨 위 단은 비대칭으로 포갠다.
      if (aBlossom > 0.5 && aLeaf > 0.5) {
        float high = smoothstep(0.67, 0.93, position.y);
        transformed.xz *= mix(vec2(1.07, 1.14), vec2(1.13, 1.02), high);
        transformed.x += (0.54 - position.y) * 0.09;
        transformed.y += (position.x * 0.09 + position.z * 0.12) * (1.0 - high);
        vColor.rgb *= mix(vec3(1.28, 0.97, 1.09), vec3(1.15, 1.29, 1.25), aSnow);
      }
    `);
    shader.fragmentShader = `uniform float uSnow; uniform float uNight;\nvarying float vLeaf;\nvarying float vSnow;\n${shader.fragmentShader}`.replace(
      "#include <color_fragment>",
      /* glsl */ `
      #include <color_fragment>
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.79, 0.86, 1.0), uNight);
      float frost = vLeaf * uSnow;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114))) * vec3(0.94, 1.0, 1.0), frost * 0.35);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.90, 0.94, 0.98), smoothstep(0.38, 0.80, vSnow) * frost * 0.90);
      `,
    );
  };
  return material;
}
