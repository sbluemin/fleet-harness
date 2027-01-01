import { once } from "node:events";
import inspector from "node:inspector/promises";
import { Worker } from "node:worker_threads";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function worker() {
  vi.useFakeTimers({ toFake: ["performance"] });
  let emit!: (source: { tabId: number }, method: string, params: object) => void;
  let next = 0;
  let removed!: (group: { id: number }) => Promise<void>;
  let close!: (tabId: number) => void;
  const tab = { url: "https://example.org/", active: false, hidden: true, width: 1200, height: 800 };
  let nextGroup = 100;
  const groups = new Map<number, { id: number; title: string }>();
  const tabs = new Map<number, { id: number; groupId: number; title: string }>();
  const addTab = (title: string, groupId = -1) => {
    const item = { id: ++next, groupId, title };
    tabs.set(next, item);
    return item;
  };
  const get = (id: number) => {
    const item = tabs.get(id);
    if (!item) throw new Error("closed");
    return { ...tab, ...item };
  };
  const saved: Record<string, unknown> = {};
  type Receiver = (message: object, sender: object, reply: (ok: boolean) => void) => void;
  let receive!: Receiver;
  const handoff = (id: number, pause: boolean) => new Promise<boolean>(reply =>
    receive({ type: "fleet-handoff", pause }, { frameId: 0, tab: { id } }, reply));
  const executeScript = vi.fn(async ({ args }: { args?: unknown[] }) => args?.length === 0 ? [{ result: tab.hidden }] : []);
  const captureVisibleTab = vi.fn();
  const screenshot = vi.fn(async () => ({ data: "/9j/2Q==" }));
  const attach = vi.fn(async () => {});
  const detach = vi.fn(async () => {});
  // The worker normally gets these from Chrome. Model an already-small JPEG.
  vi.stubGlobal("Uint8Array", Object.assign(class extends Uint8Array {}, {
    fromBase64: (data: string) => Buffer.from(data, "base64"),
  }));
  vi.stubGlobal("createImageBitmap", async () => ({ width: 300, height: 200, close() {} }));
  const sendCommand = vi.fn<(_target: unknown, method: string, params?: Record<string, unknown>) => Promise<unknown>>(async (target, method) => {
    if (method === "Page.startScreencast") {
      emit(target as { tabId: number }, "Page.screencastVisibilityChanged", { visible: tab.active });
      if (!tab.active) vi.advanceTimersByTime(600);
    }
    if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { clientWidth: tab.width, clientHeight: tab.height } };
    return method === "Page.captureScreenshot" ? screenshot() : {};
  });
  vi.stubGlobal("chrome", {
    tabs: {
      create: async () => get(addTab("AI").id),
      get: async (id: number) => get(id),
      query: async () => [...tabs.keys()].map(get),
      group: async ({ tabIds, groupId = ++nextGroup }: { tabIds: number[]; groupId?: number }) => {
        for (const id of tabIds) tabs.get(id)!.groupId = groupId;
        return groupId;
      },
      ungroup: async (id: number) => { tabs.get(id)!.groupId = -1; },
      remove: async (id: number) => { tabs.delete(id); close(id); },
      onRemoved: { addListener(listener: typeof close) { close ??= listener; } },
      captureVisibleTab,
    },
    tabGroups: {
      onRemoved: { addListener(listener: typeof removed) { removed = listener; } },
      query: async () => [...groups.values()],
      get: async (id: number) => groups.get(id),
      update: async (id: number, info: { title: string }) => { groups.set(id, { id, ...info }); },
    },
    runtime: { onMessage: { addListener(fn: Receiver) { receive = fn; } } },
    storage: { session: {
      get: async () => saved,
      set: async (value: object) => { Object.assign(saved, structuredClone(value)); },
      remove: async (key: string) => { delete saved[key]; },
    } },
    scripting: { executeScript, insertCSS: vi.fn(), removeCSS: vi.fn() },
    debugger: { attach, detach, sendCommand, onEvent: { addListener(fn: typeof emit) { emit = fn; } } },
  });
  // @ts-expect-error The MV3 worker runs directly as JavaScript in Chrome.
  const load = async () => (await import("../fleet-chrome-extension/tabs.js")).runCommand;
  let runCommand = await load();
  const reload = async () => { vi.resetModules(); runCommand = await load(); };
  const as = (caller: { owner: string; participant: string; groupKey: string; groupLabel?: string; restrictToGroup?: boolean }) =>
    (action: string, input = {}) => runCommand({ action, input, ...caller });
  const call = (action: string, input = {}, participant = "p", owner = "o") =>
    runCommand({ action, input, owner, participant });
  const create = () => call("tabs_create", { url: tab.url });
  const preview = (mode = "compact") => call("preview", { frame: true, mode, maxWidth: 600, maxHeight: 480 });
  const visibility = (visible: boolean) => emit({ tabId: next }, "Page.screencastVisibilityChanged", { visible });
  const frame = (tabId: number, data: string) => emit({ tabId }, "Page.screencastFrame", { sessionId: 7, data });
  const dialogOpening = (tabId: number, type = "alert") => emit({ tabId }, "Page.javascriptDialogOpening", { type });
  const dialogClosed = (tabId: number) => emit({ tabId }, "Page.javascriptDialogClosed", {});
  return { handoff, groupRemoved: (id: number) => removed({ id }), visibility, frame, dialogOpening, dialogClosed, as, tabs, addTab, groups, executeScript, reload, call, create, preview, tab, screenshot, captureVisibleTab, attach, detach, sendCommand, close: () => close(next) };
}

