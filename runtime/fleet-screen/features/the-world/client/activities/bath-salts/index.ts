import { createElement, useCallback, useState } from "react";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import type {
  WorldActivityDefinition,
  WorldActivityOverlayProps,
  WorldActivitySeatAction,
  WorldActivitySpot,
} from "../activity-contract.js";
import {
  BATH_POOL_SPOTS,
  BATH_SALTS,
  BATH_SALT_BY_SLUG,
  BATH_SALT_MIXES_RECORD_ID,
  BATH_SALT_USES_RECORD_ID,
  findNearestSpringsPoolIndex,
  getBathSaltErrorText,
  mixBathSaltColors,
  type BathSaltSlug,
} from "./catalog.js";
import { BathSaltsOverlayView } from "./overlay.js";
import { createBathSaltsStage, getActiveBathPoolSnapshot } from "./stage.js";

const BATH_SALT_SPOTS: readonly WorldActivitySpot[] = BATH_POOL_SPOTS.map((spot) => ({
  id: spot.id,
  regionId: "springs",
  lx: spot.lx,
  lz: spot.lz,
  radius: spot.radius,
  prompt: { ko: "입욕제 넣기", en: "Add Bath Salt" },
  icon: "sparkle",
  tone: "plum",
  priority: "facility",
}));

const BATH_SALT_SEAT_ACTIONS: readonly WorldActivitySeatAction[] = [
  {
    id: "bath-salt-onsen-pour",
    seatKinds: ["onsen"],
    label: { ko: "입욕제 고르기", en: "Choose bath salts" },
    icon: "sparkle",
    primary: true,
    onTrigger(seat, ctx) {
      const poolIndex = findNearestSpringsPoolIndex(seat.x, seat.z, REGION_PLACEMENTS.springs);
      ctx.playSfx("select");
      ctx.openOverlay({ poolIndex });
    },
  },
];

function BathSaltsOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const [busy, setBusy] = useState(false);

  const rawPoolIndex =
    session.payload && typeof session.payload === "object"
      ? (session.payload as { readonly poolIndex?: unknown }).poolIndex
      : undefined;
  const poolIndex =
    typeof rawPoolIndex === "number" && rawPoolIndex >= 0 && rawPoolIndex < BATH_POOL_SPOTS.length
      ? Math.floor(rawPoolIndex)
      : findNearestSpringsPoolIndex(ctx.playerX, ctx.playerZ, REGION_PLACEMENTS.springs);

  const handleGatherAssortment = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await ctx.storage.mutate({
        itemDeltas: BATH_SALTS.map((salt) => ({ id: salt.itemId, delta: 1 })),
      });
      if (!result.applied) {
        ctx.pushToast(getBathSaltErrorText(result.reason));
        return;
      }
      ctx.playSfx("pop");
      ctx.pushToast({
        ko: "온천 선반에서 입욕제 5종을 하나씩 챙겼어요.",
        en: "Picked up one of each bath salt from the shelf.",
      });
    } finally {
      setBusy(false);
    }
  }, [busy, ctx]);

  const handleGatherOne = useCallback(
    async (slug: BathSaltSlug) => {
      if (busy) return;
      const spec = BATH_SALT_BY_SLUG[slug];
      setBusy(true);
      try {
        const result = await ctx.storage.mutate({
          itemDeltas: [{ id: spec.itemId, delta: 2 }],
        });
        if (!result.applied) {
          ctx.pushToast(getBathSaltErrorText(result.reason));
          return;
        }
        ctx.playSfx("pop");
        ctx.pushToast({
          ko: `${spec.name.ko} 2개를 챙겼어요.`,
          en: `Picked up 2 ${spec.name.en}.`,
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, ctx],
  );

  const handlePour = useCallback(
    async (targetPoolIndex: number, slugs: readonly BathSaltSlug[]) => {
      if (busy || slugs.length === 0) return;
      const uniqueSlugs = Array.from(new Set(slugs)).slice(0, 2);
      const currentSnap = getActiveBathPoolSnapshot(targetPoolIndex);
      const isLiveMix =
        uniqueSlugs.length === 1 &&
        currentSnap !== null &&
        currentSnap.mixed.slugs[0] !== undefined &&
        currentSnap.mixed.slugs[0] !== uniqueSlugs[0];
      const isTwoColorMix = uniqueSlugs.length >= 2 || isLiveMix;

      setBusy(true);
      try {
        const result = await ctx.storage.mutate({
          itemDeltas: uniqueSlugs.map((slug) => ({
            id: BATH_SALT_BY_SLUG[slug].itemId,
            delta: -1,
          })),
          recordOps: isTwoColorMix
            ? [
                { id: BATH_SALT_USES_RECORD_ID, mode: "add", value: 1 },
                { id: BATH_SALT_MIXES_RECORD_ID, mode: "add", value: 1 },
              ]
            : [{ id: BATH_SALT_USES_RECORD_ID, mode: "add", value: 1 }],
        });
        if (!result.applied) {
          ctx.pushToast(getBathSaltErrorText(result.reason));
          return;
        }

        const displaySlugs: readonly BathSaltSlug[] =
          isLiveMix && currentSnap?.mixed.slugs[0]
            ? [currentSnap.mixed.slugs[0], uniqueSlugs[0]!]
            : uniqueSlugs;
        const mixed = mixBathSaltColors(displaySlugs);

        ctx.sendEngineCommand("pour", { poolIndex: targetPoolIndex, slugs: uniqueSlugs });
        ctx.playSfx("splash");
        ctx.pushToast({
          ko: `${mixed.label.ko} 물빛과 김이 퍼져요!`,
          en: `${mixed.label.en} fills the bath with tinted steam!`,
        });
        onClose();
      } finally {
        setBusy(false);
      }
    },
    [busy, ctx, onClose],
  );

  return createElement(BathSaltsOverlayView, {
    locale: ctx.locale,
    poolIndex,
    getItemCount: ctx.storage.getItemCount,
    busy,
    onPour: (idx, slugs) => {
      void handlePour(idx, slugs);
    },
    onGatherAssortment: () => {
      void handleGatherAssortment();
    },
    onGatherOne: (slug) => {
      void handleGatherOne(slug);
    },
    onClose,
  });
}

export const bathSaltsActivity: WorldActivityDefinition = {
  id: "bath-salts",
  spots: BATH_SALT_SPOTS,
  seatActions: BATH_SALT_SEAT_ACTIONS,
  createStage(ctx) {
    return createBathSaltsStage({
      getGroundHeight: ctx.getGroundHeight,
      getRegionPlacement: ctx.getRegionPlacement,
      isReducedMotion: ctx.isReducedMotion,
      spawnBurst: ctx.spawnBurst,
    });
  },
  onInteract(resolved, ctx) {
    const matched = BATH_POOL_SPOTS.find((entry) => entry.id === resolved.spot.id);
    const poolIndex = matched
      ? matched.poolIndex
      : findNearestSpringsPoolIndex(resolved.worldX, resolved.worldZ, REGION_PLACEMENTS.springs);
    ctx.playSfx("select");
    ctx.openOverlay({ poolIndex });
  },
  Overlay: BathSaltsOverlay,
};
