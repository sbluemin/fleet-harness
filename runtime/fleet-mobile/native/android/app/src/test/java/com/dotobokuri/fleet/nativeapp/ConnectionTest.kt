package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsolePersistenceException
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionCoordinator
import com.dotobokuri.fleet.nativeapp.connections.ConsoleState
import com.dotobokuri.fleet.nativeapp.connections.ConsoleStore
import com.dotobokuri.fleet.nativeapp.connections.ConsoleStoreLoadResult
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.EncryptedFileConsoleStore
import com.dotobokuri.fleet.nativeapp.connections.PayloadCipher
import com.dotobokuri.fleet.nativeapp.connections.QrDecodeResult
import com.dotobokuri.fleet.nativeapp.connections.QrFrameDecoder
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import java.nio.ByteBuffer
import com.dotobokuri.fleet.nativeapp.connections.PersistedConsoleRecord
import com.dotobokuri.fleet.nativeapp.connections.PersistedConsoleSnapshot
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetCookiePolicy
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import com.dotobokuri.fleet.nativeapp.data.JoinResult
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

class ConnectionTest {

  private fun buildJoinLink(
    endpoint: String = "https://192.168.1.10:53201",
    token: String = "AbCdEfGhIjKlMnOpQrStUvWx",
    fingerprint: String = "A".repeat(64),
    label: String = "Console Alpha",
  ): String {
    val json = JSONObject()
      .put("v", 1)
      .put("endpoint", endpoint)
      .put("token", token)
      .put("fingerprint", fingerprint)
      .put("label", label)
      .toString()
    val code = Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray(Charsets.UTF_8))
    return "fleet://join?code=$code"
  }

  private fun cookiesFor(port: Int, session: String, pairing: String?): Map<String, String> = buildMap {
    put(FleetCookiePolicy.sessionName(port), session)
    if (pairing != null) put(FleetCookiePolicy.pairingName(port), pairing)
  }

  private fun awaitCondition(timeoutMs: Long = 3_000, predicate: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (System.currentTimeMillis() < deadline) {
      if (predicate()) return
      Thread.sleep(10)
    }
    assertTrue("Timed out waiting for condition", predicate())
  }

  private class JvmAesGcmCipher : PayloadCipher {
    private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val rng = SecureRandom()

    override fun encrypt(plaintext: ByteArray): ByteArray {
      val iv = ByteArray(12).also { rng.nextBytes(it) }
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
      val enc = cipher.doFinal(plaintext)
      return ByteArray(2 + iv.size + enc.size).also { out ->
        out[0] = 1
        out[1] = iv.size.toByte()
        System.arraycopy(iv, 0, out, 2, iv.size)
        System.arraycopy(enc, 0, out, 2 + iv.size, enc.size)
      }
    }

    override fun decrypt(ciphertext: ByteArray): ByteArray {
      val ivLen = ciphertext[1].toInt() and 0xFF
      val iv = ciphertext.copyOfRange(2, 2 + ivLen)
      val enc = ciphertext.copyOfRange(2 + ivLen, ciphertext.size)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      return cipher.doFinal(enc)
    }
  }

  private inner class FakeConsoleTransport(
    var onJoin: (SavedConsole, String?, String, Map<String, String>) -> JoinResult = { target, _, _, _ ->
      JoinResult(cookies = cookiesFor(target.port, "sess_1", "pair_1"), access = "full")
    },
    var onFetchCommodores: (SavedConsole, Map<String, String>) -> CommodoreListResult = { _, cookies ->
      CommodoreListResult(
        commodores = listOf(CommodoreItem(id = "c1", name = "Admiral", status = CommodoreStatus.IDLE)),
        cookies = cookies,
      )
    },
    var onFetchRoster: (SavedConsole, Map<String, String>) -> CommodoreListResult = { _, cookies ->
      CommodoreListResult(
        commodores = listOf(CommodoreItem(id = "r1", name = "Roster Admiral", status = CommodoreStatus.WORKING)),
        cookies = cookies,
      )
    },
    var onFetchAvatars: (SavedConsole, Map<String, String>) -> Map<String, AvatarLook> = { _, _ ->
      emptyMap()
    },
  ) : ConsoleTransport {
    var onPost: () -> ConsoleJSONResponse = { error("unexpected request") }
    override fun post(target: SavedConsole, cookies: Map<String, String>, route: ConsoleRoute,
                      body: ByteArray, clientSendId: UUID?, request: RequestLifetime) = onPost()

    override fun join(
      target: SavedConsole,
      token: String?,
      deviceName: String,
      existingCookies: Map<String, String>,
    ): JoinResult = onJoin(target, token, deviceName, existingCookies)

    override fun fetchCommodores(
      target: SavedConsole,
      cookies: Map<String, String>,
    ): CommodoreListResult = onFetchCommodores(target, cookies)

    override fun fetchRoster(
      target: SavedConsole,
      cookies: Map<String, String>,
    ): CommodoreListResult = onFetchRoster(target, cookies)

    override fun fetchAvatars(
      target: SavedConsole,
      cookies: Map<String, String>,
    ): Map<String, AvatarLook> = onFetchAvatars(target, cookies)
  }

  private class InMemoryConsoleStore(
    var snapshot: PersistedConsoleSnapshot = PersistedConsoleSnapshot(),
    var failSaves: Boolean = false,
  ) : ConsoleStore {
    override fun load(): ConsoleStoreLoadResult = ConsoleStoreLoadResult(snapshot)
    override fun save(snapshot: PersistedConsoleSnapshot) {
      if (failSaves) throw ConsolePersistenceException("disk_full")
      this.snapshot = snapshot
    }
  }

  @Test
  fun liveAndPhotoFramesAcceptOnlyFleetQrCodes() {
    fun decode(text: String): Pair<QrDecodeResult, QrDecodeResult> {
      val side = 512
      val stride = side + 8
      val qr = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, side, side)
      val pixels = IntArray(side * side)
      val luma = ByteArray(stride * side)
      for (y in 0 until side) for (x in 0 until side) {
        pixels[y * side + x] = if (qr[x, y]) 0xff000000.toInt() else -1
        luma[y * stride + x] = pixels[y * side + x].toByte()
      }
      return QrFrameDecoder.decodeYuvPlane(ByteBuffer.wrap(luma), side, side, stride, 1) to
        QrFrameDecoder.decodeRgbPixels(pixels, side, side)
    }
    val link = buildJoinLink()
    val (camera, photo) = decode(link)
    assertTrue(camera is QrDecodeResult.ValidAccessLink && camera.rawLink == link)
    assertTrue(photo is QrDecodeResult.ValidAccessLink && photo.rawLink == link)
    val invalid = decode("https://example.invalid/")
    assertTrue(invalid.first is QrDecodeResult.NotFleetCode && invalid.second is QrDecodeResult.NotFleetCode)
  }

  @Test
  fun encryptedStorePersistsOnlyOriginPinPairingAndRecoversFromCorruption() {
    val dir = Files.createTempDirectory("fleet_conn_store_test").toFile()
    try {
      val cipher = JvmAesGcmCipher()
      val store = EncryptedFileConsoleStore(dir, cipher)
      val record = PersistedConsoleRecord(
        id = "id-1",
        accountKey = "acc-1",
        origin = "https://192.168.1.10:53201",
        hostname = "192.168.1.10",
        port = 53201,
        label = "Home Console",
        fingerprint = "A".repeat(64),
        pairingCookie = "pair_secret_xyz",
        state = ConsoleState.READY,
        lastAccessGrade = ConsoleEntry.ACCESS_FULL,
      )
      store.save(PersistedConsoleSnapshot(listOf(record), lastActiveConsoleId = "id-1"))

      val rawBytes = File(dir, "fleet_consoles_v1.enc").readBytes()
      val rawText = String(rawBytes, Charsets.ISO_8859_1)
      assertFalse(rawText.contains("pair_secret_xyz"))
      assertFalse(rawText.contains("192.168.1.10"))

      val encodedJson = EncryptedFileConsoleStore.encodeSnapshot(
        PersistedConsoleSnapshot(listOf(record), lastActiveConsoleId = "id-1"),
      )
      assertFalse(encodedJson.contains("session"))
      assertFalse(encodedJson.contains("token"))

      val loaded = store.load()
      assertFalse(loaded.recoveredFromCorruptedStore)
      assertEquals(1, loaded.snapshot.consoles.size)
      assertEquals("id-1", loaded.snapshot.lastActiveConsoleId)
      assertEquals("acc-1", loaded.snapshot.consoles[0].accountKey)
      assertEquals("pair_secret_xyz", loaded.snapshot.consoles[0].pairingCookie)

      // Only failed authentication of the ciphertext warrants quarantine.
      rawBytes[rawBytes.lastIndex] = (rawBytes.last().toInt() xor 1).toByte()
      File(dir, "fleet_consoles_v1.enc").writeBytes(rawBytes)
      val recovered = store.load()
      assertTrue(recovered.recoveredFromCorruptedStore)
      assertTrue(recovered.snapshot.consoles.isEmpty())
      assertTrue(File(dir, "fleet_consoles_v1.enc.unreadable").exists())
    } finally {
      dir.deleteRecursively()
    }
  }

  @Test
  fun transientKeyFailurePreservesOriginalAndAllowsRetry() {
    val dir = Files.createTempDirectory("fleet_conn_store_retry").toFile()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      var locked = false
      val cipher = JvmAesGcmCipher()
      val store = EncryptedFileConsoleStore(dir, object : PayloadCipher by cipher {
        override fun decrypt(ciphertext: ByteArray): ByteArray {
          if (locked) throw java.security.KeyStoreException("temporarily unavailable")
          return cipher.decrypt(ciphertext)
        }
      })
      val transport = FakeConsoleTransport()
      fun coordinator() = ConsoleSessionCoordinator(scope, store, transport, { "TestDevice" },
        ioDispatcher = Dispatchers.Unconfined)
      val first = coordinator()
      first.initialize()
      first.connectWithLink(buildJoinLink(fingerprint = "A".repeat(64)))
      val account = (first.uiState.value as FleetUiState.Connected).accountKey
      first.clear()
      val file = dir.listFiles()!!.single()
      val original = file.readBytes()
      locked = true
      val retry = coordinator()
      retry.initialize()
      retry.connectWithLink(buildJoinLink(fingerprint = "B".repeat(64)))
      assertTrue((retry.uiState.value as FleetUiState.Disconnected).storageNotice != null)
      assertTrue(original.contentEquals(file.readBytes()))
      assertEquals(listOf(file), dir.listFiles()!!.toList())
      locked = false
      retry.initialize()
      assertEquals(account, (retry.uiState.value as FleetUiState.Connected).accountKey)
    } finally {
      scope.cancel()
      dir.deleteRecursively()
    }
  }

  @Test
  fun reuseRequiresOriginPortPinMatchAndPreservesAccountKeyAcrossRestart() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = InMemoryConsoleStore()
    val idCounter = AtomicInteger(0)
    val receivedCookies = mutableListOf<Map<String, String>>()
    val transport = FakeConsoleTransport(
      onJoin = { target, _, _, existingCookies ->
        receivedCookies.add(existingCookies)
        JoinResult(
          cookies = cookiesFor(target.port, "sess_${idCounter.get()}", "pair_${idCounter.get()}"),
          access = "full",
        )
      },
    )

    try {
      val coord1 = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        idGenerator = { "gen-${idCounter.incrementAndGet()}" },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord1.initialize()
      coord1.connectWithLink(buildJoinLink(fingerprint = "A".repeat(64)))
      awaitCondition { coord1.uiState.value is FleetUiState.Connected }

      val firstConnected = coord1.uiState.value as FleetUiState.Connected
      val originalId = firstConnected.activeConsoleId
      val originalAccountKey = firstConnected.accountKey
      val originalSessionKey = firstConnected.sessionKey
      coord1.showConsoleManager(true)
      coord1.selectConsole(originalId)
      assertEquals(firstConnected, coord1.uiState.value)
      assertTrue(firstConnected.session.isValid)
      assertEquals(1, receivedCookies.size)

      // Restart: accountKey must persist, sessionKey must change.
      val coord2 = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        idGenerator = { "gen-${idCounter.incrementAndGet()}" },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord2.initialize()
      awaitCondition { coord2.uiState.value is FleetUiState.Connected }
      val restarted = coord2.uiState.value as FleetUiState.Connected
      assertEquals(originalId, restarted.activeConsoleId)
      assertEquals(originalAccountKey, restarted.accountKey)
      assertNotEquals(originalSessionKey, restarted.sessionKey)

      // Re-pair same origin+port+pin: reuses id, sends existing pairing cookie, replaces accountKey & sessionKey.
      coord2.connectWithLink(buildJoinLink(fingerprint = "A".repeat(64), token = "NewToken1234567890"))
      awaitCondition {
        val st = coord2.uiState.value as? FleetUiState.Connected
        st != null && st.accountKey != originalAccountKey
      }
      val repaired = coord2.uiState.value as FleetUiState.Connected
      assertEquals(originalId, repaired.activeConsoleId)
      assertNotEquals(originalAccountKey, repaired.accountKey)
      assertNotEquals(restarted.sessionKey, repaired.sessionKey)
      assertTrue(receivedCookies.last().containsKey(FleetCookiePolicy.pairingName(53201)))

      // Pair same origin+port with DIFFERENT pin: must NOT send previous pairing cookie, creates separate console.
      coord2.connectWithLink(buildJoinLink(fingerprint = "B".repeat(64), token = "OtherPinToken123456"))
      awaitCondition {
        val st = coord2.uiState.value as? FleetUiState.Connected
        st != null && st.activeConsoleId != originalId
      }
      val differentPin = coord2.uiState.value as FleetUiState.Connected
      assertNotEquals(originalId, differentPin.activeConsoleId)
      assertEquals(2, differentPin.consoles.size)
      assertTrue(receivedCookies.last().isEmpty())
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun disconnectClosesLocallyAndDoesNotAutoAttachOnRestartUntilManualReopen() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = InMemoryConsoleStore()
    val joinCalls = AtomicInteger(0)
    val transport = FakeConsoleTransport(
      onJoin = { target, _, _, _ ->
        joinCalls.incrementAndGet()
        JoinResult(cookies = cookiesFor(target.port, "sess_1", "pair_1"), access = "full")
      },
    )

    try {
      val coord1 = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord1.initialize()
      coord1.connectWithLink(buildJoinLink())
      awaitCondition { coord1.uiState.value is FleetUiState.Connected }
      val consoleId = (coord1.uiState.value as FleetUiState.Connected).activeConsoleId

      coord1.disconnect()
      val afterDisconnect = coord1.uiState.value as FleetUiState.Disconnected
      assertEquals(ConsoleState.CLOSED, afterDisconnect.consoles.single().state)
      assertEquals(1, joinCalls.get())

      // Restart must NOT auto-attach to the CLOSED console.
      val coord2 = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord2.initialize()
      assertTrue(coord2.uiState.value is FleetUiState.Disconnected)
      assertEquals(1, joinCalls.get())

      // selectConsole on CLOSED refuses locally without contacting server.
      coord2.selectConsole(consoleId)
      assertTrue(coord2.uiState.value is FleetUiState.Disconnected)
      assertEquals(1, joinCalls.get())

      // Explicit manual reopen attaches and clears CLOSED -> READY.
      coord2.reopenConsole(consoleId)
      awaitCondition { coord2.uiState.value is FleetUiState.Connected }
      assertEquals(2, joinCalls.get())
      val reopened = coord2.uiState.value as FleetUiState.Connected
      assertEquals(ConsoleState.READY, reopened.consoles.single().state)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun sessionEndedClosesWithoutReauthWhileUnauthorizedReauthsOnceThenUnpairs() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = InMemoryConsoleStore()
    val joinCalls = AtomicInteger(0)
    val listCalls = AtomicInteger(0)
    var failMode = "none"

    val transport = FakeConsoleTransport(
      onJoin = { target, _, _, _ ->
        val n = joinCalls.incrementAndGet()
        if (failMode == "reauth_401") {
          throw FleetException(FleetErrorCode.UNAUTHORIZED, httpStatus = 401)
        }
        JoinResult(cookies = cookiesFor(target.port, "sess_$n", "pair_1"), access = "full")
      },
      onFetchCommodores = { _, cookies ->
        val n = listCalls.incrementAndGet()
        when (failMode) {
          "session_ended" -> throw FleetException(FleetErrorCode.SESSION_ENDED, httpStatus = 401)
          "unauth_once" -> {
            failMode = "none"
            throw FleetException(FleetErrorCode.UNAUTHORIZED, httpStatus = 401)
          }
          "reauth_401" -> throw FleetException(FleetErrorCode.UNAUTHORIZED, httpStatus = 401)
          else -> CommodoreListResult(
            commodores = listOf(CommodoreItem(id = "c$n", name = "Admiral $n", status = CommodoreStatus.IDLE)),
            cookies = cookies,
          )
        }
      },
    )

    try {
      val coord = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord.initialize()
      coord.connectWithLink(buildJoinLink())
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Connected
        st != null && !st.isRefreshing
      }
      val initialSessionKey = (coord.uiState.value as FleetUiState.Connected).sessionKey

      // Plain 401 on refresh -> single automatic re-auth succeeds with new sessionKey.
      failMode = "unauth_once"
      coord.refresh()
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Connected
        st != null && !st.isRefreshing && st.sessionKey != initialSessionKey
      }
      assertEquals(2, joinCalls.get())

      // 401 with reason (SESSION_ENDED) -> CLOSED immediately, NO auto-reauth, pairing cookie preserved.
      failMode = "session_ended"
      coord.refresh()
      awaitCondition { coord.uiState.value is FleetUiState.Disconnected }
      assertEquals(2, joinCalls.get())
      assertEquals(ConsoleState.CLOSED, store.snapshot.consoles.single().state)
      assertEquals("pair_1", store.snapshot.consoles.single().pairingCookie)

      // Manual reopen then plain 401 + re-auth 401 -> UNPAIRED and pairing cookie cleared.
      failMode = "none"
      coord.reopenConsole(store.snapshot.consoles.single().id)
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Connected
        st != null && !st.isRefreshing
      }
      failMode = "reauth_401"
      coord.refresh()
      awaitCondition { coord.uiState.value is FleetUiState.Disconnected }
      assertEquals(ConsoleState.UNPAIRED, store.snapshot.consoles.single().state)
      assertNull(store.snapshot.consoles.single().pairingCookie)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun monitoringAccessUsesFetchRosterAndMarksReadOnly() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = InMemoryConsoleStore()
    val commodoreCalls = AtomicInteger(0)
    val rosterCalls = AtomicInteger(0)
    val transport = FakeConsoleTransport(
      onJoin = { target, _, _, _ ->
        JoinResult(cookies = cookiesFor(target.port, "sess_m", "pair_m"), access = "monitoring")
      },
      onFetchCommodores = { _, cookies ->
        commodoreCalls.incrementAndGet()
        CommodoreListResult(emptyList(), cookies)
      },
      onFetchRoster = { _, cookies ->
        rosterCalls.incrementAndGet()
        CommodoreListResult(
          commodores = listOf(CommodoreItem(id = "ro-1", name = "ReadOnly", status = CommodoreStatus.IDLE)),
          cookies = cookies,
        )
      },
    )

    try {
      val coord = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord.initialize()
      coord.connectWithLink(buildJoinLink())
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Connected
        st != null && !st.isRefreshing
      }
      val connected = coord.uiState.value as FleetUiState.Connected
      assertEquals(ConsoleEntry.ACCESS_MONITORING, connected.accessGrade)
      assertTrue(connected.isReadOnly)
      assertEquals(0, commodoreCalls.get())
      assertEquals(1, rosterCalls.get())
      assertEquals("ro-1", connected.commodores.single().id)
      val denied = runBlocking {
        runCatching { connected.session.post(ConsoleRoute.MESSAGE, "{}".toByteArray(), UUID.randomUUID()) }.exceptionOrNull()
      }
      assertEquals(FleetErrorCode.ACCESS_DENIED, (denied as? FleetException)?.code)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun lateResponsesFromPreviousConsoleNeverMixAfterSwitch() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val consoleA = PersistedConsoleRecord(
      id = "console-a",
      accountKey = "acc-a",
      origin = "https://10.0.0.1:53201",
      hostname = "10.0.0.1",
      port = 53201,
      label = "Console A",
      fingerprint = "A".repeat(64),
      pairingCookie = "pair_a",
      state = ConsoleState.READY,
      lastAccessGrade = ConsoleEntry.ACCESS_FULL,
    )
    val consoleB = PersistedConsoleRecord(
      id = "console-b",
      accountKey = "acc-b",
      origin = "https://10.0.0.2:53201",
      hostname = "10.0.0.2",
      port = 53201,
      label = "Console B",
      fingerprint = "B".repeat(64),
      pairingCookie = "pair_b",
      state = ConsoleState.READY,
      lastAccessGrade = ConsoleEntry.ACCESS_FULL,
    )
    val store = InMemoryConsoleStore(PersistedConsoleSnapshot(listOf(consoleA, consoleB), lastActiveConsoleId = null))

    val consoleARefreshStarted = CountDownLatch(1)
    val releaseConsoleALateResponse = CountDownLatch(1)
    val consoleARefreshCount = AtomicInteger(0)

    val transport = FakeConsoleTransport(
      onJoin = { target, token, _, credentials ->
        assertNull(token)
        val expected = if (target.hostname == consoleA.hostname) "pair_a" else "pair_b"
        assertEquals(mapOf(FleetCookiePolicy.pairingName(target.port) to expected), credentials)
        JoinResult(cookiesFor(target.port, "session_$expected", expected), "full")
      },
      onFetchCommodores = { target, cookies ->
        val expected = if (target.hostname == consoleA.hostname) "pair_a" else "pair_b"
        assertEquals(cookiesFor(target.port, "session_$expected", expected), cookies)
        if (target.hostname == "10.0.0.1") {
          val n = consoleARefreshCount.incrementAndGet()
          if (n == 2) {
            consoleARefreshStarted.countDown()
            releaseConsoleALateResponse.await(3, TimeUnit.SECONDS)
          }
          CommodoreListResult(
            commodores = listOf(CommodoreItem(id = "a-$n", name = "From A $n", status = CommodoreStatus.WORKING)),
            cookies = cookies,
          )
        } else {
          CommodoreListResult(
            commodores = listOf(CommodoreItem(id = "b-1", name = "From B", status = CommodoreStatus.IDLE)),
            cookies = cookies,
          )
        }
      },
      onFetchAvatars = { target, _ ->
        if (target.hostname == "10.0.0.1") {
          releaseConsoleALateResponse.await(3, TimeUnit.SECONDS)
          mapOf("a-1" to AvatarLook(base = 1, tone = "cerulean"))
        } else {
          mapOf("b-1" to AvatarLook(base = 2, tone = "teal"))
        }
      },
    )

    try {
      val coord = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        ioDispatcher = Dispatchers.IO,
      )
      coord.initialize()
      coord.selectConsole("console-a")
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Connected
        st != null && st.activeConsoleId == "console-a" && !st.isRefreshing
      }

      val original = (coord.uiState.value as FleetUiState.Connected).session
      coord.showConsoleManager(true)
      coord.showConsoleManager(false)
      assertTrue(original.isValid)
      assertTrue(original === (coord.uiState.value as FleetUiState.Connected).session)
      val started = CountDownLatch(1)
      transport.onPost = {
        started.countDown()
        releaseConsoleALateResponse.await(3, TimeUnit.SECONDS)
        throw FleetException(FleetErrorCode.SESSION_ENDED, 401)
      }
      val late = scope.async {
        runCatching { original.post(ConsoleRoute.TRANSCRIPT, "{}".toByteArray()) }.exceptionOrNull()
      }
      assertTrue(started.await(2, TimeUnit.SECONDS))
      coord.refresh()
      assertTrue(consoleARefreshStarted.await(2, TimeUnit.SECONDS))

      coord.selectConsole("console-b")
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Connected
        st != null && st.activeConsoleId == "console-b" && !st.isRefreshing && st.avatarLooks.containsKey("b-1")
      }

      // Release Console A's stale list + avatar responses and verify Console B stays clean.
      assertFalse(original.isValid)
      var cancelled = false
      original.onInvalidate { cancelled = true }
      assertTrue(cancelled)
      releaseConsoleALateResponse.countDown()
      assertTrue(runBlocking { late.await() } is kotlinx.coroutines.CancellationException)

      val finalState = coord.uiState.value as FleetUiState.Connected
      assertEquals("console-b", finalState.activeConsoleId)
      assertEquals("Console B", finalState.console.label)
      assertEquals(listOf("b-1"), finalState.commodores.map { it.id })
      assertEquals(setOf("b-1"), finalState.avatarLooks.keys)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun persistenceFailureRollsBackAndRenameForgetUpdateStore() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = InMemoryConsoleStore(failSaves = true)
    val transport = FakeConsoleTransport()

    try {
      val coord = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord.initialize()
      coord.connectWithLink(buildJoinLink())
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Disconnected
        st != null && !st.isConnecting && st.errorMessage != null
      }
      assertTrue(store.snapshot.consoles.isEmpty())
      assertTrue((coord.uiState.value as FleetUiState.Disconnected).consoles.isEmpty())

      // Allow persistence and verify rename + forget.
      store.failSaves = false
      coord.connectWithLink(buildJoinLink())
      awaitCondition { coord.uiState.value is FleetUiState.Connected }
      val id = (coord.uiState.value as FleetUiState.Connected).activeConsoleId

      assertFalse(coord.renameConsole(id, "   "))
      assertTrue(coord.renameConsole(id, "Renamed Console"))
      assertEquals("Renamed Console", (coord.uiState.value as FleetUiState.Connected).console.label)
      assertEquals("Renamed Console", store.snapshot.consoles.single().label)

      assertTrue(coord.forgetConsole(id))
      val afterForget = coord.uiState.value as FleetUiState.Disconnected
      assertTrue(afterForget.consoles.isEmpty())
      assertTrue(store.snapshot.consoles.isEmpty())
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun nullOrUnknownAccessGradeFailsClosedWithoutPersisting() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = InMemoryConsoleStore()
    var returnedAccess: String? = null
    val transport = FakeConsoleTransport(
      onJoin = { target, _, _, _ ->
        JoinResult(cookies = cookiesFor(target.port, "sess_x", "pair_x"), access = returnedAccess)
      },
    )

    try {
      val coord = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.KO },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord.initialize()

      returnedAccess = null
      coord.connectWithLink(buildJoinLink())
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Disconnected
        st != null && !st.isConnecting && st.errorMessage != null
      }
      assertTrue(store.snapshot.consoles.isEmpty())

      returnedAccess = "unknown_grade"
      coord.connectWithLink(buildJoinLink())
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Disconnected
        st != null && !st.isConnecting && st.errorMessage != null
      }
      assertTrue(store.snapshot.consoles.isEmpty())
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun unreadableLinkInConsoleManagerKeepsTheLiveConnection() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = InMemoryConsoleStore()
    val transport = FakeConsoleTransport(
      onJoin = { target, _, _, _ ->
        JoinResult(cookies = cookiesFor(target.port, "sess_m", "pair_m"), access = "full")
      },
    )

    try {
      val coord = ConsoleSessionCoordinator(
        scope = scope,
        store = store,
        transport = transport,
        deviceNameProvider = { "TestDevice" },
        stringsProvider = { ConnectionsStrings.EN },
        ioDispatcher = Dispatchers.Unconfined,
      )
      coord.initialize()
      coord.connectWithLink(buildJoinLink())
      awaitCondition {
        val st = coord.uiState.value as? FleetUiState.Connected
        st != null && !st.isRefreshing
      }
      val live = coord.uiState.value as FleetUiState.Connected
      coord.showConsoleManager(true)

      coord.connectWithLink("not an access link")

      val afterBadLink = coord.uiState.value as FleetUiState.Connected
      assertEquals(live.sessionKey, afterBadLink.sessionKey)
      assertNull(afterBadLink.errorMessage)
      assertNotNull(afterBadLink.managerError)
      assertTrue(afterBadLink.session.isValid)

      coord.showConsoleManager(false)
      assertNull((coord.uiState.value as FleetUiState.Connected).managerError)
    } finally {
      scope.cancel()
    }
  }
}
