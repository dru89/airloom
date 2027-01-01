import Foundation
import Testing
import UniformTypeIdentifiers

@testable import Strandline

struct SharedLinkTests {
  private func item(_ shared: [any NSItemProviderWriting], title: String? = nil, text: String? = nil) -> NSExtensionItem {
    let item = NSExtensionItem()
    item.attachments = shared.map { NSItemProvider(object: $0) }
    item.attributedTitle = title.map { NSAttributedString(string: $0) }
    item.attributedContentText = text.map { NSAttributedString(string: $0) }
    return item
  }

  private func url(_ text: String) -> NSURL { NSURL(string: text)! }

  @Test func readsAPageFromSafari() async {
    let link = await SharedLink(in: [item([url("https://www.example.com/a?b=c#d")], text: " How tides work ")])
    #expect(link == SharedLink(url: "https://www.example.com/a?b=c#d", title: "How tides work"))
    #expect(link?.domain == "example.com")
  }

  @Test func usesTheAddressWithoutATitle() async {
    let link = await SharedLink(in: [item([url("https://www.example.com/a/")])])
    #expect(link?.title == nil && link?.name == "example.com/a")
  }

  @Test(arguments: ["See https://example.com/a", "First line\nSecond line", "   ", String(repeating: "long ", count: 100)])
  func aMessageIsNotATitle(text: String) async {
    #expect(await SharedLink(in: [item([url("https://example.com/a")], text: text)]) == SharedLink(url: "https://example.com/a"))
  }

  @Test(arguments: ["Worth a read: https://example.com/a?b=c.", "https://example.com/a?b=c is worth a read", " https://example.com/a?b=c\n"])
  func findsALinkInText(text: String) async {
    let link = await SharedLink(in: [item([text as NSString])])
    #expect(link?.url == "https://example.com/a?b=c")
  }

  @Test func prefersALinkToText() async {
    let link = await SharedLink(in: [item(["From https://example.org" as NSString, url("https://example.com/a")])])
    #expect(link?.url == "https://example.com/a")
  }

  @Test(arguments: ["mailto:a@example.com", "ftp://example.com/a", "file:///etc/hosts", "javascript:alert(1)", "strandline://a"])
  func takesOnlyWebPages(address: String) async {
    #expect(await SharedLink(in: [item([url(address)])]) == nil)
  }

  @Test(arguments: ["No link here", "a@example.com", "https://example.com/a or https://example.com/b"])
  func takesNoOtherText(text: String) async {
    #expect(await SharedLink(in: [item([text as NSString])]) == nil)
  }

  @Test func nothingSharedIsNoLink() async {
    #expect(await SharedLink(in: []) == nil)
  }
}
