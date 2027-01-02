import { useEffect, useState, useSyncExternalStore } from "react";

import { PlayCard } from "../../surfaces/acts/play-card.js";
import { KitButton, KitSeg } from "../../surfaces/kit/world-kit.js";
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

  if (isMelting) {
    return <PlayCard locale={locale === "en" ? "en" : "ko"} icon="snow" name={t(SNOWMAN_TEXT.title)} line={t(SNOWMAN_TEXT.meltingBanner)} onClose={onClose} />;
  }
  const options = <T extends string>(list: readonly { readonly id: T; readonly label: SnowmanLocalizedText }[]) => list.map((item) => ({ value: item.id, label: t(item.label) }));
  return (
    <PlayCard locale={locale === "en" ? "en" : "ko"} icon="snow" name={t(SNOWMAN_TEXT.title)} line={t(SNOWMAN_TEXT.subtitle)} onClose={onClose}>
      <div className="twk-acts-set">
        <b>{t(SNOWMAN_TEXT.sectionScarf)}</b>
        <div className="twk-fx" role="radiogroup" aria-label={t(SNOWMAN_TEXT.sectionScarf)}>
          {SCARF_OPTIONS.map((opt) => (
            <button key={opt.id} type="button" role="radio" aria-checked={runtimeState.decoration.scarf === opt.id} className="twk-acts-swatch" aria-label={t(opt.label)} title={t(opt.label)}
              style={{ backgroundColor: `#${opt.hex.toString(16).padStart(6, "0")}` }}
              onClick={() => {
                updateSnowmanStyle({ scarf: opt.id });
                onPlaySfx?.("select");
                onDecorated?.(opt.hex);
              }} />
          ))}
        </div>
      </div>
      <div className="twk-acts-set">
        <b>{t(SNOWMAN_TEXT.sectionHat)}</b>
        <KitSeg value={runtimeState.decoration.hat} options={options(HAT_OPTIONS)} label={t(SNOWMAN_TEXT.sectionHat)}
          onChange={(hat) => { updateSnowmanStyle({ hat }); onPlaySfx?.("select"); onDecorated?.(); }} />
      </div>
      <div className="twk-acts-set">
        <b>{t(SNOWMAN_TEXT.sectionNose)}</b>
        <KitSeg value={runtimeState.decoration.nose} options={options(NOSE_OPTIONS)} label={t(SNOWMAN_TEXT.sectionNose)}
          onChange={(nose) => { updateSnowmanStyle({ nose }); onPlaySfx?.("select"); }} />
      </div>
      <div className="twk-acts-set">
        <b>{t(SNOWMAN_TEXT.sectionArms)}</b>
        <KitSeg value={runtimeState.decoration.arms} options={options(ARM_OPTIONS)} label={t(SNOWMAN_TEXT.sectionArms)}
          onChange={(arms) => { updateSnowmanStyle({ arms }); onPlaySfx?.("select"); }} />
      </div>
      <div className="twk-acts-set">
        <b>{t(SNOWMAN_TEXT.sectionShells)}</b>
        <KitSeg value={activeSlot} label={t(SNOWMAN_TEXT.sectionShells)} onChange={setActiveSlot}
          options={SHELL_SLOT_OPTIONS.map((slot) => ({ value: slot.id, label: t(slot.label), count: runtimeState.decoration.shells[slot.id] ? "✓" : undefined }))} />
      </div>
      {ownedShells.length === 0 ? <p className="twk-sub twk-acts-pad">{t(SNOWMAN_TEXT.shellEmptyHint)}</p> : (
        <div className="twk-acts-wrap">
          {ownedShells.map((shell) => (
            <KitButton key={shell.id} size="sm" tone="soft" on={currentSlotShellId === shell.id} aria-pressed={currentSlotShellId === shell.id} disabled={busyShellId !== null}
              onClick={() => { void handleAttachShell(shell.id); }}>{t(shell.label)} {shell.count}</KitButton>
          ))}
          {currentSlotShellId ? <KitButton size="sm" icon="close" onClick={handleClearSlot}>{t(SNOWMAN_TEXT.clearSlot)}</KitButton> : null}
        </div>
      )}
      {builtCount > 0 ? <p className="twk-sub twk-acts-pad">{t(SNOWMAN_TEXT.builtCountLabel(builtCount))}</p> : null}
    </PlayCard>
  );
}
