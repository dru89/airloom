import Foundation

/// The parts of `PopularResponse` in `shared/api.ts` that this app shows.
struct PopularResponse: Decodable {
  let links: [PopularLink]
}

struct PopularLink: Decodable, Identifiable {
  struct Saver: Decodable {
    let did: String
  }

  let url: String
  let pageTitle: String?
  let savedByYou: Bool
  let savers: [Saver]

  var id: String { url }
}
