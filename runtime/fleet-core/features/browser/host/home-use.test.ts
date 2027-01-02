import { describe, expect, it, vi } from "vitest";

import { createTunnelTabs, openDevServer, openDevServers, remoteInstructions, remoteRefusal, TunnelFailedError, tunnelNote } from "./home-use.js";
import type { RemoteMachine } from "./remote-copy.js";

const machine = (use: Partial<RemoteMachine["use"]> = {}): RemoteMachine => ({ name: "build-box", reported: true, use: { via: "ssh", home: "studio", machine: "Build box", browser: true, chrome: true, tunnel: true, ...use } });

describe("browsers of the home computer, used from another machine", () => {
  it("tells a machine that may not use one from a home computer that is away, for each browser on its own", () => {
    const onlyBrowser = machine({ chrome: false });
    expect(remoteRefusal("fleet-browser", onlyBrowser, true)).toBeNull();
    expect(remoteRefusal("fleet-chrome", onlyBrowser, true)?.error).toBe("chrome_disabled_for_machine");
    // Turned off stays turned off while the home computer is away: reconnecting would not help.
    expect(remoteRefusal("fleet-chrome", onlyBrowser, false)?.error).toBe("chrome_disabled_for_machine");
    expect(remoteRefusal("fleet-browser", onlyBrowser, false)?.error).toBe("home_desktop_disconnected");
    // The home computer's own Console is never told any of this.
    expect(remoteRefusal("fleet-browser", null, false)).toBeNull();
    expect(remoteInstructions("fleet-chrome", "base", null)).toBe("base");
    expect(tunnelNote(null)).toBeNull();
  });

  it("opens the address that leads to this machine, and nothing when the tunnel fails", async () => {
    const at = (port: number, remote = 5173) => vi.fn(async () => ({ port, remote, fresh: true }));
    const same = at(5173);
    await expect(openDevServer("http://localhost:5173/app?q=1", machine(), same)).resolves.toMatchObject({ url: "http://localhost:5173/app?q=1", tunnel: "new" });
    expect(same).toHaveBeenCalledWith(5173);
    const moved = await openDevServer("http://127.0.0.1:5173/app", machine(), at(40123));
    expect(moved.url).toBe("http://127.0.0.1:40123/app");
    expect(moved.note?.message?.en).toContain("40123");
    // Opened again at the address it was given, it still names the machine's own port.
    expect((await openDevServer("http://localhost:40123/settings", machine(), at(40123))).note?.agentInstruction).toContain("remote port 5173 to http://localhost:40123/settings");
    // The home computer's own server would answer at the same address.
    for (const broken of [async () => { throw new Error("desktop_shell_unsupported"); }, async () => null, async () => ({ port: 0 })]) {
      await expect(openDevServer("http://localhost:5173/", machine(), broken)).rejects.toBeInstanceOf(TunnelFailedError);
    }
    const unused = at(1);
    await expect(openDevServer("https://example.com/", machine(), unused)).resolves.toMatchObject({ url: "https://example.com/", note: null });
    await expect(openDevServer("http://localhost:5173/", machine({ tunnel: false }), unused)).resolves.toMatchObject({ url: "http://localhost:5173/", note: expect.anything() });
    await expect(openDevServer("http://localhost:5173/", machine({ via: "wsl", tunnel: false }), unused)).resolves.toMatchObject({ note: null });
    expect(unused).not.toHaveBeenCalled();
  });

  it("loads again only the tab it is told to use when that may still show the home computer's server", async () => {
    const url = "http://localhost:3000/";
    /** Chrome as the extension runs it: a tab already at an address is continued, and working in a tab selects it. */
    const chrome = (selected: string | null) => {
      const tabs = [{ id: "old", url, busy: false, groupTitle: "g" }, { id: "form", url: "https://example.com/", busy: false, groupTitle: "g" }];
      let current = selected;
      const ran: string[] = [];
      const run = async (action: string, input: Record<string, unknown>): Promise<{ value?: unknown; error?: string }> => {
        if (action === "tabs_context") return { value: { tabs: [...tabs], currentTabId: current, activeGroup: "g" } };
        if (action === "browser_batch") {
          const results = [];
          for (const step of input.actions as { name: string; input: Record<string, unknown> }[]) results.push({ name: step.name, value: (await run(step.name, step.input)).value });
          return { value: { results } };
        }
        ran.push(`${action} ${String(input.tabId ?? current)} ${String(input.url ?? "")}`.trim());
        if (action === "tabs_create") { current = `new${tabs.length}`; tabs.push({ id: current, url: String(input.url), busy: false, groupTitle: "g" }); return { value: { tabId: current } }; }
        current = String(input.tabId ?? current);
        return { value: { tabId: current, url: tabs.find(({ id }) => id === current)?.url } };
      };
      return { ran, run, over: createTunnelTabs() };
    };
    const open = [{ url, fresh: true }], known = [{ url, fresh: false }];

    const same = chrome("old");
    await same.over(same.run, "navigate", { url }, open);
    expect(same.ran).toEqual(["navigate old reload"]);
    await same.over(same.run, "navigate", { url }, known);
    expect(same.ran.slice(1).some((line) => line.includes("reload"))).toBe(false);
    await same.over(same.run, "navigate", { url }, open);
    expect(same.ran.at(-1)).toBe("navigate old reload");

    // Nothing is selected: the old tab keeps what it shows, and the address opens beside it.
    const none = chrome(null);
    await none.over(none.run, "navigate", { url }, open);
    expect(none.ran).toEqual([`tabs_create null ${url}`]);

    // A later step must not change where an earlier one types.
    const typing = chrome("form");
    await typing.over(typing.run, "browser_batch", { actions: [{ name: "form_input", input: {} }, { name: "tabs_create", input: { url } }] }, open);
    expect(typing.ran).toEqual(["form_input form", `tabs_create form ${url}`]);
    const batch = chrome("form");
    await expect(batch.over(batch.run, "browser_batch", { actions: [{ name: "form_input", input: {} }, { name: "navigate", input: { url, tabId: "old" } }] }, open)).resolves.toEqual({ error: "tunnel_tab_stale" });
    expect(batch.ran).toEqual([]);
    // Another tab is fine, also while the old one stays open.
    await batch.over(batch.run, "tabs_create", { url }, open);
    await batch.over(batch.run, "browser_batch", { actions: [{ name: "navigate", input: { url, tabId: "new2" } }] }, known);
    expect(batch.ran.at(-1)).toBe("tabs_select new2");

    // A page dialog kept the page from loading again, so the tab is not this machine's yet.
    const held = chrome("old");
    let dialog = true;
    const answer = async (action: string, input: Record<string, unknown>) => action === "navigate" && dialog ? { value: { dialog: { status: "pending" } } } : held.run(action, input);
    await held.over(answer, "navigate", { url }, open);
    dialog = false;
    await held.over(answer, "navigate", { url }, known);
    expect(held.ran).toEqual(["navigate old reload"]);
  });

  it("settles every address of a batch before it runs, and explains each step in its own answer", async () => {
    const input = { actions: [{ name: "tabs_context", input: {} }, { name: "navigate", input: { url: "http://localhost:3000/", tabId: "t" } }, { name: "observe", input: {} }] };
    const opened = await openDevServers(machine(), "browser_batch", input, async () => ({ port: 41000, remote: 3000, fresh: false }));
    expect(opened.input).toMatchObject({ actions: [{ name: "tabs_context" }, { input: { url: "http://localhost:41000/", tabId: "t" } }, { name: "observe" }] });
    const answer = opened.explain({ results: [{ value: { tabs: [] } }, { value: { url: "x" } }, { value: { snapshot: "y" } }] }, "ko") as { results: { value: Record<string, unknown> }[] };
    expect(answer.results.map(({ value }) => typeof value.agentInstruction)).toEqual(["string", "string", "undefined"]);
    expect(answer.results[1]!.value.message).toContain("41000");
  });
});
