import {
  CONSOLE_USE_CANCEL_EVENT, CONSOLE_USE_END_EVENT, CONSOLE_USE_RESULT_PATH, CONSOLE_USE_RUN_EVENT, CONSOLE_USE_STOP_PATH,
  type ConsoleUseCaller, type ConsoleUseOutcome, type ConsoleUseRun, type ConsoleUseWindowReport,
} from "@fleet-console/protocol/features/console-use/shared/contract";
import { isAgentActing, notePerson } from "../../../connection/actor.js";
import type { SlotValue } from "../../../slots/index.js";
import { createAgentCursor, type CursorWords } from "./cursor.js";
import { createRunner, guardPersonOnly, type RunDeps } from "./run.js";

/** The person has the screen for this long after pressing or typing. */
const PERSON_QUIET_MS = 3_000;
const PERSON_WAIT_MS = 20_000;
const REPORT_EVERY_MS = 5_000;
/** Showing the window again takes a moment, and the steps go on either way. */
const REVEAL_MS = 3_000;
const PRESSES = ["pointerdown", "keydown", "touchstart", "paste", "drop"] as const;

export interface ConsoleUseDeps {
  readonly screen: Document;
  readonly popups: SlotValue<HTMLElement | null>;
  /** The home Core. Machines hand their callers to it, so no other connection offers this window. */
  readonly home: {
    request(path: string, init?: RequestInit): Promise<Response>;
    on(event: string, listener: (payload: unknown) => void): () => void;
    onOpen(listener: () => void): () => void;
    /** Null takes the window back. */
    offer(report: ConsoleUseWindowReport | null): boolean;
  };
  readonly reveal?: () => Promise<void>;
  /** `away`: put away or standing as a small input, and it can come back. `elsewhere`: it shows another fleet, which these agents must not touch. */
  readonly standing: { get(): "console" | "away" | "elsewhere"; subscribe(listener: () => void): () => void };
  readonly machines: (caller: ConsoleUseCaller) => ReturnType<RunDeps["machines"]>;
  readonly words: (caller: ConsoleUseCaller) => CursorWords;
}

/** Offers this Console window to the fleet's agents and does what they ask on it. Returns the release. */
export function startConsoleUse(deps: ConsoleUseDeps): () => void {
  const { screen, home } = deps;
  const view = screen.defaultView!;
  let usedAt = screen.hasFocus() ? Date.now() : 0;
  let reportedAt = 0;
  let told = "";
  let pressedAt = -Infinity;
  let caller: ConsoleUseCaller | null = null;
  let control: string | null = null;
  let running: { readonly id: string; readonly stop: AbortController } | null = null;
  let turn: Promise<void> = Promise.resolve();
  let disposed = false;

  const isShown = () => !screen.hidden && deps.standing.get() === "console";
  const report = () => {
    reportedAt = Date.now();
    told = `${deps.standing.get()} ${isShown()}`;
    home.offer(deps.standing.get() === "elsewhere" ? null : { usedAt, visible: isShown() });
  };
  const used = () => {
    usedAt = Date.now();
    if (usedAt - reportedAt > REPORT_EVERY_MS) report();
  };
  const post = (path: string, body: unknown) => home.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(() => undefined, () => undefined);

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
    deps.standing.subscribe(() => {
      if (told === `${deps.standing.get()} ${isShown()}`) return;
      if (deps.standing.get() === "elsewhere") end();
      report();
    }),
    home.onOpen(report),
    home.on(CONSOLE_USE_RUN_EVENT, (payload) => {
      const run = payload as ConsoleUseRun;
      const mine = { id: run.id, stop: new AbortController() };
      turn = turn.then(async () => {
        if (disposed) return;
        let outcome: ConsoleUseOutcome;
        running = mine;
        caller = run.caller;
        control = run.control;
        try {
          if (deps.reveal) {
            // macOS calls a minimized window visible, so this page cannot tell. The Desktop knows and leaves a window in sight alone.
            // It also limits how often it is asked. The steps go on when it refuses.
            await deps.reveal().catch(() => undefined);
            for (const until = Date.now() + REVEAL_MS; !isShown() && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
          }
          cursor.show(deps.words(run.caller));
          if (deps.standing.get() === "elsewhere") mine.stop.abort();
          outcome = mine.stop.signal.aborted ? { done: 0, error: { code: "userStopped" }, view: null } : await runner.run(run.steps, mine.stop.signal);
        } catch (error) {
          console.error("Console Use step failed", error);
          outcome = { done: 0, error: { code: "notFound" }, view: null };
        }
        if (running === mine) running = null;
        await post(CONSOLE_USE_RESULT_PATH, { id: run.id, outcome });
      });
    }),
    home.on(CONSOLE_USE_CANCEL_EVENT, (payload) => { if (running?.id === (payload as { readonly id: string }).id) running.stop.abort(); }),
    home.on(CONSOLE_USE_END_EVENT, (payload) => { if (control === (payload as { readonly control: string }).control) end(); }),
  ];
  report();

  return () => {
    disposed = true;
    end();
    for (const off of offs) off();
    for (const release of watched.values()) release();
    screen.removeEventListener("visibilitychange", report);
    view.removeEventListener("focus", used);
  };
}
