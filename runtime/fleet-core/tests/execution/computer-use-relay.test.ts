import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_BROWSER_OWNER_HEADER, DESKTOP_COMPUTER_USE_EVENT, DESKTOP_COMPUTER_USE_EVENTS_PATH, DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES, DESKTOP_COMPUTER_USE_RELAY_PATH, type DesktopComputerUseCommand, type DesktopComputerUseEvent, type DesktopComputerUseHello, type DesktopComputerUsePlatform } from "@fleet-console/protocol/desktop";
import { createComputerUseRelayHub, type ComputerUseRelayHub } from "../../features/computer-use/host/desktop-relay.js";
import { createComputerUseDesktopRouter } from "../../features/computer-use/host/desktop-routes.js";
import { ComputerUseService } from "../../features/computer-use/host/computer-use.js";
import { createComputerUseMcpHost } from "../../features/computer-use/host/mcp.js";
import { computerUseToolsFor } from "../../features/computer-use/host/computer-use-tools.js";
import { createFleetComputerUsePlatform } from "../../features/computer-use/runtime/fleet-helper.js";
import type { ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";

const hello = (platform: DesktopComputerUsePlatform, accessPath: "loopback" | "wsl" = "loopback"): DesktopComputerUseHello => ({ relayVersion: 1, platform, osRelease: "10.0.26300", hostLabel: "VM", accessPath, helper: { available: true, platformVersion: 1 } });
const TOKEN = "lock-token";
const OWNER = "desktop-owner";
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** 관리 Desktop 흉내: SSE로 명령을 받고 relay로 hello·헬퍼 출력을 돌려준다. 헬퍼 응답은 테스트가 정한다. */
async function startConsole(relay: ComputerUseRelayHub) {
  const limits: (number | undefined)[] = [];
  const router = createComputerUseDesktopRouter({
    relay,
    isLoopbackListener: () => true,
    managerGate: (req) => req.headers.authorization !== `Bearer ${TOKEN}` ? "missing" : req.headers[DESKTOP_BROWSER_OWNER_HEADER] === OWNER ? "ok" : "forbidden",
    readJsonBody: async <T,>(req: http.IncomingMessage, maxBytes?: number) => {
      limits.push(maxBytes);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T; } catch { return null; }
    },
    writeJson: (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); },
    writeNoContent: (res) => { res.writeHead(204); res.end(); },
    withSecurityHeaders: (extra) => extra,
    encodeSseData: (event, payload) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`,
  });
  const server = http.createServer((req, res) => {
    void Promise.resolve(router({ req, res, pathname: new URL(req.url ?? "/", "http://x").pathname })).then((handled) => { if (!handled) { res.writeHead(404); res.end(); } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const headers = { Authorization: `Bearer ${TOKEN}`, [DESKTOP_BROWSER_OWNER_HEADER]: OWNER };
  const post = (body: unknown, extra: Record<string, string> = headers) => fetch(`${origin}${DESKTOP_COMPUTER_USE_RELAY_PATH}`, { method: "POST", headers: { ...extra, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  /** 채널 하나를 연다. 명령은 도착 순서대로 commands에 쌓이고, onCommand가 있으면 그때마다 불린다. */
  async function open(channel: string, onCommand?: (command: DesktopComputerUseCommand) => void) {
    const abort = new AbortController();
    const response = await fetch(`${origin}${DESKTOP_COMPUTER_USE_EVENTS_PATH}?channel=${channel}`, { headers, signal: abort.signal });
    const commands: DesktopComputerUseCommand[] = [];
    let ended = false;
    const done = (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of response.body!) {
          buffer += decoder.decode(chunk as Uint8Array, { stream: true });
          for (let split; (split = buffer.indexOf("\n\n")) !== -1;) {
            const frame = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            const data = /^event: (.+)\ndata: (.+)$/u.exec(frame);
            if (data?.[1] !== DESKTOP_COMPUTER_USE_EVENT) continue;
            const command = JSON.parse(data[2]!) as DesktopComputerUseCommand;
            commands.push(command);
            onCommand?.(command);
          }
        }
      } catch { /* 중단 */ }
      ended = true;
    })();
    cleanups.push(() => { abort.abort(); });
    await vi.waitFor(() => expect(commands[0]).toEqual({ op: "ready", channel }));
    return { status: response.status, commands, abort: () => abort.abort(), get ended() { return ended; }, done,
      hello: (value: DesktopComputerUseHello) => post({ channel, hello: value }),
      events: (events: DesktopComputerUseEvent[]) => post({ channel, events }) };
  }
  return { origin, headers, post, open, limits };
}

/** 헬퍼 한 줄 JSON 세션을 흉내 내는 Desktop. 받은 요청마다 답을 두 POST로 쪼개 보내 순서 보존을 확인한다. */
function fakeHelperDesktop(send: (events: DesktopComputerUseEvent[]) => Promise<Response>, answer: (method: string, params: Record<string, unknown>) => Record<string, unknown>) {
  const inputs = new Map<string, string>();
  let queue = Promise.resolve();
  const enqueue = (events: DesktopComputerUseEvent[]) => { queue = queue.then(async () => { await send(events); }); };
  const b64 = (text: string) => Buffer.from(text).toString("base64");
  return (command: DesktopComputerUseCommand) => {
    if (command.op === "record") return;
    if (command.op === "spawn") { inputs.set(command.process, ""); enqueue([{ op: "spawned", process: command.process }]); return; }
    if (command.op === "kill" || command.op === "ready") { if (command.op === "kill") enqueue([{ op: "exit", process: command.process, code: null }]); return; }
    const id = command.process;
    if (command.op === "stdin") {
      let input = inputs.get(id)! + Buffer.from(command.data, "base64").toString("utf8");
      for (let newline; (newline = input.indexOf("\n")) !== -1;) {
        const request = JSON.parse(input.slice(0, newline)) as { id: number; method: string; params: Record<string, unknown> };
        input = input.slice(newline + 1);
        const line = `${JSON.stringify({ id: request.id, ok: true, result: answer(request.method, request.params) })}\n`;
        enqueue([{ op: "stdout", process: id, data: b64(line.slice(0, 5)) }]);
        enqueue([{ op: "stdout", process: id, data: b64(line.slice(5)) }, ...(request.method === "shutdown" ? [{ op: "exit" as const, process: id, code: 0 }] : [])]);
      }
      inputs.set(id, input);
      return;
    }
    // stdin-end: --platform 모드의 길이 접두 요청 하나에 답 한 줄을 내고 끝난다.
    const input = inputs.get(id)!;
    if (/^\d{8}/u.test(input)) {
      const request = JSON.parse(input.slice(8)) as { method: string; params: Record<string, unknown> };
      enqueue([{ op: "stdout", process: id, data: b64(`${JSON.stringify({ version: 1, ok: true, result: answer(request.method, request.params) })}\n`) }, { op: "exit", process: id, code: 0 }]);
    } else enqueue([{ op: "exit", process: id, code: 0 }]);
  };
}

const helperAnswers = (method: string, params: Record<string, unknown>): Record<string, unknown> => {
  if (method === "hello") return { protocol: 1, helperVersion: 1, os: "10.0.26300", permissions: { accessibility: true, screenRecording: true }, selfCheck: { ok: true, ms: 1 } };
  if (method === "resolveApp") return { app: params.target };
  if (method === "readPermissions") return { accessibility: true, screenRecording: true };
  return {};
};

/** 허용받은 목표 o1의 세션으로 기기 도구를 부른다. */
async function objectiveSession(service: ComputerUseService, language: "en" | "ko" = "en") {
  const host = createComputerUseMcpHost({ service, experimentEnabled: () => true, objectiveRecords: () => [objective("o1")], resolveObjective: (id) => id === "o1" ? objective("o1") : null, language: () => language });
  cleanups.push(() => host.dispose());
  const connection = host.connect();
  const issued = connection.issueSessionToken({ label: "o1", cwd: process.cwd() });
  const endpoint = (await connection.getEndpoint()).servers[0]!;
  const call = async (name: string, args: unknown = {}) => (await (await fetch(endpoint.url, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${issued[0]!.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  })).json() as { result: { isError: boolean; content: { text: string }[] } }).result;
  return { issued, call };
}

const objective = (id: string): ObjectiveRecord => ({ id, commodoreId: "c", theaterId: "t", type: "agent", pluginId: null, title: id, geometry: null, ts: { createdAt: 0, updatedAt: 0 }, computerUse: { enabled: true, language: "en" } });

describe("Computer Use Desktop relay", () => {
  it("admits only the managing Desktop and relays a helper session in order until the channel drops", async () => {
    const relay = createComputerUseRelayHub({ managed: true, expectedPlatform: "darwin" });
    cleanups.push(() => relay.dispose());
    const platform = createFleetComputerUsePlatform(relay);
    const console = await startConsole(relay);
    expect((await fetch(`${console.origin}${DESKTOP_COMPUTER_USE_EVENTS_PATH}?channel=c1`)).status).toBe(401);
    expect((await fetch(`${console.origin}${DESKTOP_COMPUTER_USE_EVENTS_PATH}?channel=c1`, { headers: { ...console.headers, [DESKTOP_BROWSER_OWNER_HEADER]: "other" } })).status).toBe(403);
    expect((await fetch(`${console.origin}${DESKTOP_COMPUTER_USE_EVENTS_PATH}?channel=bad/id`, { headers: console.headers })).status).toBe(400);

    let handle: (command: DesktopComputerUseCommand) => void = () => undefined;
    const desktop = await console.open("c1", (command) => handle(command));
    handle = fakeHelperDesktop(desktop.events, helperAnswers);
    // hello 전에는 연결된 것이 아니다. 헬퍼도 띄우지 않는다.
    expect(relay.host().status).toBe("manager_disconnected");
    expect(await platform.inspectInstallation()).toBe(false);
    expect((await desktop.hello(hello("darwin"))).status).toBe(204);
    expect(console.limits.at(-1)).toBe(DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES);
    expect(relay.host()).toMatchObject({ status: "connected", platform: "darwin", hostLabel: "VM" });
    expect(await platform.inspectInstallation()).toBe(true);
    expect((await console.post({ channel: "c1", events: [{ op: "stdout", process: "p1", data: "not base64!" }] })).status).toBe(400);
    expect((await console.post({ channel: "other", events: [] })).status).toBe(409);

    // 쪼개 보낸 stdout이 순서대로 이어져 헬퍼 세션 답이 된다.
    const client = platform.createClient();
    expect((await client.start()).helperVersion).toBe(1);
    expect(desktop.commands.find((command) => command.op === "spawn")).toMatchObject({ op: "spawn", mode: "session" });
    expect(await platform.readPermissions()).toEqual({ accessibility: true, screenRecording: true });
    expect(desktop.commands.filter((command) => command.op === "spawn").map((command) => command.op === "spawn" && command.mode)).toEqual(["session", "platform"]);

    // 스트림이 끊기면 중계 중인 프로세스는 끝나고, 새 프로세스는 바로 실패한다.
    handle = () => undefined;
    const pending = client.request("windows", {});
    await vi.waitFor(() => expect(desktop.commands.filter((command) => command.op === "stdin")).toHaveLength(2));
    desktop.abort();
    await expect(pending).rejects.toMatchObject({ code: "internal" });
    await vi.waitFor(() => expect(relay.hello()).toBeNull());
    expect(relay.host().status).toBe("manager_disconnected");
    expect(client.live).toBe(false);
    expect(await platform.readPermissions()).toBeNull();
    expect((await desktop.hello(hello("darwin"))).status).toBe(409);
  });

  it("pins a recording to the caller's selected window, and discards a pending result when access ends", async () => {
    const relay = createComputerUseRelayHub({ managed: true, expectedPlatform: "darwin" });
    cleanups.push(() => relay.dispose());
    const service = new ComputerUseService({ relay, enabled: () => true, platform: createFleetComputerUsePlatform(relay) });
    cleanups.push(() => service.stop());
    const console = await startConsole(relay);
    let handle: (command: DesktopComputerUseCommand) => void = () => undefined;
    const desktop = await console.open("record", (command) => handle(command));
    const address = { pid: 5, windowId: 10, processStartedAt: 100 };
    const fixture = { ...address, title: "Private", app: "Test", bundleId: "org.test", frame: { x: 1, y: 2, w: 80, h: 50 }, onCurrentSpace: true };
    const windows = [fixture, { ...fixture, windowId: 11 }];
    const helper = fakeHelperDesktop(desktop.events, (method, params) => {
      if (method === "windows") return { windows };
      if (method === "snapshot") return { window: windows.find((w) => w.windowId === params.windowId), elements: [], omitted: 0, complete: true };
      return helperAnswers(method, params);
    });
    const records: Extract<DesktopComputerUseCommand, { op: "record" }>[] = [];
    const clip = { status: "stopped", webpBase64: "UklGRhIAAABXRUJQ", width: 80, height: 50, frames: 2, durationMs: 200 } as const;
    handle = (message) => {
      if (message.op !== "record") return helper(message);
      records.push(message);
      const { request, command } = message;
      if (command.action !== "stop") void desktop.events([{ op: "record", request, reply: { status: command.action === "start" ? "started" : "cancelled" } }]);
      else if (command.id === "one") void desktop.events([{ op: "record", request, reply: clip }]);
    };
    await desktop.hello({ ...hello("darwin"), recording: true });
    const start = { action: "start", id: "one" } as const;
    const observe = (window: string) => service.execute("computer_state", { window }, "shared", undefined, { actor: "mine" });
    await service.execute("computer_apps", {}, "shared", undefined, { actor: "mine" });
    await expect(service.record("shared", "mine", start)).rejects.toThrow("record_no_target");
    await observe("w1");
    await expect(service.record("shared", "other", start)).rejects.toThrow("record_no_target");
    await expect(service.record("shared", "mine", start)).resolves.toEqual({ status: "started" });
    await observe("w1");
    expect(records.map(({ target }) => target)).toEqual([address]);
    await expect(service.record("shared", "mine", { action: "stop", id: "one" })).resolves.toEqual(clip);
    await service.record("shared", "mine", { action: "start", id: "switch" });
    await observe("w2");
    await vi.waitFor(() => expect(records.at(-1)?.command).toEqual({ action: "cancel", id: "switch" }));
    await service.record("shared", "mine", { action: "start", id: "two" });
    const stopped = service.record("shared", "mine", { action: "stop", id: "two" });
    await vi.waitFor(() => expect(records.at(-1)?.command.action).toBe("stop"));
    service.release("shared");
    await expect(stopped).rejects.toThrow("record_cancelled");
    await vi.waitFor(() => expect(records.at(-1)?.command).toEqual({ action: "cancel", id: "two" }));
  });

  it("replaces a live channel with a new one and recovers after reconnecting", async () => {
    const relay = createComputerUseRelayHub({ managed: true, expectedPlatform: "darwin" });
    cleanups.push(() => relay.dispose());
    const platform = createFleetComputerUsePlatform(relay);
    const changes = vi.fn();
    relay.onChange(changes);
    const console = await startConsole(relay);
    const first = await console.open("c1");
    await first.hello(hello("darwin"));
    const orphan = platform.createClient();
    const closed = new Promise((resolve) => { orphan.start().then(resolve, resolve); });
    await vi.waitFor(() => expect(first.commands.some((command) => command.op === "stdin")).toBe(true));

    let handle: (command: DesktopComputerUseCommand) => void = () => undefined;
    const second = await console.open("c2", (command) => handle(command));
    handle = fakeHelperDesktop(second.events, helperAnswers);
    // 옛 채널의 스트림은 닫히고 그 프로세스는 끝난다. 옛 채널의 POST는 409다.
    await first.done;
    expect(first.ended).toBe(true);
    await closed;
    expect(orphan.live).toBe(false);
    expect((await first.hello(hello("darwin"))).status).toBe(409);
    expect(relay.host().status).toBe("manager_disconnected");
    await second.hello(hello("darwin"));
    expect(relay.host().status).toBe("connected");
    expect((await platform.createClient().start()).protocol).toBe(1);
    expect(changes).toHaveBeenCalled();
    // AppUserModelID는 Windows 형식이다. macOS 헬퍼가 그런 값을 돌려줘도 열지 않는다.
    await expect(platform.resolveApp("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App", new AbortController().signal)).rejects.toMatchObject({ code: "computer_use_open_failed" });
  });

  it("runs a WSL Console against its Windows managing Desktop: Windows tools, Windows paths, disconnected refusal", async () => {
    // linux Console을 관리하는 Desktop은 WSL을 연 Windows로 예상한다 — hello 전에도 Windows 도구 설명을 낸다.
    const relay = createComputerUseRelayHub({ managed: true, expectedPlatform: "win32" });
    cleanups.push(() => relay.dispose());
    const service = new ComputerUseService({ enabled: () => true, platform: createFleetComputerUsePlatform(relay) });
    cleanups.push(() => service.stop());
    expect(service.specs().map(({ description }) => description)).toEqual(computerUseToolsFor("win32").map(({ description }) => description));
    expect(await service.readStatus()).toEqual({ supported: true, enabled: true, helperAvailable: false, missingPermissions: null, permissionHolder: null, selfCheckFailed: false, os: "win32", host: "manager_disconnected" });

    const { issued, call } = await objectiveSession(service, "ko");
    expect(issued).toHaveLength(1);
    const refused = await call("computer_apps", {});
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({ error: "computer_use_not_authorized", reason: "desktop_required", retryable: true, retryAfter: "user_action", remedy: { actor: "user", surface: "none", path: [] }, message: "컴퓨터 사용 연결이 끊겼습니다. 이 Console을 관리하는 Fleet Desktop을 다시 연결해 주세요." });

    const console = await startConsole(relay);
    let handle: (command: DesktopComputerUseCommand) => void = () => undefined;
    const desktop = await console.open("wsl1", (command) => handle(command));
    handle = fakeHelperDesktop(desktop.events, helperAnswers);
    await desktop.hello(hello("win32", "wsl"));
    expect(await service.readStatus()).toMatchObject({ supported: true, helperAvailable: true, missingPermissions: [], os: "win32", host: "connected" });
    // 헬퍼가 돌려준 경로는 Console(linux)이 아니라 Desktop(Windows)의 경로 규칙으로 판정한다.
    const platform = createFleetComputerUsePlatform(relay);
    expect(await platform.resolveApp("C:\\Windows\\System32\\notepad.exe", new AbortController().signal)).toEqual({ app: "C:\\Windows\\System32\\notepad.exe" });
    await expect(platform.resolveApp("notepad.exe", new AbortController().signal)).rejects.toMatchObject({ code: "computer_use_open_failed" });
    // 스토어 앱은 헬퍼가 AppUserModelID로 돌려주고, 그대로 openApp에 넘긴다.
    expect(await platform.resolveApp("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App", new AbortController().signal)).toEqual({ app: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App" });
    await expect(platform.resolveApp("Microsoft.WindowsNotepad!App", new AbortController().signal)).rejects.toMatchObject({ code: "computer_use_open_failed" });
    await expect(platform.resolveApp("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App /x", new AbortController().signal)).rejects.toMatchObject({ code: "computer_use_open_failed" });
  });

  it("calls a managing Desktop outdated only after its browser channel stays up past the grace without a hello", async () => {
    let now = 1_000;
    let browser = false;
    const relay = createComputerUseRelayHub({ managed: true, expectedPlatform: "darwin", browserConnected: () => browser, now: () => now });
    cleanups.push(() => relay.dispose());
    const service = new ComputerUseService({ enabled: () => true, platform: createFleetComputerUsePlatform(relay) });
    const { call } = await objectiveSession(service);
    expect(relay.host().status).toBe("manager_disconnected");
    // 새 Desktop이 막 붙어 브라우저가 먼저 연결됐다 — 유예 안에서는 연결 안 됨이다.
    browser = true;
    expect(relay.host().status).toBe("manager_disconnected");
    now += 4_999;
    expect(relay.host().status).toBe("manager_disconnected");
    now += 1;
    expect(relay.host().status).toBe("desktop_outdated");
    expect((await service.readStatus()).host).toBe("desktop_outdated");
    const refused = await call("computer_apps");
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({ reason: "desktop_update_required", retryable: true, retryAfter: "user_action", remedy: { actor: "user", surface: "none", path: [] },
      message: "The Fleet Desktop managing this Console is connected but is not providing Computer Use. Update Fleet Desktop." });
    // 브라우저가 끊기면 유예는 처음부터 다시 잰다.
    browser = false;
    expect(relay.host().status).toBe("manager_disconnected");
    browser = true;
    now += 10_000;
    expect(relay.host().status).toBe("manager_disconnected");
    now += 5_000;
    expect(relay.host().status).toBe("desktop_outdated");
    // 한 번이라도 hello를 보낸 Desktop이 끊긴 것은 옛 판이 아니다.
    const detach = relay.attach("c1", { send: () => undefined, close: () => undefined });
    expect(relay.receive({ channel: "c1", hello: hello("darwin") })).toBe(true);
    expect(relay.host().status).toBe("connected");
    detach();
    now += 60_000;
    expect(relay.host().status).toBe("manager_disconnected");
  });
});
