import {
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  GLSL3,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  ShaderMaterial,
  TorusGeometry,
  Vector3,
} from "three";

import type { ConsoleLocale } from "@fleet-console/i18n";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../engine/meadow-shaders.js";
import { onWorldExitToConsole } from "../../world-store.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
  WorldMonggleLease,
} from "../activity-contract.js";
import {
  BUBBLE_ARRIVAL_LOCAL_POINTS,
  BUBBLE_CHASE_LINES_EN,
  BUBBLE_CHASE_LINES_KO,
  BUBBLE_PLAY_LOCAL_X,
  BUBBLE_PLAY_LOCAL_Z,
  BUBBLE_PLAY_REGION_ID,
  BUBBLE_POP_LINES_EN,
  BUBBLE_POP_LINES_KO,
  BUBBLE_STAND_LOCAL_X,
  BUBBLE_STAND_LOCAL_Z,
} from "./bubble-play-copy.js";
import {
  createBubblePool,
  MAX_BUBBLES,
  pickNearestBubbleIndex,
  spawnBubblePuff,
  stepBubblePool,
  type BubblePopEvent,
  type ChaserPosition,
} from "./bubble-play-sim.js";

export interface BubbleChaseStatusSnapshot {
  readonly activeBubbles: number;
  readonly chasingCount: number;
  readonly poppedByMonggle: number;
}

export interface BubbleBlowCommand {
  readonly locale?: ConsoleLocale | undefined;
  readonly onStatus?: ((status: BubbleChaseStatusSnapshot) => void) | undefined;
  readonly onPoppedByMonggle?: ((totalCaughtInSession: number) => void) | undefined;
}

interface BorrowedChaser {
  readonly actorId: string;
  readonly lease: WorldMonggleLease;
  x: number;
  z: number;
  targetBubbleIdx: number;
  emoteCooldown: number;
  speakCooldown: number;
}

const MAX_CHASERS = 3;
const NEARBY_MONGGLE_RANGE = 46;
const RELEASE_IDLE_DELAY_SEC = 2.6;

/**
 * 저비용 1-드로우콜 비눗방울 셰이더(GLSL3).
 * transmission·envMap·그림자 패스를 쓰지 않고 프레넬 무지개 테두리 + 반사광만 계산해
 * 반투명 효과 비용을 최소화한다.
 */
const BUBBLE_VERT = /* glsl */ `
uniform float uTime;
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vTint;

void main() {
  #ifdef USE_INSTANCING_COLOR
    vTint = instanceColor;
  #else
    vTint = vec3(0.5, 0.8, 1.0);
  #endif
  float wobble = 1.0 + 0.045 * sin(uTime * 3.8 + position.y * 4.0 + vTint.r * 12.0);
  vec3 pos = position * wobble;
  vec4 worldPos = modelMatrix * instanceMatrix * vec4(pos, 1.0);
  vec4 mvPos = viewMatrix * worldPos;
  mat3 normalMat = mat3(viewMatrix * modelMatrix * instanceMatrix);
  vNormalView = normalize(normalMat * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const BUBBLE_FRAG = /* glsl */ `
uniform float uTime;
uniform float uNight;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vTint;
out vec4 fragColor;

