import type { CompanionBounds, CompanionPlacementArea } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

/** 카드의 그림자와 금줄이 번지는 자리. */
const MARGIN = { top: 22, right: 28, bottom: 40, left: 28 };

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

/** 창 안에서 누를 수 있는 자리. 카드와, 카드 밖으로 편 것까지다. */
export function chatHitBounds(card: CompanionBounds, overflow: CompanionChatOverflow): CompanionBounds {
  return {
    x: card.x - overflow.left,
    y: card.y - overflow.top,
    width: card.width + overflow.left + overflow.right,
    height: card.height + overflow.top + overflow.bottom,
  };
}
