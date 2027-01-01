import { besideTrail } from "../../engine/regions/alpine/alpine-layout.js";
import { point } from "../../engine/regions/sunflower/farm-layout.js";
import { hill } from "../../engine/regions/maple/maple-layout.js";
import { local } from "../../engine/regions/wetland/marsh-layout.js";
import type { RegionPoint, WorldRegionId } from "../../engine/regions/region-contract.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import type { ActivityLocalizedText } from "../activity-contract.js";

export const STAR_RECORD = "stele:shards";
export const trailTitle = { ko: "여덟 지역 이야기", en: "Tale of eight regions" };

function chapter(region: WorldRegionId, at: RegionPoint, start: RegionPoint, story: ActivityLocalizedText) {
  const center = REGION_PLACEMENTS[region];
  return {
    region, story,
    x: center.x + at.x, z: center.z + at.z,
    startX: center.x + start.x, startZ: center.z + start.z,
  };
}

export const chapters = [
  chapter("forest", { x: 42, z: -30 }, { x: 38.5, z: -27 }, {
    ko: "여섯 비석의 문양을 따라 수호상이 눈을 떴다. “별 하나가 깨져 흩어졌단다. 붉은 협곡에 첫 노랫소리가 닿았어.”",
    en: "The six carvings woke the guardian. “A star broke apart. Its first note reached the red canyon.”",
  }),
  chapter("canyon", { x: 10, z: -53 }, { x: 14, z: -51 }, {
    ko: "메아리가 내 말 대신 노래를 돌려준다. 높은 음 하나가 눈 덮인 고산 꼭대기에 걸렸다.",
    en: "The echo answers with a song. One high note catches in the snowy peaks.",
  }),
  chapter("alpine", besideTrail(35, 0.6), besideTrail(30.8, 0), {
    ko: "얼음 속 조각이 아직 따뜻하다. 녹은 물 한 방울이 버섯숲 온천까지 굴러간다.",
    en: "The fragment inside the ice is still warm. A drop of meltwater rolls toward the mushroom springs.",
  }),
  chapter("springs", { x: 11, z: 32 }, { x: 15.6, z: 32 }, {
    ko: "온천 김이 걷히자 물 위에 빛 하나가 남았다. 저 멀리 반딧불 습지에서 같은 빛이 깜박인다.",
    en: "The steam clears. A light on the water blinks in time with the fireflies in the marsh.",
  }),
  chapter("wetland", local(38, 0.4), local(42.5, 0), {
    ko: "반딧불이 줄지어 물길을 비춘다. 물길 끝에 해바라기가 동그랗게 피었다.",
    en: "Fireflies light a path along the water. A ring of sunflowers blooms at the far end.",
  }),
  chapter("sunflower", point(-4, 47), point(-3.5, 51.5), {
    ko: "해바라기 한 송이만 바다를 바라본다. 고개를 돌린 쪽에서 해군기지의 뱃고동이 울렸다.",
    en: "One sunflower faces the waves. A ship sounds its horn at the naval base.",
  }),
  chapter("harbor", { x: 42, z: -29.5 }, { x: 37.5, z: -30 }, {
    ko: "낡은 배의 나침반이 북쪽 대신 단풍 천문대를 가리킨다. 마지막 조각이 우리를 기다린다.",
    en: "An old compass points to the maple observatory, where the last fragment waits.",
  }),
  chapter("maple", hill(0, 5), hill(0, 9.5), {
    ko: "여덟 조각이 천문대 위로 떠올라 길을 잇는다. 하늘에 다시 걸린 별이 우리가 지나온 길을 노래한다.",
    en: "Eight fragments rise above the observatory. A new constellation sings of the road we took together.",
  }),
];

export function nextChapter(count: number) {
  return chapters[Math.min(count, chapters.length - 1)]!;
}
