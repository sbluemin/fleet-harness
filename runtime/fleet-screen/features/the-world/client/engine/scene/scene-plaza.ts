/** 중앙 길드 회관과 광장 시설(퀘스트 게시판·소집 종·우체통). */

import { NAVAL_BASE_ENABLED } from "../regions/naval-base/layout.js";
import {
  AdditiveBlending,
  BoxGeometry,
  type BufferGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SphereGeometry,
} from "three";

import { foldedPaper, mailboxSignal, turnedProfile } from "../facility-geometry.js";
import { type InstancedBucketBuilder, markSharedGeometry } from "../instanced-buckets.js";
import { MAILBOX_YAW, NOTICE_BOARD_YAW, ROUNDTABLE_YAW, PLAZA_LAYOUT, WORLD_NOTICE_BOARD_POS, WORLD_ROUNDTABLE_POS } from "../plaza-layout.js";
import { registerFlame } from "./scene-ambient.js";
import type { SceneContext } from "./scene-context.js";
import { bindWellWater, ownMat } from "./scene-materials.js";
import { hash2, isInBrookChannel } from "./scene-math.js";
import {
  addContactShadow,
  addFramedWindow,
  addHouseRoof,
  addWoodenBench,
  addWoodenSignpost,
  houseTint,
} from "./scene-props.js";
import { addCameraOccluder, addGrassClearBox, addGrassClearZone } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import { MAILBOX_POS, PARADE_BELL_POS, STARLIGHT_POND_POS } from "./scene-types.js";
import type { SceneFrame } from "./scene-update.js";
import { TONE_CRYSTAL_HEX, TONE_ROOF_HEX } from "./scene-village-theme.js";

