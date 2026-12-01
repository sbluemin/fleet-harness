import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readAntigravityHomeSkills, stageAntigravityHomeSkills } from "./antigravity-home-skills.js";

const roots: string[] = [];
const text = (description = "A documented description") => `---\ndescription: ${description}\n---\nUse this skill for the intended task.\n`;

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const fixtureRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "fleet-agy-home-skills-")));
  roots.push(fixtureRoot);
  const home = path.join(fixtureRoot, "synthetic-home");
  const skillsDirectory = path.join(home, ".gemini", "config", "skills");
  const sessionRoot = path.join(fixtureRoot, "session");
  await fs.mkdir(skillsDirectory, { recursive: true });
  await fs.mkdir(sessionRoot, { mode: 0o700 });
  const put = async (name: string, markdown = text()) => {
    const directory = path.join(skillsDirectory, name);
    await fs.mkdir(directory);
    const file = path.join(directory, "SKILL.md");
    await fs.writeFile(file, markdown);
    return file;
  };
  return { fixtureRoot, home, skillsDirectory, sessionRoot, put };
}

it("projects only documented Markdown metadata into a private, disposable additional directory", async () => {
  const { home, skillsDirectory, sessionRoot, put } = await fixture();
  const markdown = "﻿---\r\nname: deployed-name\r\ndescription: |-\r\n  Guide for a workflow.\r\n  Keep the original body.\r\n---\r\n# Body\r\n";
  const original = await put("kept", markdown);
  const before = await fs.stat(original);
  await put("by-directory");
  await put("fleet-claimed", "---\nname: fleet-identity\ndescription: Conflicting skill\n---\n");
  await put("z-duplicate", "---\nname: deployed-name\ndescription: Conflicting skill\n---\n");
  const config = path.dirname(skillsDirectory);
  const writeOutside = [
    path.join(config, "settings.json"), path.join(config, "mcp.json"), path.join(config, "credentials.json"),
    path.join(path.dirname(original), "run.sh"), path.join(path.dirname(original), "hooks.json"),
    path.join(path.dirname(original), "mcp.json"), path.join(path.dirname(original), "private-token"),
  ];
  await Promise.all(writeOutside.map((file) => fs.writeFile(file, "not copied")));
  const legacy = path.join(home, ".gemini", "skills", "legacy-skill");
  await fs.mkdir(legacy, { recursive: true });
  await fs.writeFile(path.join(legacy, "SKILL.md"), text());
  const filesOpened = vi.spyOn(fs, "open");
  const stage = await stageAntigravityHomeSkills({ skillsDirectory, fleetSkillNames: ["Fleet-Identity"] }, sessionRoot);
  const additional = stage.additionalDirectory!;
  expect(stage.names).toEqual(["by-directory", "deployed-name"]);
  expect(stage.skipped).toEqual([{ name: "fleet-claimed", reason: "fleet_precedence" }, { name: "z-duplicate", reason: "collision" }]);
  expect(filesOpened.mock.calls.map(([file]) => String(file))).toEqual([
    "by-directory", "fleet-claimed", "kept", "z-duplicate",
  ].map((name) => path.join(skillsDirectory, name, "SKILL.md")));
  expect(path.dirname(additional)).toBe(sessionRoot);
  expect(await fs.readdir(additional)).toEqual([".agents"]);
  expect(await fs.readdir(path.join(additional, ".agents"))).toEqual(["skills"]);
  const directory = path.join(additional, ".agents", "skills", "kept");
  expect(await fs.readdir(directory)).toEqual(["SKILL.md"]);
  const staged = path.join(directory, "SKILL.md");
  const stat = await fs.lstat(staged);
  expect(stat.isFile()).toBe(true);
  expect(stat.ino).not.toBe(before.ino);
  expect(stat.nlink).toBe(1);
  if (process.platform !== "win32") {
    expect((await fs.stat(additional)).mode & 0o077).toBe(0);
    expect(stat.mode & 0o077).toBe(0);
  }
  expect(await fs.readFile(staged, "utf8")).toBe('---\nname: "deployed-name"\ndescription: "Guide for a workflow.\\nKeep the original body."\n---\n# Body\r\n');
  expect(await fs.readFile(original, "utf8")).toBe(markdown);
  expect((await fs.stat(original)).mtimeMs).toBe(before.mtimeMs);
  await Promise.all([stage.release(), stage.release()]);
  expect(await fs.readdir(sessionRoot)).toEqual([]);
});

