import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useEffect, useState } from "react";

import { WORLD_FISH_IDS } from "../../../shared/world-fish-catalog.js";
import type { FishingTrip } from "../../engine/regional-fishing.js";
import { playDistrictHover } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import { WORLD_PROP_SETS } from "../../props/index.js";
import { useWorldCollection, WORLD_STAMP_IDS, type WorldStampId } from "../../world-store.js";
import { KitPage, KitWindow, type KitWindowSection } from "../kit/world-kit.js";
import { WorldCollection, type CollectionActions, type CollectionPage } from "../world-collection.js";
import { WorldFishPage } from "./fish-page.js";
import { WorldPlayPage, type WorldPlayPageProps } from "./play-page.js";
import { WorldStampPage } from "./stamp-page.js";
import "./books.css";

export type WorldStampBookTab = "stamps" | "fish" | "play" | CollectionPage;

export interface WorldBookWindowProps {
  readonly collection: CollectionActions;
  readonly onFishTrip?: ((trip: FishingTrip) => void) | undefined;
  readonly play?: WorldPlayPageProps | undefined;
  readonly open: boolean;
  readonly unlockedStamps: readonly WorldStampId[];
  readonly caughtFishCounts?: Readonly<Record<string, number>> | undefined;
  readonly initialTab?: WorldStampBookTab | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenCustomizer?: (() => void) | undefined;
  readonly onPondSplash?: (() => void) | undefined;
  readonly onClose: () => void;
}

const NO_FISH: Readonly<Record<string, number>> = {};

/** 항해 수첩: 스탬프, 어류, 놀이, 소품, 공방을 한 창에 담는다. */
export const WorldBookWindow = memo(function WorldBookWindow({
  collection, onFishTrip, play, open, unlockedStamps, caughtFishCounts = NO_FISH, initialTab = "stamps",
  locale, onOpenCustomizer, onPondSplash, onClose,
}: WorldBookWindowProps) {
  const t = getWorldT(locale);
  const collected = useWorldCollection()?.collected;
  const [tab, setTab] = useState<WorldStampBookTab>(initialTab);
  const [propId, setPropId] = useState(collection.initialPropId);
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setPropId(collection.initialPropId);
  }, [collection.initialPropId, initialTab, open]);

  if (!open) return null;

  /** 소품과 공방은 보던 소품을 들고 오간다. */
  const changePage = (page: WorldStampBookTab, nextPropId?: string) => {
    setTab(page);
    if (nextPropId) setPropId(nextPropId);
  };
  const props = { ...collection, initialPropId: propId, locale, changePage };
  const met = WORLD_FISH_IDS.filter((id) => (caughtFishCounts[id] ?? 0) > 0).length;
  const sections: KitWindowSection<WorldStampBookTab>[] = [
    { id: "stamps", icon: "sparkle", hue: 88, label: t("theWorld.books2.book.tabStamps"), count: `${new Set(unlockedStamps).size}/${WORLD_STAMP_IDS.length}` },
    { id: "fish", icon: "rain", hue: 215, label: t("theWorld.books2.book.tabFish"), count: `${met}/${WORLD_FISH_IDS.length}` },
  ];
  if (play) sections.push({ id: "play", icon: "flag", hue: 25, label: t("theWorld.books2.book.tabPlay") });
  if (WORLD_PROP_SETS.length > 0) {
    sections.push(
      { id: "catalog", icon: "hat", hue: 318, label: t("theWorld.books2.book.tabProps"), count: collected },
      { id: "workshop", icon: "tool", hue: 145, label: t("theWorld.books2.book.tabCraft") },
    );
  }

  return (
    <KitWindow title={t("theWorld.stamps.hudLabel")} sections={sections} current={tab} closeLabel={t("theWorld.panel.closeAria")}
      onSelect={(next) => { playDistrictHover(); setTab(next); }} onClose={onClose}>
      {tab === "catalog" ? (
        // 묶음 G: 이 줄을 `<WorldPropsPage {...props} />`(props-page.tsx)로 바꾼다.
        <KitPage><div className="twk-books-later"><WorldCollection {...props} page="catalog" /></div></KitPage>
      ) : tab === "workshop" ? (
        // 묶음 G: 이 줄을 `<WorldCraftPage {...props} />`(craft-page.tsx)로 바꾼다.
        <KitPage><div className="twk-books-later"><WorldCollection {...props} page="workshop" /></div></KitPage>
      ) : tab === "fish" ? (
        <WorldFishPage caughtFishCounts={caughtFishCounts} records={play?.storage} locale={locale} onFishTrip={onFishTrip} onPondSplash={onPondSplash} />
      ) : tab === "play" && play ? (
        <WorldPlayPage {...play} />
      ) : (
        <WorldStampPage unlockedStamps={unlockedStamps} locale={locale}
          onOpenCustomizer={onOpenCustomizer ? () => { onClose(); onOpenCustomizer(); } : undefined} />
      )}
    </KitWindow>
  );
});
