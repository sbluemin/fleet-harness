import {
  BatchedMesh, Group, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  SRGBColorSpace, TextureLoader, Vector3, type BufferGeometry,
} from "three";
import { disposeObjectTree } from "../../instanced-buckets.js";
import type { RegionFrame } from "../region-contract.js";
import { NAVAL_BASE_LAYOUT as base, NAVAL_PIER_LIGHTS } from "./layout.js";
import { loadNavalModel } from "./load-model.js";
import { worldAsset } from "../../../world-assets.js";

const { deck, lookout, y } = base.pier;
const detailRanges = { Edge: 92, Rail: 76, Light: 175, Beacon: 118, Bollard: 100, Barrier: 155 };
type Part = keyof typeof detailRanges;

function placements() {
  const byPart: Record<Part, Matrix4[]> = { Edge: [], Rail: [], Light: [], Beacon: [], Bollard: [], Barrier: [] };
  function place(part: Part, x: number, z: number, yaw: number, width = 6, height: number = y) {
    const transform = new Matrix4().makeRotationY(yaw);
    if (width !== 6) transform.scale(new Vector3(width / 6, 1, 1));
    transform.setPosition(x - base.center.x, height + (part === "Edge" ? 0.032 : 0.015), z - base.center.z);
    byPart[part].push(transform);
  }

  // 가운데 4m는 항상 비운다. 전망대의 남쪽 가장자리만 바깥으로 옮긴다.
  for (const side of [-1, 1]) {
    const yaw = side < 0 ? Math.PI : 0;
    for (let start: number = deck.x0; start < deck.x1; start += 6) {
      const x = start + 3;
      const recess = side > 0 && x >= lookout.x0 && x < lookout.x1;
      const z = recess ? lookout.z1 : side < 0 ? deck.z0 : deck.z1;
      const left = side > 0 && start >= lookout.x0 && !recess ? Math.max(start, lookout.x1) : start;
      const right = recess && start + 12 > lookout.x1 ? lookout.x1 : start + 6;
      const mid = (left + right) / 2;
      place("Edge", mid, z, yaw, right - left);
      const lamp = NAVAL_PIER_LIGHTS.some(p => p.x === x && p.side === side);
      if (lamp) place("Light", x, z, yaw);
      else if ((start - deck.x0) % 24 === (side > 0 ? 0 : 12)) place("Bollard", mid, z, yaw);
      else place("Rail", mid, z, yaw, right - left);
      if (right < deck.x1 && (start - deck.x0) % 12 === 0) place("Beacon", right, z, yaw);
    }
  }
  const outer = Math.PI / 2;
  place("Edge", deck.x1, base.pier.z, outer);
  place("Rail", deck.x1, base.pier.z, outer);
  for (const z of [deck.z0 + 0.5, deck.z1 - 0.5]) place("Light", deck.x1, z, outer);
  for (const x of [lookout.x0, lookout.x1]) {
    const yaw = x === lookout.x0 ? -outer : outer;
    const length = lookout.z1 - deck.z1;
    for (const part of ["Edge", "Rail"] as const) place(part, x, deck.z1 + length / 2, yaw, length);
  }

  // 중앙 안벽과 외항 보행 끝. 회수 경사로와 크레인의 작업 구역은 건드리지 않는다.
  const turn = base.eastWalk;
  for (let z = turn.z0 + 3; z < turn.z1; z += 6) {
    place("Edge", turn.x1, z, outer);
    place(z === turn.z0 + 9 ? "Light" : "Rail", turn.x1, z, outer);
  }
  const spans = Math.round((turn.x1 - turn.x0) / 6);
  const span = (turn.x1 - turn.x0) / spans;
  for (let i = 0; i < spans; i++) {
    const x = turn.x0 + span * (i + 0.5);
    place("Edge", x, turn.z1, 0, span);
    place("Rail", x, turn.z1, 0, span);
    if (i > 0) place("Light", x - span / 2, turn.z1, 0);
  }
  for (const [from, to] of [[turn.z1, deck.z0], [deck.z1, base.quays.central.z1]] as const) {
    for (let z = from + 3; z <= to - 3; z += 6) {
      place("Edge", deck.x0, z, outer);
      place(z % 4 === 0 ? "Bollard" : "Rail", deck.x0, z, outer);
    }
  }
  for (const sign of [-1, 1]) {
    const yaw = sign === 1 ? 0 : Math.PI;
    for (let x = 398; x < 456; x += 6) {
      place("Barrier", x, sign * base.coast.walkingLimit, yaw, 6, 3.2);
    }
  }
  return byPart;
}

