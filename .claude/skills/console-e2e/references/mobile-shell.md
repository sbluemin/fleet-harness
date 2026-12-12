# Fleet Mobile reproduction

A narrow browser still ran the desktop layout. Use a fresh emulator or simulator for native navigation and link delivery. For a counter that looks wrong, trace init, resume and retry separately: several callers can change the same value.

## Pair the right device

`node runtime/fleet-mobile/scripts/mobile-preflight.mjs --platform android` (or `ios`) reports toolchain and device conflicts; exit 20 points to the `FAIL` lines. Start an [isolated fake-backed Console](setup.md#isolate-the-console). Use [issue-access-link](../scripts/issue-access-link.mjs) with `BIND` set to the default-route interface's LAN IP, not necessarily `en0`. `10.0.2.2` aliases host loopback, not this listener. Issue a fresh `fleet://join?code=…` for each attempt. Keep the credential out of logs. Both platforms can use the same address.

## Android

On Mac `sysctl -n kern.hv_support` returning 0 explains missing acceleration; a failed query isn't a 0. `emulator -accel-check` tests the installed emulator. Match `ANDROID_SDK_ROOT` and `ANDROID_HOME`, use the JDK and system image from preflight, and create a distinct AVD (`avdmanager create avd -n "$AVD" -k "$IMAGE" -d pixel_7`). Choose a free even port and `SERIAL=emulator-<port>`.

`emulator -avd "$AVD" -port "$PORT" -no-window -no-audio -no-snapshot-save` avoids stealing focus. `adb wait-for-device` hung after an unknown AVD exited; instead bound the wait and check emulator process exit and `adb -s "$SERIAL" shell getprop sys.boot_completed` for 1.

```bash
pnpm --dir runtime/fleet-mobile android:build:debug
adb -s "$SERIAL" install -r runtime/fleet-mobile/dist/fleet-mobile-debug.apk
adb -s "$SERIAL" shell am force-stop com.dotobokuri.fleet.mobile
adb -s "$SERIAL" shell "am start -W -a android.intent.action.VIEW -d '$(<"$R/link.txt")' com.dotobokuri.fleet.mobile"
```

`Status: ok` means dispatch, not join. Compare warm start without force-stop, inspect `exec-out screencap -p` on that serial and the owner's device list. End with `adb -s "$SERIAL" emu kill` and `avdmanager delete avd -n "$AVD"`; leave the shared adb server and unrelated devices running.

## iOS simulator

Use `xcrun simctl create` with an installed runtime and device type, then `boot` and `bootstatus` on the resulting UDID. Shell `LANG` doesn't change SpringBoard: set `AppleLanguages` to `-array en` and `AppleLocale` to `-string en_US` via `xcrun simctl spawn "$UDID" defaults write "Apple Global Domain" …`, then reboot that simulator. The [Open button helper](../scripts/accept-ios-open.mjs) looks for English **Open**.

Check `pod --version`. Use `pnpm --dir runtime/fleet-mobile exec expo prebuild --platform ios --clean --no-install --non-interactive` in a disposable checkout. In its `ios` folder set `LANG` and `LC_ALL` to `en_US.UTF-8` for **both** `pod install` and `xcodebuild`. Take the workspace and matching scheme from `*.xcworkspace`. Use fresh derived data per JS change: a leftover `main.jsbundle` or Pods input can mask a stale build even after `BUILD SUCCEEDED` (reported pitfall, not independently reproduced).

```bash
xcodebuild -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration Release -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$R/ios-build" CODE_SIGNING_ALLOWED=NO build
xcrun simctl install "$UDID" "$APP"
xcrun simctl terminate "$UDID" com.dotobokuri.fleet.mobile
xcrun simctl openurl "$UDID" "$(<"$R/link.txt")"
node "$S/accept-ios-open.mjs" "$UDID" "$SCRATCH"
```

Use the `.app` with an embedded `main.jsbundle` in `Build/Products/Release-iphonesimulator`. On iOS 26.5 after install, terminate exited 3 (`found nothing to terminate`); the app was already stopped. `openurl` returned 0 but only raised the alert. Tapping Open produced one device with a session handle on the owner. Clean up with `simctl shutdown` and `delete` on that UDID only.

## Conversation vs empty home

No Theater means `MobileEmptyHome`. Use the [ledger seed](seed.md) for a live group root with children; the retired collection `POST /api/v1/agent/sessions` gives 405. Member turns fold automatically. The field is `Group conversation message`, not the 1:1 `Message`; a missing transcript notice is different from a missing composer. `XCUIApplication.activate()` preserves the prior screen. Start at Commodore home, follow the actual drawer or bottom navigation, and check the selected owner on Back. A running Objective's header pill opens board and members; an inactive one can open its profile. [Stop the server](setup.md#run-lifetime-and-reclamation) when finished.
