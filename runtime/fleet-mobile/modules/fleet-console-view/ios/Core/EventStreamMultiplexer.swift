import Foundation
import Network

// 규격 3절 "이벤트 스트림은 하나로 묶는다".
// - 앱 전체에 내려오는 단일 SSE 스트림(`GET /app/v1/events`)에 모든 서버의 모든 SSE 채널(최대 64개)을 실어 보낸다.
// - 모든 채널은 스레드를 붙잡지 않는 `AsyncPinnedSocket` + `NWConnection` 콜백으로 동작한다(단일 ioQueue).
// - 한 서버가 응답 머리를 늦게 주거나 이벤트 중간에 멈춰도 다른 채널의 이벤트는 지연 없이 제때 내려온다.
// - 내려보내는 쓰기는 이벤트 단위로 직렬화돼 한 이벤트의 줄이 다른 이벤트와 절대 섞이지 않는다.
// - 내려오는 스트림이 끊기면(FIN/RST/오류) 즉시 감지해 그 스트림의 모든 업스트림 채널 소켓을 닫는다.
// - 채널이 비지 않은 reason이 실린 401(값 무관)로 끝나면 규격 5.1절대로 동기 커밋으로 closed를 세운다.

public final class EventStreamMultiplexer: AppEventStreamServing, @unchecked Sendable {
  public static let maxChannelsPerStream = 64
  public static let keepaliveIntervalSeconds = 15
  private static let maxPendingWriteBytes = 4 * 1024 * 1024

  private weak var gateway: AppGateway?
  private let ioQueue: DispatchQueue
  private var streams: [String: StreamSession] = [:]
  private let countLock = NSLock()
  private var activeStreamCount = 0
  private var activeChannelCount = 0
  /// 묶음 스트림 keepalive 주석 송신 주기(기본 15초; 테스트에서만 단축 설정).
  var keepaliveIntervalMs: Int = EventStreamMultiplexer.keepaliveIntervalSeconds * 1_000

  public init(gateway: AppGateway) {
    self.gateway = gateway
    self.ioQueue = gateway.ioQueue
  }

  /// 활성 스트림 수 및 총 활성 채널 수(테스트·진단용, ioQueue.sync 없이 잠금 스냅샷 반환).
  public func snapshotCounts() -> (streams: Int, channels: Int) {
    countLock.lock(); defer { countLock.unlock() }
    return (activeStreamCount, activeChannelCount)
  }

  private func syncCounts() {
    let s = streams.count
    let c = streams.values.reduce(0) { $0 + $1.channels.count }
    countLock.lock()
    activeStreamCount = s
    activeChannelCount = c
    countLock.unlock()
  }

  // MARK: - AppEventStreamServing

  func openStream(client: AsyncByteStream, onClose: @escaping () -> Void) {
    ioQueue.async { [weak self] in
      guard let self else { client.close(); onClose(); return }
      let streamId = UUID().uuidString.lowercased()
      let session = StreamSession(
        id: streamId,
        client: client,
        ioQueue: self.ioQueue,
        keepaliveIntervalMs: max(10, self.keepaliveIntervalMs),
        onChannelsChanged: { [weak self] in self?.syncCounts() },
        onClosed: { [weak self] in
          self?.handleStreamClosed(streamId: streamId, onClose: onClose)
        }
      )
      self.streams[streamId] = session
      self.syncCounts()
      session.start()
    }
  }

