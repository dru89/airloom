import Foundation

/// An answer from Strandline that isn't the one asked for. Its message can be shown as it is.
struct APIError: LocalizedError {
  /// One of the codes of `ErrorResponse` in `shared/api.ts`, or nil if something else answered.
  let code: String?
  let message: String

  var errorDescription: String? { message }
}

/// Calls Strandline's JSON API. `Session` adds the token, so most code calls that instead.
struct API {
  static let site = URL(string: "https://strandline.link")!

  let urlSession: URLSession

  init(configuration: URLSessionConfiguration = .ephemeral) {
    // The app signs in with a token alone, and what it reads can differ between accounts.
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    configuration.timeoutIntervalForRequest = 30
    urlSession = URLSession(configuration: configuration)
  }

  /// Returns the body of a successful answer. Throws an `APIError` for any other.
  @discardableResult
  func send(
    _ method: String, _ path: String, query: [String: String] = [:], body: (any Encodable)? = nil, token: String? = nil
  ) async throws -> Data {
    var request = URLRequest(url: Self.url(path, query))
    request.httpMethod = method
    // The server gives an account's own server 30 seconds to take a change. Giving up before it does
    // would leave us unsure whether the change was made.
    if method != "GET" { request.timeoutInterval = 60 }
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }

    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await urlSession.data(for: request)
    } catch let error as URLError where error.code != .cancelled {
      throw APIError(code: nil, message: "Couldn’t reach Strandline. Check your connection, then try again.")
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if (200..<300).contains(status) { return data }
    if let problem = try? JSONDecoder().decode(ErrorResponse.self, from: data) {
      throw APIError(code: problem.error, message: problem.message)
    }
    throw APIError(code: nil, message: "Strandline answered with an error (\(status)). Try again in a moment.")
  }

  static func decode<Answer: Decodable>(_ data: Data) throws -> Answer {
    do {
      return try JSONDecoder().decode(Answer.self, from: data)
    } catch {
      throw APIError(code: nil, message: "Strandline sent an answer this version of the app can’t read.")
    }
  }

  private static func url(_ path: String, _ query: [String: String]) -> URL {
    let page = site.appending(path: path)
    return query.isEmpty ? page : page.asking(query)
  }

  private struct ErrorResponse: Decodable {
    let error: String
    let message: String
  }
}

extension URL {
  /// This address with a query.
  func asking(_ query: [String: String]) -> URL {
    var parts = URLComponents(url: self, resolvingAgainstBaseURL: false)!
    parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
    // URLComponents leaves a plus as it is, and a server would read it as a space.
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacing("+", with: "%2B")
    return parts.url!
  }
}
