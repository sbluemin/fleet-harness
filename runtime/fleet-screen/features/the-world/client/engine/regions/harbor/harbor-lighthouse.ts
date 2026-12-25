import { AdditiveBlending, ConeGeometry, DoubleSide, GLSL3, Group, Mesh, ShaderMaterial } from "three";
import type { BufferGeometry } from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import { HOUSES, LIGHTHOUSE, PIER_DECKS, PIER_Y, QUAY_Y } from "./harbor-ground.js";
import { createPaintKit, GLOW } from "./harbor-paint.js";
import type { PaintKit } from "./harbor-paint.js";

const WHITE = 0xfff7ea;
const RED = 0xe4473f;
const DOME = 0xd63a37;
const STONE = 0xbcc6d2;
const STONE_DARK = 0x8d9bb0;
const IRON = 0x33465f;
const GOLD = 0xf3bd3c;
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
    kit.lathe(b % 2 === 0 ? WHITE : RED, profile, 24);
  }
  // 전망 난간 받침, 등실, 양파 모양 지붕.
  kit.lathe(STONE, [[2.05, 16.35], [2.75, 16.9], [2.95, 17.0], [2.95, 17.25], [1.4, 17.27]], 24);
  kit.lathe(WHITE, [[1.62, 17.25], [1.62, 17.75], [1.5, 17.8]], 16);
  kit.cylinder(0xffe9a6, [0, LANTERN_Y + 0.05, 0], 1.34, 1.34, 1.75, 12, undefined, GLOW);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    kit.box(IRON, [Math.cos(a) * 1.4, LANTERN_Y + 0.05, Math.sin(a) * 1.4], [0.12, 1.8, 0.12], [0, -a, 0]);
  }
  kit.lathe(DOME, [[1.4, 19.5], [2.15, 19.55], [2.1, 19.75], [1.72, 20.3], [1.1, 20.85], [0.45, 21.3], [0.2, 21.75], [0, 21.9]], 20);
  kit.ball(GOLD, [0, 22.05, 0], [0.5, 0.5, 0.5], 8);
  kit.rod(GOLD, [0, 22.1, 0], [0, 23.2, 0], 0.05, 4);
}

/** 근경에서만 붙는 문·창·난간과 등대지기 집. */
export function drawLighthouseDetail(kit: PaintKit): void {
  kit.frame(LIGHTHOUSE.x, LIGHTHOUSE.y, LIGHTHOUSE.z, 0, () => {
    for (let i = 0; i < 20; i += 1) {
      const a = (i / 20) * Math.PI * 2;
      kit.rod(IRON, [Math.cos(a) * 2.8, 17.2, Math.sin(a) * 2.8], [Math.cos(a) * 2.8, 18.05, Math.sin(a) * 2.8], 0.035, 4);
    }
    kit.ring(IRON, [0, 18.06, 0], 2.8, 0.06, undefined, 24);
    kit.ring(IRON, [0, 17.65, 0], 2.8, 0.035, undefined, 24);
    // 서쪽 문: 길이 닿는 쪽이다.
    kit.frame(-3.02, 1.2, 0, -Math.PI / 2, () => {
      kit.box(STONE, [0, 1.15, -0.12], [1.75, 2.5, 0.5]);
      kit.cylinder(STONE, [0, 2.4, -0.12], 0.875, 0.875, 0.5, 14, [Math.PI / 2, 0, 0]);
      kit.box(0x2c8fa3, [0, 1.05, 0.15], [1.15, 2.1, 0.12]);
      kit.cylinder(0x2c8fa3, [0, 2.1, 0.15], 0.575, 0.575, 0.12, 12, [Math.PI / 2, 0, 0]);
      kit.ball(GOLD, [0.36, 1.05, 0.26], [0.14, 0.14, 0.14], 6);
      for (let i = 0; i < 3; i += 1) kit.box(STONE, [0, -0.2 - i * 0.34, 0.55 + i * 0.42], [2.1 + i * 0.3, 0.34, 0.6]);
    });
    for (const [y, a] of [[6.2, Math.PI], [10.4, Math.PI * 1.25], [14.0, Math.PI], [8.4, Math.PI * 0.6]] as const) {
      const r = towerRadius((y - 1.2) / 15.2);
      kit.frame(Math.cos(a) * r, y, Math.sin(a) * r, Math.PI / 2 - a, () => {
        kit.cylinder(STONE, [0, 0, 0], 0.5, 0.5, 0.3, 12, [Math.PI / 2, 0, 0]);
        kit.cylinder(0xffe3a0, [0, 0, 0.06], 0.34, 0.34, 0.3, 12, [Math.PI / 2, 0, 0], GLOW);
      });
    }
    kit.box(IRON, [-2.2, 3.4, -2.3], [0.1, 0.1, 0.1]);
  });
}

/** 먼 실루엣. 앞쪽 인덱스가 등대고, 뒤쪽은 근경이 꺼졌을 때만 그리는 지붕과 부두 선이다. */
export function createSkylineGeometry(): { readonly geometry: BufferGeometry; readonly towerCount: number } {
  const kit = createPaintKit();
  kit.frame(LIGHTHOUSE.x, LIGHTHOUSE.y, LIGHTHOUSE.z, 0, () => drawTower(kit));
  const towerCount = kit.indexCount();
  for (const h of HOUSES) {
    kit.box(h.tint, [h.x, QUAY_Y + h.wall / 2, h.z], [h.width, h.wall, h.depth]);
    kit.cylinder(h.roof, [h.x, QUAY_Y + h.wall + 1.0, h.z], 0.1, h.depth * 0.78, 2.4, 4, [0, Math.PI / 4, 0]);
  }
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
        fragColor = vec4(vec3(1.0, 0.74, 0.27) * (0.95 + 0.35 * vUv.y), a);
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
