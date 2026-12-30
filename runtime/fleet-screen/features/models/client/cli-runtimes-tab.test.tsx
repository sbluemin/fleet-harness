// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CLI_RUNTIME_MANUAL_COMMANDS, type CliRuntimeItemDto, type CliRuntimesSnapshotDto } from "@fleet-console/protocol/features/models/shared/cli-runtimes";

import { createFakeDeviceStorage } from "../../../core/client/src/runtime/fake-slots.js";
import { bindScreenStorageForTest } from "../../../core/client/src/runtime/screen-runtime.js";
import { createScreenStorage } from "../../../core/client/src/runtime/screen-storage.js";
import { bindFleetForTest } from "../../../core/client/src/runtime/fleet.js";
import { MachineScope } from "../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { CliRuntimesPanel, CliRuntimesRecheck } from "./cli-runtimes-tab.js";
import { getModelsT } from "./i18n.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = getModelsT("en");
let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let unbind: (() => void) | null = null;
const unbindStorage = bindScreenStorageForTest(createScreenStorage({ backend: createFakeDeviceStorage({ "fleet-console.locale": "en" }), coalesceMs: 0 }));

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  root = null;
  mountNode = null;
  unbind?.();
  unbind = null;
  vi.useRealTimers();
});

afterAll(() => unbindStorage());

function runtime(id: CliRuntimeItemDto["id"], patch: Partial<CliRuntimeItemDto> = {}): CliRuntimeItemDto {
  const command = id === "antigravity" ? "agy" : id;
  return {
    id,
    command,
    status: "installed",
    source: "path",
    installedVersion: "2.1.346",
    latestVersion: "2.1.346",
    action: { phase: "idle", kind: null },
    manualCommands: CLI_RUNTIME_MANUAL_COMMANDS.posix[id],
    ...patch,
  } as CliRuntimeItemDto;
}

function snapshot(runtimes: readonly CliRuntimeItemDto[], canManage = true): CliRuntimesSnapshotDto {
  return { platform: "darwin", canManage, checkedAt: Date.UTC(2026, 11, 19, 3, 0), runtimes };
}

type Reply = (path: string, init?: RequestInit) => { readonly status: number; readonly body: unknown };

function fakeServer(id: string, reply: Reply) {
  const retained = new Map<string, unknown>();
  const requests: { readonly path: string; readonly method: string; readonly body: unknown }[] = [];
  const store = {
    id,
    connection: { status: { get: () => "open", subscribe: () => () => undefined } },
    retain<T>(key: string, create: () => T): T {
      if (!retained.has(key)) retained.set(key, create());
      return retained.get(key) as T;
    },
    getRetained<T>(key: string): T | undefined { return retained.get(key) as T | undefined; },
    request(path: string, init?: RequestInit): Promise<Response> {
      requests.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      const { status, body } = reply(path, init);
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
    },
  };
  return { store: store as unknown as ServerStore, requests };
}

async function flush() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await Promise.resolve(); });
}

async function render(ui: React.ReactNode) {
  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);
  await act(async () => { root!.render(ui); });
  await flush();
}

function button(label: string): HTMLButtonElement {
  const found = [...mountNode!.querySelectorAll("button")].find((node) => node.textContent?.includes(label) || node.getAttribute("aria-label") === label);
  if (!found) throw new Error(`button not found: ${label}`);
  return found;
}

