import {
  AdditiveBlending, CanvasTexture, Color, CylinderGeometry, DoubleSide, Euler, Group, InstancedMesh, Matrix4, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, type Object3D, Quaternion, Sprite, SpriteMaterial, SRGBColorSpace, Vector3,
} from "three";
import { applyStorybookAtlas } from "../../engine/storybook.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { WORLD_WATER_Y } from "../../engine/regions/region-layout.js";
import type {
  WorldActivityEngineContext, WorldActivityEngineFrame, WorldActivityEngineStage, WorldCameraOverrideSpec, WorldRidePose,
} from "../activity-contract.js";
import { pickActivityText, type ActivityLocalizedText } from "../activity-contract.js";
import { FINISH_X, HARBOR_SURF_RIDE_ID, LANE_Z, SHACK, smooth, surfHeight, tunnelZ } from "./surf-course.js";
import { barrelAt, COUNTDOWN_SEC, type SurfEvent, type SurfState } from "./surf-ride.js";
import { SURF_CALLS, surfTrick } from "./surf-copy.js";
import { createSurfWater } from "./surf-water.js";
import { worldAsset } from "../../world-assets.js";

const MAX_GATES = 10;
const MAX_BARRELS = 13;
const CALLS = 4;
const RED = new Color(0xffffff);
const PASSED = new Color(0x7dffb0);
const MISSED = new Color(0x39465a);
/** 보드 위에 옆으로 선 자세. */
const STANCE = 0.62;

export type SurfStage3D = WorldActivityEngineStage & {
  begin(state: SurfState): void;
  react(state: SurfState, event: SurfEvent): void;
  pose(state: SurfState): WorldRidePose;
  end(): void;
};

