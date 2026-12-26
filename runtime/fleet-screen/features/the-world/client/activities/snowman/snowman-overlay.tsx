import { useEffect, useState, useSyncExternalStore } from "react";

import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  ARM_OPTIONS,
  describeSnowmanShell,
  getSnowmanRuntimeState,
  HAT_OPTIONS,
  listOwnedSnowmanShells,
  NOSE_OPTIONS,
  pickSnowmanText,
  SCARF_OPTIONS,
  setSnowmanShellSlot,
  SHELL_SLOT_OPTIONS,
  SNOWMAN_BUILT_RECORD_ID,
  SNOWMAN_TEXT,
  subscribeSnowmanState,
  updateSnowmanStyle,
  type SnowmanLocalizedText,
  type SnowmanShellSlot,
} from "./snowman-logic.js";
import "./snowman.css";

export interface SnowmanOverlayStorage {
  readonly items: Readonly<Record<string, number>>;
  readonly records: Readonly<Record<string, number>>;
  mutate(mutation: {
    readonly itemDeltas?: readonly { readonly id: string; readonly delta: number }[] | undefined;
    readonly recordOps?: readonly { readonly id: string; readonly mode: "set" | "max" | "add"; readonly value: number }[] | undefined;
  }): Promise<{ readonly applied: boolean; readonly reason?: string | undefined }>;
}

export interface SnowmanOverlayProps {
  readonly locale: string | undefined;
  readonly storage: SnowmanOverlayStorage;
  readonly onClose: () => void;
  readonly onDecorated?: (colorHex?: number) => void;
  readonly onPlaySfx?: (kind: "select" | "chime" | "sparkle" | "pop") => void;
  readonly onToast?: (text: SnowmanLocalizedText) => void;
}

