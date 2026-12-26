import {
  CircleGeometry,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  RingGeometry,
  SphereGeometry,
  TorusGeometry,
} from "three";

import type { WorldWeatherMode } from "../../../shared/world-types.js";
import {
  describeSnowmanShell,
  getScarfHex,
  getSnowmanRuntimeState,
  SNOWMAN_PLAZA_SPOT,
  stepSnowmanLifecycle,
  type ShellMeshKind,
  type SnowmanDecoration,
} from "./snowman-logic.js";

export interface SnowmanStageDeps {
  readonly getGroundHeight: (x: number, z: number) => number;
  readonly spawnBurst?: (x: number, y: number, z: number, colorHex: number, count?: number) => void;
  readonly spawnTrailSparkle?: (x: number, y: number, z: number, colorHex: number, scale?: number, star?: boolean) => void;
  readonly playSfx?: (kind: "select" | "chime" | "sparkle" | "pop" | "splash" | "echo" | "cheer") => void;
  readonly onMeltingStarted?: () => void;
  readonly onMeltingFinished?: () => void;
}

export interface SnowmanStageFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly weather: WorldWeatherMode;
  readonly playerX: number;
  readonly playerZ: number;
}

const SNOWMAN_NEARBY_TOAST_RADIUS = 18;

export interface SnowmanStageHandle {
  readonly group: Group;
  triggerBuildBurst(): void;
  triggerDecorSparkle(colorHex?: number): void;
  update(frame: SnowmanStageFrame): void;
  dispose(): void;
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = Math.max(0, Math.min(1, t));
  return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
}

/**
 * 광장 눈사람 3D 스테이지.
 * - 눈이 오지 않고 눈사람도 없을 때 `group.visible = false` (draw call 0).
 * - 눈 오는 날 만들기 전: 아담한 눈더미 + 서리 링.
 * - 만들기·꾸미기 후: 목도리·모자·코·팔 + 항구 조개(`shell:*`) 3D 장식이 즉시 반영.
 * - 날이 개면 14초간 부드럽게 찌그러지며 물웅덩이로 녹아 사라진다.
 */
