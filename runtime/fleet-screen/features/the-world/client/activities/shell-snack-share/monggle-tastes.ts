/**
 * 16 간식 나누기 — 몽글별 좋아하는 맛(선호도)과 개성 있는 반응 결정기.
 *
 * - 몽글 3D 리그·표정 원본을 고치지 않고, 기존 공용 이모트(`highfive`·`cheer`·`greet`),
 *   말풍선(`borrowMonggle.speak`), 3D 파티클 색·형태, 효과음의 조합으로 몽글마다 확연히 다른 반응을 낸다.
 * - 18종 몽글 베이스(일반 1~15 + 진급 사령관 토리/보리/도리 16~18)마다 서로 다른
 *   `favoriteFlavor` · `likedFlavor` · `curiousFlavor` · 말투를 배정한다.
 */

import type { ActorEmoteKind } from "../../../../character/motion/actor-presentation-policy.js";
import {
  FLAVOR_SPECS,
  pickActivityText,
  type ActivityText,
  type FlavorTag,
  type SnackSpec,
} from "./catalog.js";

export interface MonggleTasteSubject {
  readonly id: string;
  readonly name: string;
  readonly baseId?: number | undefined;
  readonly quaker?: "tori" | "bori" | "dori" | null | undefined;
  readonly shape?: string | undefined;
  readonly tone?: string | undefined;
}

export interface MonggleTasteProfile {
  readonly profileKey: string;
  readonly tasteRecordId: string;
  readonly favoriteFlavor: FlavorTag;
  readonly likedFlavor: FlavorTag;
  readonly curiousFlavor: FlavorTag;
  readonly title: ActivityText;
  readonly loveLine: (snackName: string, favoriteLabel: string) => ActivityText;
  readonly likeLine: (snackName: string, favoriteLabel: string) => ActivityText;
  readonly curiousLine: (snackName: string, favoriteLabel: string) => ActivityText;
}

interface BaseTasteBlueprint {
  readonly favorite: FlavorTag;
  readonly liked: FlavorTag;
  readonly curious: FlavorTag;
  readonly title: ActivityText;
  readonly loveKo: (snack: string) => string;
  readonly loveEn: (snack: string) => string;
  readonly likeKo: (snack: string, fav: string) => string;
  readonly likeEn: (snack: string, fav: string) => string;
  readonly curiousKo: (snack: string, fav: string) => string;
  readonly curiousEn: (snack: string, fav: string) => string;
}

