import { Mesh, type BufferGeometry } from "three";
import { markSharedGeometry } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { worldAsset } from "../../world-assets.js";

/** 덩굴 그네 조형물. 색은 정점에 있고 재질은 쓰는 쪽이 입힌다. 한 번 읽은 형상을 모든 스테이지가 함께 쓴다. */
export type SwingModel =
  | "Deck" | "DeckLamp" | "DeckLampCap" | "BellFrame" | "Bell" | "Snag" | "Sign"
  | "Vine" | "SnapVine" | "GlowVine" | "GlowBlooms" | "Raft" | "MushroomStem" | "MushroomCap";

let pending: Promise<ReadonlyMap<string, BufferGeometry>> | null = null;

export function loadSwingModels(): Promise<ReadonlyMap<string, BufferGeometry>> {
  pending ??= loadNavalModel(worldAsset("activities/forest-swing/course.glb.gz")).then(({ scene }) => {
    const parts = new Map<string, BufferGeometry>();
    scene.traverse((child) => {
      if (child instanceof Mesh) parts.set(child.name, markSharedGeometry(child.geometry as BufferGeometry));
    });
    return parts;
  }).catch((error: unknown) => {
    pending = null;
    throw error;
  });
  return pending;
}
