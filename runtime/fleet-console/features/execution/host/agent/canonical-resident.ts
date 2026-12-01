import { randomUUID } from "node:crypto";
import { RuntimeError, type RuntimeContextUsage, type RuntimeInput, type RuntimeMcpBinding, type RuntimeOpenRequest, type RuntimePort, type RuntimeSession, type RuntimeSessionId } from "@fleet-console/agent-runtime/canonical";
import type { AgentEvent, AgentInput } from "../../shared/agent.js";
import type { InternalAgentSession, InternalSessionOptions } from "./agent-session.js";

export function runtimeInput(id: string, input: AgentInput): RuntimeInput {
  return { id, content: typeof input === "string" ? input : input.map((part) => part.type === "text"
    ? { kind: "text", text: part.text }
    : { kind: "image", mediaType: part.source.media_type, base64: part.source.data }) };
}

/** The served role adapter can keep tool authority scoped to the actual turn. */
export interface ResidentRuntimeMcpBinding extends RuntimeMcpBinding {
  beginTurn?(): { settle(): void; cancel(): void };
  cancelComputerUse?(): void;
}

/** One private runtime connection and one ordered stream; the caller's existing turn queue stays authoritative. */
export function createCanonicalResident(port: RuntimePort, base: Omit<RuntimeOpenRequest, "origin" | "signal">, options: InternalSessionOptions, mcp: ResidentRuntimeMcpBinding, release: () => Promise<void>): InternalAgentSession {
  const lifetime = new AbortController();
  let session: RuntimeSession | undefined;
  let saved: RuntimeSessionId | undefined;
  let open: Promise<RuntimeSession> | undefined;
  let retirement: Promise<void> | undefined;
  let toolTurn: ReturnType<NonNullable<ResidentRuntimeMcpBinding["beginTurn"]>> | undefined;
  let pending: { id: string; settle: () => void } | undefined;
  let context: RuntimeContextUsage | undefined;
  let compactRequested = false;
  let tail = Promise.resolve();
  let disposal: Promise<void> | undefined;
  const emit = (event: AgentEvent) => { if (!lifetime.signal.aborted) options.onEvent?.(event); };

  async function read(current: RuntimeSession): Promise<void> {
    let previous = -1;
    try {
      for await (const event of current.events) {
        if (event.sequence <= previous) throw new RuntimeError("disconnected");
        previous = event.sequence;
        switch (event.kind) {
          case "history-message": break; // The Commodore's Fleet transcript is its display authority.
          case "history-end": break;
          case "text":
          case "thinking": if (!event.parentToolCallId) emit({ kind: event.kind, text: event.text }); break;
          case "tool-start": {
            const { tool } = event.call;
            emit({ kind: "tool-start", id: event.call.id, name: tool.source === "mcp" ? `mcp__${tool.server}__${tool.name}` : tool.name, input: event.input });
            break;
          }
          case "tool-end": emit({ kind: "tool-end", id: event.callId, isError: event.status !== "success" }); break;
          case "input-started":
          case "input-cancelled": emit({ kind: event.kind, id: event.inputId }); break;
          case "permission-requested": void current.respondToPermission(event.request.id, { decision: "deny" }).catch(() => undefined); break;
          case "context":
            context = { ...context, ...event.usage };
            if (context.usedTokens !== undefined && options.compactAt !== undefined && context.usedTokens < options.compactAt) compactRequested = false;
            break;
          case "compaction":
            if (event.phase === "completed" && event.beforeTokens !== undefined) {
              emit({ kind: "compacted", trigger: event.trigger ?? "auto", preTokens: event.beforeTokens, ...(event.afterTokens !== undefined ? { postTokens: event.afterTokens } : {}) });
            } else if (event.phase === "failed") emit({ kind: "compact-failed" });
            break;
          case "turn-ended": {
            if (pending?.id !== event.turnId) break;
            const active = pending;
            pending = undefined;
            const result = event.result;
            const usage = result.usage;
            if (result.status === "cancelled") emit({ kind: "cancelled" });
            else emit({ kind: "result", isError: result.status !== "success", source: "message",
              ...(result.status === "failed" ? { detail: result.failure.code } : {}),
              ...(usage?.inputTokens !== undefined && usage.outputTokens !== undefined ? { usage: {
                inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
                ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
                ...(context?.usedTokens === undefined ? {} : { contextTokens: context.usedTokens }),
              } } : {}),
            });
            active.settle();
            break;
          }
          case "session-ended": return;
          default: break;
        }
      }
    } catch { /* Connection loss settles any outstanding turn below without a provider exception. */ }
    finally {
      retirement = current.close().catch(() => undefined);
      if (session === current) session = undefined;
      await retirement;
      if (pending) {
        emit({ kind: "result", isError: true, source: "incomplete" });
        pending.settle();
        pending = undefined;
      }
    }
  }

  function ensure(): Promise<RuntimeSession> {
    if (session) return Promise.resolve(session);
    open ??= (async () => {
      await retirement;
      if (lifetime.signal.aborted) throw new RuntimeError("cancelled");
      // Fleet already has the display transcript; a reconnect only needs provider continuity.
      const current = await port.open({ ...base, origin: saved ? { mode: "resume", session: saved } : { mode: "new" }, mcp, signal: lifetime.signal });
      if (lifetime.signal.aborted || current.id.runtime !== port.id || (saved && current.id.id !== saved.id)) {
        await current.close();
        throw new RuntimeError("invalid-request");
      }
      saved = current.id;
      session = current;
      void read(current);
      return current;
    })().finally(() => { open = undefined; });
    return open;
  }

  return {
    send(input) {
      const turn = runtimeInput(randomUUID(), input);
      const work = tail.then(async () => {
        const current = await ensure();
        if (lifetime.signal.aborted) return;
        // An accepted request does not prove completion. Only the ordered event above records a compaction.
        if (!compactRequested && options.compactAt !== undefined && context?.usedTokens !== undefined && context.usedTokens >= options.compactAt && current.requestCompaction) {
          compactRequested = true;
          try { await current.requestCompaction(); }
          catch { emit({ kind: "compact-failed" }); }
        }
        toolTurn = mcp.beginTurn?.();
        const done = new Promise<void>((settle) => { pending = { id: turn.id, settle }; });
        try { await current.send({ ...turn, ...(options.maxTurns !== undefined || options.maxBudgetUsd !== undefined ? { limits: { modelTurns: options.maxTurns, budgetUsd: options.maxBudgetUsd } } : {}) }); }
        catch (error) { if (pending?.id === turn.id) pending = undefined; throw error; }
        finally { if (pending?.id === turn.id) await done; toolTurn?.settle(); toolTurn = undefined; }
      });
      tail = work.catch(() => undefined);
      return work;
    },
    steer(input, id) {
      if (!pending || !session?.steer) return false;
      void session.steer(runtimeInput(id, input)).catch(() => emit({ kind: "input-cancelled", id }));
      return true;
    },
    cancel() { if (pending) { toolTurn?.cancel(); void session?.interrupt().catch(() => undefined); } },
    revokeComputerUse() { mcp.cancelComputerUse?.(); },
    async contextUsage() {
      const usage = context ?? await session?.getContextUsage?.();
      if (usage?.usedTokens === undefined || usage.windowTokens === undefined) return null;
      return { total: usage.usedTokens, max: usage.windowTokens, ...(options.compactAt !== undefined ? { compactAt: options.compactAt } : {}),
        slices: usage.breakdown?.filter((part) => !part.deferred).map((part) => ({ name: part.label, tokens: part.tokens })) ?? [], memoryFiles: [], mcpTools: [], skills: [] };
    },
    dispose() {
      disposal ??= (async () => {
        lifetime.abort();
        try { await (session ?? await open?.catch(() => undefined))?.close(); }
        finally { pending?.settle(); pending = undefined; await tail; await retirement; await release(); }
      })();
      return disposal;
    },
  };
}
