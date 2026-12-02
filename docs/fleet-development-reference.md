# Fleet Development Reference Guide

## 1. Architectural Split

`@dotobokuri/fleet-console` (`runtime/fleet-console/`) is the sole published package for the `fleet` CLI launcher and web product; it holds no source files and packs `runtime/fleet-core/` and `runtime/fleet-web/`. Private workspace identities are implementation boundaries, not separately published products.

- `runtime/fleet-core/cli/` owns `fleet` argv and process lifecycle for Console management and gateway configuration. It does not launch Claude Code.
- `runtime/fleet-core/core/host/` owns bootstrap, transport, feature composition, and native-shell composition.
- `runtime/fleet-screen/core/client/src/` owns shared screen composition, chrome, and integration; `runtime/fleet-web/` owns the browser entry, web slots, and legacy shell compatibility.
- `runtime/fleet-core/features/` (host) and `runtime/fleet-screen/features/` (client) own Execution, AI Gateway, Console Use, Browser, Computer Use, Remote Access, Workspace, Settings, Updates, Onboarding, Commodore, Objectives, and Quota. Console Use is a legacy that no product session requests; the session boundary is in `runtime/fleet-console/AGENTS.md`. Console has no plugin runtime; a new product surface is a feature.
- `runtime/fleet-core/foundation/` owns Agent runtime, process/infra/approval primitives; `runtime/fleet-screen/foundation/` owns generic React UI helpers, Markdown, and Font Picker; `runtime/fleet-protocol/foundation/` owns lifecycle IO, i18n, and link.
- `runtime/fleet-protocol/` owns the versioned API contract, shell/lifecycle/release conventions, and per-feature shared contracts (nothing feature-less is collected there).
- `runtime/fleet-openui/` owns the shared OpenUI judgment engine and language guide imported by both `fleet-core` and `fleet-screen`.
- `runtime/fleet-desktop/` and `runtime/fleet-mobile/` carry their own bundle of `fleet-screen` and still reach `fleet-core` only through the protocol.

## 2. Where New Work Goes

Put a product capability's state, routes, runtime, and UI with its feature. Optional `host/`, `client/`, `runtime/`, and `contracts/` directories follow actual ownership; do not create empty layers. Core assembles producers and consumers through explicit dependencies. Generic or reusable mechanisms belong in foundation, including shared Fleet execution policy when it does not import product features.

Updates owns version/registry primitives and its UI/API; CLI, Console, and Desktop retain their own process shutdown, runtime procurement, lock, and restart responsibilities. Remote Access owns pairing, sessions, control, saved hosts, and remote listener policy, not every security mechanism.

## 3. Import Rules

- Cross-package imports follow rules R1–R6 enforced by `pnpm check:package-boundary` (`scripts/package-boundary-allowlist.json` may only shrink and must be empty in the final commit). Both `pnpm check:package-boundary` and `pnpm check:old-shell-node-floor` run on every PR in `.github/workflows/core-boundary.yml`.
- Foundation must not import feature, core, or CLI implementations or contracts.
- Agent substrate (`tools`, `mcp`, `claude`) must not import Fleet execution policy (`fleet`). Gateway model meanings and delegation registrations arrive through explicit ports.
- Consume private workspace packages through declared exports; never deep-import another package's source.
- Keep headless runtime imports free of UI/host startup side effects. Browser graphs remain Node-free.
- Core coordinates durable state through one writer and composes features through explicit dependency objects. Avoid mutable shared capability bags, DI containers, and service locators.
- Published Console bins and `./cli`, `./desktop-protocol`, `./access-protocol` exports remain compatible. Private package renames do not change HTTP/MCP/storage identities.

## 4. State Synchronization

Fleet supports multiple concurrent instances sharing the same durable state files via the `fs-store` advisory directory lock (`withDirectoryLock`) combined with atomic writes and read-time snapshots. Developers must avoid hidden process-global state and use explicit service instances plus pull-based resolvers.

## 5. Isolated Development Data

Everything a user chooses in a Console — settings, credentials, AI Gateway selection, and accumulated workspace knowledge — belongs to that Console instance and lives in its slot, `<fleet-data-root>/console` by default. The Fleet data root itself holds only what is shared across hosts: the update check and the `computer-use/` and `desktop/` host directories. `pnpm fleet`, `pnpm console`, and `pnpm desktop` run through `scripts/run-isolated.mjs`, which points all three at one checkout-local Fleet root so their Fleet stores do not read or overwrite the user's own Fleet slot (external agent state is a separate boundary below):

