# Admiral Workflow Reference

This document is the operational doctrine for agents working inside this repository.

## 1. Ownership

Package ownership and dependency boundaries live in the root `AGENTS.md` and in the child `AGENTS.md` along each path (`runtime/fleet-core/`, `runtime/fleet-screen/`, `runtime/fleet-protocol/`, `runtime/fleet-web/`, `runtime/fleet-openui/`, `runtime/fleet-console/`, `runtime/fleet-desktop/`). This reference does not restate them; read the owner file for the path you change.

One launcher boundary is easy to miss: the `fleet` launcher under `runtime/fleet-core/cli` keeps argv dispatch, process lifecycle, and host adapters, and must not own PTY, TUI, terminal I/O interception, host-agnostic infrastructure internals, or generic MCP transport internals.

**Internal runtime vs. user-facing Admiral:** Existing internal names such as the execution host's Admiral runtime (`runtime/fleet-core/features/execution/host/agent/routes.ts`) and Admiral MCP registry remain unchanged for backward compatibility. The always-available **Admiral** feature (`runtime/fleet-core/features/admiral/` and `runtime/fleet-screen/features/admiral/`) is a Console product feature layered on top of those execution ports and Commodore contracts, not a replacement for the internal execution host.

## 2. Allowed Dependency Direction

```text
@dotobokuri/fleet-console (packaging only: packs @fleet-console/core + @fleet-console/web)

@fleet-console/core
  (package-local: cli/ launcher + core/host/ composition + features/*/host/)
  -> @fleet-console/models, @fleet-console/updates
  -> @fleet-console/agent-runtime, @fleet-console/infra, @fleet-console/process,
     @fleet-console/approval
  -> @fleet-console/protocol, @fleet-console/lifecycle, @fleet-console/openui

@fleet-console/screen
  (package-local: core/client/ + features/*/client/ + slots/)
  -> @fleet-console/ui, @fleet-console/markdown, @fleet-console/font-picker
  -> @fleet-console/protocol (non-Node-only), @fleet-console/i18n, @fleet-console/link,
     @fleet-console/openui

@fleet-console/models
  -> @fleet-console/agent-runtime
  -> @fleet-console/infra

@fleet-console/agent-runtime
  -> @fleet-console/infra
  -> @fleet-console/process
```

Forbidden patterns:
- Foundation importing a feature, `core/`, or `cli/` — implementations and contracts alike.
- The agent substrate (`/tools`, `/mcp`, `/claude`) importing its own Fleet policy layer (`/fleet`).
- Recreating deleted compatibility packages or namespace facades.
- Deep-importing package `src/**` or `internal/**` across package boundaries.

## 3. Operational Guidance For Agents

1. Ask whether the behavior belongs to host assembly, generic infrastructure, or generic MCP transport.
2. Keep shared Fleet execution policy under `runtime/fleet-core/foundation/agent-runtime/src/fleet/`, and model exposure and routing under `runtime/fleet-core/features/models/`. Fleet hooks and agent registration use the SDK's in-process ports; no Fleet hook asset or routing Mod is shipped.
3. Keep the internal Admiral execution runtime boot explicit in the Console execution host (`runtime/fleet-core/features/execution/host/agent/routes.ts`); the user-facing Admiral feature (`runtime/fleet-core/features/admiral/`) reuses that host through `AgentHost` and `registerMcp` without booting a second runtime.
4. Keep the routing decision in Console, not in a prompt or a hook: Console selects the model for a roster seat before starting its CLI. The CLI owns nested subagent calls. Workflow stage-by-stage model assignment is retired. Never gate a hook on `Skill(<name>)` — Claude Code evaluates `if` as a permission rule whose content match needs the tool's `preparePermissionMatcher`, which the Skill tool lacks, so such a hook is silently skipped forever.
5. Keep graph mechanics in the live Workflow tool contract rather than restating them in Fleet documentation; after meaningful returns, prune branches that can no longer change the host decision.
6. Keep implementation on the host by default; delegate only fully specified, mechanical, disjoint, independently checkable batches in isolated worktrees.
7. For mutating runs, inspect actual diffs and changed files against the settled host decisions before acceptance.

## 4. Compatibility Invariants

Preserve:
- Slash command names.
- Detached-job acceptance vs completion-push distinction.
- MCP/provider FIFO and archive behavior.
- Multi-instance state integrity for shared durable state.

## 5. Console Self-Update Operations

Fleet Console UI and `fleet update` update the installed package from its own release assets: `@dotobokuri/fleet-console`, or `@dotobokuri/fleet-core` on a server without the browser screen. Operators and contributors should keep the following behavioral facts in mind:

- **Local builds are rejected.** The `POST /api/v1/updates/apply` route returns `403` for unpublished/local builds (for example `pnpm console` or `tsx` runs). Self-update only works against globally installed npm packages.
- **Update applies immediately.** The update route accepts the request immediately without waiting for active chat sessions to drain.
- **Preflight before stop.** A writable global `npm`/`pnpm` install that owns the current package is resolved *before* anything is torn down — first server-side (the `POST /api/v1/updates/apply` route returns `503` and never spawns a worker when no usable, writable global manager is found) and again inside the detached worker. A preflight failure leaves the running console untouched, so the operator can install by hand; the server-side rejection surfaces as the `503` response rather than a worker file. Only failures that occur after preflight — for example an install-step failure that runs once the old server has begun stopping — produce the worker status/log files described below.
- **Failure recovery is file-based.** The detached worker writes a JSON status file and a plain-text log file under the console data directory. If the worker fails before the new server starts, inspect those files; do not rely on browser state.
- **New server, new random port.** After a successful install the worker stops the old server and starts a fresh one on a new OS-assigned loopback port, then opens that URL in a browser. The previous tab is intentionally not reused or auto-reloaded.
- **One host package.** `@dotobokuri/fleet-console` is the published host with the browser screen and owns both bins. `@dotobokuri/fleet-core` carries the same host without the screen and only the `fleet` bin. Install one of them, and update that package for the runtime and bins.

### Desktop supervision

Desktop ownership metadata is provenance, not a Console channel. `POST /api/v1/updates/apply` retains the global-package worker; managed `console/latest` updates stay in Desktop's hardened relaunch installer until a recoverable same-window handoff exists. Remote access and pairing are owned by the Console; Desktop keeps only the headless plumbing described in `runtime/fleet-desktop/AGENTS.md`. Release automation keeps the GitHub Release draft until supported assets and required verification/signing gates pass. macOS requires the configured Developer ID/notarization path, and Windows requires the configured Authenticode path; do not claim an unavailable local signing identity as a signed release.
