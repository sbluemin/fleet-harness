import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createBrowserToolSpecs } from "../features/browser/host/tools.js";
import { BROWSER_SCREENSHOT_KEEP_LIMIT, createBrowserScreenshotStore, resolveBrowserScreenshotNamespaceRoot } from "../features/browser/host/screenshot-store.js";
import { BrowserService } from "../features/browser/host/service.js";
import { CdpError, type CdpEvent, type CdpListener } from "../features/browser/host/cdp.js";
import type { DesktopEngine } from "../features/browser/host/desktop-engine.js";

/**
 * 스크린샷이 에이전트에게 닿는 계약. 캡처는 도구 결과에 실리지 않고 언제나 Console 호스트(에이전트가 도는
 * 그 기계)의 파일로 건네진다 — 결과에 실린 base64 는 이미지가 아니라 텍스트로 값이 매겨져 한 장이 수만
 * 토큰을 먹고, 상한을 넘기면 호출한 CLI 가 결과를 통째로 흘려보내 **모델은 이미지를 아예 보지 못한다**.
 * 그 파일은 사람이 본 페이지의 사본이므로 소유자만 읽을 수 있어야 하며 브라우저를 거둘 때 함께 사라져야 한다.
 *
 * 같은 대표 경계에서 뷰포트 복원·stale ref·중단 방어를 이어서 검증한다 — 헬퍼 순수함수나 도구 문구 핀이 아니라
 * BrowserService 가 CDP/셸 스텁 위에서 실제로 거절·동기화하는지.
 */

const OBJECTIVE = "global";
const CAPTURE = Buffer.alloc(8_000, 0x7f);

function screenshotResult(width = 1404, height = 1177) {
  return {
    data: CAPTURE.toString("base64"),
    mimeType: "image/jpeg",
    width,
    height,
    viewport: { width, height, preset: "responsive" as const, followsPane: true },
    layout: { width, height },
    staleViewport: false,
  };
}

function screenshotTool(bytes: Buffer, screenshots: ReturnType<typeof createBrowserScreenshotStore>, aborted = false, screenshotDelivery?: "inline") {
  const service = {
    agentCall: (_id: string, _signal: AbortSignal, run: (signal: AbortSignal) => Promise<unknown>) => {
      const controller = new AbortController();
      // 브라우저를 거두면 진행 중 호출은 이 자리에서 끊긴다 — 회수는 그보다 먼저 지나간다.
      if (aborted) controller.abort();
      return run(controller.signal);
    },
    screenshot: () => Promise.resolve({ ...screenshotResult(), data: bytes.toString("base64") }),
    agentTab: (_id: string, _caller: unknown, tabId: string | null | undefined) => tabId ?? "tab-1",
    tabDialog: () => null,
  };
  const specs = createBrowserToolSpecs({ service: service as never, screenshots, screenshotDelivery });
  const computer = specs.find((spec) => spec.id === "computer")!;
  return () => computer.execute({ action: "screenshot" }, { sessionLabel: OBJECTIVE } as never) as Promise<{ content: { type: string; text?: string }[] }>;
}

function store() {
  const dataDir = mkdtempSync(path.join(tmpdir(), "browser-screenshot-"));
  return { screenshots: createBrowserScreenshotStore({ dataDir }), root: resolveBrowserScreenshotNamespaceRoot(dataDir) };
}