const BASE_BLUEPRINTS: Readonly<Record<number, BaseTasteBlueprint>> = {
  // 1 몽이 (bang, cerulean)
  1: {
    favorite: "sweet",
    liked: "ocean",
    curious: "smoky",
    title: { ko: "달콤 구름 입맛", en: "Sweet Tooth" },
    loveKo: (s) => `우와! ${s} 정말 달콤해! 기분이 둥실 떠올라!`,
    loveEn: (s) => `Whoa! ${s} is so sweet — I'm floating!`,
    likeKo: (s, f) => `${s} 맛있네! 다음엔 ${f} 맛도 같이 먹자!`,
    likeEn: (s, f) => `${s} is tasty! Let's try something ${f} next too!`,
    curiousKo: (s, f) => `앗, ${s}는 색다른 맛이야! 난 사실 ${f} 쪽이 제일 좋아.`,
    curiousEn: (s, f) => `Ooh, ${s} is surprising! I actually love ${f} treats most.`,
  },
  // 2 구름이 (gureum, teal)
  2: {
    favorite: "ocean",
    liked: "sweet",
    curious: "forest",
    title: { ko: "바닷바람 미식가", en: "Sea Breeze Foodie" },
    loveKo: (s) => `와아, ${s}에서 파도 향이 나! 내 취향 저격이야!`,
    loveEn: (s) => `Ahh, ${s} tastes like ocean breeze! My absolute favorite!`,
    likeKo: (s, f) => `부드럽고 좋다! ${f} 간식이면 더 반가울 것 같아.`,
    likeEn: (s, f) => `So cozy! Anything ${f} makes me even happier.`,
    curiousKo: (s, f) => `오호, ${s} 신기한 향이네! 난 ${f} 간식에 눈이 반짝여.`,
    curiousEn: (s, f) => `Oh, ${s} has an intriguing note! ${f} snacks are my weak spot.`,
  },
  // 3 떡이 (tteok, amber)
  3: {
    favorite: "savory",
    liked: "sweet",
    curious: "ocean",
    title: { ko: "고소함 애호가", en: "Savory Connoisseur" },
    loveKo: (s) => `음~ ${s} 고소해서 쫀득하게 행복해져! 최고야!`,
    loveEn: (s) => `Mmm~ ${s} is rich and savory! Pure bliss!`,
    likeKo: (s, f) => `따뜻하고 든든해! 그래도 제일은 ${f} 맛이지.`,
    likeEn: (s, f) => `Warm and comforting! Though ${f} treats always win me over.`,
    curiousKo: (s, f) => `짭짤한 ${s}도 재밌네! 난 ${f} 간식일 때 제일 신나.`,
    curiousEn: (s, f) => `Playful flavor in ${s}! I get most excited for ${f} snacks.`,
  },
  // 4 콩이 (kong, plum)
  4: {
    favorite: "smoky",
    liked: "savory",
    curious: "sweet",
    title: { ko: "모닥불 불향 마니아", en: "Smoky Ember Fan" },
    loveKo: (s) => `크으, 이 불향! ${s} 바삭해서 밤새 먹을 수 있겠어!`,
    loveEn: (s) => `Ooh, that smoky crunch! I could nibble ${s} all night!`,
    likeKo: (s, f) => `${s} 꽤 괜찮은데? 다음엔 ${f} 간식도 꼭 구워 줘!`,
    likeEn: (s, f) => `${s} hits the spot! Add a touch of ${f} and it's perfection.`,
    curiousKo: (s, f) => `히익, ${s}는 꽤 달달하네! 난 ${f} 맛을 더 좋아해.`,
    curiousEn: (s, f) => `Whoa, ${s} is quite different! I'm really a ${f} fan.`,
  },
  // 5 방울이 (mul, rose)
  5: {
    favorite: "sweet",
    liked: "forest",
    curious: "smoky",
    title: { ko: "반짝 달콤파", en: "Sparkle Sweet Fan" },
    loveKo: (s) => `반짝반짝! ${s} 너무 달콤해서 춤추고 싶어!`,
    loveEn: (s) => `Sparkle! ${s} is so sweet I want to twirl!`,
    likeKo: (s, f) => `은은하고 포근해~ ${f} 간식도 언젠가 나눠 줘!`,
    likeEn: (s, f) => `Soft and lovely~ Share something ${f} with me too sometime!`,
    curiousKo: (s, f) => `어머, ${s}는 톡 쏘는 매력이 있네! 난 ${f} 맛을 제일 좋아해.`,
    curiousEn: (s, f) => `Oh my, ${s} has a bold kick! My heart belongs to ${f} flavors.`,
  },
  // 6 꽃이 (kkot, moss)
  6: {
    favorite: "forest",
    liked: "sweet",
    curious: "ocean",
    title: { ko: "숲향 산책가", en: "Woodland Taster" },
    loveKo: (s) => `향긋해! ${s}에서 풀잎과 숲 내음이 가득 느껴져!`,
    loveEn: (s) => `So fragrant! ${s} tastes like a sunny woodland stroll!`,
    likeKo: (s, f) => `${s} 고마워! ${f} 향이 나는 간식도 참 좋아해.`,
    likeEn: (s, f) => `Thanks for ${s}! I adore ${f} treats too.`,
    curiousKo: (s, f) => `바다 느낌이 나는 ${s}네! 난 ${f} 간식을 제일 반겨.`,
    curiousEn: (s, f) => `What a coastal twist in ${s}! ${f} snacks are my favorite.`,
  },
  // 7 돌이 (dol, indigo)
  7: {
    favorite: "smoky",
    liked: "ocean",
    curious: "sweet",
    title: { ko: "묵직한 불향파", en: "Deep Roast Admirer" },
    loveKo: (s) => `오… ${s}의 묵직한 불향, 진국이로군. 아주 훌륭해.`,
    loveEn: (s) => `Oh… that deep smoky roast in ${s} is splendid.`,
    likeKo: (s, f) => `담백하고 좋네. ${f} 향이 진한 간식도 기대할게.`,
    likeEn: (s, f) => `Solid and tasty. I'll look forward to something ${f} too.`,
    curiousKo: (s, f) => `음, ${s}는 산뜻하군. 내 입맛은 ${f} 쪽에 가까워.`,
    curiousEn: (s, f) => `Hmm, ${s} is lively. My own palate leans ${f}.`,
  },
  // 8 사탕이 (sat, crimson)
  8: {
    favorite: "sweet",
    liked: "savory",
    curious: "forest",
    title: { ko: "별사탕 수집가", en: "Candy Collector" },
    loveKo: (s) => `야호! ${s} 완전 내 스타일! 달콤함이 팡팡 터져!`,
    loveEn: (s) => `Yay! ${s} is totally my jam — bursting with sweetness!`,
    likeKo: (s, f) => `오물오물 맛있어! ${f} 간식이면 별점 백 개야!`,
    likeEn: (s, f) => `Nom nom, yum! Anything ${f} gets a hundred stars from me!`,
    curiousKo: (s, f) => `우와, ${s}는 새로운 모험이야! 난 역시 ${f} 파야.`,
    curiousEn: (s, f) => `Whoa, ${s} is an adventure! Still a die-hard ${f} fan.`,
  },
  // 9 알이 (egg, moss)
  9: {
    favorite: "savory",
    liked: "forest",
    curious: "smoky",
    title: { ko: "포근 고소파", en: "Cozy Savory Fan" },
    loveKo: (s) => `따끈고소해! ${s} 먹으니까 마음까지 포근해져!`,
    loveEn: (s) => `Warm and savory! ${s} makes my whole heart cozy!`,
    likeKo: (s, f) => `${s} 참 부드럽다. 그래도 제일 좋아하는 건 ${f} 간식이야.`,
    likeEn: (s, f) => `${s} is so gentle. ${f} snacks are even closer to my heart.`,
    curiousKo: (s, f) => `깜짝! ${s}는 개성이 강하네! 난 ${f} 간식이 편해.`,
    curiousEn: (s, f) => `Ooh! ${s} is bold! I'm happiest with ${f} bites.`,
  },
  // 10 만두 (mandu, cerulean)
  10: {
    favorite: "savory",
    liked: "ocean",
    curious: "sweet",
    title: { ko: "속 꽉 찬 미식가", en: "Hearty Dumpling Palate" },
    loveKo: (s) => `크! ${s} 감칠맛이 꽉 찼어! 한 꼬치 더 먹고 싶은 맛이야!`,
    loveEn: (s) => `Whoa! ${s} is packed with savory goodness! Encore!`,
    likeKo: (s, f) => `오, ${s} 알차네! ${f} 간식하고 찰떡이겠어.`,
    likeEn: (s, f) => `Nice and hearty! Pairs wonderfully with ${f} favorites.`,
    curiousKo: (s, f) => `${s}도 별미지만 난 든든한 ${f} 맛에 약해.`,
    curiousEn: (s, f) => `${s} is neat, though I'm a sucker for ${f} treats.`,
  },
  // 11 솜이 (gureum, rose)
  11: {
    favorite: "sweet",
    liked: "forest",
    curious: "ocean",
    title: { ko: "솜사탕 취향", en: "Cotton-Sweet Palate" },
    loveKo: (s) => `포슬포슬 달콤해! ${s} 고마워, 정말 행복해!`,
    loveEn: (s) => `Fluffy and sweet! Thank you for the ${s}!`,
    likeKo: (s, f) => `향긋해서 기분 좋아~ ${f} 간식도 좋아해!`,
    likeEn: (s, f) => `So pleasant~ I love ${f} snacks too!`,
    curiousKo: (s, f) => `앗, ${s}는 색다른 바다 느낌이야! 난 ${f} 맛이 좋아.`,
    curiousEn: (s, f) => `Oh, ${s} has a curious zing! I love ${f} treats best.`,
  },
  // 12 젤리 (mul, indigo)
  12: {
    favorite: "ocean",
    liked: "sweet",
    curious: "savory",
    title: { ko: "탱글 바다향파", en: "Tidepool Taster" },
    loveKo: (s) => `탱글탱글 바다향! ${s} 진짜 시원하고 맛있어!`,
    loveEn: (s) => `Bouncy ocean goodness! ${s} is refreshing and delicious!`,
    likeKo: (s, f) => `달짝지근 좋다! ${f} 간식이면 더 신날 거야.`,
    likeEn: (s, f) => `Yum! Anything ${f} makes my day even brighter.`,
    curiousKo: (s, f) => `오잉, ${s}는 묵직하네! 난 상쾌한 ${f} 맛이 좋아.`,
    curiousEn: (s, f) => `Ooh, ${s} is rich! I prefer crisp ${f} treats.`,
  },
  // 13 찰떡 (tteok, crimson)
  13: {
    favorite: "smoky",
    liked: "savory",
    curious: "ocean",
    title: { ko: "바삭 구이 장인", en: "Char-Crisp Enthusiast" },
    loveKo: (s) => `겉바속촉에 불향까지! ${s} 굽기 실력이 대단한데?!`,
    loveEn: (s) => `Crisp, smoky perfection! Your roasting skills are top-notch!`,
    likeKo: (s, f) => `고소해서 자꾸 손이 가! 다음엔 ${f} 간식도 꼭 챙겨 줘.`,
    likeEn: (s, f) => `Hard to stop nibbling! Save me something ${f} too.`,
    curiousKo: (s, f) => `오호, ${s}는 색다르네! 난 역시 노릇한 ${f} 파야.`,
    curiousEn: (s, f) => `Interesting twist in ${s}! I lean toward ${f} flavors.`,
  },
  // 14 콩콩 (kong, amber)
  14: {
    favorite: "forest",
    liked: "smoky",
    curious: "sweet",
    title: { ko: "도토리숲 탐험가", en: "Forest Forager" },
    loveKo: (s) => `콩콩! ${s}에서 깊은 숲향이 나! 완전 내 취향이야!`,
    loveEn: (s) => `Hop hop! ${s} smells like deep woods — my favorite!`,
    likeKo: (s, f) => `${s} 따뜻해서 좋아! ${f} 간식도 곧 먹어 보고 싶어.`,
    likeEn: (s, f) => `So toasty! I'd love something ${f} next time too.`,
    curiousKo: (s, f) => `어라, ${s}는 말랑달콤하네! 난 ${f} 간식을 제일 좋아해.`,
    curiousEn: (s, f) => `Whoa, ${s} is playful! My favorite is definitely ${f}.`,
  },
  // 15 꽃잎 (kkot, plum)
  15: {
    favorite: "forest",
    liked: "sweet",
    curious: "smoky",
    title: { ko: "꽃바람 미식가", en: "Petal Breeze Taster" },
    loveKo: (s) => `살랑살랑 숲향기! ${s} 한 입에 피로가 싹 녹아.`,
    loveEn: (s) => `Breezy woodland aroma! One bite of ${s} melts everything away.`,
    likeKo: (s, f) => `부드럽고 고마워. ${f} 향 간식도 참 좋아해.`,
    likeEn: (s, f) => `Delicate and kind. I adore ${f} treats as well.`,
    curiousKo: (s, f) => `${s}는 꽤 강렬하네! 난 은은한 ${f} 쪽이 좋아.`,
    curiousEn: (s, f) => `${s} is quite intense! I prefer gentle ${f} notes.`,
  },
  // 16 토리 (진급 사령관 · moss)
  16: {
    favorite: "forest",
    liked: "savory",
    curious: "ocean",
    title: { ko: "숲향 전략가", en: "Woodland Strategist" },
    loveKo: (s) => `오, ${s}! 이 싱그러운 숲향이야말로 최고의 휴식이지!`,
    loveEn: (s) => `Ah, ${s}! That crisp woodland aroma is peak relaxation!`,
    likeKo: (s, f) => `${s} 든든하군. 다음엔 ${f} 간식도 함께 나눠 보자.`,
    likeEn: (s, f) => `Hearty ${s}. Let's share something ${f} next time too.`,
    curiousKo: (s, f) => `흠, ${s}는 색다른 바다 풍미네! 난 ${f} 맛을 제일 아껴.`,
    curiousEn: (s, f) => `Hmm, ${s} has a curious sea note! I treasure ${f} flavors most.`,
  },
  // 17 보리 (진급 사령관 · crimson)
  17: {
    favorite: "savory",
    liked: "smoky",
    curious: "sweet",
    title: { ko: "고소·불향 감별사", en: "Savory Inspector" },
    loveKo: (s) => `합격! ${s}의 고소한 풍미가 완벽해. 잘 구웠어!`,
    loveEn: (s) => `Approved! The savory balance in ${s} is spot-on!`,
    likeKo: (s, f) => `${s}도 꽤 괜찮네. ${f} 간식이면 더 반갑지.`,
    likeEn: (s, f) => `${s} holds up nicely. ${f} snacks are my top pick.`,
    curiousKo: (s, f) => `오, ${s}는 꽤 달콤하군! 내 취향은 ${f} 쪽이야.`,
    curiousEn: (s, f) => `Ooh, ${s} is quite sweet! My own pick is ${f}.`,
  },
  // 18 도리 (진급 사령관 · cerulean)
  18: {
    favorite: "ocean",
    liked: "sweet",
    curious: "smoky",
    title: { ko: "항구 바다향 마니아", en: "Harbor Tide Lover" },
    loveKo: (s) => `와! ${s}에서 기지 앞바다의 향이 느껴져! 진짜 최고야!`,
    loveEn: (s) => `Whoa! ${s} brings the sea breeze from the base right here!`,
    likeKo: (s, f) => `${s} 고마워! ${f} 간식이 나오면 제일 먼저 달려갈게!`,
    likeEn: (s, f) => `Thanks for ${s}! I'll always dash over for ${f} treats!`,
    curiousKo: (s, f) => `어라, ${s}는 그을린 개성이 있네! 난 ${f} 맛이 제일 좋아.`,
    curiousEn: (s, f) => `Oh, ${s} has a bold smoky twist! ${f} is my #1.`,
  },
};

