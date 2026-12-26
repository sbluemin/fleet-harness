package com.dotobokuri.fleet.mobile

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import org.json.JSONObject
import java.math.BigInteger
import java.net.Socket
import java.net.URI
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.Date
import java.util.Locale
import java.util.concurrent.ExecutorService
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.BasicConstraints
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder

internal object ResponseSocketPolicy {
  /** Connect-phase budget (RemoteConnection's 8s). Restored for body reads after headers arrive. */
  const val BODY_TIMEOUT_MS = 8_000
  /**
   * Response-header wait budget for every proxied response, wider than the connect budget so a
   * response whose headers arrive late is not cut. A stalled upstream is still bounded.
   */
  const val HEADER_TIMEOUT_MS = 60_000

  fun prepareForHeaders(upstream: Socket) {
    upstream.soTimeout = HEADER_TIMEOUT_MS
  }

  fun prepare(upstream: Socket, response: HttpResponse) {
    upstream.soTimeout = if (response.isEventStream) 0 else BODY_TIMEOUT_MS
  }
}

internal object BidirectionalRelay {
  fun run(
    client: Socket,
    localInput: InputStream,
    upstreamInput: InputStream,
    localOutput: OutputStream,
    upstream: Socket,
    workers: ExecutorService,
    closeSocket: (Socket) -> Unit,
  ) {
    val toRemote = workers.submit {
      try {
        HttpCodec.copyUntilEof(localInput, upstream.outputStream, true)
      } catch (_: Exception) { } finally {
        closeSocket(client)
        closeSocket(upstream)
      }
    }
    try {
      HttpCodec.copyUntilEof(upstreamInput, localOutput, true)
    } catch (_: Exception) { } finally {
      closeSocket(client)
      closeSocket(upstream)
      toRemote.cancel(true)
    }
  }
}

internal data class LocalTlsIdentity(val context: SSLContext, val certificate: X509Certificate) {
  companion object {
    const val DEFAULT_TTL_MS = 30L * 24 * 60 * 60 * 1000L

    fun create(host: String, now: Date = Date(), ttlMs: Long = DEFAULT_TTL_MS): LocalTlsIdentity {
      val keys = KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
      val subject = X500Name("CN=$host")
      val notBefore = Date(now.time - 60_000)
      val notAfter = Date(now.time + ttlMs)
      val certificate = JcaX509CertificateConverter().getCertificate(
        JcaX509v3CertificateBuilder(
          subject,
          BigInteger(160, SecureRandom()),
          notBefore,
          notAfter,
          subject,
          keys.public,
        )
          .addExtension(Extension.basicConstraints, true, BasicConstraints(false))
          .addExtension(Extension.subjectAlternativeName, false, GeneralNames(GeneralName(GeneralName.iPAddress, host)))
          .build(JcaContentSignerBuilder("SHA256withECDSA").build(keys.private)),
      ).apply { verify(keys.public) }
      val password = ByteArray(32).also(SecureRandom()::nextBytes).let { Base64.getEncoder().encodeToString(it).toCharArray() }
      val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null)
        setKeyEntry("loopback", keys.private, password, arrayOf(certificate))
      }
      val managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, password) }
      val context = SSLContext.getInstance("TLS").apply { init(managers.keyManagers, null, SecureRandom()) }
      return LocalTlsIdentity(context, certificate)
    }
  }
}

internal object LocalCertificatePolicy {
  fun matches(presented: X509Certificate, expected: X509Certificate, host: String, now: Date = Date()): Boolean = try {
    presented.checkValidity(now)
    presented.basicConstraints < 0 && presented.encoded.contentEquals(expected.encoded) &&
      CertificatePolicy.hasExactSubjectAlternativeName(presented, host)
  } catch (_: Exception) { false }
}

internal val PersistedTarget.authority: String
  get() {
    val host = if (hostname.contains(':')) "[$hostname]" else hostname
    return if (port == 443) host else "$host:$port"
  }