it.skipIf(process.platform === "win32")("refuses linked roots and entries, special files, and ambiguous or executable metadata", async () => {
  const { fixtureRoot, home, skillsDirectory, put } = await fixture();
  const outside = path.join(fixtureRoot, "outside");
  await fs.mkdir(outside);
  const outsideFile = path.join(outside, "SKILL.md");
  await fs.writeFile(outsideFile, text());
  await fs.symlink(outside, path.join(skillsDirectory, "outside-directory"), "dir");
  await fs.mkdir(path.join(skillsDirectory, "outside-file"));
  await fs.symlink(outsideFile, path.join(skillsDirectory, "outside-file", "SKILL.md"));
  await fs.mkdir(path.join(skillsDirectory, "hard-link"));
  await fs.link(outsideFile, path.join(skillsDirectory, "hard-link", "SKILL.md"));
  const fifo = path.join(skillsDirectory, "fifo");
  await fs.mkdir(fifo);
  execFileSync("mkfifo", [path.join(fifo, "SKILL.md")]);
  await put("hook-block", "---\ndescription: okay\nhooks:\n  Stop: []\n---\n");
  await put("hook-escaped", '---\ndescription: okay\n"h\\u006foks": {}\n---\n');
  await put("hook-alias", "---\ndescription: &run task\n? *run\n: something\n---\n");
  await put("extension", "---\ndescription: okay\nallowed-tools: shell\n---\n");
  await put("broken", "---\ndescription: no ending delimiter\n# skipped\n");
  await put("large", "a".repeat(128 * 1024 + 1));
  await put("safe");
  const opened = vi.spyOn(fs, "open");
  const result = await readAntigravityHomeSkills({ skillsDirectory, fleetSkillNames: [] });
  expect(result.skills.map((skill) => skill.name)).toEqual(["safe"]);
  expect(result.skipped).toEqual(expect.arrayContaining([
    ...["outside-directory", "outside-file", "hard-link", "fifo"].map((name) => ({ name, reason: "outside" })),
    ...["hook-block", "hook-escaped", "hook-alias", "extension", "broken"].map((name) => ({ name, reason: "metadata" })),
    { name: "large", reason: "limit" },
  ]));
  expect(opened.mock.calls.every(([file]) => !/outside|hard-link|fifo|large/.test(String(file)))).toBe(true);
  const otherHome = path.join(fixtureRoot, "redirected-home");
  await fs.mkdir(otherHome);
  await fs.symlink(path.join(home, ".gemini"), path.join(otherHome, ".gemini"), "dir");
  const rejected = await readAntigravityHomeSkills({ skillsDirectory: path.join(otherHome, ".gemini", "config", "skills"), fleetSkillNames: [] });
  expect(rejected).toEqual({ skills: [], skipped: [{ reason: "outside" }] });
});

it("never stages in a source tree and removes a partial stage after cancellation", async () => {
  const { skillsDirectory, sessionRoot, put } = await fixture();
  const original = await put("first");
  await put("second");
  await fs.chmod(skillsDirectory, 0o700);
  const source = { skillsDirectory, fleetSkillNames: [] };
  await expect(stageAntigravityHomeSkills(source, skillsDirectory)).rejects.toThrow("antigravity_home_skills_stage_unsafe");
  const controller = new AbortController();
  const write = fs.writeFile.bind(fs);
  const staged = vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
    await write(...args);
    controller.abort();
  });
  await expect(stageAntigravityHomeSkills({ ...source, signal: controller.signal }, sessionRoot)).rejects.toMatchObject({ name: "AbortError" });
  expect(staged).toHaveBeenCalledTimes(1);
  expect(await fs.readdir(sessionRoot)).toEqual([]);
  expect(await fs.readdir(skillsDirectory)).toEqual(["first", "second"]);
  expect(await fs.readFile(original, "utf8")).toBe(text());
});
