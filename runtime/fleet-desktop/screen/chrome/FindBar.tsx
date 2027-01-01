import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { ChromeFindInPageResult } from "../../bridge/chrome.js";
import type { ChromeTranslator } from "./messages.js";

export interface FindBarHandle {
  readonly focusInput: () => void;
}

export interface FindBarProps {
  readonly query: string;
  readonly result: ChromeFindInPageResult | null;
  readonly t: ChromeTranslator;
  readonly handleRef?: RefObject<FindBarHandle | null>;
  readonly onQueryChange: (next: string) => void;
  readonly onStep: (forward: boolean) => void;
  readonly onClose: () => void;
}

export function FindBar({
  query,
  result,
  t,
  handleRef,
  onQueryChange,
  onStep,
  onClose,
}: FindBarProps): ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);

  const focusAndSelect = (): void => {
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(0, el.value.length);
  };

  if (handleRef) {
    handleRef.current = { focusInput: focusAndSelect };
  }

  useEffect(() => {
    focusAndSelect();
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (query.length > 0) onStep(!event.shiftKey);
    }
  };

  const hasQuery = query.length > 0;
  const noMatches = hasQuery && result !== null && result.matches === 0;
  const countText = hasQuery && result !== null ? `${result.activeMatchOrdinal} / ${result.matches}` : "";

  return (
    <div className="fc-find-bar" role="search" aria-label={t("find.placeholder")}>
      <div className={`fc-find-box${noMatches ? " is-empty" : ""}`}>
        <input
          ref={inputRef}
          className="fc-find-input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("find.placeholder")}
          aria-label={t("find.placeholder")}
          value={query}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            onQueryChange(event.currentTarget.value);
          }}
          onKeyDown={handleKeyDown}
        />
        {countText && (
          <span className={`fc-find-count${noMatches ? " is-empty" : ""}`} aria-live="polite">
            {countText}
          </span>
        )}
      </div>
      <button
        className="fc-find-button"
        type="button"
        disabled={!hasQuery}
        title={t("find.prev")}
        aria-label={t("find.prev")}
        onClick={() => onStep(false)}
      >
        ↑
      </button>
      <button
        className="fc-find-button"
        type="button"
        disabled={!hasQuery}
        title={t("find.next")}
        aria-label={t("find.next")}
        onClick={() => onStep(true)}
      >
        ↓
      </button>
      <button
        className="fc-find-button"
        type="button"
        title={t("find.close")}
        aria-label={t("find.close")}
        onClick={onClose}
      >
        ×
      </button>
    </div>
  );
}
