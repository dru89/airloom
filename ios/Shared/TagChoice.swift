import Foundation
import Observation

/// The tags being put on a save: those chosen, those on offer, and what is typed to find more.
@Observable
final class TagChoice {
  /// How many tags to show at once, though every chosen one shows, with at least a few others.
  private static let tagsShown = 8
  private static let othersShown = 4

  private(set) var chosen: [String]
  /// What is in the tag box. It isn't a tag until it is added, as it may only be a search.
  var typed = ""

  /// The tags to show when nothing is typed. One that is taken off stays, so it can be put back.
  private(set) var offered: [String]
  private var known: [TagCount] = []
  /// Those the save came with, which keep their spelling.
  private var saved: [String]

  init(_ chosen: [String] = [], known: [TagCount] = []) {
    self.chosen = chosen
    offered = chosen
    saved = chosen
    learn(known)
  }

  /// Takes in the account's tags. They can arrive after someone has started choosing.
  func learn(_ tags: [TagCount]) {
    // A tag added before its usual spelling was known becomes that one, and not a second tag.
    func usual(_ name: String) -> String {
      let names = tags.map(\.name)
      return names.contains(name) || saved.contains(name) ? name : names.first { $0.lowercased() == name.lowercased() } ?? name
    }
    chosen = chosen.map(usual).unique
    known = tags
    offered = offered.map(usual).unique
    offered += tags.map(\.name).filter { !offered.contains($0) }.prefix(Self.room(beside: offered))
  }

  /// Puts tags that a save already has ahead of those chosen here.
  func add(saved tags: [String]) {
    let same = chosen.filter { mine in !tags.contains(mine) && tags.contains { $0.lowercased() == mine.lowercased() } }
    saved += tags
    chosen = (tags + chosen).unique.filter { !same.contains($0) }
    offered = (chosen + offered).unique.filter { !same.contains($0) }
  }

  func takeOff(_ tags: [String]) {
    chosen.removeAll(where: tags.contains)
  }

  // MARK: Showing

  /// The tags to show for what is typed, or those on offer.
  var shown: [String] {
    // The last place is for adding what was typed.
    isFinding ? Array(matches.prefix(Self.room(beside: chosen) - 1)) + chosen : offered
  }

  var hiddenCount: Int {
    isFinding ? max(matches.count - (Self.room(beside: chosen) - 1), 0) : everyTag.count - offered.count
  }

  /// What was typed, if it isn't a tag yet.
  var addable: String? {
    isFinding && existing(typed.trimmed) == nil ? typed.trimmed : nil
  }

  /// Whether something is typed that hasn't been added.
  var isFinding: Bool { !typed.trimmed.isEmpty }

  func count(of tag: String) -> Int? {
    known.first { $0.name == tag }?.count
  }

  // MARK: Choosing

  func toggle(_ tag: String) {
    if chosen.contains(tag) {
      takeOff([tag])
    } else {
      choose([tag])  // what was typed was to find this
    }
  }

  /// Adds what was typed. Commas separate tags.
  func addTyped() {
    choose(typed.split(separator: ",").map { String($0).trimmed }.filter { !$0.isEmpty }.map { existing($0) ?? $0 })
  }

  private func choose(_ names: [String]) {
    for name in names {
      // Two that differ only in case can be typed at once, before either is a tag.
      let tag = existing(name) ?? name
      if !chosen.contains(tag) { chosen.append(tag) }
      if !offered.contains(tag) { offered.append(tag) }
    }
    typed = ""
  }

  private var everyTag: [String] {
    offered + known.map(\.name).filter { !offered.contains($0) }
  }

  private var matches: [String] {
    let sought = typed.trimmed.lowercased()
    return everyTag.filter { !chosen.contains($0) && $0.lowercased().contains(sought) }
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
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

extension [String] {
  /// Each once, where it first was.
  var unique: [String] {
    var seen = Set<String>()
    return filter { seen.insert($0).inserted }
  }
}
