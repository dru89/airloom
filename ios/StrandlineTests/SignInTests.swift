import Foundation
import Testing

@testable import Strandline

struct SignInTests {
  /// The example in RFC 7636, appendix B, which makes its challenge the same way.
  @Test func challengeIsTheHashOfTheSecretsText() {
    let secret = SignInSecret(text: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
    #expect(secret.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  }

  @Test func secretsAreRandomAndSafeToSend() {
    let secrets = (0..<50).map { _ in SignInSecret().text }
    #expect(Set(secrets).count == 50)
    // 32 bytes as base64url, without padding.
    #expect(secrets.allSatisfy { $0.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil })
  }

  @Test(arguments: [
    ("https://strandline.link/app/signed-in?code=abc-_1", SignInResult.code("abc-_1")),
    ("https://strandline.link/app/signed-in?sign-in=cancelled", .cancelled),
    ("https://strandline.link/app/signed-in?sign-in=failed", .failed),
    ("https://strandline.link/app/signed-in?sign-in=waiting&until=2027-01-09", .waiting(until: "2027-01-09")),
    ("https://strandline.link/app/signed-in?sign-in=waiting", .waiting(until: nil)),
    ("https://strandline.link/app/signed-in?sign-in=surprise&code=abc", .failed),
    ("https://strandline.link/app/signed-in?code=", .failed),
    ("https://strandline.link/app/signed-in", .failed),
    ("https://strandline.example/app/signed-in?code=abc", .failed),
    ("https://strandline.link/elsewhere?code=abc", .failed),
    ("strandline://signed-in?code=abc", .failed),
  ])
  func readsTheReturnAddress(address: String, expected: SignInResult) {
    #expect(SignInResult(returnedTo: URL(string: address)!) == expected)
  }

  @Test func waitingNamesTheDay() throws {
    let message = try #require(SignInProblem.waiting(until: "2027-01-09").errorDescription)
    let day = DateComponents(calendar: .init(identifier: .gregorian), timeZone: .gmt, year: 2027, month: 1, day: 9).date!
    let name = day.formatted(Date.FormatStyle(timeZone: .gmt).weekday(.wide))
    #expect(message.contains(name) && message.contains("9"))
  }

  @Test(arguments: [nil, "", "soon", "2027-13-45"])
  func waitingWithoutADaySaysAnotherDay(until: String?) {
    #expect(SignInProblem.waiting(until: until).errorDescription?.contains("another day") == true)
  }

  @Test func namesTheDeviceThatCouldNotKeepTheSignIn() {
    #expect(SignInProblem.notKept(on: "iPad").errorDescription == "This iPad couldn’t store your sign-in. Try again.")
  }
}