export function createSnowmanStage(deps: SnowmanStageDeps): SnowmanStageHandle {
  const group = new Group();
  group.name = "activity-plaza-snowman";
  group.visible = false;

  const baseX = SNOWMAN_PLAZA_SPOT.x;
  const baseZ = SNOWMAN_PLAZA_SPOT.z;
  const baseY = deps.getGroundHeight(baseX, baseZ);
  group.position.set(baseX, baseY, baseZ);
  group.rotation.y = SNOWMAN_PLAZA_SPOT.yaw;

  // ── 공유 지오메트리 & 머티리얼 (dispose에서 일괄 해제) ──
  const geos: Array<{ dispose(): void }> = [];
  const mats: Array<{ dispose(): void }> = [];
  const trackGeo = <T extends { dispose(): void }>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends { dispose(): void }>(m: T): T => {
    mats.push(m);
    return m;
  };

  const matSnow = trackMat(new MeshStandardMaterial({ color: 0xf7fbff, roughness: 0.78, metalness: 0.02 }));
  const matCoal = trackMat(new MeshStandardMaterial({ color: 0x242830, roughness: 0.65 }));
  const matCarrot = trackMat(new MeshStandardMaterial({ color: 0xf07829, roughness: 0.55 }));
  const matPinecone = trackMat(new MeshStandardMaterial({ color: 0x6e4728, roughness: 0.85 }));
  const matButtonNose = trackMat(new MeshStandardMaterial({ color: 0xe6a639, roughness: 0.35, metalness: 0.25 }));
  const matTwig = trackMat(new MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.88 }));
  const matScarf = trackMat(new MeshStandardMaterial({ color: 0xd63a4a, roughness: 0.72 }));
  const matTopHat = trackMat(new MeshStandardMaterial({ color: 0x202630, roughness: 0.68 }));
  const matBucketHat = trackMat(new MeshStandardMaterial({ color: 0x3b6a9c, roughness: 0.72 }));
  const matWhiteTrim = trackMat(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.78 }));
  const matFrostRing = trackMat(
    new MeshBasicMaterial({ color: 0xd9f0ff, transparent: true, opacity: 0.52, depthWrite: false }),
  );
  const matPuddle = trackMat(
    new MeshStandardMaterial({
      color: 0x7ec8f0,
      roughness: 0.14,
      metalness: 0.25,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    }),
  );

  const matShellButtons = trackMat(new MeshStandardMaterial({ color: 0xf6c3b6, roughness: 0.28, metalness: 0.18, emissive: 0x33221c, emissiveIntensity: 0.18 }));
  const matShellBrooch = trackMat(new MeshStandardMaterial({ color: 0xffe08a, roughness: 0.22, metalness: 0.24, emissive: 0x332914, emissiveIntensity: 0.24 }));
  const matShellCheeks = trackMat(new MeshStandardMaterial({ color: 0xf9a8c4, roughness: 0.30, metalness: 0.16, emissive: 0x331822, emissiveIntensity: 0.18 }));

  // ── 1. 미완성 눈더미 (눈 오는 날 만들기 전) ──
  const moundGroup = new Group();
  const moundMain = new Mesh(trackGeo(new SphereGeometry(0.62, 14, 10)), matSnow);
  moundMain.scale.set(1.25, 0.42, 1.15);
  moundMain.position.set(0, 0.14, 0);
  moundMain.receiveShadow = true;
  const moundSide = new Mesh(trackGeo(new SphereGeometry(0.32, 12, 8)), matSnow);
  moundSide.scale.set(1.0, 0.78, 1.0);
  moundSide.position.set(0.46, 0.20, 0.24);
  moundSide.castShadow = true;
  const frostRing = new Mesh(trackGeo(new RingGeometry(0.88, 1.06, 28)).rotateX(-Math.PI / 2), matFrostRing);
  frostRing.position.y = 0.04;
  moundGroup.add(moundMain, moundSide, frostRing);
  group.add(moundGroup);

  // ── 2. 녹는 물웅덩이 ──
  const puddleMesh = new Mesh(trackGeo(new CircleGeometry(1.18, 28)).rotateX(-Math.PI / 2), matPuddle);
  puddleMesh.position.y = 0.035;
  puddleMesh.visible = false;
  group.add(puddleMesh);

  // ── 3. 완성 눈사람 본체 ──
  const snowmanRoot = new Group();
  snowmanRoot.visible = false;
  group.add(snowmanRoot);

  const bottomBall = new Mesh(trackGeo(new SphereGeometry(0.58, 18, 14)), matSnow);
  bottomBall.position.y = 0.48;
  bottomBall.castShadow = true;
  bottomBall.receiveShadow = true;
  snowmanRoot.add(bottomBall);

  const bellyGroup = new Group();
  bellyGroup.position.y = 1.12;
  snowmanRoot.add(bellyGroup);

  const bellyBall = new Mesh(trackGeo(new SphereGeometry(0.42, 16, 12)), matSnow);
  bellyBall.castShadow = true;
  bellyBall.receiveShadow = true;
  bellyGroup.add(bellyBall);

  // 기본 석탄 단추 3개 (조개 단추가 달리지 않았을 때 표시)
  const coalBtnGeo = trackGeo(new SphereGeometry(0.048, 8, 6));
  const coalButtonsGroup = new Group();
  for (const [y, z] of [[0.14, 0.39], [0.0, 0.415], [-0.14, 0.39]] as const) {
    const btn = new Mesh(coalBtnGeo, matCoal);
    btn.position.set(0, y, z);
    coalButtonsGroup.add(btn);
  }
  bellyGroup.add(coalButtonsGroup);

  // 팔 (나뭇가지 + 선택적 벙어리장갑)
  const twigGeo = trackGeo(new CylinderGeometry(0.022, 0.032, 0.66, 7));
  const forkGeo = trackGeo(new CylinderGeometry(0.014, 0.018, 0.22, 6));
  const mittenGeo = trackGeo(new SphereGeometry(0.095, 10, 8));

  const leftArm = new Group();
  leftArm.position.set(-0.37, 0.06, 0.04);
  leftArm.rotation.z = 0.92;
  const leftTwig = new Mesh(twigGeo, matTwig);
  leftTwig.position.y = 0.28;
  leftTwig.castShadow = true;
  const leftFork = new Mesh(forkGeo, matTwig);
  leftFork.position.set(-0.06, 0.48, 0);
  leftFork.rotation.z = 0.55;
  const leftMitten = new Mesh(mittenGeo, matScarf);
  leftMitten.position.set(0, 0.61, 0);
  leftMitten.scale.set(1.0, 1.25, 0.82);
  leftArm.add(leftTwig, leftFork, leftMitten);

  const rightArm = new Group();
  rightArm.position.set(0.37, 0.06, 0.04);
  rightArm.rotation.z = -0.92;
  const rightTwig = new Mesh(twigGeo, matTwig);
  rightTwig.position.y = 0.28;
  rightTwig.castShadow = true;
  const rightFork = new Mesh(forkGeo, matTwig);
  rightFork.position.set(0.06, 0.48, 0);
  rightFork.rotation.z = -0.55;
  const rightMitten = new Mesh(mittenGeo, matScarf);
  rightMitten.position.set(0, 0.61, 0);
  rightMitten.scale.set(1.0, 1.25, 0.82);
  rightArm.add(rightTwig, rightFork, rightMitten);
  bellyGroup.add(leftArm, rightArm);

  // 목도리
  const scarfGroup = new Group();
  scarfGroup.position.y = 0.36;
  const scarfRing = new Mesh(trackGeo(new TorusGeometry(0.28, 0.075, 10, 18)).rotateX(Math.PI / 2), matScarf);
  scarfRing.castShadow = true;
  const scarfTail = new Mesh(trackGeo(new CylinderGeometry(0.065, 0.082, 0.42, 8)), matScarf);
  scarfTail.position.set(0.18, -0.18, 0.22);
  scarfTail.rotation.set(0.22, 0, -0.28);
  scarfGroup.add(scarfRing, scarfTail);
  bellyGroup.add(scarfGroup);

  // ── 머리 그룹 ──
  const headGroup = new Group();
  headGroup.position.y = 1.66;
  snowmanRoot.add(headGroup);

  const headBall = new Mesh(trackGeo(new SphereGeometry(0.30, 16, 12)), matSnow);
  headBall.castShadow = true;
  headBall.receiveShadow = true;
  headGroup.add(headBall);

  // 눈 & 미소
  const eyeGeo = trackGeo(new SphereGeometry(0.036, 8, 6));
  const leftEye = new Mesh(eyeGeo, matCoal);
  leftEye.position.set(-0.105, 0.07, 0.265);
  const rightEye = new Mesh(eyeGeo, matCoal);
  rightEye.position.set(0.105, 0.07, 0.265);
  headGroup.add(leftEye, rightEye);

  const smileDotGeo = trackGeo(new SphereGeometry(0.02, 6, 5));
  for (let i = -2; i <= 2; i += 1) {
    const dot = new Mesh(smileDotGeo, matCoal);
    dot.position.set(i * 0.044, -0.075 + Math.abs(i) * 0.012, 0.275 - Math.abs(i) * 0.012);
    headGroup.add(dot);
  }

  // 코 3종 (당근 / 솔방울 / 단추)
  const noseCarrot = new Mesh(trackGeo(new ConeGeometry(0.048, 0.26, 9)).rotateX(Math.PI / 2), matCarrot);
  noseCarrot.position.set(0, 0.01, 0.36);
  const nosePinecone = new Mesh(trackGeo(new DodecahedronGeometry(0.072, 0)), matPinecone);
  nosePinecone.scale.set(0.85, 0.9, 1.25);
  nosePinecone.position.set(0, 0.005, 0.305);
  const noseButton = new Mesh(trackGeo(new CylinderGeometry(0.062, 0.062, 0.032, 12)).rotateX(Math.PI / 2), matButtonNose);
  noseButton.position.set(0, 0.01, 0.295);
  headGroup.add(noseCarrot, nosePinecone, noseButton);

  // 모자 3종 (방울 털모자 / 실크햇 / 버킷햇)
  const hatPivot = new Group();
  hatPivot.position.y = 0.24;
  headGroup.add(hatPivot);

  const beanieGroup = new Group();
  const beanieCuff = new Mesh(trackGeo(new TorusGeometry(0.24, 0.055, 10, 18)).rotateX(Math.PI / 2), matWhiteTrim);
  const beanieCrown = new Mesh(trackGeo(new ConeGeometry(0.25, 0.36, 14)), matScarf);
  beanieCrown.position.set(-0.02, 0.18, -0.02);
  beanieCrown.rotation.set(-0.12, 0, 0.14);
  const beaniePom = new Mesh(trackGeo(new SphereGeometry(0.085, 10, 8)), matWhiteTrim);
  beaniePom.position.set(-0.07, 0.36, -0.05);
  beanieGroup.add(beanieCuff, beanieCrown, beaniePom);

  const tophatGroup = new Group();
  const tophatBrim = new Mesh(trackGeo(new CylinderGeometry(0.36, 0.36, 0.04, 16)), matTopHat);
  tophatBrim.position.y = 0.02;
  const tophatCrown = new Mesh(trackGeo(new CylinderGeometry(0.22, 0.20, 0.32, 16)), matTopHat);
  tophatCrown.position.y = 0.19;
  const tophatBand = new Mesh(trackGeo(new CylinderGeometry(0.215, 0.215, 0.065, 16)), matScarf);
  tophatBand.position.y = 0.08;
  tophatGroup.add(tophatBrim, tophatCrown, tophatBand);
  tophatGroup.rotation.z = 0.06;

  const bucketGroup = new Group();
  const bucketBrim = new Mesh(trackGeo(new CylinderGeometry(0.26, 0.35, 0.09, 16)), matBucketHat);
  bucketBrim.position.y = 0.03;
  const bucketCrown = new Mesh(trackGeo(new CylinderGeometry(0.21, 0.24, 0.20, 16)), matBucketHat);
  bucketCrown.position.y = 0.15;
  const bucketRibbon = new Mesh(trackGeo(new CylinderGeometry(0.245, 0.245, 0.04, 16)), matScarf);
  bucketRibbon.position.y = 0.08;
  bucketGroup.add(bucketBrim, bucketCrown, bucketRibbon);
  bucketGroup.rotation.z = -0.05;

  hatPivot.add(beanieGroup, tophatGroup, bucketGroup);

  // ── 4. 항구 조개(`shell:*`) 3D 장식 (슬롯별 4모양 풀) ──
  const shellFanGeo = trackGeo(new CylinderGeometry(0.072, 0.034, 0.026, 7, 1, false, -Math.PI * 0.55, Math.PI * 1.1));
  const shellSpiralGeo = trackGeo(new ConeGeometry(0.052, 0.13, 8));
  const shellPearlGeo = trackGeo(new SphereGeometry(0.058, 12, 10));
  const shellStarGeo = trackGeo(new OctahedronGeometry(0.072, 0));

  function makeShellTriplet(mat: MeshStandardMaterial): {
    readonly root: Group;
    setKind(kind: ShellMeshKind): void;
  } {
    const root = new Group();
    const fan = new Mesh(shellFanGeo, mat);
    fan.rotation.x = Math.PI / 2;
    const spiral = new Mesh(shellSpiralGeo, mat);
    spiral.rotation.z = -0.55;
    const pearl = new Mesh(shellPearlGeo, mat);
    const star = new Mesh(shellStarGeo, mat);
    star.scale.set(1.15, 1.15, 0.42);
    root.add(fan, spiral, pearl, star);
    return {
      root,
      setKind(kind) {
        fan.visible = kind === "fan";
        spiral.visible = kind === "spiral";
        pearl.visible = kind === "pearl";
        star.visible = kind === "star";
      },
    };
  }

  // 슬롯 A: 배 조개 단추 3개
  const shellButtonsGroup = new Group();
  const shellButtonItems = ([
    [0, 0.15, 0.405],
    [0, 0.0, 0.43],
    [0, -0.15, 0.405],
  ] as const).map(([x, y, z]) => {
    const item = makeShellTriplet(matShellButtons);
    item.root.position.set(x, y, z);
    item.root.scale.setScalar(1.12);
    shellButtonsGroup.add(item.root);
    return item;
  });
  shellButtonsGroup.visible = false;
  bellyGroup.add(shellButtonsGroup);

  // 슬롯 B: 모자/목도리 브로치 조개 (큰 포인트 장식)
  const shellBroochItem = makeShellTriplet(matShellBrooch);
  shellBroochItem.root.position.set(0.14, 0.12, 0.255);
  shellBroochItem.root.scale.setScalar(1.55);
  shellBroochItem.root.visible = false;
  hatPivot.add(shellBroochItem.root);

  // 슬롯 C: 볼 장식 조개 2개
  const shellCheeksGroup = new Group();
  const shellCheekItems = ([
    [-0.19, -0.02, 0.225],
    [0.19, -0.02, 0.225],
  ] as const).map(([x, y, z], idx) => {
    const item = makeShellTriplet(matShellCheeks);
    item.root.position.set(x, y, z);
    item.root.rotation.y = idx === 0 ? -0.58 : 0.58;
    item.root.scale.setScalar(0.88);
    shellCheeksGroup.add(item.root);
    return item;
  });
  shellCheeksGroup.visible = false;
  headGroup.add(shellCheeksGroup);

  // ── 장식 동기화 ──
  let lastDecorSig = "";

  function syncDecoration(decor: SnowmanDecoration): void {
    const sig = `${decor.scarf}|${decor.hat}|${decor.nose}|${decor.arms}|${decor.shells.buttons ?? ""}|${decor.shells.brooch ?? ""}|${decor.shells.cheeks ?? ""}`;
    if (sig === lastDecorSig) return;
    lastDecorSig = sig;

    matScarf.color.setHex(getScarfHex(decor.scarf));

    beanieGroup.visible = decor.hat === "beanie";
    tophatGroup.visible = decor.hat === "tophat";
    bucketGroup.visible = decor.hat === "bucket";

    noseCarrot.visible = decor.nose === "carrot";
    nosePinecone.visible = decor.nose === "pinecone";
    noseButton.visible = decor.nose === "button";

    const showMittens = decor.arms === "mitten";
    leftMitten.visible = showMittens;
    rightMitten.visible = showMittens;

    // 조개 단추
    const btnShell = decor.shells.buttons ? describeSnowmanShell(decor.shells.buttons) : null;
    if (btnShell) {
      matShellButtons.color.setHex(btnShell.colorHex);
      for (const item of shellButtonItems) item.setKind(btnShell.meshKind);
      shellButtonsGroup.visible = true;
      coalButtonsGroup.visible = false;
    } else {
      shellButtonsGroup.visible = false;
      coalButtonsGroup.visible = true;
    }

    // 조개 브로치 (모자 없으면 목도리 매듭 자리로 내려 배치)
    const broochShell = decor.shells.brooch ? describeSnowmanShell(decor.shells.brooch) : null;
    if (broochShell) {
      matShellBrooch.color.setHex(broochShell.colorHex);
      shellBroochItem.setKind(broochShell.meshKind);
      shellBroochItem.root.visible = true;
      if (decor.hat === "none") {
        shellBroochItem.root.position.set(0.14, -0.35, 0.28);
      } else {
        shellBroochItem.root.position.set(0.14, 0.12, 0.255);
      }
    } else {
      shellBroochItem.root.visible = false;
    }

    // 조개 볼 장식
    const cheekShell = decor.shells.cheeks ? describeSnowmanShell(decor.shells.cheeks) : null;
    if (cheekShell) {
      matShellCheeks.color.setHex(cheekShell.colorHex);
      for (const item of shellCheekItems) item.setKind(cheekShell.meshKind);
      shellCheeksGroup.visible = true;
    } else {
      shellCheeksGroup.visible = false;
    }
  }

  let meltSparkleTimer = 0;

  return {
    group,
    triggerBuildBurst() {
      deps.spawnBurst?.(baseX, baseY + 0.9, baseZ, 0xe8f6ff, 14);
      deps.playSfx?.("pop");
    },
    triggerDecorSparkle(colorHex = 0xffe8a3) {
      deps.spawnBurst?.(baseX, baseY + 1.25, baseZ, colorHex, 10);
      deps.playSfx?.("sparkle");
    },
    update(frame) {
      const step = stepSnowmanLifecycle(frame.weather, frame.dt);
      const isPlayerNearby = Math.hypot(frame.playerX - baseX, frame.playerZ - baseZ) <= SNOWMAN_NEARBY_TOAST_RADIUS;
      if (step.startedMelting && isPlayerNearby) {
        deps.onMeltingStarted?.();
      }
      if (step.finishedMelting && isPlayerNearby) {
        deps.onMeltingFinished?.();
      }

      const st = getSnowmanRuntimeState();
      if (st.phase === "none" && frame.weather !== "snow") {
        group.visible = false;
        return;
      }

      group.visible = true;
      syncDecoration(st.decoration);

      if (st.phase === "none") {
        // 눈 오는 날: 초대형 눈더미 + 은은한 서리 링 호흡
        moundGroup.visible = true;
        snowmanRoot.visible = false;
        puddleMesh.visible = false;
        const pulse = 0.96 + 0.05 * Math.sin(frame.elapsed * 2.4);
        frostRing.scale.setScalar(pulse);
        matFrostRing.opacity = 0.38 + 0.18 * (0.5 + 0.5 * Math.sin(frame.elapsed * 2.4));
        return;
      }

      moundGroup.visible = false;
      snowmanRoot.visible = true;

      if (st.phase === "building") {
        puddleMesh.visible = false;
        const p = st.buildProgress;
        const bottomS = easeOutBack(Math.min(1, p * 2.2));
        const bellyS = p > 0.25 ? easeOutBack(Math.min(1, (p - 0.25) * 2.2)) : 0.001;
        const headS = p > 0.52 ? easeOutBack(Math.min(1, (p - 0.52) * 2.1)) : 0.001;

        bottomBall.scale.setScalar(Math.max(0.001, bottomS));
        bottomBall.position.y = 0.48 * bottomS;
        bellyGroup.scale.setScalar(Math.max(0.001, bellyS));
        bellyGroup.position.y = 1.12;
        headGroup.scale.setScalar(Math.max(0.001, headS));
        headGroup.position.y = 1.66;
        hatPivot.rotation.set(0, 0, 0);
        return;
      }

      if (st.phase === "standing") {
        puddleMesh.visible = false;
        // 아주 살짝 흔들리는 포근한 숨결
        const sway = Math.sin(frame.elapsed * 1.45) * 0.025;
        bottomBall.scale.set(1, 1, 1);
        bottomBall.position.y = 0.48;
        bellyGroup.scale.set(1, 1, 1);
        bellyGroup.position.y = 1.12;
        bellyGroup.rotation.z = sway;
        headGroup.scale.set(1, 1, 1);
        headGroup.position.y = 1.66;
        headGroup.rotation.z = sway * 1.4;
        hatPivot.rotation.set(0, 0, 0);
        return;
      }

      // ── 녹는 장면 (meltProgress: 0 -> 1) ──
      const m = st.meltProgress;
      const squashY = Math.max(0.06, 1 - m * 0.92);
      const spreadXZ = 1 + Math.sin(m * Math.PI * 0.72) * 0.34;
      const bodyFade = m > 0.78 ? Math.max(0.001, 1 - (m - 0.78) / 0.22) : 1;

      bottomBall.scale.set(spreadXZ * bodyFade, squashY * bodyFade, spreadXZ * bodyFade);
      bottomBall.position.y = 0.48 * squashY * bodyFade;

      const bellyY = 0.24 + (1.12 - 0.24) * (1 - m * 0.88);
      bellyGroup.scale.set((1 + m * 0.16) * bodyFade, Math.max(0.08, 1 - m * 0.86) * bodyFade, (1 + m * 0.16) * bodyFade);
      bellyGroup.position.y = bellyY;
      bellyGroup.rotation.z = m * 0.22;

      const headY = 0.14 + (1.66 - 0.14) * (1 - m * 0.91);
      headGroup.scale.setScalar(Math.max(0.001, (1 - m * 0.74) * bodyFade));
      headGroup.position.y = headY;
      headGroup.rotation.z = -m * 0.34;
      hatPivot.rotation.z = m * 0.65;
      hatPivot.rotation.x = m * 0.28;

      // 물웅덩이: 서서히 넓어졌다가 마지막 20%에서 증발
      puddleMesh.visible = true;
      const puddleGrow = Math.min(1, m * 1.6);
      const puddleEvap = m > 0.80 ? Math.max(0, 1 - (m - 0.80) / 0.20) : 1;
      puddleMesh.scale.setScalar(0.35 + puddleGrow * 0.92);
      matPuddle.opacity = 0.56 * puddleGrow * puddleEvap;

      // 녹는 물방울 반짝임
      meltSparkleTimer += frame.dt;
      if (meltSparkleTimer >= 0.42 && m < 0.88) {
        meltSparkleTimer = 0;
        const ang = frame.elapsed * 3.1;
        deps.spawnTrailSparkle?.(
          baseX + Math.cos(ang) * 0.45,
          baseY + Math.max(0.15, headY * 0.65),
          baseZ + Math.sin(ang) * 0.45,
          0xa6e1ff,
          0.65,
          false,
        );
      }
    },
    dispose() {
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
