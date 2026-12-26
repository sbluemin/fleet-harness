import { randomUUID } from "node:crypto";
import { assertClaudeInput } from "./input.js";
import type { ClaudeContextUsage, ClaudeInput, ClaudeMessage, ClaudeSdk, ClaudeSession } from "./contracts.js";
import { createClaudeExecutionEventDecoder, type ClaudeExecutionEvent, type ClaudeExecutionEventDecoder } from "./execution-events.js";
import type { ClaudeExecutionTurn } from "./execution-loop.js";

/** 상주 루프가 내는 사건 — 실행 사건에 더해, 도는 턴에 건넨 말의 행방과 자식의 백그라운드 작업 상태. */
export type ClaudeResidentEvent =
  | ClaudeExecutionEvent
  | { readonly kind: "input-started"; readonly id: string }
  | { readonly kind: "input-cancelled"; readonly id: string }
  | { readonly kind: "task-started"; readonly taskId: string }
  | { readonly kind: "task-ended"; readonly taskId: string; readonly outcome?: "success" | "failed" | "cancelled" }
  | { readonly kind: "tasks"; readonly taskIds: readonly string[] }
  | { readonly kind: "turn-started"; readonly by: "runtime" }
  | { readonly kind: "runtime-turn-ended"; readonly result: Extract<ClaudeExecutionEvent, { kind: "result" }> | null; readonly cancelled: boolean }
  | { readonly kind: "primary-queued" }
  | { readonly kind: "primary-started" }
  | { readonly kind: "session-ended" };

export interface ClaudeResidentLoopOptions {
  readonly createSdk: () => Promise<ClaudeSdk>;
  /** 자식 하나를 여는 실행 정책. 프롬프트는 별도 입력이며 디스크 좌표는 받지 않는다. */
  readonly buildSession: () => ClaudeExecutionTurn | Promise<ClaudeExecutionTurn>;
  readonly settlement: "result" | "result-required";
  readonly onEvent?: (event: ClaudeResidentEvent) => void;
}

export interface ClaudeResidentLoop {
  start(): Promise<void>;
  run(prompt: ClaudeInput): Promise<void>;
  /** 도는 턴에 말을 건넨다. 도는 턴이 없으면 false. */
  steer(prompt: ClaudeInput, id: string): boolean;
  cancel(): void;
  /**
   * 살아 있는 자식의 문맥 내역. 자식이 없거나 턴이 도는 동안(control 채널이 닫힌다) 묻지 못하면 `null`이다.
   * 묻는 것 자체는 자식을 띄우지 않는다.
   */
  contextUsage(): Promise<ClaudeContextUsage | null>;
  dispose(): Promise<void>;
}

interface Child {
  readonly session: ClaudeSession;
}

type ResultEvent = Extract<ClaudeExecutionEvent, { kind: "result" }>;

interface Turn {
  /** 이 턴을 실은 자식 — 접힌 자식의 늦은 끝이 다음 자식의 턴을 닫지 않게 짝짓는다. */
  readonly owner: Child;
  readonly decoder: ClaudeExecutionEventDecoder;
  /** 자식이 스스로 연 턴(백그라운드 완료·늦게 집힌 steer 등)이면 true. */
  readonly runtime?: true;
  /** 주 턴 프롬프트의 messageId. 가짜 SDK는 command_lifecycle을 내지 않으므로 기본은 "sent"다. */
  readonly primaryMessageId?: string;
  primaryState?: "sent" | "queued" | "started" | "cancelled";
  /** queued가 오기 전에 이미 init·api_retry·message_start·assistant가 보였으면 선행 자동 턴이다. */
  sawPreQueuedTurnActivity?: boolean;
  /** 턴이 닫힐 때까지 기다리는 promise(새 턴이 자동 턴 뒤에 줄을 설 때 쓴다). */
  readonly done?: Promise<void>;
  /** 이 턴에 건넸고 아직 집히지 않은 말 — 자식 messageId → 호출자 id. */
  readonly hosted: Map<string, string>;
  /** 건넨 말이 집히기 전에 온 결말 — 그 말까지 같은 턴으로 이은 뒤 합쳐 낸다. */
  held: ResultEvent | null;
  heldTimer: ReturnType<typeof setTimeout> | null;
  interruptTimer?: ReturnType<typeof setTimeout>;
  cancelled?: boolean;
  settle(result: ResultEvent | null, failure?: unknown): void;
}

