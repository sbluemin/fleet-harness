import { MUSHROOM_SPECIES_BY_SLUG } from "../mushroom-codex/catalog.js";

/**
 * 5 조개 줍기 · 7 모닥불 간식 · 16 간식 나누기 공용 카탈로그 및 원자적 저장 요청 빌더.
 *
 * - 모든 저장 ID는 `접두사:이름` 형식(`/^[a-z][a-z0-9_-]{0,23}:[a-z0-9][a-z0-9:_-]{0,39}$/`)을 따른다.
 * - 버섯 재료(`mushroom:*`)는 4 버섯 목표가 아직 병합되지 않아도 접두사 기반으로 모두 구울 수 있다.
 */

export interface ActivityText {
  readonly ko: string;
  readonly en: string;
}

export type FlavorTag = "sweet" | "savory" | "ocean" | "forest" | "smoky";

export interface FlavorSpec {
  readonly id: FlavorTag;
  readonly label: ActivityText;
  readonly tone: "rose" | "amber" | "cerulean" | "moss" | "plum";
  readonly particleHex: number;
}

export const FLAVOR_SPECS: Readonly<Record<FlavorTag, FlavorSpec>> = {
  sweet: {
    id: "sweet",
    label: { ko: "달콤", en: "Sweet" },
    tone: "rose",
    particleHex: 0xffb3c6,
  },
  savory: {
    id: "savory",
    label: { ko: "고소", en: "Savory" },
    tone: "amber",
    particleHex: 0xffd166,
  },
  ocean: {
    id: "ocean",
    label: { ko: "바다향", en: "Ocean" },
    tone: "cerulean",
    particleHex: 0x7dd3fc,
  },
  forest: {
    id: "forest",
    label: { ko: "숲향", en: "Forest" },
    tone: "moss",
    particleHex: 0x86efac,
  },
  smoky: {
    id: "smoky",
    label: { ko: "불향", en: "Smoky" },
    tone: "plum",
    particleHex: 0xfb923c,
  },
};

export type BeachFindKind = "shell" | "drift";

export type BeachFindMeshKind =
  | "scallop"
  | "conch"
  | "pearl_clam"
  | "starfish"
  | "sea_glass"
  | "amber_kelp"
  | "driftwood"
  | "message_bottle";

export interface BeachFindSpec {
  readonly id: string;
  readonly codexId: string;
  readonly kind: BeachFindKind;
  readonly meshKind: BeachFindMeshKind;
  readonly flavor: FlavorTag;
  readonly name: ActivityText;
  readonly description: ActivityText;
  readonly colorHex: number;
  readonly accentHex: number;
}

