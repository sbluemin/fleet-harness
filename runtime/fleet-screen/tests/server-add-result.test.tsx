// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KNOWN_SERVER_ADD_FAILURE_REASONS,
  describeServerAddResult,
} from "../core/client/src/runtime/server-add-result.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeServerManagement,
} from "../core/client/src/runtime/fake-slots.js";
import { screenEn, screenKo } from "../core/client/src/i18n/messages/screen.js";
import type { CoreMessageKey } from "../core/client/src/i18n/index.js";
import { mountScreen } from "../core/client/src/app/mount-screen.js";
import { closeAddServerModal, openAddServerModal } from "../core/client/src/runtime/server-navigation.js";
import { resetAddHostDraftForTest } from "../features/remote-access/client/add-host-dialog.js";
import { RemoteAccessSection } from "../features/remote-access/client/settings-section.js";
import type { ScreenHandle, ServerAddResult } from "../slots/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let stubAppExtra: (() => ReactNode) | null = null;

vi.mock("../core/client/src/app/app.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/app/app.js")>();
  return {
    ...actual,
    App: ({ connectionId }: { readonly connectionId?: string | null }) => (
      <div data-testid="stub-app" data-connection-id={connectionId ?? ""}>
        {stubAppExtra ? stubAppExtra() : null}
      </div>
    ),
  };
});

vi.mock("../core/client/src/integration/feature-registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/integration/feature-registry.js")>();
  return {
    ...actual,
    loadFeatureRegistry: vi.fn(async () => ({
      providers: [],
      conversationSurfaces: [],
      objectiveRecordClusters: [],
      theaterInboxSections: [],
      theWorld: { isEnabled: () => false, subscribeEnabled: () => () => undefined, isActive: () => false, subscribeActive: () => () => undefined, getContext: () => "console", subscribeContext: () => () => undefined, isLoaded: () => false, subscribeLoaded: () => () => undefined, suspend: () => undefined, unload: () => undefined, toggleShortcut: () => undefined },
      install: () => () => undefined,
    })),
  };
});

