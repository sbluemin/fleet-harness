package com.dotobokuri.fleet.nativeapp.data

data class AccessTarget(
  val origin: String,
  val hostname: String,
  val port: Int,
  val label: String,
  val token: String,
  val fingerprint: String,
) {
  fun toSavedConsole(): SavedConsole = SavedConsole(
    origin = origin,
    hostname = hostname,
    port = port,
    label = label,
    fingerprint = fingerprint,
  )
}

data class SavedConsole(
  val origin: String,
  val hostname: String,
  val port: Int,
  val label: String,
  val fingerprint: String,
) {
  val joinUrl: String get() = "$origin/api/v1/join"
  val commodoreListUrl: String get() = "$origin/api/v1/commodore/list"
  val avatarsUrl: String get() = "$origin/api/v1/avatars"
}

enum class CommodoreStatus(val labelKo: String, val labelEn: String) {
  WORKING("작업 중", "Working"),
  WAITING("확인 대기", "Waiting"),
  IDLE("대기", "Idle"),
  RETRYING("재시도 대기", "Retrying"),
  ERROR("오류", "Error"),
  OFF("꺼짐", "Off"),
  UNKNOWN("상태 확인 불가", "Status unavailable");

  fun label(isKorean: Boolean): String = if (isKorean) labelKo else labelEn
}

data class CommodoreTheater(val id: String, val label: String, val available: Boolean)

data class CommodoreSidebarSection(
  val id: String,
  val name: String,
  val collapsed: Boolean = false,
)

data class CommodoreSidebarLayout(
  val sections: List<CommodoreSidebarSection> = emptyList(),
  val membership: Map<String, String> = emptyMap(),
  val unsectionedCollapsed: Boolean = false,
) {
  companion object {
    val EMPTY = CommodoreSidebarLayout()
  }
}

data class CommodoreItem(
  val id: String,
  val name: String,
  val status: CommodoreStatus,
  val active: Boolean = false,
  val preview: String? = null,
  val lastAt: Long? = null,
  /** When the Commodore last answered, or 0. Only this makes a row unread; the person's own message never does. */
  val lastReplyAt: Long = 0L,
  val theaterCount: Int? = null,
  val runPhase: String? = null,
  val runStep: String? = null,
  val theaters: List<CommodoreTheater> = emptyList(),
)

data class AvatarLook(
  val base: Int,
  val tone: String? = null,
  /** The first drawn plain base the server keeps for 「Back to first」; null when the book has none. */
  val origin: Int? = null,
)

enum class FleetErrorCode {
  INVALID_LINK,
  PIN_MISMATCH,
  CERT_UNVERIFIED,
  HOST_MISMATCH,
  ACCESS_DENIED,
  REDIRECT_REFUSED,
  SESSION_ENDED,
  UNAUTHORIZED,
  TOKEN_REJECTED,
  PAIRED_DEVICE_LIMIT,
  TOO_MANY_ATTEMPTS,
  SERVER_BUSY,
  COOKIE_INVALID,
  UNREACHABLE,
  INVALID_RESPONSE,
}

class FleetException(
  val code: FleetErrorCode,
  val httpStatus: Int? = null,
  val retryAfterSeconds: Int? = null,
  cause: Throwable? = null,
) : Exception(code.name, cause) {
  fun userMessageKo(): String = when (code) {
    FleetErrorCode.INVALID_LINK -> "올바른 Fleet 연결 링크(fleet://join?code=...)가 아닙니다."
    FleetErrorCode.PIN_MISMATCH -> "서버 인증서 지문이 링크와 일치하지 않아 연결을 거부했습니다."
    FleetErrorCode.CERT_UNVERIFIED -> "서버 인증서를 검증할 수 없어 연결을 거부했습니다."
    FleetErrorCode.HOST_MISMATCH -> "서버 주소가 일치하지 않아 연결을 거부했습니다."
    FleetErrorCode.ACCESS_DENIED -> "이 세션 권한으로는 사령관 목록에 접근할 수 없습니다."
    FleetErrorCode.REDIRECT_REFUSED -> "보안을 위해 리디렉션 응답을 거부했습니다."
    FleetErrorCode.TOKEN_REJECTED -> "연결 링크가 만료되었거나 거부되었습니다. 새 링크를 발급해 주세요."
    FleetErrorCode.SESSION_ENDED -> "콘솔에서 세션을 종료했습니다. 다시 열어 연결하세요."
    FleetErrorCode.UNAUTHORIZED -> "세션이 만료되었거나 인증이 해제되었습니다. 다시 연결해 주세요."
    FleetErrorCode.PAIRED_DEVICE_LIMIT -> "연결할 수 있는 기기 수 한도에 도달했습니다."
    FleetErrorCode.TOO_MANY_ATTEMPTS -> {
      if (retryAfterSeconds != null) "요청이 너무 많습니다. ${retryAfterSeconds}초 후 다시 시도해 주세요."
      else "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요."
    }
    FleetErrorCode.SERVER_BUSY -> "콘솔 서버가 잠시 바쁩니다. 잠시 후 다시 시도해 주세요."
    FleetErrorCode.COOKIE_INVALID -> "서버 인증 응답 형식이 올바르지 않아 연결을 중단했습니다."
    FleetErrorCode.INVALID_RESPONSE -> "콘솔 응답을 해석할 수 없습니다."
    FleetErrorCode.UNREACHABLE -> "콘솔에 연결할 수 없습니다. 네트워크와 서버 상태를 확인해 주세요."
  }
}
