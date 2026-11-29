import { PassThrough } from "node:stream";
import type { DisplayMediaRequestHandlerHandlerRequest, Streams, WebContents, WebFrameMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { DESKTOP_COMPUTER_CAPTURE_PATH, DESKTOP_SCREEN_PERMISSION_PATH } from "@fleet-console/protocol/desktop";
import { installComputerCapture } from "../src/computer-capture.js";

const mocks = vi.hoisted(() => ({ getSources: vi.fn(), mediaAccess: vi.fn(() => "granted") }));
vi.mock("electron", () => ({ desktopCapturer: { getSources: mocks.getSources }, systemPreferences: { getMediaAccessStatus: mocks.mediaAccess }, shell: {} }));
vi.mock("node:child_process", () => ({
  execFile: (_executable: string, _args: string[], _options: object, finish: (error: null, stdout: string) => void) => {
    queueMicrotask(() => finish(null, JSON.stringify({ version: 1, ok: true, result: { identity: "matches" } })));
    return { stdin: new PassThrough() };
  },
}));

afterEach(() => vi.unstubAllGlobals());

it("captures only for the proved current Console frame and revokes an in-flight capture on a switch", async () => {
  const origin = "http://127.0.0.1:4679"; // Windows endpoint of a proven WSL Console.
  let currentOrigin: string | null = origin;
  const frame = {} as WebFrameMain;
  let handler!: (request: DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Streams) => void) => void;
  const contents = { mainFrame: frame, session: { setDisplayMediaRequestHandler: (handle: typeof handler) => { handler = handle; } } } as unknown as WebContents;
  const target = { id: "selection", pid: 1, windowId: 42, processStartedAt: 1_767_225_600_000, title: "Test" };
  const fetchFor = vi.fn(async (input: string) => input.endsWith(DESKTOP_SCREEN_PERMISSION_PATH)
    ? new Response(null, { status: 204 }) : Response.json({ target }));
  vi.stubGlobal("fetch", fetchFor);
  mocks.getSources.mockResolvedValue([{ id: "window:42:0" }]);
  const cancelCapture = installComputerCapture(contents, () => currentOrigin, vi.fn(), { executable: "test-helper", env: {} });
  const request = (securityOrigin: string) => new Promise<Streams>((resolve) => handler({
    frame, securityOrigin, videoRequested: true, audioRequested: false, userGesture: true,
  }, resolve));

  expect(await request("https://remote.example")).toEqual({});
  expect(fetchFor).not.toHaveBeenCalled();
  expect(await request(`${origin}/`)).toEqual({ video: { id: "window:42:0", name: "Test" } });
  expect(fetchFor.mock.calls.map(([url]) => url)).toEqual([DESKTOP_SCREEN_PERMISSION_PATH, DESKTOP_COMPUTER_CAPTURE_PATH, DESKTOP_COMPUTER_CAPTURE_PATH].map((route) => `${origin}${route}`));

  mocks.getSources.mockImplementationOnce(async () => { currentOrigin = null; return [{ id: "window:42:0" }]; });
  expect(await request(origin)).toEqual({});

  currentOrigin = origin;
  mocks.getSources.mockImplementationOnce(async () => { cancelCapture(); return [{ id: "window:42:0" }]; });
  expect(await request(origin)).toEqual({});
});
