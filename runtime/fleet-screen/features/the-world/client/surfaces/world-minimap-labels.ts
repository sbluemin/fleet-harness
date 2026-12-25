/**
 * 확장 전술 지도의 마을 이름표 자리.
 *
 * - 마을마다 점 둘레의 빈자리를 가까운 순서로 찾아 하나씩 놓는다. 점·광장·지역 이름·먼저 놓은 이름표는 절대 덮지 않는다.
 * - 빈자리가 없으면 점이 아니라 이름표가 물러난다. 먼저 이름을 줄여 보고, 그래도 없으면 숨긴다. 숨은 이름은 마을을 가리키거나 초점을 둘 때만 보인다.
 */

export interface MinimapLabelNode {
  readonly id: string;
  readonly label: string;
  readonly mx: number;
  readonly my: number;
  readonly dotR: number;
  readonly hasAttention: boolean;
}

export interface LabelObstacleBox {
  readonly cx: number;
  readonly cy: number;
  readonly halfW: number;
  readonly halfH: number;
}

export interface LabelSpot {
  readonly lx: number;
  readonly ly: number;
  /** 점에서 멀어 이음선이 필요한지. */
  readonly needsLeader: boolean;
}

export interface ExpandedLabelPlacement {
  readonly text: string;
  readonly width: number;
  readonly height: number;
  /** 빈자리를 찾지 못했으면 null. */
  readonly spot: LabelSpot | null;
}

const MAX_LABEL_WIDTH = 116;
/** 온전한 이름이 들어갈 자리가 없을 때 줄여 보는 폭. */
const SHORT_LABEL_WIDTH = 66;
const MIN_LABEL_WIDTH = 40;
const LABEL_MARGIN_X = 5;
const LABEL_MARGIN_Y = 6;
/** 점의 테두리 고리(티어 5·즐겨찾기)까지 비워 두는 여백. */
const DOT_CLEARANCE = 4;
/** 얼굴 메달이 떠 있는 마을에서 이름표가 비켜서는 반지름. */
const FACE_CLEAR_RADIUS = 20;
const SEARCH_ANGLES = 24;
const SEARCH_STEP = 3;
const SEARCH_MAX_GAP = 48;
/** 점에서 이만큼 떨어지면 이음선을 긋는다. */
const LEADER_GAP = 12;

function glyphWidth(char: string): number {
  if (char.charCodeAt(0) >= 0x1100) return 9.8;
  if (/[MW@%mw]/.test(char)) return 8.8;
  if (/[iljtfrI.,:;'|! ]/.test(char)) return 4;
  return /[A-Z]/.test(char) ? 7.2 : 6;
}

/** 이름표 글과 폭. 폭을 넘는 이름은 줄이고, 전체 이름은 마을을 가리킬 때 보이는 안내에 남는다. */
export function measureMinimapLabel(label: string, hasAttention = false, maxWidth = MAX_LABEL_WIDTH): { readonly text: string; readonly width: number } {
  const pad = hasAttention ? 18 : 14;
  const chars = [...label];
  let used = 0;
  for (const char of chars) used += glyphWidth(char);
  if (used + pad <= maxWidth) return { text: label, width: Math.max(MIN_LABEL_WIDTH, Math.ceil(used) + pad) };
  const ellipsis = "…";
  let text = "";
  used = glyphWidth("m");
  for (const char of chars) {
    if (used + glyphWidth(char) + pad > maxWidth) break;
    text += char;
    used += glyphWidth(char);
  }
  return { text: text.trimEnd() + ellipsis, width: maxWidth };
}

function overlapsDot(lx: number, ly: number, halfW: number, halfH: number, dotX: number, dotY: number, clearR: number): boolean {
  const dx = Math.max(Math.abs(lx - dotX) - halfW, 0);
  const dy = Math.max(Math.abs(ly - dotY) - halfH, 0);
  return dx * dx + dy * dy < clearR * clearR;
}

/** 이름표를 놓을 가장 가까운 빈자리. 북쪽 마을은 점 위, 나머지는 점 아래를 먼저 본다. */
function findLabelSpot(
  node: MinimapLabelNode,
  width: number,
  height: number,
  ownClearR: number,
  nodes: readonly MinimapLabelNode[],
  boxes: readonly LabelObstacleBox[],
  svgSize: number,
): LabelSpot | null {
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const center = svgSize * 0.5;
  const preferred = node.my < center ? -Math.PI / 2 : Math.PI / 2;
  let best: LabelSpot | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let gap = 0; gap <= SEARCH_MAX_GAP && gap < bestCost; gap += SEARCH_STEP) {
    for (let i = 0; i < SEARCH_ANGLES; i += 1) {
      const angle = preferred + (i / SEARCH_ANGLES) * Math.PI * 2;
      const cost = gap + 6 * (1 - Math.cos(angle - preferred));
      if (cost >= bestCost) continue;
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      // 이름표의 가장 가까운 변이 점 둘레에 닿는 자리
      const reach = ownClearR + 0.5 + gap;
      const lx = node.mx + ux * reach + Math.max(-1, Math.min(1, ux * 1.5)) * halfW;
      const ly = node.my + uy * reach + Math.max(-1, Math.min(1, uy * 1.5)) * halfH;
      if (lx - halfW < LABEL_MARGIN_X || lx + halfW > svgSize - LABEL_MARGIN_X) continue;
      if (ly - halfH < LABEL_MARGIN_Y || ly + halfH > svgSize - LABEL_MARGIN_Y) continue;
      if (overlapsDot(lx, ly, halfW, halfH, node.mx, node.my, ownClearR)) continue;
      if (nodes.some((other) => other !== node && overlapsDot(lx, ly, halfW, halfH, other.mx, other.my, other.dotR + DOT_CLEARANCE))) continue;
      if (boxes.some((box) => Math.abs(lx - box.cx) < halfW + box.halfW && Math.abs(ly - box.cy) < halfH + box.halfH)) continue;
      best = { lx, ly, needsLeader: gap >= LEADER_GAP };
      bestCost = cost;
    }
  }
  return best;
}

/** 못 놓은 마을을 앞으로 옮겨 다시 놓아 보는 횟수. */
const PLACE_ATTEMPTS = 6;

export function computeExpandedLabelPlacements(
  nodes: readonly MinimapLabelNode[],
  svgSize: number,
  obstacles: readonly LabelObstacleBox[],
): ReadonlyMap<string, ExpandedLabelPlacement> {
  const crowd = new Map(nodes.map((node) => [
    node.id,
    nodes.filter((other) => Math.hypot(other.mx - node.mx, other.my - node.my) < 60).length,
  ]));
  // 둘레가 빽빽한 마을부터 고르게 해 뒤에 남는 이름표를 줄인다.
  let order = [...nodes].sort((a, b) => crowd.get(b.id)! - crowd.get(a.id)!);
  let best = new Map<string, ExpandedLabelPlacement>();
  let fewestHidden = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < PLACE_ATTEMPTS && fewestHidden > 0; attempt += 1) {
    const placed = placeInOrder(order, nodes, svgSize, obstacles);
    const hidden = order.filter((node) => placed.get(node.id)!.spot === null);
    if (hidden.length < fewestHidden) {
      best = placed;
      fewestHidden = hidden.length;
    }
    order = [...hidden, ...order.filter((node) => !hidden.includes(node))];
  }
  return best;
}

