import type { WorldActivityDefinition, WorldActivitySeatAction, WorldActivitySpot } from "../activity-contract.js";
import {
  ONSEN_POOLS,
  ONSEN_POOLS_BY_ID,
  ONSEN_RECORD_ID,
  ONSEN_WEATHER_SCENES,
  buildOnsenSeatSpec,
} from "./onsen-data.js";
import { OnsenBathOverlay } from "./onsen-overlay.js";
import { createOnsenStage } from "./onsen-stage.js";

const ONSEN_SPOTS: readonly WorldActivitySpot[] = ONSEN_POOLS.map((pool) => ({
  id: pool.id,
  regionId: "springs",
  lx: pool.spotLx,
  lz: pool.spotLz,
  radius: 3.8,
  prompt: pool.prompt,
  icon: "sparkle",
  tone: "teal",
  priority: "facility",
}));

const ONSEN_SEAT_ACTIONS: readonly WorldActivitySeatAction[] = [
  {
    id: "onsen-bath:weather-mood",
    seatKinds: ["onsen"],
    label: { ko: "온천 풍경", en: "Onsen Mood" },
    icon: "weather",
    tone: "teal",
    onTrigger(seat, ctx) {
      ctx.playSfx("select");
      ctx.openOverlay({ poolId: seat.id });
    },
  },
];

/**
 * 13 온천욕: 온천 버섯숲 세 탕(`POOLS`)에 몸을 담그고 김과 날씨별 풍경을 즐긴다.
 * 착석 kind는 "onsen", pose는 "soak"이며 seat 좌표는 해당 POOLS 내부에 두어
 * 입욕제(8) 활동이 seatActions로 자동 연결된다.
 */
export const onsenBathActivity: WorldActivityDefinition = {
  id: "onsen-bath",
  spots: ONSEN_SPOTS,
  seatActions: ONSEN_SEAT_ACTIONS,
  createStage: createOnsenStage,
  Overlay: OnsenBathOverlay,
  onInteract(resolved, ctx) {
    const pool = ONSEN_POOLS_BY_ID[resolved.spot.id];
    if (!pool) return;

    const prevSoaks = ctx.storage.getRecord(ONSEN_RECORD_ID);
    const weatherScene = ONSEN_WEATHER_SCENES[ctx.weatherMode];

    ctx.setSeat(buildOnsenSeatSpec(pool, ctx.weatherMode));
    ctx.playSfx("splash");

    // 저장은 1회만 요청하고, applied: true를 확인한 뒤에만 기록 완료 토스트를 노출한다(자동 재전송 금지).
    void ctx.storage
      .mutate({
        recordOps: [{ id: ONSEN_RECORD_ID, mode: "add", value: 1 }],
      })
      .then((result) => {
        if (!result.applied) return;
        const nextSoaks = prevSoaks + 1;
        ctx.pushToast({
          ko: `${pool.name.ko} 입욕 (${nextSoaks}회) · ${weatherScene.title.ko}`,
          en: `${pool.name.en} soak #${nextSoaks} · ${weatherScene.title.en}`,
        });
      });
  },
};
