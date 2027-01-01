import Foundation
import Testing

@testable import Strandline

struct NewSaveTests {
  private typealias Server = SavesServer

  private static let link = "https://example.com/a"
  private static let title = "The page’s title"

  /// Answers with these saves of the link, and with `posting` or `patching` to a change.
  private nonisolated static func answers(
    _ saves: [String] = [], me: (Int, String) = Server.me(), tags: (Int, String) = Server.tags(["design": 2, "maps": 1]),
    posting: @escaping @Sendable () throws -> (Int, String) = { (201, #"{"rkey":"new"}"#) },
    patching: @escaping @Sendable () throws -> (Int, String) = { (204, "") }
  ) -> Server.Answer {
    { request in
      switch (request.method, request.path) {
      case ("POST", _): try posting()
      case ("PATCH", _): try patching()
      case (_, "/api/me"): me
      case (_, "/api/tags"): tags
      default: Server.list(saves)
      }
    }
  }

  private func form(_ server: SavesServer, title: String? = title, token: String? = "token") -> NewSave {
    NewSave(SharedLink(url: Self.link, title: title), session: server.session(token: token))
  }

  private func checked(_ server: SavesServer, title: String? = title) async -> NewSave {
    let form = form(server, title: title)
    await form.check()
    return form
  }

  private func writes(_ server: SavesServer) -> [String] { server.requests.filter { $0.method != "GET" }.map { "\($0.method) \($0.path)" } }
  private func fields(_ server: SavesServer) throws -> NSDictionary {
    let body = try #require(server.requests.last { $0.method != "GET" }?.body)
    return try #require(try JSONSerialization.jsonObject(with: Data(body.utf8)) as? NSDictionary)
  }

  private func isUnsaved(_ form: NewSave) -> Bool { if case .unsaved = form.known { true } else { false } }
  private func isChecking(_ form: NewSave) -> Bool { if case .checking = form.known { true } else { false } }
  private func saved(_ form: NewSave) -> String? { if case .saved(let save) = form.known { save.rkey } else { nil } }

  // MARK: A new save

  @Test func sendsNothingBeforeSave() async throws {
    let server = Server(answer: Self.answers())
    let form = await checked(server)
    form.note = " Worth keeping "
    form.tags.toggle("design")
    #expect(writes(server).isEmpty && form.canSave && form.wouldLose)

    await form.save()
    #expect(writes(server) == ["POST /api/saves"] && form.phase == .done("Saved") && !form.wouldLose)
    // The title isn't sent as `title`, since the saver didn't write it.
    #expect(try fields(server) == ["url": Self.link, "browserTitle": Self.title, "tags": ["design"], "note": "Worth keeping"])
  }

  @Test func leavesOutWhatIsEmpty() async throws {
    let server = Server(answer: Self.answers())
    let form = await checked(server, title: nil)
    form.note = "  "
    #expect(!form.wouldLose)
    await form.save()
    #expect(try fields(server) == ["url": Self.link])
  }

  @Test func asksForTagsThatSuitTheLink() async {
    let server = Server(answer: Self.answers())
    let form = await checked(server)
    #expect(server.requests.first { $0.path == "/api/tags" }?.query == ["url": Self.link])
    #expect(form.tags.shown == ["design", "maps"])
  }

  @Test func savesWithoutSuggestions() async {
    let form = await checked(Server(answer: Self.answers(tags: (500, ""))))
    #expect(form.canSave && form.tags.shown.isEmpty)
  }

  @Test func onePressSendsOneRequest() async {
    let server = Server(answer: Self.answers())
    let form = await checked(server)
    server.hold("POST")
    async let first: Void = form.save()
    await until { !writes(server).isEmpty }
    #expect(form.phase == .sending && !form.canSave)
    await form.save()
    server.release("POST")
    await first
    await form.save()  // once more after it is done
    #expect(writes(server).count == 1)
  }

  // MARK: Failures

  @Test(arguments: [(400, "invalid_request"), (429, "too_many_requests"), (403, "writes_not_allowed"), (503, "index_not_ready")])
  func aRefusalKeepsWhatWasTypedAndIsNotTriedAgain(status: Int, code: String) async throws {
    let server = Server(answer: Self.answers(posting: { Server.problem(status, code, "What to do") }))
    let form = await checked(server)
    form.note = "Typed"
    form.tags.toggle("maps")
    await form.save()
    try await Task.sleep(for: .milliseconds(150))
    #expect(writes(server).count == 1)
    #expect(form.phase == .writing && form.problem == "What to do" && form.note == "Typed" && form.tags.chosen == ["maps"] && form.canSave)

    let before = server.requests.count
    server.answer(with: Self.answers())
    await form.save()
    #expect(server.requests.count == before + 1)  // nothing was saved, so there is nothing to look for
    #expect(form.phase == .done("Saved"))
  }

  /// A server in front of Strandline, Strandline itself, or the account's own server can fail after the save was made.
  private nonisolated static let unclear: [@Sendable () throws -> (Int, String)] = [
    { throw URLError(.timedOut) }, { throw URLError(.networkConnectionLost) }, { (502, "<html>Bad gateway</html>") },
    { Server.problem(502, "upstream_failed", "Try again") }, { Server.problem(500, "internal", "Try again") },
  ]

  @Test(arguments: unclear.indices)
  func aLostAnswerThatWorkedIsNotSentAgain(index: Int) async throws {
    let server = Server(answer: Self.answers(posting: Self.unclear[index]))
    let form = await checked(server)
    form.note = "Typed"
    form.tags.toggle("maps")
    await form.save()
    try await Task.sleep(for: .milliseconds(150))
    #expect(writes(server).count == 1 && form.problem != nil && form.phase == .writing && form.wouldLose)

    server.answer(with: Self.answers([Server.save("made", tags: ["maps"], note: "Typed")]))
    await form.save()
    #expect(writes(server).count == 1 && form.phase == .done("Already saved"))
  }

  @Test func aLostAnswerThatDidNotWorkIsSentOnTheNextPress() async {
    let server = Server(answer: Self.answers(posting: { throw URLError(.timedOut) }))
    let form = await checked(server)
    await form.save()
    server.answer(with: Self.answers())
    let before = server.requests.count
    await form.save()
    #expect(server.requests.dropFirst(before).map(\.method) == ["GET", "POST"] && form.phase == .done("Saved"))
  }

  @Test func sendsNothingIfItCannotCheckTheLastTry() async {
    let server = Server(answer: Self.answers(posting: { throw URLError(.timedOut) }))
    let form = await checked(server)
    form.note = "Typed"
    await form.save()
    server.answer { _ in throw URLError(.notConnectedToInternet) }
    await form.save()
    #expect(writes(server).count == 1 && form.problem?.contains("may have worked") == true && form.note == "Typed" && form.canSave)
  }

  @Test func whatChangedSinceALostAnswerBecomesAnEdit() async throws {
    let server = Server(answer: Self.answers(posting: { throw URLError(.timedOut) }))
    let form = await checked(server)
    form.note = "First"
    form.tags.toggle("maps")
    form.tags.toggle("design")
    await form.save()
    form.note = "Second"
    form.tags.toggle("maps")

    server.answer(with: Self.answers([Server.save("made", tags: ["maps", "design"], note: "First")]))
    await form.save()
    #expect(writes(server).count == 1 && form.phase == .writing && form.workedAfterAll && saved(form) == "made")
    #expect(form.note == "Second" && form.noteToReplace == nil && form.tags.chosen == ["design"])
    await form.save()
    #expect(writes(server).last == "PATCH /api/saves/made" && form.phase == .done("Changes saved"))
    #expect(try fields(server) == ["tags": ["design"], "note": "Second"])
  }

  /// The server kept the browser's title as the saver's, which is no change to send back.
  @Test func aLostAnswerThatKeptTheTitleIsDone() async throws {
    let server = Server(answer: Self.answers(posting: { throw URLError(.timedOut) }))
    let form = await checked(server)
    form.note = "Typed"
    await form.save()
    #expect(try fields(server)["browserTitle"] as? String == Self.title)

    server.answer(with: Self.answers([Server.save("made", title: Self.title, note: "Typed")]))
    await form.save()
    #expect(writes(server) == ["POST /api/saves"] && form.phase == .done("Already saved"))
  }

  @Test func anEditAfterALostAnswerLeavesTheTitleOut() async throws {
    let server = Server(answer: Self.answers(posting: { throw URLError(.timedOut) }))
    let form = await checked(server)
    form.note = "First"
    await form.save()
    form.note = "Second"

    server.answer(with: Self.answers([Server.save("made", title: Self.title, note: "First")]))
    await form.save()
    #expect(form.workedAfterAll && form.phase == .writing)
    await form.save()
    #expect(writes(server) == ["POST /api/saves", "PATCH /api/saves/made"])
    #expect(try fields(server) == ["note": "Second"])
  }

  @Test func aRetryAfterALostAnswerSendsTheTitleAgain() async throws {
    let server = Server(answer: Self.answers(posting: { throw URLError(.timedOut) }))
    let form = await checked(server)
    await form.save()
    server.answer(with: Self.answers())
    await form.save()
    #expect(writes(server) == ["POST /api/saves", "POST /api/saves"])
    #expect(try fields(server) == ["url": Self.link, "browserTitle": Self.title])
  }

  // MARK: Saved already

  @Test(arguments: [nil, "Mine"])
  func changingASaveLeavesTheTitleOut(saverTitle: String?) async throws {
    let server = Server(answer: Self.answers([Server.save("a", title: saverTitle, note: "Old")]))
    let form = await checked(server)
    form.note = "New"
    await form.save()
    #expect(writes(server) == ["PATCH /api/saves/a"])
    #expect(try fields(server) == ["note": "New"])
  }

  @Test func opensTheNewestCommunitySave() async throws {
    let server = Server(
      answer: Self.answers([Server.save("card", source: "semble"), Server.save("new", tags: ["maps"], note: "Old"), Server.save("older", note: "Older")]))
    let form = await checked(server)
    #expect(saved(form) == "new" && form.count == 3 && form.note == "Old" && form.tags.chosen == ["maps"] && !form.wouldLose)

    form.tags.toggle("design")
    #expect(form.wouldLose)
    await form.save()
    #expect(writes(server) == ["PATCH /api/saves/new"] && form.phase == .done("Changes saved"))
    #expect(try fields(server) == ["tags": ["maps", "design"]])
  }

  @Test func savingWithoutAChangeSendsNothing() async {
    let server = Server(answer: Self.answers([Server.save("a", note: "Old")]))
    let form = await checked(server)
    await form.save()
    #expect(writes(server).isEmpty && form.phase == .done("Already saved"))
  }

  @Test func aNoteCanBeTakenAway() async throws {
    let server = Server(answer: Self.answers([Server.save("a", note: "Old")]))
    let form = await checked(server)
    form.note = ""
    await form.save()
    #expect(try fields(server) == ["note": ""])
  }

  @Test func looksThroughEveryPageForACommunitySave() async {
    let server = Server { request in
      switch request.path {
      case "/api/me": Server.me()
      case "/api/tags": Server.tags()
      default: request.query["cursor"] == nil ? Server.list([Server.save("card", source: "semble")], cursor: "next") : Server.list([Server.save("mine")])
      }
    }
    #expect(saved(await checked(server)) == "mine")
  }

  @Test func aSaveOnSembleCanBeSavedHereToo() async {
    let server = Server(answer: Self.answers([Server.save("card", source: "semble", tags: ["theirs"], note: "On Semble")]))
    let form = await checked(server)
    guard case .savedElsewhere(let save) = form.known else { return #expect(Bool(false)) }
    #expect(save.isOnSemble && form.canSave && form.note.isEmpty && form.tags.chosen.isEmpty)
    await form.save()
    #expect(writes(server) == ["POST /api/saves"])
  }

  @Test func aLateAnswerKeepsWhatWasTypedAndSaveWaits() async throws {
    let server = Server(answer: Self.answers([Server.save("a", tags: ["maps"], note: "Old")]))
    server.hold("/api/saves")
    let form = form(server)
    async let check: Void = form.check()
    form.note = "Typed first"
    form.tags.typed = "mine,"
    form.tags.addTyped()
    form.tags.typed = "half"
    await until { server.requests.contains { $0.path == "/api/saves" } }
    #expect(isChecking(form) && !form.canSave)
    await form.save()
    #expect(writes(server).isEmpty)

    server.release("/api/saves")
    await check
    #expect(form.note == "Typed first" && form.noteToReplace == "Old" && form.tags.chosen == ["maps", "mine"] && form.tags.typed == "half")
    await form.save()
    #expect(writes(server) == ["PATCH /api/saves/a"])
    #expect(try fields(server) == ["note": "Typed first", "tags": ["maps", "mine"]])
  }

  @Test func aFailedCheckIsNotAGuess() async {
    let server = Server { _ in throw URLError(.timedOut) }
    let form = await checked(server)
    form.note = "Typed"
    guard case .unsure(let why) = form.known else { return #expect(Bool(false)) }
    #expect(why.contains("connection") && !form.canSave)
    await form.save()
    #expect(writes(server).isEmpty)

    server.answer(with: Self.answers())
    await form.check()
    #expect(isUnsaved(form) && form.canSave && form.note == "Typed")
  }

  @Test func notKnowingTheAccountIsAFailedCheck() async {
    let form = await checked(Server(answer: Self.answers(me: (500, ""))))
    guard case .unsure = form.known else { return #expect(Bool(false)) }
  }

  @Test func aSaveRemovedMeanwhileCanBeMadeAgain() async {
    let server = Server(answer: Self.answers([Server.save("a", note: "Old")], patching: { Server.problem(404, "not_found", "This save no longer exists") }))
    let form = await checked(server)
    form.note = "New"
    server.hold("url=")
    async let save: Void = form.save()
    await until { writes(server).count == 1 }
    server.answer(with: Self.answers())
    server.release("url=")
    await save
    // The answer to the check may have been worked out before the change above.
    if !isUnsaved(form) { await form.check() }
    #expect(isUnsaved(form) && form.problem == "This save no longer exists" && form.note == "New" && form.wouldLose)
    #expect(writes(server).count == 1)
  }

  // MARK: Who is signed in

  @Test func signedOutAsksForNothing() async {
    let server = Server(answer: Self.answers())
    let form = form(server, token: nil)
    await form.check()
    await form.save()
    #expect(!form.isSignedIn && !form.hasEnded && !form.canSave && !form.takesWords && server.requests.isEmpty)
  }

  @Test func aSignInThatEndedIsForgotten() async {
    let server = Server { $0.path == "/api/me" ? (200, #"{"account":null}"#) : Server.problem(401, "signed_out", "Sign in first") }
    let store = StubTokenStore("token")
    let form = NewSave(SharedLink(url: Self.link), session: server.session(keeping: store))
    form.note = "Typed"
    await form.check()
    #expect(form.hasEnded && !form.canSave && form.takesWords && form.note == "Typed" && form.problem == nil && store.token == nil)
  }

  @Test func aSignInCanEndWhileSaving() async {
    let server = Server(answer: Self.answers(posting: { Server.problem(401, "signed_out", "Sign in again.") }))
    let form = await checked(server)
    form.note = "Typed"
    await form.save()
    #expect(form.hasEnded && form.phase == .writing && form.note == "Typed" && form.problem == nil && !form.canSave)
  }

  @Test func readsTheAccountAgainAfterSigningInElsewhere() async {
    let server = Server(answer: Self.answers([Server.save("a", tags: ["maps"], note: "Old")]))
    let store = StubTokenStore("first")
    let session = server.session(keeping: store)
    let form = NewSave(SharedLink(url: Self.link), session: session)
    await form.check()
    form.tags.toggle("design")

    server.answer(with: Self.answers(me: Server.me("b")))
    store.token = "second"
    session.reread()
    #expect(isChecking(form) && !form.canSave)
    await until { isUnsaved(form) }
    // The first account's save isn't the second's to copy.
    #expect(form.note.isEmpty && form.tags.chosen == ["design"])
    await form.save()
    #expect(server.requests.last?.token == "Bearer second")
  }

  @Test func aReadOnlyAccountCannotSave() async {
    let server = Server(answer: Self.answers(me: Server.me(canWrite: false)))
    let form = await checked(server)
    await form.save()
    #expect(form.isReadOnly && !form.canSave && !form.takesWords && writes(server).isEmpty)
  }
}
