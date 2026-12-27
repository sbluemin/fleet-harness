/**
 * 멀리 선 나무의 단순 모델과 재질. 한 그루가 60삼각형 이하다. 어디에 언제 그릴지는 부르는 쪽이 정한다.
 *
 * - 원점은 밑동 중심, +Y가 위, 높이는 1이다.
 * - `aLeaf`는 잎 1 · 줄기 0이다. 인스턴스 색은 잎에만 곱한다.
 * - `aSnow`는 잎 덩어리마다 아래 0에서 꼭대기 1까지로, 눈이 쌓이는 높이다.
 */

import { BufferAttribute, BufferGeometry, IcosahedronGeometry, MeshStandardMaterial } from "three";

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

  /** 둥근 잎 덩어리(20삼각형). 아래쪽 정점은 그늘색으로 이어진다. */
  puff(center: Vec3, radius: Vec3, top: Rgb, shade: Rgb): void {
    const ico = new IcosahedronGeometry(1, 0);
    const src = ico.getAttribute("position");
    const seen = new Map<string, number>();
    for (let i = 0; i < src.count; i += 1) {
      const u: Vec3 = [src.getX(i), src.getY(i), src.getZ(i)];
      const key = u.map((v) => v.toFixed(3)).join();
      let idx = seen.get(key);
      if (idx === undefined) {
        const t = u[1] * 0.5 + 0.5;
        idx = this.vertex(
          [center[0] + u[0] * radius[0], center[1] + u[1] * radius[1], center[2] + u[2] * radius[2]],
          [u[0] / radius[0], u[1] / radius[1], u[2] / radius[2]],
          [shade[0] + (top[0] - shade[0]) * t, shade[1] + (top[1] - shade[1]) * t, shade[2] + (top[2] - shade[2]) * t],
          1,
          t,
        );
        seen.set(key, idx);
      }
      this.indices.push(idx);
    }
    ico.dispose();
  }

  /** 좌우 곁가지의 작은 잎 뭉치. 두 사각 고리를 엇갈려 잇는다(16삼각형). */
  lobe(x: number, y: number, z: number): void {
    const bottom = this.vertex([x, y - 0.21, z], [0, -1, 0], [0.55, 0.66, 0.71], 1);
    for (const sign of [-1, 1]) {
      for (let i = 0; i < 4; i += 1) {
        const a = i * Math.PI / 2 + sign * 0.22;
        const u = Math.cos(a);
        const v = Math.sin(a);
        this.vertex([x + u * 0.25, y + sign * 0.09, z + v * 0.26], [u, sign * 0.42, v],
          sign < 0 ? [0.66, 0.77, 0.78] : [0.98, 1.02, 0.92], 1, sign < 0 ? 0.22 : 0.68);
      }
    }
    const top = this.vertex([x, y + 0.21, z], [0, 1, 0], [1.16, 1.13, 1.0], 1, 1);
    for (let i = 0; i < 4; i += 1) {
      const a = bottom + 1 + i;
      const b = bottom + 1 + (i + 1) % 4;
      this.indices.push(bottom, a, b, a, a + 4, b, b, a + 4, b + 4, b + 4, a + 4, top);
    }
  }

  /** 밑면을 막은 침엽수 치마 한 단(12삼각형). */
  skirt(baseY: number, topY: number, radius: number, side: Rgb, under: Rgb, turn: number): void {
    const segs = 7;
    const rim: number[] = [];
    const floor: number[] = [];
    const slope = radius / (topY - baseY);
    const points: Vec3[] = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2 + turn;
      points.push([Math.cos(a) * radius, baseY, Math.sin(a) * radius]);
      rim.push(this.vertex(points[i]!, [Math.cos(a), slope, Math.sin(a)], side, 1, 0.1));
      floor.push(this.vertex(points[i]!, [0, -1, 0], under, 1));
    }
    for (let i = 0; i < segs; i += 1) {
      const mid = ((i + 0.5) / segs) * Math.PI * 2 + turn;
      const tip = this.vertex([0, topY, 0], [Math.cos(mid), slope, Math.sin(mid)], side, 1, 1);
      this.indices.push(rim[i]!, tip, rim[(i + 1) % segs]!);
    }
    for (let i = 1; i < segs - 1; i += 1) this.indices.push(floor[0]!, floor[i]!, floor[i + 1]!);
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
    b.lobe(0.18, 0.57, 0.055);
    b.lobe(-0.18, 0.62, -0.055);
    b.puff([0.02, 0.76, 0], [0.32, 0.28, 0.33], [1.22, 1.16, 1.02], [0.74, 0.82, 0.8]);
  } else {
    b.trunk(0.25, 0.045, 0.034, TRUNK);
    b.skirt(0.17, 0.54, 0.30, [0.68, 0.75, 0.79], [0.42, 0.54, 0.61], 0);
    b.skirt(0.34, 0.72, 0.26, [0.83, 0.87, 0.86], [0.51, 0.62, 0.66], 0.48);
    b.skirt(0.51, 0.86, 0.21, [0.98, 1.02, 0.92], [0.62, 0.70, 0.70], 0.96);
    b.skirt(0.68, 1, 0.15, [1.16, 1.14, 1.0], [0.67, 0.76, 0.74], 1.44);
  }
  return b.build();
}

/** 두 모양이 함께 쓰는 재질. `snowUniform`은 장면의 눈 세기(0..1)다. 눈은 잎 덩어리의 윗부분에만 얹혀 흰 덩어리가 되지 않는다. */
export function createTreeSilhouetteMaterial(snowUniform: { value: number }, nightUniform: { value: number }): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  material.customProgramCacheKey = () => "the-world-tree-silhouette-v3";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uSnow"] = snowUniform;
    shader.uniforms["uNight"] = nightUniform;
    shader.vertexShader = `attribute float aLeaf;\nattribute float aSnow;\nvarying float vLeaf;\nvarying float vSnow;\n${shader.vertexShader}`.replace(
      "#include <color_vertex>",
      /* glsl */ `
      #include <color_vertex>
      vColor.rgb = mix(color.rgb, vColor.rgb, aLeaf);
      vLeaf = aLeaf;
      vSnow = aSnow;
      `,
    );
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
