import type { ConsoleLocale } from "@fleet-console/i18n";

import { WorldIcon } from "../../surfaces/world-icons.js";
import { pickActivityText, type WorldActivityQueryContext, type WorldActivitySeatView, type WorldSeatSpec } from "../activity-contract.js";
import { SCENIC_SEATS, SCENIC_SEATS_BY_ID, countVisitedScenicSeats, resolveScenicTimePhase } from "./scenic-data.js";

/** 명당에 앉아 있는 동안의 카드: 지금 시간대의 경치 한 줄과 쉬어 본 자리. */
export function describeScenicSeat(seat: WorldSeatSpec, ctx: WorldActivityQueryContext, locale: ConsoleLocale | undefined): WorldActivitySeatView | null {
  const spec = SCENIC_SEATS_BY_ID[seat.id];
  if (!spec) return null;
  const visited = countVisitedScenicSeats(ctx.storage.records);
  return {
    name: spec.name,
    line: spec.views[resolveScenicTimePhase(ctx.timeMode, ctx.nightFactor)].line,
    body: (
      <>
        <div className="twk-cap">{locale === "en" ? "Places you rested" : "쉬어 본 자리"} {visited}/{SCENIC_SEATS.length}</div>
        <ul className="twk-acts-places">
          {SCENIC_SEATS.map((item) => {
            const done = ctx.storage.getRecord(item.recordId) > 0;
            return (
              <li key={item.seatId} data-done={done}>
                <span className="twk-acts-done">{done ? <WorldIcon name="check" size={14} /> : null}</span>
                <span className="twk-one">{pickActivityText(item.name, locale)}</span>
              </li>
            );
          })}
        </ul>
      </>
    ),
  };
}
