package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.attachments.AttachmentEndpoint
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ObjectiveFilesTest {

  @Test
  fun routesValidateIdentifiersAndRejectPathTraversal() {
    val upload = AttachmentEndpoint.ObjectiveUpload("obj-1", "a & b.png")
    assertEquals("/api/v1/objectives/attachment/add?objectiveId=obj-1&name=a%20%26%20b.png", upload.pathAndQuery)
    val image = ObjectiveFileRoute.BriefImage("obj-1", "img-7")
    assertEquals("/api/v1/objectives/attachment/file?objectiveId=obj-1&attachmentId=img-7", image.pathAndQuery)
    assertTrue(runCatching { ObjectiveFileRoute.BriefImage("../other", "img-7") }.isFailure)
    assertTrue(runCatching { readBriefImage("not an image".byteInputStream()) }.isFailure)
    val oversized = ByteArray(ObjectiveFilesContract.MAX_FILE_BYTES + 1)
    val rejected = runCatching { readBriefImage(oversized.inputStream()) }.exceptionOrNull()
    assertEquals("attachment_too_large", (rejected as ObjectiveActionException).serverCode)
    val resultRoute = ObjectiveFileRoute.ResultFile("obj-1", "res-1", "ev-1")
    assertEquals(
      "/api/v1/objectives/result/file?objectiveId=obj-1&resultId=res-1&v=ev-1",
      resultRoute.pathAndQuery,
    )

    val sharedFileRoute = ObjectiveFileRoute.SharedFile("obj-1", "docs/my report.md", download = true)
    assertEquals(
      "/api/v1/objectives/shared/file?objectiveId=obj-1&path=docs%2Fmy%20report.md&download=1",
      sharedFileRoute.pathAndQuery,
    )

    val sharedChunkRoute = ObjectiveFileRoute.SharedChunk("obj-1", "logs/trace.log", offset = 786432L, version = "abc123")
    assertEquals(
      "/api/v1/objectives/shared/chunk?objectiveId=obj-1&path=logs%2Ftrace.log&offset=786432&version=abc123",
      sharedChunkRoute.pathAndQuery,
    )

    val badPaths = listOf("", "/etc/passwd", "../secret", "a/../b", "a\\b", "a//b", "a/b/", "a\u0000b")
    for (bad in badPaths) {
      assertFalse("Expected unsafe path to be rejected: $bad", ObjectiveFilesContract.isSafeSharedPath(bad))
      try {
        ObjectiveFileRoute.SharedFile("obj-1", bad)
        fail("Expected IllegalArgumentException for $bad")
      } catch (_: IllegalArgumentException) {
        // expected
      }
    }

    val badIds = listOf("", ".", "..", "a/b", "obj id", "a?b=c")
    for (bad in badIds) {
      assertFalse("Expected invalid id to be rejected: $bad", ObjectiveFilesContract.isValidIdentifier(bad))
    }
  }

  @Test
  fun safeExternalResultUrlEnforcesSchemeCredentialsAndPairedOrigin() {
    val paired = "https://192.168.0.41:56793"
    assertEquals(
      "https://github.com/sbluemin/fleet-harness/pull/3410",
      ObjectiveFilesContract.safeExternalResultUrl("https://github.com/sbluemin/fleet-harness/pull/3410", paired),
    )
    assertEquals(
      "https://claude.ai/artifact/demo-123",
      ObjectiveFilesContract.safeExternalResultUrl("  https://claude.ai/artifact/demo-123  ", paired),
    )
    assertNull(ObjectiveFilesContract.safeExternalResultUrl("https://192.168.0.41:56793/api/v1/status", paired))
    assertNull(ObjectiveFilesContract.safeExternalResultUrl("javascript:alert(1)", paired))
    assertNull(ObjectiveFilesContract.safeExternalResultUrl("file:///etc/passwd", paired))
    assertNull(ObjectiveFilesContract.safeExternalResultUrl("https://user:pass@github.com/a/b/pull/1", paired))
    assertNull(ObjectiveFilesContract.safeExternalResultUrl("/api/v1/objectives/shared/list", paired))
  }

  @Test
  fun parseSharedListFiltersUnsafePathsAndGroupsConsistently() {
    val json = """
      {
        "entries": [
          {"path": "captures/screen.png", "bytes": 2048, "modifiedAt": 1000, "kind": "image"},
          {"path": "docs/report.md", "bytes": 512, "modifiedAt": 3000, "kind": "text"},
          {"path": "docs/older.txt", "bytes": 100, "modifiedAt": 2000, "kind": "text"},
          {"path": "../escape.txt", "bytes": 10, "modifiedAt": 9999, "kind": "text"},
          {"path": "bundle/app.zip", "bytes": 4096, "modifiedAt": 1500, "kind": "file"},
          {"path": "src/main.ts", "bytes": 300, "modifiedAt": 2500, "kind": "text"}
        ],
        "truncated": true
      }
    """.trimIndent().toByteArray(Charsets.UTF_8)

    val list = ObjectiveFilesContract.parseSharedList(json)
    assertTrue(list.truncated)
    assertEquals(5, list.entries.size)
    assertTrue(list.entries.none { it.path.contains("..") })

    val groups = ObjectiveFilesContract.groupSharedFolderEntries(list.entries)
    assertEquals(
      listOf(SharedFolderGroupId.IMAGE, SharedFolderGroupId.DOC, SharedFolderGroupId.CODE, SharedFolderGroupId.OTHER),
      groups.map { it.id },
    )
    val docGroup = groups.first { it.id == SharedFolderGroupId.DOC }
    assertEquals(listOf("docs/report.md", "docs/older.txt"), docGroup.entries.map { it.path })

    val zipEntry = list.entries.first { it.path == "bundle/app.zip" }
    val imgEntry = list.entries.first { it.path == "captures/screen.png" }
    assertFalse(ObjectiveFilesContract.isPreviewable(zipEntry))
    assertTrue(ObjectiveFilesContract.isPreviewable(imgEntry))
  }

  @Test
  fun largeTextPreservesEveryCharacterAcrossUnicodeAndLongLineBoundaries() {
    val text = "line\r\n".repeat(512) + ("x".repeat(8191) + "😀").repeat(25) + "\nend"
    val chunks = ObjectiveFilesContract.textChunks(text)
    assertEquals(text, chunks.joinToString(""))
    assertTrue(chunks.size > 1)
    assertTrue(chunks.all { it.length <= 8192 && !it.last().isHighSurrogate() })
  }

  @Test
  fun parseSharedChunkDecodesBase64AndRejectsMalformedPayloads() {
    val payload = "안녕하세요 fleet chunk\n".toByteArray(Charsets.UTF_8)
    val b64 = Base64.getEncoder().encodeToString(payload)
    val json = """
      {
        "offset": 0,
        "next": 786432,
        "size": 900000,
        "version": "v1-sha",
        "type": "text/plain",
        "data": "$b64"
      }
    """.trimIndent().toByteArray(Charsets.UTF_8)

    val chunk = ObjectiveFilesContract.parseSharedChunk(json)
    assertEquals(0L, chunk.offset)
    assertEquals(786432L, chunk.next)
    assertEquals(900000L, chunk.size)
    assertEquals("v1-sha", chunk.version)
    assertEquals("안녕하세요 fleet chunk\n", chunk.data.decodeToString())

    try {
      ObjectiveFilesContract.parseSharedChunk("""{"offset":0,"size":10,"version":"v1","data":"!!!not-base64!!!"}""".toByteArray())
      fail("Expected FleetException for invalid base64")
    } catch (e: FleetException) {
      assertEquals(FleetErrorCode.INVALID_RESPONSE, e.code)
    }
  }

  @Test
  fun parseDirectObjectivePreservesEvidenceIdAndDimensionsForArchivedResults() {
    val body = """
      {
        "objective": {
          "id": "obj-arch-1",
          "commodoreId": "comm-1",
          "theaterId": "th-1",
          "title": "Archived objective",
          "archived": true,
          "done": {"at": 1700000000000},
          "results": [
            {
              "kind": "evidence",
              "id": "res-1",
              "evidenceId": "ev-999",
              "name": "capture.png",
              "mediaType": "image/png",
              "bytes": 4321,
              "width": 240,
              "height": 120,
              "capturedAt": 1700000000000,
              "createdAt": 1700000000000,
              "updatedAt": 1700000000000
            }
          ]
        }
      }
    """.trimIndent().toByteArray(Charsets.UTF_8)

    val item = ObjectivesResponseParser.parseDirectObjective(body, ObjectiveSelectionKey("comm-1", "obj-arch-1"))
    assertNotNull(item)
    assertTrue(item!!.archived)
    val evidence = item.results.single() as ObjectiveResultItem.Evidence
    assertEquals("ev-999", evidence.evidenceId)
    assertEquals(240, evidence.width)
    assertEquals(120, evidence.height)
    assertTrue(evidence.isImage)
  }
}
