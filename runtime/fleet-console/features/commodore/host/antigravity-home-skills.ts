import { constants, promises as fs, type Stats } from "node:fs";
import path from "node:path";

const MAX_DIRECTORY_ENTRIES = 512;
const MAX_SKILLS = 128;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_METADATA_CHARS = 8_192;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export interface AntigravityHomeSkillsSource {
  /** Host-resolved official global path: <home>/.gemini/config/skills. No aliases or config discovery. */
  readonly skillsDirectory: string;
  /** Effective skill names and directory names already projected by Fleet for this session. */
  readonly fleetSkillNames: readonly string[];
  readonly signal?: AbortSignal;
}

type SkipReason = "outside" | "unreadable" | "metadata" | "collision" | "fleet_precedence" | "limit";
export interface AntigravityHomeSkillSkip {
  readonly name?: string;
  readonly reason: SkipReason;
}

interface HomeSkill {
  readonly directory: string;
  readonly name: string;
  /** Private sanitized copy. Never serialize this into a browser DTO. */
  readonly markdown: string;
}

export interface StagedAntigravityHomeSkills {
  /** The root to offer as a session additional directory, not its .agents/skills child. */
  readonly additionalDirectory: string | null;
  readonly names: readonly string[];
  readonly skipped: readonly AntigravityHomeSkillSkip[];
  /** Call after the runtime closes, or after a failed open. Idempotent. */
  release(): Promise<void>;
}

const validName = (name: string) => name.length <= 64 && NAME.test(name) && !WINDOWS_DEVICE.test(name);
const fold = (name: string) => name.normalize("NFKC").toLowerCase();
const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const within = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
};
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

async function officialSource(directory: string): Promise<{ gemini: string; skills: string } | null> {
  if (!path.isAbsolute(directory) || directory.includes("\0")) return null;
  const skills = path.resolve(directory);
  const config = path.dirname(skills);
  const gemini = path.dirname(config);
  if (path.basename(skills) !== "skills" || path.basename(config) !== "config" || path.basename(gemini) !== ".gemini") return null;
  // The host may resolve a platform home through an alias; none below that home may redirect.
  const home = await fs.realpath(path.dirname(gemini));
  const realGemini = path.join(home, ".gemini");
  return { gemini: realGemini, skills: path.join(realGemini, "config", "skills") };
}

async function exactDirectory(directory: string): Promise<Stats | null> {
  const stat = await fs.lstat(directory);
  return stat.isDirectory() && await fs.realpath(directory) === directory ? stat : null;
}

/**
 * Accept a small, unambiguous subset of the documented YAML metadata. Never copy a YAML
 * node verbatim: tags, aliases, duplicate keys, hooks, and unknown extension fields fail
 * closed. Markdown is text data; no supporting files are read, staged, or executed.
 */
function projectMarkdown(text: string, directory: string): HomeSkill | null {
  const header = /^---[\t ]*\r?\n([\s\S]*?)^---[\t ]*\r?$\n?/m.exec(text);
  if (!header || header.index !== 0 || header[1]!.length > MAX_METADATA_CHARS) return null;
  const lines = header[1]!.split(/\r?\n/);
  const fields = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const match = /^(name|description):[\t ]+(\S.*)$/.exec(line.trimEnd());
    if (!match || fields.has(match[1]!)) return null;
    const key = match[1]!;
    const raw = match[2]!;
    let value: unknown;
    if (key === "description" && (raw === "|" || raw === "|-" || raw === ">" || raw === ">-")) {
      const block: string[] = [];
      while (i + 1 < lines.length && /^(?: {2,}\S.*|\s*)$/.test(lines[i + 1]!)) block.push(lines[++i]!.slice(2));
      while (block.at(-1) === "") block.pop();
      value = raw.startsWith("|") ? block.join("\n") : block.join(" ");
    } else if (raw.startsWith('"')) {
      try { value = JSON.parse(raw); } catch { return null; }
    } else if (/^'(?:[^']|'')*'$/.test(raw)) {
      value = raw.slice(1, -1).replaceAll("''", "'");
    } else if (/^[\p{L}\p{N}][^\p{Cc}]*$/u.test(raw) && !/:(?:\s|$)|\s#/.test(raw)) {
      value = raw;
    }
    if (typeof value !== "string" || !value.trim() || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(value)) return null;
    fields.set(key, value);
  }
  const name = fields.get("name") ?? directory;
  const description = fields.get("description");
  if (!validName(name) || description === undefined) return null;
  // JSON quoted strings are YAML scalars. Escape the fence even in a description's value.
  const quoted = JSON.stringify(description).replaceAll("---", "\\u002d\\u002d\\u002d");
  return { directory, name, markdown: `---\nname: ${JSON.stringify(name)}\ndescription: ${quoted}\n---\n${text.slice(header[0].length)}` };
}

