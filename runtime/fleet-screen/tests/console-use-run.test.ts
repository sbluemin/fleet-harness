// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRunner, guardPersonOnly } from "../features/console-use/client/run.js";
import { isAgentActing } from "../connection/actor.js";
import { startConsoleUse } from "../features/console-use/client/index.js";
import { CONSOLE_USE_RESULT_PATH, CONSOLE_USE_RUN_EVENT } from "@fleet-console/protocol/features/console-use/shared/contract";

/** jsdom has no layout: every element is a 10x10 box in reading order, and a point hits the box it falls in. */
function layOut() {
  const boxes = () => [...document.querySelectorAll("button,input,textarea,[data-cover]")];
  Element.prototype.getBoundingClientRect = function (this: Element) { const at = boxes().indexOf(this) * 20; return { left: 0, top: at, width: 10, height: 10, right: 10, bottom: at + 10, x: 0, y: at, toJSON() {} } as DOMRect; };
  document.elementFromPoint = (_x: number, y: number) => document.querySelector("[data-cover]") ?? boxes()[Math.floor(y / 20)] ?? null;
}
const cursor = { show() {}, moveTo: vi.fn(async () => undefined), press() {}, hide() {} };
const runner = (quiet = true) => createRunner({ screen: document, popups: () => null, cursor, personQuiet: async () => quiet, machines: () => ({ callerMachine: null, chosenMachine: null }) });
const go = (steps: Parameters<ReturnType<typeof createRunner>["run"]>[0], quiet = true) => runner(quiet).run(steps, new AbortController().signal);

let release: () => void;
beforeEach(() => { cursor.moveTo.mockClear(); layOut(); release = guardPersonOnly(document, isAgentActing); });
afterEach(() => { release(); document.body.innerHTML = ""; });

it("moves the cursor to a control, presses it and reports the screen", async () => {
  document.body.innerHTML = `<h1>Plugins</h1><button>Add marketplace</button><input aria-label="Address">`;
  const pressed = vi.fn();
  document.querySelector("button")!.addEventListener("click", pressed);
  const outcome = await go([{ click: "add marketplace" }, { type: "acme/tools", into: "Address" }]);
  expect(pressed).toHaveBeenCalledTimes(1);
  expect(cursor.moveTo).toHaveBeenCalled();
  expect(document.querySelector("input")!.value).toBe("acme/tools");
  expect(outcome).toMatchObject({ done: 2, view: { dialog: null } });
  expect(outcome.view!.lines).toContainEqual(expect.objectContaining({ role: "textbox", name: "Address", value: "acme/tools" }));
});

it("never presses or fills what belongs to the person, and never reads a secret back", async () => {
  document.body.innerHTML = `
    <section data-person-only=""><button id="approve">Approve</button><form><input aria-label="Reply"><button>Send</button></form></section>
    <input type="password" aria-label="API key" value="sk-secret">`;
  const events = vi.fn();
  for (const type of ["click", "submit", "input", "keydown"]) document.querySelector("section")!.addEventListener(type, (event) => { event.preventDefault(); events(type); });
  expect(await go([{ click: "Approve" }])).toMatchObject({ done: 0, error: { code: "humanOnly" } });
  expect(await go([{ type: "yes", into: "Reply" }])).toMatchObject({ error: { code: "humanOnly" } });
  document.querySelector<HTMLInputElement>("[aria-label=Reply]")!.focus();
  expect(await go([{ key: "Enter" }])).toMatchObject({ error: { code: "humanOnly" } });
  const secret = await go([{ type: "x", into: "API key" }]);
  expect(secret).toMatchObject({ error: { code: "secret" } });
  expect(events).not.toHaveBeenCalled();
  expect(JSON.stringify(secret.view)).not.toContain("sk-secret");
  expect(secret.view!.lines.filter((line) => line.id !== undefined)).toEqual([]);
});

it("does not press a covered or ambiguous control, and stops when the person keeps using the screen", async () => {
  document.body.innerHTML = `<ul><li><b>one</b><button>Install</button></li><li><b>two</b><button>Install</button></li></ul>`;
  expect(await go([{ click: "Install" }])).toMatchObject({ done: 0, error: { code: "ambiguous", candidates: [expect.stringContaining("one"), expect.stringContaining("two")] } });
  const agent = runner();
  const { view } = await agent.run([], new AbortController().signal);
  const first = view!.lines.find((line) => line.context?.startsWith("one"))!;
  // A number copied with another row's place is a mix-up, not a choice.
  expect(await agent.run([{ click: `#${first.id} button Install · two` }], new AbortController().signal)).toMatchObject({ done: 0, error: { code: "notFound" } });
  expect(await agent.run([{ click: `#${first.id} button Install · one` }], new AbortController().signal)).toMatchObject({ done: 1 });
  expect(await go([{ click: "Install · two" }], false)).toMatchObject({ done: 0, error: { code: "userBusy" } });
  document.body.insertAdjacentHTML("beforeend", "<div data-cover></div>");
  expect(await go([{ click: "Install · two" }])).toMatchObject({ done: 0, error: { code: "covered" } });
});

it("asks the Desktop to show the window even when the page is visible, and goes on when that is refused", async () => {
  document.body.innerHTML = `<button>Plugins</button>`;
  const reveal = vi.fn(async () => undefined).mockResolvedValueOnce(undefined).mockRejectedValue(new Error("rate_limited"));
  const results: { readonly id: string; readonly outcome: { readonly done: number; readonly error?: unknown } }[] = [];
  let run: (payload: unknown) => void = () => undefined;
  const stop = startConsoleUse({
    screen: document, reveal,
    popups: { get: () => null, subscribe: () => () => undefined },
    standing: { get: () => "console", subscribe: () => () => undefined },
    machines: () => ({ callerMachine: null, chosenMachine: null }),
    words: () => ({ name: "Bori", using: "Bori is using the Console", stop: "Stop" }),
    home: {
      request: async (path, init) => { if (path === CONSOLE_USE_RESULT_PATH) results.push(JSON.parse(init!.body as string)); return new Response("{}"); },
      on: (event, listener) => { if (event === CONSOLE_USE_RUN_EVENT) run = listener; return () => undefined; },
      onOpen: () => () => undefined, offer: () => true,
    },
  });
  expect(document.hidden).toBe(false);
  for (const id of ["shown", "refused"]) run({ id, control: "c1", caller: { commodoreId: "b", name: "Bori", machine: null }, steps: [{ wait: "Plugins" }] });
  await vi.waitFor(() => expect(results).toHaveLength(2), 5_000);
  expect(results.map(({ id, outcome }) => [id, outcome.done, outcome.error])).toEqual([["shown", 1, undefined], ["refused", 1, undefined]]);
  expect(reveal).toHaveBeenCalledTimes(2);
  stop();
});
