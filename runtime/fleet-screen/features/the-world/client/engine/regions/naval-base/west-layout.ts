import { MAILBOX_YAW, NOTICE_BOARD_YAW, ROUNDTABLE_YAW } from "../../plaza-layout.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";
import { wallSetback } from "./woods-layout.js";

type Site = { readonly x: number; readonly z: number };
type Prop = Site & { readonly model: string; readonly yaw?: number; readonly scale?: number };
const { gate, center, radius } = base;
const right = Math.PI / 2;
const spans = {
  Guard: [14, 10, 10.5], House: [18, 11, 12.5], Post: [12, 10, 9],
} as const;
/** Blocks of one size share a plot; the variant letter picks the building on it. */
function quarters(kind: keyof typeof spans, variant: "A" | "B" | "C", x: number, z: number, yaw: number) {
  const model = kind + variant;
  const [width, depth, height] = spans[kind];
  return {
    model, x, z, yaw,
    box: { x0: x - width / 2, x1: x + width / 2, z0: z - depth / 2, z1: z + depth / 2 },
    occluders: [-1, 1].map(side => ({
      x: x + side * width / 4, z, radius: depth / 2, height, kind: "building" as const,
    })),
  };
}

export const barracks = [
  quarters("Guard", "A", 268, -48, right),
  quarters("House", "A", 265, -12.5, -right),
  quarters("Post", "A", 286, -10, -right),
  quarters("House", "B", 276, 17.5, right),
  quarters("Guard", "B", 299, 28, -right),
  quarters("House", "C", 331, 35.5, -right),
];

export const avenue: Prop[] = [
  { model: "Border", x: 373, z: -21.2 },
  { model: "Border", x: 373, z: -11.8 },
];
/** 가로수와 화단. 모델은 greens.ts가 따로 그리고, 충돌과 차폐는 아래에서 함께 잰다. */
export const plantings: Prop[] = [];
for (const side of [-1, 1]) {
  for (const dx of side < 0 ? [9, 18, 29, 40, 48] : [10, 21, 33, 44, 51]) {
    avenue.push({ model: "Lantern", x: gate.x + dx, z: gate.z + side * 5.96 });
  }
  for (const dx of side < 0 ? [12, 24, 33, 49] : [9, 16, 29, 38, 49]) {
    plantings.push({ model: dx === 12 || dx === 33 || dx === 16 ? "Pear" : dx === 24 || dx === 49 ? "Fir" : "Linden", x: gate.x + dx,
      z: gate.z + side * (8.4 + Math.sin(dx)), yaw: dx, scale: 0.91 + 0.19 * Math.cos(dx) });
  }
  for (const dx of side < 0 ? [15, 28, 36, 44] : [12, 21, 26, 34, 45]) {
    plantings.push({ model: "Border", x: gate.x + dx, z: gate.z + side * 7.19, yaw: right });
  }
}
for (const [x, z] of [[286, -52], [299, -53], [281, -48], [298, -48], [282, -42],
  [296, -8], [289, 4], [281, 2], [317, 1], [302, 5], [325, 3], [313, 19], [335, 20]] as const) {
  plantings.push({ model: x % 2 ? "Pear" : "Linden", x, z, yaw: z, scale: 1 + 0.16 * Math.sin(x) });
}
for (const [x, z] of [[284, -45], [293, -53], [296, -50], [287, -40], [296, -12], [305, 3], [316, 2]] as const) {
  plantings.push({ model: "Border", x, z, yaw: z * 0.4 });
}

export const furniture: Prop[] = [
  { model: "Mill", ...base.windmill, yaw: right },
  { model: "Well", ...base.well, yaw: -right },
  { model: "Hearth", ...base.campfire },
  { model: "Seat", ...base.benchEast, yaw: -1.4137 - right },
  { model: "Seat", ...base.benchSouth, yaw: right },
  { model: "Marker", ...base.signpost, yaw: 0.28 + right },
  { model: "Court", ...base.snowman },
];

