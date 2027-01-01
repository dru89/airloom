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
  let savers: [Saver]

  var id: String { url }
}

func fetchPopular() async throws -> [PopularLink] {
  let endpoint = URL(string: "https://strandline.link/api/popular")!
  let (data, response) = try await URLSession.shared.data(from: endpoint)
  guard (response as? HTTPURLResponse)?.statusCode == 200 else {
    throw URLError(.badServerResponse)
  }
  return try JSONDecoder().decode(PopularResponse.self, from: data).links
}
