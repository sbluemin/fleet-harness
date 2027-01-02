import type { ConsoleLocale } from "@fleet-console/i18n";
import type { CSSProperties } from "react";

import { playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../../i18n/index.js";
import { COSMETIC_UNLOCK_THRESHOLDS, WORLD_STAMP_IDS, type WorldStampId } from "../../world-store.js";
import { KitButton, KitPage } from "../kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "../world-icons.js";

/** 도장마다 그림, 잉크 색(oklch 색상 각), 찍힌 기울기. */
const STAMPS: Readonly<Record<WorldStampId, { readonly icon: WorldIconName; readonly hue: number; readonly tilt: number }>> = {
  first_dive: { icon: "sparkle", hue: 88, tilt: -8 },
  squadron_flight: { icon: "mapOverview", hue: 235, tilt: 6 },
  campfire_party: { icon: "fire", hue: 25, tilt: 5 },
  rain_umbrella_walk: { icon: "rain", hue: 178, tilt: -5 },
  photo_snap: { icon: "camera", hue: 318, tilt: -4 },
  sky_ring_combo: { icon: "spin", hue: 278, tilt: 9 },
  tier5_citadel: { icon: "crown", hue: 145, tilt: 4 },
  objective_celebration: { icon: "confetti", hue: 352, tilt: -6 },
};

const REWARD_ART = import.meta.glob<string>("../../../../../assets/icons/basic-props/basic-{hat-flower-crown,cape-aurora,trail-rainbow}.svg", {
  eager: true, query: "?url", import: "default",
});

const REWARDS: readonly { readonly propId: string; readonly at: number; readonly nameKey: TheWorldMessageKey }[] = [
  { propId: "basic-hat-flower-crown", at: COSMETIC_UNLOCK_THRESHOLDS.flower_crown, nameKey: "theWorld.stamps.rewardFlowerCrown" },
  { propId: "basic-cape-aurora", at: COSMETIC_UNLOCK_THRESHOLDS.aurora, nameKey: "theWorld.stamps.rewardAuroraCape" },
  { propId: "basic-trail-rainbow", at: COSMETIC_UNLOCK_THRESHOLDS.rainbow, nameKey: "theWorld.stamps.rewardRainbowTrail" },
];

export interface WorldStampPageProps {
  readonly unlockedStamps: readonly WorldStampId[];
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenCustomizer?: (() => void) | undefined;
}

export function WorldStampPage({ unlockedStamps, locale, onOpenCustomizer }: WorldStampPageProps) {
  const t = getWorldT(locale);
  const stamped = new Set(unlockedStamps);
  const count = stamped.size;
  const stretch = (from: number, to: number) => (
    <i className="twk-books-stretch"><i style={{ width: `${Math.max(0, Math.min(1, (count - from) / (to - from))) * 100}%` }} /></i>
  );
  return (
    <KitPage tools={<>
      <span className="twk-sub twk-sp">{t("theWorld.books2.book.stampHint")}</span>
      {onOpenCustomizer ? (
        <KitButton icon="hat" onClick={() => { playDistrictSelect(); onOpenCustomizer(); }}>{t("theWorld.books2.book.tryOn")}</KitButton>
      ) : null}
    </>}>
      <div className="twk-body twk-scroll">
        <ol className="twk-books-track" aria-label={t("theWorld.books2.book.rewards")}>
          {REWARDS.map(({ propId, at, nameKey }, index) => {
            const name = t(nameKey);
            const open = count >= at;
            return (
              <li key={propId} title={name} className={open ? "is-open" : undefined}
                aria-label={t(open ? "theWorld.books2.book.rewardOpen" : "theWorld.books2.book.rewardAt", { name, count: at })}>
                {stretch(REWARDS[index - 1]?.at ?? 0, at)}
                <span>
                  <img src={REWARD_ART[`../../../../../assets/icons/basic-props/${propId}.svg`]} alt="" draggable={false} />
                  {t("theWorld.books2.book.count", { count: at })}
                </span>
              </li>
            );
          })}
          <li aria-hidden="true">{stretch(REWARDS[REWARDS.length - 1]!.at, WORLD_STAMP_IDS.length)}</li>
        </ol>
        <ul className="twk-books-stamps">
          {WORLD_STAMP_IDS.map((id) => {
            const { icon, hue, tilt } = STAMPS[id];
            const got = stamped.has(id);
            return (
              <li key={id} className={got ? "is-got" : undefined} style={{ "--twk-h": hue, "--twk-books-tilt": `${tilt}deg` } as CSSProperties}>
                <span className="twk-books-seal" role="img" aria-label={t(got ? "theWorld.books2.book.stampGot" : "theWorld.books2.book.stampMissing")}>
                  <WorldIcon name={icon} size={34} />
                </span>
                <b>{t(`theWorld.stamps.item.${id}.title`)}</b>
                <span className="twk-sub">{t(`theWorld.books2.book.stamp.${id}`)}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </KitPage>
  );
}
