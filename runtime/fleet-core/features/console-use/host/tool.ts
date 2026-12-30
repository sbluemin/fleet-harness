import type { ConsoleUseLine, ConsoleUseReply, ConsoleUseStep, ConsoleUseView } from "@fleet-console/protocol/features/console-use/shared/contract";
import { CONSOLE_USE_KEYS, CONSOLE_USE_MAX_STEPS } from "@fleet-console/protocol/features/console-use/shared/contract";
import { z } from "zod";
import { maskSecrets } from "../../admiral/host/reports.js";
import type { AgentToolGroup } from "../../execution/shared/agent.js";
import type { RunConsoleUse } from "./control.js";
import { CONSOLE_TOOL, ERRORS, NOTES, VIEW_LIMIT } from "./wording.js";

export const FLEET_CONSOLE_USE_MCP_SERVER = "fleet-console-use";

const text = z.string().min(1).max(4_000);
const argsSchema = z.object({
  steps: z.array(z.object({
    click: text.optional(), type: z.string().max(20_000).optional(), into: text.optional(), key: z.enum(CONSOLE_USE_KEYS).optional(), wait: text.optional(),
  }).strict()).max(CONSOLE_USE_MAX_STEPS).optional(),
  find: z.string().max(200).optional(),
}).strict();

/** Exactly one action each. Some models fill the unused fields with an empty string. */
function readSteps(rows: NonNullable<z.output<typeof argsSchema>["steps"]>): readonly ConsoleUseStep[] | null {
  const steps: ConsoleUseStep[] = [];
  for (const { click, type, into, key, wait } of rows) {
    const found: ConsoleUseStep[] = [
      ...(click !== undefined ? [{ click }] : []), ...(type !== undefined ? [{ type, ...(into !== undefined ? { into } : {}) }] : []),
      ...(key !== undefined ? [{ key }] : []), ...(wait !== undefined ? [{ wait }] : []),
    ];
    if (found.length !== 1 || (into !== undefined && type === undefined)) return null;
    steps.push(found[0]!);
  }
  return steps;
}

const context = (line: ConsoleUseLine) => line.context ? ` · ${line.context}` : "";
export function lineText(line: ConsoleUseLine): string {
  if (line.personOnly) return `[human only] ${line.name}${context(line)}`;
  if (line.role === undefined) return line.name;
  return [`#${line.id}`, line.role, line.name].filter(Boolean).join(" ")
    + (line.value ? ` = ${line.value}` : "") + (line.states ?? []).map((state) => ` [${state}]`).join("") + context(line);
}

