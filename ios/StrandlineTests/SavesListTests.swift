import Foundation
import Testing

@testable import Strandline

struct SavesListTests {
  private typealias Server = SavesServer

  private static let quick = SavesList.Pauses(typing: .milliseconds(20), titles: .milliseconds(20), rebuild: .milliseconds(20))

  /// A list that is showing, with its first load done.
  private func shown(_ server: SavesServer, pauses: SavesList.Pauses = quick) async -> (SavesList, Session) {
    let session = server.session()
    await session.refresh()
    let list = SavesList(session: session, pauses: pauses)
    list.appear()
    await until { list.saves != nil || list.problem != nil }
    return (list, session)
  }

  /// Long enough for an answer that must not be used to have arrived.
  private func settle() async { try? await Task.sleep(for: .milliseconds(150)) }

  private func keys(_ list: SavesList) -> [String]? { list.saves?.map(\.rkey) }

  /// Answers with pages of two from `saves`, where the cursor is the last key.
  private nonisolated static func paged(_ keys: [String], me: (Int, String) = Server.me()) -> SavesServer.Answer {
    { request in
      switch request.path {
      case "/api/me": return me
      case "/api/tags": return Server.tags()
      default:
        let start = request.query["cursor"].map { keys.firstIndex(of: $0)! + 1 } ?? 0
        let page = keys[start...].prefix(2)
        return Server.list(page.map { Server.save($0) }, cursor: start + 2 < keys.count ? page.last : nil)
      }
    }
  }

  // MARK: Pages

  @Test func loadsAPageAtATime() async {
    let server = Server(answer: Self.paged(["a", "b", "c", "d", "e"]))
    let (list, _) = await shown(server)
    #expect(keys(list) == ["a", "b"] && list.hasMore)
    list.showMore()
    #expect(list.isLoadingMore)
    list.showMore()  // pressing twice asks once
    await until { keys(list)?.count == 4 }
    list.showMore()
    await until { keys(list)?.count == 5 }
    #expect(keys(list) == ["a", "b", "c", "d", "e"])
    #expect(!list.hasMore && !list.isLoadingMore)
    #expect(server.lists.map { $0.query["cursor"] } == [nil, "b", "d"])
  }

  @Test func refreshingKeepsAsManyPages() async {
    let server = Server(answer: Self.paged(["a", "b", "c", "d", "e"]))
    let (list, _) = await shown(server)
    list.showMore()
    await until { keys(list)?.count == 4 }
    server.answer(with: Self.paged(["new", "a", "b", "c", "d", "e"]))
    await list.refresh()
    #expect(keys(list) == ["new", "a", "b", "c"])
  }

  @Test func askingForMoreWhileRefreshingSkipsNothing() async {
    let server = Server(answer: Self.paged(["a", "b", "c", "d", "e"]))
    let (list, _) = await shown(server)
    server.answer(with: Self.paged(["new", "a", "b", "c", "d", "e"]))
    server.hold("GET")
    list.appear()
    list.showMore()
    #expect(list.isLoadingMore)
    server.release("GET")
    await until { keys(list)?.count == 4 }
    #expect(keys(list) == ["new", "a", "b", "c"])
  }

  @Test func showsASaveOnceEvenIfTwoPagesHaveIt() async {
    let server = Server { request in
      switch request.path {
      case "/api/me": Server.me()
      case "/api/tags": Server.tags()
      default:
        request.query["cursor"] == nil
          ? Server.list([Server.save("a"), Server.save("a", source: "semble")], cursor: "next") : Server.list([Server.save("a"), Server.save("b")])
      }
    }
    let (list, _) = await shown(server)
    list.showMore()
    await until { !list.hasMore }
    #expect(list.saves?.map(\.id) == [.init(source: "community", rkey: "a"), .init(source: "semble", rkey: "a"), .init(source: "community", rkey: "b")])
  }

