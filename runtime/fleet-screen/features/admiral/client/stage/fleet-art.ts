/**
 * 함선 6종(전함·순양함·구축함·항공모함·감시함·수송함) 절차 생성 스프라이트 시트.
 *
 * 각 채널의 역할:
 * - R: 재질 밝기(albedo)
 * - G: 자체 발광 불빛(함교 창, 갑판등, 마스트등)
 * - B: 사령관 정체성 색띠가 들어갈 마스크
 * - A: 선체·구조물 실루엣 알파
 *
 * 실제 조명·역광·안개·반영은 `harbor-scene.ts` WebGL2 셰이더가 계산한다.
 */

export const FLEET_SHIP_W = 1600;
export const FLEET_SHIP_H = 520;
/** 흘수선(수면 위치, 0..FLEET_SHIP_H). */
export const FLEET_SHIP_WL = 446;

export const FLEET_SHIP_CLASS = {
  battleship: 0,
  cruiser: 1,
  destroyer: 2,
  carrier: 3,
  picket: 4,
  transport: 5,
} as const;

export type FleetShipClass = keyof typeof FLEET_SHIP_CLASS;

export const FLEET_SHIP_CLASS_COUNT = 6;

/** 함종별 예포 포구 좌표([가로 비율 0..1, 원본 세로 px]). */
export const FLEET_GUN_ORIGINS: readonly (readonly [number, number])[] = [
  [0.897, 327],
  [0.795, 301],
  [0.82, 330],
  [0.8, 300],
  [0.86, 330],
  [0.78, 320],
];

/** 사령관/태스크포스 식별자에서 함종(0..5)을 결정론적으로 고르게 배정한다. */
export function shipLayerForKey(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  return (hash >>> 0) % FLEET_SHIP_CLASS_COUNT;
}

interface DrawOps {
  poly: (p: readonly (readonly [number, number])[], v: number, v2?: number) => void;
  box: (x: number, y: number, w: number, h: number, v?: number, slant?: number) => void;
  line: (p: readonly (readonly [number, number])[], v?: number, w?: number) => void;
  win: (x: number, y: number, w: number, n: number, size?: number, on?: number) => void;
  lamp: (x: number, y: number, r?: number, v?: number) => void;
  band: (x: number, y: number, w: number, h: number) => void;
  rail: (x0: number, x1: number, y: number, y1?: number) => void;
  turret: (x: number, y: number, s?: number, dir?: number) => void;
  gun: (x: number, y: number, s?: number, dir?: number) => void;
  funnel: (x: number, y: number, w: number, h: number, rake?: number) => void;
  mast: (x: number, y: number, h: number, yard?: number) => void;
  lattice: (x: number, y: number, w: number, h: number) => void;
  radar: (x: number, y: number, w: number, h: number) => void;
  boat: (x: number, y: number) => void;
  wire: (x0: number, y0: number, x1: number, y1: number) => void;
  hull: (deck: readonly (readonly [number, number])[], v?: number) => void;
  ports: (x0: number, x1: number, y: number, n: number) => void;
  anchor: (x: number, y: number) => void;
}

