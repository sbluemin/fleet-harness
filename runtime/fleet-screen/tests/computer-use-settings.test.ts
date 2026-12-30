// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../core/client/src/runtime/fleet.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { getT } from "../core/client/src/i18n/index.js";
import { fetchGlobalSettingsState } from "../features/settings/client/global-settings-api.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";
import { buildCoreSettingsSections, renderSettingsSection } from "../features/settings/client/sections.js";
import { buildSettingsSearchItems, matchSettingsSearchItems, resolveSettingsItemElement } from "../features/settings/client/settings-search-index.js";
import type { ComputerUseSettingsStatus } from "@fleet-console/protocol/features/computer-use/shared/status";

const ready: ComputerUseSettingsStatus = { enabled: true, supported: true, helperAvailable: true, missingPermissions: [], permissionHolder: null, selfCheckFailed: false };
const mounted: (() => void)[] = [];
let testStorage: BoundTestStorage | null = null;
beforeEach(() => { testStorage = bindTestStorage(); });
afterEach(() => { for (const cleanup of mounted.splice(0)) cleanup(); testStorage?.unbind(); testStorage = null; vi.unstubAllGlobals(); });

async function mount(status: ComputerUseSettingsStatus | "remote", stored?: boolean, remotePreview?: boolean) {
  const general = {
    consolePortMode: "dynamic", consoleStaticPort: null, seenFeatureTours: [], theme: "dark", language: "en",
    experiments: { computerUse: stored, computerUseRemotePreview: remotePreview, theWorld: true },
  };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/v1/settings/global") {
      return Response.json(init?.method === "PUT" ? { state: { ...general, ...JSON.parse(String(init.body)) } } : general);
    }
    // 원격 화면에서는 상태 경로가 404다(루프백 전용).
    if (status === "remote") return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json(path.endsWith("permission-request") ? { requested: ["accessibility"] } : status);
  });
  const conn = createFakeServerConnection({ id: "srv-cu-settings", kind: "home", status: "open", onRequest: (path, init) => fetch(path, init) });
  const server = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
  const unbindServer = bindFleetForTest(server);
  mounted.push(() => { unbindServer(); server.dispose(); });
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  mounted.push(() => { act(() => root.unmount()); node.remove(); });
  const state = await fetchGlobalSettingsState(undefined, server);
  hydrateGlobalSettings(state, server);
  await act(async () => { root.render(renderSettingsSection("computer-use", state, new Set(), [], getT("en"))); });
  return { node, fetch, state, toggle: node.querySelector<HTMLInputElement>('input[aria-label="Computer Use"]')!, remotePreviewToggle: node.querySelector<HTMLInputElement>('input[aria-label="Share window previews with remote devices"]') };
}

it("locks a missing helper but preserves the setting and keeps unsupported or unmanaged hosts off", async () => {
  const absent = await mount({ ...ready, helperAvailable: false, missingPermissions: null });
  expect(absent.node.textContent).toContain("Available only when Console runs in the Fleet Console desktop app.");
  expect(absent.toggle.disabled).toBe(true);
  expect(absent.toggle.checked).toBe(true);
  const unsupported = await mount({ ...ready, enabled: false, helperAvailable: false, supported: false, missingPermissions: null });
  expect(unsupported.node.querySelector('[role="status"]')?.textContent).toContain("Available on macOS and Windows only for now.");
  expect(unsupported.toggle.disabled).toBe(true);
  expect(unsupported.toggle.checked).toBe(false);
  const unmanaged = await mount({ ...ready, host: "unmanaged", enabled: false, supported: false, helperAvailable: false, missingPermissions: null });
  expect(unmanaged.toggle.disabled).toBe(true);
  expect(unmanaged.toggle.checked).toBe(false);
  expect(unmanaged.remotePreviewToggle).toBeNull();
});

it("names only the missing permission and keeps the toggle usable while requesting permissions", async () => {
  const view = await mount({ ...ready, enabled: false, missingPermissions: ["accessibility"] }, false);
  const notice = view.node.querySelector('[role="status"]')!;
  expect(notice.textContent).toContain("Fleet Console needs Accessibility permission.");
  expect(notice.textContent).not.toContain("Screen Recording");
  expect(view.toggle.disabled).toBe(false);
  const button = Array.from(notice.querySelectorAll("button")).find((item) => item.textContent === "Request permissions")!;
  await act(async () => { button.click(); });
  expect(view.fetch.mock.calls.at(-1)).toMatchObject(["/api/v1/computer-use/permission-request", { method: "POST" }]);
});

