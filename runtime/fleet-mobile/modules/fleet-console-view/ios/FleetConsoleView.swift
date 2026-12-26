import ExpoModulesCore
import WebKit
import Network
import UIKit

// 규격 v1.1 단일 게이트웨이 기반 FleetConsoleView.
// - 앱 기동 즉시(대상 0대·전부 꺼짐 포함) 단일 AppGateway를 띄우고 번들 console/ 화면을 단일 WKWebView로 연다.
// - WKWebsiteDataStore.nonPersistent() 유지(화면 저장은 기기 저장소 fleet-mobile-device-storage.json으로).
// - 문서 시작 스크립트 3종(__fleetMobileAppearance, __fleetMobileStorage, __fleetMobileServers)을 이중 JSON 인용으로 주입.
// - fleetAppearance 메시지(set, chrome, edge on:true|false, colors, store, open, locale, ready)를 엄격한 출처·주프레임 문 뒤에서 처리.
// - ready 신호 또는 2.5초 상한 중 먼저 온 쪽에 웹뷰를 드러낸다.
// - QR 촬영은 POST /app/v1/scan(202) -> RN 스캐너(scan-request) -> completeScan -> fleet-mobile-call({request}) -> GET /app/v1/scan/<request>.

public final class FleetConsoleView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  private static let userAgentProduct = "FleetMobile/0.1.0"
  private static let readyRevealTimeoutSeconds: TimeInterval = 2.5
  private static let backTimeoutMilliseconds = 300

  private let onFleetEvent = EventDispatcher()
  private let kv: KeyValueStore = UserDefaultsKeyValueStore()
  private let targetStore: TargetStore
  private let cookies: FleetCookieJar
  private let connection: RemoteConnection
  private let deviceStorage = DeviceStorage()
  private let appearanceStore = AppearanceStore(store: UserDefaultsKeyValueStore(suiteName: "fleet-mobile-appearance"))
  private let bootQueue = DispatchQueue(label: "fleet-mobile-view-boot")
  /// 기기 저장소 쓰기 전용 직렬 큐(망 대기 add/attach/reopen과 분리해 쓰기 순서 유지·비차단).
  private let storageQueue = DispatchQueue(label: "fleet-mobile-device-storage")
  private lazy var storageScriptSync = StorageStartScriptSync(
    store: deviceStorage,
    schedule: { [storageQueue] delayMs, task in
      let work = DispatchWorkItem(block: task)
      storageQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: work)
      return { work.cancel() }
    },
    onScriptReady: { [weak self] origin, storageScript in
      self?.main {
        guard let self, !self.detached, let view = self.webView, let gw = self.gateway, gw.origin == origin else { return }
        self.installUserScripts(on: view.configuration.userContentController, gateway: gw, storageScript: storageScript)
      }
    }
  )
  private let networkMonitorQueue = DispatchQueue(label: "fleet-mobile-network-monitor")
  private var pathMonitor: NWPathMonitor?
  private let sawNetworkLoss = Atomic(false)
  private let pendingLinks = PendingLinkQueue<AppGateway>()
  private let linkResults = OsLinkResultBuffer()
  private lazy var linkReceiver = FleetLinkReceiver { [weak self] link in self?.receiveOsDeepLink(link) }

  private var gateway: AppGateway?
  private var webView: WKWebView?
  private var detached = false

  private lazy var appearance: Appearance = appearanceStore.load()
  private lazy var localeTag: String? = appearanceStore.loadLocale()
  private var shellColors: ShellColors?
  private var currentChromeTop = "bg"
  private var currentChromeBottom = "bg"
  private var edgeToEdge = false
  private var keyboardInset: CGFloat = 0
  private var lastReportedInsets: UIEdgeInsets?
  private var lastFoldWindow: FoldWindow?
  private var lastSystemDark: Bool?
  private var lastSystemFontScale: Double?

  // 문서당 1회 ready 게이트(규격 4.1절: ready 또는 2.5초 상한 중 먼저 온 쪽에 웹뷰 드러냄).
  private var readyReceivedForDocument = false
  private var webViewRevealed = false
  private var revealTimer: DispatchWorkItem?
  private var localCertificateObserved = false
  private var recoveringTermination = false

  private var systemDark: Bool { traitCollection.userInterfaceStyle == .dark }
  private var systemFontScale: Double {
    let base: CGFloat = 16.0
    let scaled = UIFontMetrics.default.scaledValue(for: base, compatibleWith: traitCollection)
    let ratio = Double(scaled / base)
    return (ratio.isFinite && ratio > 0) ? min(max(ratio, 0.5), 4.0) : 1.0
  }

  private var appVersion: String? {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
  }

  public required init(appContext: AppContext? = nil) {
    targetStore = TargetStore(store: kv)
    cookies = FleetCookieJar(store: kv)
    connection = RemoteConnection(cookies: cookies)
    super.init(appContext: appContext)

    _ = storageScriptSync
    _ = FleetLinkInbox.attach(linkReceiver)
    observeKeyboard()
    startGatewayAndMount()
  }

  deinit {
    teardown()
  }

  public override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil { teardown() }
  }

  public override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    let chrome = safeAreaInsets
    let insetsChanged = lastReportedInsets != chrome
    if insetsChanged {
      lastReportedInsets = chrome
      emitInsets(chrome)
    }
    let nextFold = currentFoldWindow()
    let foldChanged = lastFoldWindow != nextFold
    if foldChanged {
      lastFoldWindow = nextFold
    }
    if insetsChanged || foldChanged {
      republishAppearance()
    }
    layoutWebView()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    let nextFold = currentFoldWindow()
    if lastFoldWindow != nextFold {
      lastFoldWindow = nextFold
      republishAppearance()
    }
    layoutWebView()
  }

  public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    let dark = systemDark
    let scale = systemFontScale
    if lastSystemDark != dark || lastSystemFontScale != scale {
      lastSystemDark = dark
      lastSystemFontScale = scale
      republishAppearance()
    }
  }

  private func teardown() {
    guard !detached else { return }
    detached = true
    let activeGateway = pendingLinks.onDetached()
    linkResults.clear()
    // 대기 중인 300ms 스크립트 설치 타이머만 끊고, storageQueue에 이미 올라간 쓰기는 끝까지 남긴다.
    storageScriptSync.close()
    revealTimer?.cancel()
    revealTimer = nil
    stopNetworkMonitor()
    NotificationCenter.default.removeObserver(self)
    FleetLinkInbox.detach(linkReceiver)
    if let view = webView {
      view.stopLoading()
      view.navigationDelegate = nil
      view.uiDelegate = nil
      view.configuration.userContentController.removeAllScriptMessageHandlers()
      view.removeFromSuperview()
    }
    webView = nil
    (activeGateway ?? gateway)?.close()
    gateway = nil
  }

  // MARK: - Single gateway boot

  private func startGatewayAndMount() {
    bootQueue.async { [weak self] in
      guard let self else { return }
      do {
        let assetUrl = self.resolveAssetsDirectory()
        let bundle = try AppAssetBundle.load(from: assetUrl)
        let gw = try AppGateway(
          targetStore: self.targetStore,
          remote: self.connection,
          cookies: self.cookies,
          assets: bundle,
          deviceStorage: self.deviceStorage,
          deviceNameProvider: { [weak self] in self?.deviceName() ?? "iOS device" }
        )
        gw.onServersChanged = { [weak self] in
          self?.main { self?.republishServers() }
        }
        gw.control?.onScanRequested = { [weak self] requestId in
          self?.emitPayload(["type": "scan-request", "request": requestId])
        }
        gw.control?.onScanCompleted = { [weak self] requestId in
          self?.main { self?.dispatchScanCallEvent(requestId: requestId) }
        }
        try gw.start()
        guard let initialLinks = self.pendingLinks.activate(gw) else {
          gw.close()
          return
        }
        self.gateway = gw
        if self.detached {
          self.pendingLinks.onDetached()?.close()
          self.gateway = nil
          return
        }

        if !initialLinks.isEmpty {
          gw.controlQueue.async { [weak self] in
            for link in initialLinks {
              guard let self, !self.detached else { break }
              self.runOsDeepLinkSync(on: gw, rawLink: link)
            }
          }
        }

        // 초기 마운트 전에 메인 스레드 밖에서 기기 저장소 시작 스크립트를 미리 직렬화한다.
        _ = self.storageScriptSync.scriptForReload(origin: gw.origin)

        self.main {
          guard !self.detached else { gw.close(); return }
          self.lastSystemDark = self.systemDark
          self.lastSystemFontScale = self.systemFontScale
          self.lastReportedInsets = self.safeAreaInsets
          self.lastFoldWindow = self.currentFoldWindow()
          self.emitInsets(self.safeAreaInsets)
          self.startNetworkMonitor()
          self.mountWebView(gateway: gw, recovered: false)
        }
      } catch {
        self.pendingLinks.onStartFailed()
        FleetLog.failed("app-gateway-boot", String(describing: error))
        self.emitPayload(["type": "error", "code": "gateway_bind_failed"])
      }
    }
  }

  private func resolveAssetsDirectory() -> URL {
    let mainConsole = Bundle.main.bundleURL.appendingPathComponent("console")
    if FileManager.default.fileExists(atPath: mainConsole.appendingPathComponent("manifest.json").path) {
      return mainConsole
    }
    return Bundle(for: FleetConsoleView.self).bundleURL.appendingPathComponent("console")
  }

  private func mountWebView(gateway gw: AppGateway, recovered: Bool) {
    if let old = webView {
      old.stopLoading()
      old.navigationDelegate = nil
      old.uiDelegate = nil
      old.configuration.userContentController.removeAllScriptMessageHandlers()
      old.removeFromSuperview()
      webView = nil
    }

    readyReceivedForDocument = false
    linkResults.markDocumentUnready()
    webViewRevealed = false
    localCertificateObserved = false

    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: AppearanceBridge.messageObject)
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    // 규격 4.2절: 화면 저장은 기기 저장소(fleet-mobile-device-storage.json)로 가므로 비영속 유지.
    config.websiteDataStore = .nonPersistent()
    config.suppressesIncrementalRendering = false
    let prefs = WKWebpagePreferences()
    prefs.allowsContentJavaScript = true
    config.defaultWebpagePreferences = prefs

    installUserScripts(
      on: config.userContentController,
      gateway: gw,
      storageScript: storageScriptSync.scriptForReload(origin: gw.origin)
    )

    let view = WKWebView(frame: bounds, configuration: config)
    view.navigationDelegate = self
    view.uiDelegate = self
    view.isOpaque = true
    view.alpha = 0
    view.scrollView.bounces = false
    view.allowsBackForwardNavigationGestures = false
    view.customUserAgent = (view.value(forKey: "userAgent") as? String).map { "\($0) \(Self.userAgentProduct)" } ?? Self.userAgentProduct
    self.webView = view
    addSubview(view)
    layoutWebView()

    guard let originUrl = URL(string: gw.origin),
          let secretCookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": gw.localCookieHeader], for: originUrl).first,
          let consoleUrl = URL(string: gw.consoleUrl) else {
      FleetLog.failed("webview-cookie", "gateway cookie parse failed")
      return
    }

    config.websiteDataStore.httpCookieStore.setCookie(secretCookie) { [weak self] in
      guard let self else { return }
      self.main {
        guard !self.detached, self.webView === view else { return }
        self.scheduleRevealDeadline(recovered: recovered)
        view.load(URLRequest(url: consoleUrl))
      }
    }
  }

  private func installUserScripts(
    on ucc: WKUserContentController,
    gateway gw: AppGateway,
    storageScript: String? = nil
  ) {
    ucc.removeAllUserScripts()
    let scripts = [
      appearanceScript(gateway: gw),
      storageScript ?? storageScriptSync.cachedOrBuild(origin: gw.origin),
      serversScript(gateway: gw),
    ]
    for source in scripts {
      ucc.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
  }

  /// 키보드(keyboardInset)를 빼지 않은 현재 안전영역 크기.
  private func currentFoldWindow() -> FoldWindow? {
    let chrome = safeAreaInsets
    let width = Double(bounds.width - chrome.left - chrome.right)
    let height = Double(bounds.height - chrome.top - chrome.bottom)
    let candidate = FoldWindow(width: width, height: height)
    return candidate.isValid ? candidate : nil
  }

  private func appearanceScript(gateway gw: AppGateway) -> String {
    let chrome = safeAreaInsets
    let insets = AppearanceInsets(top: Double(chrome.top), right: Double(chrome.right), bottom: Double(chrome.bottom), left: Double(chrome.left))
    return AppearanceBridge.appScript(
      appearance,
      systemDark: systemDark,
      systemFontScale: systemFontScale,
      appVersion: appVersion,
      insets: insets,
      foldWindow: currentFoldWindow(),
      gatewayOrigin: gw.origin
    )
  }

  private func serversScript(gateway gw: AppGateway) -> String {
    let records = targetStore.records()
    let items = records.map { rec in
      ServerPresentationItem.from(record: rec, state: gw.targetState(for: rec))
    }
    let snapshot = MobileServersSnapshot(preferred: targetStore.preferredId(), servers: items)
    return ServersBridge.script(snapshot, gatewayOrigin: gw.origin)
  }

  private func republishAppearance() {
    guard let gw = gateway, let view = webView else { return }
    installUserScripts(on: view.configuration.userContentController, gateway: gw)
    view.evaluateJavaScript(appearanceScript(gateway: gw), completionHandler: nil)
  }

  private func republishServers() {
    guard let gw = gateway, let view = webView else { return }
    installUserScripts(on: view.configuration.userContentController, gateway: gw)
    view.evaluateJavaScript(serversScript(gateway: gw), completionHandler: nil)
  }

  private func dispatchScanCallEvent(requestId: String) {
    guard let gw = gateway, let view = webView,
          let script = ServersBridge.callEventScript(requestId: requestId, gatewayOrigin: gw.origin) else { return }
    view.evaluateJavaScript(script, completionHandler: nil)
  }

  private func dispatchLifecycleEvent(type: String) {
    guard !detached, let gw = gateway, let view = webView,
          let script = ServersBridge.lifecycleEventScript(type: type, gatewayOrigin: gw.origin) else { return }
    view.evaluateJavaScript(script, completionHandler: nil)
  }

  private func dispatchLinkResultEvent(_ event: OsLinkResultEvent) {
    guard !detached, let gw = gateway, let view = webView,
          let script = ServersBridge.linkResultEventScript(event, gatewayOrigin: gw.origin) else { return }
    view.evaluateJavaScript(script, completionHandler: nil)
  }

  private func startNetworkMonitor() {
    guard pathMonitor == nil else { return }
    let monitor = NWPathMonitor()
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      if path.status == .satisfied {
        if self.sawNetworkLoss.compareAndSet(expected: true, new: false) {
          self.main { self.dispatchLifecycleEvent(type: "online") }
        }
      } else {
        _ = self.sawNetworkLoss.compareAndSet(expected: false, new: true)
      }
    }
    monitor.start(queue: networkMonitorQueue)
    pathMonitor = monitor
  }

  private func stopNetworkMonitor() {
    pathMonitor?.cancel()
    pathMonitor = nil
  }

  private func scheduleRevealDeadline(recovered: Bool) {
    revealTimer?.cancel()
    let work = DispatchWorkItem { [weak self] in
      self?.revealWebView(recovered: recovered)
    }
    revealTimer = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.readyRevealTimeoutSeconds, execute: work)
  }

  private func revealWebView(recovered: Bool) {
    guard !detached, !webViewRevealed else { return }
    webViewRevealed = true
    revealTimer?.cancel()
    revealTimer = nil
    webView?.alpha = 1
    var payload: [String: Any] = ["type": "connected"]
    if recovered { payload["recovered"] = true }
    emitPayload(payload)
  }

  // MARK: - Layout & Keyboard

  private func layoutWebView() {
    guard let view = webView else { return }
    let chrome = safeAreaInsets
    let top: CGFloat = edgeToEdge ? 0 : chrome.top
    let left = chrome.left
    let right = chrome.right
    let bottom = edgeToEdge ? keyboardInset : max(chrome.bottom, keyboardInset)
    view.frame = CGRect(
      x: left,
      y: top,
      width: max(0, bounds.width - left - right),
      height: max(0, bounds.height - top - bottom)
    )
    if edgeToEdge {
      view.scrollView.contentInset = .zero
      view.scrollView.scrollIndicatorInsets = .zero
    }
  }

  private func observeKeyboard() {
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleKeyboardFrame(_:)),
      name: UIResponder.keyboardWillChangeFrameNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleKeyboardHide(_:)),
      name: UIResponder.keyboardWillHideNotification,
      object: nil
    )
  }

  @objc private func handleKeyboardFrame(_ note: Notification) {
    guard let endFrame = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
    let converted = convert(endFrame, from: nil)
    let overlap = max(0, bounds.maxY - converted.minY)
    if keyboardInset != overlap {
      keyboardInset = overlap
      layoutWebView()
    }
  }

  @objc private func handleKeyboardHide(_ note: Notification) {
    if keyboardInset != 0 {
      keyboardInset = 0
      layoutWebView()
    }
  }

  // MARK: - WKScriptMessageHandler (규격 4.1절)

  public func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == AppearanceBridge.messageObject, let gw = gateway else { return }
    let origin = message.frameInfo.securityOrigin
    let senderOrigin = "\(origin.protocol)://\(origin.host):\(origin.port)"
    guard let accepted = AppearanceBridge.accept(
      fromCommittedView: webView != nil && message.webView === webView,
      isMainFrame: message.frameInfo.isMainFrame,
      fromGatewayOrigin: senderOrigin == gw.origin,
      body: message.body
    ) else { return }
    handleAppearanceMessage(accepted, gateway: gw)
  }

  private func handleAppearanceMessage(_ message: AppearanceMessage, gateway gw: AppGateway) {
    switch message {
    case .set(let next):
      if next != appearance {
        appearance = next
        appearanceStore.save(next)
      }
      republishAppearance()
      emitPayload(["type": "appearance", "colorMode": appearance.colorMode.rawValue, "fontScale": appearance.fontScale.rawValue])

    case .chrome(let top, let bottom):
      currentChromeTop = top
      currentChromeBottom = bottom
      applyShellBackground()
      emitPayload(["type": "chrome", "top": top, "bottom": bottom])

    case .edge(let on):
      if edgeToEdge != on {
        edgeToEdge = on
        layoutWebView()
      }
      emitPayload(["type": "edge", "on": on])

    case .colors(let colors):
      shellColors = colors
      applyShellBackground()
      var payload: [String: Any] = [
        "type": "colors",
        "scheme": colors.scheme,
        "background": colors.background,
        "foreground": colors.foreground,
      ]
      if let bg = colors.bg { payload["bg"] = bg }
      if let bgDeep = colors.bgDeep { payload["bgDeep"] = bgDeep }
      if let surface = colors.surface { payload["surface"] = surface }
      if let scrim = colors.scrim { payload["scrim"] = scrim }
      emitPayload(payload)

    case .store(let key, let value):
      // 뷰 분리(teardown) 뒤에도 이미 큐에 올라간 쓰기가 유실되지 않게 storage·sync를 직접 잡는다.
      let origin = gw.origin
      let storage = self.deviceStorage
      let sync = self.storageScriptSync
      storageQueue.async {
        let beforeVersion = storage.currentVersion()
        if storage.set(key, value), storage.currentVersion() != beforeVersion {
          sync.markDirty(origin: origin)
        }
      }

    case .open(let url):
      if isAllowedExternalWeb(url, gateway: gw) {
        delegateExternally(url)
      }

    case .locale(let tag):
      localeTag = tag
      appearanceStore.saveLocale(tag)
      emitPayload(["type": "locale", "locale": tag])

    case .ready:
      guard !readyReceivedForDocument else { return }
      readyReceivedForDocument = true
      revealWebView(recovered: recoveringTermination)
      recoveringTermination = false
      let buffered = linkResults.markDocumentReady()
      if !buffered.isEmpty {
        // 성공 결과가 하나라도 있으면 문서가 해당 id를 이미 알 수 있도록 목록을 먼저 맞춘다(규격 4.2절).
        if buffered.contains(where: { if case .ok = $0.result { return true }; return false }) {
          republishServers()
        }
        for event in buffered {
          dispatchLinkResultEvent(event)
        }
      }
    }
  }

  private func applyShellBackground() {
    guard let colors = shellColors else { return }
    let hex: String
    switch currentChromeTop {
    case "bg-deep": hex = colors.bgDeep ?? colors.background
    case "scrim": hex = colors.scrim ?? colors.background
    default: hex = colors.bg ?? colors.background
    }
    if let uiColor = Self.uiColor(hex: hex) {
      backgroundColor = uiColor
    }
  }

  // MARK: - WKNavigationDelegate

  public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let gw = gateway, let url = navigationAction.request.url else {
      decisionHandler(.cancel); return
    }
    if navigationAction.targetFrame == nil {
      decisionHandler(.cancel)
      if navigationAction.navigationType == .linkActivated, isAllowedExternalWeb(url, gateway: gw) {
        delegateExternally(url)
      }
      return
    }
    let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? false
    // 비주 프레임은 진입 문서 CSP frame-src 'none'으로 닫히므로 로컬 출처 허용 분기를 그대로 둔다(규격 3.x절).
    if !isMainFrame {
      decisionHandler(isLocalOrigin(url, gw) ? .allow : .cancel)
      return
    }
    if isAllowedLocalMainFrame(url, gw) {
      decisionHandler(.allow)
      return
    }
    if navigationAction.navigationType == .linkActivated, isAllowedExternalWeb(url, gateway: gw) {
      decisionHandler(.cancel)
      delegateExternally(url)
      return
    }
    decisionHandler(.cancel)
  }

  public func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard let gw = gateway,
          challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = challenge.protectionSpace.serverTrust else {
      completionHandler(.cancelAuthenticationChallenge, nil); return
    }
    let host = challenge.protectionSpace.host
    let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
    if host == gw.host, let leaf, LocalCertificatePolicy.matches(leaf, gw.localCertificate, gw.host) {
      localCertificateObserved = true
      completionHandler(.useCredential, URLCredential(trust: trust))
    } else {
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }

  public func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    guard webView === self.webView else { return }
    readyReceivedForDocument = false
    linkResults.markDocumentUnready()
    if edgeToEdge {
      edgeToEdge = false
      layoutWebView()
      emitPayload(["type": "edge", "on": false])
    }
  }

  public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard webView === self.webView else { return }
    republishAppearance()
    republishServers()
  }

  /// 규격 2절 불변식 8: 렌더러 프로세스가 죽으면 대상·재페어링과 무관하게 문서를 다시 띄운다.
  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard !detached, webView === self.webView, let gw = gateway else { return }
    recoveringTermination = true
    mountWebView(gateway: gw, recovered: true)
  }

  // MARK: - WKUIDelegate

  public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let gw = gateway, let url = navigationAction.request.url, isAllowedExternalWeb(url, gateway: gw) {
      delegateExternally(url)
    }
    return nil
  }

  // MARK: - OS deep link (규격 4.3절: fleet:// 링크는 문서를 거치지 않고 네이티브가 바로 5절 흐름)

  private func receiveOsDeepLink(_ rawLink: String) {
    guard let gw = pendingLinks.enqueueOrTarget(rawLink) else { return }
    gw.controlQueue.async { [weak self] in
      guard let self, !self.detached else { return }
      self.runOsDeepLinkSync(on: gw, rawLink: rawLink)
    }
  }

  private func runOsDeepLinkSync(on gw: AppGateway, rawLink: String) {
    let result: AppControlHandler.AddResult
    if let ctrl = gw.control {
      result = ctrl.addAccessLink(rawLink)
    } else {
      result = .failed(reason: "unreachable", retryAfterSeconds: nil)
    }
    // addAccessLink는 성공 시 반환 전에 onServersChanged(-> main republishServers)를 먼저 예약한다.
    // main 큐 FIFO 순서에 따라 결과 이벤트는 목록 갱신 뒤에 도착한다.
    main { [weak self] in
      guard let self, !self.detached else { return }
      if let immediate = self.linkResults.submit(result) {
        self.dispatchLinkResultEvent(immediate)
      }
    }
  }

  // MARK: - Expo module surface

  public func completeScan(_ requestId: String, _ accessLink: String?) {
    gateway?.control?.completeScan(requestId: requestId, accessLink: accessLink)
  }

  public func getLocale() -> String? {
    localeTag
  }

  public func retry() {
    main {
      guard !self.detached else { return }
      guard let gw = self.gateway else {
        if self.pendingLinks.beginRetry() { self.startGatewayAndMount() }
        return
      }
      guard let view = self.webView else {
        self.mountWebView(gateway: gw, recovered: false)
        return
      }
      guard let url = URL(string: gw.consoleUrl) else { return }
      // 같은 웹뷰 재적재 직전: 직렬 storageQueue에서 앞선 쓰기를 모두 반영한 최신 스크립트를 만든 뒤 load한다.
      let origin = gw.origin
      let sync = self.storageScriptSync
      self.storageQueue.async { [weak self, weak view] in
        let storageScript = sync.scriptForReload(origin: origin)
        DispatchQueue.main.async {
          guard let self, !self.detached, let view, self.webView === view, self.gateway === gw else { return }
          self.installUserScripts(on: view.configuration.userContentController, gateway: gw, storageScript: storageScript)
          view.load(URLRequest(url: url))
        }
      }
    }
  }

  public func resume() {
    main {
      if self.webViewRevealed {
        self.dispatchLifecycleEvent(type: "resume")
        self.emitPayload(["type": "connected"])
      }
    }
  }

  /// 규격 4.2절: window.__fleetMobileBack(), 300ms 안의 true만 인정.
  public func navigateBack(done: @escaping (Bool) -> Void) {
    main {
      guard let view = self.webView else { done(false); return }
      let settled = Atomic(false)
      let finish: (Bool) -> Void = { consumed in
        guard settled.compareAndSet(expected: false, new: true) else { return }
        done(consumed)
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(Self.backTimeoutMilliseconds)) {
        finish(false)
      }
      view.evaluateJavaScript("typeof window.__fleetMobileBack === \"function\" ? Boolean(window.__fleetMobileBack()) : false") { value, error in
        if error == nil, let b = value as? Bool {
          finish(b)
        } else {
          finish(false)
        }
      }
    }
  }

  public func getAppearance() -> [String: Any] {
    ["colorMode": appearance.colorMode.rawValue, "fontScale": appearance.fontScale.rawValue]
  }

  public func setNavigationBarStyle(_ dark: Bool) {}

  // MARK: - URL & color helpers

  private func isLocalOrigin(_ url: URL, _ gw: AppGateway) -> Bool {
    url.scheme == "https" && url.host == gw.host && (url.port ?? 443) == gw.port && url.user == nil
  }

  private func isAllowedLocalMainFrame(_ url: URL, _ gw: AppGateway) -> Bool {
    guard isLocalOrigin(url, gw) else { return false }
    let path = url.path
    return path == "/console" || path == "/console/" || path.hasPrefix("/console/")
  }

  private func isAllowedExternalWeb(_ url: URL, gateway gw: AppGateway) -> Bool {
    guard let scheme = url.scheme?.lowercased(), (scheme == "https" || scheme == "http"),
          let host = url.host, !host.isEmpty, url.user == nil else { return false }
    if isLocalOrigin(url, gw) { return false }
    let port = url.port ?? (scheme == "https" ? 443 : 80)
    for target in targetStore.list() {
      if scheme == "https",
         host.caseInsensitiveCompare(target.hostname) == .orderedSame,
         port == target.port {
        return false
      }
    }
    return true
  }

  private func delegateExternally(_ url: URL) {
    main { UIApplication.shared.open(url, options: [:], completionHandler: nil) }
  }

  private func emitInsets(_ chrome: UIEdgeInsets) {
    emitPayload([
      "type": "insets",
      "insetTop": Double(chrome.top),
      "insetRight": Double(chrome.right),
      "insetBottom": Double(chrome.bottom),
      "insetLeft": Double(chrome.left),
    ])
  }

  private func emitPayload(_ payload: [String: Any]) {
    main { self.onFleetEvent(payload) }
  }

  private func deviceName() -> String {
    let trimmed = UIDevice.current.name.trimmingCharacters(in: .whitespaces)
    return trimmed.isEmpty ? "iOS device" : String(trimmed.prefix(80))
  }

  private static func uiColor(hex: String) -> UIColor? {
    let raw = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard let value = UInt64(raw, radix: 16) else { return nil }
    if raw.count == 6 {
      let r = CGFloat((value >> 16) & 0xFF) / 255.0
      let g = CGFloat((value >> 8) & 0xFF) / 255.0
      let b = CGFloat(value & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: 1.0)
    } else if raw.count == 8 {
      let r = CGFloat((value >> 24) & 0xFF) / 255.0
      let g = CGFloat((value >> 16) & 0xFF) / 255.0
      let b = CGFloat((value >> 8) & 0xFF) / 255.0
      let a = CGFloat(value & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: a)
    }
    return nil
  }

  private func main(_ block: @escaping () -> Void) {
    if Thread.isMainThread { block() } else { DispatchQueue.main.async(execute: block) }
  }
}
