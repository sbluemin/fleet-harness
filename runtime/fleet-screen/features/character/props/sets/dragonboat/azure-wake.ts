import { BufferGeometry, Float32BufferAttribute, Group, Mesh, PlaneGeometry } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

// 청룡이 지나온 자리에 남는 물빛 꼬리. 모델과 같은 나선을 따라 돌며, 발밑에는 물결이 퍼진다.
const TURN = Math.PI * 2;
const TAIL = -1.05 * Math.PI;

function ribbon(from: number, sweep: number, radius: number, y0: number, y1: number, width: number): BufferGeometry {
  const steps = 72;
  const points: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const a = from + sweep * t;
    const y = y0 + (y1 - y0) * t + 0.05 * Math.sin(t * 16);
    const w = width * Math.sin(Math.PI * Math.min(1, 0.08 + t * 0.92)) ** 0.6;
    for (const side of [-1, 1]) {
      const r = radius + side * w * 0.35;
      points.push(r * Math.sin(a), y + side * w * 0.5, r * Math.cos(a));
      uvs.push(t, (side + 1) / 2);
    }
    if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  return geometry;
}

const hex = (color: number) => [color >> 16 & 255, color >> 8 & 255, color & 255].map((c) => (c / 255).toFixed(3)).join(",");

const azureWake: PropSignature = (kit) => {
  const node = new Group();
  node.position.set(0.96, 0.06, -0.1);
  const [base, gleam] = kit.colors.map(hex);
  const water = kit.material({
    period: 3,
    glow: true,
    fragment: `
      vec4 effect(vec2 uv, vec3 p, float clock) {
        float edge = 1. - abs(uv.y * 2. - 1.);
        float flow = .5 + .5 * sin(uv.x * 25.13 + clock + sin(uv.y * 5. + clock) * .9);
        float strand = smoothstep(.62, 1., sin(uv.y * 15. + uv.x * 18.85 + clock * 2.) * .5 + .5);
        float fade = smoothstep(0., .10, uv.x) * (1. - smoothstep(.42, 1., uv.x));
        float body = smoothstep(0., .55, edge) * (.30 + .30 * flow) + strand * .45 * edge;
        return vec4(mix(vec3(${base}), vec3(${gleam}), clamp(flow * .55 + strand, 0., 1.)), body * fade);
      }`,
  });
  const pool = kit.material({
    period: 4,
    fragment: `
      vec4 effect(vec2 uv, vec3 p, float clock) {
        float r = length(uv * 2. - 1.);
        float wave = clock / 6.2831853;
        float rings = 0.;
        for (int i = 0; i < 3; i++) {
          float q = fract(wave + float(i) / 3.);
          rings += smoothstep(.055, 0., abs(r - .22 - q * .74)) * (1. - q) * smoothstep(0., .2, q);
        }
        float sheen = .18 * smoothstep(1., .2, r);
        return vec4(mix(vec3(${base}), vec3(${gleam}), min(1., rings)), min(.85, rings * .9 + sheen));
      }`,
  });
  // 꼬리 끝에서 뒤로 이어지는 큰 물줄기와, 반대편에서 엇갈리는 가는 물줄기.
  const wide = ribbon(TAIL, -TURN * 0.62, 0.92, -0.3, 0.42, 0.34);
  const slim = ribbon(TAIL + 0.5, -TURN * 0.8, 0.8, -0.5, 0.05, 0.16);
  const disc = new PlaneGeometry(2.1, 2.1);
  disc.rotateX(-Math.PI / 2);
  const floor = new Mesh(disc, pool);
  floor.position.y = -0.46;
  const inner = new Mesh(slim, water);
  node.add(new Mesh(wide, water), inner, floor);
  return {
    node,
    reach: 2.1,
    update({ phase }) {
      inner.rotation.y = -phase(6);
      floor.rotation.y = -phase(12);
    },
    dispose() {
      wide.dispose();
      slim.dispose();
      disc.dispose();
    },
  };
};

export default azureWake;
