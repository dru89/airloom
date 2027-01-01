import Foundation
import Observation

/// A link from the share sheet on its way to becoming a save: what was typed, whether the link is
/// saved already, and sending it.
///
/// A save is a public record, and sending one twice makes two. So nothing is sent until Save is
/// pressed, and each press sends one request at most. Until it is known whether the link is saved
/// already, Save can't be pressed.
///
/// The app compiles this only so that its tests can reach it.
@Observable
final class NewSave {
  enum Known {
    case checking
    /// The check didn't work, and why.
    case unsure(String)
    case unsaved
    /// Saved with another app, in a format that Strandline can't change.
    case savedElsewhere(OwnSave)
    /// What Save will change, rather than making another.
    case saved(OwnSave)
  }

  enum Phase: Equatable {
    case writing
    case sending
    /// Finished, and what to say before closing.
    case done(String)
  }

  let link: SharedLink
  var note = ""
  let tags = TagChoice()

  private(set) var known = Known.checking
  private(set) var phase = Phase.writing
  private(set) var problem: String?
  /// How many times the account has saved the link.
  private(set) var count = 0
  /// The save's own note, if someone had begun another before it arrived. Saving replaces it.
  private(set) var noteToReplace: String?
  /// True once a save that seemed to fail turns out to have worked.
  private(set) var workedAfterAll = false

  private let session: Session
  /// The number of the newest check. Only its answer is used.
  @ObservationIgnored private var newest = 0
  /// The save whose note and tags are in the form, and whose it is.
  @ObservationIgnored private var filledIn: (save: OwnSave, did: String)?
  /// The last save sent with no clear answer, so it may have been made, and for whom.
  @ObservationIgnored private var unanswered: (request: NewSaveRequest, did: String?)?

  init(_ link: SharedLink, session: Session) {
    self.link = link
    self.session = session
    session.onChange { [weak self] in self?.accountChanged($0) }
  }

  // MARK: What can be done

  var isSignedIn: Bool { session.isSignedIn }
  var hasEnded: Bool { session.hasEnded }
  var isDone: Bool { if case .done = phase { true } else { false } }
  /// Whether Strandline can only look at this account's saves.
  var isReadOnly: Bool { session.account?.canWrite == false }

  /// Whether there is any use in a note and tags. They stay if something was already typed.
  var takesWords: Bool { (isSignedIn && !isReadOnly) || wouldLose }

  var canSave: Bool {
    guard isSignedIn, !isReadOnly, phase == .writing else { return false }
    switch known {
    case .checking, .unsure: return false
    case .unsaved, .savedElsewhere, .saved: return true
    }
  }

  /// Whether closing would lose something, including a tag that was typed and not added.
  var wouldLose: Bool {
    if isDone { return false }
    if tags.isFinding { return true }
    if let (save, _) = filledIn { return save.changes(note: note, tags: tags.chosen) != EditSaveRequest() }
    return !note.trimmed.isEmpty || !tags.chosen.isEmpty
  }

  // MARK: Checking

  /// Finds out who is signed in, whether they saved the link already, and which tags to suggest.
  /// Typing can go on meanwhile.
  func check() async {
    guard session.isSignedIn else { return }
    newest += 1
    let number = newest
    known = .checking
    async let suggested: TagsResponse? = try? session.get("/api/tags", query: ["url": link.url])
    do {
      async let asked: Void = session.refresh()
      let saves = try await savesOfLink()
      await asked
      guard number == newest, session.isSignedIn else { return }
      guard let account = session.account else {
        throw APIError(code: nil, message: "Couldn’t reach Strandline. Check your connection, then try again.")
      }
      settle(saves, of: account)
    } catch {
      guard number == newest, session.isSignedIn else { return }
      known = .unsure(error.localizedDescription)
    }
    // Without these someone can still add a tag. They only help to find one.
    if let answer = await suggested, number == newest { tags.learn(answer.tags) }
  }

  /// Every save of the link by this account, newest first. The server knows its other addresses.
  private func savesOfLink() async throws -> [OwnSave] {
    let asked = session.visit
    var saves: [OwnSave] = []
    var cursor: String?
    repeat {
      var query = ["url": link.url]
      query["cursor"] = cursor
      let page: SavesResponse = try await session.get("/api/saves", query: query)
      // Signing in as someone else between two pages would mix two accounts' saves.
      guard asked == session.visit else { throw CancellationError() }
      saves += page.saves
      cursor = page.cursor
    } while cursor != nil
    return saves
  }

