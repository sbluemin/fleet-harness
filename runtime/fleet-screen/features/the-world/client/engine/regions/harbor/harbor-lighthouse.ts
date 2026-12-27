import { AdditiveBlending, ConeGeometry, DoubleSide, GLSL3, Group, Mesh, ShaderMaterial } from "three";
import type { BufferGeometry } from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import { LIGHTHOUSE, PIER_DECKS, PIER_Y } from "./harbor-ground.js";
import { createPaintKit, GLOW } from "./harbor-paint.js";
import type { PaintKit } from "./harbor-paint.js";
import { drawHouseShells } from "./harbor-town.js";

const WHITE = 0xfff2cd;
const RED = 0xf34938;
const DOME = 0xe63836;
const STONE = 0xeac39e;
const STONE_DARK = 0x986453;
const IRON = 0x155265;
const GOLD = 0xffb32b;
const WOOD = 0xa06a40;

const LANTERN_Y = 18.6;

/** 위로 갈수록 가늘어지고 발치와 어깨가 부드럽게 벌어지는 탑의 반지름. */
function towerRadius(t: number): number {
  return 1.75 + 1.25 * (1 - t) ** 1.7 + 0.32 * Math.max(0, t - 0.88) / 0.12;
}

/** 멀리서도 늘 보이는 탑의 몸통. */
function drawTower(kit: PaintKit): void {
  kit.lathe(STONE_DARK, [[4.5, -2.5], [4.35, 0.35], [4.05, 0.5]], 24);
  kit.lathe(STONE, [[4.05, 0.5], [3.75, 0.55], [3.6, 1.15], [3.2, 1.25]], 24);
  const y0 = 1.2;
  const y1 = 16.4;
  const bands = 5;
  for (let b = 0; b < bands; b += 1) {
    const profile: [number, number][] = [];
    for (let i = 0; i <= 3; i += 1) {
      const t = (b + i / 3) / bands;
      profile.push([towerRadius(t), y0 + (y1 - y0) * t]);
    }
    // 줄무늬 아래쪽은 따뜻한 그늘을 남기고 회벽에는 은은한 농담을 준다.
    kit.lathe((p, _, c) => {
      const height = (p.y - y0) / (y1 - y0) * bands - b;
      c.setHex(b % 2 === 0 ? WHITE : RED).multiplyScalar(
        0.84 + 0.18 * height + 0.055 * Math.sin(4 * p.x + p.y) * Math.cos(1.8 * p.z),
      );
    }, profile, 24);
  }
  // 전망 난간 받침, 등실, 양파 모양 지붕.
  kit.lathe(IRON, [[2.01, 16.17], [2.42, 16.28], [2.52, 16.58], [2.93, 16.94]], 24);
  kit.lathe(GOLD, [[2.9, 16.91], [3.04, 16.99], [3.04, 17.16], [2.94, 17.25], [1.4, 17.27]], 24);
  kit.lathe(WHITE, [[1.62, 17.25], [1.62, 17.75], [1.5, 17.8]], 16);
  kit.cylinder(0xffe9a6, [0, LANTERN_Y + 0.05, 0], 1.34, 1.34, 1.75, 12, undefined, GLOW);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    kit.box(IRON, [Math.cos(a) * 1.4, LANTERN_Y + 0.05, Math.sin(a) * 1.4], [0.12, 1.8, 0.12], [0, -a, 0]);
  }
  kit.lathe(IRON, [[1.29, 19.38], [1.95, 19.45], [2.08, 19.64]], 20);
  kit.lathe((p, _, c) => {
    c.setHex(DOME).multiplyScalar(0.95 + 0.12 * Math.cos(10 * Math.atan2(p.z, p.x)));
  }, [[2.01, 19.56], [2.22, 19.63], [2.2, 19.82], [1.84, 20.08], [1.56, 20.72],
    [1.15, 21.14], [0.48, 21.52], [0.19, 21.89]], 20);
  kit.ball(GOLD, [0, 22.05, 0], [0.5, 0.5, 0.5], 8);
  kit.rod(GOLD, [0, 22.1, 0], [0, 23.2, 0], 0.07, 5);
  kit.box(RED, [0.03, 22.8, -0.57], [0.11, 0.64, 1.18], [0.1, -0.08, 0]);
  kit.box(RED, [0.01, 22.82, -1.5], [0.11, 0.55, 0.79], [-0.18, 0.15, 0]);
}

