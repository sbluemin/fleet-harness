#!/usr/bin/env node
/**
 * Rewrite the `ledger` profile's Fleet journals to group-conversation scale: one long group and one short control.
 * No model call and no Console API call; it writes only the journals the ledger seed created inside an owned run.
 *
 *   node isolated-env.mjs --run-dir <run> -- node group-scale.mjs --dir <run>/console [--long-turns 500] [--short-turns 30]
 *
 * Before writing, check all Objective records and their participant journals. Each file must be a single-link
 * regular file under this wrapper's console directory at the exact location the product derives from the IDs.
 * A failed preflight leaves both groups intact.
 *
 * Run it on a slot that `seed.mjs --profile ledger` already filled, with that Console STOPPED (a live host can rewrite the same
 * files), then start the same slot again: the restored sessions replay these journals onto the group screen.
 * "Ledger Alpha" becomes the long group, "Ledger Beta" the short control. One turn = one human dispatch + one reply (two rows).
 * A turn count is split over the commander and its members, so no participant nears the product's per-participant history cap
 * (600 events, 3 per turn) and the screen carries no truncation notice. The default long group is 500 turns = 1000 rows (>= the
 * product's 100-row deferral threshold); the short control is 30 turns = 60 rows (below it).
 *
 * Every user/reply text carries a marker `GS-<ALPHA|BETA>-<role>-T<nnn>-<Q|A>`, so a screen check can name the participant and
 * the turn it expects. stdout is one JSON object, also saved as <dir>/group-scale.json: per group its root objective id, the
 * participants with turn and row counts and first/last markers, and the `expect` object that group-ready-gate.js judges.
 * An existing group-scale.json stops the run.
 */
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib.mjs";
import { randomUUID } from "node:crypto";

export const MARKER_FILE = "group-scale.json";
const GROUPS = [
  { key: "ALPHA", title: "Ledger Alpha", kind: "long", flag: "long-turns", fallback: 500 },
  { key: "BETA", title: "Ledger Beta", kind: "short", flag: "short-turns", fallback: 30 },
];
// Each turn is dispatch + reply + a turn-end: 3 history events. The product keeps 600 per participant.
const MAX_TURNS_PER_PARTICIPANT = 190;
// The long group must stay above the product's deferral threshold and the short control below it, or the pair would not contrast.
const ROW_FLOOR_LONG = 200;
const ROW_CEIL_SHORT = 90;
const BASE_AT = Date.parse("2026-01-01T00:00:00.000Z");

const fail = (message) => { console.error(`group-scale: ${message}`); process.exit(1); };

export const marker = (group, role, turn, side) => `GS-${group}-${role}-T${String(turn).padStart(3, "0")}-${side}`;

/** Split `total` turns over `parts` participants as evenly as possible; the first participants take the remainder. */
export function splitTurns(total, parts) {
  const base = Math.floor(total / parts);
  const extra = total % parts;
  return Array.from({ length: parts }, (_, index) => base + (index < extra ? 1 : 0));
}

/** Turns for one participant: the user text and the reply both start with their marker. */
export function turnsFor(group, role, count) {
  return Array.from({ length: count }, (_, index) => {
    const turn = index + 1;
    return {
      user: `${marker(group, role, turn, "Q")} synthetic question ${turn} for ${role}`,
      assistant: `${marker(group, role, turn, "A")} synthetic reply ${turn} from ${role}`,
    };
  });
}

// Mirror the display rows read by features/execution/host/agent/chat-history/index.ts.
export function journalFile(folder, id) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error("invalid participant ID");
  return path.join(folder, `chat-${id}.jsonl`);
}

export function writeJournal(file, turns, start) {
  const rows = turns.flatMap(({ user, assistant }, index) => {
    const at = start + index * 1000;
    return [
      { at, event: { kind: "dispatch", text: user, at } },
      { at: at + 100, event: { kind: "text", text: assistant } },
      { at: at + 200, event: { kind: "turn-end", ok: true, answer: assistant } },
    ];
  });
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", { flag: "wx", mode: 0o600 });
  try { renameSync(temp, file); } catch (error) { unlinkSync(temp); throw error; }
}

function checkedFile(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file) throw new Error(`not an owned regular file: ${file}`);
  return file;
}

function objectiveDirectory(consoleDir, commodoreId, objectiveId) {
  for (const id of [commodoreId, objectiveId]) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error("invalid ledger ID");
  }
  const dir = path.join(consoleDir, "commodore", commodoreId, "objectives", objectiveId);
  if (realpathSync(dir) !== dir) throw new Error("unexpected Objective directory");
  return dir;
}

/** Pure plan: what every group and participant will hold. Exported for the test. */
export function planGroups(ledger, { longTurns, shortTurns }) {
  const totals = { long: longTurns, short: shortTurns };
  return GROUPS.map((spec) => {
    const found = (ledger.objectives ?? []).find((objective) => objective.title === spec.title);
    if (!found) throw new Error(`seed-ids.json has no objective "${spec.title}"; seed the ledger profile first`);
    const people = [{ objectiveId: found.objectiveId, role: "commander", kind: "commander" }, ...found.members.map((member) => ({ objectiveId: member.id, role: member.role, kind: "member" }))];
    const total = totals[spec.kind];
    if (total < people.length) throw new Error(`--${spec.flag} needs at least ${people.length} turns (one per participant)`);
    const counts = splitTurns(total, people.length);
    return { spec, rootObjectiveId: found.objectiveId, participants: people.map((person, index) => ({ ...person, turns: counts[index] })) };
  });
}

