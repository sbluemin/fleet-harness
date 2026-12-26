import { createElement } from "react";
import type {
  WorldActivityActionContext,
  WorldActivityDefinition,
  WorldActivityOverlayProps,
  WorldActivitySpot,
} from "../activity-contract.js";
import {
  MUSHROOM_CODEX_STAND,
  MUSHROOM_PATCHES,
  MUSHROOM_PATCH_BY_ID,
  MUSHROOM_PATCH_REGROW_MS,
  MUSHROOM_SPECIES_BY_SLUG,
  getMushroomSaveErrorText,
  isMushroomNight,
  pickMushroomText,
  type MushroomSlug,
} from "./catalog.js";
import { MushroomCodexOverlayView } from "./overlay.js";
import { createMushroomCodexStage } from "./stage.js";

const harvestedAtByPatch = new Map<string, number>();
const inFlightByPatch = new Set<string>();

function isPatchReady(patchId: string): boolean {
  if (inFlightByPatch.has(patchId)) return false;
  const harvestedAt = harvestedAtByPatch.get(patchId);
  if (harvestedAt === undefined) return true;
  return Date.now() - harvestedAt >= MUSHROOM_PATCH_REGROW_MS;
}

const MUSHROOM_SPOTS: readonly WorldActivitySpot[] = [
  {
    id: MUSHROOM_CODEX_STAND.id,
    regionId: "springs",
    lx: MUSHROOM_CODEX_STAND.lx,
    lz: MUSHROOM_CODEX_STAND.lz,
    radius: MUSHROOM_CODEX_STAND.radius,
    prompt: { ko: "버섯 도감 보기", en: "Open Mushroom Codex" },
    icon: "leaf",
    tone: "moss",
    priority: "facility",
  },
  ...MUSHROOM_PATCHES.map((patch): WorldActivitySpot => {
    const species = MUSHROOM_SPECIES_BY_SLUG[patch.slug];
    return {
      id: patch.id,
      regionId: "springs",
      lx: patch.lx,
      lz: patch.lz,
      radius: 2.8,
      prompt: {
        ko: `${species.name.ko} 채집`,
        en: `Pick ${species.name.en}`,
      },
      icon: species.nightOnly ? "moon" : "leaf",
      tone: species.nightOnly ? "cerulean" : "moss",
      priority: "facility",
      isAvailable: (ctx) => {
        if (!isPatchReady(patch.id)) return false;
        if (species.nightOnly && !isMushroomNight(ctx.nightFactor, ctx.timeMode)) return false;
        return true;
      },
    };
  }),
];

async function handleHarvestPatch(
  patchId: string,
  ctx: WorldActivityActionContext,
): Promise<void> {
  const patch = MUSHROOM_PATCH_BY_ID[patchId];
  if (!patch) return;
  if (!isPatchReady(patch.id)) return;

  const species = MUSHROOM_SPECIES_BY_SLUG[patch.slug];
  if (species.nightOnly && !isMushroomNight(ctx.nightFactor, ctx.timeMode)) {
    ctx.pushToast({
      ko: "이 버섯은 밤이 되어야 빛나며 피어나요.",
      en: "This mushroom only blooms under night skies.",
    });
    return;
  }

  const wasDiscovered = ctx.storage.getRecord(species.codexRecordId) > 0;
  const prevCount = ctx.storage.getItemCount(species.itemId);
  inFlightByPatch.add(patch.id);
  try {
    const result = await ctx.storage.mutate({
      itemDeltas: [{ id: species.itemId, delta: 1 }],
      recordOps: [{ id: species.codexRecordId, mode: "add", value: 1 }],
    });
    if (!result.applied) {
      ctx.pushToast(getMushroomSaveErrorText(result.reason));
      return;
    }

    harvestedAtByPatch.set(patch.id, Date.now());
    ctx.sendEngineCommand("harvest", { patchId: patch.id });
    ctx.playSfx(wasDiscovered ? "pop" : "sparkle");

    if (!wasDiscovered) {
      ctx.pushToast({
        ko: `새 버섯 발견! ${species.name.ko}을(를) 도감에 기록했어요.`,
        en: `New discovery! Recorded ${species.name.en} in your codex.`,
      });
      ctx.openOverlay({ highlightSlug: species.slug });
    } else {
      const nextCount = prevCount + 1;
      ctx.pushToast({
        ko: `${pickMushroomText(species.name, "ko")} 채집 (+1 · 보유 ${nextCount}개)`,
        en: `Picked ${pickMushroomText(species.name, "en")} (+1 · Bag ${nextCount})`,
      });
    }
  } finally {
    inFlightByPatch.delete(patch.id);
  }
}

function MushroomCodexOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const rawHighlight =
    session.payload && typeof session.payload === "object"
      ? (session.payload as { readonly highlightSlug?: unknown }).highlightSlug
      : undefined;
  const highlightSlug: MushroomSlug | null =
    typeof rawHighlight === "string" && rawHighlight in MUSHROOM_SPECIES_BY_SLUG
      ? (rawHighlight as MushroomSlug)
      : null;

  return createElement(MushroomCodexOverlayView, {
    locale: ctx.locale,
    nightFactor: ctx.nightFactor,
    timeMode: ctx.timeMode,
    getItemCount: ctx.storage.getItemCount,
    getRecord: ctx.storage.getRecord,
    highlightSlug,
    onClose,
  });
}

export const mushroomCodexActivity: WorldActivityDefinition = {
  id: "mushroom-codex",
  spots: MUSHROOM_SPOTS,
  createStage(ctx) {
    return createMushroomCodexStage({
      getGroundHeight: ctx.getGroundHeight,
      getRegionPlacement: ctx.getRegionPlacement,
      isReducedMotion: ctx.isReducedMotion,
      spawnBurst: ctx.spawnBurst,
    });
  },
  onInteract(resolved, ctx) {
    if (resolved.spot.id === MUSHROOM_CODEX_STAND.id) {
      ctx.playSfx("select");
      ctx.openOverlay();
      return;
    }
    void handleHarvestPatch(resolved.spot.id, ctx);
  },
  Overlay: MushroomCodexOverlay,
};
