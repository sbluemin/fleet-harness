import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { ExperimentalBadge, SettingsCard, SettingsRow, SettingsToggle } from "./preferences-context.js";
import {
  takeDesktopCompanionRowHighlight,
  takeTheWorldRowHighlight,
  useDesktopCompanionRowHighlight,
  useTheWorldRowHighlight,
} from "./taskforce-highlight.js";
import type { ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";

import { ComputerUseRow } from "./computer-use-row.js";
import { setGlobalSettingsField } from "./global-settings-store.js";
import { Select } from "./mobile-host.js";
import "./settings-mobile.css";
import { CommandBoardGlyph } from "../../workspace/client/components/command-board-glyph.js";
import { MobileIcon } from "../../../core/client/src/chrome/mobile/mobile-icons.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { SettingsHelp } from "../../../core/client/src/chrome/components/settings-help.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import { usesAppleCommandKey } from "../../../core/client/src/runtime/keyboard-convention.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import type { DesktopCompanionControls } from "../../../slots/index.js";

export function ExperimentsSection({ state, saving }: { readonly state: GlobalSettingsState; readonly saving: boolean }) {
  // The phone reads the same experiments through group rows and sheets (S-48): no boxed effort
  // selector, no help chips, no desktop toggle.
  if (useViewMode().effective === "mobile") return <MobileExperiments state={state} saving={saving} />;
  return <DesktopExperiments state={state} saving={saving} />;
}

/**
 * 소개 카드의 링크가 가리킨 행의 반짝임 — 요청 토큰이 서면 두 번(1.2초 × 2) 반짝이고 그친다.
 * 토큰은 꺼내 쓰면 지워지므로, 같은 요청이 다시 그려질 때 되살아나지 않는다.
 */
const EXPERIMENT_FLASH_MS = 2600;

function useExperimentRowFlash(useToken: () => number, takeToken: () => number): boolean {
  const highlight = useToken();
  const [flash, setFlash] = useState(false);
  // rAF와 타이머는 ref에 둔다 — 토큰 소비가 일으키는 highlight=0 재실행에서는
  // 아무것도 정리하지 않아야 펄스가 시작되고, 새 요청이나 언마운트 때만 지운다.
  const rafRef = useRef(0);
  const timerRef = useRef(0);
  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current);
    window.clearTimeout(timerRef.current);
  }, []);
  useEffect(() => {
    if (highlight === 0) return;
    takeToken();
    cancelAnimationFrame(rafRef.current);
    window.clearTimeout(timerRef.current);
    // 새 요청이 겹치면 클래스를 뗐다 붙여 애니메이션을 처음부터 다시 돌린다.
    setFlash(false);
    rafRef.current = requestAnimationFrame(() => {
      setFlash(true);
      timerRef.current = window.setTimeout(() => setFlash(false), EXPERIMENT_FLASH_MS);
    });
  }, [highlight, takeToken]);
  return flash;
}

const COMPANION_SHORTCUT_PRESETS: readonly string[] = [
  "Alt+Shift+M",
  "Alt+Shift+C",
  "Alt+Shift+Space",
  "CommandOrControl+Shift+M",
  "CommandOrControl+Shift+Space",
];

function formatCompanionShortcutLabel(accelerator: string): string {
  if (!usesAppleCommandKey()) return accelerator.replace(/CommandOrControl/g, "Ctrl");
  return accelerator
    .replace(/CommandOrControl/g, "⌘")
    .replace(/Command/g, "⌘")
    .replace(/Alt/g, "⌥")
    .replace(/Shift/g, "⇧")
    .replace(/Control/g, "⌃");
}

