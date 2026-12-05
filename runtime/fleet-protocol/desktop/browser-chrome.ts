/**
 * 플릿 브라우저 크롬 투영·스페이스·페이지 대화상자·포인터·프로필의 공유 계약.
 *
 * 이 파일은 Node·브라우저·셸 렌더러 어디서나 가져다 쓸 수 있도록 런타임 전용 API 를 두지 않는다.
 */

/**
 * 영속 브라우저 프로필 id 로 받아들이는 모양. 이 id 는 셸에서 디렉터리 이름이 되므로 Windows 파일명으로
 * 안전한 문자만 남긴다 — 점·콜론을 빼면 예약 이름과 확장자 해석 문제도 함께 사라진다.
 */
export const DESKTOP_BROWSER_PROFILE_ID = /^[A-Za-z0-9_-]{1,64}$/u;
/** 지금은 프로필이 하나뿐이다. 저장 키를 id 로 잡아 두어 이름 붙인 여러 프로필이 나중에 이주 없이 붙는다. */
export const DESKTOP_BROWSER_DEFAULT_PROFILE = "default";

/**
 * 플릿 브라우저 스페이스 계약 — Console(탭의 소속·쓰기 정책·상한)과 셸(표시·선택·그리드)이 함께 읽는다.
 *
 * 브라우저는 Console 전체에 하나이고 쿠키·로그인 프로필도 하나다. 그 안의 탭은 스페이스로 나뉘어 화면만 따로 보인다.
 * - 사령관 스페이스(`commodore:<commodoreId>`) — 사령관마다 하나. 그 사령관 세션과 그 사령관이 소유한 Objective 의 지휘관·구성원이
 *   함께 쓴다. 사령관이 있는 동안 탭이 없어도 존재한다.
 * - 디폴트 스페이스(`DESKTOP_BROWSER_DEFAULT_SPACE_ID`) — 사람이 연 탭과, 사령관에 묶이지 않은 세션의 탭이 선다.
 * 어느 스페이스를 화면에 띄울지는 셸이 정하고 기억한다. Console 은 탭마다 스페이스와 연 쪽을 적어 에이전트의 쓰기를 가리고,
 * 표시 탭(`activeTabId`) 하나만 안다.
 */
export const DESKTOP_BROWSER_DEFAULT_SPACE_ID = "default";
export const DESKTOP_BROWSER_COMMODORE_SPACE_PREFIX = "commodore:";
/** 동시 생성 예약까지 센 탭 상한 — 네이티브 뷰의 자원 사용을 제한한다. 사령관 스페이스는 그 사령관의 모든 Objective 가 모이므로 디폴트의 두 배다. */
export const DESKTOP_BROWSER_TAB_LIMITS = { commodore: 16, default: 8, total: 32 } as const;
export type DesktopBrowserSpaceKind = "commodore" | "default";

export function commodoreBrowserSpaceId(commodoreId: string): string {
  return `${DESKTOP_BROWSER_COMMODORE_SPACE_PREFIX}${commodoreId}`;
}

export function commodoreOfBrowserSpace(spaceId: string): string | null {
  return spaceId.startsWith(DESKTOP_BROWSER_COMMODORE_SPACE_PREFIX) ? spaceId.slice(DESKTOP_BROWSER_COMMODORE_SPACE_PREFIX.length) || null : null;
}

export function browserSpaceKindOf(spaceId: string): DesktopBrowserSpaceKind {
  return commodoreOfBrowserSpace(spaceId) ? "commodore" : "default";
}

export function browserSpaceTabLimit(spaceId: string): number {
  return DESKTOP_BROWSER_TAB_LIMITS[browserSpaceKindOf(spaceId)];
}

/**
 * 페이지가 띄워 답을 기다리는 alert·confirm. 크롬은 페이지 위에 그리고, 답은 Console 의 REST 로 보낸다. `id` 는 대화상자마다
 * 새로 붙는다 — 답은 이 id 를 함께 보내고, 이미 닫힌 대화상자에 대한 늦은 답이 다음 대화상자에 적용되지 않게 한다.
 */
export interface DesktopBrowserPageDialog {
  readonly id: string;
  readonly type: "alert" | "confirm";
  readonly message: string;
  /**
   * 대화상자를 띄운 프레임의 출처 — 끼워 넣은 다른 출처의 페이지가 탭의 이름으로 말하지 못하게 크롬이 이 출처를 보인다.
   * 주소 전체가 아니라 출처만 실어 길이로 잘려 나가는 일이 없다. 불투명 출처(sandbox·data:)는 `"null"` 이다.
   */
  readonly origin?: string;
}

export interface DesktopBrowserTabViewport {
  readonly preset: DesktopBrowserViewportPreset;
  readonly width: number;
  readonly height: number;
  readonly setBy: "user" | "agent" | null;
}

