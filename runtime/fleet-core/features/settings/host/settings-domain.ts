import { readFontSettings, migrateFontSettings, migrateTerminalFont, UI_FONT_SIZE_RANGE, type ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";
import crypto from "node:crypto";
import type { CommodoreSidebarLayout } from "@fleet-console/protocol/features/commodore/shared/contracts/sidebar-layout";
import { sanitizeCommodoreSidebarLayout } from "../../commodore/host/schemas/sidebar-layout.js";
import { isUnifiedSidebarLayout, type UnifiedSidebarLayout } from "@fleet-console/protocol/desktop/console-section";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

import {
  createDurableJsonStore,
  sanitizeAgentOptionsData,
  type AgentOptionsData,
  type CreateDurableJsonStoreDeps,
  type DurableJsonStore,
} from "@fleet-console/infra";

import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import { DEFAULT_EXPERIMENT_SETTINGS, isExperimentEffort, isExperimentModelId, resolveExperimentSettings, type ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { isShortcutBindingsInput, sanitizeShortcutBindings, type ShortcutBindings } from "@fleet-console/protocol/features/settings/shared/shortcuts";
import { COMPANION_APPEARANCE_INVALIDATED_HEADER, DEFAULT_AVATAR_FUZZ, sanitizeAvatarFuzz } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { GlobalSettingsMutationResult, GlobalSettingsState } from "../../../core/host/transport/console-contract-types.js";
import { createConsoleDataPaths, type ConsoleDataPaths } from "../../../core/host/bootstrap/paths.js";

export type ConsoleThemeId = "dark" | "light";

/**
 * 테마 id 정규화 — 읽기 경로(저장값 로드·PUT 본문)가 같은 규칙을 쓴다. 퇴역 다크 팔레트
 * (instrument/maritime/carbon)는 dark로, 퇴역 라이트(whites와 그 전의 daywatch/drydock)는 light로
 * 무손실 이전한다 — 업그레이드 직후 극성이 뒤집히거나 저장이 거부되면 안 된다. 모르는 값은 undefined.
 */
export function normalizeConsoleThemeId(value: unknown): ConsoleThemeId | undefined {
  if (value === "dark" || value === "instrument" || value === "maritime" || value === "carbon") return "dark";
  if (value === "light" || value === "whites" || value === "daywatch" || value === "drydock") return "light";
  return undefined;
}
export type ConsoleUiFontId = "manrope" | "jetbrains-mono" | "source-code-pro";
export type UiFontSettings =
  | { readonly source: "builtin"; readonly id: ConsoleUiFontId; readonly size: number }
  | { readonly source: "system"; readonly familyName: string; readonly size: number };

/** 지휘관 목록 정렬 키 — commander-tab의 SORTS와 같은 집합이다. */
export type CommanderSortKey = "activity" | "progress" | "remaining" | "due" | "created" | "name" | "manual";

export interface CommanderSortPreference {
  readonly key: CommanderSortKey;
  readonly direction: "asc" | "desc";
  /** 사람의 답을 기다리는 줄을 정렬과 상관없이 맨 위에 둔다. */
  readonly answerFirst: boolean;
  readonly grouped: boolean;
}

export interface CommanderFolds {
  readonly fresh: boolean;
  readonly done: boolean;
  readonly settled: boolean;
}

/** 그룹 대화의 가운데 칸 화면 — 그룹채팅이나 원장 분할. */
export type ConversationViewMode = "chat" | "ledger";

export const REMOTE_AUTO_PORT_MIN = 49152;
export const REMOTE_AUTO_PORT_MAX = 65535;
export const REMOTE_AUTO_PORT_ATTEMPTS = 12;

export interface RemotePortSetting {
  readonly mode: "auto" | "custom";
  readonly value: number;
}

export interface RemoteAccessAcknowledgment {
  readonly version: 1;
  readonly listenAddress: string;
  readonly listenPort: number;
  readonly advertisedHost: string;
  readonly advertisedPort: number;
}

export interface ConsoleRemoteAccessSettings {
  readonly enabled: boolean;
  readonly publicEndpointEnabled: boolean;
  readonly listenAddress: string;
  readonly advertisedHost: string;
  readonly listenPort: RemotePortSetting;
  readonly advertisedPort: RemotePortSetting;
  readonly acknowledgment: RemoteAccessAcknowledgment | null;
}

export interface RemoteAccessAdvertisedTuple {
  readonly host: string;
  readonly port: number;
}

export function effectiveRemoteAccessAdvertisedTuple(settings: ConsoleRemoteAccessSettings): RemoteAccessAdvertisedTuple {
  return settings.publicEndpointEnabled
    ? { host: settings.advertisedHost, port: settings.advertisedPort.value }
    : { host: settings.listenAddress, port: settings.listenPort.value };
}

export interface ConsoleGeneralSettings {
  readonly consolePortMode?: "dynamic" | "static";
  readonly consoleStaticPort?: number;
  readonly language?: "auto" | "en" | "ko";
  readonly remoteAccess?: ConsoleRemoteAccessSettings;
  readonly seenFeatureTours?: readonly string[];
  readonly theme?: ConsoleThemeId;
  /**
   * 사이드바에서 Objective 을 더블클릭해야 여는지. 켜면 한 번 클릭은 선택만 하고 목표 같은 문맥만 옮긴다.
   * 부재는 꺼짐(한 번 클릭으로 열기)이다 — 손에 익은 동작을 바꾸는 선호라 켜는 쪽이 사람의 선택이어야 한다.
   */
  readonly sideBarDoubleClickOpen?: boolean;
  /** 가벼운 모션 — 작업 중·사람을 부르는 아바타만 부드럽게 움직이고 나머지 반복 모션은 쉰다. 기본은 꺼짐이며 OS 감속 모션의 정지와는 별개다. */
  readonly lightMotion?: boolean;
  /** @deprecated lightMotion 이전 저장값 — 읽기만 한다(lightMotion 부재 시 이전 규칙의 입력). 새로 쓰지 않는다. */
  readonly reduceMotion?: boolean;
  /** @deprecated lightMotion 이전 저장값 — 읽기만 한다(lightMotion 부재 시 이전 규칙의 입력). 새로 쓰지 않는다. */
  readonly calmAvatars?: boolean;
  /** 3D 플러시 아바타 솜결 강도(0–1.5). 부재는 기본값(1.05)이다. */
  readonly avatarFuzz?: number;
  /**
   * 입력 캡슐의 사령관·지휘관 설정 칩 줄을 펼쳐 둘지. 부재는 접힘(false)이다 — 칩이 기본으로 물러나고,
   * 한 번 펼친 사람만 그 상태를 이어 받는다. 사령관 대화와 목표 그룹 대화가 이 값 하나를 함께 쓴다.
   */
  readonly commodoreComposerChipsExpanded?: boolean;
  /**
   * 지휘관 목록 정렬. 부재는 한 번도 저장된 적 없음이다.
   * localStorage 키(`fleet-console.commanderTab.sort`)는 같은 origin의 첫 그리기용 캐시로만 쓰고,
   * 원천은 이 값이다 — Console 포트가 바뀌면 origin이 바뀌어 캐시가 사라지기 때문이다.
   */
  readonly commanderSort?: CommanderSortPreference;
  /**
   * 시작 전·완료 구역의 접힘. 부재는 한 번도 저장된 적 없음이다.
   * localStorage 키(`fleet-console.commanderTab.folds`)는 같은 origin의 첫 그리기용 캐시로만 쓴다.
   */
  readonly commanderFolds?: CommanderFolds;
  /**
   * 사이드바에서 사령관을 옮겨도 이미 펼친 다른 사령관의 지휘관 목록을 펼친 채로 둔다. 부재는 한 번도 저장된 적 없음(꺼짐)이다.
   * localStorage 키(`fleet-console.commanderTab.keepExpanded`)는 같은 origin의 첫 그리기용 캐시로만 쓴다.
   */
  readonly commanderKeepExpanded?: boolean;
  /** 좌측 사이드바에 시작 전·완료 목표를 보일지. 부재는 기본 켜짐이다. */
  readonly commanderShowSettled?: boolean;
  /**
   * 그룹 대화(지휘관·구성원)의 가운데 칸 화면 — 그룹채팅(`chat`)이냐 원장 분할(`ledger`)이냐. 모든 지휘관에 공통이다.
   * 부재는 한 번도 저장된 적 없음(그룹채팅)이다. Console 포트가 재시작마다 바뀔 수 있어 localStorage 캐시를 두지 않는다.
   */
  readonly conversationView?: ConversationViewMode;
  /** 창이 비포커스일 때만 같은 저프레임 모드를 쓴다. 부재는 기본 켜짐이다. */
  readonly lowerUnfocusedFrameRate?: boolean;
  /** TaskForce 사령관 말풍선 테두리를 이름 색으로 그릴지. 부재는 기본 꺼짐(중립 테두리)이다. */
  readonly taskforceBubbleColor?: boolean;
  readonly uiFont?: UiFontSettings;
  readonly fonts?: ConsoleFontSettings;
  /**
   * 실험 기능과 모델 좌석. 부재는 전부 꺼짐이다 — 켜는 행위가 곧 동의이므로 기본값이 켜짐일 수 없다.
   * 형태와 정제기는 SDK가 소유한다(플러그인 서버·브라우저가 같은 규칙으로 읽는다).
   */
  readonly experiments?: ConsoleExperimentSettings;
  /**
   * 사용자가 바꾼 단축키만 담는다(명령 id → 조합 목록). 부재·빈 객체는 전부 기본값이다.
   * 문법과 정제기는 SDK가 소유한다 — 브라우저의 기록기와 서버의 검증이 같은 규칙을 읽는다.
   */
  readonly shortcuts?: ShortcutBindings;
  /**
   * 보관 Objective 자동 정리 일수. null·부재는 꺼짐이다. 7·30·90만 유효하다.
   */
  readonly archiveRetentionDays?: ArchiveRetentionDays;
}

/** 보관 자동 정리. null 은 꺼짐이고, 그 밖의 값은 저장·응답 모두에서 null 로 읽는다. */
export type ArchiveRetentionDays = 7 | 30 | 90 | null;

export function readArchiveRetentionDays(value: unknown): ArchiveRetentionDays {
  return value === 7 || value === 30 || value === 90 ? value : null;
}

/** 바인드 주소는 IPv4 리터럴이거나 단순 호스트명만 허용한다. */
const REMOTE_BIND_HOST = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9](?:[A-Za-z0-9._-]{0,252}[A-Za-z0-9])?)$/u;

