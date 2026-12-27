// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../core/client/src/runtime/server-store.js";
import { createScreenStorage } from "../../core/client/src/runtime/screen-storage.js";
import { publishBrowserEngine, readBrowserEngineBody } from "../../features/browser/client/browser-engine.js";
import { resetBrowserSurfaceStateForTests } from "../../features/browser/client/browser-surface.js";
import { connectObjectiveRecordsSse } from "../../core/client/src/integration/objective-records-sse.js";
import { bindViewModeLayoutPolicy } from "../../core/client/src/integration/view-mode-store.js";
import { CommodoreComposer, readFlushedCommodoreComposerText } from "../../features/commodore/client/commodore-inbox-section.js";
import { getT as getCommodoreT } from "../../features/commodore/client/i18n/index.js";
import { getComposerDraft } from "../../features/execution/client/objective-view-state.js";
import { messageDelivery } from "../../features/execution/client/composer-primitives/message-delivery.js";
import { fillGroupComposerDraft, getGroupComposerDraft, GroupComposer } from "../../features/execution/client/agent/chat/group/group-composer.js";
import {
  RichInlineEditor,
  type RichInlineEditorHandle,
} from "../../features/execution/client/composer-primitives/rich-inline-editor.js";
import {
  createEditorHistory,
  detectDeckTrigger,
  FLEET_COMPOSER_CLIPBOARD_MIME,
  insertOrReplaceMention,
  nodesFromReferenceValue,
  nodesToPlainText,
  nodesToReferenceValue,
  parseClipboardComposerNodes,
  type ComposerEditorNode,
  type ComposerInlineRef,
} from "../../features/execution/client/composer-primitives/rich-editor-model.js";
import type { GroupConversationActions, GroupTimelineSnapshot } from "../../features/execution/shared/conversation/types.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("unified @ and / composer contracts", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  function mount(node: ReturnType<typeof createElement>): HTMLElement {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => { root.render(node); });
    cleanups.unshift(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    return host;
  }

  it("supports single-recipient replacement, multi-token context refs, mid-sentence @ trigger, clipboard round-trip, and snapshot undo/redo", () => {
    const memberA: ComposerInlineRef = { id: "obj-a", label: "Alpha", kind: "member", tone: "indigo" };
    const memberB: ComposerInlineRef = { id: "obj-b", label: "Beta", kind: "member", tone: "teal" };
    const pluginRef: ComposerInlineRef = { id: "git-tools", label: "Git Tools", kind: "plugin", tone: "blue" };
    const isRecipient = (ref: ComposerInlineRef) => ref.kind === "member" || ref.kind === "broadcast" || ref.kind === "commodore";

    // Mid-sentence @ detection ignores email-like mid-word @
    expect(detectDeckTrigger([{ type: "text", text: "user@example" }], 12)).toBeNull();
    expect(detectDeckTrigger([{ type: "text", text: "check @git" }], 10)).toEqual({
      mode: "at",
      query: "git",
      start: 6,
      end: 10,
    });
    expect(detectDeckTrigger([{ type: "text", text: "/model" }], 6)).toEqual({
      mode: "slash",
      query: "model",
      start: 0,
      end: 6,
    });

    // Insert recipient A, then non-recipient plugin, then replace recipient with B
    const step1 = insertOrReplaceMention([{ type: "text", text: "@al" }], { start: 0, end: 3 }, memberA, isRecipient);
    const step2 = insertOrReplaceMention(
      [...step1.nodes, { type: "text", text: "use @gi" }],
      { start: step1.caret + 4, end: step1.caret + 7 },
      pluginRef,
    );
    const step3 = insertOrReplaceMention(
      [...step2.nodes, { type: "text", text: "@be" }],
      { start: step2.caret, end: step2.caret + 3 },
      memberB,
      isRecipient,
    );

    const mentionIds = step3.nodes
      .filter((node): node is Extract<ComposerEditorNode, { type: "mention" }> => node.type === "mention")
      .map((node) => `${node.ref.kind}:${node.ref.id}`);
    expect(mentionIds).toEqual(["plugin:git-tools", "member:obj-b"]);

    // Clipboard round-trip preserves valid tokens/newlines and rejects unsupported file mentions
    const withNewline: readonly ComposerEditorNode[] = [...step3.nodes, { type: "br" }, { type: "text", text: "line 2" }];
    const parsed = parseClipboardComposerNodes(JSON.stringify(withNewline));
    expect(parsed).toEqual(withNewline);
    expect(parseClipboardComposerNodes(JSON.stringify([
      { type: "mention", ref: { id: "src/app.ts", label: "app.ts", kind: "file" } },
    ]))).toBeNull();

    // U+FFFC conversion round-trips references cleanly
    const encoded = nodesToReferenceValue(withNewline);
    expect(encoded.references.map((ref) => ref.id)).toEqual(["git-tools", "obj-b"]);
    expect(nodesToPlainText(nodesFromReferenceValue(encoded.text, encoded.references))).toBe(nodesToPlainText(withNewline));

    // Deterministic snapshot undo / redo
    const history = createEditorHistory([], 0);
    history.commit(step1.nodes, step1.caret, true);
    history.commit(step3.nodes, step3.caret, true);
    expect(history.undo(step3.nodes, step3.caret)?.nodes).toEqual(step1.nodes);
    expect(history.redo()?.nodes).toEqual(step3.nodes);
  });

  it("shows replace-recipient hint and swaps recipient token in GroupComposer without blocking non-recipient refs", async () => {
    const { slots } = createFakeScreenSlots({ storageInitial: { "fleet-console.locale": "en" } });
    const storage = createScreenStorage({ backend: slots.shell.storage });
    const unbindStorage = bindScreenStorageForTest(storage);
    cleanups.push(() => { unbindStorage(); storage.dispose(); });

    const sendSpy = vi.fn<GroupConversationActions["send"]>(async () => ({ targets: [] }));
    const actions: GroupConversationActions = {
      send: sendSpy,
      stopAll: async () => ({ targets: [] }),
    };
    const snapshot: GroupTimelineSnapshot = {
      rootObjectiveId: "obj-root",
      entries: [],
      participants: [
        { speaker: { kind: "commander", name: "Commander", objectiveId: "obj-root" }, activity: "idle" },
        { speaker: { kind: "member", name: "Worker A", objectiveId: "obj-a" }, activity: "idle" },
        { speaker: { kind: "member", name: "Worker B", objectiveId: "obj-b" }, activity: "idle" },
      ],
      working: [],
      decision: null,
      holds: [],
      preview: null,
      loading: false,
      truncated: false,
      unavailableObjectiveIds: [],
    };

    const host = mount(
      createElement(GroupComposer, {
        rootObjectiveId: "obj-root",
        snapshot,
        actions,
        language: "en",
        onStopOne: async () => undefined,
      }),
    );

    const field = host.querySelector<HTMLElement>(".group-composer-input")!;
    act(() => { field.focus(); });

    // Open @ deck and pick Worker A
    act(() => {
      field.textContent = "@";
      const range = document.createRange();
      range.setStart(field.firstChild!, 1);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const addRows = [...host.querySelectorAll<HTMLButtonElement>(".fc-unified-deck-section:first-child .fc-unified-deck-row")]
      .map((row) => row.querySelector(".fc-unified-deck-name")?.textContent);
    expect(addRows).toEqual(["Attach image"]);

    const workerARow = [...host.querySelectorAll<HTMLButtonElement>(".fc-unified-deck-row")]
      .find((row) => row.textContent?.includes("Worker A"));
    expect(workerARow).toBeDefined();
    act(() => { workerARow!.click(); });

    // Open @ deck again: Worker B must indicate recipient replacement before selection
    act(() => {
      const textNode = document.createTextNode("@");
      field.append(textNode);
      const range = document.createRange();
      range.setStart(textNode, 1);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const workerBRow = [...host.querySelectorAll<HTMLButtonElement>(".fc-unified-deck-row")]
      .find((row) => row.textContent?.includes("Worker B"));
    expect(workerBRow).toBeDefined();
    expect(workerBRow!.querySelector(".fc-unified-deck-replace-hint")?.textContent).toBe("Replace recipient");

    act(() => { workerBRow!.click(); });

    // Only Worker B token remains in the editor; pasting Worker A replaces Worker B so two recipients cannot coexist
    const tokens = [...field.querySelectorAll<HTMLElement>(".fc-inline-ref")].map((el) => el.textContent);
    expect(tokens).toEqual(["Worker B"]);

    const pastedNodes: readonly ComposerEditorNode[] = [
      { type: "mention", ref: { id: "obj-a", label: "Worker A", kind: "member", tone: "teal", iconKey: "person" } },
      { type: "text", text: " check build " },
      { type: "mention", ref: { id: "browser", kind: "tool", label: "Fleet Browser" } },
      { type: "text", text: " " },
      { type: "mention", ref: { id: "tab-42", kind: "tab", label: "Untrusted page title" } },
    ];
    act(() => {
      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
        clipboardData: {
          files: readonly File[];
          getData: (type: string) => string;
        };
      };
      pasteEvent.clipboardData = {
        files: [],
        getData: (type: string) => (type === FLEET_COMPOSER_CLIPBOARD_MIME ? JSON.stringify(pastedNodes) : ""),
      };
      field.dispatchEvent(pasteEvent);
    });
    const draftText = field.textContent;
    expect(draftText).toContain("Untrusted page title");
    expect(sendSpy).not.toHaveBeenCalled();

    const send = host.querySelector<HTMLButtonElement>(".fc-composer-send")!;
    sendSpy.mockRejectedValueOnce(new Error("invalid_context_reference"));
    await act(async () => { send.click(); });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]?.[0]).toEqual({ kind: "member", objectiveId: "obj-a" });
    expect(sendSpy.mock.calls[0]?.[1]).toBe("check build Fleet Browser Fleet Browser");
    expect(sendSpy.mock.calls[0]?.[4]).toEqual([
      { kind: "tool", id: "browser", label: "Fleet Browser" },
      { kind: "tab", id: "tab-42", label: "Fleet Browser" },
    ]);
    expect(field.textContent).toBe(draftText);
    expect([...field.querySelectorAll<HTMLElement>(".fc-inline-ref")].map((el) => el.textContent))
      .toEqual(["Worker A", "Fleet Browser", "Untrusted page title"]);
  });

  it("keeps a disconnected Fleet Chrome reachable from @ and a stale chip, routing both to Settings → Browser without a chip", async () => {
    const { bindActiveServerForTest, bindScreenSlotsForTest, createFakeServerConnection } = await import("../../core/client/src/runtime/fake-slots.js");
    const { createServerStore } = await import("../../core/client/src/runtime/server-store.js");
    const { closeSettingsModal, getSettingsModalSnapshot, getSettingsSurfaceIntent } = await import("../../features/settings/client/settings-door.js");
    const { ChatReferenceText } = await import("../../features/execution/client/agent/chat/chat-reference.js");
    const { CONVERSATION_REFERENCE_MARK } = await import("@fleet-console/protocol/features/execution/shared/conversation/references");
    const commodoreId = "22222222-2222-4222-8222-222222222222";
    const fake = createFakeScreenSlots({ storageInitial: { "fleet-console.locale": "en" } });
    const storage = createScreenStorage({ backend: fake.slots.shell.storage });
    const unbindStorage = bindScreenStorageForTest(storage);
    const unbindSlots = bindScreenSlotsForTest(fake.slots);
    // 설치된 판이 있는데 연결이 없다 — 「연결 끊김」.
    const connection = createFakeServerConnection({
      id: "srv-chrome", kind: "home", status: "open",
      onRequest: async (path) => path.endsWith("/browser/chrome/status")
        ? Response.json({ installed: true, connected: false, version: "1.2.0", availableVersion: "1.2.0", platform: "darwin", activeGroup: null, error: null })
        : new Response(null, { status: 404 }),
    });
    const store = createServerStore({ connection, screenStorage: storage });
    const unbindServer = bindActiveServerForTest(store);
    cleanups.push(() => { closeSettingsModal(); unbindServer(); store.dispose(); unbindSlots(); unbindStorage(); storage.dispose(); });
    const flush = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); };

    const send = vi.fn(async () => undefined);
    const host = mount(createElement(CommodoreComposer, {
      t: getCommodoreT("en"), theaterId: commodoreId, active: true, onFail: vi.fn(), onClear: vi.fn(), sender: send,
    }));
    const field = host.querySelector<HTMLElement>(".objectives-commodore-composer-input")!;
    act(() => { field.focus(); });
    act(() => {
      field.textContent = "@chr";
      const range = document.createRange();
      range.setStart(field.firstChild!, 4);
      range.collapse(true);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();

    // 끊긴 플릿 크롬은 사라지지 않고 사유와 설정 바로가기를 단 채 고를 수 있다.
    const row = host.querySelector<HTMLButtonElement>('[data-deck-item-id="tool:chrome"]')!;
    expect(row).not.toBeNull();
    expect(row.getAttribute("aria-disabled")).toBeNull();
    expect(row.querySelector(".fc-unified-deck-desc")?.textContent).toMatch(/^Disconnected/);
    expect(row.querySelector(".fc-unified-deck-value")?.textContent).toBe("Settings → Browser");
    act(() => { row.click(); });
    expect(field.querySelector(".fc-inline-ref")).toBeNull();
    expect(field.textContent).toBe("");
    // 덱은 닫힘 전환 동안만 inert 로 남는다.
    expect(host.querySelector(".objectives-commodore-ref-layer")?.hasAttribute("inert")).toBe(true);
    expect(getSettingsModalSnapshot()).toEqual({ open: true, section: "browser" });
    expect(getSettingsSurfaceIntent().reveal?.itemId).toBe("browser-fleet-chrome");
    act(() => { closeSettingsModal(); });

    // 끊기기 전에 넣은 크롬 칩이 참조 오류로 거절되면 일반 안내 대신 크롬 전용 안내와 바로가기가 선다.
    act(() => {
      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: { files: readonly File[]; getData: (type: string) => string } };
      pasteEvent.clipboardData = {
        files: [],
        getData: (type: string) => (type === FLEET_COMPOSER_CLIPBOARD_MIME
          ? JSON.stringify([{ type: "text", text: "check " }, { type: "mention", ref: { id: "chrome", kind: "tool", label: "Fleet Chrome" } }])
          : ""),
      };
      field.dispatchEvent(pasteEvent);
    });
    send.mockRejectedValueOnce(new Error("invalid_context_reference"));
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await flush();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ references: [{ kind: "tool", id: "chrome" }] }));
    const notice = host.querySelector<HTMLElement>(".fc-composer-notice")!;
    expect(notice.textContent).toContain("Fleet Chrome is disconnected");
    act(() => { notice.querySelector<HTMLButtonElement>(".fc-composer-notice__action")!.click(); });
    expect(getSettingsModalSnapshot()).toEqual({ open: true, section: "browser" });
    expect(field.querySelector<HTMLElement>(".fc-inline-ref")?.dataset.refId).toBe("chrome");

    // 서버는 도구 칩 이름을 영문 정본으로 기록한다 — 한국어 화면의 말풍선은 「플릿 크롬」으로 부른다.
    const bubble = mount(createElement(ChatReferenceText, {
      text: `${CONVERSATION_REFERENCE_MARK} 열어 줘`,
      references: [{ id: "chrome", kind: "tool", label: "Fleet Chrome" }],
      language: "ko",
    }));
    expect(bubble.querySelector(".fc-inline-ref-label")?.textContent).toBe("플릿 크롬");
  });

  it("keeps rejected images and quotes with their message, even when another draft is started", async () => {
    const { closeSettingsModal, getSettingsSurfaceIntent } = await import("../../features/settings/client/settings-door.js");
    const id = "declined-group";
    const { slots, managed } = createFakeScreenSlots({ withPages: true, withManaged: true });
    managed!.targets.set([id]);
    const unbindSlots = bindScreenSlotsForTest(slots);
    const storage = createScreenStorage({ backend: slots.shell.storage });
    const unbindStorage = bindScreenStorageForTest(storage);
    const messages: { text: string; attachmentIds?: string[] }[] = [];
    let refuse!: () => void;
    const connection = createFakeServerConnection({ id, onRequest: async (path, init) => {
      if (path.endsWith("/message-receipt")) return Response.json({ status: "missing" });
      if (!path.endsWith("/commander/message")) return new Response(null, { status: 404 });
      messages.push(JSON.parse(String(init?.body)));
      await new Promise<void>(resolve => { refuse = resolve; });
      return Response.json({ error: "chrome_disconnected" }, { status: 409 });
    } });
    const server = createServerStore({ connection, screenStorage: storage });
    const unbind = bindActiveServerForTest(server);
    const draft = getGroupComposerDraft(id, server);
    const quotes = getComposerDraft(id, server).quotes;
    const delivery = messageDelivery(server, "group:" + id)!;
    const host = mount(createElement(GroupComposer, {
      rootObjectiveId: id, language: "en", onStopOne: async () => undefined,
      snapshot: {
        rootObjectiveId: id, entries: [], working: [], decision: null, holds: [], preview: null,
        loading: false, truncated: false, unavailableObjectiveIds: [],
        participants: [{ speaker: { kind: "commander", name: "Commander", objectiveId: id }, activity: "idle" }],
      },
      actions: {
        send: (_target, text, attachmentIds, sendId) => delivery.post("/objectives/commander/message", { text, attachmentIds }, sendId),
        stopAll: async () => ({ targets: [] }),
      },
    }));
    cleanups.push(() => { unbind(); server.dispose(); unbindSlots(); unbindStorage(); storage.dispose(); });
    const field = host.querySelector<HTMLElement>(".group-composer-input")!;
    const send = () => act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    act(() => {
      fillGroupComposerDraft(id, "Original", server);
      quotes.add({ kind: "comment", excerpt: "Meeting", source: { label: "Schedule" } });
      draft.attachments.restore([{ id: "image", name: "meeting.png", previewUrl: "blob:meeting" }]);
    });
    await send();
    await act(async () => { refuse(); });
    expect(draft.read().text).toBe("Original");
    expect(draft.attachments.ids()).toEqual(["image"]);
    expect(quotes.read()[0]?.excerpt).toBe("Meeting");
    const settings = [...host.querySelectorAll("button")].find(button => button.textContent === "Settings → Browser");
    act(() => { settings!.click(); });
    expect(getSettingsSurfaceIntent().reveal?.itemId).toBe("browser-fleet-chrome");
    act(() => { closeSettingsModal(); });

    await send();
    act(() => { fillGroupComposerDraft(id, "Next", server); });
    await act(async () => { refuse(); });
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ text: expect.stringContaining("Meeting"), attachmentIds: ["image"] });
    expect(draft.read().text).toBe("Next");
    expect(draft.attachments.ids()).toEqual([]);
    expect(quotes.read()).toEqual([]);
    const restore = [...host.querySelectorAll("button")].find(button => button.textContent === "Bring back");
    await act(async () => { restore!.click(); });
    expect(draft.read().text).toBe("Original");
    expect(quotes.read()[0]?.excerpt).toBe("Meeting");
  });

  it("isolates Taskforce composer from Commodore /clear confirmation and omits file items from @ deck", async () => {
    const { slots } = createFakeScreenSlots({ storageInitial: { "fleet-console.locale": "en" } });
    const storage = createScreenStorage({ backend: slots.shell.storage });
    const unbindStorage = bindScreenStorageForTest(storage);
    cleanups.push(() => { unbindStorage(); storage.dispose(); });

    const sendSpy = vi.fn(async () => undefined);
    const host = mount(
      createElement(CommodoreComposer, {
        t: getCommodoreT("en"),
        theaterId: "tf-1",
        surface: "taskforce",
        active: true,
        allowedCommodoreIds: ["comm-1"],
        onFail: vi.fn(),
        onClear: vi.fn(),
        sender: sendSpy,
      }),
    );

    const field = host.querySelector<HTMLElement>(".objectives-commodore-composer-input")!;
    act(() => { field.focus(); });

    // Opening @ in Taskforce exposes only Attach image in Add section (no file/folder items)
    act(() => {
      field.textContent = "@";
      const range = document.createRange();
      range.setStart(field.firstChild!, 1);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const tfAddRows = [...host.querySelectorAll<HTMLButtonElement>(".fc-unified-deck-section:first-child .fc-unified-deck-row")]
      .map((row) => row.querySelector(".fc-unified-deck-name")?.textContent);
    expect(tfAddRows).toEqual(["Attach image"]);

    // Typing /clear + Enter in Taskforce must not arm Commodore /clear confirmation; it sends directly
    act(() => {
      field.textContent = "/clear";
      const range = document.createRange();
      range.setStart(field.firstChild!, 6);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // /clear must not appear in Taskforce slash deck
    const deckText = host.querySelector(".fc-unified-deck")?.textContent ?? "";
    expect(deckText).not.toContain("/clear");

    // Dismiss deck with Escape, then press Enter -> must send via Taskforce sender, not arm clear confirmation
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith({ text: "/clear", attachmentIds: [], references: [] });
  });

  it("disambiguates duplicate browser tabs and preserves selected tab id across Commodore and Group composers", async () => {
    const commodoreId = "11111111-1111-4111-8111-111111111111";
    const spaceId = `commodore:${commodoreId}`;
    const browserState = {
      browserId: "global",
      available: true,
      surfaceMode: "native",
      activeTabId: "tab-doc-5",
      tabs: [
        { id: "tab-doc-2", spaceId, title: "Docs", loading: false, documentId: "first", url: "https://docs.example.com/a?token=secret-a", displayNumber: 2, favicon: null },
        { id: "tab-doc-5", spaceId, title: "Docs", alias: "Seoul", url: "https://docs.example.com/b?token=secret-b", displayNumber: 5, favicon: null },
        { id: "tab-home", spaceId, title: "Home", url: "https://docs.example.com/home", displayNumber: 3, favicon: null },
        { id: "tab-url-7", spaceId, title: "https://docs.example.com/private/one?k=v1", url: "https://docs.example.com/private/one?k=v1", displayNumber: 7, favicon: null },
        { id: "tab-url-9", spaceId, title: "https://docs.example.com/private/two?k=v2", url: "https://docs.example.com/private/two?k=v2", displayNumber: 9, favicon: null },
      ],
    };
    const fake = createFakeScreenSlots({ withPages: true, storageInitial: { "fleet-console.locale": "en" } });
    const storage = createScreenStorage({ backend: fake.slots.shell.storage });
    const unbindStorage = bindScreenStorageForTest(storage);
    const unbindSlots = bindScreenSlotsForTest(fake.slots);
    const connection = createFakeServerConnection({
      id: "srv-tabs",
      kind: "home",
      status: "open",
      onRequest: async (path) => {
        if (path.endsWith("/browser/objectives/global/state")) return Response.json(browserState);
        if (path.endsWith("/browser/chrome/status")) return Response.json({ connected: false });
        return new Response(null, { status: 404 });
      },
    });
    const store = createServerStore({ connection, screenStorage: storage });
    const unbindServer = bindActiveServerForTest(store);
    publishBrowserEngine(readBrowserEngineBody(browserState)!);
    cleanups.push(() => {
      unbindServer();
      store.dispose();
      unbindSlots();
      unbindStorage();
      storage.dispose();
      resetBrowserSurfaceStateForTests();
    });

    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        await act(async () => { await Promise.resolve(); });
      }
    };
    const openAt = (field: HTMLElement) => {
      act(() => { field.focus(); });
      act(() => {
        field.textContent = "@";
        const range = document.createRange();
        range.setStart(field.firstChild!, 1);
        range.collapse(true);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const assertTabsSection = (host: HTMLElement) => {
      const sectionIds = [...host.querySelectorAll<HTMLElement>(".fc-unified-deck-section")].map((el) => el.dataset.sectionId);
      expect(sectionIds.slice(0, 3)).toEqual(["add", "tabs", "plugins"]);
      const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-section-id="tabs"] .fc-unified-deck-row')];
      expect(rows.map((row) => ({
        id: row.dataset.deckItemId,
        name: row.querySelector(".fc-unified-deck-name")?.textContent,
        value: row.querySelector(".fc-unified-deck-value")?.textContent ?? null,
      }))).toEqual([
        { id: "tab:tab-doc-5", name: "Seoul · Docs", value: "Current tab · Tab 5" },
        { id: "tab:tab-doc-2", name: "Docs", value: "Tab 2" },
        { id: "tab:tab-home", name: "Home", value: null },
        { id: "tab:tab-url-7", name: "docs.example.com", value: "Tab 7" },
        { id: "tab:tab-url-9", name: "docs.example.com", value: "Tab 9" },
      ]);
      for (const row of rows) {
        const exposed = [row.textContent, row.getAttribute("title"), row.getAttribute("aria-label")].join(" ");
        expect(exposed).not.toMatch(/secret-|private\/|k=v/);
      }
    };

    // 1. Commodore 1:1 composer
    const commSend = vi.fn(async () => undefined);
    const commHost = mount(
      createElement(CommodoreComposer, {
        t: getCommodoreT("en"),
        theaterId: commodoreId,
        active: true,
        onFail: vi.fn(),
        onClear: vi.fn(),
        sender: commSend,
      }),
    );
    const commField = commHost.querySelector<HTMLElement>(".objectives-commodore-composer-input")!;
    openAt(commField);
    await flush();
    assertTabsSection(commHost);

    act(() => {
      commHost.querySelector<HTMLButtonElement>('[data-deck-item-id="tab:tab-doc-2"]')!.click();
    });
    const commToken = commField.querySelector<HTMLElement>(".fc-inline-ref")!;
    expect(commToken.dataset.refId).toBe("tab-doc-2");
    expect(commToken.textContent).toBe("Docs · Tab 2");

    // Failed send preserves draft token and tab id; retry sends exact tab id.
    commSend.mockRejectedValueOnce(new Error("invalid_context_reference"));
    await act(async () => {
      commField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await flush();
    expect(commSend).toHaveBeenCalledWith(expect.objectContaining({
      references: [{ kind: "tab", id: "tab-doc-2" }],
    }));
    expect(commField.querySelector<HTMLElement>(".fc-inline-ref")?.dataset.refId).toBe("tab-doc-2");
    expect(commField.querySelector<HTMLElement>(".fc-inline-ref")?.textContent).toBe("Docs · Tab 2");

    await act(async () => {
      commField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await flush();
    expect(commSend).toHaveBeenCalledTimes(2);
    expect(commSend).toHaveBeenLastCalledWith(expect.objectContaining({
      references: [{ kind: "tab", id: "tab-doc-2" }],
    }));

    // 2. Objective GroupComposer
    const groupSend = vi.fn<GroupConversationActions["send"]>(async () => ({ targets: [] }));
    const groupActions: GroupConversationActions = {
      commodoreId,
      send: groupSend,
      stopAll: async () => ({ targets: [] }),
    };
    const snapshot: GroupTimelineSnapshot = {
      rootObjectiveId: "obj-tabs",
      entries: [],
      participants: [
        { speaker: { kind: "commander", name: "Commander", objectiveId: "obj-tabs" }, activity: "idle" },
      ],
      working: [],
      decision: null,
      holds: [],
      preview: null,
      loading: false,
      truncated: false,
      unavailableObjectiveIds: [],
    };
    const groupHost = mount(
      createElement(GroupComposer, {
        rootObjectiveId: "obj-tabs",
        snapshot,
        actions: groupActions,
        language: "en",
        onStopOne: async () => undefined,
      }),
    );
    const groupField = groupHost.querySelector<HTMLElement>(".group-composer-input")!;
    openAt(groupField);
    await flush();
    assertTabsSection(groupHost);

    act(() => {
      groupHost.querySelector<HTMLButtonElement>('[data-deck-item-id="tab:tab-doc-2"]')!.click();
    });
    const groupToken = groupField.querySelector<HTMLElement>(".fc-inline-ref")!;
    expect(groupToken.dataset.refId).toBe("tab-doc-2");
    expect(groupToken.textContent).toBe("Docs · Tab 2");

    await act(async () => {
      groupHost.querySelector<HTMLButtonElement>(".fc-composer-send")!.click();
    });
    expect(groupSend).toHaveBeenCalledTimes(1);
    expect(groupSend.mock.calls[0]?.[1]).toBe("Fleet Browser");
    expect(groupSend.mock.calls[0]?.[4]).toEqual([{ kind: "tab", id: "tab-doc-2", label: "Fleet Browser" }]);

    // A page at the same address must never silently become the recipient of the original reference.
    openAt(commField);
    await flush();
    act(() => { commHost.querySelector<HTMLButtonElement>('[data-deck-item-id="tab:tab-doc-2"]')!.click(); });
    const original = browserState.tabs[0]!;
    act(() => { connectObjectiveRecordsSse({ snapshotsAlreadyRefreshed: true }); });
    const publish = (state: object) => act(() => connection.emitEvent("browser:state", JSON.stringify({ ...browserState, ...state })));
    publish({ tabs: [{ ...original, title: "Invoice", documentId: "second" }] });
    expect(commField.textContent).toContain("Invoice");
    publish({ available: false, tabs: [] });
    expect(commField.querySelector("button")).toBeNull();
    publish({ tabs: [{ ...original, id: "reopened" }, { ...original, id: "foreign", spaceId: "default" }] });
    expect(commField.querySelector<HTMLElement>(".fc-inline-ref")?.dataset.refId).toBe(original.id);
    expect(commField.textContent).toContain("Invoice");
    act(() => { commField.querySelector("button")!.click(); });
    const options = document.querySelectorAll<HTMLElement>('li[role="option"]');
    expect(options).toHaveLength(1);
    act(() => { options[0]!.click(); });
    await act(async () => {
      commField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(commSend).toHaveBeenLastCalledWith(expect.objectContaining({
      references: [{ kind: "tab", id: "reopened" }],
    }));
  });

  function mountCompositionEditor(initialText: string) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const emitted: string[] = [];
    let latest = initialText;
    const render = (text: string) => {
      act(() => {
        root.render(createElement(RichInlineEditor, {
          testId: "ime-ed",
          ariaLabel: "IME editor",
          value: text ? [{ type: "text", text }] : [],
          placeholder: "",
          className: "",
          onChange: (nodes) => {
            latest = nodes.map((n) => (n.type === "text" ? n.text : "")).join("");
            emitted.push(latest);
          },
        }));
      });
    };
    render(initialText);
    const el = host.querySelector<HTMLDivElement>('[data-testid="ime-ed"]')!;
    el.focus();
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    return { el, render, emitted, getLatest: () => latest };
  }

  it("replays external clear/revert after composition without resurrecting typed text, and keeps stale mid-composition echoes ignored", () => {
    // 1. Empty -> compose first char -> external empty value (clear or empty draft switch) -> compositionend
    const cleared = mountCompositionEditor("");
    act(() => { cleared.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    cleared.el.textContent = "ㄴ";
    act(() => { cleared.el.dispatchEvent(new Event("input", { bubbles: true })); });
    const clearedCount = cleared.emitted.length;
    cleared.render("");
    expect(cleared.el.textContent).toBe("ㄴ");
    act(() => { cleared.el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ㄴ" })); });
    expect(cleared.el.textContent).toBe("");
    expect(cleared.emitted.slice(clearedCount)).toEqual([]);

    // 2. Caught-up "안녕" -> compose -> external revert to "안녕" -> compositionend
    const reverted = mountCompositionEditor("안녕");
    act(() => { reverted.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    reverted.el.textContent = "안녕ㄴ";
    act(() => { reverted.el.dispatchEvent(new Event("input", { bubbles: true })); });
    const revertedCount = reverted.emitted.length;
    reverted.render("안녕");
    expect(reverted.el.textContent).toBe("안녕ㄴ");
    act(() => { reverted.el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ㄴ" })); });
    expect(reverted.el.textContent).toBe("안녕");
    expect(reverted.emitted.slice(revertedCount)).toEqual([]);

    // 3. Stale echo of an earlier value actually emitted in the same composition (ㄴ emitted -> 느/느리 deferred, stale "ㄴ" arrives)
    const staleMid = mountCompositionEditor("");
    act(() => { staleMid.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    staleMid.el.textContent = "ㄴ";
    act(() => { staleMid.el.dispatchEvent(new Event("input", { bubbles: true })); });
    staleMid.el.textContent = "느";
    act(() => { staleMid.el.dispatchEvent(new Event("input", { bubbles: true })); });
    staleMid.el.textContent = "느리";
    act(() => { staleMid.el.dispatchEvent(new Event("input", { bubbles: true })); });
    staleMid.render("ㄴ");
    expect(staleMid.el.textContent).toBe("느리");
    act(() => { staleMid.el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "리" })); });
    expect(staleMid.el.textContent).toBe("느리");
    expect(staleMid.getLatest()).toBe("느리");

    // 4. Stale echo when value had not yet caught up to emittedRef at compositionstart
    const uncaught = mountCompositionEditor("");
    act(() => { uncaught.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    uncaught.el.textContent = "느";
    act(() => { uncaught.el.dispatchEvent(new Event("input", { bubbles: true })); });
    act(() => { uncaught.el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "느" })); });
    // Second composition starts while props.value is still "" (behind emittedRef "느")
    act(() => { uncaught.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    uncaught.el.textContent = "느리";
    act(() => { uncaught.el.dispatchEvent(new Event("input", { bubbles: true })); });
    uncaught.render("느");
    expect(uncaught.el.textContent).toBe("느리");
    act(() => { uncaught.el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "리" })); });
    expect(uncaught.el.textContent).toBe("느리");
    expect(uncaught.getLatest()).toBe("느리");

    // 5. External update (e.g. clipboard quote) deferred during composition, not clobbered by a later stale echo, replayed on compositionend
    const quoted = mountCompositionEditor("");
    act(() => { quoted.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    quoted.el.textContent = "느";
    act(() => { quoted.el.dispatchEvent(new Event("input", { bubbles: true })); });
    quoted.el.textContent = "느리";
    act(() => { quoted.el.dispatchEvent(new Event("input", { bubbles: true })); });
    const quotedCount = quoted.emitted.length;
    quoted.render("느리\n> ");
    quoted.render("느");
    expect(quoted.el.textContent).toBe("느리");
    act(() => { quoted.el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "리" })); });
    expect(quoted.el.textContent).toBe("느리\n> ");
    expect(quoted.emitted.length).toBe(quotedCount);

    // 6. Blur without compositionend clears composingRef (deferredChangeRef=false) so later external values apply
    const blurClear = mountCompositionEditor("");
    act(() => { blurClear.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    blurClear.el.textContent = "ㄴ";
    act(() => { blurClear.el.dispatchEvent(new Event("input", { bubbles: true })); });
    act(() => { blurClear.el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(blurClear.getLatest()).toBe("ㄴ");
    blurClear.render("외부갱신");
    expect(blurClear.el.textContent).toBe("외부갱신");

    // 7. Blur without compositionend replays queued external update without overwriting it
    const blurReplay = mountCompositionEditor("느");
    act(() => { blurReplay.el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    blurReplay.el.textContent = "느리";
    act(() => { blurReplay.el.dispatchEvent(new Event("input", { bubbles: true })); });
    const blurCount = blurReplay.emitted.length;
    blurReplay.render("느리\n> ");
    expect(blurReplay.el.textContent).toBe("느리");
    act(() => { blurReplay.el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(blurReplay.el.textContent).toBe("느리\n> ");
    expect(blurReplay.emitted.length).toBe(blurCount);
  });

  it("flushes deferred composition text on send and draft read without resurrecting cleared text on late compositionend", async () => {
    const sent: string[] = [];
    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Home",
      status: "open",
      access: "full",
      onRequest: async () => new Response(JSON.stringify({}), { status: 200 }),
    });
    const storage = createScreenStorage({ backend: null });
    const store = createServerStore({ connection: conn, screenStorage: storage });
    cleanups.push(bindScreenStorageForTest(storage));
    cleanups.push(bindActiveServerForTest(store));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    act(() => {
      root.render(createElement(CommodoreComposer, {
        t: getCommodoreT("ko"),
        theaterId: "ime-send-theater",
        active: true,
        onFail: () => undefined,
        onClear: () => undefined,
        sender: async ({ text }) => { sent.push(text); },
      }));
    });
    const field = host.querySelector<HTMLDivElement>(".objectives-commodore-composer-input")!;
    const sendBtn = host.querySelector<HTMLButtonElement>(".fc-composer-send")!;
    field.focus();

    // Compose multi-syllable Korean word without pressing Space (Samsung Keyboard pattern)
    act(() => { field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    field.textContent = "ㅍ";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    field.textContent = "필요없을듯";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });

    // Draft readers like MobileRegister flush the deferred composing word before reading
    expect(readFlushedCommodoreComposerText("ime-send-theater", store)).toBe("필요없을듯");

    // Continue composing further without Space, then press Send while preventing blur (ComposerSendButton behavior)
    field.textContent = "필요없을듯함";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => {
      sendBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      sendBtn.click();
    });
    expect(sent).toEqual(["필요없을듯함"]);
    expect(field.textContent).toBe("");

    // A late compositionend after send must not resurrect the sent text
    act(() => { field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "필요없을듯함" })); });
    expect(field.textContent).toBe("");

    // Immediately typing a follow-up composing word sends cleanly on its own
    act(() => { field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    field.textContent = "ㅂ";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    field.textContent = "반가워";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { sendBtn.click(); });
    expect(sent).toEqual(["필요없을듯함", "반가워"]);
    expect(field.textContent).toBe("");
  });

  it("defers Enter send only on touch-first mobile layout while keeping desktop, external-pointer mobile, and open @ deck Enter intact", async () => {
    const sent: string[] = [];
    const originalMatchMedia = window.matchMedia;
    let coarse = true;
    window.matchMedia = ((query: string) => ({
      matches: query === "(pointer: coarse)" ? coarse : false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    cleanups.push(() => { window.matchMedia = originalMatchMedia; });

    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Home",
      status: "open",
      access: "full",
      onRequest: async () => new Response(JSON.stringify({}), { status: 200 }),
    });
    const storage = createScreenStorage({ backend: null });
    const store = createServerStore({ connection: conn, screenStorage: storage });
    cleanups.push(bindScreenStorageForTest(storage));
    cleanups.push(bindActiveServerForTest(store));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });

    const unbindCompact = bindViewModeLayoutPolicy("compact");
    cleanups.push(unbindCompact);
    act(() => {
      root.render(createElement(CommodoreComposer, {
        t: getCommodoreT("ko"),
        theaterId: "enter-policy-theater",
        active: true,
        onFail: () => undefined,
        onClear: () => undefined,
        sender: async ({ text }) => { sent.push(text); },
      }));
    });
    const field = host.querySelector<HTMLDivElement>(".objectives-commodore-composer-input")!;
    field.focus();
    field.textContent = "첫줄";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });

    // Mobile + coarse pointer: Enter does NOT submit (leaves newline handling to editor)
    let mobileEnter!: KeyboardEvent;
    await act(async () => {
      mobileEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      field.dispatchEvent(mobileEnter);
    });
    expect(mobileEnter.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);

    // Mobile + fine pointer (external keyboard/mouse): Enter submits (0.31.0 parity)
    coarse = false;
    await act(async () => {
      const fineEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      field.dispatchEvent(fineEnter);
    });
    expect(sent).toEqual(["첫줄"]);

    // Desktop wide layout even with coarse pointer: Enter submits; Shift+Enter inserts newline without sending
    coarse = true;
    const unbindWide = bindViewModeLayoutPolicy("wide");
    cleanups.push(unbindWide);
    field.textContent = "둘째";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual(["첫줄"]);
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual(["첫줄", "둘째"]);

    // Verify RichInlineEditor flush/finishComposition contract directly with ref
    const ref: { current: RichInlineEditorHandle | null } = { current: null };
    const emitted: string[] = [];
    const edHost = document.createElement("div");
    document.body.append(edHost);
    const edRoot = createRoot(edHost);
    cleanups.push(() => {
      act(() => { edRoot.unmount(); });
      edHost.remove();
    });
    act(() => {
      edRoot.render(createElement(RichInlineEditor, {
        ref,
        ariaLabel: "direct",
        value: [],
        placeholder: "",
        className: "",
        onChange: (nodes) => { emitted.push(nodesToPlainText(nodes)); },
      }));
    });
    const edEl = ref.current!.getElement()!;
    edEl.focus();
    act(() => { edEl.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    edEl.textContent = "ㄱ";
    act(() => { edEl.dispatchEvent(new Event("input", { bubbles: true })); });
    edEl.textContent = "가나다";
    act(() => { edEl.dispatchEvent(new Event("input", { bubbles: true })); });
    // Still deferred during typing (#3320 perf preserved)
    expect(emitted).toEqual(["ㄱ"]);
    act(() => { ref.current!.flush(); });
    expect(emitted).toEqual(["ㄱ", "가나다"]);
    act(() => { ref.current!.finishComposition([]); });
    expect(edEl.textContent).toBe("");
  });

  it("keeps composing text visible in GroupComposer when submitBoard ends failed or held and clears on done", async () => {
    const commodoreId = "c-board-submit";
    const objId = "obj-board-submit";
    const run = vi.fn<NonNullable<GroupConversationActions["board"]>["run"]>()
      .mockResolvedValueOnce({ outcome: "failed" })
      .mockResolvedValueOnce({ outcome: "held" })
      .mockResolvedValueOnce({ outcome: "done" });
    const snapshot: GroupTimelineSnapshot = {
      rootObjectiveId: objId,
      entries: [],
      participants: [
        { speaker: { kind: "commander", name: "Commander", objectiveId: objId }, activity: "idle" },
      ],
      working: [],
      decision: null,
      holds: [],
      preview: null,
      loading: false,
      truncated: false,
      unavailableObjectiveIds: [],
    };
    const host = mount(
      createElement(GroupComposer, {
        rootObjectiveId: objId,
        snapshot,
        actions: {
          commodoreId,
          send: async () => ({ targets: [] }),
          stopAll: async () => ({ targets: [] }),
          board: {
            suggestions: [{
              id: "steer",
              label: "지시",
              glyph: "steer",
              context: {
                required: true,
                maxLength: 500,
                placeholder: "지시 입력",
              },
            }],
            run,
          },
        },
        language: "ko",
        onStopOne: async () => undefined,
      }),
    );

    // Seat the board action chip
    const chip = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((btn) => btn.textContent?.includes("지시"))!;
    act(() => { chip.click(); });
    const field = host.querySelector<HTMLDivElement>(".group-composer-input")!;
    field.focus();

    // 1. Single composing jamo (no deferred change) + failed -> text must stay visible in DOM and store
    act(() => { field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    field.textContent = "ㄱ";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".fc-composer-send")!.click();
      await Promise.resolve();
    });
    expect(run).toHaveBeenNthCalledWith(1, "steer", "ㄱ");
    expect(field.textContent).toBe("ㄱ");
    expect(getGroupComposerDraft(objId).read().text).toBe("ㄱ");

    // 2. Deferred composing word + held -> full composing word sent and preserved in DOM
    act(() => { field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    field.textContent = "가나다";
    act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".fc-composer-send")!.click();
      await Promise.resolve();
    });
    expect(run).toHaveBeenNthCalledWith(2, "steer", "가나다");
    expect(field.textContent).toBe("가나다");
    expect(getGroupComposerDraft(objId).read().text).toBe("가나다");

    // 3. Done -> settle clears both draft store and DOM
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".fc-composer-send")!.click();
      await Promise.resolve();
    });
    expect(run).toHaveBeenNthCalledWith(3, "steer", "가나다");
    expect(getGroupComposerDraft(objId).read().text).toBe("");
    expect(field.textContent).toBe("");
  });
});
