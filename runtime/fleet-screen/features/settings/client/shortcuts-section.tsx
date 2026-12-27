import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import { getOwnerWindow, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import type { CompanionPanelDescriptor } from "../../execution/shared/client-contract.js";

import { SettingsHelp } from "../../../core/client/src/chrome/components/settings-help.js";
import { formatCompanionShortcutLabel } from "../../companion/shared/shortcut-label.js";
import { setGlobalSettingsField } from "./global-settings-store.js";
import { SettingsToggle } from "./preferences-context.js";
import { Select } from "./select.js";
import { SettingsModalHeaderAction } from "./settings-door.js";
import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry-context.js";
import { usesAppleCommandKey } from "../../../core/client/src/runtime/keyboard-convention.js";
import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import {
  CORE_SHORTCUT_COMMANDS,
  chordFromKeyboardEvent,
  chordKeyLabels,
  chordLabel,
  chordsEquivalent,
  companionDefaultChord,
  companionShortcutCommandId,
  getShortcutOverrides,
  judgeRecordedChord,
  setShortcutRecording,
  useShortcutOverrides,
  withShortcutOverride,
  type ShortcutBindings,
  type ShortcutCommandGroup,
} from "../../../core/client/src/integration/shortcut-bindings.js";
import { usableCompanionShortcuts } from "../../../core/client/src/integration/shortcuts.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";

interface ShortcutRow {
  readonly commandId: string;
  readonly group: ShortcutCommandGroup;
  readonly title: string;
  readonly defaults: readonly string[];
}

interface RecordingSlot {
  readonly commandId: string;
  readonly index: number;
}

type RowNote =
  | { readonly kind: "saved" | "warn" | "reject"; readonly text: string }
  | { readonly kind: "conflict"; readonly text: string; readonly swap: () => void };

const COMPANION_SHORTCUT_PRESETS: readonly string[] = [
  "Alt+Shift+M",
  "Alt+Shift+C",
  "Alt+Shift+Space",
  "CommandOrControl+Shift+M",
  "CommandOrControl+Shift+Space",
];

function DesktopAdmiralShortcutGroup({ saving }: { readonly saving: boolean }) {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const companion = slots?.shell.companion ?? null;
  const shortcutSlot = companion?.shortcut ?? null;
  const shortcut = useSyncExternalStore(
    shortcutSlot ? shortcutSlot.subscribe : () => () => undefined,
    shortcutSlot ? shortcutSlot.get : () => null,
    shortcutSlot ? shortcutSlot.get : () => null,
  );
  if (!companion || !shortcut || !companion.setShortcut) return null;
  const presetOptions = !COMPANION_SHORTCUT_PRESETS.includes(shortcut.accelerator)
    ? [shortcut.accelerator, ...COMPANION_SHORTCUT_PRESETS]
    : COMPANION_SHORTCUT_PRESETS;
  return (
    <div className="global-settings-shortcut-group">
      <h3 className="global-settings-shortcut-group-title">{t("settings.shortcuts.groupDesktopAdmiral")}</h3>
      <div
        className="global-settings-row global-settings-shortcut-row"
        data-companion-shortcut-row=""
        data-settings-item="shortcut-desktop-companion"
      >
        <div className="global-settings-row-text">
          <p className="global-settings-resp-title">
            {t("settings.desktopCompanion.shortcutTitle")}
            <SettingsHelp title={t("settings.desktopCompanion.shortcutTitle")}>
              <p>{t("settings.desktopCompanion.shortcutHelp")}</p>
            </SettingsHelp>
          </p>
          {shortcut.enabled && shortcut.status === "conflict" ? (
            <p className="global-settings-help" role="alert">
              {t("settings.desktopCompanion.shortcutConflict")}
            </p>
          ) : null}
        </div>
        <div className="global-settings-shortcut-controls">
          <Select
            compact
            label={t("settings.desktopCompanion.shortcutTitle")}
            value={shortcut.accelerator}
            disabled={saving || !shortcut.enabled}
            options={presetOptions.map((accel) => ({
              value: accel,
              label: formatCompanionShortcutLabel(accel, usesAppleCommandKey()),
            }))}
            onChange={(nextAccelerator) => {
              companion.setShortcut?.({ accelerator: nextAccelerator });
            }}
          />
          <SettingsToggle
            checked={shortcut.enabled}
            busy={false}
            disabled={saving}
            ariaLabel={t("settings.desktopCompanion.shortcutTitle")}
            onChange={(next) => {
              companion.setShortcut?.({ enabled: next });
            }}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * 단축키 카드 — 명령마다 현재 조합이 버튼으로 서고, 누르면 다음 키 하나가 새 조합이 된다.
 * 저장값은 서버 general 설정의 `shortcuts`(테마·언어와 같은 「이 콘솔의 취향」)이며, 기본값과
 * 같은 명령은 담지 않는다. 켜고 끄는 스위치는 두지 않는다 — 모든 명령은 늘 어떤 조합을 갖는다.
 */
export function ShortcutsCard({ state, saving }: {
  readonly state: GlobalSettingsState | null;
  readonly saving: boolean;
}) {
  const t = useT();
  const locale = useConsoleLocale();
  const registry = useFeatureRegistry();
  const overrides = useShortcutOverrides();
  const [recording, setRecording] = useState<RecordingSlot | null>(null);
  const [notes, setNotes] = useState<Readonly<Record<string, RowNote>>>({});
  const sectionRef = useRef<HTMLElement | null>(null);
  const activeSlotRef = useRef<HTMLButtonElement | null>(null);

  const rows = useMemo((): readonly ShortcutRow[] => {
    const core = CORE_SHORTCUT_COMMANDS.map((command): ShortcutRow => ({
      commandId: command.id,
      group: command.group,
      title: t(command.descriptionKey),
      defaults: command.defaults,
    }));
    // companion 패널은 플러그인이 선언한다 — 지금 활성인 목표과 무관하게 선언된 전부를 세운다.
    // 같은 패널 id가 여러 목표 종류에 실려도 한 행이다(같은 명령 id로 저장된다).
    const seen = new Set<string>();
    const companions: ShortcutRow[] = [];
    for (const kind of registry.objectiveRecordKinds) {
      for (const companion of usableCompanionShortcuts(kind.companions ?? []) as readonly CompanionPanelDescriptor[]) {
        if (!companion.shortcut) continue;
        const commandId = companionShortcutCommandId(kind.pluginId, companion.id);
        if (seen.has(commandId)) continue;
        seen.add(commandId);
        companions.push({
          commandId,
          group: "companion",
          title: t("shortcuts.objectiveRecords.toggleCompanion", { title: resolveLocalizedText(companion.title, locale) }),
          defaults: [companionDefaultChord(companion.shortcut.code)],
        });
      }
    }
    return [...core, ...companions];
  }, [locale, registry.objectiveRecordKinds, t]);

  const rowById = useMemo(() => new Map(rows.map((row) => [row.commandId, row])), [rows]);
  const chordsOf = (row: ShortcutRow, bindings: ShortcutBindings = overrides) => {
    const custom = bindings[row.commandId];
    return custom !== undefined && custom.length === row.defaults.length ? custom : row.defaults;
  };
  const isCustom = (row: ShortcutRow) => chordsOf(row).some((chord, index) => chord !== row.defaults[index]);
  const anyCustom = rows.some(isCustom);

  // 등록부는 설정 스토어가 몬다 — 낙관 반영과 실패 되돌림이 한 곳(setSnapshot)에서 일어난다.
  const persist = (next: ShortcutBindings) => {
    void setGlobalSettingsField("shortcuts", next);
  };

  const setNote = (commandId: string, note: RowNote | null) => {
    setNotes((current) => {
      const { [commandId]: _dropped, ...rest } = current;
      return note === null ? rest : { ...rest, [commandId]: note };
    });
  };

  const assign = (row: ShortcutRow, index: number, chord: string, bindings: ShortcutBindings = overrides): ShortcutBindings => {
    const chords = chordsOf(row, bindings).map((current, at) => (at === index ? chord : current));
    return withShortcutOverride(bindings, row.commandId, chords, row.defaults);
  };

  const stopRecording = useCallback(() => {
    setShortcutRecording(false);
    setRecording(null);
  }, []);

  // 녹화 중인 단축키 슬롯을 현재 모달(`SettingsModal` 등)의 자식 층으로 올려 Esc·바깥 클릭이 모달을 닫지 않고 녹화만 멈추게 한다.
  usePopupDismiss({
    open: recording !== null,
    surfaceRef: activeSlotRef,
    outsidePolicy: "topmost",
    dismissOnEscape: true,
    dismissOnOutsidePointer: true,
    onDismiss: stopRecording,
  });

  useEffect(() => {
    if (recording === null) return;
    setShortcutRecording(true);
    const slot = recording;
    const row = rowById.get(slot.commandId);
    if (!row) { stopRecording(); return; }
    const ownerWin = getOwnerWindow(sectionRef.current) ?? window;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === "Escape" || event.key === "Escape") { stopRecording(); return; }
      const chord = chordFromKeyboardEvent(event);
      if (chord === null) return;
      const verdict = judgeRecordedChord(chord);
      if (verdict.kind === "reject") {
        setNote(row.commandId, { kind: "reject", text: t(verdict.reason === "blocked" ? "settings.shortcuts.rejectBlocked" : verdict.reason === "reserved" ? "settings.shortcuts.rejectReserved" : "settings.shortcuts.rejectNoModifier", { chord: chordLabel(chord) }) });
        return;
      }
      // 같은 명령의 다른 자리(새 세션의 대안 조합)와 겹치면 두 문이 하나가 된다 — 거부.
      if (chordsOf(row).some((current, at) => at !== slot.index && chordsEquivalent(current, chord))) {
        setNote(row.commandId, { kind: "reject", text: t("settings.shortcuts.rejectSameCommand", { chord: chordLabel(chord) }) });
        return;
      }
      const other = rows.find((candidate) => candidate.commandId !== row.commandId && chordsOf(candidate).some((current) => chordsEquivalent(current, chord)));
      stopRecording();
      if (other) {
        // 충돌은 막되 길을 남긴다 — 두 명령의 조합을 서로 바꾸면 어느 쪽도 조합을 잃지 않는다.
        setNote(row.commandId, {
          kind: "conflict",
          text: t("settings.shortcuts.conflict", { chord: chordLabel(chord), other: other.title }),
          // 안내를 띄워 둔 채 다른 조합을 바꾸거나 설정이 다시 실릴 수 있다 — 클릭 시점의 등록부에서
          // 지금 그 조합을 쥔 명령을 다시 찾아야 그 사이의 변경이 덮이거나 제3의 명령과 겹치지 않는다.
          swap: () => {
            const live = getShortcutOverrides();
            const previousChord = chordsOf(row, live)[slot.index] ?? chord;
            const holder = rows.find((candidate) => candidate.commandId !== row.commandId && chordsOf(candidate, live).some((current) => chordsEquivalent(current, chord)));
            if (!holder) {
              persist(assign(row, slot.index, chord, live));
              setNote(row.commandId, { kind: "saved", text: t("settings.shortcuts.saved", { chord: chordLabel(chord) }) });
              return;
            }
            const holderIndex = chordsOf(holder, live).findIndex((current) => chordsEquivalent(current, chord));
            persist(assign(holder, holderIndex, previousChord, assign(row, slot.index, chord, live)));
            setNote(row.commandId, { kind: "saved", text: t("settings.shortcuts.swapped", { chord: chordLabel(chord), other: holder.title, otherChord: chordLabel(previousChord) }) });
          },
        });
        return;
      }
      persist(assign(row, slot.index, chord));
      setNote(row.commandId, verdict.warning === null
        ? { kind: "saved", text: t("settings.shortcuts.saved", { chord: chordLabel(chord) }) }
        : { kind: "warn", text: t(verdict.warning === "ime" ? "settings.shortcuts.warnIme" : "settings.shortcuts.warnSpotlight", { chord: chordLabel(chord) }) });
    };
    ownerWin.addEventListener("keydown", onKeyDown, true);
    return () => {
      ownerWin.removeEventListener("keydown", onKeyDown, true);
      setShortcutRecording(false);
    };
    // rows/overrides는 기록 중 바뀌지 않는다 — 기록이 끝나야 저장이 나간다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, stopRecording]);

  const groups: readonly { readonly group: ShortcutCommandGroup; readonly title: string }[] = [
    { group: "console", title: t("settings.shortcuts.groupConsole") },
    { group: "companion", title: t("settings.shortcuts.groupCompanion") },
  ];
  const disabled = saving || state === null;
  const setModalHeaderAction = useContext(SettingsModalHeaderAction);
  const resetAllLabel = t("settings.shortcuts.resetAll");
  const handleResetAll = useCallback(() => {
    void setGlobalSettingsField("shortcuts", {});
    setNotes({});
  }, []);

  // 설정 모달 안에서는 모달 헤더가 이미 「단축키 ?」 제목을 보여주므로 본문 중복 제목을 걷고
  // 「모두 기본값으로」 액션만 비스크롤 모달 헤더 우측 슬롯에 투영한다.
  useLayoutEffect(() => {
    if (!setModalHeaderAction) return;
    setModalHeaderAction(
      <button
        type="button"
        className="fc-settings-reset settings-modal-reset-all"
        disabled={disabled || !anyCustom}
        onClick={handleResetAll}
      >
        {resetAllLabel}
      </button>,
    );
    return () => setModalHeaderAction(null);
  }, [setModalHeaderAction, disabled, anyCustom, handleResetAll, resetAllLabel]);

  return (
    <section ref={sectionRef} className="global-settings-card" data-settings-item="shortcuts-root" aria-label={t("settings.shortcuts.title")}>
      {setModalHeaderAction ? null : (
        <h2 className="global-settings-card-title">
          {t("settings.shortcuts.title")}
          <SettingsHelp title={t("settings.shortcuts.title")}>{t("settings.shortcuts.help")}</SettingsHelp>
          <span className="global-settings-card-title-spacer" />
          <button
            type="button"
            className="fc-settings-reset"
            disabled={disabled || !anyCustom}
            onClick={handleResetAll}
          >
            {resetAllLabel}
          </button>
        </h2>
      )}
      <div className="global-settings-shortcut-groups">
        <DesktopAdmiralShortcutGroup saving={saving} />
        {groups.map(({ group, title }) => {
          const groupRows = rows.filter((row) => row.group === group);
          if (groupRows.length === 0) return null;
          return (
            <div key={group} className="global-settings-shortcut-group">
              <h3 className="global-settings-shortcut-group-title">{title}</h3>
              {groupRows.map((row) => {
                const chords = chordsOf(row);
                const custom = isCustom(row);
                const note = notes[row.commandId];
                return (
                  <div key={row.commandId} className="global-settings-row global-settings-shortcut-row" data-settings-item={`shortcut-${row.commandId}`}>
                    <div className="global-settings-row-text">
                      <p className="global-settings-resp-title">{row.title}</p>
                      {note ? (
                        <p className={`global-settings-shortcut-note is-${note.kind}`} role="status">
                          {note.text}
                          {note.kind === "conflict" ? (
                            <button type="button" className="fc-settings-reset" onClick={note.swap}>{t("settings.shortcuts.swap")}</button>
                          ) : null}
                        </p>
                      ) : null}
                    </div>
                    <div className="global-settings-shortcut-controls">
                      {chords.map((chord, index) => {
                        const active = recording?.commandId === row.commandId && recording.index === index;
                        return (
                          <span key={`${row.commandId}:${index}`} className="global-settings-shortcut-slot">
                            {index > 0 ? <span className="global-settings-shortcut-or">{t("chrome.shortcuts.or")}</span> : null}
                            <button
                              ref={active ? activeSlotRef : undefined}
                              type="button"
                              data-shortcut-slot={`${row.commandId}:${index}`}
                              className={`global-settings-shortcut-chord${active ? " is-recording" : ""}${custom && chord !== row.defaults[index] ? " is-custom" : ""}`}
                              disabled={disabled}
                              aria-label={active ? t("settings.shortcuts.recording") : t("settings.shortcuts.chordAria", { title: row.title, chord: chordLabel(chord) })}
                              onClick={() => {
                                if (active) { stopRecording(); return; }
                                setNote(row.commandId, null);
                                setRecording({ commandId: row.commandId, index });
                              }}
                            >
                              {active
                                ? <span className="global-settings-shortcut-prompt">{t("settings.shortcuts.pressKeys")}</span>
                                : chordKeyLabels(chord).map((key, keyIndex) => <kbd key={`${keyIndex}:${key}`}>{key}</kbd>)}
                            </button>
                          </span>
                        );
                      })}
                      {custom ? (
                        <button
                          type="button"
                          className="fc-settings-reset"
                          disabled={disabled}
                          aria-label={t("settings.shortcuts.resetRowAria", { title: row.title })}
                          onClick={() => {
                            const { [row.commandId]: _dropped, ...rest } = overrides;
                            persist(rest);
                            setNote(row.commandId, null);
                          }}
                        >
                          {t("settings.slider.reset")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
