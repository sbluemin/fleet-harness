import { Group, Vector3 } from "three";
import type { RegionStage, RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { distantPavilion, dressing } from "./springs-baths.js";
import {
  COLONIES, DECK, FENCE, FENCE_SPANS, GIANTS, LAMPS, PATHS, POSTS, ROCKS, STEMS,
  distanceToRim, height, onDeck, smooth, waterLevel,
} from "./springs-layout.js";
import { distantMushrooms, mushrooms } from "./springs-mushrooms.js";
import { bathWater, distantSteam, spoutFalls, steam } from "./springs-water.js";

// 근경 셰이더 준비가 끝나 그룹이 보이기 시작할 때 원경을 숨긴다.
const nearRoots = new WeakMap<RegionStageContext, Group>();

function createFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  root.add(distantPavilion(ctx), distantMushrooms(ctx, GIANTS, 14, "stem"), distantMushrooms(ctx, GIANTS, 14, "cap"), distantSteam(ctx));
  return {
    root,
    update() {
      root.visible = !nearRoots.get(ctx)?.visible;
    },
  };
}

function createNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  nearRoots.set(ctx, root);
  const clock = { value: 0 };
  const sun = new Vector3(0, 1, 0);
  const medium = mushrooms(ctx, COLONIES.filter(m => m.h >= 2), 1);
  const small = mushrooms(ctx, COLONIES.filter(m => m.h < 2), 2);
  root.add(
    mushrooms(ctx, GIANTS, 0), medium, small, dressing(ctx),
    bathWater(ctx, clock, sun), spoutFalls(ctx, clock), steam(ctx, clock),
  );
  return {
    root,
    update({ dt, edgeDistance, sunDir }) {
      sun.copy(sunDir);
      const medT = smooth(118, 78, edgeDistance);
      medium.visible = medT > 0.001;
      if (medium.visible) medium.scale.y = 0.02 + 0.98 * medT;
      small.visible = edgeDistance < 36;
      if (!ctx.isReducedMotion()) clock.value += dt;
    },
  };
}

export const springsRegion: WorldRegionDefinition = {
  id: "springs",
  ground: {
    height,
    waterLevel,
    deckHeight: (x, z) => onDeck(x, z) && waterLevel(x, z) !== null ? DECK.y : null,
    surface: (x, z) => onDeck(x, z) ? "wood" : distanceToRim(x, z) < 2 ? "stone" : "grass",
    meadow: (x, z) => smooth(1.8, 5, distanceToRim(x, z)) * 0.76,
    tint(x, z, _y, out) {
      const moss = 0.5 + 0.5 * Math.sin(0.3 * x + Math.sin(z * 0.27)) * Math.cos(z * 0.17);
      const rim = distanceToRim(x, z);
      const bank = smooth(3.5, -0.2, rim);
      out.setRGB(0.10 + 0.23 * moss + 0.29 * bank, 0.39 + 0.25 * moss, 0.12 + 0.15 * bank);
      // 물가 돌과 흙을 벗어난 곳에서만 이끼 잔디의 햇빛을 섞는다.
      const grass = smooth(3.5, 5, rim);
      const sun = 0.5 + 0.5 * Math.cos(0.11 * x - 0.14 * z + Math.sin(x * 0.08) * 1.4);
      out.r += (sun * 0.09 - moss * 0.11) * grass;
      out.g += (sun * 0.13 - 0.05) * grass;
      out.b -= 0.03 * grass;
      // 방향광 그림자 범위 밖에서도 버섯 갓 아래의 그늘을 남긴다.
      let shade = 0;
      for (const m of GIANTS) {
        const d2 = (m.x - x) ** 2 + (m.z - z) ** 2;
        const reach = (m.width * m.h) ** 2;
        if (d2 < reach) shade = Math.max(shade, 1 - smooth(0, reach, d2));
      }
      out.multiplyScalar(1 - 0.54 * shade);
      return 0.92;
    },
  },
  paths: PATHS,
  landmarks: [
    { id: "springs-pavilion", x: DECK.x, z: DECK.z },
    { id: "springs-scarlet-grove", x: -26, z: 2 },
    { id: "springs-upper-bath", x: 6, z: -41 },
  ],
  lamps: LAMPS,
  colliders: [
    ...STEMS.map(({ x, z, width, h }) => ({ x, z, r: width * h * 0.29 })),
    ...LAMPS.map(l => ({ ...l, r: 0.42 })),
    ...ROCKS, ...FENCE, ...POSTS,
    ...FENCE.flatMap(({ x, z }, i) => {
      if (i % (FENCE_SPANS + 1) === 0) return [];
      const prev = FENCE[i - 1]!;
      return [{ x: (prev.x + x) / 2, z: (prev.z + z) / 2, r: 0.13 }];
    }),
    ...[-1, 1].flatMap(s => Array.from({ length: 9 }, (_, i) => ({ x: DECK.x + s * 4.2, z: DECK.z + i - 4, r: 0.12 }))),
  ],
  occluders: [
    ...STEMS.map(({ x, z, width, h }) => ({ x, z, radius: width * h * 0.26, height: h * 0.64, kind: "tree" as const })),
    ...STEMS.filter(m => m.h > 2 && m.h < 12).map(({ x, z, width, h }) => ({
      x, z, radius: h * width * 0.9, minY: h * 0.56, height: h, kind: "tree" as const,
    })),
    { x: DECK.x, z: DECK.z, radius: 5.5, minY: 5.4, height: 9.5, kind: "building" },
    ...POSTS.map(({ x, z }) => ({ x, z, radius: 0.32, height: 6, kind: "prop" as const })),
  ],
  createFar,
  createNear,
};