  func openChannel(streamId: String, body: Data, completion: @escaping (Data, Int) -> Void) {
    ioQueue.async { [weak self] in
      guard let self, let gateway = self.gateway else {
        completion(HttpWire.plainResponse(status: 503, reason: "Service Unavailable", text: "Gateway closed\n"), 503)
        return
      }
      guard let session = self.streams[streamId], !session.isClosed else {
        completion(HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Unknown stream\n"), 404)
        return
      }
      guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
            let serverId = obj["server"] as? String,
            let rawPath = obj["path"] as? String,
            TargetStore.isValidId(serverId) else {
        completion(HttpWire.plainResponse(status: 400, reason: "Bad Request", text: "Bad Request\n"), 400)
        return
      }
      // 규격 3절·5.1절: /api/v1/ 밖 경로, /api/v1/join(쿼리·대소문자·인코딩 무관),
      // 공백·제어 문자(0x00–0x20, 0x7f), %2e·%2f·%5c, .., //, \ 모두 서버로 보내지 않고 404.
      guard Self.isSafeApiPath(rawPath) else {
        completion(HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), 404)
        return
      }

      guard let record = gateway.targetStore.find(id: serverId) else {
        FleetLog.gwChannelOpen(id: serverId, status: 404, error: "unknown_server")
        completion(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
        return
      }

      if record.closed {
        FleetLog.gwChannelOpen(id: serverId, status: 403, error: "closed")
        completion(HttpWire.gatewayError(status: 403, reason: "Forbidden", code: "closed"), 403)
        return
      }

      if gateway.targetState(for: record) == .unpaired {
        FleetLog.gwChannelOpen(id: serverId, status: 401, error: "unpaired")
        completion(HttpWire.gatewayError(status: 401, reason: "Unauthorized", code: "unpaired"), 401)
        return
      }

      if session.channels.count >= Self.maxChannelsPerStream {
        FleetLog.gwChannelOpen(id: serverId, status: 503, error: "busy")
        completion(HttpWire.gatewayError(status: 503, reason: "Service Unavailable", code: "busy"), 503)
        return
      }

      guard let permit = gateway.quota.acquire(targetId: serverId) else {
        FleetLog.gwChannelOpen(id: serverId, status: 503, error: "busy")
        completion(HttpWire.gatewayError(status: 503, reason: "Service Unavailable", code: "busy"), 503)
        return
      }

      let channelId = session.allocateChannelId()
      let channel = UpstreamChannel(
        channelId: channelId,
        targetId: serverId,
        target: record.target,
        path: rawPath,
        permit: permit,
        gateway: gateway,
        session: session,
        ioQueue: self.ioQueue
      )
      session.channels[channelId] = channel
      self.syncCounts()
      channel.start()

      let replyBody = Data("{\"channel\":\"\(channelId)\"}".utf8)
      completion(HttpWire.jsonResponse(status: 200, reason: "OK", body: replyBody), 200)
    }
  }

  func closeChannel(streamId: String, channelId: String, completion: @escaping (Data, Int) -> Void) {
    ioQueue.async { [weak self] in
      guard let self else {
        completion(HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), 404)
        return
      }
      guard let session = self.streams[streamId], !session.isClosed else {
        completion(HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Unknown stream\n"), 404)
        return
      }
      if let channel = session.channels.removeValue(forKey: channelId) {
        self.syncCounts()
        channel.closeFromClient()
      }
      completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
    }
  }

  func closeTargetChannels(targetId: String, gwError: String = "unknown_server") {
    ioQueue.async { [weak self] in
      guard let self else { return }
      var changed = false
      for session in self.streams.values {
        let matching = session.channels.values.filter { $0.targetId == targetId }
        for channel in matching {
          session.channels.removeValue(forKey: channel.channelId)
          changed = true
          channel.closeForTarget(gwError: gwError)
        }
      }
      if changed { self.syncCounts() }
    }
  }

  func closeAll() {
    ioQueue.async { [weak self] in
      guard let self else { return }
      let all = Array(self.streams.values)
      self.streams.removeAll()
      self.syncCounts()
      for session in all {
        session.close()
      }
    }
  }

  private func handleStreamClosed(streamId: String, onClose: @escaping () -> Void) {
    streams.removeValue(forKey: streamId)
    syncCounts()
    onClose()
  }

  static func isSafeApiPath(_ rawPath: String) -> Bool {
    AppGatewayRouter.isSafeRelayApiTarget(rawPath)
  }

  // MARK: - Downstream SSE stream session (단일 ioQueue에서 실행)

  private final class StreamSession {
    let id: String
    let client: AsyncByteStream
    let ioQueue: DispatchQueue
    private let keepaliveIntervalMs: Int
    private let onChannelsChanged: () -> Void
    private let onClosed: () -> Void

    var channels: [String: UpstreamChannel] = [:]
    private var nextSeq: Int = 0
    private var keepaliveTimer: DispatchSourceTimer?
    private var writeQueue: [Data] = []
    private var pendingBytes: Int = 0
    private var writing = false
    private(set) var isClosed = false

    init(
      id: String,
      client: AsyncByteStream,
      ioQueue: DispatchQueue,
      keepaliveIntervalMs: Int,
      onChannelsChanged: @escaping () -> Void,
      onClosed: @escaping () -> Void
    ) {
      self.id = id
      self.client = client
      self.ioQueue = ioQueue
      self.keepaliveIntervalMs = keepaliveIntervalMs
      self.onChannelsChanged = onChannelsChanged
      self.onClosed = onClosed
    }

    func allocateChannelId() -> String {
      nextSeq += 1
      return String(nextSeq)
    }

    func start() {
      // 1. SSE 응답 머리 + 첫 hello 이벤트를 즉시 내려보낸다.
      var headers = Headers()
      headers.append(name: "Content-Type", value: "text/event-stream; charset=utf-8")
      headers.append(name: "Cache-Control", value: "no-store")
      headers.append(name: "X-Content-Type-Options", value: "nosniff")
      headers.append(name: "Transfer-Encoding", value: "chunked")
      headers.append(name: "Connection", value: "close")

      let head = HttpWire.head(startLine: "HTTP/1.1 200 OK", headers: headers)
      let helloFrame = Data("event: hello\ndata: {\"stream\":\"\(id)\"}\n\n".utf8)
      var initial = head
      initial.append(HttpWire.httpChunk(helloFrame))
      enqueueRaw(initial)

      // 2. 내려오는 스트림의 끊김(FIN/RST/취소)을 즉시 감지한다.
      client.connection.stateUpdateHandler = { [weak self] state in
        guard let self else { return }
        switch state {
        case .failed, .cancelled:
          self.close()
        default:
          break
        }
      }
      armDisconnectWatch()

      // 3. 15초마다(기본) 주석 줄로 살아 있음을 알린다(규격 3절).
      let timer = DispatchSource.makeTimerSource(queue: ioQueue)
      timer.schedule(
        deadline: .now() + .milliseconds(keepaliveIntervalMs),
        repeating: .milliseconds(keepaliveIntervalMs)
      )
      timer.setEventHandler { [weak self] in
        self?.enqueueSseComment(":keepalive\n\n")
      }
      keepaliveTimer = timer
      timer.resume()
    }

    /// 이벤트 단위로 직렬화해 큐에 넣는다(한 이벤트의 줄들이 다른 이벤트와 섞이지 않는다).
    func sendEvent(name: String, jsonObject: [String: Any]) {
      guard !isClosed else { return }
      guard let jsonData = try? JSONSerialization.data(withJSONObject: jsonObject, options: [.sortedKeys]),
            let jsonText = String(data: jsonData, encoding: .utf8) else { return }
      let frame = Data("event: \(name)\ndata: \(jsonText)\n\n".utf8)
      enqueueRaw(HttpWire.httpChunk(frame))
    }

    func enqueueSseComment(_ comment: String) {
      guard !isClosed else { return }
      enqueueRaw(HttpWire.httpChunk(Data(comment.utf8)))
    }

    func removeChannel(_ channelId: String) {
      if channels.removeValue(forKey: channelId) != nil {
        onChannelsChanged()
      }
    }

    func close() {
      guard !isClosed else { return }
      isClosed = true
      keepaliveTimer?.cancel()
      keepaliveTimer = nil
      client.connection.stateUpdateHandler = nil
      writeQueue.removeAll()
      pendingBytes = 0

      // 이 스트림의 모든 업스트림 채널 소켓을 즉시 닫는다.
      let openChannels = Array(channels.values)
      channels.removeAll()
      for ch in openChannels {
        ch.closeFromStreamDisconnect()
      }

      client.close()
      onClosed()
    }

    private func armDisconnectWatch() {
      guard !isClosed else { return }
      client.connection.receive(minimumIncompleteLength: 1, maximumLength: 16) { [weak self] _, _, isComplete, error in
        guard let self, !self.isClosed else { return }
        if isComplete || error != nil {
          self.close()
        } else {
          self.armDisconnectWatch()
        }
      }
    }

    private func enqueueRaw(_ data: Data) {
      guard !isClosed else { return }
      if pendingBytes + data.count > EventStreamMultiplexer.maxPendingWriteBytes {
        // 소비하지 못하는 죽은 클라이언트가 메모리를 채우지 않게 스트림을 닫는다.
        close()
        return
      }
      writeQueue.append(data)
      pendingBytes += data.count
      pumpWrites()
    }

    private func pumpWrites() {
      guard !isClosed, !writing, !writeQueue.isEmpty else { return }
      writing = true
      let next = writeQueue.removeFirst()
      pendingBytes = max(0, pendingBytes - next.count)
      client.send(next) { [weak self] ok in
        guard let self else { return }
        self.writing = false
        if !ok {
          self.close()
          return
        }
        self.pumpWrites()
      }
    }
  }

  // MARK: - Per-channel upstream reader (단일 ioQueue에서 비동기 실행)

  private final class UpstreamChannel {
    let channelId: String
    let targetId: String
    let target: PersistedTarget
    let path: String

    private let permit: RelayQuota.Permit
    private weak var gateway: AppGateway?
    private weak var session: StreamSession?
    private let ioQueue: DispatchQueue

    private var cancelConnect: (() -> Void)?
    private var upstreamSocket: AsyncPinnedSocket?
    private var upstreamStream: AsyncByteStream?
    private var parser = SseFrameParser()
    private var openedStatus: Int?
    private var ended = false

    init(
      channelId: String,
      targetId: String,
      target: PersistedTarget,
      path: String,
      permit: RelayQuota.Permit,
      gateway: AppGateway,
      session: StreamSession,
      ioQueue: DispatchQueue
    ) {
      self.channelId = channelId
      self.targetId = targetId
      self.target = target
      self.path = path
      self.permit = permit
      self.gateway = gateway
      self.session = session
      self.ioQueue = ioQueue
    }

    func start() {
      guard let gateway else { finish(status: 0, gwError: "unreachable", reason: nil, emitX: true); return }
      cancelConnect = gateway.remote.openAsyncPinnedSocket(target, failFastOnRefusal: true, queue: ioQueue) { [weak self] result in
        guard let self, !self.ended else {
          if case .success(let sock) = result { sock.close() }
          return
        }
        self.cancelConnect = nil
        switch result {
        case .failure(let failure):
          let gwErr = (failure.code == "remote_link_fingerprint_mismatch" || failure.code == "remote_link_unverified")
            ? "pin_mismatch" : "unreachable"
          FleetLog.gwChannelOpen(id: self.targetId, status: 502, error: gwErr)
          self.finish(status: 0, logEndStatus: 502, gwError: gwErr, reason: nil, emitX: true)

        case .success(let socket):
          self.upstreamSocket = socket
          let stream = AsyncByteStream(connection: socket.connection, queue: self.ioQueue)
          self.upstreamStream = stream
          self.sendRequest(on: stream)
        }
      }
    }

    func closeFromClient() {
      finish(status: openedStatus ?? 0, logEndStatus: openedStatus ?? 0, gwError: nil, reason: nil, emitX: false)
    }

    func closeFromStreamDisconnect() {
      finish(status: openedStatus ?? 0, logEndStatus: openedStatus ?? 0, gwError: nil, reason: nil, emitX: false)
    }

    func closeForTarget(gwError: String) {
      let fallbackStatus = gwError == "closed" ? 403 : 404
      finish(status: 0, logEndStatus: openedStatus ?? fallbackStatus, gwError: gwError, reason: nil, emitX: true)
    }

    private func sendRequest(on stream: AsyncByteStream) {
      guard !ended, let gateway else { return }
      let remoteCookie: String?
      let departureGeneration: UInt64
      do {
        (remoteCookie, departureGeneration) = try gateway.cookieStore.readRemoteWithGeneration(target.origin, target.port)
      } catch {
        FleetLog.gwChannelOpen(id: targetId, status: 502, error: "unreachable")
        finish(status: 0, logEndStatus: 502, gwError: "unreachable", reason: nil, emitX: true)
        return
      }

      var headers = Headers()
      headers.append(name: "Host", value: target.authority)
      headers.append(name: "Accept", value: "text/event-stream")
      headers.append(name: "Cache-Control", value: "no-cache")
      headers.append(name: "Origin", value: target.origin)
      if let remoteCookie {
        headers.append(name: "Cookie", value: remoteCookie)
      }
      headers.append(name: "Connection", value: "close")

      let head = HttpWire.head(startLine: "GET \(path) HTTP/1.1", headers: headers)
      stream.send(head) { [weak self] ok in
        guard let self, !self.ended else { return }
        guard ok else {
          FleetLog.gwChannelOpen(id: self.targetId, status: 502, error: "unreachable")
          self.finish(status: 0, logEndStatus: 502, gwError: "unreachable", reason: nil, emitX: true)
          return
        }
        self.readResponseHead(on: stream, departureGeneration: departureGeneration)
      }
    }

    private func readResponseHead(on stream: AsyncByteStream, departureGeneration: UInt64) {
      stream.readHttpHead(timeoutMs: AppGateway.upstreamHeaderTimeoutMs) { [weak self] result in
        guard let self, !self.ended, let gateway = self.gateway else { return }
        let response: HttpResponse
        do {
          let lines = try result.get()
          response = try HttpCodec.parseResponseLines(lines, requestMethod: "GET")
        } catch {
          FleetLog.gwChannelOpen(id: self.targetId, status: 502, error: "unreachable")
          self.finish(status: 0, logEndStatus: 502, gwError: "unreachable", reason: nil, emitX: true)
          return
        }

        if (300...399).contains(response.code) {
          FleetLog.gwChannelOpen(id: self.targetId, status: 502, error: "unreachable")
          self.finish(status: 0, logEndStatus: 502, gwError: "unreachable", reason: nil, emitX: true)
          return
        }

        let setCookies = response.headers.values("Set-Cookie")
        if !setCookies.isEmpty {
          // 규격 5.1절 쿠키 세대: 떠날 때의 세대가 현재와 같을 때만 반영, 다르면 쿠키만 버리고 응답은 그대로 넘긴다.
          do {
            _ = try gateway.cookieStore.applyIfCurrent(
              self.target.origin,
              self.target.port,
              setCookies,
              expectedGeneration: departureGeneration,
              advanceGeneration: false
            )
          } catch {
            /* drop invalid */
          }
        }

        // 401: 본문(최대 4 KiB)에서 비지 않은 reason이 실려 있으면(값 무관) 동기 커밋으로 closed 표시
        if response.code == 401 {
          stream.readBodyPrefixForInspection(
            kind: response.bodyKind,
            maxInspectBytes: AppGateway.max401InspectBytes,
            timeoutMs: AppGateway.upstreamBodyTimeoutMs
          ) { [weak self] inspectResult in
            guard let self, !self.ended else { return }
            let reason: String?
            if case .success(let parts) = inspectResult {
              reason = AppGateway.extractJsonReason(parts.decodedPrefix)
            } else {
              reason = nil
            }
            if reason != nil {
              // closed를 동기 저장한 뒤 자기 채널의 x(401, reason)를 먼저 내보내고,
              // 이어서 같은 대상의 다른 소켓·채널을 closed로 닫는다.
              _ = self.gateway?.targetStore.setClosed(id: self.targetId, true)
            }
            FleetLog.gwChannelOpen(id: self.targetId, status: 401)
            self.finish(status: 401, logEndStatus: 401, gwError: nil, reason: reason, emitX: true)
            if reason != nil {
              self.gateway?.markClosedFromServerReason(id: self.targetId)
            }
          }
          return
        }

        guard (200...299).contains(response.code) else {
          FleetLog.gwChannelOpen(id: self.targetId, status: response.code)
          self.finish(status: response.code, logEndStatus: response.code, gwError: nil, reason: nil, emitX: true)
          return
        }

        // 2xx: 규격 3절 `event: o` 발행 후 SSE 본문 비동기 스트리밍
        self.openedStatus = response.code
        FleetLog.gwChannelOpen(id: self.targetId, status: response.code)
        self.session?.sendEvent(name: "o", jsonObject: [
          "c": self.channelId,
          "status": response.code,
        ])

        stream.streamDecodedBody(kind: response.bodyKind, onBytes: { [weak self] bytes in
          guard let self, !self.ended else { return }
          let events = self.parser.feed(bytes)
          for ev in events {
            var payload: [String: Any] = [
              "c": self.channelId,
              "e": ev.event,
              "d": ev.data,
            ]
            if let id = ev.id { payload["i"] = id }
            self.session?.sendEvent(name: "e", jsonObject: payload)
          }
        }, onEnd: { [weak self] _ in
          guard let self, !self.ended else { return }
          self.parser.finish()
          let st = self.openedStatus ?? 200
          self.finish(status: st, logEndStatus: st, gwError: nil, reason: nil, emitX: true)
        })
      }
    }

    private func finish(status: Int, logEndStatus: Int? = nil, gwError: String?, reason: String?, emitX: Bool) {
      guard !ended else { return }
      ended = true
      cancelConnect?()
      cancelConnect = nil
      upstreamStream?.close()
      upstreamStream = nil
      upstreamSocket?.close()
      upstreamSocket = nil
      session?.removeChannel(channelId)
      if let logStatus = logEndStatus {
        FleetLog.gwChannelEnd(id: targetId, status: logStatus)
      }
      if emitX {
        let payload: [String: Any] = [
          "c": channelId,
          "status": status,
          "gw": gwError.map { $0 as Any } ?? NSNull(),
          "reason": reason.map { $0 as Any } ?? NSNull(),
        ]
        session?.sendEvent(name: "x", jsonObject: payload)
      }
      permit.release()
    }
  }
}