  @Test func aFailedPageCanBeAskedForAgain() async {
    let all = Self.paged(["a", "b", "c"])
    let server = Server { $0.query["cursor"] == nil ? try all($0) : Server.problem(500, "internal", "Oops") }
    let (list, _) = await shown(server)
    list.showMore()
    await until { list.moreProblem != nil }
    #expect(list.moreProblem == "Oops" && list.problem == nil)
    #expect(keys(list) == ["a", "b"] && list.hasMore && !list.isLoadingMore)
    server.answer(with: all)
    list.showMore()
    await until { keys(list)?.count == 3 }
    #expect(list.moreProblem == nil)
  }

  // MARK: Searching and narrowing

  /// Answers a search with one save named after it.
  private nonisolated static let echo: SavesServer.Answer = { request in
    switch request.path {
    case "/api/me": Server.me()
    case "/api/tags": Server.tags(["design": 2])
    default: Server.list([Server.save([request.query["q"], request.query["tag"], request.query["domain"]].compactMap(\.self).joined(separator: "+"))])
    }
  }

  @Test func searchesOnceTypingPauses() async {
    let server = Server(answer: Self.echo)
    let (list, _) = await shown(server, pauses: .init(typing: .milliseconds(80)))
    for text in ["t", "ti", "tid", " tide "] { list.text = text }
    #expect(list.saves != nil)
    await until { keys(list) == ["tide"] }
    #expect(server.lists.map { $0.query["q"] } == [nil, "tide"])
    list.text = ""
    #expect(list.narrowing.search == "" && list.saves == nil)  // at once
    await until { keys(list) == [""] }
  }

  @Test func anOlderSearchNeverShows() async {
    let server = Server(answer: Self.echo)
    let (list, _) = await shown(server)
    server.hold("q=old")
    list.text = "old"
    await until { server.lists.contains { $0.query["q"] == "old" } }
    #expect(list.saves == nil)
    list.text = "new"
    await until { keys(list) == ["new"] }
    server.release("q=old")
    await settle()
    #expect(keys(list) == ["new"] && list.problem == nil)
  }

  @Test func moreOfAnOlderSearchIsNotAdded() async {
    let server = Server { request in
      let search = request.query["q"] ?? "all"
      return request.path == "/api/saves"
        ? Server.list([Server.save("\(search)-\(request.query["cursor"] ?? "1")")], cursor: request.query["cursor"] == nil ? "2" : nil)
        : try Self.echo(request)
    }
    let (list, _) = await shown(server)
    server.hold("cursor=2")
    list.showMore()
    await until { server.lists.count == 2 }
    list.text = "new"
    await until { keys(list) == ["new-1"] }
    #expect(!list.isLoadingMore && list.hasMore)
    server.release("cursor=2")
    await settle()
    #expect(keys(list) == ["new-1"])
  }

  @Test func narrowsByTagDomainAndSearchTogether() async {
    let server = Server(answer: Self.echo)
    let (list, _) = await shown(server)
    list.pick(tag: "c++ & more")
    await until { keys(list) == ["c++ & more"] }
    list.pick(domain: "example.com")
    list.text = "tide"
    await until { keys(list) == ["tide+c++ & more+example.com"] }
    list.showAll()
    await until { keys(list) == [""] }
    #expect(list.text.isEmpty && list.narrowing == .init())
  }

  @Test func aSearchThatFailsDoesNotShowOtherSaves() async {
    let server = Server(answer: Self.echo)
    let (list, _) = await shown(server)
    server.answer { _ in throw URLError(.notConnectedToInternet) }
    list.text = "tide"
    await until { list.problem != nil }
    #expect(list.saves == nil)
  }

  // MARK: Problems and waiting

  @Test func aProblemKeepsTheList() async {
    let server = Server(answer: Self.echo)
    let (list, _) = await shown(server)
    server.answer { _ in Server.problem(500, "internal", "Oops") }
    await list.refresh()
    #expect(list.problem == "Oops" && keys(list) == [""])
    #expect(list.tags.map(\.name) == ["design"])
    server.answer(with: Self.echo)
    await list.refresh()
    #expect(list.problem == nil)
  }

