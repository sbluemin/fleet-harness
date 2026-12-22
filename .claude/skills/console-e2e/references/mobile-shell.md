# Fleet Mobile reproduction

A narrow browser still ran the desktop layout. Test the SwiftUI or Compose app on a fresh simulator or emulator. The apps build independently of the Console web bundle. Run the examples from the target checkout root and stop on failure.

**Mobile Native Verify** (`.github/workflows/mobile-ios-verify.yml`) runs both apps’ checks on PRs that change files under `runtime/fleet-mobile/native/ios/` or `runtime/fleet-mobile/native/android/`. It also supports `workflow_dispatch` but does not run on a `canary` push. Check the run for the exact commit or report the native checks you ran locally.

## Compare the same state

For the routing pool, follow `modelQuotaStatus` in `runtime/fleet-screen/features/commodore/client/commodore-routing-pool.tsx` and `commodore.pool.stateResting` in the adjacent `i18n/index.ts`. Android once counted a resting model as available. Try two models on one visible provider with status `ok` and a single measured, non-aggregate `critical` window scoped to one model. Only the model whose roster `quotaScopes` includes that scope should say **Resting** (쉬는 중). Compare `SettingsQuotaRules.isModelResting` in both apps and the labels `modelsPoolStateResting` (iOS) and `routingPoolResting` (Android).

The iOS keyboard hid **Cancel** and **Save** below the Commodore description editor. Type Korean and try the buttons in their new position above the editor without dismissing the keyboard. On a long Admiral approval, the request body can crowd out the actions. Try scrolling it with the keyboard up. If space is tight, iOS offers **Review & approve** to open the full sheet.

At 375 pt wide on iOS with full access, Home’s five controls fit after Flow became an icon, though a long Console name could still truncate. At 360 dp wide on Android, tapping **Save** on an annotated image opened the profile underneath until the editor moved into the window overlay.

On the Admiral plan screen, rotate from 320 dp wide to 320 dp high on Android. A height cutoff alone missed compact landscape on iOS (`verticalSizeClass`). In short landscape on both apps, the pinned **Launch** button would cover the roster. With the keyboard closed, scroll past the fleet to find **Launch** at the end.

## Pair the right device

