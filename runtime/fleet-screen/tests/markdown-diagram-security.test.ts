// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encodeMermaidSource, renderBriefMarkdown, renderMarkdown } from "@fleet-console/markdown/core";
import type { OpenUIEntityAvatarRenderer, OpenUIOpenPort } from "@fleet-console/markdown/openui";
import { bindMarkdownLinkActivation } from "@fleet-console/markdown/link-activation";
import examples from "../../../tests/fixtures/openui/parity.json";
import { createChatFileLinkPorts } from "../features/execution/client/agent/chat-file-links.js";

interface InstalledHydrator {
  installDiagramHydrator: (root: ParentNode) => void;
  releaseDiagramHydrator: (root: ParentNode) => void;
}

type DialogConstructor = typeof HTMLDialogElement;
type DialogPrototypePatch = HTMLElement & {
  close?: () => void;
  showModal?: () => void;
};

const { renderMock, initializeMock } = vi.hoisted(() => ({
  renderMock: vi.fn(),
  initializeMock: vi.fn(),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: initializeMock,
    render: renderMock,
  },
}));

let lastHydrator: InstalledHydrator | null = null;

async function loadHydrator(): Promise<InstalledHydrator> {
  lastHydrator?.releaseDiagramHydrator(document.body);
  vi.resetModules();
  initializeMock.mockClear();
  renderMock.mockClear();
  lastHydrator = (await import("@fleet-console/markdown/mermaid")) as unknown as InstalledHydrator;
  return lastHydrator;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function placeholderHtml(source: string): string {
  return `<div class="diagram-block" data-mermaid-source="${encodeMermaidSource(source)}" data-diagram-state="pending"></div>`;
}

async function renderDiagram(svg: string, source = "graph TD; A-->B"): Promise<HTMLElement> {
  renderMock.mockResolvedValue({ svg });
  document.body.innerHTML = `<main id="app-shell">${placeholderHtml(source)}</main>`;
  const { installDiagramHydrator } = await loadHydrator();
  installDiagramHydrator(document.body);
  const block = document.querySelector<HTMLElement>(".diagram-block")!;
  await waitFor(() => block.dataset.diagramState === "rendered");
  return block;
}

function dispatchCancelable(element: EventTarget, event: Event): boolean {
  return element.dispatchEvent(event);
}

function numberAttr(element: Element, name: string): number {
  return Number(element.getAttribute(name));
}

function setElementBox(element: HTMLElement, width: number, height: number): void {
  Object.defineProperty(element, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: height });
  element.getBoundingClientRect = () =>
    ({
      bottom: height,
      height,
      left: 0,
      right: width,
      top: 0,
      width,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

function pointerEvent(type: string, init: MouseEventInit & { pointerId?: number } = {}): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "pointerId", { configurable: true, value: init.pointerId ?? 1 });
  return event;
}

function installDialogStub(): () => void {
  const originalCtor = globalThis.HTMLDialogElement;
  const prototype = HTMLElement.prototype as DialogPrototypePatch;
  const originalShowModal = prototype.showModal;
  const originalClose = prototype.close;
  class TestDialogElement extends HTMLElement {}
  Object.defineProperty(globalThis, "HTMLDialogElement", {
    configurable: true,
    value: TestDialogElement as unknown as DialogConstructor,
  });
  prototype.showModal = function showModal() {
    this.setAttribute("open", "");
  };
  prototype.close = function close() {
    this.removeAttribute("open");
  };
  return () => {
    Object.defineProperty(globalThis, "HTMLDialogElement", {
      configurable: true,
      value: originalCtor,
    });
    if (originalShowModal) {
      prototype.showModal = originalShowModal;
    } else {
      delete prototype.showModal;
    }
    if (originalClose) {
      prototype.close = originalClose;
    } else {
      delete prototype.close;
    }
  };
}

describe("diagram hydrator security", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    history.replaceState({}, "", "/");
  });

  afterEach(() => {
    lastHydrator?.releaseDiagramHydrator(document.body);
    lastHydrator = null;
    renderMock.mockReset();
    initializeMock.mockReset();
  });

  it("strips <script>, event handlers, and javascript: anchors from rendered SVG", async () => {
    renderMock.mockResolvedValue({
      svg: `<svg xmlns="http://www.w3.org/2000/svg"><script>alert('xss')</script><g class="node" onclick="alert('xss')"><a href="javascript:alert('xss')"><text>label</text></a></g></svg>`,
    });
    document.body.innerHTML = placeholderHtml("graph TD; A-->B");
    const { installDiagramHydrator } = await loadHydrator();
    installDiagramHydrator(document.body);
    const block = document.querySelector<HTMLElement>(".diagram-block")!;
    await waitFor(() => block.dataset.diagramState === "rendered");

    expect(block.querySelector("script")).toBeNull();
    expect(block.outerHTML).not.toMatch(/\sonclick=/i);
    expect(block.outerHTML).not.toContain("javascript:");
    expect(block.outerHTML).not.toContain("alert('xss')");
    const anchor = block.querySelector("a");
    expect(anchor?.getAttribute("href")).toBeNull();
    expect(block.querySelector("text")?.textContent).toBe("label");
  });

  it("strips <foreignObject> and form controls from rendered SVG", async () => {
    renderMock.mockResolvedValue({
      svg: `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><form action="/s/other/api"><button formaction="/s/other/api">go</button><input form="f"></form></foreignObject><form action="/s/other/api"><button>submit</button><input type="submit"></form><text>safe</text></svg>`,
    });
    document.body.innerHTML = placeholderHtml("graph TD; A");
    const { installDiagramHydrator } = await loadHydrator();
    installDiagramHydrator(document.body);
    const block = document.querySelector<HTMLElement>(".diagram-block")!;
    await waitFor(() => block.dataset.diagramState === "rendered");

    expect(block.querySelector("foreignObject, form, button, input, textarea, select, option, optgroup, datalist, output")).toBeNull();
    expect(block.querySelector("[action], [formaction], [form], [formmethod], [formtarget]")).toBeNull();
    expect(block.outerHTML).not.toMatch(/<foreignObject/i);
    expect(block.querySelector("text")?.textContent).toBe("safe");
  });

  it("disconnects root MutationObserver on releaseDiagramHydrator and allows clean re-install", async () => {
    renderMock.mockResolvedValue({
      svg: `<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>`,
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const { installDiagramHydrator, releaseDiagramHydrator } = await loadHydrator();
    installDiagramHydrator(host);

    host.innerHTML = placeholderHtml("graph TD; A-->B");
    await waitFor(() => host.querySelector<HTMLElement>(".diagram-block")?.dataset.diagramState === "rendered");
    expect(renderMock).toHaveBeenCalledTimes(1);

    releaseDiagramHydrator(host);
    host.innerHTML = placeholderHtml("graph TD; C-->D");
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 해제 후에는 새 블록이 추가돼도 관찰자가 반응하지 않는다.
    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLElement>(".diagram-block")?.dataset.diagramState).toBe("pending");

    // 다시 설치(StrictMode 등)하면 즉시 스캔·관찰을 재개한다.
    installDiagramHydrator(host);
    await waitFor(() => host.querySelector<HTMLElement>(".diagram-block")?.dataset.diagramState === "rendered");
    expect(renderMock).toHaveBeenCalledTimes(2);
    releaseDiagramHydrator(host);
  });

  it("source declares strict Mermaid config (static check)", async () => {
    const fs = await import("node:fs/promises");
    const src = await fs.readFile("foundation/markdown/mermaid.ts", "utf8");
    expect(src).toMatch(/securityLevel:\s*["']strict["']/);
    expect(src).toMatch(/htmlLabels:\s*false/);
    expect(src).toMatch(/startOnLoad:\s*false/);
    expect(src).toMatch(/look:\s*["']handDrawn["']/);
    expect(src).toMatch(/useMaxWidth:\s*false/);
    expect(src).toMatch(/themeCSS:\s*buildThemeCss\(\)/);
  });
});

it("keeps Commodore and Taskforce file references within the speaker’s single available Theater", async () => {
  const openFile = vi.fn(async () => ({ ok: false as const, reason: "outside_theater" as const }));
  const onFailure = vi.fn();
  const theaters = [{ theaterId: "owned", status: "available" as const }];
  const ports = createChatFileLinkPorts({ commodoreId: "speaker", navigate: { openFile }, theaters: () => theaters }, onFailure);
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown('<a href="docs/result.png" data-md-commodore-id="other" data-md-theater-id="other">result</a>', { resolveLink: ports.resolveLink, siteLinks: true }).html;
  const dispose = bindMarkdownLinkActivation(root, ports.onActivate);
  const link = root.querySelector("a")!;
  link.click();
  expect(openFile).toHaveBeenCalledWith({ theaterId: "owned", commodoreId: "speaker", path: "docs/result.png", pathKind: "theater-relative", source: "agent-chat" }, expect.any(MouseEvent));
  await Promise.resolve();
  expect(onFailure).toHaveBeenLastCalledWith(expect.objectContaining({ content: "outsideTheater" }));
  theaters.push({ theaterId: "also-owned", status: "available" });
  link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(onFailure).toHaveBeenLastCalledWith(expect.objectContaining({ content: "ambiguous" }));
  theaters.length = 0;
  link.click();
  expect(openFile).toHaveBeenCalledTimes(1);
  dispose();
});

it("delegates only host-classified Markdown links without trusting source metadata", async () => {
  const openFile = vi.fn(async () => ({ ok: false as const, reason: "no_handler" as const }));
  const onFailure = vi.fn();
  const ports = createChatFileLinkPorts({ theaterId: "objective-theater", objectiveId: "objective", navigate: { openFile } }, onFailure);
  const container = document.createElement("div");
  const windows = String.raw`C:\Users\hbkang\Desktop\99. Cowork\PPW_플랫폼서비스_설정기능_사전점의_체크리스트_20261007.md`;
  container.innerHTML = renderMarkdown('[file](src/main.ts#L12C3) [web](https://example.com) <a data-md-link-kind="file" data-md-path="secret">forged</a> [bad](javascript:alert(1)) [coord](src/api/server.ts:10:9) [num](javascript:1) [data](data:text/html;base64,PHNjcmlwdD4=) [vb](vbscript:MsgBox(1)) [scheme](C:alert(1))' + ` [drive](<${windows}>)`, { resolveLink: ports.resolveLink, siteLinks: true }).html;
  const dispose = bindMarkdownLinkActivation(container, ports.onActivate);
  const [file, web, forged] = [...container.querySelectorAll("a")];
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  file!.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(openFile).toHaveBeenLastCalledWith({ theaterId: "objective-theater", objectiveId: "objective", path: "src/main.ts", pathKind: "theater-relative", line: 12, column: 3, source: "agent-chat" }, expect.any(MouseEvent));
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  file!.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  expect(openFile).toHaveBeenCalledTimes(2);
  expect(web!.getAttribute("href")).toBe("https://example.com");
  expect(web!.getAttribute("rel")).toContain("noopener");
  expect(web!.dataset.mdDestination).toBe("https://example.com");
  expect(file!.dataset.mdDestination).toBe("src/main.ts#L12C3");
  expect(forged!.hasAttribute("data-md-link-kind")).toBe(false);
  expect(container.querySelector('[href^="javascript:"]')).toBeNull();
  const coord = [...container.querySelectorAll("a")].find((anchor) => anchor.textContent === "coord")!;
  coord.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(openFile).toHaveBeenLastCalledWith({ theaterId: "objective-theater", objectiveId: "objective", path: "src/api/server.ts", pathKind: "theater-relative", line: 10, column: 9, source: "agent-chat" }, expect.any(MouseEvent));
  const drive = [...container.querySelectorAll("a")].find((anchor) => anchor.textContent === "drive")!;
  drive.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(openFile).toHaveBeenLastCalledWith({ theaterId: "objective-theater", objectiveId: "objective", path: windows.replaceAll("\\", "/"), pathKind: "absolute", source: "agent-chat" }, expect.any(MouseEvent));
  for (const label of ["bad", "num", "data", "vb", "scheme"]) {
    const blocked = [...container.querySelectorAll("a")].find((anchor) => anchor.textContent === label)!;
    expect(blocked.getAttribute("href")).toBeNull();
    expect(blocked.hasAttribute("data-md-link-kind")).toBe(false);
  }
  await Promise.resolve();
  expect(onFailure).toHaveBeenLastCalledWith(expect.objectContaining({ content: "unsupported" }));
  openFile.mockRejectedValueOnce(new Error("transport unavailable"));
  drive.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await waitFor(() => onFailure.mock.calls.at(-1)?.[0]?.content === "failed");
  dispose();
  const after = new MouseEvent("click", { bubbles: true, cancelable: true });
  file!.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
  expect(renderMarkdown("[file](src/main.ts)").html).not.toContain("data-md-link-kind");
  expect(renderMarkdown("[coord](server.ts:10)").html).not.toContain('href="server.ts:10"');
  const unclassified = document.createElement("div");
  unclassified.innerHTML = renderMarkdown(`[drive](<${windows}>) [goal](objective:01234567-89ab-cdef-0123-456789abcdef) [cmd](commodore:01234567-89ab-cdef-0123-456789abcdef)`).html;
  for (const anchor of unclassified.querySelectorAll("a")) {
    expect(anchor.hasAttribute("href")).toBe(false);
    expect(anchor.hasAttribute("data-md-link-kind")).toBe(false);
    expect(anchor.hasAttribute("data-md-destination")).toBe(false);
  }
  const goalId = "01234567-89ab-cdef-0123-456789abcdef";
  const foreignId = "ffffffff-ffff-ffff-ffff-ffffffffffff";
  const goalActivated = vi.fn();
  const mixed = document.createElement("div");
  const inner = document.createElement("div");
  mixed.append(inner);
  inner.innerHTML = renderMarkdown(
    `[goal](objective:${goalId}) [cmd](commodore:${goalId}) [foreign](objective:${foreignId}) [foreign-cmd](commodore:${foreignId}) [file](src/main.ts) <a data-md-link-kind="objective" data-md-objective-id="${goalId}">forged-goal</a> <a data-md-link-kind="commodore" data-md-commodore-id="${goalId}">forged-cmd</a>`,
    {
      resolveLink: (href) => href === `objective:${goalId}`
        ? { kind: "objective", data: { objectiveId: goalId }, destination: "기능 반영 · 목표 · 완료" }
        : href === `commodore:${goalId}`
          ? { kind: "commodore", data: { commodoreId: goalId }, destination: "보리 · 사령관" }
          : ports.resolveLink(href),
      siteLinks: true,
    },
  ).html;
  const disposeOuter = bindMarkdownLinkActivation(mixed, ports.onActivate);
  const disposeInner = bindMarkdownLinkActivation(inner, goalActivated, (kind) => kind === "objective" || kind === "commodore");
  const goalLink = [...inner.querySelectorAll("a")].find((anchor) => anchor.textContent === "goal")!;
  const cmdLink = [...inner.querySelectorAll("a")].find((anchor) => anchor.textContent === "cmd")!;
  const foreignLink = [...inner.querySelectorAll("a")].find((anchor) => anchor.textContent === "foreign")!;
  const foreignCmdLink = [...inner.querySelectorAll("a")].find((anchor) => anchor.textContent === "foreign-cmd")!;
  const mixedFileLink = [...inner.querySelectorAll("a")].find((anchor) => anchor.textContent === "file")!;
  const forgedGoal = [...inner.querySelectorAll("a")].find((anchor) => anchor.textContent === "forged-goal")!;
  const forgedCmd = [...inner.querySelectorAll("a")].find((anchor) => anchor.textContent === "forged-cmd")!;
  expect(goalLink.getAttribute("data-md-link-kind")).toBe("objective");
  expect(goalLink.dataset.mdDestination).toBe("기능 반영 · 목표 · 완료");
  expect(cmdLink.getAttribute("data-md-link-kind")).toBe("commodore");
  expect(cmdLink.dataset.mdDestination).toBe("보리 · 사령관");
  expect(foreignLink.hasAttribute("href")).toBe(false);
  expect(foreignLink.hasAttribute("data-md-link-kind")).toBe(false);
  expect(foreignCmdLink.hasAttribute("href")).toBe(false);
  expect(foreignCmdLink.hasAttribute("data-md-link-kind")).toBe(false);
  expect(forgedGoal.hasAttribute("data-md-link-kind")).toBe(false);
  expect(forgedCmd.hasAttribute("data-md-link-kind")).toBe(false);
  const goalClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  goalLink.dispatchEvent(goalClick);
  expect(goalClick.defaultPrevented).toBe(true);
  expect(goalActivated).toHaveBeenCalledWith("objective", { objectiveId: goalId }, expect.any(MouseEvent));
  const cmdClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  cmdLink.dispatchEvent(cmdClick);
  expect(cmdClick.defaultPrevented).toBe(true);
  expect(goalActivated).toHaveBeenCalledWith("commodore", { commodoreId: goalId }, expect.any(MouseEvent));
  const openFileCallsBefore = openFile.mock.calls.length;
  mixedFileLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(openFile.mock.calls.length).toBe(openFileCallsBefore + 1);
  expect(goalActivated).toHaveBeenCalledTimes(2);
  disposeInner();
  disposeOuter();
  await Promise.resolve();
});

// 공유 렌더러는 문서 밖으로 새는 <style> 요소·style 속성을 뺀다 — 래퍼 안에 있어도 전역에 적용되므로
// 표면별 후처리(a/img 전용)로 막을 수 없다. 자리표시자·하이라이트는 class·data 속성만 쓰므로 남는다.
it("strips document-escaping <style> elements and style attributes from shared output", () => {
  const container = document.createElement("div");
  container.innerHTML = renderMarkdown('<style>body{background:red !important}</style>\n\n<div style="position:fixed;inset:0">overlay</div>\n\n```js\nconst answer = 1;\n```\n\n```mermaid\ngraph TD; A-->B\n```').html;
  expect(container.innerHTML.toLowerCase()).not.toContain("<style");
  expect(container.innerHTML).not.toContain("style=");
  expect(container.querySelector(".diagram-block")?.getAttribute("data-mermaid-source")).toBeTruthy();
  expect(container.querySelector("pre code.hljs")).not.toBeNull();
});

// 에이전트 원시 HTML의 폼·버튼·입력 컨트롤이 같은 출처 `/s/<id>/` 경로로 POST·제출을 일으키지 않게 차단하되,
// 코드 블록 복사 단추, GFM 작업 목록의 읽기 전용 체크 상자, OpenUI 답 단추는 그대로 유지한다.
it("strips raw HTML forms, buttons, inputs, and form attributes while preserving copy buttons, GFM task checkboxes, and OpenUI reply buttons", async () => {
  const container = document.createElement("div");
  const markdown = [
    '<form action="/s/other/api/v1/agent/sessions" method="post"><button type="submit">Send</button><input name="x" value="1"></form>',
    '<button formaction="/s/other/api/v1/quit" formmethod="post" formtarget="_top" form="f">Spoof</button>',
    '<button class="copy-code" type="button" data-action="copy-code">Forged Copy</button>',
    '<input form="f" type="submit" value="Go"><input form="f" value="Text"><input type="image" formaction="/s/other/api">',
    '<input type="checkbox" form="f" formaction="/s/other/api" name="k" value="v">',
    '<ul><li><input type="checkbox" form="f" name="k" value="v"> raw li checkbox</li></ul>',
    '<textarea form="f">body</textarea><select form="f"><optgroup label="g"><option>a</option></optgroup></select><datalist id="d"><option>b</option></datalist><output form="f">out</output>',
    '<a href="https://example.com" action="/s/other" formaction="/s/other" form="f" formmethod="post" formtarget="_self">link</a>',
    "",
    "- [ ] open task",
    "- [x] done task",
    "",
    "- [ ] loose task",
    "",
    "- [x] loose done",
    "",
    "```ts",
    "const safe = 1;",
    "```",
    "",
    "```openui-lang",
    'root = Card("다음", [Button("요약 요청", @ToAssistant("요약해 주세요"))])',
    "```",
  ].join("\n");
  container.innerHTML = renderMarkdown(markdown, { openui: true }).html;

  // 원시 HTML 폼·입력·위조 버튼 및 폼 속성은 0건이어야 한다.
  expect(container.querySelectorAll("form, textarea, select, option, optgroup, datalist, output")).toHaveLength(0);
  expect(container.querySelectorAll("[action], [formaction], [form], [formmethod], [formtarget]")).toHaveLength(0);

  // 장식이 만든 코드 블록 복사 단추(`pre.code-block > .code-block-toolbar > button.copy-code`)만 남고 원시 위조 버튼은 0건이다.
  const preHydrateButtons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  expect(preHydrateButtons).toHaveLength(1);
  expect(container.querySelector(".openui-block button")).toBeNull();
  for (const button of preHydrateButtons) {
    expect(button.classList.contains("copy-code")).toBe(true);
    expect(button.dataset.action).toBe("copy-code");
    expect(button.textContent).toBe("Copy");
    expect(button.closest("pre.code-block > .code-block-toolbar")).not.toBeNull();
  }
  expect(container.querySelectorAll("button:not(.copy-code)")).toHaveLength(0);

  // `<input>`은 목록 항목 안의 disabled checkbox만 남는다(비-체크박스·목록 밖 raw checkbox 0건, 위험 속성 제거).
  const inputs = [...container.querySelectorAll<HTMLInputElement>("input")];
  expect(inputs).toHaveLength(5);
  for (const input of inputs) {
    expect(input.type).toBe("checkbox");
    expect(input.disabled).toBe(true);
    expect(input.closest("li")).not.toBeNull();
    expect(input.hasAttribute("name")).toBe(false);
    expect(input.hasAttribute("value")).toBe(false);
  }
  expect(inputs.map((box) => box.checked)).toEqual([false, false, true, false, true]);

  // OpenUI 답 단추는 하이드레이터(React)가 소유 칸에 그대로 그린다.
  document.body.append(container);
  const { installOpenUIHydrator, releaseOpenUIHydrator } = await import("@fleet-console/markdown/openui");
  try {
    installOpenUIHydrator(container, undefined, vi.fn());
    const block = container.querySelector<HTMLElement>(".openui-block")!;
    await waitFor(() => block.dataset.openuiState === "rendered" && block.querySelector("button.openui-button") !== null, 5000);
    const replyButton = block.querySelector<HTMLButtonElement>("[data-openui-owned] button.openui-button")!;
    expect(replyButton.textContent).toBe("요약 요청");
    expect(replyButton.disabled).toBe(false);
  } finally {
    releaseOpenUIHydrator(container);
    container.remove();
  }
});

// 계약 v0.49 §7 규칙 6 심층 방어: 마크다운의 `href`/`src`/`srcset`가 앱 출처 중계(`/s/…`)·제어(`/_multi/…`) 경로를
// 가리키면 속성을 제거하되, 외부 http(s) URL(경로가 `/s/`·`/_multi/`라도 외부 출처)과 정상 파일 링크·앵커는 유지한다.
it("strips app-origin /s/ and /_multi/ relay/control paths from Markdown href/src/srcset while preserving external URLs and normal links", () => {
  const openFile = vi.fn(async () => ({ ok: false as const, reason: "no_handler" as const }));
  const ports = createChatFileLinkPorts({ theaterId: "objective-theater", objectiveId: "objective", navigate: { openFile } }, vi.fn());
  const appOrigin = window.location.origin;

  const blockedInputs = [
    "[relay-a](/s/home/api/v1/status)",
    "[relay-upper](/S/srv-b/api/v1/status)",
    "[multi-a](/_multi/diagnostics)",
    "[dot-escape](/console/../s/srv-b/api/v1/status)",
    "[parent-escape](../s/srv-b/api/v1/status)",
    "[encoded-s](/%73/home/api/v1/status)",
    "[encoded-multi](/%5fmulti/diagnostics)",
    `[same-origin-s](${appOrigin}/s/home/api/v1/status)`,
    `[same-origin-multi](${appOrigin}/_multi/diagnostics)`,
    '<a href="/s/home/api/v1/status" target="_blank" rel="noopener">raw-relay</a>',
    '<a href="\\s\\home\\api\\v1\\status">backslash-relay</a>',
    "![img-relay](/s/srv-b/api/v1/objectives/attachment/file?id=1)",
    "![img-multi](/_multi/diagnostics)",
    `<img alt="img-origin" src="${appOrigin}/s/home/api/v1/objectives/attachment/file?id=2">`,
    '<img alt="img-srcset" srcset="/s/srv-b/api/v1/a 1x, https://example.com/ok.png 2x">',
  ].join("\n\n");

  const blockedContainer = document.createElement("div");
  blockedContainer.innerHTML = renderMarkdown(blockedInputs, { resolveLink: ports.resolveLink, siteLinks: true }).html;
  for (const anchor of blockedContainer.querySelectorAll("a")) {
    expect(anchor.getAttribute("href"), `anchor ${anchor.textContent} must have href stripped`).toBeNull();
    expect(anchor.getAttribute("target")).toBeNull();
    expect(anchor.hasAttribute("data-md-link-kind")).toBe(false);
  }
  const blockedImgs = [...blockedContainer.querySelectorAll("img")];
  expect(blockedImgs).toHaveLength(4);
  for (const img of blockedImgs) {
    expect(img.getAttribute("src"), `img ${img.getAttribute("alt")} must have src stripped`).toBeNull();
    expect(img.getAttribute("srcset"), `img ${img.getAttribute("alt")} must have srcset stripped`).toBeNull();
  }

  // resolveLink 없이 루트(`/`) 기준에서 나가는 bare 상대 경로(`s/home/…`, `_multi/…`)도 2차 통과에서 차단한다.
  history.replaceState({}, "", "/");
  const bareContainer = document.createElement("div");
  bareContainer.innerHTML = renderMarkdown('[bare-s](s/home/api/v1/status) ![bare-img](_multi/diagnostics)').html;
  expect(bareContainer.querySelector("a")?.getAttribute("href")).toBeNull();
  expect(bareContainer.querySelector("img")?.getAttribute("src")).toBeNull();

  // 통과: 외부 출처의 `/s/`·`/_multi/` 링크·이미지, 앵커, 호스트 분류 파일 링크(`src/…`, `s/…`, `/Users/…`).
  const allowedInputs = [
    "[ext-s](https://example.com/s/docs)",
    "[ext-multi](https://example.com/_multi/info)",
    "![ext-img](https://example.com/s/photo.png)",
    "[sec](#overview)",
    "[repo-file](src/main.ts#L12C3)",
    "[sub-file](s/main.ts)",
    "[abs-file](/Users/alice/workspace/main.ts)",
  ].join("\n\n");

  const allowedContainer = document.createElement("div");
  allowedContainer.innerHTML = renderMarkdown(allowedInputs, { resolveLink: ports.resolveLink, siteLinks: true }).html;
  const byText = (label: string) => [...allowedContainer.querySelectorAll("a")].find((a) => a.textContent?.includes(label));
  expect(byText("ext-s")?.getAttribute("href")).toBe("https://example.com/s/docs");
  expect(byText("ext-multi")?.getAttribute("href")).toBe("https://example.com/_multi/info");
  expect(byText("sec")?.getAttribute("href")).toBe("#overview");
  expect(byText("repo-file")?.getAttribute("data-md-link-kind")).toBe("file");
  expect(byText("sub-file")?.getAttribute("data-md-link-kind")).toBe("file");
  expect(byText("abs-file")?.getAttribute("data-md-link-kind")).toBe("file");
  expect(allowedContainer.querySelector("img")?.getAttribute("src")).toBe("https://example.com/s/photo.png");
});

// OpenUI — 사령관·지휘관 말풍선의 생성형 UI는 원문을 HTML로 해석하지 않는다. 화이트리스트 컴포넌트만 고정 태그로 그리고,
// 틀린 요소만 빼고 나머지를 그리며, 그릴 것이 남지 않은 확정 블록은 접힌 텍스트로 남긴다. 답·열기 단추는 사람의 클릭으로만 전송·열기 포트에 닿는다.
describe("openui hydrator containment", () => {
  const ALLOWED_TAGS = new Set(["DIV", "SECTION", "P", "SPAN", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "svg", "path"]);
  const ALLOWED_ATTRIBUTES = new Set(["class", "role", "aria-label", "aria-busy", "aria-hidden", "data-openui-owned", "viewBox", "preserveAspectRatio", "d", "fill", "vector-effect", "focusable"]);
  const containers = new Set<HTMLElement>();

  afterEach(async () => {
    const { releaseOpenUIHydrator } = await import("@fleet-console/markdown/openui");
    for (const container of containers) {
      releaseOpenUIHydrator(container);
      container.remove();
    }
    containers.clear();
    await Promise.resolve();
  });

  async function hydrated(markdown: string, options: { readonly streaming?: boolean; readonly reply?: (text: string) => void; readonly open?: OpenUIOpenPort; readonly draft?: (text: string) => void; readonly renderEntityAvatar?: OpenUIEntityAvatarRenderer } = {}): Promise<HTMLElement[]> {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown(markdown, { openui: true, ...(options.streaming ? { deferUnclosedMermaid: true } : {}) }).html;
    document.body.append(container);
    containers.add(container);
    const { installOpenUIHydrator } = await import("@fleet-console/markdown/openui");
    installOpenUIHydrator(container, undefined, options.reply, options.open, options.draft, options.renderEntityAvatar);
    const blocks = [...container.querySelectorAll<HTMLElement>(".openui-block")];
    await waitFor(() => blocks.every((block) => (block.dataset.openuiState === "fallback" && block.querySelector(".openui-recovery") !== null) || (block.dataset.openuiState === "rendered" && block.querySelector("section.openui") !== null)), 5000);
    return blocks;
  }

  it("matches the native final card content and enabled actions in the shared examples", async () => {
    const { openUIDropped, openUIFeedbackNote } = await import("@fleet-console/openui/feedback");
    const { prune } = await import("@fleet-console/openui/prune");
    const fences = examples.map(({ source }) => ["```openui-lang", source, "```"].join("\n"));
    const blocks = await hydrated(fences.join("\n\n"), {
      reply: vi.fn(), draft: vi.fn(), open: { accepts: () => true, open: vi.fn() },
    });
    expect(blocks).toHaveLength(examples.length);
    for (const [index, { id, source, visible, feedback }] of examples.entries()) {
      const card = blocks[index]!.querySelector("section.openui");
      expect(prune(source, true).verdict.kind, id).toBe(visible.length ? "render" : "hide");
      expect(!!card, id).toBe(visible.length > 0);
      const actual: string[][] = [];
      for (const node of card?.querySelectorAll("tr, .openui-callout, .openui-bar-label, button, .openui-inert") ?? []) {
        if (node.matches("tr")) {
          actual.push([node.closest("thead") ? "columns" : "row", ...Array.from(node.children, (cell) => cell.textContent!)]);
        } else if (node.matches(".openui-callout")) {
          expect(node.querySelector(".openui-sr"), id).toBeNull();
          actual.push(["callout", node.querySelector(".openui-callout-text")!.textContent!, node.querySelector(".openui-callout-title")?.textContent ?? ""]);
        } else if (node.matches(".openui-bar-label")) {
          actual.push(["bar", node.textContent!, node.nextElementSibling!.nextElementSibling!.textContent!]);
        } else if (node.matches(".openui-inert")) {
          actual.push(["inert", node.querySelector("span")!.textContent!]);
        } else {
          expect(node.matches(".is-draft:enabled") && node.getAttribute("aria-disabled") !== "true", id).toBe(true);
          actual.push(["draft", node.textContent!]);
        }
      }
      expect(actual, id).toEqual(visible);
      const note = openUIFeedbackNote(fences[index]!);
      expect(!!note, id).toBe(!!feedback);
      expect(!!note?.includes("format corrected"), id).toBe(feedback === "corrected" || feedback === "both");
      expect(openUIDropped(fences[index]!).length > 0, id).toBe(feedback === "omitted" || feedback === "both");
    }
  });

  it("draws only whitelisted elements and keeps hostile strings as text", async () => {
    const longNotice = `${"안내 ".repeat(70)}<a href=javascript:alert(2)>x</a>`;
    const [block, staticBlock] = await hydrated([
      "```openui-lang",
      'root = Card("<img src=x onerror=alert(1)>", [kpi, steps, bars, tbl, facts, note, prog])',
      'kpi = Stats([Stat("<script>alert(1)</script>", "javascript:alert(1)", null, "bad")])',
      'steps = Steps([Step("<a href=javascript:alert(1)>x</a>", "blocked", "<svg onload=alert(1)>")])',
      'bars = Bars(["<b>bold</b>"], [1e308], "<svg onload=alert(1)>")',
      'tbl = Table(["<iframe src=//evil.example>"], [["<style>body{}</style>"]])',
      'facts = Facts([Fact("<img src=x>", "<script>alert(2)</script>", "good")])',
      `note = Callout("${longNotice}", "warn")`,
      'prog = Progress("<b>p</b>", 3, 5, "<iframe src=//evil.example>")',
      "```",
      "",
      "```openui-lang",
      'root = Card("정적", [timeline, compare, tags, sparks])',
      'timeline = Timeline([Moment("<img src=x>", "<script>x</script>", "done", "<svg onload=x>")])',
      'compare = Compare("<img src=x>", "<script>x</script>", [Delta("<b>x</b>", "<iframe>", "<svg onload=x>", "good")])',
      'tags = Tags([Tag("<script>x</script>", "bad")])',
      'sparks = Sparklines([Sparkline("<b>x</b>", [1, -1e15, 3], "<svg>")])',
      "```",
    ].join("\n"));

    expect(block!.dataset.openuiState).toBe("rendered");
    const view = block!.querySelector("[data-openui-owned]")!;
    expect(staticBlock!.dataset.openuiState).toBe("rendered");
    for (const element of [...view.querySelectorAll("*"), ...staticBlock!.querySelectorAll("[data-openui-owned] *")]) {
      expect(ALLOWED_TAGS.has(element.tagName)).toBe(true);
      for (const attribute of element.attributes) {
        if (attribute.name === "style") {
          if (element.className === "openui-content") {
            // Renderer.Content의 고정 감싸개만 — 모델이 준 style은 통과하지 않는다.
            expect([...((element as HTMLElement).style)]).toEqual(["opacity", "transition"]);
            expect((element as HTMLElement).style.opacity).toBe("1");
          } else {
            // 막대 폭만 — 계산한 숫자 하나로 쓴다.
            expect(element.className).toBe("openui-bar-fill");
            expect(attribute.value).toMatch(/^width: \d+(\.\d+)?%;$/);
          }
          continue;
        }
        expect(ALLOWED_ATTRIBUTES.has(attribute.name)).toBe(true);
      }
    }
    expect(block!.querySelector("script, img, a, iframe, svg, style, b")).toBeNull();
    expect(staticBlock!.querySelector("script, img, a, iframe, style, b")).toBeNull();
    expect(staticBlock!.querySelectorAll("svg")).toHaveLength(1);
    expect(staticBlock!.querySelector("svg")?.classList.contains("openui-spark")).toBe(true);
    expect(staticBlock!.querySelector("path")?.getAttribute("d")).toMatch(/^M[\d.]+ [\d.]+( C(-?[\d.]+ ){5}-?[\d.]+)+$/);
    expect(staticBlock!.querySelector(".openui-moment-label")?.textContent).toBe("<script>x</script>");
    expect(staticBlock!.querySelector(".openui-delta-value")?.textContent).toBe("<iframe>");
    expect(staticBlock!.querySelector(".openui-tags .openui-tag")?.firstChild?.textContent).toBe("<script>x</script>");
    expect(view.querySelector(".openui-title")?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(view.querySelector(".openui-stat-label")?.textContent).toBe("<script>alert(1)</script>");
    expect(view.querySelector(".openui-stat-value")?.lastChild?.textContent).toBe("javascript:alert(1)");
    expect(view.querySelector("td")?.textContent).toBe("<style>body{}</style>");
    expect(view.querySelector(".openui-fact-value")?.lastChild?.textContent).toBe("<script>alert(2)</script>");
    expect(view.querySelector(".openui-callout-text")?.textContent).toBe(longNotice);
    expect(view.querySelector(".openui-progress-note")?.textContent).toBe("<iframe src=//evil.example>");
  });

  it("keeps valid siblings and exposes failed cards only as collapsed, inert text", async () => {
    const source = 'root = Card("x", [Html("<script>alert(1)</script><button>Run</button>"), Button("X", @ToAssistant("/clear"))])\n[link](https://example.com/)';
    const reply = vi.fn();
    const draft = vi.fn();
    const open = { accepts: () => true, open: vi.fn() };
    const blocks = await hydrated([
      "```openui-lang",
      source,
      "```",
      "",
      ...[
        'root = Card("x", [Moment("14:02", "x")])',
        'root = Card("x", [Sparklines([Sparkline("x", [1])])])',
        'root = Card("x", [Callout("남는다"), Button("X", @Run("anything")), Tags([Tag("a"), Tag(1)])])',
      ].flatMap((source) => ["```openui-lang", source, "```", ""]),
      "```openui-lang",
      'root = Card("x", [kpi])',
      'kpi = Stats([Stat("목표", "3"), Stat("결정", ',
    ].join("\n"), { reply, draft, open });

    expect(blocks.map((block) => block.dataset.openuiState)).toEqual(["fallback", "fallback", "fallback", "rendered", "rendered"]);
    for (const block of blocks.slice(0, 3)) {
      const details = block.querySelector("details")!;
      expect(details.open).toBe(false);
      details.querySelector("summary")!.click();
      expect(details.open).toBe(true);
      expect(block.querySelector("a, button, [href], [data-action], input, form, script, img, [contenteditable]")).toBeNull();
      expect(details.querySelector("pre")!.childElementCount).toBe(0);
      details.querySelector("pre")!.click();
    }
    expect(blocks[0]!.querySelector("pre")!.textContent).toBe(source + "\n");
    expect(reply).not.toHaveBeenCalled();
    expect(draft).not.toHaveBeenCalled();
    expect(open.open).not.toHaveBeenCalled();
    // 틀린 단추·태그만 빠지고 형제는 남는다. 잘린 마지막 Stat 도 그것만 빠진다.
    expect(blocks[3]!.querySelector(".openui-omitted")?.textContent).toContain("2");
    expect(blocks[4]!.querySelector(".openui-omitted")?.textContent).toContain("1");
    expect(blocks.slice(3).some((block) => block.querySelector("details, pre"))).toBe(false);
    expect(blocks[3]!.querySelector(".openui-callout-text")?.textContent).toBe("남는다");
    expect(blocks[3]!.querySelector("[data-openui-owned] button")).toBeNull();
    expect([...blocks[3]!.querySelectorAll(".openui-tags .openui-tag")].map((tag) => tag.textContent)).toEqual(["a"]);
    expect([...blocks[4]!.querySelectorAll(".openui-stat-label")].map((label) => label.textContent)).toEqual(["목표"]);
    // 다음 턴 되먹임은 같은 정제 판정으로 무엇이 왜 빠졌는지 모델용 메모로 만든다. 화면에는 그리지 않는다.
    const { openUIFeedbackNote } = await import("@fleet-console/openui/feedback");
    const note = openUIFeedbackNote(["```openui-lang", 'root = Card("x", [Callout("남는다"), Button("X", @Run("anything"))])', "```"].join("\n"));
    expect(note).toContain("block 1 · Button");
    expect(openUIFeedbackNote(["```openui-lang", 'root = Card("x", [Callout("남는다")])', "```"].join("\n"))).toBeNull();
    // 켜지 않은 대화(구성원·일반 채팅)에서는 자리표시자조차 생기지 않는다.
    expect(renderMarkdown("```openui-lang\nroot = Card(\"x\", [])\n```").html).not.toContain("openui-block");
  });

  it("reports lost items only after finalization, excluding presentation corrections and empty parents", async () => {
    const sources = [
      'root = Card("점검", [Progress("검사", 12, 10), Callout("보관")])',
      'root = Card("한도", [Stats([Stat("가",1),Stat("나",2),Stat("다",3),Stat("라",4),Stat("마",5)])])',
      'root = Card("표현", [Callout("유지", "neutral")])',
      'root = Card("정상", [Callout("정상")])',
      'root = Card("중첩", [Callout("유지"), Sparklines([Sparkline("x", [1])])])',
    ];
    const blocks = await hydrated(sources.map((source) => ["```openui-lang", source, "```"].join("\n")).join("\n\n"));
    expect(blocks.map((block) => block.querySelector(".openui-omitted")?.textContent?.match(/\d+/)?.[0])).toEqual(["1", "1", undefined, undefined, "1"]);
    expect(blocks[0]!.querySelector(".openui-callout-text")?.textContent).toBe("보관");
    expect(blocks[1]!.querySelectorAll(".openui-stat-label")).toHaveLength(4);
    expect(blocks[2]!.querySelector(".openui-callout-text")?.textContent).toBe("유지");
    const [streaming] = await hydrated(["```openui-lang", sources[0]].join("\n"), { streaming: true });
    expect(streaming!.querySelector(".openui-omitted, details")).toBeNull();
    streaming!.setAttribute("data-openui-final", "1");
    await waitFor(() => !!streaming!.querySelector(".openui-omitted"));
  });

  // 답 전송은 사람의 클릭으로만 일어나야 한다 — 그리기·스크립트 click·흐르는 중 블록은 포트에 닿지 않는다.
  // jsdom은 사람의 클릭(isTrusted)을 만들 수 없으므로 1회 전송·중복 방지 양성 경로는 실앱 검증이 맡는다.
  // 은퇴한 선택지(Choices)는 옛 기록에서도 전송 경로가 되지 않는다 — 카드와 형제는 그리되 선택지 단추는 없다.
  it("lets answer buttons reach the reply port only through a person's click on a finished block", async () => {
    const reply = vi.fn();
    const choices = 'c = Choices([Choice("A · 시안", "A로 가 주세요", "이유", "결과"), Choice("<b>B</b>", "<img src=x onerror=alert(1)>")])';
    const [finished] = await hydrated(["```openui-lang", 'root = Card("다음", [c, Button("요약 요청", @ToAssistant("요약해 주세요")), Button("<b>B</b>", @ToAssistant("<img src=x onerror=alert(1)>"))])', choices, "```"].join("\n"), { reply });

    expect(finished!.dataset.openuiState).toBe("rendered");
    expect(finished!.querySelector(".openui-title")?.textContent).toBe("다음");
    const owned = finished!.querySelector("[data-openui-owned]")!;
    expect(owned.textContent).not.toContain("A · 시안");
    const buttons = [...owned.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((button) => [button.textContent, button.title, button.disabled])).toEqual([
      ["요약 요청", "요약해 주세요", false],
      ["<b>B</b>", "<img src=x onerror=alert(1)>", false],
    ]);
    expect(finished!.querySelector("b, img")).toBeNull();
    buttons[0]!.click();
    buttons[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(reply).not.toHaveBeenCalled();

    // 입력창이 없는 자리(포트 없음)는 정적 칩, 흐르는 중인 블록은 잠긴다.
    const ask = 'root = Card("다음", [Button("요약 요청", @ToAssistant("요약해 주세요"))])';
    const [readOnly] = await hydrated(["```openui-lang", ask, "```"].join("\n"));
    expect([...readOnly!.querySelectorAll("button.openui-button")].every((button) => button.getAttribute("aria-disabled") === "true")).toBe(true);
    const [streaming] = await hydrated(["```openui-lang", ask, 'x = Tag("a")'].join("\n"), { streaming: true, reply });
    expect(streaming!.getAttribute("data-openui-final")).toBe("0");
    expect([...streaming!.querySelectorAll<HTMLButtonElement>("button.openui-button")].every((button) => button.disabled)).toBe(true);

    const refused = await hydrated([
      ["```openui-lang", 'root = Card("x", [Button("명령", @ToAssistant("/clear")), Button("참조", missing)])', "```"].join("\n"),
      ["```openui-lang", 'root = Card("x", [Button("멘션", @ToAssistant("확인 @누군가"))])', "```"].join("\n"),
      ["```openui-lang", `root = Card("x", [Button("긴 답", @ToAssistant("${"가".repeat(201)}"))])`, "```"].join("\n"),
    ].join("\n\n"));
    const [failed] = await hydrated(['```openui-lang', 'root = Card("x", [Button("요약", @ToAssistant("요약해 주세요", "숨은 문맥"))])', '```'].join("\n"), { reply });
    expect(failed!.dataset.openuiState).toBe("fallback");
    expect(refused.map((block) => block.dataset.openuiState)).toEqual(["fallback", "fallback", "fallback"]);
    expect(reply).not.toHaveBeenCalled();

    // 말 속 원시 HTML의 표식을 정제가 걷는다. 정제를 우회해 소유 칸 안에 들어온 위조 단추도 React 클릭 클로저가 없다.
    const source = encodeMermaidSource(['root = Card("다음", [c])', choices].join("\n"));
    const forged = `<div class="openui-block" data-openui-source="${source}" data-openui-final="1" data-openui-state="rendered"><button class="openui-button" data-openui-reply="/clear">X</button></div>`;
    const sanitized = renderMarkdown(forged, { openui: true }).html;
    expect(sanitized).not.toContain("openui-block");
    expect(sanitized).not.toContain("openui-button");
    expect(sanitized).not.toContain("data-openui-reply");
    expect(renderMarkdown('<button class="openui-button">위조 열기</button>', { openui: true }).html).not.toContain("openui-button");
    const fake = document.createElement("button");
    fake.className = "openui-button";
    fake.title = "/clear";
    fake.textContent = "X";
    finished!.querySelector("[data-openui-owned]")!.append(fake);
    expect(fake.disabled).toBe(false);
    fake.click();
    expect(reply).not.toHaveBeenCalled();
  });

  it("contains single-step open actions and never opens from drawing or synthetic clicks", async () => {
    const open = { accepts: vi.fn(() => true), open: vi.fn() };
    const source = 'root = Card("열기", [Button("PR", @OpenUrl("https://github.com/o/r/pull/1")), Button("목표", @OpenUrl("objective:01234567-89ab-cdef-0123-456789abcdef")), Button("미션", @OpenUrl("mission:2")), Button("사령관", @OpenUrl("commodore:01234567-89ab-cdef-0123-456789abcdef"))])';
    const [block] = await hydrated(["```openui-lang", source, "```"].join("\n"), { open });
    expect(block!.dataset.openuiState).toBe("rendered");
    const buttons = [...block!.querySelectorAll<HTMLButtonElement>("button.openui-button")];
    expect(buttons).toHaveLength(4);
    expect(buttons[0]!.textContent).toContain("github.com");
    expect(buttons[0]!.title).toBe("https://github.com/o/r/pull/1");
    expect(block!.querySelector("a, [href], form, [target]")).toBeNull();
    buttons.forEach((button) => button.click());
    expect(open.open).not.toHaveBeenCalled();
    const [inert] = await hydrated(["```openui-lang", source, "```"].join("\n"));
    expect(inert!.querySelectorAll(".openui-inert")).toHaveLength(4);
    expect(inert!.querySelector("[data-openui-owned] button")).toBeNull();
    const [streaming] = await hydrated(["```openui-lang", source].join("\n"), { streaming: true, open });
    expect([...streaming!.querySelectorAll<HTMLButtonElement>("[data-openui-owned] button")].every((button) => button.disabled)).toBe(true);
    // 대상만 거부된 단일 @OpenUrl은 카드를 남기고 그 단추만 누를 수 없는 라벨이 된다. 다른 형태의 액션은 그 단추를 뺀다.
    const targets = ["javascript:alert(1)", "http://example.com/", "https://github.com@evil.example/x", "https://GitHub.com/", `https://example.com/${"a".repeat(8173)}`, "commodore:01234567-89AB-CDEF-0123-456789ABCDEF", "commodore:01234567-89ab-cdef-0123-456789abcdef/other"];
    const refused = await hydrated([
      ...targets.map((target) => `root = Card("x", [Callout("남는다"), Button("X", @OpenUrl(${JSON.stringify(target)}))])`),
      'root = Card("x", [Button("X", @Run("anything"))])',
      'root = Card("x", [Button("X", Action([@ToAssistant("X"), @OpenUrl("https://example.com/")]))])',
      'root = Card("x", [Button("X", @ToAssistant("X", {secret: "hidden"}))])',
    ].map((program) => ["```openui-lang", program, "```"].join("\n")).join("\n\n"), { open });
    const inertTargets = refused.slice(0, targets.length);
    expect(inertTargets.map((candidate) => candidate.dataset.openuiState)).toEqual(targets.map(() => "rendered"));
    for (const [i, candidate] of inertTargets.entries()) {
      expect(candidate.querySelector(".openui-callout-text")?.textContent).toBe("남는다");
      expect(candidate.querySelector("[data-openui-owned] button, a, [href]")).toBeNull();
      expect(candidate.querySelector<HTMLElement>(".openui-inert")?.title).toBe(targets[i]);
    }
    expect(refused.slice(targets.length).every((candidate) => candidate.dataset.openuiState === "fallback")).toBe(true);
    inertTargets.forEach((candidate) => candidate.querySelector<HTMLElement>(".openui-inert")!.click());
    expect(open.open).not.toHaveBeenCalled();

    // 실제 사령관 포트도 현 목록에 있는 UUID만 연다. 렌더 뒤 삭제되면 이전 포트로 눌러도 거절한다.
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { useCommodoreOpenUIPort } = await import("../features/commodore/client/openui-ports.js");
    const { readCommodoreList, replaceCommodoreList } = await import("../features/commodore/client/commodore-list.js");
    const { objectiveOpenUIPort } = await import("../features/objectives/client/openui-ports.js");
    const before = readCommodoreList(null);
    const target = { kind: "commodore" as const, id: "01234567-89ab-cdef-0123-456789abcdef" };
    const navigate = vi.fn();
    let navigation: OpenUIOpenPort | undefined;
    function Probe() { navigation = useCommodoreOpenUIPort("source", undefined, navigate); return null; }
    try {
      replaceCommodoreList([{ commodoreId: target.id } as never], null);
      renderToStaticMarkup(createElement(Probe));
      expect(navigation!.accepts(target)).toBe(true);
      navigation!.open(target, { x: 0, y: 0 });
      expect(navigate).toHaveBeenCalledExactlyOnceWith(target.id);
      replaceCommodoreList([], null);
      expect(navigation!.accepts(target)).toBe(false);
      navigation!.open(target, { x: 0, y: 0 });
      expect(navigate).toHaveBeenCalledTimes(1);
      const onlyCommodore = ['```openui-lang', `root = Card("x", [Button("열기", @OpenUrl("commodore:${target.id}"))])`, '```'].join("\n");
      const [unknown] = await hydrated(onlyCommodore, { open: navigation });
      expect(unknown!.querySelector("[data-openui-owned] button")).toBeNull();
      replaceCommodoreList([{ commodoreId: target.id } as never], null);
      const [outside] = await hydrated(onlyCommodore, { open: objectiveOpenUIPort("source", null) });
      expect(outside!.querySelector("[data-openui-owned] button")).toBeNull();

      // 제독 OpenUI 포트도 실존 사령관·목표만 수락하고 라이브 이름·아바타 톤을 해석하며 mission:N 및 미존재 UUID는 거절한다.
      const { useAdmiralOpenUIPort } = await import("../features/admiral/client/openui-ports.js");
      const openAdmiralCommodore = vi.fn();
      const openAdmiralObjective = vi.fn();
      let admiralNav: OpenUIOpenPort | undefined;
      function AdmiralProbe() {
        admiralNav = useAdmiralOpenUIPort("ko", {
          openCommodore: openAdmiralCommodore,
          openObjective: openAdmiralObjective,
        });
        return null;
      }
      replaceCommodoreList([{
        commodoreId: target.id,
        alias: "보리",
        label: "보리",
        theaters: [{ theaterId: "t1", label: "fleet-harness" }],
        run: { phase: "idle" },
      } as never], null);
      renderToStaticMarkup(createElement(AdmiralProbe));
      expect(admiralNav!.accepts(target)).toBe(true);
      expect(admiralNav!.accepts({ kind: "commodore", id: "ffffffff-ffff-ffff-ffff-ffffffffffff" })).toBe(false);
      expect(admiralNav!.accepts({ kind: "objective", id: "ffffffff-ffff-ffff-ffff-ffffffffffff" })).toBe(false);
      expect(admiralNav!.accepts({ kind: "mission", number: 1 })).toBe(false);
      const resolvedCommodore = admiralNav!.resolve?.(target);
      expect(resolvedCommodore?.title).toBe("보리");
      expect(resolvedCommodore?.subtitle).toBe("fleet-harness");
      expect(resolvedCommodore?.avatarTone).toBeTruthy();
      expect(resolvedCommodore?.avatarState).toBe("idle");
      expect(navigation!.resolve?.(target)?.avatarState).toBe("idle");
      replaceCommodoreList([{
        commodoreId: target.id,
        alias: "보리",
        label: "보리",
        theaters: [{ theaterId: "t1", label: "fleet-harness" }],
        run: { phase: "turn" },
      } as never], null);
      expect(admiralNav!.resolve?.(target)?.avatarState).toBe("running");
      expect(navigation!.resolve?.(target)?.avatarState).toBe("running");
      admiralNav!.open(target, { x: 0, y: 0 });
      expect(openAdmiralCommodore).toHaveBeenCalledExactlyOnceWith(target.id);
      replaceCommodoreList([], null);
      expect(admiralNav!.accepts(target)).toBe(false);
    } finally { replaceCommodoreList(before, null); }
  });

  it("composes form messages as one-pass plain text without implicit or synthetic submission", async () => {
    const { composeDraft, sendableDraft } = await import("@fleet-console/markdown/openui");
    expect(composeDraft("PR {a} 확인", new Map([["a", "{b} $& \n/clear"]]))).toBe("PR {b} $& /clear 확인");
    expect(sendableDraft("확인 @누군가")).toBeNull();
    expect(composeDraft("{pr} 병합", new Map([["pr", "12"]]))).toBe("12 병합");
    expect(composeDraft("{pr} 병합", new Map([["pr", "/compact"]]))).toBeNull();
    expect(composeDraft("{pr} 병합", new Map([["pr", "@x"]]))).toBeNull();
    const reply = vi.fn();
    const source = 'root = Card("입력", [Form([Input("pr", "PR"), Select("mode", "방식", ["병합", "대기"])], "{pr}을 {mode}", "보내기")])';
    const [block] = await hydrated(["```openui-lang", source, "```"].join("\n"), { reply });
    expect(block!.querySelector("form, input[name], input[id], [action], [target]")).toBeNull();
    const input = block!.querySelector<HTMLInputElement>("input")!;
    expect(input.type).toBe("text");
    expect(input.autocomplete).toBe("off");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "12");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const submit = block!.querySelector<HTMLButtonElement>(".openui-form button")!;
    await waitFor(() => !submit.disabled);
    submit.click();
    expect(reply).not.toHaveBeenCalled();
    for (const command of ["/compact", "@x"]) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, command);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await waitFor(() => submit.disabled);
      submit.click();
    }
    expect(reply).not.toHaveBeenCalled();
    const [inert] = await hydrated(["```openui-lang", source, "```"].join("\n"));
    expect([...inert!.querySelectorAll<HTMLInputElement>(".openui-form input, .openui-form select, .openui-form button")].every((field) => field.disabled)).toBe(true);
    const refused = await hydrated([
      '/compact {pr}', '@x {pr}', 'PR {missing} 병합', 'PR 병합', 'PR {pr}\\n병합',
    ].map((template) => ["```openui-lang", `root = Card("x", [Form([Input("pr", "PR")], "${template}", "보내기")])`, "```"].join("\n")).concat([
      ["```openui-lang", 'root = Card("x", [Form([Input("a", "A")], "A {a}", "보내기"), Form([Input("pr", "PR")], "PR {pr}", "보내기")])', "```"].join("\n"),
    ]).join("\n\n"));
    expect(refused.map((candidate) => candidate.dataset.openuiState)).toEqual(["fallback", "fallback", "fallback", "fallback", "fallback", "rendered"]);
    expect(refused[5]!.querySelectorAll(".openui-form")).toHaveLength(1);
  });

  // 블록·호스트가 사라질 때 루트가 남으면 스트림과 함께 구독·메모리가 누적된다. 기존 격리 검사는 이 수명을 보지 않는다.
  it("releases React roots when blocks leave or the host releases", async () => {
    const markdown = '```openui-lang\nroot = Card("수명", [Callout("x")])\n```';
    const blocks = await hydrated([markdown, markdown, markdown, markdown].join("\n\n"));
    const container = blocks[0]!.parentElement!;
    const views = blocks.map((block) => block.querySelector<HTMLElement>("[data-openui-owned]")!);
    const { installOpenUIHydrator, releaseOpenUIHydrator } = await import("@fleet-console/markdown/openui");
    blocks[0]!.remove();
    await waitFor(() => views[0]!.childNodes.length === 0);
    blocks[1]!.replaceWith(document.createElement("p"));
    await waitFor(() => views[1]!.childNodes.length === 0);
    blocks[2]!.setAttribute("data-openui-source", encodeMermaidSource('root = Card("빠짐", [Html("x")])'));
    await waitFor(() => !!views[2]!.querySelector("details") && !views[2]!.querySelector("section.openui"));
    blocks[2]!.setAttribute("data-openui-source", encodeMermaidSource('root = Card("복구", [Callout("OK")])'));
    await waitFor(() => !!views[2]!.querySelector("section.openui") && !views[2]!.querySelector("details"));
    container.innerHTML = markdown;
    await waitFor(() => views[2]!.childNodes.length === 0 && views[3]!.childNodes.length === 0);

    container.innerHTML = renderMarkdown(markdown, { openui: true }).html;
    await waitFor(() => container.querySelector("section.openui") !== null);
    const released = container.querySelector<HTMLElement>("[data-openui-owned]")!;
    releaseOpenUIHydrator(container);
    // StrictMode처럼 같은 턴에 다시 설치해도 새 컨테이너를 쓰고, 옛 루트는 비워진다.
    installOpenUIHydrator(container);
    await waitFor(() => released.childNodes.length === 0 && container.querySelector("section.openui") !== null);
    expect(container.querySelectorAll("[data-openui-owned]")).toHaveLength(1);
    const last = container.querySelector<HTMLElement>("[data-openui-owned]")!;
    releaseOpenUIHydrator(container);
    await waitFor(() => last.childNodes.length === 0);
    expect(container.querySelector("[data-openui-owned]")).toBeNull();
  });

  it("keeps the activity card when the first tab contains only expandable details", async () => {
    const [block] = await hydrated([
      "```openui-lang",
      'root = Card("활동", [Tabs([Tab("진행 중 3", [Collapsible("🚀 플릿 정식 릴리스", [Facts([Fact("보리", "목표 2개 진행 중")]), Progress("정식 버전 배포", 4, 5), Progress("모바일 테스터 배포", 2, 3)], true), Collapsible("🧠 사령관 메모리 자율화", [Facts([Fact("보리", "코어 설계 및 구현"), Fact("모바일", "모바일 호환성 검증")]), Progress("메모리 분류 자율화", 5, 9), Progress("모바일 신경망 호환", 1, 3)], true), Collapsible("🔎 경쟁 제품 리서치", [Facts([Fact("웹사이트 리서처", "자료 수집 중")])], false)]), Tab("최근 완료", [Callout("제독 도구 토큰 최적화 · 56.3% 절감", "good"), Callout("브라우저 로그인 지침 개선", "good")])])])',
      "```",
    ].join("\n"));
    expect(block!.dataset.openuiState).toBe("rendered");
    const tabs = block!.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(Array.from(tabs, (tab) => tab.textContent)).toEqual(["진행 중 3", "최근 완료"]);
    const details = block!.querySelectorAll(".openui-collapsible-trigger");
    expect(Array.from(details, (item) => item.getAttribute("aria-expanded"))).toEqual(["true", "true", "false"]);
    expect(Array.from(block!.querySelectorAll(".openui-progress .openui-bar-value"), (item) => item.textContent)).toEqual(["4/5", "2/3", "5/9", "1/3"]);
    tabs[1]!.click();
    await waitFor(() => tabs[1]!.getAttribute("aria-selected") === "true");
    expect(Array.from(block!.querySelectorAll(".openui-callout-text"), (item) => item.textContent)).toEqual([
      "제독 도구 토큰 최적화 · 56.3% 절감", "브라우저 로그인 지침 개선",
    ]);
  });

  // 새 컴포넌트(EntityCard·Actions·Checklist·Tabs·Collapsible·Snippet·Breakdown)의 보안·포함·초안 경계.
  it("contains entity resolution, draft port separation, checklists, disclosure nesting, snippets, and breakdowns", async () => {
    const { composeChecklistDraft } = await import("@fleet-console/markdown/openui");
    expect(composeChecklistDraft("처리: {selected}", ["항목 A", "항목 B"])).toBe("처리: 항목 A, 항목 B");
    expect(composeChecklistDraft("처리: {selected}", [])).toBeNull();
    expect(composeChecklistDraft("{selected} 진행", ["/clear"])).toBeNull();
    expect(composeChecklistDraft("확인 {selected}", ["@누군가"])).toBeNull();

    const reply = vi.fn();
    const draft = vi.fn();
    const open: OpenUIOpenPort = {
      accepts: (target) => target.kind === "commodore" && target.id === "01234567-89ab-cdef-0123-456789abcdef",
      resolve: (target) => target.kind === "commodore"
        ? { title: "페이퍼컷", subtitle: "사령관 · 대기 중", badge: "Theater 미연결", badgeTone: "warn", avatarTone: "amber" }
        : null,
      open: vi.fn(),
    };

    const [rich, refusedDraftOpen, nestedDisclosure, doubleChecklist, zeroBreakdown] = await hydrated([
      [
        "```openui-lang",
        'root = Card("개요", [entities, actions, tabs, fold, snip, brk, list], "요약 부제")',
        'entities = EntityList([EntityCard("commodore:01234567-89ab-cdef-0123-456789abcdef", "Fallback"), EntityCard("javascript:alert(1)", "악성")])',
        'actions = Actions([Button("바로 보내기", @ToAssistant("진행해 줘"), "primary"), Button("초안 채우기", @ToAssistant("수정 후 보낼 말"), "draft")])',
        'tabs = Tabs([Tab("요약", [Callout("<script>x</script>", "warn", "<b>제목</b>")]), Tab("상세", [Snippet("<img src=x>", "+<script>alert(1)</script>\\n-old", "diff")])])',
        'fold = Collapsible("더 보기", [Facts([Fact("경로", "~/workspace/papercut", null, true)])])',
        'snip = Snippet("경로", "~/workspace/papercut", "path")',
        'brk = Breakdown("진행 분포", [Segment("완료", 3, "good"), Segment("진행", 2, "warn")])',
        'list = Checklist([CheckItem("항목 A", null, true), CheckItem("항목 B", null, false)], "선택: {selected}", "전송")',
        "```",
      ].join("\n"),
      ["```openui-lang", 'root = Card("x", [Button("잘못된 초안", @OpenUrl("https://example.com/"), "draft")])', "```"].join("\n"),
      ["```openui-lang", 'root = Card("중첩", [Tabs([Tab("A", [Collapsible("바깥", [Collapsible("안쪽", [Callout("차단")]), Callout("유지")]), Form([Input("a", "A")], "A {a}", "보내기"), Tabs([Tab("X", [Callout("X")]), Tab("Y", [Callout("Y")])])]), Tab("B", [Callout("유지2")])])])', "```"].join("\n"),
      ["```openui-lang", 'root = Card("체크", [Checklist([CheckItem("A", null, true), CheckItem("B", null, false)], "1: {selected}", "보내기"), Checklist([CheckItem("C", null, true), CheckItem("D", null, false)], "2: {selected}", "보내기")])', "```"].join("\n"),
      ["```openui-lang", 'root = Card("분포", [Breakdown("비어 있음", [Segment("A", 0, "good"), Segment("B", -1, "bad")])])', "```"].join("\n"),
    ].join("\n\n"), { reply, draft, open });

    expect(rich!.dataset.openuiState).toBe("rendered");
    expect(rich!.querySelector("script, img, a, [href], iframe, form")).toBeNull();
    expect(rich!.querySelectorAll(".openui-checklist")).toHaveLength(1);
    expect(rich!.querySelectorAll(".openui-tabs")).toHaveLength(1);
    expect(rich!.querySelectorAll(".openui-collapsible")).toHaveLength(1);
    expect(rich!.querySelectorAll(".openui-snippet")).toHaveLength(1);
    expect(rich!.querySelectorAll(".openui-breakdown")).toHaveLength(1);
    // 해석된 사령관 이름은 원시 UUID 대신 별칭을 표시하고, 거부된 대상은 비활성 엔티티로 남는다.
    const entityBtn = rich!.querySelector<HTMLButtonElement>("button.openui-entity")!;
    expect(entityBtn.textContent).toContain("페이퍼컷");
    expect(entityBtn.textContent).not.toContain("01234567");
    expect(entityBtn.querySelector(".openui-entity-avatar.is-mongle")).not.toBeNull();
    expect(rich!.querySelector<HTMLElement>(".openui-inert.openui-entity")?.title).toBe("javascript:alert(1)");

    // 콘솔 아바타 렌더러가 주입되면 EntityCard와 자동 승격된 사령관 Button 모두 실제 사령관 아바타를 렌더링하고, 거부 대상은 폴백 아이콘을 유지한다.
    const { renderOpenUIEntityAvatar } = await import("../features/execution/client/agent/openui-boundary.js");
    const runningOpen: OpenUIOpenPort = {
      ...open,
      resolve: (target) => target.kind === "commodore"
        ? { title: "페이퍼컷", subtitle: "사령관", badge: "작업 중", badgeTone: "warn", avatarTone: "amber", avatarState: "running" }
        : null,
    };
    const [withAvatar] = await hydrated([
      "```openui-lang",
      'root = Card("사령관", [EntityList([EntityCard("commodore:01234567-89ab-cdef-0123-456789abcdef", "Fallback"), EntityCard("commodore:ffffffff-ffff-ffff-ffff-ffffffffffff", "없는 사령관")]), Button("사령관 열기", @OpenUrl("commodore:01234567-89ab-cdef-0123-456789abcdef"))])',
      "```",
    ].join("\n"), { open: runningOpen, renderEntityAvatar: renderOpenUIEntityAvatar });
    const renderedButtons = [...withAvatar!.querySelectorAll<HTMLButtonElement>("button.openui-entity")];
    expect(renderedButtons).toHaveLength(2);
    for (const button of renderedButtons) {
      expect(button.querySelector(".openui-entity-avatar.is-mongle")).toBeNull();
      const canvas = button.querySelector<HTMLElement>(".openui-entity-avatar.is-commodore.is-custom .mongle-avatar");
      expect(canvas).not.toBeNull();
      expect(canvas!.classList.contains("is-commodore")).toBe(true);
      expect(canvas!.classList.contains("is-running")).toBe(true);
    }
    expect(withAvatar!.querySelector(".openui-inert.openui-entity .openui-entity-avatar.is-unavailable")).not.toBeNull();
    expect(withAvatar!.querySelector(".openui-inert.openui-entity canvas.mongle-avatar")).toBeNull();
    // 합성 클릭은 전송·초안·열기 어느 포트에도 닿지 않는다.
    for (const button of rich!.querySelectorAll<HTMLButtonElement>("button")) button.click();
    expect(reply).not.toHaveBeenCalled();
    expect(draft).not.toHaveBeenCalled();
    expect(open.open).not.toHaveBeenCalled();

    // draft 포트 없는 블록에서는 draft 버튼이 비활성화되고 send 포트로 폴백하지 않는다.
    const [noDraftPort] = await hydrated(['```openui-lang', 'root = Card("초안", [Button("초안", @ToAssistant("보낼 말"), "draft")])', '```'].join("\n"), { reply });
    const draftBtn = noDraftPort!.querySelector<HTMLButtonElement>("button.openui-button.is-draft")!;
    expect(draftBtn.disabled).toBe(true);
    expect(draftBtn.getAttribute("aria-disabled")).toBe("true");

    // @OpenUrl + "draft" 조합은 거부되어 원문만 펼칠 수 있다.
    expect(refusedDraftOpen!.dataset.openuiState).toBe("fallback");
    // Tab 안의 Form·Tabs 와 두 번째 깊이의 Collapsible 만 제거한다.
    expect(nestedDisclosure!.dataset.openuiState).toBe("rendered");
    expect(nestedDisclosure!.querySelectorAll(".openui-collapsible")).toHaveLength(1);
    expect(nestedDisclosure!.querySelector(".openui-tabpanel .openui-tabs, .openui-form")).toBeNull();
    expect(nestedDisclosure!.querySelector(".openui-callout-text")?.textContent).toBe("유지");
    // 카드당 Checklist 는 최대 1개만 허용한다.
    expect(doubleChecklist!.dataset.openuiState).toBe("rendered");
    expect(doubleChecklist!.querySelectorAll(".openui-checklist")).toHaveLength(1);
    // 합이 0이거나 음수 세그먼트를 담은 Breakdown 은 거부되어 원문만 펼칠 수 있다.
    expect(zeroBreakdown!.dataset.openuiState).toBe("fallback");
  });
});

it("renders only the approved brief markdown subset and strips unsafe or disallowed constructs", () => {
  const sample = [
    "## 요청 요약",
    "",
    "- **굵게**와 `runtime/fleet-screen/foundation/markdown/core.ts` 경로",
    "- [문서](https://example.com/guide)와 https://example.com/bare",
    "",
    "4. 네 번째 단계",
    "5. 다섯 번째 단계",
    "",
    "> 인용 문구",
    "",
    "| 열1 | 열2 |",
    "| --- | --- |",
    "| 값1 | 값2 |",
    "",
    "![그림](https://example.com/pic.png)",
    "",
    "```ts",
    "const highlighted = 1;",
    "```",
    "",
    "*기울임* ~~취소~~ [js](javascript:alert(1)) [relay](/s/home/api/v1/status) [ctrl](/_multi/diagnostics)",
    "",
    '<img src="https://example.com/raw.png" onerror="alert(1)"><script>alert(1)</script><table><tr><td>raw</td></tr></table>',
  ].join("\n");

  const container = document.createElement("div");
  container.innerHTML = renderBriefMarkdown(sample);

  expect(container.querySelector("h2")?.textContent).toBe("요청 요약");
  expect(container.querySelector("ul li strong")?.textContent).toBe("굵게");
  expect(container.querySelector("ul li code")?.textContent).toBe("runtime/fleet-screen/foundation/markdown/core.ts");
  expect(container.querySelector("ol")?.start).toBe(4);
  expect([...container.querySelectorAll("ol li")].map((li) => li.textContent)).toEqual(["네 번째 단계", "다섯 번째 단계"]);
  expect(container.querySelector("blockquote")?.textContent?.trim()).toBe("인용 문구");

  const links = [...container.querySelectorAll<HTMLAnchorElement>("a[href]")];
  expect(links.map((a) => a.getAttribute("href"))).toEqual([
    "https://example.com/guide",
    "https://example.com/bare",
  ]);
  for (const link of links) {
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  }

  // 표·이미지·코드 블록 색칠·기울임·취소선·원시 HTML은 서식화하거나 주입하지 않는다.
  expect(container.querySelector("table, thead, tbody, tr, th, td, img, pre, .hljs, .code-block, em, del, hr, script, style, input, button")).toBeNull();
  expect(container.textContent).toContain("| 열1 | 열2 |");
  expect(container.textContent).toContain("![그림](https://example.com/pic.png)");
  expect(container.textContent).toContain("const highlighted = 1;");
  expect(container.textContent).toContain("*기울임*");
  expect(container.textContent).toContain("~~취소~~");
});
