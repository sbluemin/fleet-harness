import { GUARDIAN, STELES, STELE_STONES } from "../../engine/regions/forest/forest-layout.js";
import type { WorldIconName, WorldIconTone } from "../../surfaces/world-icons.js";

/**
 * 유적의 숲 — 「비석 이야기 (Stele Story)」 데이터·자리·기록 헬퍼.
 *
 * `STELE_STONES`(다섯 비석)과 `GUARDIAN`(잠든 돌 수호상)에 새겨진 여섯 문양을
 * 하나씩 찾아 옛이야기를 잇는다. 공용 `activityRecords`의 `stele:<slug>` 키만 사용한다.
 */

export const STELE_STORY_ACTIVITY_ID = "stele-story" as const;

export interface SteleLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export type SteleSlug =
  | "dawn_root"
  | "gate_oath"
  | "moss_lamp"
  | "tower_seed"
  | "wind_sleep"
  | "guardian_heart";

export type SteleGlyphKind = "root" | "arch" | "lamp" | "tower" | "wave" | "guardian";

export interface SteleChapterSpec {
  readonly index: number;
  readonly slug: SteleSlug;
  readonly recordId: `stele:${SteleSlug}`;
  readonly spotId: string;
  readonly glyph: SteleGlyphKind;
  readonly isGuardian: boolean;
  /** 비석/수호상 본체의 지역 기준 좌표(3D 문양 부착 기준). */
  readonly stoneX: number;
  readonly stoneZ: number;
  readonly stoneYaw: number;
  readonly stoneScale: number;
  /** 플레이어가 마주 서서 상호작용하는 지역 기준 좌표(충돌체 바깥 앞면). */
  readonly lx: number;
  readonly lz: number;
  readonly radius: number;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly prompt: SteleLocalizedText;
  readonly title: SteleLocalizedText;
  readonly locationLabel: SteleLocalizedText;
  readonly glyphName: SteleLocalizedText;
  readonly verse: SteleLocalizedText;
  /** 아직 찾지 못한 상태에서 다른 비석을 볼 때 보여 줄 탐색 단서. */
  readonly clue: SteleLocalizedText;
}

export interface SteleRecordOp {
  readonly id: `stele:${SteleSlug}`;
  readonly mode: "set";
  readonly value: 1;
}

function steleFrontPoint(stoneIndex: number): {
  readonly stoneX: number;
  readonly stoneZ: number;
  readonly stoneYaw: number;
  readonly stoneScale: number;
  readonly lx: number;
  readonly lz: number;
} {
  const stone = STELE_STONES[stoneIndex]!;
  // Three.js makeRotationY(yaw)에서 로컬 +Z 정면 벡터는 (sin(yaw), cos(yaw))다.
  const frontOffset = stone.scale * 0.45 + 0.85;
  return {
    stoneX: stone.x,
    stoneZ: stone.z,
    stoneYaw: stone.yaw,
    stoneScale: stone.scale,
    lx: Number((stone.x + Math.sin(stone.yaw) * frontOffset).toFixed(2)),
    lz: Number((stone.z + Math.cos(stone.yaw) * frontOffset).toFixed(2)),
  };
}

function guardianFrontPoint(): {
  readonly stoneX: number;
  readonly stoneZ: number;
  readonly stoneYaw: number;
  readonly stoneScale: number;
  readonly lx: number;
  readonly lz: number;
} {
  // 돌 수호상 충돌체 반경은 2.6m이며 북서쪽 길(forest-guardian: 42, -30)을 바라본다.
  const frontOffset = 4.2;
  return {
    stoneX: GUARDIAN.x,
    stoneZ: GUARDIAN.z,
    stoneYaw: GUARDIAN.yaw,
    stoneScale: 4.2,
    lx: Number((GUARDIAN.x + Math.sin(GUARDIAN.yaw) * frontOffset).toFixed(2)),
    lz: Number((GUARDIAN.z + Math.cos(GUARDIAN.yaw) * frontOffset).toFixed(2)),
  };
}