describe("CLI runtimes tab", () => {
  it("only reads on tab entry and Check again — it never starts an install by itself", async () => {
    const { store, requests } = fakeServer("srv-a", () => ({ status: 200, body: snapshot([
      runtime("claude", { status: "update_available", installedVersion: "2.1.100", latestVersion: "2.1.353" }),
      runtime("codex", { status: "missing", installedVersion: null, latestVersion: null }),
      runtime("antigravity", { status: "unsupported", installedVersion: "0.1.0", latestVersion: "0.4.0" }),
    ]) }));
    unbind = bindFleetForTest(store);
    await render(<><CliRuntimesRecheck t={t} /><CliRuntimesPanel /></>);

    expect(mountNode!.textContent).toContain("v2.1.100→v2.1.353");
    expect(mountNode!.textContent).toContain("Not installed");
    expect(mountNode!.textContent).toContain("Below the minimum version");
    await act(async () => { button(t("runtimes.recheck")).click(); });
    await flush();

    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "GET /api/v1/models/cli-runtimes",
      "GET /api/v1/models/cli-runtimes?refresh=1",
    ]);
  });

  it("posts the clicked action, follows progress with a short poll and stops once it settles", async () => {
    vi.useFakeTimers();
    let phase: "idle" | "downloading" | "done" = "idle";
    const { store, requests } = fakeServer("srv-a", (path, init) => {
      if (init?.method === "POST") phase = "downloading";
      const item = phase === "idle"
        ? runtime("codex", { status: "missing", installedVersion: null, latestVersion: "0.9.0" })
        : phase === "downloading"
          ? runtime("codex", { status: "missing", installedVersion: null, latestVersion: "0.9.0", action: { phase: "downloading", kind: "install" } })
          : runtime("codex", { installedVersion: "0.9.0", latestVersion: "0.9.0", action: { phase: "done", kind: "install" } });
      return { status: path.endsWith("/action") ? 202 : 200, body: snapshot([item]) };
    });
    unbind = bindFleetForTest(store);
    await render(<CliRuntimesPanel />);

    await act(async () => { button(t("runtimes.installAria", { name: "Codex CLI" })).click(); });
    await flush();
    const post = requests.find((request) => request.method === "POST");
    expect(post).toEqual({ path: "/api/v1/models/cli-runtimes/action", method: "POST", body: { id: "codex", action: "install" } });
    expect(mountNode!.querySelector("[role=progressbar]")?.getAttribute("aria-valuetext")).toBe("Downloading");

    await act(async () => { vi.advanceTimersByTime(2_000); });
    await flush();
    const polled = requests.filter((request) => request.method === "GET").length;
    expect(polled).toBe(2);

    phase = "done";
    await act(async () => { vi.advanceTimersByTime(2_000); });
    await flush();
    expect(mountNode!.querySelector("[role=progressbar]")).toBeNull();
    expect(mountNode!.textContent).toContain(t("runtimes.done"));

    const settled = requests.length;
    await act(async () => { vi.advanceTimersByTime(10_000); });
    await flush();
    expect(requests.length).toBe(settled);
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(1);
  });

  it("explains a rejected request inline with retry and copyable commands", async () => {
    const { store } = fakeServer("srv-a", (path) => path.endsWith("/action")
      ? { status: 409, body: { error: "busy" } }
      : { status: 200, body: snapshot([runtime("claude", { status: "update_available", installedVersion: "2.1.100", latestVersion: "2.1.353" })]) });
    unbind = bindFleetForTest(store);
    await render(<CliRuntimesPanel />);

    await act(async () => { button(t("runtimes.updateAria", { name: "Claude Code" })).click(); });
    await flush();
    const alert = mountNode!.querySelector("[role=alert]");
    expect(alert?.textContent).toContain(t("runtimes.error.busy"));
    expect(alert?.textContent).toContain("claude update");
    expect(button(t("runtimes.retry"))).toBeTruthy();
  });

  it("offers commands instead of actions on a remote, read-only server", async () => {
    const { store, requests } = fakeServer("srv-remote", () => ({ status: 200, body: snapshot([runtime("codex", { status: "missing", installedVersion: null })], false) }));
    unbind = bindFleetForTest(store);
    await render(<CliRuntimesPanel />);

    expect(mountNode!.textContent).toContain(t("runtimes.remote"));
    expect(() => button(t("runtimes.installAria", { name: "Codex CLI" }))).toThrow();
    const toggle = button(t("runtimes.commandsAria", { name: "Codex CLI" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(mountNode!.textContent).toContain(CLI_RUNTIME_MANUAL_COMMANDS.posix.codex.install);
    expect(mountNode!.textContent).toContain(CLI_RUNTIME_MANUAL_COMMANDS.posix.codex.altInstall);
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("keeps each machine's runtimes apart when another machine is chosen", async () => {
    const a = fakeServer("srv-a", () => ({ status: 200, body: snapshot([runtime("claude", { installedVersion: "1.0.0", latestVersion: "1.0.0" })]) }));
    const b = fakeServer("srv-b", () => ({ status: 200, body: snapshot([runtime("claude", { installedVersion: "2.0.0", latestVersion: "2.0.0" })]) }));
    unbind = bindFleetForTest([a.store, b.store]);
    await render(<MachineScope machine={a.store}><CliRuntimesPanel /></MachineScope>);
    expect(mountNode!.textContent).toContain("v1.0.0");

    await act(async () => { root!.render(<MachineScope machine={b.store}><CliRuntimesPanel /></MachineScope>); });
    await flush();
    expect(mountNode!.textContent).toContain("v2.0.0");
    expect(mountNode!.textContent).not.toContain("v1.0.0");
    expect(b.requests).toHaveLength(1);
  });
});
