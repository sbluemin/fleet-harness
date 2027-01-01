import { useEffect, useState, type ReactElement } from "react";
import { STAR_RECORD } from "../star-trail/chapters.js";
import { visitShard } from "../star-trail/travel.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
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
      className="the-world-stele-glyph-svg"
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

  return (
    <section
      className="the-world-stele-panel"
      role="dialog"
      aria-label={locale === "ko" ? "유적의 숲 비석 이야기" : "Ruined Forest Stele Chronicle"}
    >
      <header className="the-world-stele-header">
        <div className="the-world-stele-title-row">
          <span className="the-world-stele-badge" aria-hidden="true">
            <SteleRuneGlyph kind={chapter.glyph} size={20} />
          </span>
          <div className="the-world-stele-heading">
            <div className="the-world-stele-kicker">
              <span>{locale === "ko" ? "유적의 숲 옛이야기" : "Ruined Forest Chronicle"}</span>
              <span className="the-world-stele-count">
                {discoveredCount} / {STELE_CHAPTERS.length}
              </span>
            </div>
            <h2 className="the-world-stele-title">
              {showCompleteTale
                ? pickSteleText(STELE_EPILOGUE.title, locale)
                : isSelectedDiscovered
                  ? pickSteleText(chapter.title, locale)
                  : locale === "ko"
                    ? `제${chapter.index + 1}장 · 아직 읽지 못한 문양`
                    : `Chapter ${chapter.index + 1} · Unread Glyph`}
            </h2>
          </div>
        </div>
        <button
          type="button"
          className="the-world-stele-close"
          onClick={onClose}
          aria-label={locale === "ko" ? "닫기" : "Close"}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </header>

      <nav
        className="the-world-stele-chapters"
        aria-label={locale === "ko" ? "문양 조각 목록" : "Glyph fragments"}
      >
        {STELE_CHAPTERS.map((item) => {
          const unlocked = isSteleDiscovered(records, item.slug);
          const active = !showCompleteTale && item.slug === selectedSlug;
          return (
            <button
              key={item.slug}
              type="button"
              className={`the-world-stele-slot${unlocked ? " is-unlocked" : " is-locked"}${active ? " is-active" : ""}`}
              onClick={() => {
                setShowCompleteTale(false);
                setSelectedSlug(item.slug);
                if (unlocked) onReplayResonance?.(item.index);
              }}
              aria-pressed={active}
              aria-label={
                unlocked
                  ? pickSteleText(item.title, locale)
                  : locale === "ko"
                    ? `${item.index + 1}번째 미발견 문양`
                    : `Undiscovered glyph ${item.index + 1}`
              }
            >
              <SteleRuneGlyph kind={item.glyph} size={16} />
              <span className="the-world-stele-slot-num">{item.index + 1}</span>
            </button>
          );
        })}
      </nav>

      {showCompleteTale ? (
        <div className="the-world-stele-complete">
          <p className="the-world-stele-epilogue">{pickSteleText(STELE_EPILOGUE.body, locale)}</p>
          <button type="button" className="the-world-stele-action" onClick={() => {
            onClose();
            visitShard(records[STAR_RECORD] ?? 0);
          }}>
            {locale === "ko" ? "뒷이야기 · 여덟 지역의 별 조각" : "Continue the tale · Eight star fragments"}
          </button>
          <ol className="the-world-stele-full-list">
            {STELE_CHAPTERS.map((item) => (
              <li key={item.slug} className="the-world-stele-full-item">
                <span className="the-world-stele-full-name">{pickSteleText(item.title, locale)}</span>
                <p className="the-world-stele-full-verse">{pickSteleText(item.verse, locale)}</p>
              </li>
            ))}
          </ol>
        </div>
      ) : isSelectedDiscovered ? (
        <div className="the-world-stele-body">
          <div className="the-world-stele-meta">
            <span className="the-world-stele-location">
              <WorldIcon name="compass" size={13} tone="amber" />
              {pickSteleText(chapter.locationLabel, locale)} · {pickSteleText(chapter.glyphName, locale)}
            </span>
            {isNewDiscovery && chapter.slug === activeSlug && (
              <span className="the-world-stele-new">
                {locale === "ko" ? "새 문양 발견" : "New Glyph"}
              </span>
            )}
          </div>
          <p className="the-world-stele-verse">{pickSteleText(chapter.verse, locale)}</p>
        </div>
      ) : (
        <div className="the-world-stele-body is-mystery">
          <p className="the-world-stele-mystery-label">
            {saving && chapter.slug === activeSlug
              ? locale === "ko"
                ? "문양을 기록하는 중…"
                : "Recording glyph…"
              : saveFailed && chapter.slug === activeSlug
                ? locale === "ko"
                  ? "기록을 저장하지 못했어요"
                  : "Could not save this glyph"
                : locale === "ko"
                  ? "아직 깨어나지 않은 문양"
                  : "This glyph still sleeps"}
          </p>
          <p className="the-world-stele-clue-text">
            {saveFailed && chapter.slug === activeSlug
              ? locale === "ko"
                ? "잠시 뒤 이 비석 앞에서 다시 시도해 주세요."
                : "Please try reading this stele again in a moment."
              : pickSteleText(chapter.clue, locale)}
          </p>
        </div>
      )}

      <footer className="the-world-stele-footer">
        {isComplete ? (
          <div className="the-world-stele-complete-bar">
            <span className="the-world-stele-complete-note">
              <WorldIcon name="sparkle" size={14} tone="amber" />
              {locale === "ko" ? "여섯 문양이 모두 이어졌습니다" : "All six glyphs are restored"}
            </span>
            <button
              type="button"
              className="the-world-stele-action"
              onClick={() => setShowCompleteTale((prev) => !prev)}
            >
              {showCompleteTale
                ? locale === "ko"
                  ? "조각 보기"
                  : "View Glyph"
                : locale === "ko"
                  ? "이야기 전체 읽기"
                  : "Read Full Story"}
            </button>
          </div>
        ) : nextUndiscovered ? (
          <div className="the-world-stele-next-clue">
            <span className="the-world-stele-next-label">
              <WorldIcon name="inspect" size={13} tone="teal" />
              {locale === "ko" ? "다음 조각 단서" : "Clue to the next fragment"}
            </span>
            <p className="the-world-stele-next-text">{pickSteleText(nextUndiscovered.clue, locale)}</p>
          </div>
        ) : null}
      </footer>
    </section>
  );
}
