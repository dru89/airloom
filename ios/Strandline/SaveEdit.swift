import Foundation
import Observation

/// A save being edited: what was typed, the tags to choose from, and what to send.
@Observable
final class SaveEdit: Identifiable {
  /// How many tags to show at once, though every chosen one shows, with at least a few others.
  private static let tagsShown = 8
  private static let othersShown = 4

  /// The save as it was when the editor opened.
  let save: OwnSave
  /// Whose save it is.
  let account: Account

  var title: String
  var description: String
  var note: String
  private(set) var tags: [String]
  /// What is in the tag box. It isn't a tag until it is added, as it may only be a search.
  var newTag = ""

  var isBusy = false
  var problem: String?

  /// The tags to show when nothing is typed. One that is taken off stays, so it can be put back.
  private(set) var offered: [String]
  private let allTags: [TagCount]

  init(_ save: OwnSave, of account: Account, allTags: [TagCount]) {
    self.save = save
    self.account = account
    self.allTags = allTags
    title = save.saverTitle ?? ""
    description = save.saverDescription ?? ""
    note = save.saverNote ?? ""
    tags = save.uniqueTags
    let others = allTags.map(\.name).filter { !save.tags.contains($0) }
    offered = save.uniqueTags + others.prefix(Self.room(beside: save.uniqueTags))
  }

  // MARK: What changed

  /// Only what changed, so that a field another app has since written isn't put back.
  var request: EditSaveRequest {
    func changed(_ text: String, from old: String?) -> String? {
      text.trimmed == (old ?? "").trimmed ? nil : text.trimmed
    }
    return EditSaveRequest(
      title: changed(title, from: save.saverTitle),
      description: changed(description, from: save.saverDescription),
      note: changed(note, from: save.saverNote),
      tags: Set(tags) == Set(save.tags) ? nil : tags)
  }

  var isChanged: Bool { request != EditSaveRequest() }

  /// Whether closing the editor would lose something, including a tag that was typed and not added.
  var wouldLose: Bool { isChanged || !newTag.trimmed.isEmpty }

  /// What goes with the save, and wouldn't come back by saving the link again.
  var removedToo: String? {
    var words: [String] = []
    if save.saverNote != nil { words.append("note") }
    if save.saverTitle != nil { words.append("title") }
    if save.saverDescription != nil { words.append("description") }
    if !save.tags.isEmpty { words.append(save.tags.count > 1 ? "tags" : "tag") }
    return words.isEmpty ? nil : words.formatted(.list(type: .and).locale(Locale(identifier: "en_US")))
  }

  // MARK: Tags

  /// The tags to show for what is typed, or those on offer.
  var shownTags: [String] {
    // The last place is for adding what was typed.
    isFinding ? Array(matches.prefix(Self.room(beside: tags) - 1)) + tags : offered
  }

  var hiddenTags: Int {
    isFinding ? max(matches.count - (Self.room(beside: tags) - 1), 0) : everyTag.count - offered.count
  }

  /// What was typed, if it isn't a tag yet.
  var addable: String? {
    isFinding && existing(newTag.trimmed) == nil ? newTag.trimmed : nil
  }

  func count(of tag: String) -> Int? {
    allTags.first { $0.name == tag }?.count
  }

  func toggle(_ tag: String) {
    if tags.contains(tag) {
      tags.removeAll { $0 == tag }
    } else {
      choose([tag])  // what was typed was to find this
    }
  }

  /// Adds what was typed. Commas separate tags.
  func addTyped() {
    choose(newTag.split(separator: ",").map { String($0).trimmed }.filter { !$0.isEmpty }.map { existing($0) ?? $0 })
  }

  private func choose(_ names: [String]) {
    for name in names {
      // Two that differ only in case can be typed at once, before either is a tag.
      let tag = existing(name) ?? name
      if !tags.contains(tag) { tags.append(tag) }
      if !offered.contains(tag) { offered.append(tag) }
    }
    newTag = ""
  }

  private var isFinding: Bool { !newTag.trimmed.isEmpty }

  private var everyTag: [String] {
    offered + allTags.map(\.name).filter { !offered.contains($0) }
  }

  private var matches: [String] {
    let typed = newTag.trimmed.lowercased()
    return everyTag.filter { !tags.contains($0) && $0.lowercased().contains(typed) }
  }

  /// The tag as it is already written elsewhere, so that "Design" doesn't become a second "design".
  private func existing(_ name: String) -> String? {
    everyTag.first { $0 == name } ?? everyTag.first { $0.lowercased() == name.lowercased() }
  }

  private static func room(beside chosen: [String]) -> Int {
    max(tagsShown - chosen.count, othersShown)
  }
}

extension String {
  fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