export interface PlazaState {
  windmillBlades: Group;
  bladeHubGeo: CylinderGeometry;
  bladeSparGeo: BoxGeometry;
  bladeSailGeo: BoxGeometry;
  bladeRibGeo: BoxGeometry;
  matQuestAlertCrystal: MeshStandardMaterial;
  questAlertGroup: Group;
  questAlertGeo: BufferGeometry;
  questAlertCrystal: Mesh<BufferGeometry, MeshStandardMaterial>;
  questAlertRing: Mesh<BufferGeometry, MeshBasicMaterial>;
  questBoardUrgentCount: number;
  questBoardBaseY: number;
  paradeBellMountGroup: Group;
  paradeBellSwingPivot: Group;
  bellBodyGeo: BufferGeometry;
  bellRimGeo: BufferGeometry;
  bellClapperGeo: SphereGeometry;
  bellRopeGeo: CylinderGeometry;
  bellTasselGeo: SphereGeometry;
  matBellRope: MeshStandardMaterial;
  matBronzeBell: MeshStandardMaterial;
  paradeBellRingRemaining: number;
  paradeBellRingAge: number;
  mailboxAnimGroup: Group;
  mailboxFlagPivot: Group;
  mailboxSignalGeo: BufferGeometry;
  mailboxEnvelopeGeo: BufferGeometry;
  mailboxSealGeo: BufferGeometry;
  mailboxSparkGeo: SphereGeometry;
  matMailboxFlag: MeshStandardMaterial;
  matMailboxEnvelope: MeshStandardMaterial;
  mailboxUnreadGroup: Group;
  mailboxEnvelopeWrap: Group;
  mailboxSparks: Mesh[];
  mailboxHasUnread: boolean;
  mailboxFlagAngle: number;
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initPlazaState(ctx: SceneContext): void {
  ctx.plaza.questBoardUrgentCount = 0;
  ctx.plaza.questBoardBaseY = 0.36;
  ctx.plaza.paradeBellRingRemaining = 0;
  ctx.plaza.paradeBellRingAge = 0;
  ctx.plaza.mailboxSparks = [];
  ctx.plaza.mailboxHasUnread = false;
  ctx.plaza.mailboxFlagAngle = Math.PI * 0.46;
}

/** 길드 회관 풍차 날개를 만든다. */
export function setupGuildWindmillBlades(ctx: SceneContext): void {
  const { matBrass, matCanvas, matTimber, matWood } = ctx.materials;

  // 4. 풍차 날개 그룹 (공유 지오메트리 재사용)
  const windmillBlades = (ctx.plaza.windmillBlades = new Group());
  const bladeHubGeo = (ctx.plaza.bladeHubGeo = markSharedGeometry(new CylinderGeometry(0.22, 0.26, 0.42, 12)));
  const bladeSparGeo = (ctx.plaza.bladeSparGeo = markSharedGeometry(new BoxGeometry(0.11, 2.35, 0.09)));
  const bladeSailGeo = (ctx.plaza.bladeSailGeo = markSharedGeometry(new BoxGeometry(0.56, 1.78, 0.03)));
  const bladeRibGeo = (ctx.plaza.bladeRibGeo = markSharedGeometry(new BoxGeometry(0.58, 0.045, 0.05)));
  const rotorHub = new Mesh(bladeHubGeo, matBrass);
  rotorHub.rotation.x = Math.PI * 0.5;
  windmillBlades.add(rotorHub);
  for (let i = 0; i < 4; i += 1) {
    const armGroup = new Group();
    armGroup.rotation.z = (i * Math.PI) / 2;
    const spar = new Mesh(bladeSparGeo, matTimber);
    spar.position.y = 1.22;
    spar.castShadow = true;
    const sail = new Mesh(bladeSailGeo, matCanvas);
    sail.position.set(0.26, 1.38, 0.02);
    sail.castShadow = true;
    const rib1 = new Mesh(bladeRibGeo, matWood);
    rib1.position.set(0.26, 0.85, 0.02);
    const rib2 = new Mesh(bladeRibGeo, matWood);
    rib2.position.set(0.26, 1.38, 0.02);
    const rib3 = new Mesh(bladeRibGeo, matWood);
    rib3.position.set(0.26, 1.92, 0.02);
    armGroup.add(spar, sail, rib1, rib2, rib3);
    windmillBlades.add(armGroup);
  }
}

/** 퀘스트 알림·소집 종·우체통의 움직이는 부분을 만든다. */
export function setupPlazaFixtures(ctx: SceneContext): void {
  const { root, unitGeos } = ctx.core;
  const { matBrass, matIron } = ctx.materials;
  const { mailboxSparks } = ctx.plaza;

  // 중앙 광장 3D 퀘스트 게시판 상단 긴급 알림 크리스탈/링 (씬 리빌드 없이 즉시 토글)
  const matQuestAlertCrystal = (ctx.plaza.matQuestAlertCrystal = ownMat(ctx, new MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.45,
    roughness: 0.20,
    metalness: 0.15,
  })));
  const matQuestAlertRing = ownMat(ctx, new MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  }));
  const questAlertGroup = (ctx.plaza.questAlertGroup = new Group());
  const questAlertGeo = (ctx.plaza.questAlertGeo = markSharedGeometry(turnedProfile(6, [
    [0, -0.5], [0.5, 0.03], [0.367, 0.333], [0, 0.5],
  ]).toNonIndexed()));
  questAlertGeo.computeVertexNormals();
  const questAlertCrystal = (ctx.plaza.questAlertCrystal = new Mesh(questAlertGeo, matQuestAlertCrystal));
  questAlertCrystal.scale.set(0.36, 0.58, 0.36);
  const questAlertRing = (ctx.plaza.questAlertRing = new Mesh(unitGeos.torusXZ, matQuestAlertRing));
  questAlertRing.scale.set(0.95, 0.45, 0.95);
  questAlertGroup.add(questAlertCrystal, questAlertRing);
  questAlertGroup.visible = false;
  root.add(questAlertGroup);

  // 중앙 광장 「함대 소집 종 (Parade Bell)」 동적 회전 청동 종 (공유 지오메트리 + 부드러운 진자 감쇠)
  const paradeBellMountGroup = (ctx.plaza.paradeBellMountGroup = new Group());
  const paradeBellSwingPivot = (ctx.plaza.paradeBellSwingPivot = new Group());
  // 종 어깨와 허리를 한 번에 주조하고, 안쪽으로 말린 입술 아래로 추를 드러낸다.
  const bellBodyGeo = (ctx.plaza.bellBodyGeo = markSharedGeometry(turnedProfile(16, [
    [0.35, -0.47], [0.25, -0.39], [0.19, -0.23], [0.175, -0.12],
    [0.15, -0.052], [0.075, -0.005], [0.066, 0.085], [0, 0.09],
  ])));
  const bellRimGeo = (ctx.plaza.bellRimGeo = markSharedGeometry(turnedProfile(16, [
    [0.29, 0.035], [0.33, -0.04], [0.38, -0.035], [0.37, 0.006], [0.31, 0.052],
  ])));
  const bellClapperGeo = (ctx.plaza.bellClapperGeo = markSharedGeometry(new SphereGeometry(0.085, 8, 6)));
  const bellRopeGeo = (ctx.plaza.bellRopeGeo = markSharedGeometry(new CylinderGeometry(0.018, 0.018, 0.88, 8)));
  const bellTasselGeo = (ctx.plaza.bellTasselGeo = markSharedGeometry(new SphereGeometry(0.055, 8, 6)));
  const matBellRope = (ctx.plaza.matBellRope = ownMat(ctx, new MeshStandardMaterial({ color: 0xe6d2a2, roughness: 0.86 })));
  const matBronzeBell = (ctx.plaza.matBronzeBell = ownMat(ctx, new MeshStandardMaterial({
    color: 0xf5c542,
    emissive: 0xd97706,
    emissiveIntensity: 0.24,
    roughness: 0.24,
    metalness: 0.78,
  })));
  const bellBody = new Mesh(bellBodyGeo, matBronzeBell);
  bellBody.castShadow = true;
  const bellRim = new Mesh(bellRimGeo, matBrass);
  bellRim.position.y = -0.49;
  const bellClapper = new Mesh(bellClapperGeo, matIron);
  bellClapper.position.y = -0.54;
  const bellRope = new Mesh(bellRopeGeo, matBellRope);
  bellRope.position.set(0.26, -0.56, 0.08);
  const bellTassel = new Mesh(bellTasselGeo, matBronzeBell);
  bellTassel.position.set(0.26, -1.02, 0.08);
  paradeBellSwingPivot.add(bellBody, bellRim, bellClapper, bellRope, bellTassel);
  paradeBellMountGroup.add(paradeBellSwingPivot);
  root.add(paradeBellMountGroup);

  // 중앙 광장 「함대 우체통 (Fleet Mailbox)」 동적 회전 빨간 깃발 + 미확인 황금 편지/스파클
  const mailboxAnimGroup = (ctx.plaza.mailboxAnimGroup = new Group());
  const mailboxFlagPivot = (ctx.plaza.mailboxFlagPivot = new Group());
  mailboxFlagPivot.position.set(0.28, 1.06, 0.04);
  const mailboxSignalGeo = (ctx.plaza.mailboxSignalGeo = markSharedGeometry(mailboxSignal()));
  const mailboxEnvelopeGeo = (ctx.plaza.mailboxEnvelopeGeo = markSharedGeometry(foldedPaper(true)));
  const mailboxSealGeo = (ctx.plaza.mailboxSealGeo = markSharedGeometry(turnedProfile(8, [
    [0.04, -0.009], [0.047, 0], [0.038, 0.016], [0.03, 0.011], [0, 0.014],
  ]).rotateX(Math.PI / 2)));
  const mailboxSparkGeo = (ctx.plaza.mailboxSparkGeo = markSharedGeometry(new SphereGeometry(0.042, 6, 5)));
  const matMailboxFlag = (ctx.plaza.matMailboxFlag = ownMat(ctx, new MeshStandardMaterial({
    color: 0xe63946,
    emissive: 0xdc2626,
    emissiveIntensity: 0.18,
    roughness: 0.42,
    metalness: 0.08,
  })));
  const matMailboxEnvelope = (ctx.plaza.matMailboxEnvelope = ownMat(ctx, new MeshStandardMaterial({
    color: 0xfef3c7,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.55,
    roughness: 0.36,
    metalness: 0.12,
  })));
  const matMailboxSpark = ownMat(ctx, new MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.9,
    blending: AdditiveBlending,
    depthWrite: false,
  }));
  mailboxFlagPivot.add(new Mesh(mailboxSignalGeo, matMailboxFlag));
  mailboxFlagPivot.rotation.x = Math.PI * 0.46;
  mailboxAnimGroup.add(mailboxFlagPivot);

  const mailboxUnreadGroup = (ctx.plaza.mailboxUnreadGroup = new Group());
  mailboxUnreadGroup.visible = false;
  const mailboxEnvelopeMesh = new Mesh(mailboxEnvelopeGeo, matMailboxEnvelope);
  const mailboxSealMesh = new Mesh(mailboxSealGeo, matMailboxFlag);
  mailboxSealMesh.position.set(0, 0, 0.038);
  const mailboxEnvelopeWrap = (ctx.plaza.mailboxEnvelopeWrap = new Group());
  mailboxEnvelopeWrap.add(mailboxEnvelopeMesh, mailboxSealMesh);
  mailboxUnreadGroup.add(mailboxEnvelopeWrap);
  for (let i = 0; i < 3; i += 1) {
    const sp = new Mesh(mailboxSparkGeo, matMailboxSpark);
    mailboxUnreadGroup.add(sp);
    mailboxSparks.push(sp);
  }
  mailboxAnimGroup.add(mailboxUnreadGroup);
  root.add(mailboxAnimGroup);
}

