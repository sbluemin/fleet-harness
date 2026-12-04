import { isIdentityTone, type IdentityTone } from "./identity-tones.js";

/**
 * 몽글 아바타 — 사령관·지휘관·구성원이 함께 쓰는 프리셋 계약.
 *
 * 베이스는 15종이다. 각 베이스는 몸 모양·정체성 톤·얼굴 디테일이 정해진 캐릭터이고, 역할은 베이스 위에 특징 하나로만 갈린다
 * (사령관은 왼쪽 위 brass 별 배지, 지휘관은 머리 위 안테나, 구성원은 베이스만). 상태는 얼굴과 몸짓이 말한다.
 * 15종 위에 사령관 전용 「진급」 3종(16–18)이 따로 있다 — 퀘이커 그림을 쓰고, 색은 시그니처 하나로 잠겨 있으며, 무작위 배정·다시 뽑기·fallback 에는 나오지 않는다.
 *
 * 저장은 키(`theater:<id>`·`objective:<id>`) → 모습이다. 처음 읽을 때 형제와 겹치지 않는 베이스를 무작위로 뽑아 저장하고,
 * `origin` 은 그때 뽑힌 베이스라 「처음 값으로」가 돌아갈 자리다. 서버·브라우저가 같은 정제기로 읽는다.
 */

/** 3D 플러시 아바타 솜결 기본값·허용 범위. */
export const DEFAULT_AVATAR_FUZZ = 1.05;
export const MIN_AVATAR_FUZZ = 0;
export const MAX_AVATAR_FUZZ = 1.5;
export const AVATAR_FUZZ_STEP = 0.05;

/** 솜결 입력 정제 — 허용 범위(0–1.5)의 유한한 수만 소수 둘째 자리로 받는다. */
export function sanitizeAvatarFuzz(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < MIN_AVATAR_FUZZ || value > MAX_AVATAR_FUZZ) return undefined;
  return Math.round(value * 100) / 100;
}

export const MONGLE_SHAPES = ["bang", "gureum", "tteok", "kong", "mul", "kkot", "dol", "sat", "egg", "mandu"] as const;
export type MongleShape = (typeof MONGLE_SHAPES)[number];

export const MONGLE_DETAILS = ["brow", "smile", "freckle", "cat", "lash", "line", "mole", "tooth"] as const;
export type MongleDetail = (typeof MONGLE_DETAILS)[number];

/** 진급 사령관의 퀘이커 모습. */
export type QuakerMorph = "tori" | "bori" | "dori";

export interface MongleBase {
  /** 1부터 18까지(16–18 은 진급 사령관). 저장되는 값이라 번호와 캐릭터의 짝은 바꾸지 않는다. */
  readonly id: number;
  readonly name: { readonly ko: string; readonly en: string };
  /** 진급 사령관은 몽글 몸을 그리지 않는다 — 이 값들은 자리를 채울 뿐이다. */
  readonly shape: MongleShape;
  /** 진급 사령관에게는 바꿀 수 없는 시그니처 색이다. */
  readonly tone: IdentityTone;
  readonly detail: MongleDetail;
  /** 있으면 진급 사령관이고 이 퀘이커 그림으로 그린다. */
  readonly quaker?: QuakerMorph;
}

