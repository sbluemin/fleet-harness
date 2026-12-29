import { readObjectiveLaunchSource } from "../../../features/objectives/shared/records/launch-source.js";
import type { ObjectiveCatalogPlugin, ObjectiveLaunchCatalogProvider } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ConsoleControlHost } from "../../../features/execution/shared/control-port.js";
import type { ConsoleHostPorts } from "./host-ports.js";
import { createObjectiveStorage, createObjectivesFeature, type ObjectivesFeature } from "../../../features/objectives/host/index.js";
import { createQuotaFeature } from "../../../features/quota/host/index.js";
import { createTheWorldFeature } from "../../../features/the-world/host/index.js";
import { admiralObjectiveDetail } from "../../../features/admiral/host/objectives.js";
import { createAdmiralFeature, createAdmiralFleet, createFleetServe } from "../../../features/admiral/host/index.js";
import { ADMIRAL_BROWSER_SCOPE_ID } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { migrateCommodoreAliases, prepareTheaterRegistryRetirement, createCommodoreOwnership, createCommodoreFeature, type CommodoreFeature } from "../../../features/commodore/host/index.js";
import { resolveConsoleFonts } from "../../../features/settings/host/settings-domain.js";
import { withoutSidebarCommodore } from "@fleet-console/protocol/features/commodore/shared/contracts/sidebar-layout";
import { CONSOLE_ROSTER_MAX_ROW_MEMBERS, CONSOLE_ROSTER_PATH, UNIFIED_SIDEBAR_PATH, isUnifiedSidebarLayout, type ConsoleRosterActivity } from "@fleet-console/protocol/desktop/console-section";
import { consoleRosterCommanders, consoleRosterRun, type RosterCommanderSource } from "../../../features/commodore/host/roster.js";
import { livePersonHold, objectiveRowNoteKinds } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { isSidebarRowListed, sidebarRowGlyph } from "@fleet-console/protocol/features/objectives/shared/sidebar-rows";
import { liftNestedActivity, sessionRuntime } from "@fleet-console/protocol/features/objectives/shared/records/activity";
import { OBJECTIVE_CHANNEL, PERSON_HOLD_TARGETS, objectiveProgress, type Objective, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import { COMMODORE_CHANNEL, type CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { createRemoteHostsRoutes } from "../../../features/remote-access/host/host-routes.js";
import { createWorkspaceActions } from "../../../features/workspace/host/actions.js";
import { archiveEvent, archiveSessionNodes, ObjectiveArchiveError } from "../../../features/workspace/host/objective-archive-storage.js";
import { createObjectiveArchiveCoordinator } from "../../../features/workspace/host/objective-archive.js";
import { createObjectiveArchiveRouter, OBJECTIVE_ARCHIVE_API_CATALOG } from "../../../features/workspace/host/objective-archive-routes.js";
import { createAvatarRouter, createAvatarStore } from "../../../features/workspace/host/avatars.js";
import { commodoreAvatarKey, commodoreIdOfAvatarKey, mongleVoiceOf, objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { createConversationWorkbenchRouter, createConversationWorkbenchStore } from "../../../features/workspace/host/conversation-workbench.js";
import type { WorkspacePaths } from "../../../features/workspace/host/path-port.js";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { createBrowserDesktopRouter, createDesktopBrowserSsePublisher, publishDesktopBrowserOpenHandoff, type DesktopBrowserSseSubscriber } from "../../../features/browser/host/desktop-routes.js";
import { createBrowserRemoteStreamAdapter } from "../../../features/browser/host/remote-stream-adapter.js";
import { createComputerUseRouter } from "../../../features/computer-use/host/routes.js";
import { createComputerUseDesktopRouter } from "../../../features/computer-use/host/desktop-routes.js";
import { createComputerUseRelayHub } from "../../../features/computer-use/host/desktop-relay.js";
import { RemotePreviewHub, createRemotePreviewRouter, receivesRemotePreviewState, receivesRemotePreviewViewers, toRemotePreviewTarget } from "../../../features/computer-use/host/remote-preview.js";
import { createComputerUseRemoteStreamAdapter } from "../../../features/computer-use/host/remote-stream-adapter.js";
import { REMOTE_STREAM_PUBLISHER_WS_PATH, REMOTE_STREAM_VIEWER_TICKET_PATH, REMOTE_STREAM_VIEWER_WS_PATH, type RemoteStreamChannel } from "@fleet-console/protocol/foundation/remote-stream/contract";
import { EVENTS_HEARTBEAT_INTERVAL_MS, EVENTS_TICKET_PATH, EVENTS_WS_MAX_BUFFERED_BYTES, EVENTS_WS_PATH, encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import { PRESENCE_NEGOTIATION_HEADER_LOWER, isMobilePresenceDeviceKind, parsePresenceAnchor, parsePresenceNegotiationHeader, parsePresenceTarget } from "@fleet-console/protocol/foundation/presence/contract";
import { OBJECTIVE_PHONE_HANDOFF_HEADER_LOWER, parseObjectivePhoneHandoffHeader } from "@fleet-console/protocol/features/objectives/shared/phone-handoff";
import { RemoteStreamHub, createRemoteStreamTicketRegistry, createRemoteStreamTransport } from "../../../foundation/remote-stream/index.js";
import { createEventsTicketRegistry, createEventsWsTransport, type EventsWsClientKind, type EventsWsSocket } from "../transport/events-ws.js";
import { createPresenceHub, type PresenceConnectionContext } from "../transport/presence-hub.js";
import { DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH, DESKTOP_REMOTE_PREVIEW_FRAME_PATH, REMOTE_PREVIEW_FRAME_PATH, REMOTE_PREVIEW_STATE_EVENT, REMOTE_PREVIEW_STATE_PATH, REMOTE_PREVIEW_VIEWERS_EVENT } from "@fleet-console/protocol/features/computer-use/shared/remote-preview";
import { createRemoteAdminRoutes } from "../../../features/remote-access/host/admin-routes.js";
import { createPairingRoutes } from "../../../features/remote-access/host/pairing-routes.js";
import { createMachineRelay } from "../../../features/remote-access/host/machines.js";
import { DESKTOP_FLEET_PATH, DESKTOP_MACHINES_PATH, FLEET_LINK_CAPABILITY, MACHINE_RELAY_CAPABILITY, MACHINES_CHANGED_EVENT, MACHINES_PATH, parseMachineTarget, RELAY_SESSIONS_PATH, RELAYED_REQUEST_HEADER } from "@fleet-console/protocol/remote/machines";
import { classifyUpdateInstallation } from "../../../features/updates/host/installation.js";
import { UPDATE_MANAGER_ENV } from "@fleet-console/protocol/features/updates/shared/manager";
import { createUpdateManagerRoutes } from "../../../features/updates/host/update-manager-routes.js";
import { createUpdatesRoutes } from "../../../features/updates/host/routes.js";
import { CHAT_FILE_PREVIEW_PATH } from "@fleet-console/protocol/features/workspace/shared/chat-file";
import { createWorkspaceRoutes } from "../../../features/workspace/host/routes.js";
import { createMcpHttpTransport } from "../transport/mcp-http.js";
import { createChatHistoryStore } from "../../../features/execution/host/agent/chat-history/index.js";
import { residentBrowserBindings } from "../../../features/execution/host/agent/console-resident.js";
import { consoleRuntimeHosts } from "../../../features/execution/host/agent/runtime-port.js";
import { createConsoleRuntimeContext } from "../transport/runtime-context.js";
import type { RequestLifetime } from "../../../features/execution/host/context.js";
import { CORE_AGENT_SENSITIVE_FIELDS, startConsoleExecution } from "./execution.js";

import { reclaimLegacyTrees } from "@fleet-console/agent-runtime/fleet";
import { adoptLegacyWorkspaces, ensureWorkspaceDirectory, getFleetDataDir, withDirectoryLock } from "@fleet-console/infra";
import { isObjectiveStarted } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { OBJECTIVE_LAUNCH_CHANGED_EVENT_CHANNEL, OBJECTIVE_SUBAGENTS_CHANGED_EVENT_CHANNEL, readObjectiveLaunch, type ObjectiveLaunchChangedEvent } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { createCatalogModelsTool, FLEET_MODELS_MCP_SERVER } from "../../../features/models/host/models-tool.js";
import { createModelRosterHost } from "../../../features/models/host/model-roster.js";
import { createConsoleControl } from "../../../features/execution/host/console-control.js";
import { createAdmiralMcpHost } from "../../../features/execution/host/admiral-mcp.js";

import { createFleetComputerUsePlatform } from "../../../features/computer-use/runtime/fleet-helper.js";
import { DESKTOP_COMPUTER_USE_EVENTS_PATH, DESKTOP_COMPUTER_USE_RELAY_PATH } from "@fleet-console/protocol/desktop";
import { DESKTOP_BROWSER_COMMODORE_SPACE_PREFIX, DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY, commodoreBrowserSpaceId, commodoreOfBrowserSpace, DESKTOP_BROWSER_EVENTS_PATH, DESKTOP_BROWSER_FRAME_PATH, DESKTOP_BROWSER_OPEN_PATH, DESKTOP_BROWSER_OWNER_HEADER, DESKTOP_BROWSER_PATH, DESKTOP_BROWSER_RELAY_PATH, DESKTOP_BROWSER_VIEW_HEADER, DESKTOP_BROWSER_VIEWER_EVENT, DESKTOP_BROWSER_VIEWER_EVENTS_PATH, DESKTOP_BROWSER_VIEWER_PATH, DESKTOP_SCREEN_PERMISSION_REPORT_AGENT, DESKTOP_WINDOW_COMMAND_EVENT, type BrowserExecutionHost, type BrowserSurfaceModeKind, type DesktopScreenPermissionReason, type DesktopWindowCommand } from "@fleet-console/protocol/desktop";
import { createOwnedProcessRegistry, pruneConsoleExitRecords, type OwnedProcessRegistry } from "@fleet-console/lifecycle";
import type { OwnedProcessPort } from "@fleet-console/process";
import { createApprovalCore } from "@fleet-console/approval";
import { APPROVAL_CHANNEL, APPROVAL_NOTICE_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import { APPROVAL_ANSWER_PATH, APPROVAL_LIST_PATH, createApprovalRouter } from "./approval-routes.js";
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR, API_CONTRACT_PATH, CONSOLE_UPDATE_CAPABILITY, OBJECTIVE_DESCRIPTIONS_CAPABILITY, type ApiContractInfo } from "@fleet-console/protocol/api/contract";
import { CONSOLE_LIFECYCLE_WIRE, CONSOLE_STOP_REQUEST_PATH, CONSOLE_STOP_REQUEST_REVISION, OWNED_GROUP_TERM_GRACE_MS } from "@fleet-console/protocol/lifecycle";
import { DesktopEngine } from "../../../features/browser/host/desktop-engine.js";
import { FLEET_CHROME_PATH, LOCAL_KEY_HEADER } from "@fleet-console/protocol/desktop";
import { CHROME_PREVIEW_PATH } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import { createChromeRelay } from "../../../features/browser/host/chrome-relay.js";
import { createChromeMcpHost } from "../../../features/browser/host/chrome-mcp.js";
import { createBrowserMcpHost, type BrowserMcpDeps, SESSION_BROWSER_OWNER_PREFIX } from "../../../features/browser/host/mcp.js";
import { createBrowserRouter } from "../../../features/browser/host/routes.js";
import { createBrowserScreenshotStore } from "../../../features/browser/host/screenshot-store.js";
import { BrowserService, GLOBAL_BROWSER_OWNER_ID, type BrowserAvailability } from "../../../features/browser/host/service.js";
import { COMPUTER_USE_STOP_OPERATOR_PATH, type ComputerUseOperator } from "@fleet-console/protocol/features/computer-use/shared/status";
import { ComputerUseService } from "../../../features/computer-use/host/computer-use.js";
import { createComputerUseMcpHost } from "../../../features/computer-use/host/mcp.js";
import { createRecordMcpHost } from "../../../features/record/host/mcp.js";
import { createUseRequestBroker, type ComputerUseLedger } from "../../../features/computer-use/host/use-requests.js";
import { bindComputerUseApprovals } from "../../../features/computer-use/host/approval.js";
import { createUseContext } from "../../../features/execution/host/use-context.js";
import type { ObjectiveRecord } from "../../../features/objectives/host/records/objective-records-domain.js";
import { createObjectiveRecordsStore, createObjectiveRecordsRouter, createSanitizedOpDto } from "../../../features/objectives/host/records/objective-records-domain.js";
import { CONTROL_RECLAIMED_EVENT, controlReclaimedSnapshot, type ControlReclaimedReason } from "../../../features/remote-access/host/access-control-contract.js";
import { sanitizeAccessLabel } from "../../../features/remote-access/host/access-link.js";
import { createAccessRegistry, createLoopbackListenerIdentity, listenerAuthority, listenerOrigin, readPairingCookie, readSessionCookie, resolveListenerIdentity, type AccessAudience, type AccessClass, type ListenerIdentity } from "../../../features/remote-access/host/auth.js";
import { createPairedDeviceStore } from "../../../features/remote-access/host/paired-devices.js";
import { createRemoteEndpointStore } from "../../../features/remote-access/host/remote-endpoint.js";
import { createRemoteHostStore } from "../../../features/remote-access/host/remote-hosts.js";
import { createRemoteIdentityStore, fingerprintsMatch } from "../../../features/remote-access/host/remote-identity.js";
import { createRemoteJoinGuard } from "../../../features/remote-access/host/remote-join-guard.js";
import { createAgentOptionsService, createCommodoreAgentSettings } from "../../../features/settings/host/agent-options.js";
import { REMOTE_AUTO_PORT_ATTEMPTS, REMOTE_AUTO_PORT_MAX, REMOTE_AUTO_PORT_MIN, acknowledgmentMatches, createConsoleSettingsStore, createGlobalSettingsRouter, createSettingsDocumentRouter, effectiveRemoteAccessAdvertisedTuple, readArchiveRetentionDays, readExperimentSettings, type ConsoleRemoteAccessSettings, type ConsoleThemeId, type RemoteAccessSettingsChange } from "../../../features/settings/host/settings-domain.js";
import { createConsoleReleaseNotesService, type ConsoleReleaseNotesService } from "../../../features/updates/host/release-notes/release-notes.js";
import { createConsoleUpdateApplyService, type ConsoleUpdateApplyService } from "../../../features/updates/host/update-apply.js";
import { createConsoleUpdateCheckService, type ConsoleUpdateCheckService } from "../../../features/updates/host/update-check.js";
import { createDeferredDeletionCoordinator, type DeferredDeletionReceipt } from "../../../features/workspace/host/deferred-deletion.js";
import { deletionObjectiveRecords, STATE_VERSION, createConsoleDurableStateStore, type DurableConsoleState } from "../../../features/workspace/host/durable-state.js";
import { canonicalizeTheaterPathSync, createFolderGrantStore, workspaceHash } from "../../../features/workspace/host/theaters/theater-domain.js";

import { DESKTOP_SHELL_UPDATE_COMMAND_EVENT, DESKTOP_SHELL_UPDATE_EVENT, DESKTOP_SHELL_EVENT, DESKTOP_THEME_EVENT, DESKTOP_UPDATE_EVENT, browserSurfaceMode, createDesktopScreenPermissionRouter, createDesktopShellUpdateRouter, createDesktopShellRouter, createDesktopThemeRouter, createDesktopUpdateRouter, createDesktopWindowCommandRouter, desktopThemeSnapshot, emptyDesktopShell, emptyDesktopShellUpdate, emptyDesktopShellUpdateCommand, type DesktopShellSnapshot } from "../shell/desktop-contract.js";
import { isDesktopDevelopmentEnvironment, readDesktopProtocolEnvironment } from "../shell/desktop-protocol.js";
import { createConsoleServeLifecycle, type ConsoleServeLifecycle } from "./serve-lifecycle.js";
import { createAgentProcessSpawner } from "./agent-process.js";
import { createSystemFontsRouter, createSystemFontsService, type SystemFontsService } from "../shell/system-fonts.js";
import { catalogEntry } from "../transport/catalog-entry.js";
import { buildApiCatalog, type ApiCatalogEntry } from "../transport/api-catalog.js";
import type { ConsoleHealth, ConsoleObserverStatus } from "../transport/console-contract-types.js";
import { CONSOLE_SECURITY_HEADERS, encodeSseData, isLoopbackRemoteAddress, startSseKeepaliveLifecycle, withSecurityHeaders } from "../transport/http-infra.js";
import { RouteRegistry, UpgradeRegistry } from "../transport/route-registry/registry.js";
import { createRemoteSessionBindings } from "../transport/remote-session-bindings.js";
import { createStaticConsoleHandler, hasStaticConsoleAssets } from "../transport/static-console.js";
import type { DesktopShellUpdateCommandKind, DesktopShellUpdateCommandSnapshot, DesktopShellUpdateSnapshot } from "../shell/desktop-contract.js";
import { listLocalConsoles } from "./local-consoles.js";
import { createConsoleLock, type ConsoleLockHandle } from "./lock.js";
import { createConsoleDataPaths } from "./paths.js";
import { CONSOLE_FAILURE_LOG_FILE, createConsoleFailureLog } from "./failure-log.js";
import { readFleetConsoleRelease, type FleetConsoleRelease } from "./release.js";
import { retireConsoleData } from "./retired-data.js";
import { ensureConsoleServerId } from "./server-id.js";
import { createAntigravityQuotaCacheStore } from "../../../features/quota/host/antigravity-cache.js";
import { readAntigravityUsage, resolveAgyForAuth } from "../../../features/quota/host/antigravity-usage.js";

export interface ConsoleServerDeps {
  readonly host?: string;
  readonly port?: number;
  readonly version?: string;
  readonly dataDir?: string;
  readonly agentRuntime?: unknown;
  readonly release?: FleetConsoleRelease;
  readonly releaseNotes?: ConsoleReleaseNotesService;
  readonly updateCheck?: ConsoleUpdateCheckService;
  readonly updateApply?: ConsoleUpdateApplyService;
  readonly systemFonts?: SystemFontsService;
  /** 테스트가 Auto 포트 후보를 결정적으로 주입하는 경계. 반환값은 [min, maxExclusive) 범위다. */
  readonly remoteRandomInt?: (min: number, maxExclusive: number) => number;
  /**
   * The instance's lifecycle state owner. `serve` passes the one its signal handlers and deadline share; without it the
   * server keeps its own, so every stop request still runs one shutdown.
   */
  readonly lifecycle?: ConsoleServeLifecycle;
  /**
   * The process groups this instance owns. `serve` passes the one its shutdown deadline ends; without it the server keeps
   * its own, so every agent CLI still starts in a registered group of its own.
   */
  readonly ownedProcesses?: OwnedProcessRegistry;
}

export interface ConsoleServer {
  readonly host: string;
  readonly port: number;
  start(lockPaths: { readonly dir: string; readonly lockFile: string }): Promise<string>;
  stop(): Promise<void>;
}

interface ConsolePortRuntimeState {
  readonly requestedPort: number | null;
  readonly portMode: "dynamic" | "static";
  readonly effectivePort: number;
  readonly portHonored: boolean;
}

interface ConsolePortListenPlan {
  readonly port: number;
  readonly requestedPort: number | null;
  readonly portMode: "dynamic" | "static";
  /**
   * 바인드 실패 시 port 0으로 물러설 근거. 두 경우는 보고가 다르다:
   * - "requested": 사용자가 고정 포트를 요청했으나 쓰지 못했다 — 설정 화면이 그 사실을 알려야 한다.
   * - "resume": 업데이트 복귀용 옛 포트를 되찾지 못했다 — 사용자는 아무 포트도 요청하지 않았으므로
   *   동적 모드 보고(requestedPort null, portHonored true)를 그대로 유지한다.
   */
  readonly fallback: "none" | "requested" | "resume";
}

/** Objective 스트림에 실리는 브라우저 상태 프레임의 이름. 화면은 이 채널로 탭·주소·조작 여부를 듣는다. */
const BROWSER_STATE_EVENT = "browser:state";

/**
 * F1: 파일 업로드 허용 루트를 계산한다.
 * Console 재기동 후 디스크에서 복원된 Objective 레코드(`objectiveRecordFromDocument`)와 구성원 세션의
 * `record.theaterId`는 실행 위치 해시(`workspaceHash(cwd)`)로 돌아가므로, 보드의 배치 Theater(`board.theaterId`,
 * 저장 시 `placementTheaterId`)도 함께 조회해 대상 Theater 작업 디렉터리와 Objective `shared/`만 fail-closed로 허용한다.
 */
export function resolveBrowserAllowedUploadRoots(
  caller: { readonly ownerId: string; readonly participantId: string; readonly spaceId: string },
  deps: {
    readonly objectiveRecord: (id: string) => { readonly id: string; readonly commodoreId?: string; readonly theaterId?: string } | null | undefined;
    readonly findBoard: (recordId: string, participantId: string) => { readonly id: string; readonly commodoreId?: string; readonly theaterId?: string } | null;
    readonly isDeletingCommodore: (commodoreId: string) => boolean;
    readonly theaterPath: (commodoreId: string, theaterId: string) => string | null;
    readonly theaterSummaries: (commodoreId: string) => readonly { readonly theaterId: string }[];
    readonly boardDirectory: (commodoreId: string) => string | null | undefined;
  },
): string[] {
  try {
    const roots = new Set<string>();
    const record = deps.objectiveRecord(caller.ownerId) ?? deps.objectiveRecord(caller.participantId);
    if (record) {
      if (!record.commodoreId || deps.isDeletingCommodore(record.commodoreId)) return [];
      const board = deps.findBoard(record.id, caller.participantId);
      const boardCommodoreId = board?.commodoreId ?? record.commodoreId;
      if (!boardCommodoreId || deps.isDeletingCommodore(boardCommodoreId)) return [];
      for (const candidateTheaterId of [record.theaterId, board?.theaterId]) {
        if (!candidateTheaterId) continue;
        const theaterRoot = deps.theaterPath(boardCommodoreId, candidateTheaterId);
        if (theaterRoot) roots.add(theaterRoot);
      }
      try {
        const boardObjectiveId = board?.id ?? record.id;
        const objectivesDir = deps.boardDirectory(boardCommodoreId);
        if (objectivesDir && /^[A-Za-z0-9._-]+$/u.test(boardObjectiveId)) {
          const shared = path.join(objectivesDir, boardObjectiveId, "shared");
          const stat = fs.lstatSync(shared);
          if (!stat.isSymbolicLink() && stat.isDirectory()) roots.add(shared);
        }
      } catch { /* Objective shared 디렉터리가 없으면 Theater 루트만 유지한다. */ }
      return [...roots];
    }
    const commodoreId = commodoreOfBrowserSpace(caller.spaceId);
    if (commodoreId && !deps.isDeletingCommodore(commodoreId)) {
      for (const summary of deps.theaterSummaries(commodoreId)) {
        const theaterRoot = deps.theaterPath(commodoreId, summary.theaterId);
        if (theaterRoot) roots.add(theaterRoot);
      }
    }
    return [...roots];
  } catch {
    return [];
  }
}

/**
 * 통합 실시간 이벤트 구독자는 자기가 어느 리스너·전송(WS 또는 구 앱 호환 SSE)에서 왔는지를 들고 다닌다.
 * 제어권·브라우저·원격 미리보기 이벤트의 수신자가 구독자마다 다르기 때문이다.
 */
interface ConsoleEventSubscriberBase {
  readonly audience: AccessAudience;
  /** 원격 구독자의 세션 공개 이름. 루프백 구독자는 null이다. */
  readonly sessionHandle: string | null;
  /** 원격 구독자의 세션 등급. 루프백 구독자는 null이다 — 원격 미리보기 상태는 full에게만 간다. */
  readonly access: AccessClass | null;
  /** 네이티브 Objective 뷰는 Desktop 창 안의 페이지지만 Desktop 셸 권한을 갖지 않는다. */
  readonly client: EventsWsClientKind;
  /**
   * 접속 당시 full 원격 세션의 Electron 창이고, 출처가 이 콘솔과 같다.
   * 능력(`browser-remote-control`)은 셸 게시가 늦을 수 있어 매 프레임에 다시 본다.
   */
  readonly remoteDesktop: boolean;
  /**
   * 접속 당시 full 원격 세션이고 `X-Fleet-Presence: 1/ios|1/android`로 휴대폰임을 밝혔다.
   * 헤더는 구분자일 뿐 권한 근거가 아니며, 권한은 항상 살아 있는 full 세션으로 확인한다.
   */
  readonly remoteMobile: boolean;
}

interface ConsoleEventSseSubscriber extends ConsoleEventSubscriberBase {
  readonly transport: "sse";
  readonly res: http.ServerResponse;
}

interface ConsoleEventWsSubscriber extends ConsoleEventSubscriberBase {
  readonly transport: "ws";
  readonly ws: EventsWsSocket;
}

type ConsoleEventSubscriber = ConsoleEventSseSubscriber | ConsoleEventWsSubscriber;

const WS_READY_STATE_OPEN = 1;

/** 화면을 든 클라이언트의 종류 — Desktop 창은 Electron 표기를 단 UA 로 온다(클라이언트의 셸 표식과 같은 판정). */
function clientKindOf(req: http.IncomingMessage): EventsWsClientKind {
  const agent = req.headers["user-agent"];
  return typeof agent === "string" && /\bElectron\//u.test(agent) ? "desktop" : "browser";
}

interface ConsolePortListenResult {
  readonly srv: http.Server;
  readonly localLoopbackServer: http.Server | null;
  readonly actualPort: number;
  readonly endpoint: string;
  readonly portState: ConsolePortRuntimeState;
}

const DEFAULT_HOST = "127.0.0.1";
// 포트 0은 OS가 사용 가능한 임의 포트를 할당한다는 의미다. 실제 바인딩된 포트는
// start()에서 srv.address()의 actualPort로 캡처해 락 파일에 기록한다.
const DEFAULT_PORT = 0;
const MIN_CONSOLE_STATIC_PORT = 1024;
const MAX_CONSOLE_STATIC_PORT = 65535;
const SERVER_TIMEOUT_MS = 30 * 60 * 1000;
/** 루프백 접속은 원격 세션 수명으로 끝나지 않는다. */
const LOCAL_REQUEST_LIFETIME: RequestLifetime = { isLive: () => true, touch: () => true };
const ENDED_REQUEST_LIFETIME: RequestLifetime = { isLive: () => false, touch: () => false };
const MAX_BODY_BYTES = 1024 * 1024;
/** 앱 자체 업데이트 명령의 시효. */
const SHELL_UPDATE_COMMAND_TTL_MS = 60_000;
const OBJECTIVE_RENAMED_EVENT_CHANNEL = "objective:renamed";
const OBJECTIVE_DELETED_EVENT_CHANNEL = "objective:deleted";
const OBJECTIVE_RESTORED_EVENT_CHANNEL = "objective:restored";
/** 브라우저 스트림의 제거 프레임 — 삭제 유예에 들어간 Objective 의 id 만 싣는다. */
const OBJECTIVE_REMOVED_SSE_EVENT = "objective:removed";

const observerGet = catalogEntry("Observer", "GET", "loopback");
const observerPost = catalogEntry("Observer", "POST", "origin-write");
const updateGet = catalogEntry("Update", "GET", "loopback");
const updatePost = catalogEntry("Update", "POST", "origin-strict");
const accessGet = catalogEntry("Access", "GET", "loopback");
const accessDelete = catalogEntry("Access", "DELETE", "origin-write");
const accessWritePost = catalogEntry("Access", "POST", "origin-write");
const settingsStrictPost = catalogEntry("Settings", "POST", "origin-strict");
const desktopLocalPost = catalogEntry("Desktop", "POST", "loopback");
const desktopPreviewGet = catalogEntry("Desktop", "GET", "origin-write");
const desktopLockedStream = catalogEntry("Desktop", "GET", "lock-token", "sse");
const desktopRelayPost = catalogEntry("Desktop", "POST", "lock-token");
const executionGet = catalogEntry("Console Execution", "GET", "origin-write");
const executionStrictPost = catalogEntry("Console Execution", "POST", "origin-strict");

export const SERVER_API_CATALOG: readonly ApiCatalogEntry[] = [
  observerGet(
    API_CONTRACT_PATH,
    "콘솔 API 계약 버전과 서버 식별 정보를 조회합니다.",
  ),
  observerGet(
    "/api/v1/status",
    "콘솔 관측 상태를 조회합니다.",
  ),
  observerGet(
    "/api/v1/settings/api-catalog",
    "백엔드 API 카탈로그를 조회합니다.",
  ),
  updateGet(
    "/api/v1/updates/release-notes",
    "Get the console release notes.",
  ),
  observerPost(
    "/api/v1/deletions/:deletionId/restore",
    "유예 중인 목표 또는 Theater 삭제를 복구합니다.",
  ),
  observerPost(
    CHAT_FILE_PREVIEW_PATH,
    "채팅에서 선택한 작전 구역 파일을 읽기 전용으로 미리 봅니다.",
  ),
  observerPost(
    "/api/v1/theaters/folder-listings",
    "Theater 폴더 선택 목록을 조회합니다.",
  ),
  observerPost(
    "/api/v1/theaters/folder-grants",
    "Theater 폴더 접근 grant를 발급합니다.",
  ),
  updateGet(
    "/api/v1/updates/progress",
    "Read the outcome of the update this console just came back from.",
  ),
  updatePost(
    "/api/v1/updates/apply",
    "Request console update application.",
  ),
  updatePost(
    "/api/v1/updates/check",
    "Re-check the registry for a newer console version now, bypassing the cached result.",
  ),
  accessGet(
    "/api/v1/access-links",
    "Report the remote listener, its identity, its unused links, and the devices it has paired.",
  ),
  accessDelete(
    "/api/v1/access-links/:linkId",
    "Revoke one unused remote access link.",
  ),
  accessDelete(
    "/api/v1/access-sessions/:sessionHandle",
    "End one open remote session, leaving its pairing intact.",
  ),
  accessDelete(
    "/api/v1/paired-devices/:deviceId",
    "Unpair one device so it cannot rejoin without a new access link.",
  ),
  accessWritePost(
    "/api/v1/remote-identity/rotations",
    "Issue a new remote certificate, invalidating every link, pin, and session for the old one.",
  ),
  {
    method: "POST",
    path: "/api/v1/access-links",
    summary: "Create a remote access link for this console.",
    category: "Access",
    gate: "lock-token",
    transport: "http",
  },
  {
    method: "POST",
    path: "/api/v1/join",
    summary: "Exchange a single-use grant for a pairing, or resume an existing pairing.",
    category: "Access",
    gate: "loopback",
    transport: "http",
  },
  { method: "GET", path: MACHINES_PATH, summary: "List the SSH and WSL machines of this fleet for a paired device: id, name, kind and state. Loopback is 404.", category: "Access", gate: "origin-write", transport: "http" },
  { method: "POST", path: `${MACHINES_PATH}/:machineId/attach`, summary: "Attach this paired device to one machine. Every contract path is then served under /api/v1/machines/:machineId, sockets included. Loopback is 404.", category: "Access", gate: "origin-write", transport: "http" },
  { method: "PUT", path: DESKTOP_MACHINES_PATH, summary: "Report the machines the managing Desktop manages. The same path upgrades to the tunnel that carries paired devices' requests to them.", category: "Desktop", gate: "lock-token", transport: "http" },
  { method: "POST", path: RELAY_SESSIONS_PATH, summary: "Open a remote-grade session for a paired device the managing Desktop relays for; DELETE ends it.", category: "Access", gate: "lock-token", transport: "http" },
  accessGet(
    "/api/v1/remote-hosts",
    "List the other consoles this one can jump to.",
  ),
  accessWritePost(
    "/api/v1/remote-hosts",
    "Remember another console from its access link, after confirming its certificate.",
  ),
  {
    method: "PATCH",
    path: "/api/v1/remote-hosts/:hostId",
    summary: "Rename a remembered console.",
    category: "Access",
    gate: "origin-write",
    transport: "http",
  },
  accessDelete(
    "/api/v1/remote-hosts/:hostId",
    "Forget a remembered console and its certificate pin.",
  ),
  accessWritePost(
    "/api/v1/remote-hosts/:hostId/probes",
    "Check whether a remembered console answers and still presents its pinned certificate.",
  ),
  accessGet(
    "/api/v1/local-consoles",
    "List the consoles running on this machine that this one can point a window at.",
  ),
  { method: "GET", path: "/api/v1/computer-use", summary: "Read local Computer Use status.", category: "Settings", gate: "loopback", transport: "http" },
  settingsStrictPost("/api/v1/computer-use/permission-request", "Request missing Computer Use permissions from macOS, or open Privacy & Security when they were requested recently."),
  settingsStrictPost("/api/v1/computer-use/stop", "Stop Computer Use and revoke session access."),
  settingsStrictPost(COMPUTER_USE_STOP_OPERATOR_PATH, "Stop one current Computer Use operator. Available on loopback and full remote mobile sessions; monitoring sessions are refused and other remote sessions get 404."),
  { method: "GET", path: "/api/v1/desktop/computer-capture", summary: "Read the window Computer Use is capturing.", category: "Desktop", gate: "loopback", transport: "http" },
  desktopLocalPost(DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH, "Capture a still of the current offscreen Computer Use window for the local Desktop."),
  desktopLocalPost(DESKTOP_REMOTE_PREVIEW_FRAME_PATH, "Replace the single in-memory still of the Computer Use window while a full remote device is watching. Only the local Desktop window may upload."),
  desktopPreviewGet(REMOTE_PREVIEW_STATE_PATH, "Read whether a Computer Use still is available for this full remote session, for a screen that subscribed after the event stream opened. Loopback is 404 and monitoring sessions are refused."),
  desktopPreviewGet(REMOTE_PREVIEW_FRAME_PATH, "Long-poll the latest Computer Use still for a full remote session. Loopback is 404 and monitoring sessions are refused."),
  observerGet("/api/v1/objective-use", "List the Objectives currently using the computer or the browser. Full remote mobile sessions also receive computerOperators without apps."),
  { method: "GET", path: "/api/v1/browser", summary: "Read whether the managing Desktop's Fleet Browser is connected, plus this viewer's surface mode and execution host.", category: "Settings", gate: "origin-write", transport: "http" },
  executionStrictPost(DESKTOP_BROWSER_OPEN_PATH, "Ask the connected managing Desktop to open Fleet Browser for a conversation from the local web view."),
  executionGet("/api/v1/browser/objectives/:objectiveId/state", "Read an Objective's browser tab state; later changes arrive on the Objective event stream."),
  executionGet("/api/v1/browser/objectives/:spaceId/preview-frame", "Read a participant's current tab frame for its Commodore chat on the managing Desktop or a remote full mobile app."),
  executionGet("/api/v1/browser/objectives/:objectiveId/screenshot", "Capture the active tab of an Objective's browser."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/tabs", "Create, close or select a tab in an Objective's browser."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/navigate", "Navigate an Objective's browser tab as the user."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/viewport", "Set the viewport preset or size of an Objective's browser."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/inspect", "Describe the page element under a viewport coordinate."),
  executionGet("/api/v1/browser/objectives/:objectiveId/favicon", "Serve a tab's favicon through the Console (the page CSP allows no external images)."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/place", "Tell the Desktop shell where an Objective's native browser view sits in the window."),
  { method: "GET", path: DESKTOP_BROWSER_PATH, summary: "Read native browser views for the single managing Desktop. Remote listeners and other shells are refused.", category: "Desktop", gate: "lock-token", transport: "http" },
  desktopLockedStream(DESKTOP_BROWSER_EVENTS_PATH, "Stream native browser view snapshots to the managing Desktop only."),
  desktopRelayPost(DESKTOP_BROWSER_RELAY_PATH, "Return CDP results, events, and view sizes from the managing Desktop's native browser views."),
  desktopLockedStream(FLEET_CHROME_PATH, "Stream Chrome commands to the managing Desktop."),
  desktopRelayPost(FLEET_CHROME_PATH, "Receive Chrome status and responses from the managing Desktop."),
  executionGet("/api/v1/browser/chrome/shared-notice", "Check shared group availability after a Chrome claim conflict on the managing Desktop."),
  executionGet("/api/v1/browser/chrome/status", "Read the Chrome extension connection status."),
  executionGet(CHROME_PREVIEW_PATH, "Read the controlled Chrome tab preview on the managing Desktop."),
  executionStrictPost("/api/v1/browser/chrome/setup", "Prepare the Chrome extension on the managing Desktop."),
  executionStrictPost("/api/v1/browser/chrome/copy", "Copy the prepared Chrome extension folder path on the managing Desktop."),
  desktopLockedStream(DESKTOP_COMPUTER_USE_EVENTS_PATH, "Stream Computer Use helper commands (spawn, stdin, kill) to the managing Desktop only. The Desktop owns the helper process."),
  desktopRelayPost(DESKTOP_COMPUTER_USE_RELAY_PATH, "Return the managing Desktop hello and Computer Use helper output and exits for the live channel; other channels are refused."),
  desktopRelayPost(DESKTOP_BROWSER_FRAME_PATH, "Replace the single latest JPEG frame for one watched browser view. Only the managing Desktop may upload."),
  executionGet(DESKTOP_BROWSER_VIEWER_PATH, "Read the Fleet Browser projection (spaces, tabs, control, prompts, execution host) for a Desktop shell that does not manage this Console. Remote control is marked only for a qualified remote Desktop."),
  { method: "GET", path: DESKTOP_BROWSER_VIEWER_EVENTS_PATH, summary: "Stream the Fleet Browser projection, including control, pointer, dialog, and prompt changes, to a Desktop shell that does not manage this Console.", category: "Console Execution", gate: "origin-write", transport: "sse" },
  executionGet("/api/v1/browser/viewer/frame", "Long-poll the latest JPEG of one open tab for a view-only Desktop shell."),
  { method: "POST", path: "/api/v1/browser/viewer/unwatch", summary: "Stop view-only capture for one tab immediately.", category: "Console Execution", gate: "origin-write", transport: "http" },
  { method: "POST", path: EVENTS_TICKET_PATH, summary: "Issue a short-lived one-use WebSocket ticket for the unified console real-time events stream.", category: "Observer", gate: "origin-strict", transport: "http" },
  { method: "GET", path: EVENTS_WS_PATH, summary: "Open the unified console real-time events WebSocket carrying objective, commodore, approval, settings, browser, and agent session events.", category: "Observer", gate: "one-use-ticket", transport: "websocket" },
  { method: "POST", path: REMOTE_STREAM_VIEWER_TICKET_PATH, summary: "Issue a short-lived one-use WebSocket ticket for the shared remote stream viewer transport.", category: "Desktop", gate: "origin-strict", transport: "http" },
  { method: "GET", path: REMOTE_STREAM_VIEWER_WS_PATH, summary: "Open the shared binary WebSocket remote stream transport for authorized viewers.", category: "Desktop", gate: "one-use-ticket", transport: "websocket" },
  { method: "GET", path: REMOTE_STREAM_PUBLISHER_WS_PATH, summary: "Open the loopback binary WebSocket remote stream publisher transport for the managing Desktop.", category: "Desktop", gate: "lock-token", transport: "websocket" },
  executionGet("/api/v1/browser/import-sources", "List the Google Chrome profiles on the attached Desktop whose cookies can be imported into an Objective's browser."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/import", "Import cookies from a Google Chrome profile on the attached Desktop into an Objective's browser session."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/profile", "Choose whether an Objective's browser uses a temporary session or the persistent profile; open tabs close."),
  executionStrictPost("/api/v1/browser/objectives/:objectiveId/clear-profile", "Erase the persistent browser profile's cookies, site storage, HTTP and code caches, and browsing history on the attached Desktop."),
  {
    method: "GET",
    path: "/api/v1/health",
    summary: "Check console status with the lock token.",
    category: "Health",
    gate: "lock-token",
    transport: "http",
  },
  {
    method: "POST",
    path: CONSOLE_STOP_REQUEST_PATH,
    summary: "Ask the Console to stop itself with the lock token.",
    category: "Health",
    gate: "lock-token",
    transport: "http",
  },
];

export const REMOTE_HOSTS_PATH = "/api/v1/remote-hosts";
export const LOCAL_CONSOLES_PATH = "/api/v1/local-consoles";

/** 사람에게 넘긴 기준·검토·후속 가운데 아직 서 있는 것. 가장 이른 시각이 사이드바의 `personTurnAt` 이다. */
function rosterPersonHolds(objective: Objective) {
  return objective.removed ? [] : PERSON_HOLD_TARGETS.flatMap((target) => livePersonHold(objective, target) ?? []);
}

export function createConsoleServer(deps: ConsoleServerDeps = {}): ConsoleServer {
  const host = deps.host ?? DEFAULT_HOST;
  const port = deps.port ?? DEFAULT_PORT;
  const release = deps.release ?? readFleetConsoleRelease();
  // Validated provenance protects managed installs. It never grants an update lease.
  const desktop = readDesktopProtocolEnvironment();
  const localKeyRequired = desktop?.localKeyRequired === true;
  // 버전은 런타임에 package.json을 읽는 release.ts SSoT에서 해석한다(channel과 동일 경로).
  // 과거 빌드타임 상수(__PKG_VERSION__)는 tsup define에 주입된 적이 없어 항상 "0.0.0-dev"로
  // 폴백되는 죽은 경로였다. deps.version은 테스트 오버라이드용으로 유지한다.
  const version = deps.version ?? release.version;
  const channel = release.channel;
  // 한 번의 기동에만 유효한 지시다. 읽자마자 환경에서 지운다 — 남겨 두면 이 콘솔이 나중에
  // 띄우는 자식들까지 오래된 포트에 묶인다.
  const resumePort = takeConsoleResumePort(process.env);
  const lock = createConsoleLock({ hostname: () => host });
  const releaseNotes = deps.releaseNotes ?? createConsoleReleaseNotesService();
  const objectiveRecords = createObjectiveRecordsStore({
    assertOwnerMutable: (id) => ownership?.assertWritable(id),
    resolveCreation: (input) => {
      if (!ownership) throw new Error("objective_owner_unavailable");
      if (!ownership.entities.dirOf(input.commodoreId)) throw new Error("objective_owner_unavailable");
      if (archiveStorage.ownerRecoveryRequired(input.commodoreId)) throw new ObjectiveArchiveError(409, "objective_owner_recovery_required");
      const sourceId = typeof input.sourceObjectiveId === "string" ? input.sourceObjectiveId : null;
      if (sourceId) {
        const source = objectiveRecords.get(sourceId) ?? objectiveRecordArchive.describe(sourceId)?.objectiveRecord ?? archiveStorage.board.owners().flatMap((owner) => archiveStorage.board.list(owner.commodoreId)).find((board) => board.id === sourceId);
        if (!source || source.commodoreId !== input.commodoreId || !source.cwd) throw new Error("objective_owner_unavailable");
        return { commodoreId: input.commodoreId, cwd: source.cwd };
      }
      const pending = input.id ? archiveStorage.board.owners().flatMap((owner) => archiveStorage.board.list(owner.commodoreId)).find((board) => board.id === input.id) : null;
      if (pending) {
        if (pending.commodoreId !== input.commodoreId || !pending.cwd) throw new Error("objective_owner_unavailable");
        return { commodoreId: pending.commodoreId, cwd: pending.cwd };
      }
      const location = ownership.sessionCreation(input.commodoreId, input.theaterId);
      if (input.cwd !== undefined && input.cwd !== location.cwd) throw new Error("objective_location_mismatch");
      return location;
    },
    // 전역 브라우저와 브라우저 묶음(사령관·일반 세션)의 예약 id 는 Objective 으로 만들 수 없다.
    isReserved: (id) => id === GLOBAL_BROWSER_OWNER_ID || id.startsWith(SESSION_BROWSER_OWNER_PREFIX) || id.startsWith(DESKTOP_BROWSER_COMMODORE_SPACE_PREFIX) || archiveStorage.isReserved(id) || archiveStorage.entries().some((entry) => entry.objectiveRecord.id === id || entry.objectiveRecord.sessions?.some((child) => child.id === id)) || deletionCoordinator.hasPendingObjective(id),
    assertRelationMutable: (id) => objectiveRecordArchive.assertMutable(id),
  });
  const folderGrants = createFolderGrantStore();
  // channel은 createConsoleDataPaths가 release SSoT로 자체 감지한다(hook 서브프로세스·fallback과 동일 경로).
  // 플러그인 fleet 루트: 명시 dataDir → (FLEET_DATA_DIR 부재 시) 콘솔 슬롯 override → getFleetDataDir.
  // Fleet 데이터 루트는 fleet-cli·Desktop과 공유하는 전역 상태라 채널 분기는 적용하지 않는다.
  //
  // FLEET_DATA_DIR이 루트의 정식 소유자다(getFleetDataDir이 읽는다). 콘솔 슬롯 override를 루트로
  // 승격시키는 아래 폴백은 그 변수가 없던 시절의 하위호환 경로다 — 콘솔 슬롯만 지정하고 격리를
  // 기대하던 실행이 조용히 실사용자 루트로 돌아가지 않게 남겨 둔다. 루트가 명시되면 슬롯은
  // 슬롯일 뿐이므로 루트를 참칭해서는 안 된다.
  const consoleSlotOverride = process.env.FLEET_CONSOLE_DATA_DIR ?? process.env.FLEET_CONSOLE_DIR;
  const fleetDataDir = deps.dataDir
    ?? (process.env.FLEET_DATA_DIR === undefined ? consoleSlotOverride : undefined)
    ?? getFleetDataDir();
  const durablePaths = createConsoleDataPaths({ fleetDataDir: deps.dataDir });
  let serverId: string | null = null;
  const updateApply = deps.updateApply ?? createConsoleUpdateApplyService({ fleetDataDir, failureLogName: CONSOLE_FAILURE_LOG_FILE });
  const recordFailure = createConsoleFailureLog(durablePaths.dir);
  // Every long-lived child this instance starts on purpose (agent CLIs, the Computer Use broker) leads a group registered here.
  const ownedProcesses = deps.ownedProcesses ?? createOwnedProcessRegistry();
  const processesFor = (owner: `feature:${string}`) => ({
    spawnOwned(request) {
      const child = ownedProcesses.spawn({ ...request, env: request.env ?? process.env, owner });
      return Object.assign(child, { killGroup: (signal?: NodeJS.Signals) => ownedProcesses.killGroup(child, signal) });
    },
  } satisfies OwnedProcessPort);
  const updateCheck = deps.updateCheck ?? createConsoleUpdateCheckService({
    readRelease: () => release,
    onLookupFailure: (error) => recordFailure("update_check_failed", error),
  });
  const durableStateStore = createConsoleDurableStateStore({ paths: durablePaths });
  let ownership: ReturnType<typeof createCommodoreOwnership> | undefined;
  const archiveStorage = createObjectiveStorage({ directory: durablePaths.dir, stateStore: durableStateStore,
    owners: () => ownership?.objectives() ?? [],
    assertOwnerMutable: (id) => ownership?.assertWritable(id),
    prepareLegacyRegistry: (raw, source) => {
      ownership ??= createCommodoreOwnership(consoleFeaturePorts.paths);
      return prepareTheaterRegistryRetirement({ directory: durablePaths.dir, raw, source, ownership, workspaceHash });
    },
    migrateRegistrationAliases: (entries) => migrateCommodoreAliases(entries, { entities: ownership!.entities, issueForAlias: ownership!.issueForAlias }),
  });
  let stopForArchive: ((objectiveRecord: ObjectiveRecord) => Promise<void>) | null = null;
  let purgeCoreObjective: ((objectiveId: string) => void) | null = null;
  const consoleSettingsStore = createConsoleSettingsStore({ paths: durablePaths });
  const antigravityQuotaCache = createAntigravityQuotaCacheStore({ dataDir: durablePaths.dir });
  const avatarStore = createAvatarStore(durablePaths.dir);
  const conversationWorkbenchStore = createConversationWorkbenchStore(durablePaths.dir);
  // Agent 실행 옵션은 Console 설정 파일의 한 섹션이다. 옛 자리(Fleet 루트의 settings.json)는
  // 인스턴스를 가리지 않는 한 벌이었으므로 이 슬롯으로 한 번 승계한다.
  const agentOptions = createAgentOptionsService({ store: consoleSettingsStore, legacyDirs: [fleetDataDir] });
  const commodoreAgentSettings = createCommodoreAgentSettings(agentOptions);
  const tryServeStaticConsole = createStaticConsoleHandler(release.packageRoot, {
    getActiveTheme: () => consoleSettingsStore.load().general?.theme ?? "dark",
    // 개발 실행의 Desktop은 브라우저로도 화면을 볼 수 있게 둔다.
    desktopOnly: desktop !== null && !isDesktopDevelopmentEnvironment(),
  });
  const routeRegistry = new RouteRegistry();
  const upgradeRegistry = new UpgradeRegistry();
  // 리스너는 바인드 시점에 확정된다. 요청은 소켓의 로컬 주소로 자기 리스너를 찾고, 그
  // 리스너의 audience·Host·Origin만 통과 기준으로 삼는다.
  let listeners: readonly ListenerIdentity[] = [];
  let remoteServer: http2.Http2SecureServer | null = null;
  let remoteFingerprint: string | null = null;
  let remoteReconcile: Promise<void> = Promise.resolve();
  let remoteLastError: string | null = null;
  // 리스너와 수명을 같이한다 — 영속되는 값이 아니라 지금 열려 있는 문에 대한 계량이다.
  const remoteJoinGuard = createRemoteJoinGuard();
  let boundPort: number | null = null;
  /** 원격 세션마다 그 세션으로 입장한 응답·업그레이드 소켓. 세션이 끝나면 여기서 한꺼번에 닫는다. */
  // access는 아래에서 만든다. 묶기는 요청이 들어온 뒤에만 일어나므로 그때는 이미 있다.
  const remoteSessionBindings = createRemoteSessionBindings({ isLive: (handle) => access.isSessionLive(handle), onFailure: recordFailure });
  /** 원격 입장 판정이 요청마다 정한 세션. 오래 사는 채널이 그 요청이 입장한 세션을 나중에 다시 묻는 자리다. */
  const remoteRequestSessions = new WeakMap<http.IncomingMessage, string>();
  const access = createAccessRegistry({
    /**
     * 원격 세션이 끝나는 모든 길(회수·대체·언페어링·만료·리스너 종료)이 이 한 자리를 지난다.
     * 순서가 있다: 회수 안내를 실을 Objective 스트림을 먼저 우아하게 닫고, 그 세션이 남긴 셸 상태를
     * 잊고, 그 다음 그 세션으로 열린 나머지 연결(다른 SSE·채팅/터미널 WebSocket·진행 중 요청)을
     * transport에서 파기한다. 안내를 쓰고 끝낸 응답은 파기 대상에서 빠지므로 마지막 프레임이 잘리지 않는다.
     * 한 세션의 실패가 나머지 정리를 막지 않는다.
     */
    onSessionsEnded: (ended) => {
      for (const { handle, notice } of ended) {
        try { endSessionStreams(handle, notice); } catch (error) { recordFailure("session_stream_end_failed", error); }
        try { forgetShellOwner(handle); } catch (error) { recordFailure("session_shell_forget_failed", error); }
        try { remotePreview.forgetSession(handle); } catch (error) { recordFailure("remote_preview_forget_failed", error); }
        try { eventsTickets.invalidateForSession(handle); } catch (error) { recordFailure("events_ticket_invalidate_failed", error); }
        try { presenceHub.revokeSession(handle); } catch (error) { recordFailure("presence_session_revoke_failed", error); }
        try { remoteStreamTickets.invalidateForSession(handle); } catch (error) { recordFailure("remote_stream_ticket_invalidate_failed", error); }
        try { remoteStreamHub.forgetSession(handle); } catch (error) { recordFailure("remote_stream_forget_failed", error); }
        // 원격 세션이 끝나면 그 세션이 선언한 시청 맞춤만 걷고 다른 원격 세션의 맞춤은 유지한다.
        try { browserService.clearRemoteFitsForOwner(handle); } catch (error) { recordFailure("browser_remote_fit_clear_failed", error); }
        remoteSessionBindings.closeSession(handle);
        machineRelay.endViewer(handle);
      }
    },
  });
  /** 이 함대의 SSH·WSL 머신으로 가는 길. 짝지은 기기의 살아 있는 세션만 지나고, 중계로 들어온 요청은 더 멀리 가지 못한다. */
  const machineRelay = createMachineRelay({
    viewerOf: (req) => {
      const handle = remoteRequestSessions.get(req);
      const listener = listenerForRequest(req);
      if (handle === undefined || listener?.audience !== "remote" || isRelayedRequest(req)) return null;
      const session = access.resolveSession(readSessionCookie(req.headers, listener.port), "remote");
      return session?.handle === handle ? { handle, access: session.access } : null;
    },
    isManagingDesktop: (req) => isLoopbackListener(req) && isManagingDesktopProcess(req),
    isOriginAdmitted: (req) => req.headers.origin === undefined || isExactConsoleOrigin(req),
    onChanged: () => broadcastConsoleEvent(MACHINES_CHANGED_EVENT, {}, (subscriber) => subscriber.audience === "remote"),
    readJsonBody,
    writeJson,
  });
  const remoteIdentityStore = createRemoteIdentityStore(durablePaths.dir);
  const remoteHostStore = createRemoteHostStore(durablePaths.dir);
  const pairedDeviceStore = createPairedDeviceStore(durablePaths.dir);
  const remoteEndpointStore = createRemoteEndpointStore(durablePaths.dir);
  const executionApiCatalog: ApiCatalogEntry[] = [];
  let coreLaunchKinds: ObjectiveLaunchCatalogProvider = () => [];
  // 실행 기능이 서야 생긴다. 그 전의 별칭 고정은 받은 값을 돌려준다.
  let runtimeHomes: Awaited<ReturnType<typeof startConsoleExecution>>["homes"] | undefined;
  let ensureClaudeNativeModels: (() => Promise<void>) | undefined;
  let resolveClaudeExecutable: (() => Promise<string | undefined>) | undefined;
  let readModelCompactCeiling: Awaited<ReturnType<typeof startConsoleExecution>>["readModelCompactCeiling"] | undefined;
  let readCatalogProviderStatuses: Awaited<ReturnType<typeof startConsoleExecution>>["readProviderStatuses"] | undefined;
  let attachmentsForPlugin: Awaited<ReturnType<typeof startConsoleExecution>>["attachmentsForPlugin"] | undefined;
  const executionCleanupCallbacks = new Set<() => void | Promise<void>>();
  const pluginLaunchCatalogProviders = new Map<string, ObjectiveLaunchCatalogProvider[]>();
  const featureCleanupCallbacks = new Set<() => void | Promise<void>>();
  const pluginEventListeners = new Map<string, Set<(payload: unknown) => void>>();
  const experimentListeners = new Set<(settings: ConsoleExperimentSettings) => void>();
  const consoleEventSubscribers = new Set<ConsoleEventSubscriber>();
  const eventsTickets = createEventsTicketRegistry();
  const PRESENCE_CONGESTION_BUFFERED_BYTES = 256 * 1024;
  const WORLD_PRESENCE_ROOM_ID = "main";
  const WORLD_PRESENCE_MAILBOX_ID = "main";
  const WORLD_STATIC_SIGNPOSTS = new Set(["guild-hall", "roundtable", "campfire", "notice-board"]);
  let theWorldPresenceMounted = false;
  let theWorldPresenceEnabled = false;
  function isLivePresenceCommodore(id: string): boolean {
    return Boolean(ownership && !ownership.isDeleting(id) && ownership.entities.ids().includes(id));
  }
  function presenceObjectiveOwner(id: string): string | null {
    const owner = objectiveRecords.get(id)?.commodoreId ?? archiveStorage.pendingBoardOwner(id);
    return owner && isLivePresenceCommodore(owner) ? owner : null;
  }
  function isTheWorldPresenceViewable(context: PresenceConnectionContext): boolean {
    return (
      context.isLive()
      && context.access !== "monitoring"
      && theWorldPresenceMounted
      && theWorldPresenceEnabled
      && Boolean(ownership)
    );
  }
  function isLiveWorldPresenceSignpost(signpostId: string): boolean {
    if (WORLD_STATIC_SIGNPOSTS.has(signpostId)) return true;
    const dot = signpostId.indexOf(".");
    if (dot <= 0 || dot === signpostId.length - 1) return false;
    const prefix = signpostId.slice(0, dot);
    const entityId = signpostId.slice(dot + 1);
    switch (prefix) {
      case "village":
      case "commodore":
        return isLivePresenceCommodore(entityId);
      case "commander":
      case "member":
        return presenceObjectiveOwner(entityId) !== null;
      default:
        return false;
    }
  }
  const presenceHub = createPresenceHub({
    canViewTarget: (context, target) => {
      if (!context.isLive()) return false;
      const parsed = parsePresenceTarget(target);
      if (!parsed) return false;
      switch (parsed.kind) {
        case "objective":
          return presenceObjectiveOwner(parsed.objectiveId) !== null;
        case "board":
          return parsed.boardId === "unified" || isLivePresenceCommodore(parsed.boardId);
        case "review-queue":
          return parsed.scopeId === "all" || parsed.scopeId === "unified" || isLivePresenceCommodore(parsed.scopeId);
        case "conversation":
          if (parsed.scope === "commander") return isLivePresenceCommodore(parsed.conversationId);
          // Group conversations are verified only on activity target transitions and cleared on taskforce-removed.
          try { return Boolean(commodore?.taskforce.read(parsed.conversationId)); }
          catch { return false; }
        case "browser-tab":
          if (context.audience === "remote" && context.access !== "full") return false;
          if (context.kind === "ios" || context.kind === "android") return false;
          return browserService.canViewPresenceTab(parsed.tabId, parsed.pageEpoch);
        case "world-room":
          return isTheWorldPresenceViewable(context) && parsed.roomId === WORLD_PRESENCE_ROOM_ID;
        case "world-mailbox":
          return isTheWorldPresenceViewable(context) && parsed.mailboxId === WORLD_PRESENCE_MAILBOX_ID;
      }
    },
    canUseAnchor: (context, target, anchor) => {
      const parsedTarget = parsePresenceTarget(target);
      const parsedAnchor = parsePresenceAnchor(anchor);
      if (!parsedTarget || !parsedAnchor) return false;
      if (parsedTarget.kind === "board" && parsedAnchor.kind === "card") {
        const owner = presenceObjectiveOwner(parsedAnchor.cardId);
        return owner !== null && (parsedTarget.boardId === "unified" || owner === parsedTarget.boardId);
      }
      if (parsedTarget.kind === "browser-tab") {
        if (parsedAnchor.kind !== "viewport") return false;
        if (context.audience === "remote" && context.access !== "full") return false;
        if (context.kind === "ios" || context.kind === "android") return false;
        return browserService.canViewPresenceTab(parsedTarget.tabId, parsedTarget.pageEpoch);
      }
      if (parsedTarget.kind === "world-room") {
        return (
          isTheWorldPresenceViewable(context)
          && parsedTarget.roomId === WORLD_PRESENCE_ROOM_ID
          && parsedAnchor.kind === "signpost"
          && isLiveWorldPresenceSignpost(parsedAnchor.signpostId)
        );
      }
      if (parsedTarget.kind === "world-mailbox") return false;
      return true;
    },
  });
  const remoteStreamTickets = createRemoteStreamTicketRegistry();
  const remoteStreamHub = new RemoteStreamHub({ onFailure: recordFailure });
  let lastBroadcastPreviewViewers = 0;
  function currentRemotePreviewViewers(): number {
    return remotePreview.viewers() + remoteStreamHub.distinctSessions("computer-use");
  }
  function broadcastRemotePreviewViewers(): void {
    const count = currentRemotePreviewViewers();
    if (count === lastBroadcastPreviewViewers) return;
    lastBroadcastPreviewViewers = count;
    broadcastConsoleEvent(REMOTE_PREVIEW_VIEWERS_EVENT, { count }, receivesRemotePreviewViewers);
  }
  /**
   * 원격 미리보기(결정 8cd1a62d) — 호스트 Desktop이 올린 정지 화면 최신 1장을 메모리에만 들고 원격 full 화면에 나눠 준다.
   * 받아 가는 세션 수가 바뀌면 로컬 Desktop에만 알려, 아무도 보지 않을 때는 뽑지도 올리지도 않게 한다.
   */
  const remotePreview = new RemotePreviewHub({
    onViewersChanged: () => broadcastRemotePreviewViewers(),
  });
  const desktopThemeSseSubscribers = new Map<http.ServerResponse, string | null>();
  /** 지금 Windows 캡션 버튼 바탕을 투명으로 띄워 둔 셸 주인('local' 또는 원격 세션 핸들). */
  const desktopTransparentOverlayOwners = new Set<string>();
  /**
   * 셸 자신의 갱신 — 상태는 셸이 게시하고 창이 읽으며, 명령은 창이 보내고 셸이 읽는다. 두 방향 모두
   * 소유자별로 갈라 담는다. 원격 Desktop이 붙어 있으면 두 창은 서로 다른 기계의 앱을 말하고 있다.
   */
  const desktopShellUpdateCommandSseSubscribers = new Map<http.ServerResponse, string>();
  /** 창 조작 명령 구독 — 응답마다 그 셸의 주인. 명령은 걸어 두지 않으므로 지금 붙은 셸만 듣는다. */
  const desktopWindowCommandSseSubscribers = new Map<http.ServerResponse, string>();
  /**
   * 관리하지 않는 Desktop 의 브라우저 투영 구독.
   * `fullDesktop` 은 접속 당시의 원격 Electron full 세션이고, 조작 자격은 셸 능력을 매 프레임에 다시 본다.
   */
  const browserViewerSseSubscribers = new Map<http.ServerResponse, { readonly fullDesktop: boolean; readonly owner: string | null; last: string }>();
  /** 셸의 브라우저 스냅샷 구독 — 관리 Desktop 만 `"manager"` 로 붙는다. */
  const desktopBrowserSseSubscribers = new Map<http.ServerResponse, DesktopBrowserSseSubscriber>();
  /** 루프백 Desktop 셸이 관리 창으로 증명되었는가. 증명 없는 루프백 게시가 오면 풀린다. */
  let managingShellProven = false;
  /**
   * Objective 브라우저의 엔진 — 창을 든 Fleet Desktop 안의 실제 Chromium 뷰. 어느 Desktop 이 이 콘솔을 보든(이 기계의
   * 창이든, 원격에서 건너온 창이든) 붙을 수 있고, 뷰는 그중 호스트 하나의 창에만 산다. 호스트가 아닌 셸은 빈 스냅샷을
   * 받는다 — 그 창에는 뷰가 없어야 한다.
   */
  const desktopEngine: DesktopEngine = new DesktopEngine({
    ...createDesktopBrowserSsePublisher({
      subscribers: desktopBrowserSseSubscribers,
      encodeSseData,
      snapshot: () => desktopEngine.snapshot(),
      beforePublish: settleRemoteExpiry,
    }),
    log: (message) => process.stdout.write(`[fleet-browser] ${message}\n`),
  });
  const pluginSseChannels = new Set<string>();
  // 브라우저로 나가는 사건만 거르는 채널별 투영 — in-process 구독자는 원래 사건을 받는다.
  const pluginSseProjections = new Map<string, (payload: unknown) => unknown | null>();
  let commodore: CommodoreFeature | null = null;
  let objectives: ObjectivesFeature | null = null;
  let releaseObjectivesBoard: (() => void) | null = null;

  function publishPluginEvent(channel: string, payload: unknown, isolateListeners = false): void {
    for (const listener of pluginEventListeners.get(channel) ?? []) {
      if (!isolateListeners) listener(payload);
      else try { listener(payload); } catch (error) { recordFailure("objectiveRecord_lifecycle_listener_failed", error); }
    }
    // 브라우저로 나가는 것은 플러그인이 명시적으로 올린 채널뿐이다. 모든 in-process
    // 이벤트를 흘리면 서버 내부 채널이 그대로 브라우저 계약이 되고, 그중 하나는
    // 언젠가 민감한 필드를 싣는다.
    if (!pluginSseChannels.has(channel) || consoleEventSubscribers.size === 0) return;
    const project = pluginSseProjections.get(channel);
    const projected = project ? project(payload) : payload;
    if (projected === null) return;
    broadcastConsoleEvent(channel, projected);
  }
  const deletionCoordinator = createDeferredDeletionCoordinator({
    objectiveRecords,
    save: saveDurableState,
    assertOwnerMutable: (id) => ownership?.assertWritable(id),
    archives: () => archiveStorage.entries(),
    assertMutable: (id) => objectiveRecordArchive.assertMutable(id),
    beforePurge: (purged, tombstone) => {
      if (!purgeCoreObjective) throw new ObjectiveArchiveError(503, "archive_recovery_required");
      for (const objectiveRecord of purged.flatMap(archiveSessionNodes)) purgeCoreObjective(objectiveRecord.id);
      if (tombstone.kind === "theater") commodoreAgentSettings.purge(tombstone.targetId);
    },
    // 삭제·복원은 화면 사건이기도 하다. 누른 창은 스스로 다시 조회하지만 다른 창과 에이전트가 닫은
    // 경우는 이 스트림이 유일한 길이다 — 안 흘리면 그 Objective 은 다음 재수화까지 화면에 남는다.
    // in-process 채널은 전체 노드를 싣기에 그대로 내보내지 않고, 제거는 id 만·복원은 정화된 DTO 로 낸다.
    publish: (channel, payload) => {
      if (channel === "objective:purged") { objectiveRecordArchive.flushEvents(); return; }
      publishPluginEvent(channel, payload);
      const event = payload as { readonly objectiveId?: unknown; readonly objectiveRecord?: unknown };
      if (channel === OBJECTIVE_DELETED_EVENT_CHANNEL && typeof event.objectiveId === "string") broadcastObjectiveRemoved(event.objectiveId);
      else if (channel === OBJECTIVE_RESTORED_EVENT_CHANNEL && event.objectiveRecord && typeof event.objectiveRecord === "object") {
        const objectiveRecord = event.objectiveRecord as ObjectiveRecord;
        // 복원된 자식은 내부 수명 이벤트만 낸다. 화면은 부모의 sessions에서 파생한다.
        if (!objectiveRecord.parentObjectiveId) broadcastObjectiveChanged(objectiveRecord);
      }
    },

  });
  const pendingClusterRemoved = new Set<string>();
  const objectiveRecordArchive = createObjectiveArchiveCoordinator({
    objectiveRecords, storage: archiveStorage,
    assertOwnerMutable: (id) => ownership?.assertWritable(id),
    snapshot: () => snapshotDurableState(deletionCoordinator.list()),
    canAccessObjective: (root) => {
      const ownerDir = ownership?.entities.dirOf(root.commodoreId);
      if (!ownerDir || typeof root.cwd !== "string" || !path.isAbsolute(root.cwd)) return false;
      // 저장된 목표의 고정 cwd만 복원한다. 다른 사령관의 현재 폴더 목록은 권한이 아니다.
      try { return fs.realpathSync.native(root.cwd) === root.cwd && fs.statSync(root.cwd).isDirectory(); }
      catch { return false; }
    },
    pendingDeletion: (id) => deletionCoordinator.hasPendingObjective(id),
    stop: async (objectiveRecord) => {
      if (!stopForArchive) throw new ObjectiveArchiveError(503, "archive_stop_failed");
      await stopForArchive(objectiveRecord);
    },
    use: async (id, intent) => {
      // 세션은 채팅으로 복원되므로 복원·열기·활성화는 모두 같은 reveal 로 알린다.
      if (intent === "resume" || intent === "open" || intent === "activate") publishPluginEvent("objective:reveal", { objectiveId: id, reason: "", at: Date.now() });
    },
    readRetentionDays: () => readArchiveRetentionDays(consoleSettingsStore.load().general?.archiveRetentionDays),
    publish: (event) => {
      // 후속 전이가 끝난 복원 사건으로 지운 목표를 다시 방송하지 않는다.
      if (event.channel === "objective:restored" && !event.objectiveRecord) return;
      const restored = new Map(event.objectiveRecord ? archiveSessionNodes(event.objectiveRecord).map((node) => [node.id, node]) : []);
      const ids = event.channel === "objective:restored" ? [...restored.keys()] : [event.objectiveId, ...event.sessionIds];
      for (const id of ids) {
        if (event.channel === "objective:purged") {
          if (!purgeCoreObjective) throw new ObjectiveArchiveError(503, "archive_recovery_required");
          purgeCoreObjective(id);
        }
        publishPluginEvent(event.channel, { eventId: `${event.eventId}:${id}`, objectiveId: id, theaterId: event.theaterId, pluginId: null, type: "agent",
          ...(event.channel === "objective:restored" ? { objectiveRecord: restored.get(id) } : {}) }, true);
        if (event.channel === "objective:archived") pendingClusterRemoved.add(id);
      }
    },
    publishChanged: publishArchiveChanged,
  });
  for (const channel of ["objective:archive-changed", "objective:cluster-changed", "objective:purged"]) pluginSseChannels.add(channel);
  // 플러그인 capability는 기존 boolean 표면을 유지하되 실제 삭제는 receipt coordinator가 소유한다.
  function deleteObjectiveForPlugin(objectiveId: string): boolean {
    if (objectiveRecords.getChild(objectiveId)) return false;
    return deletionCoordinator.deleteObjective(objectiveId) !== null;
  }
  const chatHistory = createChatHistoryStore({ consoleDataDir: durablePaths.dir, resolveObjective: objectiveRecords.get });
  const childHistoryCleanup = new Set<Promise<void>>();
  function deleteChildForPlugin(id: string, requesterPluginId?: string): boolean {
    const found = objectiveRecords.getChild(id);
    if (!found) return false;
    // 자식 삭제 뒤에는 부모를 찾을 수 없다. 좌표만 먼저 잡고 저장 실패 시에는 기록도 그대로 둔다.
    const removeHistory = chatHistory.prepareRemoval(id);
    const before = objectiveRecords.list();
    // 요청 플러그인이 없는 호출은 코어 실행 호스트의 롤백·정리뿐이다 — feature 표면은 조합이 늘 호출 소유자를 묶는다.
    if (!objectiveRecords.deleteChild(id, requesterPluginId)) return false;
    try { saveDurableState(deletionCoordinator.list()); } catch (error) { objectiveRecords.replace(before); throw error; }
    const cleanup = removeHistory().catch((error) => recordFailure("child_history_cleanup_failed", error));
    childHistoryCleanup.add(cleanup);
    void cleanup.finally(() => childHistoryCleanup.delete(cleanup));
    publishPluginEvent(OBJECTIVE_DELETED_EVENT_CHANNEL, { objectiveId: id, pluginId: null, type: "agent" });
    publishPluginEvent("objective:purged", { objectiveId: id, pluginId: null, type: "agent" });
    broadcastObjectiveChanged(objectiveRecords.get(found.parent.id)!);
    return true;
  }
  /**
   * 셸의 집 주소를 되돌려 받을 자격은 그것을 게시한 창에만 있다.
   *
   * 이 값은 루프백 주소다. 다른 사람의 화면에 흘러가면 거기서는 그 사람의 기계를 가리키고,
   * 같은 포트를 쓰는 전혀 다른 콘솔로 데려간다. 그래서 게시한 세션(원격) 또는 루프백 요청
   * 자신(local)에게만 되돌려 준다.
   *
   * 소유자별로 나눠 담는다. 한 칸만 두면 마지막에 게시한 창이 앞의 것을 지우므로, 원격 Desktop이
   * 붙는 순간 이 기계 앞 사람의 집 주소가 사라져 호스트 스위처에서 Home이 없어진다 — 두 창은
   * 서로 다른 기계를 가리키고 있어 덮어쓸 관계가 아니다.
   */
  const desktopShellsByOwner = new Map<string | "local", DesktopShellSnapshot>();
  const desktopShellUpdatesByOwner = new Map<string | "local", DesktopShellUpdateSnapshot>();
  /**
   * 걸어 둔 명령은 붙는 구독자마다 다시 들려주므로 시효가 있어야 한다 — 없으면 한참 뒤에 붙은 셸이
   * 사용자가 잊은 명령으로 앱을 재시작한다. Console 위임 요청과 같은 이유, 같은 시효다.
   */
  const desktopShellUpdateCommandsByOwner = new Map<string | "local", { readonly snapshot: DesktopShellUpdateCommandSnapshot; readonly at: number }>();
  // 창을 들고 있는 Desktop이 게시하는 호스트 목록. 브라우저 단독이면 비어 있다.
  let unsubscribeUpdateCheckChanges = updateCheck.onChange?.(() => {
    broadcastUpdateAvailable();
  }) ?? null;
  const mcpHttp = createMcpHttpTransport(() => consoleFeaturePorts.server.origin());
  const consoleAgentOwners = new Set<string>();
  const consoleControl = createConsoleControl({ legacyAutomationScope: (theaterId) => {
    const owners = ownership?.legacyOwners(theaterId) ?? [];
    const commodoreId = owners.length === 1 ? owners[0]! : null;
    const root = commodoreId ? ownership?.theaterPath(commodoreId, theaterId) : null;
    return commodoreId && root ? { commodoreId, theaterId: workspaceHash(root) } : null;
  }, pluginAvailable: (pluginId) => consoleAgentOwners.has(pluginId), directory: path.join(durablePaths.dir, "console-use"), objectiveRecords: () => objectiveRecords.list(), resolveObjective: objectiveRecords.get, theaters: (commodoreId) => ownership?.theaterSummaries(commodoreId).map((row) => ({ id: row.theaterId, name: row.label })) ?? [] });
  /**
   * 사용 컨텍스트 — 자식 세션은 루트의 브라우저·허용·기기·화면공유를 함께 쓴다. 세 사용 도구와 턴 종료 훅이 같은 객체를 포트로 받는다.
   * 열린 턴은 Console 제어의 관측(활동 축)으로 읽는다: PTY·Chat 두 어댑터가 같은 축에 쓰는 유일한 자리이고, 입력을 기다리는 턴(awaiting)도
   * 아직 끝나지 않은 턴이다. 관측을 모르면(unknown) 열린 턴으로 치지 않는다 — 허가는 더 일찍 걷히는 쪽으로 틀린다.
   */
  const useContext = createUseContext({
    get: objectiveRecords.get,
    turnOpen: (objectiveId) => { const activity = consoleControl.observe(objectiveId)?.activity; return activity === "running" || activity === "awaiting"; },
  });
  // 화면의 주인은 목표(objectiveId)이거나 사령관 자신의 세션(commodoreId)이다 — 소유자 종류는 ownerKind 가 구분하고, 사령관 소유일 때 objectiveId 는 null 이다.
  // 목표가 실제 사령관 소속이면 commodoreId 에 그 사령관을 싣고, 사령관이 없거나 삭제 중이면 null 로 둔다.
  interface ComputerCaptureEntry {
    readonly owner: string;
    readonly id: string;
    readonly offscreen: boolean | null;
    readonly minimized: boolean;
    readonly pid: number;
    readonly windowId: number;
    readonly processStartedAt: number;
    readonly title: string;
    readonly ownerKind: "objective" | "commodore";
    readonly objectiveId: string | null;
    readonly commodoreId: string | null;
    readonly actor: string;
  }
  const computerCaptureTargets = new Map<string, ComputerCaptureEntry>();
  const computerCaptureTargetById = (id: string): ComputerCaptureEntry | null => {
    for (const entry of computerCaptureTargets.values()) if (entry.id === id) return entry;
    return null;
  };
  const liveCaptureCommodoreId = (id: string | null | undefined): string | null =>
    typeof id === "string" && id.length > 0 && !ownership?.isDeleting(id) && ownership?.entities.dirOf(id) != null ? id : null;
  const resolveCaptureOwner = (owner: string): {
    readonly ownerKind: "objective" | "commodore";
    readonly objectiveId: string | null;
    readonly commodoreId: string | null;
    readonly actor: string;
  } | null => {
    const objectiveId = computerUseMcp.objectiveIdForOwner(owner);
    // 사령관 자신의 세션이 잡은 기기 — 목표가 아니라 사령관 id 로 따로 푼다(browserCommodores 와 같은 자리).
    const directCommodoreId = !objectiveId ? computerUseMcp.commodoreIdForOwner(owner) : null;
    // 공유 컨텍스트에서는 화면의 주인(objectiveId)이 루트이고, 지금 조작하는 참가자(actor)는 따로 싣는다. 사령관의 조작자는 사령관 자신이다.
    const actor = computerUseMcp.actorForOwner(owner) ?? objectiveId ?? directCommodoreId;
    const objectiveRecord = objectiveId ? objectiveRecords.get(objectiveId) : null;
    const objectiveOwned = Boolean(objectiveRecord);
    const liveDirectCommodoreId = liveCaptureCommodoreId(directCommodoreId);
    const commodoreOwned = Boolean(liveDirectCommodoreId);
    if (!actor || (!objectiveOwned && !commodoreOwned)) return null;
    if (objectiveOwned) {
      return {
        ownerKind: "objective",
        objectiveId,
        commodoreId: liveCaptureCommodoreId(objectiveRecord?.commodoreId),
        actor,
      };
    }
    return {
      ownerKind: "commodore",
      objectiveId: null,
      commodoreId: liveDirectCommodoreId,
      actor,
    };
  };
  const COMPUTER_CAPTURE_STATE_EVENT = "computer-capture:state";
  let computerCaptureWatch: ReturnType<typeof setTimeout> | null = null;
  let computerCaptureWatchImmediate = false;
  let lastComputerCaptureSnapshot: string | null = null;
  /**
   * 컴퓨터 사용 헬퍼는 이 Console을 관리하는 Desktop이 띄운다. Console은 헬퍼 경로 env를 읽지 않고 직접 띄우지 않는다.
   * 조작되는 기기는 언제나 그 Desktop의 기기다 — 홈은 같은 기기, WSL Console은 그 Windows 기기다.
   * hello가 오기 전의 예상 OS: linux Console을 관리하는 Desktop은 WSL을 연 Windows다(리눅스 Desktop이면 hello가 바로잡는다).
   */
  const computerUseRelay = createComputerUseRelayHub({
    managed: desktop !== null && desktop.owner.kind === "desktop",
    expectedPlatform: process.platform === "darwin" || process.platform === "win32" ? process.platform : process.platform === "linux" ? "win32" : null,
    browserConnected: () => desktopEngine.connected && desktopEngine.currentHost === "manager",
  });
  featureCleanupCallbacks.add(() => computerUseRelay.dispose());
  const computerUsePlatform = createFleetComputerUsePlatform(computerUseRelay);
  const computerUse = new ComputerUseService({
    relay: computerUseRelay,
    onCaptureTargets: (targets) => {
      const next = new Map<string, ComputerCaptureEntry>();
      for (const target of targets) {
        const resolved = resolveCaptureOwner(target.owner);
        if (!resolved) {
          const objectiveId = computerUseMcp.objectiveIdForOwner(target.owner);
          const commodoreId = !objectiveId ? computerUseMcp.commodoreIdForOwner(target.owner) : null;
          const actor = computerUseMcp.actorForOwner(target.owner) ?? objectiveId ?? commodoreId;
          const objectiveOwned = Boolean(objectiveId && objectiveRecords.get(objectiveId));
          const commodoreOwned = Boolean(liveCaptureCommodoreId(commodoreId));
          // 사유 이름은 그대로 두고, 사령관 소유 호출이 풀리지 않은 경우만 진단 필드로 가른다.
          logComputerCapture({ captureReason: "objectiveRecord_unresolved", objectiveRecordResolved: objectiveOwned, actorResolved: Boolean(actor), ...(commodoreId ? { ownerKind: "commodore", commodoreResolved: commodoreOwned } : {}) });
          continue;
        }
        const existing = computerCaptureTargets.get(target.owner);
        if (
          existing
          && existing.pid === target.pid
          && existing.windowId === target.windowId
          && existing.processStartedAt === target.processStartedAt
          && existing.ownerKind === resolved.ownerKind
          && existing.objectiveId === resolved.objectiveId
          && existing.commodoreId === resolved.commodoreId
        ) {
          next.set(target.owner, { ...existing, title: target.title, actor: resolved.actor });
        } else {
          next.set(target.owner, {
            owner: target.owner,
            pid: target.pid,
            windowId: target.windowId,
            processStartedAt: target.processStartedAt,
            title: target.title,
            ownerKind: resolved.ownerKind,
            objectiveId: resolved.objectiveId,
            commodoreId: resolved.commodoreId,
            actor: resolved.actor,
            id: crypto.randomUUID(),
            offscreen: null,
            minimized: false,
          });
        }
      }
      computerCaptureTargets.clear();
      for (const [owner, entry] of next) computerCaptureTargets.set(owner, entry);
      broadcastComputerCapture();
      watchComputerCapture([...computerCaptureTargets.values()].some((entry) => entry.offscreen === null));
    },
    platform: computerUsePlatform,
    onFailure: recordFailure,
    diagnostic: (event) => (event.outcome === "unknown" || (event.outcome === "error" && event.error !== "computer_use_app_closed") ? process.stderr : process.stdout).write(`[fleet-computer-use] ${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`),
    enabled: () => readExperimentSettings({ load: consoleSettingsStore.readSnapshot }).computerUse,
    onActiveOwnerChange: () => scheduleObjectiveUseBroadcast(),
  });
  // 관리 Desktop이 끊기면 그 기기의 헬퍼는 이미 죽었다. 잡고 있던 기기를 놓아 캡처·사용 표식도 함께 걷는다.
  computerUseRelay.onChange(() => { if (computerUseRelay.hello() === null && computerUse.activeOwner() !== null) computerUse.stopDetached(); });
  // 패널 안 허용 요청 — 컴퓨터 사용 브로커. 메모리 전용이라 재시작하면 비어 있다.
  // 컴퓨터 사용 허용의 기록은 승인 코어다. 브로커는 그 장부가 생긴 뒤에야 붙잡힌 호출을 넘긴다.
  let computerLedger: ComputerUseLedger | null = null;
  const useRequests = createUseRequestBroker({ onChange: () => scheduleObjectiveUseBroadcast(), computerLedger: () => computerLedger });
  // 승인 코어는 사령관 블록 밖이다. 컴퓨터 사용과 사령관이 같은 객체를 받고, 타입은 각 기능이 등록한다.
  const approvals = createApprovalCore({
    filePath: path.join(durablePaths.dir, "approvals", "requests.json"),
    onChange: (snapshot) => { publishPluginEvent(APPROVAL_CHANNEL, snapshot); scheduleObjectiveUseBroadcast(); },
  });
  pluginSseChannels.add(APPROVAL_CHANNEL);
  // 끝난 요청은 스냅숏에 남기지 않는다. 화면의 한 줄 알림은 이 사건 한 번이고, 다시 붙을 때 다시 보내지 않는다.
  pluginSseChannels.add(APPROVAL_NOTICE_CHANNEL);
  const stopApprovalNotices = approvals.subscribeSettled((record) => { publishPluginEvent(APPROVAL_NOTICE_CHANNEL, record); });
  featureCleanupCallbacks.add(() => { stopApprovalNotices(); approvals.dispose(); });
  // 기능 포트는 이 아래서 조립된다. 승인 라우트의 계속 허용은 예전 라우트와 같은 patch(저장·방송)를 타야 한다.
  let patchObjectiveRecord: ConsoleHostPorts["objectiveRecords"]["patch"] | null = null;
  const computerUseApprovals = bindComputerUseApprovals({
    core: approvals,
    experimentEnabled: () => readExperimentSettings(consoleSettingsStore).computerUse,
    language: () => { const value = consoleSettingsStore.load().general?.language; return value === "en" || value === "ko" ? value : null; },
    read: (id) => objectiveRecords.get(id) ?? null,
    patch: (id, input) => {
      if (!patchObjectiveRecord) throw new Error("objective_records_unavailable");
      patchObjectiveRecord(id, input);
    },
  });
  computerLedger = computerUseApprovals.ledger;
  featureCleanupCallbacks.add(() => computerUseApprovals.dispose());
  const computerUseMcp = createComputerUseMcpHost({
    transport: mcpHttp.transport,
    onFailure: recordFailure,
    service: computerUse,
    requests: useRequests,
    objectiveRecords: () => objectiveRecords.list(),
    resolveObjective: objectiveRecords.get,
    useContext: useContext.resolve,
    onActorChange: () => scheduleObjectiveUseBroadcast(),
    experimentEnabled: () => readExperimentSettings(consoleSettingsStore).computerUse,
    language: () => { const value = consoleSettingsStore.load().general?.language; return value === "en" || value === "ko" ? value : null; },
  });
  const browserService = new BrowserService({
    enabled: () => true,
    availability: browserAvailability,
    log: (message) => process.stdout.write(`[fleet-browser] ${message}\n`),
    desktop: desktopEngine,
    onPresenceTargetInvalidated: (target) => presenceHub.invalidateTarget(target),
    defaultProfile: {
      // 미기동 Browser의 실패 정리도 상태를 읽는다. lock 패자의 정리가 설정 승계를 쓰면 안 된다.
      read: () => consoleSettingsStore.readSnapshot().browser?.defaultProfile ?? null,
      write: (profile) => { consoleSettingsStore.update((current) => ({ ...current, browser: { ...current.browser, defaultProfile: profile } })); },
    },
    objectiveCommodore: (id) => objectiveRecords.get(id)?.commodoreId ?? null,
    // 각 사령관의 스페이스를 이름으로 구별한다. 디폴트 스페이스는 셸의 기본 낱말을 쓴다.
    spaceLabel: (_browserId, spaceId) => {
      const commodoreId = commodoreOfBrowserSpace(spaceId);
      if (!commodoreId) return "";
      try { return commodore?.label(commodoreId) ?? ""; } catch { return ""; }
    },
    // 각 사령관 스페이스의 실제 Console 몽글 아바타(base·tone). state() 1회당 avatars.json을 최대 한 번만 읽는다.
    spaceAvatars: (_browserId, spaceIds) => {
      const commodoreSpaces: Array<readonly [string, string]> = [];
      for (const spaceId of spaceIds) {
        const commodoreId = commodoreOfBrowserSpace(spaceId);
        if (commodoreId) commodoreSpaces.push([spaceId, commodoreId]);
      }
      if (commodoreSpaces.length === 0) return {};
      try {
        const book = avatarStore.load().avatars;
        const out: Record<string, { readonly base: number; readonly tone: typeof book[string]["tone"] }> = {};
        for (const [spaceId, commodoreId] of commodoreSpaces) {
          const look = book[commodoreAvatarKey(commodoreId)];
          if (look) out[spaceId] = { base: look.base, tone: look.tone };
        }
        return out;
      } catch {
        return {};
      }
    },
    // 에이전트 커서에 붙는 이름 — 제독·사령관 세션은 각 이름, Objective 세션(지휘관·구성원)은 그 세션의 표시 이름이다.
    actorLabel: (participantId) => {
      try {
        if (participantId === `admiral-session:${ADMIRAL_BROWSER_SCOPE_ID}`) {
          return consoleSettingsStore.load().general?.language === "ko" ? "제독" : "Admiral";
        }
        const scope = /^commodore-session:(.+)$/u.exec(participantId)?.[1];
        const commodoreId = scope ? commodoreOfBrowserSpace(scope) : null;
        if (commodoreId) return commodore?.label(commodoreId) ?? "";
        const title = objectiveRecords.get(participantId)?.title;
        return typeof title === "string" ? title : "";
      } catch { return ""; }
    },
    // 사령관마다 스페이스가 하나 선다 — 사이드바와 같은 순서로, 지워지는 중인 사령관은 뺀다.
    commodores: () => {
      try { return (commodore?.commodoreIds() ?? ownership?.entities.ids() ?? []).filter((id) => !ownership?.isDeleting(id)); } catch { return []; }
    },
    // F1: 파일 업로드 허용 루트 — 대상 Theater 작업 디렉터리(ownership.theaterPath, 재기동 후 복원된 board.theaterId 포함)와 현재 Objective의 shared/ 디렉터리만 허용한다.
    allowedUploadRoots: (caller) => resolveBrowserAllowedUploadRoots(caller, {
      objectiveRecord: (id) => objectiveRecords.get(id),
      findBoard: (recordId, participantId) => objectives?.listAll().find((entry) => entry.id === recordId || entry.members.some((member) => member.id === participantId)) ?? null,
      isDeletingCommodore: (commodoreId) => ownership?.isDeleting(commodoreId) ?? false,
      theaterPath: (commodoreId, theaterId) => ownership?.theaterPath(commodoreId, theaterId) ?? null,
      theaterSummaries: (commodoreId) => ownership?.theaterSummaries(commodoreId) ?? [],
      boardDirectory: (commodoreId) => archiveStorage.board.directory(commodoreId),
    }),
  });
  // 관리 Desktop 의 relay 본문에 실린 select·권한·비밀번호 프롬프트를 투영에 반영한다.
  // desktop-engine 은 그 필드를 보관하지 않으므로, 호스트가 올린 본문만 서비스로 넘긴다.
  {
    const relayToEngine = desktopEngine.relay.bind(desktopEngine);
    desktopEngine.relay = (owner, body) => {
      relayToEngine(owner, body);
      if (owner === desktopEngine.currentHost) browserService.noteRemotePrompts(body);
    };
  }
  /**
   * 브라우저 상태는 Objective 스트림을 함께 탄다 — 패널이 자기 스트림을 따로 열면 그 연결이 화면의 연결 예산
   * (origin 당 여섯)을 먹고, 다 차는 순간 그 화면에서 나가는 모든 요청이 조용히 큐에 갇힌다.
   * 네이티브 뷰 페이지(objective-browser)만 빼고, Desktop·웹·모바일·원격 구독자에게 각자의 surfaceMode 를 실어 보낸다.
   */
  browserService.onState((state) => {
    // driving 이 바뀌면 objective-use 의 browser 배열이 바뀐다 — 스냅샷을 다시 흘린다(변한 게 없으면 스킵).
    scheduleObjectiveUseBroadcast();
    broadcastBrowserState(state);
    broadcastBrowserViewer();
  });
  const BROWSER_AVAILABILITY_EVENT = "browser:availability";
  browserService.onAvailability((notice) => {
    broadcastBrowserViewer();
    if (consoleEventSubscribers.size === 0) return;
    for (const subscriber of [...consoleEventSubscribers]) {
      if (subscriber.client === "objective-browser") continue;
      writeConsoleEvent(subscriber, BROWSER_AVAILABILITY_EVENT, { available: notice.available, reason: notice.reason, executionHost: notice.executionHost, surfaceMode: surfaceModeOf(subscriber) });
    }
  });
  // 스크린샷은 Console 호스트에 놓인다 — 뷰를 그리는 Desktop 은 원격일 수 있어도 도구를 부르는 에이전트는
  // 언제나 이 기계에서 돌기 때문이다.
  const browserScreenshots = createBrowserScreenshotStore({
    dataDir: durablePaths.dir,
    log: (message) => process.stdout.write(`[fleet-browser] ${message}\n`),
  });
  const chrome = createChromeRelay({
    isLoopbackListener, managerGate, writeJson, readJsonBody, encodeSseData,
    onPreviewChange: scheduleObjectiveUseBroadcast,
  });
  featureCleanupCallbacks.add(() => chrome.dispose());
  const browserDeps: BrowserMcpDeps = {
    transport: mcpHttp.transport,
    onFailure: recordFailure,
    service: browserService,
    screenshots: browserScreenshots,
    objectiveRecords: () => objectiveRecords.list(),
    resolveObjective: objectiveRecords.get,
    useContext: useContext.resolve,
    language: () => { const value = consoleSettingsStore.load().general?.language; return value === "en" || value === "ko" ? value : null; },
    commodoreExists: (commodoreId) => !ownership?.isDeleting(commodoreId) && ownership?.entities.dirOf(commodoreId) != null,
  };
  const browserMcp = createBrowserMcpHost(browserDeps);
  const chromeMcp = createChromeMcpHost({
    ...browserDeps, chrome,
    commodoreLabel: (commodoreId) => commodore?.label(commodoreId),
    consoleId: () => serverId ??= ensureConsoleServerId(durablePaths.dir),
  });
  // 관리 Desktop은 기동 때 정해진다. 연결이 끊겨도 같은 세션에서 다시 쓸 수 있게 등록은 유지한다.
  // SSH 서버의 Console에는 이 사람의 Chrome이 닿지 않는다(Desktop이 넘기지 않는다). 쓸 수 없는 도구와 연결 안내를 처음부터 주지 않는다.
  const browserHosts = desktop?.owner.kind === "desktop" ? { browserMcp, ...(process.env[UPDATE_MANAGER_ENV] === "ssh-v1" ? {} : { chromeMcp }) } : undefined;
  // WSL에서는 Core가 아니라 실제로 이 Console을 관리하는 Desktop의 플랫폼을 따른다.
  const recordMcp = browserHosts ? createRecordMcpHost({
    transport: mcpHttp.transport,
    onFailure: recordFailure,
    browser: browserService,
    computerUse,
    dataDir: durablePaths.dir,
    evidenceDirectory: (id) => objectives?.evidenceDirectory(id) ?? null,
    isParticipant: (id) => objectives?.isParticipantSession(id) === true,
    available: () => {
      const { connected, platform } = readExecutionHost();
      return connected && (platform === "darwin" || platform === "win32") && (browserService.canRecord() || computerUseRelay.hello()?.recording === true || chrome.connected());
    },
  }) : undefined;
  const CONSOLE_REVEAL_EVENT_CHANNEL = "objective:reveal";
  pluginSseChannels.add(CONSOLE_REVEAL_EVENT_CHANNEL);
  // 에이전트가 닫으면 사람 화면에도 되돌리기 배너가 서야 한다 — 저자와 함께.
  const OBJECTIVE_CLOSING_EVENT_CHANNEL = "objective:closing";
  pluginSseChannels.add(OBJECTIVE_CLOSING_EVENT_CHANNEL);
  const listObjectiveUse = () => {
    const experiments = readExperimentSettings(consoleSettingsStore);
    const owner = computerUse.activeOwner();
    const computerObjective = owner && experiments.computerUse ? computerUseMcp.objectiveIdForOwner(owner) : null;
    // 공유 컨텍스트에서는 기기의 주인(computer)이 루트이고, 지금 조작하는 참가자는 따로 싣는다 — 그룹채팅의 조작자 칩·진행 줄이 읽는다.
    const computerActor = owner && computerObjective ? computerUseMcp.actorForOwner(owner) : null;
    // 브라우저는 Console 전체에 하나고 사용 표식은 묶음 단위다 — Objective 세션의 묶음이 곧 그 루트 Objective 다.
    const drivingOwners = browserService.drivingOwners();
    const browserObjectiveRecords = drivingOwners.filter((id) => !!objectiveRecords.get(id));
    // 사령관 자신의 세션은 Objective 가 아니다 — 그 묶음 id 는 사령관의 스페이스 id 라, 사령관 id 로 따로 싣는다(사이드바의 사령관 줄과 사령관 대화의 지구본이 읽는다).
    const browserCommodores = drivingOwners.flatMap((id) => { const commodoreId = commodoreOfBrowserSpace(id); return commodoreId ? [commodoreId] : []; });
    // 사령관 자신의 세션이 기기를 잡은 경우 — 목표가 아니므로 computer 가 아니라 사령관 id 로 따로 싣는다(browserCommodores 와 같은 자리).
    const computerCommodore = owner && experiments.computerUse ? computerUseMcp.commodoreIdForOwner(owner) : null;
    return { computer: computerObjective, computerActor, computerCommodore, browser: browserObjectiveRecords, browserCommodores };
  };
  const consoleActions = createWorkspaceActions({ objectiveRecords, deletionCoordinator, archive: objectiveRecordArchive.archive, listObjectiveUse, patchObjective: (id, input) => consoleFeaturePorts.objectiveRecords.patch(id, input), publishPluginEvent });
  // 플러그인 MCP 도구의 호출자 — 세션 라벨(`<objectiveId>` 또는 `chat:<objectiveId>`)을 Objective 으로 푼다.
  const pluginMcp = createAdmiralMcpHost(mcpHttp.transport, {
    onFailure: recordFailure,
    resolveCaller: (label) => {
      const objectiveId = label.startsWith("chat:") ? label.slice(5) : label;
      return objectiveRecords.get(objectiveId) ? { kind: "objectiveRecord", objectiveId } : null;
    },
    // 작업 세션의 지식은 그 세션이 속한 맥락의 사령관이다(없으면 발급). 경로·모델 인자로는 고르지 않는다.
    resolveCommodore: (caller) => {
      if (caller.kind !== "objectiveRecord") return null;
      const objectiveRecord = objectiveRecords.get(caller.objectiveId);
      return objectiveRecord && ownership?.entities.dirOf(objectiveRecord.commodoreId) ? objectiveRecord.commodoreId : null;
    },
  });
  const objectiveContext = (id: string) => {
    const node = objectiveRecords.get(id) ?? objectiveRecordArchive.describe(id)?.objectiveRecord
      ?? archiveStorage.board.owners().flatMap((owner) => archiveStorage.board.list(owner.commodoreId)).find((board) => board.id === id);
    return node?.commodoreId && node.theaterId ? { commodoreId: node.commodoreId, theaterId: node.theaterId } : null;
  };
  const workspacePaths: WorkspacePaths = {
    fleetDataDir,
    consoleDataDir: durablePaths.dir,
    resolveCommodoreTheaterPath: (commodoreId, theaterId) => {
      if (!ownership?.entities.dirOf(commodoreId) || ownership.isDeleting(commodoreId)) return null;
      const root = ownership.theaterPath(commodoreId, theaterId);
      try { return root && fs.realpathSync.native(root) === root && fs.statSync(root).isDirectory() ? root : null; } catch { return null; }
    },
    listCommodoreTheaters: (commodoreId) => ownership?.theaterSummaries(commodoreId).map((row) => ({ id: row.theaterId, label: row.label })) ?? [],
    resolveObjectiveOwner: (objectiveId) => {
      const node = objectiveRecords.get(objectiveId) ?? objectiveRecordArchive.describe(objectiveId)?.objectiveRecord;
      const owner = node?.commodoreId ?? archiveStorage.board.owners().find((owner) => archiveStorage.board.list(owner.commodoreId).some((row) => row.id === objectiveId))?.commodoreId;
      return owner && ownership?.entities.dirOf(owner) && !ownership.isDeleting(owner) ? owner : null;
    },
    resolveObjectiveTheaterId: (objectiveId) => {
      const owner = workspacePaths.resolveObjectiveOwner(objectiveId);
      if (!owner) return null;
      // 복원된 세션의 theaterId는 실행 cwd의 해시다. 구성원도 부모 보드의 명시적 배치를 먼저 쓴다.
      const boardId = objectiveRecords.getChild(objectiveId)?.parent.id ?? objectiveId;
      const board = archiveStorage.board.list(owner).find((row) => row.id === boardId);
      const node = objectiveRecords.get(objectiveId) ?? objectiveRecordArchive.describe(objectiveId)?.objectiveRecord;
      for (const id of [board?.theaterId, node?.theaterId]) {
        if (id && ownership?.theaterPath(owner, id)) return id;
      }
      return null;
    },
    resolveObjectivePath: (objectiveId) => {
      try {
        const node = objectiveRecords.get(objectiveId) ?? objectiveRecordArchive.describe(objectiveId)?.objectiveRecord;
        const board = node ? null : archiveStorage.board.owners().flatMap((owner) => archiveStorage.board.list(owner.commodoreId)).find((entry) => entry.id === objectiveId);
        const cwd = node?.cwd ?? board?.cwd;
        const commodoreId = node?.commodoreId ?? board?.commodoreId;
        if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return null;
        const within = (root: string, candidate: string): boolean => {
          const relative = path.relative(root, candidate);
          return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
        };
        const real = fs.realpathSync.native(cwd);
        const ownerDir = commodoreId && !ownership?.isDeleting(commodoreId) ? ownership?.entities.dirOf(commodoreId) : null;
        // 이 목표에 기록된 고정 cwd는 현재 폴더 목록에서 빠져도 유효하다. 바뀐 심링크 대상은 권한이 아니다.
        const roots = ownerDir ? [ownerDir, cwd, ...(ownership?.entities.theatersOf(commodoreId!).map((row) => row.path) ?? [])] : [];
        const owned = roots.some((root) => {
          if (!within(root, cwd)) return false;
          try { const canonical = fs.realpathSync.native(root); return canonical === root && within(canonical, real); } catch { return false; }
        });
        return real === cwd && owned && fs.statSync(real).isDirectory() ? real : null;
      } catch { return null; }
    },
    resolveObjectiveAdditionalDirectories: (objectiveId) => {
      const node = objectiveRecords.get(objectiveId);
      if (!node || !ownership) return undefined;
      const parent = objectiveRecords.getChild(objectiveId)?.parent ?? node;
      // 일반 세션도 보드에 투영된다. 기존 출처가 objectives인 세션만 작업 범위를 넓힌다.
      // 출처가 없는 옛 세션은 저장 cwd만 사용하며 추측해서 권한 범위를 넓히지 않는다.
      const sources = [readObjectiveLaunchSource(parent.launchedBy), readObjectiveLaunchSource(node.launchedBy)];
      return sources.some((source) => source?.kind === "feature" && source.featureId === "objectives") ? ownership.additionalDirectories(parent.commodoreId) : undefined;
    },
    canonicalizeTheaterPath: canonicalizeTheaterPathSync,
    workspaceHash,
    ensureWorkspaceDirectory: (cwd: string) => {
      const workspace = ensureWorkspaceDirectory(durablePaths.dir, cwd);
      return { path: workspace.path, id: workspaceHash(workspace.cwd) };
    },
    withDirectoryLock: <T,>(lockDir: string, objectiveRecord: () => T): T => withDirectoryLock({ lockDir }, objectiveRecord),
  };
  const consoleFeaturePorts: ConsoleHostPorts = {
    mcpTransport: mcpHttp.transport,
    admiralMcp: {
      connect: () => pluginMcp.connect(),
    },
    objectiveRecords: {
      describe: objectiveRecordArchive.describe,
      context: objectiveContext,
      listArchived: objectiveRecordArchive.listArchived,
      archive: objectiveRecordArchive.archive,
      access: objectiveRecordArchive.access,
      restore: objectiveRecordArchive.restore,
      undoArchive: objectiveRecordArchive.undoArchive,
      previewPurge: objectiveRecordArchive.previewPurge,
      purge: objectiveRecordArchive.purge,
      isTransitioning: (id) => { const owner = objectiveRecords.get(id)?.commodoreId; return !!(owner && ownership?.isDeleting(owner)) || objectiveRecordArchive.isTransitioning(id); },
      list: () => objectiveRecords.list(),
      get: (id) => objectiveRecords.get(id),
      create: (input) => {
        if (input.id && deletionCoordinator.hasPendingObjective(input.id)) throw new Error("pending_deletion");
        const objectiveRecord = objectiveRecords.create(input);
        persistDurableState();
        broadcastObjectiveChanged(objectiveRecord);
        return objectiveRecord;
      },
      createChild: (input) => {
        const existing = objectiveRecords.getChild(input.childSessionId);
        const before = existing ? null : objectiveRecords.list();
        const child = objectiveRecords.createChild(input);
        if (before) {
          try { persistDurableState(); } catch (error) { objectiveRecords.replace(before); throw error; }
          broadcastObjectiveChanged(objectiveRecords.get(input.parentObjectiveId)!);
        }
        return child;
      },
      patch: (id, input) => {
        archiveStorage.assertReady();
        const parentId = objectiveRecords.getChild(id)?.parent?.id;
        const before = objectiveRecords.get(parentId ?? id);
        const launchBefore = launchJson(id);
        const objectiveRecord = objectiveRecords.patch(id, input);
        if (objectiveRecord && before) {
          persistDurableState();
          // 브라우저가 볼 수 있는 투영이 실제로 달라졌을 때만 밀어낸다 — 민감 필드
          // (providerSession 등)만 바뀐 patch는 sanitized DTO가 같아 계속 침묵하고,
          // 세션 좌표처럼 뷰 분기를 쥔 변화는 리로드 없이 도달한다.
          const changed = objectiveRecords.get(parentId ?? id)!;
          if (sanitizedObjectiveJson(before) !== sanitizedObjectiveJson(changed)) {
            broadcastObjectiveChanged(changed);
          }
          // 플러그인 서버는 브라우저 SSE 를 듣지 못한다 — 세션 좌표·표면이 바뀐 때만 id 힌트를 낸다. 저장은 이미 끝났으니
          // 구독자의 예외가 이 patch 를 부른 실행 경로로 새지 않게 격리한다.
          if ("subagentCalls" in input) publishPluginEvent(OBJECTIVE_SUBAGENTS_CHANGED_EVENT_CHANNEL, { objectiveId: id }, true);
          if (launchBefore !== launchJson(id)) {
            publishPluginEvent(OBJECTIVE_LAUNCH_CHANGED_EVENT_CHANNEL, { objectiveId: id, parentObjectiveId: parentId ?? null } satisfies ObjectiveLaunchChangedEvent, true);
          }
        } else if (objectiveRecord) {
          persistDurableState();
        }
        return objectiveRecord;
      },
      restoreMany: (changes) => {
        archiveStorage.assertReady();
        const snapshot = objectiveRecords.list();
        const parentsBefore = new Map<string, ObjectiveRecord | null>();
        const launchBefore = new Map<string, string | null>();
        let changed: (readonly [ObjectiveRecord, ObjectiveRecord])[];
        try {
          for (const { id, input } of changes) {
            const parentId = objectiveRecords.getChild(id)?.parent?.id ?? id;
            if (!parentsBefore.has(parentId)) parentsBefore.set(parentId, objectiveRecords.get(parentId));
            if (!launchBefore.has(id)) launchBefore.set(id, launchJson(id));
            objectiveRecords.patch(id, input, { keepTimestamps: true });
          }
          // 같은 값의 복원은 저장하지 않는다 — 평상 재기동이 owner의 문서 전부를 다시 쓰지 않게.
          // 도메인은 레코드를 바꾸지 않고 교체하므로 이전 객체를 그대로 비교에 쓴다.
          changed = [...parentsBefore].flatMap(([parentId, before]) => before && JSON.stringify(before) !== JSON.stringify(objectiveRecords.get(parentId)) ? [[before, objectiveRecords.get(parentId)!] as const] : []);
          if (!changed.length) return;
          // 오류를 삼키는 persistDurableState와 달리 실패를 알린다. 메모리와 디스크가 갈라진 채로 알리지 않는다.
          saveDurableState(deletionCoordinator.list());
        } catch (error) {
          objectiveRecords.replace(snapshot);
          throw error;
        }
        // 알림은 저장이 끝난 뒤에만 낸다.
        for (const [before, after] of changed) {
          if (sanitizedObjectiveJson(before) !== sanitizedObjectiveJson(after)) broadcastObjectiveChanged(after);
        }
        for (const [id, before] of launchBefore) {
          if (before !== launchJson(id)) {
            publishPluginEvent(OBJECTIVE_LAUNCH_CHANGED_EVENT_CHANNEL, { objectiveId: id, parentObjectiveId: objectiveRecords.getChild(id)?.parent?.id ?? null } satisfies ObjectiveLaunchChangedEvent, true);
          }
        }
      },
      delete: deleteObjectiveForPlugin,
      deleteChild: deleteChildForPlugin,
      registerLaunchCatalog: (pluginId, provider) => {
        const providers = pluginLaunchCatalogProviders.get(pluginId) ?? [];
        providers.push(provider);
        pluginLaunchCatalogProviders.set(pluginId, providers);
        // disposer는 멱등이어야 한다 — 같은 함수 참조를 여러 번 등록한 경우, 한 disposer를 중복 호출해도
        // 이 등록분 하나만 제거하도록 disposed 플래그로 막는다(중복 호출이 다른 등록분을 삭제하는 것 방지).
        let disposed = false;
        return () => {
          if (disposed) return;
          disposed = true;
          const current = pluginLaunchCatalogProviders.get(pluginId);
          if (!current) return;
          const index = current.indexOf(provider);
          if (index >= 0) current.splice(index, 1);
          if (current.length === 0) pluginLaunchCatalogProviders.delete(pluginId);
        };
      },
    },
    events: {
      publish: publishPluginEvent,
      subscribe: (channel, listener) => {
        const listeners = pluginEventListeners.get(channel) ?? new Set<(payload: unknown) => void>();
        listeners.add(listener);
        pluginEventListeners.set(channel, listeners);
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) pluginEventListeners.delete(channel);
        };
      },
      /**
       * 이 채널의 publish를 브라우저 SSE 스트림으로도 내보낸다.
       *
       * 코어가 Objective 스트림을 소유하므로 플러그인은 두 번째 EventSource를 열지
       * 않고 같은 연결에 올라탄다 — 연결이 하나면 재접속·순서·생명주기도 하나다.
       */
      registerSseChannel: (channel: string, project?: (payload: unknown) => unknown | null) => {
        pluginSseChannels.add(channel);
        if (project) pluginSseProjections.set(channel, project);
        return () => {
          pluginSseChannels.delete(channel);
          if (project && pluginSseProjections.get(channel) === project) pluginSseProjections.delete(channel);
        };
      },
    },
    server: {
      origin: () => {
        const activePort = lockHandle?.payload.port ?? port;
        return activePort ? `http://127.0.0.1:${activePort}` : null;
      },
      selfHeaders: (): Record<string, string> => localKeyRequired && lockHandle ? { [LOCAL_KEY_HEADER]: lockHandle.payload.token } : {},
    },
    paths: workspacePaths,
    // 플러그인은 공급자 로그인 상태를 반영한 로스터로 모델 좌표를 해석한다.
    models: createModelRosterHost({
      readProviderStatuses: () => readCatalogProviderStatuses?.(),
      ensureClaudeNativeModels: async () => { await ensureClaudeNativeModels?.(); },
    }),
    experiments: {
      read: () => readExperimentSettings(consoleSettingsStore),
      subscribe: (listener) => {
        experimentListeners.add(listener);
        return () => {
          experimentListeners.delete(listener);
        };
      },
    },
    http: {
      writeJson,
      readJsonBody,
      securityHeaders: (extra) => ({ ...CONSOLE_SECURITY_HEADERS, ...(extra ?? {}) }),
    },
    security: {
      validateHost: isRequestHostAllowed,
      isTerminalAuthorized,
      isLockAuthorized,
      isWriteAdmitted,
      expectedOrigin: expectedOriginFor,
    },
    lifecycle: {
      registerCleanup: (cleanup) => {
        featureCleanupCallbacks.add(cleanup);
        return () => featureCleanupCallbacks.delete(cleanup);
      },
    },
  };
  patchObjectiveRecord = consoleFeaturePorts.objectiveRecords.patch;
  const createFeatureConsoleControl = (pluginId: string): NonNullable<(ConsoleControlHost | undefined)> => ({
    request: async (input, canDeliver) => {
      consoleAgentOwners.add(pluginId);
      // 전달이 끝날 때까지 기다린다 — 결과는 남지 않는다. 일반 요청은 시한 뒤에도 이어지지만, 조건부 전송은 시한 뒤에 허용하지 않는다.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { expired = true; reject(new Error("request_timeout")); }, 20_000); });
      try { return await Promise.race([consoleControl.request({ kind: "plugin", pluginId }, input, canDeliver && (() => !expired && canDeliver())), timeout]); }
      finally { clearTimeout(timer); }
    },
    observe: (objectiveId) => consoleControl.observe(objectiveId),
    subscribeTurnEnds: (listener) => consoleControl.subscribeTurnEnds({ kind: "plugin", pluginId }, listener),
    // 떠 있는 채팅의 모델·강도 — 채팅 화면의 메뉴와 같은 길. 적용되면 실행 호스트가 세션 좌표(payload)를 고친다.
    setCoordinates: (objectiveId, input) => consoleControl.coordinates({ kind: "plugin", pluginId }, objectiveId, input),
    coordinates: (objectiveId) => consoleControl.readCoordinates(objectiveId),
    prepareChat: (objectiveId) => consoleControl.prepareChat({ kind: "plugin", pluginId }, objectiveId),
    setUnstartedPreset: (objectiveId, input) => consoleControl.unstartedPreset({ kind: "plugin", pluginId }, objectiveId, input),
    advertisedTools: (objectiveId) => consoleControl.advertisedTools({ kind: "plugin", pluginId }, objectiveId),
    // 전사 — 좌표 바꾸기와 같은 소유 규칙(이 플러그인이 띄운 Objective 이나 그 자식)을 Console 제어가 따진다.
    transcript: (objectiveId, input, signal) => consoleControl.transcript({ kind: "plugin", pluginId }, objectiveId, input, signal),
    markNextOpenFresh: (objectiveId) => consoleControl.markNextOpenFresh?.(objectiveId),
    isNextOpenFresh: (objectiveId) => consoleControl.isNextOpenFresh?.(objectiveId) ?? false,
    consumeFreshNotice: (objectiveId) => consoleControl.consumeFreshNotice?.(objectiveId) ?? false,
    get handlesOpeningNotice() { return consoleControl.handlesOpeningNotice; },
    disposeChat: async (objectiveId, options) => { await consoleControl.disposeChat?.(objectiveId, options); },
  });
  async function resolveObjectiveCatalog(): Promise<{ readonly plugins: readonly ObjectiveCatalogPlugin[] }> {
    const result: ObjectiveCatalogPlugin[] = [{ id: "agent", title: "Agent", kinds: await coreLaunchKinds() }];

    return { plugins: result };
  }
  const lifecycle = deps.lifecycle ?? createConsoleServeLifecycle();
  const isReady = () => lifecycle.state() === "ready";
  let server: http.Server | null = null;
  let loopbackServer: http.Server | null = null;
  let lockHandle: ConsoleLockHandle | null = null;
  let activeLockFile: string | null = null;
  let activeEndpoint: string | null = null;
  let portState: ConsolePortRuntimeState = {
    requestedPort: null,
    portMode: "dynamic",
    effectivePort: port,
    portHonored: true,
  };
  let consoleResourcesDisposed = false;
  const globalSettingsRouter = createGlobalSettingsRouter({
    computerUseAvailability: () => computerUse.inspectInstallation(),
    consoleSettingsStore,
    isAuthorized: isTerminalAuthorized,
    isRemoteAccessOwner: isLoopbackListener,
    readJsonBody,
    writeJson,
    onThemeChanged: broadcastDesktopThemeChanged,
    onExperimentsChanged: async (next) => {
      // 「대화 중심 화면」은 Desktop 의 신호등·캡션 띠 자리를 바꾼다 — 테마 이벤트로 셸에 알린다.
      broadcastDesktopThemeChanged(consoleSettingsStore.load().general?.theme ?? "dark");
      if (!next.computerUse) await computerUse.stop();
      theWorldPresenceEnabled = next.theWorld === true;
      if (!theWorldPresenceEnabled) {
        presenceHub.invalidateTarget(`world:${WORLD_PRESENCE_ROOM_ID}`);
        presenceHub.invalidateTarget(`mailbox:${WORLD_PRESENCE_MAILBOX_ID}`);
      }
      // 호스트가 원격 보내기를 끄면 원격에 나간 장과 기다리던 요청을 바로 거둔다.
      syncRemotePreview();
      for (const listener of experimentListeners) listener(next);
      // computerUse 실험 토글은 listObjectiveUse 의 computer 배열을 바꾼다. 끄면 기다리던 허용 요청은
      // 브로커 순찰이 거둔다. 런치 주입은 다음 자식 런치부터 이 값을 따른다(computer-use/host/mcp.ts).
      scheduleObjectiveUseBroadcast();
      // 외부 PUT /api/v1/settings/global 포함 모든 실험 변경을 열린 화면(숨긴 데스크톱 메인 포함)에 즉시 알린다.
      broadcastConsoleEvent("settings:experiments", { experiments: next });
    },
    onLanguageChanged: (nextLanguage) => {
      broadcastConsoleEvent("settings:language", { language: nextLanguage });
    },
    onMotionChanged: (motion) => {
      broadcastConsoleEvent("settings:motion", motion);
    },
    onRemoteAccessChanged: (change) => reconcileRemoteAccess(change),
  });
  const desktopThemeRouter = createDesktopThemeRouter({
    getTheme: () => consoleSettingsStore.load().general?.theme ?? "dark",
    getFonts: () => resolveConsoleFonts(consoleSettingsStore.load()),
    isTransparentOverlay: (req) => {
      const owner = shellOwnerOf(req);
      return owner !== null && desktopTransparentOverlayOwners.has(owner);
    },
    setTransparentOverlay: (req, transparent) => {
      const owner = shellOwnerOf(req);
      if (owner === null) return;
      setDesktopTransparentOverlay(owner, transparent);
    },
    readJsonBody,
    isAuthorized: isExactConsoleOrigin,
    writeJson,
    writeNoContent: (res) => { res.writeHead(204, withSecurityHeaders({})); res.end(); },
    subscribe: (req, res, snapshot) => {
      const owner = shellOwnerOf(req);
      res.writeHead(200, withSecurityHeaders({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      }));
      res.write(":connected\n\n");
      res.write(encodeSseData(DESKTOP_THEME_EVENT, snapshot));
      desktopThemeSseSubscribers.set(res, owner);
      startSseKeepaliveLifecycle(res, () => {
        desktopThemeSseSubscribers.delete(res);
      });
    },
  });
  const desktopUpdateRouter = createDesktopUpdateRouter({
    isAuthorized: isExactConsoleOrigin,
    writeJson,
    subscribe: (res, snapshot) => {
      res.writeHead(200, withSecurityHeaders({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      }));
      res.write(":connected\n\n");
      res.write(encodeSseData(DESKTOP_UPDATE_EVENT, snapshot));
      startSseKeepaliveLifecycle(res, () => {});
    },
  });
  /**
   * 네이티브 브라우저 뷰 — 창을 든 셸이 스냅샷을 구독하고 결과를 relay 로 되돌린다. 테마·업데이트 동기화와 같은 방향이다.
   * 스크린샷이 relay 에 실리므로 그 몸은 일반 JSON 한도보다 크게 받는다.
   */
  const desktopBrowserRouter = createBrowserDesktopRouter({ desktopEngine, browserService, desktopBrowserSseSubscribers, isLoopbackListener, managerGate, readJsonBody, writeJson, writeNoContent, withSecurityHeaders, encodeSseData });
  const desktopShellUpdateRouter = createDesktopShellUpdateRouter({
    getUpdate: (req) => {
      const owner = shellOwnerOf(req);
      return (owner === null ? undefined : desktopShellUpdatesByOwner.get(owner)) ?? emptyDesktopShellUpdate();
    },
    setUpdate: (req, snapshot) => {
      const owner = shellOwnerOf(req);
      if (owner === null) return;
      desktopShellUpdatesByOwner.set(owner, snapshot);
      broadcastDesktopShellUpdate(owner, snapshot);
    },
    getCommand: (req) => {
      const owner = shellOwnerOf(req);
      return owner === null ? emptyDesktopShellUpdateCommand() : readDesktopShellUpdateCommand(owner);
    },
    requestCommand: (req, command) => {
      const owner = shellOwnerOf(req);
      if (owner === null) return;
      publishDesktopShellUpdateCommand(owner, command);
    },
    isAuthorized: isExactConsoleOrigin,
    readJsonBody,
    subscribeCommand: (req, res, snapshot) => {
      const owner = shellOwnerOf(req);
      if (owner === null) { writeJson(res, 401, { error: "unauthorized" }); return; }
      openDesktopSse(res, DESKTOP_SHELL_UPDATE_COMMAND_EVENT, snapshot);
      desktopShellUpdateCommandSseSubscribers.set(res, owner);
      startSseKeepaliveLifecycle(res, () => { desktopShellUpdateCommandSseSubscribers.delete(res); });
    },
    writeJson,
    writeNoContent: (res) => { res.writeHead(204, withSecurityHeaders({})); res.end(); },
  });
  const desktopShellRouter = createDesktopShellRouter({
    getShell: (req) => {
      const owner = shellOwnerOf(req);
      return (owner === null ? undefined : desktopShellsByOwner.get(owner)) ?? emptyDesktopShell();
    },
    isAuthorized: (req) => isExactConsoleOrigin(req) || isManagingDesktopProcess(req),
    readJsonBody,
    onPublished: (req) => {
      if (!isLoopbackListener(req)) return;
      const next = isManagingDesktopProcess(req);
      if (next === managingShellProven) return;
      managingShellProven = next;
      // 이미 열린 루프백 Desktop SSE 가 이전 viewer 스냅샷에 머물지 않도록 objective-use(browserPreviews 포함)를 즉시 재방송한다.
      lastObjectiveUseSnapshot.delete("local");
      lastObjectiveUseSnapshot.delete("native");
      scheduleObjectiveUseBroadcast();
      browserService.reconcile();
    },
    setShell: (req, snapshot) => {
      const owner = shellOwnerOf(req);
      if (owner === null) return;
      const hadRemoteControl = shellHasRemoteControl(owner);
      // homeOrigin이 비면 그 창은 더 이상 집을 주장하지 않는다 — 빈 스냅샷을 남기는 대신 지운다.
      if (snapshot.homeOrigin === null) desktopShellsByOwner.delete(owner);
      else desktopShellsByOwner.set(owner, snapshot);
      // 이 게시에서 원격 조작 자격이 사라졌다면 그 세션이 선언한 시청 맞춤만 즉시 걷는다.
      if (hadRemoteControl && !shellHasRemoteControl(owner)) { try { browserService.clearRemoteFitsForOwner(owner); } catch { /* 다음 상태가 정리한다. */ } }
      // 이 게시는 화면이 이미 물어본 뒤에 도착했을 수 있다(재기동·새로고침). 그 창에만 실어 보낸다.
      broadcastDesktopShellChanged(owner, snapshot);
      // 원격 조작 능력이 이 게시에 실리거나 빠지면, 이미 열린 투영의 remoteControl 도 다시 보낸다.
      broadcastBrowserViewer();
    },
    writeJson,
    writeNoContent: (res) => { res.writeHead(204, withSecurityHeaders({})); res.end(); },
  });
  let screenRecordingPermissionReason: DesktopScreenPermissionReason | null = null;
  const desktopScreenPermissionRouter = createDesktopScreenPermissionRouter({
    getReason: () => screenRecordingPermissionReason,
    setReason: (reason) => {
      if (screenRecordingPermissionReason === reason) return;
      screenRecordingPermissionReason = reason;
      logComputerCapture({ captureReason: "screen_permission", unavailableReason: reason ?? "none" });
    },
    isLoopback: isLoopbackListener,
    isAuthorized: isSameOriginConsoleRead,
    isShellReport: (req) => isExactConsoleOrigin(req) && req.headers["user-agent"] === DESKTOP_SCREEN_PERMISSION_REPORT_AGENT && req.headers["sec-fetch-site"] === undefined,
    readJsonBody,
    writeJson,
    writeNoContent: (res) => { res.writeHead(204, withSecurityHeaders({})); res.end(); },
  });
  const desktopWindowCommandRouter = createDesktopWindowCommandRouter({
    isAuthorized: isExactConsoleOrigin,
    readJsonBody,
    requestCommand: (req, command, spaceId) => {
      const owner = shellOwnerOf(req);
      if (owner === null) return;
      // 권한 요청은 Computer Use가 조작하는 이 기계의 셸에만, 실제로 그 사유로 공유가 막혀 있을 때만 보낸다.
      if (command === "request-accessibility-permission") {
        const admitted = owner === "local" && computerUse.captureUnavailabilities().some((entry) => entry.reason === "accessibility_permission_required");
        logComputerCapture({ captureReason: "accessibility_request", admitted });
        if (!admitted) return;
      }
      // 설정 열기도 사람이 누른 명령이 이 기계에 닿을 때만, Desktop이 보고한 화면 기록 사유가 있을 때만 보낸다.
      if (command === "open-screen-recording-settings") {
        const admitted = owner === "local" && screenRecordingPermissionReason === "screen_recording_permission_required";
        logComputerCapture({ captureReason: "screen_recording_settings", admitted });
        if (!admitted) return;
      }
      // 새로 적재된 화면은 '더 월드'가 닫힌 채 시작하므로, 이전 화면이 남긴 투명 오버레이가 있으면 여기서 걷는다.
      if (command === "console-ready") setDesktopTransparentOverlay(owner, false);
      publishDesktopWindowCommand(owner, command, spaceId);
    },
    subscribe: (req, res) => {
      const owner = shellOwnerOf(req);
      if (owner === null) { writeJson(res, 401, { error: "unauthorized" }); return; }
      openDesktopSse(res, DESKTOP_WINDOW_COMMAND_EVENT, { command: null });
      desktopWindowCommandSseSubscribers.set(res, owner);
      startSseKeepaliveLifecycle(res, () => { desktopWindowCommandSseSubscribers.delete(res); });
    },
    writeJson,
    writeNoContent: (res) => { res.writeHead(204, withSecurityHeaders({})); res.end(); },
  });
  const settingsDocumentRouter = createSettingsDocumentRouter({
    consoleSettingsStore,
    isAuthorized: isTerminalAuthorized,
    readJsonBody,
    writeJson,
  });
  const systemFontsRouter = createSystemFontsRouter({
    systemFonts: deps.systemFonts ?? createSystemFontsService(),
    writeJson,
  });
  const objectiveRecordsRouter = createObjectiveRecordsRouter({
    store: objectiveRecords,
    isAuthorized: isTerminalAuthorized,
    readJsonBody,
    writeJson,
    persist: persistDurableState,
    deleteObjective: (objectiveId): DeferredDeletionReceipt | null => deletionCoordinator.deleteObjective(objectiveId),
    isPendingDeletion: (objectiveId) => deletionCoordinator.hasPendingObjective(objectiveId),
    sensitiveFields: CORE_AGENT_SENSITIVE_FIELDS,
    executionModeOf: (id) => objectives?.executionModeOf(id),
    onCreated: (id) => objectives?.adoptCreated(id),
    resolveLaunchCatalog: resolveObjectiveCatalog,
    publishRenameEvent: (event) => consoleFeaturePorts.events.publish(OBJECTIVE_RENAMED_EVENT_CHANNEL, event),
    broadcastObjectiveChanged,
    subscribeObjectiveSse: (req, res) => {
      const listener = listenerForRequest(req);
      const audience: AccessAudience = listener?.audience ?? "local";
      const remoteSession = listener === null || listener.audience === "local"
        ? null
        : access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience);
      const sessionHandle = remoteSession?.handle ?? null;
      if (audience === "remote" && sessionHandle === null) { writeJson(res, 401, { error: "unauthorized" }); return; }
      const shellOwner = audience === "local" ? "local" : sessionHandle;
      // 자기 Console을 여는 네이티브 뷰도 일반 Chrome UA를 쓴다. 현재 호스트가 소유한 뷰만 별도로 세어
      // 그 페이지가 자기 엔진을 shared로 닫지 않게 한다. 표식만 있거나 다른 호스트의 요청이면 인정하지 않는다.
      const viewId = req.headers[DESKTOP_BROWSER_VIEW_HEADER];
      const objectiveRecordView = typeof viewId === "string" && Boolean(desktopEngine.viewOwner(viewId));
      const client = objectiveRecordView ? "objective-browser" : clientKindOf(req);
      const remoteDesktop = remoteSession?.access === "full" && client === "desktop" && (isExactConsoleOrigin(req) || isSameOriginConsoleRead(req));
      const remoteMobile = remoteSession?.access === "full" && client !== "desktop" && isExactConsoleOrigin(req) && isMobilePresenceRequest(req);
      const subscriber: ConsoleEventSseSubscriber = { transport: "sse", res, audience, sessionHandle, access: remoteSession?.access ?? null, client, remoteDesktop, remoteMobile };
      res.writeHead(200, withSecurityHeaders({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      }));
      consoleEventSubscribers.add(subscriber);
      startSseKeepaliveLifecycle(res, () => {
        if (consoleEventSubscribers.delete(subscriber)) browserService.reconcile();
      }, (data) => writeRawObjectiveSse(subscriber, data));
      writeRawObjectiveSse(subscriber, ":connected\n\n");
      // 붙기 전에 시작된 콘솔·컴퓨터 사용과 허용 요청은 이벤트로 다시 오지 않는다 — 지금 스냅샷을 실어 보낸다.
      // 재연결도 이 자리를 지나므로 끊긴 사이의 변경은 여기서 한 번에 맞춰진다.
      writeConsoleEvent(subscriber, OBJECTIVE_USE_STATE_EVENT, objectiveUseSnapshotForAudience(objectiveUseAudienceOf(subscriber)));
      writeConsoleEvent(subscriber, APPROVAL_CHANNEL, approvals.snapshot());
      // 셸이 이미 게시한 집이 있으면 붙는 순간 실어 보낸다 — 구 앱 SSE 호환 전용.
      const publishedShell = shellOwner === null ? undefined : desktopShellsByOwner.get(shellOwner);
      if (publishedShell !== undefined) writeConsoleEvent(subscriber, DESKTOP_SHELL_EVENT, publishedShell);
      const publishedShellUpdate = shellOwner === null ? undefined : desktopShellUpdatesByOwner.get(shellOwner);
      if (publishedShellUpdate !== undefined) writeConsoleEvent(subscriber, DESKTOP_SHELL_UPDATE_EVENT, publishedShellUpdate);
      // 다른 화면이 붙어도 엔진 호스트와 탭은 그대로다. 가용성만 다시 알린다.
      if (!consoleEventSubscribers.has(subscriber)) return;
      browserService.reconcile();
      // 붙기 전에 일어난 브라우저 변화는 이벤트로 다시 오지 않는다. 스트림이 끊겼다 다시 붙는 길도 이 자리를 지나므로,
      // 그 사이 에이전트가 연 탭이나 바뀐 주소가 화면에 영영 낡은 채로 남지 않는다.
      if (subscriber.client === "desktop" && subscriber.audience === "local") {
        writeConsoleEvent(subscriber, COMPUTER_CAPTURE_STATE_EVENT, computerCaptureSnapshot());
      }
      if (receivesRemotePreviewViewers(subscriber)) writeConsoleEvent(subscriber, REMOTE_PREVIEW_VIEWERS_EVENT, { count: currentRemotePreviewViewers() });
      if (receivesRemotePreviewState(subscriber)) {
        syncRemotePreview();
        writeConsoleEvent(subscriber, REMOTE_PREVIEW_STATE_EVENT, remotePreview.state());
      }
      if (subscriber.client !== "objective-browser") {
        for (const browsing of browserService.status().objectiveRecords) writeConsoleEvent(subscriber, BROWSER_STATE_EVENT, { ...browserService.state(browsing), surfaceMode: surfaceModeOf(subscriber) });
      }
    },
  });
  const objectiveRecordArchiveRouter = createObjectiveArchiveRouter({ archive: objectiveRecordArchive, isAuthorized: isTerminalAuthorized, readJsonBody, writeJson, sanitize: (node) => sanitizeArchiveObjective(node, true), executionModeOf: (id) => objectives?.executionModeOf(id) });
  const approvalRouter = createApprovalRouter({ core: approvals, isAuthorized: isTerminalAuthorized, readJsonBody, writeJson });
  routeRegistry.register(APPROVAL_LIST_PATH, (context) => context.pathname === APPROVAL_LIST_PATH ? approvalRouter(context) : false);
  routeRegistry.register(APPROVAL_ANSWER_PATH, (context) => context.pathname === APPROVAL_ANSWER_PATH ? approvalRouter(context) : false);
  routeRegistry.register("/api/v1/objectives/records", async (context) => await objectiveRecordArchiveRouter(context) || objectiveRecordsRouter(context));
  routeRegistry.register("/api/v1/objectives/events", objectiveRecordsRouter);
  const writableCommodore = (id: string) => !!ownership?.entities.dirOf(id) && !ownership.isDeleting(id);
  const writableObjectiveAppearance = (id: string) => {
    const record = objectiveRecords.get(id) ?? objectiveRecordArchive.describe(id)?.objectiveRecord;
    const owner = record?.commodoreId ?? objectives?.listAll().find((board) => board.id === id || board.members.some((member) => member.id === id))?.commodoreId;
    return !!owner && writableCommodore(owner);
  };
  const avatarRouter = createAvatarRouter({ store: avatarStore, isAuthorized: isTerminalAuthorized, readJsonBody, writeJson,
    // 진급 사령관의 응답 말투가 바뀌면 진행 중인 턴은 두고 다음 턴을 새 세션으로 연다 — 일반 몽글끼리 바꿀 때는 말투가 그대로라 교체하지 않는다.
    afterWrite: ({ key, before, after }) => {
      const commodoreId = commodoreIdOfAvatarKey(key);
      if (commodoreId === null || (before ? mongleVoiceOf(before.base) : null) === mongleVoiceOf(after.base)) return;
      commodore?.replaceSessionNext(commodoreId);
    },
    onCommodoreChanged: () => {
      browserService.spacesChanged();
    },
    canWrite: (key) => key.startsWith("theater:commodore:") ? writableCommodore(key.slice("theater:commodore:".length)) : key.startsWith("objective:") ? writableObjectiveAppearance(key.slice("objective:".length)) : true,
  });
  routeRegistry.register("/api/v1/avatars", avatarRouter);
  routeRegistry.register("/api/v1/conversation-workbench", createConversationWorkbenchRouter({
    store: conversationWorkbenchStore,
    canWrite: (key) => key.startsWith("session:commodore:commodore:") ? writableCommodore(key.slice("session:commodore:commodore:".length)) : key.startsWith("operation:") ? writableObjectiveAppearance(key.slice("operation:".length)) : true,
    isAuthorized: isTerminalAuthorized,
    readJsonBody,
    writeJson,
  }));
  routeRegistry.register("/api/v1/settings", async (ctx) => {
    const { req, res, pathname } = ctx;
    if (pathname === "/api/v1/settings/api-catalog") {
      handleObserverApiCatalog(req, res);
      return true;
    }
    if (await settingsDocumentRouter(ctx)) return true;
    if (await systemFontsRouter(ctx)) return true;
    return globalSettingsRouter(ctx);
  });
  const remotePreviewRouter = createRemotePreviewRouter({
    hub: remotePreview,
    isLoopbackListener,
    isExactConsoleOrigin,
    isSameOriginConsoleRead,
    isDesktopClient: (req) => clientKindOf(req) === "desktop",
    remoteSession: (req) => {
      const listener = listenerForRequest(req);
      if (listener === null || listener.audience === "local") return null;
      const session = access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience);
      return session === null ? null : { handle: session.handle, access: session.access };
    },
    writeJson,
    withSecurityHeaders,
    refresh: () => syncRemotePreview(),
    captureTarget: (id: string) => (computerUse.status().enabled && computerUse.activeOwner() !== null ? computerCaptureTargetById(id) : null),
    captureStill: (target, signal) => computerUse.captureStill(target, signal),
  });
  routeRegistry.register("/api/v1/desktop/computer-preview", remotePreviewRouter);
  routeRegistry.register("/api/v1/computer-preview", remotePreviewRouter);
  const browserRemoteStreamAdapter = createBrowserRemoteStreamAdapter({
    hub: remoteStreamHub,
    desktopEngine,
    browserService,
    executionHost: readExecutionHost,
  });
  const computerUseRemoteStreamAdapter = createComputerUseRemoteStreamAdapter({
    hub: remoteStreamHub,
    onViewersChanged: () => broadcastRemotePreviewViewers(),
  });
  remoteStreamHub.registerAdapter(browserRemoteStreamAdapter.adapter);
  remoteStreamHub.registerAdapter(computerUseRemoteStreamAdapter.adapter);
  const remoteStreamTransport = createRemoteStreamTransport({
    hub: remoteStreamHub,
    tickets: remoteStreamTickets,
    resolveViewerTicketPrincipal: (req) => {
      const listener = listenerForRequest(req);
      if (listener === null) return { ok: false, status: 403, error: "forbidden" };
      if (!isExactConsoleOrigin(req)) return { ok: false, status: 403, error: "forbidden" };
      const client = clientKindOf(req);
      if (listener.audience === "remote") {
        const session = access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience);
        if (session === null) return { ok: false, status: 401, error: "unauthorized" };
        return {
          ok: true,
          context: {
            audience: "remote",
            sessionHandle: session.handle,
            access: session.access,
            client,
            canViewBrowser: viewerFrameRead(req) === "ok",
          },
        };
      }
      return {
        ok: true,
        context: {
          audience: "local",
          sessionHandle: null,
          access: null,
          client,
          canViewBrowser: viewerFrameRead(req) === "ok",
        },
      };
    },
    resolveViewerUpgradeBinding: (req) => {
      const listener = listenerForRequest(req);
      if (listener === null || !isExactConsoleOrigin(req)) return null;
      if (listener.audience === "remote") {
        const handle = remoteRequestSessions.get(req);
        if (handle === undefined) return null;
        return { audience: "remote", sessionHandle: handle };
      }
      return { audience: "local", sessionHandle: null };
    },
    requestLifetime,
    authorizePublisherUpgrade: (req) => {
      if (!isLoopbackListener(req) || managerGate(req) !== "ok") return null;
      const expectedToken = lockHandle?.payload.token;
      const expectedOwner = desktop?.owner.id;
      if (!expectedToken || !expectedOwner) return null;
      return {
        authorizedChannels: new Set<RemoteStreamChannel>(["browser", "computer-use"]),
        isLive: () =>
          desktop !== null
          && desktop.owner.kind === "desktop"
          && desktop.owner.id === expectedOwner
          && lockHandle !== null
          && lockHandle.payload.token === expectedToken,
      };
    },
    writeJson,
  });
  const eventsWsTransport = createEventsWsTransport({
    tickets: eventsTickets,
    resolveTicketPrincipal: (req) => {
      const listener = listenerForRequest(req);
      if (listener === null) return { ok: false, status: 403, error: "forbidden" };
      if (!isExactConsoleOrigin(req)) return { ok: false, status: 403, error: "forbidden" };
      // 자기 Console을 여는 네이티브 뷰도 일반 Chrome UA를 쓴다. 현재 호스트가 소유한 뷰만 별도로 세어
      // 그 페이지가 자기 엔진을 shared로 닫지 않게 한다.
      const viewId = req.headers[DESKTOP_BROWSER_VIEW_HEADER];
      const objectiveRecordView = typeof viewId === "string" && Boolean(desktopEngine.viewOwner(viewId));
      const client = objectiveRecordView ? "objective-browser" : clientKindOf(req);
      const negotiated = parsePresenceNegotiationHeader(req.headers[PRESENCE_NEGOTIATION_HEADER_LOWER]);
      const presence = negotiated.status === "supported"
        ? (negotiated.profileKey !== undefined
          ? { kind: negotiated.kind, profileKey: negotiated.profileKey }
          : { kind: negotiated.kind })
        : null;
      const handoffNegotiated = parseObjectivePhoneHandoffHeader(req.headers[OBJECTIVE_PHONE_HANDOFF_HEADER_LOWER]);
      const objectiveHandoffVersion = handoffNegotiated.status === "supported" ? handoffNegotiated.version : null;
      if (listener.audience === "remote") {
        const session = access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience);
        if (session === null) return { ok: false, status: 401, error: "unauthorized" };
        return {
          ok: true,
          context: {
            audience: "remote",
            sessionHandle: session.handle,
            access: session.access,
            client,
            remoteDesktop: session.access === "full" && client === "desktop",
            pairingId: session.pairingId,
            presence,
            objectiveHandoffVersion,
          },
        };
      }
      return {
        ok: true,
        context: {
          audience: "local",
          sessionHandle: null,
          access: null,
          client,
          remoteDesktop: false,
          pairingId: null,
          presence,
          objectiveHandoffVersion: null,
        },
      };
    },
    resolveUpgradeBinding: (req) => {
      const listener = listenerForRequest(req);
      if (listener === null || !isExactConsoleOrigin(req)) return null;
      if (listener.audience === "remote") {
        const handle = remoteRequestSessions.get(req);
        if (handle === undefined) return null;
        return { audience: "remote", sessionHandle: handle };
      }
      return { audience: "local", sessionHandle: null };
    },
    requestLifetime,
    onConnected: (ws, context) => {
      const subscriber: ConsoleEventWsSubscriber = {
        transport: "ws",
        ws,
        audience: context.audience,
        sessionHandle: context.sessionHandle,
        access: context.access,
        client: context.client,
        remoteDesktop: context.remoteDesktop,
        remoteMobile: context.audience === "remote"
          && context.access === "full"
          && context.client !== "desktop"
          && context.presence != null
          && isMobilePresenceDeviceKind(context.presence.kind),
      };
      consoleEventSubscribers.add(subscriber);
      const heartbeat = setInterval(() => {
        if (!consoleEventSubscribers.has(subscriber)) return;
        writeConsoleEvent(subscriber, "heartbeat", {});
      }, EVENTS_HEARTBEAT_INTERVAL_MS);
      heartbeat.unref();
      let presenceSocketId: number | null = null;
      if (context.presence && context.client !== "objective-browser") {
        presenceSocketId = presenceHub.register({
          audience: context.audience,
          sessionHandle: context.sessionHandle,
          // Pairing labels can be hostnames. Share only a temporary kind and number.
          pairingId: context.pairingId ?? null,
          access: context.access,
          kind: context.presence.kind,
          ...(context.presence.profileKey !== undefined ? { profileKey: context.presence.profileKey } : {}),
          objectiveHandoffVersion: context.objectiveHandoffVersion ?? null,
          send: (event, payload) => writeConsoleEvent(subscriber, event, payload),
          isLive: () => {
            if (!consoleEventSubscribers.has(subscriber)) return false;
            if (subscriber.ws.readyState !== WS_READY_STATE_OPEN) return false;
            if (subscriber.audience === "remote") {
              access.prune();
              return subscriber.sessionHandle !== null && access.isSessionLive(subscriber.sessionHandle);
            }
            return true;
          },
          isCongested: () => subscriber.ws.bufferedAmount > PRESENCE_CONGESTION_BUFFERED_BYTES,
        });
      }
      let cleanedUp = false;
      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        clearInterval(heartbeat);
        if (presenceSocketId !== null) presenceHub.disconnect(presenceSocketId);
        if (consoleEventSubscribers.delete(subscriber)) browserService.reconcile();
      };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
      ws.on("message", (data) => {
        if (presenceSocketId !== null) presenceHub.handleMessage(presenceSocketId, data);
      });
      // 붙기 전에 시작된 콘솔·컴퓨터 사용과 허용 요청 스냅샷을 즉시 보낸다.
      writeConsoleEvent(subscriber, OBJECTIVE_USE_STATE_EVENT, objectiveUseSnapshotForAudience(objectiveUseAudienceOf(subscriber)));
      writeConsoleEvent(subscriber, APPROVAL_CHANNEL, approvals.snapshot());
      if (!consoleEventSubscribers.has(subscriber)) return;
      browserService.reconcile();
      if (subscriber.client === "desktop" && subscriber.audience === "local") {
        writeConsoleEvent(subscriber, COMPUTER_CAPTURE_STATE_EVENT, computerCaptureSnapshot());
      }
      if (receivesRemotePreviewViewers(subscriber)) writeConsoleEvent(subscriber, REMOTE_PREVIEW_VIEWERS_EVENT, { count: currentRemotePreviewViewers() });
      if (receivesRemotePreviewState(subscriber)) {
        syncRemotePreview();
        writeConsoleEvent(subscriber, REMOTE_PREVIEW_STATE_EVENT, remotePreview.state());
      }
      if (subscriber.client !== "objective-browser") {
        for (const browsing of browserService.status().objectiveRecords) {
          writeConsoleEvent(subscriber, BROWSER_STATE_EVENT, { ...browserService.state(browsing), surfaceMode: surfaceModeOf(subscriber) });
        }
      }
    },
    writeJson,
  });
  // 등록 순서는 "/" 채팅 WS보다 앞서야 고정 이벤트·원격 스트림 경로가 채팅 업그레이드에 가려지지 않는다.
  routeRegistry.register(EVENTS_TICKET_PATH, eventsWsTransport.handleTicketRoute);
  upgradeRegistry.register(DESKTOP_MACHINES_PATH, ({ req, socket, head }) => machineRelay.handleTunnel(req, socket, head));
  upgradeRegistry.register(MACHINES_PATH, ({ req, socket, head }) => machineRelay.handleUpgrade(req, socket, head));
  upgradeRegistry.register(EVENTS_WS_PATH, eventsWsTransport.handleUpgrade);
  routeRegistry.register(REMOTE_STREAM_VIEWER_TICKET_PATH, remoteStreamTransport.handleTicketRoute);
  upgradeRegistry.register(REMOTE_STREAM_VIEWER_WS_PATH, remoteStreamTransport.handleViewerUpgrade);
  upgradeRegistry.register(REMOTE_STREAM_PUBLISHER_WS_PATH, remoteStreamTransport.handlePublisherUpgrade);
  featureCleanupCallbacks.add(() => {
    eventsWsTransport.close();
    presenceHub.dispose();
    for (const subscriber of [...consoleEventSubscribers]) {
      if (subscriber.transport !== "ws") continue;
      consoleEventSubscribers.delete(subscriber);
      try { subscriber.ws.terminate(); } catch { /* ignore */ }
    }
    remoteStreamTransport.close();
    browserRemoteStreamAdapter.dispose();
    computerUseRemoteStreamAdapter.dispose();
    remoteStreamHub.dispose();
  });
  routeRegistry.register("/api/v1/desktop/computer-capture", async ({ req, res, pathname }) => {
    if (!isLoopbackListener(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
    if (req.method === "GET" && pathname === "/api/v1/desktop/computer-capture") {
      await verifyComputerCapture();
      // Desktop main도 getDisplayMedia의 창 선택 때 읽는다 — 네이티브 식별자는 이 루프백 응답에만 둔다.
      const snapshot = computerCaptureSnapshot();
      const nativeTargets = snapshot.targets
        .map((item) => computerCaptureTargetById(item.id))
        .filter((entry): entry is ComputerCaptureEntry => entry !== null)
        .map(toNativeCaptureTarget);
      writeJson(res, 200, {
        ...snapshot,
        targets: nativeTargets,
        target: nativeTargets.length === 1 ? nativeTargets[0]! : null,
      });
      return true;
    }
    writeJson(res, 405, { error: "method_not_allowed" });
    return true;
  });
  routeRegistry.register("/api/v1/objective-use", async ({ req, res }) => {
    if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    const audience: ObjectiveUseAudience = isLoopbackListener(req)
      ? (surfaceModeOfRequest(req) === "native" ? "native" : "local")
      : (isFullRemoteMobileRequest(req) && isExactConsoleOrigin(req) ? "remote-mobile" : "remote");
    writeJson(res, 200, objectiveUseSnapshotForAudience(audience));
    return true;
  });
  /**
   * Objective 브라우저 API. 루프백과 원격 리스너 모두에서 열린다 — 원격 요청은 라우팅 전에 세션을 통과했고, 창을 든
   * Desktop 이 원격에서 건너와 이 콘솔의 탭을 자기 창에 그리는 길이 바로 이 경로다. 쓰기는 Origin 을 요구한다.
   */
  routeRegistry.register("/api/v1/browser", createBrowserRouter({
    browserService, desktopEngine, browserMcp, chrome, sharedNotice: chromeMcp.sharedNotice, objectiveRecords, browserOwnerOf: (id) => useContext.resolve(id)?.contextId ?? null,
    surfaceMode: (req) => surfaceModeOfRequest(req),
    isNativeBrowserWrite: (req) => isNativeBrowserWrite(req),
    isRemoteBrowserControl: (req) => isRemoteBrowserControl(req),
    isRemoteFullMobile: (req) => isFullRemoteMobileRequest(req) && isExactConsoleOrigin(req),
    remoteFitOwner: (req) => remoteDesktopSession(req)?.handle ?? null,
    remoteViewerOpen: (req) => {
      const owner = remoteDesktopSession(req)?.handle;
      if (!owner) return false;
      for (const subscription of browserViewerSseSubscribers.values()) if (subscription.owner === owner) return true;
      return false;
    },
    isManagingDesktopProcess: (req) => isManagingDesktopProcess(req),
    isLoopbackListener: (req) => isLoopbackListener(req),
    isSameOriginConsoleRead: (req) => isSameOriginConsoleRead(req),
    viewerFrameRead: (req) => viewerFrameRead(req),
    subscribeViewer: (req, res) => {
      const subscription = viewerSubscriptionOf(req);
      const data = encodeSseData(DESKTOP_BROWSER_VIEWER_EVENT, browserService.viewerSnapshot(GLOBAL_BROWSER_OWNER_ID, { remoteControl: subscriptionRemoteControl(subscription) }));
      res.writeHead(200, withSecurityHeaders({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }));
      res.write(":connected\n\n");
      res.write(data);
      browserViewerSseSubscribers.set(res, { ...subscription, last: data });
      startSseKeepaliveLifecycle(res, () => { browserViewerSseSubscribers.delete(res); });
    },
    suggestionSettings: {
      read: () => {
        const settings = consoleSettingsStore.readSnapshot().browser;
        return { enabled: settings?.suggestionsEnabled === true, prompted: settings?.suggestionsPrompted === true };
      },
      write: (settings) => { consoleSettingsStore.update((current) => ({ ...current, browser: { ...current.browser, suggestionsEnabled: settings.enabled, suggestionsPrompted: settings.prompted } })); },
    },
    logSuggestion: (event) => { process.stdout.write(`[fleet-browser] ${JSON.stringify(event)}\n`); },
    isWriteAdmitted, isExactConsoleOrigin, writeJson, readJsonBody, readUrl, withSecurityHeaders,
    openDesktopBrowser: (target) => publishDesktopBrowserOpenHandoff({
      desktopEngine,
      subscribers: desktopBrowserSseSubscribers,
      encodeSseData,
      target,
    }),
  }));
  routeRegistry.register("/api/v1/computer-use", createComputerUseRouter({
    computerUse,
    isLoopbackListener,
    isExactConsoleOrigin,
    canRemoteStopOperator: isFullRemoteMobileRequest,
    readJsonBody,
    writeJson,
  }));
  routeRegistry.register(FLEET_CHROME_PATH, chrome.route);
  routeRegistry.register("/api/v1/desktop/computer-use", createComputerUseDesktopRouter({ relay: computerUseRelay, isLoopbackListener, managerGate, readJsonBody, writeJson, writeNoContent, withSecurityHeaders, encodeSseData }));
  routeRegistry.register("/api/v1/desktop", async (context) => {
    if (await updateManagerRoutes(context)) return true;
    if (await desktopBrowserRouter(context)) return true;
    if (await desktopShellUpdateRouter(context)) return true;
    if (await desktopShellRouter(context)) return true;
    if (await desktopScreenPermissionRouter(context)) return true;
    if (await desktopWindowCommandRouter(context)) return true;
    if (desktopUpdateRouter(context)) return true;
    return desktopThemeRouter(context);
  });

  // 요청과 업그레이드가 같은 Host 경계를 쓰도록 판정을 한 곳에 둔다.
  function isRequestHostAllowed(req: http.IncomingMessage): boolean {
    const listener = listenerForRequest(req);
    return listener !== null && validateHost(req, listenerAuthority(listener.host, listener.port, listener.secure), listener.secure);
  }

  /** 요청이 도착한 리스너. 등록되지 않은 소켓에서 온 요청은 어떤 게이트도 통과하지 못한다. */
  function listenerForRequest(req: http.IncomingMessage): ListenerIdentity | null {
    const listener = resolveListenerIdentity(listeners, req.socket);
    if (listener?.audience !== "local") return listener;
    const local = localKeyRequired ? forwardedIdentity(listener, req) : listener;
    // 밖에서 중계돼 온 요청은 이 컴퓨터 앞의 사람이 아니다. 원격으로 판정해 원격 세션을 요구한다.
    return isRelayedRequest(req) ? { ...local, audience: "remote" } : local;
  }

  /** 관리 Desktop이 짝지은 기기의 요청을 대신 보낸 것. 이 표시는 권한을 줄이기만 한다. */
  function isRelayedRequest(req: http.IncomingMessage): boolean {
    return req.headers[RELAYED_REQUEST_HEADER] !== undefined && resolveListenerIdentity(listeners, req.socket)?.audience === "local";
  }

  /** 관리 Desktop이 짝지은 기기 하나를 대신해 이 콘솔에 여는 원격 등급 세션. 등급은 그 기기가 본체에서 가진 것이다. */
  async function handleRelaySessions(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!isLoopbackListener(req) || !isManagingDesktopProcess(req)) { writeJson(res, 404, { error: "not_found" }); return; }
    const body = await readJsonBody<{ readonly access?: unknown; readonly session?: unknown }>(req);
    if (req.method === "DELETE" && typeof body?.session === "string") {
      access.revokeSession(body.session);
      writeNoContent(res);
      return;
    }
    if (req.method !== "POST" || (body?.access !== "full" && body?.access !== "monitoring")) { writeJson(res, 400, { error: "invalid_request" }); return; }
    res.setHeader("Cache-Control", "no-store");
    writeJson(res, 200, { session: access.openSession("remote", body.access, null, null).id });
  }

  /**
   * 토큰을 요구하는 Console에는 관리 Desktop의 터널로 들어오고, 그 로컬 포트는 이 리스너의 포트와 다를 수 있다. 그래서
   * 루프백의 다른 포트를 가리키는 Host를 그 요청의 주소로 받는다. Host 검사가 막던 브라우저 발 요청은 토큰을 실을 수
   * 없어 어차피 거절되고, Origin은 이 주소와 그대로 대조한다.
   */
  function forwardedIdentity(listener: ListenerIdentity, req: http.IncomingMessage): ListenerIdentity {
    const port = Number(/^127\.0\.0\.1:([1-9]\d{0,4})$/u.exec(req.headers.host ?? "")?.[1]);
    if (!(port <= 65535) || port === listener.port) return listener;
    return { ...listener, host: "127.0.0.1", port, origin: listenerOrigin("127.0.0.1", port, false) };
  }

  /**
   * 원격 리스너는 기본 거부다. 조인은 세션 없이, 최소 명부 읽기는 유효한 페어링만으로
   * 지나간다. 나머지는 이 리스너에서 발급된 세션을 요구한다. 라우트마다 흩어진 게이트에
   * 원격을 맡기면 하나만 빠져도 통째로 열리므로, 판정을 라우팅 이전 한 곳에서 끝낸다.
   */
  function remoteRequestAdmission(
    listener: ListenerIdentity,
    req: http.IncomingMessage,
    pathname: string,
  ):
    | { readonly admitted: true; readonly sessionHandle: string | null }
    | { readonly admitted: false; readonly status: 401; readonly reason?: ControlReclaimedReason }
    | { readonly admitted: false; readonly status: 403; readonly error: "monitoring_read_only" } {
    // 자격 없이 판정까지 가는 경로는 조인뿐이다. 페어링은 전용 앱으로만 이루어지고 브라우저는
    // 자기서명 인증서의 지문을 대조할 수 없으므로, 브라우저를 향한 안내 표면을 두지 않는다.
    //
    // join은 어떤 세션에도 묶이지 않는다 — 들고 온 옛 세션 쿠키도 여기서 해석하지 않는다. 재합류는
    // 살아 있는 자기 세션을 들고 오면 그 세션을 잇고(계약 7.1), 그렇지 않으면 자기 페어링이 두고 간
    // 옛 세션을 걷은 뒤 새 세션을 여는데, 이 요청이 옛 세션에 묶여 있으면 그 세션을 닫는 종료 신호가
    // 재합류 응답 자체를 파기한다. 페어링된 기기가 조용히 돌아오는 길이 이 한 줄에 걸려 있다.
    if (pathname === "/api/v1/join") return isRelayedRequest(req) ? { admitted: false, status: 401 } : { admitted: true, sessionHandle: null };
    if (isExactConsoleRosterPath(req.url, pathname)) {
      if (!isReadOnlyRequest(req)) return { admitted: false, status: 401 };
      // 페어링 명부는 접속이 아니다. 세션 쿠키가 함께 와도 세션을 해석·연장·묶지 않고,
      // peek만 써서 lastSeenAt과 끝난 세션의 사유까지 그대로 둔다.
      if (pairedDeviceStore.peek(readPairingCookie(req.headers, listener.port), listener.audience) !== null) return { admitted: true, sessionHandle: null };
    }
    const session = access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience);
    if (session !== null) {
      // monitoring 자격은 보기만 한다. 살아 있는 monitoring 세션의 쓰기는 403 monitoring_read_only로
      // 거절해 릴레이가 세션 만료(401)로 오인해 재조인하지 않게 한다.
      // 적법한 통합 이벤트 티켓/WS 및 브라우저 보기 전용 스트림 티켓/WS만 정확 경로로 예외 허용한다.
      return session.access !== "monitoring" || isReadOnlyRequest(req) || isMonitoringAllowedSocketRequest(req, pathname)
        ? { admitted: true, sessionHandle: session.handle }
        : { admitted: false, status: 403, error: "monitoring_read_only" };
    }
    // 세션이 없다는 것은 회수·만료·재시작 중 하나다. 그 기기가 아직 들고 있는 페어링
    // 쿠키로 끝난 사유를 찾아 — handle·기기 이름·openedAt은 들여다보지 않는다. 페어링이 없거나
    // 사유가 없으면(재시작·유휴) 지금처럼 사유 없는 401이다.
    const paired = pairedDeviceStore.peek(readPairingCookie(req.headers, listener.port), listener.audience);
    const reason = paired === null ? null : access.lookupSessionEnd(paired.id);
    return reason === null ? { admitted: false, status: 401 } : { admitted: false, status: 401, reason };
  }


  /** 읽기로 볼 수 있는 것만. 터미널 업그레이드는 method가 GET이어도 쓰기다. */
  function isReadOnlyRequest(req: http.IncomingMessage): boolean {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    return String(req.headers.upgrade ?? "").toLowerCase() !== "websocket";
  }

  /**
   * `monitoring` 세션의 읽기 전용 WebSocket 예외. 정확 경로의 통합 이벤트 티켓/WS와
   * 브라우저 보기 전용 원격 스트림 티켓/WS만 허용하며 다른 POST·채팅 WS·관리 발행 WS로 확장하지 않는다.
   */
  function isMonitoringAllowedSocketRequest(req: http.IncomingMessage, pathname: string): boolean {
    const isWsUpgrade = String(req.headers.upgrade ?? "").toLowerCase() === "websocket";
    // 머신으로 가는 요청은 그 머신에서의 경로로 같은 판정을 받는다. 붙기 요청은 세션 등급을 올리지 못한다.
    const machine = parseMachineTarget(req.url);
    if (machine?.inner === null) return req.method === "POST" && !isWsUpgrade;
    const url = machine?.inner ?? req.url;
    if (machine?.inner) pathname = new URL(machine.inner, "http://127.0.0.1").pathname;
    if (req.method === "POST" && !isWsUpgrade) {
      return isExactRawPath(url, pathname, REMOTE_STREAM_VIEWER_TICKET_PATH)
        || isExactRawPath(url, pathname, EVENTS_TICKET_PATH);
    }
    if (req.method === "GET" && isWsUpgrade) {
      return isExactRawPath(url, pathname, REMOTE_STREAM_VIEWER_WS_PATH)
        || isExactRawPath(url, pathname, EVENTS_WS_PATH);
    }
    return false;
  }

  /**
   * 보는 컴퓨터의 통합 배치. 루프백에서만 답하고, `commodoreSidebar`·`commodoreOrder`는 건드리지 않는다.
   * 원격 문서가 자기 origin으로 쓰면 그 머신의 배치가 되므로 원격 리스너에서는 없는 경로다.
   */
  async function handleUnifiedSidebar(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!isTerminalAuthorized(req)) { writeJson(res, 401, { error: "unauthorized" }); return; }
    if (req.method === "GET" || req.method === "HEAD") {
      res.setHeader("Cache-Control", "no-store");
      writeJson(res, 200, { v: 1, layout: consoleSettingsStore.load().unifiedSidebar ?? null });
      return;
    }
    if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return; }
    const body = await readJsonBody<unknown>(req);
    const layout = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as { layout?: unknown }).layout : undefined;
    if (!isUnifiedSidebarLayout(layout)) { writeJson(res, 400, { error: "invalid_request" }); return; }
    consoleSettingsStore.update((current) => ({ ...current, unifiedSidebar: layout }));
    res.setHeader("Cache-Control", "no-store");
    writeJson(res, 200, { v: 1, layout });
  }

  function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    let pathname = getPathname(req);
    /**
     * 원격 판정은 어떤 분기보다 먼저 끝난다. 기능 라우트의 조기 반환이 이 판정 위에 있으면
     * 세션 없는 요청이 개별 Host 검사만으로 통과할 수 있다. 분기가 늘어도 입장 경계는 하나다.
     */
    const listener = listenerForRequest(req);
    if (isRelayedRequest(req) && !isLocalKeyAdmitted(req, pathname)) {
      writeJson(res, 401, { error: "local_key_required" });
      return;
    }
    if (listener && listener.audience !== "local") {
      const admission = remoteRequestAdmission(listener, req, pathname);
      if (!admission.admitted) {
        if (admission.status === 403) {
          writeJson(res, 403, { error: admission.error });
        } else {
          writeJson(res, 401, admission.reason === undefined ? { error: "unauthorized" } : { error: "unauthorized", reason: admission.reason });
        }
        return;
      }
      // 입장시킨 세션에 이 응답을 묶는다. 그 세션이 끝나면 SSE든 진행 중 요청이든 함께 닫힌다.
      if (admission.sessionHandle !== null) {
        remoteRequestSessions.set(req, admission.sessionHandle);
        remoteSessionBindings.bindResponse(admission.sessionHandle, res);
        // 묶는 순간 세션이 이미 끝나 있었다면 응답은 파기됐다 — 라우팅하지 않는다.
        if (res.destroyed) return;
      }
    }
    if (!isRequestHostAllowed(req)) {
      writeJson(res, 403, { error: "host_mismatch" });
      return;
    }
    if (listener?.audience === "local" && !isLocalKeyAdmitted(req, pathname)) {
      writeJson(res, 401, { error: "local_key_required" });
      return;
    }
    // bind는 lock의 실제 endpoint를 정할 뿐이다. 소유권·복원·활성화가 끝나기 전에는 요청을 실행하지 않는다.
    // 정지 요청만 health와 함께 pre-ready에서도 받는다: startup 중 lock을 쥔 자식을 거두는 경로의 탈출구다.
    if (!isReady()) {
      if (pathname === "/api/v1/health") handleHealth(req, res);
      else if (pathname === CONSOLE_STOP_REQUEST_PATH) handleStopRequest(req, res);
      else writeJson(res, 503, { error: "console_starting" });
      return;
    }
    if (archiveStorage.blocked() && (pathname.startsWith("/api/") || pathname.startsWith("/mcp/")) && pathname !== "/api/v1/health" && pathname !== CONSOLE_STOP_REQUEST_PATH) {
      writeJson(res, 503, { error: "archive_recovery_required" });
      return;
    }
    if (pathname === DESKTOP_MACHINES_PATH || pathname === RELAY_SESSIONS_PATH) {
      const handled = pathname === DESKTOP_MACHINES_PATH ? machineRelay.handleReport(req, res) : handleRelaySessions(req, res);
      runAsyncBooleanHandler(handled.then(() => true), res);
      return;
    }
    if (pathname === MACHINES_PATH || pathname.startsWith(`${MACHINES_PATH}/`)) {
      machineRelay.handleRequest(req, res, pathname);
      return;
    }
    if (pathname === UNIFIED_SIDEBAR_PATH) {
      const current = listenerForRequest(req);
      // 통합 배치는 이 콘솔을 집으로 보는 Desktop의 것이다. 원격 리스너에 열면 그 머신의 배치가 된다.
      if (!current || current.audience !== "local") { writeJson(res, 404, { error: "not_found" }); return; }
      void handleUnifiedSidebar(req, res);
      return;
    }
    if (pathname === "/" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(302, withSecurityHeaders({ Location: `/console/${readUrl(req).search}` }));
      res.end();
      return;
    }
    if (pathname.startsWith("/mcp/")) {
      if (listener?.audience !== "local") { writeJson(res, 404, { error: "not_found" }); return; }
      mcpHttp.handle(req, res);
      return;
    }
    // 플러그인이 선언한 콘솔 경로는 정적 파일보다 먼저 본다 — 뒤에 두면 /console/* 요청이
    // SPA 문서로 먼저 답해져, 그 경로를 소유한 플러그인은 영영 호출되지 않는다.
    // 플러그인이 선언한 콘솔 경로는 정적 파일보다 먼저 본다 — 뒤에 두면 /console/* 요청이
    // SPA 문서로 먼저 답해져, 그 경로를 소유한 플러그인은 영영 호출되지 않는다.
    if (pathname.startsWith("/console/") && pathname !== "/console" && !pathname.startsWith("/console/assets/")) {
      runAsyncBooleanHandler(routeRegistry.handle({ req, res, pathname }), res, () => tryServeStaticConsole(req, res, pathname));
      return;
    }
    if (tryServeStaticConsole(req, res, pathname)) return;
    if (pathname === "/api/v1/health") {
      handleHealth(req, res);
      return;
    }
    if (pathname === CONSOLE_STOP_REQUEST_PATH) {
      handleStopRequest(req, res);
      return;
    }
    if (pathname === "/api/v1/access-links") {
      if (req.method === "GET") handleRemoteAccessStatus(req, res);
      else handleAccessLinkIssue(req, res);
      return;
    }
    if (pathname.startsWith("/api/v1/access-links/")) {
      handleAccessLinkRevoke(req, res, pathname.slice("/api/v1/access-links/".length));
      return;
    }
    if (pathname.startsWith("/api/v1/access-sessions/")) {
      handleAccessSessionRevoke(req, res, pathname.slice("/api/v1/access-sessions/".length));
      return;
    }
    if (pathname.startsWith("/api/v1/paired-devices/")) {
      handlePairedDeviceRevoke(req, res, pathname.slice("/api/v1/paired-devices/".length));
      return;
    }
    if (pathname === "/api/v1/remote-identity/rotations") {
      runAsyncBooleanHandler(handleRemoteIdentityRotation(req, res), res);
      return;
    }
    if (pathname === "/api/v1/join") {
      runAsyncBooleanHandler(handleAccessJoin(req, res), res);
      return;
    }
    if (pathname === REMOTE_HOSTS_PATH || pathname.startsWith(`${REMOTE_HOSTS_PATH}/`)) {
      runAsyncBooleanHandler(handleRemoteHosts(req, res, pathname), res);
      return;
    }
    if (pathname === LOCAL_CONSOLES_PATH) {
      runAsyncBooleanHandler(handleLocalConsoles(req, res), res);
      return;
    }
    runAsyncBooleanHandler(routeRegistry.handle({ req, res, pathname }), res, () => {
      handleCoreRequest(req, res, pathname);
      return true;
    });
  }

  function handleCoreRequest(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    if (pathname === API_CONTRACT_PATH) {
      handleContract(req, res);
      return;
    }
    if (pathname === "/api/v1/status") {
      handleStatus(req, res);
      return;
    }
    if (pathname === CHAT_FILE_PREVIEW_PATH) {
      runAsyncHandler(handleChatFilePreview(req, res), res);
      return;
    }
    if (pathname === "/api/v1/theaters/folder-listings") {
      runAsyncHandler(handleTheaterFoldersList(req, res), res);
      return;
    }
    if (pathname === "/api/v1/theaters/folder-grants") {
      runAsyncHandler(handleTheaterFolderGrants(req, res), res);
      return;
    }
    const restoreMatch = pathname.match(/^\/api\/v1\/deletions\/([^/]+)\/restore$/);
    if (restoreMatch) {
      runAsyncHandler(handleDeferredDeletionRestore(req, res, decodeURIComponent(restoreMatch[1] ?? "")), res);
      return;
    }
    if (pathname === "/api/v1/updates/release-notes") {
      runAsyncHandler(handleObserverReleaseNotes(req, res), res);
      return;
    }
    if (pathname === "/api/v1/updates/progress") {
      handleUpdateProgress(req, res);
      return;
    }
    if (pathname === "/api/v1/updates/apply") {
      runAsyncHandler(handleUpdateApply(req, res), res);
      return;
    }
    if (pathname === "/api/v1/updates/check") {
      runAsyncHandler(handleUpdateCheck(req, res), res);
      return;
    }
    res.writeHead(404);
    res.end();
  }

  function handleHealth(req: http.IncomingMessage, res: http.ServerResponse): void {
    const handle = lockHandle;
    const token = handle?.payload.token;
    if (handle && token && req.headers.authorization === `Bearer ${token}`) {
      const payload = handle.payload;
      if (!isReady()) {
        writeJson(res, 503, { error: "console_starting", pid: payload.pid, stopRequest: CONSOLE_STOP_REQUEST_REVISION });
        return;
      }
      const body: ConsoleHealth = {
        ok: true,
        pid: payload.pid,
        host: payload.host,
        port: payload.port,
        portMode: portState.portMode,
        requestedPort: portState.requestedPort,
        effectivePort: portState.effectivePort,
        portHonored: portState.portHonored,
        endpoint: payload.endpoint,
        startedAt: payload.startedAt,
        version: payload.version,
        ...(payload.owner ? { owner: payload.owner } : {}),
        workspaceCount: objectiveRecords.list().length,
        lifecycleWire: CONSOLE_LIFECYCLE_WIRE,
        stopRequest: CONSOLE_STOP_REQUEST_REVISION,
      };
      writeJson(res, 200, body);
      return;
    }
    writeJson(res, 401, { error: "Unauthorized" });
  }

  /**
   * A token-authenticated stop request (docs/console-lifecycle-contract.md, "Stop ladder"): the Windows stop path that
   * runs cleanup instead of TerminateProcess. The gates mirror the read/update precedents — a remote listener never
   * sees this route (404), only POST stops (405), a browser Origin never stops (403), and only the lock token stops
   * (401). Like an accepted update's self-stop, the shutdown starts only after the 202 response is finished: a
   * connection lost before then stops nothing. Every accepted request joins the one shutdown.
   */
  function handleStopRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (listenerForRequest(req)?.audience !== "local") {
      writeJson(res, 404, { error: "not_found" });
      return;
    }
    if (req.method !== "POST") {
      writeJson(res, 405, { error: "Method not allowed" });
      return;
    }
    if (req.headers.origin !== undefined) {
      writeJson(res, 403, { error: "forbidden" });
      return;
    }
    const handle = lockHandle;
    const token = handle?.payload.token;
    if (!handle || !token || req.headers.authorization !== `Bearer ${token}`) {
      writeJson(res, 401, { error: "unauthorized" });
      return;
    }
    const pid = handle.payload.pid;
    writeJson(res, 202, { accepted: true, pid });
    res.once("finish", () => {
      void lifecycle.requestStop("request").catch((error) => {
        console.warn(`[fleet-console] Stop request shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    });
  }

  /**
   * 원격 리스너의 실제 상태. 설정값이 아니라 지금 열려 있는 리스너를 보고한다 — 켜 두었지만
   * 바인드에 실패한 경우를 설정 화면이 "켜짐"으로 오독하지 않게 한다.
   */
  /**
   * 조인에는 두 갈래가 있다. 링크를 처음 쓰는 기기는 1회용 grant를 내밀고, 그 교환으로
   * 페어링이 생긴다. 이미 페어링된 기기는 아무것도 내밀지 않고 자기 쿠키만 들고 온다 —
   * 제어권을 회수당했든, 유휴로 끊겼든, 콘솔이 재시작했든, 돌아오는 길은 이 두 번째 갈래다.
   *
   * 페어링이 세션과 갈라져 있어야 그 길이 존재한다. 자격이 곧 세션이면 세션을 끊는 모든
   * 행위가 자격까지 지우고, 상대는 새 링크를 받기 전에는 돌아올 수 없다.
   */
  /**
   * 건너갈 수 있는 다른 콘솔들의 목록은 이 기계 앞에 앉은 사람의 것이다. 원격에서 붙은 세션에는
   * 보이지도 고쳐지지도 않는다 — 남의 콘솔 주소와 지문이 원격 화면으로 새 나갈 이유가 없다.
   */
  /** 루프백 요청은 전부 같은 기계이므로 하나로 본다. 원격은 세션 단위로 가른다. */
  function shellOwnerOf(req: http.IncomingMessage): string | "local" | null {
    const listener = listenerForRequest(req);
    if (listener === null) return null;
    if (listener.audience === "local") return "local";
    return access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience)?.handle ?? null;
  }

  function isLoopbackListener(req: http.IncomingMessage): boolean {
    return listenerForRequest(req)?.audience === "local";
  }

  function isRemoteHostWriteAuthorized(req: http.IncomingMessage): boolean {
    return isLoopbackListener(req) && (isLockAuthorized(req) || isExactConsoleOrigin(req));
  }

  /**
   * 원격을 관리하는 자리는 이 기계 앞이다. 자격을 발급하고, 목록을 읽고, 남의 세션을 끊고,
   * 신원을 갈아 끼우는 일은 초대받은 쪽이 할 일이 아니다.
   *
   * `isExactConsoleOrigin`만으로는 이 경계가 서지 않는다 — 그 함수는 요청이 도착한 리스너의
   * origin과 대조하므로, 원격 브라우저가 원격 origin으로 보내면 그대로 통과한다. 루프백
   * 판정을 함께 요구해야 카탈로그가 이미 선언해 둔 gate가 런타임에서도 참이 된다.
   */
  function isAccessAdminAuthorized(req: http.IncomingMessage): boolean {
    return isLoopbackListener(req) && (isLockAuthorized(req) || isExactConsoleOrigin(req));
  }

  /**
   * 터미널 소켓의 등급. 제어를 쥔 원격이 있는 동안 이 기계 앞에서 열리는 터미널은 관전이다.
   *
   * 클라이언트가 스스로 정하게 두면 새로고침 한 번이 제어를 되가져간다 — 새 연결은 언제나
   * control로 시작하고 attach는 앞의 소켓을 밀어내므로, 원격은 말없이 관전자로 내려가고
   * 화면은 여전히 그 기기가 몰고 있다고 말한다. 판정을 서버에 두면 그 경합 자체가 없다.
   *
   * 원격 쪽 요청은 그대로 control이다. full 세션은 하나뿐이고 monitoring은 애초에 업그레이드에
   * 닿지 못하므로, 원격에서 오는 티켓 요청의 주인은 지금 제어를 쥔 그 기기뿐이다.
   */
  /**
   * 쓰기 허용 판정. 원격 리스너로 들어온 요청은 이미 세션을 통과했으므로 허용하되,
   * Origin 헤더가 있으면 그 리스너의 origin과 같아야 한다 — 세션 쿠키는 포트로 갈리지 않아
   * 같은 호스트의 다른 포트 페이지가 쿠키를 싣고 교차 출처 쓰기를 보낼 수 있기 때문이다.
   * Origin이 없는 요청(CLI/도구)은 그대로 허용한다. 로컬 리스너는 루프백에서 온 것만 허용한다.
   */
  function isWriteAdmitted(req: http.IncomingMessage): boolean {
    const listener = listenerForRequest(req);
    if (listener === null) return false;
    if (listener.audience !== "local") return isAllowedTerminalOrigin(req, listener.origin);
    return isLoopbackRemoteAddress(req.socket.remoteAddress);
  }

  /**
   * 이 요청을 받은 리스너가 인정하는 Origin. 허용 집합은 리스너마다 다르고 그 사실은
   * 호스트만 안다 — 플러그인은 판정을 스스로 하되, 무엇과 대조할지는 여기서 받는다.
   */
  function expectedOriginFor(req: http.IncomingMessage): string | null {
    const listener = listenerForRequest(req);
    if (listener === null) return null;
    return `${listener.secure ? "https" : "http"}://${listenerAuthority(listener.host, listener.port, listener.secure)}`;
  }

  function handleContract(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      writeJson(res, 405, { error: "method_not_allowed" });
      return;
    }
    const id = serverId ?? (serverId = ensureConsoleServerId(durablePaths.dir));
    const payload: ApiContractInfo = {
      contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
      server: { id, version },
      capabilities: [CONSOLE_UPDATE_CAPABILITY, OBJECTIVE_DESCRIPTIONS_CAPABILITY, MACHINE_RELAY_CAPABILITY, FLEET_LINK_CAPABILITY],
    };
    const body = JSON.stringify(payload);
    res.writeHead(200, withSecurityHeaders({
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Content-Length": String(Buffer.byteLength(body)),
    }));
    res.end(req.method === "HEAD" ? undefined : body);
  }

  function handleStatus(req: http.IncomingMessage, res: http.ServerResponse): void {
    const commodoreId = readUrl(req).searchParams.get("commodoreId");
    const payload: ConsoleObserverStatus = {
      name: consoleLabel(),
      workspaces: objectiveRecords.list().length,
      version,
      channel,
      ...updates.updateStatus(req),
      port: lockHandle?.payload.port ?? port,
      portMode: portState.portMode,
      requestedPort: portState.requestedPort,
      effectivePort: portState.effectivePort,
      portHonored: portState.portHonored,
      // A device that comes through another machine is not told where this one listens.
      ...(isRelayedRequest(req) ? { port: 0, requestedPort: null, effectivePort: 0 } : {}),
    };
    writeJson(res, 200, payload);
  }

  function handleObserverApiCatalog(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (req.method !== "GET") {
      writeJson(res, 405, { error: "Method not allowed" });
      return;
    }
    writeJson(res, 200, { version, routes: buildApiCatalog([...OBJECTIVE_ARCHIVE_API_CATALOG, ...executionApiCatalog, ]) });
  }

  // 카탈로그 gate 레이블은 "origin-write"로 개명됐지만 이 함수 이름은 별도 정리 범위.
  function isTerminalAuthorized(req: http.IncomingMessage): boolean {
    const listener = listenerForRequest(req);
    if (!listener) return false;
    // Origin 검증으로 WS 경로와 동일한 출처 경계를 terminal 라우트에 적용한다.
    return isAllowedTerminalOrigin(req, listener.origin);
  }

  function isLockAuthorized(req: http.IncomingMessage): boolean {
    const token = lockHandle?.payload.token;
    return !!token && req.headers.authorization === `Bearer ${token}`;
  }

  /**
   * 여러 계정이 함께 쓰는 서버에서는 루프백이 경계가 아니다. 관리 Desktop이 켤 때 요구한 Console만 모든 루프백 요청에
   * 락 토큰을 요구한다. 이 헤더는 입장만 허락하고 관리 권한(`isLockAuthorized`)은 주지 않는다.
   * health와 정지는 자기 자리에서 락 토큰을, `/mcp/`는 세션마다 따로 발급한 자격을 이미 요구한다.
   */
  function isLocalKeyAdmitted(req: http.IncomingMessage, pathname: string): boolean {
    if (!localKeyRequired) return true;
    if (pathname === "/api/v1/health" || pathname === CONSOLE_STOP_REQUEST_PATH || pathname.startsWith("/mcp/")) return true;
    if (isLockAuthorized(req)) return true;
    const token = lockHandle?.payload.token;
    const given = req.headers[LOCAL_KEY_HEADER];
    if (!token || typeof given !== "string") return false;
    const expected = Buffer.from(token);
    const actual = Buffer.from(given);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  // 카탈로그 gate 레이블은 "origin-strict"로 개명됐지만 이 함수 이름은 별도 정리 범위.
  function isExactConsoleOrigin(req: http.IncomingMessage): boolean {
    const listener = listenerForRequest(req);
    return listener !== null && req.headers.origin === listener.origin;
  }

  /**
   * 같은 출처의 읽기. Chromium은 동일 출처 GET에 Origin을 싣지 않으므로, 그 요청은 Sec-Fetch-Site가
   * same-origin일 때만 통과한다. Origin이 있으면 리스너 출처와 같아야 하고, 어긋나면 거절한다.
   * 페이지는 Sec-Fetch-Site를 바꾸지 못하므로 크로스 사이트 읽기는 열리지 않는다.
   */
  function isSameOriginConsoleRead(req: http.IncomingMessage): boolean {
    if (req.headers.origin !== undefined) return isExactConsoleOrigin(req);
    return req.headers["sec-fetch-site"] === "same-origin";
  }


  /** An accepted update stops this Console from inside: the same stop request a signal makes, with the same deadline. */
  async function stopAfterAcceptedUpdateApply(): Promise<void> {
    try {
      await lifecycle.requestStop("update");
    } catch (error) {
      console.warn(`[fleet-console] Update apply shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function cleanupAfterFailedStart(): Promise<void> {
    objectiveRecordArchive.dispose();
    deletionCoordinator.dispose();
    const current = server;
    const currentLoopback = loopbackServer;
    const currentLock = lockHandle;
    server = null;
    loopbackServer = null;
    lockHandle = null;
    remoteStreamHub.revokePublishers("publisher-disconnected");
    activeLockFile = null;
    activeEndpoint = null;
    await Promise.all([
      closeHttpServer(current),
      closeHttpServer(currentLoopback),
    ]);
    await disposeConsoleResources(currentLock);
  }

  async function disposeConsoleResources(currentLock: ConsoleLockHandle | null): Promise<void> {
    updates.dispose();
    updateCheck.stop?.();
    unsubscribeUpdateCheckChanges?.();
    unsubscribeUpdateCheckChanges = null;
    // The single shutdown and a failed start each run this once and release the lock at its end; nothing else releases it.
    if (consoleResourcesDisposed) return;
    consoleResourcesDisposed = true;
    // 원격 리스너를 남겨 두면 콘솔이 내려간 뒤에도 포트가 열려 있는 것처럼 보인다.
    const closingRemote = remoteServer;
    remoteServer = null;
    remoteFingerprint = null;
    listeners = [];
    boundPort = null;
    access.revokeAllSessions();
    await closeHttpServer(closingRemote);
    try { await commodore?.dispose(); } catch (error) { console.warn("[fleet-console] Commodore cleanup failed:", error); }
    releaseObjectivesBoard?.();
    objectives?.dispose();
    consoleAgentOwners.delete("objectives");
    consoleAgentOwners.delete("commodore");
    // SDK는 동기 cleanup도 허용한다 — async 래퍼가 동기 throw를 그 cleanup 하나의 reject로 바꿔, 나머지 정리와 lock 해제를 막지 않는다.
    const cleanupResults = await Promise.allSettled([...featureCleanupCallbacks].map(async (cleanup) => cleanup()));
    for (const result of cleanupResults) {
      if (result.status === "rejected") {
        console.warn(`[fleet-console] Feature cleanup failed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
      }
    }
    // 플러그인 cleanup 이후 살아 있는 플러그인 그룹을 정리한다. 같은 정지 단계는 owner와 무관하게
    // 종료된 리더의 잔여도 grace 뒤 거둔다. 살아 있는 에이전트는 flush를 위해 계속 SDK close에 맡긴다.
    ownedProcesses.beginStop((group) => group.owner?.startsWith("feature:") === true, OWNED_GROUP_TERM_GRACE_MS, {
      onProcessTableUnavailable: (error) => recordFailure("shutdown_process_table_unavailable", error),
    });
    for (const cleanup of [...executionCleanupCallbacks].reverse()) {
      try { await cleanup(); } catch (error) { console.warn("[fleet-console] Execution cleanup failed:", error); }
    }
    executionCleanupCallbacks.clear();
    await Promise.allSettled(childHistoryCleanup);
    consoleControl.dispose();
    useRequests.dispose();
    try { await Promise.all([recordMcp?.dispose(), computerUseMcp.dispose(), browserMcp.dispose(), chromeMcp.dispose(), pluginMcp.dispose()]); } finally { await mcpHttp.dispose(); }
    featureCleanupCallbacks.clear();
    pluginEventListeners.clear();
    currentLock?.release();
  }

  async function rehydrateDurableState(): Promise<void> {
    // 소유 색인 → 한 단계 이주 → 실행 복원. 저널 실패를 빈 Console로 숨기지 않는다.
    const state = archiveStorage.load();
    if (ownership) {
      const owners = ownership.entities.ids().map((commodoreId) => ({ commodoreId, theaterIds: ownership!.theaterIds(commodoreId) }));
      commodoreAgentSettings.migrate(owners);
    }
    objectiveRecords.replace(state.objectiveRecords);
    consoleControl.migrateLegacyAutomations();
    deletionCoordinator.load(state.deletionTombstones ?? []);
    // 퇴역한 Carrier 스토어 파일(carriers.json·carrier-subagent.json·carriers.json.lock)은
    // 그대로 둔다. `~/.fleet`는 CLI와 Console이 공유하는 데이터 루트라, 업그레이드 전 호스트가
    // 아직 그 스토어를 소유한 채 돌고 있을 수 있다. 특히 carriers.json.lock은 withDirectoryLock이
    // 점유하는 잠금 디렉터리여서, 지우면 임계 구역 안의 레거시 프로세스 옆으로 두 번째 writer가
    // 들어온다. 아무도 읽지 않는 파일을 치우는 정돈은 그 위험을 살 만한 값이 아니다.
    // Legacy captures/ → state.json providerSession one-shot migration (best-effort).
    // Runs after durable load so save preserves tombstones already restored into the coordinator.
    try {
      deletionCoordinator.sweepExpired();
    } catch (error) {
      console.warn(`[fleet-console] Expired deletion sweep deferred: ${error instanceof Error ? error.message : String(error)}`);
    }
  }




  // patch 브로드캐스트 게이트가 쓰는 "브라우저가 보는 모양" — broadcastObjectiveChanged와 같은
  // 새니타이즈 규칙을 공유해야 민감 필드 전용 patch가 조용히 남는다. ts는 모든 patch가 건드리는
  // 축이라 비교에서 뺀다 — 남기면 게이트가 항상 열려 게이트가 아니게 된다.
  function sanitizedObjectiveJson(node: ObjectiveRecord): string {
    const sensitiveFields = CORE_AGENT_SENSITIVE_FIELDS;
    const { ts: _ts, ...rest } = createSanitizedOpDto(node, { sensitiveFields });
    return JSON.stringify(rest);
  }
  /** `objectiveRecord:launch-changed` 게이트가 비교하는 모양 — 자식 세션이면 부모의 sessions 안 그 자식의 payload 를 읽는다. */
  function launchJson(id: string): string | null {
    const payload = objectiveRecords.getChild(id)?.child ?? objectiveRecords.get(id);
    return payload ? JSON.stringify(readObjectiveLaunch(payload)) : null;
  }

  /**
   * Objective 사용 스냅샷 — /api/v1/objective-use 응답과 같은 모양. 컴퓨터·브라우저 사용과 패널 안 허용
   * 요청을 한 번에 싣는다. 도구 이름·사유·시한뿐이라 경로·인자 같은 민감 정보는 없다.
   * 원천(ComputerUseService.owner, browserService, useRequests)이 바뀔 때마다
   * scheduleObjectiveUseBroadcast 로 이 스냅샷을 objectiveRecords SSE 로 밀어 내보낸다.
   */
  type ObjectiveUseAudience = AccessAudience | "native" | "remote-mobile";
  const OBJECTIVE_USE_STATE_EVENT = "objective-use:state";
  let objectiveRecordUseBroadcastQueued = false;
  const lastObjectiveUseSnapshot = new Map<ObjectiveUseAudience, string>();

  function isMobilePresenceRequest(req: http.IncomingMessage): boolean {
    const negotiated = parsePresenceNegotiationHeader(req.headers[PRESENCE_NEGOTIATION_HEADER_LOWER]);
    return negotiated.status === "supported" && isMobilePresenceDeviceKind(negotiated.kind);
  }

  /**
   * 전체 제어 원격 휴대폰 요청 판정.
   * `X-Fleet-Presence: 1/ios|1/android`는 스스로 밝히는 구분자일 뿐 권한 근거가 아니며,
   * 권한은 항상 원격 리스너의 살아 있는 `full` 세션으로 확인한다.
   */
  function isFullRemoteMobileRequest(req: http.IncomingMessage): boolean {
    const listener = listenerForRequest(req);
    if (listener === null || listener.audience !== "remote") return false;
    if (clientKindOf(req) === "desktop" || !isMobilePresenceRequest(req)) return false;
    const session = access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience);
    return session !== null && session.access === "full";
  }

  function isFullRemoteMobileSubscriber(subscriber: ConsoleEventSubscriber): boolean {
    return subscriber.audience === "remote" && subscriber.access === "full" && subscriber.client !== "desktop" && subscriber.remoteMobile;
  }

  // 상세 목록에는 현재 점유를 끝낼 수 있는 핸들과 앱 표시명이 있다.
  // 전체 제어 휴대폰에는 앱 표시명을 뺀 개별 중지용 조작자 목록을 싣고, 나머지 원격(웹·읽기 전용·원격 데스크톱)에는 기존 요약만 보낸다.
  function localComputerOperators(): ComputerUseOperator[] {
    if (!computerUse.status().enabled) return [];
    return computerUse.activeOperators().flatMap(({ id, owner, apps }) => {
      const objectiveId = computerUseMcp.objectiveIdForOwner(owner);
      const commodoreId = objectiveId ? null : computerUseMcp.commodoreIdForOwner(owner);
      const actor = computerUseMcp.actorForOwner(owner) ?? objectiveId ?? commodoreId;
      if (!actor || (!objectiveId && !commodoreId)) return [];
      return [{ id, objectiveId, commodoreId, actor, apps }];
    });
  }
  function objectiveUseOperatorsSummary(computerOperators: readonly { readonly objectiveId: string | null; readonly commodoreId: string | null; readonly actor: string }[]) {
    const ids = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => v !== null))];
    return {
      computer: ids(computerOperators.map((op) => op.objectiveId)),
      computerActor: computerOperators.length === 1 ? computerOperators[0]!.actor : null,
      computerCommodores: ids(computerOperators.map((op) => op.commodoreId)),
    };
  }
  function objectiveRecordUseSnapshot() {
    const using = listObjectiveUse();
    const live = new Set(objectiveRecords.list().flatMap((objectiveRecord) => [objectiveRecord.id, ...(objectiveRecord.sessions ?? []).map((child) => child.id)]));
    const { requests } = useRequests.list();
    return {
      computer: using.computer ? [using.computer] : [],
      computerActor: using.computerActor,
      computerCommodores: using.computerCommodore ? [using.computerCommodore] : [],
      browser: using.browser,
      browserCommodores: using.browserCommodores,
      requests: requests.filter((request) => live.has(request.objectiveId)),
    };
  }

  function localObjectiveUseSnapshot(summary = objectiveRecordUseSnapshot(), native = false) {
    const computerOperators = localComputerOperators();
    return {
      ...summary,
      computerOperators,
      ...(native ? { browserPreviews: [...browserService.chatPreviews(), ...chrome.previews()] } : {}),
      ...objectiveUseOperatorsSummary(computerOperators),
    };
  }

  /** 전체 제어 휴대폰 전용 스냅샷. 앱 표시명을 뺀 개별 중지용 조작자 목록과 플릿 브라우저 대화 미리보기(외부 Chrome 제외)를 싣는다. */
  function remoteMobileObjectiveUseSnapshot(summary = objectiveRecordUseSnapshot()) {
    const computerOperators: Omit<ComputerUseOperator, "apps">[] = localComputerOperators().map(({ id, objectiveId, commodoreId, actor }) => ({
      id,
      objectiveId,
      commodoreId,
      actor,
    }));
    return {
      ...summary,
      computerOperators,
      browserPreviews: browserService.chatPreviews(),
      ...objectiveUseOperatorsSummary(computerOperators),
    };
  }

  function objectiveUseAudienceOf(subscriber: ConsoleEventSubscriber): ObjectiveUseAudience {
    if (subscriber.audience === "local") return surfaceModeOf(subscriber) === "native" ? "native" : "local";
    return isFullRemoteMobileSubscriber(subscriber) ? "remote-mobile" : "remote";
  }

  function objectiveUseSnapshotForAudience(audience: ObjectiveUseAudience, summary = objectiveRecordUseSnapshot()) {
    if (audience === "remote") return summary;
    if (audience === "remote-mobile") return remoteMobileObjectiveUseSnapshot(summary);
    return localObjectiveUseSnapshot(summary, audience === "native");
  }

  /** 한 틱에 몰린 원천 변화(턴 종료 → settle·revoke·objectiveRecord:changed 등)를 스냅샷 한 번으로 합친다. */
  function scheduleObjectiveUseBroadcast(): void {
    if (objectiveRecordUseBroadcastQueued) return;
    objectiveRecordUseBroadcastQueued = true;
    queueMicrotask(() => {
      objectiveRecordUseBroadcastQueued = false;
      broadcastObjectiveUse();
    });
  }

  function broadcastObjectiveUse(): void {
    if (consoleEventSubscribers.size === 0) { lastObjectiveUseSnapshot.clear(); return; }
    const summary = objectiveRecordUseSnapshot();
    for (const audience of ["local", "native", "remote-mobile", "remote"] as const) {
      const subscribers = [...consoleEventSubscribers].filter((s) => objectiveUseAudienceOf(s) === audience);
      if (!subscribers.length) { lastObjectiveUseSnapshot.delete(audience); continue; }
      const payload = objectiveUseSnapshotForAudience(audience, summary);
      const key = JSON.stringify(payload);
      if (key === lastObjectiveUseSnapshot.get(audience)) continue;
      lastObjectiveUseSnapshot.set(audience, key);
      const encoded: { sse?: string; ws?: string } = {};
      for (const subscriber of subscribers) writeConsoleEvent(subscriber, OBJECTIVE_USE_STATE_EVENT, payload, encoded);
    }
  }

  function writeRawObjectiveSse(subscriber: ConsoleEventSseSubscriber, data: string): void {
    if (subscriber.audience === "remote") access.prune();
    if (!consoleEventSubscribers.has(subscriber)) return;
    if (subscriber.res.destroyed || subscriber.res.writableEnded) return;
    subscriber.res.write(data);
  }

  function writeConsoleEvent(
    subscriber: ConsoleEventSubscriber,
    event: string,
    payload: unknown,
    encoded?: { sse?: string; ws?: string },
  ): boolean {
    // sweep 사이에도 만료된 세션에 프레임을 보내지 않는다. 초기 상태·heartbeat도 같은 문을 탄다.
    // resolveSession은 idle 수명을 늘리므로 쓰지 않는다. prune이 이 구독을 제거했는지 다시 본다.
    if (subscriber.audience === "remote") access.prune();
    if (!consoleEventSubscribers.has(subscriber)) return false;
    if (subscriber.transport === "sse") {
      if (subscriber.res.destroyed || subscriber.res.writableEnded) return false;
      const frame = encoded?.sse ?? (encoded ? (encoded.sse = encodeSseData(event, payload)) : encodeSseData(event, payload));
      subscriber.res.write(frame);
      return true;
    }
    if (subscriber.ws.readyState !== WS_READY_STATE_OPEN) return false;
    if (subscriber.ws.bufferedAmount > EVENTS_WS_MAX_BUFFERED_BYTES) {
      consoleEventSubscribers.delete(subscriber);
      try { subscriber.ws.terminate(); } catch { /* ignore */ }
      browserService.reconcile();
      return false;
    }
    const frame = encoded?.ws ?? (encoded ? (encoded.ws = encodeConsoleEventFrame(event, payload)) : encodeConsoleEventFrame(event, payload));
    try {
      subscriber.ws.send(frame);
      return true;
    } catch {
      consoleEventSubscribers.delete(subscriber);
      try { subscriber.ws.terminate(); } catch { /* ignore */ }
      browserService.reconcile();
      return false;
    }
  }

  function broadcastConsoleEvent(
    event: string,
    payload: unknown,
    filter?: (subscriber: ConsoleEventSubscriber) => boolean,
  ): void {
    if (consoleEventSubscribers.size === 0) return;
    const encoded: { sse?: string; ws?: string } = {};
    for (const subscriber of [...consoleEventSubscribers]) {
      if (filter && !filter(subscriber)) continue;
      writeConsoleEvent(subscriber, event, payload, encoded);
    }
  }

  function broadcastObjectiveRemoved(objectiveId: string): void {
    presenceHub.invalidateTarget(`objective:${objectiveId}`);
    if (consoleEventSubscribers.size === 0) return;
    broadcastConsoleEvent(OBJECTIVE_REMOVED_SSE_EVENT, { objectiveId });
    scheduleObjectiveUseBroadcast();
  }
  function broadcastObjectiveChanged(node: ObjectiveRecord): void {
    if (consoleEventSubscribers.size === 0) return;
    const sensitiveFields = CORE_AGENT_SENSITIVE_FIELDS;
    const base = createSanitizedOpDto(node, { sensitiveFields });
    const executionMode = objectives?.executionModeOf(node.id) ?? base.executionMode;
    const sanitized = executionMode && base.executionMode !== executionMode ? { ...base, executionMode } : base;
    broadcastConsoleEvent("objective:changed", { objectiveRecord: sanitized });
    // sessions·live 목록이 바뀌면 objective-use 스냅샷도 바뀐다 — 제목만 바뀐 patch 는 스킵이 흡수한다.
    scheduleObjectiveUseBroadcast();
  }

  /**
   * 이벤트는 힌트다 — 변한 범위만 싣고 내용은 싣지 않는다. 원격 세션도 이 채널을 받으므로
   * 경로·본문이 실리면 안 되고, workspaceId(12-hex 해시)와 범위 이름만 나간다.
   */


  function broadcastUpdateAvailable(): void {
    broadcastConsoleEvent("update:available", {});
  }

  function toPublicCaptureTarget(entry: ComputerCaptureEntry) {
    return {
      id: entry.id,
      ownerKind: entry.ownerKind,
      objectiveId: entry.objectiveId,
      commodoreId: entry.commodoreId,
      actor: entry.actor,
      title: entry.title,
      offscreen: entry.offscreen === true,
      ...(entry.minimized ? { minimized: true as const } : {}),
    };
  }

  function toNativeCaptureTarget(entry: ComputerCaptureEntry) {
    return {
      ...toPublicCaptureTarget(entry),
      pid: entry.pid,
      windowId: entry.windowId,
      processStartedAt: entry.processStartedAt,
    };
  }

  function computerCaptureSnapshot() {
    const enabled = computerUse.status().enabled;
    const readyEntries = enabled
      ? [...computerCaptureTargets.values()].filter((entry) => entry.offscreen !== null)
      : [];
    const targets = readyEntries.map(toPublicCaptureTarget);
    const unavailabilities = enabled
      ? computerUse.captureUnavailabilities().flatMap((entry) => {
          const resolved = resolveCaptureOwner(entry.owner);
          if (!resolved) return [];
          return [{
            id: `unavailable:${resolved.ownerKind}:${resolved.objectiveId ?? resolved.commodoreId ?? ""}:${resolved.actor}`,
            ownerKind: resolved.ownerKind,
            objectiveId: resolved.objectiveId,
            commodoreId: resolved.commodoreId,
            actor: resolved.actor,
            reason: entry.reason,
          }];
        })
      : [];
    const unavailableOwner = computerUse.captureUnavailableOwner();
    const unavailableReason = targets.length > 0 ? null : computerUse.captureUnavailableReason();
    const unavailableObjectiveId = unavailableOwner ? computerUseMcp.objectiveIdForOwner(unavailableOwner) : null;
    const unavailableCommodoreId = unavailableOwner && !unavailableObjectiveId
      ? computerUseMcp.commodoreIdForOwner(unavailableOwner)
      : null;
    return {
      targets,
      // 구버전 셸(단일 target만 읽는 클라이언트)이 복수 창 중 다른 창을 오인 캡처하지 않도록 1개일 때만 채운다.
      target: targets.length === 1 ? targets[0]! : null,
      ...(unavailabilities.length > 0 ? { unavailabilities } : {}),
      unavailableObjectiveId,
      ...(unavailableCommodoreId ? { unavailableCommodoreId } : {}),
      // 비민감 사유 코드만. 일반 식별 실패면 싣지 않아 옛 화면·계약과 같은 모양이 남는다.
      ...(unavailableReason ? { unavailableReason } : {}),
    };
  }

  /**
   * 원격 미리보기 상태를 지금 캡처 대상·실험 설정에 맞춘다. 원격에 보일 상태가 바뀌었으면 원격 full 구독자에게만 알린다.
   * 대상은 컴퓨터 사용이 켜져 있고 화면공유 대상이 있을 때만이며, 보내기는 호스트 설정을 따른다(기본 켜짐).
   */
  function syncRemotePreview(): void {
    const enabled = computerUse.status().enabled;
    const targets = enabled
      ? [...computerCaptureTargets.values()]
        .map((entry) => toRemotePreviewTarget(entry))
        .filter((target): target is NonNullable<typeof target> => target !== null)
      : [];
    const sending = readExperimentSettings({ load: consoleSettingsStore.readSnapshot }).computerUseRemotePreview;
    computerUseRemoteStreamAdapter.sync(targets, sending);
    if (!remotePreview.update(targets, sending)) return;
    broadcastConsoleEvent(REMOTE_PREVIEW_STATE_EVENT, remotePreview.state(), receivesRemotePreviewState);
  }

  function broadcastComputerCapture(): void {
    // 원격 미리보기는 같은 대상을 따른다 — 대상이 바뀌거나 사라지면 원격에 나간 장을 그 자리에서 버린다.
    syncRemotePreview();
    const snapshot = computerCaptureSnapshot();
    const encoded = JSON.stringify(snapshot);
    if (encoded === lastComputerCaptureSnapshot) return;
    lastComputerCaptureSnapshot = encoded;
    // 미리보기가 받는 상태 그대로. "unavailable"이 「관측한 창을 식별하지 못했습니다」 문구의 유일한 근거다.
    const hasUnavailable = (snapshot.unavailabilities?.length ?? 0) > 0 || Boolean(snapshot.unavailableObjectiveId) || Boolean(snapshot.unavailableCommodoreId);
    logComputerCapture({ captureReason: "preview_state", preview: snapshot.targets.length > 0 ? "target" : hasUnavailable ? "unavailable" : "none", enabled: computerUse.status().enabled, ...(snapshot.unavailableReason ? { unavailableReason: snapshot.unavailableReason } : {}) });
    // 원격 콘솔에서 Computer Use를 시작해도 호스트 창 미리보기는 로컬 Desktop에만 보낸다.
    broadcastConsoleEvent(COMPUTER_CAPTURE_STATE_EVENT, snapshot, (subscriber) => subscriber.client === "desktop" && subscriber.audience === "local");
  }

  let computerCaptureVerification: Promise<void> | null = null;

  /** 화면공유 대상의 호스트 쪽 판정. 사유 코드와 불리언만 싣는다 — 창 제목·경로·Objective 식별자는 남기지 않는다. */
  function logComputerCapture(event: Record<string, string | boolean>): void {
    process.stdout.write(`[fleet-computer-use] ${JSON.stringify({ ts: new Date().toISOString(), scope: "capture_host", ...event })}\n`);
  }

  function runVerifyComputerCapture(candidates: readonly ComputerCaptureEntry[]): Promise<void> {
    return (async () => {
      // 시간 초과나 조회 불가는 창 소멸의 증거가 아니다. 이때는 기존 영상 경로를 사용한다.
      const unknown = { identity: "unknown", onscreen: false, minimized: false } as const;
      let changed = false;
      try {
        await Promise.all(candidates.map(async (candidate) => {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            const { identity, onscreen, minimized } = await Promise.race([
              computerUse.captureWindowState(candidate).catch(() => unknown),
              // 응답을 기다리는 Desktop의 3초 HTTP 한도 안에 대체 상태를 돌려준다.
              new Promise<typeof unknown>((resolve) => { timeout = setTimeout(() => resolve(unknown), 2500); timeout.unref(); }),
            ]);
            const current = computerCaptureTargets.get(candidate.owner);
            if (!current || current.id !== candidate.id) return;
            if (identity === "mismatch") {
              logComputerCapture({ captureReason: "verify_failed" });
              computerCaptureTargets.delete(candidate.owner);
              changed = true;
            } else if (identity === "unknown" && current.offscreen !== null) {
              // 시간 초과·조회 불가는 판정이 아니다. 이미 정한 화면 위/밖·최소화 판정을 그대로 두어, 느린 헬퍼 한 번에
              // 최소화된 창이 화면 위로 뒤집혀 카드가 사유 문구와 지연 문구 사이를 오가지 않게 한다.
              return;
            } else {
              // 첫 판정이 unknown이면 기존 영상 경로(화면 위)로 연다.
              const offscreen = identity === "matches" && !onscreen;
              // 최소화된 창은 DWM이 그리지 않아 정지 화면이 없다. 미리보기 카드가 빈 자리 대신 그 사유를 말한다(Windows 헬퍼만 싣는다).
              const isMinimized = offscreen && minimized === true;
              if (current.offscreen !== offscreen || current.minimized !== isMinimized) {
                computerCaptureTargets.set(candidate.owner, { ...current, offscreen, minimized: isMinimized });
                changed = true;
              }
            }
          } finally {
            clearTimeout(timeout);
          }
        }));
        if (changed) {
          broadcastComputerCapture();
          if (computerCaptureTargets.size === 0) watchComputerCapture();
        }
      } finally {
        computerCaptureVerification = null;
      }
    })();
  }

  async function verifyComputerCapture(): Promise<void> {
    for (let pass = 0; pass < 2; pass++) {
      const candidates = [...computerCaptureTargets.values()];
      if (candidates.length === 0) return;
      // 감시와 GET은 진행 중인 검증을 공유한다. 같은 대상의 명시적 불일치만 해제 근거다.
      computerCaptureVerification ??= runVerifyComputerCapture(candidates);
      await computerCaptureVerification;
      if (![...computerCaptureTargets.values()].some((entry) => entry.offscreen === null)) return;
    }
  }

  /** 네이티브 창 소멸은 도구 호출 없이도 일어난다. 기존 700ms 검증은 활성 대상에만 남기고 유휴에는 멈춘다. */
  function watchComputerCapture(initial = false): void {
    if (computerCaptureTargets.size === 0) {
      if (computerCaptureWatch) clearTimeout(computerCaptureWatch);
      computerCaptureWatch = null;
      computerCaptureWatchImmediate = false;
      return;
    }
    const needsImmediate = initial || [...computerCaptureTargets.values()].some((entry) => entry.offscreen === null);
    // 같은 창의 연속 관찰이 소멸 확인 시점을 계속 뒤로 미루지 않게 한다. 단, 새 미검증 대상이 오면 즉시 검증한다.
    if (computerCaptureWatch) {
      if (!needsImmediate || computerCaptureWatchImmediate) return;
      clearTimeout(computerCaptureWatch);
      computerCaptureWatch = null;
    }
    computerCaptureWatchImmediate = needsImmediate;
    const timer = setTimeout(() => {
      void verifyComputerCapture().finally(() => {
        if (computerCaptureWatch !== timer) return;
        computerCaptureWatch = null;
        computerCaptureWatchImmediate = false;
        watchComputerCapture();
      });
    }, needsImmediate ? 0 : 700);
    computerCaptureWatch = timer;
    timer.unref();
  }

  /** 집 주소는 게시한 창에만 돌아간다 — 구 앱 SSE 호환 전용. */
  function broadcastDesktopShellChanged(owner: string | "local", snapshot: DesktopShellSnapshot): void {
    broadcastConsoleEvent(
      DESKTOP_SHELL_EVENT,
      snapshot.homeOrigin === null ? emptyDesktopShell() : snapshot,
      (subscriber) => subscriber.transport === "sse" && (subscriber.audience === "local" ? "local" : subscriber.sessionHandle) === owner,
    );
  }

  /**
   * 이 세션으로 열려 있던 구독을 끝낸다. 세션이 죽어도 이미 열린 SSE는 스스로 끝나지 않으므로,
   * 남겨 두면 자격을 잃은 기기가 다음 브로드캐스트부터 Objective 갱신을 계속 받는다 — 이
   * 스트림에는 요청마다 걸리는 세션 게이트가 없다. 끊는 시점을 상대의 새로고침에 맡길 수 없다.
   * 그쪽 화면이 스스로 물러나 주기를 기다리는 것은 규약을 지키는 클라이언트에만 성립하는
   * 가정이고, 이 리스너는 인터넷을 향해 있다.
   *
   * 안내는 그 위에 얹힌다. 쿠키는 이미 무효라 다음 요청이 401이 되는데, SPA가 떠 있는 동안에는
   * 그 401을 아무도 마주치지 않는다 — 이 이벤트가 원격 화면에 안내를 띄우는 유일한 신호다.
   * 사유를 함께 싣는 이유는, 주인이 되찾은 것과 다른 기기가 이어받은 것이 그 화면 앞에 앉은
   * 사람에게 서로 다른 일을 뜻하기 때문이다.
   *
   * `reason`이 null이면 닫기만 하고 아무것도 말하지 않는다. 닫는 일과 알리는 일을 가르는 것이
   * 이 인자의 존재 이유다 — 둘을 하나로 두면 안내를 건너뛰는 자리가 정리까지 함께 건너뛴다.
   */
  function endSessionStreams(handle: string, reason: ControlReclaimedReason | null): void {
    if (consoleEventSubscribers.size === 0) return;
    const data = reason === null ? null : encodeSseData(CONTROL_RECLAIMED_EVENT, controlReclaimedSnapshot(reason));
    for (const subscriber of [...consoleEventSubscribers]) {
      if (subscriber.sessionHandle !== handle) continue;
      consoleEventSubscribers.delete(subscriber);
      if (subscriber.transport === "ws") {
        // 계약 7.1: WebSocket은 close 프레임 없이 끊고(1006) 사유는 HTTP 계약 프로브로 읽는다.
        try { subscriber.ws.terminate(); } catch (error) { recordFailure("session_stream_close_failed", error); }
        continue;
      }
      try {
        // 명시적 회수 안내만 이미 무효인 세션에 보낸다. 만료는 프레임 없이 끝난다.
        if (data !== null) subscriber.res.write(data);
        subscriber.res.end();
      } catch (error) {
        try { subscriber.res.destroy(); } catch (failure) { recordFailure("session_stream_destroy_failed", failure); }
        recordFailure("session_stream_close_failed", error);
      }
    }
  }

  /**
   * Objective 브라우저를 열 수 있는가. 엔진은 이 Console 을 관리하는 Desktop 하나에만 고정된다.
   * 원격 세션이나 브라우저·모바일 화면이 붙어도 멈추거나 호스트를 바꾸지 않는다.
   */
  function readExecutionHost(): BrowserExecutionHost {
    if (desktop === null || desktop.owner.kind !== "desktop") return { managed: false, connected: false, status: "unmanaged", hostLabel: null, platform: null, accessPath: null };
    const hello = desktopEngine.executionHello();
    const connected = desktopEngine.connected && desktopEngine.currentHost === "manager";
    const hostLabel = typeof hello?.hostLabel === "string" && hello.hostLabel.length > 0 && !/[\\/]/.test(hello.hostLabel) ? hello.hostLabel : null;
    return { managed: true, connected, status: connected ? "connected" : "manager_disconnected", hostLabel, platform: hello?.platform ?? null, accessPath: hello?.accessPath ?? null };
  }

  function browserAvailability(): BrowserAvailability {
    const executionHost = readExecutionHost();
    const available = executionHost.status === "connected";
    return { available, reason: available ? null : "desktop_required", host: executionHost.managed ? "manager" : null, executionHost };
  }

  function surfaceModeOf(subscriber: ConsoleEventSubscriber): BrowserSurfaceModeKind {
    return browserSurfaceMode({
      loopback: subscriber.audience === "local",
      desktopShell: subscriber.client === "desktop",
      managingShellProven,
      remoteControl: subscriber.remoteDesktop && shellHasRemoteControl(subscriber.sessionHandle),
    });
  }

  function surfaceModeOfRequest(req: http.IncomingMessage): BrowserSurfaceModeKind {
    return browserSurfaceMode({
      loopback: isLoopbackListener(req),
      desktopShell: clientKindOf(req) === "desktop",
      managingShellProven,
      remoteControl: isRemoteDesktopSurface(req),
    });
  }

  function isManagingDesktopProcess(req: http.IncomingMessage): boolean {
    return managerGate(req) === "ok";
  }

  function managerGate(req: http.IncomingMessage): "ok" | "missing" | "forbidden" {
    if (desktop === null || desktop.owner.kind !== "desktop") return "forbidden";
    if (!isLockAuthorized(req)) return "missing";
    if (req.headers["sec-fetch-site"] !== undefined) return "forbidden";
    const owner = req.headers[DESKTOP_BROWSER_OWNER_HEADER];
    return owner === desktop.owner.id ? "ok" : "forbidden";
  }

  function isNativeBrowserWrite(req: http.IncomingMessage): boolean {
    if (!isLoopbackListener(req)) return false;
    if (isManagingDesktopProcess(req)) return true;
    // 관리 셸의 렌더러는 publishShellHome 이 managingShellProven 을 세운 뒤에야 여기 든다.
    // 그 전 제안 설정 읽기·쓰기는 라우트가 루프백·같은 출처로 따로 받는다. 비밀번호 라우트는 이 판정을 그대로 요구한다.
    return managingShellProven && clientKindOf(req) === "desktop";
  }

  /** 그 셸 게시가 `browser-remote-control` 을 가지고 있는가. homeOrigin 이 없어 게시가 지워지면 자격도 없다. */
  function shellHasRemoteControl(owner: string | null): boolean {
    if (owner === null) return false;
    return desktopShellsByOwner.get(owner)?.capabilities?.includes(DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY) === true;
  }

  /**
   * 원격 조작을 쓸 수 있는 요청. 루프백이 아니고, Electron UA 이며, Origin 이 이 리스너와 같고,
   * full 원격 세션이며, 그 세션의 셸이 원격 조작 능력을 게시했다.
   * 웹·모바일·monitoring·미인증은 여기서 떨어진다. 제안 설정·비밀번호 금고는 이 판정을 쓰지 않는다.
   */
  function isRemoteBrowserControl(req: http.IncomingMessage): boolean {
    if (!isExactConsoleOrigin(req)) return false;
    const session = remoteDesktopSession(req);
    return session !== null && shellHasRemoteControl(session.handle);
  }

  /**
   * 창 표면을 `remote` 로 볼 자격. 쓰기는 exact Origin 을 요구하지만, Chromium 은 같은 출처 GET 에 Origin 을
   * 싣지 않으므로 표면 판정은 Sec-Fetch-Site same-origin 도 받는다. 세션 유휴는 이 판정이 요청 안에서만 갱신한다.
   */
  function isRemoteDesktopSurface(req: http.IncomingMessage): boolean {
    if (!isExactConsoleOrigin(req) && !isSameOriginConsoleRead(req)) return false;
    const session = remoteDesktopSession(req);
    return session !== null && shellHasRemoteControl(session.handle);
  }

  /** full 원격 세션의 Electron 창. 루프백·웹·모바일·monitoring 은 null. resolveSession 이 유휴를 늘리므로 방송 루프에서는 부르지 않는다. */
  function remoteDesktopSession(req: http.IncomingMessage): { readonly handle: string } | null {
    if (isLoopbackListener(req) || clientKindOf(req) !== "desktop") return null;
    const listener = listenerForRequest(req);
    if (listener === null || listener.audience === "local") return null;
    const session = access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience);
    if (session === null || session.access !== "full") return null;
    return { handle: session.handle };
  }

  function viewerSubscriptionOf(req: http.IncomingMessage): { readonly fullDesktop: boolean; readonly owner: string | null } {
    const session = remoteDesktopSession(req);
    const sameConsole = isExactConsoleOrigin(req) || isSameOriginConsoleRead(req);
    return { fullDesktop: session !== null && sameConsole, owner: session?.handle ?? null };
  }

  function subscriptionRemoteControl(subscription: { readonly fullDesktop: boolean; readonly owner: string | null }): boolean {
    return subscription.fullDesktop && shellHasRemoteControl(subscription.owner);
  }

  function viewerFrameRead(req: http.IncomingMessage): "ok" | "unauthorized" | "forbidden" {
    const listener = listenerForRequest(req);
    if (listener === null) return "forbidden";
    if (listener.audience === "remote" && !access.resolveSession(readSessionCookie(req.headers, listener.port), listener.audience)) {
      return "unauthorized";
    }
    // 브라우저 viewer/* 경로와 원격 스트림의 browser 채널은 Desktop 셸 전용이다. 원격 웹·모바일은 닫는다.
    if (clientKindOf(req) !== "desktop" || isMobilePresenceRequest(req)) return "forbidden";
    const admitted = req.method === "POST" ? isExactConsoleOrigin(req) : isSameOriginConsoleRead(req);
    return admitted ? "ok" : "forbidden";
  }

  /**
   * 관리하지 않는 Desktop 에 투영을 흘린다. 제어권·포인터·대화상자·프롬프트는 투영에 있으므로
   * 그 값만 바뀌어도 프레임이 달라져 다시 쓴다. 조작 자격은 구독자마다 달라 프레임도 구독자마다 만든다.
   */
  function broadcastBrowserViewer(): void {
    if (browserViewerSseSubscribers.size === 0) return;
    settleRemoteExpiry();
    for (const [res, subscription] of [...browserViewerSseSubscribers]) {
      if (res.writableEnded || res.destroyed) {
        browserViewerSseSubscribers.delete(res);
        continue;
      }
      const data = encodeSseData(DESKTOP_BROWSER_VIEWER_EVENT, browserService.viewerSnapshot(GLOBAL_BROWSER_OWNER_ID, { remoteControl: subscriptionRemoteControl(subscription) }));
      if (subscription.last === data) continue;
      browserViewerSseSubscribers.set(res, { ...subscription, last: data });
      try {
        res.write(data);
      } catch {
        browserViewerSseSubscribers.delete(res);
      }
    }
  }

  function broadcastBrowserState(state: ReturnType<BrowserService["state"]>): void {
    if (consoleEventSubscribers.size === 0) return;
    for (const subscriber of [...consoleEventSubscribers]) {
      if (subscriber.client === "objective-browser") continue;
      writeConsoleEvent(subscriber, BROWSER_STATE_EVENT, { ...state, surfaceMode: surfaceModeOf(subscriber) });
    }
  }

  function broadcastDesktopThemeToOwner(owner: string): void {
    if (desktopThemeSseSubscribers.size === 0) return;
    settleRemoteExpiry();
    const theme = consoleSettingsStore.load().general?.theme ?? "dark";
    const fonts = resolveConsoleFonts(consoleSettingsStore.load());
    const data = encodeSseData(DESKTOP_THEME_EVENT, desktopThemeSnapshot(theme, fonts, {
      transparentOverlay: desktopTransparentOverlayOwners.has(owner),
    }));
    for (const [res, subscriberOwner] of [...desktopThemeSseSubscribers]) {
      if (res.writableEnded || res.destroyed) {
        desktopThemeSseSubscribers.delete(res);
        continue;
      }
      if (subscriberOwner !== owner) continue;
      try {
        res.write(data);
      } catch {
        desktopThemeSseSubscribers.delete(res);
      }
    }
  }

  function setDesktopTransparentOverlay(owner: string, transparent: boolean): void {
    const changed = transparent
      ? !desktopTransparentOverlayOwners.has(owner) && (desktopTransparentOverlayOwners.add(owner), true)
      : desktopTransparentOverlayOwners.delete(owner);
    if (changed) broadcastDesktopThemeToOwner(owner);
  }

  function broadcastDesktopThemeChanged(theme: ConsoleThemeId): void {
    if (desktopThemeSseSubscribers.size === 0) return;
    settleRemoteExpiry();
    const fonts = resolveConsoleFonts(consoleSettingsStore.load());
    const defaultData = encodeSseData(DESKTOP_THEME_EVENT, desktopThemeSnapshot(theme, fonts));
    let transparentData: string | null = null;
    for (const [res, owner] of [...desktopThemeSseSubscribers]) {
      if (res.writableEnded || res.destroyed) {
        desktopThemeSseSubscribers.delete(res);
        continue;
      }
      try {
        if (owner !== null && desktopTransparentOverlayOwners.has(owner)) {
          transparentData ??= encodeSseData(DESKTOP_THEME_EVENT, desktopThemeSnapshot(theme, fonts, { transparentOverlay: true }));
          res.write(transparentData);
        } else {
          res.write(defaultData);
        }
      } catch {
        desktopThemeSseSubscribers.delete(res);
      }
    }
  }

  /**
   * 원격 구독자가 섞일 수 있는 방송 앞에서 만료를 지금 시각으로 판정한다. 레지스트리의 만료 시계는
   * 기기가 잠들었다 깨면 늦게 울린다 — 그 사이 끝난 세션에 프레임이 나가지 않게, 만료된 세션의
   * 연결은 이 자리에서 종료 신호로 먼저 파기된다(그래서 아래 루프는 파기된 응답을 건너뛴다).
   * prune은 유휴 수명을 늘리지 않는다. 서버가 내보내는 이벤트는 사람의 활동이 아니다.
   */
  function settleRemoteExpiry(): void {
    access.prune();
  }

  function openDesktopSse(res: http.ServerResponse, event: string, snapshot: unknown): void {
    res.writeHead(200, withSecurityHeaders({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    }));
    res.write(":connected\n\n");
    res.write(encodeSseData(event, snapshot));
  }

  function broadcastDesktopShellUpdate(owner: string | "local", snapshot: DesktopShellUpdateSnapshot): void {
    broadcastConsoleEvent(
      DESKTOP_SHELL_UPDATE_EVENT,
      snapshot,
      (subscriber) => subscriber.transport === "sse" && (subscriber.audience === "local" ? "local" : subscriber.sessionHandle) === owner,
    );
  }

  /**
   * 한 셸 주인이 남긴 것을 한꺼번에 잊는다 — 게시한 집 주소, 그 셸의 갱신 상태, 걸어 둔 갱신 명령.
   * 세션 회수·페어링 회수·축출·원격 중지가 모두 이 문을 지나므로 셋이 갈라질 수 없다.
   */
  function forgetShellOwner(owner: string | "local"): void {
    desktopShellsByOwner.delete(owner);
    desktopShellUpdatesByOwner.delete(owner);
    desktopShellUpdateCommandsByOwner.delete(owner);
    desktopTransparentOverlayOwners.delete(owner);
  }

  function readDesktopShellUpdateCommand(owner: string | "local"): DesktopShellUpdateCommandSnapshot {
    const pending = desktopShellUpdateCommandsByOwner.get(owner);
    if (pending === undefined) return emptyDesktopShellUpdateCommand();
    if (Date.now() - pending.at <= SHELL_UPDATE_COMMAND_TTL_MS) return pending.snapshot;
    desktopShellUpdateCommandsByOwner.delete(owner);
    return emptyDesktopShellUpdateCommand();
  }

  function publishDesktopShellUpdateCommand(owner: string | "local", command: DesktopShellUpdateCommandKind): void {
    const snapshot: DesktopShellUpdateCommandSnapshot = { command, commandId: `${Date.now()}-${crypto.randomUUID()}` };
    desktopShellUpdateCommandsByOwner.set(owner, { snapshot, at: Date.now() });
    if (desktopShellUpdateCommandSseSubscribers.size === 0) return;
    settleRemoteExpiry();
    const data = encodeSseData(DESKTOP_SHELL_UPDATE_COMMAND_EVENT, snapshot);
    for (const [res, subscriber] of [...desktopShellUpdateCommandSseSubscribers]) {
      if (res.writableEnded || res.destroyed) {
        desktopShellUpdateCommandSseSubscribers.delete(res);
        continue;
      }
      if (subscriber !== owner) continue;
      try {
        res.write(data);
      } catch {
        desktopShellUpdateCommandSseSubscribers.delete(res);
      }
    }
  }

  function publishDesktopWindowCommand(owner: string | "local", command: DesktopWindowCommand, spaceId?: string): void {
    if (desktopWindowCommandSseSubscribers.size === 0) return;
    settleRemoteExpiry();
    const data = encodeSseData(DESKTOP_WINDOW_COMMAND_EVENT, { command, ...(spaceId !== undefined ? { spaceId } : {}) });
    for (const [res, subscriber] of [...desktopWindowCommandSseSubscribers]) {
      if (res.writableEnded || res.destroyed) {
        desktopWindowCommandSseSubscribers.delete(res);
        continue;
      }
      if (subscriber !== owner) continue;
      try {
        res.write(data);
      } catch {
        desktopWindowCommandSseSubscribers.delete(res);
      }
    }
  }

  function persistDurableState(): void {
    try {
      saveDurableState(deletionCoordinator.list());
    } catch (error) {
      console.warn(`[fleet-console] Durable state save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function snapshotDurableState(deletionTombstones: ReturnType<typeof deletionCoordinator.list>): DurableConsoleState {
    return { version: STATE_VERSION, objectiveRecords: objectiveRecords.list(), deletionTombstones };
  }

  function saveDurableState(deletionTombstones: ReturnType<typeof deletionCoordinator.list>, archives = archiveStorage.entries()): void {
    const nextIds = new Set(deletionTombstones.map((item) => item.deletionId));
    const present = new Set([...objectiveRecords.list().map((node) => node.id), ...archives.map((entry) => entry.objectiveRecord.id)]);
    const purged = deletionCoordinator.list().filter((item) => !nextIds.has(item.deletionId))
      .flatMap(deletionObjectiveRecords).filter((node) => !present.has(node.id));
    const previousRevision = archiveStorage.revision();
    archiveStorage.save(snapshotDurableState(deletionTombstones), archives, purged.map((node) => archiveEvent("objective:purged", node)));
    if (archiveStorage.revision() !== previousRevision) publishArchiveChanged();
  }

  function sanitizeArchiveObjective(node: ObjectiveRecord, includeSessionNames = false): ObjectiveRecord {
    const sensitiveFields = CORE_AGENT_SENSITIVE_FIELDS;
    const base = createSanitizedOpDto(node, { sensitiveFields, includeSessionNames });
    const executionMode = objectives?.executionModeOf(node.id) ?? base.executionMode;
    return executionMode && base.executionMode !== executionMode ? { ...base, executionMode } : base;
  }

  function publishArchiveChanged(): void {
    publishPluginEvent("objective:archive-changed", { revision: objectiveRecordArchive.revision(), total: archiveStorage.entries().length });
    publishPluginEvent("objective:cluster-changed", { removedIds: [...pendingClusterRemoved], objectiveRecords: objectiveRecords.list().map((node) => sanitizeArchiveObjective(node)) });
    pendingClusterRemoved.clear();
    // 보관·복원은 live 목록을 통째로 바꾼다 — 그 Objective 에 걸린 요청·허가의 필터가 여기서 다시 맞춰진다.
    scheduleObjectiveUseBroadcast();
  }

  async function stopServer(): Promise<void> {
    const current = server;
    const currentLoopback = loopbackServer;
    const currentLock = lockHandle;
    server = null;
    loopbackServer = null;
    lockHandle = null;
    remoteStreamHub.revokePublishers("publisher-disconnected");
    activeLockFile = null;
    activeEndpoint = null;
    objectiveRecordArchive.dispose();
    deletionCoordinator.dispose();
    computerCaptureTargets.clear();
    watchComputerCapture();
    // 입력 제어는 HTTP·플러그인 정리에 막히기 전에 회수하고 신규 호출도 닫는다.
    const stoppingRecord = recordMcp?.dispose();
    const stoppingComputerUse = computerUseMcp.dispose();
    const stoppingBrowser = browserMcp.dispose();
    chrome.dispose();
    const stoppingChrome = chromeMcp.dispose();
    try {
      await Promise.all([
        stoppingRecord,
        stoppingComputerUse,
        stoppingBrowser,
        stoppingChrome,
        closeHttpServer(current),
        closeHttpServer(currentLoopback),
      ]);
    } finally {
      await disposeConsoleResources(currentLock);
    }
  }
  lifecycle.setShutdown(stopServer);

  const { handleChatFilePreview, handleTheaterFoldersList, handleTheaterFolderGrants, handleDeferredDeletionRestore } = createWorkspaceRoutes({
    paths: workspacePaths, folderGrants, deletionCoordinator, isTerminalAuthorized, readJsonBody, writeJson,
    localDesktop: (req) => isLoopbackListener(req) && clientKindOf(req) === "desktop",
  });

  const updates = createUpdatesRoutes({
    releaseNotes, updateCheck, updateApply, durablePaths, release, version, channel, isExactConsoleOrigin, isLoopbackListener, readJsonBody, writeJson, readUrl,
    serverId: () => serverId ??= ensureConsoleServerId(durablePaths.dir), installation: classifyUpdateInstallation(release.packageRoot, desktop),
    live: (req) => requestLifetime(req).isLive(), invalidate: broadcastUpdateAvailable,
    currentRuntime: () => ({ lockHandle, activeEndpoint, activeLockFile }), stopAfterAcceptedUpdateApply,
  });
  const { handleObserverReleaseNotes, handleUpdateProgress, handleUpdateCheck, handleUpdateApply } = updates;
  const updateManagerRoutes = createUpdateManagerRoutes({ coordinator: updates.getCoordinator, isLoopbackListener, managerGate, readJsonBody, writeJson, withSecurityHeaders });

  const { handleAccessJoin } = createPairingRoutes({ access, pairedDeviceStore, remoteJoinGuard, listenerForRequest, readJsonBody, writeJson, withSecurityHeaders });

  const { handleRemoteAccessStatus, handleAccessLinkRevoke, handleAccessSessionRevoke, handlePairedDeviceRevoke, handleRemoteIdentityRotation, handleAccessLinkIssue } = createRemoteAdminRoutes({ access, pairedDeviceStore, remoteJoinGuard, remoteIdentityStore, remoteEndpointStore, consoleSettingsStore, readListenerState: () => ({ listeners, remoteFingerprint, remoteLastError }), isLoopbackListener, isAccessAdminAuthorized, writeJson, withSecurityHeaders, reconcileRemoteIdentity, consoleLabel, onPairingRevoked: (pairingId) => presenceHub.revokePairing(pairingId) });

  const { handleRemoteHosts, handleLocalConsoles } = createRemoteHostsRoutes({ remoteHostStore, readListeners: () => listeners, listLocalConsoles, isLoopbackListener, isRemoteHostWriteAuthorized, readJsonBody, writeJson, writeNoContent });

  const returnedServer: ConsoleServer = {
    host,
    port,
    async start(lockPaths) {
      if (isReady() && lockHandle) return lockHandle.payload.endpoint;
      return lifecycle.startup(() => startConsole(lockPaths));
    },
    stop() {
      return lifecycle.requestStop("api");
    },
  };

  async function startConsole(lockPaths: { readonly dir: string; readonly lockFile: string }): Promise<string> {
    try {
      const result = await listenConsolePort(resolveConsolePortListenPlan());
      server = result.srv;
      loopbackServer = result.localLoopbackServer;
      portState = result.portState;
      // 실제 포트만 먼저 확보한다. 패자는 제품 상태를 읽어 복원하거나 플러그인을 실행하기 전에 끝난다.
      lockHandle = await lock.acquireLock({ dir: lockPaths.dir, lockFile: lockPaths.lockFile, pid: process.pid, port: result.actualPort, endpoint: result.endpoint, version, ...(desktop ? { owner: desktop.owner } : {}) });
      lifecycle.lockAcquired(lockHandle.payload);
      // Earlier instances' exit records are pruned only by the lock owner, after it took the lock (I3).
      pruneConsoleExitRecords(lockPaths.lockFile);
      activeLockFile = lockPaths.lockFile;
      activeEndpoint = result.endpoint;
      // 워크스페이스 승계·옛 렌더 트리 회수·설정 기본값 확정도 durable writer의 일이다.
      adoptLegacyWorkspaces(fleetDataDir, durablePaths.dir);
      reclaimLegacyTrees(fleetDataDir, durablePaths.dir);
      retireConsoleData(durablePaths.dir);
      serverId = ensureConsoleServerId(durablePaths.dir);
      consoleSettingsStore.load();
      await rehydrateDurableState();
      // 먼저 같은 캐시의 읽기 포트를 라우팅에 건넨다. 자동 조회는 여전히 기동 완료 뒤에만 시작한다.
      const quotaProcesses = processesFor("feature:quota");
      // Desktop 중계는 리스너 Origin을 보낸다. 웹의 같은 출처 GET만 Origin 생략을 허용한다.
      const isLocalCliRequest = (req: http.IncomingMessage) => isLoopbackListener(req) && isWriteAdmitted(req)
        && (req.method === "GET" ? isSameOriginConsoleRead(req) : isExactConsoleOrigin(req));
      const quotaFeature = createQuotaFeature({
        isLocalCliRequest,
        server: consoleFeaturePorts.server,
        antigravityCache: antigravityQuotaCache,
        readAntigravityUsage: async (signal) => readAntigravityUsage({ processes: quotaProcesses, signal, runtimeHome: await execution.homes.antigravityHome() }),
        http: consoleFeaturePorts.http, security: consoleFeaturePorts.security,
      });
      featureCleanupCallbacks.add(() => quotaFeature.dispose());
      const execution = await startConsoleExecution(createConsoleRuntimeContext({
        consoleControl,
        isCommanderSession: (sessionId) => {
          if (!objectives) throw new Error("objectives_unavailable");
          return objectives.isCommanderSession(sessionId);
        },
        objectiveCliSession: {
          role: (sessionId) => objectives?.cliSessionContext.role(sessionId) ?? null,
          boardUpdatedAt: (sessionId) => objectives?.cliSessionContext.boardUpdatedAt(sessionId),
          decorateOpeningPrompt: (sessionId, opening, prompt) =>
            objectives ? objectives.cliSessionContext.decorateOpeningPrompt(sessionId, opening, prompt) : prompt,
        },
        host: { ...consoleFeaturePorts, computerUseMcp, ...browserHosts, recordMcp, useRequests, useContext, requestLifetime, lifecycle: { registerCleanup: (cleanup) => { executionCleanupCallbacks.add(cleanup); return () => executionCleanupCallbacks.delete(cleanup); } } },
        dataDir: durablePaths.dir,
        recordFailure,
        agentOptions,
        spawnAgentProcess: createAgentProcessSpawner(ownedProcesses, recordFailure, { hideMcpCredentials: localKeyRequired }),
        routes: routeRegistry, upgrades: upgradeRegistry, catalog: executionApiCatalog,
      }), consoleActions, {
        readAntigravityQuota: quotaFeature.readAntigravityQuota,
        // 인증 자식은 실패 시 stderr를 기록하는 에이전트 진단 경로에 태우지 않는다.
        spawnCliAuthProcess: processesFor("feature:models").spawnOwned,
        isLocalCliRequest, resolveAgy: () => resolveAgyForAuth(quotaProcesses), syncAntigravityAuth: quotaFeature.syncAntigravityAuth,
      }, {
        chatHistory,
        pluginHomes: () => commodore?.pluginHomes,
        mcpRelay: () => commodore?.mcpRelay,
        commodorePluginDirs: (commodoreId) => commodore?.pluginDirs(commodoreId) ?? [],
        commodorePluginEnv: (commodoreId) => commodore?.pluginEnv(commodoreId) ?? {},
      });
      runtimeHomes = execution.homes;
      coreLaunchKinds = execution.launchKinds;
      attachmentsForPlugin = execution.attachmentsForPlugin;
      ensureClaudeNativeModels = execution.ensureClaudeNativeModels;
      resolveClaudeExecutable = execution.resolveClaudeExecutable;
      readModelCompactCeiling = execution.readModelCompactCeiling;
      readCatalogProviderStatuses = execution.readProviderStatuses;
      stopForArchive = execution.stopForArchive;
      purgeCoreObjective = execution.purgeObjective;
      // 통합 이벤트 WebSocket 구독자에게 에이전트 관측 이벤트를 직접 방송한다(구 앱은 `/api/v1/agent/events` SSE 어댑터를 계속 쓴다).
      executionCleanupCallbacks.add(execution.subscribeSessionEvents((event) => {
        if (event.type === "session:updated") {
          broadcastConsoleEvent("session:updated", { session: event.session }, (subscriber) => subscriber.transport === "ws");
        } else if (event.type === "session:attention") {
          broadcastConsoleEvent("session:attention", { session: event.session, reason: event.reason }, (subscriber) => subscriber.transport === "ws");
        }
      }));
      // 사령관·지휘관만 받는 모델 후보 도구 — 사령관은 세션 묶음으로, 지휘관은 예약 HTTP 서버로 받는다.
      const catalogModelsTool = createCatalogModelsTool(execution.readEnabledModels);
      const deletedOwnerKeys = new Map<string, { objectives: Set<string>; avatars: Set<string> }>();
      const ownerRecords = (id: string) => [...new Map([
        ...objectiveRecords.list(), ...archiveStorage.entries().map((entry) => entry.objectiveRecord),
        ...deletionCoordinator.list().flatMap(deletionObjectiveRecords),
      ].filter((node) => node.commodoreId === id).map((node) => [node.id, node])).values()];
      // 사령관이 생기거나 지워지거나 이름·순서가 바뀌면 스페이스 목록이 바뀐다. 탭 사건이 없어도 셸의 그리드가 따라오게 브라우저 상태를
      // 다시 흘린다 — 탭이 없던 사령관을 지우면 closeSpace 가 흘릴 것이 없어, 이 길이 아니면 지워진 칸이 남는다.
      consoleFeaturePorts.events.subscribe(COMMODORE_CHANNEL, (payload) => {
        const event = payload as CommodoreEvent;
        if (event.op === "removing" || event.op === "removed"
          || (event.op === "state" && (event.change === "created" || event.change === "alias" || event.change === "order"))) browserService.spacesChanged();
      });
      const composerTools = {
        browserAvailable: () => browserService.available(),
        chromeAvailable: chrome.connected,
        tab: (id: string) => browserService.referenceTab(id),
        computerStatus: async (req: http.IncomingMessage) => isLoopbackListener(req) && computerUse.status().enabled ? computerUse.readStatus({ freshPermissions: true }) : null,
      };
      const worldStampCount = () => theWorldFeature.stateStore?.readState().state.unlockedStamps.length ?? 0;
      commodore = createCommodoreFeature({
        worldStampCount,
        composerTools,
        approvals,
        // 사령관 호스트는 아바타 책을 직접 읽지 않는다 — 사령관 키의 모습에서 말투만 건넨다.
        voiceOf: (commodoreId) => { const look = avatarStore.load().avatars[commodoreAvatarKey(commodoreId)]; return look ? mongleVoiceOf(look.base) : null; },
        rosterLookOf: (commodoreId) => { const look = avatarStore.load().avatars[commodoreAvatarKey(commodoreId)]; return look ? { base: look.base, tone: look.tone } : null; },
        // 진행 중 지휘관 — 목표 목록·세션 관측은 조립만 읽고, 계약 모양과 고정 정렬은 명부 도우미가 접는다.
        rosterCommandersOf: (commodoreId, stalled) => {
          const boards = objectives?.listAll().filter((objective) => objective.commodoreId === commodoreId) ?? [];
          const sessions = new Map(execution.listSessions().map((session) => [session.sessionId, session]));
          const asking = new Set(useRequests.list().requests.map((request) => request.objectiveId));
          const book = avatarStore.load().avatars;
          const lookOf = (id: string) => { const face = book[objectiveRecordAvatarKey(id)]; return face ? { base: face.base, tone: face.tone } : null; };
          // 화면의 공개 활동 축과 같다 — 세션이 휴면이면 ended, 허용을 기다리면 awaiting 이다.
          const activityOf = (id: string): ConsoleRosterActivity => {
            const session = sessions.get(id);
            if (!session) return objectiveRecords.get(id)?.restoredDormant === true ? "ended" : "idle";
            const runtime = sessionRuntime(session);
            return runtime.lifecycle === "dormant" ? "ended" : asking.has(id) ? "awaiting" : runtime.activity;
          };
          const stepOf = (id: string) => { const step = sessions.get(id)?.step; return step ? { step } : {}; };
          const sources: RosterCommanderSource[] = [];
          let holds = 0;
          for (const objective of boards) {
            const personHolds = rosterPersonHolds(objective);
            if (objective.archived !== true || objective.done) holds += personHolds.length;
            if (objective.archived === true || objective.removed) continue;
            const personWaiting = !objective.done && personHolds.length > 0;
            const commanderObs = consoleControl.observe(objective.id);
            const commanderActivity = commanderObs?.lifecycle === "live" ? commanderObs.activity : undefined;
            const glyph = sidebarRowGlyph({ done: objective.done !== null, awaitingReview: objective.awaitingReview, started: isObjectiveStarted(objective, commanderActivity) });
            if (glyph === "done" || !isSidebarRowListed(glyph, personWaiting)) continue;
            const times = [objective.boardUpdatedAt ?? objective.createdAt];
            const stamp = (id: string) => { const updated = objectiveRecords.get(id)?.ts.updatedAt; if (updated !== undefined) times.push(updated); };
            if (objective.hasSession) stamp(objective.id);
            for (const member of objective.members) stamp(member.id);
            const activities = [objective.id, ...objective.members.map((member) => member.id)].map((id) => consoleControl.observe(id)?.activity);
            const own = activityOf(objective.id);
            // 묶음과 같은 순서 — 대표 임무(끝나지 않은 첫 임무, 없으면 마지막 임무)의 차례이고 임무 없는 구성원은 뒤다.
            const turnOf = (id: string) => {
              const own = objective.missions.flatMap((mission, index) => mission.objectiveId === id ? [{ index, done: mission.done }] : []);
              return (own.find((mission) => !mission.done) ?? own.at(-1))?.index ?? objective.missions.length;
            };
            const working = [...objective.members].sort((left, right) => turnOf(left.id) - turnOf(right.id)).flatMap((member) => {
              const activity = activityOf(member.id);
              return activity === "running" || activity === "background" || activity === "awaiting"
                ? [{ id: member.id, name: member.role, activity, look: lookOf(member.id), ...stepOf(member.id) }] : [];
            });
            const activity = own === "ended" ? own : liftNestedActivity(own, working.map((member) => member.activity));
            const notes = objectiveRowNoteKinds(objective, { active: true, stalled }, false);
            sources.push({
              id: objective.id, title: objective.title, activityAt: Math.max(...times),
              ...objectiveProgress(objective),
              run: consoleRosterRun(personWaiting, activities), waiting: personWaiting || activity === "awaiting",
              look: lookOf(objective.id),
              ...(objective.executionMode ? { executionMode: objective.executionMode } : {}),
              row: {
                activity, ...stepOf(objective.id),
                ...(glyph ? { glyph } : {}),
                ...(personWaiting ? { personTurnAt: Math.min(...personHolds.map((hold) => hold.at)) } : {}),
                ...(objective.dueDate ? { due: objective.dueDate } : {}),
                ...(notes.length ? { notes } : {}),
                ...(working.length ? { members: working.slice(0, CONSOLE_ROSTER_MAX_ROW_MEMBERS) } : {}),
              },
            });
          }
          const handoff = browserService.handoffReason(commodoreBrowserSpaceId(commodoreId));
          return { ...consoleRosterCommanders(sources), holds, ...(handoff ? { handoff } : {}) };
        },
        modelTools: { name: FLEET_MODELS_MCP_SERVER, tools: [catalogModelsTool], alwaysLoad: true },
        ownership,
        folderGrants,
        deletion: {
          preview: (id) => {
            const boards = objectives?.listAll().filter((objective) => objective.commodoreId === id) ?? [];
            const records = ownerRecords(id);
            const ids = new Set([...boards.map((board) => board.id), ...records.map((node) => node.id)]);
            const sessions = new Set(records.flatMap((node) => archiveSessionNodes(node).map((session) => session.id)));
            const archived = archiveStorage.entries().filter((entry) => entry.objectiveRecord.commodoreId === id).length;
            return { objectives: { total: ids.size, active: boards.filter((board) => !board.done && !board.archived && !board.removed).length, archived },
              runningSessions: execution.listSessions().filter((session) => sessions.has(session.sessionId) && ["starting", "registered"].includes(session.status)).length };
          },
          stopObjectives: async (id) => {
            // 이미 시작한 보관 전이가 정지 뒤 저장하지 않도록 소유자 차단 후 큐를 비운다.
            await objectiveRecordArchive.settled();
            for (const node of ownerRecords(id).flatMap(archiveSessionNodes)) await execution.stopForArchive(node, false);
            await browserService.closeSpace(commodoreBrowserSpaceId(id));
            await chromeMcp.revokeCommodore(id);
          },
          detachObjectives: (id) => {
            const previous = objectiveRecords.list(), tombstones = deletionCoordinator.list();
            const records = ownerRecords(id);
            const boards = objectives?.listAll().filter((objective) => objective.commodoreId === id) ?? [];
            const ids = new Set([...boards.map((board) => board.id), ...records.map((node) => node.id)]);
            const avatarIds = new Set([...records.flatMap((node) => archiveSessionNodes(node).map((session) => session.id)), ...boards.flatMap((board) => [board.id, ...board.members.map((member) => member.id)])]);
            const nextTombstones = tombstones.flatMap<(typeof tombstones)[number]>((tombstone) => {
              if (tombstone.kind === "objectiveRecord") return tombstone.objectiveRecord.commodoreId === id ? [] : [tombstone];
              return [{ ...tombstone, objectiveRecords: tombstone.objectiveRecords.filter((node) => node.commodoreId !== id), archived: Object.fromEntries(Object.entries(tombstone.archived ?? {}).filter(([key]) => !ids.has(key))) }];
            });
            objectiveRecords.replace(previous.filter((node) => node.commodoreId !== id));
            deletionCoordinator.load(nextTombstones);
            const restoreScope = archiveStorage.dropOwner(id);
            deletedOwnerKeys.set(id, { objectives: ids, avatars: avatarIds });
            return { removedObjectives: ids.size,
              rollback: () => { restoreScope(); objectiveRecords.replace(previous); deletionCoordinator.load(tombstones); deletedOwnerKeys.delete(id); },
              committed: () => {
                objectives?.forgetOwner(id);
                objectiveRecordArchive.forgetOwner(id);
                for (const objectiveId of new Set([...ids, ...avatarIds])) {
                  purgeCoreObjective?.(objectiveId);
                  publishPluginEvent(OBJECTIVE_DELETED_EVENT_CHANNEL, { objectiveId, pluginId: null, type: "agent" }, true);
                  broadcastObjectiveRemoved(objectiveId);
                }
                persistDurableState();
              },
            };
          },
          cleanup: (id) => {
            presenceHub.invalidateTarget(`board:${id}`);
            presenceHub.invalidateTarget(`review:${id}`);
            presenceHub.invalidateTarget(`conv:commander:${id}`);
            const keys = deletedOwnerKeys.get(id);
            const warnings: string[] = [];
            const clean = (code: string, run: () => void) => { try { run(); } catch (error) { warnings.push(code); recordFailure(code, error); } };
            clean("commodore_settings_cleanup_failed", () => consoleSettingsStore.update((current) => {
              const agent = { ...current.agent };
              for (const key of ["claudeCodeCommodoreSystemPrompts", "commodoreSettingsMigrated"] as const) {
                const values = Object.fromEntries(Object.entries(agent[key] ?? {}).filter(([entryId]) => entryId !== id));
                if (Object.keys(values).length) Object.assign(agent, { [key]: values }); else delete agent[key];
              }
              const { commodoreOrder: _order, ...rest } = current;
              const order = current.commodoreOrder?.filter((value) => value !== id) ?? [];
              return { ...rest, agent, ...(order.length ? { commodoreOrder: order } : {}),
                ...(current.commodoreSidebar ? { commodoreSidebar: withoutSidebarCommodore(current.commodoreSidebar, id) } : {}) };
            }));
            clean("commodore_avatars_cleanup_failed", () => avatarStore.update((current) => {
              const avatars = { ...current.avatars }; delete avatars[`theater:commodore:${id}`];
              for (const key of keys?.avatars ?? []) delete avatars[`objective:${key}`];
              return { ...current, avatars };
            }));
            clean("commodore_workbench_cleanup_failed", () => conversationWorkbenchStore.update((current) => {
              const layouts = { ...current.layouts };
              delete layouts[`session:commodore:commodore:${id}`];
              for (const key of keys?.objectives ?? []) delete layouts[`operation:${key}`];
              return { ...current, layouts };
            }));
            deletedOwnerKeys.delete(id);
            return warnings;
          },
        },
        order: {
          read: () => consoleSettingsStore.load().commodoreOrder ?? [],
          write: (commodoreIds) => { consoleSettingsStore.update((current) => {
            const { commodoreOrder: _previous, ...rest } = current;
            return commodoreIds.length ? { ...rest, commodoreOrder: [...commodoreIds] } : rest;
          }); },
        },
        sidebar: {
          read: () => consoleSettingsStore.load().commodoreSidebar,
          write: (layout, order) => { consoleSettingsStore.update((current) => ({
            ...current, commodoreSidebar: layout, ...(order ? { commodoreOrder: [...order] } : {}),
          })); },
        },
        created: commodoreAgentSettings.markNewCommodore,
        beforeTheatersChange: (id) => archiveStorage.assertTheatersMutable(id),
        // 사령관 턴 실패의 원문은 Console의 로컬 오류 로그(errors.jsonl)에 남는다 — feature는 이 포트로만 닿는다.
        recordFailure,
        // 사령관 채팅의 CLI 문 — 세션을 여는 리졸버·자식 환경과 같은 자리에서 읽기 전용으로 판정한다.
        listPluginHomes: execution.homes.listPluginHomes,
        readCliStatus: execution.readCliStatus,
        paths: consoleFeaturePorts.paths, events: consoleFeaturePorts.events,
        experiments: consoleFeaturePorts.experiments, models: consoleFeaturePorts.models,
        attachments: attachmentsForPlugin?.("commodore"),
        http: consoleFeaturePorts.http, security: consoleFeaturePorts.security,
        processes: processesFor("feature:commodore"),
        agent: {
          computerUseMcp,
          recordMcp,
          ...(browserHosts ? residentBrowserBindings("commodore", browserHosts) : {}),
          spawnProcess: createAgentProcessSpawner(ownedProcesses, recordFailure, { hideMcpCredentials: localKeyRequired }),
          resolveExecutablePath: async () => {
            const executable = await resolveClaudeExecutable?.();
            if (!executable) throw new Error("agent_cli_unavailable");
            return executable;
          },
          compactCeiling: () => readModelCompactCeiling?.(),
          // Claude 밖 런타임의 사령관 세션 — 채팅과 같은 런타임 호스트 묶음(agy: Console 데이터 폴더의 고정 `--gemini-dir`, 같은 owned spawner).
          runtimes: consoleRuntimeHosts({ mcpRelay: () => commodore?.mcpRelay, pluginHomes: () => commodore?.pluginHomes, homes: execution.homes, recordAnthropicCost: execution.recordAnthropicCost, modelSpeed: execution.modelSpeed, dataDir: durablePaths.dir, spawnAgentProcess: createAgentProcessSpawner(ownedProcesses, recordFailure, { hideMcpCredentials: localKeyRequired }), host: { mcpTransport: mcpHttp.transport } }),
        },
      });
      consoleAgentOwners.add("commodore");
      for (const route of commodore.routes) {
        const routePath = `/api/v1/${route.name}`;
        routeRegistry.register(routePath, (context) => context.pathname === routePath ? route.handler(context) : false);
        executionApiCatalog.push({ method: route.method, path: routePath, summary: route.summary, category: "Commodore", gate: "origin-write", transport: "http" });
      }
      objectives = createObjectivesFeature({
        resolveCreation: (commodoreId, theaterId) => { if (!ownership) throw new Error("objective_owner_unavailable"); if (archiveStorage.ownerRecoveryRequired(commodoreId)) throw new ObjectiveArchiveError(409, "objective_owner_recovery_required"); return ownership.creation(commodoreId, theaterId); },
        ownedTheaterIds: (commodoreId) => ownership?.theaterSummaries(commodoreId).filter((theater) => theater.status === "available").map((theater) => theater.theaterId) ?? [],
        storage: archiveStorage.board,
        paths: consoleFeaturePorts.paths, events: consoleFeaturePorts.events,
        experiments: consoleFeaturePorts.experiments,
        objectiveRecords: { ...consoleFeaturePorts.objectiveRecords, deleteChild: (id) => deleteChildForPlugin(id, "objectives") },
        consoleControl: createFeatureConsoleControl("objectives"),
        server: consoleFeaturePorts.server, http: consoleFeaturePorts.http, security: consoleFeaturePorts.security,
        registerMcp: (name, tools, scope) => scope ? pluginMcp.registerReserved(name, tools, scope) : pluginMcp.register(name, tools),
        commodoreCommander: commodore.host.commander,
        commodoreSession: commodore.host.session,
        commodoreCoordinates: commodore.host.coordinates,
        objectivePlugins: commodore.objectivePlugins,
        composerTools,
        phoneHandoff: {
          listTargets: () => presenceHub.listPhoneHandoffTargets(),
          send: (deviceId, payload) => presenceHub.sendPhoneHandoff(deviceId, payload),
          commodoreName: (commodoreId) => commodore?.label(commodoreId) || null,
        },
      });
      consoleAgentOwners.add("objectives");
      const lastBroadcastMode = new Map<string, string | undefined>();
      const completedBeforeStartup = new Set<string>();
      for (const board of objectives.listAll()) {
        lastBroadcastMode.set(board.id, board.executionMode);
        if (board.done || board.actionCounts?.complete || board.actionCounts?.reopen) completedBeforeStartup.add(board.id);
      }
      featureCleanupCallbacks.add(consoleFeaturePorts.events.subscribe(OBJECTIVE_CHANNEL, payload => {
        const event = payload as ObjectiveEvent;
        if (event.op === "remove" || event.objective?.removed) {
          lastBroadcastMode.delete(event.objectiveId);
          presenceHub.invalidateTarget(`objective:${event.objectiveId}`);
          return;
        }
        const nextMode = event.objective?.executionMode;
        const previousMode = lastBroadcastMode.get(event.objectiveId);
        lastBroadcastMode.set(event.objectiveId, nextMode);
        if (previousMode !== undefined && previousMode !== nextMode) {
          const node = objectiveRecords.get(event.objectiveId);
          if (node) broadcastObjectiveChanged(node);
        }
      }));
      releaseObjectivesBoard = commodore.host.registerBoard(objectives.board);
      for (const route of objectives.routes) {
        const routePath = `/api/v1/objectives/${route.name}`;
        routeRegistry.register(routePath, (context) => context.pathname === routePath ? route.handler(context) : false);
        executionApiCatalog.push({ method: route.method, path: routePath, summary: route.summary, category: "Objectives", gate: "origin-write", transport: "http" });
      }
      for (const route of quotaFeature.routes) {
        routeRegistry.register(route.path, route.handler);
        executionApiCatalog.push(...route.catalog);
      }
      const collectTheWorldTheaterPaths = (): Set<string> => {
        const paths = new Set<string>();
        if (!ownership) return paths;
        for (const id of ownership.entities.ids()) {
          for (const row of ownership.entities.theatersOf(id)) paths.add(row.path);
        }
        return paths;
      };
      let knownTheWorldTheaterPaths = collectTheWorldTheaterPaths();
      const theWorldFeature = createTheWorldFeature({
        isEnabled: () => readExperimentSettings(consoleSettingsStore).theWorld === true,
        consoleDataDir: durablePaths.dir,
        events: consoleFeaturePorts.events,
        listCommodoreTheaters: (commodoreId) => {
          if (!ownership) return [];
          const ids = commodoreId ? [commodoreId] : ownership.entities.ids();
          return ids.flatMap((id) =>
            ownership!.entities.theatersOf(id).map((row) => {
              knownTheWorldTheaterPaths.add(row.path);
              return {
                theaterId: consoleFeaturePorts.paths.workspaceHash(row.path),
                rootPath: row.path,
              };
            }),
          );
        },
        http: consoleFeaturePorts.http,
        security: consoleFeaturePorts.security,
      });
      featureCleanupCallbacks.add(consoleFeaturePorts.events.subscribe(OBJECTIVE_CHANNEL, payload => {
        const { op, objective } = payload as ObjectiveEvent;
        if (op !== "upsert" || !objective?.done || objective.removed || completedBeforeStartup.has(objective.id)) return;
        // Only the reviewer's persisted completion counts. Handoff, sealed evidence and mission progress do not.
        if (objective.done.by === "commander" || (objective.actionCounts?.complete ?? 0) !== 1) return;
        theWorldFeature.awardObjective(objective.id);
      }));
      const unsubscribeTheWorldTheaters = consoleFeaturePorts.events.subscribe(COMMODORE_CHANNEL, (payload) => {
        const event = payload as CommodoreEvent;
        if (event.op === "removed" || (event.op === "state" && (event.change === "theaters" || event.change === "created"))) {
          const currentPaths = collectTheWorldTheaterPaths();
          for (const rootPath of knownTheWorldTheaterPaths) {
            if (!currentPaths.has(rootPath)) theWorldFeature.invalidatePath(rootPath);
          }
          knownTheWorldTheaterPaths = currentPaths;
        }
      });
      theWorldPresenceEnabled = readExperimentSettings(consoleSettingsStore).theWorld === true;
      theWorldPresenceMounted = true;
      featureCleanupCallbacks.add(() => {
        unsubscribeTheWorldTheaters();
        theWorldPresenceMounted = false;
        theWorldPresenceEnabled = false;
        presenceHub.invalidateTarget(`world:${WORLD_PRESENCE_ROOM_ID}`);
        presenceHub.invalidateTarget(`mailbox:${WORLD_PRESENCE_MAILBOX_ID}`);
        theWorldFeature.dispose();
      });
      for (const route of theWorldFeature.routes) {
        routeRegistry.register(route.path, route.handler);
        executionApiCatalog.push(...route.catalog);
      }
      const admiralObjectives = {
        listObjectives: (commodoreId?: string) => (objectives?.listAll() ?? [])
          .filter((item) => !item.removed && (!commodoreId || item.commodoreId === commodoreId))
          .sort((a, b) => (b.boardUpdatedAt ?? b.createdAt) - (a.boardUpdatedAt ?? a.createdAt))
          .map(admiralObjectiveDetail),
      };
      // 이 콘솔의 사령관을 함대의 제독에게 내준다. 관리 데스크톱이 연 연결만 받고, 짝지은 기기의 요청은 여기에 닿지 못한다.
      const fleetServe = createFleetServe({
        dataDir: path.join(durablePaths.dir, "admiral"), commodores: commodore.admiralBridge, objectives: admiralObjectives,
        events: consoleFeaturePorts.events, recordFailure,
      });
      upgradeRegistry.register(DESKTOP_FLEET_PATH, ({ req, socket, head }) =>
        isLoopbackListener(req) && isManagingDesktopProcess(req) && fleetServe.handleUpgrade(req, socket, head));
      featureCleanupCallbacks.add(() => fleetServe.dispose());
      const admiralFleet = createAdmiralFleet({
        dataDir: path.join(durablePaths.dir, "admiral"), machines: machineRelay.links,
        commodores: commodore.admiralBridge, objectives: admiralObjectives, recordFailure,
      });
      featureCleanupCallbacks.add(() => admiralFleet.dispose());
      const admiralFeature = createAdmiralFeature({
        worldStampCount,
        ...(consoleSettingsStore.load().admiralPausePending ? {
          finishInitialPause: () => consoleSettingsStore.update(({ admiralPausePending: _done, ...settings }) => settings),
        } : {}),
        attachments: attachmentsForPlugin?.("admiral"),
        consoleDataDir: durablePaths.dir,
        events: consoleFeaturePorts.events,
        http: consoleFeaturePorts.http,
        security: consoleFeaturePorts.security,
        models: consoleFeaturePorts.models,
        commodores: admiralFleet.commodores,
        composerTools,
        objectives: admiralFleet.objectives,
        agentDeps: {
          computerUseMcp,
          recordMcp,
          ...(browserHosts ? residentBrowserBindings("admiral", browserHosts) : {}),
          spawnProcess: createAgentProcessSpawner(ownedProcesses, recordFailure, { hideMcpCredentials: localKeyRequired }),
          resolveExecutablePath: async () => {
            const executable = await resolveClaudeExecutable?.();
            if (!executable) throw new Error("agent_cli_unavailable");
            return executable;
          },
          compactCeiling: () => readModelCompactCeiling?.(),
          runtimes: consoleRuntimeHosts({
            mcpRelay: () => commodore?.mcpRelay,
            pluginHomes: () => commodore?.pluginHomes,
            homes: execution.homes,
            recordAnthropicCost: execution.recordAnthropicCost,
            modelSpeed: execution.modelSpeed,
            dataDir: durablePaths.dir,
            spawnAgentProcess: createAgentProcessSpawner(ownedProcesses, recordFailure, { hideMcpCredentials: localKeyRequired }),
            host: { mcpTransport: mcpHttp.transport },
          }),
        },
        recordFailure,
      });
      featureCleanupCallbacks.add(() => admiralFeature.dispose());
      for (const route of admiralFeature.routes) {
        routeRegistry.register(route.path, route.handler);
        executionApiCatalog.push(...route.catalog);
      }
      // 플러그인이 붙은 뒤에 복원 사실을 알린다 — 부팅 순서상 이보다 앞서 알리면
      // 아직 구독하지 않은 플러그인이 그 Theater들을 영영 못 본다.
        commodore.sync();
      const unsubscribePresenceTaskforce = commodore.taskforce.subscribe((event) => {
        if (event.op === "taskforce-removed") presenceHub.invalidateTarget(`conv:group:${event.taskforceId}`);
      });
      featureCleanupCallbacks.add(unsubscribePresenceTaskforce);
      objectiveRecordArchive.flushEvents();
      deletionCoordinator.sweepExpired();
      // 지난 프로세스의 잔재 회수는 lock 소유자만 한다 — lock을 쓰기 전에 지우면 lock에서 질 프로세스가
      // 서비스 중인 Console의 파일을 지운다.
      execution.reclaimAttachmentLeftovers();
      // 인증서·페어링·공표 endpoint를 쓰는 원격 활성화는 lock 소유자만 한다.
      await startRemoteAccessGuarded(result.actualPort);
      lifecycle.activated();
      if (!hasStaticConsoleAssets(release.packageRoot)) {
        console.info("[fleet-console] Screen assets not found; serving API only.");
      }
      // 실패 가능한 준비가 성공한 뒤에만 자동 정리를 시작한다. 그 전 실패의 cleanup은 이미 한 commit을 되돌리지 못한다.
      objectiveRecordArchive.startRetention();
      // Antigravity CLI 자동 조회도 시작이 성공한 뒤에만 켠다. 종료 시 위 cleanup이 타이머와 진행 중인 `agy`를 거둔다.
      quotaFeature.startAntigravityPoll();
    } catch (error) {
      await cleanupAfterFailedStart();
      throw error;
    }
    if (!activeEndpoint) throw new Error("Console endpoint unavailable");
    if (unsubscribeUpdateCheckChanges === null) {
      unsubscribeUpdateCheckChanges = updateCheck.onChange?.(() => {
        broadcastUpdateAvailable();
      }) ?? null;
    }
    updateCheck.start?.();
    void updateCheck.refresh();
    return activeEndpoint;
  }

  /**
   * 업데이트가 방금 이 콘솔을 갈아 끼웠다면, 열려 있던 화면은 옛 주소를 계속 두드리고 있다.
   * 그 주소를 되찾는 것이 "같은 자리로 돌아온다"는 약속의 전부다.
   *
   * 다만 이것은 **바인드할 포트**일 뿐, 사용자가 요청한 포트가 아니다. 보고되는 portMode와
   * requestedPort를 건드리면 설정 화면이 "요청한 포트를 쓰지 못했습니다"라고 말하게 되는데,
   * 사용자는 그런 포트를 요청한 적이 없다. 그리고 사용자가 고정 포트를 지정해 두었다면
   * 그쪽이 이긴다 — 명시된 설정이 복귀 편의보다 앞선다. 옛 포트를 이미 누가 쥐고 있으면
   * 새 포트로 뜬다 — 복귀는 편의일 뿐이고, 업데이트 뒤 콘솔이 아예 못 뜨는 것보다 낫다.
   */
  function resolveConsolePortListenPlan(): ConsolePortListenPlan {
    const plan = resolveConfiguredConsolePortListenPlan();
    if (resumePort === null || plan.portMode !== "dynamic") return plan;
    return { ...plan, port: resumePort, fallback: "resume" };
  }

  function resolveConfiguredConsolePortListenPlan(): ConsolePortListenPlan {
    if (deps.port !== undefined) {
      return {
        port,
        requestedPort: null,
        portMode: "dynamic",
        fallback: "none",
      };
    }
    if (channel === "local") {
      return {
        port: DEFAULT_PORT,
        requestedPort: null,
        portMode: "dynamic",
        fallback: "none",
      };
    }
    const options = consoleSettingsStore.readSnapshot().general ?? {};
    if (options.consolePortMode === "static" && isValidConsoleStaticPort(options.consoleStaticPort)) {
      return {
        port: options.consoleStaticPort,
        requestedPort: options.consoleStaticPort,
        portMode: "static",
        fallback: "requested",
      };
    }
    return {
      port: DEFAULT_PORT,
      requestedPort: null,
      portMode: "dynamic",
      fallback: "none",
    };
  }

  async function listenConsolePort(plan: ConsolePortListenPlan): Promise<ConsolePortListenResult> {
    try {
      return await listenOnce(plan.port, {
        requestedPort: plan.requestedPort,
        portMode: plan.portMode,
        portHonored: true,
      });
    } catch (error) {
      if (plan.fallback === "resume") {
        return listenOnce(DEFAULT_PORT, {
          requestedPort: plan.requestedPort,
          portMode: plan.portMode,
          portHonored: true,
        });
      }
      if (plan.fallback !== "requested" || plan.requestedPort === null) throw error;
      return listenOnce(DEFAULT_PORT, {
        requestedPort: plan.requestedPort,
        portMode: "static",
        portHonored: false,
      });
    }
  }

  /**
   * 설정 변경을 살아 있는 리스너에 반영한다. 재시작을 요구하면 사용자는 켜자마자 링크를
   * 만들 수 없고, 그 실패는 설정이 저장되지 않은 것처럼 보인다. 전환은 직렬화한다 —
   * 두 저장이 겹치면 같은 포트에 두 번 바인드하려 든다.
   */
  function reconcileRemoteAccess(change: RemoteAccessSettingsChange): Promise<void> {
    return queueRemoteReconcile(() => {
      const { previous, next } = change;
      const previousAdvertised = effectiveRemoteAccessAdvertisedTuple(previous);
      const nextAdvertised = effectiveRemoteAccessAdvertisedTuple(next);
      const publicChanged = previousAdvertised.host !== nextAdvertised.host || previousAdvertised.port !== nextAdvertised.port;
      const localChanged = previous.listenAddress !== next.listenAddress || previous.listenPort.value !== next.listenPort.value;
      const explicitDisable = previous.enabled && !next.enabled && !publicChanged && !localChanged;
      if (publicChanged) return () => reconcilePublicEndpointChange(next);
      if (explicitDisable) return stopRemoteAccessForDisable;
      if (localChanged) return () => reconcileLocalEndpointChange(next);
      if (!previous.enabled && next.enabled) return restartRemoteAccess;
      return null;
    });
  }

  /** 인증서가 바뀌었을 때. 주소는 같으므로 위 판정으로는 재기동되지 않는다. */
  function reconcileRemoteIdentity(): Promise<void> {
    return queueRemoteReconcile(() => restartRemoteAccess);
  }

  function queueRemoteReconcile(plan: () => (() => Promise<void>) | null): Promise<void> {
    remoteReconcile = remoteReconcile.then(async () => {
      if (consoleResourcesDisposed || boundPort === null) return;
      const action = plan();
      if (action) await action();
    }).catch(() => undefined);
    return remoteReconcile;
  }

  async function restartRemoteAccess(): Promise<void> {
    await stopRemoteAccess();
    remoteLastError = null;
    await startRemoteAccessGuarded(boundPort!);
  }

  async function stopRemoteAccessForDisable(): Promise<void> {
    await stopRemoteAccess();
    access.revokeGrants("remote");
  }

  async function reconcileLocalEndpointChange(next: ConsoleRemoteAccessSettings): Promise<void> {
    await stopRemoteAccess();
    remoteLastError = null;
    if (next.enabled) await startRemoteAccessGuarded(boundPort!);
  }

  async function reconcilePublicEndpointChange(next: ConsoleRemoteAccessSettings): Promise<void> {
    await stopRemoteAccess();
    access.revokeGrants("remote");
    // 걷힌 페어링의 끝난 사유는 더 조회할 키가 없다 — 함께 걷어 메모리에 남기지 않는다.
    for (const device of pairedDeviceStore.revokeAll("remote")) access.clearSessionEnd(device.id);
    remoteEndpointStore.forget();
    if (next.enabled) {
      remoteLastError = null;
      await startRemoteAccessGuarded(boundPort!);
    }
  }

  /**
   * 원격 리스너는 선택 기능이므로 그 실패가 콘솔을 못 뜨게 해서는 안 된다.
   *
   * 저장된 주소는 어제 붙어 있던 인터페이스의 것이다. 노트북이 망을 옮기면 그 주소는 사라지고
   * 바인드는 EADDRNOTAVAIL로 끝나는데, 그것이 기동을 함께 무너뜨리면 사용자는 설정을 고칠
   * 화면조차 열 수 없다. 실패는 상태로 남기고 콘솔은 계속 뜬다.
   */
  async function startRemoteAccessGuarded(actualPort: number): Promise<void> {
    try {
      await startRemoteAccessIfEnabled(actualPort);
    } catch (error) {
      remoteLastError = remoteAccessErrorCode(error);
      await stopRemoteAccess();
    }
  }

  // 만료를 알아채는 시계는 레지스트리가 가장 이른 만료 시각에 맞춰 스스로 건다 — 유휴로 만료되는
  // 세션은 정의상 아무도 건드리지 않으므로, 그 시각에 종료 신호가 나야 커튼과 채널이 함께 걷힌다.

  async function stopRemoteAccess(): Promise<void> {
    const closing = remoteServer;
    remoteServer = null;
    remoteFingerprint = null;
    listeners = listeners.filter((entry) => entry.audience !== "remote");
    // A listener stop ends live sessions, but unused grants remain valid unless public identity changes.
    // 그 종료 신호가 세션별 채널과 셸 상태를 걷는다. 아래 루프는 세션 없이 남은 원격 셸 상태의 잔여분이다.
    access.revokeSessions("remote");
    for (const owner of new Set([...desktopShellsByOwner.keys(), ...desktopTransparentOverlayOwners])) {
      if (owner === "local") continue;
      forgetShellOwner(owner);
    }
    await closeHttpServer(closing);
  }

  /**
   * 원격 리스너는 listenAddress/listenPort에 바인드한다. LAN-only는 그 tuple을 그대로 공표하고,
   * 명시적으로 Public endpoint를 켠 경우에만 advertisedHost/advertisedPort를 Host·Origin·링크·쿠키·인증서에 쓴다.
   *
   * Custom listen port는 정확히 한 번만 시도하고 대체하지 않는다. Auto는 저장된 concrete 값을
   * 먼저 시도한 뒤 EADDRINUSE/EADDRNOTAVAIL에 한해서만 다른 무작위 후보를 최대 12회까지 시험한다.
   * 단 그 대체는 아직 아무 주소도 공표하지 않았을 때뿐이다 — 한 번 공표한 뒤에는 포트가 잠깐
   * 막혔다는 이유로 다른 포트로 옮기지 않는다. 옮기면 링크가 알려 준 주소가 사라지고, LAN-only에서는
   * 그 포트가 곧 공표 tuple이라 전 기기의 페어링이 주인의 행위 없이 해제된다. 그 자리는 실패로 남기고
   * 주인이 포트를 비우거나 신원을 회전해 스스로 결정하게 한다.
   * Public mode의 새 후보는 확인이 필요한 split route라 리스너를 닫고 비활성화한다. LAN-only에서는
   * 새 후보 자체가 공표 tuple이므로 즉시 저장하고 같은 리스너를 정상 활성화한다.
   */
  async function startRemoteAccessIfEnabled(_actualPort: number): Promise<void> {
    const configured = consoleSettingsStore.load().general?.remoteAccess;
    if (configured?.enabled !== true || configured.listenAddress === "") return;
    if (configured.publicEndpointEnabled && !acknowledgmentMatches(configured, configured.acknowledgment)) return;
    const advertised = effectiveRemoteAccessAdvertisedTuple(configured);
    const previousIdentity = remoteIdentityStore.read();
    const identity = await remoteIdentityStore.ensure(advertised.host);
    const storedEndpoint = remoteEndpointStore.read();
    /**
     * 판정과 취소는 bind보다 먼저 끝난다. `ensure()`는 회전한 인증서를 이미 디스크에 남기므로,
     * bind가 실패해 취소를 건너뛰면 다음 기동에서는 그 새 인증서가 곧 previousIdentity가 되어
     * 변화가 감지되지 않는다 — 사라진 인증서에 묶인 페어링이 목록에만 살아남는다.
     *
     * 공표한 뒤에는 포트가 미끄러지지 않으므로(위 startConfiguredRemoteListener) 실제로 열릴 포트는
     * 이 시점에 이미 configured의 값으로 정해져 있고, 아직 공표 전이라면 포트 축 자체가 판정에 없다.
     */
    const publicIdentityChanged = previousIdentity === null || !fingerprintsMatch(previousIdentity.fingerprint, identity.fingerprint)
      || (storedEndpoint !== null && storedEndpoint.advertisedPort !== advertised.port);
    if (publicIdentityChanged) {
      access.revokeGrants("remote");
      access.revokeSessions("remote");
      for (const device of pairedDeviceStore.revokeAll("remote")) access.clearSessionEnd(device.id);
      remoteEndpointStore.forget();
    }
    // 취소가 돌았다면 기억된 엔드포인트도 함께 지워졌다 — 지킬 주소가 없으므로 Auto는 다시 고를 수 있다.
    const started = await startConfiguredRemoteListener(configured, identity, storedEndpoint !== null && !publicIdentityChanged);
    const effectiveConfigured = started.port === configured.listenPort.value
      ? configured
      : { ...configured, listenPort: { ...configured.listenPort, value: started.port } };
    const effectiveAdvertised = effectiveRemoteAccessAdvertisedTuple(effectiveConfigured);
    // 소유권을 먼저 옮긴다 — 아래 내구성 쓰기가 실패하면 가드가 stopRemoteAccess를 부르는데,
    // 그때 remoteServer가 비어 있으면 이미 열린 소켓이 프로세스가 끝날 때까지 포트를 쥔 채 남는다.
    remoteServer = started.server;
    const listener: ListenerIdentity = {
      audience: "remote",
      host: effectiveAdvertised.host,
      port: effectiveAdvertised.port,
      origin: remoteOrigin(effectiveAdvertised.host, effectiveAdvertised.port),
      secure: true,
      bindAddress: started.address,
      bindPort: started.port,
    };
    listeners = [...listeners, listener];
    remoteFingerprint = identity.fingerprint;
    remoteEndpointStore.remember({ listenPort: started.port, advertisedPort: effectiveAdvertised.port });
  }

  async function startConfiguredRemoteListener(configured: ConsoleRemoteAccessSettings, identity: { readonly certificatePem: string; readonly privateKeyPem: string }, published: boolean): Promise<{ readonly server: http2.Http2SecureServer; readonly address: string; readonly port: number }> {
    if (configured.listenPort.mode === "custom") {
      try {
        return await startRemoteListener({ identity, bindHost: configured.listenAddress, port: configured.listenPort.value, handler: handleRequest, upgradeRegistry, isHostAllowed: isRequestHostAllowed, isAdmitted: upgradeAdmission });
      } catch (error) {
        if (errorCodeOf(error) === "EADDRINUSE") throw codedRemoteError("FLEET_CUSTOM_PORT_UNAVAILABLE", error);
        throw error;
      }
    }
    const attempted = new Set<number>();
    while (attempted.size < REMOTE_AUTO_PORT_ATTEMPTS) {
      const candidate = attempted.size === 0 ? configured.listenPort.value : nextRemoteAutoPort(attempted);
      attempted.add(candidate);
      try {
        const started = await startRemoteListener({ identity, bindHost: configured.listenAddress, port: candidate, handler: handleRequest, upgradeRegistry, isHostAllowed: isRequestHostAllowed, isAdmitted: upgradeAdmission });
        if (candidate === configured.listenPort.value) return started;
        if (published) {
          // 여기까지 왔다면 공표한 포트가 막혀 다른 후보가 열린 것이다. 그 주소를 취하면
          // 기기가 받은 주소가 조용히 무효가 되므로, 열린 소켓을 닫고 주인에게 넘긴다.
          await closeHttpServer(started.server);
          throw codedRemoteError("FLEET_REMOTE_PORT_UNAVAILABLE");
        }
        const updated = { ...configured, listenPort: { mode: "auto" as const, value: candidate }, acknowledgment: null };
        if (configured.publicEndpointEnabled) {
          await closeHttpServer(started.server);
          consoleSettingsStore.update((current) => ({ ...current, general: { ...current.general, remoteAccess: { ...updated, enabled: false } } }));
          throw codedRemoteError("FLEET_ACKNOWLEDGMENT_REQUIRED");
        }
        try {
          consoleSettingsStore.update((current) => ({ ...current, general: { ...current.general, remoteAccess: updated } }));
        } catch (error) {
          // 아직 소유권이 넘어가기 전이라 바깥 정리가 이 소켓을 닫지 못한다. 여기서 닫지 않으면
          // 대체 포트를 프로세스가 끝날 때까지 쥔 채 남는다.
          await closeHttpServer(started.server);
          throw error;
        }
        return started;
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === "FLEET_ACKNOWLEDGMENT_REQUIRED" || code === REMOTE_PORT_UNAVAILABLE) throw error;
        if (code !== "EADDRINUSE" && code !== "EADDRNOTAVAIL") throw error;
      }
    }
    throw codedRemoteError("FLEET_AUTO_PORT_EXHAUSTED");
  }

  function remoteOrigin(hostname: string, port: number): string {
    return listenerOrigin(hostname, port, true);
  }

  /** 업그레이드도 요청과 같은 판정을 거치고, 입장시킨 세션에 소켓을 묶는다 — 세션이 끝나면 WebSocket도 닫힌다. */
  function upgradeAdmission(req: http.IncomingMessage): boolean {
    if (!isReady()) return false;
    const resolved = listenerForRequest(req);
    if (isRelayedRequest(req) && !isLocalKeyAdmitted(req, getPathname(req))) return false;
    if (resolved === null || resolved.audience === "local") return isLocalKeyAdmitted(req, getPathname(req));
    const admission = remoteRequestAdmission(resolved, req, getPathname(req));
    if (!admission.admitted) return false;
    if (admission.sessionHandle !== null) {
      remoteRequestSessions.set(req, admission.sessionHandle);
      remoteSessionBindings.bindSocket(admission.sessionHandle, req.socket);
      // 묶는 순간 세션이 이미 끝나 있었다면 소켓은 파기됐다 — 업그레이드를 넘기지 않는다.
      if (req.socket.destroyed) return false;
    }
    return true;
  }

  /**
   * 요청이 입장한 접속의 수명. 루프백은 세션 수명으로 끝나지 않는다. 원격은 입장 판정이 그 요청에 정해 둔
   * 세션을 따른다 — 판정 기록이 없는 원격 요청(세션 없이 지나는 join, 등록되지 않은 소켓)은 처음부터
   * 끝난 것으로 본다. "모름"을 살아 있음으로 읽으면 끝난 기기의 명령이 그 틈으로 들어온다.
   */
  function requestLifetime(req: http.IncomingMessage): RequestLifetime {
    // 입장 기록을 먼저 본다 — 원격 세션으로 입장한 요청은 리스너 해석이 어떻게 되든 로컬로 읽히지 않는다.
    const handle = remoteRequestSessions.get(req);
    if (handle !== undefined) return { isLive: () => access.isSessionLive(handle), touch: () => access.touchSession(handle) };
    return listenerForRequest(req)?.audience === "local" ? LOCAL_REQUEST_LIFETIME : ENDED_REQUEST_LIFETIME;
  }

  function nextRemoteAutoPort(attempted: ReadonlySet<number>): number {
    const randomInt = deps.remoteRandomInt ?? crypto.randomInt;
    // 주입된 RNG도 같은 값을 계속 돌려줄 수 있다. 무한 재추첨 대신 bounded draw 뒤에 순차
    // fallback으로 아직 시도하지 않은 값을 보장한다 — bind attempt 수는 바깥 Set이 12로 제한한다.
    for (let draw = 0; draw < REMOTE_AUTO_PORT_ATTEMPTS; draw += 1) {
      const candidate = randomInt(REMOTE_AUTO_PORT_MIN, REMOTE_AUTO_PORT_MAX + 1);
      if (!attempted.has(candidate)) return candidate;
    }
    for (let candidate = REMOTE_AUTO_PORT_MIN; candidate <= REMOTE_AUTO_PORT_MAX; candidate += 1) {
      if (!attempted.has(candidate)) return candidate;
    }
    throw codedRemoteError("FLEET_AUTO_PORT_EXHAUSTED");
  }

  function listenOnce(portToBind: number, statePatch: Omit<ConsolePortRuntimeState, "effectivePort">): Promise<ConsolePortListenResult> {
    return new Promise((resolve, reject) => {
      const srv = createHttpServer(handleRequest, upgradeRegistry, isRequestHostAllowed, upgradeAdmission);
      const onError = (error: Error) => {
        reject(error);
      };
      srv.once("error", onError);
      srv.listen(portToBind, host, async () => {
        srv.off("error", onError);
        const address = srv.address();
        const actualPort = typeof address === "object" && address ? address.port : portToBind;
        const endpoint = `http://${host}:${actualPort}/`;
        // 게이트가 참조할 리스너 신원은 실제 바인드 포트가 정해진 뒤에만 확정된다.
        listeners = [createLoopbackListenerIdentity(actualPort)];
        boundPort = actualPort;
        try {
          const localLoopbackServer = await maybeStartLoopbackServer(host, actualPort, handleRequest, upgradeRegistry, isRequestHostAllowed, upgradeAdmission);
          resolve({
            srv,
            localLoopbackServer,
            actualPort,
            endpoint,
            portState: {
              ...statePatch,
              effectivePort: actualPort,
            },
          });
        } catch (err) {
          await closeHttpServer(srv);
          reject(err);
        }
      });
    });
  }
  return returnedServer;
}