export function sanitizeRemoteAccessSettings(value: unknown): ConsoleRemoteAccessSettings | undefined {
  if (!isRecord(value) || "bindHost" in value) return undefined;
  if (typeof value.enabled !== "boolean") return undefined;
  const listenAddress = value.listenAddress === "" ? "" : isValidRemoteBindHost(value.listenAddress) ? canonicalizeRemoteBindHost(value.listenAddress) : null;
  const advertisedHost = value.advertisedHost === "" ? "" : isValidRemoteAdvertisedHost(value.advertisedHost) ? canonicalizeRemoteBindHost(value.advertisedHost) : null;
  if (listenAddress === null || advertisedHost === null) return undefined;
  const listenPort = sanitizeRemotePortSetting(value.listenPort);
  const advertisedPort = sanitizeRemotePortSetting(value.advertisedPort);
  if (!listenPort || !advertisedPort) return undefined;
  const acknowledgment = sanitizeAcknowledgment(value.acknowledgment);
  const explicitPublicEndpointEnabled = typeof value.publicEndpointEnabled === "boolean" ? value.publicEndpointEnabled : null;
  if (explicitPublicEndpointEnabled === true && value.acknowledgment !== null && !acknowledgment) return undefined;
  const publicEndpointEnabled = explicitPublicEndpointEnabled
    ?? acknowledgmentMatches({ listenAddress, advertisedHost, listenPort, advertisedPort }, acknowledgment);
  if (value.enabled && (listenAddress === "" || (publicEndpointEnabled && (advertisedHost === "" || !acknowledgmentMatches({ listenAddress, advertisedHost, listenPort, advertisedPort }, acknowledgment))))) return undefined;
  return {
    enabled: value.enabled,
    publicEndpointEnabled,
    listenAddress,
    advertisedHost,
    listenPort,
    advertisedPort,
    acknowledgment: publicEndpointEnabled ? acknowledgment : null,
  };
}

/**
 * 원격 리스너는 루프백과 **같은 포트**를 다른 인터페이스에 바인드한다. 그래서 와일드카드는
 * 값으로 성립하지 않는다 — `0.0.0.0:<port>`는 이미 `127.0.0.1:<port>`가 잡고 있어 반드시
 * EADDRINUSE로 끝나고, 사용자는 "다른 프로그램이 쓰고 있다"는 오해를 사는 오류만 받는다.
 */
const UNUSABLE_REMOTE_BIND_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);

/**
 * DNS 이름은 대소문자를 가리지 않지만 `validateHost`는 Host 헤더를 바이트로 비교하고, 브라우저와
 * Chromium은 URL 호스트명을 소문자로 정규화해 보낸다. 저장된 이름에 대문자가 남아 있으면 리스너와
 * 인증서는 멀쩡한데 모든 요청이 403이다 — 조인까지 포함해서. 그래서 경계에서 한 번 접어 둔다.
 */
function canonicalizeRemoteBindHost(value: string): string {
  return value.toLowerCase();
}

export function isValidRemoteBindHost(value: unknown): value is string {
  // 루프백은 원격 바인드가 아니다. 이 자리에 넣으면 원격 세션 규칙이 로컬 표면에 적용된다.
  return typeof value === "string" && REMOTE_BIND_HOST.test(value) && !UNUSABLE_REMOTE_BIND_HOSTS.has(value);
}

/**
 * Objective 브라우저 설정. `defaultProfile` 은 새 Objective 의 브라우저가 처음 열릴 때 쓰는 세션 —
 * `null`(없음)이면 임시 세션, 문자열이면 그 이름의 영속 프로필이다. 공장 기본은 임시다: 에이전트가 모는
 * 브라우저라 로그인이 저절로 남으면 안 되고, 남기기로 한 것은 사람의 선택이어야 한다.
 */
export interface ConsoleBrowserSettings {
  readonly defaultProfile?: string | null;
  readonly suggestionsEnabled?: boolean;
  readonly suggestionsPrompted?: boolean;
}

export interface ConsoleSettingsData {
  readonly version: 1;
  readonly general?: ConsoleGeneralSettings;
  /** 사령관 섹션의 표시 순서. 존재 여부는 사령관 feature가 조회·저장할 때 판단한다. */
  readonly commodoreOrder?: readonly string[];
  readonly commodoreSidebar?: CommodoreSidebarLayout;
  /**
   * 이 컴퓨터를 보는 Desktop의 통합 사이드바. `commodoreSidebar`와 별개이고, 다른 머신의 섹션 파일을 바꾸지 않는다.
   * 문서가 직접 쓰지 않는다. 집 콘솔의 루프백에서 Desktop 메인 프로세스만 쓴다.
   */
  readonly unifiedSidebar?: UnifiedSidebarLayout;
  readonly browser?: ConsoleBrowserSettings;
  readonly execution?: Record<string, unknown>;
  /**
   * Agent 실행 옵션. 형태와 정규화는 foundation의 공용 실행 정책이 소유하고, 이 파일은
   * 자리만 제공한다 — 같은 설정 화면이 고르는 값이 두 축으로 갈리지 않도록 여기 함께 산다.
   */
  readonly agent?: AgentOptionsData;
  readonly quota?: Record<string, unknown>;
}

