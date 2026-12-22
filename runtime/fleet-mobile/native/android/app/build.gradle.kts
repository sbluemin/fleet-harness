import java.io.File
import java.security.KeyStore
import java.security.cert.X509Certificate

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.plugin.compose")
}

// Debug keeps the development ID; release inherits the distributed app (last build 45).
// Release signing inputs come only from CI env vars (never the repo or ~/.fleet).
fun fleetEnv(name: String): String? = System.getenv(name)?.takeIf { it.isNotBlank() }
val fleetKeystorePath = fleetEnv("FLEET_ANDROID_KEYSTORE")
val fleetKeystorePassword = fleetEnv("FLEET_ANDROID_KEYSTORE_PASSWORD")
val fleetKeyAlias = fleetEnv("FLEET_ANDROID_KEY_ALIAS")
val fleetKeyPassword = fleetEnv("FLEET_ANDROID_KEY_PASSWORD")

android {
  namespace = "com.dotobokuri.fleet.nativeapp"
  compileSdk = 36
  sourceSets["test"].resources.srcDir("../../../../../tests/fixtures/openui")
  sourceSets["test"].resources.srcDir("../../../../fleet-protocol/foundation/presence/vectors")

  defaultConfig {
    applicationId = "com.dotobokuri.fleet.nativeapp"
    minSdk = 26
    targetSdk = 36
    versionCode = 1
    versionName = "0.1.0-local"
  }

  signingConfigs {
    // Absent inputs leave release unsigned; verifyFleetReleaseSigning then blocks it.
    if (fleetKeystorePath != null && fleetKeystorePassword != null &&
      fleetKeyAlias != null && fleetKeyPassword != null
    ) {
      create("fleetRelease") {
        storeFile = File(fleetKeystorePath)
        storePassword = fleetKeystorePassword
        keyAlias = fleetKeyAlias
        keyPassword = fleetKeyPassword
      }
    }
  }

  buildTypes {
    debug {
      isDebuggable = true
    }
    release {
      isDebuggable = false
      isJniDebuggable = false
      // Never falls back to the debug signing config.
      signingConfig = signingConfigs.findByName("fleetRelease")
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
    unitTests.all {
      // Desktop JVM HttpURLConnection strips Origin unless enabled; Android allows Origin natively.
      it.systemProperty("sun.net.http.allowRestrictedHeaders", "true")
    }
  }

  packaging {
    resources {
      excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
  }
}

androidComponents {
  onVariants(selector().withBuildType("release")) { variant ->
    variant.applicationId.set("com.dotobokuri.fleet.mobile")
    variant.outputs.forEach {
      it.versionCode.set(59)
      it.versionName.set("0.45.0")
    }
  }
}

// Fail-closed release gate. Captures plain values only (configuration-cache safe) and
// reports input names, never their values.
val verifyFleetReleaseSigning = tasks.register("verifyFleetReleaseSigning") {
  val ci = System.getenv("GITHUB_ACTIONS") == "true"
  val release = android.buildTypes.getByName("release")
  val debuggable = release.isDebuggable || release.isJniDebuggable
  val signed = release.signingConfig != null
  val keystorePath = fleetKeystorePath
  val storePassword = fleetKeystorePassword
  val alias = fleetKeyAlias
  doLast {
    val problems = mutableListOf<String>()
    if (!ci) problems += "release builds run only in CI (GITHUB_ACTIONS=true)"
    if (debuggable) problems += "release build type is debuggable"
    if (!signed || keystorePath == null || storePassword == null || alias == null) {
      problems += "missing FLEET_ANDROID_KEYSTORE / _KEYSTORE_PASSWORD / _KEY_ALIAS / _KEY_PASSWORD"
    } else {
      val keystore = File(keystorePath)
      if (!keystore.isAbsolute || !keystore.isFile) {
        problems += "FLEET_ANDROID_KEYSTORE is not an absolute path to a file"
      } else if (keystore.name == "debug.keystore" || alias.equals("androiddebugkey", true)) {
        problems += "release key is the Android debug key"
      } else {
        val cert = try {
          KeyStore.getInstance(keystore, storePassword.toCharArray())
            .takeIf { it.isKeyEntry(alias) }?.getCertificate(alias) as? X509Certificate
        } catch (e: Exception) {
          throw GradleException("Fleet release blocked: keystore unreadable (${e.javaClass.simpleName})")
        }
        when {
          cert == null -> problems += "FLEET_ANDROID_KEY_ALIAS has no private key entry"
          cert.subjectX500Principal.name.contains("CN=Android Debug", true) ->
            problems += "release key is an Android debug certificate"
        }
      }
    }
    if (problems.isNotEmpty()) throw GradleException("Fleet release blocked: " + problems.joinToString("; "))
  }
}

tasks.configureEach {
  if (name == "preReleaseBuild" || name == "validateSigningRelease") dependsOn(verifyFleetReleaseSigning)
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
