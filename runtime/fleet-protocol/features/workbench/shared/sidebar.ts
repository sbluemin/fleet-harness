import type { CommodoreListResponse } from "../../commodore/shared/contracts/theaters.js";

/**
 * 왼쪽 목록의 섹션 배치 — 좌측 목록 한 줄(사령관 또는 TaskForce)의 소속을 기억한다.
 * `membership` 키와 `move`·`create` 명령의 행 id는 사령관 UUID와 TF UUID를 함께 받는다
 * (둘 다 UUID 모양이라 판정은 같다). 알 수 없는 id는 읽을 때 정리된다.
 */
/** 사건과 주소의 이름은 옛 앱이 쓰는 그대로다. */
export const SIDEBAR_CHANNEL = "commodore-sidebar";
export const SIDEBAR_API_PATH = "/api/v1/commodore/sidebar";
export const SIDEBAR_ORDER_API_PATH = "/api/v1/commodore/order";
export const MAX_SIDEBAR_SECTIONS = 100;
export const MAX_SIDEBAR_SECTION_NAME = 80;

export interface SidebarSection {
  id: string;
  name: string;
  collapsed: boolean;
}

export interface SidebarLayout {
  sections: SidebarSection[];
  membership: Record<string, string>;
  unsectionedCollapsed: boolean;
}

export const EMPTY_SIDEBAR_LAYOUT: SidebarLayout = { sections: [], membership: {}, unsectionedCollapsed: false };

export type SidebarCommand =
  | { op: "create"; name: string; afterId?: string | undefined; rowId?: string | undefined }
  | { op: "rename"; sectionId: string; name: string }
  | { op: "reorder"; sectionId: string; direction: "up" | "down" }
  | { op: "collapse"; sectionId: string | null; collapsed: boolean }
  | { op: "delete"; sectionId: string; confirm: true }
  // 행 드롭은 이웃을, 제목 드롭은 섹션 끝을 지정한다. 다른 창의 전체 순서를 덮어쓰지 않는다.
  // rowId/targetId 자리에는 사령관 또는 TF의 행 id가 든다. 라우터의 사령관 판정과 헷갈리지 않게
  // 이름이 다르다 — 행 판정은 호스트의 sidebar assert가 맡는다.
  | { op: "move"; rowId: string; sectionId: string | null; targetId?: string | undefined; after?: boolean | undefined };

/** 배치를 바꾼 뒤의 왼쪽 목록. */
export interface SidebarResponse extends CommodoreListResponse { readonly createdSectionId?: string }