export interface CreateConsoleSettingsStoreDeps {
  readonly randomInt?: (min: number, max: number) => number;
  readonly readFile?: (file: string) => string;
  readonly paths?: ConsoleDataPaths;
  readonly createStore?: (deps: CreateDurableJsonStoreDeps<ConsoleSettingsData>) => DurableJsonStore<ConsoleSettingsData>;
  readonly now?: () => number;
}

const DEFAULT_UI_FONT_SETTINGS: UiFontSettings = { source: "builtin", id: "manrope", size: 14 };

const SETTINGS_VERSION = 1;
const SETTINGS_LOCK_DIR_NAME = "settings.lock";
const SETTINGS_LOCK_OWNER_FILE_NAME = "owner.json";
const SETTINGS_TEMP_PREFIX = ".settings.";
const MIN_CONSOLE_STATIC_PORT = 1024;
const MAX_CONSOLE_STATIC_PORT = 65535;
const MAX_SEEN_FEATURE_TOURS = 64;
const MAX_FEATURE_TOUR_KEY_LENGTH = 64;

export function createConsoleSettingsStore(deps: CreateConsoleSettingsStoreDeps = {}): DurableJsonStore<ConsoleSettingsData> & { readSnapshot(): ConsoleSettingsData } {
  const paths = deps.paths ?? createConsoleDataPaths();
  const createStore = deps.createStore ?? createDurableJsonStore;
  const randomInt = deps.randomInt ?? crypto.randomInt;
  const readFile = deps.readFile ?? ((file: string) => fs.readFileSync(file, "utf8"));
  const base = createStore({
    filePath: paths.settingsFile,
    lockDir: path.join(paths.dir, SETTINGS_LOCK_DIR_NAME),
    lockOwnerFileName: SETTINGS_LOCK_OWNER_FILE_NAME,
    now: deps.now,
    sanitize: sanitizeConsoleSettingsData,
    sensitivity: "sensitive",
    tempCleanupPrefix: SETTINGS_TEMP_PREFIX,
  });
  let initialized = false;
  function initialize(): ConsoleSettingsData {
    if (initialized) return base.load();
    initialized = true;
    const current = base.load();
    const raw = readRawSettings(paths.settingsFile, readFile);
    const legacy = readLegacyRemoteAccess(raw, paths.dir, readFile, randomInt);
    const remoteAccess = current.general?.remoteAccess ?? legacy ?? createDefaultRemoteAccess(randomInt);
    const next = { ...current, general: { ...current.general, remoteAccess } };
    if (!current.general?.remoteAccess || legacy || currentRemoteAccessNeedsMigration(raw) || (isRecord(raw) && "plugins" in raw)) base.save(next);
    return next;
  }
  return {
    path: base.path,
    // runtime lock 전의 포트·백엔드 선택은 기본값 확정이나 마이그레이션을 저장하지 않는다.
    readSnapshot: () => base.load(),
    load: initialize,
    save(data) { initialized = true; base.save(data); },
    update(mutate) {
      // 감싼 저장소도 skip 판정을 그대로 전달한다 — 여기서 삼키면 "쓸 것이 없다"가 쓰기가 된다.
      const next = mutate(initialize());
      if (next !== undefined) base.save(next);
      return base.load();
    },
  };
}

export function sanitizeConsoleSettingsData(value: unknown): ConsoleSettingsData {
  if (!isRecord(value)) return emptyConsoleSettingsData();
  if (value.version !== SETTINGS_VERSION) return emptyConsoleSettingsData();
  const general = readConsoleGeneralSettings(value.general);
  // 각 문서의 바로 앞 키에서만 승계한다. 현재 최상위 문서가 있으면 항상 우선한다.
  const previous = isRecord(value.plugins) ? value.plugins : {};
  const document = (key: "execution" | "quota", oldKey: string = key): Record<string, unknown> | undefined =>
    isRecord(value[key]) ? value[key] : isRecord(previous[oldKey]) ? previous[oldKey] : undefined;
  const execution = document("execution", "terminal");
  const quota = document("quota");
  const agent = sanitizeAgentOptionsData(value.agent).data;
  const browser = sanitizeConsoleBrowserSettings(value.browser);
  const commodoreOrder = Array.isArray(value.commodoreOrder) ? value.commodoreOrder.filter((id): id is string => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) : [];
  return {
    version: SETTINGS_VERSION,
    general: general ?? {},
    ...(quota ? { quota } : {}),
    ...(execution ? { execution } : {}),
    ...(Object.keys(agent).length > 0 ? { agent } : {}),
    ...(browser ? { browser } : {}),
    ...(commodoreOrder.length ? { commodoreOrder } : {}),
    ...(value.commodoreSidebar ? { commodoreSidebar: sanitizeCommodoreSidebarLayout(value.commodoreSidebar) } : {}),
    ...(isUnifiedSidebarLayout(value.unifiedSidebar) ? { unifiedSidebar: value.unifiedSidebar } : {}),
  };
}

/** 프로필 id 는 짧은 slug 다 — 셸이 그 이름으로 디렉터리를 만드므로 경로 문자를 받지 않는다. */
const BROWSER_PROFILE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function sanitizeConsoleBrowserSettings(value: unknown): ConsoleBrowserSettings | undefined {
  if (!isRecord(value)) return undefined;
  return {
    ...(typeof value.defaultProfile === "string" && BROWSER_PROFILE_ID.test(value.defaultProfile) ? { defaultProfile: value.defaultProfile } : {}),
    ...(typeof value.suggestionsEnabled === "boolean" ? { suggestionsEnabled: value.suggestionsEnabled } : {}),
    ...(typeof value.suggestionsPrompted === "boolean" ? { suggestionsPrompted: value.suggestionsPrompted } : {}),
  };
}

export function emptyConsoleSettingsData(): ConsoleSettingsData {
  return { version: 1, general: {} };
}

function sanitizeUiFontSettings(value: unknown): UiFontSettings | undefined {
  if (isConsoleUiFontId(value)) return { source: "builtin", id: value, size: DEFAULT_UI_FONT_SETTINGS.size };
  if (!isRecord(value) || !isValidUiFontSize(value.size)) return undefined;
  if (value.source === "builtin" && isConsoleUiFontId(value.id)) {
    return { source: "builtin", id: value.id, size: value.size };
  }
  if (value.source === "system" && typeof value.familyName === "string") {
    const familyName = sanitizeSystemFontFamily(value.familyName);
    return familyName ? { source: "system", familyName, size: value.size } : undefined;
  }
  return undefined;
}

export function sanitizeSeenFeatureTours(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.length > MAX_FEATURE_TOUR_KEY_LENGTH) continue;
    seen.add(item);
    if (seen.size === MAX_SEEN_FEATURE_TOURS) break;
  }
  return [...seen];
}

function isUiFontSettings(value: unknown): value is UiFontSettings {
  if (!isRecord(value) || !isValidUiFontSize(value.size)) return false;
  if (value.source === "builtin") return isConsoleUiFontId(value.id);
  return value.source === "system" && typeof value.familyName === "string" && value.familyName.length > 0 && value.familyName === sanitizeSystemFontFamily(value.familyName);
}

