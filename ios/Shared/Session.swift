import Foundation
import Observation

/// Who is signed in. Requests go through here, so that they carry the token, and so that an answer
/// saying the sign-in has ended is noticed wherever it arrives.
///
/// The app and its share extension each have one, and share the stored token. Only the app signs in
/// and out. Either can be told that the sign-in has ended.
@Observable
final class Session {
  typealias OpenBrowser = (URL) async throws -> URL

  enum Change {
    case signedIn
    case signedOut
    /// The server ended the sign-in.
    case ended
  }

  /// The signed-in account, or nil until the server has said who it is.
  private(set) var account: Account?
  /// True when the server ended the sign-in, rather than the person.
  private(set) var hasEnded = false

  /// Goes up each time someone signs in or out, for a view to start again from.
  private(set) var visit = 0

  var isSignedIn: Bool { token != nil }

  private var token: String?
  let api: API
  let openBrowser: OpenBrowser
  private let store: any TokenStore
  @ObservationIgnored private var watchers: [(Change) -> Void] = []

  /// Without a browser to open, nobody can sign in here.
  init(
    api: API = API(), store: any TokenStore = KeychainTokenStore(), openBrowser: @escaping OpenBrowser = { _ in throw CancellationError() }
  ) {
    self.api = api
    self.store = store
    self.openBrowser = openBrowser
    token = (try? store.read()) ?? nil
  }

  /// Notices a token that was forgotten or replaced while this was in the background. Call it on
  /// coming back to the front.
  func reread() {
    let stored: String?
    do { stored = try store.read() } catch { return }  // that says nothing about the token
    guard stored != token else { return }
    token = stored
    account = nil
    // Only the server ending a sign-in makes the extension forget it.
    hasEnded = stored == nil
    tell(stored == nil ? .ended : .signedIn)
  }

  /// Runs `act` as soon as someone signs in or out, so that nothing of one account's is left for the
  /// next. A view that isn't showing would notice too late.
  func onChange(_ act: @escaping (Change) -> Void) {
    watchers.append(act)
  }

  /// Calls the API as the signed-in account, or as nobody.
  @discardableResult
  func send(_ method: String, _ path: String, query: [String: String] = [:], body: (any Encodable)? = nil) async throws -> Data {
    let sent = token
    do {
      return try await api.send(method, path, query: query, body: body, token: sent)
    } catch let error as APIError where error.code == "signed_out" {
      endSession(of: sent)
      throw error
    }
  }

  func get<Answer: Decodable>(_ path: String, query: [String: String] = [:]) async throws -> Answer {
    try API.decode(await send("GET", path, query: query))
  }

  /// Asks the server who is signed in. Without an answer, nothing changes.
  func refresh() async {
    guard let asked = token, let me: Me = try? await get("/api/me") else { return }
    if me.account == nil {
      endSession(of: asked)
    } else if token == asked {
      account = me.account
    }
  }

  /// Keeps the token of someone who has just signed in. Returns false if it couldn't be stored.
  func start(with new: String) -> Bool {
    guard store.save(new) else { return false }
    token = new
    account = nil
    hasEnded = false
    tell(.signedIn)
    return true
  }

  /// Forgets the token first, so that it is gone even if the server can't be told.
  func signOut() async {
    guard let old = token else { return }
    store.delete()
    forget()
    tell(.signedOut)
    _ = try? await api.send("POST", "/api/logout", token: old)
  }

  /// An answer can arrive after someone has signed out, or in again. Then it is about an older token.
  private func endSession(of sent: String?) {
    guard let sent, sent == token else { return }
    // Someone may have signed in again in the app while the extension was open.
    if (try? store.read()) == sent { store.delete() }
    forget()
    hasEnded = true
    tell(.ended)
  }

  private func tell(_ change: Change) {
    visit += 1
    for act in watchers { act(change) }
  }

  private func forget() {
    token = nil
    account = nil
    hasEnded = false
  }
}
