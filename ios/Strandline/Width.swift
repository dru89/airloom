import SwiftUI

/// How the app uses a wide window. It goes by the window and not by the device, since an iPad's
/// windows can be any size.
enum Width {
  /// Whether a list this wide has room for a column beside it. Large text needs more.
  static func fitsColumn(in width: CGFloat, sizeClass: UserInterfaceSizeClass?, textSize: DynamicTypeSize) -> Bool {
    sizeClass == .regular && width >= (textSize.isAccessibilitySize ? 1000 : 700)
  }

  /// Whether the search box fits in the bar, beside the tabs. With less room the system folds it into
  /// a button, which Command-F can't open.
  static func fitsSearch(in width: CGFloat, sizeClass: UserInterfaceSizeClass?) -> Bool {
    sizeClass == .regular && width >= 1100
  }

  /// The space to add on each side so that lines are no longer than `readable`.
  static func margin(in width: CGFloat, readable: CGFloat) -> CGFloat {
    max((width - readable) / 2, 0)
  }
}

extension View {
  /// Keeps the rows of a list or form at a length that is easy to read. All of it still scrolls.
  func readableWidth() -> some View { modifier(ReadableWidth()) }
}

private struct ReadableWidth: ViewModifier {
  @ScaledMetric private var readable: CGFloat = 720
  @State private var width: CGFloat = 0

  func body(content: Content) -> some View {
    content
      // Content margins would do, but beside a column the system drops the one on that side.
      .safeAreaPadding(.horizontal, Width.margin(in: width, readable: readable))
      .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
  }
}
