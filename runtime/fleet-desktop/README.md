# Fleet Console Desktop

Fleet Console Desktop is the optional Electron shell and bundled screen host for Fleet Console. A packaged shell does not embed the Fleet Console server (`fleet-core`) or a Node sidecar: it bundles `@fleet-console/screen` inside the app, loads it from the `fleet-desktop://app` origin under a passive startup veil while provisioning or adopting the local managed Console runtime, and dismisses the veil once the screen signals ready. Desktop windows never load a server's `/console/` document.

## Runtime and data boundaries

Desktop-managed runtime code lives under:

```text
~/.fleet/desktop/runtime/
├─ node/
└─ console/
   └─ latest/
```

Installation temporarily uses `console/.staging-*`; replacing `latest` can temporarily use `latest.rollback`. A failed installation preserves a usable previous `latest` or leaves no partial installation. This runtime directory is removable code, not user data.

Console data remains in `~/.fleet/console`: durable state, captures, `known-hosts.json`, and lock files keep their existing ownership and semantics. `FLEET_CONSOLE_DATA_DIR` is the explicit operator/test override (`FLEET_CONSOLE_DIR` is its former name, still accepted from packaged shells), and `FLEET_DESKTOP_DATA_DIR` relocates Desktop's own owner identity, window/device storage (`desktop-device-storage.json`), connection metadata (`desktop-connections.json`), and encrypted relay cookies (`desktop-relay-cookies.json`, mode `0600`). `pnpm desktop` sets both, plus the `FLEET_DATA_DIR` root, to a checkout-local isolated slot. Desktop never copies Console server, agent runtime, provider, or durable-state behavior into Electron.

## Bundled screen, IPC bridge, page slot, and popup layer

Desktop renders a single sandboxed, context-isolated, Node-free React document (`fleet-desktop://app/index.html`) backed by `@fleet-console/screen`, Desktop's slot adapters (`screen/slots/`), React Fleet Browser chrome (`screen/chrome/`), and runtime-owned managed-Console dialogs (`screen/runtime-ui/`).

- **Isolated sessions:** The main screen runs in `persist:fleet-desktop-screen`, whose `fleet-desktop://app` protocol handler serves bundled screen assets and relays `/s/<connectionId>/api/v1/...` only for runtime-issued connection ids. Detached Fleet Browser windows load `fleet-desktop://app/browser-window.html` in a separate `fleet-desktop-detached` session with no `/s/` relay handler. A request gate blocks all external origins except `fleet-desktop://app` and the protocol's exact-match `PUBLIC_READ_ADDRESSES`.
- **Single typed IPC bridge:** Only Desktop's own `fleet-desktop://app` documents (`index.html`, `browser-window.html`) receive the `contextBridge` preload (`window.fleetDesktop`); page views, entry/farewell veils, and server-served documents receive no preload and no raw IPC. All IPC flows through three fixed channels (`fleet-desktop:bootstrap`, `fleet-desktop:call`, `fleet-desktop:event`) and six fixed domains (`shell`, `connections`, `pages`, `popups`, `updates`, `chrome`) validated in `src/screen-bridge.ts` for registered `webContents`, `mainFrame`, exact `fleet-desktop://app` origin, `detachedAllowed` role, per-document/per-action rate budgets, and schema validation. Detached windows expose only a minimized surface (`chrome`, `pages.setBounds`, `popups`, `window`, scoped `on.*`).
- **Two coordinate channels (no legacy chrome documents or cover markers):**
  1. **Page Slot (`pages.*`, `src/page-slot-controller.ts`):** places the native Fleet Browser page view from the screen's CSS rect (clamped to window DIP content bounds) in either the docked main pane or a detached browser window.
  2. **Popup Layer (`popups.setSlots`, `src/popup-layer-pool.ts`):** maintains four pre-opened `fleet-desktop://app/popup.html?slot=<id>` views (`primary`, `guard`, `toast`, `rail`) so React Chrome popups and overflowing screen/runtime-ui dialogs render above the native page view while the page keeps rendering. Screen popups that fit inside the Console area render inline without escalating to the popup layer.

