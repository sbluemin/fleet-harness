// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerComposerDraft, sendComposerText, type ComposerDraftHandle } from "./commodore-composer-bridge.js";
import { bindScreenStorageForTest, createFakeScreenSlots } from "../../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../../../core/client/src/runtime/screen-storage.js";
import { bindViewModeLayoutPolicy } from "../../../core/client/src/integration/view-mode-store.js";

const extendObjective = vi.hoisted(() => vi.fn<(objectiveId: string, language: "en" | "ko", context: string) => Promise<void>>());
const clearCommodore = vi.hoisted(() => vi.fn<(theaterId: string) => Promise<void>>());
vi.mock("./board.js", async () => ({
  ...(await vi.importActual<typeof import("./board.js")>("./board.js")),
  extendObjective,
}));
vi.mock("./commodore-state.js", async () => ({
  ...(await vi.importActual<typeof import("./commodore-state.js")>("./commodore-state.js")),
  clearCommodore,
}));

const { ExtendAction } = await import("./commodore-person-inbox.js");
const { CommodoreClearButton, CommodoreComposer, disposeCommodoreDraft, fillCommodoreComposerDraft } = await import("./commodore-inbox-section.js");
const { CommodoreChatWidthButton } = await import("./commodore-chat-width.js");
const { getT: getCommodoreT } = await import("./i18n/index.js");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 입력창이 맡긴 손잡이의 시험 대역 — 글과 표식을 들고, 예약(`sending`)과 비우기·초점 호출을 센다. */
function draftOf(text: string, extra: { readonly sending?: boolean } = {}) {
  const state = { text, revision: 3, sending: extra.sending ?? false };
  const handle: ComposerDraftHandle = {
    read: () => ({ ...state }),
    clear: vi.fn((revision: number) => { if (revision === state.revision) state.text = ""; }),
    focus: vi.fn(),
    reserve: vi.fn((on: boolean) => { state.sending = on; }),
  };
  return { state, handle };
}

// 입력창의 글을 가져가는 길의 독립한 방어들 — 한마디가 비면 보내지 않고, 보내는 동안 일반 전송과 겹치지 않으며, 실패하거나 이어 쓴 글은 지킨다.
describe("sendComposerText", () => {
  const unregister: (() => void)[] = [];
  const register = (theaterId: string, handle: ComposerDraftHandle) => { unregister.push(registerComposerDraft(theaterId, handle)); };
  afterEach(() => { for (const off of unregister.splice(0)) off(); });

  it("only moves focus to the box when it is empty", async () => {
    const { handle } = draftOf("  \n ");
    register("c1", handle);
    const send = vi.fn(async () => undefined);
    await expect(sendComposerText("c1", send)).resolves.toBe("empty");
    expect(send).not.toHaveBeenCalled();
    expect(handle.focus).toHaveBeenCalledTimes(1);
  });

  it("reserves the shared box while sending and releases it on success and on failure", async () => {
    const { state, handle } = draftOf("carry on");
    register("c1", handle);
    await sendComposerText("c1", async () => { expect(state.sending).toBe(true); });
    expect(state.sending).toBe(false);
    state.text = "carry on";
    await expect(sendComposerText("c1", async () => { throw new Error("not_in_review"); })).rejects.toThrow("not_in_review");
    expect(state.sending).toBe(false);
    // 실패한 글은 그대로 남는다.
    expect(state.text).toBe("carry on");
  });

  it("does not send over a message that is already sending", async () => {
    const { handle } = draftOf("typed", { sending: true });
    register("c1", handle);
    const send = vi.fn(async () => undefined);
    await expect(sendComposerText("c1", send)).resolves.toBe("busy");
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves text typed during the send in place", async () => {
    const { state, handle } = draftOf("first");
    register("c1", handle);
    await sendComposerText("c1", async () => { state.revision += 1; state.text = "first and more"; });
    expect(state.text).toBe("first and more");
  });
});

