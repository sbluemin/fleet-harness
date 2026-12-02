/**
 * Password save/update card and multi-account password picker popover.
 *
 * Security invariant (lane design §6.1 item 2):
 * - Password plaintext NEVER enters this renderer.
 * - `PasswordSaveCard` renders masked bullets only. When `canReveal` is true (local managed
 *   prompt), clicking "Show" sends ONLY the target mask slot's viewport CSS rectangle via
 *   `actions.setPasswordRevealRect({ surface, promptId, rect })` so the main process can
 *   position an isolated, scriptless text-only view over that slot, and clears it (`rect: null`)
 *   on "Hide", decision, prompt change, or unmount.
 */

import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";

import type {
  ChromeBridgeClient,
  ChromeCssRect,
  ChromePasswordPickerSummary,
  ChromePasswordPromptSummary,
  ChromeSnapshot,
} from "../../../bridge/chrome.js";
import { GlobeGlyph, KeyGlyph, ProfileGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import { DialogSheet } from "./DialogSheet.js";
import { clampToViewport, type ViewportRect } from "./geometry.js";
import { useChromePopupPool } from "./pool-context.js";

export interface PasswordSaveCardProps {
  readonly state: ChromeSnapshot;
  readonly prompt: ChromePasswordPromptSummary;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
}

function clampRevealRect(rect: Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">): ChromeCssRect {
  return {
    x: Math.max(0, Math.min(16_384, rect.left)),
    y: Math.max(0, Math.min(16_384, rect.top)),
    width: Math.max(1, Math.min(4_096, rect.width || 120)),
    height: Math.max(1, Math.min(4_096, rect.height || 20)),
  };
}

export function PasswordSaveCard({
  state,
  prompt,
  t,
  actions,
  pageRect,
}: PasswordSaveCardProps): ReactElement {
  const [revealed, setRevealed] = useState(false);
  const lastPromptIdRef = useRef(prompt.id);
  if (lastPromptIdRef.current !== prompt.id) {
    lastPromptIdRef.current = prompt.id;
    setRevealed(false);
  }

  const maskSlotRef = useRef<HTMLSpanElement | null>(null);
  const poolCtx = useChromePopupPool();
  const pool = poolCtx?.pool ?? null;

  // Sync the mask slot's viewport CSS rectangle to main while revealed, and always clear on hide/unmount.
  useEffect(() => {
    if (!prompt.canReveal || !revealed) return;
    const slotEl = maskSlotRef.current;
    if (!slotEl) return;

    const pushRect = (): void => {
      const el = maskSlotRef.current;
      if (!el) return;
      const box = el.getBoundingClientRect();
      // Convert from content-sized `primary` slot coordinates into host screen CSS coordinates.
      const offset = pool?.mode === "view-pool" ? pool.getSlotOffset("primary") : { x: 0, y: 0 };
      const hostRect = {
        left: box.left + offset.x,
        top: box.top + offset.y,
        width: box.width,
        height: box.height,
      };
      void actions.setPasswordRevealRect({
        surface: state.surface,
        promptId: prompt.id,
        rect: clampRevealRect(hostRect),
      });
    };

    pushRect();
    const win = slotEl.ownerDocument.defaultView;
    win?.addEventListener("resize", pushRect);
    win?.addEventListener("scroll", pushRect, true);

    let observer: ResizeObserver | null = null;
    const ResizeCtor = win?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (ResizeCtor) {
      observer = new ResizeCtor(pushRect);
      observer.observe(slotEl);
    }

    return () => {
      win?.removeEventListener("resize", pushRect);
      win?.removeEventListener("scroll", pushRect, true);
      observer?.disconnect();
      void actions.setPasswordRevealRect({
        surface: state.surface,
        promptId: prompt.id,
        rect: null,
      });
    };
  }, [actions, pool, state.surface, prompt.id, prompt.canReveal, revealed]);

  const bulletCount = Math.max(8, Math.min(24, prompt.maskedLength || 8));
  const maskText = prompt.hasPassword ? "•".repeat(bulletCount) : "";

  const decide = (decision: "save" | "dismiss" | "never"): void => {
    if (revealed && prompt.canReveal) {
      setRevealed(false);
    }
    void actions.answerPasswordPrompt({
      surface: state.surface,
      decision,
      promptId: prompt.id,
      tabId: prompt.tabId,
    });
  };

  return (
    <DialogSheet
      name="password-save"
      lang={state.lang}
      title={t(prompt.mode === "update" ? "password.updateTitle" : "password.saveTitle")}
      pageRect={pageRect}
      dismissOnEscape
      onDismiss={() => decide("dismiss")}
      actions={
        <>
          <button className="fc-button" type="button" onClick={() => decide("dismiss")}>
            {t("password.dismiss")}
          </button>
          <button className="fc-button" type="button" onClick={() => decide("never")}>
            {t("password.never")}
          </button>
          <button className="fc-button is-primary" type="button" onClick={() => decide("save")}>
            {t(prompt.mode === "update" ? "password.update" : "password.save")}
          </button>
        </>
      }
    >
      <div className="fc-dialog-item">
        <span className="fc-dialog-glyph">
          <GlobeGlyph />
        </span>
        <span>
          <strong>{prompt.origin}</strong>
          <span className="fc-help">{t("password.site")}</span>
        </span>
      </div>

      <div className="fc-dialog-item">
        <span className="fc-dialog-glyph">
          <ProfileGlyph />
        </span>
        <span>
          <strong>{prompt.username}</strong>
          <span className="fc-help">{t("password.account")}</span>
        </span>
      </div>

      <div className="fc-dialog-item">
        <span className="fc-dialog-glyph">
          <KeyGlyph />
        </span>
        <span className="fc-password-body">
          <strong>{t("password.password")}</strong>
          <span
            ref={maskSlotRef}
            className={`fc-password-mask${revealed ? " is-revealed-slot" : ""}`}
            data-password-reveal-slot="true"
            aria-label={t("password.password")}
          >
            {revealed ? "" : maskText}
          </span>
        </span>
        {prompt.canReveal && prompt.hasPassword && (
          <button
            className="fc-button"
            type="button"
            aria-pressed={revealed}
            onClick={() => setRevealed((prev) => !prev)}
          >
            {t(revealed ? "password.hide" : "password.show")}
          </button>
        )}
      </div>
    </DialogSheet>
  );
}

export interface PasswordPickerPopoverProps {
  readonly state: ChromeSnapshot;
  readonly picker: ChromePasswordPickerSummary;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly urlBoxRect: ViewportRect | null;
  readonly hostDocument: Document | null;
  readonly onDismiss?: () => void;
}

export function PasswordPickerPopover({
  state,
  picker,
  t,
  actions,
  urlBoxRect,
  hostDocument,
  onDismiss,
}: PasswordPickerPopoverProps): ReactElement | null {
  const listRef = useRef<HTMLDivElement | null>(null);

  if (picker.usernames.length === 0) return null;

  const rawWidth = Math.max(220, urlBoxRect?.width ?? 320);
  const rawLeft = urlBoxRect?.x ?? 12;
  const rawTop = (urlBoxRect ? urlBoxRect.y + urlBoxRect.height : 46) + 4;
  const win = hostDocument?.defaultView;
  const vw = win?.innerWidth ?? 0;
  const vh = win?.innerHeight ?? 0;
  const width = vw > 0 ? Math.min(rawWidth, Math.max(180, vw - 16)) : rawWidth;
  const pos =
    vw > 0 && vh > 0
      ? clampToViewport(rawLeft, rawTop, width, 160, vw, vh, 8)
      : { left: Math.max(8, rawLeft), top: rawTop };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const el = listRef.current;
    if (!el) return;
    const options = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)'));
    if (options.length === 0) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const active = el.ownerDocument.activeElement as HTMLButtonElement | null;
      const index = active ? options.indexOf(active) : -1;
      const next = index < 0 ? (step > 0 ? 0 : options.length - 1) : (index + step + options.length) % options.length;
      options[next]!.focus({ preventScroll: true });
    } else if (event.key === "Home") {
      event.preventDefault();
      options[0]!.focus({ preventScroll: true });
    } else if (event.key === "End") {
      event.preventDefault();
      options[options.length - 1]!.focus({ preventScroll: true });
    }
  };

  const handleDismiss = (): void => {
    if (picker.id !== undefined) {
      void actions.answerPasswordPrompt({
        surface: state.surface,
        decision: "dismiss",
        promptId: picker.id,
        tabId: picker.tabId,
      });
    }
    onDismiss?.();
  };

  return (
    <ChromePopupPortal
      name="password-picker"
      tier="popover"
      mode="modal"
      backdrop="transparent"
      lang={state.lang}
      surfaceRef={listRef}
      autoFocus
      trapTab
      dismissOnOutsidePointer
      dismissOnEscape
      onDismiss={handleDismiss}
    >
      <div
        ref={listRef}
        className="fc-suggestions fc-password-picker"
        role="listbox"
        aria-label={t("password.pickTitle")}
        style={{
          position: "fixed",
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          width: `${width}px`,
          pointerEvents: "auto",
        }}
        onKeyDown={handleKeyDown}
      >
        {picker.usernames.map((username, index) => {
          const site = picker.origins?.[index];
          const distinctSite = site && site !== picker.origin ? site : undefined;

          return (
            <button
              key={`${username}:${site ?? ""}:${index}`}
              className="fc-suggestion is-result"
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                void actions.pickPassword({
                  surface: state.surface,
                  username,
                  ...(distinctSite !== undefined ? { origin: distinctSite } : {}),
                  ...(picker.id !== undefined ? { promptId: picker.id } : {}),
                  ...(picker.tabId !== undefined ? { tabId: picker.tabId } : {}),
                });
              }}
            >
              <span className="fc-tab-icon">
                <ProfileGlyph />
              </span>
              <span className="fc-suggestion-label">
                {username}
                {distinctSite && <small>{distinctSite}</small>}
              </span>
            </button>
          );
        })}
      </div>
    </ChromePopupPortal>
  );
}
