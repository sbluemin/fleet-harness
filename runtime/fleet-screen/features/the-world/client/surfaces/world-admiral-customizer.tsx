import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useRef } from "react";

import type { WorldAdmiralHat, WorldAdmiralStyle } from "../../shared/world-types.js";
import { playDistrictHover } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { WorldOutfit, type OutfitActions } from "./world-outfit.js";
import { WorldIcon } from "./world-icons.js";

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
    <aside ref={sheetRef} className="the-world-customizer-sheet" data-tone={style.tone}
      role="dialog" aria-label={t("theWorld.hud.lookLabel")}
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <div className="the-world-drawer-crest" aria-hidden="true" />
      <header className="the-world-outfit-heading">
        <span className="the-world-qb-emblem"><WorldIcon name="hat" size={19} tone="amber" /></span>
        <h2>{t("theWorld.hud.lookLabel")}</h2>
        {(["catalog", "workshop"] as const).map(page => (
          <button type="button" key={page} className="the-world-btn" onClick={() => outfit.onBook(page)}>
            <WorldIcon name={page === "catalog" ? "scroll" : "tool"} size={14} tone="teal" />
            {t(`theWorld.collection.${page}`)}
          </button>
        ))}
        <button type="button" className="the-world-btn is-icon-only" aria-label={t("theWorld.admiral.closeAria")} onClick={onClose}>
          <WorldIcon name="close" size={16} />
        </button>
      </header>
      <WorldOutfit {...outfit} locale={locale} onGiftHat={onGiftHat}
        onLocked={count => {
          playDistrictHover();
          onLockedHint?.(t("theWorld.stamps.lockedHint", { count }));
          onOpenStampBook();
        }}>
        <div className="the-world-outfit-target">
          <span>{t("theWorld.admiral.toneLabel")}</span>
          <div className="the-world-admiral-swatches" role="group" aria-label={t("theWorld.admiral.toneGroupAria")}>
            {ADMIRAL_TONES.map(tone => (
              <button type="button" key={tone} aria-label={t(`theWorld.admiral.tone.${tone}`)}
                aria-pressed={style.tone === tone} onClick={() => {
                  playDistrictHover();
                  onChangeStyle({ tone });
                  onPreviewChange?.("front");
                }}>
                <span className="the-world-admiral-swatch-dot" data-tone={tone} />
              </button>
            ))}
          </div>
        </div>
      </WorldOutfit>
      <footer className="the-world-outfit-guide">{t("theWorld.collection.outfitHint")}</footer>
    </aside>
  );
});
