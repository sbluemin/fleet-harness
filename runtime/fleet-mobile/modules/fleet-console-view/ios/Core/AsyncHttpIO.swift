import Foundation
import Network

// 스레드를 붙잡지 않는(DispatchSemaphore 미사용) NWConnection 기반 HTTP/1.1 비동기 I/O,
// 청크 디코더, 증분 SSE 파서. 단일 ioQueue 위에서 48+ 중계·64 채널을 스레드 고갈 없이 돌린다.

public struct SseEvent: Equatable, Sendable {
  public let event: String
  public let data: String
  public let id: String?

  public init(event: String, data: String, id: String?) {
    self.event = event
    self.data = data
    self.id = id
  }
}

/// WHATWG Server-Sent Events 증분 파서.
/// 바이트 단위로 개행(\r\n, \n, \r)을 먼저 자른 뒤 UTF-8 디코딩하므로 한글·이모지 멀티바이트가
/// TCP 청크 경계에서 잘려도 깨지지 않는다.
public struct SseFrameParser {
  private var rawBuffer: [UInt8] = []
  private var strippedBom = false
  private var pendingCR = false
  private var eventName: String?
  private var dataLines: [String] = []
  private var eventId: String?

  public init() {}

  public mutating func feed(_ bytes: [UInt8]) -> [SseEvent] {
    guard !bytes.isEmpty else { return [] }
    rawBuffer.append(contentsOf: bytes)

    if !strippedBom {
      if rawBuffer.count >= 3 {
        if rawBuffer[0] == 0xEF && rawBuffer[1] == 0xBB && rawBuffer[2] == 0xBF {
          rawBuffer.removeFirst(3)
        }
        strippedBom = true
      } else if rawBuffer.first != 0xEF {
        strippedBom = true
      } else {
        // BOM 첫 1~2바이트만 온 상태면 다음 바이트까지 대기.
        return []
      }
    }

    var emitted: [SseEvent] = []
    var start = 0
    var i = 0
    while i < rawBuffer.count {
      let b = rawBuffer[i]
      if pendingCR {
        pendingCR = false
        if b == 0x0A { // \r\n의 \n 소비
          start = i + 1
          i += 1
          continue
        }
      }
      if b == 0x0A {
        let lineBytes = Array(rawBuffer[start..<i])
        if let ev = processLine(lineBytes) { emitted.append(ev) }
        start = i + 1
      } else if b == 0x0D {
        let lineBytes = Array(rawBuffer[start..<i])
        if let ev = processLine(lineBytes) { emitted.append(ev) }
        pendingCR = true
        start = i + 1
      }
      i += 1
    }
    if start > 0 {
      rawBuffer.removeFirst(start)
    }
    return emitted
  }

  /// 스트림 종료 시 개행 없이 남은 마지막 줄은 WHATWG 규격대로 버리고, 이미 모인 data만 폐기한다.
  public mutating func finish() {
    rawBuffer.removeAll(keepingCapacity: false)
    eventName = nil
    dataLines.removeAll(keepingCapacity: false)
    eventId = nil
  }

  private mutating func processLine(_ bytes: [UInt8]) -> SseEvent? {
    if bytes.isEmpty {
      guard !dataLines.isEmpty else {
        eventName = nil
        eventId = nil
        return nil
      }
      let ev = SseEvent(
        event: (eventName?.isEmpty == false) ? eventName! : "message",
        data: dataLines.joined(separator: "\n"),
        id: eventId
      )
      eventName = nil
      dataLines.removeAll(keepingCapacity: true)
      eventId = nil
      return ev
    }
    let line = String(decoding: bytes, as: UTF8.self)
    if line.hasPrefix(":") { return nil }
    let field: String
    let value: String
    if let colon = line.firstIndex(of: ":") {
      field = String(line[..<colon])
      var rest = line[line.index(after: colon)...]
      if rest.first == " " { rest = rest.dropFirst() }
      value = String(rest)
    } else {
      field = line
      value = ""
    }
    switch field {
    case "event":
      eventName = value
    case "data":
      dataLines.append(value)
    case "id":
      if !value.contains("\0") {
        eventId = value.isEmpty ? nil : value
      }
    default:
      break
    }
    return nil
  }
}

