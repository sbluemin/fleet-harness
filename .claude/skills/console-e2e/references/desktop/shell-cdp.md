# Electron Shell and CDP verification

## Shell/CDP workflow

Replace `<cdp-port>` with one verified free loopback port. Choose one session literal, replacing `fleet-console-e2e-desktop-20260905-a7c3` consistently in every call. Redeclare `ab()` in each independent call that uses it. Launch the app as [Setup](setup.md) specifies, as a managed background process. Wait for a CDP page target — the port answers before a window exists — then connect:

```bash
ab --session fleet-console-e2e-desktop-20260905-a7c3 connect <cdp-port>
ab --session fleet-console-e2e-desktop-20260905-a7c3 tab
ab --session fleet-console-e2e-desktop-20260905-a7c3 get url
ab --session fleet-console-e2e-desktop-20260905-a7c3 snapshot -i
ab --session fleet-console-e2e-desktop-20260905-a7c3 errors
ab --session fleet-console-e2e-desktop-20260905-a7c3 console
```

Capture the entry veil state if timing allows, then wait for the entry veil (`assets/entry/index.html`) to dismiss and the bundled screen at `fleet-desktop://app/` (for example `fleet-desktop://app/objectives`, excluding `popup.html?slot=` and `browser-window.html`) to settle. The bundled-screen shell (`fleet-desktop://app`) is the default; legacy Desktop `0.49.x` (loopback `/console/` handoff with empty query/fragment) remains supported by the same scripts. The stable proof is the transition and final URL, not the literal entry duration.

Probe the renderer boundary:

```bash
cat <<'EOF' | ab --session fleet-console-e2e-desktop-20260905-a7c3 eval --stdin
(() => ({
  origin: location.origin,
  href: location.href,
  search: location.search,
  hash: location.hash,
  processType: typeof process,
  requireType: typeof require,
  ipcRendererType: typeof window.ipcRenderer,
  bridgeKeys: window.fleetDesktop ? Object.keys(window.fleetDesktop) : null,
  cookiesEmpty: document.cookie === "",
  electronInUA: /Electron\//.test(navigator.userAgent),
  viewport: [innerWidth, innerHeight],
  title: document.title,
}))()
EOF
```

Expect Electron UA, `process`/`require`/`ipcRenderer` unavailable, `origin === "fleet-desktop://app"`, `cookiesEmpty === true`, fixed `window.fleetDesktop` domain keys (`bootstrap`, `shell`, `connections`, `pages`, `popups`, `updates`, `on`, plus `chrome` once wired), and no loopback address or credential in bootstrap or DOM (on legacy `0.49.x`, expect a loopback `/console/` URL with no preload and empty query/fragment). Attempt in-app navigation and one harmless disallowed external navigation; verify the former stays inside `fleet-desktop://app` (or `/console/` on legacy `0.49.x`) and the latter is blocked without changing the URL. `window.open` is restricted to the pre-registered `popup.html?slot=<id>` view-pool slots; avoid arbitrary `window.open` calls during automation because valid HTTPS popups intentionally hand off to the user's external browser.

Reload the renderer and repeat URL, sandbox, errors, console, and screenshot checks. Treat the Console DOM as supporting evidence for shell claims. For detailed SPA behavior in this Electron renderer, apply [Console verification](../verification.md) using the existing owned CDP session; do not switch to a standalone browser. The bundled-screen shell also keeps four `fleet-desktop://app/popup.html?slot=` targets (and `fleet-desktop://app/browser-window.html` while detached), and opening a native Browser view moves the session to the new target, so check `get url` and reselect the main `fleet-desktop://app/` screen page with `tab list` and `tab <n>` before each SPA command ([Active target](../agent-browser.md#driver-pitfalls)). Clean up as [Setup](setup.md#stopping-the-owned-desktop) describes: close this session with `close-owned-session.mjs`, then stop the app.
