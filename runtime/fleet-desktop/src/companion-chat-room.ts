import {
  computeAdmiralQuickBounds,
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
  readonly bottom: number;
}

export function containsBounds(outer: CompanionBounds, inner: CompanionBounds): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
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
  return unionBounds(roomAround(flipped), roomAround(computeCompanionChatBounds(workArea, anchor, chatSize)));
}

/** 창 안에서 누를 수 있는 자리. 카드와, 카드 밖으로 펼친 목록이다. */
export function chatHitBounds(card: CompanionBounds, overflow: CompanionChatOverflow): CompanionBounds {
  return { x: card.x, y: card.y - overflow.top, width: card.width, height: card.height + overflow.top + overflow.bottom };
}
