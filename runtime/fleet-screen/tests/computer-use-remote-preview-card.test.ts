// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  bindActiveServerForTest,
  bindTestStorage,
  createFakeManagedConsoleControls,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import type { ManagedConsoleControls } from "../slots/index.js";

/** 콘솔 SSE 채널을 손으로 흘린다 — 서버가 어느 화면에 무엇을 보내는지는 서버 테스트가 고정한다. */
const channels = new Map<string, Set<(payload: unknown) => void>>();
vi.mock("../core/client/src/integration/objective-records-sse.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/integration/objective-records-sse.js")>();
  return {
    ...actual,
    subscribeConsoleChannel: (channel: string, listener: (payload: unknown) => void) => {
      const set = channels.get(channel) ?? new Set();
      set.add(listener);
      channels.set(channel, set);
      return () => { set.delete(listener); };
    },
    subscribeConsoleReconnect: () => () => undefined,
  };
});
const emit = (channel: string, payload: unknown) => { for (const listener of channels.get(channel) ?? []) listener(payload); };

const {
  ComputerScreenShare,
  ComputerScreenShareCards,
  ComputerScreenShareProvider,
  useObjectivesToolUse,
  useStopComputerUseOperator,
} = await import("../features/computer-use/client/computer-screen-share.js");
const { resolveCommodoreShareSpeaker } = await import("../features/commodore/client/commodore-conversation.js");
const { useRemoteCaptures } = await import("../features/computer-use/client/use-remote-captures.js");
const { COMPUTER_USE_STOP_OPERATOR_PATH } = await import("@fleet-console/protocol/features/computer-use/shared/status");
const { DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH, DESKTOP_REMOTE_PREVIEW_FRAME_PATH, REMOTE_PREVIEW_FRAME_PATH, REMOTE_PREVIEW_STATE_EVENT, REMOTE_PREVIEW_STATE_PATH, REMOTE_PREVIEW_VIEWERS_EVENT } = await import("@fleet-console/protocol/features/computer-use/shared/remote-preview");
const { encodeRemoteStreamPacket, decodeRemoteStreamPacket } = await import("@fleet-console/protocol/foundation/remote-stream/wire");
const { createRemoteStreamTargetSession } = await import("../foundation/remote-stream/index.js");

const target = { id: "target-1", ownerKind: "commodore", objectiveId: null, commodoreId: "commodore-1", actor: "commodore-1" };
type FakeStreamSocket = ReturnType<typeof createFakeStreamSocket>;
let fetchMock: ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<Response>>>;
let objectUrls = 0;
let activeStreamSockets: FakeStreamSocket[] = [];
let streamSeqByTarget = new Map<string, number>();
/** 1회 상태 읽기의 응답 — 없으면 로컬 화면처럼 404다. */
let initialState: ((signal?: AbortSignal) => Promise<Response>) | null = null;
const mounted: (() => void)[] = [];
let testStorage: BoundTestStorage | null = null;
let boundServer: ServerStore | null = null;
let unbindServer: (() => void) | null = null;

function createFakeStreamSocket() {
  const sentControls: unknown[] = [];
  let readyState: 0 | 1 | 2 | 3 = 1;
  const sock = {
    get readyState() { return readyState; },
    onmessage: null as ((event: { readonly data: string | ArrayBuffer }) => void) | null,
    onclose: null as ((event: { readonly code: number; readonly reason: string }) => void) | null,
    onerror: null as (() => void) | null,
    sentControls,
    send(data: string | ArrayBufferLike | ArrayBufferView) {
      if (typeof data === "string") return;
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      const decoded = decodeRemoteStreamPacket(bytes);
      if (decoded.ok && decoded.packet.kind === "control") {
        sentControls.push(decoded.packet.message);
      }
    },
    close(code = 1000, reason = "") {
      if (readyState === 3) return;
      readyState = 3;
      this.onclose?.({ code, reason });
    },
    pushPacket(packet: Parameters<typeof encodeRemoteStreamPacket>[0]) {
      const encoded = encodeRemoteStreamPacket(packet);
      const ab = new ArrayBuffer(encoded.byteLength);
      new Uint8Array(ab).set(encoded);
      this.onmessage?.({ data: ab });
    },
    pushJpeg(targetId: string, width = 640, height = 360, epoch = 1) {
      const seq = (streamSeqByTarget.get(targetId) ?? 0) + 1;
      streamSeqByTarget.set(targetId, seq);
      this.pushPacket({
        kind: "jpeg",
        header: {
          channel: "computer-use",
          targetId,
          streamEpoch: epoch,
          seq,
          capturedAtMs: Date.now(),
          width,
          height,
        },
        data: new Uint8Array([0xff, 0xd8, 0xff, seq & 0xff, 0xd9]),
      });
    },
  };
  return sock;
}

beforeEach(() => {
  testStorage = bindTestStorage();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  channels.clear();
  activeStreamSockets = [];
  streamSeqByTarget = new Map();
  objectUrls = 0;
  initialState = null;
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input);
    if (path.startsWith(REMOTE_PREVIEW_STATE_PATH) && initialState) return initialState(init?.signal ?? undefined);
    return new Response(JSON.stringify({}), { status: 404 });
  });
  const conn = createFakeServerConnection({
    id: "srv-home",
    kind: "home",
    status: "open",
    onRequest: (path, init) => fetchMock(path, init),
    onSocket: (kind) => {
      if (kind === "remote-stream") {
        const socket = createFakeStreamSocket();
        activeStreamSockets.push(socket);
        return { socket: socket as never, grant: { role: "viewer" } };
      }
      throw new Error(`Unexpected socket kind: ${kind}`);
    },
  });
  boundServer = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  unbindServer = bindActiveServerForTest(boundServer);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
    drawImage: vi.fn(),
    clearRect: vi.fn(),
  }) as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => `blob:frame-${++objectUrls}`, revokeObjectURL: () => undefined }));
});
afterEach(() => {
  for (const cleanup of mounted.splice(0)) cleanup();
  unbindServer?.();
  unbindServer = null;
  boundServer?.dispose();
  boundServer = null;
  testStorage?.unbind();
  testStorage = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const jpegResponse = () => async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { "content-type": "image/jpeg" } });

async function mount(options?: { readonly managed?: ManagedConsoleControls | null; readonly connectionId?: string | null }) {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  mounted.push(() => { act(() => root.unmount()); node.remove(); });
  await act(async () => {
    root.render(createElement(
      ComputerScreenShareProvider,
      {
        ...(options?.managed !== undefined ? { managed: options.managed } : {}),
        ...(options?.connectionId !== undefined ? { connectionId: options.connectionId } : {}),
        children: createElement(ComputerScreenShare, { commodoreId: "commodore-1" }),
      },
    ));
  });
  return node;
}
const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

