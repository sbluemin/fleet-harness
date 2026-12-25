# Fleet Desktop (Tauri)

`runtime/fleet-desktop-newer` is the Rust/Tauri macOS and Windows desktop shell for Fleet Console. It runs the shared `@fleet-console/screen` UI inside macOS `WKWebView` while keeping process supervision, authenticated connection relays, native window/tray/menu controls, ScreenCaptureKit capture, and the companion overlay in Rust.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the package layout, module boundaries, WKWebView prototype findings, and security invariants.

## Differences from `runtime/fleet-desktop` (Electron)

- **Fleet Browser omitted**: The embedded browser engine, `pages` / `popups` / `chrome` bridge domains, and detached browser window are dropped. `slots.pages` is `null`, popups render in `same-document` mode, and external links open in the OS default browser. Fleet Chrome (external Chrome extension), Computer Use live preview, and remote streaming remain.
- **WebKit compatibility layer**: Handled inside this package without modifying `runtime/fleet-screen`:
  - App-origin `fetch` normalizes `Blob`, `File`, `FormData`, and `ReadableStream` bodies to `ArrayBuffer` for `WKURLSchemeHandler`.
  - Window dragging mirrors `(-webkit-)app-region` CSS declarations to `--fleet-app-region` at Vite build time and invokes `shell.windowStartDrag`.
  - Device fonts enumerate via CoreText (`shell.listDeviceFonts`) and clipboard writes fall back to `NSPasteboard` (`shell.clipboardWrite`) when WebKit rejects async writes.
  - Designated-window capture uses macOS ScreenCaptureKit (`media::capture`) and streams raw BGRA frames over `GET fleet-desktop://app/__frame/<id>` to `<canvas>.captureStream()` and WebCodecs without `getDisplayMedia` or main-thread `MediaStreamTrackProcessor`.
- **Separate app, shared Console**: People see `Fleet` (`com.dotobokuri.fleet-desktop`); GitHub Releases files are `Fleet-Desktop-<version>-<os>-<arch>`. It installs beside Fleet Console with its own settings, secrets and updater feed, and shares `~/.fleet` and the Console lock with it. One Desktop manages that Console at a time: while Fleet Console runs, Fleet asks the person to quit it before starting (`src-tauri/src/shell/handover.rs`).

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
| Package a Mac app | `pnpm pack:mac --dev` (isolated test bundle), `--local` (behaves like the installed app, signed with this Mac's identity) |
| Package the Windows app and installer | `pnpm pack:win` on Windows (needs NSIS) |

## Release

`.github/workflows/fleet-desktop-release.yml` builds this app in the same Stable Release run as the Electron Desktop and uploads `Fleet-Desktop-<version>-mac-arm64.{dmg,zip}`, `Fleet-Desktop-<version>-win-x64.exe` and the feeds `latest-fleet-desktop-mac.yml` and `latest-fleet-desktop.yml` to the same GitHub Release. Both apps share one version: `scripts/set-desktop-version.mjs` writes both `package.json` files, and Rust reads its version from there. `pack-mac.mjs --release` signs with Developer ID, notarizes and staples, and fails without the five Apple secrets; Windows installers are unsigned. `publish-release` does not wait for these jobs, so the assets usually arrive after the release is public, the feed last. Until then the app reads the missing feed as no new version. After a failure, rerun the failed jobs of that run, or dispatch `Fleet Desktop Release` with the tag.

## Data Locations

See [ARCHITECTURE.md](./ARCHITECTURE.md#identity-and-data). Development and test bundles use `~/.fleet-desktop-dev` and `Fleet Desktop Dev` instead of the folders below.

- Data root, shared with the Electron app: `~/.fleet` (override: absolute `FLEET_DATA_DIR`)
- Console data: `<data_dir>/console` (override: absolute `FLEET_CONSOLE_DATA_DIR`, or `FLEET_CONSOLE_DIR` when packaged)
- Console lock, shared with the Electron app and a terminal `fleet`: `<temporary folder>/fleet-console-<uid>-stable/console.lock`; inside the console folder when that folder is overridden
- Desktop user data: `~/Library/Application Support/Fleet Desktop`, `%APPDATA%\Fleet Desktop` (override: absolute `FLEET_DESKTOP_DATA_DIR`)

Overrides pointing inside `~/.fleet` or `~/Library/Application Support/Fleet Console` are ignored, and refused in development. `pnpm dev` isolates data under `.stage/dev-isolated/` and sets `FLEET_E2E_DESKTOP_BACKGROUND=1` by default.

## Test Control Socket

Unpackaged builds expose a local Unix socket when `FLEET_E2E_DESKTOP_CONTROL` is set to a short absolute path (<= 103 bytes). Send newline-delimited JSON commands via `scripts/e2e-control.mjs`:

```bash
node scripts/e2e-control.mjs "$SOCK" '{"cmd":"list"}'
node scripts/e2e-control.mjs "$SOCK" '{"cmd":"eval","label":"main","js":"return document.title"}'
node scripts/e2e-control.mjs "$SOCK" '{"cmd":"snapshot","label":"main","path":"/tmp/snap.png"}'
```

`list` reports open windows and any catalog bridge actions without a registered handler; `snapshot` captures a window even when the macOS screen is locked.
