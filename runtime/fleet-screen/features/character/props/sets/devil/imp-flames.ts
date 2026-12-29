import { Mesh, PlaneGeometry } from "three";
import type { PropSignature } from "../../contract.js";

/** 꼬리 끝의 하트를 따라 불꽃 세 송이가 차례로 피어오른다. */
const signature: PropSignature = (kit) => {
  const node = new Mesh(new PlaneGeometry(0.36, 0.36), kit.material({
    period: 3,
    glow: true,
    fragment: /* glsl */ `
      vec4 effect(vec2 uv, vec3 p, float clock) {
        float fire = 0.;
        for (int i = 0; i < 3; ++i) {
          float a = clock + float(i) * 2.094395;
          vec2 q = p.xy - vec2(.107 * cos(a), .093 * sin(a));
          q.y /= 1.35 + .27 * sin(3. * a + clock);
          q.x += q.y * (.32 * sin(2. * a) + .2);
          float taper = smoothstep(-.012, .042, q.y);
          float d = length(vec2(q.x * (1. + 2. * taper), q.y * (1. - .3 * taper)));
          fire = max(fire, 1. - smoothstep(.006, .039, d));
        }
        return vec4(mix(vec3(1., .14, .19), vec3(1., .83, .32), fire), fire);
      }`,
  }));
  node.position.set(-0.313, -0.087, 0.09);
  return {
    node,
    reach: 0.58,
    dispose() {
      node.geometry.dispose();
    },
  };
};

export default signature;