export function createSurfStage(ctx: WorldActivityEngineContext): SurfStage3D {
  const root = new Group();
  root.name = "activity:harbor-surf";
  const water = createSurfWater();
  const course = new Group();
  course.visible = false;
  root.add(water.root, course);

  const paint = new MeshStandardMaterial({ vertexColors: true, roughness: 0.66 });
  const lamp = new MeshBasicMaterial({ vertexColors: true });
  let board: Mesh | null = null;
  let red: InstancedMesh | null = null;
  let gold: InstancedMesh | null = null;
  let redLamp: InstancedMesh | null = null;
  let goldLamp: InstancedMesh | null = null;
  let kegs: InstancedMesh | null = null;
  const arch = new Group();
  arch.position.set(FINISH_X, WORLD_WATER_Y, LANE_Z);
  course.add(arch);

  let requested = false;
  let disposed = false;
  function load(): void {
    requested = true;
    void loadNavalModel(worldAsset("activities/harbor-surf/surf.glb.gz")).then(({ scene }) => {
      if (disposed) return;
      applyStorybookAtlas(paint);
      const take = (name: string, material = name.endsWith("Lamp") ? lamp : paint): Mesh => {
        const part = scene.getObjectByName(name) as Mesh;
        (part.material as MeshStandardMaterial).dispose();
        const mesh = new Mesh(part.geometry, material);
        mesh.castShadow = material === paint;
        mesh.receiveShadow = material === paint;
        return mesh;
      };
      const many = (name: string, count: number): InstancedMesh => {
        const part = take(name);
        const mesh = new InstancedMesh(part.geometry, part.material, count);
        mesh.castShadow = part.castShadow;
        mesh.frustumCulled = false;
        course.add(mesh);
        return mesh;
      };
      const shack = new Group();
      shack.add(take("Shack"), take("ShackLamp"));
      shack.position.set(SHACK.x, WORLD_WATER_Y, SHACK.z);
      root.add(shack);
      arch.add(take("Arch"), take("ArchLamp"));
      board = take("Board");
      board.rotation.order = "YXZ";
      course.add(board);
      red = many("Red", MAX_GATES);
      gold = many("Gold", MAX_GATES);
      redLamp = many("RedLamp", MAX_GATES);
      goldLamp = many("GoldLamp", MAX_GATES);
      kegs = many("Barrel", MAX_BARRELS);
    }).catch((error: unknown) => console.warn("[the-world] Surf models", error));
  }

  // 다음에 지날 부표 한 쌍에 서는 빛기둥.
  const beamMat = new MeshBasicMaterial({
    color: 0xfff0b0, transparent: true, opacity: 0.4, blending: AdditiveBlending, depthWrite: false, side: DoubleSide,
  });
  beamMat.onBeforeCompile = (shader) => {
    shader.vertexShader = "varying float vUp;\n" + shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvUp = uv.y;");
    shader.fragmentShader = "varying float vUp;\n" + shader.fragmentShader.replace("#include <dithering_fragment>", "#include <dithering_fragment>\ngl_FragColor.a *= pow(1.0 - vUp, 1.6);");
  };
  const beamGeo = new CylinderGeometry(0.75, 0.95, 15, 14, 1, true);
  const beams = [new Mesh(beamGeo, beamMat), new Mesh(beamGeo, beamMat)];
  for (const beam of beams) {
    beam.renderOrder = 4;
    course.add(beam);
  }

  // 머리 위에 떠오르는 짧은 글.
  const calls = Array.from({ length: CALLS }, () => {
    const canvas = document.createElement("canvas");
    canvas.width = 768;
    canvas.height = 144;
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    const sprite = new Sprite(new SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
    sprite.renderOrder = 20;
    sprite.visible = false;
    course.add(sprite);
    return { canvas, map, sprite, age: 9, size: 1, hold: 1.3 };
  });
  let callAt = 0;
  function call(text: ActivityLocalizedText | string, color: string, size = 1, hold = 1.3): void {
    const c = calls[callAt]!;
    callAt = (callAt + 1) % CALLS;
    const g = c.canvas.getContext("2d")!;
    g.clearRect(0, 0, 768, 144);
    g.font = "800 84px Pretendard, 'Apple SD Gothic Neo', system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    g.lineWidth = 18;
    g.strokeStyle = "rgba(10, 34, 62, 0.86)";
    const label = typeof text === "string" ? text : pickActivityText(text, ctx.getLocale());
    g.strokeText(label, 384, 74, 740);
    g.fillStyle = color;
    g.fillText(label, 384, 74, 740);
    c.map.needsUpdate = true;
    for (const other of calls) if (other !== c && other.age < 0.5) other.age = 0.5;
    c.age = 0;
    c.size = size;
    c.hold = hold;
  }

  const camera: { -readonly [K in keyof WorldCameraOverrideSpec]: WorldCameraOverrideSpec[K] } = {
    id: HARBOR_SURF_RIDE_ID, posX: 0, posY: 0, posZ: 0, lookAtX: 0, lookAtY: 0, lookAtZ: 0, fov: 54,
  };
  let current: SurfState | null = null;
  let eyeY = 4;
  let eyeZ = LANE_Z;
  const pose: { -readonly [K in keyof WorldRidePose]: WorldRidePose[K] } = { x: 0, y: 0, z: 0, yaw: 0, speed: 0 };

  function aim(s: SurfState, dt: number): void {
    const t = s.stage.tunnel;
    const inside = t ? smooth(t.x0 + 14, t.x0 - 2, s.x) * smooth(t.x1 - 16, t.x1 - 4, s.x) : 0;
    // 출발 전에는 옆에서 얼굴을 보여 주고 등 뒤로 돌아간다. 끝나면 다시 앞으로 돈다.
    const swing = s.phase === "count" ? 1.9 * (1 - smooth(0.2, COUNTDOWN_SEC - 0.5, s.clock)) : s.phase === "done" ? 2.3 * smooth(0.2, 2.2, s.sinceEnd) : 0;
    const dist = 7.4 - inside * 1.7 + (s.airborne ? 0.8 : 0) - Math.min(2, swing);
    const eyeX = s.x + Math.cos(swing) * dist;
    const follow = 1 - Math.exp(-dt * 6);
    const center = tunnelZ(s.stage, eyeX);
    const wantZ = (s.z * (1 - inside) + (center + (s.z - center) * 0.45) * inside) + Math.sin(swing) * dist;
    eyeZ += (wantZ - eyeZ) * follow;
    const under = surfHeight(s.waves, eyeX, eyeZ);
    const wantY = Math.max(under + 1.5, s.y * 0.55 + 3.5 - inside * 0.9 - Math.min(1.3, swing));
    eyeY += (wantY - eyeY) * (1 - Math.exp(-dt * (wantY > eyeY ? 7 : 3)));
    eyeY = Math.max(eyeY, under + 1.2);
    camera.posX = eyeX;
    camera.posY = WORLD_WATER_Y + eyeY;
    camera.posZ = eyeZ;
    const lead = 6 * Math.cos(Math.min(Math.PI / 2, swing));
    camera.lookAtX = s.x - lead;
    camera.lookAtY = WORLD_WATER_Y + s.y * 0.72 + 1.15;
    camera.lookAtZ = s.z * 0.8 + eyeZ * 0.2 - Math.sin(s.heading) * 2;
    camera.fov = 54 + Math.min(8, Math.max(0, s.speed - 11));
  }

  const at = new Vector3();
  const turn = new Quaternion();
  const tilt = new Euler(0, 0, 0, "YXZ");
  const size = new Vector3(1, 1, 1);
  const matrix = new Matrix4();
  function float(s: SurfState, mesh: InstancedMesh | null, i: number, x: number, z: number, yaw: number, phase: number, lift = 0): void {
    if (!mesh) return;
    const h = surfHeight(s.waves, x, z);
    const slope = (surfHeight(s.waves, x + 1.2, z) - surfHeight(s.waves, x - 1.2, z)) / 2.4;
    at.set(x, WORLD_WATER_Y + h + lift + Math.sin(s.clock * 1.6 + phase) * 0.08, z);
    tilt.set(Math.sin(s.clock * 1.2 + phase) * 0.07, yaw, slope * 0.55 + Math.sin(s.clock * 0.9 + phase * 2) * 0.05);
    mesh.setMatrixAt(i, matrix.compose(at, turn.setFromEuler(tilt), size));
  }

  function syncCourse(s: SurfState): void {
    const { gates, barrels } = s.stage;
    for (const mesh of [red, gold, redLamp, goldLamp]) if (mesh) mesh.count = gates.length;
    let next = -1;
    gates.forEach((gate, i) => {
      const state = s.gateState[i]!;
      if (next < 0 && state === "ahead") next = i;
      for (const [mesh, light, side] of [[red, redLamp, -1], [gold, goldLamp, 1]] as const) {
        const z = gate.z + side * (gate.half + 0.9);
        float(s, mesh, i, gate.x, z, -Math.PI / 2, i * 1.3 + side);
        float(s, light, i, gate.x, z, -Math.PI / 2, i * 1.3 + side);
        light?.setColorAt(i, state === "passed" ? PASSED : state === "missed" ? MISSED : RED);
      }
    });
    const target = gates[next];
    beams.forEach((beam, k) => {
      beam.visible = target !== undefined && s.phase !== "done";
      if (target) beam.position.set(target.x, WORLD_WATER_Y + 8 + surfHeight(s.waves, target.x, target.z) * 0.6, target.z + (k ? 1 : -1) * (target.half + 0.9));
    });
    if (kegs) {
      kegs.count = barrels.length;
      barrels.forEach((b, i) => {
        const p = barrelAt(s, i);
        float(s, kegs, i, p.x, p.z, Math.PI / 2 + Math.sin(s.clock * 0.3 + b.phase) * 0.7, b.phase, 0.2);
      });
    }
    for (const mesh of [red, gold, redLamp, goldLamp, kegs]) {
      if (!mesh) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  function top(): Object3D {
    let node: Object3D = root;
    while (node.parent) node = node.parent;
    return node;
  }

  return {
    root,
    // 중앙 광장에서는 그리지 않는다. 물길 동쪽 끝까지 한 덩어리로 켠다.
    culling: { x: 830, z: LANE_Z, showDistance: 455, hideDistance: 475 },
    begin(s) {
      current = s;
      eyeY = 3;
      eyeZ = LANE_Z;
      for (const c of calls) c.age = 9;
      water.begin(s, top());
      course.visible = true;
      aim(s, 1);
      ctx.setCameraOverride(camera);
    },
    react(s, event) {
      const y = WORLD_WATER_Y + s.y;
      const calm = ctx.isReducedMotion();
      switch (event.kind) {
        case "count": call(String(event.left), "#fff3c4", 1.5, 0.9); ctx.playSfx("select"); break;
        case "go": call(SURF_CALLS.go, "#8ff5e6", 1.5, 0.9); ctx.playSfx("cheer"); break;
        case "jump":
        case "crestJump":
          ctx.playSfx(event.kind === "jump" ? "pop" : "echo");
          if (!calm) water.splash(s.x, y, s.z, event.kind === "jump" ? 8 : 26, event.kind === "jump" ? 1.4 : 3);
          break;
        case "gate":
          ctx.playSfx("chime");
          if (!calm) {
            const gate = s.stage.gates[event.index]!;
            for (const side of [-1, 1]) ctx.spawnBurst(gate.x, y + 2.4, gate.z + side * (gate.half + 0.9), 0x7dffb0, 7);
          }
          break;
        case "miss": call(SURF_CALLS.miss, "#c8d4e0", 0.8); break;
        case "trick":
          call({ ko: `${surfTrick(event.turns, event.grab).ko} +${event.points}`, en: `${surfTrick(event.turns, event.grab).en} +${event.points}` },
            event.turns > 1 ? "#ffb14a" : "#ffe58a", event.turns > 1 ? 1.35 : 1.05);
          ctx.playSfx(event.turns > 1 ? "cheer" : "sparkle");
          if (!calm) {
            water.splash(s.x, y, s.z, 20, 2.4);
            ctx.spawnBurst(s.x, y + 1.2, s.z, event.turns > 1 ? 0xffa63d : 0x7fe7ff, event.turns > 1 ? 14 : 8);
          }
          break;
        case "leap": call({ ko: `${SURF_CALLS.leap.ko} +${event.points}`, en: `${SURF_CALLS.leap.en} +${event.points}` }, "#ffe58a", 0.9); ctx.playSfx("sparkle"); break;
        case "sketchy": ctx.playSfx("splash"); break;
        case "splash": ctx.playSfx("splash"); if (!calm) water.splash(s.x, y, s.z, 12, 1.8); break;
        case "crash":
          call(`${pickActivityText(SURF_CALLS.crash, ctx.getLocale())} ${"♥".repeat(Math.max(0, event.hearts))}${"♡".repeat(3 - Math.max(0, event.hearts))}`, "#ff9c8f", 1.15);
          ctx.playSfx("splash");
          if (!calm) water.splash(s.x, y, s.z, 46, 3.6);
          break;
        case "tunnelIn": call(SURF_CALLS.tunnelIn, "#9ff0ff", 1.15, 1.8); ctx.playSfx("echo"); break;
        case "tunnelOut":
          call(SURF_CALLS.tunnelOut, "#8ff5e6", 1.3, 1.6);
          ctx.playSfx("cheer");
          if (!calm) water.splash(s.x, y + 0.6, s.z, 50, 4);
          break;
        case "end":
          if (event.result.success) {
            ctx.triggerPlayerEmote("cheer");
            if (!calm) for (const z of [-7, 0, 7]) ctx.spawnBurst(FINISH_X, y + 6, LANE_Z + z, [0xffc34d, 0x7fe7ff, 0xff8f7a][(z + 7) / 7]!, 14);
          }
          break;
        default: break;
      }
    },
    pose(s) {
      const tumble = s.tumble > 0 ? s.tumble * Math.PI * 2 : 0;
      pose.x = s.x;
      pose.y = WORLD_WATER_Y + s.y + 0.13 + (s.tumble > 0 ? Math.sin(s.tumble * Math.PI) * 0.7 : 0);
      pose.z = s.z;
      pose.yaw = Math.atan2(-Math.cos(s.heading), -Math.sin(s.heading)) - s.spin + STANCE;
      pose.speed = s.speed;
      pose.roll = s.roll + tumble;
      pose.pitch = s.pitch * 0.6 + (s.grabbing ? 0.45 : 0);
      pose.playerPose = "idle";
      return pose;
    },
    update(frame: WorldActivityEngineFrame) {
      if (!requested) load();
      lamp.color.setScalar(0.95 + frame.night * 1.25);
      const s = current;
      if (!s || ctx.getActiveRideId() !== HARBOR_SURF_RIDE_ID) {
        if (current) this.end();
        return;
      }
      aim(s, frame.dt);
      water.update(s, frame.dt, frame.night, { x: frame.cameraX, y: camera.posY, z: frame.cameraZ }, ctx.isReducedMotion());
      lamp.color.setScalar(0.95 + Math.max(frame.night, water.storm) * 1.25);
      beamMat.opacity = (0.17 + 0.05 * Math.sin(s.clock * 5)) * (1 - 0.6 * Math.max(frame.night, water.storm));
      syncCourse(s);
      if (board) {
        const tumble = s.tumble > 0 ? s.tumble * Math.PI * 4 : 0;
        board.position.set(s.x, WORLD_WATER_Y + s.y + 0.06 + (s.grabbing ? 0.2 : 0), s.z);
        board.rotation.set(s.pitch, Math.atan2(-Math.cos(s.heading), -Math.sin(s.heading)) - s.spin, s.roll + tumble);
      }
      calls.forEach((c, i) => {
        c.age += frame.dt;
        c.sprite.visible = c.age < c.hold;
        if (!c.sprite.visible) return;
        const pop = 1 + 0.35 * Math.exp(-c.age * 12);
        const w = 4.6 * c.size * pop;
        c.sprite.scale.set(w, w * 0.1875, 1);
        c.sprite.position.set(s.x, WORLD_WATER_Y + s.y + 2.5 + c.age * 0.7, s.z);
        c.sprite.material.opacity = Math.min(1, (c.hold - c.age) * 3.5);
        c.sprite.renderOrder = 20 + i;
      });
    },
    end() {
      if (!current) return;
      current = null;
      course.visible = false;
      water.end();
      ctx.setCameraOverride(null);
    },
    onCommand(command) {
      if (command === "world-leave") this.end();
    },
    dispose() {
      disposed = true;
      water.dispose();
      beamGeo.dispose();
      beamMat.dispose();
      paint.dispose();
      lamp.dispose();
      for (const c of calls) {
        c.map.dispose();
        c.sprite.material.dispose();
      }
    },
  };
}
