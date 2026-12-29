/**
 * 작은 아바타(`portrait`)와 걸어 다니는 3D 몸(`actor`)이 지금 서로 다르게 쓰는 값.
 *
 * - `portrait`: 채팅, 사이드바, 휴대폰의 작은 아바타
 * - `actor`: 더 월드와 바탕화면을 걸어 다니는 몸
 *
 * 모습을 맞추려면 여기서 두 값을 같게 한다. 값은 셰이더에 그대로 들어가는 GLSL 글이다.
 * 모양 자체가 다른 것은 퀘이커 기본 모자(`hat-glsl.ts`의 `QUAKER_DEFAULT_CAP_GLSL`)와 작업 소품(각 셰이더의
 * `mapActivityProps`·`mapWorldActivityProps`)이다.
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

/** 몽글이 사령관 표식. 아바타는 큰 별 배지, 걸어 다니는 몸은 옆에 떠 있는 작은 별 장식이다. */
export const COMMODORE_MARK = {
  portrait: { at: "vec3(-0.56, 0.54, 0.22)", size: "vec3(0.185, 0.185, 0.068)" },
  actor: { at: "vec3(-0.47, 0.44 + charmBob + rig.hatBounce * 0.45, 0.18)", size: "vec3(0.105, 0.105, 0.052)" },
} as const;
