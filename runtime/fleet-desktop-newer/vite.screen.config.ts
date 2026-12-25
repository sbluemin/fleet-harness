import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const screenDir = path.resolve(desktopDir, "screen");
const fleetScreenDir = fs.realpathSync(path.resolve(desktopDir, "../fleet-screen"));

function normalizePath(p: string): string {
  return p.split("?")[0]!.replaceAll("\\", "/");
}

function canonicalPath(p: string): string {
  const clean = normalizePath(p);
  try {
    return fs.realpathSync(clean).replaceAll("\\", "/");
  } catch {
    return clean;
  }
}

interface TextPatch {
  readonly label: string;
  readonly target: string;
  readonly replacement: string;
}

/**
 * Drops Fleet Browser UI from `@fleet-console/screen` without modifying `runtime/fleet-screen`:
 * - Replaces Fleet Browser modules with local stubs under `screen/no-browser/`
 * - Applies fail-loud transforms where Fleet Chrome / Computer Use / Settings share a file
 * - Routes all external links directly to `slots.shell.openExternal` (OS default browser)
 * - Fails the build if any targeted upstream path or snippet moves or disappears so Fleet Browser
 *   cannot silently reappear after an upstream refactor.
 */
function noFleetBrowserPlugin(): Plugin {
  const replacements = new Map<string, string>([
    [
      path.resolve(fleetScreenDir, "features/workspace/client/conversation/context-rail/browser-chip.tsx"),
      path.resolve(screenDir, "no-browser/browser-chip.tsx"),
    ],
    [
      path.resolve(fleetScreenDir, "features/browser/client/browser-activity.tsx"),
      path.resolve(screenDir, "no-browser/browser-activity.tsx"),
    ],
    [
      path.resolve(fleetScreenDir, "features/browser/client/browser-column.tsx"),
      path.resolve(screenDir, "no-browser/browser-column.tsx"),
    ],
    [
      path.resolve(fleetScreenDir, "features/browser/client/browser-session-host.tsx"),
      path.resolve(screenDir, "no-browser/browser-session-host.tsx"),
    ],
    [
      path.resolve(fleetScreenDir, "features/browser/client/global-link.ts"),
      path.resolve(screenDir, "no-browser/global-link.ts"),
    ],
    [
      path.resolve(fleetScreenDir, "features/browser/client/suggestion-settings.ts"),
      path.resolve(screenDir, "no-browser/suggestion-settings.ts"),
    ],
    [
      path.resolve(fleetScreenDir, "features/execution/client/agent/link-open.tsx"),
      path.resolve(screenDir, "no-browser/link-open.tsx"),
    ],
  ]);

  const canonicalReplacements = new Map<string, string>();
  for (const [src, dst] of replacements) {
    canonicalReplacements.set(canonicalPath(src), canonicalPath(dst));
  }

  const transforms = new Map<string, readonly TextPatch[]>([
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/settings/client/sections.tsx")),
      [
        {
          label: "settings.browserSettingsSectionVisible",
          target: `export function browserSettingsSectionVisible(input: {
  readonly hasNativePages: boolean;
  readonly managedTarget?: boolean;
  readonly state: GlobalSettingsState | null;
  readonly engine: BrowserEngineState;
}): boolean {
  if (!input.hasNativePages || input.managedTarget === false) return false;
  if (input.engine === null) return input.state?.remoteAccess !== undefined;
  if (input.state !== null && input.state.remoteAccess === undefined) return false;
  return input.engine.surfaceMode === "native" && input.engine.executionHost.status !== "unmanaged";
}`,
          replacement: `export function browserSettingsSectionVisible(input: {
  readonly hasNativePages: boolean;
  readonly managedTarget?: boolean;
  readonly state: GlobalSettingsState | null;
  readonly engine: BrowserEngineState;
}): boolean {
  if (input.managedTarget === false) return false;
  return input.state === null ? true : input.state.remoteAccess !== undefined;
}`,
        },
        {
          label: "settings.browserSectionKeywords",
          target: `entries: [t("settings.core.browser.keywords"), "비밀번호", "자동완성", "검색어 제안", "Google", "Fleet Browser", "Fleet Chrome", "플릿 크롬", "Chrome", "크롬", "확장", "재연결", "extension", "reconnect", "password", "autofill"],`,
          replacement: `entries: ["Fleet Chrome", "플릿 크롬", "Chrome", "크롬", "확장", "재연결", "extension", "reconnect"],`,
        },
        {
          label: "settings.browserSectionBody",
          target: `case "browser":
      return <><BrowserSuggestionsCard /><FleetChromeCard /><PasswordManagerCard /></>;`,
          replacement: `case "browser":
      return <FleetChromeCard />;`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/settings/client/settings-search-index.ts")),
      [
        {
          label: "settingsSearch.browserItems",
          target: `  if (available.has("browser")) {
    const browserLabel = coreLabel("browser", t("settings.core.browser.label"));
    const browserT = getBrowserT(locale);
    const passwordsTitle = browserT("terminal.browser.passwords.title");
    items.push(
      makeItem({
        id: "browser-suggestions",
        sectionId: "browser",
        label: browserT("terminal.browser.suggestions.title"),
        path: \`\${browserLabel} › \${browserT("terminal.browser.title")}\`,
        directAliases: ["검색어 제안", "주소 제안", "search suggestions", "autocomplete"],
        keywords: ["browser google address 플릿 브라우저 주소 자동완성"],
      }),
      makeItem({
        id: "browser-fleet-chrome",
        sectionId: "browser",
        label: browserT("terminal.browser.chrome.title"),
        path: \`\${browserLabel} › \${browserT("terminal.browser.chrome.title")}\`,
        directAliases: ["플릿 크롬", "Fleet Chrome", "크롬", "chrome"],
        keywords: ["확장 extension 연결 connect 재연결 reconnect 다시 연결 끊김 disconnected chrome://extensions 로그인된 signed-in"],
      }),
      makeItem({
        id: "browser-password-offer",
        sectionId: "browser",
        label: browserT("terminal.browser.passwords.offer"),
        path: \`\${browserLabel} › \${passwordsTitle}\`,
        directAliases: ["비밀번호 저장 제안", "비밀번호", "offer to save passwords", "password"],
        keywords: ["password autofill 자동완성"],
      }),
      makeItem({
        id: "browser-password-list",
        sectionId: "browser",
        label: passwordsTitle,
        path: \`\${browserLabel} › \${passwordsTitle}\`,
        directAliases: ["저장된 비밀번호", "비밀번호 금고", "saved passwords", "password vault"],
        keywords: ["account site 계정 사이트"],
      }),
      makeItem({
        id: "browser-password-never",
        sectionId: "browser",
        label: browserT("terminal.browser.passwords.neverTitle"),
        path: \`\${browserLabel} › \${passwordsTitle}\`,
        directAliases: ["저장 안 함", "never save passwords"],
        keywords: ["password exception 비밀번호 예외"],
      }),
    );
  }`,
          replacement: `  if (available.has("browser")) {
    const browserLabel = coreLabel("browser", t("settings.core.browser.label"));
    const browserT = getBrowserT(locale);
    items.push(
      makeItem({
        id: "browser-fleet-chrome",
        sectionId: "browser",
        label: browserT("terminal.browser.chrome.title"),
        path: \`\${browserLabel} › \${browserT("terminal.browser.chrome.title")}\`,
        directAliases: ["플릿 크롬", "Fleet Chrome", "크롬", "chrome"],
        keywords: ["확장 extension 연결 connect 재연결 reconnect 다시 연결 끊김 disconnected chrome://extensions 로그인된 signed-in"],
      }),
    );
  }`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/browser/client/browser-tab-preview.tsx")),
      [
        {
          label: "browserTabPreview.chromeOnlyEnabled",
          target: `  const enabled = managedDesktop && hasNativePages && surfaceAllowed;`,
          replacement: `  const enabled = managedDesktop;`,
        },
        {
          label: "browserTabPreview.filterChromeOnly",
          target: `  const previews = useMemo(() => rawPreviews.filter((item) => item.source !== "chrome"
    || (activeServerStatus === "open" && !endedChrome.includes(item.tabId))), [rawPreviews, activeServerStatus, endedChrome]);`,
          replacement: `  const previews = useMemo(() => rawPreviews.filter((item) => item.source === "chrome"
    && activeServerStatus === "open" && !endedChrome.includes(item.tabId)), [rawPreviews, activeServerStatus, endedChrome]);`,
        },
        {
          label: "browserTabPreview.disableHandoffReturnCue",
          target: `  const effectiveReturnCue = enabled && rawReturnCue !== null && rawReturnCue.helpedSpaceId !== commodoreSpaceId
    ? rawReturnCue
    : null;`,
          replacement: `  const effectiveReturnCue = null;`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/execution/client/agent/index.tsx")),
      [
        {
          label: "agent.dropBrowserCompanionShortcut",
          target: `  companions: [
    // 플릿 브라우저 — 표면(칸·독립 창)과 그 안의 화면은 Desktop 셸이 그린다. 이 선언은 캡션의 지구본 문과 Alt+B 만 맡고 Console 에는 그릴 것이 없다.
    { id: BROWSER_COMPANION_ID, title: (locale) => getT(locale)("terminal.companion.browser"), defaultHidden: true, shortcut: { code: "KeyB", label: "B" }, render: () => null },
  ],`,
          replacement: `  companions: [],`,
        },
        {
          label: "agent.dropBrowserObjectiveMark",
          target: `      <ObjectiveUseBadge active={using.browser} kind="browser" label={t("terminal.browser.agentUsing")} />`,
          replacement: ``,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/browser/client/browser-surface.ts")),
      [
        {
          label: "browserSurface.noHandoffBadge",
          target: `export function useCommodoreBrowserHandoff(commodoreId: string | null): BrowserHandoffItem | null {
  const handoffs = useBrowserHandoffs();
  if (!commodoreId) return null;
  return handoffs.find((item) => item.commodoreId === commodoreId) ?? null;
}`,
          replacement: `export function useCommodoreBrowserHandoff(_commodoreId: string | null): BrowserHandoffItem | null {
  return null;
}`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/execution/client/agent/openui-boundary.tsx")),
      [
        {
          label: "openuiBoundary.openExternalDirect",
          target: `import { openInDefaultOsBrowser } from "@fleet-console/link/core";`,
          replacement: `import { getScreenSlots } from "../../../../core/client/src/runtime/screen-runtime.js";
const openInDefaultOsBrowser = (url: string) => { getScreenSlots()?.shell.openExternal(url); };`,
        },
        {
          label: "openuiBoundary.pluginBoundaryNoLinkCard",
          target: `  const choose = React.useCallback((url: string, at: LinkOpenAt) => {
    if (engine !== null && !engine.available) { openInDefaultOsBrowser(url); return true; }
    setPending({ url, at });
    return true;
  }, [engine]);`,
          replacement: `  const choose = React.useCallback((url: string, _at: LinkOpenAt) => {
    openInDefaultOsBrowser(url);
    return true;
  }, []);`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/browser/client/i18n.ts")),
      [
        {
          label: "browserI18n.chromeIntroEn",
          target: `"terminal.browser.chrome.intro": "Use your signed-in Chrome alongside Fleet Browser.",`,
          replacement: `"terminal.browser.chrome.intro": "Use your signed-in Chrome directly with Fleet.",`,
        },
        {
          label: "browserI18n.chromeIntroKo",
          target: `"terminal.browser.chrome.intro": "로그인된 일반 Chrome을 플릿 브라우저와 별도로 연결해요.",`,
          replacement: `"terminal.browser.chrome.intro": "로그인된 일반 Chrome을 연결해요.",`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/onboarding/client/fleet-chrome-intro.tsx")),
      [
        {
          label: "onboarding.fleetChromeIntroSingleCard",
          target: `{(["chrome", "browser"] as const).map((tool) => (`,
          replacement: `{(["chrome"] as const).map((tool) => (`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/commodore/client/composer-tool-items.tsx")),
      [
        {
          label: "composerToolItems.dropFleetBrowserTool",
          target: `  const plugins = [
    item({ kind: "tool", id: "browser" }, browser, t("composer.deck.browserDesc"), tools.browser.disabledReason),
    ...(tools.chrome.connected
      ? [item({ kind: "tool", id: "chrome" }, t("composer.deck.chrome"), t("composer.deck.chromeDesc"), null)]
      : chromeSettingsItems(tools.chrome, t)),
    item({ kind: "tool", id: "computer" }, t("composer.deck.computer"), t("composer.deck.computerDesc"), tools.computer.disabledReason),
  ];`,
          replacement: `  const plugins = [
    ...(tools.chrome.connected
      ? [item({ kind: "tool", id: "chrome" }, t("composer.deck.chrome"), t("composer.deck.chromeDesc"), null)]
      : chromeSettingsItems(tools.chrome, t)),
    item({ kind: "tool", id: "computer" }, t("composer.deck.computer"), t("composer.deck.computerDesc"), tools.computer.disabledReason),
  ];`,
        },
        {
          label: "composerToolItems.dropFleetBrowserTabs",
          target: `  return { plugins, tabs: tabs.length ? [{ id: "tabs", title: t("composer.deck.section.tabs"), items: tabs }] : [] };`,
          replacement: `  void tabs;
  return { plugins, tabs: [] };`,
        },
      ],
    ],
    [
      canonicalPath(path.resolve(fleetScreenDir, "features/browser/client/fleet-chrome-card.tsx")),
      [
        {
          label: "fleetChromeCard.setupOwnedByOtherApp",
          target: `    const status = await readChromeStatus(await activeServer.request(SETUP_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }));`,
          replacement: `    const res = await activeServer.request(SETUP_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: unknown } | null;
      if (body?.error === "host_owned_by_other_app" && current === generation && getActiveServer()?.id === activeId) {
        publish({
          ...snapshot,
          status: snapshot.status ? { ...snapshot.status, error: "host_owned_by_other_app" } : snapshot.status,
          loading: false,
          busy: false,
          feedback: null,
        });
        return;
      }
      throw new Error(\`fleet_chrome_http_\${res.status}\`);
    }
    const status = await readChromeStatus(res);`,
        },
        {
          label: "fleetChromeCard.locale",
          target: `  const t = getBrowserT(useConsoleLocale());`,
          replacement: `  const locale = useConsoleLocale();
  const t = getBrowserT(locale);`,
        },
        {
          label: "fleetChromeCard.feedbackOwnedByOtherApp",
          target: `  const feedbackText = feedback === null
    ? null
    : feedback.kind === "setup_failed"`,
          replacement: `  const ownedByOtherApp = status?.error === "host_owned_by_other_app";
  const feedbackText = feedback === null || (ownedByOtherApp && feedback.kind === "setup_failed")
    ? null
    : feedback.kind === "setup_failed"`,
        },
        {
          label: "fleetChromeCard.errorOwnedByOtherApp",
          target: `  // Preparing or updating while disconnected also lets another profile connect, so name the button shown now.
  const errorText = status?.error !== "multi_profile_conflict"
    ? status?.error`,
          replacement: `  // Preparing or updating while disconnected also lets another profile connect, so name the button shown now.
  const errorText = status?.error === "host_owned_by_other_app"
    ? (locale === "ko"
        ? "Chrome은 이미 다른 Fleet Console 앱에 연결돼 있어요. 이 앱에서는 연결할 수 없어요."
        : "Chrome is already connected to another Fleet Console app, so this app can't connect to it.")
    : status?.error !== "multi_profile_conflict"
    ? status?.error`,
        },
      ],
    ],
  ]);

  let isBuild = false;
  const hitReplacements = new Set<string>();
  const hitTransforms = new Set<string>();

  return {
    name: "no-fleet-browser",
    enforce: "pre",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    buildStart() {
      for (const [src, dst] of replacements) {
        if (!fs.existsSync(src)) {
          this.error(`[no-fleet-browser] Original Fleet Browser module is missing: ${src}`);
        }
        if (!fs.existsSync(dst)) {
          this.error(`[no-fleet-browser] Local replacement module is missing: ${dst}`);
        }
      }
      for (const targetFile of transforms.keys()) {
        if (!fs.existsSync(targetFile)) {
          this.error(`[no-fleet-browser] Transform target module is missing: ${targetFile}`);
        }
      }
    },
    async resolveId(source, importer, options) {
      if (!importer || source.startsWith("\0")) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || resolved.external) return null;
      const key = canonicalPath(resolved.id);
      const replacement = canonicalReplacements.get(key);
      if (!replacement) return null;
      hitReplacements.add(key);
      return replacement;
    },
    transform(code, id) {
      const key = canonicalPath(id);
      const patches = transforms.get(key);
      if (!patches) return null;
      let next = code;
      for (const patch of patches) {
        if (!next.includes(patch.target)) {
          this.error(
            `[no-fleet-browser] Expected snippet "${patch.label}" not found in ${id}. `
              + "Upstream fleet-screen changed; update noFleetBrowserPlugin in vite.screen.config.ts.",
          );
        }
        next = next.replace(patch.target, patch.replacement);
      }
      hitTransforms.add(key);
      return { code: next, map: null };
    },
    buildEnd(err) {
      if (err || !isBuild) return;
      for (const key of canonicalReplacements.keys()) {
        if (!hitReplacements.has(key)) {
          this.error(
            `[no-fleet-browser] Replacement for ${key} was never triggered during build. `
              + "Check whether upstream moved or renamed the module.",
          );
        }
      }
      for (const key of transforms.keys()) {
        if (!hitTransforms.has(key)) {
          this.error(
            `[no-fleet-browser] Transform for ${key} was never triggered during build. `
              + "Check whether upstream moved or renamed the module.",
          );
        }
      }
    },
  };
}

/**
 * Keeps `scrollbar-gutter: stable` / `stable both-edges` geometry identical to Electron in WKWebView:
 * - Guards that every `fleet-screen` stylesheet declaring `scrollbar-gutter: stable` is covered by
 *   the `html[data-fleet-webview="webkit"]` `overflow-y: scroll` rule in `screen/base.css`.
 * - Adjusts `chat-view.tsx`'s `--agent-chat-gutter` measurement on WKWebView, where `clientWidth`
 *   only subtracts one scrollbar edge (10px) under `stable both-edges` even though both edges
 *   reserve 10px in layout (Chromium subtracts both edges = 20px, so `/ 2` gives 10px there).
 */
function webkitScrollbarGutterPlugin(): Plugin {
  const coveredCssFiles = new Set<string>([
    canonicalPath(path.resolve(fleetScreenDir, "features/execution/client/agent/chat/chat.css")),
    canonicalPath(path.resolve(fleetScreenDir, "features/execution/client/agent/chat/group/group-chat.css")),
    canonicalPath(path.resolve(fleetScreenDir, "features/commodore/client/commodore-objective-panel.css")),
    canonicalPath(path.resolve(fleetScreenDir, "features/commodore/client/commodore-plugins-stage.css")),
  ]);
  const chatViewPath = canonicalPath(path.resolve(fleetScreenDir, "features/execution/client/agent/chat/chat-view.tsx"));
  const chatViewTarget = `const gutter = bothEdges ? Math.max(0, (log.offsetWidth - log.clientWidth) / 2) : 0;`;
  const chatViewReplacement = `const gutterDivisor = typeof document !== "undefined" && document.documentElement.dataset.fleetWebview === "webkit" ? 1 : 2;
      const gutter = bothEdges ? Math.max(0, (log.offsetWidth - log.clientWidth) / gutterDivisor) : 0;`;
  const SCROLLBAR_GUTTER_STABLE = /scrollbar-gutter\s*:\s*stable\b/iu;

  let isBuild = false;
  let hitChatView = false;
  const hitCssFiles = new Set<string>();

  return {
    name: "webkit-scrollbar-gutter",
    enforce: "pre",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    buildStart() {
      if (!fs.existsSync(chatViewPath)) {
        this.error(`[webkit-scrollbar-gutter] Expected chat-view.tsx is missing: ${chatViewPath}`);
      }
      for (const cssFile of coveredCssFiles) {
        if (!fs.existsSync(cssFile)) {
          this.error(`[webkit-scrollbar-gutter] Expected covered CSS file is missing: ${cssFile}`);
        }
      }
    },
    transform(code, id) {
      const key = canonicalPath(id);
      if (key === chatViewPath) {
        if (!code.includes(chatViewTarget)) {
          this.error(
            `[webkit-scrollbar-gutter] Expected gutter measurement snippet not found in ${id}. `
              + "Upstream chat-view.tsx changed; update webkitScrollbarGutterPlugin in vite.screen.config.ts.",
          );
        }
        hitChatView = true;
        return { code: code.replace(chatViewTarget, chatViewReplacement), map: null };
      }
      if (normalizePath(id).endsWith(".css") && key.startsWith(`${canonicalPath(fleetScreenDir)}/`) && SCROLLBAR_GUTTER_STABLE.test(code)) {
        if (!coveredCssFiles.has(key)) {
          this.error(
            `[webkit-scrollbar-gutter] Uncovered stylesheet uses "scrollbar-gutter: stable": ${id}. `
              + "Add its selector to screen/base.css and register the file in webkitScrollbarGutterPlugin.",
          );
        }
        hitCssFiles.add(key);
      }
      return null;
    },
    buildEnd(err) {
      if (err || !isBuild) return;
      if (!hitChatView) {
        this.error(`[webkit-scrollbar-gutter] chat-view.tsx transform was never triggered during build.`);
      }
      for (const cssFile of coveredCssFiles) {
        if (!hitCssFiles.has(cssFile)) {
          this.error(`[webkit-scrollbar-gutter] Covered stylesheet ${cssFile} no longer matched "scrollbar-gutter: stable".`);
        }
      }
      console.info(`[webkit-scrollbar-gutter] ok: css=${hitCssFiles.size}, chatView=patched`);
    },
  };
}

/**
 * Mirrors every `-webkit-app-region: drag|no-drag` and `app-region: drag|no-drag` CSS declaration
 * into the inherited custom property `--fleet-app-region` so WKWebView (which drops `app-region`
 * during CSS parsing) can still read the exact cascade result via `getComputedStyle`.
 */
function appRegionCustomPropertyPlugin(): Plugin {
  const CSS_COMMENT_OR_APP_REGION =
    /\/\*[\s\S]*?\*\/|((?:^|[;{\s])(?:-webkit-)?app-region\s*:\s*(drag|no-drag)(\s*!important)?)\s*(;|\})/giu;
  let isBuild = false;
  let dragCount = 0;
  let noDragCount = 0;

  return {
    name: "app-region-custom-property",
    enforce: "pre",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transform(code, id) {
      if (!normalizePath(id).endsWith(".css")) return null;
      if (!code.includes("app-region")) return null;
      let changed = false;
      const next = code.replace(
        CSS_COMMENT_OR_APP_REGION,
        (full, decl: string | undefined, value: string | undefined, important: string | undefined, term: string | undefined) => {
          if (!decl || !value || !term) return full;
          changed = true;
          const lowered = value.toLowerCase();
          if (lowered === "drag") dragCount += 1;
          else noDragCount += 1;
          return `${decl}; --fleet-app-region: ${lowered}${important ?? ""}${term}`;
        },
      );
      return changed ? { code: next, map: null } : null;
    },
    buildEnd(err) {
      if (err || !isBuild) return;
      if (dragCount === 0 || noDragCount === 0) {
        this.error(
          `[app-region-custom-property] Expected both drag and no-drag declarations, found drag=${dragCount}, no-drag=${noDragCount}.`,
        );
      }
      console.info(`[app-region-custom-property] ok: drag=${dragCount}, no-drag=${noDragCount}`);
    },
  };
}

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

      // Verify emitted CSS cascade order matches Electron (`runtime/fleet-desktop/dist/screen`).
      // Any chunk reorder that moves a shared/feature stylesheet across these boundaries fails loudly.
      const readAssetText = (fileName: string): string => {
        const asset = bundle[fileName];
        if (!asset || asset.type !== "asset") {
          this.error(`[verify-css-cascade-order] Missing emitted asset: ${fileName}`);
        }
        return typeof asset.source === "string" ? asset.source : new TextDecoder().decode(asset.source);
      };
      const collectLinkedCss = (htmlFile: string): string => {
        const html = readAssetText(htmlFile);
        const hrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/gu)].map((m) => m[1]!);
        if (hrefs.length === 0) {
          this.error(`[verify-css-cascade-order] ${htmlFile} has no linked stylesheets.`);
        }
        return hrefs.map((href) => readAssetText(href)).join("\n");
      };
      const assertOrder = (
        doc: string,
        css: string,
        markers: ReadonlyArray<{ readonly label: string; readonly needle: string; readonly mode?: "first" | "last" }>,
      ): void => {
        let prevPos = -1;
        let prevLabel = "";
        for (const marker of markers) {
          const pos = marker.mode === "last" ? css.lastIndexOf(marker.needle) : css.indexOf(marker.needle);
          if (pos === -1) {
            this.error(`[verify-css-cascade-order] ${doc}: expected marker "${marker.label}" (${marker.needle}) not found.`);
          }
          if (pos <= prevPos) {
            this.error(
              `[verify-css-cascade-order] ${doc}: CSS cascade order flipped — "${marker.label}" (offset ${pos}) `
                + `must follow "${prevLabel}" (offset ${prevPos}) to match Electron.`,
            );
          }
          prevPos = pos;
          prevLabel = marker.label;
        }
      };

      const indexCss = collectLinkedCss("index.html");
      assertOrder("index.html", indexCss, [
        { label: "theme.css (::-webkit-scrollbar)", needle: "::-webkit-scrollbar{" },
        { label: "base.css (webkit scrollbar-gutter)", needle: "html[data-fleet-webview=webkit]" },
        { label: "components.css (.mongle-avatar base)", needle: ".mongle-avatar{--mongle-size:", mode: "first" },
        { label: "commodore-plugins-stage.css", needle: ".commodore-plugins-stage-scroll{" },
        { label: "objectives.css (.objectives-avatar)", needle: ".objectives-avatar{width:20px;height:20px}" },
        { label: "feature-registry (.cli-runtimes-recheck)", needle: ".cli-runtimes-recheck{" },
        { label: "ui/mongle-avatar.css (trailing .mongle-avatar)", needle: ".mongle-avatar{--mongle-size:", mode: "last" },
        { label: "runtime-ui.css (.rtui-dialog)", needle: ".rtui-dialog{" },
      ]);

      const chatCss = collectLinkedCss("companion-chat.html");
      assertOrder("companion-chat.html", chatCss, [
        { label: "theme.css (::-webkit-scrollbar)", needle: "::-webkit-scrollbar{" },
        { label: "components.css (.mongle-avatar base)", needle: ".mongle-avatar{--mongle-size:", mode: "last" },
        { label: "objectives.css (.objectives-avatar)", needle: ".objectives-avatar{width:20px;height:20px}" },
        { label: "conversation.css (.conversation-main)", needle: ".conversation-main{" },
        { label: "companion-chat.css (.companion-chat-boot)", needle: ".companion-chat-boot{" },
      ]);

      const overlayCss = collectLinkedCss("companion-overlay.html");
      assertOrder("companion-overlay.html", overlayCss, [
        { label: "theme.css (::-webkit-scrollbar)", needle: "::-webkit-scrollbar{" },
        { label: "companion-overlay.css", needle: ".companion-overlay" },
      ]);

      console.info(`[verify-single-react-copy] ok: react=1 (${[...reactRoots][0]}), react-dom=1 (${[...reactDomRoots][0]})`);
      console.info("[verify-css-cascade-order] ok: index.html, companion-chat.html, companion-overlay.html");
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
  plugins: [appRegionCustomPropertyPlugin(), webkitScrollbarGutterPlugin(), noFleetBrowserPlugin(), react(), verifySingleReactCopy()],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  build: {
    outDir: path.resolve(desktopDir, "dist/screen"),
    emptyOutDir: true,
    target: ["safari26", "chrome140"],
    rollupOptions: {
      input: {
        index: path.resolve(screenDir, "index.html"),
        companionOverlay: path.resolve(screenDir, "companion-overlay.html"),
        companionChat: path.resolve(screenDir, "companion-chat.html"),
      },
    },
  },
});
