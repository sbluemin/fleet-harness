import { CylinderGeometry, Group, IcosahedronGeometry, Mesh, RingGeometry } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

/** 태양 고리의 고유 연출: 고리를 감아 오르는 불꽃과, 둘레를 도는 작은 해. */

const ORBIT = 0.5;
const SUN = 0.05;

// 불꽃 결. 각도와 clock을 정수배로만 섞어 한 바퀴가 끊김 없이 이어진다.
const tongues = `
float tongue(float a, float clock) {
  return .5 + .24 * sin(a * 6. - clock * 2.) + .16 * sin(a * 11. + clock * 3.) + .1 * sin(a * 17. - clock * 5.);
}`;

const wreath = `${tongues}
vec4 effect(vec2 uv, vec3 p, float clock) {
  float a = atan(p.z, p.x) + uv.y * 1.1;
  float top = .28 + .72 * tongue(a, clock);
  float body = 1. - smoothstep(top * .45, top, uv.y);
  float core = 1. - smoothstep(0., top * .55, uv.y);
  vec3 hot = mix(vec3(1., .42, .1), vec3(1., .95, .62), core);
  return vec4(hot, body * smoothstep(0., .08, uv.y) * .72);
}`;

const corona = `${tongues}
vec4 effect(vec2 uv, vec3 p, float clock) {
  float r = (length(p.xy) - .37) / .2;
  float a = atan(p.y, p.x);
  float ray = tongue(a + r * .8, clock);
  float glow = (1. - smoothstep(.1 + .8 * ray, .3 + .8 * ray, r)) * smoothstep(0., .12, r);
  vec3 rgb = mix(vec3(1., .86, .42), vec3(1., .38, .14), clamp(r * 1.2, 0., 1.));
  return vec4(rgb, glow * .5);
}`;

const ember = `
vec4 effect(vec2 uv, vec3 p, float clock) {
  float spin = .5 + .5 * sin(atan(p.z, p.x) * 3. + p.y * 60. + clock);
  return vec4(mix(vec3(1., .66, .2), vec3(1., .98, .78), spin), 1.);
}`;

const wake = `
vec4 effect(vec2 uv, vec3 p, float clock) {
  float a = atan(-p.y, p.x);
  float tail = a < 0. ? a + 6.2831853 : a;
  float fade = 1. - smoothstep(0., 2.3, tail);
  float width = 1. - smoothstep(.2 * fade, .95 * fade + .02, abs(length(p.xy) - ${ORBIT}) / .034);
  return vec4(mix(vec3(1., .45, .16), vec3(1., .93, .6), fade), width * fade * .85);
}`;

const sunCorona: PropSignature = (kit) => {
  const node = new Group();
  const shapes = [
    new CylinderGeometry(0.47, 0.4, 0.27, 48, 1, true),
    new RingGeometry(0.37, 0.57, 64, 1),
    new IcosahedronGeometry(SUN, 1),
    new RingGeometry(ORBIT - 0.036, ORBIT + 0.036, 64, 1),
  ] as const;
  const flames = new Mesh(shapes[0], kit.material({ fragment: wreath, period: 4, glow: true }));
  flames.position.y = 0.12;
  const rays = new Mesh(shapes[1], kit.material({ fragment: corona, period: 7, glow: true }));
  rays.rotation.x = -Math.PI / 2;
  rays.position.y = -0.01;

  // 작은 해와 꼬리는 비스듬한 길을 함께 돈다.
  const path = new Group();
  path.rotation.set(0.2, 0, 0.14);
  path.position.y = 0.07;
  const orbit = new Group();
  const sun = new Mesh(shapes[2], kit.material({ fragment: ember, period: 2, glow: true }));
  sun.position.x = ORBIT;
  const tail = new Mesh(shapes[3], kit.material({ fragment: wake, period: 4, glow: true }));
  tail.rotation.x = -Math.PI / 2;
  orbit.add(sun, tail);
  path.add(orbit);
  node.add(rays, flames, path);

  return {
    node,
    reach: 0.6,
    update(frame) {
      orbit.rotation.y = frame.phase(5);
      sun.scale.setScalar(1 + 0.12 * Math.sin(frame.phase(1.6)));
      rays.rotation.z = -frame.phase(14);
    },
    dispose() {
      for (const shape of shapes) shape.dispose();
    },
  };
};

export default sunCorona;
