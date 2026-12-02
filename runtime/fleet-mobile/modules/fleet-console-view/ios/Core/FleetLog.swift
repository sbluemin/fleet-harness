import Foundation
import os

// 연결 파이프라인과 단일 게이트웨이의 진단 로그.
// 규격 3절 "기기 로그":
//   꼬리표(iOS 범주)는 `FleetGateway`. 경로, 쿼리, 주소, 쿠키, 링크, 본문은 절대 남기지 않는다.
//   gw console <METHOD> <status> <ms>ms
//   gw app <METHOD> <status> <ms>ms
//   gw other <METHOD> <status> <ms>ms
//   gw s <connectionId> <METHOD> <status> <ms>ms [<게이트웨이 오류>]
//   gw ws <connectionId> open <status>
//   gw ws <connectionId> end <ms>ms
//   gw ch <connectionId> open <status> [<게이트웨이 오류>]
//   gw ch <connectionId> end <status>
enum FleetLog {
  private static let logger = Logger(subsystem: "com.dotobokuri.fleet.mobile", category: "console")
  private static let gatewayLogger = Logger(subsystem: "com.dotobokuri.fleet.mobile", category: "FleetGateway")

  private static let sinkLock = NSLock()
  private static var _gatewaySink: ((String) -> Void)?
  private static var _storageDropSink: ((String) -> Void)?

  static func setGatewaySink(_ sink: ((String) -> Void)?) {
    sinkLock.lock()
    _gatewaySink = sink
    sinkLock.unlock()
  }

  static func setStorageDropSink(_ sink: ((String) -> Void)?) {
    sinkLock.lock()
    _storageDropSink = sink
    sinkLock.unlock()
  }

  static func stage(_ name: String) {
    logger.notice("stage: \(name, privacy: .public)")
  }

  static func failed(_ stage: String, _ reason: String) {
    logger.error("failed at \(stage, privacy: .public): \(reason, privacy: .public)")
  }

  static func note(_ message: String) {
    logger.notice("\(message, privacy: .public)")
  }

  /// 규격 4.1절: 저장 상한을 넘은 store 메시지는 버리고 기기 로그에 키 이름만 남긴다(값은 절대 기록하지 않는다).
  static func storageLimitExceeded(key: String) {
    logger.warning("storage limit exceeded for key: \(key, privacy: .public)")
    sinkLock.lock()
    let sink = _storageDropSink
    sinkLock.unlock()
    sink?(key)
  }

  // MARK: - FleetGateway (규격 3절 기기 로그, 두 플랫폼 동일 형식)

  static func gwConsole(method: String, status: Int, ms: Int) {
    emitGateway("gw console \(method) \(status) \(max(0, ms))ms")
  }

  static func gwApp(method: String, status: Int, ms: Int) {
    emitGateway("gw app \(method) \(status) \(max(0, ms))ms")
  }

  static func gwOther(method: String, status: Int, ms: Int) {
    emitGateway("gw other \(method) \(status) \(max(0, ms))ms")
  }

  static func gwServer(id: String, method: String, status: Int, ms: Int, error: String? = nil) {
    if let error, !error.isEmpty {
      emitGateway("gw s \(id) \(method) \(status) \(max(0, ms))ms \(error)")
    } else {
      emitGateway("gw s \(id) \(method) \(status) \(max(0, ms))ms")
    }
  }

  static func gwWsOpen(id: String, status: Int) {
    emitGateway("gw ws \(id) open \(status)")
  }

  static func gwWsEnd(id: String, ms: Int) {
    emitGateway("gw ws \(id) end \(max(0, ms))ms")
  }

  static func gwChannelOpen(id: String, status: Int, error: String? = nil) {
    if let error, !error.isEmpty {
      emitGateway("gw ch \(id) open \(status) \(error)")
    } else {
      emitGateway("gw ch \(id) open \(status)")
    }
  }

  static func gwChannelEnd(id: String, status: Int) {
    emitGateway("gw ch \(id) end \(status)")
  }

  static func gwStore(_ event: String) {
    emitGateway("gw store \(event)")
  }

  private static func emitGateway(_ line: String) {
    gatewayLogger.notice("\(line, privacy: .public)")
    sinkLock.lock()
    let sink = _gatewaySink
    sinkLock.unlock()
    sink?(line)
  }
}
