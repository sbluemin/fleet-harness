import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreRunStatus, CommodoreRunStep } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  areWorldCommodoreGiftsEqual,
  commodoreAvatarKey,
  fallbackMongleBase,
  isWorldAdmiralHat,
  MONGLE_BASES,
  mongleBase,
  parseWorldCommodoreGiftsJson,
  sanitizeWorldCommodoreGifts,
  WORLD_ADMIRAL_HATS,
  WORLD_COMMODORE_GIFTS_STORAGE_KEY,
  type AvatarBook,
  type MongleActivity,
  type MongleDetail,
  type MongleRole,
  type MongleShape,
  type MongleState,
  type QuakerMorph,
  type WorldAdmiralHat,
  type WorldCommodoreGifts,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { resolveCommodoreStatus } from "./commodore-status-projection.js";

export {
  areWorldCommodoreGiftsEqual,
  isWorldAdmiralHat,
  parseWorldCommodoreGiftsJson,
  sanitizeWorldCommodoreGifts,
  WORLD_ADMIRAL_HATS,
  WORLD_COMMODORE_GIFTS_STORAGE_KEY,
  type WorldAdmiralHat,
  type WorldCommodoreGifts,
};

/**
 * 더 월드와 데스크톱 컴패니언이 직접 공유하는 사령관 신원·외형·상태 투영 단일 원천.
 *
 * - Node·DOM·React·Three.js에 의존하지 않는 순수 계약/투영 모듈이다.
 * - 사령관 외형(아바타 베이스·모양·시그니처 톤·퀘이커·선물 모자)과 상태(decision/running/error/idle,
 *   activity, workStep, needsAttention, askCount) 판단은 이 모듈을 유일한 원천으로 삼는다.
 * - 월드 전용 개체(지휘관·구성원·마을·구역)와 컴패니언 호스트 전송(`connectionId`, 릴레이)은 각 화면이 소유한다.
 */

export interface WorldActorAppearance {
  readonly baseId: number;
  readonly shape: MongleShape;
  readonly tone: IdentityTone;
  readonly quaker: QuakerMorph | null;
  /** 사령관 선물 모자(`null`은 기본 외형, `"none"`은 모자 벗김 — 퀘이커 셰이더에서 둘을 구분한다). */
  readonly hat: WorldAdmiralHat | null;
}

export interface ResolvedWorldActorAppearance extends WorldActorAppearance {
  readonly detail: MongleDetail;
  readonly defaultNameKo: string;
  readonly defaultNameEn: string;
}

export interface WorldActorStateProjection {
  readonly state: MongleState;
  readonly activity: MongleActivity | null;
  readonly workStep: MongleActivity | null;
  readonly needsAttention: boolean;
  readonly askCount: number;
}

export interface WorldCommodoreStateProjection extends WorldActorStateProjection {
  readonly hasError: boolean;
}

export interface WorldCommodoreActorSpec extends WorldActorAppearance, WorldActorStateProjection {
  readonly id: string;
  readonly role: "commodore";
  readonly commodoreId: string;
  readonly name: string;
}

export interface ProjectWorldCommodoreActorInput {
  readonly commodore: Pick<ConsoleCommodoreSummary, "commodoreId" | "alias" | "label" | "run">;
  /** 더 월드처럼 상세 뷰(`view.run`)가 있는 호출자는 최신 run을 넘길 수 있다. 생략 시 `commodore.run`을 사용한다. */
  readonly run?: CommodoreRunStatus | null | undefined;
  readonly avatarBook: AvatarBook | null;
  readonly openAsksCount: number;
  readonly locale: string;
  readonly commodoreGifts?: WorldCommodoreGifts | null | undefined;
  /** 소속 진행 중 목표 또는 라이브 작업 티커가 활성인지 여부 (더 월드 전용 투영 보조). */
  readonly hasActiveObjective?: boolean | undefined;
  /** 소속 목표 중 검토·사람 확인 대기 항목이 있는지 여부 (더 월드 전용 투영 보조). */
  readonly hasObjectiveAttention?: boolean | undefined;
  /** 소속 진행 중 목표의 라이브 작업 단계 (더 월드 전용 투영 보조). */
  readonly objectiveWorkStep?: CommodoreRunStep | string | null | undefined;
}

export function worldCommodoreActorId(commodoreId: string): string {
  return `commodore:${commodoreId}`;
}

