/**
 * Address & search suggestions popover rendered on `@fleet-console/ui/popup-layer` in `passive` (`show()`) mode.
 *
 * Critical UX/IME invariants (chrome-dev §1):
 * - Uses `passive` (`show()`, `interactive={false}`) so keyboard focus stays in the address bar `<input>`.
 * - Outer wrapper has `pointer-events: none`; only the suggestions panel has `pointer-events: auto`.
 * - Every button prevents default on `mousedown` so clicking an item or opt-in control never
 *   blurs the `<input>` or disrupts Korean IME composition.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";

import type { ChromeSnapshot, ChromeSuggestion, ChromeSuggestSettings } from "../../../bridge/chrome.js";
import { GlobeGlyph, SearchGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { isSafeFaviconSrc } from "../model.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import { clampToViewport, type ViewportRect } from "./geometry.js";

export const SUGGESTIONS_LISTBOX_ID = "fc-suggestions-listbox";
export function suggestionOptionId(index: number): string {
  return `fc-suggestion-option-${index}`;
}

export interface SuggestionsPopoverProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly urlBoxRect: ViewportRect | null;
  readonly suggestions: readonly ChromeSuggestion[];
  readonly selectedIndex: number;
  readonly settings: ChromeSuggestSettings | null;
  readonly hostDocument: Document | null;
  readonly onPick: (value: string) => void;
  readonly onSetSuggestEnabled: (enabled: boolean) => void;
}

function SuggestionIcon({ suggestion }: { readonly suggestion: ChromeSuggestion }): ReactElement {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const safeSrc = isSafeFaviconSrc(suggestion.favicon) ? suggestion.favicon : null;
  const showImage = safeSrc !== null && failedSrc !== safeSrc;

  return (
    <span className="fc-tab-icon">
      {showImage ? (
        <img src={safeSrc} alt="" draggable={false} onError={() => setFailedSrc(safeSrc)} />
      ) : suggestion.history ? (
        <GlobeGlyph />
      ) : (
        <SearchGlyph />
      )}
    </span>
  );
}

export function SuggestionsPopover({
  state,
  t,
  urlBoxRect,
  suggestions,
  selectedIndex,
  settings,
  hostDocument,
  onPick,
  onSetSuggestEnabled,
}: SuggestionsPopoverProps): ReactElement | null {
  const listRef = useRef<HTMLDivElement | null>(null);

  const showList = suggestions.length > 0;
  const showDisclosure = !showList && settings !== null && !settings.enabled && !settings.prompted;

  useEffect(() => {
    if (!showList || selectedIndex < 0) return;
    const selectedEl = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (selectedEl && typeof selectedEl.scrollIntoView === "function") {
      selectedEl.scrollIntoView({ block: "nearest" });
    }
  }, [showList, selectedIndex, suggestions]);

  if (!showList && !showDisclosure) return null;

  const rawWidth = Math.max(220, (urlBoxRect?.width ?? 320) + 8);
  const rawLeft = (urlBoxRect?.x ?? 12) - 4;
  const rawTop = (urlBoxRect ? urlBoxRect.y + urlBoxRect.height : 46) + 4;

  const win = hostDocument?.defaultView;
  const vw = win?.innerWidth ?? 0;
  const vh = win?.innerHeight ?? 0;
  const width = vw > 0 ? Math.min(rawWidth, Math.max(180, vw - 16)) : rawWidth;
  const pos =
    vw > 0 && vh > 0
      ? clampToViewport(rawLeft, rawTop, width, 120, vw, vh, 8)
      : { left: Math.max(8, rawLeft), top: rawTop };

  return (
    <ChromePopupPortal
      name="suggestions"
      tier="popover"
      mode="passive"
      interactive={false}
      lang={state.lang}
      surfaceRef={listRef}
      dismissOnOutsidePointer={false}
      dismissOnEscape={false}
    >
      {showList ? (
        <div
          ref={listRef}
          id={SUGGESTIONS_LISTBOX_ID}
          className="fc-suggestions"
          role="listbox"
          aria-label={t("suggestions.title")}
          style={{
            position: "fixed",
            left: `${pos.left}px`,
            top: `${pos.top}px`,
            width: `${width}px`,
            pointerEvents: "auto",
          }}
        >
          {suggestions.map((suggestion, index) => (
            <button
              key={`${suggestion.history ? "h" : "s"}:${suggestion.value}:${index}`}
              id={suggestionOptionId(index)}
              className="fc-suggestion is-result"
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={selectedIndex === index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(suggestion.value)}
            >
              <SuggestionIcon suggestion={suggestion} />
              <span className="fc-suggestion-label">
                {suggestion.title}
                {suggestion.history && <small>{suggestion.value}</small>}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div
          ref={listRef}
          className="fc-suggestions is-prompt"
          role="region"
          aria-label={t("suggestions.title")}
          style={{
            position: "fixed",
            left: `${pos.left}px`,
            top: `${pos.top}px`,
            width: `${width}px`,
            pointerEvents: "auto",
          }}
        >
          <span>{t("suggestions.disclosure")}</span>
          <div className="fc-suggestion-actions">
            <button
              className="fc-suggestion"
              type="button"
              disabled={settings!.saving}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSetSuggestEnabled(true)}
            >
              {t("suggestions.enable")}
            </button>
            <button
              className="fc-suggestion"
              type="button"
              disabled={settings!.saving}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSetSuggestEnabled(false)}
            >
              {t("suggestions.dismiss")}
            </button>
          </div>
          {settings!.failed && <span role="alert">{t("suggestions.settingsFailed")}</span>}
        </div>
      )}
    </ChromePopupPortal>
  );
}
