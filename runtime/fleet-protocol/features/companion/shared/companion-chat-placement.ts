/**
 * 콘솔 창과 제독 곁의 말, 팝오버, 갑판이 설 자리.
 * 좌표는 `workArea`와 같은 좌표계이고, 앵커만 `workArea` 왼쪽 위에서 잰다.
 */

export const COMPANION_CHAT_DEFAULT_WIDTH = 1200;
export const COMPANION_CHAT_DEFAULT_HEIGHT = 800;
export const COMPANION_CHAT_MIN_WIDTH = 320;
export const COMPANION_CHAT_MIN_HEIGHT = 360;
/** 채팅 안의 입력창과 같은 폭. */
export const ADMIRAL_QUICK_WIDTH = 352;
export const COMPANION_CHAT_EDGE_MARGIN = 12;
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

/** 기억한 자리가 없을 때 콘솔 창이 설 곳. 작업 영역 가운데에 두고, 화면이 작으면 여백을 두고 안으로 맞춘다. */
export function computeCompanionChatBounds(
  workArea: CompanionPlacementArea,
  size: { readonly width: number; readonly height: number },
): CompanionBounds {
  const margin = COMPANION_CHAT_EDGE_MARGIN;
  const width = Math.max(1, Math.min(Math.max(COMPANION_CHAT_MIN_WIDTH, Math.round(size.width)), workArea.width - margin * 2));
  const height = Math.max(1, Math.min(Math.max(COMPANION_CHAT_MIN_HEIGHT, Math.round(size.height)), workArea.height - margin * 2));
  return fitCompanionBounds(workArea, {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  });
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
): AdmiralWaysPlacement {
  const { width, height } = size;
  const edge = 8;
  const radius = actorRadius(anchor);
  const clampX = (x: number): number => Math.round(Math.max(edge, Math.min(workArea.width - edge - width, x)));
  if (standsLow({ x: 0, y: 0, ...workArea }, anchor)) {
    const belowY = anchor.y + radius + 14;
    if (belowY + height <= workArea.height - 6) {
      return { side: "below", x: clampX(anchor.x - width / 2), y: Math.round(belowY) };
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

/** 제독과 사령관 곁 칩의 지름. */
export const ADMIRAL_CHIP = 26;

export type AdmiralChipId = "chat" | "list" | "flow" | "console";
export type AdmiralDeskChipId = Exclude<AdmiralChipId, "chat">;

export interface CompanionChipAvoidY {
  readonly side: "left" | "right";
  readonly top: number;
  readonly bottom: number;
}

const chipSideMetrics = (
  area: Pick<CompanionPlacementArea, "width" | "height">,
  anchor: CompanionPlacementAnchor,
  avoidY?: CompanionChipAvoidY | null,
) => {
  const radius = actorRadius(anchor);
  const reach = radius + 12;
  const edge = ADMIRAL_CHIP / 2 + 6;
  const midX = Math.max(Math.round(reach * 1.19), radius + 22);
  const out = anchor.x > area.width / 2 ? 1 : -1;
  const outward = anchor.x + out * midX;
  const side = outward >= edge && outward <= area.width - edge ? out : -out;
  const sideName: "left" | "right" = side > 0 ? "right" : "left";
  let minY = edge;
  let maxY = Math.max(edge, area.height - edge);
  if (avoidY && avoidY.side === sideName) {
    if (avoidY.bottom > area.height - 60) {
      maxY = Math.max(minY, Math.min(maxY, avoidY.top - ADMIRAL_CHIP / 2 - 6));
    } else if (avoidY.top < 120) {
      minY = Math.min(maxY, Math.max(minY, avoidY.bottom + ADMIRAL_CHIP / 2 + 6));
    }
  }
  const bodyClear = radius + ADMIRAL_CHIP / 2 + 8;
  const placeX = (baseDx: number, y: number): number => {
    const dy = y - anchor.y;
    const minBodyDx = Math.abs(dy) < bodyClear ? Math.ceil(Math.sqrt(bodyClear * bodyClear - dy * dy)) : 0;
    const dx = Math.max(baseDx, minBodyDx);
    return Math.round(Math.max(edge, Math.min(Math.max(edge, area.width - edge), anchor.x + side * dx)));
  };
  return { radius, reach, edge, midX, minY, maxY, placeX };
};

/** 제독 곁에 나란히 서는 네 칩의 가운데. 발밑의 칩, 머리 위의 배지와 이름표, 안쪽의 퀵 입력을 피해 바깥쪽에 선다. 바깥이 모자라면 안쪽으로 간다. */
export function computeAdmiralChips(
  area: Pick<CompanionPlacementArea, "width" | "height">,
  anchor: CompanionPlacementAnchor,
  avoidY?: CompanionChipAvoidY | null,
): Readonly<Record<AdmiralChipId, { readonly x: number; readonly y: number }>> {
  const { reach, edge, midX, minY, maxY, placeX } = chipSideMetrics(area, anchor, avoidY);
  const bend = Math.round(Math.min(12, reach * 0.17));
  const endX = midX - bend;
  const step = Math.min(44, Math.max(32, Math.round(reach * 0.72)));
  const centerY = anchor.y - Math.round(reach * 0.12);
  const rawY = {
    chat: centerY - Math.round(step * 1.5),
    list: centerY - Math.round(step * 0.5),
    flow: centerY + Math.round(step * 0.5),
    console: centerY + Math.round(step * 1.5),
  };
  // 넷이 함께 밀려야 서로의 간격이 남는다.
  const shift = Math.max(0, minY - rawY.chat) - Math.max(0, rawY.console - maxY);
  const clampY = (y: number): number => Math.round(Math.max(edge, Math.min(Math.max(edge, area.height - edge), y + shift)));
  const at = (baseDx: number, targetY: number) => {
    const y = clampY(targetY);
    return { x: placeX(baseDx, y), y };
  };
  return {
    chat: at(endX, rawY.chat),
    list: at(midX, rawY.list),
    flow: at(midX, rawY.flow),
    console: at(endX, rawY.console),
  };
}

/** 사령관과 단체방 곁에 서는 채팅 칩 하나의 가운데. 제독의 칩과 같은 쪽 규칙을 따른다. */
export function computeCompanionChatChip(
  area: Pick<CompanionPlacementArea, "width" | "height">,
  anchor: CompanionPlacementAnchor,
  avoidY?: CompanionChipAvoidY | null,
): { readonly x: number; readonly y: number } {
  const { reach, edge, midX, minY, maxY, placeX } = chipSideMetrics(area, anchor, avoidY);
  const targetY = Math.round(anchor.y - reach * 0.17);
  const y = Math.round(Math.max(edge, Math.min(Math.max(edge, area.height - edge), Math.max(minY, Math.min(maxY, targetY)))));
  return { x: placeX(midX, y), y };
}

/** 곁 칩이 몸의 옆으로 나가는 폭. 안쪽에 설 때도 있어 양쪽을 같게 본다. */
export const admiralChipsBeside = (actorRadius: number): number =>
  Math.ceil(Math.max(Math.round((actorRadius + 12) * 1.19), actorRadius + 22) + ADMIRAL_CHIP / 2 - actorRadius);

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
