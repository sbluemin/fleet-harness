/** 작은 아바타 두 렌더러(`mongle-renderer.ts`, `admiral-renderer.ts`)가 함께 쓰는 그리기 박자와 아틀라스 크기. */

/**
 * 그리기 박자. `gate` 는 rAF 가 이어질 때 그릴지 고르는 최소 간격, `period` 는 타이머로 재울 때 깨울 목표 간격이다.
 * 가벼운 모션 등급은 gate 를 목표(30·10fps)보다 몇 ms 짧게 잡아 60·120Hz rAF 의 2·4번째(6·12번째) 프레임에 정확히 그리게 하고 —
 * 딱 맞추면 타임스탬프 흔들림으로 한 프레임씩 밀려 20fps·8fps 로 떨어진다 — 타이머로 깬 프레임은 목표 시각에 닿은 것으로
 * 본다(`anchored`). Chrome 은 쉬던 컴포지터에 rAF 를 청하면 지난 vsync 타임스탬프로 곧바로 부르므로, 타임스탬프만 보면 깬
 * 프레임이 늘 헛걸음한다. 부드러운 모드의 작은 대기 아바타는 예전 박자(타임스탬프가 34ms 를 넘긴 첫 프레임)를 그대로 지킨다.
 */
export interface FramePacing {
  readonly gate: number;
  readonly period: number;
  readonly anchored: boolean;
}

export const EVERY_FRAME: FramePacing = { gate: 0, period: 0, anchored: false };
export const STEPPED_ACTIVE_PACING: FramePacing = { gate: 1000 / 30 - 4, period: 1000 / 30, anchored: true };
export const STEPPED_IDLE_PACING: FramePacing = { gate: 100 - 4, period: 100, anchored: true };
export const SMALL_IDLE_PACING: FramePacing = { gate: 34, period: 1000 / 30, anchored: false };

/** 매 프레임 그리는 모습의 시트가 초당 넘기는 장수. */
export const SHEET_FULL_FPS = 120;

/** 부드럽게(60fps) 단계의 목표 장수와 위상 누적 게이트. 75·120·144·165Hz에서도 평균 60장을 지킨다. */
export const SMOOTH_60_FPS = 60;
export const SMOOTH_60_INTERVAL_MS = 1000 / SMOOTH_60_FPS;
export const SMOOTH_60_GATE_TOLERANCE_MS = 1.0;

export function advanceSmoothBeat(
  beatMs: number,
  now: number,
): { readonly draw: boolean; readonly nextBeatMs: number; readonly waitMs: number } {
  if (beatMs > 0) {
    const earlyMs = beatMs - now;
    if (earlyMs > SMOOTH_60_GATE_TOLERANCE_MS && earlyMs <= SMOOTH_60_INTERVAL_MS) {
      return { draw: false, nextBeatMs: beatMs, waitMs: earlyMs };
    }
  }
  const next = Math.min(beatMs > 0 ? beatMs : now, now) + SMOOTH_60_INTERVAL_MS;
  return {
    draw: true,
    nextBeatMs: next > now ? next : now + SMOOTH_60_INTERVAL_MS,
    waitMs: 0,
  };
}

export const ATLAS_MAX_SIZE = 1024;
export const ATLAS_GRANULE = 64;

/** 간격으로 쉬는 아바타만 남았을 때 타이머로 재우고, 목표 시각보다 이만큼 일찍 깨워 rAF 콜백 지연을 흡수한다. */
export const WAKE_EARLY_MS = 4;

/** 부드러운 모드 박자: 남은 시간이 이보다 짧으면 타이머 없이 rAF 로 이어 간다(60Hz 한 프레임 남짓). */
export const RAF_CHAIN_MS = 20;

export const LINK_POLL_MS = 40;

/** 가장자리만 닿은 면적 0과 실제 진입을 구분할 최소 교차 비율. */
export const MIN_INTERSECTION = 0.000001;

export interface ParallelShaderCompileExt {
  readonly COMPLETION_STATUS_KHR: number;
}

export type GlSurface = HTMLCanvasElement | OffscreenCanvas;

/** 다음 그릴 때까지 남은 시간(프레임 타임스탬프 기준). `gate` 는 rAF 로 이어 갈 때, `target` 은 타이머로 깨울 때 쓴다. */
export interface NextDue {
  gate: number;
  target: number;
}
