import type { WorldWeatherMode } from "../../../shared/world-types.js";

export interface SnowmanLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export const SNOWMAN_ACTIVITY_ID = "snowman" as const;
export const SNOWMAN_SPOT_ID = "plaza-snowman" as const;
export const SNOWMAN_BUILT_RECORD_ID = "snowman:built" as const;

/**
 * 중앙 길드 광장 개방 공간(스폰 (0, 0.4) 북동쪽 3.1m, 모닥불·크리스마스 트리·화단·장식 눈사람 모두 3m+ 이격).
 */
export const SNOWMAN_PLAZA_SPOT = {
  x: 2.4,
  z: -1.6,
  radius: 2.6,
  yaw: Math.atan2(0 - 2.4, 0.4 - -1.6),
} as const;

export const SNOWMAN_BUILD_DURATION_SEC = 0.85;
export const SNOWMAN_MELT_DURATION_SEC = 6.0;

export type SnowmanPhase = "none" | "building" | "standing" | "melting";
export type SnowmanScarfTone = "crimson" | "sky" | "amber" | "pine" | "lavender";
export type SnowmanHatKind = "beanie" | "tophat" | "bucket" | "none";
export type SnowmanNoseKind = "carrot" | "pinecone" | "button";
export type SnowmanArmKind = "twig" | "mitten";
export type SnowmanShellSlot = "buttons" | "brooch" | "cheeks";
export type ShellMeshKind = "fan" | "spiral" | "pearl" | "star";

export interface SnowmanDecoration {
  readonly scarf: SnowmanScarfTone;
  readonly hat: SnowmanHatKind;
  readonly nose: SnowmanNoseKind;
  readonly arms: SnowmanArmKind;
  readonly shells: Readonly<Partial<Record<SnowmanShellSlot, string>>>;
}

export const DEFAULT_SNOWMAN_DECORATION: SnowmanDecoration = {
  scarf: "crimson",
  hat: "beanie",
  nose: "carrot",
  arms: "twig",
  shells: {},
};

export interface SnowmanRuntimeState {
  readonly phase: SnowmanPhase;
  readonly buildProgress: number;
  readonly meltProgress: number;
  readonly decoration: SnowmanDecoration;
  readonly buildRevision: number;
}

export interface SnowmanShellInfo {
  readonly id: string;
  readonly slug: string;
  readonly count: number;
  readonly label: SnowmanLocalizedText;
  readonly colorHex: number;
  readonly meshKind: ShellMeshKind;
}

export const SCARF_OPTIONS: readonly {
  readonly id: SnowmanScarfTone;
  readonly label: SnowmanLocalizedText;
  readonly hex: number;
  readonly cssToken: string;
}[] = [
  { id: "crimson", label: { ko: "빨강", en: "Crimson" }, hex: 0xd63a4a, cssToken: "var(--world-ink-rose, var(--coral))" },
  { id: "sky", label: { ko: "하늘", en: "Sky" }, hex: 0x4ca3e0, cssToken: "var(--world-ink-cerulean, var(--aurora))" },
  { id: "amber", label: { ko: "꿀빛", en: "Amber" }, hex: 0xe2a036, cssToken: "var(--world-ink-amber, var(--warn))" },
  { id: "pine", label: { ko: "솔잎", en: "Pine" }, hex: 0x358f5e, cssToken: "var(--world-ink-moss, var(--positive))" },
  { id: "lavender", label: { ko: "라벤더", en: "Lavender" }, hex: 0x9b72cf, cssToken: "var(--world-ink-plum, var(--apex))" },
];

export const HAT_OPTIONS: readonly { readonly id: SnowmanHatKind; readonly label: SnowmanLocalizedText }[] = [
  { id: "beanie", label: { ko: "방울 털모자", en: "Knit Beanie" } },
  { id: "tophat", label: { ko: "실크햇", en: "Top Hat" } },
  { id: "bucket", label: { ko: "버킷햇", en: "Bucket Hat" } },
  { id: "none", label: { ko: "모자 없음", en: "No Hat" } },
];