it("protects a person's tab across worker restart until control is returned and edits are reviewed", async () => {
  const w = await worker();
  const { tabId } = await w.create();
  // Takeover must discard a screenshot already in flight, including after a worker restart.
  w.screenshot.mockImplementationOnce(async () => {
    await w.handoff(1, true);
    return { data: "/9j/2Q==" };
  });
  expect(await w.preview()).toEqual({ tabId, paused: true });
  await w.reload();
  await w.call("tabs_select", { tabId });
  expect(await w.preview("expanded")).toEqual({ tabId, paused: true });
  expect(w.screenshot).toHaveBeenCalledTimes(1);
  const input = { action: "type", text: "unwanted" };
  await expect(w.call("computer", input)).rejects.toThrow("human_in_control");
  await expect(w.call("tabs_close", { tabId })).rejects.toThrow("human_in_control");
  await w.handoff(1, false);
  expect(await w.preview()).toMatchObject({ tabId, data: "/9j/2Q==" });
  await expect(w.call("computer", input)).rejects.toThrow("handoff_review_required");
  expect(w.sendCommand).not.toHaveBeenCalledWith(expect.anything(), "Input.insertText", expect.anything());
});

it("stops an agent drag before it presses when the person takes over during the approach", async () => {
  const w = await worker();
  await w.create();
  const drag = { action: "left_click_drag", start_coordinate: [231, 732], coordinate: [100, 300] };
  const pressed = () => w.sendCommand.mock.calls.filter(([, , params]) => params?.type === "mousePressed").length;
  await w.call("computer", drag);
  expect(pressed()).toBe(1);
  const send = w.sendCommand.getMockImplementation()!;
  w.sendCommand.mockImplementation(async (...command) => {
    if (command[2]?.type === "mouseMoved") await w.handoff(1, true);
    return send(...command);
  });
  await expect(w.call("computer", drag)).rejects.toThrow("human_in_control");
  expect(pressed()).toBe(1);
});

it("previews only the controlled tab without clipping or focusing it, even in the background", async () => {
  const w = await worker();
  const { tabId } = await w.create();
  expect(await w.call("preview", { frame: true, tabId }, "other")).toBeNull();
  expect(await w.call("preview", { frame: false })).toEqual({ tabId });
  expect(w.attach).not.toHaveBeenCalled();
  await expect(w.call("browser_batch", { actions: [{ name: "preview" }] })).rejects.toThrow("invalid_batch_action");
  await w.call("read_console_messages");
  // A second command can refresh the overlay while a frame is in flight.
  w.screenshot.mockImplementationOnce(async () => {
    await w.call("read_console_messages");
    return { data: "/9j/2Q==" };
  });
  expect(await w.preview()).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", {
    format: "jpeg", quality: 40,
  });
  const oversized = { data: Buffer.alloc(700 * 1024 + 1).toString("base64") };
  w.screenshot.mockResolvedValueOnce(oversized);
  expect(await w.preview()).toEqual({ tabId });
  w.screenshot.mockResolvedValueOnce(oversized);
  expect(await w.preview("expanded")).toEqual({ tabId });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", { format: "jpeg", quality: 70 });
  expect(await w.preview()).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", { format: "jpeg", quality: 25 });
  expect(await w.preview("expanded")).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", { format: "jpeg", quality: 55 });
  w.screenshot.mockRejectedValueOnce(new Error("capture failed"));
  expect(await w.preview()).toEqual({ tabId });
  // The selected tab can remain hidden when its entire window is covered.
  w.tab.active = true;
  w.screenshot.mockImplementationOnce(async () => {
    w.visibility(true);
    w.frame(1, "/9j/2Q==");
    return { data: "older screenshot" };
  });
  expect(await w.preview()).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", { format: "jpeg", quality: 25 });
  w.screenshot.mockClear();
  w.frame(2, "other-tab");
  expect(await w.preview()).toEqual({ tabId });
  w.frame(1, "/9j/2Q==");
  expect(await w.preview()).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.sendCommand).toHaveBeenCalledWith({ tabId: 1 }, "Page.screencastFrameAck", { sessionId: 7 });
  expect(w.screenshot).not.toHaveBeenCalled();
  expect(await w.preview("expanded")).toEqual({ tabId });
  w.visibility(false);
  vi.advanceTimersByTime(600);
  expect(await w.preview("expanded")).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.screenshot).toHaveBeenCalledTimes(1);
  expect(w.captureVisibleTab).not.toHaveBeenCalled();
  w.tab.url = "chrome://settings/";
  expect(await w.preview()).toBeNull();
  expect(w.attach).toHaveBeenCalledTimes(1);
  expect(w.detach).not.toHaveBeenCalled();
  expect(w.sendCommand.mock.calls.some(([, method]) => method === "Emulation.setFocusEmulationEnabled")).toBe(false);
  w.sendCommand.mockClear();
  await w.call("release");
  expect(w.sendCommand).toHaveBeenCalledWith({ tabId: 1 }, "Page.stopScreencast", {});
  expect(w.detach).toHaveBeenCalledWith({ tabId: 1 });
});

