import Foundation
import Observation

/// The signed-in account's saves: what is loaded, what the list is narrowed to, and changes to it.
///
/// Every load has a number, and only an answer to the newest is used. Narrowing the list, changing a
/// save and signing out all start a new one, so a late answer can't bring back what they replaced.
@Observable
final class SavesList {
  /// What the list is narrowed to. A save must fit all of it.
  struct Narrowing: Equatable {
    var search = ""
    var tag: String?
    var domain: String?

    var query: [String: String] {
      var query: [String: String] = [:]
      if !search.isEmpty { query["q"] = search }
      query["tag"] = tag
      query["domain"] = domain
      return query
    }
  }

  /// How long to wait for things. Tests wait less.
  struct Pauses {
    /// For another key, before searching.
    var typing = Duration.milliseconds(300)
    /// Before asking again for titles that weren't ready.
    var titles = Duration.milliseconds(1500)
    /// Before asking again while the server reads saves from the network.
    var rebuild = Duration.seconds(5)
  }

  /// Nil until what the list is narrowed to has been loaded once.
  private(set) var saves: [OwnSave]?
  /// The account's tags, the most used first.
  private(set) var tags: [TagCount] = []
  private(set) var narrowing = Narrowing()
  private(set) var problem: String?
  /// Why the last page asked for didn't come.
  private(set) var moreProblem: String?

  /// What is in the search box. The list follows once typing pauses, or at once when it is cleared.
  var text = "" {
    didSet { if text != oldValue { settleSearch() } }
  }

  /// The open editor, if there is one.
  var editing: SaveEdit?
  /// The save whose editor is about to open.
  private(set) var opening: OwnSave.ID?
  private(set) var notOpened: (save: OwnSave.ID, message: String)?

  /// The save last asked about removing from the list, without the editor. Kept after the answer, so
  /// that the words don't vanish before the alert does, and for the reason if it can't be removed.
  private(set) var removal: SaveEdit?
  var isAskingToRemove = false

  var hasMore: Bool { pages?.last?.cursor != nil }
  var isLoadingMore: Bool { isLoading && wanted > (pages?.count ?? wanted) }

  private var pages: [SavesResponse]? {
    didSet {
      var seen = Set<OwnSave.ID>()
      saves = pages?.flatMap(\.saves).filter { seen.insert($0.id).inserted }
    }
  }
  /// How many pages to have once loading ends.
  private var wanted = 1
  private var isLoading = false

  private let session: Session
  private let pauses: Pauses
  @ObservationIgnored private var isShown = false
  /// The number of the newest load, and of the newest request for tags.
  @ObservationIgnored private var newest = 0
  @ObservationIgnored private var newestTags = 0
  /// Goes up when someone signs in or out.
  @ObservationIgnored private var visit = 0
  @ObservationIgnored private var loading: Task<Void, Never>?
  @ObservationIgnored private var askingAgain: Task<Void, Never>?
  @ObservationIgnored private var typing: Task<Void, Never>?

  init(session: Session, pauses: Pauses = Pauses()) {
    self.session = session
    self.pauses = pauses
    session.onChange { [weak self] in self?.accountChanged($0) }
  }

  // MARK: Showing

  /// Call when the list comes into view.
  func appear() {
    isShown = true
    if session.isSignedIn { reload() }
  }

  /// Call when the app comes back to the front. The list may have been in view all along.
  func comeBack() {
    if isShown, session.isSignedIn { reload() }
  }

  /// Call when it goes out of view. Nobody is waiting for titles then.
  func disappear() {
    isShown = false
    askingAgain?.cancel()
  }

  /// Loads everything again, and returns when it is in.
  func refresh() async {
    await session.refresh()
    guard session.isSignedIn else { return }
    let (saves, tags) = reload()
    await saves.value
    await tags.value
  }

  func showMore() {
    guard let pages, hasMore, !isLoadingMore else { return }
    moreProblem = nil
    wanted = pages.count + 1
    // If everything is being loaded again, the pages here may be about to change. Start that over.
    load(keeping: isLoading ? [] : pages)
  }

  // MARK: Narrowing

  /// Narrows the list to a tag, or stops when it is nil.
  func pick(tag: String?) {
    var new = narrowing
    new.tag = tag
    narrow(to: new)
  }

  func pick(domain: String?) {
    var new = narrowing
    new.domain = domain
    narrow(to: new)
  }

