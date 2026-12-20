import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { MongleActivity, MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";

import type { CommodoreStatusKind } from "../../shared/commodore-status-projection.js";
import type {
  RoundtableParticipantActivity,
  RoundtableSeatKind,
} from "../roundtable/roundtable-choreography-hook.js";
import type { WorldAnimMode, WorldExpression } from "./mongle-actor-rig.js";

/**
 * 더 월드와 데스크톱 컴패니언이 함께 쓰는 캐릭터 연출 단일 정책 모듈.
 *
 * - 캐릭터 자체의 동작(`worldAnim`), 표정(`expression`), 볼터치(`blush`), 대화 포즈 보정,
 *   작업 매핑, 주의 끌기(`attentionBeckon`), 이모트·상태 전이 반응 및 점프/워들 리프트 곡선을
 *   단일 구현으로 결정한다.
 * - 지형·비행·낚시·날씨·야간·시야 거리 같은 장면 문맥은 호출자가 주입하며,
 *   컴패니언은 장면 전용 입력을 생략하고 캐릭터 공통 규칙을 그대로 소비한다.
 * - 절전 종료 규칙: `moving === false`, `celebrating === false`, `hasActiveActorReactionTimers(timers) === false`,
 *   `hopBoost === 0`이면 `animPhase === 0`, `totalLift === 0`, `jumpVel === 0`으로 완전 정지하므로
 *   정적 상태(`talk`/`work-*`/`idle` 등) 갱신 직후 연속 rAF 루프를 중단할 수 있다.
 */

export type AdmiralTrick = "tumble" | "spin" | "barrel_roll" | "star_hop" | "wave";
export type ActorEmoteKind = AdmiralTrick | "cheer" | "sit" | "doze" | "clap" | "twirl";
export type ActorEmoteTrigger = "greet" | "cheer" | "highfive";
export type ActorCommandReactionKind = "cheer" | "clap" | "wave";

export interface ActorCommandReactionEvent {
  readonly kind: ActorCommandReactionKind;
  readonly seq: number;
  readonly at: number;
}

/**
 * 더 월드와 데스크톱 컴패니언이 공유하는 지휘 이벤트 무음 리액션 지속 시간(초).
 */
export const ACTOR_COMMAND_REACTION_DURATION_SEC: Readonly<Record<ActorCommandReactionKind, number>> = {
  cheer: 1.6,
  clap: 1.4,
  wave: 1.2,
};

const ACTOR_COMMAND_REACTION_WORLD_HOP_BOOST: Readonly<Record<ActorCommandReactionKind, number>> = {
  cheer: 1.35,
  clap: 0.72,
  wave: 0.65,
};

export interface ActorCommandReactionPolicyInput {
  readonly kind: ActorCommandReactionKind;
  /** 지휘 이벤트 리액션 활성화 여부(생략 시 `true`). */
  readonly enabled?: boolean | undefined;
  /** 정지 모드(`still`) 여부(생략 시 `false`). */
  readonly still?: boolean | undefined;
  /** OS reduced-motion 여부(생략 시 `false`). */
  readonly reducedMotion?: boolean | undefined;
  /** 드래그 등 직접 조작 중 여부(생략 시 `false`). */
  readonly dragging?: boolean | undefined;
  /** 결정 대기(`needsAttention`) 여부 — 주의 환기가 지휘 이벤트 리액션보다 우선한다. */
  readonly needsAttention?: boolean | undefined;
  /** 차분한 20Hz 저부하 리듬 여부(컴패니언 `true`, 더 월드 3D 장면 기본 `false`). */
  readonly calmRhythm?: boolean | undefined;
}

export interface ActorCommandReactionPreset {
  readonly kind: ActorCommandReactionKind;
  readonly durationSec: number;
  readonly hopBoost: number;
  readonly calmTier: boolean;
}

export interface ActorIdleEmoteSpec {
  readonly kind: ActorEmoteKind;
  readonly durationSec: number;
  readonly hopBoost: number;
}

/**
 * 더 월드와 데스크톱 컴패니언이 공유하는 유한(finite) 자율 이모트 카탈로그.
 * 모든 항목은 유한 시간 뒤 정지 포즈로 안착해 절전 rAF 중단을 보장한다.
 */
const SHARED_IDLE_AUTONOMOUS_EMOTES: readonly ActorIdleEmoteSpec[] = [
  { kind: "wave", durationSec: 1.65, hopBoost: 0.95 },
  { kind: "cheer", durationSec: 1.75, hopBoost: 1.25 },
  { kind: "spin", durationSec: 1.25, hopBoost: 1.15 },
  { kind: "twirl", durationSec: 1.35, hopBoost: 1.10 },
  { kind: "clap", durationSec: 1.55, hopBoost: 0.85 },
  { kind: "sit", durationSec: 2.20, hopBoost: 0 },
  { kind: "doze", durationSec: 3.55, hopBoost: 0 },
];

const ADMIRAL_TRICKS = [
  { kind: "tumble", durationSec: 1.20, hopBoost: 0 },
  { kind: "spin", durationSec: 1.05, hopBoost: 0 },
  { kind: "barrel_roll", durationSec: 1.25, hopBoost: 0 },
  { kind: "star_hop", durationSec: 1.15, hopBoost: 0 },
  { kind: "wave", durationSec: 1.45, hopBoost: 0 },
] as const satisfies readonly (ActorIdleEmoteSpec & { kind: AdmiralTrick })[];

/** 더 월드 보행 → 전력 질주(`sprint`) 전환 속도 임계값(m/s). */
export const WORLD_ACTOR_SPRINT_SPEED = 3.35;
/** 더 월드 주의 끌기(`attentionBeckon`) 시야 반경(m). */
export const WORLD_ATTENTION_BECKON_RANGE = 18.0;
/** 점프 리액션(`hopBoost`) 초당 선형 감쇠율(0에 도달하면 리프트·jumpVel이 정확히 0으로 종료). */
export const ACTOR_HOP_DECAY_PER_SEC = 1.9;
/** 대화·포커스 상태의 최소 볼터치 강도. */
export const ACTOR_CONVERSING_BLUSH = 0.42;

const CONVERSING_KEEP_ANIMS: ReadonlySet<WorldAnimMode> = new Set([
  "wave",
  "cheer",
  "spin",
  "clap",
  "twirl",
  "takeoff-charge",
  "takeoff-ascend",
  "fly",
  "dive",
  "hero-land",
]);

export interface ActorWorkContext {
  readonly state: MongleState;
  readonly activity?: MongleActivity | null | undefined;
  readonly workStep?: string | null | undefined;
}

export interface ActorAttentionContext {
  readonly focused?: boolean | undefined;
  readonly moving?: boolean | undefined;
  readonly working?: boolean | undefined;
  readonly needsAttention?: boolean | undefined;
  /** 장면 문맥: 사용자/플레이어 주의 반경 안인지 여부. 생략 시 `true`. */
  readonly inAttentionRange?: boolean | undefined;
}

export interface ActorReactionTimers {
  emoteKind: ActorEmoteKind | null;
  emoteTimer: number;
  emoteElapsed: number;
  surprisedTimer: number;
}

export interface ActorPoseSurface {
  readonly worldAnim: WorldAnimMode;
  readonly expression: WorldExpression;
  readonly blush: number;
}

/**
 * P2-1 광장 아침 점호(Morning Standup) 사령관 상태별 동작·표정 우선순위 순수 정책 입력.
 *
 * P0-2 통일 상태 체계(`decision > running > queued > error > idle`) 기준 우선순위 (높음 → 낮음):
 * 1. 항목 처리 직후 축하(`celebrating`) → `cheer` + `happy`
 * 2. 확인 필요(`decision` 또는 `attentionCount > 0`) → 포커스 시 `talk` + `surprised`, 비포커스 시 `wave` + `surprised`
 * 3. 확인 완료(`isCleared`) → 포커스 시 `clap` + `happy`, 비포커스 시 `idle` + `happy`
 * 4. 작업 중(`running`) → 포커스 시 `talk` + `focused`, 비포커스 시 `work-think` + `focused`
 * 5. 전달 대기(`queued`) → 포커스 시 `wave` + `focused`, 비포커스 시 `idle` + `focused`
 * 6. 오류(`error`) → `shake` + `surprised`
 * 7. 대기 중(`idle`) → 포커스 시 `wave` + `happy`, 비포커스 시 `idle` + `normal`
 */
export interface StandupPresentationPolicyInput {
  readonly status: CommodoreStatusKind;
  readonly isFocused: boolean;
  readonly isCleared: boolean;
  readonly attentionCount: number;
  readonly celebrating: boolean;
}

export type StandupPresentationPose = ActorPoseSurface;

export function resolveStandupPresentationPose(
  input: StandupPresentationPolicyInput,
): StandupPresentationPose {
  if (input.celebrating) {
    return { worldAnim: "cheer", expression: "happy", blush: 0.9 };
  }
  if (input.status === "decision" || input.attentionCount > 0) {
    return input.isFocused
      ? { worldAnim: "talk", expression: "surprised", blush: 0.42 }
      : { worldAnim: "wave", expression: "surprised", blush: 0.36 };
  }
  if (input.isCleared) {
    return input.isFocused
      ? { worldAnim: "clap", expression: "happy", blush: 0.68 }
      : { worldAnim: "idle", expression: "happy", blush: 0.45 };
  }
  if (input.status === "running") {
    return input.isFocused
      ? { worldAnim: "talk", expression: "focused", blush: 0.16 }
      : { worldAnim: "work-think", expression: "focused", blush: 0.08 };
  }
  if (input.status === "queued") {
    return input.isFocused
      ? { worldAnim: "wave", expression: "focused", blush: 0.24 }
      : { worldAnim: "idle", expression: "focused", blush: 0.14 };
  }
  if (input.status === "error") {
    return { worldAnim: "shake", expression: "surprised", blush: 0.2 };
  }
  return input.isFocused
    ? { worldAnim: "wave", expression: "happy", blush: 0.48 }
    : { worldAnim: "idle", expression: "normal", blush: 0.12 };
}

/**
 * P2-1 광장 아침 점호 중 정지한 사령관이 제독(관람자)을 정면으로 바라봐야 하는지 결정하는 점호 전용 정책.
 * 더 월드와 데스크톱 컴패니언이 공유하는 캐릭터 연출 원본(`actor-presentation-policy.ts`)이 소유한다.
 */
export function shouldStandupActorFaceViewer(
  standup: StandupPresentationPolicyInput | null | undefined,
  moving: boolean,
): boolean {
  return Boolean(standup) && !moving;
}

/**
 * 합동 작전 원탁(Taskforce Roundtable) 인월드 회의 사령관 상태별 동작·표정 우선순위 순수 정책 입력.
 *
 * 우선순위 (높음 → 낮음):
 * 1. 발언 중(`isSpeakingNow` 또는 `activity === "speaking"`) → `talk` + `happy`, 은은한 볼터치
 * 2. 지시 수신/언급 호응(`isReactingNow` 또는 `activity === "reacting"`) → `clap` 또는 `wave` + `happy`
 * 3. 조율·판단 중(`activity === "judging"`) → `work-think` + `focused`
 * 4. 경청(`activity === "listening"`) → 쿠션 의자(`seatKind === "stool"`)면 `sit` + `normal`, 외곽 입석이면 `idle` + `normal`
 */
export interface RoundtablePresentationPolicyInput {
  readonly activity: RoundtableParticipantActivity;
  readonly seatKind: RoundtableSeatKind;
  readonly isSpeakingNow?: boolean | undefined;
  readonly isReactingNow?: boolean | undefined;
  readonly reactionKind?: "wave" | "clap" | undefined;
}

export type RoundtablePresentationPose = ActorPoseSurface;

export function resolveRoundtablePresentationPose(
  input: RoundtablePresentationPolicyInput,
): RoundtablePresentationPose {
  if (input.isSpeakingNow || input.activity === "speaking") {
    return { worldAnim: "talk", expression: "happy", blush: 0.36 };
  }
  if (input.isReactingNow || input.activity === "reacting") {
    return {
      worldAnim: input.reactionKind === "clap" ? "clap" : "wave",
      expression: "happy",
      blush: 0.48,
    };
  }
  if (input.activity === "judging") {
    return { worldAnim: "work-think", expression: "focused", blush: 0.12 };
  }
  if (input.seatKind === "stool") {
    return { worldAnim: "sit", expression: "normal", blush: 0.08 };
  }
  return { worldAnim: "idle", expression: "normal", blush: 0.06 };
}

export interface ActorPresentationInput {
  readonly admiralStarState?: AdmiralStarState | undefined;
  readonly state: MongleState;
  readonly activity?: MongleActivity | null | undefined;
  readonly workStep?: string | null | undefined;
  readonly needsAttention?: boolean | undefined;
  /** 선택·포커스 중인 상태인지 여부. */
  readonly focused?: boolean | undefined;
  /** 해당 캐릭터와 대화/채팅 창이 열려 응대 중인지 여부(이모트·비행 외에는 `talk`/`happy`로 정렬). */
  readonly conversing?: boolean | undefined;
  /** 이동 중인지 여부(장면별 이동 엔진이 계산). */
  readonly moving?: boolean | undefined;
  /** 전력 질주 여부(장면별 속도 임계 판정: 월드는 `actualSpeed > WORLD_ACTOR_SPRINT_SPEED`). */
  readonly sprinting?: boolean | undefined;
  /** 축하 연출 중인지 여부. */
  readonly celebrating?: boolean | undefined;
  /** 포토 포즈 연출 중인지 여부(월드 장면 문맥). */
  readonly photoPose?: boolean | undefined;
  /** 현재 재생 중인 이모트 종류·잔여/경과 시간(초). */
  readonly emoteKind?: ActorEmoteKind | null | undefined;
  readonly emoteRemainingSec?: number | undefined;
  readonly emoteElapsedSec?: number | undefined;
  /** P2-1 광장 아침 점호 참여 상태(정지 중일 때 `resolveStandupPresentationPose` 우선 적용). */
  readonly standup?: StandupPresentationPolicyInput | null | undefined;
  /** 합동 작전 원탁 회의 참여 상태(정지 중일 때 `resolveRoundtablePresentationPose` 우선 적용). */
  readonly roundtable?: RoundtablePresentationPolicyInput | null | undefined;
  /** 깜짝 반응 활성 여부. */
  readonly surprised?: boolean | undefined;
  /** 우천 빗물 털기 활성 여부(월드 장면 문맥). */
  readonly shaking?: boolean | undefined;
  /** 길거리 잡담(banter) 활성 여부(월드 장면 문맥). */
  readonly bantering?: boolean | undefined;
  /** 말풍선/발화 활성 여부. */
  readonly speaking?: boolean | undefined;
  /** 야간 수면 활성 여부(월드 장면 문맥). */
  readonly sleeping?: boolean | undefined;
  /** 주의 끌기 시야 범위 내 여부(월드는 `distToPlayer < WORLD_ATTENTION_BECKON_RANGE`, 생략 시 `true`). */
  readonly inAttentionRange?: boolean | undefined;
}

export interface ActorPresentation extends ActorPoseSurface {
  readonly animPhase: number;
  readonly working: boolean;
  readonly attentionBeckon: boolean;
}

export interface ActorEmotePresetSpec {
  readonly kind: ActorEmoteKind;
  readonly durationSec: number;
  readonly hopBoost: number;
}

export interface ActorStateTransitionOptions {
  /** 지휘 이벤트 리액션 활성화 여부(생략 시 `true`). `false`이면 완료 축하(`done -> cheer`) 이모트를 억제하고 `pose-refresh`로 내린다. */
  readonly commandReactionsEnabled?: boolean | undefined;
  /** 같은 갱신에 명시적 지휘 이벤트 리액션이 동반되었는지 여부. `true`이면 이중 전이 경합을 막기 위해 완료 축하 이모트를 생략한다. */
  readonly hasCommandReaction?: boolean | undefined;
  /** 차분한 20Hz 저부하 리듬 여부(생략 시 `false`). `true`이면 완료 축하도 공용 지휘 리액션 프리셋(`hopBoost: 0`)으로 통일한다. */
  readonly calmRhythm?: boolean | undefined;
  /** 정지 모드(`still`) 또는 `reducedMotion`으로 이모트를 억제해야 하는지 여부(생략 시 `false`). */
  readonly suppressEmotes?: boolean | undefined;
}

export type ActorStateTransitionReaction =
  | {
    readonly kind: "emote";
    readonly emote: ActorEmoteKind;
    readonly durationSec: number;
    readonly hopBoost: number;
    readonly calmTier?: boolean | undefined;
  }
  | { readonly kind: "surprised"; readonly durationSec: number; readonly hopBoost: number }
  | { readonly kind: "pose-refresh"; readonly durationSec: number; readonly hopBoost: 0 };

export interface ActorLiftInput {
  readonly moving: boolean;
  readonly hopBoost: number;
  readonly phaseSec: number;
  readonly phaseOffset?: number | undefined;
  readonly celebrating?: boolean | undefined;
}

export interface ActorLiftResult {
  readonly waddleLift: number;
  readonly hopLift: number;
  readonly totalLift: number;
  readonly jumpVel: number;
}

/** 사령관/지휘관/구성원이 현재 작업 중인지 판별한다(결정 대기 `decision`이 우선한다). */
export function isActorWorking(input: ActorWorkContext): boolean {
  if (input.state === "decision") return false;
  return (
    input.state === "running"
    || (input.activity ?? null) !== null
    || (input.workStep ?? null) !== null
  );
}

/** 작업 단계(`workStep`) 또는 활동(`activity`)을 3D 몽글 작업 포즈(`WorldAnimMode`)로 매핑한다. */
export function mapActorWorkToAnim(
  workStep: string | null | undefined,
  activity?: MongleActivity | null | undefined,
): WorldAnimMode {
  const raw = (workStep ?? activity ?? "").toLowerCase();
  if (raw.includes("edit") || raw.includes("write")) return "work-edit";
  if (raw.includes("read") || raw.includes("search")) return "work-read";
  if (raw.includes("think") || raw.includes("plan")) return "work-think";
  return "work-run";
}

/** 확인 필요(질문/결정 대기) 상태에서 손을 흔들어 주의를 끌어야 하는지 판별한다. */
export function shouldActorAttentionBeckon(input: ActorAttentionContext): boolean {
  return (
    !input.focused
    && !input.moving
    && !input.working
    && Boolean(input.needsAttention)
    && (input.inAttentionRange ?? true)
  );
}

/**
 * 대화 포커스(`conversing`) 중 최종 리그에 전달할 포즈 보정.
 *
 * - 진행 중인 이모트(`wave`/`cheer`/`spin`/`clap`/`twirl`)나 비행 애니메이션은 유지하고,
 *   그 외에는 대화 포즈(`talk` · `happy`)와 최소 볼터치(`0.42`)를 적용한다.
 * - `resolveActorPresentation({ ..., conversing: true })`와 `world-runtime.ts`가 모두 이 함수를 직접 호출한다.
 */
export interface MutableActorPresentation {
  worldAnim: WorldAnimMode;
  expression: WorldExpression;
  blush: number;
  animPhase: number;
  working: boolean;
  attentionBeckon: boolean;
}

export interface MutableActorLiftResult {
  waddleLift: number;
  hopLift: number;
  totalLift: number;
  jumpVel: number;
}

export interface MutableActorPoseSurface {
  worldAnim: WorldAnimMode;
  expression: WorldExpression;
  blush: number;
}

export function applyActorConversingOverrideInto(
  worldAnim: WorldAnimMode,
  expression: WorldExpression,
  blush: number,
  conversing: boolean,
  out: MutableActorPoseSurface,
): MutableActorPoseSurface {
  if (!conversing) {
    out.worldAnim = worldAnim;
    out.expression = expression;
    out.blush = blush;
    return out;
  }
  const keepAnim = CONVERSING_KEEP_ANIMS.has(worldAnim);
  out.worldAnim = keepAnim ? worldAnim : "talk";
  out.expression = keepAnim ? expression : "happy";
  out.blush = Math.max(blush, ACTOR_CONVERSING_BLUSH);
  return out;
}

export function applyActorConversingOverride(
  pose: ActorPoseSurface,
  conversing: boolean,
): ActorPoseSurface {
  if (!conversing) return pose;
  const keepAnim = CONVERSING_KEEP_ANIMS.has(pose.worldAnim);
  return {
    worldAnim: keepAnim ? pose.worldAnim : "talk",
    expression: keepAnim ? pose.expression : "happy",
    blush: Math.max(pose.blush, ACTOR_CONVERSING_BLUSH),
  };
}

/**
 * 캐릭터 자체 포즈·표정·볼터치·애니메이션 위상을 단일 우선순위 사다리로 결정한다.
 *
 * 우선순위:
 * 1. 축하 / 포토 포즈 (`cheer` · `happy`)
 * 2. 활성 이모트 (`wave` / `cheer` / `spin` / `sit` · `happy`)
 * 3. 깜짝 반응 (`idle` · `surprised`)
 * 4. 빗물 털기 (`shake` · `surprised`)
 * 5. 이동 (`sprint` / `walk`)
 * 6. 주의 끌기 (`wave` · `surprised`)
 * 7. 대화 / 잡담 (`talk` · `happy`)
 * 8. 작업 중 (`work-edit` / `work-read` / `work-think` / `work-run` · `focused`)
 * 9. 수면 (`sleep` · `sleepy`)
 * 10. 기본 유휴 (`idle` · 포커스 시 `happy`, 평시 `normal`)
 * + `conversing === true`이면 `applyActorConversingOverride`를 동일 규칙으로 적용.
 */
export function resolveActorPresentationInto(
  input: ActorPresentationInput,
  out: MutableActorPresentation,
): MutableActorPresentation {
  if (input.admiralStarState) return resolveAdmiralPresentation(input, input.admiralStarState, out);
  const working = isActorWorking(input);
  const focused = Boolean(input.focused || input.conversing);
  const attentionBeckon =
    !focused
    && !input.moving
    && !working
    && Boolean(input.needsAttention)
    && (input.inAttentionRange ?? true);

  const emoteKind = input.emoteKind ?? null;
  const emoteActive = (input.emoteRemainingSec ?? 0) > 0 && emoteKind !== null;
  const animPhase = emoteActive ? Math.max(0, input.emoteElapsedSec ?? 0) : 0;

  let worldAnim: WorldAnimMode;
  let expression: WorldExpression;
  let blush: number;
  if (input.celebrating || input.photoPose) {
    worldAnim = "cheer";
    expression = "happy";
    blush = 0.88;
  } else if (emoteActive) {
    if (emoteKind === "doze") {
      worldAnim = "doze";
      expression = "sleepy";
      blush = 0.16;
    } else if (emoteKind === "sit") {
      worldAnim = "sit";
      expression = "normal";
      blush = 0.14;
    } else {
      worldAnim = emoteKind;
      expression = "happy";
      blush = emoteKind === "spin" ? 0.92 : emoteKind === "twirl" ? 0.86 : 0.80;
    }
  } else if (input.standup && !input.moving) {
    const sp = resolveStandupPresentationPose(input.standup);
    worldAnim = sp.worldAnim;
    expression = sp.expression;
    blush = sp.blush;
  } else if (input.roundtable && !input.moving) {
    const rp = resolveRoundtablePresentationPose(input.roundtable);
    worldAnim = rp.worldAnim;
    expression = rp.expression;
    blush = rp.blush;
  } else if (input.surprised) {
    worldAnim = "idle";
    expression = "surprised";
    blush = 0.35;
  } else if (input.shaking) {
    worldAnim = "shake";
    expression = "surprised";
    blush = 0.18;
  } else if (input.moving) {
    const sprinting = Boolean(input.sprinting);
    worldAnim = sprinting ? "sprint" : "walk";
    expression = sprinting ? "focused" : "normal";
    blush = 0.08;
  } else if (attentionBeckon) {
    worldAnim = "wave";
    expression = "surprised";
    blush = 0.44;
  } else if (input.bantering || input.speaking) {
    worldAnim = "talk";
    expression = "happy";
    blush = input.bantering ? 0.52 : 0.35;
  } else if (working) {
    worldAnim = mapActorWorkToAnim(input.workStep, input.activity);
    expression = "focused";
    blush = 0.0;
  } else if (input.sleeping) {
    worldAnim = "sleep";
    expression = "sleepy";
    blush = 0.22;
  } else {
    worldAnim = "idle";
    expression = focused ? "happy" : "normal";
    blush = focused ? ACTOR_CONVERSING_BLUSH : 0.0;
  }

  applyActorConversingOverrideInto(worldAnim, expression, blush, Boolean(input.conversing), out);
  out.animPhase = animPhase;
  out.working = working;
  out.attentionBeckon = attentionBeckon;
  return out;
}

/** 제독 트릭은 유휴 시에만 0..1로 진행하며 종료 즉시 기본 포즈로 돌아간다. */
function resolveAdmiralPresentation(
  input: ActorPresentationInput,
  star: AdmiralStarState,
  out: MutableActorPresentation,
): MutableActorPresentation {
  out.working = star === "working";
  out.attentionBeckon = star === "attention" && !input.focused;
  out.animPhase = 0;
  out.worldAnim = input.moving ? (input.sprinting ? "sprint" : "walk") : "idle";
  if (star === "working") {
    out.expression = "focused";
    out.blush = 0.12;
    if (!input.moving) out.worldAnim = mapActorWorkToAnim(input.workStep, input.activity);
  } else if (star === "attention") {
    out.expression = "surprised";
    out.blush = 0.48;
  } else if (star === "complete") {
    out.expression = "happy";
    out.blush = 0.78;
  } else {
    const remaining = input.emoteRemainingSec ?? 0;
    const trick = remaining > 0 && !input.moving && ADMIRAL_TRICKS.find(item => item.kind === input.emoteKind);
    out.expression = input.surprised ? "surprised" : trick || input.focused ? "happy" : "normal";
    out.blush = trick ? 0.72 : input.focused ? ACTOR_CONVERSING_BLUSH : 0.28;
    if (trick) {
      const elapsed = Math.max(0, input.emoteElapsedSec ?? 0);
      out.worldAnim = trick.kind;
      out.animPhase = elapsed / (elapsed + remaining);
    }
  }
  return out;
}

export function resolveActorPresentation(input: ActorPresentationInput): ActorPresentation {
  return resolveActorPresentationInto(input, {
    worldAnim: "idle",
    expression: "normal",
    blush: 0,
    animPhase: 0,
    working: false,
    attentionBeckon: false,
  });
}

export function createActorReactionTimers(): ActorReactionTimers {
  return {
    emoteKind: null,
    emoteTimer: 0,
    emoteElapsed: 0,
    surprisedTimer: 0,
  };
}

export function triggerActorEmoteTimers(
  timers: ActorReactionTimers,
  kind: ActorEmoteKind,
  durationSec: number,
): void {
  const dur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (dur <= 0) return;
  timers.emoteKind = kind;
  timers.emoteTimer = Math.max(timers.emoteTimer, dur);
  timers.emoteElapsed = 0;
}

export function hasActiveActorReactionTimers(timers: Readonly<ActorReactionTimers>): boolean {
  return (timers.emoteTimer > 0 && timers.emoteKind !== null) || timers.surprisedTimer > 0;
}

/** 이모트·깜짝 반응 타이머를 `dtSec`만큼 전진한다. 이번 틱에 활성 타이머가 있었으면 `true`. */
export function advanceActorReactionTimers(timers: ActorReactionTimers, dtSec: number): boolean {
  const dt = Math.max(0, Number.isFinite(dtSec) ? dtSec : 0);
  let active = false;
  if (timers.emoteTimer > 0) {
    active = true;
    timers.emoteTimer = Math.max(0, timers.emoteTimer - dt);
    timers.emoteElapsed += dt;
    if (timers.emoteTimer === 0) {
      timers.emoteKind = null;
      timers.emoteElapsed = 0;
    }
  }
  if (timers.surprisedTimer > 0) {
    active = true;
    timers.surprisedTimer = Math.max(0, timers.surprisedTimer - dt);
  }
  return active;
}

export function resolveActorEmotePreset(trigger: ActorEmoteTrigger): ActorEmotePresetSpec {
  if (trigger === "greet") {
    return { kind: "wave", durationSec: 1.85, hopBoost: 1.45 };
  }
  if (trigger === "cheer") {
    return { kind: "cheer", durationSec: 1.95, hopBoost: 1.8 };
  }
  return { kind: "spin", durationSec: 1.65, hopBoost: 1.75 };
}

/** 결정 대기 상태에서 절전 주기마다 재생하는 짧은 유한 주의 환기 펄스 프리셋. */
export function resolveActorAttentionPulsePreset(): ActorEmotePresetSpec {
  return { kind: "wave", durationSec: 1.35, hopBoost: 0.85 };
}

/**
 * 유휴 상태에서 재생할 공용 유한 자율 이모트 하나를 선택한다.
 * 직전 이모트(`previousKind`)와 연속 중복을 피해 다채로운 행동 순환을 유지한다.
 */
function pickSharedAutonomousIdleEmote(
  roll: number,
  previousKind?: ActorEmoteKind | null,
  presets: readonly ActorIdleEmoteSpec[] = SHARED_IDLE_AUTONOMOUS_EMOTES,
): ActorIdleEmoteSpec {
  const candidates = previousKind
    ? presets.filter((item) => item.kind !== previousKind)
    : presets;
  const list = candidates.length > 0 ? candidates : presets;
  const normalized = Number.isFinite(roll) ? Math.max(0, Math.min(0.999999, roll - Math.floor(roll))) : 0;
  return list[Math.floor(normalized * list.length)]!;
}

export function actorLeisurePreset(kind: ActorEmoteKind, admiral = false): ActorIdleEmoteSpec | undefined {
  const presets = admiral ? ADMIRAL_TRICKS : SHARED_IDLE_AUTONOMOUS_EMOTES;
  return presets.find((preset) => preset.kind === kind);
}

export type ActorAutonomousBeat =
  | { kind: "move"; sprint: boolean }
  | { kind: "look" | "work" | "rest" }
  | { kind: "emote"; preset: ActorIdleEmoteSpec; attention: boolean };

/** The actor chooses intent; each surface owns when a beat is due and where it can travel. */
export function chooseActorAutonomousBeat(
  actor: ActorWorkContext & {
    needsAttention?: boolean | undefined;
    actorKind?: "admiral" | "commodore" | undefined;
    admiralStarState?: AdmiralStarState | undefined;
  },
  previous: "move" | "look" | "emote" | null,
  lastEmote: ActorEmoteKind | null,
  random: () => number,
): ActorAutonomousBeat {
  if (actor.admiralStarState && actor.admiralStarState !== "idle") {
    return { kind: actor.admiralStarState === "working" ? "work" : "rest" };
  }
  if (actor.needsAttention) return { kind: "emote", preset: resolveActorAttentionPulsePreset(), attention: true };
  if (isActorWorking(actor)) return { kind: "work" };
  const roll = random();
  if (previous !== "move" && roll < 0.44) return { kind: "move", sprint: roll >= 0.30 };
  if (previous !== "look" && roll < 0.58) return { kind: "look" };
  const admiral = actor.actorKind === "admiral" || actor.admiralStarState !== undefined;
  const preset = pickSharedAutonomousIdleEmote(random(), lastEmote, admiral ? ADMIRAL_TRICKS : undefined);
  return { kind: "emote", preset, attention: false };
}

/**
 * 지휘 이벤트(완료·승인·새 소식 등) 무음 리액션의 지속 시간·점프 강도·억제 규칙을 단일 원천으로 결정한다.
 *
 * - `enabled === false`, `still === true`, `reducedMotion === true`, `dragging === true`,
 *   `needsAttention === true`이면 `null`을 반환해 리액션을 억제한다(주의 환기 우선).
 * - `calmRhythm === true`(데스크톱 컴패니언)이면 `hopBoost: 0`, `calmTier: true`로 20Hz 침착 리듬을 보장한다.
 */
export function resolveActorCommandReactionPreset(
  input: ActorCommandReactionPolicyInput,
): ActorCommandReactionPreset | null {
  if (
    input.enabled === false
    || input.still === true
    || input.reducedMotion === true
    || input.dragging === true
    || input.needsAttention === true
  ) {
    return null;
  }
  const calmTier = input.calmRhythm === true;
  return {
    kind: input.kind,
    durationSec: ACTOR_COMMAND_REACTION_DURATION_SEC[input.kind],
    hopBoost: calmTier ? 0 : ACTOR_COMMAND_REACTION_WORLD_HOP_BOOST[input.kind],
    calmTier,
  };
}

/**
 * 사령관 상태/활동/주의 전이에 따른 공통 일회성 반응(이모트·깜짝·포즈 갱신).
 *
 * - 유한 시간(`durationSec`)과 유한 `hopBoost`만 반환하며, 만료 후에는 정적 포즈로 안착해
 *   절전 소비자가 rAF 루프를 멈출 수 있다.
 * - 주의 대기(`needsAttention`) 전환이 완료 축하(`done`)보다 우선한다.
 * - `options.commandReactionsEnabled === false` 또는 `options.suppressEmotes === true`이면
 *   완료 축하 이모트를 재생하지 않고 `pose-refresh`로 내려 60fps 점프 우회 재생을 차단한다.
 */
export function resolveActorStateTransitionReaction(
  prev: ActorWorkContext & { readonly needsAttention?: boolean | undefined },
  next: ActorWorkContext & { readonly needsAttention?: boolean | undefined },
  options?: ActorStateTransitionOptions,
): ActorStateTransitionReaction | null {
  const prevAttention = Boolean(prev.needsAttention);
  const nextAttention = Boolean(next.needsAttention);
  if (!prevAttention && nextAttention) {
    return { kind: "surprised", durationSec: 0.72, hopBoost: 0.92 };
  }
  if (prev.state !== "done" && next.state === "done" && !nextAttention) {
    if (options?.commandReactionsEnabled === false || options?.suppressEmotes === true) {
      return { kind: "pose-refresh", durationSec: 0.32, hopBoost: 0 };
    }
    if (options?.hasCommandReaction === true) {
      return null;
    }
    if (options?.calmRhythm === true) {
      const preset = resolveActorCommandReactionPreset({
        kind: "cheer",
        enabled: true,
        calmRhythm: true,
      });
      if (preset) {
        return {
          kind: "emote",
          emote: preset.kind,
          durationSec: preset.durationSec,
          hopBoost: preset.hopBoost,
          calmTier: true,
        };
      }
    }
    return { kind: "emote", emote: "cheer", durationSec: 1.2, hopBoost: 1.35 };
  }
  if (
    prev.state !== next.state
    || (prev.activity ?? null) !== (next.activity ?? null)
    || (prev.workStep ?? null) !== (next.workStep ?? null)
    || prevAttention !== nextAttention
  ) {
    return { kind: "pose-refresh", durationSec: 0.32, hopBoost: 0 };
  }
  return null;
}

/** 점프 리액션 `hopBoost`를 `dtSec`만큼 선형 감쇠해 정확히 0으로 종료한다. */
export function advanceActorHopBoost(hopBoost: number, dtSec: number): number {
  const base = Number.isFinite(hopBoost) ? hopBoost : 0;
  const dt = Math.max(0, Number.isFinite(dtSec) ? dtSec : 0);
  return Math.max(0, base - dt * ACTOR_HOP_DECAY_PER_SEC);
}

/**
 * 걷기 워들(`waddleLift`)과 리액션 점프(`hopLift`, `jumpVel`)의 공통 높이 곡선.
 *
 * - `moving === false`, `celebrating !== true`, `hopBoost <= 0`이면 모든 출력이 정확히 `0`이다.
 */
export function computeActorLiftInto(
  moving: boolean,
  hopBoostRaw: number,
  phaseSec: number,
  phaseOffset: number,
  celebrating: boolean,
  out: MutableActorLiftResult,
): MutableActorLiftResult {
  const phase = Number.isFinite(phaseSec) ? phaseSec : 0;
  const hopBoost = Math.max(0, Number.isFinite(hopBoostRaw) ? hopBoostRaw : 0);
  const waddleLift = moving ? Math.abs(Math.sin(phase * 11 + phaseOffset)) * 0.11 : 0;
  const hopLift =
    (hopBoost > 0 ? hopBoost * Math.abs(Math.sin(phase * 10)) * 0.48 : 0)
    + (celebrating ? Math.abs(Math.sin(phase * 9 + phaseOffset)) * 0.40 : 0);
  const jumpVel = hopBoost > 0.2 ? Math.cos(phase * 10) * hopBoost * 2.2 : 0;
  out.waddleLift = waddleLift;
  out.hopLift = hopLift;
  out.totalLift = waddleLift + hopLift;
  out.jumpVel = jumpVel;
  return out;
}

export function computeActorLift(input: ActorLiftInput): ActorLiftResult {
  return computeActorLiftInto(
    input.moving,
    input.hopBoost,
    input.phaseSec,
    input.phaseOffset ?? 0,
    Boolean(input.celebrating),
    { waddleLift: 0, hopLift: 0, totalLift: 0, jumpVel: 0 },
  );
}
