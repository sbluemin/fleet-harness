import {
  DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, RingGeometry,
  SphereGeometry, Vector3,
} from "three";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { NAVAL_BASE_LAYOUT } from "../../engine/regions/naval-base/layout.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { WORLD_WATER_Y } from "../../engine/regions/region-layout.js";
import { worldAsset } from "../../world-assets.js";
import type { WorldActivityEngineContext, WorldActivityEngineStage } from "../activity-contract.js";
import { createFireworks } from "./fireworks.js";
import type { Aim, Impact, SaluteRound } from "./range.js";

const { pier } = NAVAL_BASE_LAYOUT;
const { x, z, yaw } = pier.cannon;
const deck = pier.y + 0.035;
const pivot = deck + 1.09;
const sea = WORLD_WATER_Y;
export const SALUTE_FOV = 46;
const forward = new Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
const eye = new Vector3(x, 5.3, z).addScaledVector(forward, -7.9);
// 왼쪽 명단을 비우고 오른쪽 수평선에 포대와 항로를 맞춘다.
const focus = new Vector3(x, 2.94, z).addScaledVector(forward, 8).add(new Vector3(-2.1 * Math.cos(yaw), 0, 2.1 * Math.sin(yaw)));
const camera = {
  id: "naval-salute:gun", posX: eye.x, posY: eye.y, posZ: eye.z,
  lookAtX: focus.x, lookAtY: focus.y, lookAtZ: focus.z, fov: SALUTE_FOV,
};

function trajectory(out: Vector3, aim: Aim, t: number, incoming = false) {
  const length = Math.hypot(aim.x, aim.range);
  const height = incoming ? 3.6 : length * 0.168;
  const u = incoming ? t : t + (1 - t) * 1.49 / length;
  const end = incoming ? 2 : sea + 0.2;
  return out.set(aim.x * u, pivot + (end - pivot) * u + 4 * height * u * (1 - u), -aim.range * u);
}

function createSight(parent: Group) {
  const ring = new Mesh(new RingGeometry(1.88, 2.16, 48), new MeshBasicMaterial({
    color: 0xffdf2a, depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
  }));
  ring.rotation.x = -Math.PI / 2;
  ring.renderOrder = 12;
  const dots = new InstancedMesh(new SphereGeometry(1, 8, 6), new MeshBasicMaterial({
    color: 0xffef7c, toneMapped: false, transparent: true, depthTest: false, depthWrite: false,
  }), 24);
  const matrix = new Matrix4();
  const at = new Vector3();
  dots.frustumCulled = false;
  dots.renderOrder = 13;
  parent.add(ring, dots);
  return (s: SaluteRound) => {
    ring.visible = dots.visible = !s.outcome;
    ring.position.set(s.aim.x, sea + 0.24, -s.aim.range);
    ring.scale.x = s.tier === 3 ? 1.83 : 1;
    ring.material.color.setHex(s.shot || s.reload > 0 ? 0xbbd9fa : 0xffdf2a);
    dots.count = s.tier === 1 ? 24 : 11;
    for (let i = 0; i < dots.count; i++) {
      const u = (i + 1) / dots.count;
      const r = 0.038 + u * 0.105;
      dots.setMatrixAt(i, matrix.makeScale(r, r, r).setPosition(trajectory(at, s.aim, u)));
    }
    dots.instanceMatrix.needsUpdate = true;
  };
}

function loadModels(root: Group, game: Group, scene: Group) {
  const turret = new Group();
  const part = (name: string) => scene.getObjectByName(name) as Mesh;
  const base = part("Plinth");
  base.position.y = turret.position.y = deck;
  const barrel = part("Barrel");
  barrel.position.y = 1.09;
  turret.add(part("Cradle"), barrel);
  root.add(base, turret);
  const buoy = part("Buoy");
  const paint = (buoy.material as MeshStandardMaterial).clone();
  paint.emissive.setHex(0xffffff);
  paint.emissiveIntensity = 0.035;
  buoy.material = paint;
  const targets = Array.from({ length: 5 }, () => buoy.clone());
  const ship = part("Phantom");
  // 가장 가까운 항로에서도 꼭대기 깃발이 진행 표시 아래에 오도록 한다.
  ship.scale.setScalar(0.83);
  ship.material = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, toneMapped: false });
  game.add(...targets, ship);
  return { turret, barrel, targets, ship };
}