  func showAll() {
    text = ""
    narrow(to: Narrowing())
  }

  private func settleSearch() {
    typing?.cancel()
    let search = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if search.isEmpty { return narrow(search: "") }
    typing = Task {
      try? await Task.sleep(for: pauses.typing)
      if !Task.isCancelled { narrow(search: search) }
    }
  }

  private func narrow(search: String) {
    var new = narrowing
    new.search = search
    narrow(to: new)
  }

  private func narrow(to new: Narrowing) {
    guard new != narrowing else { return }
    narrowing = new
    // These saves aren't an answer to the new question, so don't show them under it.
    pages = nil
    problem = nil
    moreProblem = nil
    wanted = 1
    if session.isSignedIn { load() }
  }

  // MARK: Loading

  @discardableResult
  private func reload() -> (saves: Task<Void, Never>, tags: Task<Void, Never>) {
    (load(), loadTags())
  }

  /// Loads pages until there are as many as `wanted`, starting after those in `kept`.
  @discardableResult
  private func load(keeping kept: [SavesResponse] = []) -> Task<Void, Never> {
    loading?.cancel()
    askingAgain?.cancel()
    newest += 1
    isLoading = true
    let task = Task { [newest, narrowing, wanted] in
      await load(newest, narrowing, upTo: wanted, keeping: kept)
    }
    loading = task
    return task
  }

  private func load(_ number: Int, _ narrowing: Narrowing, upTo wanted: Int, keeping kept: [SavesResponse]) async {
    var loaded = kept
    do {
      repeat {
        // Signing out also starts a new number, so this never asks as the wrong account.
        guard number == newest else { return }
        var query = narrowing.query
        query["cursor"] = loaded.last?.cursor
        let page: SavesResponse = try await session.get("/api/saves", query: query)
        loaded.append(page)
      } while loaded.count < wanted && loaded.last?.cursor != nil
      guard number == newest else { return }
      pages = loaded
      problem = nil
      askAgainForTitles()
    } catch {
      guard number == newest else { return }
      if kept.isEmpty { problem = error.localizedDescription } else { moreProblem = error.localizedDescription }
      if (error as? APIError)?.code == "index_not_ready" {
        askAgain(after: pauses.rebuild)
      } else if !kept.isEmpty {
        askAgainForTitles()
      }
    }
    isLoading = false
    self.wanted = max(pages?.count ?? 1, 1)
  }

  private func askAgainForTitles() {
    if pages?.contains(where: \.titlesPending) == true { askAgain(after: pauses.titles) }
  }

  private func askAgain(after pause: Duration) {
    guard isShown else { return }
    askingAgain = Task {
      try? await Task.sleep(for: pause)
      if !Task.isCancelled { load() }
    }
  }

  /// Without an answer the tags stay as they were. They only help to find things.
  private func loadTags() -> Task<Void, Never> {
    newestTags += 1
    return Task { [newestTags] in
      guard newestTags == self.newestTags, let answer: TagsResponse = try? await session.get("/api/tags") else { return }
      if newestTags == self.newestTags { tags = answer.tags }
    }
  }

  private func accountChanged(_ change: Session.Change) {
    visit += 1
    newest += 1
    newestTags += 1
    for task in [loading, askingAgain, typing] { task?.cancel() }
    narrowing = Narrowing()
    text = ""
    pages = nil
    tags = []
    problem = nil
    moreProblem = nil
    wanted = 1
    isLoading = false
    opening = nil
    notOpened = nil
    removal = nil
    isAskingToRemove = false
    // If the server ended the sign-in, someone may be in the middle of a note. They can sign in again
    // from the editor and still save it.
    if change == .signedOut { editing = nil }
    if change == .signedIn, isShown { reload() }
  }

  // MARK: Changing a save

  /// Whether to offer to edit or remove a save. False until the server has said what the account can do.
  func canChange(_ save: OwnSave) -> Bool {
    session.account?.canWrite == true && save.isFromStrandlinesSource
  }

  /// Whether the list itself is opening or removing a save. It does one at a time.
  var isWorking: Bool { opening != nil || removal?.isBusy == true }

  func isWorking(on save: OwnSave) -> Bool {
    opening == save.id || (removal?.isBusy == true && removal?.save.id == save.id)
  }

  /// Why the last thing asked of a save, from the list, didn't happen.
  func problem(with save: OwnSave) -> String? {
    if let notOpened, notOpened.save == save.id { return notOpened.message }
    return removal?.save.id == save.id ? removal?.problem : nil
  }

