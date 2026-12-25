# Model catalog and accounts

Read the relevant section of [architecture-reference.md](architecture-reference.md) before changing registration, migration, runtime selection or assignment. `src/index.ts` is the public facade.

## Catalog and credentials

- `models.json` is the only source of selectable models. `src/models.ts` validates those entries. CLI discovery may resolve versions, efforts and availability but must never silently substitute a model. Claude family aliases come from the installed CLI; never pin a Claude version in the catalog.
- Settings and auth receive an explicit Console data root. Only `src/auth/` constructs credential stores. Keep existing settings filenames, `auth.json` provider ids, and unrelated entries compatible. Never automatically delete unrelated credentials when a provider is removed.
- Only the CLI may log in, refresh or write subscription credentials. Fleet may read them for authorized quota checks only. Never copy them between homes, re-import them into Fleet, log them or put them in browser DTOs. Usage is read automatically for every signed-in account, and a failed read never hides, blocks or signs out its models.

## Assignment

- The candidate policy reads exposure and quota at assignment time. First-use order restricts automatic assignment to the first visible provider with an enabled, unexhausted model, even under `critical` pressure. Otherwise the normal list excludes hidden and `critical` providers. Measured candidates are ordered by headroom, and unmeasured candidates follow without ranking among themselves. Fleet does not assign models to Claude Code subagents or Workflow stages.
- `src/fleet/routing-batch.ts` owns the Objective Commander and member model route (`models/routing-assign`), and only that route makes an AI judgment, among the code rule's candidates. The judge is the commodore's model and effort — the running commodore session, otherwise that commodore's resolved coordinates — not the commander's model, and no routing-model setting exists. The host keeps one in-memory session per objective for the life of the Console process: the first judgment creates it, later judgments use that same live child, and a model or account change, a failed or timed-out judgment, objective archive, or Console shutdown discards it. Each turn sends a fresh full state snapshot, the current candidates, and the current output schema. A failed judgment takes the head of the code rule's order. Only this route falls back to the model with the most quota left when all remaining models are excluded for `critical` pressure.
