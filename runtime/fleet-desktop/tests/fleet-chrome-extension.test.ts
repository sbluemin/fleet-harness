import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function worker() {
  let next = 0;
  let close!: (tabId: number) => void;
  const tab = { url: "https://example.org/", active: false, width: 1200, height: 800 };
  const captureVisibleTab = vi.fn();
  const screenshot = vi.fn(async () => ({ data: "/9j/2Q==" }));
  const attach = vi.fn(async () => {});
  const detach = vi.fn(async () => {});
  const viewport = { pageX: 40, pageY: 640, clientWidth: 960, clientHeight: 640, zoom: 1.25 };
  const sendCommand = vi.fn(async (_target: unknown, method: string) => {
    if (method === "Page.getLayoutMetrics") return { cssVisualViewport: viewport };
    if (method === "Runtime.evaluate") return { result: { value: 2.5 } };
    return method === "Page.captureScreenshot" ? screenshot() : {};
  });
  vi.stubGlobal("chrome", {
    tabs: {
      create: async () => ({ ...tab, id: ++next }),
      get: async (id: number) => ({ ...tab, id }),
      onRemoved: { addListener(listener: typeof close) { close ??= listener; } },
      captureVisibleTab,
    },
    debugger: { attach, detach, sendCommand },
  });
  // @ts-expect-error The MV3 worker runs directly as JavaScript in Chrome.
  const { runCommand } = await import("../fleet-chrome-extension/tabs.js");
  const call = (action: string, input = {}, participant = "p", owner = "o") =>
    runCommand({ action, input, owner, participant });
  const create = () => call("tabs_create", { url: tab.url });
  const preview = (mode = "compact") => call("preview", { frame: true, mode, maxWidth: 600, maxHeight: 480 });
  return { call, create, preview, viewport, tab, screenshot, captureVisibleTab, attach, detach, sendCommand, close: () => close(next) };
}

it("only captures the controlled background tab, never falling back to the visible tab", async () => {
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
    format: "jpeg", quality: 40, optimizeForSpeed: true,
    clip: { x: 50, y: 800, width: 1200, height: 800, scale: 0.25 },
  });
  const oversized = { data: Buffer.alloc(700 * 1024 + 1).toString("base64") };
  w.screenshot.mockResolvedValueOnce(oversized);
  expect(await w.preview()).toEqual({ tabId });
  w.screenshot.mockResolvedValueOnce(oversized);
  expect(await w.preview("expanded")).toEqual({ tabId });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", { format: "jpeg", quality: 70 });
  w.viewport.pageY = 800;
  expect(await w.preview()).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", expect.objectContaining({
    quality: 25, clip: expect.objectContaining({ y: 1000 }),
  }));
  expect(await w.preview("expanded")).toEqual({ tabId, data: "/9j/2Q==" });
  expect(w.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 }, "Page.captureScreenshot", { format: "jpeg", quality: 55 });
  w.tab.active = true;
  w.screenshot.mockRejectedValueOnce(new Error("capture failed"));
  expect(await w.preview()).toEqual({ tabId });
  expect(w.captureVisibleTab).not.toHaveBeenCalled();
  w.tab.url = "chrome://settings/";
  expect(await w.preview()).toBeNull();
  expect(w.attach).toHaveBeenCalledTimes(1);
  expect(w.detach).not.toHaveBeenCalled();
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