/** 본부 길드 회관 & 풍차 시계탑 */
export function buildGrandGuildHall(ctx: SceneContext, b: InstancedBucketBuilder, parent: Group): void {
  const { assetRegistry } = ctx.core;
  const { matBrass, matPlaster, matRoofBase, matStone, matStoneDark, matTimber, matWood } = ctx.materials;
  const { customBladePivots, windowGroundAnchors } = ctx.architecture;
  const { windmillBlades } = ctx.plaza;
  const { smokePuffs } = ctx.ambient;
  smokePuffs.length = 0;
  if (NAVAL_BASE_ENABLED) {
    // 기지 사령부와 거리 풍차는 각 시설의 build에서 한 번만 등록한다.
    windmillBlades.visible = false;
    return;
  }
  const hx = PLAZA_LAYOUT.guildHall.x;
  const hz = PLAZA_LAYOUT.guildHall.z;
  const gy = getTerrainBaseHeight(ctx, hx, hz);

  for (let s = 0; s < 4; s += 1) {
    smokePuffs.push({
      phase: s * 0.25,
      baseX: hx - 1.85,
      baseY: gy + 4.65,
      baseZ: hz - 0.65,
      scale: 1.0,
      isGuildHall: true,
    });
  }

  if (assetRegistry.hasCustomModel("guild-hall")) {
    const hall = new Group();
    hall.position.set(hx, gy, hz);
    hall.rotation.y = PLAZA_LAYOUT.guildHall.rotationY;
    assetRegistry.mountSlot({
      slot: "guild-hall",
      container: hall,
      targetHeight: 5.35,
      requiredForInitialReveal: true,
      mountFallback: () => {},
      onMounted: (inst) => {
        const anchor = inst.anchors["smoke_anchor"];
        if (anchor) {
          hall.updateMatrixWorld(true);
          const world = anchor.clone().applyMatrix4(hall.matrixWorld);
          for (const puff of smokePuffs) {
            if (!puff.isGuildHall) continue;
            puff.baseX = world.x;
            puff.baseY = world.y;
            puff.baseZ = world.z;
          }
        }
      },
    });
    parent.add(hall);
  } else {
    b.withFrame(hx, gy, hz, 0, 1, () => {
      b.addBox(matStone, [0, 0.18, 0], [5.4, 0.36, 3.8], undefined, { castShadow: true, receiveShadow: true });
      b.addBox(matStoneDark, [0, 0.09, 2.12], [1.75, 0.18, 0.55], undefined, { receiveShadow: true });
      b.addBox(matPlaster, [0, 1.58, 0], [4.8, 2.45, 3.3], undefined, { castShadow: true, receiveShadow: true, color: houseTint.plaster });

      for (const cx of [-2.38, -0.82, 0.82, 2.38]) {
        for (const cz of [-1.64, 1.64]) {
          b.addBox(matTimber, [cx, 1.58, cz], [2.48, 0.18, 0.18], [0, 0, Math.PI / 2]);
        }
      }
      for (const by of [0.42, 1.55, 2.76]) {
        b.addBox(matTimber, [0, by, 1.65], [4.95, 0.14, 0.13]);
        b.addBox(matTimber, [0, by, -1.65], [4.95, 0.14, 0.13]);
      }

      b.addBox(matTimber, [0, 1.15, 1.66], [1.16, 1.58, 0.12]);
      b.addBox(matWood, [0, 1.12, 1.69], [1.44, 0.96, 0.16], [0, 0, Math.PI / 2]);
      b.addSphere(matBrass, [-0.10, 1.08, 1.76], [0.09, 0.09, 0.09]);
      b.addSphere(matBrass, [0.10, 1.08, 1.76], [0.09, 0.09, 0.09]);

      b.addBox(matRoofBase, [0, 2.08, 2.04], [2.08, 0.14, 1.10], [0.22, 0, 0], { color: TONE_ROOF_HEX.amber, castShadow: true });
      for (const px of [-0.78, 0.78]) {
        b.addCylinder(matTimber, [px, 1.18, 2.36], [0.14, 1.68, 0.14], undefined, { tapered: true });
      }

      addFramedWindow(ctx, b, -1.58, 1.68, 1.66, 0, 1, true);
      addFramedWindow(ctx, b, 1.58, 1.68, 1.66, 0, 1, true);

      addHouseRoof(ctx, b, matPlaster, { y: 2.80, width: 4.80, depth: 3.30, rise: 1.80, eave: 0.44, color: TONE_ROOF_HEX.moss });

      b.addBox(matStoneDark, [-1.85, 3.55, -0.65], [0.56, 1.85, 0.56], undefined, { castShadow: true });
      b.addBox(matStone, [-1.85, 4.50, -0.65], [0.68, 0.14, 0.68]);
    });
  }

  addContactShadow(ctx, b, hx, hz + 0.15, 3.55, 2.75);
  // 야간 길드 회관 좌/우 창빛의 바닥 온기 번짐 (동적 PointLight 미추가, nightFactor 연동 저알파 글로우)
  const hallYaw = PLAZA_LAYOUT.guildHall.rotationY;
  const hallCos = Math.cos(hallYaw);
  const hallSin = Math.sin(hallYaw);
  for (const localWinX of [-1.52, 1.52]) {
    const localWinZ = 3.05;
    const gwx = hx + localWinX * hallCos + localWinZ * hallSin;
    const gwz = hz - localWinX * hallSin + localWinZ * hallCos;
    const gwy = Math.max(gy, getTerrainBaseHeight(ctx, gwx, gwz));
    windowGroundAnchors.push({
      x: gwx,
      y: gwy,
      z: gwz,
      yaw: hallYaw,
      width: 3.95,
      depth: 3.35,
    });
  }
  addGrassClearZone(ctx, hx, hz + 0.15, 3.95);
  addGrassClearBox(ctx, hx, hz + 0.15, 3.35, 2.55, 0);
  addCameraOccluder(ctx, hx, hz + 0.15, 2.85, 5.4, 0, "building");
  ctx.spatial.colliders.push({ x: hx, z: hz + 0.15, r: 2.95 });

  // 우측 풍차 시계탑 (길드 회관·퀘스트 게시판과 1.7~2.2m+ 개방 통로 확보)
  const mx = PLAZA_LAYOUT.windmill.x;
  const mz = PLAZA_LAYOUT.windmill.z;
  const mgy = getTerrainBaseHeight(ctx, mx, mz);
  const hasCustomWindmill = assetRegistry.hasCustomModel("windmill");
  windmillBlades.visible = !hasCustomWindmill;
  windmillBlades.position.set(mx, mgy + 3.55, mz + 1.25);

  if (hasCustomWindmill) {
    const mill = new Group();
    mill.position.set(mx, mgy, mz);
    assetRegistry.mountSlot({
      slot: "windmill",
      container: mill,
      targetHeight: 6.25,
      requiredForInitialReveal: true,
      mountFallback: () => {},
      onMounted: (inst) => {
        windmillBlades.visible = false;
        if (inst.bladePivot) customBladePivots.push(inst.bladePivot);
      },
    });
    parent.add(mill);
  } else {
    b.withFrame(mx, mgy, mz, 0, 1, () => {
      b.addCylinder(matStone, [0, 0.47, 0], [2.65, 0.95, 2.65], undefined, { tapered: true, castShadow: true, receiveShadow: true });
      b.addCylinder(matPlaster, [0, 2.42, 0], [2.20, 3.05, 2.20], undefined, { tapered: true, castShadow: true, receiveShadow: true, color: houseTint.plaster });
      b.addCylinder(matWood, [0, 0.95, 0], [2.48, 0.21, 2.48]);
      b.addCone(matRoofBase, [0, 4.65, 0], [2.32, 1.48, 2.32], undefined, { color: TONE_ROOF_HEX.cerulean, castShadow: true });
      b.addSphere(matBrass, [0, 5.42, 0], [0.22, 0.30, 0.22]);
      addFramedWindow(ctx, b, 0, 2.35, 1.02, 0, 0.76, false);
      b.addCylinder(matTimber, [0, 3.55, 0.96], [0.20, 0.65, 0.20], [Math.PI * 0.5, 0, 0]);
    });
    parent.add(windmillBlades);
  }

  addContactShadow(ctx, b, mx, mz, 2.05, 2.05);
  addGrassClearZone(ctx, mx, mz, 2.45);
  addCameraOccluder(ctx, mx, mz, 1.65, 6.4, 0, "building");
  ctx.spatial.colliders.push({ x: mx, z: mz, r: 1.55 });
}