it("limits focus emulation to requested background renders and releases it even if capture stalls", async () => {
  const w = await worker();
  await w.create();
  const focusChanges = () => w.sendCommand.mock.calls
    .filter(([, method]) => method === "Emulation.setFocusEmulationEnabled")
    .map(([, , params]) => params?.enabled);
  expect(await w.call("capture")).toMatchObject({ background: true });
  w.tab.active = true;
  w.tab.hidden = false;
  await w.call("capture", { render: true });
  expect(focusChanges()).toEqual([]);

  // Minimizing the window hides the document without deselecting the tab.
  w.tab.hidden = true;
  expect(await w.call("capture")).toMatchObject({ background: true });
  vi.useFakeTimers();
  await w.call("record_frame");
  expect(focusChanges()).toEqual([]);
  const { controlId } = await w.call("record_frame", { renderId: "one" });
  await w.call("computer", { action: "key", text: "Escape" });
  await w.call("capture", { render: true });
  await w.call("record_end", { renderId: "stale" });
  expect(focusChanges()).toEqual([true]);
  await w.call("record_end", { renderId: "one" });
  expect(focusChanges()).toEqual([true, false]);
  await w.call("record_frame", { controlId, renderId: "lost" });
  await vi.runAllTimersAsync();
  expect(focusChanges()).toEqual([true, false, true, false]);
  w.sendCommand.mockClear();

  const shot = deferred<{ data: string }>();
  w.screenshot.mockReturnValueOnce(shot.promise);
  const stalled = expect(w.call("capture", { render: true })).rejects.toThrow("chrome_timeout");
  await vi.advanceTimersByTimeAsync(0);
  expect(focusChanges()).toEqual([true]);
  await vi.runAllTimersAsync();
  await stalled;
  expect(focusChanges()).toEqual([true, false]);
  expect(w.captureVisibleTab).not.toHaveBeenCalled();
});

it("completes a stalled background wheel event without a preview or duplicate input", async () => {
  const w = await worker();
  await w.create();
  vi.useFakeTimers();
  const frame = deferred<void>();
  w.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Input.dispatchMouseEvent") await frame.promise;
    if (method === "Page.captureScreenshot") frame.resolve();
    return {};
  });
  const scroll = w.call("computer", { action: "scroll", scroll_direction: "down", scroll_amount: 3 });
  await vi.runAllTimersAsync();
  expect(await scroll).toMatchObject({ ok: true, deltaY: 300 });
  expect(w.sendCommand.mock.calls.filter(([, method]) => method === "Input.dispatchMouseEvent")).toHaveLength(1);
  expect(w.captureVisibleTab).not.toHaveBeenCalled();
});

it("keeps parallel work on separate tabs of one participant and releases a tab only once it goes unused", async () => {
  const w = await worker();
  vi.useFakeTimers();
  const first = await w.create();
  const second = await w.create();
  const shot = deferred<{ data: string }>();
  w.screenshot.mockReturnValueOnce(shot.promise);
  const pending = w.call("capture", { tabId: first.tabId });
  await vi.waitFor(() => expect(w.screenshot).toHaveBeenCalled());
  // Work can outlast the idle limit without losing the tab.
  await w.call("read_console_messages", { tabId: second.tabId });
  await vi.advanceTimersByTimeAsync(45_000);
  expect(w.detach).not.toHaveBeenCalled();
  await expect(w.call("tabs_select", { tabId: first.tabId }, "other")).rejects.toThrow("tab_in_use");
  shot.resolve({ data: "/9j/2Q==" });
  expect(await pending).toMatchObject({ data: "/9j/2Q==" });
  expect(w.detach).not.toHaveBeenCalled();

  await w.call("read_console_messages", { tabId: second.tabId });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(w.detach.mock.calls).toEqual([[{ tabId: 1 }]]);
  await w.call("release");
  expect(w.detach.mock.calls).toEqual([[{ tabId: 1 }], [{ tabId: 2 }]]);
});

it("reports the current overlay when a new HTTP tab finishes loading while a restored tab is released", async () => {
  const w = await worker();
  await w.create();
  await w.reload();
  const url = w.tab.url;
  const redirected = url + "final";
  Object.assign(w.tab, { url: "", pendingUrl: url, status: "loading" });
  w.executeScript.mockImplementationOnce(async () => {
    Object.assign(w.tab, { url: redirected, pendingUrl: undefined, status: "complete" });
    return [];
  });
  expect(await w.call("tabs_create", { url })).toMatchObject({ url: redirected, overlayActive: true });

  // Simulate a loading snapshot without either URL, then select a committed internal page.
  Object.assign(w.tab, { url: "", status: "loading" });
  expect(await w.call("tabs_create", { url })).toMatchObject({ overlayActive: false, overlayReason: "loading" });
  Object.assign(w.tab, { url: "chrome://version/", status: "complete" });
  const { currentTabId } = await w.call("tabs_context");
  expect(await w.call("tabs_select", { tabId: currentTabId })).toMatchObject({ overlayActive: false, overlayReason: "restricted_page" });
});