interface ReadSkills {
  readonly skills: readonly HomeSkill[];
  readonly skipped: readonly AntigravityHomeSkillSkip[];
}

/** Read the exact global skills directory, without looking at siblings or following links. */
export async function readAntigravityHomeSkills(source: AntigravityHomeSkillsSource): Promise<ReadSkills> {
  const { skills, skipped } = await readSource(source);
  return { skills, skipped };
}

async function readSource(source: AntigravityHomeSkillsSource): Promise<ReadSkills & { readonly sourceGemini?: string }> {
  const { signal } = source;
  signal?.throwIfAborted();
  const empty = (reason?: SkipReason) => ({ skills: [], skipped: reason ? [{ reason }] : [] });
  let layout: Awaited<ReturnType<typeof officialSource>>;
  let root: Stats | null;
  try {
    layout = await officialSource(source.skillsDirectory);
    if (!layout) return empty("outside");
    // Verify in order: do not even enumerate a redirected skills directory.
    if (!await exactDirectory(layout.gemini) || !await exactDirectory(path.dirname(layout.skills))) return empty("outside");
    root = await exactDirectory(layout.skills);
    if (!root) return empty("outside");
  } catch (error) { return empty(missing(error) ? undefined : "unreadable"); }

  const directories: string[] = [];
  const skipped: AntigravityHomeSkillSkip[] = [];
  try {
    const dir = await fs.opendir(layout.skills);
    try {
      let count = 0;
      for (let entry = await dir.read(); entry !== null; entry = await dir.read()) {
        signal?.throwIfAborted();
        if (++count > MAX_DIRECTORY_ENTRIES) return empty("limit");
        if (!validName(entry.name)) continue;
        if (entry.isDirectory()) directories.push(entry.name);
        else if (entry.isSymbolicLink()) skipped.push({ name: entry.name, reason: "outside" });
      }
    } finally { await dir.close(); }
    const checkedRoot = await exactDirectory(layout.skills);
    if (!checkedRoot || !sameFile(root, checkedRoot)) return empty("outside");
  } catch {
    signal?.throwIfAborted();
    return empty("unreadable");
  }

  const fleet = new Set(source.fleetSkillNames.map(fold));
  const used = new Set<string>();
  const skills: HomeSkill[] = [];
  let remainingRead = MAX_TOTAL_BYTES;
  let remainingCopy = MAX_TOTAL_BYTES;
  for (const directory of directories.sort()) {
    signal?.throwIfAborted();
    if (skills.length >= MAX_SKILLS) { skipped.push({ reason: "limit" }); break; }
    if (fleet.has(fold(directory))) { skipped.push({ name: directory, reason: "fleet_precedence" }); continue; }
    const skillDir = path.join(layout.skills, directory);
    const file = path.join(skillDir, "SKILL.md");
    try {
      const parent = await exactDirectory(skillDir);
      if (!parent) { skipped.push({ name: directory, reason: "outside" }); continue; }
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1) { skipped.push({ name: directory, reason: "outside" }); continue; }
      if (stat.size > MAX_FILE_BYTES || stat.size + 1 > remainingRead) { skipped.push({ name: directory, reason: "limit" }); continue; }
      const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      let markdown: string;
      try {
        // Verify the opened object before reading bytes, including parent/root identity.
        const opened = await fd.stat();
        const checkedRoot = await exactDirectory(layout.skills);
        const checkedParent = await exactDirectory(skillDir);
        if (!opened.isFile() || opened.nlink !== 1 || !sameFile(stat, opened) || !checkedRoot || !sameFile(root, checkedRoot)
          || !checkedParent || !sameFile(parent, checkedParent) || await fs.realpath(file) !== file) {
          skipped.push({ name: directory, reason: "outside" }); continue;
        }
        const bytes = Buffer.alloc(stat.size + 1);
        remainingRead -= bytes.length;
        let offset = 0;
        while (offset < bytes.length) {
          signal?.throwIfAborted();
          const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        const after = await fd.stat();
        if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
          skipped.push({ name: directory, reason: "unreadable" }); continue;
        }
        markdown = utf8.decode(bytes.subarray(0, offset));
      } finally { await fd.close(); }
      const skill = projectMarkdown(markdown, directory);
      if (!skill) { skipped.push({ name: directory, reason: "metadata" }); continue; }
      const aliases = [fold(directory), fold(skill.name)];
      if (aliases.some((name) => fleet.has(name))) { skipped.push({ name: directory, reason: "fleet_precedence" }); continue; }
      if (aliases.some((name) => used.has(name))) { skipped.push({ name: directory, reason: "collision" }); continue; }
      const copyBytes = Buffer.byteLength(skill.markdown);
      if (copyBytes > MAX_FILE_BYTES || copyBytes > remainingCopy) { skipped.push({ name: directory, reason: "limit" }); continue; }
      for (const name of aliases) used.add(name);
      remainingCopy -= copyBytes;
      skills.push(skill);
    } catch {
      signal?.throwIfAborted();
      skipped.push({ name: directory, reason: "unreadable" });
    }
  }
  signal?.throwIfAborted();
  return { skills, skipped, sourceGemini: layout.gemini };
}

