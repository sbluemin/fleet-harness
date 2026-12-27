/**
 * 제독 대화창이 설 자리. 데스크톱 컴패니언의 별도 창과 콘솔 안의 팝오버가 같은 계산을 쓴다.
 * 좌표는 `workArea`와 같은 좌표계이고, 앵커만 `workArea` 왼쪽 위에서 잰다.
 */

export const COMPANION_CHAT_DEFAULT_WIDTH = 460;
export const COMPANION_CHAT_DEFAULT_HEIGHT = 620;
export const COMPANION_CHAT_MIN_WIDTH = 320;
export const COMPANION_CHAT_MIN_HEIGHT = 360;
/** 채팅 안의 입력창과 같은 폭. */
export const ADMIRAL_QUICK_WIDTH = 352;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_X = 76;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_TOP = 88;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM = 44;
const COMPANION_CHAT_EDGE_MARGIN = 12;
/** 대화창이 벗어나지 않을 영역. 데스크톱은 화면의 작업 영역, 콘솔은 콘솔 영역이다. */
export interface CompanionPlacementArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CompanionPlacementAnchor {
  readonly x: number;
  readonly y: number;
  /** 제독의 키. 대화창이 몸을 비켜 서는 데 쓴다. */
  readonly actorSize?: number | undefined;
}

export interface CompanionBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * 오버레이 로컬 DIP 앵커를 기준으로 대화창을 `workArea` 안에 배치한다.
 * 제독의 본체·모자·그림자가 가려지지 않도록 몸 반지름과 안전 여백만큼 바깥에 띄운다.
 */
export function computeCompanionChatBounds(
  workArea: CompanionPlacementArea,
  anchor: CompanionPlacementAnchor | null,
  size: { readonly width: number; readonly height: number } = {
    width: COMPANION_CHAT_DEFAULT_WIDTH,
    height: COMPANION_CHAT_DEFAULT_HEIGHT,
  },
): CompanionBounds {
  const maxWidth = Math.max(1, Math.round(workArea.width - COMPANION_CHAT_EDGE_MARGIN * 2));
  const maxHeight = Math.max(1, Math.round(workArea.height - COMPANION_CHAT_EDGE_MARGIN * 2));
  const width = Math.min(Math.max(COMPANION_CHAT_MIN_WIDTH, Math.round(size.width)), maxWidth);
  const height = Math.min(Math.max(COMPANION_CHAT_MIN_HEIGHT, Math.round(size.height)), maxHeight);

  const minX = Math.round(workArea.x + COMPANION_CHAT_EDGE_MARGIN);
  const maxX = Math.max(minX, Math.round(workArea.x + workArea.width - width - COMPANION_CHAT_EDGE_MARGIN));
  const minY = Math.round(workArea.y + COMPANION_CHAT_EDGE_MARGIN);
  const maxY = Math.max(minY, Math.round(workArea.y + workArea.height - height - COMPANION_CHAT_EDGE_MARGIN));

  if (!anchor) {
    return {
      x: maxX,
      y: maxY,
      width,
      height,
    };
  }

  // 기본 크기(45)에 맞춘 여백을 제독이 커진 만큼 넓힌다.
  const grown = Math.max(0, (anchor.actorSize ?? 0) - 45);
  const clearanceX = COMPANION_CHAT_ANCHOR_CLEARANCE_X + Math.ceil(grown * 0.5);
  const clearanceTop = COMPANION_CHAT_ANCHOR_CLEARANCE_TOP + Math.ceil(grown);
  const clearanceBottom = COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM + Math.ceil(grown * 0.5);
  const screenAnchorX = workArea.x + anchor.x;
  const screenAnchorY = workArea.y + anchor.y;

  const rightCandidate = Math.round(screenAnchorX + clearanceX);
  const leftCandidate = Math.round(screenAnchorX - clearanceX - width);
  const fitsRight = rightCandidate >= minX && rightCandidate <= maxX;
  const fitsLeft = leftCandidate >= minX && leftCandidate <= maxX;

  const aboveCandidateY = Math.round(screenAnchorY - clearanceTop - height);
  const belowCandidateY = Math.round(screenAnchorY + clearanceBottom);
  const fitsAbove = aboveCandidateY >= minY && aboveCandidateY <= maxY;
  const fitsBelow = belowCandidateY >= minY && belowCandidateY <= maxY;

  if (fitsRight || fitsLeft) {
    return {
      x: fitsRight ? rightCandidate : leftCandidate,
      y: Math.min(maxY, Math.max(minY, Math.round(screenAnchorY - height * 0.65))),
      width,
      height,
    };
  }

  // 좌·우 모두 기본 폭으로 여백을 확보하지 못할 때는 위/아래 비겹침 배치를 먼저 시도한다.
  if (fitsAbove || fitsBelow) {
    const preferredX = Math.round(screenAnchorX - width / 2);
    const preferredY = fitsAbove ? aboveCandidateY : belowCandidateY;
    return {
      x: Math.min(maxX, Math.max(minX, preferredX)),
      y: Math.min(maxY, Math.max(minY, preferredY)),
      width,
      height,
    };
  }

  // 좁은 화면(예: 960×540) 중앙 액터 등: 최소 폭(320px) 이상을 유지하며 폭만 줄여 아바타 비겹침을 지킨다.
  const rightAvailable = Math.round(workArea.x + workArea.width - COMPANION_CHAT_EDGE_MARGIN - rightCandidate);
  const leftAvailable = Math.round((screenAnchorX - clearanceX) - minX);
  const bestAvailable = Math.max(rightAvailable, leftAvailable);
  if (bestAvailable >= COMPANION_CHAT_MIN_WIDTH) {
    const fittedWidth = Math.min(width, bestAvailable);
    const fittedMaxX = Math.max(minX, Math.round(workArea.x + workArea.width - fittedWidth - COMPANION_CHAT_EDGE_MARGIN));
    const preferredX = rightAvailable >= leftAvailable
      ? rightCandidate
      : Math.round(screenAnchorX - clearanceX - fittedWidth);
    const preferredY = Math.round(screenAnchorY - height * 0.65);
    return {
      x: Math.min(fittedMaxX, Math.max(minX, preferredX)),
      y: Math.min(maxY, Math.max(minY, preferredY)),
      width: fittedWidth,
      height,
    };
  }

  // 최소 폭조차 들어가지 않는 초소형 작업 영역에서는 조작부 노출을 우선하되 앵커 반대편으로 최대한 밀어 클램프한다.
  const preferRight = screenAnchorX <= workArea.x + workArea.width / 2;
  const preferredX = preferRight ? rightCandidate : leftCandidate;
  const preferredY = Math.round(screenAnchorY - height * 0.65);

  return {
    x: Math.min(maxX, Math.max(minX, preferredX)),
    y: Math.min(maxY, Math.max(minY, preferredY)),
    width,
    height,
  };
}

