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

  private fun store() = TargetStore(context)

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
    assertTrue(MobileConsoles.validId(migratedId))
    assertFalse(firstId == migratedId)
    assertEquals(migratedId, store().active()?.id)

    val tampered = JSONObject(preferences().getString("targets-v4", null)!!)
    tampered.getJSONArray("targets").getJSONObject(0).put("fingerprint", "not-hex")
    preferences().edit().putString("targets-v4", tampered.toString()).commit()
    assertNull(store().active())
    assertTrue(store().list().isEmpty())

    preferences().edit().putString("targets-v4", "garbage").commit()
    assertTrue(store().list().isEmpty())
    assertNull(preferences().getString("targets-v4", null))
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

    val migrated = store()
    assertEquals(listOf("good-1", "good-2"), migrated.list().map { it.id })
    assertEquals("good-2", migrated.preferred())
    // good-1 had invalid legacy localHost/localPort, so only good-2 enters legacyOrigins.
    assertEquals(listOf("good-2"), migrated.legacyOriginsForMigration().map { it.id })
    assertNull(preferences().getString("targets-v3", null))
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
    assertTrue(MobileConsoles.validId(id))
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
