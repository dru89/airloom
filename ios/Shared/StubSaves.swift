#if DEBUG
  import Foundation
  import Synchronization

  /// The made-up saves of `StubServer`'s account. Changes to them last until the app quits.
  nonisolated final class StubSaves: Sendable {
    private struct Save: Encodable {
      var rkey: String
      var source = "community"
      var url: String
      var tags: [String] = []
      var savedAt: String
      var saverTitle: String?
      var saverDescription: String?
      var saverNote: String?
      var pageTitle: String?
    }

    private struct New: Decodable {
      let url: String
      let browserTitle: String?
      let note: String?
      let tags: [String]?
    }

    private struct Edit: Decodable {
      let title: String?
      let description: String?
      let note: String?
      let tags: [String]?
    }

    private struct SavesAnswer: Encodable {
      let saves: [Save]
      let cursor: String?
      let titlesPending: Bool
    }

    private struct TagsAnswer: Encodable {
      struct Tag: Encodable {
        let name: String
        let count: Int
      }
      let tags: [Tag]
    }

    private static let pageSize = 50

    private let saves: Mutex<[Save]>
    /// How many times the list was asked for. One title is late, and comes with the third answer.
    private let asked = Mutex(0)

    init(isEmpty: Bool) {
      saves = Mutex(isEmpty ? [] : Self.examples())
    }

    func isFirstRequest() -> Bool {
      asked.withLock { count in
        count += 1
        return count == 1
      }
    }

    func respond(to request: URLRequest, _ body: Data) throws -> (status: Int, body: String) {
      let url = request.url!
      let query = Dictionary(
        (URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { $1 })
      if url.path() == "/api/tags" { return (200, try json(tags())) }
      switch request.httpMethod {
      case "POST":
        return try create(JSONDecoder().decode(New.self, from: body))
      case "PATCH":
        return edit(url.lastPathComponent, try JSONDecoder().decode(Edit.self, from: body))
      case "DELETE":
        return remove(url.lastPathComponent)
      default:
        return (200, try json(list(query)))
      }
    }

    private func list(_ query: [String: String]) -> SavesAnswer {
      let isTitleReady = asked.withLock { count in
        count += 1
        return count > 2
      }
      let words = (query["q"] ?? "").lowercased().split(separator: " ")
      let found = saves.withLock { $0 }.filter { save in
        let text = ([save.url, save.saverTitle, save.pageTitle, save.saverNote, save.saverDescription].compactMap(\.self) + save.tags)
          .joined(separator: " ").lowercased()
        return words.allSatisfy { text.contains($0) }
          && (query["tag"].map(save.tags.contains) ?? true)
          && (query["domain"].map { URL(string: save.url)?.host() == $0 } ?? true)
          && (query["url"].map { Self.withoutScenario($0) == save.url } ?? true)
          && (query["cursor"].map { save.savedAt < $0 } ?? true)
      }
      var page = Array(found.prefix(Self.pageSize))
      var isPending = false
      for index in page.indices where page[index].rkey == "late" && !isTitleReady {
        page[index].pageTitle = nil
        isPending = true
      }
      return SavesAnswer(saves: page, cursor: found.count > page.count ? page.last?.savedAt : nil, titlesPending: isPending)
    }

    private func tags() -> TagsAnswer {
      var counts: [String: Int] = [:]
      for save in saves.withLock({ $0 }) where save.source == "community" {
        for tag in save.tags { counts[tag, default: 0] += 1 }
      }
      return TagsAnswer(tags: counts.sorted { ($1.value, $0.key) < ($0.value, $1.key) }.map { .init(name: $0.key, count: $0.value) })
    }

    /// Fails if the note says "fail". If it says "lost" the save is made, but no answer comes. No page
    /// can be read here, so the browser's title always becomes the saver's.
    private func create(_ new: New) throws -> (status: Int, body: String) {
      if new.note?.contains("fail") == true {
        return (502, #"{"error":"upstream_failed","message":"Your account’s server didn’t accept that. Try again in a moment."}"#)
      }
      let time = Date.now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
      saves.withLock {
        $0.insert(
          Save(
            rkey: "new-\($0.count)", url: Self.withoutScenario(new.url), tags: new.tags ?? [], savedAt: time, saverTitle: new.browserTitle,
            saverNote: new.note), at: 0)
      }
      if new.note?.contains("lost") == true { throw URLError(.timedOut) }
      return (201, #"{"rkey":"new"}"#)
    }

    /// The share extension is told its scenario in the link itself.
    private static func withoutScenario(_ url: String) -> String {
      url.replacing(/[?&]stub=[^&#]*/, with: "")
    }

    private func edit(_ rkey: String, _ edit: Edit) -> (status: Int, body: String) {
      if edit.note?.contains("fail") == true {
        return (502, #"{"error":"upstream_failed","message":"Your account’s server didn’t answer. Try again in a moment."}"#)
      }
      return saves.withLock { saves in
        guard let index = saves.firstIndex(where: { $0.source == "community" && $0.rkey == rkey }) else {
          return (404, #"{"error":"not_found","message":"This save no longer exists"}"#)
        }
        func set(_ field: WritableKeyPath<Save, String?>, _ text: String?) {
          if let text { saves[index][keyPath: field] = text.isEmpty ? nil : text }
        }
        set(\.saverTitle, edit.title)
        set(\.saverDescription, edit.description)
        set(\.saverNote, edit.note)
        if let tags = edit.tags { saves[index].tags = tags }
        return (204, "")
      }
    }

    private func remove(_ rkey: String) -> (status: Int, body: String) {
      saves.withLock { saves in
        guard let index = saves.firstIndex(where: { $0.source == "community" && $0.rkey == rkey }) else { return (204, "") }
        if saves[index].tags.contains("fail") {
          return (502, #"{"error":"upstream_failed","message":"Your account’s server didn’t answer. Try again in a moment."}"#)
        }
        saves.remove(at: index)
        return (204, "")
      }
    }

    private func json(_ answer: some Encodable) throws -> String {
      String(decoding: try JSONEncoder().encode(answer), as: UTF8.self)
    }

    private static func examples() -> [Save] {
      /// Each save is a little older than the one before, so that no two share a time.
      func time(daysAgo days: Double) -> String {
        Date.now.addingTimeInterval(-days * 24 * 3600 - 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
      }
      var saves = [
        Save(
          rkey: "tides", url: "https://example.com/tides", tags: ["beach", "Science"], savedAt: time(daysAgo: 0),
          saverNote: "The diagram halfway down explains neap tides better than anything else I’ve read.",
          pageTitle: "How tides leave lines on a beach"),
        Save(rkey: "late", url: "https://example.org/birds", tags: ["birds"], savedAt: time(daysAgo: 0.01), pageTitle: "Birds that feed along the strandline"),
        // The same link again, and a key that the other source uses too.
        Save(rkey: "twin", url: "https://example.com/tides", savedAt: time(daysAgo: 1), pageTitle: "How tides leave lines on a beach"),
        Save(
          rkey: "twin", source: "semble", url: "https://example.net/shells?size=small&sort=a+b", savedAt: time(daysAgo: 2),
          saverNote: "For the walk in spring", pageTitle: "A field guide to small shells"),
        Save(
          rkey: "long",
          url: "https://a-rather-long-name-for-a-web-site.example.com/2026/12/an/address/that/goes/on/for/quite/some/time/and/then/some/more.html",
          tags: ["a tag that is long enough that it has to wrap onto a second line on a phone", "beach", "birds", "reading", "Science", "winter", "long reads", "maps"],
          savedAt: time(daysAgo: 3),
          saverTitle: "Everything I could find about why seaweed, driftwood and the occasional message in a bottle end up in the same place, and what that says about currents",
          saverDescription:
            "An essay in nine parts about the line that the sea leaves behind. It covers the moon, the slope of the beach, storms, and the people who walk along it every morning to see what has arrived.",
          saverNote:
            "Long, but worth it.\n\nPart four has the best explanation of longshore drift. I want to come back to the maps in part seven, and to the list of sources at the end, which has three books I haven’t read. Ask at the library whether they have them, since two are out of print and the third costs more than I want to pay for a paperback about sand."),
        Save(rkey: "untitled", url: "https://www.example.org/notes/2026", savedAt: time(daysAgo: 4)),
      ]
      let subjects = ["Driftwood", "Sea glass", "Kelp", "Sand dunes", "Tide pools", "Lighthouses", "Storms", "Harbours"]
      for number in 1...60 {
        let subject = subjects[number % subjects.count]
        saves.append(
          Save(
            rkey: "old-\(number)", url: "https://\(number % 3 == 0 ? "example.org" : "example.com")/links/\(number)",
            tags: number % 4 == 0 ? ["reading"] : number == 7 ? ["once"] : [], savedAt: time(daysAgo: 6 + Double(number) * 1.5),
            pageTitle: "\(subject), part \(number)"))
      }
      return saves
    }
  }
#endif