it("shows the remote stream canvas in the host card's place with a fixed name and no status text while frames arrive", async () => {
  const node = await mount();
  expect(node.querySelector(".computer-screen-share")).toBeNull();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: true }); });
  await flush();
  expect(activeStreamSockets).toHaveLength(1);
  await act(async () => { activeStreamSockets[0]!.pushJpeg("target-1"); });
  await flush();
  const card = node.querySelector<HTMLElement>(".computer-screen-share.is-remote")!;
  expect(card.getAttribute("aria-label")).toBe("Preview of the selected window on the host");
  expect(card.querySelector("canvas.computer-screen-share-still:not(.is-empty)")).not.toBeNull();
  expect(card.querySelector("img")).toBeNull();
  expect(card.querySelector("video")).toBeNull();
  // 정상일 때는 갱신 시각·상태 문구를 띄우지 않는다.
  expect(card.querySelector(".computer-screen-share-stale")).toBeNull();
  expect(card.querySelector('[role="status"]')?.textContent).toBe("");
  expect(fetchMock.mock.calls.some(([path]) => String(path).startsWith(DESKTOP_REMOTE_PREVIEW_FRAME_PATH))).toBe(false);
  expect(fetchMock.mock.calls.some(([path]) => String(path).startsWith(REMOTE_PREVIEW_FRAME_PATH))).toBe(false);
});

it("keeps the last rendered canvas through a network delay and names the elapsed seconds after five, announcing it once", async () => {
  const node = await mount();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: true }); });
  await flush();
  await act(async () => { activeStreamSockets[0]!.pushJpeg("target-1"); });
  await flush();
  await act(async () => { activeStreamSockets[0]!.close(1006, "dropped"); });
  await flush(4000);
  expect(node.querySelector(".computer-screen-share-stale")).toBeNull();
  await flush(2500);
  const card = node.querySelector<HTMLElement>(".computer-screen-share")!;
  expect(card.querySelector("canvas.computer-screen-share-still:not(.is-empty)")).not.toBeNull();
  expect(node.querySelector(".computer-screen-share-stale")?.textContent).toContain("No new preview in the last 6 seconds.");
  const announced = card.querySelector('[role="status"]')!.textContent;
  expect(announced).toMatch(/^No new preview in the last \d+ seconds\.$/u);
  await flush(2000);
  // 화면의 초수는 늘지만 스크린리더 알림은 처음 한 번 그대로다.
  expect(node.querySelector(".computer-screen-share-stale")?.textContent).toContain("No new preview in the last 8 seconds.");
  expect(card.querySelector('[role="status"]')!.textContent).toBe(announced);
});

it("starts the delay count from the wait when no first still arrives, instead of leaving an empty card", async () => {
  const node = await mount();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: true }); });
  await flush();
  expect(node.querySelector(".computer-screen-share-still.is-empty")).not.toBeNull();
  expect(node.querySelector(".computer-screen-share")!.textContent).toBe("");
  await flush(5500);
  expect(node.querySelector(".computer-screen-share-stale")?.textContent).toContain("No new preview in the last 5 seconds.");
});

it("clears the previous frame at once when target access is revoked, without claiming the host turned previews off", async () => {
  const node = await mount();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: true }); });
  await flush();
  await act(async () => { activeStreamSockets[0]!.pushJpeg("target-1"); });
  await flush();
  expect(node.querySelector("canvas.computer-screen-share-still:not(.is-empty)")).not.toBeNull();
  await act(async () => {
    activeStreamSockets[0]!.pushPacket({
      kind: "control",
      message: { type: "error", code: "unauthorized", channel: "computer-use", targetId: "target-1" },
    });
  });
  await flush();
  expect(node.querySelector(".computer-screen-share img")).toBeNull();
  expect(node.querySelector(".computer-screen-share-still.is-empty")).not.toBeNull();
  expect(node.textContent).not.toContain("Remote preview is off in the host settings.");
});

it("says the host turned previews off only from the server state, and removes the card when use ends", async () => {
  const node = await mount();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: true }); });
  await flush();
  await act(async () => { activeStreamSockets[0]!.pushJpeg("target-1"); });
  await flush();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: false }); });
  await flush();
  const card = node.querySelector(".computer-screen-share")!;
  expect(card.textContent).toBe("Remote preview is off in the host settings.");
  expect(card.querySelector("canvas")).toBeNull();
  expect(card.querySelector("img")).toBeNull();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target: null, sending: false }); });
  await flush();
  expect(node.querySelector(".computer-screen-share")).toBeNull();
});

it("on the host Desktop, forwards the existing window track to remoteStreamSender without HTTP JPEG POSTs and shows the remote badge", async () => {
  const track = { readyState: "live", addEventListener: vi.fn(), stop: vi.fn(), getSettings: () => ({ width: 1440, height: 900 }) };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  const captureWindow = vi.fn(async () => ({ ok: true as const, stream }));
  const syncComputerTargets = vi.fn();
  const managed = {
    ...createFakeManagedConsoleControls(["srv-home"]),
    captureWindow,
    remoteStreamSender: { syncComputerTargets },
  };
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  const node = await mount({ managed, connectionId: "srv-home" });
  await act(async () => { emit("computer-capture:state", { target: { ...target, title: "Fixture" } }); });
  await flush();
  expect(captureWindow).toHaveBeenCalledTimes(1);
  expect(syncComputerTargets).toHaveBeenLastCalledWith("srv-home", [
    { targetId: "target-1", stream, offscreen: false },
  ]);
  const card = node.querySelector(".computer-screen-share")!;
  expect(card.getAttribute("aria-label")).toBe("Live screen preview");
  expect(card.querySelector<HTMLVideoElement>("video")?.srcObject).toBe(stream);
  expect(card.querySelector(".computer-screen-share-remote")).toBeNull();

  await act(async () => { emit(REMOTE_PREVIEW_VIEWERS_EVENT, { count: 1 }); });
  await flush(2100);
  expect(node.querySelector(".computer-screen-share-remote")?.textContent).toContain("Sharing with a remote device");
  const uploads = () => fetchMock.mock.calls.filter(([path]) => String(path).startsWith(DESKTOP_REMOTE_PREVIEW_FRAME_PATH));
  expect(uploads()).toHaveLength(0);
  // 새 캡처를 열지 않는다 — 이미 받은 창 트랙만 송신 포트로 전달한다.
  expect(captureWindow).toHaveBeenCalledTimes(1);

  await act(async () => { emit(REMOTE_PREVIEW_VIEWERS_EVENT, { count: 0 }); });
  await flush(1000);
  expect(uploads()).toHaveLength(0);
  expect(node.querySelector(".computer-screen-share-remote")).toBeNull();
});

