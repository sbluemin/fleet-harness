import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { AgentChatStreamEvent } from "../../features/execution/host/agent/chat-events.js";
import { captureReadImage } from "../../features/execution/host/agent/read-image.js";
import { createChatHistoryStore } from "../../features/execution/host/agent/chat-history/index.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "fleet-objective-history-"));
  roots.push(root);
  const consoleDataDir = path.join(root, "console");
  const objective = path.join(consoleDataDir, "commodore", "owner", "objectives", "commander");
  const legacyProjectsDir = path.join(root, "old-claude", "projects");
  const cwd = path.join(root, "theater");
  await fs.mkdir(objective, { recursive: true });
  await fs.mkdir(cwd);
  const store = (memberExists = () => true) => createChatHistoryStore({
    consoleDataDir, legacyProjectsDir,
    resolveObjective: (id) => id === "commander" ? { commodoreId: "owner" }
      : memberExists() ? { commodoreId: "owner", parentObjectiveId: "commander" } : null,
  });
  return { store, objective, legacyProjectsDir, cwd };
}

it("recovers a member's unfinished turn and paged tool summaries across restarts without raw CLI state", async () => {
  const { store, objective, cwd } = await fixture();
  const live = store();
  const history = live.open("member", { cwd });
  history.boundary({ reason: "open", at: 1, model: "model" });
  history.append({ kind: "dispatch", text: "inspect" }, 2);
  history.append({ kind: "turn-start" }, 3);
  const tool = { kind: "tool" as const, id: "call", name: "Read", detail: "notes.txt", raw: "private-stdout", sessionId: "private-id" };
  history.append(tool, 4);
  history.append({ kind: "tool-result", id: "call", ok: true, summary: "read", toolDetail: { sections: [{ kind: "result", text: "API_KEY=private-key" }] } }, 5);
  history.append({ kind: "queue", entries: [{ id: "unused", text: "private-queue" }] }, 6);
  history.append({ kind: "text", text: "partial report" }, 7);
  history.append({ kind: "ask", id: "stale", form: "plan", plan: "continue?" }, 8);
  await history.flush();
  const [journal] = await fs.readdir(objective);
  const file = path.join(objective, journal!);
  expect(await fs.readFile(file, "utf8")).not.toContain("private-");
  expect(await fs.readdir(cwd)).toEqual([]);
  await fs.appendFile(file, '{"event":'); // interrupted append
  const cold = store().open("member", { cwd });
  const replay: [AgentChatStreamEvent["kind"], number][] = [];
  expect(await cold.replay((event, at) => replay.push([event.kind, at]), new AbortController().signal)).toEqual({ turns: 1 });
  expect(replay).toEqual([["dispatch", 2], ["turn-start", 3], ["tool", 4], ["tool-result", 5], ["text", 7], ["ask", 8], ["ask-settled", 8]]);
  const first = await cold.page("0", 2, { transcript: true });
  expect(first.entries.map((row) => row.event)).toEqual([{ kind: "dispatch", text: "inspect" }, { kind: "tool", id: "call", name: "Read", detail: "notes.txt" }]);
  expect(first.nextCursor).toBeTruthy();
  cold.boundary({ reason: "account-switch", model: "other", at: 8 });
  cold.append({ kind: "dispatch", text: "new question" }, 9);
  cold.append({ kind: "turn-end", ok: false, failure: { error: "private-error" } }, 10);
  const more = await cold.page(first.nextCursor!, 10, { transcript: true });
  expect(more.entries.map((row) => row.event)).toEqual([
    { kind: "text", text: "partial report" }, { kind: "ask", id: "stale", form: "plan", plan: "continue?" },
    { kind: "dispatch", text: "new question" }, { kind: "turn-end", ok: false },
  ]);
  expect(await fs.readFile(file, "utf8")).not.toContain("private-");
  expect((await store().open("commander", { cwd }).page(undefined, 20)).entries).toEqual([]);
});