it("keeps the toggle on when startup self-check pauses control and has no notice in normal use", async () => {
  const paused = await mount({ ...ready, selfCheckFailed: true });
  expect(paused.node.textContent).toContain("Self-check failed on this macOS version, so app control is paused.");
  expect(paused.toggle.checked).toBe(true);
  expect(paused.toggle.disabled).toBe(false);
  const normal = await mount(ready);
  expect(normal.node.querySelector('[role="status"]')).toBeNull();
});

it("shows the remote preview share switch only while Computer Use is on, on by default and changeable on the host", async () => {
  const on = await mount(ready);
  expect(on.toggle.checked).toBe(true);
  expect(on.remotePreviewToggle?.checked).toBe(true);
  expect(on.remotePreviewToggle?.disabled).toBe(false);
  await act(async () => { on.remotePreviewToggle!.click(); });
  const put = on.fetch.mock.calls.find(([, init]) => init?.method === "PUT");
  expect(JSON.parse(String(put?.[1]?.body))).toMatchObject({ experiments: { computerUse: true, computerUseRemotePreview: false, theWorld: true } });
  const stored = await mount(ready, true, false);
  expect(stored.remotePreviewToggle?.checked).toBe(false);
  await act(async () => { stored.toggle.click(); });
  const disable = stored.fetch.mock.calls.find(([, init]) => init?.method === "PUT");
  expect(JSON.parse(String(disable?.[1]?.body))).toMatchObject({ experiments: { computerUse: false, computerUseRemotePreview: false, theWorld: true } });
  const off = await mount({ ...ready, enabled: false }, false);
  expect(off.remotePreviewToggle).toBeNull();

  // 하위 설정이 숨겨져 있어도 검색은 켜는 곳으로 안내한다.
  const t = getT("en");
  const coreSections = buildCoreSettingsSections(t, off.state);
  const items = buildSettingsSearchItems({
    t, locale: "en", coreSections, available: new Set(coreSections.map(({ id }) => id)),
    pluginSections: [], objectiveRecordKinds: [], hasRemoteAccess: false, hasCompanion: false,
  });
  const preview = matchSettingsSearchItems(items, "remote preview")[0]!;
  const main = matchSettingsSearchItems(items, "컴퓨터 사용")[0]!;
  expect(coreSections.find(({ id }) => id === main.sectionId)?.group).toBe("machine");
  expect(preview.sectionId).toBe(main.sectionId);
  const request = { seq: 1, sectionId: preview.sectionId, itemId: preview.id, fallbackId: preview.fallbackId };
  expect(resolveSettingsItemElement(on.node, request)?.contains(on.remotePreviewToggle)).toBe(true);
  expect(resolveSettingsItemElement(off.node, request)?.contains(off.toggle)).toBe(true);
});

it("locks the remote preview share switch on a remote client and keeps the existing remote reason", async () => {
  const remote = await mount("remote");
  expect(remote.node.textContent).toContain("Remote clients cannot manage this feature.");
  expect(remote.remotePreviewToggle?.disabled).toBe(true);
  expect(remote.toggle.disabled).toBe(true);
});

it("on Windows hides the permission rows, keeps the toggle usable and uses PC wording", async () => {
  // Windows에는 TCC가 없다: 헬퍼가 어떤 권한 부족을 보고해도 요청 버튼·macOS 안내 행이 서지 않는다.
  const view = await mount({ ...ready, os: "win32", missingPermissions: ["accessibility", "screenRecording"] });
  expect(view.node.querySelector('[role="status"]')).toBeNull();
  expect(view.node.textContent).not.toContain("Request permissions");
  expect(view.toggle.disabled).toBe(false);
  const paused = await mount({ ...ready, os: "win32", selfCheckFailed: true });
  expect(paused.node.querySelector('[role="status"]')?.textContent).toContain("Self-check failed on this Windows session");
  expect(paused.node.textContent).not.toContain("macOS");
});
