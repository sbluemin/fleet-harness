import type { RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";

/** 프로세스 안 도구 묶음이 없는 세션은 transport를 쓰지 않는다 — 있는데 transport가 없으면 그 묶음은 싣지 못한다. */
export function unavailableTransport(): McpHttpTransport {
  return new Proxy({} as McpHttpTransport, { get: () => { throw new Error("mcp_transport_unavailable"); } });
}

export function delegate(inner: RuntimeSession, overrides: Partial<Pick<RuntimeSession, "events" | "configure" | "getContextUsage" | "close">>): RuntimeSession {
  return {
    get capabilities() { return inner.capabilities; },
    events: overrides.events ?? inner.events,
    send: (turn) => inner.send(turn),
    ...(inner.steer ? { steer: (input) => inner.steer!(input) } : {}),
    interrupt: () => inner.interrupt(),
    respondToPermission: (id, decision) => inner.respondToPermission(id, decision),
    ...(overrides.configure ?? inner.configure ? { configure: overrides.configure ?? ((selection) => inner.configure!(selection)) } : {}),
    ...(inner.listCommands ? { listCommands: () => inner.listCommands!() } : {}),
    ...(inner.listAgents ? { listAgents: () => inner.listAgents!() } : {}),
    ...(inner.listSkills ? { listSkills: () => inner.listSkills!() } : {}),
    ...(overrides.getContextUsage ?? inner.getContextUsage ? { getContextUsage: overrides.getContextUsage ?? (() => inner.getContextUsage!()) } : {}),
    ...(inner.stopTask ? { stopTask: (taskId) => inner.stopTask!(taskId) } : {}),
    ...(inner.backgroundTasks ? { backgroundTasks: (toolCallId) => inner.backgroundTasks!(toolCallId) } : {}),
    ...(inner.requestCompaction ? { requestCompaction: () => inner.requestCompaction!() } : {}),
    close: overrides.close ?? (() => inner.close()),
  };
}
