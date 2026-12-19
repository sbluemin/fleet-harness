// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindScreenStorageForTest, createFakeScreenSlots } from "../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../../core/client/src/runtime/screen-storage.js";
import { CommodoreComposer } from "../../features/commodore/client/commodore-inbox-section.js";
import { getT as getCommodoreT } from "../../features/commodore/client/i18n/index.js";
import { GroupComposer } from "../../features/execution/client/agent/chat/group/group-composer.js";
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
    cleanups.push(() => {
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
});
