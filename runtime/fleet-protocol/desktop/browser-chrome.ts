import {
  isMongleBaseId,
  isPromotedBaseId,
} from "../features/commodore/shared/avatars.js";
import { isIdentityTone, type IdentityTone } from "../features/commodore/shared/identity-tones.js";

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

/** 캡처 때 확인한 탭과 문서. 주소나 제목으로 원본을 추측하지 않는다. */
export interface BrowserScreenshotSource {
  readonly tabId: string;
  readonly spaceId: string;
  readonly documentId: string;
}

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
 * 페이지가 띄워 답을 기다리는 alert·confirm·prompt. 크롬은 페이지 위에 그리고, 답은 Console 의 REST 로 보낸다. `id` 는
 * 대화상자마다 새로 붙는다 — 답은 이 id 를 함께 보내고, 이미 닫힌 대화상자에 대한 늦은 답이 다음 대화상자에 적용되지 않게 한다.
 */
export interface DesktopBrowserPageDialog {
  readonly id: string;
  readonly type: "alert" | "confirm" | "prompt";
  readonly message: string;
  /** `type === "prompt"` 일 때 페이지가 넘긴 기본 입력값. */
  readonly defaultPrompt?: string;
  /**
   * 대화상자를 띄운 프레임의 출처 — 끼워 넣은 다른 출처의 페이지가 탭의 이름으로 말하지 못하게 크롬이 이 출처를 보인다.
   * 주소 전체가 아니라 출처만 실어 길이로 잘려 나가는 일이 없다. 불투명 출처(sandbox·data:)는 `"null"` 이다.
   */
  readonly origin?: string;
}

export type DesktopBrowserViewportDisplayScale = "fit" | "actual";

export function isDesktopBrowserViewportDisplayScale(value: unknown): value is DesktopBrowserViewportDisplayScale {
  return value === "fit" || value === "actual";
}

export interface DesktopBrowserTabViewport {
  readonly preset: DesktopBrowserViewportPreset;
  readonly width: number;
  readonly height: number;
  readonly setBy: "user" | "agent" | null;
  /** 고정 뷰포트 표시 배율 모드 — `"fit"`(기본 자동 맞춤) 또는 `"actual"`(1:1 확대, CSS 크기는 유지). */
  readonly displayScale?: DesktopBrowserViewportDisplayScale;
}

export const DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS = 64;
export type DesktopBrowserPresenceMaskState = "ready" | "blocked" | "unknown";

/**
 * 뷰포트 CSS 크기 기준 [0, 1] 정규화 사각형 — 스트리밍된 웹 페이지 안의 민감·입력 영역이나
 * 교차 출처 iframe 처럼 협업 포인터를 가려야 하는 구역을 좌표만으로 전달한다(선택자·라벨·URL·값 미포함).
 */
export interface DesktopBrowserPresenceRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * 탭의 특정 `pageEpoch` 에 묶인 협업 포인터 차단 마스크.
 * 클라이언트는 마스크가 없거나, `state !== "ready"` 이거나, `pageEpoch` 가 탭 세대와 다르면 fail-closed 로 위치를 차단한다.
 */
export interface DesktopBrowserPresenceMask {
  readonly pageEpoch: number;
  readonly state: DesktopBrowserPresenceMaskState;
  readonly regions: readonly DesktopBrowserPresenceRegion[];
}

export const DESKTOP_BROWSER_TAB_ALIAS_MAX = 48;

