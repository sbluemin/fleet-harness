// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClientModelsCapability } from "../../ai-gateway/shared/model-ports.js";
import type { ModelRoster } from "../../ai-gateway/shared/models.js";
import type { ObjectiveMember } from "../shared/types.js";
import { getT } from "./i18n/index.js";
import { installLaunchRoster, LaunchControl, MemberLaunchControl, useMemberLaunchRows } from "./launch-control.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = getT("en");
const commanderId = "antigravity--Q2FzZS9Db21tYW5kZXI";
const memberId = "antigravity--TWVtYmVyL0FCQw";
const native: ModelRoster = [{ id: "native", label: "Claude", rows: [{ id: "opus", label: "Opus", launch: { model: "opus" } }] }];
const commanderRoster: ModelRoster = [...native, { id: "antigravity", label: "Antigravity", rows: [{ id: commanderId, label: "Commander model", launch: { model: commanderId } }] }];
const memberRoster: ModelRoster = [...native, { id: "antigravity", label: "Antigravity", rows: [{ id: memberId, label: "Member model", launch: { model: memberId }, chips: [{ id: "low", label: "LOW", launch: { model: memberId, effort: "low" } }] }] }];
const models: ClientModelsCapability = {
  subscribe: () => () => {},
  refresh() {},
  read: (target, role) => target !== "launch" ? native : role === "commander" ? commanderRoster : role === "member" ? memberRoster : native,
  load: vi.fn(async (target, role) => models.read(target, role) ?? []),
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let uninstall: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  uninstall = installLaunchRoster(models);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); uninstall(); });

async function click(selector: string, label?: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find((node) => label === undefined || node.textContent?.trim() === label);
  expect(button, label ?? selector).toBeDefined();
  await act(async () => button!.click());
}

it("uses the normal Commander model menu and submits the unchanged ID without unsupported effort or a runtime field", async () => {
  const choose = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    await act(async () => root.render(<LaunchControl t={t} role="commander" model="opus" effort="high" locked={false} onChange={choose} startAtList triggerLabel="Objective model" />));
    expect(models.load).toHaveBeenCalledExactlyOnceWith("launch", "commander");
    await click('button[aria-label="Objective model"]');
    await click('button[data-group-id="antigravity"]', "Antigravity");
    expect(document.body.textContent).not.toContain("Member model");
    expect(document.body.textContent).not.toContain("Check Antigravity models");
    expect(host.querySelector("select")).toBeNull();
    await click('button[role="menuitemradio"]', "Commander model");
    expect(choose).toHaveBeenCalledExactlyOnceWith({ model: commanderId });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

const member: ObjectiveMember = { id: "member", role: "Engineer", by: "human", launch: null, sessionName: null, switchesLive: false, next: null };

it.each([false, true])("uses only the Member roster and its supported effort (launched=%s)", async (launched) => {
  const onPickLaunched = vi.fn();
  const onPatchLaunch = vi.fn();
  const onClearLaunch = vi.fn();
  function Member() {
    const rows = useMemberLaunchRows();
    const value = launched ? { ...member, sessionName: "existing", model: "opus", effort: "high" } : member;
    return <MemberLaunchControl t={t} member={value} state={launched ? "idle" : "closed"} rows={rows} touchable
      onPickLaunched={onPickLaunched} onPatchLaunch={onPatchLaunch} onClearLaunch={onClearLaunch} />;
  }
  await act(async () => root.render(<Member />));
  expect(new Set(vi.mocked(models.load).mock.calls.map((call) => call.join(":")))).toEqual(new Set(["launch:member"]));
  await click("button[aria-haspopup=menu]");
  await click('button[data-group-id="antigravity"]', "Antigravity");
  expect(document.body.textContent).not.toContain("Commander model");
  await click('button[role="menuitemradio"]', "Member model");
  // A model with an effort track is staged until the shared menu confirms it.
  expect(onPatchLaunch).not.toHaveBeenCalled();
  expect(onPickLaunched).not.toHaveBeenCalled();
  const slider = document.querySelector('[role="slider"]')!;
  expect(slider.getAttribute("aria-valuetext")).toBe("Auto");
  await act(async () => slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(slider.getAttribute("aria-valuetext")).toBe("LOW");
  await act(async () => slider.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(launched ? onPickLaunched : onPatchLaunch).toHaveBeenCalledExactlyOnceWith({ mode: "model", model: memberId, effort: "low" });
  expect(launched ? onPatchLaunch : onPickLaunched).not.toHaveBeenCalled();
  expect(onClearLaunch).not.toHaveBeenCalled();
});
