import { memo } from "react";

import type { WorldWeatherMode } from "../../../shared/world-types.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "../../surfaces/world-icons.js";
import { pickActivityText, type WorldActivityOverlayProps } from "../activity-contract.js";
import {
  ONSEN_POOLS,
  ONSEN_POOLS_BY_ID,
  ONSEN_RECORD_ID,
  ONSEN_WEATHER_SCENES,
} from "./onsen-data.js";
import "./onsen-bath.css";

const WEATHER_ORDER: readonly WorldWeatherMode[] = ["clear", "sakura", "rain", "snow"];

const WEATHER_ICON: Readonly<Record<WorldWeatherMode, { readonly name: WorldIconName; readonly tone: WorldIconTone }>> = {
  clear: { name: "sun", tone: "amber" },
  sakura: { name: "sakura", tone: "rose" },
  rain: { name: "rain", tone: "cerulean" },
  snow: { name: "snow", tone: "teal" },
};

export const OnsenBathOverlay = memo(function OnsenBathOverlay({
  session,
  ctx,
  onClose,
}: WorldActivityOverlayProps) {
  const payloadPoolId =
    typeof session.payload === "object" && session.payload !== null && "poolId" in session.payload
      ? String((session.payload as { poolId?: unknown }).poolId ?? "")
      : "";
  const poolId = payloadPoolId || ctx.activeSeat?.id || session.spotId || ONSEN_POOLS[0]!.id;
  const pool = ONSEN_POOLS_BY_ID[poolId] ?? ONSEN_POOLS[0]!;
  const soakCount = ctx.storage.getRecord(ONSEN_RECORD_ID);

  return (
    <section
      className="the-world-onsen-card"
      role="dialog"
      aria-label={pickActivityText(pool.name, ctx.locale)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="the-world-onsen-header">
        <div className="the-world-onsen-heading">
          <div className="the-world-onsen-title-row">
            <WorldIcon name="sparkle" size={15} tone="teal" />
            <h3 className="the-world-onsen-title">{pickActivityText(pool.name, ctx.locale)}</h3>
          </div>
          <p className="the-world-onsen-subtitle">{pickActivityText(pool.subtitle, ctx.locale)}</p>
        </div>
        <button
          type="button"
          className="the-world-onsen-close"
          aria-label={pickActivityText({ ko: "닫기", en: "Close" }, ctx.locale)}
          onClick={onClose}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </div>

      <div className="the-world-onsen-weathers">
        {WEATHER_ORDER.map((weather) => {
          const scene = ONSEN_WEATHER_SCENES[weather];
          const isCurrent = weather === ctx.weatherMode;
          return (
            <div
              key={weather}
              className={`the-world-onsen-weather-row${isCurrent ? " is-current" : ""}`}
            >
              <div className="the-world-onsen-weather-head">
                <span className="the-world-onsen-weather-badge">
                  <WorldIcon name={WEATHER_ICON[weather].name} size={12} tone={WEATHER_ICON[weather].tone} />
                  <span>{pickActivityText(scene.badge, ctx.locale)}</span>
                </span>
                <span className="the-world-onsen-weather-title">{pickActivityText(scene.title, ctx.locale)}</span>
              </div>
              <p className="the-world-onsen-weather-line">{pickActivityText(scene.line, ctx.locale)}</p>
            </div>
          );
        })}
      </div>

      <div className="the-world-onsen-footer">
        <span>{pickActivityText({ ko: "온천욕 누적 기록", en: "Total Soaks Recorded" }, ctx.locale)}</span>
        <strong>
          {pickActivityText(
            { ko: `${soakCount}회`, en: `${soakCount}` },
            ctx.locale,
          )}
        </strong>
      </div>
    </section>
  );
});
