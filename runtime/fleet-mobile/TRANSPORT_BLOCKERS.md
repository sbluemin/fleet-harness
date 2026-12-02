# Fleet Mobile loopback transport design

Fleet Mobile never gives the embedded `WebView` / `WKWebView` any remote Console origin. Instead, the native shell bundles the Console UI inside the app and starts a **single app-owned loopback HTTPS gateway** (`AppGateway`) at launch—even when zero Consoles are paired or every paired Console is offline. The web view loads only that single local origin (`https://<app-host>:<app-port>/console/`).

## Local gateway, embedded assets, and routing

Each gateway start generates a fresh in-memory P-256 leaf certificate for the gateway's exact loopback IP SAN (non-CA leaf, 30-day lifetime; the private key is never persisted to disk or Keychain). Every incoming request to the local gateway must carry both the exact `Host` matching the gateway authority and a process-random 256-bit `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/` cookie (`fleet_mobile_gateway`). Requests with a missing or mismatched `Host` or cookie fail closed before routing.

The gateway serves exactly four route spaces and returns `404` for everything else:

1. **`/console/…` (embedded UI assets).** Served from the app-bundled `console/` directory produced by `pnpm --dir runtime/fleet-mobile web:build`. At startup (and during native builds), the shell verifies `manifest.json` (version 1, entry file, commit hash, exact file inventory, byte sizes, lowercase SHA-256 digests, and MIME types) and rejects missing entries, unlisted files, symlinks, and `.map` sourcemaps. If the asset bundle is missing or fails verification, the build or gateway startup fails closed—there is no remote fallback.
2. **`/s/<id>/api/v1/…` (HTTP and WebSocket relay).** Relays requests to the paired Console identified by opaque server `<id>`. Path validation runs before any upstream socket is opened: paths outside `/api/v1/`, `/api/v1/join` (regardless of query, case, or percent-encoding), traversal segments (`.`, `..`, `%2e`, `%2f`, `%5c`), duplicate slashes, backslashes, fragments, whitespace, and control characters are rejected locally with `404`. Upstream relay concurrency is bounded separately from static and control routes: 48 relays globally and 16 per target (`503` with `X-Fleet-Gateway-Error: busy` when exhausted). Gateway-generated errors always carry `X-Fleet-Gateway-Error` (`unknown_server`, `closed`, `unpaired`, `pin_mismatch`, `busy`, or `unreachable`).
3. **`/app/v1/…` (local control and multiplexed SSE).** Handled natively without forwarding to any remote server (8 KiB JSON request body cap):
   - `POST /app/v1/servers` — pairs or re-pairs from an access link (`{"ok":true,"id":"…"}` or `{"ok":false,"reason":"…","retryAfterSeconds"?:n}`). Failure `reason` values come strictly from a closed 10-code set (`pairing_target_invalid`, `pin_mismatch`, `unreachable`, `remote_link_rejected`, `host_mismatch`, `paired_device_limit`, `too_many_attempts`, `busy`, `remote_link_cookie_failed`, `remote_target_persist_failed`); raw server error codes and internal exceptions never pass through, and raw access links are never logged.
   - `DELETE /app/v1/servers/<id>` — forgets a Console (`204`), removing its target record, closing its sockets and SSE channels, clearing its remote cookies while advancing its cookie generation, and deleting its `c:<id>:` device-storage entries.
   - `PUT /app/v1/servers/<id>/label` — renames a Console (`204` or `400`).
   - `POST /app/v1/servers/<id>/attach` — runs a token-less pairing join (`{"ok":true,"access":"full"|"monitoring"|null}` or `{"ok":false,"reason":"…"}`); targets marked `closed` are refused locally without contacting the server.
   - `POST /app/v1/servers/<id>/reopen` — user-initiated token-less join that clears `closed` only after a 2xx response commits.
   - `POST /app/v1/servers/<id>/close` — tighten-only local state write (`{"ok":true}`): persists `closed`, closes target connections/channels, and does not contact the server.
   - `POST /app/v1/scan` (`202 {"request":"<id>"}`) and `GET /app/v1/scan/<request>` (`204` while pending, one-shot `200 {"accessLink":string|null}` deleted immediately on read) — asynchronous native QR scanner handoff.
   - `GET /app/v1/events`, `POST /app/v1/events/<stream>/channels`, and `DELETE /app/v1/events/<stream>/channels/<ch>` — single multiplexed SSE stream across all paired Consoles (initial `event: hello`, 15 s `:keepalive` SSE comments only, `event: o`/`e`/`x` channel frames, up to 64 channels per stream). Channel paths enforce the same `/api/v1/` and `/api/v1/join` rules; deleting a channel (idempotent `204` while the stream is open) or disconnecting the stream immediately closes the upstream socket(s).