/** 갈림길로 복원할 때는 디딤돌·그림자·잔디 제거를 함께 생략한다. */
function buildMeadowPaving(ctx: SceneContext, b: InstancedBucketBuilder): void {
  const { matStone, matStoneDark } = ctx.materials;
  addGrassClearZone(ctx, 0, -1.6, 4.4);
  // 자연스럽게 크기·타원 비율·색감에 변주를 준 넓힌 광장 디딤돌 링 (단일 회색 원판 반복 느낌 제거)
  const plazaStonePalette = [0xd6cfc2, 0xc8c2b6, 0xbec1b4, 0xcfc7b8];
  for (let ring = 0; ring < 16; ring += 1) {
    const ang = (ring / 16) * Math.PI * 2 + (hash2(ring * 3.1, 1.7) - 0.5) * 0.08;
    const rad = 4.95 + hash2(ring * 2.3, 4.9) * 0.45;
    const sx = 0.88 + hash2(ring * 5.1, 2.1) * 0.38;
    const sz = 0.78 + hash2(ring * 7.3, 3.3) * 0.34;
    const px = Math.cos(ang) * rad;
    const pz = -1.6 + Math.sin(ang) * rad;
    const py = getTerrainBaseHeight(ctx, px, pz) + 0.022;
    b.addCylinder(
      ring % 3 === 0 ? matStoneDark : matStone,
      [px, py, pz],
      [sx, 0.045, sz],
      [0, ang + hash2(ring, 9.2) * 1.4, 0],
      { color: plazaStonePalette[ring % plazaStonePalette.length], receiveShadow: true },
    );
    addContactShadow(ctx, b, px, pz, sx * 0.56, sz * 0.56, ang);
  }
  // 길드 회관 현관·우물·모닥불·원탁·남측 양쪽 목교로 이어지는 보조 디딤돌
  const accentStones: readonly [number, number, number, number][] = [
    [0.12, -7.85, 0.98, 0.76],
    [-0.32, -6.55, 0.84, 0.68],
    [-3.15, -3.25, 0.80, 0.66],
    [2.85, -0.25, 0.84, 0.70],
    [-6.85, -4.85, 0.82, 0.68],
    [4.95, -3.65, 0.82, 0.66],
    // 광장 남측 → 동/서 중앙 목교 자연 동선 유도 디딤돌
    [1.85, 4.35, 0.86, 0.72],
    [4.05, 5.85, 0.84, 0.68],
    [6.25, 7.15, 0.82, 0.68],
    [-2.15, 4.45, 0.86, 0.72],
    [-5.65, 5.75, 0.84, 0.68],
    [-8.85, 6.85, 0.82, 0.68],
  ];
  for (let si = 0; si < accentStones.length; si += 1) {
    const [ax, az, asx, asz] = accentStones[si]!;
    const ay = getTerrainBaseHeight(ctx, ax, az) + 0.020;
    b.addCylinder(
      matStone,
      [ax, ay, az],
      [asx, 0.042, asz],
      [0, si * 0.95, 0],
      { color: plazaStonePalette[(si + 1) % plazaStonePalette.length], receiveShadow: true },
    );
  }
}

function buildMeadowAmenities(ctx: SceneContext, b: InstancedBucketBuilder, parent: Group): void {
  const { assetRegistry } = ctx.core;
  const { matBark, matPlaster, matRoofBase, matStone, matStoneDark, matTimber, matWaterTile, matWood } = ctx.materials;
  // 석조 소원 우물 (PLAZA_LAYOUT 단일 소스)
  const wx = PLAZA_LAYOUT.well.x;
  const wz = PLAZA_LAYOUT.well.z;
  const wy = getTerrainBaseHeight(ctx, wx, wz);
  if (assetRegistry.hasCustomModel("well")) {
    const wellGroup = new Group();
    wellGroup.position.set(wx, wy, wz);
    assetRegistry.mountSlot({
      slot: "well",
      container: wellGroup,
      onMounted: (instance) => bindWellWater(ctx, instance),
      targetHeight: 2.45,
      requiredForInitialReveal: true,
      mountFallback: () => {},
    });
    parent.add(wellGroup);
  } else {
    b.withFrame(wx, wy, wz, 0, 1, () => {
      b.addCylinder(matStoneDark, [0, 0.09, 0], [1.84, 0.18, 1.84], undefined, { tapered: true, receiveShadow: true });
      b.addCylinder(matStone, [0, 0.44, 0], [1.50, 0.68, 1.50], undefined, { castShadow: true, receiveShadow: true });
      b.addTorus(matStoneDark, [0, 0.78, 0], [1.42, 1.42, 1.42]);
      // 중심 좌표는 유지하고 수면 윗면만 석재 마개(0.78) 위로 드러낸다.
      b.addCylinder(matWaterTile, [0, 0.66, 0], [1.20, 0.26, 1.20]);
      for (const px of [-0.66, 0.66]) {
        b.addBox(matTimber, [px, 1.12, 0], [0.11, 1.35, 0.11]);
      }
      b.addCylinder(matWood, [0, 1.46, 0], [0.14, 1.32, 0.14], [0, 0, Math.PI * 0.5]);
      b.addCylinder(matWood, [0, 1.08, 0], [0.26, 0.22, 0.26], undefined, { tapered: true });
      b.addPitchedRoof(matRoofBase, matPlaster, matTimber, {
        y: 1.76,
        width: 1.62,
        height: 0.62,
        depth: 1.24,
        roofColor: TONE_ROOF_HEX.cerulean,
        includeGableWall: false,
        castShadow: true,
      });
    });
  }
  addContactShadow(ctx, b, wx, wz, 1.35, 1.35);
  addGrassClearZone(ctx, wx, wz, 1.55);
  addCameraOccluder(ctx, wx, wz, 0.95, 2.5);
  ctx.spatial.colliders.push({ x: wx, z: wz, r: 1.02 });

  // 광장 모닥불 (PLAZA_LAYOUT 단일 소스 — Blender 둥근 강돌 화덕·숯불·교차 장작 GLB 우선)
  const fx = PLAZA_LAYOUT.campfire.x;
  const fz = PLAZA_LAYOUT.campfire.z;
  const fy = getTerrainBaseHeight(ctx, fx, fz);
  if (assetRegistry.hasCustomModel("campfire")) {
    const campfireGroup = new Group();
    campfireGroup.position.set(fx, fy, fz);
    assetRegistry.mountSlot({
      slot: "campfire",
      container: campfireGroup,
      scale: 1.0,
      requiredForInitialReveal: true,
      mountFallback: () => {},
    });
    parent.add(campfireGroup);
  } else {
    for (let i = 0; i < 10; i += 1) {
      const a = (i / 10) * Math.PI * 2;
      b.addDodeca(
        i % 2 === 0 ? matStone : matStoneDark,
        [fx + Math.cos(a) * 0.74, fy + 0.08, fz + Math.sin(a) * 0.74],
        [0.42, 0.26, 0.36],
        [a, a * 0.7, 0.2],
        { flat: true, receiveShadow: true },
      );
    }
    for (let l = 0; l < 3; l += 1) {
      b.addCylinder(matBark, [fx, fy + 0.12, fz], [0.18, 0.96, 0.18], [0, (l * Math.PI) / 3 + 0.2, Math.PI * 0.5]);
    }
  }
  registerFlame(ctx, fx, fy + 0.14, fz, 1.0);
  addContactShadow(ctx, b, fx, fz, 1.15, 1.15);
  addGrassClearZone(ctx, fx, fz, 1.70);
  ctx.spatial.colliders.push({ x: fx, z: fz, r: 0.92 });

  addWoodenBench(ctx, b, PLAZA_LAYOUT.benchEast.x, PLAZA_LAYOUT.benchEast.z, PLAZA_LAYOUT.benchEast.rotationY);
  addWoodenBench(ctx, b, PLAZA_LAYOUT.benchSouth.x, PLAZA_LAYOUT.benchSouth.z, PLAZA_LAYOUT.benchSouth.rotationY);

  // 나무 이정표 (PLAZA_LAYOUT 단일 소스)
  addWoodenSignpost(ctx, b, parent, PLAZA_LAYOUT.signpost.x, PLAZA_LAYOUT.signpost.z, PLAZA_LAYOUT.signpost.rotationY, true);
}

