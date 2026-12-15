# Fleet Mobile distribution status

**Mobile distribution and release signing are currently closed.**

The legacy React Native / Expo / WebView shell (`app.json`, `package.json`, `scripts/`, `web/`, and the embedded `dist/console/` bundle) has been removed. `runtime/fleet-mobile/` is excluded from the pnpm workspace and now contains only the standalone SwiftUI (`native/ios/`) and Jetpack Compose (`native/android/`) development projects. See [`native/README.md`](native/README.md) for local simulator and emulator build steps.

## Closed paths and deferred decisions

- **No active release or signing lane:** Automated and manual distribution to Firebase App Distribution (Android) and TestFlight (iOS) is closed. Do not invoke removed Expo/Node build or release scripts, and do not publish the standalone `native/` development apps through release channels.
- **App identifiers and succession are separate decisions:** Whether future native releases succeed the previously distributed identifier (`com.dotobokuri.fleet.mobile`), adopt new identifiers, or migrate existing installs and credentials is intentionally left to a separate decision outside this repository state.

## Preserved signing and privacy constraints

The following constraints remain in force whenever distribution is re-opened in a dedicated change, and for any credentials still held for previously distributed builds:

- **Signing material stays out of the repo and out of `~/.fleet`:** Never commit `*.keystore`, `*.jks`, `*.p12`, `*.mobileprovision`, `AuthKey_*.p8`, or signing passwords to the repository, and never store them under `~/.fleet` (which is Fleet's runtime data directory and may be wiped or isolated by tooling).
- **Opt-in, fail-closed release signing:** Release builds must never fall back to a debug keystore, development identity, or debuggable (`get-task-allow` / `debuggable`) configuration.
- **Key rotation breaks in-place upgrades:** A build signed with a different Android keystore or Apple team/distribution certificate cannot upgrade an existing install in place; testers must uninstall first.
- **Privacy policy:** [`PRIVACY.md`](PRIVACY.md) remains the published privacy policy for previously distributed builds and the standalone native clients.
