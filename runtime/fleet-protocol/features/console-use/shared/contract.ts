/**
 * Console Use: an agent works the Console's own screen with a visible cursor.
 *
 * agent tool -> home Core (one caller at a time) -> one Console window -> what is really under the cursor
 *
 * A machine's Core hands its callers' requests to the home Core over the fleet link, so every caller works the same screen.
 */

/** Pushed to one window: do these steps and answer with `CONSOLE_USE_RESULT_PATH`. */
export const CONSOLE_USE_RUN_EVENT = "console-use:run";
/** Pushed to the window that is running: stop before the next step. */
export const CONSOLE_USE_CANCEL_EVENT = "console-use:cancel";
/** Pushed when the caller is done with the screen: the cursor leaves. */
export const CONSOLE_USE_END_EVENT = "console-use:end";
/** Sent by a full Console window on its home connection's event socket. Only a window that sends it is ever used. */
export const CONSOLE_USE_WINDOW_FRAME = "console-use:window";
export const CONSOLE_USE_RESULT_PATH = "/api/v1/console-use/result";
/** The person's stop button. */
export const CONSOLE_USE_STOP_PATH = "/api/v1/console-use/stop";

/**
 * Marks a request that an agent's action on the screen started. It can only take rights away: Core refuses what only the
 * person may do (`person-only.ts`) and accepts everything else as before.
 */
export const ACTOR_HEADER = "X-Fleet-Actor";
export const AGENT_ACTOR = "agent";
/** The answer to such a request. */
export const PERSON_ONLY_ERROR = "person_only";

/**
 * Whether only the person may trust the commands that a plugin or an added local MCP server runs. One switch for the screen
 * and Core, apart from the rest of the person-only rules.
 */
export const COMMAND_TRUST_IS_PERSON_ONLY = true;

export const CONSOLE_USE_KEYS = ["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
export type ConsoleUseKey = (typeof CONSOLE_USE_KEYS)[number];
export const CONSOLE_USE_MAX_STEPS = 20;

/** Targets are `#7` (a number from an earlier view) or a name on the screen. */
export type ConsoleUseStep =
  | { readonly click: string }
  | { readonly type: string; readonly into?: string }
  | { readonly key: ConsoleUseKey }
  | { readonly wait: string };

export interface ConsoleUseCaller {
  /** Null for the Admiral. */
  readonly commodoreId: string | null;
  readonly name: string;
  /** The machine the caller lives on. Null when it is the home machine. */
  readonly machine: { readonly id: string; readonly name: string } | null;
}

export interface ConsoleUseRun {
  readonly id: string;
  /** Stays the same while one caller keeps the screen. The stop button names it. */
  readonly control: string;
  readonly caller: ConsoleUseCaller;
  readonly steps: readonly ConsoleUseStep[];
}

export interface ConsoleUseWindowReport {
  /** When the person last used this window. */
  readonly usedAt: number;
  readonly visible: boolean;
}

/** One line of the view: a control when it has a role, text otherwise. */
export interface ConsoleUseLine {
  readonly id?: number;
  readonly role?: string;
  readonly name: string;
  readonly value?: string;
  readonly states?: readonly string[];
  /** The row or section that tells repeated controls apart. */
  readonly context?: string;
  /** Shown without a number: only the person may use it. */
  readonly personOnly?: true;
}

export interface ConsoleUseView {
  /** Labels as the screen shows them. Null when the fleet has one machine or the screen is not about one. */
  readonly callerMachine: string | null;
  readonly selectedMachine: string | null;
  /** The open dialog's title. Null when the whole screen is in view. */
  readonly dialog: string | null;
  readonly lines: readonly ConsoleUseLine[];
}

export const CONSOLE_USE_STEP_ERRORS = ["notFound", "ambiguous", "covered", "disabled", "humanOnly", "userStopped", "userBusy", "waitTimeout", "secret"] as const;
export type ConsoleUseStepError = (typeof CONSOLE_USE_STEP_ERRORS)[number];

export interface ConsoleUseOutcome {
  /** Steps that finished. The one after them failed (`error`) or is still going (`pending`). */
  readonly done: number;
  readonly error?: { readonly code: ConsoleUseStepError; readonly candidates?: readonly string[] };
  readonly pending?: true;
  readonly view: ConsoleUseView | null;
}

export type ConsoleUseRefusal = "userStopped" | "busy" | "noWindow" | "disconnected" | "updateRequired";
export type ConsoleUseReply =
  | { readonly outcome: ConsoleUseOutcome }
  | { readonly refused: ConsoleUseRefusal; readonly name?: string };

/** Longer than anything a window does by itself, so a window that went away does not hold the caller. */
export const CONSOLE_USE_RUN_LIMIT_MS = 120_000;