export const MONGLE_BASES: readonly MongleBase[] = [
  { id: 1, name: { ko: "몽이", en: "Puff" }, shape: "bang", tone: "cerulean", detail: "brow" },
  { id: 2, name: { ko: "구름이", en: "Cloud" }, shape: "gureum", tone: "teal", detail: "smile" },
  { id: 3, name: { ko: "떡이", en: "Mochi" }, shape: "tteok", tone: "amber", detail: "freckle" },
  { id: 4, name: { ko: "콩이", en: "Bean" }, shape: "kong", tone: "plum", detail: "cat" },
  { id: 5, name: { ko: "방울이", en: "Drop" }, shape: "mul", tone: "rose", detail: "lash" },
  { id: 6, name: { ko: "꽃이", en: "Blossom" }, shape: "kkot", tone: "moss", detail: "line" },
  { id: 7, name: { ko: "돌이", en: "Pebble" }, shape: "dol", tone: "indigo", detail: "mole" },
  { id: 8, name: { ko: "사탕이", en: "Candy" }, shape: "sat", tone: "crimson", detail: "tooth" },
  { id: 9, name: { ko: "알이", en: "Egg" }, shape: "egg", tone: "moss", detail: "smile" },
  { id: 10, name: { ko: "만두", en: "Dumpling" }, shape: "mandu", tone: "cerulean", detail: "freckle" },
  { id: 11, name: { ko: "솜이", en: "Fluff" }, shape: "gureum", tone: "rose", detail: "brow" },
  { id: 12, name: { ko: "젤리", en: "Jelly" }, shape: "mul", tone: "indigo", detail: "cat" },
  { id: 13, name: { ko: "찰떡", en: "Chewy" }, shape: "tteok", tone: "crimson", detail: "lash" },
  { id: 14, name: { ko: "콩콩", en: "Beanie" }, shape: "kong", tone: "amber", detail: "tooth" },
  { id: 15, name: { ko: "꽃잎", en: "Petal" }, shape: "kkot", tone: "plum", detail: "mole" },
];

/** 사령관 전용 진급 3종 — 시그니처 색(토리 moss · 보리 crimson · 도리 cerulean)은 기존 퀘이커 톤 그대로다. */
export const PROMOTED_BASES: readonly MongleBase[] = [
  { id: 16, name: { ko: "토리", en: "Tori" }, shape: "egg", tone: "moss", detail: "smile", quaker: "tori" },
  { id: 17, name: { ko: "보리", en: "Bori" }, shape: "egg", tone: "crimson", detail: "smile", quaker: "bori" },
  { id: 18, name: { ko: "도리", en: "Dori" }, shape: "egg", tone: "cerulean", detail: "smile", quaker: "dori" },
];

const STORABLE_BASES: readonly MongleBase[] = [...MONGLE_BASES, ...PROMOTED_BASES];

/** 무작위 배정·다시 뽑기·fallback 이 쓰는 베이스 수 — 진급 3종은 세지 않는다. */
export const MONGLE_BASE_COUNT = MONGLE_BASES.length;

export function mongleBase(id: number): MongleBase {
  return STORABLE_BASES[(isMongleBaseId(id) ? id : 1) - 1]!;
}

/** 저장할 수 있는 베이스 번호 — 진급 3종을 포함한다. */
export function isMongleBaseId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= STORABLE_BASES.length;
}

/** 무작위로 뽑힐 수 있는 일반 몽글 베이스 번호(1–15). */
export function isPlainMongleBaseId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MONGLE_BASE_COUNT;
}

/** 진급 사령관이 쓰는 응답 말투 — 일반 몽글이면 null. 사령관 응답 스타일과 세션 교체 판단이 이 값을 읽는다. */
export function mongleVoiceOf(base: number): QuakerMorph | null {
  return mongleBase(base).quaker ?? null;
}

/** 진급 사령관 베이스 번호(16–18). */
export function isPromotedBaseId(value: unknown): value is number {
  return isMongleBaseId(value) && value > MONGLE_BASE_COUNT;
}

/** 역할 — 사령관(Theater 운영자), 지휘관(목표의 뿌리와 일반 Objective), 구성원(목표 안의 Objective). */
export type MongleRole = "commodore" | "commander" | "member";

/** 얼굴·몸짓이 말하는 상태. Console 표시 어휘(running·awaiting·unseen·idle·ended)와 목표 줄 글리프에 사람 차례·오류를 더했다. */
export type MongleState = "fresh" | "running" | "awaiting" | "decision" | "unseen" | "idle" | "ended" | "review" | "done" | "error";

/**
 * 작업 중(running)일 때 지금 하는 일 — 몽글이가 손·소품·큰 동작으로 연기한다. 모르면 null 이고 기본 리듬으로 움직인다.
 * `background` 는 턴은 끝났고 남은 작업만 도는 때다. 나머지는 Chat 세션의 도구 계열이다(터미널 세션은 늘 모른다).
 */
