import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { OwnedChildRequest } from "@fleet-console/process";
import { CLI_RUNTIMES_CHANGED_CHANNEL, type CliRuntimesSnapshotDto } from "@fleet-console/protocol/features/models/shared/cli-runtimes";
import { afterEach, expect, it, vi } from "vitest";
import { createCliRuntimeRoutes } from "./cli-runtimes.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

/** Files are resolver fixtures only. All children and release requests terminate inside this fixture. */
function fixture(platform = process.platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-cli-runtimes-"));
  const env: NodeJS.ProcessEnv = { HOME: root, USERPROFILE: root, PATH: root, PATHEXT: ".exe", AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  const paths: Record<string, string> = {};
  const writes: Array<{ status: number; payload: unknown }> = [];
  const calls: OwnedChildRequest[] = [];
  const events: unknown[] = [];
  const phases: string[] = [];
  const changed = vi.fn();
  const killGroup = vi.fn(() => true);
  const request = vi.fn(async (url: string | URL | Request) => {
    if (String(url).includes("releases.openai.com")) return new Response("", { status: 503 });
    if (String(url).includes("api.github.com")) return Response.json({ tag_name: "rust-v0.120.0" });
    if (String(url).includes("downloads.claude.ai")) return new Response("2.1.43");
    return Response.json({ version: "1.5.28" });
  });
  const versions = new Map<string, string>();
  function binary(name: string, version: string, directory = root) {
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, platform === "win32" ? name + ".exe" : name);
    fs.writeFileSync(file, "", { mode: 0o700 });
    versions.set(file, version);
    return file;
  }
  const pending: ((code?: number, text?: string) => void)[] = [];
  const access = { authorized: true, local: true };
  const routes = createCliRuntimeRoutes({
    basePath: "/api/v1", platform, arch: "x64", env, request, readUserPaths: async () => paths,
    isLocalCliRequest: () => access.local, security: { isTerminalAuthorized: () => access.authorized },
    http: {
      readJsonBody: async <T>(req: IncomingMessage) => (req as unknown as { body: T }).body,
      writeJson: (_res, status, payload) => { writes.push({ status, payload }); },
    },
    events: { publish(channel, payload) {
      events.push([channel, payload]);
      for (const row of routes.snapshot(true).runtimes) if (row.action.phase !== "idle") phases.push(row.action.phase);
    } },
    processes: { spawnOwned(command) {
      calls.push(command);
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stderr: new PassThrough(), stdin: null, exitCode: null, kill: vi.fn(), killGroup,
      });
      const finish = (code = 0, text = "") => {
        child.stderr.end(text);
        child.emit("close", code);
      };
      if (command.args.at(-1) === "--version") {
        queueMicrotask(() => {
          child.stdout.end(versions.get(command.command) ?? "unrecognized");
          finish(0, "private-output " + root);
        });
      } else if (command.command === "wsl.exe") {
        queueMicrotask(() => { child.stdout.end("Running\n"); finish(); });
      } else pending.push(finish);
      return child;
    } },
    onRuntimesChanged: changed,
  });
  cleanups.push(() => { routes.dispose(); fs.rmSync(root, { force: true, recursive: true }); });
  async function call(body?: unknown, type = "application/json", query = "") {
    const pathname = "/api/v1/models/cli-runtimes" + (body === undefined ? "" : "/action");
    const req = { method: body === undefined ? "GET" : "POST", headers: { "content-type": type }, url: pathname + query, body } as unknown as IncomingMessage;
    await routes.handler({ req, res: {} as ServerResponse, pathname });
    return writes.at(-1)!;
  }
  async function read(query = "") {
    const result = await call(undefined, undefined, query);
    expect(result.status).toBe(200);
    return result.payload as CliRuntimesSnapshotDto;
  }
  return { root, env, paths, binary, calls, request, writes, events, phases, changed, pending, access, call, read, killGroup, ...routes };
}

it("admits only an authorized local JSON action and reserves each CLI before concurrent lookup", async () => {
  const h = fixture();
  const body = { id: "codex", action: "update" };
  h.access.authorized = false;
  h.access.local = false;
  expect((await h.call()).status).toBe(401);
  expect((await h.call(body)).status).toBe(401);
  h.access.authorized = true;
  expect(await h.call(body, "text/plain")).toEqual({ status: 403, payload: { error: "local_only" } });
  h.access.local = true;
  expect((await h.call(body, "application/jsonp")).status).toBe(415);
  expect((await h.call({ ...body, command: "untrusted" })).status).toBe(400);
  expect(await h.call(body)).toEqual({ status: 409, payload: { error: "missing" } });
  expect(h.calls).toEqual([]);
  h.binary("codex", "codex-cli 0.119.0");
  await Promise.all([h.call(body), h.call(body)]);
  expect(h.writes.slice(-2).map((r) => r.status).sort()).toEqual([202, 409]);
  expect(h.writes.slice(-2)).toContainEqual({ status: 409, payload: { error: "busy" } });
  await vi.waitFor(() => expect(h.pending).toHaveLength(1));
  expect(h.calls[0]).toMatchObject({ args: ["update"], env: { CODEX_NON_INTERACTIVE: "true" } });
  h.dispose();
  expect(h.killGroup).toHaveBeenCalledWith("SIGTERM");
  h.pending[0]!(1);
});

