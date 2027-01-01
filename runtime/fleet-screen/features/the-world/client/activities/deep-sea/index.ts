import { Group } from "three";
import { DIVE_REWARDS, worldDay } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import { NAVAL_BASE_LAYOUT } from "../../engine/regions/naval-base/layout.js";
import { getWorldStoreSnapshot } from "../../world-store.js";
import type { WorldActivityDefinition, WorldActivityEngineContext, WorldActivityEngineStage, WorldRideHandle } from "../activity-contract.js";
import { createReef, descent, treasures } from "./reef.js";

const launch = { x: NAVAL_BASE_LAYOUT.pier.x, z: NAVAL_BASE_LAYOUT.pier.lookout.z1 - 2 };
const origin = { x: launch.x, y: -34, z: launch.z + 6 };
const title = { ko: "바다 밑 탐험", en: "Undersea adventure" };
const zones = [
  { ko: "산호 정원", en: "Coral garden" },
  { ko: "가라앉은 배", en: "Sunken ship" },
  { ko: "빛나는 심해", en: "Glowing depths" },
] as const;
const banners = zones.map(zone => ({
  ko: `${zone.ko} · WASD 수영 · Q 하강 · E 상승`,
  en: `${zone.en} · WASD swim · Q down · E up`,
}));

const hints = banners.map(text => ({
  ko: `${text.ko} · 빛을 따라가세요`,
  en: `${text.en} · Follow the light`,
}));

function createDiveStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  root.visible = false;
  root.position.set(origin.x, origin.y, origin.z);
  let reef: Awaited<ReturnType<typeof createReef>> | undefined;
  let loading = false;
  let disposed = false;
  let error = false;

  function load() {
    if (loading || reef) return;
    error = false;
    loading = true;
    void createReef().then(model => {
      if (disposed) model.dispose();
      else {
        reef = model;
        root.add(model.scene);
      }
    }, () => { error = true; }).finally(() => { loading = false; });
  }

  function start() {
    if (ctx.getActiveRideId()) return;
    load();
    const reduced = ctx.isReducedMotion();
    let lane = 0;
    let height = 0;
    let distance = 0;
    let speed = 0;
    let clock = 0;
    let zone = 0;
    let day = worldDay();
    let active = true;
    let nextTry = 0;
    let saving = false;
    const available = [false, false, false];
    const ride: WorldRideHandle = {
      id: "deep-sea",
      getBannerText: () => (available.some(Boolean) ? hints : banners)[zone]!,
      step(input) {
        if (error) {
          ctx.pushToast({ ko: "바닷속을 불러오지 못했어요. 부두에서 다시 시도해 주세요.", en: "Could not load the reef. Try again at the pier." });
          return null;
        }
        if (!reef) return { ...launch, y: NAVAL_BASE_LAYOUT.pier.y, yaw: 0, speed: 0, playerPose: "idle" };
        const dt = Math.min(.08, input.dt);
        clock += dt;
        if (!reduced && clock < .82) {
          const f = clock / .82;
          return {
            x: launch.x, z: launch.z + 6 * f, y: NAVAL_BASE_LAYOUT.pier.y + 1.6 * Math.sin(f * Math.PI) - f * f * 2.6,
            speed: 5, yaw: 0, playerPose: "fly", pitch: .72 * f,
          };
        }
        if (!root.visible) {
          root.visible = true;
          ctx.playSfx("splash");
        }
        const ease = 1 - Math.exp(-dt * 6);
        speed += (input.forward * (input.boost ? 9 : 5.4) - speed) * ease;
        distance = Math.min(63, Math.max(0, distance + speed * dt));
        lane = Math.min(2.6, Math.max(-2.6, lane - input.turn * dt * 3.6));
        height = Math.min(2.3, Math.max(-1.65, height + (input.vertical ?? 0) * dt * 2.7));
        const x = origin.x + lane;
        const y = origin.y + descent(distance) + height + (reduced ? 0 : .082 * Math.sin(clock * 2));
        const z = origin.z + distance;
        zone = distance < 20 ? 0 : distance < 42 ? 1 : 2;
        day = worldDay();
        const collection = getWorldStoreSnapshot().collection;
        for (const [i, point] of treasures.entries()) {
          const site = i as 0 | 1 | 2;
          available[i] = (collection?.diveDays?.[site] ?? 0) < day;
          if (!available[i] || saving || nextTry > clock || Math.hypot(distance - point.z, lane - point.x, height) > 1.96) continue;
          saving = true;
          const prize = DIVE_REWARDS[site];
          const before = collection?.fragments[prize.id] ?? 0;
          void ctx.getStorage().mutate({ collection: { kind: "dive", day, site } }).then(result => {
            if (!active) return;
            saving = false;
            nextTry = clock + 3;
            if (!result.applied) {
              if (result.reason !== "stale_collection") ctx.pushToast({ ko: "조각을 저장하지 못했어요.", en: "Could not save the fragments." });
              return;
            }
            const added = Math.max(0, (getWorldStoreSnapshot().collection?.fragments[prize.id] ?? 0) - before);
            const dust = prize.count - added;
            ctx.playSfx("sparkle");
            ctx.spawnBurst(x, y + .6, z, 0xffde67, 14);
            ctx.pushToast({
              ko: [added && `소품 조각 +${added}`, dust && `별가루 +${dust}`].filter(Boolean).join(" · "),
              en: [added && `Fragments +${added}`, dust && `Stardust +${dust}`].filter(Boolean).join(" · "),
            });
          });
        }
        reef.update(reduced ? 0 : clock, available);
        ctx.setCameraOverride({
          id: "deep-sea", snapPosition: true,
          posX: origin.x + lane * .79, posY: y + 3.45, posZ: z - 8.6,
          lookAtX: x, lookAtY: y + 1.12, lookAtZ: z + 2.5, fov: 55,
        });
        return {
          x, y, z, speed: Math.abs(speed), yaw: -input.turn * .58, pitch: reduced ? 0 : .45 - (input.vertical ?? 0) * .21,
          playerPose: "fly", airborne: true, roll: reduced ? 0 : input.turn * .26,
        };
      },
      onDismount() {
        active = false;
        root.visible = false;
        ctx.setCameraOverride(null);
        ctx.playSfx("splash");
        return { ...launch, yaw: Math.PI };
      },
    };
    ctx.startRide(ride);
  }
  return {
    root,
    onCommand(id) {
      if (id === "dive") start();
      if (id === "world-leave" && ctx.getActiveRideId() === "deep-sea") ctx.stopRide();
    },
    dispose() {
      disposed = true;
      reef?.dispose();
    },
  };
}

export const deepSeaActivity: WorldActivityDefinition = {
  id: "deep-sea",
  notebook: { name: title, icon: "rain" },
  spots: [{
    id: "diving-steps", ...launch, radius: 2.36,
    prompt: { ko: "바다 밑으로 뛰어들기", en: "Dive into the sea" },
    icon: "rain", tone: "teal",
  }],
  onInteract: (_spot, ctx) => ctx.sendEngineCommand("dive"),
  createStage: createDiveStage,
};
