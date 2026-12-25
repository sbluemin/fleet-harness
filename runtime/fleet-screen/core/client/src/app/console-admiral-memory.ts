import { DEFAULT_COMPANION_BEHAVIOR_PREFERENCES, COMPANION_MAX_ACTOR_SIZE, COMPANION_MIN_ACTOR_SIZE, type CompanionBehaviorPreferences, type CompanionSavedPosition } from "../../../../features/companion/shared/companion-types.js";
import { CONSOLE_ADMIRAL_KEY, type ScreenStorage } from "../runtime/screen-storage.js";

export interface ConsoleAdmiralMemory {
  /** 콘솔 영역 안의 자리. 바탕화면의 자리와 따로 기억한다. */
  readonly position?: CompanionSavedPosition | undefined;
  /** 사람이 대화창을 놓은 자리. 콘솔 영역 왼쪽 위에서 잰 px이고, 없으면 여는 순간의 제독 옆에 선다. */
  readonly chatPosition?: { readonly x: number; readonly y: number } | undefined;
  readonly chatSize?: { readonly width: number; readonly height: number } | undefined;
  /** 웹에서만 쓴다. 데스크톱은 바탕화면 컴패니언과 같은 설정을 쓴다. */
  readonly preferences: CompanionBehaviorPreferences;
}

function pair<A extends string, B extends string>(raw: unknown, a: A, b: B): Record<A | B, number> | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { [a]: first, [b]: second } = raw as Record<string, unknown>;
  return typeof first === "number" && Number.isFinite(first) && typeof second === "number" && Number.isFinite(second)
    ? { [a]: first, [b]: second } as Record<A | B, number>
    : undefined;
}

export function readConsoleAdmiralMemory(stored: string | null): ConsoleAdmiralMemory {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(stored ?? "{}");
    if (typeof parsed === "object" && parsed !== null) raw = parsed as Record<string, unknown>;
  } catch {
    // 읽지 못하면 처음 자리와 기본 크기로 선다.
  }
  const saved = (raw.preferences ?? {}) as Partial<Record<keyof CompanionBehaviorPreferences, unknown>>;
  const size = saved.actorSize;
  const motion = saved.motionMode;
  return {
    position: pair(raw.position, "xRatio", "yRatio"),
    chatPosition: pair(raw.chatPosition, "x", "y"),
    chatSize: pair(raw.chatSize, "width", "height"),
    preferences: {
      ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
      ...(size === "auto" || (typeof size === "number" && size >= COMPANION_MIN_ACTOR_SIZE && size <= COMPANION_MAX_ACTOR_SIZE) ? { actorSize: size } : {}),
      ...(motion === "calm" || motion === "lively" || motion === "still" ? { motionMode: motion } : {}),
    },
  };
}

export function rememberConsoleAdmiral(storage: ScreenStorage, patch: Partial<ConsoleAdmiralMemory>): void {
  storage.device.set(CONSOLE_ADMIRAL_KEY, JSON.stringify({ ...readConsoleAdmiralMemory(storage.device.get(CONSOLE_ADMIRAL_KEY)), ...patch }));
}
