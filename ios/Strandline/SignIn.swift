import CryptoKit
import UIKit

/// Proves that the app collecting a sign-in is the one that started it.
struct SignInSecret {
  let text: String

  init() {
    text = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }.base64URL
  }

  init(text: String) {
    self.text = text
  }

  /// What the server is told at the start. The secret itself is only sent at the end.
  var challenge: String {
    Data(SHA256.hash(data: Data(text.utf8))).base64URL
  }
}

extension Data {
  /// Base64url without padding.
  fileprivate var base64URL: String {
    base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
  }
}

/// How a sign-in ended, read from the address the browser comes back to.
enum SignInResult: Equatable {
  case code(String)
  case cancelled
  case failed
  /// `until` is the day to come back, as `2027-01-31`, if there is one.
  case waiting(until: String?)

  static let host = "strandline.link"
  static let path = "/app/signed-in"

  init(returnedTo url: URL) {
    guard url.scheme == "https", url.host() == Self.host, url.path() == Self.path else {
      self = .failed
      return
    }
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    func value(_ name: String) -> String? { items.first { $0.name == name }?.value }

    switch value("sign-in") {
    case "cancelled": self = .cancelled
    case "waiting": self = .waiting(until: value("until"))
    case nil:
      if let code = value("code"), !code.isEmpty { self = .code(code) } else { self = .failed }
    default: self = .failed
    }
  }
}

/// Why nobody is signed in after a sign-in. Cancelling needs no message, so it isn't one of these.
enum SignInProblem: LocalizedError, Equatable {
  case failed
  case waiting(until: String?)
  /// The device, as iPhone or iPad, couldn’t store the token.
  case notKept(on: String)

  var errorDescription: String? {
    switch self {
    case .failed:
      "That sign-in didn’t finish. Try again."
    case .waiting(let until):
      if let day = until.flatMap(Self.dayName) {
        "You’re in line for a place. Strandline lets in a few new people each day, and your turn should come by \(day). It can’t message you, so sign in again then."
      } else {
        "Strandline has no room for new people right now, but you’re in line for a place. It can’t message you, so sign in again another day to check."
      }
    case .notKept(let device):
      "This \(device) couldn’t store your sign-in. Try again."
    }
  }

  private static func dayName(_ day: String) -> String? {
    // The day has no time zone. Reading and writing it in one keeps it the same day.
    let style = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day()
    guard let date = try? style.parse(day) else { return nil }
    var format = Date.FormatStyle(timeZone: .gmt).weekday(.wide).month(.wide).day()
    format.calendar = Calendar(identifier: .gregorian)
    return date.formatted(format)
  }
}

extension Session {
  /// Throws `CancellationError` if the person changed their mind, and otherwise an error to show them.
  func signIn(as name: String) async throws {
    let secret = SignInSecret()
    let started: SignInResponse = try API.decode(
      await api.send("POST", "/api/app/login", body: AppSignInRequest(account: name, challenge: secret.challenge)))
    try Task.checkCancellation()

    switch SignInResult(returnedTo: try await openBrowser(started.url)) {
    case .cancelled: throw CancellationError()
    case .failed: throw SignInProblem.failed
    case .waiting(let until): throw SignInProblem.waiting(until: until)
    case .code(let code):
      let collected: AppSessionResponse = try API.decode(
        await api.send("POST", "/api/app/session", body: AppSessionRequest(code: code, secret: secret.text)))
      guard start(with: collected.token) else {
        _ = try? await api.send("POST", "/api/logout", token: collected.token)
        throw SignInProblem.notKept(on: UIDevice.current.model)
      }
      await refresh()
    }
  }

  private struct AppSignInRequest: Encodable {
    let account: String
    let challenge: String
  }

  private struct SignInResponse: Decodable {
    let url: URL
  }

  private struct AppSessionRequest: Encodable {
    let code: String
    let secret: String
  }

  private struct AppSessionResponse: Decodable {
    let token: String
  }
}
