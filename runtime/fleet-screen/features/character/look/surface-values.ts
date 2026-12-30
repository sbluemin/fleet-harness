/**
 * 작은 아바타(`portrait`)와 걸어 다니는 3D 몸(`actor`)이 지금 서로 다르게 쓰는 값.
 *
 * - `portrait`: 채팅, 사이드바, 휴대폰의 작은 아바타
 * - `actor`: 더 월드와 바탕화면을 걸어 다니는 몸
 *
 * 모습을 맞추려면 여기서 두 값을 같게 한다. 값은 셰이더에 그대로 들어가는 GLSL 글이다.
 * 모양 자체가 다른 것은 작업 소품(각 셰이더의 `mapActivityProps`·`mapWorldActivityProps`)이다.
 */

/** 제독 망토. 바람 세기는 아바타에서는 상태가, 걸어 다니는 몸에서는 이동 속도가 정한다. */
export const ADMIRAL_CAPE_VALUES = {
  portrait: { rate: "4.2", ratePerSpeed: "1.2", wave: "5.4", sway: "0.016", swayPerSpeed: "0.0065", billowPerSpeed: "0.044", trim: "0.080", heroTrim: "0.095" },
  actor: { rate: "4.6", ratePerSpeed: "1.50", wave: "5.6", sway: "0.018", swayPerSpeed: "0.0075", billowPerSpeed: "0.050", trim: "0.076", heroTrim: "0.092" },
} as const;

/** 제독 얼굴. `winkEye`는 윙크할 때 뜬 눈의 높이다. */
export const ADMIRAL_FACE_VALUES = {
  portrait: { winkEye: "0.128", minBlush: "0.30", blushGain: "0.72", happyBlush: "0.76" },
  actor: { winkEye: "0.124", minBlush: "0.28", blushGain: "0.68", happyBlush: "0.78" },
} as const;

/** 퀘이커 볼터치의 가로·세로 크기. */
export const QUAKER_BLUSH_SIZE = { portrait: "vec2(0.095, 0.058)", actor: "vec2(0.105, 0.064)" } as const;

/** 탐험가 모자의 챙. 작은 제독 아바타는 걸어 다니는 몸과 같은 모자를 쓴다. */
export const EXPLORER_BRIM = { portrait: "vec3(0.66, 0.055, 0.62)", actor: "vec3(0.68, 0.055, 0.64)" } as const;

/** 소품을 걸친 작은 아바타는 이만큼 물러나 넓게 그리고, 그림을 `1 / PROP_ZOOM`배로 키워 얼굴 크기를 지킨다. */
export const PROP_ZOOM = "0.625";
export const PROP_EXTENT = 1 / Number(PROP_ZOOM);
/** 사령관의 카메라는 제독보다 낮다. 높은 후광이 잘리지 않게 그림 틀을 얼굴 반 칸의 이만큼 위로 옮긴다. */
export const MONGLE_PROP_LIFT = "0.3";
