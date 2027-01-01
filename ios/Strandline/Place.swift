import SwiftUI

/// Where someone is in a list: the first row in view.
///
/// The system keeps the distance scrolled when a window changes its width. Rows wrap differently then,
/// so that distance is at some other row.
final class Place<ID: Hashable> {
  private var visible: Set<ID> = []
  /// The row to go back to, while the width is changing.
  private var kept: ID?

  func see(_ row: ID, _ isVisible: Bool) {
    if isVisible { visible.insert(row) } else { visible.remove(row) }
  }

  /// Call each time the width changes, with every row in order. Dragging a window's corner changes it
  /// many times, and the rows in view before the first are the ones that count.
  func keep(among rows: [ID]) -> ID? {
    if kept == nil { kept = rows.first(where: visible.contains) }
    return kept
  }

  /// Call once the width has stopped changing.
  func letGo() { kept = nil }
}

extension View {
  /// Goes back to the same row after the width changes. `top` is the ID of whatever comes first, which
  /// is where to go if the first row is in view.
  func keepsPlace<ID: Hashable>(_ place: Place<ID>, among rows: [ID], top: AnyHashable?) -> some View {
    modifier(KeepsPlace(place: place, rows: rows, top: top))
  }
}

private struct KeepsPlace<ID: Hashable>: ViewModifier {
  let place: Place<ID>
  let rows: [ID]
  let top: AnyHashable?

  @State private var goingBack: Task<Void, Never>?

  func body(content: Content) -> some View {
    ScrollViewReader { reader in
      content
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { old, new in
          guard old > 0, new > 0, old != new, let row = place.keep(among: rows) else { return }
          goingBack?.cancel()
          goingBack = Task { await goBack(to: row, with: reader) }
        }
    }
  }

  private func goBack(to row: ID, with reader: ScrollViewProxy) async {
    // The rows have their new heights a moment after the list has its new width.
    for _ in 0..<3 {
      try? await Task.sleep(for: .milliseconds(60))
      if Task.isCancelled { return }
      if row == rows.first, let top {
        reader.scrollTo(top, anchor: .bottom)  // it can't go that far, so it stops at the very top
      } else {
        reader.scrollTo(row, anchor: .top)
      }
    }
    place.letGo()
  }
}
