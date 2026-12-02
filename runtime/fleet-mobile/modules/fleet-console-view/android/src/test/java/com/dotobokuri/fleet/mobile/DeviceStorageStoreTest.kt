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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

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

    // Tone stays deterministic per origin (FNV-1a upgrade continuity) and unchanged on rename.
    assertEquals(ServersBridge.toneFor(t1.origin), servers.getJSONObject(0).getString("tone"))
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

  @Test
  fun coalescesRepeatedStorageWritesIntoAtMostOneInstallAndReloadSeesLastValue() {
    val origin = "https://127.20.30.40:44443"
    val store = DeviceStorageStore(tempFile())

    data class ScheduledTask(val delayMs: Long, val task: Runnable, var cancelled: Boolean = false)
    val scheduled = mutableListOf<ScheduledTask>()
    val installedScripts = mutableListOf<String>()

    val sync = StorageStartScriptSync(
      store = store,
      schedule = { delayMs, task ->
        val entry = ScheduledTask(delayMs, task)
        scheduled.add(entry)
        val cancel: () -> Unit = { entry.cancelled = true }
        cancel
      },
      onScriptReady = { readyOrigin, script ->
        assertEquals(origin, readyOrigin)
        installedScripts.add(script)
      },
    )

    fun extractValues(script: String): JSONObject {
      val marker = "JSON.parse("
      val start = script.indexOf(marker) + marker.length
      val end = script.indexOf("); Object.freeze", start)
      assertTrue("storage script should contain JSON.parse literal", start > marker.length && end > start)
      val unwrapped = JSONObject("""{"s":${script.substring(start, end)}}""").getString("s")
      return JSONObject(unwrapped).getJSONObject("values")
    }

    // Initial boot warm-up sees empty store.
    val initialScript = sync.scriptForReload(origin)
    assertEquals(0, extractValues(initialScript).length())

    // Burst 1: N = 25 consecutive writes -> 0 immediate installs, coalesced >= 250ms into exactly 1 install with final value.
    for (i in 0 until 25) {
      assertTrue(store.set("c:srv-1:draft", "draft-$i"))
      sync.markDirty(origin)
    }
    assertEquals(0, installedScripts.size)
    assertTrue(scheduled.all { it.delayMs >= StorageStartScriptSync.MIN_COALESCE_MS })
    assertEquals(24, scheduled.count { it.cancelled })
    assertEquals(1, scheduled.count { !it.cancelled })

    // Run every scheduled runnable (simulating timer expiry; cancelled ones must not fire).
    scheduled.filter { !it.cancelled }.forEach { it.task.run() }
    assertEquals(1, installedScripts.size)
    assertEquals("draft-24", extractValues(installedScripts.last()).getString("c:srv-1:draft"))

    // No-op write (identical value) does not advance version or schedule an install.
    val versionBeforeNoop = store.version()
    assertTrue(store.set("c:srv-1:draft", "draft-24"))
    assertEquals(versionBeforeNoop, store.version())

    // Burst 2: N = 12 writes followed immediately by a document reload BEFORE debounce expires.
    scheduled.clear()
    installedScripts.clear()
    for (i in 0 until 12) {
      assertTrue(store.set("c:srv-1:draft", "reload-$i"))
      sync.markDirty(origin)
    }
    assertEquals(0, installedScripts.size)

    // Reload pulls the latest value immediately and cancels the pending coalesced install.
    val reloadedScript = sync.scriptForReload(origin)
    assertEquals("reload-11", extractValues(reloadedScript).getString("c:srv-1:draft"))
    assertTrue(scheduled.all { it.cancelled })

    // Even if a stale timer callback races and runs after reload, it must NOT trigger a redundant install.
    scheduled.forEach { it.task.run() }
    assertEquals(0, installedScripts.size)

    sync.close()
  }

  @Test
  fun gracefulStorageWorkerShutdownFlushesQueuedWritesAfterSyncClose() {
    val origin = "https://127.20.30.40:44443"
    val file = tempFile()
    val store = DeviceStorageStore(file)
    val storageWorker = ScheduledThreadPoolExecutor(1) { task ->
      Thread(task, "fleet-mobile-storage-test").apply { isDaemon = true }
    }.apply {
      executeExistingDelayedTasksAfterShutdownPolicy = false
      removeOnCancelPolicy = true
    }
    val installs = AtomicInteger(0)
    val sync = StorageStartScriptSync(
      store = store,
      schedule = { delayMs, task ->
        val future = try {
          storageWorker.schedule(task, delayMs, TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
          null
        }
        val cancel: () -> Unit = { future?.cancel(false) }
        cancel
      },
      onScriptReady = { _, _ -> installs.incrementAndGet() },
    )

    val firstWriteStarted = CountDownLatch(1)
    val allowFirstWriteFinish = CountDownLatch(1)
    storageWorker.execute {
      firstWriteStarted.countDown()
      allowFirstWriteFinish.await(5, TimeUnit.SECONDS)
      if (store.set("c:srv-1:pref", "initial")) sync.markDirty(origin)
    }
    assertTrue(firstWriteStarted.await(5, TimeUnit.SECONDS))

    // Queue multiple writes behind the in-flight write, then detach immediately (close + shutdown).
    for (i in 0 until 5) {
      val value = "queued-$i"
      storageWorker.execute {
        val before = store.version()
        if (store.set("c:srv-1:pref", value) && store.version() != before) {
          sync.markDirty(origin)
        }
      }
    }

    sync.close()
    storageWorker.shutdown()
    allowFirstWriteFinish.countDown()

    assertTrue("storageWorker must drain queued writes and terminate", storageWorker.awaitTermination(5, TimeUnit.SECONDS))
    assertEquals("queued-4", DeviceStorageStore(file).get("c:srv-1:pref"))
    assertEquals(0, installs.get())
  }
}