function makeTranslator(table: Readonly<Record<string, string>>) {
  return (key: CoreMessageKey, params?: Readonly<Record<string, string | number>>): string => {
    let text = table[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(`{${k}}`, String(v));
      }
    }
    return text;
  };
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("ServerAddResult reason table & ServerManagement.onExternalAdd (contract v0.45)", () => {
  let root: HTMLDivElement;
  let activeHandle: ScreenHandle | null = null;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    if (activeHandle) {
      const closing = activeHandle;
      activeHandle = null;
      act(() => { closing.unmount(); });
    }
    root.remove();
    vi.restoreAllMocks();
  });

  it("maps all 12 known codes to ko/en human sentences, formats retryAfterMs, and never leaks raw or unknown codes", () => {
    const tKo = makeTranslator(screenKo);
    const tEn = makeTranslator(screenEn);

    expect(KNOWN_SERVER_ADD_FAILURE_REASONS).toHaveLength(12);

    for (const code of KNOWN_SERVER_ADD_FAILURE_REASONS) {
      const outKo = describeServerAddResult({ ok: false, reason: code }, tKo);
      const outEn = describeServerAddResult({ ok: false, reason: code }, tEn);
      if (code === "approval_canceled") {
        expect(outKo).toEqual({ kind: "canceled" });
        expect(outEn).toEqual({ kind: "canceled" });
        continue;
      }
      const expectedKind = code === "remote_host_is_self" ? "self" : "error";
      expect(outKo.kind).toBe(expectedKind);
      expect(outEn.kind).toBe(expectedKind);
      if (outKo.kind === "error" || outKo.kind === "self") {
        expect(outKo.message.length).toBeGreaterThan(0);
        expect(outKo.message).not.toContain(code);
        expect(outKo.message).not.toBe(screenKo["screen.addError.generic"]);
      }
      if (outEn.kind === "error" || outEn.kind === "self") {
        expect(outEn.message.length).toBeGreaterThan(0);
        expect(outEn.message).not.toBe(code);
        expect(outEn.message).not.toMatch(/_/);
        expect(outEn.message).not.toBe(screenEn["screen.addError.generic"]);
      }
    }

    // retryAfterMs on too_many_attempts and busy appends rounded-up seconds
    const retry429Ko = describeServerAddResult({ ok: false, reason: "too_many_attempts", retryAfterMs: 12_200 }, tKo);
    expect(retry429Ko).toEqual({
      kind: "error",
      message: `${screenKo["screen.addError.tooManyAttempts"]} 13초 뒤 다시 시도해 주세요.`,
    });
    const retry503En = describeServerAddResult({ ok: false, reason: "busy", retryAfterMs: 500 }, tEn);
    expect(retry503En).toEqual({
      kind: "error",
      message: `${screenEn["screen.addError.busy"]} Try again in 1s.`,
    });

    // Unknown server code falls back to generic sentence and NEVER appears in the text
    const unknownCode = "server_secret_error_xyz_991";
    const unknownKo = describeServerAddResult({ ok: false, reason: unknownCode }, tKo);
    const unknownEn = describeServerAddResult({ ok: false, reason: unknownCode }, tEn);
    expect(unknownKo).toEqual({ kind: "error", message: screenKo["screen.addError.generic"] });
    expect(unknownEn).toEqual({ kind: "error", message: screenEn["screen.addError.generic"] });
    if (unknownKo.kind === "error") expect(unknownKo.message).not.toContain(unknownCode);
    if (unknownEn.kind === "error") expect(unknownEn.message).not.toContain(unknownCode);
  });

  it("delivers only the latest pre-listener external add result upon attach, selects added server, handles self/cancel, and reports duplicate failures twice", async () => {
    const bootOk = (path: string) => {
      if (path.startsWith("/api/v1/objectives/records")) {
        return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ state: { theme: "dark", language: "ko" } }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const connHome = createFakeServerConnection({ id: "srv-home", kind: "home", label: "Home", onRequest: bootOk });
    const connRemote = createFakeServerConnection({ id: "srv-remote", kind: "remote", label: "Remote", onRequest: bootOk });
    const manage = createFakeServerManagement();

    // 1) Two results finish BEFORE mountScreen attaches a listener -> ONLY the latest one is buffered & delivered!
    manage.emitExternalAdd({ ok: false, reason: "unreachable" });
    manage.emitExternalAdd({ ok: true, id: "srv-remote" });

    const bundle = createFakeScreenSlots({
      connections: [connHome, connRemote],
      home: connHome,
      manage,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi();

    // Pre-listener buffered success selected srv-remote immediately (and did NOT show earlier unreachable error).
    expect(root.querySelector('[data-testid="stub-app"]')?.getAttribute("data-connection-id")).toBe("srv-remote");
    expect(root.querySelector(".screen-add-notice")).toBeNull();

    // 2) Same failure delivered twice -> reported twice (nonce increments 1 -> 2), with retryAfterMs sentence!
    act(() => { manage.emitExternalAdd({ ok: false, reason: "too_many_attempts", retryAfterMs: 5_000 }); });
    await flushUi();
    const firstNotice = root.querySelector<HTMLElement>(".screen-add-notice");
    expect(firstNotice?.getAttribute("data-notice-nonce")).toBe("1");
    expect(firstNotice?.textContent).toContain("5초 뒤 다시 시도해 주세요.");
    expect(firstNotice?.textContent).not.toContain("too_many_attempts");

    act(() => { manage.emitExternalAdd({ ok: false, reason: "too_many_attempts", retryAfterMs: 5_000 }); });
    await flushUi();
    const secondNotice = root.querySelector<HTMLElement>(".screen-add-notice");
    expect(secondNotice?.getAttribute("data-notice-nonce")).toBe("2");

    // Dismissing notice then receiving the same failure again shows it again!
    act(() => { secondNotice?.querySelector<HTMLButtonElement>("button")?.click(); });
    await flushUi();
    expect(root.querySelector(".screen-add-notice")).toBeNull();

    act(() => { manage.emitExternalAdd({ ok: false, reason: "too_many_attempts", retryAfterMs: 5_000 }); });
    await flushUi();
    expect(root.querySelector(".screen-add-notice")?.getAttribute("data-notice-nonce")).toBe("3");

    // 3) approval_canceled -> NO failure notice (clears nothing or stays silent when dismissed)
    act(() => { root.querySelector<HTMLButtonElement>(".screen-add-notice button")?.click(); });
    await flushUi();
    act(() => { manage.emitExternalAdd({ ok: false, reason: "approval_canceled" }); });
    await flushUi();
    expect(root.querySelector(".screen-add-notice")).toBeNull();

    // 4) Unknown server code -> generic sentence, NEVER shows raw code on screen
    act(() => { manage.emitExternalAdd({ ok: false, reason: "opaque_server_code_42" }); });
    await flushUi();
    const unknownNotice = root.querySelector<HTMLElement>(".screen-add-notice");
    expect(unknownNotice?.textContent).toContain(screenKo["screen.addError.generic"]);
    expect(unknownNotice?.textContent).not.toContain("opaque_server_code_42");

    // 5) remote_host_is_self -> selects home server AND shows already-connected sentence
    act(() => { manage.emitExternalAdd({ ok: false, reason: "remote_host_is_self" }); });
    await flushUi();
    expect(root.querySelector('[data-testid="stub-app"]')?.getAttribute("data-connection-id")).toBe("srv-home");
    expect(root.querySelector(".screen-add-notice")?.textContent).toContain(screenKo["screen.addError.remoteHostIsSelf"]);
  });

  it("never displays raw reason codes or thrown exception messages in AddServerForm, and keeps input silently on approval_canceled", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let nextBehavior: (() => Promise<ServerAddResult>) = async () => ({ ok: false, reason: "approval_canceled" });

    const bundle = createFakeScreenSlots({
      connections: [],
      home: null,
      withManage: {
        onAdd: () => nextBehavior(),
      },
      layout: "compact",
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });
    window.history.replaceState(null, "", "/console/");

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi();

    const input = root.querySelector<HTMLInputElement>(".screen-server-add-input")!;
    const form = root.querySelector<HTMLFormElement>(".screen-server-add-form")!;
    const setInputValue = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // 1) approval_canceled: no alert, input preserved as typed
    act(() => { setInputValue("fleet://join/example-1"); });
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flushUi();
    expect(root.querySelector(".screen-server-error")).toBeNull();
    expect(input.value).toBe("fleet://join/example-1");

    // 2) Unknown reason code: shows generic sentence, NEVER raw code text
    nextBehavior = async () => ({ ok: false, reason: "raw_internal_join_code_77" });
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flushUi();
    const formErr = root.querySelector<HTMLElement>(".screen-server-error");
    expect(formErr?.textContent).toBe(screenEn["screen.addError.generic"]);
    expect(formErr?.textContent).not.toContain("raw_internal_join_code_77");

    // 3) Thrown exception: logs to console.error and shows generic sentence, NEVER raw err.message
    nextBehavior = async () => { throw new Error("SENSITIVE_EXCEPTION_DETAIL_DO_NOT_SHOW"); };
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flushUi();
    const catchErr = root.querySelector<HTMLElement>(".screen-server-error");
    expect(catchErr?.textContent).toBe(screenEn["screen.addError.generic"]);
    expect(catchErr?.textContent).not.toContain("SENSITIVE_EXCEPTION_DETAIL_DO_NOT_SHOW");
    expect(errSpy).toHaveBeenCalledTimes(1);
  });
});