export function isDesktopBrowserTabAlias(value: unknown): value is string {
  return typeof value === "string" && value.length <= DESKTOP_BROWSER_TAB_ALIAS_MAX && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export interface DesktopBrowserChromeTab {
  readonly alias?: string;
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
  /** C3: 이 탭을 현재 조작 중인 에이전트 참가자 id(개별 중지 대상 식별용). */
  readonly activeParticipantId?: string;
  /** V1: 탭 생성 시 부여되어 닫힐 때까지 바뀌지 않는 고정 번호(중복 제목 구분표용). */
  readonly displayNumber?: number;
  /** 원격 협업 `tab:<tabId>:<pageEpoch>` 대상을 맞추는 메인 프레임 문서 세대 번호. */
  readonly pageEpoch?: number;
  /** JPEG/스트림 속 민감영역·불명 상태를 가리는 정규화 포인터 차단 마스크. */
  readonly presenceMask?: DesktopBrowserPresenceMask;
}

export type DesktopBrowserViewportPreset = "responsive" | "mobile" | "tablet";
/** 스페이스의 에이전트 탭을 누가 모는가. 사람이 가져가면 돌려줄 때까지 `user` 다. */
export type DesktopBrowserControl = "agent" | "user";
/**
 * C2: 사람이 제어권을 돌려줄 때 함께 남기는 자기 보고 결과.
 * - `completed`: 사람이 요청 단계를 마쳤다고 선택하고 반환함(인증·결제 성공 증거가 아님)
 * - `incomplete`: 사람이 요청 단계를 마치지 않고(취소·보류) 반환함
 * - `unknown`: 선택 없이 반환되어 결과가 미확인임
 */
export type DesktopBrowserHandoffOutcome = "completed" | "incomplete" | "unknown";

export function isDesktopBrowserHandoffOutcome(value: unknown): value is DesktopBrowserHandoffOutcome {
  return value === "completed" || value === "incomplete" || value === "unknown";
}

/** C3: 인계 요청 성격. `"login"` 이면 같은 사이트 로그인 영향 범위를 함께 표시한다. */
export type DesktopBrowserHandoffKind = "login" | "general";

export function isDesktopBrowserHandoffKind(value: unknown): value is DesktopBrowserHandoffKind {
  return value === "login" || value === "general";
}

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
  /** C3: 인계 요청 성격(`"login"` 일 때 같은 사이트 로그인 공유 범위를 표시). */
  readonly kind?: DesktopBrowserHandoffKind;
  /** C3: 서버(PSL 기준)가 계산한 같은 사이트의 다른 열린 탭 수. */
  readonly sameSiteOtherTabCount?: number;
}

/** C2: 스페이스 안에서 지금 실행 중이거나 막 끝난 에이전트 동작 요약(백그라운드 탭 포함). */
export interface DesktopBrowserActiveAction {
  readonly tabId: string;
  readonly actor: string;
  readonly tool: string;
  readonly summary: string;
  readonly startedAt: number;
  /** V1: 이 동작을 실행 중인 에이전트 참가자 id(병렬 작업자 보존·구분용). */
  readonly participantId?: string;
}

/** C3: 같은 스페이스 안에서 현재 브라우저를 병렬 조작 중인 개별 에이전트 요약(개별 표시·중지용). */
export interface DesktopBrowserSpaceOperator {
  readonly participantId: string;
  readonly actor: string;
  readonly tabId: string | null;
  readonly active: boolean;
}

/** 스페이스 소유 사령관의 Console 몽글 아바타 외형(base·tone). 진급형(16–18)의 tone은 늘 null이다. */
export interface DesktopBrowserSpaceAvatar {
  readonly base: number;
  readonly tone: IdentityTone | null;
}

/** 스페이스 아바타 외형을 정제한다. 기본 스페이스이거나 잘못된 값이면 null, 진급형의 색은 null로 고정한다. */
export function sanitizeDesktopBrowserSpaceAvatar(
  value: unknown,
  spaceId: string,
): DesktopBrowserSpaceAvatar | null {
  if (commodoreOfBrowserSpace(spaceId) === null) return null;
  if (!isRecord(value) || !isMongleBaseId(value.base)) return null;
  if (isPromotedBaseId(value.base)) {
    return { base: value.base, tone: null };
  }
  const tone = value.tone === null || value.tone === undefined
    ? null
    : isIdentityTone(value.tone)
      ? value.tone
      : undefined;
  if (tone === undefined) return null;
  return { base: value.base, tone };
}

