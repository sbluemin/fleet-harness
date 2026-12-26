import { MAX_ACTIVITY_NOTE_LEN } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { FRONT, SCOPE } from "../../engine/regions/maple/maple-layout.js";

export type ConstellationSeason = "spring" | "summer" | "autumn" | "winter";

export interface ConstellationLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export const CONSTELLATION_ACTIVITY_ID = "constellation" as const;
export const CONSTELLATION_SPOT_ID = "maple-observatory-scope" as const;
export const CONSTELLATION_CAMERA_ID = "constellation-scope" as const;
export const CONSTELLATION_SPOT_REGION = "maple" as const;
export const CONSTELLATION_SPOT_LX = SCOPE.x;
export const CONSTELLATION_SPOT_LZ = SCOPE.z;
export const CONSTELLATION_SPOT_RADIUS = 2.8;
export const CONSTELLATION_NOTE_PREFIX = "constellation:" as const;
export const MAX_CONSTELLATIONS_PER_SEASON = 4;
export const MAX_CONSTELLATION_NAME_LEN = 24;
export const MAX_CONSTELLATION_EDGES = 24;
export const MAX_CONSTELLATION_NOTE_LEN = MAX_ACTIVITY_NOTE_LEN;

export interface StarNode {
  readonly index: number;
  /** 망원경 원형 시야 안 정규화 좌표 (0..1, 중심 0.5). */
  readonly x: number;
  readonly y: number;
  /** 1 = 가장 밝은 1등성, 3 = 은은한 별. */
  readonly mag: 1 | 2 | 3;
  readonly tint: "gold" | "blue" | "ivory" | "warm";
}

export interface BackgroundStar {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly opacity: number;
}

export interface SeasonalSkySpec {
  readonly season: ConstellationSeason;
  readonly label: ConstellationLocalizedText;
  readonly skyTitle: ConstellationLocalizedText;
  readonly skyNote: ConstellationLocalizedText;
  readonly stars: readonly StarNode[];
  readonly backgroundStars: readonly BackgroundStar[];
}

export type ConstellationEdge = readonly [number, number];

export interface SavedConstellation {
  readonly id: string;
  readonly season: ConstellationSeason;
  readonly slot: number;
  readonly name: string;
  readonly edges: readonly ConstellationEdge[];
}

export const CONSTELLATION_SEASONS: readonly ConstellationSeason[] = [
  "spring",
  "summer",
  "autumn",
  "winter",
];

function makeBackgroundStars(seedOffset: number, count: number): readonly BackgroundStar[] {
  const out: BackgroundStar[] = [];
  for (let i = 0; i < count; i += 1) {
    const s1 = Math.sin((i + seedOffset) * 127.1 + 311.7) * 43758.5453;
    const s2 = Math.sin((i + seedOffset) * 269.5 + 183.3) * 43758.5453;
    const s3 = Math.sin((i + seedOffset) * 419.2 + 97.1) * 43758.5453;
    const a = (s1 - Math.floor(s1)) * Math.PI * 2;
    const r = Math.sqrt(s2 - Math.floor(s2)) * 0.45;
    const x = 0.5 + Math.cos(a) * r;
    const y = 0.5 + Math.sin(a) * r;
    const f = s3 - Math.floor(s3);
    out.push({
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      r: 0.9 + f * 1.1,
      opacity: 0.25 + f * 0.42,
    });
  }
  return out;
}

