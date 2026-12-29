import type { OutfitSet } from "../../contract.js";

export default {
  id: "dawn",
  name: { ko: "첫 불씨", en: "First embers" },
  props: [
    {
      id: "dawn-lantern", slot: "hand", rarity: "common", model: "lantern.glb",
      name: { ko: "불씨 등불", en: "Ember lantern" },
      description: { ko: "광장의 온기를 담아 길을 밝혀요.", en: "Carry a little warmth from the plaza." },
    },
    {
      id: "dawn-halo", slot: "halo", rarity: "rare", model: "halo.glb",
      name: { ko: "새벽 고리", en: "Daybreak halo" },
      description: { ko: "불씨에서 피어난 아침 별빛이에요.", en: "Morning stars born from the embers." },
    },
  ],
} satisfies OutfitSet;