it("discards captures across target changes, release and tab removal without blocking control", async () => {
  const w = await worker();
  for (const stop of [w.create, () => w.call("release"), w.close]) {
    await w.create();
    const shot = deferred<{ data: string }>();
    const started = deferred<void>();
    w.screenshot.mockImplementationOnce(() => {
      started.resolve();
      return shot.promise;
    });
    const pending = w.preview();
    await started.promise;
    await stop();
    shot.resolve({ data: "/9j/2Q==" });
    expect(await pending).toBeNull();
    if (stop !== w.create) expect(await w.preview()).toBeNull();
  }
});

it("cleans up an attachment that finishes after disconnect", async () => {
  const w = await worker();
  await w.create();
  const attached = deferred<void>();
  w.attach.mockReturnValueOnce(attached.promise);
  const pending = w.preview();
  await vi.waitFor(() => expect(w.attach).toHaveBeenCalled());
  await w.call("release", {}, "*", "*");
  attached.resolve();
  expect(await pending).toBeNull();
  expect(w.detach).toHaveBeenCalledWith({ tabId: 1 });
  expect(w.screenshot).not.toHaveBeenCalled();
});

const commodore = { owner: "commodore:1", participant: "c1", groupKey: "commodore:1", groupLabel: "크롬" };
const commander = { ...commodore, owner: "obj", participant: "commander", restrictToGroup: true };
const member = { ...commander, participant: "member" };
const admiral = { owner: "plugin-chrome:1", participant: "a", groupKey: "admiral:primary", groupLabel: "제독" };

it("enforces group boundaries on lists, opaque ids, batch steps and live tab moves across worker restarts", async () => {
  const w = await worker();
  const leader = w.as(commodore);
  const agent = w.as(member);
  const other = w.as({ ...commodore, owner: "commodore:2", participant: "c2", groupKey: "commodore:2" });
  const chief = w.as(admiral);
  const mine = await leader("tabs_create");
  const foreign = await other("tabs_create");
  const personal = await chief("tabs_create", { groupTitle: "🔎 리서치" });
  expect(personal.groupTitle).toBe("Fleet · 제독 · 🔎 리서치");
  const user = w.addTab("personal", 7);
  const inside = w.addTab("shared", w.tabs.get(1)!.groupId);
  const { tabs } = await leader("tabs_context", { all: true });
  expect(tabs.map((t: { title: string }) => t.title)).toEqual(["AI", "personal", "shared"]);
  const outside = tabs[1].id;
  const shared = tabs[2].id;
  await w.reload();
  expect((await agent("tabs_context", { all: true })).tabs).toMatchObject([{ id: mine.tabId }, { id: shared }]);
  expect((await chief("tabs_context", { all: true })).tabs).toMatchObject([{ id: personal.tabId }, { id: outside }]);
  // Chrome reports removal even when the group survives in another window.
  await w.groupRemoved(inside.groupId);
  await expect(leader("tabs_select", { tabId: mine.tabId })).resolves.toMatchObject({ owned: true });
  await expect(leader("tabs_select", { tabId: foreign.tabId })).rejects.toThrow("chrome_tab_outside_group");
  await expect(chief("tabs_close", { tabId: mine.tabId, force: true })).rejects.toThrow("chrome_tab_outside_group");
  await expect(other("read_console_messages", { tabId: personal.tabId })).rejects.toThrow("chrome_tab_outside_group");
  await expect(agent("compare_tabs", { left_tab_id: mine.tabId, right_tab_id: outside, kind: "page_dimensions" }))
    .rejects.toThrow("chrome_tab_outside_group");
  await expect(agent("tabs_close", { tabId: outside, force: true })).rejects.toThrow("chrome_tab_outside_group");
  expect(await agent("browser_batch", {
    actions: [{ name: "tabs_select", input: { tabId: outside, restrictToGroup: false } }], compact_tabs: true,
  })).toMatchObject({ error: "chrome_tab_outside_group", tabs: [{ id: mine.tabId }, { id: shared }] });
  await leader("tabs_select", { tabId: outside });
  expect(user.groupId).toBe(7);
  await agent("tabs_select", { tabId: shared });
  await expect(agent("tabs_close", { tabId: shared })).rejects.toThrow("chrome_user_tab_protected");
  inside.groupId = -1;
  expect(await agent("preview")).toBeNull();
  await expect(agent("read_console_messages")).rejects.toThrow("chrome_tab_outside_group");
  expect((await agent("tabs_context")).currentTabId).toBeNull();
  for (const caller of [agent, w.as(commander)]) {
    await expect(caller("record_frame", { tabId: foreign.tabId })).rejects.toThrow("chrome_tab_outside_group");
  }
  await leader("tabs_select", { tabId: mine.tabId });
  await expect(agent("record_frame", { tabId: mine.tabId })).rejects.toThrow("record_chrome_access_lost");
  const { controlId } = await leader("record_frame", { tabId: mine.tabId });
  await leader("release");
  await leader("tabs_select", { tabId: mine.tabId });
  await expect(leader("record_frame", { tabId: mine.tabId, controlId })).rejects.toThrow("record_chrome_access_lost");
  // A new physical group cannot grant access to another group's AI tab.
  w.tabs.get(2)!.groupId = w.tabs.get(1)!.groupId;
  await expect(agent("tabs_select", { tabId: foreign.tabId })).rejects.toThrow("chrome_tab_outside_group");
  await expect(other("tabs_select", { tabId: foreign.tabId })).rejects.toThrow("chrome_tab_outside_group");
});