export interface DesktopBrowserChromeTab {
  readonly id: string;
  readonly spaceId: string;
  readonly url: string;
  readonly title: string;
  /** `data:` 아이콘 URL 이거나 없음. 크롬은 이 값을 이미지 소스로만 쓴다. */
  readonly favicon: string | null;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly dialog?: DesktopBrowserPageDialog;
  /** A3/C3/V1: 탭 단위 뷰포트(지정된 경우). 없으면 스페이스/전역 뷰포트를 따른다. */
  readonly viewport?: DesktopBrowserTabViewport;
  /** C2: 이 탭을 최근·현재 조작 중인 에이전트 표시 이름. */
  readonly activeActor?: string;
}

export type DesktopBrowserViewportPreset = "responsive" | "mobile" | "tablet";
/** 스페이스의 에이전트 탭을 누가 모는가. 사람이 가져가면 돌려줄 때까지 `user` 다. */
export type DesktopBrowserControl = "agent" | "user";

/** 에이전트가 마지막으로 보낸 포인터 — 셸이 페이지 위에 커서를 그린다. 좌표는 그 탭 뷰포트의 CSS px 이고, `seq` 는 같은 자리의 연속 동작도 가른다. */
export interface DesktopBrowserPointer {
  readonly tabId: string;
  readonly x: number;
  readonly y: number;
  readonly kind: "move" | "click" | "type" | "scroll";
  readonly seq: number;
  /** 그 입력을 보낸 AI 의 표시 이름(사령관·지휘관·구성원). 모르면 없거나 빈 문자열이고 셸이 스페이스 이름으로 대신한다. */
  readonly actor?: string;
}

/** C1: 에이전트가 `handoff` 로 사람에게 부탁한 조치 메타데이터. */
export interface DesktopBrowserAttention {
  readonly reason: string;
  /** 대기 타임아웃 예정 시각(epoch ms). 연장 시 갱신된다. */
  readonly expiresAt?: number;
  /** 요청 시작 시각(epoch ms). */
  readonly requestedAt?: number;
  /** 요청을 보낸 탭 id. */
  readonly tabId?: string;
  /** 요청을 보낸 탭 제목(표시용). */
  readonly tabTitle?: string;
  /** 요청을 보낸 에이전트 표시 이름(목표/구성원). */
  readonly actor?: string;
}

/** C2: 스페이스 안에서 지금 실행 중이거나 막 끝난 에이전트 동작 요약(백그라운드 탭 포함). */
export interface DesktopBrowserActiveAction {
  readonly tabId: string;
  readonly actor: string;
  readonly tool: string;
  readonly summary: string;
  readonly startedAt: number;
}

/** 크롬 투영의 스페이스 한 칸. 디폴트와 모든 사령관 스페이스가 탭이 없어도 실린다 — 디폴트가 맨 앞이다. */
export interface DesktopBrowserChromeSpace {
  readonly id: string;
  readonly kind: DesktopBrowserSpaceKind;
  /** 사람이 읽는 이름 — 사령관 이름. 모르면 빈 문자열이고 크롬이 기본 낱말을 쓴다. */
  readonly label: string;
  /** 이 스페이스의 에이전트가 지금 브라우저를 쓰는 중인가. */
  readonly driving: boolean;
  /** 에이전트의 작업 탭인 이 스페이스의 탭들. */
  readonly agentTabIds: readonly string[];
  /** 이 스페이스의 뷰포트 프리셋 — 뷰포트는 스페이스마다 따로다. */
  readonly viewportPreset: DesktopBrowserViewportPreset;
  /** 제어권. 없으면 `agent` 다 — 이 필드를 모르는 Console 과 섞여도 브라우저가 닫히지 않게 선택 항목이다. */
  readonly control?: DesktopBrowserControl;
  /** 에이전트가 사람에게 부탁한 일. 사람이 제어를 돌려주면 사라진다. */
  readonly attention?: DesktopBrowserAttention | null;
  readonly pointer?: DesktopBrowserPointer | null;
  /** C2: 스페이스 내 현재 에이전트 동작(사람이 다른 탭을 보는 중에도 백그라운드 작업 칩으로 표시). */
  readonly activeAction?: DesktopBrowserActiveAction | null;
}

