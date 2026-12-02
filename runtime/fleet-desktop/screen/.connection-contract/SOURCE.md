# Temporary Connection Transport Contract Copy

Copied verbatim without modification from `runtime/fleet-screen/connection/transport.ts` before `@fleet-console/screen/connection` lands in `feat/arch-transition`.

- **Source commit:** `8dd404b5829bea1d427a634fa5923753f82f196e` (`8dd404b58`, verified via `git -C /Users/sbluemin/workspace/fleet-harness show 8dd404b58:runtime/fleet-screen/connection/transport.ts`)
- **Removal plan:** Delete `screen/.connection-contract/` and repoint `screen/slots/connection-transport.ts` to `@fleet-console/screen/connection` once that export enters `arch/desktop`.
