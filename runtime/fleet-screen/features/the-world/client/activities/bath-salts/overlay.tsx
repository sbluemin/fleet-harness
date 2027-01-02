import { memo, useEffect, useState } from "react";

import { PlayCard, PlayRow } from "../../surfaces/acts/play-card.js";
import { KitButton, KitSeg } from "../../surfaces/kit/world-kit.js";
import {
  BATH_SALTS,
  mixBathSaltColors,
  pickBathSaltText,
  type BathSaltSlug,
} from "./catalog.js";
import {
  getActiveBathPoolSnapshot,
  type ActiveBathPoolSnapshot,
} from "./stage.js";

export interface BathSaltsOverlayViewProps {
  readonly locale: string | undefined;
  readonly poolIndex: number;
  readonly getItemCount: (id: string) => number;
  readonly busy: boolean;
  readonly onPour: (poolIndex: number, slugs: readonly BathSaltSlug[]) => void;
  readonly onGatherAssortment: () => void;
  readonly onGatherOne: (slug: BathSaltSlug) => void;
  readonly onClose: () => void;
}

function Swatch({ color }: { readonly color: string }) {
  return (
    <svg viewBox="0 0 28 28" width="24" height="24" aria-hidden="true">
      <circle cx="14" cy="14" r="11" fill={color} />
      <circle cx="10.5" cy="10.5" r="3.4" fill="#ffffff" fillOpacity="0.42" />
    </svg>
  );
}

export const BathSaltsOverlayView = memo(function BathSaltsOverlayView({
  locale,
  poolIndex,
  getItemCount,
  busy,
  onPour,
  onGatherAssortment,
  onGatherOne,
  onClose,
}: BathSaltsOverlayViewProps) {
  const isEn = locale === "en";
  const [mixMode, setMixMode] = useState(false);
  const [picked, setPicked] = useState<readonly BathSaltSlug[]>(() => BATH_SALTS.filter((salt) => getItemCount(salt.itemId) > 0).slice(0, 1).map((salt) => salt.slug));
  const [poolSnapshot, setPoolSnapshot] = useState<ActiveBathPoolSnapshot | null>(() =>
    getActiveBathPoolSnapshot(poolIndex),
  );

  useEffect(() => {
    setPoolSnapshot(getActiveBathPoolSnapshot(poolIndex));
    const timer = window.setInterval(() => {
      setPoolSnapshot(getActiveBathPoolSnapshot(poolIndex));
    }, 500);
    return () => {
      window.clearInterval(timer);
    };
  }, [poolIndex]);

  const need = mixMode ? 2 : 1;
  const ready = picked.length === need && picked.every((slug) => BATH_SALTS.some((salt) => salt.slug === slug && getItemCount(salt.itemId) > 0));
  const preview = ready && mixMode ? mixBathSaltColors(picked) : null;
  const blends = !mixMode && poolSnapshot !== null && poolSnapshot.mixed.slugs[0] !== picked[0];

  const pick = (slug: BathSaltSlug) => setPicked((prev) => {
    if (!mixMode) return [slug];
    if (prev.includes(slug)) return prev.filter((item) => item !== slug);
    return [...prev.slice(-1), slug];
  });

  let line = isEn ? "Salts tint the water and steam for a while." : "넣으면 물빛과 김이 잠시 바뀝니다.";
  if (poolSnapshot) {
    const name = pickBathSaltText(poolSnapshot.mixed.label, locale);
    const left = Math.ceil(poolSnapshot.remainingSec);
    line = isEn ? `${name}, ${left}s left. Another salt blends in.` : `${name}, ${left}초 남았어요. 하나 더 넣으면 색이 섞여요.`;
  } else if (mixMode && picked.length < 2) {
    line = picked.length === 1 ? (isEn ? "Choose one more." : "하나 더 골라 주세요.") : isEn ? "Choose two." : "두 가지를 골라 주세요.";
  }

  return (
    <PlayCard locale={isEn ? "en" : "ko"} icon="sparkle" name={isEn ? "Onsen bath salts" : "온천 입욕제"} line={line} onClose={onClose} pressOutside
      action={(
        <KitButton size="lg" tone="pri" disabled={busy || !ready} onClick={() => onPour(poolIndex, picked)}>
          {mixMode || blends ? (isEn ? "Blend into the bath" : "섞어서 넣기") : isEn ? "Pour into the bath" : "탕에 넣기"}
        </KitButton>
      )}>
      <KitSeg value={mixMode ? "mix" : "one"} label={isEn ? "How many" : "넣는 방법"} onChange={(value) => { setMixMode(value === "mix"); setPicked((prev) => prev.slice(0, 1)); }}
        options={[{ value: "one", label: isEn ? "Just one" : "하나만" }, { value: "mix", label: isEn ? "Blend two" : "두 색 섞기" }]} />
      {BATH_SALTS.map((salt) => {
        const count = getItemCount(salt.itemId);
        return (
          <PlayRow key={salt.slug} art={<Swatch color={salt.swatchCss} />} name={pickBathSaltText(salt.name, locale)} sub={pickBathSaltText(salt.scentNote, locale)}
            note={count > 0 ? (isEn ? `${count} left` : `${count}개`) : null} on={picked.includes(salt.slug)} aria-pressed={picked.includes(salt.slug)}
            onPress={count > 0 ? () => pick(salt.slug) : undefined}
            end={count > 0 ? undefined : <KitButton size="sm" tone="soft" disabled={busy} onClick={() => onGatherOne(salt.slug)}>{isEn ? "Take 2" : "2개 챙기기"}</KitButton>} />
        );
      })}
      {preview ? <p className="twk-acts-wrap"><Swatch color={preview.swatchCss} />{pickBathSaltText(preview.label, locale)}</p> : null}
      <div className="twk-acts-wrap">
        <KitButton size="sm" icon="gift" disabled={busy} onClick={onGatherAssortment}>{isEn ? "Take one of each" : "하나씩 모두 챙기기"}</KitButton>
      </div>
    </PlayCard>
  );
});
