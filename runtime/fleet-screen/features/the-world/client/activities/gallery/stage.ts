import { Group } from "three";
import { getWorldStoreSnapshot } from "../../world-store.js";
import type { WorldActivityEngineContext, WorldActivityEngineStage, WorldMonggleLease } from "../activity-contract.js";
import { buildings } from "./exterior.js";
import { hangPrint } from "./photograph.js";
import { aquariumCamera, createAquarium } from "./aquarium.js";
import { createDisplay } from "./display.js";
import { firstPage, galleryPoint, type GallerySite, type GalleryView } from "./layout.js";

function camera(site: GallerySite, y: number, view: GalleryView) {
  if (view.tank) return aquariumCamera(site, y, view);
  // Stay at the walking FOV. Fit the case between the Console rail and the editor by moving the camera.
  const width = Math.max(.2, 1 - view.sidebar - view.left) * view.aspect;
  if (view.photo) {
    const height = Math.max(2.96 / (1 - view.bottom), 4.25 / width);
    const offset = 1.185 + height * view.aspect * (view.sidebar - view.left) / 2;
    const target = galleryPoint(site, 7.36, offset);
    const from = galleryPoint(site, 7.36 - height / (2 * Math.tan(22 * Math.PI / 180)), offset);
    const eye = y + 4.7 - view.bottom * height / 2;
    return { id: "gallery", hidePlayer: true, posX: from.x, posY: eye, posZ: from.z,
      lookAtX: target.x, lookAtY: eye, lookAtZ: target.z, fov: 44 };
  }
  const height = Math.max(2.4 / (1 - view.bottom), (view.wall ? 4.28 : 4.48) / width);
  const distance = height / (2 * Math.tan(22 * Math.PI / 180));
  const offset = height * view.aspect * (view.sidebar - view.left) / 2 * 2.4;
  const focus = view.wall ? -1.86 : .63;
  const target = galleryPoint(site, offset, focus * 2.4);
  const from = galleryPoint(site, offset, (focus + distance) * 2.4);
  const eye = y + ((view.wall ? 2.02 : 1.15) - view.bottom * height / 2) * 2.4;
  return {
    id: "gallery", hidePlayer: true,
    posX: from.x, posY: eye + (view.wall ? .28 : distance * .44), posZ: from.z,
    lookAtX: target.x, lookAtY: eye, lookAtZ: target.z,
    fov: 44,
  };
}

export function createGalleryStage(ctx: WorldActivityEngineContext, site: GallerySite): WorldActivityEngineStage {
  const root = new Group();
  // The inspection camera can back out beyond the portal on narrow screens.
  // Keep the closed interior and its camera above plaza traffic while the facade is hidden.
  const roomY = site.y + 16;
  let aquarium: ReturnType<typeof createAquarium> | undefined;
  root.rotation.y = site.yaw;
  root.position.set(site.x, roomY, site.z);
  root.visible = false;
  let display: ReturnType<typeof createDisplay> | undefined;
  let owner: ReturnType<typeof buildings.get>;
  let view: GalleryView | undefined;
  let visitor: WorldMonggleLease | undefined;
  let nextVisit = 0;
  let leaveAt = 0;
  let previous: ReturnType<typeof getWorldStoreSnapshot>["collection"];
  let lastOwned: readonly string[] | undefined;
  let removePrint: (() => void) | undefined;
  function leave() {
    removePrint?.();
    removePrint = undefined;
    if (root.visible) ctx.setCameraOverride(null);
    root.visible = false;
    view = undefined;
    previous = undefined;
    visitor?.release();
    visitor = undefined;
  }
  function removeRoom() {
    aquarium?.dispose();
    aquarium = undefined;
    display?.dispose();
    display = undefined;
    previous = undefined;
    owner = undefined;
  }
  function unload() {
    leave();
    removeRoom();
  }
  return {
    root,
    onCommand(command, payload) {
      if (command === "world-leave") unload();
      if (command === "leave") leave();
      if (command === "photograph") {
        removePrint?.();
        removePrint = typeof payload === "string" ? hangPrint(root, payload) : undefined;
      }
      if (command === "preview") {
        view = payload as GalleryView;
        if (root.visible) ctx.setCameraOverride(camera(site, roomY, view));
        previous = undefined;
      }
    },
    update({ playerX, playerZ, cameraX, cameraZ, night, elapsed }) {
      const building = buildings.get(ctx.assets);
      if (owner && owner !== building) removeRoom();
      if (!building) return;
      if (view && display?.ready && !root.visible) {
        ctx.setCameraOverride(camera(site, roomY, view));
        root.visible = true;
      }
      building.update(Math.hypot(cameraX - site.x, cameraZ - site.z), night, root.visible);
      if (Math.hypot(playerX - site.x, playerZ - site.z) > 26) {
        if (display || visitor || view) unload();
        return;
      }
      const { collection, wardrobe: { owned } } = getWorldStoreSnapshot();
      if (!collection) {
        if (display || visitor || view) unload();
        return;
      }
      // Prepare the hidden room on the last few steps, before the inspection camera turns.
      if (view || Math.hypot(playerX - site.approach.x, playerZ - site.approach.z) < 6) {
        if (!display) {
          owner = building;
          display = createDisplay(building.materials);
          root.add(display.root);
        }
        if (previous !== collection || lastOwned !== owned) {
          display.show(owned, collection, view?.exhibits ?? collection.exhibits, view?.page ?? firstPage(owned));
          previous = collection;
          lastOwned = owned;
        }
        if (root.visible) {
          display.update(night, elapsed, ctx.isReducedMotion());
          if (view?.tank) {
            aquarium ??= createAquarium(root);
            aquarium.update(ctx.getStorage().records, elapsed, ctx.isReducedMotion());
          }
          if (aquarium) aquarium.root.visible = !!view?.tank;
        }
      } else if (display) {
        removeRoom();
      }
      if (visitor && (!visitor.active || elapsed >= leaveAt || view)) {
        visitor.release();
        visitor = undefined;
      }
      if (view || visitor || elapsed < nextVisit || !owned.length) return;
      nextVisit = elapsed + 6;
      const spot = galleryPoint(site, -4.8, 7.65);
      if (!ctx.isWalkable(spot.x, spot.z) || Math.hypot(playerX - spot.x, playerZ - spot.z) < 1.6) return;
      const actor = ctx.getRestingMonggles({
        nearX: spot.x, nearZ: spot.z, maxDistance: 12, includeCompanions: false, includeLeased: false,
      })[0];
      if (!actor) return;
      const lease = ctx.borrowMonggle(actor.id);
      if (!lease) return;
      if (!lease.moveTo(spot.x, spot.z, { faceX: site.x, faceZ: site.z })) {
        lease.release();
        return;
      }
      visitor = lease;
      leaveAt = elapsed + 12;
      nextVisit = elapsed + 38;
    },
    dispose: unload,
  };
}
