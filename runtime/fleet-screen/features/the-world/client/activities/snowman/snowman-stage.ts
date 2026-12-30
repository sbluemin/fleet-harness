import {
  BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RingGeometry,
  type Material,
} from "three";

import type { WorldWeatherMode } from "../../../shared/world-types.js";
import { createKeepsakeFinish, createKeepsakeModels, type KeepsakeModels } from "./keepsake-finish.js";
import {
  describeSnowmanShell,
  getScarfHex,
  getSnowmanRuntimeState,
  SNOWMAN_PLAZA_SPOT,
  stepSnowmanLifecycle,
  type ShellMeshKind,
  type SnowmanDecoration,
} from "./snowman-logic.js";
import { WATER_NOISE_GLSL } from "../../engine/water-shaders.js";
import { worldAsset } from "../../world-assets.js";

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
  readonly night: number;
  readonly weather: WorldWeatherMode;
  readonly playerX: number;
  readonly playerZ: number;
}

const SNOWMAN_NEARBY_TOAST_RADIUS = 18;
/** 눈 오는 날 이 거리 안으로 들어오면 모델을 받는다. */
const SNOWMAN_LOAD_RADIUS = 120;

/** 모자 모양에 맞춘 브로치 자리. 모자가 없으면 목도리 매듭에 단다. */
const BROOCH_SEAT: Readonly<Record<SnowmanDecoration["hat"], readonly [number, number, number, number]>> = {
  beanie: [0.13, 0.13, 0.215, 0.5],
  tophat: [0.1, 0.17, 0.19, 0.48],
  bucket: [0.1, 0.115, 0.225, 0.42],
  none: [0.15, -0.405, 0.325, 0.3],
};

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

  const night = { value: 0 };
  const finish = trackMat(createKeepsakeFinish(night, 0xd63a4a));
  const matShellButtons = trackMat(createKeepsakeFinish(night, 0xf6c3b6));
  const matShellBrooch = trackMat(createKeepsakeFinish(night, 0xffe08a));
  const matShellCheeks = trackMat(createKeepsakeFinish(night, 0xf9a8c4));
  const matFrostRing = trackMat(
    new MeshBasicMaterial({ color: 0xd9f0ff, vertexColors: true, transparent: true, opacity: 0.52, depthWrite: false }),
  );
  const matPuddle = trackMat(
    new MeshStandardMaterial({
      color: 0x85d2d6,
      roughness: 0.1,
      metalness: 0.2,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    }),
  );

  // 녹은 눈은 땅이 그대로 비칠 만큼 얇다. 잔물결 기울기만 반사에 더한다.
  const meltTime = { value: 0 };
  matPuddle.customProgramCacheKey = () => "snowman-meltwater";
  matPuddle.onBeforeCompile = shader => {
    shader.uniforms["uMeltTime"] = meltTime;
    shader.vertexShader = `varying vec2 vMelt;
${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n vMelt = position.xz;");
    shader.fragmentShader = `varying vec2 vMelt;
      uniform float uMeltTime;
      ${WATER_NOISE_GLSL}
      ${shader.fragmentShader}`.replace("#include <normal_fragment_maps>", /* glsl */ `
        #include <normal_fragment_maps>
        vec2 ripple = waveNoise(vMelt * 5.0 + vec2(uMeltTime * 0.64, -uMeltTime * 0.37)).yz;
        normal = normalize(normal + mat3(viewMatrix) * vec3(ripple.x, 0.0, ripple.y) * 0.056);
      `);
  };

  // ── 1. 미완성 눈더미 (눈 오는 날 만들기 전) ──
  const moundGroup = new Group();
  // 양쪽 가장자리가 눈에 스미는 서리 링
  const ringGeo = trackGeo(new RingGeometry(0.92, 1.2, 48, 2).rotateX(-Math.PI / 2));
  const ringFade = new Float32Array(ringGeo.getAttribute("position").count * 4).fill(1);
  for (let i = 0; i < ringFade.length / 4; i += 1) ringFade[i * 4 + 3] = Math.floor(i / 49) === 1 ? 1 : 0;
  ringGeo.setAttribute("color", new BufferAttribute(ringFade, 4));
  const frostRing = new Mesh(ringGeo, matFrostRing);
  frostRing.position.y = 0.04;
  moundGroup.add(frostRing);
  group.add(moundGroup);

  // ── 2. 녹는 물웅덩이 ──
  const puddle = new Group();
  puddle.position.y = 0.022;
  puddle.visible = false;
  group.add(puddle);

  // ── 3. 완성 눈사람 본체. 모델이 도착하기 전에도 단계별 크기와 자리는 그대로 움직인다. ──
  const snowmanRoot = new Group();
  snowmanRoot.visible = false;
  group.add(snowmanRoot);
  const child = (parent: Group, x = 0, y = 0, z = 0): Group => {
    const node = new Group();
    node.position.set(x, y, z);
    parent.add(node);
    return node;
  };
  const bottomBall = child(snowmanRoot, 0, 0.48);
  const bellyGroup = child(snowmanRoot, 0, 1.12);
  const headGroup = child(snowmanRoot, 0, 1.66);
  const hatPivot = child(headGroup, 0, 0.24);
  const coalButtonsGroup = child(bellyGroup);
  const scarfGroup = child(bellyGroup, 0, 0.36);
  const leftArm = child(bellyGroup, -0.37, 0.06, 0.04);
  leftArm.rotation.z = 0.98;
  const rightArm = child(bellyGroup, 0.37, 0.06, 0.04);
  rightArm.rotation.z = -0.86;
  const fingers = [child(leftArm), child(rightArm)];
  const mittens = [child(leftArm), child(rightArm)];
  const noses = { carrot: child(headGroup), pinecone: child(headGroup), button: child(headGroup) };
  const hats = { beanie: child(hatPivot), tophat: child(hatPivot), bucket: child(hatPivot) };

  // ── 4. 항구 조개(`shell:*`) 3D 장식 (슬롯별 4모양 풀) ──
  interface ShellItem {
    readonly root: Group;
    readonly mat: Material;
    readonly kinds: Partial<Record<ShellMeshKind, Mesh>>;
  }
  const shellItems: ShellItem[] = [];
  const shellItem = (parent: Group, mat: Material, scale: number, x: number, y: number, z: number, yaw = 0, pitch = 0): ShellItem => {
    const root = child(parent, x, y, z);
    root.rotation.set(pitch, yaw, 0);
    root.scale.setScalar(scale);
    const item = { root, mat, kinds: {} };
    shellItems.push(item);
    return item;
  };
  function setShellKind(item: ShellItem, kind: ShellMeshKind): void {
    for (const [name, mesh] of Object.entries(item.kinds)) mesh.visible = name === kind;
  }

  // 슬롯 A: 배 조개 단추 3개
  const shellButtonsGroup = child(bellyGroup);
  shellButtonsGroup.visible = false;
  const shellButtonItems = ([[0.15, 0.4, -0.36], [0, 0.425, 0], [-0.15, 0.4, 0.36]] as const)
    .map(([y, z, pitch]) => shellItem(shellButtonsGroup, matShellButtons, 0.95, 0, y, z, 0, pitch));

  // 슬롯 B: 모자/목도리 브로치 조개 (큰 포인트 장식)
  const shellBroochItem = shellItem(hatPivot, matShellBrooch, 1.4, 0, 0, 0);
  shellBroochItem.root.visible = false;

  // 슬롯 C: 볼 장식 조개 2개
  const shellCheeksGroup = child(headGroup);
  shellCheeksGroup.visible = false;
  const shellCheekItems = [-1, 1].map((side) => shellItem(shellCheeksGroup, matShellCheeks, 0.8, side * 0.19, -0.03, 0.225, side * 0.62));

  function mountModels(models: KeepsakeModels): void {
    const put = (parent: Group, name: string, mat: Material = finish, mirror = false): Mesh | null => {
      const geometry = models.get(name);
      if (!geometry) {
        console.warn(`[the-world] Missing snowman mesh: ${name}`);
        return null;
      }
      const mesh = new Mesh(geometry, mat);
      mesh.castShadow = mat !== matPuddle;
      mesh.receiveShadow = true;
      if (mirror) mesh.scale.x = -1;
      parent.add(mesh);
      return mesh;
    };
    put(moundGroup, "Mound");
    put(puddle, "Puddle", matPuddle);
    put(bottomBall, "Bottom");
    put(bellyGroup, "Belly");
    put(coalButtonsGroup, "Coal");
    put(scarfGroup, "Scarf");
    put(headGroup, "Head");
    // 오른팔 모델을 뒤집어 왼팔로 쓴다. 엄지는 두 손 모두 위를 본다.
    [leftArm, rightArm].forEach((arm, i) => {
      put(arm, "Arm", finish, i === 0);
      put(fingers[i]!, "Fingers", finish, i === 0);
      put(mittens[i]!, "Mitten", finish, i === 1);
    });
    put(noses.carrot, "NoseCarrot");
    put(noses.pinecone, "NosePinecone");
    put(noses.button, "NoseButton");
    put(hats.beanie, "Beanie");
    put(hats.tophat, "TopHat");
    put(hats.bucket, "BucketHat");
    for (const item of shellItems) {
      for (const [kind, name] of [["fan", "ShellFan"], ["spiral", "ShellSpiral"], ["pearl", "ShellPearl"], ["star", "ShellStar"]] as const) {
        const mesh = put(item.root, name, item.mat);
        if (mesh) item.kinds[kind] = mesh;
      }
    }
    lastDecorSig = "";
  }
  const loader = createKeepsakeModels(worldAsset("activities/snowman/snowman.glb.gz"), "the plaza snowman", mountModels);

  // ── 장식 동기화 ──
  let lastDecorSig = "";

  function syncDecoration(decor: SnowmanDecoration): void {
    const sig = `${decor.scarf}|${decor.hat}|${decor.nose}|${decor.arms}|${decor.shells.buttons ?? ""}|${decor.shells.brooch ?? ""}|${decor.shells.cheeks ?? ""}`;
    if (sig === lastDecorSig) return;
    lastDecorSig = sig;

    finish.dye.setHex(getScarfHex(decor.scarf));

    hats.beanie.visible = decor.hat === "beanie";
    hats.tophat.visible = decor.hat === "tophat";
    hats.bucket.visible = decor.hat === "bucket";

    noses.carrot.visible = decor.nose === "carrot";
    noses.pinecone.visible = decor.nose === "pinecone";
    noses.button.visible = decor.nose === "button";

    const showMittens = decor.arms === "mitten";
    for (const mitten of mittens) mitten.visible = showMittens;
    for (const twig of fingers) twig.visible = !showMittens;

    // 조개 단추
    const btnShell = decor.shells.buttons ? describeSnowmanShell(decor.shells.buttons) : null;
    if (btnShell) {
      matShellButtons.dye.setHex(btnShell.colorHex);
      for (const item of shellButtonItems) setShellKind(item, btnShell.meshKind);
      shellButtonsGroup.visible = true;
      coalButtonsGroup.visible = false;
    } else {
      shellButtonsGroup.visible = false;
      coalButtonsGroup.visible = true;
    }

    // 조개 브로치 (모자 없으면 목도리 매듭 자리로 내려 배치)
    const broochShell = decor.shells.brooch ? describeSnowmanShell(decor.shells.brooch) : null;
    if (broochShell) {
      matShellBrooch.dye.setHex(broochShell.colorHex);
      setShellKind(shellBroochItem, broochShell.meshKind);
      shellBroochItem.root.visible = true;
      const [x, y, z, yaw] = BROOCH_SEAT[decor.hat];
      shellBroochItem.root.position.set(x, y, z);
      shellBroochItem.root.rotation.y = yaw;
    } else {
      shellBroochItem.root.visible = false;
    }

    // 조개 볼 장식
    const cheekShell = decor.shells.cheeks ? describeSnowmanShell(decor.shells.cheeks) : null;
    if (cheekShell) {
      matShellCheeks.dye.setHex(cheekShell.colorHex);
      for (const item of shellCheekItems) setShellKind(item, cheekShell.meshKind);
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
      night.value = frame.night;
      if (Math.hypot(frame.playerX - baseX, frame.playerZ - baseZ) < SNOWMAN_LOAD_RADIUS) loader.request();
      syncDecoration(st.decoration);

      if (st.phase === "none") {
        // 눈 오는 날: 초대형 눈더미 + 은은한 서리 링 호흡
        moundGroup.visible = true;
        snowmanRoot.visible = false;
        puddle.visible = false;
        const pulse = 0.96 + 0.05 * Math.sin(frame.elapsed * 2.4);
        frostRing.scale.setScalar(pulse);
        matFrostRing.opacity = 0.38 + 0.18 * (0.5 + 0.5 * Math.sin(frame.elapsed * 2.4));
        return;
      }

      moundGroup.visible = false;
      snowmanRoot.visible = true;

      if (st.phase === "building") {
        puddle.visible = false;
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
        puddle.visible = false;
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
      puddle.visible = true;
      const puddleGrow = Math.min(1, m * 1.6);
      const puddleEvap = m > 0.80 ? Math.max(0, 1 - (m - 0.80) / 0.20) : 1;
      puddle.scale.setScalar(0.35 + puddleGrow * 0.92);
      meltTime.value = frame.elapsed;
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
      loader.dispose();
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