export const NOSE_OPTIONS: readonly { readonly id: SnowmanNoseKind; readonly label: SnowmanLocalizedText }[] = [
  { id: "carrot", label: { ko: "당근", en: "Carrot" } },
  { id: "pinecone", label: { ko: "솔방울", en: "Pinecone" } },
  { id: "button", label: { ko: "단추", en: "Button" } },
];

export const ARM_OPTIONS: readonly { readonly id: SnowmanArmKind; readonly label: SnowmanLocalizedText }[] = [
  { id: "twig", label: { ko: "나뭇가지", en: "Twigs" } },
  { id: "mitten", label: { ko: "벙어리장갑", en: "Mittens" } },
];

export const SHELL_SLOT_OPTIONS: readonly {
  readonly id: SnowmanShellSlot;
  readonly label: SnowmanLocalizedText;
}[] = [
  { id: "buttons", label: { ko: "배 단추", en: "Belly Buttons" } },
  { id: "brooch", label: { ko: "모자 브로치", en: "Hat Brooch" } },
  { id: "cheeks", label: { ko: "볼 장식", en: "Cheek Pins" } },
];

export const SNOWMAN_TEXT = {
  buildPrompt: { ko: "눈사람 만들기", en: "Build snowman" },
  decoratePrompt: { ko: "눈사람 꾸미기", en: "Decorate snowman" },
  meltingPrompt: { ko: "녹는 눈사람 바라보기", en: "Watch snowman melt" },
  title: { ko: "광장 눈사람 꾸미기", en: "Plaza Snowman" },
  subtitle: {
    ko: "눈 오는 날에만 만날 수 있는 눈사람이에요. 날이 개면 천천히 녹아내립니다.",
    en: "Built on snowy days in the plaza. Gently melts when the weather clears.",
  },
  builtToast: {
    ko: "광장에 포근한 눈사람을 만들었어요! 목도리와 조개로 꾸며 보세요.",
    en: "You rolled up a cozy plaza snowman! Dress it up with a scarf and shells.",
  },
  meltingToast: {
    ko: "날이 개며 광장 눈사람이 천천히 녹고 있어요...",
    en: "The weather cleared, and your plaza snowman is gently melting...",
  },
  meltedToast: {
    ko: "눈사람이 반짝이는 물웅덩이로 녹아들었어요. 다음 눈 오는 날 새로 만들 수 있어요.",
    en: "The snowman melted into a shimmering puddle. Build a fresh one next snow!",
  },
  shellAttachedToast: (shellName: string, slotName: string): SnowmanLocalizedText => ({
    ko: `${shellName}을(를) 눈사람 ${slotName}에 달았어요!`,
    en: `Added ${shellName} to the snowman's ${slotName}!`,
  }),
  shellRemovedToast: {
    ko: "조개 장식을 내려놓았어요.",
    en: "Removed shell ornament.",
  },
  shellInsufficientToast: {
    ko: "보유한 조개가 부족해요. 항구 해변에서 더 주워 올 수 있어요.",
    en: "Not enough shells left. Gather more at the Harbor beach.",
  },
  sectionBasic: { ko: "기본 꾸미기", en: "Classic Style" },
  sectionScarf: { ko: "목도리", en: "Scarf" },
  sectionHat: { ko: "모자", en: "Hat" },
  sectionNose: { ko: "코", en: "Nose" },
  sectionArms: { ko: "팔", en: "Arms" },
  sectionShells: { ko: "조개 장식", en: "Shell Ornaments" },
  shellEmptyHint: {
    ko: "항구 해변에서 조개(shell)를 주우면 눈사람 단추나 브로치로 달 수 있어요.",
    en: "Collect shells at the Harbor beach to pin them onto your snowman.",
  },
  clearSlot: { ko: "장식 빼기", en: "Clear slot" },
  meltingBanner: {
    ko: "눈이 그쳐 눈사람이 천천히 녹고 있어요.",
    en: "The snow stopped — the snowman is gently melting.",
  },
  builtCountLabel: (count: number): SnowmanLocalizedText => ({
    ko: `지금까지 만든 눈사람 ${count}개`,
    en: `${count} snowmen built`,
  }),
  close: { ko: "닫기", en: "Close" },
} as const;

