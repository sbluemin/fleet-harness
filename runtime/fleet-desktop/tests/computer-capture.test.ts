import { PassThrough } from "node:stream";
import type { DisplayMediaRequestHandlerHandlerRequest, Streams, WebContents, WebFrameMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { DESKTOP_COMPUTER_CAPTURE_PATH, DESKTOP_SCREEN_PERMISSION_PATH } from "@fleet-console/protocol/desktop";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import { createOwnScreenComputerCapture } from "../src/computer-capture.js";

const mocks = vi.hoisted(() => ({
  getSources: vi.fn(),
  mediaAccess: vi.fn(() => "granted"),
  verifyIdentity: vi.fn<() => "matches" | "mismatch">(() => "matches"),
}));
vi.mock("electron", () => ({
  desktopCapturer: { getSources: mocks.getSources },
  systemPreferences: { getMediaAccessStatus: mocks.mediaAccess },
  shell: {},
}));
vi.mock("node:child_process", () => ({
  execFile: (_executable: string, _args: string[], _options: object, finish: (error: null, stdout: string) => void) => {
    queueMicrotask(() => finish(null, JSON.stringify({ version: 1, ok: true, result: { identity: mocks.verifyIdentity() } })));
    return { stdin: new PassThrough() };
  },
}));

afterEach(() => {
  mocks.getSources.mockReset();
  mocks.mediaAccess.mockReset();
  mocks.mediaAccess.mockReturnValue("granted");
  mocks.verifyIdentity.mockReset();
  mocks.verifyIdentity.mockReturnValue("matches");
});

it("enforces one-shot capture reservations, mainFrame/app-origin/video-only scope, helper identity checks, and mid-flight revocation", async () => {
  const origin = "http://127.0.0.1:4679";
  let currentOrigin: string | null = origin;
  let nowMs = 1_000;
  const mainFrame = { url: `${DESKTOP_APP_ORIGIN}/index.html` } as WebFrameMain;
  const subFrame = { url: `${DESKTOP_APP_ORIGIN}/index.html` } as WebFrameMain;
  let handler: ((request: DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Streams) => void) => void) | null = null;
  const contents = {
    mainFrame,
    session: {
      setDisplayMediaRequestHandler: (next: typeof handler) => {
        handler = next;
      },
    },
  } as unknown as WebContents;

  let servedTarget = { id: "selection-1", pid: 1, windowId: 42, processStartedAt: 1_767_225_600_000, title: "Test" };
  const fetchFor = vi.fn(async (input: string) =>
    input.endsWith(DESKTOP_SCREEN_PERMISSION_PATH)
      ? new Response(null, { status: 204 })
      : Response.json({ target: servedTarget }),
  );
  mocks.getSources.mockResolvedValue([{ id: "window:42:0" }]);

  const capture = createOwnScreenComputerCapture({
    resolveManagedOrigin: (target) => (target === "home" ? currentOrigin : null),
    fetch: fetchFor as unknown as typeof fetch,
    verifier: { executable: "test-helper", env: {} },
    log: vi.fn(),
    platform: "darwin",
    reservationTtlMs: 2_000,
    now: () => nowMs,
  });
  const detach = capture.attach(contents);

  const request = (overrides: Partial<DisplayMediaRequestHandlerHandlerRequest> = {}) =>
    new Promise<Streams>((resolve) =>
      handler!(
        {
          frame: mainFrame,
          securityOrigin: `${DESKTOP_APP_ORIGIN}/`,
          videoRequested: true,
          audioRequested: false,
          userGesture: true,
          ...overrides,
        },
        resolve,
      ),
    );

  // 1. Without an active reservation, display media is rejected and no console request is made.
  expect(capture.isReservationActive()).toBe(false);
  expect(await request()).toEqual({});
  expect(fetchFor).not.toHaveBeenCalled();

  // 2. Unmanaged/remote targets cannot prepare a capture reservation.
  expect(await capture.prepare({ target: "remote-1", windowId: "selection-1" })).toEqual({ ok: false, reason: "unavailable" });
  expect(capture.isReservationActive()).toBe(false);

  // 3. Hard-denied macOS screen recording publishes permission reason and refuses without reserving.
  mocks.mediaAccess.mockReturnValueOnce("denied").mockReturnValueOnce("denied");
  expect(await capture.prepare({ target: "home", windowId: "selection-1" })).toEqual({
    ok: false,
    reason: "screen-recording-permission",
  });
  expect(capture.isReservationActive()).toBe(false);
  expect(fetchFor.mock.calls.map(([url]) => url)).toEqual([`${origin}${DESKTOP_SCREEN_PERMISSION_PATH}`]);
  fetchFor.mockClear();

  // 4. Prepared one-shot reservation succeeds for own mainFrame + fleet-desktop://app + video-only,
  //    publishes screen permission, reads target twice, verifies window identity before & after,
  //    and immediately consumes the reservation so a second request is rejected.
  expect(await capture.prepare({ target: "home", windowId: "selection-1" })).toEqual({ ok: true, expiresInMs: 2_000 });
  expect(capture.isReservationActive()).toBe(true);
  expect(await request()).toEqual({ video: { id: "window:42:0", name: "Test" } });
  expect(capture.isReservationActive()).toBe(false);
  expect(fetchFor.mock.calls.map(([url]) => url)).toEqual(
    [DESKTOP_SCREEN_PERMISSION_PATH, DESKTOP_COMPUTER_CAPTURE_PATH, DESKTOP_COMPUTER_CAPTURE_PATH].map((route) => `${origin}${route}`),
  );
  expect(await request()).toEqual({});

  // 5. Rejects non-app origin, non-app-document mainFrame (/s/ relay & detached), subframe, and audio requests (consuming the reservation).
  await capture.prepare({ target: "home", windowId: "selection-1" });
  expect(await request({ securityOrigin: "https://remote.example" })).toEqual({});
  expect(capture.isReservationActive()).toBe(false);

  await capture.prepare({ target: "home", windowId: "selection-1" });
  (mainFrame as { url: string }).url = `${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil`;
  expect(await request()).toEqual({});
  expect(capture.isReservationActive()).toBe(false);
  (mainFrame as { url: string }).url = `${DESKTOP_APP_ORIGIN}/index.html`;

  await capture.prepare({ target: "home", windowId: "selection-1" });
  expect(await request({ frame: subFrame })).toEqual({});
  expect(capture.isReservationActive()).toBe(false);

  await capture.prepare({ target: "home", windowId: "selection-1" });
  expect(await request({ audioRequested: true })).toEqual({});
  expect(capture.isReservationActive()).toBe(false);

  // 6. Rejects expired reservation and explicitly cleared reservation.
  await capture.prepare({ target: "home", windowId: "selection-1" });
  nowMs += 2_000;
  expect(capture.isReservationActive()).toBe(false);
  expect(await request()).toEqual({});

  await capture.prepare({ target: "home", windowId: "selection-1" });
  expect(capture.clear()).toEqual({ ok: true });
  expect(capture.isReservationActive()).toBe(false);
  expect(await request()).toEqual({});

  // 7. Rejects selection mismatch (reserved windowId vs console target) and helper mismatch.
  await capture.prepare({ target: "home", windowId: "selection-other" });
  expect(await request()).toEqual({});

  mocks.verifyIdentity.mockReturnValueOnce("mismatch");
  await capture.prepare({ target: "home", windowId: "selection-1" });
  expect(await request()).toEqual({});

  // 8. Revokes an in-flight capture if target changes or managed origin disappears mid-flight.
  await capture.prepare({ target: "home", windowId: "selection-1" });
  mocks.getSources.mockImplementationOnce(async () => {
    servedTarget = { ...servedTarget, id: "selection-2" };
    return [{ id: "window:42:0" }];
  });
  expect(await request()).toEqual({});
  servedTarget = { ...servedTarget, id: "selection-1" };

  await capture.prepare({ target: "home", windowId: "selection-1" });
  mocks.getSources.mockImplementationOnce(async () => {
    currentOrigin = null;
    return [{ id: "window:42:0" }];
  });
  expect(await request()).toEqual({});

  // 9. Detach clears the session display media handler and aborts any in-flight capture.
  currentOrigin = origin;
  await capture.prepare({ target: "home", windowId: "selection-1" });
  mocks.getSources.mockImplementationOnce(async () => {
    detach();
    return [{ id: "window:42:0" }];
  });
  expect(await request()).toEqual({});
  expect(handler).toBeNull();
  capture.dispose();
});
