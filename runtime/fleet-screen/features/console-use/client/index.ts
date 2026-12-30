import {
  CONSOLE_USE_CANCEL_EVENT, CONSOLE_USE_END_EVENT, CONSOLE_USE_RESULT_PATH, CONSOLE_USE_RUN_EVENT, CONSOLE_USE_STOP_PATH,
  type ConsoleUseCaller, type ConsoleUseOutcome, type ConsoleUseRun,
} from "@fleet-console/protocol/features/console-use/shared/contract";
import { isAgentActing, notePerson } from "../../../connection/actor.js";
import type { ServerEventStream, SlotValue } from "../../../slots/index.js";
import { createAgentCursor, type CursorWords } from "./cursor.js";
import { createRunner, guardPersonOnly, type RunDeps } from "./run.js";

/** The person has the screen for this long after pressing or typing. */
const PERSON_QUIET_MS = 3_000;
const PERSON_WAIT_MS = 20_000;
const REPORT_EVERY_MS = 5_000;
const PRESSES = ["pointerdown", "keydown", "touchstart", "paste", "drop"] as const;

export interface ConsoleUseDeps {
  readonly screen: Document;
  readonly popups: SlotValue<HTMLElement | null>;
  /** The home Core. Machines hand their callers to it, so no other connection offers this window. */
  readonly home: { events(): ServerEventStream; request(path: string, init?: RequestInit): Promise<Response> };
  readonly reveal?: () => Promise<void>;
  readonly machines: (caller: ConsoleUseCaller) => ReturnType<RunDeps["machines"]>;
  readonly words: (caller: ConsoleUseCaller) => CursorWords;
}

/** Offers this Console window to the fleet's agents and does what they ask on it. Returns the release. */
export function startConsoleUse(deps: ConsoleUseDeps): () => void {
  const { screen } = deps;
  const view = screen.defaultView!;
  const stream = deps.home.events();
  let usedAt = screen.hasFocus() ? Date.now() : 0;
  let reportedAt = 0;
  let pressedAt = -Infinity;
  let caller: ConsoleUseCaller | null = null;
  let control: string | null = null;
  let running: { readonly id: string; readonly stop: AbortController } | null = null;
  let turn: Promise<void> = Promise.resolve();
  let disposed = false;

  const report = () => {
    reportedAt = Date.now();
    stream.offerConsoleWindow?.({ usedAt, visible: !screen.hidden });
  };
  const used = () => {
    usedAt = Date.now();
    if (usedAt - reportedAt > REPORT_EVERY_MS) report();
  };
  const post = (path: string, body: unknown) => deps.home.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(() => undefined, () => undefined);

  const stop = () => {
    const held = control;
    end();
    if (held) void post(CONSOLE_USE_STOP_PATH, { control: held });
  };
  const documents = () => [...new Set([screen, deps.popups.get()?.ownerDocument ?? screen])];
  const cursor = createAgentCursor({ documents, onStop: stop });
  const end = () => {
    running?.stop.abort();
    control = null;
    cursor.hide();
  };
  const runner = createRunner({
    screen, cursor, popups: () => deps.popups.get(), machines: () => deps.machines(caller!),
    async personQuiet(signal) {
      const until = performance.now() + PERSON_WAIT_MS;
      while (!signal.aborted && performance.now() - pressedAt < PERSON_QUIET_MS) {
        if (performance.now() > until) return false;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return true;
    },
  });

  // What the browser itself fires while an agent's event is handled is trusted too. It is still the agent's.
  const pressed = (event: Event) => {
    if (!event.isTrusted || isAgentActing()) return;
    notePerson();
    pressedAt = performance.now();
    used();
  };
  const watch = (doc: Document) => {
    const target = doc.defaultView!;
    for (const type of PRESSES) target.addEventListener(type, pressed, { capture: true, passive: true });
    const release = guardPersonOnly(doc, isAgentActing);
    return () => {
      for (const type of PRESSES) target.removeEventListener(type, pressed, { capture: true });
      release();
    };
  };
  const watched = new Map<Document, () => void>();
  const follow = () => { for (const doc of documents()) if (!watched.has(doc)) watched.set(doc, watch(doc)); };
  follow();
  screen.addEventListener("visibilitychange", report);
  view.addEventListener("focus", used);

  const offs = [
    deps.popups.subscribe(follow),
    stream.state.subscribe(() => { if (stream.state.get() === "open") report(); }),
    stream.on(CONSOLE_USE_RUN_EVENT, (data) => {
      const run = JSON.parse(data) as ConsoleUseRun;
      const mine = { id: run.id, stop: new AbortController() };
      turn = turn.then(async () => {
        if (disposed) return;
        let outcome: ConsoleUseOutcome;
        running = mine;
        caller = run.caller;
        control = run.control;
        try {
          if (screen.hidden) await deps.reveal?.();
          cursor.show(deps.words(run.caller));
          outcome = await runner.run(run.steps, mine.stop.signal);
        } catch (error) {
          console.error("Console Use step failed", error);
          outcome = { done: 0, error: { code: "notFound" }, view: null };
        }
        if (running === mine) running = null;
        await post(CONSOLE_USE_RESULT_PATH, { id: run.id, outcome });
      });
    }),
    stream.on(CONSOLE_USE_CANCEL_EVENT, (data) => { if (running?.id === (JSON.parse(data) as { readonly id: string }).id) running.stop.abort(); }),
    stream.on(CONSOLE_USE_END_EVENT, (data) => { if (control === (JSON.parse(data) as { readonly control: string }).control) end(); }),
  ];
  if (stream.state.get() === "open") report();

  return () => {
    disposed = true;
    end();
    for (const off of offs) off();
    for (const release of watched.values()) release();
    screen.removeEventListener("visibilitychange", report);
    view.removeEventListener("focus", used);
    stream.close();
  };
}
