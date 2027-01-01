import Foundation
import Security

/// Where the session's token is kept between launches.
protocol TokenStore {
  func read() -> String?
  /// Returns false if the token could not be kept.
  func save(_ token: String) -> Bool
  func delete()
}

/// Keeps the token in the keychain. Items go to the first group in the app's entitlements unless told
/// otherwise, which is the one shared with the share extension.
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

  func read() -> String? {
    var found: CFTypeRef?
    let query = item.merging([kSecReturnData: true]) { $1 }
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return String(data: data, encoding: .utf8)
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
