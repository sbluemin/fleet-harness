import type { Translate } from "@fleet-console/i18n";

import type { WorldActorSpec, WorldTimeMode, WorldWeatherMode } from "../../shared/world-types.js";
import type { TheWorldMessageKey } from "../i18n/index.js";
import type { WorldIconName, WorldIconTone } from "./world-icons.js";

export function indexCommodoreActors(actors: readonly WorldActorSpec[] | undefined): Map<string, WorldActorSpec> {
  const map = new Map<string, WorldActorSpec>();
  if (!actors) return map;
  for (const actor of actors) {
    if (actor.role === "commodore" && actor.commodoreId) {
      map.set(actor.commodoreId, actor);
    }
  }
  return map;
}

export const STATE_LABEL_KEY: Record<WorldActorSpec["state"], TheWorldMessageKey> = {
  idle: "theWorld.state.idle",
  fresh: "theWorld.state.fresh",
  unseen: "theWorld.state.unseen",
  running: "theWorld.state.running",
  awaiting: "theWorld.state.awaiting",
  decision: "theWorld.state.decision",
  review: "theWorld.state.review",
  done: "theWorld.state.done",
  ended: "theWorld.state.ended",
  error: "theWorld.state.error",
};

export function formatRelativeTime(timestamp: number, t: Translate<TheWorldMessageKey>): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return t("theWorld.mailbox.timeJustNow");
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return t("theWorld.mailbox.timeJustNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("theWorld.mailbox.timeMinAgo", { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t("theWorld.mailbox.timeHourAgo", { count: diffHr });
  const diffDay = Math.floor(diffHr / 24);
  return t("theWorld.mailbox.timeDayAgo", { count: diffDay });
}

export const TIME_MODES: readonly {
  readonly id: WorldTimeMode;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "realtime", key: "theWorld.hud.timeAuto", icon: "clock", tone: "cerulean" },
  { id: "day", key: "theWorld.hud.timeDay", icon: "sun", tone: "amber" },
  { id: "sunset", key: "theWorld.hud.timeSunset", icon: "sunset", tone: "rose" },
  { id: "night", key: "theWorld.hud.timeNight", icon: "moon", tone: "indigo" },
];

export const WEATHER_MODES: readonly {
  readonly id: WorldWeatherMode;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "clear", key: "theWorld.weather.clear", icon: "sun", tone: "amber" },
  { id: "sakura", key: "theWorld.weather.sakura", icon: "sakura", tone: "rose" },
  { id: "rain", key: "theWorld.weather.rain", icon: "rain", tone: "cerulean" },
  { id: "snow", key: "theWorld.weather.snow", icon: "snow", tone: "teal" },
];