it("shares one named group with independent controls and distinguishes owner and group cleanup", async () => {
  const w = await worker();
  const leader = w.as(commodore);
  const root = w.as(commander);
  const agent = w.as(member);
  const sibling = w.as({ ...commander, owner: "other", participant: "other" });
  const [first, second] = await Promise.all([
    leader("tabs_create", { groupTitle: "Fleet · 크롬 · 크롬 · 🔎 리서치" }),
    root("navigate", { url: "https://example.org/" }),
  ]);
  expect(first.groupTitle).toBe("Fleet · 크롬 · 🔎 리서치");
  expect(w.groups.size).toBe(1);
  const group = w.tabs.get(1)!.groupId;
  expect(w.tabs.get(2)!.groupId).toBe(group);
  await expect(agent("tabs_select", { tabId: second.tabId })).rejects.toThrow("tab_in_use");
  await root("release");
  await agent("tabs_select", { tabId: second.tabId, groupTitle: "크롬 · 리뷰" });
  expect(w.groups.get(group)?.title).toBe("Fleet · 크롬 · 리뷰");
  await leader("release");
  await agent("read_console_messages", { tabId: first.tabId });
  expect(w.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 2 }, args: [expect.any(String)] }));
  await root("tabs_select", { tabId: second.tabId });
  await expect(leader("tabs_select", { tabId: first.tabId })).rejects.toThrow("tab_in_use");
  const third = await sibling("tabs_create");
  await w.call("cleanup", {}, "obj", "obj");
  expect((await leader("tabs_context")).tabs).toMatchObject([{ id: first.tabId, busy: false }, { id: third.tabId, busy: true }]);
  const renamed = w.as({ ...commodore, groupLabel: "새 이름" });
  await renamed("tabs_context");
  expect(w.groups.get(group)?.title).toBe("Fleet · 새 이름 · 리뷰");
  await renamed("tabs_select", { tabId: first.tabId, groupTitle: "🔍".repeat(80) });
  const title = Array.from(w.groups.get(group)!.title);
  expect(title).toHaveLength(80);
  expect(title.at(-1)).toBe("🔍");
  const user = w.addTab("untouched");
  const [,, manual] = (await renamed("tabs_context", { all: true })).tabs;
  await renamed("tabs_select", { tabId: manual.id });
  expect(user.groupId).toBe(group);
  const added = w.addTab("never listed", group);
  await w.as(admiral)("tabs_create");
  expect(await renamed("cleanup", { scope: "group" })).toMatchObject({ closedTabs: 2, ungroupedUserTabs: 2 });
  expect([...w.tabs.values()]).toEqual([user, added, expect.objectContaining({ title: "AI" })]);
  expect([user.groupId, added.groupId]).toEqual([-1, -1]);
  expect((await renamed("tabs_context")).activeGroup).toBeNull();
  const chief = w.as(admiral);
  await chief("tabs_select", { tabId: manual.id });
  expect(await chief("cleanup")).toMatchObject({ closedTabs: 1, ungroupedUserTabs: 1 });
  expect([...w.tabs.values()]).toEqual([user, added]);
  expect(user.groupId).toBe(-1);
});

