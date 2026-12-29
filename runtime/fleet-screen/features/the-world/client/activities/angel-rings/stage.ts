import {
  CanvasTexture, Color, Group, IcosahedronGeometry, InstancedMesh, MeshStandardMaterial,
  Object3D, Sprite, SpriteMaterial, SRGBColorSpace,
} from "three";
import type { WorldActivityEngineContext } from "../activity-contract.js";
import { PLAZA } from "../../engine/plaza-layout.js";
import { createAngelRings } from "../../engine/angel-ring.js";
import { ANGEL_RINGS_ID, SKY, type RingFlight } from "./course.js";

/** 한가운데를 가리지 않도록 통과 직전 사라지는 음표와 순서 표시. */
function marker() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d")!;
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  let last = "";
  function paint(label: string, lit: boolean) {
    const key = label + lit;
    if (last === key) return;
    last = key;
    g.clearRect(0, 0, 128, 128);
    g.beginPath();
    g.arc(64, 64, 52, 0, Math.PI * 2);
    g.fillStyle = lit ? "#633515" : "#213653";
    g.fill();
    g.strokeStyle = lit ? "#ffd679" : "#addefa";
    g.lineWidth = 8;
    g.stroke();
    g.fillStyle = "#ffffff";
    g.font = "800 68px system-ui";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, 64, 64);
    map.needsUpdate = true;
  }
  return { sprite, paint, dispose() { sprite.material.dispose(); map.dispose(); } };
}

function aureole() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d")!;
  const light = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  light.addColorStop(0.22, "rgba(255,247,209,0)");
  light.addColorStop(0.57, "rgba(255,226,123,0.26)");
  light.addColorStop(0.67, "rgba(255,250,191,0.94)");
  light.addColorStop(0.74, "rgba(255,211,99,0.42)");
  light.addColorStop(1, "rgba(255,202,59,0)");
  g.fillStyle = light;
  g.fillRect(0, 0, 256, 256);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  return new Sprite(new SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
}

export function createRingStage(ctx: WorldActivityEngineContext) {
  const root = new Group();
  root.name = "activity:angel-rings";
  root.position.set(SKY.x, SKY.y, SKY.z);
  root.visible = false;
  const camera = {
    id: ANGEL_RINGS_ID, fov: 54,
    posX: 0, posY: 0, posZ: 0, lookAtX: 0, lookAtY: 0, lookAtZ: 0,
  };

  // 구름과 길잡이는 도전을 처음 시작할 때만 만든다.
  function createCourse() {
    const wings = createAngelRings(4);
    const rings = wings.mesh;
    rings.visible = true;
    const glow = aureole();
    const marks = [marker(), marker()];
    const cloud = new InstancedMesh(new IcosahedronGeometry(1, 1),
      new MeshStandardMaterial({ flatShading: true, roughness: 1 }), 48);
    cloud.frustumCulled = false;
    root.add(rings, glow, cloud, ...marks.map(mark => mark.sprite));

    const dummy = new Object3D();
    const color = new Color();
    function puff(x: number, y: number, z: number, size: number, tint: number) {
      dummy.position.set(x, y, z);
      dummy.scale.set(size * 1.18, size, size);
      dummy.updateMatrix();
      cloud.setMatrixAt(cloud.count, dummy.matrix);
      cloud.setColorAt(cloud.count++, color.setHex(tint));
    }

    function draw(s: RingFlight) {
      const { passed, tier, seconds, distance } = s;
      rings.count = cloud.count = 0;
      glow.visible = false;
      for (const mark of marks) mark.sprite.visible = false;
      const end = Math.min(s.course.centers.length, passed + 3);
      for (let i = passed; i < end; i++) {
        const current = i === passed;
        const gate = s.gate(i);
        const { x, y, radius, portal } = gate;
        const z = -gate.distance;
        const storm = s.storm(i);
        if (storm) {
          const flash = !s.reduced && Math.sin(seconds * 3 + i) > 0.91;
          for (const side of [-1, 1]) puff(storm.x + side * 1.65, storm.y, -storm.distance, 1.3, 0x423461);
          puff(storm.x, storm.y + 0.3, -storm.distance, 1.84, flash ? 0x9671ca : 0x392854);
          puff(storm.x, storm.y - 0.65, -storm.distance + 0.4, 1.2, 0x281e47);
        }
        if (portal) {
          for (const side of [-1, 1]) {
            for (let j = 0; j < 9; j++) {
              if (j > 0 || side > 0) puff(x + side * j * 2.6, y - 6.9 + Math.sin(j * 1.2), z - (j % 3) * 2, 2.5 + (j % 3) * 0.6, 0xffefdc);
              puff(x + side * (j + 1) * 2.2, y - 8, z + 3, 2.9, 0xcceaff);
            }
          }
        }
        const pair = tier === 2 && current;
        for (let j = 0; j < (pair ? 2 : 1); j++) {
          const target = j === 0 ? gate : s.gate(i, true);
          const lit = current && j === 0;
          dummy.position.set(target.x, target.y, z);
          dummy.scale.setScalar(radius);
          dummy.updateMatrix();
          rings.setMatrixAt(rings.count, dummy.matrix);
          rings.setColorAt(rings.count++, color.setHex(lit ? 0xffffff : 0x89badf));
          if (!current) continue;
          const mark = marks[j]!;
          mark.paint(portal ? "✦" : String(target.note), lit);
          mark.sprite.visible = true;
          mark.sprite.position.set(target.x, target.y + radius * 0.3, z);
          mark.sprite.scale.setScalar(1.7);
          mark.sprite.material.opacity = Math.min(1, Math.max(0, (gate.distance - distance - 2) / 6));
        }
        if (current) {
          glow.position.set(x, y, z);
          glow.visible = true;
          glow.scale.setScalar(radius * 3);
          glow.material.opacity = s.reduced ? 0.85 : 0.81 + Math.sin(seconds * 4) * 0.18;
        }
      }
      for (const mesh of [rings, cloud]) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    function dispose() {
      wings.dispose();
      for (const mark of marks) mark.dispose();
      glow.material.map?.dispose();
      glow.material.dispose();
      cloud.geometry.dispose();
      cloud.material.dispose();
      cloud.dispose();
    }
    return { draw, dispose };
  }

  let course: ReturnType<typeof createCourse> | undefined;
  function end() {
    if (!root.visible) return;
    root.visible = false;
    ctx.setCameraOverride(null);
  }

  return {
    root, end,
    reduced: ctx.isReducedMotion,
    // 이륙 뒤 물이나 지붕 위에서 도전할 수 있다. 발밑에 설 자리가 없으면 광장으로 돌아간다.
    landing(x: number, z: number) {
      return ctx.isWalkable(x, z, 0.6) ? { x, z } : PLAZA.spawn;
    },
    show(s: RingFlight, burst: number | null) {
      root.visible = true;
      course ??= createCourse();
      course.draw(s);
      const x = SKY.x + s.x;
      const y = SKY.y + s.y;
      const z = SKY.z - s.distance;
      camera.posX = camera.lookAtX = x;
      camera.posY = y + 2.1;
      camera.posZ = z + 9;
      camera.lookAtY = y - 0.5;
      camera.lookAtZ = z - 15;
      ctx.setCameraOverride(camera);
      if (burst && !s.reduced) ctx.spawnBurst(x, y, z, burst, 22);
      return { x, y: y - 0.7, z };
    },
    dispose() {
      end();
      course?.dispose();
    },
  };
}
