# Admiral Workflow Reference

This document is the operational doctrine for agents working inside this repository.

## 1. Ownership

Package ownership and dependency boundaries live in the root `AGENTS.md` and in the child `AGENTS.md` along each path (`runtime/fleet-core/`, `runtime/fleet-screen/`, `runtime/fleet-protocol/`, `runtime/fleet-web/`, `runtime/fleet-openui/`, `runtime/fleet-console/`, `runtime/fleet-desktop/`). This reference does not restate them; read the owner file for the path you change.

One launcher boundary is easy to miss: the `fleet` launcher under `runtime/fleet-core/cli` keeps argv dispatch, process lifecycle, and host adapters, and must not own PTY, TUI, terminal I/O interception, host-agnostic infrastructure internals, or generic MCP transport internals.

## 2. Allowed Dependency Direction

```text
@dotobokuri/fleet-console (packaging only: packs @fleet-console/core + @fleet-console/web)

@fleet-console/core
  (package-local: cli/ launcher + core/host/ composition + features/*/host/)
  -> @fleet-console/ai-gateway, @fleet-console/updates
  -> @fleet-console/agent-runtime, @fleet-console/infra, @fleet-console/process,
     @fleet-console/approval
  -> @fleet-console/protocol, @fleet-console/lifecycle, @fleet-console/openui

@fleet-console/screen
  (package-local: core/client/ + features/*/client/ + slots/)
  -> @fleet-console/ui, @fleet-console/markdown, @fleet-console/font-picker
  -> @fleet-console/protocol (non-Node-only), @fleet-console/i18n, @fleet-console/link,
     @fleet-console/openui

@fleet-console/ai-gateway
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
2. Keep shared Fleet execution policy under `runtime/fleet-core/foundation/agent-runtime/src/fleet/`, and Gateway model exposure and the routing decision under `runtime/fleet-core/features/ai-gateway/runtime/src/fleet/`. Fleet hooks and agent registration use the SDK's in-process ports; no Fleet hook asset or routing Mod is shipped.
3. Keep the Admiral runtime boot explicit in `createFleetGatewayAgentRuntimeLifecycle` (`runtime/fleet-core/foundation/agent-runtime/src/fleet/agent-runtime/gateway-runtime.ts`). Console starts it from `runtime/fleet-core/features/execution/host/agent/routes.ts`.
4. Keep the routing decision in Console, not in a prompt or a hook: SDK callbacks record dispatch intent and enforce the subagent guard, while AI Gateway resolves the execution's virtual model once and retains that assignment. Workflow stage-by-stage model assignment is retired. Never gate a hook on `Skill(<name>)` — Claude Code evaluates `if` as a permission rule whose content match needs the tool's `preparePermissionMatcher`, which the Skill tool lacks, so such a hook is silently skipped forever.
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

Fleet Console UI and `fleet update` update only the sole published package `@dotobokuri/fleet-console`. Operators and contributors should keep the following behavioral facts in mind:

- **Local builds are rejected.** The `POST /api/v1/updates/apply` route returns `403` for unpublished/local builds (for example `pnpm console` or `tsx` runs). Self-update only works against globally installed npm packages.
- **Update applies immediately.** The update route accepts the request regardless of active terminal sessions; the running PTY sessions are not terminated before the update proceeds.
- **Preflight before stop.** A writable global `npm`/`pnpm` install that owns the current package is resolved *before* anything is torn down — first server-side (the `POST /api/v1/updates/apply` route returns `503` and never spawns a worker when no usable, writable global manager is found) and again inside the detached worker. A preflight failure leaves the running console untouched, so the operator can install by hand; the server-side rejection surfaces as the `503` response rather than a worker file. Only failures that occur after preflight — for example a `node-pty` native rebuild during the install step, which runs once the old server has begun stopping — produce the worker status/log files described below.
- **Failure recovery is file-based.** The detached worker writes a JSON status file and a plain-text log file under the console data directory. If the worker fails before the new server starts, inspect those files; do not rely on browser state.
- **New server, new random port.** After a successful install the worker stops the old server and starts a fresh one on a new OS-assigned loopback port, then opens that URL in a browser. The previous tab is intentionally not reused or auto-reloaded.
- **One host package.** `@dotobokuri/fleet-console` is the sole published host and owns both bins; update only that package for the runtime and bins.

### Desktop supervision

Desktop ownership metadata is provenance, not a Console channel. `POST /api/v1/updates/apply` retains the global-package worker; managed `console/latest` updates stay in Desktop's hardened relaunch installer until a recoverable same-window handoff exists. Remote access and pairing are owned by the Console; Desktop keeps only the headless plumbing described in `runtime/fleet-desktop/AGENTS.md`. Release automation keeps the GitHub Release draft until supported assets and required verification/signing gates pass. macOS requires the configured Developer ID/notarization path, Windows requires the configured Authenticode path, and Linux AppImage integrity is checksum/GPG material when release credentials provide it; do not claim an unavailable local signing identity as a signed release.
