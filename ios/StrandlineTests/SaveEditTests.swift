import Foundation
import Testing

@testable import Strandline

struct SaveEditTests {
  private let account = Account(did: "did:plc:a", handle: "a.example.com", canWrite: true, avatarUrl: nil)

  private func save(
    url: String = "https://example.com/a", tags: [String] = [], savedAt: String = "2026-12-30T10:00:00.000Z", title: String? = nil,
    description: String? = nil, note: String? = nil
  ) -> OwnSave {
    OwnSave(
      rkey: "a", source: "community", url: url, tags: tags, savedAt: savedAt, saverTitle: title, saverDescription: description, saverNote: note,
      pageTitle: nil)
  }

  private func edit(_ save: OwnSave, tags: [String] = []) -> SaveEdit {
    SaveEdit(save, of: account, allTags: tags.map { TagCount(name: $0, count: 1) })
  }

  // MARK: What is sent

  @Test func leavesOutWhatStaysTheSame() throws {
    let edit = edit(save(tags: ["x", "y"], title: "Title ", description: "About", note: "Note"))
    edit.title = "Title"  // only a space went
    edit.tags.toggle("x")
    edit.tags.toggle("x")  // off and on again, so now it is last
    #expect(!edit.isChanged && !edit.wouldLose)
    edit.description = "  "
    #expect(edit.request == EditSaveRequest(description: ""))
    #expect(String(decoding: try JSONEncoder().encode(edit.request), as: UTF8.self) == #"{"description":""}"#)
  }

  @Test func aTagLeftInTheBoxIsNotSentButWouldBeLost() {
    let edit = edit(save())
    edit.tags.typed = "half"
    #expect(!edit.isChanged && edit.wouldLose)
  }

  @Test func saysWhatIsRemovedToo() {
    #expect(edit(save()).removedToo == nil)
    #expect(edit(save(tags: ["x"])).removedToo == "tag")
    #expect(edit(save(tags: ["x", "y"], title: "T", note: "N")).removedToo == "note, title, and tags")
  }

  // MARK: Tags

  @Test func usesATagAsItIsAlreadySpelled() {
    let edit = edit(save(tags: ["Reading"]), tags: ["Design", "maps"])
    edit.tags.typed = "design, READING, New, new,, "
    edit.tags.addTyped()
    #expect(edit.tags.chosen == ["Reading", "Design", "New"])
    #expect(edit.tags.typed.isEmpty)
  }

  @Test func prefersTheSpellingThatWasTyped() {
    let edit = edit(save(), tags: ["Design", "design"])
    edit.tags.typed = "design"
    edit.tags.addTyped()
    #expect(edit.tags.chosen == ["design"])
  }

  @Test func typingFindsTags() {
    let edit = edit(save(tags: ["beach"]), tags: ["beach", "Birds", "songbirds", "maps"])
    #expect(edit.tags.shown == ["beach", "Birds", "songbirds", "maps"])
    edit.tags.typed = "bird"
    #expect(edit.tags.shown == ["Birds", "songbirds", "beach"])
    #expect(edit.tags.addable == "bird")
    edit.tags.typed = "birds "
    #expect(edit.tags.addable == nil)
    edit.tags.toggle("Birds")
    #expect(edit.tags.chosen == ["beach", "Birds"] && edit.tags.typed.isEmpty)
  }

  @Test func showsEightTagsAndCountsTheRest() {
    let edit = edit(save(tags: ["mine"]), tags: (1...20).map { "tag\($0)" } + ["mine"])
    #expect(edit.tags.shown.count == 8 && edit.tags.hiddenCount == 13)
    edit.tags.typed = "tag"
    #expect(edit.tags.shown.count == 7 && edit.tags.hiddenCount == 14)
  }

  // MARK: Links and dates

  @Test(arguments: [
    ("https://example.com/a?b=c#d", true), ("HTTP://example.com", true), ("javascript:alert(1)", false), ("tel:123", false), ("file:///etc/hosts", false),
    ("https:", false), ("", false),
  ])
  func opensOnlyWebPages(url: String, isOpened: Bool) {
    #expect(save(url: url).page?.absoluteString == (isOpened ? url : nil))
  }

  @Test(arguments: [
    ("https://www.Example.com:8080/a", "example.com"), ("https://www.com", "www.com"), ("https://a.example.com", "a.example.com"), ("mailto:a@example.com", nil),
  ])
  func namesTheDomainAsTheServerDoes(url: String, domain: String?) {
    #expect(save(url: url).domain == domain)
  }

  @Test func opensTheSamePageOnSemble() {
    #expect(save(url: "https://example.com/?a=1&b=c+d").pageOnSemble.absoluteString == "https://semble.so/url?id=https://example.com/?a%3D1%26b%3Dc%2Bd")
  }

  @Test func groupsByPeriod() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let now = try Date("2027-02-20T12:00:00Z", strategy: .iso8601)
    let times = ["2027-02-20T01:00:00.000Z", "2027-02-19T23:00:00.000Z", "2027-02-14T12:00:00.000Z", "2027-02-02T12:00:00.000Z", "2027-01-31T12:00:00.000Z", "2026-12-31T12:00:00.000Z"]
    let periods = SavePeriod.group(times.map { save(savedAt: $0) }, now: now, calendar: calendar)
    #expect(periods.map(\.name) == ["Today", "Past week", "Earlier in February", "January", "December 2026"])
    #expect(periods.map(\.saves.count) == [1, 2, 1, 1, 1])
  }
}