function buildSheet(draw: (o: DrawOps) => void): ImageData {
  const W = FLEET_SHIP_W;
  const H = FLEET_SHIP_H;
  const WL = FLEET_SHIP_WL;
  const mk = () => {
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D 캔버스 컨텍스트를 만들 수 없습니다");
    return ctx;
  };
  const a = mk();
  const e = mk();
  const t = mk();
  let seed = 11;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const gray = (v: number) => {
    const n = Math.round(Math.max(0, Math.min(1, v)) * 255);
    return `rgb(${n} ${n} ${n})`;
  };

  const o: DrawOps = {
    poly(p, v, v2 = v * 0.72) {
      const ys = p.map((q) => q[1]);
      const g = a.createLinearGradient(0, Math.min(...ys), 0, Math.max(...ys));
      g.addColorStop(0, gray(v));
      g.addColorStop(1, gray(v2));
      a.fillStyle = g;
      a.beginPath();
      p.forEach(([x, y], i) => {
        if (i) a.lineTo(x, y);
        else a.moveTo(x, y);
      });
      a.closePath();
      a.fill();
    },
    box(x, y, w, h, v = 0.5, slant = 0) {
      o.poly(
        [
          [x + slant, y],
          [x + w - slant * 0.4, y],
          [x + w, y + h],
          [x, y + h],
        ],
        v,
      );
      a.fillStyle = gray(v * 1.55);
      a.fillRect(x + slant, y, w - slant * 1.4, 1.8);
      a.fillStyle = "rgb(0 0 0 / 30%)";
      a.fillRect(x, y + h - 2.5, w, 2.5);
    },
    line(p, v = 0.3, w = 1.8) {
      a.strokeStyle = gray(v);
      a.lineWidth = w;
      a.beginPath();
      p.forEach(([x, y], i) => {
        if (i) a.lineTo(x, y);
        else a.moveTo(x, y);
      });
      a.stroke();
    },
    win(x, y, w, n, size = 4, on = 0.8) {
      const s = w / n;
      for (let i = 0; i < n; i += 1) {
        a.fillStyle = gray(0.1);
        a.fillRect(x + i * s, y, s * 0.62, size);
        if (rnd() < on) {
          e.fillStyle = gray(0.55 + rnd() * 0.45);
          e.fillRect(x + i * s, y, s * 0.62, size);
        }
      }
    },
    lamp(x, y, r = 3, v = 1) {
      e.fillStyle = gray(v);
      e.beginPath();
      e.arc(x, y, r, 0, 7);
      e.fill();
      a.fillStyle = gray(0.5);
      a.beginPath();
      a.arc(x, y, r, 0, 7);
      a.fill();
    },
    band(x, y, w, h) {
      t.fillStyle = "#fff";
      t.fillRect(x, y, w, h);
    },
    rail(x0, x1, y, y1 = y) {
      a.strokeStyle = gray(0.3);
      a.lineWidth = 1.2;
      a.beginPath();
      a.moveTo(x0, y - 11);
      a.lineTo(x1, y1 - 11);
      a.moveTo(x0, y - 6);
      a.lineTo(x1, y1 - 6);
      for (let x = x0; x <= x1; x += 13) {
        const k = y + ((y1 - y) * (x - x0)) / (x1 - x0);
        a.moveTo(x, k);
        a.lineTo(x, k - 11);
      }
      a.stroke();
    },
    turret(x, y, s = 1, dir = 1) {
      const X = (d: number) => x + d * s * dir;
      o.poly(
        [
          [X(-44), y],
          [X(-40), y - 25 * s],
          [X(18), y - 28 * s],
          [X(44), y - 11 * s],
          [X(44), y],
        ],
        0.55,
      );
      a.fillStyle = gray(0.8);
      a.fillRect(Math.min(X(-40), X(18)), y - 27 * s, 58 * s, 1.8);
      for (let i = 0; i < 3; i += 1) {
        a.lineWidth = 5.2 * s;
        a.strokeStyle = gray(0.46 - i * 0.07);
        a.beginPath();
        a.moveTo(X(34), y - 14 * s - i * 2.2);
        a.lineTo(X(134 - i * 7), y - 27 * s - i * 2.6);
        a.stroke();
      }
      o.box(x - 32 * s, y, 64 * s, 9 * s, 0.3);
    },
    gun(x, y, s = 1, dir = 1) {
      const X = (d: number) => x + d * s * dir;
      o.poly(
        [
          [X(-15), y],
          [X(-12), y - 14 * s],
          [X(8), y - 15 * s],
          [X(15), y - 5 * s],
          [X(15), y],
        ],
        0.52,
      );
      o.line(
        [
          [X(10), y - 8 * s],
          [X(48), y - 16 * s],
        ],
        0.42,
        3 * s,
      );
    },
    funnel(x, y, w, h, rake = 14) {
      o.poly(
        [
          [x + rake, y],
          [x + w + rake, y],
          [x + w, y + h],
          [x, y + h],
        ],
        0.5,
        0.3,
      );
      a.fillStyle = gray(0.12);
      a.fillRect(x + rake - 2, y - 6, w + 4, 9);
      const k = 0.24;
      o.band(x + rake * (1 - k) + 1, y + h * k, w - 2, h * 0.16);
      for (let i = 1; i < 4; i += 1) {
        o.line(
          [
            [x + rake + (w * i) / 4, y + 4],
            [x + (w * i) / 4, y + h],
          ],
          0.24,
          1,
        );
      }
    },
    mast(x, y, h, yard = 44) {
      o.line([[x, y], [x, y - h]], 0.42, 4);
      o.line([[x - 13, y], [x, y - h * 0.62], [x + 13, y]], 0.32, 2.2);
      for (const [k, w] of [[0.72, yard], [0.86, yard * 0.7]] as const) {
        o.line([[x - w, y - h * k], [x + w, y - h * k]], 0.4, 2.2);
      }
      o.lamp(x, y - h, 3.5);
    },
    lattice(x, y, w, h) {
      o.line([[x, y], [x + w * 0.36, y - h], [x + w * 0.64, y - h], [x + w, y]], 0.42, 3);
      for (let i = 0; i < 6; i += 1) {
        const k = i / 6;
        const k2 = (i + 1) / 6;
        const l = (q: number) => x + w * 0.36 * q;
        const r = (q: number) => x + w - w * 0.36 * q;
        o.line([[l(k), y - h * k], [r(k2), y - h * k2]], 0.3, 1.5);
        o.line([[r(k), y - h * k], [l(k2), y - h * k2]], 0.3, 1.5);
      }
    },
    radar(x, y, w, h) {
      a.strokeStyle = gray(0.5);
      a.lineWidth = 1.5;
      for (let i = 0; i <= 6; i += 1) {
        a.beginPath();
        a.moveTo(x + (w * i) / 6, y);
        a.lineTo(x + (w * i) / 6 + 3, y - h);
        a.stroke();
      }
      o.line([[x, y], [x + w, y]], 0.5, 2);
      o.line([[x + 3, y - h], [x + w + 3, y - h]], 0.55, 2);
      o.line([[x + 1, y - h / 2], [x + w + 1, y - h / 2]], 0.45, 1.5);
    },
    boat(x, y) {
      o.poly([[x, y], [x + 46, y], [x + 40, y + 11], [x + 6, y + 11]], 0.62);
      o.line([[x + 5, y], [x + 5, y - 13], [x + 16, y - 16]], 0.35, 2);
      o.line([[x + 41, y], [x + 41, y - 13], [x + 30, y - 16]], 0.35, 2);
    },
    wire(x0, y0, x1, y1) {
      a.strokeStyle = gray(0.2);
      a.lineWidth = 0.9;
      a.beginPath();
      a.moveTo(x0, y0);
      a.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + 16, x1, y1);
      a.stroke();
    },
    hull(deck, v = 0.36) {
      const first = deck[0]!;
      const last = deck[deck.length - 1]!;
      const x0 = first[0];
      const x1 = last[0];
      const top = Math.min(...deck.map((d) => d[1]));
      const g = a.createLinearGradient(0, top, 0, H);
      g.addColorStop(0, gray(v * 1.18));
      g.addColorStop(0.45, gray(v * 0.8));
      g.addColorStop(1, gray(v * 0.4));
      a.fillStyle = g;
      a.beginPath();
      a.moveTo(x0 + 26, H - 34);
      a.lineTo(x0, first[1]);
      for (const [x, y] of deck) a.lineTo(x, y);
      a.quadraticCurveTo(x1 - 34, WL - 30, x1 - 62, H - 34);
      a.closePath();
      a.fill();
      a.save();
      a.clip();
      for (let i = 0; i < 90; i += 1) {
        a.fillStyle = `rgb(${rnd() < 0.5 ? "0 0 0" : "255 255 255"} / ${rnd() * 6}%)`;
        a.fillRect(x0 + rnd() * (x1 - x0), top + rnd() * (WL - top), 40 + rnd() * 90, 10 + rnd() * 26);
      }
      for (let y = top + 24; y < WL; y += 23) {
        a.fillStyle = "rgb(0 0 0 / 22%)";
        a.fillRect(x0, y, x1 - x0, 1.2);
      }
      for (let i = 0; i < 26; i += 1) {
        const x = x0 + rnd() * (x1 - x0);
        const g2 = a.createLinearGradient(0, top + 24, 0, WL);
        g2.addColorStop(0, "rgb(0 0 0 / 26%)");
        g2.addColorStop(1, "transparent");
        a.fillStyle = g2;
        a.fillRect(x, top + 24, 2 + rnd() * 5, WL - top);
      }
      a.fillStyle = "rgb(0 0 0 / 62%)";
      a.fillRect(x0, WL - 13, x1 - x0, 60);
      a.restore();
      a.strokeStyle = gray(v * 2.1);
      a.lineWidth = 2.4;
      a.beginPath();
      deck.forEach(([x, y], i) => {
        if (i) a.lineTo(x, y);
        else a.moveTo(x, y);
      });
      a.stroke();
    },
    ports(x0, x1, y, n) {
      for (let i = 0; i < n; i += 1) {
        const x = x0 + ((x1 - x0) * i) / n;
        a.fillStyle = gray(0.1);
        a.beginPath();
        a.arc(x, y, 2.6, 0, 7);
        a.fill();
        if (rnd() < 0.55) {
          e.fillStyle = gray(0.4 + rnd() * 0.5);
          e.beginPath();
          e.arc(x, y, 2.3, 0, 7);
          e.fill();
        }
      }
    },
    anchor(x, y) {
      o.line([[x, y], [x + 3, y + 22]], 0.14, 5);
      o.line([[x - 9, y + 17], [x + 3, y + 25], [x + 14, y + 16]], 0.14, 4);
    },
  };

  draw(o);
  const A = a.getImageData(0, 0, W, H);
  const E = e.getImageData(0, 0, W, H).data;
  const T = t.getImageData(0, 0, W, H).data;
  const d = A.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i + 1] = Math.round((E[i]! * E[i + 3]!) / 255);
    d[i + 2] = T[i + 3]!;
    d[i + 3] = Math.max(d[i + 3]!, E[i + 3]!);
  }
  return A;
}