export const SEASONAL_SKIES: Readonly<Record<ConstellationSeason, SeasonalSkySpec>> = {
  spring: {
    season: "spring",
    label: { ko: "봄", en: "Spring" },
    skyTitle: { ko: "봄 하늘 · 아크투루스 들판", en: "Spring Sky · Arcturus Meadow" },
    skyNote: {
      ko: "따스한 호박빛 별과 큰국자 별빛이 맑게 펼쳐진 봄밤의 시야입니다.",
      en: "Warm amber stars and the spring diamond shimmer across the lens.",
    },
    stars: [
      { index: 0, x: 0.23, y: 0.34, mag: 1, tint: "ivory" },
      { index: 1, x: 0.31, y: 0.28, mag: 2, tint: "ivory" },
      { index: 2, x: 0.39, y: 0.32, mag: 2, tint: "blue" },
      { index: 3, x: 0.47, y: 0.38, mag: 2, tint: "ivory" },
      { index: 4, x: 0.56, y: 0.34, mag: 1, tint: "gold" },
      { index: 5, x: 0.59, y: 0.46, mag: 2, tint: "warm" },
      { index: 6, x: 0.48, y: 0.50, mag: 3, tint: "ivory" },
      { index: 7, x: 0.72, y: 0.42, mag: 1, tint: "warm" },
      { index: 8, x: 0.66, y: 0.61, mag: 2, tint: "blue" },
      { index: 9, x: 0.54, y: 0.72, mag: 1, tint: "blue" },
      { index: 10, x: 0.37, y: 0.68, mag: 2, tint: "ivory" },
      { index: 11, x: 0.26, y: 0.55, mag: 2, tint: "gold" },
      { index: 12, x: 0.42, y: 0.19, mag: 3, tint: "blue" },
      { index: 13, x: 0.67, y: 0.24, mag: 3, tint: "gold" },
      { index: 14, x: 0.77, y: 0.58, mag: 3, tint: "ivory" },
    ],
    backgroundStars: makeBackgroundStars(11, 34),
  },
  summer: {
    season: "summer",
    label: { ko: "여름", en: "Summer" },
    skyTitle: { ko: "여름 하늘 · 은하수 대삼각형", en: "Summer Sky · Milky Way Triangle" },
    skyNote: {
      ko: "직녀성과 견우성 사이로 푸른 은하수 별빛이 흐르는 여름의 시야입니다.",
      en: "Vega, Altair, and Deneb glow brightly along the summer river of stars.",
    },
    stars: [
      { index: 0, x: 0.34, y: 0.24, mag: 1, tint: "blue" },
      { index: 1, x: 0.64, y: 0.29, mag: 1, tint: "ivory" },
      { index: 2, x: 0.52, y: 0.68, mag: 1, tint: "gold" },
      { index: 3, x: 0.48, y: 0.42, mag: 2, tint: "blue" },
      { index: 4, x: 0.38, y: 0.39, mag: 3, tint: "ivory" },
      { index: 5, x: 0.61, y: 0.45, mag: 2, tint: "blue" },
      { index: 6, x: 0.74, y: 0.41, mag: 2, tint: "ivory" },
      { index: 7, x: 0.25, y: 0.44, mag: 2, tint: "warm" },
      { index: 8, x: 0.31, y: 0.62, mag: 2, tint: "gold" },
      { index: 9, x: 0.42, y: 0.57, mag: 3, tint: "ivory" },
      { index: 10, x: 0.65, y: 0.63, mag: 2, tint: "warm" },
      { index: 11, x: 0.76, y: 0.56, mag: 3, tint: "blue" },
      { index: 12, x: 0.50, y: 0.18, mag: 3, tint: "ivory" },
      { index: 13, x: 0.23, y: 0.29, mag: 3, tint: "blue" },
      { index: 14, x: 0.46, y: 0.79, mag: 2, tint: "warm" },
    ],
    backgroundStars: makeBackgroundStars(103, 38),
  },
  autumn: {
    season: "autumn",
    label: { ko: "가을", en: "Autumn" },
    skyTitle: { ko: "가을 하늘 · 페가수스 사각형", en: "Autumn Sky · Great Square" },
    skyNote: {
      ko: "맑고 높은 단풍 언덕 위로 고요한 가을 별자리가 선명하게 떠 있습니다.",
      en: "Crisp high-altitude autumn stars form a serene square above the maple hill.",
    },
    stars: [
      { index: 0, x: 0.36, y: 0.33, mag: 1, tint: "ivory" },
      { index: 1, x: 0.62, y: 0.31, mag: 1, tint: "gold" },
      { index: 2, x: 0.64, y: 0.57, mag: 1, tint: "ivory" },
      { index: 3, x: 0.38, y: 0.59, mag: 1, tint: "blue" },
      { index: 4, x: 0.25, y: 0.26, mag: 2, tint: "warm" },
      { index: 5, x: 0.22, y: 0.46, mag: 2, tint: "ivory" },
      { index: 6, x: 0.28, y: 0.70, mag: 2, tint: "gold" },
      { index: 7, x: 0.50, y: 0.21, mag: 2, tint: "blue" },
      { index: 8, x: 0.74, y: 0.24, mag: 2, tint: "warm" },
      { index: 9, x: 0.78, y: 0.44, mag: 3, tint: "ivory" },
      { index: 10, x: 0.74, y: 0.68, mag: 2, tint: "blue" },
      { index: 11, x: 0.51, y: 0.74, mag: 1, tint: "warm" },
      { index: 12, x: 0.49, y: 0.45, mag: 3, tint: "gold" },
      { index: 13, x: 0.34, y: 0.19, mag: 3, tint: "ivory" },
      { index: 14, x: 0.60, y: 0.80, mag: 3, tint: "blue" },
    ],
    backgroundStars: makeBackgroundStars(217, 34),
  },
  winter: {
    season: "winter",
    label: { ko: "겨울", en: "Winter" },
    skyTitle: { ko: "겨울 하늘 · 시리우스와 삼태성", en: "Winter Sky · Sirius & Belt" },
    skyNote: {
      ko: "가장 밝은 겨울 1등성들이 보석처럼 촘촘히 빛나는 천문대 시야입니다.",
      en: "Brilliant winter first-magnitude stars sparkle crisply through the brass scope.",
    },
    stars: [
      { index: 0, x: 0.34, y: 0.26, mag: 1, tint: "warm" },
      { index: 1, x: 0.58, y: 0.28, mag: 1, tint: "blue" },
      { index: 2, x: 0.41, y: 0.48, mag: 2, tint: "ivory" },
      { index: 3, x: 0.47, y: 0.46, mag: 2, tint: "blue" },
      { index: 4, x: 0.53, y: 0.44, mag: 2, tint: "ivory" },
      { index: 5, x: 0.36, y: 0.67, mag: 1, tint: "blue" },
      { index: 6, x: 0.61, y: 0.64, mag: 1, tint: "ivory" },
      { index: 7, x: 0.74, y: 0.71, mag: 1, tint: "blue" },
      { index: 8, x: 0.73, y: 0.47, mag: 1, tint: "gold" },
      { index: 9, x: 0.68, y: 0.20, mag: 2, tint: "warm" },
      { index: 10, x: 0.45, y: 0.16, mag: 2, tint: "gold" },
      { index: 11, x: 0.23, y: 0.39, mag: 2, tint: "warm" },
      { index: 12, x: 0.24, y: 0.58, mag: 3, tint: "ivory" },
      { index: 13, x: 0.49, y: 0.79, mag: 3, tint: "blue" },
      { index: 14, x: 0.79, y: 0.34, mag: 3, tint: "ivory" },
    ],
    backgroundStars: makeBackgroundStars(331, 40),
  },
};