export const STELE_CLEARING_CENTER = { x: STELES.x, z: STELES.z, r: STELES.r } as const;

export const STELE_CHAPTERS: readonly SteleChapterSpec[] = [
  {
    index: 0,
    slug: "dawn_root",
    recordId: "stele:dawn_root",
    spotId: "stele-dawn-root",
    glyph: "root",
    isGuardian: false,
    ...steleFrontPoint(0),
    radius: 2.8,
    icon: "scroll",
    tone: "amber",
    prompt: { ko: "E · 첫 번째 비석 문양 읽기", en: "E · Read the First Stele Glyph" },
    title: { ko: "제1장 · 쌍둥이 뿌리의 문", en: "Chapter I · Gate of Twin Roots" },
    locationLabel: { ko: "비석터 남서쪽 비석", en: "Southwest Stele" },
    glyphName: { ko: "뿌리 문양", en: "Root Sigil" },
    verse: {
      ko: "숲이 처음 자라던 아침, 두 거목이 어귀에 나란히 서서 뿌리를 맞잡았다. 길을 잃은 이가 들어서면 나무 그늘이 먼저 발걸음을 늦추어 주었다.",
      en: "On the morning the forest first woke, twin giants stood side by side at the entrance and clasped their roots, slowing the steps of every weary traveler.",
    },
    clue: {
      ko: "비석터로 들어서면 가장 먼저 마주하는 남서쪽 비석에 뿌리 문양이 새겨져 있다.",
      en: "The root sigil waits on the southwest stele just inside the clearing.",
    },
  },
  {
    index: 1,
    slug: "gate_oath",
    recordId: "stele:gate_oath",
    spotId: "stele-gate-oath",
    glyph: "arch",
    isGuardian: false,
    ...steleFrontPoint(1),
    radius: 2.8,
    icon: "scroll",
    tone: "amber",
    prompt: { ko: "E · 두 번째 비석 문양 읽기", en: "E · Read the Second Stele Glyph" },
    title: { ko: "제2장 · 반쯤 열린 돌문", en: "Chapter II · The Half-Open Arch" },
    locationLabel: { ko: "비석터 남쪽 큰 비석", en: "Tall Southern Stele" },
    glyphName: { ko: "아치 문양", en: "Keystone Sigil" },
    verse: {
      ko: "오랜 바람에 돌문의 오른쪽 홍예석이 무너졌을 때, 숲의 사람들은 다시 쌓지 않았다. 왼쪽은 들어오는 이를 맞고, 열린 오른쪽으로는 바람과 별빛이 드나들게 두었다.",
      en: "When the right archstones of the gate fell to old winds, the forest keepers left them lying—one half to welcome guests, the open side for breeze and starlight.",
    },
    clue: {
      ko: "비석터 남쪽에서 가장 키가 큰 비석 표면에 돌문의 문양이 남아 있다.",
      en: "Look to the tallest monolith on the southern edge of the stele ring.",
    },
  },
  {
    index: 2,
    slug: "moss_lamp",
    recordId: "stele:moss_lamp",
    spotId: "stele-moss-lamp",
    glyph: "lamp",
    isGuardian: false,
    ...steleFrontPoint(2),
    radius: 2.8,
    icon: "sparkle",
    tone: "teal",
    prompt: { ko: "E · 세 번째 비석 문양 읽기", en: "E · Read the Third Stele Glyph" },
    title: { ko: "제3장 · 이끼 길의 작은 등불", en: "Chapter III · Lanterns of Glowmoss" },
    locationLabel: { ko: "비석터 동쪽 비석", en: "Eastern Stele" },
    glyphName: { ko: "등불 문양", en: "Lantern Sigil" },
    verse: {
      ko: "해가 기울면 옛길 굽이마다 빛버섯이 조용히 눈을 뜬다. 서두르는 불빛이 아니라, 천천히 걷는 발밑만 다정하게 비추는 숲의 작은 약속이다.",
      en: "At dusk, pale glow-mushrooms open along every bend of the old road—never rushing the traveler, lighting only the next quiet step underfoot.",
    },
    clue: {
      ko: "비석터 동쪽 가장자리, 빛버섯이 가까운 비석에서 은은한 문양이 반짝인다.",
      en: "On the eastern rim of the clearing, a lantern sigil glimmers beside the glow-mushrooms.",
    },
  },
  {
    index: 3,
    slug: "tower_seed",
    recordId: "stele:tower_seed",
    spotId: "stele-tower-seed",
    glyph: "tower",
    isGuardian: false,
    ...steleFrontPoint(3),
    radius: 2.8,
    icon: "scroll",
    tone: "moss",
    prompt: { ko: "E · 네 번째 비석 문양 읽기", en: "E · Read the Fourth Stele Glyph" },
    title: { ko: "제4장 · 탑 꼭대기의 씨앗", en: "Chapter IV · Seed Atop the Tower" },
    locationLabel: { ko: "비석터 북서쪽 낮은 비석", en: "Low Northwest Stele" },
    glyphName: { ko: "탑과 잎 문양", en: "Spire Sigil" },
    verse: {
      ko: "언덕 위 석탑이 비바람에 금이 갔을 때, 새 한 마리가 꼭대기에 씨앗을 떨어뜨렸다. 자라난 나무의 뿌리가 돌담을 껴안아 탑은 끝내 무너지지 않았다.",
      en: "When the hilltop tower cracked in old storms, a bird dropped a single seed at its crown; its roots wrapped the masonry and kept the ancient stones standing.",
    },
    clue: {
      ko: "비석터 북서쪽의 아담한 비석에 탑과 나무가 어우러진 문양이 숨어 있다.",
      en: "Check the low mossy stele on the northwest side of the clearing.",
    },
  },
  {
    index: 4,
    slug: "wind_sleep",
    recordId: "stele:wind_sleep",
    spotId: "stele-wind-sleep",
    glyph: "wave",
    isGuardian: false,
    ...steleFrontPoint(4),
    radius: 2.8,
    icon: "scroll",
    tone: "cerulean",
    prompt: { ko: "E · 다섯 번째 비석 문양 읽기", en: "E · Read the Fifth Stele Glyph" },
    title: { ko: "제5장 · 잠든 이에게 남긴 글", en: "Chapter V · Words for the Sleeper" },
    locationLabel: { ko: "비석터 북쪽 비석", en: "Northern Stele" },
    glyphName: { ko: "바람결 문양", en: "Windwave Sigil" },
    verse: {
      ko: "다섯 비석이 노래를 마친 날, 숲을 지키던 돌 수호상은 북쪽 아치 너머에 앉아 조용히 눈을 감았다. 언젠가 여섯 조각을 모두 이을 발걸음이 다가오기를 기다리며.",
      en: "When the five stones finished their song, the stone guardian sat beyond the northern arch and closed its eyes, waiting for footsteps that would mend the tale.",
    },
    clue: {
      ko: "비석터 북쪽 길목을 향한 비석이 다음 갈림길의 이야기를 품고 있다.",
      en: "The northernmost stele in the ring faces the path leading deeper into the woods.",
    },
  },
  {
    index: 5,
    slug: "guardian_heart",
    recordId: "stele:guardian_heart",
    spotId: "stele-guardian-heart",
    glyph: "guardian",
    isGuardian: true,
    ...guardianFrontPoint(),
    radius: 4.2,
    icon: "sparkle",
    tone: "brass",
    prompt: { ko: "E · 돌 수호상의 마지막 문양 읽기", en: "E · Read the Guardian's Final Glyph" },
    title: { ko: "제6장 · 잠든 돌 수호상의 축복", en: "Chapter VI · Blessing of the Sleeping Guardian" },
    locationLabel: { ko: "북쪽 아치 너머 돌 수호상", en: "Sleeping Stone Guardian" },
    glyphName: { ko: "수호의 별 문양", en: "Guardian Star Sigil" },
    verse: {
      ko: "“기억해 준 이여, 이 숲의 돌과 뿌리와 등불은 언제나 네가 쉬어 갈 자리로 남아 있다. 바쁜 날에도 이곳의 시간은 천천히 흐르리라.”",
      en: "“To the one who remembered: the stones, roots, and lanterns of this forest remain your quiet shelter. Even on hurried days, time walks gently here.”",
    },
    clue: {
      ko: "비석터 북쪽 작은 돌 아치를 지나 숲길 끝으로 걸어가면, 눈 감은 돌 수호상의 이마에 마지막 조각이 남아 있다.",
      en: "Follow the trail north through the small ruin arch to find the final glyph upon the sleeping stone guardian.",
    },
  },
];

