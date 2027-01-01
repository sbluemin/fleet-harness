import { NAVAL_BASE_ENABLED } from "../../engine/regions/naval-base/layout.js";
import type { PropUnlocks } from "../contract.js";

export default {
  "harbor-bucket": {
    hint: { ko: "첫 물고기를 낚아요.", en: "Catch your first fish." },
    unlock: { kind: "record", source: "fish", id: "total" },
  },
  "harbor-skiff": {
    hint: { ko: "습지에서 물수제비를 한 번 떠요.", en: "Skip a stone in the wetland." },
    unlock: { kind: "record", id: "stone_skip:best" },
  },
  "harbor-ring": {
    hint: { ko: "습지 나룻배를 타고 노를 저어요.", en: "Row the wetland ferry on its first trip." },
    unlock: { kind: "record", id: "boat:trips" },
  },
  "harbor-crab": {
    hint: { ko: NAVAL_BASE_ENABLED ? "해군기지 남쪽 회수 경사로를 찾아가요." : "등대 항구의 모래사장을 찾아가요.", en: NAVAL_BASE_ENABLED ? "Visit the slipway south of the naval base." : "Visit the sandy beach in Lighthouse Harbor." },
    unlock: { kind: "discover", x: 361, z: 60, radius: 7 },
  },
  "harbor-starfish": {
    hint: { ko: NAVAL_BASE_ENABLED ? "회수 경사로에서 노을 불가사리를 주워요." : "모래사장에서 노을 불가사리를 주워요.", en: NAVAL_BASE_ENABLED ? "Pick up a Sunset Starfish on the slipway." : "Pick up a Sunset Starfish on the beach." },
    unlock: { kind: "record", id: "codex:shell:starfish" },
  },
  "harbor-lantern": {
    hint: { ko: NAVAL_BASE_ENABLED ? "해군기지 북쪽 신호탑 앞으로 가요." : "항구 북쪽 언덕의 등대 앞으로 가요.", en: NAVAL_BASE_ENABLED ? "Walk up to the signal tower north of the base." : "Walk up to the lighthouse north of the harbor." },
    unlock: { kind: "discover", x: 411.5, z: -86, radius: 5 },
  },
  "harbor-scallop": {
    hint: { ko: "부채가리비와 소라 고둥을 엮어요.", en: "String a Fan Scallop and a Spiral Conch together." },
    unlock: { kind: "craft", costs: [{ id: "shell:scallop", count: 1 }, { id: "shell:conch", count: 1 }] },
  },
  "harbor-bottle": {
    hint: { ko: NAVAL_BASE_ENABLED ? "회수 경사로에서 파도 소리를 병에 담아요." : "항구 해변에서 파도 소리를 병에 담아요.", en: NAVAL_BASE_ENABLED ? "Bottle the sound of waves on the slipway." : "Bottle the sound of waves on the harbor beach." },
    unlock: { kind: "record", id: "sound:waves" },
  },
  "harbor-pirate": {
    hint: { ko: "물수제비로 돌을 한 번에 5번 이상 튕겨요.", en: "Get five skips in a single throw." },
    unlock: { kind: "record", id: "stone_skip:best", min: 5 },
  },
  "harbor-creel": {
    hint: { ko: "낚시 도감에 4종을 기록해요.", en: "Log four species in the fishing guide." },
    unlock: { kind: "record", source: "fish", id: "species", min: 4 },
  },
  "harbor-gull": {
    hint: { ko: "항구에서 파도와 갈매기 소리를 모두 담아요.", en: "Bottle both harbor waves and pier seagulls." },
    unlock: { kind: "all", conditions: [{ kind: "record", id: "sound:waves" }, { kind: "record", id: "sound:seagulls" }] },
  },
  "harbor-pearl": {
    hint: { ko: "진주 대합 2개와 바다 유리조각 1개로 만들어요.", en: "Combine two Pearl Clams and one piece of Sea Glass." },
    unlock: { kind: "craft", costs: [{ id: "shell:pearl_clam", count: 2 }, { id: "drift:sea_glass", count: 1 }] },
  },
  "harbor-anchor": {
    hint: { ko: "바닷바람 유목 2개와 호박 다시마, 유리병 쪽지를 모아 만들어요.", en: "Use two pieces of driftwood, Amber Kelp and a message bottle." },
    unlock: { kind: "craft", costs: [{ id: "drift:driftwood", count: 2 }, { id: "drift:amber_kelp", count: 1 }, { id: "drift:message_bottle", count: 1 }] },
  },
  "harbor-jelly": {
    hint: { ko: "달빛 해파리를 낚아요. 밤에는 더 자주 만나요.", en: "Catch a Moonlight Jelly. They visit more often at night." },
    unlock: { kind: "record", source: "fish", id: "moon_jelly" },
  },
  "harbor-mask": {
    hint: { ko: "나룻배를 세 번 타고 돌을 한 번에 8번 이상 튕겨요.", en: "Take three ferry trips and reach eight skips in one throw." },
    unlock: { kind: "all", conditions: [{ kind: "record", id: "boat:trips", min: 3 }, { kind: "record", id: "stone_skip:best", min: 8 }] },
  },
  "harbor-captain": {
    hint: { ko: "도감에 물고기와 수집품 8종을 기록해요.", en: "Log eight catches of different kinds in the fishing guide." },
    unlock: { kind: "record", source: "fish", id: "species", min: 8 },
  },
  "harbor-wake": {
    hint: { ko: "바다와 항구 소품 16종을 모두 모아요.", en: "Collect all 16 Sea & Harbor props." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