export const MONGLE_ACTIVITIES = ["think", "read", "edit", "run", "fetch", "delegate", "text", "compact", "background"] as const;
export type MongleActivity = (typeof MONGLE_ACTIVITIES)[number];

/**
 * 얼굴을 고르는 사실들 — 표면마다 자기 데이터에서 같은 뜻의 값을 모아 넘긴다.
 *
 * `activity` 는 그 사람의 활동이다. 지휘관(구성원을 거느린 부모)은 구성원 활동을 끌어올린 값(`liftNestedActivity` 를 거친
 * Console 의 공개 활동 축)이고, 구성원은 자기 값이다. 원시 낱말(background 포함)을 그대로 받는다.
 */
export interface MongleFacts {
  /** 이 사람의 세션(Objective)이 있다. false 면 시작 전 얼굴이다. 생략하면 있다고 본다. */
  readonly session?: boolean;
  readonly activity?: "idle" | "running" | "background" | "awaiting" | "ended" | null;
  /** 지휘관 — 목표가 사람의 검토를 기다린다. */
  readonly awaitingReview?: boolean;
  /** 사령관의 직접 질문이나 사람이 답할 기준·검토·후속 넘김이 남았다. */
  readonly personTurn?: boolean;
  /**
   * 안 본 답이 도착했다. 통일 기준의 예외 — 도착 표시를 아는 사이드바만 넘긴다. 다른 표면(레일·대화 머리·목표 팝업)은
   * 이 사실을 읽지 않으므로 같은 순간에 사이드바만 unseen 얼굴일 수 있다.
   */
  readonly unseen?: boolean;
  /** 구성원 — 맡은 임무가 모두 끝났다. 지금 기다리거나 일하지 않을 때만 끝난 얼굴이 된다. */
  readonly workDone?: boolean;
}

/**
 * 한 사람의 얼굴 상태 — 사이드바·지휘관 탭 레일·대화 머리·목표 팝업가 모두 이 기준 하나를 지난다.
 * 우선순위: 시작 전 › 검토 대기 › 사람 차례 › 사람 대기 › 작업 중 › 안 본 답 › 임무 완료 › 휴면 › 쉼.
 */
export function mongleStateOf(facts: MongleFacts): MongleState {
  if (facts.session === false) return "fresh";
  if (facts.awaitingReview) return "review";
  if (facts.personTurn) return "decision";
  const activity = facts.activity;
  if (activity === "awaiting") return "awaiting";
  if (activity === "running" || activity === "background") return "running";
  if (facts.unseen) return "unseen";
  if (facts.workDone) return "done";
  if (activity === "ended") return "ended";
  return "idle";
}

/** 저장된 모습. `tone` 이 null 이면 베이스의 원래 색이다. */
export interface MongleLook {
  readonly base: number;
  readonly tone: IdentityTone | null;
  /** 처음 뽑힌 베이스 — 「처음 값으로」가 돌아갈 자리. */
  readonly origin: number;
}

export type AvatarBook = Readonly<Record<string, MongleLook>>;

const AVATAR_KEY = /^(?:theater|objective):[A-Za-z0-9._:-]{1,160}$/u;
/** 저장소가 끝없이 자라지 않게 하는 상한. 넘치면 읽기에서 뒤쪽을 버린다(다음 읽기에서 다시 뽑힌다). */
export const MAX_AVATAR_ENTRIES = 5000;

/** 사령관 얼굴. 기존 `theater:` 문법 안의 목적 키라 허용 정규식은 바꾸지 않는다. */
export function commodoreAvatarKey(commodoreId: string): string {
  return `theater:commodore:${commodoreId}`;
}

/** 사령관 얼굴 키에서 사령관 UUID를 꺼낸다 — 키만 아는 표면이 턴의 계열을 구독한다. 사령관 키가 아니면 null. */
export function commodoreIdOfAvatarKey(key: string): string | null {
  const prefix = "theater:commodore:";
  if (!key.startsWith(prefix) || key.length === prefix.length) return null;
  return key.slice(prefix.length);
}

export function objectiveRecordAvatarKey(objectiveId: string): string {
  return `objective:${objectiveId}`;
}

