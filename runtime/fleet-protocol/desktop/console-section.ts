import { isExecutionMode, type ExecutionMode } from "../features/objectives/shared/execution-mode.js";
import type { ObjectiveRowNoteKind } from "../features/objectives/shared/board-state.js";
import { MONGLE_ACTIVITIES, type MongleActivity } from "../features/commodore/shared/avatars.js";

/**
 * Console roster summary contract and unified sidebar re-exports.
 *
 * A Console's own roster summary: names, looks, order and one run word. No previews, theaters or objectives.
 * `GET` only. Loopback follows the loopback API rule; the remote listener answers a live session or a valid
 * pairing cookie alone, and answering never opens a session or moves control. Everything else is 401.
 */
export const CONSOLE_ROSTER_PATH = "/api/v1/console-roster";
/**
 * The same summary with `boards`, for a screen that is attached to the Console. `GET` only.
 * It needs a live session like any other read: a pairing cookie alone reads only the minimized `CONSOLE_ROSTER_PATH`.
 * Older Consoles answer 404.
 */
export const CONSOLE_ROSTER_BOARDS_PATH = "/api/v1/commodore/roster";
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
/** Rows sent under one commodore in `boards`; the rest are counted in `more`. */
export const CONSOLE_ROSTER_MAX_BOARD_ROWS = 60;
/** Members at work whose faces stand beside the commander's. */
export const CONSOLE_ROSTER_MAX_ROW_MEMBERS = 3;
export type ConsoleRosterActivity = "running" | "background" | "awaiting" | "idle" | "ended";
export interface ConsoleRosterMember {
  readonly id: string;
  readonly name: string;
  readonly activity: "running" | "background" | "awaiting";
  readonly step?: MongleActivity;
  readonly look: ConsoleRosterLook | null;
}
/** The facts that Console's own sidebar draws one commander row from. Local dates and unseen marks belong to the reader. */
export interface ConsoleRosterRow {
  readonly id: string;
  readonly title: string;
  readonly done: number;
  readonly total: number;
  readonly executionMode?: ExecutionMode;
  readonly look: ConsoleRosterLook | null;
  /** The commander's public activity: its members' work is lifted into it. */
  readonly activity: ConsoleRosterActivity;
  readonly step?: MongleActivity;
  readonly glyph?: "fresh" | "review";
  /** The person has a criterion, review or follow-up to answer since this time. */
  readonly personTurnAt?: number;
  /** YYYY-MM-DD. The reader decides whether it has passed. */
  readonly due?: string;
  readonly notes?: readonly ObjectiveRowNoteKind[];
  readonly members?: readonly ConsoleRosterMember[];
}
export interface ConsoleRosterBoard {
  /** The commodore's own face, and how many questions and handed items wait for the person. */
  readonly face: "idle" | "running" | "decision" | "error";
  readonly step?: MongleActivity;
  readonly decisions: number;
  /** The commodore's reply totals. The reader compares them with its own read position. */
  readonly replies?: { readonly firstSeq: number; readonly lastSeq: number; readonly count: number };
  /** A failed turn waits for the person to retry it. */
  readonly needsRetry?: true;
  /** Why this commodore's browser waits for the person. */
  readonly handoff?: string;
  /** In sidebar order. */
  readonly rows: readonly ConsoleRosterRow[];
  readonly more?: number;
}
/** A TaskForce row of that sidebar. Member faces are the commodores' looks in the same summary. */
export interface ConsoleRosterTaskforce {
  readonly id: string;
  readonly name: string;
  readonly topic: string;
  readonly members: readonly string[];
  readonly lastSeq: number;
  readonly counts: { readonly person: number; readonly commodore: number };
  readonly judging: readonly string[];
  readonly chainPaused?: boolean;
  readonly section?: string;
  readonly preview?: string;
}
export interface ConsoleRosterSummary {
  readonly v: 1;
  /** Only from `CONSOLE_ROSTER_BOARDS_PATH`, read with `readConsoleRosterTaskforces`. */
  readonly taskforces?: readonly ConsoleRosterTaskforce[];
  /**
   * Full commander rows by commodore id, only from `CONSOLE_ROSTER_BOARDS_PATH`. It is read with `readConsoleRosterBoard`, which drops
   * what it does not know instead of rejecting the summary.
   */
  readonly boards?: Readonly<Record<string, ConsoleRosterBoard>>;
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

const NOTE_KINDS: ReadonlySet<unknown> = new Set<ObjectiveRowNoteKind>(["reviewing", "stalled", "member-failed", "member-limited", "member-rate-limited"]);
const ACTIVITIES: ReadonlySet<unknown> = new Set<ConsoleRosterActivity>(["running", "background", "awaiting", "idle", "ended"]);
const FACES: ReadonlySet<unknown> = new Set<ConsoleRosterBoard["face"]>(["idle", "running", "decision", "error"]);
const readStep = (value: unknown): { readonly step?: MongleActivity } => (MONGLE_ACTIVITIES as readonly unknown[]).includes(value) ? { step: value as MongleActivity } : {};
const readLook = (value: unknown): ConsoleRosterLook | null => rosterLook(value) ? value : null;

function readBoardMember(value: unknown): ConsoleRosterMember[] {
  if (!object(value) || !clean(value.id, 128) || !clean(value.name, 120)) return [];
  if (value.activity !== "running" && value.activity !== "background" && value.activity !== "awaiting") return [];
  return [{ id: value.id, name: value.name, activity: value.activity, look: readLook(value.look), ...readStep(value.step) }];
}

function readBoardRow(value: unknown): ConsoleRosterRow[] {
  if (!object(value) || !clean(value.id, 128) || !clean(value.title, 120) || !count(value.done) || !count(value.total)) return [];
  const notes = Array.isArray(value.notes) ? value.notes.filter((note): note is ObjectiveRowNoteKind => NOTE_KINDS.has(note)) : [];
  const members = Array.isArray(value.members) ? value.members.slice(0, CONSOLE_ROSTER_MAX_ROW_MEMBERS).flatMap(readBoardMember) : [];
  return [{
    id: value.id, title: value.title, done: Math.min(value.done, value.total), total: value.total,
    look: readLook(value.look), activity: ACTIVITIES.has(value.activity) ? value.activity as ConsoleRosterActivity : "idle", ...readStep(value.step),
    ...(isExecutionMode(value.executionMode) ? { executionMode: value.executionMode } : {}),
    ...(value.glyph === "fresh" || value.glyph === "review" ? { glyph: value.glyph } : {}),
    ...(typeof value.personTurnAt === "number" && Number.isFinite(value.personTurnAt) ? { personTurnAt: value.personTurnAt } : {}),
    ...(typeof value.due === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value.due) ? { due: value.due } : {}),
    ...(notes.length ? { notes } : {}),
    ...(members.length ? { members } : {}),
  }];
}

