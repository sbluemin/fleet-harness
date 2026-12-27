import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorldVillageSpec } from "../../shared/world-types.js";
import { resolveWorldSeason } from "../activities/activity-contract.js";
import { isMushroomNight } from "../activities/mushroom-codex/catalog.js";
import { getActiveRainbowSession } from "../activities/rainbow-end/rainbow-logic.js";
import { collectionClues, collectionInvitation, type ClueConditions } from "../props/collection-clues.js";
import { setMinimapMode, type WorldStoreSnapshot } from "../world-store.js";

export function useCollectionClue(store: WorldStoreSnapshot, villages: readonly WorldVillageSpec[]) {
  const { wardrobe, wardrobeRead, collection, activityItems, activityRecords, caughtFishCounts, weatherMode, companionActorIds } = store;
  const [pinned, setPinned] = useState<string | null>(null);
  const [env, setEnv] = useState<ClueConditions>(() => ({
    season: resolveWorldSeason(), night: store.timeMode === "night", rainbow: null,
  }));
  const lastEnv = useRef(env);
  // 기존 획득 검사 주기에 맞추되 밤 경계·계절·무지개가 바뀔 때만 다시 고른다.
  const sample = useCallback((nightFactor: number, mode: WorldStoreSnapshot["timeMode"]) => {
    const night = isMushroomNight(nightFactor, mode);
    const season = resolveWorldSeason();
    const rainbow = getActiveRainbowSession();
    const last = lastEnv.current;
    if (last.season === season && last.night === night && last.rainbow === rainbow) return;
    lastEnv.current = { night, season, rainbow };
    setEnv(lastEnv.current);
  }, []);
  const { choices, suggested } = useMemo(() => collectionClues({
    wardrobe, collection, activityItems, activityRecords, caughtFishCounts, weatherMode, companionActorIds,
  }, villages, env), [wardrobe, collection, activityItems, activityRecords, caughtFishCounts, weatherMode, companionActorIds, villages, env]);
  const invitation = useMemo(() => collectionInvitation(wardrobe.owned), [wardrobe.owned]);
  useEffect(() => {
    if (pinned && wardrobe.owned.includes(pinned)) setPinned(null);
  }, [pinned, wardrobe.owned]);

  const control = useMemo(() => ({
    pinned,
    available: new Set(choices.keys()),
    pin(id: string | null) {
      setPinned(id);
      if (id) setMinimapMode("compact");
    },
  }), [choices, pinned]);
  const clue = (pinned && choices.get(pinned)) || suggested;
  return { sample, control, clue: wardrobeRead === false ? null : clue, invitation: wardrobeRead === false ? null : invitation };
}