/** 크롬 투영의 스페이스 한 칸. 디폴트와 모든 사령관 스페이스가 탭이 없어도 실린다 — 디폴트가 맨 앞이다. */
export interface DesktopBrowserChromeSpace {
  readonly id: string;
  readonly kind: DesktopBrowserSpaceKind;
  /** 사람이 읽는 이름 — 사령관 이름. 모르면 빈 문자열이고 크롬이 기본 낱말을 쓴다. */
  readonly label: string;
  /** 이 스페이스 소유 사령관의 Console 몽글 아바타(base·tone). 없으면 렌더러가 키 기준 기본 모양을 쓴다. */
  readonly avatar?: DesktopBrowserSpaceAvatar | null;
  /** 이 스페이스의 에이전트가 지금 브라우저를 쓰는 중인가. */
  readonly driving: boolean;
  /** 에이전트의 작업 탭인 이 스페이스의 탭들. */
  readonly agentTabIds: readonly string[];
  /** 이 스페이스의 뷰포트 프리셋 — 뷰포트는 스페이스마다 따로다. */
  readonly viewportPreset: DesktopBrowserViewportPreset;
  /** 제어권. 없으면 `agent` 다 — 이 필드를 모르는 Console 과 섞여도 브라우저가 닫히지 않게 선택 항목이다. */
  readonly control?: DesktopBrowserControl;
  /** C1: 제어권 잠금 범위. `"tab"`이면 `controlTabId` 탭만 잠기고 같은 스페이스의 무관한 탭은 계속 작업한다. 없으면 `"space"`(스페이스 전체). */
  readonly controlScope?: "space" | "tab";
  /** C1: `controlScope === "tab"`일 때 사람이 제어 중인 대상 탭 id. */
  readonly controlTabId?: string | null;
  /** 에이전트가 사람에게 부탁한 일. 사람이 제어를 돌려주면 사라진다. */
  readonly attention?: DesktopBrowserAttention | null;
  readonly pointer?: DesktopBrowserPointer | null;
  /** C2: 스페이스 내 현재 에이전트 동작(사람이 다른 탭을 보는 중에도 백그라운드 작업 칩으로 표시). */
  readonly activeAction?: DesktopBrowserActiveAction | null;
  /** V1/V2: 같은 스페이스에서 지금 실행 중인 에이전트 동작 전체 목록(탭·참가자별 유지). */
  readonly activeActions?: readonly DesktopBrowserActiveAction[];
  /** C3: 같은 스페이스 안에서 현재 브라우저를 병렬 조작 중인 개별 에이전트 목록(개별 표시·중지용). */
  readonly activeOperators?: readonly DesktopBrowserSpaceOperator[];
}

/** Console 이 소유한 브라우저 상태의 크롬용 투영. 셸은 이것을 그리기만 하고 바꾸는 일은 Console 의 REST 로 요청한다. */
export interface DesktopBrowserChrome {
  readonly browserId: string;
  readonly spaces: readonly DesktopBrowserChromeSpace[];
  readonly tabs: readonly DesktopBrowserChromeTab[];
  /** 사람 화면에 띄운 탭. 셸은 이 탭의 스페이스를 따라가고, 스페이스를 옮길 때는 이 값을 바꿔 달라고 요청한다. */
  readonly activeTabId: string | null;
  readonly viewport: {
    readonly preset: DesktopBrowserViewportPreset;
    readonly width: number;
    readonly height: number;
    readonly setBy: "user" | "agent" | null;
    readonly displayScale?: DesktopBrowserViewportDisplayScale;
  };
  /** 에이전트가 브라우저를 조작 중인가. */
  readonly driving: boolean;
  /** 이 브라우저가 쓰는 영속 프로필 id. `null` 이면 임시 세션이다. */
  readonly profile: string | null;
  /** 새 세션이 시작하는 프로필. */
  readonly defaultProfile: string | null;
  /** SSH·WSL 머신의 브라우저라 저장 여부가 본체 설정을 따른다. */
  readonly profileFollowsHome?: true;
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
    && (value.setBy === null || value.setBy === "user" || value.setBy === "agent")
    && (value.displayScale === undefined || isDesktopBrowserViewportDisplayScale(value.displayScale));
}

