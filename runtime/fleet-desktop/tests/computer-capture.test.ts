import { PassThrough } from "node:stream";
import type { DisplayMediaRequestHandlerHandlerRequest, Streams, WebContents, WebFrameMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { DESKTOP_COMPUTER_CAPTURE_PATH, DESKTOP_SCREEN_PERMISSION_PATH } from "@fleet-console/protocol/desktop";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import {
  createOwnScreenComputerCapture,
  DEFAULT_CAPTURE_IN_FLIGHT_TIMEOUT_MS,
  DEFAULT_CAPTURE_RESERVATION_TTL_MS,
} from "../src/computer-capture.js";

interface MockExecFileOptions {
  readonly signal?: AbortSignal;
  readonly timeout?: number;
}
type MockExecFileFinish = (error: Error | null, stdout: string) => void;

const mocks = vi.hoisted(() => ({
  getSources: vi.fn(),
  mediaAccess: vi.fn(() => "granted"),
  verifyIdentity: vi.fn<() => "matches" | "mismatch">(() => "matches"),
  execFileImpl: null as ((options: MockExecFileOptions, finish: MockExecFileFinish) => void) | null,
}));
vi.mock("electron", () => ({
  desktopCapturer: { getSources: mocks.getSources },
  systemPreferences: { getMediaAccessStatus: mocks.mediaAccess },
  shell: {},
}));
vi.mock("node:child_process", () => ({
  execFile: (_executable: string, _args: string[], options: MockExecFileOptions, finish: MockExecFileFinish) => {
    if (mocks.execFileImpl) {
      mocks.execFileImpl(options, finish);
    } else {
      queueMicrotask(() => finish(null, JSON.stringify({ version: 1, ok: true, result: { identity: mocks.verifyIdentity() } })));
    }
    return { stdin: new PassThrough() };
  },
}));

afterEach(() => {
  vi.useRealTimers();
  mocks.getSources.mockReset();
  mocks.mediaAccess.mockReset();
  mocks.mediaAccess.mockReturnValue("granted");
  mocks.verifyIdentity.mockReset();
  mocks.verifyIdentity.mockReturnValue("matches");
  mocks.execFileImpl = null;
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

it("applies reservation TTL only until claim, allows a 6s cold helper run, aborts past the in-flight cap, and rejects late arrivals", async () => {
  vi.useFakeTimers();
  const origin = "http://127.0.0.1:4680";
  const mainFrame = { url: `${DESKTOP_APP_ORIGIN}/index.html` } as WebFrameMain;
  let handler: ((request: DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Streams) => void) => void) | null = null;
  const contents = {
    mainFrame,
    session: {
      setDisplayMediaRequestHandler: (next: typeof handler) => {
        handler = next;
      },
    },
  } as unknown as WebContents;

  const servedTarget = { id: "selection-1", pid: 1, windowId: 42, processStartedAt: 1_767_225_600_000, title: "Cold Win" };
  const fetchFor = vi.fn(async (input: string) =>
    input.endsWith(DESKTOP_SCREEN_PERMISSION_PATH)
      ? new Response(null, { status: 204 })
      : Response.json({ target: servedTarget }),
  );
  mocks.getSources.mockResolvedValue([{ id: "window:42:0" }]);
  const logs: string[] = [];

  const capture = createOwnScreenComputerCapture({
    resolveManagedOrigin: (target) => (target === "home" ? origin : null),
    fetch: fetchFor as unknown as typeof fetch,
    verifier: { executable: "fleet-computer-use.exe", env: {} },
    log: (message) => logs.push(message),
    platform: "win32",
  });
  capture.attach(contents);

  const request = () =>
    new Promise<Streams>((resolve) =>
      handler!(
        {
          frame: mainFrame,
          securityOrigin: `${DESKTOP_APP_ORIGIN}/`,
          videoRequested: true,
          audioRequested: false,
          userGesture: true,
        },
        resolve,
      ),
    );

  // 1. After claim, a 6s cold helper verification (exceeding the 5s reservation arrival TTL) succeeds,
  //    both pre- and post-verification run inside the request, and a concurrent 2nd request cannot hijack or abort it.
  const helperDelays = [6_000, 250];
  const observedTimeouts: Array<number | undefined> = [];
  mocks.execFileImpl = (options, finish) => {
    observedTimeouts.push(options.timeout);
    const delay = helperDelays.shift() ?? 0;
    const timer = setTimeout(() => {
      finish(null, JSON.stringify({ version: 1, ok: true, result: { identity: "matches" } }));
    }, delay);
    options.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      finish(new Error("aborted"), "");
    }, { once: true });
  };

  expect(await capture.prepare({ target: "home", windowId: "selection-1" })).toEqual({
    ok: true,
    expiresInMs: DEFAULT_CAPTURE_RESERVATION_TTL_MS,
  });
  await vi.advanceTimersByTimeAsync(500);
  const coldCapturePromise = request();
  await vi.advanceTimersByTimeAsync(DEFAULT_CAPTURE_RESERVATION_TTL_MS);

  // Now at t = 5,500ms (past the 5s arrival TTL): still active in-flight, and a 2nd request is rejected without aborting #1.
  expect(capture.isReservationActive()).toBe(true);
  expect(await request()).toEqual({});

  await vi.advanceTimersByTimeAsync(1_500);
  expect(await coldCapturePromise).toEqual({ video: { id: "window:42:0", name: "Cold Win" } });
  expect(observedTimeouts).toHaveLength(2);
  expect(observedTimeouts[0]).toBeGreaterThanOrEqual(6_000);
  expect(capture.isReservationActive()).toBe(false);

  // 2. A claimed request that exceeds the in-flight cap (20s) is aborted and rejected.
  let hungSignal: AbortSignal | undefined;
  mocks.execFileImpl = (options, finish) => {
    hungSignal = options.signal;
    options.signal?.addEventListener("abort", () => {
      finish(new Error("aborted"), "");
    }, { once: true });
  };
  logs.length = 0;
  await capture.prepare({ target: "home", windowId: "selection-1" });
  let capSettled: Streams | null = null;
  const capPromise = request().then((streams) => {
    capSettled = streams;
    return streams;
  });
  await vi.advanceTimersByTimeAsync(DEFAULT_CAPTURE_IN_FLIGHT_TIMEOUT_MS - 1);
  expect(capSettled).toBeNull();
  expect(hungSignal?.aborted).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  expect(await capPromise).toEqual({});
  expect(hungSignal?.aborted).toBe(true);
  expect(capture.isReservationActive()).toBe(false);
  expect(logs.some((line) => line.includes("in-flight timeout"))).toBe(true);

  // 3. Explicit clear() during an in-flight slow helper aborts it and rejects immediately.
  let clearedSignal: AbortSignal | undefined;
  mocks.execFileImpl = (options, finish) => {
    clearedSignal = options.signal;
    options.signal?.addEventListener("abort", () => {
      finish(new Error("aborted"), "");
    }, { once: true });
  };
  await capture.prepare({ target: "home", windowId: "selection-1" });
  const clearedPromise = request();
  await vi.advanceTimersByTimeAsync(1_000);
  capture.clear();
  expect(await clearedPromise).toEqual({});
  expect(clearedSignal?.aborted).toBe(true);
  expect(capture.isReservationActive()).toBe(false);

  // 4. An unclaimed reservation expires at the 5s arrival TTL; late requests are rejected with zero Console/helper calls.
  fetchFor.mockClear();
  let lateHelperCalls = 0;
  mocks.execFileImpl = (_options, finish) => {
    lateHelperCalls += 1;
    finish(null, JSON.stringify({ version: 1, ok: true, result: { identity: "matches" } }));
  };
  await capture.prepare({ target: "home", windowId: "selection-1" });
  await vi.advanceTimersByTimeAsync(DEFAULT_CAPTURE_RESERVATION_TTL_MS);
  expect(capture.isReservationActive()).toBe(false);
  expect(await request()).toEqual({});
  expect(fetchFor).not.toHaveBeenCalled();
  expect(lateHelperCalls).toBe(0);

  capture.dispose();
});