function hashActorId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

const FLAVOR_CYCLE: readonly FlavorTag[] = ["sweet", "savory", "ocean", "forest", "smoky"];

const TONE_BASE_POOL: Readonly<Record<string, readonly number[]>> = {
  rose: [5, 11],       // sweet
  amber: [3, 14],      // savory / forest
  cerulean: [1, 10],   // sweet / savory
  teal: [2],           // ocean
  moss: [6, 9],        // forest / savory
  plum: [4, 15],       // smoky / forest
  indigo: [7, 12],     // smoky / ocean
  crimson: [8, 13],    // sweet / smoky
};

/**
 * 몽글의 외형(`baseId`·`quaker`·`tone`·이름)과 고유 ID를 바탕으로 일관된 취향 프로필을 돌려준다.
 * 서로 다른 톤이나 서로 다른 ID를 가진 몽글은 자연스럽게 서로 다른 선호 맛으로 갈린다.
 */
export function resolveMonggleTasteProfile(subject: MonggleTasteSubject): MonggleTasteProfile {
  let resolvedBaseId = subject.baseId;
  const trimmedName = subject.name.trim().toLowerCase();
  if (subject.quaker === "tori" || trimmedName === "토리" || trimmedName === "tori") resolvedBaseId = 16;
  else if (subject.quaker === "bori" || trimmedName === "보리" || trimmedName === "bori") resolvedBaseId = 17;
  else if (subject.quaker === "dori" || trimmedName === "도리" || trimmedName === "dori") resolvedBaseId = 18;

  if (typeof resolvedBaseId !== "number" || !BASE_BLUEPRINTS[resolvedBaseId]) {
    const hash = hashActorId(subject.id);
    const tonePool = subject.tone ? TONE_BASE_POOL[subject.tone] : undefined;
    if (tonePool && tonePool.length > 0) {
      resolvedBaseId = tonePool[hash % tonePool.length]!;
    } else {
      resolvedBaseId = (hash % 15) + 1;
    }
  }

  const bp = BASE_BLUEPRINTS[resolvedBaseId]!;
  return {
    profileKey: `b${resolvedBaseId}`,
    tasteRecordId: `snack_taste:b${resolvedBaseId}`,
    favoriteFlavor: bp.favorite,
    likedFlavor: bp.liked,
    curiousFlavor: bp.curious,
    title: bp.title,
    loveLine: (snackName) => ({ ko: bp.loveKo(snackName), en: bp.loveEn(snackName) }),
    likeLine: (snackName, favoriteLabel) => ({
      ko: bp.likeKo(snackName, favoriteLabel),
      en: bp.likeEn(snackName, favoriteLabel),
    }),
    curiousLine: (snackName, favoriteLabel) => ({
      ko: bp.curiousKo(snackName, favoriteLabel),
      en: bp.curiousEn(snackName, favoriteLabel),
    }),
  };
}

