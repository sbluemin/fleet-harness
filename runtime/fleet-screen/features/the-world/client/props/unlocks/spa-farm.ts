import { BATH_SALTS, BATH_SALT_MIXES_RECORD_ID, BATH_SALT_USES_RECORD_ID } from "../../activities/bath-salts/catalog.js";
import { BUBBLE_RECORD_ID } from "../../activities/bubble-play/bubble-play-copy.js";
import { LANDMARK_THOUGHTS } from "../../activities/landmark-thoughts/thoughts-catalog.js";
import { ONSEN_RECORD_ID } from "../../activities/onsen-bath/onsen-data.js";
import { SCENIC_SEATS } from "../../activities/scenic-seat/scenic-data.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { landmarks } from "../../engine/regions/sunflower/farm-layout.js";
import type { PropUnlocks } from "../contract.js";

const farm = REGION_PLACEMENTS.sunflower;

const millDoor = landmarks.find((spot) => spot.id === "sunflower-windmill")!;

export default {
  "spa-farm-lamb-towel": {
    hint: { ko: "온천탕에 한 번 앉아 보세요.", en: "Take a dip in any hot spring." },
    unlock: { kind: "record", id: ONSEN_RECORD_ID },
  },
  "spa-farm-yuzu": {
    hint: { ko: "온천에 입욕제를 한 번 풀어 보세요.", en: "Pour bath salts into a hot spring." },
    unlock: { kind: "record", id: BATH_SALT_USES_RECORD_ID },
  },
  "spa-farm-sunflower": {
    hint: { ko: "해바라기밭 숨바꼭질에서 몽글이를 한 번 찾으세요.", en: "Find a Mongle in sunflower hide-and-seek." },
    unlock: { kind: "record", id: "hide_seek:found" },
  },
  "spa-farm-marshmallow": {
    hint: { ko: "모닥불에서 마시멜로를 구워 보세요.", en: "Roast a marshmallow at the campfire." },
    unlock: { kind: "record", id: "recipe:marshmallow" },
  },
  "spa-farm-bubble-wand": {
    hint: { ko: "해바라기 농장에서 몽글이가 비눗방울을 하나 터뜨리면 얻어요.", en: "Blow bubbles at the sunflower farm until a Mongle pops one." },
    unlock: { kind: "record", id: BUBBLE_RECORD_ID },
  },
  "spa-farm-pinwheel": {
    hint: { ko: "해바라기 농장의 큰 풍차 문 앞으로 가 보세요.", en: "Walk up to the windmill door at the sunflower farm." },
    unlock: { kind: "discover", x: farm.x + millDoor.x, z: farm.z + millDoor.z, radius: 3.5 },
  },
  "spa-farm-straw-hat": {
    hint: { ko: "해바라기밭 숨바꼭질에서 몽글이를 다섯 번 찾으세요.", en: "Find a Mongle five times in sunflower hide-and-seek." },
    unlock: { kind: "record", id: "hide_seek:found", min: 5 },
  },
  "spa-farm-duck": {
    hint: { ko: "서로 다른 입욕제를 섞어 두 색 온천을 세 번 만드세요.", en: "Mix two different bath salts three times." },
    unlock: { kind: "record", id: BATH_SALT_MIXES_RECORD_ID, min: 3 },
  },
  "spa-farm-bento": {
    hint: { ko: "쉬고 있는 몽글이에게 간식을 세 번 나눠 주세요.", en: "Share snacks with resting Mongles three times." },
    unlock: { kind: "record", id: "snack_share:given", min: 3 },
  },
  "spa-farm-garland": {
    hint: { ko: "공방에서 벚꽃과 라벤더 입욕제를 두 개씩 써서 만드세요.", en: "Craft with two sakura and two lavender bath salts." },
    unlock: { kind: "craft", costs: [{ id: "bath_salt:sakura", count: 2 }, { id: "bath_salt:lavender", count: 2 }] },
  },
  "spa-farm-pail": {
    hint: { ko: "편백 입욕제 두 개와 해변에서 주운 유목 한 개로 만드세요.", en: "Craft with two hinoki bath salts and one piece of driftwood from the beach." },
    unlock: { kind: "craft", costs: [{ id: "bath_salt:hinoki", count: 2 }, { id: "drift:driftwood", count: 1 }] },
  },
  "spa-farm-glasses": {
    hint: { ko: "여덟 지역의 명당에 한 번씩 앉아 보세요.", en: "Rest at the scenic seat in each of the eight regions." },
    unlock: { kind: "all", conditions: SCENIC_SEATS.map(({ recordId }) => ({ kind: "record", id: recordId })) },
  },
  "spa-farm-bell": {
    hint: { ko: "여덟 지역의 명소에서 몽글이의 속마음을 한 번씩 들어 보세요.", en: "Hear a Mongle’s thoughts at a landmark in all eight regions." },
    unlock: { kind: "all", conditions: Object.values(LANDMARK_THOUGHTS).map(({ recordId }) => ({ kind: "record", id: recordId })) },
  },
  "spa-farm-citrus-halo": {
    hint: { ko: "공방에서 다섯 종류의 입욕제를 두 개씩 써서 만드세요.", en: "Craft with two of each of the five bath salts." },
    unlock: { kind: "craft", costs: BATH_SALTS.map(({ itemId }) => ({ id: itemId, count: 2 })) },
  },
  "spa-farm-bubble-trail": {
    hint: { ko: "온천과 농장 소품 14종을 모두 모으세요.", en: "Collect all 14 Hot Springs & Farm pieces." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
