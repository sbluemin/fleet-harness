import { useEffect, useState, type ReactElement } from "react";
import { STAR_RECORD } from "../star-trail/chapters.js";
import { visitShard } from "../star-trail/travel.js";
import { PlayCard, PlayRow } from "../../surfaces/acts/play-card.js";
import { KitButton } from "../../surfaces/kit/world-kit.js";
import { visitStele } from "./travel.js";
import {
  STELE_CHAPTERS,
  STELE_CHAPTER_BY_SLUG,
  STELE_EPILOGUE,
  countDiscoveredSteles,
  findNextUndiscoveredChapter,
  isSteleDiscovered,
  pickSteleText,
  type SteleGlyphKind,
  type SteleSlug,
} from "./data.js";

export interface SteleStoryOverlayProps {
  readonly locale: "ko" | "en";
  readonly activeSlug: SteleSlug;
  /** `mutate`가 `{ applied: true }`로 확정한 새 발견인지 여부. */
  readonly isNewDiscovery?: boolean | undefined;
  /** `mutate`가 거절(`applied: false`)된 경우 안내 문구를 띄운다. 자동 재전송은 하지 않는다. */
  readonly saveFailed?: boolean | undefined;
  readonly saving?: boolean | undefined;
  readonly records: Readonly<Record<string, number>>;
  readonly onClose: () => void;
  readonly onReplayResonance?: ((chapterIndex: number) => void) | undefined;
}

function SteleRuneGlyph({ kind, size = 24 }: { readonly kind: SteleGlyphKind; readonly size?: number }): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "root" && (
        <>
          <circle cx="12" cy="5.5" r="2.2" fill="currentColor" fillOpacity="0.22" />
          <path d="M12 7.8v6.2M12 11.5L7.5 18.5M12 11.5l4.5 7M12 14v5.2" />
        </>
      )}
      {kind === "arch" && (
        <>
          <path d="M5.5 19.5V12a6.5 6.5 0 0 1 11.6-4" />
          <path d="M5.5 19.5h4.2M16.2 15.8l2.5 3.4" />
          <path d="M12 3.8l1.6 2.2L12 8.2 10.4 6 12 3.8Z" fill="currentColor" fillOpacity="0.28" />
        </>
      )}
      {kind === "lamp" && (
        <>
          <path d="M12 4.2l4.8 7.8L12 19.8 7.2 12 12 4.2Z" fill="currentColor" fillOpacity="0.22" />
          <circle cx="12" cy="12" r="2.1" fill="currentColor" />
          <path d="M12 2.2v1.2M12 20.6v1.2M4.2 12h1.2M18.6 12h1.2" />
        </>
      )}
      {kind === "tower" && (
        <>
          <path d="M9 19.5l1-10h4l1 10H9Z" fill="currentColor" fillOpacity="0.2" />
          <path d="M6.5 19.5h11M12 9.5V5.2M12 6.8c2-2.2 4.4-2.2 5.2-.8-1.5 1.8-3.4 2.2-5.2.8Z" />
          <path d="M12 7.5c-1.8-1.8-3.8-1.8-4.5-.6 1.2 1.5 2.8 1.9 4.5.6Z" />
        </>
      )}
      {kind === "wave" && (
        <>
          <path d="M4.5 8.5c2.5-2 5-2 7.5 0s5 2 7.5 0" />
          <path d="M4.5 13c2.5-2 5-2 7.5 0s5 2 7.5 0" />
          <path d="M6.5 17.5c2-1.5 3.8-1.5 5.5 0s3.5 1.5 5.5 0" />
        </>
      )}
      {kind === "guardian" && (
        <>
          <circle cx="12" cy="12" r="7.5" fill="currentColor" fillOpacity="0.14" />
          <path d="M12 4.8l1.8 5.4 5.4 1.8-5.4 1.8L12 19.2l-1.8-5.4L4.8 12l5.4-1.8L12 4.8Z" fill="currentColor" fillOpacity="0.3" />
        </>
      )}
    </svg>
  );
}