it("uses a local offscreen still only while the host card is visible and delegates remote offscreen streaming to remoteStreamSender", async () => {
  const track = { readyState: "live", addEventListener: vi.fn(), stop: vi.fn(), getSettings: () => ({ width: 480, height: 300 }) };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  const captureWindow = vi.fn(async () => ({ ok: true as const, stream }));
  const syncComputerTargets = vi.fn();
  const managed = {
    ...createFakeManagedConsoleControls(["srv-home"]),
    captureWindow,
    remoteStreamSender: { syncComputerTargets },
  };
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  let setInView: (visible: boolean) => void = () => undefined;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) {
      setInView = (isIntersecting) => callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    disconnect() {}
  });
  const original = fetchMock.getMockImplementation()!;
  let frameAvailable = true;
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => path.startsWith(DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH)
    ? frameAvailable ? jpegResponse()() : new Response(null, { status: 204 })
    : original(path, init));
  const requests = (prefix: string) => fetchMock.mock.calls.filter(([path]) => String(path).startsWith(prefix));
  const stills = () => requests(DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH);
  const uploads = () => requests(DESKTOP_REMOTE_PREVIEW_FRAME_PATH);
  const node = await mount({ managed, connectionId: "srv-home" });
  Object.defineProperties(node, { clientWidth: { value: 1200 }, clientHeight: { value: 800 } });
  const setOffscreen = (offscreen: boolean) => act(async () => { emit("computer-capture:state", { target: { ...target, title: "Fixture", offscreen } }); });
  await setOffscreen(true);
  await flush(2000);
  expect(stills()).toHaveLength(0);
  expect(captureWindow).not.toHaveBeenCalled();
  expect(syncComputerTargets).toHaveBeenLastCalledWith("srv-home", [
    { targetId: "target-1", stream: null, offscreen: true },
  ]);

  await act(async () => { setInView(true); });
  await flush();
  expect(node.querySelector(".computer-screen-share img")?.getAttribute("src")).toBe("blob:frame-1");
  expect(stills()[0]).toEqual([`${DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH}?target=target-1`, expect.objectContaining({ method: "POST" })]);
  expect(uploads()).toHaveLength(0);
  expect(captureWindow).not.toHaveBeenCalled();

  frameAvailable = false;
  await flush(1000);
  expect(stills()).toHaveLength(2);
  expect(node.querySelector(".computer-screen-share img")?.getAttribute("src")).toBe("blob:frame-1");
  frameAvailable = true;

  await act(async () => { setInView(false); });
  const stopped = stills().length;
  await flush(2000);
  expect(stills()).toHaveLength(stopped);
  expect(node.querySelector(".computer-screen-share img")).toBeNull();

  // 원격 시청자가 있어도 화면 쪽 오프스크린 폴러나 JPEG POST를 돌리지 않는다(Desktop 송신기 책임).
  await act(async () => { emit(REMOTE_PREVIEW_VIEWERS_EVENT, { count: 1 }); });
  await flush(1000);
  expect(stills()).toHaveLength(stopped);
  expect(uploads()).toHaveLength(0);
  expect(captureWindow).not.toHaveBeenCalled();

  await act(async () => { emit(REMOTE_PREVIEW_VIEWERS_EVENT, { count: 0 }); });
  await setOffscreen(false);
  await flush();
  expect(captureWindow).toHaveBeenCalledTimes(1);
  const restored = node.querySelector<HTMLVideoElement>(".computer-screen-share video")!;
  expect(restored.srcObject).toBe(stream);
  await setOffscreen(true);
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(node.querySelector(".computer-screen-share video")).toBeNull();
  expect(captureWindow).toHaveBeenCalledTimes(1);
});

it("recovers a preview that was already running when the screen subscribed after the stream's first state frame", async () => {
  // 스트림의 첫 상태 프레임은 이 화면이 구독하기 전에 지나갔다 — 채널은 다시 보내지 않는다.
  initialState = async () => new Response(JSON.stringify({ target, sending: true }), { status: 200, headers: { "content-type": "application/json" } });
  const node = await mount();
  await flush();
  await act(async () => { activeStreamSockets[0]!.pushJpeg("target-1"); });
  await flush();
  expect(node.querySelector(".computer-screen-share.is-remote canvas.computer-screen-share-still:not(.is-empty)")).not.toBeNull();
});

it("does not let a late initial read undo a newer state that the stream already delivered", async () => {
  let answer: (response: Response) => void = () => undefined;
  initialState = () => new Promise<Response>((resolve) => { answer = resolve; });
  const node = await mount();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target: null, sending: false }); });
  await act(async () => { answer(new Response(JSON.stringify({ target, sending: true }), { status: 200, headers: { "content-type": "application/json" } })); });
  await flush();
  expect(node.querySelector(".computer-screen-share")).toBeNull();
});

it("says the window is minimized instead of leaving the offscreen card blank, only while the host reports it minimized", async () => {
  const track = { readyState: "live", addEventListener: vi.fn(), stop: vi.fn(), getSettings: () => ({ width: 480, height: 300 }) };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  const captureWindow = vi.fn(async () => ({ ok: true as const, stream }));
  const managed = { ...createFakeManagedConsoleControls(["srv-home"]), captureWindow };
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { queueMicrotask(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
    observe() {}
    disconnect() {}
  });
  const original = fetchMock.getMockImplementation()!;
  // 최소화된 창은 정지 화면이 없다 — 서버는 204로 답한다.
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => path.startsWith(DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH) ? new Response(null, { status: 204 }) : original(path, init));
  const node = await mount({ managed, connectionId: "srv-home" });
  const setState = (state: { offscreen: boolean; minimized?: boolean }) => act(async () => { emit("computer-capture:state", { target: { ...target, title: "Fixture", ...state } }); });
  const note = () => node.querySelector(".computer-screen-share-still.is-minimized");

  // 다른 데스크톱 등 최소화가 아닌 빈 장은 예전처럼 문구 없이 자리만 지킨다.
  await setState({ offscreen: true });
  await flush(1000);
  expect(node.querySelector(".computer-screen-share-still.is-empty")).not.toBeNull();
  expect(note()).toBeNull();

  await setState({ offscreen: true, minimized: true });
  await flush(1000);
  expect(note()?.getAttribute("role")).toBe("status");
  expect(note()?.textContent).toBe("The window is minimized. Restore it to resume the preview.");
  expect(node.querySelector(".computer-screen-share img")).toBeNull();

  await setState({ offscreen: false });
  await flush();
  expect(note()).toBeNull();
  expect(node.querySelector(".computer-screen-share video")).not.toBeNull();
  expect(captureWindow).toHaveBeenCalledTimes(1);
});

it("tells a remote full viewer the host window is minimized instead of counting the delay, and resumes the stream after restore", async () => {
  const node = await mount();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: true }); });
  await flush();
  await act(async () => { activeStreamSockets[0]!.pushJpeg("target-1"); });
  await flush();
  expect(node.querySelector(".computer-screen-share.is-remote canvas.computer-screen-share-still:not(.is-empty)")).not.toBeNull();
  const note = () => node.querySelector(".computer-screen-share.is-remote .computer-screen-share-still.is-minimized");

  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target: { ...target, minimized: true }, sending: true }); });
  // 최소화 동안 호스트는 장을 만들지 못한다 — 지연 문구 대신 호스트 카드와 같은 사유를 말한다.
  await flush(30_000);
  expect(note()?.getAttribute("role")).toBe("status");
  expect(note()?.textContent).toBe("The window is minimized. Restore it to resume the preview.");
  expect(node.querySelector(".computer-screen-share canvas")).toBeNull();
  expect(node.querySelector(".computer-screen-share-stale")).toBeNull();
  expect(node.textContent).not.toContain("No new preview");

  // 복원 — 최소화 동안의 공백을 지연으로 세지 않는다. 지연은 복원한 때부터 다시 센다.
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target, sending: true }); });
  await flush();
  expect(note()).toBeNull();
  expect(node.querySelector(".computer-screen-share-still.is-empty")).not.toBeNull();
  expect(node.querySelector(".computer-screen-share-stale")).toBeNull();
  await flush(4000);
  expect(node.querySelector(".computer-screen-share-stale")).toBeNull();
  await flush(2000);
  expect(node.querySelector(".computer-screen-share-stale")?.textContent).toContain("No new preview in the last 6 seconds.");
});

