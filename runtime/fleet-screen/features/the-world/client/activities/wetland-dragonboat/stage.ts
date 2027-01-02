import { Color, ExtrudeGeometry, Float32BufferAttribute, Group, Matrix4, Mesh, Shape, Vector3, type BufferGeometry, type InstancedMesh, type Sprite } from "three";
import { applyStorybookAtlas } from "../../engine/storybook.js";
import { createPaintKit } from "../../engine/regions/harbor/harbor-paint.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { setMarshBoatFootprint } from "../../engine/regions/wetland/grove.js";
import { DECK, JETTY, WATER, YAW, jettyGate, jettyRootV } from "../../engine/regions/wetland/marsh-layout.js";
import {
  pickActivityText, selectNearbyCompanions,
  type ActivityLocalizedText, type WorldActivityEngineContext, type WorldActivityEngineStage, type WorldMonggleLease,
  type WorldRideHandle, type WorldRidePose,
} from "../activity-contract.js";
import { marshUVToWorld, worldToMarshUV } from "../wetland-boat/boat-navigation.js";
import { CREW_LINES, DRAGONBOAT_COPY as copy, GRADE_LABEL } from "./copy.js";
import { CREW_NEED, EAST_YAW, GATE_UV, MOOR_UV, createCoursePoint, wrapAngle, type RaceTier } from "./course.js";
import {
  createDragonboatMaterials, createFog, flatPlane, hideInstance, instances, loadDragonboatParts, recolorHull,
  type DragonboatParts,
} from "./models.js";
import { beatDelta, createRace, racePlace, stepRace, type BoatTrack, type RaceState } from "./race.js";

const WETLAND = REGION_PLACEMENTS.wetland;
const RIDE_ID = "wetland-dragonboat-ride";
/** 노 젓는 자리. 앞에서부터 채우면 한 명일 때 배가 비어 보여 가운데부터 앉힌다. */
const SEATS = [-0.25, 1.25, 2.75, -1.75] as const;
const SEAT_Y = 0.52;
const HELM = new Vector3(0, 0.54, -3.8);
const DRUM_Z = -2.75;
const OAR_COUNT = SEATS.length * 2 * 3;
const RIPPLES = 14;
const GLIDE_SECONDS = 3;
const MOORINGS = ([[-1, 0.3], [-1, 4.2], [1, 4.2]] as const).map(([side, at]) => [
  JETTY.u + side * (JETTY.half - 0.2), JETTY.end + at,
] as const);

const gunwale = (z: number) => {
  const t = Math.abs(z) / 5.05;
  return { x: 1.1 - 1.12 * t ** 2.6, y: 0.8 + 0.62 * t ** 2.4 };
};
const PINS = SEATS.map((z) => ({ ...gunwale(z + 0.42), z: z + 0.42 }));
const ease = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

let active: { start(tier: RaceTier): boolean; stop(): void } | null = null;
export const startDragonboat = (tier: RaceTier) => active?.start(tier) ?? false;
export const stopDragonboat = () => active?.stop();

/** 산책로와 같은 널과 보로 짠 용선 나루 상판. */
function jettyDeck(bollards: InstancedMesh | null): BufferGeometry {
  const kit = createPaintKit();
  const root = jettyRootV(JETTY.u);
  const plank = (root - JETTY.end) / 20;
  const edge = (u: number) => jettyRootV(u) - 0.012;
  const farEdge = edge(JETTY.u + JETTY.half);

  // 산책로가 오른쪽으로 갈수록 멀어진다. 널의 두 긴 변은 평행하게 두고 맞닿는 끝만 곡선대로 자른다.
  function timber(color: number, half: number, from: number, to: number, top: number, depth: number) {
    const left = JETTY.u - half;
    const right = JETTY.u + half;
    const outline = new Shape().moveTo(right, from);
    if (from < edge(left)) outline.lineTo(left, from);
    if (to <= edge(left)) outline.lineTo(left, to);
    // 산책로 널 한 장(0.5m)마다 두 번씩 가장자리를 따라가며 양쪽 절단점을 보간한다.
    for (let u = left; u < right; u += 0.25) {
      const next = Math.min(right, u + 0.25);
      const a = edge(u);
      const b = edge(next);
      if (b <= from || a >= to) continue;
      const at = (v: number) => u + (next - u) * (v - a) / (b - a);
      if (a <= from) outline.lineTo(at(from), from);
      else outline.lineTo(u, a);
      if (b >= to) outline.lineTo(at(to), to);
    }
    outline.lineTo(right, Math.min(to, edge(right)));
    // 모따기는 원래 외곽선 안으로만 깎아 보행면과 산책로 이음새를 지킨다.
    const bevel = top === DECK ? 0.024 : 0;
    const board = new ExtrudeGeometry(outline, {
      depth: depth - 2 * bevel, bevelEnabled: bevel > 0, bevelSegments: 1,
      bevelThickness: bevel, bevelOffset: -bevel, bevelSize: bevel,
    });
    kit.geometry(board, color, [0, top - bevel, 0], [Math.PI / 2, 0, 0]);
  }

  timber(0x733e27, JETTY.half - 0.2, JETTY.end + 0.1, farEdge, DECK - 0.18, 0.32);
  const colors = [0xb27746, 0xa66f45, 0xdaa36a, 0xcf965c, 0xc98d56];
  for (let i = 0; JETTY.end + plank * i + 0.009 < farEdge; i++) {
    const v = JETTY.end + plank * i;
    timber(colors[i % colors.length]!, JETTY.half, v + 0.009, v + plank - 0.009, DECK, 0.2);
    for (const side of [-1, 1]) {
      const x = JETTY.u + side * (JETTY.half - 0.48);
      const z = v + plank / 2;
      if (z + 0.1 < edge(x)) kit.cylinder(0x51352b, [x, DECK, z], 0.039, 0.052, 0.02, 8);
    }
  }
  MOORINGS.forEach(([u, v], i) => {
    if (bollards) bollards.setMatrixAt(i, new Matrix4().makeRotationY(i * 2).setPosition(u, 0, v));
    else kit.cylinder(0x8a5233, [u, 1, v], 0.19, 0.24, 2);
  });
  const geometry = kit.build();
  geometry.deleteAttribute("aFx");
  // 나뭇결을 널의 긴 변에 맞추고 널마다 다른 부분을 골라 옹이가 줄지어 보이지 않게 한다.
  const position = geometry.getAttribute("position");
  const uv = new Float32BufferAttribute(new Float32Array(position.count * 2), 2);
  for (let i = 0; i < position.count; i += 1) {
    const x = (position.getX(i) - JETTY.u) / (2 * JETTY.half);
    const row = (position.getZ(i) - JETTY.end) / plank;
    const board = Math.floor(row);
    const u = 256 + (board % 2 ? -1 : 1) * 396 * x + (board * 47 % 90) - 45;
    const v = 12 + (board * 59 % 164) + (row - board) * 64;
    uv.setXY(i, u / 1024, v / 1024);
  }
  geometry.setAttribute("uv", uv);
  return geometry;
}

