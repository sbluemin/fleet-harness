import { Color, Euler, Group, Mesh, Vector3 } from "three";
import { applyStorybookAtlas } from "../../engine/storybook.js";
import {
  pickActivityText, selectNearbyCompanions,
  type ActivityLocalizedText, type WorldActivityCompanionNeed, type WorldActivityEngineContext,
  type WorldActivityEngineFrame, type WorldActivityEngineStage, type WorldMonggleLease,
  type WorldRideHandle, type WorldRidePose,
} from "../activity-contract.js";
import { COPY, FAILURES, GOALS, LINES } from "./balloon-copy.js";
import {
  COURSES, FIELD_TARGET, LAUNCH, toWorld, windOf, type BalloonTier,
} from "./balloon-course.js";
import { bestLayer, createBalloonFlight, goalOf, type BalloonFlight, type FlightEvent, type FlightResult } from "./balloon-flight.js";
import { createBalloonHud, type BalloonHud } from "./balloon-hud.js";
import { loadBalloonParts, paint, type BalloonParts, type PaintUniforms } from "./balloon-models.js";
import { createBalloonSky, type BalloonSky } from "./balloon-sky.js";

export const RIDE_ID = "sunflower-balloon-ride";
export const COMPANIONS: WorldActivityCompanionNeed = { min: 1, radius: 14 };

/** 이륙장에 놓인 열기구 한 대. 도전을 시작하고 접는 쪽(`index.ts`)이 이 손잡이만 쓴다. */
export const balloonHandle: { start: ((tier: BalloonTier) => boolean) | null; stop: (() => void) | null } = { start: null, stop: null };

const SEAT_Y = 0.14;
const RIDER_X = 0.62;
const DECK_Y = 0.2;
/** 목표가 기구에 가리지 않게 화면을 옆으로 튼 각도(rad). */
const PEEK = 0.4;
const sq = Math.SQRT1_2;