it("does not show the minimized note while the host turned remote previews off", async () => {
  const node = await mount();
  await act(async () => { emit(REMOTE_PREVIEW_STATE_EVENT, { target: { ...target, minimized: true }, sending: false }); });
  await flush();
  expect(node.querySelector(".computer-screen-share")!.textContent).toBe("Remote preview is off in the host settings.");
});

it("keeps an active capture stream alive across provider re-renders on the ManagedConsoleControls path", async () => {
  HTMLMediaElement.prototype.play = () => Promise.resolve();

  // ManagedConsoleControls slot path: captures via captureWindow, survives target-list updates still containing connectionId, and stops when target leaves.
  const slotTrack = { readyState: "live", addEventListener: vi.fn(), stop: vi.fn(), getSettings: () => ({ width: 1024, height: 768 }) };
  const slotStream = { getTracks: () => [slotTrack], getVideoTracks: () => [slotTrack] } as unknown as MediaStream;
  const baseManaged = createFakeManagedConsoleControls(["srv-home"]);
  const captureWindow = vi.fn(async () => ({ ok: true as const, stream: slotStream }));
  const managed = { ...baseManaged, captureWindow };

  const slotNode = document.createElement("div");
  document.body.append(slotNode);
  const slotRoot = createRoot(slotNode);
  mounted.push(() => { act(() => slotRoot.unmount()); slotNode.remove(); });
  const renderSlot = (tick: number) => act(async () => {
    slotRoot.render(createElement(ComputerScreenShareProvider, {
      managed,
      connectionId: "srv-home",
      children: createElement("div", { "data-tick": tick }, createElement(ComputerScreenShare, { commodoreId: "commodore-1" })),
    }));
  });
  await renderSlot(1);
  await act(async () => { emit("computer-capture:state", { target: { ...target, title: "Slot" } }); });
  await flush();
  expect(captureWindow).toHaveBeenCalledTimes(1);
  expect(captureWindow).toHaveBeenCalledWith("srv-home", "target-1");
  expect(slotNode.querySelector(".computer-screen-share video")).not.toBeNull();

  // Target list updates with another server while srv-home remains managed + provider re-renders -> stream stays live.
  await act(async () => { baseManaged.targets.set(["srv-home", "srv-wsl"]); });
  await renderSlot(2);
  await flush();
  expect(slotTrack.stop).not.toHaveBeenCalled();
  expect(captureWindow).toHaveBeenCalledTimes(1);

  // Removing srv-home from managed targets tears down capture cleanly.
  await act(async () => { baseManaged.targets.set(["srv-wsl"]); });
  await flush();
  expect(slotTrack.stop).toHaveBeenCalledTimes(1);
  expect(slotNode.querySelector(".computer-screen-share")).toBeNull();
});

it("maps ManagedConsoleControls captureWindow permission failures and routes both permission buttons through requestPermission", async () => {
  const baseManaged = createFakeManagedConsoleControls(["srv-home"]);
  const captureWindow = vi.fn(async () => ({ ok: false as const, reason: "screen-recording-permission" as const }));
  const managed = { ...baseManaged, captureWindow };

  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  mounted.push(() => { act(() => root.unmount()); node.remove(); });
  await act(async () => {
    root.render(createElement(ComputerScreenShareProvider, {
      managed,
      connectionId: "srv-home",
      children: createElement(ComputerScreenShare, { commodoreId: "commodore-1" }),
    }));
  });

  // 1. Screen-recording permission failure from captureWindow -> button invokes managed.requestPermission("srv-home", "screen-recording").
  await act(async () => { emit("computer-capture:state", { target: { ...target, title: "Denied" } }); });
  await flush();
  const screenPermButton = node.querySelector<HTMLButtonElement>(".computer-screen-share-retry");
  expect(screenPermButton).not.toBeNull();
  await act(async () => { screenPermButton!.click(); });
  expect(baseManaged.permissionCalls).toEqual([{ target: "srv-home", kind: "screen-recording" }]);
  expect(fetchMock.mock.calls.some(([path]) => String(path).includes("/api/v1/desktop/window/command") || String(path).includes("/api/v1/desktop/screen-permission"))).toBe(false);

  // 2. Accessibility permission unavailability -> button invokes managed.requestPermission("srv-home", "accessibility").
  await act(async () => {
    emit("computer-capture:state", {
      target: null,
      unavailableCommodoreId: "commodore-1",
      unavailableReason: "accessibility_permission_required",
    });
  });
  await flush();
  const axPermButton = node.querySelector<HTMLButtonElement>(".computer-screen-share-retry");
  expect(axPermButton).not.toBeNull();
  await act(async () => { axPermButton!.click(); });
  expect(baseManaged.permissionCalls).toEqual([
    { target: "srv-home", kind: "screen-recording" },
    { target: "srv-home", kind: "accessibility" },
  ]);
  expect(fetchMock.mock.calls.some(([path]) => String(path).includes("/api/v1/desktop/window/command"))).toBe(false);
});

