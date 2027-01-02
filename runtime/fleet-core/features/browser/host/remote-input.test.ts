import { describe, expect, it, vi } from "vitest";

import type { CdpClient } from "./cdp.js";
import { describeDomKey, isImeKeyEvent, macEditCommand, modifierBits, toCdpKeyParams } from "./keys.js";
import {
  applyRemoteInputBatch,
  applySelectChoice,
  createRemoteSelectRegistry,
  probeSelectTarget,
  remoteImeCommand,
  remoteKeyCommand,
  remoteMouseCommand,
  RemoteInputError,
} from "./remote-input.js";

function fakeClient(responses: Record<string, (params: Record<string, unknown>) => Record<string, unknown>> = {}): { client: CdpClient; calls: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> } {
  const calls: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> = [];
  const client: CdpClient = {
    send: (async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      calls.push({ method, params, sessionId });
      const respond = responses[method];
      return (respond ? respond(params) : {}) as Record<string, unknown>;
    }) as CdpClient["send"],
    on: () => () => undefined,
    closed: new Promise<void>(() => undefined),
    close: async () => undefined,
  };
  return { client, calls };
}

describe("remote keys", () => {
  it("maps hangul mode keys and modifiers", () => {
    expect(describeDomKey("HangulMode", "Lang1", { alt: false, ctrl: false, meta: false, shift: false })).toMatchObject({ key: "HangulMode", code: "Lang1", keyCode: 21 });
    expect(describeDomKey("HanjaMode", "Lang2", { alt: false, ctrl: false, meta: false, shift: false })).toMatchObject({ key: "HanjaMode", keyCode: 25 });
    expect(modifierBits({ alt: true, ctrl: true, meta: true, shift: true })).toBe(15);
    expect(macEditCommand("a", { alt: false, ctrl: false, meta: true, shift: false })).toBe("selectAll");
    expect(macEditCommand("z", { alt: false, ctrl: false, meta: true, shift: true })).toBe("redo");
    expect(macEditCommand("a", { alt: false, ctrl: true, meta: false, shift: false })).toBeUndefined();
  });

  it("treats IME keys as IME-path only", () => {
    expect(isImeKeyEvent({ keyCode: 229 })).toBe(true);
    expect(isImeKeyEvent({ isComposing: true, keyCode: 65, key: "a" })).toBe(true);
    expect(isImeKeyEvent({ key: "Process" })).toBe(true);
    expect(isImeKeyEvent({ keyCode: 65, key: "a" })).toBe(false);
    expect(toCdpKeyParams(describeDomKey("a", "KeyA", { alt: false, ctrl: false, meta: false, shift: false }), { alt: false, ctrl: false, meta: false, shift: false })).toMatchObject({ text: "a", unmodifiedText: "a" });
  });
});

const NO_MODIFIERS = { alt: false, ctrl: false, meta: false, shift: false };