export function pickSnowmanText(text: SnowmanLocalizedText, locale: string | undefined): string {
  return locale?.toLowerCase().startsWith("en") ? text.en : text.ko;
}

interface KnownShellCatalogEntry {
  readonly label: SnowmanLocalizedText;
  readonly colorHex: number;
  readonly meshKind: ShellMeshKind;
}

const KNOWN_SHELL_CATALOG: Readonly<Record<string, KnownShellCatalogEntry>> = {
  scallop: { label: { ko: "가리비 조개", en: "Scallop Shell" }, colorHex: 0xf6c3b6, meshKind: "fan" },
  pink_scallop: { label: { ko: "분홍 가리비", en: "Pink Scallop" }, colorHex: 0xf9a8c4, meshKind: "fan" },
  conch: { label: { ko: "소라 껍데기", en: "Conch Shell" }, colorHex: 0xf4cfa0, meshKind: "spiral" },
  spiral: { label: { ko: "고둥 소라", en: "Spiral Shell" }, colorHex: 0xe7c697, meshKind: "spiral" },
  turban: { label: { ko: "뿔소라", en: "Turban Shell" }, colorHex: 0xdab894, meshKind: "spiral" },
  pearl: { label: { ko: "진주 조개", en: "Pearl Shell" }, colorHex: 0xf2f4ff, meshKind: "pearl" },
  pearl_oyster: { label: { ko: "진주 굴조개", en: "Pearl Oyster" }, colorHex: 0xedf2ff, meshKind: "pearl" },
  clam: { label: { ko: "바지락 조개", en: "Clam Shell" }, colorHex: 0xd9e6f2, meshKind: "fan" },
  white_clam: { label: { ko: "하얀 조개", en: "White Clam" }, colorHex: 0xf5f7fa, meshKind: "fan" },
  star: { label: { ko: "별조개", en: "Star Shell" }, colorHex: 0xffe08a, meshKind: "star" },
  starfish: { label: { ko: "불가사리 장식", en: "Sea Star" }, colorHex: 0xffb38a, meshKind: "star" },
  coral: { label: { ko: "산호 조각", en: "Coral Piece" }, colorHex: 0xff8c82, meshKind: "star" },
  abalone: { label: { ko: "전복 껍데기", en: "Abalone Shell" }, colorHex: 0x7fd8d0, meshKind: "pearl" },
  mussel: { label: { ko: "홍합 조개", en: "Blue Mussel" }, colorHex: 0x6f89b8, meshKind: "fan" },
  sea_glass: { label: { ko: "바다 유리", en: "Sea Glass" }, colorHex: 0x8be2e8, meshKind: "pearl" },
  seaglass: { label: { ko: "바다 유리", en: "Sea Glass" }, colorHex: 0x8be2e8, meshKind: "pearl" },
  driftwood: { label: { ko: "바다 유목", en: "Driftwood" }, colorHex: 0xb9916d, meshKind: "spiral" },
  bottle: { label: { ko: "유리병 조각", en: "Sea Bottle" }, colorHex: 0x9ae6c5, meshKind: "pearl" },
};

const FALLBACK_SHELL_COLORS = [0xf6c3b6, 0x9ce3df, 0xffe094, 0xd8c2ff, 0xf2f4ff, 0xffb5a7] as const;
const FALLBACK_SHELL_KINDS: readonly ShellMeshKind[] = ["fan", "spiral", "pearl", "star"];

