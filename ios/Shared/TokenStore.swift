import Foundation
import Security

/// Where the session's token is kept between launches.
protocol TokenStore {
  /// Nil if there is none. Throws if that can't be told, such as before the first unlock.
  func read() throws -> String?
  /// Returns false if the token could not be kept.
  func save(_ token: String) -> Bool
  func delete()
}

/// Keeps the token in the keychain. Items go to the first group in the entitlements of the app or the extension unless told
/// otherwise, and that is the one they share. Naming it here would need the Apple team ID.
struct KeychainTokenStore: TokenStore {
  var service = "link.strandline.session"

  private var item: [CFString: Any] {
    [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: service,
      kSecAttrAccount: "token",
      kSecUseDataProtectionKeychain: true,
    ]
  }

  func read() throws -> String? {
    var found: CFTypeRef?
    let query = item.merging([kSecReturnData: true]) { $1 }
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
    return (found as? Data).flatMap { String(data: $0, encoding: .utf8) }
  }

  func save(_ token: String) -> Bool {
    delete()
    let new = item.merging([
      kSecValueData: Data(token.utf8),
      kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]) { $1 }
    return SecItemAdd(new as CFDictionary, nil) == errSecSuccess
  }

  func delete() {
    SecItemDelete(item as CFDictionary)
  }
}
