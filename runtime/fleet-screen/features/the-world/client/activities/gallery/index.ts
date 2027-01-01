import { getWorldStoreSnapshot } from "../../world-store.js";
import type { WorldActivityDefinition } from "../activity-contract.js";
import type { GallerySite } from "./layout.js";
import { GalleryOverlay } from "./overlay.js";
import { createGalleryStage } from "./stage.js";

export function galleryAt(site: GallerySite): WorldActivityDefinition {
  return {
    id: "gallery",
    notebook: { name: { ko: "소품 전시관", en: "Gallery" }, icon: "hat" },
    spots: [{
      id: "gallery-entrance",
      ...site.approach,
      radius: 2.1,
      prompt: { ko: "전시관 둘러보기", en: "Visit the gallery" },
      isAvailable: () => !!getWorldStoreSnapshot().collection,
    }],
    createStage: ctx => createGalleryStage(ctx, site),
    onInteract: (_spot, ctx) => ctx.openOverlay(),
    Overlay: GalleryOverlay,
  };
}
