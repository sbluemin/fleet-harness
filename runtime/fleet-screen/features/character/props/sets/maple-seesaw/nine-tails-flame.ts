import { BufferGeometry, DynamicDrawUsage, Float32BufferAttribute, Mesh } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

const TAILS = 9;
const SEGMENTS = 12;
const LENGTH = 1.16;
const ROOT_Y = -0.12;
/** 여우불 하나는 서로 엇갈린 마름모 두 장이다. */
const ORB_QUADS = 2;

/**
 * 모델의 꼬리 뒤로 불빛 꼬리 아홉 개가 차례로 물결치고, 꼬리마다 끝에 여우불이 하나씩 맴돈다.
 * 한 번에 그리도록 모두 한 형상에 담는다. 꼬리의 uv.y는 0~1, 여우불의 uv.y는 2~3이다.
 */
const nineTailsFlame: PropSignature = (kit) => {
  const strip = (SEGMENTS + 1) * 2;
  const vertices = TAILS * (strip + ORB_QUADS * 4);
  const uv: number[] = [];
  const index: number[] = [];
  for (let tail = 0; tail < TAILS; tail += 1) {
    const first = tail * strip;
    for (let i = 0; i <= SEGMENTS; i += 1) {
      uv.push(0, i / SEGMENTS, 1, i / SEGMENTS);
      if (i < SEGMENTS) {
        const a = first + i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  }
  for (let quad = 0; quad < TAILS * ORB_QUADS; quad += 1) {
    const a = TAILS * strip + quad * 4;
    uv.push(0, 2, 1, 2, 1, 3, 0, 3);
    index.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }
  const geometry = new BufferGeometry();
  const position = new Float32BufferAttribute(new Float32Array(vertices * 3), 3);
  position.setUsage(DynamicDrawUsage);
  geometry.setAttribute("position", position);
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  const material = kit.material({
    period: 3.2,
    glow: true,
    fragment: `
      vec4 effect(vec2 uv, vec3 p, float clock) {
        vec3 deep = vec3(1., .2, .12), flame = vec3(1., .54, .13), light = vec3(1., .95, .74);
        if (uv.y > 1.5) {
          vec2 q = vec2(uv.x, uv.y - 2.) * 2. - 1.;
          float w = .62 * smoothstep(1., -.4, q.y) * sqrt(max(0., 1. - pow(max(0., -q.y - .2) / .8, 2.)));
          float body = smoothstep(.14, -.12, abs(q.x) - w);
          float core = smoothstep(.55, 0., length(q + vec2(0., .38)));
          return vec4(mix(flame, light, core), body * .95);
        }
        float across = abs(uv.x * 2. - 1.);
        float edge = smoothstep(1., .25, across);
        float flow = .5 + .5 * sin(uv.y * 17. - clock * 2. + across * 2.6);
        vec3 tint = mix(deep, flame, smoothstep(.05, .55, uv.y));
        tint = mix(tint, light, smoothstep(.55, 1., uv.y) * .75 + flow * .22);
        float alpha = edge * (.5 + .4 * flow) * smoothstep(0., .22, uv.y) * smoothstep(1., .78, uv.y);
        return vec4(tint, alpha);
      }`,
  });
  const node = new Mesh(geometry, material);
  node.frustumCulled = false;

  const pose = (tail: number, wave: number, orbit: number) => {
    const side = tail - (TAILS - 1) / 2;
    const beat = wave + tail * 0.7;
    let x = 0, y = ROOT_Y;
    let angle = side * 0.36;
    const base = -0.2 - Math.abs(side) * 0.006;
    let z = base;
    const reach = LENGTH * (1 - Math.abs(side) * 0.018);
    for (let i = 0; i <= SEGMENTS; i += 1) {
      const t = i / SEGMENTS;
      const bend = side * 0.36 + side * 0.055 * Math.sin(t * Math.PI) + Math.sin(beat - t * 3.4) * 0.34 * t;
      angle = bend;
      const wide = 0.13 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.88)) ** 0.8;
      const at = tail * (SEGMENTS + 1) * 2 + i * 2;
      const nx = Math.cos(angle) * wide, ny = -Math.sin(angle) * wide;
      position.setXYZ(at, x - nx, y - ny, z);
      position.setXYZ(at + 1, x + nx, y + ny, z);
      x += Math.sin(angle) * reach / SEGMENTS;
      y += Math.cos(angle) * reach / SEGMENTS;
      // 모델 꼬리의 불룩한 뒷면 바깥을 감싸고 지나가야 뒤에서도 보인다.
      z = base - 0.25 * Math.sin(Math.PI * Math.min(1, t * 1.05 + 0.08)) - 0.03 * Math.cos(beat - t * 2);
    }
    // 여우불은 꼬리 끝에서 작은 원을 그린다.
    const cx = x + Math.cos(orbit + tail * 1.4) * 0.035;
    const cy = y + 0.045 + Math.sin(orbit + tail * 1.4) * 0.035;
    const size = 0.062 + 0.012 * Math.sin(orbit * 2 + tail);
    for (let quad = 0; quad < ORB_QUADS; quad += 1) {
      const at = TAILS * (SEGMENTS + 1) * 2 + (tail * ORB_QUADS + quad) * 4;
      const dx = quad ? 0 : size, dz = quad ? size : 0;
      position.setXYZ(at, cx - dx, cy - size, z - dz);
      position.setXYZ(at + 1, cx + dx, cy - size, z + dz);
      position.setXYZ(at + 2, cx + dx, cy + size * 1.5, z + dz);
      position.setXYZ(at + 3, cx - dx, cy + size * 1.5, z - dz);
    }
  };

  return {
    node,
    reach: 1.4,
    update({ phase }) {
      const wave = phase(3.2), orbit = phase(4.8);
      for (let tail = 0; tail < TAILS; tail += 1) pose(tail, wave, orbit);
      position.needsUpdate = true;
    },
    dispose: () => geometry.dispose(),
  };
};

export default nineTailsFlame;
