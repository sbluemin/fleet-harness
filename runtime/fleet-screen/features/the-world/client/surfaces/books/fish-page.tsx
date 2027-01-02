import type { ConsoleLocale } from "@fleet-console/i18n";
import { MAX_RELEASED_FISH_COUNT } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { useState } from "react";

import { fishLengthKey, WORLD_FISH_SPECS, type FishingRegion, type WorldFishId, type WorldFishRarity } from "../../../shared/world-fish-catalog.js";
import type { WorldActivityStorage } from "../../activities/activity-contract.js";
import { BROOK_FISHING_SPOT, FISHING_SPOTS, type FishingTrip } from "../../engine/regional-fishing.js";
import { playDistrictHover, playPondSplash } from "../../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../../i18n/index.js";
import { toggleReleasedFish, useReleasedFishIds } from "../../world-store.js";
import { KitButton, KitPage, KitSeg } from "../kit/world-kit.js";
import { FishArt } from "./fish-art.js";

type Water = "brook" | FishingRegion;

const WATERS: readonly { readonly id: Water; readonly trip: FishingTrip }[] = [
  { id: "brook", trip: BROOK_FISHING_SPOT },
  ...FISHING_SPOTS.map((trip) => ({ id: trip.id, trip })),
];

const RARITY: Readonly<Record<WorldFishRarity, TheWorldMessageKey>> = {
  common: "theWorld.fishing.rarityCommon",
  rare: "theWorld.fishing.rarityRare",
  legendary: "theWorld.fishing.rarityLegendary",
};

export interface WorldFishPageProps {
  readonly caughtFishCounts: Readonly<Record<string, number>>;
  readonly records?: Pick<WorldActivityStorage, "getRecord"> | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onFishTrip?: ((trip: FishingTrip) => void) | undefined;
  readonly onPondSplash?: (() => void) | undefined;
}

export function WorldFishPage({ caughtFishCounts, records, locale, onFishTrip, onPondSplash }: WorldFishPageProps) {
  const t = getWorldT(locale);
  const pond = useReleasedFishIds();
  const [water, setWater] = useState<Water | "all">("all");
  const [selected, select] = useState<WorldFishId>();
  const caughtCount = (id: WorldFishId) => caughtFishCounts[id] ?? 0;
  const fishes = WORLD_FISH_SPECS.filter((fish) => water === "all" || (fish.region ?? "brook") === water);
  const fish = fishes.find(({ id }) => id === selected) ?? fishes.find(({ id }) => caughtCount(id) > 0) ?? fishes[0]!;
  const count = caughtCount(fish.id);
  const trip = WATERS.find(({ id }) => id === (fish.region ?? "brook"))!.trip;
  const waterName = (spot: FishingTrip) => locale === "en" ? spot.en : spot.ko;
  const longest = records?.getRecord(fishLengthKey(fish.id)) ?? 0;
  const swimming = pond.includes(fish.id);
  const full = !swimming && pond.length >= MAX_RELEASED_FISH_COUNT;

  return (
    <KitPage tools={<>
      <span className="twk-sp" />
      <KitSeg<Water | "all"> className="twk-books-waters" label={t("theWorld.books2.book.waters")} value={water} onChange={setWater}
        options={[{ value: "all", label: t("theWorld.books2.book.allWaters") }, ...WATERS.map(({ id, trip: spot }) => ({ value: id, label: waterName(spot) }))]} />
    </>}>
      <div className="twk-two">
        <div className="twk-cells twk-books-fishes twk-scroll" key={water}>
          {fishes.map(({ id }) => {
            const met = caughtCount(id) > 0;
            const name = met ? t(`theWorld.fishing.fish.${id}.title`) : "?";
            return (
              <button type="button" key={id} className="twk-cell" aria-pressed={id === fish.id}
                aria-label={met ? name : t("theWorld.books2.book.fishUnknown")}
                onClick={() => { playDistrictHover(); select(id); }}>
                <FishArt id={id} hidden={!met} swimming={pond.includes(id)} />
                <span>{name}</span>
              </button>
            );
          })}
        </div>
        <section className="twk-det twk-scroll" aria-live="polite">
          <FishArt id={fish.id} width={150} hidden={count === 0} swimming={swimming} />
          <h3>{count > 0 ? t(`theWorld.fishing.fish.${fish.id}.title`) : t("theWorld.books2.book.fishUnknown")}</h3>
          <span className="twk-sub">
            {[
              t(RARITY[fish.rarity]),
              count > 0 && longest > 0 && t("theWorld.books2.book.fishLongest", { cm: longest }),
              count > 0 ? t("theWorld.books2.book.fishCount", { count }) : waterName(trip),
            ].filter(Boolean).join(", ")}
          </span>
          <p>{t(`theWorld.fishing.fish.${fish.id}.${count > 0 ? "desc" : "hint"}`)}</p>
          <span className="twk-sp" />
          {count > 0 ? <>
            <span className="twk-dim">{t(full ? "theWorld.books2.book.pondFull" : "theWorld.books2.book.pondCount", { count: pond.length, total: MAX_RELEASED_FISH_COUNT })}</span>
            <KitButton tone="soft" aria-pressed={swimming} disabled={full} onClick={() => {
              if (toggleReleasedFish(fish.id)) {
                playPondSplash();
                onPondSplash?.();
              } else playDistrictHover();
            }}>{t(swimming ? "theWorld.books2.book.pondTake" : "theWorld.books2.book.pondRelease")}</KitButton>
          </> : null}
          {onFishTrip ? (
            <KitButton tone={count > 0 ? "plain" : "pri"} onClick={() => onFishTrip(trip)}>{t("theWorld.books2.book.goFishing")}</KitButton>
          ) : null}
        </section>
      </div>
    </KitPage>
  );
}
