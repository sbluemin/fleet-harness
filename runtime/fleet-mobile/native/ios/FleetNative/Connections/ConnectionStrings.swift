import Foundation

struct ConnectionStrings: Sendable {
  let isKorean: Bool

  static var current: ConnectionStrings {
    ConnectionStrings(locale: FleetAppLanguage.resolvedLocaleIdentifier)
  }

  init(locale: String) {
    self.isKorean = locale.lowercased().hasPrefix("ko")
  }

  init(isKorean: Bool) {
    self.isKorean = isKorean
  }

  // MARK: - General & Empty State

  var wordmark: String { "Fleet" }
  var consolesTitle: String { isKorean ? "콘솔" : "Consoles" }
  var emptyTitle: String { isKorean ? "연결된 Fleet Console이 없습니다" : "No Fleet Consoles connected" }
  var emptyBody: String {
    isKorean
      ? "액세스 링크를 입력하거나 QR을 스캔해 콘솔을 추가하세요."
      : "Enter an access link or scan a QR code to connect a console."
  }
  var addConsole: String { isKorean ? "콘솔 추가" : "Add console" }
  var connect: String { isKorean ? "연결" : "Connect" }
  var connecting: String { isKorean ? "연결 중..." : "Connecting..." }
  var cancel: String { isKorean ? "취소" : "Cancel" }
  var close: String { isKorean ? "닫기" : "Close" }
  var save: String { isKorean ? "저장" : "Save" }
  var done: String { isKorean ? "완료" : "Done" }
  var clearInput: String { isKorean ? "입력 지우기" : "Clear input" }
  var linkPlaceholder: String { isKorean ? "액세스 링크 붙여넣기" : "Paste access link" }
  var repairPlaceholder: String { isKorean ? "새 액세스 링크 붙여넣기" : "Paste a new access link" }
  var qrShort: String { "QR" }
  var pasteFooter: String {
    isKorean
      ? "일회용 링크 토큰과 세션은 저장하지 않으며, 페어링 정보는 이 기기의 Keychain에만 보관됩니다."
      : "One-time tokens and sessions are never stored. Pairing info stays in this device's Keychain only."
  }

  // MARK: - Console States & Access Grade

  func stateLabel(_ state: ConsoleConnectionState) -> String {
    switch state {
    case .ready:
      return isKorean ? "연결 가능" : "Ready"
    case .closed:
      return isKorean ? "닫힘" : "Closed"
    case .unpaired:
      return isKorean ? "다시 페어링 필요" : "Re-pair needed"
    }
  }

  var currentBadge: String { isKorean ? "현재" : "Current" }
  var readOnlyBadge: String { isKorean ? "읽기 전용" : "Read-only" }
  var fullAccessBadge: String { isKorean ? "전체 제어" : "Full control" }

  func accessGradeLabel(_ grade: ConsoleAccessGrade) -> String {
    switch grade {
    case .full: return fullAccessBadge
    case .monitoring: return readOnlyBadge
    }
  }

  // MARK: - Console Management

  var manageConsole: String { isKorean ? "콘솔 관리" : "Manage console" }
  var switchHere: String { isKorean ? "이 콘솔로 전환" : "Switch to this console" }
  var closeConnection: String { isKorean ? "연결 닫기" : "Close connection" }
  var reconnect: String { isKorean ? "다시 연결" : "Reconnect" }
  var repair: String { isKorean ? "다시 페어링" : "Re-pair" }
  var rename: String { isKorean ? "이름 바꾸기" : "Rename" }
  var renameLabel: String { isKorean ? "콘솔 이름" : "Console name" }
  var forget: String { isKorean ? "콘솔 잊기" : "Forget console" }
  var moreActions: String { isKorean ? "콘솔 메뉴" : "Console actions" }

  func forgetConfirmTitle(name: String) -> String {
    isKorean ? "\"\(name)\" 콘솔을 잊을까요?" : "Forget \"\(name)\"?"
  }

  func forgetConfirmBody(name: String, isActive: Bool) -> String {
    if isActive {
      return isKorean
        ? "이 기기에서 \(name)을 잊으면 현재 연결이 즉시 끊겨요. Console은 계속 실행되고 서버의 기기 등록은 유지돼요."
        : "Forgetting \(name) immediately disconnects this device. The Console keeps running and this device stays registered on the server."
    }
    return isKorean
      ? "이 기기에서 \(name) 연결을 지울까요? Console을 중지하거나 서버에서 페어링을 해제하지 않아요."
      : "Forget \(name) on this device? This does not stop the Console or revoke pairing on the server."
  }

  var closedHint: String {
    isKorean
      ? "이 콘솔의 연결이 닫혀 있습니다. ‘다시 연결’을 눌러 수동으로 연결하세요."
      : "This console is closed. Tap Reconnect to connect manually."
  }

  var unpairedHint: String {
    isKorean
      ? "페어링이 만료되었거나 해제되었습니다. 새 액세스 링크로 다시 페어링하세요."
      : "Pairing expired or was revoked. Re-pair with a new access link."
  }

  // MARK: - Connected Devices

  var devicesTitle: String { isKorean ? "접속 기기" : "Connected devices" }

  func devicesCount(_ count: Int) -> String {
    if isKorean { return "접속 기기 \(count)대" }
    return count == 1 ? "1 connected device" : "\(count) connected devices"
  }

