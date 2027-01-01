import Foundation
import Security
import Testing

@testable import Strandline

/// Uses the simulator's keychain, under a name of its own so that it never touches the app's token.
struct KeychainTests {
  @Test func keepsReplacesAndForgetsAToken() throws {
    let store = KeychainTokenStore(service: "link.strandline.tests")
    store.delete()
    defer { store.delete() }
    #expect(try store.read() == nil)
    #expect(store.save("first"))
    #expect(store.save("second"))
    #expect(try KeychainTokenStore(service: "link.strandline.tests").read() == "second")

    var found: CFTypeRef?
    let query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword, kSecAttrService: "link.strandline.tests", kSecReturnAttributes: true,
    ]
    #expect(SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess)
    let item = try #require(found as? [CFString: Any])
    #expect((item[kSecAttrAccessGroup] as? String)?.hasSuffix("link.strandline.app.shared") == true)
    #expect(item[kSecAttrAccessible] as? String == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)

    store.delete()
    #expect(try store.read() == nil)
  }
}
