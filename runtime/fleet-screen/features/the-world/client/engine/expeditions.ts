import { Group, Vector3, type Object3D, type Raycaster, type Scene } from "three";
import { EXPEDITION_MOORING_MS, type WorldExpedition } from "../../shared/world-types.js";
import { worldAsset } from "../world-assets.js";
import { disposeObjectTree } from "./instanced-buckets.js";
import { WORLD_WATER_Y } from "./regions/region-layout.js";
import { loadNavalModel } from "./regions/naval-base/load-model.js";

interface Passage {
  objective: WorldExpedition;
  hull: Group;
  islands: Group;
  treasure: Object3D;
  progress: number;
  from: number;
  target: number;
  time: number;
  lane: number;
  deck: Vector3;
}

// 한 항로의 길이와 선체, 섬의 폭을 포함한 간격. 앞의 세 줄은 부두에서 보인다.
const dock = (lane: number) => ({
  x: 437 + Math.floor(lane / 3) * 22,
  z: -37 - (lane % 3) * 9,
});
const leg = (n: number, total: number) => total ? n / total : 0;

/** 주 부두 북쪽에 출항 중인 목표를 모은다. 배와 섬은 같은 모델을 공유한다. */
export function createExpeditions(scene: Scene) {
  const passages = new Map<string, Passage>();
  const passengers = new Map<string, Passage>();
  const fleet = new Group();
  scene.add(fleet);
  let models: Group | null = null;
  let loading = false;
  let disposed = false;
  let latest: readonly WorldExpedition[] = [];


  function place(p: Passage, wave: number) {
    const { x, z } = dock(p.lane);
    const t = p.progress;
    p.hull.position.set(x + t * 16, WORLD_WATER_Y + wave, z - t * 4);
    p.hull.rotation.y = p.objective.doneAt ? Math.PI + 0.24 : 0.24;
    p.deck.set(-.79, .77, .24).applyQuaternion(p.hull.quaternion).add(p.hull.position);
  }

  function sync(objectives: readonly WorldExpedition[]) {
    latest = objectives;
    if (!models) {
      if (loading || !objectives.length) return;
      loading = true;
      void loadNavalModel(worldAsset("activities/expedition.glb.gz")).then(({ scene: source }) => {
        if (disposed) { disposeObjectTree(source); return; }
        models = source;
        sync(latest);
      }).catch(() => { loading = false; });
      return;
    }
    const now = Date.now();
    const present = new Set(objectives.map(o => o.id));
    for (const [id, p] of passages) {
      if (!present.has(id)) {
        fleet.remove(p.hull, p.islands);
        passages.delete(id);
      }
    }
    passengers.clear();
    let nextDeparture = 0;
    const lanes = new Set(Array.from(passages.values(), p => p.lane));
    for (const objective of objectives) {
      if (objective.doneAt && now - objective.doneAt >= EXPEDITION_MOORING_MS) continue;
      const { id, completed, total, doneAt } = objective;
      const target = doneAt ? 0 : .16 + .84 * leg(completed, total);
      let p = passages.get(id);
      const rebuild = !p || p.objective.completed !== completed || p.objective.total !== total;
      if (!p) {
        while (lanes.has(nextDeparture)) nextDeparture++;
        const lane = nextDeparture++;
        const hull = new Group();
        const islands = new Group();
        const treasure = models.getObjectByName("Treasure")!.clone();
        treasure.position.set(1.42, .87, -.14);
        treasure.scale.setScalar(1.78);
        treasure.rotation.y = -.76;
        hull.add(models.getObjectByName("Cutter")!.clone(), treasure);
        fleet.add(hull, islands);
        // 다시 들어왔을 때 이미 돌아온 배의 귀환을 재생하지 않는다.
        p = { objective, hull, islands, treasure, lane, deck: new Vector3(), progress: 0, target: 0, from: 0, time: 0 };
        passages.set(id, p);
      }
      if (p.target !== target) {
        p.from = p.progress;
        p.target = target;
        p.time = 0;
      }
      p.treasure.visible = !!doneAt;
      p.objective = objective;
      place(p, 0);
      // 긴 항해에서는 다음 섬 전후만 같은 항로에 이어 그린다.
      if (rebuild) {
        p.islands.clear();
        const home = dock(p.lane);
        const start = Math.max(0, Math.min(total - 4, completed - 2));
        for (let i = start; i < Math.min(total, start + 4); i++) {
          const island = models.getObjectByName("Islet")!.clone();
          const ratio = total > 4 ? (i - start + 1) / 4 : (i + 1) / total;
          island.position.set(home.x + ratio * 15, WORLD_WATER_Y, home.z - 3.4 - ratio * 4);
          island.scale.setScalar(i < completed ? .94 : .67);
          p.islands.add(island);
        }
      }
      // 동시에 여러 목표가 있으면 가장 최근에 출항한 배 한 척에만 태운다.
      const other = passengers.get(objective.owner)?.objective;
      if (!other || (!!other.doneAt && !doneAt) || (!!other.doneAt === !!doneAt && objective.started > other.started)) {
        passengers.set(objective.owner, p);
      }
    }
  }
  return {
    sync,
    update(dt: number, seconds: number, reduced: boolean) {
      if (!passages.size) return;
      const now = Date.now();
      for (const [id, p] of passages) {
        if (p.objective.doneAt && now - p.objective.doneAt >= EXPEDITION_MOORING_MS) {
          fleet.remove(p.hull, p.islands);
          passages.delete(id);
          if (passengers.get(p.objective.owner) === p) passengers.delete(p.objective.owner);
          continue;
        }
        p.time = reduced ? 1 : Math.min(1, p.time + dt / (p.objective.doneAt ? 3 : 1.65));
        const t = p.time;
        p.progress = p.from + (p.target - p.from) * t * t * (3 - 2 * t);
        place(p, reduced ? 0 : .057 * Math.sin(seconds * 1.8 + p.lane));
      }
    },
    deck: (owner: string) => passengers.get(owner)?.deck,
    anchor: (id: string) => passages.get(id)?.hull.position,
    pick(raycaster: Raycaster) {
      let nearest = Infinity;
      let hit: WorldExpedition | undefined;
      for (const p of passages.values()) {
        const contact = raycaster.intersectObject(p.hull, true)[0];
        if (contact && contact.distance < Math.min(nearest, 90)) {
          nearest = contact.distance;
          hit = p.objective;
        }
      }
      return hit;
    },
    dispose() {
      disposed = true;
      fleet.removeFromParent();
      if (models) disposeObjectTree(models);
      passages.clear();
      passengers.clear();
    },
  };
}
