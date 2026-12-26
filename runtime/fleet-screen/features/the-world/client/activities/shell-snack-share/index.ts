/**
 * ★ 조개·간식·나누기 (`shell-snack-share`) 활동 정의.
 *
 * - 5 조개 줍기: 등대 항구 모래밭에서 방문마다 바뀌는 조개·표류물(6곳)을 줍는다.
 * - 7 모닥불 간식: 광장 모닥불 착석 배너의 `seatActions(seatKinds: ["campfire"])` 버튼으로 굽기 창을 연다.
 * - 16 간식 나누기: 간식을 들고 있으면 어디서나 쉬는 몽글 근처에서 나누기 자리·착석 버튼이 열리고,
 *   `borrowMonggle`로 몽글마다 서로 다른 취향과 반응을 보여 준다.
 *
 * 공용 틀(`world-activity-framework`)이 canary에 병합되면 `../activity-contract.js` 타입으로
 * 직접 연결하고 `../index.ts`에 1줄 등록한다.
 */

import type { ComponentType } from "react";

import { BeachVisitTracker } from "./beach-visit.js";
import {
  buildBeachPickupMutation,
  formatMutationRejection,
  hasAnyHeldSnack,
  type ActivityMutationPayload,
} from "./catalog.js";
import {
  ShellSnackOverlay,
  type OverlayActionContext,
  type OverlayMutationResult,
  type OverlayRestingMonggle,
  type ShellSnackOverlayProps,
} from "./overlay.js";
import {
  createShellSnackStage,
  type PickupFxCommandPayload,
  type RestingMonggleCache,
  type ShellSnackEngineContext,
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

/** 공용 틀 `WorldActivityQueryContext` 대응 최소 쿼리 컨텍스트. */
export interface ShellSnackQueryContext {
  readonly playerX: number;
  readonly playerZ: number;
  readonly currentRegionId: string | null;
  readonly restingMonggleCount: number;
  readonly restingMonggles?: readonly OverlayRestingMonggle[] | undefined;
  readonly storage: {
    readonly items: Readonly<Record<string, number>>;
    readonly records: Readonly<Record<string, number>>;
    getItemCount(id: string): number;
    getRecord(id: string): number;
  };
}

/** 공용 틀 `WorldActivityActionContext` 대응 액션 컨텍스트. */
export interface ShellSnackActionContext extends OverlayActionContext {
  openOverlay(payload?: unknown): void;
  closeOverlay(): void;
}

export function createShellSnackShareActivity() {
  const visitTracker = new BeachVisitTracker();
  const restingCache: RestingMonggleCache = { list: [] };
  const inFlightPickups = new Set<string>();

  return {
    id: "shell-snack-share" as const,

    getDynamicSpots(ctx: ShellSnackQueryContext) {
      const spots: Array<{
        readonly id: string;
        readonly regionId?: "harbor" | undefined;
        readonly lx?: number | undefined;
        readonly lz?: number | undefined;
        readonly x?: number | undefined;
        readonly z?: number | undefined;
        readonly radius: number;
        readonly prompt: { readonly ko: string; readonly en: string };
        readonly icon: "sparkle" | "gift";
        readonly tone: "cerulean" | "rose";
        readonly priority: "facility" | "ambient";
      }> = [];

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
        const restingList = ctx.restingMonggles ?? restingCache.list;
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
        seatKinds: ["campfire"] as const,
        label: { ko: "간식 굽기", en: "Roast snack" },
        icon: "fire" as const,
        tone: "amber" as const,
        onTrigger(_seat: unknown, ctx: ShellSnackActionContext) {
          ctx.openOverlay({ mode: "roast" });
        },
      },
      {
        id: "seat-snack-share",
        seatKinds: ["campfire", "scenic", "onsen", "other"] as const,
        label: { ko: "간식 나누기", en: "Share snack" },
        icon: "gift" as const,
        tone: "rose" as const,
        isAvailable(ctx: ShellSnackQueryContext) {
          return ctx.restingMonggleCount > 0 && hasAnyHeldSnack(ctx.storage.items);
        },
        onTrigger(_seat: unknown, ctx: ShellSnackActionContext) {
          ctx.openOverlay({ mode: "share" });
        },
      },
    ],

    createStage(ctx: ShellSnackEngineContext) {
      return createShellSnackStage(ctx, visitTracker, restingCache);
    },

    onInteract(
      spot: { readonly id: string; readonly worldX: number; readonly worldZ: number },
      ctx: ShellSnackActionContext,
    ) {
      // 16 간식 나누기 자리
      if (spot.id.startsWith(SHARE_SPOT_PREFIX)) {
        const targetActorId = spot.id.slice(SHARE_SPOT_PREFIX.length);
        ctx.openOverlay({ mode: "share", targetActorId });
        return;
      }

      // 5 조개 줍기 자리: 저장이 applied: true로 확인된 뒤에만 주운 것으로 표시한다.
      const spawn = visitTracker.findSpawnBySpotId(spot.id);
      if (!spawn || visitTracker.isCollected(spawn.spotId) || inFlightPickups.has(spawn.spotId)) {
        return;
      }

      const wasNew = ctx.storage.getRecord(spawn.find.codexId) <= 0;
      const mutation: ActivityMutationPayload = buildBeachPickupMutation(spawn.find);
      inFlightPickups.add(spawn.spotId);

      void ctx.storage
        .mutate(mutation)
        .then((res: OverlayMutationResult) => {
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

    Overlay: ShellSnackOverlay as ComponentType<ShellSnackOverlayProps>,
  };
}

export const shellSnackShareActivity = createShellSnackShareActivity();