  /// Opens the editor with the save as it is now. Another app may have changed it since the list was
  /// loaded, and saving tags replaces them all.
  func edit(_ save: OwnSave) async {
    guard !isWorking, !isAskingToRemove, editing == nil, canChange(save), let account = session.account else { return }
    let asked = visit
    opening = save.id
    notOpened = nil
    removal = nil
    do {
      async let suggested: TagsResponse? = try? session.get("/api/tags", query: ["url": save.url])
      let latest = try await find(save)
      let tags = await suggested?.tags
      guard asked == visit else { return }
      if let latest {
        editing = SaveEdit(latest, of: account, allTags: tags ?? self.tags)
      } else {
        notOpened = (save.id, "This save no longer exists")
        reload()
      }
    } catch {
      guard asked == visit else { return }
      notOpened = (save.id, error.localizedDescription)
    }
    opening = nil
  }

  private func find(_ save: OwnSave) async throws -> OwnSave? {
    let asked = visit
    var cursor: String?
    repeat {
      var query = ["url": save.url]
      query["cursor"] = cursor
      let page: SavesResponse = try await session.get("/api/saves", query: query)
      if let found = page.saves.first(where: { $0.id == save.id }) { return found }
      cursor = page.cursor
    } while cursor != nil && asked == visit
    return nil
  }

  /// Saves what was changed in the editor, and closes it. If that fails it stays open and says why.
  func finish(_ edit: SaveEdit) async {
    guard !edit.isBusy else { return }
    guard edit.isChanged else {
      editing = nil
      return
    }
    let request = edit.request
    guard await write(edit, "PATCH", body: request) else { return }
    changePages { save in
      guard save.id == edit.save.id else { return save }
      var changed = save
      if let title = request.title { changed.saverTitle = title.isEmpty ? nil : title }
      if let description = request.description { changed.saverDescription = description.isEmpty ? nil : description }
      if let note = request.note { changed.saverNote = note.isEmpty ? nil : note }
      if let tags = request.tags { changed.tags = tags }
      if let tag = narrowing.tag, !changed.tags.contains(tag) { return nil }
      return changed
    }
    close(edit)
  }

  /// Asks whether to remove a save, without opening the editor. If the answer is yes, call `remove`
  /// with `removal`.
  func askToRemove(_ save: OwnSave) {
    guard !isWorking, !isAskingToRemove, editing == nil, canChange(save), let account = session.account else { return }
    notOpened = nil
    removal = SaveEdit(save, of: account, allTags: [])
    isAskingToRemove = true
  }

  /// Removes a save, and closes the editor if it is open there. If that fails, the edit has the reason.
  func remove(_ edit: SaveEdit) async {
    guard !edit.isBusy, await write(edit, "DELETE") else { return }
    changePages { $0.id == edit.save.id ? nil : $0 }
    close(edit)
  }

  private func close(_ edit: SaveEdit) {
    if editing === edit { editing = nil }
    if session.isSignedIn { reload() }
  }

  /// Shows a change at once, in case loading the list again fails. That is still needed, as only the
  /// server knows whether the save fits a search.
  private func changePages(_ change: (OwnSave) -> OwnSave?) {
    pages = pages?.map { page in
      var changed = page
      changed.saves = page.saves.compactMap(change)
      return changed
    }
  }

  /// Returns whether it worked. If not, the edit has the reason.
  private func write(_ edit: SaveEdit, _ method: String, body: EditSaveRequest? = nil) async -> Bool {
    edit.isBusy = true
    edit.problem = nil
    defer { edit.isBusy = false }
    // Someone can sign in again with the editor open, and that can be to another account.
    if session.isSignedIn, session.account == nil { await session.refresh() }
    guard let account = session.account else {
      edit.problem = session.isSignedIn ? "Couldn’t reach Strandline. Check your connection, then try again." : "Your sign-in has ended. Sign in again."
      return false
    }
    guard account.did == edit.account.did else {
      edit.problem = "This save belongs to \(edit.account.name), and you’re signed in as \(account.name)."
      return false
    }
    do {
      try await session.send(method, "/api/saves/\(edit.save.rkey)", body: body)
      return true
    } catch {
      edit.problem = error.localizedDescription
      // Part of it may have been saved, or all of it if only the answer was lost.
      if session.isSignedIn { reload() }
      return false
    }
  }
}