/** 제독의 몸이 차지하는 반지름. 누를 수 있는 둥근 자리와 같다. */
const actorRadius = (anchor: CompanionPlacementAnchor): number => Math.ceil((anchor.actorSize ?? 45) * 0.65);
/** 제독이 화면 아래쪽에 서 있으면 말은 위로 자라고 팝오버는 발밑에 편다. 위쪽이면 말은 아래로, 팝오버는 옆이다. */
const standsLow = (workArea: CompanionPlacementArea, anchor: CompanionPlacementAnchor): boolean =>
  anchor.y >= Math.min(250, workArea.height / 2);
/** 말은 제독의 가운데에서 이만큼까지만 내려온다. 그 아래는 팝오버의 자리다. */
const ADMIRAL_WORDS_FOOT = 14;

/** 제독 곁의 말과 퀵 입력이 설 자리. 높이가 자라도 제독 쪽 변은 움직이지 않는다. 그쪽 화면이 모자라면 자르지 않고 통째로 밀어 넣는다. */
export function computeAdmiralQuickBounds(
  workArea: CompanionPlacementArea,
  anchor: CompanionPlacementAnchor | null,
  size: { readonly width: number; readonly height: number; readonly scrollable?: boolean },
): CompanionBounds {
  const margin = COMPANION_CHAT_EDGE_MARGIN;
  const width = Math.max(1, Math.min(Math.round(size.width), workArea.width - margin * 2));
  if (!anchor) {
    const height = Math.max(1, Math.min(Math.round(size.height), workArea.height - margin * 2));
    return {
      x: workArea.x + workArea.width - margin - width,
      y: workArea.y + workArea.height - margin - height,
      width,
      height,
    };
  }
  const low = standsLow(workArea, anchor);
  const radius = actorRadius(anchor);
  // 왼쪽 끝에서는 배지가 안쪽으로 뻗는다.
  const gap = Math.max(40, radius + 18, anchor.x < 76 ? 62 : 0);
  const side = anchor.x > workArea.width / 2 ? anchor.x - gap - width : anchor.x + gap;
  const beside = side >= margin && side + width <= workArea.width - margin;
  const x = beside ? side : Math.max(margin, Math.min(workArea.width - margin - width, anchor.x - width / 2));
  const above = anchor.y - radius - 36;
  const below = anchor.y + radius + 40;
  const roomAbove = above - margin;
  const roomBelow = workArea.height - margin - below;
  const room = Math.max(roomAbove, roomBelow);
  // 옆에 설 폭이 없으면 본문 두 줄과 단추가 들어가는 한 제독 위아래 중 넓은 쪽을 쓴다.
  const stack = !beside && size.scrollable && room >= 96;
  const growsUp = stack ? roomAbove >= roomBelow : low;
  const edge = growsUp
    ? beside ? anchor.y + ADMIRAL_WORDS_FOOT : above
    : beside ? anchor.y + 34 : below;
  const height = Math.max(1, Math.min(Math.round(size.height), stack ? Math.floor(room) : workArea.height - margin * 2));
  const y = Math.max(margin, Math.min(workArea.height - margin - height, growsUp ? edge - height : edge));
  return {
    x: Math.round(workArea.x + x),
    y: Math.round(workArea.y + y),
    width,
    height,
  };
}

