# Source-built canary Console refresh

This opt-in development runner keeps a **dedicated loopback Console** on the merged `canary` branch of a trusted Fleet source repository. It is not an updater for installed Fleet, a way to serve an unmerged pull request, or a service installer. It does nothing until started by the runtime owner.

## Before starting

- Use a dedicated runtime with explicit, existing absolute `HOME`, `FLEET_DATA_DIR`, `FLEET_CONSOLE_DATA_DIR`, `FLEET_DESKTOP_DATA_DIR`, and `CLAUDE_CONFIG_DIR`. See [Isolated Development Data](fleet-development-reference.md#5-isolated-development-data). Do not inherit these settings from another Console. For unattended verification, use the isolated environment and local no-provider fixture described in [Console E2E setup](../.claude/skills/console-e2e/references/setup.md). The refresher does not select or sign in to a model.
- For an existing dedicated runtime, its owner must stop it normally and hand it over before starting the refresher. Retain the same slot, user data and browser origin; do not re-seed or clear them. Confirm the port is free and that the Console's fixed-port setting, if configured, agrees with it. Never point the runner at installed or unrelated runtime data.
- Use a trusted, unauthenticated HTTPS repository, or an explicitly owned `file:` repository for verification. The runner builds that repository's merged source, including its package build scripts; it is not a sandbox for untrusted source. Use a POSIX host and a current Node that meets the workspace's build requirements, with Git and pnpm on `PATH`. Put the refresher script itself on a stable, operator-controlled path, outside the builds it will serve. Pick a new `--refresh-dir` (its parent must exist), separate from runtime data and `HOME`.

```sh
node /path/to/scripts/canary-console-refresh.mjs \
  --refresh-dir /path/to/dedicated-build-storage \
  --remote https://github.com/sbluemin/fleet-harness.git \
  --port 48000
```

## Refresh and failure behavior

Every minute by default, the runner fetches exactly `refs/heads/canary` and resolves a full commit SHA. It skips the same SHA and refuses a non-descendant of its active revision. Installation and build run under a separate builder home and without inherited provider, session or Git credential settings. Each candidate is built in a new detached worktree; the running tree is not updated in place.

The runner stops only the Console child it started, waits for shutdown, then starts the candidate on the same dedicated port and slot. It verifies a unique, public static asset on loopback before recording the new SHA as active. It does not read the Console lock or probe authenticated or model endpoints. A build failure leaves the old process running. A startup failure triggers a restart of the prior build when the failed child has stopped and the port is free. This is a **build rollback**, not a rollback of state migrations or of external effects. If the slot or port is no longer safe to start, the runner stops instead of taking over another process or editing runtime state. There is a brief outage during cutover and rollback.

The runner logs the actual build SHA and UTC times for promotion, rejection and rollback. An unchanged rejected SHA is not retried automatically. Stop the runner normally before inspecting failed builds, reviewing disk usage, or choosing a new refresh directory to retry the same SHA. The runner retains its source trees and never deletes runtime data; periodically prune obsolete detached trees with Git from the stopped runner's own bare repository, keeping the recorded active tree and any tree needed for recovery. After an interrupted shutdown, verify the runner and the dedicated Console are down before handling a stale `refresh.lock`; do not remove or edit the Console's own lock.

The SHA detection pattern is independent of how the Console starts. A different dev server can reuse the fetch-and-pin pattern with its own source ref, ownership and readiness check; this runner deliberately does not manage any other dev server.