/** 링크를 받는 쪽 목록에 뜨는 이름. 기계 이름이 사람이 자기 콘솔을 알아보는 가장 짧은 단서다. */
function consoleLabel(): string {
  return sanitizeAccessLabel(os.hostname().replace(/\.local$/iu, "")) || "Fleet Console";
}


/** 원격 바인드 실패 사유를 안전한 코드로만 표면화한다 — 주소·경로는 밖으로 내보내지 않는다. */
function remoteAccessErrorCode(error: unknown): string {
  const code = errorCodeOf(error);
  if (code === "FLEET_AUTO_PORT_EXHAUSTED") return "auto_port_exhausted";
  if (code === "FLEET_ACKNOWLEDGMENT_REQUIRED") return "acknowledgment_required";
  if (code === "FLEET_CUSTOM_PORT_UNAVAILABLE") return "custom_port_unavailable";
  if (code === REMOTE_PORT_UNAVAILABLE) return "remote_port_unavailable";
  if (code === "EADDRNOTAVAIL") return "bind_address_unavailable";
  if (code === "EADDRINUSE") return "custom_port_unavailable";
  if (code === "EACCES") return "bind_permission_denied";
  return "remote_listener_failed";
}


function codedRemoteError(code: string, cause?: unknown): Error {
  return Object.assign(new Error(code), { code, cause });
}

