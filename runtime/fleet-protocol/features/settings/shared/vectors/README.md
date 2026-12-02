Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).
- `desktop-theme-tokens.json`: verified against `desktopThemeSnapshot` by `runtime/fleet-core/tests/desktop-theme-snapshot.test.ts` and read against `theme.css` by `runtime/fleet-screen/tests/design-contract.test.ts`.
- To update values, run `desktopThemeSnapshot` (verified by the core test) and replace the JSON with the server's actual output.
