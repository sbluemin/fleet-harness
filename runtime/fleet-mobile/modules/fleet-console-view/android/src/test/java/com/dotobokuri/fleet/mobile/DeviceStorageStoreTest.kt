package com.dotobokuri.fleet.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.nio.file.Files

@RunWith(RobolectricTestRunner::class)
class DeviceStorageStoreTest {
  private fun tempFile(): File {
    val dir = Files.createTempDirectory("fleet-device-storage-test").toFile()
    dir.deleteOnExit()
    return File(dir, DeviceStorageStore.FILE_NAME)
  }

  @Test
  fun persistsAtomicallyInSingleFileAndReloadsAcrossInstances() {
    val file = tempFile()
    val store = DeviceStorageStore(file)
    assertTrue(store.set("fleet-console.theme-hint", "dark"))
    assertTrue(store.set("c:srv-1:fleet-console.sidebar", "collapsed"))
    assertTrue(file.exists())
    assertEquals(DeviceStorageStore.FILE_NAME, file.name)
    assertFalse(File(file.parentFile, "${file.name}.tmp").exists())

    // Reload in fresh instance
    val reloaded = DeviceStorageStore(file)
    assertEquals("dark", reloaded.get("fleet-console.theme-hint"))
    assertEquals("collapsed", reloaded.get("c:srv-1:fleet-console.sidebar"))

    // Delete single key
    assertTrue(reloaded.set("fleet-console.theme-hint", null))
    assertNull(DeviceStorageStore(file).get("fleet-console.theme-hint"))
    assertEquals("collapsed", DeviceStorageStore(file).get("c:srv-1:fleet-console.sidebar"))
  }

  @Test
  fun enforcesKeyValidationValueCapTotalCapAndPrefixRemoval() {
    val file = tempFile()
    val store = DeviceStorageStore(file)

    // Key validation: empty, >256, control chars rejected
    assertFalse(store.set("", "v"))
    assertFalse(store.set("k".repeat(257), "v"))
    assertFalse(store.set("bad\nkey", "v"))
    assertFalse(store.set("bad\u0000key", "v"))
    assertTrue(store.set("k".repeat(256), "ok"))

    // 512 KiB per-value cap (exact boundary accepted, +1 rejected)
    val maxVal = "a".repeat(DeviceStorageStore.MAX_VALUE_BYTES)
    assertTrue(store.set("k.max", maxVal))
    assertFalse(store.set("k.over", maxVal + "b"))
    assertNull(store.get("k.over"))

    // 4 MiB total cap across entries
    val file2 = tempFile()
    val capStore = DeviceStorageStore(file2)
    val chunk = "x".repeat(500 * 1024)
    var accepted = 0
    for (i in 0 until 12) {
      if (capStore.set("c:s1:k$i", chunk)) accepted++
    }
    assertEquals(8, accepted) // 8 * 500 KiB = 4,000 KiB <= 4,096 KiB; 9th would exceed 4 MiB
    assertTrue(capStore.totalBytes() <= DeviceStorageStore.MAX_TOTAL_BYTES)

    // Prefix purge removes only that server's keys
    assertTrue(capStore.set("fleet-console.global", "keep"))
    assertTrue(capStore.set("c:s2:fleet-console.panel", "keep2"))
    val removed = capStore.removeByPrefix("c:s1:")
    assertEquals(8, removed)
    assertEquals("keep", DeviceStorageStore(file2).get("fleet-console.global"))
    assertEquals("keep2", DeviceStorageStore(file2).get("c:s2:fleet-console.panel"))
    assertNull(DeviceStorageStore(file2).get("c:s1:k0"))
  }

  @Test
  fun migratesLegacyScreenMemoryWithPrefixFilterAndPreferredUnprefixedCopy() {
    val file = tempFile()
    val store = DeviceStorageStore(file)
    // Pre-existing unprefixed key must NOT be overwritten by legacy copy.
    assertTrue(store.set("fleet-console.theme-hint", "existing"))

    val extracted = mapOf(
      "fleet-console.theme-hint" to "old-theme",
      "fleet-console.sidebar" to "open",
      "fleet.layout" to "compact",
      "fleet-plugin.demo" to "1",
      "unrelated.key" to "skip-me",
    )
    LegacyScreenMemoryMigrator.applyExtracted(targetId = "id-active", isPreferred = true, extracted = extracted, storage = store)
    LegacyScreenMemoryMigrator.applyExtracted(
      targetId = "id-other",
      isPreferred = false,
      extracted = mapOf("fleet-console.sidebar" to "closed", "other" to "no"),
      storage = store,
    )

    assertEquals("old-theme", store.get("c:id-active:fleet-console.theme-hint"))
    assertEquals("open", store.get("c:id-active:fleet-console.sidebar"))
    assertEquals("compact", store.get("c:id-active:fleet.layout"))
    assertEquals("1", store.get("c:id-active:fleet-plugin.demo"))
    assertNull(store.get("c:id-active:unrelated.key"))

    // Preferred target copies unprefixed ONLY when absent
    assertEquals("existing", store.get("fleet-console.theme-hint"))
    assertEquals("open", store.get("fleet-console.sidebar"))
    assertEquals("compact", store.get("fleet.layout"))
    assertEquals("1", store.get("fleet-plugin.demo"))

    // Non-preferred target writes only c:<id>: prefix
    assertEquals("closed", store.get("c:id-other:fleet-console.sidebar"))
    assertNull(store.get("c:id-other:other"))
  }

