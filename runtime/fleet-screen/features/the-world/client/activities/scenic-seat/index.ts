import type { WorldActivityDefinition, WorldActivitySpot } from "../activity-contract.js";
import {
  SCENIC_SEATS,
  SCENIC_SEATS_BY_ID,
  buildScenicSeatSpec,
  countVisitedScenicSeats,
  resolveScenicTimePhase,
} from "./scenic-data.js";
import { createScenicStage } from "./scenic-stage.js";
import { describeScenicSeat } from "./scenic-view.js";

const SCENIC_SPOTS: readonly WorldActivitySpot[] = SCENIC_SEATS.map((seat) => ({
  id: seat.seatId,
  regionId: seat.regionId,
  lx: seat.lx,
  lz: seat.lz,
  radius: 3.6,
  prompt: seat.prompt,
  icon: "compass",
  tone: "amber",
  priority: "facility",
}));

/**
 * 14 명당 자리: 여덟 명소마다 앉아 쉬며 시간대별 경치를 감상한다.
 * 착석 kind는 "scenic"으로 고정해 소리병(6) 등 후속 활동의 seatActions가 자동 연결된다.
 */
export const scenicSeatActivity: WorldActivityDefinition = {
  id: "scenic-seat",
  spots: SCENIC_SPOTS,
  describeSeat: describeScenicSeat,
  createStage: createScenicStage,
  onInteract(resolved, ctx) {
    const seat = SCENIC_SEATS_BY_ID[resolved.spot.id];
    if (!seat) return;

    const phase = resolveScenicTimePhase(ctx.timeMode, ctx.nightFactor);
    const wasVisited = ctx.storage.getRecord(seat.recordId) > 0;
    const prevVisitedCount = countVisitedScenicSeats(ctx.storage.records);

    ctx.setSeat(buildScenicSeatSpec(seat));
    ctx.playSfx("chime");

    // 저장은 1회만 요청하고, applied: true를 확인한 뒤에만 기록 완료 토스트를 노출한다(자동 재전송 금지).
    void ctx.storage
      .mutate({
        recordOps: [{ id: seat.recordId, mode: "add", value: 1 }],
      })
      .then((result) => {
        if (!result.applied) return;
        const viewTitle = seat.views[phase].title;
        if (!wasVisited) {
          const nextCount = Math.min(SCENIC_SEATS.length, prevVisitedCount + 1);
          ctx.pushToast({
            ko: `${seat.name.ko} 기록됨 (${nextCount}/${SCENIC_SEATS.length}) · ${viewTitle.ko}`,
            en: `${seat.name.en} recorded (${nextCount}/${SCENIC_SEATS.length}) · ${viewTitle.en}`,
          });
        } else {
          ctx.pushToast({
            ko: `${seat.name.ko} · ${viewTitle.ko}`,
            en: `${seat.name.en} · ${viewTitle.en}`,
          });
        }
      });
  },
};