/// HTTP/1.1 Transfer-Encoding: chunked 증분 디코더.
public struct ChunkedBodyDecoder {
  public enum Step: Equatable {
    case payload([UInt8])
    case finished
  }

  private enum State {
    case sizeLine
    case data(remaining: Int)
    case dataCrlf
    case trailers
    case done
  }

  private var state: State = .sizeLine
  private var buffer: [UInt8] = []

  public init() {}

  public var isDone: Bool {
    if case .done = state { return true }
    return false
  }

  public mutating func feed(_ bytes: [UInt8]) throws -> [Step] {
    if !bytes.isEmpty { buffer.append(contentsOf: bytes) }
    var out: [Step] = []
    while true {
      switch state {
      case .done:
        return out
      case .sizeLine:
        guard let line = try takeCrlfLine(maxLength: HttpCodec.maxLineBytes) else { return out }
        let token = line.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)[0]
          .trimmingCharacters(in: .whitespaces)
        guard let size = Int(token, radix: 16), size >= 0 else {
          throw HttpCodecError("bad_chunk")
        }
        if size == 0 {
          state = .trailers
        } else {
          state = .data(remaining: size)
        }
      case .data(let remaining):
        if buffer.isEmpty { return out }
        let take = min(remaining, buffer.count)
        let chunk = Array(buffer[..<take])
        buffer.removeFirst(take)
        out.append(.payload(chunk))
        if take == remaining {
          state = .dataCrlf
        } else {
          state = .data(remaining: remaining - take)
        }
      case .dataCrlf:
        guard buffer.count >= 2 else { return out }
        guard buffer[0] == 0x0D && buffer[1] == 0x0A else {
          throw HttpCodecError("bad_chunk")
        }
        buffer.removeFirst(2)
        state = .sizeLine
      case .trailers:
        guard let line = try takeCrlfLine(maxLength: HttpCodec.maxLineBytes) else { return out }
        if line.isEmpty {
          state = .done
          out.append(.finished)
          return out
        }
      }
    }
  }

  private mutating func takeCrlfLine(maxLength: Int) throws -> String? {
    var i = 0
    while i < buffer.count {
      if i > maxLength { throw HttpCodecError("line_too_large") }
      let b = buffer[i]
      if b == 0x0A { throw HttpCodecError("bad_line_ending") }
      if b == 0x0D {
        guard i + 1 < buffer.count else { return nil }
        guard buffer[i + 1] == 0x0A else { throw HttpCodecError("bad_line_ending") }
        let line = HttpCodec.latin1String(Array(buffer[..<i]))
        buffer.removeFirst(i + 2)
        return line
      }
      i += 1
    }
    if buffer.count > maxLength { throw HttpCodecError("line_too_large") }
    return nil
  }
}

/// NWConnection 비동기 버퍼드 스트림(모든 호출은 생성 시 지정한 serial queue에서 실행된다).
final class AsyncByteStream {
  let connection: NWConnection
  let queue: DispatchQueue
  private var buffer: [UInt8] = []
  private var eof = false
  private var failed = false
  private var cancelled = false

  init(connection: NWConnection, queue: DispatchQueue) {
    self.connection = connection
    self.queue = queue
  }

  func close() {
    cancelled = true
    connection.cancel()
  }

  func send(_ data: Data, isComplete: Bool = false, completion: @escaping (Bool) -> Void) {
    guard !cancelled else { completion(false); return }
    let ctx: NWConnection.ContentContext = isComplete ? .finalMessage : .defaultMessage
    connection.send(content: data, contentContext: ctx, isComplete: isComplete, completion: .contentProcessed { error in
      completion(error == nil)
    })
  }

