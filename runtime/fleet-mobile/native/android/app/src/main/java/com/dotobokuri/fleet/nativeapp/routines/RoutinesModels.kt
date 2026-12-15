package com.dotobokuri.fleet.nativeapp.routines

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.util.Locale
import org.json.JSONException
import org.json.JSONObject

sealed interface RoutineSchedule {
  data class Daily(val time: String, val days: List<Int>) : RoutineSchedule
  data class Every(val minutes: Int) : RoutineSchedule
  data class Once(val atMs: Long) : RoutineSchedule
}

data class CommodoreRoutine(
  val id: String,
  val name: String,
  val task: String,
  val schedule: RoutineSchedule,
  val enabled: Boolean,
  val pausedBy: String?,
  val createdAtMs: Long,
  val updatedAtMs: Long,
  val lastRunAtMs: Long?,
)

data class CommodoreRoutinesSnapshot(
  val commodoreId: String,
  val routines: List<CommodoreRoutine>,
  val routineTimeZone: String?,
  val routineNextRuns: Map<String, Long>,
  val active: Boolean,
  val stateLanguage: String?,
) {
  val enabledCount: Int get() = routines.count { it.enabled }

  fun nextRunAtMs(routineId: String): Long? = routineNextRuns[routineId]
}

internal class RoutinesWireException(
  val status: Int? = null,
  val serverCode: String? = null,
  message: String? = null,
) : Exception(message ?: serverCode ?: status?.let { "http_$it" } ?: "invalid_response")

internal object RoutinesWire {
  fun decodeSnapshot(bytes: ByteArray, fallbackCommodoreId: String): CommodoreRoutinesSnapshot {
    val root = try {
      JSONObject(bytes.decodeToString(throwOnInvalidSequence = true))
    } catch (e: Exception) {
      throw RoutinesWireException(message = "invalid_response")
    }

    val commodoreId = root.optString("commodoreId").ifBlank { fallbackCommodoreId }
    val active = root.optBoolean("active", true)
    val state = root.optJSONObject("state") ?: JSONObject()
    val stateLanguage = state.optString("language").ifBlank { null }

    val routinesArray = state.optJSONArray("routines")
    val routines = buildList {
      if (routinesArray != null) {
        for (i in 0 until routinesArray.length()) {
          val item = routinesArray.optJSONObject(i) ?: continue
          decodeRoutine(item)?.let(::add)
        }
      }
    }

    val run = root.optJSONObject("run") ?: JSONObject()
    val routineTimeZone = run.optString("routineTimeZone").trim().ifBlank { null }
    val nextRuns = buildMap {
      val nextObj = run.optJSONObject("routineNextRuns")
      if (nextObj != null) {
        val keys = nextObj.keys()
        while (keys.hasNext()) {
          val key = keys.next()
          val raw = nextObj.opt(key)
          val ms = asLong(raw)
          if (ms != null) put(key, ms)
        }
      }
    }

    return CommodoreRoutinesSnapshot(
      commodoreId = commodoreId,
      routines = routines,
      routineTimeZone = routineTimeZone,
      routineNextRuns = nextRuns,
      active = active,
      stateLanguage = stateLanguage,
    )
  }

  fun decodeErrorCode(bytes: ByteArray): String? {
    return try {
      val obj = JSONObject(bytes.decodeToString())
      obj.optString("error").ifBlank { obj.optString("code").ifBlank { null } }
    } catch (_: JSONException) {
      null
    } catch (_: Exception) {
      null
    }
  }

  private fun decodeRoutine(obj: JSONObject): CommodoreRoutine? {
    val id = obj.optString("id").ifBlank { return null }
    val name = obj.optString("name")
    val task = obj.optString("task")
    val scheduleObj = obj.optJSONObject("schedule") ?: return null
    val schedule = decodeSchedule(scheduleObj) ?: return null
    val enabled = obj.optBoolean("enabled", false)
    val pausedBy = obj.optString("pausedBy").ifBlank { null }
    val createdAtMs = asLong(obj.opt("createdAt")) ?: 0L
    val updatedAtMs = asLong(obj.opt("updatedAt")) ?: createdAtMs
    val lastRunAtMs = asLong(obj.opt("lastRunAt"))
    return CommodoreRoutine(
      id = id,
      name = name,
      task = task,
      schedule = schedule,
      enabled = enabled,
      pausedBy = pausedBy,
      createdAtMs = createdAtMs,
      updatedAtMs = updatedAtMs,
      lastRunAtMs = lastRunAtMs,
    )
  }

