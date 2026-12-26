export type MushroomSlug =
  | "scarlet"
  | "amber"
  | "jade"
  | "violet"
  | "moonlight"
  | "starlight";

export interface MushroomLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export interface MushroomSpecies {
  readonly slug: MushroomSlug;
  readonly itemId: `mushroom:${MushroomSlug}`;
  readonly codexRecordId: `codex:mushroom:${MushroomSlug}`;
  readonly nightOnly: boolean;
  readonly capHex: number;
  readonly spotHex: number;
  readonly glowHex: number;
  readonly capColorCss: string;
  readonly spotColorCss: string;
  readonly name: MushroomLocalizedText;
  readonly habitat: MushroomLocalizedText;
  readonly flavorNote: MushroomLocalizedText;
}

export interface MushroomPatchSpec {
  readonly id: string;
  readonly slug: MushroomSlug;
  /** 온천 버섯숲(`springs`) 지역 기준 좌표. */
  readonly lx: number;
  readonly lz: number;
  readonly scale: number;
  readonly yaw: number;
}

/** 채집 후 해당 군락이 다시 자라기까지의 대기 시간(ms). */
export const MUSHROOM_PATCH_REGROW_MS = 24_000;

/** 온천 버섯숲 입구 버섯 도감 안내대 좌표(`springs` 지역 기준). */
export const MUSHROOM_CODEX_STAND = {
  id: "mushroom-codex-stand",
  lx: 11,
  lz: 32,
  radius: 3.4,
} as const;

export const MUSHROOM_SPECIES: readonly MushroomSpecies[] = [
  {
    slug: "scarlet",
    itemId: "mushroom:scarlet",
    codexRecordId: "codex:mushroom:scarlet",
    nightOnly: false,
    capHex: 0xff3b3f,
    spotHex: 0xfff2cf,
    glowHex: 0xff6e54,
    capColorCss: "#ff3b3f",
    spotColorCss: "#fff2cf",
    name: { ko: "주홍 갓버섯", en: "Scarlet Cap" },
    habitat: { ko: "온천 숲 서쪽·동쪽 산책로", en: "West & east springs trail" },
    flavorNote: {
      ko: "불에 구우면 고소하고 달큼한 향이 살아나는 기본 버섯.",
      en: "Savory and slightly sweet when roasted over a campfire.",
    },
  },
  {
    slug: "amber",
    itemId: "mushroom:amber",
    codexRecordId: "codex:mushroom:amber",
    nightOnly: false,
    capHex: 0xffb020,
    spotHex: 0xfff8dc,
    glowHex: 0xffc84a,
    capColorCss: "#ffb020",
    spotColorCss: "#fff8dc",
    name: { ko: "황금 단풍버섯", en: "Golden Chanterelle" },
    habitat: { ko: "온천 입구 길가와 북서쪽 오솔길", en: "Springs entry & northwest path" },
    flavorNote: {
      ko: "살구처럼 은은한 향과 쫄깃한 식감으로 꼬치 간식에 잘 어울림.",
      en: "Delicate apricot aroma and tender bite, great for skewers.",
    },
  },
  {
    slug: "jade",
    itemId: "mushroom:jade",
    codexRecordId: "codex:mushroom:jade",
    nightOnly: false,
    capHex: 0x18d8b2,
    spotHex: 0xdffff6,
    glowHex: 0x45f2ce,
    capColorCss: "#18d8b2",
    spotColorCss: "#dffff6",
    name: { ko: "비취 이슬버섯", en: "Jade Dewcap" },
    habitat: { ko: "온천 김이 스미는 남서·북동 이끼밭", en: "Misty moss near lower & upper pools" },
    flavorNote: {
      ko: "촉촉한 온천 김을 머금어 구워도 즙이 마르지 않는 청량한 버섯.",
      en: "Soaks up hot-spring mist and stays juicy over embers.",
    },
  },
  {
    slug: "violet",
    itemId: "mushroom:violet",
    codexRecordId: "codex:mushroom:violet",
    nightOnly: false,
    capHex: 0xa458ff,
    spotHex: 0xf2e3ff,
    glowHex: 0xc28cff,
    capColorCss: "#a458ff",
    spotColorCss: "#f2e3ff",
    name: { ko: "자수정 삿갓버섯", en: "Amethyst Parasol" },
    habitat: { ko: "거대 보라 버섯 그늘 아래", en: "Beneath giant violet mushroom canopies" },
    flavorNote: {
      ko: "깊은 숲향이 배어 있어 다른 재료와 함께 굽기 좋은 풍미 버섯.",
      en: "Deep woodland aroma that pairs richly with other ingredients.",
    },
  },
  {
    slug: "moonlight",
    itemId: "mushroom:moonlight",
    codexRecordId: "codex:mushroom:moonlight",
    nightOnly: true,
    capHex: 0x62ecff,
    spotHex: 0xebffff,
    glowHex: 0x58eaff,
    capColorCss: "#62ecff",
    spotColorCss: "#ebffff",
    name: { ko: "달빛 반딧버섯", en: "Moonlit Glowcap" },
    habitat: { ko: "밤에만 정자 서쪽과 상단 탕 너머에서 빛남", en: "Glows only at night near the pavilion & upper bath" },
    flavorNote: {
      ko: "밤이 되어야 갓을 여는 야광 버섯. 구우면 부드러운 달빛 향이 남.",
      en: "Blooms only under night skies with a cool, luminous fragrance.",
    },
  },
  {
    slug: "starlight",
    itemId: "mushroom:starlight",
    codexRecordId: "codex:mushroom:starlight",
    nightOnly: true,
    capHex: 0xea7fff,
    spotHex: 0xfff0ff,
    glowHex: 0xf48cff,
    capColorCss: "#ea7fff",
    spotColorCss: "#fff0ff",
    name: { ko: "별빛 포자버섯", en: "Starspore Shroom" },
    habitat: { ko: "밤에만 테라스 동쪽과 북서쪽 깊은 숲에서 빛남", en: "Glows only at night by the terrace & northwest grove" },
    flavorNote: {
      ko: "포자가 별가루처럼 흩어지는 희귀 야광 버섯. 특별한 간식 재료.",
      en: "Rare night-blooming shroom shedding starry spores for special snacks.",
    },
  },
] as const;

