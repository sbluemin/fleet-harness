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
/** 가운데 칸이 지키는 가로세로 비율. 가장 좁은 폭에서도 최소 높이가 남는다. */
const RATIO = REST_MAX_WIDTH / REST_MAX_HEIGHT;
const REST_MARGIN_Y = 28;
/** 대화는 제독이 설 자리를 한쪽에 남긴다. */
const AVATAR_ROOM = 110;
/** 남는 폭이 이만큼이면 두 칸 사이 가운데에 선다. 모자라면 펴 둔 칸 쪽에 붙어 반대편을 비운다. */
const CENTERED_FROM = 240;

export interface DeskSize { readonly width: number; readonly height: number }

/** 사람이 끌어 정한 크기. */
export interface DeskWanted {
  /** 비율이 정해져 있어 폭 하나로 적는다. 없으면 정한 적이 없다. */
  readonly width?: number;
  /** 옆 칸에 눌려 좁아진 모양으로 끌었으면 그 폭과 그때 남아 있던 자리. 자리가 더 나면 제 비율로 돌아온다. */
  readonly squeezed?: { readonly width: number; readonly room: number };
}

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

const tallestOf = ({ height }: DeskSpace): number => Math.max(1, height - DESK_EDGE * 2);
const widestOf = (room: number, wide: boolean): number => wide ? room : Math.max(Math.min(room, TALK_MIN_WIDTH + 20), room - AVATAR_ROOM);

/** 저장해 둔 크기를 읽는다. 1.395.0은 폭과 높이를 `x`로 나눠 따로 적었다. 넓이가 같은 한 크기로 옮긴다. */
export function readDeskWanted(raw: string | null | undefined): DeskWanted {
  const [width = 0, height = 0] = (raw ?? "").split("x").map(Number);
  const size = width > 0 && height > 0 ? Math.sqrt(width * height * RATIO) : width > 0 ? width : height * RATIO;
  return size > 0 ? { width: size } : {};
}

/** 보이는 모양 그대로 `factor`만큼 키우거나 줄인다. 한쪽이 한계에 닿으면 다른 쪽도 함께 멈춘다. */
export function scaleCenter(from: DeskSize, factor: number, space: DeskSpace, wide: boolean): DeskWanted {
  const room = roomOf(space);
  const least = Math.max(centerMinWidth(wide) / from.width, MIN_HEIGHT / from.height);
  const most = Math.min(widestOf(room, wide) / from.width, tallestOf(space) / from.height);
  const scale = Math.max(Math.min(1, least), Math.min(Math.max(1, most), factor));
  const width = Math.round(from.width * scale);
  const full = Math.round(from.height * scale) * RATIO;
  return Math.abs(full - width) < 2 ? { width: full } : { width: full, squeezed: { width, room } };
}

/** 고정한 가운데 칸은 옆 칸이 접혀도 제자리에 있다. 가려지거나 좁아서 못 쓰게 되면 `null`이다. */
export function keepCenter(held: DeskCenter | null, space: DeskSpace, wide: boolean): DeskCenter | null {
  return held !== null && held.width >= centerMinWidth(wide) && held.height <= tallestOf(space) && held.y >= DESK_EDGE - 1 && held.y + held.height <= space.height
    && held.x >= space.left + GAP - 1 && held.x + held.width <= space.width - space.right - GAP + 1 ? held : null;
}

/** 가운데 칸의 자리. `wanted`는 사람이 끌어 정한 크기이고, 좁은 화면에서 줄여 보여도 그대로 남는다. */
export function placeCenter(space: DeskSpace, wide: boolean, wanted: DeskWanted): DeskCenter {
  const room = Math.max(1, roomOf(space));
  const height = Math.round(Math.min(tallestOf(space), Math.max(MIN_HEIGHT, wanted.width === undefined ? Math.min(space.height - REST_MARGIN_Y * 2, REST_MAX_HEIGHT) : wanted.width / RATIO)));
  const y = Math.round((space.height - height) / 2);
  const least = centerMinWidth(wide);
  if (room < least) {
    // 옆 칸을 접고도 모자란 화면이다. 더 줄이지 않고 옆 칸에 걸친다.
    const width = Math.min(least, space.width - GAP * 2);
    return { x: Math.round(Math.max(GAP, Math.min(space.left + GAP, space.width - GAP - width))), y, width, height, centered: false };
  }
  const most = widestOf(room, wide);
  const rest = room - AVATAR_ROOM * 2 >= WIDE_MIN_WIDTH ? Math.min(REST_MAX_WIDTH, room - AVATAR_ROOM * 2) : Math.min(WIDE_MIN_WIDTH, most);
  const { squeezed } = wanted;
  const width = Math.round(Math.min(most, Math.max(least, squeezed && room <= squeezed.room ? squeezed.width : wanted.width === undefined ? rest : height * RATIO)));
  const extra = space.width - space.left - space.right - width;
  const centered = extra > CENTERED_FROM || (space.left > 0) === (space.right > 0);
  const offset = centered ? extra / 2 : space.left > 0 ? GAP : extra - GAP;
  return { x: Math.round(space.left + offset), y, width, height, centered };
}
