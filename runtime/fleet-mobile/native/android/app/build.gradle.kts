plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.plugin.compose")
}

android {
  namespace = "com.dotobokuri.fleet.nativeapp"
  compileSdk = 36

  defaultConfig {
    applicationId = "com.dotobokuri.fleet.nativeapp"
    minSdk = 26
    targetSdk = 36
    versionCode = 1
    versionName = "0.1.0-local"
  }

  buildTypes {
    debug {
      isDebuggable = true
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures {
    compose = true
  }

  testOptions {
    unitTests.isReturnDefaultValues = true
  }

  packaging {
    resources {
      excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
  }
}

dependencies {
  val composeBom = platform("androidx.compose:compose-bom:2025.05.01")
  implementation(composeBom)

  implementation("androidx.core:core-ktx:1.16.0")
  implementation("androidx.activity:activity-compose:1.10.1")
  val cameraX = "1.4.2"
  implementation("androidx.camera:camera-camera2:$cameraX")
  implementation("androidx.camera:camera-lifecycle:$cameraX")
  implementation("androidx.camera:camera-view:$cameraX")
  implementation("com.google.zxing:core:3.5.3")
  // The pinned event WebSocket needs OkHttp; 5.5.x requires compileSdk 37.
  implementation("com.squareup.okhttp3:okhttp:5.4.0")
  implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.0")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.0")
  implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.0")
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.ui:ui-graphics")
  implementation("androidx.compose.ui:ui-tooling-preview")
  implementation("androidx.compose.material3:material3")
  implementation("androidx.compose.material:material-icons-extended")

  debugImplementation("androidx.compose.ui:ui-tooling")

  testImplementation("junit:junit:4.13.2")
  testImplementation("org.json:json:20240303")
}