describe("AddHostDialog path choice, link errors, reserved alert slot, and draft preservation", () => {
  let root: HTMLDivElement;
  let activeHandle: ScreenHandle | null = null;

  beforeEach(() => {
    resetAddHostDraftForTest();
    closeAddServerModal();
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    stubAppExtra = null;
    if (activeHandle) {
      const closing = activeHandle;
      activeHandle = null;
      act(() => { closing.unmount(); });
    }
    closeAddServerModal();
    resetAddHostDraftForTest();
    root.remove();
    vi.restoreAllMocks();
  });

  const bootOk = (path: string) => {
    if (path.startsWith("/api/v1/objectives/records")) {
      return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ state: { theme: "dark", language: "ko" } }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const setTextareaValue = (el: HTMLTextAreaElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("shows path choice only when openAddManaged exists, supports WSL onBack focus restore, link/back navigation, and direct link mode for re-pair", async () => {
    // 1) Without openAddManaged (macOS/web/mobile) -> opens directly in link view, title '콘솔 추가', no back button
    const connMac = createFakeServerConnection({ id: "srv-home", kind: "home", label: "Home", onRequest: bootOk });
    const macBundle = createFakeScreenSlots({
      connections: [connMac],
      home: connMac,
      withManage: true,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    act(() => { activeHandle = mountScreen(root, macBundle.slots); });
    await flushUi();
    act(() => { openAddServerModal(); });
    await flushUi();

    let card = document.body.querySelector<HTMLElement>(".add-host-card")!;
    expect(card).not.toBeNull();
    expect(card.querySelector(".add-host-choices")).toBeNull();
    expect(card.querySelector(".add-host-back")).toBeNull();
    expect(card.querySelector(".add-host-title")?.textContent).toBe("콘솔 추가");
    expect(card.querySelector(".add-host-lede")).toBeNull();
    expect(card.querySelector("textarea")).not.toBeNull();
    expect(card.querySelector(".add-host-managed-row")).toBeNull();

    // Reserved error slot is always present with role="alert" even before any error
    const emptyAlert = card.querySelector<HTMLElement>('.add-host-error[role="alert"]');
    expect(emptyAlert).not.toBeNull();
    expect(emptyAlert?.textContent).toBe("");

    act(() => { activeHandle!.unmount(); activeHandle = null; });
    closeAddServerModal();

    // 1b) Web runtime (manage === null) restores chrome.hosts.addLede on the link screen
    const connWeb = createFakeServerConnection({ id: "srv-home", kind: "home", label: "Home", onRequest: bootOk });
    const webBundle = createFakeScreenSlots({
      connections: [connWeb],
      home: connWeb,
      withManage: false,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    act(() => { activeHandle = mountScreen(root, webBundle.slots); });
    await flushUi();
    act(() => { openAddServerModal(); });
    await flushUi();

    const webCard = document.body.querySelector<HTMLElement>(".add-host-card")!;
    expect(webCard.querySelector(".add-host-lede")?.textContent).toContain("브라우저는 인증서를 대조할 수 없어서 Fleet Console 앱에서만 열려요.");

    act(() => { activeHandle!.unmount(); activeHandle = null; });
    closeAddServerModal();

    // 2) With openAddManaged (Windows Desktop) -> opens in path choice view
    const connWin = createFakeServerConnection({ id: "srv-home", kind: "home", label: "Home", onRequest: bootOk });
    const winBundle = createFakeScreenSlots({
      connections: [connWin],
      home: connWin,
      withManage: true,
      withManaged: true,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });
    const managed = winBundle.managed!;

    act(() => { activeHandle = mountScreen(root, winBundle.slots); });
    await flushUi();
    act(() => { openAddServerModal(); });
    await flushUi();

    card = document.body.querySelector<HTMLElement>(".add-host-card")!;
    expect(card.querySelector(".add-host-title")?.textContent).toBe("콘솔 추가");
    expect(card.querySelector(".add-host-lede")?.textContent).toBe("어떤 콘솔을 추가할까요?");
    const wslBtn = card.querySelector<HTMLButtonElement>('[data-choice="wsl"]')!;
    const linkBtn = card.querySelector<HTMLButtonElement>('[data-choice="link"]')!;
    expect(wslBtn).not.toBeNull();
    expect(linkBtn).not.toBeNull();

    // Link choice -> switches to link screen with back button, back returns to choice screen
    act(() => { linkBtn.click(); });
    await flushUi();
    expect(card.querySelector(".add-host-title")?.textContent).toBe("액세스 링크로 연결");
    const backBtn = card.querySelector<HTMLButtonElement>(".add-host-back")!;
    expect(backBtn).not.toBeNull();
    expect(card.querySelector("textarea")).not.toBeNull();

    act(() => { backBtn.click(); });
    await flushUi();
    expect(card.querySelector(".add-host-title")?.textContent).toBe("콘솔 추가");
    expect(card.querySelector(".add-host-choices")).not.toBeNull();

    // WSL choice -> calls openAddManaged({ onBack }) and closes dialog; calling onBack reopens in choice mode with focus on WSL row
    act(() => { card.querySelector<HTMLButtonElement>('[data-choice="wsl"]')!.click(); });
    await flushUi();
    expect(document.body.querySelector(".add-host-card")).toBeNull();
    expect(managed.openAddManagedCalls).toBe(1);
    const onBack = managed.openAddManagedOptions[0]?.onBack;
    expect(typeof onBack).toBe("function");

    act(() => { onBack!(); });
    await flushUi();
    const reopenedCard = document.body.querySelector<HTMLElement>(".add-host-card")!;
    expect(reopenedCard).not.toBeNull();
    expect(reopenedCard.querySelector(".add-host-choices")).not.toBeNull();
    expect(document.activeElement).toBe(reopenedCard.querySelector('[data-choice="wsl"]'));

    // Re-pair path (initialStep: "link") skips path choice even when openAddManaged exists
    act(() => { closeAddServerModal(); });
    await flushUi();
    act(() => { openAddServerModal({ initialStep: "link" }); });
    await flushUi();
    const repairCard = document.body.querySelector<HTMLElement>(".add-host-card")!;
    expect(repairCard.querySelector(".add-host-choices")).toBeNull();
    expect(repairCard.querySelector(".add-host-back")).toBeNull();
    expect(repairCard.querySelector("textarea")).not.toBeNull();
  });

  it("shows cause-specific polite errors (not link / truncated / unreachable) and preserves draft across close until add succeeds", async () => {
    let nextResult: ServerAddResult = { ok: false, reason: "pairing_target_invalid" };
    const manage = createFakeServerManagement({
      onAdd: () => nextResult,
    });
    const conn = createFakeServerConnection({ id: "srv-home", kind: "home", label: "Home", onRequest: bootOk });
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      manage,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi();
    act(() => { openAddServerModal(); });
    await flushUi();

    const getTextarea = () => document.body.querySelector<HTMLTextAreaElement>(".add-host-card textarea")!;
    const getAlert = () => document.body.querySelector<HTMLElement>('.add-host-error[role="alert"]')!;
    const submitEnter = () => {
      const textarea = getTextarea();
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    };

    // 1) Not an access link
    act(() => { setTextareaValue(getTextarea(), "hello"); });
    await act(async () => { submitEnter(); });
    await flushUi();
    expect(getAlert().textContent).toBe("Fleet Console 액세스 링크가 아니에요. fleet://join 으로 시작하는 링크를 붙여넣어 주세요.");

    // 2) Truncated fleet:// link
    nextResult = { ok: false, reason: "pairing_target_invalid" };
    act(() => { setTextareaValue(getTextarea(), "fleet://join?code=abc\n"); });
    expect(getTextarea().value).toBe("fleet://join?code=abc");
    await act(async () => { submitEnter(); });
    await flushUi();
    expect(getAlert().textContent).toBe("링크가 잘렸거나 일부가 빠졌어요. 받은 링크 전체를 다시 복사해 주세요.");

    // 3) Unreachable console
    nextResult = { ok: false, reason: "unreachable" };
    const longLink = "fleet://join?code=" + "a1B2c3D4".repeat(12);
    act(() => { setTextareaValue(getTextarea(), longLink); });
    await act(async () => { submitEnter(); });
    await flushUi();
    expect(getAlert().textContent).toBe("그 콘솔이 응답하지 않아요. 꺼져 있거나 다른 망에 있을 수 있어요.");

    // 4) Close via Cancel -> reopen preserves draft in memory (not storage) and clears error
    act(() => { document.body.querySelector<HTMLButtonElement>(".add-host-cancel")!.click(); });
    await flushUi();
    expect(document.body.querySelector(".add-host-card")).toBeNull();
    expect(bundle.storage.get("fleet-console.add-host-draft")).toBeNull();

    act(() => { openAddServerModal(); });
    await flushUi();
    expect(getTextarea().value).toBe(longLink);
    expect(getAlert().textContent).toBe("");

    // 5) Successful add clears draft and closes
    nextResult = { ok: true, id: "srv-added" };
    await act(async () => { submitEnter(); });
    await flushUi();
    expect(document.body.querySelector(".add-host-card")).toBeNull();

    act(() => { openAddServerModal(); });
    await flushUi();
    expect(getTextarea().value).toBe("");
  });

  it("supports WSL onBack reopening from RemoteAccessSection", async () => {
    const conn = createFakeServerConnection({ id: "srv-home", kind: "home", label: "Home", onRequest: bootOk });
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      withManage: true,
      withManaged: true,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });
    const managed = bundle.managed!;
    const remoteState: ComponentProps<typeof RemoteAccessSection>["remote"] = {
      enabled: false,
      publicEndpointEnabled: false,
      listenAddress: "",
      listenPort: { mode: "auto", value: 0 },
      advertisedHost: "",
      advertisedPort: { mode: "auto", value: 0 },
      acknowledgment: null,
    };
    stubAppExtra = () => <RemoteAccessSection remote={remoteState} saving={false} />;

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi();

    const subTabs = root.querySelectorAll<HTMLButtonElement>('[role="tab"].remote-subtab');
    expect(subTabs.length).toBeGreaterThanOrEqual(2);
    act(() => { subTabs[1]!.click(); });
    await flushUi();

    const addBtn = root.querySelector<HTMLButtonElement>('[data-remote-card="hosts"] .remote-create.is-primary')!;
    expect(addBtn).not.toBeNull();
    act(() => { addBtn.click(); });
    await flushUi();

    const wslBtn = document.body.querySelector<HTMLButtonElement>('[data-choice="wsl"]')!;
    expect(wslBtn).not.toBeNull();
    act(() => { wslBtn.click(); });
    await flushUi();

    expect(document.body.querySelector(".add-host-card")).toBeNull();
    const onBack = managed.openAddManagedOptions[0]?.onBack;
    expect(typeof onBack).toBe("function");

    act(() => { onBack!(); });
    await flushUi();
    const reopened = document.body.querySelector<HTMLElement>(".add-host-card")!;
    expect(reopened).not.toBeNull();
    expect(document.activeElement).toBe(reopened.querySelector('[data-choice="wsl"]'));
  });
});
