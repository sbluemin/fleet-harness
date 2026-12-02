import Foundation

// 규격 4.1·4.2절 셸↔문서 통로(`fleetAppearance`, `window.__fleetMobileAppearance`).
// 받는 쪽 문: 보여 주고 있는 웹뷰의 주 프레임, 정확한 앱 출처, 엄격한 JSON 객체, 키가 정확히 일치.
// 어긋나면 조용히 버린다. (레거시 consoles/roster/switch/arrived는 임무 4 삭제 전까지 컴파일 유지.)

public enum ColorMode: String, Equatable, Sendable { case system, dark, light }
public enum FontScale: String, Equatable, Sendable { case small, `default`, large }

public struct Appearance: Equatable, Sendable {
  public let colorMode: ColorMode
  public let fontScale: FontScale
  public init(colorMode: ColorMode, fontScale: FontScale) { self.colorMode = colorMode; self.fontScale = fontScale }
  public static let standard = Appearance(colorMode: .system, fontScale: .default)
  public func dark(systemDark: Bool) -> Bool {
    switch colorMode {
    case .system: return systemDark
    case .dark: return true
    case .light: return false
    }
  }
}

/// 규격 4.1절 `colors` 메시지: 색은 `#rrggbb` 또는 `#rrggbbaa`만 허용한다.
public struct ShellColors: Equatable, Sendable {
  public let scheme: String       // "dark" | "light"
  public let background: String
  public let foreground: String
  public let bg: String
  public let bgDeep: String
  public let surface: String
  public let scrim: String

  public init(
    scheme: String,
    background: String,
    foreground: String,
    bg: String,
    bgDeep: String,
    surface: String,
    scrim: String
  ) {
    self.scheme = scheme
    self.background = background
    self.foreground = foreground
    self.bg = bg
    self.bgDeep = bgDeep
    self.surface = surface
    self.scrim = scrim
  }
}

/// 레거시 Console 표시값(임무 4 삭제 전까지 유지).
public struct ConsolePresentation: Equatable {
  public let label: String
  public let monogram: String
  public let tone: String
  public let address: String
  private static let tones = ["crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose"]

  public static func of(label rawLabel: String, origin: String, hostname: String, port: Int) -> ConsolePresentation? {
    let scalars = Array(rawLabel.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.prefix(64))
    guard let first = scalars.first else { return nil }
    var label = String.UnicodeScalarView()
    label.append(contentsOf: scalars)
    var hash: UInt32 = 0x811c9dc5
    for unit in origin.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 0x01000193
    }
    let host = hostname.contains(":") ? "[\(hostname)]" : hostname
    return ConsolePresentation(
      label: String(label),
      monogram: String(Character(first)).uppercased(),
      tone: tones[Int(hash % UInt32(tones.count))],
      address: String("\(host):\(port)".prefix(128)))
  }
}

/// 시스템 바 + 디스플레이 컷아웃, CSS px. 유한하고 0 이상이며 키보드는 넣지 않는다.
public struct AppearanceInsets: Equatable, Sendable {
  public let top: Double
  public let right: Double
  public let bottom: Double
  public let left: Double

  public init(top: Double, right: Double, bottom: Double, left: Double) {
    self.top = Self.finite(top)
    self.right = Self.finite(right)
    self.bottom = Self.finite(bottom)
    self.left = Self.finite(left)
  }

  public static let zero = AppearanceInsets(top: 0, right: 0, bottom: 0, left: 0)

  private static func finite(_ value: Double) -> Double {
    value.isFinite && value > 0 ? value : 0
  }
}

public enum AppearanceMessage: Equatable {
  case set(Appearance)
  case chrome(top: String, bottom: String)
  /// 규격 4.1절: on: true 와 on: false 모두 받는다.
  case edge(on: Bool)
  /// 규격 4.1절 신설: shell.setAppearance
  case colors(ShellColors)
  /// 규격 4.1절 신설: shell.storage.set (value == nil 이면 삭제)
  case store(key: String, value: String?)
  /// 규격 4.1절 신설: shell.openExternal
  case open(url: URL)
  /// 규격 4.1절 신설: shell.setLocale (BCP 47 태그, 35자 이하 [A-Za-z0-9-])
  case locale(String)
  /// 규격 4.1절 신설: shell.signalReady (문서당 1회)
  case ready

