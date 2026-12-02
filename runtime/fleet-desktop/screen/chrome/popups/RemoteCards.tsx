/**
 * Remote-control modal cards rendered over `PageArea`:
 * - `RemoteSelectCard`: single-select and multi-select `<select>` replacement card.
 * - `RemotePermissionCard`: origin + permission Allow/Block card.
 * - `RemoteFileChooserCard`: local file picker launch / cancel card for remote upload.
 */

import { useRef, useState, type ReactElement } from "react";

import type {
  RemoteBrowserFileChooserPrompt,
  RemoteBrowserPermissionPrompt,
  RemoteBrowserSelectPopup,
} from "@fleet-console/protocol/desktop/browser-remote";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { GlobeGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { DialogSheet } from "./DialogSheet.js";
import type { ViewportRect } from "./geometry.js";

export interface RemoteSelectCardProps {
  readonly state: ChromeSnapshot;
  readonly popup: RemoteBrowserSelectPopup;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
}

export function RemoteSelectCard({
  state,
  popup,
  t,
  actions,
  pageRect,
}: RemoteSelectCardProps): ReactElement {
  const [picked, setPicked] = useState<ReadonlySet<number>>(
    () => new Set(popup.options.filter((option) => option.selected).map((option) => option.index)),
  );
  const lastIdRef = useRef(popup.id);
  if (lastIdRef.current !== popup.id) {
    lastIdRef.current = popup.id;
    setPicked(new Set(popup.options.filter((option) => option.selected).map((option) => option.index)));
  }

  const cancel = (): void => {
    void actions.answerSelectPopup({
      surface: state.surface,
      popupId: popup.id,
      tabId: popup.tabId,
      choice: "cancel",
    });
  };

  const applyMulti = (): void => {
    void actions.answerSelectPopup({
      surface: state.surface,
      popupId: popup.id,
      tabId: popup.tabId,
      choice: "choose",
      indices: [...picked].sort((a, b) => a - b),
    });
  };

  const toggleIndex = (index: number): void => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  return (
    <DialogSheet
      name="remote-select"
      lang={state.lang}
      title={t("select.title")}
      pageRect={pageRect}
      dismissOnEscape
      onDismiss={cancel}
      actions={
        <>
          <button className="fc-button" type="button" onClick={cancel}>
            {t("select.cancel")}
          </button>
          {popup.multiple && (
            <button className="fc-button is-primary" type="button" onClick={applyMulti}>
              {t("remote.apply")}
            </button>
          )}
        </>
      }
    >
      <div className="fc-dialog-options" role={popup.multiple ? "group" : "listbox"} aria-label={t("select.title")}>
        {popup.options.length === 0 ? (
          <p className="fc-help">{t("remote.selectEmpty")}</p>
        ) : (
          popup.options.map((option) => {
            const label = option.group
              ? `${option.group} — ${option.label || option.value}`
              : (option.label || option.value);

            if (popup.multiple) {
              const checked = picked.has(option.index);
              return (
                <button
                  key={option.index}
                  className="fc-menu-item"
                  type="button"
                  role="menuitemcheckbox"
                  disabled={option.disabled}
                  aria-checked={checked}
                  onClick={() => toggleIndex(option.index)}
                >
                  <span className="fc-menu-body">
                    <strong>{label}</strong>
                  </span>
                </button>
              );
            }

            return (
              <button
                key={option.index}
                className="fc-menu-item"
                type="button"
                role="option"
                disabled={option.disabled}
                aria-selected={option.selected}
                onClick={() => {
                  void actions.answerSelectPopup({
                    surface: state.surface,
                    popupId: popup.id,
                    tabId: popup.tabId,
                    choice: "choose",
                    indices: [option.index],
                  });
                }}
              >
                <span className="fc-menu-body">
                  <strong>{label}</strong>
                </span>
              </button>
            );
          })
        )}
      </div>
    </DialogSheet>
  );
}

export interface RemotePermissionCardProps {
  readonly state: ChromeSnapshot;
  readonly prompt: RemoteBrowserPermissionPrompt;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
}

export function RemotePermissionCard({
  state,
  prompt,
  t,
  actions,
  pageRect,
}: RemotePermissionCardProps): ReactElement {
  const answer = (allow: boolean): void => {
    void actions.answerPermission({
      surface: state.surface,
      promptId: prompt.id,
      tabId: prompt.tabId,
      allow,
    });
  };

  return (
    <DialogSheet
      name="remote-permission"
      lang={state.lang}
      title={t("permission.title")}
      body={t("permission.body", { permission: prompt.permission })}
      pageRect={pageRect}
      dismissOnEscape
      onDismiss={() => answer(false)}
      actions={
        <>
          <button className="fc-button" type="button" onClick={() => answer(false)}>
            {t("permission.deny")}
          </button>
          <button className="fc-button is-primary" type="button" onClick={() => answer(true)}>
            {t("permission.allow")}
          </button>
        </>
      }
    >
      <div className="fc-dialog-item">
        <span className="fc-dialog-glyph">
          <GlobeGlyph />
        </span>
        <span>
          <strong>{prompt.origin || t("permission.title")}</strong>
          <span className="fc-help">{prompt.permission}</span>
        </span>
      </div>
    </DialogSheet>
  );
}

export interface RemoteFileChooserCardProps {
  readonly state: ChromeSnapshot;
  readonly prompt: RemoteBrowserFileChooserPrompt;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
}

export function RemoteFileChooserCard({
  state,
  prompt,
  t,
  actions,
  pageRect,
}: RemoteFileChooserCardProps): ReactElement {
  const cancel = (): void => {
    void actions.cancelFileChooser({
      surface: state.surface,
      chooserId: prompt.id,
      tabId: prompt.tabId,
    });
  };

  return (
    <DialogSheet
      name="remote-file-chooser"
      lang={state.lang}
      title={t("fileChooser.title")}
      body={t("fileChooser.body")}
      pageRect={pageRect}
      dismissOnEscape
      onDismiss={cancel}
      actions={
        <>
          <button className="fc-button" type="button" onClick={cancel}>
            {t("select.cancel")}
          </button>
          <button
            className="fc-button is-primary"
            type="button"
            onClick={() => {
              void actions.openFileChooser({
                surface: state.surface,
                chooserId: prompt.id,
                tabId: prompt.tabId,
                multiple: prompt.multiple,
              });
            }}
          >
            {t("fileChooser.pick")}
          </button>
        </>
      }
    />
  );
}
