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
    #expect(signedIn.account?.canWrite == false)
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

  @Test func saves() throws {
    let answer: SavesResponse = try decode(
      """
      {"saves":[
        {"rkey":"a","source":"community","url":"https://www.example.com/a/","tags":["x","x","y"],"savedAt":"2026-12-31T19:10:30.854Z",
         "saverTitle":"Mine","saverDescription":null,"saverNote":"Why","pageTitle":"Theirs"},
        {"rkey":"a","source":"semble","url":"https://www.example.com/a/","tags":[],"savedAt":"2026-12-30T19:10:30Z",
         "saverTitle":null,"saverDescription":null,"saverNote":null,"pageTitle":null},
        {"rkey":"b","source":"something-new","url":"https://example.com","tags":[],"savedAt":"2026-12-29T19:10:30Z",
         "saverTitle":null,"saverDescription":null,"saverNote":null,"pageTitle":"Theirs"}
      ],"cursor":"2026|at://a","titlesPending":true}
      """)
    #expect(answer.cursor == "2026|at://a" && answer.titlesPending)
    #expect(answer.saves.map(\.title) == ["Mine", "example.com/a", "Theirs"])
    #expect(Set(answer.saves.map(\.id)).count == 3)
    #expect(answer.saves.map(\.isFromStrandlinesSource) == [true, false, false])
    #expect(answer.saves.map(\.isOnSemble) == [false, true, false])
    #expect(answer.saves[0].uniqueTags == ["x", "y"])
    #expect(answer.saves.allSatisfy { $0.date != nil })
  }

  @Test func tags() throws {
    let answer: TagsResponse = try decode(#"{"tags":[{"name":"design","count":3}]}"#)
    #expect(answer.tags == [TagCount(name: "design", count: 3)])
  }

  @Test func anUnreadableAnswerHasAPlainMessage() {
    let error = #expect(throws: APIError.self) { let _: Me = try decode("<html>") }
    #expect(error?.localizedDescription.contains("can’t read") == true)
  }
}
