import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import type { ActorEmoteKind } from "../../../../character/motion/actor-presentation-policy.js";

export interface HideSeekLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export interface SunflowerHideSpot {
  readonly id: string;
  readonly regionId: WorldRegionId;
  /** Region-local offset from `REGION_PLACEMENTS.sunflower`. */
  readonly lx: number;
  readonly lz: number;
  readonly areaLabel: HideSeekLocalizedText;
  readonly clue: HideSeekLocalizedText;
}

/**
 * Barn-side hay-cart clearing (`u = 14, v = 18` in `farm-layout.ts`).
 * Coordinated to stay well clear of the farm bubble-blowing spot (`u = 30, v = 14`).
 */
export const SUNFLOWER_HIDE_SEEK_START = {
  id: "sunflower-hide-seek-start",
  regionId: "sunflower" as WorldRegionId,
  lx: -22.63,
  lz: -2.83,
  radius: 3.4,
  prompt: {
    ko: "해바라기 숨바꼭질",
    en: "Sunflower Hide & Seek",
  },
  activePrompt: {
    ko: "숨은 몽글 힌트 보기",
    en: "Check Hide & Seek Hint",
  },
} as const;

/**
 * Tucked behind the red barn wall (`u = 10, v = -4`), out of direct sight from
 * the starting signpost so distant resting monggles walk out naturally instead
 * of popping into view right in front of the player.
 */
export const SUNFLOWER_BARN_STAGING = {
  lx: -4.24,
  lz: 9.9,
} as const;

/**
 * Ten walkable hiding spots tucked inside the tall sunflower rows.
 * Every spot is validated against `farm-layout.ts` (`inField(u, v, 1.5)`,
 * `!ground.blocked`, clear of fences, bales, lamp posts, and colliders)
 * and spaced at least 16.5m from every other hiding spot.
 */
export const SUNFLOWER_HIDE_SPOTS: readonly SunflowerHideSpot[] = [
  {
    id: "central-furrow",
    regionId: "sunflower",
    lx: -15.56,
    lz: -21.21,
    areaLabel: { ko: "가운데 해바라기 고랑", en: "Center Sunflower Furrow" },
    clue: {
      ko: "농장 한가운데 해바라기 줄 사이가 유난히 바스락거려요.",
      en: "The middle rows of sunflowers are rustling softly.",
    },
  },
  {
    id: "east-bale-edge",
    regionId: "sunflower",
    lx: -41.01,
    lz: -1.41,
    areaLabel: { ko: "건초 더미 너머 밭가", en: "Rows Beyond the Hay Bales" },
    clue: {
      ko: "건초 수레 건너편 낮은 꽃밭 쪽에서 킥킥거리는 소리가 나요.",
      en: "A quiet giggle drifts from the rows past the hay cart.",
    },
  },
  {
    id: "south-terrace",
    regionId: "sunflower",
    lx: -36.77,
    lz: -28.28,
    areaLabel: { ko: "입구 아래 남쪽 꽃밭", en: "Lower Entry Sunflower Rows" },
    clue: {
      ko: "농장 들머리 가까운 키 큰 꽃잎들 사이가 흔들리고 있어요.",
      en: "Tall petals near the lower farm entry are swaying.",
    },
  },
  {
    id: "east-terrace",
    regionId: "sunflower",
    lx: -49.5,
    lz: -15.56,
    areaLabel: { ko: "동쪽 가장자리 언덕", en: "East Edge Terrace" },
    clue: {
      ko: "동쪽 울타리 안쪽 끝자락 꽃밭에서 꽃가루가 폴폴 날려요.",
      en: "Golden pollen is drifting up along the eastern edge.",
    },
  },
  {
    id: "west-mid-rows",
    regionId: "sunflower",
    lx: -8.49,
    lz: -39.6,
    areaLabel: { ko: "서쪽 비탈 해바라기밭", en: "West Slope Rows" },
    clue: {
      ko: "서쪽 비탈길 옆 빽빽한 해바라기 숲 쪽이 수상해요.",
      en: "Something is stirring in the dense rows along the west slope.",
    },
  },
  {
    id: "windmill-west",
    regionId: "sunflower",
    lx: 9.9,
    lz: -29.7,
    areaLabel: { ko: "풍차 아래 서쪽 밭", en: "Below the Windmill West Side" },
    clue: {
      ko: "풍차 날개 그림자가 스치는 서쪽 꽃밭이 들썩여요.",
      en: "The western rows under the windmill's shadow are twitching.",
    },
  },
  {
    id: "far-west-row",
    regionId: "sunflower",
    lx: 5.66,
    lz: -48.08,
    areaLabel: { ko: "서쪽 끝 햇살 고랑", en: "Far West Sunlit Furrow" },
    clue: {
      ko: "서쪽 가장자리 먼 꽃밭 끝에서 작은 발소리가 들렸어요.",
      en: "Soft footsteps echoed from the far western sunflower rows.",
    },
  },
  {
    id: "windmill-east",
    regionId: "sunflower",
    lx: 12.73,
    lz: 18.38,
    areaLabel: { ko: "풍차 뒤편 언덕 밭", en: "Hill Behind the Windmill" },
    clue: {
      ko: "풍차 뒤편 높은 언덕 해바라기 사이에 누군가 웅크려 있어요.",
      en: "Someone is tucked into the hillside rows behind the windmill.",
    },
  },
  {
    id: "upper-silo-field",
    regionId: "sunflower",
    lx: -1.41,
    lz: 35.36,
    areaLabel: { ko: "사일로 뒤 북쪽 밭", en: "North Field Behind the Silo" },
    clue: {
      ko: "사일로 뒤편 북쪽 해바라기들이 바람 없이 흔들려요.",
      en: "The sunflowers behind the silo are shaking without a breeze.",
    },
  },
  {
    id: "back-meadow",
    regionId: "sunflower",
    lx: 35.36,
    lz: 9.9,
    areaLabel: { ko: "전망대 아래 깊은 꽃밭", en: "Deep Rows Below the Lookout" },
    clue: {
      ko: "전망대 쪽으로 올라가는 깊은 해바라기밭이 바스락거려요.",
      en: "Deep rows up toward the ridge lookout are rustling.",
    },
  },
];

