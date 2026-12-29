import type { ConsolePathPort } from "../../commodore/host/theaters/path-port.js";
import type { ObjectiveRecordsHost } from "../../objectives/host/records/ports.js";
import type { AdmiralMcpHost } from "../shared/admiral-mcp.js";
import type { ExperimentsHost } from "../../settings/shared/experiment-ports.js";
import type { CleanupPort } from "@fleet-console/infra/http/host-ports";
import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { ServerOriginPort } from "@fleet-console/infra/http/host-ports";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import type { McpTransport } from "@fleet-console/infra/http/mcp-transport";
import type { ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import type { AgentOptionsService } from "@fleet-console/infra";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { RouteHandler, UpgradeHandler } from "@fleet-console/infra/http/routing";

export type ConsoleRuntimeHost = { readonly mcpTransport?: McpTransport; readonly events: EventPort; readonly server: ServerOriginPort; readonly http: HttpPort; readonly security: HttpSecurityPort; readonly lifecycle: CleanupPort; readonly experiments?: ExperimentsHost; } & {
  readonly admiralMcp: Pick<AdmiralMcpHost, "connect">;
  readonly recordMcp?: Pick<import("../../record/host/mcp.js").RecordMcpHost, "connect">;
  readonly computerUseMcp?: { connect(): import("../../computer-use/host/mcp.js").ComputerUseMcpConnection; revokeObjective(objectiveId: string): void; endParticipant(objectiveId: string): void };
  readonly chromeMcp?: Pick<import("../../browser/host/chrome-mcp.js").ChromeMcpHost, "connect" | "revokeObjective" | "endAgentSession">;
  readonly browserMcp?: {
    connect(): import("../../browser/host/mcp.js").BrowserMcpConnection;
    revokeObjective(objectiveId: string): void | Promise<void>;
    endAgentSession(objectiveId: string): void;
  };
  /** 패널 안 허용 요청(컴퓨터 사용). 답하는 라우트와, 턴이 끝날 때 붙잡힌 호출을 푸는 곳이 쓴다. */
  readonly useRequests?: Pick<import("../../computer-use/host/use-requests.js").UseRequestBroker, "answer" | "settle" | "leave" | "revoke" | "list">;
  /** 자식 세션 → 루트. 두 사용 도구가 공유하는 컨텍스트의 계보 규칙이다(`use-context.ts`). */
  readonly useContext?: import("./use-context.js").UseContext;
  readonly objectiveRecords: Pick<ObjectiveRecordsHost, "list" | "get" | "context" | "create" | "createChild" | "patch" | "restoreMany" | "delete" | "deleteChild" | "isTransitioning">;
  readonly paths: ConsolePathPort;
  /**
   * 이 요청이 입장한 접속의 수명. 원격 리스너에서는 그 원격 세션이고, 루프백에서는 끝나지 않는다.
   * 판정은 리스너와 세션을 아는 Console이 하고, 실행 기능은 묻기만 한다. 이 능력이 없는 호스트에서는
   * 모든 접속을 끝난 것으로 본다 — 수명을 모르는 채널이 명령을 받아 주지 않게 하기 위해서다.
   */
  readonly requestLifetime?: (req: import("node:http").IncomingMessage) => RequestLifetime;
};

/**
 * 한 요청(업그레이드 포함)이 입장한 접속의 수명. 오래 사는 채널이 메시지마다 "그 접속이 아직
 * 살아 있는가"를 다시 묻는 자리다 — 입장 판정은 소켓을 열 때 한 번뿐이기 때문이다.
 */
export interface RequestLifetime {
  /** 아직 살아 있는가. 유휴 수명을 늘리지 않는다 — 서버가 내려보내는 일은 사람의 활동이 아니다. */
  isLive(): boolean;
  /** 사람의 명령이 왔다. 살아 있으면 유휴 수명을 밀고 true, 끝났으면 false. */
  touch(): boolean;
}

/** Console이 직접 구성하는 실행 기능의 의존성. 플러그인 신원·manifest·로더를 갖지 않는다. */
export interface ConsoleRuntimeContext {
  readonly basePath: string;
  readonly wsBasePath: string;
  readonly dataDir: string;
  readonly recordFailure?: (kind: string, error: unknown) => void;
  /** Agent 실행 옵션. 저장 자리(Console 슬롯)는 부트스트랩이 정해 붙인다. */
  readonly agentOptions: AgentOptionsService;
  /**
   * Spawns every agent CLI this Console's SDK users start (chat, the routing model) into a process group this
   * Console owns. Required: an SDK user without it would spawn children the Console's deadline never ends.
   */
  readonly spawnAgentProcess: ClaudeProcessSpawner;
  readonly host: ConsoleRuntimeHost;
  readonly consoleControl?: import("./console-control.js").ConsoleControl;
  /**
   * 이 세션이 목표의 지휘관인지 조회한다. 사령관 설정은 지휘관에만 적용한다.
   * 호스트가 Objectives의 공개 보드로 신원을 판별하며 구성원·사령관 본인 세션은 제외한다.
   */
  readonly isCommanderSession?: (sessionId: string) => boolean;
  /**
   * 목표 지휘관·구성원의 CLI 세션 재개 메타데이터(역할·보드 갱신 시각·첫 턴 델타/새 세션 안내) 조회.
   * 사령관 세션 등 비목표 세션은 null을 반환해 기존 정책을 유지한다.
   */
  readonly objectiveCliSession?: {
    readonly role: (sessionId: string) => "commander" | "swarm-commander" | "member" | null;
    readonly boardUpdatedAt: (sessionId: string) => number | undefined;
    readonly decorateOpeningPrompt: (
      sessionId: string,
      opening: {
        readonly mode: "resumed" | "fresh";
        readonly hadPriorSession: boolean;
        readonly lastActiveAt?: number;
        readonly lastBoardUpdatedAt?: number;
      },
      prompt: string,
    ) => string;
  };
  registerRouter(path: string, handler: RouteHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void;
  registerWsHandler(path: string, handler: UpgradeHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void;
}

export function registerRouter(ctx: ConsoleRuntimeContext, path: string, handler: RouteHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void {
  ctx.registerRouter(path, handler, catalog);
}

export function registerWsHandler(ctx: ConsoleRuntimeContext, path: string, handler: UpgradeHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void {
  ctx.registerWsHandler(path, handler, catalog);
}
