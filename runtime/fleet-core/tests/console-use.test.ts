import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTOR_HEADER, AGENT_ACTOR, CONSOLE_USE_END_EVENT, CONSOLE_USE_RUN_EVENT, type ConsoleUseRun, type ConsoleUseView } from "@fleet-console/protocol/features/console-use/shared/contract";
import { createConsoleServer } from "../core/host/bootstrap/server.js";
import type { ApiCatalogEntry } from "../core/host/transport/api-catalog.js";
import { createAdmiralFleet, createFleetServe, type AdmiralCommodorePort } from "../features/admiral/host/index.js";
import { createConsoleUseControl, type ConsoleUseRequest } from "../features/console-use/host/control.js";
import { createConsoleHome, createConsoleMachine } from "../features/console-use/host/link.js";
import { WRITE_RULES, writeRule } from "../features/console-use/host/person-only.js";
import { bindConsoleUse, describe as describeReply } from "../features/console-use/host/tool.js";

const view = (names: readonly string[], dialog: string | null = null): ConsoleUseView => ({
  callerMachine: null, chosenMachine: null, dialog, lines: names.map((name, index) => ({ id: index + 1, role: "button", name })),
});
/** A window that finishes every step at once. */
function screen(control: ReturnType<typeof createConsoleUseControl>, answer: (run: ConsoleUseRun) => boolean = () => true) {
  const events: { readonly event: string; readonly run: ConsoleUseRun }[] = [];
  const window = control.attach((event, payload) => {
    const run = payload as ConsoleUseRun;
    events.push({ event, run });
    if (event === CONSOLE_USE_RUN_EVENT && answer(run)) queueMicrotask(() => control.settle(run.id, { done: run.steps.length, view: view(["Plugins"]) }));
    return true;
  });
  window.report({ usedAt: Date.now(), visible: true });
  return { window, events, runs: () => events.filter(({ event }) => event === CONSOLE_USE_RUN_EVENT).map(({ run }) => run) };
}
const asking = (key: string, turn: AbortSignal, signal?: AbortSignal): ConsoleUseRequest => ({
  key, turn, steps: [{ click: "Plugins" }], caller: { commodoreId: key, name: key, machine: null }, ...(signal ? { signal } : {}),
});

afterEach(() => { vi.useRealTimers(); });