export function SnowmanOverlay({
  locale,
  storage,
  onClose,
  onDecorated,
  onPlaySfx,
  onToast,
}: SnowmanOverlayProps) {
  const runtimeState = useSyncExternalStore(
    subscribeSnowmanState,
    getSnowmanRuntimeState,
    getSnowmanRuntimeState,
  );
  const [activeSlot, setActiveSlot] = useState<SnowmanShellSlot>("buttons");
  const [busyShellId, setBusyShellId] = useState<string | null>(null);

  const t = (text: SnowmanLocalizedText) => pickSnowmanText(text, locale);
  const ownedShells = listOwnedSnowmanShells(storage.items);
  const builtCount = storage.records[SNOWMAN_BUILT_RECORD_ID] ?? 0;
  const isMelting = runtimeState.phase === "melting";
  const currentSlotShellId = runtimeState.decoration.shells[activeSlot] ?? null;

  useEffect(() => {
    if (runtimeState.phase === "none") {
      onClose();
    }
  }, [runtimeState.phase, onClose]);

  const handleAttachShell = async (shellId: string) => {
    if (isMelting || busyShellId) return;
    if (currentSlotShellId === shellId) return;

    const shellInfo = describeSnowmanShell(shellId, storage.items[shellId] ?? 0);
    if (!shellInfo || shellInfo.count < 1) {
      onToast?.(SNOWMAN_TEXT.shellInsufficientToast);
      return;
    }

    setBusyShellId(shellId);
    try {
      const result = await storage.mutate({
        itemDeltas: [{ id: shellId, delta: -1 }],
        recordOps: [{ id: `snowman:decor:${activeSlot}`, mode: "add", value: 1 }],
      });
      if (!result.applied) {
        onToast?.(SNOWMAN_TEXT.shellInsufficientToast);
        return;
      }
      setSnowmanShellSlot(activeSlot, shellId);
      onDecorated?.(shellInfo.colorHex);
      const slotOpt = SHELL_SLOT_OPTIONS.find((s) => s.id === activeSlot)!;
      onToast?.(
        SNOWMAN_TEXT.shellAttachedToast(
          pickSnowmanText(shellInfo.label, locale),
          pickSnowmanText(slotOpt.label, locale),
        ),
      );
    } finally {
      setBusyShellId(null);
    }
  };

  const handleClearSlot = () => {
    if (isMelting || !currentSlotShellId) return;
    setSnowmanShellSlot(activeSlot, null);
    onPlaySfx?.("select");
    onToast?.(SNOWMAN_TEXT.shellRemovedToast);
  };

  return (
    <aside
      className="the-world-snowman-panel"
      role="dialog"
      aria-label={t(SNOWMAN_TEXT.title)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="the-world-crest" />
      <header className="the-world-snowman-header">
        <div className="the-world-snowman-title-wrap">
          <WorldIcon name="snow" size={16} tone="cerulean" />
          <div className="the-world-snowman-heading">
            <h3 className="the-world-snowman-title">{t(SNOWMAN_TEXT.title)}</h3>
            {builtCount > 0 && (
              <span className="the-world-snowman-meta">
                {t(SNOWMAN_TEXT.builtCountLabel(builtCount))}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="the-world-snowman-close"
          onClick={onClose}
          aria-label={t(SNOWMAN_TEXT.close)}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </header>

      <p className="the-world-snowman-subtitle">{t(SNOWMAN_TEXT.subtitle)}</p>

      {isMelting && (
        <div className="the-world-snowman-melting-banner" role="status">
          <WorldIcon name="sun" size={14} tone="amber" />
          <span>{t(SNOWMAN_TEXT.meltingBanner)}</span>
        </div>
      )}

      <div className="the-world-snowman-body">
        <section className="the-world-snowman-section">
          <div className="the-world-snowman-section-label">{t(SNOWMAN_TEXT.sectionScarf)}</div>
          <div className="the-world-snowman-chip-row">
            {SCARF_OPTIONS.map((opt) => {
              const selected = runtimeState.decoration.scarf === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isMelting}
                  className={`the-world-snowman-chip${selected ? " is-selected" : ""}`}
                  onClick={() => {
                    updateSnowmanStyle({ scarf: opt.id });
                    onPlaySfx?.("select");
                    onDecorated?.(opt.hex);
                  }}
                >
                  <span
                    className="the-world-snowman-swatch"
                    style={{ backgroundColor: `#${opt.hex.toString(16).padStart(6, "0")}` }}
                    aria-hidden="true"
                  />
                  <span>{t(opt.label)}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="the-world-snowman-section">
          <div className="the-world-snowman-section-label">{t(SNOWMAN_TEXT.sectionHat)}</div>
          <div className="the-world-snowman-chip-row">
            {HAT_OPTIONS.map((opt) => {
              const selected = runtimeState.decoration.hat === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isMelting}
                  className={`the-world-snowman-chip${selected ? " is-selected" : ""}`}
                  onClick={() => {
                    updateSnowmanStyle({ hat: opt.id });
                    onPlaySfx?.("select");
                    onDecorated?.();
                  }}
                >
                  {t(opt.label)}
                </button>
              );
            })}
          </div>
        </section>

        <div className="the-world-snowman-split">
          <section className="the-world-snowman-section">
            <div className="the-world-snowman-section-label">{t(SNOWMAN_TEXT.sectionNose)}</div>
            <div className="the-world-snowman-chip-row">
              {NOSE_OPTIONS.map((opt) => {
                const selected = runtimeState.decoration.nose === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isMelting}
                    className={`the-world-snowman-chip${selected ? " is-selected" : ""}`}
                    onClick={() => {
                      updateSnowmanStyle({ nose: opt.id });
                      onPlaySfx?.("select");
                    }}
                  >
                    {t(opt.label)}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="the-world-snowman-section">
            <div className="the-world-snowman-section-label">{t(SNOWMAN_TEXT.sectionArms)}</div>
            <div className="the-world-snowman-chip-row">
              {ARM_OPTIONS.map((opt) => {
                const selected = runtimeState.decoration.arms === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isMelting}
                    className={`the-world-snowman-chip${selected ? " is-selected" : ""}`}
                    onClick={() => {
                      updateSnowmanStyle({ arms: opt.id });
                      onPlaySfx?.("select");
                    }}
                  >
                    {t(opt.label)}
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <section className="the-world-snowman-section the-world-snowman-shells">
          <div className="the-world-snowman-section-head">
            <span className="the-world-snowman-section-label">
              <WorldIcon name="sparkle" size={13} tone="amber" />
              {t(SNOWMAN_TEXT.sectionShells)}
            </span>
            {currentSlotShellId && !isMelting && (
              <button
                type="button"
                className="the-world-snowman-link-btn"
                onClick={handleClearSlot}
              >
                {t(SNOWMAN_TEXT.clearSlot)}
              </button>
            )}
          </div>

          <div className="the-world-snowman-slot-tabs" role="tablist">
            {SHELL_SLOT_OPTIONS.map((slot) => {
              const attachedId = runtimeState.decoration.shells[slot.id];
              const isSelected = activeSlot === slot.id;
              return (
                <button
                  key={slot.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`the-world-snowman-slot-tab${isSelected ? " is-selected" : ""}`}
                  onClick={() => setActiveSlot(slot.id)}
                >
                  <span>{t(slot.label)}</span>
                  {attachedId && <span className="the-world-snowman-slot-dot" aria-hidden="true" />}
                </button>
              );
            })}
          </div>

          {ownedShells.length === 0 ? (
            <p className="the-world-snowman-empty">{t(SNOWMAN_TEXT.shellEmptyHint)}</p>
          ) : (
            <div className="the-world-snowman-shell-grid">
              {ownedShells.map((shell) => {
                const isEquipped = currentSlotShellId === shell.id;
                return (
                  <button
                    key={shell.id}
                    type="button"
                    disabled={isMelting || busyShellId !== null}
                    className={`the-world-snowman-shell-item${isEquipped ? " is-selected" : ""}`}
                    onClick={() => {
                      void handleAttachShell(shell.id);
                    }}
                  >
                    <span className="the-world-snowman-shell-name">{t(shell.label)}</span>
                    <span className="the-world-snowman-shell-count">×{shell.count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