  /// 이미 버퍼에 남아 있는 바이트를 꺼낸다(WebSocket 업그레이드 인계용).
  func takeBufferedBytes() -> Data {
    if buffer.isEmpty { return Data() }
    let out = Data(buffer)
    buffer.removeAll(keepingCapacity: false)
    return out
  }

  /// HTTP 시작줄과 헤더를 `\r\n\r\n`까지 비동기로 읽는다(64 KiB / 8 KiB 제한, HttpCodec과 동일).
  func readHttpHead(timeoutMs: Int?, completion: @escaping (Result<[String], Error>) -> Void) {
    var lines: [String] = []
    var totalBytes = 0
    var finished = false
    var timer: DispatchWorkItem?

    let done: (Result<[String], Error>) -> Void = { result in
      guard !finished else { return }
      finished = true
      timer?.cancel()
      timer = nil
      completion(result)
    }

    if let timeoutMs {
      let work = DispatchWorkItem { [weak self] in
        self?.close()
        done(.failure(HttpCodecError("timeout")))
      }
      timer = work
      queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: work)
    }

    func step() {
      guard !finished else { return }
      while true {
        // 버퍼에서 \r\n 한 줄 추출 시도
        var crIndex: Int?
        let scanLimit = min(buffer.count, HttpCodec.maxLineBytes + 2)
        var badEnding = false
        for i in 0..<scanLimit {
          let b = buffer[i]
          if b == 0x0A { badEnding = true; break }
          if b == 0x0D {
            if i + 1 < buffer.count {
              if buffer[i + 1] == 0x0A {
                crIndex = i
              } else {
                badEnding = true
              }
            }
            break
          }
        }
        if badEnding {
          done(.failure(HttpCodecError("bad_line_ending")))
          return
        }
        if let idx = crIndex {
          if idx > HttpCodec.maxLineBytes {
            done(.failure(HttpCodecError("line_too_large")))
            return
          }
          let line = HttpCodec.latin1String(Array(buffer[..<idx]))
          buffer.removeFirst(idx + 2)
          totalBytes += idx + 2
          if totalBytes > HttpCodec.maxHeaderBytes {
            done(.failure(HttpCodecError("headers_too_large")))
            return
          }
          if line.isEmpty {
            if lines.isEmpty {
              done(.failure(HttpCodecError("empty_head")))
            } else {
              done(.success(lines))
            }
            return
          }
          lines.append(line)
          continue
        }
        if buffer.count > HttpCodec.maxLineBytes {
          done(.failure(HttpCodecError("line_too_large")))
          return
        }
        // 더 읽어야 함
        if eof || failed || cancelled {
          done(.failure(HttpCodecError("eof")))
          return
        }
        pullMore { ok in
          if ok { step() } else { done(.failure(HttpCodecError("eof"))) }
        }
        return
      }
    }