it("mounts and aborts initial remote preview state on timeout or unmount when AbortSignal.any and AbortSignal.timeout are unavailable", async () => {
  const anyDesc = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  const timeoutDesc = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
  const origAdd = AbortSignal.prototype.addEventListener;
  const origRemove = AbortSignal.prototype.removeEventListener;
  const activeListeners = new Map<AbortSignal, Set<EventListenerOrEventListenerObject>>();
  const leakedOnLiveSignals = () =>
    [...activeListeners.entries()].filter(([sig, set]) => !sig.aborted && set.size > 0);

  Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true, writable: true });
  Object.defineProperty(AbortSignal, "timeout", { value: undefined, configurable: true, writable: true });
  AbortSignal.prototype.addEventListener = function (
    this: AbortSignal,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type === "abort") {
      let set = activeListeners.get(this);
      if (!set) {
        set = new Set();
        activeListeners.set(this, set);
      }
      set.add(listener);
    }
    return origAdd.call(this, type, listener, options);
  } as typeof AbortSignal.prototype.addEventListener;
  AbortSignal.prototype.removeEventListener = function (
    this: AbortSignal,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) {
    if (type === "abort") {
      activeListeners.get(this)?.delete(listener);
    }
    return origRemove.call(this, type, listener, options);
  } as typeof AbortSignal.prototype.removeEventListener;

  try {
    // 1. Timeout aborts before unmount, rejecting the in-flight read and cleaning up parent listeners.
    let timeoutSignal: AbortSignal | undefined;
    initialState = (signal) => {
      timeoutSignal = signal;
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
    await mount();
    expect(timeoutSignal).toBeDefined();
    expect(timeoutSignal!.aborted).toBe(false);
    await flush(2999);
    expect(timeoutSignal!.aborted).toBe(false);
    await flush(1);
    expect(timeoutSignal!.aborted).toBe(true);
    expect(timeoutSignal!.reason).toBeInstanceOf(DOMException);
    expect((timeoutSignal!.reason as DOMException).name).toBe("TimeoutError");
    expect(vi.getTimerCount()).toBe(0);
    expect(leakedOnLiveSignals()).toHaveLength(0);
    mounted.pop()!();

    // 2. Unmount aborts before timeout and clears the pending timeout timer and listeners.
    activeListeners.clear();
    let unmountSignal: AbortSignal | undefined;
    initialState = (signal) => {
      unmountSignal = signal;
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
    await mount();
    expect(unmountSignal).toBeDefined();
    await flush(100);
    expect(unmountSignal!.aborted).toBe(false);
    mounted.pop()!();
    await flush(0);
    expect(unmountSignal!.aborted).toBe(true);
    expect((unmountSignal!.reason as { name?: string } | undefined)?.name).not.toBe("TimeoutError");
    expect(vi.getTimerCount()).toBe(0);
    expect(leakedOnLiveSignals()).toHaveLength(0);

    // 3. Settling before either applies initial state and cleans up timers and listeners.
    activeListeners.clear();
    initialState = async () => new Response(JSON.stringify({ target, sending: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const node = await mount();
    await flush(0);
    expect(node.querySelector(".computer-screen-share")?.textContent).toBe("Remote preview is off in the host settings.");
    expect(vi.getTimerCount()).toBe(0);
    expect(leakedOnLiveSignals()).toHaveLength(0);
  } finally {
    AbortSignal.prototype.addEventListener = origAdd;
    AbortSignal.prototype.removeEventListener = origRemove;
    if (anyDesc) Object.defineProperty(AbortSignal, "any", anyDesc);
    if (timeoutDesc) Object.defineProperty(AbortSignal, "timeout", timeoutDesc);
  }
});

it("maps concurrent operators per row without scalar cross-attribution, stops individually via stop-operator, and only refreshes on 404", async () => {
  let stopResponseStatus = 200;
  let refreshedObjectiveUse: unknown = {
    computer: ["obj-2"],
    computerActor: "member-2",
    computerCommodores: [],
    computerOperators: [
      { id: "op-2", objectiveId: "obj-2", commodoreId: null, actor: "member-2", apps: ["Calculator"] },
    ],
    browser: [],
    browserCommodores: [],
    requests: [],
  };
  let deferredRefresh: ((response: Response) => void) | null = null;
  let refreshStartedResolve: (() => void) | null = null;
  let refreshStarted: Promise<void> | null = null;
  let holdNextRefresh = false;
  let objectiveUseFetches = 0;
  fetchMock.mockImplementation(async (input: string) => {
    const path = String(input);
    if (path === "/api/v1/objective-use") {
      objectiveUseFetches += 1;
      if (holdNextRefresh) {
        holdNextRefresh = false;
        return new Promise<Response>((resolve) => {
          deferredRefresh = resolve;
          refreshStartedResolve?.();
        });
      }
      return new Response(JSON.stringify(refreshedObjectiveUse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path === COMPUTER_USE_STOP_OPERATOR_PATH) {
      return new Response(JSON.stringify(stopResponseStatus === 404 ? { error: "not_found" } : { ok: true }), {
        status: stopResponseStatus,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  let row1Use: ReturnType<typeof useObjectivesToolUse> = null;
  let row2Use: ReturnType<typeof useObjectivesToolUse> = null;
  let stopOp: ((id: string) => Promise<void>) | null = null;
  function Probe() {
    row1Use = useObjectivesToolUse(["obj-1", "member-1"]);
    row2Use = useObjectivesToolUse(["obj-2", "member-2"]);
    stopOp = useStopComputerUseOperator();
    return createElement("div", {
      "data-row1": row1Use?.operators?.map((op) => `${op.actor}:${op.apps.join(",")}`).join("|") ?? "",
      "data-row2": row2Use?.operators?.map((op) => `${op.actor}:${op.apps.join(",")}`).join("|") ?? "",
    });
  }

  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  mounted.push(() => { act(() => root.unmount()); node.remove(); });
  await act(async () => {
    root.render(createElement(ComputerScreenShareProvider, { children: createElement(Probe) }));
  });
  await flush(0);

  await act(async () => {
    emit("objective-use:state", {
      computer: ["obj-1", "obj-2"],
      computerActor: "member-1",
      computerCommodores: [],
      computerOperators: [
        { id: "op-1", objectiveId: "obj-1", commodoreId: null, actor: "member-1", apps: ["<TextEdit>"] },
        { id: "op-2", objectiveId: "obj-2", commodoreId: null, actor: "member-2", apps: ["Calculator"] },
      ],
      browser: [],
      browserCommodores: [],
      requests: [],
    });
  });

  expect(row1Use).toEqual({
    tool: "computer",
    actor: "member-1",
    operators: [{ id: "op-1", objectiveId: "obj-1", commodoreId: null, actor: "member-1", apps: ["<TextEdit>"] }],
  });
  expect(row2Use).toEqual({
    tool: "computer",
    actor: "member-2",
    operators: [{ id: "op-2", objectiveId: "obj-2", commodoreId: null, actor: "member-2", apps: ["Calculator"] }],
  });

  // 1. Individual stop uses dedicated stop-operator endpoint with JSON { id } and never hits legacy /stop.
  const beforeFetches = objectiveUseFetches;
  await act(async () => { await stopOp!("op-1"); });
  const stopCall = fetchMock.mock.calls.find(([path]) => path === COMPUTER_USE_STOP_OPERATOR_PATH);
  expect(stopCall).toBeDefined();
  expect(stopCall?.[1]).toMatchObject({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "op-1" }),
  });
  expect(fetchMock.mock.calls.some(([path]) => path === "/api/v1/computer-use/stop")).toBe(false);
  expect(objectiveUseFetches).toBe(beforeFetches);

  // 2. Stale 404 only re-fetches /api/v1/objective-use and never falls back to global /stop.
  stopResponseStatus = 404;
  await act(async () => { await stopOp!("op-stale"); });
  expect(objectiveUseFetches).toBe(beforeFetches + 1);
  expect(fetchMock.mock.calls.some(([path]) => path === "/api/v1/computer-use/stop")).toBe(false);
  expect(row1Use).toBeNull();
  expect(row2Use).toEqual({
    tool: "computer",
    actor: "member-2",
    operators: [{ id: "op-2", objectiveId: "obj-2", commodoreId: null, actor: "member-2", apps: ["Calculator"] }],
  });

  // 3. A newer SSE frame arriving during a 404 refresh is not overwritten by the late GET response.
  holdNextRefresh = true;
  refreshStarted = new Promise<void>((resolve) => { refreshStartedResolve = resolve; });
  const staleRefreshPromise = stopOp!("op-stale-2");
  await act(async () => {
    await refreshStarted;
    emit("objective-use:state", {
      computer: ["obj-1"],
      computerActor: "member-1",
      computerCommodores: [],
      computerOperators: [
        { id: "op-3", objectiveId: "obj-1", commodoreId: null, actor: "member-1", apps: ["Notes"] },
      ],
      browser: [],
      browserCommodores: [],
      requests: [],
    });
  });
  await act(async () => {
    deferredRefresh!(new Response(JSON.stringify(refreshedObjectiveUse), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    await staleRefreshPromise;
  });
  expect(row1Use).toEqual({
    tool: "computer",
    actor: "member-1",
    operators: [{ id: "op-3", objectiveId: "obj-1", commodoreId: null, actor: "member-1", apps: ["Notes"] }],
  });
  expect(row2Use).toBeNull();
});

it("sidebar stops only the clicked operator without focusing the row", async () => {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
  const { SideBarClusterRow } = await import("../features/workspace/client/sidebar/side-bar-cluster-row.js");
  fetchMock.mockImplementation(async (input: string) => {
    const path = String(input);
    if (path === "/api/v1/objective-use") {
      return new Response(JSON.stringify({ computer: [], computerActor: null, computerCommodores: [], computerOperators: [], browser: [], browserCommodores: [], requests: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path === COMPUTER_USE_STOP_OPERATOR_PATH) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  const onFocus = vi.fn();
  const item = {
    layout: {
      cluster: {
        id: "cluster-1",
        root: "obj-1",
        commodoreId: "comm-1",
        title: "Caller A",
        members: [],
        row: { fold: ["obj-1"] },
      },
      members: [],
    },
    row: { fold: ["obj-1"] },
    anchor: null,
    fold: [],
  } as unknown as Parameters<typeof SideBarClusterRow>[0]["item"];

  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  mounted.push(() => { act(() => root.unmount()); node.remove(); });
  await act(async () => {
    root.render(createElement(
      ComputerScreenShareProvider,
      {
        children: createElement(
          "ol",
          null,
          createElement(SideBarClusterRow, {
            item,
            selected: false,
            onFocus,
          }),
        ),
      },
    ));
  });
  await flush(0);

  await act(async () => {
    emit("objective-use:state", {
      computer: ["obj-1"],
      computerActor: "obj-1",
      computerCommodores: [],
      computerOperators: [{ id: "op-row-1", objectiveId: "obj-1", commodoreId: null, actor: "obj-1", apps: ["Notepad"] }],
      browser: [],
      browserCommodores: [],
      requests: [],
    });
  });

  const aside = node.querySelector(".side-bar-cluster-row-aside")!;
  const stopButton = aside.querySelector<HTMLButtonElement>('button.computer-use-stop-button[data-computer-stop-id="op-row-1"]')!;
  expect(stopButton).not.toBeNull();
  expect(stopButton.closest(".side-bar-cluster-row-main")).toBeNull();

  await act(async () => {
    stopButton.click();
  });
  expect(onFocus).not.toHaveBeenCalled();
  const stopCall = fetchMock.mock.calls.find(([path]) => path === COMPUTER_USE_STOP_OPERATOR_PATH);
  expect(stopCall?.[1]).toMatchObject({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "op-row-1" }),
  });
  } finally {
    canvas.mockRestore();
  }
});

it("renders multiple distinct cards per commodore with safe per-card stop controls, surviving video nodes, and mobile actor chips without local operators", async () => {
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  fetchMock.mockImplementation(async (input: string) => {
    const path = String(input);
    if (path === "/api/v1/objective-use") {
      return new Response(JSON.stringify({ computer: [], computerActor: null, computerCommodores: [], computerOperators: [], browser: [], browserCommodores: [], requests: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path === COMPUTER_USE_STOP_OPERATOR_PATH) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  const makeStream = (width: number, height: number) => {
    const track = { readyState: "live", addEventListener: vi.fn(), stop: vi.fn(), getSettings: () => ({ width, height }) };
    return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  };
  const capSelf = { target: { id: "t-self", ownerKind: "commodore" as const, objectiveId: null, commodoreId: "comm-a", actor: "comm-a", title: "Browser" }, stream: makeStream(1280, 800), failed: false };
  const capCommander = { target: { id: "t-cmd", ownerKind: "objective" as const, objectiveId: "obj-1", commodoreId: "comm-a", actor: "obj-1", title: "Terminal" }, stream: makeStream(1280, 800), failed: false };
  const capMember = { target: { id: "t-mem", ownerKind: "objective" as const, objectiveId: "obj-1", commodoreId: "comm-a", actor: "mem-1", title: "Calculator" }, stream: makeStream(1280, 800), failed: false };
  const capOtherComm = { target: { id: "t-other", ownerKind: "objective" as const, objectiveId: "obj-2", commodoreId: "comm-b", actor: "obj-2", title: "Other" }, stream: makeStream(1280, 800), failed: false };

  const actorRenderer = (participantId: string, cardTarget: Parameters<typeof resolveCommodoreShareSpeaker>[0]["target"]) => {
    const speaker = resolveCommodoreShareSpeaker({
      participantId,
      target: cardTarget,
      commodoreId: "comm-a",
      commodoreLabel: "Bori",
      language: "en",
      boardObjectives: [{ id: "obj-1", title: "Move Preview" }],
      clusters: [{
        id: "cluster-1",
        theaterId: "th-1",
        commodoreId: "comm-a",
        title: "Move Preview",
        root: "obj-1",
        members: [{ objectiveId: "mem-1", label: "Display", name: "Chat Display", after: [], progress: "running" }],
      }],
      objectiveRecords: [],
      nestedObjectiveRecords: [],
    });
    return createElement("span", { className: "group-share-actor", "data-share-actor-kind": speaker.kind }, `${speaker.name} operating`);
  };

  // 1. Desktop wide container: only comm-a cards; other Commodores, standalone and ownerless legacy frames are excluded.
  const desktopHost = document.createElement("div");
  Object.defineProperties(desktopHost, { clientWidth: { value: 1200, configurable: true }, clientHeight: { value: 800, configurable: true } });
  document.body.append(desktopHost);
  const desktopRoot = createRoot(desktopHost);
  mounted.push(() => { act(() => desktopRoot.unmount()); desktopHost.remove(); });
  const standalone = { ...capCommander, stream: makeStream(640, 480), target: { ...capCommander.target, id: "t-solo", objectiveId: "obj-solo", commodoreId: null } };
  const { commodoreId: _omitted, ...legacyTarget } = standalone.target;
  const available = [capSelf, capCommander, capMember, capOtherComm, standalone, { ...standalone, stream: makeStream(640, 480), target: { ...legacyTarget, id: "t-legacy" } }];
  const captureWindow = vi.fn(async (_connectionId: string, id: string) => {
    const source = available.find((capture) => capture.target.id === id);
    if (!source) throw new Error("Unknown capture target");
    return { ok: true as const, stream: source.stream };
  });
  await act(async () => {
    desktopRoot.render(createElement(ComputerScreenShareProvider, {
      managed: { ...createFakeManagedConsoleControls(["srv-home"]), captureWindow },
      connectionId: "srv-home",
      children: createElement(ComputerScreenShare, { commodoreId: "comm-a", className: "is-commodore", actor: actorRenderer }),
    }));
  });
  const renderDesktop = (captures: typeof available) => act(async () => {
    emit("computer-capture:state", { targets: captures.map(({ target }) => target) });
  });
  await renderDesktop(available);
  await flush(0);
  const cards = [...desktopHost.querySelectorAll<HTMLElement>(".computer-screen-share")];
  expect(cards.map((el) => el.dataset.captureTargetId)).toEqual(["t-self", "t-cmd", "t-mem"]);
  // Frameless stack exposes the front card's actor in the hover/focus caption; clicking a back card promotes it to front.
  const observedActors: Array<{ label: string | null | undefined; kind: string | undefined }> = [];
  for (const card of cards) {
    if (card.dataset.depth !== "0") {
      await act(async () => { card.click(); });
    }
    const actorEl = desktopHost.querySelector<HTMLElement>(".fc-share-stack-caption .group-share-actor");
    observedActors.push({ label: actorEl?.textContent, kind: actorEl?.dataset.shareActorKind });
  }
  expect(observedActors).toEqual([
    { label: "Bori operating", kind: "commodore" },
    { label: "Move Preview operating", kind: "commander" },
    { label: "Chat Display operating", kind: "member" },
  ]);

  // 2. Local operators attach only to their matching card; promoting each card exposes only its stop control.
  await act(async () => {
    emit("objective-use:state", {
      computer: ["obj-1"],
      computerActor: null,
      computerCommodores: ["comm-a"],
      computerOperators: [
        { id: "op-self", objectiveId: null, commodoreId: "comm-a", actor: "comm-a", apps: ["Safari"] },
        { id: "op-cmd", objectiveId: "obj-1", commodoreId: null, actor: "obj-1", apps: ["Terminal"] },
        { id: "op-mem", objectiveId: "obj-1", commodoreId: null, actor: "mem-1", apps: ["Calculator"] },
      ],
      browser: [],
      browserCommodores: [],
      requests: [],
    });
  });
  await act(async () => { cards[0]!.click(); });
  expect(desktopHost.querySelector<HTMLButtonElement>(".fc-share-stack-caption .computer-use-stop-button")?.dataset.computerStopId).toBe("op-self");
  await act(async () => { cards[1]!.click(); });
  expect(desktopHost.querySelector<HTMLButtonElement>(".fc-share-stack-caption .computer-use-stop-button")?.dataset.computerStopId).toBe("op-cmd");
  await act(async () => { cards[2]!.click(); });
  expect(desktopHost.querySelector<HTMLButtonElement>(".fc-share-stack-caption .computer-use-stop-button")?.dataset.computerStopId).toBe("op-mem");

  await act(async () => { desktopHost.querySelector<HTMLButtonElement>(".fc-share-stack-caption .computer-use-stop-button")!.click(); });
  const stopCall = fetchMock.mock.calls.find(([path]) => path === COMPUTER_USE_STOP_OPERATOR_PATH);
  expect(stopCall?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ id: "op-mem" }) });

  // If mem-1's operator already cleared while op-self stays active, mem-1's card must NOT inherit op-self's stop button.
  await act(async () => {
    emit("objective-use:state", {
      computer: [],
      computerActor: null,
      computerCommodores: ["comm-a"],
      computerOperators: [{ id: "op-self", objectiveId: null, commodoreId: "comm-a", actor: "comm-a", apps: ["Safari"] }],
      browser: [],
      browserCommodores: [],
      requests: [],
    });
  });
  expect(cards[2]!.dataset.depth).toBe("0");
  expect(desktopHost.querySelector(".fc-share-stack-caption .computer-use-stop-button")).toBeNull();
  expect(desktopHost.querySelector(".fc-share-stack-caption .group-share-actor")?.textContent).toBe("Chat Display operating");

  // 3. Initial mount with pre-existing streams binds srcObject through the ShareStackHost portal, and ending one capture preserves the sibling <video>.
  expect(cards[0]!.querySelector<HTMLVideoElement>("video")?.srcObject).toBe(capSelf.stream);
  const survivingVideo = cards[1]!.querySelector<HTMLVideoElement>("video");
  expect(survivingVideo).not.toBeNull();
  expect(survivingVideo?.srcObject).toBe(capCommander.stream);
  await renderDesktop([capCommander, capMember]);
  const afterStop = [...desktopHost.querySelectorAll<HTMLElement>(".computer-screen-share")];
  expect(afterStop.map((el) => el.dataset.captureTargetId)).toEqual(["t-cmd", "t-mem"]);
  expect(afterStop[0]!.querySelector("video")).toBe(survivingVideo);
  expect(survivingVideo?.srcObject).toBe(capCommander.stream);
  expect(capSelf.stream.getVideoTracks()[0]!.stop).toHaveBeenCalledOnce();
  expect(capCommander.stream.getVideoTracks()[0]!.stop).not.toHaveBeenCalled();
  expect(captureWindow).toHaveBeenCalledTimes(available.length);

  // 4. Narrow mobile container with remote streams and empty computerOperators: stacked vertically with distinct actor chips.
  const mobileHost = document.createElement("div");
  Object.defineProperties(mobileHost, { clientWidth: { value: 390, configurable: true }, clientHeight: { value: 844, configurable: true } });
  document.body.append(mobileHost);
  const mobileRoot = createRoot(mobileHost);
  mounted.push(() => { act(() => mobileRoot.unmount()); mobileHost.remove(); });
  const sessSelf = createRemoteStreamTargetSession({ capabilities: { codecs: [], jpeg: true } });
  const sessMember = createRemoteStreamTargetSession({ capabilities: { codecs: [], jpeg: true } });
  mounted.push(() => { sessSelf.dispose(); sessMember.dispose(); });
  const remoteSelf = {
    target: { id: "r-self", ownerKind: "commodore" as const, objectiveId: null, commodoreId: "comm-a", actor: "comm-a", title: "" },
    stream: null,
    failed: false,
    remote: { session: sessSelf, hasFrame: true, lastFrameAt: Date.now(), waitingSince: Date.now(), off: false },
  };
  const remoteMember = {
    target: { id: "r-mem", ownerKind: "objective" as const, objectiveId: "obj-1", commodoreId: "comm-a", actor: "mem-unloaded", title: "" },
    stream: null,
    failed: false,
    remote: { session: sessMember, hasFrame: true, lastFrameAt: Date.now(), waitingSince: Date.now(), off: false },
  };
  await act(async () => {
    mobileRoot.render(createElement(
      ComputerScreenShareProvider,
      {
        children: createElement(ComputerScreenShareCards, {
          captures: [remoteSelf, remoteMember],
          commodoreId: "comm-a",
          className: "is-commodore",
          actor: actorRenderer,
        }),
      },
    ));
  });
  await flush(0);
  const mobileCards = [...mobileHost.querySelectorAll<HTMLElement>(".computer-screen-share.is-remote")];
  expect(mobileCards).toHaveLength(2);
  expect(mobileCards[0]!.querySelector("canvas.computer-screen-share-still:not(.is-empty)")).not.toBeNull();
  expect(mobileCards[1]!.querySelector("canvas.computer-screen-share-still:not(.is-empty)")).not.toBeNull();
  expect(mobileHost.querySelector(".fc-share-stack-caption .group-share-actor")?.textContent).toBe("Bori operating");
  expect(mobileHost.querySelector(".fc-share-stack-caption .computer-use-stop-button")).toBeNull();
  await act(async () => { mobileCards[1]!.click(); });
  expect(mobileHost.querySelector(".fc-share-stack-caption .group-share-actor")?.textContent).toBe("Member · mem-un operating");
  expect(mobileHost.querySelector(".fc-share-stack-caption .computer-use-stop-button")).toBeNull();
});

it("useRemoteCaptures isolates per-target WS sessions, minimized/revocation/end cleanup, and SSE-over-GET precedence", async () => {
  const targetA = { id: "target-a", ownerKind: "commodore" as const, objectiveId: null, commodoreId: "commodore-1", actor: "commodore-1" };
  const targetB = { id: "target-b", ownerKind: "objective" as const, objectiveId: "obj-1", commodoreId: "commodore-1", actor: "member-1" };

  let stateResponder: ((signal?: AbortSignal) => Promise<Response>) | null = null;
  fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
    const path = String(input);
    const parsed = new URL(path, "http://localhost");
    if (parsed.pathname === REMOTE_PREVIEW_STATE_PATH && stateResponder) {
      return stateResponder(init?.signal ?? undefined);
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  let latest: ReturnType<typeof useRemoteCaptures> = [];
  let probeRenders = 0;
  function Probe({ canFetch = true }: { readonly canFetch?: boolean }) {
    probeRenders += 1;
    latest = useRemoteCaptures(boundServer, "srv-home", canFetch);
    return null;
  }

  // 1. 초기 GET으로 두 대상을 복원하고 단일 WS 위에서 대상별 독립 세션으로 수신한다.
  stateResponder = async () => new Response(JSON.stringify({ targets: [targetA, targetB], target: null, sending: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  mounted.push(() => { act(() => root.unmount()); node.remove(); });
  await act(async () => { root.render(createElement(Probe)); });
  await flush();

  expect(latest.map((c) => c.target.id)).toEqual(["target-a", "target-b"]);
  expect(activeStreamSockets).toHaveLength(1);
  const sock = activeStreamSockets[0]!;
  const sessA = latest.find((c) => c.target.id === "target-a")!.remote!.session!;
  const sessB = latest.find((c) => c.target.id === "target-b")!.remote!.session!;
  expect(sessA).not.toBe(sessB);

  const canvasA = document.createElement("canvas");
  const canvasB = document.createElement("canvas");
  sessA.attachCanvas(canvasA);
  sessB.attachCanvas(canvasB);
  await act(async () => {
    sock.pushJpeg("target-a");
    sock.pushJpeg("target-b");
  });
  await flush();
  expect(latest.find((c) => c.target.id === "target-a")?.remote?.hasFrame).toBe(true);
  expect(latest.find((c) => c.target.id === "target-b")?.remote?.hasFrame).toBe(true);

  // 정상 연속 프레임은 캔버스만 갱신하고 captures React 상태를 매 seq마다 교체하지 않는다.
  const rendersAfterFirstFrames = probeRenders;
  const firstFrameAtA = latest.find((c) => c.target.id === "target-a")?.remote?.getLastFrameAt?.() ?? null;
  await flush(100);
  await act(async () => {
    sock.pushJpeg("target-a");
    sock.pushJpeg("target-b");
  });
  await flush(100);
  await act(async () => {
    sock.pushJpeg("target-a");
  });
  await flush();
  expect(probeRenders).toBe(rendersAfterFirstFrames);
  const nextFrameAtA = latest.find((c) => c.target.id === "target-a")?.remote?.getLastFrameAt?.() ?? null;
  expect(nextFrameAtA).toBeGreaterThan(firstFrameAtA ?? 0);

  // 2. target-a가 최소화되어도 target-b의 세션과 화면은 유지된다.
  await act(async () => {
    emit(REMOTE_PREVIEW_STATE_EVENT, { targets: [{ ...targetA, minimized: true }, targetB], target: null, sending: true });
  });
  await flush();
  expect(latest.find((c) => c.target.id === "target-a")?.remote?.session).toBeNull();
  expect(latest.find((c) => c.target.id === "target-a")?.remote?.hasFrame).toBe(false);
  expect(latest.find((c) => c.target.id === "target-a")?.target.minimized).toBe(true);
  expect(latest.find((c) => c.target.id === "target-b")?.remote?.session).toBe(sessB);
  expect(latest.find((c) => c.target.id === "target-b")?.remote?.hasFrame).toBe(true);

  // 3. target-a가 복원 후 unauthorized 거부를 받아도 target-a만 비우고 target-b는 유지된다.
  await act(async () => {
    emit(REMOTE_PREVIEW_STATE_EVENT, { targets: [targetA, targetB], target: null, sending: true });
  });
  await flush();
  await act(async () => {
    sock.pushPacket({
      kind: "control",
      message: { type: "error", code: "unauthorized", channel: "computer-use", targetId: "target-a" },
    });
  });
  await flush();
  expect(latest.find((c) => c.target.id === "target-a")?.remote?.hasFrame).toBe(false);
  expect(latest.find((c) => c.target.id === "target-a")?.remote?.off).toBe(false);
  expect(latest.find((c) => c.target.id === "target-b")?.remote?.hasFrame).toBe(true);

  // 4. target-a만 종료하면 target-a만 unsubscribe되고, target-b는 살아 유지된다.
  await act(async () => {
    emit(REMOTE_PREVIEW_STATE_EVENT, { targets: [targetB], target: targetB, sending: true });
  });
  await flush();
  expect(latest.map((c) => c.target.id)).toEqual(["target-b"]);
  expect(latest[0]!.remote?.hasFrame).toBe(true);
  expect(sock.readyState).toBe(1);

  // 5. sending: false 전환 시 남은 대상도 해제되고 공용 WS가 닫힌다.
  await act(async () => {
    emit(REMOTE_PREVIEW_STATE_EVENT, { targets: [targetB], target: targetB, sending: false });
  });
  await flush();
  expect(latest[0]!.remote?.off).toBe(true);
  expect(latest[0]!.remote?.session).toBeNull();
  expect(latest[0]!.remote?.hasFrame).toBe(false);
  expect(sock.readyState).toBe(3);

  // 6. 늦게 돌아온 초기 GET이 먼저 도착한 SSE 상태를 덮지 않는다.
  mounted.pop()!();
  let resolveLateGet!: (res: Response) => void;
  stateResponder = () => new Promise<Response>((resolve) => { resolveLateGet = resolve; });
  const node2 = document.createElement("div");
  document.body.append(node2);
  const root2 = createRoot(node2);
  mounted.push(() => { act(() => root2.unmount()); node2.remove(); });
  await act(async () => { root2.render(createElement(Probe)); });
  await act(async () => {
    emit(REMOTE_PREVIEW_STATE_EVENT, { targets: [], target: null, sending: false });
  });
  await act(async () => {
    resolveLateGet(new Response(JSON.stringify({ targets: [targetA, targetB], target: null, sending: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
  });
  await flush();
  expect(latest).toEqual([]);
});
