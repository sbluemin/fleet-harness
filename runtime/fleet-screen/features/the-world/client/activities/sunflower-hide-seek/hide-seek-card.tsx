import { WorldIcon } from "../../surfaces/world-icons.js";
import { pickHideSeekText } from "./hide-spots.js";
import type { HideSeekRoundSnapshot } from "./hide-seek-logic.js";
import "./hide-seek.css";

export interface HideSeekCardProps {
  readonly round: HideSeekRoundSnapshot;
  readonly foundTotal: number;
  readonly noPartner?: boolean | undefined;
  readonly locale: string | undefined;
  readonly onContinue: () => void;
  readonly onCancelRound?: (() => void) | undefined;
  readonly onPlayAgain?: (() => void) | undefined;
}

function hasKoreanBatchim(word: string): boolean {
  for (let i = word.length - 1; i >= 0; i -= 1) {
    const code = word.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      return (code - 0xac00) % 28 !== 0;
    }
    if (/[A-Za-z0-9]/.test(word[i]!)) return false;
  }
  return false;
}

export function HideSeekCard({
  round,
  foundTotal,
  noPartner,
  locale,
  onContinue,
  onCancelRound,
  onPlayAgain,
}: HideSeekCardProps) {
  const isEn = locale === "en";
  const isSeeking = round.phase === "seeking" || round.phase === "hiding";
  const who = round.actorName ?? (isEn ? "Monggle" : "몽글");
  const whoSubject = hasKoreanBatchim(who) ? `${who}이` : `${who}가`;
  const whoObject = hasKoreanBatchim(who) ? `${who}을` : `${who}를`;
  const clueText = round.spot
    ? pickHideSeekText(round.spot.clue, locale)
    : isEn
      ? "Walk through the tall sunflowers to spot rustling petals."
      : "키 큰 해바라기 고랑 사이로 바스락거리는 곳을 찾아보세요.";

  return (
    <div className="the-world-hide-seek-card" role="dialog" aria-label={isEn ? "Sunflower Hide & Seek" : "해바라기 숨바꼭질"}>
      <div className="the-world-hide-seek-head">
        <div>
          <h3 className="the-world-hide-seek-title">
            <WorldIcon name="sun" tone="amber" size={16} />
            <span>{isEn ? "Sunflower Hide & Seek" : "해바라기 숨바꼭질"}</span>
          </h3>
          <div className="the-world-hide-seek-meta">
            {isEn
              ? `Found ${foundTotal} time${foundTotal === 1 ? "" : "s"}`
              : `지금까지 ${foundTotal}번 찾음`}
          </div>
        </div>
      </div>

      <p className="the-world-hide-seek-clue">
        {noPartner
          ? isEn
            ? "Everyone is busy working right now. Come back when a monggle is resting!"
            : "지금은 모든 몽글이 일하는 중이에요. 쉬는 몽글이 생기면 다시 놀아 보세요."
          : isSeeking
            ? isEn
              ? `${who} is hiding nearby. ${clueText}`
              : `${whoSubject} 해바라기 사이에 숨었어요. ${clueText}`
            : isEn
              ? `You found ${who}! Every round picks a fresh spot in the sunflower field.`
              : `${whoObject} 찾았어요! 매 판 해바라기밭의 다른 자리에 숨어요.`}
      </p>

      <div className="the-world-hide-seek-actions">
        {isSeeking && onCancelRound ? (
          <button type="button" className="the-world-hide-seek-btn" onClick={onCancelRound}>
            {isEn ? "End round" : "그만 찾기"}
          </button>
        ) : null}
        {!isSeeking && !noPartner && onPlayAgain ? (
          <button type="button" className="the-world-hide-seek-btn is-primary" onClick={onPlayAgain}>
            {isEn ? "Play again" : "한 판 더"}
          </button>
        ) : null}
        <button
          type="button"
          className={`the-world-hide-seek-btn${isSeeking ? " is-primary" : ""}`}
          onClick={onContinue}
        >
          {isSeeking
            ? isEn
              ? "Keep searching"
              : "찾으러 가기"
            : isEn
              ? "Close"
              : "닫기"}
        </button>
      </div>
    </div>
  );
}