internal data class Header(val name: String, val value: String)
internal data class Headers(val entries: List<Header>) {
  fun values(name: String): List<String> = entries.filter { it.name.equals(name, true) }.map(Header::value)
  fun first(name: String): String? = values(name).firstOrNull()
  fun containsToken(name: String, token: String): Boolean = values(name).flatMap { it.split(',') }
    .any { it.trim().equals(token, true) }
}

internal sealed interface BodyKind {
  data object NONE : BodyKind
  data class FIXED(val length: Long) : BodyKind
  data object CHUNKED : BodyKind
  data object UNTIL_CLOSE : BodyKind
}

internal data class HttpRequest(
  val method: String,
  val target: String,
  val headers: Headers,
  val bodyKind: BodyKind,
) {
  val host: String? get() = headers.first("Host")
  val isWebSocketUpgrade: Boolean get() = method == "GET" && headers.containsToken("Connection", "upgrade") &&
    headers.first("Upgrade")?.equals("websocket", true) == true
  fun hasCookie(name: String, expected: String): Boolean = headers.values("Cookie").flatMap { it.split(';') }.any {
    val pair = it.trim().split('=', limit = 2)
    pair.size == 2 && pair[0] == name && pair[1] == expected
  }
}

internal data class HttpResponse(
  val statusLine: String,
  val code: Int,
  val headers: Headers,
  val bodyKind: BodyKind,
) {
  val isEventStream: Boolean get() = headers.first("Content-Type")?.substringBefore(';')?.trim()
    ?.equals("text/event-stream", true) == true
}

internal object GatewayPolicy {
  private val fixedHopByHop = setOf(
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "upgrade",
  )
  private val refusedFetchDestinations = setOf(
    "document", "iframe", "frame", "embed", "object",
    "script", "worker", "sharedworker", "serviceworker", "style", "font", "manifest",
  )

  /**
   * Spec §3.x (3): refuse browser navigation, embedded document, and active/document-bound
   * subresource requests (matching Desktop) on `/s/` and `/app/v1/` before touching any remote
   * server or control action. Requests without Fetch Metadata headers pass through and remain
   * defended by entry CSP and relayed `sandbox` + `nosniff`.
   */
  fun isNavigationOrEmbeddedDocumentRequest(headers: Headers): Boolean {
    if (headers.values("Sec-Fetch-Mode").any { raw ->
        raw.split(',').any { it.trim().equals("navigate", ignoreCase = true) }
      }) {
      return true
    }
    return headers.values("Sec-Fetch-Dest").any { raw ->
      raw.split(',').any { it.trim().lowercase(Locale.ROOT) in refusedFetchDestinations }
    }
  }

  fun rewriteRequestHeaders(
    headers: Headers,
    localOrigin: String,
    remoteOrigin: String,
    remoteAuthority: String,
    remoteCookie: String?,
    websocket: Boolean,
  ): Headers {
    val nominated = connectionNominations(headers)
    val omitted = fixedHopByHop + nominated + setOf("host", "cookie")
    val result = headers.entries.filterNot { it.name.lowercase(Locale.ROOT) in omitted }.map { header ->
      when {
        header.name.equals("Origin", true) && header.value == localOrigin -> Header(header.name, remoteOrigin)
        header.name.equals("Referer", true) -> Header(header.name, rewriteReferer(header.value, localOrigin, remoteOrigin))
        else -> header
      }
    }.toMutableList()
    result += Header("Host", remoteAuthority)
    if (remoteCookie != null) result += Header("Cookie", remoteCookie)
    if (websocket) {
      result += Header("Connection", "Upgrade")
      result += Header("Upgrade", "websocket")
    }
    return Headers(result)
  }