/** 중앙 광장 우물 · 모닥불 · 이정표 · 벤치 · 길드 퀘스트 게시판 */
export function buildPlazaCommons(ctx: SceneContext, b: InstancedBucketBuilder, parent: Group): void {
  const { assetRegistry } = ctx.core;
  const {
    matAccentBase, matBrass, matFoliageBase, matIron, matLanternGlass, matParchment, matPlaster,
    matPlasterWarm, matRoofBase, matStone, matStoneDark, matTimber, matWood, matWoodLight,
  } = ctx.materials;
  const { compassGeo, roundtableWoodGeo } = ctx.signage;
  const { pondWaterMesh } = ctx.pond;
  const { windowGroundAnchors } = ctx.architecture;
  const { mailboxAnimGroup, paradeBellMountGroup, questAlertGroup } = ctx.plaza;
  if (!NAVAL_BASE_ENABLED) buildMeadowPaving(ctx, b);

  // 거리의 풍차·우물·벤치·모닥불은 기지 등록부가 불꽃과 충돌체까지 맡는다.
  if (!NAVAL_BASE_ENABLED) buildMeadowAmenities(ctx, b, parent);

  // 기지에서는 서문과 함께 네 시설의 외형만 배칭한다. 표시와 상호작용은 양쪽에서 공유한다.
  // 5. 중앙 광장 3D 길드 퀘스트 게시판 (WORLD_NOTICE_BOARD_POS: 북동쪽 가로등 옆, 풍차 비충돌)
  const nbx = WORLD_NOTICE_BOARD_POS.x;
  const nbz = WORLD_NOTICE_BOARD_POS.z;
  const nby = getTerrainBaseHeight(ctx, nbx, nbz);
  ctx.plaza.questBoardBaseY = nby;
  const nbYaw = NOTICE_BOARD_YAW;
  if (!NAVAL_BASE_ENABLED && assetRegistry.hasCustomModel("quest-board")) {
    const boardGroup = new Group();
    boardGroup.position.set(nbx, nby, nbz);
    boardGroup.rotation.y = nbYaw;
    assetRegistry.mountSlot({
      slot: "quest-board",
      container: boardGroup,
      targetHeight: 2.65,
      requiredForInitialReveal: true,
      mountFallback: () => {},
    });
    parent.add(boardGroup);
  } else if (!NAVAL_BASE_ENABLED) {
    b.withFrame(nbx, nby, nbz, nbYaw, 1, () => {
      // 석조 받침대
      b.addBox(matStone, [0, 0.08, 0], [2.15, 0.16, 0.78], undefined, { receiveShadow: true });
      // 원목 양기둥 + 받침 버팀목
      for (const px of [-0.88, 0.88]) {
        b.addBox(matTimber, [px, 1.12, 0], [0.16, 2.08, 0.16], undefined, { castShadow: true, receiveShadow: true });
        b.addBox(matWood, [px, 0.24, 0], [0.24, 0.20, 0.42]);
      }
      // 게시판 목재 프레임 & 코르크 보드 판
      b.addBox(matTimber, [0, 1.38, 0], [1.82, 1.16, 0.12], undefined, { castShadow: true, receiveShadow: true });
      b.addBox(matWoodLight, [0, 1.38, 0.02], [1.62, 0.96, 0.11]);
      b.addBox(matWood, [0, 0.84, 0.11], [1.74, 0.08, 0.16]);

      // 고정된 종이 의뢰서 4장 + 컬러 왁스 실 핀
      const notices: readonly [number, number, number, number, number, number][] = [
        [-0.46, 1.56, 0.36, 0.42, 0.06, TONE_ROOF_HEX.crimson],
        [0.04, 1.54, 0.38, 0.40, -0.05, TONE_ROOF_HEX.cerulean],
        [0.50, 1.58, 0.34, 0.38, 0.08, TONE_ROOF_HEX.amber],
        [-0.22, 1.10, 0.44, 0.34, -0.04, TONE_ROOF_HEX.moss],
      ];
      for (const [nx, ny, nw, nh, rotZ, pinHex] of notices) {
        b.addBox(matParchment, [nx, ny, 0.09], [nw, nh, 0.02], [0, 0, rotZ]);
        b.addSphere(matAccentBase, [nx, ny + nh * 0.36, 0.11], [0.065, 0.065, 0.065], undefined, { color: pinHex });
      }
      // 우하단 작은 봉인 두루마리 1장
      b.addBox(matParchment, [0.36, 1.12, 0.09], [0.38, 0.36, 0.02], [0, 0, 0.05]);
      b.addSphere(matBrass, [0.36, 1.25, 0.11], [0.07, 0.07, 0.07]);

      // 박공 지붕 차양
      b.addPitchedRoof(matRoofBase, matPlaster, matTimber, {
        y: 2.02,
        width: 2.16,
        height: 0.54,
        depth: 0.96,
        roofColor: TONE_ROOF_HEX.amber,
        includeGableWall: false,
        castShadow: true,
        receiveShadow: true,
      });

      // 상단 황동 등불 (처마 아래 매달림)
      b.addCylinder(matBrass, [0, 2.26, 0.38], [0.06, 0.22, 0.06]);
      b.addCone(matIron, [0, 2.14, 0.38], [0.26, 0.10, 0.26]);
      b.addCylinder(matLanternGlass, [0, 2.00, 0.38], [0.18, 0.22, 0.18]);
      b.addSphere(matBrass, [0, 1.88, 0.38], [0.10, 0.10, 0.10]);
    });
  }
  questAlertGroup.position.set(nbx, nby + 3.05, nbz);
  if (NAVAL_BASE_ENABLED) {
    for (const side of [-1, 1]) addContactShadow(ctx, b, nbx + side * 0.838, nbz, 0.41, 0.33);
  } else {
    addContactShadow(ctx, b, nbx, nbz, 1.25, 0.78, nbYaw);
  }
  addGrassClearZone(ctx, nbx, nbz, 1.55);
  addCameraOccluder(ctx, nbx, nbz, 0.95, 2.7);
  ctx.spatial.colliders.push({ x: nbx, z: nbz, r: 0.88 });

  // 6. 중앙 광장 좌측 앞마당 「함대 소집 종 (Parade Bell)」 목재 종루 + 황금 청동 종 (정면 남쪽 정렬로 양기둥이 종을 깔끔하게 감쌈)
  const pbx = PARADE_BELL_POS.x;
  const pbz = PARADE_BELL_POS.z;
  const pby = getTerrainBaseHeight(ctx, pbx, pbz);
  const pbYaw = 0;
  if (!NAVAL_BASE_ENABLED && assetRegistry.hasCustomModel("parade-bell")) {
    const bellFrameGroup = new Group();
    bellFrameGroup.position.set(pbx, pby, pbz);
    bellFrameGroup.rotation.y = pbYaw;
    assetRegistry.mountSlot({
      slot: "parade-bell",
      container: bellFrameGroup,
      targetHeight: 2.85,
      requiredForInitialReveal: true,
      mountFallback: () => {},
    });
    parent.add(bellFrameGroup);
  } else if (!NAVAL_BASE_ENABLED) {
    b.withFrame(pbx, pby, pbz, pbYaw, 1, () => {
      // 석조 받침대
      b.addBox(matStone, [0, 0.10, 0], [1.46, 0.20, 0.96], undefined, { receiveShadow: true });
      b.addBox(matStoneDark, [0, 0.24, 0], [1.22, 0.10, 0.74], undefined, { receiveShadow: true });
      // 아담한 목재 종루 양기둥 + 버팀목 + 상단 횡목
      for (const px of [-0.52, 0.52]) {
        b.addBox(matTimber, [px, 1.18, 0], [0.15, 1.90, 0.15], undefined, { castShadow: true, receiveShadow: true });
        b.addBox(matWood, [px, 0.42, 0], [0.22, 0.24, 0.44]);
        b.addBox(matWood, [px * 0.74, 1.78, 0], [0.34, 0.08, 0.10], [0, 0, px > 0 ? 0.65 : -0.65]);
      }
      b.addBox(matTimber, [0, 2.02, 0], [1.34, 0.16, 0.18], undefined, { castShadow: true });
      b.addCylinder(matBrass, [0, 1.92, 0], [0.09, 0.16, 0.09]);
      // 종루 미니 박공 지붕 + 상단 황금 장식
      b.addPitchedRoof(matRoofBase, matPlasterWarm, matTimber, {
        y: 2.12,
        width: 1.62,
        height: 0.58,
        depth: 1.08,
        roofColor: TONE_ROOF_HEX.crimson,
        includeGableWall: false,
        castShadow: true,
        receiveShadow: true,
      });
      b.addSphere(matBrass, [0, 2.74, 0], [0.15, 0.15, 0.15]);
      // 종루 처마 아래 소형 황금빛 걸이 등불 (야간 자동 점등, 기존 matLanternGlass 배칭 공유)
      b.addCylinder(matIron, [0.62, 2.02, 0.34], [0.025, 0.14, 0.025]);
      b.addCylinder(matBrass, [0.62, 1.94, 0.34], [0.11, 0.04, 0.11]);
      b.addCylinder(matLanternGlass, [0.62, 1.84, 0.34], [0.09, 0.16, 0.09]);
      b.addCylinder(matBrass, [0.62, 1.74, 0.34], [0.10, 0.035, 0.10]);
    });
  }
  paradeBellMountGroup.position.set(pbx, pby + 1.90, pbz);
  paradeBellMountGroup.rotation.y = pbYaw;
  addContactShadow(ctx, b, pbx, pbz, 0.96, 0.76, pbYaw);
  // 야간 소집종 하부 걸이 등불의 은은한 호박빛 바닥 라이트 풀 (동적 PointLight 미추가, nightFactor 연동)
  windowGroundAnchors.push({
    x: pbx,
    y: pby,
    z: pbz + 0.14,
    yaw: pbYaw,
    width: 3.55,
    depth: 3.25,
  });
  addGrassClearZone(ctx, pbx, pbz, 1.32);
  addCameraOccluder(ctx, pbx, pbz, 0.68, 2.8);
  ctx.spatial.colliders.push({ x: pbx, z: pbz, r: 0.68 });

  // 7. 중앙 광장 「함대 우체통 (Fleet Mailbox)」 지브리풍 빨간 둥근 지붕 우체통 + 동적 깃발/황금 편지
  const mbx = MAILBOX_POS.x;
  const mbz = MAILBOX_POS.z;
  const mby = getTerrainBaseHeight(ctx, mbx, mbz);
  const mbYaw = MAILBOX_YAW;
  if (!NAVAL_BASE_ENABLED && assetRegistry.hasCustomModel("mailbox")) {
    const mailboxGlbGroup = new Group();
    mailboxGlbGroup.position.set(mbx, mby, mbz);
    mailboxGlbGroup.rotation.y = mbYaw;
    assetRegistry.mountSlot({
      slot: "mailbox",
      container: mailboxGlbGroup,
      targetHeight: 1.56,
      requiredForInitialReveal: true,
      mountFallback: () => {},
    });
    parent.add(mailboxGlbGroup);
  } else if (!NAVAL_BASE_ENABLED) {
    b.withFrame(mbx, mby, mbz, mbYaw, 1, () => {
      // 석조 받침 + 원목 기둥 + 사선 받침대
      b.addCylinder(matStone, [0, 0.07, 0], [0.58, 0.14, 0.58], undefined, { tapered: true, receiveShadow: true });
      b.addBox(matTimber, [0, 0.54, 0], [0.15, 0.96, 0.15], undefined, { castShadow: true, receiveShadow: true });
      b.addBox(matWood, [0, 0.98, 0], [0.54, 0.08, 0.70], undefined, { castShadow: true });
      b.addBox(matWood, [0, 0.80, 0.15], [0.10, 0.34, 0.10], [0.58, 0, 0]);
      // 빨간 우체통 하단 몸체 + 둥근 아치 지붕
      b.addBox(matRoofBase, [0, 1.15, 0], [0.46, 0.28, 0.64], undefined, { color: TONE_ROOF_HEX.crimson, castShadow: true, receiveShadow: true });
      b.addCylinder(matRoofBase, [0, 1.29, 0], [0.46, 0.64, 0.46], [Math.PI * 0.5, 0, 0], { color: TONE_ROOF_HEX.crimson, castShadow: true });
      // 정면 투입구 + 황동 손잡이 + 작은 황동 문장
      b.addBox(matIron, [0, 1.24, 0.325], [0.30, 0.06, 0.03]);
      b.addSphere(matBrass, [0, 1.13, 0.335], [0.055, 0.055, 0.055]);
      b.addBox(matBrass, [0, 1.04, 0.325], [0.22, 0.035, 0.025]);
    });
  }
  mailboxAnimGroup.position.set(mbx, mby, mbz);
  mailboxAnimGroup.rotation.y = mbYaw;
  if (NAVAL_BASE_ENABLED) {
    windowGroundAnchors.push({ x: mbx, y: mby, z: mbz, yaw: mbYaw, width: 1.85, depth: 1.65 });
  }
  addContactShadow(ctx, b, mbx, mbz, 0.62, 0.62, mbYaw);
  addGrassClearZone(ctx, mbx, mbz, 0.98);
  addCameraOccluder(ctx, mbx, mbz, 0.42, 1.65);
  ctx.spatial.colliders.push({ x: mbx, z: mbz, r: 0.82 });

  // 8. 중앙 광장 동남쪽 정원 「별빛 연못 (Starlight Pond)」 Blender 강돌 테두리·석등·수련 GLB + 전용 카우스틱 수면
  const spx = STARLIGHT_POND_POS.x;
  const spz = STARLIGHT_POND_POS.z;
  const spy = getTerrainBaseHeight(ctx, spx, spz);
  ctx.pond.pondWaterSurfaceY = spy + 0.155;
  pondWaterMesh.position.set(spx, spy + 0.135, spz);
  pondWaterMesh.updateMatrix();
  pondWaterMesh.updateMatrixWorld(true);
  if (assetRegistry.hasCustomModel("starlight-pond-rim")) {
    const pondRimGroup = new Group();
    pondRimGroup.position.set(spx, spy, spz);
    assetRegistry.mountSlot({
      slot: "starlight-pond-rim",
      container: pondRimGroup,
      scale: 1.0,
      requiredForInitialReveal: true,
      mountFallback: () => {},
    });
    parent.add(pondRimGroup);
  } else {
    b.withFrame(spx, spy, spz, 0, 1, () => {
      b.addCylinder(matStoneDark, [0, 0.04, 0], [3.56, 0.09, 3.38], undefined, { receiveShadow: true });
      for (let i = 0; i < 22; i += 1) {
        const a = (i / 22) * Math.PI * 2;
        const rx = Math.cos(a) * (1.60 + (i % 3 - 1) * 0.04);
        const rz = Math.sin(a) * (1.51 + ((i + 1) % 3 - 1) * 0.04);
        const h = 0.26 + (i % 3) * 0.055;
        b.addDodeca(
          i % 2 === 0 ? matStone : matStoneDark,
          [rx, h * 0.46, rz],
          [0.58 + (i % 2) * 0.09, h, 0.52],
          [0.10 * (i % 3), a, 0.07],
          { flat: true, castShadow: true, receiveShadow: true },
        );
      }
      const lx = 1.24;
      const lz = -1.24;
      b.addCylinder(matStoneDark, [lx, 0.14, lz], [0.46, 0.28, 0.46], undefined, { tapered: true, castShadow: true });
      b.addCylinder(matStone, [lx, 0.48, lz], [0.24, 0.42, 0.24], undefined, { castShadow: true });
      b.addCylinder(matLanternGlass, [lx, 0.80, lz], [0.26, 0.26, 0.26]);
      b.addCone(matStoneDark, [lx, 1.04, lz], [0.54, 0.24, 0.54], undefined, { castShadow: true });
      b.addSphere(matBrass, [lx, 1.18, lz], [0.09, 0.09, 0.09]);
    });
  }
  addContactShadow(ctx, b, spx, spz, 2.05, 1.95);
  addGrassClearZone(ctx, spx, spz, 2.18);
  ctx.spatial.colliders.push({ x: spx, z: spz, r: 1.82 });

  // 9. 중앙 광장 서북쪽 「합동 작전 원탁 파빌리온 (Taskforce Roundtable Pavilion)」 — 동화풍 공예 디테일
  const rtx = WORLD_ROUNDTABLE_POS.x;
  const rtz = WORLD_ROUNDTABLE_POS.z;
  const rty = getTerrainBaseHeight(ctx, rtx, rtz);
  if (!NAVAL_BASE_ENABLED) {
    // 처마와 상판의 장부, 기단·상판 나침반 상감은 재료별로 한 번씩 그린다.
    const roundtableTrim = new Group();
    roundtableTrim.position.set(rtx, rty, rtz);
    roundtableTrim.rotation.y = ROUNDTABLE_YAW;
    const timberTrim = new Mesh(roundtableWoodGeo, matTimber);
    timberTrim.receiveShadow = true;
    roundtableTrim.add(timberTrim, new Mesh(compassGeo, matBrass));
    parent.add(roundtableTrim);
    b.withFrame(rtx, rty, rtz, ROUNDTABLE_YAW, 1, () => {
      // 2단 석조 원형 기단
      b.addCylinder(matStoneDark, [0, 0.08, 0], [4.65, 0.16, 4.65], undefined, { receiveShadow: true });
      b.addCylinder(matStone, [0, 0.20, 0], [4.08, 0.10, 4.08], undefined, { receiveShadow: true });
      // 중앙 원목 작전 원탁 + 양피지 전략 지도 + 황금 나침반 링 + 발광 크리스털
      b.addCylinder(matStoneDark, [0, 0.30, 0], [0.76, 0.10, 0.76], undefined, { receiveShadow: true });
      b.addCylinder(matTimber, [0, 0.60, 0], [0.46, 0.58, 0.46], undefined, { castShadow: true, receiveShadow: true });
      b.addCylinder(matWood, [0, 0.93, 0], [1.82, 0.13, 1.82], undefined, { castShadow: true, receiveShadow: true });
      b.addCylinder(matPlasterWarm, [0, 1.005, 0], [1.34, 0.025, 1.34], undefined, { receiveShadow: true });
      b.addCylinder(matBrass, [0, 1.045, 0], [0.34, 0.06, 0.34]);
      b.addOctahedron(matLanternGlass, [0, 1.196, 0], [0.254, 0.302, 0.254]);
      // 6인용 원탁 쿠션 의자
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        const sx = Math.cos(a) * 1.34;
        const sz = Math.sin(a) * 1.34;
        b.addCylinder(matTimber, [sx, 0.41, sz], [0.30, 0.32, 0.30], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matWood, [sx, 0.56, sz], [0.38, 0.06, 0.38], undefined, { castShadow: true });
        // 쿠션의 윗면이 좌판 안쪽에서 둥글게 좁아지도록 마감한다.
        b.addCylinder(matRoofBase, [sx, 0.62, sz], [0.355, 0.098, 0.355], undefined, {
          tapered: true,
          color: i % 2 === 0 ? TONE_ROOF_HEX.cerulean : TONE_ROOF_HEX.amber,
          castShadow: true,
        });
      }
      // 4개 원목 기둥 + 석조 주춧돌 + 상단 사선 까치발 + 따뜻한 처마 등불
      for (let i = 0; i < 4; i += 1) {
        const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
        const px = Math.cos(a) * 1.76;
        const pz = Math.sin(a) * 1.76;
        b.addCylinder(matStoneDark, [px, 0.36, pz], [0.34, 0.26, 0.34], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matTimber, [px, 1.54, pz], [0.16, 2.24, 0.16], undefined, { castShadow: true });
        b.addCylinder(matBrass, [px, 0.526, pz], [0.215, 0.076, 0.215]);
        b.addBox(matWood, [px, 2.53, pz], [0.27, 0.135, 0.27], [0, -a, 0], { castShadow: true });
        // 기둥에서 양쪽으로 뻗은 까치발이 처마 하단을 받친다.
        for (const side of [-1, 1]) {
          const tangent = side * 0.228;
          b.addBox(matWood, [px - tangent * Math.sin(a), 2.43, pz + tangent * Math.cos(a)],
            [0.09, 0.623, 0.087], [0, -a - Math.PI / 2, -side * 0.828], { castShadow: true });
        }
        b.addBox(matIron, [px * 0.90, 2.58, pz * 0.90], [0.05, 0.18, 0.05]);
        b.addSphere(matLanternGlass, [px * 0.90, 2.42, pz * 0.90], [0.13, 0.16, 0.13]);
      }
      // 처마 목재 링 + 기와 지붕 + 8개 목재 지붕 리브 + 황금 첨탑 피니얼
      b.addCone(matRoofBase, [0, 3.30, 0], [4.46, 1.24, 4.46], undefined, {
        color: TONE_ROOF_HEX.cerulean,
        castShadow: true,
        receiveShadow: true,
      });
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2;
        const rx = Math.cos(a) * 1.15;
        const rz = Math.sin(a) * 1.15;
        b.addBox(matTimber, [rx, 3.322, rz], [0.084, 2.485, 0.088], [0, -a, 1.063], { castShadow: true });
      }
      b.addCylinder(matBrass, [0, 3.98, 0], [0.28, 0.14, 0.28], undefined, { tapered: true });
      b.addOctahedron(matBrass, [0, 4.151, 0], [0.226, 0.253, 0.226]);
      b.addCylinder(matBrass, [0, 4.42, 0], [0.045, 0.46, 0.045]);
    });
  }
  ctx.live.animatedCrystals.push({
    x: rtx,
    y: rty + 1.44,
    z: rtz,
    scale: 0.26,
    phase: 1.7,
    colorHex: TONE_CRYSTAL_HEX.cerulean,
  });
  addContactShadow(ctx, b, rtx, rtz, 2.42, 2.42);
  // 야간 원탁 파고라 내부 기단·외곽 설원의 은은한 호박빛 라이트 풀 (동적 PointLight 미추가, nightFactor 연동)
  // 내부 풀은 상단 석조 기단(y=0.25, 반경 2.04m) 안쪽에, 외곽 풀은 지면(y=0)에 배치해 기단 밖 설원만 부드럽게 물들인다.
  windowGroundAnchors.push({
    x: rtx,
    y: rty + 0.205,
    z: rtz,
    yaw: ROUNDTABLE_YAW,
    width: 3.85,
    depth: 3.85,
  });
  windowGroundAnchors.push({
    x: rtx,
    y: rty,
    z: rtz,
    yaw: ROUNDTABLE_YAW,
    width: 7.45,
    depth: 7.45,
  });
  addGrassClearZone(ctx, rtx, rtz, 2.7);
  addCameraOccluder(ctx, rtx, rtz, 2.0, 4.0, 2.4, "building");
  ctx.spatial.colliders.push({ x: rtx, z: rtz, r: 1.98 });

  if (NAVAL_BASE_ENABLED) return;
  // 10. 광장 흙길 ↔ 초원 경계 자연화 (잔돌·들꽃 포인트 28개, 단일 배칭 0 추가 draw call)
  const borderFloralColors = [0xfef08a, 0xfbcfe8, 0xbae6fd, 0xfed7aa] as const;
  for (let i = 0; i < 28; i += 1) {
    const a = (i / 28) * Math.PI * 2 + 0.17;
    const dist = 7.4 + (i % 4) * 1.15;
    const fx = Math.cos(a) * dist;
    const fz = -1.2 + Math.sin(a) * dist;
    if (isInBrookChannel(fx, fz, 1.4)) continue;
    const fy = getTerrainBaseHeight(ctx, fx, fz);
    if (i % 2 === 0) {
      b.addDodeca(
        i % 4 === 0 ? matStone : matStoneDark,
        [fx, fy + 0.04, fz],
        [0.24 + (i % 3) * 0.06, 0.10, 0.20 + ((i + 1) % 3) * 0.05],
        [0.12, a, 0.08],
        { flat: true, receiveShadow: true },
      );
    } else {
      b.addSphere(matFoliageBase, [fx, fy + 0.09, fz], [0.22, 0.14, 0.22], undefined, { color: 0x67b85a });
      b.addSphere(matRoofBase, [fx + 0.06, fy + 0.17, fz - 0.04], [0.09, 0.09, 0.09], undefined, {
        color: borderFloralColors[i % borderFloralColors.length]!,
      });
    }
  }
}

