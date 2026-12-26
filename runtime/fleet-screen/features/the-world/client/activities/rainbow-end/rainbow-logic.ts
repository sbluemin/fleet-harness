import type { WorldWeatherMode } from "../../../shared/world-types.js";
import { WORLD_PLAY_RADIUS } from "../../engine/world-scale.js";

export interface RainbowLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export const RAINBOW_ACTIVITY_ID = "rainbow-end" as const;
export const RAINBOW_SPOT_ID = "rainbow-end-touchdown" as const;
export const RAINBOW_RECORD_ID = "rainbow_end:found" as const;

export const RAINBOW_LIFETIME_SEC = 75;
export const RAINBOW_FADE_IN_SEC = 1.2;
export const RAINBOW_FADE_OUT_SEC = 4.0;
export const RAINBOW_REACHED_LINGER_SEC = 5.0;
export const RAINBOW_SPOT_RADIUS = 3.2;

export const RAINBOW_TEXT = {
  prompt: {
    ko: "무지개 끝 살펴보기",
    en: "Touch the rainbow's end",
  },
  appearedToast: {
    ko: "비가 개며 초원 너머로 무지개가 떴어요. 끝자락을 따라가 볼까요?",
    en: "A rainbow arched over the meadow after the rain. Follow it to its end!",
  },
  reachedFirst: {
    ko: "무지개 끝에 닿았어요! 비 갠 초원의 반짝이는 순간을 담았습니다.",
    en: "You reached the rainbow's end! A fleeting shimmer across the meadow.",
  },
  reachedAgain: (count: number): RainbowLocalizedText => ({
    ko: `무지개 끝에 닿았어요! (${count}번째 발견)`,
    en: `You reached the rainbow's end! (Discovery #${count})`,
  }),
  alreadyReached: {
    ko: "방금 닿은 무지개 빛이 초원에 천천히 스며들고 있어요.",
    en: "The rainbow light is gently fading into the meadow grass.",
  },
} as const;

export function pickRainbowText(text: RainbowLocalizedText, locale: string | undefined): string {
  return locale?.toLowerCase().startsWith("en") ? text.en : text.ko;
}

/**
 * 중앙 광장 주변의 열린 초원 후보지(비가 갠 뒤 60~90m 거리에서 따라가기 좋은 들판).
 * 시냇물·광장 건물·마을 자리를 피한 기본 폴백 좌표다.
 */
const FALLBACK_MEADOW_GLADES: readonly (readonly [x: number, z: number])[] = [
  [44, -56],
  [-46, -54],
  [68, -22],
  [-68, -22],
  [36, -74],
  [-38, -74],
];

export interface RainbowSession {
  readonly key: string;
  readonly endX: number;
  readonly endZ: number;
  readonly arcStartX: number;
  readonly arcStartZ: number;
  readonly startedAtMs: number;
  readonly reached: boolean;
  readonly reachedAtMs: number | null;
}

export interface RainbowPlacementChecks {
  readonly isWalkable: (x: number, z: number, radius?: number) => boolean;
  readonly getWaterLevel: (x: number, z: number) => number | null;
}