| Variable | Development value | Owns |
|---|---|---|
| `FLEET_DATA_DIR` | `<checkout>/.fleet/isolated` | The data root: host-shared directories, and the default parent of the Console slot |
| `FLEET_CONSOLE_DATA_DIR` | `<checkout>/.fleet/isolated/console` | The Console slot: settings, credentials, AI Gateway selection, workspaces, durable state, runtime lock |
| `FLEET_DESKTOP_DATA_DIR` | `<checkout>/.fleet/isolated/desktop` | Desktop owner identity and Electron user data |

Two Console instances that share a data root still get separate slots when they run on different channels or from different checkouts, so each keeps its own selection and login. The `fleet` launcher resolves the slot by the same rule as the Console server, which is what lets `fleet gateway` read what the Console was told to expose. Values left at the previous location are carried over once, on first access, and the old file is removed with them, so one place holds the answer. A file that cannot be read blocks the write that would strand it rather than silently starting empty, and a previous location that resolves to the destination itself is never treated as a source.

`pnpm fleet` runs this checkout's built `fleet` launcher, so every command the installed binary accepts works against the isolated root — `pnpm fleet gateway status`, `pnpm fleet --help`, `pnpm fleet console status`. It runs the build output, so build once before using it. `pnpm cli` remains as the former name of the same target.

Because the root is isolated, a development run starts with no credentials, no installed marketplace plugins, and no accumulated workspace knowledge — that is the point of the isolation, not a defect. Set any variable yourself to override the default slot; each must be an absolute path, and a relative value fails loudly rather than silently falling back to the real root. `FLEET_CONSOLE_DIR` remains accepted as the former name of `FLEET_CONSOLE_DATA_DIR` so already-shipped Desktop shells keep working, but Desktop honors that older name only when packaged.

On Windows, a development Desktop that manages a WSL Console keeps that Console's runtime and data in `~/.fleet-dev/<first 8 characters of the Desktop owner id>` inside the distribution, never in the Linux user's `~/.fleet`. It installs the Console package named by `FLEET_DESKTOP_WSL_CONSOLE_TARBALL` (an absolute Windows path to a `pnpm pack` tarball of `runtime/fleet-console`), and `FLEET_DESKTOP_WSL_CONSOLE_ENV` (a JSON object of strings) adds variables to that Console's environment, such as agent-state isolation. A packaged Desktop ignores both.

Because a caller's own values win, an agent session that a Console launched already carries that Console's `FLEET_DATA_DIR`, `FLEET_CONSOLE_DATA_DIR`, and `FLEET_DESKTOP_DATA_DIR` — plus pnpm's `INIT_CWD`, which the `fleet` launcher uses as its working directory. From such a session, `pnpm console start` in a worktree reports or reuses the parent's running Console instead of starting the worktree's, and a launcher run starts in the main checkout. Before starting anything, set the worktree's own absolute slot paths explicitly and clear `INIT_CWD`, then confirm the served lock and process path belong to the worktree.

Before trusting a prescribed shell idiom (the cleanup traps, `OUT=$(cmd); rc=$?`, `$pipestatus`), run it once under both `zsh` and `bash` with a forced failure or signal; for a signal, start the target in a new session with SIGINT restored — `perl -MPOSIX -e '$SIG{INT}="DEFAULT"; POSIX::setsid(); exec @ARGV' bash script.sh &` (macOS has no `setsid`) — have it create a ready file right after registering its traps, wait for that file, and only then signal its whole group with `kill -INT -- -<pid>`, because a `&` job of a non-interactive shell starts with SIGINT ignored, which silently disables a bash INT trap, and a signal sent before the traps are set is lost or kills the target untrapped.

### Agent state is a separate boundary

The isolated development targets relocate Fleet state, not all state of external Agent CLIs. Claude terminal and chat children can inherit the user's Claude configuration, folder trust, session history, environment credentials, and OS authentication stores. Those children load global skills from `CLAUDE_CONFIG_DIR` (otherwise `HOME/.claude`). A run that must not touch the user's global skills sets both variables, as the preflight below does. `CLAUDE_CONFIG_DIR` relocates Claude configuration and records, but does not sandbox hooks, project settings, or every SDK authentication path. In particular, an SDK helper's isolated home can deliberately reuse default credentials; its name is not a no-user-write guarantee.

Before E2E launches any Claude child, follow the single procedure in [Claude state and trust preflight](../.claude/skills/console-e2e/references/claude-state.md). It covers route-specific paths, a clean environment, normal folder-trust preparation, credential limitations, stop conditions, and scoped before/after evidence. Do not repair a fresh test login by reconnecting the real Fleet root: legacy credential carry-over can remove its source after migration. Do not edit the user's trust list or remove existing test traces as part of verification.
