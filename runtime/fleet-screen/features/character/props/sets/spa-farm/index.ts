import { BATH_SALTS, BATH_SALT_MIXES_RECORD_ID, BATH_SALT_USES_RECORD_ID } from "../../../../the-world/client/activities/bath-salts/catalog.js";
import { BUBBLE_RECORD_ID } from "../../../../the-world/client/activities/bubble-play/bubble-play-copy.js";
import { LANDMARK_THOUGHTS } from "../../../../the-world/client/activities/landmark-thoughts/thoughts-catalog.js";
import { ONSEN_RECORD_ID } from "../../../../the-world/client/activities/onsen-bath/onsen-data.js";
import { SCENIC_SEATS } from "../../../../the-world/client/activities/scenic-seat/scenic-data.js";
import { REGION_PLACEMENTS } from "../../../../the-world/client/engine/regions/region-layout.js";
import { landmarks } from "../../../../the-world/client/engine/regions/sunflower/farm-layout.js";
import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const farm = REGION_PLACEMENTS.sunflower;
const millDoor = landmarks.find((spot) => spot.id === "sunflower-windmill")!;

export default {
  id: "spa-farm",
  name: { ko: "온천과 농장", en: "Hot Springs & Farm" },
  props: [
    {
      id: "spa-farm-lamb-towel", slot: "head", rarity: "common", model: "lamb-towel.glb",
      name: { ko: "양머리 수건", en: "Lamb towel" },
      description: { ko: "파란 줄무늬 수건을 돌돌 말아 양 뿔 두 개를 만들었어요.", en: "A blue-striped towel rolled into two little horns." },
      hint: { ko: "온천탕에 한 번 앉아 보세요.", en: "Take a dip in any hot spring." },
      unlock: { kind: "record", id: ONSEN_RECORD_ID },
    },
    {
      id: "spa-farm-yuzu", slot: "head", rarity: "common", model: "yuzu.glb",
      name: { ko: "머리 위 유자", en: "Balancing yuzu" },
      description: { ko: "고개를 끄덕이면 풋잎 사이로 유자 향이 퍼져요.", en: "Each nod releases a little citrus scent." },
      hint: { ko: "온천에 입욕제를 한 번 풀어 보세요.", en: "Pour bath salts into a hot spring." },
      unlock: { kind: "record", id: BATH_SALT_USES_RECORD_ID },
    },
    {
      id: "spa-farm-sunflower", slot: "head", rarity: "common", model: "sunflower.glb",
      name: { ko: "해바라기 모자", en: "Sunflower bonnet" },
      description: { ko: "꽃밭에 숨을 때는 노란 꽃잎을 눈썹까지 푹 눌러 써요.", en: "A petal brim for hiding in plain sight." },
      hint: { ko: "해바라기밭 숨바꼭질에서 몽글이를 한 번 찾으세요.", en: "Find a Mongle in sunflower hide-and-seek." },
      unlock: { kind: "record", id: "hide_seek:found" },
    },
    {
      id: "spa-farm-marshmallow", slot: "hand", rarity: "common", model: "marshmallow.glb",
      name: { ko: "마시멜로 꼬치", en: "Marshmallow skewer" },
      description: { ko: "맨 위는 노릇노릇, 가운데는 방긋 웃고 있어요.", en: "Toasty on top, all smiles in the middle." },
      hint: { ko: "모닥불에서 마시멜로를 구워 보세요.", en: "Roast a marshmallow at the campfire." },
      unlock: { kind: "record", id: "recipe:marshmallow" },
    },
    {
      id: "spa-farm-bubble-wand", slot: "hand", rarity: "common", model: "bubble-wand.glb",
      name: { ko: "비눗방울 막대", en: "Bubble wand" },
      description: { ko: "하늘빛 고리에 떠나기 아쉬운 방울 셋이 매달렸어요.", en: "Three bubbles cling to the sky-blue hoop." },
      hint: { ko: "해바라기 농장에서 몽글이가 비눗방울을 하나 터뜨리면 얻어요.", en: "Blow bubbles at the sunflower farm until a Mongle pops one." },
      unlock: { kind: "record", id: BUBBLE_RECORD_ID },
    },
    {
      id: "spa-farm-pinwheel", slot: "hand", rarity: "rare", model: "pinwheel.glb",
      name: { ko: "풍차 바람개비", en: "Farm pinwheel" },
      description: { ko: "풍차지기가 색종이 네 장을 접어 만든 작은 풍차예요.", en: "The miller folded four sheets of bright paper into a tiny windmill." },
      hint: { ko: "해바라기 농장의 큰 풍차 문 앞으로 가 보세요.", en: "Walk up to the windmill door at the sunflower farm." },
      unlock: { kind: "discover", x: farm.x + millDoor.x, z: farm.z + millDoor.z, radius: 3.5 },
    },
    {
      id: "spa-farm-straw-hat", slot: "head", rarity: "rare", model: "straw-hat.glb",
      name: { ko: "농부 밀짚모자", en: "Farmer’s straw hat" },
      description: { ko: "넓은 챙에 앉은 들꽃 한 송이가 빨간 띠를 붙잡고 있어요.", en: "A single daisy pins the red band to the wide brim." },
      hint: { ko: "해바라기밭 숨바꼭질에서 몽글이를 다섯 번 찾으세요.", en: "Find a Mongle five times in sunflower hide-and-seek." },
      unlock: { kind: "record", id: "hide_seek:found", min: 5 },
    },
    {
      id: "spa-farm-duck", slot: "buddy", rarity: "rare", model: "duck.glb", offset: [0, 0.06, 0],
      name: { ko: "고무 오리 친구", en: "Rubber duck pal" },
      description: { ko: "두 빛깔 물결을 타고 온 오리가 이제 어디든 따라와요.", en: "This duck rode in on two-tone waves and decided to stay." },
      hint: { ko: "서로 다른 입욕제를 섞어 두 색 온천을 세 번 만드세요.", en: "Mix two different bath salts three times." },
      unlock: { kind: "record", id: BATH_SALT_MIXES_RECORD_ID, min: 3 },
    },
    {
      id: "spa-farm-bento", slot: "back", rarity: "rare", model: "bento.glb",
      name: { ko: "도시락 보자기", en: "Picnic bundle" },
      description: { ko: "친구 몫까지 꼭꼭 싸서 꽃무늬 보자기로 묶었어요.", en: "A floral wrap with enough lunch for a friend." },
      hint: { ko: "쉬고 있는 몽글이에게 간식을 세 번 나눠 주세요.", en: "Share snacks with resting Mongles three times." },
      unlock: { kind: "record", id: "snack_share:given", min: 3 },
    },
    {
      id: "spa-farm-garland", slot: "neck", rarity: "rare", model: "garland.glb",
      name: { ko: "꽃목걸이", en: "Flower garland" },
      description: { ko: "하얀 꽃 사이에 빨간 꽃을 엮어 봄 향기를 담았어요.", en: "A red bloom nestled between white blossoms." },
      hint: { ko: "공방에서 벚꽃과 라벤더 입욕제를 두 개씩 써서 만드세요.", en: "Craft with two sakura and two lavender bath salts." },
      unlock: { kind: "craft", costs: [{ id: "bath_salt:sakura", count: 2 }, { id: "bath_salt:lavender", count: 2 }] },
    },
    {
      id: "spa-farm-pail", slot: "back", rarity: "rare", model: "pail.glb",
      name: { ko: "나무통 등짐", en: "Cypress pail" },
      description: { ko: "편백 향이 나는 나무통에 유자 한 알이 동동 떠요.", en: "A yuzu bobs in a pail scented with cypress." },
      hint: { ko: "편백 입욕제 두 개와 해변에서 주운 유목 한 개로 만드세요.", en: "Craft with two hinoki bath salts and one piece of driftwood from the beach." },
      unlock: { kind: "craft", costs: [{ id: "bath_salt:hinoki", count: 2 }, { id: "drift:driftwood", count: 1 }] },
    },
    {
      id: "spa-farm-glasses", slot: "face", rarity: "epic", model: "glasses.glb",
      name: { ko: "동글 안경", en: "Round spectacles" },
      description: { ko: "동그란 두 알에 여덟 곳의 풍경이 비쳐요.", en: "Eight views reflected in two round lenses." },
      hint: { ko: "여덟 지역의 명당에 한 번씩 앉아 보세요.", en: "Rest at the scenic seat in each of the eight regions." },
      unlock: { kind: "all", conditions: SCENIC_SEATS.map(({ recordId }) => ({ kind: "record", id: recordId })) },
    },
    {
      id: "spa-farm-bell", slot: "neck", rarity: "epic", model: "bell.glb",
      name: { ko: "방울 목걸이", en: "Ribbon bell" },
      description: { ko: "몽글이가 들려준 속마음을 금빛 방울에 간직해요.", en: "A golden bell that keeps your friends’ secrets." },
      hint: { ko: "여덟 지역의 명소에서 몽글이의 속마음을 한 번씩 들어 보세요.", en: "Hear a Mongle’s thoughts at a landmark in all eight regions." },
      unlock: { kind: "all", conditions: Object.values(LANDMARK_THOUGHTS).map(({ recordId }) => ({ kind: "record", id: recordId })) },
    },
    {
      id: "spa-farm-citrus-halo", slot: "halo", rarity: "legendary", model: "citrus-halo.glb",
      name: { ko: "유자꽃 물보라", en: "Yuzu blossom halo" },
      description: { ko: "온천 물보라가 둥글게 맺혀 유자꽃이 피었어요.", en: "Yuzu blossoms float on a ring of spring water." },
      hint: { ko: "공방에서 다섯 종류의 입욕제를 두 개씩 써서 만드세요.", en: "Craft with two of each of the five bath salts." },
      unlock: { kind: "craft", costs: BATH_SALTS.map(({ itemId }) => ({ id: itemId, count: 2 })) },
    },
    {
      id: "spa-farm-bubble-trail", slot: "trail", rarity: "legendary", model: "bubble-trail.glb",
      name: { ko: "비눗방울 발자취", en: "Bubble trail" },
      description: { ko: "한 걸음마다 알록달록한 방울이 발끝에서 피어나요.", en: "A cluster of bright bubbles blooms with every step." },
      hint: { ko: "온천과 농장 소품 14종을 모두 모으세요.", en: "Collect all 14 Hot Springs & Farm pieces." },
      unlock: { kind: "complete" },
    },
  ],
} satisfies WorldPropSet;