export function validateTurns({ longTurns, shortTurns }) {
  for (const [name, value] of [["--long-turns", longTurns], ["--short-turns", shortTurns]]) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  }
  if (longTurns * 2 < ROW_FLOOR_LONG) throw new Error(`--long-turns ${longTurns} gives ${longTurns * 2} rows; the long group needs at least ${ROW_FLOOR_LONG} to contrast with the short control`);
  if (shortTurns * 2 > ROW_CEIL_SHORT) throw new Error(`--short-turns ${shortTurns} gives ${shortTurns * 2} rows; the short control must stay at or under ${ROW_CEIL_SHORT}`);
  if (Math.ceil(longTurns / 3) > MAX_TURNS_PER_PARTICIPANT) throw new Error(`--long-turns ${longTurns} puts more than ${MAX_TURNS_PER_PARTICIPANT} turns on one participant, past the product's 600-event history cap; the screen would truncate`);
}

function ownedRun(dir) {
  const { FLEET_CONSOLE_DATA_DIR, CLAUDE_CONFIG_DIR } = process.env;
  if (!FLEET_CONSOLE_DATA_DIR || !CLAUDE_CONFIG_DIR) throw new Error("run this through isolated-env.mjs");
  const resolved = realpathSync(dir);
  if (resolved !== realpathSync(FLEET_CONSOLE_DATA_DIR)) throw new Error("--dir is not the wrapper's FLEET_CONSOLE_DATA_DIR");
  const root = path.dirname(resolved);
  if (resolved !== path.join(root, "console") || realpathSync(CLAUDE_CONFIG_DIR) !== path.join(root, "claude")) throw new Error("expected a single isolated run directory");
  return resolved;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.get("dir");
  if (typeof dir !== "string") fail("--dir <console-data-dir> is required");
  let resolvedDir;
  try { resolvedDir = ownedRun(dir); } catch (error) { fail(error.message); }
  const marked = path.join(resolvedDir, MARKER_FILE);
  if (existsSync(marked)) fail(`${MARKER_FILE} already exists; take a fresh slot`);
  if (existsSync(path.join(resolvedDir, "console.lock"))) fail("console.lock exists: stop the owned Console first (a live host can rewrite these transcripts), then run this and start the slot again");
  const counts = { longTurns: Number(args.get("long-turns") ?? GROUPS[0].fallback), shortTurns: Number(args.get("short-turns") ?? GROUPS[1].fallback) };
  try { validateTurns(counts); } catch (error) { fail(error.message); }

  let ids;
  try { ids = JSON.parse(readFileSync(checkedFile(path.join(resolvedDir, "seed-ids.json")), "utf8")); } catch { fail("no seed-ids.json: run seed.mjs --profile ledger on this slot first"); }
  if (ids.profile !== "ledger") fail(`seed-ids.json is profile "${ids.profile}", not "ledger"`);
  const entry = ids.commodores?.[0];
  if (!entry) fail("seed-ids.json has no commodore");

  const groups = [];
  try {
    const groupsStaged = [];
    for (const plan of planGroups(entry, counts)) {
      const folder = objectiveDirectory(resolvedDir, entry.commodoreId, plan.rootObjectiveId);
      const doc = JSON.parse(readFileSync(checkedFile(path.join(folder, "objective.json")), "utf8"));
      if (doc.id !== plan.rootObjectiveId) throw new Error("wrong Objective record");
      // Check every participant of every group before the first write, so a refusal never leaves a half-rewritten slot.
      const staged = plan.participants.map((person) => {
        const id = person.objectiveId;
        if (person.kind === "member" && !doc.sessions?.some((row) => row.id === id)) throw new Error(`unknown member ${id}`);
        const bound = checkedFile(journalFile(folder, id));
        return { person, bound };
      });
      groupsStaged.push({ plan, staged });
    }
    for (const { plan, staged } of groupsStaged) {
      const participants = [];
      let lane = 0;
      for (const { person, bound } of staged) {
        const turns = turnsFor(plan.spec.key, person.role, person.turns);
        writeJournal(bound, turns, BASE_AT + lane * 300);
        lane += 1;
        participants.push({
          objectiveId: person.objectiveId,
          role: person.role,
          kind: person.kind,
          turns: person.turns,
          rows: person.turns * 2,
          firstMarker: marker(plan.spec.key, person.role, 1, "Q"),
          lastMarker: marker(plan.spec.key, person.role, person.turns, "A"),
          transcriptPath: bound,
        });
      }
      const rows = participants.reduce((sum, item) => sum + item.rows, 0);
      groups.push({
        title: plan.spec.title,
        kind: plan.spec.kind,
        rootObjectiveId: plan.rootObjectiveId,
        turns: participants.reduce((sum, item) => sum + item.turns, 0),
        rows,
        participants,
        // The object group-ready-gate.js judges against. Rows are a floor, never an exact count.
        expect: {
          rootObjectiveId: plan.rootObjectiveId,
          title: plan.spec.title,
          participants: participants.map(({ objectiveId, role, rows: own, firstMarker, lastMarker }) => ({ objectiveId, role, rows: own, firstMarker, lastMarker })),
        },
      });
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const out = { profile: "group-scale", unit: "one turn = one human dispatch + one reply = two rows", commodoreId: entry.commodoreId, theaters: entry.theaters, groups };
  writeFileSync(marked, `${JSON.stringify(out, null, 2)}\n`, { flag: "wx" });
  console.log(JSON.stringify(out));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url).pathname)) main();