function readConsoleGeneralSettings(value: unknown): ConsoleGeneralSettings | null {
  if (!isRecord(value)) return null;
  const consolePortMode = value.consolePortMode === "dynamic" || value.consolePortMode === "static"
    ? value.consolePortMode
    : undefined;
  const consoleStaticPort = isValidConsoleStaticPort(value.consoleStaticPort)
    ? value.consoleStaticPort
    : undefined;
  const language = value.language === "auto" || value.language === "en" || value.language === "ko"
    ? value.language
    : undefined;
  const remoteAccess = sanitizeRemoteAccessSettings(value.remoteAccess);
  const seenFeatureTours = sanitizeSeenFeatureTours(value.seenFeatureTours);
  const theme = normalizeConsoleThemeId(value.theme);
  const uiFont = sanitizeUiFontSettings(value.uiFont);
  const fonts = readFontSettings(value.fonts);
  const sideBarDoubleClickOpen = typeof value.sideBarDoubleClickOpen === "boolean" ? value.sideBarDoubleClickOpen : undefined;
  const lightMotion = typeof value.lightMotion === "boolean" ? value.lightMotion : undefined;
  const reduceMotion = typeof value.reduceMotion === "boolean" ? value.reduceMotion : undefined;
  const calmAvatars = typeof value.calmAvatars === "boolean" ? value.calmAvatars : undefined;
  const avatarFuzz = sanitizeAvatarFuzz(value.avatarFuzz);
  const commodoreComposerChipsExpanded = typeof value.commodoreComposerChipsExpanded === "boolean" ? value.commodoreComposerChipsExpanded : undefined;
  const commanderSort = readCommanderSortPreference(value.commanderSort);
  const commanderFolds = readCommanderFolds(value.commanderFolds);
  const commanderKeepExpanded = typeof value.commanderKeepExpanded === "boolean" ? value.commanderKeepExpanded : undefined;
  const commanderShowSettled = typeof value.commanderShowSettled === "boolean" ? value.commanderShowSettled : undefined;
  const conversationView = readConversationViewMode(value.conversationView);
  const lowerUnfocusedFrameRate = typeof value.lowerUnfocusedFrameRate === "boolean" ? value.lowerUnfocusedFrameRate : undefined;
  const taskforceBubbleColor = typeof value.taskforceBubbleColor === "boolean" ? value.taskforceBubbleColor : undefined;
  const experiments = value.experiments !== undefined ? resolveExperimentSettings(value.experiments) : undefined;
  const shortcuts = sanitizeShortcutBindings(value.shortcuts);
  const archiveRetentionDays = value.archiveRetentionDays === 7 || value.archiveRetentionDays === 30 || value.archiveRetentionDays === 90 || value.archiveRetentionDays === null
    ? value.archiveRetentionDays
    : undefined;
  return {
    ...(consolePortMode !== undefined ? { consolePortMode } : {}),
    ...(consoleStaticPort !== undefined ? { consoleStaticPort } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(remoteAccess !== undefined ? { remoteAccess } : {}),
    ...(seenFeatureTours !== undefined ? { seenFeatureTours } : {}),
    ...(theme !== undefined ? { theme } : {}),
    ...(sideBarDoubleClickOpen !== undefined ? { sideBarDoubleClickOpen } : {}),
    ...(lightMotion !== undefined ? { lightMotion } : {}),
    ...(reduceMotion !== undefined ? { reduceMotion } : {}),
    ...(calmAvatars !== undefined ? { calmAvatars } : {}),
    ...(avatarFuzz !== undefined ? { avatarFuzz } : {}),
    ...(commodoreComposerChipsExpanded !== undefined ? { commodoreComposerChipsExpanded } : {}),
    ...(commanderSort !== undefined ? { commanderSort } : {}),
    ...(commanderFolds !== undefined ? { commanderFolds } : {}),
    ...(commanderKeepExpanded !== undefined ? { commanderKeepExpanded } : {}),
    ...(commanderShowSettled !== undefined ? { commanderShowSettled } : {}),
    ...(conversationView !== undefined ? { conversationView } : {}),
    ...(lowerUnfocusedFrameRate !== undefined ? { lowerUnfocusedFrameRate } : {}),
    ...(taskforceBubbleColor !== undefined ? { taskforceBubbleColor } : {}),
    ...(uiFont !== undefined ? { uiFont } : {}),
    ...(fonts ? { fonts } : {}),
    ...(experiments !== undefined ? { experiments } : {}),
    ...(shortcuts !== undefined ? { shortcuts } : {}),
    ...(archiveRetentionDays !== undefined ? { archiveRetentionDays } : {}),
  };
}

const COMMANDER_SORT_KEYS: readonly string[] = ["activity", "progress", "remaining", "due", "created", "name", "manual"];

/** 정렬·접힘 읽기와 PUT 검증이 같은 규칙을 쓴다. 형태가 틀리면 undefined(키 없음과 같다)이다. */
function readCommanderSortPreference(value: unknown): CommanderSortPreference | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.key !== "string" || !COMMANDER_SORT_KEYS.includes(value.key)) return undefined;
  if (value.direction !== "asc" && value.direction !== "desc") return undefined;
  if (typeof value.answerFirst !== "boolean" || typeof value.grouped !== "boolean") return undefined;
  return { key: value.key as CommanderSortKey, direction: value.direction, answerFirst: value.answerFirst, grouped: value.grouped };
}

function readConversationViewMode(value: unknown): ConversationViewMode | undefined {
  return value === "chat" || value === "ledger" ? value : undefined;
}

function readCommanderFolds(value: unknown): CommanderFolds | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.fresh !== "boolean" || typeof value.done !== "boolean" || typeof value.settled !== "boolean") return undefined;
  return { fresh: value.fresh, done: value.done, settled: value.settled };
}

/**
 * 공표 이름은 바인드하지 않지만, 루프백·와일드카드는 여기서도 값이 아니다 — 그 이름을 실은 링크를
 * 받은 기기는 자기 자신에게 향한다. 바인드와 같은 집합을 쓰지 않으면 정상 접속이 불가능한 설정을
 * 저장할 수 있고, 그때 실제 소켓은 다른 이름으로 여전히 열려 있어 상태가 어긋난다.
 */
function isValidRemoteAdvertisedHost(value: unknown): value is string {
  return isValidRemoteBindHost(value);
}

function sanitizeRemotePortSetting(value: unknown): RemotePortSetting | null {
  if (!isRecord(value) || (value.mode !== "auto" && value.mode !== "custom") || !isBindablePort(value.value)) return null;
  if (value.mode === "auto" && (value.value < REMOTE_AUTO_PORT_MIN || value.value > REMOTE_AUTO_PORT_MAX)) return null;
  return { mode: value.mode, value: value.value };
}

function sanitizeAcknowledgment(value: unknown): RemoteAccessAcknowledgment | null {
  if (value === null) return null;
  if (!isRecord(value) || value.version !== 1 || !isValidRemoteBindHost(value.listenAddress)
    || !isValidRemoteAdvertisedHost(value.advertisedHost) || !isBindablePort(value.listenPort) || !isBindablePort(value.advertisedPort)) return null;
  return { version: 1, listenAddress: canonicalizeRemoteBindHost(value.listenAddress), listenPort: value.listenPort, advertisedHost: canonicalizeRemoteBindHost(value.advertisedHost), advertisedPort: value.advertisedPort };
}

export function acknowledgmentMatches(settings: Pick<ConsoleRemoteAccessSettings, "listenAddress" | "listenPort" | "advertisedHost" | "advertisedPort">, acknowledgment: RemoteAccessAcknowledgment | null): boolean {
  return acknowledgment !== null && acknowledgment.version === 1
    && acknowledgment.listenAddress === settings.listenAddress && acknowledgment.listenPort === settings.listenPort.value
    && acknowledgment.advertisedHost === settings.advertisedHost && acknowledgment.advertisedPort === settings.advertisedPort.value;
}

function createDefaultRemoteAccess(randomInt: (min: number, max: number) => number): ConsoleRemoteAccessSettings {
  return { enabled: false, publicEndpointEnabled: false, listenAddress: "", advertisedHost: "", listenPort: { mode: "auto", value: randomAutoPort(randomInt) }, advertisedPort: { mode: "auto", value: randomAutoPort(randomInt) }, acknowledgment: null };
}

function randomAutoPort(randomInt: (min: number, max: number) => number): number {
  return randomInt(REMOTE_AUTO_PORT_MIN, REMOTE_AUTO_PORT_MAX + 1);
}

function isBindablePort(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 65_535;
}

function readRawSettings(file: string, readFile: (file: string) => string): unknown {
  try { return JSON.parse(readFile(file)); } catch { return null; }
}

