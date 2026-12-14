package com.dotobokuri.fleet.nativeapp.connections

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class ConsolePersistenceException(
  message: String,
  cause: Throwable? = null,
) : IOException(message, cause)

data class ConsoleStoreLoadResult(
  val snapshot: PersistedConsoleSnapshot,
  val recoveredFromCorruptedStore: Boolean = false,
)

interface ConsoleStore {
  fun load(): ConsoleStoreLoadResult
  @Throws(ConsolePersistenceException::class)
  fun save(snapshot: PersistedConsoleSnapshot)
}

interface PayloadCipher {
  fun encrypt(plaintext: ByteArray): ByteArray
  fun decrypt(ciphertext: ByteArray): ByteArray
}

/**
 * AES-256-GCM cipher backed by AndroidKeyStore.
 * Wire format: [version: 1 byte = 1][ivLen: 1 byte][iv: ivLen bytes][ciphertext + 16-byte GCM tag].
 */
class AndroidKeystoreAesGcmCipher(
  private val keyAlias: String = DEFAULT_KEY_ALIAS,
) : PayloadCipher {
  override fun encrypt(plaintext: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
    val iv = cipher.iv
    if (iv == null || iv.isEmpty() || iv.size > 32) {
      throw ConsolePersistenceException("invalid_gcm_iv")
    }
    val encrypted = cipher.doFinal(plaintext)
    val out = ByteArray(2 + iv.size + encrypted.size)
    out[0] = WIRE_VERSION
    out[1] = iv.size.toByte()
    System.arraycopy(iv, 0, out, 2, iv.size)
    System.arraycopy(encrypted, 0, out, 2 + iv.size, encrypted.size)
    return out
  }

  override fun decrypt(ciphertext: ByteArray): ByteArray {
    if (ciphertext.size < 3 || ciphertext[0] != WIRE_VERSION) {
      throw ConsolePersistenceException("unsupported_wire_version")
    }
    val ivLen = ciphertext[1].toInt() and 0xFF
    if (ivLen < 12 || ciphertext.size <= 2 + ivLen + 16) {
      throw javax.crypto.AEADBadTagException("truncated_ciphertext")
    }
    val iv = ciphertext.copyOfRange(2, 2 + ivLen)
    val encrypted = ciphertext.copyOfRange(2 + ivLen, ciphertext.size)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, getExistingKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
    return cipher.doFinal(encrypted)
  }

  private fun getOrCreateKey(): SecretKey {
    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val existing = ks.getKey(keyAlias, null) as? SecretKey
    if (existing != null) return existing
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val spec = KeyGenParameterSpec.Builder(
      keyAlias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setKeySize(256)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setRandomizedEncryptionRequired(true)
      .build()
    generator.init(spec)
    return generator.generateKey()
  }

  private fun getExistingKey(): SecretKey {
    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    return ks.getKey(keyAlias, null) as? SecretKey
      ?: throw ConsolePersistenceException("missing_keystore_key")
  }

  companion object {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val DEFAULT_KEY_ALIAS = "fleet_native_console_store_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val WIRE_VERSION: Byte = 1
  }
}

/**
 * Atomic, Keystore-encrypted file store under `noBackupFilesDir`.
 * Persists only origin, fingerprint pin, pairing cookie, label, and coarse local state.
 * Never persists one-time tokens or session cookies.
 */
class EncryptedFileConsoleStore(
  private val directory: File,
  private val cipher: PayloadCipher,
  private val fileName: String = DEFAULT_FILE_NAME,
) : ConsoleStore {
  private val lock = Any()

  constructor(context: Context) : this(
    directory = context.noBackupFilesDir,
    cipher = AndroidKeystoreAesGcmCipher(),
  )

  override fun load(): ConsoleStoreLoadResult = synchronized(lock) {
    val file = File(directory, fileName)
    if (!file.exists()) {
      return ConsoleStoreLoadResult(PersistedConsoleSnapshot())
    }
    // A locked/unavailable Keystore or a failed read is not evidence of corruption.
    // Leave the original in place and block writes until a later load succeeds.
    val encrypted = file.readBytes()
    return try {
      val plaintext = cipher.decrypt(encrypted)
      ConsoleStoreLoadResult(decodeSnapshot(plaintext.toString(Charsets.UTF_8)))
    } catch (_: javax.crypto.AEADBadTagException) {
      backupUnreadableFile(file)
      ConsoleStoreLoadResult(
        snapshot = PersistedConsoleSnapshot(),
        recoveredFromCorruptedStore = true,
      )
    }
  }

  @Throws(ConsolePersistenceException::class)
  override fun save(snapshot: PersistedConsoleSnapshot) = synchronized(lock) {
    if (!directory.exists() && !directory.mkdirs()) {
      throw ConsolePersistenceException("create_store_directory_failed")
    }
    val payloadBytes = encodeSnapshot(snapshot).toByteArray(Charsets.UTF_8)
    val encrypted = try {
      cipher.encrypt(payloadBytes)
    } catch (e: Exception) {
      throw ConsolePersistenceException("encrypt_store_failed", e)
    }

    val target = File(directory, fileName)
    val temp = File(directory, "$fileName.tmp.${UUID.randomUUID()}")
    try {
      FileOutputStream(temp).use { fos ->
        fos.write(encrypted)
        fos.flush()
        fos.fd.sync()
      }
      moveAtomically(temp, target)
    } catch (e: ConsolePersistenceException) {
      temp.delete()
      throw e
    } catch (e: Exception) {
      temp.delete()
      throw ConsolePersistenceException("write_store_failed", e)
    }
  }

  private fun moveAtomically(temp: File, target: File) {
    try {
      Files.move(
        temp.toPath(),
        target.toPath(),
        StandardCopyOption.REPLACE_EXISTING,
        StandardCopyOption.ATOMIC_MOVE,
      )
    } catch (_: AtomicMoveNotSupportedException) {
      Files.move(
        temp.toPath(),
        target.toPath(),
        StandardCopyOption.REPLACE_EXISTING,
      )
    }
  }

  private fun backupUnreadableFile(file: File) {
    try {
      val baseBackup = File(directory, "$fileName.unreadable")
      val backup = if (!baseBackup.exists()) {
        baseBackup
      } else {
        File(directory, "$fileName.unreadable.${System.currentTimeMillis()}")
      }
      Files.move(file.toPath(), backup.toPath())
    } catch (error: Exception) {
      // No writes may overwrite a snapshot we couldn't safely preserve.
      throw ConsolePersistenceException("preserve_unreadable_store_failed", error)
    }
  }

  companion object {
    private const val DEFAULT_FILE_NAME = "fleet_consoles_v1.enc"
    private const val SCHEMA_VERSION = 1

    internal fun encodeSnapshot(snapshot: PersistedConsoleSnapshot): String {
      val root = JSONObject()
      root.put("v", SCHEMA_VERSION)
      if (snapshot.lastActiveConsoleId != null) {
        root.put("lastActiveConsoleId", snapshot.lastActiveConsoleId)
      }
      val list = JSONArray()
      for (record in snapshot.consoles) {
        val obj = JSONObject()
        obj.put("id", record.id)
        obj.put("accountKey", record.accountKey)
        obj.put("origin", record.origin)
        obj.put("hostname", record.hostname)
        obj.put("port", record.port)
        obj.put("label", record.label)
        obj.put("fingerprint", record.fingerprint)
        if (!record.pairingCookie.isNullOrEmpty()) {
          obj.put("pairingCookie", record.pairingCookie)
        }
        obj.put("state", record.state.name)
        if (record.lastAccessGrade != null) {
          obj.put("lastAccessGrade", record.lastAccessGrade)
        }
        list.put(obj)
      }
      root.put("consoles", list)
      return root.toString()
    }

    internal fun decodeSnapshot(raw: String): PersistedConsoleSnapshot {
      val root = JSONObject(raw)
      if (root.optInt("v", -1) != SCHEMA_VERSION) {
        throw ConsolePersistenceException("unsupported_schema_version")
      }
      val array = root.optJSONArray("consoles")
        ?: throw ConsolePersistenceException("missing_consoles_array")
      val seenIds = mutableSetOf<String>()
      val records = mutableListOf<PersistedConsoleRecord>()
      for (i in 0 until array.length()) {
        val obj = array.optJSONObject(i) ?: throw ConsolePersistenceException("invalid_console_record")
        val id = obj.optString("id").trim()
        val accountKey = obj.optString("accountKey").trim()
        val origin = obj.optString("origin").trim()
        val hostname = obj.optString("hostname").trim()
        val port = obj.optInt("port", -1)
        val label = obj.optString("label").trim()
        val fingerprint = obj.optString("fingerprint").trim()
        val host = if (hostname.contains(':')) "[$hostname]" else hostname
        val expected = if (port == 443) "https://$host" else "https://$host:$port"
        if (id.isEmpty() || !seenIds.add(id) || accountKey.isEmpty() ||
          origin != expected || hostname.isEmpty() || port !in 1..65535 ||
          label.isEmpty() || !fingerprint.matches(Regex("[0-9A-F]{64}"))
        ) {
          throw ConsolePersistenceException("invalid_console_record")
        }
        val state = try {
          ConsoleState.valueOf(obj.optString("state"))
        } catch (_: Exception) {
          throw ConsolePersistenceException("invalid_console_state")
        }
        val pairingCookie = obj.optString("pairingCookie").takeIf(String::isNotEmpty)
        val effectiveState = if (pairingCookie == null && state != ConsoleState.UNPAIRED) {
          ConsoleState.UNPAIRED
        } else {
          state
        }
        val accessGrade = obj.optString("lastAccessGrade").takeIf {
          it == ConsoleEntry.ACCESS_FULL || it == ConsoleEntry.ACCESS_MONITORING
        }
        records.add(
          PersistedConsoleRecord(
            id = id,
            accountKey = accountKey,
            origin = origin,
            hostname = hostname,
            port = port,
            label = label,
            fingerprint = fingerprint,
            pairingCookie = pairingCookie,
            state = effectiveState,
            lastAccessGrade = accessGrade,
          ),
        )
      }
      val lastActive = root.optString("lastActiveConsoleId")
        .takeIf { it.isNotEmpty() && it in seenIds }
      return PersistedConsoleSnapshot(
        consoles = records,
        lastActiveConsoleId = lastActive,
      )
    }
  }
}