export function SteleStoryOverlay({
  locale,
  activeSlug,
  isNewDiscovery = false,
  saveFailed = false,
  saving = false,
  records,
  onClose,
  onReplayResonance,
}: SteleStoryOverlayProps): ReactElement {
  const [selectedSlug, setSelectedSlug] = useState<SteleSlug>(activeSlug);
  const [showCompleteTale, setShowCompleteTale] = useState(false);

  useEffect(() => {
    setSelectedSlug(activeSlug);
    setShowCompleteTale(false);
  }, [activeSlug]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const discoveredCount = countDiscoveredSteles(records);
  const isComplete = discoveredCount >= STELE_CHAPTERS.length;
  const chapter = STELE_CHAPTER_BY_SLUG[selectedSlug];
  // 저장 확정(applied: true)된 기록만 발견 상태로 반영한다.
  const isSelectedDiscovered = isSteleDiscovered(records, chapter.slug);
  const nextUndiscovered = findNextUndiscoveredChapter(records, chapter.index);

  const ko = locale === "ko";
  const active = chapter.slug === activeSlug;
  const verse = showCompleteTale ? pickSteleText(STELE_EPILOGUE.body, locale)
    : isSelectedDiscovered ? pickSteleText(chapter.verse, locale)
    : saving && active ? (ko ? "문양을 기록하는 중이에요." : "Recording the glyph.")
    : saveFailed && active ? (ko ? "기록을 저장하지 못했어요. 잠시 뒤 이 비석 앞에서 다시 읽어 주세요." : "Could not save this glyph. Read the stele again in a moment.")
    : pickSteleText(chapter.clue, locale);

  return (
    <PlayCard locale={locale} icon="note" name={ko ? "비석 이야기" : "Stele tale"} onClose={onClose}
      line={(
        <>
          <b className="twk-acts-verse">{showCompleteTale ? pickSteleText(STELE_EPILOGUE.title, locale)
            : isSelectedDiscovered ? pickSteleText(chapter.title, locale)
            : ko ? `제${chapter.index + 1}장. 아직 읽지 못한 문양` : `Chapter ${chapter.index + 1}. Not read yet`}</b>
          {verse}
        </>
      )}
      action={isComplete ? (
        <>
          <KitButton size="lg" tone={showCompleteTale ? "soft" : "pri"} onClick={() => setShowCompleteTale((prev) => !prev)}>
            {showCompleteTale ? (ko ? "문양 보기" : "View glyphs") : ko ? "이야기 전체 읽기" : "Read the whole tale"}
          </KitButton>
          {showCompleteTale ? (
            <KitButton size="lg" tone="pri" onClick={() => { onClose(); visitShard(records[STAR_RECORD] ?? 0); }}>{ko ? "뒷이야기로" : "The tale goes on"}</KitButton>
          ) : null}
        </>
      ) : nextUndiscovered && !saving ? (
        <KitButton size="lg" tone="pri" onClick={() => { onClose(); visitStele(nextUndiscovered); }}>{ko ? "다음 비석으로" : "Go to the next stele"}</KitButton>
      ) : null}>
      {STELE_CHAPTERS.map((item) => {
        const unlocked = isSteleDiscovered(records, item.slug);
        if (showCompleteTale) {
          return <p key={item.slug} className="twk-acts-pad"><b className="twk-acts-verse">{pickSteleText(item.title, locale)}</b>{pickSteleText(item.verse, locale)}</p>;
        }
        const selected = item.slug === selectedSlug;
        return (
          <PlayRow key={item.slug} art={<SteleRuneGlyph kind={item.glyph} size={20} />} on={selected} aria-pressed={selected}
            name={unlocked ? pickSteleText(item.glyphName, locale) : ko ? `${item.index + 1}번째 문양` : `Glyph ${item.index + 1}`}
            note={unlocked ? (isNewDiscovery && item.slug === activeSlug ? (ko ? "새로 찾음" : "New") : pickSteleText(item.locationLabel, locale)) : ko ? "아직 못 읽음" : "Not read"}
            onPress={() => {
              setSelectedSlug(item.slug);
              if (unlocked) onReplayResonance?.(item.index);
            }} />
        );
      })}
    </PlayCard>
  );
}
