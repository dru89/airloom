import SwiftUI

/// The account's tags, each with how many saves have it. Tapping one narrows the list to it, and
/// tapping it again shows everything.
struct TagList: View {
  /// Whether it is a column beside the list. There it needs a heading of its own.
  var isBeside = false
  var onPick: () -> Void = {}

  @Environment(SavesList.self) private var list

  var body: some View {
    List {
      Section {
        ForEach(list.tags) { tag in
          let isPicked = tag.name == list.narrowing.tag
          Button {
            list.pick(tag: isPicked ? nil : tag.name)
            onPick()
          } label: {
            HStack {
              Text(tag.name)
                .foregroundStyle(Color.primary)
              Spacer()
              if isPicked {
                Image(systemName: "checkmark")
                  .fontWeight(.semibold)
              }
              Text(tag.count, format: .number)
                .foregroundStyle(Color.secondary)
            }
          }
          // In a column the system greys the rows, as if they couldn't be pressed.
          .listRowBackground(isBeside ? Color(.secondarySystemGroupedBackground) : nil)
          .accessibilityLabel("\(tag.name), \(tag.count) \(tag.count == 1 ? "save" : "saves")")
          .accessibilityAddTraits(isPicked ? .isSelected : [])
        }
      } header: {
        if isBeside { Text("Your tags") }
      }
    }
  }
}

/// The tags in a sheet, for when there is no room for them beside the list.
struct TagPicker: View {
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      TagList { dismiss() }
        .navigationTitle("Your tags")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { dismiss() }
              .keyboardShortcut(.cancelAction)
          }
        }
    }
    .presentationSizing(.form)
  }
}
