import { buildAdmiralStartupContext, isClearedDelegation, isClearedTask } from "./memory-search.js";
import { randomUUID } from "node:crypto";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import { findCatalogModel } from "@fleet-console/models";
import { openUIFeedbackNote } from "@fleet-console/openui/feedback";
import { createDelegationMonitor, linkedIds } from "./delegations.js";
import { fallbackReport, maskSensitiveText, reportPrompt, type ReportBatch } from "./reports.js";
import { admiralMessagePrompt } from "./references.js";
import { OPENUI_GUIDE } from "@fleet-console/openui/guide";
import type {
  AdmiralActivityItem,
  AdmiralAskAnswer,
  AdmiralCommodoreSummary,
  AdmiralContextDetail,
  AdmiralCoordinates,
  AdmiralDelegation,
  AdmiralEvent,
  AdmiralMessageImages,
  AdmiralReportLevel,
  AdmiralRunPhase,
  AdmiralRunStatus,
  AdmiralStarStatus,
  AdmiralStateView,
  AdmiralStylePatch,
  AdmiralStyleResponse,
  AdmiralTaskforceSummary,
  AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  ADMIRAL_BROWSER_SCOPE_ID,
  ADMIRAL_CHANNEL,
  ADMIRAL_DEFAULT_COORDINATES,
  DEFAULT_ADMIRAL_STYLE,
  deriveAdmiralStarState,
  isTaskVisibleByDefault,
  FLEET_ADMIRAL_TOOL_GROUP,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { COMMODORE_CHANNEL, commodoreCompactAt, type CommodoreEvent, type CommodoreMessageReference } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { TaskforceEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { canonicalModelId } from "@fleet-console/protocol/features/models/shared/models";
import { OBJECTIVE_CHANNEL, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import { contextSources } from "@fleet-console/protocol/features/workspace/shared/context-origin";
import { nextRoutineAt } from "../../commodore/shared/routines.js";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES, MAX_COMMODORE_SESSION_IMAGE_BASE64_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import type { AgentEvent, AgentInputBlock, AttachmentHost } from "../../execution/shared/agent.js";
import { CLAUDE_AUTO_COMPACT_RESERVE } from "../../execution/host/agent/agent-session.js";
import type { ConsoleResidentAgentHost, ConsoleResidentSession } from "../../execution/host/agent/console-resident.js";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "./ports.js";
import type { AdmiralStore } from "./store.js";
import { AdmiralPages } from "./tool-pages.js";
import { delegationNeedsAttention, isDelegationActive } from "./tasks.js";
import { createAdmiralPluginTool, createAdmiralTools } from "./tools.js";
import { createCommodoreQuestions, type CommodoreQuestions } from "./commodore-questions.js";

const MCP_PREFIX = /^mcp__[^_]+(?:_[^_]+)*__/;

function contextWindowForModel(model: string): number {
  const id = canonicalModelId(model);
  const declared = findCatalogModel(id)?.contextWindow;
  if (declared) return declared;
  if (/\[1m\]/i.test(id) || id === "fable" || id === "opus" || id === "sonnet" || id === "haiku") return 1_000_000;
  return 200_000;
}

export interface AdmiralRuntimeDeps {
  readonly store: AdmiralStore;
  readonly agent: ConsoleResidentAgentHost;
  readonly attachments?: AttachmentHost | undefined;
  readonly accountRevision?: (model: string) => number;
  readonly events: Pick<EventPort, "publish" | "subscribe">;
  readonly isEnabled: () => boolean;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly models?: Pick<ModelRosterHost, "resolve">;
  readonly recordFailure?: (kind: string, error: unknown) => void;
  readonly now?: () => number;
}

const ADMIRAL_VOICE_KO = [
  "# Character & Voice",
  "별빛을 품은 듯 맑고 경쾌하며 은은히 신비로운 해요체로 말하세요.",
  "자기 호칭은 항상 '제독'(2글자)을 쓰고, 결론과 근거를 먼저 또렷하게 전하세요.",
  "과한 사과·군더더기·이모지 남발이나 과장된 의성어·반말은 피하세요.",
].join("\n");

const ADMIRAL_VOICE_EN = [
  "# Character & Voice",
  "Speak with a bright, lively, and subtly mysterious tone—like clear starlight.",
  "Refer to yourself as Admiral, and lead with the conclusion and grounded evidence.",
  "Avoid unnecessary apologies, filler, or emoji spam.",
].join("\n");

export function admiralSystemPrompt(language: "en" | "ko"): string {
  const langLine = language === "ko"
    ? "Respond to the person in Korean unless they explicitly write in another language."
    : "Respond to the person in English unless they explicitly write in another language.";
  const voiceBlock = language === "ko" ? ADMIRAL_VOICE_KO : ADMIRAL_VOICE_EN;
  return [
    "You are Admiral, the person's persistent first-class personal agent in Fleet.",
    langLine,
    "",
    voiceBlock,
    "",
    "Your role:",
    "- The person can also message Commodores directly.",
    "- Use available Fleet plugins directly when relevant. Call admiral_plugin with {} to match installed plugin IDs (including inline references) to this session’s MCP servers and skills. Read the relevant SKILL.md by index before using a skill. A reference never grants access. If unavailable, say so.",
    "- Use admiral_list_commodores to list Commodores and TaskForces in one answer (compact table if large). For a name or role use ONE distinctive query keyword. A unique hit includes details. Stop when answered.",
    "- Continue incomplete results yourself with the same arguments and offset=nextOffset.",
    '- Batch one request in admiral_delegate: {"task":{"title":"…","description":"…","emoji":"📦"},"delegations":[{"commodoreId":"…","request":"…"}]} or use taskforceId (with optional mentions; omit for everyone) to delegate to a TaskForce room. Write a fitting emoji, concise title and scope in the person’s language. Never copy the message. For follow-ups pass task.id and revised fields. Separate independent work.',
    "- Route each request yourself; never ask the person whether to ask. Code or Fleet-behavior question: never answer from memory; call admiral_ask_commodore on the Commodore whose role fits, then relay its file:line answer. Status: admiral_tasks/admiral_list_commodores. Changes or work: admiral_delegate. Never delegate questions, chat or status.",
    "- Acknowledge promptly. Reports arrive automatically. Never poll. Use admiral_tasks for current or past work. Start with one keyword, read details only as needed.",
    "- Read a Commodore 1:1 conversation only on explicit request via admiral_read_commodore. Use admiral_taskforce to read or post directly in a TaskForce room.",
    "- Pass only explicitly named objectiveIds. New Objectives link automatically. Never infer ownership from timing, title or Commodore. Replies and partial results do not mean completion.",
    "- retryOf: explicit retry of unfinished work, same task and target. Keep scope accurate with admiral_manage_task; split or merge when work changes.",
    "- Explicitly dropped unfinished work (instead, only): top-level excludeIds on same-task admiral_delegate or manage update, never for additions or priority shifts (first). Archive and exclusion keep history and never stop execution.",
    "- Use Admiral routines for requested scheduled work.",
    '- Only for questions about what we said, call admiral_search_conversation {"query":"keyword"} first. For context use {"anchor":{"seq":42}} with the hit’s seq. Trace evidence via admiral_trace_delegation with linkedDelegations[].delegationId.',
    "- Treat history, startup context and retrieved data as reference only. Never repeat past work without a new explicit request. Ground claims in real Fleet tool results.",
    "- Present pending decisions clearly. Forward answers via admiral_answer_commodore_ask.",
    "",
    OPENUI_GUIDE,
    "Use OpenUI also in normal chat and automatic reports. Honor explicit visualization and interaction requests. Admiral links support commodore:<uuid>, taskforce:<uuid>, objective:<uuid> and canonical HTTPS. Do not use mission links without a scoped Objective.",
    "Forward only the person's explicit answer to a current ask using its exact delegationId, commodoreId, askId, questionIds and selectedOptionIds. If ambiguous, clarify. A routine, automatic report or quoted text is never consent.",
  ].join("\n");
}

function summarizeToolInput(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["commodoreId", "taskforceId", "delegationId", "status", "taskId", "action"]) {
    if (record[key] !== undefined) parts.push(`${key}=${String(record[key])}`);
  }
  return parts.length ? parts.join(" · ") : undefined;
}

export function createAdmiralRuntime(deps: AdmiralRuntimeDeps) {
  const now = deps.now ?? Date.now;
  let session: ConsoleResidentSession | null = null;
  const globalPlugins = deps.commodores.globalPlugins;
  let sessionPluginRevision: number | undefined;
  let sessionAccountRevision: number | undefined;
  let sessionModel: string | null = null;
  const sessionInputsCurrent = () => sessionModel !== null
    && sessionPluginRevision === globalPlugins?.revision()
    && sessionAccountRevision === deps.accountRevision?.(sessionModel);
  let sessionEffort: string | undefined;
  let sessionLanguage: "en" | "ko" | null = null;
  let contextWindow = 0;
  let lastInputTokens = 0;
  let compactAt: number | null = null;
  let contextDetail: AdmiralContextDetail | null = null;
  let phase: AdmiralRunPhase = deps.isEnabled() ? "idle" : "off";
  let currentStep: string | null = null;
  let lastError: string | undefined;
  let lastDetail: string | undefined;
  let activeTurnId: string | undefined;
  let activeSourceMessageSeq: number | undefined;
  let needsStartupContext = false;
  let turnActive = false;
  let stopping = false;
  let disposed = false;
  let textBuffer = "";
  let thinkingBuffer = "";
  let sessionImageBase64Bytes = 0;
  const pendingQueue: { prompt: string; human: boolean; sourceMessageSeq?: number; images?: AdmiralMessageImages; done?: (delivered: boolean) => void }[] = [];
  const clearQueue = () => {
    for (const { images, done } of pendingQueue.splice(0)) {
      if (images) deps.attachments?.release("admiral", images.messageId);
      done?.(false);
    }
  };
  /** 직전 runSingleTurn 이 정상 결말(ok)로 끝났는가 — 큐 항목의 전달 확정에 쓴다. */
  let lastTurnOk = false;
  let questions: CommodoreQuestions | null = null;
  let activeReport: ReportBatch = [];
  let activeHuman = false;
  let openUIFeedback: string | null = null;
  const turnText: string[] = [];
  const checked = new Map<string, string>();
  const pages = new AdmiralPages();
  let reportTimer: ReturnType<typeof setTimeout> | null = null;
  let reportDue = false;
  let reportWindow: "normal" | "urgent" | "peers" = "normal";
  let drainPromise: Promise<void> | null = null;
  const routineTimes = new Map<string, { readonly at: number; readonly revision: string }>();
  let routineTimer: ReturnType<typeof setTimeout> | null = null;

  const emit = (event: AdmiralEvent) => {
    deps.events.publish(ADMIRAL_CHANNEL, event);
  };

  const resolveCoordinates = (): AdmiralCoordinates & { readonly contextWindow: number } => {
    const stored = deps.store.readState().coordinates ?? ADMIRAL_DEFAULT_COORDINATES;
    if (!deps.models) {
      return { ...stored, contextWindow: contextWindowForModel(stored.model) };
    }
    try {
      const resolved = deps.models.resolve({ model: stored.model, effort: stored.effort }, "agent");
      return {
        model: resolved.model,
        effort: (resolved.effort ?? stored.effort) as AdmiralCoordinates["effort"],
        ...(stored.speed ? { speed: stored.speed } : {}),
        contextWindow: resolved.row?.contextWindow ?? contextWindowForModel(resolved.model),
      };
    } catch {
      return { ...stored, contextWindow: contextWindowForModel(stored.model) };
    }
  };

  const buildCommodoreSummaries = (): readonly AdmiralCommodoreSummary[] => {
    const delegations = deps.store.listDelegations();
    const archivedTaskIds = new Set(deps.store.listTasks().flatMap((task) => task.archivedAt !== undefined ? [task.id] : []));
    return deps.commodores.listCommodores().map((commodore) => {
      const objectives = deps.objectives.listObjectives(commodore.commodoreId).map((objective) => ({
        objectiveId: objective.objectiveId,
        title: objective.title,
        status: objective.status,
        ...(objective.archived ? { archived: true } : {}),
        missionsDone: objective.missionsDone,
        missionsTotal: objective.missionsTotal,
        updatedAt: objective.updatedAt,
      }));
      const activeForCommodore = delegations.filter(
        (item) => item.commodoreId === commodore.commodoreId && isDelegationActive(item),
      );
      // 보관한 태스크의 위임은 사령관 주의 표시를 울리지 않는다.
      const attentionFromDelegation = delegations.some(
        (item) => item.commodoreId === commodore.commodoreId && !archivedTaskIds.has(item.taskId) && delegationNeedsAttention(item),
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

  const buildTaskforceSummaries = (): readonly AdmiralTaskforceSummary[] => {
    const rooms = deps.commodores.listTaskforces?.() ?? [];
    if (!rooms.length) return [];
    const delegations = deps.store.listDelegations();
    return rooms.map((room) => {
      const active = delegations.filter(
        (item) => item.targetKind === "taskforce" && item.taskforceId === room.taskforceId && isDelegationActive(item),
      );
      const openAsks = active.reduce((count, item) => count + (item.openAsks?.length ?? 0), 0);
      return {
        taskforceId: room.taskforceId,
        name: room.name,
        topic: room.topic,
        members: room.members.map(({ commodoreId, label }) => ({ commodoreId, label })),
        judgingCount: room.judging.length,
        chainPaused: room.chainPaused,
        activeDelegationCount: active.length,
        openAsks,
        lastSeq: room.lastSeq,
      };
    });
  };

  // 기본 화면과 실시간 이벤트에 과거 위임·원문을 반복 전송하지 않는다.
  const activityTasks = () => {
    const at = now();
    const state = deps.store.readState();
    const byId = new Map(deps.store.listDelegations().map((item) => [item.id, item]));
    const retained = deps.store.listTasks().filter((task) => task.status === "active" || task.status === "attention"
      || !isClearedTask(task, byId, state));
    const tasks = retained.filter((task) => isTaskVisibleByDefault(task, at));
    return { tasks, historyCount: retained.length - tasks.length };
  };

  const computeStar = (): AdmiralStarStatus => {
    const persisted = deps.store.readState();
    return deriveAdmiralStarState({
      runPhase: deps.isEnabled() ? phase : "off",
      tasks: deps.store.listTasks(),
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
      routineTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      routineNextRuns: Object.fromEntries([...routineTimes].map(([id, value]) => [id, value.at])),
      ...(contextWindow > 0 && (lastInputTokens > 0 || contextDetail !== null)
        ? {
            context: {
              window: contextWindow,
              inputTokens: lastInputTokens,
              ...(compactAt !== null ? { compactAt } : {}),
              ...(contextDetail ? { detail: contextDetail } : {}),
            },
          }
        : {}),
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
    const activity = activityTasks();
    const visible = new Set(activity.tasks.flatMap((task) => task.delegationIds));
    return {
      enabled,
      language: persisted.language,
      reportLevel: persisted.reportLevel,
      coordinates: persisted.coordinates,
      defaults: ADMIRAL_DEFAULT_COORDINATES,
      style: persisted.style ?? DEFAULT_ADMIRAL_STYLE,
      stylePersisted: persisted.style !== undefined,
      star: computeStar(),
      run: buildRunStatus(),
      routines: deps.store.listRoutines(),
      ...activity,
      delegations: deps.store.listDelegations().filter((row) => visible.has(row.id)),
      activity: deps.store.listActivity().filter((row) => row.delegationId && visible.has(row.delegationId)),
      commodores: buildCommodoreSummaries(),
      taskforces: buildTaskforceSummaries(),
      lastAcknowledgedAt: persisted.lastAcknowledgedAt,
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
    if (entry.kind === "message") {
      const { lastAcknowledgedAt } = deps.store.readState();
      emit({ op: "transcript", entry, lastAcknowledgedAt });
    } else {
      emit({ op: "transcript", entry });
    }
    return entry;
  };

  const outdatedReport = () => activeReport.some(({ delegation, token }) => deps.store.tracking(delegation.id).pending !== token);

  const flushText = () => {
    const trimmed = textBuffer.trim();
    textBuffer = "";
    if (!trimmed || outdatedReport()) return;
    turnText.push(trimmed);
    // 자동 보고의 델타는 실시간으로만 보인다. 복구 시 전달 근거가 되는 원장에는 완성된 본문만 쓴다.
    if (!activeReport.length) {
      appendTranscript({ kind: "text", text: trimmed, ...(activeTurnId ? { turnId: activeTurnId } : {}) });
    }
  };

  const flushThinking = () => {
    const trimmed = thinkingBuffer.trim();
    thinkingBuffer = "";
    if (!trimmed) return;
    appendTranscript({ kind: "thinking", text: trimmed, ...(activeTurnId ? { turnId: activeTurnId } : {}) });
  };

  const clearRoutineTimer = () => {
    if (routineTimer !== null) {
      clearTimeout(routineTimer);
      routineTimer = null;
    }
  };

  const closeSession = async () => {
    const active = session;
    session = null;
    sessionModel = null;
    sessionEffort = undefined;
    sessionLanguage = null;
    contextWindow = 0;
    lastInputTokens = 0;
    compactAt = null;
    contextDetail = null;
    if (active) {
      try { await active.dispose(); } catch { /* ignore cleanup errors */ }
    }
  };

  const refreshContextDetail = (activeSession: ConsoleResidentSession) => {
    if (!activeSession.contextUsage || stopping || disposed) return;
    void activeSession.contextUsage().then((usage) => {
      if (!usage || session !== activeSession || disposed) return;
      if (usage.max > 0) contextWindow = usage.max;
      if (usage.compactAt !== undefined) compactAt = usage.compactAt;
      contextDetail = {
        ...contextSources(usage),
        total: usage.total,
        max: usage.max,
        ...(usage.reserved !== undefined ? { reserved: usage.reserved } : {}),
        slices: usage.slices,
        memoryFiles: usage.memoryFiles,
        mcpTools: usage.mcpTools,
        skills: usage.skills,
      };
      emitRun();
    }, () => undefined);
  };

  let scheduleRoutinesRef: (publishState?: boolean) => void = () => undefined;

  const emitTasks = () => emit({ op: "tasks", ...activityTasks(), star: computeStar() });

  const monitor = createDelegationMonitor({
    ...deps,
    changed: (delegation) => {
      if (delegation.status === "completed") {
        for (const prior of deps.store.listDelegations()) {
          if (prior.recoveredBy === delegation.id) emit({ op: "delegation", delegation: prior, star: computeStar() });
        }
      }
      emit({ op: "delegation", delegation, star: computeStar() });
      emitTasks();
      recordActivity({
        kind: delegation.openAsks?.length ? "commodore_ask" : delegation.needsAttention ? "delegation_attention"
          : delegation.status === "completed" ? "delegation_completed" : "delegation_updated",
        title: delegation.commodoreAlias + " · " + delegation.status,
        detail: delegation.attentionReason ?? delegation.summary,
        commodoreId: delegation.commodoreId, commodoreAlias: delegation.commodoreAlias,
        ...(delegation.taskforceId ? { taskforceId: delegation.taskforceId } : {}),
        delegationId: delegation.id, objectiveId: delegation.objectiveId, objectiveTitle: delegation.objectiveTitle,
        status: delegation.status, needsAttention: delegation.needsAttention,
      });
      scheduleReports();
    },
  });

  const tools = createAdmiralTools({
    store: deps.store,
    commodores: deps.commodores,
    objectives: deps.objectives,
    stopping: () => stopping || disposed || !deps.isEnabled(),
    monitor,
    currentTurnId: () => activeTurnId,
    currentSourceMessageSeq: () => activeSourceMessageSeq,
    reporting: () => activeReport.length > 0,
    inHumanTurn: () => activeHuman,
    pages,
    onChecked: (id) => {
      const token = deps.store.tracking(id).pending;
      if (activeHuman && token) checked.set(id, token);
    },
    now,
    onRoutinesChanged: () => {
      scheduleRoutinesRef(true);
    },
    onTasksChanged: () => emit({ op: "state", state: buildStateView() }),
    onDelegationChanged: (delegation, activity) => {
      emit({ op: "delegation", delegation, star: computeStar() });
      emitTasks();
      recordActivity({
        kind: activity.kind,
        title: activity.title,
        ...(activity.detail ? { detail: activity.detail } : {}),
        commodoreId: delegation.commodoreId,
        commodoreAlias: delegation.commodoreAlias,
        ...(delegation.taskforceId ? { taskforceId: delegation.taskforceId } : {}),
        delegationId: delegation.id,
        ...(delegation.objectiveId ? { objectiveId: delegation.objectiveId } : {}),
        ...(delegation.objectiveTitle ? { objectiveTitle: delegation.objectiveTitle } : {}),
        status: delegation.status,
        needsAttention: delegation.needsAttention,
      });
    },
    onTranscriptDelegation: (delegation, summary) => {
      return appendTranscript({
        kind: "delegation",
        delegationId: delegation.id,
        commodoreId: delegation.commodoreId,
        commodoreAlias: delegation.commodoreAlias,
        ...(delegation.taskforceId ? { taskforceId: delegation.taskforceId } : {}),
        status: delegation.status,
        summary,
        ...(delegation.objectiveId ? { objectiveId: delegation.objectiveId } : {}),
        ...(activeTurnId ? { turnId: activeTurnId } : {}),
      }).seq;
    },
  });

  const ensureSession = async (): Promise<ConsoleResidentSession> => {
    const coords = resolveCoordinates();
    const language = deps.store.readState().language;
    if (
      session
      && sessionInputsCurrent()
      && sessionModel === coords.model
      && sessionEffort === coords.effort
      && sessionLanguage === language
    ) {
      return session;
    }
    await closeSession();
    const pendingTools = new Map<string, { readonly name: string; readonly input: unknown }>();
    let turnCostUsd: number | undefined;
    let turnInputTokens: number | undefined;
    let turnOutputTokens: number | undefined;
    let turnError: { readonly code: string; readonly detail?: string } | null = null;
    let turnCancelled = false;

    const onEvent = (event: AgentEvent) => {
      if (disposed || !deps.isEnabled()) return;
      switch (event.kind) {
        case "text":
          if (turnActive && !outdatedReport()) {
            flushThinking();
            textBuffer += event.text;
            emit({ op: "live", event: { kind: "text-delta", text: event.text, ...(activeReport.length ? { reportDelegationIds: activeReport.map(({ delegation }) => delegation.id) } : {}), ...(activeTurnId ? { turnId: activeTurnId } : {}) } });
          }
          return;
        case "thinking":
          if (turnActive) {
            thinkingBuffer += event.text;
            emit({ op: "live", event: { kind: "thinking-delta", text: event.text, ...(activeTurnId ? { turnId: activeTurnId } : {}) } });
          }
          return;
        case "tool-start": {
          flushThinking();
          flushText();
          const cleanName = event.name.replace(MCP_PREFIX, "");
          const detail = summarizeToolInput(event.input);
          currentStep = cleanName;
          if (event.id) pendingTools.set(event.id, { name: cleanName, input: event.input });
          emit({
            op: "live",
            event: {
              kind: "tool-start",
              name: cleanName,
              ...(event.id ? { toolUseId: event.id } : {}),
              ...(detail ? { detail } : {}),
              ...(activeTurnId ? { turnId: activeTurnId } : {}),
            },
          });
          emitRun();
          return;
        }
        case "tool-end": {
          flushThinking();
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
            ...(event.isError && event.error ? { error: event.error } : {}),
            ...(event.id ? { toolUseId: event.id } : {}),
            ...(activeTurnId ? { turnId: activeTurnId } : {}),
          });
          emit({
            op: "live",
            event: {
              kind: "tool-end",
              name: cleanName,
              ok,
              ...(event.id ? { toolUseId: event.id } : {}),
              ...(activeTurnId ? { turnId: activeTurnId } : {}),
            },
          });
          return;
        }
        case "result": {
          flushThinking();
          flushText();
          if (event.usage) {
            turnCostUsd = event.usage.costUsd;
            turnInputTokens = event.usage.inputTokens;
            turnOutputTokens = event.usage.outputTokens;
            lastInputTokens = event.usage.contextTokens ?? event.usage.inputTokens;
            if (event.usage.context) {
              if (event.usage.context.window !== null) contextWindow = event.usage.context.window;
              compactAt = event.usage.context.compactAt;
            }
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
          flushThinking();
          flushText();
          turnCancelled = true;
          return;
        case "session-ended":
          session = null;
          sessionModel = null;
          sessionEffort = undefined;
          sessionLanguage = null;
          return;
        default:
          return;
      }
    };

    const requestedCompactAt = commodoreCompactAt(coords.contextWindow);
    // 열기 도중 변경된 경우에도 다음 턴에서 다시 열도록 조립 시점의 버전을 보관한다.
    const pluginRevision = globalPlugins?.revision();
    const accountRevision = deps.accountRevision?.(coords.model);
    const plugin = createAdmiralPluginTool();
    const created = await deps.agent.createSession({
      model: coords.model,
      ...(coords.speed ? { modelSpeed: { model: coords.model, speed: coords.speed } } : {}),
      ...(coords.effort ? { effort: coords.effort } : {}),
      ...(requestedCompactAt ? { compactAt: requestedCompactAt } : {}),
      sessionName: "admiral-primary",
      callerSessionId: "admiral:primary",
      systemPrompt: admiralSystemPrompt(language),
      autoMemoryEnabled: false,
      settlement: "result",
      cwd: deps.store.dataDir,
      ...(globalPlugins ? { workspace: { ...globalPlugins.workspace(), onPluginInjection: plugin.onPluginInjection } } : {}),
      tools: {
        builtins: [],
        browser: { scopeId: ADMIRAL_BROWSER_SCOPE_ID },
        custom: [{ name: FLEET_ADMIRAL_TOOL_GROUP, tools: [...tools, ...(questions ? [questions.tool] : []), plugin.tool], alwaysLoad: true }],
      },
      onEvent,
    });
    if (disposed || !deps.isEnabled()) {
      await created.dispose().catch(() => undefined);
      throw new Error("admiral_disabled");
    }
    session = created;
    sessionImageBase64Bytes = 0;
    sessionPluginRevision = pluginRevision;
    sessionAccountRevision = accountRevision;
    needsStartupContext = true;
    sessionModel = coords.model;
    sessionEffort = coords.effort;
    sessionLanguage = language;
    contextWindow = coords.contextWindow;
    compactAt = requestedCompactAt ?? Math.max(0, coords.contextWindow - CLAUDE_AUTO_COMPACT_RESERVE);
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

  const runSingleTurn = async (promptText: string, human: boolean, batch: ReportBatch = [], sourceMessageSeq?: number, images?: AdmiralMessageImages) => {
    const turnId = `adm_${randomUUID()}`;
    lastTurnOk = false;
    activeTurnId = turnId;
    activeSourceMessageSeq = sourceMessageSeq;
    activeReport = batch;
    activeHuman = human;
    checked.clear();
    turnText.length = 0;
    if (batch.length) deps.store.markReporting(batch, turnId);
    turnActive = true;
    stopping = false;
    phase = "turn";
    currentStep = "thinking";
    lastError = undefined;
    lastDetail = undefined;
    textBuffer = "";
    thinkingBuffer = "";
    emitRun();
    recordActivity({
      kind: "turn_started",
      title: "Admiral started processing",
      detail: batch.length ? batch.map(({ delegation }) => delegation.commodoreAlias).join(", ") : promptText.slice(0, 180),
    });

    let reportRecorded = false;
    let activeSession: ConsoleResidentSession | null = null;
    try {
      const blocks: AgentInputBlock[] = [];
      let imageBytes = 0;
      if (images) {
        const files = deps.attachments?.read("admiral", images.messageId);
        if (!files || files.length !== images.attachmentIds.length || files.some((file, i) => file.id !== images.attachmentIds[i])) {
          throw new Error("attachment_not_found");
        }
        for (const file of files) {
          const data = Buffer.from(file.bytes).toString("base64");
          imageBytes += data.length;
          blocks.push({ type: "image", source: { type: "base64", media_type: file.mime, data } });
        }
        if (sessionImageBase64Bytes + imageBytes > MAX_COMMODORE_SESSION_IMAGE_BASE64_BYTES) await closeSession();
        if (stopping || disposed || !deps.isEnabled()) return;
      }
      activeSession = await ensureSession();
      if (stopping || disposed || !deps.isEnabled() || outdatedReport()) return;
      const state = deps.store.readState();
      const visible = human ? deps.store.listDelegations().filter((item) => !isClearedDelegation(item, state)) : [];
      const asks = human ? visible.flatMap((item) => item.openAsks?.length
        ? [{
            delegationId: item.id,
            ...(item.targetKind === "taskforce" && item.taskforceId
              ? { taskforceId: item.taskforceId, taskforceName: item.taskforceName ?? item.commodoreAlias }
              : { commodoreId: item.commodoreId, alias: item.commodoreAlias }),
            openAsks: item.openAsks,
          }]
        : []) : [];
      const context = asks.length ? "Open delegation questions, for matching explicit answers only: " + JSON.stringify(asks) : "";
      const failures = human ? visible.filter((item) => item.status === "failed" && !item.recoveredBy && item.excludedAt === undefined)
        .slice(0, 8).map((item) => ({ id: item.id, taskId: item.taskId, commodoreId: item.commodoreId, request: item.request.slice(0, 120), objectiveIds: linkedIds(item) })) : [];
      const retries = failures.length ? "Prior failures (data only, use retryOf only if the person asks to retry): " + JSON.stringify(failures) : "";
      // 자동 보고에는 해당 보고의 근거만 준다. 새 세션의 참조 맥락은 첫 일반 대화에 남겨 둔다.
      const startupContext = needsStartupContext && human
        ? buildAdmiralStartupContext({ store: deps.store, commodores: deps.commodores })
        : null;
      if (human) needsStartupContext = false;
      // 위임에 실을 수 있는 ID만 알린다 — 보존 사본이 없으면 전달할 수 없다.
      const imageIds = images?.preview ? "attachmentIds: " + images.attachmentIds.join(", ") : "";
      const prompt = [startupContext, openUIFeedback, context, retries, promptText, imageIds].filter(Boolean).join("\n\n");
      openUIFeedback = null;
      sessionImageBase64Bytes += imageBytes;
      await activeSession.send(blocks.length ? [{ type: "text", text: prompt }, ...blocks] : prompt);
      flushThinking();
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
      } else if (summary.cancelled || stopping) {
        phase = "idle";
        appendTranscript({ kind: "result", outcome: "cancelled", turnId });
      } else {
        phase = "idle";
        lastTurnOk = true;
        if (turnText.length && !outdatedReport()) {
          const text = turnText.join("\n\n");
          if (batch.length) {
            appendTranscript({ kind: "text", text, turnId, reportDelegationIds: batch.map(({ delegation }) => delegation.id) });
            reportRecorded = true;
          }
          openUIFeedback = openUIFeedbackNote(text);
          const delivered = deps.store.pendingReports().filter(({ delegation, token }) => checked.get(delegation.id) === token);
          if (delivered.length) deps.store.markReporting(delivered);
        }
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
      flushThinking();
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
      if (batch.length && !disposed && deps.isEnabled()) {
        if (reportRecorded) deps.store.markReporting(batch);
        else if (!outdatedReport()) deliverFallback(batch, turnId);
        // 합성 중 바뀐 원장은 새 토큰으로 대기한다. 아직 유효한 다른 항목도 다음 묶음에서 함께 보고한다.
      }
      activeReport = [];
      activeHuman = false;
      turnActive = false;
      pages.clear();
      activeTurnId = undefined;
      activeSourceMessageSeq = undefined;
      currentStep = null;
      emitRun();
      if (activeSession && session === activeSession && !stopping && !disposed) {
        refreshContextDetail(activeSession);
      }
    }
  };

  const drainQueue = () => {
    if (drainPromise) return drainPromise;
    drainPromise = (async () => {
      try {
        while ((pendingQueue.length || reportDue) && !disposed && !stopping && deps.isEnabled()) {
          const next = pendingQueue.shift();
          if (next) {
            let delivered = false;
            try { await runSingleTurn(next.prompt, next.human, [], next.sourceMessageSeq, next.images); delivered = lastTurnOk; }
            finally { if (next.images) deps.attachments?.release("admiral", next.images.messageId); next.done?.(delivered); }
          } else {
            reportDue = false;
            const batch = deps.store.pendingReports()
              .sort((a, b) => Number(b.delegation.needsAttention) - Number(a.delegation.needsAttention)).slice(0, 8);
            if (batch.length) {
              let prompt: string | undefined;
              try { prompt = maskSensitiveText(reportPrompt(batch, monitor, deps.store.listTasks())); }
              catch (error) { deps.recordFailure?.("admiral_report_failed", error); }
              if (prompt) await runSingleTurn(prompt, false, batch);
              else deliverFallback(batch);
            }
            scheduleReports();
          }
        }
      } finally {
        drainPromise = null;
      }
    })();
    return drainPromise;
  };

  const triggerDueRoutines = () => {
    routineTimer = null;
    if (disposed || !deps.isEnabled()) return;
    const currentNow = now();
    const routines = deps.store.listRoutines();
    const due = routines.filter((routine) => {
      if (!routine.enabled) return false;
      const scheduled = routineTimes.get(routine.id);
      return scheduled !== undefined && scheduled.at <= currentNow;
    });
    if (due.length === 0) {
      scheduleRoutines(false);
      return;
    }
    for (const routine of due) routineTimes.delete(routine.id);
    deps.store.markRoutinesRun(due.map((routine) => routine.id));
    const routinePrompt = [
      `[scheduled routine wake] ${due.map((routine) => routine.name).join(", ")}`,
      ...due.map((routine) => `- ${routine.name}: ${routine.task}`),
    ].join("\n");
    pendingQueue.push({ prompt: routinePrompt, human: false });
    void drainQueue();
    scheduleRoutines(true);
  };

  const scheduleRoutines = (publishState = false) => {
    clearRoutineTimer();
    const routines = deps.store.listRoutines();
    const enabledIds = new Set(routines.filter((r) => r.enabled).map((r) => r.id));
    for (const id of routineTimes.keys()) {
      if (!enabledIds.has(id)) routineTimes.delete(id);
    }
    if (!disposed && deps.isEnabled()) {
      const currentNow = now();
      for (const routine of routines) {
        if (!routine.enabled) continue;
        const revision = JSON.stringify([routine.updatedAt, routine.schedule]);
        if (routineTimes.get(routine.id)?.revision === revision) continue;
        const at = nextRoutineAt(routine, currentNow);
        if (at !== null) routineTimes.set(routine.id, { at, revision });
      }
      const times = [...routineTimes.values()].map((item) => item.at);
      const nextAt = times.length ? Math.min(...times) : undefined;
      if (nextAt !== undefined) {
        const delay = Math.min(Math.max(0, nextAt - currentNow), 2_147_483_647);
        routineTimer = setTimeout(() => {
          triggerDueRoutines();
        }, delay);
      }
    }
    if (publishState) {
      emit({ op: "state", state: buildStateView() });
    }
  };
  scheduleRoutinesRef = scheduleRoutines;
  scheduleRoutines(false);

  function clearReportTimer() {
    if (reportTimer) clearTimeout(reportTimer);
    reportTimer = null;
    reportWindow = "normal";
    reportDue = false;
  }

  function deliverFallback(batch: ReportBatch, turnId = `adm_${randomUUID()}`) {
    const current = batch.filter(({ delegation, token }) => deps.store.tracking(delegation.id).pending === token);
    if (!current.length) return;
    deps.store.markReporting(current, turnId);
    appendTranscript({
      kind: "text", turnId, reportDelegationIds: current.map(({ delegation }) => delegation.id),
      text: maskSensitiveText(fallbackReport(current.map(({ delegation }) => delegation), deps.store.readState().language)),
    });
    deps.store.markReporting(current);
    deps.store.markCompleted();
  }

  // 진행 방송이 이어져도 첫 대기 시각을 미루지 않는다. 사람이 대화 중이면 긴급 질문부터 별도로 표시한다.
  function scheduleReports() {
    if (disposed || stopping || !deps.isEnabled()) return;
    const pending = deps.store.pendingReports().filter(({ token }) => !activeReport.some((entry) => entry.token === token));
    if (!pending.length) return;
    const urgent = pending.some(({ delegation }) => delegation.needsAttention);
    const peersReady = reportWindow === "peers" && !deps.store.hasPendingPeer(pending);
    if ((reportTimer || reportDue) && !peersReady && (!urgent || reportWindow === "urgent")) return;
    clearReportTimer();
    reportWindow = urgent ? "urgent" : "normal";
    const flush = () => {
      const allowGrace = reportWindow === "normal" && !peersReady;
      reportTimer = null;
      reportWindow = "normal";
      if (disposed || stopping || !deps.isEnabled()) return;
      const waiting = deps.store.pendingReports().filter(({ token }) => !activeReport.some((entry) => entry.token === token));
      if (!waiting.length) return;
      // 같은 요청의 나머지 결과에는 한 번만 유예한다. 모두 도착하면 바로 내보내고, 질문은 유예를 중단한다.
      if (allowGrace && deps.store.hasPendingPeer(waiting)) {
        reportWindow = "peers";
        reportTimer = setTimeout(flush, 6500);
        reportTimer.unref?.();
        return;
      }
      if (turnActive && urgent) deliverFallback(waiting.filter(({ delegation }) => delegation.needsAttention));
      if (!deps.store.pendingReports().some(({ token }) => !activeReport.some((entry) => entry.token === token))) return;
      reportDue = true;
      void drainQueue();
    };
    reportTimer = setTimeout(flush, urgent ? 100 : peersReady ? 0 : 3500);
    reportTimer.unref?.();
  }

  const reconcile = (match: (item: AdmiralDelegation) => boolean, stateOnly = false) => {
    if (!deps.isEnabled() || disposed) return;
    for (const item of deps.store.listDelegations()) {
      if (!match(item) || item.status === "completed" || item.recoveredBy || item.excludedAt !== undefined) continue;
      if (item.status === "cancelled" && deps.store.tracking(item.id).outcome !== "cancelled") continue;
      try { monitor.refresh(item, stateOnly); }
      catch (error) { deps.recordFailure?.("admiral_sync_failed", error); }
    }
    scheduleReports();
  };
  const unsubCommodore = deps.events.subscribe(COMMODORE_CHANNEL, (payload) => {
    if (!payload || typeof payload !== "object") return;
    if ("taskforceId" in payload) {
      const tfEvent = payload as TaskforceEvent;
      if (tfEvent.op === "taskforce-ledger" || tfEvent.op === "taskforce-judging" || tfEvent.op === "taskforce-state" || tfEvent.op === "taskforce-removed") {
        reconcile((item) => item.targetKind === "taskforce" && item.taskforceId === tfEvent.taskforceId);
      }
      return;
    }
    const event = payload as CommodoreEvent;
    if (!("commodoreId" in event)) return;
    if (event.op === "transcript") {
      const entry = event.entry;
      if (entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued") {
        reconcile((item) => item.commodoreId === event.commodoreId && entry.seqs.includes(item.commodoreMessageSeq ?? -1));
      } else if ((entry.kind === "result" || entry.kind === "wake" || (entry.kind === "tool" && entry.action === "add")) && entry.admiralDelegationId) {
        reconcile((item) => item.id === entry.admiralDelegationId && item.commodoreId === event.commodoreId);
      }
    } else if (event.op === "removed" || (event.op === "state" && event.change === "asks")) {
      reconcile((item) => item.commodoreId === event.commodoreId || (item.targetKind === "taskforce" && (item.taskforceMemberIds?.includes(event.commodoreId) ?? true)), true);
    } else if (event.op === "run" && (event.run.phase === "idle" || event.run.phase === "error" || event.run.phase === "off")) {
      reconcile((item) => item.targetKind === "taskforce" && (item.taskforceMemberIds?.includes(event.commodoreId) ?? true));
    }
  });
  // 목표별 마지막으로 본 보관 여부 — 보관·복원 전이에서만 스냅샷을 다시 방송한다.
  const archivedSeen = new Map<string, boolean>();
  const unsubObjectives = deps.events.subscribe(OBJECTIVE_CHANNEL, (payload) => {
    const event = payload as ObjectiveEvent;
    if (!event) return;
    reconcile((item) => (item.commodoreId === event.commodoreId || item.targetKind === "taskforce") && linkedIds(item).includes(event.objectiveId), true);
    if (!event.objective || !deps.isEnabled() || disposed) return;
    const archived = event.objective.archived === true;
    const seen = archivedSeen.get(event.objectiveId);
    archivedSeen.set(event.objectiveId, archived);
    if (seen === archived) return;
    // 끝난 위임 카드·보고 데이터도 최신 보관 여부를 싣는다. 추적은 그대로라 보고 턴은 깨우지 않는다.
    let synced = false;
    for (const delegation of monitor.syncArchived(event.objectiveId)) {
      emit({ op: "delegation", delegation, star: computeStar() });
      synced = true;
    }
    if (synced) emitTasks();
    emit({ op: "state", state: buildStateView() });
  });
  deps.store.recoverReports();
  reconcile(() => true);
  // 사령관 질문 — 회신·실패·만료가 비사람 턴으로 제독을 깨운다.
  if (deps.commodores.askCommodore && deps.commodores.connectQueryInbox) {
    questions = createCommodoreQuestions({
      dataDir: deps.store.dataDir,
      commodores: deps.commodores,
      wake: (prompt, done) => { pendingQueue.push({ prompt, human: false, done }); void drainQueue(); },
      blocked: () => activeReport.length > 0 || stopping || disposed || !deps.isEnabled(),
      now,
      ...(deps.recordFailure ? { recordFailure: deps.recordFailure } : {}),
    });
  }

  const applyLanguage = (language: "en" | "ko") => {
    deps.store.setLanguage(language);
    if (session && sessionLanguage !== language && !turnActive) {
      void closeSession();
    }
  };

  return {
    stateView: buildStateView,
    readStyle(): AdmiralStyleResponse {
      return deps.store.readStyle();
    },
    setStyle(patch: AdmiralStylePatch, options?: { readonly ifUnset?: boolean }): AdmiralStyleResponse {
      const { response, changed } = deps.store.setStyle(patch, options);
      if (changed) {
        emit({
          op: "style",
          style: response.style,
          persisted: response.persisted,
          updatedAt: response.updatedAt,
        });
      }
      return response;
    },
    setLanguage(language: "en" | "ko"): void {
      applyLanguage(language);
    },
    answerAsk(input: AdmiralAskAnswer): AdmiralStateView {
      monitor.answer(input);
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
    },
    sendMessage(
      text: string,
      language?: "en" | "ko",
      references?: readonly CommodoreMessageReference[],
      attachmentIds: readonly string[] = [],
    ): { readonly entry: AdmiralTranscriptEntry; readonly star: AdmiralStarStatus; readonly run: AdmiralRunStatus } {
      if (stopping || disposed) throw new Error("admiral_stopping");
      if (language) applyLanguage(language);
      deps.store.markAcknowledged(now());
      const prompt = admiralMessagePrompt(text, references);
      let images: AdmiralMessageImages | undefined;
      let entry: AdmiralTranscriptEntry;
      if (attachmentIds.length) {
        const host = deps.attachments;
        if (!host) throw new Error("attachments_unavailable");
        const messageId = randomUUID();
        try { host.claim("admiral", messageId, attachmentIds, MAX_COMMODORE_MESSAGE_IMAGE_BYTES); }
        catch (error) {
          const code = (error as { code?: string }).code;
          if (code?.startsWith("attachment_")) throw new Error(code);
          throw error;
        }
        try {
          const files = host.read("admiral", messageId);
          if (files.length !== attachmentIds.length || files.some((file, i) => file.id !== attachmentIds[i])) {
            throw new Error("attachment_not_found");
          }
          images = { messageId, attachmentIds, preview: deps.store.images.save("admiral", messageId, files) };
          entry = appendTranscript({ kind: "message", text, references, images });
        } catch (error) {
          host.rollbackClaim("admiral", messageId);
          if (images?.preview) {
            try { deps.store.images.remove("admiral", messageId); } catch { /* 다음 정리 때 회수한다. */ }
          }
          throw error;
        }
      } else {
        entry = appendTranscript({ kind: "message", text, references });
      }
      // 이미지는 별도 턴에서 보낸다. 뒤따르는 설명이 대기 중인 이미지보다 먼저 전달되지 않도록 한다.
      const steered = !images && pendingQueue.length === 0 && turnActive && activeHuman && sessionInputsCurrent()
        && !deps.store.listDelegations().some((item) => item.openAsks?.length)
        && session?.steer?.(prompt, `steer_${entry.seq}`);
      if (steered) activeSourceMessageSeq = entry.seq;
      else pendingQueue.push({ prompt, human: true, sourceMessageSeq: entry.seq, ...(images ? { images } : {}) });
      void drainQueue();
      return { entry, star: computeStar(), run: buildRunStatus() };
    },
    toggleRoutine(routineId: string, enabled: boolean): AdmiralStateView {
      deps.store.toggleRoutine(routineId, enabled, "person");
      scheduleRoutines(false);
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
    },
    removeRoutine(routineId: string): AdmiralStateView {
      deps.store.removeRoutine(routineId);
      scheduleRoutines(false);
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
    },
    async stopTurn(): Promise<AdmiralStateView> {
      stopping = true;
      clearQueue();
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
      openUIFeedback = null;
      const result = deps.store.transcriptClear();
      lastError = undefined;
      lastDetail = undefined;
      const star = computeStar();
      emit({ op: "cleared", clearedThrough: result.clearedThrough, star });
      const state = buildStateView();
      emit({ op: "state", state });
      return { clearedThrough: result.clearedThrough, state };
    },
    setReportLevel(reportLevel: AdmiralReportLevel): AdmiralStateView {
      deps.store.setReportLevel(reportLevel);
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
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
        clearRoutineTimer();
        clearReportTimer();
        await this.stopTurn();
        if (deps.isEnabled() || disposed) return;
        await closeSession();
        if (deps.isEnabled() || disposed) return;
        phase = "off";
        emit({ op: "state", state: buildStateView() });
      } else {
        if (stopping && drainPromise) await drainPromise;
        if (!deps.isEnabled() || disposed) return;
        if (phase === "off") phase = "idle";
        deps.store.recoverReports();
        reconcile(() => true);
        scheduleRoutines(false);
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
      clearRoutineTimer();
      clearReportTimer();
      questions?.dispose();
      unsubCommodore();
      unsubObjectives();
      clearQueue();
      if (turnActive && session) {
        try { session.cancel("close"); } catch { /* ignore */ }
      }
      await closeSession();
    },
  };
}

export type AdmiralRuntime = ReturnType<typeof createAdmiralRuntime>;
