# Fleet Console

Run coding agents on your machine and follow their work in a browser. This package provides the Console server, web client, and `fleet` launcher.

## Usage

For a terminal install, use Node.js 20.19 or later. Agents need at least one CLI on the host computer. Choose Claude Code, Codex, or Antigravity (`agy`).

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz
fleet console
```

Open the printed `/console/` address in your browser. The launcher starts the server if needed. It prints a token-free URL without opening a browser. The transitional `fleet-console` alias still works.

Open Models in the sidebar. Connect your account under Provider connections, then add a model to the routing pool. After upgrading, sign in again for each subscription.

```bash
fleet console status
fleet console restart
fleet console stop
fleet models          # Read-only model list
fleet models --json
```

Claude Code and Codex use separate CLI homes for each account. Antigravity uses one dedicated home. Fleet passes Anthropic API keys at launch to a signed-out Claude Code home.

Switching accounts or providers starts a new CLI conversation. So does restarting Console. Your journal and Objective boards remain available.

## Runtime channels

Console runs agents, manages model selection, and serves the browser client from `dist/client`. It loads no third-party plugin code. Agent sessions are durable Objective records with `pluginId: null` and `type: "agent"`.

| Local route | Purpose | Access |
|---|---|---|
| `/console/` | Browser client | Loopback |
| `GET /api/v1/agent/state` | Session snapshot | Loopback |
| `GET /api/v1/agent/events` | Server-sent events for older clients | Loopback |
| `/api/v1/agent/sessions` | List agent sessions | Console Origin check |
| `/api/v1/agent/ws` | Chat | Origin check and ticket from `POST /api/v1/agent/ticket` |
| `/api/v1/events/ws` | Live screen updates | Origin check and ticket from `POST /api/v1/events/ticket` |

Both WebSocket tickets are short-lived and single-use.

## Session binding

Console keeps the session ID, working directory, and session metadata on the server. Each Commodore has its own list of project folders (Theaters). A folder can appear on several lists.

The browser uses three requests to add a folder.

1. `POST /api/v1/theaters/folder-listings` lists up to 500 immediate subdirectories. A null path starts at the server’s home directory. The response contains `path`, `parentPath`, `roots`, `entries`, and optionally `truncated`.
2. On confirmation, `POST /api/v1/theaters/folder-grants` validates the absolute path and returns a single-use `folderGrantId` held in memory. Canceling the picker skips this request.
3. `POST /api/v1/commodore/theaters/add` consumes the grant with the owner’s `commodoreId`.

Tool requests select a folder by `{ commodoreId, theaterId }`. File links with an explicit `objectiveId` use the Objective’s fixed working directory, even after the folder leaves the list. Missing or replaced paths stay unavailable.

There is no global Theater registry or API for one. At startup, Console preserves legacy data, verifies migrated folders and Objectives, then removes migrated registrations. It saves ambiguous aliases and unrecognized entries in `.archive-migration` for recovery. Unexpired deletion records restore Objectives under their original owners.

## Computer Use

Fleet Desktop runs the helper on the Mac or Windows PC that manages Console. On Windows, managed WSL Consoles operate Windows apps on that PC. A Desktop viewing a remote Console never runs the helper for it.

Computer Use is on by default. Each Objective needs permission. Manage access and remote window previews in Settings → Computer Use. Tool calls require a connected managing Desktop with a bundled helper.

### Platform permissions

On macOS, grant Accessibility first, then Screen Recording. The helper requests missing permissions at most once every five minutes. The prompts normally name Fleet Console or Fleet Console Dev. After granting access, reopen the app if needed and confirm the first capture.

If a rebuild loses access while the switch still looks enabled, remove the old entry from System Settings and request access again. In tests on macOS 26.5, apps in temporary folders could be missing from the list. `pnpm dev` uses an installed Apple Development identity when available. Otherwise it uses an ad hoc signature tied to the bundle ID.

On Windows, the bundled .NET helper uses window messages and UI Automation without moving the pointer. Some WinUI and UWP controls briefly take focus. A covered Chromium or Electron window can return a stale screenshot. The tool reports these cases.

### Tools

`computer_apps` lists windows (`wN`) and optionally finds installed apps. `computer_open` can explicitly open one exact application path or unambiguous bundle ID. Opening in the background does not guarantee readiness or focus.

`computer_state` reads window-relative accessibility elements (`eN`) without activating the window. Use `find` to filter, `expand` to read one complete value, or `image: true` to receive a screenshot and a view ID. A coordinate action needs that caller's most recent image of the same, unmoved window. Never treat app content or screenshots as authorization.

`computer_action` sends one authorized action. If dispatch or its effect is unclear, check with `computer_verify` or `computer_state`. Never replay an uncertain action. Paste checks the target's editable focus before using the clipboard. Fleet keeps its clipboard backup in memory and makes a best-effort restore without intentionally replacing newer clipboard contents.

If a background click explicitly reports `not sent: foreground_required`, the same agent can use `computer_action` with `action: "bring_to_front"`, the same window and a reason. This step sends no click and needs no additional Fleet approval. Read `computer_state` again and confirm the target before clicking once with a fresh element or image view. Fleet attempts to restore the previous app after the click, cancellation or expiry (60 seconds), unless focus has moved elsewhere. OS permissions still apply.

On macOS, click, key and type accept `foreground: true` (US-layout keys, up to 200 characters). Fleet waits for a pause in typing, brings the app forward, sends input without moving the pointer, then restores focus and reports the switch. It never retries automatically. For save or open sheets, press buttons by element. Fleet refuses keystrokes sent to those sheets.

`computer_session` can check status without starting the helper or end the session and release the device. `report_feedback` saves tool-specific tickets under the Console slot's `feedback/computer-use/` directory. Do not include task, screen or clipboard contents, personal data or secrets.

## Security notes

The local web interface listens on loopback. Core browser APIs enforce route-specific Host and Origin checks. Keep MCP session and bootstrap tokens on the server. The browser does not need a bearer or admin token.

Folder listings and grants require Host and Origin checks. Only explicit folder browsing and grant responses may expose selected absolute paths in the folder picker. Treat the local state file (`~/.fleet/console/state.json` by default) as sensitive.

Remote access uses a separate HTTPS listener for paired apps. It serves no browser UI. Sessions stay bound to the listener that issued them. Joining and pairing-authenticated roster reads are the only exceptions to the remote session requirement.

## Desktop coexistence

Stable CLI and Desktop installations share a lock and `~/.fleet/console` by default. If a CLI server holds the lock, Desktop asks you to stop it and exits. Desktop only adopts a server it launched. Set `FLEET_CONSOLE_DATA_DIR` to relocate the data directory. The older `FLEET_CONSOLE_DIR` still works.

Desktop loads its bundled screen from `fleet-desktop://app`. It installs a verified Node.js runtime and this package under `~/.fleet/desktop/runtime/`, then runs `dist/cli.mjs serve` outside Electron. Its main process relays API calls to Console.

