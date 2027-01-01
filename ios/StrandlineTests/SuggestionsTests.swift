import Foundation
import Testing

@testable import Strandline

struct SuggestionsTests {
  private static let quick = Suggestions.Pauses(asking: .milliseconds(20), saying: .milliseconds(20))

  /// What VoiceOver was given to say.
  private final class Said {
    var words: [String] = []
  }

  private func until(_ isTrue: () -> Bool, _ location: SourceLocation = #_sourceLocation) async {
    for _ in 0..<1000 {
      if isTrue() { return }
      try? await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("Waited too long", sourceLocation: location)
  }

  /// Long enough for an answer that must not be used to have arrived.
  private func settle() async { try? await Task.sleep(for: .milliseconds(150)) }

  /// Suggests one account, named after what was typed.
  private func server() -> SavesServer {
    SavesServer { Self.accounts([$0.query["q"]! + ".example.com"]) }
  }

  private nonisolated static func accounts(_ handles: [String]) -> (Int, String) {
    (200, #"{"accounts":[\#(handles.map { #"{"did":"did:plc:\#($0)","handle":"\#($0)","displayName":null,"avatarUrl":null}"# }.joined(separator: ","))]}"#)
  }

  private func asked(_ server: SavesServer) -> [String?] { server.requests.map { $0.query["q"] } }
  private func shown(_ suggestions: Suggestions) -> [String] { suggestions.shown.map(\.handle) }

  // MARK: Asking

  @Test func showsAnswersBeforeTypingStops() async {
    let server = server()
    let suggestions = Suggestions(session: server.session(), pauses: .init(asking: .milliseconds(60)))
    // Types for as long as it takes, with keys much closer together than requests.
    var keys = 0
    while keys < 1000, server.requests.count < 3 || suggestions.shown.isEmpty {
      keys += 1
      suggestions.type(String(repeating: "a", count: keys))
      try? await Task.sleep(for: .milliseconds(5))
    }
    #expect(server.requests.count >= 3 && !suggestions.shown.isEmpty)
    #expect(asked(server).first == "a")
  }

  @Test func asksAtOnceAndThenOnlyWhenDue() async {
    let server = server()
    let suggestions = Suggestions(session: server.session(), pauses: .init(asking: .seconds(60)))
    for text in ["a", "al", "ali"] { suggestions.type(text) }
    await until { shown(suggestions) == ["a.example.com"] }
    #expect(asked(server) == ["a"])
    suggestions.dismiss()
  }

  @Test func alwaysAsksForTheFinalText() async {
    let server = server()
    let suggestions = Suggestions(session: server.session(), pauses: Self.quick)
    for text in ["a", "al", "ali"] { suggestions.type(text) }
    await until { shown(suggestions) == ["ali.example.com"] }
    #expect(asked(server) == ["a", "ali"])
  }

  @Test func spacesAndAnAtSignAreNotPartOfTheHandle() async {
    let server = server()
    let suggestions = Suggestions(session: server.session(), pauses: Self.quick)
    for text in ["@", "@a", "@a "] { suggestions.type(text) }
    await until { shown(suggestions) == ["a.example.com"] }
    await settle()
    #expect(asked(server) == ["a"])
  }

  // MARK: Answers

  @Test func anOldAnswerArrivingLastIsIgnored() async {
    let server = server()
    server.hold("q=a")
    let suggestions = Suggestions(session: server.session(), pauses: Self.quick)
    suggestions.type("a")
    suggestions.type("b")
    await until { shown(suggestions) == ["b.example.com"] }
    server.release("q=a")
    await settle()
    #expect(shown(suggestions) == ["b.example.com"])
  }

  @Test func anOldAnswerShowsUntilANewerOneArrives() async {
    let server = server()
    server.hold("q=b")
    let suggestions = Suggestions(session: server.session(), pauses: Self.quick)
    suggestions.type("a")
    suggestions.type("b")
    await until { server.requests.count == 2 && !suggestions.shown.isEmpty }
    #expect(shown(suggestions) == ["a.example.com"])
    server.release("q=b")
    await until { shown(suggestions) == ["b.example.com"] }
  }

  @Test func aFailureHasNoAccounts() async {
    let server = server()
    let suggestions = Suggestions(session: server.session(), pauses: Self.quick)
    suggestions.type("a")
    await until { !suggestions.shown.isEmpty }
    server.answer { _ in throw URLError(.notConnectedToInternet) }
    suggestions.type("al")
    await until { suggestions.shown.isEmpty }
  }

  @Test func aHandleTypedInFullHidesTheList() async {
    let server = SavesServer { _ in Self.accounts(["al.example.com", "al.example.com.au"]) }
    let suggestions = Suggestions(session: server.session(), pauses: Self.quick)
    suggestions.type("al.example.co")
    await until { suggestions.shown.count == 2 }
    suggestions.type("@Al.example.com")
    #expect(suggestions.shown.isEmpty)
    suggestions.type("al.example.com.")
    #expect(suggestions.shown.count == 2)
  }

  // MARK: Taking the list away

  enum Ending: CaseIterable {
    case clearing, choosing
    /// Starting a sign-in, or closing the form.
    case dismissing
  }

  @Test(arguments: Ending.allCases)
  func lateAnswersDoNotBringTheListBack(ending: Ending) async {
    let server = server()
    let suggestions = Suggestions(session: server.session(), pauses: Self.quick)
    func end() {
      switch ending {
      case .clearing: suggestions.type("")
      case .choosing: suggestions.choose(AccountSuggestion(did: "did:plc:a", handle: "ann.example.com", displayName: nil, avatarUrl: nil))
      case .dismissing: suggestions.dismiss()
      }
    }

    // One request is on its way, and another is waiting until it is due.
    server.hold("GET")
    suggestions.type("a")
    suggestions.type("al")
    end()
    await until { server.requests.count == 1 }
    server.release("GET")
    await settle()
    #expect(suggestions.shown.isEmpty)
    #expect(asked(server) == ["a"])
    #expect(suggestions.text == [.clearing: "", .choosing: "ann.example.com", .dismissing: "al"][ending])

    suggestions.type("b")
    await until { shown(suggestions) == ["b.example.com"] }
    end()
    #expect(suggestions.shown.isEmpty)
  }

  // MARK: VoiceOver

  @Test func saysHowManyOnceTypingHasSettled() async {
    let server = server()
    let said = Said()
    let suggestions = Suggestions(session: server.session(), pauses: .init(asking: .milliseconds(1), saying: .milliseconds(500))) {
      said.words.append($0)
    }
    for text in ["a", "al", "ali"] {
      suggestions.type(text)
      await until { shown(suggestions) == ["\(text).example.com"] }
    }
    await until { !said.words.isEmpty }
    await settle()
    #expect(said.words == ["1 suggested"])
  }

  @Test func saysNothingOnceTheListIsGone() async {
    let server = server()
    let said = Said()
    let suggestions = Suggestions(session: server.session(), pauses: .init(asking: .milliseconds(1), saying: .milliseconds(50))) {
      said.words.append($0)
    }
    suggestions.type("a")
    await until { !suggestions.shown.isEmpty }
    suggestions.dismiss()
    await settle()
    #expect(said.words.isEmpty)
  }
}
