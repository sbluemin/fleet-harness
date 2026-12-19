import { randomUUID } from "node:crypto";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import type {
  AdmiralActivityItem,
  AdmiralCommodoreSummary,
  AdmiralCoordinates,
  AdmiralDelegation,
  AdmiralEvent,
  AdmiralRunPhase,
  AdmiralRunStatus,
  AdmiralStarStatus,
  AdmiralStateView,
  AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  ADMIRAL_CHANNEL,
  ADMIRAL_DEFAULT_COORDINATES,
  deriveAdmiralStarState,
  FLEET_ADMIRAL_TOOL_GROUP,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { COMMODORE_CHANNEL, type CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { OBJECTIVE_CHANNEL, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import type { AgentEvent } from "../../execution/shared/agent.js";
import type { ConsoleResidentAgentHost, ConsoleResidentOptions, ConsoleResidentSession } from "../../execution/host/agent/console-resident.js";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "./ports.js";
import type { AdmiralStore } from "./store.js";
import { createAdmiralTools } from "./tools.js";

const MCP_PREFIX = /^mcp__[^_]+(?:_[^_]+)*__/;

function maskSensitiveText(text: string): string {
  return text
    .replace(/\b(?:sk|pk|ghp|gho|xox[baprs]|AIza)[A-Za-z0-9_\-]{12,}\b/gu, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]{12,}/giu, "Bearer [redacted]")
    .replace(/(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s"'`]+/gu, "[path]");
}

export interface AdmiralRuntimeDeps {
  readonly store: AdmiralStore;
  readonly agent: ConsoleResidentAgentHost;
  readonly events: Pick<EventPort, "publish" | "subscribe">;
  readonly isEnabled: () => boolean;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly models?: Pick<ModelRosterHost, "resolve">;
  readonly recordFailure?: (kind: string, error: unknown) => void;
  readonly now?: () => number;
}

function admiralSystemPrompt(language: "en" | "ko"): string {
  const langLine = language === "ko"
    ? "Respond to the person in Korean unless they explicitly write in another language."
    : "Respond to the person in English unless they explicitly write in another language.";
  return [
    "You are Admiral, the person's persistent first-class personal agent in Fleet.",
    langLine,
    "Your role:",
    "- You are the single point of contact for the person while the Admiral experiment is enabled.",
    "- Understand the person's request and context, inspect available Commodores with `admiral_list_commodores`, and delegate domain work to the appropriate Commodore via `admiral_delegate`.",
    "- Track progress with `admiral_check_delegation` (use `waitForReply: true` when the person expects you to gather the Commodore's answer right away) and read detailed replies/objectives with `admiral_read_commodore`.",
    "- Record clear outcomes, attention needs, and evidence in the delegation ledger with `admiral_update_delegation`, then synthesize a concise, grounded report for the person.",
    "- Never fabricate or simulate Commodore responses, Objective states, or tool results. Always use the real `fleet-admiral` tools.",
    "- If a Commodore raises a question (ask) that needs the person's decision, clearly present it to the person; once the person answers, forward it via `admiral_answer_commodore_ask`.",
  ].join("\n");
}

function summarizeToolInput(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["commodoreId", "delegationId", "status", "waitForReply"]) {
    if (record[key] !== undefined) parts.push(`${key}=${String(record[key])}`);
  }
  return parts.length ? parts.join(" · ") : undefined;
}

export function createAdmiralRuntime(deps: AdmiralRuntimeDeps) {
  const now = deps.now ?? Date.now;
  let session: ConsoleResidentSession | null = null;
  let sessionModel: string | null = null;
  let sessionEffort: string | undefined;
  let phase: AdmiralRunPhase = deps.isEnabled() ? "idle" : "off";
  let currentStep: string | null = null;
  let lastError: string | undefined;
  let lastDetail: string | undefined;
  let activeTurnId: string | undefined;
  let turnActive = false;
  let stopping = false;
  let disposed = false;
  let textBuffer = "";
  const pendingQueue: string[] = [];
  let drainPromise: Promise<void> | null = null;

  const emit = (event: AdmiralEvent) => {
    deps.events.publish(ADMIRAL_CHANNEL, event);
  };

  const resolveCoordinates = (): AdmiralCoordinates => {
    const stored = deps.store.readState().coordinates ?? ADMIRAL_DEFAULT_COORDINATES;
    if (!deps.models) return stored;
    try {
      const resolved = deps.models.resolve({ model: stored.model, effort: stored.effort }, "agent");
      return {
        model: resolved.model,
        effort: (resolved.effort ?? stored.effort) as AdmiralCoordinates["effort"],
        ...(stored.speed ? { speed: stored.speed } : {}),
      };
    } catch {
      return stored;
    }
  };

  const buildCommodoreSummaries = (): readonly AdmiralCommodoreSummary[] => {
    const delegations = deps.store.listDelegations();
    return deps.commodores.listCommodores().map((commodore) => {
      const objectives = deps.objectives.listObjectives(commodore.commodoreId).map((objective) => ({
        objectiveId: objective.objectiveId,
        title: objective.title,
        status: objective.status,
        missionsDone: objective.missionsDone,
        missionsTotal: objective.missionsTotal,
        updatedAt: objective.updatedAt,
      }));
      const activeForCommodore = delegations.filter(
        (item) => item.commodoreId === commodore.commodoreId && (item.status === "queued" || item.status === "working" || item.status === "waiting_input"),
      );
      const attentionFromDelegation = delegations.some(
        (item) => item.commodoreId === commodore.commodoreId && (item.needsAttention || item.status === "waiting_input" || item.status === "failed"),
      );
      return {
        commodoreId: commodore.commodoreId,
        ...(commodore.alias ? { alias: commodore.alias } : {}),
        label: commodore.label,
        ...(commodore.description ? { description: commodore.description } : {}),
        phase: commodore.phase,
        step: commodore.step ?? null,
        openAsks: commodore.openAsks.length,
        activeDelegationCount: activeForCommodore.length,
        needsAttention: attentionFromDelegation || commodore.openAsks.length > 0 || commodore.phase === "error",
        theaters: commodore.theaters,
        objectives,
      };
    });
  };

  const computeStar = (): AdmiralStarStatus => {
    const persisted = deps.store.readState();
    const delegations = deps.store.listDelegations();
    const commodores = deps.commodores.listCommodores();
    const commodoreOpenAsks = commodores.reduce((sum, item) => sum + item.openAsks.length, 0);
    return deriveAdmiralStarState({
      runPhase: deps.isEnabled() ? phase : "off",
      ...(lastError ? { runError: lastError } : {}),
      delegations,
      commodoreOpenAsks,
      lastCompletedAt: persisted.lastCompletedAt,
      lastAcknowledgedAt: persisted.lastAcknowledgedAt,
      now: now(),
    });
  };

  const buildRunStatus = (): AdmiralRunStatus => {
    const persisted = deps.store.readState();
    const resolved = resolveCoordinates();
    return {
      phase: deps.isEnabled() ? phase : "off",
      step: currentStep,
      ...(lastError ? { error: lastError } : {}),
      ...(lastDetail ? { detail: lastDetail } : {}),
      session: {
        model: sessionModel ?? resolved.model,
        ...(sessionEffort ?? resolved.effort ? { effort: sessionEffort ?? resolved.effort } : {}),
      },
      totals: persisted.runTotals,
    };
  };

  const buildStateView = (): AdmiralStateView => {
    const enabled = deps.isEnabled();
    const persisted = deps.store.readState();
    return {
      enabled,
      singleChannel: enabled,
      language: persisted.language,
      coordinates: persisted.coordinates,
      defaults: ADMIRAL_DEFAULT_COORDINATES,
      star: computeStar(),
      run: buildRunStatus(),
      delegations: deps.store.listDelegations(),
      activity: deps.store.listActivity(),
      commodores: buildCommodoreSummaries(),
      clearedThrough: persisted.clearedThrough,
      updatedAt: persisted.updatedAt,
    };
  };

  const recordActivity = (
    input: Parameters<AdmiralStore["appendActivity"]>[0],
  ): AdmiralActivityItem => {
    const item = deps.store.appendActivity(input);
    emit({ op: "activity", item, star: computeStar() });
    return item;
  };

  const emitRun = () => {
    emit({ op: "run", run: buildRunStatus(), star: computeStar() });
  };

  const appendTranscript = (input: Parameters<AdmiralStore["transcriptAppend"]>[0]): AdmiralTranscriptEntry => {
    const entry = deps.store.transcriptAppend(input);
    emit({ op: "transcript", entry });
    return entry;
  };

  const flushText = () => {
    const trimmed = textBuffer.trim();
    textBuffer = "";
    if (!trimmed) return;
    appendTranscript({ kind: "text", text: trimmed, ...(activeTurnId ? { turnId: activeTurnId } : {}) });
  };

  const closeSession = async () => {
    const active = session;
    session = null;
    sessionModel = null;
    sessionEffort = undefined;
    if (active) {
      try { await active.dispose(); } catch { /* ignore cleanup errors */ }
    }
  };

  const tools = createAdmiralTools({
    store: deps.store,
    commodores: deps.commodores,
    objectives: deps.objectives,
    stopping: () => stopping || disposed || !deps.isEnabled(),
    currentTurnId: () => activeTurnId,
    onDelegationChanged: (delegation, activity) => {
      emit({ op: "delegation", delegation, star: computeStar() });
      recordActivity({
        kind: activity.kind,
        title: activity.title,
        ...(activity.detail ? { detail: activity.detail } : {}),
        commodoreId: delegation.commodoreId,
        commodoreAlias: delegation.commodoreAlias,
        delegationId: delegation.id,
        ...(delegation.objectiveId ? { objectiveId: delegation.objectiveId } : {}),
        ...(delegation.objectiveTitle ? { objectiveTitle: delegation.objectiveTitle } : {}),
        status: delegation.status,
        needsAttention: delegation.needsAttention,
      });
    },
    onTranscriptDelegation: (delegation, summary) => {
      appendTranscript({
        kind: "delegation",
        delegationId: delegation.id,
        commodoreId: delegation.commodoreId,
        commodoreAlias: delegation.commodoreAlias,
        status: delegation.status,
        summary,
        ...(delegation.objectiveId ? { objectiveId: delegation.objectiveId } : {}),
        ...(activeTurnId ? { turnId: activeTurnId } : {}),
      });
    },
  });

  const ensureSession = async (): Promise<ConsoleResidentSession> => {
    const coords = resolveCoordinates();
    if (session && sessionModel === coords.model && sessionEffort === coords.effort) {
      return session;
    }
    await closeSession();
    const language = deps.store.readState().language;
    const pendingTools = new Map<string, { readonly name: string; readonly input: unknown }>();
    let turnCostUsd: number | undefined;
    let turnInputTokens: number | undefined;
    let turnOutputTokens: number | undefined;
    let turnError: { readonly code: string; readonly detail?: string } | null = null;
    let turnCancelled = false;

    const onEvent = (event: AgentEvent) => {
      if (disposed) return;
      switch (event.kind) {
        case "text":
          if (turnActive) {
            textBuffer += event.text;
            emit({ op: "live", event: { kind: "text-delta", text: event.text, ...(activeTurnId ? { turnId: activeTurnId } : {}) } });
          }
          return;
        case "thinking":
          if (turnActive) {
            emit({ op: "live", event: { kind: "thinking-delta", text: event.text, ...(activeTurnId ? { turnId: activeTurnId } : {}) } });
          }
          return;
        case "tool-start": {
          flushText();
          const cleanName = event.name.replace(MCP_PREFIX, "");
          currentStep = cleanName;
          if (event.id) pendingTools.set(event.id, { name: cleanName, input: event.input });
          emit({ op: "live", event: { kind: "tool-start", name: cleanName, ...(activeTurnId ? { turnId: activeTurnId } : {}) } });
          emitRun();
          return;
        }
        case "tool-end": {
          flushText();
          const pending = event.id ? pendingTools.get(event.id) : undefined;
          if (event.id) pendingTools.delete(event.id);
          const cleanName = pending?.name ?? (event.name ? event.name.replace(MCP_PREFIX, "") : "tool");
          const ok = !event.isError;
          deps.store.addRunTotals({ actions: 1 });
          appendTranscript({
            kind: "tool",
            name: cleanName,
            ...(pending ? { detail: summarizeToolInput(pending.input) } : {}),
            ok,
            ...(activeTurnId ? { turnId: activeTurnId } : {}),
          });
          emit({ op: "live", event: { kind: "tool-end", name: cleanName, ok, ...(activeTurnId ? { turnId: activeTurnId } : {}) } });
          return;
        }
        case "result": {
          flushText();
          if (event.usage) {
            turnCostUsd = event.usage.costUsd;
            turnInputTokens = event.usage.inputTokens;
            turnOutputTokens = event.usage.outputTokens;
          }
          if (event.isError) {
            const raw = event.detail ?? "admiral_turn_failed";
            const safeDetail = maskSensitiveText(raw).slice(0, 300);
            turnError = { code: "admiral_turn_failed", detail: safeDetail };
            deps.recordFailure?.("admiral_turn_error", new Error(safeDetail));
          }
          return;
        }
        case "cancelled":
          flushText();
          turnCancelled = true;
          return;
        case "session-ended":
          session = null;
          sessionModel = null;
          sessionEffort = undefined;
          return;
        default:
          return;
      }
    };

    const created = await deps.agent.createSession({
      model: coords.model,
      ...(coords.speed ? { modelSpeed: { model: coords.model, speed: coords.speed } } : {}),
      ...(coords.effort ? { effort: coords.effort } : {}),
      sessionName: "admiral-primary",
      callerSessionId: "admiral:primary",
      systemPrompt: admiralSystemPrompt(language),
      autoMemoryEnabled: false,
      settlement: "result",
      cwd: deps.store.dataDir,
      tools: {
        builtins: [],
        custom: [{ name: FLEET_ADMIRAL_TOOL_GROUP, tools, alwaysLoad: true }],
      },
      onEvent,
    });
    if (disposed || !deps.isEnabled()) {
      await created.dispose().catch(() => undefined);
      throw new Error("admiral_disabled");
    }
    session = created;
    sessionModel = coords.model;
    sessionEffort = coords.effort;
    deps.store.addRunTotals({ sessions: 1 });

    // 턴 결말 수집용 핸들을 세션 객체에 묶지 않고 클로저 헬퍼로 반환한다.
    (created as unknown as {
      __takeTurnSummary?: () => {
        readonly costUsd?: number;
        readonly inputTokens?: number;
        readonly outputTokens?: number;
        readonly error: { readonly code: string; readonly detail?: string } | null;
        readonly cancelled: boolean;
      };
    }).__takeTurnSummary = () => {
      const summary = {
        ...(turnCostUsd !== undefined ? { costUsd: turnCostUsd } : {}),
        ...(turnInputTokens !== undefined ? { inputTokens: turnInputTokens } : {}),
        ...(turnOutputTokens !== undefined ? { outputTokens: turnOutputTokens } : {}),
        error: turnError,
        cancelled: turnCancelled,
      };
      turnCostUsd = undefined;
      turnInputTokens = undefined;
      turnOutputTokens = undefined;
      turnError = null;
      turnCancelled = false;
      return summary;
    };

    return created;
  };

  const runSingleTurn = async (promptText: string) => {
    const turnId = `adm_${randomUUID()}`;
    activeTurnId = turnId;
    turnActive = true;
    stopping = false;
    phase = "turn";
    currentStep = "thinking";
    lastError = undefined;
    lastDetail = undefined;
    textBuffer = "";
    emitRun();
    recordActivity({
      kind: "turn_started",
      title: "Admiral started processing",
      detail: promptText.slice(0, 180),
    });

    try {
      const activeSession = await ensureSession();
      await activeSession.send(promptText);
      flushText();

      const summaryFn = (activeSession as unknown as {
        __takeTurnSummary?: () => {
          readonly costUsd?: number;
          readonly inputTokens?: number;
          readonly outputTokens?: number;
          readonly error: { readonly code: string; readonly detail?: string } | null;
          readonly cancelled: boolean;
        };
      }).__takeTurnSummary;
      const summary = summaryFn?.() ?? { error: null, cancelled: stopping };

      if (summary.costUsd !== undefined) {
        deps.store.addRunTotals({ costUsd: summary.costUsd });
      }
      if (summary.error) {
        phase = "error";
        lastError = summary.error.code;
        lastDetail = summary.error.detail;
        appendTranscript({
          kind: "result",
          outcome: "error",
          error: summary.error.code,
          ...(summary.error.detail ? { detail: summary.error.detail } : {}),
          ...(summary.costUsd !== undefined ? { costUsd: summary.costUsd } : {}),
          ...(summary.inputTokens !== undefined ? { inputTokens: summary.inputTokens } : {}),
          ...(summary.outputTokens !== undefined ? { outputTokens: summary.outputTokens } : {}),
          turnId,
        });
        recordActivity({
          kind: "turn_error",
          title: "Admiral turn failed",
          detail: summary.error.detail ?? summary.error.code,
          needsAttention: true,
        });
      } else if (summary.cancelled) {
        phase = "idle";
        appendTranscript({ kind: "result", outcome: "cancelled", turnId });
      } else {
        phase = "idle";
        deps.store.markCompleted(now());
        appendTranscript({
          kind: "result",
          outcome: "ok",
          ...(summary.costUsd !== undefined ? { costUsd: summary.costUsd } : {}),
          ...(summary.inputTokens !== undefined ? { inputTokens: summary.inputTokens } : {}),
          ...(summary.outputTokens !== undefined ? { outputTokens: summary.outputTokens } : {}),
          turnId,
        });
        recordActivity({
          kind: "turn_completed",
          title: "Admiral response ready",
        });
      }
    } catch (error) {
      flushText();
      const raw = error instanceof Error ? error.message : "admiral_turn_failed";
      const safeDetail = maskSensitiveText(raw).slice(0, 300);
      deps.recordFailure?.("admiral_turn_exception", error);
      phase = "error";
      lastError = "admiral_turn_failed";
      lastDetail = safeDetail;
      appendTranscript({ kind: "result", outcome: "error", error: lastError, detail: safeDetail, turnId });
      recordActivity({
        kind: "turn_error",
        title: "Admiral turn failed",
        detail: safeDetail,
        needsAttention: true,
      });
    } finally {
      turnActive = false;
      activeTurnId = undefined;
      currentStep = null;
      emitRun();
    }
  };

  const drainQueue = () => {
    if (drainPromise) return drainPromise;
    drainPromise = (async () => {
      try {
        while (pendingQueue.length > 0 && !disposed && deps.isEnabled()) {
          const nextText = pendingQueue.shift()!;
          await runSingleTurn(nextText);
        }
      } finally {
        drainPromise = null;
      }
    })();
    return drainPromise;
  };

  // 사령관·목표 실시간 사건을 구독해 위임 원장·우측 활동 레일·별 4상태를 자동 동기화한다.
  const unsubCommodore = deps.events.subscribe(COMMODORE_CHANNEL, (payload) => {
    if (!deps.isEnabled() || disposed) return;
    const event = payload as CommodoreEvent;
    if (!event || typeof event !== "object" || !("commodoreId" in event)) return;
    const activeDelegations = deps.store.listDelegations().filter(
      (item) => item.commodoreId === event.commodoreId && (item.status === "queued" || item.status === "working" || item.status === "waiting_input"),
    );
    if (activeDelegations.length === 0) return;

    if (event.op === "transcript" && event.entry.kind === "text") {
      for (const delegation of activeDelegations) {
        if (delegation.commodoreMessageSeq !== undefined && event.entry.seq <= delegation.commodoreMessageSeq) continue;
        const updated = deps.store.updateDelegation(delegation.id, {
          latestReply: event.entry.text,
          lastCheckedSeq: event.entry.seq,
        });
        if (updated) {
          emit({ op: "delegation", delegation: updated, star: computeStar() });
          recordActivity({
            kind: "commodore_reply",
            title: `${updated.commodoreAlias} replied`,
            detail: event.entry.text.slice(0, 200),
            commodoreId: updated.commodoreId,
            commodoreAlias: updated.commodoreAlias,
            delegationId: updated.id,
            status: updated.status,
          });
        }
      }
      return;
    }

    if (event.op === "state" && event.state?.asks?.some((ask) => !ask.settled)) {
      const openAsk = event.state.asks.find((ask) => !ask.settled)!;
      for (const delegation of activeDelegations) {
        if (delegation.status === "waiting_input" && delegation.attentionReason === openAsk.reason) continue;
        const updated = deps.store.updateDelegation(delegation.id, {
          status: "waiting_input",
          needsAttention: true,
          attentionReason: openAsk.reason || "commodore_ask_waiting",
        });
        if (updated) {
          emit({ op: "delegation", delegation: updated, star: computeStar() });
          recordActivity({
            kind: "commodore_ask",
            title: `${updated.commodoreAlias} asked for confirmation`,
            detail: openAsk.reason,
            commodoreId: updated.commodoreId,
            commodoreAlias: updated.commodoreAlias,
            delegationId: updated.id,
            status: updated.status,
            needsAttention: true,
          });
        }
      }
      return;
    }

    if (event.op === "run") {
      emit({ op: "state", state: buildStateView() });
    }
  });

  const unsubObjectives = deps.events.subscribe(OBJECTIVE_CHANNEL, (payload) => {
    if (!deps.isEnabled() || disposed) return;
    const event = payload as ObjectiveEvent;
    if (!event || typeof event !== "object" || !event.objective) return;
    const objective = event.objective;
    const matching = deps.store.listDelegations().filter(
      (item) => item.commodoreId === objective.commodoreId && (item.status === "queued" || item.status === "working" || item.status === "waiting_input"),
    );
    if (matching.length === 0) return;
    for (const delegation of matching) {
      if (!delegation.objectiveId && event.op === "upsert") {
        const updated = deps.store.updateDelegation(delegation.id, {
          objectiveId: objective.id,
          objectiveTitle: objective.title,
        });
        if (updated) {
          emit({ op: "delegation", delegation: updated, star: computeStar() });
          recordActivity({
            kind: "objective_update",
            title: `Objective linked: ${objective.title}`,
            commodoreId: objective.commodoreId,
            commodoreAlias: updated.commodoreAlias,
            delegationId: updated.id,
            objectiveId: objective.id,
            objectiveTitle: objective.title,
            status: updated.status,
          });
        }
      }
    }
  });

  return {
    stateView: buildStateView,
    sendMessage(text: string, language?: "en" | "ko"): { readonly entry: AdmiralTranscriptEntry; readonly star: AdmiralStarStatus; readonly run: AdmiralRunStatus } {
      if (language) deps.store.setLanguage(language);
      deps.store.markAcknowledged(now());
      const entry = appendTranscript({ kind: "message", text });
      if (turnActive && session?.steer) {
        const steered = session.steer(text, `steer_${entry.seq}`);
        if (!steered) pendingQueue.push(text);
      } else {
        pendingQueue.push(text);
      }
      void drainQueue();
      return { entry, star: computeStar(), run: buildRunStatus() };
    },
    async stopTurn(): Promise<AdmiralStateView> {
      stopping = true;
      pendingQueue.length = 0;
      if (turnActive && session) {
        try { session.cancel(); } catch { /* ignore */ }
      }
      if (drainPromise) {
        try { await drainPromise; } catch { /* ignore */ }
      }
      stopping = false;
      if (deps.isEnabled()) phase = "idle";
      emitRun();
      return buildStateView();
    },
    async clear(): Promise<{ readonly clearedThrough: number; readonly state: AdmiralStateView }> {
      await this.stopTurn();
      await closeSession();
      const result = deps.store.transcriptClear();
      lastError = undefined;
      lastDetail = undefined;
      const star = computeStar();
      emit({ op: "cleared", clearedThrough: result.clearedThrough, star });
      return { clearedThrough: result.clearedThrough, state: buildStateView() };
    },
    setCoordinates(coordinates: AdmiralCoordinates | null): AdmiralStateView {
      deps.store.setCoordinates(coordinates);
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
    },
    acknowledge(): AdmiralStateView {
      deps.store.markAcknowledged(now());
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
    },
    async syncEnabled(enabled: boolean): Promise<void> {
      if (!enabled) {
        await this.stopTurn();
        await closeSession();
        phase = "off";
        emit({ op: "state", state: buildStateView() });
      } else {
        if (phase === "off") phase = "idle";
        emit({ op: "state", state: buildStateView() });
      }
    },
    /** 테스트에서 진행 중인 턴 큐가 끝날 때까지 기다릴 때만 쓴다. */
    waitForIdle: async () => {
      if (drainPromise) await drainPromise;
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      unsubCommodore();
      unsubObjectives();
      pendingQueue.length = 0;
      if (turnActive && session) {
        try { session.cancel("close"); } catch { /* ignore */ }
      }
      await closeSession();
    },
  };
}

export type AdmiralRuntime = ReturnType<typeof createAdmiralRuntime>;
