import type { ConsoleLocale } from "@fleet-console/i18n";
import { useState } from "react";

import type { WorldGraphicsQuality, WorldTimeMode, WorldWeatherMode } from "../../../shared/world-types.js";
import { getWorldT } from "../../i18n/index.js";
import { WORLD_AMBIANCE_PRESETS, type WorldAmbiancePreset, type WorldAmbiancePresetId } from "../../world-ambiance-presets.js";
import { KitButton, KitCount, KitSeg, KitSwitch } from "../kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "../world-icons.js";
import { TIME_MODES, WEATHER_MODES } from "../world-panel-data.js";

export interface WorldToolCell {
  readonly id: string;
  readonly icon: WorldIconName;
  readonly label: string;
  /** 지금 봐야 할 것이 있을 때만 준다. */
  readonly count?: number | undefined;
  readonly keyHint?: string | undefined;
  readonly onSelect: () => void;
}

const hold = (event: { stopPropagation(): void }) => event.stopPropagation();

function Cells({ title, cells }: { readonly title: string; readonly cells: readonly WorldToolCell[] }) {
  return (
    <>
      <div className="twk-cap">{title}</div>
      <div className="twk-hud-tiles" role="group" aria-label={title}>
        {cells.map((cell) => (
          <button key={cell.id} type="button" className="twk-cell" data-tools-action={cell.id} title={cell.keyHint ? `${cell.label} (${cell.keyHint})` : undefined} onClick={cell.onSelect}>
            <WorldIcon name={cell.icon} size={22} />
            {cell.label}
            {cell.count ? <KitCount>{cell.count}</KitCount> : null}
          </button>
        ))}
      </div>
    </>
  );
}

/** 도구 창의 첫 쪽: 할 일, 놀이와 꾸미기, 화면. */
export function WorldToolsPage({ locale, work, play, weather, time, sound, onSound, large, onLarge, contrast, onContrast, quality, onQuality, onOpenSky, onReset }: {
  readonly locale: ConsoleLocale | undefined;
  readonly work: readonly WorldToolCell[];
  readonly play: readonly WorldToolCell[];
  readonly weather: WorldWeatherMode;
  readonly time: WorldTimeMode;
  readonly sound: boolean;
  readonly onSound: (on: boolean) => void;
  readonly large: boolean;
  readonly onLarge: () => void;
  readonly contrast: boolean;
  readonly onContrast: () => void;
  readonly quality: WorldGraphicsQuality;
  readonly onQuality: (quality: WorldGraphicsQuality) => void;
  readonly onOpenSky: () => void;
  readonly onReset: () => void;
}) {
  const t = getWorldT(locale);
  const [asking, setAsking] = useState(false);
  const weatherName = t(WEATHER_MODES.find((item) => item.id === weather)?.key ?? "theWorld.weather.clear");
  const timeKey = TIME_MODES.find((item) => item.id === time)?.key;
  const timeName = time === "realtime" || !timeKey ? t("theWorld.hud2.timeNow") : t(timeKey);
  return (
    <section className="twk-pop twk-in twk-scroll twk-hud-panel twk-hud-tools" role="dialog" aria-label={t("theWorld.hud.toolsLabel")} onPointerDown={hold} onWheel={hold}>
      <Cells title={t("theWorld.hud2.groupWork")} cells={work} />
      <Cells title={t("theWorld.hud2.groupPlay")} cells={play} />
      <div className="twk-cap">{t("theWorld.hud2.groupScreen")}</div>
      <button type="button" className="twk-row" data-tools-action="sky" onClick={onOpenSky}>
        <WorldIcon name="weather" size={16} />
        <span className="twk-main">{t("theWorld.hud2.sky")}</span>
        <span className="twk-sub">{weatherName}, {timeName}</span>
        <WorldIcon name="chevronRight" size={14} />
      </button>
      <KitSwitch className="twk-row" data-tools-action="sound" on={sound} onChange={onSound}>
        <WorldIcon name={sound ? "soundOn" : "soundOff"} size={16} />
        <span className="twk-main">{t("theWorld.hud2.sound")}</span>
      </KitSwitch>
      <KitSwitch className="twk-row" data-tools-action="display-scale" on={large} onChange={onLarge}>
        <WorldIcon name="zoomIn" size={16} />
        <span className="twk-main">{t("theWorld.hud2.larger")}</span>
      </KitSwitch>
      <KitSwitch className="twk-row" data-tools-action="display-contrast" on={contrast} onChange={onContrast}>
        <WorldIcon name="contrast" size={16} />
        <span className="twk-main">{t("theWorld.hud2.bolder")}</span>
      </KitSwitch>
      <div className="twk-row">
        <WorldIcon name="spin" size={16} />
        <span className="twk-main">{t("theWorld.graphics.label")}</span>
        <KitSeg
          value={quality}
          label={t("theWorld.graphics.label")}
          options={[
            { value: "auto", label: t("theWorld.graphics.auto") },
            { value: "high", label: t("theWorld.graphics.high") },
            { value: "eco", label: t("theWorld.graphics.eco") },
          ]}
          onChange={onQuality}
        />
      </div>
      {asking ? (
        <div className="twk-det twk-hud-wipe" role="alert">
          <b>{t("theWorld.hud2.resetAsk")}</b>
          <span className="twk-sub">{t("theWorld.hud2.resetDetail")}</span>
          <div className="twk-fx">
            <KitButton size="sm" onClick={() => setAsking(false)}>{t("theWorld.hud2.resetKeep")}</KitButton>
            <KitButton size="sm" tone="bad" data-testid="world-tools-reset-confirm" onClick={onReset}>{t("theWorld.hud2.resetGo")}</KitButton>
          </div>
        </div>
      ) : (
        <button type="button" className="twk-row twk-hud-bad" data-testid="world-tools-reset-trigger" onClick={() => setAsking(true)}>
          <WorldIcon name="retry" size={16} />
          <span className="twk-main">{t("theWorld.hud2.reset")}</span>
        </button>
      )}
    </section>
  );
}