export const CONSTELLATION_TEXT = {
  prompt: { ko: "망원경으로 별자리 보기", en: "Look through telescope" },
  title: { ko: "단풍 천문대 망원경", en: "Maple Observatory Telescope" },
  currentSeasonBadge: { ko: "지금 계절", en: "Now" },
  daylightHint: {
    ko: "낮에는 별빛 필터로 관측 중이에요. 밤하늘에서는 더 또렷합니다.",
    en: "Viewing with starlight filter — even brighter under night skies.",
  },
  instructions: {
    ko: "별을 차례로 눌러 선을 잇고, 나만의 이름을 붙여 하늘에 남겨 보세요.",
    en: "Click stars in sequence to draw lines, then name your constellation.",
  },
  namePlaceholder: { ko: "별자리 이름 (예: 겨울 고래자리)", en: "Constellation name (e.g. Winter Whale)" },
  saveButton: { ko: "별자리 새기기", en: "Save constellation" },
  updateButton: { ko: "별자리 고치기", en: "Update constellation" },
  undoButton: { ko: "한 선 되돌리기", en: "Undo line" },
  clearButton: { ko: "선 지우기", en: "Clear" },
  newButton: { ko: "새로 그리기", en: "New" },
  deleteButton: { ko: "지우기", en: "Delete" },
  closeButton: { ko: "망원경에서 물러나기", en: "Step back" },
  savedHeading: (count: number, max: number): ConstellationLocalizedText => ({
    ko: `이 계절에 새긴 별자리 (${count}/${max})`,
    en: `Saved in this sky (${count}/${max})`,
  }),
  emptySaved: {
    ko: "아직 새긴 별자리가 없어요. 두 개 이상의 별을 이어 첫 별자리를 남겨 보세요.",
    en: "No saved constellations yet. Connect two or more stars to chart your first.",
  },
  edgeCountLabel: (count: number): ConstellationLocalizedText => ({
    ko: `이은 별선 ${count}개`,
    en: `${count} star line${count === 1 ? "" : "s"}`,
  }),
  needEdgesToast: {
    ko: "별을 두 개 이상 이어야 별자리를 새길 수 있어요.",
    en: "Connect at least two stars before saving.",
  },
  needNameToast: {
    ko: "별자리 이름을 먼저 적어 주세요.",
    en: "Give your constellation a name first.",
  },
  slotsFullToast: {
    ko: "이 계절 하늘은 4개까지 새길 수 있어요. 기존 별자리를 골라 고치거나 지워 주세요.",
    en: "Up to 4 constellations per season. Select one to edit or delete first.",
  },
  savedToast: (name: string): ConstellationLocalizedText => ({
    ko: `「${name}」 별자리를 천문대 하늘에 새겼어요! 다시 와도 그대로 빛납니다.`,
    en: `Charted "${name}" in the observatory sky! It will shine whenever you return.`,
  }),
  deletedToast: (name: string): ConstellationLocalizedText => ({
    ko: `「${name}」 별자리를 성도에서 지웠어요.`,
    en: `Removed "${name}" from the star chart.`,
  }),
  saveFailedToast: {
    ko: "저장 공간 한도에 도달해 새 별자리를 추가하지 못했어요.",
    en: "Storage limit reached; existing constellations were preserved.",
  },
} as const;