// The three facades face local -X. The table is authored on the seat axes.
export const fixtures: Prop[] = [
  { model: "Board", ...base.noticeBoard, yaw: right + NOTICE_BOARD_YAW },
  { model: "Belfry", ...base.paradeBell, yaw: right },
  { model: "Postbox", ...base.mailbox, yaw: right + MAILBOX_YAW },
  { model: "Council", ...base.roundtable, yaw: ROUNDTABLE_YAW },
];

// The entrance mesh stops at its towers. 9m wall sections follow chords of the
// same circle, meeting at their end faces.
const wallRadius = radius - 1.8;
const point = (angle: number) => {
  const reach = wallRadius + wallSetback(angle);
  return { x: center.x - reach * Math.cos(angle), z: center.z + reach * Math.sin(angle) };
};
const angleAt = (z: number) => Math.asin((z - center.z) / wallRadius);
export const curtain: (Site & { model: string; yaw: number; width: number })[] = [];
const walls: (Site & { r: number })[] = [];
for (const side of [-1, 1]) {
  const start = angleAt(gate.z + side * 14);
  const end = side * right;
  const count = Math.ceil(Math.abs(end - start) * wallRadius / 9);
  const step = (end - start) / count;
  for (let i = 0; i < count; i++) {
    const a = point(start + i * step);
    const b = point(start + (i + 1) * step);
    const yaw = Math.atan2((b.x - a.x) * Math.sign(step), (b.z - a.z) * Math.sign(step));
    // Banners, creeper and stores take turns along the wall.
    curtain.push({ model: "Curtain" + "ABC"[i % 3], x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, yaw, width: Math.hypot(a.x - b.x, a.z - b.z) });
  }
  const from = angleAt(gate.z + side * 14);
  const samples = Math.ceil(Math.abs(end - from) * wallRadius / 1.65);
  for (let i = 0; i <= samples; i++) {
    walls.push({ ...point(from + (end - from) * i / samples), r: 1.88 });
  }
}
const towers = [-10.6, 10.6].map(dz => ({ x: gate.x, z: gate.z + dz, r: 5.45 }));
const landmarks = [
  { ...base.windmill, r: 1.9, height: 9.5 }, { ...base.well, r: 1.02, height: 2.5 },
  { ...base.campfire, r: 0.82, height: 0.5 }, { ...base.signpost, r: 0.24, height: 2.6 },
];
const gardens = [...avenue, ...plantings].flatMap(({ model, x, z, yaw = 0 }) => model === "Border"
  ? [-1, 0, 1].map(t => ({ x: x + Math.sin(yaw) * t, z: z + Math.cos(yaw) * t, r: 0.72 }))
  : [{ x, z, r: model === "Lantern" ? 0.28 : 0.33 }]);
export const westBounds = {
  footprints: barracks.map(b => b.box),
  colliders: [...towers, ...walls, ...landmarks, ...gardens,
    ...[-0.5, 0.5].flatMap(t => [
      { ...base.benchEast, z: base.benchEast.z + t, r: 0.32 },
      { ...base.benchSouth, x: base.benchSouth.x + t, r: 0.32 },
    ])],
  occluders: [
    ...barracks.flatMap(b => b.occluders),
    ...towers.map(({ x, z, r }) => ({ x, z, radius: r, height: 21, kind: "building" as const })),
    ...walls.filter((_, i) => i % 2 === 0).map(({ x, z }) => ({ x, z, radius: 2.24, height: 7.6, kind: "wall" as const })),
    ...landmarks.map(({ x, z, r, height }) => ({ x, z, radius: r, height, kind: "prop" as const })),
    ...plantings.filter(p => p.model !== "Border").map(({ x, z }) =>
      ({ x, z, radius: 1.42, minY: 1.7, height: 5.3, kind: "tree" as const })),
    { ...gate, radius: 4.6, minY: 9.6, height: 15, kind: "gate" as const },
  ],
};