  private fun decodeSchedule(obj: JSONObject): RoutineSchedule? {
    return when (obj.optString("kind")) {
      "daily" -> {
        val time = obj.optString("time").ifBlank { return null }
        val daysArr = obj.optJSONArray("days") ?: return null
        val days = buildList {
          for (i in 0 until daysArr.length()) {
            val value = asInt(daysArr.opt(i)) ?: continue
            if (value in 0..6) add(value)
          }
        }
        RoutineSchedule.Daily(time = time, days = days)
      }
      "every" -> {
        val minutes = asInt(obj.opt("minutes")) ?: return null
        if (minutes <= 0) return null
        RoutineSchedule.Every(minutes = minutes)
      }
      "once" -> {
        val atMs = asLong(obj.opt("at")) ?: return null
        RoutineSchedule.Once(atMs = atMs)
      }
      else -> null
    }
  }

  private fun asInt(raw: Any?): Int? = when (raw) {
    is Int -> raw
    is Long -> raw.toInt()
    is Number -> raw.toInt()
    else -> null
  }

  private fun asLong(raw: Any?): Long? = when (raw) {
    is Long -> raw
    is Int -> raw.toLong()
    is Number -> raw.toLong()
    else -> null
  }
}

internal data class RoutinesStrings(val isKorean: Boolean) {
  companion object {
    fun current(locale: Locale = Locale.getDefault()): RoutinesStrings =
      RoutinesStrings(isKorean = locale.language.equals("ko", ignoreCase = true))
  }

  val locale: Locale get() = if (isKorean) Locale.KOREA else Locale.US

  val title: String get() = if (isKorean) "루틴" else "Routines"
  val loading: String get() = if (isKorean) "불러오는 중…" else "Loading…"
  val retry: String get() = if (isKorean) "다시 시도" else "Retry"
  val emptyTitle: String get() = if (isKorean) {
    "등록된 루틴이 없어요. 사령관에게 반복하거나 한 번 할 일을 요청해 주세요."
  } else {
    "No routines yet. Ask the Commodore to schedule recurring or one-time work."
  }
  val emptyExample: String get() = if (isKorean) {
    "예: “평일 아침 9시에 보드를 점검해 줘”"
  } else {
    "For example: “Check the board at 9 a.m. on weekdays.”"
  }
  val daily: String get() = if (isKorean) "매일" else "Daily"
  val weekdays: String get() = if (isKorean) "평일" else "Weekdays"
  val turnOn: String get() = if (isKorean) "켜기" else "Turn on"
  val turnOff: String get() = if (isKorean) "끄기" else "Turn off"
  val runNow: String get() = if (isKorean) "즉시 실행" else "Run now"
  val ranNow: String get() = if (isKorean) {
    "사령관에게 이 루틴을 지금 실행하도록 요청했어요."
  } else {
    "Asked the Commodore to run this routine now."
  }
  val remove: String get() = if (isKorean) "삭제" else "Remove"
  val confirmRemove: String get() = if (isKorean) "한 번 더 눌러 삭제" else "Press again to remove"
  val removed: String get() = if (isKorean) {
    "루틴을 지웠어요. 사령관은 다음 턴에 알게 돼요."
  } else {
    "Routine removed. The Commodore will learn about it next turn."
  }
  val paused: String get() = if (isKorean) {
    "루틴을 껐어요. 이 루틴으로는 깨어나지 않아요."
  } else {
    "Routine turned off. It will not wake the Commodore."
  }
  val enabled: String get() = if (isKorean) {
    "루틴을 켰어요. 다음 일정부터 깨어나요."
  } else {
    "Routine turned on. It will wake the Commodore on its next schedule."
  }
  val taskLabel: String get() = if (isKorean) "할 일" else "Task"
  val scheduleLabel: String get() = if (isKorean) "일정" else "Schedule"
  val timeZoneLabel: String get() = if (isKorean) "시간대" else "Time zone"
  val nextRunLabel: String get() = if (isKorean) "다음 실행" else "Next run"
  val lastRunLabel: String get() = if (isKorean) "마지막 실행" else "Last run"
  val offLabel: String get() = if (isKorean) "꺼져 있어 실행하지 않아요" else "Off"
  val offBadge: String get() = if (isKorean) "꺼짐" else "Off"
  val accessDenied: String get() = if (isKorean) {
    "이 세션에서는 루틴을 관리할 수 없어요."
  } else {
    "This session cannot manage routines."
  }
  val commodoreInactive: String get() = if (isKorean) {
    "사령관이 비활성 상태라 지금 실행할 수 없어요."
  } else {
    "The Commodore is inactive and cannot run this routine now."
  }

