import {
  CanvasTexture, Color, Group, IcosahedronGeometry, InstancedMesh, MeshStandardMaterial,
  Object3D, Sprite, SpriteMaterial, SRGBColorSpace,
} from "three";
import type { WorldActivityEngineContext } from "../activity-contract.js";
import { PLAZA } from "../../engine/plaza-layout.js";
import { createAngelRings, createStormClouds } from "../../engine/angel-ring.js";
import { createDevilGates } from "./devil-stage.js";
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

/** 구름 속 섬광. 동작 줄이기에서는 번개 문양만 은은하게 남긴다. */
function lightning() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d")!;
  const glow = g.createRadialGradient(128, 128, 0, 128, 128, 122);
  glow.addColorStop(0, "rgba(255,239,255,0.93)");
  glow.addColorStop(0.43, "rgba(185,149,255,0.60)");
  glow.addColorStop(1, "rgba(149,112,255,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = "#fffadd";
  g.shadowColor = "#fff5c1";
  g.shadowBlur = 16;
  g.beginPath();
  g.moveTo(148, 31);
  g.lineTo(88, 138);
  g.lineTo(132, 132);
  g.lineTo(103, 218);
  g.lineTo(177, 108);
  g.lineTo(132, 114);
  g.closePath();
  g.fill();
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  const bolt = new Sprite(new SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  bolt.scale.setScalar(3.2);
  return bolt;
}

function ease(t: number) {
  const p = Math.min(1, Math.max(0, t));
  return p * p * (3 - 2 * p);
}

export function createRingStage(ctx: WorldActivityEngineContext) {
  const root = new Group();
  root.name = "activity:angel-rings";
  root.position.set(SKY.x, SKY.y, SKY.z);
  root.visible = false;
  // 기본 탑승 시야각도 맞춰 프레임 간격에 따라 화각이 달라지지 않게 한다.
  const rideCamera = { fov: 54 };
  const camera = {
    id: ANGEL_RINGS_ID, fov: rideCamera.fov, snapPosition: false,
    posX: 0, posY: 0, posZ: 0, lookAtX: 0, lookAtY: 0, lookAtZ: 0,
  };

  // 구름과 길잡이는 도전을 처음 시작할 때만 만든다.
  function createCourse() {
    const wings = createAngelRings(4);
    const rings = wings.mesh;
    rings.visible = true;
    const glow = aureole();
    let devil: ReturnType<typeof createDevilGates> | undefined;
    let storms: ReturnType<typeof createStormClouds> | undefined;
    let bolt: Sprite | undefined;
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
      if (s.devil || s.canReveal) devil ??= createDevilGates(root);
      devil?.reset(s);
      if (!s.devil && tier === 3 && !storms) {
        storms = createStormClouds(3);
        storms.mesh.visible = true;
        bolt = lightning();
        root.add(storms.mesh, bolt);
      }
      if (storms) storms.mesh.count = 0;
      if (bolt) bolt.visible = false;
      rings.count = cloud.count = 0;
      glow.visible = false;
      for (const mark of marks) mark.sprite.visible = false;
      const end = Math.min(s.course.centers.length, passed + 3);
      // 마지막 고리를 지나서도 문을 남겨 두고 금빛 날개와 박쥐 날개를 교대한다.
      const reveal = s.revealing;
      const t = s.reduced ? 3 : s.after;
      const dark = s.devil || (reveal && t >= 1.15);
      const fold = !reveal ? 1 : dark ? ease((t - 1.15) / 0.62) : 1 - ease((t - 0.55) / 0.6);
      glow.material.color.setHex(dark ? 0xff7359 : 0xffffff);
      for (let i = reveal ? passed - 1 : passed; i < end; i++) {
        const current = i === passed || reveal;
        const gate = s.gate(i);
        const { x, y, radius, portal } = gate;
        const z = -gate.distance;
        const storm = s.storm(i);
        if (storm && storms && bolt) {
          const mesh = storms.mesh;
          const flash = s.reduced ? 0 : Math.max(0, Math.sin(seconds * 3 + i)) ** 12;
          dummy.position.set(storm.x, storm.y, -storm.distance);
          dummy.scale.setScalar(1);
          dummy.updateMatrix();
          mesh.setMatrixAt(mesh.count, dummy.matrix);
          mesh.setColorAt(mesh.count++, color.setRGB(1 + flash * 0.5, 1 + flash * 0.44, 1 + flash * 0.28));
          if (current) {
            bolt.visible = true;
            bolt.position.set(storm.x, storm.y, -storm.distance + 2.04);
            bolt.material.opacity = 0.53 + flash * 0.47;
          }
        }
        if (portal) {
          for (const side of [-1, 1]) {
            for (let j = 0; j < 9; j++) {
              if (j > 0 || side > 0) puff(x + side * j * 2.6, y - 6.9 + Math.sin(j * 1.2), z - (j % 3) * 2, 2.5 + (j % 3) * 0.6, dark ? 0x914058 : 0xffefdc);
              puff(x + side * (j + 1) * 2.2, y - 8, z + 3, 2.9, dark ? 0x502551 : 0xcceaff);
            }
          }
        }
        const pair = !reveal && current && (s.devil ? tier === 1 : tier === 2);
        for (let j = 0; j < (pair ? 2 : 1); j++) {
          const target = j === 0 ? gate : s.gate(i, true);
          const lit = current && j === 0;
          if (dark) {
            devil!.draw(target, current, j === 1 || reveal, fold, reveal ? ease((t - 1.85) / 0.68) : 0);
          } else {
            dummy.position.set(target.x, target.y, z);
            dummy.scale.set(radius * fold, radius, radius);
            dummy.updateMatrix();
            rings.setMatrixAt(rings.count, dummy.matrix);
            rings.setColorAt(rings.count++, color.setHex(lit ? 0xffffff : 0x89badf));
          }
          if (!current || reveal || dark) continue;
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
          glow.scale.set(radius * 3 * fold, radius * 3, 1);
          glow.material.opacity = s.reduced ? 0.85 : 0.81 + Math.sin(seconds * 4) * 0.18;
        }
      }
      devil?.update();
      for (const mesh of [rings, cloud, storms?.mesh]) {
        if (!mesh) continue;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    function dispose() {
      wings.dispose();
      devil?.dispose();
      storms?.dispose();
      bolt?.material.map?.dispose();
      bolt?.material.dispose();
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
      // 이륙 중에는 출발 지점까지 기존처럼 이동하고, 비행 중에는 제독과 간격을 고정한다.
      camera.snapPosition = s.intro === 0 && !s.revealing;
      camera.posX = camera.lookAtX = x;
      camera.posY = y + 2.1;
      camera.posZ = z + 9;
      camera.lookAtY = y - 0.5;
      camera.lookAtZ = z - 15;
      if (s.revealing) {
        const gate = s.gate(s.passed - 1);
        const back = s.reduced ? 1 : ease(s.after / 0.75);
        camera.posZ += back * 6;
        camera.lookAtX += (gate.x - s.x) * back;
        camera.lookAtY += (gate.y - s.y + 1.25) * back;
        camera.lookAtZ += 15 * back;
      }
      ctx.setCameraOverride(camera);
      if (burst && !s.reduced) ctx.spawnBurst(x, y, z, burst, 22);
      return { x, y: y - 0.7, z, camera: rideCamera };
    },
    dispose() {
      end();
      course?.dispose();
    },
  };
}
