---
name: clean-code
description: Consolidate over-split files, forwarding proxies and duplicated logic in a named package, or diagnose where to do so. Use direct fixes for bugs and formatting.
---

# Clean Code

Start with the requested package and the caller that has to cross too many files. A diagnosis maps that path and a shorter alternative. For a refactor, make the change in coherent groups and check each against its callers.

## Which layer can disappear?

- **Structure:** Trace re-export chains and factory → singleton → proxy hops. A tiny `create*(deps)` may isolate mutable state between tests. Compare declared exports, barrels and real consumers before folding a layer. Preserve dependency direction and module lifetime.
- **Duplication:** Compare two callers on the same input and on their exceptions. A forwarding wrapper may own error translation, access checks or cleanup. Share identical behavior at the lowest common dependency; keep meaningful caller differences visible.
  - Before sharing a helper, list what each caller may overwrite and what it must preserve. In [#3337](https://github.com/sbluemin/fleet-harness/pull/3337), `mergeArchiveReport` only needed to fill missing goals or states. A general upsert could replay an earlier archive over a same-turn restore and rename. Check both the missing-state case and the resolved state **and** title.
- **Dead code:** A name search misses whole `deps` objects, type-only paths, dynamic references and CSS borrowed by another component. Follow the object and check consumer types. `git grep --untracked` also sees new files and hidden tracked paths missed by default searches.

Move the implementation, redirect imports, then remove the absorbed files. Search again for old paths and compare the public surface. Run available `typecheck`, `test` and `build` scripts for affected packages and consumers (`pnpm --filter <pkg> <script>`); verify the filter matched. Report the before/after dependency path, remaining exceptions and checks. Recount after the last edit: fewer files alone don't show a simpler API.
