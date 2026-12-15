import Foundation
import Security

extension PinnedHTTPClient {
  func eventSocket(endpoint: ConsoleEndpoint, ticket: String, channel: PinnedEventSocket.Channel) throws -> PinnedEventSocket {
    guard let cookie = cookieStore.requestHeader(forOrigin: endpoint.origin, port: endpoint.port) else {
      throw ConsoleClientError.unauthorized
    }
    return try PinnedEventSocket(endpoint: endpoint, cookie: cookie, ticket: ticket, channel: channel)
  }
}

/// A single upgrade on the same authenticated origin as the ticket request. The
/// ephemeral session has no ambient credentials, redirects, cache or cookie jar.
final class PinnedEventSocket: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  enum Channel: String, Sendable {
    case events = "/api/v1/events/ws"
    case chat = "/api/v1/agent/ws"
  }
  private let channel: Channel
  enum Frame: Sendable { case opened, text(Data) }

  private let endpoint: ConsoleEndpoint
  private let stream = AsyncThrowingStream<Frame, Error>.makeStream(bufferingPolicy: .bufferingOldest(64))
  private let timeout = DispatchSource.makeTimerSource()
  private var session: URLSession!
  private var socket: URLSessionWebSocketTask!

  fileprivate init(endpoint: ConsoleEndpoint, cookie: String, ticket: String, channel: Channel) throws {
    self.channel = channel
    guard ticket.range(of: #"\A[A-Za-z0-9_-]{43}\z"#, options: .regularExpression) != nil,
          let url = URL(string: "wss://\(endpoint.authority)\(channel.rawValue)?ticket=\(ticket)") else {
      throw ConsoleClientError.invalidResponse
    }
    self.endpoint = endpoint
    super.init()
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.setValue(endpoint.origin, forHTTPHeaderField: "Origin")
    request.setValue(cookie, forHTTPHeaderField: "Cookie")
    let config = URLSessionConfiguration.ephemeral
    config.tlsMinimumSupportedProtocolVersion = .TLSv12
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    socket = session.webSocketTask(with: request)
    socket.maximumMessageSize = 4 * 1024 * 1024
    timeout.setEventHandler { [weak self] in self?.finish() }
    timeout.activate()
  }

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    let space = challenge.protectionSpace
    guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          space.host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased() == endpoint.hostname.lowercased(),
          space.port == endpoint.port,
          let trust = space.serverTrust,
          let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    do {
      try CertificatePinning.verifyLeaf(leaf, expectedHostname: endpoint.hostname, expectedFingerprint: endpoint.fingerprint)
      completionHandler(.useCredential, URLCredential(trust: trust))
    } catch { completionHandler(.cancelAuthenticationChallenge, nil) }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    stream.continuation.yield(.opened)
    if channel == .events { receive() }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    finish()
  }

  func cancel() {
    timeout.cancel()
    stream.continuation.finish()
    session.invalidateAndCancel()
  }

  func frames() -> AsyncThrowingStream<Frame, Error> {
    timeout.schedule(deadline: .now() + 10)
    socket.resume()
    return stream.stream
  }

  private func finish() {
    // Never surface URLSession errors containing the one-use ticket.
    stream.continuation.finish(throwing: ConsoleClientError.unreachable)
    cancel()
  }

  // The journal can replay thousands of events. Request the next frame only
  // after the reducer has accepted this one instead of overflowing the hub buffer.
  func advanceJournal() {
    if channel == .chat { receive() }
  }

  private func receive() {
    // The event channel has a 30 s heartbeat. An idle journal sends no messages.
    timeout.schedule(deadline: channel == .events ? .now() + 65 : .distantFuture)
    socket.receive { [weak self] result in
      guard let self else { return }
      guard case .success(.string(let text)) = result,
            case .enqueued = stream.continuation.yield(.text(Data(text.utf8))) else {
        finish()
        return
      }
      if channel == .events { receive() }
    }
  }
}