export function setQuestBoardAlert(ctx: SceneContext, urgentCount: number): void {
  const { questAlertGroup } = ctx.plaza;
  ctx.plaza.questBoardUrgentCount = Math.max(0, urgentCount);
  questAlertGroup.visible = ctx.plaza.questBoardUrgentCount > 0;
}

export function ringParadeBell(ctx: SceneContext): void {
  ctx.plaza.paradeBellRingRemaining = 2.25;
  ctx.plaza.paradeBellRingAge = 0;
}

export function setMailboxUnread(ctx: SceneContext, hasUnread: boolean): void {
  const { mailboxUnreadGroup } = ctx.plaza;
  ctx.plaza.mailboxHasUnread = hasUnread;
  mailboxUnreadGroup.visible = hasUnread;
}

/** 퀘스트 게시판 긴급 알림을 갱신한다. */
export function updateQuestAlert(ctx: SceneContext, frame: SceneFrame): void {
  const { matQuestAlertCrystal, questAlertCrystal, questAlertGroup, questAlertRing } = ctx.plaza;
  const { elapsed, nightFactor } = frame;

  // 중앙 퀘스트 게시판 긴급 알림 크리스탈/링 부유 애니메이션
  if (questAlertGroup.visible) {
    const bob = Math.sin(elapsed * 3.4) * 0.14;
    const pulse = 0.88 + Math.sin(elapsed * 4.8) * 0.16;
    questAlertGroup.position.set(WORLD_NOTICE_BOARD_POS.x, ctx.plaza.questBoardBaseY + 3.08 + bob, WORLD_NOTICE_BOARD_POS.z);
    questAlertCrystal.rotation.y = elapsed * 2.1;
    questAlertRing.scale.set(0.95 * pulse, 0.45, 0.95 * pulse);
    matQuestAlertCrystal.emissiveIntensity = 1.25 + nightFactor * 0.95 + Math.sin(elapsed * 4.8) * 0.25;
  }
}