export function isAvatarKey(value: unknown): value is string {
  return typeof value === "string" && AVATAR_KEY.test(value);
}

/**
 * 모르는 값은 null — 손상된 항목은 없는 것으로 읽고, 다음 읽기에서 새로 뽑는다.
 * 진급 베이스는 사령관 키에서만 받고 색은 늘 null(시그니처)이다. origin 은 처음 뽑힌 일반 몽글이라 진급 번호를 받지 않는다.
 */
export function sanitizeMongleLook(value: unknown, key: string): MongleLook | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isMongleBaseId(record.base)) return null;
  const promoted = isPromotedBaseId(record.base);
  if (promoted && commodoreIdOfAvatarKey(key) === null) return null;
  const tone = !promoted && isIdentityTone(record.tone) ? record.tone : null;
  const origin = isPlainMongleBaseId(record.origin) ? record.origin : promoted ? fallbackMongleBase(key) : record.base;
  return { base: record.base, tone, origin };
}

export function sanitizeAvatarBook(value: unknown): Record<string, MongleLook> {
  const book: Record<string, MongleLook> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return book;
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    if (count >= MAX_AVATAR_ENTRIES) break;
    if (!isAvatarKey(key)) continue;
    const look = sanitizeMongleLook(entry, key);
    if (!look) continue;
    book[key] = look;
    count += 1;
  }
  return book;
}

/**
 * 저장값을 아직 모르거나 쓸 수 없을 때(불러오는 중·읽기 전용 접속·저장 실패) 그리는 베이스. 키에서 정해지므로 화면마다 같고,
 * 저장하지 않는다 — 무작위 배정은 쓰기 권한이 있는 클라이언트가 저장소에 남긴 값만 진실이다.
 */
export function fallbackMongleBase(key: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash % MONGLE_BASE_COUNT) + 1;
}

/** 형제가 쓰지 않은 베이스 중 하나를 고른다. 15종을 다 쓰면 그때부터 겹침을 허용한다. */
export function pickMongleBase(taken: ReadonlySet<number>, random: () => number = Math.random): number {
  const free = MONGLE_BASES.filter((base) => !taken.has(base.id));
  const pool = free.length > 0 ? free : MONGLE_BASES;
  const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
  return pool[index]!.id;
}

export const AVATARS_API_PATH = "/api/v1/avatars";

/** 쓰기 요청. `claim` 은 비어 있을 때만 저장하고(처음 배정), `set` 은 덮어쓴다(편집기). 응답은 언제나 저장된 책 전체다. */
export type AvatarWrite =
  | { readonly mode: "claim"; readonly entries: readonly { readonly key: string; readonly base: number }[] }
  | { readonly mode: "set"; readonly key: string; readonly base: number; readonly tone: IdentityTone | null };

export const MAX_AVATAR_CLAIMS = 200;

export function sanitizeAvatarWrite(value: unknown): AvatarWrite | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.mode === "claim") {
    if (!Array.isArray(record.entries) || record.entries.length === 0 || record.entries.length > MAX_AVATAR_CLAIMS) return null;
    const entries: { key: string; base: number }[] = [];
    for (const entry of record.entries) {
      if (typeof entry !== "object" || entry === null) return null;
      const { key, base } = entry as Record<string, unknown>;
      // 처음 배정은 일반 몽글만 — 진급 사령관은 사람이 편집기에서 고를 때만 저장된다.
      if (!isAvatarKey(key) || !isPlainMongleBaseId(base)) return null;
      entries.push({ key, base });
    }
    return { mode: "claim", entries };
  }
  if (record.mode === "set") {
    if (!isAvatarKey(record.key) || !isMongleBaseId(record.base)) return null;
    if (record.tone !== null && !isIdentityTone(record.tone)) return null;
    if (isPromotedBaseId(record.base)) {
      // 진급 사령관은 사령관 키에서만 받고, 색은 시그니처로 잠겨 있어 무엇이 오든 null 로 굳힌다.
      if (commodoreIdOfAvatarKey(record.key) === null) return null;
      return { mode: "set", key: record.key, base: record.base, tone: null };
    }
    return { mode: "set", key: record.key, base: record.base, tone: record.tone as IdentityTone | null };
  }
  return null;
}

