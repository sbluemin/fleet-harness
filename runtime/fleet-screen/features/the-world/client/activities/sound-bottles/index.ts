import { createElement } from "react";
import type {
  WorldActivityActionContext,
  WorldActivityAmbientSound,
  WorldActivityDefinition,
  WorldActivityOverlayProps,
  WorldActivitySeatAction,
  WorldActivitySpot,
} from "../activity-contract.js";
import {
  SOUND_BOTTLES,
  SOUND_BOTTLE_BY_SLUG,
  SOUND_BOTTLE_BY_SPOT_ID,
  type SoundBottleSlug,
} from "./catalog.js";
import { SoundBottlesOverlayView } from "./overlay.js";
import { createSoundBottlesStage } from "./stage.js";
import { startSoundBottleAmbience } from "./synth.js";

const inFlightByBottle = new Set<SoundBottleSlug>();

const SOUND_BOTTLE_SPOTS: readonly WorldActivitySpot[] = SOUND_BOTTLES.map((spec) => ({
  id: spec.spotId,
  regionId: spec.regionId,
  lx: spec.lx,
  lz: spec.lz,
  radius: 3.4,
  prompt: {
    ko: `${spec.name.ko} 담기 / 듣기`,
    en: `Bottle / Play ${spec.name.en}`,
  },
  icon: "music",
  tone: "cerulean",
  priority: "facility",
}));

const SOUND_BOTTLE_AMBIENT_SOUNDS: readonly WorldActivityAmbientSound[] = SOUND_BOTTLES.map(
  (spec) => ({
    id: spec.soundId,
    unlockRecordId: spec.recordId,
    label: spec.name,
    start(audioCtx, destination) {
      return startSoundBottleAmbience(spec.slug, audioCtx, destination);
    },
  }),
);

const SOUND_BOTTLE_SEAT_ACTIONS: readonly WorldActivitySeatAction[] = [
  {
    id: "sound-bottles-seat-player",
    seatKinds: ["scenic", "onsen", "campfire"],
    label: { ko: "소리병 틀기", en: "Sound Bottles" },
    icon: "music",
    tone: "cerulean",
    isAvailable: (ctx) => SOUND_BOTTLES.some((b) => ctx.storage.getRecord(b.recordId) > 0),
    onTrigger(_seat, ctx) {
      ctx.playSfx("select");
      ctx.openOverlay();
    },
  },
];

async function handleBottleInteract(
  spotId: string,
  ctx: WorldActivityActionContext,
): Promise<void> {
  const spec = SOUND_BOTTLE_BY_SPOT_ID[spotId];
  if (!spec) return;

  const alreadyCollected = ctx.storage.getRecord(spec.recordId) > 0;
  if (alreadyCollected) {
    ctx.playSfx("select");
    ctx.openOverlay({ highlightSlug: spec.slug });
    return;
  }

  if (inFlightByBottle.has(spec.slug)) return;
  inFlightByBottle.add(spec.slug);
  try {
    const result = await ctx.storage.mutate({
      recordOps: [{ id: spec.recordId, mode: "add", value: 1 }],
    });
    if (!result.applied) {
      ctx.pushToast({
        ko: "지금은 소리병 기록을 저장할 수 없어요.",
        en: "Could not save this sound bottle right now.",
      });
      return;
    }

    ctx.sendEngineCommand("capture", { slug: spec.slug });
    ctx.playSfx("chime");
    ctx.setAmbientSound(spec.soundId);
    ctx.pushToast({
      ko: `${spec.name.ko}를 유리병에 담았어요! 명당과 집중 타이머에서도 틀 수 있어요.`,
      en: `Captured ${spec.name.en}! Available at scenic spots and in the Focus Timer.`,
    });
    ctx.openOverlay({ highlightSlug: spec.slug });
  } finally {
    inFlightByBottle.delete(spec.slug);
  }
}

function SoundBottlesOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const rawHighlight =
    session.payload && typeof session.payload === "object"
      ? (session.payload as { readonly highlightSlug?: unknown }).highlightSlug
      : undefined;
  const highlightSlug: SoundBottleSlug | null =
    typeof rawHighlight === "string" && rawHighlight in SOUND_BOTTLE_BY_SLUG
      ? (rawHighlight as SoundBottleSlug)
      : null;

  return createElement(SoundBottlesOverlayView, {
    locale: ctx.locale,
    getRecord: ctx.storage.getRecord,
    activeAmbientSoundId: ctx.activeAmbientSoundId,
    highlightSlug,
    onPlay: (soundId) => {
      ctx.playSfx("select");
      ctx.setAmbientSound(soundId);
    },
    onStop: () => {
      ctx.playSfx("select");
      ctx.setAmbientSound(null);
    },
    onClose,
  });
}

export const soundBottlesActivity: WorldActivityDefinition = {
  id: "sound-bottles",
  spots: SOUND_BOTTLE_SPOTS,
  seatActions: SOUND_BOTTLE_SEAT_ACTIONS,
  ambientSounds: SOUND_BOTTLE_AMBIENT_SOUNDS,
  createStage(ctx) {
    return createSoundBottlesStage({
      getGroundHeight: ctx.getGroundHeight,
      getRegionPlacement: ctx.getRegionPlacement,
      isReducedMotion: ctx.isReducedMotion,
      spawnBurst: ctx.spawnBurst,
    });
  },
  onInteract(resolved, ctx) {
    void handleBottleInteract(resolved.spot.id, ctx);
  },
  Overlay: SoundBottlesOverlay,
};
