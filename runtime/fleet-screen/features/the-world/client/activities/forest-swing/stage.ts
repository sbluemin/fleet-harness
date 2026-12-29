import {
  AdditiveBlending,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  RingGeometry,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three";
import { applyStorybookAtlas } from "../../engine/storybook.js";

import type { WorldActivityEngineContext, WorldActivityEngineStage } from "../activity-contract.js";
import { SWING_STAGES, type SwingNode, type SwingVine } from "./course.js";
import { loadSwingModels } from "./models.js";
import { SWING_MUSHROOMS, SWING_STATIONS, SWING_STATION_S, swingLianaY, swingLineAt } from "./place.js";
import type { SwingSim } from "./sim.js";
import { SWING_BELL_STATIONS, mountSwingStructures, swingStationMatrix, swingYaw } from "./structures.js";

/** 움직이는 덩굴·바구니·버섯 갓·종과 놀이 중의 안내 표시. 모두 인스턴스로 그린다. */

export interface SwingVisual {
  sim: SwingSim | null;
  /** 방금 끊어져 떨어지는 덩굴과 종을 친 시각. 스테이지가 읽고 비운다. */
  snappedNode: number;
  rungStation: number;
}

const MODEL_LENGTH = 7;
/** 이보다 멀면 덩굴처럼 가늘고 움직이는 것을 그리지 않는다. */
const NEAR_DISTANCE = 125;
const PREVIEW_DOTS = 14;
const UP = new Vector3(0, 1, 0);
const AXIS = new Vector3(0, 0, 1);
const BELL_COLORS = [0xd9793f, 0xdfe8f2, 0xffc93c] as const;

/** 쉬는 동안 걸려 있는 덩굴: 네 구간에 셋씩. */
const IDLE_NODES: readonly SwingNode[] = SWING_STATIONS.slice(0, -1).flatMap((_, leg) =>
  [5.6, 12.6, 19.4].map((offset, i): SwingVine => {
    const s = SWING_STATION_S[leg]! + offset;
    const from = SWING_STATIONS[leg]!.deckY;
    return { type: "vine", kind: leg === 3 ? "glow" : leg === 2 && i !== 1 ? "snap" : "green", s, seatY: from + 0.3 + i * (leg === 3 ? 1.1 : 0.35), sway: 0.07, phase: leg * 2 + i * 1.7 };
  }));

export function createForestSwingStage(ctx: WorldActivityEngineContext, visual: SwingVisual): WorldActivityEngineStage {
  const root = new Group();
  root.name = "forest-swing";
  const region = ctx.getRegionPlacement("forest");
  root.position.set(region.x, 0, region.z);
  const near = new Group();
  root.add(near);
  const ground = (x: number, z: number): number => ctx.getGroundHeight(region.x + x, region.z + z);

  const paint = new MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: DoubleSide });
  const bloom = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide });
  const lamp = new MeshBasicMaterial({ vertexColors: true });
  const guide = new MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.85, blending: AdditiveBlending, depthWrite: false, side: DoubleSide });
  const dotMaterial = new MeshBasicMaterial({ transparent: true, opacity: 0.9, depthWrite: false });

  let disposed = false;
  const pools = new Map<string, InstancedMesh>();
  const pool = (id: string, geometry: BufferGeometry, material: Material, count: number, shadow = true): InstancedMesh => {
    const mesh = new InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    mesh.castShadow = shadow;
    mesh.frustumCulled = false;
    near.add(mesh);
    pools.set(id, mesh);
    return mesh;
  };
  void loadSwingModels().then((models) => {
    if (disposed) return;
    applyStorybookAtlas(paint);
    mountSwingStructures(models, root, near, paint, lamp, ground);
    const add = (id: string, count: number, material: Material = paint, shadow = true): void => {
      const geometry = models.get(id);
      if (geometry) pool(id, geometry, material, count, shadow);
    };
    add("Vine", 12);
    add("SnapVine", 12);
    add("GlowVine", 12);
    add("GlowBlooms", 12, bloom, false);
    add("Raft", 2);
    add("MushroomCap", SWING_MUSHROOMS.length);
    add("Bell", 3);
    const bells = pools.get("Bell");
    BELL_COLORS.forEach((hex, i) => bells?.setColorAt(i, tint.setHex(hex)));
  }).catch((error: unknown) => console.warn("[the-world] Failed to load the vine swing", error));

  const dots = pool("dots", new SphereGeometry(0.1, 8, 6), dotMaterial, PREVIEW_DOTS, false);
  const ring = new Mesh(new RingGeometry(0.86, 1, 36), guide);
  ring.visible = false;
  near.add(ring);

  const tint = new Color();
  const matrix = new Matrix4();
  const position = new Vector3();
  const scale = new Vector3();
  const turn = new Quaternion();
  const swing = new Quaternion();
  const line = { x: 0, z: 0, dx: 1, dz: 0 };
  const previewPoints = new Float32Array(PREVIEW_DOTS * 2);
  const caps = SWING_MUSHROOMS.map(() => ({ squash: 0, speed: 0 }));
  const bellSwing = [0, 0, 0];
  const bellTime = [9, 9, 9];
  let falling = -1;
  let fallTime = 0;
  const bellAt = SWING_BELL_STATIONS.map((station) => {
    const m = swingStationMatrix(station);
    return { station, position: new Vector3(0, 3.2, -0.9).applyMatrix4(m), turn: new Quaternion().setFromRotationMatrix(m) };
  });

  const push = (id: string, color?: Color): void => {
    const mesh = pools.get(id);
    if (!mesh || mesh.count >= mesh.instanceMatrix.count) return;
    mesh.setMatrixAt(mesh.count, matrix);
    if (color) mesh.setColorAt(mesh.count, color);
    mesh.count += 1;
  };

  return {
    root,
    culling: { x: region.x - 62, z: region.z + 44, showDistance: 260, hideDistance: 275 },
    update(frame) {
      near.visible = visual.sim !== null
        || Math.hypot(frame.cameraX - region.x + 62, frame.cameraZ - region.z - 44) < NEAR_DISTANCE;
      if (!near.visible) return;
      lamp.color.setScalar(0.75 + frame.night * 0.9);
      const { sim } = visual;
      const nodes = sim ? SWING_STAGES[sim.stage].nodes : IDLE_NODES;
      const { elapsed, dt } = frame;
      const reduced = ctx.isReducedMotion();
      for (const [id, mesh] of pools) if (id !== "Bell" && id !== "MushroomCap") mesh.count = 0;
      if (visual.snappedNode >= 0) {
        falling = visual.snappedNode;
        fallTime = 0;
        visual.snappedNode = -1;
      }
      if (!sim) falling = -1;
      fallTime += dt;

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        if (node.type === "deck") continue;
        const s = node.type === "raft" && sim ? sim.raftS(node) : node.s;
        swingLineAt(node.s, line);
        const along = s - node.s;
        turn.setFromAxisAngle(UP, swingYaw(line.dx, line.dz));
        if (node.type === "raft") {
          position.set(line.x + line.dx * along, node.y, line.z + line.dz * along);
          const lean = sim && sim.mode === "raft" && sim.node === i ? -0.03 : 0;
          matrix.compose(position, turn.multiply(swing.setFromAxisAngle(AXIS, lean)), scale.set(1, 1, 1));
          push("Raft");
          continue;
        }
        const state = sim?.vines[i];
        const length = swingLianaY(node.s) - node.seatY;
        let theta = state ? state.theta : node.sway * Math.sin(elapsed * 1.25 + node.phase) * (reduced ? 0.4 : 1);
        let drop = 0;
        let grow = 1;
        if (state && state.regrow > 0) {
          if (i === falling && fallTime < 0.9) drop = 7.5 * fallTime * fallTime;
          else grow = Math.max(0.02, 1 - Math.max(0, state.regrow - 0.1) / 1.4);
          if (grow <= 0.02) continue;
        }
        // 끊어지기 직전의 마른 덩굴은 떤다.
        const strain = sim && node.kind === "snap" && sim.mode === "vine" && sim.node === i
          ? Math.min(1, sim.held / SWING_STAGES[sim.stage].snapSec) : 0;
        if (strain > 0.45 && !reduced) theta += Math.sin(elapsed * 62) * 0.012 * strain;
        position.set(line.x, node.seatY + length - drop, line.z);
        turn.multiply(swing.setFromAxisAngle(AXIS, -theta));
        matrix.compose(position, turn, scale.set(1, (length / MODEL_LENGTH) * grow, 1));
        if (node.kind === "green") push("Vine");
        else if (node.kind === "snap") push("SnapVine", tint.setRGB(1, 1 - 0.55 * strain, 1 - 0.7 * strain));
        else {
          const lit = state ? state.glowing : Math.sin(elapsed * 1.6 - i * 0.9) > -0.2;
          push("GlowVine", tint.setScalar(lit ? 1.15 : 0.42));
          push("GlowBlooms", lit ? tint.setRGB(1.05, 1.3, 1.7) : tint.setRGB(0.07, 0.1, 0.16));
          if (lit && !reduced && Math.random() < dt * 1.6) {
            const h = 1 + Math.random() * length;
            ctx.spawnTrailSparkle(region.x + line.x, node.seatY + length - h, region.z + line.z, 0xbfe9ff, 0.7);
          }
        }
      }

      const capPool = pools.get("MushroomCap");
      if (capPool) {
        SWING_MUSHROOMS.forEach((m, i) => {
          const cap = caps[i]!;
          const start = i === SWING_MUSHROOMS.length - 1;
          const pressed = sim !== null && ((sim.mode === "bounce" && sim.mushroom === i && sim.held < 0.34) || (start && sim.mode === "launch" && sim.held < 0.1));
          cap.speed += ((pressed ? 1 : 0) - cap.squash) * 260 * dt - cap.speed * 9 * dt;
          cap.squash = Math.max(-0.5, Math.min(1, cap.squash + cap.speed * Math.min(dt, 0.033)));
          const sy = 1 - 0.5 * cap.squash;
          const wide = 1 + 0.18 * cap.squash;
          position.set(m.x, ground(m.x, m.z) + 1.32 * m.scale, m.z);
          turn.setFromAxisAngle(UP, m.yaw);
          matrix.compose(position, turn, scale.set(m.scale * wide, m.scale * sy, m.scale * wide));
          capPool.setMatrixAt(i, matrix);
        });
        capPool.count = SWING_MUSHROOMS.length;
      }

      const bellPool = pools.get("Bell");
      if (bellPool) {
        bellAt.forEach((bell, i) => {
          if (visual.rungStation === bell.station) {
            bellTime[i] = 0;
            visual.rungStation = -1;
          }
          bellTime[i]! += dt;
          bellSwing[i] = bellTime[i]! < 6
            ? 0.75 * Math.sin(bellTime[i]! * 5.2) * Math.exp(-bellTime[i]! * 0.55)
            : 0.03 * Math.sin(elapsed * 0.9 + i);
          turn.copy(bell.turn).multiply(swing.setFromAxisAngle(AXIS, bellSwing[i]!));
          const size = 0.9 + i * 0.12;
          matrix.compose(bell.position, turn, scale.set(size, size, size));
          bellPool.setMatrixAt(i, matrix);
        });
        bellPool.count = 3;
      }

      ring.visible = false;
      if (sim) {
        const { points, hit } = sim.preview(previewPoints, PREVIEW_DOTS);
        for (let i = 0; i < points; i += 1) {
          swingLineAt(previewPoints[i * 2]!, line);
          position.set(line.x, previewPoints[i * 2 + 1]! + 0.6, line.z);
          const size = 1 - (i / PREVIEW_DOTS) * 0.55;
          matrix.compose(position, turn.identity(), scale.set(size, size, size));
          push("dots", tint.setHex(hit ? 0xffd24a : 0xffffff));
        }
        // 다음에 잡을 자리를 둥근 테로 짚어 준다.
        const next = nodes[sim.node + 1];
        const guiding = sim.mode === "vine" || sim.mode === "deck" || sim.mode === "raft" || sim.mode === "air";
        if (next && next.type === "vine" && guiding) {
          const length = swingLianaY(next.s) - next.seatY;
          const { theta, regrow } = sim.vines[sim.node + 1]!;
          swingLineAt(next.s, line);
          const reach = length - 1;
          const out = Math.sin(theta) * reach;
          ring.position.set(line.x + line.dx * out, next.seatY + length - Math.cos(theta) * reach, line.z + line.dz * out);
          ring.lookAt(frame.cameraX, ring.position.y + 1.5, frame.cameraZ);
          ring.scale.setScalar(1.15 + (reduced ? 0 : 0.08 * Math.sin(elapsed * 5)));
          const ready = regrow === 0 && (next.kind !== "glow" || sim.vines[sim.node + 1]!.glowing);
          guide.color.setHex(hit ? 0xffd24a : ready ? 0xb8f28a : 0x4a5a80);
          ring.visible = regrow === 0;
        }
      }
      for (const mesh of pools.values()) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    },
    dispose() {
      disposed = true;
      paint.dispose();
    },
  };
}