/** 등대 항구 모래밭 8종(조개 4종 `shell:*` + 표류물 4종 `drift:*`). 19 눈사람 장식과 ID를 공유한다. */
export const BEACH_FINDS: readonly BeachFindSpec[] = [
  {
    id: "shell:scallop",
    codexId: "codex:shell:scallop",
    kind: "shell",
    meshKind: "scallop",
    flavor: "savory",
    name: { ko: "부채가리비", en: "Fan Scallop" },
    description: {
      ko: "부채꼴 주름이 곱게 잡힌 항구 가리비. 불에 구우면 고소한 향이 퍼진다.",
      en: "A ribbed harbor scallop that turns rich and savory over campfire embers.",
    },
    colorHex: 0xf7e1c4,
    accentHex: 0xee9b7a,
  },
  {
    id: "shell:conch",
    codexId: "codex:shell:conch",
    kind: "shell",
    meshKind: "conch",
    flavor: "ocean",
    name: { ko: "소라 고둥", en: "Spiral Conch" },
    description: {
      ko: "귀에 대면 파도 소리가 들리는 나선형 고둥. 짭조름한 바다향이 깊다.",
      en: "A spiraled conch that hums with the tide and roasts into briny bites.",
    },
    colorHex: 0xf3b89a,
    accentHex: 0xfff3e0,
  },
  {
    id: "shell:pearl_clam",
    codexId: "codex:shell:pearl_clam",
    kind: "shell",
    meshKind: "pearl_clam",
    flavor: "sweet",
    name: { ko: "진주 대합", en: "Pearl Clam" },
    description: {
      ko: "속살에 은빛 광택이 감도는 조개. 달큰한 바다 꿀맛이 숨어 있다.",
      en: "A pearlescent clam with a delicate, naturally sweet coastal finish.",
    },
    colorHex: 0xe9dff2,
    accentHex: 0xfff9f0,
  },
  {
    id: "shell:starfish",
    codexId: "codex:shell:starfish",
    kind: "shell",
    meshKind: "starfish",
    flavor: "savory",
    name: { ko: "노을 불가사리", en: "Sunset Starfish" },
    description: {
      ko: "모래 위에서 햇살을 머금은 별 모양 불가사리. 굽기 재료로도, 장식으로도 예쁘다.",
      en: "A sun-warmed coastal starfish equally suited for skewers or winter decor.",
    },
    colorHex: 0xf27d63,
    accentHex: 0xf8c662,
  },
  {
    id: "drift:sea_glass",
    codexId: "codex:drift:sea_glass",
    kind: "drift",
    meshKind: "sea_glass",
    flavor: "sweet",
    name: { ko: "바다 유리조각", en: "Sea Glass" },
    description: {
      ko: "파도에 둥글게 깎인 청록 유리조각. 설탕 결정처럼 반짝여 달콤한 별사탕의 영감이 된다.",
      en: "Wave-tumbled teal sea glass that sparks sweet sugar-drop treats by the fire.",
    },
    colorHex: 0x5fd0cc,
    accentHex: 0xcffafe,
  },
  {
    id: "drift:amber_kelp",
    codexId: "codex:drift:amber_kelp",
    kind: "drift",
    meshKind: "amber_kelp",
    flavor: "ocean",
    name: { ko: "호박 다시마", en: "Amber Kelp" },
    description: {
      ko: "바닷바람에 꾸덕하게 마른 다시마 잎. 살짝 굽기만 해도 바삭한 바다칩이 된다.",
      en: "Sun-dried kelp ribbons that crisp up into savory ocean chips in seconds.",
    },
    colorHex: 0x9ca84c,
    accentHex: 0xd9b84e,
  },
  {
    id: "drift:driftwood",
    codexId: "codex:drift:driftwood",
    kind: "drift",
    meshKind: "driftwood",
    flavor: "smoky",
    name: { ko: "바닷바람 유목", en: "Driftwood Twig" },
    description: {
      ko: "소금기를 머금은 하얀 나뭇가지. 모닥불에 곁들이면 은은한 훈연향이 배어든다.",
      en: "Salt-cured driftwood that infuses campfire snacks with gentle smoky aroma.",
    },
    colorHex: 0xd9c2a3,
    accentHex: 0xa68966,
  },
  {
    id: "drift:message_bottle",
    codexId: "codex:drift:message_bottle",
    kind: "drift",
    meshKind: "message_bottle",
    flavor: "sweet",
    name: { ko: "유리병 쪽지", en: "Message Bottle" },
    description: {
      ko: "항구 어딘가에서 떠내려온 작은 유리병. 코르크 아래 향신 설탕과 짧은 안부가 들어 있다.",
      en: "A tiny corked bottle washed ashore with spiced harbor sugar and a warm note.",
    },
    colorHex: 0x8ecae6,
    accentHex: 0xe6be8a,
  },
];

export const BEACH_FIND_BY_ID: ReadonlyMap<string, BeachFindSpec> = new Map(
  BEACH_FINDS.map((item) => [item.id, item]),
);

export interface KnownMushroomSpec {
  readonly id: string;
  readonly name: ActivityText;
  readonly flavor: FlavorTag;
  readonly nocturnal?: boolean | undefined;
}

