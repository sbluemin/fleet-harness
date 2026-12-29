import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createStaticConsoleHandler } from "../core/host/transport/static-console.js";

type CapturedResponse = { status: number; headers: Record<string, string>; body: string };

async function serve(pathname: string, desktopOnly = false): Promise<CapturedResponse> {
  const root = await mkdtemp(join(tmpdir(), "static-console-"));
  const clientRoot = join(root, "dist", "client");
  await mkdir(join(clientRoot, "assets"), { recursive: true });
  await writeFile(join(clientRoot, "index.html"), "<!doctype html><html data-theme=\"dark\"><body></body></html>");
  await writeFile(join(clientRoot, "assets", "manrope-latin.woff2"), Buffer.from([0x77, 0x4f, 0x46, 0x32]));
  await writeFile(join(clientRoot, "assets", "index.js"), "export {}");
  const handler = createStaticConsoleHandler(root, { desktopOnly });
  const captured: CapturedResponse = { status: 0, headers: {}, body: "" };
  const res = {
    writeHead: (status: number, headers: Record<string, string>) => {
      captured.status = status;
      captured.headers = headers;
    },
    end: (body?: unknown) => { captured.body = String(body ?? ""); },
  };
  const handled = handler({ method: "GET", headers: {} } as never, res as never, pathname);
  expect(handled).toBe(true);
  return captured;
}

describe("static console", () => {
  it("keeps every non-font asset closed to cross-origin reads", async () => {
    const script = await serve("/console/assets/index.js");
    expect(script.status).toBe(200);
    expect(script.headers).not.toHaveProperty("Access-Control-Allow-Origin");

    const page = await serve("/console/");
    expect(page.status).toBe(200);
    expect(page.headers).not.toHaveProperty("Access-Control-Allow-Origin");
  });

  it("never serves an installed screen from a Console that Desktop runs", async () => {
    for (const pathname of ["/console", "/console/", "/console/index.html", "/console/objectives"]) {
      const page = await serve(pathname, true);
      expect(page.status, pathname).toBe(403);
      expect(page.body, pathname).toContain("Fleet Desktop");
      expect(page.body, pathname).not.toContain("data-theme");
    }
    expect(await serve("/console/assets/index.js", true)).toMatchObject({ status: 403, body: JSON.stringify({ error: "desktop_app_required" }) });
  });
});