/** 근경에서만 붙는 석축과 문·창·난간. */
export function drawLighthouseDetail(kit: PaintKit): void {
  kit.frame(LIGHTHOUSE.x, LIGHTHOUSE.y, LIGHTHOUSE.z, 0, () => {
    // 기단의 쐐기돌과 맨 위 회랑의 도톰한 까치발.
    const stones = [0xdca77b, 0xf7d6ac, 0xe6bd91, 0xf0c089];
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12;
      kit.frame(0, 0, 0, angle, () => {
        kit.box(stones[i % stones.length]!, [0, 0.84, 3.64], [0.94, 0.57, 0.32], [-0.21, 0, 0]);
        if (i % 2 === 0) kit.box(IRON, [0, 16.11, 2.24], [0.28, 1.86, 0.32], [0.58, 0, 0]);
      });
    }
    for (let i = 0; i < 20; i += 1) {
      const a = (i / 20) * Math.PI * 2;
      kit.rod(IRON, [Math.cos(a) * 2.8, 17.2, Math.sin(a) * 2.8], [Math.cos(a) * 2.8, 18.05, Math.sin(a) * 2.8], 0.035, 4);
    }
    kit.ring(GOLD, [0, 18.06, 0], 2.8, 0.09, undefined, 24);
    kit.ring(IRON, [0, 17.65, 0], 2.8, 0.035, undefined, 24);
    // 서쪽 문: 길이 닿는 쪽이다.
    kit.frame(-3.02, 1.2, 0, -Math.PI / 2, () => {
      kit.box(STONE, [0, 1.15, -0.12], [1.75, 2.5, 0.5]);
      kit.cylinder(STONE, [0, 2.4, -0.12], 0.875, 0.875, 0.5, 14, [Math.PI / 2, 0, 0]);
      kit.box(0x2c8fa3, [0, 1.05, 0.15], [1.15, 2.1, 0.12]);
      kit.cylinder(0x2c8fa3, [0, 2.1, 0.15], 0.575, 0.575, 0.12, 12, [Math.PI / 2, 0, 0]);
      for (let i = -3; i <= 3; i++) {
        const a = i * Math.PI / 7;
        kit.box(stones[(i + 3) % stones.length]!, [Math.sin(a) * 0.8, 2.1 + Math.cos(a) * 0.8, 0.19],
          [0.32, 0.34, 0.18], [0, 0, -a]);
      }
      kit.cylinder(IRON, [0, 1.63, 0.22], 0.34, 0.34, 0.1, 12, [Math.PI / 2, 0, 0]);
      kit.cylinder(0xffd680, [0, 1.63, 0.26], 0.23, 0.23, 0.1, 12, [Math.PI / 2, 0, 0], GLOW);
      for (const y of [0.32, 1.04]) kit.box(IRON, [0, y, 0.23], [1.14, 0.09, 0.09]);
      kit.ball(GOLD, [0.36, 1.05, 0.31], [0.19, 0.19, 0.19], 6);
      for (let i = 0; i < 3; i += 1) kit.box(STONE, [0, -0.2 - i * 0.34, 0.55 + i * 0.42], [2.1 + i * 0.3, 0.34, 0.6]);
    });
    for (const [y, a] of [[6.2, Math.PI], [10.4, Math.PI * 1.25], [14.0, Math.PI], [8.4, Math.PI * 0.6]] as const) {
      const r = towerRadius((y - 1.2) / 15.2);
      kit.frame(Math.cos(a) * r, y, Math.sin(a) * r, Math.PI / 2 - a, () => {
        kit.cylinder(IRON, [0, 0, 0], 0.62, 0.62, 0.38, 12, [Math.PI / 2, 0, 0]);
        kit.cylinder(GOLD, [0, 0, 0.16], 0.5, 0.5, 0.2, 12, [Math.PI / 2, 0, 0]);
        kit.cylinder(0xffe3a0, [0, 0, 0.17], 0.4, 0.4, 0.24, 12, [Math.PI / 2, 0, 0], GLOW);
        kit.box(IRON, [0, 0, 0.32], [0.09, 0.85, 0.08]);
        kit.box(IRON, [0, 0, 0.32], [0.85, 0.09, 0.09]);
      });
    }
  });
}

/** 먼 실루엣. 등대와 집은 항상 보이고, 뒤쪽 부두 선만 근경이 꺼졌을 때 그린다. */
export function createSkylineGeometry(): { readonly geometry: BufferGeometry; readonly towerCount: number } {
  const kit = createPaintKit();
  kit.frame(LIGHTHOUSE.x, LIGHTHOUSE.y, LIGHTHOUSE.z, 0, () => drawTower(kit));
  drawHouseShells(kit);
  const towerCount = kit.indexCount();
  for (const d of PIER_DECKS) {
    kit.box(WOOD, [(d.x0 + d.x1) / 2, PIER_Y - 0.15, (d.z0 + d.z1) / 2], [d.x1 - d.x0, 0.3, d.z1 - d.z0]);
  }
  return { geometry: kit.build(), towerCount };
}

export interface LighthouseBeam {
  readonly root: Group;
  update(elapsed: number, night: number, rain: number): void;
}

/** 밤·노을에 도는 두 갈래 빛줄기. 기존 별빛 등대와 같은 방식으로 끝과 옆면이 흐려진다. */
export function createLighthouseBeam(): LighthouseBeam {
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: { uAlpha: { value: 0 } },
    vertexShader: /* glsl */ `
      out vec2 vUv;
      out vec3 vNormalView;
      out vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uAlpha;
      in vec2 vUv;
      in vec3 vNormalView;
      in vec3 vViewDir;
      out vec4 fragColor;
      void main() {
        float along = smoothstep(0.0, 0.85, vUv.y) * smoothstep(1.0, 0.97, vUv.y);
        float soft = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.5);
        float a = uAlpha * along * soft;
        if (a < 0.002) discard;
        fragColor = vec4(vec3(1.0, 0.60, 0.13) * (0.95 + 0.35 * vUv.y), a);
${GLSL3_TONEMAP_AND_COLORSPACE}
      }
    `,
  });
  const cone = new ConeGeometry(6.5, 78, 20, 1, true);
  cone.translate(0, -39, 0);
  cone.rotateX(-Math.PI * 0.5);
  const root = new Group();
  root.position.set(LIGHTHOUSE.x, LIGHTHOUSE.y + LANTERN_Y, LIGHTHOUSE.z);
  const beam = new Mesh(cone, material);
  beam.rotation.x = 0.04;
  beam.renderOrder = 4;
  root.add(beam);
  root.visible = false;
  return {
    root,
    update(elapsed, night, rain) {
      const t = Math.min(1, Math.max(0, (night - 0.16) / 0.56));
      const fade = t * t * (3 - 2 * t);
      root.visible = fade > 0.01;
      root.rotation.y = elapsed * 0.36;
      material.uniforms["uAlpha"]!.value = fade * (0.36 + rain * 0.12);
    },
  };
}
