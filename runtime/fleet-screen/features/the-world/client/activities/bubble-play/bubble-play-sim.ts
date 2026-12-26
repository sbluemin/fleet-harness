export const MAX_BUBBLES = 18;
export const BUBBLES_PER_PUFF = 7;

export interface BubbleSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  age: number;
  maxAge: number;
  wobblePhase: number;
  wobbleAmp: number;
  hueSeed: number;
  targetHeightAboveGround: number;
}

export interface BubblePopEvent {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly byChaser: boolean;
  readonly chaserIndex: number;
}

export interface ChaserPosition {
  readonly x: number;
  readonly z: number;
}

export function createBubblePool(): BubbleSlot[] {
  const pool: BubbleSlot[] = [];
  for (let i = 0; i < MAX_BUBBLES; i += 1) {
    pool.push({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      radius: 0.24,
      age: 0,
      maxAge: 9,
      wobblePhase: 0,
      wobbleAmp: 0.3,
      hueSeed: 0,
      targetHeightAboveGround: 1.5,
    });
  }
  return pool;
}

/**
 * 플레이어 앞쪽 방향으로 비눗방울 묶음(`BUBBLES_PER_PUFF`)을 풀에 스폰한다(0-GC).
 * 풀이 꽉 찬 경우 가장 오래된 슬롯부터 재사용한다.
 */
export function spawnBubblePuff(
  pool: BubbleSlot[],
  originX: number,
  originY: number,
  originZ: number,
  facingYaw: number,
  rand: () => number = Math.random,
): number {
  const fwdX = Math.sin(facingYaw);
  const fwdZ = Math.cos(facingYaw);
  const rightX = Math.cos(facingYaw);
  const rightZ = -Math.sin(facingYaw);

  let spawned = 0;
  for (let n = 0; n < BUBBLES_PER_PUFF; n += 1) {
    let slotIdx = -1;
    let oldestAge = -1;
    for (let i = 0; i < pool.length; i += 1) {
      const slot = pool[i]!;
      if (!slot.active) {
        slotIdx = i;
        break;
      }
      if (slot.age > oldestAge) {
        oldestAge = slot.age;
        slotIdx = i;
      }
    }
    if (slotIdx < 0) continue;

    const slot = pool[slotIdx]!;
    const spread = (rand() - 0.5) * 2.2;
    const forwardSpeed = 1.65 + rand() * 1.45;
    const lateralSpeed = (rand() - 0.5) * 1.9;

    slot.active = true;
    slot.x = originX + fwdX * (1.05 + rand() * 0.65) + rightX * spread * 0.5;
    slot.y = originY + 1.15 + rand() * 0.35;
    slot.z = originZ + fwdZ * (1.05 + rand() * 0.65) + rightZ * spread * 0.5;
    slot.vx = fwdX * forwardSpeed + rightX * lateralSpeed;
    slot.vy = 0.22 + rand() * 0.2;
    slot.vz = fwdZ * forwardSpeed + rightZ * lateralSpeed;
    slot.radius = 0.26 + rand() * 0.16;
    slot.age = 0;
    slot.maxAge = 8.4 + rand() * 3.8;
    slot.wobblePhase = rand() * Math.PI * 2;
    slot.wobbleAmp = 0.3 + rand() * 0.24;
    slot.hueSeed = rand();
    // 몽글이 쫓아와 톡 터뜨리기 좋은 눈높이(지면 위 1.05..2.05m)에 머물도록 부력을 조절한다.
    slot.targetHeightAboveGround = 1.05 + rand() * 1.0;
    spawned += 1;
  }
  return spawned;
}

/**
 * 비눗방울 풀을 `dt`만큼 시뮬레이션하고, 수명 만료 또는 쫓아온 몽글 접촉으로 터진 이벤트를 `popsOut`에 기록한다.
 */
