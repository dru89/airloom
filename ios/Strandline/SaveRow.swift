import SwiftUI

/// One save in the list. Tapping it opens the link, and the parts that narrow the list are buttons.
struct SaveRow: View {
  let save: OwnSave

  @Environment(SavesList.self) private var list
  @Environment(\.openURL) private var openURL
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      // Beside large text the button would leave the title no room.
      if textSize.isAccessibilitySize {
        words
        editButton
      } else {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
          words
            .frame(maxWidth: .infinity, alignment: .leading)
          editButton
        }
      }
      if let note = save.saverNote {
        Text(note)
          .lineLimit(textSize.isAccessibilitySize ? nil : 6)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(Color(.tertiarySystemFill), in: .rect(cornerRadius: 12))
          .accessibilityLabel("Your note: \(note)")
      }
      SaveTags(tags: save.uniqueTags)
      if let (id, message) = list.notOpened, id == save.id {
        Label(message, systemImage: "exclamationmark.circle")
          .font(.subheadline)
          .onAppear { announce(message, priority: .high) }
      }
    }
    .buttonStyle(.borderless)  // or a tap anywhere in the row would press them all
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(.rect)
    .onTapGesture(perform: open)
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 4) {
      Button(action: open) {
        Text(save.title)
          .font(.headline)
          .foregroundStyle(Color.primary)
          .multilineTextAlignment(.leading)
          .lineLimit(textSize.isAccessibilitySize ? nil : 3)
          .fixedSize(horizontal: false, vertical: true)  // or the row cuts it short to even out its parts
      }
      .disabled(save.page == nil)
      .accessibilityRemoveTraits(.isButton)
      .accessibilityAddTraits(.isLink)
      Flow(spacing: 6) {
        if let domain = save.domain {
          Button { list.pick(domain: domain) } label: {
            Text(domain)
              .multilineTextAlignment(.leading)
          }
            .accessibilityHint("Shows only saves from this site")
        }
        if let date = save.date {
          Text(Self.short(date))
            .foregroundStyle(.secondary)
            .accessibilityLabel(date.formatted(date: .long, time: .shortened))
        }
        if save.isOnSemble {
          Button("Saved on Semble") { openURL(save.pageOnSemble) }
            .accessibilityRemoveTraits(.isButton)
            .accessibilityAddTraits(.isLink)
        }
      }
      .font(.subheadline)
      if let description = save.saverDescription {
        Text(description)
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .lineLimit(textSize.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  @ViewBuilder
  private var editButton: some View {
    if list.canChange(save) {
      Button {
        Task { await list.edit(save) }
      } label: {
        // The word keeps its place, so that the title doesn't wrap differently for a moment.
        Text("Edit")
          .opacity(list.opening == save.id ? 0 : 1)
          .overlay { if list.opening == save.id { ProgressView() } }
      }
      .disabled(list.opening != nil)
      .accessibilityLabel("Edit \(save.title)")
    }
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
      Flow {
        ForEach(shown, id: \.self) { tag in
          Button { list.pick(tag: tag) } label: { TagLabel(name: tag) }
            .accessibilityHint("Shows only saves with this tag")
        }
        if shown.count < tags.count {
          Button { showsAll = true } label: {
            Text("+\(tags.count - shown.count) more")
              .font(.subheadline)
              .padding(.vertical, 6)
          }
          .accessibilityLabel("Show \(tags.count - shown.count) more tags")
        }
      }
    }
  }
}

struct TagLabel: View {
  let name: String
  var count: Int?
  var isChosen = false

  var body: some View {
    HStack(spacing: 6) {
      Text(name)
      if let count {
        Text(count, format: .number)
          .foregroundStyle(isChosen ? AnyShapeStyle(.background.opacity(0.8)) : AnyShapeStyle(.secondary))
      }
    }
    .font(.subheadline)
    .multilineTextAlignment(.leading)
    .foregroundStyle(isChosen ? AnyShapeStyle(.background) : AnyShapeStyle(Color.primary))
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(isChosen ? AnyShapeStyle(Color.primary) : AnyShapeStyle(Color(.tertiarySystemFill)), in: .rect(cornerRadius: 16))
    .contentShape(.rect)
  }
}
