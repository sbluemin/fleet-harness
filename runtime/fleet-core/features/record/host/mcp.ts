import { createExecutorSessionManager, createServedMcpEndpoint, type McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { createMcpToolRegistry, createMcpToolSnapshotStore } from "@fleet-console/agent-runtime/tools";
import { z } from "zod";
import type { BrowserMcpConnection, BrowserPluginConnection } from "../../browser/host/mcp.js";
import { objectiveIdFromSessionLabel, type ComputerUseMcpConnection, type ComputerUsePluginConnection } from "../../computer-use/host/mcp.js";
import type { AdmiralMcpSession } from "../../execution/shared/admiral-mcp.js";
import type { AgentToolGroup } from "../../execution/shared/agent.js";
import { inputIssues, type ConsoleMcpTool } from "../../execution/shared/tools.js";
import { createRecordToolSpecs, RecordToolError, type RecordToolCtx, type RecordToolDeps } from "./tools.js";

const SERVER = "fleet-record";

interface RecordMcpDeps extends RecordToolDeps {
  readonly transport?: McpHttpTransport;
  readonly onFailure?: (kind: string, error: unknown) => void;
  readonly available: () => boolean;
  readonly isParticipant: (id: string) => boolean;
}

interface RecordConnection extends AdmiralMcpSession {
  dispose(): Promise<void>;
}

function failure(error: string, details?: Record<string, unknown>) {
  return { content: [{ type: "text", text: JSON.stringify({ error, ...details }) }], isError: true };
}

/** 녹화 전용 토큰으로 다른 세션의 탭이나 보기를 선택할 수 없다. 호출자의 기존 연결만 신원을 푼다. */
export function createRecordMcpHost(deps: RecordMcpDeps) {
  const specs = createRecordToolSpecs(deps);
  const connections = new Set<RecordConnection>();
  const shutdown = new AbortController();
  const available = () => !shutdown.signal.aborted && deps.available();

  // Claude 내장·agy HTTP·목표 HTTP가 같은 검증과 실행을 지난다. 호출 취소와 녹화·파일의 수명은 다르다.
  const tools = (resolve: (label?: string) => Omit<RecordToolCtx, "signal"> | null): ConsoleMcpTool[] => specs.map((spec) => ({
    name: spec.id, description: spec.description, inputSchema: z.toJSONSchema(spec.parameters),
    async execute(args, context) {
      if (!available()) return failure("record_desktop_unavailable");
      const caller = resolve(context.sessionLabel);
      if (!caller) return failure("record_session_unavailable");
      const signal = AbortSignal.any([caller.session, caller.lifetime, ...(context.signal ? [context.signal] : [])]);
      if (signal.aborted) return failure("record_cancelled");
      const parsed = spec.parameters.safeParse(args);
      if (!parsed.success) return failure("record_arguments_invalid", { issues: inputIssues(parsed.error.issues) });
      try {
        const result = await spec.execute(parsed.data, { ...caller, signal });
        if (signal.aborted) return failure("record_cancelled");
        return { content: [{ type: "text", text: JSON.stringify(result) }], isError: false };
      } catch (error) {
        if (error instanceof RecordToolError) {
          return failure(error.code, { message: error.message, ...error.details });
        }
        return failure(error instanceof Error ? error.message : "record_failed");
      }
    },
  }));

  return {
    bindCommodore(browser: BrowserPluginConnection, computer: ComputerUsePluginConnection | undefined, session: AbortSignal, turn: () => AbortSignal | undefined, onRecorded?: RecordToolCtx["onRecorded"], chrome?: BrowserPluginConnection): AgentToolGroup | null {
      if (!available()) return null;
      const bound = AbortSignal.any([shutdown.signal, session]);
      return { name: SERVER, tools: tools(() => {
        const lifetime = turn();
        const place = browser.recordCaller();
        if (!lifetime || (!place && !chrome?.recordCaller())) return null;
        return { objectiveId: null, ...(onRecorded ? { onRecorded } : {}), browser: place, chrome: chrome?.chromeRecording, computer: () => computer?.recordCaller() ?? null, session: bound, lifetime };
      }) };
    },
    connect(browser: BrowserMcpConnection, computer: ComputerUseMcpConnection | undefined, turn: (id: string) => AbortSignal | undefined, onRecorded?: (id: string, bytes: Buffer, turn: AbortSignal) => Promise<void> | undefined, chrome?: BrowserMcpConnection): RecordConnection {
      if (shutdown.signal.aborted) throw new Error("Record MCP disposed");
      const sessions = new Map<string, { controller: AbortController; signal: AbortSignal }>();
      const registry = createMcpToolRegistry();
      const snapshotStore = createMcpToolSnapshotStore();
      for (const tool of tools((label) => {
        if (!label) return null;
        const state = sessions.get(label);
        const objectiveId = objectiveIdFromSessionLabel(label);
        const lifetime = turn(objectiveId);
        if (!state || !lifetime || !deps.isParticipant(objectiveId)) return null;
        const place = browser.recordCaller(label);
        if (!place && !chrome?.recordCaller(label)) return null;
        const recordChrome = chrome?.chromeRecording;
        return { objectiveId, ...(onRecorded ? { onRecorded: (bytes: Buffer) => onRecorded(objectiveId, bytes, lifetime) } : {}), browser: place, chrome: recordChrome && ((tabId) => recordChrome(label, tabId)), computer: () => computer?.recordCaller(label) ?? null, session: state.signal, lifetime };
      })) {
        registry.registerAgentTool({
          id: tool.name, tag: tool.name, title: tool.name, description: tool.description, parameters: tool.inputSchema,
          promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [], execute: tool.execute,
        });
      }
      const server = createServedMcpEndpoint({ transport: deps.transport, serverInfo: { name: SERVER }, toolSnapshotStore: snapshotStore });
      const manager = createExecutorSessionManager({ runtimes: [{ name: SERVER, runtime: { registry, snapshotStore, server, onFailure: deps.onFailure } }] });
      let closing: Promise<void> | undefined;
      const release = (label: string) => {
        const state = sessions.get(label);
        sessions.delete(label);
        manager.releaseSessionToken(label);
        state?.controller.abort();
      };
      const connection: RecordConnection = {
        async getEndpoint() {
          if (closing) throw new Error("Record MCP disposed");
          return manager.getEndpoint();
        },
        issueSessionToken(request) {
          if (closing) throw new Error("Record MCP disposed");
          const label = request.label.trim();
          release(label);
          if (!available() || !deps.isParticipant(objectiveIdFromSessionLabel(label))) return [];
          const session = new AbortController();
          const signal = request.signal ? AbortSignal.any([session.signal, request.signal]) : session.signal;
          const tokens = manager.issueSessionToken({ ...request, signal });
          sessions.set(label, { controller: session, signal });
          return tokens;
        },
        releaseSessionToken: (label) => release(label.trim()),
        cleanup() { for (const label of sessions.keys()) release(label); },
        dispose() {
          if (!closing) {
            connection.cleanup();
            connections.delete(connection);
            closing = server.stop();
          }
          return closing;
        },
      };
      connections.add(connection);
      return connection;
    },
    async dispose() {
      shutdown.abort();
      await Promise.all([...connections].map((connection) => connection.dispose()));
    },
  };
}

export type RecordMcpHost = ReturnType<typeof createRecordMcpHost>;
