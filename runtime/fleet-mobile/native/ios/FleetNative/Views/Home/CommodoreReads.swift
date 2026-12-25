import Foundation

/// Which Commodores answered since the person last had their conversation open. Kept on this device, per login,
/// the same way `CommodoreSessionReads` keeps objectives: whatever is met for the first time counts as read.
@MainActor
struct CommodoreReads {
  private let defaults: UserDefaults
  private let key: String

  init(scope: MobileHomeScopeKey, defaults: UserDefaults = .standard) {
    self.defaults = defaults
    key = "commodore.read.v1.\(scope.activeConsoleId).\(scope.accountKey)"
  }

  func unreadIDs(_ commodores: [CommodoreSummary], viewing: String? = nil) -> Set<String> {
    var marks = defaults.dictionary(forKey: key) as? [String: Double] ?? [:]
    let before = marks
    var unread = Set<String>()
    for item in commodores {
      let latest = item.lastResponse?.at ?? 0
      if let previous = marks[item.id], latest > previous, item.id != viewing {
        unread.insert(item.id)
      } else {
        // Server time only. A cleared conversation does not move the mark back.
        marks[item.id] = max(latest, marks[item.id] ?? 0)
      }
    }
    if marks != before { defaults.set(marks, forKey: key) }
    return unread
  }
}
