import { NAVAL_BASE_ENABLED } from "../../engine/regions/naval-base/layout.js";
import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import type { ActorEmoteKind } from "../../../../character/motion/actor-presentation-policy.js";

export interface ThoughtLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export interface LandmarkThoughtVariant {
  readonly voiceId: "curious" | "dreamer" | "playful" | "steadfast";
  readonly emote: ActorEmoteKind;
  readonly emoteDurationSec: number;
  readonly text: ThoughtLocalizedText;
}

export interface LandmarkThoughtSpec {
  readonly regionId: WorldRegionId;
  readonly recordId: `thought:${WorldRegionId}`;
  readonly spotId: string;
  /** Ambient scenic viewpoint inside the region (region-local coordinates). */
  readonly lx: number;
  readonly lz: number;
  readonly radius: number;
  readonly sparkleHex: number;
  readonly title: ThoughtLocalizedText;
  readonly variants: readonly [
    LandmarkThoughtVariant,
    LandmarkThoughtVariant,
    LandmarkThoughtVariant,
    LandmarkThoughtVariant,
  ];
}

export const LANDMARK_THOUGHT_REGION_ORDER: readonly WorldRegionId[] = [
  "forest",
  "harbor",
  "canyon",
  "alpine",
  "maple",
  "sunflower",
  "wetland",
  "springs",
];

/**
 * Eight landmark inner-thought tables, each with four distinct personality
 * voices (different written words AND distinct body gestures) so revisiting
 * a landmark with another companion feels genuinely new. Zero AI calls.
 */
