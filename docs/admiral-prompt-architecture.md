---
maintainer: admiral-only
edit_policy: |
  DO NOT MODIFY THROUGH A DELEGATED RUN.
  This document is the Admiral persona's self-model — its operational reference
  for how delegation policy and live Fleet state flow through Fleet Console's
  terminal launcher and agent runtime. Updates must originate from the Admiral
  directly, in response to verified code changes in that policy or in runtime
  lifecycle machinery.
---

# Admiral Policy & Runtime Architecture

> This document is owned by the Admiral persona only. Updates must come only
> from the Admiral, in response to verified changes in delegation policy, runtime
> lifecycle machinery, or the mod that carries it.

---

## 1. Purpose

This document is the operational reference for how a delegated run reaches a
model and how the runtime lifecycle boots. Fleet appends no text to host system
prompts, distributes no delegation skills, serves no routing MCP resources, and
injects no per-turn runtime-context tags. Seat assignment is code: the routing
mod of section 2.1 asks Console per dispatch and Console answers. Live state is
consumed through public leaf package APIs and package-local policy modules.

This document is for the Admiral. It is not a public spec and not a contributor
guide. Post-verification documentation remains host-owned
operations; they are not delegated.

---

## 2. Delegation Policy Surface

Fleet contributes no host-routing prompt. The `<fleet_gateway_routing>` system-prompt
append, the `fleet://ai-gateway/*` resources, the `assets/ai-gateway/` prose, and the
`gateway_models` tool are retired; subagent and Workflow assignment is the code rule
in section 2.1. The `fleet-ai-gateway` MCP server serves one tool, `models` (the enabled
models and their allowed efforts, without quota data or ranking), only to
Commodore sessions (an in-process group) and Objective Commander sessions (a reserved HTTP
server whose token is issued, and whose calls are re-checked, only for Commanders).
An objective's Commander model, when a Commodore first plans or commences it, and each
member's model, at muster, are decided in this order: the model the person set (for that
Commodore's Commanders, or for that member); a model the Commodore passes as
`commanderModel`, or the Commander passes for the member, which must be in `models`;
otherwise AI Gateway routing, judged with the Commodore's own model and effort for a
Commander and the Commander's for a member. A failed judgment takes the code rule's order,
and when every enabled model is critical, the enabled model with the most quota left. The
default is to pass no model. Only two texts say so, each once: the `commanderModel` input
description a Commodore reads, and the `fleet-ai-gateway` server instructions a Commander
reads; the Commodore system prompt carries no model-selection sentence, and neither text
repeats the fallback order. A Commander changes a member through `set_member_launch`,
which still requires a model.
Existing sessions apply a model selection when idle or after their current turn. The
Commander cannot overwrite a person's chosen model; legacy selections without recorded
ownership are conservatively protected as person-chosen.

`claudeCodeSystemPrompt` (`on` | `off`, default `on`) chooses whether a session loads
Claude Code's own base prompt; `off` runs it without a system prompt. It is a per-Commodore
switch. Fleet writes no text of its own under either setting. Instructions users wrote
before custom instructions were removed stay in storage as their data, but no session
loads them.

The two surfaces express the same setting inversely, so they are mapped in one place
(`agent-cli/session.ts` and `agent-cli/builders/claude.ts`) rather than by each host.
The CLI omits every flag when the harness prompt is used, while the SDK must say
`{ mode: "preset" }` there — omitting `systemPrompt` on that surface yields a minimal
prompt, not the harness one. The SDK also rejects an empty `replace` body, so the
"no system prompt" state that the CLI writes as `--system-prompt ""` is an omission
on the SDK side.

Fleet does not install a session hook, add a version stamp, or rewrite Claude Code's
`Agent`/`Task` calls. Claude Code owns nested agent creation and model selection.
Fleet's AI Gateway still selects models for named Objective Commanders and members;
that roster-based launch is separate from a Claude Code subagent.

Codex compaction uses the Claude Code harness protocol declared in AI Gateway. The
Gateway recognizes the standalone compact request, obtains a Codex checkpoint, and
reuses it only when the next request carries the matching continuation summary and
proof for the same session, model, and account. An older checkpoint without this proof
is not replayed. The SDK's normal compact boundary message remains a UI signal, not
an input to Gateway routing.

## 3. Live State Access

Runtime state is read through direct owners:

- Rendered hook assets: `runtime/fleet-console/foundation/agent-runtime/assets/hooks/`, generated into the embedded ESM manifest `EMBEDDED_AGENT_CLI_HOOK_ASSETS` in `runtime/fleet-console/foundation/agent-runtime/src/fleet/agent-cli/assets.generated.ts` via `scripts/generate-fleet-admiral-assets.mjs`, and wired by `src/agent-cli/plugin/fleet.ts`. The version stamp needs no asset — `src/agent-cli/plugin/fleet.ts` writes its response into `hooks/hooks.json`.
- Routing inputs: the assignment route reads exposure, effort exposure, provider priority, and the quota allowance at call time (`runtime/fleet-console/features/ai-gateway/host/start.ts`), never from a session-start snapshot, so enabling or disabling a model takes effect from the next dispatch.
- Executor/session/model state: `@fleet-console/agent-runtime`
- MCP registry/server state: `@fleet-console/agent-runtime`

These values are operational inputs for services, overlays, tools, and status
rendering. MCP registry/server state stays live for tool exposure, but no longer
serializes per-tool doctrine into the Admiral system prompt. These values are
not serialized into a per-turn prompt wrapper.

---

## 4. Lifecycle Boot

Console boots one Admiral runtime for its execution host.

`runtime/fleet-console/features/execution/host/agent/routes.ts` starts
`createFleetGatewayAgentRuntimeLifecycle`
(`runtime/fleet-console/foundation/agent-runtime/src/fleet/agent-runtime/gateway-runtime.ts`).
That function opens the in-process Fleet MCP runtime. Its `cleanup()` stops that
MCP server. The shell `fleet` entry does not boot a second copy.

---

## 5. Executor Path

Executor sessions receive their allowed MCP tools at connect time. They do not
receive hidden runtime-context prompt tags.

---
