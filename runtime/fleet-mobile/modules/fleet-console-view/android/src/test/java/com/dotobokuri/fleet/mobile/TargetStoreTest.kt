package com.dotobokuri.fleet.mobile

import android.content.Context
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class TargetStoreTest {
  private val context: Context = RuntimeEnvironment.getApplication()

  private fun preferences() = context.getSharedPreferences("fleet-mobile-target", Context.MODE_PRIVATE)

  private fun target(origin: String, host: String, port: Int, label: String = "Console", fingerprint: Char = 'A') = PersistedTarget(
    origin, host, port, label, fingerprint.toString().repeat(64), LoopbackIdentity("127.44.${port % 200 + 1}.9", 40000 + port % 1000),
  )

  private fun store(logs: MutableList<String>? = null) =
    if (logs == null) TargetStore(context) else TargetStore(context) { logs.add(it) }

  @Test
  fun pairsIpv6LiteralWithoutAcceptingAnotherHost() {
    preferences().edit().clear().commit()
    val ipv6 = target("https://[fd00::1]:4310", "fd00::1", 4310)
    assertNull(store().upsertServer(ipv6.copy(hostname = "fd00::2")))
    assertEquals(ipv6.id, store().upsertServer(ipv6)?.id)
    assertEquals(ipv6.hostname, store().findById(ipv6.id)?.hostname)
  }

  @Test
  fun migratesLegacySingleTargetIntoDeckAndDropsOldKey() {
    preferences().edit().clear().commit()
    val legacy = JSONObject()
      .put("origin", "https://fleet.example:7443")
      .put("hostname", "fleet.example")
      .put("port", 7443)
      .put("label", "Fleet")
      .put("fingerprint", "B".repeat(64))
      .put("localHost", "127.44.2.9")
      .put("localPort", 40443)
    preferences().edit().putString("target-v2", legacy.toString()).commit()

    val migrated = store()
    assertEquals("https://fleet.example:7443", migrated.active()?.origin)
    assertEquals(1, migrated.list().size)
    assertNull(preferences().getString("target-v2", null))
  }

  @Test
  fun upsertKeysByOriginAndMakesTheTargetActive() {
    preferences().edit().clear().commit()
    val deck = store()
    assertTrue(deck.upsert(target("https://one.example:1001", "one.example", 1001, "One")))
    assertTrue(deck.upsert(target("https://two.example:1002", "two.example", 1002, "Two")))
    assertEquals("https://two.example:1002", deck.active()?.origin)
    assertEquals(2, deck.list().size)
    val savedIds = deck.list().map { it.id }

    assertTrue(deck.upsert(target("https://one.example:1001", "one.example", 1001, "One again", 'C')))
    assertEquals(savedIds, store().list().map { it.id })
    assertEquals("https://one.example:1001", deck.active()?.origin)
    assertEquals("C".repeat(64), deck.find("https://one.example:1001")?.fingerprint)
  }

  @Test
  fun renameKeepsPlaceIdAndActiveAndSurvivesARestart() {
    preferences().edit().clear().commit()
    val deck = store()
    deck.upsert(target("https://one.example:1001", "one.example", 1001, "One"))
    deck.upsert(target("https://two.example:1002", "two.example", 1002, "Two"))
    val ids = deck.list().map { it.id }
    assertEquals("Desk Mac", deck.rename("https://one.example:1001", "  Desk   Mac \u200B ")?.label)
    assertEquals(ids, deck.list().map { it.id })
    assertEquals("https://two.example:1002", deck.active()?.origin)
    // A fresh store instance reads what a relaunched app would.
    val reopened = store()
    assertEquals("Desk Mac", reopened.find("https://one.example:1001")?.label)
    assertTrue(reopened.find("https://one.example:1001")!!.renamed)
    assertFalse(reopened.find("https://two.example:1002")!!.renamed)
  }

  @Test
  fun renameRefusesBlankTooLongAndUnknownConsoles() {
    preferences().edit().clear().commit()
    val deck = store()
    deck.upsert(target("https://one.example:1001", "one.example", 1001, "One"))
    assertNull(deck.rename("https://one.example:1001", "   "))
    assertNull(deck.rename("https://one.example:1001", "가".repeat(49)))
    assertNull(deck.rename("https://gone.example:1003", "Gone"))
    assertEquals("One", deck.find("https://one.example:1001")?.label)
    assertEquals(48, deck.rename("https://one.example:1001", "가".repeat(48))?.label?.length)
  }

  @Test
  fun reAddingTheSameAddressKeepsTheNameThePersonChose() {
    preferences().edit().clear().commit()
    val deck = store()
    deck.upsert(target("https://one.example:1001", "one.example", 1001, "One"))
    deck.upsert(target("https://two.example:1002", "two.example", 1002, "Two"))
    deck.rename("https://one.example:1001", "Desk")
    assertTrue(deck.upsert(target("https://one.example:1001", "one.example", 1001, "From link", 'C')))
    assertEquals("Desk", deck.find("https://one.example:1001")?.label)
    assertEquals("C".repeat(64), deck.find("https://one.example:1001")?.fingerprint)
    assertEquals("https://one.example:1001", deck.active()?.origin)
    // A console never renamed still follows the link's name.
    deck.upsert(target("https://two.example:1002", "two.example", 1002, "Two from link"))
    assertEquals("Two from link", deck.find("https://two.example:1002")?.label)
    // Removed and added again is a new console, named by its link.
    deck.remove("https://one.example:1001")
    deck.upsert(target("https://one.example:1001", "one.example", 1001, "Fresh"))
    assertEquals("Fresh", deck.find("https://one.example:1001")?.label)
  }

  @Test
  fun removeClearsActiveOnlyForTheRemovedOrigin() {
    preferences().edit().clear().commit()
    val deck = store()
    deck.upsert(target("https://one.example:1001", "one.example", 1001))
    deck.upsert(target("https://two.example:1002", "two.example", 1002))

    assertTrue(deck.remove("https://two.example:1002"))
    assertNull(deck.active())
    assertEquals(1, deck.list().size)
    assertFalse(deck.remove("https://two.example:1002"))

    deck.upsert(target("https://two.example:1002", "two.example", 1002))
    assertTrue(deck.remove("https://one.example:1001"))
    assertEquals("https://two.example:1002", deck.active()?.origin)
  }

  @Test
  fun stateSurvivesReconstructionAndInvalidEntriesAreDropped() {
    preferences().edit().clear().commit()
    store().upsert(target("https://one.example:1001", "one.example", 1001))
    assertEquals("https://one.example:1001", store().active()?.origin)

    val oldDeck = JSONObject(preferences().getString("targets-v4", null)!!)
    val firstId = oldDeck.getJSONArray("targets").getJSONObject(0).remove("id")
    preferences().edit().putString("targets-v4", oldDeck.toString()).commit()
    val migratedId = requireNotNull(store().active()).id
    assertTrue(ServersBridge.validId(migratedId))
    assertFalse(firstId == migratedId)
    assertEquals(migratedId, store().active()?.id)

    val tampered = JSONObject(preferences().getString("targets-v4", null)!!)
    tampered.getJSONArray("targets").getJSONObject(0).put("fingerprint", "not-hex")
    preferences().edit().putString("targets-v4", tampered.toString()).commit()
    assertNull(store().active())
    assertTrue(store().list().isEmpty())

    val logs = mutableListOf<String>()
    preferences().edit().putString("targets-v4", "garbage").commit()
    assertTrue(store(logs).list().isEmpty())
    assertEquals("garbage", preferences().getString("targets-v4", null))
    assertNull(preferences().getString("targets-v4.unreadable", null))
    assertEquals(listOf("gw store v4_unreadable"), logs)
  }

  @Test
  fun migratesV3ToV4PreservingOrderLabelsRenamedIdsPreferredAndLegacyOrigins() {
    preferences().edit().clear().commit()
    val v3 = JSONObject()
      .put("active", "https://two.example:1002")
      .put(
        "targets",
        org.json.JSONArray()
          .put(
            JSONObject()
              .put("id", "id-one-1111")
              .put("origin", "https://one.example:1001")
              .put("hostname", "one.example")
              .put("port", 1001)
              .put("label", "My Desk")
              .put("fingerprint", "A".repeat(64))
              .put("localHost", "127.44.1.9")
              .put("localPort", 40001)
              .put("renamed", true),
          )
          .put(
            JSONObject()
              .put("id", "id-two-2222")
              .put("origin", "https://two.example:1002")
              .put("hostname", "two.example")
              .put("port", 1002)
              .put("label", "Server Two")
              .put("fingerprint", "B".repeat(64))
              .put("localHost", "127.44.2.9")
              .put("localPort", 40002),
          ),
      )
    preferences().edit().putString("targets-v3", v3.toString()).commit()

    val migrated = store()
    val list = migrated.list()
    assertEquals(listOf("id-one-1111", "id-two-2222"), list.map { it.id })
    assertEquals(listOf("My Desk", "Server Two"), list.map { it.label })
    assertEquals(listOf(true, false), list.map { it.renamed })
    assertEquals("id-two-2222", migrated.preferred())
    assertNull(preferences().getString("targets-v3", null))
    assertTrue(preferences().getString("targets-v4", null) != null)
    val legacyOrigins = migrated.legacyOriginsForMigration()
    assertEquals(2, legacyOrigins.size)
    assertEquals("https://127.44.1.9:40001", legacyOrigins[0].origin)
    assertEquals("https://127.44.2.9:40002", legacyOrigins[1].origin)
    assertFalse(migrated.isScreenMemoryMigrated())

    // Idempotent on second reconstruction.
    val second = store()
    assertEquals(listOf("id-one-1111", "id-two-2222"), second.list().map { it.id })
    assertEquals("id-two-2222", second.preferred())

    // Marking screen memory migrated clears legacyOrigins and persists across restarts.
    assertTrue(second.markScreenMemoryMigrated())
    val third = store()
    assertTrue(third.isScreenMemoryMigrated())
    assertTrue(third.legacyOriginsForMigration().isEmpty())
  }

  @Test
  fun migratesV3SkippingSingleCorruptEntryWithoutLosingValidTargets() {
    preferences().edit().clear().commit()
    val v3 = JSONObject()
      .put("active", "https://good2.example:2002")
      .put(
        "targets",
        org.json.JSONArray()
          .put(
            JSONObject()
              .put("id", "good-1")
              .put("origin", "https://good1.example:2001")
              .put("hostname", "good1.example")
              .put("port", 2001)
              .put("label", "Good One")
              .put("fingerprint", "A".repeat(64))
              .put("localHost", "bad-host")
              .put("localPort", 99999),
          )
          .put(
            JSONObject()
              .put("id", "broken-entry")
              .put("origin", "https://broken.example:9999")
              .put("hostname", "broken.example")
              .put("port", 9999)
              .put("label", "Broken")
              .put("fingerprint", "not-valid-hex"),
          )
          .put(
            JSONObject()
              .put("id", "good-2")
              .put("origin", "https://good2.example:2002")
              .put("hostname", "good2.example")
              .put("port", 2002)
              .put("label", "Good Two")
              .put("fingerprint", "C".repeat(64))
              .put("localHost", "127.50.3.4")
              .put("localPort", 45555),
          ),
      )
    preferences().edit().putString("targets-v3", v3.toString()).commit()

    val logs = mutableListOf<String>()
    val migrated = store(logs)
    assertEquals(listOf("good-1", "good-2"), migrated.list().map { it.id })
    assertEquals("good-2", migrated.preferred())
    // good-1 had invalid legacy localHost/localPort, so only good-2 enters legacyOrigins.
    assertEquals(listOf("good-2"), migrated.legacyOriginsForMigration().map { it.id })
    // Spec §6 (추가 8): partial migration (2/3) keeps targets-v3 untouched and logs counts only.
    assertEquals(v3.toString(), preferences().getString("targets-v3", null))
    assertEquals(listOf("gw store legacy_partial 2/3"), logs)

    // Reopening (simulated restart) keeps partial targets-v3 untouched.
    val reopened = store()
    assertEquals(listOf("good-1", "good-2"), reopened.list().map { it.id })
    assertEquals(v3.toString(), preferences().getString("targets-v3", null))
  }

  @Test
  fun v3WithDuplicateOriginCountsDuplicateAsMigratedAndDeletesLegacyKey() {
    preferences().edit().clear().commit()
    val v3 = JSONObject()
      .put("active", "https://dup.example:3001")
      .put(
        "targets",
        org.json.JSONArray()
          .put(
            JSONObject()
              .put("id", "dup-1")
              .put("origin", "https://dup.example:3001")
              .put("hostname", "dup.example")
              .put("port", 3001)
              .put("label", "First")
              .put("fingerprint", "A".repeat(64)),
          )
          .put(
            JSONObject()
              .put("id", "dup-2")
              .put("origin", "https://dup.example:3001")
              .put("hostname", "dup.example")
              .put("port", 3001)
              .put("label", "Duplicate")
              .put("fingerprint", "B".repeat(64)),
          ),
      )
    preferences().edit().putString("targets-v3", v3.toString()).commit()

    val logs = mutableListOf<String>()
    val migrated = store(logs)
    assertEquals(listOf("dup-1"), migrated.list().map { it.id })
    // Spec §6 end: duplicate origins count as migrated, so targets-v3 IS removed and no legacy_partial is logged.
    assertNull(preferences().getString("targets-v3", null))
    assertTrue("Expected no legacy_partial log for duplicate origins, got: $logs", logs.isEmpty())
    assertEquals(listOf("dup-1"), store().list().map { it.id })
  }

  @Test
  fun unreadableLegacyV3IsKeptAppStartsEmptyAndLogsWithoutContent() {
    preferences().edit().clear().commit()
    val rawBroken = "{broken-secret-token-never-log"
    preferences().edit().putString("targets-v3", rawBroken).commit()

    val logs = mutableListOf<String>()
    val deck = store(logs)
    assertTrue(deck.list().isEmpty())
    assertEquals(rawBroken, preferences().getString("targets-v3", null))
    assertNull(preferences().getString("targets-v4", null))
    assertEquals(listOf("gw store legacy_unreadable"), logs)
    assertTrue(logs.none { it.contains("broken-secret") })
  }

  @Test
  fun unreadableV3FallsBackToReadableV2DeletingOnlyV2AndPreservingV3() {
    preferences().edit().clear().commit()
    val rawBrokenV3 = "not-json-v3"
    val legacyV2 = JSONObject()
      .put("origin", "https://v2fallback.example:7443")
      .put("hostname", "v2fallback.example")
      .put("port", 7443)
      .put("label", "From V2")
      .put("fingerprint", "E".repeat(64))
      .put("localHost", "127.44.9.9")
      .put("localPort", 40999)
    preferences().edit()
      .putString("targets-v3", rawBrokenV3)
      .putString("target-v2", legacyV2.toString())
      .commit()

    val logs = mutableListOf<String>()
    val deck = store(logs)
    assertEquals(listOf("https://v2fallback.example:7443"), deck.list().map { it.origin })
    assertNull(preferences().getString("target-v2", null))
    assertEquals(rawBrokenV3, preferences().getString("targets-v3", null))
    assertEquals(listOf("gw store legacy_unreadable"), logs)

    // Restart still keeps unreadable targets-v3 untouched.
    assertEquals(listOf("https://v2fallback.example:7443"), store().list().map { it.origin })
    assertEquals(rawBrokenV3, preferences().getString("targets-v3", null))
  }

  @Test
  fun unreadableV4PreservedInSideKeyOnFirstOverwriteWithoutOverwritingExistingBackup() {
    preferences().edit().clear().commit()
    val futureV4 = """{"version":99,"futureField":"secret-keep-me"}"""
    preferences().edit().putString("targets-v4", futureV4).commit()

    val logs = mutableListOf<String>()
    val deck = store(logs)
    assertTrue(deck.list().isEmpty())
    assertEquals(futureV4, preferences().getString("targets-v4", null))
    assertNull(preferences().getString("targets-v4.unreadable", null))
    assertEquals(listOf("gw store v4_unreadable"), logs)
    assertTrue(logs.none { it.contains("secret-keep-me") })

    // First write moves unreadable targets-v4 to targets-v4.unreadable before overwriting targets-v4.
    val added = deck.upsertServer(target("https://new.example:8443", "new.example", 8443, "New"))
    assertTrue(added != null)
    assertEquals(futureV4, preferences().getString("targets-v4.unreadable", null))
    assertEquals(listOf("https://new.example:8443"), store().list().map { it.origin })

    // A second unreadable value must NOT overwrite the existing targets-v4.unreadable backup.
    preferences().edit().putString("targets-v4", "second-corrupt-v4").commit()
    val logs2 = mutableListOf<String>()
    val deck2 = store(logs2)
    assertTrue(deck2.list().isEmpty())
    assertEquals(listOf("gw store v4_unreadable"), logs2)
    assertTrue(deck2.upsertServer(target("https://another.example:8444", "another.example", 8444, "Another")) != null)
    assertEquals(futureV4, preferences().getString("targets-v4.unreadable", null))
    assertEquals(listOf("https://another.example:8444"), store().list().map { it.origin })
  }

  @Test
  fun leftoverCompleteLegacyKeyCleanedWhenV4ExistsWhilePartialOrUnreadableKept() {
    preferences().edit().clear().commit()
    store().upsertServer(target("https://v4.example:7443", "v4.example", 7443, "V4"))
    val completeV3 = JSONObject()
      .put(
        "targets",
        org.json.JSONArray().put(
          JSONObject()
            .put("id", "old-1")
            .put("origin", "https://old.example:7443")
            .put("hostname", "old.example")
            .put("port", 7443)
            .put("label", "Old")
            .put("fingerprint", "A".repeat(64)),
        ),
      )
    preferences().edit().putString("targets-v3", completeV3.toString()).commit()
    assertEquals(1, store().list().size)
    assertNull(preferences().getString("targets-v3", null))

    // Leftover partial v3 is NOT deleted when v4 already exists.
    val partialV3 = JSONObject()
      .put(
        "targets",
        org.json.JSONArray()
          .put(
            JSONObject()
              .put("id", "old-1")
              .put("origin", "https://old.example:7443")
              .put("hostname", "old.example")
              .put("port", 7443)
              .put("label", "Old")
              .put("fingerprint", "A".repeat(64)),
          )
          .put(JSONObject().put("origin", "broken")),
      )
    preferences().edit().putString("targets-v3", partialV3.toString()).commit()
    assertEquals(1, store().list().size)
    assertEquals(partialV3.toString(), preferences().getString("targets-v3", null))
  }

  @Test
  fun closedStateAndAppOriginPersistAcrossRestartsAndRePairClearsClosedKeepingIdAndName() {
    preferences().edit().clear().commit()
    val deck = store()
    val appId = LoopbackIdentity("127.88.12.34", 44123)
    assertTrue(deck.saveAppOrigin(appId))
    val added = requireNotNull(deck.upsertServer(target("https://srv.example:7443", "srv.example", 7443, "Srv")))
    assertNotNullId(added.id)
    assertEquals("Custom", deck.renameById(added.id, "Custom")?.label)

    // Persist closed across restarts.
    assertEquals(true, deck.setClosed(added.id, true)?.closed)
    assertEquals(true, store().findById(added.id)?.closed)
    assertEquals(appId, store().appOrigin())

    // Re-pair clears closed while preserving id and user-chosen label.
    val repaired = requireNotNull(
      store().upsertServer(target("https://srv.example:7443", "srv.example", 7443, "Link Name", 'D')),
    )
    assertEquals(added.id, repaired.id)
    assertEquals("Custom", repaired.label)
    assertTrue(repaired.renamed)
    assertFalse(repaired.closed)
    assertEquals("D".repeat(64), repaired.fingerprint)
  }

  private fun assertNotNullId(id: String) {
    assertTrue(ServersBridge.validId(id))
  }

  @Test
  fun resumeIdentityReusesSavedIdentityUnlessTheLiveGatewayHoldsIt() {
    preferences().edit().clear().commit()
    val deck = store()
    val stored = target("https://one.example:1001", "one.example", 1001)
    val other = target("https://two.example:1002", "two.example", 1002)
    val fresh = LoopbackIdentity("127.99.9.9", 49999)

    assertEquals(stored.loopback, deck.resumeIdentity(stored, null, false) { fresh })
    assertEquals(stored.loopback, deck.resumeIdentity(stored, other, true) { fresh })
    assertEquals(fresh, deck.resumeIdentity(stored, stored, true) { fresh })
  }
}