  fun rewriteResponseHeaders(headers: Headers, remoteOrigin: String, localOrigin: String, websocket: Boolean): Headers {
    val nominated = connectionNominations(headers)
    val omitted = fixedHopByHop + nominated + setOf("set-cookie", "transfer-encoding") +
      if (websocket) emptySet() else setOf("x-content-type-options")
    val result = headers.entries.filterNot { it.name.lowercase(Locale.ROOT) in omitted }.map { header ->
      when {
        header.name.equals("Location", true) -> Header(header.name, rewriteLocation(header.value, remoteOrigin, localOrigin))
        header.name.equals("Content-Security-Policy", true) -> Header(header.name, rewriteCsp(header.value, localOrigin))
        else -> header
      }
    }.toMutableList()
    if (result.none { it.name.equals("Content-Security-Policy", true) }) {
      result += Header("Content-Security-Policy", rewriteCsp("default-src 'self'", localOrigin))
    }
    if (websocket) {
      result += Header("Connection", "Upgrade")
      result += Header("Upgrade", "websocket")
    } else {
      // Spec §3.x (2): append an independent `sandbox` CSP header (intersected with any server CSP,
      // so upstream cannot relax it) and enforce a single `X-Content-Type-Options: nosniff`.
      if (result.none { it.name.equals("Content-Security-Policy", true) && it.value.trim().equals("sandbox", ignoreCase = true) }) {
        result += Header("Content-Security-Policy", "sandbox")
      }
      result += Header("X-Content-Type-Options", "nosniff")
      if (headers.containsToken("Transfer-Encoding", "chunked")) result += Header("Transfer-Encoding", "chunked")
      result += Header("Connection", "close")
    }
    return Headers(result)
  }

  fun validWebSocketAccept(key: String, headers: Headers): Boolean {
    val expected = Base64.getEncoder().encodeToString(
      MessageDigest.getInstance("SHA-1").digest((key.trim() + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.ISO_8859_1)),
    )
    return headers.first("Upgrade")?.equals("websocket", true) == true &&
      headers.containsToken("Connection", "upgrade") && headers.first("Sec-WebSocket-Accept") == expected
  }

  fun rewriteCsp(value: String, localOrigin: String): String {
    val authority = URI(localOrigin).rawAuthority
    val directives = value.split(';').map(String::trim).filter(String::isNotEmpty)
      .filterNot {
        val name = it.substringBefore(' ').lowercase(Locale.ROOT)
        name == "connect-src" || name == "report-uri" || name == "report-to"
      }.toMutableList()
    directives += "connect-src 'self' https://$authority wss://$authority"
    return directives.joinToString("; ")
  }

  fun rewriteLocation(value: String, remoteOrigin: String, localOrigin: String): String {
    if (value.startsWith("/") && !value.startsWith("//")) return localOrigin + value
    val uri = try { URI(value) } catch (_: Exception) { throw IllegalArgumentException("invalid_location") }
    if (uri.isAbsolute && originOf(uri) == remoteOrigin) {
      val suffix = buildString {
        append(uri.rawPath.ifEmpty { "/" })
        uri.rawQuery?.let { append('?').append(it) }
        uri.rawFragment?.let { append('#').append(it) }
      }
      return localOrigin + suffix
    }
    throw IllegalArgumentException("foreign_location")
  }

  private fun rewriteReferer(value: String, localOrigin: String, remoteOrigin: String): String {
    if (value == localOrigin) return remoteOrigin
    if (value.startsWith("$localOrigin/")) return remoteOrigin + value.removePrefix(localOrigin)
    return value
  }

  private fun connectionNominations(headers: Headers): Set<String> = headers.values("Connection")
    .flatMap { it.split(',') }.map { it.trim().lowercase(Locale.ROOT) }.filter(String::isNotEmpty).toSet()

  private fun originOf(uri: URI): String {
    if (uri.scheme != "https" || uri.rawUserInfo != null || uri.host == null) throw IllegalArgumentException("invalid_location")
    val port = if (uri.port == -1) 443 else uri.port
    val host = if (uri.host.contains(':')) "[${uri.host.unbracketHost()}]" else uri.host
    return if (port == 443) "https://$host" else "https://$host:$port"
  }
}

internal object HttpCodec {
  private const val MAX_HEADER_BYTES = 64 * 1024
  private const val MAX_LINE_BYTES = 8 * 1024