function hashSlug(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i += 1) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function humanizeSlug(slug: string): string {
  return slug
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * `shell:<slug>` 또는 `drift:<slug>` ID를 눈사람 장식 정보로 해석한다.
 * e85e4000이 추가하는 어떤 새로운 `shell:*` 슬러그도 자동으로 색·모양·이름을 얻는다.
 */
export function describeSnowmanShell(id: string, count = 1): SnowmanShellInfo | null {
  let slug = "";
  if (id.startsWith("shell:")) {
    slug = id.slice("shell:".length);
  } else if (id.startsWith("drift:")) {
    slug = id.slice("drift:".length);
  } else {
    return null;
  }
  if (!slug) return null;

  const known = KNOWN_SHELL_CATALOG[slug];
  if (known) {
    return {
      id,
      slug,
      count,
      label: known.label,
      colorHex: known.colorHex,
      meshKind: known.meshKind,
    };
  }

  // 부분 키워드 일치(예: `golden_scallop`, `moon_conch`, `harbor_pearl`)
  for (const [key, entry] of Object.entries(KNOWN_SHELL_CATALOG)) {
    if (slug.includes(key)) {
      return {
        id,
        slug,
        count,
        label: {
          ko: `${entry.label.ko} (${slug.replace(/[_-]+/g, " ")})`,
          en: humanizeSlug(slug),
        },
        colorHex: entry.colorHex,
        meshKind: entry.meshKind,
      };
    }
  }

  const h = hashSlug(slug);
  const pretty = humanizeSlug(slug);
  return {
    id,
    slug,
    count,
    label: {
      ko: id.startsWith("shell:") ? `바다 조개 · ${pretty}` : `표류물 · ${pretty}`,
      en: pretty,
    },
    colorHex: FALLBACK_SHELL_COLORS[h % FALLBACK_SHELL_COLORS.length]!,
    meshKind: FALLBACK_SHELL_KINDS[h % FALLBACK_SHELL_KINDS.length]!,
  };
}

/** 소지품(`activityItems`)에서 눈사람에 달 수 있는 `shell:*`·`drift:*` 목록을 정렬해 돌려준다. */
export function listOwnedSnowmanShells(items: Readonly<Record<string, number>>): readonly SnowmanShellInfo[] {
  const out: SnowmanShellInfo[] = [];
  for (const [id, rawCount] of Object.entries(items)) {
    if (typeof rawCount !== "number" || rawCount <= 0) continue;
    const info = describeSnowmanShell(id, Math.floor(rawCount));
    if (info) out.push(info);
  }
  out.sort((a, b) => {
    const aIsShell = a.id.startsWith("shell:") ? 0 : 1;
    const bIsShell = b.id.startsWith("shell:") ? 0 : 1;
    if (aIsShell !== bIsShell) return aIsShell - bIsShell;
    return a.id.localeCompare(b.id);
  });
  return out;
}

export function getScarfHex(tone: SnowmanScarfTone): number {
  for (const opt of SCARF_OPTIONS) {
    if (opt.id === tone) return opt.hex;
  }
  return SCARF_OPTIONS[0]!.hex;
}

// ─── 모듈 상태 저장소 (3D 스테이지 ↔ 오버레이 UI 즉시 동기화) ─────────────────────────

type SnowmanListener = () => void;

let state: SnowmanRuntimeState = {
  phase: "none",
  buildProgress: 0,
  meltProgress: 0,
  decoration: DEFAULT_SNOWMAN_DECORATION,
  buildRevision: 0,
};

const listeners = new Set<SnowmanListener>();

function emitState(next: SnowmanRuntimeState): void {
  state = next;
  for (const fn of listeners) fn();
}

export function getSnowmanRuntimeState(): SnowmanRuntimeState {
  return state;
}

export function subscribeSnowmanState(listener: SnowmanListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function startBuildingSnowman(): boolean {
  if (state.phase !== "none") return false;
  emitState({
    phase: "building",
    buildProgress: 0,
    meltProgress: 0,
    decoration: { ...DEFAULT_SNOWMAN_DECORATION, shells: {} },
    buildRevision: state.buildRevision + 1,
  });
  return true;
}

export function updateSnowmanStyle(
  patch: Partial<Pick<SnowmanDecoration, "scarf" | "hat" | "nose" | "arms">>,
): void {
  if (state.phase === "none") return;
  emitState({
    ...state,
    decoration: {
      ...state.decoration,
      ...patch,
    },
  });
}

export function setSnowmanShellSlot(slot: SnowmanShellSlot, shellId: string | null): void {
  if (state.phase === "none") return;
  const nextShells: Partial<Record<SnowmanShellSlot, string>> = { ...state.decoration.shells };
  if (shellId) {
    nextShells[slot] = shellId;
  } else {
    delete nextShells[slot];
  }
  emitState({
    ...state,
    decoration: {
      ...state.decoration,
      shells: nextShells,
    },
  });
}

export interface SnowmanStepResult {
  readonly startedMelting: boolean;
  readonly finishedMelting: boolean;
  readonly finishedBuilding: boolean;
}

/**
 * 매 프레임 날씨와 경과 시간(dt)에 맞춰 눈사람 생성·녹음 상태를 전진시킨다.
 * - 눈이 오는 날(`snow`): building -> standing (녹던 중 다시 눈이 오면 서서히 되살아남)
 * - 날이 갠 뒤(`!snow`): standing/building -> melting -> none (매번 새로 꾸미도록 초기화)
 */
export function stepSnowmanLifecycle(weather: WorldWeatherMode, dt: number): SnowmanStepResult {
  let startedMelting = false;
  let finishedMelting = false;
  let finishedBuilding = false;
  const safeDt = Math.max(0, Math.min(dt, 0.25));

  if (state.phase === "none") {
    return { startedMelting, finishedMelting, finishedBuilding };
  }

  if (weather === "snow") {
    if (state.phase === "building") {
      const nextProgress = Math.min(1, state.buildProgress + safeDt / SNOWMAN_BUILD_DURATION_SEC);
      if (nextProgress >= 1) {
        finishedBuilding = true;
        emitState({ ...state, phase: "standing", buildProgress: 1, meltProgress: 0 });
      } else {
        state = { ...state, buildProgress: nextProgress };
      }
    } else if (state.phase === "melting") {
      // 아직 녹는 도중에 다시 눈이 내리면 눈사람이 다시 단단해진다.
      const nextMelt = Math.max(0, state.meltProgress - safeDt / (SNOWMAN_MELT_DURATION_SEC * 0.45));
      if (nextMelt <= 0) {
        emitState({ ...state, phase: "standing", meltProgress: 0 });
      } else {
        state = { ...state, meltProgress: nextMelt };
      }
    }
    return { startedMelting, finishedMelting, finishedBuilding };
  }

  // 눈이 아닌 날씨(맑음·벚꽃·비): 눈사람이 천천히 녹는다.
  if (state.phase === "standing" || state.phase === "building") {
    startedMelting = true;
    emitState({
      ...state,
      phase: "melting",
      buildProgress: 1,
      meltProgress: Math.min(1, safeDt / SNOWMAN_MELT_DURATION_SEC),
    });
    return { startedMelting, finishedMelting, finishedBuilding };
  }

  if (state.phase === "melting") {
    const nextMelt = Math.min(1, state.meltProgress + safeDt / SNOWMAN_MELT_DURATION_SEC);
    if (nextMelt >= 1) {
      finishedMelting = true;
      emitState({
        phase: "none",
        buildProgress: 0,
        meltProgress: 0,
        decoration: { ...DEFAULT_SNOWMAN_DECORATION, shells: {} },
        buildRevision: state.buildRevision,
      });
    } else {
      state = { ...state, meltProgress: nextMelt };
    }
  }

  return { startedMelting, finishedMelting, finishedBuilding };
}

export function isSnowmanSpotVisible(weather: WorldWeatherMode): boolean {
  if (weather === "snow") return true;
  return state.phase !== "none";
}

export function resetSnowmanStateForTests(): void {
  state = {
    phase: "none",
    buildProgress: 0,
    meltProgress: 0,
    decoration: DEFAULT_SNOWMAN_DECORATION,
    buildRevision: 0,
  };
}