void main() {
  vec3 N = normalize(vNormalView);
  vec3 V = normalize(vViewDir);
  float ndv = clamp(abs(dot(N, V)), 0.0, 1.0);
  float fresnel = pow(1.0 - ndv, 2.25);

  // 선형 색 공간(linearToOutputTexel 적용 전)에서 선명한 무지개 비누막 간섭색 계산
  float phase = fresnel * 5.8 + vTint.r * 6.2831 + uTime * 0.85;
  vec3 irid = 0.08 + 0.50 * (0.5 + 0.5 * cos(phase + vec3(0.0, 2.094, 4.188)));
  irid = mix(irid, vec3(0.18, 0.52, 0.72), 0.16);

  // 상단 햇빛/달빛 반사점 두 개 + 또렷한 무지개 테두리
  vec3 L1 = normalize(vec3(0.45, 0.78, 0.42));
  vec3 H1 = normalize(L1 + V);
  float spec1 = pow(max(dot(N, H1), 0.0), 32.0);
  vec3 L2 = normalize(vec3(-0.55, -0.35, 0.75));
  vec3 H2 = normalize(L2 + V);
  float spec2 = pow(max(dot(N, H2), 0.0), 14.0) * 0.38;

  vec3 nightLift = mix(vec3(1.0), vec3(0.86, 0.94, 1.12), uNight);
  vec3 col = irid * nightLift + vec3(1.0) * (spec1 * 1.15 + spec2 * 0.65);
  float alpha = clamp(0.16 + fresnel * 0.78 + spec1 * 0.90, 0.0, 0.95);

  fragColor = vec4(col, alpha);
  ${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export function createBubblePlayStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const placement = ctx.getRegionPlacement(BUBBLE_PLAY_REGION_ID);
  const spotX = placement.x + BUBBLE_PLAY_LOCAL_X;
  const spotZ = placement.z + BUBBLE_PLAY_LOCAL_Z;
  const standX = placement.x + BUBBLE_STAND_LOCAL_X;
  const standZ = placement.z + BUBBLE_STAND_LOCAL_Z;
  const standY = ctx.getGroundHeight(standX, standZ);

  const root = new Group();
  root.name = "activity-bubble-play";

  // 1. 해바라기 농장 비눗방울 의자·용액 병·황금 막대 소품 (저폴리, 거리 컬링)
  const standGroup = new Group();
  standGroup.position.set(standX, standY, standZ);
  standGroup.visible = false;

  const stoolTopGeo = new CylinderGeometry(0.46, 0.44, 0.1, 12);
  const stoolLegGeo = new CylinderGeometry(0.055, 0.045, 0.66, 6);
  const jarBodyGeo = new CylinderGeometry(0.19, 0.22, 0.36, 10);
  const jarRimGeo = new TorusGeometry(0.17, 0.032, 6, 12);
  const wandStickGeo = new CylinderGeometry(0.018, 0.018, 0.42, 6);
  const wandRingGeo = new TorusGeometry(0.105, 0.02, 6, 14);

  const woodMat = new MeshStandardMaterial({ color: 0xb97a45, roughness: 0.82, metalness: 0.04 });
  const timberMat = new MeshStandardMaterial({ color: 0x7c4a28, roughness: 0.86, metalness: 0.04 });
  const jarMat = new MeshStandardMaterial({ color: 0x4ca9b8, roughness: 0.32, metalness: 0.08 });
  const goldMat = new MeshStandardMaterial({ color: 0xf4c44e, roughness: 0.34, metalness: 0.45 });

  const stoolTop = new Mesh(stoolTopGeo, woodMat);
  stoolTop.position.set(0, 0.65, 0);
  stoolTop.receiveShadow = true;
  standGroup.add(stoolTop);

  for (let i = 0; i < 3; i += 1) {
    const angle = (i * Math.PI * 2) / 3 + 0.3;
    const leg = new Mesh(stoolLegGeo, timberMat);
    leg.position.set(Math.cos(angle) * 0.28, 0.33, Math.sin(angle) * 0.28);
    leg.rotation.set(Math.sin(angle) * 0.12, 0, -Math.cos(angle) * 0.12);
    standGroup.add(leg);
  }

  const jar = new Mesh(jarBodyGeo, jarMat);
  jar.position.set(-0.08, 0.88, 0.04);
  standGroup.add(jar);

  const jarRim = new Mesh(jarRimGeo, goldMat);
  jarRim.position.set(-0.08, 1.06, 0.04);
  jarRim.rotation.x = Math.PI / 2;
  standGroup.add(jarRim);

  const wandGroup = new Group();
  wandGroup.position.set(0.05, 1.08, 0.02);
  wandGroup.rotation.z = -0.36;
  const wandStick = new Mesh(wandStickGeo, goldMat);
  wandStick.position.set(0, 0.12, 0);
  const wandRing = new Mesh(wandRingGeo, goldMat);
  wandRing.position.set(0, 0.42, 0);
  wandGroup.add(wandStick, wandRing);
  standGroup.add(wandGroup);
  root.add(standGroup);

  // 2. 단일 InstancedMesh 비눗방울 풀 (최대 18개 → 1 draw call, 비활성 시 0 draw call)
  const bubbleGeo = new IcosahedronGeometry(1, 2);
  const uTime = { value: 0 };
  const uNight = { value: 0 };
  const bubbleMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: { uTime, uNight },
    vertexShader: BUBBLE_VERT,
    fragmentShader: BUBBLE_FRAG,
  });
  const bubbleMesh = new InstancedMesh(bubbleGeo, bubbleMat, MAX_BUBBLES);
  bubbleMesh.instanceMatrix.setUsage(DynamicDrawUsage);
  bubbleMesh.frustumCulled = false;
  bubbleMesh.castShadow = false;
  bubbleMesh.receiveShadow = false;
  bubbleMesh.visible = false;
  root.add(bubbleMesh);

  // 0-GC 작업용 버퍼
  const pool = createBubblePool();
  const popsBuffer: BubblePopEvent[] = [];
  const chaserPosBuffer: ChaserPosition[] = [];
  const dummyMatrix = new Matrix4();
  const dummyPos = new Vector3();
  const dummyQuat = new Quaternion();
  const dummyScale = new Vector3();
  const dummyColor = new Color(0.5, 0.7, 1.0);

  // instanceColor 속성을 최초 생성 시 할당해 첫 비눗방울 분출 시 셰이더 재컴파일 스톨을 막는다.
  for (let i = 0; i < MAX_BUBBLES; i += 1) {
    bubbleMesh.setColorAt(i, dummyColor);
  }
  if (bubbleMesh.instanceColor) {
    bubbleMesh.instanceColor.needsUpdate = true;
  }

  const chasers: BorrowedChaser[] = [];
  let standVisible = false;
  let idleSinceLastBubble = 0;
  let steerAccumulator = 0;
  let sessionPoppedByMonggle = 0;
  let activeLocale: ConsoleLocale | undefined;
  let statusListener: ((status: BubbleChaseStatusSnapshot) => void) | null = null;
  let poppedListener: ((totalCaughtInSession: number) => void) | null = null;
  let latestPlayerX = spotX;
  let latestPlayerY = standY;
  let latestPlayerZ = spotZ;
  let latestPlayerYaw = 0;
  let lineCounter = 0;

  function clearTransientBubblesAndChasers(): void {
    for (let i = 0; i < pool.length; i += 1) {
      pool[i]!.active = false;
    }
    bubbleMesh.count = 0;
    bubbleMesh.visible = false;
    idleSinceLastBubble = 0;
    steerAccumulator = 0;
    sessionPoppedByMonggle = 0;
    releaseAllChasers();
    emitStatus(0);
  }

  const unsubWorldExit = onWorldExitToConsole(() => {
    statusListener = null;
    poppedListener = null;
    clearTransientBubblesAndChasers();
  });

  function emitStatus(activeBubbles: number): void {
    statusListener?.({
      activeBubbles,
      chasingCount: chasers.length,
      poppedByMonggle: sessionPoppedByMonggle,
    });
  }

  function removeChaser(actorId: string): void {
    const idx = chasers.findIndex((c) => c.actorId === actorId);
    if (idx >= 0) {
      chasers.splice(idx, 1);
    }
  }

  function releaseAllChasers(): void {
    for (let i = 0; i < chasers.length; i += 1) {
      const chaser = chasers[i]!;
      if (chaser.lease.active) {
        chaser.lease.release();
      }
    }
    chasers.length = 0;
    ctx.releaseAllBorrowedMonggles();
  }

  function pickChaseLine(): string {
    const lines = (activeLocale ?? ctx.getLocale()) === "en" ? BUBBLE_CHASE_LINES_EN : BUBBLE_CHASE_LINES_KO;
    return lines[lineCounter++ % lines.length]!;
  }

  function pickPopLine(): string {
    const lines = (activeLocale ?? ctx.getLocale()) === "en" ? BUBBLE_POP_LINES_EN : BUBBLE_POP_LINES_KO;
    return lines[lineCounter++ % lines.length]!;
  }

  /**
   * 쉬는 몽글만 골라 최대 3명까지 대여한다.
   * 1) 농장 근처(46m 이내, 동행 중인 쉬는 몽글 포함)의 쉬는 몽글을 먼저 부른다.
   * 2) 근처에 2명 미만이면 먼 곳의 쉬는 몽글(비동행)을 1~2명 보충하되,
   *    틀의 `placeAt`으로 헛간·사일로 뒤편 농장 길(플레이어 눈앞 6m 밖)에 두고 달려오게 한다.
   */
  function recruitRestingChasers(originX: number, originZ: number): void {
    if (chasers.length >= MAX_CHASERS) return;
    const alreadyBorrowed = new Set(chasers.map((c) => c.actorId));

    // 1단계: 근처 쉬는 몽글 우선 (동행 중인 쉬는 몽글도 자연스럽게 반응하도록 포함)
    const nearby = ctx.getRestingMonggles({
      nearX: originX,
      nearZ: originZ,
      maxDistance: NEARBY_MONGGLE_RANGE,
      includeCompanions: true,
      includeLeased: false,
    });
    for (let i = 0; i < nearby.length && chasers.length < MAX_CHASERS; i += 1) {
      const snap = nearby[i]!;
      if (alreadyBorrowed.has(snap.id)) continue;
      const lease = ctx.borrowMonggle(snap.id, {
        includeCompanions: true,
        onRevoked: (id) => {
          removeChaser(id);
          emitStatus(countActiveBubbles());
        },
      });
      if (!lease) continue;
      alreadyBorrowed.add(snap.id);
      const pos = lease.getPosition() ?? { x: snap.x, z: snap.z };
      const chaser: BorrowedChaser = {
        actorId: snap.id,
        lease,
        x: pos.x,
        z: pos.z,
        targetBubbleIdx: -1,
        emoteCooldown: 0,
        speakCooldown: 1.5,
      };
      lease.emote("cheer");
      lease.speak(pickChaseLine(), 2.4);
      chasers.push(chaser);
    }

    // 2단계: 근처에 충분한 쉬는 몽글이 없으면 최대 2명까지 농장 헛간 뒤편 길에서 달려오게 한다.
    const desiredMin = Math.min(2, MAX_CHASERS);
    if (chasers.length >= desiredMin) return;

    const allResting = ctx.getRestingMonggles({
      nearX: originX,
      nearZ: originZ,
      includeCompanions: false,
      includeLeased: false,
    });
    let arrivalIdx = 0;
    for (let i = 0; i < allResting.length && chasers.length < desiredMin; i += 1) {
      const snap = allResting[i]!;
      if (alreadyBorrowed.has(snap.id)) continue;
      const lease = ctx.borrowMonggle(snap.id, {
        includeCompanions: false,
        onRevoked: (id) => {
          removeChaser(id);
          emitStatus(countActiveBubbles());
        },
      });
      if (!lease) continue;
      alreadyBorrowed.add(snap.id);

      const distFromOrigin = Math.hypot(snap.x - originX, snap.z - originZ);
      if (distFromOrigin > NEARBY_MONGGLE_RANGE) {
        let placed = false;
        for (let attempt = 0; attempt < BUBBLE_ARRIVAL_LOCAL_POINTS.length; attempt += 1) {
          const pt = BUBBLE_ARRIVAL_LOCAL_POINTS[(arrivalIdx + attempt) % BUBBLE_ARRIVAL_LOCAL_POINTS.length]!;
          const entryX = placement.x + pt.x;
          const entryZ = placement.z + pt.z;
          if (lease.placeAt(entryX, entryZ, { faceX: originX, faceZ: originZ })) {
            placed = true;
            break;
          }
        }
        arrivalIdx += 1;
        if (!placed) {
          // 배치 실패 시 대여를 즉시 반납해 먼 광장에서 발이 묶이지 않게 한다.
          lease.release();
          continue;
        }
      }

      const pos = lease.getPosition() ?? { x: snap.x, z: snap.z };
      const chaser: BorrowedChaser = {
        actorId: snap.id,
        lease,
        x: pos.x,
        z: pos.z,
        targetBubbleIdx: -1,
        emoteCooldown: 0.4,
        speakCooldown: 2.0,
      };
      lease.emote("cheer");
      lease.speak(pickChaseLine(), 2.6);
      chasers.push(chaser);
    }
  }

  function countActiveBubbles(): number {
    let count = 0;
    for (let i = 0; i < pool.length; i += 1) {
      if (pool[i]!.active) count += 1;
    }
    return count;
  }

  function syncChaserPositions(): void {
    for (let i = chasers.length - 1; i >= 0; i -= 1) {
      const chaser = chasers[i]!;
      if (!chaser.lease.active) {
        chasers.splice(i, 1);
        continue;
      }
      const pos = chaser.lease.getPosition();
      if (pos) {
        chaser.x = pos.x;
        chaser.z = pos.z;
      }
    }
  }

  function steerChasersTowardBubbles(): void {
    let claimedIdx = -1;
    for (let i = 0; i < chasers.length; i += 1) {
      const chaser = chasers[i]!;
      if (!chaser.lease.active) continue;
      const bubbleIdx = pickNearestBubbleIndex(pool, chaser.x, chaser.z, claimedIdx);
      if (bubbleIdx < 0) continue;
      chaser.targetBubbleIdx = bubbleIdx;
      claimedIdx = bubbleIdx;
      const target = pool[bubbleIdx]!;
      const resolved = ctx.resolveMovement(chaser.x, chaser.z, target.x, target.z, 0.55);
      chaser.lease.moveTo(resolved.x, resolved.z, { faceX: target.x, faceZ: target.z });
    }
  }

  function handleBlow(cmd: BubbleBlowCommand): void {
    if (cmd.locale) activeLocale = cmd.locale;
    if (cmd.onStatus) statusListener = cmd.onStatus;
    if (cmd.onPoppedByMonggle) poppedListener = cmd.onPoppedByMonggle;

    const nearSpot = Math.hypot(latestPlayerX - spotX, latestPlayerZ - spotZ) <= 12;
    const originX = nearSpot ? latestPlayerX : spotX;
    const originZ = nearSpot ? latestPlayerZ : spotZ;
    const originY = nearSpot ? latestPlayerY : ctx.getGroundHeight(originX, originZ);

    spawnBubblePuff(pool, originX, originY, originZ, latestPlayerYaw);
    idleSinceLastBubble = 0;
    ctx.playSfx("sparkle");
    ctx.spawnBurst(originX, originY + 1.2, originZ, 0xb8f3ff, 7);

    recruitRestingChasers(originX, originZ);
    steerChasersTowardBubbles();
    emitStatus(countActiveBubbles());
  }

  return {
    root,
    update(frame: WorldActivityEngineFrame) {
      latestPlayerX = frame.playerX;
      latestPlayerY = frame.playerY;
      latestPlayerZ = frame.playerZ;
      latestPlayerYaw = frame.playerYaw;

      const camDist = Math.hypot(frame.cameraX - spotX, frame.cameraZ - spotZ);
      const cullLimit = standVisible ? 105 : 85;
      const nextStandVisible = camDist <= cullLimit;
      if (nextStandVisible !== standVisible) {
        standVisible = nextStandVisible;
        standGroup.visible = standVisible;
      }

      if (!standVisible) {
        if (bubbleMesh.visible || chasers.length > 0 || countActiveBubbles() > 0) {
          clearTransientBubblesAndChasers();
        }
        return;
      }

      const dt = Math.min(0.08, Math.max(0, frame.dt));
      if (!ctx.isReducedMotion()) {
        uTime.value = frame.elapsed;
      }
      uNight.value = frame.night;

      // 비활성 상태일 때는 0 draw call + 최소 비용 조기 복귀
      let anyActive = false;
      for (let i = 0; i < pool.length; i += 1) {
        if (pool[i]!.active) {
          anyActive = true;
          break;
        }
      }

      if (!anyActive) {
        bubbleMesh.visible = false;
        if (chasers.length > 0) {
          idleSinceLastBubble += dt;
          if (idleSinceLastBubble >= RELEASE_IDLE_DELAY_SEC) {
            releaseAllChasers();
            emitStatus(0);
          }
        }
        return;
      }

      idleSinceLastBubble = 0;
      syncChaserPositions();

      chaserPosBuffer.length = chasers.length;
      for (let i = 0; i < chasers.length; i += 1) {
        const ch = chasers[i]!;
        ch.emoteCooldown = Math.max(0, ch.emoteCooldown - dt);
        ch.speakCooldown = Math.max(0, ch.speakCooldown - dt);
        chaserPosBuffer[i] = { x: ch.x, z: ch.z };
      }

      const activeCount = stepBubblePool(
        pool,
        dt,
        frame.elapsed,
        ctx.getGroundHeight,
        chaserPosBuffer,
        popsBuffer,
      );

      for (let p = 0; p < popsBuffer.length; p += 1) {
        const pop = popsBuffer[p]!;
        ctx.playSfx("pop");
        ctx.spawnBurst(pop.x, pop.y, pop.z, pop.byChaser ? 0xfde68a : 0xcbf6ff, pop.byChaser ? 8 : 4);
        if (pop.byChaser) {
          sessionPoppedByMonggle += 1;
          const ch = chasers[pop.chaserIndex];
          if (ch && ch.lease.active) {
            if (ch.emoteCooldown <= 0) {
              ch.lease.emote("cheer");
              ch.emoteCooldown = 1.6;
            }
            if (ch.speakCooldown <= 0) {
              ch.lease.speak(pickPopLine(), 2.0);
              ch.speakCooldown = 3.2;
            }
          }
          poppedListener?.(sessionPoppedByMonggle);
          emitStatus(activeCount);
        }
      }

      // 0.25초마다 쉬는 몽글들의 추격 목표를 갱신한다.
      steerAccumulator += dt;
      if (steerAccumulator >= 0.25 && chasers.length > 0) {
        steerAccumulator = 0;
        steerChasersTowardBubbles();
      }

      // 단일 InstancedMesh 버퍼 업데이트 (활성 방울만 앞쪽 슬롯에 패킹)
      let instanceIdx = 0;
      for (let i = 0; i < pool.length; i += 1) {
        const slot = pool[i]!;
        if (!slot.active) continue;
        const growIn = Math.min(1, slot.age / 0.16);
        const radius = slot.radius * (0.55 + 0.45 * growIn);
        dummyPos.set(slot.x, slot.y, slot.z);
        dummyScale.setScalar(radius);
        dummyMatrix.compose(dummyPos, dummyQuat, dummyScale);
        bubbleMesh.setMatrixAt(instanceIdx, dummyMatrix);
        dummyColor.setRGB(slot.hueSeed, 0.7, 1.0);
        bubbleMesh.setColorAt(instanceIdx, dummyColor);
        instanceIdx += 1;
      }

      bubbleMesh.count = instanceIdx;
      bubbleMesh.visible = instanceIdx > 0;
      if (instanceIdx > 0) {
        bubbleMesh.instanceMatrix.needsUpdate = true;
        if (bubbleMesh.instanceColor) {
          bubbleMesh.instanceColor.needsUpdate = true;
        }
      }
    },
    onCommand(command, payload) {
      if (command === "blow") {
        handleBlow((payload as BubbleBlowCommand | undefined) ?? {});
      } else if (command === "detach-ui") {
        statusListener = null;
        poppedListener = null;
      } else if (command === "reset-session") {
        sessionPoppedByMonggle = 0;
      }
    },
    dispose() {
      unsubWorldExit();
      statusListener = null;
      poppedListener = null;
      clearTransientBubblesAndChasers();
      stoolTopGeo.dispose();
      stoolLegGeo.dispose();
      jarBodyGeo.dispose();
      jarRimGeo.dispose();
      wandStickGeo.dispose();
      wandRingGeo.dispose();
      woodMat.dispose();
      timberMat.dispose();
      jarMat.dispose();
      goldMat.dispose();
      bubbleGeo.dispose();
      bubbleMat.dispose();
    },
  };
}
