import type { ConsoleLocale } from "@fleet-console/i18n";
import { createContext, useContext } from "react";
import { pickActivityText } from "../activities/activity-contract.js";
import type { WorldProp } from "../props/contract.js";
import { WorldIcon } from "./world-icons.js";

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
    <button type="button" className="the-world-btn" aria-pressed={pinned}
      onClick={() => clues.pin(pinned ? null : prop.id)}>
      <WorldIcon name="mapOverview" size={14} tone="teal" />
      {pickActivityText(pinned
        ? { ko: "자동 추천으로 돌아가기", en: "Resume suggestions" }
        : { ko: "이 소품을 실마리로", en: "Track on minimap" }, locale)}
    </button>
  );
}