/** 4 버섯 목표(`5f90236c`)가 사용하는 버섯 ID·이름 단일 원천 매핑. 목록 밖의 `mushroom:*`도 접두사로 자동 수용한다. */
export const KNOWN_MUSHROOMS: readonly KnownMushroomSpec[] = [
  { id: MUSHROOM_SPECIES_BY_SLUG.scarlet.itemId, name: MUSHROOM_SPECIES_BY_SLUG.scarlet.name, flavor: "smoky" },
  { id: MUSHROOM_SPECIES_BY_SLUG.amber.itemId, name: MUSHROOM_SPECIES_BY_SLUG.amber.name, flavor: "savory" },
  { id: MUSHROOM_SPECIES_BY_SLUG.jade.itemId, name: MUSHROOM_SPECIES_BY_SLUG.jade.name, flavor: "forest" },
  { id: MUSHROOM_SPECIES_BY_SLUG.violet.itemId, name: MUSHROOM_SPECIES_BY_SLUG.violet.name, flavor: "sweet" },
  {
    id: MUSHROOM_SPECIES_BY_SLUG.moonlight.itemId,
    name: MUSHROOM_SPECIES_BY_SLUG.moonlight.name,
    flavor: "sweet",
    nocturnal: MUSHROOM_SPECIES_BY_SLUG.moonlight.nightOnly,
  },
  {
    id: MUSHROOM_SPECIES_BY_SLUG.starlight.itemId,
    name: MUSHROOM_SPECIES_BY_SLUG.starlight.name,
    flavor: "forest",
    nocturnal: MUSHROOM_SPECIES_BY_SLUG.starlight.nightOnly,
  },
];

const KNOWN_MUSHROOM_BY_ID: ReadonlyMap<string, KnownMushroomSpec> = new Map(
  KNOWN_MUSHROOMS.map((item) => [item.id, item]),
);

export interface RoastIngredientInfo {
  readonly id: string;
  readonly category: "shell" | "drift" | "mushroom";
  readonly name: ActivityText;
  readonly flavor: FlavorTag;
  readonly nocturnal?: boolean | undefined;
}