    step()
  }

  /// 작은 본문(예: /app/v1/ 요청 8 KiB 상한) 전체를 비동기로 읽는다.
  func readSmallBody(kind: BodyKind, maxBytes: Int, timeoutMs: Int?, completion: @escaping (Result<Data, Error>) -> Void) {
    switch kind {
    case .none:
      completion(.success(Data()))
      return
    case .fixed(let length):
      if length > Int64(maxBytes) {
        completion(.failure(HttpCodecError("body_too_large")))
        return
      }
      readExact(length: Int(length), timeoutMs: timeoutMs, completion: completion)
    case .chunked:
      readChunkedSmall(maxBytes: maxBytes, timeoutMs: timeoutMs, completion: completion)
    case .untilClose:
      readUntilClose(maxBytes: maxBytes, timeoutMs: timeoutMs, completion: completion)
    }
  }

  /// 401 응답 등 본문의 앞부분(최대 maxBytes, 예: 4 KiB)을 비동기로 읽어 reclaimed 검사에 쓴다.
  /// 반환된 `wireBytes`는 클라이언트에게 그대로 써 줄 원시 바이트, `decodedPrefix`는 JSON 검사용 바이트,
  /// `remaining`은 이후 스트리밍해야 할 남은 본문 상태다.
  enum RemainingBody {
    case done
    case fixed(Int64)
    case chunked(ChunkedBodyDecoder)
    case untilClose
  }

  func readBodyPrefixForInspection(
    kind: BodyKind,
    maxInspectBytes: Int,
    timeoutMs: Int?,
    completion: @escaping (Result<(wirePrefix: Data, decodedPrefix: Data, remaining: RemainingBody), Error>) -> Void
  ) {
    switch kind {
    case .none:
      completion(.success((Data(), Data(), .done)))
    case .fixed(let length):
      let want = Int(min(Int64(maxInspectBytes), max(0, length)))
      readExact(length: want, timeoutMs: timeoutMs) { result in
        switch result {
        case .failure(let e): completion(.failure(e))
        case .success(let data):
          let rem = length - Int64(data.count)
          completion(.success((data, data, rem > 0 ? .fixed(rem) : .done)))
        }
      }
    case .untilClose:
      var collected = Data()
      var finished = false
      var timer: DispatchWorkItem?
      let done: (Result<(wirePrefix: Data, decodedPrefix: Data, remaining: RemainingBody), Error>) -> Void = { r in
        guard !finished else { return }
        finished = true; timer?.cancel(); completion(r)
      }
      if let timeoutMs {
        let w = DispatchWorkItem { [weak self] in self?.close(); done(.failure(HttpCodecError("timeout"))) }
        timer = w
        queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
      }
      func step() {
        guard !finished else { return }
        if !buffer.isEmpty {
          let take = min(buffer.count, maxInspectBytes - collected.count)
          collected.append(contentsOf: buffer[..<take])
          buffer.removeFirst(take)
          if collected.count >= maxInspectBytes {
            done(.success((collected, collected, .untilClose)))
            return
          }
        }
        if eof || failed || cancelled {
          done(.success((collected, collected, .done)))
          return
        }
        pullMore { _ in step() }
      }
      step()
    case .chunked:
      var decoder = ChunkedBodyDecoder()
      var wire = Data()
      var decoded = Data()
      var finished = false
      var timer: DispatchWorkItem?
      let done: (Result<(wirePrefix: Data, decodedPrefix: Data, remaining: RemainingBody), Error>) -> Void = { r in
        guard !finished else { return }
        finished = true; timer?.cancel(); completion(r)
      }
      if let timeoutMs {
        let w = DispatchWorkItem { [weak self] in self?.close(); done(.failure(HttpCodecError("timeout"))) }
        timer = w
        queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
      }
      func step() {
        guard !finished else { return }
        if !buffer.isEmpty {
          let raw = buffer
          buffer.removeAll(keepingCapacity: true)
          wire.append(contentsOf: raw)
          do {
            for s in try decoder.feed(raw) {
              switch s {
              case .payload(let p):
                let room = max(0, maxInspectBytes - decoded.count)
                if room > 0 { decoded.append(contentsOf: p.prefix(room)) }
              case .finished:
                done(.success((wire, decoded, .done)))
                return
              }
            }
            if decoded.count >= maxInspectBytes || wire.count >= maxInspectBytes * 2 {
              done(.success((wire, decoded, .chunked(decoder))))
              return
            }
          } catch {
            done(.failure(error))
            return
          }
        }
        if eof || failed || cancelled {
          done(.failure(HttpCodecError("eof")))
          return
        }
        pullMore { ok in
          if ok { step() } else { done(.failure(HttpCodecError("eof"))) }
        }
      }
      step()
    }
  }

  /// 본문을 백프레셔를 지키며 비동기로 목적지 NWConnection에 스트리밍한다.
  func pumpBody(kind: BodyKind, to sink: NWConnection, timeoutMs: Int?, completion: @escaping (Bool) -> Void) {
    switch kind {
    case .none:
      completion(true)
    case .fixed(let length):
      pumpFixed(remaining: length, to: sink, timeoutMs: timeoutMs, completion: completion)
    case .chunked:
      pumpChunked(decoder: ChunkedBodyDecoder(), to: sink, timeoutMs: timeoutMs, completion: completion)
    case .untilClose:
      pumpUntilClose(to: sink, timeoutMs: timeoutMs, completion: completion)
    }
  }

  func pumpRemaining(_ remaining: RemainingBody, to sink: NWConnection, timeoutMs: Int?, completion: @escaping (Bool) -> Void) {
    switch remaining {
    case .done:
      completion(true)
    case .fixed(let n):
      pumpFixed(remaining: n, to: sink, timeoutMs: timeoutMs, completion: completion)
    case .chunked(let decoder):
      pumpChunked(decoder: decoder, to: sink, timeoutMs: timeoutMs, completion: completion)
    case .untilClose:
      pumpUntilClose(to: sink, timeoutMs: timeoutMs, completion: completion)
    }
  }

  /// 업스트림 본문을 청크 디코딩해 콜백으로 전달한다(묶음 스트림 SSE 업스트림 읽기 전용).
  func streamDecodedBody(
    kind: BodyKind,
    onBytes: @escaping ([UInt8]) -> Void,
    onEnd: @escaping (Bool) -> Void
  ) {
    switch kind {
    case .none:
      onEnd(true)
    case .fixed(let total):
      var remaining = total
      func nextFixed() {
        guard !cancelled else { onEnd(false); return }
        if remaining <= 0 { onEnd(true); return }
        if !buffer.isEmpty {
          let take = Int(min(Int64(buffer.count), remaining))
          let chunk = Array(buffer[..<take])
          buffer.removeFirst(take)
          remaining -= Int64(take)
          onBytes(chunk)
          if remaining <= 0 { onEnd(true); return }
        }
        if eof || failed || cancelled { onEnd(remaining == 0); return }
        pullMore { ok in
          if ok { nextFixed() } else { onEnd(remaining == 0) }
        }
      }
      nextFixed()
    case .chunked:
      var decoder = ChunkedBodyDecoder()
      func nextChunked() {
        guard !cancelled else { onEnd(false); return }
        if !buffer.isEmpty {
          let raw = buffer
          buffer.removeAll(keepingCapacity: true)
          do {
            for step in try decoder.feed(raw) {
              switch step {
              case .payload(let p):
                if !p.isEmpty { onBytes(p) }
              case .finished:
                onEnd(true)
                return
              }
            }
          } catch {
            onEnd(false)
            return
          }
        }
        if eof || failed || cancelled { onEnd(decoder.isDone); return }
        pullMore { ok in
          if ok { nextChunked() } else { onEnd(decoder.isDone) }
        }
      }
      nextChunked()
    case .untilClose:
      func nextRaw() {
        guard !cancelled else { onEnd(false); return }
        if !buffer.isEmpty {
          let chunk = buffer
          buffer.removeAll(keepingCapacity: true)
          onBytes(chunk)
        }
        if eof { onEnd(true); return }
        if failed || cancelled { onEnd(false); return }
        pullMore { _ in nextRaw() }
      }
      nextRaw()
    }
  }

  /// WebSocket 101 이후 스레드를 붙잡지 않는 양방향 비동기 파이프.
  static func pipeBidirectionally(
    client: AsyncByteStream,
    upstream: AsyncByteStream,
    onClose: @escaping () -> Void
  ) {
    let closed = Atomic(false)
    let finish: () -> Void = {
      guard closed.compareAndSet(expected: false, new: true) else { return }
      client.close()
      upstream.close()
      onClose()
    }

    func pump(from src: NWConnection, to dst: NWConnection, initial: Data) {
      func sendThenRecv(_ data: Data) {
        dst.send(content: data, completion: .contentProcessed { error in
          if error != nil { finish(); return }
          recvNext()
        })
      }
      func recvNext() {
        guard !closed.get() else { return }
        src.receive(minimumIncompleteLength: 1, maximumLength: 32 * 1024) { data, _, isComplete, error in
          if error != nil { finish(); return }
          if let data, !data.isEmpty {
            if isComplete {
              dst.send(content: data, completion: .contentProcessed { _ in finish() })
            } else {
              sendThenRecv(data)
            }
          } else {
            finish()
          }
        }
      }
      if !initial.isEmpty {
        sendThenRecv(initial)
      } else {
        recvNext()
      }
    }

    let cInit = client.takeBufferedBytes()
    let uInit = upstream.takeBufferedBytes()
    pump(from: client.connection, to: upstream.connection, initial: cInit)
    pump(from: upstream.connection, to: client.connection, initial: uInit)
  }

  // MARK: - Private helpers

  private func pullMore(completion: @escaping (Bool) -> Void) {
    if eof || failed || cancelled {
      completion(false)
      return
    }
    connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, isComplete, error in
      guard let self else { completion(false); return }
      if error != nil {
        self.failed = true
        completion(false)
        return
      }
      if let data, !data.isEmpty {
        self.buffer.append(contentsOf: data)
        if isComplete { self.eof = true }
        completion(true)
        return
      }
      self.eof = true
      completion(false)
    }
  }

  private func readExact(length: Int, timeoutMs: Int?, completion: @escaping (Result<Data, Error>) -> Void) {
    if length <= 0 { completion(.success(Data())); return }
    var out = Data()
    out.reserveCapacity(length)
    var finished = false
    var timer: DispatchWorkItem?
    let done: (Result<Data, Error>) -> Void = { r in
      guard !finished else { return }
      finished = true; timer?.cancel(); completion(r)
    }
    if let timeoutMs {
      let w = DispatchWorkItem { [weak self] in self?.close(); done(.failure(HttpCodecError("timeout"))) }
      timer = w
      queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
    }
    func step() {
      guard !finished else { return }
      if !buffer.isEmpty {
        let take = min(buffer.count, length - out.count)
        out.append(contentsOf: buffer[..<take])
        buffer.removeFirst(take)
        if out.count == length { done(.success(out)); return }
      }
      if eof || failed || cancelled { done(.failure(HttpCodecError("eof"))); return }
      pullMore { ok in
        if ok { step() } else { done(.failure(HttpCodecError("eof"))) }
      }
    }
    step()
  }

  private func readChunkedSmall(maxBytes: Int, timeoutMs: Int?, completion: @escaping (Result<Data, Error>) -> Void) {
    var decoder = ChunkedBodyDecoder()
    var out = Data()
    var finished = false
    var timer: DispatchWorkItem?
    let done: (Result<Data, Error>) -> Void = { r in
      guard !finished else { return }
      finished = true; timer?.cancel(); completion(r)
    }
    if let timeoutMs {
      let w = DispatchWorkItem { [weak self] in self?.close(); done(.failure(HttpCodecError("timeout"))) }
      timer = w
      queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
    }
    func step() {
      guard !finished else { return }
      if !buffer.isEmpty {
        let raw = buffer
        buffer.removeAll(keepingCapacity: true)
        do {
          for s in try decoder.feed(raw) {
            switch s {
            case .payload(let p):
              if out.count + p.count > maxBytes {
                done(.failure(HttpCodecError("body_too_large")))
                return
              }
              out.append(contentsOf: p)
            case .finished:
              done(.success(out))
              return
            }
          }
        } catch {
          done(.failure(error))
          return
        }
      }
      if eof || failed || cancelled { done(.failure(HttpCodecError("eof"))); return }
      pullMore { ok in
        if ok { step() } else { done(.failure(HttpCodecError("eof"))) }
      }
    }
    step()
  }

  private func readUntilClose(maxBytes: Int, timeoutMs: Int?, completion: @escaping (Result<Data, Error>) -> Void) {
    var out = Data()
    var finished = false
    var timer: DispatchWorkItem?
    let done: (Result<Data, Error>) -> Void = { r in
      guard !finished else { return }
      finished = true; timer?.cancel(); completion(r)
    }
    if let timeoutMs {
      let w = DispatchWorkItem { [weak self] in self?.close(); done(.failure(HttpCodecError("timeout"))) }
      timer = w
      queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
    }
    func step() {
      guard !finished else { return }
      if !buffer.isEmpty {
        if out.count + buffer.count > maxBytes {
          done(.failure(HttpCodecError("body_too_large")))
          return
        }
        out.append(contentsOf: buffer)
        buffer.removeAll(keepingCapacity: true)
      }
      if eof { done(.success(out)); return }
      if failed || cancelled { done(.failure(HttpCodecError("eof"))); return }
      pullMore { _ in step() }
    }
    step()
  }

  private final class PumpState: @unchecked Sendable {
    var finished = false
    var timer: DispatchWorkItem?
    var remaining: Int64
    var decoder: ChunkedBodyDecoder
    init(remaining: Int64 = 0, decoder: ChunkedBodyDecoder = ChunkedBodyDecoder()) {
      self.remaining = remaining
      self.decoder = decoder
    }
  }

  private func pumpFixed(remaining initial: Int64, to sink: NWConnection, timeoutMs: Int?, completion: @escaping (Bool) -> Void) {
    let state = PumpState(remaining: initial)
    let done: @Sendable (Bool) -> Void = { ok in
      guard !state.finished else { return }
      state.finished = true; state.timer?.cancel(); completion(ok)
    }
    let armTimer: @Sendable () -> Void = { [weak self] in
      state.timer?.cancel()
      guard let timeoutMs, let self else { return }
      let w = DispatchWorkItem { [weak self] in self?.close(); done(false) }
      state.timer = w
      self.queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
    }
    func step() {
      guard !state.finished else { return }
      if state.remaining <= 0 { done(true); return }
      if !buffer.isEmpty {
        let take = Int(min(Int64(buffer.count), state.remaining))
        let chunk = Data(buffer[..<take])
        buffer.removeFirst(take)
        state.remaining -= Int64(take)
        armTimer()
        sink.send(content: chunk, completion: .contentProcessed { err in
          if err != nil { done(false) } else { step() }
        })
        return
      }
      if eof || failed || cancelled { done(state.remaining == 0); return }
      armTimer()
      pullMore { ok in
        if ok { step() } else { done(state.remaining == 0) }
      }
    }
    step()
  }

  private func pumpChunked(decoder initialDecoder: ChunkedBodyDecoder, to sink: NWConnection, timeoutMs: Int?, completion: @escaping (Bool) -> Void) {
    let state = PumpState(decoder: initialDecoder)
    let done: @Sendable (Bool) -> Void = { ok in
      guard !state.finished else { return }
      state.finished = true; state.timer?.cancel(); completion(ok)
    }
    let armTimer: @Sendable () -> Void = { [weak self] in
      state.timer?.cancel()
      guard let timeoutMs, let self else { return }
      let w = DispatchWorkItem { [weak self] in self?.close(); done(false) }
      state.timer = w
      self.queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
    }
    func step() {
      guard !state.finished else { return }
      if !buffer.isEmpty {
        let raw = buffer
        buffer.removeAll(keepingCapacity: true)
        do {
          _ = try state.decoder.feed(raw)
        } catch {
          done(false)
          return
        }
        let isDone = state.decoder.isDone
        armTimer()
        sink.send(content: Data(raw), completion: .contentProcessed { err in
          if err != nil { done(false); return }
          if isDone { done(true) } else { step() }
        })
        return
      }
      if state.decoder.isDone { done(true); return }
      if eof || failed || cancelled { done(false); return }
      armTimer()
      pullMore { ok in
        if ok { step() } else { done(state.decoder.isDone) }
      }
    }
    step()
  }

  private func pumpUntilClose(to sink: NWConnection, timeoutMs: Int?, completion: @escaping (Bool) -> Void) {
    let state = PumpState()
    let done: @Sendable (Bool) -> Void = { ok in
      guard !state.finished else { return }
      state.finished = true; state.timer?.cancel(); completion(ok)
    }
    let armTimer: @Sendable () -> Void = { [weak self] in
      state.timer?.cancel()
      guard let timeoutMs, let self else { return }
      let w = DispatchWorkItem { [weak self] in self?.close(); done(false) }
      state.timer = w
      self.queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: w)
    }
    func step() {
      guard !state.finished else { return }
      if !buffer.isEmpty {
        let chunk = Data(buffer)
        buffer.removeAll(keepingCapacity: true)
        armTimer()
        sink.send(content: chunk, completion: .contentProcessed { err in
          if err != nil { done(false) } else { step() }
        })
        return
      }
      if eof { done(true); return }
      if failed || cancelled { done(false); return }
      armTimer()
      pullMore { _ in step() }
    }
    step()
  }
}