Start an [isolated fake-backed Console](setup.md#isolate-the-console) with synthetic data. Use its absolute `R` and `S` paths. Both platforms can reach the same LAN listener. Set `BIND` to the host's reachable LAN IP (check the default route, not necessarily `en0`). Android's `10.0.2.2` aliases host loopback, not this listener.

Parallel edits to sidebar sections changed the other app’s starting state, and stopping the shared Console cut its run short. For independent edits or restarts, give each platform its own `R`, seeded from the same profile, and its own listener. For a shared read-only comparison, keep the server up until both finish.

Neither app registers an external URL handler. Launch the app normally and use a fresh, single-use link per pairing attempt:

- For manual entry, run [issue-access-link](../scripts/issue-access-link.mjs) with `BIND="$BIND" node "$S/issue-access-link.mjs" "$R" full`. Enter the whole `fleet://join?code=…` from `$R/link.txt` in the app's secure field and tap **Add console**.
- Alternatively, scan the isolated Console's pairing QR with the in-app scanner. If there's no camera, use the secure field.

Keep links, QR codes, tokens, fingerprints and cookies out of logs and captures.

Launch success isn't a join. Check the expected roster in the app and a non-null `devices[].sessionHandle` for that device on the [owner](remote-access-testing.md#pairing-versus-session). A device row can outlive its session. Compare a cold launch with a warm return; for a wrong counter, trace initialization, resume and retry separately. Test saved pairing by reopening without issuing another link.

## Android

Use JDK 17, Gradle 9.3.1, SDK platform 36 and build-tools 36.0.0. If set, `ANDROID_SDK_ROOT` should match `ANDROID_HOME`. On Mac `sysctl -n kern.hv_support` returning 0 explains missing acceleration; a failed query isn't a 0. `emulator -accel-check` tests the installed emulator.

SDK 36's `android.jar` exposes `List.removeFirst()`, so Kotlin can select that method over its extension. Local unit tests run on the host JVM: JDK 25 supplies the method, masking a `NoSuchMethodError` on CI's JDK 17. In `runtime/fleet-mobile/native/android`, run `gradle --no-daemon --info :app:testDebugUnitTest --rerun` and check the Java path in the `Gradle Test Executor` command.

Create a distinct AVD with an installed API 26+ image (`avdmanager create avd -n "$AVD" -k "$IMAGE" -d pixel_7`). Choose a free even port and set `SERIAL=emulator-$PORT`. `emulator -avd "$AVD" -port "$PORT" -no-window -no-audio -no-snapshot-save` avoids stealing focus during automation. `adb wait-for-device` hung after an unknown AVD exited; bound the wait and check emulator process exit and `adb -s "$SERIAL" shell getprop sys.boot_completed` for 1.

```bash
(cd runtime/fleet-mobile/native/android && gradle --no-daemon :app:testDebugUnitTest :app:assembleDebug)
adb -s "$SERIAL" install -r runtime/fleet-mobile/native/android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$SERIAL" shell am start -W -n com.dotobokuri.fleet.nativeapp/.MainActivity
```

`Status: ok` only confirms dispatch. Inspect `adb -s "$SERIAL" exec-out screencap -p` after pairing. For a cold start use `adb -s "$SERIAL" shell am force-stop com.dotobokuri.fleet.nativeapp` before launching. End with `adb -s "$SERIAL" emu kill` and `avdmanager delete avd -n "$AVD"`; leave the shared adb server and unrelated devices running.

## iOS simulator

Use `xcrun simctl create` with a compatible installed iOS 17+ runtime and device type, then `boot` and `bootstatus` on the resulting UDID. CI checks for SDKs 27 or newer. Use fresh derived data and install the simulator product from that build, not a device archive.

For [pairing](#pair-the-right-device), replace `CODE_SIGNING_ALLOWED=NO` below with `CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-` on the first simulator build. The project disables signing by default. An unsigned build can launch but refuse pairing if Keychain access is unavailable. A substitute store doesn't verify persistence. Check the ad hoc signature with `codesign -dv "$APP"` after building.

```bash
(cd runtime/fleet-mobile/native/ios && xcodebuild -project FleetNative.xcodeproj -scheme FleetNative \
  -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$R/ios-build" CODE_SIGNING_ALLOWED=NO build)
APP="$R/ios-build/Build/Products/Release-iphonesimulator/FleetNative.app"
ID=$(plutil -extract CFBundleIdentifier raw "$APP/Info.plist")
xcrun simctl install "$UDID" "$APP"
xcrun simctl launch "$UDID" "$ID"
```

Release uses `com.dotobokuri.fleet.mobile`. For Debug change both the configuration and product directory to Debug and read the ID again (`com.dotobokuri.fleet.mobile.native`).

On iOS 26.5 after install, `simctl terminate` exited 3 (`found nothing to terminate`); the app was already stopped. `XCUIApplication.activate()` can preserve the prior screen. For localization, shell `LANG` didn't change SpringBoard: set `AppleLanguages` and `AppleLocale` in the test simulator's global defaults and reboot it. Clean up with `simctl shutdown` and `delete` on that UDID only.

## Conversation vs empty home

Check the selected Console and access grade before diagnosing empty content. Monitoring shows a limited roster, not full-control Objectives. A Commodore can exist without a Theater. Use the [ledger seed](seed.md) for restored group history, not a live turn (the retired `POST /api/v1/agent/sessions` collection returned 405). Check the selected group or individual and the localized native composer separately from missing transcript content.

Start at Home, use the actual drawer or tabs, open an active Objective and check the selected owner on Back. Compare single-pane and split layouts on the device. [Stop the server](setup.md#run-lifetime-and-reclamation) when finished.
