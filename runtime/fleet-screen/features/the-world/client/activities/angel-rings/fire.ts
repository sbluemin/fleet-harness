import {
  CanvasTexture, Color, type Group, IcosahedronGeometry, InstancedMesh, MeshBasicMaterial,
  Object3D, PlaneGeometry, SRGBColorSpace,
} from "three";
import type { RingFlight } from "./course.js";

// 사슬 뒤에서만 빛나도록 불꽃과 붉은 잔광을 한 장에 그린다.
function flameMap() {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  const heat = g.createLinearGradient(0, 0, 0, 128);
  heat.addColorStop(0, "#ff180000");
  heat.addColorStop(0.34, "#ff2600db");
  heat.addColorStop(0.5, "#ff9800");
  heat.addColorStop(0.66, "#ff2600db");
  heat.addColorStop(1, "#ff180000");
  g.fillStyle = heat;
  g.fillRect(14, 0, 484, 128);
  g.shadowColor = "#ff2100";
  g.shadowBlur = 12;
  for (let x = 24; x < 492; x += 18) {
    const top = 19 + 10 * Math.sin(x * 0.12);
    g.fillStyle = "#ff4600";
    g.beginPath();
    g.moveTo(x - 14, 62);
    g.bezierCurveTo(x - 17, 41, x + 4, top + 18, x + 4, top);
    g.bezierCurveTo(x + 18, top + 17, x + 5, 40, x + 14, 62);
    g.fill();
    g.fillStyle = "#ffbc36";
    g.beginPath();
    g.moveTo(x - 8, 60);
    g.quadraticCurveTo(x - 4, 49, x + 3, top + 16);
    g.lineTo(x + 8, 60);
    g.fill();
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  return map;
}

export function createChainFire(root: Group) {
  const map = flameMap();
  const flames = new InstancedMesh(new PlaneGeometry(),
    new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }), 3);
  const embers = new InstancedMesh(new IcosahedronGeometry(1, 0), new MeshBasicMaterial({ toneMapped: false }), 64);
  flames.frustumCulled = embers.frustumCulled = false;
  root.add(flames, embers);
  const dummy = new Object3D();
  const tint = new Color();
  for (let i = 0; i < embers.count; i++) embers.setColorAt(i, tint.setHex(i % 3 ? 0xff8538 : 0xffd382));

  function reset(s: RingFlight) {
    flames.count = 0;
    embers.visible = s.devil && s.tier === 3 && !s.reduced && !s.outcome;
    if (!embers.visible) return;
    for (let i = 0; i < embers.count; i++) {
      const t = s.seconds + i * 7.3;
      const depth = (i * 17.3 + 300 - s.distance) % 42;
      const size = 0.045 * (1 + Math.sin(t * 3) * 0.45);
      dummy.position.set(i * 9.7 % 28 - 14 + Math.sin(t), t * 1.4 % 18 - 7, -s.distance - depth);
      dummy.scale.set(size, size * 1.9, size);
      dummy.updateMatrix();
      embers.setMatrixAt(i, dummy.matrix);
    }
    embers.instanceMatrix.needsUpdate = true;
  }

  function draw(x: number, y: number, z: number, length: number, radius: number, time: number) {
    dummy.position.set(x, y, z);
    dummy.scale.set(length * 2.3, radius * (0.57 + 0.055 * Math.sin(time * 9 + z)), 1);
    dummy.updateMatrix();
    flames.setMatrixAt(flames.count++, dummy.matrix);
    flames.instanceMatrix.needsUpdate = true;
  }

  return {
    reset, draw,
    dispose() {
      map.dispose();
      for (const mesh of [flames, embers]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        mesh.dispose();
      }
    },
  };
}
