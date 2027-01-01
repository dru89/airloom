#if DEBUG
  import Foundation
  import Synchronization

  /// Answers API requests in place of strandline.link. Debug builds only.
  ///
  /// The tests use it. To see a state that needs an account, run the app with `STRANDLINE_STUB` set to
  /// one of the cases of `Scenario`. The share extension can't be given that, and a debug build of it
  /// always gets its answers here, so that it can never make a real save. Share a page whose address
  /// ends in `?stub=` and a scenario. Without one it is signed in.
  nonisolated final class StubServer: URLProtocol {
    typealias Answer = @Sendable (_ request: URLRequest, _ body: Data) async throws -> (status: Int, body: String)

    /// Says which stub a request is for, since the system makes the instances of this class.
    private static let header = "X-Stub"
    private static let answers = Mutex<[String: Answer]>([:])

    static func configuration(answer: @escaping Answer) -> URLSessionConfiguration {
      let id = UUID().uuidString
      answers.withLock { $0[id] = answer }
      let configuration = URLSessionConfiguration.ephemeral
      configuration.protocolClasses = [StubServer.self]
      configuration.httpAdditionalHeaders = [header: id]
      return configuration
    }

    private var answering: Task<Void, Never>?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() { answering?.cancel() }

    override func startLoading() {
      let request = request
      let answer = request.value(forHTTPHeaderField: Self.header).flatMap { id in Self.answers.withLock { $0[id] } }
      let body = request.httpBodyStream.map(Self.read) ?? Data()
      // The system calls this class from its own thread, but only reads what it is given here.
      nonisolated(unsafe) let stub = self
      answering = Task {
        do {
          guard let answer else { throw URLError(.unsupportedURL) }
          let (status, text) = try await answer(request, body)
          guard !Task.isCancelled else { return }
          let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
          stub.client?.urlProtocol(stub, didReceive: response, cacheStoragePolicy: .notAllowed)
          stub.client?.urlProtocol(stub, didLoad: Data(text.utf8))
          stub.client?.urlProtocolDidFinishLoading(stub)
        } catch {
          guard !Task.isCancelled else { return }
          stub.client?.urlProtocol(stub, didFailWithError: error)
        }
      }
    }

    private static func read(_ stream: InputStream) -> Data {
      stream.open()
      defer { stream.close() }
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 4096)
      while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 {
        data.append(contentsOf: buffer[..<count])
      }
      return data
    }
  }

  final class StubTokenStore: TokenStore {
    var token: String?
    init(_ token: String? = nil) { self.token = token }
    func read() -> String? { token }
    func save(_ token: String) -> Bool {
      self.token = token
      return true
    }
    func delete() { token = nil }
  }

  nonisolated extension StubServer {
    enum Scenario: String {
      /// Nobody is signed in. Signing in works.
      case signedOut = "signed-out"
      /// Signed in, with two pages of saves. Edits work, unless the note says "fail", and removals
      /// unless the save has the tag "fail".
      case signedIn = "signed-in"
      /// Signed in, with nothing saved.
      case empty
      /// Signed in to an account that Strandline can't change.
      case readOnly = "read-only"
      /// Signing in ends with a place in line.
      case waiting
      /// The server no longer knows the app's token.
      case ended
      /// Signed in, with no connection.
      case offline
      /// Signed in, with answers that take eight seconds.
      case slow
      /// Signed in, with an account whose first answer about its saves never comes.
      case flaky
    }

    @MainActor
    static func sessionFromEnvironment() -> Session? {
      guard let scenario = ProcessInfo.processInfo.environment["STRANDLINE_STUB"].flatMap(Scenario.init) else { return nil }
      return session(in: scenario)
    }

    /// For the share extension.
    @MainActor
    static func session(toSave link: SharedLink) -> Session {
      let asked = URLComponents(string: link.url)?.queryItems?.first { $0.name == "stub" }?.value
      return session(in: asked.flatMap(Scenario.init) ?? .signedIn)
    }

    @MainActor
    private static func session(in scenario: Scenario) -> Session {
      let isSignedIn = ![.signedOut, .waiting].contains(scenario)
      let saves = StubSaves(isEmpty: scenario == .empty)
      return Session(
        api: API(configuration: configuration { try await respond(to: $0, $1, in: scenario, saves) }), store: StubTokenStore(isSignedIn ? "stub" : nil),
        openBrowser: { _ in
          URL(string: "https://strandline.link/app/signed-in?" + (scenario == .waiting ? "sign-in=waiting&until=2027-01-09" : "code=stub"))!
        })
    }

    private static func respond(to request: URLRequest, _ body: Data, in scenario: Scenario, _ saves: StubSaves) async throws -> (status: Int, body: String) {
      if scenario == .offline { throw URLError(.notConnectedToInternet) }
      if scenario == .slow { try await Task.sleep(for: .seconds(8)) }
      if scenario == .flaky, request.url!.path() == "/api/saves", saves.isFirstRequest() { throw URLError(.timedOut) }
      let hasAccount = scenario != .ended && request.value(forHTTPHeaderField: "Authorization") != nil
      switch request.url!.path() {
      case "/api/popular":
        return (200, popular(savedByYou: hasAccount))
      case "/api/me":
        return (200, hasAccount ? #"{"account":{"did":"did:plc:stub","handle":"you.example.com","canWrite":\#(scenario != .readOnly),"avatarUrl":null}}"# : #"{"account":null}"#)
      case "/api/suggestions":
        try await Task.sleep(for: .milliseconds(250))  // about as long as the live site takes
        return (200, suggestions(for: request))
      case "/api/app/login":
        if String(decoding: body, as: UTF8.self).contains("nobody") {
          return (400, #"{"error":"unknown_handle","message":"No account found for nobody.example.com"}"#)
        }
        return (200, #"{"url":"https://example.com/"}"#)
      case "/api/app/session":
        return (200, #"{"token":"stub"}"#)
      case let path where path.hasPrefix("/api/saves") || path == "/api/tags":
        return hasAccount ? try saves.respond(to: request, body) : (401, #"{"error":"signed_out","message":"Sign in first"}"#)
      default:
        return (204, "")
      }
    }

    private static func suggestions(for request: URLRequest) -> String {
      let typed = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value ?? ""
      let accounts = ["You", "Marina", "Mark", "Marlow", "Martha", "Mary"]
        .map { (name: $0, handle: "\($0.lowercased()).example.com") }
        .filter { $0.handle.hasPrefix(typed.lowercased()) }
        .prefix(4)
        .map { #"{"did":"did:plc:\#($0.name)","handle":"\#($0.handle)","displayName":"\#($0.name)","avatarUrl":null}"# }
      return #"{"accounts":[\#(accounts.joined(separator: ","))]}"#
    }

    private static func popular(savedByYou: Bool) -> String {
      """
      {"windowDays":7,"titlesPending":false,"links":[
        {"url":"https://example.com/tides","pageTitle":"How tides leave lines on a beach","savedByYou":\(savedByYou),"savers":[{"did":"a"},{"did":"b"},{"did":"c"}]},
        {"url":"https://example.org/birds","pageTitle":"Birds that feed along the strandline","savedByYou":false,"savers":[{"did":"a"},{"did":"b"}]}
      ]}
      """
    }
  }
#endif
