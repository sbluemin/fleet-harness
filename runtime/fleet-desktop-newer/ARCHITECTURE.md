# Fleet Console Desktop on Tauri: architecture

Reference behavior: `runtime/fleet-desktop` (Electron), read-only. Only Fleet Browser is dropped. Every other difference is reported to the Commander, never decided by an owner. macOS first; keep Windows-only code out for now, but do not make it impossible.

## Settled by prototype (macOS 27.2, 120 Hz display)

- Tauri/wry custom protocols answer in one piece, so they cannot carry SSE. `core/webhost.rs` installs its own `WKURLSchemeHandler` through `with_webview_configuration`: `fetch` streams and `EventSource` arrive chunk by chunk (100 ms cadence kept), aborting reaches Rust as `AppReply::cancelled`.
- The page keeps the origin `fleet-desktop://app` and is a secure context (crypto.subtle, clipboard, WebCodecs, OPFS, localStorage work).
- WebSockets never touch the scheme: they stay on `connections.socket*` over the bridge, as in Electron.
- The bridge is a `WKScriptMessageHandlerWithReply`. Rust sees main frame and security origin per message. Sandboxed frames arrive as `Origin: null` and are refused by both the bridge and the scheme.
- **Blob and FormData bodies arrive empty** in `WKURLSchemeHandler`. Strings and ArrayBuffers arrive whole. The screen transport must turn Blob/FormData into an ArrayBuffer (with its content type) before `fetch`.
- `requestAnimationFrame` is capped near 60 Hz unless `PreferPageRenderingUpdatesNear60FPSEnabled` is off: 59.9 → 119.3 fps. webhost turns it off.
- The World (three.js, WebGL2) enters and renders in WKWebView with the stock `fleet-screen` build.
- WebKit has no `-webkit-app-region`, `queryLocalFonts`, `getDisplayMedia`, Canvas WebP encoder. Tauri needs `macOSPrivateApi` for transparent windows (on).

## Package layout and owners

| Path | Owner |
|---|---|
| `src-tauri/src/core/**`, `compose.rs`, `main.rs`, `Cargo.toml`, `tauri.conf.json`, `shim/entry.ts`, `scripts/e2e-control.mjs` | Commander. Ask before changing; propose the exact diff. New crates: ask in one line, do not wait to keep working on the rest |
| `src-tauri/src/shell/**`, `assets/entry/**` | 네이티브 셸 개발 |
| `src-tauri/src/connect/**` | 연결 중계 개발 |
| `src-tauri/src/media/**`, `screen/**`, `bridge/**`, `shim/api.ts`, `vite.screen.config.ts`, `tsconfig.screen.json` | 화면·더 월드 개발 |
| `src-tauri/src/companion/**`, `agents/**`, `update/**`, `scripts/**` (rest), `native/**`, `fleet-chrome-extension/**`, `build/**`, `package.json`, bundle | 컴패니언·패키징 개발 |

`runtime/fleet-desktop`, `runtime/fleet-screen`, `runtime/fleet-core` and `runtime/fleet-protocol` are not edited. WebKit gaps are closed in this package (vite plugin, shim, slots, Rust).

## Interfaces (frozen)

- `core/ports.rs`: requests between owners. `core/hub.rs`: facts one module announces and others follow. `core/types.rs`: shared types.
- `ctx.bridge.on("domain.action", |args, caller| async { … })`: exactly one handler per catalog action. `args` is untrusted JSON: port the `validate` of `bridge/*.ts` and return `BridgeError::InvalidArgs`. Budgets and roles are enforced from `gen/bridge-catalog.json` (`pnpm generate` after editing `bridge/`).
- `ctx.bridge.section(role, key, f)`: one top-level bootstrap key, same shape as `DesktopBootstrapData`.
- `ctx.bridge.emit(topic, payload, To::Audience | To::Label(label))`.
- `ctx.host.window(label, role, hub, shim)`: the only way to create a Fleet document. Bytes cross the bridge as `core::bridge::binary` / `as_binary`; the shim shows `Uint8Array` to the page.
- Large frames go through the scheme, not the bridge: `GET fleet-desktop://app/__frame/<id>` is routed by connect's scheme handler to `media::frames` (function `take(id, label) -> Option<Bytes>`).