  fun countSummary(enabled: Int, total: Int): String =
    if (isKorean) "${total}개 중 ${enabled}개 켜짐" else "$enabled of $total enabled"

  fun everyHours(n: Int): String =
    if (isKorean) "${n}시간마다" else "Every $n hours"

  fun everyMinutes(n: Int): String =
    if (isKorean) "${n}분마다" else "Every $n minutes"

  fun around(time: String): String =
    if (isKorean) "${time}경" else "Around $time"

  fun dailyAt(days: String, time: String): String =
    if (isKorean) "$days ${time}경" else "$days around $time"

  fun runNowPrompt(routine: CommodoreRoutine): String =
    if (isKorean) {
      "루틴 \"${routine.name}\" 작업을 지금 즉시 실행해 주세요:\n${routine.task}"
    } else {
      "Please run routine \"${routine.name}\" right now:\n${routine.task}"
    }

  fun failed(detail: String): String =
    if (isKorean) "요청을 처리하지 못했어요 ($detail)." else "Request failed ($detail)."
}

internal object RoutinesFormatter {
  fun scheduleWord(
    routine: CommodoreRoutine,
    strings: RoutinesStrings,
    timeZoneIdentifier: String?,
  ): String {
    val locale = strings.locale
    val zone = resolveZone(timeZoneIdentifier)

    return when (val schedule = routine.schedule) {
      is RoutineSchedule.Every -> {
        if (schedule.minutes >= 60 && schedule.minutes % 60 == 0) {
          strings.everyHours(schedule.minutes / 60)
        } else {
          strings.everyMinutes(schedule.minutes)
        }
      }
      is RoutineSchedule.Once -> {
        val pattern = if (strings.isKorean) "M월 d일 a h:mm" else "MMM d, h:mm a"
        val formatter = DateTimeFormatter.ofPattern(pattern, locale)
        val zoned = Instant.ofEpochMilli(schedule.atMs).atZone(zone)
        strings.around(formatter.format(zoned))
      }
      is RoutineSchedule.Daily -> {
        val timeText = formatDailyTime(schedule.time, locale)
        val days = schedule.days.filter { it in 0..6 }.distinct().sorted()
        val dayLabel = when {
          days.size == 7 -> strings.daily
          days == listOf(1, 2, 3, 4, 5) -> strings.weekdays
          else -> days.joinToString(" · ") { shortWeekday(it, locale) }
        }
        strings.dailyAt(dayLabel, timeText)
      }
    }
  }

  fun timeWord(
    epochMs: Long?,
    strings: RoutinesStrings,
    timeZoneIdentifier: String?,
  ): String {
    if (epochMs == null) return "—"
    val zone = resolveZone(timeZoneIdentifier)
    val formatter = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
      .withLocale(strings.locale)
    return formatter.format(Instant.ofEpochMilli(epochMs).atZone(zone))
  }

  private fun resolveZone(identifier: String?): ZoneId {
    if (!identifier.isNullOrBlank()) {
      try {
        return ZoneId.of(identifier)
      } catch (_: Exception) {
        // Fall back to system default zone.
      }
    }
    return ZoneId.systemDefault()
  }

  private fun formatDailyTime(hhmm: String, locale: Locale): String {
    val parts = hhmm.split(":")
    if (parts.size != 2) return hhmm
    val hour = parts[0].toIntOrNull() ?: return hhmm
    val minute = parts[1].toIntOrNull() ?: return hhmm
    if (hour !in 0..23 || minute !in 0..59) return hhmm
    val formatter = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale)
    return formatter.format(LocalTime.of(hour, minute))
  }

  private fun shortWeekday(jsDayIndex: Int, locale: Locale): String {
    val dayOfWeek = when (jsDayIndex) {
      0 -> DayOfWeek.SUNDAY
      1 -> DayOfWeek.MONDAY
      2 -> DayOfWeek.TUESDAY
      3 -> DayOfWeek.WEDNESDAY
      4 -> DayOfWeek.THURSDAY
      5 -> DayOfWeek.FRIDAY
      6 -> DayOfWeek.SATURDAY
      else -> return jsDayIndex.toString()
    }
    return dayOfWeek.getDisplayName(TextStyle.SHORT, locale)
  }
}