describe("objectiveRecord browser screenshots", () => {
  it("hands every screenshot over as a file instead of loading the result with the image, and takes it back with the browser", async () => {
    const { screenshots } = store();
    try {
      const { content } = await screenshotTool(CAPTURE, screenshots)();

      // 결과에는 그림이 없다 — 이미지 블록도, 텍스트로 새어 나온 base64 도.
      expect(content.every((block) => block.type === "text")).toBe(true);
      expect(content.map((block) => block.text ?? "").join("\n")).not.toContain(CAPTURE.toString("base64").slice(0, 64));

      const filePath = /Read the image file to see it: (.+)$/m.exec(content[0]?.text ?? "")?.[1];
      expect(filePath).toBeTruthy();
      // 좌표 계는 캡처 기준을 따른다 — 다음 클릭이 이 픽셀을 쓴다.
      expect(content[0]?.text).toMatch(/Screenshot capture 1404x1177 CSS px/);

      // 화질을 깎아 내려보내지 않는다 — 파일은 캡처 그대로다.
      expect((await readFile(filePath!)).equals(CAPTURE)).toBe(true);
      expect(statSync(filePath!).mode & 0o777).toBe(0o600);

      screenshots.release(OBJECTIVE);
      await expect(readFile(filePath!)).rejects.toThrow();
      // 파일 읽기 권한이 없는 사령관 세션은 같은 캡처를 MCP 이미지로 받으며 로컬 경로에 의존하지 않는다.
      const inline = await screenshotTool(CAPTURE, screenshots, false, "inline")();
      expect(inline.content).toContainEqual({ type: "image", mimeType: "image/jpeg", data: CAPTURE.toString("base64") });
      expect(inline.content.filter((block) => block.type === "text").map((block) => block.text).join("\n")).not.toContain("Read the image file");
    } finally {
      screenshots.cleanup();
    }
  });

  it("writes nothing when the call was already cut off", async () => {
    const { screenshots, root } = store();
    try {
      // 거둔 뒤에 끝난 캡처가 파일을 쓰면 회수가 지나간 디렉터리를 되살리며 그 페이지가 남는다.
      const { content } = await screenshotTool(CAPTURE, screenshots, true)();
      expect(content[0]?.text).toMatch(/Screenshot capture 1404x1177 CSS px/);
      expect(existsSync(root)).toBe(false);
    } finally {
      screenshots.cleanup();
    }
  });

  it("leaves a serving console's screenshots alone when a second one starts and gives up", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "browser-screenshot-"));
    const serving = createBrowserScreenshotStore({ dataDir });
    try {
      const filePath = serving.save(OBJECTIVE, CAPTURE, "jpg");

      // 같은 데이터 루트로 두 번째 Console 이 올라온다. 서버는 기동 끝에서야 runtime lock 을 잡으므로
      // 이 프로세스는 아직 자기가 질지 모른 채 만들어지고, 잠금에 실패하면 정리하며 내려간다.
      const losing = createBrowserScreenshotStore({ dataDir });
      losing.cleanup();

      expect(existsSync(filePath)).toBe(true);
    } finally {
      serving.cleanup();
    }
  });

  it("supports explicit lossless PNG capture (file, inline, and browser_batch) while keeping JPEG default and rejecting invalid formats", async () => {
    const options: StubOptions = { layout: { width: 1440, height: 900 } };
    const desktop = createStubDesktop(options);
    const service = createService(desktop);
    const { screenshots } = store();
    try {
      const fileSpecs = createBrowserToolSpecs({ service, screenshots });
      const inlineSpecs = createBrowserToolSpecs({ service, screenshots, screenshotDelivery: "inline" });
      const fileCapture = fileSpecs.find((spec) => spec.id === "capture")!;
      const fileBatch = fileSpecs.find((spec) => spec.id === "browser_batch")!;
      const inlineCapture = inlineSpecs.find((spec) => spec.id === "capture")!;
      const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

      const created = await fileSpecs.find((spec) => spec.id === "tabs_create")!.execute({}, ctx) as { content: { text: string }[] };
      const { tabId } = JSON.parse(created.content[0]!.text) as { tabId: string };

      const defaultShot = await fileCapture.execute({ tabId }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(defaultShot.isError).toBe(false);
      expect(defaultShot.content[0]?.text).toMatch(/shot-0001\.jpg$/m);

      const pngShot = await fileCapture.execute({ tabId, format: "png" }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(pngShot.isError).toBe(false);
      expect(pngShot.content[0]?.text).toMatch(/shot-0002\.png$/m);

      // 스크롤 중에도 이미지를 돌려주되 캡처 전후 어느 위치에서도 그 좌표로 입력하지 않는다.
      options.onCapture = () => { desktop.scroll.pageY = 100; };
      const inlinePng = await inlineCapture.execute({ tabId, format: "png" }, ctx) as { isError: boolean; content: { type: string; mimeType?: string; text?: string }[] };
      expect(inlinePng.isError).toBe(false);
      expect(inlinePng.content).toContainEqual(expect.objectContaining({ type: "image", mimeType: "image/png" }));

      const moving = /Geometry (\S+)\./.exec(inlinePng.content[0]?.text ?? "")?.[1];
      expect(moving).toBeTruthy();
      const computer = fileSpecs.find((spec) => spec.id === "computer")!;
      const click = (geometry_version: string) => computer.execute({ tabId, action: "left_click", coordinate: [20, 20], geometry_version }, ctx);
      await expect(click(moving!)).resolves.toMatchObject({ isError: true });
      desktop.scroll.pageY = 0;
      await expect(click(moving!)).resolves.toMatchObject({ isError: true });

      const batchPng = await fileBatch.execute({ actions: [{ name: "capture", input: { tabId, format: "png" } }] }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(batchPng.isError).toBe(false);
      expect(batchPng.content.map((b) => b.text ?? "").join("\n")).toMatch(/shot-0003\.png$/m);

      const badBatch = await fileBatch.execute({ actions: [{ name: "capture", input: { tabId, format: "webp" } }] }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(badBatch.isError).toBe(true);
      expect(badBatch.content.map((b) => b.text ?? "").join("\n")).toContain("browser_arguments_invalid");

      // 같은 크기와 배율에서도 스크롤 전 좌표로 다른 대상을 누르지 않는다.
      const geometry_version = await service.geometryVersion(OBJECTIVE, tabId);
      desktop.scroll.pageY = 300.5;
      const stale = await click(geometry_version) as { isError: boolean; content: { text: string }[] };
      expect(stale.isError).toBe(true);
      expect(stale.content[0]?.text).toContain("browser_viewport_stale");
      expect(desktop.cdpCalls.some(call => call.method === "Input.dispatchMouseEvent")).toBe(false);

      const cdpShots = desktop.cdpCalls.filter((call) => call.method === "Page.captureScreenshot").map((call) => ({ format: call.params.format, quality: call.params.quality }));
      expect(cdpShots).toEqual([
        { format: "jpeg", quality: 80 },
        { format: "png", quality: undefined },
        { format: "png", quality: undefined },
        { format: "png", quality: undefined },
      ]);
    } finally {
      service.endAgentSession(OBJECTIVE);
      await service.dispose();
      screenshots.cleanup();
    }
  });
});

type StubOptions = {
  /** 있으면 refreshTab 이 읽는 항법 이력과 페이지가 선언한 아이콘을 이 값으로 답한다. */
  page?: { url: string; favicon?: string };
  layout?: { width: number; height: number };
  resolveNode?: "ok" | "detached";
  box?: { content: number[] };
  hit?: { ok: boolean; reason?: string; x: number; y: number; disabled: boolean; hit: { tag: string; id: string | null; text: string; disabled: boolean; selector: string } | null };
  onDispatch?: () => void;
  mainFrame?: { id: string; url: string; loaderId: string };
  onCapture?: () => void;
  delayBoxMs?: number;
  detachOnNavigate?: boolean;
};

function createStubDesktop(options: StubOptions = {}) {
  const listeners = new Set<CdpListener>();
  const sizes = new Map<string, { width: number; height: number; scale: number }>();
  const layouts = new Map<string, { width: number; height: number }>();
  let seq = 0;
  let lastViewId = "view-stub";
  const defaultLayout = options.layout ?? { width: 1386, height: 1163 };
  const captureClips: Array<{ x?: number; y?: number; width?: number; height?: number; scale?: number }> = [];
  const cdpCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const deviceMetrics: Array<Record<string, unknown>> = [];
  const desktop = {
    scroll: { pageX: 0, pageY: 0 },
    captureClips,
    cdpCalls,
    deviceMetrics,
    currentHost: "local" as string | null,
    onSurface: () => () => undefined,
    surfaceState: () => null,
    setTabOpenFull: () => undefined,
    get connected() { return true; },
    closed: new Promise<void>(() => undefined),
    viewSize: (id: string) => sizes.get(id) ?? null,
    viewDialog: () => null,
    viewObjective: () => OBJECTIVE,
    place: () => undefined,
    bindView: () => undefined,
    setHost: () => false,
    subscriberOpened: () => undefined,
    subscriberClosed: () => undefined,
    snapshot: () => ({ generation: 0, views: [], commands: [] }),
    emptySnapshot: () => ({ generation: 0, views: [], commands: [] }),
    relay: () => undefined,
    publish: () => undefined,
    on(listener: CdpListener) { listeners.add(listener); return () => listeners.delete(listener); },
    emit(event: CdpEvent) { for (const listener of listeners) listener(event); },
    setPaneSize(size: { width: number; height: number; scale?: number }, id = lastViewId) {
      const next = { width: size.width, height: size.height, scale: size.scale ?? 1 };
      sizes.set(id, next);
      desktop.emit({ method: "Fleet.viewResized", params: next, sessionId: id });
    },
    setLayout(next: { width: number; height: number }, id = lastViewId) { layouts.set(id, next); },
    async send<T = Record<string, unknown>>(method: string, _params: Record<string, unknown> = {}, _sessionId?: string): Promise<T> {
      cdpCalls.push({ method, params: _params });
      switch (method) {
        case "Browser.getVersion":
          return { product: "Chrome/150.0.0.0", userAgent: "Mozilla/5.0 Chrome/150.0.0.0", protocolVersion: "1.3" } as T;
        case "Target.createBrowserContext":
          return { browserContextId: "ctx-stub" } as T;
        case "Target.createTarget": {
          lastViewId = `view-stub-${++seq}`;
          const initial = options.layout ?? { width: 1280, height: 800 };
          sizes.set(lastViewId, { width: initial.width, height: initial.height, scale: 1 });
          return { targetId: lastViewId } as T;
        }
        case "Target.attachToTarget":
          return { sessionId: String(_params.targetId ?? lastViewId) } as T;
        case "Target.activateTarget":
        case "Target.closeTarget":
        case "Target.disposeBrowserContext":
        case "Page.enable":
        case "Runtime.enable":
        case "Network.enable":
        case "Log.enable":
        case "DOM.enable":
        case "Emulation.setFocusEmulationEnabled":
        case "Emulation.setUserAgentOverride":
        case "Emulation.clearDeviceMetricsOverride":
        case "Emulation.setEmulatedMedia":
          return {} as T;
        case "Emulation.setDeviceMetricsOverride":
          deviceMetrics.push(_params);
          return {} as T;
        case "Page.navigate": {
          if (options.detachOnNavigate) desktop.emit({ method: "Target.detachedFromTarget", params: {}, sessionId: _sessionId });
          desktop.emit({ method: "Page.loadEventFired", params: {}, sessionId: _sessionId });
          return {} as T;
        }
        case "Page.getLayoutMetrics": {
          const id = String(_sessionId ?? lastViewId);
          const size = sizes.get(id);
          const box = layouts.get(id) ?? (size ? { width: size.width, height: size.height } : defaultLayout);
          return { cssVisualViewport: desktop.scroll, cssLayoutViewport: { clientWidth: box.width, clientHeight: box.height } } as T;
        }
        case "Page.getFrameTree":
          return { frameTree: { frame: options.mainFrame } } as T;
        case "Page.captureScreenshot":
          options.onCapture?.();
          captureClips.push((_params.clip ?? {}) as { scale?: number });
          return { data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" } as T;
        case "DOM.resolveNode":
          if (options.resolveNode === "detached") throw new CdpError(method, -32000, "Node with given id does not belong to the document (detached)");
          return { object: { objectId: "obj-1" } } as T;
        case "DOM.getBoxModel": {
          if (options.delayBoxMs) await new Promise((resolve) => setTimeout(resolve, options.delayBoxMs));
          const content = options.box?.content ?? [10, 10, 30, 10, 30, 30, 10, 30];
          return { model: { content } } as T;
        }
        case "Runtime.callFunctionOn": {
          const declaration = String((_params as { functionDeclaration?: string }).functionDeclaration ?? "");
          if (declaration.includes("scrollIntoView")) return {} as T;
          if (declaration.includes("elementFromPoint") || declaration.includes("getBoundingClientRect")) {
            return {
              result: {
                value: options.hit ?? { ok: true, x: 20, y: 20, disabled: false, hit: { tag: "button", id: "go", text: "Go", disabled: false, selector: "button#go" } },
              },
            } as T;
          }
          return { result: { value: undefined } } as T;
        }
        case "Page.getNavigationHistory":
          return (options.page ? { currentIndex: 0, entries: [{ url: options.page.url, title: "" }] } : {}) as T;
        case "Runtime.evaluate":
          return { result: options.page?.favicon ? { type: "string", value: options.page.favicon } : { type: "undefined" } } as T;
        case "Input.dispatchMouseEvent":
          options.onDispatch?.();
          return {} as T;
        default:
          return {} as T;
      }
    },
    async close() { return; },
  };
  return desktop;
}

type StubDesktop = ReturnType<typeof createStubDesktop>;

function createService(desktop: StubDesktop) {
  return new BrowserService({
    enabled: () => true,
    availability: () => ({ available: true, reason: null, host: "local" }),
    log: () => undefined,
    desktop: desktop as unknown as DesktopEngine,
    defaultProfile: { read: () => null, write: () => undefined },
  });
}

describe("objectiveRecord browser service contracts", () => {
  it("reports a tab lost during navigation as a browser error rather than a successful missing tab", async () => {
    const service = createService(createStubDesktop({ detachOnNavigate: true }));
    const { screenshots } = store();
    try {
      const specs = createBrowserToolSpecs({ service, screenshots });
      const context = { sessionLabel: OBJECTIVE } as never;
      const created = await specs.find((spec) => spec.id === "tabs_create")!.execute({}, context) as { content: { text: string }[] };
      const { tabId } = JSON.parse(created.content[0]!.text);
      const result = await specs.find((spec) => spec.id === "navigate")!.execute({ url: "http://localhost/", tabId }, context) as { isError: boolean; content: { text: string }[] };
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({ error: "browser_tab_not_found", tabId });
      expect(service.state(OBJECTIVE).tabs).toEqual([]);
    } finally {
      service.endAgentSession(OBJECTIVE);
      await service.dispose();
      screenshots.cleanup();
    }
  });

  it("hands the desktop chrome a data: icon instead of the page's http icon URL its CSP blocks", async () => {
    const iconUrl = "http://localhost/favicon.ico";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } }));
    const desktop = createStubDesktop({ page: { url: "http://localhost/", favicon: iconUrl } });
    const service = createService(desktop);
    try {
      await service.createTab(OBJECTIVE, "http://localhost/", "user", { show: true });
      const bindingCall = desktop.cdpCalls.find((call) => call.method === "Runtime.addBinding");
      // 메인 월드 스크립트(window.chrome 표면)는 worldName 이 없다 — 격리 월드 관찰자만 본다.
      const observerCall = desktop.cdpCalls.find((call) => call.method === "Page.addScriptToEvaluateOnNewDocument" && typeof call.params.worldName === "string");
      expect(typeof bindingCall?.params.executionContextName).toBe("string");
      expect(bindingCall?.params.executionContextName).toBeTruthy();
      expect(observerCall?.params.worldName).toBe(bindingCall?.params.executionContextName);
      // 크롬 문서는 img-src data: 만 연다 — 원본 URL 이 아니라 그릴 수 있는 data: URL 을 실어야 한다.
      await vi.waitFor(() => expect(service.viewerSnapshot(OBJECTIVE).chrome?.tabs[0]?.favicon).toBe(`data:image/png;base64,${png.toString("base64")}`), { timeout: 3_000 });
      // Console 상태는 원본 URL 을 유지한다 — 이력과 파비콘 프록시가 그 값을 쓴다.
      expect(service.state(OBJECTIVE).tabs[0]?.favicon).toBe(iconUrl);
    } finally {
      fetched.mockRestore();
      await service.dispose();
    }
  });

  it("restores desktop viewport from the native pane instead of keeping the previous preset", async () => {
    const desktop = createStubDesktop({ layout: { width: 1386, height: 1163 } });
    const service = createService(desktop);
    try {
      await service.createTab(OBJECTIVE, null, "agent", { show: true });
      desktop.setPaneSize({ width: 1386, height: 1163, scale: 2 });

      await service.setViewport(OBJECTIVE, { preset: "mobile" }, "agent");
      expect(service.state(OBJECTIVE).viewport).toMatchObject({ width: 375, height: 812, preset: "mobile", touch: true });
      expect(desktop.cdpCalls.filter((c) => c.method === "Emulation.setTouchEmulationEnabled").at(-1)?.params).toEqual({ enabled: true, maxTouchPoints: 5 });

      // mobile 프리셋과 명시 크기를 함께 주면 명시 크기를 유지하고 생략된 축만 프리셋 기본값을 쓴다.
      const customMobile = await service.setViewport(OBJECTIVE, { preset: "mobile", width: 390, height: 844 }, "agent");
      expect(customMobile).toMatchObject({ width: 390, height: 844, preset: "mobile", touch: true });
      expect(desktop.deviceMetrics.at(-1)).toMatchObject({ width: 390, height: 844, mobile: true });
      const partialMobile = await service.setViewport(OBJECTIVE, { preset: "mobile", width: 412 }, "agent");
      expect(partialMobile).toMatchObject({ width: 412, height: 812, preset: "mobile", touch: true });

      // desktop 복귀: 직전 크기가 아니라 pane 실측이며 터치 에뮬레이션을 해제한다.
      const restored = await service.setViewport(OBJECTIVE, { preset: "responsive" }, "agent");
      expect(restored).toMatchObject({ width: 1386, height: 1163, preset: "responsive", touch: false });
      expect(service.state(OBJECTIVE).viewport).toMatchObject({ width: 1386, height: 1163, preset: "responsive", touch: false });
      expect(desktop.cdpCalls.filter((c) => c.method === "Emulation.setTouchEmulationEnabled").at(-1)?.params).toEqual({ enabled: false });

      // 커스텀 좁은 뷰포트에서도 touch: true 로 터치 에뮬레이션을 켤 수 있다.
      const narrowTouch = await service.setViewport(OBJECTIVE, { preset: "responsive", width: 390, height: 844, touch: true }, "agent");
      expect(narrowTouch).toMatchObject({ width: 390, height: 844, preset: "responsive", setBy: "agent", touch: true });
      expect(desktop.deviceMetrics.at(-1)).toMatchObject({ width: 390, height: 844, mobile: true });
      expect(desktop.cdpCalls.filter((c) => c.method === "Emulation.setTouchEmulationEnabled").at(-1)?.params).toEqual({ enabled: true, maxTouchPoints: 5 });

      // 임의 크기는 실제 에뮬레이션으로 잠근다(pane 과 분리).
      const custom = await service.setViewport(OBJECTIVE, { preset: "responsive", width: 1200, height: 900 }, "agent");
      expect(custom).toMatchObject({ width: 1200, height: 900, preset: "responsive", setBy: "agent", touch: false });
      expect(desktop.cdpCalls.filter((c) => c.method === "Emulation.setTouchEmulationEnabled").at(-1)?.params).toEqual({ enabled: false });
    } finally {
      await service.dispose();
    }
  });

  it("clears setBy when a user responsive size returns to the pane", async () => {
    const desktop = createStubDesktop({ layout: { width: 720, height: 568 } });
    const service = createService(desktop);
    try {
      await service.createTab(OBJECTIVE, null, "user", { show: true });
      desktop.setPaneSize({ width: 720, height: 568, scale: 2 });
      const fitted = await service.setViewport(OBJECTIVE, { preset: "responsive", width: 500, height: 850 }, "user");
      expect(fitted).toMatchObject({ width: 500, height: 850, preset: "responsive", setBy: "user" });
      const restored = await service.setViewport(OBJECTIVE, { preset: "responsive" }, "user");
      expect(restored.setBy).toBeNull();
      expect(service.state(OBJECTIVE).viewport).toMatchObject({ preset: "responsive", setBy: null });
    } finally {
      await service.dispose();
    }
  });

  it("emulates an explicit responsive size instead of resizing the native pane", async () => {
    const desktop = createStubDesktop({ layout: { width: 900, height: 700 } });
    const service = createService(desktop);
    try {
      const tab = await service.createTab(OBJECTIVE, null, "user", { show: true });
      desktop.setPaneSize({ width: 900, height: 700, scale: 1 });
      const fitted = await service.setViewport(OBJECTIVE, { preset: "responsive", width: 500, height: 850 }, "user");
      expect(fitted).toMatchObject({ width: 500, height: 850, preset: "responsive", setBy: "user" });

      // 셸은 뷰 bounds 를 논리 크기로 바꾸지 않는다 — 논리 크기는 에뮬레이션으로 서고, pane 실측 변화는 그 값을 흔들지 않는다.
      desktop.setPaneSize({ width: 412, height: 700, scale: 1 });
      expect(await service.geometryVersion(OBJECTIVE, tab.id)).toBe(`${tab.id}:500x850:1:0,0`);

      const shot = await service.screenshot(OBJECTIVE, { tabId: tab.id, format: "jpeg" });
      expect(desktop.captureClips.at(-1)).toMatchObject({ x: 0, y: 0, width: 500, height: 850, scale: 1 });
      expect(shot.staleViewport).toBe(false);
      expect(shot.width).toBe(500);
      expect(shot.height).toBe(850);
      expect(shot.layout).toEqual({ width: 500, height: 850 });
      expect(shot.viewport).toEqual({ width: 500, height: 850, preset: "responsive", followsPane: false });
      expect(service.state(OBJECTIVE).viewport).toMatchObject({ width: 500, height: 850, preset: "responsive", setBy: "user" });

      // 호스트 창 크기가 바뀌어도 논리 크기는 그대로다.
      desktop.setPaneSize({ width: 353, height: 600, scale: 1 });
      expect(await service.geometryVersion(OBJECTIVE, tab.id)).toBe(`${tab.id}:500x850:1:0,0`);
    } finally {
      await service.dispose();
    }
  });

  it("keeps the space viewport while a remote fit is active and drops only the fit on engine close", async () => {
    const desktop = createStubDesktop({ layout: { width: 900, height: 700 } });
    const service = createService(desktop);
    try {
      const tab = await service.createTab(OBJECTIVE, null, "user", { show: true });
      desktop.setPaneSize({ width: 900, height: 700, scale: 1 });

      // 원격 맞춤은 스페이스의 뷰포트·프리셋을 덮어쓰지 않고, 실행 측은 그 크기를 에뮬레이션한다.
      const fitted = await service.setViewport(OBJECTIVE, { preset: "responsive", width: 320, height: 640 }, "user", "default", { remoteFit: "set" });
      expect(fitted).toMatchObject({ width: 320, height: 640, preset: "responsive", setBy: null });
      expect(desktop.deviceMetrics.at(-1)).toMatchObject({ width: 320, height: 640, mobile: false });
      expect(await service.geometryVersion(OBJECTIVE, tab.id)).toBe(`${tab.id}:320x640:1:0,0`);
      const opSpaces = (service as unknown as { objectiveRecords: Map<string, { spaces: Map<string, { remoteFit: { width: number; height: number } | null; viewport: { width: number; height: number; preset: string; setBy: string | null }; viewportFollowsPane: boolean }> }> }).objectiveRecords.get(OBJECTIVE)!.spaces;
      expect(opSpaces.get("default")).toMatchObject({ viewportFollowsPane: true, viewport: { width: 900, height: 700, preset: "responsive", setBy: null }, remoteFit: { width: 320, height: 640 } });

      // 맞춤 중에 프리셋을 고르면 프리셋이 이긴다 — 스테이지 리스를 기다리지 않고 맞춤을 걷는다.
      await service.setViewport(OBJECTIVE, { preset: "mobile" }, "user", "default");
      expect(opSpaces.get("default")!.remoteFit).toBeNull();
      expect(opSpaces.get("default")).toMatchObject({ viewportFollowsPane: false, viewport: { preset: "mobile", setBy: "user" } });
      expect(desktop.deviceMetrics.at(-1)).toMatchObject({ width: 375, height: 812, mobile: true });

      // 맞춤은 그 뒤에도 프리셋을 덮어쓰지 않고 자기 크기만 에뮬레이션한다.
      await service.setViewport(OBJECTIVE, { preset: "responsive", width: 320, height: 640 }, "user", "default", { remoteFit: "set" });
      expect(desktop.deviceMetrics.at(-1)).toMatchObject({ width: 320, height: 640, mobile: false });
      expect(opSpaces.get("default")).toMatchObject({ viewport: { preset: "mobile", setBy: "user" }, remoteFit: { width: 320, height: 640 } });

      // 실행 측이 제어권을 가져오면(Console 원격 제어 회수) 리스 만료를 기다리지 않고 맞춤이 걷힌다.
      service.setControl(OBJECTIVE, "default", "take");
      expect(opSpaces.get("default")!.remoteFit).toBeNull();
      expect(desktop.deviceMetrics.at(-1)).toMatchObject({ width: 375, height: 812, mobile: true });

      // 원격 세션이 끝나도 같은 자리에서 걷힌다.
      await service.setViewport(OBJECTIVE, { preset: "responsive", width: 320, height: 640 }, "user", "default", { remoteFit: "set" });
      service.clearAllRemoteFits();
      expect(opSpaces.get("default")!.remoteFit).toBeNull();
      expect(desktop.deviceMetrics.at(-1)).toMatchObject({ width: 375, height: 812, mobile: true });

      // 엔진이 사라지면 리스 타이머를 기다리지 않고 맞춤만 걷는다 — 스페이스의 뷰포트는 그대로다.
      await service.stopEngine();
      expect(opSpaces.get("default")!.remoteFit).toBeNull();
      expect(opSpaces.get("default")).toMatchObject({ viewportFollowsPane: false, viewport: { preset: "mobile", setBy: "user" } });
    } finally {
      await service.dispose();
    }
  });

  it("clears remoteFit only for the session that owns it on disconnect or explicit clear", async () => {
    const desktop = createStubDesktop({ layout: { width: 900, height: 700 } });
    const service = createService(desktop);
    const spaceOne = "commodore:space-1";
    const spaceTwo = "commodore:space-2";
    try {
      await service.createTab(OBJECTIVE, null, "user", { show: true, spaceId: spaceOne });
      await service.createTab(OBJECTIVE, null, "user", { show: false, spaceId: spaceTwo });
      desktop.setPaneSize({ width: 900, height: 700, scale: 1 });
      const opSpaces = (service as unknown as {
        objectiveRecords: Map<string, { spaces: Map<string, { remoteFit: { width: number; height: number; owner: string | null } | null }> }>;
      }).objectiveRecords.get(OBJECTIVE)!.spaces;

      // 세션 A는 spaceOne, 세션 B는 spaceTwo에 각자 원격 맞춤을 세운다.
      await service.setViewport(OBJECTIVE, { preset: "responsive", width: 320, height: 640 }, "user", spaceOne, { remoteFit: "set", remoteFitOwner: "session-a" });
      await service.setViewport(OBJECTIVE, { preset: "responsive", width: 410, height: 720 }, "user", spaceTwo, { remoteFit: "set", remoteFitOwner: "session-b" });
      expect(opSpaces.get(spaceOne)?.remoteFit).toMatchObject({ width: 320, height: 640, owner: "session-a" });
      expect(opSpaces.get(spaceTwo)?.remoteFit).toMatchObject({ width: 410, height: 720, owner: "session-b" });

      // 세션 A가 끊어지면 spaceOne의 맞춤만 걷히고 세션 B가 소유한 spaceTwo의 맞춤은 유지된다.
      service.clearRemoteFitsForOwner("session-a");
      expect(opSpaces.get(spaceOne)?.remoteFit).toBeNull();
      expect(opSpaces.get(spaceTwo)?.remoteFit).toMatchObject({ width: 410, height: 720, owner: "session-b" });

      // 세션 A가 spaceOne에 다시 세운 뒤 세션 B가 덮어썼을 때, 세션 A의 뒤늦은 clear는 세션 B의 맞춤을 지우지 않는다.
      await service.setViewport(OBJECTIVE, { preset: "responsive", width: 320, height: 640 }, "user", spaceOne, { remoteFit: "set", remoteFitOwner: "session-a" });
      await service.setViewport(OBJECTIVE, { preset: "responsive", width: 500, height: 800 }, "user", spaceOne, { remoteFit: "set", remoteFitOwner: "session-b" });
      await service.setViewport(OBJECTIVE, {}, "user", spaceOne, { remoteFit: "clear", remoteFitOwner: "session-a" });
      expect(opSpaces.get(spaceOne)?.remoteFit).toMatchObject({ width: 500, height: 800, owner: "session-b" });

      // 소유자 본인(session-b)의 명시적 clear는 정상 해제된다.
      await service.setViewport(OBJECTIVE, {}, "user", spaceOne, { remoteFit: "clear", remoteFitOwner: "session-b" });
      expect(opSpaces.get(spaceOne)?.remoteFit).toBeNull();
      expect(opSpaces.get(spaceTwo)?.remoteFit).toMatchObject({ width: 410, height: 720, owner: "session-b" });
    } finally {
      await service.dispose();
    }
  });

  it("rejects a mapped but detached ref as a stale reference before dispatching a pointer", async () => {
    const dispatches: string[] = [];
    const desktop = createStubDesktop({
      resolveNode: "detached",
      onDispatch: () => { dispatches.push("pointer"); },
    });
    const service = createService(desktop);
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { show: true });
      // read_page 가 남긴 것처럼 매핑만 있고 노드는 이미 떨어졌다.
      const opTab = (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { refs: Map<string, number> }> }> }).objectiveRecords.get(OBJECTIVE)!.tabs.get(tab.id)!;
      opTab.refs.set("ref_1", 99);

      await expect(service.clickRef(OBJECTIVE, "ref_1", { button: "left", clickCount: 1 })).rejects.toMatchObject({
        code: "browser_ref_unknown",
      });
      expect(dispatches).toEqual([]);
    } finally {
      await service.dispose();
    }
  });

  it("does not dispatch a pointer after the agent call is aborted during ref settling", async () => {
    const dispatches: string[] = [];
    const desktop = createStubDesktop({
      delayBoxMs: 40,
      box: { content: [0, 0, 10, 0, 10, 10, 0, 10] },
      onDispatch: () => { dispatches.push("pointer"); },
    });
    const service = createService(desktop);
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { show: true });
      const opTab = (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { refs: Map<string, number> }> }> }).objectiveRecords.get(OBJECTIVE)!.tabs.get(tab.id)!;
      opTab.refs.set("ref_1", 7);

      const controller = new AbortController();
      const pending = service.clickRef(OBJECTIVE, "ref_1", { button: "left", clickCount: 1, signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 10));
      controller.abort();
      await expect(pending).rejects.toThrow(/browser_call_interrupted/);
      expect(dispatches).toEqual([]);
    } finally {
      await service.dispose();
    }
  });

  it("links a preview only to the confirmed document, even across same-URL reloads", async () => {
    const frame = { id: "main", url: "https://example.com/", loaderId: "private-loader" };
    const options: StubOptions = { mainFrame: frame };
    const desktop = createStubDesktop(options);
    const service = createService(desktop);
    const commit = () => desktop.emit({ method: "Page.frameNavigated", sessionId: "view-stub-1", params: { frame } });
    const capture = () => service.screenshot(OBJECTIVE, { includeSource: true });
    try {
      const tab = await service.createTab(OBJECTIVE, null, "user", { show: true });
      expect((await capture()).source).toBeUndefined();
      commit();
      options.onCapture = () => { desktop.scroll.pageY = 100; };
      const first = (await capture()).source;
      expect(first).toEqual({ tabId: tab.id, spaceId: tab.spaceId, documentId: expect.any(String) });
      expect(first!.documentId).not.toBe(frame.loaderId);
      expect(service.state(OBJECTIVE).tabs[0]?.documentId).toBe(first!.documentId);

      // 엔진의 문서는 바뀌었으나 이동 이벤트가 아직 도착하지 않았다.
      options.onCapture = () => { frame.loaderId = "second"; };
      expect((await capture()).source).toBeUndefined();
      commit();
      const second = service.state(OBJECTIVE).tabs[0]?.documentId;
      expect(second).toBeTruthy();
      expect(second).not.toBe(first!.documentId);
      desktop.emit({ method: "Page.navigatedWithinDocument", sessionId: "view-stub-1", params: { frameId: frame.id, url: "https://example.com/next" } });
      const next = service.state(OBJECTIVE).tabs[0]?.documentId;
      expect(next).not.toBe(second);

      // 캡처 도중 이동 후 원래 loader 로 돌아와도 이전 문서로 연결하지 않는다.
      options.onCapture = () => {
        frame.loaderId = "third";
        commit();
        frame.loaderId = "second";
        commit();
      };
      expect((await capture()).source).toBeUndefined();
      expect(service.state(OBJECTIVE).tabs[0]?.documentId).not.toBe(next);
      frame.loaderId = "";
      commit();
      expect(service.state(OBJECTIVE).tabs[0]?.documentId).toBeUndefined();
    } finally {
      await service.dispose();
    }
  });

  it("flags a stale stored viewport against layout before healing, while capture uses layout geometry", async () => {
    const desktop = createStubDesktop({ layout: { width: 1386, height: 1163 } });
    const service = createService(desktop);
    try {
      await service.createTab(OBJECTIVE, null, "agent", { show: true });
      desktop.setPaneSize({ width: 1386, height: 1163, scale: 1 });
      await service.setViewport(OBJECTIVE, { preset: "mobile" }, "agent");
      // 에뮬레이션을 직접 걷어 layout 만 desktop 크기로 두고, 저장 뷰포트는 mobile 로 남겨 stale 을 재현한다.
      desktop.setLayout({ width: 1386, height: 1163 });
      const op = (service as unknown as { objectiveRecords: Map<string, { spaces: Map<string, { viewportFollowsPane: boolean }> }> }).objectiveRecords.get(OBJECTIVE)!;
      for (const space of op.spaces.values()) space.viewportFollowsPane = true;

      const shot = await service.screenshot(OBJECTIVE, { format: "jpeg" });
      expect(shot.staleViewport).toBe(true);
      expect(shot.width).toBe(1386);
      expect(shot.height).toBe(1163);
      expect(shot.layout).toEqual({ width: 1386, height: 1163 });
    } finally {
      await service.dispose();
    }
  });

  it("captures from a parked tab's own size without Companion placement or the active pane", async () => {
    const desktop = createStubDesktop({ layout: { width: 1280, height: 800 } });
    const service = createService(desktop);
    try {
      const first = await service.createTab(OBJECTIVE, null, "agent", { show: true });
      desktop.setPaneSize({ width: 800, height: 600, scale: 1 });
      const second = await service.createTab(OBJECTIVE, null, "agent", { show: true });
      desktop.setPaneSize({ width: 1280, height: 800, scale: 1 });
      await service.selectTab(OBJECTIVE, first.id);

      const parked = await service.screenshot(OBJECTIVE, { tabId: second.id, format: "jpeg" });
      expect(parked.layout).toEqual({ width: 1280, height: 800 });
      expect(parked.width).toBe(1280);
      expect(parked.height).toBe(800);

      const shown = await service.screenshot(OBJECTIVE, { tabId: first.id, format: "jpeg" });
      expect(shown.layout).toEqual({ width: 800, height: 600 });
      expect(shown.width).toBe(800);
      expect(shown.height).toBe(600);

      // 스크롤바: 뷰포트와 캡처 크기는 페이지가 읽는 값이 아니라 Desktop 이 아는 뷰 크기(스크롤바 포함)다 — 레이아웃 메트릭이 더 좁게 보고해도 따르지 않는다.
      const firstTarget = (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { targetId: string }> }> }).objectiveRecords.get(OBJECTIVE)!.tabs.get(first.id)!.targetId;
      desktop.setPaneSize({ width: 640, height: 800, scale: 1 }, firstTarget);
      desktop.setLayout({ width: 625, height: 800 }, firstTarget);
      const overflow = await service.screenshot(OBJECTIVE, { tabId: first.id, format: "jpeg" });
      expect(overflow.layout).toEqual({ width: 640, height: 800 });
      expect(overflow.width).toBe(640);
      expect(overflow.height).toBe(800);

      // 고DPI: 에이전트 캡처는 출력 1px = CSS 1px 계약을 지키고, 시트의 device 요청만 화면 배율로 찍는다 — 보고 크기는 둘 다 CSS px.
      desktop.setPaneSize({ width: 625, height: 800, scale: 2 }, firstTarget);
      const agent = await service.screenshot(OBJECTIVE, { tabId: first.id, format: "jpeg" });
      const device = await service.screenshot(OBJECTIVE, { tabId: first.id, format: "png", resolution: "device" });
      expect(desktop.captureClips.slice(-2).map((clip) => clip.scale)).toEqual([0.5, 1]);
      expect([agent.width, agent.height, device.width, device.height]).toEqual([625, 800, 625, 800]);
    } finally {
      await service.dispose();
    }
  });
});

