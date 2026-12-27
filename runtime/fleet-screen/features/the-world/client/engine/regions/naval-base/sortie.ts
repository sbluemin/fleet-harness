import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial, Vector3 } from "three";
import { makeDeckJet } from "./fleet/mount.js";
import { deckY, flagship } from "./watch.js";

const runway = 92;
const samples = 36;
const up = new Vector3(0, 1, 0);

// 사출 후 북쪽으로 선회. 이륙 순간의 속도와 선회 반경을 유지하며 기체와 항적이 같은 곡선을 쓴다.
function sample(t: number, lane: number, out: Vector3) {
  const distance = t < 4 ? runway * (t / 4) ** 2 : runway + (t - 4) * runway / 2;
  const climb = Math.max(0, distance - runway);
  const r = 105 + lane * 22;
  const turn = Math.min(Math.PI * 0.85, climb / r);
  const exit = climb - turn * r;
  out.set(
    flagship.x + 7 + Math.min(distance, runway) + r * Math.sin(turn) + exit * Math.cos(turn),
    deckY + 0.42 * (climb - 36 * (1 - Math.exp(-climb / 36))),
    flagship.z + 4 - r * (1 - Math.cos(turn)) - exit * Math.sin(turn),
  );
  return turn;
}

export function createSortie(parent: Group, fleet: Group) {
  const jets = [makeDeckJet(fleet), makeDeckJet(fleet), makeDeckJet(fleet)];
  const wheels = jets.map(jet => jet.getObjectByName("LandingGear"));
  const trails = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial({
    color: 0xc6edff, transparent: true, opacity: 0.52, depthWrite: false,
  }), samples * 2 * jets.length);
  const root = new Group();
  root.add(...jets, trails);
  trails.frustumCulled = false;
  parent.add(root);
  const a = new Vector3();
  const b = new Vector3();
  const matrix = new Matrix4();
  const side = new Vector3();
  const scale = new Vector3();

  return {
    root,
    update(clock: number, strength: number, power: number) {
      trails.count = 0;
      for (let i = 0; i < jets.length; i++) {
        const jet = jets[i]!;
        const age = (clock + 64 - i * 3.4) % 64;
        jet.visible = i < strength && age < 18;
        if (!jet.visible) continue;
        const t = Math.max(0, age - 1.6);
        const angle = sample(t, i, jet.position);
        const gear = wheels[i];
        if (gear) gear.visible = t < 4.24;
        const bank = Math.min(1, Math.max(0, (t - 4) * 2), Math.max(0, Math.PI * 0.85 - angle) * 3);
        jet.rotation.set(-0.58 * bank, angle, 0.4 * (1 - Math.exp(-Math.max(0, t - 3.65))), "YZX");
        const fade = Math.min(1, age * 2, (18 - age) / 2, power);
        jet.scale.setScalar(fade);
        if (t < 4.2) continue;
        sample(t - 0.13, i, a);
        for (let j = 0; j < samples; j++) {
          const tail = t - 0.13 - (j + 1) * 0.115;
          if (tail < 4) break;
          sample(tail, i, b);
          const width = (0.3 + j * 0.052) * (1 - j / samples) * fade;
          scale.set(width, width, a.distanceTo(b) + 0.03);
          side.subVectors(a, b).cross(up).normalize().multiplyScalar(2.5);
          matrix.identity().lookAt(a, b, up).scale(scale);
          a.lerp(b, 0.5);
          trails.setMatrixAt(trails.count++, matrix.setPosition(a.add(side)));
          trails.setMatrixAt(trails.count++, matrix.setPosition(a.addScaledVector(side, -2)));
          a.copy(b);
        }
      }
      trails.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      // 기체의 메시와 재질은 함선이 소유한다.
      root.removeFromParent();
      trails.dispose();
      trails.geometry.dispose();
      trails.material.dispose();
    },
  };
}
