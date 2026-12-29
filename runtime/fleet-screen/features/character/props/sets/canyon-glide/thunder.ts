/** 천둥새의 날개 사이로 튀는 번개와, 등 뒤에서 도는 전기 고리. */
import { Group, Mesh, PlaneGeometry, type BufferGeometry } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

const BOLT = `
float jag(float x, float seed) {
  float i = floor(x), f = fract(x);
  float a = fract(sin((i + seed) * 91.17) * 4375.5), b = fract(sin((i + 1. + seed) * 91.17) * 4375.5);
  return mix(a, b, f) - .5;
}
vec4 effect(vec2 uv, vec3 p, float clock) {
  float beat = floor(clock / 6.2832 * 12.);
  float lit = step(.38, fract(sin(beat * 12.9 + 3.) * 437.5));
  float taper = sin(uv.x * 3.1416);
  float y = uv.y - .5 - jag(uv.x * 7., beat * 7.) * .62 * taper;
  float core = 1. - smoothstep(.018, .05, abs(y));
  float halo = 1. - smoothstep(.02, .2, abs(y));
  vec3 rgb = mix(vec3(.45, .55, 1.), vec3(1., .98, .86), core);
  return vec4(rgb, max(core, halo * .42) * taper * lit);
}`;

const RING = `
vec4 effect(vec2 uv, vec3 p, float clock) {
  vec2 q = uv * 2. - 1.;
  float r = length(q), a = atan(q.y, q.x);
  float edge = .84 + .035 * sin(a * 9. + clock * 2.) + .02 * sin(a * 17. - clock * 3.);
  float line = 1. - smoothstep(.015, .06, abs(r - edge));
  float halo = 1. - smoothstep(.02, .16, abs(r - edge));
  float run = .45 + .55 * pow(.5 + .5 * sin(a * 2. - clock * 2.), 2.);
  vec3 tint = .55 + .45 * cos(a + clock + vec3(0., 2.1, 4.2));
  vec3 rgb = mix(tint, vec3(1., .97, .85), line * run);
  return vec4(rgb, max(line, halo * .4) * run);
}`;

const thunder: PropSignature = (kit) => {
  const node = new Group();
  const shapes: BufferGeometry[] = [];
  const add = (shape: BufferGeometry, fragment: string, period: number): Mesh => {
    shapes.push(shape);
    const mesh = new Mesh(shape, kit.material({ fragment, period, glow: true }));
    node.add(mesh);
    return mesh;
  };
  const ring = add(new PlaneGeometry(0.78, 0.78), RING, 3.6);
  ring.position.set(0, 0.08, -0.12);
  // 양 날개 위와 아래. 주기가 달라 번갈아 튄다.
  ([[-0.2, 0.17, 0.12, 0.5, 2.4], [0.2, 0.17, 0.12, -0.5, 3.1], [0, -0.2, 0.13, 0.08, 1.9]] as const).forEach(([x, y, z, tilt, period]) => {
    const bolt = add(new PlaneGeometry(0.4, 0.2), BOLT, period);
    bolt.position.set(x, y, z);
    bolt.rotation.z = tilt;
  });
  return {
    node,
    reach: 0.52,
    dispose() {
      for (const shape of shapes) shape.dispose();
    },
  };
};

export default thunder;