const DRAW_SHIPS: readonly ((o: DrawOps) => void)[] = [
  /* 전함 */
  (o) => {
    const D = [[70, 382], [420, 384], [900, 380], [1240, 366], [1530, 338]] as const;
    o.hull(D, 0.37); o.ports(200, 1180, 412, 40); o.anchor(1440, 366); o.rail(80, 360, 383); o.rail(1180, 1500, 368, 342);
    o.box(420, 352, 720, 32, 0.46); o.win(440, 362, 660, 46, 4); o.turret(250, 376, 1.05, -1); o.turret(1290, 356, 1.08); o.turret(1130, 330, 1.08); o.box(1076, 330, 110, 24, 0.42);
    o.box(470, 322, 210, 32, 0.5, 6); o.turret(505, 322, 0.84, -1); o.box(610, 288, 90, 36, 0.48, 5); o.win(620, 298, 70, 6); o.lattice(622, 290, 62, 118); o.lamp(653, 170, 3.5); o.radar(628, 176, 44, 24);
    o.funnel(716, 238, 64, 116, 18); o.funnel(806, 232, 64, 122, 18); for (const x of [560, 700, 780, 880]) o.gun(x, 352, 0.9, x < 700 ? -1 : 1);
    o.box(888, 300, 190, 54, 0.5, 6); o.win(900, 312, 164, 15); o.win(900, 332, 164, 15); o.box(908, 258, 142, 44, 0.53, 8); o.win(922, 268, 116, 11); o.box(922, 218, 112, 42, 0.5, 10); o.win(938, 228, 88, 9, 5, 1); o.box(934, 182, 88, 38, 0.54, 10); o.win(948, 191, 66, 7, 5, 1); o.box(916, 172, 122, 11, 0.6); o.box(950, 138, 56, 36, 0.5, 7); o.box(934, 128, 88, 11, 0.62); o.mast(978, 130, 92, 40); o.radar(954, 122, 46, 20);
    o.boat(720, 330); o.boat(560, 306); o.wire(978, 50, 654, 172); o.wire(654, 172, 90, 372); o.wire(978, 60, 1500, 332); o.line([[84, 382], [84, 330]], 0.4, 2.5);
  },
  /* 순양함 */
  (o) => {
    const D = [[90, 388], [600, 388], [980, 380], [1290, 358], [1520, 330]] as const;
    o.hull(D, 0.4); o.ports(180, 1240, 414, 46); o.anchor(1430, 358); o.rail(96, 380, 388); o.rail(1220, 1494, 364, 334);
    o.turret(270, 382, 0.84, -1); o.turret(410, 356, 0.84, -1); o.box(366, 356, 96, 32, 0.42); o.turret(1300, 350, 0.86); o.turret(1168, 326, 0.86); o.box(1116, 326, 100, 48, 0.42);
    o.box(500, 348, 610, 40, 0.48); o.win(520, 360, 560, 40); o.funnel(716, 206, 104, 142, 30); o.line([[780, 206], [826, 176], [838, 206]], 0.4, 6); o.funnel(604, 252, 54, 96, 16);
    o.box(520, 306, 90, 44, 0.5, 5); o.lattice(536, 306, 54, 134); o.radar(540, 176, 48, 22); o.lamp(562, 166, 3.5); for (const x of [660, 850, 940]) o.gun(x, 348, 0.9);
    o.box(880, 296, 190, 54, 0.52, 7); o.win(894, 308, 164, 15); o.win(894, 326, 164, 15); o.box(900, 246, 146, 52, 0.55, 12); o.win(920, 258, 118, 11, 5, 1); o.box(918, 212, 104, 36, 0.52, 10); o.win(936, 222, 78, 8, 5, 1); o.box(902, 202, 136, 11, 0.62); o.mast(958, 204, 118, 46); o.radar(930, 196, 40, 22);
    o.boat(668, 318); o.boat(840, 318); o.wire(958, 90, 564, 170); o.wire(564, 170, 110, 380); o.wire(958, 100, 1490, 324);
  },
  /* 구축함 */
  (o) => {
    const D = [[170, 398], [760, 398], [940, 396], [960, 370], [1230, 356], [1440, 330]] as const;
    o.hull(D, 0.42); o.ports(260, 1140, 418, 34); o.anchor(1350, 356); o.rail(180, 420, 398); o.rail(1180, 1420, 358, 334);
    o.gun(290, 394, 1.7, -1); o.gun(420, 366, 1.7, -1); o.box(388, 366, 74, 32, 0.44); o.gun(1210, 352, 1.8); o.gun(1096, 324, 1.8); o.box(1060, 324, 84, 42, 0.44);
    o.box(500, 362, 430, 36, 0.5); o.win(520, 372, 380, 26); o.box(566, 344, 110, 12, 0.4); o.line([[570, 344], [676, 334]], 0.5, 7); o.box(720, 344, 90, 12, 0.4);
    o.funnel(610, 254, 56, 108, 26); o.funnel(748, 246, 60, 116, 28); o.box(476, 330, 84, 34, 0.5, 5); o.lattice(490, 330, 46, 92); o.lamp(513, 236, 3.5);
    o.box(872, 318, 168, 50, 0.54, 10); o.win(890, 330, 140, 13); o.box(888, 276, 132, 44, 0.56, 16); o.win(910, 286, 104, 10, 5, 1); o.box(880, 266, 146, 11, 0.63); o.mast(916, 268, 134, 42); o.radar(890, 256, 44, 22); o.box(956, 246, 40, 21, 0.5, 4);
    o.boat(682, 336); o.wire(916, 138, 514, 238); o.wire(514, 238, 190, 390); o.wire(916, 148, 1410, 326);
  },
  /* 항공모함 */
  (o) => {
    const D = [[60, 372], [300, 372], [1250, 366], [1470, 356]] as const;
    o.hull(D, 0.32); o.ports(140, 1260, 420, 50); o.anchor(1392, 386);
    o.poly([[24, 318], [1560, 306], [1572, 316], [1488, 344], [110, 350], [24, 334]], 0.5, 0.26); o.line([[24, 318], [1560, 306]], 0.95, 3); for (let x = 130; x < 1420; x += 62) o.line([[x, 346], [x + 20, 372]], 0.26, 4); o.win(180, 356, 1180, 60, 5, 0.62); o.box(260, 344, 180, 20, 0.38); o.box(640, 342, 220, 22, 0.38); o.box(1080, 340, 160, 22, 0.38);
    o.box(850, 262, 250, 50, 0.52, 4); o.win(862, 274, 226, 18); o.win(862, 292, 226, 18); o.box(880, 214, 190, 50, 0.55, 8); o.win(894, 226, 164, 14, 5, 1); o.box(930, 176, 118, 40, 0.53, 9); o.win(946, 187, 92, 9, 5, 1); o.box(914, 166, 146, 11, 0.63); o.funnel(836, 166, 70, 100, 12); o.mast(990, 168, 130, 52); o.radar(1024, 160, 50, 28); o.radar(940, 160, 40, 22); o.lattice(1080, 262, 34, 74);
    for (let i = 0; i < 7; i += 1) {
      const x = 150 + i * 92;
      const y = 315 - i * 0.72;
      o.poly([[x, y - 7], [x + 14, y - 15], [x + 58, y - 13], [x + 72, y - 8], [x + 60, y - 4], [x + 8, y - 3]], 0.46);
      o.line([[x + 4, y - 9], [x - 4, y - 25], [x + 9, y - 24]], 0.44, 4);
      o.line([[x + 30, y - 12], [x + 36, y - 27]], 0.4, 4);
    }
    for (let x = 60; x < 1540; x += 74) o.lamp(x, 321 - x * 0.0075, 1.9, 0.8); o.wire(990, 44, 1096, 190);
  },
  /* 감시함 */
  (o) => {
    const D = [[130, 390], [640, 390], [1000, 382], [1270, 360], [1480, 332]] as const;
    o.hull(D, 0.41); o.ports(220, 1210, 416, 40); o.anchor(1390, 360); o.rail(136, 420, 390); o.rail(1210, 1456, 364, 336); o.gun(1240, 356, 1.7);
    o.box(430, 348, 740, 42, 0.5); o.win(450, 360, 690, 48); o.box(480, 300, 210, 50, 0.52, 5); o.win(494, 312, 180, 14); o.lattice(500, 300, 100, 190); o.radar(494, 116, 116, 52); o.lamp(550, 52, 4);
    const dome = (x: number, y: number, r: number) => {
      for (let i = r; i > 0; i -= 2) {
        const v = 0.34 + (1 - i / r) * 0.3;
        o.poly(
          Array.from({ length: 22 }, (_, k): [number, number] => [
            x - (r - i) * 0.3 + Math.cos((k / 22) * 6.283) * i,
            y - (r - i) * 0.34 + Math.sin((k / 22) * 6.283) * i,
          ]),
          v,
          v * 0.8,
        );
      }
    };
    o.box(716, 288, 150, 62, 0.5, 6); o.win(730, 304, 120, 10); dome(790, 236, 56); o.funnel(880, 262, 50, 88, 14); o.box(956, 290, 190, 60, 0.53, 7); o.win(970, 304, 160, 15); o.box(972, 240, 150, 52, 0.56, 12); o.win(994, 252, 118, 11, 5, 1); o.box(956, 230, 176, 11, 0.63); dome(1010, 202, 28); o.mast(1076, 232, 176, 56); o.radar(1050, 168, 54, 30);
    o.wire(1076, 60, 552, 60); o.wire(552, 60, 150, 384); o.wire(1076, 72, 1450, 326);
  },
  /* 수송함 */
  (o) => {
    const D = [[110, 362], [420, 362], [440, 380], [1140, 380], [1160, 344], [1350, 336], [1490, 322]] as const;
    o.hull(D, 0.36); o.ports(160, 1360, 416, 46); o.anchor(1400, 356); o.rail(1170, 1470, 344, 326);
    const boxTones = [0.34, 0.46, 0.4, 0.5, 0.37, 0.43] as const;
    for (const [x, n] of [[470, 3], [800, 3]] as const) {
      for (let r = 0; r < 2; r += 1) {
        for (let i = 0; i < n; i += 1) {
          o.box(x + i * 90, 352 - r * 28, 86, 27, boxTones[(i + r * 2) % 6]!);
          for (let k = 1; k < 9; k += 1) {
            o.line([[x + i * 90 + k * 9.5, 354 - r * 28], [x + i * 90 + k * 9.5, 377 - r * 28]], 0.24, 1);
          }
        }
      }
    }
    for (const x of [762, 1096]) {
      o.line([[x - 16, 380], [x - 10, 170]], 0.46, 8);
      o.line([[x + 16, 380], [x + 10, 170]], 0.46, 8);
      o.line([[x - 22, 172], [x + 22, 172]], 0.5, 6);
      o.line([[x, 200], [x - 150, 262]], 0.42, 4);
      o.line([[x, 200], [x + 118, 250]], 0.42, 4);
      o.wire(x, 172, x - 150, 262);
      o.wire(x, 172, x + 118, 250);
      o.lamp(x, 166, 3.5);
    }
    o.box(150, 300, 262, 62, 0.56, 4); o.win(164, 314, 236, 18); o.win(164, 336, 236, 18); o.box(180, 244, 210, 58, 0.58, 8); o.win(196, 258, 182, 15); o.win(196, 278, 182, 15); o.box(222, 196, 158, 50, 0.57, 10); o.win(242, 208, 130, 12, 5, 1); o.box(206, 186, 188, 11, 0.64); o.funnel(176, 172, 58, 74, 6); o.mast(314, 188, 108, 38); o.box(1210, 316, 90, 24, 0.46); o.boat(420, 346); o.wire(314, 82, 762, 168); o.wire(1096, 168, 1470, 318);
  },
];