/** What a caller last saw of one scope: the text of each numbered control, and each plain line. */
interface Seen { readonly dialog: string | null; readonly rows: ReadonlyMap<string, string> }
const rowsOf = (view: ConsoleUseView): Map<string, string> => {
  const rows = new Map<string, string>();
  for (const line of view.lines) {
    const shown = lineText(line);
    rows.set(line.id === undefined ? shown : `#${line.id}`, shown);
  }
  return rows;
};
/** Gone controls take one line, as ranges. Gone text says nothing the new lines do not. */
function gone(ids: readonly number[]): string[] {
  const ranges: [number, number][] = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && id === last[1] + 1) last[1] = id;
    else ranges.push([id, id]);
  }
  return ranges.length ? [`- ${ranges.map(([from, to]) => from === to ? `#${from}` : `#${from}-#${to}`).join(" ")}`] : [];
}
const difference = (before: Seen["rows"], rows: ReadonlyMap<string, string>): string[] => [
  ...gone([...before.keys()].filter((key) => /^#\d+$/u.test(key) && !rows.has(key)).map((key) => Number(key.slice(1)))),
  ...[...rows].flatMap(([key, shown]) => before.get(key) === shown ? [] : [`${before.has(key) ? "~" : "+"} ${shown}`]),
];

export interface Memory { screen: Seen | null; dialog: Seen | null }

/** The reply as the model reads it. `memory` holds what this caller already saw in this turn. */
export function describe(reply: ConsoleUseReply, asked: { readonly steps: number; readonly find?: string }, memory: Memory): { readonly text: string; readonly failed: boolean } {
  if ("refused" in reply) return { text: ERRORS[reply.refused].replace("{name}", reply.name ?? ""), failed: true };
  const { done, error, pending, view } = reply.outcome;
  const notes = [
    ...(error ? [NOTES.stopped(done + 1, ERRORS[error.code].replace("{candidates}", (error.candidates ?? []).join(", ")))] : []),
    ...(pending ? [NOTES.pending(done + 1)] : []),
  ];
  let mode = "";
  let body: string[] = [];
  if (view) {
    const rows = rowsOf(view);
    const slot = view.dialog === null ? "screen" : "dialog";
    const before = memory[slot];
    const changes = before && before.dialog === view.dialog ? difference(before.rows, rows) : null;
    const whole = [...rows.values()];
    const find = asked.find?.trim().toLocaleLowerCase();
    if (find) {
      mode = " | Matching lines";
      body = whole.filter((row) => row.toLocaleLowerCase().includes(find));
      if (!body.length) body = [NOTES.noMatches];
    } else {
      if (changes && changes.join("\n").length < whole.join("\n").length) {
        mode = " | Changes only";
        body = changes.length ? changes : [NOTES.unchanged];
      } else body = whole;
      memory[slot] = { dialog: view.dialog, rows };
      // The next dialog is another one, even under the same title.
      if (slot === "screen") memory.dialog = null;
    }
  }
  const head = [
    ...(view?.callerMachine ? [`Your machine=${view.callerMachine}`] : []), ...(view?.selectedMachine ? [`Selected=${view.selectedMachine}`] : []),
    ...(asked.steps ? [`Steps done=${done}/${asked.steps}`] : []), (view ? view.dialog === null ? "Screen" : `Dialog ${view.dialog}`.trim() : "No screen") + mode,
  ].join(" | ");
  const shown: string[] = [];
  let left = VIEW_LIMIT - [head, ...notes, NOTES.truncated].join("\n").length;
  for (const row of body) {
    left -= row.length + 1;
    if (left < 0) { shown.push(NOTES.truncated); break; }
    shown.push(row);
  }
  return { text: maskSecrets([head, ...notes, ...shown].join("\n")), failed: error !== undefined };
}

export interface ConsoleUseSeat {
  readonly commodoreId: string | null;
  /** Aborts when the turn ends. None outside a turn. */
  readonly turn: () => AbortSignal | undefined;
}

/** The tool for one resident session. Only the Admiral's and Commodores' sessions reach this. */
export function bindConsoleUse(deps: { readonly run: RunConsoleUse; readonly nameOf: (commodoreId: string | null) => string }, seat: ConsoleUseSeat): AgentToolGroup {
  const memories = new WeakMap<AbortSignal, Memory>();
  const say = (value: string, isError: boolean) => ({ content: [{ type: "text", text: value }], isError });
  return {
    name: FLEET_CONSOLE_USE_MCP_SERVER,
    alwaysLoad: true,
    tools: [{
      name: CONSOLE_TOOL.name, description: CONSOLE_TOOL.description, inputSchema: CONSOLE_TOOL.inputSchema,
      async execute(args, call) {
        const parsed = argsSchema.safeParse(args ?? {});
        const steps = parsed.success ? readSteps(parsed.data.steps ?? []) : null;
        if (!parsed.success || !steps) return say(ERRORS.invalidStep, true);
        const turn = seat.turn();
        if (!turn) return say(ERRORS.disconnected, true);
        const memory = memories.get(turn) ?? { screen: null, dialog: null };
        memories.set(turn, memory);
        const reply = await deps.run({
          key: seat.commodoreId ?? "admiral", caller: { commodoreId: seat.commodoreId, name: deps.nameOf(seat.commodoreId), machine: null },
          steps, turn, ...(call.signal ? { signal: call.signal } : {}),
        });
        const { text: shown, failed } = describe(reply, { steps: steps.length, ...(parsed.data.find ? { find: parsed.data.find } : {}) }, memory);
        return say(shown, failed);
      },
    }],
  };
}
