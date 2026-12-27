import {
  BoxGeometry, CanvasTexture, CylinderGeometry, Group, InstancedMesh,
  Matrix4, Mesh, MeshBasicMaterial, SRGBColorSpace, Vector3,
} from "three";
import { makeDeckJet } from "./fleet/mount.js";
import { deckY, flagship } from "./watch.js";

const runway = 92;
const samples = 76;
const heading = Math.PI + 0.57;
const up = new Vector3(0, 1, 0);

// 사출 후 북쪽으로 선회. 이륙 순간의 속도와 선회 반경을 유지하며 기체와 항적이 같은 곡선을 쓴다.
function sample(t: number, lane: number, out: Vector3) {
  const distance = t < 4 ? runway * (t / 4) ** 2 : runway + (t - 4) * runway / 2;
  const climb = Math.max(0, distance - runway);
  const r = 96 + lane * 9;
  const turn = Math.min(heading, climb / r);
  const exit = climb - turn * r;
  out.set(
    flagship.x + 7 + Math.min(distance, runway) + r * Math.sin(turn) + exit * Math.cos(turn),
    deckY + (105 + lane * 10) * (1 - Math.exp(-((climb / 202) ** 2))),
    flagship.z + 4 - r * (1 - Math.cos(turn)) - exit * Math.sin(turn),
  );
  return turn;
}

export function createSortie(parent: Group, fleet: Group) {
  const jets = [makeDeckJet(fleet), makeDeckJet(fleet), makeDeckJet(fleet)];
  const wheels = jets.map(jet => jet.getObjectByName("LandingGear"));
  // 노즐부터 꼬리까지 푸르게 사라지는 분사광. 낮에는 흰 원판으로 번지지 않게 한다.
  const strip = document.createElement("canvas");
  strip.width = 2;
  strip.height = 64;
  const ctx = strip.getContext("2d")!;
  const heat = ctx.createLinearGradient(0, 0, 0, 64);
  heat.addColorStop(0, "#e2fbff");
  heat.addColorStop(0.28, "#72e6ffed");
  heat.addColorStop(0.67, "#288dfdb0");
  heat.addColorStop(1, "#397aff00");
  ctx.fillStyle = heat;
  ctx.fillRect(0, 0, 2, 64);
  const texture = new CanvasTexture(strip);
  texture.colorSpace = SRGBColorSpace;
  const core = new CylinderGeometry(0.36, 0.02, 1, 12, 1, true);
  core.rotateZ(-Math.PI / 2);
  core.translate(-0.5, 0, 0);
  const flame = new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false });
  const plumes = jets.map(jet => {
    const plume = new Mesh(core, flame);
    plume.position.set(-5.72, 1.64, 0);
    jet.add(plume);
    return plume;
  });
  const trails = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial({
    color: 0xc6edff, transparent: true, opacity: 0.52, depthWrite: false,
  }), samples * 2 * jets.length);
  const root = new Group();
  root.visible = false;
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
    update(clock: number, strength: number, power: number, night: number) {
      flame.color.setScalar(1.15 + night * 3.2);
      trails.count = 0;
      trails.material.opacity = 0.83 - night * 0.31;
      trails.material.color.setRGB(0.6 + night * 0.15, 0.9, 1.35);
      for (let i = 0; i < jets.length; i++) {
        const jet = jets[i]!;
        const age = (clock + 64 - i * 3.4) % 64;
        jet.visible = i < strength && age < 26;
        if (!jet.visible) continue;
        const t = Math.max(0, age - 1.6);
        const angle = sample(t, i, jet.position);
        const gear = wheels[i];
        if (gear) gear.visible = t < 4.24;
        const bank = Math.min(1, Math.max(0, (t - 4) * 2), Math.max(0, heading - angle) * 3);
        const rise = Math.max(0, (t - 4) * runway / 404);
        const pitch = Math.atan((105 + i * 10) / 101 * rise * Math.exp(-rise * rise));
        jet.rotation.set(-0.58 * bank, angle, pitch, "YZX");
        const burn = Math.min(1, t * 1.8, Math.max(0.14, 6 - t));
        plumes[i]!.scale.x = 1.3 + burn * (2.8 + 0.22 * Math.sin(t * 22));
        const fade = Math.min(1, age * 2, (26 - age) / 2, power);
        jet.scale.setScalar(fade);
        if (t < 4.2) continue;
        sample(t - 0.13, i, a);
        for (let j = 0; j < samples; j++) {
          const tail = t - 0.13 - (j + 1) * 0.08;
          if (tail < 4) break;
          sample(tail, i, b);
          const length = samples - night * 20;
          if (j >= length) break;
          const width = (0.42 + j * 0.032) * (1 - j / length) * (1.85 - 0.85 * night) * fade;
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
      core.dispose();
      flame.dispose();
      texture.dispose();
      trails.dispose();
      trails.geometry.dispose();
      trails.material.dispose();
    },
  };
}