it("applies and restores the active-control favicon across release, navigation, detach and worker restart", async () => {
  let onUpdated!: (tabId: number, info: { status?: string; url?: string }, tab: { id: number; url: string; groupId: number; favIconUrl?: string }) => void;
  let onDetach!: (source: { tabId: number }) => void;
  const ops: Array<{ tabId: number; op: string }> = [];
  const fleetUrl = "data:image/png;base64,iVBORw0KGgo=";
  const tabs = new Map<number, { id: number; groupId: number; title: string; url: string; favIconUrl?: string }>();
  let next = 0;
  let nextGroup = 200;
  const groups = new Map<number, { id: number; title: string }>();
  let saved = {};
  const addTab = (url = "https://example.org/", favIconUrl = "https://example.org/icon.png") => {
    const item = { id: ++next, groupId: -1, title: "Site", url, favIconUrl };
    tabs.set(item.id, item);
    return item;
  };
  const executeScript = vi.fn(async (req: { target: { tabId: number }; args?: Array<Record<string, unknown>> }) => {
    const arg = req.args?.[0];
    if (arg && typeof arg.op === "string") {
      ops.push({ tabId: req.target.tabId, op: arg.op });
      const tab = tabs.get(req.target.tabId);
      if (arg.op === "apply") {
        if (tab) tab.favIconUrl = fleetUrl;
        return [{ result: { ok: true, fresh: true, documentUrl: tab?.url ?? "", origUrl: "https://example.org/icon.png" } }];
      }
      if (arg.op === "restore") {
        if (tab) tab.favIconUrl = "https://example.org/icon.png";
        return [{ result: { ok: true, documentUrl: tab?.url ?? "", hadMarkers: true, fleetHref: fleetUrl, origUrl: "https://example.org/icon.png", hasIcon: true } }];
      }
      return [{ result: { ok: true, active: true, cspBlocked: false } }];
    }
    return [{ result: { ok: true } }];
  });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])]) })));
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => ({ icons: { "32": "icon-32.png" } }), getURL: (p: string) => `chrome-extension://ext/${p}` },
    tabs: {
      create: async ({ url }: { url?: string }) => addTab(url ?? "https://example.org/"),
      get: async (id: number) => {
        const item = tabs.get(id);
        if (!item) throw new Error("closed");
        return { ...item };
      },
      query: async () => [...tabs.values()].map((t) => ({ ...t })),
      group: async ({ tabIds, groupId = ++nextGroup }: { tabIds: number[]; groupId?: number }) => {
        for (const id of tabIds) tabs.get(id)!.groupId = groupId;
        return groupId;
      },
      ungroup: async (id: number) => { tabs.get(id)!.groupId = -1; },
      remove: async (id: number) => { tabs.delete(id); },
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: (fn: typeof onUpdated) => { onUpdated = fn; } },
    },
    tabGroups: {
      query: async () => [...groups.values()],
      get: async (id: number) => groups.get(id),
      update: async (id: number, info: { title: string }) => { groups.set(id, { id, ...info }); },
    },
    storage: { session: { get: async () => saved, set: async (value: object) => { saved = structuredClone(value); } } },
    scripting: { executeScript },
    debugger: { onDetach: { addListener: (fn: typeof onDetach) => { onDetach = fn; } } },
  });
  // @ts-expect-error MV3 worker JS module
  const load = async () => (await import("../fleet-chrome-extension/tabs.js")).runCommand;
  let runCommand = await load();
  const created = await runCommand({ action: "tabs_create", input: { url: "https://example.org/", groupTitle: "플릿 - 크롬: 🔎 리서치" }, ...commodore });
  expect(created.groupTitle).toBe("Fleet · 크롬 · 🔎 리서치");
  expect(ops).toContainEqual({ tabId: 1, op: "apply" });

  // Navigation while controlled re-applies the active favicon.
  ops.length = 0;
  tabs.get(1)!.url = "https://example.org/next";
  onUpdated(1, { status: "complete", url: "https://example.org/next" }, { ...tabs.get(1)! });
  await vi.waitFor(() => expect(ops).toContainEqual({ tabId: 1, op: "apply" }));

  // Service worker restart followed by release still restores the persisted controlled tab.
  ops.length = 0;
  vi.resetModules();
  runCommand = await load();
  await runCommand({ action: "release", input: {}, owner: commodore.owner, participant: commodore.participant });
  expect(ops).toContainEqual({ tabId: 1, op: "restore" });

  // Debugger detach also restores the favicon.
  ops.length = 0;
  await runCommand({ action: "tabs_select", input: { tabId: created.tabId }, ...commodore });
  expect(ops).toContainEqual({ tabId: 1, op: "apply" });
  ops.length = 0;
  onDetach({ tabId: 1 });
  await vi.waitFor(() => expect(ops).toContainEqual({ tabId: 1, op: "restore" }));

  // Initial load with empty url + HTTP pendingUrl reports loading instead of restricted_page.
  const pending = addTab("", undefined);
  (pending as { pendingUrl?: string }).pendingUrl = "https://example.org/loading";
  pending.groupId = tabs.get(1)!.groupId;
  const { tabs: listed } = await runCommand({ action: "tabs_context", input: {}, ...commodore });
  const pendingSummary = listed.find((t: { url: string }) => t.url === "");
  const selected = await runCommand({ action: "tabs_select", input: { tabId: pendingSummary.id }, ...commodore });
  expect(selected).toMatchObject({ overlayActive: false, overlayReason: "loading" });
});

