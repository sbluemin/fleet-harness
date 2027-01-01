import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import zlib from "node:zlib";

import { describe, expect, it } from "vitest";

import { createStaticConsoleHandler } from "../core/host/transport/static-console.js";

type CapturedResponse = { status: number; headers: Record<string, string | number>; body: Buffer };

function invoke(
  handler: ReturnType<typeof createStaticConsoleHandler>,
  pathname: string,
  headers: Record<string, string> = {},
  method = "GET",
): CapturedResponse {
  const captured: CapturedResponse = { status: 0, headers: {}, body: Buffer.alloc(0) };
  const res = {
    writeHead: (status: number, outHeaders: Record<string, string | number>) => {
      captured.status = status;
      captured.headers = outHeaders;
    },
    end: (body?: unknown) => {
      if (Buffer.isBuffer(body)) captured.body = body;
      else if (typeof body === "string") captured.body = Buffer.from(body, "utf8");
    },
  };
  const handled = handler({ method, headers } as never, res as never, pathname);
  expect(handled).toBe(true);
  return captured;
}

async function createFixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), "static-console-"));
  const clientRoot = join(root, "dist", "client");
  await mkdir(join(clientRoot, "assets", "world"), { recursive: true });
  await writeFile(join(clientRoot, "index.html"), "<!doctype html><html data-theme=\"dark\"><body><script src=\"/console/assets/index-CNid4Xu7.js\"></script></body></html>");
  await writeFile(join(clientRoot, "theme-boot.js"), "console.log('boot');\n".repeat(60));
  await writeFile(join(clientRoot, "assets", "manrope-latin-DHIcAJRg.woff2"), Buffer.from([0x77, 0x4f, 0x46, 0x32]));
  await writeFile(join(clientRoot, "assets", "index.js"), "export {}");
  await writeFile(join(clientRoot, "assets", "index-CNid4Xu7.js"), "export const value = 'fleet-console-bundle';\n".repeat(80));
  await writeFile(join(clientRoot, "assets", "world", `${"a".repeat(64)}.glb`), Buffer.from("glb-binary-data"));
  return { root, clientRoot };
}

describe("static console", () => {
  it("keeps every non-font asset closed to cross-origin reads", async () => {
    const { root } = await createFixtureRoot();
    try {
      const handler = createStaticConsoleHandler(root);
      const script = invoke(handler, "/console/assets/index.js");
      expect(script.status).toBe(200);
      expect(script.headers).not.toHaveProperty("Access-Control-Allow-Origin");

      const page = invoke(handler, "/console/");
      expect(page.status).toBe(200);
      expect(page.headers).not.toHaveProperty("Access-Control-Allow-Origin");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("caches hashed assets immutably, revalidates index.html/non-hashed assets, compresses text assets, and invalidates immediately after updates", async () => {
    const { root, clientRoot } = await createFixtureRoot();
    try {
      const handler = createStaticConsoleHandler(root);

      // Hashed bundle: immutable cache + br compression + Vary: Accept-Encoding
      const brBundle = invoke(handler, "/console/assets/index-CNid4Xu7.js", { "accept-encoding": "gzip, deflate, br" });
      expect(brBundle.status).toBe(200);
      expect(brBundle.headers["Cache-Control"]).toBe("public, max-age=31536000, immutable");
      expect(brBundle.headers["Content-Encoding"]).toBe("br");
      expect(brBundle.headers["Vary"]).toBe("Accept-Encoding");
      expect(zlib.brotliDecompressSync(brBundle.body).toString("utf8")).toContain("fleet-console-bundle");

      // Gzip fallback when client only accepts gzip
      const gzBundle = invoke(handler, "/console/assets/index-CNid4Xu7.js", { "accept-encoding": "gzip" });
      expect(gzBundle.status).toBe(200);
      expect(gzBundle.headers["Content-Encoding"]).toBe("gzip");
      expect(zlib.gunzipSync(gzBundle.body).toString("utf8")).toContain("fleet-console-bundle");

      // Hashed binary font/world assets: immutable, not re-compressed
      const font = invoke(handler, "/console/assets/manrope-latin-DHIcAJRg.woff2", { "accept-encoding": "br, gzip" });
      expect(font.status).toBe(200);
      expect(font.headers["Cache-Control"]).toBe("public, max-age=31536000, immutable");
      expect(font.headers["Content-Encoding"]).toBeUndefined();
      const worldAsset = invoke(handler, `/console/assets/world/${"a".repeat(64)}.glb`, { "accept-encoding": "br, gzip" });
      expect(worldAsset.status).toBe(200);
      expect(worldAsset.headers["Cache-Control"]).toBe("public, max-age=31536000, immutable");

      // index.html & non-hashed assets: no-cache + ETag -> 304 when unchanged
      const firstIndex = invoke(handler, "/console/objectives", { "accept-encoding": "gzip, br" });
      expect(firstIndex.status).toBe(200);
      expect(firstIndex.headers["Cache-Control"]).toBe("no-cache");
      expect(firstIndex.headers["Vary"]).toBe("Accept-Encoding");
      expect(typeof firstIndex.headers["ETag"]).toBe("string");

      const cachedIndex = invoke(handler, "/console/objectives", {
        "accept-encoding": "gzip, br",
        "if-none-match": String(firstIndex.headers["ETag"]),
      });
      expect(cachedIndex.status).toBe(304);
      expect(cachedIndex.body.byteLength).toBe(0);

      const nonHashed = invoke(handler, "/console/theme-boot.js", { "accept-encoding": "gzip" });
      expect(nonHashed.status).toBe(200);
      expect(nonHashed.headers["Cache-Control"]).toBe("no-cache");
      expect(nonHashed.headers["Content-Encoding"]).toBe("gzip");

      // Update simulation: replace index.html with a new bundle hash -> old ETag must NOT return 304
      await writeFile(
        join(clientRoot, "index.html"),
        "<!doctype html><html data-theme=\"dark\"><body><script src=\"/console/assets/index-NEW98765.js\"></script></body></html>",
      );
      const updatedIndex = invoke(handler, "/console/objectives", {
        "accept-encoding": "gzip, br",
        "if-none-match": String(firstIndex.headers["ETag"]),
      });
      expect(updatedIndex.status).toBe(200);
      expect(updatedIndex.headers["ETag"]).not.toBe(firstIndex.headers["ETag"]);
      const htmlText = updatedIndex.headers["Content-Encoding"] === "br"
        ? zlib.brotliDecompressSync(updatedIndex.body).toString("utf8")
        : updatedIndex.body.toString("utf8");
      expect(htmlText).toContain("index-NEW98765.js");

      // Missing old hashed asset under /console/assets/ returns 404 (not stale HTML fallback)
      const missingChunk = invoke(handler, "/console/assets/index-OLD00000.js");
      expect(missingChunk.status).toBe(404);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never serves an installed screen from a Console that Desktop runs", async () => {
    const { root } = await createFixtureRoot();
    try {
      const handler = createStaticConsoleHandler(root, { desktopOnly: true });
      for (const pathname of ["/console", "/console/", "/console/index.html", "/console/objectives"]) {
        const page = invoke(handler, pathname);
        expect(page.status, pathname).toBe(403);
        expect(page.body.toString("utf8"), pathname).toContain("Fleet Desktop");
        expect(page.body.toString("utf8"), pathname).not.toContain("data-theme");
      }
      const script = invoke(handler, "/console/assets/index.js");
      expect(script.status).toBe(403);
      expect(script.body.toString("utf8")).toBe(JSON.stringify({ error: "desktop_app_required" }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
