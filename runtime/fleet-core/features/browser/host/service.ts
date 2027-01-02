import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getDomain } from "tldts";
import { isLoginHandoffAttention, type BrowserScreenshotSource, type DesktopBrowserHandoffOutcome, type DesktopBrowserPresenceMask, type DesktopBrowserSpaceOperator, type DesktopBrowserViewportDisplayScale } from "@fleet-console/protocol/desktop/browser-chrome";
import { formatPresenceTarget } from "@fleet-console/protocol/foundation/presence/contract";
import { capturePixels } from "./capture-geometry.js";
import { isBlockedPresenceUrl, probeBrowserPresenceMask, samePresenceMask } from "./presence-mask.js";
import { CANDIDATE_REGION_HELPER, finalizeAmbiguousCandidates, findInBrowser, hasIdenticalCandidates, type BrowserAmbiguousCandidate, type BrowserElementState, type BrowserTarget } from "./semantic.js";
import { CdpError, type CdpClient, type CdpEvent } from "./cdp.js";
import { prepareHandoffTarget, type HandoffTarget, type TargetChange } from "./handoff-target.js";
import type { OpenedAddress } from "./home-use.js";
import type { RemoteNote } from "./remote-copy.js";
import { BrowserHistory, type HistoryScope, type HistorySuggestion } from "./history.js";
import { DESKTOP_BROWSER_CHROME_HISTORY, type BrowserHistoryVisit } from "@fleet-console/protocol/desktop/browser-history";
import { DESKTOP_BROWSER_PASSWORDS, type BrowserPasswordShellCommand } from "@fleet-console/protocol/desktop/browser-passwords";
import { acceptBrowserPasswordResult, browserPasswordDispatchError, BrowserPasswordRequestError, type BrowserPasswordDispatchResult } from "./passwords.js";
import { macEditCommand, modifierBits, parseKeyChord, type Modifiers } from "./keys.js";
import { applyRemoteInputBatch, applySelectChoice, createRemoteSelectRegistry, probeSelectPresence, probeSelectTarget, RemoteInputError, type RemoteBatchResult, type RemoteInputCommand, type RemotePointerState } from "./remote-input.js";
import { DESKTOP_BROWSER_POPUP_EVENT, type BrowserPageDialog, type DesktopEngine } from "./desktop-engine.js";
import { isSensitiveNetworkPath, sanitizeHeaders, sanitizeNetworkMatchUrl, sanitizeNetworkUrl, sanitizeResponseBody, summarizeRequestBody, type NetworkRequestBodySummary } from "./network-diagnostics.js";
import { DESKTOP_BROWSER_ANSWER_PERMISSION, DESKTOP_BROWSER_CHROME_PROFILES, DESKTOP_BROWSER_CLEANUP_FILES, DESKTOP_BROWSER_CLEAR_PROFILE, DESKTOP_BROWSER_DEFAULT_PROFILE, DESKTOP_BROWSER_DEFAULT_SPACE_ID, DESKTOP_BROWSER_IMPORT_COOKIES, DESKTOP_BROWSER_PASSWORD_ACTION, DESKTOP_BROWSER_RECORD, DESKTOP_BROWSER_SELECT_POPUP, DESKTOP_BROWSER_STAGE_FILES, DESKTOP_BROWSER_TAB_LIMITS, browserSpaceKindOf, browserSpaceTabLimit, commodoreBrowserSpaceId, commodoreOfBrowserSpace, isDesktopRecordCommand, isDesktopRecordReply, isRemoteBrowserFileChooserAction, isRemoteBrowserInputBatch, isRemoteBrowserPasswordAction, isRemoteBrowserPermissionAction, isRemoteBrowserSelectPopupAction, sanitizeDesktopBrowserSpaceAvatar, type BrowserExecutionHost, type DesktopBrowserActiveAction, type DesktopBrowserAttention, type DesktopBrowserChrome, type DesktopBrowserChromeSpace, type DesktopBrowserControl, type DesktopBrowserPointer, type DesktopBrowserRecordParams, type DesktopBrowserSpaceAvatar, type DesktopBrowserTabViewport, type DesktopBrowserViewerSnapshot, type DesktopRecordCommand, type DesktopRecordReply, type RemoteBrowserFileChooserPrompt, type RemoteBrowserInputBatch, type RemoteBrowserPasswordAction, type RemoteBrowserPasswordPrompt, type RemoteBrowserPermissionPrompt, type RemoteBrowserSelectPopup, type RemoteBrowserSelectPopupAction } from "@fleet-console/protocol/desktop";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";

/**
 * Fleet Browser — Console 전체의 단일 브라우저 컨텍스트(쿠키·스토리지 파티션)와 탭을 소유하는
 * 서비스. 사람(패널)과 에이전트(MCP)가 같은 탭을 보고, 에이전트의 쓰기 범위만 스페이스로 나뉜다.
 *
 * 정책:
 * - 브라우저는 이 Console 을 관리하는 Fleet Desktop 하나의 네이티브 뷰로만 실행된다. Console 은 Chrome 을
 *   찾거나 띄우지 않고, 관리 Desktop 이 없으면 원격 Desktop 으로 대신하지 않는다.
 * - 원격 세션·브라우저 탭·모바일 화면이 붙어도 엔진 호스트를 바꾸거나 열린 탭을 닫지 않는다.
 *   원격 Desktop 의 조작은 이 기계의 뷰를 스트리밍해 중계할 뿐, 엔진을 그 기기로 옮기지 않는다.
 *   웹·모바일과 원격 조작 자격이 없는 창은 보기 전용이다.
 * - 사람은 관리 창과 원격 조작 자격이 있는 Desktop 에서 탭을 조작하고, 에이전트는 http(s) 어디든 간다.
 *   사람이 스페이스 제어권을 가져가면 그 스페이스의 에이전트 입력은 `guardInput` 이 막고, 에이전트가 작업 탭을 모는 동안 사람 입력은 막는다.
 */

export const BROWSER_DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const;
const IDLE_SHUTDOWN_MS = 5 * 60_000;
/** 뷰 크기 변경이 멎은 뒤 정한 뷰포트를 다시 걸기까지 — 사이드바 애니메이션 한 번이 마지막 한 번의 재적용이 된다. */
const VIEWPORT_REAPPLY_MS = 100;
/** 원격 조작 맞춤 리스 — 갱신이 끊기면(시청 측 종료·절전·단절) 실행 측 뷰포트로 스스로 복원한다. */
const REMOTE_FIT_TTL_MS = 15_000;
/** 문서에 `<select>` 가 있는지 기억하는 시간. 네비게이션은 곧바로 버린다 — 그 사이에 동적으로 추가된 select 는 놓칠 수 있다. */
const SELECT_PROBE_TTL_MS = 30_000;
/** 문서 내 민감영역 마스크 프로브 디바운스 — 잦은 이벤트·입력을 한 번으로 모으고 유휴 탭에는 실행하지 않는다. */
const PRESENCE_MASK_DEBOUNCE_MS = 120;
const PRESENCE_MASK_WHEEL_DEBOUNCE_MS = 150;
const CONSOLE_RING = 500;
const CONSOLE_TEXT_LIMIT = 2_000;
const NETWORK_RING = 400;
const BODY_LIMIT = 64 * 1024;
const NETWORK_BODY_MAX_ENTRIES = 40;
const NETWORK_BODY_MAX_TOTAL_BYTES = 1024 * 1024;
const NETWORK_BODY_PREFETCH_MAX_SIZE = 256 * 1024;
const PREVIOUS_NAV_FAILURE_LIMIT = 20;
const PREVIOUS_NAV_BODY_MAX_TOTAL_BYTES = 512 * 1024;
const AMBIGUOUS_CANDIDATE_LIMIT = 20;
const SIDE_EFFECT_SETTLE_MS = 500;
const UPLOAD_MAX_FILES = 10;
const UPLOAD_MAX_FILE_BYTES = 25 * 1024 * 1024;
const UPLOAD_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/**
 * Theater·Objective shared/ 허용 루트 안의 정규화(realpath)된 일반 파일만 통과시킨다.
 * 심볼릭 링크 탈출·허용 루트 밖 민감 경로·비일반 파일·개수/크기 초과는 fail-closed로 거절한다.
 */
export async function validateBrowserUploadFiles(
  files: readonly string[],
  rawRoots: readonly string[],
): Promise<string[]> {
  if (!Array.isArray(files) || files.length === 0 || files.length > UPLOAD_MAX_FILES) {
    throw new BrowserPolicyError("browser_upload_invalid", `files must contain between 1 and ${UPLOAD_MAX_FILES} file paths.`);
  }
  const canonicalRoots: string[] = [];
  for (const root of rawRoots) {
    if (typeof root !== "string" || !root.trim()) continue;
    try {
      const real = await fs.realpath(root);
      const stat = await fs.stat(real);
      if (stat.isDirectory() && !canonicalRoots.includes(real)) canonicalRoots.push(real);
    } catch { /* 없는 루트는 무시한다. */ }
  }
  if (canonicalRoots.length === 0) {
    throw new BrowserPolicyError("browser_upload_path_denied", "No allowed upload directory is available for this caller.");
  }
  const isWithinRoot = (root: string, candidate: string): boolean => {
    const rel = path.relative(root, candidate);
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const canonicalFiles: string[] = [];
  let totalBytes = 0;
  for (const rawFile of files) {
    if (typeof rawFile !== "string" || !rawFile.trim() || rawFile.includes("\0")) {
      throw new BrowserPolicyError("browser_upload_invalid", "Each file path must be a valid non-empty path.");
    }
    if (!path.isAbsolute(rawFile)) {
      throw new BrowserPolicyError("browser_upload_path_denied", `Upload path must be an absolute path within an allowed directory: ${rawFile}`);
    }
    let realFile: string;
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      realFile = await fs.realpath(rawFile);
      stat = await fs.stat(realFile);
    } catch {
      throw new BrowserPolicyError("browser_upload_invalid", `Upload file does not exist or cannot be read: ${rawFile}`);
    }
    if (!stat.isFile()) {
      throw new BrowserPolicyError("browser_upload_invalid", `Upload target must be a regular file: ${rawFile}`);
    }
    if (!canonicalRoots.some((root) => isWithinRoot(root, realFile))) {
      throw new BrowserPolicyError("browser_upload_path_denied", `Upload path is outside allowed Theater or Objective shared directories: ${rawFile}`);
    }
    if (stat.size > UPLOAD_MAX_FILE_BYTES) {
      throw new BrowserPolicyError("browser_upload_invalid", `Upload file exceeds the ${UPLOAD_MAX_FILE_BYTES} byte per-file limit: ${path.basename(realFile)}`);
    }
    totalBytes += stat.size;
    if (totalBytes > UPLOAD_MAX_TOTAL_BYTES) {
      throw new BrowserPolicyError("browser_upload_invalid", `Total upload size exceeds the ${UPLOAD_MAX_TOTAL_BYTES} byte limit.`);
    }
    canonicalFiles.push(realFile);
  }
  return canonicalFiles;
}
const TEXT_LIMIT = 200_000;
/**
 * `resolution: "device"` 캡처의 상한. 기기 배율은 셸이 알린 화면 배율(pane.scale)을 따르되 이 배율을 넘지 않고,
 * 출력 픽셀 수가 이 한도를 넘으면 그 안에 들도록 배율을 낮춘다(최소 1, 즉 CSS 크기). 주석 이미지용이다.
 * 픽셀 한도는 Desktop 중계 본문 64 MiB 에서 정한다 — 압축되지 않는 RGBA PNG(4B/px)의 base64 가 한도 안에 남아야 한다.
 * 3200² 는 최악 약 52 MiB, 4096² 는 85 MiB 라 중계가 거절하고 캡처가 시간 초과까지 묶인다.
 */
const DEVICE_CAPTURE_MAX_SCALE = 2;
const DEVICE_CAPTURE_MAX_PIXELS = 3200 * 3200;

/** 브라우저를 쓸 수 없는 까닭. `shared` 는 옛 일시 중지의 리터럴로만 남아 있고 더 이상 내지 않는다. */
export type BrowserUnavailableReason = "desktop_required" | "shared";
const UNMANAGED_EXECUTION_HOST: BrowserExecutionHost = { managed: false, connected: false, status: "unmanaged", hostLabel: null, platform: null, accessPath: null };
export interface BrowserAvailability {
  readonly available: boolean;
  readonly reason: BrowserUnavailableReason | null;
  /** 뷰를 그릴 셸. 관리 Desktop 은 `"manager"`. 정책이 실행 호스트를 이미 실었으면 그 값을 따른다. */
  readonly host: string | null;
  /** 없으면 `host`·`available` 로 추정한다 — 옛 테스트 픽스처가 이 필드를 싣지 않는다. */
  readonly executionHost?: BrowserExecutionHost;
}

export type ViewportPreset = "responsive" | "mobile" | "tablet";
export type BrowserReducedMotion = "reduce" | "no-preference";
export interface BrowserViewport { readonly width: number; readonly height: number; /** 뷰가 놓인 화면의 배율 — 스크린샷 픽셀을 CSS px 로 되돌릴 때 쓴다. */ readonly scale: number; readonly preset: ViewportPreset; readonly setBy: "user" | "agent" | null; readonly displayScale?: DesktopBrowserViewportDisplayScale; readonly colorScheme: "light" | "dark" | null; readonly reducedMotion?: BrowserReducedMotion | null; readonly touch?: boolean }
export interface BrowserTabState { readonly id: string; readonly documentId?: string; readonly displayNumber: number; readonly alias?: string; readonly url: string; readonly title: string; readonly favicon: string | null; readonly loading: boolean; readonly canGoBack: boolean; readonly canGoForward: boolean; readonly spaceId: string; readonly dialog?: BrowserPageDialog; readonly viewport?: DesktopBrowserTabViewport; readonly activeActor?: string; readonly activeParticipantId?: string; readonly pageEpoch?: number; readonly presenceMask?: DesktopBrowserPresenceMask }

/** Console 전역 브라우저 id의 호스트 호환 이름. Objective·세션 id 로는 계속 예약한다. */
export const GLOBAL_BROWSER_OWNER_ID = BROWSER_GLOBAL_ID;
/** 상태 프레임의 스페이스 한 칸 — 셸이 그리는 크롬 투영과 같은 모양이다. */
export type BrowserSpaceState = DesktopBrowserChromeSpace;
/**
 * 에이전트 호출자 — 작업 탭의 주인(participantId), 그 스페이스, 그리고 그 호출이 속한 묶음(ownerId).
 * 사령관 스페이스에는 사령관 세션과 그 사령관의 Objective 들이 함께 서므로, 한 Objective 를 거둘 때 무엇을 닫을지는 스페이스가 아니라
 * 이 묶음으로 가린다: 사령관 세션은 그 스페이스 id, Objective 세션은 루트 Objective id, 그 밖의 세션은 자기 별칭이다.
 */
export interface BrowserCaller {
  readonly participantId: string;
  readonly spaceId: string;
  readonly ownerId: string;
  /** 신뢰할 수 있는 호스트의 실제 제독 연결에서만 기본 스페이스 사람 생성 탭과 협업한다. */
  readonly defaultSpaceUserTabCollaboration?: boolean;
}

export interface BrowserRecordRequest {
  readonly command: DesktopRecordCommand;
  readonly tabId?: string | null;
}
export type BrowserRecordResult = DesktopRecordReply & { readonly tabId?: string };

interface ActiveBrowserRecording {
  readonly id: string;
  readonly tabId: string;
  readonly spaceId: string;
  readonly ownerId: string;
  readonly participantId: string;
  starting: boolean;
  stopping: boolean;
}

export interface BrowserObjectiveState {
  readonly owner?: { readonly kind: "objectiveRecord"; readonly objectiveId: string };
  /** Console 전역 브라우저 id. `browserId` 와 같은 값이다(옛 패널 호환). */
  readonly objectiveId: string;
  readonly browserId: string;
  readonly surface: ReturnType<DesktopEngine["surfaceState"]>;
  /** 디폴트와 모든 사령관 스페이스 — 탭이 없어도 실린다. 탭의 `spaceId` 가 이 목록을 가리킨다. 어느 스페이스를 띄울지는 셸이 정한다. */
  readonly spaces: readonly BrowserSpaceState[];
  /** 모든 스페이스가 함께 쓰는 영속 프로필. `null` 이면 임시 세션이다 — 닫히면 로그인이 사라진다. */
  readonly profile: string | null;
  /** 전역 브라우저가 처음 열릴 때 쓰는 세션. 현재 열린 브라우저의 프로필과는 별도인 Console 설정이다. */
  readonly defaultProfile: string | null;
  /** 본체의 저장 설정을 따르는 머신인가. 이 필드가 없는 옛 Core 는 `whenIdle` 도 모른다. */
  readonly profileFollowsHome: boolean;
  readonly tabs: readonly BrowserTabState[];
  /** 사람 화면에 띄운 탭(표시 탭). 에이전트의 작업 탭과는 따로다. */
  readonly activeTabId: string | null;
  /** 띄운 스페이스의 뷰포트. 스페이스마다 따로 정한다. */
  readonly viewport: BrowserViewport;
  /** 어느 스페이스든 에이전트가 쓰는 중인가. 스페이스별 표시는 `spaces[].driving`. */
  readonly driving: boolean;
  readonly consoleErrors: number;
  readonly engine: "idle" | "starting" | "ready" | "failed";
  readonly engineError: string | null;
  /** 지금 브라우저를 열 수 있는가. 아니면 `reason` 이 왜인지 말한다 — 패널은 그 문장을 보이고 탭은 이미 닫혀 있다. */
  readonly available: boolean;
  readonly reason: BrowserUnavailableReason | null;
  readonly executionHost: BrowserExecutionHost;
}

export type BrowserState = BrowserObjectiveState;

/**
 * 상태를 듣는 쪽. 구독은 Objective 마다가 아니라 서비스 하나에 걸린다 — 화면으로 나가는 길이 이미 열려 있는 Objective
 * 스트림 하나이기 때문이다. 브라우저 상태만을 위해 화면이 스트림을 하나 더 열면 그 연결이 origin 당 여섯 개뿐인
 * 예산을 먹고, 다 차는 순간 그 화면에서 나가는 모든 요청이 큐에 갇힌다.
 */
export type BrowserStateListener = (state: BrowserState) => void;

export interface ConsoleEntry { readonly at: number; readonly level: string; readonly text: string; readonly url?: string; readonly line?: number }
export interface NetworkEntry {
  requestId: string;
  loaderId: string;
  at: number;
  finishedAt?: number;
  startedMonotonic?: number;
  finishedMonotonic?: number;
  durationMs: number | null;
  method: string;
  url: string;
  type: string;
  status: number | null;
  statusText: string | null;
  mimeType: string | null;
  size: number;
  failed: string | null;
  finished: boolean;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  omittedRequestHeaders: number;
  omittedResponseHeaders: number;
  requestBody: NetworkRequestBodySummary | null;
  navigation?: "current" | "previous";
}
export interface NetworkRequestDetail {
  readonly requestId: string;
  readonly method: string;
  readonly url: string;
  readonly status: number | null;
  readonly statusText: string | null;
  readonly type: string;
  readonly mimeType: string | null;
  readonly size: number;
  readonly failed: string | null;
  readonly finished: boolean;
  readonly durationMs: number | null;
  readonly navigation: "current" | "previous";
  readonly requestHeaders: Record<string, string>;
  readonly responseHeaders: Record<string, string>;
  readonly omittedRequestHeaders: number;
  readonly omittedResponseHeaders: number;
  readonly requestBody: NetworkRequestBodySummary | null;
  readonly body: string | null;
  readonly base64: boolean;
  readonly truncated: boolean;
  readonly bodyUnavailableReason?: string;
}
export interface BrowserFailedRequestSummary { readonly method: string; readonly status: number | null; readonly path: string; readonly requestId?: string; readonly error?: string }
export interface BrowserPendingRequestSummary { readonly method: string; readonly path: string; readonly requestId: string }
export interface BrowserSideEffects { readonly openedTabIds?: readonly string[]; readonly failedRequests?: readonly BrowserFailedRequestSummary[]; readonly pendingRequests?: readonly BrowserPendingRequestSummary[]; readonly consoleErrors?: number }
export interface BrowserSideEffectBaseline { readonly tabIds: ReadonlySet<string>; readonly consoleErrors: number; readonly existingRequestIds: ReadonlySet<string>; readonly existingFailedIds: ReadonlySet<string> }
interface CachedResponseBody { readonly body: string; readonly base64: boolean; readonly truncated: boolean; readonly bytes: number }

export interface ChromeImportSources { readonly available: boolean; readonly reason: "chrome_required" | "no_profiles" | "access_denied" | "read_failed" | "machine_off" | null; readonly profiles: readonly { readonly id: string; readonly name: string; readonly account: string | null }[] }

/** Chrome 에서 가져오기가 실패한 까닭별 안내 문장. 여기 없는 까닭은 "사본을 열지 못했다"로 묶인다. */
const CHROME_IMPORT_FAILURES: Record<string, string> = {
  chrome_required: "Importing needs Google Chrome installed on the computer that shows this browser.",
  chrome_profile_not_found: "That Chrome profile no longer exists.",
  chrome_cookies_missing: "That Chrome profile has no cookie database.",
  chrome_cookies_locked: "Google Chrome is holding its cookie database open. Quit Chrome on that computer, then import again.",
  chrome_import_invalid: "The Desktop shell rejected the import request.",
};

export class BrowserPolicyError extends Error {
  constructor(readonly code: string, message: string, readonly detail: Record<string, unknown> = {}) { super(message); this.name = "BrowserPolicyError"; }
}

function normalizeCellText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function rowCellsProblems(cells: unknown): string[] {
  if (!Array.isArray(cells) || cells.length < 1 || cells.length > 10 || cells.some(cell => typeof cell !== "string" || !cell.trim())) {
    return ["cells must contain 1 to 10 non-empty strings"];
  }
  return new Set(cells.map(normalizeCellText)).size === cells.length ? [] : ["duplicate cells"];
}

function targetModes(target: BrowserTarget): string[] {
  const modes: string[] = [];
  if (target.ref) modes.push("ref");
  if (target.selector) modes.push("selector");
  if (target.cells !== undefined) {
    modes.push("row/cells");
    if ((target.role && target.role !== "row") || target.name !== undefined) modes.push("role/name");
  } else if (target.role || target.name !== undefined) {
    modes.push("role/name");
  }
  return modes;
}

/**
 * 스키마와 같은 모양 규칙: 방식은 하나, ref 에는 within 이 없고, within 자리(scope)는 제 within 을 갖지 못한다.
 * within 자리의 행 셀 매칭(`{ role: "row", cells: [...] }`)은 1~10개의 비어 있지 않은 고유 셀 텍스트만 허용한다.
 * browser_batch 는 스키마 검증을 거치지 않고 도구를 부르므로 서비스가 같은 규칙을 한 번 더 지킨다.
 */
function targetShapeValid(target: BrowserTarget, scope: boolean): boolean {
  if (target.cells !== undefined) {
    if (!scope || target.role !== "row") return false;
    if (target.ref !== undefined || target.selector !== undefined || target.name !== undefined || target.exact !== undefined || target.within !== undefined) return false;
    return rowCellsProblems(target.cells).length === 0;
  }
  if (targetModes(target).length !== 1) return false;
  if (target.within === undefined) return true;
  return !scope && !target.ref && targetShapeValid(target.within, true);
}

function targetProblems(target: unknown, scope: boolean): string[] {
  if (typeof target !== "object" || target === null || Array.isArray(target)) return [`expected an object, got ${Array.isArray(target) ? "an array" : target === null ? "null" : typeof target}`];
  const record = target as Record<string, unknown>;
  const modes = targetModes(record as BrowserTarget);
  const problems: string[] = [];
  if (modes.length !== 1) problems.push(`got ${modes.length ? modes.join("+") : "none"}`);
  if (!scope && record.within !== undefined && modes.includes("ref")) problems.push("a ref takes no within (a ref is already unique; drop within)");
  if (record.exact !== undefined && !modes.includes("role/name")) problems.push("exact without role/name");
  for (const key of ["ref", "selector", "role", "name"]) if (record[key] !== undefined && typeof record[key] !== "string") problems.push(`${key} must be a string`);
  if (record.exact !== undefined && typeof record.exact !== "boolean") problems.push("exact must be a boolean");
  if (record.cells !== undefined) {
    if (!scope) {
      problems.push("cells is only allowed inside within");
    } else {
      if (record.role !== "row") problems.push('cells requires role: "row"');
      if (modes.length === 1 && (record.ref !== undefined || record.selector !== undefined || record.name !== undefined)) {
        problems.push("cells cannot be combined with ref, selector, or name");
      }
      problems.push(...rowCellsProblems(record.cells));
    }
  }
  const allowed = scope ? ["ref", "selector", "role", "name", "exact", "cells"] : ["ref", "selector", "role", "name", "exact", "within", "cells"];
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length) problems.push(`${scope && unknown.includes("within") ? "within cannot nest; " : ""}unknown ${unknown.join(", ")}`);
  if (!scope && record.within !== undefined) problems.push(...targetProblems(record.within, true).map((problem) => `within: ${problem}`));
  return problems;
}

/**
 * 거부 문구에 받은 필드를 싣는다 — 「정확히 하나」만으로는 모델이 무엇을 섞었는지 몰라 같은 인자를
 * 수백 번 되풀이했다. `scope` 는 target.within 자리(제 within 을 갖지 못한다)다.
 */
export function invalidTargetMessage(target: unknown, scope = false): string {
  const problems = targetProblems(target, scope);
  return `Choose exactly one of ref, selector, or role/name${scope ? ' (or role: "row" with cells)' : ""}; exact goes only with role/name${scope ? "; this within takes no within of its own" : "; within goes only with selector or role/name"}. ${problems.length ? problems.join("; ") : "got an invalid target"}.`;
}

export interface AgentUserControlState {
  readonly scope: "space" | "tab";
  readonly tabId: string | null;
  readonly writesBlocked: true;
  readonly readsAllowed: true;
  readonly otherTabsWritable: boolean;
}

export interface HandoffObserveSpec {
  readonly target: BrowserTarget;
  readonly attributes?: readonly string[];
}

export type HandoffObservationSkipReason =
  | "login_excluded"
  | "sensitive_excluded"
  | "document_changed"
  | "target_ambiguous"
  | "target_missing"
  | "tab_closed"
  | "tab_unavailable"
  | "dialog_open"
  | "unavailable";

export interface HandoffObservedElement {
  readonly ref: string;
  readonly tag: string;
  readonly connected: boolean;
  readonly visible: boolean;
  readonly enabled: boolean;
  readonly text: string;
  readonly attributes: Record<string, string | null>;
}

export type HandoffPostReturnObservation =
  | {
      readonly status: "observed";
      readonly tabId: string;
      readonly url?: string;
      readonly observedAt: string;
      readonly element: HandoffObservedElement;
    }
  | {
      readonly status: "skipped";
      readonly reason: HandoffObservationSkipReason;
      readonly tabId?: string;
      readonly matches?: number;
    };

const HANDOFF_OBSERVE_MAX_ATTRIBUTES = 10;
export const HANDOFF_OBSERVE_ALLOWED_ATTRIBUTES = [
  "href",
  "role",
  "target",
  "rel",
  "open",
  "disabled",
  "hidden",
  "lang",
  "dir",
  "aria-label",
  "aria-current",
  "aria-expanded",
  "aria-selected",
  "aria-pressed",
  "aria-disabled",
  "aria-busy",
  "aria-invalid",
  "aria-live",
  "aria-haspopup",
  "aria-level",
  "aria-sort",
  "title",
  "alt",
] as const;
const HANDOFF_OBSERVE_ALLOWED_ATTRIBUTE_SET: ReadonlySet<string> = new Set(HANDOFF_OBSERVE_ALLOWED_ATTRIBUTES);

/** 공개 URL(origin + pathname)만 남기고 사용자정보·쿼리·해시와 비공개 스킴을 제거한다. */
function sanitizePublicUrl(raw: string, baseUrl?: string, options?: { readonly allowAbout?: boolean }): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:javascript|data|vbscript|blob|mailto|tel|sms):/i.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "http:" || protocol === "https:") {
    // WHATWG URL.origin은 username/password를 포함하지 않고 pathname은 search/hash를 포함하지 않는다.
    return `${parsed.origin}${parsed.pathname}`.slice(0, 1000);
  }
  if (options?.allowAbout === true && protocol === "about:") {
    const pathname = (parsed.pathname.split(/[?#]/, 1)[0] ?? "").slice(0, 128);
    return `about:${pathname}`;
  }
  return null;
}

/** 공개 텍스트·라벨 안에 포함된 http(s) URL의 사용자정보·쿼리·해시만 제거한다. */
function redactSensitiveUrlPartsInText(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    const trailing = match.match(/[.,;:!?)\]]+$/)?.[0] ?? "";
    const core = trailing ? match.slice(0, -trailing.length) : match;
    try {
      const parsed = new URL(core);
      if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        return `${parsed.origin}${parsed.pathname}${trailing}`;
      }
    } catch { /* 비정상 URL 리터럴은 원문을 유지한다. */ }
    return match;
  });
}

function validateHandoffObserve(spec: unknown): { target: BrowserTarget; attributes: string[] } {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new BrowserPolicyError("browser_handoff_observe_invalid", "observe must be an object with a narrow public target.");
  }
  const record = spec as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter((key) => key !== "target" && key !== "attributes");
  if (unknownKeys.length > 0) {
    throw new BrowserPolicyError("browser_handoff_observe_invalid", `Unknown observe fields: ${unknownKeys.join(", ")}.`);
  }
  const target = record.target as BrowserTarget | undefined;
  if (!target || typeof target !== "object" || Array.isArray(target) || !targetShapeValid(target, false)) {
    throw new BrowserPolicyError("browser_handoff_observe_invalid", `Invalid handoff observe target: ${invalidTargetMessage(target)}.`);
  }
  if (target.ref !== undefined || target.within?.ref !== undefined) {
    throw new BrowserPolicyError("browser_handoff_observe_invalid", "handoff observe target must use selector or role/name (not ref, which is invalidated on user control return).");
  }
  const attributes: string[] = [];
  if (record.attributes !== undefined) {
    if (!Array.isArray(record.attributes) || record.attributes.length > HANDOFF_OBSERVE_MAX_ATTRIBUTES) {
      throw new BrowserPolicyError("browser_handoff_observe_invalid", `observe.attributes must be an array of at most ${HANDOFF_OBSERVE_MAX_ATTRIBUTES} public attribute names.`);
    }
    const seen = new Set<string>();
    for (const raw of record.attributes) {
      if (typeof raw !== "string") {
        throw new BrowserPolicyError("browser_handoff_observe_invalid", "observe.attributes entries must be non-empty strings.");
      }
      const attr = raw.trim().toLowerCase();
      if (!attr || attr.length > 64) {
        throw new BrowserPolicyError("browser_handoff_observe_invalid", "observe.attributes entries must be 1-64 characters.");
      }
      if (!HANDOFF_OBSERVE_ALLOWED_ATTRIBUTE_SET.has(attr)) {
        throw new BrowserPolicyError(
          "browser_handoff_observe_invalid",
          `observe.attributes only permits public attributes (${HANDOFF_OBSERVE_ALLOWED_ATTRIBUTES.join(", ")}); "${raw.trim()}" is not allowed.`,
        );
      }
      if (!seen.has(attr)) {
        seen.add(attr);
        attributes.push(attr);
      }
    }
  }
  return { target, attributes };
}

interface Tab {
  readonly displayNumber: number;
  alias?: string;
  lastHistoryUrl?: string;
  readonly id: string;
  /** 이 탭이 속한 스페이스. 만들 때 정해지고 바뀌지 않는다. */
  readonly spaceId: string;
  /** 이 탭을 연 묶음(`BrowserCaller.ownerId`). 사람이 열었으면 null 이다. */
  readonly ownerId: string | null;
  /** A1: 이 탭을 연 참가자 id. 사람이 열었으면 null 이다. */
  readonly createdByParticipantId?: string | null;
  /** 페이지 팝업으로 열린 탭이면 `window.open` 을 부른 탭. 팝업이 닫히면 이 탭으로 돌아간다. */
  readonly openerTabId?: string;
  /**
   * 셸이 알려 준 **창 기능 팝업** 여부(`window.open(url, name, "popup,…")`: 크롬에서는 별도 창).
   * 탭형 열기(`_blank`·기능 없는 `window.open`·수정키 클릭)와 옛 셸(플래그 없음)에서는 없다.
   * 이 탭이 닫힐 때 삽입 관계가 잊혔어도 `openerTabId` 로 돌아가는 근거다(`nextTabAfter` ⓪).
   */
  readonly windowPopup?: boolean;
  /**
   * 탭 순서에서 이 탭을 어디에 넣을지 정한 opener(삽입 관계). 크롬 `TabStripModel` 의 opener 에 해당하고
   * `openerTabId`(닫힌 뒤 돌아갈 탭)와 별개다 — 앞 열기·표시 탭 전환·주소 이동·닫힘에서 지워지거나 이어받는다.
   */
  orderOpener?: string;
  readonly targetId: string;
  sessionId: string;
  url: string;
  title: string;
  /** 페이지가 선언한 아이콘 URL(`http(s):` 또는 `data:image/…`). 이력·프록시는 이 원본을 쓴다. */
  favicon: string | null;
  /**
   * 크롬 문서에 싣는 아이콘. 그 문서의 CSP 는 `img-src data:` 만 열므로 원본 URL 을 그대로 실으면 그려지지 않는다 —
   * Console 이 아이콘 바이트를 받아 data: URL 로 바꿔 둔다. 원격 뷰어도 같은 값을 받으므로 그 기계의 네트워크를 타지 않는다.
   */
  faviconData: string | null;
  /** `faviconData` 를 만든 원본 URL. 원본이 바뀌면 다시 만든다. */
  faviconSource: string | null;
  /** 페이지의 아이콘 선언 변경 알림을 한 번으로 모으는 타이머. */
  faviconCheck?: ReturnType<typeof setTimeout>;
  /** 메인 프레임 id — 로딩 표시는 이 프레임만 따른다(광고·위젯 iframe 이 끝없이 돌아도 새로고침 글리프가 돌지 않게). */
  frameId: string | null;
  loading: boolean;
  /** 뒤로·앞으로 이력 이동이 진행 중일 때 중복 클릭으로 한 페이지를 건너뛰지 않게 막는 탭 단위 잠금. */
  historyNavigating?: boolean;
  history: { index: number; length: number; leadingBlank: boolean };
  console: ConsoleEntry[];
  consoleErrors: number;
  network: Map<string, NetworkEntry>;
  networkMatchUrls: Map<string, string>;
  networkBodies: Map<string, CachedResponseBody>;
  networkBodyPending: Map<string, Promise<void>>;
  loaderId?: string;
  /** 화면에 내보낼 문서 식별자. 새 탭·같은 주소 재로드에도 재사용하지 않는다. */
  documentId?: string;
  /** A2: 메인 프레임 문서 전환·문서 내 항해 세대 — 인계 반환 후 동일 문서 확인에 쓴다. */
  documentGeneration: number;
  previousNavigationFailures: Map<string, NetworkEntry>;
  previousNavigationBodies: Map<string, CachedResponseBody>;
  refs: Map<string, number>;
  /** A1: ref 발급 시점 메타데이터(행 문맥 지문·관찰 ID·역할/이름) — tab.refs와 LRU/초기화/무효화를 동기화한다. */
  refMeta: Map<string, BrowserRefMeta>;
  /** A2: 최근 관측 스냅샷(최대 4개) — observe({ since }) 및 act/computer({ observe: "delta" }) 변경분 계산에 쓴다. */
  observations: Map<string, BrowserObservationSnapshot>;
  /** A2: 가장 최근에 기록된 사용자 관측 ID(find 내부 preserveRefs 호출 제외). */
  lastObservationId?: string;
  /** 마지막 에이전트 조작 시각(wait_for network_url_contains 직전 조작 이후 완료 요청 인식용). */
  lastAgentActionAt?: number;
  /** backendDOMNodeId → 소속 프레임 id(동일 출처 iframe 대상의 격리 문맥 생성에 쓴다). */
  refFrames: Map<number, string>;
  frameOwners?: Map<string, number>;
  agentChooser?: (frame: unknown, node: number | null, multiple: boolean) => void;
  /** A2: 사람 제어 반환 시 무효화된 이전 ref 집합 — 재관찰 전까지 쓰기/조작에 쓰면 browser_ref_stale_after_user_control 로 차단한다. */
  staleAfterUserControlRefs: Set<string>;
  /** A2: 마지막으로 관찰(observe/read_page/find)하여 ref를 발급했을 때의 탭 URL. */
  lastObservedUrl?: string;
  /** A2: 사람 제어 반환 시점 이전의 기준 URL(오류 detail의 previousUrl/urlChanged 계산용). */
  staleAfterUserControlPreviousUrl?: string;
  /** 마지막으로 보낸 미디어 기능 키(`scheme|reducedMotion`). 아직 보내지 않았으면 없다. */
  emulatedMedia?: string;
  /** 마지막으로 보낸 터치 에뮬레이션 상태. */
  emulatedTouch?: boolean;
  /** V1(3): Emulation.setDeviceMetricsOverride 에 현재 적용된 비례 축소 배율(`0.25..1`). CDP 포인터 좌표 보정에 쓴다. */
  emulatedScale?: number;
  /** 뷰 크기 변경 뒤 정한 크기를 다시 거는 대기 — 연속 변경(사이드바 애니메이션)을 마지막 한 번으로 모은다. */
  viewportReapply?: ReturnType<typeof setTimeout>;
  /** 이 문서에 `<select>` 가 있는지 — 클릭마다 좌표 프로브를 하지 않기 위한 탭 단위 캐시. */
  selectProbe: { hasSelect: boolean; at: number } | null;
  /** 없으면 스페이스를 상속한다. pane은 스페이스의 에뮬레이션과 무관하게 이 탭만 실제 페이지 자리를 따른다. */
  viewport?: "pane" | Pick<BrowserViewport, "preset" | "width" | "height" | "setBy" | "displayScale">;
  /** 색 구성은 크기와 독립이다. undefined는 상속, null은 시스템 색이다. */
  colorScheme?: BrowserViewport["colorScheme"];
  /** 모션 축소 설정도 크기·색과 독립이다. undefined는 상속, null은 시스템 기본이다. */
  reducedMotion?: BrowserReducedMotion | null;
  /** 터치 에뮬레이션 설정도 탭 단위로 덮어쓸 수 있다. undefined는 스페이스를 상속한다. */
  touch?: boolean;
  /** C2: 이 탭을 현재·최근 조작 중인 에이전트 표시 이름. */
  activeActor?: string;
  /** C3: 이 탭을 현재 조작 중인 에이전트 참가자 id(개별 중지 대상 식별용). */
  activeParticipantId?: string;
  /** 마지막으로 완료된 문서 내 민감영역 프로브 결과. 현재 세대와 다르거나 무효화되면 null (unknown). */
  presenceMaskProbe: DesktopBrowserPresenceMask | null;
  /** 디바운스된 민감영역 프로브 타이머. */
  presenceMaskTimer?: ReturnType<typeof setTimeout>;
  /** 진행 중 프로브 취소·순서 판별용 시퀀스. */
  presenceMaskProbeSeq: number;
  /** 마지막으로 방출한 유효 presenceMask 스냅샷(중복 emitState 방지). */
  lastEmittedPresenceMask?: DesktopBrowserPresenceMask;
  /** 마지막으로 관찰한 네이티브 뷰 크기(동일 크기 반복 relay 시 프로브 취소 방지). */
  lastPresenceViewSize?: { width: number; height: number; scale: number };
}

interface SpaceActiveActionEntry extends DesktopBrowserActiveAction {
  readonly token: number;
  readonly participantId: string;
}

/**
 * 스페이스 하나 — 사령관 스페이스들과 디폴트 스페이스가 한 브라우저(쿠키 저장소 하나) 안에 선다.
 * 뷰포트와 에이전트 사용 세션은 스페이스마다 따로다: 한 스페이스의 에이전트가 모바일 크기로 바꿔도 다른 스페이스는 그대로다.
 * 어느 스페이스가 화면에 떠 있는지는 여기 없다 — 셸이 정하고 기억한다.
 */
interface Space {
  readonly id: string;
  viewport: BrowserViewport;
  /** true 이면 논리 뷰포트가 네이티브 pane 을 따른다(에뮬레이션 없음). */
  viewportFollowsPane: boolean;
  /**
   * 원격 조작 스테이지가 선언한 전이적 맞춤 — 스페이스의 `viewport` 를 덮어쓰지 않고, 이 값이 있는 동안만
   * 실행 측이 이 크기로 에뮬레이션한다(실행 측 창 크기와 무관). 리스가 만료되거나 소유 세션이 끝나면 지운다.
   */
  remoteFit: { width: number; height: number; owner: string | null; at: number; timer: ReturnType<typeof setTimeout> } | null;
  /** 에이전트 사용 세션 — 첫 도구 호출에 열리고 턴 종료·중단·회수·유휴로 닫힌다. 호출 사이에도 유지된다. */
  agentSession: { since: number; lastCallAt: number; idle: ReturnType<typeof setTimeout> | null; participants: Map<string, { token: number; target: string | null; action: string | null } | null>; /** 마지막으로 호출을 연 참가자. */ last: string } | null;
  /**
   * 이 스페이스의 에이전트 탭을 누가 모는가. 사람이 가져가면(`user`) 돌려줄 때까지 남는다 — 에이전트 턴이 끝나도 풀지 않는다.
   * 사람이 로그인하는 중에 다음 턴이 말없이 페이지를 가져가면 안 되기 때문이다. 메모리 상태라 Console 이 다시 뜨면 `agent` 다.
   */
  control: DesktopBrowserControl;
  /** C1: 잠금 범위. 비로그인 `handoff`는 `"tab"`, 명시적 수동 전체 제어·로그인/공유 세션 보호는 `"space"`. */
  controlScope: "space" | "tab" | null;
  /** C1: `controlScope === "tab"`일 때 잠긴 대상 탭 id. */
  controlTabId: string | null;
  /** C1: 현재 잠금을 건 주체(`"user"` 수동 제어 vs `"handoff"` 에이전트 인계). */
  controlBy: "user" | "handoff" | null;
  /** 비동기 대상 확인 중 수동 인수와 반환이 모두 끝난 경우도 구분한다. */
  controlGeneration?: number;
  /** 에이전트가 `handoff` 로 사람에게 부탁한 일. 사람이 제어를 돌려주면 지운다. */
  attention: DesktopBrowserAttention | null;
  /** 요청자에게만 전달할 마지막 자기보고. 새 요청이나 수동 인수로 교체하며 기록으로 남기지 않는다. */
  handoffResult?: {
    requester: string;
    outcome: DesktopBrowserHandoffOutcome | null;
    /** undefined는 대상 미지정, null은 지정했지만 확인할 수 없음. */
    target?: HandoffTarget | null;
    change?: Promise<TargetChange>;
    /** A2: 반환 직후 같은 탭·같은 문서에서 공개 요소만 1회 재관찰할 명세. */
    postReturnObserve?:
      | { readonly excludedReason: "login_excluded" | "tab_unavailable" }
      | {
          readonly tabId: string;
          readonly expectedUrl: string;
          readonly expectedDocumentGeneration: number;
          readonly expectedLoaderId: string | null;
          readonly target: BrowserTarget;
          readonly attributes: readonly string[];
        };
    observation?: Promise<HandoffPostReturnObservation>;
  };
  /** 에이전트가 마지막으로 보낸 포인터 — 셸이 페이지 위에 커서를 그린다. 사용 세션이 닫히면 지운다. */
  pointer: DesktopBrowserPointer | null;
  /** 탭별 마지막 포인터 — 다른 탭의 짧은 동작이 기존 활성 탭 커서를 덮어쓰지 않도록 분리한다. */
  pointersByTab: Map<string, DesktopBrowserPointer>;
  /** V1/V2: 이 스페이스에서 지금 실행 중인 에이전트 동작 목록(참가자별 유지). */
  activeActions: Map<string, SpaceActiveActionEntry>;
  /** C1: 대기 중인 `handoff` 타이머를 시간 연장 시 다시 맞추기 위한 훅 목록. */
  handoffReschedulers: Set<() => void>;
  /** 제어가 돌아오기를 기다리는 `handoff` 호출들을 깨우는 함수. */
  controlWaiters: Set<() => void>;
  /** B2: 수동 제어·잠금 전환 시 진행 중 `wait_for`를 즉시 깨우는 리스너 목록. */
  controlLockListeners: Set<{ readonly tabId: string | null; readonly notify: (error: BrowserPolicyError) => void }>;
}

/** Console 전체의 브라우저 하나. 필드 이름은 옛 Objective 단위에서 왔다. */
interface ObjectiveBrowser {
  readonly objectiveId: string;
  contextId: string;
  /** 서로 다른 스페이스가 동시에 첫 탭을 열어도 같은 쿠키 파티션을 얻는다. */
  contextPending: Promise<{ client: CdpClient; contextId: string }> | null;
  /** 리셋 전에 시작한 생성은 새 컨텍스트나 탭을 등록할 수 없다. */
  resetGeneration: number;
  /** 사람이 고른 세션의 정체. 기본은 임시(`null`) — 에이전트가 모는 브라우저라 로그인이 기본으로 남으면 안 된다. */
  profile: string | null;
  tabs: Map<string, Tab>;
  /**
   * 탭 순서(명시적 상태). 스페이스별 순서는 이 배열을 스페이스로 걸러 낸 것이고, Console state 의 `tabs`·
   * 에이전트 `tabs_context`·셸 탭줄이 모두 이 순서를 쓴다. 사람의 재정렬 기능은 아직 없다 — 생기면 이 배열을 고친다.
   */
  tabOrder: string[];
  nextTabNumber: number;
  /** 사람 화면에 띄운 탭(표시 탭). 사람의 선택과 `tabs_select(show)` 만 바꾼다. 셸이 탭 없는 스페이스를 띄우면 null 이다. */
  activeTabId: string | null;
  /** 탭 생성 중 사람이 탭이나 빈 스페이스를 다시 골랐는지 구분한다. */
  userSelectionGeneration: number;
  spaces: Map<string, Space>;
  /** 참가자(호출한 세션) → 작업 탭. 자기 스페이스의 탭만 들어가고, 그 탭이 닫히면 빠진다. */
  currentTabs: Map<string, string>;
  /** 참가자 → 그 참가자의 스페이스. 턴 종료·중단이 어느 스페이스의 사용 세션을 닫을지 정한다. */
  participantSpaces: Map<string, string>;
  /** 참가자 → 그 참가자의 묶음. 묶음 하나를 거둘 때 끊을 호출과, 사용 표식이 가리킬 Objective 를 정한다. */
  participantOwners: Map<string, string>;
  /**
   * 셸이 놓은 네이티브 뷰의 실제 CSS px. 에뮬레이션(프리셋·임의 크기)과 분리한다 — 반응형으로 돌아올 때
   * 직전 모바일/태블릿 숫자를 붙잡지 않도록 항상 갱신한다.
   */
  pane: { width: number; height: number; scale: number } | null;
  /**
   * 진행 중 호출을 부른 참가자(호출한 세션). 자식 세션들이 루트의 브라우저를 함께 쓰므로, 한 참가자의 턴 종료·중단은
   * 그 참가자의 호출만 끊어야 한다. 일반 Objective 은 참가자가 늘 자기 자신이다.
   */
  callParticipants: Map<AbortController, string>;
  /** 참가자 단위 「중단」 세대 — 배치가 자기 참가자의 중단만 이어 보도록 `interruptSerial` 에 더해진다. */
  participantSerials: Map<string, number>;
  /** 「중단」이 눌린 횟수 — 배치처럼 여러 호출로 이어지는 실행이 중단을 건너뛰지 못하게 세대를 비교한다. */
  interruptSerial: number;
  /** 에이전트가 누르고 있는 포인터 버튼 — 드래그 동안 mouseMoved 가 버튼을 실어야 한다. */
  pointer: { button: "left" | "right" | "middle"; buttons: number } | null;
  /**
   * 아직 `tabs` 에 들어가지 못한, 만드는 중인 탭의 수. 뷰가 붙기를 기다리는 동안 이 Objective 의 마지막 탭이
   * 닫히면 「탭이 없다」로 읽혀 컨텍스트가 거둬지고, 붙는 중이던 뷰가 그 자리에서 죽는다. 사람과 에이전트가
   * 같은 탭을 함께 쓰므로 이 겹침은 실제로 일어난다.
   */
  pendingTabs: number;
  /** 스페이스별로 만드는 중인 탭 수 — 스페이스 상한이 진행 중 생성도 센다. */
  pendingSpaces: Map<string, number>;
  /** 스페이스별 닫힘 세대 — 닫힌 스페이스에 진행 중이던 생성이 끝나 탭을 등록하며 스페이스를 되살리지 못하게 한다. */
  spaceGenerations: Map<string, number>;
  /** 묶음별 닫힘 세대 — 거둔 묶음이 진행 중이던 생성으로 탭을 되살리지 못하게 한다. */
  ownerGenerations: Map<string, number>;
  agentCalls: Set<AbortController>;
}

/** 클릭이 CDP 로 나갔다는 사실과 그 좌표의 히트 진단. 성공(페이지가 반응했는지)을 추정하지 않는다. */
export interface BrowserClickDispatch {
  readonly dispatched: true;
  readonly x: number;
  readonly y: number;
  readonly button: "left" | "right" | "middle";
  readonly clickCount: number;
  readonly ref: string | null;
  readonly hit: { readonly tag: string; readonly id: string | null; readonly text: string; readonly disabled: boolean; readonly selector: string } | null;
  readonly note: string | null;
}

/** 터치 탭이 CDP 로 나갔다는 사실과 그 좌표의 히트 진단. 성공(페이지가 반응했는지)을 추정하지 않는다. */
export interface BrowserTapDispatch {
  readonly dispatched: true;
  readonly x: number;
  readonly y: number;
  readonly ref: string | null;
  readonly hit: { readonly tag: string; readonly id: string | null; readonly text: string; readonly disabled: boolean; readonly selector: string } | null;
  readonly note: string | null;
}

/**
 * resize_window / 패널 프리셋이 논리 뷰포트 크기를 어떻게 정할지. pane(실측)과 에뮬레이션을 섞지 않는다.
 * - mobile/tablet → 명시적 width/height 가 있으면 클램프해 유지하고, 생략된 축만 프리셋 기본값 사용
 * - responsive + width/height → 요청 크기 에뮬레이션(실측 pane 과 무관)
 * - responsive 단독 → 네이티브 pane(없으면 현재 값 유지), 에뮬레이션 해제
 */
export function resolveBrowserViewportSize(input: {
  readonly preset: ViewportPreset;
  readonly width?: number;
  readonly height?: number;
  readonly current: { readonly width: number; readonly height: number };
  readonly pane: { readonly width: number; readonly height: number } | null;
}): { readonly width: number; readonly height: number; readonly followsPane: boolean } {
  if (input.preset === "mobile" || input.preset === "tablet") {
    const preset = PRESETS[input.preset];
    return {
      width: input.width !== undefined ? clamp(input.width, 320, 3840) : preset.width,
      height: input.height !== undefined ? clamp(input.height, 240, 2400) : preset.height,
      followsPane: false,
    };
  }
  if (input.width !== undefined || input.height !== undefined) {
    return {
      width: clamp(input.width ?? input.current.width, 320, 3840),
      height: clamp(input.height ?? input.current.height, 240, 2400),
      followsPane: false,
    };
  }
  const pane = input.pane;
  if (pane) return { width: Math.max(1, Math.round(pane.width)), height: Math.max(1, Math.round(pane.height)), followsPane: true };
  return { width: input.current.width, height: input.current.height, followsPane: true };
}

function resolveExecutionHost(policy: BrowserAvailability): BrowserExecutionHost {
  if (policy.executionHost) return policy.executionHost;
  if (policy.available) return { managed: true, connected: true, status: "connected", hostLabel: null, platform: null, accessPath: null };
  if (policy.host) return { managed: true, connected: false, status: "manager_disconnected", hostLabel: null, platform: null, accessPath: null };
  return UNMANAGED_EXECUTION_HOST;
}

/** 브라우저를 쓸 수 없을 때 도구·API 가 돌려주는 문장. 관리 Desktop 없음과 연결 끊김을 가른다. */
export function unavailableMessage(reason: BrowserUnavailableReason | null, executionHost?: BrowserExecutionHost): string {
  if (executionHost?.status === "unmanaged") return "Fleet Browser requires a Console managed by Fleet Desktop.";
  if (reason === "shared") return "This Console's managing Fleet Desktop is disconnected.";
  return "This Console's managing Fleet Desktop is disconnected.";
}

export interface BrowserServiceDeps {
  readonly enabled: () => boolean;
  /** 지금 브라우저를 열 수 있는지와 뷰를 그릴 셸. 서버가 붙은 클라이언트들과 제어 보유자로 답한다. */
  readonly availability: () => BrowserAvailability;
  readonly log: (message: string) => void;
  /** 창을 든 Desktop 이 제공하는 네이티브 뷰 엔진 — 유일한 엔진이다. */
  readonly desktop: DesktopEngine;
  /** SSH 머신의 Console 만 답한다: 이 머신의 localhost 를 홈에서 열 주소로 바꾼다. null 이면 주소를 그대로 연다. */
  readonly openAddress?: (url: string) => Promise<OpenedAddress> | null;
  /** 이 Console 이 홈 컴퓨터의 프로필을 함께 쓰는 머신인가. 그 프로필은 홈의 것이라 여기서 비우지 않는다. */
  readonly sharesHomeProfile?: () => boolean;
  /** 전역 브라우저의 초기 세션 — Console 설정 파일의 한 항목. 서비스는 값의 자리를 모르고 이 포트로만 읽고 쓴다. */
  readonly defaultProfile: { read(): string | null; write(profile: string | null): void };
  /** 목표가 현재 소속된 사령관. 독립 CLI·삭제된 목표는 미리보기 대상이 아니다. */
  readonly objectiveCommodore?: (objectiveId: string) => string | null;
  /** 스페이스의 사람이 읽는 이름(사령관 이름). 모르면 빈 문자열. */
  readonly spaceLabel?: (browserId: string, spaceId: string) => string;
  /** 스페이스 소유 사령관의 저장된 Console 아바타(spaceId -> { base, tone }). state() 호출당 한 번만 읽는다. */
  readonly spaceAvatars?: (browserId: string, spaceIds: readonly string[]) => Readonly<Record<string, DesktopBrowserSpaceAvatar | null>> | null;
  /** 참가자(도구를 부른 세션)의 표시 이름 — 사령관·지휘관·구성원. 셸이 에이전트 커서에 붙인다. 모르면 빈 문자열. */
  readonly actorLabel?: (participantId: string) => string;
  /** 지금 있는 사령관들의 id — 사령관마다 스페이스가 하나 선다. 없으면 탭이 있는 사령관 스페이스만 안다. */
  readonly commodores?: () => readonly string[];
  /** F1: 호출자에게 허용된 파일 업로드 루트 디렉터리 목록(대상 Theater 및 Objective shared/). 없으면 업로드 거절(fail-closed). */
  readonly allowedUploadRoots?: (caller: BrowserCaller) => readonly string[];
  /** 원격 협업 대상(`tab:<tabId>:<pageEpoch>`)이 항해·닫힘·엔진 종료로 더 이상 유효하지 않을 때 호출된다. */
  readonly onPresenceTargetInvalidated?: (target: string) => void;
}

export interface BrowserServiceStatus {
  readonly enabled: boolean;
  readonly available: boolean;
  readonly reason: BrowserUnavailableReason | null;
  readonly engine: "idle" | "starting" | "ready" | "failed";
  readonly engineError: string | null;
  readonly objectiveRecords: readonly string[];
  readonly executionHost: BrowserExecutionHost;
}

/** data: 아이콘을 그대로 싣는 상한 — Desktop 프로토콜의 favicon 길이 상한(64KiB)과 같다. */
const FAVICON_DATA_URL_MAX = 65_536;
/** 탭 아이콘으로 받는 원본 바이트 상한 — base64 를 거쳐도 프로토콜 상한 안에 남는다. */
const FAVICON_ICON_BYTES_MAX = 32 * 1024;
/** 페이지의 아이콘 선언이 바뀌었다고 Console 에 알리는 바인딩 이름. */
const FAVICON_BINDING = "__fleetFaviconChanged";
/** 페이지 스크립트가 바인딩을 보거나 호출하지 못하도록 `FAVICON_OBSERVER` 와 바인딩을 묶는 격리 월드 이름. */
const FAVICON_WORLD = "fleet-favicon";
/**
 * 페이지가 선언한 아이콘, 없으면 /favicon.ico — Chrome 과 같이 `link rel~=icon`(shortcut icon 포함)을 먼저 보고
 * apple-touch-icon 을 마지막 후보로 두며, 선언이 없을 때만 사이트 루트의 `/favicon.ico` 를 쓴다.
 * `data:` 아이콘은 그대로 돌려준다. 페이지 안에서 평가되므로 상대 경로가 그 문서 기준으로 풀린다.
 */
const FAVICON_EXPRESSION = `(() => {
  const rels = (link) => (link.getAttribute("rel") || "").toLowerCase().split(/\\s+/);
  const links = Array.from(document.querySelectorAll("link[rel]"));
  const pick = links.find((link) => rels(link).includes("icon") && !rels(link).some((rel) => rel.startsWith("apple"))) || links.find((link) => rels(link).includes("apple-touch-icon")) || null;
  const href = pick ? (pick.getAttribute("href") || "").trim() : "";
  try {
    const resolved = new URL(href && href !== "#" ? href : "/favicon.ico", document.baseURI).href;
    return resolved.startsWith("data:") && resolved.length > ${FAVICON_DATA_URL_MAX} ? null : resolved;
  } catch { return null; }
})()`;
/**
 * 아이콘 선언의 동적 변경을 지켜본다 — Chrome 이 탭 아이콘을 DOM 의 `link[rel]` 변화에 맞춰 바꾸는 것과 같다.
 * `documentElement` 아래 `link[rel]` 의 추가·제거 및 `href`/`rel` 변경(아이콘 선언 해제 포함)을 보고 Console 에 알린다.
 * 격리 월드(`FAVICON_WORLD`)에 설치되므로 페이지 스크립트에서 보이지 않고 페이지 CSP 의 영향도 받지 않는다.
 */
const FAVICON_OBSERVER = `(() => {
  if (window.top !== window) return;
  const iconLink = (node) => Boolean(node) && node.nodeType === 1 && node.nodeName === "LINK" && /icon/i.test(node.rel || "");
  const notify = () => { try { if (typeof window.${FAVICON_BINDING} === "function") window.${FAVICON_BINDING}(""); } catch {} };
  const watch = () => {
    if (!document.documentElement) return;
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          const target = record.target;
          if (!target || target.nodeName !== "LINK") continue;
          if (iconLink(target) || (record.attributeName === "rel" && /icon/i.test(record.oldValue || ""))) return notify();
          continue;
        }
        for (const node of record.addedNodes) if (iconLink(node)) return notify();
        for (const node of record.removedNodes) if (iconLink(node)) return notify();
      }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["href", "rel"] });
  };
  if (document.documentElement) watch(); else document.addEventListener("DOMContentLoaded", watch, { once: true });
})()`;
/** 페이지에 `<select>` 가 새로 생겼다고 Console 에 알리는 바인딩 이름. */
const SELECT_BINDING = "__fleetSelectChanged";
/** 페이지 스크립트가 바인딩을 보거나 호출하지 못하도록 `SELECT_OBSERVER` 와 묶는 격리 월드 이름. */
const SELECT_WORLD = "fleet-select";
/**
 * `<select>` 의 동적 추가를 지켜본다 — "이 문서에 select 없음" 판정은 문서가 바뀔 때만 버리므로,
 * SPA 가 나중에 폼을 열어 select 를 넣으면 그 음성 판정이 틀린다(첫 클릭이 네이티브 드롭다운으로 새어 나간다).
 * 추가된 노드만 보면 충분하다 — 음성 판정을 무효로 만드는 사건은 select 의 등장뿐이다.
 */
const SELECT_OBSERVER = `(() => {
  if (window.top !== window) return;
  const notify = () => { try { if (typeof window.${SELECT_BINDING} === "function") window.${SELECT_BINDING}(""); } catch {} };
  const holdsSelect = (node) => {
    if (!node || node.nodeType !== 1) return false;
    if (node.nodeName === "SELECT") return true;
    if (!node.firstElementChild) return false;
    try { return typeof node.querySelector === "function" && node.querySelector("select") !== null; } catch { return false; }
  };
  const watch = () => {
    if (!document.documentElement) return;
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) if (holdsSelect(node)) return notify();
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.documentElement) watch(); else document.addEventListener("DOMContentLoaded", watch, { once: true });
})()`;

/**
 * Chrome 이 모든 문서의 메인 월드에 두는 `window.chrome.loadTimes`·`csi`·`app` 을 셸 Chromium 에도 둔다.
 * 이 뷰는 Chrome 브랜드로 자신을 밝히는데 이 셋이 없으면 Chrome 과 다르게 보인다. 실측(2026-11-18)에서는 그 차이 때문에
 * 구글 로그인이 식별자 제출 직후 "브라우저가 안전하지 않음"으로 거부됐고, 셋을 모두 두면 Chrome 과 같은 다음 단계로 넘어갔다.
 * 값의 모양과 속성 서술자는 Chrome 157 실측에 맞췄다. `Function.prototype.toString` 은 바꾸지 않는다 — 실측의 통과 조건에 없었다.
 * 이미 있는 속성은 덮지 않고 사이트마다 다르게 하지 않는다.
 */
const CHROME_SURFACE = `(() => {
  "use strict";
  const chrome = window.chrome !== null && typeof window.chrome === "object" ? window.chrome : {};
  if ("loadTimes" in chrome && "csi" in chrome && "app" in chrome) return;
  const origin = performance.timeOrigin;
  const navigation = () => performance.getEntriesByType("navigation")[0];
  const seconds = (ms) => ms > 0 ? (origin + ms) / 1000 : 0;
  const protocol = () => (navigation() && navigation().nextHopProtocol) || "";
  const multiplexed = () => /^(h2|h3|quic)/.test(protocol());
  const type = () => (navigation() && navigation().type) || "navigate";
  if (!("loadTimes" in chrome)) chrome.loadTimes = (() => function () {
    const entry = navigation();
    const paint = performance.getEntriesByName("first-paint")[0];
    return { requestTime: origin / 1000, startLoadTime: origin / 1000, commitLoadTime: seconds(entry ? entry.responseStart : 0), finishDocumentLoadTime: seconds(entry ? entry.domContentLoadedEventEnd : 0), finishLoadTime: seconds(entry ? entry.loadEventEnd : 0), firstPaintTime: seconds(paint ? paint.startTime : 0), firstPaintAfterLoadTime: 0, navigationType: type() === "reload" ? "Reload" : type() === "back_forward" ? "BackForward" : "Other", wasFetchedViaSpdy: multiplexed(), wasNpnNegotiated: multiplexed(), npnNegotiatedProtocol: multiplexed() ? protocol() : "", wasAlternateProtocolAvailable: false, connectionInfo: protocol() || "unknown" };
  })();
  if (!("csi" in chrome)) chrome.csi = (() => function () {
    const entry = navigation();
    return { startE: Math.round(origin), onloadT: Math.round(origin + (entry ? entry.domContentLoadedEventEnd : 0)), pageT: performance.now(), tran: type() === "reload" ? 16 : type() === "back_forward" ? 6 : 15 };
  })();
  if (!("app" in chrome)) {
    const invalid = (name, signature) => new TypeError("Error in invocation of app." + name + "(" + signature + "): ");
    const app = {
      isInstalled: false,
      getDetails() { if (arguments.length > 0) throw invalid("getDetails", ""); return null; },
      getIsInstalled() { if (arguments.length > 0) throw invalid("getIsInstalled", ""); return false; },
      installState() {
        const callback = arguments[0];
        if (arguments.length > 1 || (callback !== undefined && typeof callback !== "function")) throw invalid("installState", "optional function callback");
        if (callback) setTimeout(() => callback("not_installed"), 0);
      },
      runningState() { if (arguments.length > 0) throw invalid("runningState", ""); return "cannot_run"; },
      InstallState: { DISABLED: "disabled", INSTALLED: "installed", NOT_INSTALLED: "not_installed" },
      RunningState: { CANNOT_RUN: "cannot_run", READY_TO_RUN: "ready_to_run", RUNNING: "running" },
    };
    chrome.app = app;
  }
  if (window.chrome !== chrome) window.chrome = chrome;
})()`;

/** macOS 편집 단축키 → Chromium 편집 명령 표는 `keys.ts`의 `macEditCommand` 하나뿐이다. */

/** 마지막 도구 호출 뒤 이만큼 조용하면 세션을 닫는다 — computer-use 와 같은 값. */
const AGENT_SESSION_IDLE_MS = 5 * 60_000;
/** 스크롤 중 찍은 이미지는 관찰에만 쓴다. 어느 시점의 geometryVersion과도 일치하지 않아야 한다. */
export const SCROLLING_GEOMETRY = "scrolling";
/** `handoff` 한 번이 기다리는 최대 시간. */
export const BROWSER_HANDOFF_MAX_MS = 240_000;
/** 사람이 제어 중일 때 조작 호출이 받는 말. 에이전트가 읽는 문구다 — '프롬프트 자문'을 거친 문구만 쓴다. */
const USER_IN_CONTROL_MESSAGE = 'This action was not dispatched because the person controls this space. Call handoff with action "wait" instead of retrying it.';
const USER_IN_CONTROL_TAB_MESSAGE = 'This action was not dispatched because the person controls this tab. Call handoff with action "wait" instead of retrying it.';
/** 에이전트가 작업 탭을 모는 동안 사람 입력이 받는 말. */
const AGENT_IN_CONTROL_MESSAGE = "This input was not dispatched because the agent is driving this tab. Take control of its space before sending input.";

/**
 * 원격 입력을 페이지로 넣는 위임. input-relay 가 `remote-input.ts` 로 채운다.
 * 제어권 판정은 이 서비스가 먼저 하고, 통과한 배치만 넘긴다.
 */
export type RemoteInputRelay = (batch: RemoteBrowserInputBatch) => Promise<void>;

interface RemotePromptProjection {
  readonly selectPopup: RemoteBrowserSelectPopup | null;
  readonly permissionPrompts: readonly RemoteBrowserPermissionPrompt[];
  readonly passwordPrompt: RemoteBrowserPasswordPrompt | null;
  readonly fileChooser: RemoteBrowserFileChooserPrompt | null;
}

function sameProjection(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function remoteSelectParams(body: RemoteBrowserSelectPopupAction): Record<string, unknown> {
  return { popupId: body.popupId, tabId: body.tabId, action: body.action, ...(body.indices ? { indices: [...body.indices] } : {}) };
}

function remotePasswordParams(body: RemoteBrowserPasswordAction): Record<string, unknown> {
  return {
    promptId: body.promptId,
    tabId: body.tabId,
    action: body.action,
    ...(body.username !== undefined ? { username: body.username } : {}),
    ...(body.origin !== undefined ? { origin: body.origin } : {}),
  };
}

/** 안전장치 TTL — 문서 이동·탭 닫기·제어 반환 신호가 닿지 않아도 실행 기기에 임시 파일이 남지 않게 한다. */
const REMOTE_STAGED_FILES_TTL_MS = 30 * 60_000;

const SEARCH_URL = "https://www.google.com/search?q=";
/** 스킴 없는 입력이 호스트처럼 보이는가 — 점이 있는 이름, localhost, IP, 포트. 아니면 검색어로 본다. */
const HOST_LIKE = /^(localhost|[a-z0-9-]+\.localhost|127(\.\d{1,3}){3}|\[::1\]|(\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(\.[a-z0-9-]+)+)(:\d{1,5})?([/?#].*)?$/i;

function parseUrl(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  // "localhost:4173" 은 URL 파서에게 localhost: 스킴이다 — 포트로 보이는 콜론은 스킴으로 치지 않는다.
  const hostPort = /^[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i.test(trimmed);
  if (!hostPort) { try { const url = new URL(trimmed); if (["http:", "https:", "about:", "file:"].includes(url.protocol)) return url; } catch { /* 스킴 없음 */ } }
  if (!hostPort && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  // 주소창은 브라우저처럼 동작한다 — 호스트가 아니면 기본 검색엔진(Google)으로 보낸다.
  if (!HOST_LIKE.test(trimmed)) { try { return new URL(`${SEARCH_URL}${encodeURIComponent(trimmed)}`); } catch { return null; } }
  try { return new URL(`${/^(localhost|127\.|\[::1\]|[a-z0-9.-]+\.localhost|(\d{1,3}\.){3}\d{1,3})/i.test(trimmed) ? "http" : "https"}://${trimmed}`); } catch { return null; }
}

const PRESETS: Record<Exclude<ViewportPreset, "responsive">, { width: number; height: number; mobile: boolean }> = {
  mobile: { width: 375, height: 812, mobile: true },
  tablet: { width: 768, height: 1024, mobile: true },
};

export class BrowserService {
  private client: CdpClient | null = null;
  private readonly browsingHistory = new BrowserHistory(() => this.engineClient());
  private historyHost: string | null = null;
  private historyEpoch = 0;

  private syncHistoryHost(): void {
    const host = this.deps.desktop.currentHost;
    if (this.historyHost !== host) { this.historyEpoch += 1; this.browsingHistory.forgetAll(); this.historyHost = host; }
  }

  private historyScope(op: ObjectiveBrowser): HistoryScope {
    this.syncHistoryHost();
    const generation = op.resetGeneration;
    const epoch = this.historyEpoch;
    const host = this.deps.desktop.currentHost;
    return { owner: op.objectiveId, profile: op.profile, current: () => !this.disposed && this.historyEpoch === epoch && op.resetGeneration === generation && this.objectiveRecords.get(op.objectiveId) === op && this.deps.desktop.currentHost === host };
  }

  async historySuggestions(objectiveId: string, query: string): Promise<HistorySuggestion[]> {
    return this.browsingHistory.suggest(this.historyScope(this.objectiveRecord(objectiveId)), query);
  }

  async historyFavicon(objectiveId: string, id: string): Promise<{ body: Buffer; type: string } | null> {
    return this.browsingHistory.favicon(this.historyScope(this.objectiveRecord(objectiveId)), id);
  }
  private disposed = false;
  /** 포인터 투영의 일련번호 — 같은 자리의 연속 동작도 셸이 가려 그린다. */
  private pointerSeq = 0;
  private actionSeq = 0;

  resolveActorLabel(participantId: string | null | undefined): string {
    if (!participantId) return "";
    try { return (this.deps.actorLabel?.(participantId) ?? "").slice(0, 120); } catch { return ""; }
  }

  private clearParticipantTabBadges(op: ObjectiveBrowser, participantId: string, exceptTabId?: string | null): boolean {
    let changed = false;
    for (const tab of op.tabs.values()) {
      if (tab.activeParticipantId === participantId && tab.id !== exceptTabId) {
        tab.activeActor = undefined;
        tab.activeParticipantId = undefined;
        changed = true;
      }
    }
    return changed;
  }

  private syncSpaceTabBadges(op: ObjectiveBrowser, space: Space): boolean {
    const activeByTab = new Map<string, SpaceActiveActionEntry>();
    for (const entry of space.activeActions.values()) {
      if (!op.tabs.has(entry.tabId)) continue;
      activeByTab.set(entry.tabId, entry);
    }
    let changed = false;
    for (const tab of op.tabs.values()) {
      if (tab.spaceId !== space.id) continue;
      const entry = activeByTab.get(tab.id);
      const nextActor = entry?.actor || undefined;
      const nextParticipantId = entry?.participantId;
      if (tab.activeActor !== nextActor || tab.activeParticipantId !== nextParticipantId) {
        tab.activeActor = nextActor;
        tab.activeParticipantId = nextParticipantId;
        changed = true;
      }
    }
    return changed;
  }

  private spaceActiveActionsList(op: ObjectiveBrowser, space: Space | undefined): DesktopBrowserActiveAction[] {
    if (!space || space.activeActions.size === 0) return [];
    const actions: DesktopBrowserActiveAction[] = [];
    for (const entry of space.activeActions.values()) {
      if (actions.length >= 32) break;
      if (!op.tabs.has(entry.tabId)) continue;
      actions.push({
        tabId: entry.tabId,
        actor: entry.actor,
        tool: entry.tool,
        summary: entry.summary,
        startedAt: entry.startedAt,
        participantId: entry.participantId,
      });
    }
    return actions;
  }

  private primaryActiveAction(op: ObjectiveBrowser, actions: readonly DesktopBrowserActiveAction[]): DesktopBrowserActiveAction | null {
    if (actions.length === 0) return null;
    if (op.activeTabId) {
      for (let i = actions.length - 1; i >= 0; i -= 1) {
        if (actions[i]!.tabId === op.activeTabId) return actions[i]!;
      }
    }
    return actions[actions.length - 1] ?? null;
  }

  private spacePointerFor(op: ObjectiveBrowser, space: Space | undefined, activeTargetTabIds: ReadonlySet<string>): DesktopBrowserPointer | null {
    if (!space) return null;
    if (op.activeTabId && activeTargetTabIds.has(op.activeTabId)) {
      const tabPointer = space.pointersByTab.get(op.activeTabId);
      if (tabPointer) return tabPointer;
    }
    if (space.pointer && (activeTargetTabIds.has(space.pointer.tabId) || !space.agentSession)) {
      return space.pointer;
    }
    return null;
  }

  beginActiveAction(objectiveId: string, caller: BrowserCaller, tool: string, tabId: string | null, summary: string): number {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return 0;
    const space = this.space(op, caller.spaceId);
    const token = ++this.actionSeq;
    const effectiveTabId = tabId ?? op.currentTabs.get(caller.participantId) ?? null;
    const actor = this.resolveActorLabel(caller.participantId) || this.deps.spaceLabel?.(objectiveId, caller.spaceId) || "";
    // 셸 표시는 스페이스 단위지만 활동 추적은 참가자·탭 단위다. 명시 대상이 없는 생성 호출은 새 작업 탭을 따라간다.
    space.agentSession?.participants.set(caller.participantId, { token, target: effectiveTabId, action: tool });
    if (effectiveTabId) {
      space.activeActions.set(caller.participantId, {
        token,
        participantId: caller.participantId,
        tabId: effectiveTabId,
        actor,
        tool,
        summary: summary.slice(0, 200),
        startedAt: Date.now(),
      });
    } else {
      space.activeActions.delete(caller.participantId);
    }
    this.syncSpaceTabBadges(op, space);
    this.emitState(op);
    return token;
  }

  recordAgentAction(objectiveId: string, tabId: string | null | undefined): void {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return;
    const tab = tabId ? op.tabs.get(tabId) : (op.activeTabId ? op.tabs.get(op.activeTabId) : undefined);
    if (tab) tab.lastAgentActionAt = Date.now();
  }

  lastActionAt(objectiveId: string, tabId?: string | null): number | null {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return null;
    const tab = tabId ? op.tabs.get(tabId) : (op.activeTabId ? op.tabs.get(op.activeTabId) : undefined);
    return tab?.lastAgentActionAt ?? null;
  }

  endActiveAction(objectiveId: string, caller: BrowserCaller, token: number): void {
    if (!token) return;
    const op = this.objectiveRecords.get(objectiveId);
    const space = op?.spaces.get(caller.spaceId);
    if (!op || !space) return;
    let changed = false;
    const activity = space.agentSession?.participants.get(caller.participantId);
    if (activity?.token === token) {
      activity.action = null;
      changed = true;
    }
    const live = space.activeActions.get(caller.participantId);
    if (live?.token === token) {
      space.activeActions.delete(caller.participantId);
      changed = true;
    }
    if (this.syncSpaceTabBadges(op, space)) changed = true;
    if (changed) this.emitState(op);
  }
  /** 관리 Desktop 이 올린 select·권한·비밀번호·파일 선택 프롬프트. 원격 셸 투영에 실린다. */
  private remotePrompts: RemotePromptProjection = { selectPopup: null, permissionPrompts: [], passwordPrompt: null, fileChooser: null };
  private readonly remoteSelectRegistry = createRemoteSelectRegistry();
  private readonly remotePointers = new Map<string, RemotePointerState>();
  private readonly remoteInputQueues = new Map<string, Promise<unknown>>();
  private pendingFileChooser: { readonly id: string; readonly tabId: string; readonly backendNodeId: number } | null = null;
  private fileChooserSerial = 0;
  private readonly stagedFiles = new Map<string, { readonly stagingId: string; readonly objectiveId: string; readonly tabId: string; readonly spaceId: string; readonly backendNodeId: number; readonly timer: ReturnType<typeof setTimeout> }>();
  private readonly recordings = new Map<string, ActiveBrowserRecording>();
  /** 원격 입력을 페이지에 넣는 훅. 비어 있으면 기본 CDP 입력 중계를 쓴다. */
  private remoteInputRelay: RemoteInputRelay | null = null;
  private engine: BrowserServiceStatus["engine"] = "idle";
  private engineError: string | null = null;
  private readonly objectiveRecords = new Map<string, ObjectiveBrowser>();
  private readonly stateListeners = new Set<BrowserStateListener>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** 셸의 Chromium 이 보고한 일반 Chrome UA 와 브랜드 메타데이터 — 엔진을 집을 때 만든다. */
  private identity: { userAgent: string; metadata: Record<string, unknown> } | null = null;
  private unsubscribeEvents: (() => void) | null = null;
  private readonly availabilityListeners = new Set<(notice: BrowserAvailability) => void>();

  private readonly unsubscribeSurface: () => void;
  constructor(private readonly deps: BrowserServiceDeps) {
    this.unsubscribeSurface = deps.desktop.onSurface(() => { for (const op of this.objectiveRecords.values()) this.emitState(op); });
  }

  status(): BrowserServiceStatus {
    const { available, reason, executionHost } = this.availability();
    return { enabled: this.deps.enabled(), available, reason, engine: this.engine, engineError: this.engineError, objectiveRecords: [...this.objectiveRecords.keys()], executionHost };
  }

  /** 정책의 실행 호스트에 엔진의 실제 연결을 겹친다. 제어권이나 다른 화면이 붙었다고 호스트를 바꾸지 않는다. */
  availability(): BrowserAvailability & { readonly executionHost: BrowserExecutionHost } {
    if (!this.deps.enabled()) return { available: false, reason: "desktop_required", host: null, executionHost: UNMANAGED_EXECUTION_HOST };
    const policy = this.deps.availability();
    const executionHost = resolveExecutionHost(policy);
    if (executionHost.status === "unmanaged") return { available: false, reason: "desktop_required", host: null, executionHost: UNMANAGED_EXECUTION_HOST };
    if (executionHost.status !== "connected" || !policy.available || !this.deps.desktop.connected) {
      return { available: false, reason: "desktop_required", host: policy.host, executionHost: { ...executionHost, managed: true, connected: false, status: "manager_disconnected" } };
    }
    return { available: true, reason: null, host: policy.host, executionHost: { ...executionHost, managed: true, connected: true, status: "connected" } };
  }

  available(): boolean { return this.availability().available; }

  /** 관리 Desktop 브라우저가 연결되어 있고 `Fleet.browserRecord` 능력을 지원하는가. */
  canRecord(): boolean {
    return this.availability().available && Boolean(this.deps.desktop.supportsRecord);
  }

  /**
   * 허용된 Fleet Browser 탭의 녹화를 시작·종료·취소한다.
   * - `start`: 호출자 스페이스/소유권(`writable`) 범위 탭과 에이전트 제어권(`control !== "user"`)을 검증해 해당 `viewId` 로 연다.
   * - `stop`/`cancel`: 시작한 `participantId` 만 회수·취소한다. 권한·탭 상실 시 장부에서 즉시 제거하고 Desktop 에 취소한다.
   */
  async record(caller: BrowserCaller, req: BrowserRecordRequest, signal?: AbortSignal): Promise<BrowserRecordResult> {
    if (!req || !isDesktopRecordCommand(req.command)) {
      throw new BrowserPolicyError("record_invalid_arguments", "Invalid recording command.");
    }
    const { command } = req;
    const { id } = command;

    if (command.action === "cancel") {
      const entry = this.recordings.get(id);
      if (entry && entry.participantId !== caller.participantId) {
        throw new BrowserPolicyError("browser_space_foreign", "You can only cancel your own recording.");
      }
      if (entry) this.recordings.delete(id);
      if (this.canRecord()) await this.sendRecordCommand({ command }).catch(() => undefined);
      return { status: "cancelled", ...(entry ? { tabId: entry.tabId } : {}) };
    }

    this.assertCanRecord();
    if (command.action === "stop") {
      const entry = this.recordings.get(id);
      if (!entry) {
        this.assertAgentControl(BROWSER_GLOBAL_ID, caller.spaceId);
        throw new BrowserPolicyError("record_not_found", "Recording is not active.");
      }
      this.assertAgentControl(BROWSER_GLOBAL_ID, entry.spaceId, { tabId: entry.tabId });
      if (entry.participantId !== caller.participantId) {
        throw new BrowserPolicyError("browser_space_foreign", "You can only stop your own recording.");
      }
      if (entry.starting || entry.stopping) throw new BrowserPolicyError("record_busy", "Recording is not ready to stop.");
      const op = this.objectiveRecord(BROWSER_GLOBAL_ID);
      const tab = op.tabs.get(entry.tabId);
      if (!tab || !this.writable(tab, caller)) {
        this.cancelRecordings((item) => item === entry);
        throw new BrowserPolicyError(tab ? "browser_space_foreign" : "browser_tab_not_found", tab ? "You no longer have access to the recorded tab." : "The recorded tab was closed.");
      }
      entry.stopping = true;
      try {
        return await this.agentCall(BROWSER_GLOBAL_ID, signal, async (callSignal) => {
          const reply = await this.sendRecordCommand({ command });
          const blocked = this.isControlBlocked(op, entry.spaceId, { tabId: entry.tabId });
          if (this.recordings.get(id) !== entry || callSignal.aborted || blocked) {
            this.recordings.delete(id);
            throw new BrowserPolicyError(blocked ? "browser_user_in_control" : "record_cancelled", "Recording was cancelled.");
          }
          if (!isDesktopRecordReply(reply) || reply.status !== "stopped") {
            throw new BrowserPolicyError("record_invalid_reply", "Desktop returned an invalid recording reply.");
          }
          this.recordings.delete(id);
          return { ...reply, tabId: entry.tabId };
        }, caller);
      } catch (error) {
        if (this.recordings.get(id) === entry) this.recordings.delete(id);
        throw this.mapRecordError(error);
      }
    }

    if (command.action !== "start") throw new BrowserPolicyError("record_invalid_arguments", "Invalid recording command.");
    if (this.recordings.has(id)) throw new BrowserPolicyError("record_busy", "Recording already exists.");
    const startCommand = command;
    return this.agentCall(BROWSER_GLOBAL_ID, signal, async (callSignal) => {
      const targetTabId = typeof req.tabId === "string" && req.tabId ? req.tabId : this.currentTabOf(BROWSER_GLOBAL_ID, caller.participantId);
      this.assertAgentControl(BROWSER_GLOBAL_ID, caller.spaceId, { tabId: targetTabId });
      const tabId = this.agentTab(BROWSER_GLOBAL_ID, caller, req.tabId, "write");
      const op = this.objectiveRecord(BROWSER_GLOBAL_ID);
      const tab = op.tabs.get(tabId);
      if (!tab) throw new BrowserPolicyError("browser_tab_not_found", `Tab ${tabId} is not open. Check tabs_context.`, { tabId });
      this.assertAgentControl(BROWSER_GLOBAL_ID, tab.spaceId, { tabId: tab.id });
      const openDialog = this.tabDialog(BROWSER_GLOBAL_ID, tabId);
      if (openDialog) {
        throw new BrowserPolicyError("browser_dialog_open", this.pageDialogNotice(BROWSER_GLOBAL_ID, caller.spaceId, tabId, openDialog, false), { tabId, dialogId: openDialog.id });
      }
      const entry: ActiveBrowserRecording = {
        id,
        tabId: tab.id,
        spaceId: tab.spaceId,
        ownerId: caller.ownerId,
        participantId: caller.participantId,
        starting: true,
        stopping: false,
      };
      this.recordings.set(id, entry);
      try {
        const reply = await this.sendRecordCommand({ viewId: tab.targetId, command: startCommand });
        const blocked = this.isControlBlocked(op, tab.spaceId, { tabId: tab.id });
        if (this.recordings.get(id) !== entry || callSignal.aborted || op.tabs.get(tab.id) !== tab || blocked) {
          this.recordings.delete(id);
          this.dispatchRecordCancel(id);
          throw new BrowserPolicyError(blocked ? "browser_user_in_control" : "record_cancelled", "Recording was cancelled.");
        }
        if (!isDesktopRecordReply(reply) || reply.status !== "started") {
          this.recordings.delete(id);
          this.dispatchRecordCancel(id);
          throw new BrowserPolicyError("record_invalid_reply", "Desktop returned an invalid recording reply.");
        }
        entry.starting = false;
        return { status: "started", tabId: tab.id };
      } catch (error) {
        if (this.recordings.get(id) === entry) this.recordings.delete(id);
        if (callSignal.aborted) this.dispatchRecordCancel(id);
        throw this.mapRecordError(error);
      }
    }, caller);
  }

  private assertCanRecord(): void {
    const { available, reason, executionHost } = this.availability();
    if (!available) throw new BrowserPolicyError("browser_unavailable", unavailableMessage(reason, executionHost), { reason, executionHost });
    if (!this.deps.desktop.supportsRecord) {
      throw new BrowserPolicyError("record_unavailable", "This Console's managing Fleet Desktop does not support recording.");
    }
  }

  private async sendRecordCommand(params: DesktopBrowserRecordParams): Promise<unknown> {
    const client = await this.engineClient();
    return client.send(DESKTOP_BROWSER_RECORD, params as unknown as Record<string, unknown>);
  }

  private dispatchRecordCancel(id: string): void {
    if (!this.deps.desktop.connected || !this.deps.desktop.supportsRecord) return;
    const params: DesktopBrowserRecordParams = { command: { action: "cancel", id } };
    void this.deps.desktop.send(DESKTOP_BROWSER_RECORD, params as unknown as Record<string, unknown>).catch(() => undefined);
  }

  private cancelRecordings(predicate: (entry: ActiveBrowserRecording) => boolean, notifyDesktop = true): void {
    for (const [id, entry] of [...this.recordings]) {
      if (!predicate(entry)) continue;
      this.recordings.delete(id);
      if (notifyDesktop) this.dispatchRecordCancel(id);
    }
  }

  private mapRecordError(error: unknown): Error {
    if (error instanceof BrowserPolicyError) return error;
    if (error instanceof CdpError) {
      const prefix = `${error.method}: `;
      const raw = error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
      if (/^record_[a-z_]+$/u.test(raw)) return new BrowserPolicyError(raw, raw);
      if (raw === "desktop_command_timeout" || raw.startsWith("desktop_command_timeout ")) return new BrowserPolicyError("record_timeout", "Recording timed out.");
      if (raw === "desktop_shell_unsupported") return new BrowserPolicyError("record_unavailable", "This Console's managing Fleet Desktop does not support recording.");
      if (raw === "desktop_browser_disconnected") return new BrowserPolicyError("record_disconnected", "This Console's managing Fleet Desktop is disconnected.");
      if (raw === "desktop_view_missing" || raw === "desktop_view_closed") return new BrowserPolicyError("browser_tab_not_found", "The recorded tab was closed.");
    }
    return error instanceof Error ? error : new BrowserPolicyError("record_capture_failed", "Recording failed.");
  }

  /**
   * 붙은 클라이언트·제어 보유자가 바뀌었다. 엔진 호스트와 열린 탭은 그대로 두고 가용성만 다시 알린다.
   * 관리 Desktop 이 끊기면 엔진의 `closed` 가 탭을 접는다.
   */
  reconcile(): void {
    if (this.disposed) return;
    this.syncHistoryHost();
    this.emitAvailability();
    for (const op of this.objectiveRecords.values()) this.emitState(op);
  }

  /**
   * 스페이스 목록의 바깥 원천(사령관 목록·이름·순서)이 바뀌었다. 탭은 그대로여도 셸이 그리는 스페이스가 달라지므로
   * 상태를 다시 흘린다 — 그러지 않으면 열려 있는 브라우저의 그리드는 다음 탭 사건까지 옛 목록을 보인다.
   */
  spacesChanged(): void {
    if (this.disposed) return;
    for (const op of this.objectiveRecords.values()) this.emitState(op);
  }

  // ---------- 엔진 ----------

  private async engineClient(): Promise<CdpClient> {
    if (this.disposed) throw new BrowserPolicyError("browser_engine_busy", "Browser engine is busy.");
    if (this.client) return this.client;
    const { available, reason, executionHost } = this.availability();
    if (!available) throw new BrowserPolicyError("browser_unavailable", unavailableMessage(reason, executionHost), { reason, executionHost });
    const desktop = this.deps.desktop;
    this.client = desktop;
    this.engine = "ready";
    this.engineError = null;
    this.identity = await browserIdentity(desktop).catch(() => null);
    if (this.disposed || this.client !== desktop) {
      throw new BrowserPolicyError("browser_engine_busy", "Browser engine is busy.");
    }
    this.unsubscribeEvents = desktop.on((event) => this.onEvent(event));
    void desktop.closed.then(() => { if (this.client === desktop) this.onEngineClosed(); });
    this.deps.log(`browser engine ready (desktop native view, host ${desktop.currentHost ?? "none"})`);
    return desktop;
  }

  private onEngineClosed(): void {
    this.cancelRecordings(() => true, false);
    this.client = null;
    this.unsubscribeEvents?.();
    this.unsubscribeEvents = null;
    this.identity = null;
    if (this.engine !== "failed") this.engine = "idle";
    this.browsingHistory.forgetAll();
    this.remotePointers.clear();
    this.pendingFileChooser = null;
    this.remoteSelectRegistry.clear();
    for (const op of this.objectiveRecords.values()) {
      op.resetGeneration += 1;
      for (const tab of op.tabs.values()) {
        this.cancelViewportReapply(tab);
        this.cancelPresenceMaskProbe(tab);
        this.invalidatePresenceTab(tab.id, tab.documentGeneration);
        if (tab.faviconCheck !== undefined) { clearTimeout(tab.faviconCheck); tab.faviconCheck = undefined; }
      }
      op.tabs.clear();
      op.tabOrder = [];
      op.activeTabId = null;
      op.currentTabs.clear();
      op.contextId = "";
      op.contextPending = null;
      for (const space of op.spaces.values()) {
        if (space.agentSession?.idle) { clearTimeout(space.agentSession.idle); space.agentSession.idle = null; }
        // 엔진이 사라지면 원격 맞춤도 함께 걷는다 — 스페이스의 뷰포트는 맞춤이 건드리지 않았으므로 그대로다.
        if (!space.remoteFit) continue;
        clearTimeout(space.remoteFit.timer);
        space.remoteFit = null;
      }
      this.emitState(op);
    }
    for (const entry of this.stagedFiles.values()) clearTimeout(entry.timer);
    this.stagedFiles.clear();
    this.emitAvailability();
  }

  private scheduleIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      const busy = [...this.objectiveRecords.values()].some((op) => op.tabs.size > 0 || op.agentCalls.size > 0);
      if (!busy) void this.stopEngine();
    }, IDLE_SHUTDOWN_MS);
  }

  async stopEngine(): Promise<void> {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const client = this.client;
    this.client = null;
    if (client) await client.close();
    this.onEngineClosed();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.cancelRecordings(() => true, false);
    this.unsubscribeSurface();
    for (const op of this.objectiveRecords.values()) {
      for (const call of op.agentCalls) call.abort();
      for (const tab of op.tabs.values()) {
        this.cancelViewportReapply(tab);
        this.cancelPresenceMaskProbe(tab);
        this.invalidatePresenceTab(tab.id, tab.documentGeneration);
      }
      for (const space of op.spaces.values()) if (space.remoteFit) clearTimeout(space.remoteFit.timer);
    }
    this.stateListeners.clear();
    this.availabilityListeners.clear();
    this.cleanupStagedWhere(() => true);
    await this.stopEngine();
    this.objectiveRecords.clear();
  }

  // ---------- Objective 컨텍스트 ----------

  private observationSerial = 0;

  private objectiveRecord(objectiveId: string): ObjectiveBrowser {
    // 호스트 경계에서 호출 문맥을 스페이스로 풀어야 한다. 서비스는 별도 브라우저를 만들지 않는다.
    if (objectiveId !== BROWSER_GLOBAL_ID) throw new BrowserPolicyError("browser_id_invalid", "Fleet Browser has one Console-global browser id.");
    let op = this.objectiveRecords.get(objectiveId);
    if (!op) {
      // 전역 브라우저는 사람이 정해 둔 기본 세션으로 시작한다 — 모르는 이름이면 임시로 떨어진다.
      const preferred = this.deps.defaultProfile.read();
      op = { objectiveId, contextId: "", contextPending: null, resetGeneration: 0, profile: preferred === DESKTOP_BROWSER_DEFAULT_PROFILE ? preferred : null, tabs: new Map(), tabOrder: [], nextTabNumber: 0, activeTabId: null, userSelectionGeneration: 0, spaces: new Map(), currentTabs: new Map(), participantSpaces: new Map(), participantOwners: new Map(), pane: null, agentCalls: new Set(), callParticipants: new Map(), participantSerials: new Map(), interruptSerial: 0, pointer: null, pendingTabs: 0, pendingSpaces: new Map(), spaceGenerations: new Map(), ownerGenerations: new Map() };
      this.objectiveRecords.set(objectiveId, op);
    }
    return op;
  }

  // ---------- 스페이스 ----------

  private space(op: ObjectiveBrowser, spaceId: string): Space {
    let space = op.spaces.get(spaceId);
    if (!space) {
      space = { id: spaceId, viewport: { ...BROWSER_DEFAULT_VIEWPORT, scale: op.pane?.scale ?? 1, preset: "responsive", setBy: null, colorScheme: null, reducedMotion: null }, viewportFollowsPane: true, remoteFit: null, agentSession: null, control: "agent", controlScope: null, controlTabId: null, controlBy: null, attention: null, pointer: null, pointersByTab: new Map(), activeActions: new Map(), handoffReschedulers: new Set(), controlWaiters: new Set(), controlLockListeners: new Set() };
      if (op.pane) space.viewport = { ...space.viewport, width: op.pane.width, height: op.pane.height };
      op.spaces.set(spaceId, space);
    }
    return space;
  }

  /** 탭이 속한 스페이스 — 뷰포트·에뮬레이션은 이것을 따른다. */
  private spaceOfTab(op: ObjectiveBrowser, tab: Tab): Space { return this.space(op, tab.spaceId); }

  /** 표시 탭의 스페이스 — 스페이스를 주지 않은 사람의 뷰포트 변경과 상태의 뷰포트가 이것을 쓴다. 표시 탭이 없으면 null 이다. */
  private activeSpace(op: ObjectiveBrowser): Space | null {
    const active = op.activeTabId ? op.tabs.get(op.activeTabId) : null;
    return active ? this.space(op, active.spaceId) : null;
  }

  /** 열 수 있는 스페이스인가 — 디폴트이거나 지금 있는 사령관의 스페이스다. 사령관 목록을 모르면 사령관 모양의 id 를 받는다. */
  private admitSpace(spaceId: string): void {
    if (spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID) return;
    const commodoreId = commodoreOfBrowserSpace(spaceId);
    if (commodoreId && (this.deps.commodores?.().includes(commodoreId) ?? true)) return;
    throw new BrowserPolicyError("browser_space_not_found", "That space does not exist. Check tabs_context(all:true).", { spaceId });
  }

  /**
   * 신뢰할 수 있는 호스트의 실제 제독 연결이 기본 스페이스의 사람 생성 탭과 협업할 수 있는가.
   * 다른 스페이스나 다른 세션이 연 탭은 포함하지 않으며, 문자열 추측이 아닌 호스트 전파 플래그로만 판정한다.
   */
  private canCollaborateDefaultUserTab(tab: Tab, caller: BrowserCaller): boolean {
    return caller.defaultSpaceUserTabCollaboration === true
      && caller.spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID
      && tab.spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID
      && this.isUserOpenedTab(tab);
  }

  /**
   * 그 호출자가 이 탭에 쓸 수 있는가. 같은 스페이스의 탭만 되고, 디폴트 스페이스에서는 자기 묶음이 연 탭과
   * 신뢰된 제독 연결이 협업하는 사람 생성 탭만 된다 — 다른 세션의 탭은 계속 분리한다. 사령관 스페이스는 그 팀의 공용이라 사람이 거기서 연 탭도 쓴다.
   */
  private writable(tab: Tab, caller: BrowserCaller): boolean {
    if (tab.spaceId !== caller.spaceId) return false;
    if (tab.spaceId !== DESKTOP_BROWSER_DEFAULT_SPACE_ID) return true;
    return tab.ownerId === caller.ownerId || this.canCollaborateDefaultUserTab(tab, caller);
  }

  /** 참가자의 스페이스와 묶음을 적어 둔다 — 턴 종료·중단·회수가 이것으로 대상을 찾는다. */
  private bindParticipant(op: ObjectiveBrowser, caller: BrowserCaller): void {
    op.participantSpaces.set(caller.participantId, caller.spaceId);
    op.participantOwners.set(caller.participantId, caller.ownerId);
  }

  /** 명시적 탭 순서대로. 순서에 없는 탭(다른 경로가 등록했을 수 있는 탭)은 뒤에 붙여 잃지 않는다. */
  private orderedTabs(op: ObjectiveBrowser): Tab[] {
    const seen = new Set<string>();
    const out: Tab[] = [];
    for (const id of op.tabOrder) { const tab = op.tabs.get(id); if (tab && !seen.has(id)) { out.push(tab); seen.add(id); } }
    for (const tab of op.tabs.values()) if (!seen.has(tab.id)) out.push(tab);
    return out;
  }

  private spaceTabs(op: ObjectiveBrowser, spaceId: string): Tab[] { return this.orderedTabs(op).filter((tab) => tab.spaceId === spaceId); }

  /** 탭의 삽입 관계 사슬을 따라 올라가 `ancestorId` 에 닿는가 — 크롬의 전이 자손 판정과 같다. */
  private openedByChain(op: ObjectiveBrowser, tab: Tab, ancestorId: string): boolean {
    const seen = new Set<string>([tab.id]);
    let opener = tab.orderOpener;
    while (opener !== undefined && !seen.has(opener)) {
      if (opener === ancestorId) return true;
      seen.add(opener);
      opener = op.tabs.get(opener)?.orderOpener;
    }
    return false;
  }

  /** 새 탭을 탭 순서에 등록한다 — 스페이스 순서의 `index` 자리(그 자리 탭 앞)에 넣는다. `index` 가 끝이면 그 스페이스 끝이다. */
  private registerTab(op: ObjectiveBrowser, tab: Tab, index: number): void {
    const space = this.spaceTabs(op, tab.spaceId);
    let at: number;
    if (space.length === 0) at = op.tabOrder.length;
    else if (index >= space.length) at = op.tabOrder.indexOf(space[space.length - 1]!.id) + 1;
    else at = op.tabOrder.indexOf(space[Math.max(0, index)]!.id);
    if (at < 0) at = op.tabOrder.length;
    op.tabOrder.splice(at, 0, tab.id);
    op.tabs.set(tab.id, tab);
  }

  /** 탭을 순서와 저장소에서 뺀다. 그 탭을 삽입 opener 로 둔 탭은 닫힌 탭의 관계를 이어받는다 — 크롬과 같다. */
  private removeTab(op: ObjectiveBrowser, tab: Tab): void {
    this.cancelPresenceMaskProbe(tab);
    this.invalidatePresenceTab(tab.id, tab.documentGeneration);
    for (const other of this.spaceTabs(op, tab.spaceId)) {
      if (other.orderOpener !== tab.id) continue;
      if (tab.orderOpener !== undefined) other.orderOpener = tab.orderOpener; else delete other.orderOpener;
    }
    op.tabs.delete(tab.id);
    const at = op.tabOrder.indexOf(tab.id);
    if (at >= 0) op.tabOrder.splice(at, 1);
  }

  /** 그 스페이스의 삽입 관계를 모두 지운다 — 크롬의 `ForgetAllOpeners()`(창 범위)에 해당한다. */
  private forgetOrderOpeners(op: ObjectiveBrowser, spaceId: string): void {
    for (const tab of this.spaceTabs(op, spaceId)) delete tab.orderOpener;
  }

  /**
   * 사람이 표시 탭을 바꿀 때 크롬의 잊힘 조건을 그대로 쓴다 — 이전 탭과 새 탭의 삽입 opener 가 다르고 서로
   * 부모·자식이 아니면 그 스페이스의 관계를 모두 지운다. 형제·부모·자식 사이 이동은 유지한다.
   */
  private forgetOpenersOnTabSwitch(op: ObjectiveBrowser, previous: Tab, next: Tab): void {
    if (previous.spaceId !== next.spaceId) return;
    const nextOpener = next.orderOpener;
    const previousOpener = previous.orderOpener;
    if (nextOpener === previousOpener) return;
    if (nextOpener === previous.id || previousOpener === next.id) return;
    this.forgetOrderOpeners(op, next.spaceId);
  }

  /**
   * 팝업이 들어갈 스페이스 순서상의 자리와 삽입 관계. opener 가 이 스페이스에 없거나 사라졌으면 끝에 넣는다.
   * 앞으로 여는 열기는 opener 바로 오른쪽, 백그라운드 열기는 opener 다음으로 이어지는 전이 자손 뒤다.
   */
  private popupOrderTarget(op: ObjectiveBrowser, opener: Tab, background: boolean): { index: number; openerId: string | null } {
    const space = this.spaceTabs(op, opener.spaceId);
    if (op.tabs.get(opener.id) !== opener) return { index: space.length, openerId: null };
    const at = space.findIndex((tab) => tab.id === opener.id);
    if (at < 0) return { index: space.length, openerId: null };
    if (!background) return { index: at + 1, openerId: opener.id };
    let last = at;
    for (let index = at + 1; index < space.length; index += 1) {
      if (!this.openedByChain(op, space[index]!, opener.id)) break;
      last = index;
    }
    return { index: last + 1, openerId: opener.id };
  }

  /** 스페이스가 비고 에이전트도 쓰지 않으면 거둔다 — 뷰포트 설정도 함께 사라진다(다음에 새로 연다). */
  private pruneSpace(op: ObjectiveBrowser, spaceId: string): void {
    const space = op.spaces.get(spaceId);
    if (!space || space.agentSession || this.spaceTabs(op, spaceId).length > 0) return;
    if (space.remoteFit) clearTimeout(space.remoteFit.timer);
    op.spaces.delete(spaceId);
  }

  private isUserOpenedTab(tab: Tab): boolean {
    return tab.ownerId === null && (tab.createdByParticipantId === null || tab.createdByParticipantId === undefined);
  }

  private isOwnedByParticipant(tab: Tab, caller: BrowserCaller): boolean {
    if (this.isUserOpenedTab(tab)) return false;
    if (tab.createdByParticipantId) return tab.createdByParticipantId === caller.participantId;
    return tab.ownerId !== null && tab.ownerId === caller.ownerId;
  }

  /**
   * A1: 탭의 소유/점유 상태를 계산한다 — 활성 호출 중 참가자, 현재 작업 탭(`currentTabs`) 보유자, 생성 참가자를 종합한다.
   * 사람이 연 탭은 선택(`currentTabs`)이나 일시 활성 호출과 무관하게 `ownerParticipantId`를 에이전트로 바꾸지 않는다.
   */
  private tabOccupancy(op: ObjectiveBrowser, tab: Tab): {
    ownerParticipantId: string | null;
    activeParticipantId: string | null;
    busy: boolean;
    busyParticipantIds: Set<string>;
    currentHolderIds: string[];
  } {
    const space = op.spaces.get(tab.spaceId);
    const activityOf = (pid: string) => space?.agentSession?.participants.get(pid);
    const busyParticipantIds = new Set<string>();
    if (tab.activeParticipantId && activityOf(tab.activeParticipantId)?.action !== "tabs_context") {
      busyParticipantIds.add(tab.activeParticipantId);
    }
    if (space?.agentSession) {
      for (const [pid, activity] of space.agentSession.participants) {
        if (activity?.action !== null && activity?.action !== undefined && activity.action !== "tabs_context" && (activity.target ?? op.currentTabs.get(pid)) === tab.id) {
          busyParticipantIds.add(pid);
        }
      }
    }
    const currentHolderIds: string[] = [];
    for (const [pid, tid] of op.currentTabs) {
      if (tid === tab.id) currentHolderIds.push(pid);
    }
    const activeParticipantId = (tab.activeParticipantId && activityOf(tab.activeParticipantId)?.action !== "tabs_context" ? tab.activeParticipantId : null) ?? [...busyParticipantIds][0] ?? null;
    const ownerParticipantId = this.isUserOpenedTab(tab)
      ? null
      : (tab.createdByParticipantId ?? activeParticipantId ?? currentHolderIds[0] ?? null);
    return {
      ownerParticipantId,
      activeParticipantId,
      busy: busyParticipantIds.size > 0,
      busyParticipantIds,
      currentHolderIds,
    };
  }

  private participantDisplayName(participantId: string): string {
    return this.resolveActorLabel(participantId) || participantId;
  }

  /** A1: 호출자 이외의 참가자가 이 탭을 활성 점유·작업 탭 보유·생성 소유 중이면 그 소유자 정보를 돌려준다. */
  private otherTabOwner(op: ObjectiveBrowser, tab: Tab, caller: BrowserCaller): {
    participantId: string;
    owner: string;
    activeActor?: string;
    busy: boolean;
  } | null {
    const occ = this.tabOccupancy(op, tab);
    const activeOther = [...occ.busyParticipantIds].find((pid) => pid !== caller.participantId);
    if (activeOther) {
      const owner = this.participantDisplayName(activeOther);
      return { participantId: activeOther, owner, activeActor: tab.activeActor || owner, busy: true };
    }
    // 원래 생성·소유 참가자는 다른 참가자의 유휴 tabs_select 때문에 자기 탭에서 잠기지 않는다.
    if (tab.createdByParticipantId === caller.participantId) return null;
    if (!this.isUserOpenedTab(tab)) {
      const holderOther = occ.currentHolderIds.find((pid) => pid !== caller.participantId);
      if (holderOther) {
        const owner = this.participantDisplayName(holderOther);
        const activeActor = tab.activeActor || (occ.activeParticipantId ? this.participantDisplayName(occ.activeParticipantId) : undefined);
        return { participantId: holderOther, owner, ...(activeActor ? { activeActor } : {}), busy: occ.busy };
      }
    }
    if (tab.createdByParticipantId && tab.createdByParticipantId !== caller.participantId) {
      const owner = this.participantDisplayName(tab.createdByParticipantId);
      const activeActor = tab.activeActor || (occ.activeParticipantId ? this.participantDisplayName(occ.activeParticipantId) : undefined);
      return { participantId: tab.createdByParticipantId, owner, ...(activeActor ? { activeActor } : {}), busy: occ.busy };
    }
    return null;
  }

  /** A1: 다른 참가자가 소유·점유 중인 탭에 대한 쓰기/닫기/리사이즈를 기본 거부한다. */
  private assertNotOwnedByOther(op: ObjectiveBrowser, tab: Tab, caller: BrowserCaller, action: "write" | "close" | "resize", force = false): void {
    if (force) return;
    const other = this.otherTabOwner(op, tab, caller);
    if (!other) return;
    const verb = action === "close" ? "closed" : action === "resize" ? "resized" : "modified";
    const guidance = action === "close" || action === "resize"
      ? "Use your own tab or pass force: true to override."
      : "Use your own tab (or open a new tab with navigate/tabs_create) instead of modifying another participant's tab.";
    throw new BrowserPolicyError(
      "tab_owned_by_other",
      `Tab ${tab.id} is currently owned by ${other.owner}${other.busy ? " (active call in progress)" : ""} and cannot be ${verb} by you. ${guidance}`,
      {
        tabId: tab.id,
        spaceId: tab.spaceId,
        owner: other.owner,
        ownerParticipantId: other.participantId,
        ...(other.activeActor ? { activeActor: other.activeActor } : {}),
        ...(other.busy ? { busy: true } : {}),
      },
    );
  }

  /**
   * 에이전트 호출의 대상 탭을 정한다. tabId 를 주면 그 탭(다른 스페이스면 읽기만), 없으면 그 참가자의 작업 탭이다.
   * 사람이 띄운 탭은 결코 기본 대상이 되지 않는다.
   */
  agentTab(objectiveId: string, caller: BrowserCaller, tabId: string | null | undefined, access: "read" | "write"): string {
    const op = this.objectiveRecord(objectiveId);
    if (tabId) {
      const tab = op.tabs.get(tabId);
      if (!tab) throw new BrowserPolicyError("browser_tab_not_found", `Tab ${tabId} is not open. Check tabs_context.`, { tabId });
      if (access === "write" && !this.writable(tab, caller)) {
        if (tab.spaceId === caller.spaceId) throw new BrowserPolicyError("browser_space_read_only", `Tab ${tabId} was opened by ${tab.ownerId === null ? "the person" : "another session"} in the default space and is read-only to you.`, { tabId, spaceId: tab.spaceId });
        const label = this.deps.spaceLabel?.(objectiveId, tab.spaceId) || tab.spaceId;
        throw new BrowserPolicyError("browser_space_read_only", `Tab ${tabId} is in the ${label} space and is read-only to you.`, { tabId, spaceId: tab.spaceId });
      }
      if (access === "write") this.assertNotOwnedByOther(op, tab, caller, "write");
      return tab.id;
    }
    const current = this.currentTab(op, caller.participantId);
    if (!current) throw new BrowserPolicyError("browser_tab_not_found", "You have no current tab. Open one with navigate, or pass a tabId from tabs_context.", { tabId: null });
    if (access === "write") {
      const tab = op.tabs.get(current);
      if (tab) this.assertNotOwnedByOther(op, tab, caller, "write");
    }
    return current;
  }

  private currentTab(op: ObjectiveBrowser, participantId: string): string | null {
    const id = op.currentTabs.get(participantId);
    if (id && op.tabs.has(id)) return id;
    if (id) op.currentTabs.delete(participantId);
    return null;
  }

  /** 그 참가자의 작업 탭을 바꾼다. 쓸 수 있는 탭만 된다. */
  setCurrentTab(objectiveId: string, caller: BrowserCaller, tabId: string): void {
    const op = this.objectiveRecord(objectiveId);
    this.assertOwnTab(objectiveId, caller, tabId);
    op.currentTabs.set(caller.participantId, tabId);
    this.bindParticipant(op, caller);
    const space = op.spaces.get(caller.spaceId);
    const activity = space?.agentSession?.participants.get(caller.participantId);
    if (activity && !space?.activeActions.has(caller.participantId)) {
      activity.target = tabId;
    }
    if (!space?.activeActions.has(caller.participantId)) {
      this.clearParticipantTabBadges(op, caller.participantId, tabId);
    }
    this.emitState(op);
  }

  /** 그 호출자가 닫거나 작업 탭으로 삼을 수 있는 탭인지 확인한다 — 아니면 거절한다. */
  assertOwnTab(objectiveId: string, caller: BrowserCaller, tabId: string, options?: { checkOwnership?: boolean; force?: boolean; action?: "write" | "close" | "resize" }): void {
    const op = this.objectiveRecord(objectiveId);
    const tab = op.tabs.get(tabId);
    if (!tab) throw new BrowserPolicyError("browser_tab_not_found", `Tab ${tabId} is not open. Check tabs_context.`, { tabId });
    if (!this.writable(tab, caller)) throw new BrowserPolicyError("browser_space_foreign", "Only tabs you can write to can be your current tab or be closed by you.", { tabId, spaceId: tab.spaceId });
    if (options?.checkOwnership) this.assertNotOwnedByOther(op, tab, caller, options.action ?? "close", options.force === true);
  }

  /** A1: 스페이스 일괄 `resize_window`가 같은 스페이스의 다른 참가자 탭에 전파되지 않도록 가드한다. */
  assertSpaceResizeAllowed(objectiveId: string, caller: BrowserCaller, options?: { force?: boolean }): void {
    if (options?.force === true) return;
    const op = this.objectiveRecord(objectiveId);
    const blocked: { tab: Tab; other: NonNullable<ReturnType<BrowserService["otherTabOwner"]>> }[] = [];
    for (const tab of this.spaceTabs(op, caller.spaceId)) {
      const other = this.otherTabOwner(op, tab, caller);
      if (other) blocked.push({ tab, other });
    }
    if (blocked.length === 0) return;
    const first = blocked[0]!;
    throw new BrowserPolicyError(
      "tab_owned_by_other",
      `Cannot resize the entire space because tab ${first.tab.id} is owned by ${first.other.owner}. Pass an explicit tabId to resize only your tab, or pass force: true to resize the whole space.`,
      {
        tabId: first.tab.id,
        spaceId: caller.spaceId,
        owner: first.other.owner,
        ownerParticipantId: first.other.participantId,
        ...(first.other.activeActor ? { activeActor: first.other.activeActor } : {}),
        ...(first.other.busy ? { busy: true } : {}),
        otherTabIds: blocked.map((entry) => entry.tab.id),
      },
    );
  }

  /** 그 참가자의 작업 탭(없으면 null). */
  currentTabOf(objectiveId: string, participantId: string): string | null {
    const op = this.objectiveRecords.get(objectiveId);
    return op ? this.currentTab(op, participantId) : null;
  }

  /**
   * 표시 탭과 작업 탭의 관계를 판정한다 — 작업 탭은 호출자와 같은 과제(ownerId)·스페이스(또는 제독의 기본 스페이스 사람 협업 탭)여야 하고,
   * 표시 탭은 사령관 스페이스에서는 같은 스페이스 내 타 목표 탭도 `different`로 판정한다(디폴트 스페이스·타 스페이스는 `unknown`, 제독 협업 탭 제외).
   */
  tabRelation(objectiveId: string, caller: BrowserCaller, tabId?: string | null): "same" | "different" | "unknown" {
    if (!caller.ownerId) return "unknown";
    const op = this.objectiveRecords.get(objectiveId);
    if (!op || !op.activeTabId) return "unknown";
    const active = op.tabs.get(op.activeTabId);
    if (!active || active.spaceId !== caller.spaceId) return "unknown";
    if (caller.spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID && active.ownerId !== caller.ownerId && !this.canCollaborateDefaultUserTab(active, caller)) return "unknown";
    const workingId = typeof tabId === "string" && tabId.length > 0 ? tabId : op.currentTabs.get(caller.participantId) ?? null;
    if (!workingId) return "unknown";
    const working = op.tabs.get(workingId);
    if (!working || working.spaceId !== caller.spaceId || (working.ownerId !== caller.ownerId && !this.canCollaborateDefaultUserTab(working, caller))) return "unknown";
    return active.id === working.id ? "same" : "different";
  }

  /** 공개 탭 id 에 대응하는 엔진 뷰 id(`targetId`). 없거나 닫힌 탭이면 null. */
  viewIdOfTab(objectiveId: string, tabId: string): string | null {
    return this.objectiveRecords.get(objectiveId)?.tabs.get(tabId)?.targetId ?? null;
  }

  /** 엔진 뷰 id(`targetId`) 에 대응하는 공개 탭 id. 없거나 닫힌 뷰면 null. */
  tabIdOfView(objectiveId: string, viewId: string): string | null {
    const tabs = this.objectiveRecords.get(objectiveId)?.tabs;
    if (!tabs) return null;
    for (const tab of tabs.values()) {
      if (tab.targetId === viewId) return tab.id;
    }
    return null;
  }

  /**
   * 에이전트가 보는 탭 목록 — 자기 스페이스에서 쓸 수 있는 탭, 또는 `all` 이면 모든 스페이스. 디폴트 스페이스의 일반 호출자에게
   * `tabs` 는 자기 묶음이 연 탭뿐이고(제독 협업 연결은 사람이 연 탭도 포함), 같은 스페이스의 나머지는 `all` 목록에 읽기 전용으로 보인다.
   * 사람이 제어 중인 스페이스는 콘솔과 같은 제어 범위·쓰기 제한만 싣고 요청 문구·카운트다운은 복제하지 않는다.
   */
  agentTabs(objectiveId: string, caller: BrowserCaller, all: boolean): {
    space: { id: string; label: string };
    currentTabId: string | null;
    userControl?: AgentUserControlState;
    tabs: {
      tabId: string;
      displayNumber: number;
      alias?: string;
      url: string;
      title: string;
      current?: true;
      displayed?: true;
      writesBlocked?: true;
      dialog?: BrowserPageDialog;
      owner?: string;
      ownedByYou?: true;
      activeActor?: string;
      busy?: true;
      viewportOverride?: { width: number; height: number; preset: ViewportPreset; colorScheme?: "light" | "dark" | null; reducedMotion?: BrowserReducedMotion | null; touch?: boolean };
    }[];
    viewport: { width: number; height: number; preset: ViewportPreset };
    spaces?: { id: string; label: string; yours: boolean; userControl?: AgentUserControlState; tabs: { tabId: string; displayNumber?: number; alias?: string; url: string; title: string; displayed?: true; readOnly?: true; writesBlocked?: true }[] }[];
  } {
    const op = this.objectiveRecord(objectiveId);
    const current = this.currentTab(op, caller.participantId);
    const label = (spaceId: string) => this.deps.spaceLabel?.(objectiveId, spaceId) ?? "";
    const own = this.space(op, caller.spaceId);
    const ownControl = this.activeUserControl(own);
    const currentTab = current ? op.tabs.get(current) ?? null : null;
    const reportedViewport = this.reportedSpaceViewport(op, own, currentTab);
    const isTabWriteBlocked = (control: AgentUserControlState | null, tabId: string) =>
      Boolean(control && (control.scope === "space" || control.tabId === tabId));
    const tabLabel = (tab: Tab) => ({
      displayNumber: tab.displayNumber,
      ...(tab.alias ? { alias: tab.alias } : {}),
    });
    const row = (tab: Tab) => {
      const occ = this.tabOccupancy(op, tab);
      const isUserTab = this.isUserOpenedTab(tab);
      const owner = isUserTab
        ? "user"
        : occ.ownerParticipantId
          ? this.participantDisplayName(occ.ownerParticipantId)
          : tab.ownerId
            ? this.participantDisplayName(tab.ownerId)
            : undefined;
      const ownedByYou = this.isOwnedByParticipant(tab, caller);
      const activeActor = tab.activeActor || (occ.activeParticipantId ? this.participantDisplayName(occ.activeParticipantId) : undefined);
      const hasViewportOverride = tab.viewport !== undefined || tab.colorScheme !== undefined || tab.reducedMotion !== undefined || tab.touch !== undefined;
      const viewportOverride = hasViewportOverride
        ? (() => {
            const effective = this.viewportFor(op, tab);
            return {
              width: effective.width,
              height: effective.height,
              preset: effective.preset,
              ...(tab.colorScheme !== undefined ? { colorScheme: tab.colorScheme } : {}),
              ...(tab.reducedMotion !== undefined ? { reducedMotion: tab.reducedMotion } : {}),
              ...(tab.touch !== undefined ? { touch: tab.touch } : {}),
            };
          })()
        : undefined;
      return {
        tabId: tab.id,
        ...tabLabel(tab),
        url: tab.url,
        title: tab.title,
        ...(tab.id === current ? { current: true as const } : {}),
        ...(tab.id === op.activeTabId ? { displayed: true as const } : {}),
        ...(isTabWriteBlocked(ownControl, tab.id) ? { writesBlocked: true as const } : {}),
        ...this.dialogOf(tab),
        ...(owner ? { owner } : {}),
        ...(ownedByYou ? { ownedByYou: true as const } : {}),
        ...(activeActor ? { activeActor } : {}),
        ...(occ.busy ? { busy: true as const } : {}),
        ...(viewportOverride ? { viewportOverride } : {}),
      };
    };
    const result = {
      space: { id: caller.spaceId, label: label(caller.spaceId) },
      currentTabId: current,
      ...(ownControl ? { userControl: ownControl } : {}),
      tabs: this.spaceTabs(op, caller.spaceId).filter((tab) => this.writable(tab, caller)).map(row),
      viewport: reportedViewport,
    };
    if (!all) return result;
    const ids = [...new Set([caller.spaceId, ...[...op.tabs.values()].map((tab) => tab.spaceId)])];
    return {
      ...result,
      spaces: ids.map((id) => {
        const spaceControl = this.activeUserControl(op.spaces.get(id));
        return {
          id,
          label: label(id),
          yours: id === caller.spaceId,
          ...(spaceControl ? { userControl: spaceControl } : {}),
          tabs: this.spaceTabs(op, id).map((tab) => ({
            tabId: tab.id,
            ...(id === caller.spaceId ? tabLabel(tab) : {}),
            url: tab.url,
            title: tab.title,
            ...(tab.id === op.activeTabId ? { displayed: true as const } : {}),
            ...(id === caller.spaceId && !this.writable(tab, caller) ? { readOnly: true as const } : {}),
            ...(isTabWriteBlocked(spaceControl, tab.id) ? { writesBlocked: true as const } : {}),
          })),
        };
      }),
    };
  }

  /**
   * 표시 탭을 내린다 — 셸이 탭 없는 스페이스를 띄울 때. 탭은 그대로 남고 화면에서만 물러난다.
   */
  deselectTab(objectiveId: string): void {
    const op = this.objectiveRecord(objectiveId);
    op.userSelectionGeneration += 1;
    if (op.activeTabId === null) return;
    op.activeTabId = null;
    this.deps.desktop.deactivate(op.objectiveId);
    this.emitState(op);
  }

  /** 에이전트가 브라우저를 쓰는 중인 묶음들 — 사용 표식(objective-use)이 Objective 를 가려 읽는다. */
  drivingOwners(): string[] {
    const out = new Set<string>();
    for (const op of this.objectiveRecords.values()) for (const space of op.spaces.values()) for (const participant of space.agentSession?.participants.keys() ?? []) {
      const owner = op.participantOwners.get(participant);
      if (owner) out.add(owner);
    }
    return [...out];
  }

  /** 카드 목록과 JPEG 읽기에 같은 경계를 쓴다. 다른 스페이스의 읽기 전용 탭·독립 세션·일반 사람 인수는 제외하고, 활성 handoff 대기는 유지한다. */
  private chatTarget(op: ObjectiveBrowser, space: Space, participantId: string) {
    const commodoreId = commodoreOfBrowserSpace(space.id);
    const activity = space.agentSession?.participants.get(participantId);
    const ownerId = op.participantOwners.get(participantId);
    if (!commodoreId || !activity || !ownerId || op.participantSpaces.get(participantId) !== space.id) return null;
    if (ownerId !== space.id && this.deps.objectiveCommodore?.(ownerId) !== commodoreId) return null;
    const handoffPending = space.control === "user" && space.attention !== null;
    if (space.control !== "agent" && !handoffPending) return null;
    if (handoffPending) {
      if (space.handoffResult?.requester && space.handoffResult.requester !== participantId) return null;
      const tabId = space.attention!.tabId ?? activity.target ?? op.currentTabs.get(participantId);
      const tab = tabId ? op.tabs.get(tabId) : undefined;
      return tab?.spaceId === space.id
        ? { tab, ownerId, action: "handoff" as string | null, handoffExpiresAt: space.attention!.expiresAt ?? null, handoffReason: space.attention!.reason }
        : null;
    }
    const tabId = activity.target ?? op.currentTabs.get(participantId);
    const tab = tabId ? op.tabs.get(tabId) : undefined;
    return tab?.spaceId === space.id ? { tab, ownerId, action: activity.action } : null;
  }

  chatPreviews(): BrowserChatPreview[] {
    const previews: BrowserChatPreview[] = [];
    for (const op of this.objectiveRecords.values()) for (const space of op.spaces.values()) {
      for (const participantId of space.agentSession?.participants.keys() ?? []) {
        const target = this.chatTarget(op, space, participantId);
        if (!target) continue;
        const { tab, ownerId, action } = target;
        let url = "";
        try {
          const address = new URL(tab.url);
          url = address.protocol === "http:" || address.protocol === "https:" ? `${address.origin}${address.pathname}` : address.protocol === "about:" ? tab.url : address.protocol;
        } catch { /* 탐색 중 확정되지 않은 주소는 비운다. */ }
        previews.push({
          ownerId,
          participantId,
          actorLabel: this.resolveActorLabel(participantId),
          spaceId: space.id,
          tabId: tab.id,
          title: tab.title,
          url,
          action,
          ...(target.handoffExpiresAt !== undefined ? { handoffExpiresAt: target.handoffExpiresAt } : {}),
          ...(target.handoffReason !== undefined ? { handoffReason: target.handoffReason } : {}),
        });
      }
    }
    return previews;
  }

  /** 참가자를 기억에서 지운다 — 작업 탭·스페이스·묶음. */
  private dropParticipant(op: ObjectiveBrowser, participantId: string): void {
    op.currentTabs.delete(participantId);
    op.participantSpaces.delete(participantId);
    op.participantOwners.delete(participantId);
  }

  /** 스페이스 하나를 통째로 거둔다 — 그 사령관이 지워질 때. 같은 브라우저의 다른 스페이스는 그대로다. */
  async closeSpace(spaceId: string): Promise<void> {
    this.cancelRecordings((entry) => entry.spaceId === spaceId);
    for (const op of [...this.objectiveRecords.values()]) {
      if (!op.spaces.has(spaceId) && !this.spaceTabs(op, spaceId).length && !op.pendingSpaces.has(spaceId)) continue;
      op.spaceGenerations.set(spaceId, (op.spaceGenerations.get(spaceId) ?? 0) + 1);
      for (const [call, participant] of [...op.callParticipants]) if (op.participantSpaces.get(participant) === spaceId) { call.abort(); op.agentCalls.delete(call); op.callParticipants.delete(call); }
      for (const tab of this.spaceTabs(op, spaceId)) await this.closeTab(op.objectiveId, tab.id).catch(() => undefined);
      const space = op.spaces.get(spaceId);
      if (space?.agentSession) { if (space.agentSession.idle) clearTimeout(space.agentSession.idle); space.agentSession = null; }
      if (space?.remoteFit) clearTimeout(space.remoteFit.timer);
      for (const [participant, id] of [...op.participantSpaces]) if (id === spaceId) this.dropParticipant(op, participant);
      op.spaces.delete(spaceId);
      this.emitState(op);
    }
  }

  /**
   * 묶음 하나를 거둔다 — 그 Objective 가 보관되거나 지워질 때, 사령관에 묶이지 않은 세션이 끝날 때. 그 묶음이 연 탭만 닫고
   * 그 묶음 참가자의 호출만 끊는다. 같은 스페이스를 쓰는 사령관과 다른 Objective 의 탭·호출은 그대로다.
   */
  async closeOwner(ownerId: string): Promise<void> {
    this.cancelRecordings((entry) => entry.ownerId === ownerId);
    for (const op of [...this.objectiveRecords.values()]) {
      const participants = new Set([...op.participantOwners].filter(([, owner]) => owner === ownerId).map(([participant]) => participant));
      const tabs = [...op.tabs.values()].filter((tab) => tab.ownerId === ownerId);
      if (participants.size === 0 && tabs.length === 0 && op.pendingTabs === 0) continue;
      op.ownerGenerations.set(ownerId, (op.ownerGenerations.get(ownerId) ?? 0) + 1);
      for (const [call, participant] of [...op.callParticipants]) if (participants.has(participant)) { call.abort(); op.agentCalls.delete(call); op.callParticipants.delete(call); }
      for (const tab of tabs) await this.closeTab(op.objectiveId, tab.id).catch(() => undefined);
      for (const participant of participants) {
        const space = op.spaces.get(op.participantSpaces.get(participant) ?? "");
        if (space?.agentSession) { space.agentSession.participants.delete(participant); if (space.agentSession.participants.size === 0) this.closeSpaceSession(op, space, "revoke"); }
        this.dropParticipant(op, participant);
      }
      this.emitState(op);
    }
  }

  private assertContextGeneration(op: ObjectiveBrowser, generation: number): void {
    if (op.resetGeneration !== generation) throw new BrowserPolicyError("browser_call_interrupted", "The tab creation was interrupted because its browser session was reset. Do not retry automatically.");
  }

  private context(op: ObjectiveBrowser): Promise<{ client: CdpClient; contextId: string }> {
    if (op.contextPending) return op.contextPending;
    const pending = this.createContext(op).finally(() => { if (op.contextPending === pending) op.contextPending = null; });
    op.contextPending = pending;
    return pending;
  }

  private async createContext(op: ObjectiveBrowser): Promise<{ client: CdpClient; contextId: string }> {
    const generation = op.resetGeneration;
    const client = await this.engineClient();
    this.assertContextGeneration(op, generation);
    if (!op.contextId) {
      const created = await client.send<{ browserContextId: string }>("Target.createBrowserContext", { disposeOnDetach: false, fleetProfile: op.profile });
      if (op.resetGeneration !== generation) {
        // 아직 op에 등록되지 않아 리셋이 거두지 못한 컨텍스트는 생성자가 자기 ID로 거둔다.
        try { await client.send("Target.disposeBrowserContext", { browserContextId: created.browserContextId }); } catch { /* 이미 사라졌다 */ }
        this.assertContextGeneration(op, generation);
      }
      op.contextId = created.browserContextId;
    }
    return { client, contextId: op.contextId };
  }

  /** 표면(칸·독립 창) 요청. 표면은 셸이 그리고 소유하며, Console 은 열림·모드·닫힘만 기억한다. */
  surface(objectiveId: string, action: "open" | "close" | "focus" | "mode", id?: string, mode?: "pane" | "window"): void {
    this.objectiveRecord(objectiveId);
    if (action === "open") { this.deps.desktop.openSurface(objectiveId, mode ?? "pane"); return; }
    const lease = this.deps.desktop.surfaceState();
    if (lease?.browserId !== objectiveId || lease.id !== id) return;
    if (action === "focus") this.deps.desktop.focusSurface(id);
    else if (action === "mode" && mode) this.deps.desktop.setSurfaceMode(id, mode);
    else if (action === "close") this.deps.desktop.closeSurface(id);
  }

  /** 로그인 공유 가능성만 알린다. 현재 열린 같은 사이트의 개수 외에 탭 주소·저장 상태는 내보내지 않는다. */
  /** 사람에게 넘긴 채 기다리는 스페이스의 까닭. 화면의 핸드오프 목록과 같은 조건이다. */
  handoffReason(spaceId: string): string | null {
    for (const op of this.objectiveRecords.values()) {
      const space = op.spaces.get(spaceId);
      if (space?.control === "user" && space.attention) return space.attention.reason;
    }
    return null;
  }

  private attentionFor(op: ObjectiveBrowser, attention?: DesktopBrowserAttention | null): DesktopBrowserAttention | null {
    if (!attention?.tabId || !isLoginHandoffAttention(attention)) return attention ?? null;
    const target = op.tabs.get(attention.tabId);
    if (!target) return attention;
    const siteOf = (url: string): string | null => {
      const parsed = parseUrl(url);
      if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) return null;
      const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
      return `${parsed.protocol}//${getDomain(host, { allowPrivateDomains: true }) ?? host}`;
    };
    const site = siteOf(target.url);
    if (site === null) return attention;
    let count = 0;
    for (const tab of op.tabs.values()) if (tab !== target && siteOf(tab.url) === site) count++;
    return { ...attention, sameSiteOtherTabCount: count };
  }

  /** 이 스페이스에서 에이전트가 현재 활성 대상으로 점유 중인 탭 id 집합(로컬 가드와 원격 입력 문이 함께 쓴다). */
  private spaceAgentTargetTabIds(
    op: ObjectiveBrowser,
    space: Space | undefined,
    activeActions?: readonly DesktopBrowserActiveAction[],
    activeCallParticipants?: ReadonlySet<string>,
  ): Set<string> {
    const targetTabIds = new Set<string>();
    if (!space?.agentSession) {
      for (const tabId of op.currentTabs.values()) targetTabIds.add(tabId);
      return targetTabIds;
    }
    const actions = activeActions ?? this.spaceActiveActionsList(op, space);
    let callParticipants = activeCallParticipants;
    if (!callParticipants) {
      const collected = new Set<string>();
      for (const p of op.callParticipants.values()) {
        if (op.participantSpaces.get(p) === space.id) collected.add(p);
      }
      callParticipants = collected;
    }
    if (actions.length > 0 || callParticipants.size > 0) {
      for (const entry of actions) targetTabIds.add(entry.tabId);
      for (const participantId of callParticipants) {
        if (space.activeActions.has(participantId)) continue;
        const candidate = space.agentSession.participants.get(participantId)?.target ?? op.currentTabs.get(participantId) ?? null;
        if (candidate) targetTabIds.add(candidate);
      }
    } else {
      // 작업 사이(실행 중 호출 없음): 마지막으로 활동한 참가자(`last`)의 실제 대상 탭만 활성 대상으로 유지해
      // 이전에 다른 탭을 열었던 유휴 참가자의 탭이 제어 테두리로 오인되지 않게 한다.
      const lastParticipant = space.agentSession.last;
      const lastActivity = space.agentSession.participants.get(lastParticipant);
      const candidate = lastActivity?.target ?? op.currentTabs.get(lastParticipant) ?? null;
      if (candidate) targetTabIds.add(candidate);
    }
    return targetTabIds;
  }

  /** 메시지 참조용 최소 정보. 브라우저·스페이스를 새로 만들지 않는다. */
  referenceTab(id: string): { spaceId: string; title: string; documentId?: string } | null {
    const tab = this.objectiveRecords.get(BROWSER_GLOBAL_ID)?.tabs.get(id);
    return tab ? {
      spaceId: tab.spaceId, title: tab.title === tab.url ? "" : tab.title,
      ...(!tab.loading && tab.documentId ? { documentId: tab.documentId } : {}),
    } : null;
  }

  /** 원격 협업 허브가 `tab:<tabId>:<pageEpoch>` 대상의 열람 가능 여부를 확인할 때 쓰는 인메모리 검증. */
  canViewPresenceTab(tabId: string, pageEpoch: number): boolean {
    if (!this.available() || !Number.isSafeInteger(pageEpoch) || pageEpoch < 0) return false;
    const op = this.objectiveRecords.get(BROWSER_GLOBAL_ID);
    if (!op) return false;
    const tab = op.tabs.get(tabId);
    if (tab === undefined || tab.documentGeneration !== pageEpoch) return false;
    if (this.effectivePresenceMask(op, tab).state === "unknown") {
      this.schedulePresenceMaskProbe(op, tab, { force: true });
    }
    return true;
  }

  private invalidatePresenceTab(tabId: string, pageEpoch: number): void {
    const target = formatPresenceTarget({ kind: "browser-tab", tabId, pageEpoch });
    if (target) this.deps.onPresenceTargetInvalidated?.(target);
  }

  private cancelPresenceMaskProbe(tab: Tab): void {
    if (tab.presenceMaskTimer !== undefined) {
      clearTimeout(tab.presenceMaskTimer);
      tab.presenceMaskTimer = undefined;
    }
    tab.presenceMaskProbeSeq += 1;
  }

  private resetPresenceMaskForEpoch(tab: Tab): void {
    tab.presenceMaskProbe = null;
    this.cancelPresenceMaskProbe(tab);
  }

  private advanceDocumentGeneration(tab: Tab, identified = !!tab.documentId): void {
    const previousEpoch = tab.documentGeneration;
    tab.documentGeneration += 1;
    // 주소만 바뀌는 단일 페이지 앱도 이전 화면을 새 화면의 출처로 쓰지 않는다.
    if (identified) tab.documentId = crypto.randomUUID();
    else delete tab.documentId;
    this.invalidatePresenceTab(tab.id, previousEpoch);
    this.resetPresenceMaskForEpoch(tab);
  }

  private hasRemotePromptForTab(tabId: string): boolean {
    if (this.remotePrompts.passwordPrompt?.tabId === tabId) return true;
    if (this.remotePrompts.selectPopup?.tabId === tabId) return true;
    if (this.remotePrompts.fileChooser?.tabId === tabId) return true;
    return this.remotePrompts.permissionPrompts.some((prompt) => prompt.tabId === tabId);
  }

  private isTabPresenceBlocked(op: ObjectiveBrowser, tab: Tab): boolean {
    if (tab.loading) return true;
    if (this.deps.desktop.viewDialog(tab.sessionId) !== null) return true;
    if (this.hasRemotePromptForTab(tab.id)) return true;
    if (isLoginHandoffAttention(op.spaces.get(tab.spaceId)?.attention)) return true;
    return isBlockedPresenceUrl(tab.url);
  }

  private effectivePresenceMask(op: ObjectiveBrowser, tab: Tab): DesktopBrowserPresenceMask {
    const pageEpoch = tab.documentGeneration;
    if (this.isTabPresenceBlocked(op, tab)) {
      return { pageEpoch, state: "blocked", regions: [] };
    }
    if (tab.presenceMaskProbe && tab.presenceMaskProbe.pageEpoch === pageEpoch) {
      return tab.presenceMaskProbe;
    }
    return { pageEpoch, state: "unknown", regions: [] };
  }

  private emitPresenceMaskIfChanged(op: ObjectiveBrowser, tab: Tab): void {
    if (op.tabs.get(tab.id) !== tab) return;
    const next = this.effectivePresenceMask(op, tab);
    if (samePresenceMask(tab.lastEmittedPresenceMask, next)) return;
    this.emitState(op);
  }

  private isPresenceProbeEligible(op: ObjectiveBrowser, tab: Tab): boolean {
    return (
      op.activeTabId === tab.id
      || (typeof this.deps.desktop?.isWatched === "function" && this.deps.desktop.isWatched(tab.sessionId))
    );
  }

  private schedulePresenceMaskProbe(
    op: ObjectiveBrowser,
    tab: Tab,
    options?: { readonly delayMs?: number; readonly resetTimer?: boolean; readonly force?: boolean },
  ): void {
    if (!this.client || op.tabs.get(tab.id) !== tab) return;
    if (!options?.force && !this.isPresenceProbeEligible(op, tab)) return;
    if (this.isTabPresenceBlocked(op, tab)) {
      this.cancelPresenceMaskProbe(tab);
      return;
    }
    if (tab.presenceMaskTimer !== undefined) {
      if (!options?.resetTimer) return;
      clearTimeout(tab.presenceMaskTimer);
      tab.presenceMaskTimer = undefined;
    }
    const delayMs = options?.delayMs ?? PRESENCE_MASK_DEBOUNCE_MS;
    const timer = setTimeout(() => {
      tab.presenceMaskTimer = undefined;
      void this.runPresenceMaskProbe(op, tab);
    }, delayMs);
    timer.unref?.();
    tab.presenceMaskTimer = timer;
  }

  private async runPresenceMaskProbe(op: ObjectiveBrowser, tab: Tab): Promise<void> {
    const client = this.client;
    if (!client || op.tabs.get(tab.id) !== tab) return;
    if (this.isTabPresenceBlocked(op, tab)) return;
    const probedEpoch = tab.documentGeneration;
    const probeSeq = ++tab.presenceMaskProbeSeq;
    const result = await probeBrowserPresenceMask(client, tab.sessionId, tab.frameId, probedEpoch);
    if (op.tabs.get(tab.id) !== tab) return;
    if (tab.documentGeneration !== probedEpoch || tab.presenceMaskProbeSeq !== probeSeq) return;
    tab.presenceMaskProbe = result;
    this.emitPresenceMaskIfChanged(op, tab);
  }

  state(objectiveId: string): BrowserObjectiveState {
    const op = this.objectiveRecord(objectiveId);
    const { available, reason, executionHost } = this.availability();
    const active = this.activeSpace(op);
    // 디폴트가 맨 앞, 그 뒤로 지금 있는 사령관들. 목록에 없는데 탭이 남은 스페이스(지워지는 중인 사령관)는 끝에 붙는다.
    const spaceIds = [...new Set([DESKTOP_BROWSER_DEFAULT_SPACE_ID, ...(this.deps.commodores?.() ?? []).map(commodoreBrowserSpaceId), ...[...op.tabs.values()].map((tab) => tab.spaceId), ...[...op.spaces.values()].filter((space) => space.agentSession || space.control === "user").map((space) => space.id)])];
    const avatarBySpace = this.deps.spaceAvatars?.(objectiveId, spaceIds) ?? null;
    const spaces: BrowserSpaceState[] = spaceIds.map((id) => {
      const space = op.spaces.get(id);
      const tabs = this.spaceTabs(op, id);
      const kind = browserSpaceKindOf(id);
      const avatar = kind === "commodore"
        ? sanitizeDesktopBrowserSpaceAvatar(avatarBySpace?.[id] ?? null, id)
        : null;
      const activeActions = this.spaceActiveActionsList(op, space);
      const activeCallParticipants = new Set<string>();
      for (const p of op.callParticipants.values()) if (op.participantSpaces.get(p) === id) activeCallParticipants.add(p);
      const activeOperators: DesktopBrowserSpaceOperator[] = [];
      if (space?.agentSession) {
        const participantIds = new Set<string>([...space.agentSession.participants.keys(), ...activeCallParticipants, ...space.activeActions.keys()]);
        for (const participantId of participantIds) {
          if (activeOperators.length >= 32) break;
          const liveAction = space.activeActions.get(participantId);
          const activity = space.agentSession.participants.get(participantId);
          const candidateTabId = liveAction?.tabId ?? activity?.target ?? op.currentTabs.get(participantId) ?? null;
          const tabId = candidateTabId && op.tabs.has(candidateTabId) ? candidateTabId : null;
          const actor = (liveAction?.actor || this.resolveActorLabel(participantId) || this.deps.spaceLabel?.(objectiveId, id) || participantId).slice(0, 256);
          const isActive = Boolean(liveAction || activity?.action || activeCallParticipants.has(participantId));
          activeOperators.push({ participantId, actor, tabId, active: isActive });
        }
      }
      const targetTabIds = this.spaceAgentTargetTabIds(op, space, activeActions, activeCallParticipants);
      const activeAction = this.primaryActiveAction(op, activeActions);
      const pointer = this.spacePointerFor(op, space, targetTabIds);
      return {
        id,
        kind,
        label: this.deps.spaceLabel?.(objectiveId, id) ?? "",
        ...(avatar ? { avatar } : {}),
        driving: space?.agentSession != null,
        agentTabIds: tabs.filter((tab) => targetTabIds.has(tab.id)).map((tab) => tab.id),
        viewportPreset: space?.viewport.preset ?? "responsive",
        control: space?.control ?? "agent",
        ...(() => {
          const userControl = this.activeUserControl(space);
          return userControl ? { controlScope: userControl.scope, controlTabId: userControl.tabId } : {};
        })(),
        attention: this.attentionFor(op, space?.attention),
        pointer,
        activeAction,
        ...(activeActions.length > 0 ? { activeActions } : {}),
        ...(activeOperators.length > 0 ? { activeOperators } : {}),
      };
    });
    const activeTab = op.activeTabId ? op.tabs.get(op.activeTabId) ?? null : null;
    const effectiveActiveViewport = activeTab ? this.viewportFor(op, activeTab) : active?.viewport ?? { ...BROWSER_DEFAULT_VIEWPORT, scale: op.pane?.scale ?? 1, preset: "responsive", setBy: null, colorScheme: null, reducedMotion: null };
    return {
      owner: { kind: "objectiveRecord", objectiveId },
      objectiveId,
      browserId: objectiveId,
      surface: this.deps.desktop.surfaceState(),
      spaces,
      profile: op.profile,
      defaultProfile: this.defaultProfile(),
      profileFollowsHome: this.followsHome,
      available,
      reason,
      executionHost,
      tabs: this.orderedTabs(op).map((tab) => this.tabState(op,tab)),
      activeTabId: op.activeTabId,
      viewport: effectiveActiveViewport,
      driving: [...op.spaces.values()].some((space) => space.agentSession !== null),
      consoleErrors: [...op.tabs.values()].reduce((sum, tab) => sum + tab.consoleErrors, 0),
      engine: this.engine,
      engineError: this.engineError,
    };
  }

  private chromeOf(op: ObjectiveBrowser, state: BrowserObjectiveState): DesktopBrowserChrome {
    return {
      browserId: state.browserId,
      spaces: state.spaces,
      // 크롬 문서는 `img-src data:` 만 연다 — 아이콘은 Console 이 받아 바꾼 data: URL 을 싣는다.
      tabs: state.tabs.map((tab) => ({ id: tab.id, displayNumber: tab.displayNumber, ...(tab.alias ? { alias: tab.alias } : {}), spaceId: tab.spaceId, url: tab.url, title: tab.title, favicon: op.tabs.get(tab.id)?.faviconData ?? null, loading: tab.loading, canGoBack: tab.canGoBack, canGoForward: tab.canGoForward, ...(tab.dialog ? { dialog: tab.dialog } : {}), ...(tab.viewport ? { viewport: tab.viewport } : {}), ...(tab.activeActor ? { activeActor: tab.activeActor } : {}), ...(tab.activeParticipantId ? { activeParticipantId: tab.activeParticipantId } : {}), ...(tab.pageEpoch !== undefined ? { pageEpoch: tab.pageEpoch } : {}), ...(tab.presenceMask ? { presenceMask: tab.presenceMask } : {}) })),
      activeTabId: state.activeTabId,
      viewport: {
        preset: state.viewport.preset,
        width: state.viewport.width,
        height: state.viewport.height,
        setBy: state.viewport.setBy,
        ...(state.viewport.displayScale ? { displayScale: state.viewport.displayScale } : {}),
      },
      driving: state.driving,
      profile: state.profile,
      defaultProfile: state.defaultProfile,
      ...(state.profileFollowsHome ? { profileFollowsHome: true as const } : {}),
      available: state.available,
      reason: state.reason,
    };
  }

  /**
   * 이 Console 을 관리하지 않는 Desktop 이 그릴 투영.
   * 제어권·부탁·포인터·대화상자·뒤로/앞으로는 크롬에 그대로 실린다 — 원격 조작 셸이 로컬과 같이 그리기 위해서다.
   * `remoteControl` 은 그 창이 원격 조작 자격일 때만 참이다. 없으면 옛 보기 전용 셸은 이 필드를 무시하고 보기만 한다.
   * select·권한·비밀번호 프롬프트는 비어 있어도 키를 남겨, 사라진 프롬프트가 다음 프레임에 지워지게 한다.
   */
  viewerSnapshot(objectiveId: string, options?: { readonly remoteControl?: boolean }): DesktopBrowserViewerSnapshot {
    const state = this.state(objectiveId);
    return {
      chrome: this.chromeOf(this.objectiveRecord(objectiveId), state),
      executionHost: state.executionHost,
      ...(options?.remoteControl ? { remoteControl: true } : {}),
      selectPopup: this.remotePrompts.selectPopup,
      permissionPrompts: this.remotePrompts.permissionPrompts,
      passwordPrompt: this.remotePrompts.passwordPrompt,
      fileChooser: this.remotePrompts.fileChooser,
    };
  }

  private publicTabIdOfView(viewOrTabId: string): string {
    for (const op of this.objectiveRecords.values()) {
      if (op.tabs.has(viewOrTabId)) return viewOrTabId;
      for (const tab of op.tabs.values()) if (tab.targetId === viewOrTabId) return tab.id;
    }
    return viewOrTabId;
  }

  /**
   * 관리 Desktop relay 가 올린 프롬프트. 키가 있는 항목만 바꾸고, 값이 같으면 상태를 다시 흘리지 않는다.
   * 실행 측 Desktop 은 viewId 를 실어 올리므로 원격 크롬과 맞도록 공개 tabId 로 옮긴다.
   */
  noteRemotePrompts(body: { readonly selectPopup?: RemoteBrowserSelectPopup | null; readonly permissionPrompts?: readonly RemoteBrowserPermissionPrompt[]; readonly passwordPrompt?: RemoteBrowserPasswordPrompt | null }): void {
    const next: { selectPopup: RemoteBrowserSelectPopup | null; permissionPrompts: readonly RemoteBrowserPermissionPrompt[]; passwordPrompt: RemoteBrowserPasswordPrompt | null; fileChooser: RemoteBrowserFileChooserPrompt | null } = { ...this.remotePrompts };
    let changed = false;
    if ("selectPopup" in body) {
      const raw = body.selectPopup ?? null;
      const selectPopup = raw ? { ...raw, tabId: this.publicTabIdOfView(raw.tabId) } : null;
      // selectPopup 이 null 로 왔더라도 서버의 CDP 선택 레지스트리가 연 활성 팝업이 있으면 지우지 않는다.
      if (selectPopup !== null || !this.remotePrompts.selectPopup?.id.startsWith("sel-")) {
        if (!sameProjection(next.selectPopup, selectPopup)) { next.selectPopup = selectPopup; changed = true; }
      }
    }
    if ("permissionPrompts" in body) {
      const permissionPrompts = (body.permissionPrompts ?? []).map((entry) => ({ ...entry, tabId: this.publicTabIdOfView(entry.tabId) }));
      if (!sameProjection(next.permissionPrompts, permissionPrompts)) { next.permissionPrompts = permissionPrompts; changed = true; }
    }
    if ("passwordPrompt" in body) {
      const raw = body.passwordPrompt ?? null;
      const passwordPrompt = raw ? { ...raw, tabId: this.publicTabIdOfView(raw.tabId) } : null;
      if (!sameProjection(next.passwordPrompt, passwordPrompt)) { next.passwordPrompt = passwordPrompt; changed = true; }
    }
    if (!changed) return;
    this.remotePrompts = next;
    for (const op of this.objectiveRecords.values()) {
      this.emitState(op);
      for (const tab of op.tabs.values()) {
        if (this.isPresenceProbeEligible(op, tab) && this.effectivePresenceMask(op, tab).state === "unknown") {
          this.schedulePresenceMaskProbe(op, tab);
        }
      }
    }
  }

  /** 전역 상태가 바뀌면 듣는다 — 프레임의 `objectiveId` 와 `browserId` 는 모두 global 이다. */
  onState(listener: BrowserStateListener): () => void {
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  }

  /** 패널이 없어도 지구본이 가용성 변화를 바로 듣게 한다. Session 상태를 만들지 않는다. */
  onAvailability(listener: (notice: BrowserAvailability) => void): () => void {
    this.availabilityListeners.add(listener);
    return () => { this.availabilityListeners.delete(listener); };
  }

  private emitAvailability(): void {
    const notice = this.availability();
    for (const listener of this.availabilityListeners) { try { listener(notice); } catch { /* 구독자 오류는 서비스에 번지지 않는다 */ } }
  }

  private emitState(op: ObjectiveBrowser): void {
    this.syncTabOpenRoom();
    const state = this.state(op.objectiveId);
    // 셸이 표면의 크롬을 그리므로 Console 상태가 바뀔 때마다 투영을 스냅샷에 싣는다. 표면이 없으면 싣지 않는다.
    if (this.deps.desktop.surfaceState()?.browserId === op.objectiveId) this.deps.desktop.setChrome(this.chromeOf(op, state));
    for (const listener of this.stateListeners) { try { listener(state); } catch { /* 구독자 오류는 서비스에 번지지 않는다 */ } }
  }

  /** 전역 브라우저 회수 — 진행 중 호출을 끊고 모든 탭과 컨텍스트를 닫는다. Objective 종료는 closeSpace 를 쓴다. */
  async closeObjective(objectiveId: string): Promise<void> {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return;
    await this.resetContext(op);
    this.endAgentSession(objectiveId, "revoke");
    this.emitState(op);
    this.objectiveRecords.delete(objectiveId);
    this.scheduleIdle();
  }

  /**
   * 전역 브라우저의 모든 탭과 컨텍스트를 거둔다. 영속 프로필의 **디스크 저장소는 건드리지 않는다** —
   * 임시·영속 모드 모두 같은 컨텍스트를 쓰지만 디스크 프로필의 수명은 별개다.
   */
  private async resetContext(op: ObjectiveBrowser): Promise<void> {
    // 첫 await 전에 무효화한다 — 빈 contextId여도 진행 중 생성은 더 이상 등록할 수 없다.
    this.cancelRecordings(() => true);
    op.resetGeneration += 1;
    op.contextPending = null;
    this.browsingHistory.forget(op.objectiveId);
    for (const call of op.agentCalls) call.abort();
    op.agentCalls.clear();
    op.callParticipants.clear();
    await this.disposeContext(op);
    for (const tab of op.tabs.values()) {
      this.cancelViewportReapply(tab);
      this.cancelPresenceMaskProbe(tab);
      this.invalidatePresenceTab(tab.id, tab.documentGeneration);
      if (tab.faviconCheck !== undefined) { clearTimeout(tab.faviconCheck); tab.faviconCheck = undefined; }
    }
    this.remoteSelectRegistry.clear((entry) => op.tabs.has(entry.popup.tabId));
    op.tabs.clear();
    op.tabOrder = [];
    this.remotePointers.clear();
    this.pendingFileChooser = null;
    this.cleanupStagedWhere((entry) => entry.objectiveId === op.objectiveId);
    this.remotePrompts = { selectPopup: null, permissionPrompts: [], passwordPrompt: null, fileChooser: null };
    // 진행 중 생성은 리셋 뒤에도 자기 finally에서 예약을 해제한다. 먼저 0으로 덮으면 음수가 된다.
    op.activeTabId = null;
    op.currentTabs.clear();
  }

  /** 전역 브라우저 컨텍스트를 엔진에서 거둔다. 그 파티션의 뷰가 함께 닫힌다. */
  private async disposeContext(op: ObjectiveBrowser): Promise<void> {
    // 임시 이력은 탭 개수가 아니라 쿠키 파티션을 버리는 이 경계에서 함께 사라진다.
    if (op.profile === null) {
      op.resetGeneration += 1;
      this.browsingHistory.forget(op.objectiveId);
    }
    const client = this.client;
    if (client && op.contextId) { try { await client.send("Target.disposeBrowserContext", { browserContextId: op.contextId }); } catch { /* 이미 사라졌다 */ } }
    op.contextId = "";
  }

  /**
   * 지금까지 「중단」이 눌린 횟수 — 여러 호출로 이어지는 실행(배치)이 시작 시점과 비교해 멈춘다. 참가자를 주면 그 참가자를
   * 겨눈 중단도 더한다(다른 참가자의 턴 종료는 이 배치를 멈추지 않는다).
   */
  interruptSerial(objectiveId: string, participantId?: string): number {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return 0;
    return op.interruptSerial + (participantId ? op.participantSerials.get(participantId) ?? 0 : 0);
  }

  /**
   * 「중단」 — 허용은 남기고 지금 도는 에이전트 호출만 끊는다. 참가자를 주면 그 참가자의 호출만 끊고 그를 사용 세션에서 뺀다 —
   * 세션은 남은 참가자가 없을 때만 닫는다. 참가자 없이 부르면(사람의 중단 버튼) 이 브라우저의 모든 호출을 끊는다.
   */
  interrupt(objectiveId: string, participantId?: string): number {
    this.cancelRecordings((entry) => participantId === undefined || entry.participantId === participantId);
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return 0;
    if (participantId !== undefined) {
      const calls = [...op.agentCalls].filter((call) => op.callParticipants.get(call) === participantId);
      op.participantSerials.set(participantId, (op.participantSerials.get(participantId) ?? 0) + 1);
      for (const call of calls) { call.abort(); op.agentCalls.delete(call); op.callParticipants.delete(call); }
      if (!this.endAgentSession(objectiveId, "interrupt", participantId)) this.emitState(op);
      return calls.length;
    }
    const count = op.agentCalls.size;
    op.interruptSerial += 1;
    for (const call of op.agentCalls) call.abort();
    op.agentCalls.clear();
    op.callParticipants.clear();
    this.endAgentSession(objectiveId, "interrupt");
    this.emitState(op);
    return count;
  }

  /** 참가자가 어느 브라우저에 있든 그 참가자의 호출을 끊는다 — 턴이 끝난 세션은 자기 브라우저를 모를 수 있다. */
  interruptParticipant(participantId: string): void {
    this.cancelRecordings((entry) => entry.participantId === participantId);
    for (const op of this.objectiveRecords.values()) if (op.participantSpaces.has(participantId) || [...op.callParticipants.values()].includes(participantId)) this.interrupt(op.objectiveId, participantId);
  }

  /** 참가자가 어느 브라우저에 있든 그 참가자를 사용 세션에서 뺀다. */
  endParticipant(participantId: string, reason: "turn" | "interrupt" | "revoke" | "idle" = "turn"): void {
    this.cancelRecordings((entry) => entry.participantId === participantId);
    for (const op of this.objectiveRecords.values()) if (op.participantSpaces.has(participantId)) this.endAgentSession(op.objectiveId, reason, participantId);
  }

  /** 세션이 사라졌다 — 작업 탭 기억까지 지운다. 탭은 공유물이라 닫지 않는다. */
  forgetParticipant(participantId: string): void {
    this.cancelRecordings((entry) => entry.participantId === participantId);
    for (const op of this.objectiveRecords.values()) {
      if (!op.participantSpaces.has(participantId)) continue;
      this.interrupt(op.objectiveId, participantId);
      this.dropParticipant(op, participantId);
      this.emitState(op);
    }
  }

  /** 에이전트 도구 호출 하나를 감싼다 — 조작 중 표시와 중단이 이 경계에서 결정된다. 사용 세션은 그 참가자의 스페이스에 선다. */
  async agentCall<T>(objectiveId: string, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, caller: BrowserCaller = { participantId: objectiveId, spaceId: DESKTOP_BROWSER_DEFAULT_SPACE_ID, ownerId: objectiveId }): Promise<T> {
    const participantId = caller.participantId;
    const { available, reason, executionHost } = this.availability();
    if (!available) throw new BrowserPolicyError("browser_unavailable", unavailableMessage(reason, executionHost), { reason, executionHost });
    const op = this.objectiveRecord(objectiveId);
    this.bindParticipant(op, caller);
    const call = new AbortController();
    const onAbort = () => call.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    op.agentCalls.add(call);
    op.callParticipants.set(call, participantId);
    this.touchAgentSession(op, participantId);
    try {
      const result = await run(call.signal);
      // 도중에 「중단」이 눌렸으면 끝난 결과도 내보내지 않는다 — 중단의 뜻이 호출 하나 안에서 새면 안 된다.
      if (call.signal.aborted) throw new Error("browser_call_interrupted");
      return result;
    }
    finally {
      signal?.removeEventListener("abort", onAbort);
      op.agentCalls.delete(call);
      op.callParticipants.delete(call);
      // 중단으로 끝난 호출은 세션을 다시 열지 않는다 — 「중단」이 지운 세션이 호출의 뒷정리로 되살아나면 안 된다.
      if (!call.signal.aborted) this.touchAgentSession(op, participantId);
      else this.emitState(op);
      this.scheduleIdle();
    }
  }

  /** 세션을 열거나 마지막 호출 시각을 갱신한다. 턴 종료 훅이 오지 않는 CLI 를 위해 유휴 안전망을 함께 건다. */
  private touchAgentSession(op: ObjectiveBrowser, participantId: string): void {
    const spaceId = op.participantSpaces.get(participantId);
    if (!spaceId) return;
    const space = this.space(op, spaceId);
    const now = Date.now();
    if (!space.agentSession) { space.agentSession = { since: now, lastCallAt: now, idle: null, participants: new Map(), last: participantId }; this.deps.log(`agent session started for ${op.objectiveId} space ${spaceId}`); }
    const session = space.agentSession;
    if (!session.participants.has(participantId)) session.participants.set(participantId, null);
    session.last = participantId;
    session.lastCallAt = now;
    if (session.idle) clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      const busy = [...op.callParticipants.values()].some((participant) => op.participantSpaces.get(participant) === spaceId);
      if (space.agentSession === session && !busy) this.closeSpaceSession(op, space, "idle");
    }, AGENT_SESSION_IDLE_MS);
    this.emitState(op);
  }

  private closeSpaceSession(op: ObjectiveBrowser, space: Space, reason: string): void {
    this.cancelRecordings((entry) => entry.spaceId === space.id);
    if (!space.agentSession) return;
    if (space.agentSession.idle) clearTimeout(space.agentSession.idle);
    space.agentSession = null;
    space.pointer = null;
    space.pointersByTab.clear();
    space.activeActions.clear();
    for (const tab of op.tabs.values()) {
      if (tab.spaceId === space.id) { tab.activeActor = undefined; tab.activeParticipantId = undefined; }
    }
    this.deps.log(`agent session ended for ${op.objectiveId} space ${space.id} (${reason})`);
    this.pruneSpace(op, space.id);
    this.emitState(op);
  }

  /**
   * 턴이 끝났거나 사람이 멈췄다 — 사용 중 표시를 내린다. 진행 중 호출은 interrupt 가 따로 끊는다. 참가자를 주면 그 참가자만
   * 그의 스페이스 세션에서 빼고, 남은 참가자가 없을 때만 그 스페이스의 세션을 닫는다(닫았으면 true). 참가자가 없으면 모든 스페이스를 닫는다.
   */
  endAgentSession(objectiveId: string, reason: "turn" | "interrupt" | "revoke" | "idle" = "turn", participantId?: string): boolean {
    this.cancelRecordings((entry) => participantId === undefined || entry.participantId === participantId);
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return false;
    if (participantId !== undefined) {
      const spaceId = op.participantSpaces.get(participantId);
      const space = spaceId ? op.spaces.get(spaceId) : undefined;
      if (!space?.agentSession) return false;
      const removedAction = space.activeActions.get(participantId);
      space.activeActions.delete(participantId);
      if (removedAction && ![...space.activeActions.values()].some((entry) => entry.tabId === removedAction.tabId)) {
        space.pointersByTab.delete(removedAction.tabId);
        if (space.pointer?.tabId === removedAction.tabId) space.pointer = null;
      }
      space.agentSession.participants.delete(participantId);
      if (space.agentSession.last === participantId) {
        const nextLast = space.agentSession.participants.keys().next().value;
        if (nextLast) space.agentSession.last = nextLast;
      }
      this.syncSpaceTabBadges(op, space);
      if (space.agentSession.participants.size > 0) { this.emitState(op); return false; }
      this.closeSpaceSession(op, space, reason);
      return true;
    }
    let closed = false;
    for (const space of [...op.spaces.values()]) if (space.agentSession) { this.closeSpaceSession(op, space, reason); closed = true; }
    return closed;
  }

  // ---------- 제어권 ----------

  /**
   * 사람의 제어 동작. `take` 는 그 스페이스의 조작 호출을 거절하기 시작하고, `return` 은 에이전트에게 돌려주며 기다리던 `handoff` 를 깨운다.
   * `stop` 은 그 스페이스의 진행 중 호출을 끊고 사용 세션을 닫은 뒤 제어를 에이전트로 되돌린다 — 다른 스페이스의 호출은 그대로다.
   * C3: `stop` 에 `participantId` 가 주어지면 해당 참가자만 개별 중지하고, 같은 스페이스의 형제 참가자 작업은 건드리지 않는다.
   */
  setControl(objectiveId: string, spaceId: string, action: "take" | "return" | "stop" | "extend", extendMs?: number, outcome?: DesktopBrowserHandoffOutcome, participantId?: string): DesktopBrowserControl {
    const op = this.objectiveRecord(objectiveId);
    const space = op.spaces.get(spaceId);
    if (!space) throw new BrowserPolicyError("browser_space_not_found", "That space does not exist. Check tabs_context(all:true).", { spaceId });
    if (action === "extend") {
      if (space.control === "user" && space.attention) {
        const now = Date.now();
        const delta = Math.min(BROWSER_HANDOFF_MAX_MS, Math.max(10_000, Math.round(extendMs ?? 120_000)));
        const base = Math.max(now, space.attention.expiresAt ?? now);
        const nextExpiresAt = Math.min(now + BROWSER_HANDOFF_MAX_MS, base + delta);
        space.attention = { ...space.attention, expiresAt: nextExpiresAt };
        for (const reschedule of [...space.handoffReschedulers]) reschedule();
        this.emitState(op);
      }
      return space.control;
    }
    if (action === "take") {
      const wasUser = space.control === "user";
      if (!wasUser) {
        space.handoffResult = undefined;
        space.control = "user";
        this.deps.log(`control taken by the person in ${op.objectiveId} space ${spaceId}`);
      } else if (space.controlScope === "tab") {
        this.deps.log(`control escalated to full space by the person in ${op.objectiveId} space ${spaceId}`);
      }
      // 명시적 수동 제어는 항상 스페이스 전체 보호로 우선 적용한다.
      space.controlScope = "space";
      space.controlTabId = null;
      space.controlBy = "user";
      this.cancelRecordings((entry) => entry.spaceId === spaceId);
      this.notifyControlLocked(op, space);
      // 사람이 제어를 가져오면 시청 측 맞춤은 그 자리에서 끝난다 — 실행 측은 자기 크기로 돌아간다.
      this.clearRemoteFit(op, space, { reapply: true });
      this.emitState(op);
      return space.control;
    }
    if (action === "stop" && participantId !== undefined) {
      this.cancelRecordings((entry) => entry.spaceId === spaceId && entry.participantId === participantId);
      // C3: 개별 참가자 중지 — 이 참가자의 시리얼·활성 호출·세션 항목·탭 표시만 정리하고 형제 참가자는 보존한다.
      op.participantSerials.set(participantId, (op.participantSerials.get(participantId) ?? 0) + 1);
      for (const [call, participant] of [...op.callParticipants]) {
        if (participant === participantId) { call.abort(); op.agentCalls.delete(call); op.callParticipants.delete(call); }
      }
      const removedAction = space.activeActions.get(participantId);
      space.activeActions.delete(participantId);
      const clearedTabIds = new Set<string>();
      if (removedAction) clearedTabIds.add(removedAction.tabId);
      for (const tab of op.tabs.values()) {
        if (tab.spaceId === spaceId && tab.activeParticipantId === participantId) {
          clearedTabIds.add(tab.id);
        }
      }
      this.syncSpaceTabBadges(op, space);
      for (const clearedTabId of clearedTabIds) {
        if (![...space.activeActions.values()].some((entry) => entry.tabId === clearedTabId)) {
          space.pointersByTab.delete(clearedTabId);
          if (space.pointer?.tabId === clearedTabId) space.pointer = null;
        }
      }
      if (space.control === "user" && space.handoffResult?.requester === participantId) {
        space.handoffResult.outcome = "unknown";
        this.releaseControl(space);
        this.clearRemoteFit(op, space, { reapply: true });
        this.cleanupStagedWhere((entry) => entry.objectiveId === op.objectiveId && entry.spaceId === spaceId);
      }
      this.deps.log(`participant ${participantId} stopped in ${op.objectiveId} space ${spaceId}`);
      if (space.agentSession) {
        space.agentSession.participants.delete(participantId);
        if (space.agentSession.last === participantId) {
          const nextLast = space.agentSession.participants.keys().next().value;
          if (nextLast) space.agentSession.last = nextLast;
        }
        if (space.agentSession.participants.size === 0) {
          this.closeSpaceSession(op, space, "interrupt");
          return space.control;
        }
      }
      this.emitState(op);
      return space.control;
    }
    if (action === "stop") {
      this.cancelRecordings((entry) => entry.spaceId === spaceId);
      // 배치는 스텝마다 새 호출을 열므로 참가자 세대를 올려 남은 스텝이 시작하지 못하게 한다.
      const participants = new Set([...op.participantSpaces].filter(([, id]) => id === spaceId).map(([participant]) => participant));
      for (const participant of participants) op.participantSerials.set(participant, (op.participantSerials.get(participant) ?? 0) + 1);
      for (const [call, participant] of [...op.callParticipants]) if (participants.has(participant)) { call.abort(); op.agentCalls.delete(call); op.callParticipants.delete(call); }
    }
    if (space.control === "user" && space.attention && space.handoffResult) {
      space.handoffResult.outcome = action === "return" ? outcome ?? "unknown" : "unknown";
    }
    this.releaseControl(space, action === "return");
    // 사람이 제어를 놓으면 시청 측이 선언한 원격 맞춤도 함께 걷는다 — 실행 측 뷰포트가 곧바로 돌아온다.
    this.clearRemoteFit(op, space, { reapply: true });
    this.cleanupStagedWhere((entry) => entry.objectiveId === op.objectiveId && entry.spaceId === spaceId);
    this.deps.log(`control ${action === "stop" ? "stopped" : "returned to the agent"} in ${op.objectiveId} space ${spaceId}`);
    if (action === "stop" && space.agentSession) this.closeSpaceSession(op, space, "interrupt");
    else this.emitState(op);
    for (const tab of this.spaceTabs(op, spaceId)) {
      if (this.isPresenceProbeEligible(op, tab) && this.effectivePresenceMask(op, tab).state === "unknown") {
        this.schedulePresenceMaskProbe(op, tab);
      }
    }
    return space.control;
  }

  private releaseControl(space: Space, returned = false): void {
    const prevControlTabId = space.controlScope === "tab" ? space.controlTabId : null;
    space.control = "agent";
    space.controlScope = null;
    space.controlTabId = null;
    space.controlBy = null;
    space.controlGeneration = (space.controlGeneration ?? 0) + 1;
    const ownerOp = [...this.objectiveRecords.values()].find((op) => op.spaces.get(space.id) === space);
    if (returned && ownerOp) this.invalidateRefsAfterUserControl(ownerOp, space.id, prevControlTabId);
    const request = space.handoffResult;
    if (request && request.target !== undefined) {
      // 다음 wait 시점이 아니라 실제 반환 순간에 한 번만 비교한다. 중단은 반환이 아니다.
      if (returned) request.change = request.target?.compare() ?? Promise.resolve("unknown");
      else request.target?.release();
      delete request.target;
    }
    if (request && request.postReturnObserve !== undefined) {
      const observeSpec = request.postReturnObserve;
      delete request.postReturnObserve;
      if (returned) {
        if ("excludedReason" in observeSpec) {
          request.observation = Promise.resolve({ status: "skipped", reason: observeSpec.excludedReason });
        } else if (ownerOp) {
          request.observation = this.observeAfterHandoffReturn(ownerOp, space, observeSpec);
        } else {
          request.observation = Promise.resolve({ status: "skipped", reason: "unavailable", tabId: observeSpec.tabId });
        }
      }
    }
    space.attention = null;
    for (const wake of [...space.controlWaiters]) wake();
  }

  /**
   * A2: 사람 제어 반환 시 이전 ref를 무효화해 재관찰 전 쓰기/조작을 차단한다.
   * `targetTabId`가 있으면 해당 탭(및 같은 스페이스의 표시 탭), 없으면 스페이스의 모든 탭을 무효화한다.
   */
  private invalidateRefsAfterUserControl(op: ObjectiveBrowser, spaceId: string, targetTabId?: string | null): void {
    const targets = new Set<Tab>();
    if (targetTabId) {
      const target = op.tabs.get(targetTabId);
      if (target && target.spaceId === spaceId) targets.add(target);
      const displayed = op.activeTabId ? op.tabs.get(op.activeTabId) : undefined;
      if (displayed && displayed.spaceId === spaceId) targets.add(displayed);
    } else {
      for (const tab of op.tabs.values()) {
        if (tab.spaceId === spaceId) targets.add(tab);
      }
    }
    for (const tab of targets) {
      if (tab.refs.size > 0) {
        if (!tab.staleAfterUserControlPreviousUrl) {
          tab.staleAfterUserControlPreviousUrl = tab.lastObservedUrl ?? tab.url;
        }
        for (const key of tab.refs.keys()) tab.staleAfterUserControlRefs.add(key);
        tab.refs.clear();
        tab.refMeta.clear();
      }
    }
  }

  /** A2: 사람 제어 중 항해로 ref가 비워질 때도 이전 ref를 stale 집합으로 보존해 제어 반환 후 오류 코드를 유지한다. */
  private clearTabRefsOnNavigation(op: ObjectiveBrowser | undefined, tab: Tab, previousUrl: string): void {
    const userControlled = op ? this.isControlBlocked(op, tab.spaceId, { tabId: tab.id }) : false;
    if (userControlled && tab.refs.size > 0) {
      if (!tab.staleAfterUserControlPreviousUrl) {
        tab.staleAfterUserControlPreviousUrl = tab.lastObservedUrl ?? previousUrl;
      }
      for (const key of tab.refs.keys()) tab.staleAfterUserControlRefs.add(key);
    }
    tab.refs.clear();
    tab.refMeta.clear();
  }

  /** 콘솔 승인 카드·브라우저 덮개·tabs_context·실행 보호가 공유하는 사람 제어 범위. */
  private activeUserControl(space: Space | undefined): AgentUserControlState | null {
    if (!space || space.control !== "user") return null;
    if (space.controlScope === "tab" && space.controlTabId) {
      return { scope: "tab", tabId: space.controlTabId, writesBlocked: true, readsAllowed: true, otherTabsWritable: true };
    }
    return { scope: "space", tabId: null, writesBlocked: true, readsAllowed: true, otherTabsWritable: false };
  }

  private isControlBlocked(
    op: ObjectiveBrowser,
    spaceId: string,
    options?: { readonly tabId?: string | null; readonly spaceWide?: boolean; readonly newTab?: boolean },
  ): boolean {
    const userControl = this.activeUserControl(op.spaces.get(spaceId));
    if (!userControl) return false;
    if (userControl.scope === "space") return true;
    if (options?.spaceWide === true) return true;
    if (options?.newTab === true) return false;
    const tabId = options?.tabId ?? null;
    return tabId === null || tabId === userControl.tabId;
  }

  private userInControlError(space: Space): BrowserPolicyError {
    const userControl = this.activeUserControl(space);
    const scope: "space" | "tab" = userControl?.scope ?? "space";
    const controlledBy = space.controlBy === "handoff"
      ? (space.attention?.actor || "handoff")
      : "user";
    const reason = space.attention?.reason ?? "The person took manual control of this space.";
    const targetTabId = scope === "tab" ? (userControl?.tabId ?? null) : (space.attention?.tabId ?? null);
    return new BrowserPolicyError(
      "browser_user_in_control",
      scope === "tab" ? USER_IN_CONTROL_TAB_MESSAGE : USER_IN_CONTROL_MESSAGE,
      { spaceId: space.id, scope, controlledBy, reason, targetTabId },
    );
  }

  private notifyControlLocked(op: ObjectiveBrowser, space: Space): void {
    for (const entry of [...space.controlLockListeners]) {
      if (this.isControlBlocked(op, space.id, { tabId: entry.tabId })) {
        entry.notify(this.userInControlError(space));
      }
    }
  }

  /** B2: 수동 제어·잠금 전환 시 진행 중 `wait_for`를 타임아웃 전에 즉시 깨운다. */
  onControlLocked(
    objectiveId: string,
    tabId: string | null | undefined,
    notify: (error: BrowserPolicyError) => void,
  ): () => void {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return () => {};
    const resolvedTabId = typeof tabId === "string" && tabId ? tabId : null;
    const spaceId = resolvedTabId ? op.tabs.get(resolvedTabId)?.spaceId ?? null : null;
    if (!spaceId) return () => {};
    const space = this.space(op, spaceId);
    const entry = { tabId: resolvedTabId, notify };
    space.controlLockListeners.add(entry);
    return () => { space.controlLockListeners.delete(entry); };
  }

  /** 사람이 제어 중이면 조작 호출을 거절한다 — 페이지와 탭에는 아무것도 가지 않는다. 읽기는 이 문을 지나지 않는다. */
  assertAgentControl(
    objectiveId: string,
    spaceId: string,
    options?: { readonly tabId?: string | null; readonly spaceWide?: boolean; readonly newTab?: boolean },
  ): void {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return;
    if (this.isControlBlocked(op, spaceId, options)) {
      const space = op.spaces.get(spaceId)!;
      throw this.userInControlError(space);
    }
  }

  /**
   * A2: 인계 반환 직후 같은 탭·같은 문서의 공개 요소만 1회 읽기 전용으로 재확인한다.
   * 문서 변경·모호 대상·민감/입력 요소는 자동 진행하지 않고 사유만 돌려준다.
   */
  private async observeAfterHandoffReturn(
    op: ObjectiveBrowser,
    space: Space,
    spec: {
      readonly tabId: string;
      readonly expectedUrl: string;
      readonly expectedDocumentGeneration: number;
      readonly expectedLoaderId: string | null;
      readonly target: BrowserTarget;
      readonly attributes: readonly string[];
    },
  ): Promise<HandoffPostReturnObservation> {
    if (space.control !== "agent") return { status: "skipped", reason: "unavailable", tabId: spec.tabId };
    const tab = op.tabs.get(spec.tabId);
    if (!tab || tab.spaceId !== space.id) return { status: "skipped", reason: "tab_closed", tabId: spec.tabId };
    if (this.tabDialog(op.objectiveId, tab.id)) return { status: "skipped", reason: "dialog_open", tabId: tab.id };
    if (
      tab.documentGeneration !== spec.expectedDocumentGeneration
      || (spec.expectedLoaderId !== null && tab.loaderId !== spec.expectedLoaderId)
      || tab.url !== spec.expectedUrl
    ) {
      return { status: "skipped", reason: "document_changed", tabId: tab.id };
    }
    let client: CdpClient;
    try {
      client = await this.engineClient();
    } catch {
      return { status: "skipped", reason: "unavailable", tabId: tab.id };
    }
    if (spec.expectedUrl) {
      try {
        const hrefEval = await client.send<{ result?: { value?: unknown }; exceptionDetails?: unknown }>(
          "Runtime.evaluate",
          { expression: "location.href", returnByValue: true },
          tab.sessionId,
        );
        const liveUrl = typeof hrefEval.result?.value === "string" && hrefEval.result.value.length > 0 ? hrefEval.result.value : null;
        if (!hrefEval.exceptionDetails && liveUrl && liveUrl !== spec.expectedUrl) {
          return { status: "skipped", reason: "document_changed", tabId: tab.id };
        }
      } catch { /* 폴백: 탭 기록 상태와 요소 평가 시점의 location.href를 계속 확인한다. */ }
    }
    const priorRefKeys = new Set(tab.refs.keys());
    const priorStaleRefs = new Set(tab.staleAfterUserControlRefs);
    const rollbackNewRefs = () => {
      for (const key of [...tab.refs.keys()]) {
        if (!priorRefKeys.has(key)) {
          tab.refs.delete(key);
          tab.refMeta.delete(key);
        }
      }
      for (const staleKey of priorStaleRefs) tab.staleAfterUserControlRefs.add(staleKey);
    };
    let ref: string;
    try {
      ref = await this.resolveTargetRef(tab, client, spec.target);
    } catch (error) {
      rollbackNewRefs();
      if (error instanceof BrowserPolicyError) {
        if (error.code === "browser_target_ambiguous") {
          const matches = typeof error.detail.matches === "number" ? error.detail.matches : undefined;
          return { status: "skipped", reason: "target_ambiguous", tabId: tab.id, ...(matches !== undefined ? { matches } : {}) };
        }
        if (error.code === "browser_target_missing") {
          return { status: "skipped", reason: "target_missing", tabId: tab.id };
        }
      }
      return { status: "skipped", reason: "unavailable", tabId: tab.id };
    }
    try {
      const { objectId } = await this.resolveRef(client, tab, ref);
      const readRes = await client.send<{
        result: {
          value?:
            | { ok: true; element: Omit<HandoffObservedElement, "ref"> }
            | { ok: false; reason: "sensitive_excluded" | "document_changed" };
        };
        exceptionDetails?: unknown;
      }>("Runtime.callFunctionOn", {
        objectId,
        arguments: [{ value: [...spec.attributes] }, { value: spec.expectedUrl }],
        returnByValue: true,
        functionDeclaration: `function(attrs, expectedUrl){
          const el = this;
          if (!el || el.nodeType !== 1) return { ok: false, reason: 'sensitive_excluded' };
          const doc = el.ownerDocument || document;
          const liveUrl = doc && doc.location ? String(doc.location.href || '') : '';
          if (expectedUrl && liveUrl && liveUrl !== expectedUrl) {
            return { ok: false, reason: 'document_changed' };
          }
          const tag = (el.tagName || '').toLowerCase();
          const role = (el.getAttribute && (el.getAttribute('role') || '').trim().toLowerCase()) || '';
          const blockedTags = new Set(['input', 'textarea', 'select', 'option', 'optgroup', 'iframe', 'frame', 'object', 'embed', 'script', 'style', 'meta', 'template', 'noscript']);
          const blockedRoles = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'spinbutton', 'slider', 'checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio']);
          const isEditable = Boolean(el.isContentEditable || (el.hasAttribute && el.hasAttribute('contenteditable') && (el.getAttribute('contenteditable') || '').trim().toLowerCase() !== 'false'));
          if (blockedTags.has(tag) || blockedRoles.has(role) || isEditable) {
            return { ok: false, reason: 'sensitive_excluded' };
          }
          const nestedControl = el.querySelector && el.querySelector('input, textarea, select, option, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="listbox"], [role="spinbutton"], [role="slider"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitemcheckbox"], [role="menuitemradio"]');
          if (nestedControl) {
            return { ok: false, reason: 'sensitive_excluded' };
          }
          const ownerForm = el.closest && el.closest('form');
          if (ownerForm && ownerForm.querySelector && ownerForm.querySelector('input[type="password"], [autocomplete*="password" i], [autocomplete="one-time-code" i], [autocomplete^="cc-" i]')) {
            return { ok: false, reason: 'sensitive_excluded' };
          }
          const win = (doc && doc.defaultView) || window;
          const style = win.getComputedStyle(el);
          if (/^(circle|disc|square)$/i.test(style.webkitTextSecurity || '')) {
            return { ok: false, reason: 'sensitive_excluded' };
          }
          const sensitiveRe = /password|passwd|passcode|secret|token|api[ _-]?key|pin\\b|otp|one-time|verification|cc-|card|cvv|cvc|webauthn|비밀|암호|인증|보안|카드|주민|계좌|토큰/i;
          const clues = [
            el.id,
            el.getAttribute && el.getAttribute('name'),
            el.getAttribute && el.getAttribute('autocomplete'),
            el.getAttribute && el.getAttribute('placeholder'),
            el.getAttribute && el.getAttribute('aria-label'),
            el.getAttribute && el.getAttribute('title'),
          ].filter(Boolean).join(' ');
          if (sensitiveRe.test(clues)) {
            return { ok: false, reason: 'sensitive_excluded' };
          }
          const r = el.getBoundingClientRect();
          const sanitizeAttr = (name, val) => {
            if (val === null || val === undefined) return null;
            const s = String(val);
            if (name.toLowerCase() === 'href') {
              const trimmed = s.trim();
              if (!trimmed || /^(?:javascript|data|vbscript|blob|mailto|tel|sms):/i.test(trimmed)) return null;
              try {
                const parsed = new URL(trimmed, liveUrl || undefined);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
                return (parsed.origin + parsed.pathname).slice(0, 1000);
              } catch {
                return null;
              }
            }
            return s.slice(0, 500);
          };
          const attributes = Object.fromEntries(attrs.map((a) => [a, sanitizeAttr(a, el.getAttribute(a))]));
          return {
            ok: true,
            element: {
              tag,
              connected: Boolean(el.isConnected),
              visible: Boolean(el.isConnected && r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'),
              enabled: !(el.matches(':disabled') || el.closest('[inert],[aria-disabled="true"]')),
              text: String(el.innerText || '').trim().slice(0, 500),
              attributes,
            },
          };
        }`,
      }, tab.sessionId);
      const value = readRes.exceptionDetails ? undefined : readRes.result.value;
      if (!value) {
        rollbackNewRefs();
        return { status: "skipped", reason: "unavailable", tabId: tab.id };
      }
      if (!value.ok) {
        rollbackNewRefs();
        if (value.reason === "sensitive_excluded") {
          return { status: "skipped", reason: "sensitive_excluded", tabId: tab.id };
        }
        return { status: "skipped", reason: "document_changed", tabId: tab.id };
      }
      if (op.tabs.get(spec.tabId) !== tab) return { status: "skipped", reason: "tab_closed", tabId: spec.tabId };
      if (
        tab.documentGeneration !== spec.expectedDocumentGeneration
        || (spec.expectedLoaderId !== null && tab.loaderId !== spec.expectedLoaderId)
        || tab.url !== spec.expectedUrl
      ) {
        rollbackNewRefs();
        return { status: "skipped", reason: "document_changed", tabId: tab.id };
      }
      const rawAttributes = value.element.attributes && typeof value.element.attributes === "object" ? value.element.attributes : {};
      const sanitizedAttributes: Record<string, string | null> = {};
      for (const attr of spec.attributes) {
        const rawVal = rawAttributes[attr];
        if (rawVal === null || rawVal === undefined) {
          sanitizedAttributes[attr] = null;
        } else if (attr === "href") {
          sanitizedAttributes[attr] = sanitizePublicUrl(String(rawVal), tab.url, { allowAbout: false });
        } else {
          sanitizedAttributes[attr] = redactSensitiveUrlPartsInText(String(rawVal).slice(0, 500));
        }
      }
      const publicUrl = sanitizePublicUrl(tab.url, undefined, { allowAbout: true });
      return {
        status: "observed",
        tabId: tab.id,
        ...(publicUrl ? { url: publicUrl } : {}),
        observedAt: new Date().toISOString(),
        element: {
          ref,
          tag: String(value.element.tag ?? ""),
          connected: Boolean(value.element.connected),
          visible: Boolean(value.element.visible),
          enabled: Boolean(value.element.enabled),
          text: redactSensitiveUrlPartsInText(String(value.element.text ?? "").trim().slice(0, 500)),
          attributes: sanitizedAttributes,
        },
      };
    } catch {
      rollbackNewRefs();
      return { status: "skipped", reason: "unavailable", tabId: tab.id };
    }
  }

  /**
   * 에이전트의 `handoff`. `request` 는 사람에게 제어를 넘기고 부탁을 띄운다 — 이미 사람이 제어 중이면 상태를 바꾸지 않고 거절한다.
   * 두 갈래 모두 제어가 돌아오거나 시간이 다할 때까지 기다린다. 대상 확인 중 제어가 바뀌면 인계를 덮어쓰지 않는다.
   */
  async handoff(
    objectiveId: string,
    caller: BrowserCaller,
    input: { action: "wait" | "request"; reason?: string; kind?: "login" | "general"; ref?: string; observe?: HandoffObserveSpec; timeoutMs?: number },
    signal: AbortSignal,
  ): Promise<{ control: DesktopBrowserControl; returned: boolean; waitedMs: number; outcome: DesktopBrowserHandoffOutcome | null; targetChange?: TargetChange; observation?: HandoffPostReturnObservation }> {
    const op = this.objectiveRecord(objectiveId);
    const space = this.space(op, caller.spaceId);
    const started = Date.now();
    const limit = Math.min(BROWSER_HANDOFF_MAX_MS, Math.max(0, input.timeoutMs ?? BROWSER_HANDOFF_MAX_MS));
    if (input.observe !== undefined && input.action !== "request") {
      throw new BrowserPolicyError("browser_handoff_observe_invalid", 'observe is only supported with action "request".');
    }
    if (input.action === "request") {
      const reason = typeof input.reason === "string" ? input.reason.trim() : "";
      if (!reason) throw new BrowserPolicyError("browser_handoff_reason_required", "request needs a reason: one sentence saying what the person should do.");
      const validatedObserve = input.observe !== undefined ? validateHandoffObserve(input.observe) : undefined;
      if (space.control === "user") throw this.userInControlError(space);
      const workTabId = op.currentTabs.get(caller.participantId);
      const currentTabId = workTabId ?? op.activeTabId;
      let currentTab = currentTabId ? op.tabs.get(currentTabId) : undefined;
      let target: HandoffTarget | null | undefined;
      const ref = input.ref;
      const isLogin = isLoginHandoffAttention({ reason, kind: input.kind });
      if (ref) {
        target = null;
        if (!isLogin) {
          const tab = currentTab;
          const node = tab?.refs.get(ref);
          const nodeFrameId = node !== undefined ? (tab?.refFrames.get(node) ?? tab?.frameId ?? null) : null;
          if (tab && workTabId && node && this.client && (tab.ownerId === caller.ownerId || this.canCollaborateDefaultUserTab(tab, caller)) && this.writable(tab, caller) && !this.tabDialog(objectiveId, tab.id)) {
            await this.verifyRefRowContextForTab(this.client, tab, ref, node);
            const generation = space.controlGeneration;
            const current = () => !signal.aborted && op.spaces.get(space.id) === space && space.control === "agent" && space.controlGeneration === generation
              && op.tabs.get(workTabId) === tab && op.currentTabs.get(caller.participantId) === workTabId && tab.refs.get(ref) === node;
            target = await prepareHandoffTarget(this.client, tab.sessionId, nodeFrameId, node, current);
            if (!current()) {
              target?.release();
              target = null;
              this.assertAgentControl(objectiveId, space.id, { spaceWide: true });
              if (signal.aborted || op.spaces.get(space.id) !== space || space.controlGeneration !== generation) throw new Error("browser_call_interrupted");
              currentTab = undefined;
            }
          }
        }
      }
      const postReturnObserve = validatedObserve
        ? (isLogin
            ? { excludedReason: "login_excluded" as const }
            : currentTab && currentTab.spaceId === caller.spaceId && this.writable(currentTab, caller)
              ? {
                  tabId: currentTab.id,
                  expectedUrl: currentTab.url,
                  expectedDocumentGeneration: currentTab.documentGeneration,
                  expectedLoaderId: currentTab.loaderId ?? null,
                  target: validatedObserve.target,
                  attributes: validatedObserve.attributes,
                }
              : { excludedReason: "tab_unavailable" as const })
        : undefined;
      const actor = this.resolveActorLabel(caller.participantId) || this.deps.spaceLabel?.(objectiveId, space.id) || "";
      // C1: 로그인·공유 세션 보호는 스페이스 전체를 잠그고, 일반 요청은 요청 탭만 잠가 무관한 탭 작업을 유지한다.
      const lockTabId = !isLogin && currentTab?.spaceId === caller.spaceId ? currentTab.id : null;
      space.control = "user";
      space.controlScope = lockTabId ? "tab" : "space";
      space.controlTabId = lockTabId;
      space.controlBy = "handoff";
      this.cancelRecordings((entry) => entry.spaceId === space.id && (lockTabId === null || entry.tabId === lockTabId));
      space.handoffResult = { requester: caller.participantId, outcome: null, target, ...(postReturnObserve ? { postReturnObserve } : {}) };
      space.attention = {
        reason: target?.label && !reason.includes(target.label) && target.label.length + reason.length + 2 <= 200 ? `${target.label}: ${reason}` : reason.slice(0, 200),
        ...(input.kind ? { kind: input.kind } : {}),
        requestedAt: started,
        expiresAt: started + limit,
        ...(currentTab?.spaceId === caller.spaceId ? { tabId: currentTab.id, tabTitle: currentTab.title } : {}),
        ...(actor ? { actor } : {}),
      };
      this.notifyControlLocked(op, space);
      this.deps.log(`control handed to the person in ${op.objectiveId} space ${space.id} (${space.controlScope}${lockTabId ? `:${lockTabId}` : ""})`);
      this.emitState(op);
    } else if (space.control === "user" && space.attention) {
      space.attention = { ...space.attention, expiresAt: Math.max(space.attention.expiresAt ?? 0, started + limit) };
      this.emitState(op);
    }
    const request = space.handoffResult?.requester === caller.participantId ? space.handoffResult : undefined;
    const waiting = space.control === "user";
    if (waiting) await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        signal.removeEventListener("abort", done);
        space.controlWaiters.delete(done);
        space.handoffReschedulers.delete(reschedule);
        resolve();
      };
      const reschedule = () => {
        if (timer) clearTimeout(timer);
        const deadline = space.attention?.expiresAt ?? (started + limit);
        const remaining = Math.max(0, deadline - Date.now());
        timer = setTimeout(done, remaining);
      };
      signal.addEventListener("abort", done, { once: true });
      space.controlWaiters.add(done);
      space.handoffReschedulers.add(reschedule);
      reschedule();
      if (signal.aborted) done();
    });
    const waitedMs = waiting ? Date.now() - started : 0;
    this.throwIfAborted(signal);
    const awaitInterruptible = async <T>(promise: Promise<T> | undefined): Promise<T | undefined> => {
      if (!promise) return undefined;
      let interrupt!: () => void;
      const interrupted = new Promise<undefined>((resolve) => { interrupt = () => resolve(undefined); });
      signal.addEventListener("abort", interrupt, { once: true });
      try { return await Promise.race([promise, interrupted]); }
      finally { signal.removeEventListener("abort", interrupt); }
    };
    let change: TargetChange | undefined;
    let observation: HandoffPostReturnObservation | undefined;
    if (request?.change || request?.observation) {
      // 비교와 공개 재관찰은 같은 요청의 대기자들이 공유한다. 중단된 호출만 즉시 빠져나간다.
      [change, observation] = await Promise.all([
        awaitInterruptible(request.change),
        awaitInterruptible(request.observation),
      ]);
      this.throwIfAborted(signal);
    }
    const control = space.control;
    if (control === "user") return { control, returned: false, waitedMs, outcome: null };
    const returnedRequest = request === space.handoffResult ? request : undefined;
    if (returnedRequest && change) delete returnedRequest.change;
    if (returnedRequest && observation) delete returnedRequest.observation;
    return {
      control, returned: true, waitedMs, outcome: returnedRequest?.outcome ?? "unknown",
      ...(returnedRequest && change ? { targetChange: change } : {}),
      ...(returnedRequest && observation ? { observation } : {}),
    };
  }

  /** 에이전트가 보낸 포인터를 적는다 — 셸이 그 좌표로 커서를 옮긴다. 페이지에는 아무것도 넣지 않는다. */
  private notePointer(op: ObjectiveBrowser, tab: Tab, kind: DesktopBrowserPointer["kind"], at?: { x: number; y: number }): void {
    const space = this.spaceOfTab(op, tab);
    const activeViewport = this.viewportFor(op, tab);
    // 좌표 없는 입력(글자·키)은 마지막 포인터 자리에, 그것도 없으면 뷰포트 가운데에 선다.
    const prevPointer = space.pointersByTab.get(tab.id) ?? (space.pointer?.tabId === tab.id ? space.pointer : null);
    const point = at ?? (prevPointer ?? { x: activeViewport.width / 2, y: activeViewport.height / 2 });
    this.pointerSeq += 1;
    // 누가 보냈는가 — 이 탭에서 실행 중인 참가자가 있으면 그 참가자, 아니면 단독 작업 탭 보유자·마지막 호출 참가자다.
    let activeForTab: SpaceActiveActionEntry | null = null;
    for (const entry of space.activeActions.values()) {
      if (entry.tabId === tab.id) activeForTab = entry;
    }
    const holders = [...op.currentTabs].filter(([, id]) => id === tab.id).map(([participant]) => participant);
    const participant = activeForTab?.participantId ?? (holders.length === 1 ? holders[0]! : space.agentSession?.last ?? null);
    const actor = activeForTab?.actor || this.resolveActorLabel(participant);
    if (space.activeActions.size === 0) {
      if (participant) this.clearParticipantTabBadges(op, participant, tab.id);
      if (actor) tab.activeActor = actor;
      if (participant) tab.activeParticipantId = participant;
    }
    const nextPointer: DesktopBrowserPointer = {
      tabId: tab.id,
      x: Math.round(point.x),
      y: Math.round(point.y),
      kind,
      seq: this.pointerSeq,
      ...(actor ? { actor } : {}),
    };
    space.pointer = nextPointer;
    space.pointersByTab.set(tab.id, nextPointer);
    this.emitState(op);
  }

  /** 에이전트 입력의 마지막 문 — 도구가 시작된 뒤 사람이 제어를 가져가도 남은 입력이 페이지로 가지 않는다. */
  private guardInput(op: ObjectiveBrowser, tab: Tab): void {
    if (this.isControlBlocked(op, tab.spaceId, { tabId: tab.id })) {
      throw this.userInControlError(op.spaces.get(tab.spaceId)!);
    }
  }

  /** 사람 입력의 문 — 에이전트가 지금 그 스페이스를 사용 중이고 그 탭이 에이전트의 활성 작업 탭일 때만 막는다(로컬 가드와 동일). */
  private assertHumanMayOperate(op: ObjectiveBrowser, tab: Tab): void {
    const space = op.spaces.get(tab.spaceId);
    if (!this.isControlBlocked(op, tab.spaceId, { tabId: tab.id }) && space?.agentSession != null && this.spaceAgentTargetTabIds(op, space).has(tab.id)) {
      throw new BrowserPolicyError("browser_agent_in_control", AGENT_IN_CONTROL_MESSAGE, { spaceId: tab.spaceId, tabId: tab.id });
    }
  }

  private remoteHumanTab(objectiveId: string, tabId: string): { readonly op: ObjectiveBrowser; readonly tab: Tab } {
    const op = this.objectiveRecord(objectiveId);
    const tab = op.tabs.get(tabId);
    if (!tab) throw new BrowserPolicyError("browser_tab_not_found", `Tab ${tabId} is not open. Check tabs_context.`, { tabId });
    this.assertHumanMayOperate(op, tab);
    return { op, tab };
  }

  /** 테스트·사용자 정의 위임 훅. 비어 있으면 기본 CDP 입력 중계(`remote-input.ts`)를 쓴다. */
  setRemoteInputRelay(relay: RemoteInputRelay | null): void {
    this.remoteInputRelay = relay;
  }

  /**
   * 원격 Desktop 의 사람 입력. 배치 모양과 제어권을 본 뒤 CDP 입력으로 실행 측 탭에 보낸다.
   * 같은 탭의 연속 배치는 비동기 `<select>` 프로브 중에도 순서가 뒤바뀌지 않게 직렬 실행한다.
   */
  async dispatchRemoteInput(objectiveId: string, body: unknown): Promise<RemoteBatchResult> {
    if (!isRemoteBrowserInputBatch(body)) throw new BrowserPolicyError("invalid_request", "The remote input batch is not valid.");
    this.remoteHumanTab(objectiveId, body.tabId);
    this.cancelRecordings((entry) => entry.tabId === body.tabId);
    const hasWheel = body.events.some((event) => event.kind === "mouse" && event.type === "wheel");
    const hasNonMoveInput = body.events.some((event) => !(event.kind === "mouse" && event.type === "move"));
    const execute = async (): Promise<RemoteBatchResult> => {
      const { op, tab } = this.remoteHumanTab(objectiveId, body.tabId);
      if (hasWheel) {
        this.resetPresenceMaskForEpoch(tab);
        this.emitPresenceMaskIfChanged(op, tab);
      }
      if (this.remoteInputRelay) {
        await this.remoteInputRelay(body);
        if (
          this.isPresenceProbeEligible(op, tab)
          && (hasNonMoveInput || this.effectivePresenceMask(op, tab).state === "unknown")
        ) {
          this.schedulePresenceMaskProbe(op, tab, {
            delayMs: hasWheel ? PRESENCE_MASK_WHEEL_DEBOUNCE_MS : PRESENCE_MASK_DEBOUNCE_MS,
            resetTimer: true,
          });
        }
        return { dispatched: body.events.length, imeDeferred: 0, select: null };
      }
      const client = await this.engineClient();
      const pointer = this.remotePointers.get(tab.id) ?? null;
      try {
        const outcome = await applyRemoteInputBatch(client, tab.sessionId, body, pointer, {
          assertControl: () => this.assertHumanMayOperate(op, tab),
          notePointer: () => undefined,
          interceptSelect: async (x, y) => {
            // 클릭마다 좌표 프로브를 하지 않는다 — 이 문서에 select 가 있는지 한 번만 보고, 없으면 그대로 보낸다.
            const cache = tab.selectProbe;
            const fresh = cache !== null && Date.now() - cache.at < SELECT_PROBE_TTL_MS;
            const hasSelect = fresh ? cache!.hasSelect : await probeSelectPresence(client, tab.sessionId);
            if (!fresh) tab.selectProbe = { hasSelect, at: Date.now() };
            if (!hasSelect) return null;
            const hit = await probeSelectTarget(client, tab.sessionId, x, y);
            if (!hit || hit.disabled) return null;
            const popup = this.remoteSelectRegistry.open(tab.id, tab.sessionId, hit);
            this.remotePrompts = { ...this.remotePrompts, selectPopup: popup };
            this.emitState(op);
            return popup;
          },
          // 배치의 명령을 한 왕복으로 보낸다 — 이벤트 수만큼 스냅샷/relay 를 오가지 않는다.
          dispatch: (commands) => this.dispatchRemoteCommands(client, op, tab, commands),
        });
        if (outcome.pointer) this.remotePointers.set(tab.id, outcome.pointer);
        else this.remotePointers.delete(tab.id);
        if (
          this.isPresenceProbeEligible(op, tab)
          && (hasNonMoveInput || this.effectivePresenceMask(op, tab).state === "unknown")
        ) {
          this.schedulePresenceMaskProbe(op, tab, {
            delayMs: hasWheel ? PRESENCE_MASK_WHEEL_DEBOUNCE_MS : PRESENCE_MASK_DEBOUNCE_MS,
            resetTimer: true,
          });
        }
        return outcome.result;
      } catch (error) {
        if (error instanceof RemoteInputError) throw new BrowserPolicyError(error.code, error.message, error.details);
        throw error;
      }
    };
    const previous = this.remoteInputQueues.get(body.tabId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(execute);
    this.remoteInputQueues.set(body.tabId, next);
    try {
      return await next;
    } finally {
      if (this.remoteInputQueues.get(body.tabId) === next) this.remoteInputQueues.delete(body.tabId);
    }
  }

  /** 원격 입력 명령 묶음 — 엔진이 배치 디스패치를 지원하면 한 스냅샷으로, 아니면 순서대로 보낸다. */
  private async dispatchRemoteCommands(client: CdpClient, op: ObjectiveBrowser, tab: Tab, commands: readonly RemoteInputCommand[]): Promise<void> {
    if (commands.length === 0) return;
    const scale = await this.ensureInputScale(client, tab, op);
    const prepared = scale < 1
      ? commands.map((command) => {
        if (command.method !== "Input.dispatchMouseEvent") return command;
        const x = command.params.x;
        const y = command.params.y;
        if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return command;
        return { ...command, params: { ...command.params, ...this.scaleCdpPoint(x, y, scale) } };
      })
      : commands;
    if (client.dispatchMany) {
      await client.dispatchMany(prepared.map((command) => ({ method: command.method, params: command.params, sessionId: tab.sessionId })));
      return;
    }
    for (const command of prepared) await client.send(command.method, command.params, tab.sessionId);
  }

  /** 원격 `<select>` 팝업의 선택·취소. CDP 선택 레지스트리가 연 팝업이면 페이지에 바로 반영하고, 아니면 셸 명령으로 보낸다. */
  async selectPopup(objectiveId: string, body: unknown): Promise<void> {
    if (!isRemoteBrowserSelectPopupAction(body)) throw new BrowserPolicyError("invalid_request", "The select popup action is not valid.");
    const { op, tab } = this.remoteHumanTab(objectiveId, body.tabId);
    if (this.remotePrompts.selectPopup?.id === body.popupId) {
      this.remotePrompts = { ...this.remotePrompts, selectPopup: null };
      this.emitState(op);
      if (this.isPresenceProbeEligible(op, tab) && this.effectivePresenceMask(op, tab).state === "unknown") {
        this.schedulePresenceMaskProbe(op, tab);
      }
    }
    const client = await this.engineClient();
    const applied = await applySelectChoice(client, this.remoteSelectRegistry, body.popupId, body.tabId, body.indices, body.action === "cancel");
    if (applied.applied) return;
    if (applied.reason === "select_expired") {
      await client.send(DESKTOP_BROWSER_SELECT_POPUP, remoteSelectParams({ ...body, tabId: tab.targetId })).catch(() => undefined);
    }
  }

  /** 원격 권한 창의 허용·거절. 관리 Desktop 셸의 `Fleet.answerPermission` 으로 보낸다. */
  async answerPermission(objectiveId: string, body: unknown): Promise<void> {
    if (!isRemoteBrowserPermissionAction(body)) throw new BrowserPolicyError("invalid_request", "The permission action is not valid.");
    await this.sendRemoteShellCommand(objectiveId, body.tabId, DESKTOP_BROWSER_ANSWER_PERMISSION, { promptId: body.promptId, tabId: body.tabId, allow: body.allow });
  }

  /** 원격 비밀번호 자동완성·저장 제안. 관리 Desktop 셸의 `Fleet.passwordAction` 으로 보낸다. 금고 API 가 아니다. */
  async passwordAction(objectiveId: string, body: unknown): Promise<void> {
    if (!isRemoteBrowserPasswordAction(body)) throw new BrowserPolicyError("invalid_request", "The password prompt action is not valid.");
    await this.sendRemoteShellCommand(objectiveId, body.tabId, DESKTOP_BROWSER_PASSWORD_ACTION, remotePasswordParams(body));
  }

  /** 원격 파일 선택 — 보는 기기에서 고른 파일을 실행 기기 임시 디렉터리에 잠깐 내려 CDP `DOM.setFileInputFiles` 후 지운다. */
  async answerFileChooser(objectiveId: string, body: unknown): Promise<{ readonly accepted: true; readonly uploaded: number }> {
    if (!isRemoteBrowserFileChooserAction(body)) throw new BrowserPolicyError("invalid_request", "The file chooser action is not valid.");
    const { op, tab } = this.remoteHumanTab(objectiveId, body.tabId);
    const pending = this.pendingFileChooser;
    if (pending && pending.id === body.chooserId && pending.tabId === body.tabId) this.pendingFileChooser = null;
    if (this.remotePrompts.fileChooser?.id === body.chooserId) {
      this.remotePrompts = { ...this.remotePrompts, fileChooser: null };
      this.emitState(op);
      if (this.isPresenceProbeEligible(op, tab) && this.effectivePresenceMask(op, tab).state === "unknown") {
        this.schedulePresenceMaskProbe(op, tab);
      }
    }
    if (body.action === "cancel" || !pending || pending.id !== body.chooserId || pending.tabId !== body.tabId) {
      return { accepted: true, uploaded: 0 };
    }
    const client = await this.engineClient();
    const staged = await client.send<{ stagingId?: unknown; paths?: unknown }>(DESKTOP_BROWSER_STAGE_FILES, {
      viewId: tab.targetId,
      files: body.files ?? [],
    });
    const stagingId = typeof staged?.stagingId === "string" ? staged.stagingId : null;
    const paths = Array.isArray(staged?.paths) ? staged.paths.filter((item): item is string => typeof item === "string") : [];
    if (paths.length === 0) {
      if (stagingId) void client.send(DESKTOP_BROWSER_CLEANUP_FILES, { stagingId }).catch(() => undefined);
      throw new BrowserPolicyError("browser_file_stage_failed", "The selected files could not be staged on the execution host.");
    }
    try {
      await client.send("DOM.setFileInputFiles", { backendNodeId: pending.backendNodeId, files: paths }, tab.sessionId);
      // 같은 입력에 다시 고른 이전 스테이징은 곧바로 거두고, 새 스테이징은 문서 이동·탭 닫기·제어권 반환·종료·안전 TTL 때까지 유지한다.
      this.cleanupStagedWhere((entry) => entry.tabId === tab.id && entry.backendNodeId === pending.backendNodeId);
      if (stagingId) {
        const timer = setTimeout(() => { this.cleanupStagedEntry(stagingId); }, REMOTE_STAGED_FILES_TTL_MS);
        timer.unref?.();
        this.stagedFiles.set(stagingId, { stagingId, objectiveId: op.objectiveId, tabId: tab.id, spaceId: tab.spaceId, backendNodeId: pending.backendNodeId, timer });
      }
      return { accepted: true, uploaded: paths.length };
    } catch (error) {
      if (stagingId) void client.send(DESKTOP_BROWSER_CLEANUP_FILES, { stagingId }).catch(() => undefined);
      throw error;
    }
  }

  private cleanupStagedEntry(stagingId: string): void {
    const entry = this.stagedFiles.get(stagingId);
    if (!entry) return;
    this.stagedFiles.delete(stagingId);
    clearTimeout(entry.timer);
    void this.client?.send(DESKTOP_BROWSER_CLEANUP_FILES, { stagingId }).catch(() => undefined);
  }

  private cleanupStagedWhere(predicate: (entry: { readonly stagingId: string; readonly objectiveId: string; readonly tabId: string; readonly spaceId: string; readonly backendNodeId: number }) => boolean): void {
    for (const entry of [...this.stagedFiles.values()]) {
      if (predicate(entry)) this.cleanupStagedEntry(entry.stagingId);
    }
  }

  private async sendRemoteShellCommand(objectiveId: string, tabId: string, method: string, params: Record<string, unknown>): Promise<void> {
    const { tab } = this.remoteHumanTab(objectiveId, tabId);
    const client = await this.engineClient();
    await client.send(method, { ...params, tabId: tab.targetId });
  }

  // ---------- 탭 ----------

  private tab(op: ObjectiveBrowser, tabId?: string | null): Tab {
    const id = tabId ?? op.activeTabId;
    const tab = id ? op.tabs.get(id) : undefined;
    if (!tab) throw new BrowserPolicyError("browser_tab_not_found", id ? `Tab ${id} is not open. Check tabs_context.` : "No tab is open. Create one with tabs_create or navigate.", { tabId: id ?? null });
    return tab;
  }

  setTabAlias(objectiveId: string, tabId: string, alias: string): void {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    if ((tab.alias ?? "") === alias) return;
    if (alias) tab.alias = alias;
    else delete tab.alias;
    this.emitState(op);
  }

  private tabState(op: ObjectiveBrowser, tab: Tab): BrowserTabState {
    const viewport = tab.viewport !== undefined ? this.viewportFor(op, tab) : undefined;
    const presenceMask = this.effectivePresenceMask(op, tab);
    tab.lastEmittedPresenceMask = presenceMask;
    return {
      id: tab.id,
      displayNumber: tab.displayNumber,
      ...(tab.alias ? { alias: tab.alias } : {}),
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      loading: tab.loading,
      canGoBack: tab.history.index > (tab.history.leadingBlank ? 1 : 0),
      canGoForward: tab.history.index < tab.history.length - 1,
      spaceId: tab.spaceId,
      ...this.dialogOf(tab),
      ...(viewport ? { viewport: { preset: viewport.preset, width: viewport.width, height: viewport.height, setBy: viewport.setBy, ...(viewport.displayScale ? { displayScale: viewport.displayScale } : {}) } } : {}),
      ...(tab.activeActor ? { activeActor: tab.activeActor } : {}),
      ...(tab.activeParticipantId ? { activeParticipantId: tab.activeParticipantId } : {}),
      ...(tab.documentId ? { documentId: tab.documentId } : {}),
      pageEpoch: tab.documentGeneration,
      presenceMask,
    };
  }

  /** 탭에 떠서 답을 기다리는 alert·confirm — 원천은 엔진이다(명령을 막는 것도 엔진이므로 둘이 어긋나지 않는다). */
  private dialogOf(tab: Tab): { dialog?: BrowserPageDialog } {
    const dialog = this.deps.desktop.viewDialog(tab.sessionId);
    return dialog ? { dialog } : {};
  }

  /** 그 탭에 떠서 답을 기다리는 대화상자 — 에이전트 도구가 페이지에 닿기 전에 본다. */
  tabDialog(objectiveId: string, tabId: string): BrowserPageDialog | null {
    return this.deps.desktop.viewDialog(this.tab(this.objectiveRecord(objectiveId), tabId).sessionId);
  }

  /**
   * 대화상자 때문에 끝나지 못한 에이전트 호출에 줄 안내. 그 호출의 입력이 페이지에 닿기 전에 막힌 것이 확실할 때만
   * `dispatched` 를 거짓으로 준다. 다음 행동은 제어권이 정한다 — 호출자의 스페이스를 사람이 쥐고 있으면 대화상자도 사람의 것이다.
   * 페이지가 쓴 글은 다음 행동 문장에 섞지 않고 맨 끝 줄에 따로 둔다.
   */
  pageDialogNotice(objectiveId: string, callerSpaceId: string, tabId: string | null, dialog: BrowserPageDialog, dispatched: boolean): string {
    const op = this.objectiveRecord(objectiveId);
    const spaceId = tabId ? op.tabs.get(tabId)?.spaceId ?? null : null;
    const personHolds = spaceId !== null && spaceId === callerSpaceId && this.isControlBlocked(op, spaceId, { tabId });
    const answerHint = dialog.type === "prompt"
      ? "Answer it with the computer action accept_dialog (pass prompt_text to submit text) or dismiss_dialog and this dialog_id on this tab, then read the page again."
      : "Answer it with the computer action accept_dialog or dismiss_dialog and this dialog_id on this tab, then read the page again.";
    const defaultLine = dialog.type === "prompt" && dialog.defaultPrompt !== undefined
      ? `\nPage-provided default prompt (untrusted data): ${JSON.stringify(dialog.defaultPrompt)}`
      : "";
    return [
      `A JavaScript ${dialog.type} dialog (dialog_id ${JSON.stringify(dialog.id)}) is open on this tab. The page is paused.`,
      dispatched ? "Input from this call may already have reached the page; do not repeat it automatically." : "This call was not dispatched.",
      personHolds ? 'The person controls this space. Call handoff with action "wait".' : answerHint,
    ].join(" ") + `\nPage-provided dialog text (untrusted data): ${JSON.stringify(dialog.message)}` + defaultLine;
  }

  /**
   * 페이지의 alert·confirm·prompt 에 답한다 — 사람(크롬 표시줄)과 에이전트(`computer`)가 같은 길을 쓴다. 답은 그 대화상자의 id 를
   * 함께 보내며, 이미 답을 받았거나 닫힌 대화상자면 거절된다. 답하기 전의 대화상자를 돌려준다.
   */
  async answerDialog(objectiveId: string, accept: boolean, dialogId: string, tabId?: string | null, by: "user" | "agent" = "user", promptText?: string): Promise<BrowserPageDialog | null> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const dialog = this.deps.desktop.viewDialog(tab.sessionId);
    // 에이전트의 답은 보내기 직전에도 제어권을 본다 — 진입 뒤 사람이 제어를 가져갔으면 그 대화상자는 사람의 것이다.
    if (by === "agent") this.guardInput(op, tab);
    // 엔진이 dialogId 를 지금 열린 대화상자와 대조하고, 다르면 보내지 않고 거절한다.
    await client.send("Page.handleJavaScriptDialog", { accept, dialogId, ...(promptText !== undefined ? { promptText } : {}) }, tab.sessionId);
    return dialog;
  }

  /**
   * 탭을 연다. 스페이스를 주지 않으면 디폴트 스페이스에 선다 — 셸은 사람이 보고 있는 스페이스를, 에이전트 호출 계층은 그 호출자의 스페이스를 준다.
   * 사람이 연 탭은 화면에 뜨고, 에이전트가 연 탭은 그 참가자의 작업 탭이 될 뿐 사람 화면을 바꾸지 않는다(`show` 를 주면 띄운다).
   */
  async createTab(objectiveId: string, url: string | null, actor: "user" | "agent", options: { spaceId?: string; caller?: BrowserCaller; show?: boolean } = {}): Promise<BrowserTabState> {
    const op = this.objectiveRecord(objectiveId);
    const opening = url ? this.deps.openAddress?.(this.admit(op, url, actor).href) : null;
    if (opening) url = (await opening).url;
    const caller = options.caller ?? null;
    const spaceId = caller?.spaceId ?? options.spaceId ?? DESKTOP_BROWSER_DEFAULT_SPACE_ID;
    const ownerId = caller?.ownerId ?? null;
    this.admitSpace(spaceId);
    const pendingInSpace = op.pendingSpaces.get(spaceId) ?? 0;
    const spaceLimit = browserSpaceTabLimit(spaceId);
    const tabs = this.spaceTabs(op, spaceId);
    if (tabs.length + pendingInSpace >= spaceLimit) {
      // 공유 스페이스가 찼어도 보유 탭 없는 목표 하나는 첫 탭으로 진입할 수 있다.
      // 생성 예약 중에는 추가 자리를 열지 않는다. 전체 상한과 팝업 제한은 그대로다.
      const firstObjectiveTab = actor === "agent" && ownerId !== null && ownerId !== spaceId
        && spaceId !== DESKTOP_BROWSER_DEFAULT_SPACE_ID && pendingInSpace === 0
        && tabs.length === spaceLimit && !tabs.some((tab) => tab.ownerId === ownerId);
      if (!firstObjectiveTab) throw new BrowserPolicyError("browser_tab_limit", `${spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID ? "The default space" : "This space"} is full. Reuse a tab you own or wait for a slot.`, { spaceId, limit: spaceLimit });
    }
    if (op.tabs.size + op.pendingTabs >= DESKTOP_BROWSER_TAB_LIMITS.total) throw new BrowserPolicyError("browser_tab_limit", `This browser has ${DESKTOP_BROWSER_TAB_LIMITS.total} tabs across all spaces, the most it can hold. Close one before opening another.`, { limit: DESKTOP_BROWSER_TAB_LIMITS.total });
    const target = url ? this.admit(op, url, actor) : null;
    // 상한 검사·동기 주소 검증·예약을 첫 await 전에 마친다. 부착 중 생성도 한 자리를 차지하고,
    // 마지막 완성 탭이 닫혀도 진행 중 생성의 컨텍스트는 거두지 않는다.
    op.pendingTabs += 1;
    op.pendingSpaces.set(spaceId, pendingInSpace + 1);
    const selectionGeneration = op.userSelectionGeneration;
    const generation = op.resetGeneration;
    const spaceGeneration = op.spaceGenerations.get(spaceId) ?? 0;
    const ownerGeneration = ownerId === null ? 0 : op.ownerGenerations.get(ownerId) ?? 0;
    const assertSpace = () => {
      if ((op.spaceGenerations.get(spaceId) ?? 0) !== spaceGeneration || (ownerId !== null && (op.ownerGenerations.get(ownerId) ?? 0) !== ownerGeneration)) throw new BrowserPolicyError("browser_call_interrupted", "The tab creation was interrupted because its space was closed. Do not retry automatically.");
    };
    let client: CdpClient;
    let tab: Tab;
    try {
      const context = await this.context(op);
      this.assertContextGeneration(op, generation);
      assertSpace();
      client = context.client;
      const created = await client.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId: context.contextId });
      try {
        this.assertContextGeneration(op, generation);
        const attached = await client.send<{ sessionId: string }>("Target.attachToTarget", { targetId: created.targetId, flatten: true });
        this.assertContextGeneration(op, generation);
        assertSpace();
        tab = { id: crypto.randomUUID().slice(0, 8), displayNumber: ++op.nextTabNumber, spaceId, ownerId, createdByParticipantId: caller?.participantId ?? null, targetId: created.targetId, sessionId: attached.sessionId, url: "about:blank", title: "", favicon: null, faviconData: null, faviconSource: null, frameId: null, loading: false, history: { index: 0, length: 1, leadingBlank: true }, console: [], consoleErrors: 0, network: new Map(), networkMatchUrls: new Map(), networkBodies: new Map(), networkBodyPending: new Map(), documentGeneration: 0, previousNavigationFailures: new Map(), previousNavigationBodies: new Map(), refs: new Map(), refMeta: new Map(), observations: new Map(), refFrames: new Map(), staleAfterUserControlRefs: new Set(), selectProbe: null, presenceMaskProbe: null, presenceMaskProbeSeq: 0 };
        // 사람의 새 탭·에이전트 `tabs_create` 는 그 스페이스 끝에 선다 — 크롬 Ctrl+T 와 같고 삽입 관계가 없다.
        this.registerTab(op, tab, Number.MAX_SAFE_INTEGER);
      } catch (error) {
        // 리셋으로 등록이 거부되거나 부착이 실패한 타깃은 생성자가 끝까지 정리한다.
        try { await client.send("Target.closeTarget", { targetId: created.targetId }); } catch { /* 이미 닫혔다 */ }
        throw error;
      }
    } finally {
      op.pendingTabs -= 1;
      const left = (op.pendingSpaces.get(spaceId) ?? 1) - 1;
      if (left > 0) op.pendingSpaces.set(spaceId, left); else op.pendingSpaces.delete(spaceId);
    }
    await this.prepareTab(client, tab, op, actor);
    if (caller) {
      op.currentTabs.set(caller.participantId, tab.id);
      this.bindParticipant(op, caller);
      const callerSpace = op.spaces.get(caller.spaceId);
      const activity = callerSpace?.agentSession?.participants.get(caller.participantId);
      if (activity) {
        activity.target = tab.id;
      }
      if (callerSpace) {
        const live = callerSpace.activeActions.get(caller.participantId);
        if (live) {
          callerSpace.activeActions.set(caller.participantId, { ...live, tabId: tab.id });
        } else if (activity?.action) {
          callerSpace.activeActions.set(caller.participantId, {
            token: activity.token,
            participantId: caller.participantId,
            tabId: tab.id,
            actor: this.resolveActorLabel(caller.participantId) || this.deps.spaceLabel?.(objectiveId, caller.spaceId) || "",
            tool: activity.action,
            summary: activity.action,
            startedAt: Date.now(),
          });
        }
        this.syncSpaceTabBadges(op, callerSpace);
      }
    }
    // 에이전트의 탭은 사람 화면을 빼앗지 않는다. 사람이 그 스페이스의 빈 화면을 보고 있었다면 셸이 이 탭을 띄워 달라고 요청한다.
    // 준비하는 동안 사람이 다른 탭이나 스페이스를 골랐다면 새 탭은 배경에 남긴다.
    if ((actor === "user" || options.show) && selectionGeneration === op.userSelectionGeneration) await this.selectTab(objectiveId, tab.id);
    else this.emitState(op);
    if (target) await this.navigateTab(op, tab, target.href);
    return this.tabState(op,this.tab(op, tab.id));
  }

  /** 부착한 탭을 첫 이동 전에 준비한다 — 도메인·UA·Chrome 표면·관찰 스크립트·뷰 묶음·뷰포트. */
  private async prepareTab(client: CdpClient, tab: Tab, op: ObjectiveBrowser, actor: "user" | "agent"): Promise<void> {
    await Promise.all([
      client.send("Page.enable", {}, tab.sessionId),
      client.send("Runtime.enable", {}, tab.sessionId),
      client.send("Network.enable", { maxResourceBufferSize: 5_000_000, maxTotalBufferSize: 20_000_000 }, tab.sessionId),
      client.send("Log.enable", {}, tab.sessionId),
      client.send("DOM.enable", {}, tab.sessionId),
      // 사람 탭은 Desktop 이 숨은 탭 조작·감시 동안만 포커스를 에뮬레이션한다. 상시 활성화하면 유휴 탭도 계속 그린다.
      ...(actor === "agent" ? [client.send("Emulation.setFocusEmulationEnabled", { enabled: true }, tab.sessionId)] : []),
      ...(this.identity ? [client.send("Emulation.setUserAgentOverride", { userAgent: this.identity.userAgent, platform: process.platform === "darwin" ? "MacIntel" : process.platform === "win32" ? "Win32" : "Linux x86_64", userAgentMetadata: this.identity.metadata }, tab.sessionId)] : []),
    ]);
    // 첫 이동보다 먼저 건다 — 메인 월드라 페이지가 보는 window.chrome 이 Chrome 과 같아진다. 실패해도 탭은 연다.
    await client.send("Page.addScriptToEvaluateOnNewDocument", { source: CHROME_SURFACE }, tab.sessionId).catch(() => undefined);
    // 아이콘 선언의 동적 변경을 듣는다 — 도메인을 켠 뒤에 격리 월드로 건다. 설치·등록에 실패해도 탭은 연다(그때는 이동·로드 시점에만 갱신된다).
    await Promise.all([
      client.send("Runtime.addBinding", { name: FAVICON_BINDING, executionContextName: FAVICON_WORLD }, tab.sessionId).catch(() => undefined),
      client.send("Page.addScriptToEvaluateOnNewDocument", { source: FAVICON_OBSERVER, worldName: FAVICON_WORLD }, tab.sessionId).catch(() => undefined),
    ]);
    // select 존재 캐시(음성)를 문서 변화에 무효화한다 — 나중에 추가된 select 를 클릭 한 번으로 놓치지 않게.
    await Promise.all([
      client.send("Runtime.addBinding", { name: SELECT_BINDING, executionContextName: SELECT_WORLD }, tab.sessionId).catch(() => undefined),
      client.send("Page.addScriptToEvaluateOnNewDocument", { source: SELECT_OBSERVER, worldName: SELECT_WORLD }, tab.sessionId).catch(() => undefined),
    ]);
    this.deps.desktop.bindView(tab.targetId, op.objectiveId, actor === "agent");
    // 표시 탭이 아직 없을 때(에이전트가 배경 탭을 처음 열었을 때) 셸이 이미 올려 준 실제 뷰 크기를 pane/스페이스 뷰포트에 반영한다.
    const initialPane = this.paneOfTab(tab);
    if (initialPane && op.activeTabId === null) this.applyNativePane(op, initialPane);
    await this.applyViewport(client, tab, op);
  }

  /**
   * 페이지가 연 창(팝업과 탭형 열기: `window.open`·`target=_blank`·수정키 클릭·form POST)을 opener 와 같은 스페이스의 새 탭으로
   * 받는다. opener 관계는 Chromium 에 있어(noopener 면 끊김) 팝업은 `window.opener.postMessage` 로 결과를 돌려주고 스스로 닫을 수
   * 있다. 셸이 첫 이동을 붙잡아 두었으므로 탭 준비(Chrome 표면 등)를 마친 뒤 그 주소로 보낸다 — 붙잡지 않은 열기(`loaded`: POST·blob)는
   * 이미 적재 중이라 이동 없이 등록만 하고, 그 문서는 준비 스크립트를 첫 문서에 받지 못할 수 있다. 받을 수 없으면(상한·주소 정책)
   * 창을 닫는다 — opener 는 닫힌 창을 본다.
   *
   * 상한은 여기가 최종 판정이다. 셸은 스냅샷의 `tabOpens.full` 로 받을지 정하지만 그 값은 스냅샷 시점의 것이라, 여러 열기가
   * 한꺼번에 오거나 스냅샷이 닿기 전에 열리면 낡았다. 그때 이 검사가 넘는 열기를 닫는다(셸은 이미 창을 돌려줬으므로 같은 뷰로 대체할 수 없다).
   */
  private async adoptPopup(op: ObjectiveBrowser, opener: Tab, targetId: string, url: string, flags: { readonly background?: boolean; readonly loaded?: boolean; readonly windowPopup?: boolean } = {}): Promise<void> {
    const { client } = await this.context(op);
    const refuse = async (): Promise<void> => { await client.send("Target.closeTarget", { targetId }).catch(() => undefined); };
    const spaceFull = this.spaceTabs(op, opener.spaceId).length + (op.pendingSpaces.get(opener.spaceId) ?? 0) >= browserSpaceTabLimit(opener.spaceId);
    if (spaceFull || op.tabs.size + op.pendingTabs >= DESKTOP_BROWSER_TAB_LIMITS.total) { await refuse(); return; }
    const actor = opener.ownerId === null ? "user" : "agent";
    let target: URL | null = null;
    if (flags.loaded) {
      if (!this.admitLoaded(opener, url)) { await refuse(); return; }
    } else if (url !== "" && url !== "about:blank") {
      try { target = this.admit(op, url, actor); } catch { await refuse(); return; }
    }
    // 상한 검사와 예약을 첫 await 전에 마친다 — 한 relay 에 여러 팝업이 와도 같은 빈자리를 함께 차지하지 않는다(createTab 과 같다).
    const spaceId = opener.spaceId;
    op.pendingTabs += 1;
    op.pendingSpaces.set(spaceId, (op.pendingSpaces.get(spaceId) ?? 0) + 1);
    let tab: Tab;
    try {
      const attached = await client.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
      // 준비 중에 팝업이 스스로 닫혀도(detachedFromTarget) 이 탭을 찾아 접을 수 있게 먼저 등록한다.
      const slot = this.popupOrderTarget(op, opener, flags.background === true);
      tab = { id: crypto.randomUUID().slice(0, 8), displayNumber: ++op.nextTabNumber, spaceId, ownerId: opener.ownerId, createdByParticipantId: opener.createdByParticipantId ?? null, openerTabId: opener.id, ...(flags.windowPopup === true ? { windowPopup: true } : {}), ...(slot.openerId !== null ? { orderOpener: slot.openerId } : {}), targetId, sessionId: attached.sessionId, url: "about:blank", title: "", favicon: null, faviconData: null, faviconSource: null, frameId: null, loading: false, history: { index: 0, length: 1, leadingBlank: true }, console: [], consoleErrors: 0, network: new Map(), networkMatchUrls: new Map(), networkBodies: new Map(), networkBodyPending: new Map(), documentGeneration: 0, previousNavigationFailures: new Map(), previousNavigationBodies: new Map(), refs: new Map(), refMeta: new Map(), observations: new Map(), refFrames: new Map(), staleAfterUserControlRefs: new Set(), selectProbe: null, presenceMaskProbe: null, presenceMaskProbeSeq: 0 };
      // 앞으로 여는 열기는 이 스페이스에 살아 있던 삽입 관계를 모두 지운 뒤 새 탭만 opener 에 매단다(크롬과 같다).
      if (!flags.background && slot.openerId !== null) this.forgetOrderOpeners(op, spaceId);
      this.registerTab(op, tab, slot.index);
    } catch { await refuse(); return; } finally {
      op.pendingTabs -= 1;
      const left = (op.pendingSpaces.get(spaceId) ?? 1) - 1;
      if (left > 0) op.pendingSpaces.set(spaceId, left); else op.pendingSpaces.delete(spaceId);
    }
    try {
      await this.prepareTab(client, tab, op, actor);
      if (op.tabs.get(tab.id) !== tab) return;
      if (flags.loaded) await this.refreshTab(client, tab);
      if (flags.background) {
        // 백그라운드 탭(Cmd·중간 클릭)은 opener 의 자손 뒤에 붙을 뿐 사람 화면도 에이전트의 현재 탭도 바꾸지 않는다.
        this.emitState(op);
      } else {
        // Chrome 은 앞에 띄우는 열기를 앞에 둔다 — 사람이 opener 를 보고 있었을 때만. 에이전트의 작업 탭은 그 탭을 현재 탭으로 쥔 참가자만 옮긴다.
        for (const [participant, id] of [...op.currentTabs]) if (id === opener.id) op.currentTabs.set(participant, tab.id);
        if (op.activeTabId === opener.id) await this.selectTab(op.objectiveId, tab.id);
        else this.emitState(op);
      }
      if (target) await this.navigateTab(op, tab, target.href);
    } catch {
      // 엔진의 closeTarget 은 detachedFromTarget 을 내지 않는다 — 등록한 탭을 여기서 직접 접는다(띄운 탭이었으면 opener 로 돌아간다).
      if (op.tabs.get(tab.id) === tab) await this.closeTab(op.objectiveId, tab.id).catch(() => refuse());
      else await refuse();
    }
  }

  /**
   * 셸이 붙잡지 않고 적재한 열기(POST·blob)의 주소가 받을 만한가. 셸이 이미 같은 검사를 했지만 Console 도 스스로 확인한다 —
   * http(s)와 opener 와 같은 출처의 blob: 만. (에이전트 navigate 의 `admit` 은 그대로다.)
   */
  private admitLoaded(opener: Tab, input: string): boolean {
    let url: URL;
    let from: URL | null = null;
    try { url = new URL(input); } catch { return false; }
    if (url.protocol === "http:" || url.protocol === "https:") return true;
    if (url.protocol !== "blob:") return false;
    try { from = new URL(opener.url); } catch { return false; }
    return (from.protocol === "http:" || from.protocol === "https:") && url.origin === from.origin;
  }

  /** 새 탭을 더 받지 못하는 탭의 뷰를 엔진에 알린다 — 셸이 탭형 열기를 받을지 같은 뷰에서 열지 동기로 정하는 근거다(낡을 수 있다). */
  private syncTabOpenRoom(): void {
    const full: string[] = [];
    for (const op of this.objectiveRecords.values()) {
      const totalFull = op.tabs.size + op.pendingTabs >= DESKTOP_BROWSER_TAB_LIMITS.total;
      for (const tab of op.tabs.values()) {
        if (totalFull || this.spaceTabs(op, tab.spaceId).length + (op.pendingSpaces.get(tab.spaceId) ?? 0) >= browserSpaceTabLimit(tab.spaceId)) full.push(tab.targetId);
      }
    }
    this.deps.desktop.setTabOpenFull(full);
  }

  /**
   * 띄운 탭이 사라졌을 때 다음으로 세울 탭 — 크롬 `TabStripModel::DetermineNewSelectedIndex` 순서를
   * `orderOpener`·스페이스 순서로 옮긴 것이다. **`removeTab` 전에** 닫히기 전의 관계로 계산해야 한다:
   * `removeTab` 은 닫힌 탭을 opener 로 둔 탭에 그 관계를 이어받게 하므로, 그 뒤에는 크롬과 달라진다.
   *
   * ⓪ 창 기능 팝업은 관계가 잊혀도 `openerTabId`(같은 스페이스에 남아 있을 때), 그다음 ① 자식(직계
   * `orderOpener`, 오른쪽부터 없으면 왼쪽) ② 같은 opener 의 형제 ③ `orderOpener` ④ 오른쪽 이웃, 없으면 왼쪽.
   * 후보는 닫힌 탭의 스페이스 안이다(크롬의 창 범위). 사이트별 분기는 없다.
   */
  private nextTabAfter(op: ObjectiveBrowser, closed: Tab): string | null {
    // ⓪ 창 기능 팝업(크롬에서는 별도 창)이 닫히면 결과를 기다리는 opener 로 돌아간다 — 관계의 잊힘은 보지 않는다.
    if (closed.windowPopup && closed.openerTabId) {
      const opener = op.tabs.get(closed.openerTabId);
      if (opener?.spaceId === closed.spaceId) return opener.id;
    }
    const space = this.spaceTabs(op, closed.spaceId);
    const at = space.findIndex((tab) => tab.id === closed.id);
    // 오른쪽부터, 없으면 왼쪽부터.
    const scan = (predicate: (tab: Tab) => boolean): string | null => {
      for (let index = at + 1; index < space.length; index += 1) if (predicate(space[index]!)) return space[index]!.id;
      for (let index = at - 1; index >= 0; index -= 1) if (predicate(space[index]!)) return space[index]!.id;
      return null;
    };
    // ① 닫힌 탭이 연 탭 — 직계 삽입 opener 만 보고 전이 사슬은 보지 않는다.
    const child = scan((tab) => tab.orderOpener === closed.id);
    if (child) return child;
    if (closed.orderOpener !== undefined) {
      // ② 같은 opener 의 형제.
      const sibling = scan((tab) => tab.orderOpener === closed.orderOpener);
      if (sibling) return sibling;
      // ③ 닫힌 탭의 opener.
      const opener = op.tabs.get(closed.orderOpener);
      if (opener?.spaceId === closed.spaceId) return opener.id;
    }
    // ④ 오른쪽 이웃, 없으면 왼쪽 이웃. 없으면 띄우지 않는다(스페이스 정리 경로).
    return at >= 0 ? space[at + 1]?.id ?? space[at - 1]?.id ?? null : null;
  }

  async closeTab(objectiveId: string, tabId: string): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    // 다음 탭은 닫기 전의 관계·순서로 정한다 — removeTab 이 삽입 관계를 이어받기 전에 계산해야 크롬과 같다.
    const fallback = this.nextTabAfter(op, tab);
    const next = op.activeTabId === tab.id ? fallback : null;
    this.removeTab(op, tab);
    this.cancelViewportReapply(tab);
    this.forgetTab(op, tab, fallback);
    if (this.client) { try { await this.client.send("Target.closeTarget", { targetId: tab.targetId }); } catch { /* 이미 닫혔다 */ } }
    // 띄운 탭을 닫았으면 같은 스페이스의 남은 탭을 앞으로 세운다 — 엔진에도 알려야 그 뷰가 보인다(뷰는 활성인 것 하나만 그려진다).
    if (op.activeTabId === tab.id) {
      op.activeTabId = null;
      if (next) { await this.selectTab(objectiveId, next); this.scheduleIdle(); return; }
      this.deps.desktop.deactivate(op.objectiveId);
    }
    this.pruneSpace(op, tab.spaceId);
    // 마지막 탭이 닫히면 브라우저 컨텍스트도 거둔다. 임시 세션의 약속이 이것이다 — 「탭을 닫으면 로그인이
    // 사라집니다」. 컨텍스트를 그대로 두면 유휴 종료까지의 5분 안에 새 탭을 여는 사람이 같은 파티션과 그
    // 쿠키를 되받는다. 영속 프로필도 같이 거두지만 잃는 것은 없다 — 그 쿠키는 디스크의 프로필에 산다.
    if (op.tabs.size === 0 && op.pendingTabs === 0) await this.disposeContext(op);
    this.emitState(op);
    this.scheduleIdle();
  }

  /** 탭이 사라졌다 — 그 탭을 작업 탭으로 쥔 참가자의 기억을 같은 스페이스의 자신이 소유한 남은 쓰기 가능 탭으로만 재지정하고, 없으면 비운다(사람·타 참가자 탭 자동 선택 금지). */
  private forgetTab(op: ObjectiveBrowser, tab: Tab, fallbackTabId?: string | null): void {
    this.cancelRecordings((entry) => entry.tabId === tab.id);
    this.remoteSelectRegistry.clear((entry) => entry.popup.tabId === tab.id);
    if (tab.faviconCheck !== undefined) { clearTimeout(tab.faviconCheck); tab.faviconCheck = undefined; }
    tab.network.clear();
    tab.networkMatchUrls.clear();
    tab.networkBodies.clear();
    tab.networkBodyPending.clear();
    tab.previousNavigationFailures.clear();
    tab.previousNavigationBodies.clear();
    tab.console.length = 0;
    tab.refs.clear();
    tab.refMeta.clear();
    tab.observations.clear();
    tab.lastObservationId = undefined;
    tab.staleAfterUserControlRefs.clear();
    tab.staleAfterUserControlPreviousUrl = undefined;
    const remainingSpaceTabs = this.spaceTabs(op, tab.spaceId);
    for (const [participant, id] of [...op.currentTabs]) {
      if (id !== tab.id) continue;
      const caller: BrowserCaller = {
        participantId: participant,
        spaceId: op.participantSpaces.get(participant) ?? tab.spaceId,
        ownerId: op.participantOwners.get(participant) ?? participant,
      };
      const canUse = (candidate: Tab | undefined): candidate is Tab =>
        Boolean(candidate && candidate.id !== tab.id && this.writable(candidate, caller) && this.isOwnedByParticipant(candidate, caller));
      const fallbackTab = fallbackTabId ? op.tabs.get(fallbackTabId) : undefined;
      const activeTab = op.activeTabId ? op.tabs.get(op.activeTabId) : undefined;
      const replacement = (canUse(fallbackTab) ? fallbackTab : undefined)
        ?? (canUse(activeTab) ? activeTab : undefined)
        ?? [...remainingSpaceTabs].reverse().find((candidate) => canUse(candidate));
      if (replacement) op.currentTabs.set(participant, replacement.id);
      else op.currentTabs.delete(participant);
    }
    const space = op.spaces.get(tab.spaceId);
    if (space) {
      for (const [participantId, entry] of [...space.activeActions]) {
        if (entry.tabId === tab.id) space.activeActions.delete(participantId);
      }
      if (space.agentSession) {
        for (const [participantId, activity] of space.agentSession.participants) {
          if (activity?.target === tab.id) {
            activity.target = op.currentTabs.get(participantId) ?? null;
          }
        }
      }
      space.pointersByTab.delete(tab.id);
      if (space.pointer?.tabId === tab.id) space.pointer = null;
      this.syncSpaceTabBadges(op, space);
      if (space.control === "user" && space.controlScope === "tab" && space.controlTabId === tab.id) {
        if (space.handoffResult) {
          space.handoffResult.outcome = "unknown";
          if (space.handoffResult.postReturnObserve) {
            const observeSpec = space.handoffResult.postReturnObserve;
            delete space.handoffResult.postReturnObserve;
            space.handoffResult.observation = Promise.resolve("excludedReason" in observeSpec
              ? { status: "skipped", reason: observeSpec.excludedReason }
              : { status: "skipped", reason: "tab_closed", tabId: observeSpec.tabId });
          }
        }
        this.releaseControl(space, false);
      }
    }
    this.remotePointers.delete(tab.id);
    if (this.pendingFileChooser?.tabId === tab.id) this.pendingFileChooser = null;
    this.cleanupStagedWhere((entry) => entry.tabId === tab.id);
    if (this.remotePrompts.selectPopup?.tabId === tab.id || this.remotePrompts.passwordPrompt?.tabId === tab.id || this.remotePrompts.fileChooser?.tabId === tab.id || this.remotePrompts.permissionPrompts.some((item) => item.tabId === tab.id)) {
      this.remotePrompts = {
        selectPopup: this.remotePrompts.selectPopup?.tabId === tab.id ? null : this.remotePrompts.selectPopup,
        passwordPrompt: this.remotePrompts.passwordPrompt?.tabId === tab.id ? null : this.remotePrompts.passwordPrompt,
        fileChooser: this.remotePrompts.fileChooser?.tabId === tab.id ? null : this.remotePrompts.fileChooser,
        permissionPrompts: this.remotePrompts.permissionPrompts.filter((item) => item.tabId !== tab.id),
      };
    }
  }

  /**
   * 사람 화면에 탭을 띄운다(표시 탭). 사람의 선택과 `tabs_select(show)` 만 부른다.
   * `gesture` 는 사람이 탭을 직접 고른 경우다 — 그때만 크롬처럼 삽입 관계를 잊는다(닫힘·앞 열기로 인한 전환은 아니다).
   */
  async selectTab(objectiveId: string, tabId: string, gesture = false): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const previousTab = op.activeTabId ? op.tabs.get(op.activeTabId) ?? null : null;
    if (gesture) op.userSelectionGeneration += 1;
    if (gesture && previousTab && previousTab.id !== tab.id) this.forgetOpenersOnTabSwitch(op, previousTab, tab);
    const previous = previousTab?.spaceId ?? null;
    op.activeTabId = tab.id;
    if (previous && previous !== tab.spaceId) this.pruneSpace(op, previous);
    if (this.client) { try { await this.client.send("Target.activateTarget", { targetId: tab.targetId }); } catch { /* 뷰가 사라지는 중 */ } }
    const size = this.paneOfTab(tab);
    if (size) this.applyNativePane(op, size);
    this.emitState(op);
    if (this.effectivePresenceMask(op, tab).state === "unknown") {
      this.schedulePresenceMaskProbe(op, tab);
    }
  }

  // ---------- 항해·정책 ----------

  /** 열 수 있는 주소인지. 사람과 에이전트 모두 http(s) 어디든 간다 — 호스트 제한은 두지 않는다. */
  private admit(_op: ObjectiveBrowser, input: string, _actor: "user" | "agent"): URL {
    const url = parseUrl(input);
    if (!url || !["http:", "https:", "about:", "file:"].includes(url.protocol)) throw new BrowserPolicyError("browser_url_invalid", "That address couldn't be opened here.", { url: input });
    if (url.protocol === "file:") throw new BrowserPolicyError("browser_url_invalid", "file: URLs are not served by the Fleet Browser. Serve the folder over HTTP instead.", { url: input });
    return url;
  }

  private async navigateTab(op: ObjectiveBrowser, tab: Tab, href: string): Promise<{ ok: boolean; error: string | null; status?: number | null; timedOut?: boolean }> {
    const client = await this.engineClient();
    const navStartedAt = Date.now();
    tab.loading = true;
    tab.lastAgentActionAt = navStartedAt;
    this.emitState(op);
    let mainFrameId: string | null = tab.frameId;
    let navLoaderId: string | null = null;
    let mainRequestId: string | null = null;
    let mainStatus: number | null = null;
    let mainFailure: string | null = null;
    let timedOut = false;
    let settled = false;
    let finishWait!: () => void;
    // 로드 중에 뜬 alert·confirm 은 load 를 멈춘다 — 그때는 기다리지 않고 대화상자 안내로 끝낸다.
    // 하위 iframe 의 frameStoppedLoading 으로 조기 종료하지 않고 메인 프레임 기준으로 완료를 기다린다.
    const loaded = new Promise<void>((resolve) => {
      finishWait = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        resolve();
      };
      const matchesMainFrame = (frameId: unknown): boolean => {
        if (typeof frameId !== "string" || !frameId) return false;
        if (mainFrameId) return frameId === mainFrameId;
        return !tab.frameId || frameId === tab.frameId;
      };
      const off = client.on((event) => {
        if (event.sessionId !== tab.sessionId) return;
        const p = event.params;
        if (event.method === "Page.frameNavigated") {
          const frame = p.frame as { id?: unknown; parentId?: unknown; loaderId?: unknown } | undefined;
          if (frame && !frame.parentId) {
            if (typeof frame.id === "string" && frame.id) {
              mainFrameId = frame.id;
              tab.frameId = frame.id;
            }
            if (typeof frame.loaderId === "string" && frame.loaderId && !navLoaderId) {
              navLoaderId = frame.loaderId;
            }
          }
          return;
        }
        if (event.method === "Network.requestWillBeSent") {
          const isMainDoc = p.type === "Document"
            && (
              (navLoaderId !== null && p.loaderId === navLoaderId)
              || (mainFrameId !== null && p.frameId === mainFrameId)
              || (!mainFrameId && !p.frameId)
            );
          if (isMainDoc && typeof p.requestId === "string") {
            mainRequestId = p.requestId;
            if (typeof p.loaderId === "string" && p.loaderId && !navLoaderId) navLoaderId = p.loaderId;
          }
          return;
        }
        if (event.method === "Network.responseReceived") {
          const isMainDoc = (mainRequestId !== null && p.requestId === mainRequestId)
            || (p.type === "Document" && (
              (navLoaderId !== null && p.loaderId === navLoaderId)
              || (mainFrameId !== null && p.frameId === mainFrameId)
            ));
          const response = p.response as { status?: unknown } | undefined;
          if (isMainDoc && typeof response?.status === "number") {
            mainStatus = response.status;
          }
          return;
        }
        if (event.method === "Network.loadingFailed") {
          const isMainDoc = (mainRequestId !== null && p.requestId === mainRequestId)
            || (p.type === "Document" && (
              (navLoaderId !== null && p.loaderId === navLoaderId)
              || (mainFrameId !== null && p.frameId === mainFrameId)
            ));
          if (isMainDoc && typeof p.errorText === "string" && p.errorText && p.canceled !== true) {
            mainFailure = p.errorText;
          }
          return;
        }
        if (event.method === "Page.loadEventFired") { finishWait(); return; }
        if (event.method === "Page.navigatedWithinDocument" && matchesMainFrame(p.frameId)) { finishWait(); return; }
        if (event.method === "Page.frameStoppedLoading") {
          if (p.frameId === undefined ? !mainFrameId : (mainFrameId !== null && p.frameId === mainFrameId)) finishWait();
          return;
        }
        if (event.method === "Page.javascriptDialogOpening" && this.deps.desktop.viewDialog(tab.sessionId)) finishWait();
      });
      const timer = setTimeout(() => { timedOut = true; finishWait(); }, 12_000);
    });
    const result = await client.send<{ frameId?: string; loaderId?: string; errorText?: string }>("Page.navigate", { url: href }, tab.sessionId);
    if (typeof result.frameId === "string" && result.frameId) {
      mainFrameId = result.frameId;
      if (!tab.frameId) tab.frameId = result.frameId;
    }
    if (typeof result.loaderId === "string" && result.loaderId) {
      navLoaderId = result.loaderId;
    }
    if (result.errorText) { finishWait(); tab.loading = false; this.emitState(op); return { ok: false, error: result.errorText }; }
    await loaded;
    const dialog = this.deps.desktop.viewDialog(tab.sessionId);
    // 안내 문장은 호출한 쪽이 만든다 — 에이전트 도구는 탭 상태의 `dialog` 로 `pageDialogNotice` 를 쓴다.
    if (dialog) { tab.loading = false; this.emitState(op); return { ok: false, error: "page_dialog_open" }; }
    await this.refreshTab(client, tab);
    if (!timedOut) tab.loading = false;
    this.emitState(op);
    if (mainStatus === null || mainFailure === null) {
      const entries = [...tab.network.values()];
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i]!;
        if (entry.type !== "Document") continue;
        if (entry.at < navStartedAt - 100) continue;
        if (navLoaderId && entry.loaderId !== navLoaderId) continue;
        if (mainFailure === null && entry.failed) mainFailure = entry.failed;
        if (mainStatus === null && entry.status !== null) mainStatus = entry.status;
        break;
      }
    }
    if (mainFailure || tab.url.startsWith("chrome-error://")) {
      tab.loading = false;
      this.emitState(op);
      return { ok: false, error: mainFailure ?? "net::ERR_FAILED", ...(mainStatus !== null ? { status: mainStatus } : {}) };
    }
    if (this.isPresenceProbeEligible(op, tab)) {
      this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
    }
    return {
      ok: true,
      error: null,
      ...(mainStatus !== null ? { status: mainStatus } : {}),
      ...(timedOut ? { timedOut: true } : {}),
    };
  }

  private async runHistoryOrReloadNavigation(
    client: CdpClient,
    tab: Tab,
    trigger: () => Promise<unknown>,
  ): Promise<void> {
    let startedLoading = false;
    let navigated = false;
    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;
    let resolveWait!: () => void;
    const wait = new Promise<void>((resolve) => {
      resolveWait = resolve;
    });
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null; }
      if (maxTimer !== null) { clearTimeout(maxTimer); maxTimer = null; }
      off();
      resolveWait();
    };
    const matchesMainFrame = (params: Record<string, unknown>): boolean => {
      if (typeof params.frameId === "string") return !tab.frameId || params.frameId === tab.frameId;
      const frame = params.frame as { id?: unknown; parentId?: unknown } | undefined;
      if (frame && typeof frame === "object") {
        if (frame.parentId) return false;
        if (typeof frame.id === "string") return !tab.frameId || frame.id === tab.frameId;
      }
      return true;
    };
    const off = client.on((event) => {
      if (event.sessionId !== tab.sessionId) return;
      const p = event.params;
      if (event.method === "Page.frameStartedLoading" && matchesMainFrame(p)) {
        startedLoading = true;
        if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null; }
        return;
      }
      if (
        event.method === "Page.loadEventFired"
        || (event.method === "Page.frameStoppedLoading" && matchesMainFrame(p))
        || (event.method === "Page.javascriptDialogOpening" && this.deps.desktop.viewDialog(tab.sessionId))
      ) {
        finish();
        return;
      }
      if (
        (event.method === "Page.navigatedWithinDocument" || event.method === "Page.frameNavigated")
        && matchesMainFrame(p)
      ) {
        navigated = true;
        if (!startedLoading && settleTimer === null) {
          settleTimer = setTimeout(finish, 60);
        }
      }
    });
    maxTimer = setTimeout(finish, 12_000);
    try {
      await trigger();
    } catch (error) {
      finish();
      throw error;
    }
    if (!settled && !startedLoading && !navigated && settleTimer === null) {
      settleTimer = setTimeout(finish, 400);
    }
    await wait;
  }

  /**
   * 탭을 이동한다. 사람은 tabId 가 없으면 띄운 탭을, 에이전트는 호출 계층이 정한 작업 탭을 준다. 대상 탭이 없으면 새 탭을 연다 —
   * 에이전트의 새 탭은 자기 스페이스에 열리고 작업 탭이 되며, 사람의 새 탭은 셸이 알려 준 스페이스(`spaceId`, 없으면 디폴트)에 열린다.
   */
  async navigate(objectiveId: string, target: string, actor: "user" | "agent", tabId?: string | null, caller?: BrowserCaller, spaceId?: string): Promise<{ tab: BrowserTabState; ok: boolean; error: string | null; status?: number | null; timedOut?: boolean; note?: RemoteNote | null }> {
    const op = this.objectiveRecord(objectiveId);
    const existing = tabId ? this.tab(op, tabId) : actor === "user" && op.activeTabId ? op.tabs.get(op.activeTabId) ?? null : null;
    if (!existing && (target === "back" || target === "forward" || target === "reload")) throw new BrowserPolicyError("browser_tab_not_found", "No tab is open.");
    const opening = target === "back" || target === "forward" || target === "reload" ? null : this.deps.openAddress?.(this.admit(op, target, actor).href);
    if (opening) {
      const { url, note } = await opening;
      const outcome = await this.navigateTo(op, objectiveId, url, actor, existing ? this.tab(op, existing.id) : null, caller, spaceId);
      // 안내는 AI 에게만 한다. 사람의 주소창 응답에는 싣지 않는다.
      return actor === "agent" ? { ...outcome, note } : outcome;
    }
    return this.navigateTo(op, objectiveId, target, actor, existing, caller, spaceId);
  }

  private async navigateTo(op: ObjectiveBrowser, objectiveId: string, target: string, actor: "user" | "agent", tab: Tab | null, caller?: BrowserCaller, spaceId?: string): Promise<{ tab: BrowserTabState; ok: boolean; error: string | null; status?: number | null; timedOut?: boolean }> {
    if (!tab) {
      const url = this.admit(op, target, actor);
      const created = await this.createTab(objectiveId, null, actor, caller ? { caller } : spaceId ? { spaceId } : {});
      const createdTab = this.tab(op, created.id);
      const outcome = await this.navigateTab(op, createdTab, url.href);
      return { tab: this.tabState(op, this.tab(op, createdTab.id)), ...outcome };
    }
    if (actor === "user") this.cancelRecordings((entry) => entry.tabId === tab.id);
    if (caller && this.writable(tab, caller)) { op.currentTabs.set(caller.participantId, tab.id); this.bindParticipant(op, caller); }
    const client = await this.engineClient();
    let outcome: { ok: boolean; error: string | null; status?: number | null; timedOut?: boolean } = { ok: true, error: null };
    if (target === "back" || target === "forward") {
      if (tab.historyNavigating) {
        return { tab: this.tabState(op, this.tab(op, tab.id)), ok: true, error: null };
      }
      tab.historyNavigating = true;
      tab.loading = true;
      this.emitState(op);
      try {
        const history = await client.send<{ currentIndex: number; entries: { id: number }[] }>("Page.getNavigationHistory", {}, tab.sessionId);
        const index = history.currentIndex + (target === "back" ? -1 : 1);
        const entry = history.entries[index];
        if (!entry) {
          tab.loading = false;
          this.emitState(op);
          return { tab: this.tabState(op, this.tab(op, tab.id)), ok: false, error: `cannot go ${target}` };
        }
        await this.runHistoryOrReloadNavigation(client, tab, () =>
          client.send("Page.navigateToHistoryEntry", { entryId: entry.id }, tab.sessionId),
        );
        await this.refreshTab(client, tab);
        tab.loading = false;
        this.emitState(op);
      } catch (error) {
        tab.loading = false;
        this.emitState(op);
        throw error;
      } finally {
        tab.historyNavigating = false;
      }
    } else if (target === "reload") {
      tab.loading = true;
      this.emitState(op);
      try {
        await this.runHistoryOrReloadNavigation(client, tab, () =>
          client.send("Page.reload", {}, tab.sessionId),
        );
        await this.refreshTab(client, tab);
        tab.loading = false;
        this.emitState(op);
      } catch (error) {
        tab.loading = false;
        this.emitState(op);
        throw error;
      }
    } else {
      const url = this.admit(op, target, actor);
      // 사람의 주소창 이동(링크가 아닌 이동)은 그 스페이스의 삽입 관계를 지운다 — 크롬과 같다. 에이전트 navigate 는
      // 사람의 제스처가 아니므로 지우지 않는다(사람이 Cmd 클릭으로 쌓는 순서를 같은 스페이스의 에이전트가 끊지 않게).
      if (actor === "user") this.forgetOrderOpeners(op, tab.spaceId);
      outcome = await this.navigateTab(op, tab, url.href);
    }
    return { tab: this.tabState(op,this.tab(op, tab.id)), ...outcome };
  }

  private async refreshTab(client: CdpClient, tab: Tab): Promise<void> {
    const owner = this.findTab(tab.sessionId)?.op;
    const scope = owner ? this.historyScope(owner) : null;
    const previousUrl = tab.url;
    try {
      const history = await client.send<{ currentIndex: number; entries: { url: string; title: string }[] }>("Page.getNavigationHistory", {}, tab.sessionId);
      const entry = history.entries[history.currentIndex];
      if (entry) {
        if (entry.url !== previousUrl) this.advanceDocumentGeneration(tab);
        tab.url = entry.url;
        tab.title = entry.title;
      }
      tab.history = { index: history.currentIndex, length: history.entries.length, leadingBlank: history.entries[0]?.url === "about:blank" };
      if (/^https?:/.test(tab.url)) {
        const icon = await client.send<{ result: { value?: unknown } }>("Runtime.evaluate", { expression: FAVICON_EXPRESSION, returnByValue: true }, tab.sessionId);
        tab.favicon = this.readFavicon(icon.result.value);
        if (owner) this.resolveTabFavicon(owner, tab);
        if (scope?.current() && owner?.tabs.get(tab.id) === tab) {
          const increment = tab.lastHistoryUrl !== tab.url;
          tab.lastHistoryUrl = tab.url;
          void this.browsingHistory.record(scope, [{ url: tab.url, title: tab.title, visits: 1, lastVisited: Date.now() }], { iconUrl: tab.favicon, increment })
            .catch(() => this.deps.log("browser history could not be saved"));
        }
      } else if (owner) {
        tab.favicon = null;
        this.setTabFaviconData(owner, tab, null);
      }
    } catch { /* 탭이 닫히는 중 */ }
    this.clearTabRefsOnNavigation(owner, tab, previousUrl);
  }

  /** 페이지가 돌려준 아이콘 값 — 상대 경로는 이미 절대 URL 로 풀렸다. 그릴 수 없는 값은 버린다. */
  private readFavicon(value: unknown): string | null {
    return typeof value === "string" && (value.startsWith("data:image/") || /^https?:/.test(value)) ? value : null;
  }

  /**
   * 탭 아이콘을 크롬 문서가 그릴 수 있는 `data:` URL 로 바꾼다. 크롬 문서 CSP 는 `img-src data:` 만 열어
   * 원본 URL 을 그대로 실으면 그려지지 않는다. 아이콘 바이트는 Console 이 받는다 — 원격 뷰어의 기계가
   * 아이콘을 받으러 그 사이트에 접속하지 않는다.
   */
  private resolveTabFavicon(op: ObjectiveBrowser, tab: Tab): void {
    const source = tab.favicon;
    if (source === tab.faviconSource && tab.faviconData !== null) return;
    tab.faviconSource = source;
    if (source === null) { this.setTabFaviconData(op, tab, null); return; }
    if (source.startsWith("data:")) { this.setTabFaviconData(op, tab, source.length <= FAVICON_DATA_URL_MAX && /^data:image\/[a-z0-9.+-]+[;,]/.test(source) ? source : null); return; }
    // 새 아이콘이 도착할 때까지 이전 data: 를 둔다 — 탭이 기본 글리프로 깜빡이지 않게.
    void this.browsingHistory.faviconForUrl(this.historyScope(op), tab.url, source).then((icon) => {
      if (tab.favicon !== source || op.tabs.get(tab.id) !== tab) return;
      this.setTabFaviconData(op, tab, icon !== null && icon.body.byteLength <= FAVICON_ICON_BYTES_MAX ? `data:${icon.type};base64,${icon.body.toString("base64")}` : null);
    }).catch(() => undefined);
  }

  private setTabFaviconData(op: ObjectiveBrowser, tab: Tab, value: string | null): void {
    if (tab.faviconData === value) return;
    tab.faviconData = value;
    this.emitState(op);
  }

  /** 페이지가 아이콘 선언을 바꿨다 — 잇단 알림은 마지막 한 번으로 모아 다시 읽는다. */
  private scheduleFaviconRefresh(op: ObjectiveBrowser, tab: Tab): void {
    if (tab.faviconCheck !== undefined) clearTimeout(tab.faviconCheck);
    tab.faviconCheck = setTimeout(() => {
      tab.faviconCheck = undefined;
      const client = this.client;
      if (!client || op.tabs.get(tab.id) !== tab) return;
      void this.captureFavicon(client, op, tab);
    }, 250);
  }

  /** 아이콘 선언을 다시 읽는다. 값이 그대로면 아무 것도 하지 않는다 — head 를 자주 고치는 페이지에도 상태가 흔들리지 않는다. */
  private async captureFavicon(client: CdpClient, op: ObjectiveBrowser, tab: Tab): Promise<void> {
    if (!/^https?:/.test(tab.url)) return;
    try {
      const icon = await client.send<{ result: { value?: unknown } }>("Runtime.evaluate", { expression: FAVICON_EXPRESSION, returnByValue: true }, tab.sessionId);
      if (op.tabs.get(tab.id) !== tab) return;
      const next = this.readFavicon(icon.result.value);
      if (tab.favicon === next) return;
      tab.favicon = next;
      this.resolveTabFavicon(op, tab);
    } catch { /* 탭이 닫히는 중 */ }
  }

  // ---------- Chrome 에서 가져오기 ----------

  /**
   * 가져올 수 있는 원본 — 창을 든 Desktop 기계의 Google Chrome 프로필들. 콘솔이 아니라 셸에 묻는다: 뷰가 그 기계에
   * 살고, 사람이 늘 쓰는 Chrome 도 그 기계에 있다(원격 콘솔이어도 마찬가지).
   */
  async importSources(): Promise<ChromeImportSources> {
    const client = await this.engineClient();
    return client.send<ChromeImportSources>(DESKTOP_BROWSER_CHROME_PROFILES, {});
  }

  /**
   * 비밀번호 금고는 탭이 없어도 창을 든 Desktop 에 묻는다. 평문은 이 메서드가 돌려준 결과 밖에 남기지 않는다.
   * 연결이 없으면 명령을 보내지 않는다.
   */
  async browserPasswords(command: BrowserPasswordShellCommand): Promise<BrowserPasswordDispatchResult> {
    const desktop = this.deps.desktop;
    if (!desktop.connected) throw new BrowserPasswordRequestError("desktop_required");
    try {
      const raw = await desktop.send(DESKTOP_BROWSER_PASSWORDS, command as unknown as Record<string, unknown>);
      return acceptBrowserPasswordResult(command, raw);
    } catch (error) {
      throw browserPasswordDispatchError(error);
    }
  }

  /**
   * Chrome 프로필의 쿠키를 이 Objective 이 지금 쓰는 세션에 넣는다. 셸이 읽고 셸이 넣는다 — 쿠키가 콘솔을 거치지 않는다.
   * 영속 프로필을 쓰고 있으면 그 프로필로 들어가 다음에 열 때도 남고, 임시 세션이면 그 세션과 함께 사라진다.
   */
  async importFromChrome(objectiveId: string, profileId: string): Promise<{ cookies: number; history: number; cookiesFailed: boolean; historyFailed: boolean }> {
    if (!/^[A-Za-z0-9 ._-]+$/.test(profileId) || profileId === "." || profileId === "..") throw new BrowserPolicyError("chrome_profile_not_found", CHROME_IMPORT_FAILURES.chrome_profile_not_found!);
    const op = this.objectiveRecord(objectiveId);
    const { client, contextId } = await this.context(op);
    const scope = this.historyScope(op);
    let history = 0, cookies = 0;
    let historyFailed = false, cookiesFailed = false;
    // 이력에는 키체인도 Chrome 실행도 필요 없다. 쿠키 복호화가 실패해도 먼저 가져온 이력은 남는다.
    try {
      const imported = await client.send<{ entries: BrowserHistoryVisit[] }>(DESKTOP_BROWSER_CHROME_HISTORY, { profileId });
      history = await this.browsingHistory.record(scope, imported.entries, { imported: true });
    } catch { historyFailed = true; }
    if (!scope.current()) throw new BrowserPolicyError("chrome_import_failed", "The browser session changed during import.");
    try {
      const result = await client.send<{ cookies: number }>(DESKTOP_BROWSER_IMPORT_COOKIES, { partition: contextId, profileId, browserProfile: scope.profile });
      cookies = result.cookies;
    } catch (error) {
      cookiesFailed = true;
      if (historyFailed) {
        const raw = error instanceof CdpError ? error.message.slice(error.method.length + 2) : "";
        const code = /^(chrome_[a-z_]+)/.exec(raw)?.[1] ?? "chrome_import_failed";
        throw new BrowserPolicyError(code, CHROME_IMPORT_FAILURES[code] ?? "Chrome could not open the copied profile.");
      }
    }
    if (!scope.current()) throw new BrowserPolicyError("chrome_import_failed", "The browser session changed during import.");
    this.deps.log(`imported ${cookies} cookies and ${history} history entries from Chrome profile ${profileId} into ${scope.profile ? `browser profile ${scope.profile}` : objectiveId}`);
    return { cookies, history, cookiesFailed, historyFailed };
  }

  // ---------- 프로필 ----------

  /**
   * 전역 브라우저의 모든 스페이스가 쓸 세션을 고른다 — 임시(`null`)이거나 영속 프로필이거나.
   *
   * 세션은 살아 있는 뷰에 바꿔 끼울 수 없으므로 열린 탭을 닫고 컨텍스트를 새로 만든다. 사람에게는 화면이
   * 비워지는 일이라 패널이 먼저 확인을 받는다. 프로필의 디스크 저장소는 그대로 남는다.
   * `whenIdle` 은 Desktop 이 본체의 저장 설정을 맞출 때 쓴다 — 탭이 열려 있거나 열리는 중이면 아무것도 바꾸지 않는다.
   */
  async setProfile(objectiveId: string, profile: string | null, options: { readonly whenIdle?: boolean } = {}): Promise<BrowserObjectiveState> {
    if (profile !== null && profile !== DESKTOP_BROWSER_DEFAULT_PROFILE) throw new BrowserPolicyError("browser_profile_unknown", "That browser profile does not exist.");
    const op = this.objectiveRecord(objectiveId);
    if (op.profile === profile || (options.whenIdle && (op.tabs.size > 0 || op.pendingTabs > 0))) return this.state(objectiveId);
    await this.resetContext(op);
    op.profile = profile;
    this.deps.log(`${objectiveId} browser session is now ${profile ?? "ephemeral"}`);
    this.emitState(op);
    // 전환이 마지막 탭을 닫았을 수 있다 — 그 길은 closeTab 을 거치지 않으므로 유휴 종료를 여기서 건다.
    this.scheduleIdle();
    return this.state(objectiveId);
  }

  /** 관리 Desktop 이 이 Console 을 SSH·WSL 머신으로 다룬다. 저장 여부는 그 Desktop 만 바꾼다. */
  private followsHome = false;
  followHome(): void {
    if (this.followsHome) return;
    this.followsHome = true;
    for (const op of this.objectiveRecords.values()) this.emitState(op);
  }
  assertProfileChoice(managing: boolean): void {
    if (this.followsHome && !managing) throw new BrowserPolicyError("browser_profile_follows_home", "This machine's browser follows the main computer's setting for keeping sign-ins.");
  }

  /** 전역 브라우저의 초기 세션. 모르는 이름이 저장돼 있으면 임시로 읽는다 — 없는 프로필을 기본이라 말하지 않게. */
  defaultProfile(): string | null {
    const value = this.deps.defaultProfile.read();
    return value === DESKTOP_BROWSER_DEFAULT_PROFILE ? value : null;
  }

  /**
   * 전역 브라우저의 초기 세션을 정한다. 이미 열린 브라우저는 그대로다 — 기본은 시작점이지 지금 쓰는 세션이 아니다.
   * 다음 Console 실행에서 새 브라우저가 이 값을 읽고, 현재 상태에도 설정값을 함께 싣는다.
   */
  setDefaultProfile(profile: string | null): string | null {
    if (profile !== null && profile !== DESKTOP_BROWSER_DEFAULT_PROFILE) throw new BrowserPolicyError("browser_profile_unknown", "That browser profile does not exist.");
    if (this.defaultProfile() === profile) return profile;
    this.deps.defaultProfile.write(profile);
    this.deps.log(`the global browser starts with ${profile ?? "an ephemeral session"}`);
    for (const op of this.objectiveRecords.values()) this.emitState(op);
    return profile;
  }

  /**
   * 영속 프로필의 저장소를 비운다 — 모든 스페이스의 로그인이 함께 풀린다.
   *
   * 그 프로필을 쓰는 전역 브라우저의 탭을 먼저 모두 닫는다: Windows 는 열려 있는 파일을 지우지 못하고,
   * 살아 있는 페이지가 방금 지운 쿠키를 다시 써 넣을 수도 있다.
   */
  async clearProfile(profile: string): Promise<void> {
    if (this.deps.sharesHomeProfile?.()) throw new BrowserPolicyError("browser_profile_shared", "This machine shares the main computer's browser profile. Clear it there.");
    if (profile !== DESKTOP_BROWSER_DEFAULT_PROFILE) throw new BrowserPolicyError("browser_profile_unknown", "That browser profile does not exist.");
    for (const op of this.objectiveRecords.values()) {
      if (op.profile !== profile) continue;
      await this.resetContext(op);
      this.emitState(op);
    }
    const client = await this.engineClient();
    await this.browsingHistory.exclusive(async () => {
      try { await client.send(DESKTOP_BROWSER_CLEAR_PROFILE, { browserProfile: profile }); }
      finally { this.browsingHistory.forgetProfile(profile); }
    });
    this.deps.log(`cleared browser profile ${profile}`);
    this.scheduleIdle();
  }

  // ---------- 파비콘 프록시 ----------

  /** 탭과 이력의 파비콘은 같은 세션 저장소를 쓴다. 임시 세션 사이에 바이트 캐시를 공유하지 않는다. */
  async favicon(objectiveId: string, tabId: string): Promise<{ body: Buffer; type: string } | null> {
    const op = this.objectiveRecord(objectiveId);
    const tab = op.tabs.get(tabId);
    if (!tab?.favicon) return null;
    return this.browsingHistory.faviconForUrl(this.historyScope(op), tab.url, tab.favicon);
  }

  async originFavicon(objectiveId: string, origin: string, allowFallback = false): Promise<{ body: Buffer; type: string } | null> {
    const op = this.objectiveRecord(objectiveId);
    const scope = this.historyScope(op);
    for (const tab of op.tabs.values()) {
      if (!tab.favicon) continue;
      try {
        if (new URL(tab.url).origin !== origin) continue;
      } catch { continue; }
      const hit = await this.browsingHistory.faviconForUrl(scope, tab.url, tab.favicon);
      if (hit) return hit;
    }
    return this.browsingHistory.faviconForOrigin(scope, origin, allowFallback);
  }


  // ---------- 이벤트 ----------

  private findTab(sessionId: string | undefined): { op: ObjectiveBrowser; tab: Tab } | null {
    if (!sessionId) return null;
    for (const op of this.objectiveRecords.values()) for (const tab of op.tabs.values()) if (tab.sessionId === sessionId) return { op, tab };
    return null;
  }

  private findTabByTargetId(targetId: string | undefined): { op: ObjectiveBrowser; tab: Tab } | null {
    if (!targetId) return null;
    for (const op of this.objectiveRecords.values()) for (const tab of op.tabs.values()) if (tab.targetId === targetId) return { op, tab };
    return null;
  }

  private onEvent(event: CdpEvent): void {
    const p = event.params as Record<string, any>;
    const found = this.findTab(event.sessionId)
      ?? (event.method === "Target.destroyed" && typeof p?.targetId === "string" ? this.findTabByTargetId(p.targetId) : null);
    if (!found) return;
    const { op, tab } = found;
    switch (event.method) {
      case "Fleet.viewResized": {
        const width = Math.max(1, Math.round(Number(p.width) || 0)), height = Math.max(1, Math.round(Number(p.height) || 0)), scale = Math.max(1, Number(p.scale) || 1);
        const prevSize = tab.lastPresenceViewSize;
        const sizeChanged = prevSize !== undefined && (prevSize.width !== width || prevSize.height !== height || prevSize.scale !== scale);
        tab.lastPresenceViewSize = { width, height, scale };
        // 요청 탭의 실측을 먼저 갱신해야 뒤이은 에뮬레이션 재적용이 새 pane 크기에 맞춘 비례 축소 배율(V1)을 쓴다.
        // 표시 탭이 없을 때는 배경 탭이 받은 실측도 논리 pane 에 반영해 1280x800 기본값이 남지 않게 한다.
        if (tab.id === op.activeTabId || op.activeTabId === null) {
          this.applyNativePane(op, { width, height, scale });
        }
        if (sizeChanged) {
          this.resetPresenceMaskForEpoch(tab);
          this.emitPresenceMaskIfChanged(op, tab);
          if (this.isPresenceProbeEligible(op, tab)) {
            this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
          }
        }
        // 뷰 크기가 바뀌면 Chromium 이 위젯을 새 뷰 크기로 되돌린다 — 에뮬레이션 뷰포트는 남아도 표면이 줄어 캡처가
        // 어긋난다. 정한 크기를 다시 걸어 위젯을 그 크기로 되돌린다(좁은 패널에서는 fitScale 로 비례 축소한다).
        if (!this.usesNativeLayout(this.spaceOfTab(op, tab), tab)) this.scheduleViewportReapply(tab, op);
        return;
      }
      case DESKTOP_BROWSER_POPUP_EVENT: {
        const targetId = typeof p.targetId === "string" ? p.targetId : null;
        if (!targetId) return;
        void this.adoptPopup(op, tab, targetId, typeof p.url === "string" ? p.url : "about:blank", { background: p.background === true, loaded: p.loaded === true, windowPopup: p.windowPopup === true }).catch(() => {
          // 탭 등록 전(컨텍스트 조회)에 실패한 팝업 — 셸의 뷰만 닫으면 된다. 등록 뒤의 실패는 adoptPopup 이 탭까지 접는다.
          void this.client?.send("Target.closeTarget", { targetId }).catch(() => undefined);
        });
        return;
      }
      case "Target.destroyed":
      case "Target.detachedFromTarget": {
        // 셸이 뷰를 잃었다(렌더러 사망·창 종료). 탭도 함께 접고, 활성이었으면 남은 탭을 앞으로 세운다.
        // 다음 탭은 닫기 전의 관계·순서로 정한다 — removeTab 이 삽입 관계를 이어받기 전에 계산해야 크롬과 같다.
        const fallback = this.nextTabAfter(op, tab);
        const next = op.activeTabId === tab.id ? fallback : null;
        this.removeTab(op, tab);
        this.cancelViewportReapply(tab);
        this.forgetTab(op, tab, fallback);
        if (op.activeTabId === tab.id) {
          op.activeTabId = null;
          if (next) { void this.selectTab(op.objectiveId, next).catch(() => undefined); return; }
        }
        this.pruneSpace(op, tab.spaceId);
        this.emitState(op);
        return;
      }
      case "Page.fileChooserOpened": {
        const backendNodeId = typeof p.backendNodeId === "number" && Number.isSafeInteger(p.backendNodeId) && p.backendNodeId > 0 ? p.backendNodeId : null;
        if (tab.agentChooser) {
          tab.agentChooser(p.frameId, backendNodeId, p.mode === "selectMultiple");
          return;
        }
        if (!backendNodeId) return;
        const id = `fc-${++this.fileChooserSerial}`;
        const multiple = p.mode === "selectMultiple";
        this.pendingFileChooser = { id, tabId: tab.id, backendNodeId };
        this.remotePrompts = { ...this.remotePrompts, fileChooser: { id, tabId: tab.id, multiple } };
        this.emitState(op);
        return;
      }
      case "Page.frameNavigated": {
        if (p.frame?.parentId) return;
        if (this.pendingFileChooser?.tabId === tab.id) this.pendingFileChooser = null;
        this.cleanupStagedWhere((entry) => entry.tabId === tab.id);
        if (this.remotePrompts.selectPopup?.tabId === tab.id || this.remotePrompts.fileChooser?.tabId === tab.id) {
          this.remotePrompts = {
            ...this.remotePrompts,
            selectPopup: this.remotePrompts.selectPopup?.tabId === tab.id ? null : this.remotePrompts.selectPopup,
            fileChooser: this.remotePrompts.fileChooser?.tabId === tab.id ? null : this.remotePrompts.fileChooser,
          };
        }
        const previousUrl = tab.url;
        tab.frameId = typeof p.frame?.id === "string" ? p.frame.id : tab.frameId;
        tab.url = p.frame?.url ?? tab.url;
        tab.title = "";
        // 문서가 바뀌면 select 캐시도 버린다 — 이전 문서의 판정을 새 문서에 쓰지 않는다.
        tab.selectProbe = null;
        // 파비콘은 새 문서의 것이 도착할 때까지 이전 것을 둔다 — 탭이 점으로 깜빡이지 않게.
        // 새 문서의 loader 가 아닌 요청은 이전 페이지의 것 — 직전 1회 탐색의 실패 건만 제한된 캐시로 옮긴다.
        const newLoaderId = typeof p.frame?.loaderId === "string" ? p.frame.loaderId : "";
        this.advanceDocumentGeneration(tab, !!newLoaderId && typeof p.frame?.id === "string" && !!p.frame.id);
        const isNewDocument = !newLoaderId || newLoaderId !== tab.loaderId;
        const clearedFailures: NetworkEntry[] = [];
        const clearedBodies = new Map<string, CachedResponseBody>();
        for (const [id, entry] of tab.network) {
          if (entry.loaderId !== p.frame?.loaderId) {
            const isFailure = (entry.status !== null && entry.status >= 400) || entry.failed !== null;
            if (isFailure) {
              clearedFailures.push({ ...entry, navigation: "previous" });
              const body = tab.networkBodies.get(id);
              if (body && !isSensitiveNetworkPath(entry.url)) clearedBodies.set(id, body);
            } else {
              tab.networkBodyPending.delete(id);
            }
            tab.network.delete(id);
            tab.networkMatchUrls.delete(id);
            tab.networkBodies.delete(id);
          }
        }
        if (isNewDocument) {
          if (newLoaderId) tab.loaderId = newLoaderId;
          tab.previousNavigationFailures.clear();
          tab.previousNavigationBodies.clear();
          const keptFailures = clearedFailures.slice(-PREVIOUS_NAV_FAILURE_LIMIT);
          for (const failure of keptFailures) {
            tab.previousNavigationFailures.set(failure.requestId, failure);
          }
          for (const id of [...tab.networkBodyPending.keys()]) {
            if (!tab.network.has(id) && !tab.previousNavigationFailures.has(id)) {
              tab.networkBodyPending.delete(id);
            }
          }
          let prevBodyBytes = 0;
          for (let i = keptFailures.length - 1; i >= 0; i -= 1) {
            const failure = keptFailures[i]!;
            const cached = clearedBodies.get(failure.requestId);
            if (!cached) continue;
            if (prevBodyBytes + cached.bytes > PREVIOUS_NAV_BODY_MAX_TOTAL_BYTES) continue;
            tab.previousNavigationBodies.set(failure.requestId, cached);
            prevBodyBytes += cached.bytes;
          }
        }
        this.clearTabRefsOnNavigation(op, tab, previousUrl);
        tab.refFrames.clear();
        tab.frameOwners?.clear();
        this.emitState(op);
        if (this.isPresenceProbeEligible(op, tab) && !tab.loading) {
          this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
        }
        // 교차 출처 항해로 렌더러가 바뀌면 페이지의 innerWidth 는 그대로여도 컴포지터가 창 표면(1280×657)으로
        // 되돌아가 스크린캐스트 프레임이 창 크기로 온다. 에뮬레이션을 다시 걸어야 프레임이 뷰포트를 따른다.
        if (this.client) void this.applyViewport(this.client, tab, op, { media: true }).catch(() => undefined);
        return;
      }
      case "Page.frameStartedLoading": if (tab.frameId && p.frameId !== tab.frameId) return; tab.loading = true; this.emitState(op); return;
      // 엔진이 대화상자를 기록·해제한 뒤 올린다 — 크롬 표시줄과 탭 목록이 따라가게 다시 알린다.
      case "Page.javascriptDialogOpening": this.emitState(op); return;
      case "Page.javascriptDialogClosed":
        this.emitState(op);
        if (this.isPresenceProbeEligible(op, tab) && this.effectivePresenceMask(op, tab).state === "unknown") {
          this.schedulePresenceMaskProbe(op, tab);
        }
        return;
      case "Page.navigatedWithinDocument": {
        if (tab.frameId && p.frameId !== tab.frameId) return;
        tab.loading = false;
        this.advanceDocumentGeneration(tab);
        if (typeof p.url === "string" && p.url) tab.url = p.url;
        if (this.client) {
          void this.refreshTab(this.client, tab).then(() => {
            this.emitState(op);
            if (this.isPresenceProbeEligible(op, tab)) this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
          });
        } else {
          this.emitState(op);
        }
        return;
      }
      case "Page.loadEventFired": case "Page.frameStoppedLoading": {
        if (event.method === "Page.frameStoppedLoading" && tab.frameId && p.frameId !== tab.frameId) return;
        tab.loading = false;
        const client = this.client;
        if (client) {
          void this.refreshTab(client, tab).then(() => {
            this.emitState(op);
            if (this.isPresenceProbeEligible(op, tab)) this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
          });
        }
        if (client) void this.applyViewport(client, tab, op, { media: true }).catch(() => undefined);
        return;
      }
      // 페이지가 아이콘 선언을 바꿨다 — Chrome 처럼 다음 상태에 새 아이콘을 싣는다.
      case "Runtime.bindingCalled": {
        if (p.name === SELECT_BINDING) {
          // 문서에 select 가 새로 생겼다 — "없음" 캐시를 버려 다음 클릭이 그 자리에서 다시 본다.
          tab.selectProbe = null;
          return;
        }
        if (p.name !== FAVICON_BINDING) return;
        this.scheduleFaviconRefresh(op, tab);
        return;
      }
      case "Runtime.consoleAPICalled": {
        const text = (p.args as { value?: unknown; description?: string }[] | undefined)?.map((arg) => typeof arg.value === "string" ? arg.value : arg.value !== undefined ? JSON.stringify(arg.value) : arg.description ?? "").join(" ") ?? "";
        const level = String(p.type ?? "log");
        this.pushConsole(op, tab, { at: Date.now(), level, text, url: p.stackTrace?.callFrames?.[0]?.url, line: p.stackTrace?.callFrames?.[0]?.lineNumber });
        return;
      }
      case "Runtime.exceptionThrown": {
        const details = p.exceptionDetails ?? {};
        this.pushConsole(op, tab, { at: Date.now(), level: "error", text: details.exception?.description ?? details.text ?? "Uncaught exception", url: details.url, line: details.lineNumber });
        return;
      }
      case "Log.entryAdded": {
        const entry = p.entry ?? {};
        this.pushConsole(op, tab, { at: Date.now(), level: String(entry.level ?? "info"), text: `[${entry.source ?? "browser"}] ${entry.text ?? ""}`, url: entry.url, line: entry.lineNumber });
        return;
      }
      case "Network.requestWillBeSent": {
        if (tab.network.size >= NETWORK_RING) {
          const oldest = tab.network.keys().next().value;
          if (oldest) { tab.network.delete(oldest); tab.networkMatchUrls.delete(oldest); tab.networkBodies.delete(oldest); tab.networkBodyPending.delete(oldest); }
        }
        const rawUrl = typeof p.request?.url === "string" ? p.request.url : "";
        const sanitizedReqHeaders = sanitizeHeaders(p.request?.headers, "request");
        const requestBody = summarizeRequestBody(rawUrl, p.request?.headers, p.request?.postData, p.request?.hasPostData);
        const startedMonotonic = typeof p.timestamp === "number" && Number.isFinite(p.timestamp) ? p.timestamp : undefined;
        tab.networkMatchUrls.set(p.requestId, sanitizeNetworkMatchUrl(rawUrl));
        tab.network.set(p.requestId, {
          requestId: p.requestId,
          loaderId: String(p.loaderId ?? ""),
          at: Date.now(),
          ...(startedMonotonic !== undefined ? { startedMonotonic } : {}),
          durationMs: null,
          method: p.request?.method ?? "GET",
          url: sanitizeNetworkUrl(rawUrl),
          type: p.type ?? "Other",
          status: null,
          statusText: null,
          mimeType: null,
          size: 0,
          failed: null,
          finished: false,
          requestHeaders: sanitizedReqHeaders.headers,
          responseHeaders: {},
          omittedRequestHeaders: sanitizedReqHeaders.omittedCount,
          omittedResponseHeaders: 0,
          requestBody,
          navigation: "current",
        });
        return;
      }
      case "Network.responseReceived": {
        const entry = tab.network.get(p.requestId);
        if (entry) {
          entry.status = p.response?.status ?? null;
          entry.statusText = typeof p.response?.statusText === "string" ? p.response.statusText : null;
          entry.mimeType = p.response?.mimeType ?? null;
          const sanitizedResHeaders = sanitizeHeaders(p.response?.headers, "response");
          entry.responseHeaders = sanitizedResHeaders.headers;
          entry.omittedResponseHeaders = sanitizedResHeaders.omittedCount;
        }
        return;
      }
      case "Network.loadingFinished": {
        const entry = tab.network.get(p.requestId);
        if (entry) {
          entry.finished = true;
          entry.finishedAt = Date.now();
          if (typeof p.timestamp === "number" && Number.isFinite(p.timestamp)) entry.finishedMonotonic = p.timestamp;
          entry.durationMs = this.computeNetworkDurationMs(entry);
          entry.size = p.encodedDataLength ?? 0;
          if (this.shouldPrefetchResponseBody(entry)) this.prefetchResponseBody(tab, entry.requestId);
        }
        return;
      }
      case "Network.loadingFailed": {
        const entry = tab.network.get(p.requestId);
        if (entry) {
          entry.finished = true;
          entry.finishedAt = Date.now();
          if (typeof p.timestamp === "number" && Number.isFinite(p.timestamp)) entry.finishedMonotonic = p.timestamp;
          entry.durationMs = this.computeNetworkDurationMs(entry);
          entry.failed = p.errorText ?? "failed";
        }
        return;
      }
      default: return;
    }
  }

  private pushConsole(op: ObjectiveBrowser, tab: Tab, entry: ConsoleEntry): void {
    // 고칠 것 7: Electron 개발 모드 내부 보안 경고는 페이지 콘솔 로그를 오염시키므로 제외한다.
    if (/Electron Security Warning/i.test(entry.text) && (!entry.url || /^(?:node:electron|electron\/)/i.test(entry.url))) return;
    const normalized = entry.text.length > CONSOLE_TEXT_LIMIT
      ? { ...entry, text: `${entry.text.slice(0, CONSOLE_TEXT_LIMIT)}…(truncated, ${entry.text.length} chars total)` }
      : entry;
    tab.console.push(normalized);
    if (tab.console.length > CONSOLE_RING) tab.console.splice(0, tab.console.length - CONSOLE_RING);
    if (normalized.level === "error") { tab.consoleErrors += 1; this.emitState(op); }
  }

  // ---------- 뷰포트 ----------

  /** 요청한 탭 뷰의 실제 크기. 활성 탭 pane 과 섞지 않는다. */
  private paneOfTab(tab: Tab): { width: number; height: number; scale: number } | null {
    const size = this.deps.desktop.viewSize(tab.targetId);
    if (!size || size.width < 1 || size.height < 1) return null;
    return size;
  }

  /** 활성 탭의 네이티브 실측 — 논리 뷰포트 복원(responsive)용. 캡처 clip 에는 쓰지 않는다. */
  private paneOf(op: ObjectiveBrowser): { width: number; height: number; scale: number } | null {
    const active = op.activeTabId ? op.tabs.get(op.activeTabId) : null;
    if (active) {
      const size = this.paneOfTab(active);
      if (size) { op.pane = size; return size; }
    }
    return op.pane && op.pane.width >= 1 && op.pane.height >= 1 ? op.pane : null;
  }

  /**
   * `tabs_context`·`navigate` 가 알리는 스페이스 뷰포트.
   * pane 을 따르는 스페이스에서 띄우지 않은 탭만 열려 `own.viewport` 가 1280x800 기본값에 머물러 있더라도,
   * 셸이 알려 준 실제 뷰 크기가 있으면 그 크기를 돌려준다.
   */
  private reportedSpaceViewport(op: ObjectiveBrowser, space: Space, currentTab: Tab | null): { width: number; height: number; preset: ViewportPreset } {
    if (space.viewportFollowsPane && space.remoteFit === null) {
      let pane = currentTab && currentTab.spaceId === space.id ? this.paneOfTab(currentTab) : null;
      if (!pane) {
        for (const tab of this.spaceTabs(op, space.id)) {
          pane = this.paneOfTab(tab);
          if (pane) break;
        }
      }
      if (!pane) pane = this.paneOf(op);
      if (!pane) {
        for (const tab of op.tabs.values()) {
          pane = this.paneOfTab(tab);
          if (pane) break;
        }
      }
      if (pane) return { width: pane.width, height: pane.height, preset: space.viewport.preset };
    }
    return { width: space.viewport.width, height: space.viewport.height, preset: space.viewport.preset };
  }

  /** 활성 탭의 실측만 논리 pane/뷰포트에 반영한다. */
  private applyNativePane(op: ObjectiveBrowser, size: { width: number; height: number; scale: number }): void {
    const paneSame = op.pane !== null && size.width === op.pane.width && size.height === op.pane.height && size.scale === op.pane.scale;
    op.pane = size;
    // 뷰 자리는 브라우저에 하나다 — pane 을 따르는 모든 스페이스가 같은 실측을 쓴다. 에뮬레이션 스페이스는 배율만 따른다.
    let changed = !paneSame;
    for (const space of op.spaces.values()) {
      if (!space.viewportFollowsPane) {
        if (size.scale !== space.viewport.scale) { space.viewport = { ...space.viewport, scale: size.scale }; changed = true; }
        continue;
      }
      if (size.width === space.viewport.width && size.height === space.viewport.height && size.scale === space.viewport.scale) continue;
      space.viewport = { ...space.viewport, width: size.width, height: size.height, scale: size.scale };
      changed = true;
    }
    if (changed) this.emitState(op);
  }

  /** 탭 고유 크기·색·모션·터치만 덧씌운다. 반응형 복귀는 저장한 크기 대신 매번 실제 페이지 자리를 읽는다. */
  private viewportFor(op: ObjectiveBrowser, tab: Tab): BrowserViewport {
    const inherited = this.spaceOfTab(op, tab).viewport;
    if (tab.viewport === undefined && tab.colorScheme === undefined && tab.reducedMotion === undefined && tab.touch === undefined) return inherited;
    const pane = this.paneOfTab(tab) ?? op.pane;
    const geometry = tab.viewport === "pane"
      ? { width: pane?.width ?? BROWSER_DEFAULT_VIEWPORT.width, height: pane?.height ?? BROWSER_DEFAULT_VIEWPORT.height, preset: "responsive" as const, setBy: null }
      : tab.viewport;
    return {
      ...inherited,
      ...geometry,
      scale: pane?.scale ?? inherited.scale,
      colorScheme: tab.colorScheme === undefined ? inherited.colorScheme : tab.colorScheme,
      reducedMotion: tab.reducedMotion === undefined ? (inherited.reducedMotion ?? null) : tab.reducedMotion,
      touch: tab.touch === undefined ? (inherited.touch ?? false) : tab.touch,
    };
  }

  /** 원격 맞춤이 서 있는 동안은 언제나 에뮬레이션이다 — 실행 측 창/표면 크기를 따르지 않는다. */
  private usesNativeLayout(space: Space, tab?: Tab): boolean {
    if (space.remoteFit !== null) return false;
    if (tab?.viewport !== undefined) return tab.viewport === "pane";
    return space.viewportFollowsPane;
  }

  /** 이 스페이스/탭에서 페이지가 지금 배치되는 논리 크기 — 원격 맞춤 > 탭 단위 뷰포트 > 스페이스 에뮬레이션 > pane. */
  private effectiveViewport(space: Space, pane: { readonly width: number; readonly height: number } | null, tab?: Tab): { width: number; height: number } | null {
    if (space.remoteFit) return { width: space.remoteFit.width, height: space.remoteFit.height };
    if (this.usesNativeLayout(space, tab)) return pane ? { width: pane.width, height: pane.height } : null;
    const fixed = tab?.viewport && tab.viewport !== "pane" ? tab.viewport : space.viewport;
    return { width: fixed.width, height: fixed.height };
  }

  /** 전이적 원격 맞춤을 세우고 리스를 건다 — 리스가 만료되면 실행 측 뷰포트로 스스로 돌아간다. */
  private setRemoteFit(op: ObjectiveBrowser, space: Space, size: { readonly width: number; readonly height: number }, owner: string | null): void {
    if (space.remoteFit) clearTimeout(space.remoteFit.timer);
    const timer = setTimeout(() => {
      const current = this.objectiveRecords.get(op.objectiveId)?.spaces.get(space.id);
      if (!current?.remoteFit || current.remoteFit.timer !== timer) return;
      this.clearRemoteFit(op, current, { reapply: true });
      this.emitState(op);
    }, REMOTE_FIT_TTL_MS);
    (timer as { unref?: () => void }).unref?.();
    space.remoteFit = { width: size.width, height: size.height, owner, at: Date.now(), timer };
  }

  /**
   * 특정 원격 세션이 선언한 전이적 원격 맞춤만 즉시 걷는다 — 다른 원격 세션이 소유한 맞춤은 보존한다.
   */
  clearRemoteFitsForOwner(owner: string): void {
    for (const op of this.objectiveRecords.values()) {
      let changed = false;
      for (const space of op.spaces.values()) {
        if (!space.remoteFit || space.remoteFit.owner !== owner) continue;
        this.clearRemoteFit(op, space, { reapply: true });
        changed = true;
      }
      if (changed) this.emitState(op);
    }
  }

  /**
   * 모든 스페이스의 전이적 원격 맞춤을 즉시 걷는다 — 서버 전체 정리용.
   * 맞춤은 스페이스의 뷰포트를 건드리지 않았으므로 곧바로 실행 측 크기로 돌아간다(리스 만료를 기다리지 않는다).
   */
  clearAllRemoteFits(): void {
    for (const op of this.objectiveRecords.values()) {
      let changed = false;
      for (const space of op.spaces.values()) {
        if (!space.remoteFit) continue;
        this.clearRemoteFit(op, space, { reapply: true });
        changed = true;
      }
      if (changed) this.emitState(op);
    }
  }

  /** 원격 맞춤을 걷는다. 스페이스의 뷰포트는 맞춤이 건드리지 않았으므로 그대로 복원된다. */
  private clearRemoteFit(op: ObjectiveBrowser, space: Space, options: { readonly reapply: boolean }): void {
    if (!space.remoteFit) return;
    clearTimeout(space.remoteFit.timer);
    space.remoteFit = null;
    if (!options.reapply) return;
    const client = this.client;
    if (!client) return;
    for (const tab of this.spaceTabs(op, space.id)) void this.applyViewport(client, tab, op).catch(() => undefined);
  }

  private computeFitScale(viewport: { readonly width: number; readonly height: number }, pane: { readonly width: number; readonly height: number } | null): number {
    if (!pane || pane.width <= 0 || pane.height <= 0) return 1;
    if (viewport.width <= pane.width && viewport.height <= pane.height) return 1;
    return Math.max(0.25, Math.min(1, pane.width / viewport.width, pane.height / viewport.height));
  }

  /**
   * V1(3): Emulation.setDeviceMetricsOverride({ scale }) 가 활성화된 동안 Chromium Input.dispatchMouseEvent 는
   * 전달된 좌표를 scale 로 나눠 페이지에 적중시킨다. 대기 중인 리사이즈 재적용을 먼저 비워 실제 적용 배율과 맞춘다.
   */
  private async ensureInputScale(client: CdpClient, tab: Tab, op: ObjectiveBrowser): Promise<number> {
    if (tab.viewportReapply !== undefined) {
      await this.applyViewport(client, tab, op).catch(() => undefined);
    }
    const scale = tab.emulatedScale;
    return typeof scale === "number" && Number.isFinite(scale) && scale > 0 && scale < 1 ? scale : 1;
  }

  private scaleCdpPoint(x: number, y: number, scale: number): { readonly x: number; readonly y: number } {
    if (scale >= 1) return { x: Math.round(x), y: Math.round(y) };
    return { x: Number((x * scale).toFixed(2)), y: Number((y * scale).toFixed(2)) };
  }

  /**
   * 뷰의 크기는 셸이 패널 자리에 맞춰 놓는다 — 반응형이면 에뮬레이션을 걷고, 프리셋·임의 크기·원격 맞춤은 뷰 안에서 흉내 낸다.
   * 원격 맞춤은 실행 측 창과 무관하게 시청 측이 선언한 크기를 그대로 에뮬레이션한다.
   * 대기 중인 재적용은 여기서 풀린다. 색 구성은 바뀌었을 때만 보내고, 새 문서가 뜬 뒤처럼 반드시 다시 알려야 하는
   * 곳은 `media` 로 강제한다.
   */
  private async applyViewport(client: CdpClient, tab: Tab, op: ObjectiveBrowser, options: { media?: boolean } = {}): Promise<void> {
    this.cancelViewportReapply(tab);
    const space = this.spaceOfTab(op, tab);
    const viewport = this.viewportFor(op, tab);
    const fit = space.remoteFit;
    const touchEnabled = !fit && (viewport.touch ?? (viewport.preset === "mobile" || viewport.preset === "tablet"));
    if (fit) {
      await client.send("Emulation.setDeviceMetricsOverride", { width: fit.width, height: fit.height, deviceScaleFactor: 0, mobile: false, screenWidth: fit.width, screenHeight: fit.height }, tab.sessionId);
      tab.emulatedScale = 1;
    } else if (this.usesNativeLayout(space, tab)) {
      await client.send("Emulation.clearDeviceMetricsOverride", {}, tab.sessionId).catch(() => undefined);
      tab.emulatedScale = 1;
    } else {
      const mobile = viewport.preset === "mobile" || viewport.preset === "tablet" || touchEnabled;
      const pane = this.paneOfTab(tab) ?? op.pane;
      const fitScale = viewport.displayScale === "actual" ? 1 : this.computeFitScale(viewport, pane);
      await client.send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 0,
        mobile,
        screenWidth: viewport.width,
        screenHeight: viewport.height,
        ...(fitScale < 1 ? { scale: fitScale } : {}),
      }, tab.sessionId);
      tab.emulatedScale = fitScale;
    }
    if (touchEnabled || tab.emulatedTouch === true) {
      if (options.media || tab.emulatedTouch !== touchEnabled) {
        await client.send(
          "Emulation.setTouchEmulationEnabled",
          touchEnabled ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
          tab.sessionId,
        ).catch(() => undefined);
        tab.emulatedTouch = touchEnabled;
      }
    }
    const scheme = viewport.colorScheme ?? "";
    const reducedMotion = viewport.reducedMotion ?? "";
    const mediaKey = `${scheme}|${reducedMotion}`;
    if (!options.media && tab.emulatedMedia === mediaKey) return;
    const features: { name: string; value: string }[] = [];
    if (scheme) features.push({ name: "prefers-color-scheme", value: scheme });
    if (reducedMotion) features.push({ name: "prefers-reduced-motion", value: reducedMotion });
    await client.send("Emulation.setEmulatedMedia", { features }, tab.sessionId);
    tab.emulatedMedia = mediaKey;
  }

  private scheduleViewportReapply(tab: Tab, op: ObjectiveBrowser): void {
    this.cancelViewportReapply(tab);
    tab.viewportReapply = setTimeout(() => {
      tab.viewportReapply = undefined;
      const client = this.client;
      if (!client || this.usesNativeLayout(this.spaceOfTab(op, tab), tab) || op.tabs.get(tab.id) !== tab) return;
      void this.applyViewport(client, tab, op).catch(() => undefined);
    }, VIEWPORT_REAPPLY_MS);
  }

  private cancelViewportReapply(tab: Tab): void {
    if (tab.viewportReapply === undefined) return;
    clearTimeout(tab.viewportReapply);
    tab.viewportReapply = undefined;
  }

  /**
   * 스페이스 또는 단일 탭(`options.tabId`, A3)의 뷰포트를 정한다.
   * `options.tabId`가 있으면 해당 탭에만 적용해 같은 스페이스의 형제 탭 뷰포트를 건드리지 않는다.
   */
  async setViewport(objectiveId: string, request: { preset?: ViewportPreset; width?: number; height?: number; displayScale?: DesktopBrowserViewportDisplayScale; colorScheme?: "light" | "dark" | null; reducedMotion?: BrowserReducedMotion | null; touch?: boolean }, actor: "user" | "agent", spaceId?: string, options?: { readonly remoteFit?: "set" | "clear"; readonly remoteFitOwner?: string; readonly tabId?: string }): Promise<BrowserViewport> {
    const op = this.objectiveRecord(objectiveId);
    if (options?.tabId) {
      const tab = this.tab(op, options.tabId);
      const space = this.spaceOfTab(op, tab);
      const current = this.viewportFor(op, tab);
      const prevEffective = this.effectiveViewport(space, this.paneOfTab(tab) ?? this.paneOf(op), tab);
      const explicitSize = request.width !== undefined && request.height !== undefined;
      const scaleOnly = request.preset === undefined && request.width === undefined && request.height === undefined && request.displayScale !== undefined;
      const displayOnly = request.preset === undefined && request.width === undefined && request.height === undefined && request.displayScale === undefined;
      if (scaleOnly) {
        if (!this.usesNativeLayout(space, tab)) {
          const nextScale = request.displayScale === "actual" ? "actual" : undefined;
          if (tab.viewport && tab.viewport !== "pane") {
            tab.viewport = { ...tab.viewport, ...(nextScale ? { displayScale: nextScale } : { displayScale: undefined }) };
          } else {
            tab.viewport = {
              preset: current.preset,
              width: current.width,
              height: current.height,
              setBy: current.setBy ?? actor,
              ...(nextScale ? { displayScale: nextScale } : {}),
            };
          }
        }
      } else if (!displayOnly) {
        const preset = request.preset ?? (explicitSize || request.width || request.height ? "responsive" : current.preset);
        const resolved = resolveBrowserViewportSize({ preset, width: request.width, height: request.height, current, pane: this.paneOfTab(tab) ?? this.paneOf(op) });
        const nextScale = resolved.followsPane
          ? undefined
          : request.displayScale !== undefined
            ? (request.displayScale === "actual" ? "actual" : undefined)
            : (preset === current.preset && !explicitSize ? current.displayScale : undefined);
        tab.viewport = resolved.followsPane
          ? (space.viewportFollowsPane ? undefined : "pane")
          : { width: resolved.width, height: resolved.height, preset, setBy: actor, ...(nextScale ? { displayScale: nextScale } : {}) };
        const nextTouch = request.touch ?? (preset === "mobile" || preset === "tablet");
        tab.touch = resolved.followsPane && space.viewportFollowsPane && request.touch === undefined && (space.viewport.touch ?? false) === nextTouch
          ? undefined
          : nextTouch;
      } else if (request.touch !== undefined) {
        tab.touch = request.touch;
      }
      if (request.colorScheme !== undefined) tab.colorScheme = request.colorScheme;
      if (request.reducedMotion !== undefined) tab.reducedMotion = request.reducedMotion;
      const nextEffective = this.effectiveViewport(space, this.paneOfTab(tab) ?? this.paneOf(op), tab);
      const sizeChanged = !displayOnly && !scaleOnly && (
        prevEffective?.width !== nextEffective?.width
        || prevEffective?.height !== nextEffective?.height
      );
      if (sizeChanged) this.resetPresenceMaskForEpoch(tab);
      if (this.client) await this.applyViewport(this.client, tab, op);
      this.emitState(op);
      if (sizeChanged && this.isPresenceProbeEligible(op, tab)) {
        this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
      }
      return this.viewportFor(op, tab);
    }
    if (spaceId !== undefined) this.admitSpace(spaceId);
    const targetSpace = spaceId ?? this.activeSpace(op)?.id ?? null;
    // 원격 맞춤 해제만 하는 요청(시청 셸이 닫힐 때)은 프리셋도 색 구성도 건드리지 않는다.
    // 다른 원격 세션이 이미 같은 스페이스의 맞춤을 덮어썼다면 그 소유자의 맞춤은 지우지 않는다.
    if (options?.remoteFit === "clear" && request.preset === undefined && request.width === undefined && request.height === undefined && request.displayScale === undefined) {
      const space = targetSpace ? this.space(op, targetSpace) : null;
      const requestedOwner = options.remoteFitOwner;
      if (space && space.remoteFit && (requestedOwner === undefined || space.remoteFit.owner === null || space.remoteFit.owner === requestedOwner)) {
        this.clearRemoteFit(op, space, { reapply: true });
        this.emitState(op);
      }
      return space?.viewport ?? this.state(objectiveId).viewport;
    }
    // 색 구성만 맞추는 요청(테마 따라가기)은 표시 동기화다 — 띄운 스페이스가 없으면 모든 스페이스에 건다.
    const scaleOnly = request.preset === undefined && request.width === undefined && request.height === undefined && request.displayScale !== undefined;
    const displayOnly = request.preset === undefined && request.width === undefined && request.height === undefined && request.displayScale === undefined;
    const spaces = displayOnly && !spaceId ? [...op.spaces.values()] : targetSpace ? [this.space(op, targetSpace)] : [];
    if (spaces.length === 0) return this.state(objectiveId).viewport;
    if (displayOnly) {
      for (const space of spaces) {
        space.viewport = {
          ...space.viewport,
          colorScheme: request.colorScheme === undefined ? space.viewport.colorScheme : request.colorScheme,
          reducedMotion: request.reducedMotion === undefined ? (space.viewport.reducedMotion ?? null) : request.reducedMotion,
          ...(request.touch !== undefined ? { touch: request.touch } : {}),
        };
      }
      if (this.client) for (const tab of op.tabs.values()) if (spaces.some((space) => space.id === tab.spaceId)) await this.applyViewport(this.client, tab, op).catch(() => undefined);
      this.emitState(op);
      return spaces[0]!.viewport;
    }
    const space = spaces[0]!;
    if (scaleOnly) {
      const nextScale = request.displayScale === "actual" ? "actual" : undefined;
      const activeTab = op.activeTabId ? op.tabs.get(op.activeTabId) ?? null : null;
      const activeTabInSpace = activeTab && activeTab.spaceId === space.id ? activeTab : null;
      if (activeTabInSpace && activeTabInSpace.viewport && activeTabInSpace.viewport !== "pane") {
        activeTabInSpace.viewport = {
          ...activeTabInSpace.viewport,
          ...(nextScale ? { displayScale: nextScale } : { displayScale: undefined }),
        };
      } else if (!space.viewportFollowsPane) {
        space.viewport = {
          ...space.viewport,
          ...(nextScale ? { displayScale: nextScale } : { displayScale: undefined }),
        };
      }
      const tabs = this.spaceTabs(op, space.id);
      if (this.client) {
        for (const tab of tabs) await this.applyViewport(this.client, tab, op).catch(() => undefined);
      }
      this.emitState(op);
      return activeTabInSpace ? this.viewportFor(op, activeTabInSpace) : space.viewport;
    }
    const remoteFit = options?.remoteFit;
    const explicitSize = request.width !== undefined && request.height !== undefined;
    if (remoteFit === "set" && explicitSize) {
      // 시청 스테이지가 선언한 전이적 맞춤 — 스페이스의 뷰포트/프리셋은 건드리지 않는다.
      const resolved = resolveBrowserViewportSize({ preset: "responsive", width: request.width, height: request.height, current: space.viewport, pane: this.paneOf(op) });
      const prevFit = space.remoteFit;
      const fitSizeChanged = !prevFit || prevFit.width !== resolved.width || prevFit.height !== resolved.height;
      this.setRemoteFit(op, space, resolved, options?.remoteFitOwner ?? null);
      if (fitSizeChanged) {
        if (this.client) for (const tab of this.spaceTabs(op, space.id)) await this.applyViewport(this.client, tab, op).catch(() => undefined);
        for (const tab of this.spaceTabs(op, space.id)) {
          this.resetPresenceMaskForEpoch(tab);
        }
        this.emitState(op);
        for (const tab of this.spaceTabs(op, space.id)) {
          if (this.isPresenceProbeEligible(op, tab)) this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
        }
      }
      return { ...space.viewport, width: resolved.width, height: resolved.height, preset: "responsive", setBy: null };
    }
    const prevSpaceTabs = this.spaceTabs(op, space.id);
    const prevEffectiveByTab = new Map(
      prevSpaceTabs.map((tab) => [tab.id, this.effectiveViewport(space, this.paneOfTab(tab) ?? this.paneOf(op), tab)]),
    );
    // 프리셋·크기 선택이 맞춤보다 먼저다 — 원격 메뉴의 복귀와 로컬 표시줄의 선택이 같은 규칙이고,
    // 스테이지 맞춤은 그 프리셋이 responsive 일 때 다음 리스에 다시 선다.
    if (request.preset !== undefined || explicitSize) this.clearRemoteFit(op, space, { reapply: false });
    const preset = request.preset ?? (request.width || request.height ? "responsive" : space.viewport.preset);
    const resolved = resolveBrowserViewportSize({
      preset,
      width: request.width,
      height: request.height,
      current: space.viewport,
      pane: this.paneOf(op),
    });
    // 칸을 따르는 복귀는 사람이 크기를 정한 상태가 아니다.
    const setBy = resolved.followsPane ? null : actor;
    const scale = op.pane?.scale ?? space.viewport.scale;
    const nextTouch = request.touch ?? (preset === "mobile" || preset === "tablet");
    space.viewportFollowsPane = resolved.followsPane;
    const nextDisplayScale = resolved.followsPane
      ? undefined
      : request.displayScale !== undefined
        ? (request.displayScale === "actual" ? "actual" : undefined)
        : (preset === space.viewport.preset && !explicitSize ? space.viewport.displayScale : undefined);
    space.viewport = {
      width: resolved.width,
      height: resolved.height,
      scale,
      preset,
      setBy,
      ...(nextDisplayScale ? { displayScale: nextDisplayScale } : {}),
      colorScheme: request.colorScheme === undefined ? space.viewport.colorScheme : request.colorScheme,
      reducedMotion: request.reducedMotion === undefined ? (space.viewport.reducedMotion ?? null) : request.reducedMotion,
      touch: nextTouch,
    };
    const tabs = this.spaceTabs(op, space.id);
    // 사람이 스페이스를 반응형으로 복원할 때는 이 스페이스의 탭 단위 뷰포트도 함께 해제해 기대대로 복구한다.
    if (resolved.followsPane) {
      for (const tab of tabs) {
        if (actor === "user" || tab.viewport === "pane") tab.viewport = undefined;
        if (actor === "user") {
          tab.colorScheme = undefined;
          tab.reducedMotion = undefined;
          tab.touch = undefined;
        }
      }
    }
    if (this.client) {
      for (const tab of tabs) await this.applyViewport(this.client, tab, op).catch(() => undefined);
      // 반응형 복귀 직후 셸 size 이벤트가 다시 안 올 수 있다(pane 자리는 그대로). 레이아웃 실측으로 논리 크기를 맞춘다.
      if (space.viewportFollowsPane) {
        const probe = (op.activeTabId ? tabs.find((tab) => tab.id === op.activeTabId) : undefined) ?? tabs[0];
        if (probe) {
          const layout = this.layoutViewport(op, probe);
          if (layout && (layout.width !== space.viewport.width || layout.height !== space.viewport.height)) {
            space.viewport = { ...space.viewport, width: layout.width, height: layout.height };
            if (!op.pane) op.pane = { width: layout.width, height: layout.height, scale: space.viewport.scale };
          }
        }
      }
    }
    const changedTabs: Tab[] = [];
    for (const tab of tabs) {
      const prev = prevEffectiveByTab.get(tab.id) ?? null;
      const next = this.effectiveViewport(space, this.paneOfTab(tab) ?? this.paneOf(op), tab);
      if (prev?.width !== next?.width || prev?.height !== next?.height) {
        this.resetPresenceMaskForEpoch(tab);
        changedTabs.push(tab);
      }
    }
    this.emitState(op);
    for (const tab of changedTabs) {
      if (this.isPresenceProbeEligible(op, tab)) this.schedulePresenceMaskProbe(op, tab, { resetTimer: true });
    }
    return space.viewport;
  }

  // ---------- 입력 ----------

  async mouse(objectiveId: string, input: { type: "move" | "down" | "up" | "click" | "wheel"; x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number; deltaX?: number; deltaY?: number; modifiers?: Modifiers; silentPointer?: boolean; pointerAt?: { readonly x: number; readonly y: number } }, tabId?: string | null): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const button = input.button ?? "left";
    const modifiers = modifierBits(input.modifiers ?? { alt: false, ctrl: false, meta: false, shift: false });
    // 페이지 마우스 이벤트의 clientX/Y 는 정수다 — ControlGuard(notePointer)에는 에뮬레이션 프레임 기준 좌표를, CDP 에는 fitScale 보정 좌표를 보낸다.
    const pointerBase = input.pointerAt
      ? { x: Math.round(input.pointerAt.x), y: Math.round(input.pointerAt.y) }
      : { x: Math.round(input.x), y: Math.round(input.y) };
    this.guardInput(op, tab);
    const scale = await this.ensureInputScale(client, tab, op);
    this.guardInput(op, tab);
    const base = { ...this.scaleCdpPoint(input.x, input.y, scale), modifiers };
    const pointerKind = input.type === "wheel" ? "scroll" : input.type === "down" || input.type === "click" ? "click" : "move";
    if (!input.silentPointer) this.notePointer(op, tab, pointerKind, pointerBase);
    if (input.type === "wheel") { await client.send("Input.dispatchMouseEvent", { ...base, type: "mouseWheel", deltaX: input.deltaX ?? 0, deltaY: input.deltaY ?? 0 }, tab.sessionId); return; }
    if (input.type === "move") {
      // 누른 채 움직이면 드래그다 — Chromium 은 mouseMoved 에 실린 button/buttons 로 드래그·선택을 이어간다.
      const held = op.pointer;
      await client.send("Input.dispatchMouseEvent", { ...base, type: "mouseMoved", button: held?.button ?? "none", ...(held ? { buttons: held.buttons } : {}) }, tab.sessionId);
      return;
    }
    const clickCount = input.clickCount ?? 1;
    const buttons = button === "left" ? 1 : button === "right" ? 2 : 4;
    if (input.type === "down" || input.type === "click") { op.pointer = { button, buttons }; await client.send("Input.dispatchMouseEvent", { ...base, type: "mousePressed", button, buttons, clickCount }, tab.sessionId); }
    if (input.type === "up" || input.type === "click") { op.pointer = null; await client.send("Input.dispatchMouseEvent", { ...base, type: "mouseReleased", button, clickCount }, tab.sessionId); }
  }

  async click(objectiveId: string, x: number, y: number, options: { button?: "left" | "right" | "middle"; clickCount?: number; pointerAt?: { readonly x: number; readonly y: number } } = {}, tabId?: string | null): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const button = options.button ?? "left";
    const count = options.clickCount ?? 1;
    const buttons = button === "left" ? 1 : button === "right" ? 2 : 4;
    const pointerBase = options.pointerAt
      ? { x: Math.round(options.pointerAt.x), y: Math.round(options.pointerAt.y) }
      : { x: Math.round(x), y: Math.round(y) };
    this.guardInput(op, tab);
    const scale = await this.ensureInputScale(client, tab, op);
    this.guardInput(op, tab);
    const base = { ...this.scaleCdpPoint(x, y, scale), modifiers: 0 };
    this.notePointer(op, tab, "click", pointerBase);
    // 고칠 것 #5: mouseMoved를 단독 await하면 저Hz/백그라운드 Chromium(Win ARM64 1Hz BeginMainFrame)에서 ~1,000ms 병합 대기가 발생한다.
    // mouseMoved·mousePressed·mouseReleased를 단일 배치(dispatchMany)로 파이프라인 전송해 즉시 플러시하고 왕복도 1회로 줄인다.
    const held = op.pointer;
    const commands: { readonly method: string; readonly params: Record<string, unknown>; readonly sessionId: string }[] = [
      {
        method: "Input.dispatchMouseEvent",
        params: { ...base, type: "mouseMoved", button: held?.button ?? "none", ...(held ? { buttons: held.buttons } : {}) },
        sessionId: tab.sessionId,
      },
    ];
    for (let i = 1; i <= count; i += 1) {
      commands.push(
        { method: "Input.dispatchMouseEvent", params: { ...base, type: "mousePressed", button, buttons, clickCount: i }, sessionId: tab.sessionId },
        { method: "Input.dispatchMouseEvent", params: { ...base, type: "mouseReleased", button, clickCount: i }, sessionId: tab.sessionId },
      );
    }
    op.pointer = null;
    if (client.dispatchMany) {
      await client.dispatchMany(commands);
      return;
    }
    await Promise.all(commands.map((command) => client.send(command.method, command.params, command.sessionId)));
  }

  /** 좌표 클릭 — 기존 `click` 과 동일하게 CDP 포인터를 보내고, 맞은 요소 진단만 덧붙인다(성공 추정 없음). */
  async clickAt(objectiveId: string, x: number, y: number, options: { button?: "left" | "right" | "middle"; clickCount?: number; signal?: AbortSignal } = {}, tabId?: string | null): Promise<BrowserClickDispatch> {
    const button = options.button ?? "left";
    const clickCount = options.clickCount ?? 1;
    this.throwIfAborted(options.signal);
    // 진단 중 노드가 교체돼도 기존 저수준 좌표 입력을 막지 않는다. 중단은 아래에서 별도로 확인한다.
    const hit = await this.probePoint(objectiveId, x, y, tabId).catch(() => null);
    this.throwIfAborted(options.signal);
    await this.click(objectiveId, x, y, { button, clickCount }, tabId);
    const note = hit?.disabled ? "Hit target reports disabled=true; input was still dispatched." : null;
    return { dispatched: true, x: Math.round(x), y: Math.round(y), button, clickCount, ref: null, hit, note };
  }

  /** 터치 탭 — CDP Input.dispatchTouchEvent(touchStart → touchEnd)를 보낸다. fitScale < 1 일 때 좌표를 보정한다. */
  async tap(objectiveId: string, x: number, y: number, options: { pointerAt?: { readonly x: number; readonly y: number } } = {}, tabId?: string | null): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const pointerBase = options.pointerAt
      ? { x: Math.round(options.pointerAt.x), y: Math.round(options.pointerAt.y) }
      : { x: Math.round(x), y: Math.round(y) };
    this.guardInput(op, tab);
    const scale = await this.ensureInputScale(client, tab, op);
    this.guardInput(op, tab);
    const pt = this.scaleCdpPoint(x, y, scale);
    this.notePointer(op, tab, "click", pointerBase);
    const commands: { readonly method: string; readonly params: Record<string, unknown>; readonly sessionId: string }[] = [
      {
        method: "Input.dispatchTouchEvent",
        params: { type: "touchStart", touchPoints: [{ x: pt.x, y: pt.y, id: 0, radiusX: 1, radiusY: 1, force: 1 }], modifiers: 0 },
        sessionId: tab.sessionId,
      },
      {
        method: "Input.dispatchTouchEvent",
        params: { type: "touchEnd", touchPoints: [], modifiers: 0 },
        sessionId: tab.sessionId,
      },
    ];
    if (client.dispatchMany) {
      await client.dispatchMany(commands);
      return;
    }
    for (const command of commands) {
      await client.send(command.method, command.params, command.sessionId);
    }
  }

  /** 좌표 터치 탭 — CDP 터치 이벤트를 보내고 맞은 요소 진단만 덧붙인다(성공 추정 없음). */
  async tapAt(objectiveId: string, x: number, y: number, options: { signal?: AbortSignal } = {}, tabId?: string | null): Promise<BrowserTapDispatch> {
    this.throwIfAborted(options.signal);
    const hit = await this.probePoint(objectiveId, x, y, tabId).catch(() => null);
    this.throwIfAborted(options.signal);
    await this.tap(objectiveId, x, y, {}, tabId);
    const note = hit?.disabled ? "Hit target reports disabled=true; input was still dispatched." : null;
    return { dispatched: true, x: Math.round(x), y: Math.round(y), ref: null, hit, note };
  }

  /**
   * ref 터치 탭 — clickRef 와 같은 가시성·안정화·히트 테스트를 거친 뒤 실제 CDP 터치 이벤트를 보낸다.
   */
  async tapRef(objectiveId: string, ref: string, options: { signal?: AbortSignal; verifyTarget?: BrowserTarget } = {}, tabId?: string | null): Promise<BrowserTapDispatch> {
    const resolved = await this.resolveRefActionPoint(objectiveId, ref, options, tabId);
    this.throwIfAborted(options.signal);
    await this.tap(objectiveId, resolved.x, resolved.y, resolved.pointerAt ? { pointerAt: resolved.pointerAt } : {}, tabId);
    return { dispatched: true, x: Math.round(resolved.x), y: Math.round(resolved.y), ref, hit: resolved.hit, note: null };
  }

  /**
   * ref 클릭 — scrollIntoView → 기하 안정화 → 히트 테스트 → 실제 CDP 포인터.
   * stale / disabled / occluded 는 명확히 거절하고, 보낸 뒤에는 성공을 추정하지 않는다.
   */
  async clickRef(objectiveId: string, ref: string, options: { button?: "left" | "right" | "middle"; clickCount?: number; signal?: AbortSignal; verifyTarget?: BrowserTarget } = {}, tabId?: string | null): Promise<BrowserClickDispatch> {
    const button = options.button ?? "left";
    const clickCount = options.clickCount ?? 1;
    const resolved = await this.resolveRefActionPoint(objectiveId, ref, options, tabId);
    this.throwIfAborted(options.signal);
    await this.click(objectiveId, resolved.x, resolved.y, { button, clickCount, ...(resolved.pointerAt ? { pointerAt: resolved.pointerAt } : {}) }, tabId);
    return { dispatched: true, x: Math.round(resolved.x), y: Math.round(resolved.y), button, clickCount, ref, hit: resolved.hit, note: null };
  }

  private async resolveRefActionPoint(objectiveId: string, ref: string, options: { signal?: AbortSignal; verifyTarget?: BrowserTarget } = {}, tabId?: string | null): Promise<{ readonly x: number; readonly y: number; readonly pointerAt?: { readonly x: number; readonly y: number }; readonly hit: { readonly tag: string; readonly id: string | null; readonly text: string; readonly disabled: boolean; readonly selector: string } | null }> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const signal = options.signal;
    this.throwIfAborted(signal);
    const { objectId, backendNodeId } = await this.resolveRef(client, tab, ref);
    try {
      // 고칠 것 #5 + A1: isConnected·뷰포트 가시성 확인·필요 시에만 scrollIntoView(동일 출처 iframe 포함)를 단일 CDP 왕복으로 통합한다.
      // 요소 일부가 화면 가장자리에 걸쳤더라도 실제로 누를 지점이 이미 뷰포트 안에 보이고 히트 테스트에 닿으면 스크롤하지 않는다.
      const prep = await client.send<{ result: { value?: { connected: boolean; scrolled: boolean; hasBox: boolean } } }>("Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        functionDeclaration: `function(){
          const el = this;
          if (!el || !el.isConnected) return { connected: false, scrolled: false, hasBox: false };
          const doc = el.ownerDocument || document;
          const win = doc.defaultView || window;
          const inView = (node, w) => {
            if (!node.getBoundingClientRect || !w) return false;
            const r = node.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) return false;
            const vv = w === window.top ? w.visualViewport : null;
            if (vv && Number.isFinite(vv.width) && Number.isFinite(vv.height) && vv.width > 0 && vv.height > 0) {
              return r.top >= vv.offsetTop && r.left >= vv.offsetLeft && r.bottom <= vv.offsetTop + vv.height && r.right <= vv.offsetLeft + vv.width;
            }
            return r.top >= 0 && r.left >= 0 && r.bottom <= w.innerHeight && r.right <= w.innerWidth;
          };
          const pointInView = (px, py, w) => {
            if (!w || !Number.isFinite(px) || !Number.isFinite(py)) return false;
            const vv = w === window.top ? w.visualViewport : null;
            if (vv && Number.isFinite(vv.width) && Number.isFinite(vv.height) && vv.width > 0 && vv.height > 0) {
              return px >= vv.offsetLeft && px < vv.offsetLeft + vv.width && py >= vv.offsetTop && py < vv.offsetTop + vv.height;
            }
            return px >= 0 && px < w.innerWidth && py >= 0 && py < w.innerHeight;
          };
          const hasClickablePointInView = () => {
            if (!doc || typeof doc.elementFromPoint !== 'function') return false;
            const tag = el.tagName ? el.tagName.toLowerCase() : '';
            const associatedLabels = [];
            if (tag === 'input') {
              if (el.labels && el.labels.length) {
                for (const lbl of el.labels) {
                  if (lbl && lbl.isConnected && !associatedLabels.includes(lbl)) associatedLabels.push(lbl);
                }
              }
              const enclosing = el.closest ? el.closest('label') : null;
              if (enclosing && enclosing.isConnected && !associatedLabels.includes(enclosing) && (!enclosing.control || enclosing.control === el)) {
                associatedLabels.push(enclosing);
              }
            }
            const isAssociatedLabelHit = (node) => {
              if (!node || !associatedLabels.length) return false;
              for (const lbl of associatedLabels) {
                if (lbl === node || lbl.contains(node)) {
                  let cur = node;
                  while (cur && cur !== lbl) {
                    const t = cur.tagName ? cur.tagName.toLowerCase() : '';
                    if (cur !== el && (t === 'a' || t === 'button' || t === 'select' || t === 'textarea' || t === 'input')) return false;
                    cur = cur.parentElement;
                  }
                  return true;
                }
              }
              return false;
            };
            const candidates = [];
            const seen = new Set();
            const pushRect = (rect, u = 0.5, v = 0.5) => {
              if (!rect || rect.width < 1 || rect.height < 1) return;
              const cx = rect.left + rect.width * u;
              const cy = rect.top + rect.height * v;
              const key = Math.round(cx * 2) + ',' + Math.round(cy * 2);
              if (seen.has(key)) return;
              seen.add(key);
              candidates.push({ x: cx, y: cy });
            };
            const collect = (node) => {
              if (node.getClientRects) {
                for (const cr of node.getClientRects()) pushRect(cr);
              }
              if (node.getBoundingClientRect) pushRect(node.getBoundingClientRect());
            };
            collect(el);
            for (const lbl of associatedLabels) collect(lbl);
            ${BUTTON_POINTS}
            if (!candidates.length) return false;
            const roots = [];
            for (let root = el.getRootNode ? el.getRootNode() : null; root && root.host; root = root.host.getRootNode ? root.host.getRootNode() : null) roots.unshift(root);
            for (const cand of candidates) {
              if (!pointInView(cand.x, cand.y, win)) continue;
              let top = doc.elementFromPoint(cand.x, cand.y);
              for (const root of roots) {
                if (top !== root.host) break;
                top = root.elementFromPoint(cand.x, cand.y);
              }
              if (!top || !(el === top || (el.contains && el.contains(top)) || isAssociatedLabelHit(top))) continue;
              let x = cand.x, y = cand.y;
              let curWin = win;
              let frameBlocked = false;
              while (curWin && curWin !== window.top) {
                let frameEl = null;
                try { frameEl = curWin.frameElement; } catch { frameBlocked = true; break; }
                if (!frameEl) break;
                const fr = frameEl.getBoundingClientRect();
                x += fr.left + (frameEl.clientLeft || 0);
                y += fr.top + (frameEl.clientTop || 0);
                const parentWin = curWin.parent;
                if (!pointInView(x, y, parentWin)) { frameBlocked = true; break; }
                const pDoc = frameEl.ownerDocument;
                if (pDoc && typeof pDoc.elementFromPoint === 'function') {
                  let pTop = pDoc.elementFromPoint(x, y);
                  const pRoots = [];
                  for (let root = frameEl.getRootNode ? frameEl.getRootNode() : null; root && root.host; root = root.host.getRootNode ? root.host.getRootNode() : null) pRoots.unshift(root);
                  for (const root of pRoots) { if (pTop !== root.host) break; pTop = root.elementFromPoint(x, y); }
                  if (!pTop || (pTop !== frameEl && !(frameEl.contains && frameEl.contains(pTop)))) { frameBlocked = true; break; }
                }
                curWin = parentWin;
              }
              if (!frameBlocked) return true;
            }
            return false;
          };
          let scrolled = false;
          if (!hasClickablePointInView()) {
            const frames = [];
            let curWin = win;
            while (curWin && curWin !== window.top) {
              try { if (curWin.frameElement) frames.unshift({ el: curWin.frameElement, win: curWin.parent }); curWin = curWin.parent; } catch { break; }
            }
            for (const frame of frames) {
              if (!inView(frame.el, frame.win)) { frame.el.scrollIntoView({ block: 'center', inline: 'center' }); scrolled = true; }
            }
            if (!inView(el, win)) { el.scrollIntoView({ block: 'center', inline: 'center' }); scrolled = true; }
          }
          const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
          return { connected: true, scrolled, hasBox: r.width >= 1 && r.height >= 1 };
        }`,
      }, tab.sessionId);
      const prepVal = prep?.result?.value;
      if (prepVal?.connected === false) throw new BrowserPolicyError("browser_ref_unknown", `${ref} no longer points at a live element. Call observe, read_page, or find again and use a fresh ref.`, { ref });
      this.throwIfAborted(signal);
      // 이미 뷰포트 안에 있고 상자가 유효하면 불필요한 rAF 안정화 대기를 건너뛰어 백그라운드/저Hz 렌더러(Win ARM64 1Hz rAF 쓰로틀링)의 2~3초 지연을 제거한다.
      const center = (!prepVal || prepVal.scrolled || !prepVal.hasBox)
        ? await this.stableBoxCenter(client, tab, backendNodeId, signal)
        : null;
      this.throwIfAborted(signal);
      if (options.verifyTarget) {
        const freshRef = await this.resolveTargetRef(tab, client, options.verifyTarget);
        this.throwIfAborted(signal);
        if (tab.refs.get(freshRef) !== backendNodeId) {
          throw new BrowserPolicyError("browser_ref_unknown", "Target changed before action dispatch; observe again and retry.", { ref });
        }
      }
      // 스크롤로 가상 목록이 같은 버튼을 다른 항목에 재사용할 수 있다.
      await this.verifyRefRowContextForTab(client, tab, ref, backendNodeId);
      this.throwIfAborted(signal);
      const frameId = tab.refFrames.get(backendNodeId);
      const local = !!frameId && !!tab.frameOwners?.has(frameId);
      const probe = await client.send<{ result: { value?: { ok: boolean; reason?: string; x: number; y: number; scale?: number; disabled: boolean; hit: { tag: string; id: string | null; text: string; disabled: boolean; selector: string } | null } } }>("Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        functionDeclaration: HIT_TEST_FUNCTION,
        arguments: [{ value: local }],
      }, tab.sessionId);
      const value = probe.result.value;
      if (!value) throw new BrowserPolicyError("browser_ref_unresolved", `${ref} could not be hit-tested. Call observe, read_page, or find again and use a fresh ref.`);
      if (value.reason === "not_visible") throw new BrowserPolicyError("browser_ref_not_visible", `${ref} has no visible box after scrolling into view.`, { ref });
      if (value.reason === "disabled" || value.disabled) throw new BrowserPolicyError("browser_ref_disabled", `${ref} is disabled.`, { ref, hit: value.hit });
      if (value.reason === "occluded" || value.reason === "no_hit") throw new BrowserPolicyError("browser_ref_occluded", `${ref} is not the topmost element at its center${value.hit ? ` (hit ${value.hit.selector || value.hit.tag})` : ""}.`, { ref, hit: value.hit, x: value.x, y: value.y });
      if (!value.ok) throw new BrowserPolicyError("browser_ref_unresolved", `${ref} could not be clicked (${value.reason ?? "unknown"}).`, { ref });
      if (local) {
        const point = await this.framePoint(client, tab, frameId, value.x, value.y);
        return { ...point, hit: value.hit };
      }
      const x = Number.isFinite(value.x) ? value.x : (center?.x ?? 0);
      const y = Number.isFinite(value.y) ? value.y : (center?.y ?? 0);
      const vvScale = typeof value.scale === "number" && Number.isFinite(value.scale) && value.scale > 0 ? value.scale : 1;
      const pointerAt = vvScale !== 1 ? { x: x * vvScale, y: y * vvScale } : undefined;
      return { x, y, pointerAt, hit: value.hit };
    } catch (error) {
      this.rethrowStaleRef(ref, error);
      throw error;
    } finally {
      void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
    }
  }

  // 교차 출처 자식의 window.frameElement는 null이다. 소유 문서에서 경계마다 다시 가림을 검사한다.
  private async framePoint(client: CdpClient, tab: Tab, frameId: string, x: number, y: number) {
    for (let depth = 0; depth < 8; depth++) {
      const backendNodeId = tab.frameOwners?.get(frameId);
      if (backendNodeId === undefined) break;
      const owner = await client.send<{ node: { frameId?: string } }>("DOM.describeNode", { backendNodeId }, tab.sessionId);
      if (owner.node.frameId !== frameId) break;
      const { object } = await client.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId }, tab.sessionId);
      try {
        const { result } = await client.send<{ result: { value?: { x: number; y: number; scale: number } } }>("Runtime.callFunctionOn", {
          objectId: object.objectId, returnByValue: true, arguments: [{ value: x }, { value: y }],
          functionDeclaration: `function(x, y) {
            if (!this.isConnected || !this.offsetWidth || !this.offsetHeight) return null;
            const r = this.getBoundingClientRect();
            x = r.left + (x + this.clientLeft) * r.width / this.offsetWidth;
            y = r.top + (y + this.clientTop) * r.height / this.offsetHeight;
            let hit = this.ownerDocument.elementFromPoint(x, y);
            const roots = [];
            for (let root = this.getRootNode(); root.host; root = root.host.getRootNode()) roots.unshift(root);
            for (const root of roots) {
              if (hit !== root.host) return null;
              hit = root.elementFromPoint(x, y);
            }
            if (hit !== this) return null;
            const vv = window.visualViewport;
            return { x: x - (vv?.offsetLeft || 0), y: y - (vv?.offsetTop || 0), scale: vv?.scale || 1 };
          }`,
        }, tab.sessionId);
        const point = result.value;
        if (!point) throw new BrowserPolicyError("browser_ref_occluded", "The containing frame is not topmost at the target point.");
        x = point.x;
        y = point.y;
        const parent = tab.refFrames.get(backendNodeId);
        if (parent === tab.frameId) return { x, y, pointerAt: point.scale === 1 ? undefined : { x: x * point.scale, y: y * point.scale } };
        if (!parent) break;
        frameId = parent;
      } finally {
        void client.send("Runtime.releaseObject", { objectId: object.objectId }, tab.sessionId).catch(() => undefined);
      }
    }
    throw new BrowserPolicyError("browser_ref_unknown", "The containing frame changed. Observe again before acting.");
  }

  /** A2: ref 호버 — 가시성·연결 확인 → 필요 시 스크롤 → 실제 CDP 마우스 이동. */
  async hoverRef(objectiveId: string, ref: string, options: { signal?: AbortSignal } = {}, tabId?: string | null): Promise<{ dispatched: true; ref: string; method: "hover"; x: number; y: number }> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const signal = options.signal;
    this.throwIfAborted(signal);
    const { objectId, backendNodeId } = await this.resolveRef(client, tab, ref);
    await this.verifyRefRowContextForTab(client, tab, ref, backendNodeId);
    try {
      const prep = await client.send<{ result: { value?: { connected: boolean; visible: boolean; scrolled: boolean; x: number; y: number; scale?: number } } }>("Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        functionDeclaration: `function(){
          const el = this;
          if (!el || !el.isConnected) return { connected: false, visible: false, scrolled: false, x: 0, y: 0, scale: 1 };
          const doc = el.ownerDocument || document;
          const win = doc.defaultView || window;
          const cs = win.getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return { connected: true, visible: false, scrolled: false, x: 0, y: 0, scale: 1 };
          const inView = (node, w) => {
            if (!node.getBoundingClientRect || !w) return false;
            const r = node.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) return false;
            const vv = w === window.top ? w.visualViewport : null;
            if (vv && Number.isFinite(vv.width) && Number.isFinite(vv.height) && vv.width > 0 && vv.height > 0) {
              return r.top >= vv.offsetTop && r.left >= vv.offsetLeft && r.bottom <= vv.offsetTop + vv.height && r.right <= vv.offsetLeft + vv.width;
            }
            return r.top >= 0 && r.left >= 0 && r.bottom <= w.innerHeight && r.right <= w.innerWidth;
          };
          const pointInView = (px, py, w) => {
            if (!w || !Number.isFinite(px) || !Number.isFinite(py)) return false;
            const vv = w === window.top ? w.visualViewport : null;
            if (vv && Number.isFinite(vv.width) && Number.isFinite(vv.height) && vv.width > 0 && vv.height > 0) {
              return px >= vv.offsetLeft && px < vv.offsetLeft + vv.width && py >= vv.offsetTop && py < vv.offsetTop + vv.height;
            }
            return px >= 0 && px < w.innerWidth && py >= 0 && py < w.innerHeight;
          };
          const hasHoverPointInView = () => {
            if (!el.getBoundingClientRect || !doc || typeof doc.elementFromPoint !== 'function') return false;
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) return false;
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            if (!pointInView(cx, cy, win)) return false;
            let top = doc.elementFromPoint(cx, cy);
            const roots = [];
            for (let root = el.getRootNode ? el.getRootNode() : null; root && root.host; root = root.host.getRootNode ? root.host.getRootNode() : null) roots.unshift(root);
            for (const root of roots) { if (top !== root.host) break; top = root.elementFromPoint(cx, cy); }
            if (!top || !(el === top || (el.contains && el.contains(top)))) return false;
            let x = cx, y = cy, curWin = win;
            while (curWin && curWin !== window.top) {
              let frameEl = null;
              try { frameEl = curWin.frameElement; } catch { return false; }
              if (!frameEl) break;
              const fr = frameEl.getBoundingClientRect();
              x += fr.left + (frameEl.clientLeft || 0);
              y += fr.top + (frameEl.clientTop || 0);
              const parentWin = curWin.parent;
              if (!pointInView(x, y, parentWin)) return false;
              const pDoc = frameEl.ownerDocument;
              if (pDoc && typeof pDoc.elementFromPoint === 'function') {
                let pTop = pDoc.elementFromPoint(x, y);
                const pRoots = [];
                for (let root = frameEl.getRootNode ? frameEl.getRootNode() : null; root && root.host; root = root.host.getRootNode ? root.host.getRootNode() : null) pRoots.unshift(root);
                for (const root of pRoots) { if (pTop !== root.host) break; pTop = root.elementFromPoint(x, y); }
                if (!pTop || (pTop !== frameEl && !(frameEl.contains && frameEl.contains(pTop)))) return false;
              }
              curWin = parentWin;
            }
            return true;
          };
          let scrolled = false;
          if (!hasHoverPointInView()) {
            const frames = [];
            let curWin = win;
            while (curWin && curWin !== window.top) {
              try { if (curWin.frameElement) frames.unshift({ el: curWin.frameElement, win: curWin.parent }); curWin = curWin.parent; } catch { break; }
            }
            for (const frame of frames) {
              if (!inView(frame.el, frame.win)) { frame.el.scrollIntoView({ block: 'center', inline: 'center' }); scrolled = true; }
            }
            if (!inView(el, win)) { el.scrollIntoView({ block: 'center', inline: 'center' }); scrolled = true; }
          }
          const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
          if (r.width < 1 || r.height < 1) return { connected: true, visible: false, scrolled, x: 0, y: 0, scale: 1 };
          let vx = r.left + r.width / 2, vy = r.top + r.height / 2;
          let walkWin = win;
          while (walkWin && walkWin !== window.top) {
            let frameEl = null;
            try { frameEl = walkWin.frameElement; } catch { break; }
            if (!frameEl) break;
            const fr = frameEl.getBoundingClientRect();
            vx += fr.left + (frameEl.clientLeft || 0);
            vy += fr.top + (frameEl.clientTop || 0);
            walkWin = walkWin.parent;
          }
          const vv = window.visualViewport;
          const vvScale = vv && Number.isFinite(vv.scale) && vv.scale > 0 ? vv.scale : 1;
          const vvLeft = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
          const vvTop = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
          return { connected: true, visible: true, scrolled, x: vx - vvLeft, y: vy - vvTop, scale: vvScale };
        }`,
      }, tab.sessionId);
      const prepVal = prep?.result?.value;
      if (prepVal?.connected === false) throw new BrowserPolicyError("browser_ref_unknown", `${ref} no longer points at a live element. Call observe, read_page, or find again and use a fresh ref.`, { ref });
      if (prepVal?.visible === false || tab.frameOwners?.has(tab.refFrames.get(backendNodeId) ?? "")) {
        void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
        const point = await this.resolveRefActionPoint(objectiveId, ref, options, tabId);
        this.throwIfAborted(signal);
        await this.mouse(objectiveId, { type: "move", x: point.x, y: point.y, pointerAt: point.pointerAt }, tabId);
        return { dispatched: true, ref, method: "hover", x: Math.round(point.x), y: Math.round(point.y) };
      }
      this.throwIfAborted(signal);
      let x = prepVal?.x ?? 0;
      let y = prepVal?.y ?? 0;
      let vvScale = typeof prepVal?.scale === "number" && Number.isFinite(prepVal.scale) && prepVal.scale > 0 ? prepVal.scale : 1;
      if (!prepVal || prepVal.scrolled || (!Number.isFinite(x) || !Number.isFinite(y))) {
        const center = await this.stableBoxCenter(client, tab, backendNodeId, signal);
        this.throwIfAborted(signal);
        const settled = await client.send<{ result: { value?: { x: number; y: number; scale?: number } | null } }>("Runtime.callFunctionOn", {
          objectId,
          returnByValue: true,
          functionDeclaration: HOVER_POINT_FUNCTION,
        }, tab.sessionId).catch(() => null);
        const settledVal = settled?.result?.value;
        if (settledVal && Number.isFinite(settledVal.x) && Number.isFinite(settledVal.y)) {
          x = settledVal.x;
          y = settledVal.y;
          vvScale = typeof settledVal.scale === "number" && Number.isFinite(settledVal.scale) && settledVal.scale > 0 ? settledVal.scale : 1;
        } else {
          x = center.x;
          y = center.y;
        }
      }
      const pointerAt = vvScale !== 1 ? { x: x * vvScale, y: y * vvScale } : undefined;
      this.throwIfAborted(signal);
      await this.mouse(objectiveId, { type: "move", x, y, ...(pointerAt ? { pointerAt } : {}) }, tabId);
      return { dispatched: true, ref, method: "hover", x: Math.round(x), y: Math.round(y) };
    } catch (error) {
      this.rethrowStaleRef(ref, error);
      throw error;
    }
  }

  /** A2: ref 요소에 포커스를 둔다 (`act(press)`용). */
  async focusRef(objectiveId: string, ref: string, tabId?: string | null): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const { objectId, backendNodeId } = await this.resolveRef(client, tab, ref);
    await this.verifyRefRowContextForTab(client, tab, ref, backendNodeId);
    this.guardInput(op, tab);
    try {
      const res = await client.send<{ result?: { value?: { connected: boolean } } }>("Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        functionDeclaration: `function(){ if (!this || !this.isConnected) return { connected: false }; if (typeof this.focus === 'function') this.focus(); return { connected: true }; }`,
      }, tab.sessionId);
      if (res?.result?.value?.connected === false) {
        throw new BrowserPolicyError("browser_ref_unknown", `${ref} no longer points at a live element. Call observe, read_page, or find again and use a fresh ref.`, { ref });
      }
    } catch (error) {
      this.rethrowStaleRef(ref, error);
      throw error;
    }
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new Error("browser_call_interrupted");
  }

  private rethrowStaleRef(ref: string, error: unknown): void {
    if (error instanceof BrowserPolicyError) return;
    const message = error instanceof Error ? error.message : String(error);
    if (/detached|could not find node|node with given id|backend node|no node|object.*not found|cannot find object/i.test(message)) {
      throw new BrowserPolicyError("browser_ref_unknown", `${ref} no longer points at a live element (detached or replaced). Call observe, read_page, or find again and use a fresh ref.`, { ref, cause: message });
    }
  }

  private async stableBoxCenter(client: CdpClient, tab: Tab, backendNodeId: number, signal?: AbortSignal): Promise<{ x: number; y: number }> {
    let previous: { x: number; y: number } | null = null;
    // 고칠 것 #5: 백그라운드/저Hz 뷰에서 rAF가 1Hz(1000ms)로 쓰로틀링돼도 40ms 상한으로 빠져나와 2~3초 스톨을 막는다.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      this.throwIfAborted(signal);
      let box: { model: { content: number[] } };
      try {
        box = await client.send<{ model: { content: number[] } }>("DOM.getBoxModel", { backendNodeId }, tab.sessionId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/Could not compute box model/i.test(message)) {
          throw new BrowserPolicyError("browser_ref_not_visible", "Element is not visible (no layout box).");
        }
        throw error;
      }
      const q = box.model.content;
      const next = { x: (q[0]! + q[2]! + q[4]! + q[6]!) / 4, y: (q[1]! + q[3]! + q[5]! + q[7]!) / 4 };
      if (previous && Math.abs(previous.x - next.x) < 0.5 && Math.abs(previous.y - next.y) < 0.5) return next;
      previous = next;
      this.throwIfAborted(signal);
      await client.send("Runtime.evaluate", {
        expression: "new Promise((resolve) => { let done = false; const fin = () => { if (!done) { done = true; resolve(); } }; setTimeout(fin, 40); requestAnimationFrame(fin); })",
        awaitPromise: true,
      }, tab.sessionId).catch(() => undefined);
    }
    if (!previous) throw new BrowserPolicyError("browser_ref_not_visible", "Element box model was empty after scrolling into view.");
    return previous;
  }

  private async probePoint(objectiveId: string, x: number, y: number, tabId?: string | null): Promise<BrowserClickDispatch["hit"]> {
    const info = await this.inspectAt(objectiveId, x, y, tabId, { space: "cdp" });
    if (!info) return null;
    const disabled = await this.evaluate<boolean>(objectiveId, `(() => { const vv = window.visualViewport; const lx = ${Math.round(x)} + (vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0); const ly = ${Math.round(y)} + (vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0); const el = document.elementFromPoint(lx, ly); if (!el) return false; const node = el; return !!(node.disabled || node.getAttribute?.('aria-disabled') === 'true' || node.closest?.('[disabled], [aria-disabled="true"]')); })()`, tabId);
    return { tag: info.tag, id: info.id, text: info.text.slice(0, 120), disabled: disabled.value === true, selector: info.selector };
  }

  async drag(objectiveId: string, from: { x: number; y: number }, to: { x: number; y: number }, tabId?: string | null): Promise<void> {
    await this.mouse(objectiveId, { type: "move", x: from.x, y: from.y }, tabId);
    await this.mouse(objectiveId, { type: "down", x: from.x, y: from.y }, tabId);
    const steps = 8;
    for (let i = 1; i <= steps; i += 1) await this.mouse(objectiveId, { type: "move", x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }, tabId);
    await this.mouse(objectiveId, { type: "up", x: to.x, y: to.y }, tabId);
  }

  async keyChord(objectiveId: string, chord: string, tabId?: string | null): Promise<void> {
    const parsed = parseKeyChord(chord);
    if (!parsed) throw new BrowserPolicyError("browser_key_invalid", `Unknown key "${chord}". Use xdotool names such as Return, Tab, Escape, BackSpace, Up, cmd+a.`);
    await this.dispatchKey(objectiveId, parsed.descriptor, parsed.modifiers, tabId);
  }


  private async dispatchKey(objectiveId: string, descriptor: { key: string; code: string; keyCode: number; text?: string }, mods: Modifiers, tabId?: string | null): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const modifiers = modifierBits(mods);
    this.guardInput(op, tab);
    this.notePointer(op, tab, "type");
    const common = { key: descriptor.key, code: descriptor.code, windowsVirtualKeyCode: descriptor.keyCode, nativeVirtualKeyCode: descriptor.keyCode, modifiers };
    // macOS 편집 단축키(cmd+a·c·v·x·z)는 Chromium이 commands 로 받아야 실제 편집이 일어난다.
    const command = macEditCommand(descriptor.key, mods);
    await client.send("Input.dispatchKeyEvent", { ...common, type: descriptor.text ? "keyDown" : "rawKeyDown", ...(descriptor.text ? { text: descriptor.text, unmodifiedText: descriptor.text } : {}), ...(command ? { commands: [command] } : {}) }, tab.sessionId);
    await client.send("Input.dispatchKeyEvent", { ...common, type: "keyUp" }, tab.sessionId);
  }

  /** 에이전트의 `type` — 줄바꿈은 Enter 로, 나머지는 텍스트 삽입으로. */
  async typeText(objectiveId: string, text: string, tabId?: string | null): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const parts = text.split("\n");
    this.notePointer(op, tab, "type");
    for (let i = 0; i < parts.length; i += 1) {
      this.guardInput(op, tab);
      if (parts[i]) await client.send("Input.insertText", { text: parts[i] }, tab.sessionId);
      if (i < parts.length - 1) await this.keyChord(objectiveId, "Return", tabId);
    }
  }


  // ---------- 관찰 ----------

  private async scrollPosition(client: CdpClient, tab: Tab): Promise<string> {
    // 페이지 스크립트 대신 엔진에서 최상위 뷰포트의 CSS 좌표를 읽는다. 소수점 이동도 보존한다.
    const { cssVisualViewport } = await client.send<{ cssVisualViewport?: { pageX: number; pageY: number } }>("Page.getLayoutMetrics", {}, tab.sessionId);
    if (!cssVisualViewport || !Number.isFinite(cssVisualViewport.pageX) || !Number.isFinite(cssVisualViewport.pageY)) {
      throw new BrowserPolicyError("browser_capture_not_ready", "Page scroll position unavailable. Capture again before coordinate input.");
    }
    return `${cssVisualViewport.pageX},${cssVisualViewport.pageY}`;
  }

  async geometryVersion(objectiveId: string, tabId?: string | null): Promise<string> {
    const op = this.objectiveRecord(objectiveId), tab = this.tab(op, tabId), client = await this.engineClient();
    const scroll = await this.scrollPosition(client, tab);
    const layout = this.layoutViewport(op, tab);
    if (!layout) throw new BrowserPolicyError("browser_capture_not_ready", "Page geometry unavailable.");
    return `${tab.id}:${layout.width}x${layout.height}:${this.paneOfTab(tab)?.scale ?? this.spaceOfTab(op, tab).viewport.scale}:${scroll}`;
  }

  /** 이벤트 전달이 늦어도 캡처 양쪽에서 엔진의 실제 메인 문서와 대조한다. */
  private async matchesCaptureDocument(client: CdpClient, tab: Tab): Promise<boolean> {
    const tree = await client.send<{ frameTree?: { frame?: { id: string; loaderId: string } } }>("Page.getFrameTree", {}, tab.sessionId).catch(() => null);
    const frame = tree?.frameTree?.frame;
    return !!frame && frame.id === tab.frameId && frame.loaderId === tab.loaderId;
  }

  async screenshot(objectiveId: string, options: { includeSource?: boolean; tabId?: string | null; clip?: { x: number; y: number; width: number; height: number }; format?: "png" | "jpeg"; resolution?: "css" | "device"; signal?: AbortSignal } = {}): Promise<{ source?: BrowserScreenshotSource; pixels: { width: number; height: number }; geometryVersion: string; data: string; mimeType: string; width: number; height: number; viewport: { width: number; height: number; preset: ViewportPreset; followsPane: boolean }; layout: { width: number; height: number } | null; staleViewport: boolean }> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, options.tabId);
    const generation = tab.documentGeneration;
    const source = options.includeSource && !tab.loading && tab.documentId
      ? { tabId: tab.id, spaceId: tab.spaceId, documentId: tab.documentId }
      : undefined;
    const client = await this.engineClient();
    const format = options.format ?? "png";
    const space = this.spaceOfTab(op, tab);
    // 정한 크기를 먼저 다시 건다 — 그 사이 뷰가 줄었으면 위젯이 뷰 크기로 줄어 표면이 뷰포트보다 작다.
    if (!this.usesNativeLayout(space, tab)) await this.applyViewport(client, tab, op).catch(() => undefined);
    // 표면이 닫혀 있어도 그 탭의 실제 sizes relay 가 오기 전에는 추정값으로 찍지 않는다. layout 은 Desktop 이 아는 뷰 크기(에뮬레이션 중이면 정한 크기)이고 페이지 스크립트는 읽지 않는다.
    // 리사이즈와 캡처가 겹치면 같은 탭의 pane·layout 쌍이 두 번 연속 같아야 한다.
    let layout: { width: number; height: number } | null = null;
    let pane: { width: number; height: number; scale: number } | null = null;
    let previous = "";
    let ready = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      this.throwIfAborted(options.signal);
      pane = this.paneOfTab(tab);
      layout = this.layoutViewport(op, tab);
      const geometry = JSON.stringify([pane, layout]);
      if (pane && pane.width >= 1 && pane.height >= 1 && layout && geometry === previous) { ready = true; space.viewport = { ...space.viewport, scale: pane.scale }; break; }
      previous = geometry;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!ready || !layout || !pane) throw new BrowserPolicyError("browser_capture_not_ready", "Native pane geometry is not ready. Observe the page and request capture again; do not retry input.");
    // heal 전에 저장된 논리 뷰포트와 실측 layout 불일치를 잡는다 — 이전 스크린샷 좌표를 믿지 말라는 신호.
    const storedBeforeHeal = this.viewportFor(op, tab);
    // 저장된 뷰포트는 띄운(활성) 탭의 실측을 따라간다 — 띄우지 않은 탭(다른 스페이스의 뷰)이나 사람이 정한 원격 맞춤(요청 비율만 기억)은 실제 위젯 bounds 와 다를 수 있어 낡은 좌표 신호가 아니다.
    const ownsStored = space.remoteFit === null && (!this.usesNativeLayout(space, tab) || tab.id === op.activeTabId);
    const staleViewport = ownsStored && !options.clip && layout !== null && (layout.width !== storedBeforeHeal.width || layout.height !== storedBeforeHeal.height);
    if (space.remoteFit === null && !tab.viewport && space.viewportFollowsPane && tab.id === op.activeTabId && layout && (layout.width !== space.viewport.width || layout.height !== space.viewport.height)) {
      space.viewport = { ...space.viewport, width: layout.width, height: layout.height };
      this.emitState(op);
    }
    // 캡처 clip 은 요청 탭의 layout 만 쓴다 — 다른 활성 탭 pane 과 섞지 않는다.
    const clip = options.clip ?? { x: 0, y: 0, width: layout.width, height: layout.height };
    this.throwIfAborted(options.signal);
    const scroll = await this.scrollPosition(client, tab);
    const verifiedBefore = source && await this.matchesCaptureDocument(client, tab);
    this.throwIfAborted(options.signal);
    let result: { data: string };
    try {
      // 기본은 출력 1px = CSS 1px(에이전트 좌표 계약). "device" 는 화면 배율로 찍되 상한 안에서만 — width·height 는 그대로 CSS px 이고 pixels 만 커진다.
      const output = options.resolution === "device" ? deviceCaptureScale(pane.scale, clip) : 1;
      result = await client.send<{ data: string }>("Page.captureScreenshot", { format, ...(format === "jpeg" ? { quality: 80 } : {}), clip: { ...clip, scale: output / pane.scale }, captureBeyondViewport: false }, tab.sessionId);
    } catch (error) {
      // Chromium 은 캡처 동안 에뮬레이션을 잠시 바꿨다 되돌린다 — 실패한 캡처가 페이지를 뷰 크기로 풀어 두지 않게 다시 건다.
      if (!this.usesNativeLayout(space, tab)) await this.applyViewport(client, tab, op).catch(() => undefined);
      throw error;
    }
    const verified = source && verifiedBefore && await this.matchesCaptureDocument(client, tab)
      && !tab.loading && tab.documentGeneration === generation
      && op.tabs.get(tab.id) === tab && tab.spaceId === source.spaceId && tab.documentId === source.documentId;
    const scrollAfter = await this.scrollPosition(client, tab);
    this.throwIfAborted(options.signal);
    const pixels = capturePixels(result.data);
    const after = this.layoutViewport(op, tab);
    const paneAfter = this.paneOfTab(tab);
    if (!after || after.width !== layout.width || after.height !== layout.height || !paneAfter || paneAfter.width !== pane.width || paneAfter.height !== pane.height || paneAfter.scale !== pane.scale) {
      throw new BrowserPolicyError("browser_capture_changed", "Viewport changed during capture; capture again before coordinate input.");
    }
    const reportedViewport = this.viewportFor(op, tab);
    return {
      ...(verified ? { source } : {}),
      pixels,
      geometryVersion: scrollAfter !== scroll ? SCROLLING_GEOMETRY : `${tab.id}:${layout.width}x${layout.height}:${pane.scale}:${scroll}`,
      data: result.data,
      mimeType: format === "png" ? "image/png" : "image/jpeg",
      width: clip.width,
      height: clip.height,
      // 띄우지 않은 탭이 pane 을 따르면 보고하는 크기는 그 탭의 실측이다 — 다른 탭의 크기를 이 탭의 것처럼 알리지 않는다.
      viewport: { width: ownsStored ? reportedViewport.width : layout.width, height: ownsStored ? reportedViewport.height : layout.height, preset: reportedViewport.preset, followsPane: this.usesNativeLayout(space, tab) },
      layout,
      staleViewport,
    };
  }

  /**
   * 페이지의 뷰포트 크기 — 스크린샷·`tabs_context`·좌표가 모두 이 한 값을 쓴다. 원천은 페이지가 아니라 Desktop 이 아는 실제 뷰 크기(스크롤바를 포함한
   * `innerWidth×innerHeight` 와 같다)이고, 에이전트가 크기를 정했으면(에뮬레이션) 그 크기다. 페이지 스크립트나 레이아웃 메트릭을 읽지 않으므로 페이지가 값을
   * 덮어쓰거나 대화상자가 떠 있어도 두 경로로 갈라지지 않는다.
   */
  private layoutViewport(op: ObjectiveBrowser, tab: Tab): { width: number; height: number } | null {
    return this.effectiveViewport(this.spaceOfTab(op, tab), this.paneOfTab(tab), tab);
  }

  async evaluate<T = unknown>(objectiveId: string, expression: string, tabId?: string | null): Promise<{ value: T | undefined; error: string | null }> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    return evaluateCdpJavaScript<T>(
      (method, params) => client.send(method, params, tab.sessionId),
      expression,
    );
  }

  async pageText(objectiveId: string, tabId?: string | null): Promise<string> {
    // A1: open Shadow DOM(예: MDN <mdn-code-example>) 및 동일 출처 <iframe>(재귀 중첩 포함) 콘텐츠까지 순회한다.
    // A4: main/[role=main]을 우선하고 article이 2개 이상이면 문서 전체(body)를 읽으며, 표 셀(TD/TH) 사이에 탭 구분자를 넣는다.
    const { value } = await this.evaluate<string>(objectiveId, `(() => {
      const pickRoot = (doc) => {
        if (!doc) return null;
        const main = doc.querySelector('main, [role="main"]');
        if (main) return main;
        const articles = doc.querySelectorAll('article');
        if (articles.length === 1) return articles[0];
        return doc.body;
      };
      const root = pickRoot(document);
      if (!root) return "";
      const hasNested = (el) => {
        if (!el || el.nodeType !== 1) return false;
        if (el.shadowRoot || el.tagName === "IFRAME" || el.tagName === "FRAME") return true;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
        let cur = walker.nextNode();
        while (cur) {
          if (cur.shadowRoot || cur.tagName === "IFRAME" || cur.tagName === "FRAME") return true;
          cur = walker.nextNode();
        }
        return false;
      };
      if (!hasNested(root)) return root.innerText || "";
      const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);
      const BLOCK = new Set(["ADDRESS","ARTICLE","ASIDE","BLOCKQUOTE","BR","DD","DIV","DL","DT","FIELDSET","FIGCAPTION","FIGURE","FOOTER","FORM","H1","H2","H3","H4","H5","H6","HEADER","HR","LI","MAIN","NAV","OL","P","PRE","SECTION","TABLE","TR","UL"]);
      const parts = [];
      const visit = (node, depth) => {
        if (!node || depth > 24) return;
        if (node.nodeType === 3) {
          const text = node.nodeValue || "";
          if (text) parts.push(text);
          return;
        }
        if (node.nodeType === 11) {
          for (const child of node.childNodes) visit(child, depth);
          return;
        }
        if (node.nodeType !== 1) return;
        const el = node;
        if (SKIP.has(el.tagName)) return;
        const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
        const cs = win.getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return;
        if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
          let frameDoc = null;
          try { frameDoc = el.contentDocument; } catch { frameDoc = null; }
          if (frameDoc) {
            const frameRoot = pickRoot(frameDoc);
            if (frameRoot) { parts.push("\\n"); visit(frameRoot, depth + 1); parts.push("\\n"); }
          }
          return;
        }
        if (el.tagName === "SLOT") {
          const assigned = el.assignedNodes ? el.assignedNodes({ flatten: true }) : [];
          if (assigned.length) { for (const n of assigned) visit(n, depth); return; }
        }
        const isCell = el.tagName === "TD" || el.tagName === "TH" || cs.display === "table-cell";
        if (isCell && parts.length > 0) {
          const prev = parts[parts.length - 1];
          if (!prev.endsWith("\\n") && !prev.endsWith("\\t")) parts.push("\\t");
        }
        const isBlock = BLOCK.has(el.tagName) || cs.display === "block" || cs.display === "flex" || cs.display === "grid" || cs.display === "list-item" || cs.display === "table-row";
        if (isBlock) parts.push("\\n");
        if (el.tagName === "PRE" || el.tagName === "CODE") {
          if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
          else parts.push(el.innerText || el.textContent || "");
        } else if (el.shadowRoot) {
          visit(el.shadowRoot, depth + 1);
        } else {
          for (const child of el.childNodes) visit(child, depth);
        }
        if (isBlock) parts.push("\\n");
      };
      visit(root, 0);
      return parts.join("").replace(/[ \\t]+\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
    })()`, tabId);
    const text = typeof value === "string" ? value : "";
    return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n…(truncated)` : text;
  }

  /** A1/A3/A10: 프레임별 AX 트리를 소유 요소 아래에 붙인다. 읽지 못한 교차 출처 프레임에도 출처와 위치는 남긴다. */
  private async collectFullAXTree(client: CdpClient, tab: Tab): Promise<{
    nodes: AxNode[];
    crossOriginByBackend: ReadonlyMap<number, { readonly readable?: boolean; readonly origin: string; readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null }>;
  }> {
    const mainTree = await client.send<{ nodes: AxNode[] }>("Accessibility.getFullAXTree", {}, tab.sessionId);
    const nodes: AxNode[] = mainTree.nodes.map((node) => ({ ...node, ...(node.childIds ? { childIds: [...node.childIds] } : {}) }));
    const crossOriginByBackend = new Map<number, { readonly readable?: boolean; readonly origin: string; readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null }>();
    interface FrameTreeNode { frame: { id: string; url?: string; securityOrigin?: string }; childFrames?: FrameTreeNode[] }
    const frameTreeRes = await client.send<{ frameTree?: FrameTreeNode }>("Page.getFrameTree", {}, tab.sessionId).catch(() => null);
    const rootFrame = frameTreeRes?.frameTree;
    const mainFrameId = typeof rootFrame?.frame?.id === "string" ? rootFrame.frame.id : tab.frameId;
    if (mainFrameId && !tab.frameId) tab.frameId = mainFrameId;
    if (mainFrameId) {
      for (const node of nodes) if (node.backendDOMNodeId !== undefined) tab.refFrames.set(node.backendDOMNodeId, mainFrameId);
    }

    const originOf = (frame?: { url?: string; securityOrigin?: string }): string | null => {
      if (!frame) return null;
      if (frame.securityOrigin && frame.securityOrigin !== "://" && frame.securityOrigin !== "null") return frame.securityOrigin;
      if (frame.url) {
        try {
          const parsed = new URL(frame.url);
          if (parsed.origin && parsed.origin !== "null") return parsed.origin;
        } catch { /* ignore */ }
      }
      return null;
    };
    const isInheritedFrame = (url?: string): boolean => !url || url === "about:blank" || url === "about:srcdoc";
    const mainOrigin = originOf(rootFrame?.frame) ?? originOf({ url: tab.url });

    const byBackend = new Map<number, AxNode>();
    for (const node of nodes) if (node.backendDOMNodeId !== undefined) byBackend.set(node.backendDOMNodeId, node);
    const owners = new Set<number>();
    const roots = new Map<string, AxNode>();
    const mainRoot = nodes.find((node) => !node.parentId) ?? nodes[0];
    if (mainRoot && mainFrameId) roots.set(mainFrameId, mainRoot);
    const appendFrame = async (id: string, owner: number, parentId?: string): Promise<boolean> => {
      const target = byBackend.get(owner) ?? (parentId ? roots.get(parentId) : undefined);
      if (!target || roots.has(id)) return false;
      const tree = await client.send<{ nodes: AxNode[] }>("Accessibility.getFullAXTree", { frameId: id }, tab.sessionId).catch(() => null);
      if (!tree?.nodes?.length || tree.nodes.some((node) => node.backendDOMNodeId === owner)) return false;
      const prefix = (key: string) => id + ":" + key;
      const children = tree.nodes.map((node) => ({
        ...node, nodeId: prefix(node.nodeId),
        ...(node.parentId ? { parentId: prefix(node.parentId) } : {}),
        ...(node.childIds ? { childIds: node.childIds.map(prefix) } : {}),
      }));
      const root = children.find((node) => !node.parentId) ?? children[0]!;
      root.parentId = target.nodeId;
      target.childIds = [...(target.childIds ?? []), root.nodeId];
      roots.set(id, root);
      (tab.frameOwners ??= new Map()).set(id, owner);
      for (const node of children) {
        nodes.push(node);
        if (node.backendDOMNodeId !== undefined) {
          byBackend.set(node.backendDOMNodeId, node);
          tab.refFrames.set(node.backendDOMNodeId, id);
        }
      }
      return true;
    };

    const readBoxRect = async (backendNodeId: number): Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null> => {
      const box = await client.send<{ model?: { border?: number[]; content?: number[] } }>("DOM.getBoxModel", { backendNodeId }, tab.sessionId).catch(() => null);
      const q = box?.model?.border ?? box?.model?.content;
      if (Array.isArray(q) && q.length >= 8) {
        const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
        const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
        const x = Math.round(Math.min(...xs));
        const y = Math.round(Math.min(...ys));
        const width = Math.max(0, Math.round(Math.max(...xs) - Math.min(...xs)));
        const height = Math.max(0, Math.round(Math.max(...ys) - Math.min(...ys)));
        if (width > 0 || height > 0) return { x, y, width, height };
      }
      return null;
    };

    const walkFrames = async (parent: FrameTreeNode, depth: number): Promise<void> => {
      if (depth > 8) return;
      for (const child of parent.childFrames ?? []) {
        if (owners.size >= 32) break;
        const id = child.frame.id;
        const owner = await client.send<{ backendNodeId?: number }>("DOM.getFrameOwner", { frameId: id }, tab.sessionId).catch(() => null);
        if (owner?.backendNodeId === undefined) continue;
        owners.add(owner.backendNodeId);
        const readable = await appendFrame(id, owner.backendNodeId, parent.frame.id);
        const origin = originOf(child.frame);
        if (!isInheritedFrame(child.frame.url) && (!mainOrigin || origin !== mainOrigin)) {
          crossOriginByBackend.set(owner.backendNodeId, { origin: (origin ?? "null").slice(0, 200), rect: await readBoxRect(owner.backendNodeId), readable });
        }
        if (readable) await walkFrames(child, depth + 1);
      }
    };
    if (rootFrame) await walkFrames(rootFrame, 0);

    // A10: Chromium Site Isolation 환경에서 교차 출처 OOPIF는 Page.getFrameTree의 childFrames에 나타나지 않는다.
    // AX 트리의 미병합 Iframe 노드를 DOM으로 직접 확인해 출처와 뷰포트 위치를 수집한다.
    const unattachedIframes: number[] = [];
    for (const node of nodes) {
      if (owners.size + unattachedIframes.length >= 32) break;
      if (node.ignored) continue;
      const role = (node.role?.value ?? "").toLowerCase();
      if (role !== "iframe" && role !== "iframepresentational") continue;
      const backendNodeId = node.backendDOMNodeId;
      if (backendNodeId === undefined) continue;
      if (owners.has(backendNodeId)) continue;
      if (!unattachedIframes.includes(backendNodeId)) unattachedIframes.push(backendNodeId);
    }

    for (const backendNodeId of unattachedIframes) {
      let inspected: {
        accessible: boolean;
        opaqueSandbox: boolean;
        srcOrigin: string | null;
        rawSrc: string;
        rect: { x: number; y: number; width: number; height: number } | null;
      } | null = null;
      const resolved = await client.send<{ object?: { objectId?: string } }>("DOM.resolveNode", { backendNodeId }, tab.sessionId).catch(() => null);
      const objectId = resolved?.object?.objectId;
      if (objectId) {
        try {
          const info = await client.send<{ result?: { value?: typeof inspected } }>("Runtime.callFunctionOn", {
            objectId,
            returnByValue: true,
            functionDeclaration: `function() {
              const el = this;
              if (!el || (el.tagName !== "IFRAME" && el.tagName !== "FRAME")) return null;
              const rawSrc = el.getAttribute("src") || el.src || "";
              const sandbox = el.getAttribute("sandbox");
              const opaqueSandbox = sandbox !== null && !sandbox.split(/\\s+/).includes("allow-same-origin");
              let accessible = false;
              try { accessible = Boolean(el.contentDocument); } catch { accessible = false; }
              let srcOrigin = null;
              const trimmed = rawSrc.trim();
              if (trimmed && !/^(about:|javascript:|data:)/i.test(trimmed)) {
                try {
                  const parsed = new URL(trimmed, (el.ownerDocument && el.ownerDocument.baseURI) || location.href);
                  if (parsed.origin && parsed.origin !== "null") srcOrigin = parsed.origin;
                } catch { /* ignore */ }
              }
              let rect = null;
              if (el.getBoundingClientRect) {
                const r = el.getBoundingClientRect();
                let ox = 0;
                let oy = 0;
                try {
                  let win = el.ownerDocument && el.ownerDocument.defaultView;
                  while (win && win !== window.top && win.frameElement) {
                    const fr = win.frameElement.getBoundingClientRect();
                    ox += fr.left;
                    oy += fr.top;
                    win = win.parent;
                  }
                } catch { /* ignore */ }
                if (r.width > 0 || r.height > 0) {
                  rect = { x: Math.round(r.left + ox), y: Math.round(r.top + oy), width: Math.round(r.width), height: Math.round(r.height) };
                }
              }
              return { accessible, opaqueSandbox, srcOrigin, rawSrc: trimmed.slice(0, 200), rect };
            }`,
          }, tab.sessionId).catch(() => null);
          inspected = info?.result?.value ?? null;
        } finally {
          void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
        }
      } else {
        const described = await client.send<{ node?: { attributes?: string[] } }>("DOM.describeNode", { backendNodeId }, tab.sessionId).catch(() => null);
        const attrs = described?.node?.attributes;
        if (Array.isArray(attrs)) {
          let rawSrc = "";
          let sandbox: string | null = null;
          for (let i = 0; i + 1 < attrs.length; i += 2) {
            const k = attrs[i]?.toLowerCase();
            if (k === "src") rawSrc = attrs[i + 1] ?? "";
            else if (k === "sandbox") sandbox = attrs[i + 1] ?? "";
          }
          const opaqueSandbox = sandbox !== null && !sandbox.split(/\s+/).includes("allow-same-origin");
          let srcOrigin: string | null = null;
          const trimmed = rawSrc.trim();
          if (trimmed && !/^(about:|javascript:|data:)/i.test(trimmed)) {
            try {
              const parsed = new URL(trimmed, tab.url || undefined);
              if (parsed.origin && parsed.origin !== "null") srcOrigin = parsed.origin;
            } catch { /* ignore */ }
          }
          const rect = await readBoxRect(backendNodeId);
          inspected = { accessible: false, opaqueSandbox, srcOrigin, rawSrc: trimmed.slice(0, 200), rect };
        }
      }
      if (!inspected) continue;
      const isCrossOrigin = inspected.opaqueSandbox
        || (inspected.srcOrigin !== null && mainOrigin !== null && inspected.srcOrigin !== mainOrigin)
        || (!inspected.accessible && inspected.rawSrc !== "" && !/^(about:|javascript:|data:)/i.test(inspected.rawSrc));
      if (!isCrossOrigin) continue;
      const origin = (inspected.opaqueSandbox ? "null" : (inspected.srcOrigin ?? "null")).slice(0, 200);
      const rect = inspected.rect ?? await readBoxRect(backendNodeId);
      const owner = await client.send<{ node?: { frameId?: string } }>("DOM.describeNode", { backendNodeId }, tab.sessionId).catch(() => null);
      const id = owner?.node?.frameId;
      const readable = !!id && await appendFrame(id, backendNodeId);
      crossOriginByBackend.set(backendNodeId, { origin, rect, readable });
    }
    return { nodes, crossOriginByBackend };
  }

  private rememberRef(tab: Tab, ref: string, backendNodeId: number, meta?: BrowserRefMeta): void {
    // A2: 기존 관찰 세대의 ref를 보존하되 메모리 상한(2000)만 LRU로 유지한다.
    tab.staleAfterUserControlRefs.delete(ref);
    tab.lastObservedUrl = tab.url;
    if (tab.refs.has(ref)) tab.refs.delete(ref);
    tab.refs.set(ref, backendNodeId);
    if (meta) {
      if (tab.refMeta.has(ref)) tab.refMeta.delete(ref);
      tab.refMeta.set(ref, meta);
    } else {
      tab.refMeta.delete(ref);
    }
    while (tab.refs.size > 2000) {
      const oldest = tab.refs.keys().next().value;
      if (oldest === undefined) break;
      tab.refs.delete(oldest);
      tab.refMeta.delete(oldest);
    }
  }

  private rememberObservation(tab: Tab, snapshot: BrowserObservationSnapshot): void {
    // 메모리 상한: interactive 투영 자체가 250KB를 넘지 않으면 캐시하고, 탭당 최근 4개 관측만 유지한다.
    const interactiveLength = snapshot.interactiveLines.reduce((sum, entry) => sum + entry.line.length + 1, 0);
    if (interactiveLength > 250_000) return;
    // 캐시에 넣을 때만 ref 검증용 메타데이터를 떼고, interactive 관측은 같은 행 목록을 공유한다.
    const stripMeta = ({ line, normalized, isLiveMessage, ref, backendNodeId, rowSummary }: BrowserObservationLine): BrowserObservationLine => ({
      line,
      normalized,
      isLiveMessage,
      ref,
      backendNodeId,
      ...(rowSummary ? { rowSummary } : {}),
    });
    const interactiveLines = snapshot.interactiveLines.map(stripMeta);
    if (tab.observations.has(snapshot.observationId)) tab.observations.delete(snapshot.observationId);
    tab.observations.set(snapshot.observationId, {
      ...snapshot,
      lines: snapshot.filter === "interactive" ? interactiveLines : snapshot.lines.map(stripMeta),
      interactiveLines,
    });
    while (tab.observations.size > 4) {
      const oldest = tab.observations.keys().next().value;
      if (oldest === undefined) break;
      tab.observations.delete(oldest);
    }
    tab.lastObservationId = snapshot.observationId;
  }

  private async verifyRefRowContextForTab(client: CdpClient, tab: Tab, ref: string, backendNodeId: number): Promise<void> {
    const meta = tab.refMeta.get(ref);
    if (!meta?.rowSummary) return;
    const tree = await this.collectFullAXTree(client, tab);
    const live = findAxRowSummaryForBackendNode(tree.nodes, backendNodeId);
    if (!live.found || tab.refMeta.get(ref) !== meta) {
      throw new BrowserPolicyError("browser_ref_unknown", `${ref} could not be verified. No input was sent. Observe again.`, { ref, dispatched: false });
    }
    this.assertRowUnchanged(ref, meta, live.rowSummary, live.ambiguous);
    if (meta.buttonContainer !== undefined && (live.containerId !== meta.buttonContainer || live.buttonName !== meta.name)) {
      throw new BrowserPolicyError("browser_ref_unknown", `${ref} no longer identifies the same button. No input was sent. Observe again.`, { ref, dispatched: false });
    }
  }

  private assertRowUnchanged(ref: string, meta: BrowserRefMeta, actualRow: string, ambiguous = false): void {
    if (!meta.rowSummary || actualRow === meta.rowSummary) return;
    if (meta.ambiguousRow || ambiguous || rowIdentity(actualRow) !== rowIdentity(meta.rowSummary)) {
      throw new BrowserPolicyError(
        "browser_ref_row_changed",
        `${ref} row context changed before dispatch (no input was sent): expected "${meta.rowSummary}", actual "${actualRow || "(none)"}". Re-observe with observe({ since: "${meta.observationId}" }) before retrying. If the item keeps updating, confirm its identity. Use act with the control's role and name and scope it by within.selector using a verified stable item ID, or by within.role="row" and within.cells using unique fixed cell texts. Never guess an ID or use the row position.`,
        {
          ref,
          expectedRow: meta.rowSummary,
          actualRow,
          dispatched: false,
          observationId: meta.observationId,
        },
      );
    }
  }

  /** 같은 항목 안에서 유일한 버튼만 다시 그린 경우다. 원래 ref를 다른 동작에 재사용하지 않는다. */
  async redrawnButtonRef(objectiveId: string, ref: string, tabId?: string | null): Promise<string | null> {
    const tab = this.tab(this.objectiveRecord(objectiveId), tabId);
    const meta = tab.refMeta.get(ref);
    if (meta?.buttonContainer === undefined || !meta.rowSummary || !meta.name) return null;
    const client = await this.engineClient();
    const { nodes } = await this.collectFullAXTree(client, tab);
    const previous = tab.refs.get(ref);
    if (tab.refMeta.get(ref) !== meta || previous === undefined || nodes.some(node => node.backendDOMNodeId === previous)) return null;
    const container = nodes.find(node => node.backendDOMNodeId === meta.buttonContainer);
    if (!container) return null;
    const byId = indexAxNodes(nodes);
    const button = uniqueItemButton(container, byId, meta.name);
    if (button?.backendDOMNodeId === undefined) return null;
    // 원래 항목의 경계를 벗어나거나 다른 영역에 묶인 버튼은 고르지 않는다.
    const item = indexButtonItems(byId, meta.name).get(button);
    if (!item || item.containerId !== meta.buttonContainer) return null;
    this.assertRowUnchanged(ref, meta, item.summary, item.ambiguous);
    // 새 참조도 클릭 직전에 원래 관찰과 대조한다.
    const fresh = `ref_o${++this.observationSerial}_1`;
    this.rememberRef(tab, fresh, button.backendDOMNodeId, meta);
    return fresh;
  }

  async verifyRefRowContext(objectiveId: string, ref: string, tabId?: string | null): Promise<void> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    if (!tab.refMeta.get(ref)?.rowSummary) return;
    const backendNodeId = tab.refs.get(ref);
    if (backendNodeId === undefined) return;
    const client = await this.engineClient();
    await this.verifyRefRowContextForTab(client, tab, ref, backendNodeId);
  }

  /**
   * 접근성 트리를 YAML 비슷한 들여쓰기 목록으로. A1 트리 압축 규칙:
   * - `InlineTextBox` 및 부모 accessible name과 중복되는 `StaticText` 생략
   * - 비대화형 노드의 불필요한 `ref` 할당 중단
   * - 생략된 조상 깊이만큼 선행 공백 압축(`visualDepth`)
   * - `max_depth` 절단 시 `truncated: true` 보고(고칠 것 3)
   * - `within` 내 interactive 0건 시 `hint` 제공
   */
  async readPage(
    objectiveId: string,
    options: {
      tabId?: string | null;
      filter?: "interactive" | "all";
      maxChars?: number;
      maxDepth?: number;
      within?: BrowserTarget;
      preserveRefs?: boolean;
      deferRefs?: boolean;
      since?: string;
      delta?: boolean;
    } = {},
  ): Promise<{
    text: string;
    refs: number;
    truncated: boolean;
    total: number;
    observationId: string;
    hint?: string;
    delta?: boolean;
    since?: string;
    summary?: { added: number; removed: number; unchanged: number };
    alerts?: readonly string[];
    textChanges?: readonly string[];
    fallback?: "full";
    fallbackReason?: string;
    commitRefs?: (refs: ReadonlySet<string>) => void;
  }> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, options.tabId);
    const client = await this.engineClient();
    const scope = options.within ? await this.targetRef(objectiveId, options.within, options.tabId) : null;
    const scopeBackend = scope ? tab.refs.get(scope) : null;
    const tree = await this.collectFullAXTree(client, tab);
    tab.staleAfterUserControlRefs.clear();
    tab.staleAfterUserControlPreviousUrl = undefined;
    tab.lastObservedUrl = tab.url;
    const observationId = `o${++this.observationSerial}`;
    const byId = indexAxNodes(tree.nodes);
    const items = indexButtonItems(byId);
    const filterMode: "interactive" | "all" = options.filter === "interactive" ? "interactive" : "all";
    const interactive = filterMode === "interactive";
    const maxDepth = options.maxDepth ?? 100;
    const scopeKey = options.within
      ? (scopeBackend !== null && scopeBackend !== undefined ? `node:${scopeBackend}` : JSON.stringify(options.within))
      : "";
    const entries: (BrowserObservationLine & { readonly meta?: BrowserRefMeta })[] = [];
    const interactiveEntries: (BrowserObservationLine & { readonly meta?: BrowserRefMeta })[] = [];
    const alerts: string[] = [];
    const plainTexts: string[] = [];
    const seenPlainTexts = new Set<string>();
    let refCount = 0;
    let depthTruncated = false;

    // A3: interactive 필터에서도 role="alert"/"status" 인라인 검증 오류 문구를 짧게 포함한다.
    const liveMessageText = (container: AxNode): string => {
      const direct = (container.name?.value ?? "").replace(/\s+/g, " ").trim();
      if (direct) return direct.slice(0, 160);
      const parts: string[] = [];
      const seen = new Set<string>();
      const collect = (cur: AxNode) => {
        if (parts.join(" ").length >= 160) return;
        const r = cur.role?.value ?? "";
        if (r === "InlineTextBox") return;
        const n = (cur.name?.value ?? "").replace(/\s+/g, " ").trim();
        if (!cur.ignored && cur !== container && n && (r === "StaticText" || r === "generic" || r === "paragraph")) {
          if (!seen.has(n)) { seen.add(n); parts.push(n); }
          if (r === "StaticText") return;
        }
        for (const cid of cur.childIds ?? []) {
          const child = byId.get(cid);
          if (child) collect(child);
        }
      };
      collect(container);
      return parts.join(" ").trim().slice(0, 160);
    };

    const hasMeaningfulDescendant = (node: AxNode): boolean => {
      const stack: AxNode[] = [node];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        const r = cur.role?.value ?? "";
        const n = (cur.name?.value ?? "").trim();
        const isCrossOrigin = cur.backendDOMNodeId !== undefined && tree.crossOriginByBackend.has(cur.backendDOMNodeId);
        const isAlertLike = interactive && (r === "alert" || r === "status") && liveMessageText(cur).length > 0;
        if (!cur.ignored && r !== "InlineTextBox" && (!interactive || INTERACTIVE_ROLES.has(r) || isCrossOrigin || isAlertLike) && ((r !== "generic" && r !== "none") || n.length > 0)) {
          return true;
        }
        for (const cid of cur.childIds ?? []) {
          const child = byId.get(cid);
          if (child) stack.push(child);
        }
      }
      return false;
    };

    const walk = (
      node: AxNode,
      depth: number,
      visualDepth: number,
      interactiveVisualDepth: number,
      parentName: string,
      rowCtx: string,
      insideInteractive: boolean,
      insideRow: boolean,
    ) => {
      if (depth > maxDepth) {
        if (!depthTruncated && hasMeaningfulDescendant(node)) depthTruncated = true;
        return;
      }
      const role = node.role?.value ?? "";
      if (role === "InlineTextBox") return;
      const rawName = node.name?.value ?? "";
      const trimmedName = rawName.trim();
      const ignored = node.ignored === true;
      const isInteractive = INTERACTIVE_ROLES.has(role);
      const isRowContainer = isAxRow(role);
      const crossOrigin = node.backendDOMNodeId !== undefined ? tree.crossOriginByBackend.get(node.backendDOMNodeId) : undefined;
      const isLiveRole = !ignored && (role === "alert" || role === "status");
      const liveMsg = isLiveRole ? liveMessageText(node) : "";
      const nextRowCtx = isRowContainer
        ? (computeAxRowSummary(node, byId) || rowCtx)
        : rowCtx;
      const redundantStatic = role === "StaticText" && (!trimmedName || (parentName !== "" && (trimmedName === parentName || parentName.includes(trimmedName))));
      const emitInteractive = !ignored && !redundantStatic && (
        Boolean(crossOrigin)
        || liveMsg.length > 0
        || (isInteractive && ((role !== "generic" && role !== "none") || trimmedName.length > 0))
      );
      const emit = interactive
        ? emitInteractive
        : (!ignored && !redundantStatic && (
            Boolean(crossOrigin)
            || ((role !== "generic" && role !== "none") || trimmedName.length > 0)
          ));

      // 비대화형 정적 텍스트 변경 감지용 경량 수집(행·컨트롤 밖의 결과 로그·배너·카운터 등)
      if (
        !ignored
        && !insideInteractive
        && !insideRow
        && !isInteractive
        && !isRowContainer
        && !isLiveRole
        && trimmedName
        && plainTexts.length < 500
        && (
          role === "StaticText"
          || ((role === "generic" || role === "paragraph" || role === "heading") && (!node.childIds || node.childIds.length === 0))
        )
      ) {
        const cleaned = trimmedName.replace(/\s+/g, " ").slice(0, 160);
        if (cleaned && !seenPlainTexts.has(cleaned)) {
          seenPlainTexts.add(cleaned);
          plainTexts.push(cleaned);
        }
      }

      if (emit || emitInteractive) {
        const item = items.get(node);
        const summary = rowCtx || item?.summary.slice(0, 80);
        let ref: string | null = null;
        let backendNodeId: number | null = null;
        let meta: BrowserRefMeta | undefined;
        if (node.backendDOMNodeId !== undefined && isInteractive) {
          refCount += 1;
          ref = `ref_${observationId}_${refCount}`;
          backendNodeId = node.backendDOMNodeId;
          meta = {
            observationId,
            role,
            name: trimmedName,
            ...(item?.containerId !== undefined ? { buttonContainer: item.containerId } : {}),
            ...(item?.ambiguous ? { ambiguousRow: true } : {}),
            ...(summary ? { rowSummary: item?.summary ?? summary } : {}),
          };
        }
        const value = node.value?.value;
        const props = (node.properties ?? []).filter((prop) => {
          if (!["checked", "expanded", "selected", "disabled", "focused", "pressed", "invalid", "required"].includes(prop.name)) return false;
          // A3: aria-expanded 는 false 상태도 접힘 여부를 알려 주므로 유지한다.
          if (prop.name === "expanded") return prop.value?.value === true || prop.value?.value === false || prop.value?.value === "true" || prop.value?.value === "false";
          return prop.value?.value !== false && prop.value?.value !== "false";
        }).map((prop) => `${prop.name}=${String(prop.value?.value)}`);
        const rowTagForInteractive = summary && (!trimmedName || !trimmedName.includes(summary)) ? ` row="${summary.replace(/"/g, '\\"')}"` : "";
        const crossOriginTag = crossOrigin
          ? ` [cross-origin origin="${crossOrigin.origin.replace(/"/g, '\\"')}"${crossOrigin.rect ? ` rect=${crossOrigin.rect.x},${crossOrigin.rect.y},${crossOrigin.rect.width}x${crossOrigin.rect.height}` : ""}${crossOrigin.readable ? "" : "; use coordinate click/type via computer or handoff for user input"}]`
          : "";
        const displayName = rawName || liveMsg;
        const suffix = `${ref ? ` [${ref}]` : ""}${value !== undefined && value !== "" ? ` value="${String(value).slice(0, 120)}"` : ""}${props.length ? ` {${props.join(", ")}}` : ""}${crossOriginTag}`;
        const isLiveMessage = isLiveRole && liveMsg.length > 0;
        const formatLine = (depthVal: number, rowTag: string) =>
          `${"  ".repeat(Math.min(depthVal, 12))}- ${role}${displayName ? ` "${displayName.slice(0, 200)}"` : ""}${ref ? ` [${ref}]` : ""}${rowTag}${value !== undefined && value !== "" ? ` value="${String(value).slice(0, 120)}"` : ""}${props.length ? ` {${props.join(", ")}}` : ""}${crossOriginTag}`;

        let interactiveEntry: (BrowserObservationLine & { readonly meta?: BrowserRefMeta }) | undefined;
        if (emitInteractive) {
          const iLine = formatLine(interactiveVisualDepth, rowTagForInteractive);
          interactiveEntry = {
            line: iLine,
            normalized: normalizeObservationLine(iLine),
            isLiveMessage,
            ref,
            backendNodeId,
            ...(summary ? { rowSummary: summary } : {}),
            meta,
          };
          interactiveEntries.push(interactiveEntry);
        }
        if (emit) {
          const mainEntry = interactive && interactiveEntry
            ? interactiveEntry
            : (() => {
                const line = interactive ? formatLine(visualDepth, rowTagForInteractive) : `${"  ".repeat(Math.min(visualDepth, 12))}- ${role}${displayName ? ` "${displayName.slice(0, 200)}"` : ""}${suffix}`;
                return {
                  line,
                  normalized: normalizeObservationLine(line),
                  isLiveMessage,
                  ref,
                  backendNodeId,
                  ...(summary ? { rowSummary: summary } : {}),
                  meta,
                };
              })();
          entries.push(mainEntry);
        }
        if (isLiveMessage) {
          const alertLine = (interactiveEntry?.line ?? formatLine(interactiveVisualDepth, "")).trim();
          alerts.push(alertLine);
        }
      }
      const nextDepth = ignored ? depth : depth + 1;
      const nextVisualDepth = emit ? visualDepth + 1 : visualDepth;
      const nextInteractiveVisualDepth = emitInteractive ? interactiveVisualDepth + 1 : interactiveVisualDepth;
      const nextParentName = emit && trimmedName ? trimmedName : parentName;
      const nextInsideInteractive = insideInteractive || isInteractive;
      const nextInsideRow = insideRow || isRowContainer;
      for (const childId of node.childIds ?? []) {
        const child = byId.get(childId);
        if (child) walk(child, nextDepth, nextVisualDepth, nextInteractiveVisualDepth, nextParentName, nextRowCtx, nextInsideInteractive, nextInsideRow);
      }
    };
    const root = scopeBackend ? tree.nodes.find((node) => node.backendDOMNodeId === scopeBackend) : tree.nodes.find((node) => !node.parentId) ?? tree.nodes[0];
    if (scopeBackend && !root) throw new BrowserPolicyError("browser_target_missing", "Scope is absent from the accessibility tree.");
    const initialRowCtx = scopeBackend ? findAxRowSummaryForBackendNode(tree.nodes, scopeBackend).rowSummary : "";
    if (root) walk(root, 0, 0, 0, "", initialRowCtx, false, Boolean(initialRowCtx));
    const full = entries.map((entry) => entry.line).join("\n");
    const limit = Math.max(200, Math.min(400_000, options.maxChars ?? 12_000));
    const snapshot: BrowserObservationSnapshot = {
      observationId,
      url: tab.url,
      documentGeneration: tab.documentGeneration,
      filter: filterMode,
      scopeKey,
      maxDepth,
      lines: full.length <= 250_000 ? entries : [],
      hasAllLines: filterMode === "all" && full.length <= 250_000,
      interactiveLines: interactiveEntries,
      alerts,
      plainTexts,
    };
    const hint = options.within && interactive && entries.length === 0
      ? 'No interactive elements found within this scope. Retry with filter: "all" or use get_page_text.'
      : undefined;

    const requestedSince = typeof options.since === "string" && options.since.trim() ? options.since.trim() : undefined;
    const useLatest = requestedSince?.toLowerCase() === "last" || (requestedSince === undefined && options.delta === true);
    const wantDelta = requestedSince !== undefined || options.delta === true;
    const baseId = useLatest ? tab.lastObservationId : requestedSince;
    let fallbackReason: string | undefined;

    if (wantDelta) {
      if (!baseId) {
        fallbackReason = "no_previous_observation";
      } else {
        const base = tab.observations.get(baseId);
        if (!base) {
          fallbackReason = "unknown_observation";
        } else if (base.documentGeneration !== tab.documentGeneration || base.url !== tab.url) {
          fallbackReason = "document_changed";
        } else if (base.scopeKey !== scopeKey || base.maxDepth !== maxDepth || (!interactive && !base.hasAllLines)) {
          fallbackReason = "scope_mismatch";
        } else {
          // filter: "interactive" 요청은 기준이 all이어도 캐시된 interactiveLines 투영끼리 직접 대조해 scope_mismatch를 없앤다.
          const baseCompareLines = interactive ? base.interactiveLines : base.lines;
          const currCompareEntries = interactive ? interactiveEntries : entries;
          const diff = computeObservationDelta(baseCompareLines, currCompareEntries);
          let addedEntries = diff.added as (BrowserObservationLine & { readonly meta?: BrowserRefMeta })[];
          if (!interactive) {
            // filter: "all" 델타에서 행 텍스트만 바뀐 경우에도 해당 행의 인터랙티브 새 ref와 row="..." 문맥을 함께 노출한다.
            const interactiveDiff = computeObservationDelta(base.interactiveLines, interactiveEntries);
            const seenKeys = new Set(addedEntries.map((entry) => deltaMatchKey(entry)));
            for (const iEntry of interactiveDiff.added as (BrowserObservationLine & { readonly meta?: BrowserRefMeta })[]) {
              const key = deltaMatchKey(iEntry);
              if (!seenKeys.has(key)) {
                seenKeys.add(key);
                addedEntries = [...addedEntries, iEntry];
              }
            }
          }
          const prevAlertSet = new Set(base.alerts);
          const newAlerts = alerts.filter((alert) => !prevAlertSet.has(alert));
          const prevPlainSet = new Set(base.plainTexts);
          const addedTextCorpus = addedEntries.map((entry) => entry.line).join("\n");
          const changedTexts: string[] = [];
          let changedTextChars = 0;
          for (const pt of plainTexts) {
            if (prevPlainSet.has(pt)) continue;
            if (addedTextCorpus.includes(pt) || newAlerts.some((alert) => alert.includes(pt))) continue;
            if (changedTexts.length >= 8 || changedTextChars + pt.length + 3 > 400) break;
            changedTexts.push(pt);
            changedTextChars += pt.length + 3;
          }
          const highChurn = currCompareEntries.length >= 20 && Math.max(addedEntries.length, diff.removed.length) > currCompareEntries.length * 0.5;
          if (highChurn) {
            fallbackReason = "diff_too_large";
          } else {
            const sections: string[] = [];
            if (addedEntries.length === 0 && diff.removed.length === 0 && newAlerts.length === 0 && changedTexts.length === 0) {
              sections.push(`[delta since ${base.observationId} -> ${observationId}: no changes (${diff.unchanged} unchanged)]`);
            } else {
              sections.push(`[delta since ${base.observationId} -> ${observationId}: +${addedEntries.length} added/changed, -${diff.removed.length} removed, ${diff.unchanged} unchanged]`);
              if (addedEntries.length > 0) {
                sections.push("added/changed:");
                for (const entry of addedEntries) sections.push(entry.line);
              }
              if (diff.removed.length > 0) {
                sections.push("removed:");
                for (const entry of diff.removed) sections.push(stripObservationRef(entry.line));
              }
              const addedTextSet = new Set(addedEntries.map((entry) => entry.line.trim()));
              const extraAlerts = newAlerts.filter((alert) => !addedTextSet.has(alert));
              if (extraAlerts.length > 0) {
                sections.push("alerts:");
                for (const alert of extraAlerts) sections.push(alert);
              }
              if (changedTexts.length > 0) {
                sections.push("text changes:");
                for (const pt of changedTexts) sections.push(`- ${pt}`);
              }
            }
            const deltaText = sections.join("\n");
            if (deltaText.length > limit) {
              fallbackReason = "exceeds_max_chars";
            } else {
              // 미변경 요소의 기존 ref가 LRU에서 밀리지 않도록 실제 반환된 변경 줄의 새 ref만 등록한다.
              let deltaRefs = 0;
              for (const entry of addedEntries) {
                if (entry.ref && entry.backendNodeId !== null) {
                  deltaRefs += 1;
                  this.rememberRef(tab, entry.ref, entry.backendNodeId, entry.meta);
                }
              }
              if (!options.preserveRefs) this.rememberObservation(tab, snapshot);
              return {
                text: deltaText,
                refs: deltaRefs,
                truncated: false,
                total: deltaText.length,
                observationId,
                delta: true,
                since: base.observationId,
                summary: { added: addedEntries.length, removed: diff.removed.length, unchanged: diff.unchanged },
                ...(newAlerts.length > 0 ? { alerts: newAlerts } : {}),
                ...(changedTexts.length > 0 ? { textChanges: changedTexts } : {}),
                ...(hint ? { hint } : {}),
              };
            }
          }
        }
      }
    }

    let commitRefs: ((refs: ReadonlySet<string>) => void) | undefined;
    if (options.deferRefs) {
      commitRefs = (allowedRefs: ReadonlySet<string>) => {
        for (const entry of entries) {
          if (entry.ref && entry.backendNodeId !== null && allowedRefs.has(entry.ref)) {
            this.rememberRef(tab, entry.ref, entry.backendNodeId, entry.meta);
          }
        }
      };
    } else {
      for (const entry of entries) {
        if (entry.ref && entry.backendNodeId !== null) {
          this.rememberRef(tab, entry.ref, entry.backendNodeId, entry.meta);
        }
      }
    }
    if (!options.preserveRefs) this.rememberObservation(tab, snapshot);

    const charTruncated = full.length > limit;
    const truncated = charTruncated || depthTruncated;
    let text: string;
    if (charTruncated) {
      const cut = full.lastIndexOf("\n", limit);
      text = full.slice(0, cut > 0 ? cut : limit) + `\n…(truncated: ${full.length} chars total; pass a larger max_chars or use filter "interactive")`;
    } else if (depthTruncated) {
      text = `${full}${full ? "\n" : ""}…(truncated by max_depth=${maxDepth}; omit or raise max_depth to see deeper elements)`;
    } else {
      text = full;
    }
    return {
      text,
      refs: refCount,
      truncated,
      total: full.length,
      observationId,
      ...(hint ? { hint } : {}),
      ...(fallbackReason ? { fallback: "full" as const, fallbackReason, ...(requestedSince ? { since: requestedSince } : {}) } : {}),
      ...(commitRefs ? { commitRefs } : {}),
    };
  }

  async find(objectiveId: string, query: string, tabId?: string | null): Promise<string> {
    return findInBrowser(this, objectiveId, { query, tabId }) as Promise<string>;
  }

  /** AX 이름을 사용하며 accessible name을 임의로 추측하지 않는다. 대상과 범위는 항상 유일해야 한다. */
  async targetRef(objectiveId: string, target: BrowserTarget, tabId?: string | null): Promise<string> {
    const op = this.objectiveRecord(objectiveId), tab = this.tab(op, tabId), client = await this.engineClient();
    // within 까지 여기서 한 번에 가린다 — 재귀 호출에서 거부하면 문구가 within 자리를 대상 자리로 잘못 부른다.
    if (!targetShapeValid(target, false)) throw new BrowserPolicyError("browser_target_invalid", invalidTargetMessage(target));
    return this.resolveTargetRef(tab, client, target);
  }

  private async resolveTargetRef(tab: Tab, client: CdpClient, target: BrowserTarget): Promise<string> {
    if (target.cells !== undefined) {
      return this.resolveRowByCells(client, tab, target.cells);
    }
    const scopeRef = target.within ? await this.resolveTargetRef(tab, client, target.within) : null;
    const scope = scopeRef ? await this.resolveRef(client, tab, scopeRef) : null;
    let nodes: number[] = [];
    if (target.ref) {
      const resolved = await this.resolveRef(client, tab, target.ref);
      nodes = [resolved.backendNodeId];
    } else if (target.selector) {
      // A1 + A3 + 고칠 것 4: Open Shadow DOM과 동일 출처 iframe까지 재귀 탐색하며 단일 페이지 내 평가로 후보 요약을 계산한다.
      const selectorFn = `function(sel, hasScope){
        ${QUERY_DEEP_HELPER}
        let list;
        try { list = queryDeep(topDocOf(), sel); } catch { return { invalid: true }; }
        if (hasScope) {
          const scopeEl = this;
          list = list.filter((el) => isWithinScope(el, scopeEl, ${!!target.within?.cells}));
        }
        const total = list.length;
        if (total === 0) return { total: 0, candidates: [] };
        if (total === 1) return { total: 1, candidates: [] };
        const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : v);
        const shortSel = (el) => {
          const tag = el.tagName ? el.tagName.toLowerCase() : "node";
          if (el.id) return tag + "#" + esc(el.id);
          const cls = el.classList ? Array.from(el.classList).filter((c) => c.length < 32).slice(0, 2) : [];
          const nameAttr = el.getAttribute && el.getAttribute("name");
          if (nameAttr) return tag + '[name="' + nameAttr.replace(/"/g, '\\\\"') + '"]';
          return tag + (cls.length ? "." + cls.map(esc).join(".") : "");
        };
        ${CANDIDATE_REGION_HELPER}
        const candidates = list.slice(0, ${AMBIGUOUS_CANDIDATE_LIMIT}).map((el) => {
          const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
          const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
          const cs = el.nodeType === 1 ? win.getComputedStyle(el) : null;
          const visible = Boolean(el.isConnected && r.width > 0 && r.height > 0 && cs && cs.visibility !== "hidden" && cs.display !== "none");
          const role = (el.getAttribute && el.getAttribute("role")) || (el.tagName ? el.tagName.toLowerCase() : "");
          const name = ((el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder"))) || el.innerText || el.value || "").trim().slice(0, 80);
          const row = rowOf(el);
          return { role, name, selector: shortSel(el), visible, region: regionOf(el), ...(row ? { row } : {}) };
        });
        return { total, candidates };
      }`;
      const evalRes = scope
        ? await client.send<{ result: { value?: { invalid?: boolean; total?: number; candidates?: BrowserAmbiguousCandidate[] } }; exceptionDetails?: unknown }>("Runtime.callFunctionOn", { objectId: scope.objectId, functionDeclaration: selectorFn, arguments: [{ value: target.selector }, { value: true }], returnByValue: true }, tab.sessionId)
        : await client.send<{ result: { value?: { invalid?: boolean; total?: number; candidates?: BrowserAmbiguousCandidate[] } }; exceptionDetails?: unknown }>("Runtime.evaluate", { expression: `(${selectorFn})(${JSON.stringify(target.selector)}, false)`, returnByValue: true }, tab.sessionId);
      const summary = evalRes.result.value;
      if (evalRes.exceptionDetails || !summary || summary.invalid) throw new BrowserPolicyError("browser_target_invalid", "Invalid CSS selector.");
      if ((summary.total ?? 0) === 0) throw new BrowserPolicyError("browser_target_missing", "No matching element.");
      if ((summary.total ?? 0) > 1) {
        const totalMatches = summary.total ?? 0;
        const rawCandidates = summary.candidates ?? [];
        let finalSource: (BrowserAmbiguousCandidate & { backendNodeId?: number })[] = rawCandidates;
        let effectiveTotal = totalMatches;
        // 동일하게 보이는 후보가 상한 이하이고 문맥(region/row)으로 구별 가능해 보일 때만 단일 관찰 스냅샷의 동일 노드 핸들에서 요약과 backendNodeId를 함께 추출한다.
        if (totalMatches <= AMBIGUOUS_CANDIDATE_LIMIT && hasIdenticalCandidates(rawCandidates) && finalizeAmbiguousCandidates(rawCandidates, undefined, { totalMatches }).distinguishable) {
          const listFn = scope
            ? `function(sel){ ${QUERY_DEEP_HELPER} const scopeEl = this; return queryDeep(topDocOf(), sel).filter((el) => isWithinScope(el, scopeEl, ${!!target.within?.cells})); }`
            : `(() => { ${QUERY_DEEP_HELPER} return queryDeep(topDocOf(), ${JSON.stringify(target.selector)}); })()`;
          const listRes = scope
            ? await client.send<{ result: { objectId?: string } }>("Runtime.callFunctionOn", { objectId: scope.objectId, functionDeclaration: listFn, arguments: [{ value: target.selector }], returnByValue: false }, tab.sessionId).catch(() => null)
            : await client.send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression: listFn, returnByValue: false }, tab.sessionId).catch(() => null);
          const listObjectId = listRes?.result?.objectId;
          if (listObjectId) {
            const itemObjectIds: string[] = [];
            try {
              const props = await client.send<{ result: { name: string; value?: { objectId?: string } }[] }>("Runtime.getProperties", { objectId: listObjectId, ownProperties: true }, tab.sessionId);
              const indexed = props.result
                .filter((prop) => /^\d+$/.test(prop.name) && prop.value?.objectId)
                .sort((a, b) => Number(a.name) - Number(b.name));
              effectiveTotal = indexed.length;
              const describeOneFn = `function(){
                const el = this;
                const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : v);
                const tag = el.tagName ? el.tagName.toLowerCase() : "node";
                let selector = tag;
                if (el.id) selector = tag + "#" + esc(el.id);
                else if (el.getAttribute && el.getAttribute("name")) selector = tag + '[name="' + el.getAttribute("name").replace(/"/g, '\\\\"') + '"]';
                else if (el.classList && el.classList.length) selector = tag + "." + Array.from(el.classList).filter((c) => c.length < 32).slice(0, 2).map(esc).join(".");
                ${CANDIDATE_REGION_HELPER}
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
                const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
                const cs = el.nodeType === 1 ? win.getComputedStyle(el) : null;
                const visible = Boolean(el.isConnected && r.width > 0 && r.height > 0 && cs && cs.visibility !== "hidden" && cs.display !== "none");
                const role = (el.getAttribute && el.getAttribute("role")) || tag;
                const name = ((el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder"))) || el.innerText || el.value || "").trim().slice(0, 80);
                const row = rowOf(el);
                return { role, name, selector, visible, region: regionOf(el), ...(row ? { row } : {}) };
              }`;
              const sliced = indexed.slice(0, AMBIGUOUS_CANDIDATE_LIMIT);
              for (const prop of sliced) itemObjectIds.push(prop.value!.objectId!);
              const results = await Promise.all(sliced.map(async (prop) => {
                const itemId = prop.value!.objectId!;
                const [info, described] = await Promise.all([
                  client.send<{ result: { value?: BrowserAmbiguousCandidate } }>("Runtime.callFunctionOn", { objectId: itemId, functionDeclaration: describeOneFn, returnByValue: true }, tab.sessionId),
                  client.send<{ node: { backendNodeId: number } }>("DOM.describeNode", { objectId: itemId }, tab.sessionId),
                ]);
                return info.result.value ? { ...info.result.value, backendNodeId: described.node.backendNodeId } : null;
              }));
              const inspected = results.filter((entry): entry is BrowserAmbiguousCandidate & { backendNodeId: number } => entry !== null);
              if (inspected.length > 0) finalSource = inspected;
            } catch {
              // 동일 핸들 추출 실패 시 ref 없이 안전하게 폴백한다.
            } finally {
              for (const itemId of itemObjectIds) await client.send("Runtime.releaseObject", { objectId: itemId }, tab.sessionId).catch(() => undefined);
              await client.send("Runtime.releaseObject", { objectId: listObjectId }, tab.sessionId).catch(() => undefined);
            }
          }
        }
        const obsId = ++this.observationSerial;
        const finalized = finalizeAmbiguousCandidates(finalSource, (backendNodeId, idx) => {
          const ref = `ref_c${obsId}_${idx + 1}`;
          this.rememberRef(tab, ref, backendNodeId);
          return ref;
        }, { totalMatches: effectiveTotal });
        throw new BrowserPolicyError("browser_target_ambiguous", finalized.message, { matches: effectiveTotal, distinguishable: finalized.distinguishable, truncated: finalized.truncated, candidates: finalized.candidates });
      }
      // 정확히 1건 일치 — 단 1회만 DOM.describeNode를 호출한다.
      const singleExpr = scope
        ? `function(sel){ ${QUERY_DEEP_HELPER} const scopeEl = this; for (const el of queryDeep(topDocOf(), sel)) { if (isWithinScope(el, scopeEl, ${!!target.within?.cells})) return el; } return null; }`
        : `(() => { ${QUERY_DEEP_HELPER} return queryDeep(topDocOf(), ${JSON.stringify(target.selector)})[0] || null; })()`;
      const singleRes = scope
        ? await client.send<{ result: { objectId?: string } }>("Runtime.callFunctionOn", { objectId: scope.objectId, functionDeclaration: singleExpr, arguments: [{ value: target.selector }], returnByValue: false }, tab.sessionId)
        : await client.send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression: singleExpr, returnByValue: false }, tab.sessionId);
      if (!singleRes.result.objectId) throw new BrowserPolicyError("browser_target_missing", "No matching element.");
      try {
        const described = await client.send<{ node: { backendNodeId: number } }>("DOM.describeNode", { objectId: singleRes.result.objectId }, tab.sessionId);
        nodes = [described.node.backendNodeId];
      } finally {
        await client.send("Runtime.releaseObject", { objectId: singleRes.result.objectId }, tab.sessionId).catch(() => undefined);
      }
    } else {
      const tree = await this.collectFullAXTree(client, tab);
      const scopeAx = scope && (target.within?.cells || scope.backendNodeId < 0) ? tree.nodes.find((node) => node.backendDOMNodeId === scope.backendNodeId) : undefined;
      let scopeSubtreeIds: Set<string> | null = null;
      if (scopeAx) {
        const byId = new Map(tree.nodes.map((node) => [node.nodeId, node]));
        scopeSubtreeIds = new Set<string>();
        const stack = [scopeAx.nodeId];
        while (stack.length > 0) {
          const curId = stack.pop()!;
          if (scopeSubtreeIds.has(curId)) continue;
          scopeSubtreeIds.add(curId);
          const cur = byId.get(curId);
          for (const childId of cur?.childIds ?? []) stack.push(childId);
        }
      }
      const matchedAx = tree.nodes.filter(node =>
        !node.ignored
        && node.backendDOMNodeId !== undefined
        && (!scopeSubtreeIds || scopeSubtreeIds.has(node.nodeId))
        && (!target.role || node.role?.value === target.role)
        && (target.name === undefined || (target.exact !== false ? node.name?.value === target.name : (node.name?.value ?? "").includes(target.name))),
      );
      const axByBackend = new Map<number, AxNode>();
      for (const n of matchedAx) if (n.backendDOMNodeId !== undefined && !axByBackend.has(n.backendDOMNodeId)) axByBackend.set(n.backendDOMNodeId, n);
      nodes = [...axByBackend.keys()];
      if (scope && !(scopeAx && scope.backendNodeId < 0) && nodes.length > 0) {
        const checks = await Promise.all(nodes.map(async (backendNodeId) => {
          const resolved = await client.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId }, tab.sessionId).catch(() => null);
          const resolvedObjectId = resolved?.object?.objectId;
          if (!resolvedObjectId) return null;
          try {
            const inside = await client.send<{ result: { value?: boolean } }>("Runtime.callFunctionOn", {
              objectId: scope.objectId,
              functionDeclaration: `function(node){ ${QUERY_DEEP_HELPER} return isWithinScope(node, this, ${!!target.within?.cells}); }`,
              arguments: [{ objectId: resolvedObjectId }],
              returnByValue: true,
            }, tab.sessionId).catch(() => null);
            return inside?.result?.value ? backendNodeId : null;
          } finally {
            void client.send("Runtime.releaseObject", { objectId: resolvedObjectId }, tab.sessionId).catch(() => undefined);
          }
        }));
        nodes = checks.filter((id): id is number => id !== null);
      }
      if (!nodes.length) throw new BrowserPolicyError("browser_target_missing", "No matching element.");
      if (nodes.length !== 1) {
        const described = await this.describeCandidates(client, tab, nodes.slice(0, AMBIGUOUS_CANDIDATE_LIMIT), axByBackend);
        const obsId = ++this.observationSerial;
        const finalized = finalizeAmbiguousCandidates(described, (backendNodeId, idx) => {
          const ref = `ref_c${obsId}_${idx + 1}`;
          this.rememberRef(tab, ref, backendNodeId);
          return ref;
        }, { totalMatches: nodes.length });
        throw new BrowserPolicyError("browser_target_ambiguous", finalized.message, { matches: nodes.length, distinguishable: finalized.distinguishable, truncated: finalized.truncated, candidates: finalized.candidates });
      }
    }
    nodes = [...new Set(nodes)];
    if (!nodes.length) throw new BrowserPolicyError("browser_target_missing", "No matching element.");
    if (nodes.length !== 1) throw new BrowserPolicyError("browser_target_ambiguous", "More than one element matches; narrow the target with within.", { matches: nodes.length });
    const ref = target.ref ?? `ref_t${nodes[0]}`;
    this.rememberRef(tab, ref, nodes[0]!, target.ref ? tab.refMeta.get(ref) : undefined);
    return ref;
  }

  /** A1: 동일 행의 직속 셀 텍스트가 지정한 값과 모두 정확히 일치하는 유일한 행(`tr`, `[role="row"]`)을 단일 평가로 찾는다. */
  private async resolveRowByCells(client: CdpClient, tab: Tab, rawCells: readonly string[]): Promise<string> {
    const wantedCells = rawCells.map(normalizeCellText);
    const expr = `(() => {
      ${QUERY_DEEP_HELPER}
      ${ROW_CELLS_HELPER}
      const matched = matchingRowsForCells(${JSON.stringify(wantedCells)});
      return matched.length === 1 ? matched[0] : matched.length;
    })()`;
    const evalRes = await client.send<{ result: { objectId?: string; value?: unknown }; exceptionDetails?: unknown }>(
      "Runtime.evaluate",
      { expression: expr, returnByValue: false },
      tab.sessionId,
    );
    if (evalRes.exceptionDetails) {
      throw new BrowserPolicyError("browser_target_missing", "No row matches the requested cells.");
    }
    const objectId = evalRes.result.objectId;
    if (!objectId) {
      const count = typeof evalRes.result.value === "number" ? evalRes.result.value : 0;
      if (count > 1) {
        throw new BrowserPolicyError("browser_target_ambiguous", "More than one row matches the requested cells; add more distinguishing cells.", { matches: count });
      }
      throw new BrowserPolicyError("browser_target_missing", "No row matches the requested cells.");
    }
    try {
      const described = await client.send<{ node: { backendNodeId: number } }>("DOM.describeNode", { objectId }, tab.sessionId);
      const ref = `ref_t${described.node.backendNodeId}`;
      this.rememberRef(tab, ref, described.node.backendNodeId);
      return ref;
    } finally {
      await client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
    }
  }

  private async describeCandidates(client: CdpClient, tab: Tab, backendNodeIds: readonly number[], axByBackend: ReadonlyMap<number, AxNode>): Promise<(BrowserAmbiguousCandidate & { backendNodeId: number })[]> {
    return Promise.all(backendNodeIds.map(async (backendNodeId) => {
      const ax = axByBackend.get(backendNodeId);
      const fallbackRole = ax?.role?.value ?? "";
      const fallbackName = (ax?.name?.value ?? "").slice(0, 80);
      try {
        const resolved = await client.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId }, tab.sessionId);
        const objectId = resolved.object.objectId;
        try {
          const info = await client.send<{ result: { value?: { selector: string; visible: boolean; region: string; row?: string } } }>("Runtime.callFunctionOn", {
            objectId,
            returnByValue: true,
            functionDeclaration: `function(){
            const el = this;
            const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : v);
            const tag = el.tagName ? el.tagName.toLowerCase() : "node";
            let selector = tag;
            if (el.id) selector = tag + "#" + esc(el.id);
            else if (el.getAttribute && el.getAttribute("name")) selector = tag + '[name="' + el.getAttribute("name").replace(/"/g, '\\\\"') + '"]';
            else if (el.classList && el.classList.length) selector = tag + "." + Array.from(el.classList).filter((c) => c.length < 32).slice(0, 2).map(esc).join(".");
            ${CANDIDATE_REGION_HELPER}
            const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
            const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
            const cs = el.nodeType === 1 ? win.getComputedStyle(el) : null;
            const visible = Boolean(el.isConnected && r.width > 0 && r.height > 0 && cs && cs.visibility !== "hidden" && cs.display !== "none");
            const row = rowOf(el);
            return { selector, visible, region: regionOf(el), ...(row ? { row } : {}) };
          }`,
          }, tab.sessionId);
          return {
            role: fallbackRole,
            name: fallbackName,
            selector: info.result.value?.selector ?? "",
            visible: info.result.value?.visible ?? false,
            region: info.result.value?.region ?? "",
            ...(info.result.value?.row ? { row: info.result.value.row } : {}),
            backendNodeId,
          };
        } finally {
          void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
        }
      } catch {
        return { role: fallbackRole, name: fallbackName, selector: "", visible: false, region: "", backendNodeId };
      }
    }));
  }

  async elementState(
    objectiveId: string,
    ref: string,
    attributes: string[] = [],
    tabId?: string | null,
    textCheck?: { readonly text?: string; readonly textContains?: string },
  ): Promise<BrowserElementState> {
    const tab = this.tab(this.objectiveRecord(objectiveId), tabId), client = await this.engineClient();
    const { objectId } = await this.resolveRef(client, tab, ref);
    let result: { result: { value?: BrowserElementState } };
    try {
      result = await client.send<{ result: { value?: BrowserElementState } }>("Runtime.callFunctionOn", {
        objectId,
        arguments: [
          { value: attributes.slice(0, 20) },
          { value: textCheck?.text ?? null },
          { value: textCheck?.textContains ?? null },
        ],
        returnByValue: true,
        functionDeclaration: `function(attrs, matchText, matchTextContains){
      const el=this, r=el.getBoundingClientRect(), style=((el.ownerDocument&&el.ownerDocument.defaultView)||window).getComputedStyle(el);
      const tag=el.tagName.toLowerCase();
      const inputType=(el.type||'').toLowerCase();
      const editable=Boolean((el.isContentEditable||tag==='textarea'||(tag==='input'&&!['checkbox','radio','file','button','submit','reset','image','hidden'].includes(inputType)))&&!el.readOnly);
      const fullText=el.innerText||'';
      return {tag, type:el.type||null, editable, connected:el.isConnected, visible:el.isConnected&&((r.width>0&&r.height>0)||(${BUTTON_RECTS})(el).length>0)&&style.visibility!=='hidden'&&style.display!=='none', enabled:!(el.matches(':disabled')||el.closest('[inert],[aria-disabled="true"]')), checked:typeof el.checked==='boolean'?el.checked:el.getAttribute('aria-checked')===null?null:el.getAttribute('aria-checked')==='true', value:el.type==='password'?null:typeof el.value==='string'?el.value:null, text:fullText.slice(0,2000), attributes:Object.fromEntries(attrs.map(a=>[a,el.type==='password'&&a==='value'?null:el.getAttribute(a)])), ...(matchText!==null?{textMatches:fullText.trim()===matchText.trim()}:{}), ...(matchTextContains!==null?{textContainsMatches:fullText.includes(matchTextContains)}:{})};
    }`,
      }, tab.sessionId);
    } finally {
      void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
    }
    if (!result.result.value) throw new BrowserPolicyError("browser_ref_unknown", "Element state unavailable; observe again.");
    return result.result.value;
  }

  async formErrors(
    objectiveId: string,
    within: BrowserTarget | undefined,
    tabId?: string | null,
  ): Promise<{ errors: { label: string; reason: string }[]; truncated?: true }> {
    const tab = this.tab(this.objectiveRecord(objectiveId), tabId);
    const client = await this.engineClient();
    const scopeRef = within ? await this.targetRef(objectiveId, within, tabId) : null;
    const scope = scopeRef ? await this.resolveRef(client, tab, scopeRef) : null;
    const limit = 20;
    // 표시 이름과 정해진 오류 유형만 페이지 밖으로 보낸다. 메시지·입력값이 라벨에 반복될 수도 있다.
    const inspectFn = `function(hasScope){
      ${QUERY_DEEP_HELPER}
      if (hasScope && !this.isConnected) return null;
      const reasons = ${JSON.stringify(VALIDITY_REASONS)};
      const clean = value => String(value ?? '').replace(/\\s+/g, ' ').trim();
      const ids = (el, attr) => clean(el.getAttribute(attr)).split(' ').filter(Boolean);
      const labelOf = el => {
        const excluded = new Set([...ids(el, 'aria-describedby'), ...ids(el, 'aria-errormessage')]);
        const labelText = node => {
          if (!node) return '';
          if (node.nodeType === 3) return node.nodeValue;
          if (node.nodeType !== 1 || excluded.has(node.id) || node.hidden || node.isContentEditable ||
              node.getAttribute('aria-hidden') === 'true' || node.getAttribute('role') === 'alert' ||
              /^(INPUT|TEXTAREA|SELECT|OPTION|BUTTON|SCRIPT|STYLE)$/.test(node.tagName)) return '';
          const style = (node.ownerDocument?.defaultView || window).getComputedStyle(node);
          if (style.display === 'none' || style.visibility === 'hidden') return '';
          const parts = [];
          for (let child = node.firstChild; child; child = child.nextSibling) parts.push(labelText(child));
          return parts.join(' ');
        };
        const names = ids(el, 'aria-labelledby').map(id => labelText(el.getRootNode().getElementById(id)));
        const labels = Array.from(el.labels || [], labelText);
        const privateText = [el.isContentEditable ? el.textContent : el.value, el.validationMessage].map(clean).filter(Boolean);
        for (const raw of [el.getAttribute('aria-label'), names.join(' '), labels.join(' '), el.getAttribute('placeholder'), el.getAttribute('name'), el.id]) {
          const label = clean(raw);
          if (label && !privateText.some(t => label.toLowerCase().includes(t.toLowerCase()))) return label.slice(0, 80);
        }
        return 'field';
      };
      const errors = [];
      for (const el of queryDeep(topDocOf(), 'input, select, textarea, [aria-invalid]')) {
        if (hasScope && !isWithinScope(el, this)) continue;
        if (!el.isConnected || el.hidden || el.matches(':disabled') || el.closest('[hidden],[inert],[aria-disabled="true"]') ||
            !el.checkVisibility({ visibilityProperty: true })) continue;
        if (el.tagName === 'INPUT' && ['hidden','button','submit','reset','image'].includes(el.type)) continue;
        const aria = clean(el.getAttribute('aria-invalid')).toLowerCase();
        const reason = el.willValidate && el.validity && !el.validity.valid
          ? reasons.find(key => el.validity[key]) || 'invalid'
          : aria && aria !== 'false' ? 'aria-invalid' : null;
        if (!reason) continue;
        if (errors.length === ${limit}) return { errors, truncated: true };
        errors.push({ label: labelOf(el), reason });
      }
      return { errors };
    }`;
    type Result = { result: { value?: { errors: { label: string; reason: string }[]; truncated?: true } }; exceptionDetails?: unknown };
    try {
      const response = scope
        ? await client.send<Result>("Runtime.callFunctionOn", { objectId: scope.objectId, functionDeclaration: inspectFn, arguments: [{ value: true }], returnByValue: true }, tab.sessionId)
        : await client.send<Result>("Runtime.evaluate", { expression: `(${inspectFn})(false)`, returnByValue: true }, tab.sessionId);
      const value = response.result.value;
      if (response.exceptionDetails || !Array.isArray(value?.errors)) throw new BrowserPolicyError("browser_ref_unknown", "Form state unavailable; observe again.");
      const allowed = new Set([...VALIDITY_REASONS, "invalid", "aria-invalid"]);
      const errors = value.errors.slice(0, limit).map(({ label, reason }) => ({
        label: typeof label === "string" ? label.slice(0, 80) : "field", reason: allowed.has(reason) ? reason : "invalid",
      }));
      return value.truncated || value.errors.length > limit ? { errors, truncated: true } : { errors };
    } finally {
      if (scope) await client.send("Runtime.releaseObject", { objectId: scope.objectId }, tab.sessionId).catch(() => undefined);
    }
  }

  private async resolveRef(client: CdpClient, tab: Tab, ref: string): Promise<{ objectId: string; backendNodeId: number }> {
    if (tab.staleAfterUserControlRefs.has(ref)) {
      const op = this.findTab(tab.sessionId)?.op;
      const previousUrl = tab.staleAfterUserControlPreviousUrl;
      const url = tab.url;
      const urlChanged = previousUrl !== undefined && previousUrl !== url;
      const displayedTabId = op?.activeTabId ?? null;
      const currentTabId = tab.id;
      throw new BrowserPolicyError(
        "browser_ref_stale_after_user_control",
        `${ref} is stale because control was returned after user interaction${urlChanged ? ` (URL changed from ${previousUrl} to ${url})` : ""}. Re-observe the page with observe, read_page, or find before acting.`,
        {
          tabId: tab.id,
          ref,
          currentTabId,
          displayedTabId,
          url,
          urlChanged,
          ...(previousUrl ? { previousUrl } : {}),
        },
      );
    }
    const backendNodeId = tab.refs.get(ref);
    if (backendNodeId === undefined) throw new BrowserPolicyError("browser_ref_unknown", `${ref} is not a current element reference. Call observe, read_page, or find again and use a fresh ref.`);
    try {
      const resolved = await client.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId }, tab.sessionId);
      return { objectId: resolved.object.objectId, backendNodeId };
    } catch (error) {
      this.rethrowStaleRef(ref, error);
      throw error;
    }
  }

  async refCenter(objectiveId: string, ref: string, tabId?: string | null): Promise<{ x: number; y: number }> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const { objectId, backendNodeId } = await this.resolveRef(client, tab, ref);
    await this.verifyRefRowContextForTab(client, tab, ref, backendNodeId);
    try {
      await client.send("Runtime.callFunctionOn", { objectId, functionDeclaration: "function(){ this.scrollIntoView({block:'center', inline:'center'}); }" }, tab.sessionId);
    } finally {
      void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
    }
    const box = await client.send<{ model: { content: number[] } }>("DOM.getBoxModel", { backendNodeId }, tab.sessionId);
    const q = box.model.content;
    return { x: (q[0]! + q[2]! + q[4]! + q[6]!) / 4, y: (q[1]! + q[3]! + q[5]! + q[7]!) / 4 };
  }

  async scrollToRef(objectiveId: string, ref: string, tabId?: string | null): Promise<void> { await this.refCenter(objectiveId, ref, tabId); }

  async formInput(objectiveId: string, ref: string, value: string | number | boolean, tabId?: string | null): Promise<FormInputResult> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const { objectId, backendNodeId } = await this.resolveRef(client, tab, ref);
    await this.verifyRefRowContextForTab(client, tab, ref, backendNodeId);
    type Reply = { result?: { value?: { browserValidity?: FormInputResult["browserValidity"]; status: string; blocked?: "disabled" | "readonly"; invalid?: boolean; x?: number; y?: number } }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    let result: Reply;
    try {
      // 대상을 찾는 사이 사람이 제어를 가져갔으면 값을 바꾸지 않는다 — 포인터·키와 같은 전송 직전의 문이다.
      this.guardInput(op, tab);
      result = await client.send<Reply>("Runtime.callFunctionOn", { objectId, returnByValue: true, arguments: [{ value }], functionDeclaration: `function(v){
      const el = this; const tag = el.tagName ? el.tagName.toLowerCase() : "";
      const blockedInput = () => {
        if (el.matches(':disabled') || el.closest('[inert],[aria-disabled="true" i]')) {
          return { blocked: 'disabled', status: 'Element is disabled.' };
        }
        if (el.readOnly || el.matches('[aria-readonly="true" i]')) {
          return { blocked: 'readonly', status: 'Element is read-only.' };
        }
      };
      const blocked = blockedInput();
      if (blocked) return blocked;
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      let pt = {};
      if (r && r.width > 0 && r.height > 0) {
        let vx = r.left + r.width / 2, vy = r.top + r.height / 2;
        let curWin = (el.ownerDocument && el.ownerDocument.defaultView) || window;
        while (curWin && curWin !== window.top) {
          let frameEl = null;
          try { frameEl = curWin.frameElement; } catch { break; }
          if (!frameEl) break;
          const fr = frameEl.getBoundingClientRect();
          vx += fr.left + (frameEl.clientLeft || 0);
          vy += fr.top + (frameEl.clientTop || 0);
          curWin = curWin.parent;
        }
        pt = { x: Math.round(vx), y: Math.round(vy) };
      }
      const fire = () => { el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); };
      const success = status => {
        const out = { status, ...pt };
        // 입력 직후의 네이티브 제약만 읽는다. checkValidity()는 invalid 이벤트를 일으킨다.
        if (!el.isConnected || !el.willValidate || !el.validity) return out;
        const valid = el.validity.valid;
        const browserValidity = { valid };
        if (!valid) {
          browserValidity.reason = ${JSON.stringify(VALIDITY_REASONS)}.find(key => el.validity[key]) || 'invalid';
          const hint = el.type !== 'password' && el.placeholder?.trim();
          if (hint && ![el.value, el.validationMessage].some(text => text && hint.toLowerCase().includes(text.toLowerCase()))) {
            browserValidity.placeholder = hint.slice(0, 160);
          }
        }
        return { ...out, browserValidity };
      };
      if (tag === 'select') {
        const options = Array.from(el.options);
        const opt = options.find(o => o.value === String(v) || o.text === String(v));
        if (!opt) {
          const preview = [];
          let totalChars = 0;
          for (const o of options.slice(0, 20)) {
            const label = String(o.text || '').trim().slice(0, 60);
            const val = String(o.value ?? '').slice(0, 60);
            const entry = label && val && label !== val ? JSON.stringify(label) + ' (value=' + JSON.stringify(val) + ')' : JSON.stringify(label || val);
            if (preview.length > 0 && totalChars + entry.length > 400) break;
            preview.push(entry);
            totalChars += entry.length;
          }
          const omitted = options.length - preview.length;
          const avail = options.length
            ? ' Available options: ' + preview.join(', ') + (omitted > 0 ? ', ... (+' + omitted + ' more)' : '') + '.'
            : ' Select has no options.';
          return { status: 'option not found: ' + JSON.stringify(String(v)) + '.' + avail, invalid: true, ...pt };
        }
        if (opt.matches(':disabled')) return { blocked: 'disabled', status: 'Option is disabled.' };
        el.value = opt.value; fire(); return success('selected ' + opt.text);
      }
      if (tag === 'input' && el.type === 'file') { return { status: 'file input cannot be set with form_input; use act(action: "upload")', invalid: true, ...pt }; }
      if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) { const next = typeof v === 'boolean' ? v : String(v) === 'true'; if (el.checked !== next) { el.click(); } return success(el.checked ? 'checked' : 'unchecked'); }
      if (tag === 'input' || tag === 'textarea') {
        const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
        const proto = tag === 'input' ? win.HTMLInputElement.prototype : win.HTMLTextAreaElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        const wanted = String(v);
        const inputType = tag === 'input' ? String(el.type || 'text').toLowerCase() : 'textarea';
        el.focus();
        // 포커스 이벤트에서 잠금 상태가 바뀔 수 있다.
        const afterFocus = blockedInput();
        if (afterFocus) return afterFocus;
        setter.call(el, wanted);
        const afterSet = String(el.value ?? '');
        const strictTypes = new Set(['date', 'time', 'datetime-local', 'month', 'week', 'number', 'color', 'range']);
        const normalizeTimePart = (t) => {
          const m = /^(\\d{2}:\\d{2})(?::(\\d{2})(?:\\.(\\d{1,3}))?)?$/.exec(t);
          if (!m) return t;
          const hm = m[1];
          const sec = m[2] ?? '00';
          const ms = (m[3] ?? '').replace(/0+$/, '');
          if (ms) return hm + ':' + sec + '.' + ms;
          return sec === '00' ? hm : hm + ':' + sec;
        };
        const matchesStrictValue = (type, rawWanted, rawAfter) => {
          if (rawAfter === rawWanted) return true;
          if (type === 'color') return rawAfter.toLowerCase() === rawWanted.toLowerCase();
          if (type === 'time') return normalizeTimePart(rawAfter) === normalizeTimePart(rawWanted);
          if (type === 'datetime-local') {
            const normDt = (s) => {
              const m = /^(\\d{4,}-\\d{2}-\\d{2})[T ](\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?)$/.exec(s);
              return m ? m[1] + 'T' + normalizeTimePart(m[2]) : s;
            };
            return normDt(rawAfter) === normDt(rawWanted);
          }
          if (type === 'number' || type === 'range') {
            const w = rawWanted.trim();
            if (!w || !rawAfter) return false;
            const nw = Number(w);
            const na = Number(rawAfter);
            return Number.isFinite(nw) && Number.isFinite(na) && nw === na;
          }
          return false;
        };
        if ((wanted !== '' && afterSet === '') || (strictTypes.has(inputType) && !matchesStrictValue(inputType, wanted, afterSet))) {
          return { status: 'value ' + JSON.stringify(wanted) + ' was rejected by <' + tag + (tag === 'input' ? ' type="' + inputType + '"' : '') + '> (actual value: ' + JSON.stringify(afterSet) + ')', invalid: true, ...pt };
        }
        fire();
        const afterFire = String(el.value ?? '');
        if (wanted !== '' && afterFire === '') {
          return { status: 'value ' + JSON.stringify(wanted) + ' was cleared after input on <' + tag + (tag === 'input' ? ' type="' + inputType + '"' : '') + '>', invalid: true, ...pt };
        }
        return success('set');
      }
      if (el.isContentEditable) {
        el.focus();
        const afterFocus = blockedInput();
        if (afterFocus) return afterFocus;
        if (!el.isContentEditable) return { blocked: 'readonly', status: 'Element is read-only.' };
        el.textContent = String(v); fire(); return { status: 'set', ...pt };
      }
      return { status: 'element is not a form control', invalid: true, ...pt };
    }` }, tab.sessionId);
    } finally {
      void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
    }
    if (result.exceptionDetails) {
      throw new BrowserPolicyError(
        "browser_control_invalid",
        result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "form_input failed on element.",
        { ref },
      );
    }
    const out = result.result?.value;
    if (out?.blocked) {
      throw new BrowserPolicyError(`browser_ref_${out.blocked}`, out.status, { ref, dispatched: false });
    }
    if (out?.invalid) {
      throw new BrowserPolicyError("browser_control_invalid", out.status, { ref });
    }
    if (typeof out?.x === "number" && typeof out?.y === "number") {
      this.notePointer(op, tab, "type", { x: out.x, y: out.y });
    }
    const outcome: FormInputResult = { result: out?.status ?? "set" };
    const validity = out?.browserValidity;
    if (typeof validity?.valid === "boolean") {
      outcome.browserValidity = { valid: validity.valid };
      if (!validity.valid) {
        const { reason, placeholder } = validity;
        outcome.browserValidity.reason = reason && VALIDITY_REASONS.includes(reason) ? reason : "invalid";
        if (typeof placeholder === "string") outcome.browserValidity.placeholder = placeholder.slice(0, 160);
      }
    }
    return outcome;
  }

  allowedUploadRoots(caller: BrowserCaller): readonly string[] {
    return this.deps.allowedUploadRoots?.(caller) ?? [];
  }

  private async chooseUploadInput(client: CdpClient, op: ObjectiveBrowser, tab: Tab, ref: string, signal?: AbortSignal) {
    const generation = tab.documentGeneration;
    if (tab.agentChooser || this.pendingFileChooser?.tabId === tab.id) {
      throw new BrowserPolicyError("browser_control_invalid", "A file chooser is already pending in this tab.");
    }
    const frameId = tab.frameId;
    type Choice = { backendNodeId: number; multiple: boolean } | null;
    let accept!: (choice: Choice) => void;
    const result = new Promise<Choice>((resolve) => { accept = resolve; });
    // 탭마다 클릭 직후 한 번만 받는다. 원격 사용자의 선택 요청과 섞지 않는다.
    let armed = false;
    tab.agentChooser = (frame, node, multiple) => {
      accept(armed && node && frameId && frame === frameId ? { backendNodeId: node, multiple } : null);
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => accept(null);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      await client.send("Page.setInterceptFileChooserDialog", { enabled: true }, tab.sessionId);
      const point = await this.resolveRefActionPoint(op.objectiveId, ref, { signal }, tab.id);
      this.throwIfAborted(signal);
      this.guardInput(op, tab);
      if (generation !== tab.documentGeneration) throw new BrowserPolicyError("browser_ref_unknown", "The page changed before upload.");
      armed = true;
      await this.click(op.objectiveId, point.x, point.y, { pointerAt: point.pointerAt }, tab.id);
      timeout = setTimeout(cancel, 1500);
      const input = await result;
      this.throwIfAborted(signal);
      if (!input || generation !== tab.documentGeneration || op.tabs.get(tab.id) !== tab) {
        throw new BrowserPolicyError("browser_control_invalid", "The button was clicked once but no file chooser was found in this document.");
      }
      return input;
    } finally {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timeout);
      await client.send("Page.setInterceptFileChooserDialog", { enabled: false }, tab.sessionId).catch(() => undefined);
      delete tab.agentChooser;
    }
  }

  /**
   * F1: Theater·Objective shared/ 허용 루트 안의 정규화(realpath)된 일반 파일만 <input type="file">에 첨부한다.
   * 심볼릭 링크 탈출·허용 루트 밖 민감 경로·비일반 파일·개수/크기 초과는 fail-closed로 거절한다.
   */
  async uploadFiles(
    objectiveId: string,
    caller: BrowserCaller,
    ref: string,
    files: readonly string[],
    tabId?: string | null,
    signal?: AbortSignal,
  ): Promise<{ readonly dispatched: true; readonly ref: string; readonly method: "upload"; readonly count: number; readonly files: readonly string[] }> {
    const canonicalFiles = await validateBrowserUploadFiles(files, this.allowedUploadRoots(caller));

    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    const generation = tab.documentGeneration;
    let { objectId, backendNodeId } = await this.resolveRef(client, tab, ref);
    try {
      await this.verifyRefRowContextForTab(client, tab, ref, backendNodeId);
      this.guardInput(op, tab);
      const check = await client.send<{ result?: { value?: { connected: boolean; isFileInput: boolean; isButton: boolean; multiple: boolean; disabled: boolean } } }>("Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        functionDeclaration: `function(){
        const el = this;
        if (!el || !el.isConnected) return { connected: false, isFileInput: false, multiple: false, disabled: false };
        const tag = el.tagName ? el.tagName.toLowerCase() : "";
        return { connected: true, isFileInput: tag === "input" && el.type === "file", isButton: tag === "button" || el.getAttribute("role") === "button", multiple: Boolean(el.multiple), disabled: Boolean(el.disabled) };
      }`,
      }, tab.sessionId);
      const info = check.result?.value;
      if (!info?.connected) throw new BrowserPolicyError("browser_ref_unknown", `${ref} no longer points at a live element. Call observe, read_page, or find again and use a fresh ref.`, { ref });
      if (info.disabled) throw new BrowserPolicyError("browser_ref_disabled", `${ref} is disabled.`, { ref });
      let multiple = info.multiple;
      if (!info.isFileInput) {
        if (!info.isButton || (tab.refFrames.get(backendNodeId) ?? tab.frameId) !== tab.frameId) {
          throw new BrowserPolicyError("browser_control_invalid", "Upload requires a file input or a file chooser button in the main frame.", { ref });
        }
        const chooser = await this.chooseUploadInput(client, op, tab, ref, signal);
        const input = await client.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId: chooser.backendNodeId }, tab.sessionId);
        void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
        objectId = input.object.objectId;
        backendNodeId = chooser.backendNodeId;
        multiple = chooser.multiple;
      }
      if (canonicalFiles.length > 1 && !multiple) {
        throw new BrowserPolicyError("browser_upload_invalid", "Target <input type=\"file\"> does not allow multiple files.", { ref });
      }
      this.guardInput(op, tab);
      const { executionHost } = this.availability();
      const stageOnDesktop = executionHost.accessPath === "wsl"
        || (executionHost.platform !== null && executionHost.platform !== process.platform);
      let stagedId: string | null = null;
      let targetFiles = canonicalFiles;
      if (stageOnDesktop) {
        const payload: { readonly name: string; readonly contentBase64: string }[] = [];
        let stagedBytes = 0;
        for (const realFile of canonicalFiles) {
          let data: Buffer;
          try {
            data = await fs.readFile(realFile);
          } catch {
            throw new BrowserPolicyError("browser_upload_invalid", `Upload file does not exist or cannot be read: ${path.basename(realFile)}`);
          }
          if (data.byteLength > UPLOAD_MAX_FILE_BYTES) {
            throw new BrowserPolicyError("browser_upload_invalid", `Upload file exceeds the ${UPLOAD_MAX_FILE_BYTES} byte per-file limit: ${path.basename(realFile)}`);
          }
          stagedBytes += data.byteLength;
          if (stagedBytes > UPLOAD_MAX_TOTAL_BYTES) {
            throw new BrowserPolicyError("browser_upload_invalid", `Total upload size exceeds the ${UPLOAD_MAX_TOTAL_BYTES} byte limit.`);
          }
          payload.push({ name: path.basename(realFile), contentBase64: data.toString("base64") });
        }
        this.guardInput(op, tab);
        const staged = await client.send<{ stagingId?: unknown; paths?: unknown }>(DESKTOP_BROWSER_STAGE_FILES, {
          viewId: tab.targetId,
          files: payload,
        });
        stagedId = typeof staged?.stagingId === "string" ? staged.stagingId : null;
        const stagedPaths = Array.isArray(staged?.paths) ? staged.paths.filter((item): item is string => typeof item === "string") : [];
        if (stagedPaths.length !== canonicalFiles.length) {
          if (stagedId) void client.send(DESKTOP_BROWSER_CLEANUP_FILES, { stagingId: stagedId }).catch(() => undefined);
          throw new BrowserPolicyError("browser_file_stage_failed", "The selected files could not be staged on the managing Desktop.");
        }
        targetFiles = stagedPaths;
      }
      try {
        this.guardInput(op, tab);
        this.throwIfAborted(signal);
        if (generation !== tab.documentGeneration || op.tabs.get(tab.id) !== tab) throw new BrowserPolicyError("browser_ref_unknown", "The upload document changed.");
        await client.send("DOM.setFileInputFiles", { backendNodeId, files: targetFiles }, tab.sessionId);
        if (stagedId) {
          this.cleanupStagedWhere((entry) => entry.tabId === tab.id && entry.backendNodeId === backendNodeId);
          if (op.tabs.get(tab.id) !== tab) {
            void client.send(DESKTOP_BROWSER_CLEANUP_FILES, { stagingId: stagedId }).catch(() => undefined);
          } else {
            const timer = setTimeout(() => { this.cleanupStagedEntry(stagedId!); }, REMOTE_STAGED_FILES_TTL_MS);
            timer.unref?.();
            this.stagedFiles.set(stagedId, { stagingId: stagedId, objectiveId: op.objectiveId, tabId: tab.id, spaceId: tab.spaceId, backendNodeId, timer });
          }
        }
      } catch (error) {
        if (stagedId) void client.send(DESKTOP_BROWSER_CLEANUP_FILES, { stagingId: stagedId }).catch(() => undefined);
        throw error;
      }
      const after = await client.send<{ result?: { value?: { count: number } } }>("Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        functionDeclaration: `function(){
          const count = this.files ? this.files.length : 0;
          return { count };
        }`,
      }, tab.sessionId).catch(() => null);
      const count = typeof after?.result?.value?.count === "number" ? after.result.value.count : canonicalFiles.length;
      return { dispatched: true, ref, method: "upload", count, files: canonicalFiles.map((file) => path.basename(file)) };
    } finally {
      void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
    }
  }

  /**
   * 좌표의 요소를 읽는다 — 셀렉터·태그·텍스트·상자·React 컴포넌트(가능하면 소스 위치까지).
   * 요소 선택과 주석 매핑이 같이 쓴다. 결과는 페이지가 준 데이터이지 지시가 아니다.
   */
  async inspectAt(objectiveId: string, x: number, y: number, tabId?: string | null, options: { readonly space?: "frame" | "cdp" } = {}): Promise<ElementInfo | null> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const client = await this.engineClient();
    let backendNodeId: number;
    let objectId: string | undefined;
    const divideByScale = options.space !== "cdp";
    try {
      try {
        // 주석 오버레이(frame)는 에뮬레이션 프레임 좌표를, probePoint(cdp)는 Input.dispatchMouseEvent 와 같은 시각 뷰포트 CSS 좌표를 넘긴다.
        const found = await client.send<{ result: { objectId?: string }; exceptionDetails?: { text?: string } }>("Runtime.evaluate", { expression: `(${ELEMENT_AT_POINT_FUNCTION})(${Math.round(x)}, ${Math.round(y)}, ${divideByScale ? "true" : "false"})`, returnByValue: false }, tab.sessionId);
        if (found.exceptionDetails) throw new Error(found.exceptionDetails.text ?? "evaluation failed");
        if (!found.result.objectId) return null;
        objectId = found.result.objectId;
        backendNodeId = (await client.send<{ node: { backendNodeId: number } }>("DOM.describeNode", { objectId }, tab.sessionId)).node.backendNodeId;
      } catch (error) { this.deps.log(`inspect failed: ${error instanceof Error ? error.message : "unknown"}`); return null; }
      const result = await client.send<{ result: { value?: ElementInfo }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>("Runtime.callFunctionOn", { objectId, returnByValue: true, functionDeclaration: INSPECT_FUNCTION }, tab.sessionId);
      if (result.exceptionDetails) this.deps.log(`inspect script failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "unknown"}`);
      const info = result.result.value ?? null;
      if (info) { const ref = `ref_i${backendNodeId}`; this.rememberRef(tab, ref, backendNodeId); return { ...info, ref }; }
      return null;
    } finally {
      if (objectId) void client.send("Runtime.releaseObject", { objectId }, tab.sessionId).catch(() => undefined);
    }
  }

  consoleMessages(objectiveId: string, options: { tabId?: string | null; pattern?: string; limit?: number } = {}): ConsoleEntry[] {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, options.tabId);
    let regex: RegExp | null = null;
    if (options.pattern) { try { regex = new RegExp(options.pattern, "i"); } catch { regex = null; } }
    const entries = regex ? tab.console.filter((entry) => regex!.test(entry.text) || regex!.test(entry.level)) : tab.console;
    return entries.slice(-(options.limit ?? 100));
  }

  private computeNetworkDurationMs(entry: NetworkEntry): number | null {
    if (!entry.finished) return null;
    if (
      typeof entry.startedMonotonic === "number" &&
      typeof entry.finishedMonotonic === "number" &&
      entry.finishedMonotonic >= entry.startedMonotonic
    ) {
      return Math.max(0, Math.round((entry.finishedMonotonic - entry.startedMonotonic) * 1000));
    }
    if (typeof entry.finishedAt === "number") {
      return Math.max(0, Math.round(entry.finishedAt - entry.at));
    }
    return 0;
  }

  networkRequests(objectiveId: string, options: { tabId?: string | null; pattern?: string; resourceType?: string; includeDataUrls?: boolean; errorsOnly?: boolean; includePreviousNavigation?: boolean; limit?: number } = {}): NetworkEntry[] {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, options.tabId);
    let regex: RegExp | null = null;
    if (options.pattern) { try { regex = new RegExp(options.pattern, "i"); } catch { regex = null; } }
    const allowedTypes = options.resourceType
      ? new Set(options.resourceType.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean))
      : null;
    const includeDataUrls = options.includeDataUrls === true;
    const errorsOnly = options.errorsOnly === true;
    const pool = options.includePreviousNavigation === true
      ? [...tab.previousNavigationFailures.values(), ...tab.network.values()]
      : [...tab.network.values()];
    const entries = pool.filter((entry) => {
      if (!includeDataUrls && entry.url.startsWith("data:")) return false;
      if (errorsOnly && !((entry.status !== null && entry.status >= 400) || entry.failed !== null)) return false;
      if (allowedTypes && allowedTypes.size > 0 && !allowedTypes.has(entry.type.toLowerCase())) return false;
      if (!regex) return true;
      return regex.test(entry.url) || regex.test(entry.method) || regex.test(entry.type) || regex.test(String(entry.status ?? ""));
    });
    return entries.slice(-(options.limit ?? 100));
  }

  /** `wait_for(network_url_contains)` 전용 비노출 매칭: 민감값은 제외하고 비민감 쿼리·긴 경로 매칭을 유지한다. */
  networkUrlMatches(objectiveId: string, tabId: string | null | undefined, requestId: string, substring: string): boolean {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return false;
    const tab = tabId ? op.tabs.get(tabId) : (op.activeTabId ? op.tabs.get(op.activeTabId) : undefined);
    if (!tab) return false;
    const entry = tab.network.get(requestId);
    if (!entry) return false;
    if (entry.url.includes(substring)) return true;
    const matchUrl = tab.networkMatchUrls.get(requestId);
    return matchUrl !== undefined && matchUrl.includes(substring);
  }

  /** 상세 네트워크 조회가 실제 페이지 CDP 호출(Network.getResponseBody)을 필요로 하는지 판별한다. */
  networkDetailNeedsPage(objectiveId: string, tabId: string | null | undefined, requestId: string, includePreviousNavigation = false): boolean {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return false;
    const tab = tabId ? op.tabs.get(tabId) : (op.activeTabId ? op.tabs.get(op.activeTabId) : undefined);
    if (!tab) return false;
    const current = tab.network.get(requestId);
    if (current) {
      if (tab.networkBodies.has(requestId)) return false;
      if (isSensitiveNetworkPath(current.url)) return false;
      if (current.failed !== null && current.status === null) return false;
      return true;
    }
    if (includePreviousNavigation && tab.previousNavigationFailures.has(requestId)) {
      return false;
    }
    return false;
  }

  private shouldPrefetchResponseBody(entry: NetworkEntry): boolean {
    if (entry.url.startsWith("data:")) return false;
    if (isSensitiveNetworkPath(entry.url)) return false;
    if (entry.status !== null && entry.status >= 400) return entry.size <= NETWORK_BODY_PREFETCH_MAX_SIZE * 2;
    if (entry.size > NETWORK_BODY_PREFETCH_MAX_SIZE) return false;
    const mime = entry.mimeType ?? "";
    const textLike = /^(?:text\/|application\/(?:json|javascript|xml|x-www-form-urlencoded|problem\+json|ld\+json|graphql))/i.test(mime) || /\+(?:json|xml)$/i.test(mime);
    return textLike || entry.type === "Fetch" || entry.type === "XHR" || entry.type === "Document";
  }

  private storeCachedResponseBody(tab: Tab, requestId: string, body: string, base64: boolean): { body: string; base64: boolean; truncated: boolean } {
    const entry = tab.network.get(requestId);
    const sanitized = sanitizeResponseBody(entry?.mimeType ?? null, body, base64);
    const truncated = sanitized.body.length > BODY_LIMIT;
    const clipped = truncated ? sanitized.body.slice(0, BODY_LIMIT) : sanitized.body;
    const bytes = Buffer.byteLength(clipped, "utf8");
    if (tab.networkBodies.has(requestId)) tab.networkBodies.delete(requestId);
    tab.networkBodies.set(requestId, { body: clipped, base64: sanitized.base64, truncated, bytes });
    let totalBytes = 0;
    for (const item of tab.networkBodies.values()) totalBytes += item.bytes;
    while (tab.networkBodies.size > NETWORK_BODY_MAX_ENTRIES || (totalBytes > NETWORK_BODY_MAX_TOTAL_BYTES && tab.networkBodies.size > 1)) {
      const oldestKey = tab.networkBodies.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = tab.networkBodies.get(oldestKey);
      tab.networkBodies.delete(oldestKey);
      if (oldest) totalBytes -= oldest.bytes;
    }
    return { body: clipped, base64: sanitized.base64, truncated };
  }

  private storePreviousNavigationBody(tab: Tab, requestId: string, entry: NetworkEntry, body: string, base64: boolean): void {
    if (isSensitiveNetworkPath(entry.url)) return;
    const sanitized = sanitizeResponseBody(entry.mimeType ?? null, body, base64);
    const truncated = sanitized.body.length > BODY_LIMIT;
    const clipped = truncated ? sanitized.body.slice(0, BODY_LIMIT) : sanitized.body;
    const bytes = Buffer.byteLength(clipped, "utf8");
    if (bytes > PREVIOUS_NAV_BODY_MAX_TOTAL_BYTES) return;
    let totalBytes = 0;
    for (const item of tab.previousNavigationBodies.values()) totalBytes += item.bytes;
    if (tab.previousNavigationBodies.has(requestId)) {
      totalBytes -= tab.previousNavigationBodies.get(requestId)!.bytes;
      tab.previousNavigationBodies.delete(requestId);
    }
    while (totalBytes + bytes > PREVIOUS_NAV_BODY_MAX_TOTAL_BYTES && tab.previousNavigationBodies.size > 0) {
      const oldestKey = tab.previousNavigationBodies.keys().next().value;
      if (oldestKey === undefined) break;
      totalBytes -= tab.previousNavigationBodies.get(oldestKey)!.bytes;
      tab.previousNavigationBodies.delete(oldestKey);
    }
    if (totalBytes + bytes <= PREVIOUS_NAV_BODY_MAX_TOTAL_BYTES) {
      tab.previousNavigationBodies.set(requestId, { body: clipped, base64: sanitized.base64, truncated, bytes });
    }
  }

  private prefetchResponseBody(tab: Tab, requestId: string): void {
    const client = this.client;
    if (!client || tab.networkBodies.has(requestId) || tab.networkBodyPending.has(requestId)) return;
    const fetchOnce = async (): Promise<void> => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const inCurrent = tab.network.has(requestId);
        const inPrevious = tab.previousNavigationFailures.has(requestId);
        if ((!inCurrent && !inPrevious) || tab.networkBodies.has(requestId) || tab.previousNavigationBodies.has(requestId)) return;
        try {
          const result = await client.send<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", { requestId }, tab.sessionId);
          if (tab.network.has(requestId)) {
            this.storeCachedResponseBody(tab, requestId, result.body, result.base64Encoded);
            return;
          }
          const prevEntry = tab.previousNavigationFailures.get(requestId);
          if (prevEntry) {
            this.storePreviousNavigationBody(tab, requestId, prevEntry, result.body, result.base64Encoded);
          }
          return;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (attempt === 0 && /No data found for resource|No resource with given identifier/i.test(message)) {
            await new Promise<void>((resolve) => setTimeout(resolve, 30));
            continue;
          }
          return;
        }
      }
    };
    const pending = fetchOnce().finally(() => { tab.networkBodyPending.delete(requestId); });
    tab.networkBodyPending.set(requestId, pending);
  }

  async responseBody(objectiveId: string, requestId: string, tabId?: string | null): Promise<{ body: string; base64: boolean; truncated: boolean }> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, tabId);
    const entry = tab.network.get(requestId);
    if (!entry) throw new BrowserPolicyError("browser_request_unknown", `Request ${requestId} is not in this tab's log.`);
    if (isSensitiveNetworkPath(entry.url)) {
      throw new BrowserPolicyError(
        "browser_response_body_unavailable",
        `Response body for ${requestId} (${entry.method} ${entry.status ?? "pending"} ${entry.url}) is omitted because the endpoint is sensitive.`,
        { requestId, status: entry.status, finished: entry.finished, size: entry.size, reason: "sensitive_endpoint" },
      );
    }
    const client = await this.engineClient();
    const retryDelays = [0, 40, 80, 120];
    let lastUnavailable = false;
    for (const delay of retryDelays) {
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
      const pending = tab.networkBodyPending.get(requestId);
      if (pending) await pending;
      const cached = tab.networkBodies.get(requestId);
      if (cached) return { body: cached.body, base64: cached.base64, truncated: cached.truncated };
      try {
        const result = await client.send<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", { requestId }, tab.sessionId);
        return this.storeCachedResponseBody(tab, requestId, result.body, result.base64Encoded);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/No data found for resource|No resource with given identifier/i.test(message)) {
          lastUnavailable = true;
          continue;
        }
        throw error;
      }
    }
    if (lastUnavailable) {
      const cached = tab.networkBodies.get(requestId);
      if (cached) return { body: cached.body, base64: cached.base64, truncated: cached.truncated };
      const reason = !entry.finished
        ? "the page has not consumed this response stream yet (e.g. unread fetch() response), so Chromium has not buffered its body"
        : "Chromium evicted this response body before it was cached";
      throw new BrowserPolicyError(
        "browser_response_body_unavailable",
        `Response body for ${requestId} (${entry.method} ${entry.status ?? "pending"} ${entry.url}) is unavailable because ${reason}.`,
        { requestId, status: entry.status, finished: entry.finished, size: entry.size },
      );
    }
    throw new BrowserPolicyError("browser_response_body_unavailable", `Response body for ${requestId} is unavailable.`);
  }

  async networkRequestDetail(
    objectiveId: string,
    requestId: string,
    options: { tabId?: string | null; includePreviousNavigation?: boolean } = {},
  ): Promise<NetworkRequestDetail> {
    const op = this.objectiveRecord(objectiveId);
    const tab = this.tab(op, options.tabId);
    const buildMeta = (entry: NetworkEntry, navigation: "current" | "previous") => ({
      requestId: entry.requestId,
      method: entry.method,
      url: entry.url,
      status: entry.status,
      statusText: entry.statusText,
      type: entry.type,
      mimeType: entry.mimeType,
      size: entry.size,
      failed: entry.failed,
      finished: entry.finished,
      durationMs: entry.durationMs,
      navigation,
      requestHeaders: entry.requestHeaders,
      responseHeaders: entry.responseHeaders,
      omittedRequestHeaders: entry.omittedRequestHeaders,
      omittedResponseHeaders: entry.omittedResponseHeaders,
      requestBody: entry.requestBody,
    });

    const current = tab.network.get(requestId);
    if (current) {
      const meta = buildMeta(current, "current");
      if (isSensitiveNetworkPath(current.url)) {
        return { ...meta, body: null, base64: false, truncated: false, bodyUnavailableReason: "sensitive_endpoint" };
      }
      if (current.failed !== null && current.status === null) {
        return { ...meta, body: null, base64: false, truncated: false, bodyUnavailableReason: "network_failed" };
      }
      try {
        const res = await this.responseBody(objectiveId, requestId, tab.id);
        return { ...meta, body: res.body, base64: res.base64, truncated: res.truncated };
      } catch (error) {
        if (error instanceof BrowserPolicyError && error.code === "browser_response_body_unavailable") {
          const reason = typeof error.detail?.reason === "string" ? error.detail.reason : error.message;
          return { ...meta, body: null, base64: false, truncated: false, bodyUnavailableReason: reason };
        }
        throw error;
      }
    }

    if (options.includePreviousNavigation === true) {
      const prev = tab.previousNavigationFailures.get(requestId);
      if (prev) {
        const meta = buildMeta(prev, "previous");
        if (isSensitiveNetworkPath(prev.url)) {
          return { ...meta, body: null, base64: false, truncated: false, bodyUnavailableReason: "sensitive_endpoint" };
        }
        const pending = tab.networkBodyPending.get(requestId);
        if (pending) await pending;
        const cached = tab.previousNavigationBodies.get(requestId);
        if (cached) {
          return { ...meta, body: cached.body, base64: cached.base64, truncated: cached.truncated };
        }
        const reason = prev.failed !== null && prev.status === null ? "network_failed" : "not_cached_before_navigation";
        return { ...meta, body: null, base64: false, truncated: false, bodyUnavailableReason: reason };
      }
    }

    throw new BrowserPolicyError("browser_request_unknown", `Request ${requestId} is not in this tab's log.`);
  }

  /** F1: 액션 실행 직전 스페이스 탭·대상 탭의 콘솔 오류·네트워크 실패 기준선을 찍는다. */
  captureSideEffectBaseline(objectiveId: string, spaceId: string, tabId?: string | null): BrowserSideEffectBaseline {
    const op = this.objectiveRecords.get(objectiveId);
    const tabIds = new Set(op ? this.spaceTabs(op, spaceId).map((t) => t.id) : []);
    const tab = op && tabId ? op.tabs.get(tabId) : (op && op.activeTabId ? op.tabs.get(op.activeTabId) : undefined);
    const existingRequestIds = new Set<string>();
    const existingFailedIds = new Set<string>();
    if (tab) {
      for (const [id, entry] of tab.network) {
        existingRequestIds.add(id);
        if ((entry.status !== null && entry.status >= 400) || entry.failed !== null) existingFailedIds.add(id);
      }
    }
    return { tabIds, consoleErrors: tab?.consoleErrors ?? 0, existingRequestIds, existingFailedIds };
  }

  /**
   * F1: 액션 직후 발생한 부수효과(새 탭, 4xx/5xx 또는 실패 요청, 신규 콘솔 오류 수)를 경량 요약으로 수집한다.
   * 진행 중 Fetch/XHR·팝업 생성이 없으면 0ms 대기로 즉시 반환하며, 부수효과가 0건이면 undefined를 반환해 응답 크기를 0B로 유지한다.
   */
  async collectSideEffects(objectiveId: string, spaceId: string, tabId: string | null | undefined, baseline: BrowserSideEffectBaseline, signal?: AbortSignal): Promise<BrowserSideEffects | undefined> {
    const op = this.objectiveRecords.get(objectiveId);
    if (!op) return undefined;
    const tab = tabId ? op.tabs.get(tabId) : (op.activeTabId ? op.tabs.get(op.activeTabId) : undefined);
    const hasPendingActionWork = (): boolean => {
      if (op.pendingTabs > 0) return true;
      if (!tab) return false;
      for (const entry of tab.network.values()) {
        if (!entry.finished && !baseline.existingRequestIds.has(entry.requestId) && (entry.type === "Fetch" || entry.type === "XHR" || entry.type === "Document")) return true;
      }
      return false;
    };
    if (hasPendingActionWork()) {
      const deadline = Date.now() + SIDE_EFFECT_SETTLE_MS;
      while (Date.now() < deadline && !signal?.aborted && hasPendingActionWork()) {
        await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
          const timer = setTimeout(done, 15);
          signal?.addEventListener("abort", done, { once: true });
          if (signal?.aborted) done();
        });
      }
    }
    const openedTabIds = this.spaceTabs(op, spaceId).map((t) => t.id).filter((id) => !baseline.tabIds.has(id));
    const failedRequests: BrowserFailedRequestSummary[] = [];
    const pendingRequests: BrowserPendingRequestSummary[] = [];
    const formatPath = (rawUrl: string): string => {
      try {
        const parsed = new URL(rawUrl);
        return `${parsed.pathname}${parsed.search ? parsed.search.slice(0, 60) : ""}`.slice(0, 120);
      } catch {
        return rawUrl.slice(0, 120);
      }
    };
    if (tab) {
      for (const entry of tab.network.values()) {
        if (!entry.finished && !baseline.existingRequestIds.has(entry.requestId) && (entry.type === "Fetch" || entry.type === "XHR" || entry.type === "Document")) {
          if (pendingRequests.length < 10) {
            pendingRequests.push({ method: entry.method, path: formatPath(entry.url), requestId: entry.requestId });
          }
        }
        if (baseline.existingFailedIds.has(entry.requestId)) continue;
        const isHttpError = entry.status !== null && entry.status >= 400;
        const isNetFail = entry.failed !== null;
        if (!isHttpError && !isNetFail) continue;
        if (failedRequests.length >= 10) continue;
        failedRequests.push({
          method: entry.method,
          status: entry.status,
          path: formatPath(entry.url),
          requestId: entry.requestId,
          ...(entry.failed ? { error: entry.failed.slice(0, 80) } : {}),
        });
      }
    }
    const consoleErrors = tab ? Math.max(0, tab.consoleErrors - baseline.consoleErrors) : 0;
    const out: { openedTabIds?: string[]; failedRequests?: BrowserFailedRequestSummary[]; pendingRequests?: BrowserPendingRequestSummary[]; consoleErrors?: number } = {};
    if (openedTabIds.length > 0) out.openedTabIds = openedTabIds;
    if (failedRequests.length > 0) out.failedRequests = failedRequests;
    if (pendingRequests.length > 0) out.pendingRequests = pendingRequests;
    if (consoleErrors > 0) out.consoleErrors = consoleErrors;
    return Object.keys(out).length > 0 ? out : undefined;
  }
}

export interface ElementInfo {
  readonly ref?: string;
  readonly selector: string;
  readonly tag: string;
  readonly id: string | null;
  readonly classes: readonly string[];
  readonly text: string;
  readonly role: string | null;
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly component: string | null;
  readonly source: string | null;
  readonly styles: Record<string, string>;
}

/** 화면 배율을 상한(배율·픽셀 수) 안으로 줄인다. 이상값(NaN·1 미만)은 CSS 크기(1)로 돌아간다. */
function deviceCaptureScale(deviceScale: number, clip: { width: number; height: number }): number {
  if (!Number.isFinite(deviceScale) || deviceScale <= 1) return 1;
  const byPixels = Math.sqrt(DEVICE_CAPTURE_MAX_PIXELS / Math.max(1, clip.width * clip.height));
  return Math.max(1, Math.min(deviceScale, DEVICE_CAPTURE_MAX_SCALE, byPixels));
}

const VALIDITY_REASONS = ["valueMissing", "typeMismatch", "patternMismatch", "tooShort", "tooLong", "rangeUnderflow", "rangeOverflow", "stepMismatch", "badInput", "customError"];

type FormInputResult = {
  result: string;
  browserValidity?: { valid: boolean; reason?: string; placeholder?: string };
};

/** A1: Open Shadow DOM과 동일 출처 <iframe>(재귀 중첩 포함)을 안전하게 가로지르는 페이지 내 탐색 헬퍼. */
const QUERY_DEEP_HELPER = `const topDocOf = () => { try { return window.top && window.top.document ? window.top.document : document; } catch { return document; } };
const queryDeep = (root, sel) => {
  const out = [];
  const seen = new Set();
  const visit = (container, depth) => {
    if (!container || !container.querySelectorAll || depth > 24) return;
    const matched = container.querySelectorAll(sel);
    for (let i = 0; i < matched.length; i += 1) {
      const el = matched[i];
      if (!seen.has(el)) { seen.add(el); out.push(el); }
    }
    const all = container.querySelectorAll('*');
    for (let i = 0; i < all.length; i += 1) {
      const el = all[i];
      if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        let doc = null;
        try { doc = el.contentDocument; } catch { doc = null; }
        if (doc) visit(doc, depth + 1);
      }
    }
  };
  visit(root, 0);
  return out;
};
const isWithinScope = (el, scopeEl, sameRow = false) => {
  for (let n = el; n; ) {
    if (n === scopeEl) return true;
    if (sameRow && n.matches?.('tr,[role="row"],table,[role="grid"]')) return false;
    if (n.parentNode) { n = n.parentNode; continue; }
    if (n.host) { n = n.host; continue; }
    let frameEl = null;
    try {
      const win = n.defaultView || (n.ownerDocument && n.ownerDocument.defaultView);
      if (win && win !== window.top) frameEl = win.frameElement;
    } catch { frameEl = null; }
    n = frameEl;
  }
  return false;
};`;

/** A1: 테이블/그리드 행(`tr`, `[role="row"]`)의 가시 직속 셀 텍스트를 중첩 표 제외·정확 일치로 추출하는 헬퍼. */
const ROW_CELLS_HELPER = `const normCellText = (s) => String(s || "").replace(/\\s+/g, " ").trim();
const isRowEl = (node) => {
  if (!node || node.nodeType !== 1) return false;
  const role = ((node.getAttribute && node.getAttribute("role")) || "").trim().toLowerCase();
  if (role === "row") return true;
  return node.tagName === "TR" && role !== "presentation" && role !== "none";
};
const isHiddenEl = (el) => {
  if (!el || el.nodeType !== 1) return false;
  if (el.hidden) return true;
  if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return true;
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const cs = win && win.getComputedStyle ? win.getComputedStyle(el) : null;
  return Boolean(cs && (cs.display === "none" || cs.visibility === "hidden"));
};
const isVisibleRow = (row) => {
  if (!row?.isConnected || !row.checkVisibility({ visibilityProperty: true })) return false;
  if (isHiddenEl(row)) return false;
  return !(row.closest && row.closest('[hidden], [aria-hidden="true"]'));
};
const stepParent = (node) => {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode && node.getRootNode();
  return root && root.host ? root.host : null;
};
const nearestRowOf = (node) => {
  for (let cur = stepParent(node); cur; cur = stepParent(cur)) {
    if (isRowEl(cur)) return cur;
  }
  return null;
};
const ownCellText = (cell) => {
  if (!cell.checkVisibility({ visibilityProperty: true }) || isHiddenEl(cell) || (cell.closest && cell.closest('[hidden], [aria-hidden="true"]'))) return "";
  // 인라인 경계는 공백이 아니다. 제외할 하위 영역이 없는 셀은 브라우저가 렌더링한 줄바꿈을 그대로 쓴다.
  const exclude = 'table,tr,[role="table"],[role="grid"],[role="treegrid"],[role="row"],[aria-hidden="true"],[hidden],textarea,select,[contenteditable]';
  if (!cell.shadowRoot && !cell.querySelector(exclude)) return normCellText(cell.innerText);
  const parts = [];
  const visit = (node) => {
    if (!node) return;
    if (node.nodeType === 3) { parts.push(node.nodeValue || ""); return; }
    if (node.nodeType !== 1) return;
    if (node !== cell && (isHiddenEl(node) || node.matches(exclude) || node.isContentEditable)) return;
    const display = node.ownerDocument.defaultView.getComputedStyle(node).display;
    const separate = node.tagName === 'BR' || (!display.startsWith('inline') && display !== 'contents');
    if (separate) parts.push(' ');
    for (let c = (node.shadowRoot || node).firstChild; c; c = c.nextSibling) visit(c);
    if (separate) parts.push(' ');
  };
  visit(cell);
  return normCellText(parts.join(""));
};
const rowCellTexts = (row) => {
  const texts = new Set();
  const sel = 'td, th, [role="cell"], [role="gridcell"], [role="rowheader"], [role="columnheader"]';
  const candidates = queryDeep(row, sel);
  if (row.shadowRoot) {
    const shadowCells = queryDeep(row.shadowRoot, sel);
    for (let i = 0; i < shadowCells.length; i += 1) candidates.push(shadowCells[i]);
  }
  for (let i = 0; i < candidates.length; i += 1) {
    const cell = candidates[i];
    if (nearestRowOf(cell) !== row) continue;
    const t = ownCellText(cell);
    if (t) texts.add(t);
  }
  return texts;
};
const matchingRowsForCells = (wanted) => {
  const allRows = queryDeep(topDocOf(), 'tr, [role="row"]');
  const matched = [];
  for (let i = 0; i < allRows.length; i += 1) {
    const row = allRows[i];
    if (!isRowEl(row) || !isVisibleRow(row)) continue;
    const texts = rowCellTexts(row);
    if (wanted.every((w) => texts.has(w))) matched.push(row);
  }
  return matched;
};`;

// 크기가 없는 버튼은 넘쳐 그려진 자손에만 포인터가 닿을 수 있다. 다른 컨트롤은 대신 누르지 않는다.
const BUTTON_RECTS = `(el) => {
  if (el.tagName !== 'BUTTON') return [];
  const box = el.getBoundingClientRect();
  if (box.width >= 1 && box.height >= 1) return [];
  const rects = [];
  const children = el.getElementsByTagName('*');
  for (let i = 0; i < Math.min(children.length, 64); i++) {
    const node = children[i];
    const r = node.getBoundingClientRect();
    if (r.width >= 1 && r.height >= 1 && node.closest('button,a,input,select,textarea,[role="button"]') === el
        && getComputedStyle(node).visibility === 'visible') rects.push(r);
  }
  return rects;
}`;

// 중앙을 가리는 형제를 허용하지 않는다. 같은 버튼 안에서 실제로 닿는 지점만 후보에 추가한다.
const BUTTON_POINTS = `if (tag === 'button') {
  for (const rect of (${BUTTON_RECTS})(el)) pushRect(rect);
  const r = el.getBoundingClientRect();
  if (r.width >= 8 && r.height >= 8) {
    for (const [u,v] of [[0.1,0.5],[0.9,0.5],[0.5,0.1],[0.5,0.9]]) {
      pushRect(r, u, v);
    }
  }
}`;

/** ref 클릭 직전 — getClientRects() 유효 사각형 중심과 연결된 <label>을 순차 탐색해 가려지지 않은 점을 찾는다. 동일 출처 iframe 안의 요소는 최상위 뷰포트 좌표로 변환하고 프레임 가림도 함께 검사한다. */
const HIT_TEST_FUNCTION = `function (local) {
  const el = this.nodeType === 3 ? this.parentElement : this;
  if (!el || !el.getBoundingClientRect) return { ok: false, reason: 'not_visible', x: 0, y: 0, disabled: false, hit: null };
  const desc = (node) => {
    if (!node || !node.tagName) return null;
    const id = node.id || null;
    const cls = node.classList ? Array.from(node.classList).slice(0, 2) : [];
    const selector = node.tagName.toLowerCase() + (id ? '#' + id : (cls.length ? '.' + cls.join('.') : ''));
    const text = ((node.innerText || node.value || node.getAttribute?.('aria-label') || '') + '').trim().slice(0, 120);
    const disabled = !!(node.disabled || node.getAttribute?.('aria-disabled') === 'true' || node.closest?.('[disabled], [aria-disabled="true"]'));
    return { tag: node.tagName.toLowerCase(), id, text, disabled, selector };
  };
  const disabled = !!(el.disabled || el.getAttribute?.('aria-disabled') === 'true' || el.closest?.('[disabled], [aria-disabled="true"]'));
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  const associatedLabels = [];
  if (tag === 'input') {
    if (el.labels && el.labels.length) {
      for (const lbl of el.labels) {
        if (lbl && lbl.isConnected && !associatedLabels.includes(lbl)) associatedLabels.push(lbl);
      }
    }
    const enclosing = el.closest ? el.closest('label') : null;
    if (enclosing && enclosing.isConnected && !associatedLabels.includes(enclosing) && (!enclosing.control || enclosing.control === el)) {
      associatedLabels.push(enclosing);
    }
  }
  const isAssociatedLabelHit = (node) => {
    if (!node || !associatedLabels.length) return false;
    for (const lbl of associatedLabels) {
      if (lbl === node || lbl.contains(node)) {
        let cur = node;
        while (cur && cur !== lbl) {
          const t = cur.tagName ? cur.tagName.toLowerCase() : '';
          if (cur !== el && (t === 'a' || t === 'button' || t === 'select' || t === 'textarea' || t === 'input')) return false;
          cur = cur.parentElement;
        }
        return true;
      }
    }
    return false;
  };
  const candidates = [];
  const seenPoints = new Set();
  const pushRect = (rect, u = 0.5, v = 0.5) => {
    if (!rect || rect.width < 1 || rect.height < 1) return;
    const cx = rect.left + rect.width * u;
    const cy = rect.top + rect.height * v;
    const key = Math.round(cx * 2) + ',' + Math.round(cy * 2);
    if (seenPoints.has(key)) return;
    seenPoints.add(key);
    candidates.push({ localX: cx, localY: cy, width: rect.width, height: rect.height });
  };
  const collectRects = (node) => {
    if (node.getClientRects) {
      for (const cr of node.getClientRects()) pushRect(cr);
    }
    if (node.getBoundingClientRect) pushRect(node.getBoundingClientRect());
  };
  collectRects(el);
  for (const lbl of associatedLabels) collectRects(lbl);
  ${BUTTON_POINTS}
  if (!candidates.length) return { ok: false, reason: 'not_visible', x: 0, y: 0, disabled, hit: null };
  const doc = el.ownerDocument || document;
  const roots = [];
  for (let root = el.getRootNode(); root && root.host; root = root.host.getRootNode()) roots.unshift(root);
  const vv = window.visualViewport;
  const vvScale = vv && Number.isFinite(vv.scale) && vv.scale > 0 ? vv.scale : 1;
  const vvLeft = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const vvTop = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  let firstFailure = null;
  for (const cand of candidates) {
    let top = doc.elementFromPoint(cand.localX, cand.localY);
    // 바깥 문서의 가림 판정을 보존하며 대상의 shadow root 경로만 따라간다(닫힌 root 포함).
    for (const root of roots) {
      if (top !== root.host) break;
      top = root.elementFromPoint(cand.localX, cand.localY);
    }
    let x = cand.localX, y = cand.localY;
    let curWin = doc.defaultView || window;
    let frameFailure = null;
    while (!local && curWin && curWin !== window.top) {
      let frameEl = null;
      try { frameEl = curWin.frameElement; } catch { break; }
      if (!frameEl) break;
      const fr = frameEl.getBoundingClientRect();
      x += fr.left + (frameEl.clientLeft || 0);
      y += fr.top + (frameEl.clientTop || 0);
      const pDoc = frameEl.ownerDocument;
      if (pDoc) {
        let pTop = pDoc.elementFromPoint(x, y);
        const pRoots = [];
        for (let root = frameEl.getRootNode(); root && root.host; root = root.host.getRootNode()) pRoots.unshift(root);
        for (const root of pRoots) { if (pTop !== root.host) break; pTop = root.elementFromPoint(x, y); }
        if (!pTop || (pTop !== frameEl && !frameEl.contains(pTop))) {
          const rect = { x: Math.round(x - cand.width / 2), y: Math.round(y - cand.height / 2), width: Math.round(cand.width), height: Math.round(cand.height) };
          frameFailure = { ok: false, reason: 'occluded', x, y, rect, disabled, hit: desc(pTop) };
          break;
        }
      }
      curWin = curWin.parent;
    }
    if (frameFailure) {
      if (!firstFailure) firstFailure = frameFailure;
      continue;
    }
    // Chromium Input.dispatchMouseEvent 는 시각 뷰포트 CSS 좌표에 page_scale_factor 를 자체 적용한다.
    // 여기서 visualViewport.scale 을 다시 곱하면 모바일 자동 축소(<1)와 핀치 줌(>1) 모두 오클릭된다.
    const vx = x - vvLeft;
    const vy = y - vvTop;
    const rect = { x: Math.round(x - cand.width / 2 - vvLeft), y: Math.round(y - cand.height / 2 - vvTop), width: Math.round(cand.width), height: Math.round(cand.height) };
    if (!top) {
      if (!firstFailure) firstFailure = { ok: false, reason: 'no_hit', x: vx, y: vy, scale: vvScale, rect, disabled, hit: null };
      continue;
    }
    const within = el === top || isAssociatedLabelHit(top) || (el.contains(top)
      && (tag !== 'button' || top.closest('button,a,input,select,textarea,[role="button"]') === el));
    const hit = desc(top);
    if (!within) {
      if (!firstFailure) firstFailure = { ok: false, reason: 'occluded', x: vx, y: vy, scale: vvScale, rect, disabled, hit };
      continue;
    }
    if (disabled) return { ok: false, reason: 'disabled', x: vx, y: vy, scale: vvScale, rect, disabled: true, hit };
    return { ok: true, x: vx, y: vy, scale: vvScale, rect, disabled: false, hit };
  }
  return firstFailure || { ok: false, reason: 'no_hit', x: 0, y: 0, scale: vvScale, disabled, hit: null };
}`;

/** ref 호버 스크롤 안정화 직후 — 동일 출처 iframe 과 시각 뷰포트 오프셋을 반영한 CSS 중심점을 다시 읽는다. */
const HOVER_POINT_FUNCTION = `function () {
  const el = this.nodeType === 3 ? this.parentElement : this;
  if (!el || !el.isConnected || !el.getBoundingClientRect) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  let vx = r.left + r.width / 2, vy = r.top + r.height / 2;
  let walkWin = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  while (walkWin && walkWin !== window.top) {
    let frameEl = null;
    try { frameEl = walkWin.frameElement; } catch { break; }
    if (!frameEl) break;
    const fr = frameEl.getBoundingClientRect();
    vx += fr.left + (frameEl.clientLeft || 0);
    vy += fr.top + (frameEl.clientTop || 0);
    walkWin = walkWin.parent;
  }
  const vv = window.visualViewport;
  const vvScale = vv && Number.isFinite(vv.scale) && vv.scale > 0 ? vv.scale : 1;
  const vvLeft = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const vvTop = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  return { x: vx - vvLeft, y: vy - vvTop, scale: vvScale };
}`;

/** 페이지 안에서 실행 — 뷰포트 좌표에서 포인터 입력이 닿는 요소. 열린 shadow root 와 변환되지 않은 같은 출처 프레임은 안쪽 요소까지 내려간다. */
const ELEMENT_AT_POINT_FUNCTION = `function (x, y, divideByScale) {
  const vv = window.visualViewport;
  const vvScale = divideByScale && vv && Number.isFinite(vv.scale) && vv.scale > 0 ? vv.scale : 1;
  x = (x / vvScale) + (vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0);
  y = (y / vvScale) + (vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0);
  let doc = document, el = null;
  for (let depth = 0; depth < 16; depth += 1) {
    let cur = doc.elementFromPoint(x, y);
    while (cur && cur.shadowRoot) { const inner = cur.shadowRoot.elementFromPoint(x, y); if (!inner || inner === cur) break; cur = inner; }
    if (!cur) break;
    el = cur;
    if (cur.tagName !== 'IFRAME' && cur.tagName !== 'FRAME') break;
    let inner = null;
    try { inner = cur.contentDocument; } catch { inner = null; }
    if (!inner) break;
    const box = cur.getBoundingClientRect();
    // 변환·확대된 프레임은 상자 원점을 빼는 것만으로 안쪽 좌표가 되지 않는다 — 그때는 프레임 요소에서 멈춘다.
    let plain = Math.abs(box.width - cur.offsetWidth) < 1 && Math.abs(box.height - cur.offsetHeight) < 1;
    for (let node = cur; plain && node; node = node.parentElement) { const style = getComputedStyle(node); plain = [style.transform, style.scale, style.rotate].every((v) => !v || v === 'none') && (!style.zoom || style.zoom === '1'); }
    if (!plain) break;
    x -= box.left + cur.clientLeft; y -= box.top + cur.clientTop; doc = inner;
  }
  return el;
}`;

/** 페이지 안에서 실행 — 셀렉터, React 파이버의 컴포넌트 이름과 개발 빌드의 소스 위치를 읽는다. */
const INSPECT_FUNCTION = `function () {
  const el = this.nodeType === 3 ? this.parentElement : this;
  if (!el || !el.getBoundingClientRect) return null;
  const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : v);
  const part = (node) => {
    let s = node.tagName.toLowerCase();
    if (node.id) return s + "#" + esc(node.id);
    const cls = Array.from(node.classList).filter((c) => c.length < 40 && !/[0-9a-f]{6,}/i.test(c)).slice(0, 2);
    if (cls.length) s += "." + cls.map(esc).join(".");
    const parent = node.parentElement;
    if (parent) { const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName); if (same.length > 1 && !cls.length) s += ":nth-of-type(" + (same.indexOf(node) + 1) + ")"; }
    return s;
  };
  const chain = []; let cur = el; let depth = 0;
  while (cur && cur.nodeType === 1 && depth < 4) { chain.unshift(part(cur)); if (cur.id) break; cur = cur.parentElement; depth += 1; }
  const selector = chain.join(" > ");
  const r = el.getBoundingClientRect();
  let component = null, source = null;
  const key = Object.keys(el).find((k) => k.indexOf("__reactFiber$") === 0);
  if (key) {
    let fiber = el[key]; let hops = 0;
    while (fiber && hops < 25) {
      const t = fiber.type;
      const name = typeof t === "function" ? (t.displayName || t.name) : (t && typeof t === "object" && (t.displayName || (t.render && t.render.name) || (t.type && t.type.name))) || null;
      if (name && !component) component = name;
      const src = fiber._debugSource;
      if (src && src.fileName && !source) { const segs = String(src.fileName).split("/"); source = segs.slice(-3).join("/") + ":" + src.lineNumber; }
      if (component && source) break;
      fiber = fiber.return; hops += 1;
    }
  }
  const cs = getComputedStyle(el);
  const styles = {}; const props = ["display", "position", "color", "background-color", "font-size", "font-weight", "font-family", "margin", "padding"];
  for (let i = 0; i < props.length; i += 1) styles[props[i]] = cs.getPropertyValue(props[i]);
  return { selector, tag: el.tagName.toLowerCase(), id: el.id || null, classes: Array.from(el.classList).slice(0, 8), text: String(el.innerText || el.value || el.getAttribute("aria-label") || "").trim().slice(0, 160), role: el.getAttribute("role"), box: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }, component, source, styles };
}`;

interface AxNode {
  nodeId: string; ignored?: boolean; role?: { value?: string }; name?: { value?: string }; value?: { value?: unknown };
  properties?: { name: string; value?: { value?: unknown } }[]; childIds?: string[]; parentId?: string; backendDOMNodeId?: number;
}

interface BrowserRefMeta {
  readonly observationId: string;
  readonly role: string;
  readonly name: string;
  readonly buttonContainer?: number;
  readonly ambiguousRow?: boolean;
  readonly rowSummary?: string;
}

interface BrowserObservationLine {
  readonly line: string;
  readonly normalized: string;
  readonly isLiveMessage: boolean;
  readonly ref: string | null;
  readonly backendNodeId: number | null;
  readonly rowSummary?: string;
}

interface BrowserObservationSnapshot {
  readonly observationId: string;
  readonly url: string;
  readonly documentGeneration: number;
  readonly filter: "interactive" | "all";
  readonly scopeKey: string;
  readonly maxDepth: number;
  readonly lines: readonly BrowserObservationLine[];
  readonly hasAllLines: boolean;
  readonly interactiveLines: readonly BrowserObservationLine[];
  readonly alerts: readonly string[];
  readonly plainTexts: readonly string[];
}

const INTERACTIVE_ROLES = new Set(["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "textarea"]);
const ROW_FORM_CONTROL_ROLES = new Set(["button", "checkbox", "radio", "switch", "menuitem", "menuitemcheckbox", "menuitemradio", "textbox", "searchbox", "combobox", "listbox", "option", "spinbutton", "slider", "textarea"]);
const ROW_CELL_ROLES = new Set(["LayoutTableCell", "cell", "gridcell", "rowheader", "columnheader"]);

function isAxEditor(node: AxNode): boolean {
  return node.role?.value === "textbox" || node.role?.value === "textarea" ||
    node.properties?.some(prop => prop.name === "editable" && (prop.value?.value === "richtext" || prop.value?.value === "plaintext")) === true;
}

function isAxIndicator(role: string): boolean {
  return role === "timer" || role === "progressbar";
}

function hasFormControlDescendant(node: AxNode, byId: ReadonlyMap<string, AxNode>): boolean {
  const stack: string[] = [...(node.childIds ?? [])];
  while (stack.length > 0) {
    const cid = stack.pop()!;
    const child = byId.get(cid);
    if (!child) continue;
    const r = child.role?.value ?? "";
    if (ROW_FORM_CONTROL_ROLES.has(r) || isAxEditor(child) || isAxIndicator(r)) return true;
    if (child.childIds?.length) {
      for (const nextId of child.childIds) stack.push(nextId);
    }
  }
  return false;
}

/** A1: readPage와 재검증이 공유하는 행/리스트아이템 요약 지문 — 폼 컨트롤 값 변화에 흔들리지 않게 정적 텍스트·제목·링크·비입력 셀만 수집한다. */
function computeAxRowSummary(container: AxNode, byId: ReadonlyMap<string, AxNode>, full = false): string {
  const chunks: string[] = [];
  let hasEditor = false;
  const seen = new Set<string>();
  const pushChunk = (raw: string) => {
    const cleaned = raw.replace(/\s+/g, " ").trim();
    if (!cleaned) return;
    if (full) { chunks.push(cleaned); return; }
    if (seen.has(cleaned)) return;
    for (const existing of chunks) if (existing.includes(cleaned)) return;
    seen.add(cleaned);
    chunks.push(cleaned);
  };
  const collect = (cur: AxNode) => {
    if (!full && chunks.length >= 4) return;
    const r = cur.role?.value ?? "";
    if (r === "InlineTextBox") return;
    if (isAxEditor(cur)) { hasEditor = true; return; }
    if (isAxIndicator(r) || (cur !== container && ROW_FORM_CONTROL_ROLES.has(r))) return;
    const n = (cur.name?.value ?? "").trim();
    if (!cur.ignored && ROW_CELL_ROLES.has(r)) {
      const before = chunks.length;
      for (const cid of cur.childIds ?? []) {
        const child = byId.get(cid);
        if (child) collect(child);
      }
      if (chunks.length === before && n && !hasFormControlDescendant(cur, byId)) {
        pushChunk(n);
      }
      return;
    }
    if (!cur.ignored && n && (r === "StaticText" || r === "heading" || r === "link")) {
      pushChunk(n);
      return;
    }
    for (const cid of cur.childIds ?? []) {
      const child = byId.get(cid);
      if (child) collect(child);
    }
  };
  collect(container);
  // 편집기가 없는 항목에서 12/280은 문서 번호일 수도 있다.
  const text = (hasEditor ? chunks.filter(chunk => !/^\d+\s*\/\s*\d+$/.test(chunk)) : chunks).join(" · ");
  return full ? text : text.slice(0, 80);
}

function isAxRow(role: string): boolean {
  return role === "row" || role === "listitem" || role === "LayoutTableRow";
}

// 시각과 단위/라벨이 붙은 수량만 비교에서 빼고, 주문 번호 같은 숫자는 보존한다.
function rowIdentity(summary: string): string {
  return summary
    .replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/g, "<time>")
    .replace(/((?:수량|개수|\bqty|\bquantity|\bcount)\s*[:=]?\s*)\d+|\d+\s*(?=개|건|명|개입|\bitems?\b|\bpcs\b)/gi, "$1<count>");
}

function indexAxNodes(nodes: readonly AxNode[]): Map<string, AxNode> {
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  for (const node of nodes) {
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child && !child.parentId) child.parentId = node.nodeId;
    }
  }
  return byId;
}

/** 큰 영역이나 여러 조작이 섞인 폼을 한 항목으로 추측하지 않는다. */
function uniqueItemButton(container: AxNode, byId: ReadonlyMap<string, AxNode>, name: string): AxNode | undefined {
  const pending = [container];
  let button: AxNode | undefined;
  for (let i = 0; i < pending.length; i++) {
    const node = pending[i]!;
    const role = node.role?.value ?? "";
    if (node !== container && isAxRow(role)) return;
    if (isAxEditor(node) || isAxIndicator(role)) continue;
    if (ROW_FORM_CONTROL_ROLES.has(role)) {
      if (role !== "button") return;
      if (!node.ignored && (node.name?.value ?? "").trim() === name) {
        if (button) return;
        button = node;
      }
      continue;
    }
    if (pending.length + (node.childIds?.length ?? 0) > 64) return;
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) pending.push(child);
    }
  }
  return button;
}

function closestAxRow(target: AxNode, byId: ReadonlyMap<string, AxNode>): AxNode | undefined {
  let id = target.parentId;
  const visited = new Set([target.nodeId]);
  while (id && !visited.has(id)) {
    visited.add(id);
    const parent = byId.get(id);
    if (!parent || parent.role?.value === "RootWebArea") break;
    if (isAxRow(parent.role?.value ?? "")) return parent;
    id = parent.parentId;
  }
  return undefined;
}

function buttonItem(target: AxNode, byId: ReadonlyMap<string, AxNode>) {
  const name = (target.name?.value ?? "").trim();
  // 실제 행이 있으면 그 안쪽 버튼 래퍼의 문구로 행 전체를 대신하지 않는다.
  const row = closestAxRow(target, byId);
  let parentId = row?.nodeId ?? target.parentId;
  let item: { summary: string; containerId?: number } | undefined;
  // 안쪽 래퍼에 "Actions"처럼 고정된 설명만 있을 수 있다. 같은 이름의 버튼이
  // 하나인 작은 블록을 따라 올라가되, 다른 항목이나 페이지 전체로 넓히지 않는다.
  for (let depth = 0; parentId && depth < 8; depth++) {
    const parent = byId.get(parentId);
    if (!parent) break;
    const role = parent.role?.value ?? "";
    if (role === "RootWebArea" || INTERACTIVE_ROLES.has(role)) break;
    if (row || role === "generic" || role === "group" || role === "article" || role === "none") {
      const outer = parent.parentId ? byId.get(parent.parentId) : undefined;
      // 문서의 body까지 넓혀 페이지 제목이나 다른 영역의 상태를 항목에 섞지 않는다.
      if (item && outer?.ignored && outer.parentId && byId.get(outer.parentId)?.role?.value === "RootWebArea") break;
      if (uniqueItemButton(parent, byId, name) !== target) break;
      const summary = computeAxRowSummary(parent, byId, true);
      if (summary && summary !== item?.summary) {
        // 표시용 80자 요약이 같아도 그 뒤의 식별자가 다를 수 있다. 잘린 값으로는 다시 연결하지 않는다.
        item = { summary: summary.slice(0, 1024), containerId: summary.length <= 1024 ? parent.backendDOMNodeId : undefined };
      }
      if (row || role === "article") break;
    }
    parentId = parent.parentId;
  }
  return item;
}

// 수량이나 시각을 빼면 구별할 수 없는 동명 항목에서는 그 값까지 비교한다.
function indexButtonItems(byId: ReadonlyMap<string, AxNode>, onlyName?: string) {
  type Item = NonNullable<ReturnType<typeof buttonItem>> & { ambiguous?: boolean };
  const items = new Map<AxNode, Item>();
  const seen = new Map<string, Item>();
  for (const node of byId.values()) {
    if (node.ignored || node.role?.value !== "button") continue;
    const name = node.name?.value?.trim() ?? "";
    if (onlyName !== undefined && name !== onlyName) continue;
    const item: Item | undefined = buttonItem(node, byId);
    if (!item) continue;
    items.set(node, item);
    const key = JSON.stringify([name, rowIdentity(item.summary)]);
    const previous = seen.get(key);
    if (previous) {
      previous.ambiguous = true;
      item.ambiguous = true;
    } else seen.set(key, item);
  }
  return items;
}

function findAxRowSummaryForBackendNode(nodes: readonly AxNode[], backendNodeId: number) {
  const target = nodes.find(node => node.backendDOMNodeId === backendNodeId);
  if (!target) return { found: false, rowSummary: "" };
  const byId = indexAxNodes(nodes);
  const buttonName = target.name?.value?.trim() ?? "";
  const item = target.role?.value === "button" ? indexButtonItems(byId, buttonName).get(target) : undefined;
  if (item) return { found: true, rowSummary: item.summary, buttonName, containerId: item.containerId, ambiguous: item.ambiguous };
  const row = closestAxRow(target, byId);
  return { found: true, rowSummary: row ? computeAxRowSummary(row, byId) : "" };
}

function normalizeObservationLine(line: string): string {
  return line.replace(/ \[ref_[^\]]+\]/g, " [ref]");
}

function stripObservationRef(line: string): string {
  return line.replace(/ \[ref_[^\]]+\]/g, "");
}

function deltaMatchKey(entry: BrowserObservationLine): string {
  return entry.backendNodeId !== null ? `${entry.backendNodeId}\0${entry.normalized}` : entry.normalized;
}

function computeObservationDelta(
  prevLines: readonly BrowserObservationLine[],
  currLines: readonly BrowserObservationLine[],
): { added: BrowserObservationLine[]; removed: BrowserObservationLine[]; unchanged: number } {
  let prefix = 0;
  const minLen = Math.min(prevLines.length, currLines.length);
  while (prefix < minLen && deltaMatchKey(prevLines[prefix]!) === deltaMatchKey(currLines[prefix]!)) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix
    && deltaMatchKey(prevLines[prevLines.length - 1 - suffix]!) === deltaMatchKey(currLines[currLines.length - 1 - suffix]!)
  ) {
    suffix += 1;
  }
  const prevMid = prevLines.slice(prefix, prevLines.length - suffix);
  const currMid = currLines.slice(prefix, currLines.length - suffix);
  let unchanged = prefix + suffix;
  const added: BrowserObservationLine[] = [];
  const removed: BrowserObservationLine[] = [];
  if (prevMid.length === 0) {
    added.push(...currMid);
    return { added, removed, unchanged };
  }
  if (currMid.length === 0) {
    removed.push(...prevMid);
    return { added, removed, unchanged };
  }
  const prevCounts = new Map<string, number>();
  for (const entry of prevMid) {
    const key = deltaMatchKey(entry);
    prevCounts.set(key, (prevCounts.get(key) ?? 0) + 1);
  }
  const matchedCounts = new Map<string, number>();
  for (const entry of currMid) {
    const key = deltaMatchKey(entry);
    const avail = prevCounts.get(key) ?? 0;
    if (avail > 0) {
      prevCounts.set(key, avail - 1);
      matchedCounts.set(key, (matchedCounts.get(key) ?? 0) + 1);
      unchanged += 1;
    } else {
      added.push(entry);
    }
  }
  for (const entry of prevMid) {
    const key = deltaMatchKey(entry);
    const matched = matchedCounts.get(key) ?? 0;
    if (matched > 0) {
      matchedCounts.set(key, matched - 1);
    } else {
      removed.push(entry);
    }
  }
  return { added, removed, unchanged };
}

/**
 * 이 뷰는 사람이 쓰는 브라우저다. 셸의 Chromium 이 보고한 버전 그대로의 일반 Chrome 브랜드 메타데이터를 만든다 — 버전을
 * 꾸미지는 않는다.
 */
async function browserIdentity(client: CdpClient): Promise<{ userAgent: string; metadata: Record<string, unknown> } | null> {
  const version = await client.send<{ userAgent: string; product: string }>("Browser.getVersion");
  const userAgent = version.userAgent.replace("HeadlessChrome/", "Chrome/");
  const full = /Chrome\/(\d+(?:\.\d+){0,3})/.exec(userAgent)?.[1] ?? version.product.replace(/^.*\//, "");
  const major = full.split(".")[0] ?? full;
  const platform = process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux";
  const brands = [{ brand: "Google Chrome", version: major }, { brand: "Chromium", version: major }, { brand: "Not:A-Brand", version: "99" }];
  const metadata = { brands, fullVersionList: [{ brand: "Google Chrome", version: full }, { brand: "Chromium", version: full }, { brand: "Not:A-Brand", version: "99.0.0.0" }], fullVersion: full, platform, platformVersion: platform === "macOS" ? "14.0.0" : platform === "Windows" ? "15.0.0" : "6.0.0", architecture: process.arch.startsWith("arm") ? "arm" : "x86", model: "", mobile: false, bitness: "64", wow64: false };
  return { userAgent, metadata };
}


type CdpRemoteObject<T = unknown> = {
  value?: T;
  unserializableValue?: string;
  description?: string;
  type: string;
  subtype?: string;
  objectId?: string;
};

type CdpExceptionDetails = {
  text?: string;
  stackTrace?: { callFrames?: readonly { url?: string }[] };
  exception?: { value?: unknown; description?: string };
};

type CdpEvalResponse<T = unknown> = {
  result?: CdpRemoteObject<T>;
  exceptionDetails?: CdpExceptionDetails;
};

function cdpExceptionMessage(details: CdpExceptionDetails): string {
  if (details.exception?.description) return details.exception.description;
  if (details.exception && "value" in details.exception && details.exception.value !== undefined) {
    return typeof details.exception.value === "string"
      ? details.exception.value
      : JSON.stringify(details.exception.value);
  }
  return details.text ?? "evaluation failed";
}

function extractCdpRemoteValue<T>(obj: CdpRemoteObject<T> | undefined): T | undefined {
  if (!obj || obj.type === "undefined") return undefined;
  if ("value" in obj) return obj.value;
  return (obj.unserializableValue ?? obj.description) as T | undefined;
}

/**
 * 파싱 단계의 최상위 `return` 오류만 식별한다. 런타임에 `eval("return 1")`이나
 * `throw new SyntaxError("Illegal return statement")`가 던진 오류는 스택 프레임이
 * 있으므로 폴백으로 재실행하지 않는다.
 */
function isParseTimeIllegalReturn(details: CdpExceptionDetails): boolean {
  const desc = details.exception?.description ?? details.text ?? "";
  const lines = desc.split("\n");
  const firstLine = lines[0]?.replace(/^Uncaught\s+/, "") ?? "";
  if (firstLine !== "SyntaxError: Illegal return statement") return false;
  if (details.stackTrace?.callFrames?.length) return false;
  const firstFrameLine = lines[1] ?? "";
  if (firstFrameLine && !firstFrameLine.includes("(node:inspector:")) return false;
  return true;
}

/**
 * CDP `Runtime.evaluate`로 페이지 스크립트를 실행한다.
 * - `replMode: true`로 최상위 `await`(단일 표현식·복수 문장·`for await` 등)와 동기 코드를 모두 실행한다.
 * - `replMode`는 최종 표현식이 Promise나 non-native thenable(예: async IIFE, jQuery Deferred)을 반환할 때
 *   이를 자동으로 await 하지 않으므로, `returnByValue: false`로 받은 객체 핸들을
 *   `Runtime.callFunctionOn("async function() { return this; }", { awaitPromise: true, returnByValue: true })`로
 *   동화·직렬화한다.
 * - 최상위 `return`이 포함된 스크립트는 파싱 단계에서 `Illegal return statement`로 중단되므로
 *   부수 효과 없이 `(async () => {\n...\n})()`로 한 번만 폴백한다.
 */
async function evaluateCdpJavaScript<T = unknown>(
  send: <R = unknown>(method: string, params?: Record<string, unknown>) => Promise<R>,
  expression: string,
): Promise<{ value: T | undefined; error: string | null }> {
  const result = await send<CdpEvalResponse<T>>("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: false,
    replMode: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    if (isParseTimeIllegalReturn(result.exceptionDetails)) {
      const wrapped = await send<CdpEvalResponse<T>>("Runtime.evaluate", {
        expression: `(async () => {\n${expression}\n})()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (wrapped.exceptionDetails) {
        return { value: undefined, error: cdpExceptionMessage(wrapped.exceptionDetails) };
      }
      return { value: extractCdpRemoteValue(wrapped.result), error: null };
    }
    return { value: undefined, error: cdpExceptionMessage(result.exceptionDetails) };
  }
  const obj = result.result;
  if (obj?.objectId) {
    try {
      const byValue = await send<CdpEvalResponse<T>>("Runtime.callFunctionOn", {
        objectId: obj.objectId,
        functionDeclaration: "async function() { return this; }",
        awaitPromise: true,
        returnByValue: true,
      });
      if (byValue.exceptionDetails) {
        return { value: undefined, error: cdpExceptionMessage(byValue.exceptionDetails) };
      }
      return { value: extractCdpRemoteValue(byValue.result), error: null };
    } finally {
      await send("Runtime.releaseObject", { objectId: obj.objectId }).catch(() => undefined);
    }
  }
  return { value: extractCdpRemoteValue(obj), error: null };
}

function clamp(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, Math.round(value))); }