it("migrates legacy 0.1.3 owner-keyed session records to the caller's trusted groupKey", async () => {
  const tabs = new Map<number, { id: number; groupId: number; title: string; url: string }>([
    [10, { id: 10, groupId: 77, title: "Legacy Obj Tab", url: "https://example.org/legacy" }],
    [11, { id: 11, groupId: 88, title: "Other Group Tab", url: "https://example.org/other" }],
  ]);
  const groups = new Map<number, { id: number; title: string; color?: string }>([
    [77, { id: 77, title: "Fleet · 🔎 Legacy", color: "cyan" }],
    [88, { id: 88, title: "Fleet · Other", color: "cyan" }],
  ]);
  let saved: Record<string, unknown> = {
    fleetChromeTabsStateV1: {
      nextOpaqueSeq: 5,
      tabs: [
        { opaqueId: "fc_legacy_1", chromeTabId: 10, createdByAi: true, owner: "obj", groupedByOwner: "obj" },
        { opaqueId: "fc_legacy_2", chromeTabId: 11, createdByAi: true, owner: "obj-other", groupedByOwner: "obj-other" },
      ],
      groups: [
        ["obj", { groupId: 77, title: "Fleet · 🔎 Legacy", color: "cyan" }],
        ["obj-other", { groupId: 88, title: "Fleet · Other", color: "cyan" }],
      ],
      participants: [["obj\0commander", "fc_legacy_1"]],
      lastActiveGroupTitle: "Fleet · 🔎 Legacy",
    },
  };
  vi.stubGlobal("chrome", {
    tabs: {
      get: async (id: number) => {
        const item = tabs.get(id);
        if (!item) throw new Error("closed");
        return { ...item };
      },
      query: async () => [...tabs.values()].map((t) => ({ ...t })),
      group: async ({ tabIds, groupId }: { tabIds: number[]; groupId: number }) => {
        for (const id of tabIds) tabs.get(id)!.groupId = groupId;
        return groupId;
      },
      onRemoved: { addListener: () => {} },
    },
    tabGroups: {
      query: async () => [...groups.values()],
      get: async (id: number) => {
        const g = groups.get(id);
        if (!g) throw new Error("missing");
        return g;
      },
      update: async (id: number, info: { title: string; color?: string }) => { groups.set(id, { id, ...info }); },
    },
    storage: { session: { get: async () => saved, set: async (v: Record<string, unknown>) => { saved = structuredClone(v); } } },
    scripting: { executeScript: vi.fn(async () => [{ result: { ok: true } }]) },
  });
  // @ts-expect-error MV3 worker JS module
  const { runCommand } = await import("../fleet-chrome-extension/tabs.js");
  const ctx = await runCommand({ action: "tabs_context", input: { all: true }, ...commander });
  expect(ctx.tabs).toMatchObject([{ id: "fc_legacy_1", title: "Legacy Obj Tab" }]);
  expect(groups.get(77)?.title).toBe("Fleet · 크롬 · 🔎 Legacy");
  await expect(runCommand({ action: "tabs_select", input: { tabId: "fc_legacy_1" }, ...commander }))
    .resolves.toMatchObject({ tabId: "fc_legacy_1", groupTitle: "Fleet · 크롬 · 🔎 Legacy" });
  // Foreign legacy tab remains blocked.
  await expect(runCommand({ action: "tabs_select", input: { tabId: "fc_legacy_2" }, ...commander }))
    .rejects.toThrow("chrome_tab_outside_group");
});

// Evaluates in an idle worker. When GC collects an awaitPromise handler, V8 sends a failure reply; for a session on
// the evaluated thread that reply runs JS inside GC and aborts Node 22. An idle worker also has no frames of its own
// on the stack, so parse errors look like they do in a page.
async function idleWorkerInspector() {
  const session = new inspector.Session();
  session.connect();
  const attached = new Promise<string>((resolve) => {
    session.once("NodeWorker.attachedToWorker", ({ params }) => resolve(params.sessionId));
  });
  await session.post("NodeWorker.enable", { waitForDebuggerOnStart: false });
  const thread = new Worker(`
    const { parentPort } = require("node:worker_threads");
    parentPort.on("message", () => {});
    parentPort.postMessage("ready");
  `, { eval: true });
  const [sessionId] = await Promise.all([attached, once(thread, "message")]);
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  session.on("NodeWorker.receivedMessageFromWorker", ({ params }) => {
    const { id, result, error } = JSON.parse(params.message);
    const call = pending.get(id);
    pending.delete(id);
    if (error) call?.reject(new Error(error.message));
    else call?.resolve(result);
  });
  let lastId = 0;
  return {
    post: (method: string, params?: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
      const id = ++lastId;
      pending.set(id, { resolve, reject });
      session.post("NodeWorker.sendMessageToWorker", { sessionId, message: JSON.stringify({ id, method, params }) })
        .catch(reject);
    }),
    close: async () => {
      session.disconnect();
      await thread.terminate();
    },
  };
}

it("evaluates javascript_tool with fleet-browser parity for top-level await, return, sync code, async IIFEs, and error propagation", async () => {
  const session = await idleWorkerInspector();
  const w = await worker();
  w.sendCommand.mockImplementation(async (_target: unknown, method: string, params?: Record<string, unknown>) => {
    if (
      method === "Runtime.evaluate"
      || method === "Runtime.callFunctionOn"
      || method === "Runtime.releaseObject"
    ) {
      return (await session.post(method, params)) ?? {};
    }
    return {};
  });
  try {
    await w.create();
    expect(await w.call("javascript_tool", { code: "await Promise.resolve(42)" })).toEqual({ value: 42 });
    expect(await w.call("javascript_tool", { code: "const __fcX = await Promise.resolve(10); const __fcY = await Promise.resolve(32); __fcX + __fcY" }))
      .toEqual({ value: 42 });
    expect(await w.call("javascript_tool", { code: 'const __fcR = await Promise.resolve("hi"); return __fcR + "!"; // comment' }))
      .toEqual({ value: "hi!" });
    expect(await w.call("javascript_tool", { code: "({ a: await Promise.resolve(1), b: 2 })" }))
      .toEqual({ value: { a: 1, b: 2 } });
    expect(await w.call("javascript_tool", { code: "1 + 2" })).toEqual({ value: 3 });
    expect(await w.call("javascript_tool", { code: "(async () => { const v = await Promise.resolve(99); return v; })()" }))
      .toEqual({ value: 99 });
    expect(await w.call("javascript_tool", { code: "({ then(resolve) { resolve(42); } })" }))
      .toEqual({ value: 42 });
    expect(await w.call("javascript_tool", { code: "await Promise.resolve();" })).toEqual({ value: null });
    await expect(w.call("javascript_tool", { code: '({ then(_res, reject) { reject(new Error("boom_thenable")); } })' }))
      .rejects.toThrow(/chrome_eval_failed:.*boom_thenable/);
    await expect(w.call("javascript_tool", { code: 'await Promise.reject(new Error("boom_chrome"))' }))
      .rejects.toThrow(/chrome_eval_failed:.*boom_chrome/);
    await expect(w.call("javascript_tool", { code: 'globalThis.__fcEvalCount = (globalThis.__fcEvalCount || 0) + 1; eval("return 1")' }))
      .rejects.toThrow(/chrome_eval_failed:.*Illegal return statement/);
    expect(await w.call("javascript_tool", { code: "globalThis.__fcEvalCount" })).toEqual({ value: 1 });
    await w.call("javascript_tool", { code: "delete globalThis.__fcEvalCount" });
  } finally {
    await session.close();
  }
});

