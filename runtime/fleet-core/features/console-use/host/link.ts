import { randomUUID } from "node:crypto";
import type { ConsoleUseCaller, ConsoleUseReply, ConsoleUseStep } from "@fleet-console/protocol/features/console-use/shared/contract";
import type { RunConsoleUse } from "./control.js";

/** What the fleet link carries for Console Use, between a machine's Core and the home Core. */
export type ConsoleMachineMessage =
  | { readonly op: "run"; readonly id: string; readonly turn: string; readonly key: string; readonly caller: Omit<ConsoleUseCaller, "machine">; readonly steps: readonly ConsoleUseStep[] }
  | { readonly op: "cancel"; readonly id: string }
  | { readonly op: "end"; readonly turn: string };
export type ConsoleHomeMessage = { readonly op: "done"; readonly id: string; readonly reply: ConsoleUseReply };

export interface ConsoleHome {
  join(machine: () => { readonly id: string; readonly name: string }, send: (message: ConsoleHomeMessage) => void): { receive(message: ConsoleMachineMessage): void; close(): void };
}

/** The home Core's side: a machine's callers stand in the same line as its own. */
export function createConsoleHome(run: RunConsoleUse): ConsoleHome {
  return {
    join(machine, send) {
      const turns = new Map<string, AbortController>();
      const calls = new Map<string, AbortController>();
      return {
        receive(message) {
          if (message.op === "cancel") calls.get(message.id)?.abort();
          else if (message.op === "end") {
            turns.get(message.turn)?.abort();
            turns.delete(message.turn);
          } else {
            const { id, turn, key, caller, steps } = message;
            const from = machine();
            const stop = new AbortController();
            const ends = turns.get(turn) ?? new AbortController();
            turns.set(turn, ends);
            calls.set(id, stop);
            void run({ key: `${from.id}\n${key}`, caller: { commodoreId: caller.commodoreId, name: caller.name, machine: from }, steps, turn: ends.signal, signal: stop.signal })
              .then((reply) => send({ op: "done", id, reply }), () => { /* The caller left. */ })
              .finally(() => calls.delete(id));
          }
        },
        close() {
          for (const stop of [...calls.values(), ...turns.values()]) stop.abort();
          turns.clear();
        },
      };
    },
  };
}

/**
 * A machine's side. Once a home Core has linked, its screen is the only one this Core's callers use: while the link is down
 * they are refused rather than sent to a window of this machine.
 */
export function createConsoleMachine(own: RunConsoleUse) {
  let send: ((message: ConsoleMachineMessage) => void) | null = null;
  let state: "alone" | "linked" | "lost" | "outdated" = "alone";
  const waiting = new Map<string, (reply: ConsoleUseReply) => void>();
  const turns = new WeakMap<AbortSignal, string>();

  const run: RunConsoleUse = async (request) => {
    if (state === "alone") return own(request);
    if (state === "outdated") return { refused: "updateRequired", name: "the main machine" };
    const tell = send;
    if (!tell) return { refused: "disconnected" };
    const { turn } = request;
    const signal = AbortSignal.any([turn, ...(request.signal ? [request.signal] : [])]);
    signal.throwIfAborted();
    let name = turns.get(turn);
    if (!name) {
      turns.set(turn, name = randomUUID());
      const ended = name;
      turn.addEventListener("abort", () => send?.({ op: "end", turn: ended }), { once: true });
    }
    const id = randomUUID();
    const reply = await new Promise<ConsoleUseReply>((resolve) => {
      const cancel = () => { tell({ op: "cancel", id }); settle({ refused: "disconnected" }); };
      const settle = (value: ConsoleUseReply) => {
        if (!waiting.delete(id)) return;
        signal.removeEventListener("abort", cancel);
        resolve(value);
      };
      waiting.set(id, settle);
      signal.addEventListener("abort", cancel, { once: true });
      tell({ op: "run", id, turn: name, key: request.key, caller: { commodoreId: request.caller.commodoreId, name: request.caller.name }, steps: request.steps });
    });
    signal.throwIfAborted();
    return reply;
  };

  return {
    run,
    /** Null when the home Core is from before Console Use. */
    join(tell: ((message: ConsoleMachineMessage) => void) | null) {
      send = tell;
      state = tell ? "linked" : "outdated";
      return {
        receive(message: ConsoleHomeMessage) { waiting.get(message.id)?.(message.reply); },
        close() {
          if (send !== tell) return;
          send = null;
          state = "lost";
          for (const settle of [...waiting.values()]) settle({ refused: "disconnected" });
        },
      };
    },
  };
}
export type ConsoleMachine = ReturnType<typeof createConsoleMachine>;
