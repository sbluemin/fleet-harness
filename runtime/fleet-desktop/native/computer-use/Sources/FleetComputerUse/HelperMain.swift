import AppKit
import Darwin
import Dispatch

private struct Request {
  let id: Int
  let method: String
  let params: Object
}

private final class Wire: @unchecked Sendable {
  private let outputLock = NSLock()
  private let streamLock = NSLock()
  private var continuation: AsyncStream<Request>.Continuation?

  func emit(_ row: Object) {
    guard var data = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) else { return }
    data.append(10)
    outputLock.lock(); defer { outputLock.unlock() }
    data.withUnsafeBytes { buf in
      guard let base = buf.baseAddress else { return }
      var offset = 0
      while offset < buf.count {
        let size = Darwin.write(STDOUT_FILENO, base.advanced(by: offset), buf.count - offset)
        if size > 0 { offset += size }
        else if size < 0 && errno == EINTR { continue }
        else { break }
      }
    }
  }

  func fail(id: Int?, _ error: HelperError, isAction: Bool = false) {
    var detail: Object = ["code": error.code, "message": error.message]
    if isAction { detail["dispatch"] = error.code == "timeout" ? "unknown" : "not_sent" }
    if let details = error.details { detail["details"] = details }
    emit(["id": id as Any? ?? NSNull(), "ok": false, "error": detail])
  }

  func closeStream() {
    streamLock.lock()
    let active = continuation
    continuation = nil
    streamLock.unlock()
    active?.finish()
  }

  func requests(
    onShutdown: @escaping @Sendable () -> Void,
    onEOF: @escaping @Sendable () -> Void
  ) -> AsyncStream<Request> {
    AsyncStream(bufferingPolicy: .bufferingOldest(128)) { stream in
      self.streamLock.lock()
      self.continuation = stream
      self.streamLock.unlock()
      DispatchQueue.global(qos: .userInitiated).async {
        let limit = 1_048_576
        var line = Data()
        var oversize = false
        var buffer = [UInt8](repeating: 0, count: 16_384)
        while true {
          let size = buffer.withUnsafeMutableBytes { Darwin.read(STDIN_FILENO, $0.baseAddress, $0.count) }
          if size < 0 && errno == EINTR { continue }
          if size <= 0 { break }
          for byte in buffer.prefix(size) {
            if byte == 10 {
              if oversize {
                self.fail(id: nil, HelperError("invalid_params", "JSON line too long"))
              } else if !line.isEmpty {
                self.accept(line, stream: stream, onShutdown: onShutdown)
              }
              line.removeAll(keepingCapacity: true)
              oversize = false
            } else if line.count < limit { line.append(byte) }
            else { oversize = true }
          }
        }
        if !oversize && !line.isEmpty { self.accept(line, stream: stream, onShutdown: onShutdown) }
        self.closeStream()
        onEOF()
      }
    }
  }

  private func accept(_ line: Data, stream: AsyncStream<Request>.Continuation, onShutdown: @Sendable () -> Void) {
    guard let row = (try? JSONSerialization.jsonObject(with: line)) as? Object else {
      fail(id: nil, HelperError("invalid_params", "expected JSON request object")); return
    }
    let id = try? boundedInt(row["id"], name: "id", default: -1, range: 0...9_007_199_254_740_991)
    guard let id, id >= 0, let method = row["method"] as? String, let params = row["params"] as? Object else {
      fail(id: id == -1 ? nil : id, HelperError("invalid_params", "id, method and params required")); return
    }
    if method == "shutdown" { onShutdown() }
    if case .dropped = stream.yield(Request(id: id, method: method, params: params)) {
      fail(id: id, HelperError("internal", "request_queue_full"))
    }
  }
}

final class DispatchRecord: @unchecked Sendable {
  private let lock = NSLock()
  private var confirmed: Object?

  func confirmed(via: String, notes: [String]) {
    lock.lock(); defer { lock.unlock() }
    confirmed = ["sent": true, "via": via, "notes": notes, "changes": [], "observation": "timeout"]
  }

  var timeoutResult: Object? {
    lock.lock(); defer { lock.unlock() }
    return confirmed
  }
}

private final class InputLifetime: @unchecked Sendable {
  private let lock = NSLock()
  private var current: Task<Object, Error>?
  private var closed = false

  var isClosed: Bool {
    lock.lock(); defer { lock.unlock() }
    return closed
  }

  func install(_ task: Task<Object, Error>) {
    lock.lock(); defer { lock.unlock() }
    if closed { task.cancel() } else { current = task }
  }