  fun readRequest(input: InputStream): HttpRequest {
    val lines = readHead(input)
    val parts = lines.first().split(' ')
    if (parts.size != 3 || parts[2] != "HTTP/1.1" || !parts[0].matches(Regex("^[A-Z]+$"))) throw IllegalArgumentException("bad_request_line")
    val headers = parseHeaders(lines.drop(1))
    if (headers.values("Host").size != 1) throw IllegalArgumentException("bad_host")
    return HttpRequest(parts[0], parts[1], headers, requestBodyKind(headers))
  }

  fun readResponse(input: InputStream, requestMethod: String = "GET"): HttpResponse {
    val lines = readHead(input)
    val match = Regex("^HTTP/1\\.[01] ([0-9]{3})(?: .*)?$").matchEntire(lines.first())
      ?: throw IllegalArgumentException("bad_status_line")
    val code = match.groupValues[1].toInt()
    val headers = parseHeaders(lines.drop(1))
    val body = when {
      requestMethod == "HEAD" || code in 100..199 || code == 204 || code == 304 -> BodyKind.NONE
      headers.containsToken("Transfer-Encoding", "chunked") -> BodyKind.CHUNKED
      headers.first("Content-Length") != null -> BodyKind.FIXED(contentLength(headers))
      else -> BodyKind.UNTIL_CLOSE
    }
    validateFraming(headers)
    return HttpResponse(lines.first(), code, headers, body)
  }

  fun writeHead(output: OutputStream, startLine: String, headers: Headers) {
    output.write("$startLine\r\n".toByteArray(Charsets.ISO_8859_1))
    headers.entries.forEach { output.write("${it.name}: ${it.value}\r\n".toByteArray(Charsets.ISO_8859_1)) }
    output.write("\r\n".toByteArray(Charsets.ISO_8859_1))
  }

  fun copyExactly(input: InputStream, output: OutputStream, length: Long, flushEach: Boolean = false) {
    var remaining = length
    val buffer = ByteArray(16 * 1024)
    while (remaining > 0) {
      val count = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
      if (count < 0) throw EOFException()
      output.write(buffer, 0, count)
      if (flushEach) output.flush()
      remaining -= count
    }
  }

  fun copyUntilEof(input: InputStream, output: OutputStream, flushEach: Boolean) {
    val buffer = ByteArray(16 * 1024)
    while (true) {
      val count = input.read(buffer)
      if (count < 0) return
      output.write(buffer, 0, count)
      if (flushEach) output.flush()
    }
  }

  fun copyChunked(input: InputStream, output: OutputStream, decode: Boolean, flushEach: Boolean = false) {
    while (true) {
      val sizeLine = readLine(input, MAX_LINE_BYTES)
      val size = sizeLine.substringBefore(';').trim().toLongOrNull(16) ?: throw IllegalArgumentException("bad_chunk")
      if (size < 0) throw IllegalArgumentException("bad_chunk")
      if (!decode) output.write("$sizeLine\r\n".toByteArray(Charsets.ISO_8859_1))
      if (size == 0L) {
        while (true) {
          val trailer = readLine(input, MAX_LINE_BYTES)
          if (!decode) output.write("$trailer\r\n".toByteArray(Charsets.ISO_8859_1))
          if (trailer.isEmpty()) break
        }
        return
      }
      copyExactly(input, output, size, flushEach)
      if (readLine(input, 2).isNotEmpty()) throw IllegalArgumentException("bad_chunk")
      if (!decode) output.write("\r\n".toByteArray(Charsets.ISO_8859_1))
    }
  }

  private fun requestBodyKind(headers: Headers): BodyKind {
    validateFraming(headers)
    return when {
      headers.containsToken("Transfer-Encoding", "chunked") -> BodyKind.CHUNKED
      headers.first("Content-Length") != null -> BodyKind.FIXED(contentLength(headers))
      else -> BodyKind.NONE
    }
  }