/** 도구 창의 둘째 쪽: 날씨와 시간. */
export function WorldSkyPage({ locale, onBack, activePreset, onPreset, time, onTime, weather, onWeather, aurora, onAurora, bgm, onBgm }: {
  readonly locale: ConsoleLocale | undefined;
  readonly onBack: () => void;
  readonly activePreset: WorldAmbiancePresetId | null;
  readonly onPreset: (preset: WorldAmbiancePreset) => void;
  readonly time: WorldTimeMode;
  readonly onTime: (mode: WorldTimeMode) => void;
  readonly weather: WorldWeatherMode;
  readonly onWeather: (mode: WorldWeatherMode) => void;
  readonly aurora: boolean;
  readonly onAurora: () => void;
  readonly bgm: boolean;
  readonly onBgm: () => void;
}) {
  const t = getWorldT(locale);
  return (
    <section className="twk-pop twk-in twk-scroll twk-hud-panel" role="dialog" aria-label={t("theWorld.hud2.sky")} onPointerDown={hold} onWheel={hold}>
      <div className="twk-fx twk-hud-back">
        <KitButton icon="chevronLeft" label={t("theWorld.hud2.backToTools")} onClick={onBack} />
        <h3>{t("theWorld.hud2.sky")}</h3>
      </div>
      <div className="twk-cap">{t("theWorld.hud2.skyAtOnce")}</div>
      <div className="twk-hud-tiles" role="group" aria-label={t("theWorld.hud2.skyAtOnce")}>
        {WORLD_AMBIANCE_PRESETS.map((preset) => (
          <button key={preset.id} type="button" className="twk-cell" data-ambiance-preset={preset.id} aria-pressed={activePreset === preset.id} onClick={() => onPreset(preset)}>
            <WorldIcon name={preset.icon} size={22} />
            {t(preset.labelKey)}
          </button>
        ))}
      </div>
      <div className="twk-cap">{t("theWorld.hud2.time")}</div>
      <KitSeg
        className="twk-hud-seg"
        value={time}
        label={t("theWorld.hud2.time")}
        options={TIME_MODES.map((item) => ({ value: item.id, label: item.id === "realtime" ? t("theWorld.hud2.timeNow") : t(item.key) }))}
        onChange={onTime}
      />
      <div className="twk-cap">{t("theWorld.hud2.weather")}</div>
      <KitSeg
        className="twk-hud-seg"
        value={weather}
        label={t("theWorld.hud2.weather")}
        options={WEATHER_MODES.map((item) => ({ value: item.id, label: t(item.key) }))}
        onChange={onWeather}
      />
      <KitSwitch className="twk-row" on={aurora} onChange={onAurora}><span className="twk-main">{t("theWorld.hud.auroraToggle")}</span></KitSwitch>
      <KitSwitch className="twk-row" on={bgm} onChange={onBgm}><span className="twk-main">{t("theWorld.hud2.bgm")}</span></KitSwitch>
    </section>
  );
}