function formatUnknownSlug(slug: string): string {
  return slug
    .replace(/[_-]+/g, " ")
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** `shell:*`, `drift:*`, `mushroom:*` 재료 정보를 돌려준다. 모르는 버섯 ID도 안전하게 처리한다. */
export function resolveRoastIngredient(id: string): RoastIngredientInfo | null {
  const beach = BEACH_FIND_BY_ID.get(id);
  if (beach) {
    return {
      id: beach.id,
      category: beach.kind,
      name: beach.name,
      flavor: beach.flavor,
    };
  }
  const knownMushroom = KNOWN_MUSHROOM_BY_ID.get(id);
  if (knownMushroom) {
    return {
      id: knownMushroom.id,
      category: "mushroom",
      name: knownMushroom.name,
      flavor: knownMushroom.flavor,
      nocturnal: knownMushroom.nocturnal,
    };
  }
  if (id.startsWith("mushroom:") && id.length > "mushroom:".length) {
    const slug = id.slice("mushroom:".length);
    return {
      id,
      category: "mushroom",
      name: { ko: `들버섯 (${slug})`, en: `${formatUnknownSlug(slug)} Mushroom` },
      flavor: "forest",
    };
  }
  return null;
}

export function listHeldRoastIngredients(items: Readonly<Record<string, number>>): readonly (RoastIngredientInfo & { readonly count: number })[] {
  const result: (RoastIngredientInfo & { readonly count: number })[] = [];
  for (const key of Object.keys(items)) {
    if (!Object.prototype.hasOwnProperty.call(items, key)) continue;
    const count = items[key] ?? 0;
    if (count <= 0) continue;
    const info = resolveRoastIngredient(key);
    if (!info) continue;
    result.push({ ...info, count });
  }
  const order = { shell: 0, drift: 1, mushroom: 2 } as const;
  result.sort((a, b) => order[a.category] - order[b.category] || a.id.localeCompare(b.id));
  return result;
}

export interface SnackSpec {
  readonly id: string;
  readonly recipeId: string;
  readonly flavor: FlavorTag;
  readonly name: ActivityText;
  readonly description: ActivityText;
  readonly hint: ActivityText;
}

export const SNACK_RECIPES: readonly SnackSpec[] = [
  {
    id: "snack:marshmallow",
    recipeId: "recipe:marshmallow",
    flavor: "sweet",
    name: { ko: "모닥불 마시멜로", en: "Campfire Marshmallow" },
    description: {
      ko: "겉은 바삭하고 속은 사르르 녹는 기본 모닥불 간식.",
      en: "A golden, gooey classic roasted right over the embers with no ingredients needed.",
    },
    hint: { ko: "재료 없이 빈 꼬치로 바로 굽기", en: "Roast an empty skewer with no ingredients" },
  },
  {
    id: "snack:butter_scallop",
    recipeId: "recipe:butter_scallop",
    flavor: "savory",
    name: { ko: "노릇 가리비 구이", en: "Seared Scallop" },
    description: {
      ko: "육즙이 톡 터지는 고소한 항구 가리비 구이.",
      en: "A juicy harbor scallop kissed with golden campfire warmth.",
    },
    hint: { ko: "부채가리비로 굽기", en: "Roast with a Fan Scallop" },
  },
  {
    id: "snack:conch_skewer",
    recipeId: "recipe:conch_skewer",
    flavor: "ocean",
    name: { ko: "소라 꼬치구이", en: "Grilled Conch Skewer" },
    description: {
      ko: "바닷바람처럼 짭조름하고 쫄깃한 항구 별미.",
      en: "Chewy, briny conch roasted until fragrant like the sea breeze.",
    },
    hint: { ko: "소라 고둥으로 굽기", en: "Roast with a Spiral Conch" },
  },
  {
    id: "snack:sea_sugar_drop",
    recipeId: "recipe:sea_sugar_drop",
    flavor: "sweet",
    name: { ko: "바다 별사탕", en: "Sea Glass Candy" },
    description: {
      ko: "진주빛 설탕이 얇게 굳어 입안에서 반짝 녹는 과자.",
      en: "Translucent coastal sugar drops that melt with a pearly crunch.",
    },
    hint: { ko: "진주 대합 · 바다 유리조각 · 유리병 쪽지 중 하나로 굽기", en: "Roast with Pearl Clam, Sea Glass, or Message Bottle" },
  },
  {
    id: "snack:kelp_crisp",
    recipeId: "recipe:kelp_crisp",
    flavor: "ocean",
    name: { ko: "바삭 다시마칩", en: "Crispy Kelp Chips" },
    description: {
      ko: "불빛에 살짝 그을려 바삭바삭 소리 나는 바다 간식.",
      en: "Lightly toasted kelp ribbons with a bright oceanic crunch.",
    },
    hint: { ko: "호박 다시마로 굽기", en: "Roast with Amber Kelp" },
  },
  {
    id: "snack:harbor_skewer",
    recipeId: "recipe:harbor_skewer",
    flavor: "ocean",
    name: { ko: "등대 해물꼬치", en: "Harbor Seafood Skewer" },
    description: {
      ko: "회수 경사로에서 주운 두 가지 재료를 한 꼬치에 모은 모둠 구이.",
      en: "Two different slipway finds roasted together on one festive skewer.",
    },
    hint: { ko: "서로 다른 조개·표류물 2종을 함께 굽기", en: "Combine two different slipway finds" },
  },
  {
    id: "snack:driftwood_smoked",
    recipeId: "recipe:driftwood_smoked",
    flavor: "smoky",
    name: { ko: "유목 훈연 구이", en: "Driftwood Smoked Roast" },
    description: {
      ko: "소금기 밴 유목 연기가 은은하게 스며든 깊은 불향 간식.",
      en: "Infused with gentle sea-salt driftwood smoke for a cozy depth.",
    },
    hint: { ko: "바닷바람 유목을 넣어 굽기", en: "Roast with a Driftwood Twig" },
  },
  {
    id: "snack:mushroom_skewer",
    recipeId: "recipe:mushroom_skewer",
    flavor: "forest",
    name: { ko: "모닥불 버섯꼬치", en: "Campfire Mushroom Skewer" },
    description: {
      ko: "숲 향기가 모닥불 열기와 만나 촉촉하게 구워진 꼬치.",
      en: "Woodland mushrooms roasted tender and fragrant over glowing coals.",
    },
    hint: { ko: "버섯 재료를 꽂아 굽기", en: "Roast with any mushroom" },
  },
  {
    id: "snack:starlight_mushroom",
    recipeId: "recipe:starlight_mushroom",
    flavor: "sweet",
    name: { ko: "별빛 버섯구이", en: "Starlight Mushroom Tart" },
    description: {
      ko: "밤에만 피는 버섯을 노릇하게 구워 은은한 달콤함이 감도는 별미.",
      en: "Nocturnal mushrooms gently glazed into a softly glowing sweet bite.",
    },
    hint: { ko: "달빛 버섯 또는 별빛 버섯으로 굽기", en: "Roast with Moonlight or Starlight Cap" },
  },
  {
    id: "snack:surf_and_forest",
    recipeId: "recipe:surf_and_forest",
    flavor: "savory",
    name: { ko: "바다숲 모둠꼬치", en: "Surf & Forest Skewer" },
    description: {
      ko: "항구의 조개와 숲의 버섯이 어우러진 최고의 고소한 조합.",
      en: "Harbor bounty meets woodland harvest in one rich, savory skewer.",
    },
    hint: { ko: "조개·표류물 1개 + 버섯 1개를 함께 굽기", en: "Pair any slipway find with any mushroom" },
  },
  {
    id: "snack:charred_crunch",
    recipeId: "recipe:charred_crunch",
    flavor: "smoky",
    name: { ko: "바삭 그을린 꼬치", en: "Crispy Charred Skewer" },
    description: {
      ko: "조금 오래 구워 겉면이 바삭하게 그을렸지만, 의외로 불향을 좋아하는 몽글이 있다!",
      en: "A bit over-toasted and smoky — surprisingly, some Monggles adore the crunch!",
    },
    hint: { ko: "살짝 탄 구간에서 꺼내 보기", en: "Pull off the fire in the smoky charred zone" },
  },
];

export const SNACK_BY_ID: ReadonlyMap<string, SnackSpec> = new Map(
  SNACK_RECIPES.map((recipe) => [recipe.id, recipe]),
);

/**
 * 버섯 종류별 고유 맛(`scarlet` 불향 · `amber` 고소 · `violet` 달콤)을 저장·나누기까지 그대로 유지하기 위한
 * 변형 간식 ID. 도감 레시피(`recipe:mushroom_skewer`)는 공통 버섯꼬치와 공유한다.
 */
export const MUSHROOM_FLAVOR_SNACK_VARIANTS: Readonly<Partial<Record<FlavorTag, SnackSpec>>> = {
  smoky: {
    id: "snack:mushroom_skewer:smoky",
    recipeId: "recipe:mushroom_skewer",
    flavor: "smoky",
    name: { ko: "불향 버섯꼬치", en: "Smoky Mushroom Skewer" },
    description: {
      ko: "주홍 버섯의 짙은 훈연향이 모닥불 열기와 어우러진 꼬치.",
      en: "Scarlet mushrooms roasted over glowing coals with a rich smoky aroma.",
    },
    hint: { ko: "주홍 버섯을 꽂아 굽기", en: "Roast with Scarlet Cap mushrooms" },
  },
  savory: {
    id: "snack:mushroom_skewer:savory",
    recipeId: "recipe:mushroom_skewer",
    flavor: "savory",
    name: { ko: "고소 버섯꼬치", en: "Savory Mushroom Skewer" },
    description: {
      ko: "호박 버섯의 감칠맛이 촉촉하게 우러난 고소한 모닥불 꼬치.",
      en: "Amber mushrooms seared juicy and savory over the campfire.",
    },
    hint: { ko: "호박 버섯을 꽂아 굽기", en: "Roast with Amber Cap mushrooms" },
  },
  sweet: {
    id: "snack:mushroom_skewer:sweet",
    recipeId: "recipe:mushroom_skewer",
    flavor: "sweet",
    name: { ko: "달콤 버섯꼬치", en: "Sweet Mushroom Skewer" },
    description: {
      ko: "제비꽃 버섯 특유의 은은한 달콤함이 살아 있는 모닥불 꼬치.",
      en: "Violet mushrooms gently roasted to bring out their soft sweetness.",
    },
    hint: { ko: "제비꽃 버섯을 꽂아 굽기", en: "Roast with Violet Cap mushrooms" },
  },
};

export const ALL_SNACK_SPECS: readonly SnackSpec[] = [
  ...SNACK_RECIPES,
  ...Object.values(MUSHROOM_FLAVOR_SNACK_VARIANTS).filter((spec): spec is SnackSpec => spec !== undefined),
];

export type RoastDoneness = "raw" | "toasty" | "perfect" | "charred";

/**
 * 선택한 재료(0~2개)와 굽기 타이밍으로 완성 간식을 결정한다.
 * - 버섯 목표가 늦어져도 `mushroom:*` 접두사로 공통 버섯 간식·바다숲 모둠꼬치를 만든다.
 * - 특정 버섯(`scarlet`·`amber`·`jade`·`violet`·`moonlight`·`starlight`)이 단독으로 쓰일 때는
 *   해당 버섯의 맛 성격을 보존하는 저장 ID 또는 별빛 버섯구이로 이어진다.
 */
export function resolveRoastSnack(
  ingredientIds: readonly string[],
  doneness: Exclude<RoastDoneness, "raw">,
): SnackSpec {
  if (doneness === "charred") {
    return SNACK_BY_ID.get("snack:charred_crunch")!;
  }

  const infos = ingredientIds
    .map((id) => resolveRoastIngredient(id))
    .filter((item): item is RoastIngredientInfo => item !== null);

  if (infos.length === 0) {
    return SNACK_BY_ID.get("snack:marshmallow")!;
  }

  const mushrooms = infos.filter((item) => item.category === "mushroom");
  const beachItems = infos.filter((item) => item.category !== "mushroom");

  // 조개/표류물 + 버섯 교차 조합 -> 바다숲 모둠꼬치
  if (mushrooms.length > 0 && beachItems.length > 0) {
    return SNACK_BY_ID.get("snack:surf_and_forest")!;
  }

  // 버섯 전용 조합
  if (mushrooms.length > 0) {
    if (mushrooms.some((m) => m.nocturnal)) {
      return SNACK_BY_ID.get("snack:starlight_mushroom")!;
    }
    const primaryFlavor = mushrooms[0]!.flavor;
    const flavoredVariant = MUSHROOM_FLAVOR_SNACK_VARIANTS[primaryFlavor];
    if (flavoredVariant) {
      return flavoredVariant;
    }
    // 비취 버섯(forest) 및 알 수 없는 `mushroom:*`는 공통 버섯꼬치로 완성
    return SNACK_BY_ID.get("snack:mushroom_skewer")!;
  }

  // 여기부터는 조개·표류물만 선택됨
  if (beachItems.some((item) => item.id === "drift:driftwood")) {
    return SNACK_BY_ID.get("snack:driftwood_smoked")!;
  }

  if (beachItems.length >= 2 && beachItems[0]!.id !== beachItems[1]!.id) {
    const allSweet = beachItems.every((item) => item.flavor === "sweet");
    if (allSweet) {
      return SNACK_BY_ID.get("snack:sea_sugar_drop")!;
    }
    return SNACK_BY_ID.get("snack:harbor_skewer")!;
  }

  const first = beachItems[0]!;
  switch (first.id) {
    case "shell:scallop":
    case "shell:starfish":
      return SNACK_BY_ID.get("snack:butter_scallop")!;
    case "shell:conch":
      return SNACK_BY_ID.get("snack:conch_skewer")!;
    case "drift:amber_kelp":
      return SNACK_BY_ID.get("snack:kelp_crisp")!;
    case "shell:pearl_clam":
    case "drift:sea_glass":
    case "drift:message_bottle":
      return SNACK_BY_ID.get("snack:sea_sugar_drop")!;
    default:
      return SNACK_BY_ID.get("snack:harbor_skewer")!;
  }
}

/**
 * 구워진 간식의 실제 맛 계열을 산출한다.
 * 버섯 단품 구이(`snack:mushroom_skewer`)는 꽂은 버섯 종류의 고유 맛(`scarlet` 불향 · `amber` 고소 ·
 * `jade` 숲향 · `violet` 달콤)을 반영할 수 있도록 힌트를 제공한다.
 */
export function resolveSnackFlavor(snack: SnackSpec, usedIngredientIds?: readonly string[]): FlavorTag {
  if (snack.id === "snack:mushroom_skewer" && usedIngredientIds && usedIngredientIds.length > 0) {
    const firstMushroom = resolveRoastIngredient(usedIngredientIds[0]!);
    if (firstMushroom && firstMushroom.category === "mushroom") {
      return firstMushroom.flavor;
    }
  }
  return snack.flavor;
}

export function listHeldSnacks(items: Readonly<Record<string, number>>): readonly (SnackSpec & { readonly count: number })[] {
  const result: (SnackSpec & { readonly count: number })[] = [];
  for (const recipe of ALL_SNACK_SPECS) {
    if (!Object.prototype.hasOwnProperty.call(items, recipe.id)) continue;
    const count = items[recipe.id] ?? 0;
    if (count > 0) {
      result.push({ ...recipe, count });
    }
  }
  return result;
}

export function hasAnyHeldSnack(items: Readonly<Record<string, number>>): boolean {
  for (const recipe of ALL_SNACK_SPECS) {
    if (Object.prototype.hasOwnProperty.call(items, recipe.id) && (items[recipe.id] ?? 0) > 0) {
      return true;
    }
  }
  return false;
}

export interface ActivityMutationPayload {
  readonly itemDeltas?: readonly { readonly id: string; readonly delta: number }[] | undefined;
  readonly recordOps?: readonly { readonly id: string; readonly mode: "set" | "max" | "add"; readonly value: number }[] | undefined;
}

/** 5 조개 줍기 원자적 저장 요청. */
export function buildBeachPickupMutation(find: BeachFindSpec): ActivityMutationPayload {
  return {
    itemDeltas: [{ id: find.id, delta: 1 }],
    recordOps: [{ id: find.codexId, mode: "add", value: 1 }],
  };
}

/** 7 모닥불 굽기 원자적 저장 요청 (재료 소비 + 완성 간식 획득 + 레시피 기록을 한 요청에 담는다). */
export function buildRoastMutation(
  ingredientIds: readonly string[],
  snack: SnackSpec,
  doneness: Exclude<RoastDoneness, "raw">,
): ActivityMutationPayload {
  const consumed = new Map<string, number>();
  for (const id of ingredientIds) {
    consumed.set(id, (consumed.get(id) ?? 0) + 1);
  }
  const yieldCount = doneness === "perfect" ? 2 : 1;
  const itemDeltas: { readonly id: string; readonly delta: number }[] = [];
  for (const [id, qty] of consumed) {
    itemDeltas.push({ id, delta: -qty });
  }
  itemDeltas.push({ id: snack.id, delta: yieldCount });
  return {
    itemDeltas,
    recordOps: [{ id: snack.recipeId, mode: "add", value: 1 }],
  };
}

/** 7 구운 간식 바로 먹기 원자적 저장 요청. */
export function buildEatSnackMutation(snackId: string): ActivityMutationPayload {
  return {
    itemDeltas: [{ id: snackId, delta: -1 }],
  };
}

/** 16 간식 나누기 원자적 저장 요청 (간식 소비 + 나눔 횟수 + 몽글 취향 발견 기록). */
export function buildShareSnackMutation(
  snackId: string,
  discoveredTasteRecordId?: string | null,
): ActivityMutationPayload {
  const recordOps: { readonly id: string; readonly mode: "set" | "max" | "add"; readonly value: number }[] = [
    { id: "snack_share:given", mode: "add", value: 1 },
  ];
  if (discoveredTasteRecordId) {
    recordOps.push({ id: discoveredTasteRecordId, mode: "set", value: 1 });
  }
  return {
    itemDeltas: [{ id: snackId, delta: -1 }],
    recordOps,
  };
}

export function pickActivityText(text: ActivityText, locale: string | undefined): string {
  return locale?.toLowerCase().startsWith("en") ? text.en : text.ko;
}

export function formatMutationRejection(reason: string | undefined, locale: string | undefined): string {
  const isEn = locale?.toLowerCase().startsWith("en");
  switch (reason) {
    case "item_type_cap":
      return isEn
        ? "Your pouch already holds the maximum number of item kinds (64). Use an item before collecting new ones."
        : "주머니에 담을 수 있는 물건 종류(64종)가 가득 찼어요. 기존 물건을 쓴 뒤 다시 담아 주세요.";
    case "item_stack_cap":
      return isEn
        ? "You already have the maximum stack (99) of this item."
        : "이 물건은 이미 최대 수량(99개)을 가지고 있어요.";
    case "record_entry_cap":
      return isEn
        ? "Record book storage is full (256 entries)."
        : "도감 기록 칸(256건)이 가득 찼어요.";
    case "insufficient_items":
      return isEn
        ? "Not enough ingredients or snacks left — refreshed with the latest bag state."
        : "재료나 간식이 부족해 적용되지 않았어요. 최신 보유 수량을 확인해 주세요.";
    case "unsupported_host":
      return isEn
        ? "This host does not support activity storage yet."
        : "현재 연결된 호스트가 활동 저장을 아직 지원하지 않아요.";
    default:
      return isEn
        ? "Could not save right now. Please try again in a moment."
        : "지금은 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
  }
}