4. **Everything else** returns `404`.

## Upstream pinned TLS, credential ordering, and `closed` / `unpaired` gates

Every upstream HTTP, SSE, or WebSocket request opens a fresh pinned TLS 1.2/1.3 socket that checks the exact remote authority, exact DNS/IP SAN, certificate validity window, non-CA leaf status, and SHA-256 DER leaf fingerprint, omits SNI for IP literals, negotiates HTTP/1.1 only (no ALPN HTTP/2), and refuses `3xx` redirects.

- **Single join path & per-origin serialization.** Only `add`, `attach`, and `reopen` send `POST /api/v1/join`. Operations for the same remote origin (`add`, `attach`, `reopen`, and `delete`) execute FIFO on a per-origin serial queue so overlapping requests cannot interleave cookie snapshots, joins, commits, or rollbacks. Different origins do not wait for one another, and `attach` and `reopen` never coalesce onto each other. When a user forgets a target, the shell marks it deleting and immediately cancels any in-flight `attach`/`reopen` socket for that target (without cancelling an in-flight `add` for that origin) so deletion completes promptly while preserving queue order.
- **Cookie generations.** Remote cookies are strictly host-only and port-scoped (`fleet_console_session_<port>`, `fleet_console_pairing_<port>`) with `HttpOnly; Secure; SameSite=Strict; Path=/`; `Domain`, foreign-port names, malformed attributes, and duplicates fail closed, and remote `Set-Cookie` headers are never forwarded to the local origin. Each origin maintains a monotonic cookie generation counter incremented when a successful join commits cookies or when a target is forgotten. Outgoing requests record their departure generation; response `Set-Cookie` updates and failed-add cookie rollbacks apply only if the generation still matches. A 2xx join whose cookies are dropped due to a generation mismatch fails as `unreachable` and never creates a cookieless record.
- **`closed` and `unpaired` enforcement.** If a relayed `401` carries a non-empty JSON `reason` (or a token-less join returns `401` with `reason` or `409`), the native gateway synchronously persists `closed = true` on that target and closes its active sockets and channels. While `closed` is set (including across app restarts), `/s/<id>/…`, channel opens, and `attach` are blocked locally until a successful `reopen` or re-pair `add`. A token-less join `401` without `reason` applies any pairing-cookie deletion `Set-Cookie` and marks the target `unpaired`.

## Document isolation, CSP, and shell bridge

The embedded document learns only what it needs to render the Console switcher and UI (preserving the 2026-11-28 boundary decision): each server's random per-install opaque `id`, display `label`, monogram `letters`, one of eight palette `tone` names (derived locally from an FNV-1a hash of the remote origin—neither the origin nor the hash leaves native), and coarse native `state` (`ready`, `unpaired`, `closed`). `ServerConnection.detail` is always `null`. The document never sees any remote origin, host, port, certificate fingerprint, pairing token, session/pairing cookie, or pairing device name/timestamp.

The entry document carries an enforcing Content Security Policy whose `connect-src` allows only the app gateway origin (`'self' https://<authority> wss://<authority>`), with `default-src 'self'`, `script-src 'self'`, `object-src 'none'`, and `frame-ancestors 'none'`. Direct JavaScript network access outside the pinned local gateway is blocked by design.

Communication between the document and the native shell uses a single strict bridge:

- **Document → Shell (`fleetAppearance`).** Accepted only from the active web view's main frame at the exact gateway origin with `v: 1` and exact key-set validation (unknown keys or malformed payloads are dropped silently):
  - `set` (`colorMode`, `fontScale`)
  - `chrome` (`top`, `bottom` surface tokens)
  - `edge` (`on: true | false`)
  - `colors` (`scheme`, `background`, `foreground`, and optional `bg`, `bgDeep`, `surface`, `scrim` hex tokens)
  - `store` (device key-value store: key 1–256 chars without control chars, 512 KiB/value, 4 MiB total; cap violations drop the write and log only the key name)
  - `open` (`http:`/`https:` external URLs; app origin and paired Console origins are refused)
  - `locale` (BCP 47 tag, 1–35 `[A-Za-z0-9-]` chars)
  - `ready` (one-shot document readiness signal; the shell reveals the web view on `ready` or a 2.5 s fallback timer)