function isDesktopBrowserAttention(value: unknown): value is DesktopBrowserAttention {
  return isRecord(value)
    && isShortText(value.reason, 512)
    && (value.expiresAt === undefined || (isFiniteNumber(value.expiresAt) && value.expiresAt >= 0))
    && (value.requestedAt === undefined || (isFiniteNumber(value.requestedAt) && value.requestedAt >= 0))
    && (value.tabId === undefined || isSafeId(value.tabId))
    && (value.tabTitle === undefined || isShortText(value.tabTitle, 1024))
    && (value.actor === undefined || isShortText(value.actor, 256))
    && (value.kind === undefined || isDesktopBrowserHandoffKind(value.kind))
    && (value.sameSiteOtherTabCount === undefined || (Number.isSafeInteger(value.sameSiteOtherTabCount) && Number(value.sameSiteOtherTabCount) >= 0 && Number(value.sameSiteOtherTabCount) <= 64));
}

function isDesktopBrowserActiveAction(value: unknown): value is DesktopBrowserActiveAction {
  return isRecord(value)
    && isSafeId(value.tabId)
    && isShortText(value.actor, 256)
    && isShortText(value.tool, 128)
    && isShortText(value.summary, 512)
    && isFiniteNumber(value.startedAt) && value.startedAt >= 0
    && (value.participantId === undefined || isSafeId(value.participantId));
}

function isDesktopBrowserSpaceOperator(value: unknown): value is DesktopBrowserSpaceOperator {
  return isRecord(value)
    && isSafeId(value.participantId)
    && isShortText(value.actor, 256)
    && (value.tabId === null || isSafeId(value.tabId))
    && typeof value.active === "boolean";
}

function isDesktopBrowserPointer(value: unknown): value is DesktopBrowserPointer {
  return isRecord(value) && isSafeId(value.tabId) && isFiniteNumber(value.x) && isFiniteNumber(value.y)
    && (value.kind === "move" || value.kind === "click" || value.kind === "type" || value.kind === "scroll") && Number.isSafeInteger(value.seq)
    && (value.actor === undefined || isShortText(value.actor, 256));
}

function isDesktopBrowserSpaceAvatar(value: unknown, spaceId: string): value is DesktopBrowserSpaceAvatar {
  if (commodoreOfBrowserSpace(spaceId) === null) return false;
  if (!isRecord(value) || !isMongleBaseId(value.base)) return false;
  if (isPromotedBaseId(value.base)) return value.tone === null;
  return value.tone === null || isIdentityTone(value.tone);
}

function isDesktopBrowserPresenceRegion(value: unknown): value is DesktopBrowserPresenceRegion {
  if (!isRecord(value)) return false;
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.width) || !isFiniteNumber(value.height)) {
    return false;
  }
  return value.x >= 0 && value.x <= 1
    && value.y >= 0 && value.y <= 1
    && value.width > 0 && value.width <= 1
    && value.height > 0 && value.height <= 1
    && value.x + value.width <= 1 + 1e-6
    && value.y + value.height <= 1 + 1e-6;
}

export function isDesktopBrowserPresenceMask(value: unknown): value is DesktopBrowserPresenceMask {
  if (!isRecord(value)) return false;
  if (!Number.isSafeInteger(value.pageEpoch) || Number(value.pageEpoch) < 0) return false;
  if (value.state !== "ready" && value.state !== "blocked" && value.state !== "unknown") return false;
  if (!Array.isArray(value.regions) || value.regions.length > DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS) return false;
  return value.regions.every(isDesktopBrowserPresenceRegion);
}

