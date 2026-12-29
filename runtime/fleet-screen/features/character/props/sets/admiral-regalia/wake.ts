import { Group, Mesh, RingGeometry } from "three";
import type { PropSignature } from "../../contract.js";

const wake: PropSignature = kit => {
  const node = new Group();
  node.position.set(-.21, -.2, .07);
  const segments = 48;
  const rings = 3;
  const water = new RingGeometry(.22, .47, segments, rings);
  const uv = water.getAttribute("uv");
  const position = water.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const u = (i % (segments + 1)) / segments;
    uv.setXY(i, u, Math.floor(i / (segments + 1)) / rings);
    position.setZ(i, .024 * Math.sin(4 * Math.PI * u));
  }
  water.rotateX(-Math.PI / 2);
  const foam = new Mesh(water, kit.material({
    period: 3, glow: true,
    fragment: `vec4 effect(vec2 uv, vec3 p, float clock) {
      float t = uv.x * 6.2831853;
      float wave = .08 * sin(t * 3. - clock);
      float d = abs(uv.y - .51 - wave);
      float strand = min(abs(d - .22), abs(d - .06));
      float ripple = .5 + .5 * cos(t * 2. - clock + d * 6.);
      float white = 1. - smoothstep(.0, .085, strand);
      vec3 color = mix(vec3(.02, .58, .83), vec3(.5, 1., 1.), white);
      color = mix(color, vec3(1., .9, .38), smoothstep(.64, .88, uv.y) * white);
      return vec4(color, (white * .76 + .23) * (.4 + .6 * ripple));
    }`,
  }));
  foam.scale.z = .54;
  foam.rotation.y = -.29;
  node.add(foam);
  return { node, reach: .7, dispose: () => water.dispose() };
};

export default wake;
