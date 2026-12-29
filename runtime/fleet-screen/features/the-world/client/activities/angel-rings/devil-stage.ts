import { BoxGeometry, Color, type Group, Object3D, TorusGeometry } from "three";
import { skyBatch } from "../../engine/angel-ring.js";
import { worldAsset } from "../../world-assets.js";
import type { RingFlight } from "./course.js";
import { createChainFire } from "./fire.js";

type Gate = ReturnType<RingFlight["gate"]>;

export function createDevilGates(root: Group) {
  const rings = skyBatch(4, worldAsset("activities/devil-rings/devil-ring.glb.gz"), "DevilRing",
    new TorusGeometry(1.09, 0.09, 8, 48), 0xe73658);
  // 사슬 한쪽은 중심에서 +X로 뻗는다. 문이 열릴 때 양쪽으로 감아 올린다.
  const chains = skyBatch(8, worldAsset("activities/devil-rings/fire-chain.glb.gz"), "FireChain",
    new BoxGeometry(1.08, 0.22, 0.1).translate(0.54, 0, 0), 0xff9758);
  root.add(rings.mesh, chains.mesh);
  rings.mesh.visible = chains.mesh.visible = true;
  const dummy = new Object3D();
  const color = new Color();

  let fire: ReturnType<typeof createChainFire> | undefined;
  let time = 0;
  function chain(gate: Gate, y: number, angle: number, fold: number, open: number) {
    const { radius, x, distance } = gate;
    const length = Math.sqrt(radius ** 2 - (y - gate.y) ** 2);
    const hot = gate.chainY !== null;
    if (hot) fire?.draw(x, y, -distance, length, radius, time);
    for (const side of [-1, 1]) {
      dummy.position.set(x + side * length * Math.cos(angle) * open, y + side * length * Math.sin(angle) * open, -distance + 0.08);
      dummy.rotation.z = angle + (side === 1 ? 0 : Math.PI);
      dummy.scale.set(length * (1 - open) * fold, radius, radius);
      dummy.updateMatrix();
      chains.mesh.setMatrixAt(chains.mesh.count, dummy.matrix);
      chains.mesh.setColorAt(chains.mesh.count++, color.setHex(hot ? 0xffba74 : 0xffffff));
    }
  }

  function draw(gate: Gate, current: boolean, barred: boolean, fold = 1, open = 0) {
    const { x, y, distance, radius, chainY } = gate;
    dummy.position.set(x, y, -distance);
    dummy.rotation.z = 0;
    dummy.scale.set(radius * fold, radius, radius);
    dummy.updateMatrix();
    rings.mesh.setMatrixAt(rings.mesh.count, dummy.matrix);
    rings.mesh.setColorAt(rings.mesh.count++, color.setHex(barred && open === 0 ? 0xa58fb8 : current ? 0xffffff : 0xaa7898));
    if (barred && open < 1) {
      for (const angle of [-Math.PI / 4, Math.PI / 4]) chain(gate, y, angle, fold, open);
    } else if (chainY !== null) {
      chain(gate, chainY, 0, 1, 0);
    }
  }

  return {
    draw,
    reset(s: RingFlight) {
      rings.mesh.count = chains.mesh.count = 0;
      if (s.devil && s.tier > 1) fire ??= createChainFire(root);
      time = s.reduced ? 0 : s.seconds;
      fire?.reset(s);
    },
    update() {
      rings.mesh.instanceMatrix.needsUpdate = chains.mesh.instanceMatrix.needsUpdate = true;
      if (chains.mesh.instanceColor) chains.mesh.instanceColor.needsUpdate = true;
      if (rings.mesh.instanceColor) rings.mesh.instanceColor.needsUpdate = true;
    },
    dispose() { rings.dispose(); chains.dispose(); fire?.dispose(); },
  };
}