describe("objectiveRecord browser tool target admission", () => {
  it("requires a click target and forwards abortable ref clicks through the service", async () => {
    const { screenshots } = store();
    const calls: Array<{ name: string; signalAborted: boolean }> = [];
    const service = {
      agentCall: (_id: string, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<unknown>) => run(signal ?? new AbortController().signal),
      screenshot: () => { throw new Error("Input must not capture without opt-in"); },
      targetRef: async () => "ref_1",
      evaluate: async () => ({ value: "https://actual.test/", error: null }),
      clickAt: async (_op: string, _x: number, _y: number, options: { signal?: AbortSignal }) => {
        calls.push({ name: "clickAt", signalAborted: options.signal?.aborted === true });
        return { dispatched: true as const, x: 1, y: 2, button: "left" as const, clickCount: 1, ref: null, hit: null, note: null };
      },
      clickRef: async (_op: string, _ref: string, options: { signal?: AbortSignal }) => {
        calls.push({ name: "clickRef", signalAborted: options.signal?.aborted === true });
        return { dispatched: true as const, x: 3, y: 4, button: "left" as const, clickCount: 1, ref: "ref_1", hit: null, note: null };
      },
      agentTab: (_id: string, _caller: unknown, tabId: string | null | undefined) => tabId ?? "tab-1",
      assertAgentControl: () => {},
      tabDialog: () => null,
      agentTabs: () => ({ viewport: { width: 1404, height: 1177 } }),
      elementState: async () => ({ tag: "button", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null, value: null, text: "", attributes: {} }),
    };
    const computer = createBrowserToolSpecs({ service: service as never, screenshots }).find((spec) => spec.id === "computer")!;

    const missing = await computer.execute({ action: "left_click" }, { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never) as { isError: boolean; content: { text?: string }[] };
    expect(missing.isError).toBe(true);
    expect(missing.content.some((block) => block.text?.includes("browser_click_target_required"))).toBe(true);

    const byRef = await computer.execute({ action: "left_click", ref: "ref_1" }, { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never) as { isError: boolean };
    expect(byRef.isError).toBe(false);
    expect(calls.some((call) => call.name === "clickRef" && call.signalAborted === false)).toBe(true);
    // 후속 조건 시간 초과는 제출을 다시 보내거나 자동 캡처를 만드는 이유가 아니다.
    const act = createBrowserToolSpecs({ service: service as never, screenshots }).find((spec) => spec.id === "act")!;
    const before = calls.length;
    const result = await act.execute({ action: "click", target: { ref: "ref_1" }, expect: { url: "https://expected.test/" }, timeout_ms: 0 }, { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never) as { isError: boolean; content: { text: string }[] };
    expect(result.isError).toBe(false);
    expect(calls.length - before).toBe(1);
    expect(JSON.parse(result.content[0]!.text).verification.matched).toBe(false);
    screenshots.cleanup();
  });

  it("advertises flat single-type schemas across all 21 browser tools for Antigravity compatibility", () => {
    const { screenshots } = store();
    const specs = createBrowserToolSpecs({ service: {} as never, screenshots });
    expect(specs.map((spec) => spec.id)).toContain("act");
    expect(specs).toHaveLength(21);
    const walk = (node: unknown, trail: string): void => {
      if (!node || typeof node !== "object") return;
      const rec = node as Record<string, unknown>;
      expect(rec.anyOf, `anyOf forbidden at ${trail}`).toBeUndefined();
      expect(rec.oneOf, `oneOf forbidden at ${trail}`).toBeUndefined();
      expect(Array.isArray(rec.type), `array type forbidden at ${trail}`).toBe(false);
      for (const [k, v] of Object.entries(rec)) walk(v, `${trail}.${k}`);
    };
    for (const spec of specs) walk(spec.parameters, spec.id);
    screenshots.cleanup();
  });

  it("compresses AX snapshots, flags max_depth truncation, preserves refs across find, and isolates tab viewports", async () => {
    const desktop = createStubDesktop({ layout: { width: 1280, height: 800 } });
    const baseSend = desktop.send.bind(desktop);
    desktop.send = async <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> => {
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Doc" }, childIds: ["2", "3"] },
            { nodeId: "2", parentId: "1", role: { value: "link" }, name: { value: "Open" }, backendDOMNodeId: 101, childIds: ["2a", "2b"] },
            { nodeId: "2a", parentId: "2", role: { value: "StaticText" }, name: { value: "Open" }, backendDOMNodeId: 102 },
            { nodeId: "2b", parentId: "2", role: { value: "InlineTextBox" }, name: { value: "Open" }, backendDOMNodeId: 103 },
            { nodeId: "3", parentId: "1", role: { value: "generic" }, childIds: ["4"] },
            { nodeId: "4", parentId: "3", role: { value: "generic" }, childIds: ["5"] },
            { nodeId: "5", parentId: "4", role: { value: "button" }, name: { value: "Deep Action" }, backendDOMNodeId: 105 },
          ],
        } as T;
      }
      return baseSend<T>(method, params, sessionId);
    };
    const service = createService(desktop);
    const tabA = await service.createTab(OBJECTIVE, "https://example.test/a", "agent");
    const tabB = await service.createTab(OBJECTIVE, "https://example.test/b", "agent");
    try {
      const full = await service.readPage(OBJECTIVE, { tabId: tabA.id, filter: "all" });
      expect(full.text).not.toContain("InlineTextBox");
      expect(full.text).not.toContain('StaticText "Open"');
      expect(full.refs).toBe(2);
      const shallow = await service.readPage(OBJECTIVE, { tabId: tabA.id, filter: "interactive", maxDepth: 1 });
      expect(shallow.truncated).toBe(true);
      expect(shallow.text).toContain("truncated by max_depth=1");

      const firstRef = /\[(ref_o\d+_1)\]/.exec(full.text)?.[1];
      expect(firstRef).toBeTruthy();
      const found = await service.find(OBJECTIVE, "Deep Action", tabA.id);
      expect(found).toContain("Deep Action");
      // find() must preserve prior observation refs
      await expect(service.targetRef(OBJECTIVE, { ref: firstRef! }, tabA.id)).resolves.toBe(firstRef);

      // A3: tab-scoped viewport leaves sibling tab untouched
      desktop.deviceMetrics.length = 0;
      const vp = await service.setViewport(OBJECTIVE, { preset: "mobile" }, "agent", tabA.spaceId, { tabId: tabA.id });
      expect(vp.width).toBe(375);
      expect(desktop.deviceMetrics).toHaveLength(1);
      const state = service.state(OBJECTIVE);
      expect(state.tabs.find((t) => t.id === tabA.id)?.viewport?.width).toBe(375);
      expect(state.tabs.find((t) => t.id === tabB.id)?.viewport).toBeUndefined();

      // Color and reducedMotion alone follow the native pane, preserve each other, and stay isolated per tab.
      // An explicit desktop tab, unlike an inheriting sibling, also stays native when its space is mobile.
      await service.setViewport(OBJECTIVE, { preset: "responsive" }, "user", tabA.spaceId);
      desktop.deviceMetrics.length = 0;
      await service.setViewport(OBJECTIVE, { colorScheme: "dark" }, "agent", tabA.spaceId, { tabId: tabA.id });
      const withMotion = await service.setViewport(OBJECTIVE, { reducedMotion: "reduce" }, "agent", tabA.spaceId, { tabId: tabA.id });
      expect(withMotion).toMatchObject({ colorScheme: "dark", reducedMotion: "reduce" });
      expect(desktop.cdpCalls.at(-1)).toMatchObject({
        method: "Emulation.setEmulatedMedia",
        params: { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] },
      });
      // Sibling tab B must not inherit tab A's tab-scoped reducedMotion or colorScheme override.
      const siblingVp = await service.setViewport(OBJECTIVE, {}, "agent", tabB.spaceId, { tabId: tabB.id });
      expect(siblingVp).toMatchObject({ colorScheme: null, reducedMotion: null });
      desktop.setPaneSize({ width: 1460, height: 890 }, "view-stub-1");
      expect(await service.geometryVersion(OBJECTIVE, tabA.id)).toContain(":1460x890:");
      expect(desktop.deviceMetrics).toHaveLength(0);
      await service.setViewport(OBJECTIVE, { preset: "mobile" }, "agent", tabA.spaceId);
      expect(await service.geometryVersion(OBJECTIVE, tabA.id)).toContain(":375x812:");
      const native = await service.setViewport(OBJECTIVE, { preset: "responsive", colorScheme: null, reducedMotion: null }, "agent", tabA.spaceId, { tabId: tabA.id });
      expect(native).toMatchObject({ preset: "responsive", width: 1460, height: 890, colorScheme: null, reducedMotion: null, touch: false });
      expect(desktop.cdpCalls.slice(-3).map(call => call.method)).toEqual(["Emulation.clearDeviceMetricsOverride", "Emulation.setTouchEmulationEnabled", "Emulation.setEmulatedMedia"]);
      expect(desktop.cdpCalls.at(-2)).toMatchObject({ method: "Emulation.setTouchEmulationEnabled", params: { enabled: false } });
      expect(desktop.cdpCalls.at(-1)).toMatchObject({ method: "Emulation.setEmulatedMedia", params: { features: [] } });
      expect(await service.geometryVersion(OBJECTIVE, tabB.id)).toContain(":375x812:");
      desktop.setPaneSize({ width: 1390, height: 820 }, "view-stub-1");
      expect(await service.geometryVersion(OBJECTIVE, tabA.id)).toContain(":1390x820:");
      await service.setViewport(OBJECTIVE, { preset: "responsive" }, "agent", tabA.spaceId);
      expect(service.state(OBJECTIVE).tabs.every(t => t.viewport === undefined)).toBe(true);

      // Fix #7 & A3: console Electron warning filter + network data: exclusion and resourceType filter
      desktop.emit({ method: "Runtime.consoleAPICalled", params: { type: "warning", args: [{ value: "%cElectron Security Warning (Insecure Content-Security-Policy)" }] }, sessionId: "view-stub-1" });
      desktop.emit({ method: "Runtime.consoleAPICalled", params: { type: "log", args: [{ value: "app ready" }] }, sessionId: "view-stub-1" });
      const logs = service.consoleMessages(OBJECTIVE, { tabId: tabA.id });
      expect(logs.map((entry) => entry.text)).toEqual(["app ready"]);

      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "r1", loaderId: "l1", type: "Image", request: { method: "GET", url: "data:image/svg+xml;base64,AA==" } }, sessionId: "view-stub-1" });
      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "r2", loaderId: "l1", type: "Fetch", request: { method: "POST", url: "https://api.example.test/v1" } }, sessionId: "view-stub-1" });
      expect(service.networkRequests(OBJECTIVE, { tabId: tabA.id }).map((r) => r.requestId)).toEqual(["r2"]);
      expect(service.networkRequests(OBJECTIVE, { tabId: tabA.id, resourceType: "Fetch" }).map((r) => r.requestId)).toEqual(["r2"]);
      expect(service.networkRequests(OBJECTIVE, { tabId: tabA.id, resourceType: "XHR" })).toEqual([]);
      expect(service.networkRequests(OBJECTIVE, { tabId: tabA.id, includeDataUrls: true }).map((r) => r.requestId)).toEqual(["r1", "r2"]);
    } finally {
      await service.dispose();
    }
  });

  it("skips scrollIntoView for edge-clipped click and hover targets whose action point is already hit-testable, while scrolling occluded or off-screen ones", async () => {
    let rect = { left: 1237, top: 75, right: 1281, bottom: 119, width: 44, height: 44 };
    let occluded = false;
    let scrollCalls = 0;
    const makeFakeDom = () => {
      const fakeBtn: Record<string, unknown> = {
        tagName: "BUTTON",
        id: "edge-btn",
        innerText: "Edge",
        disabled: false,
        isConnected: true,
        classList: [],
        getBoundingClientRect: () => rect,
        getClientRects: () => [rect],
        getAttribute: () => null,
        closest: () => null,
        contains: (other: unknown) => other === fakeBtn,
        scrollIntoView: () => {
          scrollCalls += 1;
          rect = { left: 618, top: 378, right: 662, bottom: 422, width: 44, height: 44 };
          occluded = false;
        },
        getRootNode: () => fakeDoc,
      };
      const cover = { tagName: "HEADER", id: "sticky", classList: [], innerText: "", disabled: false };
      const fakeDoc: Record<string, unknown> = {
        elementFromPoint: (x: number, y: number) => {
          if (x < 0 || x >= 1280 || y < 0 || y >= 800) return null;
          if (occluded) return cover;
          return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom ? fakeBtn : null;
        },
        defaultView: null as unknown,
      };
      const fakeWin: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 800,
        visualViewport: { offsetLeft: 0, offsetTop: 0, width: 1280, height: 800, scale: 1 },
        getComputedStyle: () => ({ display: "block", visibility: "visible" }),
      };
      fakeWin.top = fakeWin;
      fakeDoc.defaultView = fakeWin;
      fakeBtn.ownerDocument = fakeDoc;
      return { fakeBtn, fakeDoc, fakeWin };
    };
    const desktop = createStubDesktop({ layout: { width: 1280, height: 800 } });
    const baseSend = desktop.send.bind(desktop);
    desktop.send = async <T>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> => {
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"] },
            { nodeId: "2", role: { value: "button" }, name: { value: "Edge" }, backendDOMNodeId: 201 },
          ],
        } as T;
      }
      if (method === "DOM.resolveNode") return { object: { objectId: "obj-edge" } } as T;
      if (method === "DOM.getBoxModel") {
        return { model: { content: [rect.left, rect.top, rect.right, rect.top, rect.right, rect.bottom, rect.left, rect.bottom] } } as T;
      }
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        const { fakeBtn, fakeDoc, fakeWin } = makeFakeDom();
        const compiled = new Function("window", "document", `return (${fn}).call(this);`);
        return { result: { value: compiled.call(fakeBtn, fakeWin, fakeDoc) } } as T;
      }
      return baseSend<T>(method, params, sessionId);
    };
    const service = createService(desktop);
    try {
      const tab = await service.createTab(OBJECTIVE, "https://example.test/edge", "agent", { show: true });
      const snap = await service.readPage(OBJECTIVE, { tabId: tab.id });
      const ref = /\[(ref_o\d+_1)\]/.exec(snap.text)![1]!;

      // Slightly clipped on the right (right=1281 > 1280) with visible hit-testable center (1259, 97): no scroll.
      await service.clickRef(OBJECTIVE, ref, {}, tab.id);
      await service.hoverRef(OBJECTIVE, ref, {}, tab.id);
      expect(scrollCalls).toBe(0);

      // Edge-clipped and occluded (e.g. under sticky header): scrolls into view and succeeds.
      occluded = true;
      await service.clickRef(OBJECTIVE, ref, {}, tab.id);
      expect(scrollCalls).toBe(1);

      // Fully off-screen: scrolls into view on hover.
      rect = { left: 100, top: 1200, right: 144, bottom: 1244, width: 44, height: 44 };
      await service.hoverRef(OBJECTIVE, ref, {}, tab.id);
      expect(scrollCalls).toBe(2);
    } finally {
      await service.dispose();
    }
  });

  it("reports a non-displayed tab's actual native pane size in tabs_context and navigate instead of the 1280x800 default", async () => {
    const desktop = createStubDesktop({ layout: { width: 829, height: 1188 } });
    const service = createService(desktop);
    const { screenshots } = store();
    try {
      const specs = createBrowserToolSpecs({ service, screenshots });
      const navigateTool = specs.find((s) => s.id === "navigate")!;
      const tabsContextTool = specs.find((s) => s.id === "tabs_context")!;
      const resizeTool = specs.find((s) => s.id === "resize_window")!;
      const ctx = { sessionLabel: OBJECTIVE, participantId: "agent-1", spaceId: "commodore:c1", ownerId: "obj-1", signal: new AbortController().signal } as never;

      const navRes = await navigateTool.execute({ url: "https://example.test/" }, ctx) as { isError: boolean; content: { text: string }[] };
      expect(navRes.isError).toBe(false);
      expect(JSON.parse(navRes.content[0]!.text).viewport).toEqual({ width: 829, height: 1188, preset: "responsive" });

      const ctxRes = await tabsContextTool.execute({}, ctx) as { isError: boolean; content: { text: string }[] };
      expect(JSON.parse(ctxRes.content[0]!.text).viewport).toEqual({ width: 829, height: 1188, preset: "responsive" });

      // Explicit space emulation continues to report the emulated size.
      await resizeTool.execute({ preset: "mobile" }, ctx);
      const mobileCtx = await tabsContextTool.execute({}, ctx) as { isError: boolean; content: { text: string }[] };
      expect(JSON.parse(mobileCtx.content[0]!.text).viewport).toEqual({ width: 375, height: 812, preset: "mobile" });
    } finally {
      service.endAgentSession(OBJECTIVE);
      await service.dispose();
      screenshots.cleanup();
    }
  });

  it("retains captures up to the configured limit and notifies when older captures are pruned", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "browser-screenshot-limit-"));
    const defaultStore = createBrowserScreenshotStore({ dataDir });
    expect(defaultStore.keepLimit).toBe(BROWSER_SCREENSHOT_KEEP_LIMIT);
    expect(defaultStore.keepLimit).toBeGreaterThanOrEqual(40);
    defaultStore.cleanup();

    const smallDir = mkdtempSync(path.join(tmpdir(), "browser-screenshot-prune-"));
    const screenshots = createBrowserScreenshotStore({ dataDir: smallDir, keepPerObjective: 2 });
    try {
      const desktop = createStubDesktop({ layout: { width: 800, height: 600 } });
      const service = createService(desktop);
      try {
        const specs = createBrowserToolSpecs({ service, screenshots });
        const captureTool = specs.find((s) => s.id === "capture")!;
        expect(captureTool.description).toContain("2 captures per objective");
        const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;
        const created = await specs.find((s) => s.id === "tabs_create")!.execute({}, ctx) as { content: { text: string }[] };
        const { tabId } = JSON.parse(created.content[0]!.text) as { tabId: string };

        const first = await captureTool.execute({ tabId }, ctx) as { content: { text: string }[] };
        const firstPath = /Read the image file to see it: (.+)$/m.exec(first.content[0]!.text)![1]!;
        expect(first.content[0]!.text).toContain("1 of 2 captures retained");
        expect(existsSync(firstPath)).toBe(true);

        const second = await captureTool.execute({ tabId }, ctx) as { content: { text: string }[] };
        expect(second.content[0]!.text).toContain("2 of 2 captures retained");
        expect(existsSync(firstPath)).toBe(true);

        const third = await captureTool.execute({ tabId }, ctx) as { content: { text: string }[] };
        expect(third.content[0]!.text).toContain("removed oldest capture(s): shot-0001.jpg");
        expect(existsSync(firstPath)).toBe(false);
      } finally {
        service.endAgentSession(OBJECTIVE);
        await service.dispose();
      }
    } finally {
      screenshots.cleanup();
    }
  });

  it("supports optional url on tabs_create directly and in browser_batch while rejecting invalid urls without opening a tab", async () => {
    const desktop = createStubDesktop({ layout: { width: 800, height: 600 }, page: { url: "https://example.com/opened" } });
    const service = createService(desktop);
    const { screenshots } = store();
    try {
      const specs = createBrowserToolSpecs({ service, screenshots });
      const tabsCreate = specs.find((s) => s.id === "tabs_create")!;
      const tabsContext = specs.find((s) => s.id === "tabs_context")!;
      const batch = specs.find((s) => s.id === "browser_batch")!;
      const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

      const blankRes = await tabsCreate.execute({}, ctx) as { isError: boolean; content: { text: string }[] };
      expect(blankRes.isError).toBe(false);
      const blank = JSON.parse(blankRes.content[0]!.text) as { tabId: string };
      expect(blank.tabId).toBeTruthy();

      const openedRes = await tabsCreate.execute({ url: "https://example.com/opened" }, ctx) as { isError: boolean; content: { text: string }[] };
      expect(openedRes.isError).toBe(false);
      const opened = JSON.parse(openedRes.content[0]!.text) as { tabId: string; url: string; ok: boolean };
      expect(opened).toMatchObject({ ok: true, url: "https://example.com/opened" });
      expect(opened.tabId).not.toBe(blank.tabId);

      const batchRes = await batch.execute({ actions: [{ name: "tabs_create", input: { url: "https://example.com/opened" } }] }, ctx) as { isError: boolean; content: { text: string }[] };
      expect(batchRes.isError).toBe(false);

      const beforeInvalid = JSON.parse((await tabsContext.execute({}, ctx) as { content: { text: string }[] }).content[0]!.text) as { tabs: unknown[] };
      expect(beforeInvalid.tabs).toHaveLength(3);

      for (const badUrl of ["file:///etc/passwd", "back"]) {
        const invalidRes = await tabsCreate.execute({ url: badUrl }, ctx) as { isError: boolean; content: { text: string }[] };
        expect(invalidRes.isError).toBe(true);
        expect(JSON.parse(invalidRes.content[0]!.text)).toMatchObject({ error: "browser_url_invalid" });
      }
      const afterInvalid = JSON.parse((await tabsContext.execute({}, ctx) as { content: { text: string }[] }).content[0]!.text) as { tabs: unknown[] };
      expect(afterInvalid.tabs).toHaveLength(3);
    } finally {
      service.endAgentSession(OBJECTIVE);
      await service.dispose();
      screenshots.cleanup();
    }
  });
});
