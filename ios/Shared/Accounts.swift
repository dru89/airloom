import Foundation

// The parts of the types in `shared/api.ts` that this app shows.

struct Account: Decodable, Equatable {
  let did: String
  /// Nil when the handle could not be verified.
  let handle: String?
  /// False when Strandline can only look at this account's saves, and not change them.
  let canWrite: Bool
  let avatarUrl: String?

  var name: String { handle.map { "@\($0)" } ?? "\(did.prefix(16))…" }
}

struct Me: Decodable {
  /// Nil when nobody is signed in.
  let account: Account?
}

/// An account someone may be typing the handle of.
struct AccountSuggestion: Decodable, Identifiable {
  let did: String
  let handle: String
  let displayName: String?
  let avatarUrl: String?

  var id: String { did }
}

struct SuggestionsResponse: Decodable {
  let accounts: [AccountSuggestion]
}