// 결정 한 줄의 단추는 검토 항목에서만 서고, 입력창의 글로 그 목표를 넓힌 뒤 입력창을 비운다.
describe("ExtendAction", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const off: (() => void)[] = [];
  beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); extendObjective.mockReset(); extendObjective.mockResolvedValue(undefined); });
  afterEach(() => { act(() => root.unmount()); for (const stop of off.splice(0)) stop(); host.remove(); });

  const mount = (kind: "criteria" | "review" | "followup" | "ask") => {
    act(() => root.render(createElement(ExtendAction, { item: { kind, objectiveId: "o1" }, theaterId: "c1", language: "ko", onFailed: vi.fn() })));
    return host.querySelector<HTMLButtonElement>("button");
  };

  it("stands only on a handed review", () => {
    // 좁은 폭에서 글자가 숨어도 이름은 남는다.
    expect(mount("review")?.getAttribute("aria-label")).toBe("범위 넓히기");
    for (const kind of ["criteria", "followup", "ask"] as const) expect(mount(kind)).toBeNull();
  });

  it("extends the objective with the composer text, then empties the box", async () => {
    const { state, handle } = draftOf("Expand with this design");
    off.push(registerComposerDraft("c1", handle));
    const button = mount("review")!;
    await act(async () => { button.click(); });
    expect(extendObjective).toHaveBeenCalledExactlyOnceWith("o1", "ko", "Expand with this design");
    expect(state.text).toBe("");
  });
});