function errorCodeOf(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
}

/**
 * 공표한 포트를 열지 못한 실패는 다른 바인드 실패와 결이 다르다 — 주소는 멀쩡하고, 막힌 것은
 * 이미 손님에게 알려 준 한 지점이다. 그래서 사용자에게 나가는 안내도 달라야 한다.
 */
const REMOTE_PORT_UNAVAILABLE = "FLEET_REMOTE_PORT_UNAVAILABLE";

/**
 * 업그레이드는 요청 경로와 같은 Host 경계를 먼저 통과해야 한다. 업그레이드 핸들러는
 * 거절을 바이트 없이 소켓 파기로만 표현하므로, 거절 사유를 밖에서 구분할 수 없다.
 * 순서(호스트 판정 → 레지스트리 위임)를 계약으로 고정하려고 접합부를 분리해 둔다.
 */
export function createUpgradeListener(deps: {
  readonly isHostAllowed: (req: http.IncomingMessage) => boolean;
  readonly upgradeRegistry: Pick<UpgradeRegistry, "handle">;
  /** 업그레이드도 요청과 같은 인가를 거친다 — 원격에서는 세션 없이 소켓을 붙일 수 없다. */
  readonly isAdmitted?: (req: http.IncomingMessage) => boolean;
}): (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void {
  return (req, socket, head) => {
    if (!deps.isHostAllowed(req) || deps.isAdmitted?.(req) === false) {
      socket.destroy();
      return;
    }
    const pathname = getPathname(req);
    if (deps.upgradeRegistry.handle({ req, socket, head, pathname })) return;
    socket.destroy();
  };
}

/**
 * 원격 리스너. 루프백과 달리 TLS를 쓰고, 링크가 실어 나른 지문이 이 인증서를 가리킨다.
 * 같은 핸들러를 공유하지만 요청은 소켓 주소로 자기 리스너를 찾으므로 경계가 섞이지 않는다.
 */
async function startRemoteListener(input: {
  readonly identity: { readonly certificatePem: string; readonly privateKeyPem: string };
  readonly bindHost: string;
  readonly port: number;
  readonly handler: http.RequestListener;
  readonly upgradeRegistry: UpgradeRegistry;
  readonly isHostAllowed: (req: http.IncomingMessage) => boolean;
  readonly isAdmitted: (req: http.IncomingMessage) => boolean;
}): Promise<{ readonly server: http2.Http2SecureServer; readonly address: string; readonly port: number }> {
  const srv = http2.createSecureServer({
    cert: input.identity.certificatePem,
    key: input.identity.privateKeyPem,
    allowHTTP1: true,
  }, (req, res) => {
    // Node의 compatibility API를 기존 HTTP 라우트 경계에 연결한다. HTTP/1.1 폴백도 같은 콜백을 쓴다.
    input.handler(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse);
  });
  srv.setTimeout(SERVER_TIMEOUT_MS);
  // Node 22의 allowHTTP1 경로는 HTTP 서버의 타이머 필드를 읽지만 h2 타입에는 선언되어 있지 않다.
  Object.assign(srv, { keepAliveTimeout: SERVER_TIMEOUT_MS, headersTimeout: SERVER_TIMEOUT_MS + 1000 });
  trackRemoteConnections(srv);
  trackUpgradedSockets(srv);
  srv.on("upgrade", createUpgradeListener({ isHostAllowed: input.isHostAllowed, upgradeRegistry: input.upgradeRegistry, isAdmitted: input.isAdmitted }));
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    srv.once("error", onError);
    srv.listen(input.port, input.bindHost, () => {
      srv.off("error", onError);
      resolve();
    });
  });
  // 설정이 DNS 이름을 받으므로, 게이트가 비교할 주소는 바인드가 끝난 뒤 소켓에서 읽는다.
  const address = srv.address();
  return { server: srv, address: typeof address === "object" && address ? address.address : input.bindHost, port: typeof address === "object" && address ? address.port : input.port };
}

