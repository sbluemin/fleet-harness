# Fleet mobile tester builds

The iOS and Android clients both use `com.dotobokuri.fleet.mobile`. TestFlight and Firebase App Distribution are the tester channels. The embedded screen comes from this checkout's `@fleet-console/screen`. A Console web build is unnecessary on the phone.

## Before merging

1. Increment the marketing version and both build numbers in `app.json` together. Keep `MOBILE_VERSION` and `BUILD_NUMBER` in `.github/workflows/mobile-release.yml` aligned. The workspace package version follows the Console release separately.
2. Run `pnpm install --frozen-lockfile` from the root. From this package run `pnpm typecheck`, `pnpm test`, and `pnpm web:build`. Android needs SDK 36 and JDK 17 or newer. Set `ANDROID_SDK_ROOT`, then run `pnpm android:build:debug`. For iOS run `swift test --package-path modules/fleet-console-view`, `pnpm generate:ios`, and `pod install` under the generated ios directory. Build the Fleet workspace in Release configuration for the simulator. The manual Mobile iOS Verify workflow also checks the unsigned device archive.
3. Test a fresh single-use link from an isolated Console on each platform, then navigate and send a message. Avoid installing debug builds over a tester installation. Keep access links, QR codes and signing material out of logs and artifacts.

## Tester distribution

Use **Mobile Release** on canary with the complete merged SHA as `confirm_sha`. Run `target=verify` first. This checks app IDs, existing signing identities, previous build numbers, group configuration and service access without uploading. Resolve failures before proceeding. With tester distribution authorized, run `target=both` for the same revision. A changed canary tip fails the SHA check. The individual platform targets are for an authorized retry after partial delivery. Check both providers before retrying an interrupted upload.

The workflow reads existing GitHub secrets and the two enable flags `FLEET_MOBILE_DISTRIBUTION` and `FLEET_MOBILE_IOS_DISTRIBUTION`. It never creates groups or submits a store release. Android validates the signed APK, uploads it, waits for the testing link and distributes to the existing Firebase group aliases. iOS archives the Expo workspace unsigned, exports with the existing profile, checks the signed IPA and uploads to TestFlight. The final job waits for processing, verifies every configured internal group's membership and checks for `IN_BETA_TESTING`. Save the run link and both results.
