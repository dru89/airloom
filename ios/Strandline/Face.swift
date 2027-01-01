import SwiftUI

/// A handle that can wrap after any dot. Otherwise a long one is split with a hyphen, which reads as
/// part of it.
struct HandleText: View {
  let handle: String

  var body: some View {
    Text(handle.replacing(".", with: ".\u{200B}"))
      .accessibilityLabel(handle)
  }
}

/// An account's picture, or its first letter when there is none. The name is always given nearby.
struct Face: View {
  let name: String
  let avatarUrl: String?
  var size: CGFloat = 32

  var body: some View {
    AsyncImage(url: avatarUrl.flatMap(URL.init)) { image in
      image.resizable().scaledToFill()
    } placeholder: {
      Text(name.trimmingPrefix("@").prefix(1).uppercased())
        .font(.system(size: size / 2, weight: .semibold))
        .foregroundStyle(Color.secondary)
        .frame(width: size, height: size)
        .background(Color(.tertiarySystemFill))
    }
    .frame(width: size, height: size)
    .clipShape(.circle)
    .accessibilityHidden(true)
  }
}