export function isDesktopBrowserChrome(value: unknown): value is DesktopBrowserChrome {
  if (!isRecord(value) || !isSafeId(value.browserId) || !Array.isArray(value.spaces) || !Array.isArray(value.tabs) || value.tabs.length > 64 || value.spaces.length > 64) return false;
  const viewport = value.viewport;
  return value.spaces.every((space) => isRecord(space) && isSafeId(space.id) && (space.kind === "commodore" || space.kind === "default") && isShortText(space.label, 512)
      && (space.avatar === undefined || space.avatar === null || isDesktopBrowserSpaceAvatar(space.avatar, space.id))
      && typeof space.driving === "boolean" && Array.isArray(space.agentTabIds) && space.agentTabIds.every(isSafeId) && ["responsive", "mobile", "tablet"].includes(String(space.viewportPreset))
      && (space.control === undefined || space.control === "agent" || space.control === "user")
      && (space.attention === undefined || space.attention === null || isDesktopBrowserAttention(space.attention))
      && (space.pointer === undefined || space.pointer === null || isDesktopBrowserPointer(space.pointer))
      && (space.activeAction === undefined || space.activeAction === null || isDesktopBrowserActiveAction(space.activeAction))
      && (space.activeActions === undefined || (Array.isArray(space.activeActions) && space.activeActions.length <= 32 && space.activeActions.every(isDesktopBrowserActiveAction)))
      && (space.activeOperators === undefined || (Array.isArray(space.activeOperators) && space.activeOperators.length <= 32 && space.activeOperators.every(isDesktopBrowserSpaceOperator))))
    && value.tabs.every((tab) => isRecord(tab) && isSafeId(tab.id) && isSafeId(tab.spaceId) && isShortText(tab.url, 4096) && isShortText(tab.title, 1024) && isFaviconUrl(tab.favicon)
      && typeof tab.loading === "boolean" && typeof tab.canGoBack === "boolean" && typeof tab.canGoForward === "boolean"
      && (tab.dialog === undefined || (isRecord(tab.dialog) && isSafeId(tab.dialog.id) && (tab.dialog.type === "alert" || tab.dialog.type === "confirm" || tab.dialog.type === "prompt") && isShortText(tab.dialog.message, 2000) && (tab.dialog.defaultPrompt === undefined || isShortText(tab.dialog.defaultPrompt, 2000)) && (tab.dialog.origin === undefined || isShortText(tab.dialog.origin, 512))))
      && (tab.alias === undefined || isDesktopBrowserTabAlias(tab.alias))
      && (tab.viewport === undefined || isDesktopBrowserTabViewport(tab.viewport))
      && (tab.activeActor === undefined || isShortText(tab.activeActor, 256))
      && (tab.activeParticipantId === undefined || isSafeId(tab.activeParticipantId))
      && (tab.displayNumber === undefined || (Number.isSafeInteger(tab.displayNumber) && Number(tab.displayNumber) >= 1))
      && (tab.pageEpoch === undefined || (Number.isSafeInteger(tab.pageEpoch) && Number(tab.pageEpoch) >= 0))
      && (tab.presenceMask === undefined || isDesktopBrowserPresenceMask(tab.presenceMask)))
    && (value.activeTabId === null || isSafeId(value.activeTabId))
    && isRecord(viewport) && ["responsive", "mobile", "tablet"].includes(String(viewport.preset)) && isFiniteNumber(viewport.width) && isFiniteNumber(viewport.height)
    && (viewport.setBy === null || viewport.setBy === "user" || viewport.setBy === "agent")
    && (viewport.displayScale === undefined || isDesktopBrowserViewportDisplayScale(viewport.displayScale))
    && typeof value.driving === "boolean" && (value.profile === null || (typeof value.profile === "string" && DESKTOP_BROWSER_PROFILE_ID.test(value.profile)))
    && (value.defaultProfile === null || (typeof value.defaultProfile === "string" && DESKTOP_BROWSER_PROFILE_ID.test(value.defaultProfile)))
    && typeof value.available === "boolean" && (value.reason === null || value.reason === "desktop_required" || value.reason === "shared");
}

const LOGIN_HANDOFF_REASON_RE = /\b(?:log\s*in|sign\s*in|signin|login|2fa|mfa|otp|sso|passkey|auth(?:enticat\w*)?)\b|로그인|인증|본인\s*확인|2단계/iu;

/** C3: 로그인·인증 성격의 인계 요청인지 판별한다. 명시 `kind` 가 있으면 그것을 우선한다. */
export function isLoginHandoffAttention(
  attention: Pick<DesktopBrowserAttention, "reason" | "kind"> | null | undefined,
): boolean {
  if (!attention) return false;
  if (attention.kind === "login") return true;
  if (attention.kind === "general") return false;
  return LOGIN_HANDOFF_REASON_RE.test(attention.reason);
}