function createHttpServer(
  handler: http.RequestListener,
  upgradeRegistry: UpgradeRegistry,
  isHostAllowed: (req: http.IncomingMessage) => boolean,
  isAdmitted: (req: http.IncomingMessage) => boolean,
): http.Server {
  const srv = http.createServer(handler);
  srv.timeout = SERVER_TIMEOUT_MS;
  srv.keepAliveTimeout = SERVER_TIMEOUT_MS;
  srv.headersTimeout = SERVER_TIMEOUT_MS + 1000;
  trackUpgradedSockets(srv);
  srv.on("upgrade", createUpgradeListener({ isHostAllowed, upgradeRegistry, isAdmitted }));
  return srv;
}

/**
 * 업그레이드된 소켓(터미널·채팅 WebSocket)은 HTTP 연결 추적에서 빠져 `closeAllConnections()`가
 * 끊지 못하지만, 리스너의 연결 수에는 남아 `close()` 콜백을 막는다. 그 소켓을 닫을 실행 정리는
 * 리스너가 닫힌 뒤에야 돌므로, 리스너가 직접 세어 두었다가 닫을 때 거둔다. 닫힌 소켓은 바로 뺀다.
 */
const upgradedSockets = new WeakMap<http.Server | http2.Http2SecureServer, Set<Duplex>>();

