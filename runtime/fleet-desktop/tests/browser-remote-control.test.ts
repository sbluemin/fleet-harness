import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { DESKTOP_BROWSER_ANSWER_PERMISSION, DESKTOP_BROWSER_CLEANUP_FILES, DESKTOP_BROWSER_STAGE_FILES } from "@fleet-console/protocol/desktop";
import { createBrowserRemoteShell, remotePasswordPrompt } from "../src/browser-remote-shell.js";
import type { PasswordPrompt } from "../src/browser-password-page.js";

describe("remote browser shell", () => {
  it("publishes a masked password prompt and answers a permission without plaintext", async () => {
    const shell = createBrowserRemoteShell();
    const flushed: ReturnType<typeof shell.relayExtras>[] = [];
    shell.setFlush(() => { flushed.push(shell.relayExtras()); });
    shell.bindView(7, "tab-1");
    const prompt: PasswordPrompt = { kind: "save-prompt", viewId: "tab-1", origin: "https://example.com", username: "ada", password: "s3cr3t", mode: "save" };
    shell.notePassword(prompt);
    expect(remotePasswordPrompt(prompt)).toEqual({ kind: "save-prompt", id: "password-tab-1", tabId: "tab-1", origin: "https://example.com", username: "ada", mode: "save" });
    expect(JSON.stringify(shell.relayExtras())).not.toContain("s3cr3t");
    let allowed: boolean | null = null;
    expect(shell.isWatched(7)).toBe(false);
    shell.setWatched("tab-1", true);
    expect(shell.isWatched(7)).toBe(true);
    shell.requestPermission({ webContentsId: 7, permission: "geolocation", origin: "https://example.com", callback: (value) => { allowed = value; } });
    const pending = shell.relayExtras().permissionPrompts[0];
    expect(pending?.permission).toBe("geolocation");
    await shell.command(DESKTOP_BROWSER_ANSWER_PERMISSION, { promptId: pending!.id, tabId: "tab-1", allow: true }, { async chromeAction() { /* 권한은 금고로 가지 않는다 */ } });
    expect(allowed).toBe(true);
    expect(shell.relayExtras().permissionPrompts).toEqual([]);
    expect(flushed.length).toBeGreaterThan(0);

    // 원격 시청이 끊기면(setWatched false) 대기 중 권한 요청은 120초를 끌지 않고 즉시 거부된다.
    let unwatchAllowed: boolean | null = null;
    shell.requestPermission({ webContentsId: 7, permission: "notifications", origin: "https://example.com", callback: (value) => { unwatchAllowed = value; } });
    expect(shell.relayExtras().permissionPrompts).toHaveLength(1);
    shell.setWatched("tab-1", false);
    expect(shell.isWatched(7)).toBe(false);
    expect(unwatchAllowed).toBe(false);
    expect(shell.relayExtras().permissionPrompts).toEqual([]);

    const staged = await shell.command(DESKTOP_BROWSER_STAGE_FILES, {
      viewId: "tab-1",
      files: [{ name: "../../evil.txt", contentBase64: Buffer.from("hello-upload").toString("base64") }],
    }, { async chromeAction() {} });
    expect(staged.handled).toBe(true);
    const { stagingId, paths } = staged.result as { stagingId: string; paths: string[] };
    expect(paths).toHaveLength(1);
    expect(fs.readFileSync(paths[0]!, "utf8")).toBe("hello-upload");
    await shell.command(DESKTOP_BROWSER_CLEANUP_FILES, { stagingId }, { async chromeAction() {} });
    expect(fs.existsSync(paths[0]!)).toBe(false);

    // 탭이 닫히거나(unbindView) 안전 TTL 이 지나도 임시 파일이 정리된다.
    const onTab = await shell.command(DESKTOP_BROWSER_STAGE_FILES, {
      viewId: "tab-1",
      files: [{ name: "later.txt", contentBase64: Buffer.from("later").toString("base64") }],
    }, { async chromeAction() {} });
    const tabPaths = (onTab.result as { paths: string[] }).paths;
    expect(fs.existsSync(tabPaths[0]!)).toBe(true);
    shell.unbindView(7);
    expect(fs.existsSync(tabPaths[0]!)).toBe(false);

    const ttlShell = createBrowserRemoteShell({ stagingTtlMs: 15 });
    const ttlStaged = await ttlShell.command(DESKTOP_BROWSER_STAGE_FILES, {
      viewId: "tab-ttl",
      files: [{ name: "ttl.txt", contentBase64: Buffer.from("ttl").toString("base64") }],
    }, { async chromeAction() {} });
    const ttlPaths = (ttlStaged.result as { paths: string[] }).paths;
    expect(fs.existsSync(ttlPaths[0]!)).toBe(true);
    await vi.waitFor(() => { expect(fs.existsSync(ttlPaths[0]!)).toBe(false); });
    ttlShell.cleanupAll();
  });
});
