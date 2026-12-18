package com.dotobokuri.fleet.nativeapp.chatfile

import com.dotobokuri.fleet.nativeapp.data.CommodoreTheater
import com.dotobokuri.fleet.nativeapp.openui.FileRef
import com.dotobokuri.fleet.nativeapp.openui.InlineStyle
import com.dotobokuri.fleet.nativeapp.openui.parseInline
import com.dotobokuri.fleet.nativeapp.openui.resolveFileLinkHref
import java.util.Base64
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Chat file links (Desktop `chat-file-links.ts`): which hrefs are files, which speaker scope may be
 * asked for them without falling back to another Theater, and how the preview answer is trusted.
 */
class ChatFileLinksTest {
  @Test
  fun hrefGateDecodesStrictlyAndBlocksRelayAndNonFileTargets() {
    assertEquals(FileRef("src/My File.kt", 12, 3), resolveFileLinkHref("src/My%20File.kt:12:3"))
    // A message link keeps its decoded coordinates on the span the opener receives.
    val parsed = parseInline("[보기](src/a%2Bb.ts#L4C2)")
    assertEquals(FileRef("src/a+b.ts", 4, 2), parsed.spans.single { it.style == InlineStyle.FILE_REF }.fileRef)

    for (blocked in listOf(
      "#L10", "?x=1", "//host/share/a.ts", // fragments, queries and network paths are not files
      "src/a%zz.ts", "src/%E0%A4.ts", // malformed escape or UTF-8, as decodeURIComponent throws
      "/s/token/a.ts", "/%73/token/a.ts", "/_multi/node/a.png", "/%255f%256dulti/a.png", // relay paths, before or after decoding
      "file%3A///etc/passwd",
    )) {
      assertNull(blocked, resolveFileLinkHref(blocked))
    }
  }

  @Test
  fun commodoreScopeNeverFallsBackToAnotherTheater() {
    val one = ChatFileScope.Commodore("c1", listOf(CommodoreTheater("t1", "Alpha", true)), 1)
    val two = ChatFileScope.Commodore("c2", listOf(CommodoreTheater("t1", "Alpha", true), CommodoreTheater("t2", "Beta", true)), 2)
    val unavailable = ChatFileScope.Commodore("c3", listOf(CommodoreTheater("t3", "Gone", false)), 1)
    val hidden = ChatFileScope.Commodore("c4", listOf(CommodoreTheater("t1", "Alpha", true)), 2)
    val relative = FileRef("src/App.kt", 42, 5)
    val absolute = FileRef("/work/beta/src/App.kt", 1)

    assertEquals(mapOf("commodoreId" to "c1", "theaterId" to "t1", "path" to "src/App.kt"), body(ChatFileContract.plan(one, relative)))
    // A relative path needs exactly one available Theater; the first one is never chosen for it.
    assertEquals(ChatFilePlan.Ambiguous, ChatFileContract.plan(two, relative))
    assertEquals(ChatFilePlan.Ambiguous, ChatFileContract.plan(unavailable, relative))
    assertEquals(ChatFilePlan.Ambiguous, ChatFileContract.plan(hidden, relative))
    // An absolute path omits theaterId so the server proves a single owner among the speaker's Theaters.
    assertEquals(mapOf("commodoreId" to "c2", "path" to absolute.path), body(ChatFileContract.plan(two, absolute)))
    assertEquals(ChatFilePlan.Ambiguous, ChatFileContract.plan(unavailable, absolute))
    assertEquals(ChatFilePlan.Ambiguous, ChatFileContract.plan(ChatFileScope.Commodore("c5", emptyList(), 0), absolute))
    // Objective scope never carries a Theater of its own choosing.
    assertEquals(mapOf("objectiveId" to "o1", "path" to "src/App.kt"), body(ChatFileContract.plan(ChatFileScope.Objective("o1"), relative)))
  }

  @Test
  fun previewAnswersAreTrustedOnlyAfterValidation() {
    val png = byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte(), 0x0D, 0x0A, 0x1A, 0x0A, 0, 0)
    fun ok(json: JSONObject) = ChatFileContract.decode(200, json.toString().toByteArray())
    fun image(mime: String, bytes: ByteArray) = ok(JSONObject().put("kind", "image").put("mime", mime).put("base64", Base64.getEncoder().encodeToString(bytes)))

    assertEquals(ChatFileOutcome.Text("<svg onload=x>"), ok(JSONObject().put("kind", "text").put("text", "<svg onload=x>")))
    assertTrue(image("image/png", png) is ChatFileOutcome.Image)
    assertEquals(failure(ChatFileFailure.UNSUPPORTED), image("image/svg+xml", png))
    assertEquals(failure(ChatFileFailure.UNSUPPORTED), image("image/jpeg", png)) // declared type must match the bytes
    assertEquals(failure(ChatFileFailure.TOO_LARGE), image("image/png", png + ByteArray(ChatFileContract.MAX_IMAGE_BYTES)))
    assertEquals(failure(ChatFileFailure.LOCAL_ONLY), ok(JSONObject().put("kind", "document").put("canonicalPath", "/x.pdf")))
    for ((reason, expected) in listOf(
      "outside_theater" to ChatFileFailure.OUTSIDE_THEATER, "not_found" to ChatFileFailure.NOT_FOUND,
      "too_large" to ChatFileFailure.TOO_LARGE, "unsupported" to ChatFileFailure.UNSUPPORTED,
    )) {
      assertEquals(failure(expected), ok(JSONObject().put("kind", "error").put("reason", reason)))
    }
    assertEquals(failure(ChatFileFailure.READ_ONLY), ChatFileContract.decode(403, """{"error":"monitoring_read_only"}""".toByteArray()))
    assertEquals(failure(ChatFileFailure.OUTSIDE_THEATER), ChatFileContract.decode(403, ByteArray(0)))
    assertEquals(failure(ChatFileFailure.UNSUPPORTED), ChatFileContract.decode(500, ByteArray(0)))
    assertEquals(failure(ChatFileFailure.FAILED), ChatFileContract.decode(200, "<html>".toByteArray()))
  }

  private fun failure(reason: ChatFileFailure) = ChatFileOutcome.Failure(reason)

  private fun body(plan: ChatFilePlan): Map<String, Any> {
    val json = JSONObject((plan as ChatFilePlan.Request).body)
    return json.keys().asSequence().associateWith { json.get(it) }
  }
}