/** Console 이 소유한 브라우저 상태의 크롬용 투영. 셸은 이것을 그리기만 하고 바꾸는 일은 Console 의 REST 로 요청한다. */
export interface DesktopBrowserChrome {
  readonly browserId: string;
  readonly spaces: readonly DesktopBrowserChromeSpace[];
  readonly tabs: readonly DesktopBrowserChromeTab[];
  /** 사람 화면에 띄운 탭. 셸은 이 탭의 스페이스를 따라가고, 스페이스를 옮길 때는 이 값을 바꿔 달라고 요청한다. */
  readonly activeTabId: string | null;
  readonly viewport: { readonly preset: DesktopBrowserViewportPreset; readonly width: number; readonly height: number; readonly setBy: "user" | "agent" | null };
  /** 에이전트가 브라우저를 조작 중인가. */
  readonly driving: boolean;
  /** 이 브라우저가 쓰는 영속 프로필 id. `null` 이면 임시 세션이다. */
  readonly profile: string | null;
  /** 새 세션이 시작하는 프로필. */
  readonly defaultProfile: string | null;
  readonly available: boolean;
  /** 사용할 수 없는 까닭 — 공유 중이거나(shared) 이 Console 이 Desktop 을 쓰지 못할 때(desktop_required). */
  readonly reason: "desktop_required" | "shared" | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isSafeId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/u.test(value);
const isShortText = (value: unknown, max = 4096): value is string => typeof value === "string" && value.length <= max;
const isFaviconUrl = (value: unknown): value is string | null => value === null || (typeof value === "string" && value.length <= 65536 && /^(?:data:image\/[a-z0-9.+-]+[;,]|https?:)/iu.test(value));

function isDesktopBrowserTabViewport(value: unknown): value is DesktopBrowserTabViewport {
  return isRecord(value)
    && ["responsive", "mobile", "tablet"].includes(String(value.preset))
    && isFiniteNumber(value.width) && isFiniteNumber(value.height)
    && (value.setBy === null || value.setBy === "user" || value.setBy === "agent");
}

function isDesktopBrowserAttention(value: unknown): value is DesktopBrowserAttention {
  return isRecord(value)
    && isShortText(value.reason, 512)
    && (value.expiresAt === undefined || (isFiniteNumber(value.expiresAt) && value.expiresAt >= 0))
    && (value.requestedAt === undefined || (isFiniteNumber(value.requestedAt) && value.requestedAt >= 0))
    && (value.tabId === undefined || isSafeId(value.tabId))
    && (value.tabTitle === undefined || isShortText(value.tabTitle, 1024))
    && (value.actor === undefined || isShortText(value.actor, 256));
}

function isDesktopBrowserActiveAction(value: unknown): value is DesktopBrowserActiveAction {
  return isRecord(value)
    && isSafeId(value.tabId)
    && isShortText(value.actor, 256)
    && isShortText(value.tool, 128)
    && isShortText(value.summary, 512)
    && isFiniteNumber(value.startedAt) && value.startedAt >= 0;
}

function isDesktopBrowserPointer(value: unknown): value is DesktopBrowserPointer {
  return isRecord(value) && isSafeId(value.tabId) && isFiniteNumber(value.x) && isFiniteNumber(value.y)
    && (value.kind === "move" || value.kind === "click" || value.kind === "type" || value.kind === "scroll") && Number.isSafeInteger(value.seq)
    && (value.actor === undefined || isShortText(value.actor, 256));
}

export function isDesktopBrowserChrome(value: unknown): value is DesktopBrowserChrome {
  if (!isRecord(value) || !isSafeId(value.browserId) || !Array.isArray(value.spaces) || !Array.isArray(value.tabs) || value.tabs.length > 64 || value.spaces.length > 64) return false;
  const viewport = value.viewport;
  return value.spaces.every((space) => isRecord(space) && isSafeId(space.id) && (space.kind === "commodore" || space.kind === "default") && isShortText(space.label, 512)
      && typeof space.driving === "boolean" && Array.isArray(space.agentTabIds) && space.agentTabIds.every(isSafeId) && ["responsive", "mobile", "tablet"].includes(String(space.viewportPreset))
      && (space.control === undefined || space.control === "agent" || space.control === "user")
      && (space.attention === undefined || space.attention === null || isDesktopBrowserAttention(space.attention))
      && (space.pointer === undefined || space.pointer === null || isDesktopBrowserPointer(space.pointer))
      && (space.activeAction === undefined || space.activeAction === null || isDesktopBrowserActiveAction(space.activeAction)))
    && value.tabs.every((tab) => isRecord(tab) && isSafeId(tab.id) && isSafeId(tab.spaceId) && isShortText(tab.url, 4096) && isShortText(tab.title, 1024) && isFaviconUrl(tab.favicon)
      && typeof tab.loading === "boolean" && typeof tab.canGoBack === "boolean" && typeof tab.canGoForward === "boolean"
      && (tab.dialog === undefined || (isRecord(tab.dialog) && isSafeId(tab.dialog.id) && (tab.dialog.type === "alert" || tab.dialog.type === "confirm") && isShortText(tab.dialog.message, 2000) && (tab.dialog.origin === undefined || isShortText(tab.dialog.origin, 512))))
      && (tab.viewport === undefined || isDesktopBrowserTabViewport(tab.viewport))
      && (tab.activeActor === undefined || isShortText(tab.activeActor, 256)))
    && (value.activeTabId === null || isSafeId(value.activeTabId))
    && isRecord(viewport) && ["responsive", "mobile", "tablet"].includes(String(viewport.preset)) && isFiniteNumber(viewport.width) && isFiniteNumber(viewport.height)
    && (viewport.setBy === null || viewport.setBy === "user" || viewport.setBy === "agent")
    && typeof value.driving === "boolean" && (value.profile === null || (typeof value.profile === "string" && DESKTOP_BROWSER_PROFILE_ID.test(value.profile)))
    && (value.defaultProfile === null || (typeof value.defaultProfile === "string" && DESKTOP_BROWSER_PROFILE_ID.test(value.defaultProfile)))
    && typeof value.available === "boolean" && (value.reason === null || value.reason === "desktop_required" || value.reason === "shared");
}
