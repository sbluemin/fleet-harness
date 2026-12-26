import {
  BoxGeometry,
  CircleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
} from "three";

export interface HideSeekPropsHandle {
  readonly root: Group;
  setRustleTarget(worldX: number, worldY: number, worldZ: number, active: boolean): void;
  update(elapsed: number, playerX: number, playerZ: number, reducedMotion: boolean): void;
  dispose(): void;
}

interface PetalParticle {
  readonly mesh: Mesh;
  readonly angleOffset: number;
  readonly radius: number;
  readonly baseHeight: number;
  readonly speed: number;
}

const PETAL_COUNT = 8;
const RUSTLE_VISIBLE_DIST_SQ = 20 * 20;

/**
 * Builds the Sunflower Farm hide-and-seek signpost and a tiny zero-GC pool
 * of rustling golden sunflower petals around the active hiding spot.
 */
export function createHideSeekProps(
  signX: number,
  signY: number,
  signZ: number,
): HideSeekPropsHandle {
  const root = new Group();
  root.name = "activity-sunflower-hide-seek";

  const geometries: { dispose(): void }[] = [];
  const materials: { dispose(): void }[] = [];
  const trackGeo = <T extends { dispose(): void }>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends { dispose(): void }>(m: T): T => {
    materials.push(m);
    return m;
  };

  // Wooden farm signpost with sunflower badge and gently waving cloth pennant
  const signGroup = new Group();
  signGroup.position.set(signX, signY, signZ);
  signGroup.rotation.y = Math.PI * 0.25;

  const woodMat = trackMat(new MeshStandardMaterial({ color: 0x7c4a26, roughness: 0.88 }));
  const boardMat = trackMat(new MeshStandardMaterial({ color: 0xe6b566, roughness: 0.8 }));
  const petalMat = trackMat(
    new MeshStandardMaterial({ color: 0xffd226, roughness: 0.55, side: DoubleSide }),
  );
  const seedMat = trackMat(new MeshStandardMaterial({ color: 0x5c2b16, roughness: 0.85 }));
  const pennantMat = trackMat(
    new MeshStandardMaterial({ color: 0x16808a, roughness: 0.65, side: DoubleSide }),
  );

  const post = new Mesh(trackGeo(new CylinderGeometry(0.11, 0.14, 2.25, 7)), woodMat);
  post.position.y = 1.12;
  post.castShadow = true;
  post.receiveShadow = true;
  signGroup.add(post);

  const board = new Mesh(trackGeo(new BoxGeometry(1.18, 0.58, 0.12)), boardMat);
  board.position.set(0.08, 1.72, 0);
  board.castShadow = true;
  signGroup.add(board);

  // Painted sunflower medallion on both faces of the signpost
  const flowerDiskGeo = trackGeo(new CircleGeometry(0.24, 10));
  const seedDiskGeo = trackGeo(new CircleGeometry(0.12, 8));
  for (const side of [-1, 1] as const) {
    const flower = new Mesh(flowerDiskGeo, petalMat);
    flower.position.set(-0.24, 1.72, side * 0.068);
    if (side < 0) flower.rotation.y = Math.PI;
    signGroup.add(flower);

    const seed = new Mesh(seedDiskGeo, seedMat);
    seed.position.set(-0.24, 1.72, side * 0.072);
    if (side < 0) seed.rotation.y = Math.PI;
    signGroup.add(seed);
  }

  // Little pennant fluttering at the top of the post
  const pennantPivot = new Group();
  pennantPivot.position.set(0.08, 2.15, 0);
  const pennant = new Mesh(trackGeo(new PlaneGeometry(0.68, 0.28)), pennantMat);
  pennant.position.set(0.34, 0, 0);
  pennantPivot.add(pennant);
  signGroup.add(pennantPivot);

  root.add(signGroup);

  // Tiny pre-allocated pool of rustling sunflower petals at the active hiding spot
  const rustleGroup = new Group();
  rustleGroup.visible = false;
  const rustlePetalGeo = trackGeo(new PlaneGeometry(0.22, 0.13));
  const petals: PetalParticle[] = [];
  for (let i = 0; i < PETAL_COUNT; i += 1) {
    const mesh = new Mesh(rustlePetalGeo, petalMat);
    rustleGroup.add(mesh);
    petals.push({
      mesh,
      angleOffset: (i / PETAL_COUNT) * Math.PI * 2,
      radius: 0.45 + (i % 3) * 0.28,
      baseHeight: 0.9 + (i % 4) * 0.22,
      speed: 1.6 + (i % 3) * 0.45,
    });
  }
  root.add(rustleGroup);

  let rustleActive = false;
  let rustleX = 0;
  let rustleZ = 0;

  return {
    root,
    setRustleTarget(worldX, worldY, worldZ, active) {
      rustleActive = active;
      rustleX = worldX;
      rustleZ = worldZ;
      rustleGroup.position.set(worldX, worldY, worldZ);
      rustleGroup.visible = false;
    },
    update(elapsed, playerX, playerZ, reducedMotion) {
      if (!reducedMotion) {
        pennantPivot.rotation.y = Math.sin(elapsed * 2.4) * 0.22;
      }
      if (!rustleActive) {
        if (rustleGroup.visible) rustleGroup.visible = false;
        return;
      }
      const dx = playerX - rustleX;
      const dz = playerZ - rustleZ;
      const inRange = dx * dx + dz * dz <= RUSTLE_VISIBLE_DIST_SQ;
      rustleGroup.visible = inRange;
      if (!inRange) return;

      for (let i = 0; i < petals.length; i += 1) {
        const p = petals[i]!;
        const t = reducedMotion ? i * 0.4 : elapsed * p.speed + p.angleOffset;
        const lift = (Math.sin(t * 1.35) * 0.5 + 0.5) * 0.65;
        const r = p.radius + Math.sin(t * 0.9) * 0.16;
        p.mesh.position.set(
          Math.cos(p.angleOffset + t * 0.45) * r,
          p.baseHeight + lift,
          Math.sin(p.angleOffset + t * 0.45) * r,
        );
        p.mesh.rotation.set(t * 0.8, t * 1.1, Math.sin(t) * 0.5);
      }
    },
    dispose() {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
