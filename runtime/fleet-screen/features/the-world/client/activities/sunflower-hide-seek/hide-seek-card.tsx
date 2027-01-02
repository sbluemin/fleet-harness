import { PlayCard } from "../../surfaces/acts/play-card.js";
import { KitButton } from "../../surfaces/kit/world-kit.js";
import { pickHideSeekText } from "./hide-spots.js";
import type { HideSeekRoundSnapshot } from "./hide-seek-logic.js";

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

  const line = noPartner
    ? isEn ? "Everyone is busy right now. Come back when a monggle is resting." : "지금은 모두 일하는 중이에요. 쉬는 몽글이 생기면 다시 와 주세요."
    : isSeeking
      ? isEn ? `${who} is hiding in the sunflowers. ${clueText}` : `${whoSubject} 해바라기 사이에 숨었어요. ${clueText}`
      : isEn ? `You found ${who}! The spot changes every round.` : `${whoObject} 찾았어요! 숨는 자리는 판마다 달라요.`;
  return (
    <PlayCard locale={isEn ? "en" : "ko"} icon="sun" name={isEn ? "Sunflower hide and seek" : "해바라기 숨바꼭질"} line={line} onClose={onContinue} pressOutside
      action={noPartner ? null : (
        <>
          {isSeeking && onCancelRound ? <KitButton size="lg" tone="soft" onClick={onCancelRound}>{isEn ? "End round" : "그만 찾기"}</KitButton> : null}
          {isSeeking
            ? <KitButton size="lg" tone="pri" onClick={onContinue}>{isEn ? "Go and look" : "찾으러 가기"}</KitButton>
            : onPlayAgain ? <KitButton size="lg" tone="pri" onClick={onPlayAgain}>{isEn ? "Play again" : "한 판 더"}</KitButton> : null}
        </>
      )}>
      <p className="twk-sub twk-acts-pad">{isEn ? `Found ${foundTotal} time${foundTotal === 1 ? "" : "s"}` : `지금까지 ${foundTotal}번 찾았어요`}</p>
    </PlayCard>
  );
}
