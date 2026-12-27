import {
  BoxGeometry, Color, InstancedMesh, Matrix4, MeshBasicMaterial, Group, type Object3D, type Scene, Vector3,
} from "three";
import type { LiveActorMotion } from "../../choreography-director.js";
import { playHarborHorn } from "../../world-audio.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";
import { updateOperationsTable } from "./operations-table.js";
import type { NavalBaseStructure } from "./structures.js";
import type { createSortie } from "./sortie.js";
import { deckY, flagship } from "./watch.js";

const { pier, operations, shipyard } = base;
const watches = new WeakMap<Scene, ReturnType<typeof createSignals>>();

export function updateNavalOperations(
  scene: Scene, count: number, now: number, dt: number, night: number,
  camera: Vector3, reduced: boolean, audible: boolean, crew: ReadonlyMap<string, LiveActorMotion>,
) {
  const signals = watches.get(scene);
  if (!signals) return;
  const tableDist = Math.hypot(camera.x - operations.x, camera.z - operations.z);
  updateOperationsTable(scene, count, night, tableDist < 135);
  if (audible && signals.ready && (count === 0) !== (signals.count === 0) && now > signals.nextHorn) {
    playHarborHorn(count > 0);
    signals.nextHorn = now + 8;
  }
  signals.ready = true;
  signals.count = count;
  signals.update(dt, camera, reduced, crew, night);
}

export const operationSignals: NavalBaseStructure = {
  build(ctx, _buckets, parent) {
    const signals = createSignals(parent);
    watches.set(ctx.core.scene, signals);
    return () => {
      watches.delete(ctx.core.scene);
      signals.dispose();
    };
  },
};