/// HTTP head(시작줄 + 헤더 + \r\n)를 단일 Data로 직렬화한다.
enum HttpWire {
  static func head(startLine: String, headers: Headers) -> Data {
    var out = startLine + "\r\n"
    for h in headers.entries {
      out += "\(h.name): \(h.value)\r\n"
    }
    out += "\r\n"
    return Data(HttpCodec.latin1Bytes(out))
  }

  static func httpChunk(_ payload: Data) -> Data {
    var out = Data("\(String(payload.count, radix: 16))\r\n".utf8)
    out.append(payload)
    out.append(Data("\r\n".utf8))
    return out
  }

  static func jsonResponse(status: Int, reason: String, body: Data, extraHeaders: [Header] = []) -> Data {
    var headers = Headers()
    headers.append(name: "Content-Type", value: "application/json; charset=utf-8")
    headers.append(name: "Content-Length", value: String(body.count))
    headers.append(name: "X-Content-Type-Options", value: "nosniff")
    // 계약 7절 규칙 6: 게이트웨이가 스스로 내는 응답도 문서로 실리면 앱 출처 권한을 갖지 못한다.
    headers.append(name: "Content-Security-Policy", value: "sandbox")
    headers.append(name: "Cache-Control", value: "no-store")
    for h in extraHeaders { headers.append(name: h.name, value: h.value) }
    headers.append(name: "Connection", value: "close")
    var data = head(startLine: "HTTP/1.1 \(status) \(reason)", headers: headers)
    data.append(body)
    return data
  }

