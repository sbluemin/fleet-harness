import { NAVAL_BASE_ENABLED } from "../../engine/regions/naval-base/layout.js";
import type { PropUnlocks } from "../contract.js";

export default {
  "sky-cloud-pack": {
    hint: { ko: "비 오는 날 연잎 우산을 펼쳐 보세요.", en: "Open your leaf umbrella in the rain." },
    unlock: { kind: "record", source: "stamp", id: "rain_umbrella_walk" },
  },
  "sky-rainbow-scarf": {
    hint: { ko: "비가 그치면 무지개 끝을 찾아가세요.", en: "Find the rainbow’s end after the rain." },
    unlock: { kind: "record", id: "rainbow_end:found" },
  },
  "sky-snow-pendant": {
    hint: { ko: NAVAL_BASE_ENABLED ? "눈 오는 날 해군기지 뜰에서 눈사람을 완성하세요." : "눈 오는 날 광장에서 눈사람을 완성하세요.", en: NAVAL_BASE_ENABLED ? "Build a snowman in the naval base courtyard." : "Build a snowman in the snowy plaza." },
    unlock: { kind: "record", id: "snowman:built" },
  },
  "sky-moon-pin": {
    hint: { ko: "단풍 천문대의 망원경 곁을 살펴보세요.", en: "Look beside the telescope at Maple Observatory." },
    unlock: { kind: "discover", x: 282.8, z: -299.8, radius: 4 },
  },
  "sky-star-specs": {
    hint: { ko: "천문대의 겨울 하늘에 첫 별자리를 새기세요.", en: "Chart the first constellation in the winter sky." },
    unlock: { kind: "record", id: "constellation:winter-1" },
  },
  "sky-petal-fan": {
    hint: { ko: "온천의 벚꽃 입욕제로 가리비를 물들여 보세요.", en: "Dye a fan scallop with sakura bath salt from the springs." },
    unlock: { kind: "craft", costs: [{ id: "bath_salt:sakura", count: 1 }, { id: "shell:scallop", count: 1 }] },
  },
  "sky-star-lamp": {
    hint: { ko: "항구의 바다 유리조각에 달빛을 담으세요.", en: "Catch moonlight in sea glass from the harbor." },
    unlock: { kind: "craft", costs: [{ id: "drift:sea_glass", count: 1 }, { id: "bath_salt:moon_mineral", count: 1 }] },
  },
  "sky-telescope": {
    hint: { ko: "항해 수첩에 도장 네 개를 모으세요.", en: "Earn four stamps in the voyage log." },
    unlock: { kind: "record", source: "stamp", id: "total", min: 4 },
  },
  "sky-wizard-hat": {
    hint: { ko: "노을 불가사리와 보랏빛 입욕제로 고깔을 꾸며 보세요.", en: "Trim your hat with a sunset starfish and lavender salts." },
    unlock: { kind: "craft", costs: [{ id: "shell:starfish", count: 1 }, { id: "bath_salt:lavender", count: 2 }] },
  },
  "sky-aurora-wings": {
    hint: { ko: "황금 하늘 고리를 세 번 연속 통과하세요.", en: "Fly through three golden sky rings in a row." },
    unlock: { kind: "record", source: "stamp", id: "sky_ring_combo" },
  },
  "sky-diadem": {
    hint: { ko: "네 계절의 하늘마다 첫 별자리를 하나씩 남기세요.", en: "Chart the first constellation in each of the four seasons." },
    unlock: { kind: "all", conditions: [
      { kind: "record", id: "constellation:spring-1" },
      { kind: "record", id: "constellation:summer-1" },
      { kind: "record", id: "constellation:autumn-1" },
      { kind: "record", id: "constellation:winter-1" },
    ] },
  },
  "sky-comet": {
    hint: { ko: "무지개 끝을 세 번 찾아가세요.", en: "Find the rainbow’s end three times." },
    unlock: { kind: "record", id: "rainbow_end:found", min: 3 },
  },
  "sky-galaxy": {
    hint: { ko: "밤하늘과 날씨 소품 열두 개를 모두 모으세요.", en: "Collect all twelve Night Sky & Weather pieces." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
