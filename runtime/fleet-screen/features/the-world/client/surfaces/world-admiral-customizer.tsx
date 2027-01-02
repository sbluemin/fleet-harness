import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useRef } from "react";

import type { WorldAdmiralHat, WorldAdmiralStyle } from "../../shared/world-types.js";
import { playDistrictHover } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { WorldOutfit, type OutfitActions } from "./world-outfit.js";
import { KitButton } from "./kit/world-kit.js";
import "./books/fit.css";

export interface WorldAdmiralCustomizerProps {
  readonly outfit: OutfitActions;
  readonly style: WorldAdmiralStyle;
  readonly locale: ConsoleLocale | undefined;
  readonly onChangeStyle: (patch: Partial<WorldAdmiralStyle>) => void;
  readonly onPreviewChange?: ((view?: "front" | "back") => void) | undefined;
  readonly onClose: () => void;
  readonly onGiftHat?: ((commodoreId: string, hat: WorldAdmiralHat | null, name: string) => void) | undefined;
  readonly onLockedHint?: ((msg: string) => void) | undefined;
  readonly onOpenStampBook: () => void;
}

const ADMIRAL_TONES = ["crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose"] as const;

export const WorldAdmiralCustomizer = memo(function WorldAdmiralCustomizer({
  outfit, style, locale, onChangeStyle, onPreviewChange, onClose, onGiftHat, onLockedHint, onOpenStampBook,
}: WorldAdmiralCustomizerProps) {
  const t = getWorldT(locale);
  const sheetRef = useRef<HTMLElement | null>(null);
  usePopupDismiss({
    open: true,
    surfaceRef: sheetRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  return (
    <aside ref={sheetRef} className="twk twk-win twk-books2-fit"
      role="dialog" aria-label={t("theWorld.hud.lookLabel")}
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <header className="twk-head">
        <h3 className="twk-sp">{t("theWorld.hud.lookLabel")}</h3>
        {(["catalog", "workshop"] as const).map(page => (
          <KitButton key={page} size="sm" onClick={() => outfit.onBook(page)}>
            {t(page === "catalog" ? "theWorld.books2.fitCatalog" : "theWorld.collection.workshop")}
          </KitButton>
        ))}
        <KitButton icon="close" label={t("theWorld.admiral.closeAria")} onClick={onClose} />
      </header>
      <WorldOutfit {...outfit} locale={locale} onGiftHat={onGiftHat}
        onLocked={count => {
          playDistrictHover();
          onLockedHint?.(t("theWorld.stamps.lockedHint", { count }));
          onOpenStampBook();
        }}>
        <div className="twk-books2-tints" role="group" aria-label={t("theWorld.admiral.toneGroupAria")}>
          {ADMIRAL_TONES.map(tone => (
            <button type="button" key={tone} title={t(`theWorld.admiral.tone.${tone}`)} aria-label={t(`theWorld.admiral.tone.${tone}`)}
              aria-pressed={style.tone === tone} style={{ background: `var(--mongle-${tone})` }} onClick={() => {
                playDistrictHover();
                onChangeStyle({ tone });
                onPreviewChange?.("front");
              }} />
          ))}
        </div>
      </WorldOutfit>
    </aside>
  );
});
