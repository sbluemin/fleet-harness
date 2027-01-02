import { describe, expect, it, vi } from "vitest";

import { openDevServer, openDevServers, remoteInstructions, remoteRefusal, TunnelFailedError, tunnelNote } from "./home-use.js";
import type { RemoteMachine } from "./remote-copy.js";

const machine = (use: Partial<RemoteMachine["use"]> = {}): RemoteMachine => ({ name: "build-box", use: { via: "ssh", home: "studio", browser: true, chrome: true, tunnel: true, ...use } });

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
    const at = (port: number, fresh = true) => vi.fn(async () => ({ port, fresh }));
    const same = at(5173);
    await expect(openDevServer("http://localhost:5173/app?q=1", machine(), same)).resolves.toMatchObject({ url: "http://localhost:5173/app?q=1", fresh: true });
    expect(same).toHaveBeenCalledWith(5173);
    const moved = await openDevServer("http://127.0.0.1:5173/app", machine(), at(40123));
    expect(moved.url).toBe("http://127.0.0.1:40123/app");
    expect(moved.note?.message?.en).toContain("40123");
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

  it("settles every address of a batch before it runs, and explains each step in its own answer", async () => {
    const input = { actions: [{ name: "tabs_context", input: {} }, { name: "navigate", input: { url: "http://localhost:3000/", tabId: "t" } }, { name: "observe", input: {} }] };
    const opened = await openDevServers(machine(), "browser_batch", input, async () => ({ port: 41000, fresh: false }));
    expect(opened.input).toMatchObject({ actions: [{ name: "tabs_context" }, { input: { url: "http://localhost:41000/", tabId: "t" } }, { name: "observe" }] });
    const answer = opened.explain({ results: [{ value: { tabs: [] } }, { value: { url: "x" } }, { value: { snapshot: "y" } }] }, "ko") as { results: { value: Record<string, unknown> }[] };
    expect(answer.results.map(({ value }) => typeof value.agentInstruction)).toEqual(["string", "string", "undefined"]);
    expect(answer.results[1]!.value.message).toContain("41000");
  });
});