/** C3: http(s) 탭 URL 에서 origin 을 추출한다. 그 밖의 스킴은 null. */
export function httpOriginOfTabUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin && parsed.origin !== "null" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/**
 * C3 폴백: 서버가 PSL 기반 `sameSiteOtherTabCount` 를 싣지 않았을 때 같은 origin 의 다른 열린 탭 수만 센다.
 * 서브도메인·포트 차이를 같은 사이트로 과장하지 않으며 계정·쿠키 값은 읽지 않는다.
 */
export function countSameOriginOtherTabs(
  tabs: readonly { readonly id: string; readonly url: string }[],
  targetTabId: string | null | undefined,
): number {
  if (!targetTabId) return 0;
  const target = tabs.find((tab) => tab.id === targetTabId);
  if (!target) return 0;
  const origin = httpOriginOfTabUrl(target.url);
  if (!origin) return 0;
  let count = 0;
  for (const tab of tabs) {
    if (tab.id !== target.id && httpOriginOfTabUrl(tab.url) === origin) count += 1;
  }
  return count;
}

/** V1: `displayNumber` 가 없는 구버전 투영에서도 탭이 닫힐 때까지 번호가 바뀌지 않도록 기억하는 레지스트리. */
export interface StableTabNumberRegistry {
  next: number;
  readonly assigned: Map<string, number>;
}

export function createStableTabNumberRegistry(): StableTabNumberRegistry {
  return { next: 1, assigned: new Map() };
}

function normalizedTabGroupKey(tab: { readonly spaceId: string; readonly title: string; readonly url: string }): string {
  const trimmed = tab.title.trim();
  if (trimmed) return `${tab.spaceId}\0${trimmed}`;
  try {
    const host = new URL(tab.url).host;
    if (host) return `${tab.spaceId}\0${host}`;
  } catch { /* ignore invalid URL */ }
  return `${tab.spaceId}\0`;
}

/**
 * V1: 같은 스페이스에서 표시 제목이 겹치는 탭에만 고정 구분 번호를 돌려준다.
 * - 제목이 유일한 탭은 맵에 포함하지 않는다.
 * - `tab.displayNumber` 가 있으면 그대로 써서 목록·요청 상세가 항상 일치하고 탭이 닫혀도 번호가 바뀌지 않는다.
 * - `tab.displayNumber` 가 없으면 `registry` 로 탭 수명 동안 고정 번호를 배정한다.
 */
export function resolveDuplicateTabNumbers(
  tabs: readonly {
    readonly id: string;
    readonly spaceId: string;
    readonly title: string;
    readonly url: string;
    readonly displayNumber?: number;
  }[],
  registry?: StableTabNumberRegistry,
): ReadonlyMap<string, number> {
  if (registry) {
    const liveIds = new Set<string>();
    for (const tab of tabs) {
      liveIds.add(tab.id);
      if (typeof tab.displayNumber === "number" && Number.isSafeInteger(tab.displayNumber) && tab.displayNumber >= 1) {
        registry.assigned.set(tab.id, tab.displayNumber);
        if (tab.displayNumber >= registry.next) registry.next = tab.displayNumber + 1;
      } else if (!registry.assigned.has(tab.id)) {
        registry.assigned.set(tab.id, registry.next);
        registry.next += 1;
      }
    }
    for (const id of [...registry.assigned.keys()]) {
      if (!liveIds.has(id)) registry.assigned.delete(id);
    }
  }

  const groups = new Map<string, number[]>();
  tabs.forEach((tab, index) => {
    const key = normalizedTabGroupKey(tab);
    const list = groups.get(key);
    if (list) list.push(index);
    else groups.set(key, [index]);
  });

  const result = new Map<string, number>();
  for (const indices of groups.values()) {
    if (indices.length < 2) continue;
    for (const index of indices) {
      const tab = tabs[index]!;
      const num =
        typeof tab.displayNumber === "number" && Number.isSafeInteger(tab.displayNumber) && tab.displayNumber >= 1
          ? tab.displayNumber
          : registry?.assigned.get(tab.id) ?? (index + 1);
      result.set(tab.id, num);
    }
  }
  return result;
}