// draftKey를 준 보조 입력창(카드 모달·보드 입력창)은 초안·메뉴 ID를 분리하고 전역 registerComposerDraft를 덮어쓰지 않는다.
describe("CommodoreComposer draftKey isolation", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let unbindStorage: (() => void) | null = null;
  beforeEach(() => {
    const { slots } = createFakeScreenSlots({ storageInitial: { "fleet-console.locale": "ko" } });
    const storage = createScreenStorage({ backend: slots.shell.storage });
    const unbind = bindScreenStorageForTest(storage);
    unbindStorage = () => { unbind(); storage.dispose(); };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    disposeCommodoreDraft("comm-dk-1");
    disposeCommodoreDraft("card:obj-1");
    host.remove();
    unbindStorage?.();
    unbindStorage = null;
  });

  it("isolates draft storage and menuId without overwriting the theaterId composer bridge", async () => {
    const t = getCommodoreT("ko");
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(CommodoreComposer, {
            t,
            theaterId: "comm-dk-1",
            active: true,
            onFail: vi.fn(),
            onClear: vi.fn(),
            sender: vi.fn(async () => undefined),
          }),
          createElement(CommodoreComposer, {
            t,
            theaterId: "comm-dk-1",
            draftKey: "card:obj-1",
            active: true,
            onFail: vi.fn(),
            onClear: vi.fn(),
            sender: vi.fn(async () => undefined),
          }),
        ),
      );
    });

    act(() => {
      fillCommodoreComposerDraft("comm-dk-1", "1:1 대화 초안");
      fillCommodoreComposerDraft("card:obj-1", "카드 모달 초안");
    });

    const inputs = host.querySelectorAll<HTMLElement>(".objectives-commodore-composer-input");
    expect(inputs).toHaveLength(2);
    expect(inputs[0]?.textContent).toBe("1:1 대화 초안");
    expect(inputs[1]?.textContent).toBe("카드 모달 초안");

    // 전역 브리지는 draftKey 없는 기본 입력창만 가리키며, 보조 입력창의 초안은 건드리지 않는다.
    const sendBridge = vi.fn(async () => undefined);
    let outcome: "sent" | "empty" | "busy" | undefined;
    await act(async () => {
      outcome = await sendComposerText("comm-dk-1", sendBridge);
    });
    expect(outcome).toBe("sent");
    expect(sendBridge).toHaveBeenCalledExactlyOnceWith("1:1 대화 초안");
    expect(inputs[0]?.textContent).toBe("");
    expect(inputs[1]?.textContent).toBe("카드 모달 초안");

    // '+' 메뉴 ID도 각자 분리된다.
    const plusButtons = host.querySelectorAll<HTMLButtonElement>(".fc-composer-plus");
    act(() => { plusButtons[0]!.click(); });
    act(() => { plusButtons[1]!.click(); });
    const menus = host.querySelectorAll<HTMLElement>(".objectives-commodore-composer-menu");
    expect(menus).toHaveLength(2);
    expect(menus[0]?.id).toBe("commodore-composer-menu-comm-dk-1");
    expect(menus[1]?.id).toBe("commodore-composer-menu-card:obj-1");
    // trailingActions를 넘기지 않은 컴포저(컴패니언·모바일·인박스·카드 모달)에는 비우기/폭 단추가 붙지 않는다.
    expect(host.querySelector(".objectives-commodore-composer-actions")).toBeNull();
  });

  it("places opted-in clear and chat-width controls before send and requires two-step confirmation before clearing", async () => {
    clearCommodore.mockReset();
    clearCommodore.mockResolvedValue(undefined);
    const t = getCommodoreT("ko");
    const onClear = vi.fn();
    const onFail = vi.fn();
    act(() => {
      root.render(
        createElement(CommodoreComposer, {
          t,
          theaterId: "comm-dk-1",
          active: true,
          onFail,
          onClear,
          sender: vi.fn(async () => undefined),
          trailingActions: createElement(
            "span",
            { style: { display: "contents" } },
            createElement(CommodoreClearButton, { t, theaterId: "comm-dk-1", variant: "composer", onFail, onClear }),
            createElement(CommodoreChatWidthButton, { t, variant: "composer" }),
          ),
        }),
      );
    });

    const capsule = host.querySelector<HTMLElement>(".fc-composer-capsule")!;
    const buttons = [...capsule.querySelectorAll<HTMLButtonElement>("button")];
    const clearBtn = capsule.querySelector<HTMLButtonElement>(".objectives-commodore-clear-composer")!;
    const widthBtn = capsule.querySelector<HTMLButtonElement>(".commodore-chat-width")!;
    const sendBtn = capsule.querySelector<HTMLButtonElement>(".fc-composer-send")!;
    expect(buttons.indexOf(clearBtn)).toBeLessThan(buttons.indexOf(widthBtn));
    expect(buttons.indexOf(widthBtn)).toBeLessThan(buttons.indexOf(sendBtn));

    // 1단계 클릭은 is-armed 확인 문구만 세우고 파괴 호출을 막는다.
    await act(async () => { clearBtn.click(); });
    expect(clearBtn.classList.contains("is-armed")).toBe(true);
    expect(clearBtn.querySelector('[role="status"]')?.textContent).toBe(t("commodore.clear.confirm"));
    expect(clearCommodore).not.toHaveBeenCalled();

    // 2단계 클릭에서 비로소 clearCommodore를 호출한다.
    await act(async () => { clearBtn.click(); });
    expect(clearCommodore).toHaveBeenCalledExactlyOnceWith("comm-dk-1");
    expect(clearBtn.classList.contains("is-armed")).toBe(false);
  });

  it("locks editing during delayed desktop send while keeping mobile Taskforce editable for consecutive sends", async () => {
    const t = getCommodoreT("ko");

    // 1) 데스크톱(wide): 지연 응답 중 contentEditable 잠금 + 중복 전송 차단 + 응답 후 복구
    const releaseWide = bindViewModeLayoutPolicy("wide");
    try {
      let resolveFirst: (() => void) | null = null;
      const desktopSender = vi.fn(() => new Promise<{ entryId: string }>((resolve) => {
        resolveFirst = () => resolve({ entryId: "entry-dk-1" });
      }));
      act(() => {
        root.render(
          createElement(CommodoreComposer, {
            t,
            theaterId: "tf-lock-desk",
            surface: "taskforce",
            active: true,
            onFail: vi.fn(),
            onClear: vi.fn(),
            sender: desktopSender,
          }),
        );
      });
      act(() => { fillCommodoreComposerDraft("tf-lock-desk", "데스크톱 지연 전송"); });
      const input = host.querySelector<HTMLElement>(".objectives-commodore-composer-input")!;
      const sendBtn = host.querySelector<HTMLButtonElement>(".fc-composer-send")!;
      expect(input.getAttribute("contenteditable")).toBe("true");

      act(() => { sendBtn.click(); });
      expect(desktopSender).toHaveBeenCalledTimes(1);
      expect(input.getAttribute("contenteditable")).toBe("false");
      expect(sendBtn.disabled).toBe(true);
      // 지연 중 Enter·클릭 재시도는 중복 호출되지 않는다.
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        sendBtn.click();
      });
      expect(desktopSender).toHaveBeenCalledTimes(1);

      await act(async () => { resolveFirst?.(); await Promise.resolve(); });
      expect(input.getAttribute("contenteditable")).toBe("true");
      expect(input.textContent).toBe("");
    } finally {
      disposeCommodoreDraft("tf-lock-desk");
      releaseWide();
    }

    // 2) 모바일 태스크포스(compact, phone prop 없음): 지연 응답 중 contentEditable 유지(IME 보존) + 중복 차단 + 편집 유지 후 연속 전송
    const releaseCompact = bindViewModeLayoutPolicy("compact");
    try {
      const resolvers: Array<() => void> = [];
      const mobileSender = vi.fn(({ text }: { readonly text: string }) => new Promise<{ entryId: string }>((resolve) => {
        resolvers.push(() => resolve({ entryId: `entry-mob-${resolvers.length}` }));
        void text;
      }));
      act(() => {
        root.render(
          createElement(CommodoreComposer, {
            t,
            theaterId: "tf-lock-mob",
            surface: "taskforce",
            active: true,
            onFail: vi.fn(),
            onClear: vi.fn(),
            sender: mobileSender,
          }),
        );
      });
      act(() => { fillCommodoreComposerDraft("tf-lock-mob", "모바일 1차 전송"); });
      const input = host.querySelector<HTMLElement>(".objectives-commodore-composer-input")!;
      const sendBtn = host.querySelector<HTMLButtonElement>(".fc-composer-send")!;

      act(() => { sendBtn.click(); });
      expect(mobileSender).toHaveBeenCalledTimes(1);
      expect(input.getAttribute("contenteditable")).toBe("true");
      expect(sendBtn.disabled).toBe(true);

      // 전송 중 한글 IME 조합으로 다음 초안을 입력해도(compositionend 전 응답 완료 포함)
      // 첫 조합 입력에서 revision이 갱신되어 1차 응답 완료 시 새 조합 문자가 지워지지 않는다.
      act(() => {
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        input.textContent = "모바일 2차 연";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.textContent = "모바일 2차 연속";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(mobileSender).toHaveBeenCalledTimes(1);

      await act(async () => { resolvers.shift()?.(); await Promise.resolve(); });
      expect(input.textContent).toBe("모바일 2차 연속");
      act(() => {
        input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      });
      expect(input.textContent).toBe("모바일 2차 연속");
      expect(sendBtn.disabled).toBe(false);

      act(() => { sendBtn.click(); });
      expect(mobileSender).toHaveBeenCalledTimes(2);
      expect(mobileSender.mock.calls[1]?.[0]).toMatchObject({ text: "모바일 2차 연속" });
      await act(async () => { resolvers.shift()?.(); await Promise.resolve(); });
      expect(input.textContent).toBe("");
    } finally {
      disposeCommodoreDraft("tf-lock-mob");
      releaseCompact();
    }
  });
});