/** 함대 소집 종 타종을 갱신한다. */
export function updateParadeBell(ctx: SceneContext, frame: SceneFrame): void {
  const { matBronzeBell, paradeBellSwingPivot } = ctx.plaza;
  const { dt, nightFactor } = frame;

  // 중앙 광장 「함대 소집 종 (Parade Bell)」 타종 진자 애니메이션 (2.25초 자연 감쇠)
  if (ctx.plaza.paradeBellRingRemaining > 0) {
    ctx.plaza.paradeBellRingAge += dt;
    ctx.plaza.paradeBellRingRemaining = Math.max(0, ctx.plaza.paradeBellRingRemaining - dt);
    const decay = Math.exp(-ctx.plaza.paradeBellRingAge * 1.25) * Math.min(1, ctx.plaza.paradeBellRingRemaining / 0.35);
    paradeBellSwingPivot.rotation.z = Math.sin(ctx.plaza.paradeBellRingAge * 13.5) * 0.54 * decay;
    matBronzeBell.emissiveIntensity = 0.24 + nightFactor * 0.40 + decay * 0.65;
  } else if (paradeBellSwingPivot.rotation.z !== 0) {
    paradeBellSwingPivot.rotation.z = 0;
    matBronzeBell.emissiveIntensity = 0.24 + nightFactor * 0.40;
  } else {
    matBronzeBell.emissiveIntensity = 0.24 + nightFactor * 0.40;
  }
}

