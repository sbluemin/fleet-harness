/**
 * 제독 작전 무대의 함대 배치 계산(1척 ~ 20척+ 다중 열 및 출항 대형).
 *
 * 6척 이하에서는 시안과 같은 2줄(원경·근경) 배치를 쓰고,
 * 7척 이상에서는 수평선~부두 사이를 3~4줄로 나누고 선체·명판 폭을 비례 축소한다.
 */
import type { AdmiralPlanShip } from "@fleet-console/protocol/features/admiral/shared/contracts";

export interface StageGeometry {
  readonly width: number;
  readonly height: number;
  readonly narrow: boolean;
  readonly floor: number;
  readonly qy: number;
  readonly hz: number;
  readonly y1: number;
  readonly y2: number;
  readonly feet: number;
  readonly starK: number;
  readonly homeX: number;
}

export interface ShipSpot {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly row: number;
  readonly far: number;
}

export interface FleetLayout {
  readonly spots: ReadonlyMap<string, ShipSpot>;
  readonly berths: ReadonlyMap<number, readonly number[]>;
  readonly nearWidth: number;
  readonly plateWidth: number;
  readonly compact: boolean;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** 명판은 배의 수면선에서 이만큼 아래에 걸린다. */
export const PLATE_DROP = 9;
/** 부두 등불 머리(9px)와 그 위 여백. 명판 아랫변은 이 위에서 끝난다. */
const QUAY_CLEARANCE = 14;

/** 제목 두 줄까지 담은 명판의 높이. `textScale` 은 사용자의 UI 글자 크기 배율이다. 좁은 화면의 명판에는 사령관 줄이 없다. */
function maxPlateHeight(compact: boolean, narrow: boolean, textScale: number): number {
  if (!compact) return Math.ceil(Math.max(52, 11 + 52.5 * textScale));
  return Math.ceil(Math.max(36, narrow ? 8 + 26.9 * textScale : 9 + 38.9 * textScale));
}

export function computeStageGeometry(width: number, height: number, backdropOnly = false): StageGeometry {
  const narrow = width < 760;
  const floor = height - (narrow ? 252 : 176);
  const qy = backdropOnly ? height * 9 : Math.round(floor * (narrow ? 0.64 : 0.748));
  const hz = backdropOnly ? Math.round(height * 0.33) : Math.round(floor * (narrow ? 0.29 : 0.325));
  const y1 = hz + (qy - hz) * (narrow ? 0.24 : 0.19);
  const y2 = qy - (narrow ? 68 : 69);
  // 좁은 폭에서는 제독을 부두 위쪽(표지 바로 아래)에 세워 하단 말풍선 전환 줄이 제독 얼굴을 가리지 않게 한다.
  const feet = narrow ? Math.min(floor + 8, qy + 120) : floor + 14;
  // 제독 모자 상단이 부두의 "1진" 표지(qy ~ qy + 22)를 가리지 않도록 부두 앞치마 높이에 맞춰 축척을 제한한다.
  const starK = narrow ? 0.6 : clamp((feet - (qy + 22)) / 162, 0.66, 0.94);
  const homeX = narrow ? 48 : 104;
  return { width, height, narrow, floor, qy, hz, y1, y2, feet, starK, homeX };
}

export function computeFleetLayout(
  ships: readonly AdmiralPlanShip[],
  g: StageGeometry,
  textScale = 1,
  /** 화면에서 잰 가장 높은 명판. 아직 재지 못했으면 제목 두 줄 높이로 본다. */
  measuredPlateHeight?: number,
): FleetLayout {
  const spots = new Map<string, ShipSpot>();
  const berths = new Map<number, number[]>();
  if (ships.length === 0) {
    return { spots, berths, nearWidth: 420, plateWidth: 220, compact: false };
  }

  // 진별 그룹화(1부터 순서대로)
  const waveNumbers = [...new Set(ships.map((s) => Math.max(1, s.wave)))].sort((a, b) => a - b);
  const pad = g.narrow ? 4 : Math.min(28, g.width * 0.024);
  const minPlateGap = g.narrow ? 6 : 14;
  const minPlateWidth = g.narrow ? 88 : 112;
  // 좁은 화면의 명판은 사령관 창이 윗변 밖으로 14px 솟는다. 콤팩트 명판에서는 그 자리가 앞 명판의 빈 왼쪽 여백이라 조금 겹쳐도 글자를 가리지 않는다.
  const rowGapOf = (compact: boolean) => (g.narrow ? (compact ? 8 : 20) : 6);
  const minRowY = g.hz + 4;
  const rowsFit = (rows: number, compact: boolean) =>
    rows * maxPlateHeight(compact, g.narrow, textScale) + (rows - 1) * rowGapOf(compact)
      <= g.qy - QUAY_CLEARANCE - PLATE_DROP - minRowY;

  const arrange = (perCol: number) => {
    const cols: { wave: number; list: AdmiralPlanShip[] }[] = [];
    for (const w of waveNumbers) {
      const group = ships.filter((s) => Math.max(1, s.wave) === w);
      for (let i = 0; i < group.length; i += perCol) {
        cols.push({ wave: w, list: group.slice(i, i + perCol) });
      }
    }
    const rows = Math.max(...cols.map((col) => col.list.length));
    const step = (g.width - pad * 2) / cols.length;
    const plateWidth = clamp(Math.floor(step - minPlateGap), minPlateWidth, 236);
    const compact = ships.length > 8 || plateWidth < 168 || !rowsFit(rows, false);
    const fits = step >= minPlateWidth + minPlateGap && rowsFit(rows, compact);
    return { perCol, cols, step, plateWidth, compact, fits };
  };
  // 기본 줄 수로 명판이 서로 겹칠 때만, 폭이 모자라면 줄을 늘리고 높이가 모자라면 줄을 줄인다.
  const basePerCol = ships.length > 12 ? 4 : ships.length > 6 ? 3 : 2;
  const base = arrange(basePerCol);
  const { perCol, cols, step, plateWidth, compact } = base.fits
    ? base
    : [3, 4, 2, 1].filter((n) => n !== basePerCol).map(arrange).find((a) => a.fits) ?? base;
  const rowGap = rowGapOf(compact);
  const plateHeight = measuredPlateHeight ?? maxPlateHeight(compact, g.narrow, textScale);

  const densityScale = perCol > 2 ? (perCol === 4 ? 0.72 : 0.84) : 1;
  const nearWidth = Math.min(g.narrow ? step * 1.6 : step * 1.22, 560) * densityScale;
  // 가장 가까운 줄은 명판이 등불·난간·진 표지 위에서 끝나는 자리까지만 내려온다.
  const nearY = (preferred: number) => Math.min(preferred, g.qy - QUAY_CLEARANCE - PLATE_DROP - plateHeight);
  const farY = (preferred: number, near: number, rowsAhead: number) =>
    Math.max(Math.min(preferred, near - rowsAhead * (plateHeight + rowGap)), Math.min(preferred, minRowY));

  // 행별 수면 y·크기 배율·원근 계수(far)
  const rowMetrics = (rowCount: number, idx: number): { y: number; scale: number; far: number } => {
    const y2 = nearY(g.y2);
    if (rowCount === 1) return { y: y2, scale: 1, far: 0 };
    if (rowCount === 2) {
      return idx === 0
        ? { y: farY(g.y1, y2, 1), scale: 0.7, far: 0.5 }
        : { y: y2, scale: 1, far: 0 };
    }
    const t = idx / (rowCount - 1); // 0=가장 먼 줄, 1=부두 앞 가장 가까운 줄
    const yMax = nearY(g.qy - (compact ? (g.narrow ? 48 : 50) : (g.narrow ? 60 : 62)));
    const yMin = farY(g.hz + (g.qy - g.hz) * (rowCount >= 4 ? 0.05 : 0.11), yMax, rowCount - 1);
    return {
      y: yMin + (yMax - yMin) * t,
      scale: 0.52 + 0.48 * t,
      far: (1 - t) * 0.62,
    };
  };

  // 인접 열 명판이 겹치지 않도록, 3행 이상 밀집 함대는 수평 어긋남을 없애고 2행 함대도 남은 여유 폭 안에서만 어긋나게 둔다.
  const maxSafeStagger = g.narrow || perCol >= 3
    ? 0
    : Math.max(0, Math.min((step - plateWidth - minPlateGap) / 2, step * 0.13, 58));

  cols.forEach((col, i) => {
    const cx = pad + step * (i + 0.5);
    const xs = berths.get(col.wave) ?? [];
    xs.push(cx);
    berths.set(col.wave, xs);

    const n = col.list.length;
    if (n === 1) {
      const m = rowMetrics(1, 0);
      spots.set(col.list[0]!.id, { x: cx, y: m.y, w: nearWidth * m.scale, row: 2, far: m.far });
    } else {
      col.list.forEach((ship, k) => {
        const m = rowMetrics(n, k);
        const stagger = n === 2 ? (k ? 1 : -1) * maxSafeStagger : 0;
        spots.set(ship.id, {
          x: cx + stagger,
          y: m.y,
          w: nearWidth * m.scale,
          row: k + 1,
          far: m.far,
        });
      });
    }
  });

  return { spots, berths, nearWidth, plateWidth, compact };
}

/** 출항 대형: 앞선 진·배일수록 크고 가깝다. 7척 이후는 수평선 쪽 원경 대열로 이어진다. */
const SAIL_LINE: readonly (readonly [number, number, number, number])[] = [
  [0.55, 0.885, 0.8, 0],
  [0.2, 0.735, 0.52, 0.12],
  [0.76, 0.625, 0.37, 0.28],
  [0.36, 0.575, 0.27, 0.4],
  [0.61, 0.535, 0.2, 0.5],
  [0.13, 0.515, 0.165, 0.58],
  [0.86, 0.505, 0.14, 0.62],
];

const SAIL_LINE_NARROW: readonly (readonly [number, number, number, number])[] = [
  [0.36, 0.8, 1.26, 0],
  [0.24, 0.68, 0.84, 0.12],
  [0.72, 0.6, 0.6, 0.28],
  [0.34, 0.555, 0.44, 0.4],
  [0.66, 0.525, 0.33, 0.5],
  [0.18, 0.505, 0.27, 0.58],
  [0.84, 0.495, 0.23, 0.62],
];

export interface SailTarget {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly far: number;
}

export function computeSailFormation(
  ships: readonly AdmiralPlanShip[],
  width: number,
  height: number,
  narrow: boolean,
  phase: "form" | "go",
): ReadonlyMap<string, SailTarget> {
  const ordered = [...ships].sort((a, b) => a.wave - b.wave);
  const table = narrow ? SAIL_LINE_NARROW : SAIL_LINE;
  const out = new Map<string, SailTarget>();
  ordered.forEach((ship, i) => {
    let fx: number;
    let fy: number;
    let fw: number;
    let far: number;
    if (i < table.length) {
      [fx, fy, fw, far] = table[i]!;
    } else {
      const extra = i - table.length;
      const lane = (extra % 5) / 4;
      const tier = Math.floor(extra / 5);
      fx = 0.12 + lane * 0.76 + (tier % 2 ? 0.04 : -0.04);
      fy = Math.max(0.475, 0.498 - tier * 0.01);
      fw = Math.max(0.08, (narrow ? 0.19 : 0.115) - tier * 0.018);
      far = Math.min(0.76, 0.65 + tier * 0.04);
    }
    out.set(ship.id, {
      x: phase === "form" ? width * fx : width * (1.3 + fw * 0.7) + Math.max(0, 6 - i) * 20,
      y: height * fy,
      w: width * fw,
      far,
    });
  });
  return out;
}