function currentRemoteAccessNeedsMigration(raw: unknown): boolean {
  return isRecord(raw) && raw.version === 1 && isRecord(raw.general) && isRecord(raw.general.remoteAccess)
    && !("bindHost" in raw.general.remoteAccess) && typeof raw.general.remoteAccess.publicEndpointEnabled !== "boolean";
}

function readLegacyRemoteAccess(raw: unknown, consoleDir: string, readFile: (file: string) => string, randomInt: (min: number, max: number) => number): ConsoleRemoteAccessSettings | null {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.general) || !isRecord(raw.general.remoteAccess)) return null;
  const legacy = raw.general.remoteAccess;
  if (!isValidRemoteBindHost(legacy.bindHost)) return null;
  const host = canonicalizeRemoteBindHost(legacy.bindHost);
  let port: number | null = null;
  try {
    const endpoint = JSON.parse(readFile(path.join(consoleDir, "remote", "listener.json"))) as unknown;
    if (isRecord(endpoint) && endpoint.version === 1 && isBindablePort(endpoint.port)) port = endpoint.port;
  } catch {}
  const listenPort: RemotePortSetting = port === null ? { mode: "auto", value: randomAutoPort(randomInt) } : { mode: "custom", value: port };
  const advertisedPort: RemotePortSetting = port === null ? { mode: "auto", value: randomAutoPort(randomInt) } : { mode: "custom", value: port };
  return { enabled: legacy.enabled === true, publicEndpointEnabled: false, listenAddress: host, advertisedHost: host, listenPort, advertisedPort, acknowledgment: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidConsoleStaticPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_CONSOLE_STATIC_PORT && value <= MAX_CONSOLE_STATIC_PORT;
}

function isConsoleUiFontId(value: unknown): value is ConsoleUiFontId {
  return value === "manrope" || value === "jetbrains-mono" || value === "source-code-pro";
}

function isValidUiFontSize(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= UI_FONT_SIZE_RANGE.min && value <= UI_FONT_SIZE_RANGE.max;
}

function sanitizeSystemFontFamily(value: string): string {
  return value.replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, 128);
}

export interface RemoteAccessSettingsChange {
  readonly previous: ConsoleRemoteAccessSettings;
  readonly next: ConsoleRemoteAccessSettings;
}

interface GlobalSettingsRouteDeps {
  readonly consoleSettingsStore: DurableJsonStore<ConsoleSettingsData>;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  /**
   * 원격 리스너 자신의 설정은 소유자 것이다. 신원 회전과 기기 해제가 루프백 전용인데 여기가
   * 열려 있으면, 공표 튜플을 바꾸는 것만으로 같은 결과(전 기기 페어링 해제)에 도달한다.
   */
  readonly isRemoteAccessOwner?: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly computerUseAvailability?: () => Promise<"unchecked" | "available" | "missing" | "unsupported">;
  readonly onThemeChanged?: (theme: ConsoleThemeId) => void;
  /**
   * 저장 직후 살아 있는 리스너를 설정에 맞춘다 — 켜자마자 링크를 만들 수 있어야 한다.
   * 전환이 끝나기 전에 응답하면 저장 직후의 상태 조회가 항상 "꺼짐"을 읽는다.
   */
  readonly onRemoteAccessChanged?: (change: RemoteAccessSettingsChange) => void | Promise<void>;
  /** 실험 설정이 저장된 직후 — 상주 작업이 옵트인 전환을 요청 없이도 따라가게 한다. */
  readonly onExperimentsChanged?: (next: ConsoleExperimentSettings) => void | Promise<void>;
}

interface GlobalSettingsRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly pathname: string;
}

interface GlobalSettingsBody {
  readonly consolePortMode?: unknown;
  readonly consoleStaticPort?: unknown;
  readonly language?: unknown;
  readonly remoteAccess?: unknown;
  readonly seenFeatureTours?: unknown;
  readonly theme?: unknown;
  readonly sideBarDoubleClickOpen?: unknown;
  readonly lightMotion?: unknown;
  readonly avatarFuzz?: unknown;
  readonly commodoreComposerChipsExpanded?: unknown;
  readonly commanderSort?: unknown;
  readonly commanderFolds?: unknown;
  readonly commanderKeepExpanded?: unknown;
  readonly commanderShowSettled?: unknown;
  readonly conversationView?: unknown;
  readonly lowerUnfocusedFrameRate?: unknown;
  readonly taskforceBubbleColor?: unknown;
  readonly uiFont?: unknown;
  readonly fonts?: unknown;
  readonly experiments?: unknown;
  readonly shortcuts?: unknown;
  readonly archiveRetentionDays?: unknown;
}

const GLOBAL_SETTINGS_MIN_STATIC_PORT = 1024;
const GLOBAL_SETTINGS_MAX_STATIC_PORT = 65535;

export const GLOBAL_SETTINGS_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "POST", path: "/api/v1/settings/fonts/migration", summary: "Migrate legacy Console fonts once, preserving stored selections.",
    category: "Settings", gate: "origin-write", transport: "http",
  },
  {
    method: "GET",
    path: "/api/v1/settings/global",
    summary: "Get the global console settings status.",
    category: "Settings",
    gate: "loopback",
    transport: "http",
  },
  {
    method: "PUT",
    path: "/api/v1/settings/global",
    summary: "Save the global console settings.",
    category: "Settings",
    gate: "origin-write",
    transport: "http",
  },
];

