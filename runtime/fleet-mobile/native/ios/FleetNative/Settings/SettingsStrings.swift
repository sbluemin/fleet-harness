import Foundation

struct SettingsStrings: Equatable, Sendable {
  let language: ResolvedSettingsLanguage

  var isKorean: Bool { language == .ko }

  init(language: ResolvedSettingsLanguage) {
    self.language = language
  }

  // MARK: - Navigation & Chrome

  var settingsTitle: String { isKorean ? "설정" : "Settings" }
  var backToSettings: String { isKorean ? "설정으로 돌아가기" : "Back to settings" }
  var back: String { isKorean ? "뒤로" : "Back" }
  var close: String { isKorean ? "닫기" : "Close" }
  var saving: String { isKorean ? "저장 중…" : "Saving…" }
  var retry: String { isKorean ? "다시 시도" : "Retry" }

  // MARK: - Search

  var searchPlaceholder: String { isKorean ? "설정 검색" : "Search settings" }
  var searchAccessibilityLabel: String { isKorean ? "모든 설정 검색" : "Search every setting" }
  var searchClear: String { isKorean ? "지우기" : "Clear" }
  var searchEmpty: String {
    isKorean
      ? "맞는 설정이 없어요. 페어링처럼 기능 이름으로 찾아보세요."
      : "No setting matches that. Try a feature name, for example pairing."
  }

  // MARK: - Console Card

  var consoleSwitcherHint: String { isKorean ? "콘솔 연결 관리 열기" : "Open console manager" }

  func consoleStatusLabel(_ status: SettingsConsoleStatus) -> String {
    switch status {
    case .connected:
      return isKorean ? "연결됨" : "Connected"
    case .reconnecting:
      return isKorean ? "다시 연결 중" : "Reconnecting"
    case .offline:
      return isKorean ? "오프라인" : "Offline"
    case .unpaired:
      return isKorean ? "다시 페어링 필요" : "Re-pair needed"
    case .custom(let label):
      return label
    }
  }

  // MARK: - Device Appearance

  var colorModeTitle: String { isKorean ? "색상 모드" : "Color mode" }
  var colorModeNote: String {
    isKorean
      ? "이 기기에서만 바뀌어요. 데스크톱 Console의 테마는 그대로예요."
      : "Changes only on this device. The desktop Console theme stays the same."
  }

  func colorModeLabel(_ mode: SettingsColorMode) -> String {
    switch mode {
    case .system: return isKorean ? "시스템" : "System"
    case .light: return isKorean ? "라이트" : "Light"
    case .dark: return isKorean ? "다크" : "Dark"
    }
  }

  var colorModeSystemSubtitle: String {
    isKorean ? "기기 설정을 따라가요" : "Follows this device"
  }

  var fontScaleTitle: String { isKorean ? "글자 크기" : "Text size" }

  func fontScaleLabel(_ scale: SettingsFontScale) -> String {
    switch scale {
    case .small: return isKorean ? "작게" : "Small"
    case .default: return isKorean ? "기본" : "Default"
    case .large: return isKorean ? "크게" : "Large"
    }
  }

  // MARK: - Display Server Settings

  var languageTitle: String { isKorean ? "언어" : "Language" }
  var languageAutoTitle: String { isKorean ? "자동" : "Auto" }
  var languageAutoSubtitlePrefix: String {
    isKorean ? "기기 언어를 따라가요" : "Follows this device's language"
  }
  var languageKoreanName: String { "한국어" }
  var languageEnglishName: String { "English" }

  func languageOptionLabel(_ preference: SettingsLanguagePreference) -> String {
    switch preference {
    case .auto: return languageAutoTitle
    case .ko: return languageKoreanName
    case .en: return languageEnglishName
    }
  }

  func languageAutoSubtitle(deviceLocaleIdentifier: String) -> String {
    let resolved = ResolvedSettingsLanguage.resolveDeviceLocale(deviceLocaleIdentifier)
    let resolvedName = resolved == .ko ? languageKoreanName : languageEnglishName
    return "\(languageAutoSubtitlePrefix) · \(resolvedName)"
  }

  /// Displays `"자동(한국어)"` or `"Auto(English)"` when preference is `.auto`.
  func languageRowValue(
    preference: SettingsLanguagePreference,
    deviceLocaleIdentifier: String
  ) -> String {
    switch preference {
    case .auto:
      let resolved = ResolvedSettingsLanguage.resolveDeviceLocale(deviceLocaleIdentifier)
      let resolvedName = resolved == .ko ? languageKoreanName : languageEnglishName
      return "\(languageAutoTitle)(\(resolvedName))"
    case .ko:
      return languageKoreanName
    case .en:
      return languageEnglishName
    }
  }

  var lightMotionTitle: String { isKorean ? "가벼운 모션" : "Light motion" }
  var lightMotionHelp: String {
    isKorean
      ? "작업 중이거나 사람을 부르는 아바타는 부드럽게 움직이고, 나머지 반복 모션은 쉬어서 GPU를 아껴요."
      : "Avatars that are working or calling for you keep moving smoothly, and the other looping motion rests to save GPU."
  }

  // MARK: - Status & Errors

  var loadFailedFallback: String {
    isKorean ? "설정을 불러오지 못했어요." : "Couldn't load settings."
  }
  var saveFailedFallback: String {
    isKorean ? "설정을 저장하지 못했어요." : "Couldn't save setting."
  }
  var readOnlyHint: String {
    isKorean ? "읽기 전용 세션에서는 변경할 수 없어요." : "Cannot change settings in a read-only session."
  }
  var ownerUnavailableHint: String {
    isKorean ? "표시 설정 서버에 연결할 수 없어요." : "Display settings server is unavailable."
  }

  // MARK: - Search Keywords (bilingual, matching mobile-settings-page.tsx)

  static let consoleCardKeywords: [String] = [
    "console", "콘솔", "server", "서버", "switch", "전환",
  ]

  static let colorModeKeywords: [String] = [
    "theme", "dark", "light", "system", "color", "mode",
    "테마", "다크", "라이트", "시스템", "색상", "모드",
  ]

  static let fontScaleKeywords: [String] = [
    "font", "text", "size", "scale", "small", "default", "large",
    "글꼴", "글자", "크기", "배율", "작게", "기본", "크게",
  ]

  static let languageKeywords: [String] = [
    "language", "locale", "korean", "english", "auto",
    "언어", "한국어", "영어", "자동",
  ]

  static let lightMotionKeywords: [String] = [
    "motion", "light", "reduce", "animation", "gpu", "avatar",
    "모션", "동작", "가벼운", "줄이기", "애니메이션", "아바타",
  ]
}
