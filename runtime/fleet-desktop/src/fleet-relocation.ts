import { CONSOLE_DATA_DIRECTORIES, CONSOLE_DATA_FILES, CONSOLE_FLEET_HOME_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import { RETIRED_CONSOLE_DIRECTORIES, RETIRED_FLEET_HOME_FILES } from "@fleet-console/protocol/lifecycle/console-data-retired";

/**
 * Moves one stopped Console's runtime and data to its fleet's directory, on the machine that holds them.
 *
 * What a fleet has once stays behind: the Admiral, the World, remote access and the Chrome relay. Everything else a
 * Commodore works with goes along, so something this list does not know is carried rather than lost.
 *
 * Console records name files by absolute path, so a renamed directory alone would lose objectives (their fixed `cwd`),
 * resumable conversations (each agent CLI files them under the working directory) and links to evidence. The script
 * renames each entry and then rewrites that prefix where Fleet and the agent CLIs keep it. Files a person or an
 * agent produced (`shared`, `evidence`, a Commodore's own folders) keep their bytes.
 *
 * Only records are read, so the time it takes follows them and not the size of the data. It prints `progress=<done>/<total>`
 * in bytes as it goes, then `relocated=1`.
 *
 * Usage: `node <script> <home> <from> <to> <forward|back> [runtime]`, the directories relative to the home. With `runtime`
 * the data stays where it is: the person starts anew. Both directions are
 * the same work with the ends swapped: the new prefix holds the fleet's id, so nothing else can match it on the way
 * back. Each step looks at what is there, so a run that was cut off is finished, or undone, by the next one. The
 * journal in the fleet's directory exists from before the first rename until Desktop has seen the Console run there.
 *
 * It is CommonJS text because it runs on the Node Desktop installed there, like `wsl-node-untar.ts`.
 */
export const FLEET_RELOCATION_JOURNAL = ".relocation.json";

const { agentRuntime, commodore, plugins } = CONSOLE_DATA_DIRECTORIES;
/** Names the script knows, from the one table of where a Console keeps its data. A machine may still have the old layout. */
const NAMES = JSON.stringify({
  stays: [...CONSOLE_FLEET_HOME_DIRECTORIES, ...RETIRED_FLEET_HOME_FILES],
  lock: CONSOLE_DATA_FILES.lock, settings: CONSOLE_DATA_FILES.settings,
  commodore, agents: agentRuntime, plugins: [plugins, ...RETIRED_CONSOLE_DIRECTORIES.filter(({ to }) => to === "plugins").map(({ from }) => from)],
});

export const FLEET_RELOCATION_SOURCE = String.raw`"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const names = ${NAMES};
const [home, shared, fleet, direction, only] = process.argv.slice(2);
const back = direction === "back";
const [source, target] = (back ? [fleet, shared] : [shared, fleet]).map((directory) => path.join(home, directory));
const journal = path.join(home, fleet, "${".relocation.json"}");
const temporary = ".fleet-relocation.tmp";
const stat = (file) => { try { return fs.lstatSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };
/** On WSL 1 a directory cannot be renamed while anything on the computer holds a file in it open, which soon passes. */
const rename = (from, to) => {
  for (let tries = 0; ; tries++) {
    try { fs.renameSync(from, to); return; } catch (error) {
      if (tries >= 50 || !["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
};
const fail = (message) => { process.stderr.write("relocation: " + message + "\n"); process.exit(1); };

// ── the two directories ──
const begun = stat(journal) !== null;
/** An interrupted move goes on with what it began. */
const withData = begun ? JSON.parse(fs.readFileSync(journal, "utf8")).data : only !== "runtime";
const parts = ["desktop/runtime"];
/** One of these in a fleet is enough, and the fleet's is on the computer that manages this machine. */
const stays = new Set(names.stays);
for (const root of [source, target]) for (let at = root; at !== home; at = path.dirname(at)) if (stat(at) && !stat(at).isDirectory()) fail("not a directory " + at);
if (!begun) {
  if (back) {
    // Ended before it moved anything. A Console here without a journal is settled and stays.
    if (["desktop/runtime", "console"].some((part) => stat(path.join(source, part)))) fail("nothing to undo");
    process.stdout.write("relocated=1\n");
    process.exit(0);
  }
  for (const part of withData ? [...parts, "console"] : parts) if (stat(path.join(target, part))) fail("the fleet directory already holds " + part);
}
for (const part of [...parts, "console"]) for (const root of [source, target]) if (stat(path.join(root, part)) && !stat(path.join(root, part)).isDirectory()) fail("not a directory " + part);
if (!begun) {
  fs.mkdirSync(path.join(home, fleet), { recursive: true, mode: 0o700 });
  const file = fs.openSync(journal, "wx", 0o600);
  fs.writeSync(file, JSON.stringify({ v: 1, from: shared, data: withData, at: Date.now() }) + "\n");
  fs.fsyncSync(file);
  fs.closeSync(file);
}
if (withData && stat(path.join(source, "console"))) {
  fs.mkdirSync(path.join(target, "console"), { recursive: true, mode: 0o700 });
  // The lock is of a Console that ended.
  for (const name of fs.readdirSync(path.join(source, "console"))) if (!stays.has(name) && name !== names.lock) parts.push("console/" + name);
}
for (const part of parts) {
  const from = path.join(source, part);
  const to = path.join(target, part);
  if (!stat(from)) continue;
  if (stat(to)) {
    // Moved before an earlier run was cut off; what stands in the shared directory now is someone's new Console.
    if (!back) continue;
    fail("both directories hold " + part);
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  rename(from, to);
}
if (!back && withData && stat(path.join(source, "console")) && fs.readdirSync(path.join(source, "console")).every((name) => name === names.lock)) fs.rmSync(path.join(source, "console"), { recursive: true });

if (back && stat(path.join(source, "console"))) {
  // What the Console that did not stay up made for itself. Kept, out of the way of the next try.
  const rest = fs.readdirSync(path.join(source, "console")).length > 0;
  if (!rest) fs.rmdirSync(path.join(source, "console"));
  else rename(path.join(source, "console"), path.join(source, "console.undone-" + Date.now()));
}
if (!withData) {
  if (back) for (const file of [journal + temporary, journal]) fs.rmSync(file, { force: true });
  process.stdout.write("relocated=1\n");
  process.exit(0);
}

// ── what names them ──
/** How Claude Code names a project's directory after its path. Longer names end in a hash of the path. */
const encode = (value) => value.replace(/[^a-zA-Z0-9]/g, "-");
const projectKey = (value) => {
  const encoded = encode(value);
  if (encoded.length <= 200) return encoded;
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (Math.imul(hash, 31) + value.charCodeAt(i)) | 0;
  return encoded.slice(0, 200) + "-" + Math.abs(hash).toString(36);
};
const data = path.join(target, "console");
const moved = ["desktop/runtime", "console"].map((part) => [path.join(source, part), path.join(target, part)]);
const word = (byte) => byte !== undefined && (byte === 45 || byte === 46 || byte === 95 || (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122));
const alphanumeric = (byte) => word(byte) && byte !== 45 && byte !== 46 && byte !== 95;
const rules = moved.map(([from, to]) => ({ from: Buffer.from(from), to: Buffer.from(to), ends: (byte) => !word(byte) }));
rules.push({ from: Buffer.from(encode(moved[1][0])), to: Buffer.from(encode(moved[1][1])), ends: (byte) => !alphanumeric(byte) });
/** Ids Fleet derives from a working directory: a workspace's full digest and a Theater's first 12 digits. */
const learned = new Set();
const learn = (cwd) => {
  if (typeof cwd !== "string" || learned.has(cwd) || (cwd !== moved[1][0] && !cwd.startsWith(moved[1][0] + "/"))) return;
  learned.add(cwd);
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const [from, to] = [digest(cwd), digest(moved[1][1] + cwd.slice(moved[1][0].length))];
  for (const length of [64, 12]) rules.push({ from: Buffer.from(from.slice(0, length)), to: Buffer.from(to.slice(0, length)), ends: (byte) => !alphanumeric(byte) });
};
const replaceBy = (known) => (bytes) => {
  for (const rule of known) {
    let at = bytes.indexOf(rule.from);
    if (at < 0) continue;
    const pieces = [];
    let kept = 0;
    for (; at >= 0; at = bytes.indexOf(rule.from, at + rule.from.length)) {
      if (!rule.ends(bytes[at + rule.from.length])) continue;
      pieces.push(bytes.subarray(kept, at), rule.to);
      kept = at + rule.from.length;
    }
    if (pieces.length) bytes = Buffer.concat([...pieces, bytes.subarray(kept)]);
  }
  return bytes;
};
/** Fleet's own records also hold the derived ids. An agent CLI's hold paths alone. */
const replace = replaceBy(rules);
const replacePaths = replaceBy(rules.slice());
const replaceText = (value) => replace(Buffer.from(value)).toString("utf8");
/** A model signs its thinking, so a changed word would make the provider refuse the conversation. */
const replaceSigned = (value) => {
  if (typeof value === "string") return replacePaths(Buffer.from(value)).toString("utf8");
  if (Array.isArray(value)) return value.map(replaceSigned);
  if (value === null || typeof value !== "object" || value.type === "thinking" || value.type === "redacted_thinking") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replaceSigned(entry)]));
};
const replaceLines = (bytes) => {
  const whole = replacePaths(bytes);
  if (whole === bytes || !bytes.includes("thinking\"")) return whole;
  const lines = [];
  for (let start = 0; start < bytes.length;) {
    const found = bytes.indexOf(10, start);
    const end = found < 0 ? bytes.length : found;
    const line = bytes.subarray(start, end);
    let next = replacePaths(line);
    if (next !== line && line.includes("thinking\"")) {
      try { next = Buffer.from(JSON.stringify(replaceSigned(JSON.parse(line.toString("utf8"))))); } catch { next = line; }
    }
    lines.push(next);
    if (found >= 0) lines.push(bytes.subarray(end, end + 1));
    start = end + 1;
  }
  return Buffer.concat(lines);
};

// ── how far it is ──
let done = 0;
let total = 0;
let told = 0;
const advance = (bytes, now = Date.now()) => {
  done += bytes;
  if (now - told < 250) return;
  told = now;
  process.stdout.write("progress=" + Math.min(done, total) + "/" + total + "\n");
};

const chunk = 32 * 1024 * 1024;
const writeAll = (file, bytes) => { for (let at = 0; at < bytes.length;) at += fs.writeSync(file, bytes, at); };
/** Changes a file through a copy that replaces it whole, a block of lines at a time. One with nothing to change is only read. */
const rewrite = (file, change) => {
  const info = fs.lstatSync(file);
  if (!info.isFile()) return;
  const staged = file + temporary;
  const input = fs.openSync(file, "r");
  let output = null;
  try {
    let carried = Buffer.alloc(0);
    let written = 0;
    for (;;) {
      const space = Buffer.allocUnsafe(Math.min(chunk, Math.max(1, info.size + 1)));
      const count = fs.readSync(input, space, 0, space.length, null);
      const held = carried.length ? Buffer.concat([carried, space.subarray(0, count)]) : space.subarray(0, count);
      const end = count === 0 ? held.length : held.lastIndexOf(10) + 1;
      const block = held.subarray(0, end);
      carried = held.subarray(end);
      if (block.length) {
        const next = change(block);
        if (output === null && next !== block && !next.equals(block)) {
          fs.rmSync(staged, { force: true });
          output = fs.openSync(staged, "wx", info.mode & 0o777);
          for (let at = 0; at < written;) {
            const copied = fs.readSync(input, space, 0, Math.min(space.length, written - at), at);
            if (copied === 0) throw new Error("changed while moving " + file);
            writeAll(output, Buffer.from(space.subarray(0, copied)));
            at += copied;
          }
        }
        if (output !== null) writeAll(output, next);
        written += block.length;
      }
      advance(count);
      if (count === 0) break;
    }
    if (output !== null) fs.futimesSync(output, info.atime, info.mtime);
  } finally {
    fs.closeSync(input);
    if (output !== null) fs.closeSync(output);
  }
  if (output !== null) rename(staged, file);
};
/** What a directory holds, without what a run that was cut off left half written. */
const entries = (directory) => { try { return fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => !entry.name.endsWith(temporary) || fs.rmSync(path.join(directory, entry.name), { force: true })); } catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return []; throw error; } };
const text = /\.(?:json|jsonl|toml)$/;
function* walk(directory, skip, matches) {
  for (const entry of entries(directory)) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) { if (!skip(entry.name, directory)) yield* walk(file, skip, matches); }
    else if (entry.isFile() && matches(entry.name)) yield file;
  }
}

const commodores = entries(path.join(data, names.commodore)).filter((entry) => entry.isDirectory()).map((entry) => path.join(data, names.commodore, entry.name));
const agents = path.join(data, names.agents);
const objectiveSkip = (name) => name === "shared" || name === "evidence" || name.endsWith(".images");
const records = [];
/** Remote access answered under an identity that stays behind, so it does not open again by itself under a new one. */
const settings = path.join(data, names.settings);
if (stat(settings)) {
  const text = fs.readFileSync(settings, "utf8");
  const switched = (from, to) => text.replace(new RegExp('("remoteAccess"\\s*:\\s*\\{[^{}]*?"enabled"\\s*:\\s*)' + from), "$1" + to);
  const next = back ? (JSON.parse(fs.readFileSync(journal, "utf8")).remote ? switched("false", "true") : text) : switched("true", "false");
  if (next !== text) {
    if (!back) {
      fs.writeFileSync(journal + temporary, JSON.stringify({ ...JSON.parse(fs.readFileSync(journal, "utf8")), remote: true }) + "\n", { mode: 0o600 });
      rename(journal + temporary, journal);
    }
    fs.writeFileSync(settings + temporary, next, { mode: 0o600 });
    rename(settings + temporary, settings);
  }
}
for (const directory of commodores) {
  const old = path.join(moved[1][0], path.relative(data, directory));
  learn(old);
  learn(path.join(old, "objectives"));
  for (const entry of entries(directory)) if (entry.isFile() && text.test(entry.name)) records.push(path.join(directory, entry.name));
  records.push(...walk(path.join(directory, "objectives"), objectiveSkip, (name) => text.test(name)));
}
/**
 * The conversations an agent CLI may still be asked to continue: Fleet does that within hours, and later starts a new one
 * from its own record. The other transcripts stay as they are, however many there are.
 */
const resumable = new Set();
const recent = JSON.parse(fs.readFileSync(journal, "utf8")).at - 24 * 60 * 60_000;
const visit = (value) => {
  if (Array.isArray(value)) value.forEach(visit);
  else if (value !== null && typeof value === "object") for (const [key, entry] of Object.entries(value)) { if (key === "cwd") learn(entry); else visit(entry); }
};
for (const file of [...records, ...walk(path.join(agents, "chat-sessions"), () => true, (name) => name.endsWith(".json"))]) {
  if (file.endsWith(".json")) try {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    visit(record);
    if (path.dirname(file) === path.join(agents, "chat-sessions") && typeof record.current?.sessionId === "string" && record.current.lastActiveAt >= recent) resumable.add(record.current.sessionId);
  } catch { /* Not a record that names a working directory. */ }
}

const databases = [];
const jobs = records.map((file) => [file, replace]);
for (const entry of entries(data)) {
  const file = path.join(data, entry.name);
  if (entry.isFile() && text.test(entry.name)) jobs.push([file, replace]);
  else if (entry.isDirectory() && ![names.agents, names.commodore, ...names.plugins].includes(entry.name)) for (const inner of walk(file, objectiveSkip, (name) => text.test(name))) jobs.push([inner, replace]);
}
// What all Commodores share sits beside their own directories.
for (const entry of entries(path.join(data, names.commodore))) if (entry.isFile() && text.test(entry.name)) jobs.push([path.join(data, names.commodore, entry.name), replace]);
for (const directory of names.plugins) for (const file of walk(path.join(data, directory), (name) => name === "node_modules" || name === "cache", (name) => name.endsWith(".json"))) jobs.push([file, replace]);
// The agent CLIs' own homes: settings, indexes and live transcripts, without caches or what a tool printed.
const agentSkip = (name, directory) => ["cache", "backups", "shell-snapshots", "shell_snapshots", "tool-results", "file-history", "brain", "conversations", "skills", "node_modules", "tmp", "log", "logs"].includes(name) || path.basename(directory) === "plugins";
for (const file of walk(agents, agentSkip, (name) => text.test(name) || /^(?:state_\d+\.sqlite|conversation_summaries\.db)$/.test(name))) {
  if (file.endsWith(".jsonl")) { if ([...resumable].some((id) => file.includes(id))) jobs.push([file, replaceLines]); }
  else if (text.test(file)) jobs.push([file, replacePaths]);
  else databases.push(file);
}
total = [...jobs.map(([file]) => file), ...databases].reduce((sum, file) => sum + fs.lstatSync(file).size, 0);
advance(0);

for (const [file, change] of jobs) rewrite(file, change);
for (const directory of commodores) for (const entry of entries(directory)) {
  const name = replaceText(entry.name);
  if (entry.isFile() && name !== entry.name) rename(path.join(directory, entry.name), path.join(directory, name));
}
for (const file of databases) {
  const size = fs.lstatSync(file).size;
  const { DatabaseSync } = require("node:sqlite");
  const database = new DatabaseSync(file);
  try {
    const name = (value) => '"' + value.replaceAll('"', '""') + '"';
    const tables = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    const virtual = tables.filter((table) => /^CREATE VIRTUAL/i.test(table.sql)).map((table) => table.name);
    database.exec("BEGIN IMMEDIATE");
    for (const table of tables) {
      if (virtual.some((owner) => table.name === owner || table.name.startsWith(owner + "_"))) continue;
      const columns = database.prepare("PRAGMA table_info(" + name(table.name) + ")").all().filter((column) => /TEXT|CHAR/i.test(column.type)).map((column) => name(column.name));
      for (const column of columns) for (const [from, to] of moved) {
        database.prepare("UPDATE " + name(table.name) + " SET " + column + " = replace(" + column + ", ?, ?) WHERE instr(" + column + ", ?) > 0").run(from + "/", to + "/", from + "/");
      }
    }
    database.exec("COMMIT");
  } finally { database.close(); }
  advance(size);
}
advance(0, Infinity);

/** Claude Code looks a conversation up in the directory named after its working directory. */
for (const account of [...entries(path.join(agents, "claude", "accounts")).map((entry) => path.join(agents, "claude", "accounts", entry.name)), path.join(agents, "claude", "api-key")]) {
  const projects = path.join(account, "projects");
  const known = new Map([...learned].map((cwd) => [projectKey(cwd), projectKey(moved[1][1] + cwd.slice(moved[1][0].length))]));
  for (const entry of entries(projects)) {
    const name = known.get(entry.name) ?? replaceText(entry.name);
    if (!entry.isDirectory() || name === entry.name) continue;
    const to = path.join(projects, name);
    if (!stat(to)) { rename(path.join(projects, entry.name), to); continue; }
    for (const inner of entries(path.join(projects, entry.name))) if (!stat(path.join(to, inner.name))) rename(path.join(projects, entry.name, inner.name), path.join(to, inner.name));
  }
}
// What the walk above did not reach was not cut off in the middle; the journal goes last.
if (back) for (const file of [journal + temporary, journal]) fs.rmSync(file, { force: true });
process.stdout.write("relocated=1\n");
process.exit(0);
`;