let cachedSheets: ImageData[] | null = null;

export function getFleetSheets(): readonly ImageData[] {
  if (!cachedSheets) {
    cachedSheets = DRAW_SHIPS.map(buildSheet);
  }
  return cachedSheets;
}

/** 출항 응답 컷인 뒤에 깔리는 큰 함선 실루엣을 2D 캔버스로 만든다. */
export function createFleetSilhouetteCanvas(
  layer: number,
  hueRgb255: readonly [number, number, number],
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = FLEET_SHIP_W;
  c.height = FLEET_SHIP_H;
  const g = c.getContext("2d");
  if (!g) return c;
  const src = getFleetSheets()[layer % FLEET_SHIP_CLASS_COUNT]!.data;
  const im = g.createImageData(FLEET_SHIP_W, FLEET_SHIP_H);
  const d = im.data;
  const baseTint = [0.86, 0.96, 1] as const;
  const lampTint = [1, 0.74, 0.42] as const;
  for (let i = 0; i < d.length; i += 4) {
    const a = src[i + 3]!;
    if (!a || i / 4 / FLEET_SHIP_W > FLEET_SHIP_WL + 4) continue;
    const up = i >= FLEET_SHIP_W * 8 ? src[i + 3 - FLEET_SHIP_W * 8]! : 0;
    const rim = Math.max(0, a - up) / 255;
    const v = (src[i]! / 255) * 0.34 + 0.03;
    const l = src[i + 1]! / 255;
    for (let k = 0; k < 3; k += 1) {
      d[i + k] = 255 * Math.min(1, v * baseTint[k]! + (rim * hueRgb255[k]! * 0.85) / 255 + l * lampTint[k]!);
    }
    d[i + 3] = a;
  }
  g.putImageData(im, 0, 0);
  return c;
}