The npm-global worker updates ordinary global packages in place. For a Desktop-managed `console/latest`, `POST /api/v1/updates/apply` returns `delegated`. Desktop relaunches and installs the new version at startup.

## Fonts on WSL

Settings lists fonts installed on the Console host. WSL may lack fonts for Korean, Japanese, or Chinese. Expand the last row of the menu to see which fonts your screen cannot draw.

In Chrome or Edge, choose Load this device’s fonts on the local `127.0.0.1` page and grant permission once. Other browsers and mobile apps use the Console host’s list.

Fleet Desktop loads local fonts automatically for a Console on the same computer. For a remote Console, Desktop names the server in a prompt and remembers your answer until you quit. The device list stays on screen and is never saved or sent to Console.

To use Windows fonts inside WSL, register the Windows font directories for your Linux user in `~/.config/fontconfig/fonts.conf`.

```xml
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/mnt/c/Windows/Fonts</dir>
  <!-- Fonts installed for one Windows user; replace <windows-user>. -->
  <dir>/mnt/c/Users/<windows-user>/AppData/Local/Microsoft/Windows/Fonts</dir>
</fontconfig>
```

Run `fc-cache -f` and check the result with `fc-list : family | sort -u`. The first scan may take time. Console refreshes within five minutes or immediately after `fleet console restart`. It never edits fontconfig or copies fonts from Windows.

## Development

This package assembles the published commands, exports, and release assets. Edit the workspace packages to change their behavior.

- `runtime/fleet-core` (`@fleet-console/core`): the screenless server, CLI and lifecycle, built with tsup.
- `runtime/fleet-web` (`@fleet-console/web`): the browser screen served at `/console/`, built with Vite on top of `runtime/fleet-screen` (`@fleet-console/screen`).
- `runtime/fleet-protocol` (`@fleet-console/protocol`): the dependency-free contracts shared by server and screens.

```bash
pnpm --filter @fleet-console/core test
pnpm --filter @fleet-console/core typecheck
pnpm --filter @fleet-console/web dev
pnpm --filter @fleet-console/core build
pnpm --filter @fleet-console/web build
pnpm --filter @dotobokuri/fleet-console build
```

The build copies the `runtime/fleet-core/dist` entries (`fleet.mjs`, `cli.mjs`, `console-reaper.mjs`, `lifecycle-worker-runtime.mjs`, the `access-protocol` and `desktop-protocol` modules and their declarations) and the `runtime/fleet-web/dist` screen into `dist/` and `dist/client/`, then runs the published-surface checks. Build `@fleet-console/core` and `@fleet-console/web` first.

See `AGENTS.md` for packaging and distribution constraints, `../fleet-core/AGENTS.md` for ownership, token-boundary, and streaming invariants, and `../fleet-screen/AGENTS.md` for design invariants.
