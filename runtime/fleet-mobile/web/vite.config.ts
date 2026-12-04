import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const webRoot = path.resolve(__dirname);
const packageRoot = path.resolve(webRoot, "..");
const repoRoot = path.resolve(packageRoot, "../..");
const screenNodeModules = path.resolve(repoRoot, "runtime/fleet-screen/node_modules");
const outDir = path.resolve(packageRoot, "dist/console");

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".otf": "font/otf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function mimeFor(relativePath: string): string {
  const ext = path.extname(relativePath).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

function readGitCommit(): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return sha.length > 0 ? sha : "unknown";
  } catch {
    return "unknown";
  }
}

function walkRelativeFiles(rootDir: string, prefix = ""): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkRelativeFiles(abs, rel));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

interface ManifestFileEntry {
  readonly size: number;
  readonly sha256: string;
  readonly mime: string;
}

interface ConsoleAssetManifest {
  readonly version: 1;
  readonly commit: string;
  readonly entry: "index.html";
  readonly files: Readonly<Record<string, ManifestFileEntry>>;
}

function fleetMobileManifestPlugin(): Plugin {
  return {
    name: "fleet-mobile-console-manifest",
    closeBundle() {
      const allFiles = walkRelativeFiles(outDir)
        .filter((rel) => rel !== "manifest.json")
        .sort((a, b) => a.localeCompare(b));

      const files: Record<string, ManifestFileEntry> = {};
      for (const rel of allFiles) {
        if (rel.startsWith("/") || rel.includes("..") || rel.includes("\\")) {
          throw new Error(`Invalid relative output path in dist/console: ${rel}`);
        }
        if (rel.endsWith(".map")) {
          throw new Error(`Sourcemaps are forbidden in mobile embedded console output: ${rel}`);
        }
        const abs = path.join(outDir, rel);
        const bytes = readFileSync(abs);
        const st = statSync(abs);
        if (st.size !== bytes.byteLength) {
          throw new Error(`File size changed while reading ${rel}`);
        }
        files[rel] = {
          size: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          mime: mimeFor(rel),
        };
      }

      if (!files["index.html"]) {
        throw new Error("Mobile web build did not emit index.html");
      }

      const manifest: ConsoleAssetManifest = {
        version: 1,
        commit: readGitCommit(),
        entry: "index.html",
        files,
      };
      writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    },
  };
}

// Embedded mobile web bundle served by the native single-origin gateway under /console/ (mobile-internal-spec §3, §7).
export default defineConfig({
  root: webRoot,
  base: "/console/",
  assetsInclude: ["**/*.glb", "**/*.gltf"],
  esbuild: {
    jsx: "automatic",
  },
  plugins: [fleetMobileManifestPlugin()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@openuidev/devtools": path.resolve(webRoot, "openui-devtools-stub.ts"),
      // Align web bundle on fleet-screen's React 19.2.7 / ReactDOM / xterm instances (distinct from RN React).
      react: path.join(screenNodeModules, "react"),
      "react-dom": path.join(screenNodeModules, "react-dom"),
      "@xterm/addon-fit": path.join(screenNodeModules, "@xterm/addon-fit"),
      "@xterm/addon-unicode11": path.join(screenNodeModules, "@xterm/addon-unicode11"),
      "@xterm/addon-webgl": path.join(screenNodeModules, "@xterm/addon-webgl"),
      "@xterm/xterm": path.join(screenNodeModules, "@xterm/xterm"),
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    sourcemap: false,
    // Keep .glb/.gltf as static /console/assets/* files so CSP connect-src 'self' never blocks data: fetches.
    assetsInlineLimit: (filePath) => (/\.(?:glb|gltf)$/iu.test(filePath) ? false : undefined),
    rollupOptions: {
      output: {
        // Keep Three.js and xterm out of the entry chunk so initial paint does not parse 3D/terminal code.
        manualChunks(id) {
          if (id.includes("/node_modules/three/") || id.includes("\\node_modules\\three\\")) {
            return "three";
          }
          if (id.includes("/node_modules/@xterm/") || id.includes("\\node_modules\\@xterm\\")) {
            return "xterm";
          }
          return undefined;
        },
      },
    },
  },
});
