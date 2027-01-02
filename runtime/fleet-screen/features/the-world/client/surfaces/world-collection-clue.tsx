import type { ConsoleLocale } from "@fleet-console/i18n";
import { createContext, useContext } from "react";
import { pickActivityText } from "../activities/activity-contract.js";
import type { WorldProp } from "../props/contract.js";
import { KitButton } from "./kit/world-kit.js";

export const CollectionClueContext = createContext<{
  readonly available: ReadonlySet<string>;
  readonly pinned: string | null;
  readonly pin: (id: string | null) => void;
} | null>(null);

export function WorldCollectionClue({ prop, locale }: { prop: WorldProp; locale: ConsoleLocale | undefined }) {
  const clues = useContext(CollectionClueContext);
  if (!clues?.available.has(prop.id)) return null;
  const pinned = clues.pinned === prop.id;
  return (
    <KitButton tone="soft" on={pinned} icon="mapOverview" aria-pressed={pinned} onClick={() => clues.pin(pinned ? null : prop.id)}>
      {pickActivityText(pinned
        ? { ko: "길잡이 그만 삼기", en: "Stop guiding me here" }
        : { ko: "길잡이로 삼기", en: "Guide me here" }, locale)}
    </KitButton>
  );
}