const sequence = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const idList = (value: unknown): readonly string[] => Array.isArray(value) ? value.filter((id): id is string => clean(id, 128)) : [];

export function readConsoleRosterTaskforces(summary: ConsoleRosterSummary | null): readonly ConsoleRosterTaskforce[] {
  const rows: unknown = summary?.taskforces;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, CONSOLE_ROSTER_MAX_COMMODORES).flatMap((value: unknown): ConsoleRosterTaskforce[] => {
    if (!object(value) || !clean(value.id, 100) || !clean(value.name, 120) || !object(value.counts)) return [];
    return [{
      id: value.id, name: value.name, topic: typeof value.topic === "string" ? value.topic : "", members: idList(value.members), judging: idList(value.judging),
      lastSeq: sequence(value.lastSeq) ? value.lastSeq : 0,
      counts: { person: sequence(value.counts.person) ? value.counts.person : 0, commodore: sequence(value.counts.commodore) ? value.counts.commodore : 0 },
      ...(value.chainPaused === true ? { chainPaused: true } : {}),
      ...(clean(value.section, 128) ? { section: value.section } : {}),
      ...(clean(value.preview, CONSOLE_ROSTER_PREVIEW_MAX) ? { preview: value.preview } : {}),
    }];
  });
}

/** One commodore's board from a summary, or null when that Console sent none (an older Console, or past its size limit). */
export function readConsoleRosterBoard(summary: ConsoleRosterSummary | null, commodoreId: string): ConsoleRosterBoard | null {
  const boards: unknown = summary?.boards;
  const value = object(boards) && Object.hasOwn(boards, commodoreId) ? boards[commodoreId] : null;
  if (!object(value) || !Array.isArray(value.rows)) return null;
  return {
    face: FACES.has(value.face) ? value.face as ConsoleRosterBoard["face"] : "idle", ...readStep(value.step),
    decisions: count(value.decisions) ? value.decisions : 0,
    ...(object(value.replies) && sequence(value.replies.firstSeq) && sequence(value.replies.lastSeq) && sequence(value.replies.count)
      ? { replies: { firstSeq: value.replies.firstSeq, lastSeq: value.replies.lastSeq, count: value.replies.count } } : {}),
    ...(value.needsRetry === true ? { needsRetry: true as const } : {}),
    ...(typeof value.handoff === "string" && value.handoff.length > 0 ? { handoff: value.handoff.slice(0, 400) } : {}),
    rows: value.rows.slice(0, CONSOLE_ROSTER_MAX_BOARD_ROWS).flatMap(readBoardRow),
    ...(count(value.more) && value.more > 0 ? { more: value.more } : {}),
  };
}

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
} from "../features/workbench/shared/fleet-sidebar.js";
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
} from "../features/workbench/shared/fleet-sidebar.js";