export const STELE_EPILOGUE = {
  title: {
    ko: "이어진 유적의 숲 옛이야기",
    en: "The Restored Chronicle of the Ruined Forest",
  },
  body: {
    ko: "쌍둥이 거목의 뿌리에서 시작해 반쯤 열린 돌문과 빛버섯 옛길, 씨앗이 지켜 낸 고대 탑을 지나 잠든 돌 수호상까지 — 여섯 문양이 모두 하나의 이야기로 이어졌다.",
    en: "From the twin giants' roots through the half-open gate, the glow-mushroom road, and the seed-bound tower to the sleeping guardian—all six ancient glyphs now speak as one story.",
  },
} as const;

export const STELE_CHAPTER_BY_SLUG: Readonly<Record<SteleSlug, SteleChapterSpec>> = {
  dawn_root: STELE_CHAPTERS[0]!,
  gate_oath: STELE_CHAPTERS[1]!,
  moss_lamp: STELE_CHAPTERS[2]!,
  tower_seed: STELE_CHAPTERS[3]!,
  wind_sleep: STELE_CHAPTERS[4]!,
  guardian_heart: STELE_CHAPTERS[5]!,
};

export const STELE_CHAPTER_BY_SPOT_ID: Readonly<Record<string, SteleChapterSpec>> = Object.fromEntries(
  STELE_CHAPTERS.map((chapter) => [chapter.spotId, chapter]),
);

