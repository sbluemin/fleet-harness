# Change the rule that caused the mismatch

A new global token for one panel can recolor unrelated surfaces. Reuse the semantic token through `var()` or `color-mix()` first. For a new shared role, set the base in `theme.css`, retune both themes and update the design contract with the grammar. If a new package fails to resolve after a canary update, refresh with `pnpm install --frozen-lockfile`. Keep comments outside variant declarations so the matcher reads them correctly. Preserve saved accent and group keys through compatible mappings.

Splitting CSS can pass the browser and fail the static check: a definition in another non-theme stylesheet alone may not count. For custom-property edits or splits, confirm this case actually ran:

```sh
pnpm --filter @fleet-console/screen test tests/design-contract.test.ts -t 'requires every referenced custom property to have a CSS definition or runtime injection' --reporter=verbose
```

Check affected tests, types and builds separately. [Compare headed screenshots](../../console-e2e/references/verification.md#compare-against-an-approved-mock) region by region against the intended result or mock in Dark and Light. Use [Fleet Browser](../../console-e2e/references/fleet-browser.md) first. If the [agent-browser fallback](../../console-e2e/references/agent-browser.md) is needed, pass `--headed` for this comparison. Note missing states or themes rather than inferring them from a build.
