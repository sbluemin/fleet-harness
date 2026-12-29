import type { PropUnlocks } from "../contract.js";

export default {
  "forest-snow-scarlet-cap": {
    hint: { ko: "온천 버섯숲에서 주홍 갓버섯을 따세요.", en: "Pick a Scarlet Cap in the hot springs forest." },
    unlock: { kind: "record", id: "codex:mushroom:scarlet" },
  },
  "forest-snow-pom-hat": {
    hint: { ko: "고산에서 눈썰매 코스 하나를 완주하세요.", en: "Finish any alpine sled course." },
    unlock: { kind: "record", id: "sled:runs" },
  },
  "forest-snow-leaf-specs": {
    hint: { ko: "비취 이슬버섯과 황금 단풍버섯을 하나씩 모아 만드세요.", en: "Craft with one Jade Dewcap and one Golden Chanterelle." },
    unlock: {
      kind: "craft",
      costs: [
        { id: "mushroom:jade", count: 1 },
        { id: "mushroom:amber", count: 1 },
      ],
    },
  },
  "forest-snow-glacier-goggles": {
    hint: { ko: "정상에서 눈썰매를 타고 산길 본선 코스를 완주하세요.", en: "Finish the Main Alpine Trail from the summit." },
    unlock: { kind: "record", id: "sled:summit_trail_best_ds" },
  },
  "forest-snow-dawn-rune": {
    hint: { ko: "숲 비석터 남서쪽에서 첫 번째 비석을 읽으세요.", en: "Read the first stele in the southwest of the forest ruins." },
    unlock: { kind: "record", id: "stele:dawn_root" },
  },
  "forest-snow-pinecone": {
    hint: { ko: "고산 돌탑에 돌을 5개 쌓으세요.", en: "Stack 5 stones on the alpine cairn." },
    unlock: { kind: "record", id: "stone_tower:best", min: 5 },
  },
  "forest-snow-ridge-pack": {
    hint: { ko: "고산 돌탑에 돌을 14개 쌓으세요.", en: "Stack 14 stones on the alpine cairn." },
    unlock: { kind: "record", id: "stone_tower:best", min: 14 },
  },
  "forest-snow-red-sled": {
    hint: { ko: "정상과 대피소에서 산길과 서쪽 활강로를 각각 완주하세요.", en: "Finish both the trail and the west chute from each launch point." },
    unlock: {
      kind: "all",
      conditions: [
        { kind: "record", id: "sled:summit_trail_best_ds" },
        { kind: "record", id: "sled:summit_chute_best_ds" },
        { kind: "record", id: "sled:shelter_trail_best_ds" },
        { kind: "record", id: "sled:shelter_chute_best_ds" },
      ],
    },
  },
  "forest-snow-acorn": {
    hint: { ko: "주홍 갓버섯과 황금 단풍버섯을 두 개씩 모아 만드세요.", en: "Craft with two Scarlet Caps and two Golden Chanterelles." },
    unlock: {
      kind: "craft",
      costs: [
        { id: "mushroom:scarlet", count: 2 },
        { id: "mushroom:amber", count: 2 },
      ],
    },
  },
  "forest-snow-echo-horn": {
    hint: { ko: "협곡 현수교 한가운데에서 메아리를 들어 보세요.", en: "Call out from the center of the canyon suspension bridge." },
    unlock: { kind: "record", id: "echo:bridge_span" },
  },
  "forest-snow-guardian-staff": {
    hint: { ko: "수호자까지 숲의 비석 이야기 여섯 장을 모두 읽으세요.", en: "Read all six stele chapters, including the guardian’s story." },
    unlock: {
      kind: "all",
      conditions: [
        { kind: "record", id: "stele:dawn_root" },
        { kind: "record", id: "stele:gate_oath" },
        { kind: "record", id: "stele:moss_lamp" },
        { kind: "record", id: "stele:tower_seed" },
        { kind: "record", id: "stele:wind_sleep" },
        { kind: "record", id: "stele:guardian_heart" },
      ],
    },
  },
  "forest-snow-squirrel": {
    hint: { ko: "밤에만 피는 두 종을 포함해 버섯 도감 여섯 칸을 채우세요.", en: "Find all six mushrooms, including the two that bloom at night." },
    unlock: {
      kind: "all",
      conditions: [
        { kind: "record", id: "codex:mushroom:scarlet" },
        { kind: "record", id: "codex:mushroom:amber" },
        { kind: "record", id: "codex:mushroom:jade" },
        { kind: "record", id: "codex:mushroom:violet" },
        { kind: "record", id: "codex:mushroom:moonlight" },
        { kind: "record", id: "codex:mushroom:starlight" },
      ],
    },
  },
  "forest-snow-resonance": {
    hint: { ko: "협곡의 여섯 곳에서 모두 메아리를 들어 보세요.", en: "Hear the echoes at all six canyon spots." },
    unlock: {
      kind: "all",
      conditions: [
        { kind: "record", id: "echo:bridge_span" },
        { kind: "record", id: "echo:falls_basin" },
        { kind: "record", id: "echo:stone_arch" },
        { kind: "record", id: "echo:west_overlook" },
        { kind: "record", id: "echo:pillar_ring" },
        { kind: "record", id: "echo:south_pillars" },
      ],
    },
  },
  "forest-snow-button": {
    hint: { ko: "온천 버섯숲 입구의 버섯 도감 안내대로 다가가세요.", en: "Approach the mushroom guide stand at the hot springs forest entrance." },
    unlock: { kind: "discover", x: -287, z: -266, radius: 3.4 },
  },
  "forest-snow-maple-frost": {
    hint: { ko: "숲과 설산 소품 14종을 모두 모으세요.", en: "Collect all 14 Forest & Snow pieces." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