export function isSteleDiscovered(
  records: Readonly<Record<string, number>> | undefined,
  slug: SteleSlug,
): boolean {
  if (!records) return false;
  const key = `stele:${slug}`;
  return Object.hasOwn(records, key) && (records[key] ?? 0) > 0;
}

export function countDiscoveredSteles(
  records: Readonly<Record<string, number>> | undefined,
): number {
  let count = 0;
  for (const chapter of STELE_CHAPTERS) {
    if (isSteleDiscovered(records, chapter.slug)) count += 1;
  }
  return count;
}

export function findNextUndiscoveredChapter(
  records: Readonly<Record<string, number>> | undefined,
  afterIndex = -1,
): SteleChapterSpec | null {
  for (let offset = 1; offset <= STELE_CHAPTERS.length; offset += 1) {
    const candidate = STELE_CHAPTERS[(afterIndex + offset + STELE_CHAPTERS.length) % STELE_CHAPTERS.length]!;
    if (!isSteleDiscovered(records, candidate.slug)) return candidate;
  }
  return null;
}

export function getSteleDiscoveryOp(slug: SteleSlug): SteleRecordOp {
  return { id: `stele:${slug}`, mode: "set", value: 1 };
}

export function pickSteleText(text: SteleLocalizedText, locale: "ko" | "en"): string {
  return locale === "ko" ? text.ko : text.en;
}
