package com.dotobokuri.fleet.nativeapp.connections

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.Locale

/**
 * Bilingual (Korean / English) copy aligned with `runtime/fleet-mobile/shell/strings.ts`
 * and `runtime/fleet-screen/core/client/src/i18n/messages/{screen,chrome}.ts`.
 */
data class ConnectionsStrings(
  val isKorean: Boolean,
  val wordmark: String,
  val consolesTitle: String,
  val emptyTitle: String,
  val emptyBody: String,
  val addConsole: String,
  val addConsoleTitle: String,
  val addPlaceholder: String,
  val addSubmit: String,
  val linkHint: String,
  val scanQr: String,
  val clearInput: String,
  val connecting: String,
  val connect: String,
  val cancel: String,
  val save: String,
  val close: String,
  val manageThisConsole: String,
  val moreActions: String,
  val switchHere: String,
  val reconnect: String,
  val closeLocally: String,
  val repair: String,
  val repairTitle: String,
  val repairPlaceholder: String,
  val rename: String,
  val renameLabel: String,
  val forget: String,
  val forgetConfirmTitle: (String) -> String,
  val forgetConfirmBody: (String) -> String,
  val statusReady: String,
  val statusClosed: String,
  val statusUnpaired: String,
  val readOnly: String,
  val closedBody: String,
  val unpairedBody: String,
  val storageUnreadableNotice: String,
  val persistFailed: String,
  val emptyLinkError: String,
  val genericError: String,
  // QR scanner strings
  val scanCaption: String,
  val allowCamera: String,
  val openSettings: String,
  val openFromPhotos: String,
  val cameraAsk: String,
  val cameraOff: String,
  val cameraUnavailable: String,
  val notFleetCode: String,
  val noQrInPhoto: String,
  val photoUnreadable: String,
) {
  val scanAction get() = if (isKorean) "QR 스캔" else "Scan QR"
  val paste get() = if (isKorean) "붙여넣기" else "Paste"
  val fullControl get() = if (isKorean) "전체 제어" else "Full control"
  val forgetActiveBody get() = if (isKorean)
    "현재 연결이 즉시 끊기고 이 기기에서 연결 정보가 삭제돼요. 서버의 기기 등록은 유지돼요."
  else "This disconnects you immediately and removes the connection from this device. The device stays registered on the server."

  val storageUnavailable: String get() = if (isKorean)
    "보안 저장소를 열 수 없어요. 기기의 잠금을 해제하고 앱을 다시 열어 주세요."
  else "Secure storage is unavailable. Unlock your device and reopen the app."

  fun describeError(exception: FleetException): String = when (exception.code) {
    FleetErrorCode.INVALID_LINK ->
      if (isKorean) "액세스 링크를 읽지 못했어요. fleet://join 으로 시작하는 전체 링크를 확인해 주세요."
      else "This access link could not be read. Check the full fleet://join link and try again."
    FleetErrorCode.PIN_MISMATCH ->
      if (isKorean) "콘솔 인증서가 링크의 지문과 달라서 연결을 멈췄어요."
      else "The console certificate did not match the link fingerprint, so nothing was sent."
    FleetErrorCode.CERT_UNVERIFIED ->
      if (isKorean) "서버 인증서를 검증할 수 없어 연결을 거부했습니다."
      else "The server certificate could not be verified, so the connection was refused."
    FleetErrorCode.HOST_MISMATCH ->
      if (isKorean) "이 링크가 대상 콘솔과 맞지 않아요."
      else "This link does not match the target console."
    FleetErrorCode.ACCESS_DENIED ->
      if (isKorean) "이 세션 권한으로는 요청한 목록에 접근할 수 없어요."
      else "This session does not have permission to access the requested list."
    FleetErrorCode.REDIRECT_REFUSED ->
      if (isKorean) "보안을 위해 리디렉션 응답을 거부했습니다."
      else "Redirects were refused for security."
    FleetErrorCode.TOKEN_REJECTED ->
      if (isKorean) "액세스 링크가 만료되었거나 이미 사용됐어요. 해당 콘솔에서 새 링크를 만들어 주세요."
      else "This access link has expired or was already used. Create a new link on that console."
    FleetErrorCode.SESSION_ENDED -> closedBody
    FleetErrorCode.UNAUTHORIZED -> unpairedBody
    FleetErrorCode.PAIRED_DEVICE_LIMIT ->
      if (isKorean) "이 콘솔에 페어링할 수 있는 기기 한도에 닿았어요. 해당 콘솔에서 기존 기기를 정리한 뒤 다시 시도해 주세요."
      else "This console has reached its paired device limit. Remove an existing device on that console and try again."
    FleetErrorCode.TOO_MANY_ATTEMPTS -> {
      val seconds = exception.retryAfterSeconds
      if (isKorean) {
        if (seconds != null) "연결 시도가 너무 많아요. ${seconds}초 뒤 다시 시도해 주세요."
        else "연결 시도가 너무 많아요. 잠시 뒤 다시 시도해 주세요."
      } else {
        if (seconds != null) "Too many connection attempts. Try again in ${seconds}s."
        else "Too many connection attempts. Please try again shortly."
      }
    }
    FleetErrorCode.SERVER_BUSY -> {
      val seconds = exception.retryAfterSeconds
      if (isKorean) {
        if (seconds != null) "콘솔이 잠시 바빠요. ${seconds}초 뒤 다시 시도해 주세요."
        else "콘솔이 잠시 바빠요. 잠시 뒤 다시 시도해 주세요."
      } else {
        if (seconds != null) "The console is temporarily busy. Try again in ${seconds}s."
        else "The console is temporarily busy. Please try again shortly."
      }
    }
    FleetErrorCode.COOKIE_INVALID ->
      if (isKorean) "콘솔이 보낸 세션 쿠키를 받지 못했어요."
      else "The console's session cookie could not be accepted."
    FleetErrorCode.INVALID_RESPONSE ->
      if (isKorean) "콘솔 응답을 해석하지 못했어요."
      else "Could not read the console's response."
    FleetErrorCode.UNREACHABLE ->
      if (isKorean) "그 콘솔이 응답하지 않아요. 꺼져 있거나 다른 망에 있을 수 있어요."
      else "That console did not answer. It may be off, or on another network."
  }

  companion object {
    val KO = ConnectionsStrings(
      isKorean = true,
      wordmark = "Fleet",
      consolesTitle = "콘솔 목록",
      emptyTitle = "연결된 Fleet Console이 없습니다",
      emptyBody = "액세스 링크를 입력하거나 QR을 스캔해 콘솔을 추가하세요.",
      addConsole = "콘솔 추가",
      addConsoleTitle = "콘솔 추가",
      addPlaceholder = "액세스 링크 붙여넣기",
      addSubmit = "콘솔 추가",
      linkHint = "다른 Fleet Console에서 받은 링크를 그대로 붙여넣어 주세요. 각 콘솔은 링크의 인증서에 고정돼요.",
      scanQr = "QR",
      clearInput = "입력 지우기",
      connecting = "연결 중…",
      connect = "연결",
      cancel = "취소",
      save = "저장",
      close = "닫기",
      manageThisConsole = "이 콘솔 관리",
      moreActions = "콘솔 메뉴",
      switchHere = "이 콘솔로 전환",
      reconnect = "다시 연결",
      closeLocally = "연결 닫기",
      repair = "다시 페어링",
      repairTitle = "다시 페어링",
      repairPlaceholder = "새 액세스 링크 붙여넣기",
      rename = "이름 바꾸기",
      renameLabel = "콘솔 이름",
      forget = "콘솔 잊기",
      forgetConfirmTitle = { name -> "\"$name\" 콘솔을 잊을까요?" },
      forgetConfirmBody = { name ->
        "이 기기에서 $name 연결을 지울까요? 서버의 Console을 중지하거나 서버에서 페어링을 해제하지 않아요."
      },
      statusReady = "연결 가능",
      statusClosed = "연결 끊김",
      statusUnpaired = "다시 페어링 필요",
      readOnly = "읽기 전용",
      closedBody = "콘솔 연결이 닫혔어요. 다시 연결을 누르면 새로 붙습니다.",
      unpairedBody = "다시 페어링이 필요해요. 새 액세스 링크로 연결해 주세요.",
      storageUnreadableNotice = "저장된 콘솔 정보를 읽지 못해 새로 시작했어요. 필요한 콘솔을 다시 추가해 주세요.",
      persistFailed = "이 기기에 콘솔 정보를 저장하지 못했어요. 저장 공간을 확인하고 다시 시도해 주세요.",
      emptyLinkError = "액세스 링크를 붙여넣어 주세요.",
      genericError = "콘솔을 추가하지 못했어요. 다시 시도해 주세요.",
      scanCaption = "Console의 QR 코드를 비춰 주세요",
      allowCamera = "카메라 허용",
      openSettings = "Android 설정 열기",
      openFromPhotos = "사진에서 열기",
      cameraAsk = "Fleet은 코드를 읽을 때만 카메라를 써요. 아무것도 녹화하거나 보내지 않아요.",
      cameraOff = "Fleet의 카메라 접근이 꺼져 있어요. Android 설정에서 켜 주세요.",
      cameraUnavailable = "이 기기에서 사용할 수 있는 카메라를 찾지 못했어요.",
      notFleetCode = "Fleet 접속 링크가 아닌 코드예요.",
      noQrInPhoto = "사진에서 QR 코드를 찾지 못했어요.",
      photoUnreadable = "선택한 사진을 읽지 못했어요. 다른 사진으로 다시 시도해 주세요.",
    )

    val EN = ConnectionsStrings(
      isKorean = false,
      wordmark = "Fleet",
      consolesTitle = "Consoles",
      emptyTitle = "No Fleet Consoles connected",
      emptyBody = "Enter an access link or scan a QR code to connect a console.",
      addConsole = "Add console",
      addConsoleTitle = "Add console",
      addPlaceholder = "Paste access link",
      addSubmit = "Add console",
      linkHint = "Paste the link from another Fleet Console as-is. Each console is pinned to the certificate its link carried.",
      scanQr = "QR",
      clearInput = "Clear input",
      connecting = "Connecting…",
      connect = "Connect",
      cancel = "Cancel",
      save = "Save",
      close = "Close",
      manageThisConsole = "Manage this console",
      moreActions = "Console actions",
      switchHere = "Switch to this console",
      reconnect = "Reconnect",
      closeLocally = "Close connection",
      repair = "Re-pair",
      repairTitle = "Re-pair",
      repairPlaceholder = "Paste new access link",
      rename = "Rename",
      renameLabel = "Console name",
      forget = "Forget console",
      forgetConfirmTitle = { name -> "Forget \"$name\"?" },
      forgetConfirmBody = { name ->
        "Forget $name on this device? This does not stop the Console or revoke pairing on the server."
      },
      statusReady = "Ready",
      statusClosed = "Disconnected",
      statusUnpaired = "Re-pair required",
      readOnly = "Read-only",
      closedBody = "Disconnected from the console. Tap Reconnect to attach again.",
      unpairedBody = "Re-pairing is required. Connect with a new access link.",
      storageUnreadableNotice = "Saved console data could not be read, so Fleet started fresh. Add your consoles again.",
      persistFailed = "Could not save this console on this device. Check available storage and try again.",
      emptyLinkError = "Paste an access link.",
      genericError = "Could not add this console. Please try again.",
      scanCaption = "Point the camera at the console's QR code",
      allowCamera = "Allow camera",
      openSettings = "Open Android settings",
      openFromPhotos = "Open from photos",
      cameraAsk = "Fleet needs the camera to read the code. Nothing is recorded or sent anywhere.",
      cameraOff = "Camera access is turned off for Fleet. Turn it on in Android settings.",
      cameraUnavailable = "No usable camera was found on this device.",
      notFleetCode = "That code is not a Fleet access link.",
      noQrInPhoto = "No QR code was found in that photo.",
      photoUnreadable = "Could not read that photo. Please try another image.",
    )

    // The native shell currently ships in Korean. A device locale isn't an app language override.
    fun forLocale(locale: Locale = Locale.KOREAN): ConnectionsStrings =
      if (locale.language.equals("ko", ignoreCase = true)) KO else EN
  }
}