  func deviceDetail(isThisDevice: Bool, isOnline: Bool) -> String {
    let state = isOnline ? (isKorean ? "접속 중" : "Online") : (isKorean ? "자리 비움" : "Away")
    return isThisDevice ? "\(isKorean ? "이 기기" : "This device") · \(state)" : state
  }

  // MARK: - QR Scanner

  var scanQR: String { isKorean ? "QR 스캔" : "Scan QR" }
  var openFromPhotos: String { isKorean ? "사진에서 열기" : "Open from Photos" }
  var scanCaption: String {
    isKorean ? "Console의 QR 코드를 비춰 주세요" : "Point the camera at the console's QR code"
  }
  var allowCamera: String { isKorean ? "카메라 허용" : "Allow camera" }
  var openSettings: String { isKorean ? "설정 열기" : "Open Settings" }
  var cameraAsk: String {
    isKorean
      ? "Fleet은 코드를 읽을 때만 카메라를 써요. 아무것도 녹화하거나 보내지 않아요."
      : "Fleet needs the camera to read the code. Nothing is recorded or sent anywhere."
  }
  var cameraOff: String {
    isKorean
      ? "Fleet의 카메라 접근이 꺼져 있어요. 설정에서 켜 주세요."
      : "Camera access is turned off for Fleet. Turn it on in Settings."
  }
  var cameraUnavailable: String {
    isKorean
      ? "이 기기에서는 카메라를 사용할 수 없어요. 사진에서 QR을 열거나 링크를 붙여넣어 주세요."
      : "Camera is unavailable on this device. Open a QR from Photos or paste the access link."
  }
  var notFleetCode: String {
    isKorean ? "Fleet 접속 링크가 아닌 코드예요." : "That code is not a Fleet access link."
  }
  var photoNoQRFound: String {
    isKorean ? "사진에서 유효한 Fleet QR 코드를 찾지 못했어요." : "No valid Fleet QR code was found in that photo."
  }
  var photoTooLarge: String {
    isKorean ? "사진 크기가 너무 커서 읽을 수 없어요." : "That photo is too large to scan."
  }

  // MARK: - Errors

  var persistenceFailed: String {
    isKorean
      ? "연결 정보를 기기 Keychain에 저장하지 못했어요. 다시 시도해 주세요."
      : "Could not save the console to this device's Keychain. Try again."
  }

  var sessionEndedMessage: String {
    isKorean
      ? "콘솔 세션이 종료되어 연결을 닫았습니다. ‘다시 연결’을 눌러 연결하세요."
      : "The console session ended and was closed locally. Use Reconnect to connect manually."
  }

  var unpairedErrorMessage: String {
    isKorean
      ? "페어링이 유효하지 않습니다. 새 연결 링크로 다시 페어링해 주세요."
      : "Pairing is no longer valid. Re-pair with a new access link."
  }

  var monitoringWriteBlocked: String {
    isKorean
      ? "모니터링 권한에서는 읽기만 가능합니다."
      : "Monitoring access is read-only."
  }

  var invalidRequestMessage: String {
    isKorean
      ? "요청 형식이 올바르지 않아 콘솔에 보낼 수 없습니다."
      : "The request could not be sent because it is invalid."
  }

  func describe(_ error: ConsoleClientError) -> String {
    if isKorean {
      switch error {
      case .sessionEnded:
        return sessionEndedMessage
      case .invalidRequest:
        return invalidRequestMessage
      default:
        return error.koreanMessage
      }
    }
    switch error {
    case .invalidLink:
      return "That is not a valid Fleet access link (fleet://join)."
    case .invalidRequest:
      return invalidRequestMessage
    case .pinMismatch:
      return "Blocked because the console certificate fingerprint did not match."
    case .certificateUnverified(let reason):
      switch reason {
      case .expired:
        return "The console certificate has expired."
      case .notYetValid:
        return "The console certificate is not valid yet."
      case .hostnameMismatch:
        return "The console certificate host (SAN) does not match this address."
      case .notLeaf, .missingLeaf:
        return "Blocked because the server certificate is not a valid leaf certificate."
      case .pinMismatch:
        return "Blocked because the console certificate fingerprint did not match."
      }
    case .redirectRefused:
      return "Blocked due to an unexpected redirect response."
    case .invalidCookie:
      return "The console authentication cookie violated security policy."
    case .sessionEnded:
      return sessionEndedMessage
    case .unauthorized:
      return "Authentication failed or the link expired. Issue a new access link."
    case .hostMismatch:
      return "Console host or origin verification failed."
    case .monitoringAccessDenied:
      return "Full control access is required for this action."
    case .pairedDeviceLimit:
      return "The paired device limit has been reached on this console."
    case .rateLimited(let seconds):
      if let seconds {
        return "Too many attempts. Try again in \(seconds)s."
      }
      return "Too many attempts. Try again shortly."
    case .serverBusy(let seconds):
      if let seconds {
        return "The console is busy. Try again in \(seconds)s."
      }
      return "The console is temporarily unavailable. Try again shortly."
    case .unreachable:
      return "Could not reach the console. Check your network and console status."
    case .invalidResponse:
      return "Could not parse the console response."
    case .httpStatus(let code):
      return "Console request failed (HTTP \(code))."
    }
  }
}
