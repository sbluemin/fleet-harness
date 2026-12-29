import { useCallback, useSyncExternalStore } from "react";

import { ExperimentalBadge, SettingsToggle } from "./preferences-context.js";
import type { ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";

import { getGlobalSettingsStoreState, setGlobalSettingsField, subscribe } from "./global-settings-store.js";
import { useFleetLead } from "../../../core/client/src/runtime/fleet-lead.js";
import { useT } from "../../../core/client/src/i18n/index.js";
import { SettingsHelp } from "../../../core/client/src/chrome/components/settings-help.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";

export function ExperimentsSection({ state, saving }: { readonly state: GlobalSettingsState; readonly saving: boolean }) {
  return <DesktopExperiments state={state} saving={saving} />;
}

function DesktopExperiments({ state, saving: savingHere }: { readonly state: GlobalSettingsState; readonly saving: boolean }) {
  const t = useT();
  // 월드는 함대에 하나라, 다른 머신의 설정을 보고 있어도 대표의 것을 보이고 바꾼다.
  const lead = useFleetLead();
  const leadSettings = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(listener, lead), [lead]),
    () => getGlobalSettingsStoreState(lead ?? undefined),
  );
  const experiments = leadSettings.state?.experiments ?? state.experiments;
  const saving = savingHere || leadSettings.savingFields.has("experiments");
  const save = (next: ConsoleExperimentSettings) => void setGlobalSettingsField("experiments", next, lead ?? undefined);

  return (
    <section className="global-settings-card" data-saving={saving || undefined} aria-label={t("settings.experiments.aiCard")}>
      <h3 className="global-settings-card-title">
        {t("settings.experiments.aiCard")}
        <ExperimentalBadge>{t("common.experimental")}</ExperimentalBadge>
      </h3>
      <div className="global-settings-row experiments-row" data-the-world-row="" data-settings-item="experiments-the-world">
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
            }}
          />
        </div>
      </div>
    </section>
  );
}