export const LANDMARK_THOUGHTS: Readonly<Record<WorldRegionId, LandmarkThoughtSpec>> = {
  forest: {
    regionId: "forest",
    recordId: "thought:forest",
    spotId: "landmark-thought-forest",
    lx: 0,
    lz: -54,
    radius: 4.5,
    sparkleHex: 0x86efac,
    title: { ko: "유적의 숲", en: "Forest of Ruins" },
    variants: [
      {
        voiceId: "curious",
        emote: "wave",
        emoteDurationSec: 2.2,
        text: {
          ko: "이끼 낀 돌기둥마다 옛날 항해 일지가 숨어 있을 것 같아!",
          en: "Every mossy pillar feels like it hides an old voyage log!",
        },
      },
      {
        voiceId: "dreamer",
        emote: "doze",
        emoteDurationSec: 3.0,
        text: {
          ko: "나뭇잎 사이로 떨어지는 햇살이 오래된 자장가처럼 포근해.",
          en: "Sunlight filtering through these ancient leaves feels like a soft lullaby.",
        },
      },
      {
        voiceId: "playful",
        emote: "twirl",
        emoteDurationSec: 2.0,
        text: {
          ko: "숲속 아치 아래를 지날 때마다 비밀 탐험대가 된 기분이야!",
          en: "Walking under these mossy arches makes us feel like secret explorers!",
        },
      },
      {
        voiceId: "steadfast",
        emote: "clap",
        emoteDurationSec: 2.1,
        text: {
          ko: "오랜 세월을 버틴 돌담처럼 우리 기록도 단단히 남아 있겠지.",
          en: "Standing strong like these old stones—that's how good work lasts.",
        },
      },
    ],
  },

  harbor: {
    regionId: "harbor",
    recordId: "thought:harbor",
    spotId: "landmark-thought-harbor",
    lx: 63,
    lz: -30,
    radius: 4.8,
    sparkleHex: 0x38bdf8,
    title: { ko: NAVAL_BASE_ENABLED ? "해군기지" : "등대 항구", en: NAVAL_BASE_ENABLED ? "Naval Base" : "Lighthouse Harbor" },
    variants: [
      {
        voiceId: "curious",
        emote: "clap",
        emoteDurationSec: 2.1,
        text: {
          ko: "신호탑 불빛이 닿는 수평선 너머엔 또 어떤 바다가 있을까?",
          en: "I wonder what seas lie past the horizon the signal light reaches.",
        },
      },
      {
        voiceId: "dreamer",
        emote: "wave",
        emoteDurationSec: 2.3,
        text: {
          ko: "부두에 부딪히는 파도 소리를 들으면 복잡한 생각이 싹 가라앉아.",
          en: "Listening to waves tap the pier washes every noisy thought away.",
        },
      },
      {
        voiceId: "playful",
        emote: "cheer",
        emoteDurationSec: 2.2,
        text: {
          ko: "갈매기들보다 먼저 바닷바람을 맞이했어! 항구 냄새 너무 좋다!",
          en: "We caught the sea breeze before the gulls did! Love this harbor air!",
        },
      },
      {
        voiceId: "steadfast",
        emote: "star_hop",
        emoteDurationSec: 1.9,
        text: {
          ko: "어디서 출항하든 돌아올 기지가 있다는 게 제일 든든해.",
          en: "No matter how far we sail, having a home port means everything.",
        },
      },
    ],
  },

  canyon: {
    regionId: "canyon",
    recordId: "thought:canyon",
    spotId: "landmark-thought-canyon",
    lx: 0,
    lz: -19,
    radius: 4.5,
    sparkleHex: 0xf97316,
    title: { ko: "붉은 협곡", en: "Red Canyon" },
    variants: [
      {
        voiceId: "curious",
        emote: "spin",
        emoteDurationSec: 1.9,
        text: {
          ko: "붉은 절벽 층마다 바람이 깎아 둔 시간이 고스란히 보여!",
          en: "Every crimson ridge shows layers of wind and time carved in stone!",
        },
      },
      {
        voiceId: "dreamer",
        emote: "wave",
        emoteDurationSec: 2.2,
        text: {
          ko: "협곡 다리 위에서 내려다보는 노을빛 바위가 유난히 따뜻해.",
          en: "The sunset glow on these canyon walls feels unusually warm from the bridge.",
        },
      },
      {
        voiceId: "playful",
        emote: "cheer",
        emoteDurationSec: 2.2,
        text: {
          ko: "야호! 여기서 크게 부르면 협곡 끝까지 메아리가 돌아올걸!",
          en: "Yohoo! Bet a shout from here echoes all the way down the gorge!",
        },
      },
      {
        voiceId: "steadfast",
        emote: "clap",
        emoteDurationSec: 2.1,
        text: {
          ko: "깊은 골짜기를 건너는 다리 하나가 길을 완전히 바꿔 놓네.",
          en: "One sturdy bridge across a deep gorge changes the whole journey.",
        },
      },
    ],
  },

  alpine: {
    regionId: "alpine",
    recordId: "thought:alpine",
    spotId: "landmark-thought-alpine",
    lx: 48,
    lz: 4.2,
    radius: 4.8,
    sparkleHex: 0xbae6fd,
    title: { ko: "눈 덮인 고산", en: "Snowy Peaks" },
    variants: [
      {
        voiceId: "curious",
        emote: "star_hop",
        emoteDurationSec: 1.9,
        text: {
          ko: "여기까지 올라오니까 월드 전체가 손바닥 안에 들어온 것 같아!",
          en: "From up here, the whole world fits right in the palm of our hand!",
        },
      },
      {
        voiceId: "dreamer",
        emote: "wave",
        emoteDurationSec: 2.3,
        text: {
          ko: "찬 고산 공기를 한 번 들이마시면 머릿속이 눈처럼 맑아져.",
          en: "One breath of crisp mountain air makes my head clear as fresh snow.",
        },
      },
      {
        voiceId: "playful",
        emote: "twirl",
        emoteDurationSec: 2.0,
        text: {
          ko: "뽀드득 눈 밟는 소리 들어 봐! 춥긴 해도 너무 신난다!",
          en: "Listen to that snow crunch! Chilly up here, yet so thrilling!",
        },
      },
      {
        voiceId: "steadfast",
        emote: "clap",
        emoteDurationSec: 2.1,
        text: {
          ko: "가파른 고갯길도 둘이 걸으니까 정상까지 금세 닿았어.",
          en: "Even a steep mountain trail feels effortless when we climb together.",
        },
      },
    ],
  },

  maple: {
    regionId: "maple",
    recordId: "thought:maple",
    spotId: "landmark-thought-maple",
    lx: -12.73,
    lz: -1.41,
    radius: 4.5,
    sparkleHex: 0xf43f5e,
    title: { ko: "단풍 천문대", en: "Maple Observatory" },
    variants: [
      {
        voiceId: "curious",
        emote: "twirl",
        emoteDurationSec: 2.0,
        text: {
          ko: "저 돔 망원경으로 별자리를 보면 단풍잎도 별빛처럼 반짝일까?",
          en: "Through that observatory dome, do falling maple leaves glitter like stars?",
        },
      },
      {
        voiceId: "dreamer",
        emote: "doze",
        emoteDurationSec: 2.9,
        text: {
          ko: "붉은 단풍이 흩날리는 언덕엔 시간도 천천히 흐르는 기분이야.",
          en: "Time itself seems to slow down on this crimson maple hill.",
        },
      },
      {
        voiceId: "playful",
        emote: "spin",
        emoteDurationSec: 1.9,
        text: {
          ko: "떨어지는 단풍잎 하나만 잡으면 소원이 이루어진대! 해 볼까?",
          en: "Catch a falling maple leaf and make a wish! Want to try?",
        },
      },
      {
        voiceId: "steadfast",
        emote: "wave",
        emoteDurationSec: 2.2,
        text: {
          ko: "가을빛 숲 너머로 별을 읽는 자리가 이렇게 고요할 줄이야.",
          en: "A quiet hilltop to read the stars above autumn woods—nothing beats this.",
        },
      },
    ],
  },

  sunflower: {
    regionId: "sunflower",
    recordId: "thought:sunflower",
    spotId: "landmark-thought-sunflower",
    lx: -30.41,
    lz: -36.06,
    radius: 4.5,
    sparkleHex: 0xfacc15,
    title: { ko: "해바라기 농장", en: "Sunflower Farm" },
    variants: [
      {
        voiceId: "curious",
        emote: "cheer",
        emoteDurationSec: 2.2,
        text: {
          ko: "해바라기들이 전부 같은 쪽 햇살을 바라보는 게 너무 신기해!",
          en: "It's amazing how every single sunflower turns toward the same sun!",
        },
      },
      {
        voiceId: "dreamer",
        emote: "sit",
        emoteDurationSec: 2.7,
        text: {
          ko: "노란 꽃물결이랑 풍차 돌아가는 소리에 마음이 노곤해진다.",
          en: "Golden petal waves and the turning windmill make me feel so cozy.",
        },
      },
      {
        voiceId: "playful",
        emote: "twirl",
        emoteDurationSec: 2.0,
        text: {
          ko: "꽃이 나보다 키가 커! 여기선 숨바꼭질하면 진짜 재밌겠다!",
          en: "These flowers are taller than me! Imagine playing hide-and-seek here!",
        },
      },
      {
        voiceId: "steadfast",
        emote: "clap",
        emoteDurationSec: 2.1,
        text: {
          ko: "고랑마다 정성껏 가꾼 밭을 보니까 괜히 기운이 솟아나네.",
          en: "Seeing row after row tended with care fills me right back up with energy.",
        },
      },
    ],
  },

  wetland: {
    regionId: "wetland",
    recordId: "thought:wetland",
    spotId: "landmark-thought-wetland",
    lx: 32.53,
    lz: -32.53,
    radius: 4.6,
    sparkleHex: 0xa3e635,
    title: { ko: "반딧불 습지", en: "Firefly Marsh" },
    variants: [
      {
        voiceId: "curious",
        emote: "wave",
        emoteDurationSec: 2.2,
        text: {
          ko: "물 위에 비친 반딧불빛이 작은 등불 행렬처럼 떠다녀!",
          en: "Fireflies mirrored on the water drift like tiny floating lanterns!",
        },
      },
      {
        voiceId: "dreamer",
        emote: "doze",
        emoteDurationSec: 3.0,
        text: {
          ko: "버드나무 아래 데크에 서면 물결이 숨 쉬는 소리까지 들려.",
          en: "Standing on the willow boardwalk, you can almost hear the marsh breathe.",
        },
      },
      {
        voiceId: "playful",
        emote: "star_hop",
        emoteDurationSec: 1.9,
        text: {
          ko: "반딧불 하나가 내 코앞을 스쳐 갔어! 인사하고 간 건가?",
          en: "A firefly just zipped right past my nose—was it saying hello?",
        },
      },
      {
        voiceId: "steadfast",
        emote: "sit",
        emoteDurationSec: 2.6,
        text: {
          ko: "바쁜 하루 끝엔 이런 잔잔한 물가를 잠깐 걷는 게 최고야.",
          en: "After a busy stretch, a quiet stroll along calm water is unbeatable.",
        },
      },
    ],
  },

  springs: {
    regionId: "springs",
    recordId: "thought:springs",
    spotId: "landmark-thought-springs",
    lx: 4,
    lz: 23,
    radius: 4.5,
    sparkleHex: 0xf472b6,
    title: { ko: "온천 버섯숲", en: "Hot Spring Woods" },
    variants: [
      {
        voiceId: "curious",
        emote: "cheer",
        emoteDurationSec: 2.1,
        text: {
          ko: "우산보다 큰 버섯 아래서 김이 모락모락 올라오는 게 신기해!",
          en: "Warm steam curling beneath giant mushroom caps—what a wonder!",
        },
      },
      {
        voiceId: "dreamer",
        emote: "doze",
        emoteDurationSec: 3.1,
        text: {
          ko: "따끈한 온천 김을 쐬니까 어깨에 힘이 스르르 풀린다…",
          en: "That warm spring mist melts every bit of tension right off my shoulders…",
        },
      },
      {
        voiceId: "playful",
        emote: "sit",
        emoteDurationSec: 2.7,
        text: {
          ko: "발끝만 살짝 담가도 온몸이 몽글몽글 녹아내릴 것 같아!",
          en: "Even dipping a toe in here would make me melt into a happy puddle!",
        },
      },
      {
        voiceId: "steadfast",
        emote: "wave",
        emoteDurationSec: 2.2,
        text: {
          ko: "다음 작전 전에 여기 들러 쉬고 가면 훨씬 잘 해낼 수 있겠어.",
          en: "Resting here for a beat before the next voyage makes everything smoother.",
        },
      },
    ],
  },
};

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministically assigns a voice slot (`0..3`) for an actor at a landmark.
 * Different actors map to different voices/gestures, and visiting with a
 * different companion yields a fresh thought and body gesture.
 */
export function selectLandmarkThoughtVariant(
  regionId: WorldRegionId,
  actorId: string,
  extraOffset = 0,
): LandmarkThoughtVariant {
  const spec = LANDMARK_THOUGHTS[regionId];
  const pairHash = hashString(`${regionId}:${actorId}`);
  const slot = (pairHash + Math.max(0, extraOffset)) % spec.variants.length;
  return spec.variants[slot]!;
}

export function pickThoughtText(
  text: ThoughtLocalizedText,
  locale: string | undefined,
): string {
  return locale === "en" ? text.en : text.ko;
}