describe("remote mouse commands", () => {
  it("rounds coordinates and tracks press state like the agent path", () => {
    const moved = remoteMouseCommand({ kind: "mouse", type: "move", x: 10.6, y: 20.4, modifiers: { ...NO_MODIFIERS, shift: true } }, null);
    expect(moved.pointer).toBeNull();
    expect(moved.command).toMatchObject({ method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 11, y: 20, modifiers: 8, button: "none" } });
    const pressed = remoteMouseCommand({ kind: "mouse", type: "down", x: 11, y: 20, button: "right", modifiers: NO_MODIFIERS }, moved.pointer);
    expect(pressed.pointer).toEqual({ button: "right", buttons: 2 });
    expect(pressed.command).toMatchObject({ method: "Input.dispatchMouseEvent", params: { type: "mousePressed", button: "right", buttons: 2 } });
    // 누른 채 움직이면 Chromium 이 button/buttons 로 드래그를 잇는다.
    expect(remoteMouseCommand({ kind: "mouse", type: "move", x: 12, y: 21, modifiers: NO_MODIFIERS }, pressed.pointer).command.params)
      .toMatchObject({ type: "mouseMoved", button: "right", buttons: 2 });
    const released = remoteMouseCommand({ kind: "mouse", type: "up", x: 12, y: 21, button: "right", modifiers: NO_MODIFIERS }, pressed.pointer);
    expect(released.pointer).toBeNull();
    expect(released.command).toMatchObject({ method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", button: "right" } });
    expect(remoteMouseCommand({ kind: "mouse", type: "wheel", x: 12, y: 21, deltaX: 3, deltaY: -120, modifiers: NO_MODIFIERS }, null).command)
      .toMatchObject({ method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", deltaX: 3, deltaY: -120 } });
  });
});

describe("remote key and IME commands", () => {
  it("sends keyDown for keyDown and keyUp for keyUp without duplicating keystrokes", () => {
    const key = { kind: "key", key: "a", code: "KeyA", keyCode: 65, modifiers: NO_MODIFIERS } as const;
    expect(remoteKeyCommand({ ...key, type: "keyDown" })).toMatchObject({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", text: "a", unmodifiedText: "a" } });
    const up = remoteKeyCommand({ ...key, type: "keyUp" });
    expect(up).toMatchObject({ method: "Input.dispatchKeyEvent", params: { type: "keyUp" } });
    expect((up as { params: Record<string, unknown> }).params).not.toHaveProperty("text");
  });

  it("defers IME composing keys to the IME path", () => {
    expect(remoteKeyCommand({ kind: "key", type: "keyDown", key: "Process", code: "", keyCode: 229, modifiers: NO_MODIFIERS })).toBe("ime-deferred");
  });

  it("drives composition, commit, and cancel without duplication", () => {
    expect(remoteImeCommand({ kind: "ime", type: "composition", text: "한글" })).toEqual({ method: "Input.imeSetComposition", params: { text: "한글", selectionStart: 2, selectionEnd: 2 } });
    expect(remoteImeCommand({ kind: "ime", type: "commit", text: "한글" })).toEqual({ method: "Input.insertText", params: { text: "한글" } });
    expect(remoteImeCommand({ kind: "ime", type: "cancel" })).toMatchObject({ method: "Input.imeSetComposition", params: { text: "" } });
  });
});

describe("remote batch application", () => {
  it("rejects invalid batches before touching the page", async () => {
    const { client, calls } = fakeClient();
    const hooks = { assertControl: vi.fn(), notePointer: vi.fn() };
    await expect(applyRemoteInputBatch(client, "sess", { tabId: "t", events: [] }, null, hooks)).rejects.toBeInstanceOf(RemoteInputError);
    expect(calls).toHaveLength(0);
    // 검증 실패는 페이지에 닿기 전 — 제어권 판정보다 먼저 걸러진다.
    expect(hooks.assertControl).not.toHaveBeenCalled();
  });

  it("sends a batch's commands in one dispatch so an input batch costs one round trip", async () => {
    const { client, calls } = fakeClient();
    const batches: Array<readonly { method: string; params: Record<string, unknown> }[]> = [];
    const hooks = {
      assertControl: vi.fn(),
      notePointer: vi.fn(),
      dispatch: vi.fn(async (commands: readonly { method: string; params: Record<string, unknown> }[]) => { batches.push(commands); }),
    };
    const { result } = await applyRemoteInputBatch(client, "sess", {
      tabId: "t",
      events: [
        { kind: "mouse", type: "move", x: 1, y: 2, modifiers: { alt: false, ctrl: false, meta: false, shift: false } },
        { kind: "mouse", type: "down", x: 1, y: 2, button: "left", modifiers: { alt: false, ctrl: false, meta: false, shift: false } },
        { kind: "key", type: "keyDown", key: "a", code: "KeyA", modifiers: { alt: false, ctrl: false, meta: false, shift: false } },
      ],
    }, null, hooks);
    expect(calls).toHaveLength(0);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.map((command) => `${command.method}:${(command.params as { type?: string }).type ?? ""}`)).toEqual([
      "Input.dispatchMouseEvent:mouseMoved",
      "Input.dispatchMouseEvent:mousePressed",
      "Input.dispatchKeyEvent:keyDown",
    ]);
    expect(result).toMatchObject({ dispatched: 3, imeDeferred: 0 });
  });

  it("keeps event order and skips the click when a select popup opens", async () => {
    const { client, calls } = fakeClient();
    const hooks = {
      assertControl: vi.fn(),
      notePointer: vi.fn(),
      interceptSelect: vi.fn(async () => ({ id: "sel-t-1", tabId: "t", rect: { x: 1, y: 2, width: 3, height: 4 }, multiple: false, options: [] })),
    };
    const { pointer, result } = await applyRemoteInputBatch(client, "sess", {
      tabId: "t",
      seq: 7,
      events: [
        { kind: "mouse", type: "move", x: 1, y: 2, modifiers: { alt: false, ctrl: false, meta: false, shift: false } },
        { kind: "mouse", type: "down", x: 1, y: 2, button: "left", modifiers: { alt: false, ctrl: false, meta: false, shift: false } },
        { kind: "key", type: "keyDown", key: "Enter", code: "Enter", modifiers: { alt: false, ctrl: false, meta: false, shift: false } },
        { kind: "key", type: "keyUp", key: "Enter", code: "Enter", modifiers: { alt: false, ctrl: false, meta: false, shift: false } },
        { kind: "ime", type: "commit", text: "한" },
      ],
    }, null, hooks);
    expect(pointer).toBeNull();
    expect(result.select?.id).toBe("sel-t-1");
    // down 은 팝업으로 바뀌어 보내지 않고, 나머지는 순서대로 닿는다.
    expect(calls.map((call) => `${call.method}:${(call.params as { type?: string }).type ?? ""}`)).toEqual([
      "Input.dispatchMouseEvent:mouseMoved",
      "Input.dispatchKeyEvent:keyDown",
      "Input.dispatchKeyEvent:keyUp",
      "Input.insertText:",
    ]);
    expect(result).toMatchObject({ dispatched: 4, imeDeferred: 0 });
  });
});

describe("remote select", () => {
  it("finds the select under the point without scrolled-page drift", async () => {
    const { client, calls } = fakeClient({
      "Runtime.evaluate": () => ({ result: { objectId: "obj-1" } }),
      "DOM.describeNode": () => ({ node: { backendNodeId: 42 } }),
      "Runtime.callFunctionOn": () => ({
        result: {
          value: {
            rect: { x: 1, y: 2, width: 30, height: 10 },
            multiple: true,
            disabled: false,
            options: [{ index: 0, label: "a", value: "a", disabled: false, selected: true }],
          },
        },
      }),
      "Runtime.releaseObject": () => ({}),
    });
    const hit = await probeSelectTarget(client, "sess", 10.7, 20.2);
    expect(hit).toMatchObject({ backendNodeId: 42, multiple: true });
    expect((calls[0]!.params as { expression: string }).expression).toContain("elementFromPoint(11, 20)");
    expect(calls.map((call) => call.method)).toEqual(["Runtime.evaluate", "DOM.describeNode", "Runtime.callFunctionOn", "Runtime.releaseObject"]);
  });

  it("applies the choice once and expires the popup", async () => {
    const now = { at: 0 };
    const registry = createRemoteSelectRegistry({ now: () => now.at, ttlMs: 100 });
    const popup = registry.open("t", "sess", {
      backendNodeId: 7,
      multiple: false,
      disabled: false,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      options: [],
    });
    const { client, calls } = fakeClient({
      "DOM.resolveNode": () => ({ object: { objectId: "obj-9" } }),
      "Runtime.callFunctionOn": (params) => {
        expect((params as { arguments: Array<{ value: unknown }> }).arguments[0]!.value).toEqual([1]);
        return { result: { value: { ok: true, selected: [1] } } };
      },
      "Runtime.releaseObject": () => ({}),
    });
    const first = await applySelectChoice(client, registry, popup.id, "t", [1], false);
    expect(first).toEqual({ applied: true, selected: [1] });
    // 같은 팝업으로 두 번 답하면 소진된다.
    const second = await applySelectChoice(client, registry, popup.id, "t", [1], false);
    expect(second).toEqual({ applied: false, reason: "select_expired" });
    expect(calls.map((call) => call.method)).toEqual(["DOM.resolveNode", "Runtime.callFunctionOn", "Runtime.releaseObject"]);

    const expired = registry.open("t", "sess", { backendNodeId: 8, multiple: false, disabled: false, rect: { x: 0, y: 0, width: 1, height: 1 }, options: [] });
    now.at = 10_000;
    const late = await applySelectChoice(client, registry, expired.id, "t", [0], false);
    expect(late).toEqual({ applied: false, reason: "select_expired" });
    expect(registry.sweep()).toBe(0);
  });
});
