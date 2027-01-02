import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import { PlayCard } from "../../surfaces/acts/play-card.js";
import { KitButton } from "../../surfaces/kit/world-kit.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  LANDMARK_THOUGHT_REGION_ORDER,
  LANDMARK_THOUGHTS,
  pickThoughtText,
} from "./thoughts-catalog.js";

export interface LandmarkThoughtsJournalCardProps {
  readonly currentRegionId: WorldRegionId;
  readonly speakerName: string;
  readonly quoteText: string;
  readonly heardRegions: Readonly<Record<WorldRegionId, number>>;
  readonly canListenAnother: boolean;
  readonly locale: string | undefined;
  readonly onListenAgain: () => void;
  readonly onClose: () => void;
}

export function LandmarkThoughtsJournalCard({
  currentRegionId,
  speakerName,
  quoteText,
  heardRegions,
  canListenAnother,
  locale,
  onListenAgain,
  onClose,
}: LandmarkThoughtsJournalCardProps) {
  const isEn = locale === "en";
  const heard = LANDMARK_THOUGHT_REGION_ORDER.filter((id) => (heardRegions[id] ?? 0) > 0).length;

  return (
    <PlayCard locale={isEn ? "en" : "ko"} icon="chat" name={isEn ? "Landmark thoughts" : "명소 속마음"} onClose={onClose} pressOutside
      line={<><b className="twk-acts-verse">{speakerName}</b>{isEn ? `“${quoteText}”` : `「${quoteText}」`}</>}
      action={<KitButton size="lg" tone="pri" onClick={onListenAgain}>{canListenAnother ? (isEn ? "Hear another companion" : "다른 동행에게 듣기") : isEn ? "Listen again" : "다시 듣기"}</KitButton>}>
      <div className="twk-cap">{isEn ? "Places you heard" : "들은 명소"} {heard}/{LANDMARK_THOUGHT_REGION_ORDER.length}</div>
      <ul className="twk-acts-places">
        {LANDMARK_THOUGHT_REGION_ORDER.map((id) => {
          const done = (heardRegions[id] ?? 0) > 0;
          return (
            <li key={id} data-done={done || id === currentRegionId}>
              <span className="twk-acts-done">{done ? <WorldIcon name="check" size={14} /> : null}</span>
              <span className="twk-one">{pickThoughtText(LANDMARK_THOUGHTS[id].title, locale)}</span>
            </li>
          );
        })}
      </ul>
    </PlayCard>
  );
}