export function createGlobalSettingsRouter(deps: GlobalSettingsRouteDeps): (context: GlobalSettingsRouteContext) => Promise<boolean> {
  return async function handleGlobalSettingsRoute(context: GlobalSettingsRouteContext): Promise<boolean> {
    const { req, res, pathname } = context;
    if (pathname === "/api/v1/settings/fonts/migration" && req.method === "POST") {
      if (!deps.isAuthorized(req)) { deps.writeJson(res, 401, { error: "unauthorized" }); return true; }
      if (!isGlobalSettingsJsonRequest(req)) { deps.writeJson(res, 415, { error: "unsupported_media_type" }); return true; }
      const body = await deps.readJsonBody<{ terminal?: unknown }>(req);
      if (!isRecord(body) || (body.terminal !== null && body.terminal !== undefined && !migrateTerminalFont(body.terminal))) {
        deps.writeJson(res, 400, { error: "invalid_font_migration" }); return true;
      }
      deps.consoleSettingsStore.update((current) => {
        if (current.general?.fonts) return undefined;
        // 서버가 항상 먼저다. 브라우저 옛 값은 서버에 터미널 선택이 없을 때만 초기값이 된다.
        const serverFont = current.execution?.font;
        const fonts = migrateFontSettings(current.general?.uiFont, migrateTerminalFont(serverFont) ? serverFont : body.terminal);
        return { ...current, general: { ...current.general, fonts } };
      });
      deps.onThemeChanged?.(deps.consoleSettingsStore.load().general?.theme ?? "dark");
      deps.writeJson(res, 200, { migrated: true });
      return true;
    }
    if (pathname === "/api/v1/settings/global") {
      if (req.method === "GET") {
        deps.writeJson(res, 200, withRemoteAccessVisibility(buildGlobalSettingsState(deps.consoleSettingsStore), req, deps));
        return true;
      }
      if (req.method === "PUT") {
        await mutateGlobalSettings(req, res, deps);
        return true;
      }
      deps.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    return false;
  };
}

function buildGlobalSettingsState(store: DurableJsonStore<ConsoleSettingsData>): GlobalSettingsState {
  return toGlobalSettingsState(store.load());
}

async function mutateGlobalSettings(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: GlobalSettingsRouteDeps,
): Promise<void> {
  if (!deps.isAuthorized(req)) {
    deps.writeJson(res, 401, { error: "unauthorized" });
    return;
  }
  if (!isGlobalSettingsJsonRequest(req)) {
    deps.writeJson(res, 415, { error: "unsupported_media_type" });
    return;
  }
  const body = await deps.readJsonBody<GlobalSettingsBody>(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    deps.writeJson(res, 400, { error: "invalid_json" });
    return;
  }
  if (body.consolePortMode !== undefined && body.consolePortMode !== "dynamic" && body.consolePortMode !== "static") {
    deps.writeJson(res, 400, { error: "invalid_console_port_mode" });
    return;
  }
  if (body.consoleStaticPort !== undefined && body.consoleStaticPort !== null && !isValidGlobalStaticPortInput(body.consoleStaticPort)) {
    deps.writeJson(res, 400, { error: "invalid_console_static_port" });
    return;
  }
  if (body.language !== undefined && body.language !== "auto" && body.language !== "en" && body.language !== "ko") {
    deps.writeJson(res, 400, { error: "invalid_language" });
    return;
  }
  if (body.remoteAccess !== undefined && deps.isRemoteAccessOwner !== undefined && !deps.isRemoteAccessOwner(req)) {
    deps.writeJson(res, 401, { error: "unauthorized" });
    return;
  }
  // 읽기가 쓰기보다 느슨하면 GET 정규형을 그대로 PUT으로 돌려보낼 때 섹션 저장이 통째로 잠긴다.
  if (body.remoteAccess !== undefined && !isValidRemoteAccessInput(body.remoteAccess)) {
    deps.writeJson(res, 400, { error: "invalid_remote_access" });
    return;
  }
  if (body.seenFeatureTours !== undefined && !isSeenFeatureToursInput(body.seenFeatureTours)) {
    deps.writeJson(res, 400, { error: "invalid_seen_feature_tours" });
    return;
  }
  // 퇴역 테마 id를 보내는 낡은 화면도 거부하지 않고 정규화한다.
  if (body.theme !== undefined && normalizeConsoleThemeId(body.theme) === undefined) {
    deps.writeJson(res, 400, { error: "invalid_theme" });
    return;
  }
  if (body.sideBarDoubleClickOpen !== undefined && typeof body.sideBarDoubleClickOpen !== "boolean") {
    deps.writeJson(res, 400, { error: "invalid_side_bar_double_click_open" });
    return;
  }
  if (body.lightMotion !== undefined && typeof body.lightMotion !== "boolean") {
    deps.writeJson(res, 400, { error: "invalid_light_motion" });
    return;
  }
  const avatarFuzz = body.avatarFuzz === undefined ? undefined : sanitizeAvatarFuzz(body.avatarFuzz);
  if (body.avatarFuzz !== undefined && avatarFuzz === undefined) {
    deps.writeJson(res, 400, { error: "invalid_avatar_fuzz" });
    return;
  }
  if (body.commodoreComposerChipsExpanded !== undefined && typeof body.commodoreComposerChipsExpanded !== "boolean") {
    deps.writeJson(res, 400, { error: "invalid_commodore_composer_chips_expanded" });
    return;
  }
  // 정렬·접힘도 잘못된 값을 조용히 기본값으로 접지 않는다 — 형태가 틀리면 400이다.
  const commanderSort = body.commanderSort === undefined ? undefined : readCommanderSortPreference(body.commanderSort);
  if (body.commanderSort !== undefined && commanderSort === undefined) {
    deps.writeJson(res, 400, { error: "invalid_commander_sort" });
    return;
  }
  const commanderFolds = body.commanderFolds === undefined ? undefined : readCommanderFolds(body.commanderFolds);
  if (body.commanderFolds !== undefined && commanderFolds === undefined) {
    deps.writeJson(res, 400, { error: "invalid_commander_folds" });
    return;
  }
  if (body.commanderKeepExpanded !== undefined && typeof body.commanderKeepExpanded !== "boolean") {
    deps.writeJson(res, 400, { error: "invalid_commander_keep_expanded" });
    return;
  }
  if (body.commanderShowSettled !== undefined && typeof body.commanderShowSettled !== "boolean") {
    deps.writeJson(res, 400, { error: "invalid_commander_show_settled" });
    return;
  }
  const conversationView = body.conversationView === undefined ? undefined : readConversationViewMode(body.conversationView);
  if (body.conversationView !== undefined && conversationView === undefined) {
    deps.writeJson(res, 400, { error: "invalid_conversation_view" });
    return;
  }
  if (body.lowerUnfocusedFrameRate !== undefined && typeof body.lowerUnfocusedFrameRate !== "boolean") {
    deps.writeJson(res, 400, { error: "invalid_lower_unfocused_frame_rate" });
    return;
  }
  if (body.taskforceBubbleColor !== undefined && typeof body.taskforceBubbleColor !== "boolean") {
    deps.writeJson(res, 400, { error: "invalid_taskforce_bubble_color" });
    return;
  }
  if (body.fonts !== undefined && !readFontSettings(body.fonts)) {
    deps.writeJson(res, 400, { error: "invalid_fonts" });
    return;
  }
  if (!isUiFontSettingsOrUndefined(body.uiFont)) {
    deps.writeJson(res, 400, { error: "invalid_ui_font" });
    return;
  }
  if (body.experiments !== undefined && !isExperimentSettingsInput(body.experiments)) {
    deps.writeJson(res, 400, { error: "invalid_experiments" });
    return;
  }
  const previousExperiments = readExperimentSettings(deps.consoleSettingsStore);
  const nextExperiments = body.experiments === undefined ? previousExperiments : resolveExperimentSettings({
    ...body.experiments,
    computerUse: body.experiments.computerUse ?? previousExperiments.computerUse,
    // 옛 클라이언트는 이 키를 모른다 — 빠진 요청이 저장된 꺼짐을 기본 켜짐으로 되돌리지 않게 이전 값을 잇는다.
    computerUseRemotePreview: body.experiments.computerUseRemotePreview ?? previousExperiments.computerUseRemotePreview,
    // 목표 보드·태스크포스·더 월드 키를 모르는 옛 클라이언트·플러그인의 저장이 켜 둔 실험을 끄지 않게 이전 값을 잇는다.
    commandBoard: body.experiments.commandBoard ?? previousExperiments.commandBoard,
    taskforce: body.experiments.taskforce ?? previousExperiments.taskforce,
    theWorld: body.experiments.theWorld ?? previousExperiments.theWorld,
  });
  const computerUseChanged = nextExperiments.computerUse !== previousExperiments.computerUse;
  // 원격 미리보기 보내기도 호스트 화면을 원격에 내보낼지의 판단이라 같은 로컬 전용 규칙을 따른다.
  const remotePreviewChanged = nextExperiments.computerUseRemotePreview !== previousExperiments.computerUseRemotePreview;

  if ((computerUseChanged || remotePreviewChanged) && deps.isRemoteAccessOwner?.(req) === false) {
    deps.writeJson(res, 403, { error: "computer_use_local_only" });
    return;
  }
  if (computerUseChanged && nextExperiments.computerUse && deps.computerUseAvailability) {
    const availability = await deps.computerUseAvailability();
    if (availability !== "available") {
      deps.writeJson(res, 409, { error: availability === "unsupported" ? "computer_use_platform_unsupported" : "computer_use_install_required" });
      return;
    }
  }
  if (body.shortcuts !== undefined && !isShortcutBindingsInput(body.shortcuts)) {
    deps.writeJson(res, 400, { error: "invalid_shortcuts" });
    return;
  }
  // 허용 일수·null 외에는 저장하지 않는다. 잘못된 값을 꺼짐으로 접으면 화면이 저장됐다고 믿는다.
  if (body.archiveRetentionDays !== undefined && body.archiveRetentionDays !== null && body.archiveRetentionDays !== 7 && body.archiveRetentionDays !== 30 && body.archiveRetentionDays !== 90) {
    deps.writeJson(res, 400, { error: "invalid_archive_retention_days" });
    return;
  }
  const theme = normalizeConsoleThemeId(body.theme);
  const beforeUpdate = deps.consoleSettingsStore.load();
  const previousRemoteAccess = beforeUpdate.general?.remoteAccess ?? createDefaultRemoteAccess(crypto.randomInt);
  const nextRemoteAccess = body.remoteAccess !== undefined ? normalizeRemoteAccessInput(body.remoteAccess) : previousRemoteAccess;
  let avatarFuzzChanged = false;
  const updated = deps.consoleSettingsStore.update((current) => {
    const previousAvatarFuzz = sanitizeAvatarFuzz(current.general?.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ;
    avatarFuzzChanged = avatarFuzz !== undefined && avatarFuzz !== previousAvatarFuzz;
    return {
      ...current,
      version: 1,
      general: {
        ...current.general,
        ...(body.consolePortMode === "dynamic" || body.consolePortMode === "static" ? { consolePortMode: body.consolePortMode } : {}),
        ...(isValidGlobalStaticPortInput(body.consoleStaticPort) ? { consoleStaticPort: body.consoleStaticPort } : {}),
        ...(body.language === "auto" || body.language === "en" || body.language === "ko" ? { language: body.language } : {}),
        ...(body.remoteAccess !== undefined ? { remoteAccess: nextRemoteAccess } : {}),
        ...(body.seenFeatureTours !== undefined ? { seenFeatureTours: sanitizeSeenFeatureTours(body.seenFeatureTours) ?? [] } : {}),
        ...(theme !== undefined ? { theme } : {}),
        ...(typeof body.sideBarDoubleClickOpen === "boolean" ? { sideBarDoubleClickOpen: body.sideBarDoubleClickOpen } : {}),
        ...(typeof body.lightMotion === "boolean" ? { lightMotion: body.lightMotion } : {}),
        ...(avatarFuzz !== undefined ? { avatarFuzz } : {}),
        ...(typeof body.commodoreComposerChipsExpanded === "boolean" ? { commodoreComposerChipsExpanded: body.commodoreComposerChipsExpanded } : {}),
        ...(commanderSort !== undefined ? { commanderSort } : {}),
        ...(commanderFolds !== undefined ? { commanderFolds } : {}),
        ...(typeof body.commanderKeepExpanded === "boolean" ? { commanderKeepExpanded: body.commanderKeepExpanded } : {}),
        ...(typeof body.commanderShowSettled === "boolean" ? { commanderShowSettled: body.commanderShowSettled } : {}),
        ...(conversationView !== undefined ? { conversationView } : {}),
        ...(typeof body.lowerUnfocusedFrameRate === "boolean" ? { lowerUnfocusedFrameRate: body.lowerUnfocusedFrameRate } : {}),
        ...(typeof body.taskforceBubbleColor === "boolean" ? { taskforceBubbleColor: body.taskforceBubbleColor } : {}),
        // uiFont는 한 릴리스 읽기 전용으로 남긴다. 새 쓰기는 세 축만 바꾼다.
        ...(body.fonts !== undefined ? { fonts: readFontSettings(body.fonts)! } : {}),
        ...(body.experiments !== undefined ? { experiments: nextExperiments } : {}),
        ...(isShortcutBindingsInput(body.shortcuts) ? { shortcuts: body.shortcuts } : {}),
        ...(body.archiveRetentionDays === null || body.archiveRetentionDays === 7 || body.archiveRetentionDays === 30 || body.archiveRetentionDays === 90 ? { archiveRetentionDays: body.archiveRetentionDays } : {}),
      },
    };
  });
  if (theme !== undefined || body.fonts !== undefined) deps.onThemeChanged?.(updated.general?.theme ?? "dark");
  if (body.experiments !== undefined) await deps.onExperimentsChanged?.(updated.general?.experiments ?? DEFAULT_EXPERIMENT_SETTINGS);
  if (body.remoteAccess !== undefined) await deps.onRemoteAccessChanged?.({ previous: previousRemoteAccess, next: nextRemoteAccess });
  /**
   * 응답은 조정이 끝난 뒤의 저장값으로 짓는다. Auto 대체 포트를 고르는 경로는 이 콜백 안에서
   * 설정을 다시 쓰므로, 호출 전 스냅샷을 돌려주면 화면이 낡은 tuple을 기준선으로 삼고 다음 저장에
   * 그 값을 되돌려 쓴다.
   */
  const response: GlobalSettingsMutationResult = { state: withRemoteAccessVisibility(buildGlobalSettingsState(deps.consoleSettingsStore), req, deps) };
  if (avatarFuzzChanged && typeof res.setHeader === "function") {
    res.setHeader(COMPANION_APPEARANCE_INVALIDATED_HEADER, "avatarFuzz");
  }
  deps.writeJson(res, 200, response);
}

function isValidRemoteAccessInput(value: unknown): boolean {
  if (!isRecord(value) || "bindHost" in value || typeof value.enabled !== "boolean" || typeof value.publicEndpointEnabled !== "boolean") return false;
  const validListenAddress = value.listenAddress === "" || isValidRemoteBindHost(value.listenAddress);
  const validAdvertisedHost = value.advertisedHost === "" || isValidRemoteAdvertisedHost(value.advertisedHost);
  if (!validListenAddress || !validAdvertisedHost) return false;
  const listenPort = sanitizeRemotePortSetting(value.listenPort);
  const advertisedPort = sanitizeRemotePortSetting(value.advertisedPort);
  if (!listenPort || !advertisedPort) return false;
  const acknowledgment = sanitizeAcknowledgment(value.acknowledgment);
  if (value.acknowledgment !== null && !acknowledgment) return false;
  if (value.publicEndpointEnabled !== true) return value.acknowledgment === null && (value.enabled !== true || value.listenAddress !== "");
  if (value.enabled !== true) return true;
  return value.listenAddress !== "" && value.advertisedHost !== ""
    && acknowledgmentMatches({ listenAddress: value.listenAddress as string, advertisedHost: value.advertisedHost as string, listenPort, advertisedPort }, acknowledgment);
}

function normalizeRemoteAccessInput(value: unknown): ConsoleRemoteAccessSettings {
  const record = value as Record<string, unknown>;
  const publicEndpointEnabled = record.publicEndpointEnabled === true;
  return {
    enabled: record.enabled === true,
    publicEndpointEnabled,
    listenAddress: record.listenAddress === "" ? "" : canonicalizeRemoteBindHost(record.listenAddress as string),
    advertisedHost: record.advertisedHost === "" ? "" : canonicalizeRemoteBindHost(record.advertisedHost as string),
    listenPort: sanitizeRemotePortSetting(record.listenPort)!,
    advertisedPort: sanitizeRemotePortSetting(record.advertisedPort)!,
    acknowledgment: publicEndpointEnabled ? sanitizeAcknowledgment(record.acknowledgment) : null,
  };
}

/**
 * 원격 세션에는 이 섹션이 아예 없다. 값을 비워 보내면 화면이 거짓을 그리고, 그대로 보내면
 * 손님이 이 기계의 LAN 주소를 읽는다 — 관리 라우트를 루프백에 둔 것과 같은 이유다.
 * 부재가 곧 "여기서는 다루지 않는다"는 뜻이고, 화면은 그때 섹션을 세우지 않는다.
 */
function withRemoteAccessVisibility(state: GlobalSettingsState, req: http.IncomingMessage, deps: GlobalSettingsRouteDeps): GlobalSettingsState {
  if (deps.isRemoteAccessOwner === undefined || deps.isRemoteAccessOwner(req)) return state;
  const { remoteAccess: _hidden, ...rest } = state;
  return rest as GlobalSettingsState;
}

/** 저장된 lightMotion이 우선이다. 없으면 이전 두 옵션(움직임 줄이기·아바타 차분하게) 중 하나라도 켜져 있었을 때 켠다. */
export function resolveLightMotion(general: Pick<ConsoleGeneralSettings, "lightMotion" | "reduceMotion" | "calmAvatars">): boolean {
  return general.lightMotion ?? (general.reduceMotion === true || general.calmAvatars === true);
}

function toGlobalSettingsState(data: ConsoleSettingsData): GlobalSettingsState {
  const general = data.general ?? {};
  return {
    consolePortMode: general.consolePortMode ?? "dynamic",
    consoleStaticPort: general.consoleStaticPort ?? null,
    language: general.language ?? "auto",
    remoteAccess: general.remoteAccess ?? createDefaultRemoteAccess(crypto.randomInt),
    seenFeatureTours: general.seenFeatureTours ?? [],
    theme: general.theme ?? "dark",
    sideBarDoubleClickOpen: general.sideBarDoubleClickOpen ?? false,
    lightMotion: resolveLightMotion(general),
    avatarFuzz: sanitizeAvatarFuzz(general.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ,
    // 키 없음·손상 값은 접힘이다 — 이 선호를 저장한 적 없는 화면은 칩을 물러 두고 시작한다.
    commodoreComposerChipsExpanded: general.commodoreComposerChipsExpanded === true,
    // 키 없음·손상 값은 null이다 — "한 번도 저장된 적 없음"과 명시 저장을 구분한다.
    commanderSort: readCommanderSortPreference(general.commanderSort) ?? null,
    commanderFolds: readCommanderFolds(general.commanderFolds) ?? null,
    // 키 없음·손상 값은 null이다 — 화면은 꺼짐으로 읽는다.
    commanderKeepExpanded: typeof general.commanderKeepExpanded === "boolean" ? general.commanderKeepExpanded : null,
    // 키 없음·손상 값은 null이다 — 화면은 켜짐으로 읽는다.
    commanderShowSettled: typeof general.commanderShowSettled === "boolean" ? general.commanderShowSettled : null,
    // 키 없음·손상 값은 null이다 — 화면은 그룹채팅으로 읽는다.
    conversationView: readConversationViewMode(general.conversationView) ?? null,
    lowerUnfocusedFrameRate: general.lowerUnfocusedFrameRate ?? true,
    taskforceBubbleColor: general.taskforceBubbleColor ?? false,
    uiFont: general.uiFont ?? DEFAULT_UI_FONT_SETTINGS,
    fonts: resolveConsoleFonts(data),
    fontsMigrationPending: !general.fonts,
    experiments: general.experiments ?? DEFAULT_EXPERIMENT_SETTINGS,
    shortcuts: general.shortcuts ?? {},
    // 구저장·손상 값은 꺼짐이다. 응답에서 키를 빼면 클라이언트가 기본 일수를 채울 수 있다.
    archiveRetentionDays: readArchiveRetentionDays(general.archiveRetentionDays),
  };
}

/** 저장된 실험 설정 — 플러그인 호스트 능력이 매 요청마다 읽는다. */
export function readExperimentSettings(store: Pick<DurableJsonStore<ConsoleSettingsData>, "load">): ConsoleExperimentSettings {
  return store.load().general?.experiments ?? DEFAULT_EXPERIMENT_SETTINGS;
}

/**
 * 쓰기는 읽기보다 엄격하다. 정제기는 알 수 없는 값을 기본값으로 접지만, 요청이 잘못된 모델 id를
 * 실어 보냈다면 그것은 400이지 조용한 기본값 대체가 아니다 — 화면이 저장됐다고 믿는 값과 저장된
 * 값이 갈라지면 안 된다.
 */
function isExperimentSettingsInput(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  for (const key of ["computerUse", "computerUseRemotePreview", "commodore", "taskforce", "commandBoard", "theWorld"]) {
    if (key in value && typeof value[key] !== "boolean") return false;
  }
  for (const key of ["commodoreModel"]) {
    if (key in value && !isExperimentModelId(value[key])) return false;
  }
  for (const key of ["commodoreEffort"]) {
    if (key in value && !isExperimentEffort(value[key])) return false;
  }
  return true;
}

function isGlobalSettingsJsonRequest(req: http.IncomingMessage): boolean {
  const contentType = req.headers["content-type"];
  return typeof contentType === "string" && contentType.toLowerCase().split(";")[0]?.trim() === "application/json";
}

function isValidGlobalStaticPortInput(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= GLOBAL_SETTINGS_MIN_STATIC_PORT && value <= GLOBAL_SETTINGS_MAX_STATIC_PORT;
}

function isUiFontSettingsOrUndefined(value: unknown): boolean {
  return value === undefined || isUiFontSettings(value);
}

function isSeenFeatureToursInput(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.length <= 64
    && value.every((item) => typeof item === "string" && item.length <= 64);
}

interface ExecutionSettingsRouteDeps {
  readonly consoleSettingsStore: DurableJsonStore<ConsoleSettingsData>;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}

interface ExecutionSettingsRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly pathname: string;
}

const MAX_EXECUTION_SETTINGS_BYTES = 32 * 1024;

export const SETTINGS_DOCUMENT_API_CATALOG: readonly ApiCatalogEntry[] = [
  ...["execution", "quota"].flatMap((name): ApiCatalogEntry[] => [
    { method: "GET", path: `/api/v1/settings/${name}`, summary: "Read feature settings.", category: "Settings", gate: "loopback", transport: "http" },
    { method: "PUT", path: `/api/v1/settings/${name}`, summary: "Save feature settings.", category: "Settings", gate: "origin-write", transport: "http" },
  ]),
];

export function createSettingsDocumentRouter(deps: ExecutionSettingsRouteDeps): (context: ExecutionSettingsRouteContext) => Promise<boolean> {
  return async function handleExecutionSettingsRoute(context: ExecutionSettingsRouteContext): Promise<boolean> {
    const { req, res, pathname } = context;
    const key = pathname === "/api/v1/settings/execution" ? "execution"
      : pathname === "/api/v1/settings/quota" ? "quota" : null;
    if (key === null) return false;
    if (req.method === "GET") {
      const data = deps.consoleSettingsStore.load();
      const value = data[key] ?? null;
      deps.writeJson(res, 200, { value });
      return true;
    }
    if (req.method === "PUT") {
      if (!deps.isAuthorized(req)) {
        deps.writeJson(res, 401, { error: "unauthorized" });
        return true;
      }
      if (!isExecutionSettingsJsonRequest(req)) {
        deps.writeJson(res, 415, { error: "unsupported_media_type" });
        return true;
      }
      const body = await deps.readJsonBody<unknown>(req);
      if (!isRecord(body)) {
        deps.writeJson(res, 400, { error: "invalid_json" });
        return true;
      }
      if (Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_EXECUTION_SETTINGS_BYTES) {
        deps.writeJson(res, 413, { error: "payload_too_large" });
        return true;
      }
      const updated = deps.consoleSettingsStore.update((current) => ({
        ...current,
        version: 1,
        [key]: key === "execution" ? preserveLegacyTerminalFont(current, body) : body,
      }));
      deps.writeJson(res, 200, { value: updated[key] ?? null });
      return true;
    }
    deps.writeJson(res, 405, { error: "Method not allowed" });
    return true;
  };
}


function isExecutionSettingsJsonRequest(req: http.IncomingMessage): boolean {
  const contentType = req.headers["content-type"];
  return typeof contentType === "string" && contentType.toLowerCase().split(";")[0]?.trim() === "application/json";
}

/** Console만 영속 값을 읽는다. Desktop에는 공개 프로토콜의 해석된 스택만 전달한다. */
export function resolveConsoleFonts(data: ConsoleSettingsData): ConsoleFontSettings {
  return data.general?.fonts ?? migrateFontSettings(data.general?.uiFont, data.execution?.font);
}

function preserveLegacyTerminalFont(current: ConsoleSettingsData, body: Record<string, unknown>): Record<string, unknown> {
  const { font: _retired, ...preferences } = body;
  return { ...preferences, ...(current.execution?.font !== undefined ? { font: current.execution.font } : {}) };
}