  // 레거시(임무 4 삭제 전까지 컴파일 유지)
  case consoles
  case roster
  case switchConsole(console: String, commodore: String, commander: String?, scrollTop: Double?)
  case arrived
}

public enum AppearanceBridge {
  public static let messageObject = "fleetAppearance"
  private static let maxSmallBody = 1024
  private static let maxOpenBody = 2400
  // 값 상한 512 KiB UTF-8 + JSON 이스케이프 여유(Android AppearanceBridge.MAX_STORE_BODY 2 MiB와 일치).
  private static let maxStoreBody = 2 * 1024 * 1024
  private static let chromeTop: Set<String> = ["bg", "bg-deep", "scrim"]
  private static let chromeBottom: Set<String> = ["bg", "bg-deep", "surface", "scrim"]

  /// 게이트 전체. 인자 하나하나가 호출자가 도착한 메시지에서 잰 조건이다.
  public static func accept(fromCommittedView: Bool, isMainFrame: Bool, fromGatewayOrigin: Bool, body: Any?) -> AppearanceMessage? {
    guard fromCommittedView, isMainFrame, fromGatewayOrigin else { return nil }
    guard let text = body as? String, text.utf8.count <= maxStoreBody,
          let data = text.data(using: .utf8),
          let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
    guard let version = json["v"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
          !CFNumberIsFloatType(version), version.intValue == 1 else { return nil }
    guard let type = json["type"] as? String else { return nil }

    // 본문 길이 상한은 메시지 종류별로 둔다(규격 4.1절).
    switch type {
    case "store":
      break
    case "open":
      guard text.utf16.count <= maxOpenBody else { return nil }
    default:
      guard text.utf16.count <= maxSmallBody else { return nil }
    }

    let keys = Set(json.keys)
    switch type {
    case "set":
      guard keys == ["v", "type", "colorMode", "fontScale"],
            let colorMode = (json["colorMode"] as? String).flatMap(ColorMode.init(rawValue:)),
            let fontScale = (json["fontScale"] as? String).flatMap(FontScale.init(rawValue:)) else { return nil }
      return .set(Appearance(colorMode: colorMode, fontScale: fontScale))

    case "chrome":
      guard keys == ["v", "type", "top", "bottom"],
            let top = json["top"] as? String, chromeTop.contains(top),
            let bottom = json["bottom"] as? String, chromeBottom.contains(bottom) else { return nil }
      return .chrome(top: top, bottom: bottom)

    case "edge":
      guard keys == ["v", "type", "on"],
            let on = json["on"] as? NSNumber, CFGetTypeID(on) == CFBooleanGetTypeID() else { return nil }
      return .edge(on: on.boolValue)

    case "colors":
      guard keys == ["v", "type", "scheme", "background", "foreground", "bg", "bgDeep", "surface", "scrim"],
            let scheme = json["scheme"] as? String, (scheme == "dark" || scheme == "light"),
            let background = hexColor(json["background"]),
            let foreground = hexColor(json["foreground"]),
            let bg = hexColor(json["bg"]),
            let bgDeep = hexColor(json["bgDeep"]),
            let surface = hexColor(json["surface"]),
            let scrim = hexColor(json["scrim"]) else { return nil }
      return .colors(ShellColors(
        scheme: scheme,
        background: background,
        foreground: foreground,
        bg: bg,
        bgDeep: bgDeep,
        surface: surface,
        scrim: scrim
      ))

    case "store":
      guard keys == ["v", "type", "key", "value"],
            let key = json["key"] as? String, DeviceStorage.isValidKey(key) else { return nil }
      if json["value"] is NSNull {
        return .store(key: key, value: nil)
      }
      guard let value = json["value"] as? String else { return nil }
      if value.utf8.count > DeviceStorage.maxValueBytes {
        FleetLog.storageLimitExceeded(key: key)
        return nil
      }
      return .store(key: key, value: value)

    case "open":
      guard keys == ["v", "type", "url"],
            let raw = json["url"] as? String, raw.utf16.count <= 2048,
            let url = parseExternalUrl(raw) else { return nil }
      return .open(url: url)

    case "locale":
      guard keys == ["v", "type", "locale"],
            let tag = json["locale"] as? String, isValidLocale(tag) else { return nil }
      return .locale(tag)

    case "ready":
      return keys == ["v", "type"] ? .ready : nil

    // 레거시(임무 4에서 제거)
    case "consoles":
      return keys == ["v", "type"] ? .consoles : nil
    case "roster":
      return keys == ["v", "type"] ? .roster : nil
    case "arrived":
      return keys == ["v", "type"] ? .arrived : nil
    case "switch":
      guard keys.isSuperset(of: ["v", "type", "console", "commodore"]),
            keys.isSubset(of: ["v", "type", "console", "commodore", "commander", "scrollTop"]),
            let console = json["console"] as? String, TargetStore.isValidId(console),
            let commodore = cleanText(json["commodore"], 128) else { return nil }
      var commander: String?
      if keys.contains("commander") {
        guard let value = cleanText(json["commander"], 128) else { return nil }
        commander = value
      }
      var scrollTop: Double?
      if keys.contains("scrollTop") {
        guard let value = jsonNumber(json["scrollTop"]), value >= 0, value <= 100_000 else { return nil }
        scrollTop = value
      }
      return .switchConsole(console: console, commodore: commodore, commander: commander, scrollTop: scrollTop)

    default:
      return nil
    }
  }

  /// 규격 4.2절 v1.1 `window.__fleetMobileAppearance` 스크립트.
  /// `systemFontScale`을 포함하고, 레거시 `console.{...}`과 `consoles.{roster,seamless}`는 뺀다.
  public static func appScript(
    _ appearance: Appearance,
    systemDark: Bool,
    systemFontScale: Double = 1.0,
    appVersion: String? = nil,
    insets: AppearanceInsets = .zero,
    gatewayOrigin: String
  ) -> String {
    let clampedScale = (systemFontScale.isFinite && systemFontScale > 0)
      ? min(max(systemFontScale, 0.5), 4.0) : 1.0
    var value: [String: Any] = [
      "v": 1,
      "colorMode": appearance.colorMode.rawValue,
      "systemScheme": systemDark ? "dark" : "light",
      "fontScale": appearance.fontScale.rawValue,
      "systemFontScale": clampedScale,
      "chrome": ["scrim": true, "edge": true],
      "insets": ["top": insets.top, "right": insets.right, "bottom": insets.bottom, "left": insets.left],
    ]
    if let appVersion, !appVersion.isEmpty {
      value["app"] = ["version": String(appVersion.prefix(64))]
    }
    let json = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]))
      .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    let literal = jsQuote(json)
    let origin = jsQuote(gatewayOrigin)
    return "(() => { if (window.top !== window || location.origin !== \(origin)) return; "
      + "const v = JSON.parse(\(literal)); "
      + "if (v.app) Object.freeze(v.app); if (v.chrome) Object.freeze(v.chrome); if (v.insets) Object.freeze(v.insets); Object.freeze(v); "
      + "Object.defineProperty(window, \"__fleetMobileAppearance\", { value: v, configurable: true, enumerable: false, writable: false }); "
      + "window.dispatchEvent(new CustomEvent(\"fleet-mobile-appearance\", { detail: v })); })();"
  }

  /// 레거시 스크립트(임무 4 삭제 전까지 기존 테스트 컴파일 유지).
  public static func script(_ appearance: Appearance, systemDark: Bool, console: ConsolePresentation?, appVersion: String? = nil, insets: AppearanceInsets = .zero) -> String {
    var value: [String: Any] = [
      "v": 1,
      "colorMode": appearance.colorMode.rawValue,
      "systemScheme": systemDark ? "dark" : "light",
      "fontScale": appearance.fontScale.rawValue,
    ]
    if let console {
      value["console"] = ["label": console.label, "monogram": console.monogram, "tone": console.tone, "address": console.address]
    }
    if let appVersion, !appVersion.isEmpty { value["app"] = ["version": String(appVersion.prefix(64))] }
    value["chrome"] = ["scrim": true, "edge": true]
    value["consoles"] = ["roster": true, "seamless": true]
    value["insets"] = ["top": insets.top, "right": insets.right, "bottom": insets.bottom, "left": insets.left]
    let json = (try? JSONSerialization.data(withJSONObject: value)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    let literal = (try? JSONEncoder().encode(json)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"{}\""
    return "(() => { const v = JSON.parse(\(literal)); if (v.console) Object.freeze(v.console); if (v.chrome) Object.freeze(v.chrome); if (v.consoles) Object.freeze(v.consoles); Object.freeze(v); "
      + "Object.defineProperty(window, \"__fleetMobileAppearance\", { value: v, configurable: true, enumerable: false, writable: false }); "
      + "window.dispatchEvent(new CustomEvent(\"fleet-mobile-appearance\", { detail: v })); })();"
  }

  // MARK: - Strict validators

  /// `#rrggbb` 또는 `#rrggbbaa`만 허용.
  public static func hexColor(_ value: Any?) -> String? {
    guard let s = value as? String, (s.count == 7 || s.count == 9), s.hasPrefix("#") else { return nil }
    let hex = s.dropFirst()
    guard hex.unicodeScalars.allSatisfy({
      let v = $0.value
      return (v >= 0x30 && v <= 0x39) || (v >= 0x41 && v <= 0x46) || (v >= 0x61 && v <= 0x66)
    }) else { return nil }
    return s
  }

  /// BCP 47 꼬리표: 1~35자, `[A-Za-z0-9-]`만(앞뒤 `-` 및 `--` 거부).
  public static func isValidLocale(_ value: String) -> Bool {
    guard !value.isEmpty, value.utf8.count <= 35,
          !value.hasPrefix("-"), !value.hasSuffix("-"), !value.contains("--") else { return false }
    return value.utf8.allSatisfy {
      ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x2D
    }
  }

  /// 외부 링크: `http:`/`https:`, 호스트 비어 있지 않음, userInfo 없음, 제어문자 없음.
  public static func parseExternalUrl(_ raw: String) -> URL? {
    guard !raw.isEmpty, !raw.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7F }) else { return nil }
    guard let url = URL(string: raw),
          let scheme = url.scheme?.lowercased(), (scheme == "https" || scheme == "http"),
          let host = url.host, !host.isEmpty,
          url.user == nil else { return nil }
    return url
  }

  private static func jsQuote(_ value: String) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
  }
}

public final class AppearanceStore {
  private let store: KeyValueStore
  public init(store: KeyValueStore) { self.store = store }

  public func load() -> Appearance {
    Appearance(
      colorMode: store.string(forKey: "colorMode").flatMap(ColorMode.init(rawValue:)) ?? .system,
      fontScale: store.string(forKey: "fontScale").flatMap(FontScale.init(rawValue:)) ?? .default)
  }

  public func save(_ appearance: Appearance) {
    store.set(appearance.colorMode.rawValue, forKey: "colorMode")
    store.set(appearance.fontScale.rawValue, forKey: "fontScale")
  }

  /// 규격 4.1절: 마지막으로 화면이 보낸 BCP 47 표시 언어(없으면 nil -> 기기 언어 사용).
  public func loadLocale() -> String? {
    guard let saved = store.string(forKey: "locale"), AppearanceBridge.isValidLocale(saved) else { return nil }
    return saved
  }

  public func saveLocale(_ locale: String) {
    guard AppearanceBridge.isValidLocale(locale) else { return }
    store.set(locale, forKey: "locale")
  }
}
