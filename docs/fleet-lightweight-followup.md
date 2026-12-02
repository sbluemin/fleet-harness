# Fleet Lightweight Follow-up

## Background

Fleet now uses explicit package ownership without standalone Admiral compatibility packages.

- `runtime/fleet-core/cli` owns the thin `fleet` launcher: argv/process lifecycle, host-specific adapters, concrete runtime assembly, and an ephemeral loopback AI Gateway for a Claude Code child with inherited stdio; it consumes Admiral policy from `@fleet-console/agent-runtime/fleet` and does not own PTY/TUI/interception.
- `runtime/fleet-core` owns the standalone loopback HTTP backend, REST/SSE/WebSocket, PTY/provider runtime, and durable state; `runtime/fleet-screen` and `runtime/fleet-web` own the shared screens and browser entry, and `runtime/fleet-console` packs core and web under `@dotobokuri/fleet-console`.
- `runtime/fleet-desktop` is an optional thin Electron shell that supervises the Console through the public protocol and loads its own bundled screen from the app origin; it owns no duplicate server or service runtime.
- `runtime/fleet-core/foundation/infra` owns host-agnostic infrastructure and I/O gateways.
- `runtime/fleet-core/foundation/agent-runtime` owns Fleet-domain-agnostic executor runtime, generic in-process MCP server primitives, and the shared register data contract.
- `@fleet-console/agent-runtime` owns the tool vocabulary, MCP serving, and the Claude gateway SDK.

## Purpose

The follow-up keeps lower packages host-agnostic while preserving a clear home for each behavior. The goal is explicit construction, one-way dependencies, and no hidden process-global runtime state.

## Current State

- **Logical ownership:** Final package homes are split by domain.
- **Dependency direction:** Console composition -> features -> foundation, with `fleet-desktop` consuming only the Console public protocol. The root `AGENTS.md` owns this rule.

## Goals

- **Thin lower layers:** Keep lower packages focused on reusable infrastructure and MCP behavior.
- **Explicit host assembly:** Keep concrete boot order in `runtime/fleet-core/cli`.
- **No compatibility facades:** Do not recreate deleted namespace or factory packages.

## Guardrails

- Keep lower packages host-agnostic.
- Keep host imports on public package exports plus package-local `.js` relative imports.
- Use explicit `create*(deps)` factories where a new injectable service is genuinely needed.
