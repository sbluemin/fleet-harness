/** 화면 끝과 칸 사이, 칸과 칸 사이. */
export const DESK_EDGE = 10;
const GAP = 10;
/** 대화와, 폭이 있어야 읽히는 화면(플로우, 더 월드, 모델, 설정)의 최소 폭. 더 월드는 이보다 낮으면 단추가 카드를 덮는다. */
const TALK_MIN_WIDTH = 480;
const WIDE_MIN_WIDTH = 860;
const MIN_HEIGHT = 560;
/** 사람이 크기를 정하기 전의 모습. */
const REST_MAX_WIDTH = 1180;
const REST_MAX_HEIGHT = 780;
const REST_MARGIN_Y = 28;
/** 대화는 제독이 설 자리를 한쪽에 남긴다. */
const AVATAR_ROOM = 110;
/** 남는 폭이 이만큼이면 두 칸 사이 가운데에 선다. 모자라면 펴 둔 칸 쪽에 붙어 반대편을 비운다. */
const CENTERED_FROM = 240;

export interface DeskSize { readonly width: number; readonly height: number }

export interface DeskSpace {
  /** 창의 안쪽 크기. */
  readonly width: number;
  readonly height: number;
  /** 펴 둔 왼쪽과 오른쪽 칸이 화면 끝에서부터 차지하는 폭. 접혔으면 0이다. */
  readonly left: number;
  readonly right: number;
}

export interface DeskCenter extends DeskSize {
  readonly x: number;
  readonly y: number;
  /** 가운데를 지키며 자라는가. 아니면 한쪽 변이 옆 칸에 붙어 있다. */
  readonly centered: boolean;
}

const roomOf = ({ width, left, right }: DeskSpace): number => width - left - right - GAP * 2;
export const centerMinWidth = (wide: boolean): number => wide ? WIDE_MIN_WIDTH : TALK_MIN_WIDTH;

/** 이 화면이 설 폭이 남는가. */
export const centerFits = (space: DeskSpace, wide: boolean): boolean => roomOf(space) >= centerMinWidth(wide);

/** 가운데 칸의 자리. `wanted`는 사람이 끌어 정한 폭과 높이이고, 좁은 화면에서 줄여 보여도 그대로 남는다. */
export function placeCenter(space: DeskSpace, wide: boolean, wanted: Partial<DeskSize>): DeskCenter {
  const room = Math.max(1, roomOf(space));
  const tallest = Math.max(1, space.height - DESK_EDGE * 2);
  const height = Math.round(Math.min(tallest, Math.max(MIN_HEIGHT, wanted.height ?? Math.min(space.height - REST_MARGIN_Y * 2, REST_MAX_HEIGHT))));
  const y = Math.round((space.height - height) / 2);
  const least = centerMinWidth(wide);
  if (room < least) {
    // 옆 칸을 접고도 모자란 화면이다. 더 줄이지 않고 옆 칸에 걸친다.
    const width = Math.min(least, space.width - GAP * 2);
    return { x: Math.round(Math.max(GAP, Math.min(space.left + GAP, space.width - GAP - width))), y, width, height, centered: false };
  }
  const most = wide ? room : Math.max(Math.min(room, least + 20), room - AVATAR_ROOM);
  const rest = room - AVATAR_ROOM * 2 >= WIDE_MIN_WIDTH ? Math.min(REST_MAX_WIDTH, room - AVATAR_ROOM * 2) : Math.min(WIDE_MIN_WIDTH, most);
  const width = Math.round(Math.min(most, Math.max(least, wanted.width ?? rest)));
  const extra = space.width - space.left - space.right - width;
  const centered = extra > CENTERED_FROM || (space.left > 0) === (space.right > 0);
  const offset = centered ? extra / 2 : space.left > 0 ? GAP : extra - GAP;
  return { x: Math.round(space.left + offset), y, width, height, centered };
}
