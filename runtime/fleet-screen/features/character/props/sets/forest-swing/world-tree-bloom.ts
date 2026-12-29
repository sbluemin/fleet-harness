import { BufferAttribute, BufferGeometry, CylinderGeometry, Group, Mesh, RingGeometry } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

const LEAVES = 20;
const PERIOD = 9;
const TAU = Math.PI * 2;

/** 세계수의 고리: 뿌리 고리에서 빛의 장막이 오르고, 나무에서 난 잎이 나선을 그리며 고리로 내려앉는다. */
const bloom: PropSignature = (kit) => {
  const node = new Group();

  const leafMaterial = kit.material({
    period: PERIOD,
    glow: true,
    fragment: `vec4 effect(vec2 uv, vec3 p, float clock) {
      vec2 q = uv * 2. - 1.;
      float body = .62 * sqrt(max(0., 1. - q.y * q.y)) * (.8 - .2 * q.y);
      float alpha = smoothstep(.1, -.05, abs(q.x) - body);
      float vein = smoothstep(.12, .02, abs(q.x));
      float around = .5 + .5 * sin(atan(p.z, p.x) * 3. + clock);
      vec3 tint = mix(vec3(.42, .95, .78), mix(vec3(1., .84, .38), vec3(1., .72, .82), step(.62, around)), step(.34, around));
      return vec4(mix(tint, vec3(1.), .6 * vein), alpha * smoothstep(-.12, -.02, p.y) * smoothstep(.7, .58, p.y));
    }`,
  });
  const corners = new BufferAttribute(new Float32Array(LEAVES * 12), 3);
  const uv = new Float32Array(LEAVES * 8);
  const index: number[] = [];
  for (let i = 0; i < LEAVES; i += 1) {
    uv.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8);
    index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  }
  const leaves = new BufferGeometry();
  leaves.setAttribute("position", corners);
  leaves.setAttribute("uv", new BufferAttribute(uv, 2));
  leaves.setIndex(index);
  const swarm = new Mesh(leaves, leafMaterial);
  swarm.frustumCulled = false;

  const veilGeometry = new CylinderGeometry(0.56, 0.47, 0.58, 40, 1, true).translate(0, 0.23, 0);
  const veil = new Mesh(veilGeometry, kit.material({
    period: PERIOD,
    fragment: `vec4 effect(vec2 uv, vec3 p, float clock) {
      float turn = uv.x * 6.2831853;
      float rays = .5 + .5 * sin(turn * 7. + clock) * sin(turn * 4. - clock * 2.);
      // Multisampling can push uv.y past 1 at the rim. A negative base gives NaN, which night bloom spreads over the whole screen.
      float rise = pow(max(0., 1. - uv.y), 1.6);
      vec3 tint = mix(vec3(.5, .97, .82), vec3(1., .93, .66), rays);
      return vec4(tint, rise * (.1 + .42 * rays * rays));
    }`,
  }));

  const crownGeometry = new RingGeometry(0.44, 0.64, 48).rotateX(-Math.PI / 2).translate(0, -0.05, 0);
  const crown = new Mesh(crownGeometry, kit.material({
    period: PERIOD,
    glow: true,
    fragment: `vec4 effect(vec2 uv, vec3 p, float clock) {
      float r = length(p.xz);
      float turn = atan(p.z, p.x);
      float line = smoothstep(.022, 0., abs(r - .55 - .018 * sin(turn * 8. + clock * 2.)));
      float runner = pow(.5 + .5 * cos(turn * 3. - clock * 2.), 6.);
      vec3 tint = mix(vec3(1., .88, .5), vec3(1.), runner);
      return vec4(tint, line * (.35 + .65 * runner) + .16 * smoothstep(.1, 0., abs(r - .54)));
    }`,
  }));
  node.add(veil, crown, swarm);

  return {
    node,
    reach: 0.78,
    update({ phase }) {
      const turn = phase(PERIOD) / TAU;
      for (let i = 0; i < LEAVES; i += 1) {
        const seed = (i * 0.618034) % 1;
        const t = (((turn * (i % 3 === 0 ? 2 : 1) + seed) % 1) + 1) % 1;
        const angle = TAU * (seed * 5 + t * 1.5);
        // 나무 꼭대기에서 퍼지며 내려와 고리의 둘레에 닿는다.
        const r = 0.12 + 0.46 * Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.5);
        const x = Math.cos(angle) * r;
        const z = Math.sin(angle) * r;
        const y = 0.68 - 0.76 * t + 0.03 * Math.sin(t * TAU * 3 + i);
        const size = 0.034 + 0.018 * ((i * 0.37) % 1);
        const spin = TAU * (t * 3 + seed);
        const ax = Math.cos(spin) * size;
        const ay = Math.sin(spin) * size;
        const flat = 0.45 + 0.55 * Math.abs(Math.cos(spin * 0.5));
        const side = [-Math.sin(angle), Math.cos(angle)] as const;
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([u, v], k) => {
          const along = u! * ax * flat - v! * ay * 1.5;
          const up = u! * ay * flat + v! * ax * 1.5;
          corners.setXYZ(i * 4 + k, x + side[0] * along, y + up, z + side[1] * along);
        });
      }
      corners.needsUpdate = true;
    },
    dispose() {
      leaves.dispose();
      veilGeometry.dispose();
      crownGeometry.dispose();
    },
  };
};

export default bloom;
