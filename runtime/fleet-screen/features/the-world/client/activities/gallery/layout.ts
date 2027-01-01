import { WORLD_PROP_SETS } from "../../props/index.js";

export interface GallerySite {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly approach: { readonly x: number; readonly z: number };
  readonly yaw: number;
}

export function galleryPoint(site: GallerySite, right: number, front: number) {
  const sin = Math.sin(site.yaw);
  const cos = Math.cos(site.yaw);
  return { x: site.x + right * cos + front * sin, z: site.z - right * sin + front * cos };
}

export const CAPACITY = 8;
export const wallPages = WORLD_PROP_SETS.flatMap(set =>
  Array.from({ length: Math.ceil(set.props.length / CAPACITY) }, (_, page) => ({
    set, page, pieces: set.props.slice(page * CAPACITY, (page + 1) * CAPACITY),
  })),
);

export function firstPage(owned: readonly string[]) {
  return Math.max(0, wallPages.findIndex(({ pieces }) => pieces.some(prop => owned.includes(prop.id))));
}

export interface GalleryView {
  readonly wall: boolean;
  readonly photo?: boolean;
  readonly tank?: boolean;
  readonly page: number;
  readonly exhibits: readonly string[];
  readonly aspect: number;
  readonly sidebar: number;
  readonly left: number;
  readonly bottom: number;
}