export const HIDE_SEEK_START_LINES: readonly HideSeekLocalizedText[] = [
  { ko: "꼭꼭 숨어라! 해바라기 사이로 숨을게!", en: "Ready or not, I'm hiding in the sunflowers!" },
  { ko: "이번엔 절대 못 찾을 데 숨어야지!", en: "Bet you won't find my spot this time!" },
  { ko: "셋 세면 출발해! 나 먼저 숨으러 간다!", en: "Count to three—I'm off to hide!" },
];

export const HIDE_SEEK_GIGGLE_LINES: readonly HideSeekLocalizedText[] = [
  { ko: "히히… 여기 꽃잎이 커서 안 보이지?", en: "Hehe… these petals cover me right up!" },
  { ko: "바스락… 쉿, 들키면 안 돼!", en: "Rustle… shh, don't peek!" },
  { ko: "어라, 발소리가 가까워지는데…!", en: "Uh-oh, footsteps are getting close…!" },
];

export const HIDE_SEEK_FOUND_LINES: readonly HideSeekLocalizedText[] = [
  { ko: "앗, 들켰다! 여기 해바라기가 제일 컸는데!", en: "Caught me! And I picked the tallest sunflowers!" },
  { ko: "와, 금방 찾았네! 다음엔 더 깊숙이 숨을래!", en: "Whoa, you found me fast! Next time I'll hide deeper!" },
  { ko: "짜잔! 딱 걸렸다! 한 판 더 할래?", en: "Ta-da! You got me! Want another round?" },
];

export const HIDE_SEEK_DUTY_RETURN_LINES: readonly HideSeekLocalizedText[] = [
  { ko: "앗, 급한 일이 생겼어! 다녀올게!", en: "Oh, duty calls! I'll be right back!" },
  { ko: "부름이 왔어! 일 끝내고 또 숨바꼭질하자!", en: "I'm needed back! Let's play again once I'm done!" },
];

export const HIDE_SEEK_FOUND_EMOTES: readonly ActorEmoteKind[] = ["star_hop", "twirl", "cheer"];

/**
 * Selects the next hiding spot while guaranteeing it differs from `lastSpotId`
 * and preferring spots not used in `recentSpotIds`.
 */
export function pickNextHideSpot(
  lastSpotId: string | null,
  recentSpotIds: readonly string[],
  rng: () => number = Math.random,
): SunflowerHideSpot {
  const recentSet = new Set(recentSpotIds);
  const freshPool = SUNFLOWER_HIDE_SPOTS.filter(
    (spot) => spot.id !== lastSpotId && !recentSet.has(spot.id),
  );
  const pool =
    freshPool.length > 0
      ? freshPool
      : SUNFLOWER_HIDE_SPOTS.filter((spot) => spot.id !== lastSpotId);
  const list = pool.length > 0 ? pool : SUNFLOWER_HIDE_SPOTS;
  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * list.length);
  return list[idx]!;
}

export function pickHideSeekLine(
  lines: readonly HideSeekLocalizedText[],
  roundNumber: number,
  locale: string | undefined,
): string {
  const entry = lines[Math.abs(roundNumber) % lines.length]!;
  return locale === "en" ? entry.en : entry.ko;
}

export function pickHideSeekText(
  text: HideSeekLocalizedText,
  locale: string | undefined,
): string {
  return locale === "en" ? text.en : text.ko;
}
