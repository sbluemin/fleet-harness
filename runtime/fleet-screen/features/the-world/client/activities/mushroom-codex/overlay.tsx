import { memo } from "react";

import { PlayCard, PlayRow } from "../../surfaces/acts/play-card.js";
import { KitButton } from "../../surfaces/kit/world-kit.js";
import {
  MUSHROOM_SPECIES,
  MUSHROOM_SPECIES_BY_SLUG,
  pickMushroomText,
  type MushroomSlug,
  type MushroomSpecies,
} from "./catalog.js";

export interface MushroomCodexOverlayViewProps {
  readonly locale: string | undefined;
  readonly getItemCount: (id: string) => number;
  readonly getRecord: (id: string) => number;
  readonly highlightSlug?: MushroomSlug | null | undefined;
  /** 지금 딸 수 있는 버섯이 있을 때만 준다. */
  readonly onSeek?: (() => void) | undefined;
  readonly onClose: () => void;
}

function MushroomBadgeSvg({
  species,
  discovered,
}: {
  readonly species: MushroomSpecies;
  readonly discovered: boolean;
}) {
  return (
    <svg
      viewBox="0 0 40 40"
      width="28"
      height="28"
      aria-hidden="true"
    >
      <path
        d="M16 21h8l1.2 12a2 2 0 0 1-2 2.2h-6.4a2 2 0 0 1-2-2.2L16 21Z"
        fill={discovered ? "#f8e8c8" : "currentColor"}
        fillOpacity={discovered ? 0.95 : 0.24}
      />
      <path
        d="M6.5 22.5C6.5 13 12.4 7.5 20 7.5s13.5 5.5 13.5 15c0 1.4-1.1 2.2-2.6 2.2H9.1c-1.5 0-2.6-.8-2.6-2.2Z"
        fill={discovered ? species.capColorCss : "currentColor"}
        fillOpacity={discovered ? 1 : 0.28}
      />
      {discovered ? (
        <>
          <circle cx="14.5" cy="15.5" r="2.2" fill={species.spotColorCss} fillOpacity="0.92" />
          <circle cx="22.5" cy="13.2" r="1.9" fill={species.spotColorCss} fillOpacity="0.92" />
          <circle cx="26.2" cy="18.6" r="1.6" fill={species.spotColorCss} fillOpacity="0.86" />
        </>
      ) : null}
    </svg>
  );
}

export const MushroomCodexOverlayView = memo(function MushroomCodexOverlayView({
  locale,
  getItemCount,
  getRecord,
  highlightSlug = null,
  onSeek,
  onClose,
}: MushroomCodexOverlayViewProps) {
  const isEn = locale === "en";
  const found = MUSHROOM_SPECIES.filter((s) => getRecord(s.codexRecordId) > 0).length;
  const fresh = highlightSlug ? MUSHROOM_SPECIES_BY_SLUG[highlightSlug] : null;

  return (
    <PlayCard locale={isEn ? "en" : "ko"} icon="leaf" name={isEn ? "Mushroom codex" : "버섯 도감"} onClose={onClose} pressOutside
      line={fresh
        ? isEn ? `New find: ${pickMushroomText(fresh.name, locale)}!` : `새 버섯을 찾았어요. ${pickMushroomText(fresh.name, locale)}!`
        : isEn ? `Met in the springs grove: ${found}/${MUSHROOM_SPECIES.length}` : `온천 숲에서 만난 버섯 ${found}/${MUSHROOM_SPECIES.length}`}
      action={onSeek ? <KitButton size="lg" tone="pri" onClick={onSeek}>{isEn ? "Go to the nearest one" : "가까운 버섯으로"}</KitButton> : null}>
      {MUSHROOM_SPECIES.map((species) => {
        const discovered = getRecord(species.codexRecordId) > 0;
        const held = getItemCount(species.itemId);
        return (
          <PlayRow key={species.slug} quiet={!discovered} on={highlightSlug === species.slug}
            art={<MushroomBadgeSvg species={species} discovered={discovered} />}
            name={discovered ? pickMushroomText(species.name, locale) : pickMushroomText(species.habitat, locale)}
            sub={discovered ? pickMushroomText(species.flavorNote, locale) : null}
            note={discovered ? (isEn ? `${held} held` : `${held}개`) : null} />
        );
      })}
      <p className="twk-sub twk-acts-pad">{isEn ? "Roast them at the plaza campfire." : "광장 모닥불에서 구워 먹을 수 있어요."}</p>
    </PlayCard>
  );
});
