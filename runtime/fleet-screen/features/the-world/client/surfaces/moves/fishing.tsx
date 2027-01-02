import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useRef } from "react";

import type { WorldFishId } from "../../../shared/world-fish-catalog.js";
import { getWorldT, type TheWorldMessageKey } from "../../i18n/index.js";
import type { WorldFishCatchRecord } from "../../world-store.js";
import { KitButton } from "../kit/world-kit.js";
import { FishArt } from "../books/fish-art.js";
import { MoveBar, MoveLead } from "./move-bar.js";

const RARITY: Readonly<Record<WorldFishCatchRecord["rarity"], TheWorldMessageKey>> = {
  common: "theWorld.fishing.rarityCommon",
  rare: "theWorld.fishing.rarityRare",
  legendary: "theWorld.fishing.rarityLegendary",
};

/** 기다리는 동안은 조용하고, 입질이 오면 막대가 커다란 노란 버튼이 된다. */
export function WorldFishingBar({ bite, locale, onReel, onStop }: {
  readonly bite: boolean;
  readonly locale: ConsoleLocale | undefined;
  readonly onReel: () => void;
  readonly onStop: () => void;
}) {
  const t = getWorldT(locale);
  return (
    <MoveBar live testId="world-fishing-bar" className={bite ? "is-bite" : undefined}>
      {bite
        ? <KitButton tone="pri" size="lg" icon="bobber" iconSize={20} keyHint="Space" onClick={onReel}>{t("theWorld.fishing.bite")}</KitButton>
        : <MoveLead icon="bobber">{t("theWorld.fishing.waiting")}</MoveLead>}
      <i className="twk-sep" />
      <KitButton keyHint="Esc" onClick={onStop}>{t("theWorld.fishing.cancel")}</KitButton>
    </MoveBar>
  );
}

export function WorldCatchCard({ fish, released, locale, onRelease, onBook, onAgain, onClose }: {
  readonly fish: WorldFishCatchRecord;
  readonly released: boolean;
  readonly locale: ConsoleLocale | undefined;
  readonly onRelease: () => void;
  readonly onBook: () => void;
  readonly onAgain: () => void;
  readonly onClose: () => void;
}) {
  const t = getWorldT(locale);
  const rarity = t(RARITY[fish.rarity]);
  return (
    <section className="twk twk-moves-dock is-docked" role="status" aria-live="polite" data-testid="world-catch-card" onPointerDown={(event) => event.stopPropagation()}>
      <div className="twk-pop twk-moves-card twk-in">
        <span className="twk-moves-catch"><FishArt id={fish.fishId} width={92} /></span>
        <div className="twk-main">
          <span className="twk-sub">{fish.isNew ? t("theWorld.play2.newFish", { rarity }) : rarity}</span>
          <h3>{t(`theWorld.fishing.fish.${fish.fishId}.title`)}{fish.cm ? ` ${fish.cm}cm` : ""}</h3>
          <p className="twk-sub">
            {fish.fishId === "message_bottle" && fish.senderName
              ? t("theWorld.fishing.bottleMessage", { name: fish.senderName })
              : t(`theWorld.fishing.fish.${fish.fishId}.desc`)}
          </p>
          <div className="twk-moves-acts">
            <KitButton tone="pri" size="sm" onClick={onAgain}>{t("theWorld.play2.fishAgain")}</KitButton>
            <KitButton tone="soft" size="sm" aria-pressed={released} on={released} onClick={onRelease}>
              {t(released ? "theWorld.fishing.inPondBtn" : "theWorld.fishing.releaseToPondBtn")}
            </KitButton>
            <KitButton tone="soft" size="sm" onClick={onBook}>{t("theWorld.play2.fishBook")}</KitButton>
          </div>
        </div>
        <KitButton icon="close" size="sm" className="twk-moves-close" label={t("theWorld.fishing.closeCatchCardAria")} onClick={onClose} />
      </div>
    </section>
  );
}

export interface WorldPondCardProps {
  readonly open: boolean;
  readonly releasedFishIds: readonly string[];
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenCodex: () => void;
  readonly onClose: () => void;
}

export const WorldPondCard = memo(function WorldPondCard({ open, releasedFishIds, locale, onOpenCodex, onClose }: WorldPondCardProps) {
  const t = getWorldT(locale);
  const cardRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open,
    surfaceRef: cardRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  if (!open) return null;

  return (
    <section
      ref={cardRef}
      className="twk twk-moves-dock is-docked"
      role="dialog"
      aria-label={t("theWorld.pond.aria")}
      data-testid="world-pond-card"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="twk-pop twk-moves-pond twk-in">
        <div className="twk-fx">
          <h3>{t("theWorld.pond.title")}</h3>
          <span className="twk-sub twk-sp">{t("theWorld.pond.count", { count: releasedFishIds.length })}</span>
          <KitButton size="sm" tone="soft" onClick={onOpenCodex}>{t("theWorld.pond.openCodex")}</KitButton>
          <KitButton size="sm" keyHint="Esc" onClick={onClose}>{t("theWorld.pond.close")}</KitButton>
        </div>
        {releasedFishIds.length === 0 ? (
          <p className="twk-sub">{t("theWorld.pond.empty")}</p>
        ) : (
          <ul>
            {releasedFishIds.map((id) => (
              <li key={id}>
                <FishArt id={id as WorldFishId} width={52} />
                {t(`theWorld.fishing.fish.${id as WorldFishId}.title`)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
});