describe("what an agent may start from the screen", () => {
  it("lists every write route, refuses the person-only ones and leaves the person's own requests alone", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-console-use-"));
    const server = createConsoleServer({
      port: 0, version: "test", dataDir: path.join(dir, "home"),
      agentRuntime: { carrierRuntime: { jobs: { streaming: { register: () => () => undefined } } }, cleanup: async () => undefined } as never,
    });
    try {
      const origin = new URL(await server.start({ dir, lockFile: path.join(dir, "console.lock") })).origin;
      const ask = (method: string, route: string, body: unknown, agent: boolean) => fetch(`${origin}${route}`, {
        method, headers: { "Content-Type": "application/json", Origin: origin, ...(agent ? { [ACTOR_HEADER]: AGENT_ACTOR } : {}) }, body: JSON.stringify(body),
      }).then(async (response) => ({ status: response.status, error: (await response.json().catch(() => null) as { error?: unknown } | null)?.error }));
      const answer = await fetch(`${origin}/api/v1/settings/api-catalog`, { headers: { "Sec-Fetch-Site": "same-origin" } });
      const catalog = Object.values(await answer.json() as Record<string, unknown>).find(Array.isArray) as readonly ApiCatalogEntry[];
      // The Desktop process and the CLI hold a token for the others. No screen can reach them.
      const writes = catalog.filter((entry) => entry.transport === "http" && entry.method !== "GET" && entry.gate !== "lock-token" && entry.gate !== "loopback");
      expect(writes.length).toBeGreaterThan(150);
      const place = (entry: ApiCatalogEntry) => entry.path.replaceAll(/:[A-Za-z]+/gu, "x");
      expect(writes.filter((entry) => writeRule(entry.method, place(entry)) === null).map((entry) => `${entry.method} ${entry.path}`)).toEqual([]);
      const every = catalog.filter((entry) => entry.method !== "GET");
      expect(WRITE_RULES.filter((rule) => !every.some((entry) => (!rule.method || rule.method === entry.method) && rule.path.test(place(entry)))).map((rule) => rule.path.source)).toEqual([]);

      const refused = { status: 403, error: "person_only" };
      const closed = ["approvals/answer", "commodore/message", "objectives/commander/message", "objectives/criterion/approve", "objectives/consult/answer", "objectives/commander/start", "commodore/delete", "access-links", "updates/apply", "not/listed"];
      expect(await Promise.all(closed.map((route) => ask("POST", `/api/v1/${route}`, {}, true)))).toEqual(closed.map(() => refused));
      const own = await Promise.all(closed.slice(0, 7).map((route) => ask("POST", `/api/v1/${route}`, {}, false)));
      expect(own.map(({ error }) => error)).not.toContain("person_only");

      // The body decides: a plugin's or a local server's commands, a secret, and what widens the agent's own reach.
      const pluginId = "formatter@tools";
      const save = (connection: unknown) => ask("POST", "/api/v1/commodore/plugins/custom/save", { server: { name: "notes", connection } }, true);
      expect(await ask("POST", "/api/v1/commodore/plugins/global/set", { pluginId, installed: true, trusted: true }, true)).toEqual(refused);
      expect((await ask("POST", "/api/v1/commodore/plugins/global/set", { pluginId, installed: true }, true)).error).not.toBe("person_only");
      expect(await save({ type: "stdio", command: "node server.js", env: [] })).toEqual(refused);
      expect(await save({ type: "http", url: "https://example.com/mcp", token: { value: "abc" }, headers: [] })).toEqual(refused);
      expect((await save({ type: "http", url: "https://example.com/mcp", headers: [] })).status).toBe(200);
      expect(await ask("PUT", "/api/v1/settings/global", { archiveRetentionDays: 1 }, true)).toEqual(refused);
      const { experiments } = await (await fetch(`${origin}/api/v1/settings/global`, { headers: { Origin: origin } })).json() as { readonly experiments: Record<string, unknown> };
      expect((await ask("PUT", "/api/v1/settings/global", { experiments: { ...experiments, computerUse: false } }, false)).status).toBe(200);
      expect(await ask("PUT", "/api/v1/settings/global", { experiments: { ...experiments, computerUse: true } }, true)).toEqual(refused);
      expect((await ask("PUT", "/api/v1/settings/global", { theme: "dark" }, true)).error).not.toBe("person_only");
    } finally {
      await server.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("one cursor for the fleet", () => {
  it("makes callers take turns, keeps the screen for a turn and gives it up when the turn ends", async () => {
    const control = createConsoleUseControl();
    const { runs, events } = screen(control);
    const [bori, haru] = [new AbortController(), new AbortController()];
    await control.run(asking("bori", bori.signal));
    const waiting = control.run(asking("haru", haru.signal));
    await control.run(asking("bori", bori.signal));
    expect(runs().map(({ caller }) => caller.name)).toEqual(["bori", "bori"]);
    expect(new Set(runs().map(({ control: id }) => id)).size).toBe(1);
    bori.abort();
    await expect(waiting).resolves.toMatchObject({ outcome: { done: 1 } });
    expect(events.map(({ event }) => event)).toContain(CONSOLE_USE_END_EVENT);
    expect(runs().at(-1)?.caller.name).toBe("haru");
  });

  it("gives the screen to one of two callers that ask at the same moment", async () => {
    const control = createConsoleUseControl();
    const { runs } = screen(control, () => false);
    const [bori, haru] = [new AbortController(), new AbortController()];
    const both = [control.run(asking("bori", bori.signal)), control.run(asking("haru", haru.signal))].map((run) => run.catch(() => null));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runs().map(({ caller }) => caller.name)).toEqual(["bori"]);
    bori.abort();
    haru.abort();
    await Promise.all(both);
  });

  it("holds the person's stop until the turn ends", async () => {
    const control = createConsoleUseControl();
    const { runs } = screen(control, ({ steps }) => steps.length > 0);
    const turn = new AbortController();
    await control.run(asking("bori", turn.signal));
    expect(control.stop(runs()[0]!.control)).toBe(true);
    await expect(control.run(asking("bori", turn.signal))).resolves.toEqual({ refused: "userStopped" });
    await expect(control.run(asking("bori", new AbortController().signal))).resolves.toMatchObject({ outcome: { done: 1 } });
  });

  it("uses the window the person used last, never one that did not report itself, and says when there is none", async () => {
    const control = createConsoleUseControl();
    const silent = control.attach(() => { throw new Error("not a Console window"); });
    const turn = () => new AbortController().signal;
    await expect(control.run(asking("bori", turn()))).resolves.toEqual({ refused: "noWindow" });
    const older = screen(control);
    const newer = screen(control);
    older.window.report({ usedAt: Date.now() - 60_000, visible: true });
    await control.run(asking("bori", turn()));
    expect([older.runs().length, newer.runs().length]).toEqual([0, 1]);
    // It went to look at another fleet.
    newer.window.report(null);
    await control.run(asking("bori", turn()));
    expect([older.runs().length, newer.runs().length]).toEqual([1, 1]);
    silent.detach();
    newer.window.detach();
  });
});

describe("a machine's callers", () => {
  function pair() {
    const sides: Duplex[] = [];
    for (let index = 0; index < 2; index += 1) {
      const side: Duplex = new Duplex({ read() {}, write(chunk, _encoding, done) { sides[1 - index]!.push(chunk); done(); }, destroy(_error, done) { sides[1 - index]!.push(null); done(null); } });
      sides.push(side);
    }
    return sides as [Duplex, Duplex];
  }

  it.each([true, false])("work the home screen, with the Admiral on: %s, and are refused while the link is down", async (admiral) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-console-use-link-"));
    const port = { listCommodores: () => [], readCommodore: () => null } as unknown as AdmiralCommodorePort;
    const objectives = { listObjectives: () => [] } as never;
    const home = createConsoleUseControl();
    const { runs } = screen(home);
    const own = vi.fn();
    const machine = createConsoleMachine(own as never);
    const serve = createFleetServe({ dataDir: path.join(dir, "machine"), commodores: port, objectives, events: { subscribe: () => () => undefined }, consoleUse: machine });
    const routes = path.join(dir, "machine", "fleet-routes.json");
    fs.mkdirSync(path.dirname(routes), { recursive: true });
    let here: Duplex | null = null;
    const fleet = createAdmiralFleet({
      dataDir: path.join(dir, "home"), commodores: port, objectives, consoleUse: createConsoleHome(home.run),
      machines: {
        list: () => [{ id: "m1", name: "lab", kind: "ssh", state: "on" }], subscribe: (listener) => { queueMicrotask(listener); return () => undefined; },
        open: async () => {
          const [link, far] = pair();
          here = link;
          serve.handleUpgrade({ headers: { upgrade: "fleet-link" } } as never, far, Buffer.alloc(0));
          // The upgrade answer is the tunnel's to read.
          await new Promise((resolve) => link.once("data", resolve));
          return { link };
        },
      },
    });
    const watch = vi.fn(() => ({ routes: [], reads: [] }));
    if (admiral) fleet.commodores.fleet!.connect({ watch, changed: () => undefined, machinesChanged: () => undefined } as never);
    try {
      await vi.waitFor(async () => {
        const reply = await machine.run(asking("saebyeok", new AbortController().signal));
        expect(reply).toMatchObject({ outcome: { done: 1 } });
      }, { timeout: 3_000 });
      expect(runs().at(-1)?.caller).toEqual({ commodoreId: "saebyeok", name: "saebyeok", machine: { id: "m1", name: "lab" } });
      // Without the Admiral the link carries the screen only: who owns delegated work stays as it was.
      expect(fs.existsSync(routes)).toBe(false);
      expect(fleet.commodores.fleet!.isLive("m1")).toBe(admiral);
      here!.destroy();
      await vi.waitFor(async () => expect(await machine.run(asking("saebyeok", new AbortController().signal))).toEqual({ refused: "disconnected" }));
    } finally {
      fleet.dispose();
      serve.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the reply", () => {
  it("sends only what changed, hides credentials and never offers a number for a person-only control", async () => {
    const memory = { screen: null, dialog: null };
    const first = describeReply({ outcome: { done: 0, view: { ...view(["Plugins", "Models", "Settings and everything else"]), lines: [...view(["Plugins", "Models", "Settings and everything else"]).lines, { name: "Approve", personOnly: true }] } } }, { steps: 0 }, memory);
    expect(first.text).toContain("#1 button Plugins");
    expect(first.text).toContain("[human only] Approve");
    const second = describeReply({ outcome: { done: 1, view: { ...view(["Plugins", "Models", "Settings and everything else"]), lines: [...view(["Plugins", "Models", "Settings and everything else"]).lines, { name: "access_token=abcdefgh12345678" }] } } }, { steps: 1 }, memory);
    expect(second.text).toBe("Steps done=1/1 | Screen | Changes only\n+ access_token=[redacted]");
    const failed = describeReply({ outcome: { done: 1, error: { code: "ambiguous", candidates: ["#1 a", "#2 b"] }, view: null } }, { steps: 3 }, memory);
    expect(failed).toEqual({ text: "Steps done=1/3 | No screen\nStopped at step 2. Several controls match. Choose a number from #1 a, #2 b.", failed: true });
  });

  it("refuses a step with two actions before anything runs", async () => {
    const run = vi.fn();
    const group = bindConsoleUse({ run: run as never, nameOf: () => "Bori" }, { commodoreId: "c1", turn: () => new AbortController().signal });
    const reply = await group.tools[0]!.execute({ steps: [{ click: "#1", key: "Enter" }] }, { cwd: "" });
    expect(reply).toMatchObject({ isError: true });
    expect(run).not.toHaveBeenCalled();
  });
});