export const MUSHROOM_SPECIES_BY_SLUG: Readonly<Record<MushroomSlug, MushroomSpecies>> = {
  scarlet: MUSHROOM_SPECIES[0]!,
  amber: MUSHROOM_SPECIES[1]!,
  jade: MUSHROOM_SPECIES[2]!,
  violet: MUSHROOM_SPECIES[3]!,
  moonlight: MUSHROOM_SPECIES[4]!,
  starlight: MUSHROOM_SPECIES[5]!,
};

/**
 * 온천 버섯숲(`springs`) 산책로 주변에 배치한 12개 채집 군락.
 * 모든 좌표는 `springs-layout.ts`의 `POOLS`, `GIANTS`, `LAMPS`, `DECK` 충돌체를 피한 보행 가능 지점이다.
 */
export const MUSHROOM_PATCHES: readonly MushroomPatchSpec[] = [
  { id: "mushroom-patch-scarlet-1", slug: "scarlet", lx: -24, lz: 9, scale: 1.0, yaw: 0.4 },
  { id: "mushroom-patch-scarlet-2", slug: "scarlet", lx: 27, lz: 10, scale: 0.94, yaw: 2.1 },
  { id: "mushroom-patch-amber-1", slug: "amber", lx: 30, lz: 35, scale: 1.04, yaw: 1.2 },
  { id: "mushroom-patch-amber-2", slug: "amber", lx: -21, lz: -24, scale: 0.96, yaw: 3.7 },
  { id: "mushroom-patch-jade-1", slug: "jade", lx: -15, lz: 29, scale: 0.98, yaw: 0.9 },
  { id: "mushroom-patch-jade-2", slug: "jade", lx: 15, lz: -36, scale: 1.02, yaw: 4.4 },
  { id: "mushroom-patch-violet-1", slug: "violet", lx: 19.5, lz: -24.5, scale: 1.0, yaw: 2.8 },
  { id: "mushroom-patch-violet-2", slug: "violet", lx: -29, lz: -8, scale: 0.95, yaw: 5.1 },
  { id: "mushroom-patch-moonlight-1", slug: "moonlight", lx: -6, lz: 31, scale: 1.05, yaw: 1.6 },
  { id: "mushroom-patch-moonlight-2", slug: "moonlight", lx: 0, lz: -41, scale: 1.0, yaw: 3.9 },
  { id: "mushroom-patch-starlight-1", slug: "starlight", lx: 14, lz: 34, scale: 1.04, yaw: 0.7 },
  { id: "mushroom-patch-starlight-2", slug: "starlight", lx: -24, lz: -29, scale: 0.98, yaw: 4.8 },
] as const;

export const MUSHROOM_PATCH_BY_ID: Readonly<Record<string, MushroomPatchSpec>> = Object.fromEntries(
  MUSHROOM_PATCHES.map((patch) => [patch.id, patch]),
);

/** 밤 전용 버섯이 피어나고 채집 가능해지는 기준. */
export function isMushroomNight(nightFactor: number, timeMode: string): boolean {
  return timeMode === "night" || nightFactor >= 0.45;
}

export function pickMushroomText(text: MushroomLocalizedText, locale: string | undefined): string {
  return locale === "en" ? text.en : text.ko;
}

export function getMushroomSaveErrorText(reason: string | undefined): MushroomLocalizedText {
  switch (reason) {
    case "item_stack_cap":
      return {
        ko: "이 버섯은 가방에 가득 찼어요(최대 99개).",
        en: "Your bag is full for this mushroom (max 99).",
      };
    case "item_type_cap":
      return {
        ko: "소지품 칸이 가득 차서 버섯을 더 담을 수 없어요.",
        en: "Your item pouch is full.",
      };
    case "record_entry_cap":
    case "record_value_cap":
      return {
        ko: "도감 기록 한도에 닿아 저장할 수 없어요.",
        en: "Codex record cap reached.",
      };
    default:
      return {
        ko: "지금은 채집 결과를 저장할 수 없어요.",
        en: "Could not save the harvest right now.",
      };
  }
}