it("reads only versions, caches release lookups and retains safe local data when refresh fails", async () => {
  const h = fixture();
  h.access.local = false;
  h.paths.claude = h.binary("custom", "2.1.40 (Claude Code)");
  h.env.CODEX_BIN = h.binary("codex", "codex-cli 0.119.0");
  const agy = h.binary("agy", "agy 1.5.28");
  const snapshot = await h.read();
  expect(snapshot.canManage).toBe(false);
  expect(snapshot.runtimes).toMatchObject([
    { id: "claude", source: "user", status: "unsupported" },
    { id: "codex", source: "env", status: "update_available", latestVersion: "0.120.0" },
    { id: "antigravity", source: "path", status: "installed" },
  ]);
  expect(h.calls.find((c) => c.command === agy)?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
  const lookups = h.request.mock.calls.length;
  await h.read();
  expect(h.request).toHaveBeenCalledTimes(lookups);
  h.request.mockRejectedValue(new Error("private-output " + h.root));
  expect((await h.read("?refresh=1")).runtimes[1]).toMatchObject({ status: "installed", installedVersion: "0.119.0", latestVersion: null });
  expect(h.calls.every((c) => c.args.join(" ") === "--version")).toBe(true);
  expect(JSON.stringify(h.writes)).not.toContain(h.root);
  expect(JSON.stringify(h.writes)).not.toContain("private-output");
});

it("does not probe a stopped WSL distribution for an agy override", async () => {
  const h = fixture("win32");
  h.env.AGY_BIN = String.raw`\\wsl.localhost\Stopped\bin\agy.exe`;
  expect((await h.read()).runtimes[2]?.status).toBe("missing");
  expect(h.calls.map((c) => c.args)).toEqual([["--list", "--quiet", "--running"]]);
});

it("publishes only invalidations and wakes the roster after verifying a fresh install and explicit agy update", async () => {
  const h = fixture();
  expect((await h.read()).runtimes[2]?.status).toBe("missing");
  const accepted = await h.call({ id: "antigravity", action: "install" });
  expect(accepted.status).toBe(202);
  expect((accepted.payload as CliRuntimesSnapshotDto).runtimes[2]?.action).toEqual({ phase: "starting", kind: "install" });
  await vi.waitFor(() => expect(h.pending).toHaveLength(1));
  expect((await h.read()).runtimes[2]?.action.phase).toBe("downloading");
  const exe = h.binary("agy", "agy 1.5.28");
  h.pending.shift()!();
  await vi.waitFor(() => expect(h.changed).toHaveBeenCalledWith("antigravity"));
  expect(h.phases).toEqual(["starting", "downloading", "installing", "verifying", "done"]);
  expect(h.snapshot(true).runtimes[2]).toMatchObject({ status: "installed", installedVersion: "1.5.28" });
  await h.call({ id: "antigravity", action: "update" });
  await vi.waitFor(() => expect(h.pending).toHaveLength(1));
  expect(h.calls.at(-1)).toMatchObject({ command: exe, args: ["update"] });
  expect(h.calls.at(-1)?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBeUndefined();
  h.pending.shift()!();
  await vi.waitFor(() => expect(h.changed).toHaveBeenCalledTimes(2));
  expect(h.events).toEqual(Array(10).fill([CLI_RUNTIMES_CHANGED_CHANNEL, {}]));
});

it("reports a fixed code for absent post-install binaries and for private child diagnostics", async () => {
  const h = fixture();
  const body = { id: "claude", action: "install" };
  await h.call(body);
  await vi.waitFor(() => expect(h.pending).toHaveLength(1));
  h.pending.shift()!();
  await vi.waitFor(() => expect(h.snapshot(true).runtimes[0]?.action.errorCode).toBe("verification_failed"));
  await h.call(body);
  await vi.waitFor(() => expect(h.pending).toHaveLength(1));
  h.pending.shift()!(1, "EACCES private-output " + h.root);
  await vi.waitFor(() => expect(h.snapshot(true).runtimes[0]?.action.errorCode).toBe("permission_denied"));
  await h.read();
  expect(JSON.stringify([h.writes, h.events])).not.toContain(h.root);
  expect(JSON.stringify(h.writes)).not.toContain("private-output");
  expect(h.changed).not.toHaveBeenCalled();
});