function trackUpgradedSockets(srv: http.Server | http2.Http2SecureServer): void {
  const sockets = new Set<Duplex>();
  upgradedSockets.set(srv, sockets);
  srv.on("upgrade", (_req: http.IncomingMessage, socket: Duplex) => {
    if (socket.destroyed) return;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
}

/** h2의 close()는 세션을 닫지 않고 closeAllConnections도 없다. H1 폴백과 TLS 협상 중인 소켓도 함께 센다. */
const remoteConnections = new WeakMap<http.Server | http2.Http2SecureServer, { readonly sessions: Set<http2.ServerHttp2Session>; readonly sockets: Set<Duplex> }>();

function trackRemoteConnections(srv: http2.Http2SecureServer): void {
  const sessions = new Set<http2.ServerHttp2Session>();
  const sockets = new Set<Duplex>();
  remoteConnections.set(srv, { sessions, sockets });
  srv.on("session", (session) => {
    sessions.add(session);
    session.once("close", () => sessions.delete(session));
  });
  srv.on("connection", (socket: Duplex) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
}

async function maybeStartLoopbackServer(
  host: string,
  actualPort: number,
  handler: http.RequestListener,
  upgradeRegistry: UpgradeRegistry,
  isHostAllowed: (req: http.IncomingMessage) => boolean,
  isAdmitted: (req: http.IncomingMessage) => boolean,
): Promise<http.Server | null> {
  if (isLoopbackHost(host) || isWildcardHost(host)) return null;
  const srv = createHttpServer(handler, upgradeRegistry, isHostAllowed, isAdmitted);
  await new Promise<void>((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(actualPort, "127.0.0.1", () => {
      srv.off("error", reject);
      resolve();
    });
  });
  return srv;
}

/**
 * 리스너를 닫는 유일한 방법. `close()`만 부르면 **열려 있는 연결이 끝날 때까지** 완료되지
 * 않는데, SSE 스트림과 원격 창의 소켓은 스스로 끝나지 않는다 — 그래서 연결도 함께 끊는다.
 * 업그레이드된 WebSocket은 `closeAllConnections()`가 닿지 않으므로 따로 거둔다.
 * 이것을 빠뜨린 리스너 하나가 프로세스 전체의 종료를 막는다.
 */
function closeHttpServer(srv: http.Server | http2.Http2SecureServer | null): Promise<void> {
  return new Promise((resolve) => {
    if (!srv) {
      resolve();
      return;
    }
    srv.close(() => resolve());
    if ("closeAllConnections" in srv) srv.closeAllConnections();
    const remote = remoteConnections.get(srv);
    for (const session of remote?.sessions ?? []) session.destroy();
    for (const socket of remote?.sockets ?? []) socket.destroy();
    for (const socket of upgradedSockets.get(srv) ?? []) socket.destroy();
  });
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost";
}

function isWildcardHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return normalized === "0.0.0.0" || normalized === "::" || normalized === "0:0:0:0:0:0:0:0";
}

function getPathname(req: http.IncomingMessage): string {
  return readUrl(req).pathname;
}

function readUrl(req: http.IncomingMessage): URL {
  return new URL(req.url ?? "/", "http://127.0.0.1");
}

const CONSOLE_RESUME_PORT_ENV = "FLEET_CONSOLE_RESUME_PORT";

export function takeConsoleResumePort(env: NodeJS.ProcessEnv): number | null {
  const raw = env[CONSOLE_RESUME_PORT_ENV];
  delete env[CONSOLE_RESUME_PORT_ENV];
  if (raw === undefined) return null;
  const port = Number.parseInt(raw, 10);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

function isValidConsoleStaticPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_CONSOLE_STATIC_PORT && value <= MAX_CONSOLE_STATIC_PORT;
}

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<T | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) return null;
    chunks.push(buffer);
  }
  if (chunks.length === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, withSecurityHeaders({ "Content-Type": "application/json" }));
  res.end(JSON.stringify(body));
}