function DesktopCompanionRow({
  companion,
  theWorldEnabled,
  saving,
  onEnableWithTheWorld,
  onTargetActiveChange,
}: {
  readonly companion: DesktopCompanionControls;
  readonly theWorldEnabled: boolean;
  readonly saving: boolean;
  readonly onEnableWithTheWorld?: () => void;
  readonly onTargetActiveChange?: (active: boolean) => void;
}) {
  const t = useT();
  const locale = useConsoleLocale();
  const enabled = useSyncExternalStore(companion.enabled.subscribe, companion.enabled.get, companion.enabled.get);
  const shortcutSlot = companion.shortcut ?? null;
  const shortcut = useSyncExternalStore(
    shortcutSlot ? shortcutSlot.subscribe : () => () => undefined,
    shortcutSlot ? shortcutSlot.get : () => null,
    shortcutSlot ? shortcutSlot.get : () => null,
  );
  const locked = !theWorldEnabled;
  const checked = theWorldEnabled && enabled;
  const desktopCompanionTarget = useExperimentRowFlash(useDesktopCompanionRowHighlight, takeDesktopCompanionRowHighlight);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    onTargetActiveChange?.(desktopCompanionTarget);
  }, [desktopCompanionTarget, onTargetActiveChange]);
  useEffect(() => {
    if (!desktopCompanionTarget) return;
    rowRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [desktopCompanionTarget]);
  const presetOptions = shortcut && !COMPANION_SHORTCUT_PRESETS.includes(shortcut.accelerator)
    ? [shortcut.accelerator, ...COMPANION_SHORTCUT_PRESETS]
    : COMPANION_SHORTCUT_PRESETS;
  return (
    <>
      <div
        ref={rowRef}
        className={`global-settings-row experiments-row experiments-sub-row${locked ? " is-disabled" : ""}${desktopCompanionTarget ? " is-experiment-target" : ""}`}
        data-companion-sub-row=""
        data-settings-item="experiments-desktop-companion"
      >
        <div className="global-settings-row-text">
          <p className="global-settings-resp-title">
            {t("settings.desktopCompanion.title")}
            <SettingsHelp title={t("settings.desktopCompanion.title")}>
              <p>{t("settings.desktopCompanion.help")}</p>
            </SettingsHelp>
          </p>
          {locked ? (
            <p className="global-settings-help" role="status">
              {t("settings.desktopCompanion.requiresTheWorld")}
            </p>
          ) : null}
        </div>
        <div className="experiments-row-controls" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {locked && onEnableWithTheWorld ? (
            <button
              type="button"
              className="settings-password-add"
              data-companion-enable-with-world=""
              disabled={saving}
              onClick={onEnableWithTheWorld}
            >
              {locale === "ko" ? "더 월드와 함께 켜기" : "Turn on with The World"}
            </button>
          ) : null}
          <SettingsToggle
            checked={checked}
            busy={false}
            disabled={saving || locked}
            ariaLabel={t("settings.desktopCompanion.title")}
            onChange={(next) => {
              if (!theWorldEnabled) return;
              companion.setEnabled(next);
            }}
          />
        </div>
      </div>
      {checked && shortcut && companion.setShortcut ? (
        <div className="global-settings-row experiments-row experiments-sub-row" data-companion-shortcut-row="">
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
          <div className="experiments-row-controls" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Select
              compact
              label={t("settings.desktopCompanion.shortcutTitle")}
              value={shortcut.accelerator}
              disabled={saving || !shortcut.enabled}
              options={presetOptions.map((accel) => ({
                value: accel,
                label: formatCompanionShortcutLabel(accel),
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
      ) : null}
    </>
  );
}

function DesktopExperiments({ state, saving }: { readonly state: GlobalSettingsState; readonly saving: boolean }) {
  const t = useT();
  const experiments = state.experiments;
  const slots = useOptionalScreenSlots();
  const activeServer = useOptionalActiveServerStore();
  const companion = slots?.shell.companion ?? null;
  const homeConnectionId = slots?.connections.home?.id ?? null;
  const isHomeServer = homeConnectionId === null || activeServer === null || activeServer.id === homeConnectionId;
  const save = (next: ConsoleExperimentSettings) => void setGlobalSettingsField("experiments", next);
  const theWorldTarget = useExperimentRowFlash(useTheWorldRowHighlight, takeTheWorldRowHighlight);
  const [companionTargetActive, setCompanionTargetActive] = useState(false);
  const highlightTheWorld = theWorldTarget || (!experiments.theWorld && companionTargetActive);

  return (
    <>
    <section className="global-settings-card" data-saving={saving || undefined} aria-label={t("settings.experiments.aiCard")}>
      <h3 className="global-settings-card-title">
        {t("settings.experiments.aiCard")}
        <ExperimentalBadge>{t("common.experimental")}</ExperimentalBadge>
      </h3>
      <ComputerUseRow enabled={experiments.computerUse} saving={saving} onChange={(computerUse) => save({ ...experiments, computerUse })} remotePreview={experiments.computerUseRemotePreview} onRemotePreviewChange={(computerUseRemotePreview) => save({ ...experiments, computerUseRemotePreview })} />
      <div className="global-settings-row experiments-row" data-settings-item="experiments-command-board">
        <div className="global-settings-row-text">
          <p className="global-settings-resp-title">
            {t("settings.commandBoard.title")}
            <SettingsHelp title={t("settings.commandBoard.title")}><p>{t("settings.commandBoard.help")}</p></SettingsHelp>
          </p>
        </div>
        <div className="experiments-row-controls">
          <SettingsToggle
            checked={experiments.commandBoard}
            busy={saving}
            disabled={saving}
            ariaLabel={t("settings.commandBoard.title")}
            onChange={(next) => save({ ...experiments, commandBoard: next })}
          />
        </div>
      </div>
      <div className={`global-settings-row experiments-row${highlightTheWorld ? " is-experiment-target" : ""}`} data-the-world-row="" data-settings-item="experiments-the-world">
        <div className="global-settings-row-text">
          <p className="global-settings-resp-title">
            {t("settings.theWorld.title")}
            <SettingsHelp title={t("settings.theWorld.title")}><p>{t("settings.theWorld.help")}</p></SettingsHelp>
          </p>
        </div>
        <div className="experiments-row-controls">
          <SettingsToggle
            checked={experiments.theWorld}
            busy={saving}
            disabled={saving}
            ariaLabel={t("settings.theWorld.title")}
            onChange={(next) => {
              save({ ...experiments, theWorld: next });
              if (!next && isHomeServer && companion?.enabled.get()) {
                companion.setEnabled(false);
              }
            }}
          />
        </div>
      </div>
      {companion ? (
        <DesktopCompanionRow
          companion={companion}
          theWorldEnabled={experiments.theWorld}
          saving={saving}
          onEnableWithTheWorld={() => {
            void (async () => {
              const ok = await setGlobalSettingsField("experiments", { ...experiments, theWorld: true });
              if (!ok) return;
              companion.setEnabled(true);
            })();
          }}
          onTargetActiveChange={setCompanionTargetActive}
        />
      ) : null}
    </section>
    </>
  );
}

const saveExperiments = (next: ConsoleExperimentSettings) => void setGlobalSettingsField("experiments", next);

/**
 * The phone's experiments (S-48′). Built from the SDK settings parts, which the mobile settings host
 * draws in the mobile grammar: the card becomes a group with its badge, the switches description
 * toggle rows. Help that the desktop
 * keeps behind 「?」 is the row's description here.
 */
function MobileExperiments({ state, saving }: { readonly state: GlobalSettingsState; readonly saving: boolean }) {
  const t = useT();
  const experiments = state.experiments;
  return (
    <>
    <SettingsCard title={<>{t("settings.experiments.aiCard")}<ExperimentalBadge>{t("common.experimental")}</ExperimentalBadge></>}>
      <ComputerUseRow mobile enabled={experiments.computerUse} saving={saving} onChange={(computerUse) => saveExperiments({ ...experiments, computerUse })} remotePreview={experiments.computerUseRemotePreview} onRemotePreviewChange={(computerUseRemotePreview) => saveExperiments({ ...experiments, computerUseRemotePreview })} />
      <SettingsRow label={t("settings.commandBoard.title")} hint={t("settings.commandBoard.help")} icon={<CommandBoardGlyph size={22} />}>
        <SettingsToggle
          checked={experiments.commandBoard}
          busy={saving}
          disabled={saving}
          ariaLabel={t("settings.commandBoard.title")}
          onChange={(next) => saveExperiments({ ...experiments, commandBoard: next })}
        />
      </SettingsRow>
      <SettingsRow label={t("settings.theWorld.title")} hint={t("settings.theWorld.help")} icon={<MobileIcon name="layout" />}>
        <SettingsToggle
          checked={experiments.theWorld}
          busy={saving}
          disabled={saving}
          ariaLabel={t("settings.theWorld.title")}
          onChange={(next) => saveExperiments({ ...experiments, theWorld: next })}
        />
      </SettingsRow>
    </SettingsCard>
    </>
  );
}
