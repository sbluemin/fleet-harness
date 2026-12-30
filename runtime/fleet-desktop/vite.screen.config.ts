import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { worldAssets } from "../../scripts/world-assets.mjs";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const screenDir = path.resolve(desktopDir, "screen");

function resolvePackageRoot(moduleId: string, pkgName: "react" | "react-dom"): string | null {
  const cleanId = moduleId.split("?")[0]?.replaceAll("\\", "/") ?? "";
  if (cleanId.startsWith("\0")) return null;
  const marker = `/node_modules/${pkgName}/`;
  const idx = cleanId.lastIndexOf(marker);
  if (idx === -1) return null;
  const candidate = cleanId.slice(0, idx + marker.length - 1);
  try {
    return fs.realpathSync(candidate);
  } catch {
    return candidate;
  }
}

/**
 * Verifies that `dist/screen/` bundles at most one physical copy of `react` and `react-dom`,
 * even when sibling workspace packages resolve different React ranges.
 */
function verifySingleReactCopy(): Plugin {
  return {
    name: "verify-single-react-copy",
    enforce: "post",
    generateBundle(_options, bundle) {
      const reactRoots = new Set<string>();
      const reactDomRoots = new Set<string>();

      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of Object.keys(output.modules)) {
          const reactRoot = resolvePackageRoot(id, "react");
          if (reactRoot) reactRoots.add(reactRoot);
          const reactDomRoot = resolvePackageRoot(id, "react-dom");
          if (reactDomRoot) reactDomRoots.add(reactDomRoot);
        }
      }

      if (reactRoots.size !== 1 || reactDomRoots.size !== 1) {
        this.error(
          `Expected exactly 1 bundled copy of react and react-dom in dist/screen, found `
            + `react=${reactRoots.size} (${[...reactRoots].join(", ") || "none"}), `
            + `react-dom=${reactDomRoots.size} (${[...reactDomRoots].join(", ") || "none"}).`,
        );
      }

      // Contract v0.30 deep-route reload + strict CSP check on emitted HTML documents.
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== "asset" || !fileName.endsWith(".html")) continue;
        const html = typeof output.source === "string" ? output.source : new TextDecoder().decode(output.source);
        if (fileName === "index.html") {
          // Panel overrides also mention the modifier. Require the shared base rule itself.
          const styles = html.matchAll(/<link\b(?=[^>]*\brel="stylesheet")[^>]*\bhref="\/([^"]+)"/gu);
          const hasCompactRows = [...styles].some(([, href]) => {
            const css = href && bundle[href];
            if (!css || css.type !== "asset") return false;
            const text = typeof css.source === "string" ? css.source : new TextDecoder().decode(css.source);
            return /(?:^|\})\s*(?:\.[\w-]+)*\.side-bar-cluster-row--compact-objective\s*\{/u.test(text);
          });
          if (!hasCompactRows) this.error("Companion chat is missing the compact objective row stylesheet.");
        }
        if (/<script(?![^>]*\bsrc=)/iu.test(html) || /<style\b/iu.test(html)) {
          this.error(`Emitted HTML ${fileName} contains an inline <script> or <style> (violates strict CSP).`);
        }
        for (const match of html.matchAll(/(?:src|href)="([^"]+)"/gu)) {
          const url = match[1] ?? "";
          if (!url.startsWith("/")) {
            this.error(`Emitted HTML ${fileName} contains non-absolute asset URL "${url}" (breaks deep-route reload).`);
          }
        }
      }

      // The detached viewer has no Console transport or shell. Only its shared media renderer
      // and shared presence surface leaves may come from fleet-screen; inspect every reachable
      // static and dynamic chunk below.
      const screenMarker = "/runtime/fleet-screen/";
      const detachedScreenFiles = new Set([
        "foundation/remote-stream/index.ts",
        "foundation/remote-stream/decoder.ts",
        "foundation/remote-stream/framing.ts",
        "foundation/remote-stream/session.ts",
        "foundation/remote-stream/RemoteStreamCanvas.tsx",
        "connection/presence-client.ts",
        "connection/presence-surface.ts",
        "connection/presence-pointer.ts",
        "connection/presence-pointer-dom.ts",
        "core/client/src/runtime/server-presence.ts",
        "core/client/src/i18n/messages/chrome.ts",
      ]);
      // Released Browser chrome uses popup primitives and the commodore's space avatar.
      // Allow their exact UI leaves, not the UI package or its other dependencies.
      const detachedChromeUiFiles = new Set([
        "foundation/ui/popup-layer.tsx",
        "foundation/ui/console-area.ts",
        "features/character/portrait/mongle-avatar.tsx",
        "features/character/portrait/mongle-renderer.ts",
        "features/character/portrait/mongle-loop.ts",
        "features/character/portrait/render-budget.ts",
        "features/character/look/mongle-palette.ts",
        "features/character/look/mongle-glsl.ts",
        "features/character/look/body-glsl.ts",
        "features/character/look/hat-glsl.ts",
        "features/character/look/insignia-glsl.ts",
        "features/character/look/surface-values.ts",
        "features/character/motion/math.ts",
        "features/character/motion/mongle-portrait-motion.ts",
        "foundation/ui/frame-sheet.ts",
        "foundation/ui/hidden-rest.ts",
      ]);
      const bwHtmlOutput = bundle["browser-window.html"];
      if (!bwHtmlOutput || bwHtmlOutput.type !== "asset") {
        this.error("Detached browser-window.html is missing; cannot verify its dependency graph.");
      }
      {
        const html = typeof bwHtmlOutput.source === "string"
          ? bwHtmlOutput.source
          : new TextDecoder().decode(bwHtmlOutput.source);
        const visited = new Set<string>();
        const queue: string[] = [];
        for (const match of html.matchAll(/(?:src|href)="\/([^"]+\.js)"/gu)) {
          // theme-boot.js is Desktop's blocking classic script copied verbatim from public/.
          if (match[1] && match[1] !== "theme-boot.js") queue.push(match[1]);
        }
        if (!queue.length) this.error("Detached browser-window.html has no JavaScript entry to verify.");
        while (queue.length > 0) {
          const chunkName = queue.shift()!;
          if (visited.has(chunkName)) continue;
          visited.add(chunkName);
          const chunk = bundle[chunkName];
          if (!chunk || chunk.type !== "chunk") this.error(`Missing detached browser chunk: ${chunkName}`);
          for (const modId of Object.keys(chunk.modules)) {
            const norm = modId.replaceAll("\\", "/");
            const at = norm.lastIndexOf(screenMarker);
            if (at < 0) continue;
            const file = norm.slice(at + screenMarker.length);
            if (!file.endsWith(".css") && !detachedScreenFiles.has(file) && !detachedChromeUiFiles.has(file)) {
              this.error(
                `Detached browser-window.html must not bundle fleet-screen JS (found "${norm}" in chunk "${chunkName}").`,
              );
            }
          }
          for (const dep of [...chunk.imports, ...chunk.dynamicImports]) {
            queue.push(dep);
          }
        }
      }

      console.info(`[verify-single-react-copy] ok: react=1 (${[...reactRoots][0]}), react-dom=1 (${[...reactDomRoots][0]})`);
    },
  };
}

/**
 * Vite build for Desktop-owned renderer documents served from `fleet-desktop://app/`.
 */
export default defineConfig({
  root: screenDir,
  publicDir: path.resolve(screenDir, "public"),
  base: "/",
  plugins: [react(), worldAssets(), verifySingleReactCopy()],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  build: {
    outDir: path.resolve(desktopDir, "dist/screen"),
    emptyOutDir: true,
    target: "chrome140",
    rollupOptions: {
      input: {
        index: path.resolve(screenDir, "index.html"),
        popup: path.resolve(screenDir, "popup.html"),
        browserWindow: path.resolve(screenDir, "browser-window.html"),
        companionOverlay: path.resolve(screenDir, "companion-overlay.html"),
      },
    },
  },
});
