import { promises as fs, statSync } from "node:fs";
import type { ConsoleObjectiveObservation } from "@fleet-console/protocol/features/execution/shared/control";
import { chatShellTailFromOutput } from "./chat-events.js";
import { LAUNCH_PROMPT_FILE_INSTRUCTION_PREFIX } from "@fleet-console/agent-runtime/fleet";

export type TerminalOutcome = "completed" | "failed" | "interrupted" | "unknown";
type PublicOutput = ConsoleObjectiveObservation["output"];
interface PendingTurn {
  readonly prompt: string;
  readonly firstTurn: boolean;
  readonly settle: (outcome: TerminalOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  started: boolean;
  interrupt?: (confirmed: boolean) => void;
}
interface OutputState { generation: number; output: PublicOutput; transcriptOffset?: number; ended?: boolean }

/** PTY 화면 바이트가 아니라 CLI가 남긴 공개 답변과 턴 경계를 읽는다. */
export function createConsoleTerminalObserver(deps: {
  readonly transcript: (objectiveId: string) => string | undefined;
  readonly cwd: (objectiveId: string) => string | undefined;
  readonly onTurnEnd?: (objectiveId: string, output: PublicOutput) => void;
}) {
  const pending = new Map<string, PendingTurn>();
  const outputs = new Map<string, OutputState>();
  let disposed = false;
  const unavailable = (): PublicOutput => ({ status: "unavailable", outcome: "unknown", source: "terminal_hook" });
  function complete(id: string, outcome: TerminalOutcome) {
    const turn = pending.get(id);
    if (!turn) return;
    pending.delete(id); clearTimeout(turn.timer);
    turn.interrupt?.(outcome !== "unknown");
    turn.settle(outcome);
  }
  function begin(id: string, prompt: string, firstTurn: boolean, settle: (outcome: TerminalOutcome) => void) {
    if (disposed || pending.has(id)) return false;
    const timer = setTimeout(() => complete(id, "unknown"), 24 * 60 * 60_000);
    timer.unref();
    pending.set(id, { prompt: prompt.trim(), firstTurn, settle, timer, started: false });
    return true;
  }
  function parse(input: unknown): Record<string, unknown> {
    try { const value = typeof input === "string" ? JSON.parse(input) : input; return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
    catch { return {}; }
  }
  function start(id: string, input: unknown) {
    const hook = parse(input);
    const turn = pending.get(id);
    if (turn) {
      // 새 launch는 Fleet의 파일 포인터가 첫 프롬프트다. 기존 세션 전송은 원문 일치를 확인한다.
      const prompt = typeof hook.prompt === "string" ? hook.prompt.trim() : undefined;
      const matched = prompt === turn.prompt || (turn.firstTurn && prompt?.startsWith(LAUNCH_PROMPT_FILE_INSTRUCTION_PREFIX) === true);
      if (turn.started || !matched) complete(id, "unknown");
      else turn.started = true;
    }
    const generation = (outputs.get(id)?.generation ?? 0) + 1;
    let transcriptOffset: number | undefined;
    const file = deps.transcript(id);
    if (file) { try { transcriptOffset = statSync(file).size; } catch { transcriptOffset = 0; } }
    outputs.set(id, { generation, transcriptOffset, output: { ...unavailable(), outcome: "running", revision: generation } });
  }
  async function end(id: string, input: unknown) {
    const hook = parse(input);
    const previous = outputs.get(id);
    // 내부 메시지·queued 턴에는 UserPromptSubmit이 없을 수 있다. 종료 hook마다 별도 종료 revision을 보장한다.
    const state: OutputState = previous?.ended ? { generation: previous.generation + 1, output: unavailable(), transcriptOffset: previous.transcriptOffset }
      : previous ?? { generation: 0, output: unavailable() };
    state.ended = true;
    outputs.set(id, state);
    const turn = pending.get(id);
    const interrupted = !!turn?.interrupt;
    const failed = hook.hook_event_name === "StopFailure";
    const outcome = failed ? "failed" : interrupted ? "interrupted" : "completed";
    const failure = failed ? {
      error: typeof hook.error === "string" ? hook.error : "unknown",
      ...(typeof hook.error_details === "string" ? { error_details: hook.error_details } : {}),
      ...(typeof hook.last_assistant_message === "string" ? { last_assistant_message: hook.last_assistant_message } : {}),
    } : undefined;
    let raw = typeof hook.last_assistant_message === "string" ? hook.last_assistant_message : undefined;
    let truncated = false;
    let source: "terminal_hook" | "terminal_transcript" = "terminal_hook";
    // 텍스트 보충을 기다리다가 다음 start가 와도 종료 사실 자체는 잃지 않는다.
    const reported = !raw;
    if (reported) {
      state.output = { ...unavailable(), outcome, revision: state.generation, ...(failure ? { failure } : {}) };
      deps.onTurnEnd?.(id, state.output);
    }
    if (!raw && !failed) {
      // 캡처된 정확한 파일만 읽는다. 주변 파일을 찾아 다른 세션의 답변을 섞지 않는다.
      const file = deps.transcript(id);
      if (file && state.transcriptOffset !== undefined) {
        try {
          const handle = await fs.open(file, "r");
          try {
            const stat = await handle.stat();
            if (stat.isFile()) {
              const cap = 512 * 1024;
              const offset = Math.max(0, stat.size - cap, Math.min(state.transcriptOffset ?? 0, stat.size));
              const buffer = Buffer.alloc(stat.size - offset);
              const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
              let tail = buffer.subarray(0, bytesRead).toString("utf8");
              if (offset > 0 && offset !== state.transcriptOffset) { tail = tail.slice(tail.indexOf("\n") + 1); truncated = true; }
              const messages: string[] = [];
              for (const line of tail.split("\n")) {
                try {
                  const record = JSON.parse(line);
                  if (record.isSidechain === true) continue;
                  const content = record.message?.content;
                  if (record.type === "user" && (typeof content === "string" || (Array.isArray(content) && content.some((part: { type?: string }) => part.type === "text")))) messages.length = 0;
                  if (record.type === "assistant" && Array.isArray(content)) for (const part of content) if (part.type === "text" && typeof part.text === "string") messages.push(part.text);
                } catch { /* 끝의 미완성 JSONL 줄은 다음 조회에 맡긴다. */ }
              }
              raw = messages.join("\n\n") || undefined;
              source = "terminal_transcript";
            }
          } finally { await handle.close(); }
        } catch { /* 파일 부재는 성공이나 빈 답변으로 꾸미지 않는다. */ }
      }
    }
    if (disposed || outputs.get(id) !== state) return;
    const safe = raw ? chatShellTailFromOutput(raw, { cwd: deps.cwd(id) }) : null;
    state.output = { status: safe?.tail ? "available" : "unavailable", ...(safe?.tail ? { text: safe.tail, truncated: truncated || safe.truncated } : {}), outcome, source, revision: state.generation, ...(failure ? { failure } : {}) };
    if (!reported) deps.onTurnEnd?.(id, state.output);
    // Stop은 목표 성공이 아니라 CLI 턴 종료의 증거다. 매칭한 요청에만 완료를 귀속한다.
    if (pending.get(id) === turn && turn?.started) complete(id, outcome);
  }
  async function interrupt(id: string, write: () => boolean): Promise<boolean> {
    const existing = pending.get(id);
    if (existing?.interrupt) return false;
    let owned = false;
    if (!existing) { owned = begin(id, "", true, () => {}); const turn = pending.get(id); if (turn) turn.started = true; }
    const turn = pending.get(id);
    if (!turn) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<boolean>((resolve) => {
        turn.interrupt = resolve;
        timer = setTimeout(() => resolve(false), 25_000);
        if (!write()) resolve(false);
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (pending.get(id) === turn) {
        delete turn.interrupt;
        if (owned) complete(id, "unknown");
      }
    }
  }
  /** Stop hook은 Esc로 끊긴 턴에는 오지 않는다. 중단을 기다리는 턴만 PTY 작업 신호가 꺼진 것을 그 턴의 끝으로 받는다. */
  function idle(id: string) {
    if (pending.get(id)?.interrupt) void end(id, undefined).catch(() => complete(id, "unknown"));
  }
  return {
    begin, start, end, interrupt, idle,
    read: (id: string): PublicOutput => outputs.get(id)?.output ?? unavailable(),
    cancel(id: string) { complete(id, "unknown"); },
    forget(id: string) { complete(id, "unknown"); outputs.delete(id); },
    dispose() { disposed = true; for (const id of pending.keys()) complete(id, "unknown"); outputs.clear(); },
  };
}
