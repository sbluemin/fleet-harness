import { Mesh, PlaneGeometry } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

/** 날개 뒤에서 네 갈래 별 여섯 개가 고리를 따라 돈다. */
const signature: PropSignature = (kit) => {
  const node = new Mesh(new PlaneGeometry(1, 1), kit.material({
    period: 4,
    glow: true,
    fragment: /* glsl */ `
      vec4 effect(vec2 uv, vec3 p, float clock) {
        float r = length(p.xy);
        if (r < .23 || r > .49) return vec4(0.);
        float pulse = .5 + .5 * cos(clock);
        float radius = .35 + .025 * pulse;
        float arc = mod(atan(p.y, p.x) + .523599, 1.047198) - .523599;
        vec2 q = abs(vec2(r * sin(arc), r * cos(arc) - radius));
        float shape = q.x + q.y * .7 + 100. * q.x * q.y;
        float star = 1. - smoothstep(.034, .062 + .014 * pulse, shape);
        float ring = 1. - smoothstep(.003, .017, abs(r - radius));
        float veil = 1. - smoothstep(.0, .115, abs(r - radius));
        vec3 tint = mix(vec3(.596, .871, 1.), vec3(1., .773, .329), ring);
        return vec4(mix(tint, vec3(1.), star), max(star, .65 * ring + .24 * veil));
      }`,
  }));
  node.position.set(0, 0.04, -0.17);
  return {
    node,
    reach: 0.75,
    update(frame) {
      node.rotation.z = frame.phase(12);
    },
    dispose() {
      node.geometry.dispose();
    },
  };
};

export default signature;