## Startup journeys

The entry veil (`assets/entry/`) is view-only and one-way: main pushes status snapshots with no preload, IPC bridge, or renderer controls while the bundled screen loads underneath and waits for `shell.signalReady`. It renders the `daily`, `update`, `firstrun`, `offline`, `firstfail`, and `longrun` states; J-dev adds the `LOCAL BUILD · DEV` marker.

- **J1 first launch:** download the checksum-verified managed Node runtime, install Fleet Console latest, start it, register it as `"home"`, and dismiss the entry veil once the screen is ready.
- **J2 daily launch:** confirm the registry version, start the installed runtime, and open directly into the bundled screen without user action.
- **J3 update:** automatically install a newly found Console version through the staging/rename transaction before starting Console.
- **J4 offline:** if the registry is unavailable, start a valid installed `latest` and retry the check next launch.
- **J5 attach:** adopt a healthy matching Desktop-owned Console immediately; bootstrap and update work are skipped.
- **J6 long-running shell:** the shell checks GitHub Releases for a newer Desktop at startup and every 60 minutes; the interval is fixed and nothing downloads in the background. Update state is pushed over `updates.stateChanged` to the screen and mirrored in the macOS app menu or Windows tray (`Check for Updates`, `Download Update x.x.x…`, `Restart to Update to x.x.x`). Download starts only on request, and nothing restarts until you choose Restart. If the local managed Console also has an update waiting, that relaunch installs it through J3. Shell self-update covers macOS and Windows releases.
- **J-dev:** `pnpm desktop` uses workspace Console `dist` and `FLEET_CONSOLE_NODE_PATH`/`npm_node_execpath`. It does not access `~/.fleet/desktop/runtime` or perform a registry check.

