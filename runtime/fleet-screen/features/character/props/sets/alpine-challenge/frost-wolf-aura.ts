import { CylinderGeometry, Group, Mesh, PlaneGeometry } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

/** 발밑에 피었다 지는 얼음꽃과 머리 위에서 관처럼 도는 오로라 두 겹. 얼굴은 가리지 않는다. */
const signature: PropSignature = (kit) => {
  const node = new Group();
  const flower = new Mesh(
    new PlaneGeometry(0.92, 0.92).rotateX(-Math.PI / 2),
    kit.material({
      period: 6,
      glow: true,
      fragment: /* glsl */ `
        vec4 effect(vec2 uv, vec3 p, float clock) {
          vec2 q = uv * 2.0 - 1.0;
          float r = length(q);
          float a = atan(q.y, q.x) + sin(clock) * 0.35;
          float petal = abs(cos(a * 3.0));
          float bloom = 0.62 + 0.24 * sin(clock);
          float edge = bloom * (0.42 + 0.58 * petal);
          float body = 1.0 - smoothstep(edge - 0.12, edge, r);
          float rib = (1.0 - smoothstep(0.0, 0.10, 1.0 - petal)) * body;
          float rim = smoothstep(edge - 0.22, edge - 0.04, r) * body;
          vec3 ice = mix(vec3(0.36, 0.93, 0.95), vec3(0.98, 0.62, 0.93), smoothstep(0.15, 0.85, r));
          return vec4(mix(ice, vec3(0.94, 1.0, 1.0), rib * 0.7), (body * 0.26 + rib * 0.5 + rim * 0.55) * (1.0 - r * 0.35));
        }`,
    }),
  );
  flower.position.y = -0.185;
  node.add(flower);

  const ribbon = kit.material({
    period: 4.5,
    glow: true,
    fragment: /* glsl */ `
      vec4 effect(vec2 uv, vec3 p, float clock) {
        float wave = 0.5 + 0.16 * sin(uv.x * 12.566 + clock) + 0.08 * sin(uv.x * 25.133 - clock * 2.0);
        float d = uv.y - wave;
        float curtain = smoothstep(-0.05, 0.03, d) * (1.0 - smoothstep(0.03, 0.46, d));
        float fold = 0.62 + 0.38 * sin(uv.x * 50.265 + clock * 2.0);
        float ends = smoothstep(0.0, 0.22, uv.x) * (1.0 - smoothstep(0.78, 1.0, uv.x));
        vec3 hue = mix(vec3(0.33, 1.0, 0.80), vec3(0.48, 0.62, 1.0), uv.x);
        hue = mix(hue, vec3(1.0, 0.55, 0.92), smoothstep(0.08, 0.42, d));
        return vec4(hue, curtain * fold * ends * 0.85);
      }`,
  });
  const bands = [0.25, 0.32].map((radius, i) => {
    const band = new Mesh(new CylinderGeometry(radius * 1.08, radius, 0.22, 40, 1, true, 0, Math.PI * 1.25), ribbon);
    band.position.y = i === 0 ? 0.33 : 0.4;
    band.rotation.x = i === 0 ? 0.14 : -0.18;
    node.add(band);
    return band;
  });

  return {
    node,
    reach: 0.6,
    update(frame) {
      bands[0]!.rotation.y = frame.phase(7.5);
      bands[1]!.rotation.y = Math.PI - frame.phase(11);
    },
    dispose() {
      flower.geometry.dispose();
      for (const band of bands) band.geometry.dispose();
    },
  };
};

export default signature;