/** Create an isolated overlay under an existing, host-owned private Fleet session directory. */
export async function stageAntigravityHomeSkills(source: AntigravityHomeSkillsSource, sessionRoot: string): Promise<StagedAntigravityHomeSkills> {
  const { skills, skipped, sourceGemini } = await readSource(source);
  if (!skills.length) return { additionalDirectory: null, names: [], skipped, release: async () => {} };
  if (!path.isAbsolute(sessionRoot) || sessionRoot.includes("\0")) throw new Error("antigravity_home_skills_stage_unsafe");
  const root = path.resolve(sessionRoot);
  const parent = await exactDirectory(root).catch(() => null);
  if (!sourceGemini || !parent || (process.getuid !== undefined && (parent.uid !== process.getuid() || (parent.mode & 0o077) !== 0))
    || within(sourceGemini, root) || within(root, sourceGemini)) {
    throw new Error("antigravity_home_skills_stage_unsafe");
  }
  source.signal?.throwIfAborted();
  const stage = await fs.mkdtemp(path.join(root, "antigravity-home-skills-"));
  let removing: Promise<void> | undefined;
  const release = () => removing ??= fs.rm(stage, { recursive: true, force: true }).catch((error: unknown) => {
    removing = undefined;
    throw error;
  });
  try {
    const skillRoot = path.join(stage, ".agents", "skills");
    await fs.mkdir(skillRoot, { recursive: true, mode: 0o700 });
    for (const skill of skills) {
      source.signal?.throwIfAborted();
      const destination = path.join(skillRoot, skill.directory);
      await fs.mkdir(destination, { mode: 0o700 });
      await fs.writeFile(path.join(destination, "SKILL.md"), skill.markdown, { flag: "wx", mode: 0o600 });
    }
    source.signal?.throwIfAborted();
    return { additionalDirectory: stage, names: skills.map((skill) => skill.name), skipped, release };
  } catch (error) {
    await release();
    throw error;
  }
}