First-install failure **Retry**/**Quit** remains a native dialog; update notices never open a native dialog or tray balloon. Startup never treats a foreign Console as an implicit pairing request. Closing the window follows normal macOS behavior and hides to tray on Windows; a second launch restores the existing window.

## Multi-server connections and remote access

Desktop connects to multiple Consoles simultaneously (the local home Console, managed WSL Consoles on Windows, and approved remote HTTPS Consoles) and switches between them inside the single screen document without reloading.

- **Approval before any traffic:** Remote access links (`fleet://join?code=...`, pasted in the UI or opened via the OS `fleet://` protocol) are parsed in the main process using `@fleet-console/protocol/remote`. Main verifies the server's live TLS certificate fingerprint over a plain socket first (Chromium caches failed verdicts for the app run) and asks for explicit confirmation in a native dialog before sending any HTTP, SSE, or WebSocket request to that remote server.
- **Main-owned relay and credential isolation:** Main maps every server to an opaque `connectionId`, relays HTTP/SSE under `/s/<connectionId>/api/v1/...`, and relays chat WebSockets over `connections.socket*`. Server origins, hosts, ports, certificate fingerprints, lock tokens, and pairing/session cookies never leave the main process and are never readable from renderer JavaScript, bootstrap data, DOM, URLs, or `document.cookie`.
- **Persistence and upgrade compatibility:** Saved remote servers sync non-destructively with `~/.fleet/console/remote/known-hosts.json`. Relay cookies are persisted in `desktop-relay-cookies.json` (`0600`) with lazy OS `safeStorage` encryption (startups that neither read nor write cookies never touch the OS keychain). A certificate pin narrows trust to one host without widening it for any other.
- **Managed WSL Consoles (Windows):** Windows Desktop installs and supervises WSL Consoles via `wsl.exe`. They are added in the same window as SSH servers and managed in `ManagedDetailsDialog`, without waking stopped distributions on listing and without running `sudo` or user-installed `fleet`.
- **Linux servers over SSH:** **Add machine** accepts an SSH address or a host from your SSH config. Desktop installs Node and Fleet Core under the SSH user's `~/.fleet/fleets/`, starts the server and connects through a tunnel without `sudo`. The server keeps running after Desktop quits and reconnects on the next launch.

## Development and packaging

Run these from the repository root:

```bash
pnpm --filter @dotobokuri/fleet-desktop typecheck
pnpm --filter @dotobokuri/fleet-desktop build
pnpm --filter @dotobokuri/fleet-desktop test
pnpm --filter @dotobokuri/fleet-desktop package:dir
pnpm --filter @dotobokuri/fleet-desktop package:unsigned
pnpm --filter @dotobokuri/fleet-desktop verify:package
```

macOS 개발 실행은 `pnpm desktop` 또는 `pnpm --filter @dotobokuri/fleet-desktop dev`를 사용합니다. 실행 없이 개발 앱을 만들려면 `pnpm --filter @dotobokuri/fleet-desktop build:dev`를 사용합니다. 생성 위치는 `runtime/fleet-desktop/.stage/dev-app/Fleet Console Dev.app`이며, 파일명·번들 이름·실행 이름은 `Fleet Console Dev`, Bundle ID는 `com.dotobokuri.fleet-console.dev`입니다. 릴리스 앱과 별도의 macOS 권한 항목을 사용하고 `fleet://` 기본 앱 등록은 하지 않습니다. 화면 기록·접근성 권한이 필요하면 이 개발 앱을 별도로 허용하세요. 개발 wrapper와 개발 Computer Use 헬퍼는 `FLEET_DEV_CODESIGN_IDENTITY`(ID 해시나 이름, `-`이면 ad hoc) → 키체인의 유효한 Apple Development ID → ad hoc 순서로 고른 ID로 서명되며, 재사용 시 서명된 내용을 변경하지 않습니다. 고른 ID가 바뀌면 wrapper를 다시 서명합니다. 팀 ID로 서명하면 지정 요구 조건이 그 인증서에 묶이고, ad hoc이면 wrapper의 지정 요구 조건을 Bundle ID로 고정합니다(`designated => identifier "com.dotobokuri.fleet-console.dev"`). 어느 쪽이든 macOS가 손쉬운 사용·화면 기록을 요청 창으로 묻고 시스템 설정 목록에 올리며, 허용이 Electron 교체나 wrapper 재생성 뒤에도 유지됩니다. 처음 서명할 때 키체인이 codesign의 키 사용을 물을 수 있습니다. Bundle ID 고정 요구 조건은 같은 Mac에서 같은 Bundle ID로 ad hoc 서명한 다른 코드도 만족하므로, 유효한 Apple Development ID가 있으면 그쪽으로 서명합니다. 이전 ad hoc wrapper(cdhash 요구 조건)에 준 허용은 목록에서 켜져 있어도 거부될 수 있고, 껐다 켜기로는 되살아나지 않았습니다. 그때는 그 항목을 −로 빼고 Fleet에서 다시 요청한 뒤 목록에 나타나면 켜 주세요. 앱이 temp 폴더(`/private/tmp` 등)에 있으면 macOS가 요청 창을 띄워도 시스템 설정 목록에는 나타나지 않습니다. 실행은 workspace 경로를 전달하는 개발 스크립트로 수행합니다. Windows의 `build:dev`는 번들만 빌드하며 macOS `.app`을 만들지 않습니다.

Windows builds need Python and the Visual Studio Desktop development with C++ workload (including the Windows SDK) for the Companion overlay Node-API module. On ARM64 install both x64 and ARM64 C++ build tools for packaged and native development Electron respectively. No compiler is needed to run the installed app.

`build` (`scripts/build.mjs`) runs its independent parts in parallel and prints each part's output when it finishes. It compiles the main process (`dist/main.mjs`), preload (`dist/preload/screen.cjs`), and bundled screen (`dist/screen/`), and copies the entry assets, pinned Node manifest, and icon into `dist`. `package:dir` is the credential-free local package check. `package:unsigned` produces local unsigned artifacts. `verify:package` requires a shell-only ASAR containing the bundled screen documents (`index.html`, `popup.html`, `browser-window.html`), preload, entry assets, and Node manifest while rejecting embedded Console/Node payloads and the legacy embedded runtime directory. Release verification additionally requires the updater metadata the shell needs to replace itself.

`package:release` is the only protected release path. It requires the platform signing credentials and fails closed when they are absent; its post-package verification checks release signing/notarization evidence. Local success is not release-signing evidence. Windows native package and live verification are [Unverified] on non-Windows hosts.

## Computer Use

The Desktop main process starts the Computer Use helper for each Console it manages (the home Console and, on Windows, each managed WSL Console) and relays the helper's standard input and output to that Console over a lock-token channel; Console speaks the helper protocol but never starts the helper. Desktop chooses the helper arguments and environment, never connects this channel to a remote or unmanaged Console, and ends a Console's helpers when its channel drops, a look sees it stop being managed or none has proved it for longer than a short grace ([Console Process Lifecycle Contract](../../docs/console-lifecycle-contract.md), Hosting follows the last proof), or Desktop quits.

The macOS app ships Fleet's Swift helper inside `Contents/Helpers/Fleet Computer Use.app`. Console checks Accessibility, Screen Recording, and background input through the helper before sending actions. If the self-check fails, observation remains available but app control pauses.

The Windows x64 app ships self-contained .NET helpers at `helpers/fleet-computer-use/fleet-computer-use.exe` (`win-x64`) and `helpers/fleet-computer-use-arm64/fleet-computer-use.exe` (`win-arm64`) next to `Fleet Console.exe`, each with a `computer-use-platform-version` marker in its own folder; users need no .NET install. Desktop and its installer remain Windows x64 only (ARM64 Windows runs x64 Desktop under emulation while using the native arm64 helper). Windows has no per-app permission prompts, so the helper's self-check covers an interactive desktop, UI Automation, window capture, and an input probe that must not move the pointer or change the foreground window. Building the Windows desktop app (`pnpm --filter @dotobokuri/fleet-desktop build`) uses the .NET 10 SDK on `PATH`; without it the helper build is skipped with a warning (Computer Use stays unavailable), unless `FLEET_REQUIRE_COMPUTER_USE_HELPER=1` is set, as the release workflow does, in which case the build fails. `verify:package` always requires both helpers with matching PE architectures in a Windows package.

Agents use the MCP tools to read exact windows, act in the background, and verify the result. An action is never replayed to recover an uncertain outcome. An AI cursor shows where Fleet acts without taking over the user's pointer. The optional Desktop live preview uses only the selected window, runs locally, and ends with the device session; it is not a recording.

## Limits and troubleshooting

- **First install cannot finish:** the native dialog offers Retry or Quit only after staging cleanup; it never leaves a half-installed runtime.
- **Registry unavailable:** an installed `latest` remains usable. If none exists, Retry after connectivity is restored.
- **CLI-owned daemon exists:** do not delete a healthy lock or signal the process. Desktop only adopts a matching Desktop owner; reach another console from Fleet Console's own server list after normal startup.
- **A live foreign Console lock is unhealthy:** Desktop shows one warning, then exits. Stop or quit that Console before reopening Desktop; Desktop does not kill it. An owned sidecar that cannot terminate remains a normal startup failure.
- **Console's lock file is in the way:** when the lock cannot be read, belongs to another user, or another start holds it, Desktop shows what holds it and how to clear it by hand, then exits. It leaves the lock in place. A lock left by a crashed Console is reclaimed by the Console Desktop starts. See [Console Lock Reclaim Across Hosts](../../docs/console-lock-reclaim.md) for the rules, the mixed-release limits, and the legacy handling of runtimes up to 1.212.0.
- **Console needs a newer runtime than the shell ships:** Desktop shows a native error asking you to install the latest Fleet Console Desktop release, then exits; it never starts Console on a mismatched Node runtime.
- **Provider unavailable:** start Desktop from an environment where the provider CLI is on `PATH`; Desktop does not provide provider discovery.
