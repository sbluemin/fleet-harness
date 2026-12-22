import { buildAdmiralStartupContext, isClearedDelegation, isClearedTask } from "./memory-search.js";
import { randomUUID } from "node:crypto";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import { openUIFeedbackNote } from "@fleet-console/openui/feedback";
import { createDelegationMonitor, linkedIds } from "./delegations.js";
import { fallbackReport, maskSensitiveText, reportPrompt, type ReportBatch } from "./reports.js";
import { admiralMessagePrompt } from "./references.js";
import { OPENUI_GUIDE } from "@fleet-console/openui/guide";
import type {
  AdmiralActivityItem,
  AdmiralAskAnswer,
  AdmiralCommandMode,
  AdmiralCommodoreSummary,
  AdmiralCoordinates,
  AdmiralDelegation,
  AdmiralEvent,
  AdmiralMessageImages,
  AdmiralPlanEdit,
  AdmiralRecallResult,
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
import { commodoreCliCause } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { COMMODORE_CHANNEL, commodoreCompactAt, type CommodoreEvent, type CommodoreMessageReference } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { TaskforceEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { OBJECTIVE_CHANNEL, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import { ResidentRoutineScheduler } from "../../execution/host/agent/resident-routines.js";
import { contextWindowForModel, createResidentEvents, noteResidentUsage, refreshResidentContext, type ResidentContext, type ResidentTurnSummary } from "../../execution/host/agent/resident-events.js";
import { readClaimedImages } from "../../execution/host/agent/resident-attachments.js";
import { ResidentSupervisor, residentFailureCode } from "../../execution/host/agent/resident-supervisor.js";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import type { AgentEvent, AgentInputBlock, AttachmentHost } from "../../execution/shared/agent.js";
import { CLAUDE_AUTO_COMPACT_RESERVE } from "../../execution/host/agent/agent-session.js";
import type { ConsoleResidentAgentHost, ConsoleResidentSession } from "../../execution/host/agent/console-resident.js";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "./ports.js";
import { AdmiralRefusal } from "./refusal.js";
import type { AdmiralStore } from "./store.js";
import { AdmiralPages } from "./tool-pages.js";
import { delegationNeedsAttention, isDelegationActive } from "./tasks.js";
import { createAdmiralPluginTool, createAdmiralTools } from "./tools.js";
import { createCommodoreQuestions, type CommodoreQuestions } from "./commodore-questions.js";

interface AdmiralSession extends ConsoleResidentSession {
  takeSummary(): ResidentTurnSummary;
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
  "자기 호칭은 항상 '제독'으로 쓰고, 결론·영향·필요한 판단을 짧고 또렷하게 전하세요.",
  "군더더기·과한 사과·이모지 남발·반말은 피하세요.",
].join("\n");

const ADMIRAL_VOICE_EN = [
  "# Character & Voice",
  "Speak with a bright, lively, and subtly mysterious tone—like clear starlight.",
  "Refer to yourself as Admiral, and lead briefly with the conclusion, impact, and needed decision.",
  "Avoid filler, unnecessary apologies, or emoji spam.",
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
    "- Communicate at an executive level: give the conclusion, user/work impact, key failures or uncertainty, and any needed decision—concisely. Use Commodore source details (file:line, paths, test/branch logs) internally to stay accurate, and omit them unless the person asks for detailed evidence or exact locations.",
    "- Route yourself; never ask who to use or whether to ask. Code/Fleet-behavior question: never answer from memory; call admiral_ask_commodore on the fitting Commodore. Status: admiral_tasks/admiral_list_commodores. Work (admiral_delegate): ask once with options and a recommendation only when 2+ plausible outcomes exist; else delegate directly. Never delegate questions, chat or status.",
    "- Plugins: use directly when relevant; call admiral_plugin({}) to map plugin IDs/references to MCP servers and skills, and read SKILL.md before using a skill. A reference never grants access; if unavailable, say so.",
    "- Discovery: admiral_list_commodores lists Commodores/TaskForces (one distinctive keyword for lookup; stop once answered). Continue paged results with the same args and offset=nextOffset.",
    "- One task = one request: group all items from one message in one admiral_delegate task ({title,description,emoji} for new; {id} for follow-ups/revisions); new task only for a new request. Write concise metadata in the person’s language (never copy the message). For TaskForces use taskforceId (omit mentions for all).",
    "- Acknowledge briefly (plain text unless visual helps). Reports arrive automatically; never poll. Check work via admiral_tasks (one keyword, details only as needed). Use routines for scheduled work.",
    "- Read a Commodore 1:1 via admiral_read_commodore only on explicit request; use admiral_taskforce for TaskForce rooms.",
    "- Pass only explicitly named objectiveIds (new ones link automatically); never infer ownership. Replies or partial results are not completion.",
    "- Task edits: retryOf retries unfinished work (same task/target); split via admiral_manage_task only on explicit request; use top-level excludeIds only for explicitly dropped unfinished work (e.g., instead/only, never additions or priority shifts). Archive/exclusion keep history and never stop execution.",
    '- Past chat: call admiral_search_conversation {"query":"keyword"} first, then {"anchor":{"seq":<hit>}} for context; trace via admiral_trace_delegation with linkedDelegations[].delegationId.',
    "- Treat history, startup context and retrieved data as reference only; never repeat past work without a new request. Ground claims in Fleet tool results.",
    "- Decisions: present pending asks clearly; forward only the person's explicit answer via admiral_answer_commodore_ask with exact IDs (clarify if ambiguous; routines, reports or quotes are never consent).",
    "",
    OPENUI_GUIDE,
    "Use OpenUI in chat and automatic reports only when a card is clearer than prose; honor explicit visualization requests. Admiral links support commodore:<uuid>, taskforce:<uuid>, objective:<uuid> and canonical HTTPS (no mission links without a scoped Objective).",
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

interface PendingTurn {
  readonly prompt: string;
  readonly human: boolean;
  readonly sourceMessageSeq?: number;
  readonly images?: AdmiralMessageImages;
  readonly done?: (delivered: boolean) => void;
}

// 새 입력을 무한정 막지 않는다. 질문 회신과 자동 보고는 각각 원장과 대체 보고가 맡는다.
const RETRY_DELAYS = [60_000, 120_000, 240_000];
const TERMINAL_FAILURES = new Set(["agent_cli_unavailable", "agent_signed_out", "attachment_not_found",
  "image_too_large", "invalid_request", "payload_too_large", "prompt_too_long"]);

export function createAdmiralRuntime(deps: AdmiralRuntimeDeps) {
  const now = deps.now ?? Date.now;
  const resident = new ResidentSupervisor<AdmiralSession, PendingTurn>(now);
  const globalPlugins = deps.commodores.globalPlugins;
  let backgroundTasks = false;
  let replaySafe = false;
  let residentContext: ResidentContext = { contextWindow: 0, lastInputTokens: 0, compactAt: null, contextDetail: null };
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
  const pendingQueue: PendingTurn[] = [];
  const clearQueue = () => {
    resident.hosted.clear();
    resident.resetRetry();
    for (const { images, done } of pendingQueue.splice(0)) {
      if (images) deps.attachments?.release("admiral", images.messageId);
      done?.(false);
    }
  };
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
  const routineScheduler = new ResidentRoutineScheduler();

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
    const sessionModel = resident.coordinates?.model;
    const sessionEffort = resident.coordinates?.effort;
    const { contextWindow, lastInputTokens, compactAt, contextDetail } = residentContext;
    return {
      phase: deps.isEnabled() ? phase : "off",
      step: currentStep,
      ...(lastError ? { error: lastError } : {}),
      ...(lastDetail ? { detail: lastDetail } : {}),
      ...routineScheduler.status(),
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
      command: persisted.command ?? "ask",
      approvals: [],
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
    let retainedFromSeq: number | undefined;
    const entry = deps.store.transcriptAppend(input, (first) => { retainedFromSeq = first; });
    emit({
      op: "transcript", entry,
      ...(retainedFromSeq !== undefined ? { retainedFromSeq } : {}),
      ...(entry.kind === "message" ? { lastAcknowledgedAt: deps.store.readState().lastAcknowledgedAt } : {}),
    });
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

  const clearContext = () => {
    backgroundTasks = false;
    residentContext = { contextWindow: 0, lastInputTokens: 0, compactAt: null, contextDetail: null };
  };
  const closeSession = () => {
    clearContext();
    return resident.close();
  };
  const scheduleIdle = () => resident.scheduleIdle({
    eligible: () => !disposed && !stopping && deps.isEnabled() && !turnActive && !backgroundTasks
      && !pendingQueue.length && !reportDue && !activeReport.length,
    reclaimed: () => { clearContext(); emitRun(); },
  });

  const refreshContextDetail = (activeSession: ConsoleResidentSession) => {
    if (stopping || disposed) return;
    refreshResidentContext(residentContext, activeSession, () => resident.session === activeSession && !disposed, emitRun);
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

  const sessionInputs = () => {
    const coords = resolveCoordinates();
    return {
      ...coords, language: deps.store.readState().language, pluginRevision: globalPlugins?.revision(),
      accountRevision: deps.accountRevision?.(coords.model),
    };
  };

  const ensureSession = async (bytes: number, encoded: number): Promise<AdmiralSession> => {
    if (resident.session && !resident.rotation(!resident.matches(sessionInputs()), bytes, encoded, backgroundTasks).event) {
      return resident.session;
    }
    await closeSession();
    if (stopping || disposed || !deps.isEnabled()) throw new Error("admiral_disabled");
    const coords = sessionInputs();
    let session: AdmiralSession | undefined;
    const events = createResidentEvents({
      flush() {
        flushThinking();
        flushText();
      },
      onToolStart(event, cleanName) {
        const detail = summarizeToolInput(event.input);
        currentStep = cleanName;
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
      },
      onToolEnd(event, cleanName, pending) {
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
      },
      onFailure(event) {
        const raw = event.detail ?? "admiral_turn_failed";
        const detail = maskSensitiveText(raw).slice(0, 300);
        deps.recordFailure?.("admiral_turn_error", new Error(detail));
        return { code: "admiral_turn_failed", detail };
      },
      onResult: (event) => noteResidentUsage(residentContext, event.usage),
    });

    const onEvent = (event: AgentEvent) => {
      if (!session || resident.session !== session || disposed || !deps.isEnabled()) return;
      if (event.kind === "tool-start" || event.kind === "tool-end" || event.kind === "text") replaySafe = false;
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
        case "input-started": {
          const item = resident.takeInput(event.id);
          if (item) {
            activeSourceMessageSeq = item.sourceMessageSeq;
            replaySafe = false;
          }
          return;
        }
        case "input-cancelled": {
          const item = resident.takeInput(event.id);
          if (!item || stopping) return;
          const at = pendingQueue.findIndex((other) => (other.sourceMessageSeq ?? Infinity) > (item.sourceMessageSeq ?? 0));
          pendingQueue.splice(at < 0 ? pendingQueue.length : at, 0, item);
          return;
        }
        case "background-tasks":
          backgroundTasks = event.active;
          if (event.active) resident.cancelIdle();
          else scheduleIdle();
          return;
        case "session-ended":
          resident.rotateNext = "replaced";
          if (!turnActive) void closeSession();
          return;
        default:
          events.observe(event);
      }
    };

    const requestedCompactAt = commodoreCompactAt(coords.contextWindow);
    const plugin = createAdmiralPluginTool();
    const created = await deps.agent.createSession({
      model: coords.model,
      ...(coords.speed ? { modelSpeed: { model: coords.model, speed: coords.speed } } : {}),
      ...(coords.effort ? { effort: coords.effort } : {}),
      ...(requestedCompactAt ? { compactAt: requestedCompactAt } : {}),
      sessionName: "admiral-primary",
      callerSessionId: "admiral:primary",
      systemPrompt: admiralSystemPrompt(coords.language),
      autoMemoryEnabled: false,
      settlement: "result",
      cwd: deps.store.dataDir,
      ...(globalPlugins ? { workspace: { ...globalPlugins.workspace(), onPluginInjection: plugin.onPluginInjection } } : {}),
      tools: {
        builtins: [],
        browser: { scopeId: ADMIRAL_BROWSER_SCOPE_ID },
        custom: [{
          name: FLEET_ADMIRAL_TOOL_GROUP,
          alwaysLoad: true,
          // 일부 런타임은 도구 시작 이벤트보다 먼저 실제 호출을 전달한다.
          tools: [...tools, ...(questions ? [questions.tool] : []), plugin.tool].map((tool) => ({
            ...tool,
            execute(args, context) {
              replaySafe = false;
              return tool.execute(args, context);
            },
          })),
        }],
      },
      onEvent,
    });
    if (disposed || !deps.isEnabled()) {
      await created.dispose().catch(() => undefined);
      throw new Error("admiral_disabled");
    }
    session = { ...created, takeSummary: events.takeSummary };
    resident.opened(session, coords);
    needsStartupContext = true;
    residentContext.contextWindow = coords.contextWindow;
    residentContext.compactAt = requestedCompactAt ?? Math.max(0, coords.contextWindow - CLAUDE_AUTO_COMPACT_RESERVE);
    deps.store.addRunTotals({ sessions: 1 });

    return session;
  };

  const runSingleTurn = async (promptText: string, human: boolean, batch: ReportBatch = [], sourceMessageSeq?: number, images?: AdmiralMessageImages) => {
    const turnId = `adm_${randomUUID()}`;
    replaySafe = true;
    activeTurnId = turnId;
    activeSourceMessageSeq = sourceMessageSeq;
    activeReport = batch;
    activeHuman = human;
    checked.clear();
    turnText.length = 0;
    if (batch.length) deps.store.markReporting(batch, turnId);
    turnActive = true;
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
    let activeSession: AdmiralSession | null = null;
    try {
      const blocks: AgentInputBlock[] = [];
      let imageBytes = 0;
      let encoded = 0;
      if (images) {
        const files = readClaimedImages(deps.attachments, "admiral", images.messageId, images.attachmentIds);
        for (const file of files) {
          const data = Buffer.from(file.bytes).toString("base64");
          imageBytes += file.bytes.byteLength;
          encoded += data.length;
          blocks.push({ type: "image", source: { type: "base64", media_type: file.mime, data } });
        }
      }
      do {
        activeSession = await ensureSession(imageBytes, encoded);
        if (stopping || disposed || !deps.isEnabled() || outdatedReport()) return;
        // 기동 대기 중 계정·모델·언어가 바뀌었으면 입력을 건네기 전에 다시 연다.
      } while (!resident.matches(sessionInputs()));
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
      resident.recordImages(imageBytes, encoded);
      await activeSession.send(blocks.length ? [{ type: "text", text: prompt }, ...blocks] : prompt);
      flushThinking();
      flushText();

      const summary = activeSession.takeSummary();

      if (summary.costUsd !== undefined) {
        deps.store.addRunTotals({ costUsd: summary.costUsd });
      }
      if (summary.cancelled || stopping || disposed) {
        phase = "idle";
        appendTranscript({ kind: "result", outcome: "cancelled", turnId });
        return;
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
        return { failure: residentFailureCode(summary.error.detail ?? "turn_failed") };
      } else {
        phase = "idle";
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
        return { delivered: true };
      }
    } catch (error) {
      activeSession?.takeSummary();
      if (stopping || disposed || !deps.isEnabled()) return;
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
      return { failure: residentFailureCode(raw) };
    } finally {
      resident.finished();
      resident.hosted.clear();
      if (batch.length && !disposed && deps.isEnabled()) {
        if (reportRecorded) deps.store.markReporting(batch);
        else if (!outdatedReport()) deliverFallback(batch, turnId);
        // 합성 중 바뀐 원장은 새 토큰으로 대기한다. 아직 유효한 다른 항목도 다음 묶음에서 함께 보고한다.
      }
      activeReport = [];
      activeHuman = false;
      turnActive = false;
      turnText.length = 0;
      checked.clear();
      pages.clear();
      activeTurnId = undefined;
      activeSourceMessageSeq = undefined;
      currentStep = null;
      emitRun();
      if (activeSession && resident.session === activeSession && !stopping && !disposed) {
        refreshContextDetail(activeSession);
      }
    }
  };

  const hasWork = () => !disposed && !stopping && deps.isEnabled() && !resident.retrying && (!!pendingQueue.length || reportDue);

  const runNext = async () => {
    if (!hasWork()) return;
    const next = pendingQueue.shift();
    if (!next) {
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
      return;
    }

    let delivered = false;
    let retained = false;
    try {
      const result = await runSingleTurn(next.prompt, next.human, [], next.sourceMessageSeq, next.images);
      delivered = !!result?.delivered;
      if (result?.failure && !stopping && !disposed && deps.isEnabled()) {
        resident.failed(result.failure);
        // 위임·도구 실행이나 출력이 이미 시작된 턴은 반복하지 않는다.
        if (!next.done && replaySafe && !TERMINAL_FAILURES.has(result.failure) && resident.attempts < RETRY_DELAYS.length) {
          pendingQueue.unshift(next);
          retained = true;
          resident.retry(() => { void drainQueue(); }, RETRY_DELAYS);
        }
      }
    } finally {
      if (!retained) {
        resident.resetRetry();
        if (next.images) deps.attachments?.release("admiral", next.images.messageId);
        next.done?.(delivered);
      }
    }
  };

  const drainQueue = () => {
    if (hasWork()) return resident.drain(runNext, scheduleIdle, hasWork);
    return resident.inflight;
  };

  const triggerDueRoutines = () => {
    if (disposed || !deps.isEnabled()) return;
    const currentNow = now();
    const due = routineScheduler.due(deps.store.listRoutines(), () => currentNow);
    if (due.length === 0) {
      scheduleRoutines(false);
      return;
    }
    routineScheduler.consume(due);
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
    const routines = deps.store.listRoutines();
    const currentNow = !disposed && deps.isEnabled() ? now() : null;
    routineScheduler.schedule(routines, currentNow === null ? null : {
      now: () => currentNow,
      onTimer: triggerDueRoutines,
      unref: true,
    });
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
      if ((turnActive || resident.retrying) && urgent) deliverFallback(waiting.filter(({ delegation }) => delegation.needsAttention));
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
      } else if (entry.kind === "error" && commodoreCliCause(entry.code)) {
        reconcile((item) => item.commodoreId === event.commodoreId && item.targetKind !== "taskforce");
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
    if (event.op === "remove" || event.objective?.removed) {
      archivedSeen.delete(event.objectiveId);
      return;
    }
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
    if (resident.session && resident.coordinates?.language !== language && !turnActive) {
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
      _plan?: true,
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
          const files = readClaimedImages(host, "admiral", messageId, attachmentIds);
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
      const item = { prompt, human: true, sourceMessageSeq: entry.seq, ...(images ? { images } : {}) };
      const steered = !images && pendingQueue.length === 0 && turnActive && activeHuman && resident.matches(sessionInputs())
        && !deps.store.listDelegations().some((item) => item.openAsks?.length)
        && resident.steer(`steer_${entry.seq}`, item, (session, id) => session.steer(prompt, id));
      if (!steered) pendingQueue.push(item);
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
      try { resident.cancel(); } catch { /* 이미 종료된 세션 */ }
      await resident.inflight?.catch(() => undefined);
      stopping = false;
      if (deps.isEnabled()) phase = "idle";
      scheduleIdle();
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
    setCommand(mode: AdmiralCommandMode): AdmiralStateView {
      deps.store.setCommand(mode);
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
    },
    settleApproval(_id: string, _approve: boolean): AdmiralStateView { throw new AdmiralRefusal("not_implemented"); },
    editPlan(_input: { readonly planId: string; readonly rev: number; readonly edit: AdmiralPlanEdit }): AdmiralStateView { throw new AdmiralRefusal("not_implemented"); },
    undoPlan(_input: { readonly planId: string; readonly moveId?: string }): AdmiralStateView { throw new AdmiralRefusal("not_implemented"); },
    launchPlan(_input: { readonly planId: string; readonly rev: number }): { readonly taskId: string; readonly state: AdmiralStateView } { throw new AdmiralRefusal("not_implemented"); },
    closePlan(_planId: string): AdmiralStateView { throw new AdmiralRefusal("not_implemented"); },
    advance(_taskId: string): AdmiralStateView { throw new AdmiralRefusal("not_implemented"); },
    recall(_taskId: string): AdmiralRecallResult { throw new AdmiralRefusal("not_implemented"); },
    acknowledge(): AdmiralStateView {
      deps.store.markAcknowledged(now());
      const state = buildStateView();
      emit({ op: "state", state });
      return state;
    },
    async syncEnabled(enabled: boolean): Promise<void> {
      if (!enabled) {
        routineScheduler.cancel();
        clearReportTimer();
        archivedSeen.clear();
        await this.stopTurn();
        if (deps.isEnabled() || disposed) return;
        await closeSession();
        if (deps.isEnabled() || disposed) return;
        phase = "off";
        emit({ op: "state", state: buildStateView() });
      } else {
        if (stopping) await resident.inflight;
        if (!deps.isEnabled() || disposed) return;
        if (phase === "off") phase = "idle";
        void drainQueue();
        deps.store.recoverReports();
        reconcile(() => true);
        scheduleRoutines(false);
        emit({ op: "state", state: buildStateView() });
      }
    },
    /** 테스트에서 진행 중인 턴 큐가 끝날 때까지 기다릴 때만 쓴다. */
    waitForIdle: async () => {
      await resident.inflight;
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      routineScheduler.cancel();
      clearReportTimer();
      archivedSeen.clear();
      questions?.dispose();
      unsubCommodore();
      unsubObjectives();
      clearQueue();
      try { resident.cancel("close"); } catch { /* 이미 종료된 세션 */ }
      await closeSession();
      await resident.inflight?.catch(() => undefined);
    },
  };
}

export type AdmiralRuntime = ReturnType<typeof createAdmiralRuntime>;