/** 함대 우체통 깃발과 편지를 갱신한다. */
export function updateMailbox(ctx: SceneContext, frame: SceneFrame): void {
  const {
    mailboxEnvelopeWrap, mailboxFlagPivot, mailboxSparks, mailboxUnreadGroup, matMailboxEnvelope, matMailboxFlag,
  } = ctx.plaza;
  const { dt, elapsed, nightFactor } = frame;

  // 중앙 광장 「함대 우체통」 깃발 회전 + 미확인 황금 편지/스파클 부유
  const targetFlagAngle = ctx.plaza.mailboxHasUnread
    ? 0.08 + Math.sin(elapsed * 4.2) * 0.14
    : Math.PI * 0.46;
  ctx.plaza.mailboxFlagAngle += (targetFlagAngle - ctx.plaza.mailboxFlagAngle) * Math.min(1, dt * 8.5);
  mailboxFlagPivot.rotation.x = ctx.plaza.mailboxFlagAngle;
  matMailboxFlag.emissiveIntensity = ctx.plaza.mailboxHasUnread ? 0.45 + nightFactor * 0.40 : 0.12;
  if (mailboxUnreadGroup.visible) {
    const envBob = Math.sin(elapsed * 3.1) * 0.11;
    mailboxEnvelopeWrap.position.set(0, 1.88 + envBob, 0);
    mailboxEnvelopeWrap.rotation.set(0.12 * Math.sin(elapsed * 2.2), elapsed * 1.45, 0.08 * Math.cos(elapsed * 1.9));
    matMailboxEnvelope.emissiveIntensity = 0.55 + nightFactor * 0.65 + Math.sin(elapsed * 4.2) * 0.18;
    for (let i = 0; i < mailboxSparks.length; i += 1) {
      const sp = mailboxSparks[i]!;
      const ang = elapsed * 2.4 + (i / mailboxSparks.length) * Math.PI * 2;
      const rad = 0.28 + Math.sin(elapsed * 3.0 + i * 1.7) * 0.05;
      sp.position.set(Math.cos(ang) * rad, 1.86 + Math.sin(elapsed * 3.6 + i * 2.1) * 0.14, Math.sin(ang) * rad);
      const sc = 0.72 + Math.sin(elapsed * 5.2 + i * 2.0) * 0.28;
      sp.scale.setScalar(sc);
    }
  }
}