  private fun validateFraming(headers: Headers) {
    val lengths = headers.values("Content-Length")
    if (lengths.distinct().size > 1 || lengths.any { it.toLongOrNull() == null || it.toLong() < 0 }) throw IllegalArgumentException("bad_length")
    val encodings = headers.values("Transfer-Encoding").flatMap { it.split(',') }.map { it.trim().lowercase(Locale.ROOT) }
    if (lengths.isNotEmpty() && encodings.isNotEmpty()) throw IllegalArgumentException("conflicting_framing")
    if (encodings.isNotEmpty() && encodings != listOf("chunked")) throw IllegalArgumentException("bad_transfer_encoding")
  }

  private fun contentLength(headers: Headers): Long = headers.first("Content-Length")!!.toLong()

  private fun readHead(input: InputStream): List<String> {
    val lines = mutableListOf<String>()
    var total = 0
    while (true) {
      val line = readLine(input, MAX_LINE_BYTES)
      total += line.toByteArray(Charsets.ISO_8859_1).size + 2
      if (total > MAX_HEADER_BYTES) throw IllegalArgumentException("headers_too_large")
      if (line.isEmpty()) break
      lines += line
    }
    if (lines.isEmpty()) throw IllegalArgumentException("empty_head")
    return lines
  }

  private fun parseHeaders(lines: List<String>): Headers = Headers(lines.map { line ->
    if (line.startsWith(' ') || line.startsWith('\t')) throw IllegalArgumentException("folded_header")
    val separator = line.indexOf(':')
    if (separator <= 0) throw IllegalArgumentException("bad_header")
    val name = line.substring(0, separator)
    val value = line.substring(separator + 1).trim()
    if (!name.matches(Regex("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")) || value.any { it.code == 0 || it == '\r' || it == '\n' }) {
      throw IllegalArgumentException("bad_header")
    }
    Header(name, value)
  })

  private fun readLine(input: InputStream, limit: Int): String {
    val bytes = ArrayList<Byte>()
    while (bytes.size <= limit) {
      val value = input.read()
      if (value < 0) throw EOFException()
      if (value == '\r'.code) {
        if (input.read() != '\n'.code) throw IllegalArgumentException("bad_line_ending")
        return bytes.toByteArray().toString(Charsets.ISO_8859_1)
      }
      if (value == '\n'.code) throw IllegalArgumentException("bad_line_ending")
      bytes += value.toByte()
    }
    throw IllegalArgumentException("line_too_large")
  }
}

internal object ContractApiPathPolicy {
  const val MAX_401_INSPECT_BYTES = 4 * 1024
  private val ENCODED_TRAVERSAL_REGEX = Regex("%(?:2e|2f|5c)", RegexOption.IGNORE_CASE)

  fun isValidContractApiPath(rawPath: String): Boolean {
    if (rawPath.any { it.code <= 0x20 || it.code == 0x7f }) return false
    if (rawPath.contains('#')) return false
    val pathOnly = rawPath.substringBefore('?')
    if (!pathOnly.startsWith("/api/v1/")) return false
    if (pathOnly.contains("..") || pathOnly.contains("//") || pathOnly.contains('\\')) return false
    if (pathOnly.split('/').any { it == "." || it == ".." }) return false
    if (ENCODED_TRAVERSAL_REGEX.containsMatchIn(pathOnly)) return false
    if (isJoinPath(pathOnly)) return false
    return true
  }

  /** Join reaches the server ONLY via `/app/v1/servers`, `attach`, and `reopen` — never via relay. */
  private fun isJoinPath(pathOnly: String): Boolean {
    val decoded = decodePercentAscii(pathOnly)
    return pathOnly.equals("/api/v1/join", ignoreCase = true) ||
      pathOnly.startsWith("/api/v1/join/", ignoreCase = true) ||
      decoded.equals("/api/v1/join", ignoreCase = true) ||
      decoded.startsWith("/api/v1/join/", ignoreCase = true)
  }

