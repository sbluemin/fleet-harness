import { memo } from "react";

import { PlayCard, PlayRow } from "../../surfaces/acts/play-card.js";
import { KitButton } from "../../surfaces/kit/world-kit.js";
import {
  SOUND_BOTTLES,
  SOUND_BOTTLE_BY_SLUG,
  pickSoundBottleText,
  type SoundBottleSlug,
  type SoundBottleSpec,
} from "./catalog.js";

export interface SoundBottlesOverlayViewProps {
  readonly locale: string | undefined;
  readonly getRecord: (id: string) => number;
  readonly activeAmbientSoundId: string | null;
  readonly highlightSlug?: SoundBottleSlug | null | undefined;
  readonly onPlay: (soundId: string) => void;
  readonly onStop: () => void;
  readonly onClose: () => void;
}

function BottleIconSvg({
  spec,
  collected,
}: {
  readonly spec: SoundBottleSpec;
  readonly collected: boolean;
}) {
  return (
    <svg viewBox="0 0 36 36" width="28" height="28" aria-hidden="true">
      <rect
        x="15"
        y="4"
        width="6"
        height="4.5"
        rx="1.2"
        fill={collected ? "#d9a86c" : "currentColor"}
        fillOpacity={collected ? 0.95 : 0.25}
      />
      <path
        d="M14.2 8.5h7.6v4.2l4.4 4.2a3.2 3.2 0 0 1 1 2.3V28a3.2 3.2 0 0 1-3.2 3.2H12A3.2 3.2 0 0 1 8.8 28v-8.8a3.2 3.2 0 0 1 1-2.3l4.4-4.2V8.5Z"
        fill={collected ? spec.bottleColorCss : "currentColor"}
        fillOpacity={collected ? 0.85 : 0.22}
      />
      {collected ? (
        <path
          d="M12.5 22.5c2-1.8 4.2-1.8 6 0s4 1.8 5.2 0"
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeOpacity="0.88"
        />
      ) : null}
    </svg>
  );
}

export const SoundBottlesOverlayView = memo(function SoundBottlesOverlayView({
  locale,
  getRecord,
  activeAmbientSoundId,
  highlightSlug = null,
  onPlay,
  onStop,
  onClose,
}: SoundBottlesOverlayViewProps) {
  const isEn = locale === "en";
  const collected = SOUND_BOTTLES.filter((b) => getRecord(b.recordId) > 0).length;
  const active = SOUND_BOTTLES.find((b) => b.soundId === activeAmbientSoundId) ?? null;
  const fresh = highlightSlug ? SOUND_BOTTLE_BY_SLUG[highlightSlug] : null;

  return (
    <PlayCard locale={isEn ? "en" : "ko"} icon="music" name={isEn ? "Sound bottles" : "소리병"} onClose={onClose} pressOutside
      line={isEn ? `Sounds bottled along the way: ${collected}/${SOUND_BOTTLES.length}` : `지나온 곳의 소리를 병에 담아 다시 들어요. ${collected}/${SOUND_BOTTLES.length}`}
      action={active ? <KitButton size="lg" tone="soft" icon="soundOff" onClick={onStop}>{isEn ? "Turn the sound off" : "소리 끄기"}</KitButton> : null}>
      {SOUND_BOTTLES.map((spec) => {
        const has = getRecord(spec.recordId) > 0;
        const playing = has && activeAmbientSoundId === spec.soundId;
        return (
          <PlayRow key={spec.slug} art={<BottleIconSvg spec={spec} collected={has} />} name={pickSoundBottleText(spec.name, locale)}
            sub={pickSoundBottleText(spec.regionName, locale)} title={pickSoundBottleText(spec.description, locale)}
            note={playing ? (isEn ? "Playing" : "듣는 중") : has ? null : isEn ? "Not yet" : "안 담았어요"}
            on={playing || (!active && fresh === spec)} aria-pressed={playing}
            onPress={has ? () => (playing ? onStop() : onPlay(spec.soundId)) : undefined} />
        );
      })}
    </PlayCard>
  );
});
