import { useEffect, useMemo, useRef } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import { buildShortcutGroups } from "../../integration/shortcuts.js";
import { useShortcutOverrides } from "../../integration/shortcut-bindings.js";
import { openSettingsSurface } from "../../../../../features/settings/client/settings-door.js";
import { getViewModeSnapshot } from "../../integration/view-mode-store.js";

// 설정의 문(팔레트의 「설정 열기」와 같은 길) — 데스크톱은 가운데 모달이다. 폰에는 키보드 단축키가 없어
// 이 링크를 세우지 않는다.
function openShortcutSettings(): void {
  openSettingsSurface("shortcuts");
}
import { useT } from "../../i18n/index.js";

interface KeyboardShortcutsDialogProps {
  readonly onClose: () => void;
}

const KEYBOARD_SHORTCUTS_MODAL_ATTRIBUTE = "data-keyboard-shortcuts-open";

export function isKeyboardShortcutsModalOpen(): boolean {
  return document.body.getAttribute(KEYBOARD_SHORTCUTS_MODAL_ATTRIBUTE) === "true";
}

export function shouldHandleObjectiveRecordsKeyboardShortcut(): boolean {
  return !isKeyboardShortcutsModalOpen();
}

export function KeyboardShortcutsDialog({ onClose }: KeyboardShortcutsDialogProps) {
  const t = useT();
  const layerId = usePopupLayerId();
  const overrides = useShortcutOverrides();
  const shortcutGroups = useMemo(
    () => buildShortcutGroups(t),
    // 재배정이 바뀌면 목록을 다시 짓는다 — overrides는 그 신호다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overrides, t],
  );
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previousModalState = document.body.getAttribute(KEYBOARD_SHORTCUTS_MODAL_ATTRIBUTE);
    document.body.setAttribute(KEYBOARD_SHORTCUTS_MODAL_ATTRIBUTE, "true");
    return () => {
      if (previousModalState === null) document.body.removeAttribute(KEYBOARD_SHORTCUTS_MODAL_ATTRIBUTE);
      else document.body.setAttribute(KEYBOARD_SHORTCUTS_MODAL_ATTRIBUTE, previousModalState);
    };
  }, []);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: dialogRef,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  usePopupFocus({
    open: true,
    layerId,
    containerRef: dialogRef,
    initialFocusRef: dialogRef,
    trapTab: true,
    restoreFocus: true,
  });

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="keyboard-shortcuts-scrim" role="presentation">
        <div
          ref={dialogRef}
          className="keyboard-shortcuts-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t("chrome.shortcuts.title")}
          tabIndex={-1}
        >
          <div className="keyboard-shortcuts-dialog-head"><strong>{t("chrome.shortcuts.title")}</strong><button type="button" onClick={onClose} aria-label={t("chrome.shortcuts.closeAria")}>✕</button></div>
          {getViewModeSnapshot().effective === "mobile" ? null : <p className="keyboard-shortcuts-dialog-foot">
            <button type="button" onClick={() => { onClose(); openShortcutSettings(); }}>{t("chrome.shortcuts.customize")}</button>
          </p>}
          {shortcutGroups.map((group) => <section key={group.title} className="keyboard-shortcuts-group"><h3>{group.title}</h3><dl>{group.entries.map((entry) => <div key={`${group.title}:${entry.description}`}><dt>{entry.combos.map((combo, index) => <span key={combo.join("+")}>{index > 0 ? t("chrome.shortcuts.or") : null}{combo.map((key, keyIndex) => <kbd key={`${keyIndex}:${key}`}>{key}</kbd>)}</span>)}</dt><dd>{entry.description}</dd></div>)}</dl></section>)}
        </div>
      </div>
    </PopupPortal>
  );
}