export function stepBubblePool(
  pool: BubbleSlot[],
  dt: number,
  elapsed: number,
  getGroundHeight: (x: number, z: number) => number,
  chasers: readonly ChaserPosition[],
  popsOut: BubblePopEvent[],
): number {
  popsOut.length = 0;
  let activeCount = 0;
  const breezeX = Math.sin(elapsed * 0.35) * 0.28 + 0.16;
  const breezeZ = Math.cos(elapsed * 0.27) * 0.24 - 0.1;

  for (let i = 0; i < pool.length; i += 1) {
    const slot = pool[i]!;
    if (!slot.active) continue;

    slot.age += dt;
    if (slot.age >= slot.maxAge) {
      slot.active = false;
      popsOut.push({ x: slot.x, y: slot.y, z: slot.z, byChaser: false, chaserIndex: -1 });
      continue;
    }

    // 공기 저항으로 초기 분출 속도가 부드럽게 감속하고 산들바람을 탄다.
    const drag = Math.exp(-1.15 * dt);
    slot.vx = slot.vx * drag + breezeX * (1 - drag);
    slot.vz = slot.vz * drag + breezeZ * (1 - drag);

    const wobble = Math.sin(elapsed * 2.4 + slot.wobblePhase) * slot.wobbleAmp;
    slot.x += (slot.vx + wobble * 0.45) * dt;
    slot.z += (slot.vz + Math.cos(elapsed * 2.0 + slot.wobblePhase) * slot.wobbleAmp * 0.45) * dt;

    const groundY = getGroundHeight(slot.x, slot.z);
    const desiredY = groundY + slot.targetHeightAboveGround + Math.sin(elapsed * 1.8 + slot.wobblePhase) * 0.25;
    const heightError = desiredY - slot.y;
    slot.vy = slot.vy * Math.exp(-2.1 * dt) + heightError * 0.9 * dt;
    slot.y = Math.max(groundY + 0.45, slot.y + slot.vy * dt);

    // 쫓아온 쉬는 몽글이 방울 바로 아래(1.15m 이내)에 닿으면 톡! 터진다.
    // 최소 1.55초 동안은 마당 위로 충분히 퍼져 날아올라 추격 장면을 만든다.
    let caughtBy = -1;
    if (slot.age > 1.55 && slot.y - groundY <= 3.1) {
      for (let c = 0; c < chasers.length; c += 1) {
        const ch = chasers[c]!;
        const dx = ch.x - slot.x;
        const dz = ch.z - slot.z;
        if (dx * dx + dz * dz <= 1.15 * 1.15) {
          caughtBy = c;
          break;
        }
      }
    }

    if (caughtBy >= 0) {
      slot.active = false;
      popsOut.push({ x: slot.x, y: slot.y, z: slot.z, byChaser: true, chaserIndex: caughtBy });
      continue;
    }

    activeCount += 1;
  }

  return activeCount;
}

/**
 * 주어진 위치 `(x, z)`에서 가장 가까운 활성 비눗방울 인덱스를 반환한다.
 * 여러 몽글이 같은 방울에만 몰리지 않도록 이미 선택된 인덱스(`excludedIndex`)를 피한다.
 */
export function pickNearestBubbleIndex(
  pool: readonly BubbleSlot[],
  x: number,
  z: number,
  excludedIndex = -1,
): number {
  let bestIdx = -1;
  let bestDistSq = Infinity;
  let fallbackIdx = -1;
  let fallbackDistSq = Infinity;

  for (let i = 0; i < pool.length; i += 1) {
    const slot = pool[i]!;
    if (!slot.active) continue;
    const dx = slot.x - x;
    const dz = slot.z - z;
    const distSq = dx * dx + dz * dz;
    if (i === excludedIndex) {
      if (distSq < fallbackDistSq) {
        fallbackDistSq = distSq;
        fallbackIdx = i;
      }
      continue;
    }
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIdx = i;
    }
  }
  return bestIdx >= 0 ? bestIdx : fallbackIdx;
}
