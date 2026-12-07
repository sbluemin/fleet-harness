# Approved design implementation and verification

### Implement (after approval)

- Work in a canary-based worktree via the `git-worktree` skill. If canary introduced new packages since the last install, run `pnpm install --frozen-lockfile` in the worktree first (plugin bundles fail to resolve otherwise).
- **Token-first**: add/adjust tokens in `theme.css` base `:root`, retune in each theme variant block. **No CSS comments inside theme variant blocks** — the contract test's declaration matcher treats them as declarations and fails; comments belong in base `:root` only.
- **Schema stability**: for persisted keys (accents, group colors), prefer a read-side legacy mapping (`normalizeAccentKey`/`LEGACY_ACCENT_KEYS` pattern) over a durable-schema migration; keep write-side accepting legacy keys.
- **Co-update the contract test**: `design-contract.test.ts` is a living contract, not an obstacle — when the grammar legitimately changes, update the pinned counts, block assertions, and token whitelist regex *with* the change. Making the old pins pass without moving the contract is the defect, not the fix.
- **Plugin CSS**: `var()`/`color-mix` only — never introduce a new raw literal while removing an old one.

### Verify and ship

- **Before handing off the worktree**, if you changed CSS custom-property references or split a stylesheet within the Fleet Screen design contract's scope, see `runtime/fleet-screen/AGENTS.md` (Design invariants). From the worktree root, run the contract's custom-property case and confirm the named test ran and passed:

  ```sh
  pnpm --filter @fleet-console/screen test tests/design-contract.test.ts -t 'requires every referenced custom property to have a CSS definition or runtime injection' --reporter=verbose
  ```

  This is a repository static check, not a browser restriction on cross-file variables: a definition only in another non-theme stylesheet does not satisfy the check by itself. A web build or visual pass does not replace this check.

- Build (tsc — vitest alone does not typecheck) + fleet-console tests + **each touched plugin's own test runner** (fleet-console green ≠ plugin green).
- **Headed visual verification gate before delivery**: compare the result against the approved mock in all three themes with screenshot evidence, region by region per [Compare against an approved mock](../../console-e2e/references/verification.md#compare-against-an-approved-mock); if token cohesion falls short or default form styles survive, polish before handing over.
- Ship via the `pr-workflow` skill under the root `AGENTS.md` standing delivery authorization or an explicit PR request; honor a local-only request or narrower scope. Diagnosis alone does not authorize implementation or publication. A plugin-visible change is a Fleet Console change for changelog purposes.