/** 쓰기를 책에 적용한다 — 서버의 락 안에서 부른다. 바뀐 것이 없으면 null(파일을 다시 쓰지 않는다). */
export function applyAvatarWrite(book: AvatarBook, write: AvatarWrite): Record<string, MongleLook> | null {
  if (write.mode === "claim") {
    let next: Record<string, MongleLook> | null = null;
    for (const entry of write.entries) {
      if (book[entry.key] || next?.[entry.key] || !isPlainMongleBaseId(entry.base)) continue;
      if (Object.keys(next ?? book).length >= MAX_AVATAR_ENTRIES) break;
      next ??= { ...book };
      next[entry.key] = { base: entry.base, tone: null, origin: entry.base };
    }
    return next;
  }
  // 저장 경계의 마지막 방어 — 진급 사령관은 사령관 키에서만 서고 색은 늘 null 이다.
  const promoted = isPromotedBaseId(write.base);
  if (promoted && commodoreIdOfAvatarKey(write.key) === null) return null;
  const tone = promoted ? null : write.tone;
  const current = book[write.key];
  const origin = current?.origin ?? (promoted ? fallbackMongleBase(write.key) : write.base);
  if (current && current.base === write.base && current.tone === tone) return null;
  if (!current && Object.keys(book).length >= MAX_AVATAR_ENTRIES) return null;
  return { ...book, [write.key]: { base: write.base, tone, origin } };
}

/** 사령관별 3D 선물 모자 선호 저장 키 — 더 월드와 데스크톱 컴패니언 오버레이가 같은 홈 스코프 키를 읽는다. */
export const WORLD_COMMODORE_GIFTS_STORAGE_KEY = "fleet.theWorld.commodoreGifts.v1";

export const WORLD_ADMIRAL_HATS = ["admiral", "crown", "explorer", "flower_crown", "none"] as const;
export type WorldAdmiralHat = (typeof WORLD_ADMIRAL_HATS)[number];

export type WorldCommodoreGifts = Readonly<Record<string, WorldAdmiralHat>>;

const MAX_WORLD_COMMODORE_GIFT_KEY_LENGTH = 128;

export function isWorldAdmiralHat(value: unknown): value is WorldAdmiralHat {
  return (
    value === "admiral"
    || value === "crown"
    || value === "explorer"
    || value === "flower_crown"
    || value === "none"
  );
}

export function sanitizeWorldCommodoreGifts(raw: unknown): WorldCommodoreGifts {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const sanitized: Record<string, WorldAdmiralHat> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.length > 0 && key.length <= MAX_WORLD_COMMODORE_GIFT_KEY_LENGTH && isWorldAdmiralHat(value)) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export function parseWorldCommodoreGiftsJson(raw: string | null | undefined): WorldCommodoreGifts {
  if (typeof raw !== "string" || raw.length === 0) return {};
  try {
    return sanitizeWorldCommodoreGifts(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

export function areWorldCommodoreGiftsEqual(a: WorldCommodoreGifts, b: WorldCommodoreGifts): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]!;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * 홈 연결에서 컴패니언이 소비하는 외형 원천(전역 솜결·사령관 아바타) 쓰기가 실제 영속 값을 바꿨을 때
 * 열린 컴패니언 오버레이가 해당 원천만 다시 읽게 하는 좁은 무효화 구분과 응답 표식 헤더.
 * (수정된 값이나 전체 설정은 싣지 않고 무효화 대상 kind만 전달한다.)
 */
export const COMPANION_APPEARANCE_INVALIDATED_HEADER = "X-Fleet-Companion-Appearance-Invalidated";
export const COMPANION_APPEARANCE_INVALIDATION_KINDS = ["avatarFuzz", "avatars"] as const;
export type CompanionAppearanceInvalidationKind = (typeof COMPANION_APPEARANCE_INVALIDATION_KINDS)[number];

export function isCompanionAppearanceInvalidationKind(
  value: unknown,
): value is CompanionAppearanceInvalidationKind {
  return value === "avatarFuzz" || value === "avatars";
}
