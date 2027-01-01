import Foundation
import Testing

@testable import Strandline

struct SessionTests {
  private let me = #"{"account":{"did":"did:plc:a","handle":"a.example.com","canWrite":true,"avatarUrl":null}}"#
  private let nobody = #"{"account":null}"#

  private func session(
    token: String? = nil, returning address: String = "https://strandline.link/app/signed-in?code=the-code",
    answer: @escaping StubServer.Answer
  ) -> (Session, StubTokenStore) {
    let store = StubTokenStore(token)
    let session = Session(api: API(configuration: StubServer.configuration(answer: answer)), store: store) { _ in URL(string: address)! }
    return (session, store)
  }

  // MARK: Signing in

  @Test func signsIn() async throws {
    let seen = Seen()
    let (session, store) = session { [me] request, body in
      seen.add(request, body)
      switch request.url!.path() {
      case "/api/app/login": return (200, #"{"url":"https://server.example/authorize"}"#)
      case "/api/app/session": return (200, #"{"token":"new-token"}"#)
      default: return (200, me)
      }
    }
    try await session.signIn(as: "a.example.com")

    #expect(store.token == "new-token")
    #expect(session.account?.handle == "a.example.com")
    #expect(seen.requests.map { $0.url!.path() } == ["/api/app/login", "/api/app/session", "/api/me"])
    #expect(seen.requests.map { $0.value(forHTTPHeaderField: "Authorization") } == [nil, nil, "Bearer new-token"])
    #expect(seen.requests.allSatisfy { $0.value(forHTTPHeaderField: "Cookie") == nil })
    let started = try seen.fields(of: 0)
    let collected = try seen.fields(of: 1)
    #expect(started["account"] == "a.example.com")
    #expect(collected["code"] == "the-code")
    #expect(SignInSecret(text: try #require(collected["secret"])).challenge == started["challenge"])
  }

  @Test(arguments: [
    ("sign-in=failed", SignInProblem.failed),
    ("sign-in=waiting&until=2027-01-09", .waiting(until: "2027-01-09")),
  ])
  func saysWhyASignInDidNotWork(query: String, problem: SignInProblem) async {
    let (session, store) = session(returning: "https://strandline.link/app/signed-in?\(query)") { _, _ in (200, #"{"url":"https://server.example"}"#) }
    await #expect(throws: problem) { try await session.signIn(as: "a.example.com") }
    #expect(!session.isSignedIn && store.token == nil)
  }

  @Test func cancellingIsNotAProblemToShow() async {
    let (session, _) = session(returning: "https://strandline.link/app/signed-in?sign-in=cancelled") { _, _ in (200, #"{"url":"https://server.example"}"#) }
    await #expect(throws: CancellationError.self) { try await session.signIn(as: "a.example.com") }
  }

  @Test(arguments: [(400, "unknown_handle"), (429, "too_many_requests"), (502, "upstream_failed")])
  func passesOnWhatTheServerSays(status: Int, code: String) async throws {
    let (session, _) = session { _, _ in (status, #"{"error":"\#(code)","message":"What to do about it"}"#) }
    let error = await #expect(throws: APIError.self) { try await session.signIn(as: "a.example.com") }
    #expect(error?.code == code)
    #expect(error?.localizedDescription == "What to do about it")
  }

  @Test func anOldCodeSignsNobodyIn() async {
    let (session, store) = session { request, _ in
      request.url!.path() == "/api/app/login"
        ? (200, #"{"url":"https://server.example"}"#) : (400, #"{"error":"sign_in_expired","message":"Sign in again."}"#)
    }
    let error = await #expect(throws: APIError.self) { try await session.signIn(as: "a.example.com") }
    #expect(error?.code == "sign_in_expired")
    #expect(!session.isSignedIn && store.token == nil)
  }

  @Test func saysWhenThereIsNoConnection() async {
    let (session, _) = session { _, _ in throw URLError(.notConnectedToInternet) }
    let error = await #expect(throws: APIError.self) { try await session.signIn(as: "a.example.com") }
    #expect(error?.localizedDescription.contains("connection") == true)
  }

  // MARK: What ends a session

  @Test func aSignedOutAnswerForgetsTheToken() async {
    let (session, store) = session(token: "old") { _, _ in (401, #"{"error":"signed_out","message":"Sign in again."}"#) }
    await #expect(throws: APIError.self) { try await session.send("GET", "/api/saves") }
    #expect(!session.isSignedIn && session.hasEnded && store.token == nil)
  }

  @Test func anAnswerWithNoAccountForgetsTheToken() async {
    let (session, store) = session(token: "old") { [nobody] _, _ in (200, nobody) }
    await session.refresh()
    #expect(!session.isSignedIn && session.hasEnded && store.token == nil)
  }

  @Test func noConnectionKeepsTheToken() async {
    let (session, store) = session(token: "kept") { _, _ in throw URLError(.notConnectedToInternet) }
    await session.refresh()
    #expect(session.isSignedIn && !session.hasEnded && store.token == "kept")
  }

  @Test(arguments: [
    (429, #"{"error":"too_many_requests","message":"Wait"}"#),
    (500, #"{"error":"internal","message":"Oops"}"#),
    (502, "<html>Bad gateway</html>"),
    (401, "<html>Some other server</html>"),
    (200, "<html>A café’s sign-in page</html>"),
  ])
  func otherProblemsKeepTheToken(status: Int, body: String) async {
    let (session, store) = session(token: "kept") { _, _ in (status, body) }
    await session.refresh()
    #expect(session.isSignedIn && !session.hasEnded && store.token == "kept")
  }

  @Test func signingOutTellsTheServer() async {
    let seen = Seen()
    let (session, store) = session(token: "old") { request, body in
      seen.add(request, body)
      return (204, "")
    }
    await session.signOut()
    #expect(!session.isSignedIn && !session.hasEnded && store.token == nil)
    #expect(seen.requests.first?.httpMethod == "POST")
    #expect(seen.requests.first?.url?.path() == "/api/logout")
    #expect(seen.requests.first?.value(forHTTPHeaderField: "Authorization") == "Bearer old")
  }

  @Test func signingOutWorksWithNoConnection() async {
    let (session, store) = session(token: "old") { _, _ in throw URLError(.notConnectedToInternet) }
    await session.signOut()
    #expect(!session.isSignedIn && store.token == nil)
  }

  // MARK: Sharing the token

  @Test func anEndedSignInLeavesANewerToken() async {
    let (session, store) = session(token: "old") { _, _ in (401, #"{"error":"signed_out","message":"Sign in again."}"#) }
    store.token = "newer"  // signed in again in the app, with the extension open
    await #expect(throws: APIError.self) { try await session.send("GET", "/api/saves") }
    #expect(session.hasEnded && store.token == "newer")
    session.reread()
    #expect(session.isSignedIn && !session.hasEnded)
  }

  @Test func noticesATokenThatIsGone() async {
    let (session, store) = session(token: "old") { [me] _, _ in (200, me) }
    await session.refresh()
    var changes: [Session.Change] = []
    session.onChange { changes.append($0) }
    session.reread()
    #expect(changes.isEmpty && session.account != nil)
    store.token = nil
    session.reread()
    #expect(changes == [.ended] && session.hasEnded && !session.isSignedIn && session.account == nil)
  }

  @Test func noticesAnotherToken() async {
    let seen = Seen()
    let (session, store) = session(token: "old") { [me] request, body in
      seen.add(request, body)
      return (200, me)
    }
    await session.refresh()
    var changes: [Session.Change] = []
    session.onChange { changes.append($0) }
    store.token = "new"
    session.reread()
    #expect(changes == [.signedIn] && session.account == nil)
    await session.refresh()
    #expect(seen.requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer new")
  }

  @Test func anUnreadableKeychainEndsNothing() async {
    struct Locked: TokenStore {
      let isLocked = Flag()
      func read() throws -> String? { if isLocked.isOn { throw CocoaError(.fileReadNoPermission) } else { "token" } }
      func save(_ token: String) -> Bool { false }
      func delete() {}
    }
    let store = Locked()
    let session = Session(store: store)
    store.isLocked.isOn = true
    session.reread()
    #expect(session.isSignedIn && !session.hasEnded)
  }

  // MARK: Requests

  @Test func queriesKeepTheirCharacters() async throws {
    let seen = Seen()
    let (session, _) = session { request, body in
      seen.add(request, body)
      return (200, #"{"accounts":[]}"#)
    }
    let _: SuggestionsResponse = try await session.get("/api/suggestions", query: ["q": "a+b &c"])
    #expect(seen.requests.first?.url?.absoluteString == "https://strandline.link/api/suggestions?q=a%2Bb%20%26c")
  }
}

private final class Flag { var isOn = false }

/// The requests a stub was sent.
nonisolated private final class Seen: @unchecked Sendable {
  private(set) var requests: [URLRequest] = []
  private var bodies: [Data] = []

  func add(_ request: URLRequest, _ body: Data) {
    requests.append(request)
    bodies.append(body)
  }

  func fields(of index: Int) throws -> [String: String] {
    try JSONDecoder().decode([String: String].self, from: bodies[index])
  }
}
