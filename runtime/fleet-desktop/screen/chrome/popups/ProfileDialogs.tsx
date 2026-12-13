/**
 * Local session confirmation modals initiated from `MoreMenu`:
 * - `ProfileSwitchDialog`: confirms closing open tabs before switching between temporary and persistent profile.
 * - `ClearProfileDialog`: confirms erasing persistent profile storage across sessions.
 * - `ChromeImportDialog`: selects a local Google Chrome profile and imports cookies/history.
 */

import { useState, type ReactElement, type RefObject } from "react";

import type { ChromeBridgeClient, ChromeImportSources, ChromeSnapshot } from "../../../bridge/chrome.js";
import { EphemeralGlyph, GlobeGlyph, ProfileGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { DialogSheet } from "./DialogSheet.js";
import type { ViewportRect } from "./geometry.js";

export interface ProfileSwitchDialogProps {
  readonly state: ChromeSnapshot;
  readonly targetProfile: "default" | null;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

export function ProfileSwitchDialog({
  state,
  targetProfile,
  t,
  actions,
  pageRect,
  returnFocusTo,
  onClose,
}: ProfileSwitchDialogProps): ReactElement {
  const busy = state.busy;
  const persistent = targetProfile !== null;
  const openCount = state.chrome?.tabs.length ?? 0;

  return (
    <DialogSheet
      name="switch-profile"
      lang={state.lang}
      title={t(persistent ? "profile.switchToProfile" : "profile.switchToEphemeral")}
      body={t("profile.switchBody", { count: String(openCount) })}
      pageRect={pageRect}
      returnFocusRef={returnFocusTo}
      dismissOnEscape
      dismissEnabled={!busy}
      onDismiss={onClose}
      actions={
        <>
          <button className="fc-button" type="button" disabled={busy} onClick={onClose}>
            {t("import.cancel")}
          </button>
          <button
            className="fc-button is-primary"
            type="button"
            disabled={busy}
            onClick={() => {
              void actions.setProfile({ surface: state.surface, profile: targetProfile });
              onClose();
            }}
          >
            {t("profile.switchRun")}
          </button>
        </>
      }
    >
      <div className="fc-dialog-item">
        <span className="fc-dialog-glyph">
          {persistent ? <ProfileGlyph /> : <EphemeralGlyph />}
        </span>
        <span>
          <strong>{t(persistent ? "profile.persistent" : "profile.ephemeral")}</strong>
          <span className="fc-help">{t(persistent ? "profile.persistentHelp" : "profile.ephemeralHelp")}</span>
        </span>
      </div>
    </DialogSheet>
  );
}

export interface ClearProfileDialogProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

export function ClearProfileDialog({
  state,
  t,
  actions,
  pageRect,
  returnFocusTo,
  onClose,
}: ClearProfileDialogProps): ReactElement {
  const busy = state.busy;

  return (
    <DialogSheet
      name="clear-profile"
      lang={state.lang}
      title={t("profile.clearTitle")}
      body={t("profile.clearBody")}
      pageRect={pageRect}
      returnFocusRef={returnFocusTo}
      dismissOnEscape
      dismissEnabled={!busy}
      onDismiss={onClose}
      actions={
        <>
          <button className="fc-button" type="button" disabled={busy} onClick={onClose}>
            {t("import.cancel")}
          </button>
          <button
            className="fc-button is-danger"
            type="button"
            disabled={busy}
            onClick={() => {
              void actions.clearProfile({ surface: state.surface });
              onClose();
            }}
          >
            {t("profile.clearRun")}
          </button>
        </>
      }
    >
      <div className="fc-dialog-item">
        <span className="fc-dialog-glyph">
          <ProfileGlyph />
        </span>
        <span>
          <strong>{t("profile.persistent")}</strong>
          <span className="fc-help">{t("profile.clearScope")}</span>
        </span>
      </div>
    </DialogSheet>
  );
}

export interface ChromeImportDialogProps {
  readonly state: ChromeSnapshot;
  readonly sources: ChromeImportSources;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

export function ChromeImportDialog({
  state,
  sources,
  t,
  actions,
  pageRect,
  returnFocusTo,
  onClose,
}: ChromeImportDialogProps): ReactElement {
  const [selectedProfile, setSelectedProfile] = useState(() => sources.profiles[0]?.id ?? "");
  const [importing, setImporting] = useState(false);

  const effectiveProfile = sources.profiles.some((p) => p.id === selectedProfile)
    ? selectedProfile
    : (sources.profiles[0]?.id ?? "");

  const busy = state.busy || importing;
  const persistent = Boolean(state.chrome?.profile);

  const handleImport = (): void => {
    if (busy || !effectiveProfile) return;
    setImporting(true);
    void Promise.resolve(actions.importChromeProfile({ surface: state.surface, profileId: effectiveProfile }))
      .finally(() => {
        setImporting(false);
        onClose();
      });
  };

  return (
    <DialogSheet
      name="import-chrome"
      lang={state.lang}
      title={t("import.title")}
      body={t("import.body")}
      pageRect={pageRect}
      returnFocusRef={returnFocusTo}
      dismissOnEscape
      dismissEnabled={!busy}
      onDismiss={onClose}
      headerAction={
        <button
          className="fc-icon"
          type="button"
          disabled={busy}
          aria-label={t("close")}
          onClick={onClose}
        >
          ×
        </button>
      }
      actions={
        <>
          <button className="fc-button" type="button" disabled={busy} onClick={onClose}>
            {t("import.cancel")}
          </button>
          <button
            className="fc-button is-primary"
            type="button"
            disabled={busy || !effectiveProfile}
            onClick={handleImport}
          >
            {t(busy ? "import.busy" : "import.run")}
          </button>
        </>
      }
    >
      <label className="fc-dialog-row">
        <span className="fc-dialog-key">{t("import.source")}</span>
        <select
          className="fc-dialog-select"
          disabled={busy}
          aria-label="Google Chrome"
          value={effectiveProfile}
          onChange={(event) => setSelectedProfile(event.currentTarget.value)}
        >
          {sources.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {`${profile.name}${profile.account ? ` (${profile.account})` : ""}`}
            </option>
          ))}
        </select>
      </label>

      <div className="fc-dialog-item">
        <span className="fc-dialog-glyph">
          <GlobeGlyph />
        </span>
        <span>
          <strong>{t("import.cookies")}</strong>
          <span className="fc-help">{t("import.cookiesHelp")}</span>
        </span>
      </div>

      <div className="fc-dialog-item is-target">
        <span className="fc-dialog-glyph">
          {persistent ? <ProfileGlyph /> : <EphemeralGlyph />}
        </span>
        <span>
          <strong>{t(persistent ? "import.intoProfile" : "import.intoEphemeral")}</strong>
          <span className="fc-help">{t(persistent ? "import.intoProfileHelp" : "import.intoEphemeralHelp")}</span>
        </span>
      </div>
    </DialogSheet>
  );
}