  @Test func asksAgainForTitlesUntilTheyAreIn() async {
    let server = Server(answer: Self.echo)
    server.answer { [server] request in
      request.path == "/api/saves" ? Server.list([Server.save("a")], pending: server.lists.count < 3) : try Self.echo(request)
    }
    let (_, _) = await shown(server)
    await until { server.lists.count == 3 }
    await settle()
    #expect(server.lists.count == 3)
  }

  @Test func stopsAskingWhenOutOfView() async {
    let server = Server { $0.path == "/api/saves" ? Server.list([Server.save("a")], pending: true) : try Self.echo($0) }
    let (list, _) = await shown(server)
    await until { server.lists.count > 2 }
    list.disappear()
    await settle()
    let count = server.lists.count
    await settle()
    #expect(server.lists.count == count)
  }

  @Test func waitsForARebuild() async {
    let server = Server { $0.path == "/api/saves" ? Server.problem(503, "index_not_ready", "Reading") : try Self.echo($0) }
    let (list, _) = await shown(server)
    #expect(list.problem == "Reading" && list.saves == nil)
    server.answer(with: Self.echo)
    await until { list.saves != nil }
    #expect(list.problem == nil)
  }

  // MARK: Signing out and in

  @Test func signingOutForgetsEverything() async {
    let server = Server(answer: Self.echo)
    let (list, session) = await shown(server)
    await until { !list.tags.isEmpty }
    list.pick(tag: "design")
    await until { list.saves != nil }
    list.disappear()  // the other tab is showing
    await session.signOut()
    #expect(list.saves == nil && list.tags.isEmpty && list.narrowing == .init() && !list.hasMore)
  }

