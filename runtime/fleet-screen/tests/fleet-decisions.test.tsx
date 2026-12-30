// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

import { useUndoLastClose, type UndoLastClose } from "../core/client/src/app/undo-last-close.js";
import { ObjectiveSearch } from "../core/client/src/chrome/components/objective-search.js";
import { FeatureRegistryProvider, partialFeatureRegistry } from "../core/client/src/integration/feature-registry-context.js";
import { ensureServerSseConnected } from "../core/client/src/integration/objective-records-sse.js";
import { getServerConsoleState, openObjectiveSearch } from "../core/client/src/integration/store.js";
import { moveConversation } from "../core/client/src/runtime/conversation-machine.js";
import { bindFleetForTest, bindTestStorage, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { getChosenMachine } from "../core/client/src/runtime/machine-choice.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { replaceCommodoreList } from "../features/commodore/client/commodore-list.js";
import { ApprovalHost, ApprovalSidebarEntry } from "../features/execution/client/approval/panel.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];
const NO_CLUSTERS: readonly never[] = [];
afterEach(() => { for (const off of cleanups.splice(0).reverse()) off(); });

const json = (body: unknown, status = 200) => Response.json(body, { status });
const approval = (id: string) => ({ id, type: "computer.use", status: "pending", createdAt: 1, expiresAt: Date.now() + 200_000, payload: { objectiveId: `goal-${id}` } });

/** One fleet of two machines. Each keeps its own requests and records what was sent to it. */
function fleet() {
  const storage = bindTestStorage();
  cleanups.push(() => storage.unbind());
  const machine = (id: "home" | "lab") => {
    const sent: [string, unknown][] = [];
    const pending = [approval(id)];
    const connection = createFakeServerConnection({
      id, label: id, kind: id === "home" ? "home" : "remote", fleetId: "home", status: "open",
      onRequest: async (path, init) => {
        if (init?.method === "POST") sent.push([path.replace("/api/v1/", ""), init.body ? JSON.parse(String(init.body)) : null]);
        if (path === "/api/v1/approvals/list") return json({ requests: pending });
        if (path === "/api/v1/approvals/answer") return json({ ok: true });
        if (path.endsWith("/archive/undo")) return json({ targetId: "goal", rootObjectiveId: "goal", restoredIds: ["goal"], objectiveRecords: [] });
        if (path === "/api/v1/objectives/records") return json({ objectiveRecords: [] });
        return json({ error: "not_found" }, 404);
      },
    });
    const server = createServerStore({ connection, screenStorage: storage.storage });
    cleanups.push(() => server.dispose());
    return { connection, server, sent };
  };
  const home = machine("home");
  const lab = machine("lab");
  cleanups.push(bindFleetForTest([home.server, lab.server]));
  for (const { server } of [home, lab]) ensureServerSseConnected(server);
  const names = { home: "Garam", lab: "Yeoul" };
  for (const { server } of [home, lab]) {
    replaceCommodoreList([{ commodoreId: `c-${server.id}`, alias: names[server.id as "home"], label: "x", theaters: [], active: false, run: { phase: "idle" } } as never], server);
  }
  return { home, lab };
}

const registry = partialFeatureRegistry({
  theWorld: { isEnabled: () => false, subscribeEnabled: () => () => undefined, isActive: () => false, subscribeActive: () => () => undefined, getContext: () => "console", subscribeContext: () => () => undefined } as never,
  objectiveRecordClusters: { get: () => NO_CLUSTERS, subscribe: () => () => undefined } as never,
});

async function render(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  await act(async () => { root.render(<MemoryRouter><FeatureRegistryProvider value={registry}>{node}</FeatureRegistryProvider></MemoryRouter>); });
  return host;
}
const settle = (ms = 0) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

it("shows every machine's requests whichever conversation is open, and answers the machine that asked", async () => {
  const { home, lab } = fleet();
  const host = await render(<><ApprovalSidebarEntry compact={false} /><ApprovalHost /></>);
  await settle();
  const count = () => host.querySelector(".approval-entry .approval-count")?.textContent;
  expect(count()).toBe("2");
  act(() => moveConversation(lab.server));
  expect(count()).toBe("2");

  act(() => host.querySelector<HTMLButtonElement>(".approval-entry")!.click());
  const cards = () => [...document.querySelectorAll<HTMLElement>(".approval-surface .approval-card")];
  expect(cards()).toHaveLength(2);
  const card = (id: string) => cards().find((node) => node.querySelector(`#approval-computer-${id}`))!;
  await act(async () => { card("lab").querySelector<HTMLButtonElement>(".approval-btn.is-primary")!.click(); });
  expect(lab.sent).toContainEqual(["approvals/answer", { id: "lab", decision: "always" }]);
  expect(home.sent.some(([path]) => path === "approvals/answer")).toBe(false);

  // A dropped machine takes only its own requests away.
  act(() => lab.connection.status.set("closed"));
  expect(cards()).toHaveLength(1);
  await act(async () => { card("home").querySelector<HTMLButtonElement>(".approval-btn:not(.is-primary)")!.click(); });
  expect(home.sent).toContainEqual(["approvals/answer", { id: "home", decision: "declined" }]);
});

it("finds what another machine holds, and opens a per-machine screen with that machine chosen", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  cleanups.push(() => vi.unstubAllGlobals());
  const { home, lab } = fleet();
  await render(<ObjectiveSearch state={getServerConsoleState(home.server)} railPanels={[]} plugins={[]} theaterSections={[]} />);
  act(() => openObjectiveSearch());
  const type = async (query: string) => {
    const input = document.querySelector<HTMLInputElement>("#objective-search-input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
  };
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>('.objective-search-results [role="option"]')];
  await type("Yeoul");
  expect(rows().some((row) => row.textContent?.includes("Yeoul") && row.textContent.includes("lab"))).toBe(true);
  await type("routing");
  const pools = rows().filter((row) => row.querySelector(".machine-chip"));
  expect(pools.map((row) => row.querySelector(".machine-chip")?.textContent)).toEqual(["home", "lab"]);
  await act(async () => { pools[1]!.click(); });
  expect(getChosenMachine()).toBe(lab.server);
});

it("takes an archive back on the machine it happened on, even after the conversation moved", async () => {
  const { home, lab } = fleet();
  let undo!: UndoLastClose;
  function Host() { undo = useUndoLastClose(); return null; }
  await render(<Host />);
  act(() => undo.enqueueArchive({ ok: true, server: lab.server, receipt: { targetId: "goal", archiveId: "a-1", rootObjectiveId: "goal", objectiveIds: ["goal"], archivedAt: 1, revision: 1 } as never }));
  act(() => moveConversation(home.server));
  expect(undo.canUndo()).toBe(true);
  await act(async () => { undo.undo(); });
  await settle();
  expect(lab.sent.map(([path]) => path)).toContain("objectives/records/archive/undo");
  expect(home.sent.map(([path]) => path)).not.toContain("objectives/records/archive/undo");
  expect(undo.active).toBeNull();
});