it("unblocks the tab queue on javascript_tool timeouts and dialogs while preserving slow normal evaluations", async () => {
  const w = await worker();
  await w.create();
  vi.useFakeTimers();

  // 1. Background hang releases the tab queue after 25s, cleans up late objectId, and allows subsequent calls.
  const stuckBg = deferred<{ result?: { objectId?: string; value?: unknown } }>();
  const baseSend = w.sendCommand.getMockImplementation()!;
  w.sendCommand.mockImplementation(async (target, method, params) => {
    if (method === "Runtime.evaluate") {
      if (params?.expression === "stuck_bg") return stuckBg.promise;
      if (params?.expression === "slow_ok") {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        return { result: { type: "string", value: "done-20s" } };
      }
      if (params?.expression === "stuck_thenable") {
        return { result: { type: "object", objectId: "obj-thenable" } };
      }
      if (params?.expression === "opens_dialog") {
        return new Promise(() => {});
      }
      return { result: { type: "number", value: 2 } };
    }
    if (method === "Runtime.callFunctionOn") return new Promise(() => {});
    return baseSend(target, method, params);
  });

  const bgPending = w.call("javascript_tool", { code: "stuck_bg" });
  const bgError = expect(bgPending).rejects.toThrow(/^chrome_eval_timeout_background:/);
  await vi.advanceTimersByTimeAsync(25_000);
  await bgError;
  expect(w.sendCommand.mock.calls.some(([, method]) => method === "Emulation.setFocusEmulationEnabled")).toBe(false);

  // Subsequent sync JS and capture(render:true) succeed immediately on the same tab.
  expect(await w.call("javascript_tool", { code: "1 + 1" })).toEqual({ value: 2 });
  expect(await w.call("capture", { render: true })).toMatchObject({ data: "/9j/2Q==" });

  // Late settlement of the timed-out evaluation releases its remote object without side effects.
  stuckBg.resolve({ result: { objectId: "obj-late" } });
  await vi.waitFor(() => {
    expect(w.sendCommand).toHaveBeenCalledWith({ tabId: 1 }, "Runtime.releaseObject", { objectId: "obj-late" });
  });

  // 2. Long-running normal evaluation (20s) completes normally without focus emulation.
  w.sendCommand.mockClear();
  const slowPending = w.call("javascript_tool", { code: "slow_ok" });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await slowPending).toEqual({ value: "done-20s" });
  expect(w.sendCommand.mock.calls.some(([, method]) => method === "Emulation.setFocusEmulationEnabled")).toBe(false);

  // 3. Foreground never-resolving thenable (Runtime.callFunctionOn) times out with chrome_eval_timeout and unblocks.
  w.tab.active = true;
  w.tab.hidden = false;
  const fgPending = w.call("javascript_tool", { code: "stuck_thenable" });
  const fgError = expect(fgPending).rejects.toThrow(/^chrome_eval_timeout:/);
  await vi.advanceTimersByTimeAsync(25_000);
  await fgError;
  expect(w.sendCommand).toHaveBeenCalledWith({ tabId: 1 }, "Runtime.releaseObject", { objectId: "obj-thenable" });
  expect(await w.call("javascript_tool", { code: "1 + 1" })).toEqual({ value: 2 });

  // 4. A dialog opened during javascript_tool immediately returns pendingDialog without wedging the queue.
  const dialogPending = w.call("javascript_tool", { code: "opens_dialog" });
  await vi.waitFor(() => {
    expect(w.sendCommand).toHaveBeenCalledWith({ tabId: 1 }, "Runtime.evaluate", expect.objectContaining({ expression: "opens_dialog" }));
  });
  w.dialogOpening(1, "alert");
  expect(await dialogPending).toMatchObject({ dialog: { type: "alert", status: "pending" }, retryInput: false });
  w.dialogClosed(1);
  expect(await w.call("javascript_tool", { code: "1 + 1" })).toEqual({ value: 2 });
});
