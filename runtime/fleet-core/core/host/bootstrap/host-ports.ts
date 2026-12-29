import type { AttachmentHost } from "../../../features/execution/shared/agent.js";
import type { AdmiralMcpHost } from "../../../features/execution/shared/admiral-mcp.js";
import type { McpTransport } from "@fleet-console/infra/http/mcp-transport";
import type { ExperimentsHost } from "../../../features/settings/shared/experiment-ports.js";
import type { ConsoleControlHost } from "../../../features/execution/shared/control-port.js";
import type { EventPort, CleanupPort, HttpSecurityPort, HttpPort, ServerOriginPort } from "@fleet-console/infra/http/host-ports";
import type { ConsolePathPort } from "../../../features/commodore/host/theaters/path-port.js";
import type { OwnedProcessPort } from "@fleet-console/process";
import type { ObjectiveRecordsHost } from "../../../features/objectives/host/records/ports.js";
import type { ModelRosterHost } from "../../../features/models/host/model-ports.js";
export interface ConsoleHostPorts {
  readonly attachments?: AttachmentHost;
  readonly admiralMcp: Pick<AdmiralMcpHost, "connect">;
  readonly mcpTransport?: McpTransport;
  readonly objectiveRecords: ObjectiveRecordsHost;
  readonly events: EventPort;
  readonly paths: ConsolePathPort;
  readonly server: ServerOriginPort;
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  readonly lifecycle: CleanupPort;
  readonly consoleControl?: ConsoleControlHost;
  readonly experiments?: ExperimentsHost;
  readonly models?: ModelRosterHost;
  readonly processes?: OwnedProcessPort;
}
