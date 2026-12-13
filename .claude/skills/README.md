# Repository task skills

These are notes for working on Fleet, separate from what Fleet embeds in a session. Start with the mistake someone could repeat: **what were we doing, what fooled us, what worked instead?** Put the answer where the next person will look. For example, a filtered test command exited zero with no matching package. Check the named job in its output rather than adding another sign-off.

Use `name` matching the directory and a plain, single-line `description` (≤500 characters). Describe the trigger and the closest alternative. Keep the decision in `SKILL.md`; link longer commands or platform details from the situation that needs them. Reuse the relevant skill, tool or `AGENTS.md` instead of copying its procedure. See [learning-harvest](learning-harvest/SKILL.md) for pruning.

## Try a real distinction

| When the request sounds like… | Start here | What changes the answer? |
|---|---|---|
| “Escape fired behind the modal” / “Let me try it” | console-e2e / console-handoff | Reproduce in the affected browser or Desktop; a trial instance stays open. For web checks, use agent-browser only when Fleet Browser is unavailable or lacks a required capability; a browser tab cannot test a Windows tray action. |
| “Typing slows down” / “The loop takes too many calls” | console-performance / ai-gateway-loop-optimization | Measure renderer work per event vs provider requests per fixed task. |
| “The chips look different” / “Which interaction should we use?” | design-sweep / product-proposal | Compare rendered peers vs interactive alternatives. |
| “Too many wrappers” | clean-code | Follow consumers before folding an apparent proxy. |
| “Compare an old build” / “Refresh this topic” | git-worktree / rebase-on-canary | Detached snapshot vs replay onto the fetched base. |
| “Ship this PR” / “Prepare a release” | pr-workflow / release-version-update | Merging into canary differs from moving main, which publishes. |

Run `node .claude/skills/validate-skills.mjs` at the repository root for names, parsed descriptions, file links inside the skills tree and reachable Markdown references. Check anchors and try a neighboring case separately: the validator doesn't test routing. See [instruction maintenance](../../docs/instruction-maintenance.md#개편-검증) and [representative evaluation](../../docs/instruction-evaluation.md) for comparisons; reading a scenario isn't a model run.
