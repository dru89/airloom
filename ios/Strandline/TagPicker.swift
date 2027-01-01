import SwiftUI

/// The account's tags, each with how many saves have it. Tapping one narrows the list to it, and
/// tapping it again shows everything.
struct TagPicker: View {
  @Environment(SavesList.self) private var list
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      List(list.tags) { tag in
        let isPicked = tag.name == list.narrowing.tag
        Button {
          list.pick(tag: isPicked ? nil : tag.name)
          dismiss()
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
        .accessibilityLabel("\(tag.name), \(tag.count) \(tag.count == 1 ? "save" : "saves")")
        .accessibilityAddTraits(isPicked ? .isSelected : [])
      }
      .navigationTitle("Your tags")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
        }
      }
    }
  }
}