  func clear() { lock.lock(); current = nil; lock.unlock() }

  func cancelCurrent() {
    lock.lock(); defer { lock.unlock() }
    current?.cancel()
  }

  func close() {
    lock.lock(); defer { lock.unlock() }
    closed = true
    current?.cancel()
  }
}

private final class RequestDeadline: @unchecked Sendable {
  private var pending = true
  private let lock = NSLock()
  func take() -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard pending else { return false }
    pending = false
    return true
  }
}

private final class ShutdownExit: @unchecked Sendable {
  private let lock = NSLock()
  private var armed = false

  func schedule(afterMs ms: Int, code: Int32 = 0) {
    lock.lock()
    guard !armed else { lock.unlock(); return }
    armed = true
    lock.unlock()
    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .milliseconds(ms)) { _exit(code) }
  }
}

enum HelperMain {
  /// 취소·종료 시 진행 중이던 전면 복원(Foreground.restore 최대 800ms)과 커서 정리를 기다리는 상한(ms).
  private static let cleanupGraceMs = 1_200

  @MainActor static func run(arguments: [String]) {
    signal(SIGPIPE, SIG_IGN)
    signal(SIGTERM, SIG_IGN)
    let wire = Wire()
    let lifetime = InputLifetime()
    let exitGuard = ShutdownExit()
    let humanInput = HumanInputMonitor(onTriggered: {
      // 계약: 추가 payload 없이 단일 humanInput 이벤트만 송신하고 진행 중 입력을 즉시 취소한다.
      wire.emit(["event": "humanInput"])
      lifetime.cancelCurrent()
    })
    let service = HelperService(humanInput: humanInput)
    let terminate: @Sendable () -> Void = {
      humanInput.stop()
      lifetime.close()
      wire.closeStream()
      // MainActor가 네이티브 호출에 막힌 경우에도 부모 없이 입력 도우미가 남지 않으면서,
      // 전면 복원과 커서 숨김이 끝날 정리 유예를 보장한다.
      exitGuard.schedule(afterMs: cleanupGraceMs, code: 0)
      Task { @MainActor in service.hideCursor(animated: false) }
    }
    let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global(qos: .userInitiated))
    termSource.setEventHandler { terminate() }
    termSource.resume()
    let requests = wire.requests(
      onShutdown: {
        humanInput.stop()
        lifetime.cancelCurrent()
      },
      onEOF: terminate
    )
    Task { @MainActor in
      defer { termSource.cancel() }
      let check = await service.initialize()
      wire.emit(["event": "ready", "protocol": 1])
      wire.emit(["event": "selfCheck", "selfCheck": check])
      for await request in requests {
        if lifetime.isClosed { break }
        let deadline = RequestDeadline()
        let record = DispatchRecord()
        let task = Task { @MainActor in
          try Task.checkCancellation()
          return try await service.handle(method: request.method, params: request.params, record: record)
        }
        lifetime.install(task)
        let watchdog = DispatchWorkItem {
          guard deadline.take() else { return }
          humanInput.stop()
          task.cancel()
          // 타임아웃 뒤에는 이 프로세스에서 다음 입력을 받지 않는다. 호출자는 먼저 관측해야 한다.
          DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .milliseconds(400)) { _exit(1) }
          if let sent = record.timeoutResult { wire.emit(["id": request.id, "ok": true, "result": sent]) }
          else { wire.fail(id: request.id, HelperError("timeout"), isAction: request.method == "act") }
          Task { @MainActor in service.hideCursor(animated: false); _exit(1) }
        }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .seconds(15), execute: watchdog)
        let result = await task.result
        watchdog.cancel()
        lifetime.clear()
        guard deadline.take() else { break }
        switch result {
        case .success(let data):
          wire.emit(["id": request.id, "ok": true, "result": data])
          if request.method == "shutdown" {
            humanInput.stop()
            service.hideCursor(animated: false)
            _exit(0)
          }
        case .failure(let failure):
          if failure is CancellationError, let sent = record.timeoutResult {
            wire.emit(["id": request.id, "ok": true, "result": sent])
          } else if let helperError = failure as? HelperError {
            wire.fail(id: request.id, helperError, isAction: request.method == "act")
          } else if humanInput.isTriggered {
            wire.fail(id: request.id, HelperError("user_busy"), isAction: request.method == "act")
          } else {
            wire.fail(id: request.id, HelperError("internal"), isAction: request.method == "act")
          }
        }
        if lifetime.isClosed { break }
      }
      humanInput.stop()
      service.hideCursor(animated: false)
      _exit(0)
    }
  }
}
