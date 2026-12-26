import { isExecutionMode, type ExecutionMode } from "../features/objectives/shared/execution-mode.js";

/**
 * Console roster summary contract and unified sidebar re-exports.
 *
 * A Console's own roster summary: names, looks, order and one run word. No previews, theaters or objectives.
 * `GET` only. Loopback follows the loopback API rule; the remote listener answers a live session or a valid
 * pairing cookie alone, and answering never opens a session or moves control. Everything else is 401.
 */
export const CONSOLE_ROSTER_PATH = "/api/v1/console-roster";
export const CONSOLE_ROSTER_MAX_COMMODORES = 40;
/** In-progress commanders listed under one commodore; the rest are counted in `moreCommanders`. */
export const CONSOLE_ROSTER_MAX_COMMANDERS = 8;
/** UTF-16 units of `preview`, one line. */
export const CONSOLE_ROSTER_PREVIEW_MAX = 160;
export type ConsoleRosterRun = "working" | "waiting" | "quiet";
/** An avatar book entry: base index and identity tone. */
export interface ConsoleRosterLook { readonly base: number; readonly tone: string | null }
/** One objective in progress under a commodore, as its sidebar row shows it: title, mission progress and one run word. */
export interface ConsoleRosterCommander {
  /** The objective's id on that Console. */
  readonly id: string;
  readonly title: string;
  /** Missions done and in all; `done <= total`. */
  readonly done: number;
  readonly total: number;
  readonly run: ConsoleRosterRun;
  /** Additive: the objective's avatar book entry on that Console, so its row keeps the same face in every document. Absent or null: none yet. */
  readonly look?: ConsoleRosterLook | null;
  /** Additive: the objective's current execution mode. Absent on older Consoles. Never `voyage`: a screen from before Voyage rejects the whole summary on a mode it does not know. */
  readonly executionMode?: ExecutionMode;
  /** Additive: a Voyage. `done` and `total` count its sealed criteria. */
  readonly voyage?: true;
}
/** A section the person made in that Console's sidebar, in sidebar order. Its rows are hidden there while `collapsed`, so other documents hide them too. */
export interface ConsoleRosterSection {
  readonly id: string;
  readonly name: string;
  readonly collapsed?: true;
}
export const CONSOLE_ROSTER_MAX_SECTIONS = 100;
export interface ConsoleRosterCommodore {
  readonly id: string;
  readonly name: string;
  /** The avatar book entry of that Console (base index and identity tone); null when it has none yet. */
  readonly look: ConsoleRosterLook | null;
  readonly run: ConsoleRosterRun;
  /** Additive: the id of the `sections` entry this commodore sits in. Absent: it sits in no section. */
  readonly section?: string;
  /**
   * The three below are additive: a Console from before them sends none and its rows show the name alone.
   * `preview` is the one-line last message the commodore's own sidebar row shows, control characters removed.
   * `commanders` are the objectives in progress, in sidebar order. The route's reader rule is unchanged by them.
   */
  readonly preview?: string;
  readonly commanders?: readonly ConsoleRosterCommander[];
  readonly moreCommanders?: number;
}
export interface ConsoleRosterSummary {
  readonly v: 1;
  /** Sidebar order, at most `CONSOLE_ROSTER_MAX_COMMODORES`. */
  readonly commodores: readonly ConsoleRosterCommodore[];
  /** How many were left out by the cap. */
  readonly more: number;
  /**
   * Additive: that sidebar's own sections, so another document draws the same headers in the same order.
   * A Console without sections sends none. `unsectionedCollapsed` hides the commodores that sit in no section.
   */
  readonly sections?: readonly ConsoleRosterSection[];
  readonly unsectionedCollapsed?: true;
}

const clean = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const rosterRun = (value: unknown): value is ConsoleRosterRun => value === "working" || value === "waiting" || value === "quiet";
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 100_000;
const rosterLook = (value: unknown): value is ConsoleRosterLook => object(value) && Number.isSafeInteger(value.base) && (value.base as number) >= 0 && (value.base as number) < 10_000
  && (value.tone === null || clean(value.tone, 64));
const rosterCommander = (value: unknown): value is ConsoleRosterCommander => object(value) && clean(value.id, 128) && clean(value.title, 120)
  && count(value.done) && count(value.total) && value.done <= value.total && rosterRun(value.run)
  && (value.look === undefined || value.look === null || rosterLook(value.look))
  && (value.executionMode === undefined || isExecutionMode(value.executionMode))
  && (value.voyage === undefined || value.voyage === true);
const rosterSection = (value: unknown): value is ConsoleRosterSection => object(value) && clean(value.id, 128) && clean(value.name, 80)
  && (value.collapsed === undefined || value.collapsed === true);
const rosterCommodore = (value: unknown): value is ConsoleRosterCommodore => object(value) && clean(value.id, 128) && clean(value.name, 120)
  && (value.preview === undefined || clean(value.preview, CONSOLE_ROSTER_PREVIEW_MAX))
  && (value.commanders === undefined || (Array.isArray(value.commanders) && value.commanders.length <= CONSOLE_ROSTER_MAX_COMMANDERS && value.commanders.every(rosterCommander)))
  && (value.moreCommanders === undefined || count(value.moreCommanders))
  && (value.section === undefined || clean(value.section, 128))
  && (value.look === null || rosterLook(value.look))
  && rosterRun(value.run);
const rosterList = (value: Record<string, unknown>): boolean => Array.isArray(value.commodores) && value.commodores.length <= CONSOLE_ROSTER_MAX_COMMODORES
  && value.commodores.every(rosterCommodore) && Number.isSafeInteger(value.more) && (value.more as number) >= 0
  && (value.sections === undefined || (Array.isArray(value.sections) && value.sections.length <= CONSOLE_ROSTER_MAX_SECTIONS && value.sections.every(rosterSection)))
  && (value.unsectionedCollapsed === undefined || value.unsectionedCollapsed === true);

export function isConsoleRosterSummary(value: unknown): value is ConsoleRosterSummary {
  return object(value) && value.v === 1 && rosterList(value);
}

export {
  UNIFIED_CREATE_ALIAS_MAX,
  UNIFIED_CREATE_REASONS,
  UNIFIED_SIDEBAR_HOME,
  UNIFIED_SIDEBAR_MAX_FRAME,
  UNIFIED_SIDEBAR_MAX_ROWS,
  UNIFIED_SIDEBAR_MAX_SECTIONS,
  UNIFIED_SIDEBAR_PATH,
  isConsoleCommodoreCreateResult,
  applyUnifiedSidebarCommand,
  fitUnifiedSidebarState,
  isUnifiedSidebarLayout,
  isUnifiedSidebarState,
  projectUnifiedSidebar,
  reconcileUnifiedSidebar,
  seedUnifiedFromSnapshots,
  seedUnifiedSidebar,
  withoutUnifiedConsole,
} from "./unified-sidebar.js";
export type {
  ConsoleCommodoreCreateResult,
  UnifiedCreateReason,
  UnifiedSeedHome,
  UnifiedSeedMachine,
  UnifiedSidebarCommand,
  UnifiedSidebarLayout,
  UnifiedSidebarMachine,
  UnifiedSidebarMembership,
  UnifiedSidebarRef,
  UnifiedSidebarRow,
  UnifiedSidebarSection,
  UnifiedCommodoreLook,
  UnifiedMachineSnapshot,
  UnifiedSidebarState,
} from "./unified-sidebar.js";
