package com.dotobokuri.fleet.nativeapp.settings

import java.nio.charset.StandardCharsets
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsContractTest {
  private class FakeAppearanceStore(
    private var prefs: DeviceAppearancePreferences = DeviceAppearancePreferences(),
  ) : DeviceAppearanceStore {
    var saveCount: Int = 0
      private set

    override fun load(): DeviceAppearancePreferences = prefs

    override fun save(preferences: DeviceAppearancePreferences) {
      prefs = preferences
      saveCount += 1
    }
  }

  private data class RecordedPut(val consoleId: String, val generation: String, val bodyJson: String)

  private inner class ScriptedDisplayPort : DisplaySettingsPort {
    val puts = mutableListOf<RecordedPut>()
    var getHandler: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse = {
      okJson("""{"language":"ko","lightMotion":false}""")
    }
    var putHandler: suspend (SettingsSessionBinding, String) -> DisplaySettingsHttpResponse = { _, body ->
      okJson("""{"state":$body}""")
    }

    override suspend fun getGlobalSettings(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      getHandler(session)

    override suspend fun putGlobalSettings(
      session: SettingsSessionBinding,
      body: ByteArray,
    ): DisplaySettingsHttpResponse {
      val json = body.toString(StandardCharsets.UTF_8)
      puts.add(RecordedPut(session.consoleId, session.sessionGeneration, json))
      return putHandler(session, json)
    }
  }

  private fun okJson(json: String) =
    DisplaySettingsHttpResponse(200, json.toByteArray(StandardCharsets.UTF_8))

  private fun session(
    id: String,
    account: String = "red",
    gen: String = "1",
    grade: String = "full",
    connected: Boolean = true,
    readOnly: Boolean = false,
    valid: () -> Boolean = { true },
  ) = SettingsSessionBinding(
    consoleId = id,
    accountKey = account,
    sessionGeneration = gen,
    accessGrade = grade,
    isConnected = connected,
    isReadOnly = readOnly,
    isValid = valid,
  )

  @Test
  fun deviceAppearancePersistsLocallyOnlyAndNeverWritesServer() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val store = FakeAppearanceStore()
      val port = ScriptedDisplayPort()
      val home = session("A")
      val active = session("B")
      val coordinator = SettingsCoordinator(
        scope = scope,
        appearanceStore = store,
        displaySettingsPort = port,
        initialOwnerContext = DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.RegisteredHome("A"),
          activeSession = active,
          registeredHomeSession = home,
        ),
      )
      coordinator.loadDisplaySettings()?.join()

      coordinator.setColorMode(DeviceColorMode.DARK)
      coordinator.setFontScale(DeviceFontScale.LARGE)

      assertEquals(DeviceColorMode.DARK, store.load().colorMode)
      assertEquals(DeviceFontScale.LARGE, store.load().fontScale)
      assertEquals(2, store.saveCount)
      assertTrue(store.load().colorMode.isDark(systemDark = false))
      coordinator.setColorMode(DeviceColorMode.LIGHT)
      assertFalse(store.load().colorMode.isDark(systemDark = true))
      coordinator.setColorMode(DeviceColorMode.SYSTEM)
      assertTrue(store.load().colorMode.isDark(systemDark = true))
      assertFalse(store.load().colorMode.isDark(systemDark = false))
      assertTrue(port.puts.isEmpty())
      assertEquals(0.9f, resolveEffectiveFontScale(1.0f, DeviceFontScale.SMALL), 0.001f)
      assertEquals(1.3f * 1.15f, resolveEffectiveFontScale(1.3f, DeviceFontScale.LARGE), 0.001f)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun ownerResolutionNeverFallsBackWhenRegisteredHomeIsUnavailableOrUnresolved() {
    val active = session("B")

    // Default context must fail closed to Unresolved
    val defaultCtx = DisplaySettingsOwnerContext(activeSession = active)
    assertEquals(
      DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.HOME_REGISTRATION_UNRESOLVED),
      defaultCtx.resolveOwner(),
    )

    // Registered home missing handle -> must NOT fall back to active B
    val missingHome = DisplaySettingsOwnerContext(
      homeRegistration = HomeRegistrationState.RegisteredHome("A"),
      activeSession = active,
      registeredHomeSession = null,
    )
    assertEquals(
      DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.REGISTERED_HOME_UNAVAILABLE),
      missingHome.resolveOwner(),
    )

    // Registered home mismatched handle -> must NOT fall back to active B
    val mismatched = DisplaySettingsOwnerContext(
      homeRegistration = HomeRegistrationState.RegisteredHome("A"),
      activeSession = active,
      registeredHomeSession = active,
    )
    assertEquals(
      DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.REGISTERED_HOME_UNAVAILABLE),
      mismatched.resolveOwner(),
    )

    // Registered home offline / monitoring -> must NOT fall back to active B
    assertEquals(
      DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.REGISTERED_HOME_OFFLINE),
      DisplaySettingsOwnerContext(
        homeRegistration = HomeRegistrationState.RegisteredHome("A"),
        activeSession = active,
        registeredHomeSession = session("A", connected = false),
      ).resolveOwner(),
    )
    assertEquals(
      DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.INSUFFICIENT_ACCESS),
      DisplaySettingsOwnerContext(
        homeRegistration = HomeRegistrationState.RegisteredHome("A"),
        activeSession = active,
        registeredHomeSession = session("A", grade = "monitoring"),
      ).resolveOwner(),
    )

    // Explicit NoHomeRegistered -> uses active B
    val activeOnly = DisplaySettingsOwnerContext(
      homeRegistration = HomeRegistrationState.NoHomeRegistered,
      activeSession = active,
    )
    val resolved = activeOnly.resolveOwner() as DisplayOwnerResolution.Resolved
    assertEquals("B", resolved.session.consoleId)
    assertFalse(resolved.isRegisteredHome)
  }

  @Test
  fun legacyMotionAndMissingFieldsBlockWritesIndependentlyAndSingleFieldAckSucceeds() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val port = ScriptedDisplayPort()
      val active = session("A")
      val coordinator = SettingsCoordinator(
        scope = scope,
        appearanceStore = FakeAppearanceStore(),
        displaySettingsPort = port,
        initialOwnerContext = DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = active,
        ),
      )

      // 1) Legacy reduceMotion/calmAvatars: read-compat only, lightMotion NOT writable, language IS writable
      port.getHandler = { okJson("""{"language":"ko","reduceMotion":false,"calmAvatars":true}""") }
      coordinator.loadDisplaySettings()?.join()
      assertEquals(true, coordinator.state.value.appLightMotionRequest)
      assertFalse(coordinator.setLightMotion(false))
      assertTrue(port.puts.isEmpty())

      // 2) Missing language: displays auto, language NOT writable, valid lightMotion IS writable with single-field ack
      port.getHandler = { okJson("""{"lightMotion":false}""") }
      port.putHandler = { _, _ -> okJson("""{"state":{"lightMotion":true}}""") }
      coordinator.loadDisplaySettings()?.join()
      assertEquals(DisplayLanguagePreference.AUTO, coordinator.state.value.serverDisplaySettings?.language)
      assertFalse(coordinator.setLanguage(DisplayLanguagePreference.EN))
      assertTrue(coordinator.setLightMotion(true))
      assertEquals(true, coordinator.state.value.serverDisplaySettings?.lightMotion)
      assertEquals(1, port.puts.size)
      assertEquals("""{"lightMotion":true}""", port.puts.single().bodyJson)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun perFieldConcurrencyDuplicateBlockPartialCommitRollbackRetryAndRevokeInvalidation() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val port = ScriptedDisplayPort()
      var valid = true
      val a1 = session("A", account = "red", gen = "1", valid = { valid })
      val langGate = CompletableDeferred<DisplaySettingsHttpResponse>()
      val motionGate = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.getHandler = { okJson("""{"language":"ko","lightMotion":false}""") }
      port.putHandler = { _, body ->
        if (body.contains("language")) langGate.await() else motionGate.await()
      }

      val coordinator = SettingsCoordinator(
        scope = scope,
        appearanceStore = FakeAppearanceStore(),
        displaySettingsPort = port,
        initialOwnerContext = DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = a1,
        ),
      )
      coordinator.loadDisplaySettings()?.join()

      // Start language save, block duplicate language save, allow concurrent lightMotion save
      assertTrue(coordinator.setLanguage(DisplayLanguagePreference.EN))
      assertFalse(coordinator.setLanguage(DisplayLanguagePreference.AUTO))
      assertTrue(coordinator.setLightMotion(true))
      assertEquals(2, port.puts.size)

      // lightMotion succeeds with stale language="ko" in server response -> must NOT overwrite in-flight language="en"
      motionGate.complete(okJson("""{"state":{"language":"ko","lightMotion":true}}"""))
      assertEquals(DisplayLanguagePreference.EN, coordinator.state.value.serverDisplaySettings?.language)
      assertEquals(true, coordinator.state.value.serverDisplaySettings?.lightMotion)
      assertEquals(setOf(DisplaySettingsField.LANGUAGE), coordinator.state.value.savingFields)

      // language fails -> rolls back ONLY language to "ko", preserves lightMotion=true, allows retry
      langGate.complete(DisplaySettingsHttpResponse(503, """{"error":"busy"}""".toByteArray()))
      assertEquals(DisplayLanguagePreference.KO, coordinator.state.value.serverDisplaySettings?.language)
      assertEquals(true, coordinator.state.value.serverDisplaySettings?.lightMotion)
      assertTrue(DisplaySettingsField.LANGUAGE in coordinator.state.value.retryableFields)

      // Retry succeeds with stale lightMotion=false in response -> commits ONLY language="en", keeps lightMotion=true
      port.putHandler = { _, _ -> okJson("""{"state":{"language":"en","lightMotion":false}}""") }
      assertTrue(coordinator.retryField(DisplaySettingsField.LANGUAGE))
      assertEquals(DisplayLanguagePreference.EN, coordinator.state.value.serverDisplaySettings?.language)
      assertEquals(true, coordinator.state.value.serverDisplaySettings?.lightMotion)

      // Revoke and restore same session key -> old in-flight completion MUST be discarded
      val staleGate = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.putHandler = { _, _ -> staleGate.await() }
      assertTrue(coordinator.setLanguage(DisplayLanguagePreference.AUTO))
      valid = false
      coordinator.syncOwnerContext(
        DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = a1,
        ),
      )
      assertFalse(coordinator.setLanguage(DisplayLanguagePreference.KO))
      valid = true
      coordinator.syncOwnerContext(
        DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = a1,
        ),
      )
      coordinator.loadDisplaySettings()?.join()
      staleGate.complete(okJson("""{"state":{"language":"auto","lightMotion":true}}"""))
      assertEquals(DisplayLanguagePreference.KO, coordinator.state.value.serverDisplaySettings?.language)
      assertEquals(false, coordinator.state.value.serverDisplaySettings?.lightMotion)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun navigationRegistrationContainmentPhoneBackChainAndSplitIsolation() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val active = session("A")
      val usageSection = SettingsSectionDestination(
        id = "quota:usage",
        group = SettingsGroupPlacement.USE,
        title = { if (it == ResolvedLanguage.KO) "사용량" else "Usage" },
        phoneContent = { _ -> },
        splitContent = { _ -> },
      )
      val phoneOnlyNoContent = SettingsSectionDestination(
        id = "commodore:models",
        group = SettingsGroupPlacement.AGENT,
        title = { "Models" },
        phoneContent = null,
        splitContent = null,
      )
      val registry = SettingsRegistry(
        registrationVersion = 1L,
        sections = listOf(usageSection, phoneOnlyNoContent),
      )
      val coordinator = SettingsCoordinator(
        scope = scope,
        appearanceStore = FakeAppearanceStore(),
        displaySettingsPort = ScriptedDisplayPort(),
        initialOwnerContext = DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = active,
        ),
        initialRegistry = registry,
      )

      // Content-less / unregistered sections are hidden & rejected; settings: prefix rejected
      assertFalse(coordinator.openSettingsSection("commodore:models"))
      assertFalse(coordinator.openSettingsSection("settings:quota:usage"))
      assertTrue(coordinator.projectList().groups.flatMap { it.rows }.none { it.id == "commodore:models" })

      // Direct detail entry on phone: sub-screen -> detail -> first valid origin once
      val origin = SettingsReturnOrigin(originId = "more-tab", consoleId = "A", accountKey = "red", sessionGeneration = "1")
      assertTrue(coordinator.openSettingsSection("quota:usage", origin = origin, openedFromList = false))
      assertTrue(coordinator.pushPhoneSubScreen(SettingsSubScreenEntry("sub1", { "Sub" })))
      assertEquals(SettingsBackOutcome.PoppedSubScreen, coordinator.navigateBackPhone())
      val left = coordinator.navigateBackPhone() as SettingsBackOutcome.LeftSettings
      assertNotNull(left.returnOrigin)
      assertEquals("more-tab", left.returnOrigin?.originId)
      assertEquals(SettingsBackOutcome.Ignored, coordinator.navigateBackPhone())
      assertFalse(coordinator.state.value.isPhoneOpen)
      assertNull(coordinator.state.value.phoneActiveSectionId)

      // A detail opened from the list returns to that list first.
      assertTrue(coordinator.openSettingsRoot(origin))
      assertTrue(coordinator.openSettingsSection("quota:usage", openedFromList = true))
      assertEquals(SettingsBackOutcome.ReturnedToList, coordinator.navigateBackPhone())
      assertNull(coordinator.state.value.phoneActiveSectionId)
      assertTrue(coordinator.state.value.isPhoneOpen)
      assertEquals(SettingsBackOutcome.LeftSettings(origin), coordinator.navigateBackPhone())

      // Split right pane opens independently without opening phone settings
      assertTrue(coordinator.openSplitSection("quota:usage"))
      assertFalse(coordinator.state.value.isPhoneOpen)
      assertEquals("quota:usage", coordinator.state.value.splitActiveSectionId)
      assertTrue(coordinator.pushSplitSubScreen(SettingsSubScreenEntry("split-sub", { "SplitSub" })))
      assertEquals(SettingsBackOutcome.PoppedSubScreen, coordinator.navigateBackSplit())
      assertEquals(SettingsBackOutcome.ReturnedToSplitMenu, coordinator.navigateBackSplit())
      assertNull(coordinator.state.value.splitActiveSectionId)
    } finally {
      scope.cancel()
    }
  }

  private inner class ScriptedExtrasPort : SettingsConsoleExtrasPort {
    val quotaGets = mutableListOf<Boolean>()
    val codexSelects = mutableListOf<String>()
    var antigravityRefreshes: Int = 0
    var quotaHandler: suspend (SettingsSessionBinding, Boolean) -> DisplaySettingsHttpResponse = { _, _ ->
      okJson(codexSummaryJson(selectedId = "acct-a"))
    }
    var selectHandler: suspend (SettingsSessionBinding, String) -> DisplaySettingsHttpResponse = { _, id ->
      okJson(codexSummaryJson(selectedId = id))
    }
    var antigravityHandler: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse = { _ ->
      okJson("""{"ok":true}""")
    }

    override suspend fun getConsoleStatus(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      okJson("""{"name":"test","version":"1.0.0","port":47470}""")

    override suspend fun checkConsoleUpdates(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      okJson("""{"updateAvailable":false}""")

    override suspend fun getQuotaSummary(session: SettingsSessionBinding, force: Boolean): DisplaySettingsHttpResponse {
      quotaGets.add(force)
      return quotaHandler(session, force)
    }

    override suspend fun refreshAntigravityQuota(session: SettingsSessionBinding): DisplaySettingsHttpResponse {
      antigravityRefreshes += 1
      return antigravityHandler(session)
    }

    override suspend fun selectCodexAccount(
      session: SettingsSessionBinding,
      accountId: String,
    ): DisplaySettingsHttpResponse {
      codexSelects.add(accountId)
      return selectHandler(session, accountId)
    }

    override suspend fun getModelRoster(session: SettingsSessionBinding, target: String): DisplaySettingsHttpResponse =
      okJson("""{"roster":[]}""")

    override suspend fun getReleaseNotes(session: SettingsSessionBinding, locale: String): DisplaySettingsHttpResponse =
      okJson("""{"notes":[]}""")
  }

  private fun codexSummaryJson(
    selectedId: String,
    revalidating: Boolean = false,
  ): String = """
    {
      "providers": {
        "codex": {
          "status": "ok",
          "windows": [{"id": "session", "usedPercent": 12}]
        }
      },
      "codexAccounts": {
        "selectedId": "$selectedId",
        "rows": [
          {"id": "acct-a", "primary": true, "shortTag": "A", "email": "a@example.com", "quota": {"status": "ok", "windows": [{"id": "session", "usedPercent": 10}]}},
          {"id": "acct-b", "primary": false, "shortTag": "B", "email": "b@example.com", "quota": {"status": "ok", "windows": [{"id": "session", "usedPercent": 20}]}},
          {"id": "acct-exp", "primary": false, "shortTag": "E", "email": "exp@example.com", "quota": {"status": "expired"}},
          {"id": "acct-out", "primary": false, "shortTag": "O", "email": "out@example.com", "quota": {"status": "signed_out"}},
          {"id": "acct-nc", "primary": false, "shortTag": "N", "email": "nc@example.com", "quota": {"status": "not_connected"}}
        ]
      }${if (revalidating) ""","revalidating":true""" else ""}
    }
  """.trimIndent()

  @Test
  fun codexAccountSelectUpdatesRevalidatesBlocksDuplicatesAndLoginNeededAndRecoversOnErrors() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val port = ScriptedExtrasPort()
      val controller = SettingsConsoleExtrasController(scope, port)
      controller.syncSession(session("A"))
      assertEquals("acct-a", controller.state.value.quotaSummary?.codexSelectedId)
      assertEquals(1, port.quotaGets.size)

      // Already-selected and all three login-needed statuses are blocked without sending POST.
      controller.selectCodexAccount("acct-a")
      controller.selectCodexAccount("acct-exp")
      controller.selectCodexAccount("acct-out")
      controller.selectCodexAccount("acct-nc")
      assertTrue(port.codexSelects.isEmpty())

      // In-flight select blocks duplicate taps, manual refresh, and Antigravity refresh;
      // revalidating: true triggers a follow-up GET.
      val gate = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.selectHandler = { _, _ -> gate.await() }
      port.quotaHandler = { _, _ -> okJson(codexSummaryJson(selectedId = "acct-b")) }
      controller.selectCodexAccount("acct-b")
      controller.selectCodexAccount("acct-b")
      controller.loadQuotaSummary(force = true)
      controller.refreshAntigravityQuota()
      assertEquals(listOf("acct-b"), port.codexSelects)
      assertEquals(1, port.quotaGets.size)
      assertEquals(0, port.antigravityRefreshes)
      assertEquals("acct-b", controller.state.value.selectingCodexAccountId)

      gate.complete(okJson(codexSummaryJson(selectedId = "acct-b", revalidating = true)))
      assertNull(controller.state.value.selectingCodexAccountId)
      assertNull(controller.state.value.codexSelectError)
      assertEquals("acct-b", controller.state.value.quotaSummary?.codexSelectedId)
      assertEquals(2, port.quotaGets.size)

      // In-flight manual refresh and Antigravity refresh block select so stale summaries cannot race.
      val quotaGate = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.quotaHandler = { _, _ -> quotaGate.await() }
      controller.loadQuotaSummary(force = true)
      controller.selectCodexAccount("acct-a")
      assertEquals(1, port.codexSelects.size)
      quotaGate.complete(okJson(codexSummaryJson(selectedId = "acct-b")))
      assertFalse(controller.state.value.quotaLoading)

      val agyGate = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.antigravityHandler = { _ -> agyGate.await() }
      port.quotaHandler = { _, _ -> okJson(codexSummaryJson(selectedId = "acct-b")) }
      controller.refreshAntigravityQuota()
      controller.selectCodexAccount("acct-a")
      assertEquals(1, port.codexSelects.size)
      agyGate.complete(okJson("""{"ok":true}"""))
      assertFalse(controller.state.value.antigravityRefreshing)

      // account_conflict / account_not_found report ACCOUNTS_CHANGED and trigger silent re-fetch.
      val getsBeforeErrors = port.quotaGets.size
      port.selectHandler = { _, _ ->
        DisplaySettingsHttpResponse(409, """{"error":"account_conflict"}""".toByteArray(StandardCharsets.UTF_8))
      }
      port.quotaHandler = { _, _ -> okJson(codexSummaryJson(selectedId = "acct-a")) }
      controller.selectCodexAccount("acct-a")
      assertEquals(CodexAccountSelectError.ACCOUNTS_CHANGED, controller.state.value.codexSelectError)
      assertEquals("acct-a", controller.state.value.quotaSummary?.codexSelectedId)
      assertEquals(getsBeforeErrors + 1, port.quotaGets.size)

      // Even if silent re-fetch after a failed select also fails, quotaLoading stays false and error persists.
      port.selectHandler = { _, _ ->
        DisplaySettingsHttpResponse(404, """{"error":"account_not_found"}""".toByteArray(StandardCharsets.UTF_8))
      }
      port.quotaHandler = { _, _ -> DisplaySettingsHttpResponse(503, """{"error":"unavailable"}""".toByteArray(StandardCharsets.UTF_8)) }
      controller.selectCodexAccount("acct-b")
      assertEquals(CodexAccountSelectError.ACCOUNTS_CHANGED, controller.state.value.codexSelectError)
      assertFalse(controller.state.value.quotaLoading)
      assertEquals(getsBeforeErrors + 2, port.quotaGets.size)

      // Generic error reports FAILED and triggers silent re-fetch.
      port.quotaHandler = { _, _ -> okJson(codexSummaryJson(selectedId = "acct-a")) }
      port.selectHandler = { _, _ ->
        DisplaySettingsHttpResponse(502, """{"error":"login_unavailable"}""".toByteArray(StandardCharsets.UTF_8))
      }
      controller.selectCodexAccount("acct-b")
      assertEquals(CodexAccountSelectError.FAILED, controller.state.value.codexSelectError)
      assertEquals(getsBeforeErrors + 3, port.quotaGets.size)

      // Read-only session cannot trigger select.
      val readOnlyCount = port.codexSelects.size
      controller.syncSession(session("A", gen = "2", readOnly = true))
      controller.selectCodexAccount("acct-b")
      assertEquals(readOnlyCount, port.codexSelects.size)
    } finally {
      scope.cancel()
    }
  }
}
