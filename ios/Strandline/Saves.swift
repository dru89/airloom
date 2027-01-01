import Foundation

// The parts of the types in `shared/api.ts` about the signed-in account's own saves.

struct OwnSave: Decodable, Equatable, Identifiable {
  /// Two saves can have the same URL, and two sources can use the same key.
  struct ID: Hashable {
    let source: String
    let rkey: String
  }

  let rkey: String
  /// `community` or `semble`. Kept as text, so that a new one doesn't make the whole list unreadable.
  let source: String
  let url: String
  /// An app can write one twice. `uniqueTags` has each once.
  var tags: [String]
  /// ISO 8601, UTC.
  let savedAt: String
  var saverTitle: String?
  var saverDescription: String?
  var saverNote: String?
  let pageTitle: String?

  var id: ID { ID(source: source, rkey: rkey) }
  var title: String { saverTitle ?? pageTitle ?? addressWithoutScheme }

  var uniqueTags: [String] {
    var seen = Set<String>()
    return tags.filter { seen.insert($0).inserted }
  }

  /// Strandline only reads Semble's saves, since they also belong to Semble collections.
  var isFromStrandlinesSource: Bool { source == "community" }
  var isOnSemble: Bool { source == "semble" }

  /// The address that was saved, if it is a web page. Nothing else is safe to open.
  var page: URL? {
    guard let url = URL(string: url), ["http", "https"].contains(url.scheme?.lowercased()), url.host() != nil else { return nil }
    return url
  }

  /// As normalized URLs have it, which is how the server tells domains apart.
  var domain: String? {
    guard let host = page?.host()?.lowercased() else { return nil }
    return host.replacing(/^www\.(?=.*\.)/, with: "")
  }

  var pageOnSemble: URL {
    URL(string: "https://semble.so/url")!.asking(["id": url])
  }

  var date: Date? {
    (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(savedAt)) ?? (try? Date.ISO8601FormatStyle().parse(savedAt))
  }

  private var addressWithoutScheme: String {
    url.replacing(/^https?:\/\/(www\.)?/, with: "").replacing(/\/$/, with: "")
  }
}

struct SavesResponse: Decodable {
  /// Newest first.
  var saves: [OwnSave]
  /// Asks for the next page. Nil on the last one.
  let cursor: String?
  /// Some page titles are still being fetched. Ask again in a moment to get them.
  let titlesPending: Bool
}

/// A tag, and how many of the account's saves have it.
struct TagCount: Decodable, Equatable, Identifiable {
  let name: String
  let count: Int

  var id: String { name }
}

struct TagsResponse: Decodable {
  let tags: [TagCount]
}

/// Fields that are nil are left out, and stay as they are. An empty string removes one. `tags`
/// replaces them all.
struct EditSaveRequest: Encodable, Equatable {
  var title: String?
  var description: String?
  var note: String?
  var tags: [String]?
}

/// Saves under today, the past week, and then each month. A day at a time would be mostly headings.
struct SavePeriod: Identifiable {
  let name: String
  var saves: [OwnSave]

  var id: String { name }

  static func group(_ saves: [OwnSave], now: Date = .now, calendar: Calendar = .current) -> [SavePeriod] {
    var periods: [SavePeriod] = []
    for save in saves {
      let name = save.date.map { Self.name(of: $0, now: now, calendar: calendar) } ?? "Undated"
      if let index = periods.firstIndex(where: { $0.name == name }) {
        periods[index].saves.append(save)
      } else {
        periods.append(SavePeriod(name: name, saves: [save]))
      }
    }
    return periods
  }

  private static func name(of date: Date, now: Date, calendar: Calendar) -> String {
    if calendar.isDate(date, inSameDayAs: now) { return "Today" }
    if now.timeIntervalSince(date) < 7 * 24 * 3600 { return "Past week" }
    let isThisYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
    let style = Date.FormatStyle(calendar: calendar, timeZone: calendar.timeZone).month(.wide)
    let month = date.formatted(isThisYear ? style : style.year())
    return calendar.isDate(date, equalTo: now, toGranularity: .month) ? "Earlier in \(month)" : month
  }
}
