package com.dotobokuri.fleet.nativeapp.settings

import java.nio.charset.StandardCharsets
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsContractTest {
  private class FakeAppearanceStore(
    private var prefs: DeviceAppearancePreferences = DeviceAppearancePreferences(),
    private var confirmedLanguage: DisplayLanguagePreference? = null,
  ) : DeviceAppearanceStore {
    var saveCount: Int = 0
      private set
    var confirmedLanguageSaveCount: Int = 0
      private set

    override fun load(): DeviceAppearancePreferences = prefs

    override fun save(preferences: DeviceAppearancePreferences) {
      prefs = preferences
      saveCount += 1
    }

    override fun loadConfirmedLanguage(): DisplayLanguagePreference? = confirmedLanguage

    override fun saveConfirmedLanguage(preference: DisplayLanguagePreference) {
      confirmedLanguage = preference
      confirmedLanguageSaveCount += 1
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
    val agentSettingsPuts = mutableListOf<String>()
    var antigravityRefreshes: Int = 0
    var agentSettingsGetHandler: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse = { _ ->
      okJson("""{"modelPool":null,"modelCatalog":{"providers":[]},"modelLogin":{}}""")
    }
    var agentSettingsPutHandler: suspend (SettingsSessionBinding, String) -> DisplaySettingsHttpResponse = { _, _ ->
      okJson("""{"modelPool":{"models":[],"providerPriority":[]},"modelCatalog":{"providers":[]},"modelLogin":{}}""")
    }
    var quotaHandler: suspend (SettingsSessionBinding, Boolean) -> DisplaySettingsHttpResponse = { _, _ ->
      okJson(codexSummaryJson(selectedId = "acct-a"))
    }
    var selectHandler: suspend (SettingsSessionBinding, String) -> DisplaySettingsHttpResponse = { _, id ->
      okJson(codexSummaryJson(selectedId = id))
    }
    var antigravityHandler: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse = { _ ->
      okJson("""{"ok":true}""")
    }
    val providerRequests = mutableListOf<Pair<String, String>>()
    var providerHandler: suspend (SettingsProviderRequest) -> DisplaySettingsHttpResponse = { _ -> okJson("{}") }

    override suspend fun sendProviderRequest(
      session: SettingsSessionBinding,
      request: SettingsProviderRequest,
    ): DisplaySettingsHttpResponse {
      // Copy the body now: the controller wipes a secret as soon as its request returns.
      providerRequests.add("${request.method} ${request.path}" to request.body?.decodeToString().orEmpty())
      return providerHandler(request)
    }

    var statusJson = """{"name":"test","version":"1.0.0","port":47470}"""

    override suspend fun getConsoleStatus(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      okJson(statusJson)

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

    override suspend fun getAgentSettings(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      agentSettingsGetHandler(session)

    override suspend fun putModelPoolSettings(
      session: SettingsSessionBinding,
      body: ByteArray,
    ): DisplaySettingsHttpResponse {
      val text = body.toString(StandardCharsets.UTF_8)
      agentSettingsPuts.add(text)
      return agentSettingsPutHandler(session, text)
    }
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
  fun restartConsentIsSessionBoundAndRecoveryVerifiesTheHostWithoutReapplying() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val port = ScriptedExtrasPort()
      val controller = SettingsConsoleExtrasController(scope, port)
      val offerId = "00000000-0000-4000-8000-000000000001"
      val server = "00000000-0000-4000-8000-000000000002"
      val operation = "00000000-0000-4000-8000-000000000003"
      val before = "00000000-0000-4000-8000-000000000004"
      val after = "00000000-0000-4000-8000-000000000005"
      val policy = """{"installation":"desktop-wsl","manager":"ready","requiresHostRestartAck":true,
        "block":null,"operationId":null,"offerId":"$offerId"}"""
      port.statusJson = """{"name":"PC","version":"1.0.0","updateAvailable":true,"latestVersion":"1.1.0","updatePolicy":$policy}"""
      controller.syncSession(session("home"))
      val stale = checkNotNull(controller.state.value.offer)
      controller.syncSession(session("home", gen = "2"))
      controller.applyUpdate(stale)
      assertTrue(port.providerRequests.isEmpty())

      var current = "1.0.0"
      val identity = """"operationId":"$operation","serverId":"$server","generation":"$before","executor":"manager",
        "fromVersion":"1.0.0","targetVersion":"1.1.0","startedAt":"2026-01-01T00:00:00Z""""
      var offline = true
      port.providerHandler = { request ->
        when (request.path) {
          "/api/v1/contract" -> okJson("""{"contract":{"major":2,"minor":2},"capabilities":["console-update-v1"],
            "server":{"id":"$server","version":"$current"}}""")
          "/api/v1/updates/apply" -> DisplaySettingsHttpResponse(409, """{"error":"update_already_in_progress",
            "operation":{$identity,"step":"stopping","stop":"requested","revision":2}}""".encodeToByteArray())
          "/api/v1/updates/progress?operationId=$operation" -> {
            if (offline) throw java.io.IOException()
            okJson("""{"state":"completed","operation":{$identity,"step":"completed","stop":"confirmed",
              "revision":4,"observedVersion":"1.1.0","observedGeneration":"$after"}}""")
          }
          else -> error("Unexpected update request")
        }
      }
      val confirmed = checkNotNull(controller.state.value.offer)
      controller.applyUpdate(confirmed)
      controller.applyUpdate(confirmed)
      assertEquals("reconnecting", controller.state.value.updateProgress?.step)
      assertNull(controller.state.value.updateCheckError)
      controller.syncSession(null)
      offline = false
      controller.syncSession(session("home", gen = "3"))
      // A successful worker report alone must not mark a still-old Console as updated.
      assertEquals("unconfirmed", controller.state.value.updateProgress?.step)
      current = "1.1.0"
      port.statusJson = """{"name":"PC","version":"$current","updateAvailable":false,"updatePolicy":$policy}"""
      controller.checkForUpdates()
      assertEquals("completed", controller.state.value.updateProgress?.step)
      assertEquals(current, controller.state.value.consoleStatus?.version)
      val body = JSONObject(port.providerRequests.single { it.first == "POST /api/v1/updates/apply" }.second)
      assertEquals(offerId, body.getString("offerId"))
      assertTrue(body.getBoolean("acknowledgeHostRestart"))
      assertNotNull(java.util.UUID.fromString(body.getString("requestId")))
    } finally {
      scope.cancel()
    }
  }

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

  @Test
  fun routingPoolCodecEnforcesSingleKeyWireContractAndVisibility() {
    val raw = """
      {
        "modelPool": {
          "models": [
            {"id": "codex--sol", "fast": true},
            {"id": "claude--opus", "efforts": ["low", "medium", "high"], "speed": "ultrafast"}
          ],
          "providerPriority": ["codex"]
        },
        "modelCatalog": {
          "providers": [
            {
              "id": "codex",
              "models": [
                {"id": "codex--sol", "name": "Sol", "fast": true, "ultrafast": false, "effort": {"levels": ["low", "medium", "high"]}}
              ]
            },
            {
              "id": "claude",
              "models": [
                {"id": "claude--opus", "name": "Opus", "fast": false, "ultrafast": false, "effort": {"levels": ["low", "medium", "high", "max"]}}
              ]
            }
          ]
        },
        "modelLogin": {
          "claude": "not_connected",
          "codex": "signed_out",
          "antigravity": "not_connected",
          "anthropic": null
        }
      }
    """.trimIndent()

    val decoded = SettingsRoutingPoolCodec.decodeAgentSettings(200, raw.toByteArray(StandardCharsets.UTF_8))
    // Providers are ordered claude -> codex -> antigravity -> anthropic.
    assertEquals(listOf("claude", "codex"), decoded.catalogProviders.map { it.id })
    // Legacy fast:true decodes to FAST.
    assertEquals(RoutingPoolSpeed.FAST, decoded.modelPool.models[0].speed)
    // Visibility: claude not_connected is visible; codex signed_out and antigravity not_connected are hidden; null is visible.
    assertTrue(decoded.isProviderVisible("claude"))
    assertFalse(decoded.isProviderVisible("codex"))
    assertFalse(decoded.isProviderVisible("antigravity"))
    assertTrue(decoded.isProviderVisible("anthropic"))

    val catalogById = decoded.catalogProviders.flatMap { it.models }.associateBy { it.id }
    val encoded = SettingsRoutingPoolCodec.encodeModelPoolPatch(decoded.modelPool, catalogById)
      .toString(StandardCharsets.UTF_8)
    val root = JSONObject(encoded)
    assertEquals(1, root.length())
    val pool = root.getJSONObject("modelPool")
    val models = pool.getJSONArray("models")
    val sol = models.getJSONObject(0)
    assertEquals("fast", sol.getString("speed"))
    assertFalse("Legacy fast key must never be emitted", sol.has("fast"))
    assertFalse("Full ladder efforts must be omitted", sol.has("efforts"))
    val opus = models.getJSONObject(1)
    assertFalse("Unsupported ultrafast must be omitted", opus.has("speed"))
    assertEquals(3, opus.getJSONArray("efforts").length())

    // Empty pool sends models: [] (never modelPool: null).
    val emptyRoot = JSONObject(
      SettingsRoutingPoolCodec.encodeModelPoolPatch(RoutingPoolSelection()).toString(StandardCharsets.UTF_8),
    )
    assertEquals(1, emptyRoot.length())
    assertFalse(emptyRoot.isNull("modelPool"))
    assertEquals(0, emptyRoot.getJSONObject("modelPool").getJSONArray("models").length())
    assertEquals(0, emptyRoot.getJSONObject("modelPool").getJSONArray("providerPriority").length())
  }

  @Test
  fun routingPoolMutationsCoverAddRemoveEffortsSpeedPriorityAndOrder() {
    val opus = RoutingCatalogModel("claude--opus", "Opus", fastSupported = true, ultrafastSupported = true, effortLevels = listOf("low", "medium", "high", "max"))
    val sonnet = RoutingCatalogModel("claude--sonnet", "Sonnet", fastSupported = false, ultrafastSupported = false, effortLevels = listOf("low", "medium", "high"))
    val sol = RoutingCatalogModel("codex--sol", "Sol", effortLevels = listOf("low", "medium", "high"))
    val providerOf: (String) -> String? = { it.substringBefore("--") }

    // Add defaults efforts up to high; omitted when high is the top of the ladder.
    var pool = RoutingPoolSelection()
    pool = RoutingPoolMutator.addModel(pool, opus)
    pool = RoutingPoolMutator.addModel(pool, sol)
    pool = RoutingPoolMutator.addModel(pool, sonnet)
    assertEquals(listOf("low", "medium", "high"), pool.models[0].efforts)
    assertNull(pool.models[2].efforts)

    // Toggle effort: base efforts locked; turning on max collapses to null (full ladder); turning off high leaves low/medium.
    pool = RoutingPoolMutator.toggleEffort(pool, opus.id, "low", opus.effortLevels)
    assertEquals(listOf("low", "medium", "high"), pool.models[0].efforts)
    pool = RoutingPoolMutator.toggleEffort(pool, opus.id, "max", opus.effortLevels)
    assertNull(pool.models[0].efforts)
    pool = RoutingPoolMutator.toggleEffort(pool, opus.id, "max", opus.effortLevels)
    pool = RoutingPoolMutator.toggleEffort(pool, opus.id, "high", opus.effortLevels)
    assertEquals(listOf("low", "medium"), pool.models[0].efforts)

    // Speed selection rejects unsupported speeds and accepts supported ones.
    pool = RoutingPoolMutator.selectSpeed(pool, sonnet.id, RoutingPoolSpeed.FAST, fastSupported = false, ultrafastSupported = false)
    assertEquals(RoutingPoolSpeed.STANDARD, pool.models[2].speed)
    pool = RoutingPoolMutator.selectSpeed(pool, opus.id, RoutingPoolSpeed.ULTRAFAST, fastSupported = true, ultrafastSupported = true)
    assertEquals(RoutingPoolSpeed.ULTRAFAST, pool.models[0].speed)

    // Move within provider swaps only that provider's entries while keeping other providers in place.
    pool = RoutingPoolMutator.moveModelWithinProvider(pool, sonnet.id, RoutingPoolMoveDirection.UP, providerOf)
    assertEquals(listOf("claude--sonnet", "codex--sol", "claude--opus"), pool.models.map { it.id })

    // Priority toggle and auto-removal when last model of a provider is removed.
    pool = RoutingPoolMutator.toggleProviderPriority(pool, "claude")
    pool = RoutingPoolMutator.toggleProviderPriority(pool, "codex")
    assertEquals(listOf("claude", "codex"), pool.providerPriority)
    pool = RoutingPoolMutator.removeModel(pool, opus.id, providerOf)
    assertEquals(listOf("claude", "codex"), pool.providerPriority)
    pool = RoutingPoolMutator.removeModel(pool, sonnet.id, providerOf)
    assertEquals(listOf("codex"), pool.providerPriority)
  }

  @Test
  fun routingPoolControllerBlocksWritesOnReadOnlySession() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val port = ScriptedExtrasPort()
      val payload = """
        {
          "modelPool": {"models": [{"id": "claude--opus"}], "providerPriority": ["claude"]},
          "modelCatalog": {
            "providers": [
              {"id": "claude", "models": [{"id": "claude--opus", "name": "Opus", "fast": true, "effort": {"levels": ["low", "medium", "high", "max"]}}]}
            ]
          },
          "modelLogin": {"claude": "ok"}
        }
      """.trimIndent()
      port.agentSettingsGetHandler = { _ -> okJson(payload) }
      val controller = SettingsConsoleExtrasController(scope, port)

      controller.syncSession(session("A", gen = "ro", readOnly = true))
      controller.loadAgentSettings()
      assertTrue(controller.state.value.isReadOnlySession)
      assertFalse(controller.state.value.canWriteSession)
      assertNotNull(controller.state.value.agentSettings)

      controller.removePoolModel("claude--opus")
      controller.togglePoolEffort("claude--opus", "max")
      controller.selectPoolSpeed("claude--opus", RoutingPoolSpeed.FAST)
      controller.togglePoolProviderPriority("claude")
      controller.saveCompactCeiling(CompactCeiling.Late)
      assertTrue(port.agentSettingsPuts.isEmpty())

      // Sign-in, keys, consent and budgets are writes too.
      val connections = controller.connections
      connections.saveAnthropicKey("sk-read-only")
      connections.deleteAnthropicKey()
      connections.startLogin(SettingsAccountProvider.CLAUDE, SettingsLoginIntent.Primary)
      connections.logoutCodexAccount("acct-a")
      controller.saveBudget("20") { }
      assertTrue(port.providerRequests.isEmpty())
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun routingPoolEditsShowAtOnceUndoInPlaceAndRollBackWhenSavingFails() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      fun settingsJson(pool: String) = """
        {"modelPool": $pool, "modelLogin": {}, "modelCatalog": {"providers": [
          {"id": "claude", "models": [{"id": "claude--opus", "name": "Opus"}, {"id": "claude--sonnet", "name": "Sonnet"}]},
          {"id": "codex", "models": [{"id": "codex--sol", "name": "Sol"}]}
        ]}}
      """.trimIndent()
      val port = ScriptedExtrasPort()
      port.agentSettingsGetHandler = { _ ->
        okJson(settingsJson("""{"models":[{"id":"codex--sol"},{"id":"claude--opus"}],"providerPriority":["codex","claude"]}"""))
      }
      val gates = List(2) { CompletableDeferred<Unit>() }
      port.agentSettingsPutHandler = { _, body ->
        gates.getOrNull(port.agentSettingsPuts.size - 1)?.await()
        okJson(settingsJson(JSONObject(body).getJSONObject("modelPool").toString()))
      }
      val controller = SettingsConsoleExtrasController(scope, port)
      controller.syncSession(session("A"))
      controller.loadAgentSettings()
      fun pool() = controller.state.value.agentSettings!!.modelPool

      // The removal shows before Console answers. Undoing it during that save restores place and priority.
      controller.removePoolModel("codex--sol")
      assertEquals(listOf("claude--opus"), pool().models.map { it.id })
      assertEquals("Sol", controller.state.value.routingPoolUndo?.modelName)
      controller.undoPoolRemoval()
      assertEquals(1, port.agentSettingsPuts.size)
      gates[0].complete(Unit)
      assertEquals("The restored pool is saved after the first save", 2, port.agentSettingsPuts.size)
      assertEquals(listOf("codex--sol", "claude--opus"), pool().models.map { it.id })
      gates[1].complete(Unit)
      assertEquals(listOf("codex--sol", "claude--opus"), pool().models.map { it.id })
      assertEquals(listOf("codex", "claude"), pool().providerPriority)
      assertFalse(controller.state.value.routingPoolSaving)

      // A refused save returns to the confirmed pool and withdraws the undo that would resend it.
      port.agentSettingsPutHandler = { _, _ -> DisplaySettingsHttpResponse(503, """{"error":"busy"}""".toByteArray()) }
      controller.removePoolModel("claude--opus")
      assertEquals(listOf("codex--sol", "claude--opus"), pool().models.map { it.id })
      assertNull(controller.state.value.routingPoolUndo)
      assertNotNull(controller.state.value.routingPoolSaveError)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun unifiedRefreshKeepsTheNewestAntigravityReadAndHidesConsoleHiddenWindows() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      fun summaryJson(used: Int) = """
        {"providers": {"antigravity": {"status": "ok", "fetchedAt": 1, "windows": [
          {"id": "weekly", "scope": "pool:gemini-models", "label": "Gemini Models - Weekly", "usedPercent": $used},
          {"id": "weekly", "scope": "pool:claude-and-gpt-models", "label": "Claude and GPT models - Weekly", "usedPercent": 99}
        ]}}}
      """.trimIndent()
      val port = ScriptedExtrasPort()
      port.quotaHandler = { _, _ -> okJson(summaryJson(used = 10)) }
      val controller = SettingsConsoleExtrasController(scope, port)
      controller.syncSession(session("A"))

      val slowSummary = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.quotaHandler = { _, _ -> slowSummary.await() }
      port.antigravityHandler = { _ ->
        okJson(JSONObject(summaryJson(used = 72)).getJSONObject("providers").getJSONObject("antigravity").toString())
      }
      controller.refreshUsage()
      assertEquals(listOf(false, true), port.quotaGets)
      assertEquals(1, port.antigravityRefreshes)
      // The summary started before the manual read finished, so its older Antigravity value must not win.
      slowSummary.complete(okJson(summaryJson(used = 10)))

      val stored = controller.state.value.quotaSummary!!.provider("antigravity")!!
      assertEquals(2, stored.windows.size)
      assertEquals(listOf(72.0), SettingsQuotaRules.displayed(stored).windows.map { it.usedPercent })
      assertEquals(ProviderQuotaBadge(72, QuotaSeverity.WARNING), SettingsQuotaRules.badge(stored))
      assertFalse(controller.state.value.quotaBusy)

      // A provider change drops a manual read in flight without leaving the screen busy.
      port.quotaHandler = { _, _ -> okJson(summaryJson(used = 10)) }
      port.antigravityHandler = { _ -> CompletableDeferred<DisplaySettingsHttpResponse>().await() }
      controller.refreshUsage()
      assertTrue(controller.state.value.antigravityRefreshing)
      port.providerHandler = { okJson("""{"state":{"providers":[{"provider":"anthropic","signedIn":true}]}}""") }
      controller.connections.saveAnthropicKey("sk-new")
      assertEquals(true, controller.connections.state.value.anthropicSignedIn)
      assertFalse(controller.state.value.quotaBusy)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun providerSignInSendsEachSecretOnceKeepsNoneAndOpensOnlyHttpsPages() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val key = "sk-ant-secret"
      val code = "abc#def"
      val port = ScriptedExtrasPort()
      val controller = SettingsConsoleExtrasController(scope, port)
      val connections = controller.connections
      controller.syncSession(session("A"))

      // Console echoing the key in an error must not put it on screen.
      var sentBody: ByteArray? = null
      port.providerHandler = { request ->
        assertFalse(request.toString().contains(key))
        sentBody = request.body
        DisplaySettingsHttpResponse(400, """{"error":"bad $key","status":"unauthorized"}""".toByteArray())
      }
      connections.saveAnthropicKey(" $key ")
      assertEquals(
        listOf("PUT /api/v1/model-auth/providers/anthropic" to """{"apiKey":"$key"}"""),
        port.providerRequests,
      )
      assertEquals(SettingsApiKeyError.REJECTED, connections.state.value.apiKeyError)
      assertFalse(connections.state.value.toString().contains(key))
      assertTrue("The encoded key must not outlive its request", sentBody!!.all { it == 0.toByte() })

      // A page that is not https never becomes something a person can open.
      val expiresAt = System.currentTimeMillis() + 60_000L
      fun startJson(url: String) =
        """{"loginId":"login-1","userCode":"","verificationUri":"$url","expiresAt":$expiresAt,"interval":1}"""
      port.providerHandler = { okJson(startJson("http://claude.ai/oauth")) }
      connections.startLogin(SettingsAccountProvider.CLAUDE, SettingsLoginIntent.Primary)
      assertTrue(connections.state.value.login(SettingsAccountProvider.CLAUDE) is SettingsLoginState.Failed)
      assertNull(safeHttpsUrl("intent://claude.ai#Intent;scheme=https;end"))
      assertNull(safeHttpsUrl("https://claude.ai@evil.example/"))

      port.providerHandler = { request ->
        when {
          request.path.endsWith("/start") -> okJson(startJson("https://claude.ai/oauth"))
          request.path.endsWith("/paste") -> DisplaySettingsHttpResponse(400, """{"error":"invalid_code"}""".toByteArray())
          else -> okJson("""{"state":"cancelled"}""")
        }
      }
      connections.startLogin(SettingsAccountProvider.CLAUDE, SettingsLoginIntent.Add)
      connections.submitClaudeCode(code)
      assertEquals("POST /api/v1/quota/claude/paste", port.providerRequests.last().first)
      assertEquals(SettingsPasteError.INVALID, connections.state.value.pasteError)
      assertFalse(connections.state.value.toString().contains(code))

      // Ending the session drops the login instead of carrying it to the next Console.
      controller.syncSession(session("B"))
      assertEquals(SettingsProviderConnectionsState(), connections.state.value)
    } finally {
      scope.cancel()
    }
  }

  private inner class CombinedDisplayExtrasPort : DisplaySettingsPort, SettingsConsoleExtrasPort {
    val puts = mutableListOf<RecordedPut>()
    var getHandler: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse = {
      okJson("""{"language":"ko","lightMotion":false,"experiments":{"admiral":false}}""")
    }
    var putHandler: suspend (SettingsSessionBinding, String) -> DisplaySettingsHttpResponse = { _, body ->
      okJson("""{"state":$body}""")
    }
    var consoleStatusHandler: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse = {
      okJson("""{"name":"deck","version":"0.43.0","channel":"canary","port":47470,"updateAvailable":false}""")
    }
    var updateCheckHandler: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse = {
      okJson("""{"updateAvailable":true,"latestVersion":"0.44.0"}""")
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

    override suspend fun getConsoleStatus(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      consoleStatusHandler(session)

    override suspend fun checkConsoleUpdates(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      updateCheckHandler(session)

    override suspend fun getQuotaSummary(session: SettingsSessionBinding, force: Boolean): DisplaySettingsHttpResponse =
      okJson("""{"providers":{}}""")

    override suspend fun refreshAntigravityQuota(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      okJson("""{"ok":true}""")

    override suspend fun selectCodexAccount(session: SettingsSessionBinding, accountId: String): DisplaySettingsHttpResponse =
      okJson("""{"providers":{}}""")

    override suspend fun getModelRoster(session: SettingsSessionBinding, target: String): DisplaySettingsHttpResponse =
      okJson("""{"roster":[]}""")

    override suspend fun getReleaseNotes(session: SettingsSessionBinding, locale: String): DisplaySettingsHttpResponse =
      okJson("""{"notes":[]}""")

    override suspend fun getAgentSettings(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
      okJson("""{"modelPool":null,"modelCatalog":{"providers":[]},"modelLogin":{}}""")

    override suspend fun putModelPoolSettings(session: SettingsSessionBinding, body: ByteArray): DisplaySettingsHttpResponse =
      okJson("""{"modelPool":{"models":[],"providerPriority":[]},"modelCatalog":{"providers":[]},"modelLogin":{}}""")
  }

  @Test
  fun confirmedLanguageCachesOnlyConfirmedValuesAndAutoTracksDeviceLocale() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      // Cold launch immediately applies persisted confirmed language before any server response.
      val store = FakeAppearanceStore(confirmedLanguage = DisplayLanguagePreference.KO)
      val port = ScriptedDisplayPort()
      val coordinator = SettingsCoordinator(
        scope = scope,
        appearanceStore = store,
        displaySettingsPort = port,
        initialDeviceLocaleTag = "en-US",
        initialOwnerContext = DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = session("A"),
        ),
      )
      assertEquals(ResolvedLanguage.KO, coordinator.state.value.resolvedLanguage)

      // Server GET confirms "ko".
      port.getHandler = { okJson("""{"language":"ko","lightMotion":false}""") }
      coordinator.loadDisplaySettings()?.join()
      assertEquals(DisplayLanguagePreference.KO, store.loadConfirmedLanguage())

      // Optimistic in-flight edit to EN must NOT persist before confirmation.
      val gate = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.putHandler = { _, _ -> gate.await() }
      assertTrue(coordinator.setLanguage(DisplayLanguagePreference.EN))
      assertEquals(DisplayLanguagePreference.KO, store.loadConfirmedLanguage())

      // Failed PUT rolls back and preserves the previously confirmed KO cache.
      gate.complete(DisplaySettingsHttpResponse(503, """{"error":"busy"}""".toByteArray()))
      assertEquals(DisplayLanguagePreference.KO, store.loadConfirmedLanguage())
      assertEquals(ResolvedLanguage.KO, coordinator.state.value.resolvedLanguage)

      // Confirmed PUT to EN persists EN.
      port.putHandler = { _, _ -> okJson("""{"state":{"language":"en"}}""") }
      assertTrue(coordinator.setLanguage(DisplayLanguagePreference.EN))
      assertEquals(DisplayLanguagePreference.EN, store.loadConfirmedLanguage())
      assertEquals(ResolvedLanguage.EN, coordinator.state.value.resolvedLanguage)

      // Confirmed PUT to AUTO persists AUTO and resolves live against device locale on cold launch.
      port.putHandler = { _, _ -> okJson("""{"state":{"language":"auto"}}""") }
      assertTrue(coordinator.setLanguage(DisplayLanguagePreference.AUTO))
      assertEquals(DisplayLanguagePreference.AUTO, store.loadConfirmedLanguage())

      val coldAfterAuto = SettingsCoordinator(
        scope = scope,
        appearanceStore = store,
        displaySettingsPort = port,
        initialDeviceLocaleTag = "ko-KR",
      )
      assertEquals(ResolvedLanguage.KO, coldAfterAuto.state.value.resolvedLanguage)
      coldAfterAuto.updateDeviceLocaleTag("en-US")
      assertEquals(ResolvedLanguage.EN, coldAfterAuto.state.value.resolvedLanguage)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun monitoringSessionOpensSettingsForDeviceAppearanceAndHelpWithSingleDisplayNote() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val port = CombinedDisplayExtrasPort()
      val monitoring = session("A", grade = "monitoring", readOnly = true)
      val coordinator = SettingsCoordinator(
        scope = scope,
        appearanceStore = FakeAppearanceStore(),
        displaySettingsPort = port,
        initialDeviceLocaleTag = "ko-KR",
        initialOwnerContext = DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = monitoring,
        ),
        initialRegistry = SettingsRegistry(registrationVersion = 1L, rootEnabled = true),
      )

      // More ports allow opening root Settings in monitoring sessions without exposing protected cards.
      val provider = SettingsMoreProvider(coordinator, captureReturnOrigin = { null }, onReturnToSplitMenu = {})
      val ports = provider.buildPortsForSession(
        expectedSessionKey = monitoring.sessionGeneration,
        expectedSessionId = 1L,
        requestedSessionKey = monitoring.sessionGeneration,
        requestedSessionId = 1L,
        activeSession = monitoring,
      )
      assertNotNull(ports)
      assertNotNull(ports?.settings)
      assertTrue(ports?.settings?.sections.orEmpty().isEmpty())
      assertFalse(ports?.settings?.requiresFullSession ?: true)

      val moreSnapshot = com.dotobokuri.fleet.nativeapp.more.MoreHomePortsBridge.buildSessionSnapshot(
        activeConsoleId = monitoring.consoleId,
        accountKey = monitoring.accountKey,
        sessionValid = true,
        accessGrade = "monitoring",
        isLiveConnection = true,
        selectedCommodoreId = null,
        ports = ports,
      )
      val moreRegs = com.dotobokuri.fleet.nativeapp.more.MoreHomePortsBridge.buildRegistrations(
        ports,
        com.dotobokuri.fleet.nativeapp.more.MoreNavigationController(),
      )
      val moreProj = com.dotobokuri.fleet.nativeapp.more.MoreProjection.projectMoreSurface(
        session = moreSnapshot,
        registrations = moreRegs,
        counts = com.dotobokuri.fleet.nativeapp.more.MoreLiveCounts(),
        strings = com.dotobokuri.fleet.nativeapp.more.MoreStrings.KO,
        isSplit = false,
      )
      assertTrue(moreProj.showSettingsButton)
      assertTrue(moreProj.cards.isEmpty())

      // Settings list enables device appearance + help, locks display rows with one group note, hides full-only sections.
      val projected = coordinator.projectList()
      val allRowIds = projected.groups.flatMap { it.rows }.map { it.id }
      assertTrue(SettingsCoordinator.ROW_ID_COLOR_MODE in allRowIds)
      assertTrue(SettingsCoordinator.ROW_ID_FONT_SCALE in allRowIds)
      assertTrue("help" in allRowIds)
      assertFalse("experiments" in allRowIds)
      assertFalse("version" in allRowIds)
      assertFalse(SettingsMoreProvider.SECTION_MODELS_ID in allRowIds)
      assertFalse(SettingsMoreProvider.SECTION_USAGE_ID in allRowIds)

      val displayGroup = projected.groups.first { it.key == "display" }
      assertTrue(!displayGroup.note.isNullOrBlank())
      assertTrue(displayGroup.rows.filterIsInstance<ProjectedSettingsRow.ChoiceRow>().all { !it.enabled })
      assertTrue(displayGroup.rows.filterIsInstance<ProjectedSettingsRow.ToggleRow>().all { !it.enabled })

      // Device appearance and Help work in monitoring mode without touching server endpoints.
      assertTrue(coordinator.openSettingsRoot())
      assertTrue(coordinator.setColorMode(DeviceColorMode.DARK))
      assertTrue(coordinator.setFontScale(DeviceFontScale.LARGE))
      assertTrue(coordinator.openSettingsSection("help", openedFromList = true))
      assertEquals("help", coordinator.state.value.phoneActiveSectionId)
      assertTrue(port.puts.isEmpty())
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun builtInExperimentsSearchToggleAndQuietReconnectRefresh() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val port = CombinedDisplayExtrasPort()
      val active = session("A")
      val confirmedAdmiral = mutableListOf<Boolean>()
      val coordinator = SettingsCoordinator(
        scope = scope,
        appearanceStore = FakeAppearanceStore(),
        displaySettingsPort = port,
        initialDeviceLocaleTag = "ko-KR",
        initialOwnerContext = DisplaySettingsOwnerContext(
          homeRegistration = HomeRegistrationState.NoHomeRegistered,
          activeSession = active,
        ),
        initialRegistry = SettingsRegistry(registrationVersion = 1L, rootEnabled = true),
        mobileAppVersion = "0.43.0",
        onAdmiralExperimentConfirmed = { confirmedAdmiral.add(it) },
      )
      coordinator.extrasController?.syncSession(active)
      coordinator.loadDisplaySettings()?.join()

      // Experiments section lives in USE group and matches 2-token KO/EN and single-token Admiral queries.
      for (query in listOf("실험 제독", "Experiments Admiral", "Admiral")) {
        coordinator.updateSearchQuery(query)
        val projected = coordinator.projectList()
        assertTrue("Expected match for '$query'", projected.hasAnyResult)
        val useGroup = projected.groups.firstOrNull { it.key == "use" }
        assertNotNull("Expected USE group for '$query'", useGroup)
        assertTrue(useGroup!!.rows.any { it.id == "experiments" })
      }
      coordinator.clearSearchQuery()

      // Toggle Admiral via SettingsCoordinator updates state and notifies confirmed callback.
      assertTrue(coordinator.setAdmiralExperiment(true))
      assertEquals(listOf(false, true), confirmedAdmiral)
      assertEquals(true, coordinator.state.value.serverDisplaySettings?.admiralExperiment)

      // Remote event updates Admiral state without clobbering.
      coordinator.applyRemoteAdmiralExperiment(false)
      assertEquals(false, coordinator.state.value.serverDisplaySettings?.admiralExperiment)

      // Reconnect quiet refresh updates only Admiral without overwriting other settings or surfacing loadError.
      port.getHandler = { okJson("""{"language":"en","lightMotion":true,"experiments":{"admiral":true}}""") }
      coordinator.refreshAdmiralExperimentQuietly()?.join()
      assertEquals(true, coordinator.state.value.serverDisplaySettings?.admiralExperiment)
      assertEquals(DisplayLanguagePreference.KO, coordinator.state.value.serverDisplaySettings?.language)
      assertEquals(false, coordinator.state.value.serverDisplaySettings?.lightMotion)
      assertNull(coordinator.state.value.loadError)

      // Failed reconnect quiet refresh preserves existing settings and keeps loadError null.
      port.getHandler = {
        DisplaySettingsHttpResponse(503, """{"error":"offline"}""".toByteArray(StandardCharsets.UTF_8))
      }
      coordinator.refreshAdmiralExperimentQuietly()?.join()
      assertEquals(true, coordinator.state.value.serverDisplaySettings?.admiralExperiment)
      assertNull(coordinator.state.value.loadError)

      // In-flight Admiral save must not be clobbered by a reconnect refresh.
      val saveGate = CompletableDeferred<DisplaySettingsHttpResponse>()
      port.putHandler = { _, _ -> saveGate.await() }
      port.getHandler = { okJson("""{"language":"ko","lightMotion":false,"experiments":{"admiral":true}}""") }
      assertTrue(coordinator.setAdmiralExperiment(false))
      assertNull(coordinator.refreshAdmiralExperimentQuietly())
      saveGate.complete(okJson("""{"state":{"experiments":{"admiral":false}}}"""))
      assertEquals(false, coordinator.state.value.serverDisplaySettings?.admiralExperiment)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun modelQuotaRestingMatchesConsoleModelScopeRules() {
    val rosterJson = """
      {
        "roster": [
          {
            "id": "antigravity",
            "label": "Antigravity",
            "rows": [
              {"id": "agy-pro", "label": "Gemini 3 Pro", "launch": {"model": "antigravity--gemini-3-pro"}, "quotaScopes": ["pool:gemini-3-pro"]},
              {"id": "agy-flash", "label": "Gemini 3 Flash", "launch": {"model": "antigravity--gemini-3-flash"}, "quotaScopes": ["pool:gemini-3-flash"]}
            ]
          }
        ]
      }
    """.trimIndent()
    val groups = SettingsConsoleExtrasCodec.decodeModelRoster(200, rosterJson.toByteArray(StandardCharsets.UTF_8))
    val proScopes = SettingsQuotaRules.quotaScopesForModel("antigravity--gemini-3-pro", groups)
    val flashScopes = SettingsQuotaRules.quotaScopesForModel("antigravity--gemini-3-flash", groups)
    assertEquals(listOf("pool:gemini-3-pro"), proScopes)
    assertEquals(listOf("pool:gemini-3-flash"), flashScopes)

    // 1. Unscoped critical window (e.g., Claude 64% critical) rests the model
    val claudeCritical = SettingsQuotaProvider(
      id = "claude",
      status = "ok",
      windows = listOf(
        SettingsQuotaWindow(
          id = "session",
          windowId = "session",
          scope = null,
          label = "5h",
          usedPercent = 64.0,
          resetsAt = null,
          pressure = "critical",
        ),
      ),
    )
    assertTrue(SettingsQuotaRules.isModelResting(claudeCritical, null))

    // 2. Scoped critical window rests only matching models; aggregate & unmeasured windows do not bind
    val agyScoped = SettingsQuotaProvider(
      id = "antigravity",
      status = "ok",
      windows = listOf(
        SettingsQuotaWindow(id = "agg", windowId = "agg", scope = null, label = "All", usedPercent = 99.0, resetsAt = null, pressure = "critical", isAggregate = true),
        SettingsQuotaWindow(id = "unmeasured", windowId = "u", scope = "pool:gemini-3-flash", label = "Flash", usedPercent = null, resetsAt = null, pressure = "critical"),
        SettingsQuotaWindow(id = "pro", windowId = "pro", scope = "pool:gemini-3-pro", label = "Pro", usedPercent = 76.0, resetsAt = null, pressure = "critical"),
        SettingsQuotaWindow(id = "flash", windowId = "flash", scope = "pool:gemini-3-flash", label = "Flash", usedPercent = 40.0, resetsAt = null, pressure = "ok"),
      ),
    )
    assertTrue(SettingsQuotaRules.isModelResting(agyScoped, proScopes))
    assertFalse(SettingsQuotaRules.isModelResting(agyScoped, flashScopes))
    assertFalse(SettingsQuotaRules.isModelResting(agyScoped, null))

    // 3. Console pressure "ok" wins even at 95% (no 95% override); missing pressure uses 90% critical threshold
    val okAt95 = SettingsQuotaProvider(
      id = "codex",
      status = "stale",
      windows = listOf(SettingsQuotaWindow(id = "w", windowId = "w", scope = null, label = "Weekly", usedPercent = 95.0, resetsAt = null, pressure = "ok")),
    )
    assertFalse(SettingsQuotaRules.isModelResting(okAt95, null))

    val nilAt90 = SettingsQuotaProvider(
      id = "codex",
      status = "ok",
      windows = listOf(SettingsQuotaWindow(id = "w", windowId = "w", scope = null, label = "Weekly", usedPercent = 90.0, resetsAt = null, pressure = null)),
    )
    assertTrue(SettingsQuotaRules.isModelResting(nilAt90, null))

    val nilAt89 = SettingsQuotaProvider(
      id = "codex",
      status = "ok",
      windows = listOf(SettingsQuotaWindow(id = "w", windowId = "w", scope = null, label = "Weekly", usedPercent = 89.0, resetsAt = null, pressure = null)),
    )
    assertFalse(SettingsQuotaRules.isModelResting(nilAt89, null))

    // 4. Non-ok/stale provider status never rests
    val errored = SettingsQuotaProvider(
      id = "claude",
      status = "error",
      windows = listOf(SettingsQuotaWindow(id = "w", windowId = "w", scope = null, label = "5h", usedPercent = 100.0, resetsAt = null, pressure = "critical")),
    )
    assertFalse(SettingsQuotaRules.isModelResting(errored, null))
  }
}
