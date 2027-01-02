import {
  AdditiveBlending, BoxGeometry, BufferGeometry, Color, CylinderGeometry, DoubleSide, Group, InstancedMesh, Matrix4,
  Mesh, MeshBasicMaterial, Object3D, Quaternion, RingGeometry, Vector3,
} from "three";
import { createBrookLifeMaterial } from "../../engine/brook-life-models.js";
import { cloudAt, type BalloonFlight } from "./balloon-flight.js";
import { layerAt, toWorld, windOf } from "./balloon-course.js";
import { LAYER_COLORS } from "./balloon-hud.js";
import { paint, type BalloonParts } from "./balloon-models.js";

/** 비행 중에만 나오는 하늘: 바람결, 별등, 새 떼, 비구름, 유성, 과녁 빛기둥. */

const STREAKS = 72;
const RANGE = 26;
const RAIN = 54;
const GULLS = 7;
const UP = new Vector3(0, 1, 0);

export interface BalloonSky {
  readonly root: Group;
  reset(flight: BalloonFlight): void;
  update(flight: BalloonFlight, at: { x: number; y: number; z: number }, camera: { x: number; z: number },
    dt: number, elapsed: number, reduced: boolean): void;
  dispose(): void;
}

export function createBalloonSky(
  parts: BalloonParts, origin: { readonly x: number; readonly z: number },
  ground: (x: number, z: number) => number, night: { value: number },
): BalloonSky {
  const root = new Group();
  root.visible = false;
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(item: T): T => { owned.push(item); return item; };
  const light = (color: number, opacity: number) => own(new MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false, blending: AdditiveBlending, side: DoubleSide, fog: false,
  }));

  // 바람결
  const streaks = own(new InstancedMesh(
    own(new BoxGeometry(0.09, 0.09, 1)),
    own(new MeshBasicMaterial({ transparent: true, opacity: 0.62, depthWrite: false })), STREAKS,
  ));
  streaks.frustumCulled = false;
  const tones = LAYER_COLORS.map(c => new Color(c));
  const seeds = Array.from({ length: STREAKS }, (_, i) => {
    const r = (n: number) => { const s = Math.sin((i + 1) * n) * 43758.5453; return s - Math.floor(s); };
    return { x: r(12.9) * 2 - 1, z: r(78.2) * 2 - 1, y: r(37.7), l: 0.7 + r(5.1) };
  });
  const drift = seeds.map(s => ({ x: s.x * RANGE, z: s.z * RANGE }));
  root.add(streaks);

  // 별등
  const lanternPaint = paint(night);
  own(lanternPaint.material);
  lanternPaint.uniforms.glow.value = 0.75;
  const lanterns = Array.from({ length: 8 }, () => {
    const mesh = new Mesh(parts.StarLantern, lanternPaint.material);
    root.add(mesh);
    return mesh;
  });
  const beamShape = own(new CylinderGeometry(1, 1, 1, 24, 1, true));
  beamShape.translate(0, 0.5, 0);
  const beam = new Mesh(beamShape, light(0xffd65a, 0.12));
  const halo = new Mesh(own(new RingGeometry(1.5, 1.78, 40)), light(0xffe493, 0.65));
  const goalLight = light(0xffb03a, 0.14);
  const goal = new Mesh(beamShape, goalLight);
  root.add(beam, halo, goal);

  // 몸과 양쪽 날개는 같은 인스턴스 번호로 항구 갈매기와 같은 깃무늬를 고른다.
  const plumage = own(createBrookLifeMaterial({ roughness: 0.78, emissive: 0xffffff }, 0));
  const flock = (geometry: BufferGeometry) => {
    const mesh = own(new InstancedMesh(geometry, plumage, GULLS * 2));
    mesh.frustumCulled = false;
    root.add(mesh);
    return mesh;
  };
  const bodies = flock(parts.Gull);
  const left = flock(parts.WingL);
  const right = flock(parts.WingR);

  // 비구름
  const matte = paint(night);
  own(matte.material);
  const clouds = [0, 1].map(() => {
    const mesh = new Mesh(parts.Raincloud, matte.material);
    mesh.castShadow = true;
    root.add(mesh);
    return mesh;
  });
  const drops = own(new InstancedMesh(
    own(new BoxGeometry(0.05, 0.9, 0.05)),
    own(new MeshBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.6, depthWrite: false })), RAIN * 2,
  ));
  drops.frustumCulled = false;
  root.add(drops);

  // 유성
  const rockPaint = paint(night);
  own(rockPaint.material);
  rockPaint.uniforms.glow.value = 1.3;
  const tail = own(new CylinderGeometry(0.06, 0.5, 9, 10, 1, true));
  tail.translate(0, 4.6, 0);
  const tailMaterial = light(0xffa256, 0.55);
  const warnMaterial = light(0xff4a36, 0.2);
  const ringMaterial = light(0xff6a48, 0.85);
  const ringShape = own(new RingGeometry(0.9, 1, 40));
  const meteors = Array.from({ length: 3 }, () => {
    const rock = new Mesh(parts.Meteor, rockPaint.material);
    const trail = new Mesh(tail, tailMaterial);
    const warn = new Mesh(beamShape, warnMaterial);
    const edge = new Mesh(ringShape, ringMaterial);
    const fill = new Mesh(ringShape, ringMaterial);
    edge.rotation.x = fill.rotation.x = -Math.PI / 2;
    root.add(rock, trail, warn, edge, fill);
    return { rock, trail, warn, edge, fill };
  });

  const p = new Object3D();
  const m = new Matrix4();
  const wing = new Matrix4();
  const q = new Quaternion();
  const zero = new Matrix4().makeScale(0, 0, 0);
  const shoulder = new Vector3();
  const one = new Vector3(1, 1, 1);

  function wind(flight: BalloonFlight, at: { x: number; y: number; z: number }, camera: { x: number; z: number }, dt: number): void {
    const { winds } = flight.course;
    seeds.forEach((s, i) => {
      // 모든 층의 바람결을 보여 주되 지금 높이 둘레를 더 촘촘히 둔다.
      const y = Math.max(5, Math.min(30, i % 3 ? at.y + 2 + (s.y - 0.5) * 11 : 5 + s.y * 24));
      const layer = layerAt(flight.course, y);
      const w = windOf(flight.course, layer, flight.time);
      const flow = toWorld(w, { x: 0, z: 0 });
      const speed = Math.hypot(flow.x, flow.z);
      const d = drift[i]!;
      d.x += flow.x * dt * 2.1;
      d.z += flow.z * dt * 2.1;
      const x = wrap(d.x - at.x, RANGE);
      const z = wrap(d.z - at.z, RANGE);
      const edge = Math.max(0, 1 - Math.hypot(x, z) / RANGE);
      p.position.set(at.x + x, y + Math.sin(d.x * 0.24 + i) * 0.35, at.z + z);
      p.rotation.set(0, Math.atan2(flow.x, flow.z), 0);
      // 카메라 코앞을 지나는 바람결은 화면을 가로막으므로 지운다.
      const lens = Math.hypot(at.x + x - camera.x, at.z + z - camera.z);
      const k = Math.min(1, edge * 3, Math.max(0, (lens - 9) / 6)) * (Math.hypot(x, z) < 4 ? 0 : 1);
      p.scale.set(k, k, k * s.l * (1.6 + speed * 0.5));
      p.updateMatrix();
      streaks.setMatrixAt(i, p.matrix);
      streaks.setColorAt(i, tones[winds.length === 2 && layer === 1 ? 2 : layer]!);
    });
    streaks.instanceMatrix.needsUpdate = true;
    if (streaks.instanceColor) streaks.instanceColor.needsUpdate = true;
  }

  function birds(flight: BalloonFlight, elapsed: number): void {
    plumage.emissiveIntensity = 0.15 - 0.09 * night.value;
    for (let f = 0; f < 2; f += 1) {
      const group = flight.flocks[f];
      for (let i = 0; i < GULLS; i += 1) {
        const slot = f * GULLS + i;
        if (!group?.active) {
          for (const mesh of [bodies, left, right]) mesh.setMatrixAt(slot, zero);
          continue;
        }
        const heading = toWorld({ u: group.du, v: group.dv }, { x: 0, z: 0 });
        const yaw = Math.atan2(heading.x, heading.z);
        const row = Math.ceil(i / 2);
        const side = (i % 2 ? 1 : -1) * row * 1.25;
        const place = toWorld(group, origin);
        q.setFromAxisAngle(UP, yaw);
        const at = new Vector3(side, Math.sin(elapsed * 2.4 + i) * 0.25, -row * 1.35).applyQuaternion(q);
        at.x += place.x; at.y += group.y + 4.5; at.z += place.z;
        m.compose(at, q, one);
        bodies.setMatrixAt(slot, m);
        const flap = Math.sin(elapsed * 11 + i * 1.7) * 0.75;
        for (const [mesh, dir] of [[left, 1], [right, -1]] as const) {
          wing.makeRotationZ(flap * dir);
          wing.setPosition(shoulder.set(dir * 0.11, 0.05, 0));
          mesh.setMatrixAt(slot, wing.premultiply(m));
        }
      }
    }
    for (const mesh of [bodies, left, right]) mesh.instanceMatrix.needsUpdate = true;
  }

  function showers(flight: BalloonFlight, elapsed: number): void {
    clouds.forEach((mesh, i) => {
      const c = flight.course.clouds[i];
      mesh.visible = c !== undefined;
      if (!c) {
        for (let j = 0; j < RAIN; j += 1) drops.setMatrixAt(i * RAIN + j, zero);
        return;
      }
      const spot = cloudAt(c, i, flight.time);
      const at = toWorld(spot, origin);
      mesh.position.set(at.x, spot.y, at.z);
      const floor = ground(at.x, at.z);
      for (let j = 0; j < RAIN; j += 1) {
        const a = j * 2.4;
        const r = Math.sqrt((j + 0.5) / RAIN) * (c.r - 0.4);
        const fall = (elapsed * 1.15 + j * 0.377) % 1;
        m.makeTranslation(at.x + Math.cos(a) * r, spot.y + (floor - spot.y) * fall, at.z + Math.sin(a) * r);
        drops.setMatrixAt(i * RAIN + j, m);
      }
    });
    drops.instanceMatrix.needsUpdate = true;
  }

  function stones(flight: BalloonFlight): void {
    const spec = flight.course.meteors;
    meteors.forEach((item, i) => {
      const rock = flight.meteors[i];
      const on = spec !== undefined && rock !== undefined;
      const fallTime = 1.05;
      const drop = on ? rock.age - (spec.warning - fallTime) : -1;
      item.warn.visible = item.edge.visible = item.fill.visible = on && !rock.done;
      item.rock.visible = item.trail.visible = on && drop > 0 && drop < fallTime + 0.5;
      if (!on) return;
      const at = toWorld(rock, origin);
      const k = Math.min(1, rock.age / spec.warning);
      item.warn.position.set(at.x, 1, at.z);
      item.warn.scale.set(spec.radius, 46, spec.radius);
      item.edge.position.set(at.x, flight.y + 1.2, at.z);
      item.edge.scale.setScalar(spec.radius);
      item.fill.position.copy(item.edge.position);
      item.fill.scale.setScalar(spec.radius * (2.2 - 1.2 * k));
      const y = flight.y + 1.5 + (fallTime - drop) * 38;
      item.rock.position.set(at.x, y, at.z);
      item.rock.rotation.set(rock.age * 5, rock.age * 3, 0);
      item.trail.position.copy(item.rock.position);
    });
  }

  return {
    root,
    reset(flight) {
      root.visible = true;
      lanterns.forEach((mesh, i) => {
        const at = flight.course.lanterns[i];
        mesh.visible = at !== undefined;
        if (!at) return;
        const w = toWorld(at, origin);
        mesh.position.set(w.x, at.y, w.z);
        mesh.scale.setScalar(0.8);
      });
    },
    update(flight, at, camera, dt, elapsed, reduced) {
      wind(flight, at, camera, reduced ? dt * 0.4 : dt);
      flight.course.lanterns.forEach((_, i) => {
        const mesh = lanterns[i]!;
        const passed = flight.lit[i] || (flight.next < 0 || i < flight.next);
        const current = i === flight.next;
        const size = passed ? 0 : current ? 1.75 + (reduced ? 0 : Math.sin(elapsed * 4) * 0.1) : 0.85;
        mesh.scale.setScalar(mesh.scale.x + (size - mesh.scale.x) * Math.min(1, dt * 9));
        mesh.visible = mesh.scale.x > 0.03;
        mesh.rotation.y = Math.atan2(at.x - mesh.position.x, at.z - mesh.position.z) + (reduced ? 0 : Math.sin(elapsed * 1.3 + i) * 0.35);
      });
      const current = flight.next >= 0 ? lanterns[flight.next] : undefined;
      beam.visible = halo.visible = current !== undefined;
      if (current) {
        const base = ground(current.position.x, current.position.z);
        beam.position.set(current.position.x, base, current.position.z);
        beam.scale.set(0.55, current.position.y - base + 16, 0.55);
        halo.position.copy(current.position);
        halo.rotation.y = Math.atan2(at.x - current.position.x, at.z - current.position.z);
        halo.scale.setScalar(1 + (reduced ? 0 : (elapsed * 0.7 % 1) * 0.5));
      }
      goal.visible = flight.open && !flight.result;
      if (goal.visible) {
        const w = toWorld(flight.target, origin);
        // 기둥 안에 들어서면 화면이 하얘지지 않게 옅어진다.
        goalLight.opacity = 0.14 * Math.min(1, Math.max(0.12, (Math.hypot(camera.x - w.x, camera.z - w.z) - 6) / 24));
        goal.position.set(w.x, ground(w.x, w.z), w.z);
        goal.scale.set(flight.course.target.radius, 26, flight.course.target.radius);
      }
      birds(flight, elapsed);
      showers(flight, elapsed);
      stones(flight);
    },
    dispose() {
      for (const item of owned) item.dispose();
    },
  };
}

function wrap(value: number, range: number): number {
  const span = range * 2;
  return ((value + range) % span + span) % span - range;
}