it("resolves exact windowId from multi-target snapshots, overlaps in-flight verifications safely, and rejects colliding unclaimed prepares", async () => {
  const origin = "http://127.0.0.1:4681";
  const mainFrame = { url: `${DESKTOP_APP_ORIGIN}/index.html` } as WebFrameMain;
  let handler: ((request: DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Streams) => void) => void) | null = null;
  const contents = {
    mainFrame,
    session: {
      setDisplayMediaRequestHandler: (next: typeof handler) => {
        handler = next;
      },
    },
  } as unknown as WebContents;

  const targetA = { id: "sel-a", pid: 10, windowId: 101, processStartedAt: 1_767_225_600_000, title: "Alpha" };
  const targetB = { id: "sel-b", pid: 20, windowId: 202, processStartedAt: 1_767_225_700_000, title: "Beta" };
  let servedTargets = [targetA, targetB];
  const fetchFor = vi.fn(async (input: string) =>
    input.endsWith(DESKTOP_SCREEN_PERMISSION_PATH)
      ? new Response(null, { status: 204 })
      : Response.json({ targets: servedTargets, target: null }),
  );
  mocks.getSources.mockResolvedValue([{ id: "window:101:0" }, { id: "window:202:0" }]);

  const capture = createOwnScreenComputerCapture({
    resolveManagedOrigin: (target) => (target === "home" ? origin : null),
    fetch: fetchFor as unknown as typeof fetch,
    verifier: { executable: "test-helper", env: {} },
    log: vi.fn(),
    platform: "win32",
    reservationTtlMs: 2_000,
  });
  capture.attach(contents);

  const request = () =>
    new Promise<Streams>((resolve) =>
      handler!(
        {
          frame: mainFrame,
          securityOrigin: `${DESKTOP_APP_ORIGIN}/`,
          videoRequested: true,
          audioRequested: false,
          userGesture: true,
        },
        resolve,
      ),
    );

  // 1. Overlapping unclaimed prepare is rejected without overwriting the first reservation.
  expect(await capture.prepare({ target: "home", windowId: "sel-a" })).toEqual({ ok: true, expiresInMs: 2_000 });
  expect(await capture.prepare({ target: "home", windowId: "sel-b" })).toEqual({ ok: false, reason: "unavailable" });

  // 2. Once sel-a is claimed and in-flight, sel-b can be prepared and claimed concurrently without aborting sel-a.
  const releaseFirstVerify: Array<() => void> = [];
  mocks.execFileImpl = (_options, finish) => {
    releaseFirstVerify.push(() => finish(null, JSON.stringify({ version: 1, ok: true, result: { identity: "matches" } })));
  };
  const promiseA = request();
  expect(await capture.prepare({ target: "home", windowId: "sel-b" })).toEqual({ ok: true, expiresInMs: 2_000 });
  const promiseB = request();
  await vi.waitFor(() => expect(releaseFirstVerify.length).toBeGreaterThanOrEqual(2));
  while (releaseFirstVerify.length > 0) releaseFirstVerify.shift()!();
  // Second verification pass for both A and B.
  await vi.waitFor(() => expect(releaseFirstVerify.length).toBeGreaterThanOrEqual(2));
  while (releaseFirstVerify.length > 0) releaseFirstVerify.shift()!();
  expect(await promiseA).toEqual({ video: { id: "window:101:0", name: "Alpha" } });
  expect(await promiseB).toEqual({ video: { id: "window:202:0", name: "Beta" } });
  expect(capture.isReservationActive()).toBe(false);

  // 3. Removing sel-a mid-flight rejects sel-a while sel-b remains capturable.
  mocks.execFileImpl = null;
  await capture.prepare({ target: "home", windowId: "sel-a" });
  mocks.getSources.mockImplementationOnce(async () => {
    servedTargets = [targetB];
    return [{ id: "window:101:0" }, { id: "window:202:0" }];
  });
  expect(await request()).toEqual({});

  await capture.prepare({ target: "home", windowId: "sel-b" });
  expect(await request()).toEqual({ video: { id: "window:202:0", name: "Beta" } });

  capture.dispose();
});
