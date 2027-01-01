import Foundation
import Testing

@testable import Strandline

struct DecodingTests {
  private func decode<Answer: Decodable>(_ json: String) throws -> Answer {
    try API.decode(Data(json.utf8))
  }

  @Test func popular() throws {
    let answer: PopularResponse = try decode(
      """
      {"windowDays":7,"titlesPending":false,"links":[{"url":"https://example.com/a","pageTitle":null,"pageDescription":null,
      "savedByYou":true,"savers":[{"did":"did:plc:a","handle":null,"savedAt":"2026-12-31T19:10:30.854Z","relation":"you","comment":null,"avatarUrl":null}]}]}
      """)
    #expect(answer.links.first?.savedByYou == true)
    #expect(answer.links.first?.pageTitle == nil)
    #expect(answer.links.first?.savers.count == 1)
  }

  @Test func me() throws {
    let signedIn: Me = try decode(#"{"account":{"did":"did:plc:a","handle":"a.example.com","canWrite":false,"avatarUrl":"https://example.com/a.jpg"}}"#)
    #expect(signedIn.account?.name == "@a.example.com")
    let signedOut: Me = try decode(#"{"account":null}"#)
    #expect(signedOut.account == nil)
  }

  @Test func anAccountWithNoHandleGoesByItsDID() throws {
    let me: Me = try decode(#"{"account":{"did":"did:plc:abcdefghijklmnop","handle":null,"canWrite":true,"avatarUrl":null}}"#)
    #expect(me.account?.name == "did:plc:abcdefgh…")
  }

  @Test func suggestions() throws {
    let answer: SuggestionsResponse = try decode(#"{"accounts":[{"did":"did:plc:a","handle":"a.example.com","displayName":null,"avatarUrl":null}]}"#)
    #expect(answer.accounts.first?.handle == "a.example.com")
  }

  @Test func anUnreadableAnswerHasAPlainMessage() {
    let error = #expect(throws: APIError.self) { let _: Me = try decode("<html>") }
    #expect(error?.localizedDescription.contains("can’t read") == true)
  }
}
