# Fleet Console Desktop (Tauri)

`runtime/fleet-desktop-newer` is the Rust/Tauri macOS desktop shell for Fleet Console. It runs the shared `@fleet-console/screen` UI inside macOS `WKWebView` while keeping process supervision, authenticated connection relays, native window/tray/menu controls, ScreenCaptureKit capture, and the companion overlay in Rust.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the package layout, module boundaries, WKWebView prototype findings, and security invariants.

## Differences from `runtime/fleet-desktop` (Electron)

- **Fleet Browser omitted**: The embedded browser engine, `pages` / `popups` / `chrome` bridge domains, and detached browser window are dropped. `slots.pages` is `null`, popups render in `same-document` mode, and external links open in the OS default browser. Fleet Chrome (external Chrome extension), Computer Use live preview, and remote streaming remain.
- **WebKit compatibility layer**: Handled inside this package without modifying `runtime/fleet-screen`:
  - App-origin `fetch` normalizes `Blob`, `File`, `FormData`, and `ReadableStream` bodies to `ArrayBuffer` for `WKURLSchemeHandler`.
  - Window dragging mirrors `(-webkit-)app-region` CSS declarations to `--fleet-app-region` at Vite build time and invokes `shell.windowStartDrag`.
  - Device fonts enumerate via CoreText (`shell.listDeviceFonts`) and clipboard writes fall back to `NSPasteboard` (`shell.clipboardWrite`) when WebKit rejects async writes.
  - Designated-window capture uses macOS ScreenCaptureKit (`media::capture`) and streams raw BGRA frames over `GET fleet-desktop://app/__frame/<id>` to `<canvas>.captureStream()` and WebCodecs without `getDisplayMedia` or main-thread `MediaStreamTrackProcessor`.
- **Separate app identity**: Ships as `Fleet Console Newer` (`com.dotobokuri.fleet-console-newer`) with its own Keychain service, updater feed, and data directories so it never collides with `/Applications/Fleet Console.app`.

## Commands

Run from `runtime/fleet-desktop-newer` (ensure `export PATH="$HOME/.cargo/bin:$PATH"` for Rust commands):

| Task | Command |
|---|---|
| Regenerate the Rust bridge catalog and Companion placement test cases | `pnpm generate` |
| Build shim, assets, helper, and screen | `pnpm build` (or `node scripts/build.mjs --skip-screen --skip-helper`) |
| Build shim / screen individually | `pnpm build:shim`, `pnpm build:screen` |
| Typecheck screen & check Rust | `pnpm typecheck`, `pnpm check:rust` |
| Run screen unit tests | `pnpm exec vitest run --config vite.screen.config.ts` |
| Run isolated dev app | `pnpm dev` (flags: `--no-build`, `--foreground`, `--release`, `--bundle`) |
| Package macOS `.app` bundle | `pnpm pack:mac` (flags: `--dev`, `--debug`, `--zip`, `--skip-cargo`) |

## Data Locations

Defaults are isolated from the shipped Electron app (see [ARCHITECTURE.md](./ARCHITECTURE.md#identity-and-data)):

- Data root: `~/.fleet-newer` (override: absolute `FLEET_DATA_DIR`)
- Console data: `<data_dir>/console` (override: absolute `FLEET_CONSOLE_DATA_DIR`, or `FLEET_CONSOLE_DIR` when packaged)
- Desktop user data: `~/Library/Application Support/Fleet Console Newer` (override: absolute `FLEET_DESKTOP_DATA_DIR`)

Overrides pointing inside `~/.fleet` or `~/Library/Application Support/Fleet Console` are automatically ignored. `pnpm dev` isolates data under `.stage/dev-isolated/` and sets `FLEET_E2E_DESKTOP_BACKGROUND=1` by default.

## Test Control Socket

Unpackaged builds expose a local Unix socket when `FLEET_E2E_DESKTOP_CONTROL` is set to a short absolute path (<= 103 bytes). Send newline-delimited JSON commands via `scripts/e2e-control.mjs`:

```bash
node scripts/e2e-control.mjs "$SOCK" '{"cmd":"list"}'
node scripts/e2e-control.mjs "$SOCK" '{"cmd":"eval","label":"main","js":"return document.title"}'
node scripts/e2e-control.mjs "$SOCK" '{"cmd":"snapshot","label":"main","path":"/tmp/snap.png"}'
```

`list` reports open windows and any catalog bridge actions without a registered handler; `snapshot` captures a window even when the macOS screen is locked.