  private func settle(_ saves: [OwnSave], of account: Account) {
    if let (old, did) = filledIn, did != account.did { takeBack(old) }
    if let (_, did) = unanswered, did != account.did { unanswered = nil }
    count = saves.count
    guard let save = saves.first(where: \.isFromStrandlinesSource) else {
      known = saves.first.map(Known.savedElsewhere) ?? .unsaved
      return
    }
    fillIn(save, of: account)
    known = .saved(save)
  }

  /// Puts a save's note and tags in the form, around what someone has typed already.
  private func fillIn(_ save: OwnSave, of account: Account) {
    defer { filledIn = (save, account.did) }
    if let filledIn, filledIn.save.id == save.id { return }
    // If this is the save that seemed to fail, the form has its words, or changes made to them since.
    let sent = unanswered?.request
    workedAfterAll = sent != nil
    tags.add(saved: save.uniqueTags.filter { sent?.tags?.contains($0) != true })
    guard let old = save.saverNote, old.trimmed != sent?.note else { return }
    if note.trimmed.isEmpty {
      note = old
    } else if note.trimmed != old.trimmed {
      noteToReplace = old
    }
  }

  /// Takes one account's save out of the form, for the next account.
  private func takeBack(_ save: OwnSave) {
    if note == save.saverNote { note = "" }
    tags.takeOff(save.tags)
    filledIn = nil
    noteToReplace = nil
  }

  private func accountChanged(_ change: Session.Change) {
    newest += 1
    problem = nil
    guard change == .signedIn else { return }
    known = .checking  // now, so that Save can't act on what was true of another account
    Task { await check() }
  }

  // MARK: Saving

  /// Makes the save, or changes the one there is. If that fails everything stays as it was, and
  /// nothing is sent again until this is called again.
  func save() async {
    guard canSave else { return }
    problem = nil
    phase = .sending
    switch known {
    case .saved(let save): await change(save)
    case .unsaved, .savedElsewhere:
      if unanswered == nil { await create() } else { await createUnlessItWorked() }
    case .checking, .unsure: break
    }
    if phase == .sending { phase = .writing }
  }

  private func create() async {
    let request = NewSaveRequest(
      url: link.url, browserTitle: link.title, tags: tags.chosen.isEmpty ? nil : tags.chosen,
      note: note.trimmed.isEmpty ? nil : note.trimmed)
    let did = session.account?.did
    do {
      try await session.send("POST", "/api/saves", body: request)
      phase = .done("Saved")
    } catch {
      // Without a sign-in the form says that instead.
      if session.isSignedIn { problem = error.localizedDescription }
      // These say that nothing was saved. Anything else may be about the answer alone.
      let refusals = ["invalid_request", "signed_out", "writes_not_allowed", "too_many_requests", "index_not_ready", "wrong_origin"]
      if let code = (error as? APIError)?.code, refusals.contains(code) { return }
      unanswered = (request, did)
    }
  }

  /// The last try had no clear answer, so look before making another.
  private func createUnlessItWorked() async {
    let asked = session.visit
    do {
      let saves = try await savesOfLink()
      guard asked == session.visit, let account = session.account else { return }
      settle(saves, of: account)
    } catch {
      guard asked == session.visit else { return }
      problem = "The last try may have worked, and Strandline couldn’t check. \(error.localizedDescription)"
      return
    }
    guard case .saved(let save) = known else { return await create() }
    if save.changes(note: note, tags: tags.chosen) == EditSaveRequest() { phase = .done("Already saved") }
  }

  private func change(_ save: OwnSave) async {
    let request = save.changes(note: note, tags: tags.chosen)
    guard request != EditSaveRequest() else {
      phase = .done("Already saved")
      return
    }
    do {
      try await session.send("PATCH", "/api/saves/\(save.rkey)", body: request)
      phase = .done("Changes saved")
    } catch {
      if session.isSignedIn { problem = error.localizedDescription }
      guard (error as? APIError)?.code == "not_found" else { return }
      // Removed somewhere else. What is in the form is now for a new save.
      filledIn = nil
      noteToReplace = nil
      workedAfterAll = false
      await check()
    }
  }
}
