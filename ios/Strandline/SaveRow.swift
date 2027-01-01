import SwiftUI

/// One save in the list. Tapping it opens the link, and the parts that narrow the list are buttons.
/// Swiping it, or holding it, offers to edit and remove it.
struct SaveRow: View {
  let save: OwnSave

  @Environment(SavesList.self) private var list
  @Environment(\.openURL) private var openURL
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let isWorking = list.isWorking(on: save)
    VStack(alignment: .leading, spacing: 6) {
      words
      if let note = save.saverNote {
        Text(note)
          .font(.footnote)
          .lineLimit(textSize.isAccessibilitySize ? nil : 5)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 10)
          .padding(.vertical, 6)
          .background(Color(.tertiarySystemFill), in: .rect(cornerRadius: 10))
          .accessibilityLabel("Your note: \(note)")
      }
      SaveTags(tags: save.uniqueTags)
      if let problem = list.problem(with: save) {
        Label(problem, systemImage: "exclamationmark.circle")
          .font(.footnote)
          .onAppear { announce(problem, priority: .high) }
      }
    }
    .buttonStyle(.borderless)  // or a tap anywhere in the row would press them all
    .frame(maxWidth: .infinity, alignment: .leading)
    // The words fade where they are, so that nothing moves for a moment.
    .opacity(isWorking ? 0.3 : 1)
    .overlay(alignment: .trailing) { if isWorking { ProgressView() } }
    .contentShape(.rect)
    .onTapGesture(perform: open)
    .contextMenu {
      if save.page != nil { Button("Open link", systemImage: "safari", action: open) }
      if list.canChange(save) {
        Button("Edit", systemImage: "pencil", action: edit)
          .disabled(list.isWorking)
        Button("Remove", systemImage: "trash", role: .destructive, action: remove)
          .disabled(list.isWorking)
      }
    }
    // VoiceOver offers these as actions too, on everything in the row.
    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
      if list.canChange(save) {
        // Not a destructive role, as that takes the row away before the question is answered.
        Button("Remove", systemImage: "trash", action: remove)
          .tint(.red)
          .disabled(list.isWorking)
        Button("Edit", systemImage: "pencil", action: edit)
          .tint(.blue)
          .disabled(list.isWorking)
      }
    }
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 2) {
      Button(action: open) {
        Text(save.title)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(Color.primary)
          .multilineTextAlignment(.leading)
          .lineLimit(textSize.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)  // or the row cuts it short to even out its parts
      }
      .disabled(save.page == nil)
      .accessibilityRemoveTraits(.isButton)
      .accessibilityAddTraits(.isLink)
      Flow(spacing: 6, lineSpacing: 0) {
        if let domain = save.domain {
          Button { list.pick(domain: domain) } label: {
            Text(domain)
              .multilineTextAlignment(.leading)
              .easyToTap()
          }
            .accessibilityHint("Shows only saves from this site")
        }
        if let date = save.date {
          Text(Self.short(date))
            .foregroundStyle(.secondary)
            .easyToTap()  // only to stay level with the rest
            .accessibilityLabel(date.formatted(date: .long, time: .shortened))
        }
        if save.isOnSemble {
          Button { openURL(save.pageOnSemble) } label: {
            Text("Saved on Semble")
              .easyToTap()
          }
            .accessibilityRemoveTraits(.isButton)
            .accessibilityAddTraits(.isLink)
        }
      }
      .padding(.vertical, -TapArea.extra)
      .font(.footnote)
      if let description = save.saverDescription {
        Text(description)
          .font(.footnote)
          .foregroundStyle(.secondary)
          .lineLimit(textSize.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  private func edit() {
    Task { await list.edit(save) }
  }

  private func remove() {
    list.askToRemove(save)
  }

  private func open() {
    if let page = save.page { openURL(page) }
  }

  private static func short(_ date: Date) -> String {
    Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : date.formatted(.dateTime.month().day())
  }
}

/// A save's tags. Tapping one narrows the list to it.
private struct SaveTags: View {
  private static let shown = 5

  let tags: [String]

  @Environment(SavesList.self) private var list
  @State private var showsAll = false

  var body: some View {
    if !tags.isEmpty {
      // One tag alone is no longer than the button that would stand in for it.
      let shown = showsAll || tags.count <= Self.shown + 1 ? tags : Array(tags.prefix(Self.shown))
      Flow(spacing: 6, lineSpacing: 0) {
        ForEach(shown, id: \.self) { tag in
          Button { list.pick(tag: tag) } label: { TagLabel(name: tag, isSmall: true).easyToTap() }
            .accessibilityHint("Shows only saves with this tag")
        }
        if shown.count < tags.count {
          Button { showsAll = true } label: {
            Text("+\(tags.count - shown.count) more")
              .font(.footnote)
              .padding(.vertical, 3)
              .easyToTap()
          }
          .accessibilityLabel("Show \(tags.count - shown.count) more tags")
        }
      }
      .padding(.vertical, -TapArea.extra)
    }
  }
}

/// Lets small text be pressed a little above and below itself. What holds it takes the same space
/// away again around its edge, so that only lines of such text are further apart.
private enum TapArea {
  static let extra: CGFloat = 6
}

extension View {
  fileprivate func easyToTap() -> some View {
    padding(.vertical, TapArea.extra)
      .contentShape(.rect)
  }
}
