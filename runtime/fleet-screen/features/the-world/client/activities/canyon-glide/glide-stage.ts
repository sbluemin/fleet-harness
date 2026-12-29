/** 협곡 활공 3D 스테이지: 활공대·바위 바늘·착지단·과녁(늘 보임), 고리·활공날개·바람(활공 중에만 보임). */
import {
  Color, ConeGeometry, DoubleSide, Group, InstancedMesh, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, TorusGeometry, Vector3,
  type BufferGeometry,
} from "three";
import { applyStorybookAtlas } from "../../engine/storybook.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import type { WorldActivityEngineContext, WorldActivityEngineFrame, WorldActivityEngineStage } from "../activity-contract.js";
import { GLIDE_COURSES, NEEDLES, PERCH, TOWER, type GlideCourse, type GlideStageId } from "./glide-courses.js";
import { ringAt, ringCharge, type GlideState } from "./glide-sim.js";
import { SKY_ORDER, createGlideWeather } from "./glide-weather.js";
import { worldAsset } from "../../world-assets.js";

const PARTS = [
  "Tower", "TowerGlow", "Rotor", "Ring", "RingGlow", "StormRing", "Target", "TargetFlag", "Needle", "Perch", "PerchGlow", "Glider",
] as const;
type Part = (typeof PARTS)[number];

/** 활공대 도면에서 바람개비가 걸리는 자리. */
const ROTOR = new Vector3(2.06, 14.1, -1.8);
const MAX_RINGS = 10;
const FLAGS = 6;
const NEXT = new Color(0xffe08a);
const LATER = new Color(0x9fd8d2);
const HOT = new Color(0xe9dcff);
const WARN = new Color(0xb06cff);
const STAGES: readonly GlideStageId[] = [1, 2, 3];

/** 지금 날고 있는 활공. 놀이 쪽이 채우고 스테이지가 읽는다. */
export interface GlideFlight {
  course: GlideCourse | null;
  state: GlideState | null;
}

export interface GlideStageEvents {
  thunder(): void;
}

