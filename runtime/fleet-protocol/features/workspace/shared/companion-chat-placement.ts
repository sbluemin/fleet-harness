/**
 * 제독 대화창이 설 자리. 데스크톱 컴패니언의 별도 창과 콘솔 안의 팝오버가 같은 계산을 쓴다.
 * 좌표는 `workArea`와 같은 좌표계이고, 앵커만 `workArea` 왼쪽 위에서 잰다.
 */

export const COMPANION_CHAT_DEFAULT_WIDTH = 460;
export const COMPANION_CHAT_DEFAULT_HEIGHT = 620;
export const COMPANION_CHAT_MIN_WIDTH = 320;
export const COMPANION_CHAT_MIN_HEIGHT = 360;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_X = 76;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_TOP = 88;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM = 44;
const COMPANION_CHAT_EDGE_MARGIN = 12;
/** 입안 무대의 창 크기. 넓은 크기가 다 들어가지 않는 화면에서는 작은 크기를 쓰고, 그마저 모자라는 쪽만 줄인다. */
const COMPANION_PLANNING_SIZE = { width: 960, height: 720 };
const COMPANION_PLANNING_COMPACT_SIZE = { width: 880, height: 660 };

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
  const fitsRight = rightCandidate <= maxX;
  const fitsLeft = leftCandidate >= minX;

  const aboveCandidateY = Math.round(screenAnchorY - clearanceTop - height);
  const belowCandidateY = Math.round(screenAnchorY + clearanceBottom);
  const fitsAbove = aboveCandidateY >= minY;
  const fitsBelow = belowCandidateY <= maxY;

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

/** 대화 창을 입안 무대 크기로 펼친 자리. 제독 쪽 변을 고정하고 화면 안쪽으로 넓힌다. 이미 더 큰 창은 줄이지 않는다. */
export function computeCompanionPlanningBounds(
  workArea: CompanionPlacementArea,
  chat: CompanionBounds,
  anchor: CompanionPlacementAnchor | null,
): CompanionBounds {
  const margin = COMPANION_CHAT_EDGE_MARGIN * 2;
  const roomy = workArea.width - margin >= COMPANION_PLANNING_SIZE.width
    && workArea.height - margin >= COMPANION_PLANNING_SIZE.height;
  const target = roomy ? COMPANION_PLANNING_SIZE : COMPANION_PLANNING_COMPACT_SIZE;
  const width = Math.max(chat.width, target.width);
  const height = Math.max(chat.height, target.height);
  // 제독의 자리를 모르면 가까운 화면 끝을 고정한다.
  const centerX = chat.x + chat.width / 2;
  const keepLeft = anchor
    ? workArea.x + anchor.x <= centerX
    : centerX <= workArea.x + workArea.width / 2;
  return fitCompanionBounds(workArea, {
    x: keepLeft ? chat.x : chat.x + chat.width - width,
    y: chat.y + (chat.height - height) / 2,
    width,
    height,
  });
}
