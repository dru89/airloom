import Foundation
import UniformTypeIdentifiers

/// The web link another app handed to the share sheet, with the page's title if that came too.
struct SharedLink: Equatable {
  let url: String
  var title: String?

  /// What to call it until the server says more.
  var name: String { title ?? url.withoutScheme }
  var domain: String? { URL(string: url)?.domain }
}

extension SharedLink {
  /// Nil if there is no link to a web page among them. Pictures and files are never loaded, since an
  /// extension has little memory.
  init?(in items: [NSExtensionItem]) async {
    for item in items {
      let attachments = item.attachments ?? []
      for provider in attachments where provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
        guard let url = await provider.link(), url.isWebPage else { continue }
        self.init(url: url.absoluteString, title: Self.title(of: item))
        return
      }
      // Some apps put the link in text, beside something else that made the system offer us.
      for provider in attachments where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
        guard let text = await provider.load(String.self), let url = Self.onlyLink(in: text) else { continue }
        self.init(url: url.absoluteString, title: Self.title(of: item))
        return
      }
    }
    return nil
  }

  /// The link in a text that has just one. With more there is no telling which was meant.
  static func onlyLink(in text: String) -> URL? {
    guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
    let found = detector.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap(\.url).filter(\.isWebPage)
    return Set(found).count == 1 ? found.first : nil
  }

  /// Safari gives the title as the item's text. Other apps may put a whole message there.
  private static func title(of item: NSExtensionItem) -> String? {
    [item.attributedTitle, item.attributedContentText].lazy
      .compactMap { $0?.string.trimmed }
      .first { !$0.isEmpty && $0.count <= 300 && !$0.contains("\n") && onlyLink(in: $0) == nil }
  }
}

extension NSItemProvider {
  /// The system also offers text that starts with a link as an address, with all of the text in it.
  fileprivate func link() async -> URL? {
    if hasItemConformingToTypeIdentifier(UTType.plainText.identifier), let text = await load(String.self)?.trimmed,
      text.contains(where: \.isWhitespace), text.contains(/^https?:/.ignoresCase())
    {
      return SharedLink.onlyLink(in: text)
    }
    return await load(URL.self)
  }

  fileprivate func load<Value: _ObjectiveCBridgeable & Sendable>(_ type: Value.Type) async -> Value?
  where Value._ObjectiveCType: NSItemProviderReading {
    await withCheckedContinuation { continuation in
      _ = loadObject(ofClass: type) { @Sendable value, _ in continuation.resume(returning: value) }
    }
  }
}
