import type { ConsoleLocale } from "@fleet-console/i18n";

import { PlayRow } from "../../surfaces/acts/play-card.js";
import { pickActivityText, type WorldActivityQueryContext, type WorldActivitySeatView, type WorldSeatSpec } from "../activity-contract.js";
import { ONSEN_POOLS, ONSEN_POOLS_BY_ID, ONSEN_RECORD_ID, ONSEN_WEATHER_SCENES } from "./onsen-data.js";

/** 탕에 들어가 있는 동안의 카드: 지금 날씨의 풍경 한 줄과 세 탕. */
export function describeOnsenSeat(seat: WorldSeatSpec, ctx: WorldActivityQueryContext, locale: ConsoleLocale | undefined): WorldActivitySeatView | null {
  const pool = ONSEN_POOLS_BY_ID[seat.id];
  if (!pool) return null;
  const soaks = ctx.storage.getRecord(ONSEN_RECORD_ID);
  return {
    name: pool.name,
    line: ONSEN_WEATHER_SCENES[ctx.weatherMode].line,
    body: (
      <>
        {ONSEN_POOLS.map((item) => {
          const here = item.id === pool.id;
          return <PlayRow key={item.id} done={here} name={pickActivityText(item.name, locale)} note={here ? (locale === "en" ? "Here now" : "지금 여기") : pickActivityText(item.subtitle, locale)} />;
        })}
        <p className="twk-sub twk-acts-pad">{locale === "en" ? `You have soaked ${soaks} times` : `온천욕 ${soaks}번`}</p>
      </>
    ),
  };
}
