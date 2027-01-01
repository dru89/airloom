#if DEBUG
  import Foundation
  import Synchronization

  /// Answers API requests in place of strandline.link. Debug builds only.
  ///
  /// The tests use it. To see a state that needs an account, run the app with `STRANDLINE_STUB` set to
  /// one of the cases of `Scenario`.
  nonisolated final class StubServer: URLProtocol {
    typealias Answer = @Sendable (_ request: URLRequest, _ body: Data) throws -> (status: Int, body: String)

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

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
      do {
        guard let id = request.value(forHTTPHeaderField: Self.header), let answer = Self.answers.withLock({ $0[id] }) else {
          throw URLError(.unsupportedURL)
        }
        let (status, body) = try answer(request, request.httpBodyStream.map(Self.read) ?? Data())
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
      } catch {
        client?.urlProtocol(self, didFailWithError: error)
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
      case signedIn = "signed-in"
      /// Signing in ends with a place in line.
      case waiting
      /// The server no longer knows the app's token.
      case ended
      /// Signed in, with no connection.
      case offline
    }

    @MainActor
    static func sessionFromEnvironment() -> Session? {
      guard let scenario = ProcessInfo.processInfo.environment["STRANDLINE_STUB"].flatMap(Scenario.init) else { return nil }
      let isSignedIn = [.signedIn, .ended, .offline].contains(scenario)
      return Session(
        api: API(configuration: configuration { try respond(to: $0, $1, in: scenario) }), store: StubTokenStore(isSignedIn ? "stub" : nil),
        openBrowser: { _ in
          URL(string: "https://strandline.link/app/signed-in?" + (scenario == .waiting ? "sign-in=waiting&until=2027-01-09" : "code=stub"))!
        })
    }

    private static func respond(to request: URLRequest, _ body: Data, in scenario: Scenario) throws -> (status: Int, body: String) {
      if scenario == .offline { throw URLError(.notConnectedToInternet) }
      let hasAccount = scenario != .ended && request.value(forHTTPHeaderField: "Authorization") != nil
      switch request.url!.path() {
      case "/api/popular":
        return (200, popular(savedByYou: hasAccount))
      case "/api/me":
        return (200, hasAccount ? #"{"account":{"did":"did:plc:stub","handle":"you.example.com","canWrite":true,"avatarUrl":null}}"# : #"{"account":null}"#)
      case "/api/suggestions":
        return (200, #"{"accounts":[{"did":"did:plc:stub","handle":"you.example.com","displayName":"You","avatarUrl":null}]}"#)
      case "/api/app/login":
        if String(decoding: body, as: UTF8.self).contains("nobody") {
          return (400, #"{"error":"unknown_handle","message":"No account found for nobody.example.com"}"#)
        }
        return (200, #"{"url":"https://example.com/"}"#)
      case "/api/app/session":
        return (200, #"{"token":"stub"}"#)
      default:
        return (204, "")
      }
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