export type SnackReactionTier = "love" | "like" | "curious";

export interface SnackReactionResult {
  readonly tier: SnackReactionTier;
  readonly profile: MonggleTasteProfile;
  readonly emote: ActorEmoteKind;
  readonly sfx: "cheer" | "sparkle" | "pop";
  readonly burstColorHex: number;
  readonly burstCount: number;
  readonly starSparkles: boolean;
  readonly speech: string;
  readonly badge: ActivityText;
  readonly discoveredFavorite: boolean;
}

export function evaluateSnackReaction(
  subject: MonggleTasteSubject,
  snack: SnackSpec,
  locale: string | undefined,
  effectiveFlavor?: FlavorTag,
): SnackReactionResult {
  const profile = resolveMonggleTasteProfile(subject);
  const flavor = effectiveFlavor ?? snack.flavor;
  const snackName = pickActivityText(snack.name, locale);
  const favoriteLabel = pickActivityText(FLAVOR_SPECS[profile.favoriteFlavor].label, locale);

  if (flavor === profile.favoriteFlavor) {
    return {
      tier: "love",
      profile,
      emote: "twirl",
      sfx: "cheer",
      burstColorHex: FLAVOR_SPECS[flavor].particleHex,
      burstCount: 18,
      starSparkles: true,
      speech: pickActivityText(profile.loveLine(snackName, favoriteLabel), locale),
      badge: { ko: "최고로 좋아함!", en: "Loved it!" },
      discoveredFavorite: true,
    };
  }

  if (flavor === profile.likedFlavor) {
    return {
      tier: "like",
      profile,
      emote: "clap",
      sfx: "sparkle",
      burstColorHex: FLAVOR_SPECS[flavor].particleHex,
      burstCount: 12,
      starSparkles: false,
      speech: pickActivityText(profile.likeLine(snackName, favoriteLabel), locale),
      badge: { ko: "맛있게 먹음", en: "Enjoyed it!" },
      discoveredFavorite: true,
    };
  }

  // curious 또는 그 밖의 취향 외 맛 — 놀라고 흥미로워하며 자기 취향 힌트를 알려준다.
  const altHex = FLAVOR_SPECS[FLAVOR_CYCLE[(FLAVOR_CYCLE.indexOf(flavor) + 2) % FLAVOR_CYCLE.length]!].particleHex;
  return {
    tier: "curious",
    profile,
    emote: "wave",
    sfx: "pop",
    burstColorHex: altHex,
    burstCount: 8,
    starSparkles: false,
    speech: pickActivityText(profile.curiousLine(snackName, favoriteLabel), locale),
    badge: { ko: "신기한 맛!", en: "Curious bite!" },
    discoveredFavorite: true,
  };
}