function placeInOrder(
  order: readonly MinimapLabelNode[],
  nodes: readonly MinimapLabelNode[],
  svgSize: number,
  obstacles: readonly LabelObstacleBox[],
): Map<string, ExpandedLabelPlacement> {
  const height = nodes.length > 22 ? 14 : 16;
  const boxes = [...obstacles];
  const out = new Map<string, ExpandedLabelPlacement>();
  for (const node of order) {
    const full = measureMinimapLabel(node.label, node.hasAttention);
    let placement: ExpandedLabelPlacement = { ...full, height, spot: null };
    for (const size of full.width > SHORT_LABEL_WIDTH ? [full, measureMinimapLabel(node.label, node.hasAttention, SHORT_LABEL_WIDTH)] : [full]) {
      const spot = findLabelSpot(node, size.width, height, node.dotR + DOT_CLEARANCE, nodes, boxes, svgSize);
      if (!spot) continue;
      placement = { ...size, height, spot };
      boxes.push({ cx: spot.lx, cy: spot.ly, halfW: size.width * 0.5 + 1.5, halfH: height * 0.5 + 1 });
      break;
    }
    out.set(node.id, placement);
  }
  return out;
}

/** 얼굴 메달을 얹은 마을의 이름표 자리. 메달을 비켜서되 다른 점과 이름표는 그대로 피한다. */
export function placeFaceLabel(
  id: string,
  nodes: readonly MinimapLabelNode[],
  placements: ReadonlyMap<string, ExpandedLabelPlacement>,
  svgSize: number,
  obstacles: readonly LabelObstacleBox[],
): LabelSpot | null {
  const node = nodes.find((entry) => entry.id === id);
  const own = placements.get(id);
  if (!node || !own) return null;
  const boxes = [...obstacles];
  for (const [otherId, placed] of placements) {
    if (otherId !== id && placed.spot) boxes.push({ cx: placed.spot.lx, cy: placed.spot.ly, halfW: placed.width * 0.5, halfH: placed.height * 0.5 });
  }
  const spot = findLabelSpot(node, own.width, own.height, FACE_CLEAR_RADIUS, nodes, boxes, svgSize);
  if (spot) return spot;
  // 빈자리가 없어도 가리킨 마을의 이름은 보여 준다.
  const above = node.my > FACE_CLEAR_RADIUS + own.height + LABEL_MARGIN_Y;
  const halfW = own.width * 0.5;
  return {
    lx: Math.max(halfW + LABEL_MARGIN_X, Math.min(svgSize - halfW - LABEL_MARGIN_X, node.mx)),
    ly: node.my + (above ? -1 : 1) * (FACE_CLEAR_RADIUS + own.height * 0.5),
    needsLeader: false,
  };
}
