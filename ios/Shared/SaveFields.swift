import SwiftUI

/// Where someone says why they keep a link. Its footer can be empty.
struct NoteSection: View {
  @Binding var note: String
  var footer = ""

  var body: some View {
    Section {
      TextField("Why keep it?", text: $note, prompt: Text("Your note"), axis: .vertical)
        .lineLimit(3...)
        .accessibilityLabel("Why keep it?")  // a field of several lines doesn't say its own
    } header: {
      Text("Why keep it?")
    } footer: {
      if !footer.isEmpty { Text(footer) }
    }
  }
}

/// Finds, adds and takes off tags.
struct TagSection: View {
  @Bindable var tags: TagChoice
  @FocusState private var isTyping: Bool

  var body: some View {
    Section("Tags") {
      TextField("Find or add a tag", text: $tags.typed)
        .focused($isTyping)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .submitLabel(.done)
        .onSubmit {
          guard !tags.typed.isEmpty else { return }
          tags.addTyped()
          isTyping = true
        }
        .onChange(of: tags.typed) { _, typed in
          if typed.contains(",") { tags.addTyped() }
        }
      if !tags.shown.isEmpty || tags.addable != nil {
        Flow {
          if let new = tags.addable {
            Button { tags.addTyped() } label: { TagLabel(name: "+ Add “\(new)”") }
              .accessibilityLabel("Add the tag \(new)")
          }
          ForEach(tags.shown, id: \.self) { tag in
            let isChosen = tags.chosen.contains(tag)
            Button { tags.toggle(tag) } label: { TagLabel(name: tag, count: tags.count(of: tag), isChosen: isChosen) }
              .accessibilityLabel(tag)
              .accessibilityValue(tags.count(of: tag).map { "On \($0) of your saves" } ?? "")
              .accessibilityAddTraits(isChosen ? .isSelected : [])
          }
          if tags.hiddenCount > 0 {
            Text("\(tags.hiddenCount) more")
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .padding(.vertical, 6)
          }
        }
        .buttonStyle(.borderless)
      }
    }
  }
}

struct TagLabel: View {
  let name: String
  var count: Int?
  var isChosen = false
  /// For a tag in a list, where it is only one of many things to read.
  var isSmall = false

  var body: some View {
    HStack(spacing: 6) {
      Text(name)
      if let count {
        Text(count, format: .number)
          .foregroundStyle(isChosen ? AnyShapeStyle(.background.opacity(0.8)) : AnyShapeStyle(.secondary))
      }
    }
    .font(isSmall ? .footnote : .subheadline)
    .multilineTextAlignment(.leading)
    .foregroundStyle(isChosen ? AnyShapeStyle(.background) : AnyShapeStyle(Color.primary))
    .padding(.horizontal, isSmall ? 9 : 12)
    .padding(.vertical, isSmall ? 3 : 6)
    .background(isChosen ? AnyShapeStyle(Color.primary) : AnyShapeStyle(Color(.tertiarySystemFill)), in: .rect(cornerRadius: 16))
    .contentShape(.rect)
  }
}
