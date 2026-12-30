// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KNOWN_SERVER_ADD_FAILURE_REASONS,
  describeServerAddResult,
} from "../core/client/src/runtime/server-add-result.js";
import {
  createFakeScreenSlots,
  createFakeSlotValue,
  createFakeServerConnection,
  createFakeServerManagement,
} from "../core/client/src/runtime/fake-slots.js";
import { screenEn, screenKo } from "../core/client/src/i18n/messages/screen.js";
import type { CoreMessageKey } from "../core/client/src/i18n/index.js";
import { mountScreen } from "../core/client/src/app/mount-screen.js";
import { closeAddServerModal, openAddServerModal } from "../core/client/src/runtime/server-navigation.js";
import { resetAddHostDraftForTest } from "../features/remote-access/client/add-host-dialog.js";
import { RemoteAccessSection } from "../features/remote-access/client/settings-section.js";
import type { ScreenHandle, ServerAddResult, ServerSetupControls, ServerSetupJob } from "../slots/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let stubAppExtra: (() => ReactNode) | null = null;

vi.mock("../core/client/src/app/app.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/app/app.js")>();
  const { useFleetLead } = await import("../core/client/src/runtime/fleet.js");
  return {
    ...actual,
    App: () => (
      <div data-testid="stub-app" data-fleet-lead={useFleetLead()?.id ?? ""}>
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

  it("delivers only the latest pre-listener external add result upon attach, opens the added fleet, handles self/cancel, and reports duplicate failures twice", async () => {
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
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi();

    // Pre-listener buffered success opened the srv-remote fleet immediately (and did NOT show earlier unreachable error).
    expect(root.querySelector('[data-testid="stub-app"]')?.getAttribute("data-fleet-lead")).toBe("srv-remote");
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

    // 5) remote_host_is_self -> returns to the home fleet AND shows already-connected sentence
    act(() => { manage.emitExternalAdd({ ok: false, reason: "remote_host_is_self" }); });
    await flushUi();
    expect(root.querySelector('[data-testid="stub-app"]')?.getAttribute("data-fleet-lead")).toBe("srv-home");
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

describe("AddHostDialog", () => {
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

  const setValue = (value: string) => {
    const input = getInput();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const getCard = () => document.body.querySelector<HTMLElement>(".add-host-card")!;
  const getInput = () => getCard().querySelector<HTMLInputElement>(".add-host-input")!;
  const getAlert = () => getCard().querySelector<HTMLElement>('.add-host-error[role="alert"]');
  const click = async (selector: string) => {
    await act(async () => { getCard().querySelector<HTMLButtonElement>(selector)!.click(); });
    await flushUi();
  };
  const open = async (bundle: ReturnType<typeof createFakeScreenSlots>, options?: Parameters<typeof openAddServerModal>[0]) => {
    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi();
    act(() => { openAddServerModal(options); });
    await flushUi();
  };
  const slotsWith = (options: Partial<Parameters<typeof createFakeScreenSlots>[0]> = {}) => {
    const home = createFakeServerConnection({ id: "srv-home", kind: "home", label: "Home", onRequest: bootOk });
    return createFakeScreenSlots({ connections: [home], home, withManage: true, routeBase: "", storageInitial: { "fleet-console.locale": "ko" }, ...options });
  };

  it("takes only access links where the runtime cannot install over SSH, keeps the draft in memory and names each cause", async () => {
    let nextResult: ServerAddResult = { ok: false, reason: "pairing_target_invalid" };
    const bundle = slotsWith({ manage: createFakeServerManagement({ onAdd: () => nextResult }) });
    await open(bundle);
    expect(getCard().querySelector(".add-host-known")).toBeNull();
    expect(getInput().placeholder).not.toContain("SSH");

    act(() => { setValue("hello"); });
    await click(".add-host-submit");
    expect(getAlert()?.textContent).toBe(screenKo["screen.addError.notAccessLink"]);
    act(() => { setValue("fleet://join?code=abc\n"); });
    await click(".add-host-submit");
    expect(getAlert()?.textContent).toBe(screenKo["screen.addError.linkTruncated"]);
    nextResult = { ok: false, reason: "unreachable" };
    const link = "fleet://join?code=" + "a1B2c3D4".repeat(31);
    act(() => { setValue(link); });
    await click(".add-host-submit");
    expect(getAlert()?.textContent).toBe(screenKo["screen.addError.unreachable"]);

    // 링크에는 비밀 코드가 있다. 초안은 메모리에만 남고 저장소로 가지 않는다.
    await click(".add-host-cancel");
    expect(bundle.storage.get("fleet-console.add-host-draft")).toBeNull();
    act(() => { openAddServerModal(); });
    await flushUi();
    expect(getInput().value).toBe(link);
    nextResult = { ok: true, id: "srv-added" };
    await click(".add-host-submit");
    expect(getCard()).toBeNull();
    act(() => { openAddServerModal(); });
    await flushUi();
    expect(getInput().value).toBe("");
  });

  it("moves a link and an SSH address to the window each belongs in, asks about an unknown server, and follows the job", async () => {
    const jobs = createFakeSlotValue<readonly ServerSetupJob[]>([]);
    const calls: string[] = [];
    const job = (step: ServerSetupJob["step"], result: ServerSetupJob["result"] = null): ServerSetupJob => ({ via: "ssh", address: "build-box", step, stepStartedAt: Date.now(), result });
    const servers: ServerSetupControls = {
      jobs,
      candidates: async () => [{ address: "build-box", detail: "dev@10.0.4.12", via: "ssh" }, { address: "Ubuntu-26.04", detail: null, via: "wsl" }],
      async connect({ via, address }) { calls.push(`connect ${via} ${address}`); const next = job("check"); jobs.set([next]); return next; },
      async trust(address, fingerprint) { calls.push(`trust ${address} ${fingerprint}`); return true; },
      async choose({ address }, move) { calls.push(`choose ${address} ${move}`); return true; },
      dismiss({ address }) { calls.push(`dismiss ${address}`); jobs.set([]); },
      async setAutostart(target, on) { calls.push(`autostart ${target} ${on}`); return true; },
    };
    const manage = createFakeServerManagement({ onAdd: () => ({ ok: false, reason: "unreachable" }) });
    const bundle = slotsWith({ manage, withManaged: true });
    Object.assign(bundle.managed!, { servers });
    await open(bundle);

    expect([...getCard().querySelectorAll(".add-host-known button")].map((row) => row.querySelector("span")?.textContent)).toEqual(["build-box", "Ubuntu-26.04"]);
    act(() => { setValue("fleet://join?code=abc"); });
    await click(".add-host-submit");
    expect(getAlert()?.textContent).toBe(screenKo["screen.addDialog.isLink"]);
    expect(manage.addCalls).toEqual([]);
    await click(".add-host-move");
    expect(getCard().getAttribute("aria-label")).toBe(screenKo["fleet.connect"]);
    expect(getInput().value).toBe("fleet://join?code=abc");
    await click(".add-host-submit");
    expect(manage.addCalls).toEqual(["fleet://join?code=abc"]);
    expect(calls).toEqual([]);

    act(() => { setValue("dev@build-box"); });
    await click(".add-host-submit");
    expect(getAlert()?.textContent).toBe(screenKo["screen.addDialog.isAddress"]);
    expect(manage.addCalls).toHaveLength(1);
    await click(".add-host-move");
    act(() => { setValue("build-box"); });
    expect(getCard().querySelector(".add-host-submit")?.textContent).toBe(screenKo["screen.addDialog.installAndConnect"]);
    await click(".add-host-submit");
    expect(getCard().dataset.view).toBe("run");

    // 처음 보는 서버는 지문을 확인하기 전에는 이어지지 않고, 확인한 그 지문만 믿는다.
    await act(async () => { jobs.set([job("check", { ok: false, failure: { reason: "host-unknown", fingerprint: "SHA256:abc" } })]); });
    expect(getCard().dataset.view).toBe("key");
    expect(getCard().querySelector(".add-host-code")?.textContent).toBe("SHA256:abc");
    await click(".add-host-submit");
    expect(calls).toEqual(["connect ssh build-box", "trust build-box SHA256:abc", "connect ssh build-box"]);

    // 창을 닫아도 일감은 이어지고, 다시 열면 그 일감이 보인다.
    await act(async () => { jobs.set([job("install")]); });
    act(() => { closeAddServerModal(); });
    await flushUi();
    act(() => { openAddServerModal(); });
    await flushUi();
    expect(getCard().querySelector('[aria-current="step"]')?.textContent).toContain(screenKo["screen.addDialog.step.install.on"]);

    // 지문이 바뀐 서버에는 무시하고 넘어가는 단추가 없다.
    await act(async () => { jobs.set([job("check", { ok: false, failure: { reason: "host-changed", command: "ssh-keygen -R build-box" } })]); });
    expect([...getCard().querySelectorAll(".add-host-foot button")].map((button) => button.textContent)).toEqual([screenKo["screen.addDialog.changeAddress"], screenKo["screen.addDialog.retry"]]);
    act(() => { closeAddServerModal(); });
    await flushUi();
    expect(root.querySelector(".screen-add-notice")?.textContent).toContain("build-box");

    act(() => { openAddServerModal(); });
    await flushUi();
    await act(async () => { jobs.set([job("tunnel", { ok: true, target: "ssh-1", autostart: true, claudeMissing: true })]); });
    expect(getCard().querySelector(".add-host-code")?.textContent).toContain("claude.ai/install.sh");
    await act(async () => { getCard().querySelector<HTMLInputElement>('.add-host-check input')!.click(); });
    await click(".add-host-submit");
    expect(calls.slice(-2)).toEqual(["autostart ssh-1 false", "dismiss build-box"]);
    expect(getCard()).toBeNull();
  });

  it("asks by itself, once, about a Console whose data can move, and follows the move", async () => {
    const jobs = createFakeSlotValue<readonly ServerSetupJob[]>([]);
    const choose = vi.fn(async () => true);
    const bundle = slotsWith({ withManaged: true });
    Object.assign(bundle.managed!, { servers: { jobs, candidates: async () => [], connect: vi.fn(), choose, trust: vi.fn(), dismiss: () => jobs.set([]), setAutostart: vi.fn() } });
    await open(bundle);
    act(() => { closeAddServerModal(); });
    await flushUi();
    const job = (step: ServerSetupJob["step"], choice: "move" | null, done = 0): ServerSetupJob => ({ via: "wsl", address: "moving-box", step, stepStartedAt: Date.now(), data: { inUse: true, choice, progress: { done, total: 200 } }, result: null });
    await act(async () => { jobs.set([job("choose", null)]); });
    await flushUi();
    expect(getCard().dataset.view).toBe("choose");
    // 답하지 않고 닫으면 아무것도 시작하지 않고, 스스로 다시 뜨지도 않는다.
    act(() => { closeAddServerModal(); });
    await act(async () => { jobs.set([job("choose", null)]); });
    await flushUi();
    expect(getCard()).toBeNull();
    expect(choose).not.toHaveBeenCalled();

    act(() => { openAddServerModal(); });
    await flushUi();
    await click(".add-host-submit");
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ via: "wsl", address: "moving-box" }), true);
    await act(async () => { jobs.set([job("move", "move", 50)]); });
    expect(getCard().querySelector<HTMLProgressElement>('[aria-current="step"] progress')!.value).toBe(25);
  });

  it("keeps the picked row apart from a namesake, and opens the failed server its notice names", async () => {
    const jobs = createFakeSlotValue<readonly ServerSetupJob[]>([]);
    const connect = vi.fn(async () => null);
    const bundle = slotsWith({ withManaged: true });
    Object.assign(bundle.managed!, { servers: { jobs, candidates: async () => [{ address: "ubuntu", detail: "dev@10.0.4.12", via: "ssh" }, { address: "ubuntu", detail: null, via: "wsl" }], connect, trust: vi.fn(), dismiss: vi.fn(), setAutostart: vi.fn() } });
    await open(bundle);
    await click(".add-host-known li:nth-child(2) button");
    expect(getCard().querySelector(".add-host-lede")?.textContent).toBe(screenKo["screen.addDialog.planWsl"]);
    await click(".add-host-submit");
    expect(connect).toHaveBeenLastCalledWith(expect.objectContaining({ via: "wsl", address: "ubuntu" }));
    act(() => { setValue(""); });
    await click(".add-host-known li:nth-child(1) button");
    await click(".add-host-submit");
    expect(connect).toHaveBeenLastCalledWith(expect.objectContaining({ via: "ssh", address: "ubuntu" }));

    act(() => { closeAddServerModal(); });
    await act(async () => { jobs.set([
      { via: "ssh", address: "older", step: "install", stepStartedAt: Date.now(), result: null },
      { via: "wsl", address: "older", step: "check", stepStartedAt: Date.now(), result: { ok: false, failure: { reason: "unreachable" } } },
    ]); });
    await act(async () => { root.querySelector<HTMLButtonElement>(".add-host-notice-open")!.click(); });
    await flushUi();
    expect(getCard().dataset.view).toBe("failed");
    expect(getCard().getAttribute("aria-label")).toContain(screenKo["screen.addDialog.wsl.failed.unreachable.title"].replace("{name}", "older"));
  });

  it("installs in a picked WSL distribution, while Settings and re-pairing take only links", async () => {
    const bundle = slotsWith({ withManaged: true });
    const jobs = createFakeSlotValue<readonly ServerSetupJob[]>([]);
    const job = (step: ServerSetupJob["step"], result: ServerSetupJob["result"] = null): ServerSetupJob => ({ via: "wsl", address: "Ubuntu-26.04", step, stepStartedAt: Date.now(), result });
    const connect = vi.fn(async () => { const next = job("check"); jobs.set([next]); return next; });
    Object.assign(bundle.managed!, { servers: { jobs, candidates: async () => [{ address: "Ubuntu-26.04", detail: null, via: "wsl" }], connect, trust: vi.fn(), dismiss: () => jobs.set([]), setAutostart: vi.fn() } });
    stubAppExtra = () => <RemoteAccessSection saving={false} remote={{ enabled: false, publicEndpointEnabled: false, listenAddress: "", listenPort: { mode: "auto", value: 0 }, advertisedHost: "", advertisedPort: { mode: "auto", value: 0 }, acknowledgment: null }} />;
    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi();
    act(() => { root.querySelectorAll<HTMLButtonElement>('[role="tab"].remote-subtab')[1]!.click(); });
    await flushUi();
    act(() => { root.querySelector<HTMLButtonElement>('[data-remote-card="hosts"] .remote-create.is-primary')!.click(); });
    await flushUi();
    expect(getCard().getAttribute("aria-label")).toBe(screenKo["fleet.connect"]);
    expect(getCard().querySelector(".add-host-known")).toBeNull();
    await click(".add-host-close");
    act(() => { openAddServerModal(); });
    await flushUi();
    await click(".add-host-known button");
    await click(".add-host-submit");
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ via: "wsl", address: "Ubuntu-26.04" }));
    // 이 컴퓨터 안이라 SSH 연결 단계도, 서버를 다시 켤 때의 선택도 없다.
    expect([...getCard().querySelectorAll(".add-host-steps li > span:nth-child(2)")].map((step) => step.textContent)).toEqual([
      screenKo["screen.addDialog.wsl.step.check.on"], screenKo["screen.addDialog.step.install"], screenKo["screen.addDialog.step.start"],
    ]);
    await act(async () => { jobs.set([job("start", { ok: true, target: "wsl-1", autostart: null, claudeMissing: false })]); });
    expect(getCard().dataset.view).toBe("done");
    expect(getCard().querySelector(".add-host-lede")?.textContent).toBe(screenKo["screen.addDialog.wsl.done.body"]);
    expect(getCard().querySelector(".add-host-check, .add-host-note")).toBeNull();
    await click(".add-host-submit");
    expect(getCard()).toBeNull();

    // 다시 페어링하는 자리는 링크만 받는다.
    act(() => { closeAddServerModal(); openAddServerModal({ initialStep: "link" }); });
    await flushUi();
    expect([...document.body.querySelectorAll(".add-host-card")].at(-1)!.querySelector(".add-host-known")).toBeNull();
  });
});
