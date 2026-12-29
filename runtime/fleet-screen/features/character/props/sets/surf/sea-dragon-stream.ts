import { CatmullRomCurve3, Group, Mesh, OctahedronGeometry, TubeGeometry, Vector3 } from "three";
import type { PropSignature } from "../../../../the-world/client/props/contract.js";

/** 용의 몸을 따라 거꾸로 도는 두 물줄기와 물방울. 얼굴 앞은 비우고 발치와 머리 위로 감긴다. */
const seaDragonStream: PropSignature = (kit) => {
  const node = new Group();
  const water = kit.material({
    period: 4,
    glow: true,
    fragment: `
      vec4 effect(vec2 uv, vec3 p, float clock) {
        float run = uv.x * 25.1327;
        float strand = 0.5 + 0.5 * sin(run - clock * 3.0 + sin(uv.y * 6.2832) * 1.4);
        float fine = 0.5 + 0.5 * sin(run * 2.0 - clock * 5.0 + uv.y * 12.5664);
        float foam = smoothstep(0.62, 0.95, strand * 0.65 + fine * 0.35);
        float ends = smoothstep(0.0, 0.14, uv.x) * smoothstep(1.0, 0.82, uv.x);
        vec3 color = mix(vec3(0.05, 0.62, 0.80), vec3(0.36, 0.95, 0.93), strand);
        return vec4(mix(color, vec3(0.96, 1.0, 1.0), foam), ends * (0.46 + 0.44 * foam));
      }`,
  });
  const streams = [0, 1].map((k) => {
    const points: Vector3[] = [];
    for (let i = 0; i <= 30; i += 1) {
      const t = i / 30;
      // 가운데 높이는 등 뒤에서 빠르게 지나가 얼굴을 가리지 않는다.
      const rise = t < 0.42 ? t * 0.3 : t < 0.62 ? 0.126 + (t - 0.42) * 3.7 : 0.866 + (t - 0.62) * 0.35;
      const angle = Math.PI * (1 + (t - 0.52) * 3.6) + k * 0.35;
      const radius = 0.9 + 0.05 * Math.sin(t * 9 + k * 2);
      points.push(new Vector3(Math.sin(angle) * radius, -1.32 + rise * 1.5 + k * 0.05, Math.cos(angle) * radius));
    }
    const mesh = new Mesh(new TubeGeometry(new CatmullRomCurve3(points), 96, 0.034 - k * 0.012, 6), water);
    node.add(mesh);
    return mesh;
  });
  const bead = new OctahedronGeometry(0.034, 1);
  const beads = Array.from({ length: 14 }, (_, i) => {
    const mesh = new Mesh(bead, water);
    node.add(mesh);
    return { mesh, at: (i / 14) * Math.PI * 2, low: i % 2 === 0 };
  });
  return {
    node,
    reach: 1.72,
    update(frame) {
      const turn = frame.phase(8);
      const bob = frame.phase(4);
      for (const { mesh, at, low } of beads) {
        const angle = at + (low ? -turn : turn);
        const radius = low ? 1.0 : 0.84;
        mesh.position.set(Math.sin(angle) * radius, (low ? -1.22 : 0.12) + 0.07 * Math.sin(bob + at * 3), Math.cos(angle) * radius);
        mesh.scale.setScalar(0.75 + 0.35 * Math.sin(bob * 2 + at * 5));
      }
      streams[0]!.position.y = 0.02 * Math.sin(bob);
      streams[1]!.position.y = -0.02 * Math.sin(bob);
    },
    dispose() {
      for (const mesh of streams) mesh.geometry.dispose();
      bead.dispose();
    },
  };
};

export default seaDragonStream;