  static func emptyResponse(status: Int, reason: String, extraHeaders: [Header] = []) -> Data {
    var headers = Headers()
    headers.append(name: "X-Content-Type-Options", value: "nosniff")
    headers.append(name: "Content-Security-Policy", value: "sandbox")
    headers.append(name: "Cache-Control", value: "no-store")
    for h in extraHeaders { headers.append(name: h.name, value: h.value) }
    headers.append(name: "Connection", value: "close")
    return head(startLine: "HTTP/1.1 \(status) \(reason)", headers: headers)
  }

  static func plainResponse(status: Int, reason: String, text: String) -> Data {
    let body = Data(text.utf8)
    var headers = Headers()
    headers.append(name: "Content-Type", value: "text/plain; charset=utf-8")
    headers.append(name: "Content-Length", value: String(body.count))
    headers.append(name: "X-Content-Type-Options", value: "nosniff")
    headers.append(name: "Content-Security-Policy", value: "sandbox")
    headers.append(name: "Cache-Control", value: "no-store")
    headers.append(name: "Connection", value: "close")
    var data = head(startLine: "HTTP/1.1 \(status) \(reason)", headers: headers)
    data.append(body)
    return data
  }

  static func gatewayError(status: Int, reason: String, code: String) -> Data {
    let body = Data("{\"error\":{\"code\":\"\(code)\"}}".utf8)
    return jsonResponse(
      status: status,
      reason: reason,
      body: body,
      extraHeaders: [Header(name: "X-Fleet-Gateway-Error", value: code)]
    )
  }
}
