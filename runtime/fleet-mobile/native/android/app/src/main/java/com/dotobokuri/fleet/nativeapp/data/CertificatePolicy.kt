package com.dotobokuri.fleet.nativeapp.data

import java.net.InetAddress
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.CertificateExpiredException
import java.security.cert.CertificateNotYetValidException
import java.security.cert.X509Certificate
import java.util.Date
import java.util.Locale

object CertificatePolicy {
  fun fingerprint(certificate: X509Certificate): String = MessageDigest.getInstance("SHA-256")
    .digest(certificate.encoded)
    .joinToString("") { "%02X".format(Locale.ROOT, it.toInt() and 0xff) }

  fun verifyLeaf(certificate: X509Certificate, target: SavedConsole, now: Date = Date()) {
    try {
      certificate.checkValidity(now)
    } catch (failure: CertificateExpiredException) {
      throw CertificateException("certificate_expired", failure)
    } catch (failure: CertificateNotYetValidException) {
      throw CertificateException("certificate_not_yet_valid", failure)
    }
    if (certificate.basicConstraints >= 0) {
      throw CertificateException("certificate_not_leaf")
    }
    if (!hasExactSubjectAlternativeName(certificate, target.hostname)) {
      throw CertificateException("certificate_hostname_mismatch")
    }
    if (fingerprint(certificate) != target.fingerprint) {
      throw CertificateException("certificate_pin_mismatch")
    }
  }

  fun hasExactSubjectAlternativeName(certificate: X509Certificate, hostname: String): Boolean {
    val expectedType = if (isIpLiteral(hostname)) 7 else 2
    return try {
      certificate.subjectAlternativeNames.orEmpty().any { name ->
        name.size >= 2 && name[0] == expectedType && when (expectedType) {
          7 -> sameIpAddress(hostname, name[1]?.toString().orEmpty())
          else -> name[1]?.toString()?.equals(hostname, ignoreCase = true) == true
        }
      }
    } catch (_: Exception) {
      false
    }
  }

  fun isIpLiteral(host: String): Boolean = host.contains(':') ||
    host.matches(Regex("^(?:0|[1-9]\\d{0,2})(?:\\.(?:0|[1-9]\\d{0,2})){3}$")) &&
      host.split('.').all { it.toIntOrNull() in 0..255 }

  private fun sameIpAddress(left: String, right: String): Boolean = try {
    InetAddress.getByName(left).address.contentEquals(InetAddress.getByName(right).address)
  } catch (_: Exception) {
    false
  }
}