export function createGlideStage(ctx: WorldActivityEngineContext, flight: GlideFlight, events: GlideStageEvents): WorldActivityEngineStage {
  const at = ctx.getRegionPlacement("canyon");
  const root = new Group();
  root.name = "activity:canyon-glide";
  const local = new Group();
  local.position.set(at.x, 0, at.z);
  root.add(local);

  const paint = new MeshStandardMaterial({ vertexColors: true, roughness: 0.82, side: DoubleSide });
  const glow = new MeshBasicMaterial({ vertexColors: true });
  const hoop = new MeshBasicMaterial({ transparent: true, opacity: 0.95, side: DoubleSide });
  const arc = new MeshBasicMaterial({ color: 0xf0e6ff, transparent: true, opacity: 0.95, side: DoubleSide });
  const pointerMat = new MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.9, depthTest: false });

  const dummy = new Object3D();
  const color = new Color();
  const spot = { x: 0, y: 0, z: 0 };
  const parts = new Map<Part, BufferGeometry>();
  const owned: (BufferGeometry | InstancedMesh)[] = [];

  const glider = new Group();
  glider.visible = false;
  const rings = new Group();
  rings.visible = false;
  const weather = createGlideWeather();
  local.add(glider, rings, weather.root);

  const pointerGeo = new ConeGeometry(0.17, 0.6, 4).rotateX(Math.PI / 2);
  const pointer = new Mesh(pointerGeo, pointerMat);
  pointer.renderOrder = SKY_ORDER + 6;
  pointer.visible = false;
  local.add(pointer);

  const arcGeo = new TorusGeometry(2.62, 0.055, 4, 34);
  // 고리를 따라 튀는 번개. 정점을 들쭉날쭉하게 밀어 둔다.
  const wobble = arcGeo.getAttribute("position");
  for (let i = 0; i < wobble.count; i += 1) {
    const step = (i % 35) % 34;
    const push = 1 + (Math.sin(step * 91.7) * 0.5) * 0.22;
    wobble.setXYZ(i, wobble.getX(i) * push, wobble.getY(i) * push, wobble.getZ(i) + Math.sin(step * 57.3) * 0.32);
  }
  const arcs = new InstancedMesh(arcGeo, arc, MAX_RINGS * 2);
  arcs.frustumCulled = false;
  arcs.renderOrder = SKY_ORDER + 5;
  rings.add(arcs);
  owned.push(arcGeo, pointerGeo, arcs);

  let rotor: Mesh | null = null;
  let wood: InstancedMesh | null = null;
  let iron: InstancedMesh | null = null;
  let light: InstancedMesh | null = null;
  let disposed = false;
  let active: GlideState | null = null;
  let trail = 0;

  const solid = (part: Part, parent: Group, material: MeshStandardMaterial | MeshBasicMaterial, shadow = true): Mesh | null => {
    const geometry = parts.get(part);
    if (!geometry) return null;
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = shadow;
    mesh.receiveShadow = shadow;
    parent.add(mesh);
    return mesh;
  };
  const many = (part: Part, parent: Group, material: MeshStandardMaterial | MeshBasicMaterial, count: number, shadow = false): InstancedMesh | null => {
    const geometry = parts.get(part);
    if (!geometry) return null;
    const mesh = new InstancedMesh(geometry, material, count);
    mesh.castShadow = shadow;
    mesh.receiveShadow = shadow;
    owned.push(mesh);
    parent.add(mesh);
    return mesh;
  };

  void loadNavalModel(worldAsset("activities/canyon-glide/site.glb.gz")).then(({ scene }) => {
    scene.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const source = child.material as MeshStandardMaterial;
      source.dispose();
      if (disposed) child.geometry.dispose();
      else parts.set(child.name as Part, child.geometry as BufferGeometry);
    });
    if (disposed) return;
    applyStorybookAtlas(paint);
    for (const name of PARTS) if (!parts.has(name)) console.warn(`[the-world] Missing glide mesh: ${name}`);

    const tower = new Group();
    tower.position.set(TOWER.x, TOWER.y, TOWER.z);
    tower.rotation.y = TOWER.yaw;
    solid("Tower", tower, paint);
    solid("TowerGlow", tower, glow, false);
    rotor = solid("Rotor", tower, paint);
    rotor?.position.copy(ROTOR);
    local.add(tower);

    const needles = many("Needle", local, paint, NEEDLES.length, true);
    NEEDLES.forEach((n, i) => {
      dummy.position.set(n.x, 0.3, n.z);
      dummy.rotation.set(0, n.turn, 0);
      dummy.scale.set(1, 1 + (i - 1) * 0.06, 1);
      dummy.updateMatrix();
      needles?.setMatrixAt(i, dummy.matrix);
    });
    needles?.computeBoundingSphere();

    const perch = new Group();
    perch.position.set(PERCH.x, PERCH.y, PERCH.z);
    solid("Perch", perch, paint);
    solid("PerchGlow", perch, glow, false);
    local.add(perch);

    const targets = many("Target", local, paint, STAGES.length, true);
    const flags = many("TargetFlag", local, paint, STAGES.length * FLAGS, true);
    STAGES.forEach((id, i) => {
      const t = GLIDE_COURSES[id].target;
      dummy.position.set(t.x, t.y - 0.06, t.z);
      dummy.rotation.set(0, 0.4 * i, 0);
      dummy.scale.set(t.r, id === 3 ? 0.4 : 1.6, t.r);
      dummy.updateMatrix();
      targets?.setMatrixAt(i, dummy.matrix);
      for (let k = 0; k < FLAGS; k += 1) {
        const a = (k / FLAGS) * Math.PI * 2 + 0.3;
        // 착지단은 가장자리가 좁아 깃발을 낮춘다.
        dummy.position.set(t.x + Math.cos(a) * (t.r + 0.25), t.y - 0.3, t.z + Math.sin(a) * (t.r + 0.25));
        dummy.rotation.set(0, -a, 0);
        dummy.scale.setScalar(id === 3 ? 0.55 : 0.85);
        dummy.updateMatrix();
        flags?.setMatrixAt(i * FLAGS + k, dummy.matrix);
      }
    });
    targets?.computeBoundingSphere();
    flags?.computeBoundingSphere();

    solid("Glider", glider, paint);
    wood = many("Ring", rings, paint, MAX_RINGS);
    iron = many("StormRing", rings, paint, MAX_RINGS);
    light = many("RingGlow", rings, hoop, MAX_RINGS);
    for (const mesh of [wood, iron, light]) if (mesh) mesh.frustumCulled = false;
    if (light) light.renderOrder = SKY_ORDER + 4;
  }).catch((error: unknown) => console.warn("[the-world] canyon glide models failed", error));

  function placeRings(course: GlideCourse, s: GlideState): void {
    let woods = 0;
    let irons = 0;
    let sparks = 0;
    course.rings.forEach((ring, i) => {
      ringAt(ring, s.time, spot);
      const state = s.rings[i]!;
      const next = i === s.next && !s.outcome;
      const charge = ringCharge(ring, s.time);
      dummy.position.set(spot.x, spot.y, spot.z);
      dummy.rotation.set(0, ring.yaw, Math.sin(s.time * 0.8 + i) * 0.06);
      dummy.scale.setScalar(course.ringScale);
      dummy.updateMatrix();
      const body = ring.spark ? iron : wood;
      body?.setMatrixAt(ring.spark ? irons++ : woods++, dummy.matrix);
      // 지나온 고리는 빛을 끈다.
      const pulse = state !== "ahead" ? 0.001 : next ? 1 + 0.05 * Math.sin(s.time * 6) : 1;
      dummy.scale.setScalar(course.ringScale * pulse);
      dummy.updateMatrix();
      light?.setMatrixAt(i, dummy.matrix);
      if (charge === 1) color.copy(HOT);
      else if (charge > 0) color.copy(Math.sin(s.time * 34) > 0 ? WARN : LATER);
      else color.copy(next ? NEXT : LATER);
      light?.setColorAt(i, color);
      if (charge === 1 && state === "ahead") {
        const beat = Math.floor(s.time * 18);
        for (let k = 0; k < 2; k += 1) {
          dummy.rotation.set(0, ring.yaw, (beat * 1.7 + k * 2.4 + i) % 6.283);
          dummy.scale.setScalar(course.ringScale * (k ? 0.93 : 1.04));
          dummy.updateMatrix();
          arcs.setMatrixAt(sparks++, dummy.matrix);
        }
      }
    });
    if (wood) wood.count = woods;
    if (iron) iron.count = irons;
    if (light) light.count = course.rings.length;
    arcs.count = sparks;
    for (const mesh of [wood, iron, light, arcs]) if (mesh) mesh.instanceMatrix.needsUpdate = true;
    if (light?.instanceColor) light.instanceColor.needsUpdate = true;
  }

  function placePointer(course: GlideCourse, s: GlideState): void {
    pointer.visible = !s.outcome;
    const goal = s.next < course.rings.length ? ringAt(course.rings[s.next]!, s.time, spot) : course.target;
    pointer.position.set(s.x, s.y + 2.75, s.z);
    pointer.lookAt(goal.x + at.x, goal.y, goal.z + at.z);
    pointerMat.color.setHex(s.next < course.rings.length ? 0xffd36b : 0xff8a5c);
  }

  return {
    root,
    culling: { x: at.x, z: at.z, showDistance: at.radius + 80, hideDistance: at.radius + 105 },
    update(frame: WorldActivityEngineFrame): void {
      const reduced = ctx.isReducedMotion();
      if (rotor) rotor.rotation.z = reduced ? 0.4 : frame.elapsed * 0.9;
      glow.color.setScalar(0.75 + frame.night * 1.1);
      const { course, state } = flight;
      if (!course || !state) {
        if (active) {
          active = null;
          glider.visible = rings.visible = pointer.visible = false;
          weather.end();
        }
        return;
      }
      if (active !== state) {
        active = state;
        weather.begin(course);
        glider.visible = rings.visible = true;
      }
      glider.position.set(state.x, state.y, state.z);
      glider.rotation.set(-state.slope * 0.8, state.yaw, state.bank * 0.9, "YXZ");
      placeRings(course, state);
      placePointer(course, state);
      if (weather.update(state, frame.dt, { x: frame.cameraX - at.x, y: state.y + 3, z: frame.cameraZ - at.z }, reduced)) events.thunder();

      trail -= frame.dt;
      if (!reduced && !state.outcome && trail <= 0 && state.speed > 12.5) {
        trail = 0.05;
        const side = Math.cos(state.bank) * 2;
        const drop = Math.sin(state.bank) * 2;
        for (const k of [1, -1]) {
          ctx.spawnTrailSparkle(
            at.x + state.x + Math.cos(state.yaw) * side * k, state.y + 1.7 + drop * k, at.z + state.z - Math.sin(state.yaw) * side * k,
            course.storm ? 0xc9b6ff : 0xf3fbff, 0.5, false,
          );
        }
      }
    },
    dispose(): void {
      disposed = true;
      weather.dispose();
      for (const g of parts.values()) g.dispose();
      for (const item of owned) item.dispose();
      for (const m of [paint, glow, hoop, arc, pointerMat]) m.dispose();
    },
  };
}