  @Test
  fun serversBridgeExposesOnlyOpaqueFieldsAndEightToneNamesWithoutLeaks() {
    val t1 = PersistedTarget(
      origin = "https://secret-host.internal:7443",
      hostname = "secret-host.internal",
      port = 7443,
      label = "Alpha",
      fingerprint = "a1b2c3d4".repeat(8),
      id = "id-alpha",
      closed = false,
    )
    val t2 = PersistedTarget(
      origin = "https://192.168.1.55:8443",
      hostname = "192.168.1.55",
      port = 8443,
      label = "Beta",
      fingerprint = "f0e1d2c3".repeat(8),
      id = "id-beta",
      closed = true,
    )
    val t3 = PersistedTarget(
      origin = "https://third.example:9443",
      hostname = "third.example",
      port = 9443,
      label = "Gamma",
      fingerprint = "12345678".repeat(8),
      id = "id-gamma",
      closed = false,
    )

    val jsonText = ServersBridge.serialize(
      targets = listOf(t1, t2, t3),
      preferredId = "id-alpha",
      hasPairingCookie = { it.id == "id-alpha" },
    )

    // Security invariant: no origin, host, port, fingerprint, or hash numbers leak to document.
    assertFalse(jsonText.contains("secret-host"))
    assertFalse(jsonText.contains("7443"))
    assertFalse(jsonText.contains("192.168.1.55"))
    assertFalse(jsonText.contains("a1b2c3d4"))
    assertFalse(jsonText.contains("f0e1d2c3"))

    val root = JSONObject(jsonText)
    assertEquals(1, root.getInt("v"))
    assertEquals("id-alpha", root.getString("preferred"))
    val servers = root.getJSONArray("servers")
    assertEquals(3, servers.length())

    val allowedTones = setOf("crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose")
    val expectedKeys = setOf("id", "label", "letters", "tone", "state")
    for (i in 0 until servers.length()) {
      val s = servers.getJSONObject(i)
      assertEquals(expectedKeys, s.keys().asSequence().toSet())
      assertTrue(s.getString("tone") in allowedTones)
    }
    assertEquals("ready", servers.getJSONObject(0).getString("state"))
    assertEquals("closed", servers.getJSONObject(1).getString("state"))
    assertEquals("unpaired", servers.getJSONObject(2).getString("state"))
    assertEquals("A", servers.getJSONObject(0).getString("letters"))

    // Tone matches ConsolePresentation.of(t1).tone (upgrade continuity) and stays fixed on rename.
    assertEquals(ConsolePresentation.of(t1)?.tone, servers.getJSONObject(0).getString("tone"))
    val renamed = t1.copy(label = "Renamed")
    assertEquals(ServersBridge.toneFor(t1.origin), ServersBridge.toneFor(renamed.origin))
    assertEquals("R", ServersBridge.lettersFor(renamed.label))

    // callReadyScript carries only request id.
    val callScript = ServersBridge.callReadyScript("https://127.10.20.30:40000", "req-42")
    assertTrue(callScript.contains("fleet-mobile-call"))
    assertTrue(callScript.contains("req-42"))
    assertFalse(callScript.contains("fleet://"))

    // lifecycleScript emits only "resume" or "online" scoped to app origin.
    val resumeScript = ServersBridge.lifecycleScript("https://127.10.20.30:40000", "resume")
    assertTrue(resumeScript.contains("fleet-mobile-lifecycle"))
    assertTrue(resumeScript.contains("resume"))
    val onlineScript = ServersBridge.lifecycleScript("https://127.10.20.30:40000", "online")
    assertTrue(onlineScript.contains("fleet-mobile-lifecycle"))
    assertTrue(onlineScript.contains("online"))
    var rejected = false
    try {
      ServersBridge.lifecycleScript("https://127.10.20.30:40000", "other")
    } catch (_: IllegalArgumentException) {
      rejected = true
    }
    assertTrue(rejected)
  }
}
