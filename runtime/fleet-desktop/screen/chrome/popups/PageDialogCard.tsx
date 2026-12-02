/**
 * JavaScript page dialog (`alert`, `confirm`, `prompt`) rendered over `PageArea` via `DialogSheet`.
 *
 * - Displays the originating frame's host (or embedded-page / opaque-origin notice) so cross-origin
 *   iframes cannot spoof the top-level tab title.
 * - While an agent holds control (`control.holder === "agent"`), disables inputs/buttons with the
 *   agent-lock tooltip; `ControlGuard` sits at a higher z-index so the user can still "Take over".
 * - Responds to `pageDialogFocus` token increments by focusing the prompt input or primary button.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";

import type {
  ChromeBridgeClient,
  ChromeSnapshot,
  DesktopBrowserChromeTab,
  DesktopBrowserPageDialog,
} from "../../../bridge/chrome.js";
import type { ChromeTranslator } from "../messages.js";
import { hostOf, isAgentLocked } from "../model.js";
import { DialogSheet } from "./DialogSheet.js";
import type { ViewportRect } from "./geometry.js";

export type PageDialogView =
  | DesktopBrowserPageDialog
  | {
      readonly id: string;
      readonly type: "prompt";
      readonly message: string;
      readonly defaultPrompt?: string;
      readonly origin?: string;
    };

export interface PageDialogCardProps {
  readonly state: ChromeSnapshot;
  readonly tab: DesktopBrowserChromeTab;
  readonly dialog: PageDialogView;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
}

function originOfUrl(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "null";
  }
}

export function PageDialogCard({
  state,
  tab,
  dialog,
  t,
  actions,
  pageRect,
}: PageDialogCardProps): ReactElement {
  const isPrompt = dialog.type === "prompt";
  const isConfirm = dialog.type === "confirm";
  const defaultValue = isPrompt ? (dialog.defaultPrompt ?? "") : "";

  const [promptValue, setPromptValue] = useState(defaultValue);
  const lastDialogIdRef = useRef(dialog.id);
  if (lastDialogIdRef.current !== dialog.id) {
    lastDialogIdRef.current = dialog.id;
    setPromptValue(defaultValue);
  }

  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const focusSeenRef = useRef(0);

  const locked = isAgentLocked(state);
  const disabled = state.busy || locked;
  const lockHint = locked ? t("control.locked") : undefined;

  useEffect(() => {
    const token = state.pageDialogFocus ?? 0;
    if (token > focusSeenRef.current) {
      focusSeenRef.current = token;
      const target = isPrompt ? inputRef.current : primaryRef.current;
      if (target && !target.disabled) {
        target.focus({ preventScroll: true });
      }
    }
  }, [state.pageDialogFocus, isPrompt]);

  const tabOrigin = originOfUrl(tab.url);
  const source = dialog.origin ?? tabOrigin;
  const title =
    source === tabOrigin
      ? t("jsDialog.title", { host: hostOf(tab.url) })
      : source === "null"
        ? t("jsDialog.embeddedOpaqueTitle")
        : t("jsDialog.embeddedTitle", { host: hostOf(source) });

  const answer = (accept: boolean): void => {
    if (disabled) return;
    if (isPrompt && accept) {
      void actions.answerPageDialog({
        surface: state.surface,
        tabId: tab.id,
        dialogId: dialog.id,
        accept: true,
        promptText: promptValue,
      });
    } else {
      void actions.answerPageDialog({
        surface: state.surface,
        tabId: tab.id,
        dialogId: dialog.id,
        accept,
      });
    }
  };

  return (
    <DialogSheet
      name="page-dialog"
      lang={state.lang}
      title={title}
      pageRect={pageRect}
      initialFocusRef={isPrompt ? inputRef : primaryRef}
      dismissOnEscape={!disabled}
      dismissEnabled={!disabled}
      onDismiss={() => {
        answer(dialog.type === "alert");
      }}
      actions={
        <>
          {(isConfirm || isPrompt) && (
            <button
              className="fc-button"
              type="button"
              disabled={disabled}
              title={lockHint}
              onClick={() => answer(false)}
            >
              {t("jsDialog.cancel")}
            </button>
          )}
          <button
            ref={primaryRef}
            className="fc-button is-primary"
            type="button"
            disabled={disabled}
            title={lockHint}
            onClick={() => answer(true)}
          >
            {t("jsDialog.ok")}
          </button>
        </>
      }
    >
      <p className="fc-page-dialog-message">{dialog.message}</p>
      {isPrompt && (
        <input
          ref={inputRef}
          className="fc-dialog-input"
          type="text"
          value={promptValue}
          disabled={disabled}
          title={lockHint}
          aria-label={dialog.message || title}
          onChange={(event) => setPromptValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              answer(true);
            }
          }}
        />
      )}
    </DialogSheet>
  );
}
