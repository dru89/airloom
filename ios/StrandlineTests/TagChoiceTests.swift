import Testing

@testable import Strandline

/// The tags that come in after someone has started. `SaveEditTests` covers the rest.
struct TagChoiceTests {
  private func counts(_ names: [String]) -> [TagCount] { names.map { TagCount(name: $0, count: 1) } }

  @Test func lateTagsKeepWhatWasChosen() {
    let tags = TagChoice()
    tags.typed = "design, new"
    tags.addTyped()
    tags.toggle("new")
    tags.typed = "bi"
    tags.learn(counts(["Design", "birds", "maps"]))
    #expect(tags.chosen == ["Design"])  // as it is spelled elsewhere
    #expect(tags.typed == "bi" && tags.shown == ["birds", "Design"])
    tags.typed = ""
    #expect(tags.shown == ["Design", "new", "birds", "maps"])
  }

  @Test func aLateSavesTagsJoinThoseChosen() {
    let tags = TagChoice()
    tags.typed = "READING, mine"
    tags.addTyped()
    tags.add(saved: ["beach", "Reading"])
    tags.learn(counts(["reading", "Reading", "beach"]))
    #expect(tags.chosen == ["beach", "Reading", "mine"])
  }

  @Test func aSavesOwnSpellingStays() {
    let tags = TagChoice(["Reading"], known: counts(["reading"]))
    #expect(tags.chosen == ["Reading"])
  }
}
