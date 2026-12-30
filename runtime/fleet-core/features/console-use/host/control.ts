import { randomUUID } from "node:crypto";
import {
  CONSOLE_USE_CANCEL_EVENT, CONSOLE_USE_END_EVENT, CONSOLE_USE_RUN_EVENT, CONSOLE_USE_RUN_LIMIT_MS, CONSOLE_USE_STEP_ERRORS,
  type ConsoleUseCaller, type ConsoleUseOutcome, type ConsoleUseReply, type ConsoleUseRun, type ConsoleUseStep, type ConsoleUseWindowReport,
} from "@fleet-console/protocol/features/console-use/shared/contract";
import { z } from "zod";

/** A caller that has been quiet this long gives way when someone else is waiting. */
const IDLE_MS = 15_000;
const QUEUE_MS = 30_000;
/** A hidden window has to come back and report before it is used. */
const REVEAL_MS = 5_000;
/** The window answers by itself before this. */
const ANSWER_MS = CONSOLE_USE_RUN_LIMIT_MS + 15_000;

const label = z.string().max(4_000);
const outcomeSchema = z.object({
  done: z.number().int().min(0),
  error: z.object({ code: z.enum(CONSOLE_USE_STEP_ERRORS), candidates: z.array(label).max(50).optional() }).strict().optional(),
  pending: z.literal(true).optional(),
  view: z.object({
    callerMachine: label.nullable(), selectedMachine: label.nullable(), dialog: label.nullable(),
    lines: z.array(z.object({
      id: z.number().int().positive().optional(), role: label.optional(), name: label, value: label.optional(),
      states: z.array(label).max(12).optional(), context: label.optional(), personOnly: z.literal(true).optional(),
    }).strict()).max(5_000),
  }).strict().nullable(),
}).strict();
const windowSchema = z.object({ usedAt: z.number().finite(), visible: z.boolean() });

export interface ConsoleUseRequest {
  /** Who is asking. The same key keeps the screen between calls. */
  readonly key: string;
  readonly caller: ConsoleUseCaller;
  readonly steps: readonly ConsoleUseStep[];
  /** Aborts when the caller's turn ends. A stop by the person lasts until then. */
  readonly turn: AbortSignal;
  readonly signal?: AbortSignal;
}
export type RunConsoleUse = (request: ConsoleUseRequest) => Promise<ConsoleUseReply>;

interface Window {
  readonly send: (event: string, payload: unknown) => boolean;
  report: ConsoleUseWindowReport | null;
}
interface Control {
  readonly id: string;
  readonly key: string;
  readonly caller: ConsoleUseCaller;
  readonly turn: AbortSignal;
  readonly off: () => void;
  window: Window | null;
  running: number;
  quietSince: number;
}

/**
 * The one cursor of this fleet's screen. Callers take turns, one window serves a whole turn, and the person's stop ends the
 * turn's use for good.
 */
