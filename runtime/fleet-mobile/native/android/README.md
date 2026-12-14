# Fleet Native Android (Stage 1)

Standalone Kotlin + Jetpack Compose Android client for Fleet Console.
No React Native, Expo, WebView, or `fleet-screen` dependencies.

## Toolchain

- Gradle: `9.3.1` (standalone installation, no checked-in wrapper binary)
- Android Gradle Plugin: `9.0.1`
- Kotlin / Compose Compiler: `2.2.10`
- Android SDK: `compileSdk = 36`, `minSdk = 26`, `targetSdk = 36`

## Local Debug Build & Unit Tests

```bash
export ANDROID_SDK_ROOT="$HOME/Library/Android/sdk"
export ANDROID_HOME="$ANDROID_SDK_ROOT"
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"

# Run inside runtime/fleet-mobile/native/android
gradle :app:testDebugUnitTest :app:assembleDebug
```

Debug APK output: `app/build/outputs/apk/debug/app-debug.apk`.
