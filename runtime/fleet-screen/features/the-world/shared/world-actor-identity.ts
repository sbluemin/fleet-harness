import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreRunStatus } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  areWorldCommodoreGiftsEqual,
  commodoreAvatarKey,
  fallbackMongleBase,
  isWorldAdmiralHat,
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
): WorldCommodoreStateProjection {
  const askCount = Number.isFinite(openAsksCount) && openAsksCount > 0 ? Math.floor(openAsksCount) : 0;
  const isRunning = run.phase === "turn";
  const hasError = run.phase === "error";
  const needsAttention = askCount > 0;
  const state: MongleState = needsAttention
    ? "decision"
    : isRunning
      ? "running"
      : hasError
        ? "error"
        : "idle";
  const workStep: MongleActivity | null = isRunning ? (run.step ?? "delegate") : null;
  return {
    state,
    activity: workStep,
    workStep,
    needsAttention,
    askCount,
    hasError,
  };
}

export function projectWorldCommodoreActor(
  input: ProjectWorldCommodoreActorInput,
): WorldCommodoreActorSpec {
  const { commodore, avatarBook, openAsksCount, locale, commodoreGifts } = input;
  const hat = resolveWorldCommodoreGiftHat(commodoreGifts, commodore.commodoreId);
  const appearance = resolveWorldActorAppearance(avatarBook, commodoreAvatarKey(commodore.commodoreId), hat);
  const name = resolveWorldCommodoreName(commodore, appearance, locale);
  const projectedState = projectWorldCommodoreState(input.run ?? commodore.run, openAsksCount);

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
