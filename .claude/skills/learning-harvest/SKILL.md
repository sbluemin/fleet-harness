---
name: learning-harvest
description: Capture recurring, costly mistakes in the relevant skill, check or instruction, or prune stale guidance after substantive work. Use for reusable lessons rather than a git history summary.
---

# Learning Harvest

Look back at work that took a wrong turn. What observation changed the diagnosis? If the next task could hit the same expensive or non-obvious trap, put that observation and the working remedy where the decision happens. A one-off model mistake rarely predicts the next one.

**Example:** an old marker survived a rebuild, so a paid trial measured yesterday's code. In the runner notes, check a string from the latest edit in the artifact actually executed. A blanket “verify more” rule wouldn't catch this.

- For a reproducible product failure, look for the closest representative test and apply the repository's test admission policy. Use a mechanical check for a mechanical invariant.
- For a recurring workflow, improve the existing skill. Put a platform-specific trap beside its command. Reserve `AGENTS.md` for stable facts whose absence would hurt before anyone opened that skill. Personal preferences belong in memory, not project policy.
- Search for the old advice, including hidden files. Replace stale text, merge duplicates and follow incoming links. If the lesson is already easy to find, leave it alone.

Try the failing case and a nearby case where the advice shouldn't fire. Report what changed, where, and what you tried. For a retrospective alone, describe the finding; for maintenance, make the useful edit directly.
