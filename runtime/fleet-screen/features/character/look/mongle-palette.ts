/** 몽글이·퀘이커의 색, 셰이더에 넘기는 번호, 작은 아바타의 카메라와 박자. */
import type { MongleActivity, MongleRole, MongleShape, MongleState, QuakerMorph } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";

export type MongleRgb = readonly [number, number, number];

export const PLUSH_VIVID_TONES: Readonly<Record<IdentityTone, MongleRgb>> = {
  crimson:  [0.96, 0.24, 0.30],
  amber:    [0.99, 0.67, 0.14],
  moss:     [0.10, 0.84, 0.36],
  teal:     [0.10, 0.80, 0.76],
  cerulean: [0.14, 0.68, 0.99],
  indigo:   [0.40, 0.42, 0.99],
  plum:     [0.94, 0.30, 0.82],
  rose:     [0.99, 0.36, 0.64],
};

export const FLEET_PASTEL_TONES: Readonly<Record<IdentityTone, MongleRgb>> = {
  crimson:  [0.89, 0.60, 0.57],
  amber:    [0.94, 0.78, 0.55],
  moss:     [0.67, 0.84, 0.61],
  teal:     [0.58, 0.84, 0.81],
  cerulean: [0.58, 0.78, 0.93],
  indigo:   [0.68, 0.69, 0.92],
  plum:     [0.84, 0.68, 0.87],
  rose:     [0.92, 0.66, 0.76],
};

export const QUAKER_PASTEL_TONES: Readonly<Record<QuakerMorph, MongleRgb>> = {
  tori: [0.67, 0.84, 0.61],
  bori: [0.89, 0.60, 0.57],
  dori: [0.58, 0.78, 0.93],
};

export const MONGLE_SHAPE_CODE: Readonly<Record<MongleShape, number>> = {
  bang: 0, gureum: 1, tteok: 2, kong: 3, mul: 4,
  kkot: 5, dol: 6, sat: 7, egg: 8, mandu: 9,
};
export const QUAKER_MORPH_CODE: Readonly<Record<QuakerMorph, number>> = { tori: 1, bori: 2, dori: 3 };
export const MONGLE_STATE_CODE: Readonly<Record<MongleState, number>> = {
  idle: 0, running: 1, awaiting: 2, decision: 3, review: 4,
  unseen: 5, done: 6, ended: 7, error: 8, fresh: 9,
};
export const MONGLE_ACTIVITY_CODE: Readonly<Record<MongleActivity, number>> = {
  think: 1, read: 2, edit: 3, run: 4, fetch: 5,
  delegate: 6, text: 7, compact: 8, background: 9,
};
export const MONGLE_ROLE_CODE: Readonly<Record<MongleRole, number>> = { commodore: 0, commander: 1, member: 2 };

export const MAX_GL_SIZE = 320;
export const YAW = -0.24;
export const PITCH = 0.06;
export const PHASE_STEP = 1.73;
export const POSE_TRANSITION_MS = 380;
export const HOLD_MS = 1200;
export const TEMPO = [
  1, 0.92, 1.07, 0.96, 1.11, 0.89, 1.03, 0.94, 1.09, 0.98, 1.05, 0.9, 1.12, 0.95, 1.01, 0.97, 1.04, 0.93,
] as const;
export const ACTIVITY_CYCLE_MS: Readonly<Record<MongleActivity | "default", number>> = {
  default: 1400, think: 1600, read: 2400, edit: 1200, run: 1400, fetch: 1600,
  delegate: 1600, text: 1600, compact: 1600, background: 2800,
};
