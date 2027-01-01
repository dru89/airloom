import Foundation
import Observation

/// Who is signed in. Requests go through here, so that they carry the token, and so that an answer
/// saying the sign-in has ended is noticed wherever it arrives.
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

  var isSignedIn: Bool { token != nil }

  private var token: String?
  private let api: API
  private let store: any TokenStore
  private let openBrowser: OpenBrowser
  @ObservationIgnored private var watchers: [(Change) -> Void] = []

  init(
    api: API = API(), store: any TokenStore = KeychainTokenStore(), openBrowser: @escaping OpenBrowser = SignInBrowser().open
  ) {
    self.api = api
    self.store = store
    self.openBrowser = openBrowser
    token = store.read()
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

  /// Throws `CancellationError` if the person changed their mind, and otherwise an error to show them.
  func signIn(as name: String) async throws {
    let secret = SignInSecret()
    let started: SignInResponse = try API.decode(
      await api.send("POST", "/api/app/login", body: AppSignInRequest(account: name, challenge: secret.challenge)))
    try Task.checkCancellation()

    switch SignInResult(returnedTo: try await openBrowser(started.url)) {
    case .cancelled: throw CancellationError()
    case .failed: throw SignInProblem.failed
    case .waiting(let until): throw SignInProblem.waiting(until: until)
    case .code(let code):
      let collected: AppSessionResponse = try API.decode(
        await api.send("POST", "/api/app/session", body: AppSessionRequest(code: code, secret: secret.text)))
      guard store.save(collected.token) else {
        _ = try? await api.send("POST", "/api/logout", token: collected.token)
        throw SignInProblem.notKept
      }
      account = nil
      hasEnded = false
      token = collected.token
      tell(.signedIn)
      await refresh()
    }
  }

  /// Forgets the token first, so that it is gone even if the server can't be told.
  func signOut() async {
    guard let old = token else { return }
    forget()
    tell(.signedOut)
    _ = try? await api.send("POST", "/api/logout", token: old)
  }

  /// An answer can arrive after someone has signed out, or in again. Then it is about an older token.
  private func endSession(of sent: String?) {
    guard let sent, sent == token else { return }
    forget()
    hasEnded = true
    tell(.ended)
  }

  private func tell(_ change: Change) {
    for act in watchers { act(change) }
  }

  private func forget() {
    store.delete()
    token = nil
    account = nil
    hasEnded = false
  }

  private struct AppSignInRequest: Encodable {
    let account: String
    let challenge: String
  }

  private struct SignInResponse: Decodable {
    let url: URL
  }

  private struct AppSessionRequest: Encodable {
    let code: String
    let secret: String
  }

  private struct AppSessionResponse: Decodable {
    let token: String
  }
}
