import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Built browser/renderer bundle top-level evaluation smoke check.
 *
 * Evaluates every `<script type="module" src="...">` entry emitted into one or more
 * built HTML documents inside Node with a minimal DOM global shim (and no `#app`
 * mount root) so that Rollup/ESM TDZ errors (e.g. `ReferenceError: Cannot access
 * '...' before initialization`) or top-level runtime crashes fail the build
 * immediately without requiring a headless browser.
 */

const MISSING_MOUNT_ROOT_RE = /^.+ mount root #app is missing\.$/u;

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

export function installMinimalBrowserGlobals() {
  const noop = () => undefined;
  const state = { lookedUpAppRoot: false };
  const fakeDoc = {
    documentElement: createFakeElement(),
    head: createFakeElement(),
    body: createFakeElement(),
    visibilityState: "visible",
    hidden: false,
    readyState: "complete",
    // Intentionally return null so entry modules evaluate every top-level import without mounting React.
    querySelector: (selector) => {
      if (typeof selector === "string" && selector.includes("#app")) {
        state.lookedUpAppRoot = true;
      }
      return null;
    },
    querySelectorAll: () => [],
    getElementById: (id) => {
      if (id === "app") {
        state.lookedUpAppRoot = true;
      }
      return null;
    },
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
  return state;
}

export function isAllowedMissingMountRootError(error, lookedUpAppRoot) {
  return (
    lookedUpAppRoot === true &&
    error instanceof Error &&
    Object.getPrototypeOf(error) === Error.prototype &&
    MISSING_MOUNT_ROOT_RE.test(error.message)
  );
}

export function resolveModuleEntryScripts(distDir, htmlFile = "index.html") {
  const resolvedDist = path.resolve(distDir);
  const htmlPath = path.resolve(resolvedDist, htmlFile);
  if (!htmlPath.startsWith(resolvedDist + path.sep) || !existsSync(htmlPath)) {
    throw new Error(`Missing built HTML document "${htmlFile}" at ${htmlPath}`);
  }
  const html = readFileSync(htmlPath, "utf8");
  const scripts = [];
  const tagRe = /<script\b([^>]*)>/giu;
  for (const match of html.matchAll(tagRe)) {
    const attrs = match[1] ?? "";
    if (!/\btype\s*=\s*["']module["']/iu.test(attrs)) continue;
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/iu);
    if (!srcMatch?.[1]) continue;
    const rawSrc = srcMatch[1];
    const relSrc = rawSrc.replace(/^\/console\//u, "").replace(/^\//u, "");
    const resolved = path.resolve(resolvedDist, relSrc);
    if (!resolved.startsWith(resolvedDist + path.sep) || !existsSync(resolved)) {
      throw new Error(`Module entry script "${rawSrc}" not found under ${resolvedDist}`);
    }
    scripts.push(resolved);
  }
  if (scripts.length === 0) {
    throw new Error(`No <script type="module" src="..."> entry found in ${htmlPath}`);
  }
  return scripts;
}

export function parseCliArgs(args, defaultDistDir = null) {
  let distDir = defaultDistDir ? path.resolve(defaultDistDir) : null;
  const htmlFiles = [];
  let allowMissingRoot = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--dist" && args[i + 1]) {
      distDir = path.resolve(args[i + 1]);
      i += 1;
    } else if (arg === "--html" && args[i + 1]) {
      htmlFiles.push(args[i + 1]);
      i += 1;
    } else if (arg === "--allow-missing-root") {
      allowMissingRoot = true;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (!distDir) {
    throw new Error("Missing required --dist <dir> argument");
  }
  return {
    distDir,
    htmlFiles: htmlFiles.length > 0 ? htmlFiles : ["index.html"],
    allowMissingRoot,
  };
}

async function evaluateSingleHtml({ distDir, htmlFile, allowMissingRoot }) {
  const uncaughtErrors = [];
  const onUncaught = (error) => uncaughtErrors.push(error);
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);

  try {
    const domState = installMinimalBrowserGlobals();
    const entries = resolveModuleEntryScripts(distDir, htmlFile);
    const startedAt = Date.now();
    for (const entry of entries) {
      try {
        await import(pathToFileURL(entry).href);
      } catch (error) {
        if (!allowMissingRoot || !isAllowedMissingMountRootError(error, domState.lookedUpAppRoot)) {
          throw error;
        }
      }
    }
    await new Promise((resolve) => setImmediate(resolve));

    if (uncaughtErrors.length > 0) {
      throw uncaughtErrors[0];
    }
    const elapsedMs = Date.now() - startedAt;
    const names = entries.map((entry) => path.relative(distDir, entry)).join(", ");
    console.log(`Bundle boot smoke passed (${htmlFile}: ${names}, ${elapsedMs}ms)`);
  } finally {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onUncaught);
  }
}

export async function runBundleBootCli(args = process.argv.slice(2), options = {}) {
  const { distDir, htmlFiles, allowMissingRoot } = parseCliArgs(args, options.defaultDistDir ?? null);
  if (htmlFiles.length === 1) {
    await evaluateSingleHtml({ distDir, htmlFile: htmlFiles[0], allowMissingRoot });
    return;
  }

  // Evaluate each HTML entry document in a fresh Node process so shared chunks are
  // evaluated in each document's own cold-start ESM import order.
  const selfPath = fileURLToPath(import.meta.url);
  for (const htmlFile of htmlFiles) {
    const childArgs = [selfPath, "--dist", distDir, "--html", htmlFile];
    if (allowMissingRoot) childArgs.push("--allow-missing-root");
    const result = spawnSync(process.execPath, childArgs, { stdio: "inherit" });
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      return;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBundleBootCli()
    .then(() => {
      process.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
    })
    .catch((error) => {
      const message = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
      console.error(`Bundle boot smoke failed:\n${message}`);
      process.exit(1);
    });
}