/** 건넨 말을 기다리며 결말을 쥐고 있는 상한. 넘기면 쥔 결말로 닫고, 늦게 집힌 말은 턴 밖의 사건으로 흐른다. */
const HELD_RESULT_MS = 60_000;

/**
 * 자식 하나를 턴 사이에도 살려 두는 Claude 실행 루프 — `createClaudeExecutionLoop`의 상주판이다.
 *
 * 자식이 살아 있는 동안만 대화를 잇는다. CLI에는 기록을 남기지 않는다.
 * 자식이 끝나면 호스트가 Fleet 원장에서 새 세션의 첫 입력을 조립한다.
 */
export function createClaudeResidentLoop(options: ClaudeResidentLoopOptions): ClaudeResidentLoop {
  let sdk: ClaudeSdk | null = null;
  let startFlight: Promise<void> | null = null;
  let disposed = false;
  let childEnded = false;
  let child: Child | null = null;
  let opening: Promise<Child> | null = null;
  let current: Turn | null = null;
  /** send()와 자동 턴 시작이 파이프에서 엇갈려 command_lifecycle: queued를 받은 주 턴. */
  let waitingPrimary: Turn | null = null;
  let queueTail: Promise<void> = Promise.resolve();
  // 취소 대상은 가장 앞의 요청 하나다 — 아직 큐·자식 시작 구간이어도 뒤의 다른 입력은 건드리지 않는다.
  const requests: { cancelled: boolean }[] = [];
  // 자식이 낸 result의 비용은 그 자식의 누적이다 — 턴의 몫은 직전 누적과의 차이다. 자식이 바뀌면 0부터 다시 센다.
  let childCost = 0;
  // 턴 밖에 흐른 사건(쥔 결말이 상한을 넘은 뒤 늦게 집힌 말)의 짝짓기.
  const strayDecoder = createClaudeExecutionEventDecoder();
  const strayHosted = new Map<string, string>();

  const emit = (event: ClaudeResidentEvent): void => {
    try { options.onEvent?.(event); } catch { /* 관찰자 실패는 자식의 수명을 바꾸지 않는다 */ }
  };

  function openRuntimeTurn(): Turn | null {
    if (current) return current;
    const owner = child;
    if (!owner || disposed) return null;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    let settled = false;
    const turn: Turn = {
      owner,
      decoder: createClaudeExecutionEventDecoder(),
      runtime: true,
      done,
      hosted: new Map(),
      held: null,
      heldTimer: null,
      cancelled: false,
      settle(result) {
        if (settled) return;
        settled = true;
        if (turn.heldTimer !== null) clearTimeout(turn.heldTimer);
        clearTimeout(turn.interruptTimer);
        if (current === turn) current = null;
        const cancelled = turn.cancelled === true || turn.interruptTimer !== undefined;
        emit({ kind: "runtime-turn-ended", result, cancelled });
        resolveDone();
      },
    };
    current = turn;
    emit({ kind: "turn-started", by: "runtime" });
    return turn;
  }

  function opensRuntimeTurn(message: ClaudeMessage): boolean {
    if (message.parent_tool_use_id != null) return false;
    if (message.type === "system") {
      if (message.subtype === "session_state_changed" && message.state === "running") return true;
      if (message.subtype === "init" || message.subtype === "api_retry") return true;
      return false;
    }
    if (message.type === "stream_event") {
      const inner = message.event;
      return !!inner && typeof inner === "object" && !Array.isArray(inner) && (inner as Record<string, unknown>).type === "message_start";
    }
    return message.type === "assistant" || message.type === "result";
  }

  async function start(): Promise<void> {
    if (disposed) throw new Error("Session disposed");
    startFlight ??= (async () => {
      const created = await options.createSdk();
      if (disposed) { await created.dispose().catch(() => undefined); throw new Error("Session disposed"); }
      sdk = created;
    })();
    try { await startFlight; }
    catch (error) { if (!disposed) startFlight = null; throw error; }
  }

  async function openChild(): Promise<Child> {
    const owned = sdk;
    if (!owned || disposed) throw new Error("Session disposed");
    const built = await options.buildSession();
    assertLoopOwnedKeysAbsent(built);
    const session = await owned.openSession(built);
    if (disposed) { session.close(); throw new Error("Session disposed"); }
    const opened: Child = { session };
    childCost = 0;
    child = opened;
    void read(opened);
    return opened;
  }

  async function ensureChild(): Promise<Child> {
    if (childEnded) throw new Error("agent_session_ended");
    if (child) return child;
    opening ??= openChild().finally(() => { opening = null; });
    return opening;
  }

  async function read(owner: Child): Promise<void> {
    let failure: unknown = null;
    try {
      for await (const message of owner.session) {
        // 접힌 자식이 늦게 흘린 것은 지금 자식의 턴에 섞지 않는다.
        if (child !== owner) break;
        handle(message);
      }
    } catch (error) { failure = error; }
    try { owner.session.close(); } catch { /* 자식이 이미 종료됐다. */ }
    if (child === owner) { child = null; childEnded = true; emit({ kind: "tasks", taskIds: [] }); emit({ kind: "session-ended" }); }
    const turn = current;
    if (turn && turn.owner === owner && !disposed) {
      cancelHosted(turn.hosted);
      if (turn.held) turn.settle(turn.held);
      else if (options.settlement === "result-required") turn.settle({ kind: "result", isError: true, source: "incomplete" });
      else turn.settle(null, failure ?? new Error("agent_session_ended"));
    }
    const waiting = waitingPrimary;
    if (waiting && waiting.owner === owner && !disposed) {
      waitingPrimary = null;
      cancelHosted(waiting.hosted);
      if (options.settlement === "result-required") waiting.settle({ kind: "result", isError: true, source: "incomplete" });
      else waiting.settle(null, failure ?? new Error("agent_session_ended"));
    }
  }

  function handle(message: ClaudeMessage): void {
    if (message.type === "command_lifecycle") { lifecycle(message); return; }
    if (handleSystemTask(message)) return;
    if (message.type === "system" && message.subtype === "session_state_changed") {
      if (message.state === "running" && !current) { openRuntimeTurn(); return; }
      if (message.state === "idle" && current?.runtime) {
        if (current.hosted.size || strayHosted.size) endChild(current);
        else current.settle(null);
      }
      return;
    }
    if (!current && opensRuntimeTurn(message)) openRuntimeTurn();
    else if (current && !current.runtime && current.primaryState === "sent" && message.parent_tool_use_id == null) {
      const inner = message.type === "stream_event" && message.event && typeof message.event === "object" && !Array.isArray(message.event)
        ? (message.event as Record<string, unknown>).type
        : undefined;
      if (
        (message.type === "system" && (message.subtype === "init" || message.subtype === "api_retry"))
        || inner === "message_start"
        || message.type === "assistant"
      ) {
        current.sawPreQueuedTurnActivity = true;
      }
    }
    const turn = current;
    const decoder = turn?.decoder ?? strayDecoder;
    for (const event of decoder.decode(message)) {
      if (event.kind !== "result") { emit(event); continue; }
      const result = perTurnCost(event);
      if (!turn) { emit(result); continue; }
      if (turn.interruptTimer) {
        // 수락 여부가 확인되지 않은 입력은 자식을 닫은 뒤에만 큐로 돌려준다.
        if (turn.hosted.size || strayHosted.size) endChild(turn);
        else turn.settle(null);
        continue;
      }
      const merged = turn.held ? mergeResults(turn.held, result) : result;
      if (turn.hosted.size > 0) {
        // 건넨 말이 아직 집히지 않았는데 턴이 닫히려 한다 — 자식은 그 말로 곧 이어 간다. 결말을 쥐고 그것까지 같은 턴으로 잇는다.
        turn.held = merged;
        if (turn.heldTimer === null) {
          turn.heldTimer = setTimeout(() => { for (const [messageId, id] of turn.hosted) strayHosted.set(messageId, id); turn.hosted.clear(); if (turn.held) turn.settle(turn.held); }, HELD_RESULT_MS);
          turn.heldTimer.unref?.();
        }
        continue;
      }
      turn.settle(merged);
    }
  }

  function handleSystemTask(message: ClaudeMessage): boolean {
    if (message.type !== "system") return false;
    switch (message.subtype) {
      case "task_started": {
        const taskId = typeof message.task_id === "string" && message.task_id.length > 0 ? message.task_id : undefined;
        if (taskId) emit({ kind: "task-started", taskId });
        return true;
      }
      case "task_updated": {
        const taskId = typeof message.task_id === "string" && message.task_id.length > 0 ? message.task_id : undefined;
        const patch = message.patch && typeof message.patch === "object" && !Array.isArray(message.patch)
          ? message.patch as Record<string, unknown>
          : null;
        const status = patch?.status;
        if (taskId && (status === "completed" || status === "failed" || status === "killed")) {
          emit({ kind: "task-ended", taskId, outcome: status === "completed" ? "success" : status === "failed" ? "failed" : "cancelled" });
        }
        return true;
      }
      case "task_notification": {
        const taskId = typeof message.task_id === "string" && message.task_id.length > 0 ? message.task_id : undefined;
        const status = message.status;
        const outcome = status === "completed" ? "success" : status === "failed" ? "failed" : status === "stopped" ? "cancelled" : undefined;
        if (taskId) emit({ kind: "task-ended", taskId, ...(outcome ? { outcome } : {}) });
        return true;
      }
      case "background_tasks_changed": {
        if (!Array.isArray(message.tasks)) return true;
        const taskIds: string[] = [];
        for (const raw of message.tasks) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
          const id = (raw as Record<string, unknown>).task_id;
          if (typeof id === "string" && id.length > 0) taskIds.push(id);
        }
        emit({ kind: "tasks", taskIds });
        return true;
      }
      default:
        return false;
    }
  }

  function lifecycle(message: ClaudeMessage): void {
    const messageId = message["command_uuid"];
    const phase = message["state"];
    if (typeof messageId !== "string" || typeof phase !== "string") return;
    const primary = waitingPrimary?.primaryMessageId === messageId ? waitingPrimary
      : current?.primaryMessageId === messageId ? current : null;
    if (primary) {
      if (phase === "queued") {
        primary.primaryState = "queued";
        if (current === primary) {
          waitingPrimary = primary;
          current = null;
          emit({ kind: "primary-queued" });
          // init이 queued보다 먼저 왔다면 그 실행은 이미 돌던 자동 턴이다 — 바로 정식 자동 턴으로 연다.
          if (primary.sawPreQueuedTurnActivity) openRuntimeTurn();
        }
        return;
      }
      if (phase === "started") {
        primary.primaryState = "started";
        if (waitingPrimary === primary) {
          waitingPrimary = null;
          if (current?.runtime) {
            // CLI가 queued 주 턴을 진행 중인 자동 턴의 다음 도구 라운드에 합쳤다면 앞선 자동 턴을 먼저 닫아 답이 섞이거나 유실되지 않게 한다.
            const runtimeTurn = current;
            runtimeTurn.cancelled = true;
            runtimeTurn.settle(null);
          }
          current = primary;
          emit({ kind: "primary-started" });
        }
        return;
      }
      if (phase === "cancelled") {
        primary.primaryState = "cancelled";
        if (waitingPrimary === primary) {
          waitingPrimary = null;
          primary.settle(null);
        } else if (current === primary) {
          primary.settle(null);
        }
        return;
      }
      return;
    }
    const turn = current;
    const hosted = turn?.hosted.has(messageId) ? turn.hosted : strayHosted.has(messageId) ? strayHosted : null;
    const id = hosted?.get(messageId);
    if (!hosted || id === undefined) return;
    if (phase === "started") {
      hosted.delete(messageId);
      // A3: 결말 뒤 60초를 넘겨 집힌 말이 턴 밖에서 돌지 않게 정식 턴으로 연다.
      if (hosted === strayHosted && !current) openRuntimeTurn();
      emit({ kind: "input-started", id });
      return;
    }
    if (phase === "cancelled") {
      hosted.delete(messageId);
      emit({ kind: "input-cancelled", id });
      if (turn && hosted === turn.hosted && turn.held && turn.hosted.size === 0) turn.settle(turn.held);
    }
  }

  function perTurnCost(event: ResultEvent): ResultEvent {
    const cost = event.usage?.costUsd;
    if (cost === undefined || !event.usage) return event;
    const share = Math.max(0, cost - childCost);
    childCost = Math.max(childCost, cost);
    return { ...event, usage: { ...event.usage, costUsd: share } };
  }

  function cancelHosted(hosted: Map<string, string>): void {
    for (const id of hosted.values()) emit({ kind: "input-cancelled", id });
    hosted.clear();
  }

  function run(prompt: ClaudeInput): Promise<void> {
    if (disposed) return Promise.reject(new Error("Session disposed"));
    if (!sdk) return Promise.reject(new Error("Session not started"));
    try { assertClaudeInput(prompt); }
    catch (error) { return Promise.reject(error); }
    const request = { cancelled: false };
    requests.push(request);
    const work = queueTail.then(() => runTurn(prompt, request)).finally(() => { requests.splice(requests.indexOf(request), 1); });
    queueTail = work.catch(() => undefined);
    return work;
  }

  async function runTurn(prompt: ClaudeInput, request: { cancelled: boolean }): Promise<void> {
    if (disposed || request.cancelled) return;
    const owner = await ensureChild();
    // 여는 동안 멈췄으면 프롬프트를 보내지 않는다. 열린 유휴 자식과 그 대화는 다음 요청이 그대로 쓴다.
    if (disposed || request.cancelled) return;
    // 자식이 스스로 연 턴이 끝날 때까지 새 프롬프트를 stdin에 쓰지 않는다(CLI priority: "next" 병합 방지).
    while (current && !disposed && !request.cancelled) {
      const blocking = current;
      if (blocking.owner !== owner) break;
      await blocking.done;
    }
    if (disposed || request.cancelled || child !== owner) return;
    let resolveTurn!: () => void;
    let rejectTurn!: (error: unknown) => void;
    const done = new Promise<void>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
    const primaryMessageId = randomUUID();
    let settled = false;
    const turn: Turn = {
      owner,
      decoder: createClaudeExecutionEventDecoder(),
      primaryMessageId,
      primaryState: "sent",
      done,
      hosted: new Map(),
      held: null,
      heldTimer: null,
      settle(result, failure) {
        if (settled) return;
        settled = true;
        if (turn.heldTimer !== null) clearTimeout(turn.heldTimer);
        clearTimeout(turn.interruptTimer);
        if (current === turn) current = null;
        if (waitingPrimary === turn) waitingPrimary = null;
        if (failure !== undefined) { rejectTurn(failure); return; }
        // 연속 도착(result 직후 init)에서 result가 다음 turn-started보다 먼저 닿도록 정산 직후 내보낸다.
        if (result !== null && !disposed) emit(result);
        resolveTurn();
      },
    };
    current = turn;
    try { owner.session.send(prompt, { messageId: primaryMessageId }); }
    catch (error) { turn.settle(null, error); }
    await done;
  }

  function steer(prompt: ClaudeInput, id: string): boolean {
    const turn = current;
    const owner = child;
    if (disposed || !turn || turn.runtime || !owner || turn.owner !== owner || turn.held || turn.primaryState === "queued") return false;
    try { assertClaudeInput(prompt); } catch { return false; }
    const messageId = randomUUID();
    turn.hosted.set(messageId, id);
    try { owner.session.send(prompt, { messageId }); }
    catch { turn.hosted.delete(messageId); return false; }
    return true;
  }

  function endChild(turn: Turn): void {
    if (current !== turn && waitingPrimary !== turn) return;
    childEnded = true;
    child = null;
    try { turn.owner.session.close(); } catch { /* 이미 끝난 자식 */ }
    emit({ kind: "tasks", taskIds: [] });
    cancelHosted(strayHosted);
    cancelHosted(turn.hosted);
    const waiting = waitingPrimary;
    waitingPrimary = null;
    if (waiting && waiting !== turn) {
      cancelHosted(waiting.hosted);
      waiting.settle(null);
    }
    emit({ kind: "session-ended" });
    turn.settle(null);
  }

  function cancel(): void {
    if (requests[0]) requests[0].cancelled = true;
    const turn = current;
    if (!turn) {
      const waiting = waitingPrimary;
      if (waiting) endChild(waiting);
      return;
    }
    if (turn.interruptTimer) return;
    if (waitingPrimary) {
      // 대기 중인 주 턴이 이미 stdin 큐에 들어갔으므로 자식을 닫아야 중지·회수된 입력이 이어서 돌지 않는다.
      turn.cancelled = true;
      endChild(turn);
      return;
    }
    // 턴의 마지막 result까지 기다려 늦은 사건이 다음 턴에 섞이지 않게 한다. 정상 중단이면 메모리의 대화는 그대로다.
    turn.cancelled = true;
    turn.held = null;
    if (turn.heldTimer !== null) clearTimeout(turn.heldTimer);
    turn.interruptTimer = setTimeout(() => endChild(turn), 10_000);
    turn.interruptTimer.unref?.();
    void turn.owner.session.interrupt().catch(() => endChild(turn));
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    const turn = current;
    if (turn) { cancelHosted(turn.hosted); turn.settle(null); }
    const waiting = waitingPrimary;
    waitingPrimary = null;
    if (waiting) { cancelHosted(waiting.hosted); waiting.settle(null); }
    child?.session.close();
    child = null;
    await opening?.then((opened) => { opened.session.close(); }, () => undefined);
    await startFlight?.catch(() => undefined);
    const owned = sdk;
    sdk = null;
    await owned?.dispose().catch(() => undefined);
  }

  return {
    start, run, steer, cancel, dispose,
    async contextUsage() {
      const owner = child;
      if (!owner || disposed) return null;
      try { return await owner.session.getContextUsage(); } catch { return null; }
    },
  };
}

function mergeResults(first: ResultEvent, next: ResultEvent): ResultEvent {
  const a = first.usage;
  const b = next.usage;
  const usage = a && b
    ? { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
        ...(a.costUsd !== undefined || b.costUsd !== undefined ? { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) } : {}),
        ...(b.contextTokens !== undefined ? { contextTokens: b.contextTokens } : a.contextTokens !== undefined ? { contextTokens: a.contextTokens } : {}) }
    : b ?? a;
  return { ...next, ...(usage ? { usage } : {}) };
}

function assertLoopOwnedKeysAbsent(built: ClaudeExecutionTurn): void {
  if (Object.hasOwn(built, "prompt")) throw new TypeError("buildSession must not set prompt; it is loop-owned.");
}