export interface AdmiralWaysPlacement {
  readonly side: "below" | "left" | "right";
  readonly x: number;
  readonly y: number;
}

/** '채팅', '플로우', '콘솔'이 함께 선 팝오버의 크기. */
export const ADMIRAL_WAYS_SIZE = { width: 210, height: 34 } as const;

/** 팝오버에 놓인 단추 수에 맞춘 폭. */
export function admiralWaysWidth(count: number): number {
  if (count >= 3) return ADMIRAL_WAYS_SIZE.width;
  if (count === 2) return 156;
  return 84;
}

/** 팝오버가 설 자리. `workArea` 왼쪽 위에서 잰다. */
export function computeAdmiralWaysPlacement(
  workArea: Pick<CompanionPlacementArea, "width" | "height">,
  anchor: CompanionPlacementAnchor,
  size: { readonly width: number; readonly height: number },
  avoid?: CompanionBounds | null,
): AdmiralWaysPlacement {
  const { width, height } = size;
  const edge = 8;
  const radius = actorRadius(anchor);
  const clampX = (x: number): number => Math.round(Math.max(edge, Math.min(workArea.width - edge - width, x)));
  if (standsLow({ x: 0, y: 0, ...workArea }, anchor)) {
    const belowY = anchor.y + radius + 14;
    if (belowY + height <= workArea.height - 6) {
      let preferredX = anchor.x - width / 2;
      // 채팅 창이 옆에 열려 있으면 그 변과 겹치지 않게 반대쪽으로 살짝 비켜 선다.
      if (avoid && belowY < avoid.y + avoid.height && belowY + height > avoid.y) {
        const avoidRight = avoid.x + avoid.width;
        if (avoidRight <= anchor.x) preferredX = Math.max(preferredX, avoidRight + 6);
        else if (avoid.x >= anchor.x) preferredX = Math.min(preferredX, avoid.x - width - 6);
      }
      return { side: "below", x: clampX(preferredX), y: Math.round(belowY) };
    }
  }
  const gap = radius + 12;
  const left = anchor.x - gap - width;
  const right = anchor.x + gap;
  const x = anchor.x > workArea.width / 2
    ? left >= edge ? left : right
    : right + width <= workArea.width - edge ? right : left;
  return {
    side: x < anchor.x ? "left" : "right",
    x: clampX(x),
    y: Math.round(Math.max(edge, Math.min(workArea.height - edge - height, anchor.y - height / 2 - 4))),
  };
}

export const COMPANION_CHAT_EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
export type CompanionChatEdge = typeof COMPANION_CHAT_EDGES[number];

/** 변이나 모서리를 끌어 바꾼 크기. 최소 크기와 작업 영역을 넘지 않는다. */
export function resizeCompanionBounds(
  start: CompanionBounds,
  edge: CompanionChatEdge,
  dx: number,
  dy: number,
  area: CompanionPlacementArea,
): CompanionBounds {
  const minWidth = Math.min(COMPANION_CHAT_MIN_WIDTH, start.width);
  const minHeight = Math.min(COMPANION_CHAT_MIN_HEIGHT, start.height);
  let { x, y, width, height } = start;
  if (edge.includes("e")) width = Math.max(minWidth, Math.min(area.x + area.width - x, width + dx));
  if (edge.includes("s")) height = Math.max(minHeight, Math.min(area.y + area.height - y, height + dy));
  if (edge.includes("w")) {
    const shift = Math.max(area.x - x, Math.min(width - minWidth, dx));
    x += shift;
    width -= shift;
  }
  if (edge.includes("n")) {
    const shift = Math.max(area.y - y, Math.min(height - minHeight, dy));
    y += shift;
    height -= shift;
  }
  return { x, y, width, height };
}

/** 크게 펼친 플로우. 네 열이 한꺼번에 선다. */
const ENLARGED_CHAT = { width: 1180, height: 820, margin: 24, gain: 80 } as const;

