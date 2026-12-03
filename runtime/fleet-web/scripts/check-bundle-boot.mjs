import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Built `@fleet-console/web` bundle top-level evaluation smoke check.
 *
 * Evaluates every `<script type="module" src="...">` entry emitted into `dist/index.html`
 * inside Node with a minimal DOM global shim (and no `#app` mount root) so that Rollup/ESM
 * TDZ errors (e.g. `ReferenceError: Cannot access '...' before initialization`) or top-level
 * runtime crashes fail the build immediately without requiring a headless browser.
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_WEB_DIST_DIR = path.resolve(SCRIPT_DIR, "..", "dist");

function createFakeElement() {
  const noop = () => undefined;
  return {
    style: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    appendChild: (child) => child,
    removeChild: (child) => child,
    insertBefore: (child) => child,
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }),
    dataset: {},
    children: [],
    childNodes: [],
  };
}

function installMinimalBrowserGlobals() {
  const noop = () => undefined;
  const fakeDoc = {
    documentElement: createFakeElement(),
    head: createFakeElement(),
    body: createFakeElement(),
    visibilityState: "visible",
    hidden: false,
    readyState: "complete",
    // Intentionally return null so `main.tsx` evaluates every top-level module import without calling `mountScreen`.
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: createFakeElement,
    createElementNS: createFakeElement,
    createTextNode: () => ({}),
    createComment: () => ({}),
    addEventListener: noop,
    removeEventListener: noop,
  };
  const fakeWin = globalThis;
  Object.assign(globalThis, {
    window: fakeWin,
    self: fakeWin,
    document: fakeDoc,
    location: {
      protocol: "http:",
      host: "127.0.0.1:4173",
      hostname: "127.0.0.1",
      port: "4173",
      origin: "http://127.0.0.1:4173",
      pathname: "/console/",
      search: "",
      hash: "",
      href: "http://127.0.0.1:4173/console/",
    },
    history: { replaceState: noop, pushState: noop, state: null },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop, clear: noop, length: 0, key: () => null },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop, clear: noop, length: 0, key: () => null },
    matchMedia: () => ({
      matches: false,
      media: "",
      addEventListener: noop,
      removeEventListener: noop,
      addListener: noop,
      removeListener: noop,
      dispatchEvent: () => false,
    }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    CSS: { supports: () => false, escape: (value) => String(value) },
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => false,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: noop,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    EventSource: class { readyState = 1; close() {} addEventListener() {} removeEventListener() {} },
    HTMLElement: class {},
    Element: class {},
    Node: { ELEMENT_NODE: 1 },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
  });
  try {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent: "fleet-bundle-boot-smoke", language: "en-US", languages: ["en-US"], platform: "MacIntel", clipboard: {} },
    });
  } catch {
    // Node may expose a non-configurable navigator in some runtimes; keep the existing one.
  }
}

export function resolveModuleEntryScripts(distDir) {
  const indexHtmlPath = path.join(distDir, "index.html");
  if (!existsSync(indexHtmlPath)) {
    throw new Error(`Missing built index.html at ${indexHtmlPath}`);
  }
  const html = readFileSync(indexHtmlPath, "utf8");
  const scripts = [];
  const tagRe = /<script\b([^>]*)>/giu;
  for (const match of html.matchAll(tagRe)) {
    const attrs = match[1] ?? "";
    if (!/\btype\s*=\s*["']module["']/iu.test(attrs)) continue;
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/iu);
    if (!srcMatch?.[1]) continue;
    const rawSrc = srcMatch[1];
    const relSrc = rawSrc.replace(/^\/console\//u, "").replace(/^\//u, "");
    const resolved = path.resolve(distDir, relSrc);
    if (!resolved.startsWith(path.resolve(distDir) + path.sep) || !existsSync(resolved)) {
      throw new Error(`Module entry script "${rawSrc}" not found under ${distDir}`);
    }
    scripts.push(resolved);
  }
  if (scripts.length === 0) {
    throw new Error(`No <script type="module" src="..."> entry found in ${indexHtmlPath}`);
  }
  return scripts;
}

async function runCli() {
  const args = process.argv.slice(2);
  let distDir = DEFAULT_WEB_DIST_DIR;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--dist" && args[i + 1]) {
      distDir = path.resolve(args[i + 1]);
      i += 1;
    }
  }

  const uncaughtErrors = [];
  process.on("uncaughtException", (error) => uncaughtErrors.push(error));
  process.on("unhandledRejection", (reason) => uncaughtErrors.push(reason));

  installMinimalBrowserGlobals();
  const entries = resolveModuleEntryScripts(distDir);
  const startedAt = Date.now();
  for (const entry of entries) {
    await import(pathToFileURL(entry).href);
  }
  await new Promise((resolve) => setImmediate(resolve));

  if (uncaughtErrors.length > 0) {
    throw uncaughtErrors[0];
  }
  const elapsedMs = Date.now() - startedAt;
  const names = entries.map((entry) => path.relative(distDir, entry)).join(", ");
  console.log(`Bundle boot smoke passed (${names}, ${elapsedMs}ms)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli()
    .then(() => {
      process.exit(0);
    })
    .catch((error) => {
      const message = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
      console.error(`Bundle boot smoke failed:\n${message}`);
      process.exit(1);
    });
}
