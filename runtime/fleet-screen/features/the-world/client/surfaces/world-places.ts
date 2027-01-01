import type { WorldExpedition } from "../../shared/world-types.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { computeVillageTrophyStatuePos, computeVillageWindmillPos, type WorldVillageSpec } from "../../shared/world-types.js";
import { WORLD_ACTIVITY_REGISTRY } from "../activities/index.js";
import { pickActivityText, type ResolvedWorldActivitySpot, type WorldActivityQueryContext } from "../activities/activity-contract.js";
import { GALLERY_SITE } from "../activities/gallery/site.js";
import type { PlaceAnchor } from "../engine/place-projection.js";
import { PLAZA, WORLD_CAMPFIRE_BENCH_POS, WORLD_GUILD_HALL_POS, WORLD_NOTICE_BOARD_POS, WORLD_ROUNDTABLE_POS } from "../engine/plaza-layout.js";
import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "../engine/regions/naval-base/layout.js";
import { STARLIGHT_POND_POS } from "../engine/scene/scene-types.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldIconName, WorldIconTone } from "./world-icons.js";

type Facility = "notice-board" | "guild-hall" | "roundtable" | "campfire-bench" | "mailbox" | "bell" | "supply" | "pond" | "fishing";
export interface WorldPlace {
  key: string;
  expedition?: WorldExpedition;
  kind: "expedition" | Facility | "district" | "windmill" | "monument" | "activity";
  anchor: PlaceAnchor;
  title: string;
  icon: WorldIconName;
  tone?: WorldIconTone | undefined;
  count?: number;
  near: number;
  range: number;
  flight?: boolean;
  village?: WorldVillageSpec;
  activity?: ResolvedWorldActivitySpot;
  salts?: ResolvedWorldActivitySpot | undefined;
  dynamic?: "snowman" | "rainbow-end";
}