export function createSaluteStage(ctx: WorldActivityEngineContext) {
  const root = new Group();
  root.name = "activity:naval-salute";
  root.position.set(x, 0, z);
  root.rotation.y = yaw;
  const game = new Group();
  root.add(game);
  game.visible = false;
  const sight = createSight(game);
  const fx = createFireworks(game);
  const ball = new Mesh(new SphereGeometry(0.27, 12, 8), new MeshBasicMaterial({ color: 0xff9925, toneMapped: false }));
  const curse = new Mesh(ball.geometry, new MeshBasicMaterial({ color: 0xff3c98, toneMapped: false }));
  curse.scale.setScalar(1.7);
  game.add(ball, curse);
  const muzzle = new Vector3();
  let models: ReturnType<typeof loadModels> | null = null;
  let disposed = false;
  let loadRequested = false;
  let fired = 0;
  let celebrated = false;

  function end() {
    if (!game.visible) return;
    game.visible = false;
    fx.clear();
    if (models) {
      models.turret.rotation.y = 0;
      models.barrel.rotation.x = 0.26;
      models.barrel.position.z = 0;
    }
    ctx.setCameraOverride(null);
  }

  function requestModels() {
    if (loadRequested || disposed) return;
    loadRequested = true;
    void loadNavalModel(worldAsset("activities/naval-salute/salute.glb.gz")).then(({ scene }) => {
      if (disposed) return disposeObjectTree(scene);
      models = loadModels(root, game, scene);
      models.barrel.rotation.x = 0.26;
    }).catch((error: unknown) => {
      loadRequested = false;
      console.warn("[the-world] Salute models", error);
    });
  }

  let entered = false;
  const stage = {
    root, culling: { x, z, showDistance: 95 },
    update() {
      if (entered) return;
      entered = true;
      requestModels();
    },
    onCommand(command) {
      if (command === "world-leave") end();
    },
    dispose() {
      disposed = true;
      end();
    },
  } satisfies WorldActivityEngineStage;

  function impact(kind: Impact, aim: Aim) {
    const { x: offset, range } = aim;
    ctx.playSfx(kind === "hit" ? "chime" : kind === "damage" ? "drum" : "splash");
    if (ctx.isReducedMotion()) return;
    if (kind === "damage") fx.launch("muzzle", 0, pivot + 0.6, -1);
    else {
      fx.launch("splash", offset, sea, -range);
      if (kind === "hit") fx.launch("firework", offset, 5, -range, 0.12);
    }
  }

  function draw(s: SaluteRound, dt: number) {
    if (!models) return;
    const { turret, barrel, targets, ship } = models;
    const calm = ctx.isReducedMotion();
    const { aim, shot, incoming } = s;
    const firing = shot && shot.age < 0.16 ? shot : aim;
    turret.rotation.y = -Math.atan2(firing.x, firing.range);
    barrel.rotation.x = Math.atan(0.672 + (sea + 0.2 - pivot) / Math.hypot(firing.x, firing.range));
    barrel.position.z = !calm && shot ? 0.17 * Math.max(0, 1 - shot.age * 4) : 0;
    sight(s);
    ball.visible = !!shot && !s.outcome;
    if (shot) {
      trajectory(ball.position, shot, shot.age / shot.duration);
      if (s.fired !== fired) {
        fired = s.fired;
        ctx.playSfx("pop");
        if (!calm) {
          trajectory(muzzle, shot, 0);
          fx.launch("muzzle", muzzle.x, muzzle.y, muzzle.z);
        }
      }
    }
    targets.forEach((mesh, i) => {
      const t = s.targets[i];
      mesh.visible = !!t && !t.down && s.tier < 3;
      if (t && mesh.visible) mesh.position.set(t.x, sea + (calm ? 0 : 0.12 * Math.sin(s.time * 2 + i)), -t.range);
    });
    ship.visible = s.tier === 3;
    curse.visible = !!incoming && !s.outcome;
    if (s.tier === 3) {
      const target = s.targets[0]!;
      const cleared = s.outcome === "clear";
      const diving = !cleared && s.sinceHit < 0.7;
      const depth = diving ? Math.max(0, 1 - Math.abs(s.sinceHit - 0.32) / 0.32) : 0;
      const sink = calm ? 0 : cleared ? 7 * s.sinceEnd ** 2 : 12 * depth ** 2;
      ship.visible = sink < 9;
      ship.position.set(target.x, sea - sink, -target.range);
      ship.rotation.z = calm ? 0 : Math.sin(s.time * 2) * 0.035 - Math.min(0.4, sink * 0.06);
      const paint = ship.material as MeshBasicMaterial;
      if (!calm && s.sinceHit < 0.22) paint.color.setRGB(2.2, 2.2, 2.2);
      else if (!cleared && s.counter <= 2) paint.color.setRGB(3.6, 0.48, 0.85);
      else paint.color.setRGB(1, 1.25, 1.6);
      if (incoming) trajectory(curse.position, incoming, 1 - incoming.age / incoming.duration, true);
    }
    if (s.outcome === "clear" && !celebrated) {
      celebrated = true;
      ctx.playSfx("cheer");
      if (!calm) {
        for (const [dx, y, delay] of [[-10, 7, 0.25], [10, 6, 0.5], [0, 9, 0.85], [-6, 4, 1.1], [6, 4, 1.1]] as const) {
          fx.launch("firework", dx, y, -22, delay);
        }
      }
    }
    if (calm) fx.clear();
    else fx.draw(dt);
  }

  return {
    ...stage,
    ready() {
      if (!models) requestModels();
      return models !== null;
    },
    begin() {
      fired = 0;
      celebrated = false;
      game.visible = true;
      ctx.setCameraOverride(camera);
    },
    impact, draw, end,
  };
}
