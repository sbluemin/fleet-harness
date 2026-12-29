import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { ExperimentalBadge, SettingsToggle } from "./preferences-context.js";
import {
  takeTheWorldRowHighlight,
  useTheWorldRowHighlight,
} from "./taskforce-highlight.js";
import type { ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";

import { getGlobalSettingsStoreState, setGlobalSettingsField, subscribe } from "./global-settings-store.js";
import { useFleetLead } from "../../../core/client/src/runtime/fleet-lead.js";
import { useT } from "../../../core/client/src/i18n/index.js";
import { SettingsHelp } from "../../../core/client/src/chrome/components/settings-help.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";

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
  const highlightTheWorld = useExperimentRowFlash(useTheWorldRowHighlight, takeTheWorldRowHighlight);

  return (
    <section className="global-settings-card" data-saving={saving || undefined} aria-label={t("settings.experiments.aiCard")}>
      <h3 className="global-settings-card-title">
        {t("settings.experiments.aiCard")}
        <ExperimentalBadge>{t("common.experimental")}</ExperimentalBadge>
      </h3>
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
            }}
          />
        </div>
      </div>
    </section>
  );
}
