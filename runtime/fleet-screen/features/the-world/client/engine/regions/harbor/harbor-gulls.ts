import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, Object3D, Sphere } from "three";

import { brookLifeGeometry, createBrookLifeMaterial } from "../../brook-life-models.js";
import type { RegionFrame } from "../region-contract.js";
import { PIER_PILES, PIER_Y, QUAY_Y } from "./harbor-ground.js";

function onPile(x: number, z: number, yaw: number) {
  const pile = PIER_PILES.reduce((nearest, p) =>
    Math.hypot(p.x - x, p.z - z) < Math.hypot(nearest.x - x, nearest.z - z) ? p : nearest,
  );
  return { x: pile.x, y: pile.y + pile.height / 2, z: pile.z, yaw };
}

const PERCHES = [
  onPile(12.9, -27.72, 0.6), onPile(35.2, -32.28, 2.6), onPile(69.6, -38.08, 1.2), onPile(23.48, -16.6, 2.1),
  { x: -7.9, y: QUAY_Y + 1.95, z: -51.3, yaw: 1.4 },
  { x: 57.8, y: PIER_Y + 1.6, z: -37, yaw: 2.0 },
];

const ROUTES = [
  { x: 30, z: -34, r: 22, y: 9, speed: 0.24 },
  { x: 34, z: -30, r: 30, y: 12.5, speed: -0.19 },
  { x: 58, z: -50, r: 17, y: 15, speed: 0.27 },
  { x: 50, z: -86, r: 11, y: 28, speed: -0.34 },
  { x: 12, z: 48, r: 19, y: 8, speed: 0.22 },
  { x: 66, z: 10, r: 34, y: 17, speed: 0.15 },
] as const;

interface GullGround {
  perches: readonly { x: number; y: number; z: number; yaw: number }[];
  routes: readonly { x: number; y: number; z: number; r: number; speed: number }[];
}

export function createGullFlock(still: () => boolean, ground: GullGround = { perches: PERCHES, routes: ROUTES }) {
  const { perches, routes } = ground;
  const root = new Group();
  const material = createBrookLifeMaterial({ roughness: 0.72 }, 0);
  const pose = new Object3D();
  const perched = new InstancedMesh(brookLifeGeometry("gull-perched"), material, perches.length);
  perched.name = "gull-perched";
  perched.castShadow = perched.receiveShadow = true;
  // 파일을 기다릴 때도 빈 도형 기준으로 경계가 굳지 않도록 직접 정한다.
  const perchBounds = new Sphere();
  pose.scale.setScalar(1.1);
  perches.forEach(({ x, y, z, yaw }, i) => {
    pose.position.set(x, y, z);
    pose.rotation.set(0, yaw, 0);
    pose.updateMatrix();
    perched.setMatrixAt(i, pose.matrix);
    perchBounds.expandByPoint(pose.position);
  });
  perched.instanceMatrix.needsUpdate = true;
  perchBounds.radius += 1;
  perched.boundingSphere = perchBounds;

  const flight = new Group();
  const bounds = new Sphere();
  const wing = new Matrix4();
  const world = new Matrix4();
  const parts = (["gull-flight", "gull-left", "gull-right"] as const).map((name) => {
    const mesh = new InstancedMesh(brookLifeGeometry(name), material, routes.length);
    mesh.name = name;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.boundingSphere = bounds;
    flight.add(mesh);
    return mesh;
  });
  pose.scale.setScalar(1.15);
  root.add(perched, flight);
  return {
    root,
    dispose() {
      // brookLifeGeometry의 공유 표시 때문에 장면 순회가 건너뛴 도형만 직접 놓는다.
      perched.geometry.dispose();
      for (const mesh of parts) mesh.geometry.dispose();
    },
    update({ elapsed, rain, night, cameraX, cameraZ }: RegionFrame) {
      // 난간이 사라지기 전에 함께 감춘다. 먼 야간 부두는 그리기 호출도 남기지 않는다.
      perched.visible = perches.some(p => (p.x - cameraX) ** 2 + (p.z - cameraZ) ** 2 < 68 ** 2);
      flight.visible = rain < 0.6 && night < 0.75;
      if (!flight.visible) return;
      const t = still() ? 0 : elapsed;
      bounds.makeEmpty();
      routes.forEach((route, i) => {
        const a = t * route.speed + i * 1.9;
        const dir = Math.sign(route.speed);
        pose.position.set(route.x + Math.cos(a) * route.r, route.y + Math.sin(t * 0.4 + i) * 1.3, route.z + Math.sin(a) * route.r * 0.8);
        pose.rotation.set(0, Math.atan2(-Math.sin(a) * dir, Math.cos(a) * dir), dir * 0.3, "YXZ");
        pose.updateMatrix();
        bounds.expandByPoint(pose.position);
        parts[0]!.setMatrixAt(i, pose.matrix);
        // 활공 중에는 날갯짓을 줄인다. 날개 원점은 양쪽 어깨에 둔다.
        const amplitude = 0.22 + 0.18 * Math.sin(t * 0.78 + i);
        const flap = Math.sin(t * 6.2 + i * 2.1) * amplitude;
        for (let side = -1; side <= 1; side += 2) {
          wing.makeRotationZ(side * flap).setPosition(side * 0.075, 0.045, 0.02);
          parts[side < 0 ? 1 : 2]!.setMatrixAt(i, world.multiplyMatrices(pose.matrix, wing));
        }
      });
      bounds.radius += 1.5;
      for (const mesh of parts) mesh.instanceMatrix.needsUpdate = true;
    },
  };
}
