import {
  ADMIRAL_WAYS_SIZE,
  computeAdmiralQuickBounds,
  computeAdmiralWaysPlacement,
  computeCompanionChatBounds,
  type CompanionBounds,
  type CompanionPlacementAnchor,
  type CompanionPlacementArea,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

/**
 * 투명한 채팅 창은 보이는 카드보다 넓은 방이다. 카드가 퀵 입력에서 채팅으로 넓어지거나 목록을 펴도 창은 그대로 두고 안쪽만 바뀐다.
 * 창의 크기와 자리를 그때마다 바꾸면 화면과 창이 한 프레임 어긋나 입력창이 튄다.
 */

/** 카드의 그림자와 금줄이 번지는 자리. */
const MARGIN = { top: 22, right: 28, bottom: 40, left: 28 };
/** 퀵 입력이 말과 소식까지 담거나 목록을 폈을 때 닿는 높이. */
const QUICK_REACH = 640;

export interface CompanionChatOverflow {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const NO_CHAT_OVERFLOW: CompanionChatOverflow = { top: 0, right: 0, bottom: 0, left: 0 };

export function containsBounds(outer: CompanionBounds, inner: CompanionBounds): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

export function clipBounds(bounds: CompanionBounds, area: CompanionPlacementArea): CompanionBounds {
  const x = Math.max(area.x, bounds.x);
  const y = Math.max(area.y, bounds.y);
  return {
    x,
    y,
    width: Math.min(area.x + area.width, bounds.x + bounds.width) - x,
    height: Math.min(area.y + area.height, bounds.y + bounds.height) - y,
  };
}

export function unionBounds(a: CompanionBounds, b: CompanionBounds): CompanionBounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** 카드 하나가 그림자까지 들어가는 자리. */
export function roomAround(card: CompanionBounds): CompanionBounds {
  return {
    x: card.x - MARGIN.left,
    y: card.y - MARGIN.top,
    width: card.width + MARGIN.left + MARGIN.right,
    height: card.height + MARGIN.top + MARGIN.bottom,
  };
}

/** 퀵 입력을 여는 순간의 방. 여기서 채팅으로 넓어질 자리까지 미리 넣는다. */
export function quickRoom(
  workArea: CompanionPlacementArea,
  anchor: CompanionPlacementAnchor | null,
  quickWidth: number,
  chatSize: { readonly width: number; readonly height: number },
): CompanionBounds {
  const reach = computeAdmiralQuickBounds(workArea, anchor, { width: quickWidth, height: QUICK_REACH });
  // 자리가 모자라면 목록은 반대쪽으로 펴진다.
  const flipped = { ...reach, y: Math.max(workArea.y, reach.y - 40), height: Math.min(workArea.height, reach.height + 80) };
  const room = unionBounds(roomAround(flipped), roomAround(computeCompanionChatBounds(workArea, anchor, chatSize)));
  if (!anchor) return room;
  // 키보드로 펴는 두 갈래는 제독 곁에 선다.
  const ways = computeAdmiralWaysPlacement(workArea, anchor, ADMIRAL_WAYS_SIZE);
  return unionBounds(room, roomAround({ ...ADMIRAL_WAYS_SIZE, x: workArea.x + ways.x, y: workArea.y + ways.y }));
}

/** 창 안에서 누를 수 있는 자리. 카드와, 카드 밖으로 편 것까지다. */
export function chatHitBounds(card: CompanionBounds, overflow: CompanionChatOverflow): CompanionBounds {
  return {
    x: card.x - overflow.left,
    y: card.y - overflow.top,
    width: card.width + overflow.left + overflow.right,
    height: card.height + overflow.top + overflow.bottom,
  };
}
