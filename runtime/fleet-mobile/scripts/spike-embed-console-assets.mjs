#!/usr/bin/env node
/**
 * Spike helper: copies runtime/fleet-console/dist/client into the Android module's
 * assets/console/ directory and writes a deterministic manifest.json with size, sha256, and MIME.
 * Fails loudly if dist/client is missing or index.html is absent.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(scriptDir, "..");
const consoleClientDir = path.resolve(mobileRoot, "../fleet-console/dist/client");
const outDir = path.join(mobileRoot, "modules/fleet-console-view/android/src/main/assets/console");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
};

if (!fs.existsSync(path.join(consoleClientDir, "index.html"))) {
  throw new Error(`Missing console client build at ${consoleClientDir}`);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const files = {};
let totalRaw = 0;
let totalDeflate = 0;
let fontRaw = 0;
let fontDeflate = 0;
let fontCount = 0;
let codeRaw = 0;
let codeDeflate = 0;
let codeCount = 0;

function walk(cur, prefix = "") {
  for (const ent of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (ent.name.endsWith(".map")) continue; // Never ship sourcemaps (spec §7)
    const full = path.join(cur, ent.name);
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      walk(full, rel);
      continue;
    }
    const buf = fs.readFileSync(full);
    const ext = path.extname(ent.name).toLowerCase();
    const mime = MIME[ext] ?? "application/octet-stream";
    const dst = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);

    const deflateSize = zlib.deflateRawSync(buf, { level: 6 }).byteLength;
    totalRaw += buf.byteLength;
    totalDeflate += deflateSize;
    if (ext === ".woff2" || ext === ".woff" || ext === ".ttf") {
      fontRaw += buf.byteLength;
      fontDeflate += deflateSize;
      fontCount += 1;
    } else {
      codeRaw += buf.byteLength;
      codeDeflate += deflateSize;
      codeCount += 1;
    }

    files[rel] = {
      size: buf.byteLength,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      mime,
    };
  }
}

walk(consoleClientDir);

const manifest = {
  version: 1,
  commit: "f8ef899ee-spike",
  entry: "index.html",
  files,
};
const manifestJson = JSON.stringify(manifest, null, 2) + "\n";
fs.writeFileSync(path.join(outDir, "manifest.json"), manifestJson);

console.log(
  JSON.stringify(
    {
      outDir,
      fileCount: Object.keys(files).length,
      manifestBytes: Buffer.byteLength(manifestJson),
      totalRawBytes: totalRaw,
      totalDeflateBytes: totalDeflate,
      fonts: { count: fontCount, rawBytes: fontRaw, deflateBytes: fontDeflate },
      codeAndOther: { count: codeCount, rawBytes: codeRaw, deflateBytes: codeDeflate },
    },
    null,
    2,
  ),
);