function seededFraction(seed: number): number {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * 카메라가 바라보는 앞쪽 초원(약 60~90m)에서 걸어갈 수 있고 물 위가 아닌 무지개 끝 좌표를 고른다.
 * 명소 내부(`currentRegionId !== null`)이거나 주변에 걸어갈 수 있는 초원 착지점이 없으면 `null`을 돌려주어
 * 기존 원경 무지개가 그대로 보이게 둔다.
 */
export function resolveRainbowTouchdown(
  playerX: number,
  playerZ: number,
  seed: number,
  checks?: RainbowPlacementChecks,
  preferredYaw?: number,
  cameraX?: number,
  cameraZ?: number,
): { readonly endX: number; readonly endZ: number; readonly arcStartX: number; readonly arcStartZ: number } | null {
  const maxR = WORLD_PLAY_RADIUS - 36;
  // 제독 몸의 방향이 아니라 카메라가 바라보는 방향(camera -> player 전방)을 우선 사용해
  // 몸과 카메라가 반대일 때도 비가 갠 즉시 화면 정면 초원에 무지개가 펼쳐지게 한다.
  const hasCamera =
    typeof cameraX === "number" && Number.isFinite(cameraX)
    && typeof cameraZ === "number" && Number.isFinite(cameraZ)
    && Math.hypot(playerX - cameraX, playerZ - cameraZ) >= 0.25;
  const hasYaw = typeof preferredYaw === "number" && Number.isFinite(preferredYaw);
  const forwardAngle = hasCamera
    ? Math.atan2(playerZ - cameraZ!, playerX - cameraX!)
    : hasYaw
      ? Math.atan2(Math.cos(preferredYaw!), Math.sin(preferredYaw!))
      : seededFraction(seed) * Math.PI * 2;
  const yawOffsets = [0, 0.16, -0.16, 0.34, -0.34, 0.56, -0.56, 0.85, -0.85, 1.2, -1.2] as const;
  const distances = [68, 78, 62, 86] as const;

  let endX: number | null = null;
  let endZ: number | null = null;

  for (let dIdx = 0; dIdx < distances.length && endX === null; dIdx += 1) {
    const dist = distances[dIdx]!;
    for (let step = 0; step < yawOffsets.length; step += 1) {
      const ang = forwardAngle + yawOffsets[step]!;
      const cx = playerX + Math.cos(ang) * dist;
      const cz = playerZ + Math.sin(ang) * dist;
      if (Math.hypot(cx, cz) > maxR) continue;
      // 광장 정중앙(반경 18m)은 피해서 초원 쪽으로 착지시킨다.
      if (Math.hypot(cx, cz) < 18) continue;
      if (checks) {
        if (checks.getWaterLevel(cx, cz) !== null) continue;
        if (!checks.isWalkable(cx, cz, 1.4)) continue;
      }
      endX = cx;
      endZ = cz;
      break;
    }
  }

  if (endX === null || endZ === null) {
    // 광장 근처에 있을 때만 근접 열린 초원 후보지를 추가로 탐색한다.
    if (Math.hypot(playerX, playerZ) <= 65) {
      const startIdx = Math.floor(seededFraction(seed + 17) * FALLBACK_MEADOW_GLADES.length);
      for (let i = 0; i < FALLBACK_MEADOW_GLADES.length; i += 1) {
        const [fx, fz] = FALLBACK_MEADOW_GLADES[(startIdx + i) % FALLBACK_MEADOW_GLADES.length]!;
        if (Math.hypot(fx - playerX, fz - playerZ) < 55) continue;
        if (!checks || (checks.getWaterLevel(fx, fz) === null && checks.isWalkable(fx, fz, 1.2))) {
          endX = fx;
          endZ = fz;
          break;
        }
      }
    }
  }

  if (endX === null || endZ === null) {
    return null;
  }

  // 무지개 아치의 반대쪽 발은 끝점에서 바깥 초원 방향(약 96m)에 세워
  // 60~90m 거리에서도 시야에 넓은 무지개 호와 끝자락 착지점이 뚜렷하게 보이게 한다.
  const dx = endX - playerX;
  const dz = endZ - playerZ;
  const len = Math.hypot(dx, dz);
  const toEndAngle = len > 0.5 ? Math.atan2(dz, dx) : forwardAngle;
  const spanAngle = toEndAngle + (seededFraction(seed + 41) > 0.5 ? 1.18 : -1.18);
  const arcSpan = 96;
  const arcStartX = endX + Math.cos(spanAngle) * arcSpan;
  const arcStartZ = endZ + Math.sin(spanAngle) * arcSpan;

  return {
    endX,
    endZ,
    arcStartX,
    arcStartZ,
  };
}

let activeSession: RainbowSession | null = null;
let lastNotifiedKey: string | null = null;

export interface RainbowWeatherSnapshot {
  readonly weatherMode: WorldWeatherMode;
  readonly previousWeatherMode: WorldWeatherMode | null;
  readonly weatherChangedAt: number;
  readonly rainbowActive: boolean;
  readonly currentRegionId: string | null;
  readonly playerX: number;
  readonly playerZ: number;
  readonly playerYaw?: number | undefined;
  readonly cameraX?: number | undefined;
  readonly cameraZ?: number | undefined;
  readonly nowMs?: number | undefined;
}

export function isPostRainTrigger(
  weatherMode: WorldWeatherMode,
  previousWeatherMode: WorldWeatherMode | null,
): boolean {
  return weatherMode === "clear" && previousWeatherMode === "rain";
}

/**
 * 날씨 전환 상태를 보고 활성 무지개 세션을 동기화한다.
 * 비 → 맑음으로 바뀐 순간 새 초원 끝자락을 만들고, 시간이 다하거나 날씨가 바뀌면 비운다.
 */
export function syncRainbowSession(
  snap: RainbowWeatherSnapshot,
  checks?: RainbowPlacementChecks,
): { readonly session: RainbowSession | null; readonly justAppeared: boolean } {
  const nowMs = snap.nowMs ?? Date.now();

  if (snap.weatherMode !== "clear") {
    activeSession = null;
    return { session: null, justAppeared: false };
  }

  // 기존 세션이 아직 살아있고 같은 weatherChangedAt이라면 유지
  if (activeSession) {
    const ageSec = (nowMs - activeSession.startedAtMs) / 1000;
    const expiredByAge = ageSec >= RAINBOW_LIFETIME_SEC;
    const expiredByReached =
      activeSession.reached
      && activeSession.reachedAtMs !== null
      && (nowMs - activeSession.reachedAtMs) / 1000 >= RAINBOW_REACHED_LINGER_SEC;

    if (expiredByAge || expiredByReached) {
      activeSession = null;
      return { session: null, justAppeared: false };
    }
  }

  const shouldHaveRainbow = isPostRainTrigger(
    snap.weatherMode,
    snap.previousWeatherMode,
  );
  if (!shouldHaveRainbow) {
    return { session: activeSession, justAppeared: false };
  }

  const triggerKey = `rain-clear:${snap.weatherChangedAt}`;
  if (activeSession && activeSession.key === triggerKey) {
    return { session: activeSession, justAppeared: false };
  }

  // 이미 끝난 같은 트리거 키는 다시 띄우지 않는다(날씨를 다시 비→맑음으로 바꿀 때 새로 뜬다).
  if (lastNotifiedKey === triggerKey) {
    return { session: null, justAppeared: false };
  }

  const isEpochMs = snap.weatherChangedAt > 1_000_000_000_000;
  const elapsedSinceChangeSec = isEpochMs
    ? Math.max(0, (nowMs - snap.weatherChangedAt) / 1000)
    : 0;
  if (isEpochMs && elapsedSinceChangeSec >= RAINBOW_LIFETIME_SEC) {
    lastNotifiedKey = triggerKey;
    return { session: null, justAppeared: false };
  }

  // 명소 내부(단풍 천문대·고산·항구 등)에서는 초원 무지개를 띄우지 않고 기존 원경 무지개를 그대로 둔다.
  if (snap.currentRegionId !== null) {
    lastNotifiedKey = triggerKey;
    return { session: null, justAppeared: false };
  }

  const seed = Math.max(1, snap.weatherChangedAt || Math.floor(nowMs / 1000));
  const coords = resolveRainbowTouchdown(
    snap.playerX,
    snap.playerZ,
    seed,
    checks,
    snap.playerYaw,
    snap.cameraX,
    snap.cameraZ,
  );
  if (!coords) {
    lastNotifiedKey = triggerKey;
    return { session: null, justAppeared: false };
  }

  activeSession = {
    key: triggerKey,
    ...coords,
    startedAtMs: isEpochMs ? snap.weatherChangedAt : nowMs,
    reached: false,
    reachedAtMs: null,
  };
  lastNotifiedKey = triggerKey;
  return { session: activeSession, justAppeared: true };
}

export function getActiveRainbowSession(): RainbowSession | null {
  return activeSession;
}

export function markRainbowReached(nowMs: number = Date.now()): RainbowSession | null {
  if (!activeSession) return null;
  if (activeSession.reached) return activeSession;
  activeSession = {
    ...activeSession,
    reached: true,
    reachedAtMs: nowMs,
  };
  return activeSession;
}

export function resetRainbowSessionForTests(): void {
  activeSession = null;
  lastNotifiedKey = null;
}

export function computeRainbowVisibilityAlpha(session: RainbowSession, nowMs: number): number {
  const ageSec = Math.max(0, (nowMs - session.startedAtMs) / 1000);
  if (ageSec >= RAINBOW_LIFETIME_SEC) return 0;

  const fadeIn = Math.min(1, ageSec / RAINBOW_FADE_IN_SEC);
  const fadeOut = Math.min(1, (RAINBOW_LIFETIME_SEC - ageSec) / RAINBOW_FADE_OUT_SEC);
  let alpha = fadeIn * fadeOut;

  if (session.reached && session.reachedAtMs !== null) {
    const sinceReached = Math.max(0, (nowMs - session.reachedAtMs) / 1000);
    if (sinceReached >= RAINBOW_REACHED_LINGER_SEC) return 0;
    const lingerFade = Math.min(1, (RAINBOW_REACHED_LINGER_SEC - sinceReached) / 2.2);
    alpha *= lingerFade;
  }

  return Math.max(0, Math.min(1, alpha));
}
