import type { WorldChallengeTier } from "../../../shared/world-challenge.js";

export const DEVIL_RINGS_ID = "devil-rings";
export const DEVIL_UNLOCK = "devil-rings:unlocked";
export const DEVIL_PERFECT_SECONDS = 15;
const ANGEL_SET = ["angel-feather-steps", "angel-harp", "angel-wings", "angel-halo", "angel-little-seraph"];

export function hasAngelSet(owned: readonly string[]) {
  return ANGEL_SET.every(id => owned.includes(id));
}

export const DEVIL_COURSES = {
  1: { seconds: 28, spacing: 26, centers: [[-6, 1], [6, -2], [6, 3], [-6, -1], [6, 4]] },
  2: { seconds: 23, spacing: 26, centers: [[4, 1], [-5, 4], [5, -2], [-4, 1], [4, 5], [-5, 0]] },
  3: { seconds: 20, spacing: 28, centers: [[-5, 0], [5, 4], [2, -3], [-6, 2], [5, -2], [-4, 3], [3, 7]] },
} as const;

export function devilGate(tier: WorldChallengeTier, index: number, seconds: number, reduced: boolean, decoy: boolean) {
  const { centers, spacing } = DEVIL_COURSES[tier];
  const [x, y] = centers[index]!;
  const phase = seconds * (tier === 3 ? 1.85 : 1.45) + index * 2.3;
  const swing = tier === 1 ? 0 : reduced ? 0.5 : 1.45;
  const portal = tier === 3 && index === centers.length - 1;
  const radius = tier === 1 ? 3 : tier === 2 ? 2.7 : (portal ? 2.9 : 2.35) + 0.65 * Math.sin(phase);
  return {
    x: (decoy ? -x : x) + swing * Math.sin(phase), y, radius, portal,
    distance: (index + 1) * spacing, note: index + 1,
    chainY: tier === 1 ? null : y + radius * 0.64 * Math.cos(phase + 0.4),
  };
}

// 사슬의 두께에 비행 중심의 여유를 조금 더한다.
export function touchesChain(gate: { chainY: number | null; radius: number }, y: number) {
  return gate.chainY !== null && Math.abs(y - gate.chainY) <= gate.radius * 0.17;
}
