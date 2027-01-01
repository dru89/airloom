import Foundation
import Observation

/// A save being edited: what was typed, and what to send.
@Observable
final class SaveEdit: Identifiable {
  /// The save as it was when the editor opened.
  let save: OwnSave
  /// Whose save it is.
  let account: Account

  var title: String
  var description: String
  var note: String
  let tags: TagChoice

  var isBusy = false
  var problem: String?

  init(_ save: OwnSave, of account: Account, allTags: [TagCount]) {
    self.save = save
    self.account = account
    title = save.saverTitle ?? ""
    description = save.saverDescription ?? ""
    note = save.saverNote ?? ""
    tags = TagChoice(save.uniqueTags, known: allTags)
  }

  // MARK: What changed

  var request: EditSaveRequest {
    save.changes(title: title, description: description, note: note, tags: tags.chosen)
  }

  var isChanged: Bool { request != EditSaveRequest() }

  /// Whether closing the editor would lose something, including a tag that was typed and not added.
  var wouldLose: Bool { isChanged || tags.isFinding }

  /// What to say when asking whether to remove the save: what goes with it, and wouldn't come back by
  /// saving the link again.
  var removalWarning: String? { removedToo.map { "This also deletes your \($0)." } }

  var removedToo: String? {
    var words: [String] = []
    if save.saverNote != nil { words.append("note") }
    if save.saverTitle != nil { words.append("title") }
    if save.saverDescription != nil { words.append("description") }
    if !save.tags.isEmpty { words.append(save.tags.count > 1 ? "tags" : "tag") }
    return words.isEmpty ? nil : words.formatted(.list(type: .and).locale(Locale(identifier: "en_US")))
  }
}