- **Shell → Document.** Every injected script checks `window.top === window && location.origin === <gatewayOrigin>`, double-quotes JSON payloads as JS string literals, and freezes objects with `Object.freeze`:
  - Three document-start globals: `window.__fleetMobileAppearance`, `window.__fleetMobileStorage`, and `window.__fleetMobileServers` (capped at 65,536 bytes).
  - Events: `fleet-mobile-appearance`, `fleet-mobile-servers`, `fleet-mobile-call` (`{request}` only—never the scanned link), `fleet-mobile-lifecycle` (`resume` / `online`), and `fleet-mobile-link-result` (`{v:1, ok:true, id, seq}` or `{v:1, ok:false, reason, retryAfterSeconds?, seq}`, carrying no link/token/origin; up to 4 pre-`ready` results are buffered in completion order—evicting the oldest failure first on overflow—kept across reloads, flushed in `seq` order on `ready`, and cleared on view detach).
- **Back navigation.** The shell invokes `window.__fleetMobileBack()` with a 300 ms deadline; only a literal `true` consumes the press, otherwise the press passes through to the OS.

## Platform differences

| Area | Android | iOS |
|---|---|---|
| Loopback bind host | Persisted random `127.x.y.z` alias + port | `127.0.0.1` + persisted port (occupied-port probe & fallback) |
| Embedded asset location | APK `assets/console/` (staged by Gradle `stageEmbeddedConsoleAssets`) | App bundle `console/` (staged by `stage-ios-console-assets.mjs` via `withFleetIos.ts`) |
| Web storage & legacy migration | `WebView` + one-time `LegacyScreenMemoryMigrator` from legacy per-origin `localStorage` into `<filesDir>/fleet-mobile-device-storage.json` | `WKWebsiteDataStore.nonPersistent()` (no legacy `localStorage`); all screen storage in `Application Support/fleet-mobile-device-storage.json` |
| Target & cookie storage | `SharedPreferences` (`fleet-mobile-target`: `targets-v4`, migrated from `targets-v3` / `target-v2`) + `CookieManager` (per-origin cookies) | `UserDefaults` (`fleet-mobile-target`: `targets-v4`, migrated from `targets-v3`) + `fleet-mobile-cookies` (per-origin cookies) |
| Unreadable storage handling | Preserves unreadable legacy keys (`targets-v3`/`target-v2`); backs up unreadable `targets-v4` to `targets-v4.unreadable` before first overwrite | Same (`targets-v3` preserved unless all entries are readable; unreadable `targets-v4` backed up to `targets-v4.unreadable` before first overwrite) |
| OS `fleet://` intake | `FleetLinkActivity` isolates links from JS `Linking` + bounded `PendingLinkQueue` (cap 4) | `FleetLinkAppDelegateSubscriber` + `withFleetIos.ts` launch-option sanitization + bounded `PendingLinkQueue` (cap 4) |

## Proof boundary

Automated test suites verify the transport, storage, bridge, and packaging contracts on both platforms:

- **Android JVM / Robolectric tests** (`./gradlew :fleet-console-view:testDebugUnitTest`): access-link parsing, single-gateway routing and quotas, multiplexed SSE, cookie policy and generational ordering, target migration and unreadable-store preservation, device storage caps, `PendingLinkQueue`, and `fleet-mobile-link-result` buffering.
- **iOS SwiftPM tests** (`swift test --package-path runtime/fleet-mobile/modules/fleet-console-view`): `AppGateway`, `AppControlHandler`, `EventStreamMultiplexer` (including named `heartbeat` forwarding and comment-only `:keepalive`), `RemoteConnection` pinned TLS and cancellation, `GenerationalCookieStore`, `TargetStore`, `DeviceStorage`, `AppearanceBridge`, `ServersBridge`, `FleetLinkInbox`, and JavaScriptCore execution tests (`PageScriptTests`) for all injected scripts.
- **Vitest TypeScript suites** (`pnpm --dir runtime/fleet-mobile test`): shared web transport (`mobile-transport.ts`), multiplexed SSE client (`multiplexed-events.ts`), shell slots (`shell-slot.ts`), and Android/iOS build & preflight contracts.
- **Artifact verifiers** (`verify-android-debug.mjs`, `verify-android-release.mjs`, `verify-ios-release.mjs`): assert fixed package/bundle IDs, embedded `console/manifest.json` + `index.html`, absence of `.map` sourcemaps, cleartext refusal, permission/component contracts, and release-only signing identities.

Android emulator and iOS simulator runs additionally verify embedded real-screen first paint, local loopback TLS serving, cold/background/foreground `fleet://` deep-link intake, and `targets-v4` persistence. **Not yet proven on physical devices** (required before broad tester rollout): real iPhone/iPad and Android hardware validation across real LAN/VPN networks, camera QR scanning end-to-end, long-lived SSE/WSS reconnection across OS backgrounding and Wi-Fi/cellular handoffs, and in-place upgrade migration from a previously installed release build. Those remain device QA gates, never reasons to weaken the gateway or pinning boundaries.