function writeNoContent(res: http.ServerResponse): void {
  res.writeHead(204, withSecurityHeaders({}));
  res.end();
}

function runAsyncHandler(handler: Promise<void>, res: http.ServerResponse): void {
  void handler.catch(() => {
    if (res.writableEnded) return;
    if (res.headersSent) {
      res.end();
      return;
    }
    writeJson(res, 500, { error: "Internal server error" });
  });
}

function runAsyncBooleanHandler(handler: Promise<boolean>, res: http.ServerResponse, fallback?: () => boolean): void {
  void handler.then((handled) => {
    if (!handled && !res.writableEnded) {
      if (fallback?.()) return;
      writeJson(res, 404, { error: "Not found" });
    }
  }).catch(() => {
    if (res.writableEnded) return;
    if (res.headersSent) {
      res.end();
      return;
    }
    writeJson(res, 500, { error: "Internal server error" });
  });
}

/**
 * Host는 리스너가 실제로 바인드한 주소와만 일치해야 한다. 허용 집합을 요청 Host나 DNS에서
 * 유도하면 DNS rebinding으로 이 경계가 무너지므로, 비교 대상은 언제나 구성으로 정해진 리터럴이다.
 */
function validateHost(req: http.IncomingMessage, expectedHostPort: string, secure?: boolean): boolean {
  if (req.url?.startsWith("http://") || req.url?.startsWith("https://")) return false;
  const countHeader = (name: string) => req.rawHeaders.filter((header, index) => index % 2 === 0 && header.toLowerCase() === name).length;
  const hostHeaderCount = countHeader("host");
  const authority = req.httpVersionMajor === 2 ? req.headers[":authority"] : undefined;
  const host = req.headers.host;
  if (req.httpVersionMajor === 2) {
    if (hostHeaderCount > 1 || countHeader(":authority") !== (authority === undefined ? 0 : 1)) return false;
    if (authority !== undefined && (typeof authority !== "string" || !authority)) return false;
    if (authority === undefined && hostHeaderCount !== 1) return false;
    // 둘이 함께 온 경우 어느 라우트가 읽더라도 같은 목적지여야 한다. 한쪽만 맞는 요청은 거부한다.
    if (host !== undefined && authority !== undefined && stripDefaultPort(host, secure) !== stripDefaultPort(authority, secure)) return false;
  } else if (hostHeaderCount !== 1) return false;
  const hostHeader = authority ?? host;
  if (typeof hostHeader !== "string" || !hostHeader) return false;
  // 같은 권위의 두 표기를 하나로 본다. 기본 포트를 적은 형태와 생략한 형태는 URL 규격상 같은 곳이고,
  // 어느 쪽만 받으면 그 표기를 쓰는 클라이언트가 통째로 막힌다. 다른 포트는 그대로 구분한다.
  return stripDefaultPort(hostHeader, secure) === stripDefaultPort(expectedHostPort, secure);
}

