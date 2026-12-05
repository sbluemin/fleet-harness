import type { SidebarRemotePage } from "@fleet-console/protocol/features/workspace/shared/sidebar-remote";

/**
 * 계약 9절 호환 기간 한정으로 유지하는 사이드바·명부 페어링 단독(pairing-only) 입장 허용 목록.
 *
 * `fleet-protocol/desktop/sidebar.ts`의 `SIDEBAR_OPERATIONS`를 동적으로 읽거나 접두 일치(`startsWith`)로
 * 판정하면 새 경로가 입장 예외를 물려받을 수 있으므로, `fleet-core` 안에 계약 9절의 18개 전체 경로를
 * 리터럴로 고정해 원격 입장 판정과 리라이트가 정확히 같은 맵 하나만 읽도록 잠근다.
 *
 * `groupCreate`·`saveSettings`는 대상 기능이 제거되어 퇴역(`retired: true`)으로 남긴다. 페어링·쓰기
 * 권한 검사는 기존대로 거친 뒤 410 명시 오류로 거절하며 어떤 상태도 바꾸지 않는다.
 * `runtime` 읽기 응답의 구형 필드(`groups`, `preferences`, `objective.groupId`)도 이 모듈에서만 덧붙인다.
 *
 * 퇴역 조건(계약 9절): Desktop 0.49.2 이하(및 명부 경로는 Mobile 0.10.0 이하) 호환 종료 시 이 모듈과
 * 관련 입장 예외·리라이트를 함께 제거한다.
 */
export interface FrozenSidebarRoute {
  readonly operation: string;
  readonly method: "GET" | "POST";
  readonly targetPath: string;
  readonly read: boolean;
  /** 기능이 제거돼 구형 셸 호환용 명시 오류(410)만 돌려주는 경로. */
  readonly retired?: true;
}

export const FROZEN_LEGACY_ROSTER_PATH = "/api/v1/console-roster";
export const LEGACY_SIDEBAR_RETIRED_STATUS = 410;
export const LEGACY_SIDEBAR_RETIRED_ERROR = "feature_retired_update_required";

export const FROZEN_SIDEBAR_ROUTES: ReadonlyMap<string, FrozenSidebarRoute> = new Map([
  ["/api/v1/console-sidebar/folders", { operation: "folders", method: "POST", targetPath: "/api/v1/theaters/folder-listings", read: true }],
  ["/api/v1/console-sidebar/folderGrant", { operation: "folderGrant", method: "POST", targetPath: "/api/v1/theaters/folder-grants", read: false }],
  ["/api/v1/console-sidebar/addTheater", { operation: "addTheater", method: "POST", targetPath: "/api/v1/commodore/theaters/add", read: false }],
  ["/api/v1/console-sidebar/runtime", { operation: "runtime", method: "GET", targetPath: "/api/v1/console-roster/runtime", read: true }],
  ["/api/v1/console-sidebar/changes", { operation: "changes", method: "GET", targetPath: "/api/v1/console-roster/changes", read: true }],
  ["/api/v1/console-sidebar/alias", { operation: "alias", method: "POST", targetPath: "/api/v1/commodore/alias", read: false }],
  ["/api/v1/console-sidebar/patch", { operation: "patch", method: "POST", targetPath: "/api/v1/objectives/objective/patch", read: false }],
  ["/api/v1/console-sidebar/archive", { operation: "archive", method: "POST", targetPath: "/api/v1/objectives/objective/archive", read: false }],
  ["/api/v1/console-sidebar/complete", { operation: "complete", method: "POST", targetPath: "/api/v1/objectives/objective/complete", read: false }],
  ["/api/v1/console-sidebar/createCommodore", { operation: "createCommodore", method: "POST", targetPath: "/api/v1/commodore/create", read: false }],
  ["/api/v1/console-sidebar/deletePreview", { operation: "deletePreview", method: "POST", targetPath: "/api/v1/commodore/delete-preview", read: true }],
  ["/api/v1/console-sidebar/deleteCommodore", { operation: "deleteCommodore", method: "POST", targetPath: "/api/v1/commodore/delete", read: false }],
  ["/api/v1/console-sidebar/groupCreate", { operation: "groupCreate", method: "POST", targetPath: "/api/v1/objectives/records/groups", read: false, retired: true }],
  ["/api/v1/console-sidebar/saveSettings", { operation: "saveSettings", method: "POST", targetPath: "/api/v1/console-roster/preferences", read: false, retired: true }],
  ["/api/v1/console-sidebar/taskforces", { operation: "taskforces", method: "POST", targetPath: "/api/v1/taskforce/list", read: true }],
  ["/api/v1/console-sidebar/taskforceCreate", { operation: "taskforceCreate", method: "POST", targetPath: "/api/v1/taskforce/create", read: false }],
  ["/api/v1/console-sidebar/taskforceUpdate", { operation: "taskforceUpdate", method: "POST", targetPath: "/api/v1/taskforce/update", read: false }],
  ["/api/v1/console-sidebar/taskforceDelete", { operation: "taskforceDelete", method: "POST", targetPath: "/api/v1/taskforce/delete", read: false }],
]);

/** 구형 Desktop 0.42.0–0.49.2 사이드바가 읽는 고정 정책 투영. 현행 경로(`/api/v1/console-roster/runtime`)에는 싣지 않는다. */
export function withLegacySidebarRuntimeCompat(page: SidebarRemotePage): Record<string, unknown> {
  return {
    ...page,
    objectives: page.objectives.map((entry) => ({
      ...entry,
      objective: { ...entry.objective, groupId: null },
    })),
    groups: [],
    preferences: {
      sort: { key: "progress", direction: "desc", answerFirst: true, grouped: false },
      folds: { fresh: false, done: false, settled: false },
      keepExpanded: true,
      showSettled: true,
    },
  };
}

export function legacySidebarRetiredBody(operation: string): { readonly error: typeof LEGACY_SIDEBAR_RETIRED_ERROR; readonly operation: string; readonly message: string } {
  return {
    error: LEGACY_SIDEBAR_RETIRED_ERROR,
    operation,
    message: "This sidebar operation was retired; update Fleet Desktop.",
  };
}

/**
 * `getPathname(req)`의 WHATWG URL 파싱이 `..`/`.`이나 `//host/...`를 정규화하기 전의 원시 경로를
 * 꺼낸다. 단일 `/`로 시작하는 원시 경로가 정규화된 `pathname`과 완전히 같을 때만 일치로 인정한다.
 */
function rawRequestPathname(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.startsWith("/") || rawUrl.startsWith("//")) return null;
  const queryIndex = rawUrl.indexOf("?");
  return queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
}

export function lookupFrozenSidebarRoute(rawUrl: string | undefined, pathname: string): FrozenSidebarRoute | null {
  const rawPath = rawRequestPathname(rawUrl);
  if (rawPath === null || rawPath !== pathname) return null;
  return FROZEN_SIDEBAR_ROUTES.get(rawPath) ?? null;
}

export function isExactLegacyRosterPath(rawUrl: string | undefined, pathname: string): boolean {
  const rawPath = rawRequestPathname(rawUrl);
  return rawPath !== null && rawPath === pathname && rawPath === FROZEN_LEGACY_ROSTER_PATH;
}