  @Test func anAnswerForAnAccountThatSignedOutNeverShows() async throws {
    let server = Server(answer: Self.echo)
    let (list, session) = await shown(server)
    server.hold("q=mine")
    list.text = "mine"
    await until { server.lists.contains { $0.query["q"] == "mine" } }
    await session.signOut()

    server.answer { request in
      switch request.path {
      case "/api/app/login": (200, #"{"url":"https://server.example"}"#)
      case "/api/app/session": (200, #"{"token":"other"}"#)
      case "/api/me": Server.me("b")
      case "/api/tags": Server.tags(["theirs": 1])
      default: Server.list([Server.save("theirs")])
      }
    }
    try await session.signIn(as: "b.example.com")
    await until { list.saves != nil && !list.tags.isEmpty }
    server.release("q=mine")
    await settle()
    #expect(keys(list) == ["theirs"] && list.tags.map(\.name) == ["theirs"])
    #expect(server.lists.last?.token == "Bearer other")
  }

  @Test func aSignInTheServerEndedClearsTheList() async {
    let server = Server(answer: Self.echo)
    let (list, session) = await shown(server)
    server.answer { _ in Server.problem(401, "signed_out", "Sign in first") }
    await list.refresh()
    list.appear()
    await until { !session.isSignedIn }
    #expect(session.hasEnded && list.saves == nil && list.problem == nil)
  }

  // MARK: Coming back to the app

  @Test func showsASaveMadeMeanwhile() async {
    let server = Server(answer: Self.paged(["a"]))
    let (list, _) = await shown(server)
    server.answer(with: Self.paged(["new", "a"]))
    list.comeBack()
    await until { keys(list) == ["new", "a"] }

    list.disappear()
    let before = server.requests.count
    list.comeBack()
    await settle()
    #expect(server.requests.count == before)  // it loads when it is next in view
  }

  @Test func aTokenForgottenMeanwhileClearsTheList() async {
    let server = Server(answer: Self.echo)
    let store = StubTokenStore("token")
    let session = server.session(keeping: store)
    let list = SavesList(session: session, pauses: Self.quick)
    list.appear()
    await until { list.saves != nil && !list.tags.isEmpty }
    store.token = nil
    session.reread()
    list.comeBack()
    #expect(!session.isSignedIn && list.saves == nil && list.tags.isEmpty)
  }

  @Test func anotherTokenLoadsThatAccountsSaves() async {
    let server = Server(answer: Self.paged(["a"]))
    let store = StubTokenStore("token")
    let session = server.session(keeping: store)
    let list = SavesList(session: session, pauses: Self.quick)
    list.appear()
    await until { list.saves != nil }
    server.answer(with: Self.paged(["theirs"], me: Server.me("b")))
    store.token = "other"
    session.reread()
    #expect(list.saves == nil)
    await until { list.saves != nil }
    #expect(keys(list) == ["theirs"] && server.lists.last?.token == "Bearer other")
  }

  // MARK: Editing

  /// One account's saves that can be changed, kept as the JSON for each.
  private static func changeable(tags: [String] = ["design"]) -> SavesServer {
    let server = Server { _ in (500, "") }
    server.answer { [server] request in
      let patched = server.requests.contains { $0.method == "PATCH" }
      let removed = server.requests.contains { $0.method == "DELETE" }
      switch (request.method, request.path) {
      case ("PATCH", _), ("DELETE", _): return (204, "")
      case (_, "/api/me"): return Server.me()
      case (_, "/api/tags"): return patched || removed ? Server.tags() : Server.tags(["design": 1])
      default:
        let isLeft = !removed && (request.query["tag"] == nil || !patched)
        return Server.list(
          (isLeft ? [Server.save("a", tags: patched ? [] : tags, note: patched ? "New" : "Old")] : [])
            + (request.query["tag"] == nil ? [Server.save("a", source: "semble", url: "https://example.com/a")] : []))
      }
    }
    return server
  }

  @Test func sendsOnlyWhatChanged() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    await list.edit(try #require(list.saves?.first))
    let edit = try #require(list.editing)
    #expect(list.opening == nil)
    edit.note = " New "
    await list.finish(edit)
    #expect(list.editing == nil)
    let sent = try #require(server.requests.first { $0.method == "PATCH" })
    #expect(sent.path == "/api/saves/a" && sent.body == #"{"note":"New"}"#)
    #expect(list.saves?.first?.saverNote == "New")
    #expect(list.saves?.last?.saverNote == nil)  // the Semble save has the same key
  }

  @Test func closingWithoutAChangeSendsNothing() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    await list.edit(try #require(list.saves?.first))
    await list.finish(try #require(list.editing))
    #expect(list.editing == nil)
    #expect(!server.requests.contains { $0.method == "PATCH" })
  }

  @Test func takingOffThePickedTagLeavesAWayBack() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    list.pick(tag: "design")
    await until { list.saves?.count == 1 }
    await list.edit(try #require(list.saves?.first))
    let edit = try #require(list.editing)
    edit.tags.toggle("design")
    await list.finish(edit)
    #expect(list.saves?.isEmpty == true)
    #expect(server.requests.first { $0.method == "PATCH" }?.body == #"{"tags":[]}"#)
    await until { list.tags.isEmpty }
    #expect(list.narrowing.tag == "design")  // which the view shows beside "Show all saves"
    list.showAll()
    await until { list.saves?.count == 2 }
  }

  @Test func aFailedEditKeepsWhatWasTyped() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    await list.edit(try #require(list.saves?.first))
    let edit = try #require(list.editing)
    edit.note = "Typed"
    server.answer { $0.method == "PATCH" ? Server.problem(502, "upstream_failed", "Try again") : try Self.echo($0) }
    await list.finish(edit)
    #expect(list.editing === edit && edit.note == "Typed" && edit.problem == "Try again" && !edit.isBusy)
  }

  @Test func editsTheSaveAsItIsNow() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    server.answer { request in
      request.query["url"] == nil ? try Self.echo(request) : Server.list([Server.save("a", source: "semble"), Server.save("a", tags: ["added", "elsewhere"])])
    }
    await list.edit(try #require(list.saves?.first))
    #expect(list.editing?.tags.chosen == ["added", "elsewhere"])
    #expect(list.editing?.save.source == "community")
  }

  @Test func saysWhenASaveIsGone() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    server.answer { $0.query["url"] == nil ? try Self.echo($0) : Server.list([]) }
    await list.edit(try #require(list.saves?.first))
    #expect(list.editing == nil && list.opening == nil)
    #expect(list.notOpened?.message == "This save no longer exists")
  }

  @Test func offersNoChangesItCannotMake() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    let saves = try #require(list.saves)
    #expect(saves.map(list.canChange) == [true, false])  // the second is from Semble

    let readOnly = Server(answer: Self.paged(["a"], me: Server.me(canWrite: false)))
    let (other, _) = await shown(readOnly)
    #expect(!other.canChange(saves[0]))

    let unknown = SavesList(session: server.session())
    #expect(!unknown.canChange(saves[0]))
  }

  @Test func anEditorOutlivesASignInThatEnds() async throws {
    let server = Self.changeable()
    let (list, session) = await shown(server)
    await list.edit(try #require(list.saves?.first))
    let edit = try #require(list.editing)
    edit.note = "Typed"
    server.answer { _ in Server.problem(401, "signed_out", "Your sign-in has ended. Sign in again.") }
    await list.finish(edit)
    #expect(!session.isSignedIn && list.saves == nil)
    #expect(list.editing === edit && edit.note == "Typed" && edit.problem != nil)

    // Another account can't save it, and the first one can.
    for (name, isSaved) in [("b", false), ("a", true)] {
      server.answer { request in
        switch request.path {
        case "/api/app/login": (200, #"{"url":"https://server.example"}"#)
        case "/api/app/session": (200, #"{"token":"\#(name)"}"#)
        case "/api/me": Server.me(name)
        case "/api/tags": Server.tags()
        case "/api/saves": Server.list([])
        default: (204, "")
        }
      }
      let before = server.requests.count
      try await session.signIn(as: name)
      await list.finish(edit)
      #expect(server.requests.dropFirst(before).contains { $0.method == "PATCH" } == isSaved)
      #expect((list.editing == nil) == isSaved)
      if !isSaved { await session.signOut(); list.editing = edit }
    }
  }

  // MARK: Removing

  @Test func removes() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    await until { !list.tags.isEmpty }
    list.pick(tag: "design")
    await until { list.saves?.count == 1 }
    await list.edit(try #require(list.saves?.first))
    await list.remove(try #require(list.editing))
    #expect(server.requests.contains { $0.method == "DELETE" && $0.path == "/api/saves/a" })
    #expect(list.editing == nil && list.saves?.isEmpty == true)
    await until { list.tags.isEmpty }
    list.pick(tag: nil)
    await until { list.saves?.count == 1 }
    #expect(list.saves?.first?.source == "semble")
  }

  @Test func aListAskedForBeforeARemovalDoesNotBringItBack() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    await list.edit(try #require(list.saves?.first))
    server.hold("GET")
    list.appear()
    await until { server.lists.count == 2 }
    await list.remove(try #require(list.editing))
    #expect(list.saves?.map(\.source) == ["semble"])
    server.release("GET")
    await settle()
    #expect(list.saves?.map(\.source) == ["semble"])
  }

  @Test func aFailedRemovalKeepsTheSave() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    await list.edit(try #require(list.saves?.first))
    let edit = try #require(list.editing)
    server.answer { _ in throw URLError(.notConnectedToInternet) }
    await list.remove(edit)
    #expect(list.editing === edit && edit.problem?.contains("connection") == true)
    #expect(list.saves?.count == 2)
  }

  // MARK: Removing from the list

  private func removals(_ server: SavesServer) -> Int { server.requests.count { $0.method == "DELETE" } }

  @Test func asksBeforeRemoving() async throws {
    let server = Self.changeable(tags: ["design", "ui"])
    let (list, _) = await shown(server)
    let save = try #require(list.saves?.first)
    list.askToRemove(save)
    #expect(list.isAskingToRemove && list.removal?.save == save)
    #expect(list.removal?.removalWarning == "This also deletes your note and tags.")
    #expect(list.saves?.count == 2 && !list.isWorking && list.editing == nil)

    // Nothing else starts until there is an answer.
    let asked = list.removal
    await list.edit(save)
    list.askToRemove(save)
    #expect(list.editing == nil && list.removal === asked)
    #expect(removals(server) == 0)
  }

  @Test func keepingASaveChangesNothing() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    await until { !list.tags.isEmpty }
    let save = try #require(list.saves?.first)
    let before = server.requests.count
    list.askToRemove(save)
    list.isAskingToRemove = false
    await settle()
    #expect(server.requests.count == before && list.saves?.count == 2 && list.problem(with: save) == nil)
    await list.edit(save)
    #expect(list.editing != nil)
  }

  @Test func removesFromTheListOnce() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    let save = try #require(list.saves?.first)
    let semble = try #require(list.saves?.last)
    list.askToRemove(save)
    list.isAskingToRemove = false
    let removal = try #require(list.removal)
    server.hold("DELETE")
    let removing = Task { await list.remove(removal) }
    await until { removals(server) == 1 }
    #expect(list.isWorking(on: save) && !list.isWorking(on: semble))  // which has the same key
    #expect(list.saves?.count == 2)
    await list.remove(removal)
    list.askToRemove(save)
    await list.edit(save)
    #expect(!list.isAskingToRemove && list.editing == nil)
    server.release("DELETE")
    await removing.value
    #expect(removals(server) == 1 && !list.isWorking)
    #expect(list.saves?.map(\.source) == ["semble"])
  }

  @Test func aFailedRemovalFromTheListSaysWhy() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    let save = try #require(list.saves?.first)
    list.askToRemove(save)
    list.isAskingToRemove = false
    server.answer { request in
      switch request.path {
      case "/api/saves/a": Server.problem(502, "upstream_failed", "Try again")
      case "/api/tags": Server.tags()
      default: Server.list([Server.save("a", note: "Old"), Server.save("a", source: "semble")])
      }
    }
    await list.remove(try #require(list.removal))
    await settle()
    #expect(removals(server) == 1)  // it isn't tried again by itself
    #expect(list.saves?.count == 2 && !list.isWorking)
    #expect(list.saves?.map(list.problem) == ["Try again", nil])

    list.askToRemove(save)
    #expect(list.isAskingToRemove && list.problem(with: save) == nil)
  }

  @Test func neverRemovesAsAnotherAccount() async throws {
    let server = Self.changeable()
    let (list, session) = await shown(server)
    list.askToRemove(try #require(list.saves?.first))
    let removal = try #require(list.removal)
    await session.signOut()
    #expect(!list.isAskingToRemove && list.removal == nil)

    server.answer { request in
      switch request.path {
      case "/api/app/login": (200, #"{"url":"https://server.example"}"#)
      case "/api/app/session": (200, #"{"token":"other"}"#)
      case "/api/me": Server.me("b")
      case "/api/tags": Server.tags()
      default: Server.list([Server.save("a")])
      }
    }
    try await session.signIn(as: "b.example.com")
    await until { list.saves != nil }
    await list.remove(removal)  // from an alert that was still closing
    #expect(removals(server) == 0 && keys(list) == ["a"])
    #expect(removal.problem?.contains("belongs to") == true)
  }

  @Test func doesNotAskAboutASaveItCannotRemove() async throws {
    let server = Self.changeable()
    let (list, _) = await shown(server)
    list.askToRemove(try #require(list.saves?.last))  // from Semble
    #expect(!list.isAskingToRemove && list.removal == nil)

    let (readOnly, _) = await shown(Server(answer: Self.paged(["a"], me: Server.me(canWrite: false))))
    readOnly.askToRemove(try #require(readOnly.saves?.first))
    #expect(!readOnly.isAskingToRemove && readOnly.removal == nil)
  }
}
