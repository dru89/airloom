import Foundation
import Synchronization
import Testing

@testable import Strandline

/// Answers for the tests of the list and of suggestions. Answers can be held back, to arrive in another order.
nonisolated final class SavesServer: Sendable {
  struct Seen {
    let method: String
    let path: String
    let query: [String: String]
    let token: String?
    let body: String
  }

  typealias Answer = @Sendable (Seen) throws -> (status: Int, body: String)

  private let seen = Mutex<[Seen]>([])
  private let held = Mutex<[String]>([])
  private let answer: Mutex<Answer>

  init(answer: @escaping Answer) {
    self.answer = Mutex(answer)
  }

  var requests: [Seen] { seen.withLock { $0 } }
  /// The searches for saves, without those that open an editor.
  var lists: [Seen] { requests.filter { $0.path == "/api/saves" && $0.query["url"] == nil } }

  func answer(with answer: @escaping Answer) { self.answer.withLock { $0 = answer } }

  /// Keeps back answers to addresses that contain `part`, until `release`.
  func hold(_ part: String) { held.withLock { $0.append(part) } }
  func release(_ part: String) { held.withLock { $0.removeAll { $0 == part } } }

  @MainActor
  func session(token: String? = "token") -> Session { session(keeping: StubTokenStore(token)) }

  @MainActor
  func session(keeping store: StubTokenStore) -> Session {
    let configuration = StubServer.configuration { [self] request, body in
      let url = request.url!
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
      let asked = Seen(
        method: request.httpMethod!, path: url.path(), query: Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { $1 }),
        token: request.value(forHTTPHeaderField: "Authorization"), body: String(decoding: body, as: UTF8.self))
      seen.withLock { $0.append(asked) }
      // Worked out now, as a server would, even if it arrives later.
      let result = Result { try answer.withLock { $0 }(asked) }
      let name = "\(asked.method) \(url.absoluteString)"
      while held.withLock({ $0.contains { name.contains($0) } }) { try await Task.sleep(for: .milliseconds(2)) }
      return try result.get()
    }
    return Session(api: API(configuration: configuration), store: store) { _ in
      URL(string: "https://strandline.link/app/signed-in?code=code")!
    }
  }

  // MARK: Answers

  static func me(_ name: String = "a", canWrite: Bool = true) -> (Int, String) {
    (200, #"{"account":{"did":"did:plc:\#(name)","handle":"\#(name).example.com","canWrite":\#(canWrite),"avatarUrl":null}}"#)
  }

  static func save(
    _ rkey: String, source: String = "community", url: String? = nil, tags: [String] = [], title: String? = nil, note: String? = nil,
    description: String? = nil
  ) -> String {
    func text(_ value: String?) -> String { value.map { "\"\($0)\"" } ?? "null" }
    return """
      {"rkey":"\(rkey)","source":"\(source)","url":"\(url ?? "https://example.com/\(rkey)")","tags":[\(tags.map { "\"\($0)\"" }.joined(separator: ","))],
      "savedAt":"2026-12-30T10:00:00.000Z","saverTitle":\(text(title)),"saverDescription":\(text(description)),"saverNote":\(text(note)),"pageTitle":null}
      """
  }

  static func list(_ saves: [String], cursor: String? = nil, pending: Bool = false) -> (Int, String) {
    (200, #"{"saves":[\#(saves.joined(separator: ","))],"cursor":\#(cursor.map { "\"\($0)\"" } ?? "null"),"titlesPending":\#(pending)}"#)
  }

  static func tags(_ counts: KeyValuePairs<String, Int> = [:]) -> (Int, String) {
    (200, #"{"tags":[\#(counts.map { #"{"name":"\#($0.key)","count":\#($0.value)}"# }.joined(separator: ","))]}"#)
  }

  static func problem(_ status: Int, _ code: String, _ message: String) -> (Int, String) {
    (status, #"{"error":"\#(code)","message":"\#(message)"}"#)
  }
}

func until(_ isTrue: () -> Bool, _ location: SourceLocation = #_sourceLocation) async {
  for _ in 0..<1000 {
    if isTrue() { return }
    try? await Task.sleep(for: .milliseconds(5))
  }
  Issue.record("Waited too long", sourceLocation: location)
}
