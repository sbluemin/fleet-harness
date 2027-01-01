import type { Object3D } from "three";
import type { WorldActivityEngineContext, WorldActivityEngineStage, WorldMonggleLease } from "../activity-contract.js";
import { fairModels } from "./fair.js";
import { fits, lots, placed, plans, updateLot, type Placed } from "./furniture.js";

type Site = Placed & { r: number; mesh?: Object3D | undefined };

export function decorStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const models = fairModels();
  const field = ctx.village;
  const sites: Site[] = [];
  let revision = field?.version;
  let notes: Readonly<Record<string, string>> | undefined;
  let previousSupplies: Readonly<Record<string, number>> | undefined;
  let waitingForSpace = false;
  let nextCheck = 0;
  let occupied: Site | undefined;
  const guests: WorldMonggleLease[] = [];
  function leave() {
    for (const guest of guests) guest.release();
    guests.length = 0;
    occupied = undefined;
  }
  function gather(site: Site) {
    const bench = site.kind === 0;
    const yaw = site.turn * Math.PI / 2;
    const frontX = Math.sin(yaw);
    const frontZ = Math.cos(yaw);
    const idle = ctx.getRestingMonggles({ roles: ["commodore"], nearX: site.x, nearZ: site.z });
    for (const candidate of idle) {
      const guest = ctx.borrowMonggle(candidate.id);
      if (!guest) continue;
      const side = bench ? 0 : guests.length === 0 ? -.78 : .78;
      const x = site.x + frontX * 1.85 + frontZ * side;
      const z = site.z + frontZ * 1.85 - frontX * side;
      const ok = bench
        ? guest.attach(() => ({ x: site.x, y: ctx.getGroundHeight(site.x, site.z) + .58, z: site.z, yaw, pose: "sit" }))
        : guest.placeAt(x, z, { faceX: site.x, faceZ: site.z, allowNearPlayer: true });
      if (!ok) { guest.release(); continue; }
      if (!bench) guest.emote("cheer", 1.2);
      guest.speak(ctx.getLocale() === "en" ? (bench ? "What a view!" : "Snack time!") : (bench ? "여기 좋다!" : "간식이다!"), 2.2);
      guests.push(guest);
      if (guests.length >= (bench ? 1 : 2)) break;
    }
    occupied = site;
  }

  return {
    root: models.root,
    update(frame) {
      if (!field || (frame.elapsed < nextCheck && revision === field.version)) return;
      nextCheck = frame.elapsed + .32;
      const storage = ctx.getStorage();
      if (revision !== field.version || notes !== storage.notes || (waitingForSpace && previousSupplies !== storage.items)) {
        leave();
        notes = storage.notes;
        previousSupplies = storage.items;
        waitingForSpace = false;
        revision = field.version;
        field.replaceFurniture([]);
        models.root.clear();
        sites.length = 0;
        for (const lot of lots(field.villages, ctx.getLocale() === "en")) {
          const pieces = placed(lot, storage);
          if (!pieces?.length) continue;
          const kept: Placed[] = [];
          const blocked: Placed[] = [];
          for (const p of pieces) {
            if (!fits(field, lot, p)) { blocked.push(p); continue; }
            kept.push(p);
            sites.push({ ...p, r: plans[p.kind]!.radius });
          }
          if (blocked.length) {
            // 성장한 건물이 차지한 자리만 걷는다. 가방이 가득 차면 원래 기록과 재료를 보존한다.
            void updateLot(lot, storage, kept, blocked, true).then(result => {
              if (!result.applied) waitingForSpace = true;
              else ctx.pushToast({ ko: `${lot.label}에 건물이 들어서 가구 재료를 돌려받았어요.`,
                en: `Furniture materials returned after construction in ${lot.label}.` });
            });
          }
        }
        field.replaceFurniture(sites);
      }
      let nearest: Site | undefined;
      let distance = 12;
      for (const site of sites) {
        const near = Math.hypot(frame.cameraX - site.x, frame.cameraZ - site.z) < 72;
        if (near && !site.mesh && models.load()) {
          site.mesh = models.add(plans[site.kind]!.model, site.x, ctx.getGroundHeight(site.x, site.z), site.z, site.turn * Math.PI / 2);
        }
        if (site.mesh) site.mesh.visible = near;
        if (site.kind !== 0 && site.kind !== 3) continue;
        const d = Math.hypot(frame.playerX - site.x, frame.playerZ - site.z);
        if (d < distance) { nearest = site; distance = d; }
      }
      if (occupied !== nearest || guests.some(g => !g.active)) leave();
      if (nearest?.mesh && !occupied) gather(nearest);
    },
    onCommand(cmd) { if (cmd === "world-leave") leave(); },
    dispose() { leave(); field?.replaceFurniture([]); models.dispose(); },
  };
}
