# Fleet Mobile tester distribution

Release builds of the standalone SwiftUI and Compose clients succeed the previous shell as `com.dotobokuri.fleet.mobile`. The first native release is 0.32.0 (46), following 0.31.0 (45). Debug builds keep separate development IDs. See [local unsigned and debug builds](native/README.md). There is no automatic mobile release from Stable Release, Expo build, store submission or public beta review.

## Install and reconnect

- iOS: sign in with the existing tester account, open [TestFlight](https://testflight.apple.com/) and install or update Fleet.
- Android: open [Firebase App Distribution](https://appdistribution.firebase.google.com/testerapps) with the invited Google account and install the new APK from the release notification or tester dashboard.
- The native client does not read the old shell's saved connections. Generate a **new one-time mobile access link** in your Console. Paste it inside the app or use the app's QR scanner; tapping a `fleet://join` link does not launch the client. Do not share the link or QR code. If an in-place update fails, stop and check signing continuity rather than uninstalling or changing keys.

## Manual CI only

Use [Mobile Release](../../.github/workflows/mobile-release.yml) with `workflow_dispatch`. `verify` (default) checks both channels without signing an app or uploading. It checks the Apple distribution certificate, profile, team, app and internal groups, the Firebase package, permissions and groups, and the signing certificate of the latest verified Firebase APK against the existing keystore. It reads the highest build on each channel. No service response bodies, signing fingerprints or download URLs should be printed.

For an authorized tester release, update the native version settings and workflow version together. Select `canary`, enter the **full reviewed merge SHA** as `confirm_sha`, and choose `both`, `ios` or `android`. The selected build must exceed that channel's maximum. `FLEET_MOBILE_DISTRIBUTION=true` enables Android and `FLEET_MOBILE_IOS_DISTRIBUTION=true` enables iOS. Missing credentials or a failed check block delivery. Existing repository secrets are mapped only in the workflow. Do not register apps, rotate keys, or create a new profile to work around a failure.

- Android: CI assembles a signed Release APK and verifies the final package, version, non-debuggable manifest and single release signer before distribution to the configured Firebase group aliases.
- iOS: CI archives without signing, then manually signs during export. It checks the IPA, provisioning profile, certificate and entitlements before uploading. A separate job waits for processing, checks internal group membership and confirms beta availability. Upload acceptance alone is not success.
- If one lane fails, inspect the last completed step and check the service before retrying. Retry the full lane only if it has not uploaded. If the build is already present, do not blindly re-upload or bump the version; reconcile processing and group assignment first. If `ios` uploaded successfully and only `testflight` failed, check processing status and rerun only `testflight` (as in [run 49805197705](https://github.com/sbluemin/fleet-harness/actions/runs/49805197705)).

## Signing and privacy

Keep signing material (`*.keystore`, `*.jks`, `*.p12`, `*.mobileprovision`, `AuthKey_*.p8`, passwords and service credentials) out of the repository and `~/.fleet`. Only ephemeral runner storage and a temporary keychain may hold it; delete it after use. Never log, capture or attach secrets. Never substitute development identifiers, debug keys, development identities or debuggable (`get-task-allow` / `debuggable`) builds. Preserve Android signing-key and Apple team/profile continuity. See the [privacy policy](PRIVACY.md).