function createSignals(parent: Group) {
  const lamps = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 320);
  lamps.frustumCulled = false;
  lamps.visible = false;
  parent.add(lamps);
  const transform = new Matrix4();
  const tilt = new Matrix4();
  const size = new Vector3(0.12, 0.88, 0.12);
  const blue = new Color(0x63e4ff);
  const amber = new Color(0xffaa39);
  const tint = new Color();
  let clock = 0;
  let power = 0;
  let sortie: ReturnType<typeof createSortie> | undefined;
  let crane: { hook: Object3D; lines: Object3D } | undefined;
  let nextLookup = 0;
  let loading = false;
  let disposed = false;

  function light(x: number, y: number, z: number, length: number, width: number, brightness: number, color: Color) {
    const i = lamps.count++;
    lamps.setMatrixAt(i, transform.makeScale(length, 0.065, width).setPosition(x, y, z));
    lamps.setColorAt(i, tint.copy(color).multiplyScalar(brightness * power));
  }

  // 두 시설은 비동기로 부착된다. 월드가 재건되면 이전 노드 참조도 함께 버린다.
  function connect() {
    if (!sortie && !loading) {
      const fleet = parent.getObjectByName("naval-fleet");
      if (fleet instanceof Group) {
        loading = true;
        void import("./sortie.js").then(({ createSortie }) => {
          if (!disposed) sortie = createSortie(parent, fleet);
        }).catch((error: unknown) => console.warn("[the-world] Failed to load sortie", error));
      }
    }
    if (!crane) {
      const yard = parent.getObjectByName("shipyard-crane");
      const hook = yard?.getObjectByName("N4Hook");
      const lines = yard?.getObjectByName("N4Lines");
      if (hook && lines) crane = { hook, lines };
    }
  }

  function hoist(lift: number) {
    if (!crane) return;
    crane.hook.position.y = lift;
    crane.lines.scale.y = 1 - lift / 7.49;
  }

  return {
    ready: false, count: 0, nextHorn: 0,
    update(dt: number, camera: Vector3, reduced: boolean, crew: ReadonlyMap<string, LiveActorMotion>, night: number) {
      const active = this.count > 0;
      if (!active && !power) return;
      power = reduced ? Number(active) : Math.min(1, Math.max(0, power + dt * (active ? 1.6 : -0.6)));
      if (sortie) sortie.root.visible = false;
      if (!active || reduced) hoist(0);
      lamps.visible = false;
      if (!power) {
        clock = nextLookup = 0;
        return;
      }
      if (!reduced) clock += dt;
      if (Math.hypot(camera.x - flagship.x, camera.z - flagship.z) > 420) return;
      if ((!sortie || !crane) && clock >= nextLookup && !reduced) {
        connect();
        nextLookup = clock + 1;
      }
      lamps.count = 0;
      const strength = Math.min(3, Math.max(1, this.count));
      // 한 줄씩 출항 방향으로 흐르게 하고, 동작 줄이기에서는 고정 등화로 유지한다.
      const phase = reduced ? 0 : clock * (3 + strength);
      for (let i = 0; i < 28; i++) {
        const x = pier.deck.x0 + 3 + i * 4;
        const pulse = Math.max(0, Math.cos(phase - i * 0.62)) ** 6;
        for (const side of [-1, 1]) {
          light(x, pier.y + 0.07, pier.z + side * 2.41, 1.36, 0.14, 0.7 + 4 * pulse, i % 6 ? blue : amber);
        }
      }
      // 항모의 선미부터 선수까지 이어지는 청백색 유도등.
      for (let i = 0; i < 16; i++) {
        const pulse = Math.max(0, Math.cos(phase - i * 0.56)) ** 4;
        const x = flagship.x - 101 + i * 6.25;
        for (const side of [-1, 1]) {
          light(x, deckY + 0.09, flagship.z + 4 + side * 5.4, 3.8, 0.34, 1 + 8 * pulse, blue);
        }
      }
      for (let i = 0; i < 40; i++) {
        const x = flagship.x + i * 2.45;
        const pulse = Math.max(0, Math.cos(phase - 16 * 0.56 - i * 0.48)) ** 4;
        for (const side of [-1, 1]) {
          light(x, deckY + 0.085, flagship.z + 4 + side * 5.4, 2.3, 0.23, 0.9 + 5 * pulse, i > 34 ? amber : blue);
          if (strength > 1) light(x, deckY + 0.085, flagship.z + 4 + side * 5.94, 0.7, 0.33, 0.65 + 3 * pulse, amber);
        }
      }
      // 수신호를 보내는 실제 지휘관 곁에서만 두 유도봉이 교차한다.
      if (active && !reduced) {
        for (const actor of crew.values()) {
          if (actor.spec.role !== "commander" || actor.dutyPhase !== "stationed" || lamps.count + 2 > lamps.instanceMatrix.count) continue;
          if (actor.worldAnim !== "wave" && actor.worldAnim !== "cheer") continue;
          const y = actor.flightAlt > 0 ? deckY : pier.y;
          const angle = actor.worldAnim === "cheer" ? 0.18 : 0.85 + 0.48 * Math.sin(actor.animPhase * 5);
          const dx = Math.cos(actor.yaw);
          const dz = -Math.sin(actor.yaw);
          for (const side of [-1, 1]) {
            const offset = side * (0.43 + 0.42 * Math.sin(angle));
            transform.makeRotationY(actor.yaw).multiply(tilt.makeRotationZ(-side * angle));
            transform.scale(size).setPosition(actor.x + dx * offset, y + 0.6 + 0.42 * Math.cos(angle), actor.z + dz * offset);
            lamps.setMatrixAt(lamps.count, transform);
            lamps.setColorAt(lamps.count++, tint.copy(side > 0 ? blue : amber).multiplyScalar(7 * power));
          }
        }
        const distance = Math.hypot(camera.x - shipyard.x, camera.z - shipyard.z);
        hoist(distance < 110 ? (0.5 - 3.5 * Math.cos(clock * (0.52 + strength * 0.08))) * power : 0);
        if (sortie) {
          sortie.root.visible = true;
          sortie.update(clock, strength, power, night);
        }
      }
      lamps.visible = true;
      lamps.instanceMatrix.needsUpdate = true;
      if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
    },
    dispose() {
      disposed = true;
      hoist(0);
      sortie?.dispose();
      lamps.removeFromParent();
      lamps.dispose();
      lamps.geometry.dispose();
      lamps.material.dispose();
    },
  };
}