function stripDefaultPort(authority: string, secure?: boolean): string {
  if (secure === undefined) return authority;
  const suffix = secure ? ":443" : ":80";
  return authority.endsWith(suffix) ? authority.slice(0, -suffix.length) : authority;
}

// 신규 terminal 라우트의 출처 경계. 브라우저 요청은 console origin과 일치해야 하고,
// Origin 헤더가 없는 비브라우저(CLI/도구) 호출은 허용한다(기존 register 채널과의 호환).
function isAllowedTerminalOrigin(req: http.IncomingMessage, expectedOrigin: string): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  return origin === expectedOrigin;
}

/**
 * `getPathname(req)`의 WHATWG URL 파싱이 `..`/`.`이나 `//host/...`를 정규화하기 전의 원시 경로를
 * 확인해 정확히 현행 `/api/v1/console-roster` 경로만 페어링 읽기 예외로 인정한다.
 */
function isExactRawPath(rawUrl: string | undefined, pathname: string, expectedPath: string): boolean {
  if (!rawUrl || !rawUrl.startsWith("/") || rawUrl.startsWith("//")) return false;
  const queryIndex = rawUrl.indexOf("?");
  const rawPath = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
  return rawPath === pathname && rawPath === expectedPath;
}

function isExactConsoleRosterPath(rawUrl: string | undefined, pathname: string): boolean {
  return isExactRawPath(rawUrl, pathname, CONSOLE_ROSTER_PATH);
}
