# `dev-multi` — Multi-Server Verification Harness (Test-Only)

- **Purpose**: Local single-origin `/s/<connectionId>/api/v1/...` verification harness for Criterion 4 (multi-server simultaneous attach, seamless switching, per-server isolation, root `/api/v1/*` bypass detection, and Contract v0.50 §7 Rule 6 simulation: `/console/`-scoped app CSP, `Content-Security-Policy: sandbox` + `X-Content-Type-Options: nosniff` on relayed/control HTTP responses, `Sec-Fetch-Mode: navigate` / blocked `Sec-Fetch-Dest` refusal, and the narrow download exception for `GET` + `Sec-Fetch-Mode: navigate` + `Sec-Fetch-Dest: empty` on `/s/*` with forced `Content-Disposition: attachment` preserving upstream filename).
- **Excluded from published bundles**: Built only via `runtime/fleet-web/vite.dev-multi.config.ts` into `runtime/fleet-web/dist-dev-multi/` (`.gitignore`). Production `index.html`, `vite.config.ts`, `src/**`, and `dist/` never reference this directory, and `dev-multi.test.ts` asserts zero leakage into `src/**` and built `dist/`.
- **Safety boundary**: Never attaches to real remote servers or the user's real Fleet Console (`~/.fleet`). CLI mode only launches and owns isolated loopback Consoles under `os.tmpdir()` or `<repo>/.fleet/e2e-*` using `fake-claude.mjs` (0 paid calls), verifies `lock.pid === spawnedPid`, records its own PIDs, and stops only its own verified PIDs on exit.
- **CI**: `dev-multi.test.ts` runs under `pnpm --filter @fleet-console/web test` using in-process HTTP/WS stubs only (no Console processes spawned). Live two-Console verification is invoked manually.
- **Removal**: Delete `runtime/fleet-web/dev-multi/`, `runtime/fleet-web/vite.dev-multi.config.ts`, and `runtime/fleet-web/.gitignore` (zero production source changes).

## Quick Start (Live Two-Console Verification)

```sh
pnpm --filter @fleet-console/web exec vite build -c vite.dev-multi.config.ts && \
  node runtime/fleet-web/dev-multi/relay.mjs
```

### `B_staleAfterSwitch` (Post-Switch Stale List Probe)

Reproduces or verifies active-server commodore/objective list freshness across A→B and B→A switches after out-of-band API mutations (create commodore, create objective, rename commodore, delete commodore) in the unified sidebar at both wide (`1440×900`) and narrow (`390×844`) widths:

```sh
pnpm --filter @fleet-console/web exec vite build -c vite.dev-multi.config.ts && \
  node runtime/fleet-web/dev-multi/stale-switch.mjs --out-dir <abs-dir> --prefix stale-switch-<sha>
```
