import ExpoModulesCore
import WebKit
import Network
import CryptoKit

// 임무 3 실측용 FleetConsoleView.
// - 앱 기동 즉시(서버 0대·전부 꺼짐 포함) 단일 SingleLoopbackGateway를 띄우고 번들 console/ 정적 화면을 로드한다.
// - WKWebsiteDataStore.default()(영속)를 사용하며 앱 출처 포트(127.0.0.1:<port>)를 저장·재사용한다.
// - 실측 결과를 Documents/storage-snapshot.json 및 Documents/spike-results.json에 구조화해 기록한다
//   (접속 링크·토큰·쿠키 원문은 절대 기록하지 않는다).

public final class FleetConsoleView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  private static let spikeMessageObject = "fleetSpike"
  private static let userAgentProduct = "FleetMobile/0.1.0"

  private let onFleetEvent = EventDispatcher()
  private let kv: KeyValueStore = UserDefaultsKeyValueStore()
  private let targetStore: TargetStore
  private let cookies: FleetCookieJar
  private let connection: RemoteConnection
  private let appearanceStore = AppearanceStore(store: UserDefaultsKeyValueStore(suiteName: "fleet-mobile-appearance"))
  private let worker = DispatchQueue(label: "fleet-mobile-spike-worker")
  private lazy var linkReceiver = FleetLinkReceiver { [weak self] link in self?.receiveLink(link) }

  private var gateway: SingleLoopbackGateway?
  private var webView: WKWebView?
  private var detached = false
  private var commandTimer: Timer?
  private var lastCommandSeq: Int = 0

  // 실측 계측 상태
  private let initUptimeNs = DispatchTime.now().uptimeNanoseconds
  private let initEpochMs = Date().timeIntervalSince1970 * 1000.0
  private var gatewayReadyMs: Double = 0
  private var webViewLoadStartMs: Double = 0
  private var didCommitCount: Int = 0
  private var didFinishCount: Int = 0
  private var coldStartToFirstPaintMs: Double?
  private var injectedStorageKiB: Int = 0
  private var injectedStorageBytes: Int = 0
  private var storageScriptBuildMs: Double = 0
  private var cookiesBeforeInject: [[String: Any]] = []
  private var cookiesAfterInject: [[String: Any]] = []
  private var tlsChallenges: [[String: Any]] = []
  private var joinOutcomes: [[String: Any]] = []
  private var extraBadPinId: String?
  private var spikeConfig: [String: Any] = [:]
  private var lastWebSnapshot: [String: Any] = [:]

  public required init(appContext: AppContext? = nil) {
    targetStore = TargetStore(store: kv)
    cookies = FleetCookieJar(store: kv)
    connection = RemoteConnection(cookies: cookies)
    super.init(appContext: appContext)

    _ = FleetLinkInbox.attach(linkReceiver)
    spikeConfig = loadSpikeConfig()
    writePreBootStorageSnapshot()
    startSingleGatewayAndLoad()
  }

  deinit {
    teardown()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    webView?.frame = bounds
  }

  public override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil { teardown() }
  }

  private func teardown() {
    guard !detached else { return }
    detached = true
    commandTimer?.invalidate()
    commandTimer = nil
    FleetLinkInbox.detach(linkReceiver)
    webView?.stopLoading()
    webView?.navigationDelegate = nil
    webView?.uiDelegate = nil
    webView?.configuration.userContentController.removeAllScriptMessageHandlers()
    webView?.removeFromSuperview()
    webView = nil
    gateway?.close()
    gateway = nil
  }

  // MARK: - Single gateway boot

  private func startSingleGatewayAndLoad() {
    worker.async { [weak self] in
      guard let self else { return }
      do {
        let assetUrl = self.resolveAssetsDirectory()
        let bundle = try StaticAssetBundle.load(from: assetUrl)
        let maxConn = (self.spikeConfig["maxConnections"] as? Int) ?? SingleLoopbackGateway.defaultMaxConnections
        let gw = try SingleLoopbackGateway(
          store: self.kv,
          remote: self.connection,
          cookies: self.cookies,
          assets: bundle,
          maxConnections: maxConn
        )
        try gw.start()

        let records = self.targetStore.records()
        var extras: [String: PersistedTarget] = [:]
        if (self.spikeConfig["addBadPinTarget"] as? Bool) == true, let second = records.last?.target {
          // 실제 두 번째 서버 주소로 가되 지문 1글자만 비튼 대상 — 요청마다 지문 검증이 막는지 확인용
          let firstChar = second.fingerprint.first == "A" ? "B" : "A"
          let badFp = firstChar + String(second.fingerprint.dropFirst())
          let badTarget = PersistedTarget(
            origin: second.origin, hostname: second.hostname, port: second.port,
            label: "BadPinTarget", fingerprint: badFp, loopback: second.loopback)
          let badId = "bad-pin-target-001"
          extras[badId] = badTarget
          self.extraBadPinId = badId
        }
        gw.setTargets(records, extraTargets: extras)
        self.gateway = gw
        self.gatewayReadyMs = self.elapsedMs()
        FleetLog.note("spike single gateway ready on \(gw.origin) fallback=\(gw.portFallbackOccurred)")

        // dual 모드면 저장된 페어링 쿠키로 토큰 없이 세션을 연다(옛 저장 이행 + 세션 갱신 동시 실측)
        if (self.spikeConfig["rejoinTargets"] as? Bool) == true {
          var outcomes: [[String: Any]] = []
          for rec in records {
            let t0 = self.elapsedMs()
            do {
              try self.connection.join(rec.target, token: nil, deviceName: self.deviceName())
              outcomes.append(["id": rec.id, "origin": rec.target.origin, "ok": true, "ms": self.elapsedMs() - t0])
            } catch let failure as ConnectionFailure {
              outcomes.append(["id": rec.id, "origin": rec.target.origin, "ok": false, "code": failure.code, "ms": self.elapsedMs() - t0])
            } catch {
              outcomes.append(["id": rec.id, "origin": rec.target.origin, "ok": false, "code": String(describing: error), "ms": self.elapsedMs() - t0])
            }
          }
          self.joinOutcomes = outcomes
        }

        self.main {
          guard !self.detached else { return }
          self.mountPersistentWebView(gw)
        }
      } catch {
        FleetLog.failed("spike-boot", String(describing: error))
        self.writeResultsFile(tag: "boot_failed", extra: ["bootError": String(describing: error)])
      }
    }
  }

  private func mountPersistentWebView(_ gw: SingleLoopbackGateway) {
    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: Self.spikeMessageObject)
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    // 2026-12-02 결정(질문 4 개정): 화면 저장이 셸 기기 저장소(window.__fleetMobileStorage)로 이동하므로
    // iOS 웹 데이터 저장소는 지금처럼 비영속(.nonPersistent)으로 유지한다.
    config.websiteDataStore = .nonPersistent()
    config.suppressesIncrementalRendering = false
    let prefs = WKWebpagePreferences()
    prefs.allowsContentJavaScript = true
    config.defaultWebpagePreferences = prefs

    // 질문 4-(2): 문서 시작 스크립트(.atDocumentStart)로 수백 KiB 기기 저장소(규격 4.2절)를 주입해
    // 첫 페인트 지연을 잰다(injectStorageKiB = 0 / 256 / 512).
    let targetKiB = (spikeConfig["injectStorageKiB"] as? Int) ?? 0
    injectedStorageKiB = targetKiB
    if targetKiB > 0 {
      let tBuild0 = elapsedMs()
      let scriptSrc = Self.buildStorageUserScript(targetBytes: targetKiB * 1024)
      injectedStorageBytes = scriptSrc.utf8.count
      storageScriptBuildMs = elapsedMs() - tBuild0
      config.userContentController.addUserScript(
        WKUserScript(source: scriptSrc, injectionTime: .atDocumentStart, forMainFrameOnly: true)
      )
    }

    let view = WKWebView(frame: bounds, configuration: config)
    view.navigationDelegate = self
    view.uiDelegate = self
    view.isOpaque = true
    view.scrollView.bounces = false
    view.allowsBackForwardNavigationGestures = false
    view.customUserAgent = (view.value(forKey: "userAgent") as? String).map { "\($0) \(Self.userAgentProduct)" } ?? Self.userAgentProduct
    self.webView = view
    addSubview(view)
    view.frame = bounds

    // 1. 영속 WKHTTPCookieStore에 이전 실행의 쿠키가 남아 있는지 먼저 기록한다(값은 SHA256 앞 8자만)
    let cookieStore = config.websiteDataStore.httpCookieStore
    cookieStore.getAllCookies { [weak self] before in
      guard let self, !self.detached else { return }
      self.cookiesBeforeInject = before.map(Self.describeCookie)
      let secretCookie = URL(string: gw.origin).flatMap { origin in
        HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": gw.localCookieHeader], for: origin).first
      }
      guard let secretCookie else {
        self.writeResultsFile(tag: "cookie_parse_failed")
        return
      }
      cookieStore.setCookie(secretCookie) { [weak self] in
        guard let self, !self.detached else { return }
        cookieStore.getAllCookies { [weak self] after in
          guard let self, !self.detached else { return }
          self.cookiesAfterInject = after.map(Self.describeCookie)
          self.main {
            guard !self.detached, let url = URL(string: gw.consoleUrl) else { return }
            self.webViewLoadStartMs = self.elapsedMs()
            view.load(URLRequest(url: url))
            self.startCommandWatcher()
          }
        }
      }
    }
  }

  private static func buildStorageUserScript(targetBytes: Int) -> String {
    // 규격 4.1·4.2절: 키 1~128자, 값 16 KiB 이하, 전체 JSON을 한 번 더 JS 문자열로 인용해
    // window.__fleetMobileStorage = JSON.parse(...) 로 주입한다.
    let chunkValue = String(repeating: "a", count: 4096)
    let entryCount = max(1, targetBytes / 4096)
    var values: [String: String] = [:]
    values.reserveCapacity(entryCount)
    for i in 0..<entryCount {
      values[String(format: "srv-key-%04d", i)] = chunkValue
    }
    let payload: [String: Any] = ["v": 1, "values": values]
    let json = (try? JSONSerialization.data(withJSONObject: payload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"v\":1,\"values\":{}}"
    let literal = (try? JSONEncoder().encode(json)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"{}\""
    return "(() => { const v = JSON.parse(\(literal)); Object.defineProperty(window, \"__fleetMobileStorage\", { value: v, configurable: true, enumerable: false, writable: false }); })();"
  }

  private static func describeCookie(_ c: HTTPCookie) -> [String: Any] {
    let hashPrefix = SHA256.hash(data: Data(c.value.utf8)).prefix(4).map { String(format: "%02x", $0) }.joined()
    return [
      "name": c.name,
      "domain": c.domain,
      "path": c.path,
      "isSecure": c.isSecure,
      "isHTTPOnly": c.isHTTPOnly,
      "isSessionOnly": c.isSessionOnly,
      "sameSite": c.sameSitePolicy?.rawValue ?? "none",
      "valueHash8": hashPrefix,
    ]
  }

  // MARK: - WKScriptMessageHandler

  public func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == Self.spikeMessageObject, let text = message.body as? String,
          let data = text.data(using: .utf8),
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let type = obj["type"] as? String else { return }
    let payload = obj["payload"] as? [String: Any] ?? [:]

    if type == "firstPaint" {
      coldStartToFirstPaintMs = elapsedMs()
      emitConnected()
      writeResultsFile(tag: "first_paint", extra: ["firstPaintPayload": payload])
      if (spikeConfig["mode"] as? String) == "dual" {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
          self?.triggerDualServerSuite()
        }
      } else if (spikeConfig["mode"] as? String) == "connLimit" {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
          self?.triggerConnLimitSuite()
        }
      }
    } else if type == "snapshot" {
      let tag = (payload["tag"] as? String) ?? "snapshot"
      if let state = payload["state"] as? [String: Any] {
        lastWebSnapshot = state
      }
      writeResultsFile(tag: tag)
    } else if type == "dualSuiteReady" {
      writeResultsFile(tag: "dual_suite_ready")
    }
  }

  private func triggerDualServerSuite() {
    guard let view = webView else { return }
    let records = targetStore.records()
    guard records.count >= 2 else {
      writeResultsFile(tag: "dual_missing_targets", extra: ["targetCount": records.count])
      return
    }
    let idA = records[0].id
    let idB = records[1].id
    let servers: [[String: Any]] = records.map { ["id": $0.id, "label": $0.target.label, "state": "ready"] }
    var cfg: [String: Any] = [
      "idA": idA,
      "idB": idB,
      "servers": servers,
      "commodoreA": (spikeConfig["commodoreA"] as? String) ?? "",
      "theaterA": (spikeConfig["theaterA"] as? String) ?? "",
      "commodoreB": (spikeConfig["commodoreB"] as? String) ?? "",
      "theaterB": (spikeConfig["theaterB"] as? String) ?? "",
    ]
    if let bad = extraBadPinId { cfg["idBadPin"] = bad }
    guard let jsonData = try? JSONSerialization.data(withJSONObject: cfg),
          let json = String(data: jsonData, encoding: .utf8) else { return }
    view.evaluateJavaScript("window.__runDualServerSuite && window.__runDualServerSuite(\(json));", completionHandler: nil)
  }

  private func triggerConnLimitSuite() {
    guard let view = webView, let first = targetStore.records().first else { return }
    let js = "window.__runConnLimitSuite && window.__runConnLimitSuite(\(Self.jsString(first.id)));"
    view.evaluateJavaScript(js, completionHandler: nil)
  }

  private func startCommandWatcher() {
    commandTimer?.invalidate()
    commandTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
      self?.pollSpikeCommand()
    }
  }

  private func pollSpikeCommand() {
    let url = documentsDir().appendingPathComponent("spike-command.json")
    guard let data = try? Data(contentsOf: url),
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let seq = obj["seq"] as? Int, seq > lastCommandSeq,
          let cmd = obj["cmd"] as? String else { return }
    lastCommandSeq = seq
    if cmd == "postKill" {
      let records = targetStore.records()
      guard records.count >= 2 else { return }
      let marker = (obj["marker"] as? String) ?? "AFTER-B-KILLED"
      let idA = records[0].id
      let idB = records[1].id
      let js = "window.__verifyAfterServerBKill && window.__verifyAfterServerBKill(\(Self.jsString(idA)), \(Self.jsString(idB)), \(Self.jsString(marker)));"
      webView?.evaluateJavaScript(js, completionHandler: nil)
    } else if cmd == "removeTargetB" {
      let records = targetStore.records()
      if records.count >= 2 {
        gateway?.removeTarget(id: records[1].id)
        writeResultsFile(tag: "target_b_removed_from_gateway")
      }
    } else if cmd == "captureMetrics" {
      writeResultsFile(tag: "metrics_snapshot")
    }
  }

  private static func jsString(_ s: String) -> String {
    guard let data = try? JSONEncoder().encode(s), let out = String(data: data, encoding: .utf8) else { return "\"\"" }
    return out
  }

  // MARK: - WKNavigationDelegate

  public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let gw = gateway, let url = navigationAction.request.url else { decisionHandler(.cancel); return }
    let local = url.scheme == "https" && url.host == gw.host && (url.port ?? 443) == gw.port && url.user == nil
    decisionHandler(local ? .allow : .cancel)
  }

  public func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard let gw = gateway,
          challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = challenge.protectionSpace.serverTrust else {
      completionHandler(.cancelAuthenticationChallenge, nil); return
    }
    let host = challenge.protectionSpace.host
    let port = challenge.protectionSpace.port
    let leaf: SecCertificate? = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
    let matched = host == gw.host && leaf != nil && LocalCertificatePolicy.matches(leaf!, gw.localCertificate, gw.host)
    tlsChallenges.append([
      "atMs": elapsedMs(),
      "host": host,
      "port": port,
      "protocol": challenge.protectionSpace.protocol ?? "",
      "matched": matched,
      "certFpPrefix": leaf.map { String(CertificatePolicy.fingerprint($0).prefix(12)) } ?? "none",
    ])
    if matched {
      completionHandler(.useCredential, URLCredential(trust: trust))
    } else {
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }

  public func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    didCommitCount += 1
    writeResultsFile(tag: "did_commit_\(didCommitCount)")
  }

  public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    didFinishCount += 1
    emitConnected()
    writeResultsFile(tag: "did_finish_\(didFinishCount)")
  }

  public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    writeResultsFile(tag: "did_fail", extra: ["navError": error.localizedDescription])
  }

  public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    writeResultsFile(tag: "did_fail_provisional", extra: ["navError": error.localizedDescription])
  }

  // MARK: - Snapshots & Config

  private func documentsDir() -> URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
  }

  private func loadSpikeConfig() -> [String: Any] {
    let url = documentsDir().appendingPathComponent("spike-config.json")
    guard let data = try? Data(contentsOf: url),
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
    return obj
  }

  private func resolveAssetsDirectory() -> URL {
    if let custom = spikeConfig["assetsDir"] as? String, !custom.isEmpty {
      let candidate = documentsDir().appendingPathComponent(custom)
      if FileManager.default.fileExists(atPath: candidate.appendingPathComponent("manifest.json").path) {
        return candidate
      }
    }
    let mainConsole = Bundle.main.bundleURL.appendingPathComponent("console")
    if FileManager.default.fileExists(atPath: mainConsole.appendingPathComponent("manifest.json").path) {
      return mainConsole
    }
    return Bundle(for: FleetConsoleView.self).bundleURL.appendingPathComponent("console")
  }

  private func writePreBootStorageSnapshot() {
    let records = targetStore.records()
    let targetSummary: [[String: Any]] = records.map { rec in
      [
        "id": rec.id,
        "origin": rec.target.origin,
        "hostname": rec.target.hostname,
        "port": rec.target.port,
        "label": rec.target.label,
        "renamed": rec.renamed,
        "oldLocalHost": rec.target.loopback.host,
        "oldLocalPort": rec.target.loopback.port,
        "fpPrefix": String(rec.target.fingerprint.prefix(8)),
      ]
    }
    // 쿠키 이름만 요약(값 미기록)
    var cookieSummary: [String: [String]] = [:]
    if let raw = kv.string(forKey: "fleet-mobile-cookies"),
       let data = raw.data(using: .utf8),
       let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: [String: String]] {
      for (orig, map) in parsed { cookieSummary[orig] = Array(map.keys).sorted() }
    }
    let app = appearanceStore.load()
    let payload: [String: Any] = [
      "capturedAtEpochMs": initEpochMs,
      "targetsV3Count": records.count,
      "activeOrigin": targetStore.active()?.origin ?? NSNull(),
      "targets": targetSummary,
      "cookieNamesByOrigin": cookieSummary,
      "appearance": ["colorMode": app.colorMode.rawValue, "fontScale": app.fontScale.rawValue],
      "savedAppPortBeforeBoot": kv.string(forKey: SingleLoopbackGateway.appPortKey) ?? NSNull(),
    ]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) {
      try? data.write(to: documentsDir().appendingPathComponent("storage-snapshot.json"), options: .atomic)
    }
  }

  private func writeResultsFile(tag: String, extra: [String: Any] = [:]) {
    let gw = gateway
    let metricsObj: Any
    if let gw, let mData = try? JSONEncoder().encode(gw.metrics()),
       let mJson = try? JSONSerialization.jsonObject(with: mData) {
      metricsObj = mJson
    } else {
      metricsObj = [:]
    }
    let secretHash8: Any = gw.map {
      SHA256.hash(data: Data($0.secret.utf8)).prefix(4).map { String(format: "%02x", $0) }.joined()
    } ?? NSNull()
    var out: [String: Any] = [
      "tag": tag,
      "updatedAtEpochMs": Date().timeIntervalSince1970 * 1000.0,
      "elapsedSinceInitMs": elapsedMs(),
      "gatewayOrigin": gw?.origin ?? NSNull(),
      "gatewayPort": gw?.port ?? 0,
      "persistedPortBeforeStart": gw?.persistedPortBeforeStart ?? NSNull(),
      "portFallbackOccurred": gw?.portFallbackOccurred ?? false,
      "portBindFailureReason": gw?.portBindFailureReason ?? NSNull(),
      "localCertFpPrefix": gw?.localCertFingerprintPrefix ?? NSNull(),
      "gatewaySecretHash8": secretHash8,
      "gatewayReadyMs": gatewayReadyMs,
      "webViewLoadStartMs": webViewLoadStartMs,
      "coldStartToFirstPaintMs": coldStartToFirstPaintMs ?? NSNull(),
      "injectedStorageKiB": injectedStorageKiB,
      "injectedStorageBytes": injectedStorageBytes,
      "storageScriptBuildMs": storageScriptBuildMs,
      "didCommitCount": didCommitCount,
      "didFinishCount": didFinishCount,
      "cookiesBeforeInject": cookiesBeforeInject,
      "cookiesAfterInject": cookiesAfterInject,
      "tlsChallenges": tlsChallenges,
      "joinOutcomes": joinOutcomes,
      "gatewayMetrics": metricsObj,
      "webSnapshot": lastWebSnapshot,
    ]
    for (k, v) in extra { out[k] = v }
    if let data = try? JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys]) {
      try? data.write(to: documentsDir().appendingPathComponent("spike-results.json"), options: .atomic)
    }
  }

  private func elapsedMs() -> Double {
    let diff = DispatchTime.now().uptimeNanoseconds - initUptimeNs
    return Double(diff) / 1_000_000.0
  }

  // MARK: - Legacy Expo module surface (App.tsx 호환 유지)

  private func emitConnected() {
    main {
      self.onFleetEvent(["type": "connected", "active": true, "label": "Spike"])
    }
  }

  private func receiveLink(_ rawLink: String) {
    guard let parsed = try? AccessLink.parse(rawLink) else { return }
    worker.async { [weak self] in
      guard let self else { return }
      let target = parsed.withoutCredential(LoopbackIdentity(host: "127.0.0.1", port: self.gateway?.port ?? 1))
      do {
        try self.connection.preflight(target)
        try self.connection.join(target, token: parsed.token, deviceName: self.deviceName())
        try self.connection.verifyReachable(target)
        _ = self.targetStore.upsert(target)
        if let rec = self.targetStore.records().first(where: { $0.target.origin == target.origin }) {
          self.gateway?.upsertTarget(id: rec.id, target: rec.target)
        }
        self.writeResultsFile(tag: "link_paired")
      } catch {
        FleetLog.failed("spike-link", String(describing: error))
      }
    }
  }

  public func retry() {}
  public func resume() { if didFinishCount > 0 { emitConnected() } }
  public func dismissLinkError() {}
  public func submitAccessLink(_ link: String) { receiveLink(link) }
  public func connectTo(_ origin: String) {}
  public func removeTarget(_ origin: String) {
    if let rec = targetStore.records().first(where: { $0.target.origin == origin }) {
      gateway?.removeTarget(id: rec.id)
    }
    targetStore.remove(origin)
    cookies.clear(origin)
  }
  public func renameTarget(_ origin: String, _ label: String, done: @escaping (Bool) -> Void) {
    done(targetStore.rename(origin, to: label) != nil)
  }
  public func listTargets() -> [[String: Any]] {
    targetStore.list().map {
      ["origin": $0.origin, "label": $0.label, "host": $0.hostname, "port": $0.port, "fingerprint": String($0.fingerprint.prefix(8)), "active": true]
    }
  }
  public func navigateBack() -> Bool { false }
  public func getAppearance() -> [String: Any] {
    let a = appearanceStore.load()
    return ["colorMode": a.colorMode.rawValue, "fontScale": a.fontScale.rawValue]
  }
  public func setNavigationBarStyle(_ dark: Bool) {}

  private func deviceName() -> String {
    let name = UIDevice.current.name.trimmingCharacters(in: .whitespaces)
    return name.isEmpty ? "iOS Simulator" : String(name.prefix(80))
  }

  private func main(_ block: @escaping () -> Void) {
    if Thread.isMainThread { block() } else { DispatchQueue.main.async(execute: block) }
  }
}
