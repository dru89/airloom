import SwiftUI

/// Puts views side by side, and starts a new line when one doesn't fit.
struct Flow: Layout {
  var spacing: CGFloat = 8
  /// Between lines, if that isn't the same.
  var lineSpacing: CGFloat?

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
    let frames = frames(subviews, width: proposal.width ?? .infinity)
    // Takes the width it was offered. With less, the lines could break in other places when it is drawn.
    return CGSize(width: proposal.width ?? frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) {
    for (view, frame) in zip(subviews, frames(subviews, width: bounds.width)) {
      view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
    }
  }

  private func frames(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
    var frames: [CGRect] = []
    var x: CGFloat = 0
    var y: CGFloat = 0
    var lineHeight: CGFloat = 0
    for view in subviews {
      var size = view.sizeThatFits(.unspecified)
      // Too long for a line of its own, so it has to wrap.
      if size.width > width { size = view.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
      if x > 0, x + size.width > width {
        x = 0
        y += lineHeight + (lineSpacing ?? spacing)
        lineHeight = 0
      }
      frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
      x += size.width + spacing
      lineHeight = max(lineHeight, size.height)
    }
    return frames
  }
}
