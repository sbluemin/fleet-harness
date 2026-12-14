import Foundation
import Security

enum ConsoleStoreError: Error { case persistenceFailed }

/// Commit selection and pairings together: a crash must not restore a console we just closed.
struct ConsoleSnapshot: Codable, Equatable, Sendable {
  var records: [StoredConsoleRecord] = []
  var lastActiveId: String?
}

protocol ConsoleCredentialStore: Sendable {
  func load() throws -> ConsoleSnapshot
  func save(_ snapshot: ConsoleSnapshot) throws
}

struct KeychainConsoleStore: ConsoleCredentialStore {
  let service: String

  init(service: String = "com.dotobokuri.fleet.mobile.native.consoles") { self.service = service }

  private var query: [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
     kSecAttrAccount as String: "paired-consoles-v1", kSecAttrSynchronizable as String: false]
  }

  func load() throws -> ConsoleSnapshot {
    var options = query
    options[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(options as CFDictionary, &result)
    if status == errSecItemNotFound { return ConsoleSnapshot() }
    guard status == errSecSuccess, let data = result as? Data else { throw ConsoleStoreError.persistenceFailed }
    let snapshot = try JSONDecoder().decode(ConsoleSnapshot.self, from: data)
    guard Set(snapshot.records.map(\.id)).count == snapshot.records.count,
          snapshot.records.allSatisfy({ record in
            (1...65535).contains(record.port) && record.origin == "https://\(record.endpoint.authority)"
              && !record.hostname.contains(where: { $0.isWhitespace || $0.isNewline })
              && record.fingerprint.count == 64 && record.fingerprint.allSatisfy(\.isHexDigit)
              && !record.id.isEmpty && !record.accountKey.isEmpty
          }) else { throw ConsoleStoreError.persistenceFailed }
    return snapshot
  }

  func save(_ snapshot: ConsoleSnapshot) throws {
    if snapshot.records.isEmpty {
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { throw ConsoleStoreError.persistenceFailed }
      return
    }
    let attributes: [String: Any] = [
      kSecValueData as String: try JSONEncoder().encode(snapshot),
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      let item = query.merging(attributes) { _, new in new }
      status = SecItemAdd(item as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw ConsoleStoreError.persistenceFailed }
  }
}