export function resolveWorldCommodoreGiftHat(
  commodoreGifts: WorldCommodoreGifts | null | undefined,
  commodoreId: string,
): WorldAdmiralHat | null {
  if (!commodoreGifts || !commodoreId) return null;
  const direct = commodoreGifts[commodoreId];
  if (isWorldAdmiralHat(direct)) return direct;
  const prefixed = commodoreGifts[worldCommodoreActorId(commodoreId)];
  return isWorldAdmiralHat(prefixed) ? prefixed : null;
}

export function resolveWorldActorAppearance(
  avatarBook: AvatarBook | null,
  avatarKey: string,
  hat: WorldAdmiralHat | null = null,
): ResolvedWorldActorAppearance {
  const storedLook = avatarBook?.[avatarKey];
  const baseId = storedLook ? storedLook.base : fallbackMongleBase(avatarKey);
  const spec = mongleBase(baseId);
  return {
    baseId: spec.id,
    shape: spec.shape,
    tone: spec.quaker ? spec.tone : (storedLook?.tone ?? spec.tone),
    quaker: spec.quaker ?? null,
    hat,
    detail: spec.detail,
    defaultNameKo: spec.name.ko,
    defaultNameEn: spec.name.en,
  };
}

export function resolveWorldCommodoreName(
  row: Pick<ConsoleCommodoreSummary, "alias" | "label">,
  appearance: Pick<ResolvedWorldActorAppearance, "defaultNameKo" | "defaultNameEn">,
  locale: string,
): string {
  const alias = typeof row.alias === "string" ? row.alias.trim() : "";
  if (alias.length > 0) return alias;
  const label = typeof row.label === "string" ? row.label.trim() : "";
  if (label.length > 0) return label;
  const isEn = locale.toLowerCase().startsWith("en");
  return isEn ? appearance.defaultNameEn : appearance.defaultNameKo;
}

export function projectWorldCommodoreState(
  run: CommodoreRunStatus,
  openAsksCount: number,
  options?: {
    readonly hasActiveObjective?: boolean | undefined;
    readonly hasObjectiveAttention?: boolean | undefined;
    readonly objectiveWorkStep?: CommodoreRunStep | string | null | undefined;
  },
): WorldCommodoreStateProjection {
  const askCount = Number.isFinite(openAsksCount) && openAsksCount > 0 ? Math.floor(openAsksCount) : 0;
  const status = resolveCommodoreStatus({
    run,
    openAsksCount: askCount,
    hasActiveObjective: options?.hasActiveObjective,
    hasObjectiveAttention: options?.hasObjectiveAttention,
    objectiveWorkStep: options?.objectiveWorkStep,
  });
  return {
    state: status.mongleState,
    activity: status.activity,
    workStep: status.step,
    needsAttention: status.needsAttention,
    askCount: status.openAsksCount,
    hasError: status.isError,
  };
}

export function projectWorldCommodoreActor(
  input: ProjectWorldCommodoreActorInput,
): WorldCommodoreActorSpec {
  const { commodore, avatarBook, openAsksCount, locale, commodoreGifts } = input;
  const hat = resolveWorldCommodoreGiftHat(commodoreGifts, commodore.commodoreId);
  const appearance = resolveWorldActorAppearance(avatarBook, commodoreAvatarKey(commodore.commodoreId), hat);
  const name = resolveWorldCommodoreName(commodore, appearance, locale);
  const projectedState = projectWorldCommodoreState(input.run ?? commodore.run, openAsksCount, {
    hasActiveObjective: input.hasActiveObjective,
    hasObjectiveAttention: input.hasObjectiveAttention,
    objectiveWorkStep: input.objectiveWorkStep,
  });

  return {
    id: worldCommodoreActorId(commodore.commodoreId),
    role: "commodore",
    commodoreId: commodore.commodoreId,
    name,
    baseId: appearance.baseId,
    shape: appearance.shape,
    tone: appearance.tone,
    quaker: appearance.quaker,
    hat: appearance.hat,
    state: projectedState.state,
    activity: projectedState.activity,
    workStep: projectedState.workStep,
    needsAttention: projectedState.needsAttention,
    askCount: projectedState.askCount,
  };
}

/** 3D 몽글 리그 재생성 여부를 판단하는 공용 외형 시그니처(더 월드·컴패니언 동일). */
export function buildWorldActorRigSignature(
  spec: Pick<WorldActorAppearance, "baseId" | "shape" | "tone" | "quaker"> & { readonly role: MongleRole },
): string {
  return `${spec.baseId}:${spec.shape}:${spec.tone}:${spec.quaker ?? ""}:${spec.role}`;
}

function normalizeIdentityNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * 사령관 표시 이름 및 18종 기본 아바타 이름 풀을 예약 집합으로 모은다.
 * 목표 지휘관·구성원 자동 이름이 사령관 이름(알이·콩콩·돌이·꽃이 등)과 정면 충돌하지 않도록 방지한다.
 */
export function collectReservedCommodoreNames(commodoreNames: Iterable<string>): Set<string> {
  const reserved = new Set<string>();
  for (const base of MONGLE_BASES) {
    reserved.add(normalizeIdentityNameKey(base.name.ko));
    reserved.add(normalizeIdentityNameKey(base.name.en));
  }
  for (const raw of commodoreNames) {
    const key = normalizeIdentityNameKey(raw);
    if (key.length > 0) reserved.add(key);
  }
  return reserved;
}

function extractLeadingTitleToken(title: string | null | undefined, maxLen: number): string {
  const cleaned = (title ?? "")
    .replace(/^[\s[\]()'"「」『』·•-]+/u, "")
    .trim();
  if (!cleaned) return "";
  const firstToken = cleaned.split(/[\s·•/:,|()[\]]+/u).find((part) => part.length > 0) ?? cleaned;
  return firstToken.length > maxLen ? firstToken.slice(0, maxLen) : firstToken;
}

/**
 * 목표 지휘관(Commander) 표시 이름을 사령관 이름·기본 18종 몽글 이름과 절대 겹치지 않게 산출한다.
 * 예: "아틀라스 다국어 색인 고도화" → "아틀라스 지휘관" (영문 "Atlas Cmdr").
 */
export function resolveObjectiveCommanderName(input: {
  readonly title?: string | null | undefined;
  readonly ownerName?: string | null | undefined;
  readonly locale: string;
  readonly reservedNames: Set<string>;
}): string {
  const isEn = input.locale.toLowerCase().startsWith("en");
  const suffix = isEn ? "Cmdr" : "지휘관";
  const token = extractLeadingTitleToken(input.title, isEn ? 10 : 6);
  const ownerToken = extractLeadingTitleToken(input.ownerName, isEn ? 10 : 6);
  const baseLabel = token.length > 0
    ? `${token} ${suffix}`
    : ownerToken.length > 0
      ? `${ownerToken} ${suffix}`
      : isEn ? "Mission Cmdr" : "작전 지휘관";

  let candidate = baseLabel;
  let seq = 2;
  while (input.reservedNames.has(normalizeIdentityNameKey(candidate))) {
    candidate = `${baseLabel} ${seq}`;
    seq += 1;
  }
  input.reservedNames.add(normalizeIdentityNameKey(candidate));
  return candidate;
}

/**
 * 목표 구성원(Member) 표시 이름을 사령관 이름 풀과 충돌하지 않게 산출한다.
 * 명시적 역할/이름(`member.name`)이 사령관 이름과 겹치지 않으면 그대로 사용하고,
 * 비었거나 사령관 이름과 겹치면 역할 접미사로 구분한다.
 */
export function resolveObjectiveMemberName(input: {
  readonly name?: string | null | undefined;
  readonly label?: string | null | undefined;
  readonly index: number;
  readonly locale: string;
  readonly reservedNames: Set<string>;
}): string {
  const isEn = input.locale.toLowerCase().startsWith("en");
  const explicit = typeof input.name === "string" ? input.name.trim() : "";
  if (explicit.length > 0 && !input.reservedNames.has(normalizeIdentityNameKey(explicit))) {
    input.reservedNames.add(normalizeIdentityNameKey(explicit));
    return explicit;
  }
  const suffix = isEn ? "Crew" : "대원";
  const token = explicit.length > 0
    ? explicit
    : extractLeadingTitleToken(input.label, isEn ? 10 : 6);
  const baseLabel = token.length > 0
    ? `${token} ${suffix}`
    : isEn ? `Crew ${input.index + 1}` : `대원 ${input.index + 1}`;
  let candidate = baseLabel;
  let seq = 2;
  while (input.reservedNames.has(normalizeIdentityNameKey(candidate))) {
    candidate = `${baseLabel} ${seq}`;
    seq += 1;
  }
  input.reservedNames.add(normalizeIdentityNameKey(candidate));
  return candidate;
}