function createHardware() {
  const loader = new TextureLoader();
  const map = loader.load(worldAsset("regions/naval-base/quay-color.webp"));
  const normalMap = loader.load(worldAsset("regions/naval-base/quay-normal.webp"));
  const orm = loader.load(worldAsset("regions/naval-base/quay-orm.webp"));
  for (const tex of [map, normalMap, orm]) {
    tex.flipY = false;
    tex.anisotropy = 4;
  }
  map.colorSpace = SRGBColorSpace;
  const hardware = new MeshStandardMaterial({
    map, normalMap, aoMap: orm, roughnessMap: orm, metalnessMap: orm, metalness: 1,
  });
  hardware.normalScale.y = -1;
  hardware.addEventListener("dispose", () => {
    map.dispose();
    normalMap.dispose();
    orm.dispose();
  });
  return hardware;
}

interface DetailPart {
  geometry: BufferGeometry;
  transforms: Matrix4[];
  radius: number;
}

/** 종류가 다른 난간·방현재도 같은 아틀라스를 쓴다. 조명과 본체를 각각 한 번만 제출한다. */
function detailBatch(parts: DetailPart[], lights: boolean) {
  let count = 0, vertices = 0, indices = 0;
  for (const { geometry, transforms } of parts) {
    count += transforms.length;
    vertices += geometry.getAttribute("position").count;
    indices += geometry.index!.count;
  }
  const material = lights ? new MeshBasicMaterial({ vertexColors: true }) : createHardware();
  const mesh = new BatchedMesh(count, vertices, indices, material);
  mesh.name = lights ? "quay-lamps" : "quay-fittings";
  mesh.sortObjects = false;
  mesh.receiveShadow = !lights;
  const instances: { id: number; radius: number; position: Vector3 }[] = [];
  for (const { geometry, transforms, radius } of parts) {
    const shape = mesh.addGeometry(geometry);
    for (const transform of transforms) {
      const id = mesh.addInstance(shape);
      mesh.setMatrixAt(id, transform);
      mesh.setVisibleAt(id, false);
      instances.push({ id, radius, position: new Vector3().setFromMatrixPosition(transform) });
    }
  }
  const camera = new Vector3();
  return {
    mesh,
    update(frame: RegionFrame) {
      camera.set(frame.cameraX, frame.cameraY ?? 0, frame.cameraZ);
      for (const { id, radius, position } of instances) {
        const visible = mesh.getVisibleAt(id);
        const show = camera.distanceToSquared(position) < (radius + (visible ? 8 : 0)) ** 2;
        if (visible !== show) mesh.setVisibleAt(id, show);
      }
      if (lights) material.color.setScalar(0.55 + frame.night * 2.8);
    },
    dispose() {
      mesh.removeFromParent();
      mesh.dispose();
      material.dispose();
    },
  };
}

export function createQuayDetails() {
  const root = new Group();
  root.name = "naval-quay-details";
  const batches: ReturnType<typeof detailBatch>[] = [];
  let disposed = false;
  let requested = false;
  async function mount() {
    const { scene } = await loadNavalModel(worldAsset("regions/naval-base/quay-edge.glb.gz"));
    try {
      if (disposed) return;
      const locations = placements();
      const lights: DetailPart[] = [], fittings: DetailPart[] = [];
      scene.traverse(part => {
        if (!(part instanceof Mesh) || !(part.material instanceof MeshStandardMaterial)) return;
        const name = part.name.split("_")[0] as Part;
        const list = part.material.name === "lamps" ? lights : fittings;
        list.push({ geometry: part.geometry, transforms: locations[name], radius: detailRanges[name] });
      });
      batches.push(detailBatch(fittings, false));
      batches.push(detailBatch(lights, true));
      for (const batch of batches) root.add(batch.mesh);
    } finally {
      disposeObjectTree(scene);
    }
  }
  return {
    root,
    dispose() {
      disposed = true;
      for (const batch of batches) batch.dispose();
    },
    update(frame: RegionFrame) {
      if (!requested && frame.edgeDistance < 200) {
        requested = true;
        void mount().catch(error => console.warn("[the-world] Failed to load quay details", error));
      }
      for (const batch of batches) batch.update(frame);
    },
  };
}