  private fun decodePercentAscii(input: String): String {
    if (!input.contains('%')) return input
    val sb = StringBuilder(input.length)
    var i = 0
    while (i < input.length) {
      if (input[i] == '%' && i + 2 < input.length) {
        val hex = input.substring(i + 1, i + 3).toIntOrNull(16)
        if (hex != null && hex in 0x20..0x7e) {
          sb.append(hex.toChar())
          i += 3
          continue
        }
      }
      sb.append(input[i])
      i += 1
    }
    return sb.toString()
  }

  internal fun parseReasonField(bodyBytes: ByteArray): String? = try {
    val text = bodyBytes.toString(Charsets.UTF_8).trim()
    if (text.isEmpty()) null
    else (JSONObject(text).opt("reason") as? String)?.trim()?.takeIf(String::isNotEmpty)
  } catch (_: Exception) {
    null
  }

  internal fun readBoundedBody(input: InputStream, kind: BodyKind, limit: Int): ByteArray {
    val out = ByteArrayOutputStream()
    try {
      val stream: InputStream = when (kind) {
        BodyKind.NONE -> return ByteArray(0)
        BodyKind.CHUNKED -> ChunkedDecodingInputStream(input)
        is BodyKind.FIXED -> FixedLengthInputStream(input, kind.length)
        BodyKind.UNTIL_CLOSE -> input
      }
      val buf = ByteArray(1024)
      while (out.size() < limit) {
        val n = stream.read(buf, 0, minOf(buf.size, limit - out.size()))
        if (n < 0) break
        out.write(buf, 0, n)
      }
    } catch (_: Exception) {
    }
    return out.toByteArray()
  }
}

/** Decodes HTTP/1.1 `Transfer-Encoding: chunked` on the fly without buffering whole streams. */
internal class ChunkedDecodingInputStream(private val input: InputStream) : InputStream() {
  private var remainingInChunk = 0L
  private var eof = false

  override fun read(): Int {
    val one = ByteArray(1)
    val n = read(one, 0, 1)
    return if (n < 0) -1 else one[0].toInt() and 0xff
  }

  override fun read(b: ByteArray, off: Int, len: Int): Int {
    if (eof) return -1
    if (len == 0) return 0
    while (remainingInChunk == 0L) {
      val sizeLine = readCrLfLine()
      val size = sizeLine.substringBefore(';').trim().toLongOrNull(16)
        ?: throw IllegalArgumentException("bad_chunk_size")
      if (size < 0L) throw IllegalArgumentException("bad_chunk_size")
      if (size == 0L) {
        while (readCrLfLine().isNotEmpty()) { /* consume trailers */ }
        eof = true
        return -1
      }
      remainingInChunk = size
    }
    val toRead = minOf(len.toLong(), remainingInChunk).toInt()
    val count = input.read(b, off, toRead)
    if (count < 0) throw EOFException()
    remainingInChunk -= count
    if (remainingInChunk == 0L) {
      if (readCrLfLine().isNotEmpty()) throw IllegalArgumentException("bad_chunk_end")
    }
    return count
  }

  private fun readCrLfLine(): String {
    val bytes = ByteArrayOutputStream()
    while (bytes.size() <= 8192) {
      val v = input.read()
      if (v < 0) throw EOFException()
      if (v == '\r'.code) {
        if (input.read() != '\n'.code) throw IllegalArgumentException("bad_line_ending")
        return bytes.toByteArray().toString(Charsets.ISO_8859_1)
      }
      if (v == '\n'.code) throw IllegalArgumentException("bad_line_ending")
      bytes.write(v)
    }
    throw IllegalArgumentException("line_too_large")
  }
}

internal class FixedLengthInputStream(private val input: InputStream, private var remaining: Long) : InputStream() {
  override fun read(): Int {
    if (remaining <= 0L) return -1
    val v = input.read()
    if (v >= 0) remaining -= 1
    return v
  }

  override fun read(b: ByteArray, off: Int, len: Int): Int {
    if (remaining <= 0L) return -1
    val count = input.read(b, off, minOf(len.toLong(), remaining).toInt())
    if (count > 0) remaining -= count
    return count
  }
}