export function pickConstellationText(text: ConstellationLocalizedText, locale: string | undefined): string {
  return locale?.toLowerCase().startsWith("en") ? text.en : text.ko;
}

export function normalizeEdge(a: number, b: number): ConstellationEdge | null {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || a < 0 || b < 0) return null;
  return a < b ? [a, b] : [b, a];
}

export function toggleEdgeInList(
  edges: readonly ConstellationEdge[],
  a: number,
  b: number,
): readonly ConstellationEdge[] {
  const norm = normalizeEdge(a, b);
  if (!norm) return edges;
  const idx = edges.findIndex(([x, y]) => x === norm[0] && y === norm[1]);
  if (idx >= 0) {
    return [...edges.slice(0, idx), ...edges.slice(idx + 1)];
  }
  if (edges.length >= MAX_CONSTELLATION_EDGES) return edges;
  return [...edges, norm];
}

export function sanitizeConstellationName(raw: string): string {
  return raw
    .replace(/[\r\n\t|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CONSTELLATION_NAME_LEN);
}

/**
 * `activityNotes` 저장 문자열 형식: `<name>|<a-b>,<c-d>,...` (최대 240자).
 */
export function serializeConstellationNote(
  rawName: string,
  edges: readonly ConstellationEdge[],
): string | null {
  const name = sanitizeConstellationName(rawName);
  if (!name || edges.length === 0) return null;

  const seen = new Set<string>();
  const parts: string[] = [];
  for (const [a, b] of edges) {
    const norm = normalizeEdge(a, b);
    if (!norm) continue;
    const key = `${norm[0]}-${norm[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(key);
    if (parts.length >= MAX_CONSTELLATION_EDGES) break;
  }
  if (parts.length === 0) return null;

  const serialized = `${name}|${parts.join(",")}`;
  if (serialized.length > MAX_CONSTELLATION_NOTE_LEN) {
    return null;
  }
  return serialized;
}

const NOTE_ID_RE = /^constellation:(spring|summer|autumn|winter)-([1-4])$/;

export function makeConstellationNoteId(season: ConstellationSeason, slot: number): string {
  return `${CONSTELLATION_NOTE_PREFIX}${season}-${slot}`;
}

export function parseConstellationNote(id: string, raw: string): SavedConstellation | null {
  const match = NOTE_ID_RE.exec(id);
  if (!match) return null;
  const season = match[1] as ConstellationSeason;
  const slot = Number(match[2]);
  const sep = raw.indexOf("|");
  if (sep <= 0 || sep >= raw.length - 1) return null;

  const name = sanitizeConstellationName(raw.slice(0, sep));
  if (!name) return null;

  const maxIndex = SEASONAL_SKIES[season].stars.length - 1;
  const edges: ConstellationEdge[] = [];
  const seen = new Set<string>();
  for (const token of raw.slice(sep + 1).split(",")) {
    const dash = token.indexOf("-");
    if (dash <= 0) continue;
    const a = Number(token.slice(0, dash));
    const b = Number(token.slice(dash + 1));
    if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
    if (a < 0 || b < 0 || a > maxIndex || b > maxIndex || a === b) continue;
    const norm = normalizeEdge(a, b);
    if (!norm) continue;
    const key = `${norm[0]}-${norm[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(norm);
    if (edges.length >= MAX_CONSTELLATION_EDGES) break;
  }

  if (edges.length === 0) return null;
  return { id, season, slot, name, edges };
}

export function listSavedConstellations(
  notes: Readonly<Record<string, string>>,
  season?: ConstellationSeason,
): readonly SavedConstellation[] {
  const out: SavedConstellation[] = [];
  for (const [id, raw] of Object.entries(notes)) {
    if (!id.startsWith(CONSTELLATION_NOTE_PREFIX) || typeof raw !== "string") continue;
    const parsed = parseConstellationNote(id, raw);
    if (!parsed) continue;
    if (season && parsed.season !== season) continue;
    out.push(parsed);
  }
  out.sort((a, b) => {
    if (a.season !== b.season) {
      return CONSTELLATION_SEASONS.indexOf(a.season) - CONSTELLATION_SEASONS.indexOf(b.season);
    }
    return a.slot - b.slot;
  });
  return out;
}

export function pickNextConstellationSlot(
  notes: Readonly<Record<string, string>>,
  season: ConstellationSeason,
): number | null {
  const used = new Set(listSavedConstellations(notes, season).map((c) => c.slot));
  for (let slot = 1; slot <= MAX_CONSTELLATIONS_PER_SEASON; slot += 1) {
    if (!used.has(slot)) return slot;
  }
  return null;
}

let cachedConstellationNotes: Readonly<Record<string, string>> = {};

export function syncConstellationNotesCache(notes: Readonly<Record<string, string>>): void {
  cachedConstellationNotes = notes;
}

export function getCachedConstellationNotes(): Readonly<Record<string, string>> {
  return cachedConstellationNotes;
}

/**
 * 단풍 천문대 망원경(`SCOPE`)이 하늘을 향하는 1인칭 시점 카메라 사양을 계산한다.
 */
export function computeTelescopeCameraSpec(
  mapleOrigin: { readonly x: number; readonly z: number },
  groundY: number,
): {
  readonly id: string;
  readonly posX: number;
  readonly posY: number;
  readonly posZ: number;
  readonly lookAtX: number;
  readonly lookAtY: number;
  readonly lookAtZ: number;
  readonly fov: number;
  readonly hidePlayer: boolean;
} {
  const worldX = mapleOrigin.x + SCOPE.x;
  const worldZ = mapleOrigin.z + SCOPE.z;
  const scopeYaw = FRONT - 0.38;
  // 망원경 경통 방향(lookout.ts의 addTripod)으로 비스듬히 하늘을 올려다본다.
  const dirX = Math.sin(scopeYaw);
  const dirZ = Math.cos(scopeYaw);
  return {
    id: CONSTELLATION_CAMERA_ID,
    posX: worldX,
    posY: groundY + 2.55,
    posZ: worldZ,
    lookAtX: worldX + dirX * 110,
    lookAtY: groundY + 94,
    lookAtZ: worldZ + dirZ * 110,
    fov: 44,
    hidePlayer: true,
  };
}
