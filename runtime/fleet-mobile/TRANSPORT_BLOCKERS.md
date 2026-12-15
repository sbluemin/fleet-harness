# Fleet Mobile transport and security boundaries

The legacy React Native / Expo / WebView shell—including its in-app loopback HTTPS gateway (`AppGateway`), embedded `web:build` console bundle, JavaScript bridge, and `modules/fleet-console-view` packages—has been removed. `runtime/fleet-mobile/` is excluded from the pnpm workspace and now holds standalone SwiftUI (`native/ios/`) and Jetpack Compose (`native/android/`) development apps that communicate directly with paired Console instances over HTTPS API only.

## Preserved transport and credential constraints

The security boundaries established for Fleet Mobile remain mandatory for the standalone native clients:

- **Pinned HTTPS origin only:** Every request targets only the paired Console's exact HTTPS origin. Before transmitting, the client verifies TLS 1.2+, certificate validity window, non-CA leaf status, exact DNS/IP SAN match, and the leaf certificate's SHA-256 DER fingerprint. Certificate rotation requires a new pairing link. HTTP downgrade, cross-origin navigation, `3xx` redirects, and trust bypasses are forbidden.
- **Pairing and cookie handling:** Initial pairing uses `POST /api/v1/join` with `token` and `device`. Session cookies are bound to the exact origin and port and validated for `Secure`, `HttpOnly`, `SameSite=Strict`, and `Path=/`. One-time tokens and session cookies are not persisted to disk; reconnection uses only pairing credentials bound to origin, port, and certificate fingerprint.
- **OS-protected credential storage:** Pairing records stay in OS-protected app-private storage (iOS device-only Keychain accessible when unlocked; Android Keystore-backed AES-GCM ciphertext in backup-excluded storage). Unsigned iOS simulator runs without Keychain entitlement must fail closed rather than falling back to plain files.
- **No secret leakage:** Access links, QR payloads, one-time tokens, certificate fingerprints, request headers, and cookies must never be written to logs or crash/screen captures.
- **Local `closed` / `unpaired` / `forget` gates:** Closing a Console stops automatic reconnection locally; forgetting removes its local credentials without modifying server-side device registrations. Server-terminated sessions require manual reopen, and revoked device registrations require a new pairing link. Switching or re-pairing invalidates in-flight requests and clears prior state.
- **Access-level containment:** Monitoring sessions verify access via `GET /api/v1/contract` and read only `GET /api/v1/console-roster` without requesting objectives; read-only browsing must never start conversations or agents.
- **Isolation from legacy installs:** The standalone native apps use separate identifiers, do not register the `fleet://join` handler, and do not read legacy app storage. App ID and data-migration succession are separate decisions (see [`DISTRIBUTION.md`](DISTRIBUTION.md)).

## Remaining proof boundary

Unit tests and simulator/emulator runs under `native/` (see [`native/README.md`](native/README.md)) do not prove physical-device behavior. Before any future distribution lane is re-opened, the following remain required QA gates—never reasons to weaken TLS pinning or credential boundaries:

- Physical iPhone/iPad and Android hardware validation across real LAN/VPN networks
- Real-hardware iOS Keychain persistence across relaunch and device lock/unlock states
- End-to-end camera QR scanning and permission changes on physical devices
- Long-lived reconnection behavior across OS backgrounding and Wi-Fi/cellular handoffs
- App ID, signing, and upgrade/migration verification once succession is decided