| Bridge actions / bootstrap keys | Owner |
|---|---|
| `shell.*` except below; keys `appVersion` `locale` `window` `managed` | shell |
| `shell.storageSet`, topic `shell.storagePrefixRemoved`, key `storage`; `connections.*`, key `connections` | connect |
| `shell.managedPrepareCapture`, `shell.managedClearCapture`, `streamSender.*`, keys `fonts` `pages` `popupLayer` | media |
| `updates.*` key `updates`; `companion.*` key `companion`, and the companion roles' whole bootstrap | update / companion |

WSL actions stay in the catalog and answer what Electron answers on macOS. `shell.openBrowserHandoff` is never emitted; `pages`, `popups` and `chrome` domains leave the catalog, `slots.pages` is `null`, `popupLayer.mode` is `same-document`.

## Security boundary (unchanged from Electron)

Origins, ports, fingerprints, lock tokens and cookies stay in Rust. Documents know opaque connection ids. No HTTP server is added. The scheme serves bundled files plus `/s/<connectionId>/api/v1/…`; `AppRequest::is_document` replaces the `Sec-Fetch-*` checks WebKit cannot give. No Tauri command, plugin command or capability is exposed to a page. Logs never carry argument values, tokens, cookies or fingerprints.

## Identity and data

The app is `Fleet`, `com.dotobokuri.fleet-desktop`. Texts about the Console keep saying "Fleet Console". Settings live in `Fleet Desktop` under the system's application data; Console data and the managed runtime live in `~/.fleet`, shared with the Electron Desktop.

The Console lock is the shared slot `<os.tmpdir()>/fleet-console-<uid>-stable/console.lock` (`/tmp/…` inside WSL). A Console that is told its data folder keeps its lock inside that folder, so the packaged app names none, and `core/env.rs` ignores inherited variables that name the shared folders: otherwise two Consoles would write the same data unnoticed. Development and test bundles always pin their own folder and never reach `~/.fleet`.

A Console has one managing Desktop. `shell/handover.rs` runs before anything touches `~/.fleet`: while the Electron Desktop runs, it asks the person, requests a normal Quit (macOS) or waits for theirs (Windows), and starts once that app is gone. Going back needs nothing: quitting this app stops its Console and releases the lock. Launching the Electron Desktop while this app runs makes that app report a running Console and exit; `agents/fleet_chrome.rs` then takes the shared Chrome socket back.
 All paths come from `core/env.rs`. Keychain items use the service name `Fleet Desktop`. The `fleet` scheme is declared but never made the default handler. An existing Chrome native-messaging registration that belongs to another app is never overwritten. The updater reads `latest-fleet-desktop-mac.yml` or `latest-fleet-desktop.yml`, never the Electron app's feeds, and accepts an update signed by the same team under this app's id or the Electron app's, so that this app can later take over that id. On Windows, the updater currently compares Authenticode certificate thumbprints rather than publisher names (unlike Electron), so switch to publisher-name matching before shipping signed Windows builds so certificate renewal does not block updates.

## Working

- Run isolated only: absolute `FLEET_DATA_DIR`, `FLEET_CONSOLE_DATA_DIR`, `FLEET_DESKTOP_DATA_DIR`, empty `INIT_CWD`, `FLEET_E2E_DESKTOP_BACKGROUND=1`. Kill only PIDs you started.
- Test control (unpackaged builds only): `FLEET_E2E_DESKTOP_CONTROL=<short absolute socket path, at most 103 bytes>` and `node scripts/e2e-control.mjs <socket> '{"cmd":"eval","label":"main","js":"return document.title"}'`; also `snapshot` (works on a locked screen) and `list` (windows, actions without a handler).
- Rust: `export PATH=$HOME/.cargo/bin:$PATH`.
- Tests: keep to the repository's admission policy. A few for the lock/install/relay/path-containment boundaries, none for copy or layout.