interface Hull {
  readonly group: Group;
  readonly wake: Mesh;
  /** 노의 앞뒤 각도와 잠긴 정도. */
  sweep: number;
  dip: number;
}

interface CrewMember {
  readonly lease: WorldMonggleLease;
  readonly seat: number;
}

export function createDragonboatStage(host: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  root.name = "wetland-dragonboat";
  const scenery = new Group();
  scenery.position.set(WETLAND.x, 0, WETLAND.z);
  scenery.rotation.y = YAW;
  const raceGroup = new Group();
  raceGroup.visible = false;
  root.add(scenery, raceGroup);
  const materials = createDragonboatMaterials();
  const fog = createFog(materials);
  root.add(fog);
  const wakeGeometry = flatPlane(5.4, 12.5);
  const rippleGeometry = flatPlane(2, 2);
  const whirlGeometry = flatPlane(1, 1);

  const makeHull = (): Hull => {
    const group = new Group();
    group.rotation.order = "YXZ";
    const wake = new Mesh(wakeGeometry, materials.wake.clone());
    wake.renderOrder = 2;
    return { group, wake, sweep: 0.5, dip: -0.12 };
  };
  const boat = makeHull();
  const rivals = [makeHull(), makeHull()];
  // 배 자국은 선체와 함께 기울면 한쪽이 물에 잠긴다. 따로 두고 늘 수면에 눕힌다.
  root.add(boat.group, boat.wake);
  for (const rival of rivals) raceGroup.add(rival.group, rival.wake);

  let parts: DragonboatParts | null = null;
  let disposed = false;
  let bollards: InstancedMesh | null = null;
  let oars: InstancedMesh | null = null;
  let frogs: InstancedMesh | null = null;
  let buoys: InstancedMesh | null = null;
  let buoyGlow: InstancedMesh | null = null;
  let pads: InstancedMesh | null = null;
  let drum: Mesh | null = null;
  let pearl: Mesh | null = null;
  const whirls = [0, 1, 2].map(() => {
    const mesh = new Mesh(whirlGeometry, materials.whirl);
    mesh.renderOrder = 1;
    mesh.visible = false;
    raceGroup.add(mesh);
    return mesh;
  });
  const ripples = instances(rippleGeometry, materials.ripple, RIPPLES);
  const rippleTint = new Color();
  for (let i = 0; i < RIPPLES; i += 1) ripples.setColorAt(i, rippleTint.setScalar(0));
  ripples.renderOrder = 2;
  root.add(ripples);
  const rippleState = Array.from({ length: RIPPLES }, () => ({ x: 0, z: 0, age: 9, size: 1 }));
  let rippleCursor = 0;

  // 배 위에 뜨는 박자 고리. 좁아지는 고리가 바탕 고리에 겹칠 때 북을 친다.
  const cue = new Group();
  const target = materials.sprite("target");
  const cues: Sprite[] = [materials.sprite("cue"), materials.sprite("cue")];
  const grade = materials.sprite("target");
  grade.renderOrder = 41;
  grade.visible = false;
  cue.add(target, ...cues, grade);
  cue.visible = false;
  root.add(cue);
  // 젓는 동안의 외침은 배 양옆에 띄운다. 말풍선은 박자 고리를 가린다.
  const shouts = SEATS.map(() => {
    const sprite = materials.sprite("cue");
    sprite.visible = false;
    root.add(sprite);
    return { sprite, age: 9 };
  });

  const rivalHulls: (Mesh | null)[] = [null, null];
  let ghostHull: Mesh | null = null;

  void loadDragonboatParts().then((loaded) => {
    if (disposed) return;
    applyStorybookAtlas(materials.lacquer);
    parts = loaded;
    const solid = (mesh: Mesh, shadow = true) => {
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      return mesh;
    };
    drum = solid(new Mesh(loaded.drum, materials.lacquer));
    drum.position.set(0, 0.1, DRUM_Z);
    pearl = new Mesh(loaded.pearl, materials.pearl);
    boat.group.add(solid(new Mesh(loaded.hull, materials.lacquer)), drum, pearl);
    [0.99, 0.74].forEach((hue, i) => {
      const hull = solid(new Mesh(recolorHull(loaded.hull, hue), materials.lacquer), false);
      rivalHulls[i] = hull;
      rivals[i]!.group.add(hull);
    });
    ghostHull = new Mesh(loaded.hull, materials.ghost);
    ghostHull.renderOrder = 5;
    rivals[0]!.group.add(ghostHull);

    const landing = new Group();
    landing.position.set(JETTY.u, DECK, jettyGate.v);
    landing.scale.setScalar(jettyGate.scale);
    landing.add(solid(new Mesh(loaded.landing, materials.lacquer)), new Mesh(loaded.landingGlow, materials.glow));
    const post = solid(new Mesh(loaded.drumPost, materials.lacquer));
    post.position.set(JETTY.u + JETTY.half - 1.25, DECK, JETTY.end + 0.42);
    const gate = new Group();
    gate.position.set(GATE_UV.u, WATER, GATE_UV.v);
    gate.rotation.y = Math.PI / 2;
    gate.scale.setScalar(1.3);
    gate.add(solid(new Mesh(loaded.gate, materials.lacquer)), new Mesh(loaded.gateGlow, materials.glow));
    if (loaded.bollard) {
      bollards = instances(loaded.bollard, materials.lacquer, MOORINGS.length);
      scenery.add(solid(bollards));
    }
    scenery.add(landing, post, gate, solid(new Mesh(jettyDeck(bollards), materials.lacquer)));

    oars = instances(loaded.oar, materials.lacquer, OAR_COUNT);
    oars.castShadow = true;
    frogs = instances(loaded.frog, materials.lacquer, SEATS.length * rivals.length);
    const tint = new Color();
    // 한 배 안에서도 연두·청록·황금빛 등이 번갈아 보이게 한다.
    const frogTints = [0xffffbc, 0x86faff, 0xffce91, 0xb3ebcc, 0x8acbff, 0xffeab2, 0xafff9d, 0xcfdbff];
    for (let i = 0; i < frogs.count; i += 1) frogs.setColorAt(i, tint.setHex(frogTints[i % frogTints.length]!));
    buoys = instances(loaded.buoy, materials.lacquer, 64);
    buoyGlow = instances(loaded.buoyGlow, materials.glow, 64);
    pads = instances(loaded.pad, materials.lacquer, 8);
    root.add(oars);
    raceGroup.add(frogs, buoys, buoyGlow, pads);
    if (race) layOutCourse(race);
  }).catch((error: unknown) => console.warn("[the-world] Failed to load the dragon boat", error));

  let race: RaceState | null = null;
  let crew: CrewMember[] = [];
  let lastCrewIds: readonly string[] = [];
  /** 자리가 없거나 늦게 온 동행. 물 위로 따라오지 않게 나루에서 기다린다. */
  let waiting: WorldMonggleLease[] = [];
  let night = 0;
  let snow = false;
  let fogAmount = 0;
  let clock = 0;
  let finishDelay = -1;
  let gradeAge = 9;
  let drumAge = 9;
  let lineAt = -9;
  let chatting = false;
  let shoutAt = -9;
  let turnLean = 0;
  let lastHit: boolean | undefined;
  let padDip = -1;
  let padDipAge = 9;
  let banner: ActivityLocalizedText = copy.banner;

  const at = createCoursePoint();
  const m = new Matrix4();
  const pin = new Matrix4();
  const spin = new Matrix4();
  const v = new Vector3();
  const moor = marshUVToWorld(MOOR_UV.u, MOOR_UV.v, { x: 0, z: 0 });
  const cam = { dist: 10.4, pitch: 0.27, fov: 50, followYawStrength: 3.2, targetHeight: 1.7 };
  const pose = { x: moor.x, y: WATER, z: moor.z, yaw: EAST_YAW, seatHeight: HELM.y, speed: 0, roll: 0, pitch: 0, playerPose: "sit", camera: cam } satisfies WorldRidePose;

  const calm = () => (host.isReducedMotion() ? 0.25 : 1);
  const say = (lines: readonly ActivityLocalizedText[]) => {
    crew.forEach(({ lease }, i) => {
      lease.setLabelHidden(false);
      lease.speak(pickActivityText(lines[(i + Math.floor(clock)) % lines.length]!, host.getLocale()), 1.7);
    });
    lineAt = clock;
    chatting = true;
  };
  const shout = (lines: readonly ActivityLocalizedText[], color: string, everyone = false) => {
    if (!everyone && clock - shoutAt < 1.6) return;
    shoutAt = clock;
    const only = Math.floor(clock * 7) % Math.max(1, crew.length);
    crew.forEach(({ seat }, i) => {
      if (!everyone && i !== only) return;
      const slot = shouts[seat]!;
      slot.age = 0;
      slot.sprite.material = materials.label(pickActivityText(lines[(i + Math.floor(clock)) % lines.length]!, host.getLocale()), color);
    });
  };

  function placeTrack(hull: Hull, track: BoatTrack, course: RaceState["course"]): void {
    course.sample(track.s, at);
    hull.group.position.x = at.x + Math.cos(at.yaw) * track.lat;
    hull.group.position.z = at.z - Math.sin(at.yaw) * track.lat;
    hull.group.rotation.y = at.yaw + track.heading;
  }

  function float(hull: Hull, speed: number, seed: number): void {
    const k = calm();
    hull.group.position.y = WATER + (Math.sin(clock * 1.6 + seed) * 0.035 + speed * 0.008) * k;
    hull.group.rotation.x = (Math.cos(clock * 1.15 + seed) * 0.012 - speed * 0.005) * k;
    hull.group.rotation.z = Math.sin(clock * 1.3 + seed * 2) * 0.02 * k;
    const wake = hull.wake.material as typeof materials.wake;
    wake.opacity = Math.min(0.85, Math.max(0, speed - 0.6) * 0.17) * (1 - night * 0.55);
    hull.wake.visible = hull.group.visible && wake.opacity > 0.01;
    const yaw = hull.group.rotation.y;
    hull.wake.position.set(hull.group.position.x - Math.sin(yaw) * 2.6, WATER + 0.05, hull.group.position.z - Math.cos(yaw) * 2.6);
    hull.wake.rotation.y = yaw;
    hull.wake.scale.set(1, 1, 0.7 + speed * 0.06);
  }

  function setOars(hull: Hull, first: number, filled: readonly boolean[], tangle: number): void {
    if (!oars) return;
    hull.group.updateMatrixWorld();
    for (let seat = 0; seat < SEATS.length; seat += 1) {
      for (const side of [1, -1] as const) {
        const index = first + seat * 2 + (side > 0 ? 0 : 1);
        if (!filled[seat]) {
          hideInstance(oars, index);
          continue;
        }
        const p = PINS[seat]!;
        // 엉키면 노마다 제멋대로 흔들린다.
        const wild = tangle * Math.sin(clock * 15 + index * 2.4);
        const sweep = hull.sweep + wild * 0.55;
        const dip = hull.dip + tangle * Math.abs(Math.sin(clock * 11 + index * 1.7)) * 0.42;
        m.multiplyMatrices(hull.group.matrixWorld, pin.makeTranslation(side * p.x, p.y, p.z));
        m.multiply(spin.makeRotationY(side > 0 ? -sweep : Math.PI + sweep));
        m.multiply(spin.makeRotationZ(dip));
        oars.setMatrixAt(index, m);
      }
    }
    oars.instanceMatrix.needsUpdate = true;
  }

  function ripple(x: number, z: number, size: number): void {
    const slot = rippleState[rippleCursor]!;
    rippleCursor = (rippleCursor + 1) % RIPPLES;
    slot.x = x;
    slot.z = z;
    slot.size = size;
    slot.age = 0;
  }

  function splashOars(power: number): void {
    boat.group.updateMatrixWorld();
    for (const { seat } of crew) {
      const p = PINS[seat]!;
      for (const side of [1, -1]) {
        v.set(side * (p.x + 2), 0, p.z + 0.4).applyMatrix4(boat.group.matrixWorld);
        ripple(v.x, v.z, 0.5 + power * 0.7);
        if (power >= 1 && calm() === 1) host.spawnTrailSparkle(v.x, WATER + 0.25, v.z, night > 0.3 ? 0x9ffff0 : 0xe8ffff, 0.5);
      }
    }
  }

  function layOutCourse(state: RaceState): void {
    if (!buoys || !buoyGlow || !pads) return;
    const { course, tier } = state;
    const spacing = course.length / Math.min(30, Math.round(course.length / 7.5));
    let n = 0;
    for (let s = 0; s < course.length - 1; s += spacing) {
      course.sample(s, at);
      for (const side of [1, -1]) {
        const lat = side * (at.halfWidth + 1.75);
        const x = at.x + Math.cos(at.yaw) * lat;
        const z = at.z - Math.sin(at.yaw) * lat;
        const uv = worldToMarshUV(x, z, { u: 0, v: 0 });
        // 연꽃문 기둥과 출발 때 빠져나오는 길은 비운다.
        if (Math.abs(uv.u - GATE_UV.u) < 4 && Math.abs(uv.v - GATE_UV.v) > 6) continue;
        if (uv.v > -16 && uv.u > 2 && uv.u < 15 && tier < 3) continue;
        if (n >= buoys.count) break;
        m.makeRotationY(n * 1.7);
        m.setPosition(x, WATER + 0.02, z);
        buoys.setMatrixAt(n, m);
        buoyGlow.setMatrixAt(n, m);
        n += 1;
      }
    }
    for (let i = n; i < buoys.count; i += 1) {
      hideInstance(buoys, i);
      hideInstance(buoyGlow, i);
    }
    buoys.instanceMatrix.needsUpdate = true;
    buoyGlow.instanceMatrix.needsUpdate = true;
    let whirl = 0;
    for (const mesh of whirls) mesh.visible = false;
    for (let i = 0; i < pads.count; i += 1) hideInstance(pads, i);
    for (const h of course.hazards) {
      if (h.kind !== "whirl") continue;
      const mesh = whirls[whirl];
      if (!mesh) break;
      whirl += 1;
      course.sample(h.s, at);
      mesh.position.set(at.x + Math.cos(at.yaw) * h.lat, WATER + 0.06, at.z - Math.sin(at.yaw) * h.lat);
      mesh.scale.setScalar(h.radius * 2.7);
      mesh.visible = true;
    }
    if (rivalHulls[0]) rivalHulls[0].visible = tier < 3;
    if (ghostHull) ghostHull.visible = tier === 3;
    rivals[1]!.group.visible = tier < 3;
    for (const rival of rivals) rival.wake.visible = false;
  }

  function animateCourse(state: RaceState, dt: number): void {
    for (const mesh of whirls) mesh.rotation.y += dt * 2.6 * calm();
    if (!pads) return;
    padDipAge += dt;
    state.course.hazards.forEach((h, i) => {
      if (h.kind !== "pad" || !pads) return;
      state.course.sample(h.s, at);
      const dip = i === padDip ? Math.max(0, 1 - padDipAge / 1.6) * Math.sin(Math.min(1, padDipAge * 5) * Math.PI * 0.5) : 0;
      m.makeRotationY(i * 2.2);
      spin.makeScale(0.88, 0.88, 0.88);
      m.multiply(spin);
      m.setPosition(
        at.x + Math.cos(at.yaw) * h.lat,
        WATER + 0.02 + Math.sin(clock * 1.2 + i) * 0.03 * calm() - dip * 0.5,
        at.z - Math.sin(at.yaw) * h.lat,
      );
      pads.setMatrixAt(i, m);
    });
    pads.instanceMatrix.needsUpdate = true;
  }

  function animateRivals(state: RaceState): void {
    state.rivals.forEach((track, i) => {
      const hull = rivals[i]!;
      placeTrack(hull, track, state.course);
      float(hull, track.speed, 3 + i * 2);
      const p = (clock / (i ? 1.02 : 0.92)) % 1;
      hull.sweep = p < 0.5 ? 0.55 - ease(p * 2) * 1.1 : -0.55 + ease(p * 2 - 1) * 1.1;
      hull.dip = p < 0.5 ? -0.42 : -0.1;
      const rowing = state.tier < 3;
      setOars(hull, SEATS.length * 2 * (i + 1), SEATS.map(() => rowing), 0);
      if (!frogs) return;
      for (let seat = 0; seat < SEATS.length; seat += 1) {
        const index = i * SEATS.length + seat;
        if (!rowing) {
          hideInstance(frogs, index);
          continue;
        }
        pin.makeTranslation(0, SEAT_Y, SEATS[seat]!);
        m.multiplyMatrices(hull.group.matrixWorld, pin);
        m.multiply(spin.makeRotationX(hull.sweep * 0.32));
        frogs.setMatrixAt(index, m);
      }
      frogs.instanceMatrix.needsUpdate = true;
    });
    if (state.tier === 3) for (let i = SEATS.length * 4; i < OAR_COUNT; i += 1) if (oars) hideInstance(oars, i);
  }

  function animateBoat(state: RaceState | null, dt: number): void {
    if (state) {
      const next = Math.max(0.12, beatDelta(state));
      const pull = 0.4;
      if (state.strokeAge < pull) {
        const t = ease(state.strokeAge / pull);
        boat.sweep = 0.58 - 1.2 * t;
        boat.dip = -0.44;
      } else {
        // 다음 박에 맞춰 노를 앞으로 돌려놓는다.
        const t = 1 - Math.exp(-dt / Math.max(0.04, next * 0.35));
        boat.sweep += (0.58 - boat.sweep) * t;
        boat.dip += (-0.1 - boat.dip) * Math.min(1, dt * 14);
      }
    } else {
      // 댄 동안에는 노를 뱃전에 나란히 접어 둔다.
      boat.sweep = -1.32;
      boat.dip = 0.05;
    }
    const filled = SEATS.map((_, i) => (state ? crew.some((c) => c.seat === i) : true));
    setOars(boat, 0, filled, state?.tangle ?? 0);
    drumAge += dt;
    if (drum) {
      const hit = Math.max(0, 1 - drumAge * 6);
      drum.scale.set(1 + hit * 0.12, 1 - hit * 0.16, 1 + hit * 0.12);
    }
    if (pearl) {
      const glow = state ? state.sync : 0.35;
      pearl.position.set(0, 2.5 + Math.sin(clock * 2.1) * 0.07 * calm(), 6.95);
      pearl.scale.setScalar(0.75 + glow * 0.6);
      pearl.rotation.y = clock * 0.8 * calm();
    }
    if (snow && !state) boat.wake.visible = false;
  }

  function animateCue(state: RaceState): void {
    const show = state.phase !== "done";
    cue.visible = true;
    cue.position.copy(v.set(0, 2.95, -2.2).applyMatrix4(boat.group.matrixWorld));
    target.visible = show;
    const flash = Math.max(0, 1 - gradeAge * 4);
    target.scale.setScalar(1.4 * (1 + flash * 0.25));
    target.material.color.setHex(gradeAge < 0.35 ? (lastHit ? 0xffd766 : 0xff6a5c) : 0xf4ffff);
    cues.forEach((sprite, i) => {
      const delta = beatDelta(state, i);
      const t = delta / 0.95;
      sprite.visible = show && t > -0.12 && t < 1;
      sprite.scale.setScalar(1.4 * (1 + Math.max(0, t) * 1.7));
      sprite.material.opacity = Math.min(1, (1 - t) * 2.2) * (i ? 0.55 : 1);
      sprite.material.color.setHex(0x5ff5dd);
    });
    grade.visible = gradeAge < 0.55;
    grade.position.y = 0.06 + gradeAge * 0.35 * calm();
    grade.material.opacity = Math.min(1, (0.55 - gradeAge) * 5);
  }

  function animateShouts(dt: number): void {
    shouts.forEach((slot, seat) => {
      slot.age += dt;
      slot.sprite.visible = slot.age < 0.95 && race !== null;
      if (!slot.sprite.visible) return;
      const pop = Math.min(1, slot.age * 9);
      v.set(seat % 2 ? -2.7 : 2.7, 1.35 + slot.age * 0.5 * calm(), SEATS[seat]! - 0.6).applyMatrix4(boat.group.matrixWorld);
      slot.sprite.position.copy(v);
      slot.sprite.scale.set(slot.sprite.material.userData.aspect * 0.6 * pop, 0.6 * pop, 1);
    });
  }

  function releaseCrew(): void {
    for (const { lease } of crew) lease.release();
    for (const lease of waiting) lease.release();
    crew = [];
    waiting = [];
  }

  function clearRace(): void {
    race = null;
    finishDelay = -1;
    raceGroup.visible = false;
    cue.visible = false;
    fogAmount = 0;
    fog.visible = false;
    setMarshBoatFootprint(false, 0, 0, -1, 0);
    boat.group.position.set(moor.x, WATER, moor.z);
    boat.group.rotation.y = EAST_YAW;
    if (oars) {
      for (let i = SEATS.length * 2; i < OAR_COUNT; i += 1) hideInstance(oars, i);
      oars.instanceMatrix.needsUpdate = true;
    }
  }

  function boardCrew(): boolean {
    const spot = marshUVToWorld(JETTY.u, JETTY.end + 2.2, { x: 0, z: 0 });
    const resting = host.getRestingMonggles({ nearX: spot.x, nearZ: spot.z });
    // 바로 다시 할 때는 방금 함께 탄 사령관이 아직 배 곁에 없을 수 있다.
    const picked = [
      ...resting.filter((r) => r.isCompanion && r.leasedByActivityId === null && lastCrewIds.includes(r.id)),
      ...selectNearbyCompanions(resting, CREW_NEED),
    ];
    const ids = [...new Set(picked.map((r) => r.id))].slice(0, SEATS.length);
    for (const id of ids) {
      const lease = host.borrowMonggle(id, { includeCompanions: true, onRevoked: () => onRevoked(id) });
      if (!lease) continue;
      const seat = crew.length;
      const member = { lease, seat };
      const seatPose = { x: 0, y: 0, z: 0, yaw: 0, roll: 0, pitch: 0, pose: "sit" as const };
      const phase = seat * 1.9;
      const from = lease.getPosition() ?? spot;
      const boardedAt = clock + seat * 0.18;
      const mounted = lease.attach(() => {
        if (!race) return null;
        const tangle = race.tangle;
        v.set(Math.sin(clock * 13 + phase) * 0.07 * tangle, SEAT_Y, SEATS[seat]! + boat.sweep * 0.16).applyMatrix4(boat.group.matrixWorld);
        // 서 있던 자리에서 배로 폴짝 뛰어오른다.
        const hop = ease(clamp01((clock - boardedAt) / 0.9));
        seatPose.x = from.x + (v.x - from.x) * hop;
        seatPose.y = DECK + (v.y - DECK) * hop + Math.sin(hop * Math.PI) * 1.5;
        seatPose.z = from.z + (v.z - from.z) * hop;
        seatPose.yaw = boat.group.rotation.y + Math.sin(clock * 12 + phase) * 0.5 * tangle;
        seatPose.pitch = boat.group.rotation.x + boat.sweep * 0.3 * calm();
        seatPose.roll = boat.group.rotation.z + Math.sin(clock * 14 + phase) * 0.22 * tangle;
        return seatPose;
      }, { exit: () => marshUVToWorld(JETTY.u - 1.3 + (seat % 2) * 2.4, JETTY.end + 3.4 + Math.floor(seat / 2) * 1.7, { x: 0, z: 0 }) });
      if (!mounted) {
        lease.release();
        continue;
      }
      lease.setLabelHidden(true);
      crew.push(member);
    }
    if (crew.length > 0) {
      resting.filter((r) => r.isCompanion && !crew.some((c) => c.lease.actorId === r.id)).forEach((r, i) => {
        const lease = host.borrowMonggle(r.id, { includeCompanions: true });
        if (!lease) return;
        const place = marshUVToWorld(JETTY.u - 1.5 + (i % 3) * 1.5, JETTY.end + 5.4 + Math.floor(i / 3) * 1.5, { x: 0, z: 0 });
        lease.moveTo(place.x, place.z, { faceX: moor.x, faceZ: moor.z });
        waiting.push(lease);
      });
    }
    lastCrewIds = crew.map((c) => c.lease.actorId);
    return crew.length > 0;
  }

  function onRevoked(id: string): void {
    crew = crew.filter((c) => c.lease.actorId !== id);
    if (!race) return;
    if (crew.length > 0) {
      host.pushToast(copy.crewLeft);
      return;
    }
    // 노 저을 사람이 없으면 기록 없이 나루로 돌아간다.
    if (race.phase === "done") return;
    host.pushToast(copy.crewGone);
    host.challenge.cancel();
    host.stopRide();
  }

  function report(state: RaceState): void {
    let i = state.nextBeat;
    while (i > 0 && state.beats[i - 1]! > state.time) i -= 1;
    while (state.beats[i]! <= state.time) i += 1;
    const period = state.time < 0 ? 0.95 : (state.beats[i] ?? 0) - (state.beats[i - 1] ?? 0);
    const missed = state.misses > 2 || state.bumps > 0;
    const last = state.player.s > (state.course.laps - 1) * state.course.length;
    host.challenge.progress({
      goal: last ? copy.lastLap : state.tier === 3 && racePlace(state) > 1 ? copy.chase : undefined,
      elapsed: Math.max(0, state.time),
      rank: { value: racePlace(state), of: state.rivals.length + 1 },
      distance: Math.max(0, state.course.distance - state.player.s),
      count: { value: Math.round(state.sync * 100), max: 100, label: copy.sync },
      beat: { count: i, period: Math.max(0.2, period), hit: lastHit },
      perfect: state.tier < 3 ? !missed : undefined,
    });
  }

  const ride: WorldRideHandle = {
    id: RIDE_ID,
    bannerLabel: copy.banner,
    getBannerText: () => banner,
    step(input) {
      const state = race;
      if (!state) return null;
      const dt = Math.min(0.1, input.dt);
      if (input.actionEdge) {
        drumAge = 0;
        host.playSfx("drum");
      }
      if (chatting && clock - lineAt > 1.8) {
        // 말할 때만 이름표를 띄워 박자 고리를 가리지 않는다.
        chatting = false;
        for (const { lease } of crew) lease.setLabelHidden(true);
      }
      const events = stepRace(state, { turn: Math.sign(input.turn), drum: input.actionEdge && state.time > -0.3 }, dt);
      placeTrack(boat, state.player, state.course);
      if (state.phase === "ready") {
        // 나루에서 출발선으로 미끄러져 나간다.
        const t = ease(clamp01((state.time + 4.2) / GLIDE_SECONDS));
        boat.group.position.x = moor.x + (boat.group.position.x - moor.x) * t;
        boat.group.position.z = moor.z + (boat.group.position.z - moor.z) * t;
        boat.group.rotation.y = EAST_YAW + wrapAngle(boat.group.rotation.y - EAST_YAW) * t;
      }
      float(boat, state.player.speed, 0);
      turnLean += (input.turn * Math.min(1, state.player.speed / 5) - turnLean) * Math.min(1, dt * 4);
      boat.group.rotation.z += turnLean * 0.055 * calm();
      const surge = Math.max(0, 1 - state.strokeAge * 3) * state.strokePower;
      boat.group.rotation.x -= surge * 0.018 * calm();

      gradeAge += dt;
      if (events.countdown !== null) {
        host.playSfx(events.countdown === 0 ? "cheer" : "select");
        if (events.countdown === 3) say(CREW_LINES.ready);
      }
      if (events.graded) {
        gradeAge = 0;
        lastHit = events.graded !== "miss";
        grade.material = materials.label(
          pickActivityText(GRADE_LABEL[events.graded], host.getLocale()),
          events.graded === "perfect" ? "#ffd84d" : events.graded === "good" ? "#8ff7e2" : "#ff8a76",
        );
        grade.scale.set(grade.material.userData.aspect * 0.58, 0.58, 1);
        if (events.graded === "miss") {
          for (const { lease } of crew) lease.emote("twirl", 0.7);
          shout(CREW_LINES.miss, "#ffb3a4");
        } else splashOars(events.graded === "perfect" ? 1 : 0.55);
      }
      if (events.surge) {
        shout(CREW_LINES.surge, "#d9fff7", true);
        host.playSfx("splash");
        if (calm() === 1) {
          v.set(0, 0.6, 6.2).applyMatrix4(boat.group.matrixWorld);
          host.spawnBurst(v.x, v.y, v.z, 0xc9fff6, 12);
        }
      }
      if (events.bumped) {
        host.playSfx("pop");
        shout(CREW_LINES.bump, "#ffd9a8");
        if (events.bumped === "pad") {
          padDip = events.bumpedHazard;
          padDipAge = 0;
        }
        v.set(0, 0.4, 3.6).applyMatrix4(boat.group.matrixWorld);
        host.spawnBurst(v.x, v.y, v.z, events.bumped === "pad" ? 0xffa6cd : 0xd8fbff, 10);
      }
      if (events.lap) {
        host.playSfx("chime");
        host.pushToast(copy.lastLap);
      }
      if (events.finished) {
        finishDelay = 1.7;
        host.playSfx(state.won ? "cheer" : "echo");
        say(state.won ? CREW_LINES.win : CREW_LINES.lose);
        if (state.won) {
          host.triggerPlayerEmote("cheer");
          for (const { lease } of crew) lease.emote("cheer", 2.4);
          for (const lease of waiting) lease.emote("cheer", 2.4);
          for (const [dx, color] of [[-2.4, 0xffd766], [0, 0xff8fbd], [2.4, 0x7ff5e0]] as const) {
            v.set(dx, 2.6, 2).applyMatrix4(boat.group.matrixWorld);
            host.spawnBurst(v.x, v.y, v.z, color, 16);
          }
        }
      }
      if (finishDelay > 0) {
        finishDelay -= dt;
        if (finishDelay <= 0) finish(state);
      } else if (state.phase !== "done") report(state);

      boat.group.updateMatrixWorld();
      v.copy(HELM).applyMatrix4(boat.group.matrixWorld);
      pose.x = v.x;
      pose.y = v.y - HELM.y;
      pose.z = v.z;
      pose.yaw = boat.group.rotation.y;
      pose.speed = state.player.speed;
      pose.roll = boat.group.rotation.z;
      pose.pitch = boat.group.rotation.x;
      const pace = Math.min(1, state.player.speed / 7);
      cam.dist = 10.4 + pace * 1.2;
      cam.fov = 49 + pace * 6;
      cam.pitch = 0.27 - pace * 0.03;
      const uv = worldToMarshUV(boat.group.position.x, boat.group.position.z, { u: 0, v: 0 });
      const sy = Math.sin(pose.yaw);
      const cy = Math.cos(pose.yaw);
      setMarshBoatFootprint(true, uv.u, uv.v, (sy - cy) * Math.SQRT1_2, (sy + cy) * Math.SQRT1_2);
      return pose;
    },
    onDismount() {
      releaseCrew();
      clearRace();
      const spot = marshUVToWorld(JETTY.u - 0.6, JETTY.end + 1.7, { x: 0, z: 0 });
      return { x: spot.x, z: spot.z, yaw: EAST_YAW - Math.PI / 2 };
    },
  };

  function finish(state: RaceState): void {
    const total = state.hits + state.misses;
    host.challenge.finish({
      success: state.won,
      perfect: state.perfectRun,
      stats: [
        { label: copy.place, value: `${racePlace(state)} / ${state.rivals.length + 1}` },
        { label: copy.onBeat, value: `${state.hits} / ${total}` },
        { label: copy.time, value: `${Math.floor(state.time / 60)}:${(state.time % 60).toFixed(1).padStart(4, "0")}` },
      ],
    });
  }

  const controls = {
    start(tier: RaceTier): boolean {
      if (!parts) return false;
      race = createRace(tier);
      // 결과 화면에서 바로 다시 시작하면 배와 사령관이 그대로 타고 있다.
      const seated = host.getActiveRideId() === RIDE_ID && crew.length > 0;
      if (!seated && !boardCrew()) {
        clearRace();
        host.pushToast(copy.noCrew);
        return false;
      }
      chatting = false;
      gradeAge = 9;
      lastHit = undefined;
      finishDelay = -1;
      layOutCourse(race);
      raceGroup.visible = true;
      banner = copy.banner;
      if (seated || host.startRide(ride)) return true;
      releaseCrew();
      clearRace();
      return false;
    },
    stop(): void {
      if (host.getActiveRideId() === RIDE_ID) host.stopRide();
      releaseCrew();
      if (race) clearRace();
    },
  };
  active = controls;
  clearRace();

  return {
    root,
    culling: { x: WETLAND.x, z: WETLAND.z, showDistance: WETLAND.radius + 120, hideDistance: WETLAND.radius + 150 },
    update(frame) {
      clock += frame.dt;
      night = frame.night;
      snow = frame.weather === "snow";
      materials.glow.color.setScalar(0.92 + night * 0.75);
      materials.pearl.color.setScalar(0.9 + night * 0.6);
      materials.ghost.uniforms.uTime!.value = clock * calm();
      const riding = race !== null && host.getActiveRideId() === RIDE_ID;
      if (!riding) {
        if (race) controls.stop();
        float(boat, 0, 0);
      } else if (race) {
        animateCourse(race, frame.dt);
        animateRivals(race);
      }
      animateBoat(riding ? race : null, frame.dt);
      if (riding && race) animateCue(race);
      animateShouts(frame.dt);

      fogAmount += ((riding && race?.tier === 3 ? 1 : 0) - fogAmount) * Math.min(1, frame.dt * 1.2);
      fog.visible = fogAmount > 0.02;
      if (fog.visible) {
        fog.position.set(boat.group.position.x, WATER - 0.5, boat.group.position.z);
        for (const shell of materials.fog) {
          shell.uniforms.uAlpha!.value = fogAmount * 0.5;
          shell.uniforms.uTime!.value = clock * calm();
        }
      }
      rippleState.forEach((slot, i) => {
        slot.age += frame.dt;
        const t = slot.age / 1.1;
        if (t >= 1) {
          hideInstance(ripples, i);
          return;
        }
        const r = slot.size * (0.35 + 1.0 * ease(t));
        m.makeScale(r, 1, r);
        m.setPosition(slot.x, WATER + 0.04, slot.z);
        ripples.setMatrixAt(i, m);
        // 퍼질수록 옅어지고 밤에는 물빛에 묻힌다.
        ripples.setColorAt(i, rippleTint.setHex(0xbfeef0).multiplyScalar((1 - t) ** 1.4 * (0.5 - night * 0.3)));
      });
      ripples.instanceMatrix.needsUpdate = true;
      if (ripples.instanceColor) ripples.instanceColor.needsUpdate = true;
    },
    onCommand(command) {
      if (command === "world-leave") controls.stop();
    },
    dispose() {
      disposed = true;
      controls.stop();
      if (active === controls) active = null;
      setMarshBoatFootprint(false, 0, 0, -1, 0);
      for (const hull of [boat, ...rivals]) (hull.wake.material as typeof materials.wake).dispose();
      bollards?.dispose();
      materials.dispose();
      if (parts) for (const geometry of Object.values(parts)) geometry.dispose();
      for (const hull of rivalHulls) hull?.geometry.dispose();
      for (const geometry of [wakeGeometry, rippleGeometry, whirlGeometry]) geometry.dispose();
    },
  };
}
