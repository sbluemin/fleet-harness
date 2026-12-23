import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { ExperimentalBadge, SettingsToggle } from "./preferences-context.js";
import {
  takeAdmiralRowHighlight,
  takeDesktopCompanionRowHighlight,
  takeTheWorldRowHighlight,
  useAdmiralRowHighlight,
  useDesktopCompanionRowHighlight,
  useTheWorldRowHighlight,
} from "./taskforce-highlight.js";
import type { ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";

import { getGlobalSettingsStoreState, setGlobalSettingsField, subscribe as subscribeGlobalSettings } from "./global-settings-store.js";
import { formatCompanionShortcutLabel } from "../../companion/shared/shortcut-label.js";
import { Select } from "./select.js";
import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { SettingsHelp } from "../../../core/client/src/chrome/components/settings-help.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import { setCompanionEnableFailure, useCompanionEnableFailure } from "../../../core/client/src/runtime/companion-admiral-pairing.js";
import { useCompanionEntryGuidePending } from "../../../core/client/src/runtime/companion-entry-guide.js";
import { usesAppleCommandKey } from "../../../core/client/src/runtime/keyboard-convention.js";
import { useOptionalActiveServerStore, useOptionalScreenRuntime, useOptionalScreenSlots, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import type { DesktopCompanionControls } from "../../../slots/index.js";

export function ExperimentsSection({ state, saving }: { readonly state: GlobalSettingsState; readonly saving: boolean }) {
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

function DesktopCompanionRow({
  companion,
  serverId,
  serverName,
  elsewhere,
  theWorldEnabled,
  saving,
  onEnableWithTheWorld,
  onTargetActiveChange,
}: {
  readonly companion: DesktopCompanionControls;
  /** 컴패니언이 따르는 서버. */
  readonly serverId: string | null;
  readonly serverName: string;
  /** 따르는 서버를 지금 보고 있지 않다. 안내에 서버 이름을 붙인다. */
  readonly elsewhere: boolean;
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
  const entryGuidePending = useCompanionEntryGuidePending();
  const failure = useCompanionEnableFailure();
  const failureReason = !enabled && failure?.serverId === serverId ? failure.reason : null;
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
        className={`global-settings-row experiments-row settings-sub-row${locked ? " is-disabled" : ""}${desktopCompanionTarget ? " is-experiment-target" : ""}`}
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
          {failureReason ? (
            <p className="global-settings-help" data-companion-enable-failure={failureReason} role="alert">
              {t(failureReason === "outdated" ? "settings.desktopCompanion.updateServer" : "settings.desktopCompanion.saveFailed", { server: serverName })}
            </p>
          ) : locked ? (
            <p className="global-settings-help" role="status">
              {elsewhere
                ? t("settings.desktopCompanion.requiresTheWorldOn", { server: serverName })
                : t("settings.desktopCompanion.requiresTheWorld")}
            </p>
          ) : checked && entryGuidePending ? (
            <p className="global-settings-help" data-companion-settings-entry-hint="" role="status">
              {t("settings.desktopCompanion.entryGuideHint")}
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
              {locale === "ko" ? "더 월드·제독과 함께 켜기" : "Turn on with The World and Admiral"}
            </button>
          ) : null}
          <SettingsToggle
            checked={checked}
            busy={false}
            disabled={saving || locked}
            ariaLabel={t("settings.desktopCompanion.title")}
            onChange={(next) => {
              if (!theWorldEnabled) return;
              setCompanionEnableFailure(null);
              companion.setEnabled(next);
            }}
          />
        </div>
      </div>
      {checked && shortcut && companion.setShortcut ? (
        <div className="global-settings-row experiments-row settings-sub-row" data-companion-shortcut-row="">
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
  const runtime = useOptionalScreenRuntime();
  // 스위치는 보고 있는 서버가 아니라 컴패니언이 따르는 서버의 설정을 따른다.
  const companionServerId = useOptionalSlotValue(companion?.serverId ?? null, null) ?? slots?.connections.home?.id ?? null;
  const showsCompanionServer = companionServerId === null || activeServer === null || activeServer.id === companionServerId;
  const followedServer = companionServerId === null ? activeServer : runtime?.servers.get(companionServerId) ?? null;
  const companionServer = showsCompanionServer ? null : followedServer;
  const companionServerName = useOptionalSlotValue(followedServer?.connection.label ?? null, "");
  const subscribeCompanionSettings = useCallback(
    (listener: () => void) => (companionServer ? subscribeGlobalSettings(listener, companionServer) : () => undefined),
    [companionServer],
  );
  const readCompanionSettings = useCallback(() => (companionServer ? getGlobalSettingsStoreState(companionServer) : null), [companionServer]);
  const companionServerSettings = useSyncExternalStore(subscribeCompanionSettings, readCompanionSettings, readCompanionSettings);
  const companionExperiments = showsCompanionServer ? experiments : companionServerSettings?.state?.experiments ?? null;
  const companionSaving = showsCompanionServer ? saving : companionServerSettings?.savingFields.has("experiments") === true;
  const save = (next: ConsoleExperimentSettings) => void setGlobalSettingsField("experiments", next);
  const admiralTarget = useExperimentRowFlash(useAdmiralRowHighlight, takeAdmiralRowHighlight);
  const theWorldTarget = useExperimentRowFlash(useTheWorldRowHighlight, takeTheWorldRowHighlight);
  const [companionTargetActive, setCompanionTargetActive] = useState(false);
  const highlightTheWorld = theWorldTarget || (showsCompanionServer && !experiments.theWorld && companionTargetActive);

  return (
    <>
    <section className="global-settings-card" data-saving={saving || undefined} aria-label={t("settings.experiments.aiCard")}>
      <h3 className="global-settings-card-title">
        {t("settings.experiments.aiCard")}
        <ExperimentalBadge>{t("common.experimental")}</ExperimentalBadge>
      </h3>
      <div className={`global-settings-row experiments-row${admiralTarget ? " is-experiment-target" : ""}`} data-admiral-row="" data-settings-item="experiments-admiral" data-testid="experiment-admiral-row">
        <div className="global-settings-row-text">
          <p className="global-settings-resp-title">
            {t("settings.admiral.title")}
            <SettingsHelp title={t("settings.admiral.title")}><p>{t("settings.admiral.help")}</p></SettingsHelp>
          </p>
        </div>
        <div className="experiments-row-controls">
          <SettingsToggle
            checked={experiments.admiral}
            busy={saving}
            disabled={saving}
            ariaLabel={t("settings.admiral.title")}
            testId="experiment-admiral-toggle"
            onChange={(next) => {
              save({ ...experiments, admiral: next });
            }}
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
              if (!next && showsCompanionServer && companion?.enabled.get()) {
                companion.setEnabled(false);
              }
            }}
          />
        </div>
      </div>
      {companion ? (
        <DesktopCompanionRow
          companion={companion}
          serverId={companionServerId}
          serverName={companionServerName || "Fleet Console"}
          elsewhere={!showsCompanionServer}
          // 아직 읽지 못했으면 잠그지 않는다. 켜면 읽은 뒤 함께 켠다.
          theWorldEnabled={companionExperiments?.theWorld ?? true}
          saving={companionSaving}
          onEnableWithTheWorld={() => {
            void (async () => {
              if (!companionExperiments) return;
              setCompanionEnableFailure(null);
              const ok = await setGlobalSettingsField("experiments", { ...companionExperiments, theWorld: true }, companionServer ?? undefined);
              if (!ok) {
                setCompanionEnableFailure({ serverId: companionServerId, reason: "save-failed" });
                return;
              }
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