/** 채팅창을 잠시 키운 자리. 오른쪽 아래를 붙들고 커지며, 별로 커지지 않으면 `null`이다. */
export function enlargeCompanionBounds(area: CompanionPlacementArea, bounds: CompanionBounds): CompanionBounds | null {
  const { margin } = ENLARGED_CHAT;
  const width = Math.min(ENLARGED_CHAT.width, area.width - margin * 2);
  const height = Math.min(ENLARGED_CHAT.height, area.height - margin * 2);
  if (width - bounds.width < ENLARGED_CHAT.gain) return null;
  const place = (end: number, size: number, start: number, room: number): number =>
    Math.min(Math.max(end - size, start + margin), start + room - size - margin);
  return {
    x: place(bounds.x + bounds.width, width, area.x, area.width),
    y: place(bounds.y + bounds.height, height, area.y, area.height),
    width,
    height,
  };
}

/** 크게 펼친 창을 옮긴 뒤 원래 크기로 돌아갈 자리. 옮긴 만큼 함께 옮기고 작업 영역 안에 둔다. */
export function carryCompanionHome(
  area: CompanionPlacementArea,
  home: CompanionBounds,
  from: Pick<CompanionBounds, "x" | "y">,
  to: Pick<CompanionBounds, "x" | "y">,
): CompanionBounds {
  const width = Math.min(home.width, area.width);
  const height = Math.min(home.height, area.height);
  return {
    x: Math.max(area.x, Math.min(area.x + area.width - width, home.x + to.x - from.x)),
    y: Math.max(area.y, Math.min(area.y + area.height - height, home.y + to.y - from.y)),
    width,
    height,
  };
}

/** 창이 여백을 두고 작업 영역 안에 들어오게 옮긴다. 넘치는 쪽만 줄인다. */
export function fitCompanionBounds(workArea: CompanionPlacementArea, bounds: CompanionBounds): CompanionBounds {
  const margin = COMPANION_CHAT_EDGE_MARGIN;
  const width = Math.max(1, Math.min(Math.round(bounds.width), workArea.width - margin * 2));
  const height = Math.max(1, Math.min(Math.round(bounds.height), workArea.height - margin * 2));
  const clamp = (value: number, start: number, length: number, size: number): number =>
    Math.max(start + margin, Math.min(start + length - margin - size, Math.round(value)));
  return {
    x: clamp(bounds.x, workArea.x, workArea.width, width),
    y: clamp(bounds.y, workArea.y, workArea.height, height),
    width,
    height,
  };
}

/** 갑판의 폭. 사령관이 늘면 이 사이에서 넓어진다. */
export const ADMIRAL_DECK_WIDTH = { min: 476, max: 640 } as const;
/** 제독이 서는 칸의 폭. */
export const ADMIRAL_DECK_BRIDGE = 62;
/** 이보다 낮으면 갑판을 위로 올린다. 휴대폰에서 화면 키보드가 열렸을 때다. */
export const ADMIRAL_DECK_SHORT = 480;

export interface AdmiralDeckSpot {
  readonly x: number;
  /** 갑판의 윗변. 제독과 사령관의 발이 닿는 높이다. 안쪽이 자라도 움직이지 않는다. */
  readonly y: number;
  readonly width: number;
  /** 제독이 서는 끝. 제독이 있던 쪽이다. */
  readonly side: "left" | "right";
  /** 제독의 발이 닿는 자리. */
  readonly star: { readonly x: number; readonly y: number };
}

/** 작전 입안의 갑판이 설 자리. `area` 왼쪽 위에서 잰다. 아래로 펴질 만큼을 남기고 제독 가까이에 둔다. */
export function computeAdmiralDeckSpot(
  area: Pick<CompanionPlacementArea, "width" | "height">,
  anchor: CompanionPlacementAnchor | null,
  width: number,
): AdmiralDeckSpot {
  const margin = COMPANION_CHAT_EDGE_MARGIN;
  const w = Math.max(1, Math.min(Math.round(width), area.width - margin * 2));
  const home = anchor ?? { x: area.width - margin - w / 2, y: area.height };
  const side = home.x > area.width / 2 ? "right" : "left";
  const reach = ADMIRAL_DECK_BRIDGE / 2 + 4;
  const x = Math.round(Math.max(margin, Math.min(area.width - margin - w, side === "right" ? home.x + reach - w : home.x - reach)));
  const below = area.width < 480 ? 470 : 384;
  const top = area.height < ADMIRAL_DECK_SHORT ? 80 : Math.min(170, area.height * 0.3);
  const y = Math.round(Math.max(top, Math.min(area.height - below, home.y + 18)));
  return { x, y, width: w, side, star: { x: side === "right" ? x + w - reach : x + reach, y } };
}