export function buildWorldPlaces(
  locale: ConsoleLocale | undefined, villages: readonly WorldVillageSpec[],
  boxes: number, urgent: number, unread: number, crews: number,
  expeditions: readonly WorldExpedition[] = [],
): WorldPlace[] {
  const t = getWorldT(locale);
  const en = locale === "en";
  const places: WorldPlace[] = [];
  function facility(
    key: Facility, pos: { x: number; z: number }, height: number, near: number,
    title: string, icon: WorldIconName, tone: WorldIconTone, count = 0,
  ) {
    const flight = key === "notice-board" || key === "guild-hall" || key === "roundtable";
    const anchor: PlaceAnchor = { x: pos.x, z: pos.z, height,
      supply: key === "supply", fishing: key === "fishing",
      ...(key === "guild-hall" && NAVAL_BASE_ENABLED
        ? { building: { ...NAVAL_BASE_LAYOUT.headquarters, radius: 51 } } : {}),
    };
    places.push({ key, kind: key, anchor, title, icon, tone, count, near, range: 48, flight });
  }
  facility("notice-board", WORLD_NOTICE_BOARD_POS, 2.75, 7.8, t("theWorld.noticeBoard.label"), "questBoard", "cerulean", urgent);
  facility("guild-hall", WORLD_GUILD_HALL_POS, NAVAL_BASE_ENABLED ? 2.85 : 5.75, 10.5, t("theWorld.guildHall.signLabel"), "warRoom", "amber");
  facility("roundtable", WORLD_ROUNDTABLE_POS, 3.45, 11.5, t("theWorld.roundtable.label"), "crew", crews ? "cerulean" : "amber", crews);
  facility("campfire-bench", WORLD_CAMPFIRE_BENCH_POS, 1.35, 4.6, t("theWorld.campfire.sitHint"), "fire", "amber");
  facility("mailbox", PLAZA.mailbox, 2.2, 7, t("theWorld.mailbox.title"), "mail", "cerulean", unread);
  facility("bell", PLAZA.paradeBell, 3.1, 7, en ? "Muster Bell" : "소집 종", "bell", "amber");
  facility("pond", STARLIGHT_POND_POS, 1.6, 7, t("theWorld.pond.title"), "rain", "teal");
  facility("fishing", PLAZA.warp, 1.1, 8, en ? "Fishing" : "시냇가 낚시", "rain", "cerulean");
  if (boxes > 0) facility("supply", NAVAL_BASE_ENABLED ? NAVAL_BASE_LAYOUT.supplyCrate : { x: 2.45, z: -1.45 },
    1.44, 15, t("theWorld.supply.title"), "crate", "amber", boxes);

  for (const expedition of expeditions) {
    const { id, completed, total, title, doneAt } = expedition;
    const progress = doneAt ? (en ? "Home" : "귀항") : total ? `${completed}/${total}` : "";
    places.push({ key: "voyage:" + id, kind: "expedition", expedition,
      anchor: { x: NAVAL_BASE_LAYOUT.pier.x, z: NAVAL_BASE_LAYOUT.pier.z, height: 4.8, expeditionId: id },
      title: progress ? title + " · " + progress : title,
      icon: doneAt ? "crate" : "flag", tone: doneAt ? "amber" : "cerulean", near: 36, range: 82, flight: true,
    });
  }
  for (const village of villages) {
    for (const d of village.districts) {
      places.push({ key: d.id, kind: "district", title: d.label, icon: "warRoom", tone: "cerulean",
        anchor: { x: d.x, z: d.z, height: 1.85 + d.tier * 0.8, building: d }, near: 6, range: 24 });
    }
    if ((village.routineTotalCount ?? village.routineCount) > 0) {
      places.push({ key: "windmill:" + village.id, kind: "windmill", village,
        title: t("theWorld.windmill.prompt", { name: village.label }).replace(/^E · /, ""),
        icon: "windmill", anchor: { ...computeVillageWindmillPos(village), height: 3.5 }, near: 6, range: 19 });
    }
    if (village.completedObjectiveCount || village.openFollowupCount || village.deliverablePrCount || village.deliverableEvidenceCount) {
      places.push({ key: "monument:" + village.id, kind: "monument", village,
        title: t("theWorld.trophyStatue.plaqueTitle", { name: village.label }), icon: "trophy",
        anchor: { ...computeVillageTrophyStatuePos(village), trophyVillageId: village.id, height: 2.6 }, near: 6, range: 19 });
    }
  }

  const spots = WORLD_ACTIVITY_REGISTRY.staticSpots;
  const salts = spots.filter(s => s.activityId === "bath-salts");
  for (const activity of spots) {
    const { activityId: id, spot, worldX: x, worldZ: z } = activity;
    if (id.startsWith("gather-") || id === "bath-salts"
      || (id === "mushroom-codex" && spot.id !== "mushroom-codex-stand")) continue;
    const gallery = id === "gallery";
    const name = pickActivityText(spot.prompt, locale).replace(/^E\s*·\s*/, "");
    places.push({
      key: activity.key, kind: "activity", activity,
      anchor: gallery ? { ...GALLERY_SITE.door, height: 1.65, building: { ...GALLERY_SITE, radius: 8 } }
        : { x, z, height: id === "onsen-bath" ? 0.85 : 1.85 },
      title: gallery ? (en ? "Props Gallery" : "소품 전시관") : name,
      icon: gallery ? "hat" : spot.icon ?? "sparkle", tone: gallery ? "cerulean" : spot.tone,
      near: spot.radius, range: gallery ? 48 : 32,
      // 탕과 입욕제는 한 표지판을 쓰고, 가까운 쪽의 실제 행동 반경을 따른다.
      salts: id === "onsen-bath" ? salts.find(s => Math.hypot(x - s.worldX, z - s.worldZ) < 7) : undefined,
    });
  }
  for (const dynamic of ["snowman", "rainbow-end"] as const) {
    const snow = dynamic === "snowman";
    places.push({ key: dynamic, kind: "activity", dynamic, icon: snow ? "snow" : "rainbow",
      title: snow ? (en ? "Snowman" : "눈사람") : (en ? "Rainbow's End" : "무지개 끝"),
      anchor: { x: 0, z: 0, height: 1.8 }, near: 0, range: 32 });
  }
  return places;
}

export function distanceSquared(spot: ResolvedWorldActivitySpot, ctx: WorldActivityQueryContext) {
  return (ctx.playerX - spot.worldX) ** 2 + (ctx.playerZ - spot.worldZ) ** 2;
}

export function currentActivity(place: WorldPlace, ctx: WorldActivityQueryContext): ResolvedWorldActivitySpot | undefined {
  if (place.dynamic) {
    const id = place.dynamic;
    const spot = WORLD_ACTIVITY_REGISTRY.byId.get(id)?.getDynamicSpots?.(ctx)[0];
    if (spot?.x === undefined || spot.z === undefined) return;
    return { key: id + ":" + spot.id, activityId: id, spot, worldX: spot.x, worldZ: spot.z, priority: spot.priority ?? "facility" };
  }
  const { activity, salts } = place;
  if (salts && activity && distanceSquared(salts, ctx) <= salts.spot.radius ** 2
    && distanceSquared(salts, ctx) < distanceSquared(activity, ctx)) return salts;
  return activity;
}