export function createBalloonStage(host: WorldActivityEngineContext): WorldActivityEngineStage {
  const origin = host.getRegionPlacement("sunflower");
  const pad = toWorld(LAUNCH, origin);
  const root = new Group();
  root.name = "activity:sunflower-balloon";
  const night = { value: 0 };
  const groundAt = (u: number, v: number) => {
    const w = toWorld({ u, v }, origin);
    return host.getGroundHeight(w.x, w.z);
  };
  const padY = host.getGroundHeight(pad.x, pad.z);

  const balloon = new Group();
  balloon.rotation.order = "YXZ";
  balloon.position.set(pad.x, padY + DECK_Y, pad.z);
  root.add(balloon);
  const materials: { dispose(): void }[] = [];
  let parts: BalloonParts | null = null;
  let bag: { mesh: Mesh; uniforms: PaintUniforms } | null = null;
  let lamps: PaintUniforms | null = null;
  let sock: Mesh | null = null;
  let wagon: Group | null = null;
  const wheels: Mesh[] = [];
  let sky: BalloonSky | null = null;
  let hud: BalloonHud | null = null;
  let disposed = false;

  loadBalloonParts().then((loaded) => {
    if (disposed) {
      for (const geometry of Object.values(loaded)) geometry.dispose();
      return;
    }
    parts = loaded;
    const make = (part: keyof BalloonParts, parent: Group) => {
      const { material, uniforms } = paint(night);
      applyStorybookAtlas(material);
      materials.push(material);
      const mesh = new Mesh(loaded[part], material);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return { mesh, uniforms };
    };
    bag = make("Envelope", balloon);
    make("Basket", balloon);
    const deck = make("Pad", root);
    lamps = deck.uniforms;
    // 데크의 열린 쪽(-Z)이 들어오는 길을 바라본다.
    deck.mesh.position.set(pad.x, padY, pad.z);
    deck.mesh.rotation.y = yawOf(1, 0);
    const pole = make("SockPole", root).mesh;
    const p = toWorld({ u: 28.4, v: 52.2 }, origin);
    pole.position.set(p.x, host.getGroundHeight(p.x, p.z), p.z);
    sock = make("Sock", root).mesh;
    sock.position.set(p.x, pole.position.y + 4.4, p.z);
    const field = make("Target", root).mesh;
    const t = toWorld(FIELD_TARGET, origin);
    field.position.set(t.x, host.getGroundHeight(t.x, t.z) + 0.03, t.z);
    field.castShadow = false;
    wagon = new Group();
    wagon.visible = false;
    root.add(wagon);
    const cart = make("Wagon", wagon);
    for (const x of [-1.75, 1.75]) for (const z of [-1.5, 1.5]) {
      const wheel = new Mesh(loaded.Wheel, cart.mesh.material);
      wheel.position.set(x, 0.46, z);
      wagon.add(wheel);
      wheels.push(wheel);
    }
    sky = createBalloonSky(loaded, origin, host.getGroundHeight, night);
    hud = createBalloonHud();
    root.add(sky.root, hud.root);
  }).catch((error: unknown) => console.warn("[the-world] Failed to load the balloon", error));

  let flight: BalloonFlight | null = null;
  let lease: WorldMonggleLease | null = null;
  let yaw = yawOf(-1, 0);
  let rest = 0;
  let elapsed = 0;
  let flame = 0;
  let sounded = 0;
  let recalled = false;
  let reported = false;
  let camera: { x: number; z: number } | null = null;
  let hintTimer = 0;
  let lineTimer = 0;
  let wagonYaw = 0;
  const tilt = { roll: 0, pitch: 0 };
  const rotation = new Euler(0, 0, 0, "YXZ");
  const seat = new Vector3();
  const pose = { x: 0, y: 0, z: 0, seatHeight: 0, yaw: 0, speed: 0, roll: 0, pitch: 0, playerPose: "sit" as const, airborne: true,
    camera: { dist: 17, pitch: 0.2, fov: 52, followYawStrength: 2.6, targetHeight: 3 } };

  function say(line: ActivityLocalizedText, seconds = 2.6, urgent = false): void {
    if (!lease || (!urgent && lineTimer > 0)) return;
    lineTimer = seconds;
    lease.speak(pickActivityText(line, host.getLocale()), seconds);
  }

  function seatAt(side: number): Vector3 {
    rotation.set(balloon.rotation.x, balloon.rotation.y, balloon.rotation.z, "YXZ");
    return seat.set(side * RIDER_X, SEAT_Y, 0.05).applyEuler(rotation).add(balloon.position);
  }

  /** 기구가 나아가는 쪽. 제독이 화면을 돌리면 WASD도 함께 돈다. */
  function ahead(): { x: number; z: number } {
    if (camera) {
      const x = balloon.position.x - camera.x;
      const z = balloon.position.z - camera.z;
      if (Math.hypot(x, z) > 2) {
        const view = Math.atan2(x, z) + PEEK;
        return { x: Math.sin(view), z: Math.cos(view) };
      }
    }
    return { x: Math.sin(yaw), z: Math.cos(yaw) };
  }
  /** 내린 뒤 기구가 화면을 가리지 않도록, 카메라가 있는 쪽 데크 옆자리를 고른다. */
  function besideDeck(offset: number): { x: number; z: number } {
    const view = ahead();
    const from = Math.atan2(-view.x, -view.z) - PEEK + offset;
    const sign = toWorld({ u: LAUNCH.u - 2.6, v: LAUNCH.v + 2.6 }, origin);
    for (const turn of [0, 0.4, -0.4, 0.8, -0.8, 1.3, -1.3, 2, -2]) {
      const x = pad.x + Math.sin(from + turn) * 4.6;
      const z = pad.z + Math.cos(from + turn) * 4.6;
      // 안내판 뒤에 서지 않는다.
      if (Math.hypot(x - sign.x, z - sign.z) > 2.4 && host.isWalkable(x, z, 0.6)) return { x, z };
    }
    return toWorld({ u: LAUNCH.u - 4.6, v: LAUNCH.v }, origin);
  }
  const toFarm = (d: { x: number; z: number }) => ({ u: (d.z - d.x) * sq, v: -(d.x + d.z) * sq });

  function hint(): void {
    if (!flight || flight.result || flight.next < 0) return;
    const goal = flight.course.lanterns[flight.next]!;
    const away = Math.hypot(goal.u - flight.u, goal.v - flight.v);
    const gap = goal.y - 1.4 - flight.y;
    if (away < 11 && Math.abs(gap) > 2.4) return say(gap > 0 ? LINES.higher : LINES.lower);
    const layer = bestLayer(flight, goal);
    say(layer === flight.layer ? LINES.stay : LINES.ride(layer, flight.course.winds.length), 3);
  }

  function react(event: FlightEvent): void {
    if (!flight) return;
    const { x, y, z } = balloon.position;
    switch (event.kind) {
      case "breath":
        hud?.beat(event.matched);
        flame = event.matched ? 1 : 0.35;
        host.playSfx(event.matched ? "chime" : "pop");
        if (event.matched) {
          lease?.emote("cheer", 0.6);
          if (!host.isReducedMotion()) host.spawnBurst(x, y + 2.7, z, event.combo >= 3 ? 0xffe27a : 0xff9a3d, event.combo >= 3 ? 14 : 8);
          if (event.combo === 3) say(LINES.good, 1.6);
        } else {
          say(event.early ? LINES.early : LINES.late, 1.4, true);
        }
        break;
      case "lantern": {
        const at = flight.course.lanterns[event.index]!;
        const w = toWorld(at, origin);
        host.playSfx("sparkle");
        host.spawnBurst(w.x, at.y, w.z, 0xffd65a, 22);
        hintTimer = 0.9;
        break;
      }
      case "missed-lantern": say(LINES.skipped, 2, true); break;
      case "open-target": say(LINES.target, 3, true); hintTimer = 4; break;
      case "wind": say(event.soon ? LINES.soon : LINES.shifted, 2.2, true); if (!event.soon) hintTimer = 2.4; break;
      case "flock": say(LINES.flock, 2.2, true); break;
      case "rain": say(LINES.rain, 2.4, true); break;
      case "low-fuel": say(LINES.fuel, 2.4, true); break;
      case "meteor": if (flight.time < 16) say(LINES.meteor, 2, true); break;
      case "hit":
        say(LINES.hit, 1.6, true);
        host.playSfx("splash");
        host.spawnBurst(x, y + 3, z, event.by === "gull" ? 0xffffff : 0xff6a48, 16);
        break;
      case "bounce":
        host.playSfx("pop");
        if (event.missed) say(LINES.miss, 2, true);
        break;
      case "end": settle(event.result); break;
    }
  }

  function settle(result: FlightResult): void {
    rest = 0;
    if (result.success) {
      host.playSfx("cheer");
      host.triggerPlayerEmote("cheer");
      lease?.emote("cheer", 2.4);
      say(LINES.landed, 3, true);
      const { x, y, z } = balloon.position;
      host.spawnBurst(x, y + 2, z, 0xffd65a, 30);
      host.spawnBurst(x, y + 3.4, z, 0xff7fb0, 22);
    } else {
      say(LINES.failed, 3, true);
    }
  }

  const ride: WorldRideHandle = {
    id: RIDE_ID,
    bannerLabel: COPY.controls,
    step(input) {
      if (!flight || recalled) return null;
      const dt = Math.min(input.dt, 1 / 20);
      const look = ahead();
      const facing = toFarm(look);
      flight.step(dt, { side: input.turn, ahead: input.forward, signal: input.actionEdge, vent: input.boost }, facing);
      for (const event of [...flight.events]) react(event);

      const w = toWorld(flight, origin);
      const goal = goalOf(flight);
      const away = Math.hypot(goal.u - flight.u, goal.v - flight.v);
      if (away > 5 && !flight.result) {
        const turn = wrapAngle(yawOf(goal.u - flight.u, goal.v - flight.v) - yaw);
        const rate = 1.1 * Math.min(1, (away - 5) / 6);
        yaw = wrapAngle(yaw + Math.max(-rate * dt, Math.min(rate * dt, turn)));
      }
      const calm = host.isReducedMotion() ? 0.25 : 1;
      const swing = Math.sin(flight.time * 5.4) * flight.sway;
      const ease = 1 - Math.exp(-dt * 3);
      tilt.roll += ((flight.result ? 0 : -input.turn * 0.075 + swing) * calm - tilt.roll) * ease;
      tilt.pitch += ((flight.result ? 0 : input.forward * 0.06 + Math.cos(flight.time * 4.6) * flight.sway * 0.6) * calm - tilt.pitch) * ease;
      balloon.position.set(w.x, flight.y - SEAT_Y + 0.02, w.z);
      balloon.rotation.set(tilt.pitch, yaw, tilt.roll);

      if (flight.result) {
        rest += dt;
        if (!reported && rest > (flight.result.success ? 1.7 : 1.3)) {
          reported = true;
          report(flight.result);
        }
      }
      if (!flight.result) track(flight);
      const at = seatAt(1);
      const landing = flight.next < 0 || (flight.open && away < 14);
      const low = Math.max(0, Math.min(1, (16 - flight.y) / 10));
      const lookDown = landing ? 0.3 + 0.22 * (1 - low) : 0.2;
      pose.camera.pitch += (lookDown - pose.camera.pitch) * (1 - Math.exp(-dt * 1.6));
      pose.camera.targetHeight += ((landing ? 1.2 : 3) - pose.camera.targetHeight) * (1 - Math.exp(-dt * 1.6));
      pose.x = at.x; pose.y = at.y; pose.z = at.z;
      pose.yaw = yaw - PEEK;
      pose.roll = tilt.roll;
      pose.pitch = tilt.pitch;
      pose.speed = 0;
      return pose as WorldRidePose;
    },
    onDismount() {
      const interrupted = flight !== null && flight.result === null;
      flight = null;
      lease?.release();
      lease = null;
      if (sky) sky.root.visible = false;
      if (hud) hud.root.visible = false;
      if (wagon) wagon.visible = false;
      if (interrupted && recalled) host.pushToast(COPY.called);
      recalled = false;
      yaw = yawOf(-1, 0);
      const out = besideDeck(0);
      return { ...out, yaw: Math.atan2(pad.x - out.x, pad.z - out.z) };
    },
  };

  /** 진행 표시에 넘기는 값은 여기 한 곳에서만 만든다. */
  function track(f: BalloonFlight): void {
    const { course } = f;
    const missed = f.collected + (f.next < 0 ? 0 : course.lanterns.length - f.next) < course.lanterns.length;
    host.challenge.progress({
      goal: f.open ? GOALS.land : GOALS.collect,
      timeLeft: course.timeLimit - f.time,
      count: { value: f.collected, max: f.open ? course.lanterns.length : course.required, label: GOALS.lantern },
      lives: course.maxHits < 9 ? { left: course.maxHits - f.hits, max: course.maxHits } : undefined,
      perfect: course.tier < 3 ? !missed && f.hits === 0 : undefined,
    });
  }

  function report(result: FlightResult): void {
    host.challenge.finish({
      success: result.success,
      perfect: result.perfect,
      stats: [
        { label: GOALS.lantern, value: `${result.lanterns}/${result.total}` },
        { label: GOALS.rhythm, value: `${result.matched}/${result.signals}` },
        { label: GOALS.time, value: `${Math.floor(result.time / 60)}:${String(Math.floor(result.time % 60)).padStart(2, "0")}` },
      ],
    });
    if (result.reason !== "landed") host.pushToast(FAILURES[result.reason]);
  }

  /** 함께 온 사령관을 태운다. 이미 타고 있으면(바로 다시) 그대로 이어 간다. */
  function board(): boolean {
    if (lease?.active && lease.attached && host.getActiveRideId() === RIDE_ID) return true;
    const [mate] = selectNearbyCompanions(host.getRestingMonggles({ includeCompanions: true }), COMPANIONS);
    const borrowed = mate && host.borrowMonggle(mate.id, {
      includeCompanions: true,
      onRevoked: (_, reason) => {
        if (reason === "duty") borrowed?.speak(pickActivityText(LINES.duty, host.getLocale()), 2.6);
        lease = null;
        recalled = true;
      },
    });
    if (!borrowed) {
      host.pushToast(COPY.busy);
      return false;
    }
    lease = borrowed;
    return lease.attach(() => {
      if (!flight) return null;
      const at = seatAt(-1);
      return { x: at.x, y: at.y, z: at.z, yaw: yaw - PEEK, roll: tilt.roll, pitch: tilt.pitch, pose: "sit" };
    }, { exit: () => besideDeck(0.42) });
  }

  function start(tier: BalloonTier): boolean {
    if (!sky || !hud) return false;
    recalled = reported = false;
    flight = createBalloonFlight(tier, groundAt, 7 + Math.floor(Math.random() * 1e6));
    yaw = yawOf(-1, 0);
    rest = lineTimer = 0;
    hintTimer = 3.4;
    tilt.roll = tilt.pitch = 0;
    pose.camera.pitch = 0.2;
    pose.camera.targetHeight = 3;
    if (!board()) {
      settleDown();
      return false;
    }
    sky.reset(flight);
    hud.root.visible = true;
    if (host.getActiveRideId() !== RIDE_ID && !host.startRide(ride)) {
      settleDown();
      return false;
    }
    say(LINES.takeoff, 3.2, true);
    host.playSfx("cheer");
    return true;
  }

  /** 비행을 접는다. 사령관은 산책으로 돌아가고 기구는 데크로 돌아온다. */
  function settleDown(): void {
    if (host.getActiveRideId() === RIDE_ID) host.stopRide();
    else if (flight || lease) ride.onDismount?.();
  }
  balloonHandle.start = start;
  balloonHandle.stop = settleDown;

  return {
    root,
    culling: { x: origin.x, z: origin.z, showDistance: origin.radius + 120, hideDistance: origin.radius + 150 },
    update(frame: WorldActivityEngineFrame) {
      const { dt } = frame;
      elapsed = frame.elapsed;
      night.value = frame.night;
      camera = { x: frame.cameraX, z: frame.cameraZ };
      const reduced = host.isReducedMotion();
      flame = Math.max(0, flame - dt * 1.1);
      lineTimer = Math.max(0, lineTimer - dt);
      if (lamps) lamps.glow.value = 0.35 * frame.night;
      const active = flight !== null && host.getActiveRideId() === RIDE_ID;
      if (!active) {
        // 월드를 나가거나 재워서 탑승이 끊겼을 때도 정리한다.
        if (flight) settleDown();
        balloon.position.set(pad.x, padY + DECK_Y + (reduced ? 0 : Math.sin(elapsed * 0.8) * 0.02), pad.z);
        balloon.rotation.set(reduced ? 0 : Math.sin(elapsed * 0.7) * 0.014, yaw, reduced ? 0 : Math.sin(elapsed * 0.9 + 1) * 0.018);
      }
      if (bag) {
        const near = !active && Math.hypot(frame.cameraX - pad.x, frame.cameraZ - pad.z) < 4.6;
        bag.uniforms.fade.value += ((near ? 0.12 : 1) - bag.uniforms.fade.value) * Math.min(1, dt * 8);
        if (!near && bag.uniforms.fade.value > 0.99) bag.uniforms.fade.value = 1;
        const idle = 0.2 + (reduced ? 0 : 0.05 * Math.sin(elapsed * 9) * Math.sin(elapsed * 2.3));
        bag.uniforms.fire.value = Math.max(idle * (0.35 + 0.65 * frame.night), flame);
      }
      if (sock) {
        const wind = flight ? windOf(flight.course, flight.layer, flight.time) : windOf(COURSES[1], 0, 0);
        const heading = yawOf(wind.u, wind.v) + (reduced ? 0 : Math.sin(elapsed * 1.7) * 0.12);
        sock.rotation.set(reduced ? 0.12 : 0.12 + Math.sin(elapsed * 3.1) * 0.06, sock.rotation.y + wrapAngle(heading - sock.rotation.y) * Math.min(1, dt * 2), 0, "YXZ");
      }
      if (!active || !flight) return;

      sky?.update(flight, balloon.position, { x: frame.cameraX, z: frame.cameraZ }, dt, elapsed, reduced);
      const look = ahead();
      const front = toFarm(look);
      const goal = goalOf(flight);
      const side = Math.atan2(look.x, look.z) - PEEK;
      hud?.update(flight, balloon.position, { x: -Math.cos(side), z: Math.sin(side) },
        (u, v) => Math.atan2(v * front.u - u * front.v, u * front.u + v * front.v),
        flight.next >= 0 && goal.y > 4 ? goal.y : null, dt);
      if (hud) hud.root.visible = flight.result === null;
      if (flame > 0.5 && !reduced && elapsed - sounded > 0.06) {
        sounded = elapsed;
        host.spawnTrailSparkle(balloon.position.x, balloon.position.y + 2.9, balloon.position.z, 0xffb347, 0.8, false);
      }
      if (wagon) {
        const moving = flight.course.target;
        wagon.visible = moving.kind === "wagon";
        const at = toWorld(flight.target, origin);
        const dx = at.x - wagon.position.x;
        const dz = at.z - wagon.position.z;
        const gone = Math.hypot(dx, dz);
        if (moving.speed && gone > 1e-4 && gone < 1) {
          // 왕복할 때는 뒤로 물러나므로 수레를 돌리지 않는다.
          const heading = Math.atan2(dx, dz);
          const back = Math.abs(wrapAngle(heading - wagonYaw)) > Math.PI / 2;
          wagonYaw += wrapAngle(heading + (back ? Math.PI : 0) - wagonYaw) * Math.min(1, dt * 2.5);
          for (const wheel of wheels) wheel.rotation.x += (back ? -1 : 1) * gone / 0.46;
        } else if (gone > 1) {
          wagonYaw = moving.speed ? yawOf(2.6, -11.5) : yawOf(0.6, -1);
        }
        wagon.position.set(at.x, host.getGroundHeight(at.x, at.z), at.z);
        wagon.rotation.y = wagonYaw;
      }
      hintTimer -= dt;
      if (hintTimer <= 0) {
        hintTimer = 7.5;
        hint();
      }
    },
    onCommand(command) {
      if (command === "world-leave") settleDown();
    },
    dispose() {
      disposed = true;
      settleDown();
      if (balloonHandle.start === start) balloonHandle.start = balloonHandle.stop = null;
      sky?.dispose();
      hud?.dispose();
      for (const m of materials) m.dispose();
      if (parts) for (const geometry of Object.values(parts)) geometry.dispose();
    },
  };
}

function yawOf(du: number, dv: number): number {
  const d = toWorld({ u: du, v: dv }, { x: 0, z: 0 });
  return Math.atan2(d.x, d.z);
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