it("reopens only captured raster reads in their owning chat, even after the source disappears", async () => {
  const { store, cwd, objective } = await fixture();
  const source = path.join(cwd, "source.png");
  const outside = path.join(objective, "secret.png");
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aS8AAAAASUVORK5CYII=", "base64");
  await fs.writeFile(source, bytes);
  await fs.writeFile(outside, bytes);
  const image = await captureReadImage({ path: source }, [cwd]);
  expect(image?.mime).toBe("image/png");
  const history = store().open("commander", { cwd });
  const id = await history.saveImage!(image!);
  expect(id).toBeTruthy();
  history.append({ kind: "read-media", id: id! }, 1);
  await history.flush();
  await fs.unlink(source);
  await fs.symlink(outside, source);
  expect(await captureReadImage({ path: source }, [cwd])).toBeNull();
  expect(await captureReadImage({ path: outside }, [cwd])).toBeNull();
  expect(await captureReadImage({ base64: Buffer.from("<svg/>").toString("base64") }, [cwd])).toBeNull();
  const reopened = store().open("commander", { cwd });
  expect((await reopened.page(undefined, 5, { group: true })).entries[0]?.event).toMatchObject({ kind: "read-media", id });
  expect((await reopened.readImage!(id!))?.bytes).toEqual(bytes);
  expect(await reopened.readImage!("../secret.png")).toBeNull();
  expect(await store().open("other", { cwd }).readImage!(id!)).toBeNull();
  reopened.boundary({ reason: "clear", at: 2, model: "model" });
  await reopened.flush();
  expect(await reopened.readImage!(id!)).toBeNull();
});

it("projects pre-upgrade Claude history read-only, rejects unrelated files and respects clear after restart", async () => {
  const { store, legacyProjectsDir, cwd } = await fixture();
  const project = path.join(legacyProjectsDir, "-old-theater");
  await fs.mkdir(project, { recursive: true });
  const old = path.join(project, "old.jsonl");
  const injected = path.join(cwd, "unrelated.jsonl");
  const line = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: text } });
  await fs.writeFile(old, line("past"));
  await fs.writeFile(injected, line("wrong"));
  const link = path.join(project, "link.jsonl");
  await fs.link(injected, link);
  const context = { cwd, legacy: { transcriptPaths: [old, injected, link, old] } };
  const history = store().open("commander", context);
  history.append({ kind: "dispatch", text: "today" }, 1);
  const group = await history.page(undefined, 10, { group: true, tail: true });
  expect(group.entries.map((row) => row.event)).toEqual([{ kind: "dispatch", text: "past" }, { kind: "dispatch", text: "today" }]);
  history.boundary({ reason: "clear", at: 2, model: "model" });
  history.append({ kind: "text", text: "after clear" }, 3);
  await history.flush();
  const restored = store().open("commander", context);
  expect((await restored.page(undefined, 10)).entries.map((row) => row.event)).toEqual([{ kind: "text", text: "after clear" }]);
  expect(await fs.readFile(old, "utf8")).toBe(line("past"));
});

it("keeps sibling history on removal and never writes through a replaced or purged Objective directory", async () => {
  const { store, objective, cwd } = await fixture();
  let memberExists = true;
  const host = store(() => memberExists);
  const member = host.open("member", { cwd });
  const commander = host.open("commander", { cwd });
  member.append({ kind: "text", text: "member" }, 1);
  commander.append({ kind: "text", text: "commander" }, 2);
  // A failed durable save restores the record and discards the prepared cleanup.
  host.prepareRemoval("member");
  memberExists = false;
  await member.flush();
  memberExists = true;
  expect((await member.page(undefined, 1)).entries[0]?.event).toEqual({ kind: "text", text: "member" });
  member.append({ kind: "text", text: "pending" }, 3);
  const remove = host.prepareRemoval("member");
  memberExists = false;
  await remove();
  await commander.flush();
  expect((await store().open("member", { cwd }).page(undefined, 1)).entries).toEqual([]);
  memberExists = true;
  member.append({ kind: "text", text: "late" }, 4);
  const retry = host.open("member", { cwd });
  retry.append({ kind: "text", text: "retry" }, 5);
  expect((await retry.page(undefined, 10)).entries.map(({ event }) => event)).toEqual([{ kind: "text", text: "retry" }]);
  expect((await commander.page(undefined, 1)).entries[0]?.event).toEqual({ kind: "text", text: "commander" });
  await fs.rm(objective, { recursive: true });
  commander.append({ kind: "text", text: "purged" }, 4);
  await commander.flush();
  await expect(fs.stat(objective)).rejects.toMatchObject({ code: "ENOENT" });
  await fs.symlink(cwd, objective, "junction");
  commander.append({ kind: "text", text: "escaped" }, 5);
  await commander.flush();
  await expect(commander.page(undefined, 1)).rejects.toThrow("history_unsafe_directory");
  expect(await fs.readdir(cwd)).toEqual([]);
});
