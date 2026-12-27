import type { WorldActorEmote } from "../../shared/world-types.js";
import type { WorldSeason } from "../activities/activity-contract.js";
import type { PropSlot, PropText, WorldProp, WorldPropSet } from "./contract.js";

interface Taste {
  sets: [string, string];
  season: WorldSeason;
  slots: [PropSlot, PropSlot];
  moves: [WorldActorEmote, WorldActorEmote];
  favorite: PropText;
  thanks: PropText;
}

// 외형 번호는 일반 15종과 진급 3종을 구분한다. 같은 몸 모양도 말투가 다르다.
const tastes: Record<number, Taste> = {
  1: { // 몽이
    sets: ["sky", "uniforms"], season: "winter", slots: ["head", "hand"], moves: ["cheer", "greet"],
    favorite: { ko: "이거 입고 앞장설게요!", en: "I'll lead the way in this!" },
    thanks: { ko: "준비 끝! 고마워요.", en: "All set! Thanks." },
  },
  2: { // 구름이
    sets: ["sky", "harbor"], season: "summer", slots: ["back", "halo"], moves: ["highfive", "greet"],
    favorite: { ko: "둥실, 날아갈 것 같아요!", en: "I could float away!" },
    thanks: { ko: "바람 쐬러 갈까요?", en: "Shall we catch a breeze?" },
  },
  3: { // 떡이
    sets: ["spa-farm", "forest-snow"], season: "winter", slots: ["neck", "buddy"], moves: ["greet", "cheer"],
    favorite: { ko: "와, 찹쌀떡처럼 딱 맞아요!", en: "A perfect, squishy fit!" },
    thanks: { ko: "포근해서 좋아요.", en: "This feels cozy." },
  },
  4: { // 콩이
    sets: ["forest-snow", "harbor"], season: "spring", slots: ["buddy", "hand"], moves: ["cheer", "highfive"],
    favorite: { ko: "이거랑 모험 떠날래요!", en: "Adventure time!" },
    thanks: { ko: "산책길에 뽐낼래요.", en: "I'll show it off on my walk." },
  },
  5: { // 방울이
    sets: ["harbor", "sky"], season: "summer", slots: ["trail", "face"], moves: ["greet", "highfive"],
    favorite: { ko: "퐁당! 마음에 쏙 들어요!", en: "Splash! I love it!" },
    thanks: { ko: "물에 비춰 볼래요.", en: "Let me peek in the pond." },
  },
  6: { // 꽃이
    sets: ["spa-farm", "sky"], season: "spring", slots: ["head", "neck"], moves: ["highfive", "cheer"],
    favorite: { ko: "마음에 꽃이 폈어요!", en: "My heart's in bloom!" },
    thanks: { ko: "활짝 웃게 되네요.", en: "Now I'm all smiles." },
  },
  7: { // 돌이
    sets: ["uniforms", "forest-snow"], season: "autumn", slots: ["back", "face"], moves: ["greet", "cheer"],
    favorite: { ko: "좋아요. 매일 이걸 입을래요.", en: "My new everyday look." },
    thanks: { ko: "음, 제법 멋진데요.", en: "Hmm. Looking sharp." },
  },
  8: { // 사탕이
    sets: ["uniforms", "spa-farm"], season: "autumn", slots: ["halo", "trail"], moves: ["cheer", "highfive"],
    favorite: { ko: "사탕 한 봉지만큼 좋아요!", en: "Better than a bag of candy!" },
    thanks: { ko: "달콤한 선물이네요.", en: "What a sweet gift!" },
  },
  9: { // 알이
    sets: ["sky", "uniforms"], season: "spring", slots: ["head", "buddy"], moves: ["greet", "highfive"],
    favorite: { ko: "껍질 깨고 나오길 잘했어요!", en: "So glad I hatched for this!" },
    thanks: { ko: "저도 멋쟁이 같아요?", en: "Do I look fancy too?" },
  },
  10: { // 만두
    sets: ["harbor", "spa-farm"], season: "winter", slots: ["hand", "back"], moves: ["highfive", "greet"],
    favorite: { ko: "이 차림으로 맛집 갈래요!", en: "Let’s go out for dumplings!" },
    thanks: { ko: "속까지 든든해요.", en: "Warm inside and out." },
  },
  11: { // 솜이
    sets: ["forest-snow", "sky"], season: "winter", slots: ["neck", "halo"], moves: ["greet", "cheer"],
    favorite: { ko: "폭신해요. 이대로 잘래요.", en: "I could curl up in this." },
    thanks: { ko: "사뿐사뿐 걸어 볼래요.", en: "Watch me tiptoe!" },
  },
  12: { // 젤리
    sets: ["uniforms", "harbor"], season: "summer", slots: ["face", "trail"], moves: ["highfive", "cheer"],
    favorite: { ko: "빙글! 한 바퀴 더 돌까요?", en: "Whee! One more spin?" },
    thanks: { ko: "어때요? 탱글탱글하죠?", en: "How’s my wiggle?" },
  },
  13: { // 찰떡
    sets: ["forest-snow", "spa-farm"], season: "autumn", slots: ["buddy", "neck"], moves: ["cheer", "greet"],
    favorite: { ko: "이게 바로 찰떡이죠!", en: "Now that's a perfect match!" },
    thanks: { ko: "쏙 붙었어요. 고마워요!", en: "Snug and secure. Thanks!" },
  },
  14: { // 콩콩
    sets: ["spa-farm", "uniforms"], season: "summer", slots: ["hand", "trail"], moves: ["cheer", "highfive"],
    favorite: { ko: "신나서 콩콩 뛰게 돼요!", en: "Can't stop hopping!" },
    thanks: { ko: "하나, 둘, 나갈 준비 끝!", en: "One, two, ready to go!" },
  },
  15: { // 꽃잎
    sets: ["sky", "harbor"], season: "spring", slots: ["halo", "back"], moves: ["highfive", "greet"],
    favorite: { ko: "꽃잎처럼 춤출래요!", en: "I'll dance like a petal!" },
    thanks: { ko: "산들바람이랑 잘 어울려요.", en: "Just right for a light breeze." },
  },
  16: { // 토리
    sets: ["forest-snow", "spa-farm"], season: "spring", slots: ["head", "face"], moves: ["greet", "highfive"],
    favorite: { ko: "짹! 내 보물로 정했어!", en: "Chirp! My new treasure!" },
    thanks: { ko: "깃털이랑 잘 어울려!", en: "It matches my feathers!" },
  },
  17: { // 보리
    sets: ["forest-snow", "harbor"], season: "autumn", slots: ["hand", "buddy"], moves: ["highfive", "cheer"],
    favorite: { ko: "우와, 이거 내 취향이야!", en: "Whoa, that's so me!" },
    thanks: { ko: "친구들한테 보여 줄래!", en: "Gotta show my flock!" },
  },
  18: { // 도리
    sets: ["uniforms", "sky"], season: "winter", slots: ["back", "head"], moves: ["cheer", "greet"],
    favorite: { ko: "이대로 하늘 한 바퀴 돌자!", en: "Let's take a victory lap!" },
    thanks: { ko: "좋아, 날개 펴 볼까?", en: "Ready to spread my wings!" },
  },
};

export function outfitTaste(baseId: number, commodoreId: string) {
  const profile = tastes[baseId] ?? tastes[1]!;
  // 목록 순서나 계절 세트 출시 여부가 기존 취향을 바꾸지 않도록 한다.
  let seed = baseId;
  for (const char of commodoreId) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
  return {
    set: profile.sets[seed & 1]!,
    season: profile.season,
    slot: profile.slots[(seed >>> 1) & 1]!,
    moves: profile.moves,
    favorite: profile.favorite,
    thanks: profile.thanks,
  };
}

export function matchOutfitTaste(taste: ReturnType<typeof outfitTaste>, item: WorldProp, sets: readonly WorldPropSet[]) {
  const set = sets.find(group => (group.id === taste.set || group.id === taste.season) && group.props.includes(item));
  const slot = item.slot === taste.slot;
  return { set, slot, favorite: !!set || slot };
}