export function createConsoleUseControl(deps: {
  /** Ask the managing Desktop to show its window without taking focus. False when there is none to ask. */
  readonly reveal: () => boolean;
}) {
  const windows = new Set<Window>();
  const answers = new Map<string, { readonly window: Window; readonly settle: (outcome: ConsoleUseOutcome | null) => void }>();
  const stopped = new WeakSet<AbortSignal>();
  const changes = new Set<() => void>();
  let control: Control | null = null;
  let disposed = false;

  const changed = () => { for (const wake of [...changes]) wake(); };
  /** Resolves true as soon as `ready` holds, false when time or the caller runs out. */
  const until = (ready: () => boolean, ms: number, signal: AbortSignal): Promise<boolean> => new Promise((resolve) => {
    const deadline = Date.now() + ms;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const met = ready();
      const left = deadline - Date.now();
      if (!met && left > 0 && !signal.aborted && !disposed) {
        // Idle time passes without an event.
        timer = setTimeout(check, Math.min(left, 500));
        return;
      }
      changes.delete(check);
      signal.removeEventListener("abort", check);
      resolve(met && !signal.aborted && !disposed);
    };
    changes.add(check);
    signal.addEventListener("abort", check, { once: true });
    check();
  });

  const release = (held: Control) => {
    if (control !== held) return;
    control = null;
    held.off();
    held.window?.send(CONSOLE_USE_END_EVENT, { control: held.id });
    changed();
  };
  const take = async (request: ConsoleUseRequest, signal: AbortSignal): Promise<Control | null> => {
    const free = () => !control || control.key === request.key || (control.running === 0 && Date.now() - control.quietSince >= IDLE_MS);
    if (!await until(free, QUEUE_MS, signal)) return null;
    if (control?.key === request.key && control.turn === request.turn) return control;
    if (control) release(control);
    const end = () => release(taken);
    const taken: Control = {
      id: randomUUID(), key: request.key, caller: request.caller, turn: request.turn, window: null, running: 0, quietSince: Date.now(),
      off: () => request.turn.removeEventListener("abort", end),
    };
    request.turn.addEventListener("abort", end, { once: true });
    control = taken;
    return taken;
  };

  const latest = (rows: readonly Window[]) => rows.reduce<Window | null>((best, row) => !best || row.report!.usedAt > best.report!.usedAt ? row : best, null);
  const open = async (held: Control, signal: AbortSignal): Promise<Window | null> => {
    const reported = () => [...windows].filter((row) => row.report);
    if (held.window && windows.has(held.window) && held.window.report?.visible) return held.window;
    const shown = () => latest(reported().filter((row) => row.report!.visible));
    if (!shown() && deps.reveal()) await until(() => shown() !== null, REVEAL_MS, signal);
    // A window behind others or minimized still works. The person sees the cursor when they come back to it.
    return held.window = shown() ?? latest(reported());
  };

  const run: RunConsoleUse = async (request) => {
    const signal = AbortSignal.any([request.turn, ...(request.signal ? [request.signal] : [])]);
    if (stopped.has(request.turn)) return { refused: "userStopped" };
    const held = await take(request, signal);
    if (!held) {
      signal.throwIfAborted();
      return { refused: "busy", name: control?.caller.name ?? "" };
    }
    held.running += 1;
    try {
      const window = await open(held, signal);
      if (stopped.has(request.turn)) return { refused: "userStopped" };
      signal.throwIfAborted();
      if (!window) return { refused: "noWindow" };
      const id = randomUUID();
      const outcome = await new Promise<ConsoleUseOutcome | null>((resolve) => {
        const cancel = () => { window.send(CONSOLE_USE_CANCEL_EVENT, { id }); settle(null); };
        const settle = (value: ConsoleUseOutcome | null) => {
          if (!answers.delete(id)) return;
          clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
          resolve(value);
        };
        const timer = setTimeout(cancel, ANSWER_MS);
        answers.set(id, { window, settle });
        signal.addEventListener("abort", cancel, { once: true });
        const payload: ConsoleUseRun = { id, control: held.id, caller: request.caller, steps: request.steps };
        if (!window.send(CONSOLE_USE_RUN_EVENT, payload)) settle(null);
      });
      signal.throwIfAborted();
      if (stopped.has(request.turn)) return outcome ? { outcome } : { refused: "userStopped" };
      return outcome ? { outcome } : { refused: "noWindow" };
    } finally {
      held.running -= 1;
      held.quietSince = Date.now();
      changed();
    }
  };

  return {
    run,
    /** One event socket. Nothing is sent to it until it reports itself as a Console window. */
    attach(send: Window["send"]) {
      const window: Window = { send, report: null };
      windows.add(window);
      return {
        report(raw: unknown) {
          const parsed = windowSchema.safeParse(raw);
          if (!parsed.success) return;
          // A clock ahead of this one must not keep a window first forever.
          window.report = { ...parsed.data, usedAt: Math.min(parsed.data.usedAt, Date.now()) };
          changed();
        },
        detach() {
          windows.delete(window);
          for (const answer of [...answers.values()]) if (answer.window === window) answer.settle(null);
          changed();
        },
      };
    },
    /** False when the run is not waiting for an answer. */
    settle(id: string, raw: unknown): boolean {
      const answer = answers.get(id);
      const parsed = outcomeSchema.safeParse(raw);
      if (!answer || !parsed.success) return false;
      answer.settle(parsed.data as ConsoleUseOutcome);
      return true;
    },
    stop(id: string): boolean {
      if (control?.id !== id) return false;
      const held = control;
      stopped.add(held.turn);
      for (const [run, answer] of [...answers]) if (answer.window === held.window) answer.window.send(CONSOLE_USE_CANCEL_EVENT, { id: run });
      release(held);
      return true;
    },
    dispose() {
      disposed = true;
      for (const answer of [...answers.values()]) answer.settle(null);
      if (control) release(control);
      changed();
    },
  };
}
export type ConsoleUseControl = ReturnType<typeof createConsoleUseControl>;
