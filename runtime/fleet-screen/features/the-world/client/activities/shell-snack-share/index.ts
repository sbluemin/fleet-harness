/**
 * ★ 조개·간식·나누기 (`shell-snack-share`) 활동 정의.
 *
 * - 5 조개 줍기: 등대 항구 모래밭에서 방문마다 바뀌는 조개·표류물(6곳)을 줍는다.
 * - 7 모닥불 간식: 광장 모닥불 착석 배너의 `seatActions(seatKinds: ["campfire"])` 버튼으로 굽기 창을 연다.
 * - 16 간식 나누기: 간식을 들고 있으면 어디서나 쉬는 몽글 근처에서 나누기 자리·착석 버튼이 열리고,
 *   `borrowMonggle`로 몽글마다 서로 다른 취향과 반응을 보여 준다.
 */

import type {
  ResolvedWorldActivitySpot,
  WorldActivityActionContext,
  WorldActivityDefinition,
  WorldActivityQueryContext,
  WorldActivitySpot,
} from "../activity-contract.js";
import { BeachVisitTracker } from "./beach-visit.js";
import {
  buildBeachPickupMutation,
  formatMutationRejection,
  hasAnyHeldSnack,
} from "./catalog.js";
import { ShellSnackOverlay } from "./overlay.js";
import {
  createShellSnackStage,
  type PickupFxCommandPayload,
  type RestingMonggleCache,
} from "./stage.js";

const PICKUP_RADIUS = 2.4;
const SHARE_RADIUS = 3.0;
const SHARE_SPOT_PREFIX = "snack-share:";

function withEulReul(word: string): string {
  const last = word.charCodeAt(word.length - 1);
  if (last >= 0xac00 && last <= 0xd7a3) {
    return (last - 0xac00) % 28 !== 0 ? `${word}을` : `${word}를`;
  }
  return `${word}를`;
}

export function createShellSnackShareActivity(): WorldActivityDefinition {
  const visitTracker = new BeachVisitTracker();
  const restingCache: RestingMonggleCache = { list: [] };
  const inFlightPickups = new Set<string>();

  return {
    id: "shell-snack-share",

    getDynamicSpots(ctx: WorldActivityQueryContext): readonly WorldActivitySpot[] {
      const spots: WorldActivitySpot[] = [];

      // 5 조개 줍기: 항구에 있을 때만 미수집 모래밭 자리를 노출 (다른 지역에서는 0 할당).
      if (ctx.currentRegionId === "harbor") {
        const uncollected = visitTracker.getUncollectedSpawns();
        for (let i = 0; i < uncollected.length; i += 1) {
          const spawn = uncollected[i]!;
          spots.push({
            id: spawn.spotId,
            regionId: "harbor",
            lx: spawn.slot.lx,
            lz: spawn.slot.lz,
            radius: PICKUP_RADIUS,
            prompt: {
              ko: `${spawn.find.name.ko} 줍기`,
              en: `Pick up ${spawn.find.name.en}`,
            },
            icon: "sparkle",
            tone: "cerulean",
            priority: "facility",
          });
        }
      }

      // 16 간식 나누기: 간식을 가지고 있을 때만 근처의 쉬는 몽글에게 나누기 자리 노출.
      if (ctx.restingMonggleCount > 0 && hasAnyHeldSnack(ctx.storage.items)) {
        const restingList = restingCache.list;
        for (let i = 0; i < restingList.length; i += 1) {
          const monggle = restingList[i]!;
          const dist = Math.hypot(monggle.x - ctx.playerX, monggle.z - ctx.playerZ);
          if (dist > 14) continue;
          spots.push({
            id: `${SHARE_SPOT_PREFIX}${monggle.id}`,
            x: monggle.x,
            z: monggle.z,
            radius: SHARE_RADIUS,
            prompt: {
              ko: `${monggle.name}에게 간식 나누기`,
              en: `Share snack with ${monggle.name}`,
            },
            icon: "gift",
            tone: "rose",
            priority: "facility",
          });
        }
      }

      return spots;
    },

    seatActions: [
      {
        id: "campfire-roast",
        seatKinds: ["campfire"],
        label: { ko: "간식 굽기", en: "Roast snack" },
        icon: "fire",
        tone: "amber",
        onTrigger(_seat, ctx) {
          ctx.openOverlay({ mode: "roast" });
        },
      },
      {
        id: "seat-snack-share",
        seatKinds: ["campfire", "scenic", "onsen", "other"],
        label: { ko: "간식 나누기", en: "Share snack" },
        icon: "gift",
        tone: "rose",
        isAvailable(ctx) {
          return ctx.restingMonggleCount > 0 && hasAnyHeldSnack(ctx.storage.items);
        },
        onTrigger(_seat, ctx) {
          ctx.openOverlay({ mode: "share" });
        },
      },
    ],

    createStage(ctx) {
      return createShellSnackStage(ctx, visitTracker, restingCache);
    },

    onInteract(spot: ResolvedWorldActivitySpot, ctx: WorldActivityActionContext) {
      // 16 간식 나누기 자리
      if (spot.spot.id.startsWith(SHARE_SPOT_PREFIX)) {
        const targetActorId = spot.spot.id.slice(SHARE_SPOT_PREFIX.length);
        ctx.openOverlay({ mode: "share", targetActorId });
        return;
      }

      // 5 조개 줍기 자리: 저장이 applied: true로 확인된 뒤에만 주운 것으로 표시한다.
      const spawn = visitTracker.findSpawnBySpotId(spot.spot.id);
      if (!spawn || visitTracker.isCollected(spawn.spotId) || inFlightPickups.has(spawn.spotId)) {
        return;
      }

      const wasNew = ctx.storage.getRecord(spawn.find.codexId) <= 0;
      const mutation = buildBeachPickupMutation(spawn.find);
      inFlightPickups.add(spawn.spotId);

      void ctx.storage
        .mutate(mutation)
        .then((res) => {
          if (!res.applied) {
            ctx.pushToast({
              ko: formatMutationRejection(res.reason, "ko"),
              en: formatMutationRejection(res.reason, "en"),
            });
            return;
          }
          visitTracker.markCollected(spawn.spotId);
          const fx: PickupFxCommandPayload = {
            x: spot.worldX,
            z: spot.worldZ,
            colorHex: spawn.find.accentHex,
          };
          ctx.sendEngineCommand("pickup-fx", fx);
          ctx.playSfx(wasNew ? "chime" : "sparkle");
          ctx.pushToast(
            wasNew
              ? {
                  ko: `새 발견! ${withEulReul(spawn.find.name.ko)} 주웠어요.`,
                  en: `New discovery! Picked up ${spawn.find.name.en}.`,
                }
              : {
                  ko: `${withEulReul(spawn.find.name.ko)} 주웠어요.`,
                  en: `Picked up ${spawn.find.name.en}.`,
                },
          );
        })
        .catch(() => {
          ctx.pushToast({
            ko: formatMutationRejection("request_failed", "ko"),
            en: formatMutationRejection("request_failed", "en"),
          });
        })
        .finally(() => {
          inFlightPickups.delete(spawn.spotId);
        });
    },

    Overlay: ShellSnackOverlay,
  };
}

export const shellSnackShareActivity = createShellSnackShareActivity();
