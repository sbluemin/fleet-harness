/** 몽글 발밑 그림자를 눕힐 땅 기울기. 값만 담아 두고 매 프레임 되쓴다. */

/** 발에서 이만큼 떨어진 네 곳의 높이로 기울기를 잰다. 그림자 반지름의 절반쯤이다. */
const REACH = 0.5;
/** 이보다 완만하면 수평 원판이 땅 위에 온전히 뜬다. 마을·광장의 그림자는 그대로 둔다. */
const FLAT_SLOPE = 0.03;
const FULL_SLOPE = 0.07;
/** 걸을 수 있는 비탈보다 가파른 값은 절벽이나 턱을 밟은 것이다. */
const MAX_SLOPE = 0.7;
/** 기울기가 바뀔 때 따라가는 빠르기(1/초). 약 0.2초 만에 눕는다. */
const FOLLOW_RATE = 14;
/** 이보다 멀리 옮겨 가면 걸어간 것이 아니므로 기다리지 않고 바로 맞춘다. */
const JUMP_DISTANCE = 3;
const RESAMPLE_DISTANCE = 0.04;

export interface ContactTilt {
  /** 그림자에 넘길 기울기: +x, +z로 1m 갈 때 땅이 오르는 높이. */
  slopeX: number;
  slopeZ: number;
  targetX: number;
  targetZ: number;
  sampledX: number;
  sampledZ: number;
  sampledY: number;
}

export function createContactTilt(): ContactTilt {
  return { slopeX: 0, slopeZ: 0, targetX: 0, targetZ: 0, sampledX: Number.NaN, sampledZ: Number.NaN, sampledY: Number.NaN };
}

/**
 * 양쪽 기울기를 완만한 쪽에 무게를 두고 섞는다(조화 평균). 비슷하면 가운데 값이고, 한쪽이 상판 끝이나
 * 턱에서 뚝 떨어지면 발을 디딘 쪽을 따른다. 마루나 골처럼 서로 반대로 기울면 눕히지 않는다.
 */
function blendSlopes(back: number, ahead: number): number {
  const product = back * ahead;
  return product <= 0 ? 0 : (2 * product) / (back + ahead);
}

/** (x, z) 바로 아래 땅의 기울기를 부드럽게 따라간다. `groundY`는 그 자리의 땅 높이다. */
export function updateContactTilt(
  tilt: ContactTilt,
  heightAt: (x: number, z: number) => number,
  x: number,
  z: number,
  groundY: number,
  dt: number,
): void {
  const moved = Math.hypot(x - tilt.sampledX, z - tilt.sampledZ);
  const snap = !(moved < JUMP_DISTANCE);
  // 서 있는 몽글은 땅 높이가 그대로인 동안 다시 재지 않는다.
  if (snap || moved > RESAMPLE_DISTANCE || groundY !== tilt.sampledY) {
    const slopeX = blendSlopes((groundY - heightAt(x - REACH, z)) / REACH, (heightAt(x + REACH, z) - groundY) / REACH);
    const slopeZ = blendSlopes((groundY - heightAt(x, z - REACH)) / REACH, (heightAt(x, z + REACH) - groundY) / REACH);
    const steepness = Math.hypot(slopeX, slopeZ);
    const t = Math.max(0, Math.min(1, (steepness - FLAT_SLOPE) / (FULL_SLOPE - FLAT_SLOPE)));
    const keep = t * t * (3 - 2 * t) * Math.min(1, MAX_SLOPE / Math.max(steepness, MAX_SLOPE));
    tilt.targetX = slopeX * keep;
    tilt.targetZ = slopeZ * keep;
    tilt.sampledX = x;
    tilt.sampledZ = z;
    tilt.sampledY = groundY;
  }
  const follow = snap ? 1 : 1 - Math.exp(-FOLLOW_RATE * dt);
  tilt.slopeX += (tilt.targetX - tilt.slopeX) * follow;
  tilt.slopeZ += (tilt.targetZ - tilt.slopeZ) * follow;
  if (Math.abs(tilt.targetX - tilt.slopeX) + Math.abs(tilt.targetZ - tilt.slopeZ) < 1e-4) {
    tilt.slopeX = tilt.targetX;
    tilt.slopeZ = tilt.targetZ;
  }
}
